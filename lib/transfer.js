// Import and export for Canvas Notes.
//
//   GET  /api/export                the whole vault as a zip
//   GET  /api/export?folder=<id>    one folder, and the files its pages use
//   GET  /api/export?page=<id>      one page, and the files it uses (&format=md: only its text)
//   POST /api/import?name=<file name>&folder=<folder id>&conflict=rename|skip|replace
//
// Taking things out is here, with the routes; bringing things in is in import.js.
'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { createZipWriter, ZipError, SMALL_FILE, DEFAULT_LIMITS } = require('./zip');
const { findRefs, findLoaded, appFile, resolvePath } = require('./refs');
const createImport = require('./import');

const { each, isHidden, isJunk, nfc, fold, leafOf, parseOrder, toUtf8 } = createImport;

const ASSETS = 'assets';
const ORDER = '.canvas-notes/order.json';
const GB = 1024 ** 3;
const LIMITS = {
  ...DEFAULT_LIMITS,            // what a zip may hold
  maxUpload: 4 * GB,            // the file being imported
  maxPage: 50 * 1024 * 1024,    // one page's text, as for saving a page
  maxLinks: 20e6,               // in all pages of one import, as they are kept in memory
  // A plain zip ends at 4 GB and 65,534 files; some of that goes on its own bookkeeping.
  maxExport: 4 * GB - 64 * 1024 * 1024,
  maxExportFiles: 65000,
};
const MAX_SCAN = 16 * 1024 * 1024; // the largest HTML file that is searched for what it loads

const inAssets = (file) => fold(file).startsWith(`${ASSETS}/`);
const isPage = (file) => file.endsWith('.md') && !inAssets(file);
const gone = (err) => { if (err.code === 'ENOENT') return null; throw err; };
const isFull = (err) => err.code === 'ENOSPC' || err.code === 'EDQUOT';
// Opens the file only when the first piece of it is asked for.
async function* chunksOf(file) { yield* fs.createReadStream(file); }

module.exports = function createTransfer({ VAULT, META_DIR, HttpError, send, sendJson, cleanPageName, writeAtomic, store, limits = {} }) {
  const max = { ...LIMITS, ...limits };
  const importer = createImport({ VAULT, META_DIR, HttpError, cleanPageName, writeAtomic, store, limits: max });

  // ---------- what may leave the vault ----------
  // Every plain file and folder under a directory. Hidden ones (the trash, the app's own
  // settings, the password) and links are never listed, and an export only takes what is
  // listed here, so nothing written in a page can make it reach for more.
  async function* walk(dir, rel = '') {
    let list;
    try { list = await fsp.readdir(dir, { withFileTypes: true }); } catch (err) {
      // Deleted since it was listed; or closed to us, which matters only if it is to go in
      // the zip, and then sendZip says so.
      if (rel && ['ENOENT', 'EACCES', 'EPERM'].includes(err.code)) return;
      throw err;
    }
    list.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of list) {
      if (isHidden(entry.name) || isJunk(entry.name)) continue;
      const file = path.join(dir, entry.name);
      const name = rel + nfc(entry.name);
      if (entry.isFile()) yield { path: name, file };
      if (!entry.isDirectory()) continue;
      yield { path: name, file, folder: true };
      yield* walk(file, `${name}/`);
    }
  }

  // The files some pages use: those their text names, and those that an HTML file among
  // them loads from beside itself.
  async function filesFor(pages) {
    const stock = new Map();
    for await (const item of walk(VAULT)) {
      if (item.folder) continue;
      stock.set(item.path, item);
      if (!stock.has(fold(item.path))) stock.set(fold(item.path), item);
    }
    const found = new Map();
    const add = (name) => {
      const item = name && (stock.get(name) || stock.get(fold(name)));
      if (item && !isPage(item.path)) found.set(item.path, item);
    };
    for (const page of pages) {
      const text = toUtf8(await fsp.readFile(page).catch(() => Buffer.alloc(0))).toString('utf8');
      for (const ref of findRefs(text, { code: true })) add(appFile(ref));
    }
    for (const item of found.values()) { // grows while it is gone through
      if (!inAssets(item.path) || !/\.(?:html?|css|m?js|svg)$/i.test(item.path)) continue;
      if (((await fsp.stat(item.file).catch(gone))?.size ?? Infinity) > MAX_SCAN) continue;
      const folder = item.path.split('/').slice(0, -1);
      for (const name of findLoaded(await fsp.readFile(item.file, 'utf8').catch(() => ''))) {
        const near = resolvePath(name, folder);
        if (near && inAssets(near)) add(near);
      }
    }
    return [...found.values()];
  }

  // The order of the sidebar, as it goes in a zip. It also marks the zip as one of this
  // app's own. For one folder it says where the folder was, as its links still say so.
  async function orderItem(folder) {
    const raw = await fsp.readFile(path.join(META_DIR, 'order.json')).catch(() => null);
    const saved = raw && parseOrder(raw);
    if (!folder && saved) return { path: ORDER, data: raw };
    const order = {};
    if (folder) {
      const leaf = leafOf(folder.id);
      order[''] = [`${leaf}/`];
      for (const [id, list] of saved ? saved.lists : []) {
        if (id === folder.id || id.startsWith(`${folder.id}/`)) order[leaf + id.slice(folder.id.length)] = list;
      }
    }
    return { path: ORDER, data: Buffer.from(JSON.stringify({ version: 2, ...(folder && { from: folder.id }), order }, null, 2)) };
  }

  // ---------- export ----------
  function downloadHeaders(name, type) {
    const plain = name.replace(/[^\x20-\x7e]|["\\%]/g, '_');
    const full = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    return {
      'Content-Type': type, 'Content-Disposition': `attachment; filename="${plain}"; filename*=UTF-8''${full}`,
      'Content-Security-Policy': "sandbox; default-src 'none'", 'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
    };
  }

  // Two files can only share a name in a zip if it was spelt differently on disk.
  function nameIn(taken, wanted) {
    const name = wanted.replace(/\\/g, '_');
    const dot = name.lastIndexOf('.') > name.lastIndexOf('/') + 1 ? name.lastIndexOf('.') : name.length;
    let free = name;
    for (let i = 2; taken.has(free); i++) free = `${name.slice(0, dot)} (${i})${name.slice(dot)}`;
    taken.add(free);
    return free;
  }

  /** Send a zip to the browser while it is being made, one file at a time. */
  async function sendZip(res, name, items) {
    // Look at everything first: once the download has begun, nothing can be explained.
    let size = 0;
    await each(items.filter((item) => item.file), async (item) => {
      try {
        const stat = await fsp.stat(item.file);
        await fsp.access(item.file, fs.constants.R_OK);
        if (!item.folder) size += stat.size;
      } catch (err) {
        if (err.code !== 'ENOENT') throw new HttpError(500, `“${item.path}” cannot be read, so it cannot be exported. Check its permissions.`);
      }
    });
    if (items.length > max.maxExportFiles || size > max.maxExport) {
      throw new HttpError(413, 'This is too much for one zip, which can hold 4 GB and 65,000 files. Export one folder at a time instead.');
    }
    res.writeHead(200, downloadHeaders(`${name}.zip`, 'application/zip'));
    // Go at the browser's pace, and stop when it goes away.
    const zip = createZipWriter((chunk) => new Promise((resolve, reject) => {
      const settle = () => {
        res.off('drain', settle).off('close', settle);
        if (res.destroyed) reject(new Error('The download was cancelled.')); else resolve();
      };
      if (res.destroyed || res.write(chunk)) settle(); else res.on('drain', settle).on('close', settle);
    }));
    const taken = new Set();
    try {
      for (const item of items) {
        const stat = item.file ? await fsp.stat(item.file).catch(gone) : { size: 0 };
        if (!stat) continue; // deleted since the list was made
        const { mtime } = stat;
        if (item.folder) { await zip.addDirectory(nameIn(taken, item.path), { mtime }); continue; }
        // Small files are read whole, so that a page being saved is never half old, half new.
        const data = item.data || (stat.size > SMALL_FILE ? chunksOf(item.file) : await fsp.readFile(item.file).catch(gone));
        if (data) await zip.add(nameIn(taken, item.path), data, { mtime });
      }
      await zip.end();
      res.end();
    } catch (err) {
      // The download has begun, so cutting it off is the one way left to say it failed.
      if (!res.destroyed) console.error(`Export failed: ${err.message}`);
      res.destroy();
    }
  }

  async function exportVault(res) {
    const items = [await orderItem(null)];
    for await (const item of walk(VAULT)) items.push(item);
    const now = new Date();
    const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
    await sendZip(res, `${nfc(path.basename(VAULT)) || 'Canvas Notes'} ${day}`, items);
  }

  async function exportFolder(res, id) {
    const folder = await store.mustFolder(id, { root: false });
    const leaf = leafOf(folder.id);
    const items = [await orderItem(folder), { path: leaf, file: folder.dir, folder: true }];
    for await (const item of walk(folder.dir, `${leaf}/`)) items.push(item);
    const pages = items.filter((item) => item.file && !item.folder && item.path.endsWith('.md')).map((item) => item.file);
    // What lies in the folder itself is in the zip already.
    const others = (await filesFor(pages)).filter((item) => !item.path.startsWith(`${folder.id}/`));
    await sendZip(res, leaf, [...items, ...others]);
  }

  async function exportPage(res, id, format) {
    const page = await store.mustPage(id);
    if (format === 'md') {
      const data = await fsp.readFile(page.file).catch(gone);
      if (!data) throw new HttpError(404, 'No such page');
      return send(res, 200, data, downloadHeaders(`${page.name}.md`, 'text/markdown; charset=utf-8'));
    }
    return sendZip(res, page.name, [{ path: `${page.name}.md`, file: page.file }, ...await filesFor([page.file])]);
  }

  async function exportRoute(res, q) {
    const format = q.get('format') || 'zip';
    if (format !== 'zip' && !(format === 'md' && q.has('page'))) throw new HttpError(400, 'Notes can be exported as a .zip, and a single page as .md too.');
    if (q.has('page') && q.has('folder')) throw new HttpError(400, 'Export a page or a folder, not both at once.');
    if (q.has('page')) return exportPage(res, q.get('page'), format);
    return q.get('folder') ? exportFolder(res, q.get('folder')) : exportVault(res);
  }

  // ---------- import ----------
  // Keep the upload in a file, as it may be large. If it is too large, or the disk is
  // full, the rest is still read (and dropped): a browser only shows the answer to a
  // request that it could send to the end.
  async function receive(req, limit, tooLarge) {
    if (Number(req.headers['content-length']) > limit) throw new HttpError(413, tooLarge);
    await store.makeDir(META_DIR);
    const file = path.join(META_DIR, `.import-upload.${crypto.randomBytes(4).toString('hex')}.tmp`);
    const handle = await fsp.open(file, 'wx', 0o600);
    let size = 0;
    let failed = null;
    try {
      for await (const chunk of req) {
        size += chunk.length;
        if (size > limit) failed ??= new HttpError(413, tooLarge);
        if (!failed) await handle.write(chunk).catch((err) => { failed = err; });
      }
    } catch {
      failed = new HttpError(400, 'The upload was interrupted.');
    } finally {
      await handle.close();
    }
    if (!failed && !size) failed = new HttpError(400, 'That file is empty.');
    if (!failed) return { file, size };
    await fsp.rm(file, { force: true });
    throw isFull(failed) ? new HttpError(507, 'There is not enough room on the disk for this import. Nothing was added.') : failed;
  }

  async function looksZipped(file) {
    const handle = await fsp.open(file, 'r');
    try {
      const { buffer } = await handle.read(Buffer.alloc(4), 0, 4, 0);
      return buffer.equals(Buffer.from('PK\x03\x04')) || buffer.equals(Buffer.from('PK\x05\x06'));
    } finally { await handle.close(); }
  }

  async function importRoute(req, res, q) {
    const conflict = q.get('conflict') || 'rename';
    if (!['rename', 'skip', 'replace'].includes(conflict)) throw new HttpError(400, 'conflict must be rename, skip or replace.');
    const folder = (await store.mustFolder(q.get('folder') || '')).id;
    const name = nfc(q.get('name') || '').split(/[\\/]/).pop();
    const ext = path.extname(`x${name}`).toLowerCase();
    const text = ['.md', '.markdown', '.txt'].includes(ext);
    const unknown = () => new HttpError(415, 'Canvas Notes can import a .zip of notes, or a single .md, .markdown or .txt file.');
    if (ext && ext !== '.zip' && !text) throw unknown();

    const upload = await receive(req, text ? max.maxPage : max.maxUpload, text ? 'That file is too large to be a page.' : 'That file is too large to import (4 GB at most).');
    let result;
    try {
      if (!ext && !(await looksZipped(upload.file))) throw unknown();
      if (text && toUtf8(await fsp.readFile(upload.file)).includes(0)) throw new HttpError(415, 'That file does not hold text.');
      result = await importer.run(upload, { name: text ? name.slice(0, -ext.length) : name, zip: !text, folder, conflict });
    } catch (err) {
      if (err instanceof ZipError) throw new HttpError(err.code === 'TOO_LARGE' || err.code === 'TOO_MANY' ? 413 : 400, err.message);
      throw err;
    } finally {
      await fsp.rm(upload.file, { force: true });
    }
    sendJson(res, 200, result); // last, so that nothing is left to do once the app hears of it
  }

  return {
    /** Answers /api/export and /api/import; true if the request was one of them. */
    async handle(req, res, url) {
      const route = `${req.method} ${url.pathname}`;
      if (route === 'GET /api/export') await exportRoute(res, url.searchParams);
      else if (route === 'POST /api/import') await importRoute(req, res, url.searchParams);
      else return false;
      return true;
    },
  };
};

// Import and export for Canvas Notes.
//
//   GET  /api/export                      the whole vault as a zip
//   GET  /api/export?page=<id>            one page and the files it uses (&format=md: just the .md)
//   GET  /api/export?folder=<id>          one folder of pages and the files they use
//   POST /api/import?name=<file name>&folder=<target folder>&conflict=rename|skip|replace
//
// The module walks the vault's folders itself and gets everything else it needs from
// server.js, so it does not depend on how the rest of the server is written.
'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createZipWriter, openZip, ZipError, SMALL_FILE } = require('./zip');

const ASSETS = 'assets';
const MAX_DEPTH = 3; // folders nest this deep at most
const MANIFEST = '.canvas-notes/export.json';
const ORDER = '.canvas-notes/order.json';
const DEFAULT_LIMITS = {
  maxUpload: 2 * 1024 * 1024 * 1024, // the file being imported
  maxPage: 50 * 1024 * 1024, // one page's text
  maxExport: 0xffffffff - 64 * 1024 * 1024, // a plain zip ends at 4 GB
  maxExportFiles: 65000,
  maxEntries: 20000,
  maxEntrySize: 500 * 1024 * 1024,
  maxTotalSize: 4 * 1024 * 1024 * 1024,
};

const key = (name) => name.normalize('NFC').toLowerCase();
const isHidden = (name) => name.startsWith('.');
const isJunk = (name) => isHidden(name) || name === '__MACOSX' || /^(thumbs\.db|desktop\.ini)$/i.test(name);
const isRelative = (url) => Boolean(url) && !/^([a-z][a-z0-9+.-]*:|\/|#)/i.test(url);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ---------- links from a page to its files ----------
// As the app writes them: ![[assets/x.html]], ![alt](assets/x.png), [name](assets/x.pdf)
// with the path URL-encoded; plus the forms other Markdown apps use.
const mdPath = (p) => encodeURI(p).replace(/[()#?]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const decode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

/** Every place in a page's text that points at a file: where it is, and the path it names. */
function findRefs(text) {
  const refs = [];
  const add = (start, written, style) => {
    // A query or fragment is not part of the file's path; it stays where it is.
    const cut = style === 'wiki' ? -1 : written.search(/[?#]/);
    const part = cut < 0 ? written : written.slice(0, cut);
    const lead = part.length - part.trimStart().length;
    const target = part.trim();
    if (!isRelative(target)) return;
    const target2 = style === 'wiki' || style === 'angle' ? target : target.replace(/\\([!-/:-@[-`{-~])/g, '$1');
    refs.push({ start: start + lead, end: start + lead + target.length, path: decode(target2).normalize('NFC'), style });
  };
  // Obsidian-style embeds: ![[file]] or ![[file|alias]]
  for (const m of text.matchAll(/!\[\[([^[\]\n|]+)(?:\|[^[\]\n]*)?\]\]/g)) add(m.index + 3, m[1], 'wiki');
  // Markdown links and images: [text](dest "title"), ![alt](<dest with spaces>)
  const link = /(!?\[(?:[^[\]\\\n]|\\.)*\]\([ \t]*)(<[^<>\n]*>|(?:[^\s()<>\\]|\\.|\((?:[^\s()<>\\]|\\.)*\))+)(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\)))?[ \t]*\)/g;
  for (const m of text.matchAll(link)) {
    const at = m.index + m[1].length;
    if (m[2].startsWith('<')) add(at + 1, m[2].slice(1, -1), 'angle');
    else add(at, m[2], 'md');
  }
  // Reference definitions: [label]: dest
  for (const m of text.matchAll(/^( {0,3}\[[^\]\n]+\]:[ \t]*)(<[^<>\n]*>|\S+)/gm)) {
    const at = m.index + m[1].length;
    if (m[2].startsWith('<')) add(at + 1, m[2].slice(1, -1), 'angle');
    else add(at, m[2], 'md');
  }
  // Raw HTML: <img src="...">, <a href="...">, <video poster="...">
  for (const m of text.matchAll(/\b(?:src|href|poster)\s*=\s*(["'])([^"'\n<>]*)\1/gi)) {
    add(m.index + m[0].length - 1 - m[2].length, m[2], 'html');
  }
  refs.sort((a, b) => a.start - b.start);
  return refs.filter((ref, i) => i === 0 || ref.start >= refs[i - 1].end);
}

/** A path with "." and ".." worked out, from a starting folder; null if it steps outside. */
function normalizePath(target, from = []) {
  const out = [...from];
  for (const part of target.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') { if (!out.length) return null; out.pop(); } else out.push(part);
  }
  return out.length ? out.join('/') : null;
}

// What a link means inside the app: paths start at the vault, and an embed with a
// bare file name (![[x.png]]) means assets/x.png.
const nativePath = (ref) => (ref.style === 'wiki' && !ref.path.includes('/') ? `${ASSETS}/${ref.path}` : normalizePath(ref.path));

function writeRef(ref, target) {
  if (ref.style === 'wiki' || ref.style === 'angle') return target;
  return mdPath(target);
}

// ---------- text files from elsewhere ----------
const utf8Strict = new TextDecoder('utf-8', { fatal: true });
/** A page's bytes as UTF-8. Files that already are UTF-8 pass through untouched. */
function asUtf8(bytes) {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return Buffer.from(bytes.subarray(2).toString('utf16le'), 'utf8');
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const swapped = Buffer.from(bytes.subarray(2, 2 + ((bytes.length - 2) & ~1)));
    return Buffer.from(swapped.swap16().toString('utf16le'), 'utf8');
  }
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) bytes = bytes.subarray(3);
  try { utf8Strict.decode(bytes); return bytes; } catch { /* an older Windows or Mac encoding */ }
  try { return Buffer.from(new TextDecoder('windows-1252').decode(bytes), 'utf8'); } catch { return Buffer.from(bytes.toString('latin1'), 'utf8'); }
}

module.exports = function createTransfer({ VAULT, META_DIR, HttpError, send, sendJson, cleanPageName, writeAtomic, limits = {} }) {
  const LIMITS = { ...DEFAULT_LIMITS, ...limits };
  const ORDER_FILE = path.join(META_DIR, 'order.json');

  const exists = async (p) => { try { await fsp.lstat(p); return true; } catch { return false; } };
  const safeName = (raw, fallback) => { try { return cleanPageName(raw); } catch { return fallback; } };

  /** A page or folder id from a request: cleaned segment by segment. */
  function cleanId(raw, what) {
    const parts = String(raw ?? '').split('/').filter(Boolean).map((p) => cleanPageName(p));
    if (!parts.length) throw new HttpError(400, `Which ${what}?`);
    return parts;
  }

  // ---------- the vault as it is on disk ----------
  // Hidden entries and links are left out: a link could point outside the vault.
  async function* walk(dir, rel = '') {
    let list;
    try { list = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    list.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const item of list) {
      if (isHidden(item.name) || item.isSymbolicLink()) continue;
      const abs = path.join(dir, item.name);
      const childRel = rel ? `${rel}/${item.name}` : item.name;
      if (item.isDirectory()) {
        yield { rel: childRel, abs, directory: true };
        yield* walk(abs, childRel);
      } else if (item.isFile()) {
        yield { rel: childRel, abs, directory: false };
      }
    }
  }

  async function plainFile(abs) {
    try { const stat = await fsp.lstat(abs); return stat.isFile() ? stat : null; } catch { return null; }
  }

  /** The vault files a page's text points at (not other pages). */
  async function referencedFiles(text) {
    const found = new Map();
    for (const ref of findRefs(text)) {
      const rel = nativePath(ref);
      if (!rel || found.has(rel)) continue;
      const parts = rel.split('/');
      if (parts.some((p) => isHidden(p) || p.includes('\\') || p.includes('\0'))) continue;
      if (parts[0] !== ASSETS && /\.md$/i.test(rel)) continue;
      const abs = path.join(VAULT, ...parts);
      if (await plainFile(abs)) found.set(rel, abs);
    }
    return found;
  }

  // ---------- order.json ----------
  // Two forms: a plain array of root page names, or
  // { version: 2, order: { "": ["Welcome", "DSA/"], "DSA": ["Binary Search"] } }.
  function parseOrder(raw) {
    let value;
    try { value = JSON.parse(raw.toString('utf8')); } catch { return null; }
    const strings = (list) => list.filter((x) => typeof x === 'string');
    if (Array.isArray(value)) return { form: 'legacy', value, order: { '': strings(value) } };
    if (!value || typeof value !== 'object' || value.version !== 2) return null;
    const lists = value.order;
    if (!lists || typeof lists !== 'object' || Array.isArray(lists)) return null;
    const order = {};
    for (const [folder, list] of Object.entries(lists)) {
      if (!Array.isArray(list)) return null;
      order[folder] = strings(list);
    }
    return { form: 'v2', value, order };
  }

  // ---------- export ----------
  function downloadHeaders(filename, type) {
    const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
    const star = encodeURIComponent(filename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    return {
      'Content-Type': type,
      'Content-Disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${star}`,
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
    };
  }

  /** Stream a zip of `items` to the browser, one file at a time. */
  async function sendZip(res, filename, items) {
    let total = 0;
    for (const item of items) total += item.size || (item.data ? item.data.length : 0);
    if (items.length > LIMITS.maxExportFiles || total > LIMITS.maxExport) {
      throw new HttpError(413, 'This is too much for one zip (over 4 GB, or more than 65,000 files). Export one folder at a time instead.');
    }
    res.writeHead(200, downloadHeaders(filename, 'application/zip'));
    // Wait for the browser to take each piece; stop if it goes away.
    const write = (chunk) => new Promise((resolve, reject) => {
      if (res.destroyed) { reject(new Error('The download was cancelled.')); return; }
      if (res.write(chunk)) { resolve(); return; }
      const done = () => {
        res.off('drain', done);
        res.off('close', done);
        if (res.destroyed) reject(new Error('The download was cancelled.')); else resolve();
      };
      res.once('drain', done);
      res.once('close', done);
    });
    const zip = createZipWriter(write);
    try {
      for (const item of items) {
        const name = item.name.normalize('NFC');
        if (item.directory) { await zip.addDirectory(name); continue; }
        if (item.data) { await zip.add(name, item.data, { mtime: item.mtime }); continue; }
        const stat = await plainFile(item.abs);
        if (!stat) continue; // deleted since the list was made
        if (stat.size <= SMALL_FILE) await zip.add(name, await fsp.readFile(item.abs), { mtime: stat.mtime });
        else await zip.add(name, fs.createReadStream(item.abs), { mtime: stat.mtime });
      }
      await zip.end();
      res.end();
    } catch (err) {
      // The headers are out, so a cut-off download is the honest way to fail.
      if (!res.destroyed) console.error(`Export failed: ${err.message}`);
      res.destroy();
    }
  }

  const manifest = (kind, root) => ({
    name: MANIFEST,
    data: Buffer.from(`${JSON.stringify({ app: 'Canvas Notes', format: 1, kind, root, exported: new Date().toISOString() }, null, 2)}\n`),
  });

  async function fileItems(found) {
    const items = [];
    for (const [rel, abs] of found) {
      const stat = await plainFile(abs);
      if (stat) items.push({ name: rel, abs, size: stat.size });
    }
    return items;
  }

  async function exportVault(res) {
    const items = [manifest('vault', '')];
    try { items.push({ name: ORDER, data: await fsp.readFile(ORDER_FILE) }); } catch { /* no order saved yet */ }
    for await (const item of walk(VAULT)) {
      if (item.directory) items.push({ name: item.rel, directory: true });
      else items.push({ name: item.rel, abs: item.abs, size: (await plainFile(item.abs))?.size || 0 });
    }
    const stamp = new Date();
    const day = `${stamp.getFullYear()}-${String(stamp.getMonth() + 1).padStart(2, '0')}-${String(stamp.getDate()).padStart(2, '0')}`;
    await sendZip(res, `${path.basename(VAULT) || 'Canvas Notes'} ${day}.zip`, items);
  }

  async function exportPage(res, id, format) {
    const parts = cleanId(id, 'page');
    const name = parts[parts.length - 1];
    const abs = `${path.join(VAULT, ...parts)}.md`;
    const stat = await plainFile(abs);
    if (!stat) throw new HttpError(404, 'No such page');
    const content = await fsp.readFile(abs);
    if (format === 'md') {
      send(res, 200, content, downloadHeaders(`${name}.md`, 'text/markdown; charset=utf-8'));
      return;
    }
    if (format && format !== 'zip') throw new HttpError(400, 'Unknown format');
    const items = [manifest('page', parts.join('/')), { name: `${name}.md`, data: content, mtime: stat.mtime }];
    items.push(...await fileItems(await referencedFiles(content.toString('utf8'))));
    await sendZip(res, `${name}.zip`, items);
  }

  async function exportFolder(res, id) {
    const parts = cleanId(id, 'folder');
    const name = parts[parts.length - 1];
    const abs = path.join(VAULT, ...parts);
    let stat = null;
    try { stat = await fsp.lstat(abs); } catch { /* handled below */ }
    if (!stat || !stat.isDirectory() || (parts.length === 1 && key(parts[0]) === ASSETS)) throw new HttpError(404, 'No such folder');
    const folderId = parts.join('/');
    const items = [manifest('folder', folderId)];
    // The part of the saved order that is about this folder, renamed to match the zip.
    try {
      const saved = parseOrder(await fsp.readFile(ORDER_FILE));
      const order = {};
      for (const [folder, list] of Object.entries(saved?.form === 'v2' ? saved.order : {})) {
        if (folder === folderId || folder.startsWith(`${folderId}/`)) order[name + folder.slice(folderId.length)] = list;
      }
      if (Object.keys(order).length) items.push({ name: ORDER, data: Buffer.from(JSON.stringify({ version: 2, order }, null, 2)) });
    } catch { /* no order saved yet */ }
    items.push({ name, directory: true });
    const files = new Map();
    for await (const item of walk(abs, name)) {
      if (item.directory) { items.push({ name: item.rel, directory: true }); continue; }
      const size = (await plainFile(item.abs))?.size || 0;
      items.push({ name: item.rel, abs: item.abs, size });
      if (/\.md$/i.test(item.rel) && size <= LIMITS.maxPage) {
        for (const [rel, file] of await referencedFiles(await fsp.readFile(item.abs, 'utf8'))) {
          // Files that live inside the folder are in the zip already.
          if (!file.startsWith(abs + path.sep)) files.set(rel, file);
        }
      }
    }
    items.push(...await fileItems(files));
    await sendZip(res, `${name}.zip`, items);
  }

  // ---------- import: what is in the upload ----------
  /** Save the request body to a temporary file, so a large upload is not held in memory. */
  async function spool(req) {
    if (Number(req.headers['content-length']) > LIMITS.maxUpload) throw new HttpError(413, 'That file is too large to import.');
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'canvas-notes-import-'));
    const file = path.join(dir, 'upload');
    const cleanup = () => fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    try {
      const handle = await fsp.open(file, 'wx', 0o600);
      let size = 0;
      try {
        for await (const chunk of req) {
          size += chunk.length;
          if (size > LIMITS.maxUpload) throw new HttpError(413, 'That file is too large to import.');
          await handle.write(chunk);
        }
      } finally {
        await handle.close();
      }
      if (!size) throw new HttpError(400, 'That file is empty.');
      return { file, size, cleanup };
    } catch (err) {
      await cleanup();
      if (err instanceof HttpError) { req.destroy(); throw err; }
      throw new HttpError(400, 'The upload was interrupted.');
    }
  }

  /** Read a zip that is on disk into the shape importBundle works from. */
  async function openBundle(handle, size) {
    const source = {
      size,
      async read(position, length) {
        const buffer = Buffer.allocUnsafe(length);
        let got = 0;
        while (got < length) {
          const { bytesRead } = await handle.read(buffer, got, length - got, position + got);
          if (!bytesRead) break;
          got += bytesRead;
        }
        return buffer.subarray(0, got);
      },
    };
    const zip = await openZip(source, LIMITS);
    const named = zip.entries.map((entry) => ({ entry, parts: entry.name.normalize('NFC').split('/') }));
    const isMeta = (parts, offset) => parts.slice(offset).join('/') === MANIFEST || parts.slice(offset).join('/') === ORDER;
    const junk = ({ parts }) => parts.some(isJunk);
    const real = named.filter((item) => !junk(item));

    // One wrapping top-level folder (Finder and Obsidian make one) is taken off. A zip
    // made here says so itself, so its single folder is kept as a folder.
    let strip = 0;
    const ours = named.some(({ parts }) => parts.join('/') === MANIFEST);
    if (!ours && real.length) {
      const top = real[0].parts[0];
      const wrapped = real.every(({ entry, parts }) => parts[0] === top && (parts.length > 1 || entry.directory));
      if (wrapped && key(top) !== ASSETS && real.some(({ parts }) => parts.length > 1)) strip = 1;
    }

    const bundle = { pages: [], assets: [], folders: [], order: null, ignored: zip.skipped.length, oversized: [] };
    const files = [];
    for (const item of named) {
      const { entry } = item;
      const top = item.parts[0];
      const parts = item.parts.slice(strip);
      if (strip && (item.parts.length === 1 || junk({ parts: [top] }))) {
        if (!entry.directory && item.parts.length > 1) bundle.ignored += 1;
        else if (!entry.directory && junk(item)) bundle.ignored += 1;
        continue;
      }
      if (!entry.directory && isMeta(item.parts, strip)) {
        if (parts.join('/') === ORDER && entry.size <= 8 * 1024 * 1024) bundle.order = await zip.read(entry);
        continue;
      }
      if (junk({ parts })) { if (!entry.directory) bundle.ignored += 1; continue; }
      if (entry.directory) { if (key(parts[0]) !== ASSETS) bundle.folders.push(parts); continue; }
      files.push({ entry, parts });
    }
    // Loose .txt files are notes when the zip is all text notes, and attachments when
    // they sit among Markdown pages.
    const outside = files.filter(({ parts }) => key(parts[0]) !== ASSETS || parts.length === 1);
    const textIsPage = !outside.some(({ parts }) => /\.(md|markdown)$/i.test(parts[parts.length - 1]));
    for (const { entry, parts } of files) {
      const last = parts[parts.length - 1];
      const inAssets = parts.length > 1 && key(parts[0]) === ASSETS;
      const ext = inAssets ? null : /\.(md|markdown)$/i.exec(last) || (textIsPage && /\.txt$/i.exec(last));
      if (ext && entry.size > LIMITS.maxPage) { bundle.oversized.push(parts.join('/')); continue; }
      if (ext) {
        bundle.pages.push({ folder: parts.slice(0, -1), name: last.slice(0, -ext[0].length), read: () => zip.read(entry, LIMITS.maxPage) });
      } else {
        // Files outside assets/ move into it; their old path is what pages still call them.
        bundle.assets.push({ path: parts.join('/'), to: inAssets ? parts.slice(1) : [last], size: entry.size, chunks: () => zip.stream(entry) });
      }
    }
    return bundle;
  }

  // ---------- import: into the vault ----------
  // One import at a time, so two cannot pick the same free name.
  let queue = Promise.resolve();
  const oneAtATime = (job) => {
    const run = queue.then(job, job);
    queue = run.catch(() => {});
    return run;
  };

  function cleanAssetPart(raw) {
    let name = String(raw).normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
    name = name.replace(/^\.+/, '').replace(/[. ]+$/, '').trim();
    if (name.length > 180) {
      const ext = path.extname(name).slice(0, 20);
      name = name.slice(0, 180 - ext.length).trim() + ext;
    }
    return name || 'file';
  }

  /** Move a finished temporary file into place, never on top of something that is there. */
  async function placeNew(tmp, file) {
    try {
      await fsp.link(tmp, file); // fails if the name is taken, in one step
      await fsp.rm(tmp, { force: true });
    } catch (err) {
      if (err.code === 'EEXIST') throw err;
      // No hard links on this disk (some network and container mounts): look, then move.
      if (await exists(file)) throw Object.assign(new Error('That name is taken.'), { code: 'EEXIST' });
      await fsp.rename(tmp, file);
    }
  }
  const tmpName = (dir, name) => path.join(dir, `.${name.slice(0, 60)}.${crypto.randomBytes(4).toString('hex')}.tmp`);

  async function hashFile(file) {
    const hash = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
    return hash.digest('hex');
  }

  async function importBundle(bundle, { target, conflict }) {
    const result = {
      pages: [], folders: [], assets: 0, renamed: [], skipped: [],
      replaced: [], unchanged: [], assetsReused: 0, assetsRenamed: [], ignored: bundle.ignored, warnings: [],
    };
    for (const name of bundle.oversized) result.warnings.push(`“${name}” is too large to be a page and was left out.`);

    // What each folder holds, by name without regard to case (as files work on a Mac).
    const listings = new Map();
    async function listing(dir) {
      let names = listings.get(dir);
      if (!names) {
        names = new Map();
        try {
          for (const item of await fsp.readdir(dir, { withFileTypes: true })) names.set(key(item.name), { name: item.name, directory: item.isDirectory() });
        } catch { /* not there yet: nothing in it */ }
        listings.set(dir, names);
      }
      return names;
    }
    const nextFree = (names, base, ext, taken = () => false) => {
      for (let i = 2; ; i++) {
        const name = `${base.slice(0, 120 - String(i).length - 1).trim()} ${i}${ext}`;
        if (!names.has(key(name)) && !taken(name)) return name;
      }
    };

    // Archive folders become vault folders below the target. Past the depth limit,
    // the deeper names are joined onto the last folder that fits.
    let flattened = false;
    const located = new Map();
    async function locate(rawParts) {
      const id = rawParts.join('/');
      if (located.has(id)) return located.get(id);
      let parts = rawParts.map((p) => safeName(p, 'Folder'));
      const room = MAX_DEPTH - target.length;
      if (parts.length > room) {
        flattened = true;
        parts = room <= 0 ? [] : [...parts.slice(0, room - 1), safeName(parts.slice(room - 1).join(' - '), 'Folder')];
      }
      // Match folders that are already there, whatever their case; step around a file
      // that has the name a folder needs.
      const actual = [...target];
      let dir = path.join(VAULT, ...target);
      for (const part of parts) {
        const names = await listing(dir);
        const hit = names.get(key(part));
        let name = hit ? hit.name : part;
        if ((hit && !hit.directory) || (!actual.length && key(part) === ASSETS)) {
          name = nextFree(names, part, '');
          names.set(key(name), { name, directory: true, planned: true });
        } else if (!hit) {
          names.set(key(name), { name, directory: true, planned: true });
        }
        actual.push(name);
        dir = path.join(dir, name);
      }
      located.set(id, actual);
      return actual;
    }
    async function makeFolder(parts) {
      let dir = VAULT;
      for (let i = 0; i < parts.length; i++) {
        dir = path.join(dir, parts[i]);
        const id = parts.slice(0, i + 1).join('/');
        try {
          await fsp.mkdir(dir);
          if (!result.folders.includes(id)) result.folders.push(id);
        } catch (err) {
          if (err.code !== 'EEXIST') throw err;
        }
      }
      return dir;
    }

    // ---- 1. decide what happens to each page; nothing is written yet ----
    const assetAt = new Map(); // archive path -> asset
    const assetsNamed = new Map(); // file name -> assets
    for (const asset of bundle.assets) {
      assetAt.set(key(asset.path), asset);
      const base = key(asset.path.split('/').pop());
      assetsNamed.set(base, [...(assetsNamed.get(base) || []), asset]);
    }
    // Which file in the archive a link means: by its path from the top, by its path
    // from the page's own folder, or (as Obsidian allows) by its bare name.
    function assetFor(ref, pageFolder) {
      const bare = !ref.path.includes('/');
      const tries = ref.style === 'wiki' && bare
        ? [`${ASSETS}/${ref.path}`, normalizePath(ref.path, pageFolder)]
        : [normalizePath(ref.path), normalizePath(ref.path, pageFolder)];
      for (const candidate of tries) {
        const asset = candidate && assetAt.get(key(candidate));
        if (asset) return asset;
      }
      const sameName = bare ? assetsNamed.get(key(ref.path)) : null;
      return sameName && sameName.length === 1 ? sameName[0] : null;
    }

    const plans = [];
    const pageAt = new Map(); // archive page id -> final id, for the order
    const claimed = new Map(); // folder -> names taken by this import
    const referenced = new Set();
    for (const page of bundle.pages) {
      const folder = await locate(page.folder);
      const dir = path.join(VAULT, ...folder);
      const base = safeName(page.name, 'Untitled');
      const wanted = [...folder, base].join('/');
      const names = await listing(dir);
      const mine = claimed.get(dir) || claimed.set(dir, new Set()).get(dir);
      const data = asUtf8(await page.read());
      const refs = new Set();
      for (const ref of findRefs(data.toString('utf8'))) {
        const asset = assetFor(ref, page.folder);
        if (asset) { refs.add(asset); referenced.add(asset); }
      }
      const plan = { page, folder, dir, wanted, base, action: 'add', refs };
      const hit = names.get(key(`${base}.md`));
      if (mine.has(key(`${base}.md`))) {
        // Two pages in the archive end up with one name: both are kept.
        plan.base = nextFree(names, base, '.md', (n) => mine.has(key(n))).slice(0, -3);
        plan.action = 'rename';
      } else if (hit && !hit.planned) {
        const there = hit.directory ? null : await fsp.readFile(path.join(dir, hit.name)).catch(() => null);
        if (there && there.equals(data)) plan.action = 'unchanged';
        else if (conflict === 'skip') plan.action = 'skip';
        else if (conflict === 'replace' && there) { plan.action = 'replace'; plan.base = hit.name.slice(0, -3); }
        else { plan.base = nextFree(names, base, '.md', (n) => mine.has(key(n))).slice(0, -3); plan.action = 'rename'; }
      }
      if (plan.action === 'unchanged' && hit) plan.base = hit.name.slice(0, -3);
      if (plan.action !== 'skip' && plan.action !== 'unchanged') mine.add(key(`${plan.base}.md`));
      plan.id = [...folder, plan.base].join('/');
      plan.writes = plan.action === 'add' || plan.action === 'rename' || plan.action === 'replace';
      if (plan.action !== 'skip') pageAt.set([...page.folder, page.name].join('/'), plan.id);
      plans.push(plan);
    }

    // ---- 2. files: unpack and check every one before anything is kept ----
    // A file comes along if a page that is being written uses it, or if no page in the
    // archive mentions it at all (then it is simply part of what was exported).
    const wantedAssets = bundle.assets.filter((asset) => !referenced.has(asset) || plans.some((plan) => plan.writes && plan.refs.has(asset)));
    const unpacked = [];
    const assetsRoot = path.join(VAULT, ASSETS);
    try {
      for (const asset of wantedAssets) {
        const parts = asset.to.map(cleanAssetPart);
        const dir = path.join(assetsRoot, ...parts.slice(0, -1));
        await fsp.mkdir(dir, { recursive: true });
        const tmp = tmpName(dir, parts[parts.length - 1]);
        unpacked.push({ asset, parts, dir, tmp });
        const hash = crypto.createHash('sha256');
        const handle = await fsp.open(tmp, 'wx');
        try {
          for await (const chunk of asset.chunks()) { hash.update(chunk); await handle.write(chunk); }
        } finally {
          await handle.close();
        }
        unpacked[unpacked.length - 1].hash = hash.digest('hex');
      }
    } catch (err) {
      await Promise.all(unpacked.map(({ tmp }) => fsp.rm(tmp, { force: true })));
      throw err;
    }

    // Keep each file: the one that is there if it is the same, a new name if not.
    try {
      for (const item of unpacked) {
        const { asset, parts, dir, tmp, hash } = item;
        const names = await listing(dir);
        const wantedName = parts[parts.length - 1];
        const ext = path.extname(wantedName);
        const base = wantedName.slice(0, wantedName.length - ext.length);
        let name = wantedName;
        for (let i = 2; ; i++) {
          const hit = names.get(key(name));
          if (!hit) {
            try { await placeNew(tmp, path.join(dir, name)); names.set(key(name), { name, directory: false }); result.assets += 1; break; } catch (err) {
              if (err.code !== 'EEXIST') throw err;
              names.set(key(name), { name, directory: false });
            }
          }
          const there = names.get(key(name));
          const file = path.join(dir, there.name);
          const stat = there.directory ? null : await plainFile(file);
          if (stat && stat.size === asset.size && await hashFile(file) === hash) {
            name = there.name;
            await fsp.rm(tmp, { force: true });
            result.assetsReused += 1;
            break;
          }
          name = `${base} ${i}${ext}`;
        }
        item.done = true;
        asset.final = [ASSETS, ...parts.slice(0, -1), name].join('/');
        const plain = [ASSETS, ...asset.to].join('/');
        if (name !== wantedName) result.assetsRenamed.push({ from: plain, to: asset.final });
      }
    } catch (err) {
      await Promise.all(unpacked.filter((item) => !item.done).map(({ tmp }) => fsp.rm(tmp, { force: true })));
      throw err;
    }

    // ---- 3. pages, with links pointed at where the files ended up ----
    for (const plan of plans) {
      if (plan.action === 'skip') { result.skipped.push(plan.wanted); continue; }
      if (plan.action === 'unchanged') { result.unchanged.push(plan.id); result.skipped.push(plan.id); continue; }
      let data = asUtf8(await plan.page.read());
      const text = data.toString('utf8');
      let out = '';
      let from = 0;
      for (const ref of findRefs(text)) {
        const asset = assetFor(ref, plan.page.folder);
        if (!asset || !asset.final || nativePath(ref) === asset.final) continue;
        out += text.slice(from, ref.start) + writeRef(ref, asset.final);
        from = ref.end;
      }
      if (from) data = Buffer.from(out + text.slice(from), 'utf8');

      await makeFolder(plan.folder);
      if (plan.action === 'replace') {
        await writeAtomic(path.join(plan.dir, `${plan.base}.md`), data);
        result.replaced.push(plan.id);
      } else {
        // Someone may have taken the name since step 1; keep looking for a free one.
        const names = await listing(plan.dir);
        for (;;) {
          const tmp = tmpName(plan.dir, plan.base);
          await fsp.writeFile(tmp, data, { flag: 'wx' });
          try { await placeNew(tmp, path.join(plan.dir, `${plan.base}.md`)); break; } catch (err) {
            await fsp.rm(tmp, { force: true });
            if (err.code !== 'EEXIST') throw err;
            names.set(key(`${plan.base}.md`), { name: `${plan.base}.md`, directory: false });
            plan.base = nextFree(names, plan.base, '.md', (n) => claimed.get(plan.dir).has(key(n))).slice(0, -3);
            claimed.get(plan.dir).add(key(`${plan.base}.md`));
            plan.id = [...plan.folder, plan.base].join('/');
            pageAt.set([...plan.page.folder, plan.page.name].join('/'), plan.id);
          }
        }
        if (plan.id !== plan.wanted) result.renamed.push({ from: plan.wanted, to: plan.id });
      }
      result.pages.push(plan.id);
    }

    // Folders that came with nothing in them are folders too.
    for (const folder of bundle.folders) await makeFolder(await locate(folder));
    if (target.length) await makeFolder(target);
    if (flattened) result.warnings.push(`Folders can sit ${MAX_DEPTH} deep at most, so deeper ones were joined into the last folder that fits.`);

    if (bundle.order) {
      try { await mergeOrder(bundle.order, { target, located, pageAt }); } catch (err) {
        console.error(`Import: the page order was left as it was (${err.message}).`);
      }
    }
    return result;
  }

  // Add the archive's order to the vault's, for the things this import brought in.
  // If the vault's own file is not one of the two known forms it is left alone:
  // new pages then simply sort after the listed ones.
  async function mergeOrder(raw, { target, located, pageAt }) {
    const incoming = parseOrder(raw);
    if (!incoming) return;
    let current = null;
    let currentRaw = null;
    try { currentRaw = await fsp.readFile(ORDER_FILE); } catch (err) { if (err.code !== 'ENOENT') return; }
    if (currentRaw) {
      current = parseOrder(currentRaw);
      if (!current) return;
    }
    const folderAt = (id) => (id === '' ? target : located.get(id)) || null;

    // Brought in as it was, with nothing renamed or moved: keep the file byte for byte.
    const asIs = !target.length
      && [...located].every(([id, parts]) => parts.join('/') === id)
      && [...pageAt].every(([id, final]) => id === final);
    if (!current && asIs) {
      await fsp.mkdir(META_DIR, { recursive: true });
      await writeAtomic(ORDER_FILE, raw);
      return;
    }

    const order = {};
    for (const [folder, list] of Object.entries(current ? current.order : {})) order[folder] = [...list];
    let added = 0;
    let needsFolders = false;
    for (const [folder, list] of Object.entries(incoming.order)) {
      const parent = folderAt(folder);
      if (!parent) continue;
      const parentId = parent.join('/');
      const mine = order[parentId] || [];
      for (const child of list) {
        let token = null;
        if (child.endsWith('/')) {
          const parts = folderAt(folder ? `${folder}/${child.slice(0, -1)}` : child.slice(0, -1));
          if (parts && parts.length === parent.length + 1 && parts.slice(0, -1).join('/') === parentId) token = `${parts[parts.length - 1]}/`;
        } else {
          const final = pageAt.get(folder ? `${folder}/${child}` : child);
          const cut = final ? final.lastIndexOf('/') : -1;
          if (final && (cut < 0 ? '' : final.slice(0, cut)) === parentId) token = final.slice(cut + 1);
        }
        if (!token || mine.includes(token)) continue;
        mine.push(token);
        added += 1;
        if (parentId || token.endsWith('/')) needsFolders = true;
      }
      if (mine.length) order[parentId] = mine;
    }
    if (!added) return;
    await fsp.mkdir(META_DIR, { recursive: true });
    // The old array form can only list root pages; it is kept while that is enough.
    if (current && current.form === 'legacy' && !needsFolders) {
      await writeAtomic(ORDER_FILE, JSON.stringify(order[''] || [], null, 2));
    } else {
      const base = current && current.form === 'v2' ? current.value : {};
      await writeAtomic(ORDER_FILE, JSON.stringify({ ...base, version: 2, order }, null, 2));
    }
  }

  async function importRoute(req, res, url) {
    const q = url.searchParams;
    const conflict = q.get('conflict') || 'rename';
    if (!['rename', 'skip', 'replace'].includes(conflict)) throw new HttpError(400, 'conflict must be rename, skip or replace');
    const target = String(q.get('folder') || '').split('/').filter(Boolean).map((p) => cleanPageName(p));
    if (target.length > MAX_DEPTH || (target.length && key(target[0]) === ASSETS)) throw new HttpError(400, 'Pages cannot be imported into that folder.');
    const filename = path.basename(String(q.get('name') || '').replace(/\\/g, '/')).normalize('NFC');

    const upload = await spool(req);
    let handle = null;
    try {
      handle = await fsp.open(upload.file, 'r');
      const head = Buffer.alloc(4);
      await handle.read(head, 0, 4, 0);
      const looksZipped = head[0] === 0x50 && head[1] === 0x4b && (head[2] === 3 || head[2] === 5) && (head[3] === 4 || head[3] === 6);
      const text = /\.(md|markdown|txt)$/i.exec(filename);
      let bundle;
      if (looksZipped || /\.zip$/i.test(filename)) {
        bundle = await openBundle(handle, upload.size);
      } else if (text) {
        if (upload.size > LIMITS.maxPage) throw new HttpError(413, 'That file is too large to be a page.');
        bundle = {
          pages: [{ folder: [], name: filename.slice(0, -text[0].length), read: () => fsp.readFile(upload.file) }],
          assets: [], folders: [], order: null, ignored: 0, oversized: [],
        };
      } else {
        throw new HttpError(415, 'Canvas Notes can import a .zip of notes, or a single .md, .markdown or .txt file.');
      }
      const result = await oneAtATime(() => importBundle(bundle, { target, conflict }));
      sendJson(res, 200, result);
    } catch (err) {
      if (err instanceof ZipError) throw new HttpError(err.code === 'TOO_LARGE' || err.code === 'TOO_MANY' ? 413 : 400, err.message);
      throw err;
    } finally {
      if (handle) await handle.close().catch(() => {});
      await upload.cleanup();
    }
  }

  return {
    /** Answers /api/export and /api/import; true if the request was one of them. */
    async handle(req, res, url) {
      if (url.pathname === '/api/export') {
        if (req.method !== 'GET') throw new HttpError(405, 'Method not allowed');
        const q = url.searchParams;
        if (q.has('page') && q.has('folder')) throw new HttpError(400, 'Ask for a page or a folder, not both.');
        if (q.has('page')) await exportPage(res, q.get('page'), q.get('format'));
        else if (q.has('folder')) await exportFolder(res, q.get('folder'));
        else await exportVault(res);
        return true;
      }
      if (url.pathname === '/api/import') {
        if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed');
        await importRoute(req, res, url);
        return true;
      }
      return false;
    },
  };
};

// For tests.
module.exports.findRefs = findRefs;
module.exports.asUtf8 = asUtf8;
module.exports.plural = plural;

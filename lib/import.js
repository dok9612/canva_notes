// Bringing notes in: a zip of notes, or a single text file.
//
// An import happens in three steps:
//   1. Unpack. Every file goes to a hidden temporary file beside the app's own data, and
//      its size and checksum are checked. If the zip is bad it ends here, with the notes
//      folder untouched.
//   2. Plan. Holding the store's lock, so that nothing else changes meanwhile, every page
//      and file is given a place and a name, and it is worked out where links must change.
//   3. Put in place. Files move in whole, never half written and never on top of something
//      else. If anything goes wrong, what was done so far is undone.
//
// Two kinds of zip come in. One made by this app (it holds .canvas-notes/order.json) goes
// back exactly as it was. In one from elsewhere, an Obsidian vault say, pictures can be
// anywhere and links mean something looser: pictures move to assets/, and links are
// rewritten to say the same thing the way this app says it.
'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { openZip, koreanText } = require('./zip');
const { findRefs, appFile, resolvePath, writeUrl, writeLink, writeEmbed, plainLabel, applyEdits } = require('./refs');

const ASSETS = 'assets';
const ORDER = '.canvas-notes/order.json';
const MAX_ORDER = 8 * 1024 * 1024;
const MAX_DEPTH = 3;   // how deep folders nest when they come from elsewhere
const READ_DEPTH = 8;  // how deep the app reads, so how deep a vault of its own may be

const nfc = (s) => String(s).normalize('NFC');
// Two names that fold to the same text are the same file on a Mac, so they clash everywhere.
const fold = (s) => nfc(s).toLowerCase();
const joinId = (folder, name) => (folder ? `${folder}/${name}` : name);
const leafOf = (id) => id.slice(id.lastIndexOf('/') + 1);
const parentOf = (id) => (id.includes('/') ? id.slice(0, id.lastIndexOf('/')) : '');
const isHidden = (name) => name.startsWith('.');
// What macOS and Windows leave lying about in folders and zips.
const isJunk = (name) => name === '__MACOSX' || name === '.DS_Store' || name.startsWith('._') || /^(?:thumbs\.db|desktop\.ini|icon\r)$/i.test(name);
// A name that can go on any disk and into any link as it is.
const HARMLESS = /^(?![. ])[^\\/:*?"<>|\u0000-\u001f\u007f]*[^\\/:*?"<>|\u0000-\u001f\u007f. ]$/;

/** Cut a name to a number of bytes, without splitting a character. */
function clip(name, bytes) {
  let out = '';
  let size = 0;
  for (const ch of name) {
    size += Buffer.byteLength(ch);
    if (size > bytes) break;
    out += ch;
  }
  return out.trim() || '_';
}

const strict = new TextDecoder('utf-8', { fatal: true });
const isUtf8 = (bytes) => { try { strict.decode(bytes); return true; } catch { return false; } };

/** A text file's bytes as UTF-8, whatever it was saved in. UTF-8 stays byte for byte. */
function toUtf8(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return Buffer.from(bytes.subarray(2).toString('utf16le'));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return Buffer.from(Buffer.from(bytes.subarray(2, bytes.length & ~1)).swap16().toString('utf16le'));
  }
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) bytes = bytes.subarray(3);
  if (isUtf8(bytes)) return bytes;
  return Buffer.from(koreanText(bytes) ?? new TextDecoder('windows-1252').decode(bytes));
}

/** A saved order.json: the list of each folder, and where an exported folder came from. */
function parseOrder(raw) {
  let saved;
  try { saved = JSON.parse(raw.toString('utf8')); } catch { return null; }
  if (Array.isArray(saved)) saved = { order: saved }; // the first version: just the top level
  if (!saved || typeof saved !== 'object' || !saved.order || typeof saved.order !== 'object') return null;
  const lists = new Map();
  for (const [id, list] of Object.entries(Array.isArray(saved.order) ? { '': saved.order } : saved.order)) {
    if (Array.isArray(list)) lists.set(nfc(id), [...new Set(list.filter((x) => typeof x === 'string').map(nfc))]);
  }
  return { lists, from: typeof saved.from === 'string' ? nfc(saved.from) : '', raw };
}

/**
 * Slip new things in among the ones that were there: each goes after the neighbour it
 * followed where it came from. `there` is the order now, `theirs` the order it came in.
 */
function weave(there, theirs) {
  const old = new Set(there);
  const first = theirs.find((key) => old.has(key));
  const after = new Map([[undefined, []]]);
  let anchor;
  for (const key of theirs) {
    if (old.has(key)) { anchor = key; if (!after.has(key)) after.set(key, []); } else after.get(anchor).push(key);
  }
  const lead = after.get(undefined);
  if (first === undefined) return [...there, ...lead];
  return there.flatMap((key) => [...(key === first ? lead : []), key, ...(after.get(key) || [])]);
}

/** Find things by the whole of their old path, or by just the end of it (the shortest path wins). */
function indexOf(items) {
  const full = new Map();
  const tail = new Map();
  for (const item of [...items].sort((a, b) => a.old.length - b.old.length || (a.old < b.old ? -1 : 1))) {
    const key = fold(item.old);
    if (!full.has(key)) full.set(key, item);
    for (let at = 0; ; at = key.indexOf('/', at) + 1) {
      if (!tail.has(key.slice(at))) tail.set(key.slice(at), item);
      if (key.indexOf('/', at) < 0) break;
    }
  }
  return { full, tail };
}

const hashFile = async (file) => {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
};
const isThere = (file) => fsp.lstat(file).then(() => true, () => false);

/** Put a finished file at its place in one step, never on top of something that is there. */
async function putNew(from, to) {
  try { await fsp.link(from, to); return; } catch (err) {
    if (err.code === 'EEXIST' || err.code === 'ENOENT') throw err;
  }
  // No hard links here (an external disk, say), or another disk: look first, then move.
  if (await isThere(to)) throw Object.assign(new Error('That name is taken.'), { code: 'EEXIST' });
  try { await fsp.rename(from, to); } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    const near = path.join(path.dirname(to), `.import.${crypto.randomBytes(4).toString('hex')}.tmp`);
    try { await fsp.copyFile(from, near); await fsp.rename(near, to); } finally { await fsp.rm(near, { force: true }); }
  }
}

module.exports = function createImport({ VAULT, META_DIR, HttpError, cleanPageName, writeAtomic, store, limits }) {
  const ORDER_FILE = path.join(VAULT, ORDER);

  // ---------- temporary files ----------
  // They sit in the app's own hidden folder: on the notes' disk, so they can be moved into
  // place in one step, and where the store clears old ones out if a crash leaves any.
  function createStaging() {
    const id = crypto.randomBytes(4).toString('hex');
    const files = [];
    const next = () => {
      files.push(path.join(META_DIR, `.import-${files.length}.${id}.tmp`));
      return files[files.length - 1];
    };
    return {
      next,
      /** Write what comes in to a new file, and say how long it was and what was in it. */
      async keep(chunks) {
        const file = next();
        const hash = crypto.createHash('sha256');
        let size = 0;
        await fsp.writeFile(file, (async function* measured() {
          for await (const chunk of chunks) { hash.update(chunk); size += chunk.length; yield chunk; }
        })(), { flag: 'wx' });
        return { file, size, hash: hash.digest('hex') };
      },
      async clear() { for (const file of files) await fsp.rm(file, { force: true }).catch(() => {}); },
    };
  }

  // ---------- 1. unpack ----------
  // Sort out what is in the zip: pages, files that go with them, and folders.
  function sortOut(zip) {
    const bundle = { own: false, pages: [], files: [], folders: [], order: null, from: '', ignored: 0, warnings: [] };
    let items = zip.entries.map((entry) => ({ entry, parts: nfc(entry.name).split('/') })).filter(({ parts }) => !parts.some(isJunk));

    // When everything is inside one folder, that folder is only the wrapping: it is what
    // zipping a folder in Finder or Explorer gives.
    const top = items.length ? items[0].parts[0] : '';
    if (items.some(({ parts }) => parts.length > 1) && items.every(({ entry, parts }) => parts[0] === top && (parts.length > 1 || entry.directory))) {
      items = items.map(({ entry, parts }) => ({ entry, parts: parts.slice(1) })).filter(({ parts }) => parts.length);
    }

    const order = items.find(({ entry, parts }) => !entry.directory && parts.join('/') === ORDER);
    bundle.own = Boolean(order) && !items.some(({ parts }) => parts[0] === '.obsidian');
    if (order && order.entry.size <= MAX_ORDER) bundle.order = order.entry;

    const holds = new Set(); // folders with any file in them, at any depth
    for (const item of items) {
      const { entry, parts } = item;
      if (item === order) continue;
      if (parts.some(isHidden)) { if (!entry.directory) bundle.ignored += 1; continue; }
      const inAssets = fold(parts[0]) === ASSETS && (parts.length > 1 || entry.directory);
      if (entry.directory) { if (!inAssets) bundle.folders.push(parts); continue; }
      for (let i = 1; i < parts.length; i++) holds.add(parts.slice(0, i).join('/'));
      const folder = parts.slice(0, -1);
      const name = parts[parts.length - 1];
      const ext = inAssets ? null : (bundle.own ? /\.md$/ : /\.(?:md|markdown|txt)$/i).exec(name);
      const thing = { entry, time: entry.mtime, path: parts.join('/'), folder, name, inAssets };
      if (ext && ext.index && entry.size <= limits.maxPage) {
        bundle.pages.push({ ...thing, path: joinId(folder.join('/'), name.slice(0, ext.index)), name: name.slice(0, ext.index), ext: ext[0] });
      } else {
        if (ext && ext.index) bundle.warnings.push(`“${thing.path}” is too large to be a page, so it came in as a file.`);
        bundle.files.push(thing);
      }
    }
    // Elsewhere, a folder may be there only for its pictures. Those move to assets/, so
    // of the folders without pages just the ones that were empty come along.
    if (!bundle.own) bundle.folders = bundle.folders.filter((parts) => !holds.has(parts.join('/')));

    const links = zip.skipped.length;
    bundle.ignored += links;
    if (links) bundle.warnings.push(`${links === 1 ? 'One item was a link' : `${links} items were links`} to something outside the zip and ${links === 1 ? 'was' : 'were'} left out.`);
    return bundle;
  }

  async function unpack(upload, staging) {
    const handle = await fsp.open(upload.file, 'r');
    try {
      const zip = await openZip({
        size: upload.size,
        read: async (position, length) => {
          const buffer = Buffer.allocUnsafe(length);
          let got = 0;
          while (got < length) {
            const { bytesRead } = await handle.read(buffer, got, length - got, position + got);
            if (!bytesRead) break;
            got += bytesRead;
          }
          return buffer.subarray(0, got);
        },
      }, limits);
      const bundle = sortOut(zip);
      if (!bundle.pages.length && !bundle.own) {
        throw new HttpError(400, 'There are no notes in this zip. Canvas Notes looks for .md, .markdown and .txt files.');
      }
      for (const item of [...bundle.pages, ...bundle.files]) item.staged = await staging.keep(zip.stream(item.entry));
      if (bundle.order) bundle.order = parseOrder(await zip.read(bundle.order, MAX_ORDER));
      return bundle;
    } finally {
      await handle.close();
    }
  }

  // A .txt that a page links to or shows as a file is an attachment, not a page.
  async function setAttachmentsApart(bundle) {
    const texts = bundle.pages.filter((page) => page.ext.toLowerCase() === '.txt');
    if (!texts.length) return;
    const index = indexOf(texts.map((page) => ({ old: page.path + page.ext, page })));
    const attached = new Set();
    for (const page of bundle.pages) {
      if (page.ext.toLowerCase() === '.txt') continue;
      for (const ref of findRefs(toUtf8(await fsp.readFile(page.staged.file)).toString('utf8'))) {
        if (!/\.txt$/i.test(ref.target)) continue;
        const hit = lookup(index, ref.target, page.folder);
        if (hit) attached.add(hit.page);
      }
    }
    bundle.pages = bundle.pages.filter((page) => !attached.has(page));
    for (const page of attached) bundle.files.push({ ...page, name: page.name + page.ext, path: page.path + page.ext });
  }

  // Other apps find a file by its path from the page's own folder, from the top, or by
  // just the end of its path; the nearest to the top wins.
  function lookup(index, name, folder) {
    const near = resolvePath(name, folder);
    return (near && index.full.get(fold(near))) || index.tail.get(fold(name.replace(/^(?:\.{0,2}\/)+/, '')));
  }

  // ---------- names ----------
  function cleanName(raw, keep, fallback) {
    if (keep && HARMLESS.test(raw)) return raw;
    // No disk takes a longer name, and cleaning a very long one is slow.
    try { return cleanPageName(raw.slice(0, 400)).replace(/[\ud800-\udbff]$/, '').trim() || fallback; } catch { return fallback; }
  }
  function cleanFile(raw) {
    if (HARMLESS.test(raw)) return raw;
    const ext = path.extname(raw).length < 14 ? path.extname(raw) : '';
    const name = raw.slice(0, raw.length - ext.length).slice(0, 400) + ext;
    return name.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, ' ').replace(/^[. ]+|[. ]+$/g, '') || 'file';
  }
  // Most disks take 255 bytes in a name, some take 255 characters. Ask this one.
  async function fit(base, ext) {
    if (Buffer.byteLength(base + ext) <= 255) return base;
    const refused = await fsp.lstat(path.join(META_DIR, base + ext)).then(() => false, (err) => err.code === 'ENAMETOOLONG');
    return refused ? clip(base, 240 - Buffer.byteLength(ext)) : base;
  }

  // ---------- 2. plan ----------
  async function plan(bundle, target, conflict) {
    const { own } = bundle;
    const dirs = new Map();

    // What a folder holds and is about to hold, by folded name.
    async function namesIn(dir) {
      if (!dirs.has(dir)) {
        const found = new Map();
        const list = await fsp.readdir(dir, { withFileTypes: true }).catch((err) => { if (err.code === 'ENOENT') return []; throw err; });
        for (const e of list) found.set(fold(e.name), { name: e.name, folder: e.isDirectory(), file: e.isFile() });
        dirs.set(dir, found);
      }
      return dirs.get(dir);
    }

    // The first free numbered name: "pic 2.png", "pic 3.png", …
    const counters = new Map();
    function numbered(dir, names, base, ext) {
      const stem = clip(base, 240 - Buffer.byteLength(ext));
      const key = path.join(dir, fold(stem + ext));
      for (let i = counters.get(key) || 2; ; i++) {
        const name = `${stem} ${i}${ext}`;
        if (names.has(fold(name))) continue;
        counters.set(key, i + 1);
        return name;
      }
    }

    // ---- folders: each one in the zip becomes one that is there, or a new one ----
    const deepest = own && !target.id ? READ_DEPTH : MAX_DEPTH;
    const room = Math.max(0, deepest - (target.id ? target.id.split('/').length : 0));
    const homes = new Map([['', target]]);
    const known = new Map([[target.dir, target]]);
    let joined = false;

    async function enter(parent, raw, keep) {
      const names = await namesIn(parent.dir);
      let name = await fit(cleanName(raw, keep, 'Folder'), '');
      const there = names.get(fold(name));
      const reserved = !parent.id && fold(name) === ASSETS;
      const ready = Boolean(there?.folder) && !reserved;
      if (ready) name = there.name;
      else {
        if (there || reserved) name = numbered(parent.dir, names, name, '');
        names.set(fold(name), { name, folder: true });
      }
      const dir = path.join(parent.dir, name);
      if (!known.has(dir)) known.set(dir, { id: joinId(parent.id, nfc(name)), dir, parent, toMake: !ready });
      return known.get(dir);
    }
    async function homeOf(parts) {
      const id = parts.join('/');
      if (!homes.has(id)) {
        const deep = parts.length > room;
        if (deep) joined = true;
        // Below the deepest level there is, the names of the folders are joined into one.
        const last = deep ? parts.slice(Math.max(0, room - 1)).join(' - ') : parts[parts.length - 1];
        homes.set(id, deep && !room ? target : await enter(await homeOf(parts.slice(0, deep ? room - 1 : -1)), last, own));
      }
      return homes.get(id);
    }

    // ---- files: a name that is free, or the file that is there if it is the same one ----
    const assets = { id: ASSETS, dir: path.join(VAULT, ASSETS) };
    const top = bundle.from ? leafOf(bundle.from) : null;
    async function fileHome(file) {
      if (file.inAssets) {
        let home = assets;
        for (const part of file.folder.slice(1)) home = await enter(home, part, true);
        return home;
      }
      // Beside the pages it may stay in a zip of this app's own, unless it lay outside
      // the folder that was exported.
      return own && (!top || file.folder[0] === top) ? homeOf(file.folder) : assets;
    }
    function take(file, names, name) {
      file.slot = { home: file.home, name, staged: file.staged, time: file.time };
      names.set(fold(name), { name, slot: file.slot });
    }
    // Thousands of files can want one name (in a Notion export every folder has its own
    // "image.png"), so what the files of that name hold is looked up only once.
    const families = new Map();
    async function familyOf({ home, base, ext }, names) {
      const key = path.join(home.dir, fold(base + ext));
      if (!families.has(key)) {
        const family = { byHash: new Map(), bySize: new Map() };
        for (let i = 1, there; (there = names.get(fold(i === 1 ? base + ext : `${base} ${i}${ext}`))); i++) {
          if (there.slot) { if (!family.byHash.has(there.slot.staged.hash)) family.byHash.set(there.slot.staged.hash, there.slot); }
          const stat = there.file && await fsp.stat(path.join(home.dir, there.name)).catch(() => null);
          if (stat) family.bySize.set(stat.size, [...(family.bySize.get(stat.size) || []), there.name]);
        }
        families.set(key, family);
      }
      return families.get(key);
    }
    async function share(file, names) {
      const { byHash, bySize } = await familyOf(file, names);
      for (const name of bySize.get(file.staged.size) || []) {
        const hash = await hashFile(path.join(file.home.dir, name)).catch(() => null);
        if (hash && !byHash.has(hash)) byHash.set(hash, { home: file.home, name, there: true });
      }
      bySize.delete(file.staged.size);
      file.slot = byHash.get(file.staged.hash);
      if (file.slot) return;
      take(file, names, numbered(file.home.dir, names, file.base, file.ext));
      byHash.set(file.staged.hash, file.slot);
    }

    const crowded = [];
    for (const file of bundle.files) {
      file.home = await fileHome(file);
      const name = cleanFile(file.name);
      file.ext = path.extname(name).length < 14 ? path.extname(name) : '';
      file.base = await fit(name.slice(0, name.length - file.ext.length), file.ext);
      const names = await namesIn(file.home.dir);
      if (names.has(fold(file.base + file.ext))) crowded.push(file); else take(file, names, file.base + file.ext);
    }
    for (const file of crowded) await share(file, await namesIn(file.home.dir));
    // Someone may drop a file of the same name on a page meanwhile: that one keeps the name.
    async function renumber({ slot, base, ext }) {
      slot.name = numbered(slot.home.dir, await namesIn(slot.home.dir), base, ext);
    }

    // ---- pages: first where each would go if every name were free ----
    const twins = [];
    for (const page of bundle.pages) {
      page.home = await homeOf(page.folder);
      page.leaf = await fit(cleanName(page.name, own, 'Untitled'), '.md');
      const names = await namesIn(page.home.dir);
      const there = names.get(fold(`${page.leaf}.md`));
      page.action = 'add';
      if (!there) names.set(fold(`${page.leaf}.md`), { name: `${page.leaf}.md`, page: true });
      // Two in the zip can share a name once it is cleaned; only one may replace what is there.
      else if (there.page || !there.file || !there.name.endsWith('.md') || (conflict === 'replace' && there.claimed)) twins.push(page);
      else {
        there.claimed = true;
        page.action = 'compare';
        page.file = path.join(page.home.dir, there.name);
      }
      page.id = joinId(page.home.id, page.file ? nfc(there.name.slice(0, -3)) : page.leaf);
    }

    // ---- links ----
    // What the pages call things. An exported folder's pages still use the paths from the
    // vault it came from.
    const lead = parentOf(bundle.from);
    const oldPath = (item) => (lead && item.folder[0] === top && !item.inAssets ? `${lead}/${item.path}` : item.path);
    for (const item of [...bundle.pages, ...bundle.files]) item.old = oldPath(item);
    const pages = indexOf(bundle.pages);
    const files = indexOf([...bundle.files, ...(own ? bundle.pages.map((page) => ({ old: `${page.old}.md`, page })) : [])]);
    const placeOf = ({ slot, page }) => (page ? `${page.id}.md` : joinId(slot.home.id, nfc(slot.name)));

    // What a reference in a page means: a page of this import, a file of it, or neither.
    function aim(ref, page) {
      if (own) {
        if (ref.kind === 'link') return { page: pages.full.get(fold(ref.target)) };
        return { file: files.full.get(fold(appFile(ref) ?? '')) };
      }
      const find = (index, name) => name && lookup(index, name, page.folder);
      if (ref.kind === 'url') {
        const file = find(files, ref.target);
        const name = /^(.+)\.(?:md|markdown)$/i.exec(ref.target);
        return file ? { file } : { page: name && find(pages, name[1]) };
      }
      // [[Page#Heading]] is a place in a page, and [[#Heading]] one in this page.
      const name = ref.target.replace(/#[^]*$/, '');
      const file = () => find(files, ref.target) || find(files, name);
      const to = () => (name ? find(pages, ref.target) || find(pages, name) || find(pages, name.replace(/\.(?:md|markdown)$/i, '')) : page);
      const embedded = ref.kind === 'embed' ? file() : null;
      if (embedded) return { file: embedded };
      const linked = to();
      return linked ? { page: linked } : { file: ref.kind === 'link' ? file() : null };
    }

    function pointAtFile(ref, file) {
      const { start, end } = ref;
      const now = placeOf(file);
      if (ref.kind === 'link') return { start, end, text: `[${(ref.alias ?? ref.target).replace(/[[\]\\]/g, ' ').trim()}](${writeUrl(now)})` };
      const before = appFile(ref) ?? '';
      if (own ? fold(before) === fold(now) : before === now) return null;
      return { start, end, text: ref.kind === 'embed' ? writeEmbed(ref, now) : writeUrl(now) };
    }
    function pointAtPage(ref, { id }, text) {
      const { start, end, target: name } = ref;
      if (ref.kind === 'link' && fold(name) === fold(id)) return null;
      if (ref.kind !== 'url') {
        // A link of this app shows where it leads, so it needs no more than the new place, and
        // the same goes for a page that only got another name. Other apps show less of the
        // path, or none: there the words stay as they were.
        const plain = own || (ref.kind === 'link' && !name.includes('#') && fold(parentOf(name)) === fold(parentOf(id)));
        return { start, end, text: writeLink(ref, id, plain ? '' : name) };
      }
      // In this app [text](Page.md) would open the bare file; a link to the page is meant.
      const plain = ref.bar ? plainLabel(text, ref) : null;
      if (plain) return { start: plain.start, end: ref.after, text: writeLink(ref, id, fold(plain.label) === fold(id) ? '' : plain.label) };
      return { start, end: ref.stop, text: `#/page/${writeUrl(id).replace(/\//g, '%2F')}` };
    }

    // A page as it will be written: the bytes from the zip, or new ones where a link changes.
    async function render(page) {
      const raw = await fsp.readFile(page.staged.file);
      if (own && !isUtf8(raw)) return raw;
      const bytes = own ? raw : toUtf8(raw);
      const text = bytes.toString('utf8');
      const edits = [];
      for (const ref of findRefs(text)) {
        const { page: to, file } = aim(ref, page);
        const edit = file ? pointAtFile(ref, file) : to ? pointAtPage(ref, to, text) : null;
        if (edit) edits.push(edit);
      }
      return edits.length ? Buffer.from(applyEdits(text, edits)) : bytes;
    }

    // ---- pages that are there already ----
    for (const page of bundle.pages) {
      if (page.action !== 'compare') continue;
      if ((await fsp.readFile(page.file)).equals(await render(page))) page.action = 'same';
      else if (conflict === 'rename') twins.push(page);
      else page.action = conflict;
    }
    // The rest need a name of their own. This comes last, so that a number never takes the
    // name of a page that could have kept it.
    for (const page of twins) {
      const names = await namesIn(page.home.dir);
      const name = numbered(page.home.dir, names, page.leaf, '.md');
      names.set(fold(name), { name, page: true });
      page.action = 'add';
      page.taken = true;
      page.leaf = name.slice(0, -3);
      page.id = joinId(page.home.id, page.leaf);
    }

    // A file comes along if a page that does needs it, or if no page mentions it at all.
    const mentioned = new Set();
    for (const page of bundle.pages) {
      const bytes = await fsp.readFile(page.staged.file);
      for (const ref of findRefs((own ? bytes : toUtf8(bytes)).toString('utf8'))) {
        const { file } = aim(ref, page);
        if (!file || !file.slot) continue;
        mentioned.add(file);
        if (page.action !== 'skip') file.slot.wanted = true;
      }
    }
    for (const file of bundle.files) if (!mentioned.has(file)) file.slot.wanted = true;

    const folders = [];
    for (const parts of bundle.folders) folders.push(await homeOf(parts));
    return { target, homes, folders, render, renumber, placeOf, deepest: joined ? deepest : null };
  }

  // ---------- 3. put in place ----------
  async function carryOut(bundle, planned, staging) {
    const { target, homes, folders, render, renumber, placeOf, deepest } = planned;
    const made = new Set();   // ids of new pages, and of new folders with a "/" after them
    const placed = new Set(); // files that have been put in
    const undo = [];
    const result = {
      pages: [], folders: [], assets: 0, renamed: [], skipped: [],
      replaced: [], unchanged: [], foldersRenamed: [], assetsReused: 0, assetsRenamed: [], ignored: bundle.ignored, warnings: [...bundle.warnings],
    };
    for (const [id, home] of homes) {
      const asked = joinId(target.id, id);
      if (id && fold(asked) !== fold(home.id)) result.foldersRenamed.push({ from: asked, to: home.id });
    }
    if (deepest !== null) result.warnings.push(`Folders can only go ${deepest} deep here, so deeper ones were joined into one.`);

    async function makeFolder(home) {
      if (!home.toMake) return;
      await makeFolder(home.parent);
      await fsp.mkdir(home.dir);
      home.toMake = false;
      undo.push(() => fsp.rmdir(home.dir));
      if (fold(home.id.split('/')[0]) === ASSETS) return;
      made.add(`${home.id}/`);
      result.folders.push(home.id);
    }
    async function put(from, file, time) {
      await putNew(from, file);
      undo.push(() => fsp.rm(file, { force: true }));
      // Keep the date the file had, if it is a believable one.
      if (time && time.getFullYear() > 1980 && time.getTime() < Date.now()) await fsp.utimes(file, new Date(), time).catch(() => {});
    }

    async function putFile(file) {
      const { slot } = file;
      if (!slot.wanted) return;
      if (slot.there || placed.has(slot)) { result.assetsReused += 1; return; }
      await makeFolder(slot.home);
      for (let tries = 0; ; tries++) {
        try { await put(slot.staged.file, path.join(slot.home.dir, slot.name), slot.time); break; } catch (err) {
          if (err.code !== 'EEXIST' || tries > 99) throw err;
          await renumber(file);
        }
      }
      placed.add(slot);
      result.assets += 1;
      const asked = joinId(slot.home.id, nfc(file.base + file.ext));
      if (fold(asked) !== fold(placeOf(file))) result.assetsRenamed.push({ from: asked, to: placeOf(file) });
    }

    // The old page goes to the trash first: a second link to it, so that the page itself
    // is there at every moment, until the new text takes its place in one step.
    async function replace(page, data) {
      const copy = staging.next();
      await fsp.link(page.file, copy).catch(() => fsp.copyFile(page.file, copy));
      const kept = await store.toTrash(copy, leafOf(page.id), '.md', { kind: 'page', from: page.id, after: leafOf(page.id) });
      undo.push(() => fsp.rename(kept, page.file));
      await writeAtomic(page.file, data);
    }

    async function putPage(page) {
      if (page.action === 'same' || page.action === 'skip') {
        result.skipped.push(page.id);
        if (page.action === 'same') result.unchanged.push(page.id);
        return;
      }
      const data = await render(page);
      await makeFolder(page.home);
      if (page.action === 'replace') {
        await replace(page, data);
        result.replaced.push(page.id);
      } else {
        const ready = staging.next();
        await fsp.writeFile(ready, data, { flag: 'wx' });
        await put(ready, path.join(page.home.dir, `${page.leaf}.md`), page.time);
        made.add(page.id);
      }
      result.pages.push(page.id);
      if (fold(leafOf(page.path)) === fold(leafOf(page.id))) return;
      result.renamed.push({ from: joinId(target.id, page.path), to: page.id, reason: page.taken ? 'taken' : 'not allowed' });
    }

    // The order of the new pages and folders, as it was where they came from.
    async function putOrder() {
      if (!bundle.order || !made.size) return;
      const { lists, raw } = bundle.order;
      const asItWas = !target.id && !bundle.from && bundle.pages.every((page) => page.id === page.path)
        && [...homes].every(([id, home]) => home.id === id);
      if (asItWas && lists.size && !(await isThere(ORDER_FILE))) {
        await writeAtomic(ORDER_FILE, raw);
        return;
      }
      const pageAt = new Map(bundle.pages.map((page) => [page.path, page.id]));
      const order = await store.readOrder();
      let changed = false;
      for (const [id, list] of lists) {
        const home = homes.get(id);
        if (!home) continue;
        const theirs = new Set(); // what those children are called here, if they came to this folder
        for (const key of list) {
          const end = key.endsWith('/') ? '/' : '';
          const here = end ? homes.get(joinId(id, key.slice(0, -1)))?.id : pageAt.get(joinId(id, key));
          if (here && parentOf(here) === home.id) theirs.add(leafOf(here) + end);
        }
        const isNew = (key) => made.has(joinId(home.id, key));
        if (![...theirs].some(isNew)) continue;
        const there = (await store.childKeys(home, order)).filter((key) => !isNew(key));
        order.set(home.id, weave(there, [...theirs]));
        changed = true;
      }
      if (changed) await store.writeOrder(order);
    }

    try {
      if (bundle.files.length) await store.makeDir(path.join(VAULT, ASSETS));
      for (const file of bundle.files) await putFile(file);
      for (const page of bundle.pages) await putPage(page);
      for (const home of folders) await makeFolder(home);
      await putOrder();
    } catch (err) {
      for (const step of undo.reverse()) await step().catch(() => {});
      throw err;
    }

    // List what came in the way the sidebar shows it.
    const { pages, folders: shown } = await store.listing();
    const rank = new Map([...pages, ...shown].map((id, i) => [id, i]));
    const bySidebar = (a, b) => (rank.get(a) ?? Infinity) - (rank.get(b) ?? Infinity);
    result.pages.sort(bySidebar);
    result.folders.sort(bySidebar);
    return result;
  }

  // Say what went wrong in words that help, for the few things that can.
  function explain(err) {
    if (err.code === 'ENOSPC' || err.code === 'EDQUOT') return new HttpError(507, 'There is not enough room on the disk for this import. Nothing was added.');
    if (err.code === 'ENAMETOOLONG') return new HttpError(400, 'Some names in this zip are too long for this computer. Nothing was added.');
    if (err.code === 'EEXIST') return new HttpError(409, 'The notes folder changed during the import, so it was stopped. Nothing was added; please try again.');
    return err;
  }

  /**
   * Import a file that has been uploaded.
   * @param {{ file: string, size: number }} upload where it is; this does not remove it
   * @param {{ name: string, zip: boolean, folder: string, conflict: 'rename' | 'skip' | 'replace' }} options
   */
  async function run(upload, { name, zip, folder, conflict }) {
    const staging = createStaging();
    try {
      let bundle;
      if (zip) {
        bundle = await unpack(upload, staging);
        if (!bundle.own) await setAttachmentsApart(bundle);
      } else {
        const page = { path: name, folder: [], name, staged: { file: upload.file }, inAssets: false };
        bundle = { own: false, pages: [page], files: [], folders: [], order: null, from: '', ignored: 0, warnings: [] };
      }
      bundle.from = bundle.order?.from || '';
      return await store.exclusive(async () => {
        const target = await store.mustFolder(folder);
        return carryOut(bundle, await plan(bundle, target, conflict), staging);
      });
    } catch (err) {
      throw explain(err);
    } finally {
      await staging.clear();
    }
  }

  return { run };
};

Object.assign(module.exports, { isHidden, isJunk, fold, nfc, leafOf, parseOrder, toUtf8, weave });

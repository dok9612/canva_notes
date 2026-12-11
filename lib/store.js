// Vault storage for Canvas Notes: pages, folders, their order, the trash and search.
// server.js owns HTTP; everything that reads or changes the notes folder lives here.
'use strict';

const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const ASSETS = 'assets';
const MAX_DEPTH = 3;   // how deep the app will nest folders it makes or moves
const READ_DEPTH = 8;  // how deep an existing notes folder is read (one made in Obsidian, say)
const SNIPPET = 160;
const HITS_PER_PAGE = 10;
const STAMP = /^(.*) (\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z$/;
const MARKER = /^<!-- box (.*?) -->\s*$/;

const nfc = (s) => String(s).normalize('NFC');
// Two names that fold to the same text are the same file on a Mac, so they clash everywhere.
const fold = (s) => nfc(s).toLowerCase();
const byName = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
const joinId = (folder, name) => (folder ? `${folder}/${name}` : name);
const leafOf = (id) => id.slice(id.lastIndexOf('/') + 1);
const parentOf = (id) => (id.includes('/') ? id.slice(0, id.lastIndexOf('/')) : '');
const depthOf = (folderId) => (folderId ? folderId.split('/').length : 0);
const revOf = (data) => crypto.createHash('sha256').update(data).digest('hex').slice(0, 16);
const strings = (list) => [...new Set(list.filter((x) => typeof x === 'string'))];
const stampOf = (time) => new Date(time).toISOString().replace(/[:.]/g, '-');

// Shorten a name to fit a file system's limit (255 bytes) without splitting a character.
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

// Sort things the way the sidebar shows them: listed ones in list order, then the rest by name.
function arrange(items, keyOf, list = []) {
  const rank = new Map();
  list.forEach((key, i) => { if (!rank.has(key)) rank.set(key, i); });
  const at = (item) => (rank.has(keyOf(item)) ? rank.get(keyOf(item)) : Infinity);
  const plain = (item) => keyOf(item).replace(/\/$/, '');
  return [...items].sort((a, b) => {
    const ra = at(a);
    const rb = at(b);
    return ra === rb ? byName(plain(a), plain(b)) : ra - rb;
  });
}

// Change [[links]] in a page's text; rename(target) gives the new target, or null to keep it.
// Embeds (![[file]]), code blocks and `code` are left exactly as written.
function rewriteLinks(text, rename) {
  let fence = null;
  return text.split('\n').map((line) => {
    if (MARKER.test(line)) { fence = null; return line; }
    const mark = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (mark) {
      if (!fence) fence = mark[1];
      else if (mark[1][0] === fence[0] && mark[1].length >= fence.length && !mark[2].trim()) fence = null;
      return line;
    }
    if (fence || !line.includes('[[')) return line;
    return line.replace(/(`+).*?\1|(!?)\[\[([^[\]\n]+?)\]\]/g, (all, tick, bang, inner) => {
      if (tick || bang) return all;
      const bar = inner.indexOf('|');
      const target = bar < 0 ? inner : inner.slice(0, bar);
      const next = target.trim() ? rename(nfc(target.trim())) : null;
      if (next === null || next === undefined) return all;
      return `[[${target.replace(target.trim(), () => next)}${bar < 0 ? '' : inner.slice(bar)}]]`;
    });
  }).join('\n');
}

function snippetOf(line, needle) {
  const clean = line.replace(/\s+/g, ' ').trim();
  if (clean.length <= SNIPPET) return clean;
  const at = Math.max(0, fold(clean).indexOf(needle));
  const start = Math.max(0, Math.min(at - 60, clean.length - SNIPPET));
  return `${start ? '…' : ''}${clean.slice(start, start + SNIPPET)}${start + SNIPPET < clean.length ? '…' : ''}`;
}

module.exports = function createStore({ VAULT, META_DIR, HttpError, cleanPageName, writeAtomic, onChange = () => {} }) {
  const ORDER_FILE = path.join(META_DIR, 'order.json');
  const TRASH_DIR = path.join(VAULT, '.trash');
  const TRASH_INDEX = path.join(TRASH_DIR, '.index.json');

  // ---------- one change at a time ----------
  // Every change to the notes folder waits its turn, so two requests (a phone and a
  // laptop, say) can never interleave their writes to a page, the order or the trash.
  let queue = Promise.resolve();
  function exclusive(task) {
    const run = queue.then(task);
    queue = run.then(() => { onChange(); }, () => {});
    return run;
  }

  // A notes folder that is gone must never look like one with no notes in it, or be made
  // again: the app would show an empty list, and write on the wrong disk.
  const noVault = () => new HttpError(503, 'The notes folder is not there. Was it moved, or is its disk not connected?');

  // The app's own folders may be links, as in a notes folder that came from someone else,
  // but never to a place outside it: "Empty trash" would delete what is there.
  async function staysInside(dir) {
    const [root, real] = await Promise.all([VAULT, dir].map((p) => fsp.realpath(p).catch(() => '')));
    return root !== '' && real.startsWith(root + path.sep);
  }
  async function makeDir(dir) {
    try { await fsp.mkdir(dir); } catch (err) {
      if (err.code === 'ENOENT') throw noVault();
      if (err.code !== 'EEXIST') throw err;
      if (await staysInside(dir)) return;
      throw new HttpError(400, `The “${path.basename(dir)}” folder is a link to a place outside the notes folder, so nothing is put there.`);
    }
  }

  // ---------- finding things ----------
  // Paths are never built from what a request asks for. A requested id is only ever
  // matched against the entries really in a directory, so it cannot leave the notes
  // folder, reach a hidden entry, follow a link out, or name the assets folder.
  async function readDir(dir, isRoot) {
    let entries = [];
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch (err) {
      if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') throw err;
    }
    const pages = [];
    const folders = [];
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      if (e.isFile() && e.name.endsWith('.md') && e.name.length > 3) pages.push({ name: nfc(e.name.slice(0, -3)), disk: e.name });
      else if (e.isDirectory() && !(isRoot && fold(e.name) === ASSETS)) folders.push({ name: nfc(e.name), disk: e.name });
    }
    return { pages, folders, disk: entries.map((e) => e.name) };
  }

  // The entry a requested name means: that exact name; else the same name in another
  // case, as a Mac's file system would have it; else the name once cleaned.
  function pick(list, want) {
    const match = (name) => list.find((e) => e.name === name) || list.find((e) => fold(e.name) === fold(name));
    const hit = match(nfc(want));
    if (hit || !want.trim() || want.trim().startsWith('.')) return hit;
    try { return match(cleanPageName(want)); } catch { return undefined; }
  }

  async function findFolder(id) {
    if (typeof id !== 'string') return null;
    if (id === '') return { id: '', dir: VAULT };
    const parts = id.split('/');
    if (parts.length > READ_DEPTH) return null;
    let dir = VAULT;
    const names = [];
    for (const part of parts) {
      const hit = pick((await readDir(dir, dir === VAULT)).folders, part);
      if (!hit) return null;
      dir = path.join(dir, hit.disk);
      names.push(hit.name);
    }
    return { id: names.join('/'), dir };
  }

  async function findPage(id) {
    if (typeof id !== 'string') return null;
    const cut = id.lastIndexOf('/');
    const folder = cut < 0 ? { id: '', dir: VAULT } : cut === 0 ? null : await findFolder(id.slice(0, cut));
    if (!folder) return null;
    const hit = pick((await readDir(folder.dir, folder.id === '')).pages, id.slice(cut + 1));
    if (!hit) return null;
    return { id: joinId(folder.id, hit.name), name: hit.name, disk: hit.disk, folder, file: path.join(folder.dir, hit.disk) };
  }

  async function mustPage(id) {
    if (typeof id !== 'string' || !id.trim()) throw new HttpError(400, 'A page needs a name.');
    const page = await findPage(id);
    if (!page) throw new HttpError(404, 'No such page');
    return page;
  }

  async function mustFolder(id, { root = true } = {}) {
    if (typeof id !== 'string') throw new HttpError(400, 'A folder needs a name.');
    // "DSA/" is how the order file writes a folder, so take that for "DSA" too.
    const folder = await findFolder(id.length > 1 && id.endsWith('/') ? id.slice(0, -1) : id);
    if (!folder) throw new HttpError(404, 'No such folder');
    if (!root && !folder.id) throw new HttpError(400, 'A folder needs a name.');
    return folder;
  }

  // A name for something about to exist. Unlike a lookup, this does become part of a
  // path, so it is always cleaned first: no slashes, no leading dots.
  function newName(raw, what) {
    let name;
    try { name = cleanPageName(raw); } catch { throw new HttpError(400, `A ${what} needs a name.`); }
    return name;
  }

  // Split the id something is about to get into the folder it goes in and its new name.
  async function destination(to, what) {
    if (typeof to !== 'string') throw new HttpError(400, `A ${what} needs a name.`);
    const cut = to.lastIndexOf('/');
    const leaf = newName(to.slice(cut + 1), what);
    return { home: await mustFolder(cut < 0 ? '' : to.slice(0, cut)), leaf };
  }

  function refuseReserved(home, name) {
    if (!home.id && fold(name) === ASSETS) {
      throw new HttpError(400, 'The “assets” folder holds attachments, so a folder cannot have that name.');
    }
  }

  const tooLong = (err) => (err.code === 'ENAMETOOLONG' ? new HttpError(400, 'That name is too long.') : err);

  // ---------- the tree ----------
  async function walk(dir, id, depth, order) {
    const { pages, folders } = await readDir(dir, depth === 0);
    const seen = new Set();
    const fresh = (key) => !seen.has(key) && seen.add(key);
    const nodes = await Promise.all([
      ...pages.filter((p) => fresh(p.name)).map(async (p) => {
        const file = path.join(dir, p.disk);
        try {
          return { type: 'page', id: joinId(id, p.name), name: p.name, mtime: Math.round((await fsp.stat(file)).mtimeMs), file };
        } catch { return null; }
      }),
      ...folders.filter((f) => fresh(`${f.name}/`)).map(async (f) => {
        const sub = joinId(id, f.name);
        const children = depth + 1 < READ_DEPTH ? await walk(path.join(dir, f.disk), sub, depth + 1, order) : [];
        return { type: 'folder', id: sub, name: f.name, children, dir: path.join(dir, f.disk) };
      }),
    ]);
    return arrange(nodes.filter(Boolean), keyOf, order.get(id));
  }
  const keyOf = (node) => (node.type === 'folder' ? `${node.name}/` : node.name);

  // Every page, in sidebar order, with the file it lives in.
  function pagesIn(nodes, out = []) {
    for (const node of nodes) {
      if (node.type === 'page') out.push(node); else pagesIn(node.children, out);
    }
    return out;
  }
  function foldersIn(nodes, out = []) {
    for (const node of nodes) {
      if (node.type === 'folder') { out.push(node); foldersIn(node.children, out); }
    }
    return out;
  }
  const publicNode = (node) => (node.type === 'page'
    ? { type: 'page', id: node.id, name: node.name, mtime: node.mtime }
    : { type: 'folder', id: node.id, name: node.name, children: node.children.map(publicNode) });

  async function listing() {
    const nodes = await walk(VAULT, '', 0, await readOrder());
    return { pages: pagesIn(nodes).map((p) => p.id), folders: foldersIn(nodes).map((f) => f.id), tree: nodes.map(publicNode) };
  }

  // ---------- order ----------
  // order.json maps a folder id ("" is the top) to the names of its children in sidebar
  // order; a name ending in "/" is a folder. The first version was a plain list of the
  // top-level pages, which reads as the list for "".
  async function readOrder() {
    const order = new Map();
    let saved;
    try { saved = JSON.parse(await fsp.readFile(ORDER_FILE, 'utf8')); } catch { return order; }
    if (Array.isArray(saved)) return order.set('', strings(saved));
    const lists = saved && typeof saved === 'object' ? saved.order : null;
    if (Array.isArray(lists)) return order.set('', strings(lists));
    if (lists && typeof lists === 'object') {
      for (const [key, list] of Object.entries(lists)) if (Array.isArray(list)) order.set(nfc(key), strings(list));
    }
    return order;
  }

  // Before this version first replaces order.json, keep what was there if it is the old
  // list form (order.v1.json) or cannot be read at all (order.damaged.json).
  let orderKept = false;
  async function keepOldOrder() {
    orderKept = true;
    let raw;
    try { raw = await fsp.readFile(ORDER_FILE, 'utf8'); } catch { return; }
    if (!raw.trim()) return;
    let kind = 'damaged';
    try {
      const saved = JSON.parse(raw);
      if (Array.isArray(saved)) kind = 'v1';
      else if (saved && typeof saved === 'object' && saved.order && typeof saved.order === 'object') kind = null;
    } catch { /* damaged */ }
    if (kind) await fsp.writeFile(path.join(META_DIR, `order.${kind}.json`), raw).catch(() => {});
  }

  async function writeOrder(order) {
    await fsp.mkdir(META_DIR, { recursive: true });
    if (!orderKept) await keepOldOrder();
    const lists = [...order].filter(([, list]) => list.length).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    await writeAtomic(ORDER_FILE, JSON.stringify({ version: 2, order: Object.fromEntries(lists) }, null, 2));
  }

  // A folder's children as they are shown now, as order keys.
  async function childKeys(folder, order) {
    const { pages, folders } = await readDir(folder.dir, folder.id === '');
    const keys = new Set([...pages.map((p) => p.name), ...folders.map((f) => `${f.name}/`)]);
    return arrange([...keys], (key) => key, order.get(folder.id));
  }

  // Put a child at a place in its folder: at an index, after a sibling, or at the end.
  async function place(order, folder, key, { index, after } = {}) {
    const keys = (await childKeys(folder, order)).filter((k) => k !== key);
    let at = keys.length;
    if (Number.isInteger(index)) at = Math.max(0, Math.min(index, keys.length));
    else if (after === '') at = 0;
    else if (typeof after === 'string' && keys.includes(after)) at = keys.indexOf(after) + 1;
    keys.splice(at, 0, key);
    order.set(folder.id, keys);
  }
  function unlist(order, folderId, key) {
    if (order.has(folderId)) order.set(folderId, order.get(folderId).filter((k) => k !== key));
  }
  // Where a child sits, so the trash can put it back: the sibling before it ("" = first).
  async function placeOf(order, folder, key) {
    const keys = await childKeys(folder, order);
    const i = keys.indexOf(key);
    return i > 0 ? keys[i - 1] : '';
  }
  // The lists of a folder and everything in it, keyed relative to that folder.
  function takeLists(order, id) {
    const taken = {};
    for (const [key, list] of [...order]) {
      if (key !== id && !key.startsWith(`${id}/`)) continue;
      taken[key.slice(id.length + 1)] = list;
      order.delete(key);
    }
    return taken;
  }
  function giveLists(order, id, lists) {
    for (const [rel, list] of Object.entries(lists || {})) {
      if (Array.isArray(list)) order.set(rel ? `${id}/${nfc(rel)}` : id, strings(list));
    }
  }

  async function setOrder(parent, list) {
    return exclusive(async () => {
      const folder = await mustFolder(parent);
      const order = await readOrder();
      const real = new Set(await childKeys(folder, order));
      // Children are named, not given by id; forgive a full id all the same.
      const prefix = folder.id ? `${folder.id}/` : '';
      const keys = strings(list).map(nfc)
        .map((key) => (prefix && key.startsWith(prefix) && key.length > prefix.length ? key.slice(prefix.length) : key));
      order.set(folder.id, [...new Set(keys)].filter((key) => real.has(key)));
      await writeOrder(order);
      return listing();
    });
  }

  // ---------- pages ----------
  async function readPage(id) {
    const page = await mustPage(id);
    let data;
    try { data = await fsp.readFile(page.file); } catch { throw new HttpError(404, 'No such page'); }
    return { name: page.id, content: data.toString('utf8'), rev: revOf(data) };
  }

  // Save a page. With baseRev (the rev the writer last saw) a save is refused when the
  // file has changed underneath it, and the answer carries the file as it is now.
  function savePage(id, content, baseRev) {
    return exclusive(async () => {
      const page = await mustPage(id);
      const next = Buffer.from(content, 'utf8');
      const rev = revOf(next);
      let current = null;
      try { current = await fsp.readFile(page.file); } catch { /* written below */ }
      // The same bytes again (a retry after a lost answer, say) is never a conflict.
      if (current && current.equals(next)) return { ok: true, rev };
      if (baseRev !== undefined && baseRev !== null && current && revOf(current) !== String(baseRev)) {
        return { conflict: true, rev: revOf(current), content: current.toString('utf8') };
      }
      await writeAtomic(page.file, next);
      return { ok: true, rev };
    });
  }

  async function writeNewFile(file, data) {
    const fh = await fsp.open(file, 'wx');
    try {
      await fh.writeFile(data);
      await fh.sync();
    } catch (err) {
      await fsp.rm(file, { force: true });
      throw err;
    } finally { await fh.close(); }
  }

  // Make something under the first free name: "Untitled", "Untitled 2", …
  // Free means no entry of that name in any case, hidden ones included.
  async function makeUnique(home, base, ext, make) {
    const taken = new Set((await readDir(home.dir, home.id === '')).disk.map(fold));
    for (let i = 1; i < 10000; i++) {
      const name = i === 1 ? base : `${base} ${i}`;
      if (taken.has(fold(name + ext))) continue;
      try {
        await make(path.join(home.dir, name + ext));
        return name;
      } catch (err) {
        if (err.code !== 'EEXIST') throw tooLong(err);
      }
    }
    throw new HttpError(409, 'Too many things share that name.');
  }

  function createPage({ name, folder, after, content } = {}) {
    return exclusive(async () => {
      let leaf = typeof name === 'string' && name ? name : 'Untitled';
      let home;
      // Without a folder, a name written as a path ("DSA/Graphs") says where the page goes.
      if (folder === undefined || folder === null) ({ home, leaf } = await destination(leaf, 'page'));
      else { home = await mustFolder(folder); leaf = newName(leaf, 'page'); }
      const data = Buffer.from(typeof content === 'string' ? content : '', 'utf8');
      const made = await makeUnique(home, leaf, '.md', (file) => writeNewFile(file, data));
      const order = await readOrder();
      const sibling = typeof after === 'string' ? await findPage(after) : null;
      await place(order, home, made, { after: sibling && sibling.folder.id === home.id ? sibling.name : undefined });
      await writeOrder(order);
      return { name: joinId(home.id, made), rev: revOf(data) };
    });
  }

  // Move a page's file to a folder and name, keeping the order and other pages' links right.
  async function relocatePage(page, home, leaf, disk, where) {
    const same = home.id === page.folder.id;
    if (same && disk === page.disk && !where) return page.id;
    const others = (await readDir(home.dir, home.id === '')).disk.filter((name) => !(same && name === page.disk));
    if (others.some((name) => fold(name) === fold(disk))) throw new HttpError(409, `A page named “${leaf}” already exists.`);
    const order = await readOrder();
    const before = same && !where ? await childKeys(home, order) : null;
    if (disk !== page.disk || !same) {
      try { await fsp.rename(page.file, path.join(home.dir, disk)); } catch (err) { throw tooLong(err); }
    }
    if (before) order.set(home.id, before.map((key) => (key === page.name ? leaf : key)));
    else {
      unlist(order, page.folder.id, page.name);
      await place(order, home, leaf, where || {});
    }
    await writeOrder(order);
    const id = joinId(home.id, leaf);
    if (id !== page.id) await relink((target) => (target === page.id ? id : null));
    return id;
  }

  function renamePage(from, to) {
    return exclusive(async () => {
      const page = await mustPage(from);
      if (typeof to === 'string' && nfc(to) === page.id) return { name: page.id };
      const { home, leaf } = await destination(to, 'page');
      if (home.id === page.folder.id && leaf === page.name) return { name: page.id };
      return { name: await relocatePage(page, home, leaf, `${leaf}.md`, null) };
    });
  }

  function movePage(id, folder, index) {
    return exclusive(async () => {
      const page = await mustPage(id);
      const home = await mustFolder(folder);
      const where = Number.isInteger(index) ? { index } : home.id === page.folder.id ? null : {};
      return { name: await relocatePage(page, home, page.name, page.disk, where) };
    });
  }

  function duplicatePage(id) {
    return exclusive(async () => {
      const page = await mustPage(id);
      const data = await fsp.readFile(page.file);
      const base = newName(`${page.name.slice(0, 110)} copy`, 'page');
      const made = await makeUnique(page.folder, base, '.md', (file) => writeNewFile(file, data));
      const order = await readOrder();
      await place(order, page.folder, made, { after: page.name });
      await writeOrder(order);
      return { name: joinId(page.folder.id, made), rev: revOf(data) };
    });
  }

  function deletePage(id) {
    return exclusive(async () => {
      const page = await mustPage(id);
      const order = await readOrder();
      const meta = { kind: 'page', from: page.id, after: await placeOf(order, page.folder, page.name) };
      await toTrash(page.file, page.name, '.md', meta);
      unlist(order, page.folder.id, page.name);
      await writeOrder(order);
      return { ok: true };
    });
  }

  // ---------- links ----------
  // After a page gets a new id, point other pages' [[links]] at it. Only links that
  // name the old id exactly are changed, each file is replaced atomically, and a file
  // that is not clean UTF-8 is left alone rather than risk damaging it.
  async function relink(rename) {
    const pages = pagesIn(await walk(VAULT, '', 0, new Map()));
    let changed = 0;
    for (const page of pages) {
      try {
        const data = await fsp.readFile(page.file);
        if (!data.includes('[[')) continue;
        const text = data.toString('utf8');
        if (!Buffer.from(text, 'utf8').equals(data)) continue;
        const next = rewriteLinks(text, rename);
        if (next === text) continue;
        await writeAtomic(page.file, next);
        changed += 1;
      } catch { /* links are a courtesy; the rename itself has already worked */ }
    }
    return changed;
  }

  // ---------- folders ----------
  function createFolder({ name, parent } = {}) {
    return exclusive(async () => {
      const home = await mustFolder(typeof parent === 'string' ? parent : '');
      if (depthOf(home.id) >= MAX_DEPTH) throw new HttpError(400, `Folders can only go ${MAX_DEPTH} deep.`);
      const leaf = newName(typeof name === 'string' && name ? name : 'New folder', 'folder');
      refuseReserved(home, leaf);
      const made = await makeUnique(home, leaf, '', (dir) => fsp.mkdir(dir));
      const order = await readOrder();
      takeLists(order, joinId(home.id, made));
      await place(order, home, `${made}/`);
      await writeOrder(order);
      return { id: joinId(home.id, made) };
    });
  }

  // How many levels of folders sit inside a directory.
  async function heightOf(dir, depth = 0) {
    if (depth >= READ_DEPTH) return 0;
    const { folders } = await readDir(dir, false);
    const below = await Promise.all(folders.map((f) => heightOf(path.join(dir, f.disk), depth + 1)));
    return folders.length ? 1 + Math.max(...below) : 0;
  }

  async function countPages(dir, depth = 0) {
    const { pages, folders } = await readDir(dir, false);
    if (depth >= READ_DEPTH) return pages.length;
    const below = await Promise.all(folders.map((f) => countPages(path.join(dir, f.disk), depth + 1)));
    return below.reduce((sum, n) => sum + n, pages.length);
  }

  function renameFolder(from, to, index) {
    return exclusive(async () => {
      const folder = await mustFolder(from, { root: false });
      const { home, leaf } = await destination(to, 'folder');
      const id = joinId(home.id, leaf);
      const parent = parentOf(folder.id);
      const same = home.id === parent;
      const where = Number.isInteger(index) ? { index } : null;
      if (same && leaf === leafOf(folder.id) && !where) return { id: folder.id };
      if (home.id === folder.id || home.id.startsWith(`${folder.id}/`)) throw new HttpError(400, 'A folder cannot be moved into itself.');
      refuseReserved(home, leaf);
      const depth = depthOf(id);
      if (depth > depthOf(folder.id) && depth + await heightOf(folder.dir) > MAX_DEPTH) {
        throw new HttpError(400, `Folders can only go ${MAX_DEPTH} deep.`);
      }
      const disk = path.basename(folder.dir);
      const others = (await readDir(home.dir, home.id === '')).disk.filter((name) => !(same && name === disk));
      if (others.some((name) => fold(name) === fold(leaf))) throw new HttpError(409, `A folder named “${leaf}” already exists.`);

      const order = await readOrder();
      const before = same && !where ? await childKeys(home, order) : null;
      if (id !== folder.id) {
        try { await fsp.rename(folder.dir, path.join(home.dir, leaf)); } catch (err) { throw tooLong(err); }
        giveLists(order, id, takeLists(order, folder.id));
      }
      const oldKey = `${leafOf(folder.id)}/`;
      if (before) order.set(home.id, before.map((key) => (key === oldKey ? `${leaf}/` : key)));
      else {
        unlist(order, parent, oldKey);
        await place(order, home, `${leaf}/`, where || {});
      }
      await writeOrder(order);
      if (id !== folder.id) {
        await relink((target) => (target.startsWith(`${folder.id}/`) ? id + target.slice(folder.id.length) : null));
      }
      return { id };
    });
  }

  function deleteFolder(id) {
    return exclusive(async () => {
      const folder = await mustFolder(id, { root: false });
      const parent = await mustFolder(parentOf(folder.id));
      const name = leafOf(folder.id);
      const pages = await countPages(folder.dir);
      const order = await readOrder();
      const after = await placeOf(order, parent, `${name}/`);
      const meta = { kind: 'folder', from: folder.id, after, order: takeLists(order, folder.id) };
      await toTrash(folder.dir, name, '', meta);
      unlist(order, parent.id, `${name}/`);
      await writeOrder(order);
      return { ok: true, pages };
    });
  }

  // ---------- trash ----------
  // A deleted page becomes .trash/<name> <time>.md and a deleted folder .trash/<name> <time>/,
  // so the trash still reads well in Finder. Where each one came from is kept in
  // .trash/.index.json; an entry the index does not know (one deleted by an older
  // version, or dropped in by hand) is taken to have come from the top level.
  async function readTrashIndex() {
    const index = new Map();
    try {
      const saved = JSON.parse(await fsp.readFile(TRASH_INDEX, 'utf8'));
      for (const [entry, meta] of Object.entries(saved.items)) if (meta && typeof meta === 'object') index.set(entry, meta);
    } catch { /* none yet, or damaged: entries then count as legacy ones */ }
    return index;
  }
  async function writeTrashIndex(index) {
    await writeAtomic(TRASH_INDEX, JSON.stringify({ version: 1, items: Object.fromEntries(index) }, null, 2));
  }

  async function toTrash(source, name, ext, meta) {
    await fsp.mkdir(TRASH_DIR, { recursive: true });
    const base = clip(name, 200);
    let time = Date.now();
    let entry = `${base} ${stampOf(time)}${ext}`;
    const taken = new Set((await fsp.readdir(TRASH_DIR)).map(fold));
    while (taken.has(fold(entry))) entry = `${base} ${stampOf(time += 1)}${ext}`;
    const index = await readTrashIndex();
    await fsp.rename(source, path.join(TRASH_DIR, entry));
    index.set(entry, { ...meta, deletedAt: new Date(time).toISOString() });
    await writeTrashIndex(index);
    return path.join(TRASH_DIR, entry);
  }

  async function trashItems() {
    let entries;
    try { entries = await fsp.readdir(TRASH_DIR, { withFileTypes: true }); } catch { return []; }
    const index = await readTrashIndex();
    const items = [];
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const kind = e.isDirectory() ? 'folder' : e.isFile() && e.name.endsWith('.md') ? 'page' : null;
      if (!kind) continue;
      const full = path.join(TRASH_DIR, e.name);
      const meta = index.get(e.name);
      const known = meta && meta.kind === kind && typeof meta.from === 'string' && meta.from
        && typeof meta.deletedAt === 'string' && !Number.isNaN(Date.parse(meta.deletedAt));
      const item = { id: e.name, name: '', kind, from: '', deletedAt: '', full, meta: known ? meta : {} };
      if (known) {
        item.from = nfc(meta.from);
        item.deletedAt = new Date(meta.deletedAt).toISOString();
      } else {
        const base = nfc(kind === 'page' ? e.name.slice(0, -3) : e.name);
        const m = STAMP.exec(base);
        item.from = m ? m[1] : base;
        const when = m ? Date.parse(`${m[2]}T${m[3]}:${m[4]}:${m[5]}.${m[6]}Z`) : NaN;
        item.deletedAt = new Date(Number.isNaN(when) ? (await fsp.stat(full).catch(() => ({ mtimeMs: 0 }))).mtimeMs : when).toISOString();
      }
      item.name = leafOf(item.from);
      if (kind === 'folder') item.pages = await countPages(full);
      items.push(item);
    }
    return items.sort((a, b) => (a.deletedAt < b.deletedAt ? 1 : a.deletedAt > b.deletedAt ? -1 : byName(a.id, b.id)));
  }
  const publicItem = ({ full, meta, ...item }) => item;

  async function listTrash() {
    return { items: (await trashItems()).map(publicItem) };
  }

  async function trashItem(id) {
    const item = typeof id === 'string' && id ? (await trashItems()).find((i) => i.id === id) : null;
    if (!item) throw new HttpError(404, 'That is not in the trash.');
    return item;
  }

  // The folder something goes back into, made again where it is gone. If it cannot be
  // made (its name is no longer allowed, say) the nearest folder that exists is used.
  async function folderAgain(id, order) {
    let home = { id: '', dir: VAULT };
    for (const part of id ? id.split('/').slice(0, READ_DEPTH) : []) {
      const hit = pick((await readDir(home.dir, home.id === '')).folders, part);
      if (hit) { home = { id: joinId(home.id, hit.name), dir: path.join(home.dir, hit.disk) }; continue; }
      try {
        const name = cleanPageName(part);
        refuseReserved(home, name);
        await fsp.mkdir(path.join(home.dir, name));
        await place(order, home, `${name}/`);
        home = { id: joinId(home.id, name), dir: path.join(home.dir, name) };
      } catch { break; }
    }
    return home;
  }

  function restore(id) {
    return exclusive(async () => {
      const item = await trashItem(id);
      const order = await readOrder();
      const page = item.kind === 'page';
      const home = await folderAgain(parentOf(item.from), order);
      let leaf;
      try { leaf = cleanPageName(leafOf(item.from)); } catch { leaf = page ? 'Untitled' : 'New folder'; }
      if (!page && !home.id && fold(leaf) === ASSETS) leaf = `${leaf} folder`;
      const made = await makeUnique(home, leaf, page ? '.md' : '', async (target) => {
        // rename() would replace a file of the same name, so look first.
        if (await fsp.lstat(target).then(() => true, () => false)) throw Object.assign(new Error('taken'), { code: 'EEXIST' });
        await fsp.rename(item.full, target);
      });
      const restored = joinId(home.id, made);
      if (!page) giveLists(order, restored, item.meta.order);
      await place(order, home, page ? made : `${made}/`, { after: item.meta.after });
      await writeOrder(order);
      const index = await readTrashIndex();
      if (index.delete(item.id)) await writeTrashIndex(index);
      return { name: restored, kind: item.kind };
    });
  }

  function purge(id) {
    return exclusive(async () => {
      const item = await trashItem(id);
      await fsp.rm(item.full, { recursive: true, force: true });
      const index = await readTrashIndex();
      if (index.delete(item.id)) await writeTrashIndex(index);
      return { ok: true };
    });
  }

  function emptyTrash() {
    return exclusive(async () => {
      const items = await trashItems();
      for (const item of items) await fsp.rm(item.full, { recursive: true, force: true });
      await fsp.rm(TRASH_INDEX, { force: true });
      return { ok: true, removed: items.length };
    });
  }

  // ---------- search ----------
  // Plain and quick: page names first, then every line of every page, as a
  // case-insensitive substring match. Fine for a personal vault of a few thousand pages.
  async function search(text, limit) {
    const needle = fold(String(text ?? '').trim());
    const max = Math.max(1, Math.min(Number.isFinite(limit) ? Math.floor(limit) : 50, 200));
    const results = [];
    if (!needle) return { results };
    const pages = pagesIn(await walk(VAULT, '', 0, await readOrder()));
    for (const page of pages) {
      if (results.length >= max) break;
      if (fold(page.name).includes(needle)) results.push({ page: page.id, box: null, line: 0, snippet: page.name, title: true });
    }
    for (let i = 0; i < pages.length && results.length < max; i += 8) {
      const batch = pages.slice(i, i + 8);
      const texts = await Promise.all(batch.map((page) => fsp.readFile(page.file, 'utf8').catch(() => '')));
      texts.forEach((content, j) => {
        if (!fold(content).includes(needle)) return;
        let box = null;
        let hits = 0;
        const lines = content.split(/\r\n?|\n/);
        for (let n = 0; n < lines.length && hits < HITS_PER_PAGE && results.length < max; n++) {
          const marker = MARKER.exec(lines[n]);
          if (marker) {
            const attr = /(?:^|\s)id=("[^"]*"|\S+)/.exec(marker[1]);
            box = attr ? attr[1].replace(/^"|"$/g, '') : null;
          } else if (fold(lines[n]).includes(needle)) {
            results.push({ page: batch[j].id, box, line: n + 1, snippet: snippetOf(lines[n], needle) });
            hits += 1;
          }
        }
      });
    }
    return { results };
  }

  // ---------- housekeeping ----------
  // A crash in the middle of a save can leave one of writeAtomic's hidden temp files
  // behind. Clear out old ones at startup; a fresh one may belong to a save in flight.
  async function sweepTemp() {
    const dirs = [VAULT, META_DIR, TRASH_DIR, ...foldersIn(await walk(VAULT, '', 0, new Map())).map((f) => f.dir)];
    for (const dir of dirs) {
      for (const name of await fsp.readdir(dir).catch(() => [])) {
        if (!/^\..*\.[0-9a-f]{8}\.tmp$/.test(name)) continue;
        const file = path.join(dir, name);
        const stat = await fsp.lstat(file).catch(() => null);
        if (stat && stat.isFile() && Date.now() - stat.mtimeMs > 10 * 60 * 1000) await fsp.rm(file, { force: true }).catch(() => {});
      }
    }
  }

  // The directory of every folder, for watching them one by one.
  async function folderDirs() {
    return foldersIn(await walk(VAULT, '', 0, new Map())).map((f) => f.dir);
  }

  return {
    listing, setOrder, folderDirs,
    readPage, savePage, createPage, renamePage, movePage, duplicatePage, deletePage,
    createFolder, renameFolder, deleteFolder,
    listTrash, restore, purge, emptyTrash,
    search, sweepTemp,
    // For import and export (lib/import.js), which work on many pages in one change.
    makeDir, exclusive, mustPage, mustFolder, readOrder, writeOrder, childKeys, toTrash,
  };
};

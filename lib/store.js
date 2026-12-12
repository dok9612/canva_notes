// Vault storage for Canvas Notes: pages, folders, their order, the trash and search.
// server.js owns HTTP; everything that reads or changes the notes folder lives here.
'use strict';

const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const { toUtf8 } = require('./import');
const { nfc, fold, hasHeap } = require('./names');

const ASSETS = 'assets';
const MAX_DEPTH = 3;   // how deep the app will nest folders it makes or moves
const READ_DEPTH = 8;  // how deep an existing notes folder is read (one made in Obsidian, say)
const AT_ONCE = 8;     // how many pages are read or written side by side
const SNIPPET = 160;
const HITS_PER_PAGE = 10;
const STAMP = /^(.*) (\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z$/;
const MARKER = /^<!-- box (.*?) -->\s*$/;
// What the first version knew nothing of: groups, colours and edges.
const SINCE = /^<!-- box (?:.* )?(?:type=group|group=|color=|border=)/m;

const byName = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
const joinId = (folder, name) => (folder ? `${folder}/${name}` : name);
const leafOf = (id) => id.slice(id.lastIndexOf('/') + 1);
const parentOf = (id) => (id.includes('/') ? id.slice(0, id.lastIndexOf('/')) : '');
const depthOf = (folderId) => (folderId ? folderId.split('/').length : 0);
// What a page says. Another program may have saved it in another encoding (older ones on Windows
// do): read as UTF-8 it would be full of question marks, and the first change would save those.
const textOf = (data) => toUtf8(data).toString('utf8');
const revOf = (data) => crypto.createHash('sha256').update(data).digest('hex').slice(0, 16);
const strings = (list) => [...new Set(list.filter((x) => typeof x === 'string').map(nfc))];
const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const stampOf = (time) => new Date(time).toISOString().replace(/[:.]/g, '-');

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

// What may stand in running text, as the app reads it. Only the last kind can be a link to a
// page; the others may hold something that looks like one, and stay exactly as written. The
// end of \(math\) is not looked for all through a page: there could be thousands without one.
const INLINE = new RegExp([
  /(`+)(?!`)[^]*?[^`]\1(?!`)|`+/,                              // `code`
  /\$\$[^]+?\$\$|\$(?![\s$])(?:\\[^]|[^$\\])+(?<!\s)\$(?!\d)/, // $math$
  /\\\([^]{1,1000}?\\\)|\\\[[^]{1,1000}?\\\]|\\[^]/,           // \(math\), or any character after a backslash
  /(!?)\[\[([^[\]\r\n]+)\]\]/,                                 // ![[a file]] or [[a page]]
].map((re) => re.source).join('|'), 'g');

// Where the running text of a box is, as [first line, line after the last]. The app's own
// Markdown parser says so, so that what is shown as code here is what is shown as code there.
let parser = null;
function runningText(text) {
  if (!parser) {
    parser = require('../public/vendor/markdown-it.min.js')({ html: true });
    parser.core.ruler.enableOnly(['normalize', 'block']);
  }
  return parser.parse(text, {}).filter((t) => t.map && (t.type === 'inline' || t.type === 'tr_open')).map((t) => t.map);
}

// Change [[links]] in a page's text; rename(target) gives the new target, or null to keep it.
// Everything else, line endings included, comes back as it was.
function rewriteLinks(text, rename) {
  const change = (inner) => {
    // In a table the bar before the shown text is written "\|".
    const bar = inner.search(/\\?\|/);
    const name = bar < 0 ? inner : inner.slice(0, bar);
    const target = name.trim();
    // No page is called a heap of accents, and comparing one with the names there are takes a while.
    const next = target && !hasHeap(target) ? rename(nfc(target)) : null;
    return next === null ? inner : name.replace(target, () => next) + inner.slice(name.length);
  };
  // Most pages have no link to what moved; those are not taken apart at all.
  if (![...text.matchAll(/\[\[([^[\]\r\n]+)\]\]/g)].some(([, inner]) => change(inner) !== inner)) return text;

  const lines = text.split(/(?<=\n|\r(?!\n))/);
  const fix = (start, end) => {
    for (const [from, to] of runningText(lines.slice(start, end).join(''))) {
      const piece = lines.slice(start + from, start + to).join('');
      lines.fill('', start + from, start + to);
      lines[start + from] = piece.replace(INLINE, (all, _tick, embed, inner) => (inner && !embed ? `[[${change(inner)}]]` : all));
    }
  };
  // Box by box, as a code block that is never closed ends with its box.
  let start = 0;
  lines.forEach((line, i) => { if (MARKER.test(line)) { fix(start, i); start = i + 1; } });
  fix(start, lines.length);
  return lines.join('');
}

// One attribute of a box's marker line, '' if it has none of that name. A word without a "="
// is taken whole, or a very long one would be gone through from each of its letters.
function attribute(marker, name) {
  const found = [...marker.matchAll(/([\w-]+)=("[^"]*"|\S+)|[\w-]+/g)].find((m) => m[1] === name);
  return found ? found[2].replace(/^"|"$/g, '') : '';
}

function snippetOf(line, needle) {
  const clean = line.replace(/\s+/g, ' ').trim();
  if (clean.length <= SNIPPET) return clean;
  const at = Math.max(0, fold(clean).indexOf(needle));
  const start = Math.max(0, Math.min(at - 60, clean.length - SNIPPET));
  return `${start ? '…' : ''}${clean.slice(start, start + SNIPPET)}${start + SNIPPET < clean.length ? '…' : ''}`;
}

module.exports = function createStore({ VAULT, META_DIR, HttpError, cleanPageName, clip, writeAtomic, onChange = () => {} }) {
  const ORDER_FILE = path.join(META_DIR, 'order.json');
  const TRASH_DIR = path.join(VAULT, '.trash');
  const TRASH_INDEX = path.join(TRASH_DIR, '.index.json');

  // ---------- one at a time ----------
  // Every change to the notes folder waits its turn, so two requests (a phone and a
  // laptop, say) can never interleave their writes to a page, the order or the trash.
  // The list of pages takes a turn too: read half way through a move, it could miss the
  // page that is moving. What a task does as part of its turn goes ahead at once; if that
  // had to wait for the turn to end, both would wait for ever.
  let queue = Promise.resolve();
  let waiting = 0;
  let turn = null;
  const within = new AsyncLocalStorage();
  function exclusive(task) {
    if (turn && within.getStore() === turn) return new Promise((resolve) => { resolve(task()); });
    waiting += 1;
    const run = queue.then(() => { turn = {}; return within.run(turn, task); });
    queue = run.catch(() => {}).then(() => { turn = null; waiting -= 1; });
    return run;
  }

  // Every change has one step that counts (a file is written or moved) and things that
  // follow from it: its place in the order, a note in the trash, links in other pages.
  // When one of those fails (a full disk, say) the change itself still stands, so it is
  // logged and not reported as if nothing had happened.
  const minor = async (what, task) => {
    try { await task(); } catch (err) { console.error(`${what}: ${err.message}`); }
  };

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
    await readDir(VAULT, true); // not in the empty place where the notes folder was
    try { await fsp.mkdir(dir); } catch (err) {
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
    // At least `assets` is in there, so one with nothing in it is only the empty place
    // where a disk would be.
    if (isRoot && !entries.length) throw noVault();
    const pages = [];
    const folders = [];
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      if (e.isFile() && e.name.endsWith('.md') && e.name.length > 3) pages.push({ name: nfc(e.name.slice(0, -3)), disk: e.name });
      else if (e.isDirectory() && !(isRoot && fold(e.name) === ASSETS)) folders.push({ name: nfc(e.name), disk: e.name });
    }
    return { pages, folders, disk: entries.map((e) => e.name) };
  }

  // The entry a requested name means: that exact name, else the same name in another case,
  // as a Mac's file system would have it. `loose` also tries the name once cleaned, because
  // a [[link]] may hold characters a name here cannot ("What is DSA?"). That is only for
  // opening and creating: saving or deleting a page "C#" that is gone must never hit "C".
  function pick(list, want, loose) {
    const match = (name) => list.find((e) => e.name === name) || list.find((e) => fold(e.name) === fold(name));
    const hit = match(nfc(want));
    if (hit || !loose || /^\s*\.|[\\\u0000-\u001f]/.test(want)) return hit;
    try { return match(cleanPageName(want)); } catch { return undefined; }
  }

  async function findFolder(id, loose) {
    if (typeof id !== 'string') return null;
    if (id === '') return { id: '', dir: VAULT };
    const parts = id.split('/');
    if (parts.length > READ_DEPTH) return null;
    let dir = VAULT;
    const names = [];
    for (const part of parts) {
      const hit = pick((await readDir(dir, dir === VAULT)).folders, part, loose);
      if (!hit) return null;
      dir = path.join(dir, hit.disk);
      names.push(hit.name);
    }
    return { id: names.join('/'), dir };
  }

  async function findPage(id, loose) {
    if (typeof id !== 'string') return null;
    const cut = id.lastIndexOf('/');
    const folder = cut < 0 ? { id: '', dir: VAULT } : cut === 0 ? null : await findFolder(id.slice(0, cut), loose);
    if (!folder) return null;
    const hit = pick((await readDir(folder.dir, folder.id === '')).pages, id.slice(cut + 1), loose);
    if (!hit) return null;
    return { id: joinId(folder.id, hit.name), name: hit.name, disk: hit.disk, folder, file: path.join(folder.dir, hit.disk) };
  }

  async function mustPage(id, find = findPage) {
    if (typeof id !== 'string' || !id.trim()) throw new HttpError(400, 'A page needs a name.');
    const page = await find(id);
    if (!page) throw new HttpError(404, 'No such page');
    return page;
  }

  async function mustFolder(id, { root = true, loose = false } = {}) {
    if (typeof id !== 'string') throw new HttpError(400, 'A folder needs a name.');
    // "DSA/" is how the order file writes a folder, so take that for "DSA" too.
    const folder = await findFolder(id.length > 1 && id.endsWith('/') ? id.slice(0, -1) : id, loose);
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
  // A name that stays as it is (`current`) is not cleaned: moving "C#" must not make it "C".
  async function destination(to, what, current) {
    if (typeof to !== 'string') throw new HttpError(400, `A ${what} needs a name.`);
    const cut = to.lastIndexOf('/');
    const raw = to.slice(cut + 1);
    const leaf = nfc(raw) === current ? current : newName(raw, what);
    return { home: await mustFolder(cut < 0 ? '' : to.slice(0, cut), { loose: true }), leaf };
  }

  function refuseReserved(home, name) {
    if (!home.id && fold(name) === ASSETS) {
      throw new HttpError(400, 'The “assets” folder holds attachments, so a folder cannot have that name.');
    }
  }

  // Which file a path leads to, or null if there is none.
  const identity = (file) => fsp.lstat(file, { bigint: true }).then((s) => `${s.dev}:${s.ino}`, () => null);
  const taken = () => Object.assign(new Error('That name is taken.'), { code: 'EEXIST' });

  // Give a file or folder a new place, never on top of something else: rename() would
  // replace that without a word. Names that differ only in case clash everywhere. Beyond
  // that the disk decides: on a Mac "straße" and "strasse" are the same file, and so is
  // "5 µm" written with either of the two µ characters.
  async function moveInto(home, source, disk, what) {
    const target = path.join(home.dir, disk);
    const self = path.dirname(source) === home.dir ? path.basename(source) : null;
    const clash = (await readDir(home.dir, home.id === '')).disk.some((name) => name !== self && fold(name) === fold(disk));
    const there = clash || await identity(target);
    if (clash || (there && there !== await identity(source))) {
      throw new HttpError(409, `A ${what} named “${what === 'page' ? disk.slice(0, -3) : disk}” already exists.`);
    }
    await fsp.rename(source, target);
  }

  // ---------- pages that moved ----------
  // Another device may still have a page open under the id it had before a rename, with
  // text it is about to save. For as long as the server runs, remember which id each of
  // those pages has now, so that the text has somewhere to go. Only opening and saving
  // follow a page like this.
  const moves = new Map(); // an id from before -> the id that page has now
  const findMoved = async (id) => (await findPage(id)) || findPage(moves.get(nfc(id)));

  // The pages with these ids are gone, or new ones have them. Nothing may lead there any
  // more: text meant for one page must never replace another that has its name by now.
  function endMoves(ids) {
    for (const [old, now] of moves) if (ids.has(old) || ids.has(now)) moves.delete(old);
  }
  function noteMoves(changes) {
    endMoves(new Set(changes.values()));
    for (const [old, now] of moves) if (changes.has(now)) moves.set(old, changes.get(now));
    for (const [old, now] of changes) { moves.delete(old); moves.set(old, now); }
    for (const old of moves.keys()) {
      if (moves.size <= 10000) break;
      moves.delete(old); // the oldest go first
    }
  }

  // ---------- the tree ----------
  async function walk(dir, id, depth, order) {
    const { pages, folders } = await readDir(dir, depth === 0).catch((err) => {
      // One folder that may not be read is shown empty; it must not hide all the others.
      if (depth && (err.code === 'EACCES' || err.code === 'EPERM')) return { pages: [], folders: [] };
      throw err;
    });
    const seen = new Set();
    const fresh = (key) => !seen.has(key) && seen.add(key);
    const nodes = await Promise.all([
      ...pages.filter((p) => fresh(p.name)).map(async (p) => {
        const file = path.join(dir, p.disk);
        const stat = await fsp.stat(file).catch((err) => (err.code === 'ENOENT' ? null : { mtimeMs: 0 }));
        return stat && { type: 'page', id: joinId(id, p.name), name: p.name, mtime: Math.round(stat.mtimeMs), file };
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
    // A file that is there but cannot be read right now is no reason to hide the pages or
    // to refuse a change. Only, it must not be taken for an empty one and written over.
    try { saved = await readOwn(ORDER_FILE); } catch (err) { order.unread = err; }
    const lists = Array.isArray(saved) ? saved : saved?.order;
    if (Array.isArray(lists)) return order.set('', strings(lists));
    if (isObject(lists)) {
      for (const [key, list] of Object.entries(lists)) if (Array.isArray(list)) order.set(nfc(key), strings(list));
    }
    return order;
  }

  // One of the app's own files; null if it is not there yet, or damaged.
  async function readOwn(file) {
    try { return JSON.parse(await fsp.readFile(file, 'utf8')); } catch (err) {
      if (err.code && err.code !== 'ENOENT') throw err;
      return null;
    }
  }

  // Replace one of the app's own files. What was there is kept beside it if it is the old
  // form (order.v1.json) or makes no sense (order.damaged.json). `known` tells which it is.
  async function writeOwn(file, value, known) {
    const raw = await fsp.readFile(file, 'utf8').catch(() => '');
    let kind = 'damaged';
    try { kind = known(JSON.parse(raw)); } catch { /* damaged */ }
    if (raw.trim() && kind) await fsp.writeFile(file.replace(/json$/, `${kind}.json`), raw).catch(() => {});
    await writeAtomic(file, JSON.stringify(value, null, 2));
  }

  async function writeOrder(order) {
    if (order.unread) throw order.unread;
    await makeDir(META_DIR);
    const lists = [...order].filter(([, list]) => list.length).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    await writeOwn(ORDER_FILE, { version: 2, order: Object.fromEntries(lists) },
      (saved) => (Array.isArray(saved) ? 'v1' : isObject(saved.order) ? '' : 'damaged'));
  }

  // Bring the saved order up to date after something was made, moved or deleted.
  function settle(order, change) {
    onChange();
    return minor('The order of the pages could not be saved', async () => { await change(); await writeOrder(order); });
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
    const lists = {};
    for (const [key, list] of [...order]) {
      if (key !== id && !key.startsWith(`${id}/`)) continue;
      lists[key.slice(id.length + 1)] = list;
      order.delete(key);
    }
    return lists;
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
      const keys = strings(list)
        .map((key) => (prefix && key.startsWith(prefix) && key.length > prefix.length ? key.slice(prefix.length) : key));
      order.set(folder.id, [...new Set(keys)].filter((key) => real.has(key)));
      await writeOrder(order);
      onChange();
      return listing();
    });
  }

  // ---------- pages ----------
  async function readPage(id) {
    const look = async () => {
      const page = await mustPage(id, async (want) => (await findMoved(want)) || findPage(want, true));
      const data = await fsp.readFile(page.file);
      return { name: page.id, content: textOf(data), rev: revOf(data) };
    };
    // Not there? It may be moving at this very moment: look again when that is done.
    return look().catch((err) => {
      if (err.status !== 404 && err.code !== 'ENOENT') throw err;
      return exclusive(look);
    });
  }

  // Save a page. With baseRev (the rev the writer last saw) a save is refused when the
  // file has changed underneath it, and the answer carries the file as it is now. If the
  // page has another id by now, the answer gives that as `name`.
  function savePage(id, content, baseRev) {
    return exclusive(async () => {
      const page = await mustPage(id, findMoved);
      const moved = page.id === id ? {} : { name: page.id };
      const next = Buffer.from(content, 'utf8');
      const current = await fsp.readFile(page.file);
      const answer = { ok: true, rev: revOf(next), ...moved };
      // The same bytes again (a retry after a lost answer, say) is never a conflict.
      if (current.equals(next)) return answer;
      if (baseRev !== undefined && baseRev !== null && revOf(current) !== String(baseRev)) {
        return { conflict: true, rev: revOf(current), content: textOf(current), ...moved };
      }
      // A window that was open before the app was updated gives no baseRev. It may go on
      // saving, but not take out of a page what it does not know.
      if (!baseRev && SINCE.test(current) && !SINCE.test(content)) {
        throw new HttpError(409, 'Canvas Notes was updated. Copy what you have just written, then reload this page.');
      }
      await writeAtomic(page.file, next, current);
      onChange();
      return answer;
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
    const names = new Set((await readDir(home.dir, home.id === '')).disk.map(fold));
    for (let i = 1; i < 10000; i++) {
      const name = i === 1 ? base : `${base} ${i}`;
      if (names.has(fold(name + ext))) continue;
      try {
        await make(path.join(home.dir, name + ext));
        if (ext) endMoves(new Set([joinId(home.id, name)])); // it is a page, not a folder
        return name;
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
      }
    }
    throw new HttpError(409, 'Too many things share that name.');
  }

  function createPage({ name, folder, after, content } = {}) {
    return exclusive(async () => {
      let leaf = typeof name === 'string' && name.trim() ? name : 'Untitled';
      let home;
      // Without a folder, a name written as a path ("DSA/Graphs") says where the page goes.
      if (folder === undefined || folder === null) ({ home, leaf } = await destination(leaf, 'page'));
      else { home = await mustFolder(folder); leaf = newName(leaf, 'page'); }
      const data = Buffer.from(typeof content === 'string' ? content : '', 'utf8');
      const order = await readOrder();
      const sibling = typeof after === 'string' ? await findPage(after) : null;
      const made = await makeUnique(home, leaf, '.md', (file) => writeNewFile(file, data));
      await settle(order, () => place(order, home, made, { after: sibling && sibling.folder.id === home.id ? sibling.name : undefined }));
      return { name: joinId(home.id, made), rev: revOf(data) };
    });
  }

  // Move a page's file to a folder and name, keeping the order and other pages' links right.
  async function relocatePage(page, home, leaf, disk, where) {
    const same = home.id === page.folder.id;
    if (same && disk === page.disk && !where) return page.id;
    const id = joinId(home.id, leaf);
    const order = await readOrder();
    const before = same && !where ? await childKeys(home, order) : null;
    const pages = id === page.id ? null : await listed(order);
    if (disk !== page.disk || !same) await moveInto(home, page.file, disk, 'page');
    if (id !== page.id) noteMoves(new Map([[page.id, id]]));
    await settle(order, async () => {
      if (before) return order.set(home.id, before.map((key) => (key === page.name ? leaf : key)));
      unlist(order, page.folder.id, page.name);
      return place(order, home, leaf, where || {});
    });
    if (id !== page.id) await relink({ kind: 'page', from: page.id, to: id }, pages, order);
    return id;
  }

  function renamePage(from, to) {
    return exclusive(async () => {
      const page = await mustPage(from);
      const { home, leaf } = await destination(to, 'page', page.name);
      // The same name keeps the file as it is, letter for letter.
      return { name: await relocatePage(page, home, leaf, leaf === page.name ? page.disk : `${leaf}.md`, null) };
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
      const order = await readOrder();
      const base = newName(`${clip(page.name, 230, 110).trim()} copy`, 'page');
      const made = await makeUnique(page.folder, base, '.md', (file) => writeNewFile(file, data));
      await settle(order, () => place(order, page.folder, made, { after: page.name }));
      return { name: joinId(page.folder.id, made), rev: revOf(data) };
    });
  }

  function deletePage(id) {
    return exclusive(async () => {
      const page = await mustPage(id);
      const order = await readOrder();
      const meta = { kind: 'page', from: page.id, after: await placeOf(order, page.folder, page.name) };
      await toTrash(page.file, page.name, '.md', meta);
      endMoves(new Set([page.id]));
      await settle(order, () => unlist(order, page.folder.id, page.name));
      return { ok: true };
    });
  }

  // ---------- links ----------
  // The ids of all pages as they are listed: the order decides between two pages that a [[link]]
  // could mean. Nothing has to wait for links, so a folder that cannot be read is no error here.
  const listed = (order) => walk(VAULT, '', 0, order).then((nodes) => pagesIn(nodes).map((page) => page.id), () => []);

  // A page or folder got another id: { kind, from, to }. Every [[link]] has to lead where it led
  // when there were the pages `before`. One that names the old id gets the new one. Any other, a
  // plain name say, is changed only if it would now find no page, or not the same. Each file is
  // replaced atomically, and one that is not clean UTF-8 is left alone rather than risk damaging it.
  function relink(change, before, order) {
    return minor('Links to the old name could not be updated', async () => {
      const { idAfter, linkFinder } = await import('../public/js/sidebar/ids.js');
      const pages = pagesIn(await walk(VAULT, '', 0, order));
      const led = linkFinder(before);
      const leads = linkFinder(pages.map((page) => page.id));

      // What to write for a link on a page that was in the folder `was` and is in `here`, or null.
      const renamed = (target, was, here) => {
        const exact = idAfter('page', target, change);
        if (exact !== target) return exact;
        const page = led(target, was);
        const id = page && idAfter('page', page, change);
        if (!id || leads(target, here) === id || /[[\]|]/.test(id)) return null;
        // "Page#Heading": the heading stays.
        const cut = target.indexOf('#');
        const heading = cut > 0 && led(target.slice(0, cut), was) === page ? target.slice(cut) : '';
        const isShort = !target.includes('/') && leads(leafOf(id), here) === id;
        return (isShort ? leafOf(id) : id) + heading;
      };
      const fix = (page) => minor(`The links in “${page.id}” could not be updated`, async () => {
        const data = await fsp.readFile(page.file);
        if (!data.includes('[[')) return;
        const text = data.toString('utf8');
        if (!Buffer.from(text, 'utf8').equals(data)) return;
        const was = idAfter('page', page.id, { kind: change.kind, from: change.to, to: change.from });
        const next = rewriteLinks(text, (target) => renamed(target, parentOf(was), parentOf(page.id)));
        if (next !== text) await writeAtomic(page.file, next, data);
      });
      for (let i = 0; i < pages.length; i += AT_ONCE) await Promise.all(pages.slice(i, i + AT_ONCE).map(fix));
    });
  }

  // ---------- folders ----------
  function createFolder({ name, parent } = {}) {
    return exclusive(async () => {
      const home = await mustFolder(typeof parent === 'string' ? parent : '');
      if (depthOf(home.id) >= MAX_DEPTH) throw new HttpError(400, `Folders can only go ${MAX_DEPTH} deep.`);
      const leaf = newName(typeof name === 'string' && name.trim() ? name : 'New folder', 'folder');
      refuseReserved(home, leaf);
      const order = await readOrder();
      const made = await makeUnique(home, leaf, '', (dir) => fsp.mkdir(dir));
      await settle(order, () => {
        takeLists(order, joinId(home.id, made));
        return place(order, home, `${made}/`);
      });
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

  const pagesUnder = async (folder) => pagesIn(await walk(folder.dir, folder.id, depthOf(folder.id), new Map())).map((p) => p.id);

  async function countPages(dir, depth = 0) {
    const { pages, folders } = await readDir(dir, false);
    if (depth >= READ_DEPTH) return pages.length;
    const below = await Promise.all(folders.map((f) => countPages(path.join(dir, f.disk), depth + 1)));
    return below.reduce((sum, n) => sum + n, pages.length);
  }

  function renameFolder(from, to, index) {
    return exclusive(async () => {
      const folder = await mustFolder(from, { root: false });
      const name = leafOf(folder.id);
      const parent = parentOf(folder.id);
      const { home, leaf } = await destination(to, 'folder', name);
      const id = joinId(home.id, leaf);
      const where = Number.isInteger(index) ? { index } : null;
      if (id === folder.id && !where) return { id };
      if (home.id === folder.id || home.id.startsWith(`${folder.id}/`)) throw new HttpError(400, 'A folder cannot be moved into itself.');
      refuseReserved(home, leaf);
      const depth = depthOf(id);
      if (depth > depthOf(folder.id) && depth + await heightOf(folder.dir) > MAX_DEPTH) {
        throw new HttpError(400, `Folders can only go ${MAX_DEPTH} deep.`);
      }
      const order = await readOrder();
      const before = home.id === parent && !where ? await childKeys(home, order) : null;
      const all = id === folder.id ? null : await listed(order);
      if (id !== folder.id) {
        const pages = await pagesUnder(folder);
        await moveInto(home, folder.dir, leaf, 'folder');
        noteMoves(new Map(pages.map((old) => [old, id + old.slice(folder.id.length)])));
      }
      await settle(order, async () => {
        giveLists(order, id, takeLists(order, folder.id));
        if (before) return order.set(home.id, before.map((key) => (key === `${name}/` ? `${leaf}/` : key)));
        unlist(order, parent, `${name}/`);
        return place(order, home, `${leaf}/`, where || {});
      });
      if (id !== folder.id) await relink({ kind: 'folder', from: folder.id, to: id }, all, order);
      return { id };
    });
  }

  function deleteFolder(id) {
    return exclusive(async () => {
      const folder = await mustFolder(id, { root: false });
      const parent = await mustFolder(parentOf(folder.id));
      const name = leafOf(folder.id);
      const pages = await pagesUnder(folder);
      const order = await readOrder();
      const after = await placeOf(order, parent, `${name}/`);
      const meta = { kind: 'folder', from: folder.id, after, order: takeLists(order, folder.id) };
      await toTrash(folder.dir, name, '', meta);
      endMoves(new Set(pages));
      await settle(order, () => unlist(order, parent.id, `${name}/`));
      return { ok: true, pages: pages.length };
    });
  }

  // ---------- trash ----------
  // A deleted page becomes .trash/<name> <time>.md and a deleted folder .trash/<name> <time>/,
  // so the trash still reads well in Finder. Where each one came from is kept in
  // .trash/.index.json; an entry the index does not know (one deleted by an older
  // version, or dropped in by hand) is taken to have come from the top level.
  async function readTrashIndex() {
    const saved = await readOwn(TRASH_INDEX);
    return new Map(isObject(saved?.items) ? Object.entries(saved.items).filter(([, meta]) => isObject(meta)) : []);
  }
  // Notes about things that have left the trash some other way are dropped; `coming` is on
  // its way there.
  async function writeTrashIndex(index, coming) {
    const there = new Set((await fsp.readdir(TRASH_DIR)).map(nfc)).add(coming);
    const items = Object.fromEntries([...index].filter(([entry]) => there.has(entry)));
    await writeOwn(TRASH_INDEX, { version: 1, items }, (saved) => (isObject(saved.items) ? '' : 'damaged'));
  }

  async function toTrash(source, name, ext, meta) {
    await makeDir(TRASH_DIR);
    let time = Date.now();
    const entryAt = (t) => `${clip(name, 200).trim()} ${stampOf(t)}${ext}`;
    while (await identity(path.join(TRASH_DIR, entryAt(time)))) time += 1;
    const entry = entryAt(time);
    // Where it came from is written down before it moves. If the computer stops in
    // between, a note about something still in its place does no harm; the other way
    // round, the trash would not know where the thing belongs.
    await minor('The trash could not note where a page came from', async () => {
      const index = await readTrashIndex();
      index.set(entry, { ...meta, deletedAt: new Date(time).toISOString() });
      await writeTrashIndex(index, entry);
    });
    await fsp.rename(source, path.join(TRASH_DIR, entry));
    return path.join(TRASH_DIR, entry);
  }
  const forget = (id) => minor('The list of the trash could not be updated', async () => {
    const index = await readTrashIndex();
    if (index.delete(nfc(id))) await writeTrashIndex(index);
  });

  async function trashItems() {
    if (!(await staysInside(TRASH_DIR))) return []; // nor is there anything if it is not there
    const entries = await fsp.readdir(TRASH_DIR, { withFileTypes: true });
    const index = await readTrashIndex().catch(() => new Map());
    const items = [];
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const kind = e.isDirectory() ? 'folder' : e.isFile() && e.name.endsWith('.md') ? 'page' : null;
      if (!kind) continue;
      const full = path.join(TRASH_DIR, e.name);
      const meta = index.get(nfc(e.name));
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
      if (kind === 'folder') item.pages = await countPages(full).catch(() => 0);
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

  // A name that was on disk before goes back as it was, even one the app would not give.
  // Only what could lead somewhere else or hide it is cleaned: the index is just a file.
  const oldName = (name) => (/^$|^[. ]|[\\/\u0000-\u001f]/.test(name) ? cleanPageName(name) : name);

  // The folder something goes back into, made again where it is gone. If it cannot be
  // made (its name is no longer allowed, say) the nearest folder that exists is used.
  async function folderAgain(id, order) {
    let home = { id: '', dir: VAULT };
    for (const part of id ? id.split('/').slice(0, READ_DEPTH) : []) {
      const hit = pick((await readDir(home.dir, home.id === '')).folders, part);
      if (hit) { home = { id: joinId(home.id, hit.name), dir: path.join(home.dir, hit.disk) }; continue; }
      try {
        const name = oldName(part);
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
      try { leaf = oldName(leafOf(item.from)); } catch { leaf = page ? 'Untitled' : 'New folder'; }
      if (!page && !home.id && fold(leaf) === ASSETS) leaf = `${leaf} folder`;
      const made = await makeUnique(home, leaf, page ? '.md' : '', async (target) => {
        // rename() would replace a file of the same name, so look first.
        if (await identity(target)) throw taken();
        await fsp.rename(item.full, target);
      });
      const restored = joinId(home.id, made);
      await settle(order, () => {
        if (!page) giveLists(order, restored, item.meta.order);
        return place(order, home, page ? made : `${made}/`, { after: item.meta.after });
      });
      await forget(item.id);
      return { name: restored, kind: item.kind };
    });
  }

  function purge(id) {
    return exclusive(async () => {
      const item = await trashItem(id);
      await fsp.rm(item.full, { recursive: true, force: true });
      onChange();
      await forget(item.id);
      return { ok: true };
    });
  }

  function emptyTrash() {
    return exclusive(async () => {
      if (!(await staysInside(TRASH_DIR))) return { ok: true, removed: 0 };
      const items = await trashItems();
      for (const item of items) await fsp.rm(item.full, { recursive: true, force: true });
      for (const file of [TRASH_INDEX, TRASH_INDEX.replace(/json$/, 'damaged.json')]) await fsp.rm(file, { force: true });
      if (items.length) onChange();
      return { ok: true, removed: items.length };
    });
  }

  // ---------- search ----------
  // Plain and quick: page names first, then every line of every page and the titles of
  // groups, as a case-insensitive substring match. Fine for a few thousand pages.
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
    for (let i = 0; i < pages.length && results.length < max; i += AT_ONCE) {
      const batch = pages.slice(i, i + AT_ONCE);
      const texts = await Promise.all(batch.map((page) => fsp.readFile(page.file).then(textOf, () => '')));
      texts.forEach((content, j) => {
        if (!fold(content).includes(needle)) return;
        let box = null;
        let hits = 0;
        const lines = content.split(/\r\n?|\n/);
        for (let n = 0; n < lines.length && hits < HITS_PER_PAGE && results.length < max; n++) {
          const marker = MARKER.exec(lines[n]);
          if (marker) box = attribute(marker[1], 'id') || null;
          const shown = marker ? attribute(marker[1], 'title') : lines[n];
          if (!fold(shown).includes(needle)) continue;
          results.push({ page: batch[j].id, box, line: n + 1, snippet: snippetOf(shown, needle) });
          hits += 1;
        }
      });
    }
    return { results };
  }

  // ---------- housekeeping ----------
  // A crash in the middle of a save can leave one of writeAtomic's hidden temp files
  // behind. Clear out old ones at startup; a fresh one may belong to a save in flight.
  async function sweepTemp() {
    const dirs = [VAULT, META_DIR, TRASH_DIR, path.join(VAULT, ASSETS), ...await folderDirs()];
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
    busy: () => waiting > 0, makeDir,
    listing: () => exclusive(listing), setOrder, folderDirs,
    readPage, savePage, createPage, renamePage, movePage, duplicatePage, deletePage,
    createFolder, renameFolder, deleteFolder,
    listTrash, restore, purge, emptyTrash,
    search, sweepTemp,
    // For modules that work on many pages in one change, like import: take a turn, use
    // these in it, and everyone is told when it is done.
    exclusive: (task) => exclusive(async () => {
      await readDir(VAULT, true); // is the notes folder there at all?
      const result = await task();
      onChange();
      return result;
    }),
    mustPage, mustFolder, readOrder, writeOrder, childKeys, toTrash,
  };
};

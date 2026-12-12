// Pages: opening them, their names and addresses, and what can be done to pages and folders.
// The list of them is drawn by sidebar.js, which calls the `ops` below.
import { $, announce, confirmDialog, emit, scroller, state, statusEl, surface, titleInput, toast } from './core.js';
import { fitSurface } from './canvas.js';
import { mountBox, removeBox } from './boxes.js';
import { commitEditing } from './editor.js';
import { save } from './save.js';
import { applyCanvasZoom, rememberCanvasZoom, savedCanvasZoom } from './zoom.js';
import { parsePage } from './format.js';
import { api } from './api.js';
import { createSidebar } from './sidebar.js';
import {
  MAX_DEPTH, childrenOf, depthOf, findLinked, folderOf, foldersAround, idAfter, isInside, joinId, nameOf, neighbourOf,
  pageHash, pagesIn, parseHash, plainName, sameNode,
} from './sidebar/ids.js';
import { clearFound, focusBox } from './sidebar/found.js';
import { enableTrash, pagesText } from './sidebar/trash.js';
import { endPeek, peekSidebar } from './sidebar/panel.js';
import { CMD, isCommand, isKey } from './sidebar/keys.js';
import { isShown, make } from './sidebar/dom.js';

export { focusBox };

const emptyEl = $('empty');
const pageFilter = $('page-filter');
const crumbs = $('crumbs');

let tree = [];            // the pages and folders, as the sidebar shows them
let folders = [];         // the ids of all folders
let written = new Map();  // page id -> when its file was last written
let nextUp = null;        // what to open when the open page turns out to be gone
const changes = [];       // every { kind, from, to } made in this window

// ---------- the list of pages ----------
let asked = 0;
let taken = 0;
export async function refreshPages() {
  const ticket = asked += 1;
  await takeList(ticket, await api.tree());
}

async function takeList(ticket, list) {
  const times = new Map(pagesIn(list.tree).map((p) => [p.id, p.mtime]));
  const open = state.current;
  // What was asked for before the last change is out of date by now.
  if (ticket < taken) return;
  if (open && !times.has(open)) {
    const to = await findAgain(open, times);
    if (ticket < taken) return;
    if (to && state.current === open) follow({ kind: 'page', from: open, to });
    // Two lists can come one after the other before the next page opens. Only the tree from
    // before them still says what was beside this one.
    if (!to && written.has(open)) nextUp = neighbourOf(tree, { type: 'page', id: open }, (id) => times.has(id));
  }
  taken = Math.max(taken, ticket);
  ({ tree, folders, pages: state.pages } = list);
  written = times;
  const parts = /^(.*?)([/\\]?[^/\\]*)$/.exec(list.vault); // the way to the notes folder, and its name
  [...$('vault-path').children].forEach((el, i) => { el.textContent = parts[i + 1]; });
  $('vault-path').title = `Notes are saved in ${list.vault}`;
  sidebar.setTree(tree);
  trash.refresh();
}

/**
 * The open page is no longer where it was. If it was renamed or moved (in another window,
 * on another device, in Finder), there is now a page that was not there before, last
 * written at the same moment and with the same text.
 */
async function findAgain(id, times) {
  for (const [other, time] of times) {
    if (written.has(other) || time !== written.get(id)) continue;
    if ((await api.page(other)).content === state.saved) return other;
  }
  return null;
}

/** A page or folder has a new id, { kind, from, to }: the open page, its address, the zoom and
 *  the sidebar go along. */
export function follow(change) {
  if (change.from === change.to) return;
  changes.push(change);
  // The list may have the new id already, when sync.js finds out later where a page went.
  if (!(change.kind === 'page' ? state.pages : folders).includes(change.to)) {
    taken = asked + 1;
    state.pages = state.pages.map((id) => idAfter('page', id, change));
    written = new Map([...written].map(([id, time]) => [idAfter('page', id, change), time]));
    sidebar.renamed(change);
  }
  for (const id of state.pages) {
    const was = idAfter('page', id, { kind: change.kind, from: change.to, to: change.from });
    if (savedCanvasZoom(was) === 1 || was === id) continue;
    rememberCanvasZoom(id, savedCanvasZoom(was));
    rememberCanvasZoom(was, 1);
  }
  const from = state.current;
  const to = from && idAfter('page', from, change);
  if (to === from) return;
  state.current = to;
  setAddress(to);
  showName();
  sidebar.markCurrent();
  emit('renamed', { from, to });
}

// ---------- showing a page ----------
// The state of an entry in the browser's history says which page it showed, so that going
// Back to one that is gone does not make it again.
function setAddress(id, how = 'replaceState') {
  history[how]({ page: id }, '', pageHash(id));
}

let titleShown = ''; // what was last written in the title field here, not by the person

/** The open page's name, the folders it is in, and the window's title. */
function showName() {
  const id = state.current || '';
  // Not over what is being typed there.
  if (document.activeElement !== titleInput || titleInput.value === titleShown) {
    titleShown = nameOf(id);
    if (titleInput.value !== titleShown) titleInput.value = titleShown;
  }
  titleInput.disabled = !id;
  document.title = id ? `${nameOf(id)} · Canvas Notes` : 'Canvas Notes';
  const around = foldersAround(id);
  crumbs.hidden = !around.length;
  crumbs.firstElementChild.replaceChildren(...around.map((folder) => {
    const item = make('li');
    const button = make('button', 'crumb', nameOf(folder));
    button.title = `Show “${nameOf(folder)}” in the sidebar`;
    button.addEventListener('click', () => { peekSidebar(); sidebar.showFolder(folder); });
    item.append(button);
    return item;
  }));
}

function clearCanvas() {
  for (const id of [...state.boxes.keys()]) removeBox(id);
  state.editing = null;
}

/** Show the canvas, or what there is to say when no page is open. */
function showCanvas(is) {
  scroller.hidden = !is;
  emptyEl.hidden = is;
  scroller.parentElement.classList.toggle('no-page', !is);
}

export function showPage({ name, content, rev = '' }) {
  clearCanvas();
  state.current = name;
  state.saved = content;
  state.rev = rev;
  state.dirty = false;
  for (const box of parsePage(content)) mountBox(box);
  applyCanvasZoom(savedCanvasZoom(name));
  showName();
  statusEl.textContent = '';
  showCanvas(true);
  fitSurface();
  sidebar.markCurrent();
  emit('page', { name });
}

export function showEmpty() {
  clearCanvas();
  state.current = null;
  state.dirty = false;
  showName();
  showCanvas(false);
  sidebar.markCurrent();
}

// ---------- opening pages ----------
let opening = 0;
let started = false; // whether a page has been shown yet

/**
 * Open a page by its id, or by what a [[link]] calls it. Following a link to a page that
 * does not exist yet creates it, unless `create` is false. `push` adds a step to the
 * browser's history; `spot` is the box to go to, { box, text, nth } (see found.js).
 */
export async function openPage(id, { create = true, push = false, spot = null } = {}) {
  const ticket = opening += 1;
  const here = folderOf(state.current || '');
  titleInput.blur(); // a name being typed belongs to the page that is open now
  commitEditing();
  await save();
  let page;
  try {
    const find = () => findLinked(id, state.pages, here);
    if (!find()) await refreshPages();
    const existing = find();
    if (existing) page = await api.page(existing);
    else if (create) page = await createLinked(id, here);
    else throw Object.assign(new Error(`“${nameOf(id)}” is not in your notes any more.`), { gone: true });
  } catch (err) {
    if (ticket !== opening) return;
    toast(err.message);
    await stay(err.gone);
    return;
  }
  if (ticket !== opening) return;
  showPage(page);
  scroller.scrollTo(0, 0);
  setAddress(page.name, push ? 'pushState' : 'replaceState');
  // A folder that was left closed stays closed when the app starts.
  sidebar.reveal(page.name, started);
  started = true;
  await null; // the titles of groups are drawn right after this
  if (spot?.box && ticket === opening) focusBox(spot.box, spot);
}

// Nothing was opened: the address goes back to what is on screen.
function stay(gone) {
  if (state.current) { setAddress(state.current); return null; }
  if (!gone) return null;
  history.replaceState(null, '', '#');
  return route();
}

/** Navigate from script: one history entry, one load (no hashchange round trip). */
export const go = (id, options) => openPage(id, { ...options, push: true });

/** The page in the address, if there is one. */
export const pageFromHash = () => parseHash(location.hash)?.id ?? null;

export async function route() {
  const wanted = parseHash(location.hash);
  if (!wanted) {
    const next = state.pages.includes(nextUp) ? nextUp : state.pages[0];
    nextUp = null;
    if (!next) return showEmpty();
    if (started) return openPage(next);
    // The very first page goes by way of the address, where the phone version steps in.
    location.replace(pageHash(next));
    return null;
  }
  // Back, Forward and reload come to an address that was open before. The page may have a
  // new name by now; if it is gone, it is not made again.
  const seen = history.state?.page;
  const id = seen && !state.pages.includes(seen) ? changes.reduce((now, change) => idAfter('page', now, change), seen) : wanted.id;
  if (state.current && findLinked(id, state.pages, folderOf(state.current)) === state.current) {
    opening += 1; // another page that was on its way is not wanted any more
    setAddress(state.current);
    if (wanted.box) focusBox(wanted.box);
    return null;
  }
  // A [[link]] makes the page it leads to, in a new tab as well. A link on some website does
  // not, or a visit there could leave pages in the notes: only our own say where they are (md.js).
  const ours = started || document.referrer.startsWith(`${location.origin}/`);
  return openPage(id, { create: ours && !seen, spot: wanted.box ? { box: wanted.box } : null });
}
window.addEventListener('hashchange', route);

// A [[link]] means the page nearest to the one it is on. Opened in a new tab it would not
// know where that is, so its address is made exact before it is used: as it is pressed or
// gets the keyboard. Each time from what is written, because this page may have been moved.
function makeExact(e) {
  const link = e.target.closest?.('a.wikilink');
  if (!link) return;
  link.dataset.written ||= link.getAttribute('href');
  const wanted = parseHash(link.dataset.written);
  if (!wanted) return;
  const here = folderOf(state.current || '');
  const id = findLinked(wanted.id, state.pages, here) || (wanted.id.includes('/') ? wanted.id : joinId(here, wanted.id));
  link.setAttribute('href', pageHash(id, wanted.box));
}
surface.addEventListener('pointerdown', makeExact, true);
surface.addEventListener('focusin', makeExact);

/** The page a [[link]] names: beside the page the link is on, or where its path says. */
async function createLinked(target, here) {
  const id = target.split('/').map(plainName).filter(Boolean).join('/');
  let home = '';
  for (const part of (target.includes('/') ? folderOf(id) : here).split('/').filter(Boolean)) {
    const wanted = joinId(home, part).toLowerCase();
    home = folders.find((f) => f.toLowerCase() === wanted) || (await api.createFolder(part, home)).id;
  }
  const { name, rev } = await api.create(nameOf(id), state.current, '', home);
  await refreshPages();
  return { name, content: '', rev };
}

// ---------- what can be done to pages and folders ----------
let turn = Promise.resolve();
/**
 * Change something in the notes folder: one change after the other, and what goes wrong is
 * said in a message. The open page is saved first, because a rename also changes the
 * [[links]] in other pages. Resolves to what the task returns, or null if it failed.
 */
function attempt(task) {
  turn = turn.then(async () => {
    try {
      commitEditing();
      await save();
      return await task();
    } catch (err) {
      toast(err.message);
      if (!err.offline) await refreshPages().catch(() => {});
      return null;
    }
  });
  return turn;
}

/** A new page after the open one, or at the end of the folder given. */
export const newPage = (folder) => attempt(async () => {
  const beside = folder === undefined;
  const { name } = await api.create('Untitled', beside ? state.current : null, '', beside ? folderOf(state.current || '') : folder);
  await refreshPages();
  await go(name);
  titleInput.focus();
  titleInput.select();
});

/** A new folder in the open page's folder, or in the one given. */
const newFolder = (parent = folderOf(state.current || '')) => attempt(async () => {
  while (depthOf(parent) >= MAX_DEPTH) parent = folderOf(parent); // as deep as folders go: beside it
  const { id } = await api.createFolder('New folder', parent);
  await refreshPages();
  sidebar.renameFolder(id);
});

const duplicate = (id) => attempt(async () => {
  const { name } = await api.duplicate(id);
  await refreshPages();
  await go(name);
});

/** Rename and move: both give it a new id. */
const relocate = (node, request) => attempt(async () => {
  const answer = await request();
  const to = answer.id ?? answer.name;
  follow({ kind: node.type, from: node.id, to });
  await refreshPages();
  return to;
});

async function rename(node, name) {
  const to = joinId(folderOf(node.id), name);
  await relocate(node, () => (node.type === 'folder' ? api.renameFolder(node.id, to) : api.rename(node.id, to)));
}

async function move(node, folder, index) {
  const put = (id, where, at) => relocate({ ...node, id }, () => (node.type === 'folder'
    ? api.renameFolder(id, joinId(where, node.name), at) : api.move(id, where, at)));
  const was = folderOf(node.id);
  const place = (childrenOf(tree, was) || []).findIndex((n) => sameNode(n, node));
  const to = await put(node.id, folder, index);
  if (to === null) return;
  if (state.current === to || isInside(state.current || '', to)) sidebar.reveal(state.current);
  if (folder === was) { announce(`${node.name} moved`); return; }
  toast(`“${node.name}” moved to ${folder ? `“${nameOf(folder)}”` : 'the top level'}.`, {
    label: 'Undo', run: () => put(to, was, place),
  });
}

const shift = (node, by) => attempt(async () => {
  const folder = folderOf(node.id);
  const siblings = [...(childrenOf(tree, folder) || [])];
  const at = siblings.findIndex((n) => sameNode(n, node));
  if (at < 0) return;
  if (!siblings[at + by]) { announce(`${node.name} is already ${by < 0 ? 'first' : 'last'}`); return; }
  [siblings[at], siblings[at + by]] = [siblings[at + by], siblings[at]];
  const ticket = asked += 1;
  await takeList(ticket, await api.order(siblings.map((n) => (n.type === 'folder' ? `${n.name}/` : n.name)), folder));
  announce(`${node.name} moved ${by < 0 ? 'up' : 'down'}`);
});

// ---------- deleting, and getting things back ----------
const deleted = new Map(); // "page DSA/Graphs" -> what to bring back with it: { open, zooms }
const keyOf = (kind, id) => `${kind} ${id}`;

async function remove(node) {
  const isFolder = node.type === 'folder';
  const inside = isFolder ? pagesIn(childrenOf(tree, node.id) || []).map((p) => p.id) : [node.id];
  const n = inside.length;
  const ok = await confirmDialog(isFolder ? {
    title: `Delete the folder “${node.name}”?`,
    text: `${n ? `${pagesText(n)} ${n === 1 ? 'goes' : 'go'} to the trash with it` : 'There are no pages in it. It goes to the trash'}. You can get it back from there.`,
    ok: 'Delete folder',
  } : {
    title: `Delete “${node.name}”?`,
    text: 'The page goes to the trash. You can get it back from there.',
    ok: 'Delete page',
  });
  if (!ok) return;
  await attempt(async () => {
    const open = inside.includes(state.current) ? state.current : null;
    const zooms = inside.map((id) => [id, savedCanvasZoom(id)]).filter(([, z]) => z !== 1);
    await (isFolder ? api.removeFolder(node.id) : api.remove(node.id));
    deleted.set(keyOf(node.type, node.id), { open, zooms });
    for (const [id] of zooms) rememberCanvasZoom(id, 1);
    await refreshPages();
    toast(`“${node.name}” is in the trash.`, { label: 'Undo', run: () => undoRemove(node) });
    if (open && open === state.current) {
      // The one beside it opens, in its place.
      state.current = null;
      state.dirty = false;
      history.replaceState(null, '', '#');
      await route();
    }
  });
}

const undoRemove = (node) => attempt(async () => {
  const { items } = await api.trash();
  const item = items.find((i) => i.kind === node.type && i.from === node.id); // the newest comes first
  if (!item) throw new Error(`“${node.name}” is not in the trash any more.`);
  await restore(item);
});

async function restore(item) {
  const { name } = await api.restore(item.id);
  const change = { kind: item.kind, from: item.from, to: name };
  const { open = null, zooms = [] } = deleted.get(keyOf(item.kind, item.from)) || {};
  deleted.delete(keyOf(item.kind, item.from));
  for (const [id, z] of zooms) rememberCanvasZoom(idAfter('page', id, change), z);
  await refreshPages();
  if (open) await go(idAfter('page', open, change));
  announce(`${item.name} is back`);
}

// ---------- the sidebar ----------
let lastFocus = null; // what had the keyboard on the page before the search box got it
pageFilter.addEventListener('focus', (e) => {
  if (!e.relatedTarget?.closest('.sidebar')) lastFocus = e.relatedTarget;
});

/** Give the keyboard back to the page: to where it was, or to the canvas. */
function leave(back = true) {
  endPeek();
  (back && lastFocus && isShown(lastFocus) ? lastFocus : scroller).focus({ preventScroll: true });
  if (document.activeElement === pageFilter) pageFilter.blur(); // no page is open
}

const sidebar = createSidebar({
  current: () => state.current,
  ops: {
    newPage, newFolder, duplicate, rename, move, shift, remove, leave,
    /** Open something that was found. */
    open(id, spot) {
      if (id !== state.current) return go(id, { create: false, spot });
      if (spot) focusBox(spot.box, spot);
    },
  },
});
const trash = enableTrash({ restore });

$('new-page').addEventListener('click', () => newPage());
$('empty-new').addEventListener('click', () => newPage());
$('new-folder').addEventListener('click', () => newFolder());

// ---------- the title ----------
titleInput.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return; // still composing a Korean or Japanese syllable
  if (e.key === 'Escape') titleInput.value = nameOf(state.current || '');
  if (e.key !== 'Enter' && e.key !== 'Escape') return;
  e.preventDefault();
  titleInput.blur();
});
titleInput.addEventListener('blur', async () => {
  // When only the window lost the focus, the name is still being typed.
  if (document.activeElement === titleInput || !state.current) return;
  const node = { type: 'page', id: state.current };
  const name = plainName(titleInput.value);
  if (name && titleInput.value !== titleShown && name !== nameOf(node.id)) await rename(node, name);
  showName();
});

// ---------- shortcuts ----------
pageFilter.title = `Search names and text (${CMD}+K)`;
// Cmd+K and Cmd+P go to the search box. Not while a text box is being edited: there Cmd+K
// makes a link.
document.addEventListener('keydown', (e) => {
  if (!isCommand(e) || !(isKey(e, 'k', 'KeyK') || isKey(e, 'p', 'KeyP'))) return;
  if (state.editing || document.querySelector('dialog[open]')) return;
  e.preventDefault();
  peekSidebar();
  pageFilter.focus();
  pageFilter.select();
});

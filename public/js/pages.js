// Pages: the list in the sidebar, the address, opening, creating, renaming and deleting.
import { $, announce, confirmDialog, emit, scroller, state, statusEl, titleInput, toast } from './core.js';
import { fitSurface } from './canvas.js';
import { mountBox, removeBox } from './boxes.js';
import { commitEditing } from './editor.js';
import { save } from './save.js';
import { applyCanvasZoom, rememberCanvasZoom, savedCanvasZoom } from './zoom.js';
import { parsePage } from './format.js';
import { createMenu } from './menu.js';
import { api } from './api.js';

const pageList = $('page-list');
const pageFilter = $('page-filter');
const emptyEl = $('empty');

const pageHash = (name) => `#/page/${encodeURIComponent(name)}`;

export function pageFromHash() {
  const m = /^#\/page\/(.+)$/.exec(location.hash);
  if (!m) return null;
  try { return decodeURIComponent(m[1]); } catch { return null; }
}

export function renderPageList() {
  const filter = pageFilter.value.trim().toLowerCase();
  pageList.replaceChildren();
  state.pages.forEach((name, index) => {
    if (filter && !name.toLowerCase().includes(filter)) return;
    const item = document.createElement('li');
    const link = document.createElement('a');
    link.className = 'page-link';
    link.href = pageHash(name);
    link.textContent = name;
    if (name === state.current) link.setAttribute('aria-current', 'page');
    const menu = createMenu({
      label: `Actions for ${name}`,
      items: () => [
        { label: 'Rename', action: () => renamePrompt(name) },
        { label: 'Move up', disabled: index === 0, action: () => movePage(name, -1) },
        { label: 'Move down', disabled: index === state.pages.length - 1, action: () => movePage(name, 1) },
        { label: 'Delete', danger: true, action: () => deletePage(name) },
      ],
    });
    item.append(link, ...menu.nodes);
    item.addEventListener('contextmenu', (e) => { e.preventDefault(); menu.openAt(e.clientX, e.clientY); });
    pageList.append(item);
  });
  if (!pageList.children.length && state.pages.length) {
    const none = document.createElement('li');
    none.className = 'no-match';
    none.textContent = 'No pages match.';
    pageList.append(none);
  }
}

export async function refreshPages() {
  const { pages, vault } = await api.pages();
  $('vault-path').textContent = vault;
  $('vault-path').title = `Notes are saved in ${vault}`;
  if (JSON.stringify(pages) !== JSON.stringify(state.pages) || !pageList.children.length) {
    state.pages = pages;
    renderPageList();
  }
}

function clearCanvas() {
  for (const id of [...state.boxes.keys()]) removeBox(id);
  state.editing = null;
}

export function showPage({ name, content, rev = '' }) {
  clearCanvas();
  state.current = name;
  state.saved = content;
  state.rev = rev;
  state.dirty = false;
  for (const box of parsePage(content)) mountBox(box);
  applyCanvasZoom(savedCanvasZoom(name));
  titleInput.value = name;
  titleInput.disabled = false;
  document.title = `${name} · Canvas Notes`;
  statusEl.textContent = '';
  emptyEl.hidden = true;
  scroller.hidden = false;
  fitSurface();
  emit('page', { name });
}

export function showEmpty() {
  clearCanvas();
  state.current = null;
  state.dirty = false;
  titleInput.value = '';
  titleInput.disabled = true;
  document.title = 'Canvas Notes';
  scroller.hidden = true;
  emptyEl.hidden = false;
  renderPageList();
}

let opening = 0;
export async function openPage(name) {
  const ticket = ++opening;
  commitEditing();
  await save();
  let page;
  try {
    // Following a [[link]] to a page that does not exist yet creates it.
    // Names match without regard to case, as files do on a Mac.
    const find = () => state.pages.find((p) => p.toLowerCase() === name.toLowerCase());
    if (!find()) await refreshPages();
    const existing = find();
    if (existing) {
      page = await api.page(existing);
    } else {
      const created = await api.create(name, state.current, '');
      await refreshPages();
      page = { name: created.name, content: '', rev: created.rev };
    }
  } catch (err) {
    if (ticket === opening) toast(err.message);
    return;
  }
  if (ticket !== opening) return;
  showPage(page);
  scroller.scrollTo(0, 0);
  renderPageList();
  if (pageFromHash() !== page.name) history.replaceState(null, '', pageHash(page.name));
}

// Navigate from script: one history entry, one load (no hashchange round trip).
export function go(name) {
  history.pushState(null, '', pageHash(name));
  return openPage(name);
}

export async function route() {
  const wanted = pageFromHash();
  if (wanted && wanted === state.current) return;
  if (wanted) return openPage(wanted);
  if (state.pages.length) { location.replace(pageHash(state.pages[0])); return; }
  showEmpty();
}
window.addEventListener('hashchange', route);

export async function newPage() {
  try {
    await save();
    const { name } = await api.create('Untitled', state.current, '');
    await refreshPages();
    await go(name);
    titleInput.focus();
    titleInput.select();
  } catch (err) { toast(err.message); }
}
$('new-page').addEventListener('click', newPage);
$('empty-new').addEventListener('click', newPage);

async function renamePrompt(name) {
  if (state.current !== name) await go(name);
  titleInput.focus();
  titleInput.select();
}

/** The open page has a new id: the address, the title and the zoom go along. */
export function follow({ from, to }) {
  if (from !== state.current || from === to) return;
  rememberCanvasZoom(to, state.zoom);
  rememberCanvasZoom(from, 1);
  state.current = to;
  titleInput.value = to;
  document.title = `${to} · Canvas Notes`;
  history.replaceState(null, '', pageHash(to));
  renderPageList();
  emit('renamed', { from, to });
}

async function renameCurrent() {
  const from = state.current;
  const to = titleInput.value.trim();
  if (!from) return;
  if (!to || to === from) { titleInput.value = from; return; }
  try {
    commitEditing();
    await save();
    const { name } = await api.rename(from, to);
    follow({ kind: 'page', from, to: name });
    titleInput.value = name;
    await refreshPages();
    renderPageList();
  } catch (err) {
    titleInput.value = from;
    toast(err.message);
  }
}
titleInput.addEventListener('change', renameCurrent);
titleInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); titleInput.blur(); }
  if (e.key === 'Escape') { titleInput.value = state.current || ''; titleInput.blur(); }
});

async function movePage(name, delta) {
  const order = [...state.pages];
  const i = order.indexOf(name);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= order.length) return;
  [order[i], order[j]] = [order[j], order[i]];
  try {
    state.pages = (await api.order(order)).pages;
    renderPageList();
    announce(`${name} moved ${delta < 0 ? 'up' : 'down'}`);
  } catch (err) { toast(err.message); }
}

async function deletePage(name) {
  const ok = await confirmDialog({
    title: `Delete “${name}”?`,
    text: 'The page moves to the .trash folder inside your notes folder, so you can get it back from there.',
    ok: 'Delete page',
  });
  if (!ok) return;
  try {
    if (state.current === name) { commitEditing(); await save(); }
    const index = state.pages.indexOf(name);
    await api.remove(name);
    rememberCanvasZoom(name, 1);
    await refreshPages();
    if (state.current === name) {
      state.current = null;
      const next = state.pages[Math.min(index, state.pages.length - 1)];
      if (next) await go(next); else { history.replaceState(null, '', '#'); showEmpty(); }
    }
  } catch (err) { toast(err.message); }
}

pageFilter.addEventListener('input', renderPageList);

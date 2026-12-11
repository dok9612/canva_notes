// The sidebar: the tree of folders and pages, the search box above it and the
// "Move to…" folder picker. This module draws and listens; the work itself
// (creating, renaming, moving, deleting) is done by the `ops` that app.js hands in.
import { api } from './api.js';

// ---------- page ids ----------
// A page id is its path in the notes folder without ".md": "DSA/Binary Search".
export const folderOf = (id) => (id.includes('/') ? id.slice(0, id.lastIndexOf('/')) : '');
export const nameOf = (id) => id.slice(id.lastIndexOf('/') + 1);
export const joinId = (folder, name) => (folder ? `${folder}/${name}` : name);
export const pageHash = (id, box) => `#/page/${encodeURIComponent(id)}${box ? `&box=${encodeURIComponent(box)}` : ''}`;

/** The page (and box) an address like "#/page/DSA%2FTrees&box=ab12" points at. */
export function parseHash(hash) {
  const m = /^#\/page\/([^&]+)(?:&box=([^&]*))?/.exec(hash);
  if (!m) return null;
  try { return { id: decodeURIComponent(m[1]), box: m[2] ? decodeURIComponent(m[2]) : null }; } catch { return null; }
}

/** The children of a folder ("" is the top level), or null when there is no such folder. */
export function childrenOf(tree, folder) {
  let nodes = tree;
  let path = '';
  for (const part of folder ? folder.split('/') : []) {
    path = joinId(path, part);
    const next = nodes.find((n) => n.type === 'folder' && n.id === path);
    if (!next) return null;
    nodes = next.children || [];
  }
  return nodes;
}

/** How a child is written in an order list: a folder ends in "/". */
export const orderName = (node) => (node.type === 'folder' ? `${node.name}/` : node.name);

export function countPages(nodes) {
  let n = 0;
  for (const node of nodes || []) n += node.type === 'folder' ? countPages(node.children) : 1;
  return n;
}

const COLLAPSED_KEY = 'canvas-notes:collapsed';
const MAX_DEPTH = 3; // folders nest this deep and no deeper
const CHEVRON = '<svg class="chevron" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const plainClick = (e) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

/**
 * @param {{ops: object, createMenu: Function, announce: (text: string) => void, current: () => string|null}} config
 */
export function createSidebar({ ops, createMenu, announce, current }) {
  const $ = (id) => document.getElementById(id);
  const list = $('page-list');
  const filter = $('page-filter');
  const nav = list.closest('nav');
  const hitsEl = $('search-results');
  const hitsList = $('search-list');
  const picker = $('folder-picker');

  let tree = [];
  let pages = [];
  let folders = [];
  let shape = '';      // what is drawn, so a refresh that changes nothing costs nothing
  let stale = false;   // a redraw is waiting for a drag or an inline rename to finish
  let drag = null;     // { id } while a page is being dragged
  let renaming = null;
  let groupIds = 0;

  // ---------- which folders are closed (remembered in this browser) ----------
  const collapsed = new Set();
  try {
    for (const id of JSON.parse(localStorage.getItem(COLLAPSED_KEY)) || []) if (typeof id === 'string') collapsed.add(id);
  } catch { /* nothing remembered */ }
  function rememberCollapsed() {
    try { localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsed].filter((id) => folders.includes(id)))); } catch { /* private mode */ }
  }

  const query = () => filter.value.normalize('NFC').trim().toLowerCase();
  const pageItem = (id) => [...list.querySelectorAll('.page-item')].find((el) => el.dataset.id === id);
  const folderItem = (id) => [...list.querySelectorAll('.folder-item')].find((el) => el.dataset.folder === id);

  // ---------- drawing ----------
  function render() {
    if (drag || renaming) { stale = true; return; }
    stale = false;
    const focus = focusKey();
    const text = query();
    list.replaceChildren(...rows(tree, text, false));
    if (!list.children.length && (pages.length || folders.length)) {
      const none = document.createElement('li');
      none.className = 'no-match';
      none.textContent = 'No page or folder has that name.';
      list.append(none);
    }
    restoreFocus(focus);
  }

  // With a filter, a folder shows when its name matches (then with everything in it)
  // or when something inside it matches.
  function rows(nodes, text, all) {
    const out = [];
    for (const node of nodes) {
      const hit = Boolean(text) && (text.includes('/') ? node.id : node.name).toLowerCase().includes(text);
      if (node.type === 'folder') {
        const kids = rows(node.children || [], text, all || hit);
        if (text && !all && !hit && !kids.length) continue;
        out.push(folderRow(node, kids, Boolean(text)));
      } else if (!text || all || hit) {
        out.push(pageRow(node));
      }
    }
    return out;
  }

  function pageRow(node) {
    const item = document.createElement('li');
    item.className = 'page-item';
    item.dataset.id = node.id;
    item.draggable = true;
    const link = document.createElement('a');
    link.className = 'page-link';
    link.href = pageHash(node.id);
    link.textContent = node.name;
    if (node.id === current()) link.setAttribute('aria-current', 'page');
    const menu = createMenu({ label: `Actions for ${node.name}`, items: () => pageMenu(node) });
    item.append(link, ...menu.nodes);
    item.addEventListener('contextmenu', (e) => { e.preventDefault(); menu.openAt(e.clientX, e.clientY); });
    return item;
  }

  function folderRow(node, kids, forcedOpen) {
    const open = forcedOpen || !collapsed.has(node.id);
    const item = document.createElement('li');
    item.className = 'folder-item';
    item.dataset.folder = node.id;

    const row = document.createElement('div');
    row.className = 'folder-row';
    const group = document.createElement('ul');
    group.className = 'folder-children';
    group.id = `folder-group-${++groupIds}`;
    group.setAttribute('aria-label', `Pages in ${node.name}`);
    group.hidden = !open;

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'folder-toggle';
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-controls', group.id);
    toggle.innerHTML = CHEVRON;
    const label = document.createElement('span');
    label.className = 'folder-name';
    label.textContent = node.name;
    toggle.append(label);
    toggle.addEventListener('click', () => setOpen(item, toggle.getAttribute('aria-expanded') !== 'true'));

    const menu = createMenu({ label: `Actions for the folder ${node.name}`, items: () => folderMenu(node) });
    row.append(toggle, ...menu.nodes);
    row.addEventListener('contextmenu', (e) => { e.preventDefault(); menu.openAt(e.clientX, e.clientY); });

    if (kids.length) {
      group.append(...kids);
    } else {
      const empty = document.createElement('li');
      empty.className = 'folder-empty';
      empty.textContent = 'No pages here yet';
      group.append(empty);
    }
    const here = current();
    if (here && here.startsWith(`${node.id}/`)) row.classList.add('has-current');
    item.append(row, group);
    return item;
  }

  /** Open or close a folder in place (no redraw, so focus and a drag in progress survive). */
  function setOpen(item, open) {
    const id = item.dataset.folder;
    item.querySelector(':scope > .folder-row > .folder-toggle').setAttribute('aria-expanded', String(open));
    item.querySelector(':scope > .folder-children').hidden = !open;
    if (query()) return; // while filtering, everything is shown open; nothing to remember
    if (open) collapsed.delete(id); else collapsed.add(id);
    rememberCollapsed();
  }

  // Keep the keyboard where it was across a redraw.
  function focusKey() {
    const el = document.activeElement;
    const item = el && list.contains(el) ? el.closest('.page-item, .folder-item') : null;
    if (!item) return null;
    return { page: item.dataset.id, folder: item.dataset.folder, menu: el.classList.contains('menu-trigger') };
  }
  function restoreFocus(key) {
    if (!key) return;
    const item = key.page !== undefined ? pageItem(key.page) : folderItem(key.folder);
    const target = key.menu ? ':scope > .menu-trigger, :scope > .folder-row > .menu-trigger'
      : ':scope > .page-link, :scope > .folder-row > .folder-toggle';
    item?.querySelector(target)?.focus({ preventScroll: true });
  }

  // ---------- menus ----------
  const siblingsOf = (node) => childrenOf(tree, folderOf(node.id)) || [];
  const indexIn = (siblings, node) => siblings.findIndex((n) => n.type === node.type && n.id === node.id);

  function pageMenu(node) {
    const siblings = siblingsOf(node);
    const i = indexIn(siblings, node);
    return [
      { label: 'Rename', action: () => ops.renamePage(node.id) },
      { label: 'Duplicate', action: () => ops.duplicatePage(node.id) },
      { label: 'Move to…', disabled: !folders.length, action: async () => {
        const to = await pickFolder({ title: `Move “${node.name}” to…`, here: folderOf(node.id) });
        if (to !== null) ops.movePage(node.id, to);
      } },
      { label: 'Move up', disabled: i <= 0, action: () => ops.shift(node, -1) },
      { label: 'Move down', disabled: i < 0 || i === siblings.length - 1, action: () => ops.shift(node, 1) },
      { label: 'Delete', danger: true, action: () => ops.deletePage(node.id) },
    ];
  }

  function folderMenu(node) {
    const siblings = siblingsOf(node);
    const i = indexIn(siblings, node);
    const depth = node.id.split('/').length;
    const inside = (id) => id === node.id || id.startsWith(`${node.id}/`);
    return [
      { label: 'New page here', action: () => ops.newPage(node.id) },
      { label: 'New folder here', disabled: depth >= MAX_DEPTH, action: () => ops.newFolder(node.id) },
      { label: 'Rename', action: () => renameFolder(node.id) },
      { label: 'Move to…', action: async () => {
        const to = await pickFolder({ title: `Move the folder “${node.name}” to…`, here: folderOf(node.id), blocked: inside });
        if (to !== null) ops.moveFolder(node.id, to);
      } },
      { label: 'Move up', disabled: i <= 0, action: () => ops.shift(node, -1) },
      { label: 'Move down', disabled: i < 0 || i === siblings.length - 1, action: () => ops.shift(node, 1) },
      { label: 'Delete', danger: true, action: () => ops.deleteFolder(node.id) },
    ];
  }

  // ---------- "Move to…": choose a folder ----------
  /** Resolves with the chosen folder id ("" is the top level), or null if cancelled. */
  function pickFolder({ title, here, blocked = () => false }) {
    $('folder-picker-title').textContent = title;
    const choices = $('folder-picker-list');
    choices.replaceChildren();
    let chosen = null;
    const add = (id, label, depth) => {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'folder-choice';
      button.dataset.folder = id;
      button.style.paddingInlineStart = `${10 + depth * 16}px`;
      button.textContent = id === here ? `${label} (where it is now)` : label;
      button.disabled = id === here || blocked(id);
      if (id === here) button.setAttribute('aria-current', 'true');
      button.addEventListener('click', () => { chosen = id; picker.close(); });
      item.append(button);
      choices.append(item);
    };
    add('', 'Top level', 0);
    for (const id of folders) add(id, nameOf(id), id.split('/').length);
    picker.showModal();
    (choices.querySelector('button:not(:disabled)') || picker.querySelector('button[value="cancel"]')).focus();
    return new Promise((resolve) => {
      picker.addEventListener('close', () => resolve(chosen), { once: true });
    });
  }

  // ---------- renaming a folder in place ----------
  function renameFolder(id) {
    const item = folderItem(id);
    if (!item || renaming) return;
    const row = item.querySelector(':scope > .folder-row');
    const toggle = row.querySelector('.folder-toggle');
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'folder-rename';
    input.value = nameOf(id);
    input.maxLength = 120;
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.setAttribute('aria-label', `Name of the folder ${nameOf(id)}`);
    renaming = id;
    const finish = (commit) => {
      if (renaming !== id) return;
      renaming = null;
      const name = input.value.replace(/[\\/]/g, ' ').trim();
      const typing = document.activeElement === input;
      input.remove();
      toggle.hidden = false;
      if (stale) render();
      if (commit && name && name !== nameOf(id)) ops.renameFolder(id, name);
      else if (typing) focusFolder(id);
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation(); // the arrow keys belong to the text here, not to the tree
      if (e.isComposing) return;
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));
    toggle.hidden = true;
    row.insertBefore(input, toggle);
    input.focus();
    input.select();
  }

  function focusFolder(id) {
    folderItem(id)?.querySelector(':scope > .folder-row > .folder-toggle')?.focus({ preventScroll: true });
  }
  function focusPage(id) {
    pageItem(id)?.querySelector(':scope > .page-link')?.focus({ preventScroll: true });
  }

  // ---------- keyboard: arrow keys walk the tree and the search results ----------
  const STOPS = '.page-link, .folder-toggle, .search-hit';
  const stops = () => [...nav.querySelectorAll(STOPS)].filter((el) => el.getClientRects().length);

  nav.addEventListener('keydown', (e) => {
    const el = e.target;
    if (!el.matches?.(STOPS) || e.metaKey || e.ctrlKey) return;
    const item = el.closest('.page-item, .folder-item');
    const isFolder = el.classList.contains('folder-toggle');
    // Alt+Up and Alt+Down move the page or folder itself, as dragging would.
    if (e.altKey) {
      const delta = { ArrowUp: -1, ArrowDown: 1 }[e.key];
      const node = item && nodeOf(item);
      if (!delta || !node) return;
      e.preventDefault();
      ops.shift(node, delta);
      return;
    }
    const all = stops();
    const i = all.indexOf(el);
    let next = null;
    if (e.key === 'ArrowDown') next = all[i + 1];
    else if (e.key === 'ArrowUp') next = all[i - 1] || filter;
    else if (e.key === 'Home') next = all[0];
    else if (e.key === 'End') next = all[all.length - 1];
    else if (e.key === 'ArrowRight' && isFolder) {
      if (el.getAttribute('aria-expanded') === 'true') next = item.querySelector(':scope > .folder-children').querySelector(STOPS);
      else setOpen(item, true);
    } else if (e.key === 'ArrowLeft' && item) {
      if (isFolder && el.getAttribute('aria-expanded') === 'true') setOpen(item, false);
      else next = item.parentElement.closest('.folder-item')?.querySelector(':scope > .folder-row > .folder-toggle');
    } else if (e.key === 'F2' && item) {
      if (isFolder) renameFolder(item.dataset.folder); else ops.renamePage(item.dataset.id);
    } else return;
    e.preventDefault();
    next?.focus();
  });

  function nodeOf(item) {
    const folder = item.dataset.folder;
    const id = folder !== undefined ? folder : item.dataset.id;
    const type = folder !== undefined ? 'folder' : 'page';
    return (childrenOf(tree, folderOf(id)) || []).find((n) => n.type === type && n.id === id) || null;
  }

  // ---------- drag a page to reorder it or to put it in another folder ----------
  // (Every move a drag can make is also in the menus: Move up, Move down, Move to…)
  let dropMark = null;
  let springTimer;
  function markDrop(el, cls) {
    if (dropMark && (dropMark.el !== el || dropMark.cls !== cls)) dropMark.el.classList.remove(dropMark.cls);
    dropMark = el ? { el, cls } : null;
    el?.classList.add(cls);
  }

  function dropTarget(e) {
    const row = e.target.closest?.('.page-item, .folder-row');
    if (row?.classList.contains('page-item')) {
      const id = row.dataset.id;
      if (id === drag.id) return null;
      const r = row.getBoundingClientRect();
      const after = e.clientY > r.top + r.height / 2;
      return { folder: folderOf(id), ref: { type: 'page', id }, after, el: row, cls: after ? 'drop-after' : 'drop-before' };
    }
    const inFolder = e.target.closest?.('.folder-item');
    if (row) {
      // The top edge of a folder's row means "just above the folder"; the rest means "into it".
      const id = inFolder.dataset.folder;
      const r = row.getBoundingClientRect();
      if (e.clientY < r.top + r.height * 0.25) return { folder: folderOf(id), ref: { type: 'folder', id }, after: false, el: row, cls: 'drop-before' };
      return { folder: id, el: row, cls: 'drop-into', closed: inFolder.querySelector(':scope > .folder-children').hidden ? inFolder : null };
    }
    if (inFolder) return { folder: inFolder.dataset.folder, el: inFolder.querySelector(':scope > .folder-row'), cls: 'drop-into' };
    return { folder: '', el: list, cls: 'drop-end' }; // below everything: the end of the top level
  }

  function endDrag() {
    if (!drag) return;
    pageItem(drag.id)?.classList.remove('dragging');
    drag = null;
    markDrop(null);
    clearTimeout(springTimer);
    if (stale) render();
  }

  list.addEventListener('dragstart', (e) => {
    const item = e.target.closest?.('.page-item');
    if (!item || renaming) return;
    drag = { id: item.dataset.id };
    e.dataTransfer.effectAllowed = 'move';
    item.classList.add('dragging');
  });
  list.addEventListener('dragend', endDrag);
  nav.addEventListener('dragover', (e) => {
    if (!drag) return;
    const target = dropTarget(e);
    markDrop(target?.el, target?.cls);
    clearTimeout(springTimer);
    if (!target) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    // Hovering over a closed folder for a moment opens it.
    if (target.closed) springTimer = setTimeout(() => setOpen(target.closed, true), 700);
  });
  nav.addEventListener('dragleave', (e) => {
    if (drag && !nav.contains(e.relatedTarget)) markDrop(null);
  });
  nav.addEventListener('drop', (e) => {
    if (!drag) return;
    e.preventDefault();
    const target = dropTarget(e);
    const { id } = drag;
    endDrag();
    if (!target) return;
    const siblings = (childrenOf(tree, target.folder) || []).filter((n) => !(n.type === 'page' && n.id === id));
    let index = siblings.length;
    if (target.ref) {
      const at = siblings.findIndex((n) => n.type === target.ref.type && n.id === target.ref.id);
      if (at >= 0) index = at + (target.after ? 1 : 0);
    }
    ops.movePage(id, target.folder, index);
  });

  // ---------- search: names at once, the text of pages a moment later ----------
  let searchTimer;
  let searchRun = 0;
  let searching = false;
  let enterWaiting = false;

  function onFilter() {
    render();
    clearTimeout(searchTimer);
    const text = filter.value.normalize('NFC').trim();
    const run = ++searchRun;
    enterWaiting = false;
    searching = Boolean(text);
    if (!text) { showHits([], ''); return; }
    searchTimer = setTimeout(async () => {
      let results = [];
      try { results = (await api.search(text)).results || []; } catch { /* offline, or an older server: names still filter */ }
      if (run !== searchRun) return;
      searching = false;
      // Name matches are in the tree above already.
      showHits(results.filter((r) => !r.title && pages.includes(r.page)), text);
      if (enterWaiting) { enterWaiting = false; openBest(); }
    }, 180);
  }

  function showHits(results, text) {
    hitsList.replaceChildren();
    hitsEl.hidden = !results.length;
    if (!results.length) return;
    const parts = new RegExp(`(${escapeRe(text)})`, 'gi');
    for (const r of results) {
      const item = document.createElement('li');
      const link = document.createElement('a');
      link.className = 'search-hit';
      link.href = pageHash(r.page, r.box);
      const where = document.createElement('span');
      where.className = 'hit-page';
      where.textContent = nameOf(r.page);
      link.append(where);
      if (folderOf(r.page)) {
        const folder = document.createElement('span');
        folder.className = 'hit-folder';
        folder.textContent = `in ${folderOf(r.page).split('/').join(' / ')}`;
        link.append(' ', folder);
      }
      const snippet = document.createElement('span');
      snippet.className = 'hit-snippet';
      String(r.snippet || '').split(parts).forEach((piece, i) => {
        if (!piece) return;
        if (i % 2) { const mark = document.createElement('mark'); mark.textContent = piece; snippet.append(mark); } else snippet.append(piece);
      });
      link.append(snippet);
      // Opened by script rather than by address, so the same match can be shown twice in a row.
      link.addEventListener('click', (e) => {
        if (!plainClick(e)) return;
        e.preventDefault();
        ops.open(r.page, r.box);
      });
      item.append(link);
      hitsList.append(item);
    }
    announce(`${results.length} ${results.length === 1 ? 'match' : 'matches'} in the text of pages`);
  }

  /** Enter in the search box: the first page whose name matches, else the first match in the text. */
  function openBest() {
    if (!query()) return;
    const first = nav.querySelector('.page-link, .search-hit');
    if (first) first.click();
    else if (searching) enterWaiting = true;
  }

  filter.addEventListener('input', onFilter);
  filter.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); stops()[0]?.focus(); }
    else if (e.key === 'Enter') { e.preventDefault(); openBest(); }
    else if (e.key === 'Escape' && filter.value) { e.preventDefault(); filter.value = ''; onFilter(); }
  });

  return {
    /** Take a fresh answer of GET /api/pages. Redraws only if the tree itself changed. */
    setTree(next) {
      tree = next.tree;
      pages = next.pages;
      folders = next.folders;
      const now = JSON.stringify(tree, (key, value) => (key === 'mtime' ? undefined : value));
      if (now === shape && list.children.length) return;
      shape = now;
      render();
    },
    render,
    /** Show the page in the tree: open the folders around it and scroll it into view. */
    reveal(id) {
      let changed = false;
      for (let folder = folderOf(id); folder; folder = folderOf(folder)) changed = collapsed.delete(folder) || changed;
      if (changed) rememberCollapsed();
      render();
      pageItem(id)?.scrollIntoView({ block: 'nearest' });
    },
    /** A folder has a new id: keep its open or closed state. */
    folderMoved(from, to) {
      for (const id of [...collapsed]) {
        if (id !== from && !id.startsWith(`${from}/`)) continue;
        collapsed.delete(id);
        collapsed.add(to + id.slice(from.length));
      }
    },
    renameFolder,
    focusFolder,
    focusPage,
    focusFilter() { filter.focus(); filter.select(); },
  };
}

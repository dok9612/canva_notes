// The sidebar's list of pages and folders: drawing it, its menus, renaming in place, and
// moving around in it with the keyboard. It only shows and asks. The work itself (creating,
// renaming, moving, deleting) is done by the `ops` that pages.js hands in.
import { $, clamp } from './core.js';
import { createMenu } from './menu.js';
import {
  MAX_DEPTH, bestMatch, childrenOf, depthOf, filterTree, folderOf, foldersAround, idAfter, isInside, nameOf, pageHash,
  plainName, sameNode, wordsOf,
} from './sidebar/ids.js';
import { isShown, make } from './sidebar/dom.js';
import { listKeys } from './sidebar/keys.js';
import { enableDrag } from './sidebar/drag.js';
import { enableSearch } from './sidebar/search.js';
import { hasElsewhere, pickFolder } from './sidebar/folder-picker.js';

export * from './sidebar/ids.js';

/** Other modules add to the menu of a page or a folder by pushing a function
 *  (id) => [menu items]. They go just above Delete. */
export const pageMenuParts = [];
export const folderMenuParts = [];

const CHEVRON = '<svg class="chevron" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M4.5 2.5 8 6l-3.5 3.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const keyOf = (node) => (node.type === 'folder' ? `${node.id}/` : node.id);
const keysIn = (nodes) => nodes.flatMap((n) => (n.type === 'folder' ? [keyOf(n), ...keysIn(n.children)] : keyOf(n)));
// A page that was only written to looks the same in the list.
const looks = (tree) => JSON.stringify(tree, (key, value) => (key === 'mtime' ? undefined : value));

// ---------- which folders are closed (remembered in this browser) ----------
const CLOSED_KEY = 'canvas-notes:closed-folders';
function closedFolders() {
  try { return new Set(JSON.parse(localStorage.getItem(CLOSED_KEY))); } catch { return new Set(); }
}
// Other windows share the list, so it is read again for every change to it.
function rememberClosed(change) {
  try { localStorage.setItem(CLOSED_KEY, JSON.stringify([...change(closedFolders())])); } catch { /* private mode: not remembered */ }
}

/**
 * @param {{ current: () => string|null, ops: {
 *   newPage(folder: string): void, newFolder(parent: string): void, duplicate(id: string): void,
 *   rename(node: object, name: string): Promise<void>, remove(node: object): void,
 *   move(node: object, folder: string, index?: number): void, shift(node: object, by: number): void,
 *   open(id: string, spot?: object): void, leave(back?: boolean): void }}} config
 */
export function createSidebar({ current, ops }) {
  const list = $('page-list');
  const filter = $('page-filter');
  const nav = list.closest('nav');

  // A row is { node, el, line, main, label, menu, group, open }: its <li>, the strip that
  // is seen as the row, the link or button in it, the text in that, and for a folder the
  // list inside it. Rows live as long as their page or folder, so that a change made
  // elsewhere does not disturb the focus, the scroll position or anything in progress.
  const rows = new Map();          // key of a node -> row
  const byLine = new WeakMap();    // the strip -> row
  const rowOf = (el) => byLine.get(el?.closest('.page-item, .folder-row'));
  const folderRow = (id) => rows.get(`${id}/`);

  let tree = [];       // what is drawn
  let latest = null;   // a newer tree, waiting for a menu, a drag or a rename to be over
  let stop = null;     // the row that Tab goes to
  let renaming = null; // { node, input } while a name is being edited
  let groups = 0;

  // ---------- drawing ----------
  function makeRow(node) {
    const isFolder = node.type === 'folder';
    const el = make('li', isFolder ? 'folder-item' : 'page-item');
    const main = isFolder ? make('button', 'folder-toggle') : make('a', 'page-link');
    const label = make('span', 'row-name');
    const menu = createMenu({ label: '', items: () => menuOf(row.node) });
    const row = { node, el, line: isFolder ? make('div', 'folder-row') : el, main, label, menu, group: null, open: true };
    if (isFolder) {
      row.open = !closedFolders().has(node.id);
      row.group = make('ul', 'folder-children');
      row.group.id = `folder-${groups += 1}`;
      main.innerHTML = CHEVRON;
      main.setAttribute('aria-controls', row.group.id);
      // A search shows everything it finds open; what is closed then is not remembered.
      main.addEventListener('click', () => setOpen(row, row.group.hidden, !searching()));
      el.append(row.line, row.group);
    }
    main.append(label);
    main.tabIndex = menu.trigger.tabIndex = -1;
    row.line.append(main, ...menu.nodes);
    row.line.addEventListener('contextmenu', (e) => { e.preventDefault(); menu.openAt(e.clientX, e.clientY); });
    byLine.set(row.line, row);
    return row;
  }

  function showNode(node) {
    const row = rows.get(keyOf(node)) || makeRow(node);
    rows.set(keyOf(node), row);
    row.node = node;
    if (row.label.textContent !== node.name) {
      row.label.textContent = node.name;
      row.menu.trigger.setAttribute('aria-label', `Actions for ${row.group ? 'the folder ' : ''}${node.name}`);
    }
    if (row.group) {
      row.el.dataset.folder = node.id;
      row.group.setAttribute('aria-label', node.name);
      row.group.style.setProperty('--depth', depthOf(node.id));
      showOpen(row, row.open || searching());
      fill(row.group, node.children);
    } else {
      row.el.dataset.id = node.id;
      row.main.setAttribute('href', pageHash(node.id));
    }
    return row.el;
  }

  // Make a list hold exactly these, moving as little as possible.
  function fill(group, nodes) {
    const items = nodes.map(showNode);
    if (!items.length && group !== list) items.push(group.querySelector(':scope > .folder-empty') || make('li', 'folder-empty', 'No pages here yet'));
    const keep = new Set(items);
    for (const el of [...group.children]) if (!keep.has(el)) el.remove();
    items.forEach((el, i) => {
      const there = group.children[i] || null;
      if (there === el) return;
      // moveBefore() leaves the focus in what it moves; not every browser has it yet.
      if (group.moveBefore && el.isConnected && group.isConnected) group.moveBefore(el, there);
      else group.insertBefore(el, there);
    });
  }

  const searching = () => wordsOf(filter.value).length > 0;
  const busy = () => Boolean(renaming) || drag.active() || Boolean(list.querySelector(':popover-open'));

  function draw() {
    if (busy()) return;
    if (latest) {
      tree = latest;
      latest = null;
      const there = new Set(keysIn(tree));
      for (const key of rows.keys()) if (!there.has(key)) rows.delete(key);
    }
    const focused = list.contains(document.activeElement) ? document.activeElement : null;
    const place = focused ? shownRows().findIndex((row) => row.line.contains(focused)) : -1;

    const words = wordsOf(filter.value);
    const found = words.length ? filterTree(tree, words) : tree;
    fill(list, found);
    list.classList.toggle('has-folders', tree.some((n) => n.type === 'folder'));
    const best = words.length ? bestMatch(found, words) : null;
    for (const row of rows.values()) row.line.classList.toggle('best-match', row.node === best);
    markCurrent();

    if (focused && document.activeElement !== focused) {
      // It was moved, or it is gone and the row that took its place gets the focus.
      focused.focus({ preventScroll: true });
      if (document.activeElement !== focused) {
        const now = shownRows();
        (now[clamp(place, 0, now.length - 1)]?.main || filter).focus({ preventScroll: true });
      }
    }
  }
  // What had to wait is drawn when the menu that was in the way closes.
  list.addEventListener('toggle', (e) => { if (e.newState === 'closed' && latest) draw(); }, true);

  const shownRows = () => [...list.querySelectorAll('.page-item, .folder-row')].filter(isShown).map(rowOf);

  function markCurrent() {
    const id = current();
    for (const { node, main, line } of rows.values()) {
      if (node.type === 'folder') line.classList.toggle('has-current', Boolean(id) && isInside(id, node.id));
      else if (node.id === id) main.setAttribute('aria-current', 'page');
      else main.removeAttribute('aria-current');
    }
    // One row at a time is a stop for the Tab key; the arrow keys go to the others.
    if (list.contains(document.activeElement) && stop && isShown(stop.line)) return;
    const shown = shownRows();
    setStop(shown.find(({ node }) => node.id === id && node.type === 'page')
      || shown.findLast(({ line }) => line.classList.contains('has-current')) || shown[0]);
  }

  function setStop(row) {
    if (stop) stop.main.tabIndex = stop.menu.trigger.tabIndex = -1;
    stop = row || null;
    if (stop) stop.main.tabIndex = stop.menu.trigger.tabIndex = 0;
  }
  list.addEventListener('focusin', (e) => { const row = rowOf(e.target); if (row) setStop(row); });

  // ---------- opening and closing folders ----------
  function showOpen(row, open) {
    row.group.hidden = !open;
    row.main.setAttribute('aria-expanded', String(open));
  }

  function setOpen(row, open, remember = true) {
    showOpen(row, open);
    if (!remember) return;
    row.open = open;
    rememberClosed((all) => {
      if (open) all.delete(row.node.id); else all.add(row.node.id);
      return [...all].filter((id) => folderRow(id));
    });
  }

  function openAround(id) {
    for (const row of foldersAround(id).map(folderRow)) if (row && !row.open) setOpen(row, true);
  }

  function bringIntoView({ line }) {
    const view = nav.getBoundingClientRect();
    const r = line.getBoundingClientRect();
    nav.scrollTop += Math.min(0, r.top - view.top) + Math.max(0, r.bottom - view.bottom);
  }

  // ---------- menus ----------
  const menuOf = (node) => (node.type === 'folder' ? folderMenu : pageMenu)(node);

  const moveItems = (node) => {
    const siblings = childrenOf(tree, folderOf(node.id)) || [];
    const at = siblings.findIndex((n) => sameNode(n, node));
    return [
      { label: 'Move to…', disabled: !hasElsewhere(node, tree), action: () => moveTo(node) },
      // Among search results, up and down would mean nothing.
      { label: 'Move up', disabled: at <= 0 || searching(), action: () => ops.shift(node, -1) },
      { label: 'Move down', disabled: at < 0 || at === siblings.length - 1 || searching(), action: () => ops.shift(node, 1) },
    ];
  };

  const pageMenu = (node) => [
    { label: 'Rename', action: () => startRename(node) },
    { label: 'Duplicate', action: () => ops.duplicate(node.id) },
    ...moveItems(node),
    ...pageMenuParts.flatMap((part) => part(node.id)),
    { separator: true },
    { label: 'Delete', danger: true, action: () => ops.remove(node) },
  ];

  const folderMenu = (node) => [
    { label: 'New page here', action: () => ops.newPage(node.id) },
    { label: 'New folder here', disabled: depthOf(node.id) >= MAX_DEPTH, action: () => ops.newFolder(node.id) },
    { label: 'Rename', action: () => startRename(node) },
    ...moveItems(node),
    ...folderMenuParts.flatMap((part) => part(node.id)),
    { separator: true },
    { label: 'Delete', danger: true, action: () => ops.remove(node) },
  ];

  async function moveTo(node) {
    const folder = await pickFolder(node, tree);
    if (folder !== null) ops.move(node, folder);
  }

  // ---------- renaming in place ----------
  function startRename(node) {
    const row = rows.get(keyOf(node));
    if (!row || renaming) return;
    const input = make('input', 'row-rename');
    input.type = 'text';
    input.value = node.name;
    input.maxLength = 120;
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.setAttribute('aria-label', `New name for ${row.group ? 'the folder ' : ''}${node.name}`);
    renaming = { node, input };
    row.line.classList.add('renaming');
    row.main.after(input);
    bringIntoView(row);
    input.focus({ preventScroll: true });
    input.select();

    const finish = async (commit) => {
      if (renaming?.input !== input) return;
      renaming = null;
      const name = plainName(input.value);
      const typing = document.activeElement === input;
      input.remove();
      row.line.classList.remove('renaming');
      if (typing) row.main.focus({ preventScroll: true });
      if (commit && name && name !== node.name) {
        row.label.textContent = name; // already, while the server does it
        await ops.rename(row.node, name); // it may have moved in the meantime
        row.label.textContent = row.node.name;
      }
      draw();
    };
    input.addEventListener('keydown', (e) => {
      // Enter that ends the writing of a Korean or Japanese syllable is not the end of the name.
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key !== 'Enter' && e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      finish(e.key === 'Enter');
    });
    // Clicking elsewhere keeps the new name; going to another window leaves it being edited.
    input.addEventListener('blur', () => { if (document.activeElement !== input) finish(true); });
  }
  list.addEventListener('dblclick', (e) => {
    const row = rowOf(e.target);
    if (row?.main.contains(e.target)) startRename(row.node);
  });

  // ---------- keyboard ----------
  const nextRow = listKeys();

  /** What a key does to the row that has the focus, or null. */
  function rowAction(e, row) {
    const { node, main, group } = row;
    if (e.altKey) return { ArrowUp: () => ops.shift(node, -1), ArrowDown: () => ops.shift(node, 1) }[e.key];
    if (e.key === 'Delete' || (e.key === 'Backspace' && (e.metaKey || e.ctrlKey))) return () => ops.remove(node);
    if (e.metaKey || e.ctrlKey || e.shiftKey) return null;
    if (e.key === 'F2') return () => startRename(node);
    if (e.key === ' ' && !group) return () => main.click(); // as Enter does
    if (e.key === 'ArrowRight' && group?.hidden) return () => main.click();
    if (e.key === 'ArrowRight' && group) return () => rowOf(group.querySelector('.page-item, .folder-row'))?.main.focus();
    if (e.key === 'ArrowLeft' && group && !group.hidden) return () => main.click();
    if (e.key === 'ArrowLeft') return () => folderRow(folderOf(node.id))?.main.focus();
    return null;
  }

  // The rows and, below them, what was found in the text of pages are one list to walk through.
  const stops = () => [...nav.querySelectorAll('.page-link, .folder-toggle, .search-hit, .more-hits')].filter(isShown);

  nav.addEventListener('keydown', (e) => {
    const el = e.target;
    if (el === renaming?.input || el.closest('.menu-pop')) return;
    if (e.key === 'Escape' && searching()) { e.preventDefault(); search.clear(); ops.leave(); return; }
    const row = rowOf(el);
    if (row && el !== row.main) { // on the row's menu button
      if (e.key === 'ArrowLeft') { e.preventDefault(); row.main.focus(); }
      return;
    }
    const all = stops();
    const next = e.key === 'ArrowUp' && !e.altKey && el === all[0] ? filter : nextRow(e, all, el);
    const action = next ? () => next.focus() : row && rowAction(e, row);
    if (!action) return;
    e.preventDefault();
    action();
  });

  // A name that does not fit is shown in full when the pointer rests on it.
  list.addEventListener('pointerover', (e) => {
    const row = rowOf(e.target);
    if (row) row.main.title = row.main.scrollWidth > row.main.clientWidth ? row.node.name : '';
  });

  // ---------- drag and drop, and the search box ----------
  const drag = enableDrag({
    nav, list, rowOf,
    rowFor: folderRow,
    childrenOf: (folder) => childrenOf(tree, folder) || [],
    canDrag: () => !renaming && !searching(),
    peek: (row) => showOpen(row, true),
    drop(node, folder, index) {
      // A folder that opened for this stays open if something was put in it.
      const row = folderRow(folder);
      if (row && !row.group.hidden) { openAround(folder); setOpen(row, true); }
      ops.move(node, folder, index);
    },
    ended: draw,
  });

  const search = enableSearch({
    filter,
    changed: draw,
    first: () => stops()[0],
    best: () => [...rows.values()].find((row) => row.line.classList.contains('best-match') && isShown(row.line))?.node.id,
    open: ops.open,
    leave: ops.leave,
  });

  return {
    /** Take a fresh list of pages and folders. */
    setTree(next) {
      if (looks(next) !== looks(latest || tree)) { latest = next; draw(); }
      search.refresh();
    },
    /** A page or folder has a new id, { kind, from, to }: the same rows go on under it. */
    renamed(change) {
      const now = [...rows.values()];
      rows.clear();
      for (const row of now) {
        const id = idAfter(row.node.type, row.node.id, change);
        if (id !== row.node.id) row.node = { ...row.node, id, name: nameOf(id) };
        rows.set(keyOf(row.node), row);
      }
      rememberClosed((all) => [...all].map((id) => idAfter('folder', id, change)));
    },
    markCurrent,
    /** Bring the open page into view, opening the folders around it unless told not to. */
    reveal(id, openFolders = true) {
      if (openFolders) openAround(id);
      markCurrent();
      const row = rows.get(id);
      if (row && isShown(row.line)) bringIntoView(row);
    },
    /** Go to a folder in the list, open. */
    showFolder(id) {
      if (searching()) search.clear();
      openAround(id);
      const row = folderRow(id);
      if (!row) return;
      setOpen(row, true);
      bringIntoView(row);
      row.main.focus({ preventScroll: true });
    },
    renameFolder(id) {
      if (searching()) search.clear();
      openAround(id);
      const row = folderRow(id);
      if (row) startRename(row.node);
    },
  };
}

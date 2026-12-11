// Groups: titled frames on the canvas that hold boxes.
//
// A group is a box of type "group". The boxes in it name it (box.group) and keep their own
// place on the canvas, so on the page a group is only a frame drawn behind them: nothing is
// nested, and an embedded file keeps running when it joins, leaves or is folded away.
// All that shows is drawn from the data, in draw(), so undo, a reload and a change made on
// another device need nothing of their own.
import {
  $, GROUP_HEAD as HEAD, GROUP_MAX, GROUP_MIN_W, GROUP_PAD as PAD, TOP_GAP, announce, emit, newId, on, scroller, state, surface,
} from './core.js';
import { clientToSurface, fitSurface, place } from './canvas.js';
import { arrange, beginMove, boundsOf, rectOf } from './arrange.js';
import { changed, duplicateBoxes, kinds, menuParts, mountBox, removeBox, selectionParts } from './boxes.js';
import { commitEditing, startEdit } from './editor.js';
import { cleanTitle } from './format.js';
import { markDirty } from './save.js';

const GAP = 24;            // between boxes that "+" and "Tidy up" place
const NOTE_W = 480;        // a new note, where the group has room for it
const NEW = { w: 560, h: 360 };
const UNNAMED = 'Group';

// ---------- looking things up ----------
const isGroup = (record) => record.box.type === 'group';
const groups = () => [...state.boxes.values()].filter(isGroup);
const membersOf = (id) => [...state.boxes.values()].filter((r) => r.box.group === id);
const homeOf = (record) => state.boxes.get(record.box.group);
const nameOf = (box) => box.title || UNNAMED;
const notes = (n) => (n === 1 ? '1 note' : `${n} notes`);
const isBlank = ({ box }) => box.type === 'text' && !box.text.trim();
const overlap = (a, b, gap = 0) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

/** Top to bottom; boxes that start at about the same height go from left to right. */
function inReadingOrder(records) {
  const rows = [];
  for (const r of [...records].sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x)) {
    if (rows.length && r.box.y - rows.at(-1)[0].box.y < GAP) rows.at(-1).push(r);
    else rows.push([r]);
  }
  return rows.flatMap((row) => row.sort((a, b) => a.box.x - b.box.x));
}

// ---------- the frame ----------
kinds.group = {
  label: 'group',
  build,
  members: (box) => membersOf(box.id).map((r) => r.box.id),
  duplicate,
  deleted(box) {
    const n = membersOf(box.id).length;
    return n ? `Group and ${notes(n)} deleted.` : 'Group deleted.';
  },
  items(box) {
    const still = box.collapsed || !membersOf(box.id).length; // nothing to see or to arrange
    return [
      { label: 'Rename', action: () => rename(box) },
      { label: 'Add a note', action: () => addNote(box) },
      { label: box.collapsed ? 'Expand' : 'Collapse', action: () => setCollapsed(box, !box.collapsed) },
      { label: 'Fit to its notes', disabled: still, action: () => fit(box) },
      { label: 'Tidy up', disabled: still, action: () => tidy(box) },
      { label: 'Ungroup', action: () => ungroup(box) },
    ];
  },
};

const FOLD = 'M4 6.2 8 10l4-3.8';
const PLUS = 'M8 3.2v9.6M3.2 8h9.6';
function iconButton(className, label, shape, run) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `icon-btn ${className}`;
  button.setAttribute('aria-label', label);
  button.innerHTML = `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="${shape}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  button.addEventListener('click', run);
  return button;
}

// boxes.js made the usual frame: a bar with a grip and a menu, a body, a corner to resize.
// Here the bar becomes the group's header, inside the frame and always in view, and the
// body is the tinted panel.
function build(record) {
  const { box, el, bar, menu, body } = record;
  el.setAttribute('role', 'region');
  bar.className = 'group-bar';
  record.fold = iconButton('group-fold', 'Show the notes in this group', FOLD, () => setCollapsed(box, !box.collapsed));
  record.title = titleButton(box);
  record.count = document.createElement('span');
  record.count.className = 'group-count';
  record.add = iconButton('group-add', 'Add a note to this group', PLUS, () => addNote(box));
  record.add.title = 'Add a note';
  bar.prepend(record.fold, record.title, record.count);
  menu.anchor.before(record.add);
  const hint = document.createElement('p');
  hint.className = 'group-hint';
  hint.textContent = 'Click here to write, or drag notes in.';
  body.append(hint);
}

// The title is a handle too: drag it to move the group, click it to rename the group.
function titleButton(box) {
  const title = document.createElement('button');
  title.type = 'button';
  title.className = 'group-title';
  let press = { x: 0, y: 0 };
  let dragged = false;
  title.addEventListener('pointerdown', (e) => {
    press = { x: e.clientX, y: e.clientY };
    dragged = false;
    // A finger that starts on a title scrolls the canvas, as it does everywhere else.
    if (e.pointerType !== 'touch') beginMove(box.id, title, e, () => announce(`${nameOf(box)} moved`));
  });
  title.addEventListener('pointermove', (e) => {
    if (e.buttons && Math.hypot(e.clientX - press.x, e.clientY - press.y) >= 4) dragged = true;
  });
  title.addEventListener('click', (e) => {
    // Shift, Cmd and Ctrl with a click select (select.js).
    if (!dragged && !e.shiftKey && !e.metaKey && !e.ctrlKey) rename(box, e);
    dragged = false;
  });
  return title;
}

let drawing = false;
let hasGroups = false;
function drawSoon() {
  if (drawing) return;
  drawing = true;
  queueMicrotask(draw);
}
for (const event of ['mount', 'paint', 'unmount', 'change']) on(event, drawSoon);

/** Bring every frame, and what being in a group does to a box, in line with the data. */
function draw() {
  drawing = false;
  const frames = groups();
  if (!frames.length && !hasGroups) return;
  hasGroups = frames.length > 0;
  for (const record of state.boxes.values()) {
    if (isGroup(record)) continue;
    const home = homeOf(record);
    record.el.classList.toggle('in-group', Boolean(home));
    // Out of sight, not gone: an embedded file runs on, and is as it was when it comes back.
    record.el.hidden = Boolean(home?.box.collapsed);
  }
  for (const record of frames) {
    const { box, el, title, count, fold } = record;
    const n = membersOf(box.id).length;
    const folded = Boolean(box.collapsed);
    const look = `${n} ${folded} ${nameOf(box)}`;
    if (record.look === look) continue;
    record.look = look;
    el.classList.toggle('collapsed', folded);
    el.classList.toggle('empty', !n);
    el.setAttribute('aria-label', `Group: ${nameOf(box)}, ${n ? notes(n) : 'empty'}${folded ? ', collapsed' : ''}`);
    title.textContent = nameOf(box);
    title.title = `${nameOf(box)}\nClick to rename, drag to move`;
    count.textContent = n ? notes(n) : 'Empty';
    count.hidden = !folded;
    fold.setAttribute('aria-expanded', String(!folded));
    fold.title = folded ? 'Expand' : 'Collapse';
  }
  orderTabs();
}

// Tab goes to a group's header and then through its boxes. The boxes keep their place in the
// document, because moving an embedded file there would reload it. Browsers that know
// reading-flow follow these numbers; others keep the order in which the boxes were made.
function orderTabs() {
  surface.classList.toggle('has-groups', hasGroups);
  let n = 0;
  const number = (record) => {
    n += 1;
    if (record.tab === n) return;
    record.tab = n;
    record.el.style.setProperty('reading-order', n);
  };
  for (const el of surface.children) {
    const record = state.boxes.get(el.dataset.id);
    if (!record || homeOf(record)) continue;
    number(record);
    if (isGroup(record)) inReadingOrder(membersOf(record.box.id)).forEach(number);
  }
}

// groups.css sizes the header by the canvas zoom, so a title can be read from far away.
on('zoom', (z) => surface.style.setProperty('--zoom', z));

// The header shows its buttons while the pointer is anywhere in the frame. The frame itself
// lets the pointer through to the canvas, so :hover cannot tell.
let pointed = null;
function point(record) {
  if (record === pointed) return;
  pointed?.el.classList.remove('pointed');
  record?.el.classList.add('pointed');
  pointed = record;
}
// (Over an embedded file there are no moves to hear, only the pointer coming in.)
for (const event of ['pointermove', 'pointerover']) {
  scroller.addEventListener(event, (e) => {
    if (state.busy || !hasGroups) return;
    const at = { ...clientToSurface(e.clientX, e.clientY), w: 0, h: 0 };
    point(smallest(groups().filter((g) => overlap(at, rectOf(g)))));
  }, { passive: true });
}
scroller.addEventListener('pointerleave', () => point(null));

// ---------- gliding from one look to the next ----------
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const GLIDE = { duration: 200, easing: 'cubic-bezier(.2, 0, 0, 1)' };

function animate(el, from, to) {
  if (!calm.matches) el.animate([from, to], GLIDE);
}

/** Where the panel of a group is drawn right now, halfway through a glide or not. */
function panelOf({ body }) {
  const r = body.getBoundingClientRect();
  return { ...clientToSurface(r.left, r.top), w: r.width / state.zoom, h: r.height / state.zoom };
}

/** Let the panel glide to where the group is now. Only what is drawn glides: the box itself
 *  has its new size at once, for everything that measures it. */
function glide(record, from) {
  const to = rectOf(record);
  const [dx, dy] = [from.x - to.x, from.y - to.y];
  if (Math.abs(dx) > 1 || Math.abs(dy) > 1) animate(record.el, { translate: `${dx}px ${dy}px` }, { translate: 'none' });
  animate(record.body, { width: `${from.w}px`, height: `${from.h}px` }, { width: `${to.w}px`, height: `${to.h}px` });
}

const show = ({ el }) => el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: calm.matches ? 'auto' : 'smooth' });

// ---------- which group a box is in ----------
// A box is in the group where its middle was when it was put down. Of a box that is larger
// than the frame only as much counts as the frame could hold, from its top left corner.
function holds({ box: frame }, rect) {
  const x = rect.x + Math.min(rect.w, frame.w) / 2;
  const y = rect.y + Math.min(rect.h, frame.h) / 2;
  return x >= frame.x && x <= frame.x + frame.w && y >= frame.y && y <= frame.y + frame.h;
}
const areaOf = ({ box }) => box.w * box.h;
const smallest = (frames) => frames.reduce((best, g) => (best && areaOf(best) <= areaOf(g) ? best : g), null);
/** The group that takes a box at this place: the smallest open one around it, or none. */
const takes = (frames, rect) => smallest(frames.filter((g) => !g.box.collapsed && holds(g, rect)));

/** The boxes among these that were moved themselves: not groups, and not carried along by
 *  the group they are in. */
const movers = (ids) => [...ids].map((id) => state.boxes.get(id))
  .filter((r) => r && !isGroup(r) && !ids.has(r.box.group) && !homeOf(r)?.box.collapsed);

function setHome(record, home) {
  if (home) record.box.group = home.box.id;
  else delete record.box.group;
}

// A group takes its boxes along.
arrange.companions.push((ids) => {
  for (const { box } of state.boxes.values()) if (ids.has(box.group)) ids.add(box.id);
});

arrange.settled.push(({ kind, ids }) => {
  if (!groups().length) return;
  const frames = groups().filter((g) => !ids.has(g.box.id));
  const said = new Set();
  if (kind === 'resize') {
    for (const id of ids) if (isGroup(state.boxes.get(id))) takeStock(state.boxes.get(id));
  } else {
    for (const record of movers(ids)) {
      const was = homeOf(record) || null;
      const home = kind === 'add' ? homeOfNew(record, frames) : takes(frames, rectOf(record));
      if (home === was) continue;
      setHome(record, home);
      said.add(home ? `Now in ${nameOf(home.box)}` : `Out of ${nameOf(was.box)}`);
    }
  }
  // Not on every press of an arrow key: a frame that follows would never let go of its box.
  // And a note that was just started is only as tall as it will be once its editor is open.
  if (kind === 'add') queueMicrotask(() => grow(movers(ids)));
  else if (kind !== 'nudge') grow(movers(ids));
  drawSoon();
  // Said after "Moved left" and the like, which would replace it.
  if (said.size) setTimeout(() => announce([...said].join('. ')));
});

// Something that was just put on the page is in the group where it starts, even if most of it
// sticks out. A note that was started with a click fits its width to the frame.
function homeOfNew(record, frames) {
  const { box } = record;
  const start = { x: box.x + 12, y: box.y + 14, w: 0, h: 0 };
  if (box.type !== 'text' || box.text) return takes(frames, rectOf(record)) || takes(frames, start);
  const home = takes(frames, start);
  if (home) {
    box.w = Math.min(box.w, Math.max(200, home.box.x + home.box.w - PAD - box.x));
    place(record);
  }
  return home;
}

/** After a frame was made or resized: boxes in it join, boxes left outside are free again. */
function takeStock(group) {
  if (group.box.collapsed) return;
  for (const record of state.boxes.values()) {
    const home = homeOf(record);
    if (isGroup(record) || home?.box.collapsed) continue;
    const inside = holds(group, rectOf(record));
    if (home === group) { if (!inside) setHome(record, null); }
    else if (inside && (!home || areaOf(group) < areaOf(home))) setHome(record, group);
  }
}

// While boxes are dragged, the groups that would take them light up.
arrange.moving.push((ids) => {
  const frames = groups().filter((g) => !ids.has(g.box.id));
  if (!frames.length) return;
  const lit = new Set(movers(ids).map((r) => takes(frames, rectOf(r))));
  for (const g of frames) g.el.classList.toggle('takes', lit.has(g));
});

// ---------- growing ----------
function resize(group, size) {
  const from = panelOf(group);
  Object.assign(group.box, size);
  place(group);
  glide(group, from);
}

/** Make frames large enough for these boxes in them. Returns whether one had to grow. A frame
 *  never shrinks by itself, and never changes while something is being dragged. */
function grow(records) {
  if (state.busy) return false;
  let grown = false;
  for (const group of new Set(records.map(homeOf))) {
    if (!group || group.box.collapsed) continue;
    const { box } = group;
    const inside = records.filter((r) => homeOf(r) === group);
    const around = boundsOf(inside.map((r) => r.box.id));
    const w = Math.min(GROUP_MAX, Math.max(box.w, around.x + around.w + PAD - box.x));
    const h = Math.min(GROUP_MAX, Math.max(box.h, around.y + around.h + PAD - box.y));
    if (w === box.w && h === box.h) continue;
    for (const r of inside) if (isBlank(r)) lent.set(r.box.id, { was: { w: box.w, h: box.h }, now: { w, h } });
    resize(group, { w, h });
    grown = true;
  }
  return grown;
}

// The room a frame made for a note nobody has written in yet. If the note stays empty (a
// click too many), it goes away again, and the frame is what it was.
const lent = new Map(); // note id -> the frame's size then and now
on('unmount', (record) => {
  const room = lent.get(record.box.id);
  const home = homeOf(record);
  lent.delete(record.box.id);
  if (room && home && home.box.w === room.now.w && home.box.h === room.now.h) resize(home, room.was);
});

// Boxes that were put on the page without a drag (a copy, a paste), and the one being typed in.
let touched = false; // whether the person changed this page since it was opened
const fresh = new Set();
on('mount', (record) => { if (!isGroup(record)) fresh.add(record); });
on('change', ({ label }) => {
  if (label === 'Undo') { // the page is as it was, frames included
    fresh.clear();
    // Once everything is drawn: notes of a group that this unfolds are hidden until then.
    queueMicrotask(() => { for (const { el } of state.boxes.values()) heights.set(el, el.offsetHeight); });
    return;
  }
  touched = true;
  const records = [...fresh, state.boxes.get(state.editing)].filter((r) => r && state.boxes.has(r.box.id));
  fresh.clear();
  for (const r of records) if (!isBlank(r)) lent.delete(r.box.id);
  if (records.some(homeOf) && grow(records)) fitSurface();
});
for (const event of ['page', 'external']) on(event, () => { touched = false; fresh.clear(); });

// Some notes get taller a moment later: an image arrives, or what was typed is shown as
// Markdown. Their frame follows, but never just because a page or an editor was opened, or
// because undo brought a note back: how tall it is when it is first seen is its height.
const heights = new WeakMap(); // element -> its height when it was last not being edited
const watcher = new ResizeObserver((entries) => {
  if (state.busy) return;
  const taller = [];
  for (const { target } of entries) {
    const record = state.boxes.get(target.dataset.id);
    if (!record || record.el.hidden) continue;
    const before = heights.get(target);
    if (record.box.id === state.editing) {
      if (before === undefined) heights.set(target, 0); // a new note: what it becomes counts
      continue;
    }
    if (target.offsetHeight > before) taller.push(record);
    heights.set(target, target.offsetHeight);
  }
  if (!touched || !grow(taller)) return;
  markDirty();
  fitSurface();
  emit('adjust');
});
on('mount', (record) => { if (!isGroup(record)) watcher.observe(record.el); });
on('unmount', (record) => watcher.unobserve(record.el));

// ---------- making groups ----------
const makeGroup = (rect) => mountBox({ id: newId(), type: 'group', ...rect, title: UNNAMED, text: '' });

/** Put a frame around boxes, with room for the header. Where the canvas ends too soon for
 *  that, at the top or on the left, the boxes move over a little. */
function wrap(group, records) {
  const around = boundsOf(records.map((r) => r.box.id));
  const dx = Math.max(0, PAD - around.x);
  const dy = Math.max(0, HEAD + TOP_GAP - around.y);
  if (dx || dy) for (const r of records) { r.box.x += dx; r.box.y += dy; place(r); }
  Object.assign(group.box, {
    x: around.x + dx - PAD,
    y: around.y + dy - HEAD,
    w: Math.max(GROUP_MIN_W, around.w + 2 * PAD),
    h: around.h + HEAD + PAD,
  });
  place(group);
}

/** Make a group of these boxes. Other groups stay as they are: one is never in another. */
export function groupBoxes(ids) {
  commitEditing();
  const records = [...ids].map((id) => state.boxes.get(id)).filter((r) => r && !isGroup(r) && !r.el.hidden);
  if (!records.length) return;
  const group = makeGroup({ x: 0, y: TOP_GAP, ...NEW });
  wrap(group, records);
  for (const r of records) setHome(r, group);
  takeStock(group);
  changed('Group');
  rename(group.box);
  announce(`Group made of ${notes(membersOf(group.box.id).length)}. Type its title.`);
}

/** Where a frame of this size can go without covering anything: in view if there is room, and
 *  in line with the boxes that are there. */
function roomFor({ w, h }) {
  const view = {
    x: scroller.scrollLeft / state.zoom, y: scroller.scrollTop / state.zoom,
    w: scroller.clientWidth / state.zoom, h: scroller.clientHeight / state.zoom,
  };
  const taken = [...state.boxes.values()].filter((r) => !r.el.hidden).map(rectOf);
  const inTheWay = (x, y) => taken.filter((r) => overlap(r, { x, y, w, h }, GAP));
  const step = 24; // the distance between the canvas's dots
  const up = (n) => Math.ceil(n / step) * step;
  const inLine = taken.filter((r) => r.x >= view.x && r.x + w <= view.x + view.w - PAD).map((r) => r.x);
  const left = inLine.length ? Math.min(...inLine) : up(view.x + PAD);
  const top = up(Math.max(TOP_GAP, view.y + PAD));
  for (let y = top; y + h <= view.y + view.h - PAD; y += step) {
    for (let x = left; x + w <= view.x + view.w - PAD; x += step) if (!inTheWay(x, y).length) return { x, y, w, h };
  }
  // No room in view: under everything that is in the way.
  let y = top;
  for (let met = inTheWay(left, y); met.length; met = inTheWay(left, y)) y = up(Math.max(...met.map((r) => r.y + r.h)) + GAP);
  return { x: left, y, w, h };
}

function addGroup() {
  if (!state.current) return;
  commitEditing();
  // With several boxes selected, the new group is for them.
  const picked = [...state.selected].filter((id) => state.boxes.has(id) && !isGroup(state.boxes.get(id)));
  if (picked.length > 1) { groupBoxes(picked); return; }
  const w = Math.max(GROUP_MIN_W, Math.min(NEW.w, Math.floor(scroller.clientWidth / state.zoom) - 2 * PAD));
  const group = makeGroup(roomFor({ ...NEW, w }));
  changed('Add group');
  rename(group.box);
  show(group);
  announce('Group added. Type its title.');
}
$('add-group').hidden = false;
$('add-group').addEventListener('click', addGroup);

selectionParts.push((ids) => [
  { label: 'Group these', disabled: ids.every((id) => state.boxes.get(id)?.box.type === 'group'), action: () => groupBoxes(ids) },
]);
menuParts.push((box) => (box.type === 'group' ? [] : [{ label: 'Put in a new group', action: () => groupBoxes([box.id]) }]));

// Cmd+G (or Ctrl+G) groups the selected boxes, or else the one that has the focus.
document.addEventListener('keydown', (e) => {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
  // On a keyboard set to another alphabet the key is known by its place.
  const letter = /^[a-z]$/i.test(e.key) ? e.key.toLowerCase() : e.code.replace('Key', '').toLowerCase();
  if (letter !== 'g') return;
  if (e.target.closest?.('input, textarea, [contenteditable], dialog')) return;
  const focused = document.activeElement?.closest?.('.box')?.dataset.id;
  const ids = state.selected.size ? [...state.selected] : focused ? [focused] : [];
  if (!ids.length) return;
  e.preventDefault();
  groupBoxes(ids);
});

// A group's copy goes beside it if that spot is free, else below it, else past all the boxes
// that are in the way on the right.
function duplicate(box) {
  const { x, y, w, h } = box;
  const others = [...state.boxes.values()].filter((r) => r.box.id !== box.id && r.box.group !== box.id && !r.el.hidden).map(rectOf);
  const free = ([dx, dy]) => !others.some((r) => overlap(r, { x: x + dx, y: y + dy, w, h }, GAP));
  const far = others.filter((r) => overlap(r, { x, y, w: Infinity, h }, GAP)).map((r) => r.x + r.w);
  const [dx, dy] = [[w + GAP, 0], [0, h + GAP]].find(free) || [Math.max(x + w, ...far) + GAP - x, 0];
  const [copy] = duplicateBoxes([box.id], { dx, dy });
  show(state.boxes.get(copy));
  announce(`Copy of ${nameOf(box)} added`);
}

// ---------- the title ----------
/** Type a new title in place. `click` is the click that asked for it: the cursor goes there. */
function rename(box, click = null) {
  const record = state.boxes.get(box.id);
  if (!record || record.naming) return;
  commitEditing();
  const before = box.title;
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'group-title group-name';
  input.value = nameOf(box);
  input.maxLength = 120;
  input.size = 14; // for browsers that cannot fit a field to its text
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.setAttribute('aria-label', 'Group title. Press Enter when done.');
  const naming = { input, typed: before };
  record.naming = naming;

  const finish = (keepFocus) => {
    if (record.naming !== naming) return;
    if (!input.isConnected) { record.naming = null; return; } // the group is gone, or the page was left
    const title = cleanTitle(input.value) || UNNAMED;
    box.title = title === (before || UNNAMED) ? before : title;
    closeTitle(record);
    if (keepFocus) record.title.focus({ preventScroll: true });
    if (box.title !== before) changed('Rename');
  };
  // What is typed is saved as it is typed; undo takes the whole change back in one step.
  input.addEventListener('input', () => { box.title = naming.typed = cleanTitle(input.value); markDirty(); });
  input.addEventListener('keydown', (e) => {
    if (e.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return;
    e.preventDefault();
    e.stopPropagation();
    finish(true);
  });
  // Switching to another app should not end it; clicking elsewhere should. (It waits for the
  // script that took the focus away: that may be taking the whole group off the page.)
  input.addEventListener('blur', () => { if (document.hasFocus()) queueMicrotask(() => finish(false)); });

  record.title.replaceWith(input);
  input.focus({ preventScroll: true });
  const caret = click?.detail && nameOf(box) !== UNNAMED ? document.caretPositionFromPoint?.(click.clientX, click.clientY) : null;
  if (caret?.offsetNode === input) input.setSelectionRange(caret.offset, caret.offset);
  else input.select();
  show({ el: input });
}

function closeTitle(record) {
  const { input } = record.naming;
  record.naming = null; // first: the field loses the focus as it goes
  record.title.textContent = nameOf(record.box);
  input.replaceWith(record.title);
}
// Undo, or another device, gave the group another title while one was being typed: that counts.
on('paint', (record) => { if (record.naming && record.box.title !== record.naming.typed) closeTitle(record); });

// ---------- adding a note ----------
/** Where the next note goes: under the shortest column, as wide as the notes in it. */
function nextSpot({ box }) {
  const inside = membersOf(box.id);
  if (!inside.length) return { x: box.x + PAD, y: box.y + HEAD, w: Math.min(NOTE_W, box.w - 2 * PAD) };
  const bottomOf = (records) => Math.max(...records.map((r) => r.box.y + r.el.offsetHeight));
  const spots = columnsOf(inside).map(({ boxes }) => {
    const last = boxes.at(-1);
    const note = boxes.findLast((r) => r.box.type === 'text');
    return { x: last.box.x, y: bottomOf(boxes) + GAP, w: note ? note.box.w : Math.min(NOTE_W, last.box.w) };
  });
  // Not on top of a wide box that reaches into this column from the side.
  const free = spots.filter((s) => !inside.some((r) => overlap(rectOf(r), { ...s, h: 40 })));
  if (!free.length) return { ...spots[0], y: bottomOf(inside) + GAP };
  return free.reduce((a, b) => (b.y < a.y ? b : a));
}

function addNote(box) {
  commitEditing();
  setCollapsed(box, false);
  const note = mountBox({ id: newId(), type: 'text', ...nextSpot(state.boxes.get(box.id)), text: '', group: box.id });
  startEdit(note.box);
  grow([note]);
  show(note);
}

// ---------- collapsing ----------
/** Fold a group to its header, or open it. Its boxes are hidden, and stay where they are. */
function setCollapsed(box, on) {
  const record = state.boxes.get(box.id);
  if (Boolean(box.collapsed) === on) return;
  commitEditing();
  const from = panelOf(record);
  if (on) box.collapsed = true;
  else delete box.collapsed;
  draw();
  glide(record, from);
  const inside = membersOf(box.id);
  if (!on) for (const r of inside) animate(r.el, { opacity: 0 }, { opacity: 1 });
  changed(on ? 'Collapse' : 'Expand');
  announce(`${nameOf(box)} ${on ? 'collapsed' : 'expanded'}, ${notes(inside.length)}`);
}

// ---------- fitting and tidying ----------
function fit(box) {
  const record = state.boxes.get(box.id);
  const from = panelOf(record);
  wrap(record, membersOf(box.id));
  glide(record, from);
  changed('Fit');
  announce(`${nameOf(box)} now fits its notes`);
}

/** The columns these boxes are in, from left to right: a box is in a column if its middle is
 *  over it. The boxes in a column go from top to bottom. */
function columnsOf(records) {
  const columns = [];
  for (const r of [...records].sort((a, b) => a.box.x - b.box.x)) {
    const column = columns.find((c) => r.box.x + r.box.w / 2 <= c.x + c.w);
    if (column) { column.boxes.push(r); column.w = Math.max(column.w, r.box.w); }
    else columns.push({ x: r.box.x, w: r.box.w, boxes: [r] });
  }
  for (const c of columns) c.boxes.sort((a, b) => a.box.y - b.box.y);
  return columns;
}

/** These boxes in `n` columns: each one goes, in reading order, where there is most room. */
function flow(records, n) {
  const columns = Array.from({ length: n }, () => ({ w: 0, h: 0, boxes: [] }));
  for (const r of inReadingOrder(records)) {
    const shortest = columns.reduce((a, b) => (b.h < a.h ? b : a));
    shortest.boxes.push(r);
    shortest.w = Math.max(shortest.w, r.box.w);
    shortest.h += r.el.offsetHeight + GAP;
  }
  return columns;
}

/** Straight columns with even gaps. Boxes stay in the column they are in, unless the columns
 *  together are too wide for the frame: then they flow into as many as fit. */
function tidy(box) {
  const record = state.boxes.get(box.id);
  const inside = membersOf(box.id);
  const from = panelOf(record);
  const widthOf = (columns) => columns.reduce((sum, c) => sum + c.w + GAP, -GAP);
  let columns = columnsOf(inside);
  while (columns.length > 1 && widthOf(columns) > box.w - 2 * PAD) columns = flow(inside, columns.length - 1);

  let x = box.x + PAD;
  let bottom = 0;
  for (const column of columns) {
    let y = box.y + HEAD;
    for (const r of column.boxes) {
      animate(r.el, { translate: `${r.box.x - x}px ${r.box.y - y}px` }, { translate: 'none' });
      Object.assign(r.box, { x, y });
      place(r);
      y += r.el.offsetHeight + GAP;
    }
    bottom = Math.max(bottom, y - GAP);
    x += column.w + GAP;
  }
  box.w = Math.max(box.w, widthOf(columns) + 2 * PAD);
  box.h = bottom + PAD - box.y;
  place(record);
  glide(record, from);
  changed('Tidy up');
  announce(`${nameOf(box)} tidied up`);
}

// ---------- ungrouping ----------
/** Take the frame away and leave its boxes where they are. */
function ungroup(box) {
  const inside = membersOf(box.id);
  for (const r of inside) setHome(r, null);
  removeBox(box.id);
  changed('Ungroup');
  const n = inside.length;
  announce(n ? `Ungrouped. ${notes(n)} ${n === 1 ? 'stays' : 'stay'} on the page.` : 'Group removed.');
}

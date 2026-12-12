// Selecting several boxes at once. With Shift, Cmd or Ctrl held, a drag draws a rectangle and a
// click adds a box or takes it out. What is selected is moved, copied and deleted together,
// with the keyboard or from a small bar next to it.
import { STEP, TOP_GAP, announce, emit, letterOf, newId, on, scroller, state, surface } from './core.js';
import { clientToSurface, endedDrag, fitNow, freeSpot } from './canvas.js';
import { arrange, beginMove, boundsOf, edgeScroller, nudge, rectOf, settle } from './arrange.js';
import { changed, deleteBoxes, duplicateBoxes, kinds, mountBox, removeBox, selectionParts } from './boxes.js';
import { activeEditor, commitEditing, startEdit } from './editor.js';
import { parsePage, serializeBoxes } from './format.js';
import { pastePoint } from './files.js';
import { createMenu } from './menu.js';
import { usingFinger } from './touch/input.js';

const modified = (e) => e.shiftKey || e.metaKey || e.ctrlKey;
const boxOf = (id) => state.boxes.get(id)?.box;
const isGroup = (id) => boxOf(id)?.type === 'group';
const inGroupOf = (id, ids) => ids.has(boxOf(id)?.group);

// ---------- what is selected ----------
// A selected group stands for the boxes in it: those are not in state.selected beside it.

/** These boxes and the ones in any group among them, in the order of the page file. */
function withMembers(ids) {
  const set = new Set(ids);
  return [...state.boxes.keys()].filter((id) => set.has(id) || inGroupOf(id, set));
}

/** These boxes without the ones that come with a group among them anyway, and without the ones
 *  that a collapsed group hides: nobody should delete what they cannot see. */
function topmost(ids) {
  const set = new Set(ids);
  return [...set].filter((id) => state.boxes.get(id)?.el.hidden === false && !inGroupOf(id, set));
}

const isSelected = (id) => state.selected.has(id) || inGroupOf(id, state.selected);

// Escape in a note leaves it selected, but only for the keys that follow: arrows, Delete, Cmd+D.
// To the pointer it is like any other box: one can select words in it, and a click on empty
// canvas starts the next note.
let forKeys = false;

/** Select exactly these boxes. */
export function setSelection(ids, onlyForKeys = false) {
  const next = topmost(ids);
  const same = next.length === state.selected.size && next.every((id) => state.selected.has(id));
  if (same && onlyForKeys === forKeys) return;
  forKeys = onlyForKeys;
  state.selected.clear();
  for (const id of next) state.selected.add(id);
  emit('select', state.selected);
}

export const clearSelection = () => setSelection([]);

/** Add a box to the selection, or take it out. */
export function toggleSelected(id) {
  const next = new Set(state.selected);
  const { group } = boxOf(id);
  if (next.has(group)) {
    // Out of a selected group: the others in it stay selected, each by itself.
    for (const other of withMembers([group])) next.add(other);
    next.delete(group);
    next.delete(id);
  } else if (!next.delete(id)) next.add(id);
  setSelection(next);
}

/** "Text box", "3 boxes", "1 group and 2 boxes": these boxes in words. */
function describe(ids) {
  const list = [...ids];
  if (list.length === 1) {
    const { label } = kinds[boxOf(list[0]).type];
    return label[0].toUpperCase() + label.slice(1);
  }
  const groups = list.filter(isGroup).length;
  const boxes = list.length - groups;
  return [groups && `${groups} ${groups > 1 ? 'groups' : 'group'}`, boxes && `${boxes} ${boxes > 1 ? 'boxes' : 'box'}`]
    .filter(Boolean).join(' and ');
}
const saySelection = () => announce(state.selected.size ? `${describe(state.selected)} selected` : 'Nothing selected');

// A box that is gone is not selected. However many go at once, the others hear of it once.
let telling = false;
on('unmount', ({ box }) => {
  if (!state.selected.delete(box.id) || telling) return;
  telling = true;
  queueMicrotask(() => { telling = false; emit('select', state.selected); });
});
on('page', clearSelection);
// A box that was dropped into a selected group is selected with it from now on.
on('change', () => setSelection([...state.selected], forKeys));
// (Under a finger no key follows, and the next tap on the canvas has a job of its own.)
on('edited', ({ box, byKey }) => { if (byKey && !usingFinger() && state.boxes.has(box.id)) setSelection([box.id], true); });
on('copied', (ids) => setSelection(ids));
// Opening an editor, whichever way, ends the selection: from there on the keys type text.
surface.addEventListener('focusin', (e) => { if (e.target.closest('.editor')) clearSelection(); });

// For screen readers the state is on the handle, the button that moves the box and selects it.
function mark({ el, box }) {
  const is = state.selected.has(box.id);
  el.classList.toggle('selected', is);
  el.classList.toggle('for-keys', is && forKeys);
  el.classList.toggle('with-group', !forKeys && state.selected.has(box.group));
  el.querySelector('.box-handle')?.setAttribute('aria-pressed', String(is));
}
on('paint', mark);
on('select', () => { for (const record of state.boxes.values()) mark(record); });

// Whichever selected box is moved, the others come along.
arrange.companions.push((ids) => {
  if (!state.selected.size) return;
  const all = withMembers(state.selected);
  if (all.some((id) => ids.has(id))) for (const id of all) ids.add(id);
});

// ---------- the keyboard, and whose it is ----------
const FIELDS = 'textarea, select, input:not([type="checkbox"]), [contenteditable]:not([contenteditable="false"]), .editor';
/** Whether the person is typing in a field or the editor, or a dialog is open. */
export const isTyping = (target) => Boolean(target.closest?.(FIELDS) || document.querySelector('dialog[open]'));
const isTaken = (target) => isTyping(target) || Boolean(document.querySelector('.menu-pop:popover-open'));

// Keys go where the focus is, and a press that selects does not move it there by itself.
function focusCanvas() {
  document.getSelection().removeAllRanges();
  scroller.focus({ preventScroll: true });
}
// The ring around the canvas is for people who got there with Tab. After a click the browser
// would draw it as soon as Shift goes down.
window.addEventListener('pointerdown', () => scroller.classList.add('by-pointer'), true);
window.addEventListener('keydown', (e) => { if (e.key === 'Tab') scroller.classList.remove('by-pointer'); }, true);

// ---------- bringing things into view ----------
const viewNow = () => ({
  x: scroller.scrollLeft / state.zoom,
  y: scroller.scrollTop / state.zoom,
  w: scroller.clientWidth / state.zoom,
  h: scroller.clientHeight / state.zoom,
});
const touches = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
const encloses = (a, b) => a.x <= b.x && a.y <= b.y && a.x + a.w >= b.x + b.w && a.y + a.h >= b.y + b.h;

/** Whether any of this rectangle (canvas units) is in view. */
export const inView = (rect) => touches(rect, viewNow());

/** Scroll just far enough to show this rectangle (canvas units). */
export function reveal(rect) {
  const view = viewNow();
  const pad = 40 / state.zoom;
  const along = (from, size, start, length) => {
    const end = start + length;
    // Too large to show: some of it in view is enough.
    if (length + 2 * pad > size) return start + pad > from + size || end - pad < from ? start - pad : from;
    if (start - pad < from) return start - pad;
    return end + pad > from + size ? end + pad - size : from;
  };
  const left = Math.max(0, along(view.x, view.w, rect.x, rect.w) * state.zoom);
  const top = Math.max(0, along(view.y, view.h, rect.y, rect.h) * state.zoom);
  fitNow(left, top);
  scroller.scrollTo(left, top);
}

// ---------- Shift, Cmd and Ctrl ----------
// While one of them is down, embedded files let the pointer through to their box. Every event
// says which keys are down, so a key let go in another window is noticed at the next move.
const setPicking = (is) => surface.classList.toggle('picking', is);
for (const type of ['keydown', 'keyup', 'pointermove', 'pointerdown']) {
  window.addEventListener(type, (e) => setPicking(modified(e)), { capture: true, passive: true });
}
// The pointer goes into an embedded file without a move that shows here. (That no key is down
// is not for this event to say: the browser also sends it by itself when what is under a still
// pointer changes, and then does not know of keys that a program presses.)
window.addEventListener('pointerover', (e) => { if (modified(e)) setPicking(true); }, { capture: true, passive: true });
// An embedded file that has the keyboard passes this on (EMBED_HELPER in server.js).
window.addEventListener('message', ({ data, source }) => {
  if (data?.canvasNotes !== 1 || typeof data.held !== 'boolean') return;
  if ([...state.boxes.values()].some((r) => r.frame?.contentWindow === source)) setPicking(data.held);
});
window.addEventListener('blur', () => {
  setPicking(false);
  // A click into an embedded file shows here only as a change of focus.
  setTimeout(() => { if (document.activeElement?.matches('#surface iframe:hover')) clearSelection(); });
});

// ---------- presses on the canvas ----------
const DRAG = 4; // pixels; less than that is a click
// The last press: { event, at, id, part, held, down, moved, mine }.
let press = null;

const boxAt = (el) => {
  const id = el.closest?.('.surface > .box')?.dataset.id;
  return state.boxes.has(id) ? id : null;
};

// What is there: the canvas, or one of these parts of a box. The frame of a group lets the
// pointer through to the canvas, so on a group it is the header.
function partOf(el, id) {
  if (!id) return 'canvas';
  if (el.closest('.box-resize')) return 'grip';
  if (el.closest('.box-handle')) return 'handle';
  if (el.closest('input:not([type="checkbox"]), select, textarea, video, audio')) return 'field';
  if (el.closest('a, button, input, summary')) return 'control';
  return isGroup(id) ? 'handle' : 'body';
}
const isOurs = (el) => surface.contains(el) && !el.closest('.editor, [popover]');
// A selected box can be dragged by its body, links and buttons included. (A finger scrolls.)
const isGrab = ({ event, held, part, id }) => !held && !forKeys && event.pointerType !== 'touch'
  && (part === 'body' || part === 'control') && isSelected(id);

/** The boxes that Cmd+D, Cmd+C and Cmd+X are for: the selected ones. Without any, the one that
 *  has the focus: it was just dragged by its handle, or its menu was open. */
function meant(target) {
  const id = boxAt(target);
  const own = id && !isSelected(id) && (!state.selected.size || partOf(target, id) === 'handle');
  return own ? [id] : [...state.selected];
}

scroller.addEventListener('pointerdown', (e) => {
  press = null;
  if (e.button !== 0 || !e.isPrimary || !isOurs(e.target)) return;
  const id = boxAt(e.target);
  press = { event: e, at: clientToSurface(e.clientX, e.clientY), id, part: partOf(e.target, id), held: modified(e), down: true };
}, true);

// A press that selects or moves boxes selects no text and drags no link away. Text that was
// selected before is let go, as with any other press.
scroller.addEventListener('mousedown', (e) => {
  if (!press?.down || !(press.held || isGrab(press))) return;
  e.preventDefault();
  document.getSelection().removeAllRanges();
}, true);

// On a Mac, Ctrl+press is a right-click too: it would open a menu. Here it selects. A real
// right-click still opens what it always did.
scroller.addEventListener('contextmenu', (e) => {
  if (!press?.down || !press.held) return;
  e.preventDefault();
  e.stopPropagation();
}, true);

window.addEventListener('pointermove', (e) => {
  if (!press?.down || press.moved || e.pointerId !== press.event.pointerId) return;
  if (!e.buttons) { press.down = false; return; } // let go where this window could not see it
  if (Math.hypot(e.clientX - press.event.clientX, e.clientY - press.event.clientY) < DRAG) return;
  press.moved = true;
  if (press.held && (press.part === 'canvas' || press.part === 'body') && e.pointerType !== 'touch') drawRectangle(press, e);
  else if (isGrab(press)) moveByBody(press, e);
}, true);

// Ctrl+press on a Mac sends no click, so the moment to add or take out a box is this one.
window.addEventListener('pointerup', (e) => {
  if (!press?.down || e.pointerId !== press.event.pointerId) return;
  press.down = false;
  const { id, held, moved } = press;
  if (!held || moved || !id) return;
  commitEditing(); // which removes a box that was left empty
  if (state.boxes.has(id)) toggleSelected(id);
  saySelection();
  focusCanvas();
}, true);
window.addEventListener('pointercancel', () => { if (press) press.down = false; }, true);

scroller.addEventListener('click', (e) => {
  if (!isOurs(e.target)) return;
  if (!e.detail || e.pointerType === '') {
    // No pointer made this click, but a key or a screen reader. There was no press before it.
    // Space or Enter on a handle does what a click with Shift does.
    const id = boxAt(e.target);
    if (partOf(e.target, id) === 'handle') { toggleSelected(id); saySelection(); }
    return;
  }
  // A press that selected or moved boxes follows no link, ticks no task and opens no editor.
  // Neither does one that began in an editor, or in a box and ended outside it: that was
  // selecting text.
  const wentOut = press?.id && e.target === surface;
  if (!press || press.held || press.mine || wentOut) { e.preventDefault(); e.stopPropagation(); return; }
  const { id, part, moved } = press;
  if (moved) return;
  if (part === 'canvas') {
    if (!state.selected.size || forKeys) return; // boxes.js starts a text box there
    e.stopPropagation();
    if (endedDrag()) return;
    clearSelection();
    saySelection();
  } else if (part === 'handle') {
    setSelection([id]);
    saySelection();
  } else if (part !== 'control' || !isSelected(id)) {
    clearSelection(); // and the click goes on to do its job: edit, play, open a menu
  }
}, true);

// ---------- dragging ----------
function moveByBody(from, now) {
  const { el } = state.boxes.get(from.id);
  from.mine = true;
  focusCanvas();
  beginMove(from.id, el, from.event, (ids) => announce(`${describe(topmost(ids))} moved`));
  // The move that made this a drag counts too, however quick the flick.
  el.dispatchEvent(new PointerEvent('pointermove', now));
}

// The rectangle is tied to the canvas, not to the screen, so it grows when the canvas scrolls.
// A box counts as soon as the rectangle touches it. An open group has to be inside it
// completely, so that boxes can be selected in a group without the group itself.
function drawRectangle({ event, at }, now) {
  commitEditing();
  focusCanvas();
  const el = document.createElement('div');
  el.className = 'select-rect';
  surface.append(el);
  const boxes = [...state.boxes.values()].filter((r) => r.el.offsetWidth)
    .map((r) => ({ id: r.box.id, el: r.el, rect: rectOf(r), counts: r.box.type === 'group' && !r.box.collapsed ? encloses : touches }));
  const edges = edgeScroller();
  let last = now;
  let touched = new Set();

  const draw = () => {
    const to = clientToSurface(last.clientX, last.clientY);
    const [left, right] = [at.x, Math.max(0, to.x)].sort((a, b) => a - b);
    const [top, bottom] = [at.y, Math.max(0, to.y)].sort((a, b) => a - b);
    const rect = { x: left, y: top, w: right - left, h: bottom - top };
    Object.assign(el.style, { left: `${left}px`, top: `${top}px`, width: `${rect.w}px`, height: `${rect.h}px` });
    touched = new Set(topmost(boxes.filter((b) => b.counts(rect, b.rect)).map((b) => b.id)));
    for (const b of boxes) b.el.classList.toggle('touched', touched.has(b.id));
  };
  const move = (e) => { last = e; draw(); edges.update(e); };
  const end = () => {
    edges.stop();
    surface.removeEventListener('pointermove', move);
    surface.removeEventListener('lostpointercapture', end);
    scroller.removeEventListener('scroll', draw);
    document.removeEventListener('keydown', cancel, true);
    el.remove();
    for (const b of boxes) b.el.classList.remove('touched');
    state.busy = false;
    surface.classList.remove('busy');
    if (!touched.size) return;
    setSelection([...state.selected, ...touched]);
    saySelection();
  };
  const cancel = (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    touched.clear();
    surface.releasePointerCapture(event.pointerId);
  };

  state.busy = true;
  surface.classList.add('busy');
  surface.setPointerCapture(event.pointerId);
  surface.addEventListener('pointermove', move);
  surface.addEventListener('lostpointercapture', end);
  scroller.addEventListener('scroll', draw, { passive: true });
  document.addEventListener('keydown', cancel, true);
  move(now);
}

// ---------- doing things with the selection ----------
export function selectAll() {
  commitEditing();
  setSelection(state.boxes.keys());
  saySelection();
  focusCanvas();
}

function removeSelection(verb, label) {
  const ids = withMembers(state.selected);
  const inside = ids.length - state.selected.size;
  const said = `${describe(state.selected)} ${verb}${inside ? `, with the ${inside > 1 ? `${inside} boxes` : 'box'} inside` : ''}.`;
  clearSelection();
  deleteBoxes(ids, said, label);
  focusCanvas();
}
export const deleteSelection = () => { if (state.selected.size) removeSelection('deleted', 'Delete'); };

export function duplicateSelection() {
  if (!state.selected.size) return;
  const said = describe(state.selected);
  duplicateBoxes(withMembers(state.selected)); // and the copies are selected (see "copied")
  announce(`${said} duplicated`);
  focusCanvas();
}

const ARROWS = {
  ArrowLeft: [-1, 0, 'left'], ArrowRight: [1, 0, 'right'], ArrowUp: [0, -1, 'up'], ArrowDown: [0, 1, 'down'],
};
function nudgeSelection([dx, dy, way], step) {
  const [first] = state.selected;
  reveal(boundsOf(nudge(first, dx * step, dy * step)));
  announce(`Moved ${way}`);
}

// This comes before a box's own keys: Delete on the handle of one selected box deletes them all.
document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.isComposing || !state.current || state.busy || isTaken(e.target)) return;
  const mod = e.metaKey || e.ctrlKey;
  const letter = mod && !e.altKey && !e.shiftKey ? letterOf(e) : '';
  const take = (action) => { e.preventDefault(); e.stopPropagation(); action(); };
  // Also right after a click on a page in the list. The other keys are for the list there.
  if (letter === 'a') { take(selectAll); return; }
  if (e.target.closest?.('.sidebar')) return;
  if (letter === 'd') {
    const ids = meant(e.target);
    if (ids.length) take(() => { setSelection(ids); duplicateSelection(); });
    return;
  }
  if (!state.selected.size || mod || e.altKey) return;

  const id = boxAt(e.target);
  const part = partOf(e.target, id);
  // The handle of a box that is not selected keeps its keys, for moving just that box.
  if (part === 'handle' && !isSelected(id)) return;
  if (e.key in ARROWS && part !== 'grip') take(() => nudgeSelection(ARROWS[e.key], e.shiftKey ? 1 : STEP));
  else if (e.key === 'Delete' || e.key === 'Backspace') take(deleteSelection);
  else if (e.key === 'Escape') { clearSelection(); saySelection(); }
  else if (e.key === 'Enter' && (part === 'handle' || !e.target.closest?.('a, button, summary, .md'))) {
    const [first] = state.selected;
    if (state.selected.size === 1 && boxOf(first).type === 'text') take(() => startEdit(boxOf(first)));
  }
}, true);

// ---------- copy, cut and paste ----------
// Boxes are copied as the text a page file has for them: readable Markdown for other programs,
// and the same boxes again on any page of this one.
const copied = (e) => (isTaken(e.target) || !document.getSelection().isCollapsed ? [] : meant(e.target));
for (const type of ['copy', 'cut']) {
  document.addEventListener(type, (e) => {
    const ids = copied(e);
    if (!ids.length) return;
    e.preventDefault();
    e.clipboardData.setData('text/plain', serializeBoxes(withMembers(ids).map(boxOf)));
    if (type === 'copy') { announce(`${describe(ids)} copied`); return; }
    setSelection(ids);
    removeSelection('cut', 'Cut');
  });
  // Safari only sends copy and cut when the page says that there is something to copy.
  document.addEventListener(`before${type}`, (e) => { if (copied(e).length) e.preventDefault(); });
}

// The line that copied boxes start with, as this app writes it. Text that only looks a little
// like it is ordinary Markdown.
const FIRST_LINE = /^\s*<!-- box id=\S+ x=\d+ y=\d+ w=\d+(?: [a-zA-Z][\w-]*=(?:"[^"\n]*"|\S+))* -->[ \t]*(?:\n|$)/;

/** The boxes in copied text, or none if it is not the text of boxes. */
export function boxesIn(text) {
  const lines = text.replace(/\r\n?/g, '\n');
  return FIRST_LINE.test(lines) ? parsePage(lines).filter((b) => b.type !== 'text' || b.text) : [];
}

/** Put copied boxes on the page as they were to each other, their top left corner at `point`. */
function pasteBoxes(boxes, point) {
  const ids = new Map(boxes.map((b) => [b.id, newId()]));
  let dx = Math.max(0, point.x) - Math.min(...boxes.map((b) => b.x));
  let dy = Math.max(TOP_GAP, point.y) - Math.min(...boxes.map((b) => b.y));
  // Pasted twice in the same spot, the second ones sit a little lower and to the right.
  const [first] = boxes;
  const free = freeSpot({ x: first.x + dx, y: first.y + dy });
  dx = free.x - first.x;
  dy = free.y - first.y;
  for (const b of boxes) {
    const copy = { ...b, id: ids.get(b.id), x: b.x + dx, y: b.y + dy };
    if (b.group) copy.group = ids.get(b.group);
    mountBox(copy);
  }
  // Boxes that brought no group along join the one they land in, if that was there before: a
  // group that came with them did not hold them.
  settle('add', new Set(ids.values()));
  changed('Paste');
  setSelection(ids.values());
  announce(`${describe(state.selected)} pasted`);
}

document.addEventListener('paste', (e) => {
  if (e.defaultPrevented || !state.current || !e.clipboardData) return;
  // A click on the spot where the boxes should go has opened an editor there. While that is
  // empty, the boxes take its place; in a note with something in it, a paste is text.
  const editor = activeEditor();
  const blank = editor?.dom.contains(e.target) && !editor.box.text.trim() ? editor.box : null;
  if (!blank && isTaken(e.target)) return;
  const boxes = boxesIn(e.clipboardData.getData('text/plain'));
  if (!boxes.length) return;
  e.preventDefault();
  e.stopPropagation();
  const point = blank ? { x: blank.x, y: blank.y } : pastePoint();
  if (blank) removeBox(blank.id);
  pasteBoxes(boxes, point);
  focusCanvas();
}, true);

// ---------- the bar ----------
const bar = document.createElement('div');
bar.className = 'selection-bar';
bar.setAttribute('role', 'group');
bar.setAttribute('aria-label', 'Selected boxes');
bar.hidden = true;
scroller.before(bar);
// The focus stays on the canvas, and the keys with it.
bar.addEventListener('mousedown', (e) => { if (!e.target.closest('[popover]')) e.preventDefault(); });

// What other modules offer for the selected boxes. One or two plain things are buttons in the
// bar, if there is room; everything else is in its menu, exactly as it came.
const PLAIN = new Set(['label', 'action', 'disabled', 'danger']);
let roomy = true;
function offers() {
  const items = selectionParts.flatMap((part) => part([...state.selected]) || []);
  const plain = items.filter((item) => item.action && Object.keys(item).every((key) => PLAIN.has(key)));
  const buttons = roomy && plain.length < 3 ? plain : [];
  return { buttons, rest: items.filter((item) => !buttons.includes(item)) };
}
const more = createMenu({ label: 'More for the selected boxes', items: () => offers().rest });
const isMenuOpen = () => more.popover.matches(':popover-open');

function barButton({ label, action, disabled, danger }, keys) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.disabled = Boolean(disabled);
  if (danger) button.className = 'danger';
  if (keys) button.title = `${label} (${keys})`;
  button.addEventListener('click', action);
  return button;
}

function barNodes() {
  const count = document.createElement('span');
  count.className = 'selection-count';
  count.textContent = `${state.selected.size} selected`;
  const { buttons, rest } = offers();
  return [
    count,
    ...buttons.map((item) => barButton(item)),
    barButton({ label: 'Duplicate', action: duplicateSelection }, 'Cmd+D'),
    barButton({ label: 'Delete', action: deleteSelection, danger: true }, 'Backspace'),
    ...(rest.some((item) => item.action || item.choices) ? more.nodes : []),
  ];
}
// All of it side by side and in view. Under a finger the bar wraps, and a narrow one has no
// count (see mobile.css): so the last thing in it must be next to the first, whatever that is.
function fits() {
  const shown = [...bar.children].filter((el) => el.offsetHeight && !el.popover);
  const [first, last] = [shown[0], shown.at(-1)];
  return bar.scrollWidth <= bar.clientWidth && last.offsetTop < first.offsetTop + first.offsetHeight;
}

function fillBar() {
  const hadFocus = bar.contains(document.activeElement);
  bar.hidden = state.selected.size < 2;
  roomy = true;
  bar.replaceChildren(...(bar.hidden ? [] : barNodes()));
  if (!bar.hidden) {
    if (!fits()) { roomy = false; bar.replaceChildren(...barNodes()); }
    placeBar();
  }
  if (hadFocus) focusCanvas();
}

const GAP = 10; // between the bar and the selection
const EDGE = 8; // between the bar and the edge of the canvas
const within = (n, lo, hi) => Math.max(lo, Math.min(n, hi));
const overlap = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x))
  * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

// Where the bar goes, in pixels from the top left of the view: above what can be seen of the
// selection, below it, to its right or its left, wherever there is room. Without any, on the
// spot that covers the least of it.
function barSpot(size, view, rects) {
  const seen = rects.filter((r) => touches(r, view));
  const all = seen.length ? seen : rects;
  const left = within(Math.min(...all.map((r) => r.x)), 0, view.w);
  const top = within(Math.min(...all.map((r) => r.y)), 0, view.h);
  const right = within(Math.max(...all.map((r) => r.x + r.w)), 0, view.w);
  const bottom = within(Math.max(...all.map((r) => r.y + r.h)), 0, view.h);
  const maxX = Math.max(EDGE, view.w - EDGE - size.w);
  const maxY = Math.max(EDGE, view.h - EDGE - size.h);
  const x = within((left + right - size.w) / 2, EDGE, maxX);
  const y = within(top, EDGE, maxY);
  const covered = (spot) => seen.reduce((sum, r) => sum + overlap({ ...spot, ...size }, r), 0);
  const spots = [{ x, y: top - GAP - size.h }, { x, y: bottom + GAP }, { x: right + GAP, y }, { x: left - GAP - size.w, y }];
  const good = spots.find((s) => s.x >= EDGE && s.x <= maxX && s.y >= EDGE && s.y <= maxY && !covered(s));
  if (good) return good;
  let best = null;
  for (let sy = EDGE; sy <= maxY; sy += 16) {
    for (let sx = EDGE; sx <= maxX; sx += 24) {
      const cost = covered({ x: sx, y: sy }) * 1000 + Math.hypot(sx - x, sy - y);
      if (!best || cost < best.cost) best = { x: sx, y: sy, cost };
    }
  }
  return best;
}

const OWN_BAR = 28; // the bar that shows above each box, in canvas units
function placeBar() {
  if (bar.hidden || state.busy) return;
  const z = state.zoom;
  const rects = [...state.selected].map((id) => rectOf(state.boxes.get(id))).map((r) => ({
    x: r.x * z - scroller.scrollLeft,
    y: (r.y - OWN_BAR) * z - scroller.scrollTop,
    w: r.w * z,
    h: (r.h + OWN_BAR) * z,
  }));
  const view = { x: 0, y: 0, w: scroller.clientWidth, h: scroller.clientHeight };
  const spot = barSpot({ w: bar.offsetWidth, h: bar.offsetHeight }, view, rects);
  bar.style.left = `${Math.round(scroller.offsetLeft + spot.x)}px`;
  bar.style.top = `${Math.round(scroller.offsetTop + spot.y)}px`;
}
let placing = 0;
const placeSoon = () => { placing ||= requestAnimationFrame(() => { placing = 0; placeBar(); }); };

on('select', fillBar);
// What is on offer can depend on the boxes: "Group" or "Ungroup", say.
const refresh = () => { if (!bar.hidden) { if (isMenuOpen()) placeSoon(); else fillBar(); } };
for (const name of ['change', 'external']) on(name, refresh);
for (const name of ['paint', 'zoom', 'settings']) on(name, placeSoon);
scroller.addEventListener('scroll', placeSoon, { passive: true });
new ResizeObserver(refresh).observe(scroller);
// Out of the way during a drag, and back in its place after it, also if it was called off.
new MutationObserver(() => {
  bar.classList.toggle('away', surface.classList.contains('busy'));
  placeSoon();
}).observe(surface, { attributes: true, attributeFilter: ['class'] });

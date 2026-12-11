// Boxes under a finger. A tap picks a box and shows its bar; a second tap edits it. An
// embedded file takes no touches until it is tapped, so that a finger on its way over the
// canvas is not caught in it.
import { $, announce, on, scroller, state, surface, toast } from '../core.js';
import { beginMove, rectOf } from '../arrange.js';
import { kinds } from '../boxes.js';
import { commitEditing, startEdit } from '../editor.js';
import { iconButton, memory, onWayOut, textButton, usingFinger } from './input.js';
import { writeAt, writeInView } from './typing.js';

const main = document.querySelector('.main');

// ---------- the box that is picked ----------
let picked = null;  // the record of the box whose bar is shown
let live = null;    // the record of the embedded file that takes touches itself
let stopWatching = () => {};

function pick(record) {
  if (record === picked) return;
  letGo();
  picked = record;
  record.el.classList.add('touch-active');
  placeBar();
  const { type } = record.box;
  announce(`${kinds[type].label} picked.${type === 'text' ? ' Tap it again to edit.' : ''}`);
}

/** Nothing is picked or in use any more. Says whether something was. */
export function letGo() {
  const was = picked || live;
  picked?.el.classList.remove('touch-active');
  live?.el.classList.remove('embed-live');
  if (live) stopWatching();
  picked = null;
  live = null;
  return Boolean(was);
}

// ---------- where its bar goes ----------
// Above the box if there is room in view, else below it, else over it at the top of the view:
// a box can be much larger than the screen. One that is out of view takes its bar along. The
// bar stays as large as a finger needs it at any canvas zoom (css/mobile.css), so its size on
// the canvas depends on the zoom.
function placeBar() {
  const bar = picked?.bar;
  if (!bar?.classList.contains('box-bar') || state.busy) return;
  const z = state.zoom;
  const gap = 8 / z;
  const size = { w: bar.offsetWidth / z, h: bar.offsetHeight / z };
  const box = rectOf(picked);
  const view = { x: scroller.scrollLeft / z, y: scroller.scrollTop / z, w: scroller.clientWidth / z, h: scroller.clientHeight / z };
  const above = box.y - size.h - gap;
  const below = box.y + box.h + gap;
  const fits = (y) => y >= view.y && y + size.h <= view.y + view.h;
  const shown = box.x < view.x + view.w && box.x + box.w > view.x && box.y < view.y + view.h && box.y + box.h > view.y;
  const top = shown ? [above, below].find(fits) ?? view.y + gap : above;
  const left = shown ? Math.max(view.x + gap, Math.min(box.x, view.x + view.w - size.w - gap)) : box.x;
  bar.style.setProperty('--bar-x', `${left - box.x}px`);
  bar.style.setProperty('--bar-y', `${top - box.y}px`);
}

// While the canvas scrolls the bar goes with its box; when it stops, the bar finds its place.
let settling = 0;
scroller.addEventListener('scroll', () => {
  clearTimeout(settling);
  if (picked) settling = setTimeout(placeBar, 120);
}, { passive: true });
new ResizeObserver(placeBar).observe(scroller);
for (const event of ['zoom', 'paint', 'change', 'external']) on(event, placeBar);
on('unmount', (record) => { if (record === picked || record === live) letGo(); });
on('page', letGo);
// Lines and grips that keep their size on screen are sized by this.
on('zoom', (z) => surface.style.setProperty('--zoom', z));

// The bar of a text box has a button for what its second tap does.
on('mount', (record) => {
  if (record.box.type !== 'text' || !record.menu) return;
  const edit = textButton('touch-edit', 'Edit');
  edit.addEventListener('click', () => startEdit(record.box));
  record.menu.anchor.before(edit);
});

// ---------- embedded files ----------
const leave = textButton('embed-exit', 'Done');
leave.setAttribute('aria-label', 'Done with the embedded file');
leave.addEventListener('click', letGo);

function use(record) {
  pick(record);
  live = record;
  record.el.classList.add('embed-live');
  stopWatching = onWayOut(letGo);
  announce('The embedded file takes your touches now. Choose Done to go back to the page.');
}

// ---------- taps ----------
// Things in a box that do their own job with the first tap.
const DOES_ITS_JOB = 'a, button:not(.group-title), input, select, textarea, summary, label, video, audio, [contenteditable], .menu-pop';
const NEAR = 22;       // px around the small box of a task that still tick it, at full size
const FAR = 0.5;       // on a canvas zoomed out further, nobody can aim at a link in a note
const DOUBLE = 400;    // ms between the two taps that start a text box
const SAME_SPOT = 40;  // px

/** The box to tick that is nearest to a tap, if one is near at all. */
function taskNear(record, { clientX, clientY }) {
  const reach = NEAR * Math.min(1, state.zoom);
  const away = (input) => {
    const r = input.getBoundingClientRect();
    return Math.hypot(clientX - (r.left + r.width / 2), clientY - (r.top + r.height / 2));
  };
  const near = [...record.el.querySelectorAll('.task-item input')].filter((input) => away(input) <= reach);
  return near.sort((a, b) => away(a) - away(b))[0];
}

/** A tap on a box. Says whether it was dealt with here. */
function onBoxTap(record, e) {
  const { box } = record;
  if (box.id === state.editing) return false;
  const far = state.zoom < FAR;
  const again = record === picked;
  const own = e.target.closest(DOES_ITS_JOB);
  if (own && !(far && own.closest('.md'))) return false;
  if (again && e.target.closest('.group-title')) return false; // groups.js lets you rename it
  const task = !far && taskNear(record, e);
  if (task) task.click();
  else if (record.frame && (again || !far) && e.target.closest('.box-body')) use(record);
  else if (again && box.type === 'text') startEdit(box, e); // with the cursor at the finger
  else pick(record);
  return true;
}

// A tap on the empty canvas puts away whatever is open and never brings up the keyboard:
// on a phone the canvas is tapped by accident all the time. Two taps start a text box there.
let before = { time: -DOUBLE, x: 0, y: 0 };
let hinting = 0; // if a second tap follows there is nothing left to tell
function onCanvasTap(e) {
  const twice = e.timeStamp - before.time < DOUBLE && Math.hypot(e.clientX - before.x, e.clientY - before.y) < SAME_SPOT;
  before = { time: twice ? -DOUBLE : e.timeStamp, x: e.clientX, y: e.clientY };
  if (!twice && state.selected.size) return false; // select.js takes the selection away
  const was = letGo() || inUse;
  commitEditing();
  clearTimeout(hinting);
  if (twice) writeAt(e.clientX, e.clientY);
  else if (!was) hinting = setTimeout(hint, DOUBLE);
  return true;
}

let inUse = false; // the tap that is under way closes an editor, or ends a selection
scroller.addEventListener('pointerdown', (e) => {
  inUse = Boolean(state.editing || state.selected.size);
  moveSelection(e);
}, true);
scroller.addEventListener('click', (e) => {
  // Without a press behind it, a click comes from the keyboard or from a script.
  if (!usingFinger() || !e.detail || !state.current) return;
  const record = state.boxes.get(e.target.closest('.box')?.dataset.id);
  if (record ? onBoxTap(record, e) : onCanvasTap(e)) { e.preventDefault(); e.stopPropagation(); }
}, true);

// ---------- several boxes ----------
// With several boxes selected, a finger on any of them moves them all, as a mouse does. They
// have a bar of their own (select.js).
on('select', (ids) => {
  surface.classList.toggle('many-selected', ids.size > 1);
  if (ids.size > 1) letGo();
});

function moveSelection(e) {
  if (e.pointerType !== 'touch' || !e.isPrimary || state.selected.size < 2) return;
  const el = e.target.closest('.box:is(.selected, .with-group)');
  if (el && !e.target.closest('.box-bar, .group-bar, .box-resize, .box-side')) beginMove(el.dataset.id, el, e);
}

// ---------- starting a text box ----------
const add = iconButton('add-here', 'Add a text box', 'M12 5v14M5 12h14');
add.addEventListener('click', () => { letGo(); writeInView(); });
main.append(add, leave);

// The button among the tools does the same under a finger: a text box that fits the screen.
$('add-text').addEventListener('click', (e) => {
  if (!usingFinger() || !state.current) return;
  e.stopImmediatePropagation();
  letGo();
  writeInView();
}, true);

/** Said once on this device: how to write here. */
function hint() {
  if (memory.get('told-double-tap') || state.editing) return;
  memory.set('told-double-tap', '1');
  toast('Double-tap an empty spot to write there, or tap +.');
}

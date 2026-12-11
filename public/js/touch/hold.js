// A long press stands in for what a mouse has more buttons and keys for. On a box, and on a
// page in the list, it opens the menu. On the empty canvas, a drag after it selects boxes.
// Menus opened with a finger are placed here, next to it and all on screen.
import { scroller, state, surface, toast } from '../core.js';
import { menuParts } from '../boxes.js';
import { usingFinger } from './input.js';

const HOLD = 480;  // ms
const SLOP = 10;   // px a resting finger may wander

const list = document.querySelector('.sidebar nav');
const openMenu = () => document.querySelector('.menu-pop:popover-open');

// ---------- pressing ----------
let press = null; // { target, x, y, id, timer, empty, done }

/** Whether a long press here is ours. Links and pictures in a note keep the phone's own menu
 *  (open in a new tab, save), and text that is being edited its own way of selecting. */
const isOurs = (target) => Boolean(target.closest('.box') || list.contains(target))
  && !target.closest('.box-handle, .box-resize, .box-side, .menu-pop, input, textarea, .box.editing, .md a, .md img');
const isEmpty = (target) => Boolean(state.current) && (target === surface || target === scroller);

function drop() {
  clearTimeout(press?.timer);
  if (!press?.done) press = null;
}

window.addEventListener('pointerdown', (e) => {
  if (!e.isTrusted) return; // one of those below
  const second = press && !press.done;
  drop();
  press = null;
  const empty = isEmpty(e.target);
  if (e.pointerType !== 'touch' || second || !(empty || isOurs(e.target))) return;
  press = { target: e.target, x: e.clientX, y: e.clientY, id: e.pointerId, empty, done: false };
  press.timer = setTimeout(held, HOLD);
}, true);
// Touch events, because while a box is dragged its pointer events go to nobody else.
window.addEventListener('touchmove', ({ touches: [finger] }) => {
  if (press && !press.done && Math.hypot(finger.clientX - press.x, finger.clientY - press.y) > SLOP) drop();
}, { capture: true, passive: true });
window.addEventListener('touchcancel', drop, true);
window.addEventListener('pointercancel', drop, true);
window.addEventListener('scroll', drop, { capture: true, passive: true });

function rightClick(target, { x, y }) {
  return !target.dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true, cancelable: true, view: window, button: 2, clientX: x, clientY: y,
  }));
}

/** Whoever answers a right-click here answers the long press. On a box that may be nobody,
 *  because with a mouse the menu belongs to its bar. */
function ask({ target, x, y }) {
  if (rightClick(target, { x, y })) return;
  const record = state.boxes.get(target.closest('.box')?.dataset.id);
  if (record?.bar) rightClick(record.bar, { x, y });
  else record?.menu?.openAt(x, y);
}

function held() {
  if (!press || press.done || state.busy) return;
  clearTimeout(press.timer);
  if (press.empty) {
    showRing(press);
  } else {
    ask(press);
    if (!openMenu()) { press = null; return; }
  }
  press.done = true;
  navigator.vibrate?.(8);
}

// To the browser, lifting the finger is a tap beside the menu, which closes it: open it
// again. And the click that may follow is not one.
window.addEventListener('pointerup', () => {
  const lifted = press;
  drop();
  if (!lifted?.done) return;
  ring.remove();
  if (!lifted.empty) setTimeout(() => { if (!openMenu()) ask(lifted); });
  setTimeout(() => { if (press === lifted) press = null; }, 400);
}, true);
window.addEventListener('touchend', (e) => {
  if (!press?.done) drop();
  else if (e.cancelable) e.preventDefault();
}, { capture: true, passive: false });
window.addEventListener('click', (e) => {
  if (!press?.done || !e.isTrusted) return;
  press = null;
  e.preventDefault();
  e.stopImmediatePropagation();
}, true);

// Android has a right-click of its own for a long press. It means the same here.
window.addEventListener('contextmenu', (e) => {
  if (!e.isTrusted || !usingFinger() || !press) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  held();
}, true);

// ---------- selecting boxes ----------
// With a mouse, a drag with Shift held draws a rectangle that selects boxes (select.js). A
// finger has no Shift: after a long press on the empty canvas its drag is passed on as that.
const ring = document.createElement('div'); // shows that the long press has begun to count
ring.className = 'hold-ring';
function showRing({ x, y }) {
  ring.style.left = `${x}px`;
  ring.style.top = `${y}px`;
  document.querySelector('.main').append(ring);
}

const withShift = (type, x, y) => surface.dispatchEvent(new PointerEvent(type, {
  bubbles: true, cancelable: true, view: window, pointerId: press.id, pointerType: 'mouse', isPrimary: true,
  button: type === 'pointerdown' ? 0 : -1, buttons: 1, shiftKey: true, clientX: x, clientY: y,
}));

scroller.addEventListener('touchmove', (e) => {
  if (!press?.done || !press.empty) return;
  if (e.cancelable) e.preventDefault(); // or the browser would scroll
  if (press.drawing) return;            // from here on select.js has the finger
  press.drawing = true;
  ring.remove();
  withShift('pointerdown', press.x, press.y);
  withShift('pointermove', e.touches[0].clientX, e.touches[0].clientY);
}, { passive: false });
window.addEventListener('pointercancel', () => ring.remove(), true);

// ---------- where menus go ----------
// app.css puts a menu at its button and menu.js at the pointer. A finger needs more: a menu
// that stays on a small screen, beside the finger instead of under it. And on a canvas that
// is scaled with a transform (see zoom.js) "at the pointer" would be somewhere else.
const EDGE = 8;
/** What the clock, the camera and the line at the bottom of an iPhone cover (css/mobile.css). */
const covered = () => getComputedStyle(document.documentElement).getPropertyValue('--safe').trim().split(/\s+/).map((px) => parseFloat(px) || 0);
let spot = null;   // where the menu was asked for, if not with its button
let placed = null; // the menu that was placed here

window.addEventListener('pointerdown', () => { spot = null; }, true);
window.addEventListener('contextmenu', (e) => { spot = { x: e.clientX, y: e.clientY }; }, true);

function place(pop, at) {
  const button = pop.previousElementSibling?.getBoundingClientRect();
  const from = at || (button && { x: button.left, y: button.bottom, above: button.top });
  if (!from || !pop.matches(':popover-open')) return;
  placed = pop;
  pop.classList.add('js-pos');
  // As large as the rest of the app, whatever the canvas zoom around it.
  pop.style.zoom = String(1 / (pop.parentElement.currentCSSZoom ?? 1));
  const { offsetWidth: w, offsetHeight: h } = pop;
  const [safeTop, safeRight = 0, safeBottom = 0, safeLeft = 0] = covered();
  const right = document.documentElement.clientWidth - safeRight - EDGE;
  const bottom = (window.visualViewport?.height ?? window.innerHeight) - safeBottom - EDGE;
  const below = from.y + 4;
  const top = below + h <= bottom ? below : (from.above ?? from.y) - 4 - h;
  pop.style.left = `${Math.max(safeLeft + EDGE, Math.min(from.x, right - w))}px`;
  pop.style.top = `${Math.max(safeTop + EDGE, Math.min(top, bottom - h))}px`;
}

document.addEventListener('beforetoggle', (e) => {
  const pop = e.target;
  if (!pop.matches?.('.menu-pop')) return;
  if (e.newState !== 'open') {
    if (pop !== placed) return;
    // The next one to open it may be a mouse.
    pop.classList.remove('js-pos');
    pop.style.left = pop.style.top = '';
    placed = null;
  } else if (usingFinger() || surface.style.scale) {
    const at = spot;
    // Its size is known once it is open; this still comes before it is drawn.
    requestAnimationFrame(() => place(pop, at));
  }
}, true);

// ---------- copying ----------
// Holding a finger on a note opens this menu instead of selecting text, so it can copy.
async function copyText(box) {
  try {
    await navigator.clipboard.writeText(box.text);
    toast('Copied.');
  } catch { toast('Could not copy the text.'); }
}
menuParts.push((box) => (usingFinger() && box.type === 'text' ? [{ label: 'Copy text', action: () => copyText(box) }] : []));

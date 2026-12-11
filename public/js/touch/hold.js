// A long press stands in for a right-click: on a box, and on a page in the list, it opens the
// menu. Menus opened with a finger are placed here, next to it and all on screen.
import { scroller, state, surface, toast } from '../core.js';
import { menuParts } from '../boxes.js';
import { usingFinger } from './input.js';

const HOLD = 480;  // ms
const SLOP = 10;   // px a resting finger may wander

const list = document.querySelector('.sidebar nav');
const openMenu = () => document.querySelector('.menu-pop:popover-open');

// ---------- pressing ----------
let press = null; // { target, x, y, id, timer, done }

/** Whether a long press here is ours. Links and pictures in a note keep the phone's own menu
 *  (open in a new tab, save), and text that is being edited its own way of selecting. */
const isOurs = (target) => Boolean(target.closest('.box') || list.contains(target))
  && !target.closest('.box-handle, .box-resize, .menu-pop, input, textarea, .box.editing, .md a, .md img');

function drop() {
  clearTimeout(press?.timer);
  if (!press?.done) press = null;
}

window.addEventListener('pointerdown', (e) => {
  const second = press && !press.done;
  drop();
  press = null;
  if (e.pointerType !== 'touch' || second || !isOurs(e.target)) return;
  press = { target: e.target, x: e.clientX, y: e.clientY, id: e.pointerId, done: false };
  press.timer = setTimeout(held, HOLD);
}, true);
window.addEventListener('pointermove', (e) => {
  if (press && e.pointerId === press.id && Math.hypot(e.clientX - press.x, e.clientY - press.y) > SLOP) drop();
}, { capture: true, passive: true });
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
  ask(press);
  if (!openMenu()) { press = null; return; }
  press.done = true;
  navigator.vibrate?.(8);
}

// To the browser, lifting the finger is a tap beside the menu, which closes it: open it
// again. And the click that may follow is not one.
window.addEventListener('pointerup', () => {
  const lifted = press;
  drop();
  if (!lifted?.done) return;
  setTimeout(() => { if (!openMenu()) ask(lifted); });
  setTimeout(() => { if (press === lifted) press = null; }, 400);
}, true);
window.addEventListener('touchend', (e) => { if (press?.done && e.cancelable) e.preventDefault(); }, { capture: true, passive: false });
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

// ---------- where menus go ----------
// app.css puts a menu at its button and menu.js at the pointer. A finger needs more: a menu
// that stays on a small screen, beside the finger instead of under it. And on a canvas that
// is scaled with a transform (see zoom.js) "at the pointer" would be somewhere else.
const EDGE = 8;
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
  const vw = document.documentElement.clientWidth;
  const vh = window.visualViewport?.height ?? window.innerHeight;
  const below = from.y + 4;
  const top = below + h <= vh - EDGE ? below : (from.above ?? from.y) - 4 - h;
  pop.style.left = `${Math.max(EDGE, Math.min(from.x, vw - w - EDGE))}px`;
  pop.style.top = `${Math.max(EDGE, Math.min(top, vh - h - EDGE))}px`;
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

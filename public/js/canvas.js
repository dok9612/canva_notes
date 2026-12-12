// The canvas: where things are on it, how large it is, and panning it with the mouse.
// Boxes are placed in canvas units. On screen a canvas unit is `state.zoom` pixels (the
// surface carries CSS zoom), so pointer positions are divided by it.
import { scroller, state, surface } from './core.js';

const MAX_SURFACE = 8_000_000;

/** A point on screen, in canvas units. */
export function clientToSurface(clientX, clientY) {
  const rect = surface.getBoundingClientRect();
  return { x: (clientX - rect.left) / state.zoom, y: (clientY - rect.top) / state.zoom };
}

/** What is in view, in canvas units. */
export const viewNow = () => ({
  x: scroller.scrollLeft / state.zoom,
  y: scroller.scrollTop / state.zoom,
  w: scroller.clientWidth / state.zoom,
  h: scroller.clientHeight / state.zoom,
});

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

/** This spot, or the first one down and to the right of it where no box starts yet. */
export function freeSpot({ x, y }) {
  const taken = () => [...state.boxes.values()].some(({ box }) => Math.abs(box.x - x) < 8 && Math.abs(box.y - y) < 8);
  while (taken()) { x += 32; y += 32; }
  return { x, y };
}

/** Put a box's element where its data says. */
export function place({ box, el }) {
  el.style.left = `${box.x}px`;
  el.style.top = `${box.y}px`;
  el.style.width = `${box.w}px`;
  // A text box is as tall as its text, or at least as tall as it was made.
  if (box.type === 'text') el.style.minHeight = box.h ? `${box.h}px` : '';
  else el.style.height = `${box.h}px`;
}

// ---------- size ----------
// The surface is always larger than what is in view, so there is always more
// room to scroll into: it grows as you scroll or move things outward.
export function fitNow(scrollLeft = scroller.scrollLeft, scrollTop = scroller.scrollTop) {
  let right = 0;
  let bottom = 0;
  for (const { box, el } of state.boxes.values()) {
    right = Math.max(right, box.x + box.w);
    bottom = Math.max(bottom, box.y + el.offsetHeight);
  }
  // What is in view and where it is, in canvas units.
  const vw = scroller.clientWidth / state.zoom;
  const vh = scroller.clientHeight / state.zoom;
  const width = Math.min(MAX_SURFACE, Math.max(right + vw, scrollLeft / state.zoom + vw * 3));
  const height = Math.min(MAX_SURFACE, Math.max(bottom + vh, scrollTop / state.zoom + vh * 3));
  surface.style.width = `${Math.round(width)}px`;
  surface.style.height = `${Math.round(height)}px`;
}
let fitQueued = false;
export function fitSurface() {
  if (fitQueued) return;
  fitQueued = true;
  requestAnimationFrame(() => {
    fitQueued = false;
    fitNow();
  });
}
scroller.addEventListener('scroll', fitSurface, { passive: true });
new ResizeObserver(fitSurface).observe(scroller);

// ---------- panning ----------
// Dragging the empty canvas with a mouse pans it. With Shift, Cmd or Ctrl held the drag
// is select.js's: it draws a selection rectangle.
let pan = null;
let dragged = false;

/** The click that ends this drag is not a click on the canvas. */
export function swallowClick() { dragged = true; }
/** Whether the click being handled only ended a drag. */
export function endedDrag() {
  const was = dragged;
  dragged = false;
  return was;
}

surface.addEventListener('pointerdown', (e) => {
  dragged = false;
  if (e.target !== surface || e.button !== 0 || e.pointerType !== 'mouse') return;
  if (e.shiftKey || e.metaKey || e.ctrlKey) return;
  pan = { x: e.clientX, y: e.clientY, sl: scroller.scrollLeft, st: scroller.scrollTop, id: e.pointerId };
});
surface.addEventListener('pointermove', (e) => {
  if (!pan || e.pointerId !== pan.id) return;
  const dx = e.clientX - pan.x;
  const dy = e.clientY - pan.y;
  if (!dragged && Math.hypot(dx, dy) < 4) return;
  if (!dragged) {
    dragged = true;
    surface.setPointerCapture(e.pointerId);
    surface.classList.add('panning');
  }
  scroller.scrollTo(pan.sl - dx, pan.st - dy);
});
const endPan = () => { pan = null; surface.classList.remove('panning'); };
surface.addEventListener('pointerup', endPan);
surface.addEventListener('pointercancel', endPan);

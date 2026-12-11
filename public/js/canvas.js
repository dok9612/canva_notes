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

/** A spot near the top left of what is in view, in canvas units. */
export function viewCorner() {
  return { x: Math.round((scroller.scrollLeft + 80) / state.zoom), y: Math.round((scroller.scrollTop + 80) / state.zoom) };
}

/** That spot, or the first one down and to the right of it where no box starts yet. */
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

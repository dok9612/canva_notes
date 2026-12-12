// Zooming the canvas. Pinch, Cmd+scroll or Cmd+plus/minus/0 anywhere but over an embedded
// file zooms the canvas: everything on it grows or shrinks together, around the pointer.
// The sidebar and the bar above stay as they are. Each page keeps its own zoom, in this browser.
import { $, announce, clamp, emit, nextZoomStep, scroller, state, surface, wheelChange, zoomLevel } from './core.js';
import { clientToSurface, fitNow } from './canvas.js';
import { wheelZoom, zoomStep } from './embed.js';
import { CMD } from './sidebar/keys.js';

export const CANVAS_MIN = 0.25;
export const CANVAS_MAX = 3;
let canvasRaw = 1;

// Every browser on an iPhone, and Safari on a Mac. Under CSS zoom it keeps text at 9px or
// more and leaves embedded files as large as they were, so on a page zoomed out far the boxes
// would grow over each other. There the canvas is scaled with a transform instead: positions
// on screen are the same, and nothing on the page changes shape.
const scales = typeof GestureEvent !== 'undefined';
surface.classList.toggle('scaled', scales);

/** The CSS zoom the canvas carries: a length set on it comes out this many times larger. */
export const cssZoom = () => (scales ? 1 : state.zoom);

function drawZoom(z) {
  state.zoom = z;
  surface.style[scales ? 'scale' : 'zoom'] = z === 1 ? '' : String(z);
  // For the CSS of things that keep their size on screen: calc(1px / var(--zoom)).
  surface.style.setProperty('--zoom', z);
}

const zoomKey = (name) => `canvas-notes:zoom:${name}`;
const zoomOutBtn = $('zoom-out');
const zoomInBtn = $('zoom-in');
const zoomLevelBtn = $('zoom-level');
zoomOutBtn.title = `Zoom out (${CMD}+minus)`;
zoomInBtn.title = `Zoom in (${CMD}+plus)`;

function showCanvasZoom() {
  const pct = Math.round(state.zoom * 100);
  zoomLevelBtn.textContent = `${pct}%`;
  zoomLevelBtn.title = state.zoom === 1 ? `Zoom the canvas with a pinch or ${CMD}+plus and minus` : `Back to 100% (${CMD}+0)`;
  zoomLevelBtn.setAttribute('aria-label', `Canvas zoom ${pct}%. Reset to 100%`);
  zoomOutBtn.disabled = state.zoom <= CANVAS_MIN;
  zoomInBtn.disabled = state.zoom >= CANVAS_MAX;
}

export function savedCanvasZoom(name) {
  try { return clamp(Number(localStorage.getItem(zoomKey(name))) || 1, CANVAS_MIN, CANVAS_MAX); } catch { return 1; }
}

export function rememberCanvasZoom(name, z) {
  try {
    if (z === 1) localStorage.removeItem(zoomKey(name));
    else localStorage.setItem(zoomKey(name), String(z));
  } catch { /* private mode: zoom is just not remembered */ }
}

/** Set the zoom as a page opens (no scrolling). */
export function applyCanvasZoom(z) {
  canvasRaw = z;
  drawZoom(z);
  showCanvasZoom();
  emit('zoom', z);
}

/** Zoom around a point on screen (the pointer), or the middle of the view. */
export function setCanvasZoom(value, anchor = null) {
  if (!state.current) return;
  const z = zoomLevel(value, CANVAS_MIN, CANVAS_MAX);
  if (z !== state.zoom) {
    const view = scroller.getBoundingClientRect();
    const ax = anchor ? anchor.x : view.left + scroller.clientWidth / 2;
    const ay = anchor ? anchor.y : view.top + scroller.clientHeight / 2;
    const spot = clientToSurface(ax, ay);
    // Keep that spot where it was on screen.
    showCanvasAt(z, spot.x * z - (ax - view.left), spot.y * z - (ay - view.top));
  }
  canvasRaw = clamp(value, CANVAS_MIN, CANVAS_MAX);
}

/** Show the canvas at this zoom, scrolled to exactly here (in pixels on screen). */
export function showCanvasAt(z, x, y) {
  const was = state.zoom;
  const left = Math.max(0, x);
  const top = Math.max(0, y);
  canvasRaw = z;
  if (z !== was) drawZoom(z);
  fitNow(left, top);
  scroller.scrollTo(left, top);
  if (z === was) return;
  showCanvasZoom();
  rememberCanvasZoom(state.current, z);
  emit('zoom', z);
  announce(`Canvas zoom ${Math.round(z * 100)}%`);
}

export function canvasStep(dir, anchor = null) {
  if (dir === 0) return setCanvasZoom(1, anchor);
  const next = nextZoomStep(state.zoom, dir, CANVAS_MIN, CANVAS_MAX);
  if (next) setCanvasZoom(next, anchor);
}

zoomOutBtn.addEventListener('click', () => canvasStep(-1));
zoomInBtn.addEventListener('click', () => canvasStep(1));
zoomLevelBtn.addEventListener('click', () => canvasStep(0));

// A pinch or Cmd+scroll never zooms the whole app. Over an embedded file it zooms that
// file (Chrome runs embeds in their own process, so a pinch over one can arrive here
// rather than in the embed); anywhere else it zooms the canvas.
window.addEventListener('wheel', (e) => {
  if (!e.ctrlKey && !e.metaKey) return;
  e.preventDefault();
  const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
  const el = e.target.closest?.('.box-html');
  const record = el && state.boxes.get(el.dataset.id);
  if (record) { wheelZoom(record.box, dy); return; }
  const anchor = e.target.closest?.('.scroller') ? { x: e.clientX, y: e.clientY } : null;
  const change = wheelChange(dy);
  if (change.step) canvasStep(change.step, anchor);
  else setCanvasZoom(canvasRaw * change.factor, anchor);
}, { passive: false });

// Cmd+plus, minus and 0: the embed whose bar has focus, otherwise the canvas. (Inside an
// embed, the embed's own helper sends these keys up as messages.)
document.addEventListener('keydown', (e) => {
  if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
  const dir = { '=': 1, '+': 1, '-': -1, _: -1, 0: 0 }[e.key];
  if (dir === undefined) return;
  e.preventDefault();
  const el = document.activeElement?.closest?.('.box-html');
  const record = el && state.boxes.get(el.dataset.id);
  if (record) zoomStep(record.box, dir);
  else canvasStep(dir);
});

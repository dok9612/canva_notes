// Zooming the canvas. Pinch, Cmd+scroll or Cmd+plus/minus/0 anywhere but over an embedded
// file zooms the canvas: everything on it grows or shrinks together, around the pointer.
// The sidebar and the bar above stay as they are. Each page keeps its own zoom, in this browser.
import { $, announce, clamp, emit, nextZoomStep, scroller, state, surface, wheelChange, zoomLevel } from './core.js';
import { fitNow } from './canvas.js';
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
  endPinch(); // that was for the page before
  canvasRaw = z;
  drawZoom(z);
  showCanvasZoom();
  emit('zoom', z);
}

/** Where the canvas belongs at this zoom: { z, left, top }. The spot under `anchor`, a point on
 *  screen, or else the one in the middle of the view stays where it was, as shown `now`. */
function around(z, anchor, now = { z: state.zoom, left: scroller.scrollLeft, top: scroller.scrollTop }) {
  const view = scroller.getBoundingClientRect();
  const x = anchor ? anchor.x - view.left : scroller.clientWidth / 2;
  const y = anchor ? anchor.y - view.top : scroller.clientHeight / 2;
  return { z, left: Math.max(0, ((now.left + x) / now.z) * z - x), top: Math.max(0, ((now.top + y) / now.z) * z - y) };
}

/** Zoom around a point on screen (the pointer), or the middle of the view. */
export function setCanvasZoom(value, anchor = null) {
  if (!state.current) return;
  const z = zoomLevel(value, CANVAS_MIN, CANVAS_MAX);
  if (z !== state.zoom) show(around(z, anchor));
  canvasRaw = clamp(value, CANVAS_MIN, CANVAS_MAX);
}

/** Show the canvas at this zoom, scrolled to exactly here (in pixels on screen). */
export function showCanvasAt(z, x, y) {
  canvasRaw = z;
  show({ z, left: Math.max(0, x), top: Math.max(0, y) });
}

function show({ z, left, top }) {
  const was = state.zoom;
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

// ---------- drawing the canvas larger or smaller, without laying it out again ----------
/** Before the first time: make the canvas large enough to fill the view at the smallest zoom. */
export function startDrawing() {
  const reach = (from, size) => `${Math.ceil(from / state.zoom + (size * 1.2) / CANVAS_MIN)}px`;
  surface.style.minWidth = reach(scroller.scrollLeft, scroller.clientWidth);
  surface.style.minHeight = reach(scroller.scrollTop, scroller.clientHeight);
}
/** Draw it as it would look at this zoom, scrolled to here. showCanvasAt() sets that for real. */
export function drawCanvasAt({ z, left, top }) {
  surface.style.translate = `${(scroller.scrollLeft - left) / cssZoom()}px ${(scroller.scrollTop - top) / cssZoom()}px`;
  surface.style.transform = `scale(${z / state.zoom})`;
}
export function stopDrawing() {
  for (const key of ['translate', 'transform', 'minWidth', 'minHeight']) surface.style[key] = '';
  surface.classList.remove('pinching');
}

// ---------- a pinch on a trackpad ----------
// It is for the canvas from its first step to its last, also when an embedded file comes under
// the pointer: the canvas does not scroll past its corner, so what is on it can move there.
// Where there is a lot on the page, laying it all out takes longer than a frame. Then it is only
// drawn while the pinch goes on, as under two fingers (touch/pinch.js), and laid out at the end.
const REST = 200; // ms without another step: the pinch is over
const amountOf = (tag) => surface.getElementsByTagName(tag).length;
const isHeavy = () => amountOf('*') + 200 * amountOf('iframe') > 2000;
let pinch = null; // { page, isDrawn, at, timer }, with `at` how the canvas is drawn: { z, left, top }

function pinchCanvas({ step, factor }, anchor) {
  if (!state.current) return;
  if (!pinch) {
    pinch = { page: state.current, isDrawn: !scales && isHeavy(), at: undefined, timer: 0 };
    surface.classList.add('zooming');
    surface.classList.toggle('pinching', pinch.isDrawn);
    if (pinch.isDrawn) startDrawing();
  }
  clearTimeout(pinch.timer);
  pinch.timer = setTimeout(endPinch, REST);

  const from = pinch.at?.z || state.zoom;
  const value = step ? nextZoomStep(from, step, CANVAS_MIN, CANVAS_MAX) || from : canvasRaw * factor;
  canvasRaw = clamp(value, CANVAS_MIN, CANVAS_MAX);
  const z = zoomLevel(value, CANVAS_MIN, CANVAS_MAX);
  if (z === from) return;
  const at = around(z, anchor, pinch.at);
  if (!pinch.isDrawn) { show(at); return; }
  pinch.at = at;
  drawCanvasAt(at);
  zoomLevelBtn.textContent = `${Math.round(z * 100)}%`;
}

/** The pinch is over: what was only drawn is set for real, or remembered if its page has gone. */
function endPinch() {
  if (!pinch) return;
  const { page, isDrawn, at, timer } = pinch;
  pinch = null;
  clearTimeout(timer);
  surface.classList.remove('zooming');
  if (isDrawn) stopDrawing();
  if (!at) return;
  if (page === state.current) show(at); else rememberCanvasZoom(page, at.z);
}
// Whatever one does next is done on the canvas as it is shown.
for (const type of ['pointerdown', 'keydown', 'keyup']) {
  window.addEventListener(type, (e) => { if (type !== 'keydown' || !/^(Control|Meta)$/.test(e.key)) endPinch(); }, true);
}

zoomOutBtn.addEventListener('click', () => canvasStep(-1));
zoomInBtn.addEventListener('click', () => canvasStep(1));
zoomLevelBtn.addEventListener('click', () => canvasStep(0));

// A pinch or Cmd+scroll never zooms the whole app. Over an embedded file it zooms that
// file (Chrome runs embeds in their own process, so a pinch over one can arrive here
// rather than in the embed); anywhere else it zooms the canvas.
window.addEventListener('wheel', (e) => {
  if (!e.ctrlKey && !e.metaKey) { endPinch(); return; }
  e.preventDefault();
  const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
  const el = !pinch && e.target.closest?.('.box-html');
  const record = el && state.boxes.get(el.dataset.id);
  if (record) wheelZoom(record.box, dy);
  else pinchCanvas(wheelChange(dy), e.target.closest?.('.scroller') ? { x: e.clientX, y: e.clientY } : null);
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

// Two fingers zoom and move the canvas around the point between them. One finger is the
// browser's own scrolling. While the fingers are down the canvas is only drawn larger or
// smaller, which costs next to nothing; the zoom itself, which can mean laying out the whole
// page again, is set once, when they are lifted.
import { clamp, scroller, state, surface } from '../core.js';
import { boundsOf } from '../arrange.js';
import { CANVAS_MAX, CANVAS_MIN, cssZoom, setCanvasZoom, showCanvasAt } from '../zoom.js';

const SLACK = 4;          // px the fingers may wander before a tap becomes a pinch
const TAP = 300;          // ms, the longest two-finger tap
const DOUBLE = 450;       // ms, the longest wait between two of them

// 100% is a little sticky, so that a pinch can stop right there. The zoom follows the fingers
// without a jump on the way in and out of that spot.
const STICKY = 1.03;
const stick = (raw) => (raw > STICKY ? raw / STICKY : raw < 1 / STICKY ? raw * STICKY : 1);
const unstick = (z) => (z > 1 ? z * STICKY : z < 1 ? z / STICKY : 1);

const bubble = document.createElement('div');
bubble.className = 'zoom-bubble';
bubble.setAttribute('aria-hidden', 'true');
document.querySelector('.main').append(bubble);

/** The touches that began on the canvas: the point in the middle, and how far apart they are. */
function measure(touches) {
  const points = [...touches].filter((t) => scroller.contains(t.target));
  const x = points.reduce((sum, t) => sum + t.clientX, 0) / points.length;
  const y = points.reduce((sum, t) => sum + t.clientY, 0) / points.length;
  const spread = points.reduce((sum, t) => sum + Math.hypot(t.clientX - x, t.clientY - y), 0) / points.length;
  return { fingers: points.length, x, y, spread };
}

let pinch = null; // { view, from, now, at, moved, began, frame }

/** Go on from the canvas as it is shown now, with the fingers where they are now. */
function hold(touches) {
  pinch.from = { ...measure(touches), ...pinch.at };
  pinch.now = null;
}

/** Where the canvas belongs for these fingers: its zoom, and how far it is scrolled. */
function follow({ x, y, spread }) {
  const { view, from } = pinch;
  const factor = from.spread && spread ? spread / from.spread : 1;
  const z = clamp(stick(unstick(from.z) * factor), CANVAS_MIN, CANVAS_MAX);
  const spot = (at, scrolled, edge) => (scrolled + at - edge) / from.z;
  return {
    z,
    left: Math.max(0, spot(from.x, from.left, view.left) * z - (x - view.left)),
    top: Math.max(0, spot(from.y, from.top, view.top) * z - (y - view.top)),
  };
}

function draw() {
  pinch.frame = 0;
  if (!pinch.now) return;
  pinch.at = follow(pinch.now);
  const { z, left, top } = pinch.at;
  surface.style.translate = `${(scroller.scrollLeft - left) / cssZoom()}px ${(scroller.scrollTop - top) / cssZoom()}px`;
  surface.style.transform = `scale(${z / state.zoom})`;
  bubble.textContent = `${Math.round(z * 100)}%`;
}

let down = 0;     // when the first finger came down
let scrolled = 0; // when the canvas last scrolled
scroller.addEventListener('scroll', () => { scrolled = performance.now(); }, { passive: true });

function begin(e) {
  pinch = {
    view: scroller.getBoundingClientRect(),
    at: { z: state.zoom, left: scroller.scrollLeft, top: scroller.scrollTop },
    moved: false, began: e.timeStamp, frame: 0,
  };
  // Make the canvas large enough to fill the view at the smallest zoom.
  const reach = (from, size) => `${Math.ceil(from / state.zoom + (size * 1.2) / CANVAS_MIN)}px`;
  surface.style.minWidth = reach(scroller.scrollLeft, scroller.clientWidth);
  surface.style.minHeight = reach(scroller.scrollTop, scroller.clientHeight);
  // If the first finger was scrolling, or the canvas was still gliding, the browser would go
  // on with that, however long the finger has rested since.
  if (!e.cancelable || scrolled > down - 200) scroller.style.overflow = 'hidden';
}

/** Set for real what was only drawn. Says whether it was no more than a tap. */
function finish(e) {
  const { at: { z, left, top }, moved, began } = pinch;
  pinch = null;
  for (const key of ['translate', 'transform', 'minWidth', 'minHeight']) surface.style[key] = '';
  scroller.style.overflow = '';
  surface.classList.remove('pinching');
  bubble.classList.remove('show');
  // Tenths of a percent: too little to see, and a number that reads well in storage.
  showCanvasAt(Math.round(z * 1000) / 1000, left, top);
  return !moved && e.timeStamp - began < TAP;
}

// A double tap with two fingers goes back to 100%.
let tapped = null;
function onTap(e, at) {
  if (tapped && e.timeStamp - tapped.time < DOUBLE && Math.hypot(at.x - tapped.x, at.y - tapped.y) < 60) {
    tapped = null;
    setCanvasZoom(1, at);
  } else {
    tapped = { ...at, time: e.timeStamp };
  }
}

const stop = (e) => { if (e.cancelable) e.preventDefault(); };

scroller.addEventListener('touchstart', (e) => {
  if (e.touches.length === e.changedTouches.length) down = performance.now();
  if (!state.current || state.busy || measure(e.touches).fingers < 2) return;
  stop(e);
  if (!pinch) begin(e);
  hold(e.touches);
}, { passive: false });

scroller.addEventListener('touchmove', (e) => {
  if (!pinch) return;
  stop(e);
  const now = measure(e.touches);
  if (!now.fingers) return;
  if (!pinch.moved) {
    const { from } = pinch;
    if (Math.abs(now.spread - from.spread) < SLACK && Math.hypot(now.x - from.x, now.y - from.y) < SLACK) return;
    pinch.moved = true;
    surface.classList.add('pinching');
    bubble.classList.add('show');
    hold(e.touches); // from here, so that nothing jumps
  }
  pinch.now = now;
  if (!pinch.frame) pinch.frame = requestAnimationFrame(draw);
}, { passive: false });

function onLift(e) {
  if (!pinch) return;
  stop(e);
  cancelAnimationFrame(pinch.frame);
  draw();
  const { x, y } = pinch.from;
  if (measure(e.touches).fingers) hold(e.touches); // the finger that stays goes on moving the canvas
  else if (finish(e)) onTap(e, { x, y });
}
scroller.addEventListener('touchend', onLift, { passive: false });
scroller.addEventListener('touchcancel', onLift);

// Safari reports a pinch as a gesture as well, and would zoom the whole page with it. With a
// trackpad (on an iPad, or on a Mac) that is the only report there is: zoom the canvas.
let gesture = 1;
document.addEventListener('gesturestart', (e) => { e.preventDefault(); gesture = state.zoom; }, { passive: false });
document.addEventListener('gesturechange', (e) => {
  e.preventDefault();
  if (!pinch && scroller.contains(e.target)) setCanvasZoom(gesture * e.scale, { x: e.clientX, y: e.clientY });
}, { passive: false });
document.addEventListener('gestureend', (e) => e.preventDefault(), { passive: false });

/** Zoom out (or back to 100%) until every box is in view, and put them in the middle. */
export function fitToScreen() {
  const ids = [...state.boxes.values()].filter(({ el }) => !el.hidden).map(({ box }) => box.id);
  if (!ids.length) { setCanvasZoom(1); return; }
  const room = 16;
  const all = boundsOf(ids);
  const { clientWidth: w, clientHeight: h } = scroller;
  const z = Math.floor(clamp(Math.min((w - 2 * room) / all.w, (h - 2 * room) / all.h), CANVAS_MIN, 1) * 100) / 100;
  // Middle of the view, or the top left corner if even the smallest zoom does not show it all.
  const start = (at, size, view) => at * z - Math.max(room, (view - size * z) / 2);
  showCanvasAt(z, start(all.x, all.w, w), start(all.y, all.h, h));
}

// Moving and resizing boxes, with a mouse, a finger or the arrow keys. Other modules plug
// in here, so that one drag can carry a selection or a whole group along, snap to the boxes
// around it, and settle which group a box is in when it ends.
import { GROUP_MAX, GROUP_MIN_W, MIN_H, MIN_W, TOP_GAP, scroller, state, surface } from './core.js';
import { place } from './canvas.js';
import { changed } from './boxes.js';

export const arrange = {
  /** fn(ids: Set<string>): add the ids of boxes that travel along with those in the set. */
  companions: [],
  /** fn({ ids, rect, dx, dy, event }) => { dx, dy }: adjust a drag (snapping). `rect` is where
   *  the moving boxes started, as one rectangle; `event` is the pointer event behind it. */
  snapMove: null,
  /** fn({ id, rect, edges, event }) => rect: adjust a resize (snapping). `edges` says which
   *  sides follow the pointer: { left, right, top, bottom }. */
  snapResize: null,
  /** fn(ids: Set<string>): the boxes being dragged are at a new place (the drag goes on). */
  moving: [],
  /** fn({ kind, ids }): a change of place is over. `kind` is 'move', 'resize', 'nudge' (arrow
   *  keys) or 'add' (a box was just put on the canvas). Runs before the change is saved. */
  settled: [],
};

export const settle = (kind, ids) => { for (const fn of arrange.settled) fn({ kind, ids }); };

// ---------- measuring ----------
/** Where a box is and how large, in canvas units. Text boxes are as tall as their text. */
export const rectOf = ({ box, el }) => ({ x: box.x, y: box.y, w: el.offsetWidth, h: el.offsetHeight });

/** The smallest rectangle around all these boxes. */
export function boundsOf(ids) {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const id of ids) {
    const r = rectOf(state.boxes.get(id));
    left = Math.min(left, r.x);
    top = Math.min(top, r.y);
    right = Math.max(right, r.x + r.w);
    bottom = Math.max(bottom, r.y + r.h);
  }
  return { x: left, y: top, w: right - left, h: bottom - top };
}

/** A box and everything that moves with it: the rest of the selection, a group's members. */
export function movingWith(id) {
  const ids = new Set([id]);
  let size;
  do {
    size = ids.size;
    for (const add of arrange.companions) add(ids);
  } while (ids.size !== size);
  return ids;
}

// ---------- dragging ----------
function setBusy(on) {
  state.busy = on;
  surface.classList.toggle('busy', on);
}

// Scroll the canvas when a drag nears its edge, so boxes can travel any distance.
export function edgeScroller() {
  let frame = 0;
  let vx = 0;
  let vy = 0;
  const tick = () => {
    frame = 0;
    if (!vx && !vy) return;
    scroller.scrollBy(vx, vy);
    frame = requestAnimationFrame(tick);
  };
  return {
    update(event) {
      const r = scroller.getBoundingClientRect();
      const edge = 36;
      vx = event.clientX > r.right - edge ? 14 : event.clientX < r.left + edge ? -14 : 0;
      vy = event.clientY > r.bottom - edge ? 14 : event.clientY < r.top + edge ? -14 : 0;
      if ((vx || vy) && !frame) frame = requestAnimationFrame(tick);
    },
    stop() { vx = vy = 0; cancelAnimationFrame(frame); frame = 0; },
  };
}

// Shared pointer-drag plumbing: pointer capture on the handle, a 4px threshold, and
// positions that stay right while the canvas scrolls. onDelta gets canvas units.
export function trackDrag(handle, event, onDelta, onDone) {
  if (event.button !== 0) return;
  const start = { x: event.clientX, y: event.clientY, sl: scroller.scrollLeft, st: scroller.scrollTop };
  let last = event;
  let moved = false;
  const edges = edgeScroller();
  handle.setPointerCapture(event.pointerId);

  const apply = () => {
    const dx = last.clientX - start.x + scroller.scrollLeft - start.sl;
    const dy = last.clientY - start.y + scroller.scrollTop - start.st;
    if (!moved && Math.hypot(dx, dy) < 4) return;
    if (!moved) { moved = true; handle.classList.add('dragging'); setBusy(true); }
    onDelta(dx / state.zoom, dy / state.zoom, last);
  };
  const onMove = (e) => {
    if (!handle.hasPointerCapture(e.pointerId)) return;
    last = e;
    apply();
    if (moved) edges.update(e);
  };
  const finish = () => {
    edges.stop();
    handle.removeEventListener('pointermove', onMove);
    handle.removeEventListener('lostpointercapture', finish);
    scroller.removeEventListener('scroll', apply);
    handle.classList.remove('dragging');
    setBusy(false);
    if (moved) onDone();
  };
  handle.addEventListener('pointermove', onMove);
  handle.addEventListener('lostpointercapture', finish);
  scroller.addEventListener('scroll', apply, { passive: true });
}

// ---------- moving ----------
// Everything that moves keeps its place relative to the rest: the whole set stops at the
// canvas's top and left edge together.
function mover(ids) {
  const rect = boundsOf(ids);
  const from = [...ids].map((id) => { const r = state.boxes.get(id); return { r, x: r.box.x, y: r.box.y }; });
  return {
    rect,
    to(dx, dy) {
      const mx = Math.round(Math.max(-rect.x, dx));
      const my = Math.round(Math.max(TOP_GAP - rect.y, dy));
      for (const { r, x, y } of from) {
        r.box.x = x + mx;
        r.box.y = y + my;
        place(r);
      }
    },
  };
}

/** Start dragging a box (and what moves with it) by `handle`, from a pointerdown event. */
export function beginMove(id, handle, event, onDone) {
  let ids;
  let move;
  trackDrag(handle, event, (dx, dy, last) => {
    if (!move) { ids = movingWith(id); move = mover(ids); }
    const snapped = arrange.snapMove ? arrange.snapMove({ ids, rect: move.rect, dx, dy, event: last }) : { dx, dy };
    move.to(snapped.dx, snapped.dy);
    for (const fn of arrange.moving) fn(ids);
  }, () => {
    settle('move', ids);
    changed('Move');
    onDone?.(ids);
  });
}

/** Move a box (and what moves with it) by an exact distance, as the arrow keys do. */
export function nudge(id, dx, dy) {
  const ids = movingWith(id);
  mover(ids).to(dx, dy);
  settle('nudge', ids);
  changed('Move');
  return ids;
}

// ---------- resizing ----------
// Which sides a plain grip moves. A text box's height follows its text.
const GRIP = { text: { right: true }, html: { right: true, bottom: true }, group: { right: true, bottom: true } };
const MAX_SIZE = 6000;

function setRect(record, rect, edges) {
  const { box } = record;
  const [minW, max] = box.type === 'group' ? [GROUP_MIN_W, GROUP_MAX] : [MIN_W, MAX_SIZE];
  const w = Math.min(max, Math.max(minW, Math.round(rect.w)));
  const h = Math.min(max, Math.max(MIN_H, Math.round(rect.h)));
  // The side that was not grabbed stays where it is.
  if (edges.left) box.x = Math.max(0, Math.round(rect.x + rect.w) - w);
  if (edges.left || edges.right) box.w = w;
  if (edges.top) box.y = Math.max(TOP_GAP, Math.round(rect.y + rect.h) - h);
  if (edges.top || edges.bottom) box.h = h;
  place(record);
}

/** Start resizing a box by `handle`, from a pointerdown event. */
export function beginResize(id, handle, event, edges = null, onDone) {
  const record = state.boxes.get(id);
  const sides = edges || GRIP[record.box.type];
  let from;
  trackDrag(handle, event, (dx, dy, last) => {
    if (!from) from = rectOf(record);
    let rect = { ...from };
    if (sides.right) rect.w += dx;
    if (sides.bottom) rect.h += dy;
    if (sides.left) { rect.x += dx; rect.w -= dx; }
    if (sides.top) { rect.y += dy; rect.h -= dy; }
    if (arrange.snapResize) rect = arrange.snapResize({ id, rect, edges: sides, event: last });
    setRect(record, rect, sides);
  }, () => {
    settle('resize', new Set([id]));
    changed('Resize');
    onDone?.();
  });
}

/** Make a box larger or smaller by an exact amount, as the arrow keys do. */
export function nudgeSize(id, dw, dh) {
  const record = state.boxes.get(id);
  const r = rectOf(record);
  setRect(record, { ...r, w: r.w + dw, h: r.h + dh }, GRIP[record.box.type]);
  settle('resize', new Set([id]));
  changed('Resize');
}

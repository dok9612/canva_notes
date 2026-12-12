// Moving and resizing boxes, with a mouse, a finger or the arrow keys. Other modules plug
// in here, so that one drag can carry a selection or a whole group along, snap to the boxes
// around it, and settle which group a box is in when it ends.
import { GROUP_MAX, GROUP_MIN_W, MIN_H, MIN_W, TOP_GAP, announce, clamp, on, scroller, state, surface } from './core.js';
import { clientToSurface, place, reveal, viewNow } from './canvas.js';
import { changed, kinds } from './boxes.js';
import { PULL, stretch, whole } from './snap-math.js';

export const arrange = {
  /** fn(ids: Set<string>): add the ids of boxes that travel along with those in the set. */
  companions: [],
  /** fn({ ids, rect, dx, dy, event, free }) => { dx, dy }: adjust a drag (snapping). `rect` is
   *  where the moving boxes started, as one rectangle; `event` is the pointer event behind it;
   *  `free` is true while Alt is held (no snapping). `ids` is the same Set all through a drag. */
  snapMove: null,
  /** fn({ id, rect, edges, event, free, … }) => rect: adjust a resize (snapping). `edges` says
   *  which sides follow the pointer: { left, right, top, bottom }. It also gets what `rect`
   *  was made from: { from, dx, dy, limits, ratio }, see `stretch` in snap-math.js. `limits`
   *  is the same object all through a drag. */
  snapResize: null,
  /** fn(ids: Set<string>): the boxes being dragged are at a new place (the drag goes on).
   *  Called once more with an empty set when the drag is over. */
  moving: [],
  /** fn(): a drag is over, dropped or put back. Runs before `settled`. */
  released: [],
  /** fn({ kind, ids }): a change of place is over. `kind` is 'move', 'resize', 'nudge' (arrow
   *  keys) or 'add' (a box was just put on the canvas). Runs before the change is saved. */
  settled: [],
};

export const settle = (kind, ids) => { for (const fn of arrange.settled) fn({ kind, ids }); };
const moving = (ids) => { for (const fn of arrange.moving) fn(ids); };
const release = () => { for (const fn of arrange.released) fn(); };

// ---------- measuring ----------
/** Where a box is and how large, in canvas units. Text boxes are as tall as their text. */
export const rectOf = ({ box, el }) => ({ x: box.x, y: box.y, w: el.offsetWidth, h: el.offsetHeight });

/** Whether a box is out of sight because the group it is in is collapsed. */
export const isHidden = ({ box }) => Boolean(box.group && state.boxes.get(box.group)?.box.collapsed);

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

/** Whether two rectangles overlap, or are less than `gap` apart. */
export const overlap = (a, b, gap = 0) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

// ---------- room for something new ----------
const SPACE = 24;        // between a new box and the others
const FOR_WRITING = 160; // an empty text box is not going to stay as low as it is

/** Where something of this size covers nothing: in view if there is room, beside or under what
 *  is there, else as little out of view as possible. `own` are the ids of the boxes it is for. */
export function roomFor({ w, h }, own = []) {
  const view = viewNow();
  const [right, bottom] = [view.x + view.w - SPACE, view.y + view.h - SPACE];
  const others = [...state.boxes.values()].filter((r) => !r.el.hidden && !own.includes(r.box.id)).map(rectOf);
  // The first spot without anything in the way, from this one on: to the right or down. Past a box,
  // none that ends before it is in the way again, so one look at each in that order is enough. (On
  // a page with a thousand boxes this is asked for a thousand heights.)
  const byEnd = (axis, size) => [...others].sort((a, b) => (a[axis] + a[size]) - (b[axis] + b[size]));
  const inOrder = { x: byEnd('x', 'w'), y: byEnd('y', 'h') };
  const next = (spot, axis, size) => {
    const to = { ...spot, w, h };
    for (const r of inOrder[axis]) if (overlap(r, to, SPACE)) to[axis] = r[axis] + r[size] + SPACE;
    return { x: to.x, y: to.y };
  };
  const seen = others.filter((r) => overlap(r, view)).sort((a, b) => a.y - b.y);
  const inLine = seen.map((r) => r.x).filter((x) => x >= view.x && x + w <= right);
  const x = inLine.length ? Math.min(...inLine) : Math.round(view.x + clamp((view.w - w) / 2, 0, 72));
  const start = Math.round(view.y) + 64; // where the text of a plain page starts, too
  const tops = seen.map((r) => r.y).filter((y) => y >= view.y + TOP_GAP);
  for (const y of new Set([...tops, start, ...seen.map((r) => r.y + r.h + SPACE)])) {
    const spot = y + h <= bottom && next({ x, y }, 'x', 'w');
    if (spot && spot.x + w <= right) return spot;
  }
  const from = { x, y: tops[0] ?? start };
  const [beside, below] = [next(from, 'x', 'w'), next(from, 'y', 'h')];
  const [over, under] = [beside.x + w - right, below.y + h - bottom]; // how far each is out of view
  return over < Math.min(under, view.w / 2) ? beside : below;
}

/** Take boxes that were just put on the canvas to where they cover nothing, and show them. */
export function giveRoom(ids) {
  const from = boundsOf(ids);
  const size = { w: from.w, h: Math.max(from.h, FOR_WRITING) };
  const to = roomFor(size, ids);
  for (const id of ids) {
    const record = state.boxes.get(id);
    record.box.x += to.x - from.x;
    record.box.y += to.y - from.y;
    place(record);
  }
  reveal({ ...to, ...size });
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

// Scroll the canvas when a drag nears its edge, so boxes can travel any distance. On a phone
// a drag often starts near an edge: given its `start`, only going on towards the edge counts.
export function edgeScroller(start = null) {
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
      const speed = (at, from, low, high) => (at > high - edge && !(at <= from) ? 14 : at < low + edge && !(at >= from) ? -14 : 0);
      vx = speed(event.clientX, start?.x, r.left, r.right);
      vy = speed(event.clientY, start?.y, r.top, r.bottom);
      if ((vx || vy) && !frame) frame = requestAnimationFrame(tick);
    },
    stop() { vx = vy = 0; cancelAnimationFrame(frame); frame = 0; },
  };
}

// The click that a drag ends with is meant for nothing under the pointer. It comes right
// after the release, before any timer.
function swallowNextClick() {
  const swallow = (e) => { e.stopImmediatePropagation(); e.preventDefault(); };
  window.addEventListener('click', swallow, { capture: true, once: true });
  setTimeout(() => window.removeEventListener('click', swallow, true));
}

// The drag that is going on: { handle, pointer, move, drop }. It hears of its pointer first,
// before anyone else can make something of the same movement.
let dragged = null;
window.addEventListener('pointermove', (e) => { if (e.pointerId === dragged?.pointer) dragged.move(e); }, true);
window.addEventListener('pointerup', (e) => { if (e.pointerId === dragged?.pointer) dragged.drop(); }, true);

/**
 * Shared pointer-drag plumbing: pointer capture on the handle, a 4px threshold, and positions
 * that stay right while the canvas scrolls or zooms.
 * @param onDelta   (dx, dy, event, { alt, shift }): how far it is now, in canvas units, and the
 *                  keys held. Also called when a key goes down or up.
 * @param onDone    the drag ended where it is
 * @param onCancel  Escape was pressed, or the pointer was taken away (a phone call, an alert):
 *                  put everything back. Without it a drag cannot be cancelled.
 */
export function trackDrag(handle, event, onDelta, onDone, onCancel = null) {
  // One drag at a time: a second finger does not start another.
  if (event.button !== 0 || dragged?.handle.hasPointerCapture(dragged.pointer)) return;
  const pointer = event.pointerId;
  const start = { x: event.clientX, y: event.clientY, left: scroller.scrollLeft, top: scroller.scrollTop, zoom: state.zoom };
  const from = clientToSurface(event.clientX, event.clientY);
  const keys = { alt: event.altKey, shift: event.shiftKey };
  const edges = edgeScroller(start);
  let last = event;
  let moved = false;
  let dropped = false;
  let over = false;
  handle.setPointerCapture(pointer);

  const apply = () => {
    if (!handle.isConnected) return; // the box is gone, and the drag is about to end
    if (!moved) {
      const far = Math.hypot(last.clientX - start.x + scroller.scrollLeft - start.left, last.clientY - start.y + scroller.scrollTop - start.top);
      if (far < 4) return;
      moved = true;
      // The pointer is the drag's from here on. Whoever was waiting to see what becomes of the
      // press (a rectangle? a long press?) hears what the browser says when it scrolls with it.
      window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: pointer }));
      handle.classList.add('dragging');
      setBusy(true);
      window.addEventListener('keydown', onKey, true);
      window.addEventListener('keyup', onKey, true);
    }
    const at = clientToSurface(last.clientX, last.clientY);
    onDelta(at.x - from.x, at.y - from.y, last, keys);
  };
  const move = (e) => {
    if (over) return;
    last = e;
    keys.alt = e.altKey;
    keys.shift = e.shiftKey;
    if (moved) edges.update(e);
    apply();
  };
  const drop = () => { dropped = true; };
  // While something is in the air, only the keys that concern the drag do anything: no
  // deleting, undoing or nudging a box that is being dragged. Zooming the canvas is fine.
  const onKey = (e) => {
    const down = e.type === 'keydown';
    if (e.key === 'Alt' || e.key === 'Shift') {
      keys[e.key.toLowerCase()] = down;
      e.preventDefault();
      apply();
    } else if (!down || ((e.metaKey || e.ctrlKey) && '=+-_0'.includes(e.key)) || (e.key === 'Escape' && !onCancel)) {
      return;
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancel();
    }
    e.stopImmediatePropagation();
  };
  const stop = () => {
    over = true;
    edges.stop();
    scroller.removeEventListener('scroll', apply);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('keyup', onKey, true);
    handle.classList.remove('dragging');
    setBusy(false);
  };
  const cancel = () => {
    stop();
    onCancel();
    if (state.zoom === start.zoom) scroller.scrollTo(start.left, start.top);
  };
  // Capture ends right after the release, when the pointer is taken away, and when the handle
  // is gone from the page (then the event goes to the document).
  const onLost = (e) => {
    if (e.pointerId !== pointer) return;
    document.removeEventListener('lostpointercapture', onLost);
    dragged = null;
    if (moved) swallowNextClick();
    if (over) return;
    if (moved && !dropped && onCancel) { cancel(); return; }
    stop();
    if (moved) onDone();
  };
  dragged = { handle, pointer, move, drop };
  document.addEventListener('lostpointercapture', onLost);
  scroller.addEventListener('scroll', apply, { passive: true });
}

// ---------- moving ----------
// Everything that moves keeps its place relative to the rest: the whole set stops at the
// canvas's top and left edge together.
function mover(ids) {
  const all = boundsOf(ids);
  const from = [...ids].map((id) => { const r = state.boxes.get(id); return { r, x: r.box.x, y: r.box.y }; });
  const put = (r, x, y) => {
    Object.assign(r.box, { x, y });
    place(r);
  };
  return {
    /** What one sees moving: not the boxes in a collapsed group. */
    rect: boundsOf([...ids].filter((id) => !isHidden(state.boxes.get(id)))),
    /** As far as that, or as far as the canvas goes. */
    within: (dx, dy) => ({ dx: Math.max(-all.x, dx), dy: Math.max(TOP_GAP - all.y, dy) }),
    to(dx, dy) {
      const far = this.within(dx, dy);
      for (const { r, x, y } of from) put(r, Math.round(x + far.dx), Math.round(y + far.dy));
    },
    back() { for (const { r, x, y } of from) put(r, x, y); },
  };
}

/** Move exactly these boxes, together, as far as the canvas goes. Changes nothing else. */
export const moveBy = (ids, dx, dy) => mover(ids).to(dx, dy);

/** Start dragging a box (and what moves with it) by `handle`, from a pointerdown event. */
export function beginMove(id, handle, event, onDone) {
  let ids;
  let move;
  trackDrag(handle, event, (dx, dy, last, keys) => {
    if (!move) { ids = movingWith(id); move = mover(ids); }
    const far = move.within(dx, dy);
    const snapped = arrange.snapMove ? arrange.snapMove({ ids, rect: move.rect, ...far, event: last, free: keys.alt }) : far;
    move.to(snapped.dx, snapped.dy);
    moving(ids);
  }, () => {
    release();
    moving(new Set());
    settle('move', ids);
    changed('Move');
    onDone?.(ids);
  }, () => {
    move.back();
    release();
    moving(new Set());
    announce('Put back');
  });
}

/** Move a box (and what moves with it) by an exact distance, as the arrow keys do. */
export function nudge(id, dx, dy) {
  const ids = movingWith(id);
  moveBy(ids, dx, dy);
  settle('nudge', ids);
  changed('Move');
  return ids;
}

// ---------- resizing ----------
// Which sides a plain grip moves. A text box's height follows its text.
const GRIP = { text: { right: true }, html: { right: true, bottom: true }, group: { right: true, bottom: true } };
const MAX_SIZE = 6000;
const across = (sides) => Boolean(sides.left || sides.right);
const upright = (sides) => Boolean(sides.top || sides.bottom);

/** How tall a text box is when it is this wide, by its text alone. */
function textHeight({ el }, w) {
  el.style.width = `${w}px`;
  el.style.minHeight = '';
  return el.offsetHeight;
}

/** One change of size: where the box was, and how to make it larger or smaller. */
function sizer(record) {
  const { box } = record;
  const text = box.type === 'text';
  const group = box.type === 'group';
  const was = { x: box.x, y: box.y, w: box.w, h: box.h };
  const from = rectOf(record);
  // A side dragged sideways leaves the height to the text (and to the least height it has).
  const loose = text ? { ...from, h: box.h || 0 } : from;
  let known = { w: 0, h: 0 };
  const textFits = (w) => {
    if (known.w !== w) known = { w, h: textHeight(record, w) };
    return known.h;
  };
  const limits = {
    minW: group ? GROUP_MIN_W : MIN_W, max: group ? GROUP_MAX : MAX_SIZE, x: 0, y: TOP_GAP, snug: text,
    height: text ? (w, h) => Math.max(h, textFits(Math.round(w))) : (w, h) => Math.max(h, MIN_H),
  };
  const put = (rect) => {
    Object.assign(box, rect);
    if (!box.h) delete box.h;
    place(record);
  };
  return {
    limits,
    ratio: from.w / from.h,
    start: (sides) => (upright(sides) ? from : loose),
    /** Take over the dragged sides of `rect`; the others are as they were. */
    to(rect, sides) {
      const r = whole(rect, sides);
      // The text box notes its height only when that is more than its text needs.
      const h = text && r.h <= textFits(r.w) ? undefined : r.h;
      // A collapsed group shows only its header: the height it opens to is not up for change.
      const tall = upright(sides) && !box.collapsed;
      put({
        x: sides.left ? r.x : was.x,
        y: sides.top && tall ? r.y : was.y,
        w: across(sides) ? r.w : was.w,
        h: tall ? h : was.h,
      });
    },
    back: () => put(was),
  };
}

/** Start resizing a box by `handle`, from a pointerdown event. `edges` are the sides that
 *  follow the pointer: { left, right, top, bottom }. Shift keeps the proportions of a corner. */
export function beginResize(id, handle, event, edges = null, onDone) {
  const record = state.boxes.get(id);
  const { type } = record.box;
  const grabbed = edges || GRIP[type];
  const corner = across(grabbed) && upright(grabbed);
  let size;
  trackDrag(handle, event, (dx, dy, last, keys) => {
    size = size || sizer(record);
    // Pulling the corner of a text box sideways makes it wider and nothing else, so that it
    // goes on being as tall as its text.
    const sideways = type === 'text' && corner && Math.abs(dy) * state.zoom <= PULL;
    const sides = sideways ? { left: grabbed.left, right: grabbed.right } : grabbed;
    const from = size.start(sides);
    const ratio = keys.shift && corner && type !== 'text' ? size.ratio : 0;
    let rect = stretch(from, sides, dx, dy, size.limits, ratio);
    if (arrange.snapResize) {
      rect = arrange.snapResize({ id, rect, edges: sides, event: last, free: keys.alt, from, dx, dy, limits: size.limits, ratio });
    }
    size.to(rect, sides);
  }, () => {
    release();
    settle('resize', new Set([id]));
    changed('Resize');
    onDone?.();
  }, () => {
    size.back();
    release();
    announce('Put back');
  });
}

/** Make a box larger or smaller by an exact amount, as the arrow keys do. */
export function nudgeSize(id, dw, dh) {
  const size = sizer(state.boxes.get(id));
  const sides = { right: dw !== 0, bottom: dh !== 0 };
  size.to(stretch(size.start(sides), sides, dw, dh, size.limits), sides);
  settle('resize', new Set([id]));
  changed('Resize');
}

/** Let a text box be as tall as its text again. Its text stays where it is. */
export function fitText(id) {
  const record = state.boxes.get(id);
  if (record?.box.type !== 'text' || !record.box.h) return;
  delete record.box.h;
  place(record);
  settle('resize', new Set([id]));
  changed('Resize');
  announce('As tall as its text');
}

// ---------- sides and corners to drag ----------
// Every box can be resized from all around: thin strips along its sides, invisible but for a
// small mark, lie under the bar and the button that is there for the keyboard (snap.css).
const edgesOf = (side) => ({
  top: side.includes('n'), bottom: side.includes('s'), left: side.includes('w'), right: side.includes('e'),
});

function sideStrip(side, box) {
  const strip = document.createElement('div');
  strip.className = 'box-side';
  strip.dataset.side = side;
  strip.setAttribute('aria-hidden', 'true');
  if (box.type === 'text' && (side === 'n' || side === 's')) strip.title = 'Drag to resize, double-click to fit the text';
  return strip;
}

/** Let a box be resized from all sides and corners. Works for anything with class "box". */
export function resizeHandles(record) {
  const { box, el } = record;
  record.sides = ['n', 's', 'w', 'e'].map((side) => sideStrip(side, box));
  el.prepend(...record.sides);
  if (box.type === 'group') addCorners(record); // the pointer goes through its frame to the canvas
  showSides(record);
}

// The corners come when the pointer does, or with a selection. That way a page with hundreds
// of boxes opens as fast as it would without them.
function addCorners({ box, el, sides }) {
  if (!sides || sides.length > 4) return;
  sides.push(...['nw', 'ne', 'sw', 'se'].map((side) => sideStrip(side, box)));
  sides[3].after(...sides.slice(4));
  // While the bar shows, it covers the top side: then the outside of the bar is there to drag.
  el.querySelector(':scope > .box-bar')?.prepend(...['n', 'nw', 'ne'].map((side) => sideStrip(side, box)));
}
surface.addEventListener('pointerover', (e) => {
  const record = state.boxes.get(e.target.closest?.('.box')?.dataset.id);
  if (record) addCorners(record);
});

// A selected box shows its handles without the pointer over it.
function showSides(record) {
  const selected = state.selected.has(record.box.id);
  if (selected) addCorners(record);
  record.el.classList.toggle('show-sides', selected);
}
on('mount', resizeHandles);
on('select', () => state.boxes.forEach(showSides));

const sideAt = (e) => e.target.closest?.('.box-side');
surface.addEventListener('pointerdown', (e) => {
  const strip = sideAt(e);
  const record = strip && state.boxes.get(strip.closest('.box').dataset.id);
  if (!record) return;
  beginResize(record.box.id, strip, e, edgesOf(strip.dataset.side), () => announce(`${kinds[record.box.type].label} resized`));
});
// The text that is being written keeps its cursor while its box is resized.
surface.addEventListener('mousedown', (e) => {
  if (sideAt(e) || e.target.closest?.('.box.editing > .box-resize')) e.preventDefault();
});
surface.addEventListener('dblclick', (e) => {
  const strip = sideAt(e);
  if (strip && 'ns'.includes(strip.dataset.side)) fitText(strip.closest('.box').dataset.id);
});

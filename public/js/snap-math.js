// The geometry of snapping: rectangles in, a place to stop and the guide lines to draw out.
// There is no page here, so tests can run it in Node. Everything is in canvas units; `px` is
// how many of them one pixel on screen is (1 at 100%, 2 at 50%).
//
// A scene is what stands still around the box being dragged:
//   { boxes: [{ id, x, y, w, h, group, frame }], solo, inside }
//   group   the id of the group a box is in, if any
//   frame   true for the frame of an open group
//   solo    true when a group is being dragged: it cannot stand in another one
//   inside  while a group is resized, the rectangle around the boxes in it
import { GROUP_HEAD, GROUP_PAD, TOP_GAP, clamp } from './util.js';

// On screen, in pixels: how near a line catches, how far it holds on (a little further, so a
// hand that trembles at the limit does not make the box shiver), and how much nearer another
// line has to be before it takes over.
export const PULL = 6;
export const HOLD = 7;
const SWITCH = 1.5;
/** On a crowded page only this many of the nearest boxes pull at full strength. */
export const CLOSE = 12;

/** The usual space between two boxes, the same as between a group's edge and what is in it. */
export const GAP = GROUP_PAD;

// ---------- measuring ----------
const AXES = ['x', 'y'];
const SIZE = { x: 'w', y: 'h' };
const OTHER = { x: 'y', y: 'x' };
const len = (r, a) => r[SIZE[a]];
const lo = (r, a) => r[a];
const hi = (r, a) => r[a] + len(r, a);
const mid = (r, a) => r[a] + len(r, a) / 2;
// Boxes stand on whole units, so the middles of an odd and an even one can be half a unit apart.
const near = (m, n) => Math.abs(m - n) < 0.51;
const overlap = (r, s, a) => Math.min(hi(r, a), hi(s, a)) - Math.max(lo(r, a), lo(s, a));
const apart = (r, s) => Math.hypot(Math.max(0, -overlap(r, s, 'x')), Math.max(0, -overlap(r, s, 'y')));
/** The space between two neighbours, the first one left of (or above) the second. */
const between = ([s, t], a) => lo(t, a) - hi(s, a);
/** The room a group keeps between its edge and its boxes. Its header is at the top. */
const margin = (a, side) => (a === 'y' && side === lo ? GROUP_HEAD : GROUP_PAD);

/** Which side is dragged along an axis: lo (left or top), hi (right or bottom), or none. */
const sideOn = (sides, a) => {
  if (a === 'x') return sides.left ? lo : sides.right ? hi : null;
  return sides.top ? lo : sides.bottom ? hi : null;
};

/** The scene as it looks from where a rectangle is now: with the frame of the group it stands
 *  in (its middle decides), and how far away the last of the nearest boxes is. */
function lookAround(rect, scene, px) {
  const { boxes } = scene;
  const home = scene.solo ? null : boxes.findLast((t) => t.frame && AXES.every((a) => mid(rect, a) > lo(t, a) && mid(rect, a) < hi(t, a)));
  const crowd = boxes.length <= CLOSE ? Infinity : Float64Array.from(boxes, (t) => apart(rect, t)).sort()[CLOSE - 1];
  return { ...scene, px, home: home || null, crowd };
}

/** The neighbours of a rectangle along one axis: the ones right before and after it in its row
 *  (or column), and the clear spaces between the others there. Null if it lies over one. */
function rowOf(rect, { boxes, home }, a, slack) {
  const b = OTHER[a];
  const group = home ? home.id : null;
  const shared = Math.min(slack, len(rect, b) / 2);
  const row = boxes
    .filter((t) => t !== home && (t.group || null) === group && overlap(t, rect, b) > shared)
    .sort((s, t) => lo(s, a) - lo(t, a));
  let before = null;
  let after = null;
  let last = null; // of those so far, the one that reaches furthest
  const gaps = [];
  for (const t of row) {
    let hole = false; // the space the rectangle itself stands in
    if (hi(t, a) <= lo(rect, a) + slack) {
      if (!before || hi(t, a) > hi(before, a)) before = t;
    } else if (lo(t, a) >= hi(rect, a) - slack) {
      hole = !after;
      after = after || t;
    } else return null;
    if (last && !hole && lo(t, a) > hi(last, a) && overlap(last, t, b) > 0) gaps.push([last, t]);
    if (!last || hi(t, a) > hi(last, a)) last = t;
  }
  return { before, after, gaps };
}

// ---------- choosing where to stop ----------
/** A list of places to stop near `raw`. Each knows how far off it is and how near its box. */
function stopList(raw, rect, { home, crowd, px }, allowed) {
  const stops = [];
  const add = (place, box) => {
    const at = Math.round(place);
    const off = Math.abs(at - raw);
    if (off > HOLD * px || !allowed(at)) return;
    const far = apart(rect, box);
    const reach = (far > crowd ? PULL / 2 : PULL) * px;
    stops.push({ at, off, far, reach, first: !home || box === rect || box === home || box.group === home.id });
  };
  return { stops, add };
}

// The lines of the group a box stands in come first; then the nearest line; then the nearest box.
const better = (s, t) => {
  if (s.first !== t.first) return s.first;
  return Math.abs(s.off - t.off) > 1e-6 ? s.off < t.off : s.far < t.far;
};

function choose(stops, held, px) {
  let best = null;
  let kept = null;
  for (const s of stops) {
    if (s.at === held && s.off <= s.reach + (HOLD - PULL) * px) kept = s;
    if (s.off <= s.reach && (!best || better(s, best))) best = s;
  }
  if (!kept || !best) return kept || best;
  // Between two lines, stay with the one in hand until the other is clearly nearer.
  return kept.off - best.off > Math.min(SWITCH * px, Math.abs(best.at - kept.at) / 2) ? best : kept;
}

// ---------- moving ----------
function moveStops(rect, around, a, add) {
  const { boxes, home, px } = around;
  const size = len(rect, a);
  for (const t of boxes) {
    if (t === home) continue;
    add(lo(t, a), t);
    add(mid(t, a) - size / 2, t);
    add(hi(t, a) - size, t);
  }
  if (home) {
    add(lo(home, a) + margin(a, lo), home);
    add(mid(home, a) - size / 2, home);
    add(hi(home, a) - margin(a, hi) - size, home);
  }
  const row = rowOf(rect, around, a, HOLD * px);
  if (!row) return;
  const { before, after, gaps } = row;
  for (const gap of [0, GAP, ...gaps.map((g) => between(g, a))]) {
    if (before) add(hi(before, a) + gap, before);
    if (after) add(lo(after, a) - gap - size, after);
  }
  if (before && after && between([before, after], a) >= size) {
    add((hi(before, a) + lo(after, a) - size) / 2, apart(rect, before) < apart(rect, after) ? before : after);
  }
}

/**
 * Where a box being moved comes to stand.
 * @param rect   where it would be without snapping
 * @param held   what the last call for this drag returned as `held`
 * @param min    the furthest left and up it may go
 * @returns {{ x: number, y: number, held: { x: number|null, y: number|null }, guides: object[] }}
 */
export function snapMove(rect, scene, { px = 1, held = {}, min = { x: 0, y: 0 } } = {}) {
  const around = lookAround(rect, scene, px);
  const to = { ...rect, x: Math.round(rect.x), y: Math.round(rect.y) };
  const stop = { x: null, y: null };
  for (const a of AXES) {
    const { stops, add } = stopList(rect[a], rect, around, (at) => at >= min[a]);
    moveStops(rect, around, a, add);
    const found = choose(stops, held[a], px);
    if (found) stop[a] = to[a] = found.at;
  }
  let guides = guidesAt(to, around);
  // Never stop without showing why: settling on one axis can bring another box into the row.
  for (const a of AXES) {
    if (stop[a] === null || guides.some((g) => g.axis === a)) continue;
    stop[a] = null;
    to[a] = Math.round(rect[a]);
    guides = guidesAt(to, around);
  }
  return { x: to.x, y: to.y, held: stop, guides };
}

// ---------- resizing ----------
/**
 * A rectangle with some of its sides dragged by (dx, dy), within the sizes it is allowed. The
 * sides that were not grabbed stay where they are.
 * @param sides   { left, right, top, bottom }: the ones that follow the pointer
 * @param limits  { minW, max, x, y, height(w, h) }: the smallest width, the largest size, the
 *                furthest left and up, and how tall it gets when asked to be w wide and h tall
 * @param ratio   width over height, to keep the proportions (both sides of a corner only)
 */
export function stretch(rect, sides, dx, dy, limits, ratio = 0) {
  const roomW = sides.left ? Math.min(limits.max, hi(rect, 'x') - limits.x) : limits.max;
  const roomH = sides.top ? Math.min(limits.max, hi(rect, 'y') - limits.y) : limits.max;
  let w = rect.w + (sides.right ? dx : sides.left ? -dx : 0);
  let h = rect.h + (sides.bottom ? dy : sides.top ? -dy : 0);
  if (ratio) {
    // The corner goes with whichever way it was dragged further.
    const least = Math.max(limits.minW, limits.height(0, 0) * ratio);
    w = clamp(Math.max(w, h * ratio), least, Math.max(least, Math.min(roomW, roomH * ratio)));
    h = w / ratio;
  } else {
    if (sides.left || sides.right) w = clamp(w, limits.minW, Math.max(limits.minW, roomW));
    h = limits.height(w, sides.top || sides.bottom ? Math.min(h, roomH) : h);
  }
  return {
    x: sides.left ? Math.max(limits.x, hi(rect, 'x') - w) : rect.x,
    y: sides.top ? Math.max(limits.y, hi(rect, 'y') - h) : rect.y,
    w,
    h,
  };
}

function resizeStops(rect, around, a, side, add) {
  const { boxes, home, inside, px } = around;
  const left = side === lo; // or the top
  for (const t of boxes) {
    if (t !== home) { add(lo(t, a), t); add(hi(t, a), t); }
    add(mid(t, a), t);
    if (t !== home) add(left ? hi(rect, a) - len(t, a) : lo(rect, a) + len(t, a), t); // the same size
  }
  if (home) add(left ? lo(home, a) + margin(a, lo) : hi(home, a) - margin(a, hi), home);
  if (inside) add(left ? lo(inside, a) - margin(a, lo) : hi(inside, a) + margin(a, hi), inside);
  const row = rowOf(rect, around, a, HOLD * px);
  const next = row && (left ? row.before : row.after);
  if (!next) return;
  const gaps = [GAP, ...row.gaps.map((g) => between(g, a))];
  // The same space as on its other side.
  if (left && row.after) gaps.push(between([rect, row.after], a));
  if (!left && row.before) gaps.push(between([row.before, rect], a));
  for (const gap of gaps) add(left ? hi(next, a) + gap : lo(next, a) - gap, next);
}

/**
 * The size and place a box being resized comes to have. Takes what `stretch` takes.
 * @param limits  as for `stretch`; `snug` if the box likes to be no taller than it must (text)
 * @returns {{ x: number, y: number, w: number, h: number, held: object, guides: object[] }}
 */
export function snapResize(rect, sides, dx, dy, scene, { px = 1, held = {}, limits, ratio = 0 }) {
  const by = { x: dx, y: dy };
  const now = () => stretch(rect, sides, by.x, by.y, limits, ratio);
  const around = lookAround(now(), scene, px);
  const stop = { x: null, y: null };
  let snug = false;

  // The place for the side dragged along one axis. Keeping the proportions, a step on one
  // axis is a step on the other too, and neither may be longer than the pull.
  const find = (a) => {
    const side = sideOn(sides, a);
    if (!side) return null;
    const at = now();
    const step = ratio ? px * Math.min(1, a === 'x' ? ratio : 1 / ratio) : px;
    const least = a === 'x' ? limits.minW : limits.height(at.w, 0);
    const { stops, add } = stopList(side(at, a), at, { ...around, px: step }, (to) => {
      const size = side === lo ? hi(at, a) - to : to - lo(at, a);
      return size >= least && size <= limits.max && (side === hi || to >= limits[a]);
    });
    resizeStops(at, around, a, side, add);
    const fit = a === 'y' && limits.snug ? Math.round(side === lo ? hi(at, a) - least : lo(at, a) + least) : null;
    if (fit !== null) add(fit, at);
    const found = choose(stops, held[a], step);
    if (found && found.at === fit) snug = true;
    return found && { at: found.at, off: found.off / step, kept: found.at === held[a] };
  };
  // Drag a side to exactly there instead; with nothing to stop at, to the nearest whole unit.
  const settle = (a, place) => {
    const side = sideOn(sides, a);
    if (side) by[a] = Math.round(place ?? side(now(), a)) - side(rect, a);
  };

  if (ratio) {
    // A corner that keeps its proportions can only follow one line: the nearer one.
    const x = find('x');
    const y = find('y');
    const lead = y && (!x || (x.kept === y.kept ? y.off < x.off : y.kept)) ? 'y' : 'x';
    const found = lead === 'x' ? x : y;
    if (found) {
      stop[lead] = found.at;
      settle(lead, found.at);
      const grown = lead === 'x' ? (sides.left ? -by.x : by.x) / ratio : (sides.top ? -by.y : by.y) * ratio;
      if (lead === 'x') by.y = sides.top ? -grown : grown;
      else by.x = sides.left ? -grown : grown;
    }
  } else {
    for (const a of AXES) { // text wraps differently in another width, so the height comes second
      const found = find(a);
      if (found) stop[a] = found.at;
      settle(a, stop[a]);
    }
  }
  let to = whole(now(), sides);
  let guides = guidesAt(to, around, sides);
  for (const a of AXES) { // as in snapMove: never stop without showing why
    if (stop[a] === null || ratio || (a === 'y' && snug) || guides.some((g) => g.axis === a)) continue;
    stop[a] = null;
    by[a] = a === 'x' ? dx : dy;
    settle(a, null);
    to = whole(now(), sides);
    guides = guidesAt(to, around, sides);
  }
  return { ...to, held: stop, guides };
}

/** The same rectangle on whole units, along each axis it was dragged. */
export function whole(rect, sides) {
  const out = { ...rect };
  for (const a of AXES) {
    if (!sideOn(sides, a)) continue;
    out[a] = Math.round(lo(rect, a));
    out[SIZE[a]] = Math.round(hi(rect, a)) - out[a];
  }
  return out;
}

// ---------- the guides ----------
// Each guide is something that is true of the rectangle as it stands. All have `boxes`: the
// other boxes it is about.
//   { axis, kind: 'edge' or 'centre', at, side, from, to }   a line. axis 'x' means these boxes
//       share an x, so the line is upright: it stands at x = at and runs from y = from to
//       y = to. side says which line of the dragged box it is: -1 left or top, 0 its middle,
//       1 right or bottom.
//   { axis, kind: 'gap', from, to, at }    a space as wide as others in the row, or the usual one
//   { axis, kind: 'size', from, to, at, side }   a width (or height) that another box has too,
//       to be drawn beside the box: side -1 is left of x = at (or above it), 1 is right

/** Every alignment in force for a rectangle. With `sides`, only those of the sides dragged. */
export const guidesFor = (rect, scene, sides = null) => guidesAt(rect, lookAround(rect, scene, 1), sides);

function guidesAt(rect, around, sides = null) {
  return AXES.flatMap((a) => {
    const side = sides && sideOn(sides, a);
    if (sides && !side) return [];
    return [...lineGuides(rect, around, a, side), ...gapGuides(rect, around, a, side), ...(side ? sizeGuides(rect, around, a, sides) : [])];
  });
}

// Moving, each line of the box meets the same line of the others, or touches the side of a
// neighbour. Resizing, the side being dragged meets any line of the others.
function lineGuides(rect, { boxes, home }, a, side) {
  const b = OTHER[a];
  const guides = [];
  for (const line of side ? [side] : [lo, mid, hi]) {
    const at = line(rect, a);
    const facing = line === lo ? hi : lo;
    let guide = null;
    for (const t of boxes) {
      const edge = t !== home && line !== mid
        && (near(line(t, a), at) || (near(facing(t, a), at) && (side || overlap(t, rect, b) > 0)));
      if (!edge && !((side || line === mid) && near(mid(t, a), at))) continue;
      guide = guide || { axis: a, kind: 'centre', at, side: line === lo ? -1 : line === hi ? 1 : 0, from: lo(rect, b), to: hi(rect, b), boxes: [] };
      if (edge) guide.kind = 'edge';
      guide.boxes.push(t);
      guide.from = Math.min(guide.from, lo(t, b));
      guide.to = Math.max(guide.to, hi(t, b));
    }
    if (guide) guides.push(guide);
  }
  return guides;
}

function gapGuides(rect, around, a, side) {
  const { home, inside } = around;
  const b = OTHER[a];
  const marks = [];
  const room = (from, to, where, box) => {
    if (near(to - from, margin(a, where))) marks.push({ axis: a, kind: 'gap', from, to, at: mid(box, b), boxes: home ? [home] : [] });
  };
  if (home && side !== hi) room(lo(home, a), lo(rect, a), lo, rect);
  if (home && side !== lo) room(hi(rect, a), hi(home, a), hi, rect);
  if (inside && side === lo) room(lo(rect, a), lo(inside, a), lo, inside);
  if (inside && side === hi) room(hi(inside, a), hi(rect, a), hi, inside);

  const row = rowOf(rect, around, a, 0.5);
  if (!row) return marks;
  const mine = [];
  if (row.before) mine.push([row.before, rect]);
  if (row.after) mine.push([rect, row.after]);
  const shown = new Set();
  for (const gap of mine) {
    const size = between(gap, a);
    const dragged = !side || (side === lo) === (gap[1] === rect);
    if (size < 1 || !dragged) continue;
    // Half way between two boxes can be half a unit off on each side.
    const same = [
      ...row.gaps.filter((g) => near(between(g, a), size)),
      ...mine.filter((g) => g !== gap && Math.abs(between(g, a) - size) < 1.01),
    ];
    if (same.length || near(size, GAP)) for (const g of [gap, ...same]) shown.add(g);
  }
  if (!shown.size) return marks;
  // All in one line, if there is a height (or an x) that every one of these boxes reaches.
  const all = [...shown].flat();
  const from = Math.max(...all.map((t) => lo(t, b)));
  const to = Math.min(...all.map((t) => hi(t, b)));
  for (const [s, t] of shown) {
    const at = to > from ? (from + to) / 2 : (Math.max(lo(s, b), lo(t, b)) + Math.min(hi(s, b), hi(t, b))) / 2;
    marks.push({ axis: a, kind: 'gap', from: hi(s, a), to: lo(t, a), at, boxes: [s, t].filter((r) => r !== rect) });
  }
  return marks;
}

function sizeGuides(rect, { boxes, home }, a, sides) {
  let twin = null;
  for (const t of boxes) {
    if (t !== home && near(len(t, a), len(rect, a)) && (!twin || apart(t, rect) < apart(twin, rect))) twin = t;
  }
  if (!twin) return [];
  // Beside the boxes, but not in a space that has a marker of its own: those are on the side
  // that is being dragged. Above the box in hand there is its bar.
  const b = OTHER[a];
  const dragged = sideOn(sides, b);
  const mark = (t, before) => ({
    axis: a, kind: 'size', from: lo(t, a), to: hi(t, a), side: before ? -1 : 1, boxes: [twin],
    at: before ? lo(t, b) - (t === rect && b === 'y' ? TOP_GAP : 0) : hi(t, b),
  });
  return [mark(rect, dragged === hi), mark(twin, dragged === lo)];
}

// ---------- tidying up without dragging ----------
/** New places for these rectangles so that they line up: 'left', 'centre', 'right', 'top',
 *  'middle' or 'bottom'. Each comes back as { x, y }. */
export function aligned(rects, how) {
  const a = ['left', 'centre', 'right'].includes(how) ? 'x' : 'y';
  const first = Math.min(...rects.map((r) => lo(r, a)));
  const last = Math.max(...rects.map((r) => hi(r, a)));
  const place = (r) => {
    if (how === 'left' || how === 'top') return first;
    if (how === 'right' || how === 'bottom') return last - len(r, a);
    return Math.round((first + last - len(r, a)) / 2);
  };
  return rects.map((r) => ({ x: r.x, y: r.y, [a]: place(r) }));
}

/** New places for these rectangles with the same space between each and the next. The first
 *  and the last stay, unless the others do not fit between them: then they make room. */
export function spaced(rects, a) {
  const order = rects.map((r, i) => i).sort((i, j) => lo(rects[i], a) - lo(rects[j], a) || hi(rects[i], a) - hi(rects[j], a));
  const start = Math.min(...rects.map((r) => lo(r, a)));
  const end = Math.max(...rects.map((r) => hi(r, a)));
  const free = end - start - rects.reduce((sum, r) => sum + len(r, a), 0);
  const gap = free < 0 ? GAP : free / Math.max(1, rects.length - 1);
  const places = rects.map(({ x, y }) => ({ x, y }));
  let at = start;
  for (const i of order) {
    places[i][a] = Math.round(at);
    at += len(rects[i], a) + gap;
  }
  return places;
}

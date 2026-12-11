// Snapping boxes to each other while they are dragged, with guide lines, and lining boxes up
// without dragging. The geometry is in snap-math.js; this file measures the page and draws.
import { TOP_GAP, announce, on, scroller, state, surface } from './core.js';
import { arrange, boundsOf, isHidden, rectOf, settle } from './arrange.js';
import { changed, selectionParts } from './boxes.js';
import { place } from './canvas.js';
import { settings } from './settings.js';
import { aligned, snapMove, snapResize, spaced } from './snap-math.js';

// Lines that stay one pixel wide at every zoom are calc(1px / var(--zoom)) in the CSS.
on('zoom', (z) => surface.style.setProperty('--zoom', z));

// ---------- the boxes that stand still ----------
const membersOf = (id) => [...state.boxes.values()].filter((r) => r.box.group === id).map((r) => r.box.id);

/** What is in view, in canvas units. */
function inView() {
  const z = state.zoom;
  return { x: scroller.scrollLeft / z, y: scroller.scrollTop / z, w: scroller.clientWidth / z, h: scroller.clientHeight / z };
}

/** The boxes in view and up to half a screen around it, except the ones in `ids`. */
function measure(ids, view) {
  const [left, top, right, bottom] = [view.x - view.w / 2, view.y - view.h / 2, view.x + view.w * 1.5, view.y + view.h * 1.5];
  const boxes = [];
  for (const record of state.boxes.values()) {
    const { box } = record;
    if (ids.has(box.id) || isHidden(record) || box.x > right || box.y > bottom || box.x + box.w < left) continue;
    const r = rectOf(record);
    if (r.y + r.h < top || !r.w) continue;
    boxes.push({ ...r, id: box.id, group: box.group, frame: box.type === 'group' && !box.collapsed });
  }
  return { boxes, solo: [...ids].some((id) => state.boxes.get(id)?.box.type === 'group') };
}

// Measured once when a drag starts, and again when the canvas has scrolled a good way since
// or was zoomed. `key` is an object that lives as long as the drag.
let drag = null;
function sceneFor(key, ids, inside) {
  const view = inView();
  const seen = drag?.key === key ? drag.view : null;
  const far = !seen || seen.w !== view.w || Math.abs(view.x - seen.x) > view.w / 4 || Math.abs(view.y - seen.y) > view.h / 4;
  if (far) drag = { key, view, held: seen ? drag.held : {}, scene: { ...measure(ids, view), inside } };
  return drag;
}

arrange.snapMove = ({ ids, rect, dx, dy, free }) => {
  if (!settings.snap || free) { letGo(); return { dx, dy }; }
  const now = sceneFor(ids, ids);
  const to = snapMove({ ...rect, x: rect.x + dx, y: rect.y + dy }, now.scene, { px: 1 / state.zoom, held: now.held, min: { x: 0, y: TOP_GAP } });
  now.held = to.held;
  draw(to.guides);
  return { dx: to.x - rect.x, dy: to.y - rect.y };
};

arrange.snapResize = ({ id, rect, edges, free, from, dx, dy, limits, ratio }) => {
  if (!settings.snap || free) { letGo(); return rect; }
  // A group is fitted around its members, not lined up with them.
  const members = drag?.key === limits ? null : membersOf(id);
  const now = sceneFor(limits, new Set([id, ...(members || drag.members)]), members?.length ? boundsOf(members) : drag?.scene.inside);
  if (members) now.members = members;
  const to = snapResize(from, edges, dx, dy, now.scene, { px: 1 / state.zoom, held: now.held, limits, ratio });
  now.held = to.held;
  draw(to.guides);
  return to;
};

function letGo() {
  if (drag) drag.held = {};
  draw([]);
}
arrange.released.push(() => { drag = null; draw([]); });

// A box's handle says how to do without, with the name the key has on this keyboard.
const HINT = `. Hold ${/Mac|iPhone|iPad/.test(navigator.platform) ? 'Option' : 'Alt'} to turn snapping off.`;
function explain({ el }) {
  const handle = el.querySelector('.box-handle');
  if (handle) handle.title = handle.title.replace(HINT, '') + (settings.snap ? HINT : '');
}
on('mount', explain);
on('settings', () => state.boxes.forEach(explain));

// ---------- drawing the guides ----------
// One picture over everything, undone of the canvas's zoom: inside it a unit is a pixel on
// screen, so lines and arrows look the same at every zoom.
const SVG = 'http://www.w3.org/2000/svg';
const BEYOND = 14; // how far a line runs on past the boxes it joins
const overlay = document.createElementNS(SVG, 'svg');
overlay.classList.add('snap-guides');
overlay.setAttribute('aria-hidden', 'true');

function pathOf({ axis, kind, at, side, from, to }) {
  const z = state.zoom;
  const p = (along, off) => (axis === 'x' ? `${along} ${off}` : `${off} ${along}`);
  if (kind === 'edge' || kind === 'centre') {
    // On the very pixels of the box's border: just inside the place where it begins or ends.
    const line = Math.round(at * z) + (side > 0 ? -0.5 : 0.5);
    const [start, end] = [Math.round(from * z) - BEYOND, Math.round(to * z) + BEYOND];
    return `M${p(line, start)}L${p(line, end)}`;
  }
  // An arrow with two heads, from one box to the next or along the side of a box.
  const [a, b] = [Math.round(from * z) + 1, Math.round(to * z) - 1];
  const off = Math.round(at * z) + 0.5 + (kind === 'size' ? 10 * side : 0);
  const tip = Math.min(4, (b - a) / 3);
  const heads = `M${p(a + tip, off - tip)}L${p(a, off)}L${p(a + tip, off + tip)}M${p(b - tip, off - tip)}L${p(b, off)}L${p(b - tip, off + tip)}`;
  if (kind === 'gap') return `M${p(a, off)}L${p(b, off)}${heads}`;
  // "The same size": an equals sign in the middle of the arrow.
  const m = Math.round((a + b) / 2);
  return `M${p(a, off)}L${p(m - 8, off)}M${p(m + 8, off)}L${p(b, off)}${heads}M${p(m, off)}m-4 -2h8m-8 4h8`;
}

// A text box has no edge one can see. Those that a guide is about show theirs while it is there.
let linedUp = new Set();
function showEdges(guides) {
  const now = new Set(guides.flatMap((g) => g.boxes.map((t) => state.boxes.get(t.id).el)));
  for (const el of linedUp) if (!now.has(el)) el.classList.remove('lined-up');
  for (const el of now) if (!linedUp.has(el)) el.classList.add('lined-up');
  linedUp = now;
}

function draw(guides) {
  showEdges(guides);
  if (!guides.length) { overlay.remove(); return; }
  if (!overlay.isConnected) surface.append(overlay);
  overlay.style.zoom = 1 / state.zoom;
  while (overlay.childElementCount > guides.length) overlay.lastElementChild.remove();
  guides.forEach((guide, i) => {
    const path = overlay.children[i] || overlay.appendChild(document.createElementNS(SVG, 'path'));
    path.setAttribute('class', `guide guide-${guide.kind}`);
    path.setAttribute('d', pathOf(guide));
    for (const key of ['axis', 'at', 'from', 'to']) path.dataset[key] = guide[key];
  });
}

// ---------- lining up without dragging ----------
/** The selected boxes as things to arrange. A group is one thing, with all that is in it,
 *  whether or not its members are selected too. */
function thingsIn(ids) {
  const chosen = new Set([...ids].filter((id) => state.boxes.has(id)));
  return [...chosen]
    .filter((id) => !chosen.has(state.boxes.get(id).box.group))
    .map((id) => ({ ids: [id, ...membersOf(id)], rect: rectOf(state.boxes.get(id)) }));
}

function moveTo(things, places) {
  const moved = new Set();
  things.forEach(({ ids, rect }, i) => {
    const dx = Math.max(0, places[i].x) - rect.x;
    const dy = Math.max(TOP_GAP, places[i].y) - rect.y;
    if (!dx && !dy) return;
    for (const id of ids) {
      const record = state.boxes.get(id);
      record.box.x += dx;
      record.box.y += dy;
      place(record);
      moved.add(id);
    }
  });
  if (!moved.size) return;
  settle('move', moved);
  changed('Align');
}

/** Line boxes up: 'left', 'centre', 'right', 'top', 'middle' or 'bottom'. */
export function alignBoxes(ids, how) {
  const things = thingsIn(ids);
  if (things.length > 1) moveTo(things, aligned(things.map((t) => t.rect), how));
}

/** Put the same space between boxes, across ('x') or down ('y'). */
export function spaceEvenly(ids, axis) {
  const things = thingsIn(ids);
  if (things.length > 2) moveTo(things, spaced(things.map((t) => t.rect), axis));
}

const ALIGN = [
  ['Align left edges', 'left'], ['Align centres', 'centre'], ['Align right edges', 'right'],
  ['Align tops', 'top'], ['Align middles', 'middle'], ['Align bottoms', 'bottom'],
];
selectionParts.push((ids) => {
  const count = thingsIn(ids).length;
  if (count < 2) return [];
  const items = ALIGN.map(([label, how]) => ({ label, action: () => { alignBoxes(ids, how); announce('Lined up'); } }));
  if (count > 2) {
    items.push(
      { label: 'Space evenly across', action: () => { spaceEvenly(ids, 'x'); announce('Spaced evenly'); } },
      { label: 'Space evenly down', action: () => { spaceEvenly(ids, 'y'); announce('Spaced evenly'); } },
    );
  }
  return items;
});

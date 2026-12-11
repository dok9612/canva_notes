// Dragging pages and folders around in the tree. A line shows where the row will land; a
// highlighted folder means "into it". Escape, or letting go away from the list, changes
// nothing. (A finger scrolls the list instead. The menus can move things just as well.)
import { clamp } from '../util.js';
import { canMoveInto, folderOf, sameNode } from './ids.js';
import { make } from './dom.js';

const START = 5;    // px the pointer travels before a press becomes a drag
const SPRING = 600; // ms over a closed folder before it opens
const EDGE = 36;    // px from the top and bottom of the list where it starts to scroll
const SPEED = 15;   // px a second, for every px past that line
const AWAY = 48;    // px beside the list where letting go no longer counts

/**
 * @param {{
 *   nav: HTMLElement, list: HTMLElement,
 *   rowOf: (el: Element) => object|undefined, rowFor: (folder: string) => object|undefined,
 *   childrenOf: (folder: string) => object[], canDrag: () => boolean,
 *   peek: (row: object) => void,
 *   drop: (node: object, folder: string, index?: number) => void, ended: () => void,
 * }} tree `peek` shows what is in a closed folder; `ended` closes it again.
 */
export function enableDrag({ nav, list, rowOf, rowFor, childrenOf, canDrag, peek, drop, ended }) {
  let press = null; // the button went down on a row: { row, pointerId, x, y, over }
  let drag = null;  // and has moved: { row, node, index, ghost, x, y, scrolled, time, target, frame, spring }

  const line = make('div', 'drop-line');
  line.hidden = true;
  nav.append(line);

  // ---------- where would it land? ----------
  // A target is { folder, index } with, to show it, { y, left } for the line or { into: row }.
  const textLeft = (row) => row.label.getBoundingClientRect().left;
  /** What a folder holds besides the row being dragged. */
  const others = (folder) => childrenOf(folder).filter((n) => !sameNode(n, drag.node));

  function into(row) {
    const folder = row.node.id;
    if (folder === folderOf(drag.node.id) || !canMoveInto(drag.node, folder)) return null;
    return { folder, into: row };
  }

  function at(folder, index, y, left) {
    if (!canMoveInto(drag.node, folder)) return null;
    // Back where it came from: nothing to show and nothing to do.
    if (folder === folderOf(drag.node.id) && index === drag.index) return null;
    return { folder, index, y, left };
  }

  function before(row) {
    const folder = folderOf(row.node.id);
    return at(folder, others(folder).findIndex((n) => sameNode(n, row.node)), row.line.getBoundingClientRect().top, textLeft(row));
  }

  function after(row, x) {
    // Below the last row of a folder, how far left the pointer is says whether the row stays
    // in that folder or goes below it.
    for (let folder = folderOf(row.node.id); folder && x < textLeft(row) - 4; folder = folderOf(row.node.id)) {
      if (!sameNode(childrenOf(folder).at(-1), row.node)) break;
      row = rowFor(folder);
    }
    if (sameNode(row.node, drag.node)) return null;
    const folder = folderOf(row.node.id);
    return at(folder, others(folder).findIndex((n) => sameNode(n, row.node)) + 1, row.el.getBoundingClientRect().bottom, textLeft(row));
  }

  function targetAt(x, y) {
    const view = nav.getBoundingClientRect();
    if (x < view.left - AWAY || x > view.right + AWAY) return null;
    const spot = document.elementFromPoint(clamp(x, view.left + 2, view.left + nav.clientWidth - 2), clamp(y, view.top + 1, view.bottom - 1));
    const row = rowOf(spot);
    if (!row) {
      const group = spot?.closest('.folder-children'); // "No pages here yet"
      if (group) return into(rowOf(group.previousElementSibling));
      // Below everything: the end of the top level.
      return at('', others('').length, list.getBoundingClientRect().bottom, textLeft(rowOf(list.firstElementChild.firstElementChild)));
    }
    // Over its own row it can still move out of a folder it is the last one in.
    if (sameNode(row.node, drag.node)) return after(row, x);
    const r = row.line.getBoundingClientRect();
    const part = (y - r.top) / r.height;
    if (!row.group) return part < 0.5 ? before(row) : after(row, x);
    // A folder's row has three parts: above it, into it, and below it. Below an open folder
    // is the first place inside it.
    if (part < 0.25) return before(row);
    const open = !row.group.hidden;
    if (part <= 0.75 || (open && !childrenOf(row.node.id).length)) return into(row);
    if (!open) return after(row, x);
    return at(row.node.id, 0, r.bottom, textLeft(rowOf(row.group.firstElementChild.firstElementChild)));
  }

  // ---------- showing it ----------
  function show(target) {
    const was = drag.target;
    drag.target = target;
    if (was?.into !== target?.into) {
      was?.into?.line.classList.remove('drop-into');
      target?.into?.line.classList.add('drop-into');
      clearTimeout(drag.spring);
      // Waiting over a closed folder opens it.
      if (target?.into?.group.hidden) drag.spring = setTimeout(() => { peek(target.into); update(); }, SPRING);
    }
    line.hidden = target?.y === undefined;
    if (!line.hidden) {
      const view = nav.getBoundingClientRect();
      line.style.top = `${target.y - view.top + nav.scrollTop}px`;
      line.style.left = `${target.left - view.left}px`;
    }
  }

  function update() {
    drag.ghost.style.translate = `${drag.x + 14}px ${drag.y + 10}px`;
    drag.scrolled = nav.scrollTop;
    show(targetAt(drag.x, drag.y));
  }

  // Near the top or bottom of the list it scrolls, faster the closer the pointer is. However
  // it was scrolled (a wheel works too), there are other rows under the pointer then.
  function scroll(now) {
    const view = nav.getBoundingClientRect();
    const up = clamp(view.top + EDGE - drag.y, 0, EDGE);
    const down = clamp(drag.y - view.bottom + EDGE, 0, EDGE);
    const by = Math.ceil((up || down) * SPEED * clamp(now - drag.time, 0, 100) / 1000);
    nav.scrollTop += up ? -by : by;
    if (nav.scrollTop !== drag.scrolled) update();
    nextFrame(now);
  }
  function nextFrame(now) {
    drag.time = now;
    drag.frame = requestAnimationFrame(scroll);
  }

  // ---------- the drag itself ----------
  function start() {
    const { row } = press;
    const { node } = row;
    const index = childrenOf(folderOf(node.id)).findIndex((n) => sameNode(n, node));
    drag = { row, node, index, ghost: make('div', 'drag-ghost', node.name), x: press.x, y: press.y, scrolled: nav.scrollTop, target: null };
    document.body.append(drag.ghost);
    // From here on every move comes to the list, also over an embedded file or outside the window.
    list.setPointerCapture(press.pointerId);
    row.el.classList.add('dragged');
    document.documentElement.classList.add('dragging-row');
    nextFrame(performance.now());
  }

  function stop(commit) {
    if (!drag) return;
    const { node, row, target, ghost, frame, spring } = drag;
    show(null);
    clearTimeout(spring);
    cancelAnimationFrame(frame);
    ghost.remove();
    row.el.classList.remove('dragged');
    document.documentElement.classList.remove('dragging-row');
    drag = null;
    if (press) press.over = true;
    if (commit && target) drop(node, target.folder, target.index);
    ended();
  }

  function onMove(e) {
    if (e.pointerId !== press?.pointerId || press.over) return;
    if (!drag && Math.hypot(e.clientX - press.x, e.clientY - press.y) < START) return;
    if (!drag) start();
    drag.x = e.clientX;
    drag.y = e.clientY;
    update();
  }

  // The click that follows a drag is not a click on the row.
  function swallowClick() {
    const swallow = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };
    window.addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', swallow, true), 0);
  }

  function release(e) {
    if (e.pointerId !== press?.pointerId) return;
    stop(e.type === 'pointerup');
    if (press.over) swallowClick();
    press = null;
    for (const [type, fn, options] of listeners) window.removeEventListener(type, fn, options);
  }

  function onKey(e) {
    if (e.key !== 'Escape' || !drag) return;
    e.preventDefault();
    e.stopImmediatePropagation(); // this Escape is spent
    stop(false);
  }

  const listeners = [['pointermove', onMove], ['pointerup', release], ['pointercancel', release], ['keydown', onKey, true]];

  list.addEventListener('pointerdown', (e) => {
    if (press || e.button !== 0 || e.pointerType === 'touch' || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const row = rowOf(e.target);
    if (!row?.main.contains(e.target) || !canDrag()) return;
    press = { row, pointerId: e.pointerId, x: e.clientX, y: e.clientY, over: false };
    for (const [type, fn, options] of listeners) window.addEventListener(type, fn, options);
  });
  // The browser's own dragging of links would get in the way.
  list.addEventListener('dragstart', (e) => e.preventDefault());

  return { active: () => Boolean(drag) };
}

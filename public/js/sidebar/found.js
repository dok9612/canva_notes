// Showing a place on the page: a box is brought into view and flashes once, and the text
// that was searched for is marked in it.
import { on, scroller, state, surface } from '../core.js';
import { fitNow } from '../canvas.js';
import { textPattern } from './ids.js';
import { isShown } from './dom.js';

const ROOM = 44; // px kept free around it; the bar of a box sits above the box

// Marked with a highlight rather than with elements: the note itself stays untouched.
const marks = globalThis.CSS?.highlights;
// The place to go to is in a group that is folded up. It waits here until that is opened.
let folded = null;
export function clearFound() { marks?.delete('found'); folded = null; }
on('page', clearFound);
on('change', () => { if (folded && isShown(state.boxes.get(folded.id)?.el)) focusBox(folded.id, folded); });

/** Where some text stands in an element, as ranges. It may run on from one element to the next. */
function findText(root, text) {
  const nodes = [];
  let all = '';
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    nodes.push({ node: walker.currentNode, start: all.length });
    all += walker.currentNode.data;
  }
  return [...all.matchAll(textPattern(text))].map((m) => {
    const last = m.index + m[0].length - 1;
    const from = nodes.findLast(({ start }) => start <= m.index);
    const to = nodes.findLast(({ start }) => start <= last);
    const range = new Range();
    range.setStart(from.node, m.index - from.start);
    range.setEnd(to.node, last - to.start + 1);
    return range;
  });
}

/** How far to scroll so that a stretch is in view: not at all if it is, else to the middle. */
function distance(from, to, start, end) {
  if (from >= start && to <= end) return 0;
  return to - from < end - start ? (from + to - start - end) / 2 : from - start;
}

function bringIntoView(el, spot) {
  fitNow(); // a page that just opened may not be as large as it is going to be
  const view = scroller.getBoundingClientRect();
  const box = el.getBoundingClientRect();
  // The whole box if it fits, else the place in it.
  const tall = spot && box.height > view.height - 2 * ROOM ? spot : box;
  const wide = spot && box.width > view.width - 2 * ROOM ? spot : box;
  scroller.scrollBy(
    distance(wide.left, wide.right, view.left + ROOM, view.right - ROOM),
    distance(tall.top, tall.bottom, view.top + ROOM, view.bottom - ROOM),
  );
}

surface.addEventListener('animationend', (e) => { if (e.animationName === 'ring') e.target.classList.remove('found'); });

/**
 * Go to a box on the open page. With `text`, go to the place where that text appears in it
 * (for the nth time, counted from 0) and mark it everywhere in the box.
 * @returns {boolean} whether there is such a box
 */
export function focusBox(id, { text = '', nth = 0 } = {}) {
  const target = state.boxes.get(id);
  // A box in a group that is folded up cannot be seen: show the group, and the box once that is
  // opened. (Opening it here would change the page.)
  const isInside = target && !isShown(target.el);
  const record = isInside ? state.boxes.get(target.box.group) : target;
  if (!record) return false;
  const { el } = record;

  clearFound();
  if (isInside) folded = { id, text, nth };
  const body = el.querySelector('.box-body');
  let places = text && body ? findText(body, text) : [];
  if (text && !places.length) places = findText(el, text); // the title of a group is in its bar
  if (places.length && marks) marks.set('found', new Highlight(...places));
  surface.querySelector('.box.found')?.classList.remove('found');
  bringIntoView(el, places[Math.min(nth, places.length - 1)]?.getBoundingClientRect());
  el.classList.add('found'); // it lights up for a moment (select.css), also the second time
  (el.querySelector(isInside ? '.group-fold' : '.md') || el.querySelector('.box-handle') || el).focus({ preventScroll: true });
  return true;
}

// On a narrow screen the page list is a drawer: off screen until it is asked for, with the
// menu button, or a swipe to the right.
import { on, scroller, state } from '../core.js';
import { commitEditing } from '../editor.js';
import { iconButton, onWayOut } from './input.js';

// The same condition is in css/mobile.css. It includes phones held sideways, but not a
// tablet that has little height left because its keyboard is open.
export const narrow = matchMedia('(max-width: 767.98px), (max-height: 540px) and (max-width: 960px) and (pointer: coarse)');

const app = document.querySelector('.app');
const sidebar = document.querySelector('.sidebar');
const main = document.querySelector('.main');
sidebar.id ||= 'sidebar';

const toggle = iconButton('icon-btn drawer-toggle', 'Pages', 'M4 6h16M4 12h16M4 18h16');
toggle.setAttribute('aria-controls', sidebar.id);
document.querySelector('.topbar').prepend(toggle);

const shut = iconButton('icon-btn drawer-close', 'Close the page list', 'M6 6l12 12M18 6L6 18');
sidebar.querySelector('.sidebar-head').prepend(shut);

const backdrop = document.createElement('div');
backdrop.className = 'drawer-backdrop';
app.append(backdrop);

let open = false;
let stopWatching = () => {};

/** Bring the page in line. What is off screen or behind the drawer cannot have the focus. */
function draw() {
  app.classList.toggle('drawer-open', open);
  sidebar.inert = narrow.matches && !open;
  main.inert = open;
  toggle.setAttribute('aria-expanded', String(open));
  if (open) { sidebar.setAttribute('role', 'dialog'); sidebar.setAttribute('aria-modal', 'true'); }
  else { sidebar.removeAttribute('role'); sidebar.removeAttribute('aria-modal'); }
}

function openDrawer() {
  if (open || !narrow.matches) return;
  commitEditing();
  open = true;
  draw();
  stopWatching = onWayOut(() => closeDrawer());
  // Not the search field: that would bring up the keyboard over the list.
  const here = sidebar.querySelector('[aria-current="page"]');
  here?.scrollIntoView({ block: 'nearest' });
  (here || shut).focus({ preventScroll: true });
}

function closeDrawer(focus = toggle) {
  if (!open) return;
  open = false;
  stopWatching();
  const inside = sidebar.contains(document.activeElement);
  draw();
  if (inside || document.activeElement === document.body) focus.focus({ preventScroll: true });
}

toggle.addEventListener('click', openDrawer);
shut.addEventListener('click', () => closeDrawer());
backdrop.addEventListener('click', () => closeDrawer());
on('page', () => closeDrawer(scroller));
narrow.addEventListener('change', () => {
  if (open && !narrow.matches) closeDrawer(scroller);
  draw();
});
draw();

// Choosing a page closes the drawer, also the page that is open already. An action from a
// menu in the list may go on in the page ("Rename" puts the cursor in the title), which
// cannot take the focus while it is behind the drawer: let it, and see where the focus went.
sidebar.addEventListener('click', (e) => {
  if (!open) return;
  const plain = !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey);
  if (plain && e.target.closest('a[href^="#/page/"]')) { closeDrawer(scroller); return; }
  if (!e.target.closest('.menu-pop button')) return;
  main.inert = false;
  setTimeout(() => {
    if (main.contains(document.activeElement)) closeDrawer();
    else draw();
  });
}, true);

// ---------- swiping ----------
// To open, a swipe starts a little way in from the edge: at the edge itself it means "back"
// to the phone. And only where the canvas cannot scroll any further that way.
const SWIPE = 48;
const START = { from: 24, to: 120 };
const SCROLLS = '.topbar, .box-handle, .box-resize, .box-side, pre, .table-wrap, .math-block, input';
let swipe = null;

app.addEventListener('touchstart', (e) => {
  swipe = null;
  if (!narrow.matches || e.touches.length > 1) return;
  const { clientX: x, clientY: y } = e.touches[0];
  const opens = main.contains(e.target) && x > START.from && x < START.to
    && scroller.scrollLeft <= 0 && !state.editing && !e.target.closest(SCROLLS);
  if (open || opens) swipe = { x, y };
}, { passive: true });

app.addEventListener('touchmove', (e) => {
  if (!swipe) return;
  if (e.touches.length > 1 || state.busy) { swipe = null; return; }
  const dx = e.touches[0].clientX - swipe.x;
  const dy = Math.abs(e.touches[0].clientY - swipe.y);
  if (dy > SWIPE / 2 && dy > Math.abs(dx)) { swipe = null; return; } // it scrolls
  if (Math.abs(dx) < SWIPE || Math.abs(dx) < dy * 2) return;
  swipe = null;
  if (dx > 0) openDrawer();
  else closeDrawer();
}, { passive: true });

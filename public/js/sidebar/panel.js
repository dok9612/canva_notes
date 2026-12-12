// The sidebar as a panel: how wide it is, and hiding it. Both are remembered in this
// browser (early.js puts them back when the page loads). Only where the sidebar stands
// beside the page: on a phone it is a drawer, with a button of its own (css/mobile.css).
import { $, announce, clamp } from '../core.js';
import { CMD, isCommand, isKey } from './keys.js';
import { isShown } from './dom.js';

const KEY = 'canvas-notes:sidebar';
const WIDTH = Math.round(16.6667 * parseFloat(getComputedStyle(document.documentElement).fontSize)); // as in sidebar.css: 250, or more with larger text
const MIN = 190;
const STEP = 16;   // one press of an arrow key

const root = document.documentElement;
const sidebar = $('sidebar');
const edge = $('sidebar-edge');
const button = $('toggle-sidebar');
// Whether the sidebar stands beside the page. css/sidebar.css decides; only there it has its button.
const beside = () => isShown(button);
// Where it is a drawer, js/touch/ opens and closes it, with buttons of its own.
const drawerOpen = () => Boolean(document.querySelector('.app.drawer-open'));
const moveDrawer = (open) => document.querySelector(open ? '.drawer-toggle' : '.drawer-close')?.click();

let saved = { width: WIDTH, hidden: false };
try { saved = { ...saved, ...JSON.parse(localStorage.getItem(KEY)) }; } catch { /* nothing remembered */ }
function remember(change) {
  saved = { ...saved, ...change };
  try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch { /* private mode: not remembered */ }
}

// ---------- width ----------
const widest = () => Math.max(MIN, Math.min(560, Math.round(innerWidth * 0.6))); // the same limits are in css/sidebar.css

function setWidth(width) {
  const w = clamp(Math.round(width), MIN, widest());
  root.style.setProperty('--sidebar-width', `${w}px`);
  describe();
  return w;
}
function describe() {
  if (!isShown(sidebar)) return;
  edge.setAttribute('aria-valuemin', String(MIN));
  edge.setAttribute('aria-valuemax', String(widest()));
  edge.setAttribute('aria-valuenow', String(sidebar.offsetWidth));
}

let drag = null; // { pointerId, x, width, moved } while the edge is being dragged
function endDrag(keep) {
  if (!drag) return;
  const { moved } = drag;
  drag = null;
  root.classList.remove('resizing-sidebar');
  if (!moved) return;
  if (keep) remember({ width: sidebar.offsetWidth }); else setWidth(saved.width);
}
edge.addEventListener('pointerdown', (e) => {
  if (drag || e.button !== 0) return;
  edge.setPointerCapture(e.pointerId);
  drag = { pointerId: e.pointerId, x: e.clientX, width: sidebar.offsetWidth, moved: false };
});
edge.addEventListener('pointermove', (e) => {
  if (e.pointerId !== drag?.pointerId || (!drag.moved && Math.abs(e.clientX - drag.x) < 3)) return;
  drag.moved = true;
  root.classList.add('resizing-sidebar');
  setWidth(drag.width + e.clientX - drag.x);
});
edge.addEventListener('pointerup', (e) => { if (e.pointerId === drag?.pointerId) endDrag(true); });
edge.addEventListener('lostpointercapture', (e) => { if (e.pointerId === drag?.pointerId) endDrag(false); });
// For a double-click and Enter: room for the longest name, or else the usual width.
function fitting() {
  const cut = [...sidebar.querySelectorAll('.page-link, .folder-toggle')].map((el) => el.scrollWidth - el.clientWidth);
  const more = Math.max(0, ...cut);
  return more && sidebar.offsetWidth === WIDTH ? WIDTH + more + 1 : WIDTH; // these sizes are rounded, so one to spare
}
edge.addEventListener('dblclick', () => remember({ width: setWidth(fitting()) }));
edge.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'Escape' && drag) { e.preventDefault(); endDrag(false); return; }
  const now = sidebar.offsetWidth;
  const next = { ArrowLeft: now - STEP, ArrowRight: now + STEP, Home: MIN, End: widest(), Enter: fitting() }[e.key];
  if (next === undefined) return;
  e.preventDefault();
  remember({ width: setWidth(next) });
});

window.addEventListener('resize', describe);

// ---------- hiding ----------
function show(shown) {
  root.classList.toggle('sidebar-hidden', !shown);
  button.setAttribute('aria-expanded', String(shown));
  const label = shown ? 'Hide the sidebar' : 'Show the sidebar';
  button.setAttribute('aria-label', label);
  button.title = `${label} (${CMD}+\\)`;
  describe();
}
show(!saved.hidden);

function toggleSidebar() {
  if (!beside()) { moveDrawer(!drawerOpen()); return; }
  const hidden = isShown(sidebar);
  // The keyboard must not be left inside something that is gone.
  if (hidden && sidebar.contains(document.activeElement)) button.focus();
  show(!hidden);
  remember({ hidden });
  announce(hidden ? 'Sidebar hidden' : 'Sidebar shown');
}
button.addEventListener('click', toggleSidebar);
document.addEventListener('keydown', (e) => {
  if (!isCommand(e) || !isKey(e, '\\', 'Backslash')) return;
  e.preventDefault();
  toggleSidebar();
});

let drawn = false; // the drawer was opened by peekSidebar()
/** Make sure the sidebar can be seen, without remembering it as shown. */
export function peekSidebar() {
  if (beside()) { show(true); return; }
  drawn = !drawerOpen();
  moveDrawer(true);
}
/** Back to how it was before peekSidebar(). */
export function endPeek() {
  if (beside()) show(!saved.hidden);
  else if (drawn) moveDrawer(false);
  drawn = false;
}

// The sidebar as a panel: how wide it is, and hiding it. Both are remembered in this
// browser (early.js puts them back when the page loads). Only where the sidebar stands
// beside the page: on a phone it is a drawer, with a button of its own (css/mobile.css).
import { $, announce, clamp } from '../core.js';
import { MAC, isCommand, isKey } from './keys.js';
import { isShown } from './dom.js';

const KEY = 'canvas-notes:sidebar';
const WIDTH = 250; // as in app.css
const MIN = 190;
const STEP = 16;   // one press of an arrow key

const root = document.documentElement;
const sidebar = $('sidebar');
const edge = $('sidebar-edge');
const button = $('toggle-sidebar');
// The opposite of the condition for the drawer. The same one is in css/sidebar.css.
const beside = matchMedia('(min-width: 768px) and (not ((max-height: 540px) and (pointer: coarse)))');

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
  edge.setAttribute('aria-valuemin', String(MIN));
  edge.setAttribute('aria-valuemax', String(widest()));
  edge.setAttribute('aria-valuenow', String(sidebar.offsetWidth));
}
edge.addEventListener('focus', describe);

let drag = null; // { x, width, moved } while the edge is being dragged
function endDrag(keep) {
  if (!drag) return;
  const { moved } = drag;
  drag = null;
  root.classList.remove('resizing-sidebar');
  if (!moved) return;
  if (keep) remember({ width: sidebar.offsetWidth }); else setWidth(saved.width);
}
edge.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  edge.setPointerCapture(e.pointerId);
  drag = { x: e.clientX, width: sidebar.offsetWidth, moved: false };
});
edge.addEventListener('pointermove', (e) => {
  if (!drag || (!drag.moved && Math.abs(e.clientX - drag.x) < 3)) return;
  drag.moved = true;
  root.classList.add('resizing-sidebar');
  setWidth(drag.width + e.clientX - drag.x);
});
edge.addEventListener('pointerup', () => endDrag(true));
edge.addEventListener('lostpointercapture', () => endDrag(false));
edge.addEventListener('dblclick', () => remember({ width: setWidth(WIDTH) }));
edge.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'Escape' && drag) { e.preventDefault(); endDrag(false); return; }
  const now = sidebar.offsetWidth;
  const next = { ArrowLeft: now - STEP, ArrowRight: now + STEP, Home: MIN, End: widest(), Enter: WIDTH }[e.key];
  if (next === undefined) return;
  e.preventDefault();
  remember({ width: setWidth(next) });
});

// ---------- hiding ----------
function show(shown) {
  root.classList.toggle('sidebar-hidden', !shown);
  button.setAttribute('aria-expanded', String(shown));
  const label = shown ? 'Hide the sidebar' : 'Show the sidebar';
  button.setAttribute('aria-label', label);
  button.title = `${label} (${MAC ? 'Cmd' : 'Ctrl'}+\\)`;
}
show(!saved.hidden);

function toggleSidebar() {
  if (!beside.matches) { document.querySelector('.drawer-toggle')?.click(); return; }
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

/** Make sure the sidebar can be seen, without remembering it as shown. */
export function peekSidebar() {
  if (beside.matches) show(true);
  else if (getComputedStyle(sidebar).visibility === 'hidden') document.querySelector('.drawer-toggle')?.click();
}
/** Back to how it was before peekSidebar(). */
export function endPeek() { show(!saved.hidden); }

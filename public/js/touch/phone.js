// Fitting in with the phone around the app: the colour of the bar with the clock, and going
// on with the last page when the app is opened from the home screen.
import { on, state } from '../core.js';
import { memory } from './input.js';

const root = document.documentElement;
const installed = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

// An installed app on an iPhone draws under the clock, whose digits are always white.
root.classList.toggle('ios-installed', navigator.standalone === true);

// ---------- the colour around the page ----------
// index.html has one for a dark and one for a light phone. The app has a theme of its own.
const metas = [...document.querySelectorAll('meta[name="theme-color"]')].map((meta) => ({ meta, own: meta.content }));
const COLOR = { dark: '#1f1f1e', light: '#ffffff' };
function showTheme({ theme }) {
  for (const { meta, own } of metas) meta.content = COLOR[theme] || own;
}
showTheme(root.dataset);
on('settings', showTheme);

// ---------- the last page ----------
const rememberPage = () => { if (state.current) memory.set('last-page', state.current); };
on('page', rememberPage);
document.addEventListener('visibilitychange', rememberPage); // it may have a new name by now

// From the home screen the app opens without an address. pages.js then goes to the first
// page; send it to the last one instead, if that still exists.
const last = memory.get('last-page');
if (!location.hash && last && (installed || matchMedia('(pointer: coarse)').matches)) {
  window.addEventListener('hashchange', () => {
    if (!state.current && state.pages.includes(last)) history.replaceState(null, '', `#/page/${encodeURIComponent(last)}`);
  }, { capture: true, once: true });
}

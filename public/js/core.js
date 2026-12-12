// Shared by every part of the app: the page's fixed elements, the state, the messages to
// the person, and the events that let modules hear about each other.
export * from './util.js';

export const $ = (id) => document.getElementById(id);
export const scroller = $('scroller');
export const surface = $('surface');
export const titleInput = $('page-title');
export const statusEl = $('save-status');
const liveEl = $('live');
const toastEl = $('toast');

export const state = {
  pages: [],
  current: null,    // the id of the open page
  rev: '',          // the version of it this window last read or wrote
  boxes: new Map(), // id -> record { box, el, body, … }, in file order
  selected: new Set(), // ids of the selected boxes (select.js)
  editing: null,    // the id of the box being edited
  dirty: false,
  saved: '',
  busy: false,      // a drag or resize is in progress
  zoom: 1,          // the canvas zoom: one canvas unit is this many pixels on screen
};

// ---------- events between modules ----------
// 'change'   { label }  the person changed something on the page (already marked for saving)
// 'mount'    record     a box was put on the canvas
// 'paint'    record     a box's data changed: bring its look in line
// 'unmount'  record     a box was taken off the canvas
// 'edited'   { box, byKey }  a box's text or a group's title was closed; byKey: with Escape or Enter
// 'copied'   ids        boxes were duplicated: these are the copies
// 'adjust'              the page changed by itself (a group grew with a note): no step for undo
// 'page'     { name }   a page was opened (its boxes are mounted)
// 'renamed'  { from, to }  the open page has a new id: it was renamed or moved (state.current is the new one)
// 'external' Set<id>    these boxes of the open page were changed, added or deleted elsewhere
// 'settings' settings   settings were loaded or changed
// 'zoom'     z          the canvas zoom changed
// 'select'   Set<id>    the selection changed (state.selected)
const handlers = new Map();
export function on(name, fn) {
  if (!handlers.has(name)) handlers.set(name, []);
  handlers.get(name).push(fn);
}
export function emit(name, detail) {
  for (const fn of handlers.get(name) || []) fn(detail);
}

// ---------- messages ----------
let liveTimer;
/** Tell screen readers what just happened. */
export function announce(message) {
  liveEl.textContent = message;
  clearTimeout(liveTimer);
  liveTimer = setTimeout(() => { liveEl.textContent = ''; }, 1500);
}

let toastTimer;
function hideToast(after) {
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    if (toastEl.matches(':hover, :focus-within')) hideToast(1000); // not while someone is at it
    else toastEl.hidden = true;
  }, after);
}
/** A short message at the bottom, with at most one button: { label, run }. Returns a function
 *  that takes this message away, if it is still there. */
export function toast(message, action) {
  const text = document.createTextNode(message);
  toastEl.replaceChildren(text);
  if (action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn';
    button.textContent = action.label;
    button.addEventListener('click', () => { toastEl.hidden = true; action.run(); });
    toastEl.append(button);
  }
  toastEl.hidden = false;
  hideToast(action ? 8000 : 5000);
  return () => { if (text.isConnected) toastEl.hidden = true; };
}

/** Ask before something that is hard to take back. Resolves to true or false. */
export function confirmDialog({ title, text, ok }) {
  const dialog = $('confirm');
  $('confirm-title').textContent = title;
  $('confirm-text').textContent = text;
  $('confirm-ok').textContent = ok;
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => {
      const value = dialog.returnValue;
      dialog.returnValue = '';
      resolve(value === 'ok');
    }, { once: true });
  });
}

/** Click-outside for browsers without <dialog closedby>. Tests the pointer position,
 *  and needs press and release outside so a text-selection drag does not dismiss. */
export function closeOnOutsideClick(dialog) {
  if ('closedBy' in HTMLDialogElement.prototype) return;
  const outside = (e) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let pressedOutside = false;
  dialog.addEventListener('pointerdown', (e) => { pressedOutside = outside(e); });
  dialog.addEventListener('pointerup', (e) => { if (pressedOutside && outside(e)) dialog.close(); });
}
document.querySelectorAll('dialog[closedby="any"]').forEach(closeOnOutsideClick);

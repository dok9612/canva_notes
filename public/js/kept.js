// Copies of pages that are not with the server yet, kept in this browser. A copy is written
// before anything is sent and goes away once it has arrived, so after a crash, a reload or an
// afternoon without a connection the changes are still there. Every window has copies of its
// own. The ones of a window that is gone are taken over by the next window that finds them.
import { $, newId } from './core.js';
import { pack, unpack } from './draft.js';

const PREFIX = 'canvas-notes:kept:';
const ANSWER = 300; // how long the other windows have to say that they are there (ms)
const UNASKED = 60000; // in a browser where they cannot be asked: the age of a copy that is nobody's

const me = newId();
let count = 0;

// Another notes folder may be served at this address tomorrow, with pages of the same names.
const vault = () => $('vault-path').textContent;

// ---------- writing copies ----------
/**
 * Keep a copy of a draft. With `left`, this window is closing and another one may take the
 * copy at once. Returns false if the browser has no room, or does not let pages store things.
 */
export function keep(draft, left = false) {
  draft.key ||= `${PREFIX}${me}:${count += 1}`;
  const copy = { vault: vault(), time: Date.now(), left, ...pack(draft) };
  // The versions that may have arrived only help to merge without a needless second copy of
  // a note. They are the first to go when there is no room.
  for (const own of [copy.own, copy.own.slice(-1), []]) {
    try {
      localStorage.setItem(draft.key, JSON.stringify({ ...copy, own }));
      dropOld(draft);
      draft.kept = true;
      return true;
    } catch { /* too large, or not allowed */ }
  }
  draft.kept = false;
  return false;
}

// The copy that a draft was made from, left by an earlier window.
function dropOld(draft) {
  if (!draft.oldKey) return;
  try { localStorage.removeItem(draft.oldKey); } catch { /* it stays */ }
  draft.oldKey = null;
}

/** It is saved: the copy can go. */
export function letGo(draft) {
  dropOld(draft);
  if (!draft.key) return;
  try { localStorage.removeItem(draft.key); } catch { /* it stays */ }
  draft.key = null;
  draft.kept = undefined; // neither kept nor without room: there is nothing to keep
}

// ---------- copies of windows that are gone ----------
const channel = 'BroadcastChannel' in window ? new BroadcastChannel('canvas-notes') : null;
const here = new Set(); // the windows that answered
channel?.addEventListener('message', ({ data }) => {
  if (data?.ask) channel.postMessage({ here: me });
  else if (data?.here) here.add(data.here);
});

function readCopy(key) {
  try {
    const copy = JSON.parse(localStorage.getItem(key));
    return copy?.vault === vault() && { ...copy, key, window: key.slice(PREFIX.length).split(':')[0] };
  } catch { return null; } // not one of ours
}
function othersCopies() {
  let keys = [];
  try { keys = Object.keys(localStorage); } catch { /* not allowed to look */ }
  return keys.filter((key) => key.startsWith(PREFIX) && !key.startsWith(`${PREFIX}${me}:`)).map(readCopy).filter(Boolean);
}

/**
 * Drafts from the copies that no window looks after. To take one that is still being looked
 * after would do no harm, as both windows then save the same page, but it would be for nothing.
 */
export async function leftBehind() {
  let copies = othersCopies();
  if (copies.some((copy) => !copy.left)) {
    here.clear();
    channel?.postMessage({ ask: me });
    await new Promise((resolve) => { setTimeout(resolve, ANSWER); });
    // Look again: meanwhile one may have been saved, or taken by another window.
    const isAlive = (copy) => (channel ? here.has(copy.window) : Date.now() - copy.time < UNASKED);
    copies = othersCopies().filter((copy) => copy.left || !isAlive(copy));
  }
  return copies.map((copy) => {
    const draft = { ...unpack(copy), oldKey: copy.key, since: copy.time };
    keep(draft); // from now on it is this window's
    return draft;
  });
}

/** Call fn when another window of this browser closes before it could save everything. */
export function onLeft(fn) {
  window.addEventListener('storage', ({ key, newValue }) => {
    if (key?.startsWith(PREFIX) && newValue?.includes('"left":true')) fn();
  });
}

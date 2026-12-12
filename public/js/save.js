// Saving. What the person does on the canvas goes into the page's draft (draft.js) shortly
// after the last change, and from there to the server: one version at a time, each with the
// version of the file it was made from. If the file turns out to have changed, the two are
// merged and the result is sent. Until the server has a version, this browser keeps a copy of
// it (kept.js). A page that is left with unsaved changes goes on saving behind the scenes.
import { emit, on, scroller, state, surface, toast } from './core.js';
import { api, moves } from './api.js';
import { movingWith } from './arrange.js';
import { addBox, showBoxes } from './boxes.js';
import { add, arrived, createDraft, isSaved, learn, opened, take, toShow, unanswered, wasShown } from './draft.js';
import { serializeBoxes } from './format.js';
import { keep, leftBehind, letGo } from './kept.js';
import { sessionEnded } from './session.js';
import { showStatus } from './status.js';

const PAUSE = 500;       // a change is saved once nothing else has happened for this long (ms) …
const LATEST = 2500;     // … and while somebody goes on working, at least this often
const PATIENCE = 3000;   // opening another page waits this long for a save, and no longer
const HUNG = 5000;       // a save from before the connection came back has this long to be answered
const PARTING = 60000;   // bytes on their way that can outlive the window: browsers stop at 64 KB
const MAX_ROUNDS = 20;   // merges in a row before a save takes a rest
const GRACE = 1500;      // an interruption shorter than this is not worth a word (ms)

/** What sync.js does for saving: it knows how pages are changed, renamed and deleted elsewhere. */
export const elsewhere = {
  /** async (draft, here) => page: where the page of a draft is now. `here` is what the server
   *  has under its name, or null. Null if the page is gone. */
  locate: async (draft, here) => here,
  /** async (draft, content) => page: the page is gone, so make it again with this content.
   *  Null if there was nothing in it to keep. */
  putBack: async () => null,
  /** (draft, from, to): the page was renamed or moved, not by this window. */
  moved: () => {},
  /** (draft, conflicts): two versions of something had to be kept; tell the person. */
  conflicts: () => {},
};

// ---------- the pages being looked after ----------
// Besides what draft.js puts there, a draft has here:
//   content     the file's text as the server last told it
//   neighbours  the pages there were at that time
//   unsure      it comes from an earlier window: look at the file before sending anything
//   sending     the round trip going on, as a promise; `turn` and `sentAt` belong to it
//   trips       counts the round trips as they begin and end, and the times it got another id:
//               an answer that was asked for before the last of them may be out of date
//   lasting     the version on its way in a request that outlives the window
//   moving      a rename or deletion that this window asked for, as a promise
//   gone        this window deleted the page
//   revived     … but somebody went on writing on it
//   trouble     why the server does not take it, as the person was told
const drafts = new Set(); // the open page's, and those of other pages until they are saved
let open = null;          // the open page's
let touched = false;      // the canvas was changed since the draft last took it in
let live = [];            // the boxes that were on it at that change
let savedHere = false;    // something was saved since the page was opened
let last = null;          // the page on the screen, if it was deleted and no other one has opened yet

export const openDraft = () => open;
/** Whether the page on the screen was deleted, and no other one has opened yet. */
export const isLeftOver = () => Boolean(last);
const boxesNow = () => [...state.boxes.values()].map((record) => record.box);

/** The open page as it would be saved now. */
export const pageText = () => serializeBoxes(boxesNow());

/** Whether the open page has changes that the server does not have yet. */
export const isDirty = () => touched || Boolean(open && !isSaved(open));

/** The pages with changes that the server does not have yet, open or not: their ids. */
export const unsavedPages = () => [...drafts].filter((draft) => !isSaved(draft)).map(({ id }) => id);

/** Stop looking after a page. */
export function drop(draft) {
  drafts.delete(draft);
  letGo(draft);
  if (draft !== open) return;
  noneOpen();
  last = draft;
}
function noneOpen() {
  open = null;
  touched = false;
  clearTimeout(saveTimer);
  clearInterval(handTimer);
  waitingSince = saveTimer = handTimer = 0;
}

// ---------- from the canvas into the draft ----------
let saveTimer = 0;
let waitingSince = 0;

/** The person changed something on the open page: save it soon. */
export function markDirty() {
  if (!open) revive();
  if (!open) return;
  touched = true;
  live = boxesNow();
  waitingSince ||= Date.now();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, Math.min(PAUSE, Math.max(0, waitingSince + LATEST - Date.now())));
  report();
}

// The open page was deleted, but it is still there, as the next one takes its time. It may never
// come: the connection can be gone just then. Who goes on writing on it wants to keep it.
function revive() {
  if (!last || scroller.hidden) return;
  const before = last.next;
  take(last, boxesNow());
  if (last.next === before || isSaved(last)) return;
  open = Object.assign(last, { revived: last.gone, gone: false });
  last = null;
  drafts.add(open);
  state.current = open.id;
}

/** The drafts of pages that something will be added to later: a file that is being uploaded, for
 *  example. Push one, and take it out when that is done. */
export const awaited = [];

/** Put a new box on the page of a draft, whichever page is open by now. `anywhere`: see addBox. */
export function addTo(draft, box, anywhere = false) {
  // The page may have been opened again. But after it was deleted, one with its name is another.
  const now = (!draft.gone && [...drafts].find(({ id }) => id === draft.id)) || draft;
  if (now === open) {
    addBox(box, anywhere);
    markDirty();
    return;
  }
  add(now, box);
  drafts.add(now);
  secure(now);
  flush(now);
}

// The box that a finger or a mouse button is down on. A drag, a click or a selection may come
// of it, so the box has to be there still when it does.
let pressed = '';
window.addEventListener('pointerdown', (e) => { pressed = e.button ? '' : e.target.closest('.box')?.dataset.id; }, true);
for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, () => { pressed = ''; }, true);
// Not every release is heard of: the browser's own menu swallows one, for example.
window.addEventListener('pointermove', (e) => { if (!e.buttons) pressed = ''; }, true);

/** The boxes somebody has in hand: the one they write in, and the ones they are dragging. */
function inHand() {
  const dragged = new Set();
  if (state.busy) {
    const id = surface.querySelector('.dragging')?.closest('[data-id]')?.dataset.id;
    for (const other of state.boxes.has(id) ? movingWith(id) : state.boxes.keys()) dragged.add(other);
  }
  const held = new Set(dragged);
  if (state.boxes.has(pressed)) for (const id of movingWith(pressed)) held.add(id);
  if (state.editing) held.add(state.editing);
  const field = document.activeElement?.closest('.box :is(textarea, [contenteditable="true"], input:not([type="checkbox"]))');
  if (field) held.add(field.closest('.box').dataset.id);
  return { held, dragged };
}

function absorb() {
  if (!touched || !open) return;
  const { dragged } = inHand();
  elsewhere.conflicts(open, take(open, boxesNow(), dragged));
  // Where something is put counts once the drag is over. If it is called off nobody says so,
  // so look again.
  touched = dragged.size > 0;
  if (touched) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, PAUSE);
  }
  secure(open);
}

// ---------- from the draft onto the canvas ----------
let handTimer = 0; // runs while there is news for a box that somebody has in hand

/** Bring the canvas up to date. What somebody has in hand waits until they let go of it. */
function show() {
  if (!open) return;
  absorb();
  clearInterval(handTimer);
  handTimer = 0;
  const { held, dragged } = inHand();
  const live = boxesNow();
  const { boxes, changed, waiting } = toShow(open, live, held);
  if (changed) keepFocus(() => showBoxes(boxes));
  wasShown(open, boxesNow(), dragged);
  if (waiting) {
    const before = [...held].join();
    handTimer = setInterval(() => { if ([...inHand().held].join() !== before) show(); }, 150);
  }
  if (changed) emit('external', differing(live, boxes));
}

// The ids of the boxes that are in one of two lists only: changed, added or deleted.
function differing(a, b) {
  const [inA, inB] = [new Set(a), new Set(b)];
  return new Set([...a.filter((box) => !inB.has(box)), ...b.filter((box) => !inA.has(box))].map((box) => box.id));
}

// A note that changes is drawn anew. If it had the keyboard, it gets it back.
function keepFocus(change) {
  const focused = document.activeElement;
  const id = focused?.closest('.box')?.dataset.id;
  change();
  if (!id || focused.isConnected) return;
  const part = ['box-handle', 'box-resize', 'menu-trigger'].find((name) => focused.classList.contains(name)) || 'md';
  (state.boxes.get(id)?.el.querySelector(`.${part}`) || scroller).focus({ preventScroll: true });
}

// ---------- pages come and go ----------
on('page', () => {
  leave();
  last = null;
  savedHere = false;
  const page = { rev: state.rev, content: state.saved };
  // Changes from before may still be on their way: go on with those.
  const before = [...drafts].find((draft) => draft.id === state.current);
  if (before) { goOn(before, page); return; }
  open = Object.assign(createDraft({ id: state.current, ...page }), { content: page.content, neighbours: state.pages });
  drafts.add(open);
  report();
});

// Another page has opened. Its boxes are on the canvas by now; `live` has the ones before.
function leave() {
  const draft = open;
  if (!draft) return;
  const changes = touched ? take(draft, live) : [];
  noneOpen();
  elsewhere.conflicts(draft, changes);
  secure(draft);
  flush(draft);
}

// A draft from before has changes for the page that is on the canvas now.
function goOn(draft, { rev, content }) {
  if (draft.unsure) {
    elsewhere.conflicts(draft, learn(draft, { rev, content }));
    Object.assign(draft, { content, neighbours: state.pages, unsure: false });
  }
  open = draft;
  opened(draft, boxesNow());
  // The other modules hear of the page as it was read first.
  queueMicrotask(() => { if (open === draft) show(); });
  flush(draft);
}

// pages.js has found out by itself that the open page was renamed somewhere else.
on('renamed', ({ from, to }) => { if (open?.id === from) moveTo(open, to); });

/** The drafts of a page, or of the pages in a folder. */
const draftsOf = (kind, id) => [...new Set([...drafts, ...awaited])]
  .filter((draft) => (kind === 'page' ? draft.id === id : draft.id.startsWith(`${id}/`)));

// A page goes to the trash with everything that was written on it. On a slow connection the
// deletion could overtake the last save, and who takes the page back out would miss that.
// A copy of a page is made from its file too.
for (const [method, kind] of [['remove', 'page'], ['removeFolder', 'folder'], ['duplicate', 'page']]) {
  const send = api[method];
  api[method] = async (id) => {
    await save();
    if (!draftsOf(kind, id).every(isSaved)) throw new Error('Your last changes are not saved yet. Try again in a moment.');
    return send(id);
  };
}

// This window gives a page another name, or deletes it (see api.js). Nothing is sent to the
// page until that is done, and then it goes to the right one.
moves.push(({ kind, id }, answer) => {
  for (const draft of draftsOf(kind, id)) {
    const done = answer.then((to) => {
      if (kind === 'page' && to.name) setId(draft, to.name);
      else if (kind === 'folder' && to.id) setId(draft, to.id + draft.id.slice(id.length));
      else isDeleted(draft);
    }, () => { /* it did not happen */ }).then(() => { if (draft.moving === done) draft.moving = null; });
    draft.moving = done;
  }
});

function isDeleted(draft) {
  if (draft === open) absorb();
  // Something was written on it meanwhile. The save of that finds no page, and makes it again.
  if (draft === open && !isSaved(draft)) { draft.revived = true; return; }
  draft.gone = true;
  drop(draft);
}

/** Remember which page a draft belongs to from now on. */
export function setId(draft, id) {
  draft.id = id;
  draft.trips = (draft.trips || 0) + 1;
  draft.keptVersion = null; // the copy in this browser has the id in it
  secure(draft);
}

function moveTo(draft, to) {
  const from = draft.id;
  if (to === from) return;
  setId(draft, to);
  elsewhere.moved(draft, from, to);
}

let rescuing = false;
let rescueAgain = false;
/** Save what earlier windows of this browser could not. */
export async function rescue() {
  rescueAgain = true;
  if (rescuing) return;
  rescuing = true;
  while (rescueAgain) {
    rescueAgain = false;
    await takeOver();
  }
  rescuing = false;
}
async function takeOver() {
  for (const draft of await leftBehind()) {
    draft.unsure = true;
    drafts.add(draft);
    if (open?.id === draft.id && !isDirty() && !inHand().held.size) {
      const page = { rev: open.rev, content: open.content };
      drop(open);
      goOn(draft, page);
    }
    flush(draft).then(() => {
      if (draft.sent && Date.now() - draft.since > 10000) toast('Changes from last time that were not saved yet are back.');
    });
  }
}

// ---------- to the server ----------
/**
 * Save everything now. Resolves when the server has it, or when that takes long and the
 * changes are kept in this browser: they are then saved behind the scenes. Never fails.
 */
export async function save() {
  clearTimeout(saveTimer);
  waitingSince = 0;
  if (handTimer) show(); else absorb();
  const all = Promise.all([...drafts].map(flush));
  const safe = [...drafts].every((draft) => isSaved(draft) || draft.kept);
  await Promise.race([all, ...(safe ? [new Promise((resolve) => { setTimeout(resolve, PATIENCE); })] : [])]);
}

/** Resolves when no save is on its way to the server. */
export async function savesDone() {
  for (;;) {
    const sending = [...drafts].map((draft) => draft.sending).filter(Boolean);
    if (!sending.length) return;
    await Promise.all(sending);
  }
}

// Have a copy of a draft in this browser, unless all of it is saved.
function secure(draft, left = false) {
  if (isSaved(draft)) return;
  unanswered(draft, draft.next);
  if (draft.kept && draft.keptVersion === draft.next && !left) return;
  draft.keptVersion = draft.next;
  if (!keep(draft, left)) window.addEventListener('beforeunload', askToStay);
}

/** Send what is new in a draft until the server has all of it, or cannot take it for now. */
export async function flush(draft) {
  for (let round = 0; drafts.has(draft) && !isSaved(draft); round += 1) {
    if (round === MAX_ROUNDS) { tryLater(); break; }
    draft.sending ||= send(draft);
    if (!(await draft.sending)) break;
  }
  if (drafts.has(draft) && isSaved(draft)) {
    if (draft === open) letGo(draft); else drop(draft);
  }
  report();
}

// One round trip. True if that moved things on: the server took the newest version, or said
// what the file holds by now. False if the draft has to wait for a better moment.
async function send(draft) {
  const turn = {};
  const isOver = () => draft.turn !== turn; // this window has given up on the request
  Object.assign(draft, { turn, sentAt: Date.now(), trips: (draft.trips || 0) + 1 });
  try {
    await draft.moving;
    if (!drafts.has(draft)) return false;
    const { id, next: version } = draft;
    secure(draft);
    let page = draft.unsure || !draft.rev ? await read(id) : await offer(draft, version);
    await draft.moving;
    if (isOver() || !drafts.has(draft)) return false;
    if (!page && draft.id !== id) return true; // this window has just renamed it
    if (!page?.taken) {
      const found = await elsewhere.locate(draft, page);
      if (isOver()) return false;
      if (found) {
        reached(draft);
        hear(draft, found);
        return true;
      }
      const content = serializeBoxes(version);
      // Everything was deleted here, and the page itself elsewhere. Is there anything new since?
      if (!content) {
        if (draft === open) absorb();
        if (draft.next.length) return true;
      }
      page = await elsewhere.putBack(draft, content);
      if (isOver() || !page) return false;
    }
    arrived(draft, version, page.rev);
    Object.assign(draft, { content: page.content, neighbours: state.pages, sent: true, unsure: false });
    savedHere = true;
    moveTo(draft, page.name);
    tellState(draft);
    reached(draft);
    return true;
  } catch (err) {
    if (!isOver()) failed(draft, err);
    return false;
  } finally {
    if (!isOver()) endTrip(draft);
  }
}

// If the answer is still to come, it will not count any more.
function endTrip(draft) {
  Object.assign(draft, { sending: null, turn: null, trips: draft.trips + 1 });
}

/** A page as its file is now: { name, rev, content }, or null if there is none. */
export async function read(id) {
  try { return await api.page(id); } catch (err) {
    if (err.status === 404) return null;
    throw err;
  }
}

// Offer the server a version. The answer is the page as its file is now, with `taken` if that
// is the version; null if there is no such page.
async function offer(draft, version) {
  try {
    return await put(draft, version, document.hidden);
  } catch (err) {
    if (err.status === 404) return null;
    if (err.status === 409 && err.data?.conflict) return { name: draft.id, ...err.data };
    throw err;
  }
}

let lasting = 0; // bytes on their way in requests that outlive the window

// The request itself. With `lasts` it outlives the window, if there is room for it.
async function put(draft, version, lasts) {
  const content = serializeBoxes(version);
  const size = new Blob([JSON.stringify({ content, baseRev: draft.rev })]).size;
  const keepalive = lasts && size < PARTING - lasting;
  if (keepalive) {
    lasting += size;
    draft.lasting = version;
  }
  try {
    const { rev, name = draft.id } = await api.save(draft.id, content, { baseRev: draft.rev, keepalive });
    return { taken: true, name, rev, content };
  } finally {
    if (keepalive) {
      lasting -= size;
      if (draft.lasting === version) draft.lasting = null;
    }
  }
}

/** The server has said what the file of a draft's page holds: { name, rev, content }. */
export function hear(draft, { name, rev, content }) {
  moveTo(draft, name);
  Object.assign(draft, { content, neighbours: state.pages, unsure: false });
  if (rev === draft.rev) return;
  elsewhere.conflicts(draft, learn(draft, { rev, content }));
  tellState(draft);
  if (draft === open) show();
  secure(draft);
  report();
}

function tellState(draft) {
  if (draft === open) Object.assign(state, { rev: draft.rev, saved: draft.content });
}

// ---------- when that does not work ----------
let away = 0;         // since when the server cannot be reached; 0 while it can
let signIn = '';      // where to sign in, if the server asks for that
let tries = 0;
let retryTimer = 0;

// Try again in a while, and each time in a longer while.
function tryLater() {
  if (retryTimer) return;
  retryTimer = setTimeout(() => { retryTimer = 0; flushAll(); }, Math.min(1000 * 2 ** tries, 30000));
  tries += 1;
}
function tryAfresh() {
  clearTimeout(retryTimer);
  retryTimer = tries = 0;
}
const flushAll = () => { for (const draft of drafts) flush(draft); };

/** Whether a request failed because the server cannot be reached. A server that has a problem,
 *  a notes folder that is gone for example, can still say so itself. */
export const isAway = (err) => Boolean(err.offline && !err.data?.error);

/** The server cannot be reached. */
export function lost() {
  if (away) return;
  away = Date.now();
  setTimeout(report, GRACE + 20);
}

/** The server answers; and it has no objection to `draft`, if there is one. */
export function reached(draft) {
  const wasAway = away || signIn;
  away = 0;
  signIn = '';
  if (draft) draft.trouble = '';
  tryAfresh();
  if (wasAway) flushAll();
  else if ([...drafts].some((other) => other.trouble)) tryLater();
  report();
}

/** The server asks for the password: it was changed, or this device was signed out. Returns
 *  whether that is news. */
export function signedOut(login = '/login') {
  if (signIn) return false;
  signIn = login;
  sessionEnded();
  // Mostly the sign-in page opens by itself now (session.js). Where it does not, offer the way
  // there; but not if something is neither saved nor kept, because then this page has to stay.
  setTimeout(() => {
    if (!signIn || ![...drafts].every((draft) => isSaved(draft) || draft.kept)) return;
    toast('You are signed out. Sign in to go on.', { label: 'Sign in', run: () => location.assign(`${login}${location.hash}`) });
  }, PATIENCE);
  report();
  return true;
}

function failed(draft, err) {
  if (isAway(err)) lost();
  else if (err.status === 401) signedOut(err.data?.login);
  else if (draft.trouble !== err.message) {
    // Said once, not every time it is tried again.
    draft.trouble = err.message;
    toast(`Could not save: ${err.message}`);
  }
  tryLater();
}

/** The window or the connection is back: what waited goes now. */
export function wake() {
  tryAfresh();
  giveUpHung();
  setTimeout(giveUpHung, HUNG);
  save();
}

// What was under way when the computer fell asleep, or when the connection went, may never
// come to an end. If it did arrive, the draft recognizes its own version in the file.
function giveUpHung() {
  for (const draft of drafts) {
    if (!draft.sending || Date.now() - draft.sentAt < HUNG) continue;
    endTrip(draft);
    flush(draft);
  }
}

// ---------- leaving ----------
// A phone may stop a window as soon as it is hidden, and its ordinary requests with it. So what
// is not saved goes at once, in requests that outlive the window. A page that is too long for
// that may or may not make it. If not, it goes when the window is seen again, or the next
// window of this browser finds the copy and saves it.
function leaving(closes) {
  absorb();
  for (const draft of [...drafts].sort((a, b) => (b === open) - (a === open))) {
    if (isSaved(draft)) continue;
    secure(draft, closes);
    if (draft.lasting === draft.next) continue; // it is on its way like that
    if (!closes && !draft.sending) flush(draft);
    // An ordinary request is on its way, or nobody will be here for the answer.
    else if (!draft.unsure && draft.rev && !draft.moving) put(draft, draft.next, true).catch(() => { /* see above */ });
  }
}
document.addEventListener('visibilitychange', () => { if (document.hidden) leaving(false); });
window.addEventListener('pagehide', () => leaving(true));

// Only when this browser has no room for a copy does it ask before it closes the window.
function askToStay(e) {
  absorb();
  if ([...drafts].some((draft) => !isSaved(draft) && !draft.kept)) e.preventDefault();
  else window.removeEventListener('beforeunload', askToStay);
}

// ---------- telling the person ----------
function report() {
  const unsaved = [...drafts].filter((draft) => (touched && draft === open) || !isSaved(draft));
  state.dirty = unsaved.includes(open);
  showStatus({
    unsaved: unsaved.length > 0,
    kept: unsaved.every((draft) => draft.kept !== false),
    offline: away > 0 && Date.now() - away > GRACE,
    signIn: Boolean(signIn),
    refused: unsaved.some((draft) => draft.trouble),
    saved: savedHere,
  });
}

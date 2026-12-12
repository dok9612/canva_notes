// Changes made somewhere else: on another device, in Finder, in another editor. The server
// says that something changed; this looks what it is and brings the open page up to date. It
// also notices when the line to the server has gone dead, and catches up when it is back.
import { $, state, toast } from './core.js';
import { api } from './api.js';
import { boxesIn, isSamePage } from './draft.js';
import { onLeft } from './kept.js';
import { follow, refreshPages, route } from './pages.js';
import { drop, elsewhere, flush, hear, isAway, isDirty, isLeftOver, lost, openDraft, reached, read, rescue, save, setId, signedOut, wake } from './save.js';
import { tellConflicts } from './versions.js';

const QUIET = 200;       // look once nothing else has changed for this long (ms) …
const LATEST = 1000;     // … and at least this often while things go on changing
const SILENCE = 40000;   // the server says something every 25 seconds: after this the line is dead (ms)
const MAX_READ = 12;     // pages read to find one that was renamed

const leafOf = (id) => id.slice(id.lastIndexOf('/') + 1);
const folderOf = (id) => id.slice(0, Math.max(0, id.lastIndexOf('/')));
const later = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// ---------- looking what changed ----------
let ready = false;     // the first page has been opened
let lookTimer = 0;
let waitingSince = 0;
let turn = null;       // the look going on
let again = false;     // something changed since it began
let patience = 5000;   // a look that takes longer than this may hang on a dead connection (ms)
let isBack = false;    // the connection was made anew, and nobody has looked since

/** Something changed in the notes folder: look what it is, once for a burst of changes. */
export function onExternalChange() {
  waitingSince ||= Date.now();
  clearTimeout(lookTimer);
  lookTimer = setTimeout(look, Math.min(QUIET, Math.max(0, waitingSince + LATEST - Date.now())));
}

// One look at a time. With `afresh` it does not wait for the one before, which may hang on a
// dead connection.
async function look(afresh = false) {
  clearTimeout(lookTimer);
  waitingSince = 0;
  // What nobody sees need not be up to date. It is looked at when the window is seen again.
  if (!ready || document.hidden) return;
  again = true;
  if (turn && !afresh) return;
  const mine = {};
  turn = mine;
  const isOver = () => turn !== mine;
  const start = Date.now();
  const hung = setTimeout(() => { patience = Math.min(patience * 2, 40000); look(true); }, patience);
  try {
    while (again && !isOver()) {
      again = false;
      await lookOnce(isOver);
    }
    // Where everything is slow, the next one gets more time.
    if (!isOver()) patience = Math.max(5000, 3 * (Date.now() - start));
  } catch (err) {
    if (isOver()) return;
    if (isAway(err)) lost();
    // There is nothing to see until somebody signs in, and then the line is made again.
    if (err.status === 401) signedOut(err.data?.login);
    else lookTimer = setTimeout(look, 5000);
  } finally {
    clearTimeout(hung);
    if (!isOver()) turn = null;
  }
}

async function lookOnce(isOver) {
  await refreshPages();
  if (isOver()) return;
  const draft = openDraft();
  const wasAway = isBack;
  isBack = false;
  if (!draft) {
    // There were no pages, and now there are some. Or the open one was deleted, and without a
    // connection no other one could open in its place.
    if ($('empty').hidden ? wasAway && isLeftOver() : state.pages.length) await openNext();
    return;
  }
  await draft.moving;
  while (draft.sending) await draft.sending;
  const isOpen = () => !isOver() && openDraft() === draft;
  if (!isOpen()) return;
  // This window has renamed it, without a word to the page list.
  if (state.current !== draft.id) follow({ kind: 'page', from: state.current, to: draft.id });
  const { trips } = draft;

  // Asked for even if the list does not have it: the page may be newer than the list.
  const here = await settled(draft, await read(draft.id));
  const found = await locate(draft, here);
  if (!isOpen()) return;
  // It was saved, renamed or deleted from here meanwhile: the answer may be older than that.
  if (draft.trips !== trips || draft.moving) { again = true; return; }
  const page = found || (!isDirty() && here);
  if (page) {
    hear(draft, page);
    flush(draft);
  } else if (isDirty()) save(); // it finds out that the page is gone, and puts it back
  else await pageGone(draft);
}

// Some programs empty a file before they write it. Taking that for what the page says now, and
// saving something there, would be too early: what they write next would replace it.
async function settled(draft, here) {
  if (!here || here.content.trim() || !draft.file.length) return here;
  await later(400);
  return read(draft.id);
}

// ---------- pages that were renamed or deleted ----------
/**
 * Where the page of a draft is now. `here` is what the server has under its name, or null.
 * Mostly that is the page. If it was renamed where the server could not see it (in Finder,
 * say, or before it was started), another page has its boxes. Null if it is gone.
 */
async function locate(draft, here) {
  if (here && isSamePage(draft, here.content)) return here;
  if (draft.gone) return null; // it was deleted in this window, and is not back from the trash
  if (draft.file.length) {
    const found = await findByBoxes(draft);
    if (found) return found;
  }
  // Most of its boxes may have been deleted, or all of them. But a page with none of them and
  // with other ones is another page: what was written for the first does not belong there.
  const isCleared = () => !draft.file.length || !here.content.trim() || boxesIn(here.content, draft) > 0;
  return here && isCleared() ? here : null;
}

// "Plans copy" and "Plans copy 2" have the same boxes as "Plans".
const isDuplicate = (id, of) => id.startsWith(of) && /^ copy( \d+)?$/.test(id.slice(of.length));

async function findByBoxes(draft) {
  // Pages that were there together with it are others.
  const others = new Set([draft.id, ...(draft.neighbours || [])]);
  const firstOf = async (ids) => {
    for (const id of ids.filter((other) => !others.has(other) && !isDuplicate(other, draft.id)).slice(0, MAX_READ)) {
      others.add(id);
      const page = await read(id);
      if (page && isSamePage(draft, page.content)) return page;
    }
    return null;
  };
  // A page that is new in the list. Best of all one with the same name, in another folder.
  if (draft.neighbours) {
    const { pages } = await api.pages();
    const isMoved = (id) => leafOf(id) === leafOf(draft.id);
    const found = await firstOf(pages.sort((a, b) => isMoved(b) - isMoved(a)));
    if (found) return found;
  }
  // Which pages have its longest lines in them?
  const lines = draft.file.flatMap((box) => (box.text || '').split('\n')).map((line) => line.trim()).filter((line) => line.length > 5);
  for (const line of lines.sort((a, b) => b.length - a.length).slice(0, 3)) {
    const { results } = await api.search(line.slice(0, 200), 50);
    const found = await firstOf([...new Set(results.map((hit) => hit.page))]);
    if (found) return found;
  }
  return null;
}

/** The page is gone, but there are changes to it that are nowhere else: make it again. */
async function putBack(draft, content) {
  if (!content || draft.gone) { await pageGone(draft); return null; }
  const from = draft.id;
  const { folders = [] } = await api.pages();
  let home = '';
  for (const part of folderOf(from).split('/').filter(Boolean)) {
    const wanted = (home ? `${home}/${part}` : part).toLowerCase();
    home = folders.find((id) => id.toLowerCase() === wanted) || (await api.createFolder(part, home)).id;
  }
  const { name, rev } = await api.create(leafOf(from), null, content, home);
  setId(draft, name);
  if (draft === openDraft() && state.current === from && name !== from) follow({ kind: 'page', from, to: name });
  toast(name === from
    ? `“${leafOf(from)}” was deleted${draft.revived ? '' : ' somewhere else'}. It is back, because your last changes were not saved yet.`
    : `“${leafOf(from)}” was replaced somewhere else. Your version of it is now “${leafOf(name)}”.`);
  onExternalChange();
  return { taken: true, name, rev, content };
}

/** The page is gone, and nothing of it would be lost. */
function pageGone(draft) {
  const isOpen = draft === openDraft();
  drop(draft);
  if (!isOpen) return null;
  toast(`“${leafOf(draft.id)}” was deleted somewhere else.`);
  return openNext();
}

// Another page opens in the place of one that is gone.
function openNext() {
  if (state.current) history.replaceState(null, '', '#');
  state.current = null;
  state.dirty = false;
  return route();
}

function moved(draft, from, to) {
  if (draft !== openDraft()) return;
  if (state.current === from) follow({ kind: 'page', from, to });
  const where = folderOf(to) ? `to “${folderOf(to)}”` : 'out of its folder';
  toast(leafOf(from) === leafOf(to) ? `This page was moved ${where} from another window or device.` : `This page was renamed to “${leafOf(to)}” from another window or device.`);
}

Object.assign(elsewhere, {
  locate: async (draft, here) => locate(draft, await settled(draft, here)), putBack, moved, conflicts: tellConflicts,
});

// ---------- the line to the server ----------
// The browser's own EventSource can stay silent for ever after the computer slept, or when
// something on the way cut the line: it does not show the server's regular signs of life.
// Reading the stream ourselves does.
let line = null; // { control, isOpen, heardAt }, or null if there is none and none is being made
let lineTimer = 0;
let tries = 0;

function hangUp() {
  clearTimeout(lineTimer);
  line?.control.abort();
  line = null;
}

async function listen() {
  hangUp();
  // A browser has six connections to one server, for all its windows together. If those that
  // nobody sees kept theirs, a handful of them would leave none to save with.
  if (document.hidden) return;
  const mine = { control: new AbortController(), isOpen: false, heardAt: Date.now() };
  line = mine;
  let isLost = true;
  let isHung = false;
  // The server answers at once. If nothing comes, the browser may have used a connection that
  // is dead by now. Ending the request makes it give that one up and take another.
  const deadline = setTimeout(() => { isHung = true; mine.control.abort(); }, tries < 6 ? 4000 : 20000);
  try {
    const res = await fetch('/api/events', { signal: mine.control.signal, cache: 'no-store' });
    clearTimeout(deadline);
    if (res.status === 401) {
      isLost = false;
      // Ask through api.js as well: what happens when a session ends begins there.
      if (signedOut((await res.json().catch(() => ({}))).login)) look(true);
    }
    if (!res.ok) throw new Error(`${res.status}`);
    mine.isOpen = true;
    tries = 0;
    reached();
    // Whatever happened while nobody listened.
    isBack = true;
    wake();
    look(true);
    await hearEvents(res.body.getReader(), mine);
  } catch { /* try again below */ }
  clearTimeout(deadline);
  if (line !== mine) return; // hung up, or a newer one has taken over
  line = null;
  if (isLost) lost();
  lineTimer = setTimeout(listen, isHung ? 0 : Math.min(1000 * 2 ** tries, 30000));
  tries += 1;
}

async function hearEvents(reader, mine) {
  const decoder = new TextDecoder();
  let rest = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    mine.heardAt = Date.now();
    const lines = (rest + decoder.decode(value, { stream: true })).split('\n');
    rest = lines.pop();
    if (lines.includes('event: change')) onExternalChange();
  }
}

/** Start listening. Returns a function to call once the first page is on screen. */
export function listenForChanges() {
  listen();
  setInterval(() => { if (line && Date.now() - line.heardAt > SILENCE) listen(); }, 5000);
  return () => {
    ready = true;
    if (!line) listen(); // the window came to the front only now
    rescue();
    look();
  };
}

// ---------- coming back ----------
function comeBack(isSuspect) {
  if (!ready || document.hidden) return;
  if (isSuspect || !line) {
    // After a sleep the line may be dead without showing it, so make a new one.
    tries = 0;
    listen();
  } else if (line.isOpen) {
    onExternalChange();
    save();
  }
  rescue();
}
document.addEventListener('visibilitychange', () => { if (document.hidden) hangUp(); else comeBack(true); });
window.addEventListener('pageshow', (e) => { if (e.persisted) comeBack(true); });
window.addEventListener('online', () => comeBack(true));
window.addEventListener('focus', () => comeBack(false));
onLeft(rescue);

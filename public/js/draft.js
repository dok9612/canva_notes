// A draft is one page as this window has it, next to what its file says. Here is decided what
// belongs on the page; save.js sends it and sync.js shows it. Nothing here touches the page,
// so tests can load it in Node and try every order of events.
//
//   file, rev  the page as the server had it when this window last heard from it
//   next       the page as it should be: the file, with everything that was changed here
//   shown      what is on the canvas. The same as `next`, except that a box in somebody's hand
//              (being typed in or dragged) is left alone until they let go of it
//   own        versions this window sent without hearing whether they arrived
import { parsePage, serializeBoxes } from './format.js';
import { mergePages } from './merge.js';

const MAX_OWN = 8;

/** Boxes the way the file says them: rounded, trimmed, without empty text boxes. */
const asInFile = (boxes) => parsePage(serializeBoxes(boxes));
const byId = (boxes) => new Map(boxes.map((box) => [box.id, box]));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sameBox = (a, b) => a === b || Boolean(a && b) && serializeBoxes([a]) === serializeBoxes([b]);
const isEmpty = (box) => box.type === 'text' && !box.text.trim();

export function createDraft({ id, rev = '', content = '' }) {
  const file = asInFile(parsePage(content));
  return { id, rev, file, next: file, shown: file, own: [] };
}

/** The text to send, and whether there is anything new in it. */
export const textOf = (draft) => serializeBoxes(draft.next);
export const isSaved = (draft) => draft.next === draft.file || textOf(draft) === serializeBoxes(draft.file);

// ---------- what happens to a page ----------
/**
 * Take in what is on the canvas now. A box that is being dragged counts with all that is in it,
 * but at the place where it was before: the drag may still be called off.
 * @returns the conflicts this made, as mergePages reports them
 */
export function take(draft, live, dragged = new Set()) {
  const mine = asInFile(beforeDrag(draft, live, dragged));
  if (same(mine, draft.shown)) return [];
  const { boxes, conflicts } = mergePages(draft.shown, mine, draft.next);
  draft.next = asInFile(boxes);
  draft.shown = mine;
  return conflicts;
}

const PLACE = ['x', 'y', 'w', 'h', 'group'];
function beforeDrag(draft, live, dragged) {
  const before = byId(draft.shown);
  return live.map((box) => {
    const was = dragged.has(box.id) && before.get(box.id);
    if (!was) return box;
    const there = { ...box };
    for (const key of PLACE) {
      if (was[key] === undefined) delete there[key]; else there[key] = was[key];
    }
    return there;
  });
}

/** The file turns out to say something else than this window thought. Returns the conflicts. */
export function learn(draft, { rev, content }) {
  // Nothing new. A save that is still on its way may arrive yet, so `own` stays as it is.
  if (rev && rev === draft.rev) return [];
  const file = asInFile(parsePage(content));
  const { boxes, conflicts } = mergePages(startOf(draft, file), draft.next, file, draft.file);
  Object.assign(draft, { rev, file, next: asInFile(boxes), own: [] });
  return conflicts;
}

/** A version that was sent is in the file now. */
export function arrived(draft, version, rev) {
  Object.assign(draft, { rev, file: version, own: [] });
}

/** A version was sent (or left where another window may find it), and may be in the file or not. */
export function unanswered(draft, version) {
  if (draft.own.some((own) => same(own, version)) || same(draft.file, version)) return;
  draft.own.push(version);
  // Only one of them can have arrived: after it the file has a new version, and the server
  // turns the others down. It is most likely one of the first or one of the last.
  if (draft.own.length > MAX_OWN) draft.own.splice(2, 1);
}

// What the others started from, box by box. Mostly that is the file as this window knew it.
// But when one of its own saves arrived without an answer, they went on from that one, and
// what it brought must not look like a change of theirs.
function startOf({ file, own }, theirs) {
  if (!own.length) return file;
  const versions = [file, ...own].map(byId);
  const there = byId(theirs);
  const start = [];
  for (const id of new Set(versions.flatMap((boxes) => [...boxes.keys()]))) {
    const now = there.get(id);
    const known = versions.map((boxes) => boxes.get(id));
    if (!now) {
      // It is not in the file. If a save of mine took it out, nobody else did.
      if (known.every(Boolean)) start.push(known[0]);
      continue;
    }
    const mine = known.filter(Boolean);
    const from = textStart(mine, now) || known[0];
    if (!from) continue;
    const box = { ...from };
    const rest = Object.keys({ ...from, ...now }).filter((key) => !['id', 'type', 'text', 'src', 'title', 'x', 'y', 'w', 'h', 'group'].includes(key));
    for (const keys of [['x', 'y', 'group'], ['w', 'h'], ...rest.map((key) => [key])]) {
      const part = (b) => keys.map((key) => b[key]);
      const source = mine.some((b) => same(part(b), part(now))) ? now : known[0] || from;
      for (const key of keys) {
        if (source[key] === undefined) delete box[key]; else box[key] = source[key];
      }
    }
    start.push(box);
  }
  return start;
}

// The version of mine that their text goes on from: the same text, or the longest one that is
// in it line by line. Then they only added to it, and nothing of mine can look deleted.
function textStart(mine, now) {
  const text = (box) => `${box.type}\n${box.type === 'html' ? box.src : box.type === 'group' ? box.title : box.text}`;
  const equal = mine.findLast((box) => text(box) === text(now));
  if (equal || now.type !== 'text') return equal;
  const lines = now.text.split('\n');
  const within = (box) => {
    let at = 0;
    return box.type === 'text' && box.text.split('\n').every((line) => { at = lines.indexOf(line, at) + 1; return at > 0; });
  };
  return mine.filter(within).reduce((best, box) => (best && best.text.length > box.text.length ? best : box), undefined);
}

/** How many boxes of the page this draft was made from are in another page, or still in it. */
export function boxesIn(content, draft) {
  const there = byId(parsePage(content));
  const linesOf = (box) => (box.text || box.src || box.title || '').split('\n').map((line) => line.trim()).filter(Boolean);
  return draft.file.filter((box) => {
    const now = there.get(box.id);
    // Ids are drawn at random, except where a page from another program has none (see format.js).
    return now && (!/^(note|box)(-\d+)?$/.test(box.id) || linesOf(box).some((line) => linesOf(now).includes(line)));
  }).length;
}

/** Whether a page is surely the one this draft was made from, whatever its name is now: at least
 *  half of the boxes are in it. */
export function isSamePage(draft, content) {
  const found = boxesIn(content, draft);
  return found > 0 && found * 2 >= draft.file.length;
}

// ---------- the canvas ----------
/** The page was put on an empty canvas, as these boxes. */
export function opened(draft, live) {
  draft.shown = asInFile(live);
}

/**
 * What the canvas should show, given what is on it (just taken in with `take`). Boxes that
 * need no change are the very objects from `live`, and so are the ones in `held`.
 * @returns {{ boxes: object[], changed: boolean, waiting: boolean }}
 *   `waiting`: there is news for a box in hand, to be shown when the person lets go of it
 */
export function toShow(draft, live, held = new Set()) {
  const [here, before, next] = [live, draft.shown, draft.next].map(byId);
  let waiting = false;
  let changed = false;
  // A box can still name a group that is gone. The file does not say so, and nor does `shown`.
  const isLost = (box) => box.group !== undefined && !next.has(box.group);
  const boxes = draft.next.map((box) => {
    const current = here.get(box.id);
    if (current && sameBox(before.get(box.id), box) && !isLost(current)) return current;
    if (current && held.has(box.id)) { waiting = true; return current; }
    changed = true;
    return structuredClone(box);
  });
  // What is left was deleted elsewhere, or is an empty text box, which is in no file.
  let last = null;
  for (const box of live) {
    if (!next.has(box.id)) {
      const deleted = before.has(box.id);
      if (!held.has(box.id) && !isEmpty(box)) { changed = true; continue; }
      if (deleted) waiting = true;
      boxes.splice(boxes.findIndex((b) => b.id === last) + 1, 0, box);
    }
    last = box.id;
  }
  if (!changed) changed = boxes.some((box, i) => box.id !== live[i]?.id);
  return { boxes, changed, waiting };
}

/** Boxes were put on the canvas as `toShow` said. */
export function wasShown(draft, live, dragged = new Set()) {
  const next = byId(draft.next);
  const before = byId(draft.shown);
  draft.shown = asInFile(beforeDrag(draft, live, dragged).filter((box) => next.has(box.id) || before.has(box.id)));
}

// ---------- keeping it ----------
/** As plain data that can be put away, and back. */
export const pack = ({ id, rev, file, next, own }) => ({ id, rev, file: serializeBoxes(file), next: serializeBoxes(next), own: own.map(serializeBoxes) });
export function unpack({ id, rev, file, next, own = [] }) {
  const boxes = parsePage(next);
  return { id, rev, file: parsePage(file), next: boxes, shown: boxes, own: own.map(parsePage) };
}

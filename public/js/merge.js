// Merging two versions of a page, `mine` and `theirs`, that were both made from a third,
// `base`. Nothing here touches the page, so tests can load it in Node.
//
// Boxes are matched by id, and each part of a box is looked at by itself: its text, its
// place, its size and every other attribute. A part that only one side changed is taken
// from that side. When both sides changed it:
//   place, size, colour, …   mine stays, because it is the later save
//   text, different lines    the box gets both changes
//   text, the same lines     mine stays, and theirs goes into a new box beside it that says
//                            conflict=<id of the box>
//   changed and deleted      the box stays, with the changed text
// Two boxes can have the same text. If each side gave up one of them, one stays. And if each
// side deleted another one of two versions of a note, both stay.
import { TOP_GAP } from './util.js';

const GAP = 24;        // between a box and the other version of it
const MAX_TITLE = 120; // format.js cuts group titles here

const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
const byId = (boxes) => new Map(boxes.map((box) => [box.id, box]));

/** Whoever changed it decides. If both did, I do. */
const pick = (was, mine, theirs) => (same(mine, was) ? theirs : mine);

// What a person put into a box, in the attribute that holds it. The rest is how it looks.
const PART = { text: 'text', html: 'src', group: 'title' };
const CONTENT = ['type', 'text', 'src', 'title'];
const contentOf = (box) => box && `${box.type}\n${box[PART[box.type]] ?? ''}`;
const isBlank = (box) => box.type === 'text' && !box.text.trim();

/**
 * @param {object[]} base    the last version both sides had
 * @param {object[]} mine    what it became here
 * @param {object[]} theirs  what it became elsewhere
 * @param {object[]} sure    the last version that both sides had for certain, where `base` is
 *                           partly a guess (see startOf in draft.js)
 * @returns {{ boxes: object[], conflicts: { id: string, kind: 'both'|'kept'|'back'|'each', copy?: string }[] }}
 *   `conflicts` is what a person should hear about: 'both' = the text was changed on both
 *   sides and `copy` is the box with their version; 'kept' = changed here, deleted there;
 *   'back' = deleted here, changed there; 'each' = deleted here, and its other version there.
 */
export function mergePages(base, mine, theirs, sure = base) {
  const result = mergeOnce(base, mine, theirs, sure);
  // Merged as if it had not been in `base`, a box counts as added by the side that still has it.
  const keeping = (...lost) => mergePages(base.filter((box) => !lost.includes(box)), mine, theirs, sure);
  const pair = deletedInTurn(base, mine, theirs, result.boxes);
  if (pair) {
    const { boxes, conflicts } = keeping(...pair);
    // Side by side in the list, they are in the order they had.
    const [one, two] = base.filter((box) => pair.includes(box)).map(({ id }) => boxes.findIndex((box) => box.id === id));
    if (one === two + 1) boxes.splice(two, 2, boxes[one], boxes[two]);
    return { boxes, conflicts: [...conflicts, { id: pair[0].id, kind: 'each' }] };
  }
  const lost = givenUpTwice(base, mine, theirs, result.boxes);
  return lost ? keeping(lost) : result;
}

function mergeOnce(base, mine, theirs, sure) {
  // An empty text box is not written to the file, so it counts as deleted.
  const [b, m, t, known] = [base, mine, theirs, sure].map((boxes) => byId(boxes.filter((box) => !isBlank(box))));
  const merged = new Map();
  const conflicts = [];
  const others = new Map(); // box -> their version of it, where both texts have to stay
  const shifts = new Map(); // group -> how far it was moved

  const isGroup = (id) => (m.get(id) || t.get(id)).type === 'group';
  const ids = [...new Set([...m.keys(), ...t.keys()])];
  // Groups come first: the place of a box in a group depends on where the group went.
  for (const id of [...ids.filter(isGroup), ...ids.filter((id) => !isGroup(id))]) {
    const [was, here, there] = [b, m, t].map((side) => side.get(id));
    let box;
    if (here && there) {
      box = mergeParts(was, here, there);
      if (!box.type) {
        take(box, here, CONTENT);
        others.set(id, there);
      }
      if (isBlank(box)) continue; // each side took out what the other had left
    } else {
      box = { ...(here || there) };
      if (was && contentOf(was) === contentOf(box)) continue; // deleted, and nothing new was in it
      if (was) conflicts.push({ id, kind: here ? 'kept' : 'back' });
    }

    const spots = [b, m, t].map((side) => spotOf(id, side, b));
    const from = here && there ? (same(spots[1], spots[0]) ? 2 : 1) : here ? 1 : 2;
    const side = [b, m, t][from];
    putIn(box, spots[from], side.get(id), merged, shifts);
    if (isGroup(id)) shifts.set(id, travel(was, side.get(id)));
    merged.set(id, box);
  }

  const order = mergeOrder([...b.keys()], [...m.keys()], [...t.keys()], merged);
  for (const [id, other] of others) {
    const copy = keepOther(other, contentOf(b.get(id)), merged, [known, m, t]);
    if (!order.includes(copy)) order.splice(order.indexOf(id) + 1, 0, copy);
    conflicts.push({ id, kind: 'both', copy });
  }
  return { boxes: order.map((id) => tidy(merged.get(id))), conflicts };
}

// Of two versions of a note, one side deleted the first and the other side the second, each
// because there was another one. Returns both, the one that was deleted here first, if no version
// of the note would be left.
function deletedInTurn(base, mine, theirs, merged) {
  const [m, t, now] = [mine, theirs, merged].map((boxes) => new Set(boxes.filter((box) => !isBlank(box)).map((box) => box.id)));
  const gone = base.filter((box) => box.type !== 'group' && !now.has(box.id));
  const here = gone.filter(({ id }) => !m.has(id) && t.has(id));
  const there = gone.filter(({ id }) => m.has(id) && !t.has(id));
  if (!here.length || !there.length) return undefined;
  const noteOf = notesOf([...base, ...mine, ...theirs, ...merged]);
  const isMarked = (one, other) => noteOf(one) === noteOf(other);
  // Where a note says which one it is a version of, one that only looks like it does not count.
  for (const isVersion of [isMarked, isAlike]) {
    for (const one of here) {
      const other = there.find((box) => contentOf(box) !== contentOf(one) && isVersion(one, box));
      const isLeft = (box) => [one, other].some((lost) => isVersion(box, lost) || contentOf(box) === contentOf(lost));
      if (other && !merged.some(isLeft)) return [one, other];
    }
  }
  return undefined;
}

// Which note a box is a version of, by the marks. A version can have other versions, too.
function notesOf(boxes) {
  const marks = new Map(boxes.filter((box) => box.extra?.some(isNote)).map((box) => [box.id, box.extra.find(isNote).slice(MARK.length)]));
  return ({ id }) => {
    for (let i = marks.size; i > 0 && marks.has(id); i -= 1) id = marks.get(id); // (in a damaged file they can go in a circle)
    return id;
  };
}

// They have most of a longer text in common, as a note and a changed copy of it have. Two short
// notes ("Buy milk", "Buy bread") are just two notes.
const ALIKE = 10; // words
function isAlike(one, other) {
  if (one.type !== 'text' || other.type !== 'text') return false;
  const [a, b] = [one, other].map((box) => new Set(box.text.split(/\s+/).filter(Boolean)));
  const both = [...a].filter((word) => b.has(word)).length;
  return both >= ALIKE && both * 2 >= Math.max(a.size, b.size);
}

// A note and the other version of it can have the same text, and so can two notes. When one side
// gave up the first of them and the other side the second, each because there was another one,
// both pages still have the text, but it would be missing here. Returns the box that has to
// stay: the other version, or a note that was deleted. Two notes that were only changed, as when
// two copies of a template are filled in, are fine: nobody misses what they said before.
function givenUpTwice(base, mine, theirs, merged) {
  const now = byId(merged);
  const givenUp = base.filter((box) => box.type !== 'group' && contentOf(now.get(box.id)) !== contentOf(box));
  if (givenUp.length < 2) return undefined;
  const [here, there, left] = [mine, theirs, merged].map((boxes) => new Set(boxes.flatMap(linesOf)));
  const isMissing = (line) => here.has(line) && there.has(line) && !left.has(line);
  const isOther = ({ id }) => [base, mine, theirs].some((boxes) => boxes.some((box) => box.id === id && box.extra?.some(isNote)));
  const hasTwin = (box) => givenUp.some((other) => other !== box && contentOf(other) === contentOf(box));
  const isOnBoth = (box) => [mine, theirs].every((boxes) => boxes.some((other) => isWithin(box, other)));
  return givenUp.find((box) => (isOther(box) || !now.has(box.id)) && linesOf(box).some(isMissing) && (hasTwin(box) || isOnBoth(box)));
}

const linesOf = (box) => (box[PART[box.type]] || '').split('\n').filter((line) => line.trim());

/** Whether one box has all the lines of another one in it, in their order. */
export function isWithin(box, other) {
  if (box.type !== other.type) return false;
  const lines = linesOf(other);
  let at = 0;
  return linesOf(box).every((line) => { at = lines.indexOf(line, at) + 1; return at > 0; });
}

function take(box, from, keys) {
  for (const key of keys) box[key] = from[key];
}

function tidy(box) {
  for (const key of Object.keys(box)) if (box[key] === undefined) delete box[key];
  return box;
}

// ---------- one box ----------
// All parts but the place. Without a type when both texts have to stay.
function mergeParts(was, mine, theirs) {
  const box = { id: mine.id };
  const rest = new Set([...Object.keys(mine), ...Object.keys(theirs)]);
  for (const key of ['id', 'x', 'y', 'w', 'h', 'group', 'extra', ...CONTENT]) rest.delete(key);
  for (const key of rest) box[key] = pick(was?.[key], mine[key], theirs[key]);
  Object.assign(box, mergeSize(was, mine, theirs), mergeContent(was, mine, theirs));
  box.extra = mergeExtra(was?.extra, mine.extra, theirs.extra);
  return box;
}

function mergeSize(was, mine, theirs) {
  const [b, m, t] = [was, mine, theirs].map((box) => box && { w: box.w, h: box.h });
  // A group that was made larger on both sides has to hold the boxes of both.
  if (mine.type === 'group' && b && !same(m, b) && !same(t, b)) return { w: Math.max(m.w, t.w), h: Math.max(m.h, t.h) };
  return pick(b, m, t);
}

// Attributes this version does not know, as they are in the file: ['name=value', …].
function mergeExtra(was = [], mine = [], theirs = []) {
  if (same(mine, was) || same(mine, theirs)) return theirs.length ? theirs : undefined;
  if (same(theirs, was)) return mine.length ? mine : undefined;
  const [b, m, t] = [was, mine, theirs].map((list) => new Map(list.map((raw) => [raw.slice(0, raw.indexOf('=')), raw])));
  const out = [...new Set([...m.keys(), ...t.keys()])].map((name) => pick(b.get(name), m.get(name), t.get(name))).filter(Boolean);
  return out.length ? out : undefined;
}

// The attributes in CONTENT, or nothing when both versions have to stay.
function mergeContent(was, mine, theirs) {
  const [b, m, t] = [was, mine, theirs].map(contentOf);
  const all = (box) => { const out = {}; take(out, box, CONTENT); return out; };
  if (m === b || m === t) return all(theirs);
  if (t === b) return all(mine);
  if (mine.type !== theirs.type || mine.type === 'html') return null;
  const key = PART[mine.type];
  const before = was?.type === mine.type ? was[key] || '' : '';
  const text = (key === 'title' ? mergeTitle : mergeText)(before, mine[key] || '', theirs[key] || '');
  return text === null ? null : { ...all(mine), [key]: text };
}

// ---------- text ----------
/** One text with the changes of both, or null when they are in the same lines. */
export function mergeText(was, mine, theirs) {
  const lines = mergeLines(was.split('\n'), mine.split('\n'), theirs.split('\n'));
  if (lines) return lines.join('\n').replace(/^\n+/, '').replace(/\s+$/, '');
  // One of them only goes on where the other stops.
  if (mine.startsWith(was) && theirs.startsWith(mine)) return theirs;
  if (theirs.startsWith(was) && mine.startsWith(theirs)) return mine;
  return null;
}

// A group has no room for a second version of its title, so it gets both in one line:
// "Plans / Goals". Each part counts as a line, so it does not grow again and again.
function mergeTitle(was, mine, theirs) {
  const [b, m, t] = [was, mine, theirs].map((title) => title.split(' / '));
  const title = (mergeLines(b, m, t) || [...new Set([...m, ...t])]).filter(Boolean).join(' / ');
  return title.length <= MAX_TITLE ? title : null;
}

const startsWith = (list, start) => start.every((line, i) => line === list[i]);

/** Both sets of changes to a list of lines, or null when they touch the same lines. */
function mergeLines(base, mine, theirs) {
  const m = changes(base, mine);
  const t = changes(base, theirs);
  let out = [];
  let at = 0; // the lines of base before this one are done
  while (m.length || t.length) {
    let next = [m[0], t[0]];
    if (m.length && t.length) {
      const [a, b] = next;
      if (a.from === b.from && a.to === b.to && (startsWith(a.lines, b.lines) || startsWith(b.lines, a.lines))) {
        // The same change on both sides, or one that goes on where the other stops.
        next = [a.lines.length < b.lines.length ? b : a];
        m.shift();
        t.shift();
      } else if (a.from < b.to && b.from < a.to) {
        return null;
      } else if (a.from === a.to && b.from === b.to && a.from === b.from) {
        next = newLinesInOrder(m.shift(), t.shift());
      } else {
        // Lines that were added come before the lines that were changed right after them.
        next = [a.from < b.from || (a.from === b.from && a.to === a.from) ? m.shift() : t.shift()];
      }
    } else {
      next = [(m.length ? m : t).shift()];
    }
    for (const { from, to, lines } of next) {
      out = out.concat(base.slice(at, from), lines);
      at = to;
    }
  }
  return out.concat(base.slice(at));
}

// Both sides added lines at the same spot. They come out in the same order whichever side
// merges; a new paragraph (a blank line first) goes after lines that continue the old one.
function newLinesInOrder(a, b) {
  const rank = ({ lines }) => `${lines[0].trim() ? 0 : 1}${lines.join('\n')}`;
  return rank(a) <= rank(b) ? [a, b] : [b, a];
}

const MAX_TABLE = 4_000_000; // beyond this, what lies between the first and the last difference counts as one change

/** What makes `b` out of `a`: [{ from, to, lines }] = put `lines` in the place of a[from..to). */
function changes(a, b) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let n = a.length - start;
  let k = b.length - start;
  while (n && k && a[start + n - 1] === b[start + k - 1]) { n -= 1; k -= 1; }
  if (!n && !k) return [];
  if (!n || !k || n * k > MAX_TABLE) return [{ from: start, to: start + n, lines: b.slice(start, start + k) }];

  // The longest run of lines that both have, in order: longest[i][j] is for a[i..] and b[j..].
  const width = k + 1;
  const longest = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = k - 1; j >= 0; j -= 1) {
      longest[i * width + j] = a[start + i] === b[start + j] ? longest[(i + 1) * width + j + 1] + 1
        : Math.max(longest[(i + 1) * width + j], longest[i * width + j + 1]);
    }
  }
  const out = [];
  let open = null;
  for (let i = 0, j = 0; i < n || j < k;) {
    if (i < n && j < k && a[start + i] === b[start + j]) { open = null; i += 1; j += 1; continue; }
    if (!open) out.push(open = { from: start + i, to: start + i, lines: [] });
    if (i < n && (j === k || longest[(i + 1) * width + j] >= longest[i * width + j + 1])) { i += 1; open.to = start + i; }
    else { open.lines.push(b[start + j]); j += 1; }
  }
  return out;
}

// ---------- places ----------
// A group takes its boxes along when it is moved. So the place of a box is compared as if
// its group had stayed where it was, and a box that was added or moved on one side ends up in
// the right spot of a group that was moved on the other.

/** How far a group was moved. When its left or top edge was pulled it starts elsewhere too,
 *  but then the far edge is where it was, and so are its boxes. */
function travel(was, now) {
  const moved = (at, size) => (!was || !now || was[at] + was[size] === now[at] + now[size] ? 0 : now[at] - was[at]);
  return { x: moved('x', 'w'), y: moved('y', 'h') };
}

function spotOf(id, side, base) {
  const box = side.get(id);
  if (!box) return undefined;
  const by = travel(base.get(box.group), side.get(box.group));
  return { group: box.group, x: box.x - by.x, y: box.y - by.y };
}

function putIn(box, spot, original, merged, shifts) {
  const inGroup = spot.group !== undefined && merged.get(spot.group)?.type === 'group';
  const by = shifts.get(spot.group) || { x: 0, y: 0 };
  // Without its group a box is where it was on the side it comes from.
  box.group = inGroup ? spot.group : undefined;
  box.x = Math.max(0, inGroup ? spot.x + by.x : original.x);
  box.y = Math.max(TOP_GAP, inGroup ? spot.y + by.y : original.y);
}

// ---------- the other version ----------
const MARK = 'conflict=';
const note = (id) => `${MARK}${id}`;
const isNote = (attribute) => attribute.startsWith(MARK);

/** Make sure their version of a box is on the page, beside mine, which was made from `was`.
 *  Returns the id of its box. */
function keepOther(theirs, was, merged, [known, m, t]) {
  const mine = merged.get(theirs.id);
  const copy = { ...theirs, extra: [...(theirs.extra || []).filter((raw) => !isNote(raw)), note(mine.id)] };
  if (theirs.type === 'group') Object.assign(copy, { type: 'text', text: theirs.title, title: undefined, collapsed: undefined, w: 320, h: undefined });

  const content = contentOf(copy);
  const copies = [...merged.values()].filter((box) => box.extra?.includes(note(mine.id)));
  // With two people typing in one box this comes again and again. Then an older version can
  // make room for this one, if everything in it is somewhere else, too: they have only gone on
  // from it, or they have put aside the text that mine was made from.
  const isTheStart = (box) => content.startsWith(contentOf(box));
  const isBehindMine = (box) => {
    const [before, here, there] = [known, m, t].map((side) => contentOf(side.get(box.id)));
    return was && there === was && before !== was && here === before;
  };
  const old = copies.find((box) => contentOf(box) === content)
    || (copy.type === 'text' && (copies.find(isTheStart) || copies.find(isBehindMine)));
  if (old) {
    old.text = copy.text;
    return old.id;
  }

  copy.id = idFrom(`${mine.id}\n${contentOf(theirs)}`);
  while (merged.has(copy.id)) copy.id = idFrom(copy.id);
  merged.set(copy.id, Object.assign(copy, spotBeside(mine, copy, [...merged.values()])));
  return copy.id;
}

/** An id made from what it is for, so that two devices that settle the same conflict at the
 *  same time do not each add a box. */
function idFrom(text) {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (const c of text) {
    a = Math.imul(a ^ c.codePointAt(0), 0x01000193);
    b = Math.imul(b ^ c.codePointAt(0), 0x5bd1e995);
    b ^= b >>> 15;
  }
  return `${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`.padEnd(8, '0').slice(0, 10);
}

// Text boxes are as tall as their text, which only the page knows. A guess will do here.
function heightOf(box) {
  if (box.type !== 'text') return box.collapsed ? 60 : box.h;
  const lines = box.text.split('\n').reduce((n, line) => n + Math.max(1, Math.ceil((line.length * 8) / (box.w - 26))), 0);
  return Math.max(box.h || 0, lines * 24 + 16);
}

/** The first free place to the right of a box: in its group if there is room, else next to it. */
function spotBeside(box, copy, boxes) {
  const home = boxes.find((b) => b.id === box.group && !b.collapsed);
  const h = heightOf(copy);
  const { y } = box;
  let x = box.x + box.w + GAP;
  const fitsIn = (group) => x + copy.w + GAP <= group.x + group.w;
  const covers = (b) => x < b.x + b.w + GAP && b.x < x + copy.w + GAP && y < b.y + heightOf(b) + TOP_GAP && b.y < y + h + TOP_GAP;
  for (;;) {
    const inTheWay = boxes.find((b) => (b !== home || !fitsIn(b)) && covers(b));
    if (!inTheWay) return { x, y, group: home && fitsIn(home) ? home.id : undefined };
    x = inTheWay.x + inTheWay.w + GAP;
  }
}

// ---------- order ----------
// The order in the file: which box lies on top of which, and which is read out first.
// Whoever rearranged the boxes decides. Boxes that only the other side has go after the box
// they follow there; where both sides added some, they come out the same whoever merges.
function mergeOrder(base, mine, theirs, merged) {
  const both = new Set(mine.filter((id) => theirs.includes(id) && merged.has(id)));
  const was = base.filter((id) => both.has(id)).join(' ');
  const stayed = mine.filter((id) => both.has(id) && base.includes(id)).join(' ') === was;
  const [lead, other] = stayed ? [theirs, mine] : [mine, theirs];
  const out = lead.filter((id) => merged.has(id));
  let after = null;
  let run = [];
  const insert = () => {
    if (!run.length) return;
    const start = after === null ? 0 : out.indexOf(after) + 1;
    let end = start;
    while (end < out.length && !both.has(out[end])) end += 1;
    out.splice(end > start && out[start] < run[0] ? end : start, 0, ...run);
  };
  for (const id of other) {
    if (both.has(id)) { insert(); run = []; after = id; } else if (merged.has(id)) run.push(id);
  }
  insert();
  return out;
}

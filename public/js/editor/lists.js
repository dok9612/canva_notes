// What Enter, Tab and Backspace do in lists and quotes. Every function takes the note as
// blocks.js read it and a place in it, and returns the whole note after the edit with the
// place of the cursor: { lines, line, ch }. Null means "nothing special here".
import { scan } from './blocks.js';

/** What stands before an item's marker, as the lines after it repeat it. */
const leadOf = (note, item) => note.lines[item.line].slice(0, item.from).replace(/[^\s>]/g, ' ');
const isItem = (container) => Boolean(container) && !container.quote;
const boxOf = (item) => (item.task ? '[ ] ' : '');

// "1. 1. 1." is a style too: such a list keeps its one number.
const oneNumber = (list) => list.items.length > 1 && list.items.every((i) => i.number === list.items[0].number);

/** The marker of the item that comes after this one. */
function nextMarker(item) {
  if (item.number === null || oneNumber(item.list)) return item.marker;
  return `${item.number + 1}${item.marker.at(-1)}`;
}

/** Where an item's text and everything under it ends: the first line that is not part of it. */
function itemEnd(note, item) {
  let end = item.line + 1;
  for (let n = end; n < note.lines.length && note.info[n].stack.includes(item); n++) {
    if (note.lines[n].trim()) end = n + 1;
  }
  return end;
}

const childrenOf = (note, item) => {
  const found = [];
  for (let n = item.line + 1, end = itemEnd(note, item); n < end; n++) {
    const at = note.info[n].item;
    if (at?.parent === item) found.push(at);
  }
  return found;
};

// The innermost item that line `n` is part of.
const itemAt = (note, n) => note.info[n].item || note.info[n].stack.filter(isItem).at(-1) || null;

// Move a line sideways by some columns, leaving the ">" of a quote where it is.
function shift(text, columns) {
  if (!text.trim() || !columns) return text;
  const [quote] = /^(?:[ \t]*>[ \t]?)*/.exec(text);
  const rest = text.slice(quote.length);
  if (columns > 0) return quote + ' '.repeat(columns) + rest;
  const blanks = /^[ \t]*/.exec(rest)[0];
  const width = blanks.replace(/\t/g, '    ').length;
  return quote + ' '.repeat(Math.max(0, width + columns)) + rest.slice(blanks.length);
}

/**
 * Number the lists that have an item on one of the lines `at` one, two, three again, from
 * their first number on. What is under an item stays aligned when its number gets wider.
 * Lists that now begin on one of the lines `fresh` start at one.
 */
export function renumber(lines, at, fresh = []) {
  let out = lines;
  for (const n of [...fresh, ...at]) {
    const note = scan(out);
    const list = note.info[n]?.item?.list;
    if (!list?.ordered) continue;
    const restart = fresh.includes(n) && list.items[0].line === n;
    if (restart || !oneNumber(list)) out = numberFrom(note, list, restart ? 1 : list.items[0].number);
  }
  return out;
}

function numberFrom(note, list, first) {
  const lines = [...note.lines];
  list.items.forEach((item, i) => setMarker(lines, note, item, `${first + i}${item.marker.at(-1)}`));
  return lines;
}

// Write another marker for an item and move what is under it along.
function setMarker(lines, note, item, marker) {
  if (marker === item.marker) return;
  const text = lines[item.line];
  lines[item.line] = text.slice(0, item.from) + marker + text.slice(item.from + item.marker.length);
  const wider = marker.length - item.marker.length;
  for (let n = item.line + 1, end = itemEnd(note, item); n < end; n++) lines[n] = shift(lines[n], wider);
}

const splice = (lines, from, count, ...fresh) => [...lines.slice(0, from), ...fresh, ...lines.slice(from + count)];

// ---------- Enter ----------
/** Enter: carry on a list or quote, split an item, or step out of an empty one. */
export function enterKey(note, n, ch) {
  const { lines, info } = note;
  const text = lines[n];
  const { block, item, stack, start } = info[n];
  if (block || !stack.length) return null;

  // Before the marker: an empty line goes above.
  const own = item ? item.from : start;
  if (ch <= own && text.trim() && (ch < own || item)) {
    return { lines: splice(lines, n, 1, text.slice(0, ch).trimEnd(), text), line: n + 1, ch };
  }

  if (item && stack.at(-1) === item) {
    if (ch < item.body || !item.gapped) return null;
    const children = childrenOf(note, item);
    if (!text.slice(item.body).trim() && !children.length) return stepOut(note, n, item);
    const rest = text.slice(ch).trimStart();
    // At the end of an item with others under it, the new one is the first of those.
    const child = !rest && children[0]?.line === n + 1 ? children[0] : null;
    const like = child || item;
    const lead = `${leadOf(note, like)}${child ? child.marker : nextMarker(item)}${like.gap}${boxOf(like)}`;
    const next = splice(lines, n, 1, text.slice(0, ch), lead + rest);
    return { lines: renumber(next, [n + 1]), line: n + 1, ch: lead.length };
  }

  // Further text of an item, or a quote: the next line starts like this one.
  const lead = text.slice(0, start);
  if (!lead) return null;
  if (!text.slice(start).trim()) {
    if (!lead.includes('>')) return null;
    return leave(note, n, lead.replace(/>[ \t]*$/, ''));
  }
  const prefix = `${lead}${lead.endsWith('>') ? ' ' : ''}`.replace(/[^\s>]/g, ' ');
  return { lines: splice(lines, n, 1, text.slice(0, ch), prefix + text.slice(ch).trimStart()), line: n + 1, ch: prefix.length };
}

// Enter on an empty item: one level out, or out of the list altogether.
function stepOut(note, n, item) {
  const { parent } = item;
  if (!isItem(parent)) return leave(note, n, leadOf(note, item).replace(/[ \t]+$/, (blanks) => (parent ? blanks.slice(0, 1) : '')));
  const text = leadOf(note, parent) + nextMarker(parent) + parent.gap + boxOf(parent);
  return { lines: renumber(splice(note.lines, n, 1, text), [n], [n + 1]), line: n, ch: text.length };
}

// Line `n` becomes `text`, outside the list or quote. An empty line goes in between:
// without it Markdown would take what is typed next as part of the last item.
function leave(note, n, text) {
  const above = n > 0 && note.lines[n - 1].slice(note.info[n - 1].start).trim() && !note.info[n - 1].block;
  const fresh = above ? [text.trimEnd(), text] : [text];
  const line = n + fresh.length - 1;
  return { lines: renumber(splice(note.lines, n, 1, ...fresh), [line + 1]), line, ch: text.length };
}

/** Shift+Enter: a new line inside the same item or quote. */
export function breakKey(note, n, ch) {
  const { stack, item, start, block } = note.info[n];
  const text = note.lines[n];
  if (block || !stack.length || ch < (item ? item.body : start)) return null;
  const lead = item ? `${leadOf(note, item)}${' '.repeat(item.content - item.col)}` : text.slice(0, start);
  if (!lead) return null;
  return { lines: splice(note.lines, n, 1, text.slice(0, ch), lead + text.slice(ch).trimStart()), line: n + 1, ch: lead.length };
}

// ---------- Tab ----------
// The items on lines a to b. One that lies under another moves with it, so it is left out.
function itemsOn(note, a, b) {
  const found = new Set();
  for (let n = a; n <= b; n++) {
    if (!note.lines[n].trim() && a !== b) continue;
    const item = itemAt(note, n);
    if (item) found.add(item);
  }
  const under = (item) => { for (let p = item.parent; p; p = p.parent) if (found.has(p)) return true; return false; };
  return [...found].filter((item) => !under(item));
}

// Give an item another place: `lead` before it and another marker. Everything under it follows.
function move(lines, note, item, lead, marker) {
  const text = lines[item.line];
  lines[item.line] = lead + marker + text.slice(item.from + item.marker.length);
  const column = lead.replace(/\t/g, '    ').length;
  const by = column + marker.length - (item.col + item.marker.length);
  for (let n = item.line + 1, end = itemEnd(note, item); n < end; n++) lines[n] = shift(lines[n], by);
}

/** Tab: the items on lines a to b go under the item above them. */
export function indentItems(note, a, b) {
  return moveItems(note, a, b, (now, item, lines) => {
    const { above } = item;
    if (!above) return null;
    const last = childrenOf(now, above).at(-1);
    const marker = last ? nextMarker(last) : item.number === null ? item.marker : `1${item.marker.at(-1)}`;
    const lead = last ? leadOf(now, last) : leadOf(now, above) + ' '.repeat(above.content - above.col);
    move(lines, now, item, lead, marker);
    const first = item.list.items[0] === item;
    const next = item.list.items[1];
    // The rest of a list that lost its first item takes over that item's number.
    if (first && next) setMarker(lines, now, next, item.marker);
    return { at: [above.line, item.line, ...(first && next ? [next.line] : [])] };
  });
}

/** Shift+Tab: the items on lines a to b move out, next to the item they were under. */
export function outdentItems(note, a, b) {
  return moveItems(note, a, b, (now, item, lines) => {
    const { parent } = item;
    if (!isItem(parent)) {
      // Nothing to move out of; only take away stray indentation.
      const lead = leadOf(now, item);
      const flush = lead.replace(/[ \t]+$/, (blanks) => (parent ? blanks.slice(0, 1) : ''));
      if (flush === lead) return null;
      move(lines, now, item, flush, item.marker);
      return { at: [item.line] };
    }
    const marker = nextMarker(parent);
    const lead = leadOf(now, parent);
    const siblings = item.list.items.slice(item.list.items.indexOf(item) + 1);
    move(lines, now, item, lead, marker);
    // The items after it are now under it: line them up with its text.
    const by = lead.length + marker.length + item.gap.length - item.col;
    for (const next of siblings) {
      for (let n = next.line, end = itemEnd(now, next); n < end; n++) lines[n] = shift(lines[n], Math.max(0, by));
    }
    return { at: [parent.line, item.line], fresh: siblings.slice(0, 1).map((i) => i.line) };
  });
}

// Move the items one by one, reading the note afresh after each, then tidy the numbers.
function moveItems(note, a, b, step) {
  const places = itemsOn(note, a, b).map((item) => item.line);
  if (!places.length) return null;
  let { lines } = note;
  for (const n of places) {
    const now = scan(lines);
    const next = [...lines];
    const done = step(now, now.info[n].item, next);
    if (!done) continue;
    lines = renumber(next, done.at, done.fresh);
  }
  return { lines };
}

// ---------- Alt+Up and Alt+Down ----------
/**
 * Let the items on lines `a` to `b` change places with their neighbour above or below, with
 * everything under them. Returns { lines, shift }, or null when there is no such neighbour;
 * undefined when line `a` has no item.
 */
export function swapItems(note, a, b, down) {
  const { item, block } = note.info[a];
  if (!item || block) return undefined;
  const { items, ordered } = item.list;
  let last = item;
  for (const next of items) if (next.line > a && next.line <= b) last = next;
  const other = items[items.indexOf(down ? last : item) + (down ? 1 : -1)];
  if (!other || b >= itemEnd(note, last)) return null;
  const mine = [a, itemEnd(note, last)];
  const its = [other.line, itemEnd(note, other)];
  const [top, below] = down ? [mine, its] : [its, mine];
  const part = ([from, to]) => note.lines.slice(from, to);
  const lines = splice(note.lines, top[0], below[1] - top[0], ...part(below), ...part([top[1], below[0]]), ...part(top));
  const now = scan(lines);
  const list = now.info[top[0]].item?.list;
  const keep = !list || !ordered || oneNumber(item.list);
  return { lines: keep ? lines : numberFrom(now, list, items[0].number), shift: down ? below[1] - top[1] : top[0] - a };
}

// ---------- Backspace ----------
/** Backspace right after a marker takes the marker away; in front of indented text, one level of it. */
export function backspaceKey(note, n, ch) {
  const { item, stack, start, block } = note.info[n];
  const text = note.lines[n];
  if (block) return null;
  if (item && ch === item.body && item.gapped) {
    const lead = text.slice(0, item.from);
    const lines = splice(note.lines, n, 1, lead + text.slice(ch));
    const next = item.list.items[item.list.items.indexOf(item) + 1];
    return { lines: next ? renumber(lines, [next.line]) : lines, line: n, ch: lead.length };
  }
  if (item || !ch || ch !== start || !stack.length) return null;
  const lead = text.slice(0, start);
  if (!lead) return null;
  // Back to where the list or quote further out begins its text.
  const shorter = lead.trimEnd().endsWith('>') ? lead.trimEnd().slice(0, -1) : lead.slice(0, outerStart(stack, lead));
  return { lines: splice(note.lines, n, 1, shorter + text.slice(ch)), line: n, ch: shorter.length };
}

function outerStart(stack, lead) {
  const inner = stack.filter(isItem).filter((item) => item.content <= lead.length).at(-1);
  if (!inner) return 0;
  return inner.content < lead.length ? inner.content : inner.col;
}

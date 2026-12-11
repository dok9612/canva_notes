// What people do with whole lines: move them, copy them, delete them, turn them into
// comments. A code block stays a block: its lines move within it, and whoever has the cursor
// on a fence moves, copies or deletes the block as a whole.
import {
  EditorSelection, addCursorAbove, addCursorBelow, copyLineDown, copyLineUp, moveLineDown, moveLineUp,
} from '../../vendor/codemirror.mjs';
import { codeRange, isCode } from './blocks.js';
import { selectedCode } from './code.js';
import { blanks } from './indent.js';
import { renumber, swapItems } from './lists.js';
import { codeBlockAt, lineEdit, noteOf, placeOf, startOf } from './note.js';

/** The lines of a range as [first, last]; a range that ends at the start of a line does not take it in. */
export function linesOf(state, { from, to } = state.selection.main) {
  const a = placeOf(state, from);
  const b = placeOf(state, to);
  return [a.line, b.line > a.line && b.ch === 0 ? b.line - 1 : b.line];
}

// The same, with every block that is touched taken in as a whole.
function withBlocks(note, [from, to]) {
  const a = note.info[from].block;
  const b = note.info[to].block;
  return [a ? a.open : from, b ? Math.max(b.close, b.end) : to];
}

// ---------- moving and copying ----------
const moveProse = (down) => (view) => {
  const { state } = view;
  const note = noteOf(state);
  const [from, to] = withBlocks(note, linesOf(state));
  const swapped = swapItems(note, from, to, down);
  if (swapped) return moved(view, swapped.lines, swapped.shift, [from, to]);
  const next = down ? to + 1 : from - 1;
  if (swapped === null || next < 0 || next >= note.lines.length) return true;
  const [a, b] = withBlocks(note, [next, next]);
  const lines = [...note.lines];
  const other = lines.splice(a, b - a + 1);
  lines.splice(down ? from : to + 1 - other.length, 0, ...other);
  return moved(view, lines, down ? other.length : -other.length, [from, to]);
};

const copyProse = (down) => (view) => {
  const { state } = view;
  const note = noteOf(state);
  const [from, to] = withBlocks(note, linesOf(state));
  const { block } = note.info[from];
  // Two blocks right below one another are hard to tell apart.
  const part = [...(block ? [block.prefix.trimEnd()] : []), ...note.lines.slice(from, to + 1)];
  const lines = [...note.lines.slice(0, to + 1), ...part, ...note.lines.slice(to + 1)];
  return moved(view, renumber(lines, [from]), down ? part.length : 0, [from, to]);
};

// Put `lines` in place. What was selected on lines `from` to `to` is now `shift` lines further on.
function moved(view, lines, shift, [, to]) {
  const { state } = view;
  const place = (pos) => {
    const { line, ch, text } = placeOf(state, pos);
    if (line > to) return Math.min(startOf(lines, to + shift + 1), startOf(lines, lines.length) - 1);
    // A number in front may have become wider: count from the end of the line.
    return startOf(lines, line + shift) + Math.max(0, lines[line + shift].length - (text.length - ch));
  };
  const { anchor, head } = state.selection.main;
  view.dispatch({ ...lineEdit(state, { lines }, { userEvent: 'move.line' }), selection: EditorSelection.range(place(anchor), place(head)) });
  return true;
}

// In code, lines stay between the fences.
const inCode = (command, edge) => (view) => {
  const { state } = view;
  const stuck = state.selection.ranges.some((range) => {
    const block = codeBlockAt(state, range.head);
    const [a, b] = linesOf(state, range);
    const [first, end] = block ? codeRange(block) : [0, 0];
    return !block || a < first || b >= end || (edge < 0 && a === first) || (edge > 0 && b === end - 1);
  });
  if (!stuck) command(view);
  return true;
};

export const moveUp = { code: inCode(moveLineUp, -1), prose: moveProse(false) };
export const moveDown = { code: inCode(moveLineDown, 1), prose: moveProse(true) };
export const copyUp = { code: inCode(copyLineUp, 0), prose: copyProse(false) };
export const copyDown = { code: inCode(copyLineDown, 0), prose: copyProse(true) };

// ---------- deleting ----------
/** Delete the lines of all cursors. A block keeps one empty line of code at least. */
export function removeLines(view) {
  const { state } = view;
  const note = noteOf(state);
  const drop = new Set();
  for (const range of state.selection.ranges) {
    const lines = linesOf(state, range);
    const whole = lines.every((n) => isCode(note, n)) && note.info[lines[0]].block === note.info[lines[1]].block;
    const [from, to] = whole ? lines : withBlocks(note, lines);
    for (let n = from; n <= to; n++) drop.add(n);
  }
  const { line, ch } = placeOf(state, state.selection.main.head);
  const lines = [];
  let at = null;
  note.lines.forEach((text, n) => {
    const block = isCode(note, n) && !drop.has(note.info[n].block.open) ? note.info[n].block : null;
    const [first, end] = block ? codeRange(block) : [];
    const emptied = block && n === first && note.lines.slice(first, end).every((_, i) => drop.has(first + i));
    if (n >= line && at === null && (!drop.has(n) || emptied)) {
      // Below the last line of code is the fence: the cursor stays above it.
      const fence = isCode(note, line) && note.info[line].block.close === n;
      at = lines.length - (fence ? 1 : 0);
    }
    if (emptied) lines.push(block.prefix);
    else if (!drop.has(n)) lines.push(text);
  });
  if (!lines.length) lines.push('');
  at = Math.min(at ?? lines.length - 1, lines.length - 1);
  const fresh = renumber(lines, [at]);
  view.dispatch(lineEdit(state, { lines: fresh, line: at, ch: Math.min(ch, fresh[at].length) }, { userEvent: 'delete.line' }));
  return true;
}

// ---------- comments ----------
/** Cmd+/ in code: the selected lines become comments of their language, or code again. */
export function commentCode(view) {
  const all = selectedCode(view.state);
  const full = all.filter(({ text }) => text.trim());
  const lines = full.length ? full : all;
  const { line: mark, block } = lines[0]?.lang || {};
  if (!mark) return block ? wrapLines(view, lines, block) : true;

  if (full.length && lines.every(({ text }) => text.trimStart().startsWith(mark))) {
    return comment(view, lines.map(({ from, text }) => {
      const lead = blanks(text).length;
      const gap = text[lead + mark.length] === ' ' ? 1 : 0;
      return { from: from + lead, to: from + lead + mark.length + gap };
    }));
  }
  // The marks stand in one column, where the line with the least indentation begins.
  const column = Math.min(...lines.map(({ text }) => blanks(text).length));
  return comment(view, lines.map(({ from }) => ({ from: from + column, insert: `${mark} ` })));
}

/** Cmd+/ in prose: the selected lines go into <!-- -->, or come out of it. */
export function commentProse(view) {
  const { state } = view;
  const note = noteOf(state);
  const [from, to] = withBlocks(note, linesOf(state));
  const start = startOf(note.lines, from) + note.info[from].start;
  const end = startOf(note.lines, to) + note.lines[to].length;
  return wrapLines(view, [{ from: start, text: state.sliceDoc(start, Math.max(start, end)) }], ['<!--', '-->']);
}

// Put each piece of text between two marks, or take the marks away if they all have them.
function wrapLines(view, pieces, [open, close]) {
  const bare = ({ text }) => text.trim();
  const wrapped = pieces.every((p) => bare(p).length >= open.length + close.length && bare(p).startsWith(open) && bare(p).endsWith(close));
  return comment(view, pieces.flatMap(({ from, text }) => {
    const a = from + (text.length - text.trimStart().length);
    const b = Math.max(a, from + text.trimEnd().length);
    if (!wrapped) return [{ from: a, insert: `${open} ` }, { from: b, insert: ` ${close}` }];
    const inner = bare({ text }).slice(open.length, -close.length);
    const left = /^ /.test(inner) ? 1 : 0;
    const right = inner.length > left && / $/.test(inner) ? 1 : 0;
    return [{ from: a, to: a + open.length + left }, { from: b - close.length - right, to: b }];
  }));
}

// What was selected stays so; a cursor keeps its place in the text, between the marks.
function comment(view, spec) {
  const { state } = view;
  const changes = state.changes(spec);
  const opening = (pos) => spec.some((c) => c.from === pos && c.insert && !c.insert.startsWith(' '));
  const map = (pos) => changes.mapPos(pos, opening(pos) ? 1 : -1);
  const between = (pos) => map(pos) - (spec.filter((c) => c.from === pos && c.insert).length > 1 ? spec.at(-1).insert.length : 0);
  const selection = EditorSelection.create(
    state.selection.ranges.map((r) => (r.empty ? EditorSelection.cursor(between(r.head)) : EditorSelection.range(map(r.anchor), map(r.head)))),
    state.selection.mainIndex,
  );
  view.dispatch({ changes, selection, userEvent: 'input.comment', scrollIntoView: true });
  return true;
}

// ---------- more cursors ----------
// A cursor added above or below stays in the code the others are in.
const another = (command) => (view) => {
  const block = codeBlockAt(view.state, view.state.selection.main.head);
  if (!command(view) || !block) return true;
  const { ranges } = view.state.selection;
  const inside = ranges.filter((range) => codeBlockAt(view.state, range.head));
  if (inside.length && inside.length < ranges.length) view.dispatch({ selection: EditorSelection.create(inside) });
  return true;
};
export const cursorAbove = another(addCursorAbove);
export const cursorBelow = another(addCursorBelow);

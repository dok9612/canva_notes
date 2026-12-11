// Writing outside code blocks: Enter, Tab, Backspace and Home in lists and quotes, bold and
// the other marks, links, and a URL pasted over a word.
import { EditorSelection, EditorView, insertNewline } from '../../vendor/codemirror.mjs';
import { codeOf } from './code.js';
import { blanks } from './indent.js';
import { linesOf } from './lines.js';
import { backspaceKey, breakKey, enterKey, indentItems, outdentItems } from './lists.js';
import { codeBlockAt, composing, cursorOf, lineEdit, noteOf, placeOf, withoutSelection } from './note.js';

// Run a list command at the cursor, after deleting what is selected.
function atCursor(view, command, userEvent) {
  const { state } = view;
  if (state.selection.ranges.length > 1) return false;
  const cut = withoutSelection(state);
  const base = cut ? cut.state : state;
  const { line, ch } = placeOf(base, base.selection.main.head);
  const edit = command(noteOf(base), line, ch);
  if (!edit) return false;
  const spec = lineEdit(base, edit, { userEvent });
  if (cut) spec.changes = cut.changes.compose(base.changes(spec.changes));
  view.dispatch(spec);
  return true;
}

export const enter = (view) => atCursor(view, enterKey, 'input') || insertNewline(view);
export const breakLine = (view) => atCursor(view, breakKey, 'input') || insertNewline(view);
export const backspace = (view) => Boolean(cursorOf(view.state)) && atCursor(view, backspaceKey, 'delete.backward');

const moveWith = (command) => (view) => {
  const { state } = view;
  const edit = command(noteOf(state), ...linesOf(state));
  if (!edit) return false;
  view.dispatch(lineEdit(state, edit, { userEvent: 'input.indent' }));
  return true;
};
const listIn = moveWith(indentItems);
const listOut = moveWith(outdentItems);

// The lines of text that are selected, or that have a cursor: where their text begins, and how
// many of the (at most two) blanks in front of it are there for no list or quote.
function textLines(state) {
  const { lines, info } = noteOf(state);
  const rows = new Set();
  for (const range of state.selection.ranges) {
    const [first, last] = linesOf(state, range);
    for (let n = first; n <= last; n++) if (!info[n].block && lines[n].slice(info[n].start)) rows.add(n);
  }
  return [...rows].map((n) => {
    const { start, indent: more } = info[n];
    const lead = /\t$| {0,2}$/.exec(lines[n].slice(0, start))[0];
    return { from: state.doc.line(n + 1).from + start, spare: Math.min(more, lead.length) };
  });
}

/** Cmd+]: move list items in; elsewhere the lines, by two blanks. */
export function indent(view) {
  if (listIn(view)) return true;
  const changes = textLines(view.state).map(({ from }) => ({ from, insert: '  ' }));
  if (changes.length) view.dispatch({ changes, userEvent: 'input.indent' });
  return true;
}

/** Tab does the same with what is selected; with nothing selected it puts two blanks at the cursor. */
export function tab(view) {
  if (view.state.selection.ranges.some((range) => !range.empty)) return indent(view);
  if (!listIn(view)) view.dispatch(view.state.replaceSelection('  '), { scrollIntoView: true, userEvent: 'input' });
  return true;
}

/** Shift+Tab: move list items out; elsewhere the lines, by two blanks. */
export function shiftTab(view) {
  if (listOut(view)) return true;
  const changes = textLines(view.state).filter(({ spare }) => spare).map(({ from, spare }) => ({ from: from - spare, to: from }));
  if (changes.length) view.dispatch({ changes, userEvent: 'delete.dedent' });
  return true;
}

/** Home: where the text of the line begins, after its marker or indentation; then its very start. */
export const home = (select) => (view) => {
  const { state } = view;
  const { ranges, mainIndex } = state.selection;
  const move = (range) => {
    const { from, line } = placeOf(state, range.head);
    let { head } = view.moveToLineBoundary(range, false);
    // Already at the start of a row of wrapped text: on to the start of the whole line.
    if (head === range.head && head !== from) head = view.moveToLineBoundary(range, false, false).head;
    const { item, start } = noteOf(state).info[line];
    const code = codeOf(state, range.head);
    const text = code ? code.start + blanks(code.text).length : from + (item ? item.body : start);
    if (head < text) head = range.head === text ? (code ? code.start : from) : text;
    return select ? EditorSelection.range(range.anchor, head) : EditorSelection.cursor(head);
  };
  view.dispatch({ selection: EditorSelection.create(ranges.map(move), mainIndex), scrollIntoView: true, userEvent: 'select' });
  return true;
};

// ---------- bold, italic, code, strike ----------
const runBefore = (text, pos, char) => { let n = 0; while (text[pos - 1 - n] === char) n += 1; return n; };
const runAfter = (text, pos, char) => { let n = 0; while (text[pos + n] === char) n += 1; return n; };

// Does a run of that many marks include this one? "***" is bold and italic at once.
const includes = (run, mark) => (mark === '*' ? run % 2 === 1 : run >= mark.length);

// The marks around (or at the ends of) text[a..b]: how many characters to take away, or null.
function markedWith(text, a, b, mark) {
  for (const char of mark[0] === '*' ? ['*', '_'] : [mark[0]]) {
    const outside = Math.min(runBefore(text, a, char), runAfter(text, b, char));
    if (includes(outside, mark)) return { at: [a - mark.length, b] };
    const inside = Math.min(runAfter(text, a, char), runBefore(text, b, char));
    if (b - a > 2 * inside && includes(inside, mark)) return { at: [a, b - mark.length] };
  }
  return null;
}

// The pieces of a selection that can be marked: of every line its text, without list
// markers, quote marks and the blanks around it. One that has `mark` at one end inside of the
// selection and at the other outside takes in both.
function pieces(state, { from, to }, mark) {
  const note = noteOf(state);
  const [first, last] = linesOf(state, { from, to });
  const found = [];
  for (let n = first; n <= last; n++) {
    const { block, item, start } = note.info[n];
    const line = state.doc.line(n + 1);
    const a = Math.max(from, line.from + (item ? item.body : start));
    const b = Math.min(to, line.to);
    const text = a < b ? state.sliceDoc(a, b) : '';
    if (block || !text.trim()) continue;
    const [x, y] = [a + text.length - text.trimStart().length, a + text.trimEnd().length];
    const at = (pos) => state.sliceDoc(pos, pos + mark.length) === mark;
    const [left, right] = [x - mark.length >= line.from && at(x - mark.length), at(y)];
    const size = mark.length;
    if (left && !right && at(y - size)) found.push([x - size, y]);
    else if (right && !left && at(x)) found.push([x, y + size]);
    else found.push([x, y]);
  }
  return found;
}

const toggle = (mark) => (view) => {
  const { state } = view;
  if (codeBlockAt(state, state.selection.main.head)) return true;
  const doc = state.doc.toString();
  view.dispatch(state.changeByRange((range) => {
    if (range.empty) return atWord(state, doc, range.head, mark);
    const parts = pieces(state, range, mark);
    const marks = parts.map(([a, b]) => markedWith(doc, a, b, mark));
    const off = parts.length > 0 && marks.every(Boolean);
    const changes = parts.flatMap(([a, b], i) => {
      if (off) return marks[i].at.map((at) => ({ from: at, to: at + mark.length }));
      return marks[i] ? [] : wrap(doc, a, b, mark);
    });
    const set = state.changes(changes);
    if (!parts.length) return { changes, range };
    // What was selected is selected still: one piece without its marks, several with them.
    const side = parts.length > 1 ? -1 : 1;
    const [from, to] = [set.mapPos(parts[0][0], side), set.mapPos(parts.at(-1)[1], -side)];
    return { changes, range: range.anchor <= range.head ? EditorSelection.range(from, to) : EditorSelection.range(to, from) };
  }), { userEvent: 'input.mark', scrollIntoView: true });
  return true;
};

// Code that has a backtick in it needs two around it.
function wrap(doc, a, b, mark) {
  const both = mark === '`' && doc.slice(a, b).includes('`');
  return [{ from: a, insert: both ? '`` ' : mark }, { from: b, insert: both ? ' ``' : mark }];
}

// Nothing is selected: the word the cursor is in, or an empty pair of marks to type into.
function atWord(state, doc, pos, mark) {
  const char = mark[0];
  const size = mark.length;
  const before = runBefore(doc, pos, char);
  const after = runAfter(doc, pos, char);
  if (before >= size && before === after) {
    return { changes: { from: pos - size, to: pos + size }, range: EditorSelection.cursor(pos - size) };
  }
  // At the end of marked text: step out of it.
  if (includes(after, mark) && pos && /\S/.test(doc[pos - 1])) return { range: EditorSelection.cursor(pos + size) };
  const word = state.wordAt(pos);
  if (!word) return { changes: { from: pos, insert: mark + mark }, range: EditorSelection.cursor(pos + size) };
  const marked = markedWith(doc, word.from, word.to, mark);
  const changes = state.changes(marked ? marked.at.map((at) => ({ from: at, to: at + size })) : wrap(doc, word.from, word.to, mark));
  return { changes, range: EditorSelection.cursor(changes.mapPos(pos, pos === word.from ? 1 : -1)) };
}

export const bold = toggle('**');
export const italic = toggle('*');
export const inlineCode = toggle('`');
export const strike = toggle('~~');

// Typing one of these over selected text puts it around the text instead of in its place.
const AROUND = { '*': '*', _: '_', '~': '~', '=': '=', '[': ']', '(': ')', '"': '"' };

export const wrapSelection = EditorView.inputHandler.of((view, from, to, text) => {
  const { state } = view;
  if (from === to || !AROUND[text] || composing(view)) return false;
  const { ranges, main } = state.selection;
  if (ranges.length > 1 || main.from !== from || main.to !== to || codeBlockAt(state, from) || codeBlockAt(state, to)) return false;
  if (state.sliceDoc(from, to).includes('\n') || !state.sliceDoc(from, to).trim()) return false;
  view.dispatch({
    changes: [{ from, insert: text }, { from: to, insert: AROUND[text] }],
    selection: EditorSelection.range(main.anchor + 1, main.head + 1), userEvent: 'input.type', scrollIntoView: true,
  });
  return true;
});

// ---------- links ----------
const LINK = /\[((?:[^[\]\\\n]|\\.)*)\]\(([^()\n]*(?:\([^()\n]*\)[^()\n]*)*)\)/g;
const isUrl = (text) => /^(?:https?:\/\/|mailto:)\S+$/i.test(text);

/** Cmd+K: make the selection or the word a link, or take the link away. */
export function link(view) {
  const { state } = view;
  const { main } = state.selection;
  if (codeBlockAt(state, main.head)) return true;
  const line = state.doc.lineAt(main.head);
  for (const m of line.text.matchAll(LINK)) {
    const from = line.from + m.index;
    const to = from + m[0].length;
    if (main.from < from || main.to > to || line.text[m.index - 1] === '!') continue;
    const at = Math.min(Math.max(main.head - 1, from), from + m[1].length);
    view.dispatch({ changes: { from, to, insert: m[1] }, selection: { anchor: at }, userEvent: 'input.link', scrollIntoView: true });
    return true;
  }
  const { from, to } = main.empty ? state.wordAt(main.head) || main : main;
  const text = state.sliceDoc(from, to);
  if (text.includes('\n')) return true;
  const [insert, at] = isUrl(text) ? [`[](${text})`, 1] : [`[${text}]()`, text ? text.length + 3 : 1];
  view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + at }, userEvent: 'input.link', scrollIntoView: true });
  return true;
}

/** A URL pasted over selected text makes that text a link. */
export function pasteLink(view, pasted) {
  const url = pasted.trim();
  const { state } = view;
  const { from, to, empty } = state.selection.main;
  const text = state.sliceDoc(from, to);
  if (empty || !isUrl(url) || !text.trim() || text.includes('\n') || isUrl(text) || codeBlockAt(state, from)) return false;
  const insert = `[${text}](${/[()]/.test(url) ? `<${url}>` : url})`;
  view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, userEvent: 'input.paste', scrollIntoView: true });
  return true;
}

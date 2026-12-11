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

/** Tab: move list items in; elsewhere two blanks. */
export function tab(view) {
  if (listIn(view)) return true;
  view.dispatch(view.state.replaceSelection('  '), { scrollIntoView: true, userEvent: 'input' });
  return true;
}

/** Shift+Tab: move list items out; elsewhere take away two blanks at the start of the line. */
export function shiftTab(view) {
  if (listOut(view)) return true;
  const { state } = view;
  const { from, text } = placeOf(state, state.selection.main.head);
  const lead = /^(?: {1,2}|\t)/.exec(text)?.[0].length;
  if (lead) view.dispatch({ changes: { from, to: from + lead }, userEvent: 'delete.dedent' });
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
// markers, quote marks and the blanks around it.
function pieces(state, { from, to }) {
  const note = noteOf(state);
  const [first, last] = linesOf(state, { from, to });
  const found = [];
  for (let n = first; n <= last; n++) {
    const { block, item, start } = note.info[n];
    const line = state.doc.line(n + 1);
    const a = Math.max(from, line.from + (item ? item.body : start));
    const b = Math.min(to, line.to);
    const text = a < b ? state.sliceDoc(a, b) : '';
    if (!block && text.trim()) found.push([a + text.length - text.trimStart().length, a + text.trimEnd().length]);
  }
  return found;
}

const toggle = (mark) => (view) => {
  const { state } = view;
  if (codeBlockAt(state, state.selection.main.head)) return true;
  const doc = state.doc.toString();
  view.dispatch(state.changeByRange((range) => {
    if (range.empty) return atWord(state, doc, range.head, mark);
    const parts = pieces(state, range);
    const marks = parts.map(([a, b]) => markedWith(doc, a, b, mark));
    const off = parts.length > 0 && marks.every(Boolean);
    const changes = parts.flatMap(([a, b], i) => {
      if (off) return marks[i].at.map((at) => ({ from: at, to: at + mark.length }));
      return marks[i] ? [] : wrap(doc, a, b, mark);
    });
    const set = state.changes(changes);
    if (!parts.length) return { changes, range };
    // What was selected is selected still, without the marks.
    const [from, to] = [set.mapPos(parts[0][0], 1), set.mapPos(parts.at(-1)[1], -1)];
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

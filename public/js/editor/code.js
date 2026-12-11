// Writing inside code blocks: indentation, brackets, comments, and what Enter, Tab, Backspace
// and a pasted piece of code do there. Every command works at all cursors at once, and knows
// that a block in a list or a quote has something in front of each of its lines (the prefix).
import {
  EditorSelection, EditorState, EditorView, Prec, closeBrackets, deleteBracketPair, findClusterBreak, insertBracket,
} from '../../vendor/codemirror.mjs';
import { codeAt, codeLines, codeRange, isCode } from './blocks.js';
import { blanks, fit, newline, reindent, unitOf, widthOf } from './indent.js';
import { codeBlockAt, composing, cursorOf, followUp, noteOf, placeOf } from './note.js';
import { settings } from '../settings.js';

/**
 * The code a position is in; null when it is not in code.
 *   block, lang   the block (blocks.js) and its language
 *   lines, row    the code without what is put in front of it, and which of its lines we are in
 *   start         where the code of that line begins in the note
 *   text, col     the code of that line, and where in it we are
 */
export function codeOf(state, pos) {
  const note = noteOf(state);
  const at = placeOf(state, pos);
  if (!isCode(note, at.line)) return null;
  const block = codeAt(note, at.line);
  const { start } = note.info[at.line];
  return {
    block, lang: block.lang, lines: codeLines(note, block), row: at.line - codeRange(block)[0],
    start: at.from + start, text: at.text.slice(start), col: Math.max(0, at.ch - start),
  };
}

const { cursor } = EditorSelection;

// Run `command(range)` at every cursor; it returns { from, to, insert, at } with `at` being
// where the cursor goes, counted from `from`.
function everywhere(view, userEvent, command) {
  const { state } = view;
  view.dispatch(state.changeByRange((range) => {
    const { from = range.from, to = range.to, insert = '', at = insert.length } = command(range);
    return { changes: { from, to, insert }, range: cursor(from + at) };
  }), { scrollIntoView: true, userEvent });
  return true;
}

// ---------- Enter ----------
export function enter(view) {
  const { state } = view;
  const here = cursorOf(state) && codeOf(state, state.selection.main.head);
  if (here && !here.text.slice(here.col).trim() && enterAfterWord(view, here)) return true;

  return everywhere(view, 'input', (range) => {
    const at = codeOf(state, range.from);
    if (!at) return { insert: '\n' };
    const { block, lang, lines, row, start, text, col } = at;
    const end = placeOf(state, range.to);
    const before = text.slice(0, col);
    const after = end.text.slice(end.ch);
    const { indent, close } = newline(lang, lines.slice(0, row), before, after, unitOf(lang, lines));
    const insert = `\n${block.prefix}${indent}`;
    // A line of nothing but blanks is left empty.
    if (!before.trim()) return { from: start, insert };
    if (close !== undefined) return { insert: `${insert}\n${block.prefix}${close}`, at: insert.length };
    return { to: range.to + blanks(after).length, insert };
  });
}

// "fi", "done", "end" and the like move to where they belong once the line is finished.
function enterAfterWord(view, { block, lang, lines, row, start, text, col }) {
  const above = lines.slice(0, row);
  const lead = reindent(lang, above, text.slice(0, col), '\n');
  const old = blanks(text);
  if (lead === null || lead === old) return false;
  const below = start + col + 1 + block.prefix.length;
  const typed = {
    changes: { from: start + col, insert: `\n${block.prefix}${old}` },
    selection: cursor(below + old.length), scrollIntoView: true, userEvent: 'input',
  };
  followUp(view, typed, () => {
    const { indent } = newline(lang, above, lead + text.slice(old.length, col), '', unitOf(lang, lines));
    return {
      changes: [{ from: start, to: start + old.length, insert: lead }, { from: below, to: below + old.length, insert: indent }],
      selection: cursor(below + lead.length - old.length + indent.length),
    };
  });
  return true;
}

// ---------- Tab, Backspace, Delete ----------
/** The lines of code that are selected, or that have a cursor: { from, text, lang, unit }. */
export function selectedCode(state) {
  const found = new Map();
  for (const { from, to } of state.selection.ranges) {
    for (let line = state.doc.lineAt(from); ; line = state.doc.line(line.number + 1)) {
      // A selection that ends at the start of a line does not take that line in.
      if (line.from > from && line.from === to) break;
      const code = !found.has(line.number) && codeOf(state, line.from);
      if (code) found.set(line.number, { from: code.start, text: code.text, lang: code.lang, unit: unitOf(code.lang, code.lines) });
      if (line.to >= to) break;
    }
  }
  return [...found.values()];
}

// Take one level of indentation away: how many characters to cut from these blanks.
function oneLevel(lead, unit) {
  if (lead.endsWith('\t')) return 1;
  const size = widthOf(unit);
  const target = (Math.ceil(widthOf(lead) / size) - 1) * size;
  let cut = 0;
  while (cut < lead.length && widthOf(lead.slice(0, lead.length - cut)) > target) cut += 1;
  return cut;
}

function shift(view, deeper) {
  const { state } = view;
  const changes = [];
  for (const { from, text, unit } of selectedCode(state)) {
    const lead = blanks(text);
    if (deeper && text.trim()) changes.push({ from, insert: unit });
    if (!deeper && lead) changes.push({ from, to: from + oneLevel(lead, unit) });
  }
  if (changes.length) view.dispatch({ changes, userEvent: deeper ? 'input.indent' : 'delete.dedent', scrollIntoView: true });
  return true;
}

/** Tab: blanks up to the next stop, or one level more for every selected line. */
export function tab(view) {
  const { state } = view;
  if (state.selection.ranges.some((range) => !range.empty)) return shift(view, true);
  return everywhere(view, 'input.indent', (range) => {
    const here = codeOf(state, range.head);
    if (!here) return { insert: '  ' };
    const unit = unitOf(here.lang, here.lines);
    const column = widthOf(here.text.slice(0, here.col).replace(/[^\t]/g, ' '));
    return { insert: unit === '\t' ? unit : ' '.repeat(unit.length - (column % unit.length)) };
  });
}
export const indent = (view) => shift(view, true);
export const shiftTab = (view) => shift(view, false);

// Holding Backspace down clears the code, but stops at the fence.
let held = false;
export const watchRepeat = Prec.highest(EditorView.domEventHandlers({ keydown(e) { held = e.repeat; return false; } }));

export function backspace(view) {
  const { state } = view;
  if (settings.closeBrackets && deleteBracketPair(view)) return true;
  const here = cursorOf(state) && codeOf(state, state.selection.main.head);
  if (here && !here.row && !here.col) return atBlockStart(view, here);
  return everywhere(view, 'delete.backward', (range) => {
    if (!range.empty) return {};
    const line = state.doc.lineAt(range.head);
    const ch = range.head - line.from;
    const code = codeOf(state, range.head);
    if (code?.row && !code.col) return { from: line.from - 1, to: code.start };
    const lead = code ? code.text.slice(0, code.col) : 'prose';
    if (!lead.trim()) return { from: range.head - oneLevel(lead, unitOf(code.lang, code.lines)) };
    return { from: ch ? line.from + findClusterBreak(line.text, ch, false) : Math.max(0, range.head - 1) };
  });
}

// At the very start of the code there is only the fence to delete. An empty block goes as a
// whole; an empty first line goes; otherwise nothing happens, so that the block stays one.
function atBlockStart(view, { block, lines, start }) {
  const { state } = view;
  if (lines.every((text) => !text.trim())) {
    if (held) return true;
    const open = state.doc.line(block.open + 1);
    const from = open.from + noteOf(state).info[block.open].start;
    view.dispatch({
      changes: { from, to: state.doc.line((block.close < 0 ? block.end : block.close) + 1).to },
      selection: cursor(from), scrollIntoView: true, userEvent: 'delete.backward',
    });
  } else if (!lines[0].trim()) {
    const line = state.doc.lineAt(start);
    view.dispatch({ changes: { from: line.from, to: line.to + 1 }, scrollIntoView: true, userEvent: 'delete.backward' });
    const next = codeOf(view.state, line.from);
    if (next) view.dispatch({ selection: cursor(next.start) });
  }
  return true;
}

/** Delete at the end of a line takes the next one up, without what stands before its code. */
export function deleteForward(view) {
  const { state } = view;
  const { main, ranges } = state.selection;
  if (ranges.length > 1 || !main.empty) return false;
  const line = state.doc.lineAt(main.head);
  if (main.head < line.to) return false;
  const next = line.number < state.doc.lines ? codeOf(state, line.to + 1) : null;
  // Below the last line is the fence: leave it alone.
  if (next && next.start > line.to + 1) view.dispatch({ changes: { from: main.head, to: next.start }, userEvent: 'delete.forward' });
  return !next || next.start > line.to + 1;
}

/** Cmd+Backspace: clear the line up to the cursor. */
export function clearLine(view) {
  const { state } = view;
  if (state.selection.ranges.some((range) => !range.empty || !codeOf(state, range.head)?.col)) return backspace(view);
  return everywhere(view, 'delete.backward', (range) => ({ from: codeOf(state, range.head).start }));
}

// ---------- typing ----------
// Characters after which the line may have to move: "else:", "elif ", a closing bracket.
const MOVERS = new Set([':', ' ', '(', '*', ')', ']', '}', '>', ';']);

function onType(view, from, to, text, insert) {
  if (!MOVERS.has(text) || from !== to || composing(view)) return false;
  const { state } = view;
  const here = cursorOf(state) && codeOf(state, from);
  if (!here) return false;
  const line = here.text.slice(0, here.col) + text;
  const lead = reindent(here.lang, here.lines.slice(0, here.row), line, text);
  if (lead === null || lead === blanks(here.text)) return false;
  followUp(view, (settings.closeBrackets && insertBracket(state, text)) || insert(), () => ({
    changes: { from: here.start, to: here.start + blanks(here.text).length, insert: lead },
  }));
  return true;
}

// An empty line of a block in a list may lack the blanks that keep it in there. They have to
// come back with the first thing typed on it, or the text would end the list, and the block.
const keepInBlock = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !['type', 'paste', 'indent', 'complete'].some((way) => tr.isUserEvent(`input.${way}`))) return tr;
  const { startState: state } = tr;
  const { main } = state.selection;
  const line = state.doc.lineAt(main.from);
  if (!main.empty || line.text.trim()) return tr;
  const block = codeBlockAt(state, main.head);
  if (!block || line.length >= block.prefix.length || block.prefix.trim()) return tr;
  if (tr.newDoc.lineAt(line.from).text === line.text) return tr;
  return [tr, { changes: { from: line.from, insert: block.prefix.slice(line.length) }, sequential: true }];
});

// ---------- brackets and quotes ----------
const PREFIXES = ['f', 'r', 'b', 'u', 'rb', 'br', 'fr', 'rf', 't'].flatMap((p) => [p, p.toUpperCase()]);
const PAIRS = {
  python: ['(', '[', '{', '"', "'", '"""', "'''"],
  javascript: ['(', '[', '{', '"', "'", '`'], typescript: ['(', '[', '{', '"', "'", '`'],
  go: ['(', '[', '{', '"', "'", '`'], bash: ['(', '[', '{', '"', "'", '`'], sql: ['(', '"', "'", '`'],
  rust: ['(', '[', '{', '"'], text: ['(', '[', '{'], markdown: ['(', '[', '{'], '': ['(', '[', '{'],
  html: ['"', "'"], xml: ['"', "'"],
};
// In f"|" the quote that follows ends the string: a bracket may close itself in front of it.
export const IN_FSTRING = /^(?:[^'"#]|(['"])(?:\\.|(?!\1)[^\\])*\1)*\b(?:[ft]r?|r[ft])(['"])(?:\\.|(?!\2)[^\\])*$/i;
const pairsIn = (id, text) => ({
  brackets: PAIRS[id] || ['(', '[', '{', '"', "'"],
  before: `)]}:;>,${id === 'python' && IN_FSTRING.test(text) ? '"\'' : ''}`,
  stringPrefixes: id === 'python' ? PREFIXES : [],
});
const none = [{ closeBrackets: { brackets: [] }, commentTokens: {} }];

// In code every language has its own pairs; in prose there are none.
const bracketRules = Prec.highest(EditorState.languageData.of((state, pos) => {
  const block = codeBlockAt(state, pos);
  if (!block) return none;
  const line = state.doc.lineAt(pos);
  return [{ closeBrackets: pairsIn(block.lang.id, line.text.slice(0, pos - line.from)), commentTokens: {} }];
}));

// ---------- copying and pasting ----------
// Copying with nothing selected takes the whole line; pasting that puts it above the line of
// the cursor. This is the line that was copied so.
let copiedLine = null;

// Code is copied without what the list or the quote around it has in front of its lines.
const copying = EditorView.clipboardOutputFilter.of((text, state) => {
  const { main, ranges } = state.selection;
  const block = codeBlockAt(state, main.from);
  const alone = ranges.length === 1 && block && block === codeBlockAt(state, main.to);
  const prefix = alone ? block.prefix : '';
  const copied = prefix ? text.split('\n').map((line, i) => {
    if (i || main.empty || main.from === state.doc.lineAt(main.from).from) return line.startsWith(prefix) ? line.slice(prefix.length) : line.slice(prefix.trimEnd().length);
    return line;
  }).join('\n') : text;
  copiedLine = alone && main.empty ? copied : null;
  return copied;
});

/**
 * Put a piece of code in at the cursor: in front of its lines comes what the block has there,
 * and a piece pasted where a line begins is moved to that line's indentation.
 */
export function pasteCode(view, text) {
  const { state } = view;
  const { from, to } = state.selection.main;
  const here = codeOf(state, from);
  if (!here || state.selection.ranges.length > 1) return false;
  const { prefix } = here.block;
  if (from === to && text === copiedLine) {
    const insert = `${text ? prefix : prefix.trimEnd()}${text}\n`;
    view.dispatch({
      changes: { from: state.doc.lineAt(from).from, insert }, selection: cursor(from + insert.length),
      scrollIntoView: true, userEvent: 'input.paste',
    });
    return true;
  }
  const lead = here.text.slice(0, here.col);
  const fitting = !lead.trim() && Boolean(text.trim());
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const insert = (fitting ? fit(lines, lead) : lines).map((line, i) => {
    if (!i) return line;
    return (line ? prefix : prefix.trimEnd()) + line;
  }).join('\n');
  const start = fitting ? here.start : from;
  view.dispatch({ changes: { from: start, to, insert }, selection: cursor(start + insert.length), scrollIntoView: true, userEvent: 'input.paste' });
  return true;
}

// ---------- the extension ----------
export function codeEditing() {
  return [
    watchRepeat, keepInBlock, bracketRules, copying,
    Prec.high(EditorView.inputHandler.of(onType)),
    settings.closeBrackets ? closeBrackets() : [],
  ];
}

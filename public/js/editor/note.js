// The note as the open editor holds it: its structure (blocks.js), read again after every
// change, and the ways the other parts look things up in it and edit it line by line.
import {
  EditorSelection, StateField, Transaction, isolateHistory,
} from '../../vendor/codemirror.mjs';
import { codeAt, isCode, scan } from './blocks.js';

export const noteField = StateField.define({
  create: (state) => scan(state.doc.toJSON()),
  update: (note, tr) => (tr.docChanged ? scan(tr.newDoc.toJSON()) : note),
});
export const noteOf = (state) => state.field(noteField);

/** Where a position is: its line (counted from 0), the character in it, and the line itself. */
export function placeOf(state, pos) {
  const line = state.doc.lineAt(pos);
  return { line: line.number - 1, ch: pos - line.from, from: line.from, text: line.text };
}

/** The code block a position is in, if it is on a line of code (not on a fence). */
export function codeBlockAt(state, pos) {
  const line = state.doc.lineAt(pos).number - 1;
  const note = noteOf(state);
  return isCode(note, line) ? codeAt(note, line) : null;
}

/** Where the cursor is, if it is a single one with nothing selected. */
export function cursorOf(state) {
  const { ranges, main } = state.selection;
  return ranges.length === 1 && main.empty ? placeOf(state, main.head) : null;
}

// The browser is in the middle of entering a character (Japanese, Korean, an accent):
// nothing automatic may happen then. On Android every word is entered that way.
const android = typeof navigator === 'object' && /Android\b/.test(navigator.userAgent);
export const composing = (view) => (android ? view.composing : view.compositionStarted);

// ---------- editing whole lines ----------
/** The start of line `n` in a text given as lines. */
export function startOf(lines, n) {
  let at = 0;
  for (let i = 0; i < n; i++) at += lines[i].length + 1;
  return at;
}

// The smallest change that turns one text into another.
function difference(before, after, offset = 0) {
  const most = Math.min(before.length, after.length);
  let head = 0;
  while (head < most && before[head] === after[head]) head += 1;
  let tail = 0;
  while (tail < most - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
  return { from: offset + head, to: offset + before.length - tail, insert: after.slice(head, after.length - tail) };
}

/**
 * A transaction that makes the note consist of `lines`, with the cursor at `line`, `ch`
 * (or wherever it ends up by itself when they are left out).
 */
export function lineEdit(state, { lines, line, ch }, more = {}) {
  const old = noteOf(state).lines;
  let changes;
  if (old.length === lines.length) {
    changes = [];
    let at = 0;
    for (let n = 0; n < old.length; n++) {
      if (old[n] !== lines[n]) changes.push(difference(old[n], lines[n], at));
      at += old[n].length + 1;
    }
  } else {
    changes = difference(old.join('\n'), lines.join('\n'));
  }
  const spec = { changes, scrollIntoView: true, userEvent: 'input', ...more };
  if (line !== undefined) spec.selection = EditorSelection.cursor(startOf(lines, line) + ch);
  return spec;
}

/**
 * What the person typed goes in first, then what the editor makes of it, as a step of its
 * own: one undo takes back the automatic part only.
 */
export function followUp(view, typed, next) {
  view.dispatch(typed);
  const spec = next(view.state);
  if (!spec) return;
  const annotations = [isolateHistory.of('full'), Transaction.userEvent.of('input.auto')];
  view.dispatch({ ...spec, userEvent: undefined, annotations: annotations.concat(spec.annotations || []) });
  // Setting the selection once more makes the history note it down, for redo.
  view.dispatch({ selection: view.state.selection });
}

/** The state with the selection deleted, and the change that does it; null when nothing is selected. */
export function withoutSelection(state) {
  if (state.selection.main.empty) return null;
  const tr = state.update(state.replaceSelection(''));
  return { state: tr.state, changes: tr.changes };
}

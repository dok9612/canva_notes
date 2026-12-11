// Writing outside code blocks: Enter, Tab and Backspace in lists, bold and the other marks,
// links, and moving lines.
import { EditorSelection, insertNewline } from '../../vendor/codemirror.mjs';
import { backspaceKey, breakKey, enterKey, indentItems, outdentItems } from './lists.js';
import { cursorOf, lineEdit, noteOf, placeOf, withoutSelection } from './note.js';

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

// The lines of the main selection; one that ends at the start of a line does not take it in.
function selectedLines(state) {
  const { from, to } = state.selection.main;
  const a = placeOf(state, from);
  const b = placeOf(state, to);
  return [a.line, b.line > a.line && b.ch === 0 ? b.line - 1 : b.line];
}

const moveWith = (command) => (view) => {
  const { state } = view;
  const edit = command(noteOf(state), ...selectedLines(state));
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

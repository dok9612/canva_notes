// Puts the editor together: everything that is in effect while a text box is being edited.
import {
  Compartment, EditorState, EditorView, bracketMatching, dropCursor, highlightSelectionMatches, history,
  placeholder, rectangularSelection,
} from '../../vendor/codemirror.mjs';
import { codeEditing } from './code.js';
import { completion } from './complete.js';
import { fences } from './fence.js';
import { keys } from './keys.js';
import { look } from './look.js';
import { notes } from './markdown.js';
import { codeBlockAt, noteField } from './note.js';
import { languageButtons } from './picker.js';
import { wrapSelection } from './prose.js';
import { settings } from '../settings.js';

// What depends on the settings, so that it can change while a box is open.
const bySettings = new Compartment();
const chosen = () => [codeEditing(), settings.closeBrackets ? wrapSelection : []];

/** The settings changed: take them over in an open editor. */
export const applySettings = (view) => view.dispatch({ effects: bySettings.reconfigure(chosen()) });

// Phones and spell checkers leave code alone; prose is corrected as anywhere else.
const contentAttributes = EditorView.contentAttributes.compute([noteField, 'selection'], (state) => {
  const prose = !codeBlockAt(state, state.selection.main.head);
  return {
    class: 'editor', 'aria-label': 'Text box contents (Markdown). Press Escape when done.',
    spellcheck: String(prose), autocorrect: prose ? 'on' : 'off', autocapitalize: prose ? 'sentences' : 'off',
  };
});

/**
 * @param {{ boxId: string, finish: () => void, onChange: (text: string) => void,
 *   onPaste: (view: EditorView, event: ClipboardEvent) => boolean, onDrag: (on: boolean) => void,
 *   onDrop: (view: EditorView, event: DragEvent) => boolean, onBlur: (event: FocusEvent) => void }} app
 */
export function extensions({ boxId, finish, onChange, onPaste, onDrag, onDrop, onBlur }) {
  return [
    noteField,
    history(),
    EditorState.allowMultipleSelections.of(true),
    EditorState.tabSize.of(4),
    EditorView.lineWrapping,
    EditorView.clickAddsSelectionRange.of((e) => e.altKey && !e.shiftKey),
    rectangularSelection({ eventFilter: (e) => e.altKey && e.shiftKey && !e.button }),
    dropCursor(),
    placeholder('Type here. Markdown works.'),
    contentAttributes,
    fences(boxId),
    completion(boxId),
    languageButtons({ boxId, left: (to) => onBlur({ relatedTarget: to }) }),
    keys({ boxId, finish }),
    bySettings.of(chosen()),
    look,
    notes(),
    bracketMatching({ brackets: '()[]{}' }),
    highlightSelectionMatches({ wholeWords: true, minSelectionLength: 2 }),
    EditorView.updateListener.of((update) => { if (update.docChanged) onChange(update.state.doc.toString()); }),
    EditorView.domEventHandlers({
      paste: (e, view) => onPaste(view, e),
      dragstart: () => onDrag(true),
      dragend: () => onDrag(false),
      drop: (e, view) => onDrop(view, e),
      blur: (e) => { onBlur(e); return false; },
    }),
  ];
}

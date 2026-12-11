// Puts the editor together: everything that is in effect while a text box is being edited.
import {
  EditorState, EditorView, history, markdown, markdownLanguage, placeholder,
} from '../../vendor/codemirror.mjs';
import { fences } from './fence.js';
import { keys } from './keys.js';
import { noteField } from './note.js';

/**
 * @param {{ boxId: string, finish: () => void, onChange: (text: string) => void,
 *   onPaste: (view: EditorView, event: ClipboardEvent) => boolean, onBlur: (event: FocusEvent) => void }} app
 */
export function extensions({ boxId, finish, onChange, onPaste, onBlur }) {
  return [
    noteField,
    history(),
    EditorState.allowMultipleSelections.of(true),
    EditorState.tabSize.of(4),
    EditorView.lineWrapping,
    placeholder('Type here. Markdown works.'),
    EditorView.contentAttributes.of({
      class: 'editor', 'aria-label': 'Text box contents (Markdown). Press Escape when done.',
    }),
    fences(boxId),
    keys({ boxId, finish }),
    markdown({ base: markdownLanguage, addKeymap: false, completeHTMLTags: false, pasteURLAsLink: false }),
    EditorView.updateListener.of((update) => { if (update.docChanged) onChange(update.state.doc.toString()); }),
    EditorView.domEventHandlers({
      paste: (e, view) => onPaste(view, e),
      blur: (e) => { onBlur(e); return false; },
    }),
  ];
}

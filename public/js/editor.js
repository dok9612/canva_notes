// Editing a text box's Markdown in place. This file opens and closes the editor and ties it
// to the app; what it does while you type is in editor/, built on CodeMirror.
import { on, scroller, state } from './core.js';
import { fitSurface } from './canvas.js';
import { changed, removeBox, renderText } from './boxes.js';
import { addFiles, htmlPageFile, isHtml } from './files.js';
import { clipboardToMarkdown, htmlFileFromClipboard } from './clip.js';
import { EditorSelection, EditorState, EditorView } from '../vendor/codemirror.mjs';
import { pasteCode } from './editor/code.js';
import { codeBlockAt } from './editor/note.js';
import { sourceOffset } from './editor/place.js';
import { pasteLink } from './editor/prose.js';
import { applySettings, extensions } from './editor/setup.js';

// The box being edited and its editor.
let open = null;
const isOpen = () => open && state.editing === open.box.id && open.view.dom.isConnected;

/** The text being edited, as other modules may use it (a file dropped into it, say). */
export function activeEditor() {
  if (!isOpen()) return null;
  const { box, view } = open;
  return {
    box,
    dom: view.contentDOM,
    /** Type text at the cursor, replacing the selection. */
    insert: (text) => insertText(view, text),
    /** The same, on a line of its own. */
    insertLine(text) {
      leaveCode(view);
      const { from } = view.state.selection.main;
      const before = view.state.sliceDoc(Math.max(0, from - 1), from);
      insertText(view, `${before && before !== '\n' ? '\n' : ''}${text}\n`);
    },
    /** Put the cursor where the pointer is, if it is over the text. */
    caretAt(x, y) {
      const pos = view.posAtCoords({ x, y });
      if (pos !== null) view.dispatch({ selection: { anchor: pos } });
    },
  };
}

function insertText(view, text) {
  view.focus();
  if (pasteCode(view, text)) return;
  view.dispatch(view.state.replaceSelection(text), { scrollIntoView: true, userEvent: 'input.paste' });
}

// An image or a file does not belong in the middle of code: it goes below the block.
function leaveCode(view) {
  const block = codeBlockAt(view.state, view.state.selection.main.head);
  if (!block) return;
  const last = view.state.doc.line((block.close < 0 ? block.end : block.close) + 1);
  view.dispatch({ selection: { anchor: last.to } });
}

// ---------- pasting ----------
function onPaste(view, box, e) {
  const data = e.clipboardData;
  if (!data) return false;
  const files = [...data.files];
  const html = data.getData('text/html');
  const text = data.getData('text/plain');
  const page = files.length ? null : htmlFileFromClipboard({ html, text });
  // An HTML file pasted into a fresh, empty box takes that box's place on the page.
  if (!view.state.doc.toString().trim() && (page || (files.length && files.every(isHtml)))) {
    const at = { x: box.x, y: box.y };
    removeBox(box.id);
    addFiles(page ? [htmlPageFile(page)] : files, at, null);
    return true;
  }
  if (files.length) {
    addFiles(files, null, activeEditor());
    return true;
  }
  // Code goes into code as it is, and a link over the selected words.
  if (text && (pasteCode(view, text) || pasteLink(view, text))) return true;
  // Rich text (from Claude Duet, a web page, a document) comes in as Markdown.
  const md = clipboardToMarkdown({ html, text }, { origin: location.origin });
  if (!md || md === text) return false;
  insertText(view, md);
  return true;
}

// ---------- opening and closing ----------
// What the focus may go to without the editor closing: its popups and an open dialog.
const belongs = (el) => Boolean(el && (open?.view.dom.contains(el) || el.closest('.cm-tooltip, .lang-picker, dialog')));

/** Open a box's text. With the click that did it, the cursor goes where the click was. */
export function startEdit(box, click = null) {
  const record = state.boxes.get(box.id);
  if (!record || box.type !== 'text' || state.editing === box.id) return;
  const rendered = click && record.body.querySelector('.md');
  const at = rendered ? sourceOffset(rendered, click, box.text) : box.text.length;
  commitEditing();
  const view = new EditorView({
    state: EditorState.create({
      doc: box.text,
      selection: EditorSelection.cursor(at),
      extensions: extensions({
        boxId: box.id,
        finish: () => finishEdit(box, true),
        onChange: (text) => { box.text = text; changed('Typing'); },
        onPaste: (editor, e) => onPaste(editor, box, e),
        // Switching to another app should not close the editor; clicking elsewhere should.
        onBlur: (e) => { if (document.hasFocus() && !belongs(e.relatedTarget)) finishEdit(box); },
      }),
    }),
  });
  open = { box, view };
  // Tests and other tools read the text as they would from a text field.
  Object.defineProperties(view.contentDOM, {
    value: { get: () => view.state.doc.toString() },
    selectionStart: { get: () => view.state.selection.main.from },
    selectionEnd: { get: () => view.state.selection.main.to },
  });

  record.body.replaceChildren(view.dom);
  record.el.classList.add('editing');
  state.editing = box.id;
  // Straight away, inside the click: phones open the keyboard only then.
  view.focus();
}

function discard() {
  const view = open?.view;
  open = null;
  view?.destroy();
}

export function finishEdit(box, keepFocus = false) {
  if (state.editing !== box.id) return;
  const live = isOpen();
  const record = state.boxes.get(box.id);
  state.editing = null;
  if (!record) return;
  record.el.classList.remove('editing');
  const typed = box.text;
  if (live) box.text = open.view.state.doc.toString().replace(/\s+$/, '');
  if (!box.text.trim()) {
    removeBox(box.id);
    changed('Typing');
    return;
  }
  const view = renderText(box);
  discard();
  if (keepFocus) view.focus({ preventScroll: true });
  if (box.text !== typed) changed('Typing');
  else fitSurface();
}

export function commitEditing() {
  const record = state.editing && state.boxes.get(state.editing);
  if (record) finishEdit(record.box);
}

on('settings', () => { if (isOpen()) applySettings(open.view); });
// A box that is taken off the page takes its editor with it.
on('unmount', ({ box }) => { if (open?.box.id === box.id) discard(); });

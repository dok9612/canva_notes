// Editing a text box's Markdown in place. This file opens and closes the editor and ties it
// to the app; what it does while you type is in editor/, built on CodeMirror.
import { emit, on, scroller, state } from './core.js';
import { fitSurface } from './canvas.js';
import { changed, removeBox, renderText } from './boxes.js';
import { addFiles, htmlPageFile, isHtml } from './files.js';
import { clipboardToMarkdown, contentsOf, htmlFileFromClipboard } from './clip.js';
import { EditorSelection, EditorState, EditorView, forceParsing, historyKeymap, undo } from '../vendor/codemirror.mjs';
import { pasteCode } from './editor/code.js';
import { codeBlockAt } from './editor/note.js';
import { sourceOffset } from './editor/place.js';
import { pasteLink } from './editor/prose.js';
import { applySettings, extensions } from './editor/setup.js';

// The box being edited and its editor.
let open = null;
const isOpen = () => open && state.editing === open.box.id && open.view.dom.isConnected;
const redo = historyKeymap.find(({ key }) => key === 'Mod-y').run;

/** The text being edited, as other modules may use it (a file dropped into it, say). */
export function activeEditor() {
  if (!isOpen()) return null;
  const { box, view } = open;
  return {
    box,
    dom: view.contentDOM,
    /**
     * Type text at the cursor, replacing the selection. `plain` is what it was before it was
     * made into Markdown: that goes into code, and anywhere if only blanks at its end are gone.
     */
    insert(text, plain = text) {
      if (codeBlockAt(view.state, view.state.selection.main.head)) insertText(view, plain);
      else insertText(view, trimmed(plain) === text ? plain.replace(/(?<![\r\n])[\r\n]+$/, '') : text);
    },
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
    /** As Cmd+Z and Shift+Cmd+Z do. They return whether there was something. */
    undo: () => undo(view),
    redo: () => redo(view),
    canRedo: () => redo({ state: view.state, dispatch() {} }),
  };
}

// Text as it is when nothing in it had to be turned into Markdown (clip.js).
const trimmed = (text) => text.replace(/\r\n?/g, '\n').replace(/^\n+/, '').trimEnd();

function insertText(view, text) {
  view.focus();
  if (pasteCode(view, text)) return;
  view.dispatch(view.state.replaceSelection(onOwnLines(view.state, text)), { scrollIntoView: true, userEvent: 'input.paste' });
}

// A code block and a table need lines of their own, and what is typed after them does not
// belong to them. (A table goes on until a blank line.)
function onOwnLines(state, text) {
  const { from } = state.selection.main;
  const line = state.doc.lineAt(from);
  const lines = text.split('\n');
  if (lines.length < 2) return text;
  const start = /^\s*(?:`{3}|~{3}|\|)/.test(lines[0]) && line.text.slice(0, from - line.from).trim() ? '\n' : '';
  const end = /^\s*(?:`{3}|~{3})\s*$/.test(lines.at(-1)) ? '\n' : /^\s*\|.*\|\s*$/.test(lines.at(-1)) ? '\n\n' : '';
  return start + text + end;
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
  if (!e.clipboardData) return false;
  const content = contentsOf(e.clipboardData);
  const { files, text } = content;
  const page = files.length ? null : htmlFileFromClipboard(content);
  // An HTML file pasted into a fresh, empty box takes that box's place on the page.
  if (!view.state.doc.toString().trim() && (page || (files.length && files.every(isHtml)))) {
    const at = { x: box.x, y: box.y };
    removeBox(box.id);
    addFiles(page ? [htmlPageFile(page)] : files, at, null);
    return true;
  }
  if (files.length) {
    addFiles(files, { x: box.x, y: box.y }, activeEditor());
    return true;
  }
  // Code goes into code as it is, and a link over the selected words.
  if (text && (pasteCode(view, text) || pasteLink(view, text))) return true;
  // Rich text (from Claude Duet, a web page, a document) comes in as Markdown.
  const md = clipboardToMarkdown(content, { origin: location.origin });
  if (!md || md === trimmed(text)) return false;
  insertText(view, md);
  return true;
}

// ---------- dropping ----------
// Text dragged from one place in the box to another is moved by CodeMirror. What comes from
// elsewhere is read by the app (files.js); here it only gets its place.
let dragging = false;

function onDrop(view, e) {
  const own = dragging;
  dragging = false;
  if (own) return false;
  activeEditor()?.caretAt(e.clientX, e.clientY);
  view.focus();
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
        onChange: (text) => { open.untouched = false; box.text = text; changed('Typing'); },
        onPaste: (editor, e) => onPaste(editor, box, e),
        onDrag: (on) => { dragging = on; },
        onDrop,
        // Switching to another app should not close the editor; clicking elsewhere should.
        onBlur: (e) => { if (document.hasFocus() && !belongs(e.relatedTarget)) finishEdit(box); },
      }),
    }),
  });
  open = { box, view, shifted: 0, untouched: !box.text };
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
  drawAll(view);
  if (rendered) open.shifted = keepInPlace(view, at, click.clientY);
}

// CodeMirror draws the part of a text that is in view and guesses how high the rest is. Up to
// this many lines everything is drawn instead, so that nothing shifts when a box is opened or
// scrolled, and the browser's own search finds every word.
const ALL_LINES = 800;

function drawAll(view) {
  // There is no official switch for it; this is what CodeMirror sets for printing.
  if (view.state.doc.lines <= ALL_LINES && view.viewState) view.viewState.printing = true;
  // Have the colours there from the start too.
  forceParsing(view, view.state.doc.lines <= ALL_LINES ? view.state.doc.length : view.viewport.to, 50);
}

/**
 * Pictures, tables and formulas take up another height as Markdown: scroll, so that the line
 * somebody clicked stays under the pointer. Small differences are left alone, so that the page
 * stays where it is. Returns how far it went.
 */
function keepInPlace(view, at, y) {
  const before = scroller.scrollTop;
  // In a very long note the heights get better with every look.
  for (let i = 0; i < 4; i++) {
    view.requestMeasure();
    const line = view.coordsAtPos(at);
    const off = line ? (line.top + line.bottom) / 2 - y : 0;
    if (Math.abs(off) < 40 * state.zoom) break;
    scroller.scrollTop += off;
  }
  return scroller.scrollTop - before;
}

function discard() {
  const view = open?.view;
  open = null;
  view?.destroy();
}

export function finishEdit(box, keepFocus = false) {
  if (state.editing !== box.id) return;
  const live = isOpen();
  const shifted = live ? open.shifted : 0;
  const untouched = live && open.untouched;
  const record = state.boxes.get(box.id);
  state.editing = null;
  if (!record) return;
  record.el.classList.remove('editing');
  const typed = box.text;
  if (live) box.text = open.view.state.doc.toString().trimEnd();
  if (!box.text.trim()) {
    removeBox(box.id);
    // A click on empty canvas and away again is no change. The file stays as it is.
    if (untouched) fitSurface();
    else changed('Typing');
  } else {
    const view = renderText(box);
    discard();
    if (keepFocus) {
      view.focus({ preventScroll: true });
      scroller.scrollTop -= shifted;
    }
    if (box.text !== typed) changed('Typing');
    else fitSurface();
  }
  emit('edited', { box, byKey: keepFocus });
}

export function commitEditing() {
  const record = state.editing && state.boxes.get(state.editing);
  if (record) finishEdit(record.box);
}

on('settings', () => { if (isOpen()) applySettings(open.view); });
// A box that is taken off the page takes its editor with it.
on('unmount', ({ box }) => { if (open?.box.id === box.id) discard(); });

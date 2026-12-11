// Editing a text box's Markdown in place.
import { state } from './core.js';
import { fitSurface } from './canvas.js';
import { changed, removeBox, renderText } from './boxes.js';
import { addFiles, htmlPageFile, isHtml } from './files.js';
import { clipboardToMarkdown, htmlFileFromClipboard } from './clip.js';

const autoSizes = CSS.supports('field-sizing', 'content');

/** The text being edited, as other modules may use it (a file dropped into it, say). */
export function activeEditor() {
  const record = state.editing && state.boxes.get(state.editing);
  const area = record?.body.querySelector('.editor');
  if (!area) return null;
  return {
    box: record.box,
    dom: area,
    /** Type text at the cursor, replacing the selection. */
    insert: (text) => insertText(area, text),
    /** The same, on a line of its own. */
    insertLine(text) {
      const before = area.value.slice(0, area.selectionStart);
      insertText(area, `${before && !before.endsWith('\n') ? '\n' : ''}${text}\n`);
    },
    /** Put the cursor where the pointer is, if it is over the text. */
    caretAt(x, y) {
      const caret = document.caretPositionFromPoint?.(x, y);
      if (caret?.offsetNode === area) area.setSelectionRange(caret.offset, caret.offset);
    },
  };
}

function insertText(area, text, selectFrom, selectTo) {
  area.focus();
  // execCommand keeps the browser's undo history; setRangeText is the fallback.
  if (!document.execCommand('insertText', false, text)) {
    area.setRangeText(text, area.selectionStart, area.selectionEnd, 'end');
    area.dispatchEvent(new Event('input', { bubbles: true }));
  }
  if (selectFrom !== undefined) area.setSelectionRange(selectFrom, selectTo ?? selectFrom);
}

function wrapSelection(area, mark) {
  const { selectionStart: a, selectionEnd: b, value } = area;
  const inner = value.slice(a, b);
  insertText(area, `${mark}${inner}${mark}`, a + mark.length, b + mark.length);
}

function editorKeys(e, area, box) {
  if (e.isComposing) return;
  const mod = e.metaKey || e.ctrlKey;
  if (e.key === 'Escape' || (mod && e.key === 'Enter')) {
    e.preventDefault();
    finishEdit(box, true);
  } else if (mod && e.key.toLowerCase() === 'b') {
    e.preventDefault(); wrapSelection(area, '**');
  } else if (mod && e.key.toLowerCase() === 'i') {
    e.preventDefault(); wrapSelection(area, '*');
  } else if (e.key === 'Tab' && !mod && !e.altKey) {
    e.preventDefault();
    const lineStart = area.value.lastIndexOf('\n', area.selectionStart - 1) + 1;
    if (e.shiftKey) {
      const lead = /^( {1,2}|\t)/.exec(area.value.slice(lineStart));
      if (lead) {
        const caret = area.selectionStart;
        area.setSelectionRange(lineStart, lineStart + lead[0].length);
        insertText(area, '', Math.max(lineStart, caret - lead[0].length));
      }
    } else {
      insertText(area, '  ');
    }
  } else if (e.key === 'Enter' && !mod && !e.shiftKey && !e.altKey && area.selectionStart === area.selectionEnd) {
    // Continue lists the way a notes app should.
    const caret = area.selectionStart;
    const lineStart = area.value.lastIndexOf('\n', caret - 1) + 1;
    const m = /^(\s*)([-*+]|(\d+)([.)]))(\s+)(\[[ xX]\]\s+)?(.*)$/.exec(area.value.slice(lineStart, caret));
    if (!m) return;
    e.preventDefault();
    if (!m[7].trim()) {
      area.setSelectionRange(lineStart, caret);
      insertText(area, '');
    } else {
      const marker = m[3] ? `${Number(m[3]) + 1}${m[4]}` : m[2];
      insertText(area, `\n${m[1]}${marker}${m[5]}${m[6] ? '[ ] ' : ''}`);
    }
  }
}

export function startEdit(box) {
  const record = state.boxes.get(box.id);
  if (!record || box.type !== 'text' || state.editing === box.id) return;
  commitEditing();
  const area = document.createElement('textarea');
  area.className = 'editor';
  area.value = box.text;
  area.spellcheck = true;
  area.placeholder = 'Type here. Markdown works.';
  area.setAttribute('aria-label', 'Text box contents (Markdown). Press Escape when done.');
  const grow = () => {
    if (autoSizes) return;
    area.style.height = 'auto';
    area.style.height = `${area.scrollHeight}px`;
  };
  area.addEventListener('input', () => {
    box.text = area.value;
    grow();
    changed('Typing');
  });
  area.addEventListener('keydown', (e) => editorKeys(e, area, box));
  area.addEventListener('paste', (e) => {
    const data = e.clipboardData;
    if (!data) return;
    const files = [...data.files];
    const html = data.getData('text/html');
    const text = data.getData('text/plain');
    const page = files.length ? null : htmlFileFromClipboard({ html, text });
    // An HTML file pasted into a fresh, empty box takes that box's place on the page.
    if (!area.value.trim() && (page || (files.length && files.every(isHtml)))) {
      e.preventDefault();
      const at = { x: box.x, y: box.y };
      removeBox(box.id);
      addFiles(page ? [htmlPageFile(page)] : files, at, null);
      return;
    }
    if (files.length) {
      e.preventDefault();
      addFiles(files, null, activeEditor());
      return;
    }
    // Rich text (from Claude Duet, a web page, a document) comes in as Markdown.
    const md = clipboardToMarkdown({ html, text }, { origin: location.origin });
    if (!md || md === text) return;
    e.preventDefault();
    insertText(area, md);
  });
  // Switching to another app should not close the editor; clicking elsewhere should.
  area.addEventListener('blur', () => { if (document.hasFocus()) finishEdit(box); });

  record.body.replaceChildren(area);
  record.el.classList.add('editing');
  state.editing = box.id;
  area.focus({ preventScroll: true });
  area.setSelectionRange(area.value.length, area.value.length);
  grow();
}

export function finishEdit(box, keepFocus = false) {
  if (state.editing !== box.id) return;
  state.editing = null;
  const record = state.boxes.get(box.id);
  if (!record) return;
  record.el.classList.remove('editing');
  const area = record.body.querySelector('textarea');
  if (area) box.text = area.value.replace(/\s+$/, '');
  if (!box.text.trim()) {
    removeBox(box.id);
    changed('Typing');
    return;
  }
  const view = renderText(box);
  if (keepFocus) view.focus({ preventScroll: true });
  fitSurface();
}

export function commitEditing() {
  const record = state.editing && state.boxes.get(state.editing);
  if (record) finishEdit(record.box);
}

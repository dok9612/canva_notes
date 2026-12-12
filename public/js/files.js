// Getting things onto the page: files, drag and drop, and paste.
import { $, TOP_GAP, announce, newId, scroller, state, statusEl, surface, toast } from './core.js';
import { clientToSurface, freeSpot, viewCorner } from './canvas.js';
import { addTextBox, changed } from './boxes.js';
import { activeEditor, commitEditing } from './editor.js';
import { api } from './api.js';
import { addTo, awaited, openDraft } from './save.js';
import { clipboardToMarkdown, htmlFileFromClipboard, htmlTitle } from './clip.js';

const dropHint = $('drop-hint');
const fileInput = $('file-input');

const isImage = (f) => f.type.startsWith('image/') || /\.(png|jpe?g|gif|webp|avif|svg|bmp|heic)$/i.test(f.name);
export const isHtml = (f) => f.type === 'text/html' || /\.html?$/i.test(f.name);
const isText = (f) => /\.(md|markdown|txt)$/i.test(f.name);
const mdPath = (p) => encodeURI(p).replace(/\(/g, '%28').replace(/\)/g, '%29');
const mdLabel = (s) => s.replace(/[[\]\\]/g, ' ');

/** Add files to the page at `point` (canvas units), or into the text being edited. */
export async function addFiles(files, point, editor) {
  const page = openDraft(); // somebody may open another one before all of them are there
  if (!page || !files.length) return;
  awaited.push(page);
  let { x, y } = point || viewCorner();
  const put = (box) => {
    addTo(page, { id: newId(), x: Math.max(0, Math.round(x)), y: Math.max(TOP_GAP, Math.round(y)), ...box });
    x += 32; y += 32;
  };
  statusEl.textContent = 'Adding…';
  for (const file of files) {
    try {
      if (isHtml(file)) {
        const { path } = await api.upload(file);
        put({ type: 'html', w: 640, h: 420, src: path });
      } else if (isText(file) && !editor) {
        put({ type: 'text', w: 520, text: (await file.text()).replace(/\r\n?/g, '\n').trim() });
      } else {
        const { path, name } = await api.upload(file);
        const label = mdLabel(name.replace(/\.[^.]+$/, ''));
        const snippet = isImage(file) ? `![${label}](${mdPath(path)})` : `[${mdLabel(name)}](${mdPath(path)})`;
        if (editor?.dom.isConnected) {
          editor.insertLine(snippet);
        } else {
          put({ type: 'text', w: isImage(file) ? 420 : 320, text: snippet });
        }
      }
    } catch (err) {
      toast(`Could not add ${file.name}: ${err.message}`);
    }
  }
  awaited.splice(awaited.indexOf(page), 1);
  if (page === openDraft()) changed('Add files');
}

/** Files dropped anywhere on the app are offered here first: push (files, event) => the files
 *  you leave. Those land on the page (if that is where they were dropped). */
export const dropTakers = [];

const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
// Text dragged in from another app (or another tab) becomes a note. A drag that
// started on this page (moving text within a note) keeps the browser's behaviour.
let ownDrag = false;
document.addEventListener('dragstart', () => { ownDrag = true; });
document.addEventListener('dragend', () => { ownDrag = false; });
const hasText = (e) => !ownDrag && [...(e.dataTransfer?.types || [])].some((t) => t === 'text/plain' || t === 'text/html');
const isIncoming = (e) => hasFiles(e) || hasText(e);
let dragDepth = 0;
function endFileDrag() {
  dragDepth = 0;
  dropHint.hidden = true;
  surface.classList.remove('file-drag');
}
// While a file is dragged over the window, frames stop taking pointer events so
// the drop lands on the page instead of inside an embedded file.
window.addEventListener('dragenter', (e) => {
  if (!isIncoming(e)) return;
  dragDepth += 1;
  surface.classList.add('file-drag');
  dropHint.hidden = !state.current;
});
window.addEventListener('dragleave', (e) => {
  if (!isIncoming(e)) return;
  dragDepth -= 1;
  if (dragDepth <= 0) endFileDrag();
});
window.addEventListener('dragover', (e) => {
  if (!isIncoming(e)) return;
  e.preventDefault(); // never let the browser navigate away to a dropped file
  e.dataTransfer.dropEffect = e.target.closest?.('.main') && state.current ? 'copy' : 'none';
});
window.addEventListener('drop', (e) => {
  if (!isIncoming(e)) return;
  e.preventDefault();
  endFileDrag();
  const files = hasFiles(e) ? dropTakers.reduce((left, take) => take(left, e), [...e.dataTransfer.files]) : null;
  if (!e.target.closest?.('.main') || !state.current) return;
  const active = activeEditor();
  const editor = active?.dom.contains(e.target) ? active : null;
  const point = clientToSurface(e.clientX, e.clientY);
  if (files) { addFiles(files, point, editor); return; }
  const html = e.dataTransfer.getData('text/html');
  const text = e.dataTransfer.getData('text/plain');
  const page = editor ? null : htmlFileFromClipboard({ html, text });
  if (page) { addFiles([htmlPageFile(page)], point, null); return; }
  const md = clipboardToMarkdown({ html, text }, { origin: location.origin });
  if (!md.trim()) return;
  if (editor) {
    editor.caretAt(e.clientX, e.clientY);
    editor.insert(md, text);
    return;
  }
  commitEditing();
  addTextBox(point.x - 12, point.y - 14, md, 560);
  changed('Drop');
  announce('Dropped text added as a text box');
});

// ---------- paste onto the page (Cmd+V with no text box open) ----------
// Where the pointer last was over the canvas, so a paste lands where you are looking.
let pointer = null;
scroller.addEventListener('pointermove', (e) => { pointer = { x: e.clientX, y: e.clientY }; }, { passive: true });
scroller.addEventListener('pointerleave', () => { pointer = null; });

/** Where a paste goes: under the pointer, or near the top left of the view. */
export function pastePoint() {
  let { x, y } = viewCorner();
  if (pointer) {
    const p = clientToSurface(pointer.x, pointer.y);
    x = Math.max(0, Math.round(p.x - 12));
    y = Math.max(TOP_GAP, Math.round(p.y - 14));
  }
  // Paste twice in the same spot and the second one sits a little lower and to the right.
  return freeSpot({ x, y });
}

export function htmlPageFile(source) {
  const title = htmlTitle(source).replace(/[\\/:*?"<>|#^[\]\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  return new File([source], `${title || 'pasted page'}.html`, { type: 'text/html' });
}

document.addEventListener('paste', (e) => {
  if (e.defaultPrevented || !state.current || !e.clipboardData) return;
  // Typing fields (the title, the filter, an open text box) handle their own paste.
  if (e.target.closest?.('input, textarea, [contenteditable=""], [contenteditable="true"], dialog')) return;
  const data = e.clipboardData;
  const files = [...data.files];
  const point = pastePoint();
  if (files.length) {
    e.preventDefault();
    commitEditing();
    addFiles(files, point, null);
    return;
  }
  const html = data.getData('text/html');
  const text = data.getData('text/plain');
  const page = htmlFileFromClipboard({ html, text });
  if (page) {
    e.preventDefault();
    commitEditing();
    addFiles([htmlPageFile(page)], point, null);
    return;
  }
  const md = clipboardToMarkdown({ html, text }, { origin: location.origin });
  if (!md.trim()) return;
  e.preventDefault();
  commitEditing();
  addTextBox(point.x, point.y, md, 560);
  changed('Paste');
  announce('Pasted as a text box');
});

$('add-file').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  addFiles([...fileInput.files], null, null);
  fileInput.value = '';
});

// Getting things onto the page: files, drag and drop, and paste.
import { $, TOP_GAP, announce, newId, scroller, state, statusEl, surface, toast } from './core.js';
import { clientToSurface, freeSpot } from './canvas.js';
import { roomFor } from './arrange.js';
import { addBox, addTextBox, changed, renderText } from './boxes.js';
import { activeEditor, commitEditing } from './editor.js';
import { api, fileUrl } from './api.js';
import { serializeBoxes } from './format.js';
import { clipboardToMarkdown, contentsOf, htmlFileFromClipboard, htmlTitle } from './clip.js';

const dropHint = $('drop-hint');
const fileInput = $('file-input');

const isImage = (f) => f.type.startsWith('image/') || /\.(png|jpe?g|gif|webp|avif|svg|bmp|heic)$/i.test(f.name);
export const isHtml = (f) => f.type === 'text/html' || /\.html?$/i.test(f.name);
const isText = (f) => /\.(md|markdown|txt)$/i.test(f.name);
const mdPath = (p) => encodeURI(p).replace(/\(/g, '%28').replace(/\)/g, '%29');
const mdLabel = (s) => s.replace(/[[\]\\]/g, ' ');

// The person went on to another page while a file was on its way: its box goes into the file of
// the page it was meant for.
async function addToFile(page, box, retry = true) {
  const { content, rev } = await api.page(page);
  try {
    await api.save(page, [content.trimEnd(), serializeBoxes([box])].filter(Boolean).join('\n\n'), { baseRev: rev });
  } catch (err) {
    if (err.status !== 409 || !retry) throw err;
    await addToFile(page, box, false); // somebody saved it in between
  }
}

// A picture that is in the browser's memory has its size as soon as it is on the page.
const loaded = (path) => Object.assign(new Image(), { src: fileUrl(path) }).decode().catch(() => { /* shown as broken */ });

/** Add files to the page at `point` (canvas units) or where there is room, or into the text
 *  being edited. */
export async function addFiles(files, point, editor) {
  if (!state.current || !files.length) return;
  const page = state.current;
  let { x, y } = point || roomFor({ w: 640, h: 420 });
  let added = false;
  const put = async (box) => {
    const placed = { id: newId(), x: Math.max(0, Math.round(x)), y: Math.max(TOP_GAP, Math.round(y)), ...box };
    x += 32; y += 32;
    if (state.current !== page) {
      await addToFile(page, placed);
      toast(`Added to “${page.split('/').pop()}”.`);
      return;
    }
    addBox(placed, !point);
    added = true;
  };
  // Into the text it was meant for, also if that was closed in the meantime.
  const write = (snippet) => {
    const record = editor && state.current === page && state.boxes.get(editor.box.id);
    if (!record) return false;
    const open = activeEditor();
    if (open?.box.id === record.box.id) { open.insertLine(snippet); return true; }
    record.box.text += `\n${snippet}`;
    renderText(record.box);
    added = true;
    return true;
  };
  statusEl.textContent = 'Adding…';
  for (const file of files) {
    try {
      if (isHtml(file)) {
        const { path } = await api.upload(file);
        await put({ type: 'html', w: 640, h: 420, src: path });
      } else if (isText(file) && !editor) {
        await put({ type: 'text', w: 520, text: (await file.text()).replace(/\r\n?/g, '\n').trim() });
      } else {
        const { path, name } = await api.upload(file);
        const label = mdLabel(name.replace(/\.[^.]+$/, ''));
        const snippet = isImage(file) ? `![${label}](${mdPath(path)})` : `[${mdLabel(name)}](${mdPath(path)})`;
        if (write(snippet)) continue;
        if (isImage(file) && !point) await loaded(path);
        await put({ type: 'text', w: isImage(file) ? 420 : 320, text: snippet });
      }
    } catch (err) {
      toast(`Could not add ${file.name}: ${err.message}`);
    }
  }
  if (added) changed('Add files');
  else if (statusEl.textContent === 'Adding…') statusEl.textContent = '';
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
  const content = contentsOf(e.dataTransfer);
  const files = content.files.length ? dropTakers.reduce((left, take) => take(left, e), content.files) : null;
  if (!e.target.closest?.('.main') || !state.current) return;
  const active = activeEditor();
  const editor = active?.dom.contains(e.target) ? active : null;
  const point = clientToSurface(e.clientX, e.clientY);
  if (files) { addFiles(files, point, editor); return; }
  const page = editor ? null : htmlFileFromClipboard(content);
  if (page) { addFiles([htmlPageFile(page)], point, null); return; }
  const md = clipboardToMarkdown(content, { origin: location.origin });
  if (!md.trim()) return;
  if (editor) {
    editor.caretAt(e.clientX, e.clientY);
    editor.insert(md, content.text);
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

/** Where a paste goes: under the pointer. Null if that is not over the canvas, because a page
 *  was just opened from the sidebar, say: then it goes where there is room. */
export function pastePoint() {
  if (!pointer) return null;
  const p = clientToSurface(pointer.x, pointer.y);
  // Paste twice in the same spot and the second one sits a little lower and to the right.
  return freeSpot({ x: Math.max(0, Math.round(p.x - 12)), y: Math.max(TOP_GAP, Math.round(p.y - 14)) });
}

export function htmlPageFile(source) {
  const title = htmlTitle(source).replace(/[\\/:*?"<>|#^[\]\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  return new File([source], `${title || 'pasted page'}.html`, { type: 'text/html' });
}

document.addEventListener('paste', (e) => {
  if (e.defaultPrevented || !state.current || !e.clipboardData) return;
  // Typing fields (the title, the filter, an open text box) handle their own paste.
  if (e.target.closest?.('input, textarea, [contenteditable=""], [contenteditable="true"], dialog')) return;
  const content = contentsOf(e.clipboardData);
  const point = pastePoint();
  if (content.files.length) {
    e.preventDefault();
    commitEditing();
    addFiles(content.files, point, null);
    return;
  }
  const page = htmlFileFromClipboard(content);
  if (page) {
    e.preventDefault();
    commitEditing();
    addFiles([htmlPageFile(page)], point, null);
    return;
  }
  const md = clipboardToMarkdown(content, { origin: location.origin });
  if (!md.trim()) return;
  e.preventDefault();
  commitEditing();
  addBox({ id: newId(), type: 'text', x: 0, y: 0, ...point, w: 560, text: md }, !point);
  changed('Paste');
  announce('Pasted as a text box');
});

$('add-file').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  addFiles([...fileInput.files], null, null);
  fileInput.value = '';
});

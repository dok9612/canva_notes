import { api, embedUrl } from './api.js';
import { clipboardToMarkdown, htmlFileFromClipboard, htmlTitle } from './clip.js';
import { initSanitizer, renderMarkdown, toggleTask } from './md.js';
import { createMenu } from './menu.js';

const $ = (id) => document.getElementById(id);
const scroller = $('scroller');
const surface = $('surface');
const pageList = $('page-list');
const pageFilter = $('page-filter');
const titleInput = $('page-title');
const statusEl = $('save-status');
const liveEl = $('live');
const toastEl = $('toast');
const dropHint = $('drop-hint');
const emptyEl = $('empty');
const fileInput = $('file-input');

// Scripts in an embedded file run, but without same-origin access: the frame gets
// an opaque origin and cannot touch the app, the notes API, or other notes.
const EMBED_SANDBOX = 'allow-scripts allow-forms allow-modals allow-popups allow-pointer-lock allow-downloads';
const MIN_W = 140;
const MIN_H = 80;
const TOP_GAP = 30; // room for the bar that sits above each box
const MAX_SURFACE = 8_000_000;
const STEP = 15;
// Chrome's own zoom levels, used by Cmd+plus/minus and a mouse-wheel notch.
const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];
const ZOOM_MIN = 0.25;
const ZOOM_MAX = 5;
const autoSizes = CSS.supports('field-sizing', 'content');

const state = {
  pages: [],
  current: null,
  boxes: new Map(), // id -> { box, el, body }
  editing: null,
  dirty: false,
  saved: '',
  busy: false, // a drag or resize is in progress
};

// ---------- small helpers ----------
const newId = () => Math.random().toString(36).slice(2, 10);
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const baseName = (p) => p.split('/').pop();

let liveTimer;
function announce(message) {
  liveEl.textContent = message;
  clearTimeout(liveTimer);
  liveTimer = setTimeout(() => { liveEl.textContent = ''; }, 1500);
}

let toastTimer;
function toast(message, action) {
  toastEl.replaceChildren(document.createTextNode(message));
  if (action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn';
    button.textContent = action.label;
    button.addEventListener('click', () => { toastEl.hidden = true; action.run(); });
    toastEl.append(button);
  }
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.hidden = true; }, action ? 8000 : 5000);
}

function confirmDialog({ title, text, ok }) {
  const dialog = $('confirm');
  $('confirm-title').textContent = title;
  $('confirm-text').textContent = text;
  $('confirm-ok').textContent = ok;
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => {
      const value = dialog.returnValue;
      dialog.returnValue = '';
      resolve(value === 'ok');
    }, { once: true });
  });
}

// Click-outside for browsers without <dialog closedby>. Tests the pointer position,
// and needs press and release outside so a text-selection drag does not dismiss.
if (!('closedBy' in HTMLDialogElement.prototype)) {
  const outside = (e, dialog) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
    let pressedOutside = false;
    dialog.addEventListener('pointerdown', (e) => { pressedOutside = outside(e, dialog); });
    dialog.addEventListener('pointerup', (e) => { if (pressedOutside && outside(e, dialog)) dialog.close(); });
  }
}

// ---------- page file format ----------
// A page is one Markdown file. Each box is a block introduced by a comment line:
//   <!-- box id=ab12 x=80 y=120 w=480 -->
// followed by that box's Markdown. An embedded HTML file is a box of type=html
// whose body is an Obsidian-style embed: ![[assets/file.html]]
const MARKER = /^<!-- box (.*?) -->\s*$/;

function parsePage(content) {
  const blocks = [];
  const loose = [];
  let current = null;
  for (const line of content.replace(/\r\n?/g, '\n').split('\n')) {
    const match = MARKER.exec(line);
    if (match) {
      const attrs = {};
      for (const pair of match[1].matchAll(/([a-z]+)=("[^"]*"|\S+)/g)) attrs[pair[1]] = pair[2].replace(/^"|"$/g, '');
      current = { attrs, lines: [] };
      blocks.push(current);
    } else {
      (current ? current.lines : loose).push(line.startsWith('\\<!-- box ') ? line.slice(1) : line);
    }
  }
  const num = (value, fallback, min) => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.max(min, n) : fallback;
  };
  const boxes = [];
  const seen = new Set();
  const looseText = loose.join('\n').trim();
  if (looseText) boxes.push({ id: newId(), type: 'text', x: 72, y: 64, w: 560, text: looseText });
  for (const { attrs, lines } of blocks) {
    const text = lines.join('\n').replace(/^\n+/, '').replace(/\s+$/, '');
    const box = {
      id: attrs.id && !seen.has(attrs.id) ? attrs.id : newId(),
      type: 'text',
      x: num(attrs.x, 72, 0), y: num(attrs.y, 64, TOP_GAP), w: num(attrs.w, 480, MIN_W), text,
    };
    const embed = /^!\[\[(.+?)\]\]\s*$/.exec(text);
    if (attrs.type === 'html' && embed) {
      box.type = 'html';
      box.src = embed[1];
      box.h = num(attrs.h, 320, MIN_H);
      box.zoom = clamp(num(attrs.zoom, 1, ZOOM_MIN), ZOOM_MIN, ZOOM_MAX);
    }
    seen.add(box.id);
    boxes.push(box);
  }
  return boxes;
}

function serializePage() {
  const out = [];
  for (const { box } of state.boxes.values()) {
    if (box.type === 'text' && !box.text.trim()) continue;
    const attrs = [`id=${box.id}`, `x=${Math.round(box.x)}`, `y=${Math.round(box.y)}`, `w=${Math.round(box.w)}`];
    if (box.type === 'html') {
      attrs.push(`h=${Math.round(box.h)}`);
      if (box.zoom && box.zoom !== 1) attrs.push(`zoom=${box.zoom}`);
      attrs.push('type=html');
    }
    const body = box.type === 'html' ? `![[${box.src}]]`
      : box.text.split('\n').map((l) => (l.startsWith('<!-- box ') ? `\\${l}` : l)).join('\n');
    out.push(`<!-- box ${attrs.join(' ')} -->\n${body}\n`);
  }
  return out.join('\n');
}

// ---------- saving ----------
let saveTimer;
let saveChain = Promise.resolve();

function markDirty() {
  state.dirty = true;
  statusEl.textContent = 'Saving…';
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 500);
}

function save(keepalive = false) {
  clearTimeout(saveTimer);
  if (!state.dirty || !state.current) return saveChain;
  const name = state.current;
  const content = serializePage();
  state.dirty = false;
  saveChain = saveChain.then(() => api.save(name, content, keepalive && content.length < 30000)).then(() => {
    if (state.current === name) state.saved = content;
    if (!state.dirty) statusEl.textContent = 'Saved';
  }).catch((err) => {
    if (state.current === name) {
      state.dirty = true;
      statusEl.textContent = 'Not saved';
      clearTimeout(saveTimer);
      saveTimer = setTimeout(save, 3000);
    }
    toast(`Could not save: ${err.message}`);
  });
  return saveChain;
}

document.addEventListener('visibilitychange', () => { if (document.hidden) save(); });
window.addEventListener('pagehide', () => { commitEditing(); save(true); });

// ---------- the canvas ----------
// Boxes are placed in canvas units. On screen, a canvas unit is `canvasZoom` pixels
// (the surface carries CSS zoom), so pointer positions are divided by it.
let canvasZoom = 1;

function clientToSurface(clientX, clientY) {
  const rect = surface.getBoundingClientRect();
  return { x: (clientX - rect.left) / canvasZoom, y: (clientY - rect.top) / canvasZoom };
}

/** A spot near the top left of what is in view, in canvas units. */
function viewCorner() {
  return { x: Math.round((scroller.scrollLeft + 80) / canvasZoom), y: Math.round((scroller.scrollTop + 80) / canvasZoom) };
}

// The surface is always larger than what is in view, so there is always more
// room to scroll into: it grows as you scroll or move things outward.
function fitNow(scrollLeft = scroller.scrollLeft, scrollTop = scroller.scrollTop) {
  let right = 0;
  let bottom = 0;
  for (const { box, el } of state.boxes.values()) {
    right = Math.max(right, box.x + box.w);
    bottom = Math.max(bottom, box.y + el.offsetHeight);
  }
  // What is in view and where it is, in canvas units.
  const vw = scroller.clientWidth / canvasZoom;
  const vh = scroller.clientHeight / canvasZoom;
  const width = Math.min(MAX_SURFACE, Math.max(right + vw, scrollLeft / canvasZoom + vw * 3));
  const height = Math.min(MAX_SURFACE, Math.max(bottom + vh, scrollTop / canvasZoom + vh * 3));
  surface.style.width = `${Math.round(width)}px`;
  surface.style.height = `${Math.round(height)}px`;
}
let fitQueued = false;
function fitSurface() {
  if (fitQueued) return;
  fitQueued = true;
  requestAnimationFrame(() => {
    fitQueued = false;
    fitNow();
  });
}
scroller.addEventListener('scroll', fitSurface, { passive: true });
new ResizeObserver(fitSurface).observe(scroller);

function place(el, box) {
  el.style.left = `${box.x}px`;
  el.style.top = `${box.y}px`;
  el.style.width = `${box.w}px`;
  if (box.type === 'html') el.style.height = `${box.h}px`;
}

function setBusy(on) {
  state.busy = on;
  surface.classList.toggle('busy', on);
}

// Scroll the canvas when a drag nears its edge, so boxes can travel any distance.
function edgeScroller() {
  let frame = 0;
  let vx = 0;
  let vy = 0;
  const tick = () => {
    frame = 0;
    if (!vx && !vy) return;
    scroller.scrollBy(vx, vy);
    frame = requestAnimationFrame(tick);
  };
  return {
    update(event) {
      const r = scroller.getBoundingClientRect();
      const edge = 36;
      vx = event.clientX > r.right - edge ? 14 : event.clientX < r.left + edge ? -14 : 0;
      vy = event.clientY > r.bottom - edge ? 14 : event.clientY < r.top + edge ? -14 : 0;
      if ((vx || vy) && !frame) frame = requestAnimationFrame(tick);
    },
    stop() { vx = vy = 0; cancelAnimationFrame(frame); frame = 0; },
  };
}

// Shared pointer-drag plumbing for moving and resizing: pointer capture on the
// handle, a 4px threshold, and positions that stay right while the canvas scrolls.
function trackDrag(handle, event, onDelta, onDone) {
  if (event.button !== 0) return;
  const start = { x: event.clientX, y: event.clientY, sl: scroller.scrollLeft, st: scroller.scrollTop };
  let last = event;
  let moved = false;
  const edges = edgeScroller();
  handle.setPointerCapture(event.pointerId);

  const apply = () => {
    const dx = last.clientX - start.x + scroller.scrollLeft - start.sl;
    const dy = last.clientY - start.y + scroller.scrollTop - start.st;
    if (!moved && Math.hypot(dx, dy) < 4) return;
    if (!moved) { moved = true; handle.classList.add('dragging'); setBusy(true); }
    onDelta(dx / canvasZoom, dy / canvasZoom);
  };
  const onMove = (e) => {
    if (!handle.hasPointerCapture(e.pointerId)) return;
    last = e;
    apply();
    if (moved) edges.update(e);
  };
  const finish = () => {
    edges.stop();
    handle.removeEventListener('pointermove', onMove);
    handle.removeEventListener('lostpointercapture', finish);
    scroller.removeEventListener('scroll', apply);
    handle.classList.remove('dragging');
    setBusy(false);
    if (moved) onDone();
  };
  handle.addEventListener('pointermove', onMove);
  handle.addEventListener('lostpointercapture', finish);
  scroller.addEventListener('scroll', apply, { passive: true });
}

function moveBox(box, x, y) {
  box.x = Math.max(0, Math.round(x));
  box.y = Math.max(TOP_GAP, Math.round(y));
  place(state.boxes.get(box.id).el, box);
}

function resizeBox(box, w, h) {
  box.w = clamp(Math.round(w), MIN_W, 6000);
  if (box.type === 'html') box.h = clamp(Math.round(h), MIN_H, 6000);
  place(state.boxes.get(box.id).el, box);
}

function changed() {
  markDirty();
  fitSurface();
}

function mountBox(box) {
  const kind = box.type === 'html' ? 'embedded file' : 'text box';
  const el = document.createElement('article');
  el.className = `box box-${box.type}`;
  el.dataset.id = box.id;

  const bar = document.createElement('div');
  bar.className = 'box-bar';

  const handle = document.createElement('button');
  handle.type = 'button';
  handle.className = 'box-handle';
  handle.setAttribute('aria-label', `Move this ${kind}. Drag, or use the arrow keys. Delete removes it.`);
  handle.title = 'Drag to move (arrow keys also work)';
  handle.innerHTML = '<svg viewBox="0 0 20 10" width="20" height="10" aria-hidden="true"><g fill="currentColor"><circle cx="4" cy="2.5" r="1.3"/><circle cx="10" cy="2.5" r="1.3"/><circle cx="16" cy="2.5" r="1.3"/><circle cx="4" cy="7.5" r="1.3"/><circle cx="10" cy="7.5" r="1.3"/><circle cx="16" cy="7.5" r="1.3"/></g></svg>';

  const menu = createMenu({ label: `Actions for this ${kind}`, items: () => boxMenuItems(box) });
  bar.append(handle);
  let badge = null;
  if (box.type === 'html') {
    badge = document.createElement('button');
    badge.type = 'button';
    badge.className = 'zoom-badge';
    badge.hidden = true;
    badge.addEventListener('click', () => setZoom(box, 1));
    bar.append(badge);
  }
  bar.append(...menu.nodes);
  bar.addEventListener('contextmenu', (e) => { e.preventDefault(); menu.openAt(e.clientX, e.clientY); });

  const body = document.createElement('div');
  body.className = 'box-body';

  const grip = document.createElement('button');
  grip.type = 'button';
  grip.className = 'box-resize';
  grip.setAttribute('aria-label', `Resize this ${kind}. Drag, or use the arrow keys.`);
  grip.title = 'Drag to resize (arrow keys also work)';

  el.append(bar, body, grip);
  place(el, box);
  const record = { box, el, body, badge, frame: null };
  state.boxes.set(box.id, record);

  handle.addEventListener('pointerdown', (e) => {
    const from = { x: box.x, y: box.y };
    trackDrag(handle, e, (dx, dy) => moveBox(box, from.x + dx, from.y + dy), () => {
      changed();
      announce(`${kind} moved`);
    });
  });
  handle.addEventListener('keydown', (e) => {
    const dir = { ArrowLeft: [-1, 0, 'left'], ArrowRight: [1, 0, 'right'], ArrowUp: [0, -1, 'up'], ArrowDown: [0, 1, 'down'] }[e.key];
    if (dir) {
      e.preventDefault();
      const step = e.shiftKey ? 1 : STEP;
      moveBox(box, box.x + dir[0] * step, box.y + dir[1] * step);
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      changed();
      announce(`Moved ${dir[2]}`);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      deleteBox(box);
    }
  });

  grip.addEventListener('pointerdown', (e) => {
    const from = { w: box.w, h: box.h };
    trackDrag(grip, e, (dx, dy) => resizeBox(box, from.w + dx, from.h + dy), () => {
      changed();
      announce(`${kind} resized`);
    });
  });
  grip.addEventListener('keydown', (e) => {
    const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!dir) return;
    e.preventDefault();
    const step = e.shiftKey ? 1 : STEP;
    resizeBox(box, box.w + dir[0] * step, box.h + dir[1] * step);
    changed();
    announce(dir[0] + dir[1] > 0 ? 'Made larger' : 'Made smaller');
  });

  if (box.type === 'html') {
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', EMBED_SANDBOX);
    frame.setAttribute('allow', 'fullscreen; clipboard-write');
    frame.referrerPolicy = 'no-referrer';
    frame.title = baseName(box.src);
    frame.src = frameSrc(box);
    body.append(frame);
    record.frame = frame;
    applyZoom(record);
  } else {
    renderText(box);
  }
  surface.append(el);
  return el;
}

function renderText(box) {
  const record = state.boxes.get(box.id);
  const view = document.createElement('div');
  view.className = 'md';
  view.tabIndex = 0;
  renderMarkdown(view, box.text, {
    onTask(index, checked) {
      box.text = toggleTask(box.text, index, checked);
      renderText(box);
      changed();
    },
  });
  // Click to edit, unless the click was on something that has its own job
  // (a link, a checkbox, a copy button) or was the end of selecting text.
  view.addEventListener('click', (e) => {
    if (e.target.closest('a, button, input, summary, video, audio')) return;
    if (!document.getSelection().isCollapsed) return;
    startEdit(box);
  });
  view.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target === view) { e.preventDefault(); startEdit(box); }
  });
  // Images load after layout; the page may need to grow for them.
  view.addEventListener('load', fitSurface, true);
  record.body.replaceChildren(view);
  return view;
}

function boxMenuItems(box) {
  const items = [];
  if (box.type === 'html') {
    items.push(
      { label: 'Reload', action: () => { const f = state.boxes.get(box.id)?.frame; if (f) f.src = frameSrc(box); } },
      { label: 'Open in new tab', action: () => window.open(frameSrc(box), '_blank', 'noopener') },
      { label: 'Zoom in', disabled: (box.zoom || 1) >= ZOOM_MAX, action: () => zoomStep(box, 1) },
      { label: 'Zoom out', disabled: (box.zoom || 1) <= ZOOM_MIN, action: () => zoomStep(box, -1) },
      { label: `Actual size${(box.zoom || 1) === 1 ? '' : ` (now ${Math.round(box.zoom * 100)}%)`}`, disabled: (box.zoom || 1) === 1, action: () => setZoom(box, 1) },
    );
  } else {
    items.push({ label: 'Edit', action: () => startEdit(box) });
  }
  items.push(
    { label: 'Duplicate', action: () => {
      const copy = { ...box, id: newId(), x: box.x + 24, y: box.y + 24 };
      mountBox(copy);
      changed();
    } },
    { label: 'Delete', danger: true, action: () => deleteBox(box) },
  );
  return items;
}

function removeBox(id) {
  const record = state.boxes.get(id);
  if (!record) return;
  if (state.editing === id) state.editing = null;
  record.el.remove();
  state.boxes.delete(id);
}

function deleteBox(box) {
  const page = state.current;
  removeBox(box.id);
  changed();
  toast(box.type === 'html' ? 'Embedded file removed from the page.' : 'Text box deleted.', {
    label: 'Undo',
    run: () => {
      if (state.current !== page || state.boxes.has(box.id)) return;
      mountBox(box);
      changed();
    },
  });
}

function addTextBox(x, y, text = '', width = 480) {
  const box = { id: newId(), type: 'text', x: Math.max(0, Math.round(x)), y: Math.max(TOP_GAP, Math.round(y)), w: width, text };
  mountBox(box);
  fitSurface();
  return box;
}

// ---------- editing ----------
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

function startEdit(box) {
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
    changed();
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
      addFiles(files, null, area);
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

function finishEdit(box, keepFocus = false) {
  if (state.editing !== box.id) return;
  state.editing = null;
  const record = state.boxes.get(box.id);
  if (!record) return;
  record.el.classList.remove('editing');
  const area = record.body.querySelector('textarea');
  if (area) box.text = area.value.replace(/\s+$/, '');
  if (!box.text.trim()) {
    removeBox(box.id);
    changed();
    return;
  }
  const view = renderText(box);
  if (keepFocus) view.focus({ preventScroll: true });
  fitSurface();
}

function commitEditing() {
  const record = state.editing && state.boxes.get(state.editing);
  if (record) finishEdit(record.box);
}

// ---------- adding files: images, HTML to embed, anything else ----------
const isImage = (f) => f.type.startsWith('image/') || /\.(png|jpe?g|gif|webp|avif|svg|bmp|heic)$/i.test(f.name);
const isHtml = (f) => f.type === 'text/html' || /\.html?$/i.test(f.name);
const isText = (f) => /\.(md|markdown|txt)$/i.test(f.name);
const mdPath = (p) => encodeURI(p).replace(/\(/g, '%28').replace(/\)/g, '%29');
const mdLabel = (s) => s.replace(/[[\]\\]/g, ' ');

async function addFiles(files, point, area) {
  if (!state.current || !files.length) return;
  let { x, y } = point || viewCorner();
  statusEl.textContent = 'Adding…';
  for (const file of files) {
    try {
      if (isHtml(file)) {
        const { path } = await api.upload(file);
        const box = { id: newId(), type: 'html', x: Math.max(0, Math.round(x)), y: Math.max(TOP_GAP, Math.round(y)), w: 640, h: 420, src: path };
        mountBox(box);
        x += 32; y += 32;
      } else if (isText(file) && !area) {
        addTextBox(x, y, (await file.text()).replace(/\r\n?/g, '\n').trim(), 520);
        x += 32; y += 32;
      } else {
        const { path, name } = await api.upload(file);
        const label = mdLabel(name.replace(/\.[^.]+$/, ''));
        const snippet = isImage(file) ? `![${label}](${mdPath(path)})` : `[${mdLabel(name)}](${mdPath(path)})`;
        if (area && area.isConnected) {
          const before = area.value.slice(0, area.selectionStart);
          insertText(area, `${before && !before.endsWith('\n') ? '\n' : ''}${snippet}\n`);
        } else {
          addTextBox(x, y, snippet, isImage(file) ? 420 : 320);
          x += 32; y += 32;
        }
      }
    } catch (err) {
      toast(`Could not add ${file.name}: ${err.message}`);
    }
  }
  changed();
}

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
  if (!e.target.closest?.('.main') || !state.current) return;
  const area = e.target.closest('textarea.editor');
  const point = clientToSurface(e.clientX, e.clientY);
  if (hasFiles(e)) { addFiles([...e.dataTransfer.files], point, area); return; }
  const html = e.dataTransfer.getData('text/html');
  const text = e.dataTransfer.getData('text/plain');
  const page = area ? null : htmlFileFromClipboard({ html, text });
  if (page) { addFiles([htmlPageFile(page)], point, null); return; }
  const md = clipboardToMarkdown({ html, text }, { origin: location.origin });
  if (!md.trim()) return;
  if (area) {
    const caret = document.caretPositionFromPoint?.(e.clientX, e.clientY);
    if (caret?.offsetNode === area) area.setSelectionRange(caret.offset, caret.offset);
    insertText(area, md);
    return;
  }
  commitEditing();
  addTextBox(point.x - 12, point.y - 14, md, 560);
  changed();
  announce('Dropped text added as a text box');
});

// ---------- paste onto the page (Cmd+V with no text box open) ----------
// Where the pointer last was over the canvas, so a paste lands where you are looking.
let pointer = null;
scroller.addEventListener('pointermove', (e) => { pointer = { x: e.clientX, y: e.clientY }; }, { passive: true });
scroller.addEventListener('pointerleave', () => { pointer = null; });

function pastePoint() {
  let { x, y } = viewCorner();
  if (pointer) {
    const p = clientToSurface(pointer.x, pointer.y);
    x = Math.max(0, Math.round(p.x - 12));
    y = Math.max(TOP_GAP, Math.round(p.y - 14));
  }
  // Paste twice in the same spot and the second one sits a little lower and to the right.
  const taken = () => [...state.boxes.values()].some(({ box }) => Math.abs(box.x - x) < 8 && Math.abs(box.y - y) < 8);
  while (taken()) { x += 32; y += 32; }
  return { x, y };
}

function htmlPageFile(source) {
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
  changed();
  announce('Pasted as a text box');
});

$('add-file').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  addFiles([...fileInput.files], null, null);
  fileInput.value = '';
});
$('add-text').addEventListener('click', () => {
  if (!state.current) return;
  commitEditing();
  let { x, y } = viewCorner();
  const taken = () => [...state.boxes.values()].some(({ box }) => Math.abs(box.x - x) < 8 && Math.abs(box.y - y) < 8);
  while (taken()) { x += 32; y += 32; }
  startEdit(addTextBox(x, y));
});

// Click an empty spot to type there. Dragging the empty canvas with a mouse pans it.
let pan = null;
let panned = false;
surface.addEventListener('pointerdown', (e) => {
  if (e.target !== surface || e.button !== 0 || e.pointerType !== 'mouse') return;
  panned = false;
  pan = { x: e.clientX, y: e.clientY, sl: scroller.scrollLeft, st: scroller.scrollTop, id: e.pointerId };
});
surface.addEventListener('pointermove', (e) => {
  if (!pan || e.pointerId !== pan.id) return;
  const dx = e.clientX - pan.x;
  const dy = e.clientY - pan.y;
  if (!panned && Math.hypot(dx, dy) < 4) return;
  if (!panned) {
    panned = true;
    surface.setPointerCapture(e.pointerId);
    surface.classList.add('panning');
  }
  scroller.scrollTo(pan.sl - dx, pan.st - dy);
});
const endPan = () => { pan = null; surface.classList.remove('panning'); };
surface.addEventListener('pointerup', endPan);
surface.addEventListener('pointercancel', endPan);
surface.addEventListener('click', (e) => {
  if (e.target !== surface || !state.current) return;
  if (panned) { panned = false; return; }
  const at = clientToSurface(e.clientX, e.clientY);
  startEdit(addTextBox(at.x - 12, at.y - 14));
});

// ---------- settings: theme ----------
const settings = { theme: document.documentElement.dataset.theme || 'dark', embedTheme: true };
const settingsDialog = $('settings');
const settingsForm = settingsDialog.querySelector('form');

// Embedded pages that have their own dark and light styles are shown in the app's
// theme. "Match my Mac" needs nothing: such pages follow the Mac by themselves.
function frameSrc(box) {
  const scheme = settings.embedTheme && settings.theme !== 'system' ? settings.theme : '';
  return embedUrl(box.src) + (scheme ? `?scheme=${scheme}` : '');
}

function applySettings(next) {
  Object.assign(settings, next);
  document.documentElement.dataset.theme = settings.theme;
  for (const record of state.boxes.values()) {
    if (!record.frame) continue;
    const src = frameSrc(record.box);
    if (record.frame.getAttribute('src') !== src) record.frame.src = src;
  }
}

$('open-settings').addEventListener('click', () => {
  settingsForm.elements.theme.value = settings.theme;
  settingsForm.elements.embedTheme.checked = settings.embedTheme;
  settingsDialog.showModal();
});
settingsForm.addEventListener('change', async () => {
  const patch = { theme: settingsForm.elements.theme.value, embedTheme: settingsForm.elements.embedTheme.checked };
  applySettings(patch);
  try { applySettings(await api.saveSettings(patch)); } catch (err) { toast(`Could not save settings: ${err.message}`); }
});

// ---------- zooming an embedded file ----------
// Pinch, Cmd+scroll or Cmd+plus/minus/0 over an embedded file zooms that file the
// way Chrome zooms a page. Its zoom is saved with the page (zoom=1.25).
function applyZoom(record) {
  const z = record.box.zoom || 1;
  if (record.frame) record.frame.style.zoom = z === 1 ? '' : String(z);
  if (record.badge) {
    record.badge.hidden = z === 1;
    record.badge.textContent = `${Math.round(z * 100)}%`;
    record.badge.title = `Zoomed to ${Math.round(z * 100)}%. Click for 100%.`;
    record.badge.setAttribute('aria-label', `Zoom ${Math.round(z * 100)}%. Reset to 100%`);
  }
}

function flashZoom(record) {
  let flash = record.el.querySelector('.zoom-flash');
  if (!flash) {
    flash = document.createElement('div');
    flash.className = 'zoom-flash';
    flash.setAttribute('aria-hidden', 'true');
    record.el.append(flash);
  }
  flash.textContent = `${Math.round((record.box.zoom || 1) * 100)}%`;
  flash.classList.add('show');
  clearTimeout(record.flashTimer);
  record.flashTimer = setTimeout(() => flash.classList.remove('show'), 900);
}

/** Whole percents, with a slight catch at 100% so a pinch can stop right there. */
function zoomLevel(value, min, max) {
  const z = Math.round(clamp(value, min, max) * 100) / 100;
  return Math.abs(z - 1) < 0.03 ? 1 : z;
}

function nextZoomStep(z, dir, min, max) {
  const steps = ZOOM_STEPS.filter((s) => s >= min && s <= max);
  return dir > 0 ? steps.find((s) => s > z + 0.001) : [...steps].reverse().find((s) => s < z - 0.001);
}

/** A mouse-wheel notch is one zoom step; a pinch or smooth scroll is a factor. */
function wheelChange(dy) {
  // (A notch from a zoomed embed comes back as 99.99999 or so, hence the rounding.)
  const whole = Math.round(dy);
  if (Math.abs(whole) >= 50 && Math.abs(dy - whole) < 0.01) return { step: dy < 0 ? 1 : -1 };
  return { factor: clamp(Math.exp(-dy / 100), 0.5, 2) };
}

function setZoom(box, value) {
  const record = state.boxes.get(box.id);
  if (!record?.frame) return;
  // The running value is kept between pinch events, so small ones add up.
  box.zoomRaw = clamp(value, ZOOM_MIN, ZOOM_MAX);
  const z = zoomLevel(value, ZOOM_MIN, ZOOM_MAX);
  if (z === (box.zoom || 1)) return;
  box.zoom = z;
  applyZoom(record);
  flashZoom(record);
  markDirty();
  announce(`Zoom ${Math.round(z * 100)}%`);
}

function zoomStep(box, dir) {
  if (dir === 0) return setZoom(box, 1);
  const next = nextZoomStep(box.zoom || 1, dir, ZOOM_MIN, ZOOM_MAX);
  if (next) setZoom(box, next);
}

function wheelZoom(box, dy) {
  const change = wheelChange(dy);
  if (change.step) zoomStep(box, change.step);
  else setZoom(box, (box.zoomRaw ?? box.zoom ?? 1) * change.factor);
}

window.addEventListener('message', (e) => {
  const d = e.data;
  if (!d || d.canvasNotes !== 1 || !d.zoom) return;
  const record = [...state.boxes.values()].find((r) => r.frame && r.frame.contentWindow === e.source);
  if (!record) return;
  if (d.zoom === 'wheel') {
    // The embed measures in its own, zoomed pixels (its zoom times the canvas zoom);
    // bring that back to screen pixels.
    wheelZoom(record.box, (Number(d.dy) || 0) * (record.box.zoom || 1) * canvasZoom);
  } else {
    zoomStep(record.box, { in: 1, out: -1, reset: 0 }[d.zoom] ?? 0);
  }
});

// ---------- zooming the canvas ----------
// Pinch, Cmd+scroll or Cmd+plus/minus/0 anywhere but over an embedded file zooms the
// canvas: everything on it grows or shrinks together, around the pointer. The sidebar
// and the bar above stay as they are. Each page keeps its own zoom, in this browser.
const CANVAS_MIN = 0.25;
const CANVAS_MAX = 3;
let canvasRaw = 1;
const zoomKey = (name) => `canvas-notes:zoom:${name}`;
const zoomOutBtn = $('zoom-out');
const zoomInBtn = $('zoom-in');
const zoomLevelBtn = $('zoom-level');

function showCanvasZoom() {
  const pct = Math.round(canvasZoom * 100);
  zoomLevelBtn.textContent = `${pct}%`;
  zoomLevelBtn.title = canvasZoom === 1 ? 'Zoom the canvas with a pinch or Cmd+plus and minus' : 'Back to 100% (Cmd+0)';
  zoomLevelBtn.setAttribute('aria-label', `Canvas zoom ${pct}%. Reset to 100%`);
  zoomOutBtn.disabled = canvasZoom <= CANVAS_MIN;
  zoomInBtn.disabled = canvasZoom >= CANVAS_MAX;
}

function savedCanvasZoom(name) {
  try { return clamp(Number(localStorage.getItem(zoomKey(name))) || 1, CANVAS_MIN, CANVAS_MAX); } catch { return 1; }
}

function rememberCanvasZoom(name, z) {
  try {
    if (z === 1) localStorage.removeItem(zoomKey(name));
    else localStorage.setItem(zoomKey(name), String(z));
  } catch { /* private mode: zoom is just not remembered */ }
}

/** Set the zoom as a page opens (no scrolling). */
function applyCanvasZoom(z) {
  canvasZoom = canvasRaw = z;
  surface.style.zoom = z === 1 ? '' : String(z);
  showCanvasZoom();
}

/** Zoom around a point on screen (the pointer), or the middle of the view. */
function setCanvasZoom(value, anchor = null) {
  if (!state.current) return;
  canvasRaw = clamp(value, CANVAS_MIN, CANVAS_MAX);
  const z = zoomLevel(value, CANVAS_MIN, CANVAS_MAX);
  if (z === canvasZoom) return;
  const view = scroller.getBoundingClientRect();
  const ax = anchor ? anchor.x : view.left + scroller.clientWidth / 2;
  const ay = anchor ? anchor.y : view.top + scroller.clientHeight / 2;
  const spot = clientToSurface(ax, ay);
  canvasZoom = z;
  surface.style.zoom = z === 1 ? '' : String(z);
  // Keep that spot where it was on screen.
  const left = Math.max(0, spot.x * z - (ax - view.left));
  const top = Math.max(0, spot.y * z - (ay - view.top));
  fitNow(left, top);
  scroller.scrollTo(left, top);
  showCanvasZoom();
  rememberCanvasZoom(state.current, z);
  announce(`Canvas zoom ${Math.round(z * 100)}%`);
}

function canvasStep(dir, anchor = null) {
  if (dir === 0) return setCanvasZoom(1, anchor);
  const next = nextZoomStep(canvasZoom, dir, CANVAS_MIN, CANVAS_MAX);
  if (next) setCanvasZoom(next, anchor);
}

zoomOutBtn.addEventListener('click', () => canvasStep(-1));
zoomInBtn.addEventListener('click', () => canvasStep(1));
zoomLevelBtn.addEventListener('click', () => canvasStep(0));

// A pinch or Cmd+scroll never zooms the whole app. Over an embedded file it zooms that
// file (Chrome runs embeds in their own process, so a pinch over one can arrive here
// rather than in the embed); anywhere else it zooms the canvas.
window.addEventListener('wheel', (e) => {
  if (!e.ctrlKey && !e.metaKey) return;
  e.preventDefault();
  const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
  const el = e.target.closest?.('.box-html');
  const record = el && state.boxes.get(el.dataset.id);
  if (record) { wheelZoom(record.box, dy); return; }
  const anchor = e.target.closest?.('.scroller') ? { x: e.clientX, y: e.clientY } : null;
  const change = wheelChange(dy);
  if (change.step) canvasStep(change.step, anchor);
  else setCanvasZoom(canvasRaw * change.factor, anchor);
}, { passive: false });

// Cmd+plus, minus and 0: the embed whose bar has focus, otherwise the canvas. (Inside an
// embed, the embed's own helper sends these keys up as messages.)
document.addEventListener('keydown', (e) => {
  if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
  const dir = { '=': 1, '+': 1, '-': -1, _: -1, 0: 0 }[e.key];
  if (dir === undefined) return;
  e.preventDefault();
  const el = document.activeElement?.closest?.('.box-html');
  const record = el && state.boxes.get(el.dataset.id);
  if (record) zoomStep(record.box, dir);
  else canvasStep(dir);
});

// ---------- pages ----------
const pageHash = (name) => `#/page/${encodeURIComponent(name)}`;

function pageFromHash() {
  const m = /^#\/page\/(.+)$/.exec(location.hash);
  if (!m) return null;
  try { return decodeURIComponent(m[1]); } catch { return null; }
}

function renderPageList() {
  const filter = pageFilter.value.trim().toLowerCase();
  pageList.replaceChildren();
  state.pages.forEach((name, index) => {
    if (filter && !name.toLowerCase().includes(filter)) return;
    const item = document.createElement('li');
    const link = document.createElement('a');
    link.className = 'page-link';
    link.href = pageHash(name);
    link.textContent = name;
    if (name === state.current) link.setAttribute('aria-current', 'page');
    const menu = createMenu({
      label: `Actions for ${name}`,
      items: () => [
        { label: 'Rename', action: () => renamePrompt(name) },
        { label: 'Move up', disabled: index === 0, action: () => movePage(name, -1) },
        { label: 'Move down', disabled: index === state.pages.length - 1, action: () => movePage(name, 1) },
        { label: 'Delete', danger: true, action: () => deletePage(name) },
      ],
    });
    item.append(link, ...menu.nodes);
    item.addEventListener('contextmenu', (e) => { e.preventDefault(); menu.openAt(e.clientX, e.clientY); });
    pageList.append(item);
  });
  if (!pageList.children.length && state.pages.length) {
    const none = document.createElement('li');
    none.className = 'no-match';
    none.textContent = 'No pages match.';
    pageList.append(none);
  }
}

async function refreshPages() {
  const { pages, vault } = await api.pages();
  $('vault-path').textContent = vault;
  $('vault-path').title = `Notes are saved in ${vault}`;
  if (JSON.stringify(pages) !== JSON.stringify(state.pages) || !pageList.children.length) {
    state.pages = pages;
    renderPageList();
  }
}

function showPage(name, content) {
  state.editing = null;
  for (const { el } of state.boxes.values()) el.remove();
  state.boxes.clear();
  state.current = name;
  state.saved = content;
  state.dirty = false;
  for (const box of parsePage(content)) mountBox(box);
  applyCanvasZoom(savedCanvasZoom(name));
  titleInput.value = name;
  titleInput.disabled = false;
  document.title = `${name} · Canvas Notes`;
  statusEl.textContent = '';
  emptyEl.hidden = true;
  scroller.hidden = false;
  fitSurface();
}

function showEmpty() {
  for (const { el } of state.boxes.values()) el.remove();
  state.boxes.clear();
  state.current = null;
  state.dirty = false;
  titleInput.value = '';
  titleInput.disabled = true;
  document.title = 'Canvas Notes';
  scroller.hidden = true;
  emptyEl.hidden = false;
  renderPageList();
}

let opening = 0;
async function openPage(name) {
  const ticket = ++opening;
  commitEditing();
  await save();
  let page;
  try {
    // Following a [[link]] to a page that does not exist yet creates it.
    // Names match without regard to case, as files do on a Mac.
    const find = () => state.pages.find((p) => p.toLowerCase() === name.toLowerCase());
    if (!find()) await refreshPages();
    const existing = find();
    if (existing) {
      page = await api.page(existing);
    } else {
      const created = await api.create(name, state.current, '');
      await refreshPages();
      page = { name: created.name, content: '' };
    }
  } catch (err) {
    if (ticket === opening) toast(err.message);
    return;
  }
  if (ticket !== opening) return;
  showPage(page.name, page.content);
  scroller.scrollTo(0, 0);
  renderPageList();
  if (pageFromHash() !== page.name) history.replaceState(null, '', pageHash(page.name));
}

// Navigate from script: one history entry, one load (no hashchange round trip).
function go(name) {
  history.pushState(null, '', pageHash(name));
  return openPage(name);
}

async function route() {
  const wanted = pageFromHash();
  if (wanted && wanted === state.current) return;
  if (wanted) return openPage(wanted);
  if (state.pages.length) { location.replace(pageHash(state.pages[0])); return; }
  showEmpty();
}
window.addEventListener('hashchange', route);

async function newPage() {
  try {
    await save();
    const { name } = await api.create('Untitled', state.current, '');
    await refreshPages();
    await go(name);
    titleInput.focus();
    titleInput.select();
  } catch (err) { toast(err.message); }
}
$('new-page').addEventListener('click', newPage);
$('empty-new').addEventListener('click', newPage);

async function renamePrompt(name) {
  if (state.current !== name) await go(name);
  titleInput.focus();
  titleInput.select();
}

async function renameCurrent() {
  const from = state.current;
  const to = titleInput.value.trim();
  if (!from) return;
  if (!to || to === from) { titleInput.value = from; return; }
  try {
    commitEditing();
    await save();
    const { name } = await api.rename(from, to);
    rememberCanvasZoom(name, canvasZoom);
    rememberCanvasZoom(from, 1);
    state.current = name;
    titleInput.value = name;
    document.title = `${name} · Canvas Notes`;
    history.replaceState(null, '', pageHash(name));
    await refreshPages();
    renderPageList();
  } catch (err) {
    titleInput.value = from;
    toast(err.message);
  }
}
titleInput.addEventListener('change', renameCurrent);
titleInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); titleInput.blur(); }
  if (e.key === 'Escape') { titleInput.value = state.current || ''; titleInput.blur(); }
});

async function movePage(name, delta) {
  const order = [...state.pages];
  const i = order.indexOf(name);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= order.length) return;
  [order[i], order[j]] = [order[j], order[i]];
  try {
    state.pages = (await api.order(order)).pages;
    renderPageList();
    announce(`${name} moved ${delta < 0 ? 'up' : 'down'}`);
  } catch (err) { toast(err.message); }
}

async function deletePage(name) {
  const ok = await confirmDialog({
    title: `Delete “${name}”?`,
    text: 'The page moves to the .trash folder inside your notes folder, so you can get it back from there.',
    ok: 'Delete page',
  });
  if (!ok) return;
  try {
    if (state.current === name) { commitEditing(); await save(); }
    const index = state.pages.indexOf(name);
    await api.remove(name);
    rememberCanvasZoom(name, 1);
    await refreshPages();
    if (state.current === name) {
      state.current = null;
      const next = state.pages[Math.min(index, state.pages.length - 1)];
      if (next) await go(next); else { history.replaceState(null, '', '#'); showEmpty(); }
    }
  } catch (err) { toast(err.message); }
}

pageFilter.addEventListener('input', renderPageList);

// ---------- pick up edits made outside the app (Finder, Obsidian, another editor) ----------
let externalTimer;
function onExternalChange() {
  clearTimeout(externalTimer);
  externalTimer = setTimeout(async () => {
    try {
      await refreshPages();
      const name = state.current;
      if (!name) { if (state.pages.length) route(); return; }
      if (!state.pages.includes(name)) {
        state.current = null;
        state.dirty = false;
        history.replaceState(null, '', '#');
        route();
        return;
      }
      if (state.dirty || state.editing || state.busy) return;
      await saveChain;
      const { content } = await api.page(name);
      if (state.current !== name || state.dirty || state.editing || state.busy) return;
      if (content !== state.saved) {
        const pos = [scroller.scrollLeft, scroller.scrollTop];
        showPage(name, content);
        requestAnimationFrame(() => scroller.scrollTo(...pos));
      }
    } catch { /* the server is away; saving will report it */ }
  }, 300);
}

// ---------- start ----------
async function start() {
  try {
    // Listen before the first load, then resync once loaded, so a change made
    // in between is not missed. "open" also fires on reconnect (after sleep).
    let ready = false;
    const events = new EventSource('/api/events');
    const resync = () => { if (ready) onExternalChange(); };
    events.addEventListener('change', resync);
    events.addEventListener('open', resync);
    window.addEventListener('focus', resync);
    await initSanitizer();
    try { applySettings(await api.settings()); } catch { /* keep the theme the page was served with */ }
    await refreshPages();
    await route();
    ready = true;
    onExternalChange();
  } catch (err) {
    toast(err.message);
  }
}
start();

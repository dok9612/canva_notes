// Writing with the on-screen keyboard: where a new text box goes on a small screen, keeping
// the cursor in view above the keyboard, and a row of keys that phone keyboards hide.
import { TOP_GAP, clamp, on, scroller, state, surface } from '../core.js';
import { clientToSurface } from '../canvas.js';
import { rectOf } from '../arrange.js';
import { addTextBox } from '../boxes.js';
import { activeEditor, commitEditing, finishEdit, startEdit } from '../editor.js';
import { setCanvasZoom } from '../zoom.js';
import { letGo } from './boxes.js';
import { iconButton, textButton, usingFinger } from './input.js';

const root = document.documentElement;
const main = document.querySelector('.main');

// ---------- where a new text box goes ----------
const WIDTH = 480;   // what it is with a mouse
const MARGIN = 16;
const INSET = 24;    // between a group's frame and the notes in it
const NARROW = 180;  // a gap less wide than this is not worth writing in
const BAR = 40;      // room for a box's bar between two boxes

/** What is in view, in canvas units. */
const viewRect = () => ({
  x: scroller.scrollLeft / state.zoom, y: scroller.scrollTop / state.zoom,
  w: scroller.clientWidth / state.zoom, h: scroller.clientHeight / state.zoom,
});
const notes = () => [...state.boxes.values()].filter(({ box, el }) => box.type !== 'group' && !el.hidden).map(rectOf);

const groupsAt = (x, y) => [...state.boxes.values()].map(({ box }) => box)
  .filter((b) => b.type === 'group' && !b.collapsed && x > b.x && x < b.x + b.w && y > b.y && y < b.y + b.h);

/** As wide as there is room for around a spot: between the boxes beside it, in the group
 *  around it, and in view. */
function roomAround({ x, y }) {
  const view = viewRect();
  let left = view.x + MARGIN;
  let right = view.x + view.w - MARGIN;
  for (const group of groupsAt(x, y)) {
    left = Math.max(left, group.x + INSET);
    right = Math.min(right, group.x + group.w - INSET);
  }
  for (const r of notes()) {
    if (r.y > y + BAR || r.y + r.h < y - BAR / 2) continue;
    if (r.x + r.w <= x) left = Math.max(left, r.x + r.w + MARGIN);
    else if (r.x >= x) right = Math.min(right, r.x - MARGIN);
  }
  if (right - left < NARROW) return { x, w: Math.min(WIDTH, view.w - 2 * MARGIN) };
  const w = Math.min(WIDTH, right - left);
  return { x: clamp(x, left, right - w), w };
}

/** Start a text box at a point on screen. */
export function writeAt(clientX, clientY) {
  commitEditing();
  if (state.zoom < 1) setCanvasZoom(1, { x: clientX, y: clientY });
  const at = clientToSurface(clientX, clientY);
  const { x, w } = roomAround({ x: at.x - 12, y: at.y - 14 });
  startEdit(addTextBox(x, at.y - 14, '', w));
}

/** Start a text box in the first free place from the top of the view down. */
export function writeInView() {
  commitEditing();
  if (state.zoom < 1) setCanvasZoom(1);
  const view = viewRect();
  const x = view.x + MARGIN;
  const w = Math.min(WIDTH, view.w - 2 * MARGIN);
  const taken = notes().filter((r) => r.x < x + w && r.x + r.w > x).sort((a, b) => a.y - b.y);
  let y = Math.max(TOP_GAP, view.y + MARGIN);
  for (const r of taken) if (r.y < y + 2 * BAR && r.y + r.h > y - BAR / 2) y = r.y + r.h + BAR;
  startEdit(addTextBox(x, y, '', w));
}

// ---------- the cursor stays in view ----------
/** Where the cursor is on screen. */
function cursorRect() {
  const { dom } = activeEditor();
  const at = document.getSelection();
  if (dom.isContentEditable && at.focusNode && dom.contains(at.focusNode)) {
    const range = document.createRange();
    range.setStart(at.focusNode, at.focusOffset);
    const rect = range.getClientRects()[0];
    if (rect) return rect;
    const el = at.focusNode.nodeType === Node.TEXT_NODE ? at.focusNode.parentElement : at.focusNode;
    return (el.childNodes[at.focusOffset]?.getBoundingClientRect ? el.childNodes[at.focusOffset] : el).getBoundingClientRect();
  }
  // A plain text field does not tell. Its share of the text above the cursor is close enough.
  const r = dom.getBoundingClientRect();
  const lines = dom.value.split('\n').length;
  const line = dom.value.slice(0, dom.selectionEnd).split('\n').length;
  const height = r.height / lines;
  return new DOMRect(r.left, r.top + (line - 1) * height, 1, Math.min(height, 40));
}

function showCursor() {
  if (!activeEditor()) return;
  const r = cursorRect();
  const view = scroller.getBoundingClientRect();
  const room = Math.min(24, view.height / 6);
  const down = r.bottom + room - view.bottom;
  const up = r.top - room - view.top;
  if (down > 0) scroller.scrollTop += Math.min(down, Math.max(0, up));
  // If it was out of view, show it with a few of the lines before it.
  else if (r.top < view.top) scroller.scrollTop += r.top - view.top - view.height / 3;
  else if (up < 0) scroller.scrollTop += up;
}

/** Make an open box readable on a small screen: at least full size, and all of its width in
 *  view (css/mobile.css makes it no wider than that while it is being edited). */
function prepare({ box, el }) {
  if (state.zoom < 1) {
    const r = el.getBoundingClientRect();
    const view = scroller.getBoundingClientRect();
    setCanvasZoom(1, { x: clamp(r.left, view.left, view.right), y: clamp(r.top, view.top, view.bottom) });
  }
  const view = viewRect();
  const side = MARGIN / 2 / state.zoom;
  if (box.x - side < view.x || box.x + el.offsetWidth + side > view.x + view.w) scroller.scrollLeft = (box.x - side) * state.zoom;
  showCursor();
}

let open = null; // the id of the box that is being edited
function follow() {
  if (state.editing === open) return;
  open = state.editing;
  if (open && usingFinger()) prepare(state.boxes.get(open));
}
// Any part of the app can open or close the editor; the class it sets is the sign.
new MutationObserver(follow).observe(surface, { subtree: true, attributes: true, attributeFilter: ['class'] });
on('unmount', follow);

function measure() {
  root.style.setProperty('--view-width', `${scroller.clientWidth}px`);
  if (usingFinger()) showCursor();
}
new ResizeObserver(measure).observe(scroller);

// ---------- the keyboard ----------
// On Android the page gets smaller when the keyboard opens (see the viewport line in
// index.html). An iPhone lays the keyboard over the page and moves the page up behind it:
// make the app as tall as what can still be seen, and put it back in place.
const visible = window.visualViewport;
function fitToKeyboard() {
  const covered = window.innerHeight - visible.height;
  const keyboard = covered > 80 && visible.scale < 1.05;
  root.classList.toggle('keyboard', keyboard);
  for (const [name, value] of [['--app-height', visible.height], ['--app-top', visible.offsetTop]]) {
    if (keyboard) root.style.setProperty(name, `${value}px`);
    else root.style.removeProperty(name);
  }
  // On its side a phone has three lines of height left: those are for the text.
  root.classList.toggle('low', visible.height < 320);
  if (window.scrollY) window.scrollTo(0, 0);
}
visible?.addEventListener('resize', fitToKeyboard);
visible?.addEventListener('scroll', fitToKeyboard);

// ---------- keys ----------
/** Press a key in the editor as a keyboard would. Says whether the editor did something. */
function pressKey(dom, key, keyCode) {
  const options = { key, code: key, keyCode, which: keyCode, bubbles: true, cancelable: true };
  const down = new KeyboardEvent('keydown', options);
  down.synthetic = true; // the editor holds back some keys on phones, but not this kind
  dom.dispatchEvent(down);
  return down.defaultPrevented;
}

/** Put a character in as a keyboard does. Says whether the editor could be reached that way. */
function typeCharacter(dom, text) {
  if (document.execCommand('insertText', false, text)) return true;
  // Chrome on Android hands what is typed to the editor by way of an EditContext.
  const context = dom.editContext;
  if (!context) return false;
  const [from, to] = [context.selectionStart, context.selectionEnd].sort((a, b) => a - b);
  const end = from + text.length;
  context.updateText(from, to, text);
  context.updateSelection(end, end);
  context.dispatchEvent(new TextUpdateEvent('textupdate', {
    text, updateRangeStart: from, updateRangeEnd: to, selectionStart: end, selectionEnd: end,
  }));
  return true;
}

/** Type something, so that the editor does with it what it always does with what you type:
 *  it closes a bracket, say, or makes a block of three backticks. */
async function type({ dom, insert }, text) {
  dom.focus({ preventScroll: true });
  for (const character of text) {
    if (!typeCharacter(dom, character)) insert(character);
    await null; // the editor looks at each of them before the next one comes
  }
}

const beforeCursor = (dom) => dom.value.slice(0, dom.selectionStart);
const hasTextBefore = (dom) => Boolean(beforeCursor(dom).split('\n').at(-1).trim());

/** Start the line the cursor is on with something, or a new line if this one has text. */
const startLine = ({ dom, insert }, text) => insert(hasTextBefore(dom) ? `\n${text}` : text);

function undo({ dom }) {
  const ask = new InputEvent('beforeinput', { inputType: 'historyUndo', bubbles: true, cancelable: true });
  if (dom.dispatchEvent(ask)) document.execCommand('undo');
}

async function codeBlock(editor) {
  const { dom, insert } = editor;
  // (Selected text goes into the block.)
  if (dom.selectionStart === dom.selectionEnd && hasTextBefore(dom)) insert('\n');
  await type(editor, '```');
  // If that did not make a block yet, Enter does.
  if (beforeCursor(dom).endsWith('```') && !pressKey(dom, 'Enter', 13)) insert('\n');
}

// What a phone's keyboard hides or lacks: a name, what it does, and the drawing on the key
// (or none, where the name says it all).
const KEYS = [
  ['Undo', undo, 'M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11'],
  ['List', (editor) => startLine(editor, '- '), 'M9 6h12M9 12h12M9 18h12M4 6h.01M4 12h.01M4 18h.01'],
  ['Task', (editor) => startLine(editor, '- [ ] '), 'M3 4h6v6H3zM3 17l2 2 4-4M13 7h8M13 17h8'],
  ['Tab', ({ dom, insert }) => { if (!pressKey(dom, 'Tab', 9)) insert('  '); }, 'M3 12h13M11 7l5 5-5 5M21 5v14'],
  ['Code block', codeBlock, '', '```'],
  ...['`', '(', ')', '[', ']', '{', '}'].map((c) => [c, (editor) => type(editor, c)]),
];

const keys = document.createElement('div');
keys.className = 'keys';
keys.setAttribute('role', 'toolbar');
keys.setAttribute('aria-label', 'More keys');
const strip = document.createElement('div');
strip.className = 'keys-strip';
for (const [label, run, shape, sign] of KEYS) {
  const key = shape ? iconButton('key', label, shape) : textButton('key', sign || label);
  if (sign) key.setAttribute('aria-label', label);
  key.addEventListener('click', () => { const editor = activeEditor(); if (editor) run(editor); });
  strip.append(key);
}
const done = textButton('edit-done', 'Done');
done.addEventListener('click', () => {
  const record = state.boxes.get(state.editing);
  if (record) finishEdit(record.box, true);
  letGo();
});
keys.append(strip, done);
main.append(keys);
// The cursor stays in the text, or the keyboard would close.
for (const type of ['pointerdown', 'mousedown']) keys.addEventListener(type, (e) => e.preventDefault());

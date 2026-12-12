// Undo and redo. After every change the page is written down as it would be saved, one text per
// box. A step is the page before a change and after it; texts that stay the same are shared, so
// many steps take little room. Each page keeps its own steps for as long as the window is open.
import { $, announce, letterOf, on, state, surface } from './core.js';
import { arrange, boundsOf, rectOf } from './arrange.js';
import { changed, showBoxes } from './boxes.js';
import { activeEditor, commitEditing } from './editor.js';
import { parsePage, serializeBoxes } from './format.js';
import { inView, isTyping, reveal } from './select.js';

const MAX_STEPS = 200; // for one page
const MAX_TEXT = 20_000_000; // characters, in the steps of all pages together
const QUICK = 1000; // arrow keys and zooming go on as one step until there is a pause (ms)

// { name, past, future, now, run }: a page's steps, what it looks like now, and the run of
// small changes that its last step is still growing with. The open page is the last one.
let pages = [];
let page = null;

// ---------- writing the page down ----------
/** The page as it would be saved: box id -> its text, in the order of the file. */
function writeDown(before = new Map()) {
  const texts = new Map();
  for (const { box } of state.boxes.values()) {
    // As it is read back from the file: without blank lines at the ends.
    const text = serializeBoxes([box.text === undefined ? box : { ...box, text: box.text.replace(/^\n+/, '').trimEnd() }]);
    if (!text) continue; // a text box with nothing in it yet
    const old = before.get(box.id);
    texts.set(box.id, old === text ? old : text);
  }
  return texts;
}

function isSame(a, b) {
  if (a.size !== b.size) return false;
  const others = b.entries();
  for (const [id, text] of a) {
    const [otherId, otherText] = others.next().value;
    if (id !== otherId || text !== otherText) return false;
  }
  return true;
}

const differing = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((id) => a.get(id) !== b.get(id));
const sizeOf = ({ before, after }) => differing(before, after)
  .reduce((sum, id) => sum + (before.get(id)?.length || 0) + (after.get(id)?.length || 0), 0);

// ---------- taking down steps ----------
let nudged = false; // the change that follows came from the arrow keys
arrange.settled.push(({ kind }) => { nudged = kind === 'nudge'; });

// Typing goes on as one step until the editor closes; closing it may still remove the box, if
// nothing is left in it. Arrow keys and zooming go on while the same boxes change in quick
// succession.
function runFor(label, after) {
  const { run } = page;
  if (label === 'Typing') return { key: activeEditor()?.dom || (run?.typing ? run.key : null), typing: true };
  if (label !== 'Resize' && label !== 'Zoom' && !(label === 'Move' && nudged)) return null;
  const key = [label, ...differing(page.now, after)].join(' ');
  return { key, until: performance.now() + QUICK };
}
const goesOn = (run, next) => Boolean(run && next && run.key === next.key && !(run.until < performance.now()));

/** Note a change. Returns its step, or null if the page is as it was. */
function record(label) {
  const after = writeDown(page.now);
  if (isSame(page.now, after)) return null;
  const run = runFor(label, after);
  const step = goesOn(page.run, run) ? page.past.pop() : { label, before: page.now };
  step.after = after;
  const isBack = isSame(step.before, after); // where the run began: nothing to undo
  if (!isBack) page.past.push(step);
  step.size = sizeOf(step);
  page.future = [];
  page.now = after;
  page.run = isBack ? null : run;
  forget();
  showButtons();
  return isBack ? null : step;
}

/** What changes by itself right after a step belongs to that step: a group that grows with its
 *  notes, say. Nobody should have to undo that by itself. */
function absorb() {
  if (!page || showing) return;
  const now = writeDown(page.now);
  if (isSame(page.now, now)) return;
  const [last, next] = [page.past.at(-1), page.future.at(-1)];
  if (last) last.size = sizeOf(Object.assign(last, { after: now }));
  if (next) next.size = sizeOf(Object.assign(next, { before: now }));
  page.now = now;
}
on('adjust', absorb);

// The oldest steps go first, beginning with the page that was not opened for the longest time.
function forget() {
  if (page.past.length > MAX_STEPS) page.past.shift();
  let total = 0;
  for (const { past, future } of pages) for (const { size } of [...past, ...future]) total += size;
  for (const { past, future } of pages) {
    const keep = past === page.past ? 1 : 0;
    while (total > MAX_TEXT && past.length + future.length > keep) total -= (past.shift() || future.shift()).size;
  }
}

let showing = false; // the change going on is an undo or a redo
on('change', (change) => {
  if (!page || showing) return;
  const step = record(change.label);
  const { name } = page;
  nudged = false;
  queueMicrotask(absorb); // when the other modules are done with this change, too
  if (!step) return;
  // For a message with an Undo button (see deleteBoxes), which can be taken away again.
  change.undo = () => { if (page?.name === name) takeBack(step); };
  step.change = change;
});
// "Text box deleted. [Undo]" has nothing left to offer when that was undone with the keys, or
// when another page is open.
const withdrawOffer = (step) => step.change?.withdraw?.();

// ---------- undo and redo ----------
/** Make the page read like this again, touching only the boxes that differ. */
function show(texts) {
  showing = true;
  showBoxes(parsePage([...texts.values()].join('\n')));
  changed('Undo');
  showing = false;
  flash(differing(page.now, texts).filter((id) => state.boxes.has(id)));
}

// Whatever was changed without a word is a step too, or undo would take it along.
function catchUp() {
  commitEditing();
  record('Change');
}

function go(from, to, side, verb) {
  if (!page || !state.current || state.busy) return;
  catchUp();
  const step = page[from].pop();
  if (!step) { announce(`Nothing to ${verb}`); return; }
  page[to].push(step);
  show(step[side]);
  page.now = writeDown(step[side]);
  page.run = null;
  showButtons();
  withdrawOffer(step);
  announce(`${verb === 'undo' ? 'Undid' : 'Redid'} ${step.label.toLowerCase() || 'the last change'}`);
}
export const undo = () => go('past', 'future', 'before', 'undo');
export const redo = () => go('future', 'past', 'after', 'redo');

/** Take back one step and nothing else. If others came after it, that means putting back the
 *  boxes it took away (unless they are there again), and that is a step of its own. */
function takeBack(step) {
  if (state.busy) return;
  catchUp();
  if (page.past.at(-1) === step) { undo(); return; }
  const missing = [...step.before.keys()].filter((id) => !step.after.has(id) && !page.now.has(id));
  if (!missing.length) return;
  const order = [...step.before.keys()];
  const ids = [...page.now.keys()];
  for (const id of missing) {
    // Back to its place in the file: after the nearest box before it that is still there.
    const previous = order.slice(0, order.indexOf(id)).findLast((other) => ids.includes(other));
    ids.splice(ids.indexOf(previous) + 1, 0, id);
  }
  show(new Map(ids.map((id) => [id, page.now.get(id) ?? step.before.get(id)])));
  record('Restore');
  announce('Brought back');
}

// Point out what changed, and go there if none of it can be seen.
function flash(ids) {
  const records = ids.map((id) => state.boxes.get(id));
  for (const { el } of records) el.classList.remove('undone');
  void surface.offsetWidth; // lets a flash that is still going on start over
  for (const { el } of records) el.classList.add('undone');
  if (records.length && !records.some((r) => inView(rectOf(r)))) reveal(boundsOf(ids));
}
surface.addEventListener('animationend', (e) => { if (e.animationName === 'undone') e.target.classList.remove('undone'); });

// ---------- pages ----------
// A page that was open before has its steps back, as long as it reads the same as then.
on('page', ({ name }) => {
  page?.past.forEach(withdrawOffer);
  const texts = writeDown();
  const kept = pages.find((p) => p.name === name);
  page = kept && isSame(kept.now, texts) ? kept : { name, past: [], future: [], now: texts, run: null };
  page.run = null;
  pages = [...pages.filter((p) => p !== kept && (p.past.length || p.future.length)), page];
  showButtons();
});
// Its boxes are taken down when another page opens. If it was renamed, this is the new name.
on('unmount', () => { if (page && state.current) page.name = state.current; });

// Someone else changed the page. Undo puts back whole texts of boxes, so a step from before
// that could take their change away. It starts afresh from here.
on('external', () => {
  if (!page) return;
  const texts = writeDown();
  if (isSame(page.now, texts)) return;
  Object.assign(page, { past: [], future: [], now: texts, run: null });
  showButtons();
});

// ---------- buttons and keys ----------
const undoButton = $('undo');
const redoButton = $('redo');

function showButton(button, word, keys, step) {
  const name = `${word} ${step?.label.toLowerCase() || ''}`.trim();
  button.disabled = !step;
  button.title = `${name} (${keys})`;
  button.setAttribute('aria-label', name);
}
function showButtons() {
  const focused = document.activeElement;
  showButton(undoButton, 'Undo', 'Cmd+Z', page.past.at(-1));
  showButton(redoButton, 'Redo', 'Shift+Cmd+Z', activeEditor()?.canRedo() ? { label: 'Typing' } : page.future.at(-1));
  // A button that goes out of use hands the focus to its neighbour.
  if (focused === undoButton && undoButton.disabled) redoButton.focus();
  else if (focused === redoButton && redoButton.disabled) undoButton.focus();
}
on('edited', () => { if (page) showButtons(); });
// In an open note they do what the keys do there, a little at a time. When nothing is left to
// take back in it, they go on with the page.
undoButton.addEventListener('click', () => { if (!activeEditor()?.undo()) undo(); });
redoButton.addEventListener('click', () => { if (!activeEditor()?.redo()) redo(); });
// The focus stays where it is, so that keys go on working on the canvas.
$('undo-redo').addEventListener('mousedown', (e) => e.preventDefault());

// In a field or the editor these keys are for the text there.
document.addEventListener('keydown', (e) => {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.isComposing || e.defaultPrevented || isTyping(e.target)) return;
  const letter = letterOf(e);
  const isRedo = letter === 'z' ? e.shiftKey : letter === 'y' && e.ctrlKey && !e.shiftKey;
  if (letter !== 'z' && !isRedo) return;
  e.preventDefault();
  if (isRedo) redo(); else undo();
});

// How the note looks while it is edited: as much as possible like the rendered note, so that
// clicking a box does not make its text jump. Every line gets the distance from the one above
// that Markdown would give it, lists and quotes the same indentation, and code blocks the
// same frame with line numbers, indentation guides and the line of the cursor marked.
import {
  BlockWrapper, Decoration, EditorView, StateField, ViewPlugin, WidgetType, syntaxHighlighting, tagHighlighter,
  tags as t,
} from '../../vendor/codemirror.mjs';
import { codeLines, codeRange, isCode } from './blocks.js';
import { unitOf, widthOf, blanks } from './indent.js';
import { noteField, noteOf, placeOf } from './note.js';
import { codeColors } from './syntax.js';

// ---------- distances, in rem (the size of the note's text), as in app.css ----------
const HEADING = /^(#{1,6})(?:[ \t]|$)/;
const RULE = /^(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const SIZES = [0, 1.7, 1.4, 1.2, 1.05, 1, 1];
const BLANK = .8;

const textOf = (note, n) => note.lines[n].slice(note.info[n].start);
const levelOf = (note, n) => (note.info[n].block ? 0 : HEADING.exec(textOf(note, n))?.[1].length || 0);
const isBlank = (note, n) => !note.info[n].block && !textOf(note, n).trim();
const itemsAround = (note, n) => note.info[n].stack.filter((c) => !c.quote);

// Is a list spaced out: is there an empty line between its items?
const loose = (note, list) => list.items.some((item, i) => i > 0 && isBlank(note, item.line - 1));

/** How far line `n` stands below line `m`, with `between` empty lines in the note. */
function distance(note, m, n, between) {
  const a = note.info[m];
  const b = note.info[n];
  if (a.block && a.block === b.block) return 0;
  const [from, to] = [levelOf(note, m), levelOf(note, n)];
  const above = to ? 1.1 * SIZES[to] : 0;
  const shared = itemsAround(note, n).find((item) => itemsAround(note, m).some((other) => other.list === item.list));
  if (!between && !from && !to && !b.item && !a.block && !b.block && a.stack.length >= b.stack.length) return 0;
  // A quote has a little room of its own above and below.
  const quotes = (line) => line.stack.filter((c) => c.quote).length;
  const room = quotes(a) === quotes(b) ? 0 : .1;
  if (from) return Math.max(.45 * SIZES[from], above) + room;
  if (shared && (b.item || b.block)) return Math.max(loose(note, shared.list) ? BLANK : .2, above);
  return Math.max(BLANK, above) + room;
}

// What stands above line `n`: the gap it keeps itself when there is no empty line to do it.
function gapAbove(note, n) {
  if (!n || isBlank(note, n - 1) || isBlank(note, n)) return 0;
  return distance(note, n - 1, n, 0);
}

// An empty line between two parts is as high as the distance between them.
function blankHeight(note, n) {
  if (!n || isBlank(note, n - 1)) return BLANK;
  let next = n + 1;
  while (next < note.lines.length && isBlank(note, next)) next += 1;
  if (next === note.lines.length) return 0;
  const gap = distance(note, n - 1, next, next - n);
  return Math.max(.5, RULE.test(textOf(note, next)) || RULE.test(textOf(note, n - 1)) ? gap - .3 : gap);
}

// An empty line the cursor is on because of an edit is as high as the text that goes there.
const freshLine = StateField.define({
  create: () => -1,
  update(at, tr) {
    if (!tr.docChanged && !tr.selection) return at;
    const line = tr.newDoc.lineAt(tr.newSelection.main.head);
    if (tr.docChanged) return line.from;
    return line.from === at ? at : -1;
  },
});

// ---------- lists and quotes ----------
/** How far the text of a line is in: 1.6em for every list, a bar and 1em for every quote. */
function insetOf(stack) {
  let width = 0;
  const bars = [];
  for (const container of stack) {
    if (container.quote) { bars.push(width); width += 1.2; } else width += 1.6;
  }
  return { width, bars };
}
const rem = (x) => `${Math.round(x * 1000) / 1000}rem`;
// The bars of the quotes around a line, as backgrounds at the right places.
const barsOf = (bars) => bars.map((x) => `linear-gradient(var(--line), var(--line)) ${rem(x)} 0 / 3px 100% no-repeat`).join(', ');

// ---------- decorations ----------
const hidden = Decoration.replace({});
const marks = new Map();
const mark = (name) => marks.get(name) || marks.set(name, Decoration.mark({ class: name })).get(name);

function lineDecoration(note, n, { fresh, active }) {
  const { block, stack, item } = note.info[n];
  const names = [];
  const style = [];
  const attributes = {};
  if (block?.kind === 'code') {
    if (n === block.open) names.push('code-head');
    else if (n === block.close) names.push('code-foot');
    else {
      names.push('code-line');
      attributes['data-n'] = String(n - block.open);
      attributes.spellcheck = 'false';
      const guides = guidesOf(note, block)[n - block.open - 1];
      if (guides) style.push(`--guides: ${guides}`);
      if (active) names.push('active');
    }
  } else {
    const { width, bars } = insetOf(stack);
    if (width) style.push(`--in: ${rem(width)}`);
    if (width) names.push('inset');
    if (bars.length) { style.push(`background: ${barsOf(bars)}`); names.push('quoted'); }
    if (isBlank(note, n) && !fresh) {
      const height = blankHeight(note, n);
      if (height) { names.push('blank'); style.push(`--h: ${rem(height)}`); }
    } else {
      const level = levelOf(note, n);
      const text = textOf(note, n);
      const gap = gapAbove(note, n);
      if (level) names.push(`h${level}`);
      if (gap) style.push(`--gap: ${rem(gap)}`);
      if (item?.task && /^\[[xX]\]/.test(note.lines[n].slice(item.from + item.marker.length).trimStart())) names.push('done');
      if (!block && RULE.test(text)) names.push('rule');
      if (!block && /^\|.*\|\s*$/.test(text)) names.push(/^[|:\s-]+$/.test(text) ? 'table-rule' : 'table-row');
      if (block?.kind === 'math') names.push('math-line');
    }
  }
  if (!names.length && !style.length) return null;
  if (names.length) attributes.class = names.join(' ');
  if (style.length) attributes.style = style.join('; ');
  return Decoration.line({ attributes });
}

// How many indentation guides every line of a block has. Empty lines go along with their
// neighbours, so the guides run through.
const guideCache = new WeakMap();
function guidesOf(note, block) {
  if (!guideCache.has(block)) {
    const code = codeLines(note, block);
    const unit = widthOf(unitOf(block.lang, code));
    const depth = code.map((text) => (text.trim() ? Math.ceil(widthOf(blanks(text)) / unit) : null));
    const after = [];
    for (let n = depth.length - 1, next = 0; n >= 0; n--) { if (depth[n] !== null) next = depth[n]; after[n] = next; }
    let before = 0;
    guideCache.set(block, depth.map((d, n) => {
      if (d !== null) { before = d; return d; }
      return Math.min(Math.max(before, after[n]), before ? before + 1 : after[n]);
    }));
  }
  return guideCache.get(block);
}
const unitCache = new WeakMap();
const unitWidth = (note, block) => {
  if (!unitCache.has(block)) unitCache.set(block, widthOf(unitOf(block.lang, codeLines(note, block))));
  return unitCache.get(block);
};

class ExtraCursor extends WidgetType {
  eq() { return true; }
  toDOM() { const el = document.createElement('span'); el.className = 'extra-cursor'; return el; }
  ignoreEvent() { return true; }
}
const extraCursor = Decoration.widget({ widget: new ExtraCursor(), side: 1 });

function decorate(view) {
  const { state } = view;
  const note = noteOf(state);
  const { main, ranges } = state.selection;
  const fresh = state.field(freshLine);
  const found = [];
  for (const visible of view.visibleRanges) {
    for (let line = state.doc.lineAt(visible.from); ; line = state.doc.line(line.number + 1)) {
      const n = line.number - 1;
      const { start, item, block } = note.info[n];
      const active = main.head >= line.from && main.head <= line.to;
      const deco = lineDecoration(note, n, { active, fresh: fresh === line.from && active });
      if (deco) found.push(deco.range(line.from));
      const lead = block ? start : (item ? item.body : start);
      if (lead && isCode(note, n)) found.push(hidden.range(line.from, line.from + lead));
      else if (lead && block?.kind === 'code') found.push(hidden.range(line.from, line.from + lead));
      else if (lead && note.info[n].stack.length) found.push(mark(item?.task ? 'lead task' : 'lead').range(line.from, line.from + lead));
      if (line.to >= visible.to) break;
    }
  }
  for (const range of ranges) {
    if (range === main) continue;
    if (!range.empty) found.push(mark('extra-selection').range(range.from, range.to));
    found.push(extraCursor.range(range.head));
  }
  return Decoration.set(found, true);
}

const lines = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = decorate(view); }
  update(update) {
    if (update.docChanged || update.viewportChanged || update.selectionSet) this.decorations = decorate(update.view);
  }
}, {
  decorations: (plugin) => plugin.decorations,
  // The cursor steps over what is hidden as if it were not there.
  provide: (plugin) => EditorView.atomicRanges.of((view) => hiddenRanges(view.plugin(plugin)?.decorations)),
});

function hiddenRanges(decorations) {
  return decorations ? decorations.update({ filter: (from, to, value) => value === hidden }) : Decoration.none;
}

// ---------- the frame around a block of code ----------
const frames = EditorView.blockWrappers.compute([noteField], (state) => {
  const note = noteOf(state);
  const found = [];
  for (const block of note.blocks) {
    if (block.kind !== 'code') continue;
    // From the start of one line to the end of another: CodeMirror takes in a line that
    // begins where a wrapper ends.
    const span = (a, b) => [state.doc.line(a + 1).from, state.doc.line(b + 1).to];
    const [first, end] = codeRange(block);
    const digits = Math.max(2, String(end - first).length);
    const { stack, item } = note.info[block.open];
    const { width, bars } = insetOf(stack);
    const gap = gapAbove(note, block.open);
    const style = [`--digits: ${digits}`, `--unit: ${unitWidth(note, block)}`];
    if (width) style.push(`--in: ${rem(width)}`);
    if (gap) style.push(`--gap: ${rem(gap)}`);
    if (bars.length) style.push(`background: ${barsOf(bars)}`);
    // A block can begin right behind a list marker: that stands in front of the frame.
    const marker = item && note.lines[block.open].slice(item.from, item.body).trim();
    found.push(wrapper('code-room', style.join('; '), 90, marker && { 'data-marker': marker }).range(...span(block.open, block.end)));
    found.push(wrapper('code-frame', '', 80).range(...span(block.open, block.end)));
    if (end > first) {
      found.push(wrapper('code-scroll', '', 70).range(...span(first, end - 1)));
      found.push(wrapper('code-sheet', '', 60).range(...span(first, end - 1)));
    }
  }
  return BlockWrapper.set(found, true);
});
const wrapper = (name, style, rank, more) => BlockWrapper.create({ tagName: 'div', rank, attributes: { class: name, ...(style && { style }), ...more } });

// Keep the cursor in sight in code that scrolls sideways: CodeMirror only looks after what
// scrolls outside of it.
const followSideways = EditorView.updateListener.of(({ view, docChanged, selectionSet }) => {
  if (!docChanged && !selectionSet) return;
  view.requestMeasure({
    key: followSideways,
    read() {
      const { head } = view.state.selection.main;
      const { line } = placeOf(view.state, head);
      if (!isCode(noteOf(view.state), line)) return null;
      const { node } = view.domAtPos(head);
      const el = (node.nodeType === 1 ? node : node.parentElement)?.closest('.code-scroll');
      if (!el) return null;
      const caret = view.coordsAtPos(head);
      const box = el.getBoundingClientRect();
      if (!caret) return null;
      const scale = box.width / el.offsetWidth || 1;
      const gutter = parseFloat(getComputedStyle(el.querySelector('.code-line')).paddingLeft) * scale;
      const margin = 24 * scale;
      if (caret.left < box.left + gutter) return { el, by: (caret.left - box.left - gutter - margin) / scale };
      if (caret.left > box.right - margin) return { el, by: (caret.left - box.right + margin * 2) / scale };
      return null;
    },
    write(move) { if (move) move.el.scrollLeft += move.by; },
  });
});

// ---------- prose ----------
const proseColors = tagHighlighter([
  { tag: t.strong, class: 'md-strong' },
  { tag: t.emphasis, class: 'md-em' },
  { tag: t.strikethrough, class: 'md-strike' },
  { tag: t.monospace, class: 'md-code' },
  { tag: t.link, class: 'md-link' },
  { tag: t.url, class: 'md-url' },
  { tag: [t.processingInstruction, t.contentSeparator], class: 'md-mark' },
  { tag: t.labelName, class: 'md-word' },
  { tag: t.special(t.content), class: 'md-highlight' },
  { tag: t.special(t.link), class: 'md-wiki' },
  { tag: t.special(t.monospace), class: 'md-math' },
]);

export const look = [
  freshLine, lines, frames, followSideways, syntaxHighlighting(proseColors), codeColors.map((colors) => syntaxHighlighting(colors)),
];

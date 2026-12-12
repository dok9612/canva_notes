// Somebody clicks in a rendered note: where in its Markdown is that? md.js leaves the number
// of the line on every block and line break (data-line); within the line the rendered text
// and the Markdown are walked along together, skipping what only Markdown sees.
import { scan } from './blocks.js';
import { startOf } from './note.js';

const ATOM = '￼'; // stands for an image or a formula, which have no text of their own
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

// What is in a line of Markdown besides its text, the strongest first: code, escapes,
// formulas, images, [[links]], links, tags, entities. All of it becomes blanks or an ATOM.
// In a formula a backslash can only be read together with what follows it. If it could also
// be read by itself, a formula that goes on in the next line would be tried in every mix of
// the two, and with thirty commands in it that takes for ever.
const PIECES = new RegExp([
  '(?<ticks>`+)(?<code>(?:(?!\\k<ticks>(?!`)).)+?)\\k<ticks>(?!`)',
  '\\\\(?<escaped>[!-/:-@[-`{-~])',
  '(?<math>\\$\\$(?:\\\\.|[^$\\\\])+\\$\\$|\\$(?!\\s)(?:\\\\.|[^$\\\\])+?\\$(?!\\d))',
  '(?<image>!\\[(?:[^\\]\\\\]|\\\\.)*\\]\\([^)]*\\)|!\\[\\[[^\\]]*\\]\\])',
  '\\[\\[(?:[^\\]|]*\\|)?(?<page>[^\\]|]*)\\]\\]',
  '\\]\\((?:[^()]|\\([^()]*\\))*\\)|\\]\\[[^\\]]*\\]',
  '<(?<url>(?:https?|mailto):[^>\\s]+)>',
  '</?[a-zA-Z][^>]*>',
  '&(?<entity>\\w+|#\\d+|#x[\\da-fA-F]+);',
].join('|'), 'g');

/** A line of Markdown with everything that is not its text blanked out, character by character. */
export function bare(line) {
  if (line.length > 10000) return line; // in a longer one, looking for some of the pieces can take minutes
  return line.replace(PIECES, (all, ...rest) => {
    const { ticks, code, escaped, math, image, page, url, entity } = rest.at(-1);
    const blank = (n) => '\0'.repeat(n);
    if (code) return blank(ticks.length) + code + blank(ticks.length);
    if (escaped) return blank(1) + escaped;
    if (math || image) return ATOM + blank(all.length - 1);
    if (page !== undefined) return blank(all.length - page.length - 2) + page + blank(2);
    if (url) return blank(1) + url + blank(1);
    if (entity) {
      const code10 = /^#x/i.test(entity) ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      const char = ENTITIES[entity] || (entity[0] === '#' && String.fromCodePoint(code10 <= 0x10ffff ? code10 || 32 : 0xfffd)) || '&';
      return (char + blank(all.length)).slice(0, all.length);
    }
    return blank(all.length);
  });
}

/**
 * The place in a line of Markdown, between `from` and `to`, that belongs to character `at` of
 * the text it renders to. Null when the two have little to do with one another.
 */
export function align(line, from, to, text, at) {
  if (at >= text.trimEnd().length) return to;
  const source = bare(line);
  let next = from;  // where to look on in the Markdown
  let place = null;
  let found = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i] === ' ' || text[i] === '\n' ? ' ' : text[i];
    const here = source.indexOf(char, next);
    const ok = here >= 0 && here < to;
    if (i === at && place === null) place = at && !(ok && here === next) ? next : (ok ? here : next);
    if (ok) { next = here + 1; found += 1; }
  }
  return found * 2 >= text.trim().length ? place : null;
}

// ---------- the rendered note ----------
function caretAt(x, y) {
  const at = document.caretPositionFromPoint?.(x, y);
  if (at) return { node: at.offsetNode, offset: at.offset };
  const range = document.caretRangeFromPoint?.(x, y);
  return range && { node: range.startContainer, offset: range.startOffset };
}

/**
 * Where in `source` the cursor belongs after a click on `view`, the note as md.js rendered it.
 * The end of the note when there is no telling.
 */
export function sourceOffset(view, { clientX: x, clientY: y, target }, source) {
  const note = scan(source.split('\n'));
  const at = findPlace(view, note, x, y, target);
  if (!at) return source.length;
  const line = Math.min(Math.max(0, at.line), note.lines.length - 1);
  const ch = Math.min(Math.max(0, at.ch ?? Infinity), note.lines[line].length);
  return startOf(note.lines, line) + ch;
}

// HTML in a note may say anything here, and code inside of HTML has no number.
const lineOf = (el) => { const n = Number(el.dataset.line); return Number.isInteger(n) && n >= 0 ? n : 0; };

function findPlace(view, note, x, y, target) {
  const code = target.closest('.codeblock');
  if (code && view.contains(code) && Number(code.dataset.code) >= 0) return inCode(note, code, x, y, target);
  const math = target.closest('.math-block[data-line]');
  if (math) return { line: lineOf(math) + (/^\s*(?:>\s*)*(\$\$|\\\[)\s*$/.test(note.lines[lineOf(math)]) ? 1 : 0) };

  const caret = caretAt(x, y);
  const marks = [...view.querySelectorAll('[data-line]')];
  if (!marks.length) return null;
  if (!caret || !view.contains(caret.node)) return besides(marks, y);
  const before = (node) => {
    const range = document.createRange();
    range.setStart(caret.node, caret.offset);
    return range.comparePoint(node.parentNode, [...node.parentNode.childNodes].indexOf(node)) <= 0;
  };
  // The last thing with a line number in front of the cursor, and the text up to the next one.
  const mark = marks.findLast(before) || marks[0];
  const { text, at } = textAfter(mark, caret, before);
  const line = lineOf(mark);
  if (line >= note.lines.length) return null;
  const cell = (caret.node.nodeType === 1 ? caret.node : caret.node.parentElement).closest('td, th');
  const [from, to] = cell ? cellAt(note.lines[line], cell.cellIndex) : [textStart(note, line), note.lines[line].trimEnd().length];
  const ch = align(note.lines[line], from, to, text, at);
  return ch === null ? search(note, line, caret) : { line, ch };
}

function textStart(note, n) {
  const { item, start } = note.info[n];
  const from = item ? item.body : start;
  return from + (/^#{1,6}[ \t]+/.exec(note.lines[n].slice(from))?.[0].length || 0);
}

// Where the cell of a table begins and ends in its row.
function cellAt(line, index) {
  const bars = [];
  for (const { 0: char, index: at } of line.matchAll(/\\.|\|/g)) if (char === '|') bars.push(at);
  if (line.trimStart()[0] !== '|') bars.unshift(line.length - line.trimStart().length - 1);
  const from = (bars[index] ?? 0) + 1;
  const to = bars[index + 1] ?? line.length;
  const text = line.slice(from, to);
  return text.trim() ? [from + text.length - text.trimStart().length, from + text.trimEnd().length] : [Math.min(from + 1, to), Math.min(from + 1, to)];
}

// The text between a mark and the next one, with how much of it is in front of the cursor.
function textAfter(mark, caret, before) {
  const cell = mark.tagName === 'TR' && (caret.node.nodeType === 1 ? caret.node : caret.node.parentElement).closest('td, th');
  const root = cell || (mark.tagName === 'BR' ? mark.parentElement.closest('[data-line]') || mark.parentElement : mark);
  let text = '';
  let at = 0;
  let started = mark.tagName !== 'BR';
  (function walk(node) {
    for (const child of node.childNodes) {
      if (child === mark) { started = true; continue; }
      if (child.nodeType === 3) {
        if (!started) continue;
        if (child === caret.node) at = text.length + caret.offset;
        else if (before(child)) at = text.length + child.data.length;
        text += child.data;
      } else if (child.nodeType === 1) {
        if (child.dataset.line !== undefined) { if (started) return true; if (walk(child)) return true; continue; }
        if (child.matches('img, .math-inline')) {
          if (!started) continue;
          if (before(child)) at = text.length + 1;
          text += ATOM;
        } else if (walk(child)) return true;
      }
    }
    return false;
  })(root);
  // markdown-it ends a line of text with a line break of its own.
  const lead = text.length - text.replace(/^\n/, '').length;
  return { text: text.slice(lead).replace(/\n$/, ''), at: Math.max(0, at - lead) };
}

// HTML in a note has no line numbers inside: look for the words themselves.
function search(note, from, { node, offset }) {
  if (node.nodeType !== 3) return { line: from };
  const a = node.data.lastIndexOf('\n', offset - 1) + 1;
  const piece = node.data.slice(a).split('\n', 1)[0];
  const words = piece.trim();
  for (let n = from; words && n < note.lines.length; n++) {
    const ch = note.lines[n].indexOf(words);
    if (ch >= 0) return { line: n, ch: ch + Math.max(0, offset - a - (piece.length - piece.trimStart().length)) };
  }
  return { line: from };
}

// Next to the text: the line at that height.
function besides(marks, y) {
  const above = marks.filter((el) => el.getBoundingClientRect().top <= y);
  return { line: lineOf(above.at(-1) || marks[0]) };
}

// Code is in the note as it is shown, except for what a list or quote has in front of it.
function inCode(note, block, x, y, target) {
  const line = Number(block.dataset.line);
  const code = block.querySelector('pre code');
  if (target.closest('.codeblock-head')) return { line };
  const rows = code.textContent.replace(/\n$/, '').split('\n');
  const caret = caretAt(x, y);
  let row;
  let col;
  if (caret && code.contains(caret.node)) {
    const range = document.createRange();
    range.setStart(code, 0);
    range.setEnd(caret.node, caret.offset);
    const before = range.toString().split('\n');
    row = before.length - 1;
    col = before.at(-1).length;
  } else {
    const box = code.getBoundingClientRect();
    row = Math.floor((y - box.top) / (box.height / rows.length));
    col = target.closest('.code-numbers') ? 0 : Infinity;
  }
  row = Math.min(Math.max(0, row), rows.length - 1);
  const n = Number(block.dataset.code) + row;
  return { line: n, ch: (note.lines[n]?.length ?? 0) - rows[row].length + Math.min(col, rows[row].length) };
}

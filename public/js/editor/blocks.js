// Reads a note line by line and says what every line is part of: a code block, a formula,
// a list, a quote. It follows the rules of Markdown closely enough to agree with the
// rendered note, knows nothing about the editor, and is quick enough to run on every key.
import { PLAIN, findLanguage } from './languages.js';

const MARKER = /^([-*+]|\d{1,9}[.)])(?=[ \t]|$)/;
const RULE = /^(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const FENCE = /^(`{3,})([^`]*)$|^(~{3,})(.*)$/;
const TASK = /^\[[ xX]\](?=[ \t]|$)[ \t]*/;

const blankAt = (text, pos) => text[pos] === ' ' || text[pos] === '\t';
/** The column after the blank at `col`: a tab reaches to the next multiple of four. */
const nextCol = (char, col) => (char === '\t' ? col + 4 - (col % 4) : col + 1);

/** Walk over blanks, starting at character `pos`, which stands in column `col`. */
export function skipBlanks(text, pos = 0, col = 0) {
  while (blankAt(text, pos)) { col = nextCol(text[pos], col); pos += 1; }
  return { pos, col };
}

// The character where column `base` begins, walking over blanks only.
function reachCol(text, pos, col, base) {
  while (col < base && blankAt(text, pos)) {
    const next = nextCol(text[pos], col);
    if (next > base) break;
    col = next;
    pos += 1;
  }
  return pos;
}

// Which of the open lists and quotes this line is still inside, and where the rest begins.
// `base` is the column their content starts in.
function enter(text, stack) {
  let pos = 0;
  let col = 0;
  let base = 0;
  let depth = 0;
  for (; depth < stack.length; depth++) {
    const at = skipBlanks(text, pos, col);
    const blank = at.pos === text.length;
    if (stack[depth].quote) {
      if (blank || text[at.pos] !== '>' || at.col - base > 3) break;
      pos = at.pos + 1;
      col = at.col + 1;
      if (blankAt(text, pos)) { col = nextCol(text[pos], col); pos += 1; }
      base = col;
    } else {
      // An empty line does not end a list item, whatever its indentation.
      if (!blank && at.col < base + stack[depth].width) break;
      base += stack[depth].width;
    }
  }
  return { depth, pos, col, base };
}

// A formula only counts as one when it is closed, as in md.js.
function formulaEnd(lines, from, stack, close) {
  for (let n = from + 1; n < lines.length; n++) {
    if (enter(lines[n], stack).depth < stack.length) return -1;
    if (lines[n].trimEnd().endsWith(close)) return n;
  }
  return -1;
}

/**
 * @typedef {object} Block a code block or a formula
 * @property {'code'|'math'} kind
 * @property {number} open   its first line
 * @property {number} close  the line of the closing fence, or -1 when there is none
 * @property {number} end    its last line
 * @property {string} prefix what every further line of it starts with ("  " in a list, "> " in a quote)
 * @property {string} fence  the opening ``` (or ~~~, $$)
 * @property {number} wordFrom, wordTo  where the language word is in the first line
 * @property {string} word   that word, as written
 * @property {object} lang   the entry in languages.js (PLAIN when there is none)
 *
 * @typedef {object} Item a list item
 * @property {number} line, from  the line of its marker, and the marker's first character
 * @property {number} col, content  the columns of its marker and of its text
 * @property {number} body   where its text begins, after the marker and the checkbox
 * @property {string} marker
 * @property {string} gap    the blanks between marker and text; `gapped` says whether there are any yet
 * @property {number|null} number
 * @property {boolean} task
 * @property {Item|object|null} parent  the item or quote around it
 * @property {Item|null} above  the item before it at the same level
 * @property {{ items: Item[], ordered: boolean }} list
 *
 * @typedef {object} Line
 * @property {object[]} stack  the list items and quotes around it, outermost first
 * @property {Block|null} block
 * @property {Item|null} item  the item whose marker is on this line (the innermost one)
 * @property {number} start  where its own text begins, after all markers and indentation
 * @property {number} indent how many columns it is indented beyond what the lists need
 */

/** @returns {{ lines: string[], info: Line[], blocks: Block[] }} */
export function scan(lines) {
  const info = new Array(lines.length);
  const blocks = [];
  let stack = [];
  let open = null;       // the code block or formula being read
  let paragraph = false; // the line above is plain text, which the next one may carry on

  for (let n = 0; n < lines.length; n++) {
    const text = lines[n];
    const at = enter(text, stack);

    if (open && at.depth === stack.length) {
      const rest = reachCol(text, at.pos, at.col, at.base);
      const start = reachCol(text, at.pos, at.col, at.base + open.indent);
      info[n] = { stack, block: open, item: null, start, indent: 0 };
      open.end = n;
      if (open.kind === 'math' ? n === open.close : closes(text.slice(rest), open)) {
        open.close = n;
        open = null;
      }
      continue;
    }
    open = null; // the list or quote around it ended, and the block with it

    if (!text.trim()) {
      if (at.depth < stack.length) stack = stack.slice(0, at.depth);
      info[n] = { stack, block: null, item: null, start: text.length, indent: 0 };
      paragraph = false;
      continue;
    }

    // Text right below a paragraph carries it on, even without the indentation.
    if (at.depth < stack.length && paragraph && plainText(text)) {
      const { pos } = skipBlanks(text);
      info[n] = { stack, block: null, item: null, start: pos, indent: 0 };
      continue;
    }

    // The list item this line ends is the one above a new item at the same level.
    const ended = stack[at.depth];
    let above = ended && !ended.quote ? ended : null;
    if (at.depth < stack.length) stack = stack.slice(0, at.depth);
    let { pos, col, base } = at;
    let item = null;
    let p = skipBlanks(text, pos, col);
    while (p.col - base <= 3) {
      if (text[p.pos] === '>') {
        pos = p.pos + 1;
        col = p.col + 1;
        if (blankAt(text, pos)) { col = nextCol(text[pos], col); pos += 1; }
        base = col;
        stack = [...stack, { quote: true, line: n }];
        above = null;
      } else {
        const marker = MARKER.exec(text.slice(p.pos))?.[1];
        if (!marker || RULE.test(text.slice(p.pos))) break;
        const after = { pos: p.pos + marker.length, col: p.col + marker.length };
        const next = skipBlanks(text, after.pos, after.col);
        // Five blanks or more are one blank and an indented line.
        const gap = next.pos === text.length || next.col - after.col > 4 ? 1 : next.col - after.col;
        const width = after.col - base + gap;
        item = {
          line: n, from: p.pos, col: p.col, content: base + width, width, marker,
          gap: ' '.repeat(gap), gapped: next.pos > after.pos,
          number: /\d/.test(marker) ? parseInt(marker, 10) : null,
          body: next.pos, task: false, parent: stack.at(-1) || null, above, list: null,
        };
        const kind = marker.at(-1);
        item.list = above && above.marker.at(-1) === kind ? above.list : { items: [], ordered: item.number !== null };
        item.list.items.push(item);
        stack = [...stack, item];
        above = null;
        base += width;
        pos = next.pos === text.length ? text.length : after.pos;
        col = after.col;
        if (pos === text.length) { p = next; break; }
      }
      p = skipBlanks(text, pos, col);
    }
    const task = item && p.pos === item.body && TASK.exec(text.slice(item.body));
    if (task) { item.task = true; item.body += task[0].length; }

    const indent = p.col - base;
    info[n] = { stack, block: null, item, start: p.pos, indent };
    const rest = text.slice(p.pos);
    if (indent <= 3) open = opens(lines, n, rest, stack, p.pos, indent);
    if (open) {
      blocks.push(open);
      info[n].block = open;
      if (open.close === n) open = null;
    }
    paragraph = !info[n].block && rest !== '' && plainText(rest);
  }
  return { lines, info, blocks };
}

// Does this line say something of its own (a heading, an item, a fence), or is it just text?
function plainText(text) {
  const t = text.trimStart();
  return !/^(#{1,6}(\s|$)|>|`{3}|~{3}|\$\$)/.test(t) && !MARKER.test(t) && !RULE.test(t);
}

function closes(rest, block) {
  const m = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(rest);
  return Boolean(m) && m[1][0] === block.fence[0] && m[1].length >= block.fence.length;
}

function opens(lines, n, rest, stack, start, indent) {
  const block = {
    kind: 'code', open: n, close: -1, end: n, indent,
    // List markers become blanks; the ">" of a quote has to be repeated.
    prefix: lines[n].slice(0, start).replace(/[^\s>]/g, ' '),
    fence: '', word: '', wordFrom: start, wordTo: start, lang: PLAIN,
  };
  const fence = FENCE.exec(rest);
  if (fence) {
    block.fence = fence[1] || fence[3];
    const word = /^([ \t]*)([^\s{]*)/.exec(fence[1] ? fence[2] : fence[4]);
    block.wordFrom = start + block.fence.length + word[1].length;
    block.word = word[2];
    block.wordTo = block.wordFrom + block.word.length;
    block.lang = findLanguage(block.word) || PLAIN;
    return block;
  }
  const math = /^(\$\$|\\\[)(.*)$/.exec(rest);
  if (!math) return null;
  const close = math[1] === '$$' ? '$$' : '\\]';
  const inner = math[2].trim();
  Object.assign(block, { kind: 'math', fence: math[1] });
  if (inner.endsWith(close)) block.close = n;
  else if (!inner.includes(close)) block.close = formulaEnd(lines, n, stack, close);
  return block.close < 0 ? null : block;
}

/** The code block line `n` belongs to, its fences included; null outside code. */
export function codeAt(note, n) {
  const block = note.info[n]?.block;
  return block?.kind === 'code' ? block : null;
}

/** Is line `n` a line of code: inside a code block, between the fences? */
export function isCode(note, n) {
  const block = codeAt(note, n);
  return Boolean(block) && n !== block.open && n !== block.close;
}

/** The lines of code of a block as [first, after the last]. */
export const codeRange = (block) => [block.open + 1, block.close < 0 ? block.end + 1 : block.close];

/** The code of a block, without what the list or quote around it puts before each line. */
export function codeLines(note, block) {
  const [from, to] = codeRange(block);
  return note.lines.slice(from, to).map((text, i) => text.slice(note.info[from + i].start));
}

// Code blocks that make themselves: the third backtick opens, wraps, closes or leaves a block,
// and a language name typed as its first line becomes its language. Also $$ for formulas.
import {
  Annotation, EditorSelection, EditorView, Prec, StateField, keymap, undo,
} from '../../vendor/codemirror.mjs';
import { codeLines, codeRange } from './blocks.js';
import { findLanguage } from './languages.js';
import { composing, cursorOf, followUp, lineEdit, noteOf, placeOf, startOf } from './note.js';
import { announce } from '../core.js';
import { settings } from '../settings.js';

const opened = Annotation.define();

// The block the editor made last: where it starts, and whether nothing happened since.
const madeBlock = StateField.define({
  create: () => null,
  update(made, tr) {
    const at = tr.annotation(opened);
    if (at !== undefined) return { at, fresh: true };
    if (!made || (!tr.docChanged && tr.newSelection.eq(tr.startState.selection))) return made;
    return { at: tr.changes.mapPos(made.at), fresh: false };
  },
});

// ---------- the language of the next block ----------
// Each box remembers what was chosen in it last, for as long as the app is open.
const chosen = new Map();
const rememberLanguage = (boxId, word) => chosen.set(boxId, word);
const nextLanguage = (boxId) => chosen.get(boxId) ?? settings.codeLang;
const announceBlock = (word) => announce(`${findLanguage(word)?.label || word} code block`.trim());

// A name typed by hand on the first line of a block counts as chosen, too.
const noteLanguage = (boxId) => EditorView.updateListener.of(({ docChanged, state, transactions }) => {
  if (!docChanged || !transactions.some((tr) => tr.isUserEvent('input.type') || tr.isUserEvent('delete'))) return;
  const at = cursorOf(state);
  const block = at && noteOf(state).info[at.line].block;
  if (block?.kind !== 'code' || at.line !== block.open || at.ch < block.wordFrom || at.ch > block.wordTo) return;
  const word = at.text.slice(block.wordFrom, block.wordTo);
  if (findLanguage(word)) rememberLanguage(boxId, word);
});

/** Make `word` the language of the block that begins on line `n`. */
export function setLanguage(view, boxId, n, word) {
  const { state } = view;
  const { block } = noteOf(state).info[n];
  const line = state.doc.line(n + 1);
  const changes = state.changes({ from: line.from + block.wordFrom, to: line.from + block.wordTo, insert: word });
  const { head } = state.selection.main;
  const spec = { changes, userEvent: 'input.complete', scrollIntoView: true };
  // From the first line the cursor goes on to the code; in the code it stays where it was.
  if (head >= line.from && head <= line.to && block.close !== n + 1 && n + 1 < state.doc.lines) {
    spec.selection = { anchor: changes.mapPos(codeStart(state, n + 1)) };
  }
  rememberLanguage(boxId, word);
  view.dispatch(spec);
}

// Where the code of line `n` begins, behind what a list or quote puts in front of it.
const codeStart = (state, n) => state.doc.line(n + 1).from + noteOf(state).info[n].start;

// ---------- the third backtick ----------
const splice = (lines, from, count, ...fresh) => [...lines.slice(0, from), ...fresh, ...lines.slice(from + count)];
const blanked = (lead) => lead.replace(/[^\s>]/g, ' ');

function onBacktick(view, boxId, from, to, insert) {
  const { state } = view;
  const { ranges, main } = state.selection;
  if (ranges.length > 1 || main.from !== from || main.to !== to) return false;
  if (from !== to) return wrapInBackticks(view, boxId);

  const note = noteOf(state);
  const { line, ch, text } = placeOf(state, from);
  const { block, start } = note.info[line];
  if (!text.slice(0, ch).endsWith('``') || text[ch] === '`') return false;
  const lead = text.slice(0, ch - 2);

  if (!block) {
    // Only as the first thing on the line, after a list marker or a quote mark at most.
    if (ch - 2 !== start) return false;
    followUp(view, insert(), (now) => openBlock(now, boxId, line));
    announceBlock(nextLanguage(boxId));
    return true;
  }
  if (block.kind !== 'code' || block.fence !== '```' || line === block.open || lead.slice(start).trim()) return false;
  followUp(view, insert(), (now) => {
    if (block.close < 0) {
      // Four blanks before it and Markdown would not see the fence that closes the block.
      const { lines } = noteOf(now);
      return ch - 2 - start > 3 && lineEdit(now, { lines: splice(lines, line, 1, block.prefix + lines[line].slice(ch - 2)) });
    }
    const rest = [text.slice(ch), ...note.lines.slice(line + 1, block.close).map((l, i) => l.slice(note.info[line + 1 + i].start))];
    return rest.every((l) => !l.trim()) && stepPast(now, note, block, line);
  });
  return true;
}

// Line `n` holds nothing but the three backticks, then maybe text: make it a block.
function openBlock(state, boxId, n) {
  const { lines, info } = noteOf(state);
  const { start, indent } = info[n];
  const text = lines[n];
  // Deeper than three blanks it would be plain indented text to Markdown.
  const lead = text.slice(0, Math.max(0, start - (indent > 3 ? indent : 0)));
  const prefix = blanked(lead);
  const after = text.slice(start + 3).trimStart();
  const next = splice(lines, n, 1, `${lead}\`\`\`${nextLanguage(boxId)}`, prefix, `${prefix}\`\`\``, ...(after ? [prefix + after] : []));
  return lineEdit(state, { lines: next, line: n + 1, ch: prefix.length }, { annotations: opened.of(startOf(next, n)) });
}

// On the last, empty line of a block: drop that line and go on below the block.
function stepPast(state, before, block, n) {
  const { lines } = noteOf(state);
  const { prefix } = block;
  const [first] = codeRange(block);
  const keep = n === first ? [prefix] : [];
  const close = n + keep.length;
  const below = before.lines[block.close + 1];
  const free = below !== undefined && !below.trim() && !prefix;
  const next = splice(lines, n, block.close - n, ...keep);
  if (!free) next.splice(close + 1, 0, prefix);
  return lineEdit(state, { lines: next, line: close + 1, ch: free ? below.length : prefix.length });
}

// Text is selected: one backtick wraps it in one, the third makes it a block.
function wrapInBackticks(view, boxId) {
  const { state } = view;
  const { from, to, anchor, head } = state.selection.main;
  const note = noteOf(state);
  const a = placeOf(state, from);
  const b = placeOf(state, to);
  if (note.info[a.line].block || note.info[b.line].block) return false;
  const around = (size) => state.sliceDoc(from - size, from) === '`'.repeat(size) && state.sliceDoc(to, to + size) === '`'.repeat(size);
  const third = from >= 2 && around(2) && !(from >= 3 && around(3));
  const wrapped = {
    changes: [{ from, insert: '`' }, { from: to, insert: '`' }],
    selection: EditorSelection.range(anchor + 1, head + 1),
    userEvent: 'input.type',
  };
  if (!third) { view.dispatch(wrapped); return true; }
  followUp(view, wrapped, (now) => wrapBlock(now, boxId));
  announceBlock(nextLanguage(boxId));
  return true;
}

function wrapBlock(state, boxId) {
  const { from, to } = state.selection.main;
  const { lines, info } = noteOf(state);
  const a = placeOf(state, from);
  const b = placeOf(state, to);
  const before = a.text.slice(0, a.ch - 3);
  const after = b.text.slice(b.ch + 3).trim();
  const lead = a.text.slice(0, Math.min(info[a.line].start, before.length));
  const prefix = blanked(lead);
  const alone = before === lead;
  const code = state.sliceDoc(from, to).split('\n');
  if (code.length > 1 && !code.at(-1).trim()) code.pop();
  const inside = code.map((text, i) => (i && text.startsWith(prefix) ? text : (text ? prefix : prefix.trimEnd()) + text));
  const fence = `\`\`\`${nextLanguage(boxId)}`;
  const top = alone ? [lead + fence] : [before.trimEnd(), prefix + fence];
  const next = splice(lines, a.line, b.line - a.line + 1, ...top, ...inside, `${prefix}\`\`\``, ...(after ? [prefix + after] : []));
  const first = a.line + top.length;
  const spec = lineEdit(state, { lines: next }, { annotations: opened.of(startOf(next, first - 1)) });
  const start = startOf(next, first) + prefix.length;
  spec.selection = EditorSelection.range(start, startOf(next, first + inside.length) - 1);
  return spec;
}

// ---------- a language typed into the block: ``` then js then Enter ----------
/** In a block that holds a single word, with the cursor behind it: { block, word }. */
export function onlyWord(state) {
  const at = cursorOf(state);
  const note = noteOf(state);
  const block = at && note.info[at.line].block;
  if (block?.kind !== 'code' || at.line === block.open || at.line === block.close || block.close < 0 || at.ch < at.text.length) return null;
  const word = codeLines(note, block).join('\n').trim();
  return word && word === at.text.slice(note.info[at.line].start).trim() ? { block, word } : null;
}

/** Can the only word of this block be meant as its language? */
export const namesLanguage = (state, { block, word }) => Boolean(findLanguage(word)) && !commandInShell(state, block, word);

// In a shell block, "python" alone may well be the command somebody wants to write down,
// unless the block was only just made.
function commandInShell(state, block, word) {
  if (block.lang.style !== 'shell' || findLanguage(word).style === 'shell') return false;
  const made = state.field(madeBlock);
  return !made || state.doc.lineAt(Math.min(made.at, state.doc.length)).number - 1 !== block.open;
}

// The word goes to the first line of the block, in which an empty line is left. `size` is how
// many lines the block has now, without the closing fence.
function turned(state, block, word, size) {
  const { lines } = noteOf(state);
  const first = lines[block.open];
  const opening = first.slice(0, block.wordFrom) + word + first.slice(block.wordTo);
  return lineEdit(state, { lines: splice(lines, block.open, size, opening, block.prefix), line: block.open + 1, ch: block.prefix.length });
}

/** Turn a block with a single word in it into an empty one in the language `word`. */
export function turnInto(view, boxId, word) {
  const { block } = onlyWord(view.state);
  view.dispatch({ ...turned(view.state, block, word, block.close - block.open), userEvent: 'input.complete' });
  rememberLanguage(boxId, word);
  announceBlock(word);
}

// ---------- Enter ----------
/** Enter where it has something to do with a fence. Returns false when it has not. */
export function enterAtFence(view, boxId) {
  const { state } = view;
  const at = cursorOf(state);
  if (!at) return false;
  const note = noteOf(state);
  const { block } = note.info[at.line];
  const newline = () => state.update(state.replaceSelection('\n'), { scrollIntoView: true, userEvent: 'input' });

  const only = onlyWord(state);
  if (only && namesLanguage(state, only)) {
    followUp(view, newline(), (now) => turned(now, block, only.word, block.close - block.open + 1));
    rememberLanguage(boxId, only.word);
    announceBlock(only.word);
    return true;
  }

  // At the end of an opening fence that has nothing below it yet: close the block.
  if (block?.kind === 'code' && at.line === block.open && block.close < 0 && at.ch === at.text.length
    && note.lines.slice(block.open + 1, block.end + 1).every((l) => !l.trim())) {
    closeWith(view, newline(), at.line, block.prefix, block.fence);
    return true;
  }

  // At the end of the first line of a block, with an empty line below: go there.
  if (block?.kind === 'code' && at.line === block.open && at.ch === at.text.length && at.line + 1 < note.lines.length
    && at.line + 1 !== block.close && !note.lines[at.line + 1].slice(note.info[at.line + 1].start).trim()) {
    view.dispatch({ selection: EditorSelection.cursor(codeStart(state, at.line + 1)), scrollIntoView: true, userEvent: 'select' });
    return true;
  }

  // $$ on its own line.
  const text = at.text.slice(note.info[at.line].start);
  if (text.trim() === '$$' && at.ch === at.text.length && opensFormula(note, at.line)) {
    closeWith(view, newline(), at.line, blanked(at.text.slice(0, note.info[at.line].start)), '$$');
    return true;
  }
  return false;
}

// An empty line for the cursor, and the closing line after it.
function closeWith(view, typed, line, prefix, close) {
  followUp(view, typed, (now) => lineEdit(now, {
    lines: splice(noteOf(now).lines, line + 1, 1, prefix, prefix + close), line: line + 1, ch: prefix.length,
  }));
}

// Is this $$ a new one? It is when those below it already pair up without it.
function opensFormula(note, n) {
  const { block } = note.info[n];
  if (block && (block.kind === 'code' || block.close === n)) return false;
  let below = 0;
  for (let i = n + 1; i < note.lines.length; i++) {
    if (note.info[i].block?.kind === 'code') continue;
    if (note.lines[i].slice(note.info[i].start).trim() === '$$') below += 1;
  }
  return below % 2 === 0;
}

// ---------- the extension ----------
export function fences(boxId) {
  return [
    madeBlock,
    noteLanguage(boxId),
    Prec.highest(EditorView.inputHandler.of((view, from, to, text, insert) => (
      text === '`' && !composing(view) && !view.state.readOnly && onBacktick(view, boxId, from, to, insert)
    ))),
    // Backspace right after a block appeared takes it back, like undo.
    Prec.highest(keymap.of([{ key: 'Backspace', run: (view) => Boolean(view.state.field(madeBlock)?.fresh) && undo(view) }])),
  ];
}

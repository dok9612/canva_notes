// What is suggested while typing: in code the words, names and methods that fit there, on the
// first line of a block the languages, after [[ the pages. In ordinary text nothing ever pops
// up. Enter and Tab take a suggestion; Enter only if there is something left to complete.
import {
  Prec, StateEffect, StateField, acceptCompletion, autocompletion, closeCompletion, completionStatus,
  cssCompletionSource, currentCompletions, hasNextSnippetField, htmlCompletionSource, indentUnit, keymap,
  moveCompletionSelection, nextSnippetField, pickedCompletion, prevSnippetField, selectedCompletion, snippet,
  snippetKeymap, startCompletion, syntaxTree, tooltips,
} from '../../vendor/codemirror.mjs';
import { codeLines, scan } from './blocks.js';
import { IN_FSTRING, codeOf } from './code.js';
import { namesLanguage, onlyWord, setLanguage, turnInto } from './fence.js';
import { blanks, unitOf } from './indent.js';
import { LANGUAGES } from './languages.js';
import { wordsOf } from './modes.js';
import { codeBlockAt, noteOf, placeOf } from './note.js';
import { isOther } from './others.js';
import { BUILTINS, EXCEPTIONS } from './python.js';
import { ATTRIBUTES, DUNDERS, KEYWORD_ARGS, MODULES, ONLY_INSIDE, SIGNATURES, USUAL, usualKind } from './python-names.js';
import { analyse, isImported, membersOf, moduleMembers, namesAt, typeBefore } from './python-types.js';
import { snippetsFor } from './snippets.js';
import { state as app } from '../core.js';
import { settings } from '../settings.js';

// ---------- a list of suggestions ----------
// A suggestion is { label, detail, type, boost, apply, find, guess }: `boost` puts it higher up,
// `find` holds more words it can be found by, `guess` says that it may well be beside the point.

/** Those that fit what was typed, best first; a word that is complete alone is no suggestion. */
function fitting(options, typed) {
  const small = typed.toLowerCase();
  const found = [];
  for (const option of options) {
    const label = option.label.toLowerCase();
    let score = null;
    if (option.label.startsWith(typed)) score = option.label === typed ? 300 : 200;
    else if (label.startsWith(small)) score = 100;
    else if (option.find && typed && option.find.split(' ').some((word) => word.startsWith(small))) score = 0;
    if (score !== null) found.push([score + (option.boost || 0), option]);
  }
  found.sort(([a, x], [b, y]) => b - a || x.label.length - y.label.length || (x.label < y.label ? -1 : 1));
  if (!found.some(([, option]) => option.label !== typed || option.apply)) return [];
  return found.slice(0, 60).map(([, option]) => option);
}

const WORD = /^[\p{L}\p{N}_$]*$/u;

// Where the word begins that the open list is about.
let listFrom = 0;

/**
 * The answer CodeMirror wants, or null. It is narrowed down here, at once, while the word
 * grows; when something else than a letter comes, `again` sees whether that begins a new list.
 */
function answer(context, start, options, { word = WORD, least = 0, again = () => null } = {}) {
  const at = (typed, from) => ({
    from, filter: false, options: typed.length >= least ? fitting(options, typed) : [],
    getMatch: (option) => (option.label.toLowerCase().startsWith(typed.toLowerCase()) ? [0, typed.length] : []),
    update(_, begin, end, next) {
      const text = next.state.sliceDoc(begin, next.pos);
      return word.test(text) ? at(text, begin) : again(next) || { from: next.pos, options: [], filter: false };
    },
  });
  const result = at(context.state.sliceDoc(start, context.pos), start);
  if (!result.options.length) return null;
  listFrom = start;
  return result;
}

// Keep the first of those with the same label.
function unique(options) {
  const seen = new Set();
  return options.filter(({ label }) => !seen.has(label) && seen.add(label));
}

// ---------- pages, after [[ ----------
function pagesFor(context) {
  const { state, pos } = context;
  const { text, ch } = placeOf(state, pos);
  const open = /(?:^|[^!\\[])\[\[([^\][|#]*)$/.exec(text.slice(0, ch));
  if (!open || codeBlockAt(state, pos) || (text.slice(0, ch).match(/`/g) || []).length % 2) return null;
  const apply = (view, option, from, to) => {
    const closed = view.state.sliceDoc(to, to + 2) === ']]';
    view.dispatch({
      changes: { from, to, insert: option.label + (closed ? '' : ']]') }, selection: { anchor: from + option.label.length + 2 },
      annotations: pickedCompletion.of(option), userEvent: 'input.complete', scrollIntoView: true,
    });
  };
  const options = app.pages.map((name) => ({ label: name, type: 'page', find: name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' '), apply }));
  return answer(context, pos - open[1].length, options, { word: /^[^\][|#\n]*$/ });
}

// ---------- languages ----------
// Those with a name that begins with `typed`: by that name if it is complete, else by the
// full name if it begins like that, else by the short one that does.
const languagesLike = (typed, apply) => LANGUAGES.flatMap(({ id, label, names }, i) => {
  const all = [id, ...names];
  const name = all.find((n) => n === typed) || all.find((n) => n.startsWith(typed)) || (label.toLowerCase().startsWith(typed) ? id : '');
  return name ? [{ label: name, detail: label, type: 'language', boost: -i, apply, find: label.toLowerCase() }] : [];
});

// On the first line of a block.
function languagesFor(context, boxId) {
  const { state, pos, explicit } = context;
  const at = placeOf(state, pos);
  const { block } = noteOf(state).info[at.line];
  if (block?.kind !== 'code' || at.line !== block.open || at.ch < block.wordFrom || at.ch > block.wordTo) return null;
  const typed = at.text.slice(block.wordFrom, at.ch).toLowerCase();
  if (!typed && !explicit) return null;
  const options = languagesLike(typed, (view, option) => setLanguage(view, boxId, at.line, option.label));
  // Other names fit with every letter: "js" is one, "jsx" another.
  return answer(context, at.from + block.wordFrom, options, { word: /^$/, again: (next) => languagesFor(next, boxId) });
}

// ---------- words that are in the code of the page already ----------
const NOISE = /(["'`])(?:\\.|(?!\1)[^\\])*\1|\/\*.*?\*\//g;
const DASHED = new Set(['bash', 'css', 'html', 'scss', 'less', 'yaml', 'xml']);
const quote = (text) => text.replace(/[^\w\s]/g, '\\$&');
// A line longer than this was written by a program. Nobody needs suggestions from it, and
// reading it again at every key takes a while.
const LONGEST = 3000;
const readable = (line) => (line.length > LONGEST ? '' : line);

/** The words in lines of code, outside of strings and comments: [{ word, member, row }]. */
function wordsIn(lines, lang, skip = {}) {
  const comment = lang.line && new RegExp(`(^|\\s)${quote(lang.line)}.*`);
  const pattern = DASHED.has(lang.id) ? /(\.)?([\p{L}_$][\p{L}\p{N}_$-]*)/gu : /(\.)?([\p{L}_$][\p{L}\p{N}_$]*)/gu;
  return lines.flatMap((text, row) => {
    const plain = readable(text).replace(NOISE, (all) => ' '.repeat(all.length)).replace(comment || /$^/, '$1');
    const found = [];
    for (const match of plain.matchAll(pattern)) {
      const start = match.index + (match[1] ? 1 : 0);
      if (row === skip.row && start < skip.col && start + match[2].length >= skip.col) continue;
      found.push({ word: match[2], member: Boolean(match[1]), row });
    }
    return found;
  });
}

// The code in the other boxes of the page; read again only when a box changed.
const read = new WeakMap();
function elsewhere(boxId) {
  return [...app.boxes.values()].flatMap(({ box }) => {
    if (box.id === boxId || box.type !== 'text' || !box.text?.includes('```')) return [];
    const known = read.get(box);
    if (known?.text === box.text) return known.blocks;
    const note = scan(box.text.split('\n'));
    const blocks = note.blocks.filter((block) => block.kind === 'code').map((block) => ({ lang: block.lang, words: wordsIn(codeLines(note, block), block.lang) }));
    read.set(box, { text: box.text, blocks });
    return blocks;
  });
}

/** Words used before: near the cursor first, then in the rest of the box, then on the page. */
function usedWords(here, note, boxId, member) {
  const options = [];
  const add = (words, boost) => {
    for (const { word, member: isMember, row } of words) {
      if (isMember === member && word.length > 1) options.push({ label: word, type: member ? 'property' : 'text', boost: boost(row) });
    }
  };
  add(wordsIn(here.lines, here.lang, here), (row) => 30 - Math.min(20, Math.abs(row - here.row) / 2));
  for (const block of note.blocks) {
    if (block.kind === 'code' && block !== here.block) add(wordsIn(codeLines(note, block), block.lang), () => (block.lang === here.lang ? 0 : -20));
  }
  for (const { lang, words } of elsewhere(boxId)) add(words, () => (lang === here.lang ? -10 : -30));
  return options.sort((a, b) => b.boost - a.boost);
}

// ---------- Python ----------
const set = (text) => new Set(text.split(' '));
const STARTS = set('return if for while else elif break continue pass def class import from try except finally with raise yield not assert del global nonlocal async await lambda match case');
const COMMON = set('return if for while else elif break continue pass');
const WITHIN = set('in if else for not and or is lambda await yield from as import');
const AFTER_IMPORT = /^\s*(?:import|from)\s+(?:\w+\s*(?:as\s+\w+\s*)?,\s*)*$/;
const FROM_IMPORT = /^\s*from\s+([\w.]+)\s+import\s+[(\s]*(?:\w+\s*(?:as\s+\w+\s*)?,\s*)*$/;
// Places where a new name is made up: nothing to suggest.
const NEW_NAME = /(?:^|[^\w.])(?:def|class|as|lambda|for)\s+(?:\*{0,2}\w+\s*,\s*)*\*{0,2}$/;
const NEW_PARAM = /^\s*(?:async\s+)?def\s+\w+\s*\((?:[^()]*,)?\s*\*{0,2}$/;

const typeName = (name) => (name === 'instance' || name === 'known' || name === 'lambda' || name === 'iter' ? '' : name);
const ofMember = (entry, boost = 0) => ({
  label: entry.name, detail: entry.args, type: entry.kind, boost: boost - (entry.name.startsWith('_') ? 40 : 0),
});
const membersFirst = (type) => membersOf(type).map((entry, i) => ofMember(entry, -i / 10));
const METHODS_OF_ALL = ['list', 'dict', 'str', 'set', 'deque'].flatMap((kind) => membersOf({ kind }).map((entry) => (
  { ...ofMember(entry, -20), detail: `${entry.args || ''}  ${kind}`, guess: true })));
const isMethod = new Set(METHODS_OF_ALL.map(({ label }) => label));

// After the dot of something nobody says the type of. Its name may tell: "nums" is a list, and
// "root" has a left and a right. Otherwise there is what followed a dot elsewhere.
function membersOfUnknown(name, typed, used) {
  const kind = usualKind(name);
  const likely = kind ? membersFirst({ kind }) : [];
  if (kind === 'Node') likely.unshift(...used.filter(({ label }) => !isMethod.has(label)));
  if (!kind) likely.push(...used.map((option) => ({ ...option, guess: true })));
  return typed ? [...likely, ...METHODS_OF_ALL] : likely;
}

// The name of the function whose brackets the cursor is in: "sorted(nums, |".
function callAround(text) {
  for (let i = text.length - 1, depth = 0; i >= 0; i--) {
    if (')]}'.includes(text[i])) depth += 1;
    else if ('([{'.includes(text[i]) && (depth -= 1) < 0) return text[i] === '(' ? /(\w+)$/.exec(text.slice(0, i))?.[1] : null;
  }
  return null;
}

function pythonOptions(here, word, note) {
  let before = here.text.slice(0, here.col - word.length);
  let line = here.text;
  // Inside the {…} of an f-string there is Python again: look at that alone.
  if (IN_FSTRING.test(here.text.slice(0, here.col))) {
    const brace = before.lastIndexOf('{') + 1;
    const lead = blanks(before);
    before = lead + '('.repeat(brace - lead.length) + before.slice(brace);
    line = before + word;
  }
  // The other Python in the box counts too: a class defined in one block, used in the next.
  const others = note.blocks.filter((block) => block.kind === 'code' && block !== here.block && block.lang === here.lang);
  const lines = [...here.lines.slice(0, here.row), line, ...here.lines.slice(here.row + 1), ...others.flatMap((block) => codeLines(note, block))];
  const model = analyse(lines.map(readable));
  const { row } = here;
  const used = (member) => usedWords(here, note, here.boxId, member);

  if (before.endsWith('.')) {
    const type = typeBefore(model, row, before.length - 1);
    return type ? membersFirst(type) : membersOfUnknown(/(\w*)\.$/.exec(before)[1], word, used(true));
  }

  const from = FROM_IMPORT.exec(before);
  if (from) return moduleMembers(from[1]).map((entry) => ofMember(entry));
  if (AFTER_IMPORT.test(before)) return Object.keys(MODULES).map((name, i) => ({ label: name, type: 'module', boost: -i }));
  if (NEW_NAME.test(before)) return /\bdef\s+$/.test(before) && blanks(before) ? DUNDERS.map((entry) => ofMember({ ...entry, kind: 'method' })) : [];
  if (NEW_PARAM.test(before)) return [];

  const first = !before.trim();
  const starts = first || /[:;]\s+$/.test(before);
  const errors = /(?:^|\s)(?:except|raise)\s+\(?(?:\w+,\s*)*$/.test(before);
  const decorator = /^\s*@$/.test(before);
  const names = namesAt(model, row, blanks(here.text).length);
  const call = /[(,]\s*$/.test(before) && callAround(before);
  const own = call && names.find((entry) => entry.name === call && entry.args);
  const params = (own ? own.args.slice(1, -1).split(', ').filter((name) => name && name[0] !== '*') : KEYWORD_ARGS[call]) || [];
  const keyword = (name) => ({ label: name, type: 'keyword', boost: starts && COMMON.has(name) ? 45 : 25 });
  return [
    ...params.map((name) => ({ label: `${name}=`, type: 'property', boost: 20 })),
    ...(first || /(?:[=([,]|\breturn)\s*$/.test(before)
      ? snippetsFor({ first, inside: Boolean(blanks(here.text)), imported: (name) => isImported(model, name) }).map(fromSnippet) : []),
    ...[...(starts ? STARTS : WITHIN)].map(keyword),
    ...names.filter((entry) => entry.name !== word || entry.row !== row).map((entry) => ({
      label: entry.name, detail: entry.args || typeName(entry.type), type: entry.kind === 'imported' ? 'function' : entry.kind,
      boost: (here.alone ? 10 : 40) - entry.level * 6 - Math.min(5, Math.abs(entry.row - row) / 10) - (entry.name.startsWith('_') ? 30 : 0),
    })),
    ...(starts && !first ? [] : ['True', 'False', 'None'].map((name) => ({ label: name, type: 'constant', boost: 20 }))),
    ...[...BUILTINS].filter((name) => !name.startsWith('__')).map((name) => ({ label: name, detail: SIGNATURES[name], type: 'function', boost: SIGNATURES[name] ? 15 : -10 })),
    ...[...EXCEPTIONS].map((name) => ({ label: name, type: 'class', boost: errors ? 48 : -25 })),
    ...USUAL.map((name) => ({ label: name, detail: 'module', type: 'module', boost: 0 })),
    ...USUAL.flatMap((module) => moduleMembers(module).filter(({ name }) => !ONLY_INSIDE.has(name)).map((entry) => ({ ...ofMember(entry, decorator ? 40 : -5), detail: module }))),
    ...(decorator ? ['dataclass', 'property', 'staticmethod', 'classmethod'].map((name) => ({ label: name, type: 'function', boost: 45 })) : []),
    ...used(false),
  ];
}

// Put a snippet in, with the indentation of the line and of the block around it.
function fromSnippet({ label, detail, code, find }) {
  const apply = (view, option, from, to) => {
    const here = codeOf(view.state, from);
    const unit = unitOf(here.lang, here.lines);
    let template = code.replaceAll('\t', unit);
    // CodeMirror repeats the blanks a line begins with, but not the ">" of a quote.
    if (here.block.prefix.trim()) template = template.replaceAll('\n', `\n${here.block.prefix}${blanks(here.text)}`);
    snippet(template)(view, option, from, to);
  };
  return { label, detail, find, type: 'snippet', boost: 46, apply };
}

// ---------- code in any language ----------
const JS = {
  keyword: `async await break case catch class const continue default delete do else export extends finally for from function if
    import in instanceof let new of return static super switch this throw try typeof var void while yield`.split(/\s+/),
  constant: 'true false null undefined NaN Infinity'.split(' '),
  function: `console Math JSON Object Array Map Set WeakMap Promise Number String Boolean Date RegExp Error Symbol parseInt
    parseFloat structuredClone setTimeout setInterval clearTimeout fetch document window`.split(/\s+/),
  type: [],
};
const TS = {
  ...JS, type: `abstract any as boolean declare enum implements interface keyof namespace never number private protected public
    readonly string symbol type unknown Record Partial Readonly Pick Omit`.split(/\s+/),
};
// The usual types of the standard library; the tokenizer knows them by their capital letter.
const USUAL_TYPES = {
  java: `String System Math Integer Long Double Boolean Character Object List ArrayList LinkedList Map HashMap TreeMap
    LinkedHashMap Set HashSet TreeSet Queue Deque ArrayDeque PriorityQueue Stack Arrays Collections Comparator Iterator
    Optional StringBuilder Scanner`,
  csharp: 'List Dictionary HashSet Queue Stack PriorityQueue SortedDictionary SortedSet LinkedList Console Math Array Enumerable StringBuilder Task Tuple',
  kotlin: 'List MutableList Map MutableMap Set MutableSet ArrayDeque PriorityQueue Array IntArray Pair Triple StringBuilder',
};
const vocabulary = (id) => ({ javascript: JS, typescript: TS })[id] || wordsOf[id] || {};
const typesOf = (id) => [...(vocabulary(id).type || []), ...(USUAL_TYPES[id] || '').split(/\s+/).filter(Boolean)];

// Languages in which a line may end in any word at all.
const ANY_WORD = new Set(['bash', 'yaml', 'ini', 'makefile']);
// Where a shell script has a command: at the start of a line, behind a pipe, "then" and the like.
const COMMAND = /(?:^|[|;&({`!]|\b(?:then|do|else|elif|if|while|until|sudo|exec|time|xargs))\s*$/;

// Is this inside of a string, a comment or a regular expression?
function inText(state, pos, { block, lang, text, col }) {
  if (isOther(block)) {
    // No parser to ask: look for a quote that is still open, or the start of a comment.
    const plain = text.slice(0, col).replace(NOISE, '');
    return /["'`]/.test(plain) || Boolean(lang.line && plain.includes(lang.line));
  }
  const { name } = syntaxTree(state).resolveInner(pos, -1);
  return /string|comment|escape|regexp/i.test(name) && !/interpolation/i.test(name);
}

// As the only word in a block: ``` then js. They come after the words of the language the
// block has now, and before the names used in other blocks.
function languagesAlone(state, word, boxId) {
  const only = onlyWord(state);
  if (!word || only?.word !== word) return [];
  return languagesLike(word.toLowerCase(), (view, option) => turnInto(view, boxId, option.label))
    .filter(({ label }) => namesLanguage(state, { ...only, word: label })).map((option, i) => ({ ...option, boost: 12 - i / 100 }));
}

// How far back the word at the cursor is looked for. In one of 3,000 Korean letters that took
// Safari five seconds, at every key.
const NEAR = 200;

function codeFor(context, boxId) {
  const { state, pos, explicit } = context;
  if (!explicit && !settings.autocomplete) return null;
  const here = codeOf(state, pos);
  if (!here || here.text.length > LONGEST || inText(state, pos, here)) return null;
  here.boxId = boxId;
  const { id } = here.lang;
  const before = here.text.slice(0, here.col);
  const pattern = DASHED.has(id) ? /[\p{L}_$][\p{L}\p{N}_$-]*$/u : /[\p{L}_$][\p{L}\p{N}_$]*$/u;
  const word = pattern.exec(before.slice(-NEAR))?.[0] || '';
  const start = before.slice(0, before.length - word.length);
  // A digit in front: 0x1f, 10px, 1.5 and the like.
  if (/[\p{N}]\.?$/u.test(start) && !/[\p{L}_$][\p{N}_$]*\.$/u.test(start.slice(-NEAR))) return null;
  const member = start.endsWith('.') && !ANY_WORD.has(id);
  if (!explicit && !member && word.length < 2) return null;
  if (!explicit && ['', 'text', 'diff', 'markdown'].includes(id)) return null;

  const note = noteOf(state);
  const languages = languagesAlone(state, word, boxId);
  here.alone = languages.length > 0;
  const options = () => {
    if (id === 'python') return pythonOptions(here, word, note);
    const used = usedWords(here, note, boxId, member);
    if (member) return used.map((option) => ({ ...option, guess: true }));
    if (id === 'bash' && !COMMAND.test(start)) return used;
    const { keyword = [], constant = [], function: functions = [] } = vocabulary(id);
    // SQL is written in capitals by some: go along with what was typed.
    const capitals = id === 'sql' && /^\p{Lu}/u.test(word);
    const of = (words, kind, boost) => words.map((label) => ({ label: capitals ? label.toUpperCase() : label, type: kind, boost }));
    return [...of(keyword, 'keyword', 25), ...of(typesOf(id), 'class', 20), ...of(constant, 'constant', 15), ...of(functions, 'function', 10), ...used];
  };
  const same = DASHED.has(id) ? /^[\p{L}\p{N}_$-]*$/u : WORD;
  return answer(context, pos - word.length, unique([...languages, ...options()]), {
    word: languages.length ? /^$/ : same, least: explicit || member ? 0 : 2, again: (next) => codeFor(next, boxId),
  });
}

// Tags, attributes and CSS properties come from the language packages.
const markup = (source, ids) => (context) => {
  if (!context.explicit && !settings.autocomplete) return null;
  return ids.includes(codeBlockAt(context.state, context.pos)?.lang.id) ? source(context) : null;
};
const tagsFor = markup(htmlCompletionSource, ['html']);
const propertiesFor = markup(cssCompletionSource, ['css', 'html']);

// ---------- keys ----------
// Escape closes the list for this word: typing on does not bring it back.
const dismiss = StateEffect.define();
const moved = StateEffect.define();
const listState = StateField.define({
  create: () => ({ dismissed: null, moved: false }),
  update(value, tr) {
    let { dismissed, moved: chosen } = value;
    if (dismissed !== null) {
      dismissed = tr.changes.mapPos(dismissed, -1);
      const { head } = tr.newSelection.main;
      // Another word, or this one was deleted.
      const over = head < dismissed || (tr.docChanged && head === dismissed);
      if (over || /[^\p{L}\p{N}_$-]/u.test(tr.newDoc.sliceString(dismissed, head))) dismissed = null;
    }
    if (chosen && !completionStatus(tr.startState)) chosen = false;
    for (const effect of tr.effects) {
      if (effect.is(dismiss)) dismissed = effect.value;
      if (effect.is(moved)) chosen = true;
    }
    return dismissed === value.dismissed && chosen === value.moved ? value : { dismissed, moved: chosen };
  },
});

const isOpen = (state) => completionStatus(state) === 'active' && selectedCompletion(state);


/** Close the list, if there is one. */
export function closeList(view) {
  if (!isOpen(view.state)) return false;
  closeCompletion(view);
  view.dispatch({ effects: dismiss.of(listFrom) });
  return true;
}

// Is the word in front of the cursor complete, so that Enter is just Enter?
function isComplete(state) {
  const { head } = state.selection.main;
  const typed = state.sliceDoc(listFrom, head).toLowerCase();
  const only = onlyWord(state);
  return ANY_WORD.has(codeBlockAt(state, head).lang.id)
    // The language of the block (fence.js), or a word that is in the list itself.
    || (only && namesLanguage(state, only))
    || currentCompletions(state).some(({ label }) => label.toLowerCase() === typed)
    // "e.u" or "node.key": nobody knows what is in front of the dot.
    || (selectedCompletion(state).guess && (typed.length < 2 || ATTRIBUTES.has(typed)));
}

/** Enter takes the suggestion, unless the word of code is complete and nobody went to the list. */
export function acceptOnEnter(view) {
  const { state } = view;
  if (!isOpen(state)) return false;
  if (state.field(listState).moved || !codeBlockAt(state, state.selection.main.head) || !isComplete(state)) return acceptCompletion(view);
  closeCompletion(view);
  return false;
}

/** Tab takes the suggestion, or goes to the next place of a snippet. */
export function acceptOnTab(view) {
  const { state } = view;
  const chosen = isOpen(state);
  if (chosen) {
    const { head } = state.selection.main;
    const done = !chosen.apply && state.sliceDoc(Math.max(0, head - chosen.label.length), head) === chosen.label;
    if (!done) return acceptCompletion(view);
    closeCompletion(view);
  }
  return hasNextSnippetField(state) && nextSnippetField(view);
}

const inBlock = (state) => noteOf(state).info[placeOf(state, state.selection.main.head).line].block?.kind === 'code';
const go = (forward, by) => (view) => moveCompletionSelection(forward, by)(view) && (view.dispatch({ effects: moved.of(null) }), true);
const listKeys = [
  { key: 'ArrowDown', run: go(true) }, { key: 'ArrowUp', run: go(false) },
  { key: 'PageDown', run: go(true, 'page') }, { key: 'PageUp', run: go(false, 'page') },
  { mac: 'Ctrl-n', run: go(true) }, { mac: 'Ctrl-p', run: go(false) },
  { key: 'Ctrl-Space', run: (view) => inBlock(view.state) && startCompletion(view) },
];

// ---------- the extension ----------
const SIGNS = {
  function: 'ƒ', method: 'ƒ', class: 'C', keyword: 'k', constant: 'c', variable: 'x', parameter: 'x', property: 'p', module: 'm',
  snippet: '{}', text: 'a', language: '#', page: '¶', type: 'T',
};
function sign({ type }) {
  const el = document.createElement('span');
  el.className = `sign sign-${type || 'text'}`;
  el.setAttribute('aria-hidden', 'true');
  el.textContent = SIGNS[type] || 'a';
  return el;
}

// The part of the window one can see: on a phone the keyboard covers the rest.
function visible() {
  const view = window.visualViewport;
  if (!view) return { top: 0, left: 0, right: innerWidth, bottom: innerHeight };
  return { top: view.offsetTop, left: view.offsetLeft, right: view.offsetLeft + view.width, bottom: view.offsetTop + view.height };
}

// What pops up has a place of its own in the page.
const popups = document.createElement('div');
popups.className = 'editor-popups';
document.body.append(popups);

export function completion(boxId) {
  // One source that asks the others: CodeMirror would wait for those that have nothing to say,
  // and a list that waits takes neither Enter nor Tab.
  const suggest = (context) => {
    for (const source of [pagesFor, languagesFor, tagsFor, propertiesFor, codeFor]) {
      const result = source(context, boxId);
      if (!result) continue;
      // Nothing pops up again for a word whose list was closed with Escape.
      if (!context.explicit && context.state.field(listState).dismissed === result.from) return null;
      listFrom = result.from;
      return result;
    }
    return null;
  };
  return [
    listState,
    autocompletion({
      override: [suggest], defaultKeymap: false, icons: false, activateOnTypingDelay: 60, maxRenderedOptions: 60,
      tooltipClass: () => 'suggestions', addToOptions: [{ render: sign, position: 20 }],
    }),
    // Above everything on the page, never cut off by the box, and unchanged by its zoom.
    tooltips({ parent: popups, position: 'fixed', tooltipSpace: visible }),
    Prec.highest(keymap.of(listKeys)),
    snippetKeymap.of([{ key: 'Shift-Tab', run: prevSnippetField }]),
    indentUnit.of('\t'),
  ];
}

// A press on the list's scroll bar must not take the focus out of the editor, which would close it.
document.addEventListener('mousedown', (e) => { if (e.target.closest?.('.cm-tooltip')) e.preventDefault(); });

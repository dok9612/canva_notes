// Which parser reads a block of code, and which colour its parts get. The rendered note
// (md.js) and the editor both use this, so code looks the same before and after a click.
import {
  StreamLanguage, cssLanguage, highlightCode, htmlLanguage, jsxLanguage, tagHighlighter, tags as t, tsxLanguage,
  typescriptLanguage,
} from '../../vendor/codemirror.mjs';
import { findLanguage } from './languages.js';
import { modes } from './modes.js';
import { pythonMode } from './python.js';

const parsers = { javascript: jsxLanguage, typescript: typescriptLanguage, html: htmlLanguage, css: cssLanguage };
const streams = { ...modes, python: pythonMode };

/** The parser for a word after ```, or null when there is none. */
export function languageFor(word) {
  if (word === 'tsx') return tsxLanguage;
  const id = findLanguage(word)?.id;
  if (!id) return null;
  if (!parsers[id] && streams[id]) parsers[id] = StreamLanguage.define(streams[id]);
  return parsers[id] || null;
}

// The classes are those of highlight.js, which colours the remaining languages.
const colors = tagHighlighter([
  { tag: t.keyword, class: 'hljs-keyword' },
  { tag: [t.atom, t.bool, t.null], class: 'hljs-literal' },
  { tag: [t.standard(t.variableName), t.self], class: 'hljs-built_in' },
  { tag: [t.string, t.attributeValue], class: 'hljs-string' },
  { tag: t.regexp, class: 'hljs-regexp' },
  { tag: [t.escape, t.special(t.brace)], class: 'tok-escape' },
  { tag: [t.number, t.color], class: 'hljs-number' },
  { tag: t.comment, class: 'hljs-comment' },
  {
    tag: [t.definition(t.function(t.variableName)), t.definition(t.className), t.definition(t.typeName),
      t.function(t.definition(t.propertyName))],
    class: 'hljs-title',
  },
  { tag: [t.typeName, t.className], class: 'hljs-type' },
  { tag: t.special(t.variableName), class: 'hljs-variable' },
  { tag: t.local(t.variableName), class: 'hljs-params' },
  { tag: [t.definition(t.propertyName), t.attributeName], class: 'hljs-attr' },
  { tag: t.tagName, class: 'hljs-name' },
  { tag: t.angleBracket, class: 'hljs-tag' },
  { tag: [t.meta, t.annotation], class: 'hljs-meta' },
]);
const sheetColors = tagHighlighter([
  { tag: t.propertyName, class: 'hljs-attribute' },
  { tag: [t.className, t.labelName], class: 'hljs-selector-class' },
  { tag: t.tagName, class: 'hljs-selector-tag' },
], { scope: (type) => type.name === 'StyleSheet' });
export const codeColors = [sheetColors, colors];

// Some texts keep a parser busy: 40,000 stars, read as TypeScript, take it half a minute. What
// takes longer than this stays without colours, so that its page opens. (Ordinary code is read
// thirty times as fast, and the editor needs no limit: it reads code bit by bit.)
function read(parser, code) {
  const until = performance.now() + 200 + code.length / 50;
  const parse = parser.startParse(code);
  for (;;) {
    const tree = parse.advance();
    if (tree) return tree;
    if (performance.now() > until) return null;
  }
}

/** Code as lines of [text, classes] pieces; null when no parser here knows the language. */
export function paintCode(code, word) {
  const language = languageFor(word);
  if (!language) return null;
  const tree = read(language.parser, code);
  if (!tree) return code.split('\n').map((line) => [[line, '']]);
  const lines = [[]];
  highlightCode(
    code, tree, codeColors,
    (text, classes) => lines.at(-1).push([text, classes]),
    () => lines.push([]),
  );
  return lines;
}

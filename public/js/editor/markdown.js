// The Markdown of this app as the editor colours it: the usual kind, and what md.js adds to
// it: [[links]] to pages, ![[embeds]], ==marked text== and $formulas$.
import { markdown, markdownLanguage, tags as t } from '../../vendor/codemirror.mjs';
import { languageFor } from './syntax.js';

const codeOf = (char) => char.charCodeAt(0);
const [BANG, DOLLAR, OPEN, EQUALS] = ['!', '$', '[', '='].map(codeOf);

// The text from `pos` to the end of the line: none of these go on in the next one.
const restOfLine = (cx, pos) => cx.slice(pos, cx.end).split('\n', 1)[0];

function wikilink(cx, next, pos) {
  if (next !== OPEN && next !== BANG) return -1;
  const m = /^!?\[\[([^\n[\]]+)\]\]/.exec(restOfLine(cx, pos));
  if (!m) return -1;
  const end = pos + m[0].length;
  return cx.addElement(cx.elt('Wikilink', pos, end, [
    cx.elt('WikilinkMark', pos, end - 2 - m[1].length), cx.elt('WikilinkMark', end - 2, end),
  ]));
}

function highlight(cx, next, pos) {
  const m = next === EQUALS && /^==(?=\S)(.*?\S)==/.exec(restOfLine(cx, pos));
  if (!m) return -1;
  const end = pos + m[0].length;
  return cx.addElement(cx.elt('Highlight', pos, end, [
    cx.elt('HighlightMark', pos, pos + 2), ...cx.parser.parseInline(m[1], pos + 2), cx.elt('HighlightMark', end - 2, end),
  ]));
}

// "$5 and $10" is money, not a formula: the same rules as in md.js.
function formula(cx, next, pos) {
  const m = next === DOLLAR && /^(\$\$?)(?!\s)((?:\\.|[^\\$])+?)\1(?!\d)/.exec(restOfLine(cx, pos));
  if (!m || /\s$/.test(m[2])) return -1;
  return cx.addElement(cx.elt('Formula', pos, pos + m[0].length));
}

const extras = {
  remove: ['Superscript', 'Subscript', 'Emoji'], // the rendered note does not know them
  defineNodes: [
    { name: 'Wikilink', style: t.special(t.link) }, { name: 'WikilinkMark', style: t.processingInstruction },
    { name: 'Highlight', style: { 'Highlight/...': t.special(t.content) } }, { name: 'HighlightMark', style: t.processingInstruction },
    { name: 'Formula', style: t.special(t.monospace) },
  ],
  parseInline: [
    { name: 'Wikilink', parse: wikilink, before: 'Link' },
    { name: 'Highlight', parse: highlight, after: 'Emphasis' },
    { name: 'Formula', parse: formula, before: 'Escape' },
  ],
};

export const notes = () => markdown({
  base: markdownLanguage, extensions: extras, codeLanguages: (info) => languageFor(/^[^\s{]*/.exec(info)[0]),
  addKeymap: false, completeHTMLTags: false, pasteURLAsLink: false,
});

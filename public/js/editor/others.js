// Colours for the languages the editor has no parser of its own for (Ruby, PHP, XML…): those
// of highlight.js, which colours them in the rendered note too.
import { Decoration, ViewPlugin } from '../../vendor/codemirror.mjs';
import { codeLines, codeRange } from './blocks.js';
import { noteOf } from './note.js';
import { languageFor } from './syntax.js';

/** Does only highlight.js know the language of this block? */
export const isOther = (block) => Boolean(block.word) && !languageFor(block.word) && Boolean(globalThis.hljs?.getLanguage(block.word));

// What highlight.js makes of a piece of code: [{ from, to, name }], the outer ones first.
function paint(code, word) {
  const html = globalThis.hljs.highlight(code, { language: word, ignoreIllegals: true }).value;
  const found = [];
  let at = 0;
  (function walk(node) {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) { at += child.data.length; continue; }
      const piece = { from: at, to: at, name: child.className };
      found.push(piece);
      walk(child);
      piece.to = at;
    }
  }(new DOMParser().parseFromString(`<pre>\n${html}</pre>`, 'text/html').querySelector('pre')));
  return found.filter(({ from, to, name }) => name && to > from);
}

const marks = new Map();
const mark = (name) => marks.get(name) || marks.set(name, Decoration.mark({ class: name })).get(name);

export const otherColors = ViewPlugin.fromClass(class {
  constructor(view) { this.known = new Map(); this.decorations = this.draw(view); }
  update(update) { if (update.docChanged || update.viewportChanged) this.decorations = this.draw(update.view); }
  draw({ state, viewport }) {
    const note = noteOf(state);
    const known = new Map();
    const found = [];
    for (const block of note.blocks) {
      if (block.kind !== 'code' || !isOther(block)) continue;
      const [first, end] = codeRange(block);
      if (end <= first || state.doc.line(first + 1).from > viewport.to || state.doc.line(end).to < viewport.from) continue;
      const lines = codeLines(note, block);
      const code = lines.join('\n');
      const key = `${block.word}\n${code}`;
      known.set(key, this.known.get(key) || paint(code, block.word));
      // Where every line of the code begins: in the code by itself, and in the note.
      let at = 0;
      const starts = lines.map((text, i) => { const start = [at, state.doc.line(first + i + 1).from + note.info[first + i].start]; at += text.length + 1; return start; });
      const place = (pos) => { const [own, start] = starts.findLast(([from]) => from <= pos); return start + pos - own; };
      for (const { from, to, name } of known.get(key)) found.push(mark(name).range(place(from), place(to)));
    }
    this.known = known;
    return Decoration.set(found, true);
  }
}, { decorations: (plugin) => plugin.decorations });

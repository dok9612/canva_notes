// Markdown rendering: markdown-it + KaTeX + highlighted code, sanitized before it
// reaches the page. Raw HTML in notes is allowed, so the output is treated as
// untrusted and goes through the browser's Sanitizer API (DOMPurify where missing).
import { fileUrl } from './api.js';
import { RIGHT_TO_LEFT, on } from './core.js';
import { paintCode } from './editor/syntax.js';
import { settings } from './settings.js';

const ELEMENTS = [
  'p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'code',
  'ul', 'ol', 'li', 'strong', 'b', 'em', 'i', 's', 'del', 'ins', 'u', 'mark', 'sub', 'sup',
  'kbd', 'samp', 'var', 'abbr', 'cite', 'q', 'small', 'span', 'div', 'a', 'img',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col',
  'details', 'summary', 'figure', 'figcaption', 'dl', 'dt', 'dd', 'audio', 'video', 'source',
];
const ATTRIBUTES = [
  'class', 'href', 'src', 'alt', 'title', 'width', 'height', 'align', 'colspan', 'rowspan',
  'start', 'open', 'controls', 'lang', 'dir', 'type', 'data-line', 'data-task',
];
const ALLOWED = new Set(ELEMENTS);
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|svg|bmp|heic)$/i;
const isRelative = (url) => !/^([a-z][a-z0-9+.-]*:|\/|#)/i.test(url);

const nativeSanitizer = 'setHTML' in Element.prototype;
let purify = null;

// Load DOMPurify only where the Sanitizer API is missing (for example Safari).
export async function initSanitizer() {
  if (!nativeSanitizer) purify = (await import('../vendor/purify.es.mjs')).default;
}

function setSafeHTML(el, html) {
  if (nativeSanitizer && 'parseHTML' in Document) {
    // Parse and sanitize in an inert document, then move the clean nodes in, so
    // nothing unsafe is ever parsed inside the live page. A full-document parse
    // needs html/head/body in the allowlist or doc.body comes back null.
    const doc = Document.parseHTML(html, {
      sanitizer: { elements: ['html', 'head', 'body', ...ELEMENTS], attributes: ATTRIBUTES },
    });
    el.replaceChildren(...doc.body.childNodes);
  } else if (nativeSanitizer) {
    el.setHTML(html, { sanitizer: { elements: ELEMENTS, attributes: ATTRIBUTES } });
  } else {
    el.innerHTML = purify.sanitize(html, {
      ALLOWED_TAGS: [...ELEMENTS, '#text'],
      ALLOWED_ATTR: ATTRIBUTES,
      // Match the native Sanitizer: no aria-* or other data-*, drop disallowed elements whole.
      ALLOW_ARIA_ATTR: false,
      ALLOW_DATA_ATTR: false,
      KEEP_CONTENT: false,
    });
  }
}

// ---------- markdown-it setup ----------
let md = null;

function mathInline(state, silent) {
  const { src, pos } = state;
  let open; let close; let display = false;
  if (src.startsWith('$$', pos)) { open = close = '$$'; display = true; }
  else if (src[pos] === '$') { open = close = '$'; }
  else if (src.startsWith('\\(', pos)) { open = '\\('; close = '\\)'; }
  else if (src.startsWith('\\[', pos)) { open = '\\['; close = '\\]'; display = true; }
  else return false;

  const start = pos + open.length;
  // Where a closing mark was looked for in vain, it is not looked for again: thousands of
  // opening ones would keep the page busy for minutes. (Below, the same for whole lines.)
  const unclosed = state.unclosed ||= {};
  if (start >= unclosed[close]) return false;
  let end = start;
  for (;;) {
    end = src.indexOf(close, end);
    if (end === -1) { unclosed[close] = start; return false; }
    if (close[0] !== '$') break;
    let slashes = 0;
    for (let i = end - 1; i >= start && src[i] === '\\'; i--) slashes++;
    if (slashes % 2 === 0) break;
    end += 1;
  }
  if (end === start) return false;
  const content = src.slice(start, end);
  if (content.includes('\n\n')) return false;
  // "$5 and $10" is money, not math.
  if (open === '$' && (/^\s|\s$/.test(content) || /\d/.test(src[end + 1] || ''))) return false;
  if (!silent) {
    const token = state.push('math', '', 0);
    token.content = content.trim();
    token.meta = { display };
  }
  state.pos = end + close.length;
  return true;
}

function mathBlock(state, startLine, endLine, silent) {
  if (state.sCount[startLine] - state.blkIndent >= 4) return false;
  const lineText = (n) => state.src.slice(state.bMarks[n] + state.tShift[n], state.eMarks[n]);
  const first = lineText(startLine);
  let close;
  if (first.startsWith('$$')) close = '$$';
  else if (first.startsWith('\\[')) close = '\\]';
  else return false;

  const rest = first.slice(2).trim();
  const lines = [];
  let line = startLine;
  if (rest.endsWith(close) && rest.length >= close.length) {
    lines.push(rest.slice(0, -close.length));
  } else {
    const unclosed = state.unclosed ||= {};
    const [from, to] = unclosed[close] || [];
    if (rest.includes(close) || (startLine >= from && endLine <= to)) return false;
    if (rest) lines.push(rest);
    let found = false;
    for (line = startLine + 1; line < endLine; line++) {
      const text = lineText(line).trimEnd();
      if (text.endsWith(close)) {
        if (text.slice(0, -close.length).trim()) lines.push(text.slice(0, -close.length));
        found = true;
        break;
      }
      lines.push(text);
    }
    if (!found) { unclosed[close] = [startLine, endLine]; return false; }
  }
  if (silent) return true;
  const token = state.push('math', '', 0);
  token.block = true;
  token.content = lines.join('\n').trim();
  token.meta = { display: true, block: true };
  token.map = [startLine, line + 1];
  state.line = line + 1;
  return true;
}

function wikilink(state, silent) {
  const { src } = state;
  let pos = state.pos;
  const embed = src[pos] === '!';
  if (embed) pos += 1;
  if (!src.startsWith('[[', pos)) return false;
  const end = src.indexOf(']]', pos + 2);
  if (end < 0) return false;
  const inner = src.slice(pos + 2, end);
  if (!inner.trim() || /[\n[\]]/.test(inner)) return false;
  if (!silent) {
    const bar = inner.indexOf('|');
    const token = state.push('wikilink', '', 0);
    token.meta = {
      embed,
      target: (bar < 0 ? inner : inner.slice(0, bar)).trim(),
      alias: bar < 0 ? '' : inner.slice(bar + 1).trim(),
    };
  }
  state.pos = end + 2;
  return true;
}

function highlightMark(state, silent) {
  const { src, pos } = state;
  if (!src.startsWith('==', pos)) return false;
  const end = src.indexOf('==', pos + 2);
  if (end < 0 || end === pos + 2) return false;
  const content = src.slice(pos + 2, end);
  if (/^\s|\s$|\n/.test(content)) return false;
  if (!silent) {
    state.push('mark_open', 'mark', 1);
    const oldMax = state.posMax;
    state.pos = pos + 2;
    state.posMax = end;
    state.md.inline.tokenize(state);
    state.posMax = oldMax;
    state.push('mark_close', 'mark', -1);
  }
  state.pos = end + 2;
  return true;
}

function taskLists(state) {
  const tokens = state.tokens;
  for (let i = 2; i < tokens.length; i++) {
    if (tokens[i].type !== 'inline' || tokens[i - 1].type !== 'paragraph_open' || tokens[i - 2].type !== 'list_item_open') continue;
    const match = /^\[([ xX])\](?:[ \t]+|$)/.exec(tokens[i].content);
    if (!match) continue;
    let strip = match[0].length;
    for (const child of tokens[i].children || []) {
      if (!strip || child.type !== 'text') break;
      const take = Math.min(strip, child.content.length);
      child.content = child.content.slice(take);
      strip -= take;
    }
    tokens[i - 2].attrJoin('class', match[1] === ' ' ? 'task-item' : 'task-item done');
    tokens[i - 2].attrSet('data-task', String(tokens[i].map[0])); // the line its [ ] is on
  }
}

// markdown-it writes the alignment of a column as a style, and the sanitizer lets none through.
function columnSides(state) {
  for (const token of state.tokens) {
    const side = /^t[hd]_open$/.test(token.type) && /left|center|right/.exec(token.attrGet('style'));
    if (side) token.attrSet('align', side[0]);
  }
}

// Leave the number of its line in the note on every block and line break. A click then
// knows where to put the cursor (editor/place.js).
function sourceLines(state) {
  for (const token of state.tokens) {
    if (!token.map) continue;
    let [line] = token.map;
    if (token.type !== 'inline') { if (token.nesting >= 0) token.attrSet('data-line', String(line)); continue; }
    for (const child of token.children) {
      const isBreak = child.type === 'softbreak' || child.type === 'hardbreak';
      if (isBreak) line += 1;
      if (isBreak) child.attrSet('data-line', String(line));
      else if (child.type === 'math' || child.type === 'html_inline') line += child.content.split('\n').length - 1;
    }
  }
}

// Show tags outside the allowlist (say "<T>" in prose) as text instead of letting
// the sanitizer drop them together with everything inside.
function escapeUnknownTags(html) {
  return html.replace(/<(\/?)([a-zA-Z][\w:-]*)/g, (all, slash, tag) =>
    (ALLOWED.has(tag.toLowerCase()) ? all : `&lt;${slash}${tag}`));
}

// An address without <> around it becomes a link, too. To find them, every place in a word is
// tried: with a word of twenty thousand letters that took Safari ten seconds and more. In a word
// longer than this, only the end is looked at. (In <> or as [text](address), an address that long
// is still a link.)
const LONGEST_WORD = 2000;
function skipLongWords(linkify) {
  const { test, matchAtStart } = linkify;
  const isShort = (word) => word.length <= LONGEST_WORD;
  linkify.test = (text) => text.split(/\s/).every(isShort) && test.call(linkify, text);
  linkify.matchAtStart = (text) => {
    const [word] = text.slice(0, LONGEST_WORD + 1).split(/\s/, 1);
    return isShort(word) ? matchAtStart.call(linkify, text) : null;
  };
}

function setup() {
  md = window.markdownit({ html: true, linkify: true, breaks: true });
  skipLongWords(md.linkify);
  const esc = md.utils.escapeHtml;

  md.inline.ruler.before('escape', 'math', mathInline);
  md.inline.ruler.before('link', 'wikilink', wikilink);
  md.inline.ruler.before('emphasis', 'mark', highlightMark);
  md.block.ruler.before('fence', 'math_block', mathBlock, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });
  md.core.ruler.after('inline', 'task_lists', taskLists);
  md.core.ruler.push('column_sides', columnSides);
  md.core.ruler.push('source_lines', sourceLines);

  md.renderer.rules.math = (tokens, i) => {
    const { display, block } = tokens[i].meta;
    const tag = block ? 'div' : 'span';
    const line = block ? ` data-line="${tokens[i].map[0]}"` : '';
    return `<${tag} class="${display ? 'math-block' : 'math-inline'}"${line}>${esc(tokens[i].content)}</${tag}>${block ? '\n' : ''}`;
  };
  md.renderer.rules.softbreak = (tokens, i, options, env, self) => `<br${self.renderAttrs(tokens[i])}>\n`;
  md.renderer.rules.hardbreak = md.renderer.rules.softbreak;
  md.renderer.rules.wikilink = (tokens, i) => {
    const { embed, target, alias } = tokens[i].meta;
    if (!embed) {
      return `<a class="wikilink" href="#/page/${esc(encodeURIComponent(target))}">${esc(alias || target)}</a>`;
    }
    const rel = target.includes('/') ? target : `assets/${target}`;
    if (IMAGE_EXT.test(target)) {
      const width = /^\d+$/.test(alias) ? ` width="${alias}"` : '';
      return `<img src="${esc(fileUrl(rel))}" alt="${esc(width ? target : alias || target)}"${width}>`;
    }
    return `<a href="${esc(fileUrl(rel))}">${esc(alias || target)}</a>`;
  };
  const image = md.renderer.rules.image;
  md.renderer.rules.image = (tokens, i, options, env, self) => {
    const src = tokens[i].attrGet('src') || '';
    if (isRelative(src)) tokens[i].attrSet('src', `/files/${src}`);
    return image(tokens, i, options, env, self);
  };
  md.renderer.rules.html_inline = (tokens, i) => escapeUnknownTags(tokens[i].content);
  md.renderer.rules.html_block = (tokens, i) => escapeUnknownTags(tokens[i].content)
    .replace(/^(\s*<[a-zA-Z][\w-]*)(?=[\s>])/, `$1 data-line="${tokens[i].map[0]}"`);
}

// ---------- code blocks ----------
const numbers = () => document.documentElement.classList.toggle('numbered-code', settings.lineNumbers);
on('settings', numbers);
numbers();

// Colour code the way the editor does. highlight.js knows some more languages than it.
function colorCode(code, lang) {
  const text = code.textContent;
  try {
    const lines = lang && paintCode(text, lang);
    if (lines) {
      code.replaceChildren(...lines.flatMap((pieces, n) => [...(n ? ['\n'] : []), ...pieces.map(([piece, classes]) => {
        if (!classes) return piece;
        const span = document.createElement('span');
        span.className = classes;
        span.textContent = piece;
        return span;
      })]));
    } else if (lang && window.hljs?.getLanguage(lang)) {
      // highlight.js escapes the code it is given; its output is markup we trust.
      code.innerHTML = window.hljs.highlight(text, { language: lang, ignoreIllegals: true }).value;
    }
    code.classList.add('hljs');
  } catch { code.textContent = text; /* plain, then */ }
}

// A code block: a bar with the language and a copy button, line numbers, and the code.
function frameCode(code) {
  const pre = code.parentElement;
  const lang = (/(?:^|\s)language-([\w+#.-]+)/.exec(code.className) || [])[1] || '';
  const text = code.textContent;
  // Indented code has no fence above its first line.
  const line = Number(code.dataset.line ?? pre.dataset.line);
  const rows = text.replace(/\n$/, '').split('\n').length;
  colorCode(code, lang);

  const wrap = document.createElement('div');
  wrap.className = 'codeblock';
  wrap.dataset.line = line;
  wrap.dataset.code = line + (code.dataset.line === undefined ? 0 : 1);
  wrap.style.setProperty('--digits', Math.max(2, String(rows).length));
  const head = document.createElement('div');
  head.className = 'codeblock-head';
  const label = document.createElement('span');
  label.textContent = lang || 'text';
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'copy-btn';
  copy.textContent = 'Copy';
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text.replace(/\n$/, ''));
      copy.textContent = 'Copied';
    } catch {
      copy.textContent = 'Copy failed';
    }
    setTimeout(() => { copy.textContent = 'Copy'; }, 1500);
  });
  head.append(label, copy);

  const body = document.createElement('div');
  body.className = 'codeblock-body';
  const column = document.createElement('div');
  column.className = 'code-numbers';
  column.setAttribute('aria-hidden', 'true');
  column.textContent = Array.from({ length: rows }, (_, i) => i + 1).join('\n');
  for (const el of [code, pre]) el.removeAttribute('data-line');
  pre.replaceWith(wrap);
  body.append(column, pre);
  wrap.append(head, body);
}

// ---------- after sanitizing: math, code, tasks, links ----------
function enhance(root, { onTask } = {}) {
  for (const el of root.querySelectorAll('.math-inline, .math-block')) {
    const tex = el.textContent;
    try {
      window.katex.render(tex, el, { displayMode: el.classList.contains('math-block'), throwOnError: false, strict: 'ignore', errorColor: 'var(--danger)' });
    } catch {
      el.textContent = tex;
    }
  }

  for (const code of root.querySelectorAll('pre > code')) frameCode(code);

  for (const table of root.querySelectorAll('table')) {
    const wrap = document.createElement('div');
    wrap.className = 'table-wrap';
    table.replaceWith(wrap);
    wrap.append(table);
  }

  for (const li of root.querySelectorAll('li.task-item[data-task]')) {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = li.classList.contains('done');
    box.setAttribute('aria-label', li.textContent.trim().slice(0, 80) || 'Task');
    box.addEventListener('change', () => {
      li.classList.toggle('done', box.checked);
      onTask?.(Number(li.dataset.task), box.checked);
    });
    const first = li.firstElementChild?.tagName === 'P' ? li.firstElementChild : li;
    first.prepend(box);
  }

  for (const a of root.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href');
    // In a new tab this says that the link is one of the app's own (see route() in pages.js).
    if (href.startsWith('#')) { a.referrerPolicy = 'same-origin'; continue; }
    if (isRelative(href)) a.setAttribute('href', `/files/${href}`);
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
  }
  for (const el of root.querySelectorAll('img[src], video[src], audio[src], source[src]')) {
    const src = el.getAttribute('src');
    if (isRelative(src)) el.setAttribute('src', `/files/${src}`);
    // Nothing of the app's own: a few of these would hold the connections that saving needs.
    if (el.src.startsWith(`${location.origin}/api/`)) el.removeAttribute('src');
    if (el.tagName === 'IMG') { el.loading = 'lazy'; el.draggable = false; }
  }
}

// The classes given out above are all that a note may use. With those of the app itself, HTML in
// a note could lie over the whole window, on a phone for example as a link that says to sign in.
const CLASSES = /^(?:task-item|done|math-(?:inline|block)|wikilink|language-.+)$/;
function dropOtherClasses(root) {
  for (const el of root.querySelectorAll('[class]')) {
    el.className = [...el.classList].filter((name) => CLASSES.test(name)).join(' ');
  }
}

export function renderMarkdown(el, source, options) {
  if (!md) setup();
  setSafeHTML(el, md.render(source));
  dropOtherClasses(el);
  enhance(el, options);
  // Which way a paragraph, a list or a table runs, the browser sees by its first letter.
  if (RIGHT_TO_LEFT.test(source)) for (const part of el.children) part.dir = 'auto';
}

/** Tick or untick the task on a line of the Markdown source. The renderer says which line:
 *  what only looks like a task (in code, say) has no checkbox. */
export function toggleTask(source, line, checked) {
  return source.split('\n').map((text, n) => (n === line ? text.replace(/\[[ xX]\]/, checked ? '[x]' : '[ ]') : text)).join('\n');
}

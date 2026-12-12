// Turn what was copied or dragged in from another app into Markdown for a note.
//
// Rich text arrives as HTML. That may be ordinary web markup (h2, ul, pre, table…),
// or, for text copied from a native Mac app such as Claude Duet, the HTML Chrome
// makes from the app's RTF ("Cocoa HTML Writer"), where headings are only bigger
// fonts, code is only a monospace font, and styles sit in a <style> block. Both
// are read here. Plain text that is already Markdown is kept as it is.

const MONO_FONT = /\b(menlo|monaco|courier|consolas|monospace|mono|sfmono|sf mono|source code|fira code|jetbrains|inconsolata|andale|lucida console)\b/i;
const BLOCK = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'BODY', 'CENTER', 'DD', 'DETAILS', 'DIV', 'DL', 'DT', 'FIELDSET',
  'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HR', 'LI', 'MAIN',
  'NAV', 'OL', 'P', 'PRE', 'SECTION', 'SUMMARY', 'TABLE', 'TBODY', 'TD', 'TFOOT', 'TH', 'THEAD', 'TR', 'UL',
]);
const PARAGRAPHISH = new Set(['P', 'DIV', 'DT', 'DD', 'SUMMARY', 'FIGCAPTION', 'ADDRESS', 'CENTER']);
const BULLET_GLYPHS = '•◦▪▫‣⁃●○■□∙';
// (Word's own bullets look like these only in its symbol font, and are followed by a tab.)
const BULLET_LINE = new RegExp(`^(\\t*)(?:([${BULLET_GLYPHS}])[\\t ]+|([·o§])\\t+)`);
const GLYPH_DEPTH = { '•': 0, '●': 0, '∙': 0, '◦': 1, '○': 1, '▪': 2, '▫': 2, '■': 2, '□': 2, '‣': 1, '⁃': 1, '·': 0, o: 1, '§': 2 };

/**
 * What is on a clipboard or in a drag: { files, html, text, lang }. Excel, Word and others add a
 * picture of what was copied to the cells or words themselves: those were meant, and the picture
 * is left out. `lang` is the language of code that comes from VS Code, which says so.
 */
export function contentsOf(data) {
  const html = data.getData('text/html');
  const text = data.getData('text/plain');
  let files = [...data.files];
  // Browsers call a picture that is no file "image.png". Beside it is at most its address.
  if (files.length === 1 && /^image\.\w+$/.test(files[0].name)) {
    const words = html ? new DOMParser().parseFromString(html, 'text/html').body.textContent : text.replace(/^\s*\S+\s*$/, '');
    if (words.trim()) files = [];
  }
  return { files, html, text, lang: codeLang(data.getData('vscode-editor-data')) };
}

const VSCODE_NAMES = { __proto__: null, shellscript: 'bash', javascriptreact: 'jsx', typescriptreact: 'tsx' };
function codeLang(said) {
  let mode = '';
  try { ({ mode } = JSON.parse(said || '{}')); } catch { /* some other version of it */ }
  return /^[\w+#.-]+$/.test(mode || '') && !/^(markdown|plaintext)$/.test(mode) ? VSCODE_NAMES[mode] || mode : '';
}

/**
 * A whole HTML page (source), as opposed to a fragment of rich text. The comments before it
 * are skipped one by one: a pattern for all of them tries every way to pair them up, which
 * for forty comments takes longer than anybody waits.
 */
export function isHtmlDocument(text) {
  let rest = (text || '').trimStart();
  while (rest.startsWith('<!--')) {
    const end = rest.indexOf('-->', 4);
    if (end < 0) return false;
    rest = rest.slice(end + 3).trimStart();
  }
  return /^(?:<!doctype html|<html[\s>])/i.test(rest);
}

/**
 * A copied HTML file: page source as text, or a whole page (not rich text, which word
 * processors mark with a generator tag). With no plain text beside it, any page with
 * styles or graphics counts; with plain text, only a page that draws or runs something.
 */
export function htmlFileFromClipboard({ html = '', text = '' }) {
  if (isHtmlDocument(text)) return text;
  if (!isHtmlDocument(html) || /<meta[^<>]+name=["']?generator/i.test(html)) return null;
  return (text.trim() ? /<(script|svg|canvas)\b/i : /<(script|style|svg|canvas)\b/i).test(html) ? html : null;
}

export function htmlTitle(html) {
  const start = /<title[^<>]*>/i.exec(html || '');
  const rest = start ? html.slice(start.index + start[0].length) : '';
  const end = rest.search(/<\/title>/i);
  if (end < 0) return '';
  const doc = new DOMParser().parseFromString(`<p>${rest.slice(0, end)}</p>`, 'text/html');
  return doc.body.textContent.replace(/\s+/g, ' ').trim();
}

/** The best Markdown for a paste or drop, or '' when there is no text. */
export function clipboardToMarkdown({ html = '', text = '', lang = '' }, options = {}) {
  if (lang && text.trim().includes('\n')) return fence(text.replace(/\r\n?/g, '\n').replace(/^\n+/, ''), lang);
  if (html && hasFormatting(html)) {
    const md = htmlToMarkdown(html, options);
    if (md.trim()) return md;
  }
  if (text) return plainToMarkdown(text);
  return html ? htmlToMarkdown(html, options) : '';
}

// Is the HTML worth reading, or is the plain text just as good? Code editors put
// coloured spans on the clipboard; only real structure or emphasis counts here.
function hasFormatting(html) {
  if (/<meta[^<>]+content=["']?Cocoa HTML Writer/i.test(html)) return true;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const semantic = doc.body.querySelector('h1,h2,h3,h4,h5,h6,em,i,ul,ol,table,blockquote,pre,code,a[href],img,hr,math,.katex,del,s,mark,kbd');
  if (semantic) return true;
  for (const b of doc.body.querySelectorAll('b,strong')) {
    if (!/font-weight:\s*(normal|[1-5]00)\b/i.test(b.getAttribute('style') || '')) return true;
  }
  return [...doc.body.querySelectorAll('[style]')].some((el) => {
    const s = el.getAttribute('style');
    return /font-weight:\s*(bold|[6-9]00)/i.test(s) || /font-style:\s*italic/i.test(s);
  });
}

// ---------- plain text ----------
/** Light touch: native lists ("\t•\tItem") become Markdown lists, tab-separated rows become tables. */
export function plainToMarkdown(text) {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').replace(/\u2028|\u2029/g, '\n').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const bullet = BULLET_LINE.exec(line);
    if (bullet) {
      const depth = Math.max(GLYPH_DEPTH[bullet[2] || bullet[3]] ?? 0, bullet[1].length - 1);
      out.push(`${'  '.repeat(depth)}- ${line.slice(bullet[0].length)}`);
      continue;
    }
    const numbered = /^(?:(\t+)(\d{1,3})[.)]?|(\d{1,3})[.)])\t+/.exec(line);
    if (numbered) {
      out.push(`${'   '.repeat((numbered[1] || '\t').length - 1)}${numbered[2] || numbered[3]}. ${line.slice(numbered[0].length)}`);
      continue;
    }
    // Two or more rows with the same number of tabs: a table.
    const tabs = (line.match(/\t/g) || []).length;
    if (tabs && !line.startsWith('\t')) {
      let j = i;
      while (j < lines.length && (lines[j].match(/\t/g) || []).length === tabs && !lines[j].startsWith('\t')) j++;
      if (j - i >= 2) {
        out.push(...gfmTable(lines.slice(i, j).map((l) => l.split('\t').map((c) => escapeCell(c.trim())))));
        i = j - 1;
        continue;
      }
    }
    out.push(line);
  }
  return trimLines(out.join('\n'));
}

// Nothing here looks for the end with /\s+$/: that starts over at each character of a long run
// of blanks, so a website that fills the clipboard could make the app stand still.
const trimLines = (text) => text.trimEnd().replace(/^\n+/, '');
const trimNewlines = (text) => text.replace(/(?<!\n)\n+$/, '');
// This one gets all of a paragraph again at each line break, and looks at no more than its end.
function trimBlanks(text) {
  let end = text.length;
  while (text[end - 1] === ' ') end -= 1;
  return text.slice(0, end);
}

// ---------- HTML ----------
export function htmlToMarkdown(html, { origin = '' } = {}) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  wordLists(doc);
  const styles = readStyles(doc);
  // Our own code blocks carry their language in a header; keep it, drop the header.
  for (const head of doc.querySelectorAll('.codeblock-head')) {
    const pre = head.parentElement?.querySelector('pre');
    const label = head.querySelector('span')?.textContent.trim();
    if (pre && label) pre.dataset.lang = label;
    head.remove();
  }
  for (const el of doc.querySelectorAll('script,style,noscript,template,button,svg,canvas,iframe,object,embed,select,textarea,.katex-html,[hidden],[aria-hidden="true"]')) {
    if (!el.closest('.katex-mathml')) el.remove();
  }
  for (const el of doc.querySelectorAll('[style]')) if (/display:\s*none/i.test(el.getAttribute('style'))) el.remove();
  for (const input of doc.querySelectorAll('input:not([type="checkbox"])')) input.remove();
  // Without real headings, a short paragraph in a bigger font is a heading (Cocoa).
  const sizeHeadings = !doc.body.querySelector('h1,h2,h3,h4,h5,h6');
  const ctx = { styles, origin, sizeHeadings, baseSize: sizeHeadings ? baseFontSize(doc.body, styles) : 0, depth: 0 };
  return trimLines(blocks(doc.body, ctx));
}

// Word writes a list as paragraphs that only look like one: each has its level in "mso-list",
// and its bullet or number is text. Make real lists of them.
function wordLists(doc) {
  let top = null; // the list that the last paragraph went into, and the open ones inside it
  let open = [];
  let name = '';
  for (const p of [...doc.querySelectorAll('[style*="mso-list" i]')]) {
    const [, list, level] = /mso-list:\s*(\w+)\s+level([1-9])/i.exec(p.getAttribute('style')) || [];
    if (!level || !PARAGRAPHISH.has(p.tagName)) continue;
    const mark = [...p.querySelectorAll('[style]')].find((el) => /mso-list:\s*ignore/i.test(el.getAttribute('style')));
    const sign = mark?.textContent.trim() || '';
    mark?.remove();
    const tag = /\d|[a-z][.)]/i.test(sign) ? 'OL' : 'UL';
    if (p.previousElementSibling !== top || list !== name) open = [];
    open.length = Math.min(open.length, level);
    if (open[level - 1] && open[level - 1].tagName !== tag) open.length = level - 1;
    while (open.length < level) {
      const el = doc.createElement(tag);
      if (tag === 'OL' && parseInt(sign, 10)) el.setAttribute('start', parseInt(sign, 10));
      if (open.length) open.at(-1).append(el); else { p.before(el); top = el; }
      open.push(el);
    }
    name = list;
    const item = doc.createElement('li');
    item.append(...p.childNodes);
    open.at(-1).append(item);
    p.remove();
  }
}

// The page's <style> rules (Cocoa puts fonts there) folded into one style per element.
function readStyles(doc) {
  const map = new WeakMap();
  const merge = (el, decl) => {
    const prev = map.get(el) || {};
    const next = { ...prev };
    for (const key of ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'textDecorationLine', 'textDecoration', 'whiteSpace']) {
      if (decl[key]) next[key] = decl[key];
    }
    map.set(el, next);
  };
  for (const style of doc.querySelectorAll('style')) {
    let sheet;
    try { sheet = new CSSStyleSheet(); sheet.replaceSync(style.textContent); } catch { continue; }
    for (const rule of sheet.cssRules) {
      if (!rule.selectorText) continue;
      let els;
      try { els = doc.querySelectorAll(rule.selectorText); } catch { continue; }
      for (const el of els) merge(el, rule.style);
    }
  }
  for (const el of doc.querySelectorAll('[style]')) merge(el, el.style);
  return map;
}

function styleProp(el, key, ctx, stop = null) {
  for (let node = el; node && node !== stop && node.nodeType === 1; node = node.parentElement) {
    const v = ctx.styles.get(node)?.[key];
    if (v) return v;
  }
  return '';
}
const pxSize = (v) => {
  const m = /([\d.]+)\s*(px|pt)?/.exec(v || '');
  return m ? Number(m[1]) * (m[2] === 'pt' ? 4 / 3 : 1) : 0;
};
const textLen = (el) => el.textContent.replace(/\s+/g, '').length;

// The body text size: the size used by the most characters.
function baseFontSize(body, styles) {
  const ctx = { styles };
  const votes = new Map();
  for (const el of body.querySelectorAll('p, li, div')) {
    if ([...el.children].some((c) => BLOCK.has(c.tagName))) continue;
    const size = pxSize(styleProp(el, 'fontSize', ctx)) || pxSize(styleProp(el.querySelector('span') || el, 'fontSize', ctx));
    if (size) votes.set(size, (votes.get(size) || 0) + textLen(el));
  }
  let best = 0; let most = -1;
  for (const [size, n] of votes) if (n > most) { most = n; best = size; }
  return best;
}

function isMono(el, ctx) {
  for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
    if (['CODE', 'KBD', 'SAMP', 'TT', 'PRE'].includes(node.tagName)) return true;
    const family = ctx.styles.get(node)?.fontFamily;
    if (family) return MONO_FONT.test(family);
  }
  return false;
}

const hasBlockChild = (el) => [...el.children].some((c) => BLOCK.has(c.tagName));

// A paragraph set entirely in a monospace font: a line of a code block.
function isCodeLine(el, ctx) {
  if (!PARAGRAPHISH.has(el.tagName) || hasBlockChild(el) || ctx.inList || ctx.inTable) return false;
  const texts = [];
  const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.data.trim()) texts.push(walker.currentNode);
  return texts.length > 0 && texts.every((t) => isMono(t.parentElement, ctx));
}
const isEmptyLine = (el) => PARAGRAPHISH.has(el.tagName) && !el.textContent.trim() && !el.querySelector('img');

// Raw text of code: <br> and line blocks become newlines, nothing is escaped.
function codeText(el) {
  let out = '';
  const walk = (node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) out += child.data;
      else if (child.nodeType === 1) {
        if (child.tagName === 'BR') { out += '\n'; continue; }
        const block = BLOCK.has(child.tagName);
        if (block && out && !out.endsWith('\n')) out += '\n';
        walk(child);
        if (block && !out.endsWith('\n')) out += '\n';
      }
    }
  };
  walk(el);
  return out.replace(/\u00a0/g, ' ').replace(/\r\n?/g, '\n');
}

function fence(code, lang = '') {
  const longest = Math.max(0, ...(code.match(/`+/g) || []).map((s) => s.length));
  const bar = '`'.repeat(Math.max(3, longest + 1));
  return `${bar}${lang}\n${trimNewlines(code)}\n${bar}`;
}

function codeLanguage(pre) {
  const code = pre.querySelector('code');
  const cls = `${code?.className || ''} ${pre.className || ''}`;
  const lang = pre.dataset.lang || pre.dataset.language || code?.dataset.language
    || (/(?:^|\s)(?:language|lang)-([\w+#.-]+)/.exec(cls) || [])[1] || '';
  return /^(text|plain|plaintext|txt)$/i.test(lang) ? '' : lang.toLowerCase();
}

// Convert the children of a container into Markdown blocks.
function blocks(container, ctx, joiner = '\n\n') {
  const parts = [];
  let runs = [];
  let code = null;
  const flushText = () => {
    const p = paragraph(runs, ctx);
    if (p) parts.push(p);
    runs = [];
  };
  const flushCode = () => {
    if (!code) return;
    while (code.length && !code[code.length - 1].trim()) code.pop();
    if (code.length) parts.push(fence(code.join('\n')));
    code = null;
  };
  for (const node of container.childNodes) {
    if (node.nodeType === 1 && BLOCK.has(node.tagName)) {
      if (isCodeLine(node, ctx)) { flushText(); (code ||= []).push(trimNewlines(codeText(node))); continue; }
      if (code && isEmptyLine(node)) { code.push(''); continue; }
      flushText();
      flushCode();
      const b = block(node, ctx);
      if (b) parts.push(b);
    } else {
      const more = inline(node, ctx, {});
      if (code && more.some((r) => r.t !== 'br' && (r.t === 'atom' || r.s.trim()))) flushCode();
      runs.push(...more);
    }
  }
  flushText();
  flushCode();
  return parts.join(joiner);
}

// Headings and header cells are bold already; ** inside them adds nothing.
const unbold = (runs) => runs.map((r) => (r.f?.b ? { ...r, f: { ...r.f, b: false } } : r));

function block(el, ctx) {
  const tag = el.tagName;
  if (/^H[1-6]$/.test(tag)) {
    const text = paragraph(unbold(inline(el, ctx, {})), ctx, false).replace(/\n+/g, ' ');
    return text ? `${'#'.repeat(Number(tag[1]))} ${text}` : '';
  }
  if (tag === 'HR') return '---';
  if (tag === 'PRE') return fence(codeText(el), codeLanguage(el));
  if (tag === 'UL' || tag === 'OL') return list(el, ctx);
  if (tag === 'LI') return listItems([{ el, marker: '-' }], ctx);
  if (tag === 'TABLE') return table(el, ctx);
  if (tag === 'BLOCKQUOTE') {
    const inner = blocks(el, ctx);
    return inner ? inner.split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n') : '';
  }
  if (tag === 'DT') return paragraph(inline(el, ctx, { b: true }), ctx);
  if (hasBlockChild(el)) return blocks(el, ctx);
  // A paragraph: maybe a heading that only shows as a bigger font (Cocoa).
  const text = paragraph(inline(el, ctx, {}), ctx);
  if (!text || !ctx.sizeHeadings || ctx.inList || ctx.inTable || !ctx.baseSize || el.querySelector('br')) return text;
  const size = pxSize(styleProp(el, 'fontSize', ctx)) || pxSize(styleProp(el.querySelector('span,b,strong') || el, 'fontSize', ctx));
  const ratio = size / ctx.baseSize;
  if (ratio < 1.15 || textLen(el) > 150 || text.includes('\n')) return text;
  const level = ratio >= 1.75 ? 1 : ratio >= 1.4 ? 2 : 3;
  const plain = paragraph(unbold(inline(el, ctx, {})), ctx, false);
  return `${'#'.repeat(level)} ${plain}`;
}

function list(el, ctx) {
  // Cocoa puts a nested list beside the <li> it belongs to; attach it to that item.
  const items = [];
  let n = Number(el.getAttribute('start')) || 1;
  const ordered = el.tagName === 'OL';
  for (const child of el.children) {
    if (child.tagName === 'LI') items.push({ el: child, marker: ordered ? `${n++}.` : '-', nested: [] });
    else if ((child.tagName === 'UL' || child.tagName === 'OL') && items.length) items[items.length - 1].nested.push(child);
    else if (child.tagName === 'UL' || child.tagName === 'OL') items.push({ el: child, marker: '', nested: [] });
  }
  return listItems(items, ctx);
}

function listItems(items, ctx) {
  const sub = { ...ctx, inList: true, depth: ctx.depth + 1 };
  let loose = false;
  const out = items.map(({ el, marker, nested = [] }) => {
    if (!marker) return list(el, ctx);
    let task = '';
    const box = el.querySelector('input[type="checkbox"]');
    if (box && box.closest('li') === el) {
      task = box.hasAttribute('checked') || el.classList.contains('done') ? '[x] ' : '[ ] ';
      box.remove();
    }
    const paras = [...el.children].filter((c) => BLOCK.has(c.tagName) && c.tagName !== 'UL' && c.tagName !== 'OL');
    if (paras.length > 1) loose = true;
    let body = blocks(el, sub, paras.length > 1 ? '\n\n' : '\n');
    for (const n of nested) body += `\n${list(n, sub)}`;
    body = body.replace(new RegExp(`^[${BULLET_GLYPHS}][\\t ]+`), '').replace(/^\n+/, '');
    const pad = ' '.repeat(marker.length + 1);
    const lines = body.split('\n').map((l, i) => (i === 0 || !l ? l : pad + l));
    return `${marker} ${task}${lines.join('\n')}`.trimEnd();
  });
  return out.join(loose ? '\n\n' : '\n');
}

function table(el, ctx) {
  const rows = [...el.querySelectorAll('tr')].filter((tr) => tr.closest('table') === el);
  if (!rows.length) return '';
  const sub = { ...ctx, inTable: true };
  const cells = rows.map((tr, r) => [...tr.children].filter((c) => c.tagName === 'TD' || c.tagName === 'TH').map((cell) => {
    let runs = [];
    for (const node of cell.childNodes) {
      if (node.nodeType === 1 && BLOCK.has(node.tagName) && runs.length) runs.push({ t: 'br' });
      runs.push(...inline(node, sub, {}));
    }
    if (r === 0) runs = unbold(runs);
    return escapeCell(paragraph(runs, sub, false).replace(/\n/g, '<br>'));
  }));
  return gfmTable(cells).join('\n');
}

function gfmTable(rows) {
  const width = Math.max(...rows.map((r) => r.length));
  const pad = (r) => [...r, ...Array(width - r.length).fill('')];
  const line = (r) => `| ${pad(r).join(' | ')} |`;
  return [line(rows[0]), `|${' --- |'.repeat(width)}`, ...rows.slice(1).map(line)];
}
const escapeCell = (s) => s.replace(/\|/g, '\\|');

// ---------- inline content ----------
// Inline content is a list of runs: text (already escaped) or atoms (code, links,
// math), each with the emphasis it carries, plus hard line breaks. Emphasis
// markers are placed afterwards, so neighbouring bold runs merge into one.
function inline(node, ctx, f) {
  if (node.nodeType === 3) {
    const s = node.data.replace(/[\s\u00a0]+/g, ' ');
    return s ? [{ t: 'text', s: escapeText(s), f }] : [];
  }
  if (node.nodeType !== 1) return [];
  const el = node;
  const tag = el.tagName;
  if (tag === 'BR') return [{ t: 'br' }];
  if (el.classList.contains('katex') || tag === 'MATH') return [{ t: 'atom', s: math(el), f }];
  if (tag === 'IMG') {
    const src = vaultLink(el.getAttribute('src') || '', ctx);
    if (!src || /^(data|blob|file):/i.test(src)) return el.alt ? [{ t: 'text', s: escapeText(el.alt), f }] : [];
    return [{ t: 'atom', s: `![${escapeText(el.alt || '').replace(/[[\]]/g, '')}](${destination(src)})`, f }];
  }
  if (tag === 'A' && el.getAttribute('href')) return [{ t: 'atom', s: link(el, ctx), f }];
  if (tag === 'INPUT') return [];
  if ((['CODE', 'KBD', 'SAMP', 'TT'].includes(tag) || isMonoSpan(el, ctx)) && !el.closest('pre')) {
    const code = el.textContent.replace(/[\s\u00a0]+/g, ' ');
    return code.trim() ? [{ t: 'atom', s: codeSpan(code), f }] : [];
  }
  if (tag === 'SUP' || tag === 'SUB') {
    const inner = emit(children(el, ctx, {}));
    return inner ? [{ t: 'atom', s: `<${tag.toLowerCase()}>${inner}</${tag.toLowerCase()}>`, f }] : [];
  }
  const own = ctx.styles.get(el) || {};
  const next = { ...f };
  const weight = own.fontWeight;
  if ((tag === 'B' || tag === 'STRONG') && !/^(normal|[1-5]00)$/.test(weight || '')) next.b = true;
  if (/^(bold|bolder|[6-9]00)$/.test(weight || '')) next.b = true;
  if (/^(normal|[1-5]00)$/.test(weight || '') && tag !== 'B' && tag !== 'STRONG') next.b = false;
  if (['EM', 'I', 'CITE', 'VAR', 'DFN'].includes(tag) || /italic|oblique/.test(own.fontStyle || '')) next.i = true;
  if (['DEL', 'S', 'STRIKE'].includes(tag) || /line-through/.test(`${own.textDecorationLine} ${own.textDecoration}`)) next.s = true;
  if (tag === 'MARK') next.m = true;
  const runs = children(el, ctx, next);
  // A block inside inline content (a <div> in a <span>) still starts a new line.
  if (BLOCK.has(tag)) return [{ t: 'br' }, ...runs, { t: 'br' }];
  return runs;
}

function children(el, ctx, f) {
  const runs = [];
  for (const child of el.childNodes) runs.push(...inline(child, ctx, f));
  return runs;
}

// A monospace span in a paragraph that is not itself all monospace: inline code.
function isMonoSpan(el, ctx) {
  const family = ctx.styles.get(el)?.fontFamily;
  if (!family || !MONO_FONT.test(family)) return false;
  const host = el.parentElement?.closest('p, div, li, td, th, h1, h2, h3, h4, h5, h6');
  return !host || !isCodeLine(host, { ...ctx, inList: false, inTable: false }) || ctx.inList || ctx.inTable;
}

function math(el) {
  const tex = el.querySelector('annotation[encoding="application/x-tex"]')?.textContent.trim()
    || el.textContent.replace(/\s+/g, ' ').trim();
  const display = el.closest('.katex-display') || el.getAttribute('display') === 'block';
  return display ? `$$${tex}$$` : `$${tex}$`;
}

function codeSpan(code) {
  const longest = Math.max(0, ...(code.match(/`+/g) || []).map((s) => s.length));
  const tick = '`'.repeat(longest + 1);
  const pad = /^`|`$/.test(code) || (/^ | $/.test(code) && code.trim()) ? ' ' : '';
  return `${tick}${pad}${code}${pad}${tick}`;
}

// Links and images that point into this app go back to the form a note uses.
function vaultLink(href, ctx) {
  let h = href.trim();
  if (ctx.origin && h.startsWith(ctx.origin)) h = h.slice(ctx.origin.length) || '/';
  if (h.startsWith('/files/')) {
    try { return decodeURIComponent(h.slice(7)); } catch { return h.slice(7); }
  }
  return href.trim();
}

function link(el, ctx) {
  const raw = el.getAttribute('href').trim();
  const local = ctx.origin && raw.startsWith(ctx.origin) ? raw.slice(ctx.origin.length) : raw;
  const page = /^\/?#\/page\/(.+)$/.exec(local);
  const text = emit(children(el, ctx, {}));
  if (page) {
    let target;
    try { target = decodeURIComponent(page[1]); } catch { target = page[1]; }
    const label = el.textContent.trim();
    return label && label !== target ? `[[${target}|${label}]]` : `[[${target}]]`;
  }
  const href = vaultLink(raw, ctx);
  if (/^(javascript|data|vbscript):/i.test(href) || href.startsWith('#')) return text;
  const plain = el.textContent.trim();
  if (!plain || plain === href || plain === href.replace(/\/$/, '') || `mailto:${plain}` === href) {
    return /^[a-z][a-z0-9+.-]*:/i.test(href) ? `<${href}>` : href;
  }
  return `[${text}](${destination(href)})`;
}
const destination = (url) => (/[\s()<>]/.test(url) ? `<${url.replace(/[<>]/g, encodeURIComponent)}>` : url);

// Escape what Markdown (and this app's math and highlight syntax) would read as markup.
function escapeText(s) {
  return s
    .replace(/\\/g, '\\\\')
    .replace(/[*`]/g, '\\$&')
    .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\_')
    .replace(/<(?=[a-zA-Z/!?])/g, '\\<')
    .replace(/\$(?=[^\s\d])/g, '\\$')
    .replace(/~~/g, '\\~\\~')
    .replace(/==/g, '\\=\\=')
    .replace(/\[\[/g, '&#91;[')
    .replace(/&(?=#?\w+;)/g, '\\&');
}

// Turn runs into Markdown text, opening and closing emphasis only where it changes.
// Spaces at the edge of an emphasised stretch are moved outside its markers.
// (Exported for the tests: without a browser there is no HTML to make runs of.)
const MARK = { b: '**', i: '*', s: '~~', m: '==' };
export function emit(runs) {
  let out = '';
  const open = [];
  const closeTo = (want) => {
    // Close from the inside out, down to the first open mark that is not wanted.
    let keep = open.length;
    for (let k = 0; k < open.length; k++) if (!want[open[k]]) { keep = k; break; }
    if (keep === open.length) return;
    const trailing = out.slice(out.trimEnd().length);
    out = out.slice(0, out.length - trailing.length);
    while (open.length > keep) out += MARK[open.pop()];
    out += trailing;
  };
  for (const run of runs) {
    if (run.t === 'br') { closeTo({}); out = `${trimBlanks(out)}\n`; continue; }
    let s = run.s;
    if (run.t === 'text' && (!out || ' \n'.includes(out.at(-1)))) s = s.replace(/^ +/, '');
    if (!s) continue;
    const want = run.f || {};
    closeTo(want);
    const toOpen = Object.keys(MARK).filter((k) => want[k] && !open.includes(k));
    if (toOpen.length) {
      const lead = /^ */.exec(s)[0];
      out += lead;
      s = s.slice(lead.length);
      if (!s) continue;
      for (const k of toOpen) { out += MARK[k]; open.push(k); }
    }
    out += s;
  }
  closeTo({});
  return out;
}

// One paragraph: emphasis placed, lines trimmed, and anything at the start of a
// line that Markdown would read as a heading, list or quote escaped.
function paragraph(runs, ctx, escapeStarts = true) {
  const text = emit(runs).split('\n').map((l) => l.trim()).join('\n').trim();
  if (!text) return '';
  return text.split('\n').map((line) => {
    const glyph = new RegExp(`^[${BULLET_GLYPHS}][\\t ]+`).exec(line);
    if (glyph && !ctx.inList) return `- ${line.slice(glyph[0].length)}`;
    if (!escapeStarts) return line;
    if (/^(#{1,6}(\s|$)|>|[-+]\s|={2,}\s*$|-{2,}\s*$)/.test(line)) return `\\${line}`;
    return line.replace(/^(\d+)([.)])(\s)/, '$1\\$2$3');
  }).join('\n');
}

// How pages point at files and at each other: finding those pointers in a page's text,
// and writing new ones. Import and export are built on it; it only ever looks at text.
//
// A page may come from anywhere, so every pattern here works through a line once: no
// text can be written that takes it for ever.
'use strict';

const ASSETS = 'assets';
const MAX_REFS = 100000;    // in one page; what comes after them is left as it is
const MAX_ADDRESS = 4096;   // no path is longer, not even one that is all %20 and %ED%95%9C

const MARKER = /^<!-- box .*-->\s*$/;
const FENCE = /^\s{0,3}(`{3,}|~{3,})([^]*)$/;
// What a line is searched for: a run of backticks, a [[link]] or ![[embed]], the middle
// of [text](address), and an address in an HTML attribute.
const TOKEN = /`+|(!?)\[\[([^[\]]+)\]\]|\]\(|\b(?:src|href|poster)\s*=\s*(?:"([^"<>]*)"|'([^'<>]*)')/gi;
// What follows "](": an address in angle brackets, or one with no spaces and its
// parentheses in pairs, then perhaps a title. It ends where the next "](" begins.
const ADDRESS = /^[ \t]*(?:<([^<>]*)>|((?:[^\s()<>\\\]]|\](?!\()|\\.|\((?:[^\s()<>\\\]]|\](?!\()|\\.)*\))+))(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^()]*\)))?[ \t]*\)/;
const DEFINITION = /^ {0,3}\[(?!\^)[^[\]]+\]:[ \t]*(?:<([^<>]*)>|(\S+))/;

const nfc = (s) => s.normalize('NFC');
const decode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
const ENTITIES = { '&amp;': '&', '&quot;': '"', '&#39;': "'", '&lt;': '<', '&gt;': '>' };
const unescapeHtml = (s) => s.replace(/&(?:amp|quot|#39|lt|gt);/g, (e) => ENTITIES[e]);
const unescapeMarkdown = (s) => s.replace(/\\([!-/:-@[-`{-~])/g, '$1').replace(/\\/g, '/');

/** Work out "." and ".." in a path, from a starting folder. Null if it leads outside. */
function resolvePath(target, from = []) {
  const out = [...from];
  for (const part of target.split('/')) {
    if (!part || part === '.') continue;
    if (part !== '..') out.push(part);
    else if (out.length) out.pop();
    else return null;
  }
  return out.length ? out.join('/') : null;
}

// `Code` ends at the next run of just as many backticks. Nobody begins it with more than
// these; a longer run is taken for what it is, a row of backticks.
const MAX_TICKS = 16;
const CODE_END = Array.from({ length: MAX_TICKS + 1 }, (_, size) => new RegExp(`(?<!\`)\`{${size}}(?!\`)`, 'g'));

// The bar for adding text to a [[link]] on this line. In a table it must be written "\|"
// or it would end the cell; on a line that only may be a table there is no safe bar.
function barOn(line) {
  if (/^\s*(?:>\s*)*\|/.test(line)) return '\\|';
  return line.replace(/\[\[[^[\]]*\]\]/g, '').includes('|') ? '' : '|';
}

/**
 * Every place in a page's text that names a file or another page, in order:
 *
 *   { kind: 'link', … }   [[target|alias]], a link to a page
 *   { kind: 'embed', … }  ![[target|alias]], a file shown in the page
 *   { kind: 'url', … }    the address in [text](address), ![alt](address) or src="address"
 *
 * `start` and `end` go round the whole [[…]], or round just the path of an address (a
 * ?query or #fragment stays where it is). `target` is the name with any escapes undone.
 * @param {string} text
 * @param {{ code?: boolean }} [options] code: also look inside code, where nothing is a
 *   link but a name may still be worth knowing
 */
function findRefs(text, { code = false } = {}) {
  const refs = [];

  function addWiki(bang, inner, start, length, bar) {
    const cut = inner.indexOf('|');
    const escaped = cut > 0 && inner[cut - 1] === '\\';
    const target = nfc(inner.slice(0, cut < 0 ? inner.length : cut - (escaped ? 1 : 0)).trim());
    if (!target || target.length > MAX_ADDRESS) return;
    refs.push({
      kind: bang ? 'embed' : 'link', start, end: start + length, target,
      alias: cut < 0 ? null : inner.slice(cut + 1), bar: cut < 0 ? bar() : escaped ? '\\|' : '|',
    });
  }

  function addUrl(written, start, undo, more = {}) {
    if (written.length > MAX_ADDRESS) return; // most likely a whole picture, as a data: address
    const cut = written.search(/\?|(?<!&)#/); // "&#39;" is a character, not a fragment
    const part = cut < 0 ? written : written.slice(0, cut);
    const from = start + part.length - part.trimStart().length;
    const whole = part.trim();
    // /files/ and /embed/ are where the app serves the vault from.
    const address = undo(whole).replace(/^\/(?:files|embed)\//, '');
    if (!address || /^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(address)) return;
    refs.push({ kind: 'url', start: from, end: from + whole.length, target: nfc(decode(address)), stop: start + written.length, ...more });
  }

  function scan(line, at) {
    let unclosed = 0; // a bit for each length of backticks that has no end on this line
    let bar = null;
    TOKEN.lastIndex = 0;
    const defined = DEFINITION.exec(line);
    if (defined) {
      const written = defined[1] ?? defined[2];
      addUrl(written, at + defined[0].length - written.length - (defined[1] === undefined ? 0 : 1), unescapeMarkdown);
      TOKEN.lastIndex = defined[0].length;
    }
    for (let m; (m = TOKEN.exec(line)) && refs.length < MAX_REFS;) {
      const start = at + m.index;
      if (m[0][0] === '`') {
        const size = m[0].length;
        if (code || size > MAX_TICKS || unclosed & (1 << size)) continue;
        const end = CODE_END[size];
        end.lastIndex = TOKEN.lastIndex;
        if (end.test(line)) TOKEN.lastIndex = end.lastIndex; else unclosed |= 1 << size;
      } else if (m[2] !== undefined) {
        addWiki(m[1], m[2], start, m[0].length, () => (bar ??= barOn(line)));
      } else if (m[0] === '](') {
        const from = TOKEN.lastIndex;
        const found = ADDRESS.exec(line.slice(from, from + MAX_ADDRESS));
        if (!found) continue;
        const written = found[1] ?? found[2];
        const lead = found[0].length - found[0].trimStart().length + (found[1] === undefined ? 0 : 1);
        TOKEN.lastIndex = from + found[0].length;
        addUrl(written, at + from + lead, unescapeMarkdown, { close: start, after: at + TOKEN.lastIndex, bar: bar ??= barOn(line) });
      } else {
        const written = m[3] ?? m[4];
        addUrl(written, start + m[0].length - 1 - written.length, unescapeHtml);
      }
    }
  }

  let fence = null;
  const ending = /[\r\n]+/g; // blank lines mean nothing here
  for (let at = 0; refs.length < MAX_REFS;) {
    ending.lastIndex = at;
    const eol = ending.exec(text);
    const line = text.slice(at, eol ? eol.index : text.length);
    const mark = FENCE.exec(line);
    if (MARKER.test(line)) fence = null; // a new box
    else if (mark && !(mark[1][0] === '`' && mark[2].includes('`'))) {
      if (!fence) fence = mark[1];
      else if (mark[1][0] === fence[0] && mark[1].length >= fence.length && !mark[2].trim()) fence = null;
    } else if (!fence || code) scan(line, at);
    if (!eol) break;
    at = eol.index + eol[0].length;
  }
  return refs;
}

/**
 * The vault file a reference shows or opens in the app: paths start at the top of the
 * vault, and ![[pic.png]] means assets/pic.png. Null for a [[link]], which is a page.
 */
function appFile(ref) {
  if (ref.kind === 'link') return null;
  return ref.kind === 'embed' && !ref.target.includes('/') ? `${ASSETS}/${ref.target}` : resolvePath(ref.target);
}

/** A path written as an address, safe in Markdown and in an HTML attribute. */
const writeUrl = (path) => encodeURI(path).replace(/[()#?&'!*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** A link to a page. `shown` is the text to show if the link has none of its own. */
function writeLink(ref, id, shown) {
  const text = ref.alias !== null && ref.alias !== undefined ? ref.alias : shown;
  return `[[${id}${text && ref.bar ? ref.bar + text : ''}]]`;
}

/** An embed of a file in the vault, in the short form if it was written that way. */
function writeEmbed(ref, file) {
  const short = !ref.target.includes('/') && file.lastIndexOf('/') === ASSETS.length && file.startsWith(`${ASSETS}/`);
  return `![[${short ? file.slice(ASSETS.length + 1) : file}${ref.alias === null ? '' : ref.bar + ref.alias}]]`;
}

/**
 * The text of [text](address), and where its "[" is, when that is plain text: nothing
 * in it would look different inside a [[link|text]]. Null otherwise, and for pictures.
 */
function plainLabel(text, ref) {
  if (ref.close === undefined) return null;
  let open = ref.close - 1;
  while (open >= 0 && !'[]\r\n'.includes(text[open])) open -= 1;
  if (text[open] !== '[' || text[open - 1] === '!') return null;
  const label = text.slice(open + 1, ref.close);
  return !label.trim() || /[|\\`*_~<$]|==|&[\w#]/.test(label) ? null : { start: open, label };
}

/** Put new text in place of old. The edits are in order; one inside another is left out. */
function applyEdits(text, edits) {
  const out = [];
  let from = 0;
  for (const edit of edits) {
    if (edit.start < from) continue;
    out.push(text.slice(from, edit.start), edit.text);
    from = edit.end;
  }
  out.push(text.slice(from));
  return out.join('');
}

// Anything in quotes, in url( ), or after = in a tag. Only the opening quote is taken up:
// a closing one may turn out to open the next string.
const LOADED = /(["'`])(?=([^"'`\r\n]{1,300})\1)|\burl\(\s*([^"'()\s]{1,300})\s*\)|=\s*([^\s"'`<>=]{1,300})(?=[\s>])/gi;

/**
 * What an HTML, CSS or script file may load from beside itself: everything written like
 * a relative path. Most of it is not one, so look each up before believing it.
 */
function findLoaded(text) {
  const found = new Set();
  for (const m of text.matchAll(LOADED)) {
    const address = unescapeHtml(m[2] ?? m[3] ?? m[4]).replace(/[?#][^]*$/, '').trim();
    if (address && !/^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(address)) found.add(nfc(decode(address)));
  }
  return found;
}

module.exports = { findRefs, findLoaded, appFile, resolvePath, writeUrl, writeLink, writeEmbed, plainLabel, applyEdits };

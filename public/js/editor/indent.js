// Indentation of code: what a new line gets, and when a line that is being typed has to move.
// Works on plain lines of code and a language from languages.js; knows nothing of the editor.

const CLOSER = { '(': ')', '[': ']', '{': '}' };
const CHAR = /^'(?:\\(?:u\{?[\da-fA-F]+\}?|x[\da-fA-F]+|[0-7]{1,3}|.)|[^\\'])'/u;
const NO_CHAR_STRINGS = new Set(['java', 'c', 'cpp', 'csharp', 'go', 'rust', 'kotlin', 'swift', 'objectivec']);
const LONG_STRINGS = {
  python: ['"""', "'''"], java: ['"""'], kotlin: ['"""'], swift: ['"""'], csharp: ['"""'], javascript: ['`'], typescript: ['`'], go: ['`'], sql: ["'"],
};

/** The blanks a line starts with. */
export const blanks = (text) => /^[ \t]*/.exec(text)[0];
/** How wide blanks are, with a tab as four. */
export const widthOf = (lead) => [...lead].reduce((width, char) => width + (char === '\t' ? 4 - (width % 4) : 1), 0);

/**
 * Read code up to its end and say what is open there.
 *   open    the brackets still open: { char, line, ch }
 *   inside  the text that goes on over the line end: { close, line, ch, comment }, or null
 *   home    for every line, the line its statement started on: the one whose indentation counts
 *   code    every line without its comments and with "" for its strings
 */
export function readCode(lines, lang) {
  const open = [];
  const home = [];
  const code = [];
  const long = LONG_STRINGS[lang.id] || [];
  const comments = [lang.line].flat().filter(Boolean);
  let inside = null;

  lines.forEach((text, n) => {
    let out = '';
    home[n] = n;
    if (inside) home[n] = home[inside.line];
    else if (n && lang.style === 'python' && code[n - 1].endsWith('\\')) home[n] = home[n - 1];
    for (let i = 0; i < text.length;) {
      if (inside) {
        const end = closing(text, i, inside);
        if (end < 0) break;
        i = end;
        out += inside.comment ? '' : '""';
        inside = null;
        continue;
      }
      const rest = text.slice(i);
      if (comments.some((mark) => rest.startsWith(mark)) && (lang.style !== 'shell' || !i || /\s/.test(text[i - 1]))) break;
      if (lang.block && rest.startsWith(lang.block[0])) {
        inside = { close: lang.block[1], line: n, ch: i, comment: true };
        i += lang.block[0].length;
        continue;
      }
      const quote = long.find((mark) => rest.startsWith(mark));
      if (quote) {
        inside = { close: quote, line: n, ch: i, comment: false };
        i += quote.length;
        continue;
      }
      const char = text[i];
      if (char === "'" && NO_CHAR_STRINGS.has(lang.id)) {
        const literal = CHAR.exec(rest);
        i += literal ? literal[0].length : 1;
        continue;
      }
      if (char === '"' || (char === "'" && lang.style !== 'plain' && lang.style !== 'markup')) {
        const end = closing(text, i + 1, { close: char });
        out += '""';
        i = end < 0 ? text.length : end;
        continue;
      }
      if (CLOSER[char]) open.push({ char, line: n, ch: i });
      else if (')]}'.includes(char)) {
        let at = open.length - 1;
        while (at >= 0 && CLOSER[open[at].char] !== char) at -= 1;
        if (at >= 0) {
          if (open[at].line < n) home[n] = home[open[at].line];
          open.length = at;
        }
      }
      out += char;
      i += 1;
    }
    code[n] = out.trimEnd();
  });
  return { open, inside, home, code };
}

// Where the text of a string or comment ends: just after `close`, or -1.
function closing(text, from, { close, comment }) {
  for (let i = from; i < text.length; i++) {
    if (text[i] === '\\' && !comment) i += 1;
    else if (text.startsWith(close, i)) return i + close.length;
  }
  return -1;
}

// ---------- Enter ----------
/**
 * The indentation after Enter. `above` are the lines before the cursor's, `before` and `after`
 * the two halves of that line. `close` is set when a pair of brackets opens up: what stands
 * after the cursor then goes on a line of its own, with that indentation.
 * @returns {{ indent: string, close?: string }}
 */
export function newline(lang, above, before, after, unit) {
  const lead = blanks(before);
  if (!before.trim()) return { indent: lead };
  const n = above.length;
  const lines = [...above, before];
  const read = readCode(lines, lang);
  const { open, inside, home, code } = read;
  const homeLead = (line) => blanks(lines[home[line]]);

  if (inside) return insideText(inside, n, before, after, lead);
  if (lang.style === 'markup') return inMarkup(lines, before, after, lead, unit);
  if (lang.style === 'plain') return { indent: lead };

  const bracket = open.at(-1);
  if (bracket) {
    const rest = code[bracket.line].slice(codeColumn(lines[bracket.line], code[bracket.line], bracket)).trim();
    const closes = after.startsWith(CLOSER[bracket.char]);
    if (closes && bracket.line === n && !rest) return { indent: homeLead(n) + unit, close: homeLead(n) };
    if (closes && !rest) return { indent: homeLead(bracket.line) };
  }
  const styles = { python: afterPython, braces: afterBraces, sql: afterBraces, shell: afterShell, words: afterWords, yaml: afterYaml };
  return { indent: styles[lang.style]({ ...read, lines, n, after, unit, lead, homeLead, bracket, text: code[n].trim() }) };
}

// The column after a bracket in the line without strings and comments. What was replaced
// before it may have another length, so count from the end.
function codeColumn(text, code, bracket) {
  let nth = 0;
  for (let i = bracket.ch; i < text.length; i++) if (text[i] === bracket.char) nth += 1;
  let at = code.length;
  while (nth > 0 && at > 0) { at = code.lastIndexOf(bracket.char, at - 1); nth -= 1; }
  return Math.max(0, at) + 1;
}

// In a string or comment a line starts like the one above; /** goes on with a star.
function insideText(inside, n, before, after, lead) {
  const { close, comment, line, ch } = inside;
  const opening = line === n ? before.slice(ch).trim() : '';
  if (comment && close === '*/') {
    const star = opening.startsWith('/**') ? ' * ' : !opening && /^\s*\*/.test(before) ? '* ' : '';
    return after.startsWith(close) && star ? { indent: lead + star, close: `${lead}${opening ? ' ' : ''}` } : { indent: lead + star };
  }
  if (opening === close && after.startsWith(close)) return { indent: lead, close: lead };
  return { indent: lead };
}

// ---------- Python ----------
const OPENS_BLOCK = /^(?:async|class|def|elif|else|except|finally|for|if|match|case|try|while|with)\b/;

function afterPython({ code, home, lines, n, unit, homeLead, bracket, text }) {
  if (bracket) {
    // Further lines in brackets follow the one above, else what is after the bracket.
    if (bracket.line < n && lines[n].trim() && home[n] === n) return blanks(lines[n]);
    const line = lines[bracket.line];
    const rest = line.slice(bracket.ch + 1);
    if (!rest.trim() || /^\s*#/.test(rest)) return homeLead(bracket.line) + unit;
    return blanks(line) + line.slice(blanks(line).length, bracket.ch + 1).replace(/[^\t]/g, ' ') + blanks(rest);
  }
  const base = homeLead(n);
  const first = code[home[n]].trim();
  if (text.endsWith('\\')) return home[n] === n ? base + unit : blanks(lines[n]);
  if (text.endsWith(':') && OPENS_BLOCK.test(first)) return base + unit;
  if (/^(?:return|pass|break|continue|raise)\b/.test(first)) return outer(lines, home[n], base);
  return base;
}

// The indentation of the block around line `n`, whose own is `base`.
function outer(lines, n, base) {
  for (let i = n - 1; i >= 0; i--) {
    if (lines[i].trim() && widthOf(blanks(lines[i])) < widthOf(base)) return blanks(lines[i]);
  }
  return '';
}

// What each of these words belongs to.
const PARTNERS = {
  else: /^(?:if|elif|for|while|except|async for)\b/, elif: /^(?:if|elif)\b/,
  except: /^(?:try|except)\b/, finally: /^(?:try|except|else)\b/,
};

function pythonPartner(read, lines, word) {
  let limit = widthOf(blanks(lines.at(-1)));
  for (let i = lines.length - 2; i >= 0; i--) {
    const text = read.code[i].trim();
    if (!text || read.home[i] !== i) continue;
    const width = widthOf(blanks(lines[i]));
    if (width > limit) continue;
    if (word === 'case') {
      if (/^case\b/.test(text)) return blanks(lines[i]);
      if (/^match\b/.test(text)) return null; // the first one is where it should be
    } else if (PARTNERS[word].test(text)) return blanks(lines[i]);
    if (/^(?:def|class)\b/.test(text)) return null;
    limit = width - 1;
  }
  return null;
}

// ---------- languages with curly brackets ----------
const LABEL = /^(?:case\b.*|default\s*):$/;
// A statement that goes on in the next line: "if (x)", "else", "const f = (x) =>".
const UNFINISHED = /^(?:\}?\s*else\s+)?(?:if|for|while|foreach)\b.*\)$|^(?:\}\s*)?else$|^do$|=>$|[^=!<>]=$/;

function afterBraces({ code, lines, n, unit, homeLead, bracket, text }) {
  const base = homeLead(n);
  if (bracket?.line === n || LABEL.test(text) || UNFINISHED.test(text)) return base + unit;
  let above = n - 1;
  while (above >= 0 && !code[above].trim()) above -= 1;
  if (above >= 0 && UNFINISHED.test(code[above].trim()) && widthOf(blanks(lines[above])) < widthOf(base)) return homeLead(above);
  if (/^(?:break|continue|return|throw|goto|fallthrough)\b/.test(text)) {
    const label = labelAbove(lines, code, n, bracket, widthOf(base));
    if (label !== null) return label;
  }
  return base;
}

// The indentation of the "case" that a line belongs to, or null.
function labelAbove(lines, code, n, bracket, width) {
  for (let i = n - 1; i > (bracket ? bracket.line : -1); i--) {
    if (!code[i].trim() || widthOf(blanks(lines[i])) >= width) continue;
    return LABEL.test(code[i].trim()) ? blanks(lines[i]) : null;
  }
  return null;
}

// ---------- shell, Lua, Ruby, YAML ----------
function afterShell({ homeLead, n, unit, text }) {
  const base = homeLead(n);
  if (/(?:\b(?:then|do|else|in)|[{(])$/.test(text) || /^[^()\s][^()]*\)$/.test(text)) return base + unit;
  if (/;;$/.test(text)) return base.slice(0, Math.max(0, base.length - unit.length));
  return base;
}

const WORDS = {
  ruby: {
    opens: /^(?:def|class|module|if|unless|while|until|case|begin|for|else|elsif|when|rescue|ensure|in)\b(?!.*\bend$)|\bdo(?:\s*\|[^|]*\|)?$/,
    starts: /^(?:def|class|module|if|unless|while|until|case|begin|for)\b|\bdo(?:\s*\|[^|]*\|)?$/, ends: /\bend\b/,
    closes: /^(?:end|else|elsif|when|rescue|ensure)$/,
  },
  lua: {
    opens: /(?:\bfunction\b.*\)|\b(?:then|do|repeat|else))$/,
    starts: /(?:\bfunction\b.*\)|\b(?:then|do|repeat))$/, ends: /\b(?:end|until)\b/,
    closes: /^(?:end|else|elseif|until)$/,
  },
  bash: {
    starts: /^(?:if|for|while|until|select|case)\b|[{(]$/, ends: /(?:^|[;\s])(?:fi|done|esac)\b|^[})]/,
    closes: /^(?:fi|done|esac|else|elif)$/,
  },
};

function afterWords({ homeLead, n, unit, text, bracket, lang }) {
  const opens = bracket?.line === n || WORDS.ruby.opens.test(text) || WORDS.lua.opens.test(text);
  return homeLead(n) + (opens ? unit : '');
}

// The line that "end", "fi" or "else" belongs to.
function wordPartner(read, lines, words) {
  let deep = 0;
  for (let i = lines.length - 2; i >= 0; i--) {
    const text = read.code[i].trim();
    const starts = words.starts.test(text);
    const ends = words.ends.test(text);
    if (ends && !starts) deep += 1;
    else if (starts && !ends) {
      if (!deep) return blanks(lines[i]);
      deep -= 1;
    }
  }
  return null;
}

function afterYaml({ lines, n, unit }) {
  const text = lines[n].replace(/(^|\s)#.*$/, '$1').trimEnd();
  const [, lead, dashes] = /^(\s*)((?:-\s+)*)/.exec(text);
  const inner = lead + ' '.repeat(dashes.length);
  if (/:\s*(?:[|>][+-]?\d?)?$/.test(text)) return inner + unit;
  return /^[^\s"'#][^:]*:\s/.test(text.slice(lead.length + dashes.length)) ? inner : lead;
}

// ---------- HTML ----------
const VOID = /^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/i;
const TAG = /<(\/?)([a-zA-Z][\w:-]*)(?:"[^"]*"|'[^']*'|[^'">])*?(\/?)>/g;

// The tags still open at the end of these lines: { name, line }.
function openTags(lines) {
  const open = [];
  lines.forEach((text, line) => {
    for (const [, slash, name, self] of text.matchAll(TAG)) {
      if (slash) {
        const at = open.findLastIndex((tag) => tag.name === name);
        if (at >= 0) open.length = at;
      } else if (!self && !VOID.test(name)) open.push({ name, line });
    }
  });
  return open;
}

function inMarkup(lines, before, after, lead, unit) {
  const tag = openTags(lines).at(-1);
  if (tag?.line !== lines.length - 1) return { indent: lead };
  const closes = after.startsWith(`</${tag.name}`);
  return closes && before.endsWith('>') ? { indent: lead + unit, close: lead } : { indent: lead + unit };
}

// ---------- a line that has to move while it is typed ----------
/**
 * The indentation the last of these lines should have, now that it begins with "else:", a
 * closing bracket or the like; null when there is nothing to say. `typed` is the character
 * just typed, "\n" for Enter. `line` is the last line up to the cursor.
 */
export function reindent(lang, above, line, typed) {
  const text = line.trim();
  const lines = [...above, line];
  const read = () => readCode(above, lang);
  if (')]}'.includes(typed) && text === typed && !['plain', 'markup', 'yaml'].includes(lang.style)) {
    const now = read();
    const bracket = now.open.at(-1);
    if (now.inside || !bracket || CLOSER[bracket.char] !== typed) return null;
    const lead = blanks(above[now.home[bracket.line]]);
    // In Python the bracket may also line up with what follows the opening one.
    const rest = above[bracket.line].slice(bracket.ch + 1).trim();
    return lang.style === 'python' && rest && !rest.startsWith('#') ? null : lead;
  }
  if (lang.style === 'python') {
    const word = /^(else|finally|except|elif|case)\b/.exec(text)?.[1];
    if (!word) return null;
    const ready = {
      else: /^else\s*:$/, finally: /^finally\s*:$/, except: /^except(?:\s*:|\*)?$/, elif: /^elif\(?$/, case: /^case$/,
    }[word];
    if (!ready.test(text) || (/^(?:except|elif|case)$/.test(text) && typed !== ' ')) return null;
    const now = readCode(lines, lang);
    return now.inside || now.home.at(-1) !== lines.length - 1 ? null : pythonPartner(now, lines, word);
  }
  if (lang.style === 'braces' && typed === ':' && LABEL.test(text)) {
    const now = read();
    const bracket = now.open.at(-1);
    if (now.inside || bracket?.char !== '{') return null;
    for (let i = above.length - 1; i > bracket.line; i--) {
      if (LABEL.test(now.code[i].trim())) return blanks(above[i]);
    }
    return null;
  }
  const words = WORDS[lang.id];
  if (words?.closes.test(text.replace(/;$/, '')) && (typed === ' ' || typed === ';' || typed === '\n')) {
    return wordPartner(readCode(lines, lang), lines, words);
  }
  if (lang.style === 'markup' && typed === '>') {
    const name = /^<\/([a-zA-Z][\w:-]*)>$/.exec(text)?.[1];
    const tag = name && openTags(above).findLast((t) => t.name === name);
    return tag ? blanks(above[tag.line]) : null;
  }
  return null;
}

// ---------- how far one level goes ----------
/** One level of indentation in this code: what it uses itself, or else the language's custom. */
export function unitOf(lang, lines) {
  const steps = new Map();
  let before = null;
  for (const text of lines) {
    if (!text.trim()) continue;
    const lead = blanks(text);
    if (before !== null && lead.length > before.lead.length && lead.startsWith(before.lead) && /[:{([>]$|(?:then|do|else)$/.test(before.text)) {
      const step = lead.slice(before.lead.length);
      if (step === '\t' || /^ {2,8}$/.test(step)) steps.set(step, (steps.get(step) || 0) + 1);
    }
    before = { lead, text: text.replace(/\s*(?:#|\/\/).*$/, '').trimEnd() };
  }
  const [most] = [...steps].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length);
  return most ? most[0] : lang.unit;
}

// ---------- pasting ----------
/** Give copied lines the indentation `lead`, keeping how they stand to one another. */
export function fit(lines, lead) {
  const first = blanks(lines[0]);
  const below = lines.slice(1).filter((line) => line.trim()).map(blanks);
  const least = below.reduce((a, b) => (b.length < a.length ? b : a), below[0] ?? first);
  let common = least.length < first.length ? least : first;
  // Copied from the middle of its first line, that line lacks its blanks: the others tell
  // how many. Below "def f():" they stand one level deeper than it.
  if (!first && least) common = /[:{([]\s*(?:(?:#|\/\/).*)?$/.test(lines[0]) ? least.slice(4) : least;
  return lines.map((line, i) => {
    if (!line.trim()) return i === lines.length - 1 ? lead : '';
    return lead + (line.startsWith(common) ? line.slice(common.length) : line.trimStart());
  });
}

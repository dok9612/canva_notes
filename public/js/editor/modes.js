// Tokenizers for the other languages, all built from one: a description of a language's
// words, strings and comments goes in, a mode for StreamLanguage comes out. JavaScript,
// TypeScript, HTML and CSS have real parsers (syntax.js) and are not in here.

const words = (text) => new Set(text.trim().split(/\s+/));
const NUMBER = /^(?:0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*(?:\.\d[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d+)?)(?:[uUlLfFdDmMn]+|[iuf](?:8|16|32|64|128|size))?/;
const NAME = /^[\p{L}_$][\p{L}\p{N}_$]*/u;

/**
 * @param {object} lang
 *   keywords, types, atoms, builtins: Set of words
 *   define:   Set of the keywords after which a name is being defined
 *   line:     what starts a comment to the end of the line; block: [open, close]; nested: may hold others
 *   strings:  [[opening RegExp, closing string, { raw, lines, inner }]]: raw has no backslash escapes,
 *             lines goes on over line ends, inner is a RegExp for what is filled in ("${name}")
 *   char:     RegExp of a character literal, for languages where ' is not a string
 *   meta:     RegExp for annotations, attributes and preprocessor lines
 *   anyCase:  keywords may be written in capitals
 *   typed:    a name between a type and a bracket is being defined: "int main("
 *   receiver: so is the one after "func (s *Stack)"
 *   name:     RegExp of a name, where the usual one will not do
 */
function mode(lang) {
  const none = new Set();
  const { keywords, types = none, atoms = none, builtins = none, define = none, strings = [], block } = lang;
  const name = lang.name || NAME;

  function comment(stream, state) {
    while (!stream.eol()) {
      if (stream.match(block[1])) { state.comment -= 1; if (!state.comment) break; }
      else if (lang.nested && stream.match(block[0])) state.comment += 1;
      else stream.next();
    }
    return 'blockComment';
  }

  function string(stream, state) {
    const { close, raw, inner } = state.string;
    let read = false;
    while (!stream.eol()) {
      if (inner && stream.match(inner, false)) {
        if (read) return 'string';
        stream.match(inner);
        return 'variableName.special';
      }
      if (stream.match(close)) { state.string = null; return 'string'; }
      if (!raw && stream.peek() === '\\') {
        if (read) return 'string';
        stream.next();
        if (!stream.match(/^(?:x[\da-fA-F]+|u\{?[\da-fA-F]+\}?|[0-7]{1,3})/)) stream.next();
        return 'escape';
      }
      stream.next();
      read = true;
    }
    if (!state.string.lines && !stream.string.endsWith('\\')) state.string = null;
    return 'string';
  }

  return {
    startState: () => ({ comment: 0, string: null, define: false, dot: false, type: false, receiver: false }),
    copyState: (state) => ({ ...state }),
    token(stream, state) {
      if (state.comment) return comment(stream, state);
      if (state.string) return string(stream, state);
      const first = !stream.string.slice(0, stream.pos).trim();
      if (stream.eatSpace()) return null;
      const { define: defining, dot, type } = state;
      state.define = false;
      state.dot = false;
      state.type = false;

      if (lang.line && [lang.line].flat().some((mark) => stream.match(mark, false))) { stream.skipToEnd(); return 'lineComment'; }
      if (block && stream.match(block[0])) { state.comment = 1; return comment(stream, state); }
      if (lang.meta && stream.match(lang.meta(first))) return 'meta';
      if (lang.char && stream.match(lang.char)) return 'string';
      for (const [open, close, more] of strings) {
        const m = stream.match(open);
        if (!m) continue;
        state.string = { close: typeof close === 'function' ? close(m) : close, ...more };
        return stream.eol() ? string(stream, state) : 'string';
      }
      if (stream.match(NUMBER)) return 'number';

      const word = stream.match(name)?.[0];
      if (word) {
        const key = lang.anyCase ? word.toLowerCase() : word;
        if (dot) return 'propertyName';
        if (atoms.has(key)) return 'atom';
        if (keywords.has(key)) { state.define = define.has(key); return 'keyword'; }
        if (types.has(key)) { state.type = true; return 'typeName'; }
        if (defining || (lang.typed && type && stream.match(/^\s*\(/, false))) {
          return /^[A-Z]/.test(word) && !stream.match(/^\s*\(/, false) ? 'className.definition' : 'variableName.function.definition';
        }
        if (builtins.has(key)) return 'variableName.standard';
        if (lang.macro && stream.match(/^!(?=[([{ ])/)) return 'variableName.standard';
        state.type = !lang.anyCase && /^[A-Z]\w*[a-z]/.test(word);
        return state.type ? 'typeName' : 'variableName';
      }
      const char = stream.next();
      state.dot = char === '.' && Boolean(stream.match(name, false));
      state.type = type && '*&<>[],?'.includes(char);
      if (lang.receiver && char === '(' && defining) state.receiver = true;
      if (char === ')' && state.receiver) { state.receiver = false; state.define = true; }
      return null;
    },
    blankLine(state) { if (state.string && !state.string.lines) state.string = null; },
  };
}

const DOUBLE = [/^"/, '"'];
const CHAR = /^'(?:\\(?:u\{?[\da-fA-F]+\}?|x[\da-fA-F]+|[0-7]{1,3}|.)|[^\\'])'/u;
const C_WORDS = `auto break case const continue default do else enum extern for goto if inline register restrict return
  sizeof static struct switch typedef union volatile while`;
const C_TYPES = `char double float int long short signed unsigned void bool size_t ssize_t ptrdiff_t wchar_t int8_t int16_t
  int32_t int64_t uint8_t uint16_t uint32_t uint64_t intptr_t uintptr_t FILE`;
const preprocessor = (first) => (first ? /^#\s*\w+(?:\s*<[^>]*>)?/ : /^(?!)/);
const annotation = () => /^@[\w.]+/;

const DESCRIPTIONS = {
  java: {
    typed: true,
    keywords: words(`abstract assert break case catch class const continue default do else enum exports extends final finally
      for goto if implements import instanceof interface module native new non-sealed package permits private protected
      public record requires return sealed static strictfp super switch synchronized this throw throws transient try var
      volatile while yield`),
    types: words('boolean byte char double float int long short void'),
    atoms: words('true false null'), define: words('class enum interface record'),
    line: '//', block: ['/*', '*/'], strings: [[/^"""/, '"""', { lines: true }], DOUBLE], char: CHAR, meta: annotation,
  },
  c: {
    typed: true,
    keywords: words(C_WORDS), types: words(C_TYPES), atoms: words('NULL true false'), define: words('struct enum union'),
    line: '//', block: ['/*', '*/'], strings: [[/^(?:u8|[uUL])?"/, '"']], char: CHAR, meta: preprocessor,
  },
  cpp: {
    typed: true,
    keywords: words(`${C_WORDS} alignas alignof and and_eq asm bitand bitor catch class co_await co_return co_yield compl
      concept consteval constexpr constinit const_cast decltype delete dynamic_cast explicit export final friend mutable
      namespace new noexcept not not_eq operator or or_eq override private protected public reinterpret_cast requires
      static_assert static_cast template this thread_local throw try typeid typename using virtual xor xor_eq`),
    types: words(`${C_TYPES} string vector map set unordered_map unordered_set multiset multimap pair tuple array deque
      queue stack priority_queue list bitset optional variant string_view unique_ptr shared_ptr function char8_t char16_t
      char32_t`),
    atoms: words('true false nullptr NULL'), define: words('class struct enum union namespace concept'),
    builtins: words('std cout cin cerr endl'),
    line: '//', block: ['/*', '*/'], char: CHAR, meta: preprocessor,
    strings: [[/^(?:u8|[uUL])?R"([^\s()\\]{0,16})\(/, (m) => `)${m[1]}"`, { raw: true, lines: true }], [/^(?:u8|[uUL])?"/, '"']],
  },
  csharp: {
    typed: true,
    keywords: words(`abstract add as async await base break case catch checked class const continue default delegate do else
      enum event explicit extern finally fixed for foreach from get global goto group if implicit in init interface
      internal into is join let lock namespace new nameof not on operator orderby out override params partial private
      protected public readonly record ref remove required return sealed select set sizeof stackalloc static struct
      switch this throw try typeof unchecked unsafe using value var virtual volatile when where while with yield and or`),
    types: words('bool byte char decimal double dynamic float int long nint nuint object sbyte short string uint ulong ushort void'),
    atoms: words('true false null'), define: words('class enum interface record struct namespace'),
    line: '//', block: ['/*', '*/'], char: CHAR, meta: preprocessor,
    strings: [
      [/^\$*"""/, '"""', { raw: true, lines: true }], [/^(?:\$@|@\$)"/, '"', { raw: true, lines: true, inner: /^\{(?!\{)[^{}"]*\}/ }],
      [/^@"/, '"', { raw: true, lines: true }], [/^\$"/, '"', { inner: /^\{(?!\{)[^{}"]*\}/ }], DOUBLE,
    ],
  },
  go: {
    receiver: true,
    keywords: words(`break case chan const continue default defer else fallthrough for func go goto if import interface map
      package range return select struct switch type var`),
    types: words(`any bool byte comparable complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string
      uint uint8 uint16 uint32 uint64 uintptr`),
    atoms: words('true false nil iota'), define: words('func type'),
    builtins: words('append cap clear close complex copy delete imag len make max min new panic print println real recover'),
    line: '//', block: ['/*', '*/'], strings: [[/^`/, '`', { raw: true, lines: true }], DOUBLE], char: CHAR,
  },
  rust: {
    keywords: words(`as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move
      mut pub ref return self static struct super trait type union unsafe use where while yield`),
    types: words(`bool char f32 f64 i8 i16 i32 i64 i128 isize str u8 u16 u32 u64 u128 usize Self String Vec Option Result Box
      Rc Arc RefCell Cell HashMap HashSet BTreeMap BTreeSet VecDeque BinaryHeap`),
    atoms: words('true false None Some Ok Err'), define: words('fn struct enum trait type mod union'), macro: true,
    line: '//', block: ['/*', '*/'], nested: true, char: CHAR, meta: () => /^(?:#!?\[[^\]]*\]|'[a-z_]\w*\b(?!'))/,
    strings: [[/^b?r(#*)"/, (m) => `"${m[1]}`, { raw: true, lines: true }], [/^b?"/, '"', { lines: true }]],
  },
  kotlin: {
    keywords: words(`abstract actual annotation as break by catch class companion const constructor continue crossinline data
      do else enum expect external final finally for fun get if import in infix init inline inner interface internal is
      lateinit noinline object open operator out override package private protected public reified return sealed set super
      suspend tailrec this throw try typealias val value var vararg when where while`),
    types: words('Any Boolean Byte Char Double Float Int Long Nothing Short String Unit'),
    atoms: words('true false null'), define: words('fun class interface object typealias'),
    builtins: words('println print listOf mutableListOf mapOf mutableMapOf setOf mutableSetOf arrayOf require check error repeat'),
    line: '//', block: ['/*', '*/'], nested: true, char: CHAR, meta: annotation,
    strings: [[/^"""/, '"""', { raw: true, lines: true, inner: /^\$(?:\w+|\{[^}]*\})/ }], [/^"/, '"', { inner: /^\$(?:[A-Za-z_]\w*|\{[^}]*\})/ }]],
  },
  swift: {
    keywords: words(`actor any as associatedtype async await borrowing break case catch class consuming continue convenience
      default defer deinit do dynamic else enum extension fallthrough fileprivate final for func get guard if import in
      indirect infix init inout internal is isolated lazy let macro mutating nonisolated nonmutating open operator optional
      override postfix precedencegroup prefix private protocol public repeat required rethrows return self set some static
      struct subscript super switch throw throws try typealias unowned var weak where while`),
    types: words('Any AnyObject Array Bool Character Dictionary Double Float Int Int32 Int64 Never Optional Set String UInt Void Self'),
    atoms: words('true false nil'), define: words('func class struct enum protocol extension actor typealias'),
    builtins: words('print min max abs zip stride fatalError precondition assert'),
    line: '//', block: ['/*', '*/'], nested: true, meta: () => /^(?:@\w+|#\w+)/,
    strings: [[/^"""/, '"""', { lines: true, inner: /^\\\([^()]*(?:\([^()]*\)[^()]*)*\)/ }], [/^"/, '"', { inner: /^\\\([^()]*(?:\([^()]*\)[^()]*)*\)/ }]],
  },
  sql: {
    anyCase: true,
    keywords: words(`add all alter and any as asc autoincrement auto_increment begin between by cascade case check collate
      column commit constraint create cross current database default delete desc distinct do drop each else end escape
      except exists explain filter first following for foreign from full function grant group having if ignore ilike in
      index inner insert intersect into is isnull join key last lateral left like limit materialized natural no not
      notnull nothing nulls of offset on or order outer over partition preceding primary procedure range recursive
      references rename replace returning returns revoke right rollback row rows select set show table temporary then
      to transaction trigger truncate unbounded union unique update use using values view when where window with`),
    types: words(`bigint binary bit blob bool boolean char date datetime decimal double enum float int integer interval json
      jsonb mediumint money numeric real serial smallint text time timestamp timestamptz tinyint uuid varbinary varchar year`),
    atoms: words('true false null'),
    builtins: words(`abs avg cast ceil coalesce concat count current_date current_timestamp date_add date_diff datediff
      date_format date_part date_sub date_trunc dense_rank extract first_value floor group_concat ifnull iif lag
      last_value lead least greatest length lower ltrim max min mod now ntile nullif percent_rank power rank round
      row_number rtrim sqrt string_agg substr substring sum to_char trim upper`),
    line: ['--', '#'], block: ['/*', '*/'], strings: [[/^'/, "'", { raw: true, lines: true }], [/^"/, '"', { raw: true }], [/^`/, '`', { raw: true }]],
  },
};

// ---------- languages with a shape of their own ----------
const SHELL_WORDS = words('if then elif else fi for in do done while until case esac function select time coproc return exit break continue local export readonly declare typeset shift eval exec set unset trap source');
const SHELL_COMMANDS = words(`alias awk basename brew bun cargo cat cd chmod chown cp curl cut date deno df diff dig dirname docker du
  echo env false file find git go grep gunzip gzip head jq kill kubectl less ln ls make mkdir mktemp mv node npm npx open
  pip pip3 pnpm printf ps pwd python python3 read realpath rm rmdir rsync ruby scp sed seq sh sleep sort ssh stat sudo tail
  tar tee test touch tr true uname uniq unzip uv wait wc wget which xargs yarn zip`);

const shell = {
  startState: () => ({ quote: '', heredoc: '', wait: '', command: true }),
  copyState: (state) => ({ ...state }),
  token(stream, state) {
    if (state.heredoc) {
      if (stream.sol() && stream.string.trim() === state.heredoc) { stream.skipToEnd(); state.heredoc = ''; return 'keyword'; }
      if (stream.match(/^\$(?:\w+|\{[^}]*\})/)) return 'variableName.special';
      stream.next();
      stream.match(/^[^$]+/);
      return 'string';
    }
    if (state.quote) {
      const { quote } = state;
      while (!stream.eol()) {
        if (stream.peek() === quote) { stream.next(); state.quote = ''; return 'string'; }
        if (quote === '"' && stream.match(/^\$(?:\w+|\{[^}]*\}|[?@#*!$])/, false)) {
          if (stream.pos > stream.start) return 'string';
          stream.match(/^\$(?:\w+|\{[^}]*\}|[?@#*!$])/);
          return 'variableName.special';
        }
        if (quote === '"' && stream.peek() === '\\') stream.next();
        stream.next();
      }
      return 'string';
    }
    if (stream.sol()) state.command = true;
    if (stream.eatSpace()) return null;
    const { command } = state;
    if (stream.peek() === '#' && (stream.pos === 0 || /[\s;]/.test(stream.string[stream.pos - 1]))) { stream.skipToEnd(); return 'lineComment'; }
    if (command && stream.match(/^[$%>]\s/)) return 'meta'; // a prompt, as in console listings
    const here = stream.match(/^<<-?\s*(['"]?)([A-Za-z_]\w*)\1/);
    if (here) { state.wait = here[2]; return 'keyword'; }
    if (stream.match(/^\$(?:\w+|\{[^}]*\}|[?@#*!$])/)) { state.command = false; return 'variableName.special'; }
    if (/['"`]/.test(stream.peek())) { state.quote = stream.next(); state.command = false; return 'string'; }
    if (command && stream.match(/^[A-Za-z_]\w*(?=\+?=)/)) return 'variableName.definition';
    if (stream.match(/^--?[A-Za-z][\w-]*/)) return 'attributeName';
    if (stream.match(/^\d+(?![\w.])/)) return 'number';
    const word = stream.match(/^[A-Za-z_][\w.-]*/)?.[0];
    if (word) {
      const next = command && /^\s*\(\)/.test(stream.string.slice(stream.pos));
      state.command = SHELL_WORDS.has(word) && /^(?:if|then|elif|else|do|while|until|time|exec|eval)$/.test(word);
      if (SHELL_WORDS.has(word) && (command || word === 'in' || word === 'do')) return 'keyword';
      if (next) return 'variableName.function.definition';
      if (command && SHELL_COMMANDS.has(word)) return 'variableName.standard';
      state.command = false;
      return 'variableName';
    }
    const char = stream.next();
    if (char === '\\') stream.next();
    state.command = '|&;(`{!'.includes(char) ? true : state.command && char === '[';
    return null;
  },
  blankLine() {},
};
// What follows "<<END" is text from the next line on.
const readShell = shell.token;
shell.token = (stream, state) => {
  const style = readShell(stream, state);
  if (stream.eol() && state.wait) { state.heredoc = state.wait; state.wait = ''; }
  return style;
};

const json = {
  startState: () => ({ comment: false }),
  copyState: (state) => ({ ...state }),
  token(stream, state) {
    if (state.comment) {
      if (stream.match(/^.*?\*\//)) state.comment = false; else stream.skipToEnd();
      return 'blockComment';
    }
    if (stream.eatSpace()) return null;
    if (stream.match('//')) { stream.skipToEnd(); return 'lineComment'; }
    if (stream.match('/*')) { state.comment = true; return 'blockComment'; }
    if (stream.match(/^"(?:[^"\\]|\\.)*"?/)) return stream.match(/^\s*:/, false) ? 'propertyName.definition' : 'string';
    if (stream.match(/^'(?:[^'\\]|\\.)*'?/)) return stream.match(/^\s*:/, false) ? 'propertyName.definition' : 'string';
    if (stream.match(/^-?(?:0x[\da-f]+|\d+(?:\.\d+)?(?:e[+-]?\d+)?)/i)) return 'number';
    if (stream.match(/^(?:true|false|null)\b/)) return 'atom';
    if (stream.match(/^[\w$]+/)) return 'propertyName.definition';
    stream.next();
    return null;
  },
};

const yaml = {
  startState: () => ({ block: -1, quote: '', value: false }),
  copyState: (state) => ({ ...state }),
  token(stream, state) {
    const { string } = stream;
    if (stream.sol()) {
      state.value = false;
      // The text under "key: |" goes on for as long as it is indented.
      if (state.block >= 0) {
        if (string.trim() && string.search(/\S/) > state.block) { stream.skipToEnd(); return 'string'; }
        state.block = -1;
      }
    }
    if (state.quote) {
      while (!stream.eol()) { const c = stream.next(); if (c === '\\' && state.quote === '"') stream.next(); else if (c === state.quote) { state.quote = ''; break; } }
      return 'string';
    }
    if (stream.eatSpace()) return null;
    if (stream.peek() === '#' && (!stream.pos || /\s/.test(string[stream.pos - 1]))) { stream.skipToEnd(); return 'lineComment'; }
    if (stream.match(/^(?:---|\.\.\.)\s*$/)) return 'meta';
    // Every word of a line is asked whether a key begins there, so a key may only be so long.
    if (!state.value && stream.match(/^(?:"[^"]*"|'[^']*'|[^\s#&*!|>{}[\],:'"-][^#{}[\],:]{0,200}?|-?[\w./-]+)(?=\s{0,20}:(?:\s|$))/)) return 'propertyName.definition';
    if (/^[|>][+-]?\d?\s*(?:#.*)?$/.test(string.slice(stream.pos))) { stream.skipToEnd(); state.block = string.search(/\S/); return 'keyword'; }
    if (/['"]/.test(stream.peek())) { state.quote = stream.next(); return 'string'; }
    if (stream.match(/^[&*][\w-]+/) || stream.match(/^!+\S*/)) return 'meta';
    if (stream.match(/^(?:true|false|null|yes|no|on|off|~)(?=\s*(?:$|[,#\]}]))/i)) return 'atom';
    if (stream.match(/^[+-]?(?:\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?|0x[\da-f]+)(?=\s*(?:$|[,#\]}]))/i)) return 'number';
    if (stream.match(/^[{}[\],]/)) { state.value = false; return null; }
    if (stream.match(/^-(?=\s|$)/)) return null;
    if (stream.eat(':')) { state.value = true; return null; }
    stream.match(/^[^\s#,\]}]+/) || stream.next();
    return 'string';
  },
  blankLine() {},
};

/** Modes by language id. */
export const modes = {
  ...Object.fromEntries(Object.entries(DESCRIPTIONS).map(([id, lang]) => [id, { name: id, ...mode(lang) }])),
  bash: { name: 'bash', ...shell },
  json: { name: 'json', ...json },
  yaml: { name: 'yaml', ...yaml },
};

/** The words completion offers for these languages. */
export const wordsOf = Object.fromEntries(Object.entries(DESCRIPTIONS).map(([id, lang]) => [id, {
  keyword: [...lang.keywords], type: [...(lang.types || [])], constant: [...(lang.atoms || [])], function: [...(lang.builtins || [])],
}]));
wordsOf.bash = { keyword: [...SHELL_WORDS], function: [...SHELL_COMMANDS], type: [], constant: [] };

// Python: a tokenizer that reads one line at a time (for StreamLanguage), and its words.
// Strings are the interesting part: prefixes, triple quotes over several lines, and
// f-strings, whose {expressions} are Python again, with strings of their own inside.

const words = (text) => new Set(text.trim().split(/\s+/));

export const KEYWORDS = words(`and as assert async await break class continue def del elif else except finally for
  from global if import in is lambda nonlocal not or pass raise return try while with yield`);
export const LITERALS = words('True False None');
export const BUILTINS = words(`abs aiter all anext any ascii bin bool breakpoint bytearray bytes callable chr classmethod
  compile complex delattr dict dir divmod enumerate eval exec filter float format frozenset getattr globals hasattr
  hash help hex id input int isinstance issubclass iter len list locals map max memoryview min next object oct open
  ord pow print property range repr reversed round set setattr slice sorted staticmethod str sum super tuple type
  vars zip __import__ Ellipsis NotImplemented`);
export const EXCEPTIONS = words(`BaseException Exception ArithmeticError AssertionError AttributeError EOFError
  FileExistsError FileNotFoundError ImportError IndexError InterruptedError KeyError KeyboardInterrupt LookupError
  MemoryError ModuleNotFoundError NameError NotImplementedError OSError OverflowError PermissionError RecursionError
  RuntimeError StopAsyncIteration StopIteration SyntaxError SystemExit TimeoutError TypeError UnicodeDecodeError
  UnicodeEncodeError UnicodeError ValueError ZeroDivisionError DeprecationWarning UserWarning Warning`);

const NAME = /^[\p{L}_][\p{L}\p{N}_]*/u;
const NUMBER = /^(?:0[xX][\da-fA-F_]+|0[oO][0-7_]+|0[bB][01_]+|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?[jJ]?)/;
const STRING = /^([rRbBuUfFtT]{0,2})('''|"""|'|")/;
const PREFIX = /^(?:[rbuft]|rb|br|rf|fr|rt|tr)?$/i;
// "match", "case" and "type" are names too; they are keywords only in these places.
const SOFT = {
  match: /^match\b(?!\s*(?:[=.,)\]:]|$)).*:\s*(?:#.*)?$/,
  case: /^case\b(?!\s*(?:[=.,)\]:]|$)).*:/,
  type: /^type\s+[\p{L}_]\w*\s*(?:\[.*\])?\s*=/u,
};

// `open` holds what we are inside of, innermost last: strings { quote, raw, format } and the
// {expressions} of f-strings { depth, spec }, spec being true after the colon.
const start = () => ({ open: [], depth: 0, define: '', params: 0, param: false, begin: true, dot: false, carry: false });
const copy = (state) => ({ ...state, open: state.open.map((o) => ({ ...o })) });

function readString(stream, state) {
  const string = state.open.at(-1);
  const { quote, raw, format } = string;
  let read = false;
  while (!stream.eol()) {
    if (stream.match(quote)) { state.open.pop(); return 'string'; }
    const char = stream.peek();
    if (char === '\\') {
      // Raw strings keep the backslash; it only stops a quote from ending the string.
      if (raw || (format && stream.string[stream.pos + 1] === '{')) {
        stream.next();
        if (/["'\\]/.test(stream.peek() || '')) stream.next();
        read = true;
        continue;
      }
      if (read) return 'string';
      stream.next();
      if (!stream.match(/^(?:x[\da-fA-F]{2}|u[\da-fA-F]{4}|U[\da-fA-F]{8}|N\{[^}]*\}|[0-7]{1,3})/)) stream.next();
      return 'escape';
    }
    if (format && char === '{' && !stream.match('{{', false)) {
      if (read) return 'string';
      stream.next();
      state.open.push({ depth: state.depth, spec: false });
      return 'brace.special';
    }
    if (format && (stream.match('{{') || stream.match('}}'))) { read = true; continue; }
    stream.next();
    read = true;
  }
  return 'string';
}

// A string in single quotes ends with its line, unless a backslash carries it on.
function beginLine(state) {
  const loose = state.carry ? -1 : state.open.findIndex((o) => o.quote?.length === 1);
  if (loose >= 0) {
    const expression = state.open[loose + 1];
    if (expression) state.depth = expression.depth;
    state.open.length = loose;
  }
  if (!state.open.length && !state.depth) Object.assign(state, { begin: true, define: '', params: 0, param: false });
}

// After the colon in f"{x:>10}" comes plain text again, which may hold further {expressions}.
function readSpec(stream, state) {
  if (stream.eat('}')) { state.open.pop(); return 'brace.special'; }
  if (stream.eat('{')) { state.open.push({ depth: state.depth, spec: false }); return 'brace.special'; }
  stream.match(/^[^{}]+/) || stream.next();
  return 'string';
}

function read(stream, state) {
  const inside = state.open.at(-1);
  if (inside?.quote) return readString(stream, state);
  if (inside?.spec) return readSpec(stream, state);

  if (stream.eatSpace()) return null;
  const { begin, dot, define } = state;
  state.begin = false;
  state.dot = false;
  const char = stream.peek();

  if (char === '#') { stream.skipToEnd(); state.begin = begin; return 'lineComment'; }

  const string = stream.match(STRING, false);
  if (string && PREFIX.test(string[1])) {
    stream.match(STRING);
    state.open.push({ quote: string[2], raw: /r/i.test(string[1]), format: /[ft]/i.test(string[1]) });
    return 'string';
  }
  if (stream.match(NUMBER)) return 'number';

  if (char === '@' && begin) {
    stream.next();
    stream.match(/^\s*[\p{L}\p{N}_.]+/u);
    return 'meta';
  }

  const name = stream.match(NAME)?.[0];
  if (name) return readName(stream, state, name, { begin, dot, define });

  stream.next();
  readMark(stream, state, char, inside);
  return inside && char === '}' && state.open.at(-1) !== inside ? 'brace.special' : null;
}

function readName(stream, state, name, { begin, dot, define }) {
  state.define = '';
  if (dot) return 'propertyName';
  if (define === 'def' && !KEYWORDS.has(name)) { state.params = state.depth + 1; return 'variableName.function.definition'; }
  if (define === 'class' && !KEYWORDS.has(name)) return 'className.definition';
  if (KEYWORDS.has(name)) {
    if (name === 'def' || name === 'class') state.define = name;
    // "async def", "else: return" and the like: what follows begins a statement of its own.
    if (name === 'async' && begin) state.begin = true;
    state.param = false;
    return 'keyword';
  }
  if (LITERALS.has(name)) return 'atom';
  if (begin && SOFT[name]?.test(stream.string.slice(stream.start))) return 'keyword';
  if (state.param) {
    state.param = false;
    return name === 'self' || name === 'cls' ? 'variableName.special' : 'variableName.local';
  }
  if (name === 'self' || name === 'cls') return 'variableName.special';
  if (BUILTINS.has(name)) return 'variableName.standard';
  if (EXCEPTIONS.has(name) || /^_?[A-Z]\w*[a-z]/.test(name)) return 'typeName';
  return 'variableName';
}

// Brackets, commas and operators. They have no colour, but say where we are.
function readMark(stream, state, char, inside) {
  if (char === '.') { state.dot = /^[\p{L}_]/u.test(stream.string.slice(stream.pos)); return; }
  if ('([{'.includes(char)) {
    state.depth += 1;
    state.param = state.params === state.depth;
    return;
  }
  if (')]}'.includes(char)) {
    if (inside && char === '}' && state.depth === inside.depth) { state.open.pop(); return; }
    if (state.depth === state.params) state.params = 0;
    state.depth = Math.max(0, state.depth - 1);
    return;
  }
  if (inside && char === ':' && state.depth === inside.depth && stream.peek() !== '=') { inside.spec = true; return; }
  if (char === ',') { state.param = state.params > 0 && state.params === state.depth; return; }
  if (char === '*') return; // *args
  if ((char === ';' || char === ':') && !state.depth && !state.open.length) { state.begin = true; return; }
  state.param = false;
}

export const pythonMode = {
  name: 'python',
  startState: start,
  copyState: copy,
  token(stream, state) {
    if (stream.sol()) beginLine(state);
    const style = read(stream, state);
    if (stream.eol()) state.carry = stream.string.endsWith('\\');
    return style;
  },
  blankLine(state) { state.carry = false; beginLine(state); },
};

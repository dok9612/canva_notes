// What is this name in a piece of Python? Only as far as anyone can see at a glance: from the
// literal or the call it was assigned, its annotation, the list a loop goes through, the class
// in the same note. That is enough to suggest the right methods after a dot.
//
// A type is { kind } with what is inside it: of (an item, or the value of a dict), key (of a
// dict), items (of a tuple), scope (of a class). Null means: no idea.
import { METHODS, MODULES } from './python-names.js';

// ---------- reading the code ----------
const PIECE = new RegExp([
  '(?<space>[ \\t\\f\\r]+|\\\\\\n|#[^\\n]*)',
  '(?<string>(?:[rbuft]|rb|br|rf|fr|rt|tr)?(?:"""(?:\\\\[^]|(?!""")[^])*(?:"""|$)|\'\'\'(?:\\\\[^]|(?!\'\'\')[^])*(?:\'\'\'|$)'
    + '|"(?:\\\\[^]|[^"\\\\\\n])*"?|\'(?:\\\\[^]|[^\'\\\\\\n])*\'?))',
  '(?<number>(?:0[xob][\\da-f_]+|\\d[\\d_]*(?:\\.[\\d_]*)?(?:e[+-]?\\d+)?|\\.\\d[\\d_]*(?:e[+-]?\\d+)?)j?)',
  '(?<name>[\\p{L}_][\\p{L}\\p{N}_]*)',
  '(?<newline>\\n)',
  '(?<op>->|:=|\\*\\*|//|[=!<>]=|<<|>>|[^])',
].join('|'), 'iuy');

const isOp = (token, text) => token?.kind === 'op' && token.text === text;
const isName = (token, text) => token?.kind === 'name' && (text === undefined || token.text === text);
const opens = (token) => token.kind === 'op' && '([{'.includes(token.text);
const closes = (token) => token.kind === 'op' && ')]}'.includes(token.text);

/** The statements of some lines of code: { row, indent, tokens }, a token being { kind, text, at, row }. */
function readStatements(lines) {
  const text = lines.join('\n');
  const found = [];
  const indentOf = (row) => lines[row].length - lines[row].trimStart().length;
  let tokens = [];
  let depth = 0;
  let row = 0;
  const finish = () => {
    if (tokens.length) found.push({ row: tokens[0].row, indent: indentOf(tokens[0].row), tokens });
    tokens = [];
    depth = 0;
  };
  for (let at = 0; at < text.length;) {
    PIECE.lastIndex = at;
    const match = PIECE.exec(text);
    const [piece] = match;
    const [kind] = Object.entries(match.groups).find(([, value]) => value !== undefined);
    if (kind === 'newline') {
      // Somebody is still typing: a bracket that was not closed yet does not swallow what
      // stands below it.
      const next = lines[row + 1];
      if (!depth || (/^\s*[\p{L}_@]/u.test(next) && indentOf(row + 1) <= indentOf(tokens[0].row))) finish();
    } else if (kind !== 'space') {
      if (kind === 'op' && piece === ';' && !depth) finish();
      else tokens.push({ kind, text: piece, at, row });
      if (kind === 'op' && '([{'.includes(piece)) depth += 1;
      if (kind === 'op' && ')]}'.includes(piece)) depth = Math.max(0, depth - 1);
    }
    row += piece.split('\n').length - 1;
    at += piece.length;
  }
  finish();
  return found;
}

/** The places from a to b, outside of any brackets, where `test` holds. */
function places(t, a, b, test) {
  const found = [];
  for (let i = a, depth = 0; i < b; i++) {
    if (opens(t[i])) depth += 1;
    else if (closes(t[i])) depth -= 1;
    else if (!depth && test(t[i], i)) found.push(i);
  }
  return found;
}
const placesOf = (t, a, b, text) => places(t, a, b, (token) => token.text === text && token.kind !== 'string');

function split(t, a, b, by = ',') {
  const parts = [];
  let from = a;
  for (const at of [...placesOf(t, a, b, by), b]) {
    if (at > from) parts.push([from, at]);
    from = at + 1;
  }
  return parts;
}

// Where the bracket at `open` closes, or the end when it does not.
function closing(t, open, end = t.length) {
  for (let i = open, depth = 0; i < end; i++) {
    if (opens(t[i])) depth += 1;
    if (closes(t[i]) && (depth -= 1) === 0) return i;
  }
  return end;
}

// ---------- types ----------
const str = { kind: 'str' };
const int = { kind: 'int' };
const bool = { kind: 'bool' };
const float = { kind: 'float' };
const list = (of) => ({ kind: 'list', of });
const iter = (of) => ({ kind: 'iter', of });
const tuple = (items) => ({ kind: 'tuple', items });
const DICTS = new Set(['dict', 'defaultdict', 'OrderedDict', 'Counter']);
const NODES = new Set(['ListNode', 'TreeNode', 'SinglyLinkedListNode', 'DoublyLinkedListNode', 'Node']);

/** What a loop over it gives. */
function itemOf(type) {
  if (!type) return null;
  if (type.kind === 'str' || type.kind === 'file') return str;
  if (type.kind === 'range') return int;
  if (type.items) return type.items[0] || null;
  return (DICTS.has(type.kind) ? type.key : type.of) || null;
}
const partOf = (type, i) => (type?.items ? type.items[i] || null : itemOf(type));

// What a function gives back, by its name. `arg(0)` is the type of its first argument.
const copyOf = (kind) => (arg) => ({ kind, of: itemOf(arg(0)) });
const always = (type) => () => type;
const each = (names, value) => Object.fromEntries(names.split(' ').map((name) => [name, value]));
const CALLS = {
  __proto__: null,
  ...each('list sorted', copyOf('list')), ...each('set frozenset', copyOf('set')), deque: copyOf('deque'), tuple: copyOf('tuple'),
  dict: (arg) => (DICTS.has(arg(0)?.kind) ? { ...arg(0), kind: 'dict' } : { kind: 'dict', key: partOf(itemOf(arg(0)), 0), of: partOf(itemOf(arg(0)), 1) }),
  OrderedDict: (arg) => ({ ...CALLS.dict(arg), kind: 'OrderedDict' }),
  Counter: (arg) => ({ kind: 'Counter', key: itemOf(arg(0)), of: int }),
  defaultdict: (arg, result) => ({ kind: 'defaultdict', of: result(arg(0)) }),
  ...each('str repr chr input bin hex oct format ascii', always(str)),
  ...each('int len ord hash id round bisect bisect_left bisect_right gcd lcm comb perm factorial floor ceil isqrt randint randrange', always(int)),
  ...each('float sqrt log log2 log10 exp', always(float)),
  ...each('bool all any isinstance callable hasattr issubclass', always(bool)),
  ...each('abs copy deepcopy', (arg) => arg(0)), sum: (arg) => itemOf(arg(0)) || int,
  ...each('max min', (arg) => (arg(1) ? arg(0) : itemOf(arg(0)))),
  ...each('next heappop heappushpop heapreplace choice', (arg) => itemOf(arg(0))),
  range: always({ kind: 'range' }),
  ...each('reversed iter islice chain cycle accumulate takewhile', (arg) => iter(itemOf(arg(0)))),
  ...each('filter dropwhile filterfalse', (arg) => iter(itemOf(arg(1)))),
  enumerate: (arg) => iter(tuple([int, itemOf(arg(0))])),
  zip: (arg) => iter(tuple([0, 1, 2, 3].map((i) => itemOf(arg(i))))),
  zip_longest: (arg) => CALLS.zip(arg),
  map: (arg, result) => iter(result(arg(0))),
  ...each('combinations permutations pairwise combinations_with_replacement', (arg) => iter(tuple([0, 1, 2, 3].map(() => itemOf(arg(0)))))),
  product: (arg) => CALLS.zip(arg),
  ...each('nlargest nsmallest', (arg) => list(itemOf(arg(1)))),
  ...each('sample choices', (arg) => list(itemOf(arg(0)))),
  open: always({ kind: 'file' }), StringIO: always({ kind: 'file' }),
  compile: always({ kind: 'Pattern' }),
  ...each('match search fullmatch', always({ kind: 'Match' })), finditer: always(iter({ kind: 'Match' })),
  ...each('findall split', always(list(str))), ...each('sub escape', always(str)),
  ...Object.fromEntries([...NODES].map((kind) => [kind, always({ kind })])),
};

// What the methods give back; `self` is what they are called on.
const same = (self) => self;
const DICT_CALLS = {
  ...each('get pop setdefault', (self) => self.of), keys: (self) => iter(self.key), values: (self) => iter(self.of),
  items: (self) => iter(tuple([self.key, self.of])), popitem: (self) => tuple([self.key, self.of]), copy: same,
};
const RETURNS = {
  __proto__: null,
  str: {
    ...each('split rsplit splitlines', () => list(str)), ...each('partition rpartition', () => tuple([str, str, str])),
    ...each('find rfind index rindex count', () => int),
    ...each('join strip lstrip rstrip lower upper replace title capitalize swapcase casefold zfill center ljust rjust format removeprefix removesuffix translate expandtabs', () => str),
  },
  list: { copy: same, pop: itemOf, ...each('index count', () => int) },
  deque: { copy: same, ...each('pop popleft', itemOf) },
  set: { pop: itemOf, ...each('copy union intersection difference symmetric_difference', same) },
  dict: DICT_CALLS, defaultdict: DICT_CALLS, OrderedDict: DICT_CALLS,
  Counter: { ...DICT_CALLS, most_common: (self) => list(tuple([self.key, int])), elements: (self) => iter(self.key) },
  file: { ...each('read readline', () => str), readlines: () => list(str) },
  Pattern: { ...each('match search fullmatch', () => ({ kind: 'Match' })), ...each('findall split', () => list(str)), sub: () => str, finditer: () => iter({ kind: 'Match' }) },
  Match: { group: () => str, groups: () => tuple([str, str, str]), ...each('start end', () => int), span: () => tuple([int, int]) },
};

// ---------- annotations ----------
const ANNOTATIONS = {
  __proto__: null,
  list: 'list', List: 'list', set: 'set', Set: 'set', frozenset: 'set', FrozenSet: 'set', deque: 'deque', Deque: 'deque',
  Iterable: 'iter', Iterator: 'iter', Generator: 'iter', Collection: 'iter', Sequence: 'tuple',
  dict: 'dict', Dict: 'dict', Mapping: 'dict', MutableMapping: 'dict', defaultdict: 'defaultdict', DefaultDict: 'defaultdict',
  OrderedDict: 'OrderedDict', Counter: 'Counter', str: 'str', int: 'int', float: 'float', bool: 'bool', range: 'range',
};

function annotated(t, a, b, ctx) {
  const choices = split(t, a, b, '|');
  if (choices.length > 1) return first(choices, ([x, y]) => annotated(t, x, y, ctx));
  if (t[a]?.kind === 'string') {
    const [inside] = readStatements([t[a].text.replace(/^[a-z]*["']+|["']+$/gi, '')]);
    return inside ? annotated(inside.tokens, 0, inside.tokens.length, ctx) : null;
  }
  let i = a;
  while (isOp(t[i + 1], '.') && i + 2 < b) i += 2;
  if (!isName(t[i])) return null;
  const name = t[i].text;
  const inside = isOp(t[i + 1], '[') ? split(t, i + 2, closing(t, i + 1, b)) : [];
  const arg = (n) => (inside[n] ? annotated(t, ...inside[n], ctx) : null);
  if (['Optional', 'Union', 'Final', 'ClassVar', 'Annotated'].includes(name)) return first(inside, (_, n) => arg(n));
  const kind = ANNOTATIONS[name];
  if (!kind) return instance(named(name, ctx));
  if (kind === 'Counter') return { kind, key: arg(0), of: int };
  if (DICTS.has(kind)) return { kind, key: arg(0), of: arg(1) };
  if (name === 'tuple' || name === 'Tuple') return isOp(t[inside[1]?.[0]], '.') ? { kind: 'tuple', of: arg(0) } : tuple(inside.map((_, n) => arg(n)));
  return { kind, of: arg(0) };
}

function first(values, find) {
  for (let i = 0; i < values.length; i++) {
    const found = find(values[i], i);
    if (found) return found;
  }
  return null;
}

// ---------- names ----------
const newScope = (parent, kind, name) => ({ parent, kind, name, indent: -1, names: new Map(), attributes: new Map(), bases: [], returns: [], args: '' });
const bind = (names, name, entry) => { if (!names.has(name)) names.set(name, []); names.get(name).push(entry); };

// What a class gives when it is called, or used as an annotation.
function instance(type) {
  if (type?.kind === 'class') return { kind: 'instance', scope: type.scope };
  return type?.kind === 'known' && METHODS[type.name] ? { kind: type.name } : null;
}

function known(name) {
  if (MODULES[name]) return { kind: 'module', name };
  return CALLS[name] ? { kind: 'known', name } : null;
}

function named(name, ctx) {
  if (ctx.loops.has(name)) return ctx.loops.get(name)();
  for (let { scope } = ctx; scope; scope = scope.parent) {
    // What a class defines is not seen from inside its methods.
    if (scope.kind === 'class' && scope !== ctx.scope) continue;
    const found = scope.names.get(name);
    if (!found) continue;
    // The nearest one above counts, then those below (in a loop, say).
    const here = scope === ctx.scope ? ctx.row : Infinity;
    const above = found.filter((entry) => entry.row < here).reverse();
    return first([...above, ...found.filter((entry) => entry.row >= here)], (entry) => entry.type());
  }
  if (name === 'True' || name === 'False') return bool;
  return known(name);
}

// Something of a class: an attribute set on self, a method, or a name in its body.
function member(scope, name, seen = new Set()) {
  if (!scope || seen.has(scope)) return null;
  seen.add(scope);
  const entries = [...(scope.attributes.get(name) || []), ...(scope.names.get(name) || [])];
  return first(entries, (entry) => entry.type()) || first(scope.bases, (base) => member(base()?.scope, name, seen));
}

function attribute(type, name) {
  if (!type || !name) return null;
  if (type.kind === 'module') {
    if (!MODULES[type.name].some((entry) => entry.name === name)) return null;
    if (type.name === 'string') return str;
    if (type.name === 'sys') return /^std/.test(name) ? { kind: 'file' } : null;
    if (type.name === 'math' && /^(?:inf|pi|e|nan|tau)$/.test(name)) return float;
    return known(name);
  }
  if (type.kind === 'instance' || type.kind === 'class') return member(type.scope, name);
  if (NODES.has(type.kind)) {
    if (/^(?:children|neighbors)$/.test(name)) return list(type);
    return /^(?:next|prev|left|right|parent|child|random)$/.test(name) ? type : null;
  }
  if (type.kind === 'known') return METHODS[type.name] ? { kind: 'method', self: { kind: type.name }, name } : null;
  return METHODS[type.kind] ? { kind: 'method', self: type, name } : null;
}

// What calling it gives.
function result(type, arg = () => null) {
  if (type?.kind === 'class') return instance(type);
  if (type?.kind === 'function') return first(type.scope.returns, (value) => value());
  if (type?.kind === 'lambda') return type.body();
  if (type?.kind === 'method') return RETURNS[type.self.kind]?.[type.name]?.(type.self) || null;
  return type?.kind === 'known' ? CALLS[type.name](arg, result) : null;
}

// ---------- expressions ----------
const COMPARE = new Set(['==', '!=', '<', '>', '<=', '>=', 'in', 'is']);
const ARITHMETIC = new Set(['+', '-', '*', '/', '//', '%', '@', '|', '&', '^', '<<', '>>', '**']);
// Every question may take this many steps: "node = node.next" could go round for ever.
let steps = 0;

function typeOf(t, a, b, ctx) {
  if ((steps -= 1) < 0) return null;
  while (a < b && (isName(t[a], 'await') || isName(t[a], 'yield'))) a += 1;
  if (a >= b) return null;
  if (isName(t[a], 'lambda')) {
    const [colon = b] = placesOf(t, a, b, ':');
    return { kind: 'lambda', body: () => typeOf(t, colon + 1, b, ctx) };
  }
  const parts = split(t, a, b);
  if (parts.length > 1 || isOp(t[b - 1], ',')) return tuple(parts.map(([x, y]) => typeOf(t, x, y, ctx)));
  const [when] = placesOf(t, a, b, 'if');
  if (when) return typeOf(t, a, when, ctx) || typeOf(t, (placesOf(t, a, b, 'else')[0] ?? b) + 1, b, ctx);
  for (const joint of ['or', 'and']) {
    const sides = split(t, a, b, joint);
    if (sides.length > 1) return first(sides, ([x, y]) => typeOf(t, x, y, ctx));
  }
  if (isName(t[a], 'not') || places(t, a, b, (token) => token.kind !== 'string' && COMPARE.has(token.text)).length) return bool;

  const sign = (token) => token.kind === 'op' && ARITHMETIC.has(token.text);
  const signs = places(t, a, b, (token, i) => i > a && sign(token) && !sign(t[i - 1]));
  if (signs.length) {
    const types = [a, ...signs.map((at) => at + 1)].map((from, i) => typeOf(t, from, signs[i] ?? b, ctx)).filter(Boolean);
    const numbers = new Set(['int', 'float', 'bool']);
    return types.find((type) => !numbers.has(type.kind)) || types.find((type) => type.kind === 'float')
      || (signs.some((at) => t[at].text === '/') ? float : types[0] || null);
  }
  if (isOp(t[a], '*')) return itemOf(typeOf(t, a + 1, b, ctx));
  if (t[a].kind === 'op' && '+-~'.includes(t[a].text)) return typeOf(t, a + 1, b, ctx);
  return chain(t, a, b, ctx);
}

// A name, literal or bracket, then any number of .name, (arguments) and [index].
function chain(t, a, b, ctx) {
  let i = a + 1;
  let type = null;
  if (t[a].kind === 'string') {
    while (i < b && t[i].kind === 'string') i += 1;
    type = /^[a-z]*b/i.test(t[a].text) ? null : str;
  } else if (t[a].kind === 'number') type = /^0[xob]|^[\d_]+$/i.test(t[a].text) ? int : float;
  else if (t[a].kind === 'name') type = named(t[a].text, ctx);
  else if (opens(t[a])) {
    const end = closing(t, a, b);
    type = literal(t, a, end, ctx);
    i = end + 1;
  }
  while (i < b && type) {
    if (isOp(t[i], '.')) { type = attribute(type, t[i + 1]?.text); i += 2; continue; }
    if (!isOp(t[i], '(') && !isOp(t[i], '[')) return null;
    const end = closing(t, i, b);
    const inside = split(t, i + 1, end);
    const given = inside.filter(([x]) => !(isName(t[x]) && isOp(t[x + 1], '=')));
    if (isOp(t[i], '(')) type = result(type, (n) => (given[n] ? typeOf(t, ...given[n], ctx) : null));
    else if (!placesOf(t, i + 1, end, ':').length) type = at(type, t[i + 1]);
    i = end + 1;
  }
  return type;
}

// x[index]
function at(type, index) {
  if (type.kind === 'str') return str;
  if (type.items) return type.items[index?.kind === 'number' ? Number(index.text) : 0] || null;
  return type.of || null;
}

function literal(t, open, end, ctx) {
  const a = open + 1;
  const [loop = end] = placesOf(t, a, end, 'for');
  const items = split(t, a, loop);
  if (isOp(t[open], '(')) return loop < end ? iter(typeOf(t, a, loop, ctx)) : typeOf(t, a, end, ctx) || (items.length ? null : tuple([]));
  if (!items.length) return isOp(t[open], '[') ? list(null) : { kind: 'dict' };
  const [x, y] = items[0];
  if (isOp(t[open], '[')) return list(typeOf(t, x, y, ctx));
  if (isOp(t[x], '**')) return typeOf(t, x + 1, y, ctx) || { kind: 'dict' };
  const [colon] = placesOf(t, x, y, ':');
  return colon ? { kind: 'dict', key: typeOf(t, x, colon, ctx), of: typeOf(t, colon + 1, y, ctx) } : { kind: 'set', of: typeOf(t, x, y, ctx) };
}

// ---------- statements ----------
// Give `value` to what stands from a to b: a name, self.name, or several of them.
function assign(t, a, b, value, { row, scope }, kind = 'variable') {
  if (a < b && opens(t[a]) && closing(t, a, b) === b - 1) return assign(t, a + 1, b - 1, value, { row, scope }, kind);
  const parts = split(t, a, b);
  if (parts.length > 1) { parts.forEach(([x, y], i) => assign(t, x, y, () => partOf(value(), i), { row, scope }, kind)); return undefined; }
  if (isOp(t[a], '*') && isName(t[a + 1])) bind(scope.names, t[a + 1].text, { row, kind, type: () => list(itemOf(value())) });
  else if (b - a === 1 && isName(t[a])) bind(scope.names, t[a].text, { row, kind, type: value });
  else if (b - a === 3 && isOp(t[a + 1], '.') && isName(t[a + 2]) && scope.owner && scope.self === t[a].text) {
    bind(scope.owner.attributes, t[a + 2].text, { row, kind: 'property', type: value });
  }
  return undefined;
}

// The names in "for a, b in …" inside a comprehension.
function loopsIn(t, ctx) {
  for (let i = 1; i < t.length; i++) {
    if (!isName(t[i], 'for')) continue;
    let into = i + 1;
    while (into < t.length && !isName(t[into], 'in')) into += 1;
    let end = into + 1;
    for (let depth = 0; end < t.length; end++) {
      if (opens(t[end])) depth += 1;
      else if (closes(t[end]) && (depth -= 1) < 0) break;
      else if (!depth && (isName(t[end], 'for') || isName(t[end], 'if'))) break;
    }
    const names = newScope(null, 'loop');
    assign(t, i + 1, into, () => itemOf(typeOf(t, into + 1, end, ctx)), { row: 0, scope: names });
    for (const [name, [entry]] of names.names) ctx.loops.set(name, entry.type);
  }
}

function readDef(t, i, ctx) {
  const scope = newScope(ctx.scope, 'function', t[i + 1].text);
  const open = i + 2;
  const end = isOp(t[open], '(') ? closing(t, open) : open;
  const params = split(t, open + 1, end);
  if (ctx.scope.kind === 'class') {
    scope.owner = ctx.scope;
    scope.self = params[0] && t[params[0][0]].text;
  } else Object.assign(scope, { owner: ctx.scope.owner, self: ctx.scope.self });
  const shown = [];
  params.forEach(([a, b], n) => {
    const stars = isOp(t[a], '*') || isOp(t[a], '**') ? t[a].text : '';
    const name = t[stars ? a + 1 : a];
    if (!isName(name)) return;
    const [equals = b] = placesOf(t, a, b, '=');
    const [colon] = placesOf(t, a, equals, ':');
    const isSelf = !n && scope.owner === ctx.scope && /^(?:self|cls)$/.test(name.text);
    if (!isSelf) shown.push(stars + name.text);
    bind(scope.names, name.text, {
      row: ctx.row, kind: 'parameter',
      type: () => {
        if (isSelf) return { kind: name.text === 'cls' ? 'class' : 'instance', scope: scope.owner };
        if (stars) return stars === '*' ? { kind: 'tuple', of: null } : { kind: 'dict', key: str };
        // What a method compares itself with is of the same class.
        const twin = name.text === 'other' && scope.owner === ctx.scope ? { kind: 'instance', scope: scope.owner } : null;
        return (colon && annotated(t, colon + 1, equals, ctx)) || typeOf(t, equals + 1, b, ctx) || twin;
      },
    });
  });
  scope.args = `(${shown.join(', ')})`;
  if (isOp(t[end + 1], '->')) scope.returns.push(() => annotated(t, end + 2, placesOf(t, end + 2, t.length, ':')[0] ?? t.length, ctx));
  bind(ctx.scope.names, scope.name, { row: ctx.row, kind: 'function', args: scope.args, type: () => ({ kind: 'function', scope }) });
  return scope;
}

function readClass(t, i, ctx) {
  const scope = newScope(ctx.scope, 'class', t[i + 1].text);
  if (isOp(t[i + 2], '(')) {
    scope.bases = split(t, i + 3, closing(t, i + 2)).map(([a, b]) => () => typeOf(t, a, b, ctx));
  }
  bind(ctx.scope.names, scope.name, { row: ctx.row, kind: 'class', type: () => ({ kind: 'class', scope }) });
  return scope;
}

// Take note of what a statement names. Gives the scope that it opens, if it does.
function readStatement({ tokens: t, ctx }) {
  const { scope, row } = ctx;
  const i = isName(t[0], 'async') ? 1 : 0;
  const word = t[i]?.kind === 'name' ? t[i].text : '';
  t.forEach((walrus, at) => {
    if (!isOp(walrus, ':=') || !at) return;
    let end = at + 1;
    for (let depth = 0; end < t.length; end++) {
      if (opens(t[end])) depth += 1;
      else if (closes(t[end])) { if (!depth) break; depth -= 1; } else if (!depth && isOp(t[end], ',')) break;
    }
    assign(t, at - 1, at, () => typeOf(t, at + 1, end, ctx), ctx);
  });
  if ((word === 'def' || word === 'class') && isName(t[i + 1])) return (word === 'def' ? readDef : readClass)(t, i, ctx);
  if (word === 'return') scope.returns.push(() => typeOf(t, i + 1, t.length, ctx));
  else if (word === 'for') {
    const [into] = placesOf(t, i, t.length, 'in');
    const [end = t.length] = placesOf(t, into ?? i, t.length, ':');
    if (into) assign(t, i + 1, into, () => itemOf(typeOf(t, into + 1, end, ctx)), ctx);
  } else if (word === 'with' || word === 'except') {
    for (const [a, b] of split(t, i + 1, placesOf(t, i, t.length, ':')[0] ?? t.length)) {
      const [as] = placesOf(t, a, b, 'as');
      if (as) assign(t, as + 1, b, () => (word === 'with' ? typeOf(t, a, as, ctx) : null), ctx);
    }
  } else if (word === 'import' || word === 'from') readImport(t, i, word, ctx);
  else if (!isOp(t[0], '@')) {
    const parts = split(t, i, t.length, '=');
    const [from, to] = parts.at(-1) || [0, 0];
    const [colon] = placesOf(t, i, parts[0]?.[1] ?? 0, ':');
    if (colon && isName(t[0]) && !/^(?:if|elif|else|while|try|finally|lambda|match|case)$/.test(word)) {
      assign(t, i, colon, () => annotated(t, colon + 1, parts[0][1], ctx) || (parts.length > 1 ? typeOf(t, from, to, ctx) : null), ctx);
    } else if (parts.length > 1 && places(t, 0, parts[0][1], (token) => ARITHMETIC.has(token.text)).length === 0) {
      for (const [a, b] of parts.slice(0, -1)) assign(t, a, b, () => typeOf(t, from, to, ctx), ctx);
    }
  }
  return null;
}

function readImport(t, i, word, { scope, row }) {
  const [importing = t.length] = word === 'from' ? placesOf(t, i, t.length, 'import') : [i];
  const module = word === 'from' ? t[i + 1]?.text : '';
  const open = isOp(t[importing + 1], '(') ? importing + 2 : importing + 1;
  for (const [a, b] of split(t, open, isOp(t[open - 1], '(') ? closing(t, open - 1) : t.length)) {
    const name = t[a].text;
    if (name === '*') { scope.stars = [...(scope.stars || []), module]; continue; }
    const type = word === 'from' ? () => attribute(known(module), name) : () => known(name);
    if (isName(t[b - 1])) bind(scope.names, (b - a > 1 && isName(t[b - 2], 'as') ? t[b - 1] : t[a]).text, { row, kind: word === 'from' ? 'imported' : 'module', type });
  }
}

// ---------- questions ----------
/** Read some lines of Python, to ask about afterwards. */
export function analyse(lines) {
  const root = newScope(null, 'module');
  const statements = readStatements(lines);
  const open = [];
  for (const statement of statements) {
    while (open.length && statement.indent <= open.at(-1).indent) open.pop();
    const ctx = { scope: open.at(-1) || root, row: statement.row, loops: new Map() };
    statement.ctx = ctx;
    loopsIn(statement.tokens, ctx);
    statement.scope = readStatement(statement);
    if (statement.scope) open.push(Object.assign(statement.scope, { indent: statement.indent }));
  }
  const starts = [];
  lines.reduce((at, line) => { starts.push(at); return at + line.length + 1; }, 0);
  return { root, statements, starts };
}

const statementAt = ({ statements }, row) => statements.findLast((statement) => statement.row <= row);

/** The type of what stands in front of a dot; `row` and `col` are where the dot is. */
export function typeBefore(model, row, col) {
  const statement = statementAt(model, row);
  if (!statement) return null;
  const { tokens: t, ctx } = statement;
  const dot = t.findLastIndex((token) => token.at < model.starts[row] + col) + 1;
  let from = dot;
  // Back over name.name(…)[…] to where the expression begins.
  while (from > 0) {
    const token = t[from - 1];
    if (closes(token)) {
      let open = from - 1;
      for (let depth = 0; open >= 0; open--) {
        if (closes(t[open])) depth += 1;
        if (opens(t[open]) && (depth -= 1) === 0) break;
      }
      if (open < 0) return null;
      from = open;
      const before = t[from - 1];
      if (isOp(t[from], '{') || !before || !(isName(before) || closes(before)) || /^(?:in|return|and|or|not|if|else|is|yield|await|lambda)$/.test(before.text)) break;
      continue;
    }
    if (token.kind === 'op') return null;
    from -= 1;
    if (token.kind !== 'name' || !isOp(t[from - 1], '.')) break;
    from -= 1;
  }
  if (from === dot) return null;
  steps = 400;
  return typeOf(t, from, dot, ctx);
}

const CLASSES = new Set(['deque', 'defaultdict', 'datetime', 'date', 'timedelta', 'timezone']);
const kindOf = ({ name, args }) => {
  if (CLASSES.has(name) || /^[A-Z][a-z]/.test(name) || name === 'ABC') return 'class';
  return args ? 'function' : 'constant';
};

/** The names of a module, with what they are. */
export const moduleMembers = (name) => (MODULES[name] || []).map((entry) => ({ ...entry, kind: kindOf(entry) }));

/** What may follow the dot after something of this type: [{ name, args, kind }]. */
export function membersOf(type) {
  if (type.kind === 'module') return moduleMembers(type.name);
  if (type.kind !== 'instance' && type.kind !== 'class') {
    const methods = METHODS[type.kind === 'known' ? type.name : type.kind] || [];
    return methods.map((entry) => ({ ...entry, kind: entry.args ? 'method' : 'property' }));
  }
  const found = new Map();
  const seen = new Set();
  (function collect(scope) {
    if (!scope || seen.has(scope)) return;
    seen.add(scope);
    for (const names of [scope.attributes, scope.names]) {
      for (const [name, [{ kind, args }]] of names) {
        if (!found.has(name)) found.set(name, { name, args, kind: kind === 'function' ? 'method' : 'property' });
      }
    }
    steps = 100;
    for (const base of scope.bases) {
      const of = base();
      if (of?.scope) collect(of.scope);
      else if (of) for (const entry of membersOf(of)) if (!found.has(entry.name)) found.set(entry.name, entry);
    }
  })(type.scope);
  return [...found.values()];
}

/** The names one can use at a row: [{ name, kind, args, type, row, level }], level 0 being the innermost. */
export function namesAt(model, row, indent) {
  const statement = statementAt(model, row);
  // On an empty line below a def we are in it; the cursor may also be further out than the
  // statement above it.
  let scope = (statement?.row < row && statement.scope) || statement?.ctx.scope || model.root;
  while (scope.parent && indent <= scope.indent) scope = scope.parent;
  const inner = scope;
  const found = new Map();
  if (statement) for (const [name, type] of statement.ctx.loops) found.set(name, { name, kind: 'variable', find: type, row, level: 0 });
  for (let level = 0; scope; scope = scope.parent, level += 1) {
    if (scope.kind === 'class' && scope !== inner) continue;
    for (const [name, entries] of scope.names) {
      if (!found.has(name)) found.set(name, { name, kind: entries[0].kind, args: entries[0].args, find: entries[0].type, row: entries.at(-1).row, level });
    }
  }
  return [...found.values()].map(({ find, ...entry }) => {
    steps = 60;
    return { ...entry, type: find()?.kind || '' };
  });
}

/** Is this name there without an import of its own? */
export const isImported = (model, name) => model.root.names.has(name) || (model.root.stars || []).some((module) => MODULES[module]?.some((entry) => entry.name === name));

// What Python offers to be suggested: the functions and constants of the usual modules, and the
// methods of the usual types. Written as they would be called; the arguments are shown beside
// the name in the list of suggestions.

// "name(args) other(args)", separated by two blanks or a new line, to [{ name, args }].
// No brackets: a constant, a property or a type.
const list = (text) => text.trim().split(/ {2,}|\n\s*/).map((entry) => {
  const at = entry.indexOf('(');
  return at < 0 ? { name: entry } : { name: entry.slice(0, at), args: entry.slice(at) };
});
const lists = (all) => Object.setPrototypeOf(Object.fromEntries(Object.entries(all).map(([key, text]) => [key, list(text)])), null);

export const MODULES = lists({
  collections: `Counter(iterable)  defaultdict(default_factory)  deque(iterable, maxlen)  OrderedDict()
    namedtuple(typename, field_names)  ChainMap(*maps)`,
  heapq: `heappush(heap, item)  heappop(heap)  heapify(x)  heappushpop(heap, item)  heapreplace(heap, item)
    nlargest(n, iterable, key)  nsmallest(n, iterable, key)  merge(*iterables, key)`,
  bisect: `bisect_left(a, x, lo, hi)  bisect_right(a, x, lo, hi)  bisect(a, x, lo, hi)  insort(a, x)
    insort_left(a, x)  insort_right(a, x)`,
  itertools: `accumulate(iterable, func)  chain(*iterables)  combinations(iterable, r)  permutations(iterable, r)
    product(*iterables, repeat)  combinations_with_replacement(iterable, r)  count(start, step)  cycle(iterable)
    groupby(iterable, key)  islice(iterable, start, stop)  pairwise(iterable)  repeat(object, times)
    zip_longest(*iterables, fillvalue)  takewhile(predicate, iterable)  dropwhile(predicate, iterable)
    filterfalse(function, iterable)  starmap(function, iterable)  compress(data, selectors)  tee(iterable, n)
    batched(iterable, n)`,
  functools: `lru_cache(maxsize)  cache(function)  reduce(function, iterable, initial)  cmp_to_key(function)
    partial(function, *args)  wraps(wrapped)  cached_property(function)  total_ordering(cls)  singledispatch(function)`,
  math: `ceil(x)  floor(x)  sqrt(x)  isqrt(n)  gcd(*integers)  lcm(*integers)  inf  pi  e  nan  tau  log(x, base)  log2(x)
    log10(x)  exp(x)  pow(x, y)  factorial(n)  comb(n, k)  perm(n, k)  prod(iterable, start)  hypot(*coordinates)
    dist(p, q)  fabs(x)  fmod(x, y)  fsum(seq)  trunc(x)  isclose(a, b)  isinf(x)  isnan(x)  isfinite(x)  copysign(x, y)
    sin(x)  cos(x)  tan(x)  asin(x)  acos(x)  atan(x)  atan2(y, x)  degrees(x)  radians(x)`,
  string: `ascii_lowercase  ascii_uppercase  ascii_letters  digits  hexdigits  octdigits  punctuation  whitespace
    printable  capwords(s, sep)  Template(template)`,
  re: `compile(pattern, flags)  match(pattern, string)  fullmatch(pattern, string)  search(pattern, string)
    findall(pattern, string)  finditer(pattern, string)  sub(pattern, repl, string)  subn(pattern, repl, string)
    split(pattern, string)  escape(pattern)  IGNORECASE  MULTILINE  DOTALL  VERBOSE  Match  Pattern`,
  typing: `List  Dict  Set  Tuple  Optional  Union  Any  Callable  Iterable  Iterator  Generator  Sequence  Mapping
    MutableMapping  DefaultDict  Deque  Counter  OrderedDict  FrozenSet  Type  TypeVar(name)  Generic  NamedTuple
    TypedDict  Protocol  Literal  Final  ClassVar  Annotated  Hashable  Self  NoReturn  cast(typ, val)  overload(func)`,
  random: `random()  randint(a, b)  randrange(start, stop, step)  choice(seq)  choices(population, weights, k)
    shuffle(x)  sample(population, k)  uniform(a, b)  seed(a)  gauss(mu, sigma)  getrandbits(k)`,
  sys: `stdin  stdout  stderr  argv  maxsize  setrecursionlimit(limit)  getrecursionlimit()  exit(status)
    getsizeof(object)  path  modules  version`,
  os: `environ  path  getcwd()  listdir(path)  makedirs(name, exist_ok)  remove(path)  rename(src, dst)  getenv(key, default)
    walk(top)`,
  operator: `itemgetter(*items)  attrgetter(*attrs)  methodcaller(name, *args)  add(a, b)  sub(a, b)  mul(a, b)
    truediv(a, b)  floordiv(a, b)  mod(a, b)  neg(a)  xor(a, b)  and_(a, b)  or_(a, b)  eq(a, b)  lt(a, b)  gt(a, b)`,
  copy: 'copy(x)  deepcopy(x)',
  json: 'dumps(obj, indent)  loads(s)  dump(obj, fp, indent)  load(fp)',
  time: 'time()  perf_counter()  monotonic()  sleep(seconds)  strftime(format)  process_time()',
  datetime: 'datetime  date  time  timedelta  timezone',
  dataclasses: 'dataclass(cls, frozen, order)  field(default, default_factory)  asdict(obj)  astuple(obj)  replace(obj)',
  enum: 'Enum  IntEnum  Flag  auto()  unique(enumeration)',
  abc: 'ABC  abstractmethod(funcobj)',
  statistics: 'mean(data)  median(data)  mode(data)  multimode(data)  stdev(data)  variance(data)',
  fractions: 'Fraction(numerator, denominator)',
  decimal: 'Decimal(value)  getcontext()',
  io: 'StringIO(initial_value)  BytesIO(initial_bytes)',
});

/** The modules whose names are suggested by themselves, as if they had been imported. */
export const USUAL = ['collections', 'heapq', 'bisect', 'itertools', 'functools', 'math', 'string', 're', 'typing', 'random'];
// Names that say too little without their module, or mean something else on their own.
export const ONLY_INSIDE = new Set(`bisect compile count match merge product random re repeat e pi nan tau pow log exp split
  string search sub escape seed sample choice choices uniform gauss sin cos tan asin acos atan atan2 copysign fmod fsum fabs
  trunc digits printable punctuation whitespace Counter OrderedDict compress cycle dist degrees radians tee perm comb prod
  hypot isinf isnan isfinite isclose log2 log10 Template Match Pattern cast overload subn fullmatch finditer findall
  getrandbits randrange shuffle batched starmap capwords octdigits hexdigits IGNORECASE MULTILINE DOTALL VERBOSE`.split(/\s+/));

const DICT = `get(key, default)  items()  keys()  values()  pop(key, default)  setdefault(key, default)  update(other)  popitem()
  copy()  clear()  fromkeys(iterable, value)`;
export const METHODS = lists({
  list: `append(x)  pop(i)  sort(key, reverse)  extend(iterable)  insert(i, x)  remove(x)  reverse()  index(x)  count(x)  copy()
    clear()`,
  dict: DICT,
  set: `add(x)  remove(x)  discard(x)  pop()  update(*others)  union(*others)  intersection(*others)  difference(*others)
    symmetric_difference(other)  issubset(other)  issuperset(other)  isdisjoint(other)  intersection_update(*others)
    difference_update(*others)  symmetric_difference_update(other)  copy()  clear()`,
  str: `split(sep, maxsplit)  join(iterable)  strip(chars)  lower()  upper()  replace(old, new)  startswith(prefix)
    endswith(suffix)  find(sub)  index(sub)  count(sub)  isalnum()  isalpha()  isdigit()  islower()  isupper()  isspace()
    isnumeric()  isdecimal()  isidentifier()  istitle()  lstrip(chars)  rstrip(chars)  rsplit(sep, maxsplit)  splitlines()
    title()  capitalize()  swapcase()  casefold()  zfill(width)  center(width)  ljust(width)  rjust(width)  partition(sep)
    rpartition(sep)  rfind(sub)  rindex(sub)  format(*args)  removeprefix(prefix)  removesuffix(suffix)  encode(encoding)
    translate(table)  maketrans(x, y)  expandtabs(tabsize)`,
  deque: `append(x)  appendleft(x)  pop()  popleft()  extend(iterable)  extendleft(iterable)  rotate(n)  remove(x)  reverse()
    insert(i, x)  index(x)  count(x)  copy()  clear()  maxlen`,
  Counter: `most_common(n)  elements()  subtract(other)  total()  ${DICT}`,
  defaultdict: `${DICT}  default_factory`,
  OrderedDict: `move_to_end(key, last)  ${DICT}`,
  tuple: 'count(x)  index(x)',
  range: 'count(x)  index(x)  start  stop  step',
  int: 'bit_length()  bit_count()  to_bytes(length, byteorder)  from_bytes(bytes, byteorder)',
  float: 'is_integer()  as_integer_ratio()  hex()',
  file: 'read()  readline()  readlines()  write(text)  writelines(lines)  close()  flush()  seek(offset)',
  Match: 'group(*groups)  groups()  groupdict()  start(group)  end(group)  span(group)',
  Pattern: `match(string)  search(string)  fullmatch(string)  findall(string)  finditer(string)  sub(repl, string)
    split(string)`,
  // Nobody has to define these in a practice problem.
  ListNode: 'val  next',
  TreeNode: 'val  left  right',
  SinglyLinkedListNode: 'data  next',
  DoublyLinkedListNode: 'data  next  prev',
  Node: 'val  next  left  right  children  neighbors  data  key  value  prev  parent  child  random',
});

// What people call things, for when nothing else tells what they are.
const CALLED = Object.entries({
  Node: 'root node head tail cur curr current prev nxt slow fast dummy parent child left right neighbor nei l ancestor leaf sibling',
  list: `nums arr array numbers res result results ans answer output path stack lst items values matrix grid board intervals
    points words strs tokens prices heights row rows edges queries merged heap`,
  str: 's t word text string line ch char token name sentence pattern prefix suffix digit letter substring',
  deque: 'q queue dq',
  dict: 'graph adj memo cache counts freq lookup mapping indegree parents',
  set: 'seen visited',
}).flatMap(([kind, names]) => names.split(/\s+/).map((name) => [name, kind]));
const KINDS = new Map(CALLED);
/** The kind of thing a name like "nums" or "root2" usually stands for, if any. */
export const usualKind = (name) => KINDS.get(name.replace(/\d+$/, '').toLowerCase());

/** Names of attributes that are complete, though some method begins with them, too: "key", "low". */
export const ATTRIBUTES = new Set(`cap case data diff end form idx index item key left len low max min name next num part pos prev
  rank rem rev right row set size start str sum sym top total up val value width`.split(/\s+/));

/** What goes into the brackets of the built-in functions. */
export const SIGNATURES = Object.fromEntries(list(`abs(x)  all(iterable)  any(iterable)  bin(number)  bool(x)  bytes(source)
  callable(obj)  chr(i)  complex(real, imag)  dict()  dir(object)  divmod(a, b)  enumerate(iterable, start)  eval(source)
  filter(function, iterable)  float(x)  format(value, spec)  frozenset(iterable)  getattr(object, name, default)  globals()
  hasattr(object, name)  hash(object)  help()  hex(number)  id(object)  input(prompt)  int(x, base)  isinstance(object, type)
  issubclass(class, type)  iter(iterable)  len(obj)  list(iterable)  locals()  map(function, *iterables)
  max(*args, key, default)  min(*args, key, default)  next(iterator, default)  object()  oct(number)  open(file, mode)  ord(c)
  pow(base, exp, mod)  print(*args, sep, end)  range(start, stop, step)  repr(obj)  reversed(sequence)  round(number, ndigits)
  set(iterable)  setattr(object, name, value)  slice(start, stop, step)  sorted(iterable, key, reverse)  str(object)
  sum(iterable, start)  super()  tuple(iterable)  type(object)  vars(object)  zip(*iterables, strict)`)
  .map(({ name, args }) => [name, args]));

/** Names inside the brackets of a call that are given by name only: sorted(x, key=…). */
export const KEYWORD_ARGS = {
  __proto__: null,
  sorted: ['key', 'reverse'], sort: ['key', 'reverse'], max: ['key', 'default'], min: ['key', 'default'],
  print: ['sep', 'end', 'file', 'flush'], enumerate: ['start'], zip: ['strict'], deque: ['maxlen'], int: ['base'], sum: ['start'],
  nlargest: ['key'], nsmallest: ['key'], groupby: ['key'], accumulate: ['initial'], zip_longest: ['fillvalue'],
  product: ['repeat'], lru_cache: ['maxsize'], dataclass: ['frozen', 'order', 'slots'], field: ['default', 'default_factory'],
  bisect_left: ['key'], bisect_right: ['key'], insort: ['key'], split: ['maxsplit'], choices: ['weights', 'k'],
};

/** The methods a class of one's own is most often given. */
export const DUNDERS = list(`__init__(self)  __repr__(self)  __str__(self)  __len__(self)  __eq__(self, other)  __lt__(self, other)
  __hash__(self)  __iter__(self)  __next__(self)  __getitem__(self, key)  __setitem__(self, key, value)
  __contains__(self, item)  __call__(self)  __enter__(self)  __exit__(self, *exc)  __add__(self, other)  __bool__(self)`);

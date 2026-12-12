// The parts of the editor that need no browser: reading the structure of a note, lists,
// and later the languages. Run with: node --test test/editor.test.js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const load = (name) => import(path.join(__dirname, '..', 'public', 'js', 'editor', name));

// A note with "|" where the cursor is (or with two of them around a selection).
function parse(marked) {
  const places = [];
  const lines = marked.split('\n').map((text, line) => {
    let out = text;
    for (let ch = out.indexOf('|'); ch >= 0; ch = out.indexOf('|')) {
      places.push({ line, ch });
      out = out.slice(0, ch) + out.slice(ch + 1);
    }
    return out;
  });
  return { lines, at: places[0], to: places[1] || places[0] };
}
const show = ({ lines, line, ch }) => (line === undefined ? lines : lines.map((text, n) => (n === line ? `${text.slice(0, ch)}|${text.slice(ch)}` : text))).join('\n');

test('reading a note: code blocks, with what is around them', async () => {
  const { scan, codeAt, isCode, codeLines } = await load('blocks.js');
  const one = scan(['text', '```python', 'x = 1', '', 'y', '```', 'after']);
  assert.equal(one.blocks.length, 1);
  assert.deepEqual([one.blocks[0].open, one.blocks[0].close, one.blocks[0].word, one.blocks[0].lang.id], [1, 5, 'python', 'python']);
  assert.deepEqual(one.lines.map((_, n) => isCode(one, n)), [false, false, true, true, true, false, false]);
  assert.equal(codeAt(one, 5), one.blocks[0]);
  assert.deepEqual(codeLines(one, one.blocks[0]), ['x = 1', '', 'y']);

  // In a list and in a quote, the code begins after what they put before each line.
  const list = scan(['- item', '  ```js', '  a', '    b', '  ```', '- next']);
  assert.deepEqual(codeLines(list, list.blocks[0]), ['a', '  b']);
  assert.equal(list.blocks[0].prefix, '  ');
  assert.equal(list.blocks[0].close, 4);
  const onMarker = scan(['1. ```', '   a', '   ```', '2. x']);
  assert.equal(onMarker.blocks[0].prefix, '   ');
  assert.deepEqual(codeLines(onMarker, onMarker.blocks[0]), ['a']);
  const quote = scan(['> ```', '> a', '>  b', '> ```', 'x']);
  assert.equal(quote.blocks[0].prefix, '> ');
  assert.deepEqual(codeLines(quote, quote.blocks[0]), ['a', ' b']);

  // A block ends with the list or quote around it, and may never be closed.
  const ended = scan(['> ```', '> a', 'text', '```', 'b']);
  assert.deepEqual(ended.blocks.map((b) => [b.open, b.close, b.end]), [[0, -1, 1], [3, -1, 4]]);
  // Longer fences hold shorter ones, and a fence with a word does not close a block.
  const nested = scan(['````md', '```js', 'a', '```', '````', 'b']);
  assert.deepEqual(nested.blocks.map((b) => [b.open, b.close]), [[0, 4]]);
  const word = scan(['```', '```js', '```']);
  assert.deepEqual(word.blocks.map((b) => [b.open, b.close]), [[0, 2]]);
  const tilde = scan(['~~~py', '```', '~~~', '']);
  assert.deepEqual(tilde.blocks.map((b) => [b.open, b.close, b.fence, b.lang.id]), [[0, 2, '~~~', 'python']]);
  // Four spaces make it plain indented text.
  assert.equal(scan(['    ```', 'x']).blocks.length, 0);
  assert.equal(scan(['`` a', '```a`b', 'x ```']).blocks.length, 0);
});

test('reading a note: formulas and lists', async () => {
  const { scan } = await load('blocks.js');
  const math = scan(['$$', 'x', '- y', '$$', '$$z$$', '$$', 'never closed']);
  assert.deepEqual(math.blocks.map((b) => [b.kind, b.open, b.close]), [['math', 0, 3], ['math', 4, 4]]);
  assert.equal(math.info[2].item, null);

  const { info } = scan(['1. a', '   - [x] b', '', '   - c', '2. d', '', 'text', '- [ ] e']);
  const items = info.map((l) => l.item).filter(Boolean);
  assert.deepEqual(items.map((i) => [i.marker, i.col, i.content, i.body, i.task]), [
    ['1.', 0, 3, 3, false], ['-', 3, 5, 9, true], ['-', 3, 5, 5, false], ['2.', 0, 3, 3, false], ['-', 0, 2, 6, true],
  ]);
  assert.equal(items[1].parent, items[0]);
  assert.equal(items[2].above, items[1]);
  assert.equal(items[3].above, items[0]);
  assert.equal(items[4].above, null);
  // Text right below an item carries it on; a rule is not a list.
  assert.equal(scan(['- a', 'lazy', '- b']).info[2].item.above.line, 0);
  assert.equal(scan(['- - -']).info[0].item, null);
  assert.deepEqual(scan(['> - a', '>   - b']).info[1].stack.length, 3);
});

test('Enter in lists and quotes', async () => {
  const { scan } = await load('blocks.js');
  const { enterKey } = await load('lists.js');
  const enter = (marked) => {
    const { lines, at } = parse(marked);
    const done = enterKey(scan(lines), at.line, at.ch);
    return done && show(done);
  };
  const cases = {
    '- a|': '- a\n- |',
    '* a|': '* a\n* |',
    '+ a|': '+ a\n+ |',
    '1. a|': '1. a\n2. |',
    '9) a|': '9) a\n10) |',
    '-   a|': '-   a\n-   |',
    '- [ ] a|': '- [ ] a\n- [ ] |',
    '- [x] a|': '- [x] a\n- [ ] |',
    '3. [x] a|': '3. [x] a\n4. [ ] |',
    '> a|': '> a\n> |',
    '>a|': '>a\n> |',
    '> > a|': '> > a\n> > |',
    '> - a|': '> - a\n> - |',
    '- a\n  - b|': '- a\n  - b\n  - |',
    '- a\n  more|': '- a\n  more\n  |',
    '- > a|': '- > a\n  > |',
    '\t- a|': null,
    '- a\n\t- b|': '- a\n\t- b\n\t- |',
    // In the middle of an item, and at its very start.
    '- one| two': '- one\n- |two',
    '1. one |two\n2. x': '1. one \n2. |two\n3. x',
    '- |a': '- \n- |a',
    '|- a': '\n|- a',
    '- a\n  |- b': '- a\n\n  |- b',
    // Numbers below move up, and what is under them stays under them.
    '1. a|\n2. b\n3. c': '1. a\n2. |\n3. b\n4. c',
    '1. a|\n1. b': '1. a\n1. |\n1. b',
    '8. a|\n9. b\n   - under\n10. c': '8. a\n9. |\n10. b\n    - under\n11. c',
    '1. a\n   1. x|\n   2. y\n2. b': '1. a\n   1. x\n   2. |\n   3. y\n2. b',
    // With others under it, the new item is the first of them.
    '- a|\n  - b': '- a\n  - |\n  - b',
    '1. a|\n   - b\n2. c': '1. a\n   - |\n   - b\n2. c',
    '- a\n  - b|\n- c': '- a\n  - b\n  - |\n- c',
    // An empty item steps out one level, then out of the list.
    '- a\n  - b\n  - |': '- a\n  - b\n- |',
    '1. a\n   - b\n   - |\n2. c': '1. a\n   - b\n2. |\n3. c',
    '1. a\n   1. x\n   2. |\n   3. y': '1. a\n   1. x\n2. |\n   1. y',
    '- [x] a\n  - |': '- [x] a\n- [ ] |',
    '- a\n- |': '- a\n\n|',
    '1. a\n2. |': '1. a\n\n|',
    '- |': '|',
    'text\n- |': 'text\n\n|',
    '1. a\n2. |\n3. b': '1. a\n\n|\n2. b',
    '> - a\n> - |': '> - a\n>\n> |',
    '> a\n> |': '> a\n\n|',
    '> > a\n> > |': '> > a\n>\n> |',
    '- [ ] |': '|',
    // Nothing of the kind.
    'text|': null,
    '-|': null,
    '42.|': null,
    '---|': null,
    '```\n- a|\n```': null,
    '- ```\n  - a|\n  ```': null,
    '$$\n- a|\n$$': null,
  };
  for (const [before, after] of Object.entries(cases)) assert.equal(enter(before), after, JSON.stringify(before));
});

test('Shift+Enter stays in the item', async () => {
  const { scan } = await load('blocks.js');
  const { breakKey } = await load('lists.js');
  const run = (marked) => { const { lines, at } = parse(marked); const done = breakKey(scan(lines), at.line, at.ch); return done && show(done); };
  assert.equal(run('- a|b'), '- a\n  |b');
  assert.equal(run('12. a|'), '12. a\n    |');
  assert.equal(run('- [ ] a|'), '- [ ] a\n  |');
  assert.equal(run('> a|'), '> a\n> |');
  assert.equal(run('a|'), null);
});

test('Tab and Shift+Tab move items with what is under them', async () => {
  const { scan } = await load('blocks.js');
  const { indentItems, outdentItems } = await load('lists.js');
  const run = (fn) => (marked) => {
    const { lines, at, to } = parse(marked);
    const done = fn(scan(lines), at.line, to.line);
    return done && done.lines.join('\n');
  };
  const tab = run(indentItems);
  const back = run(outdentItems);
  const tabs = {
    '- a\n- b|': '- a\n  - b',
    '1. a\n2. b|': '1. a\n   1. b',
    '1. a\n2. b|\n3. c\n4. d': '1. a\n   1. b\n2. c\n3. d',
    '10. a\n11. b|': '10. a\n    1. b',
    '- a\n  - x\n- b|': '- a\n  - x\n  - b',
    '1. a\n   - x\n2. b|\n3. c': '1. a\n   - x\n   - b\n2. c',
    '1. a\n   1. x\n2. b|': '1. a\n   1. x\n   2. b',
    '- a\n- b|\n  - under\n\n  more\n- c': '- a\n  - b\n    - under\n\n    more\n- c',
    '- a\n  - x\n    - y\n- b|': '- a\n  - x\n    - y\n  - b',
    '- [ ] a\n- [x] b|': '- [ ] a\n  - [x] b',
    '> - a\n> - b|': '> - a\n>   - b',
    '- a\n\t- x\n- b|': '- a\n\t- x\n\t- b',
    // The first item has nothing to go under.
    '- a|\n- b': '- a\n- b',
    '- a\n  - b|': '- a\n  - b',
    // Several at once.
    '- a\n- |b\n- c|\n- d': '- a\n  - b\n  - c\n- d',
    '1. a\n2. |b\n3. c|\n4. d': '1. a\n   1. b\n   2. c\n2. d',
    '- a\n- |b\n  - c|': '- a\n  - b\n    - c',
  };
  for (const [before, after] of Object.entries(tabs)) assert.equal(tab(before), after, `Tab ${JSON.stringify(before)}`);
  assert.equal(tab('text|'), null);

  const backs = {
    '- a\n  - b|': '- a\n- b',
    '1. a\n   1. b|\n2. c': '1. a\n2. b\n3. c',
    '1. a\n   - b|\n2. c': '1. a\n2. b\n3. c',
    '- a\n  - b|\n    - under': '- a\n- b\n  - under',
    '- a\n  - b|\n  - c': '- a\n- b\n  - c',
    '1. a\n   1. x|\n   2. y\n   3. z': '1. a\n2. x\n   1. y\n   2. z',
    '9. a\n   - x|\n   - y\n10. b': '9. a\n10. x\n    - y\n11. b',
    '- a\n  - |b\n  - c|': '- a\n- b\n- c',
    '  - a|': '- a',
    '> - a\n>   - b|': '> - a\n> - b',
    '- a|': '- a',
  };
  for (const [before, after] of Object.entries(backs)) assert.equal(back(before), after, `Shift+Tab ${JSON.stringify(before)}`);
  // There and back again.
  for (const note of ['- a\n- b|\n  - c\n- d', '1. a\n2. b|\n3. c', '- a\n  - x\n- b|\n  - c']) {
    const { lines, at } = parse(note);
    const there = indentItems(scan(lines), at.line, at.line).lines;
    assert.deepEqual(outdentItems(scan(there), at.line, at.line).lines, lines, note);
  }
});

test('Backspace after a marker', async () => {
  const { scan } = await load('blocks.js');
  const { backspaceKey } = await load('lists.js');
  const run = (marked) => { const { lines, at } = parse(marked); const done = backspaceKey(scan(lines), at.line, at.ch); return done && show(done); };
  assert.equal(run('- |a'), '|a');
  assert.equal(run('- [x] |a'), '|a');
  assert.equal(run('- a\n  - |b'), '- a\n  |b');
  assert.equal(run('- a\n  |b'), '- a\n|b');
  assert.equal(run('- a\n  - b\n    |c'), '- a\n  - b\n  |c');
  assert.equal(run('1. a\n2. |b\n3. c'), '1. a\n|b\n2. c');
  assert.equal(run('> |a'), '|a');
  assert.equal(run('> > |a'), '> |a');
  assert.equal(run('- a|'), null);
  assert.equal(run('|a'), null);
  assert.equal(run('```\n- |a\n```'), null);
});

// ---------- code ----------
// Code as [text, colour] pieces, read line by line as StreamLanguage does.
async function paint(code, word) {
  const { paintCode } = await load('syntax.js');
  return paintCode(code, word).map((line) => line.filter(([, c]) => c).map(([text, c]) => `${c.replace(/hljs-|tok-/g, '')}:${text}`));
}

test('Python: strings', async () => {
  const one = async (code) => (await paint(code, 'python'))[0];
  assert.deepEqual(await one(`a = "x" + 'y'`), ['string:"x"', "string:'y'"]);
  assert.deepEqual(await one(`rb'\\d' + R"\\" `), ["string:rb'\\d'", 'string:R"\\" ']);
  assert.deepEqual(await one(`'a\\'b' 1`), ["string:'a", "escape:\\'", "string:b'", 'number:1']);
  assert.deepEqual(await one(`print 'x`), ['built_in:print', "string:'x"]);
  // A letter before a quote is only a prefix when Python has such a one.
  assert.deepEqual(await one(`x"a"`), ['string:"a"']);
  // Over several lines; a string in single quotes ends with its line.
  assert.deepEqual(await paint(`s = """a\n'b' # c\nd""" + 1`, 'python'), [['string:"""a'], ["string:'b' # c"], ['string:d"""', 'number:1']]);
  assert.deepEqual(await paint(`s = 'a\nreturn 1`, 'python'), [["string:'a"], ['keyword:return', 'number:1']]);
  assert.deepEqual(await paint(`s = 'a\\\nb' + 1`, 'python'), [["string:'a", 'escape:\\'], ["string:b'", 'number:1']]);
  // What is in the braces of an f-string is Python again.
  assert.deepEqual(await one(`f"a{x + 1}b"`), ['string:f"a', 'escape:{', 'number:1', 'escape:}', 'string:b"']);
  assert.deepEqual(await one(`f"{{a}} {d["k"]:>{w}} {x!r}"`), [
    'string:f"{{a}} ', 'escape:{', 'string:"k"', 'string:>', 'escape:{', 'escape:}}', 'string: ', 'escape:{', 'escape:}', 'string:"',
  ]);
  assert.deepEqual(await one(`f"{{{x}}}"`), ['string:f"{{', 'escape:{', 'escape:}', 'string:}}"']);
  assert.deepEqual(await one(`rf"\\d{1}\\{2}"`), ['string:rf"\\d', 'escape:{', 'number:1', 'escape:}', 'string:\\', 'escape:{', 'number:2', 'escape:}', 'string:"']);
  assert.deepEqual(await one(`f"{ {'a': 1}['a'] }" + x`), ['string:f"', 'escape:{', "string:'a'", 'number:1', "string:'a'", 'escape:}', 'string:"']);
  assert.deepEqual(await paint(`f"{x\ny = 1`, 'python'), [['string:f"', 'escape:{'], ['number:1']]);
});

test('Python: words', async () => {
  const one = async (code) => (await paint(code, 'python'))[0];
  assert.deepEqual(await one('async def solve(self, nums, *args, k=3, **kw) -> int: pass'), [
    'keyword:async', 'keyword:def', 'title:solve', 'variable:self', 'params:nums', 'params:args', 'params:k', 'number:3', 'params:kw',
    'built_in:int', 'keyword:pass',
  ]);
  // Annotations and defaults are not parameters, whatever brackets they hold.
  assert.deepEqual(await one('def f(a: dict[str, int] = {}, b=g(1, c)): return d'), [
    'keyword:def', 'title:f', 'params:a', 'built_in:dict', 'built_in:str', 'built_in:int', 'params:b', 'number:1', 'keyword:return',
  ]);
  assert.deepEqual(await one('class LRUCache(OrderedDict):'), ['keyword:class', 'title:LRUCache', 'type:OrderedDict']);
  assert.deepEqual(await one('@app.route("/x")'), ['meta:@app.route', 'string:"/x"']);
  assert.deepEqual(await one('a @ b'), []);
  assert.deepEqual(await one('raise ValueError if x is not None else TypeError'), [
    'keyword:raise', 'type:ValueError', 'keyword:if', 'keyword:is', 'keyword:not', 'literal:None', 'keyword:else', 'type:TypeError',
  ]);
  assert.deepEqual(await one('self.print(print)  # print'), ['variable:self', 'built_in:print', 'comment:# print']);
  // match, case and type are keywords only where they can be nothing else.
  assert.deepEqual(await paint('match point:\n    case (0, _): x\nmatch = case\nmatch.group(1)\ntype(x)\ntype P = int', 'python'), [
    ['keyword:match'], ['keyword:case', 'number:0'], [], ['number:1'], ['built_in:type'], ['keyword:type', 'built_in:int'],
  ]);
  assert.deepEqual((await one('0xFF 0b1_0 0o17 1_000 1.5e-3 .5 3j 1..real 10.')).map((t) => t.slice(7)), [
    '0xFF', '0b1_0', '0o17', '1_000', '1.5e-3', '.5', '3j', '1.', '10.',
  ]);
  assert.deepEqual(await one('café = 1'), ['number:1']);
});

test('other languages are coloured too', async () => {
  const { LANGUAGES } = await load('languages.js');
  const { paintCode } = await load('syntax.js');
  const samples = {
    java: ['public int f() { return 1; } // c', ['keyword:public', 'type:int', 'title:f', 'keyword:return', 'number:1', 'comment:// c']],
    c: ['#include <stdio.h>', ['meta:#include <stdio.h>']],
    cpp: ['auto v = R"x(a" )x" + 1;', ['keyword:auto', 'string:R"x(a" )x"', 'number:1']],
    'c#': ['var s = $"a {b}";', ['keyword:var', 'string:$"a ', 'variable:{b}', 'string:"']],
    go: ['func (s *Stack) Push(x int) {}', ['keyword:func', 'type:Stack', 'title:Push', 'type:int']],
    rust: [`let c: &'a str = 'x';`, ['keyword:let', "meta:'a", 'type:str', "string:'x'"]],
    kotlin: ['fun f() = "a $b"', ['keyword:fun', 'title:f', 'string:"a ', 'variable:$b', 'string:"']],
    swift: ['let s = "a \\(b)"', ['keyword:let', 'string:"a ', 'variable:\\(b)', 'string:"']],
    sql: [`select count(*) from t where a = 'x' -- c`, ['keyword:select', 'built_in:count', 'keyword:from', 'keyword:where', "string:'x'", 'comment:-- c']],
    sh: ['if [ -f "$x" ]; then echo 1; fi # c', ['keyword:if', 'attr:-f', 'string:"', 'variable:$x', 'string:"', 'keyword:then', 'built_in:echo', 'number:1', 'keyword:fi', 'comment:# c']],
    json: ['{"a": [1, true, "b"]}', ['attr:"a"', 'number:1', 'literal:true', 'string:"b"']],
    yml: ['a: "b" # c', ['attr:a', 'string:"b"', 'comment:# c']],
    js: ['const f = (a) => `x${a}`;', ['keyword:const', 'string:`x', 'escape:${', 'escape:}', 'string:`']],
    ts: ['let x: number = null', ['keyword:let', 'type:number', 'literal:null']],
    tsx: ['const a = <b c="d">e</b>', ['keyword:const', 'tag:<', 'name:b', 'attr:c', 'string:"d"', 'tag:>', 'tag:</', 'name:b', 'tag:>']],
  };
  for (const [word, [code, colors]] of Object.entries(samples)) assert.deepEqual((await paint(code, word))[0], colors, word);
  // Whatever is in a block, no text is lost, and every line stays one.
  const text = 'a "b\n\'c` ${d /* e\n# f // g\n\t<h i="j">\n}) k: [\n\n\\';
  for (const { id } of LANGUAGES) {
    const lines = paintCode(text, id);
    if (lines) assert.equal(lines.map((l) => l.map(([t]) => t).join('')).join('\n'), text, id);
  }
  assert.equal(paintCode('x', 'nonsense'), null);
});

test('code that keeps a parser busy stays without colours, so that its page opens', async () => {
  const { paintCode } = await load('syntax.js');
  for (const [word, piece] of [['ts', '*'], ['js', '+'], ['js', '<'], ['yaml', 'a '], ['yaml', ' ']]) {
    const code = `${piece.repeat(40000 / piece.length)}z\nlast`;
    const from = Date.now();
    const lines = paintCode(code, word);
    assert.ok(Date.now() - from < 4000, `${word} ${piece} took ${Date.now() - from} ms`);
    assert.equal(lines.map((line) => line.map(([text]) => text).join('')).join('\n'), code);
  }
});

// Press Enter in code: "|" is the cursor, before and after.
async function enterIn(word, marked) {
  const { newline, unitOf } = await load('indent.js');
  const { findLanguage } = await load('languages.js');
  const lang = findLanguage(word);
  const { lines, at } = parse(marked);
  const [before, after] = [lines[at.line].slice(0, at.ch), lines[at.line].slice(at.ch)];
  const { indent, close } = newline(lang, lines.slice(0, at.line), before, after, unitOf(lang, lines));
  const fresh = close === undefined ? [before, `${indent}|${before.trim() ? after.trimStart() : after}`] : [before, `${indent}|`, close + after];
  return [...lines.slice(0, at.line), ...fresh, ...lines.slice(at.line + 1)].join('\n');
}

test('Enter in Python', async () => {
  const cases = {
    'x = 1|': 'x = 1\n|',
    'if x:|': 'if x:\n    |',
    'def f(a, b):|': 'def f(a, b):\n    |',
    'class A:|': 'class A:\n    |',
    'for i in range(3):  # why|': 'for i in range(3):  # why\n    |',
    'async def f():|': 'async def f():\n    |',
    '    x = 1|': '    x = 1\n    |',
    'if x:\n    while y:|': 'if x:\n    while y:\n        |',
    // A colon that does not open a block.
    'x = {1:|': 'x = {1:\n     |',
    'x: int = 3|': 'x: int = 3\n|',
    'x[1:|': 'x[1:\n  |',
    'f = lambda:|': 'f = lambda:\n|',
    'if x: y = 1|': 'if x: y = 1\n|',
    "s = 'if x:'|": "s = 'if x:'\n|",
    '# if x:|': '# if x:\n|',
    // After the end of a block the next line steps out.
    'def f():\n    return 1|': 'def f():\n    return 1\n|',
    'def f():\n    if x:\n        return|': 'def f():\n    if x:\n        return\n    |',
    'for x in y:\n    if x:\n        break|': 'for x in y:\n    if x:\n        break\n    |',
    'for x in y:\n    continue|': 'for x in y:\n    continue\n|',
    'class A:\n    pass|': 'class A:\n    pass\n|',
    'def f():\n    raise ValueError("x")  # c|': 'def f():\n    raise ValueError("x")  # c\n|',
    'def f():\n    if x: return 1|': 'def f():\n    if x: return 1\n    |',
    'def f():\n    returned = 1|': 'def f():\n    returned = 1\n    |',
    'return 1|': 'return 1\n|',
    // Brackets: a hanging one indents, a filled one lines up.
    'x = [|': 'x = [\n    |',
    'x = [|]': 'x = [\n    |\n]',
    'x = {|}': 'x = {\n    |\n}',
    'f(|)': 'f(\n    |\n)',
    'f(a,|': 'f(a,\n  |',
    'f(a,|)': 'f(a,\n  |)',
    'f(a, | b)': 'f(a, \n  |b)',
    'foo(a, bar(b,|': 'foo(a, bar(b,\n           |',
    'x = [\n    1,|': 'x = [\n    1,\n    |',
    'x = [\n    1,|]': 'x = [\n    1,\n|]',
    'x = [\n    1,\n    2|\n]': 'x = [\n    1,\n    2\n    |\n]',
    'x = [  # all of them|': 'x = [  # all of them\n    |',
    'def f(\n    a,\n    b,\n):|': 'def f(\n    a,\n    b,\n):\n    |',
    'def f(a,\n      b):|': 'def f(a,\n      b):\n    |',
    'def f():\n    return g(a,\n             b)|': 'def f():\n    return g(a,\n             b)\n|',
    'def f():\n    return [|]': 'def f():\n    return [\n        |\n    ]',
    'if (a and\n    b):|': 'if (a and\n    b):\n    |',
    // Strings over several lines keep what the line has.
    'def f():\n    """Doc.|': 'def f():\n    """Doc.\n    |',
    'def f():\n    """Doc.\n\n    More.|\n    """': 'def f():\n    """Doc.\n\n    More.\n    |\n    """',
    'def f():\n    """Doc."""|': 'def f():\n    """Doc."""\n    |',
    'x = """a\nif b:|\n"""': 'x = """a\nif b:\n|\n"""',
    'x = """|"""': 'x = """\n|\n"""',
    // A backslash carries the line on.
    'x = 1 + \\|': 'x = 1 + \\\n    |',
    'if a and \\\n        b:|': 'if a and \\\n        b:\n    |',
    // In the middle of a line and at its start.
    'if x: |y = 1': 'if x: \n    |y = 1',
    'x = 1|  # c': 'x = 1\n|# c',
    '    |x = 1': '    \n    |x = 1',
    '|x = 1': '\n|x = 1',
    '    |': '    \n    |',
    // Two blanks, when that is what the code uses.
    'if a:\n  if b:|': 'if a:\n  if b:\n    |',
    'if a:\n\tif b:|': 'if a:\n\tif b:\n\t\t|',
    "print(f'{x}:')|": "print(f'{x}:')\n|",
    'match x:\n    case 1:|': 'match x:\n    case 1:\n        |',
    'else:|': 'else:\n    |',
    'x = {\n    "a": [|],\n}': 'x = {\n    "a": [\n        |\n    ],\n}',
  };
  for (const [before, after] of Object.entries(cases)) assert.equal(await enterIn('python', before), after, JSON.stringify(before));
});

test('Enter in other languages', async () => {
  const cases = {
    java: {
      'int f() {|}': 'int f() {\n    |\n}',
      'int f() {|': 'int f() {\n    |',
      'class A {\n    int f() {|}\n}': 'class A {\n    int f() {\n        |\n    }\n}',
      'f(a,|)': 'f(a,\n    |)',
      'f(a,\n    b,|)': 'f(a,\n    b,\n    |)',
      'f(a,\n    b);|': 'f(a,\n    b);\n|',
      'if (x)|': 'if (x)\n    |',
      'if (x)\n    return 1;|': 'if (x)\n    return 1;\n|',
      'int x = 1; // {|': 'int x = 1; // {\n|',
      "char c = '{';|": "char c = '{';\n|",
      'switch (x) {\n    case 1:|\n}': 'switch (x) {\n    case 1:\n        |\n}',
      'switch (x) {\n    case 1:\n        f();\n        break;|\n}': 'switch (x) {\n    case 1:\n        f();\n        break;\n    |\n}',
      'void f() {\n    return;|\n}': 'void f() {\n    return;\n    |\n}',
      '/**|*/': '/**\n * |\n */',
      '/**\n * a|\n */': '/**\n * a\n * |\n */',
      '} else {|}': '} else {\n    |\n}',
      's = """|"""': 's = """\n|\n"""',
    },
    js: {
      'const f = () => {|}': 'const f = () => {\n  |\n}',
      'const f = (x) =>|': 'const f = (x) =>\n  |',
      'f({|})': 'f({\n  |\n})',
      'f(() => {|});': 'f(() => {\n  |\n});',
      'const s = `a|`': 'const s = `a\n|`',
      'x = [1,|]': 'x = [1,\n  |]',
      'for (const a of b) {\n\tif (a) {|}\n}': 'for (const a of b) {\n\tif (a) {\n\t\t|\n\t}\n}',
    },
    go: { 'func f() {|}': 'func f() {\n\t|\n}', 'switch x {\ncase 1:|\n}': 'switch x {\ncase 1:\n\t|\n}' },
    rust: { 'match x {\n    Some(a) => a,|\n}': 'match x {\n    Some(a) => a,\n    |\n}', "fn f<'a>(x: &'a str) {|}": "fn f<'a>(x: &'a str) {\n    |\n}" },
    sh: {
      'if [ -f x ]; then|': 'if [ -f x ]; then\n  |',
      'for f in *; do|': 'for f in *; do\n  |',
      'case $x in|': 'case $x in\n  |',
      'f() {|}': 'f() {\n  |\n}',
      'echo "$#" # then|': 'echo "$#" # then\n|',
    },
    yaml: {
      'a:|': 'a:\n  |', 'a:\n  b: 1|': 'a:\n  b: 1\n  |', 'a: |\n': 'a: \n  |\n', '- a: 1|': '- a: 1\n  |', '- a|': '- a\n|', '- a:|': '- a:\n    |',
      'run: >|': 'run: >\n  |', '# a:|': '# a:\n|',
    },
    html: {
      '<div>|</div>': '<div>\n  |\n</div>', '<div>|': '<div>\n  |', '<br>|': '<br>\n|', '<p>a</p>|': '<p>a</p>\n|', '<ul>\n  <li>a</li>|\n</ul>': '<ul>\n  <li>a</li>\n  |\n</ul>',
      '<a href="x>y">|</a>': '<a href="x>y">\n  |\n</a>',
    },
    sql: { 'SELECT *|': 'SELECT *\n|', '  WHERE x = 1|': '  WHERE x = 1\n  |', 'CREATE TABLE t (|)': 'CREATE TABLE t (\n    |\n)' },
    json: { '{|}': '{\n  |\n}', '{\n  "a": [|]\n}': '{\n  "a": [\n    |\n  ]\n}' },
    ruby: { 'def f|': 'def f\n  |', 'x = 1 if y|': 'x = 1 if y\n|' },
    lua: { 'if x then|': 'if x then\n  |', 'function f()|': 'function f()\n  |' },
    text: { '  a|': '  a\n  |', 'if x:|': 'if x:\n|' },
  };
  for (const [word, list] of Object.entries(cases)) {
    for (const [before, after] of Object.entries(list)) assert.equal(await enterIn(word, before), after, `${word}: ${JSON.stringify(before)}`);
  }
});

test('lines that move while they are typed', async () => {
  const { reindent } = await load('indent.js');
  const { findLanguage } = await load('languages.js');
  const { blanks } = await load('indent.js');
  // `code` ends with the line being typed, its last character the one just typed.
  const type = (word, code, typed = code.at(-1)) => {
    const lines = (typed === '\n' ? code.slice(0, -1) : code).split('\n');
    const last = lines.pop();
    const lead = reindent(findLanguage(word), lines, last, typed);
    return lead === null ? null : [...lines, lead + last.slice(blanks(last).length)].join('\n');
  };
  const python = {
    'if a:\n    b\n    else:': 'if a:\n    b\nelse:',
    'if a:\n    b\nelse:': 'if a:\n    b\nelse:',
    'if a:\n    if b:\n        c\n        else:': 'if a:\n    if b:\n        c\n    else:',
    'if a:\n    if b:\n        c\n    else:': 'if a:\n    if b:\n        c\n    else:',
    'if a:\n    if b:\n        c\nelse:': 'if a:\n    if b:\n        c\nelse:',
    'for a in b:\n    c\n    else:': 'for a in b:\n    c\nelse:',
    'if a:\n    b\n    elif ': 'if a:\n    b\nelif ',
    'if a:\n    b\nelif c:\n    d\n    elif ': 'if a:\n    b\nelif c:\n    d\nelif ',
    'try:\n    a\n    except:': 'try:\n    a\nexcept:',
    'try:\n    a\n    except ': 'try:\n    a\nexcept ',
    'try:\n    a\nexcept B:\n    c\n    finally:': 'try:\n    a\nexcept B:\n    c\nfinally:',
    'try:\n    if a:\n        b\n        except ': 'try:\n    if a:\n        b\nexcept ',
    'try:\n    if a:\n        b\n    finally:': 'try:\n    if a:\n        b\nfinally:',
    'match x:\n    case 1:\n        a\n        case ': 'match x:\n    case 1:\n        a\n    case ',
    'match x:\n    case ': null,
    'case ': null,
    'x = 1\n    else:': null,
    'def f():\n    if a:\n        b\n\ndef g():\n    else:': null,
    'x = (1 if a\n     else:': null,
    'elsewhere:': null,
    // In a string it is only text.
    'if a:\n    """\n    else:': null,
    // A closing bracket goes where the line with its opener began.
    'x = [\n    1,\n    ]': 'x = [\n    1,\n]',
    'def f(\n    a,\n    )': 'def f(\n    a,\n)',
    'x = foo(a,\n        )': null,
    'x = 1\n    )': null,
  };
  for (const [code, want] of Object.entries(python)) {
    const got = type('python', code);
    assert.equal(got, want, JSON.stringify(code));
  }
  const java = {
    'void f() {\n    a();\n    }': 'void f() {\n    a();\n}',
    'f(\n    a\n    )': 'f(\n    a\n)',
    'x = "{\n    }': null,
    'switch (x) {\n    case 1:\n        a();\n        case 2:': 'switch (x) {\n    case 1:\n        a();\n    case 2:',
    'switch (x) {\n    case 1:\n        a();\n        default:': 'switch (x) {\n    case 1:\n        a();\n    default:',
  };
  for (const [code, want] of Object.entries(java)) assert.equal(type('java', code), want, JSON.stringify(code));
  assert.equal(type('sh', 'if a; then\n  b\n  fi\n', '\n'), 'if a; then\n  b\nfi');
  assert.equal(type('sh', 'for a in b; do\n  if c; then\n    d\n  fi\n  done\n', '\n'), 'for a in b; do\n  if c; then\n    d\n  fi\ndone');
  assert.equal(type('sh', 'if a; then\n  b\n  else\n', '\n'), 'if a; then\n  b\nelse');
  assert.equal(type('html', '<ul>\n  <li>a</li>\n  </ul>'), '<ul>\n  <li>a</li>\n</ul>');
  assert.equal(type('ruby', 'def f\n  if a\n    b\n  end\n  end\n', '\n'), 'def f\n  if a\n    b\n  end\nend');
  assert.equal(type('text', '(\n  )'), null);
});

test('one level of indentation', async () => {
  const { unitOf } = await load('indent.js');
  const { findLanguage } = await load('languages.js');
  const unit = (word, code) => unitOf(findLanguage(word), code.split('\n'));
  assert.equal(unit('python', ''), '    ');
  assert.equal(unit('python', 'if a:\n  b'), '  ');
  assert.equal(unit('python', 'if a:\n\tb'), '\t');
  assert.equal(unit('python', 'f(a,\n  b)'), '    ');
  assert.equal(unit('js', ''), '  ');
  assert.equal(unit('js', 'if (a) {\n    b\n}'), '    ');
  assert.equal(unit('go', ''), '\t');
});

test('a very long line of blanks does not hold up the typing', async () => {
  const { unitOf } = await load('indent.js');
  const { findLanguage } = await load('languages.js');
  const from = Date.now();
  assert.equal(unitOf(findLanguage('python'), ['if x:', '  y', `z${' '.repeat(100000)}z`]), '  ');
  assert.ok(Date.now() - from < 1000, `${Date.now() - from} ms`);
});

test('a pasted piece of code takes on the indentation of its place', async () => {
  const { fit } = await load('indent.js');
  const paste = (text, lead) => fit(text.split('\n'), lead).join('\n');
  assert.equal(paste('    def f():\n        return 1', '    '), '    def f():\n        return 1');
  assert.equal(paste('def f():\n    return 1', '    '), '    def f():\n        return 1');
  assert.equal(paste('def f():\n    return 1', ''), 'def f():\n    return 1');
  // Copied from the middle of its first line.
  assert.equal(paste('def f():\n        return 1', '    '), '    def f():\n        return 1');
  assert.equal(paste('x = 1\n        y = 2\n        return x', '    '), '    x = 1\n    y = 2\n    return x');
  assert.equal(paste('import x\n\ndef f():\n    return 1', '  '), '  import x\n\n  def f():\n      return 1');
  assert.equal(paste('        return x\n    def g():', ''), '    return x\ndef g():');
  assert.equal(paste('  x = 1', '        '), '        x = 1');
  assert.equal(paste('a\nb\n', '    '), '    a\n    b\n    ');
});

test('from a character of the rendered text to its place in the Markdown', async () => {
  const { align, bare } = await load('place.js');
  // "|" in the rendered text is the click; the result has it in the Markdown.
  const map = (line, rendered, from = 0, to = line.length) => {
    const at = rendered.indexOf('|');
    const ch = align(line, from, to, rendered.replace('|', ''), at);
    return ch === null ? null : `${line.slice(0, ch)}|${line.slice(ch)}`;
  };
  assert.equal(map('plain text', 'plain te|xt'), 'plain te|xt');
  assert.equal(map('plain text', '|plain text'), '|plain text');
  assert.equal(map('plain text', 'plain text|'), 'plain text|');
  assert.equal(map('a **bold** c', 'a bo|ld c'), 'a **bo|ld** c');
  assert.equal(map('a **bold** c', 'a bold |c'), 'a **bold** |c');
  assert.equal(map('a **bold** c', 'a |bold c'), 'a |**bold** c');
  assert.equal(map('**bold** c', '|bold c'), '**|bold** c');
  assert.equal(map('a **bold**', 'a bold|'), 'a **bold**|');
  assert.equal(map('***x*** ~~y~~ ==z==', 'x y |z'), '***x*** ~~y~~ |==z==');
  assert.equal(map('see [the link](https://a.b/in) in it', 'see the link in| it'), 'see [the link](https://a.b/in) in| it');
  assert.equal(map('see [the link](https://a.b/in) in it', 'see the l|ink in it'), 'see [the l|ink](https://a.b/in) in it');
  assert.equal(map('[[Binary Search]] next', 'Binary| Search next'), '[[Binary| Search]] next');
  assert.equal(map('[[Target|shown]] next', 'shown ne|xt'), '[[Target|shown]] ne|xt');
  assert.equal(map('`a*b` and *c*', 'a*b and |c'), '`a*b` and |*c*');
  assert.equal(map('``a`b`` c', 'a`b |c'), '``a`b`` |c');
  assert.equal(map('a \\* b', 'a * |b'), 'a \\* |b');
  assert.equal(map('$x^2$ is x', '￼ is |x'), '$x^2$ is |x');
  assert.equal(map('costs $5 and $10 now', 'costs $5 and $10 |now'), 'costs $5 and $10 |now');
  assert.equal(map('![alt](a.png) text', '￼ te|xt'), '![alt](a.png) te|xt');
  assert.equal(map('a &amp; b &lt; c', 'a & b < |c'), 'a &amp; b &lt; |c');
  assert.equal(map('a <b>b</b> c', 'a b |c'), 'a <b>b</b> |c');
  assert.equal(map('- 1 a 1 b', '1 a |1 b', 2), '- 1 a |1 b');
  assert.equal(map('| aa | bb |', 'b|b', 7, 9), '| aa | b|b |');
  assert.equal(map('nothing alike', 'xyz| xyz'), null);
  for (const line of ['a `b` $c$ ![d](e) [f](g) [[h]] <i> &amp; \\*', '`` ` `` <https://x.y> [a][b]']) assert.equal(bare(line).length, line.length);
  // A number that no character has is shown as one that stands for it.
  assert.equal(map('a &#99999999; b', 'a \ufffd |b'), 'a &#99999999; |b');
  assert.equal(map('a &#xFFFFFFFF; b', 'a \ufffd |b'), 'a &#xFFFFFFFF; |b');
  // A formula that goes on in the next line. (Thirty of these would take a minute if each
  // of them could be read in two ways, and forty a day.)
  const from = Date.now();
  assert.equal(bare(`$$ ${'\\pi'.repeat(28)}`), `$$ ${'\\pi'.repeat(28)}`);
  // In a very long line the words are looked for in the Markdown as it is.
  const long = '[['.repeat(30000);
  assert.equal(map(`${long} a **bold** word`, `${long} a bold wo|rd`), `${long} a **bold** wo|rd`);
  assert.ok(Date.now() - from < 1000, `${Date.now() - from} ms`);
});

test('Python: what is in front of a dot', async () => {
  const { analyse, typeBefore } = await load('python-types.js');
  // "|" is where the dot was typed (unless it stands between blanks, as in "int | None").
  const kind = (code) => {
    const at = code.search(/\|(?! None)/);
    const lines = `${code.slice(0, at)}.${code.slice(at + 1)}`.split('\n');
    const row = code.slice(0, at).split('\n').length - 1;
    const show = (type) => (type ? type.kind + (type.name ? `:${type.name}` : '') : null);
    return show(typeBefore(analyse(lines), row, at - (code.lastIndexOf('\n', at - 1) + 1)));
  };
  const is = (code, expected) => assert.equal(kind(code), expected, code);
  is('x = []\nx|', 'list');
  is('x = [0] * n\nx|', 'list');
  is('x = [[0] * m for _ in range(n)]\nx[0]|', 'list');
  is('x = {}\nx|', 'dict');
  is('x = {1: "a"}\nx[1]|', 'str');
  is('x = {1, 2}\nx|', 'set');
  is('x = {c: [] for c in s}\nx[c]|', 'list');
  is('x = {c for c in s}\nx|', 'set');
  is('x = set()\nx|', 'set');
  is('x = "a b"\nx|', 'str');
  is('x = f"{a}"\nx|', 'str');
  is('"".join(a)|', 'str');
  is('", "|', 'str');
  is('words = line.strip().split()\nwords|', null);
  is('line = input()\nline.strip().split()|', 'list');
  is('line = input()\nfor word in line.split():\n    word|', 'str');
  is('x = (1, "a")\nx|', 'tuple');
  is('a, b = [], {}\nb|', 'dict');
  is('a = b = set()\na|', 'set');
  is('q = deque([root])\nq|', 'deque');
  is('q = collections.deque()\nq|', 'deque');
  is('import collections as c\nq = c.Counter(s)\nq|', 'Counter');
  is('count = Counter(words)\nfor word, n in count.most_common(3):\n    n|', 'int');
  is('graph = defaultdict(list)\ngraph[a]|', 'list');
  is('graph = defaultdict(lambda: defaultdict(set))\ngraph[a][b]|', 'set');
  is('graph = defaultdict(list)\nfor node in graph[a]:\n    node|', null);
  is('heap = [(0, "a")]\ncost, name = heapq.heappop(heap)\nname|', 'str');
  is('heapq|', 'module:heapq');
  is('import heapq as hq\nhq|', 'module:heapq');
  is('def f(nums: List[List[int]], s: str = ""):\n    nums[0]|', 'list');
  is('def f(nums: List[List[int]], s: str = ""):\n    s|', 'str');
  is('def f(a=[]):\n    a|', 'list');
  is('def f(a: "Optional[Dict[str, int]]"):\n    a|', 'dict');
  is('def f(a: dict[str, set[int]] | None):\n    for k, v in a.items():\n        v|', 'set');
  is('def f() -> list[str]:\n    pass\nf()[0]|', 'str');
  is('def f():\n    out = []\n    return out\nf()|', 'list');
  is('class Node:\n    def __init__(self):\n        self.kids = {}\n        self|', 'instance');
  is('class Node:\n    def __init__(self):\n        self.kids = {}\n    def add(self):\n        self.kids|', 'dict');
  is('class Node:\n    def __init__(self):\n        self.kids = {}\nnode = Node()\nnode.kids|', 'dict');
  is('class A:\n    def __init__(self):\n        self.x = []\nclass B(A):\n    pass\nB().x|', 'list');
  is('def f(head: Optional[ListNode]):\n    head.next|', 'ListNode');
  is('node = root\nwhile node:\n    node = node.left\n    node|', null);
  is('def f(node: TreeNode):\n    while node:\n        node = node.left\n        node|', 'TreeNode');
  is('def f(head: SinglyLinkedListNode):\n    head.next.data|', null);
  is('def f(root: "Node"):\n    for child in root.children:\n        child|', 'Node');
  is('class Node:\n    pass\ndef f(node: Node):\n    node|', 'instance');
  is('class Job:\n    def __lt__(self, other):\n        other|', 'instance');
  is('def f(other):\n    other|', null);
  is('while (line := input()):\n    line|', 'str');
  is('with open(p) as f:\n    f|', 'file');
  is('m = re.match(p, s)\nm|', 'Match');
  is('rows = [w.strip()| for w in open(p)]', 'str');
  is('[w| for w in "a b".split()]', 'str');
  is('x = sorted(d)\nx|', 'list');
  is('x = a or []\nx|', 'list');
  is('x = [] if a else {}\nx|', 'list');
  is('x = n // 2\nx|', 'int');
  is('x = a < b\nx|', 'bool');
  // The nearest one above counts; a later one if there is none.
  is('x = []\nx = ""\nx|\nx = {}', 'str');
  is('x|\nx = {}', 'dict');
  is('def f():\n    x = []\ndef g():\n    x|', null);
  is('string = []\nstring|', 'list');
  is('def f(string):\n    string|', null);
  is('string|', 'module:string');
  is('x|', null);
  // Nothing in here may go round for ever, or trip over a name that JavaScript knows.
  is('a = b\nb = a\na|', null);
  is('def f():\n    return f()\nf()|', null);
  is('constructor|', null);
  is('toString = hasOwnProperty()\ntoString|', null);
  // While a bracket is still open, the lines below are read all the same.
  is('x = foo(y|\ny = []', 'list');
});

test('Python: names that can be used', async () => {
  const { analyse, membersOf, namesAt, typeBefore, isImported } = await load('python-types.js');
  const names = (code, row, indent) => namesAt(analyse(code.split('\n')), row, indent).map((n) => `${n.name}${n.args || ''}${n.type ? `: ${n.type}` : ''}`);
  const code = 'import heapq\nfrom collections import deque\nLIMIT = 10\ndef solve(nums: List[int], *rest, k=0):\n    seen = set()\n    for i, n in enumerate(nums):\n        n\n\nclass Tree(Base):\n    size = 0\n    def add(self, value):\n        self.root = value\n        val';
  assert.deepEqual(names(code, 6, 8), ['nums: list', 'rest: tuple', 'k: int', 'seen: set', 'i: int', 'n: int', 'heapq: module', 'deque: known', 'LIMIT: int', 'solve(nums, *rest, k): function', 'Tree: class']);
  assert.deepEqual(names(code, 12, 8).slice(0, 2), ['self: instance', 'value']);
  assert.deepEqual(names(code, 7, 0)[0], 'heapq: module');
  assert.deepEqual(names('def f(a):\n', 1, 4), ['a', 'f(a): function']);
  const model = analyse(`${code}\n        self.`.split('\n'));
  const members = membersOf(typeBefore(model, 13, 12));
  assert.deepEqual(members.map((m) => `${m.kind} ${m.name}${m.args || ''}`), ['property root', 'property size', 'method add(value)']);
  assert.equal(isImported(model, 'deque'), true);
  assert.equal(isImported(model, 'Counter'), false);
  assert.equal(isImported(analyse(['from collections import *']), 'Counter'), true);
});

test('Python: half-written code never makes the suggestions fail', async () => {
  const { analyse, membersOf, namesAt, typeBefore } = await load('python-types.js');
  const code = `from collections import (deque,
    Counter as C)
@cache
class A(B, metaclass=M):
    x: int = 3
    async def f(self, *, a: "List[int]" = [1, 2], **kw) -> Dict[str, 'A']:
        """Docs "quoted" """
        with open(a) as f, lock: self.y, (z, *w) = f"{a!r:>{b}}", [*q, (1,)]
        for i, (j, k) in enumerate(zip(a, b)): yield {**kw, 'a': lambda x, y=1: x[y:]}
        return [x := 1 for c in d if not e for g in h] or {1: 2}[0].get(a)[::2] if t else -b ** 2
    z = y = not x and 1.5e3 is 0x1f
del x; global q
try: pass
except (A, B) as err: print(err, sep='')`;
  for (let cut = 0; cut <= code.length; cut++) {
    for (const text of [code.slice(0, cut), `${code.slice(0, cut)}.${code.slice(cut)}`, code.slice(cut)]) {
      const lines = text.split('\n');
      const row = code.slice(0, cut).split('\n').length - 1;
      const at = Math.min(row, lines.length - 1);
      const model = analyse(lines);
      const type = typeBefore(model, at, cut - (code.lastIndexOf('\n', cut - 1) + 1));
      if (type) membersOf(type);
      namesAt(model, at, 0);
    }
  }
});

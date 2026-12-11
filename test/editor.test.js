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

// The editor in a real browser, by really typing: every behaviour with the exact text that
// comes out of it and the place of the cursor.
//   ONLY=lists node test/ui/editor.js   runs the parts whose name matches
'use strict';
const { run } = require('../harness.js');

run('editor', { pages: { Work: '' } }, async (t) => {
  const { page, check } = t;
  const { keyboard } = page;

  // ---------- helpers ----------
  /** The text with "|" where the cursor is, or two of them around what is selected. */
  const now = () => page.locator('.editor').evaluate((el) => {
    const { value, selectionStart: a, selectionEnd: b } = el;
    return a === b ? `${value.slice(0, a)}|${value.slice(a)}` : `${value.slice(0, a)}|${value.slice(a, b)}|${value.slice(b)}`;
  });
  const is = async (label, expected) => {
    const got = await now();
    return check(label, got === expected, `${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`);
  };
  /** Type text; <Enter>, <Meta+z> and so on are keys. */
  async function play(script) {
    for (const part of script.split(/(<[A-Z][A-Za-z+]*(?:[a-z0-9/\[\]])?>)/)) {
      if (/^<.+>$/.test(part)) await keyboard.press(part.slice(1, -1));
      else if (part) await keyboard.type(part);
    }
  }
  /** A fresh box on the empty canvas, with `text` in it and the cursor at "|". */
  async function fresh(text = '') {
    if (await page.locator('.editor').count()) {
      await keyboard.press('Meta+a');
      await keyboard.press('Backspace');
      await keyboard.press('Escape');
    }
    await page.locator('#surface').click({ position: { x: 700, y: 120 } });
    await page.waitForSelector('.editor');
    if (!text) return;
    const a = text.indexOf('|');
    const b = text.lastIndexOf('|') - 1;
    await page.evaluate(async ({ value, a, b }) => {
      const { EditorView, Transaction } = await import('/vendor/codemirror.mjs');
      const view = EditorView.findFromDOM(document.querySelector('.editor'));
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: value }, selection: { anchor: a, head: b },
        annotations: Transaction.addToHistory.of(false),
      });
    }, { value: text.replaceAll('|', ''), a, b: Math.max(a, b) });
  }
  /** Start with a text, play some keys, compare. */
  async function run1(label, start, script, expected) {
    await fresh(start);
    await play(script);
    return is(label, expected);
  }
  const only = process.env.ONLY && new RegExp(process.env.ONLY);
  const part = async (name, fn) => { if (!only || only.test(name)) await fn(); };

  await t.open('Work');

  await part('fences', async () => {
    await run1('three backticks make a Python block with the cursor inside', '', '```', '```python\n|\n```');
    await play('x = 1');
    await is('typing goes on inside the block', '```python\nx = 1|\n```');
    await run1('one undo gives the bare backticks back', '', '```<Meta+z>', '```|');
    await play('<Meta+Shift+z>');
    await is('and redo the block', '```python\n|\n```');
    await run1('so does Backspace, right after', '', '```<Backspace>', '```|');
    await run1('but later Backspace is just Backspace', '', '```x<Backspace><Backspace>', '```python|\n```');
    await run1('after other text on the line backticks stay backticks', '', 'a ```', 'a ```|');
    await run1('with blanks in front the block keeps them', '', '  ```', '  ```python\n  |\n  ```');
    await run1('after a list marker it is indented under it', '', '- ```', '- ```python\n  |\n  ```');
    await run1('after a numbered marker too', '', '12. ```', '12. ```python\n    |\n    ```');
    await run1('in a quote every line gets the mark', '', '> ```', '> ```python\n> |\n> ```');
    await run1('in a list in a quote', '', '> - ```', '> - ```python\n>   |\n>   ```');
    await run1('under a list item it keeps the indentation', '- a\n  |', '```', '- a\n  ```python\n  |\n  ```');
    await run1('text after the cursor moves below the block', '|print(1)', '```', '```python\n|\n```\nprint(1)');
    await run1('also in a list', '- |rest', '```', '- ```python\n  |\n  ```\n  rest');
    await run1('above another block', '|\n\n```js\na\n```', '```', '```python\n|\n```\n\n```js\na\n```');
    await run1('deep blanks would hide the fence from Markdown, so they go', 'a\n\n      |', '```', 'a\n\n```python\n|\n```');
    await run1('~~~ is left alone', '', '~~~', '~~~|');
    await run1('four backticks by hand', '', '```<Meta+z>`', '````|');

    await run1('a selection is wrapped', '|x = 1\ny = 2|', '```', '```python\n|x = 1\ny = 2|\n```');
    await play('<Meta+z>');
    await is('undo leaves the backticks typed', '```|x = 1\ny = 2|```');
    await run1('one backtick over a selection makes code of it', 'a |b| c', '`', 'a `|b|` c');
    await run1('a selection within a line gets lines of its own', 'say |x| now', '```', 'say\n```python\n|x|\n```\nnow');
    await run1('a selection of list items', '|- a\n- b|', '```', '```python\n|- a\n- b|\n```');
    await run1('a selection inside an item', '- |a\n  b|', '```', '- ```python\n  |a\n  b|\n  ```');

    await run1('in an open block they close it', '```python\nx = 1\n|', '```', '```python\nx = 1\n```|');
    await run1('an indented closing fence is moved back', '```python\nif x:\n    y\n    |', '```', '```python\nif x:\n    y\n```|');
    await run1('on the last, empty line they step out of the block', '```python\nx = 1\n|\n```', '```', '```python\nx = 1\n```\n|');
    await play('<Meta+z>');
    await is('with undo', '```python\nx = 1\n```|\n```');
    await run1('stepping out goes to the empty line below', '```python\nx = 1\n|\n```\n\nnext', '```', '```python\nx = 1\n```\n|\nnext');
    await run1('or makes one', '```python\nx = 1\n|\n```\nnext', '```', '```python\nx = 1\n```\n|\nnext');
    await run1('also indented', '```python\ndef f():\n    return 1\n    |\n```', '```', '```python\ndef f():\n    return 1\n```\n|');
    await run1('and inside a list', '- ```python\n  x\n  |\n  ```', '```', '- ```python\n  x\n  ```\n  |');

    await run1('``` js Enter makes a JavaScript block', '', '```js<Enter>', '```js\n|\n```');
    await play('a<Meta+a><ArrowRight><Enter>```');
    await is('and the next block is JavaScript too', '```js\na\n```\n```js\n|\n```');
    await run1('``` python Enter', '', '```python<Enter>', '```python\n|\n```');
    await run1('``` c++ Enter', '', '```c++<Enter>', '```c++\n|\n```');
    await play('<Meta+z>');
    await is('undo gives the typed line back', '```python\nc++\n|\n```');
    await run1('another word is just code', '', '```foo<Enter>', '```python\nfoo\n|\n```');
    await run1('in a list', '', '- ```ts<Enter>', '- ```ts\n  |\n  ```');
    await run1('a command in a shell block stays a command', '```bash\npython|\n```', '<Enter>', '```bash\npython\n|\n```');
    await run1('the bare fence, a name and Enter close the block', '', '```<Meta+z>js<Enter>', '```js\n|\n```');

    await run1('$$ Enter closes the formula', '', '$$<Enter>', '$$\n|\n$$');
    await play('<Meta+z>');
    await is('undo', '$$\n|');
    await run1('in a list item', '', '- $$<Enter>', '- $$\n  |\n  $$');
    await run1('not at the end of a formula', '', '$$<Enter>x<Meta+ArrowDown><Enter>', '$$\nx\n$$\n|');
    await run1('not in one that is closed', '$$|\nx\n$$', '<Enter>', '$$\n|\nx\n$$');
    await run1('above another formula', '$$|\n\n$$\nx\n$$', '<Enter>', '$$\n|\n$$\n\n$$\nx\n$$');
  });

  await part('lists', async () => {
    await run1('Enter carries on a list', '', '- a<Enter>b', '- a\n- b|');
    await run1('with the same marker', '', '* a<Enter>b', '* a\n* b|');
    await run1('numbers count on', '', '1. a<Enter>b<Enter>c', '1. a\n2. b\n3. c|');
    await run1('also with a bracket', '', '1) a<Enter>b', '1) a\n2) b|');
    await run1('tasks start out not done', '', '- [x] a<Enter>b', '- [x] a\n- [ ] b|');
    await run1('quotes go on', '', '> a<Enter>b', '> a\n> b|');
    await run1('Enter on an empty item ends the list', '', '- a<Enter><Enter>b', '- a\n\nb|');
    await run1('from a nested list it steps out one level at a time', '', '- a<Enter><Tab>b<Enter><Enter>c<Enter><Enter>d', '- a\n  - b\n- c\n\nd|');
    await run1('numbers below move up', '1. a|\n2. b', '<Enter>', '1. a\n2. |\n3. b');
    await play('<Meta+z>');
    await is('undo puts them back', '1. a|\n2. b');
    await run1('Enter in an item splits it', '- one| two', '<Enter>', '- one\n- |two');
    await run1('Enter replaces a selection', '- o|ne t|wo', '<Enter>', '- o\n- |wo');
    await run1('Shift+Enter stays in the item', '', '- a<Shift+Enter>b', '- a\n  b|');
    await run1('Tab moves an item in, Shift+Tab out', '', '1. a<Enter><Tab>b<Enter>c<Shift+Tab>', '1. a\n   1. b\n2. c|');
    await run1('with what is under it', '- a\n- b|\n  - c\n- d', '<Tab>', '- a\n  - b|\n    - c\n- d');
    await run1('several selected items at once', '- a\n- |b\n- c|', '<Tab>', '- a\n  - |b\n  - c|');
    await run1('Backspace after a marker takes the marker away', '- a\n- |b', '<Backspace>', '- a\n|b');
    await run1('and then joins the lines', '- a\n- |b', '<Backspace><Backspace>', '- a|b');
    await run1('in a quote', '> |a', '<Backspace>', '|a');
    await run1('plain text is left alone', '', 'a<Enter>  b<Enter>c', 'a\n  b\nc|');
  });
});

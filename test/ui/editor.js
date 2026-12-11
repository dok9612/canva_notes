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
    await clear();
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
  /** Take every box off the page. */
  const clear = () => page.evaluate(async () => {
    const [{ state }, { removeBox }, { commitEditing }] = await Promise.all(['core', 'boxes', 'editor'].map((name) => import(`/js/${name}.js`)));
    commitEditing();
    for (const id of [...state.boxes.keys()]) removeBox(id);
  });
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
    await run1('but later Backspace is just Backspace', '', '```xy<Backspace>', '```python\nx|\n```');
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

  // Code in a Python block: only the code is given, "|" being the cursor.
  const py = (code) => `\`\`\`python\n${code}\n\`\`\``;
  const inPython = (label, code, script, expected) => run1(label, py(code), script, py(expected));
  const inLang = (lang, label, code, script, expected) => run1(`${lang}: ${label}`, `\`\`\`${lang}\n${code}\n\`\`\``, script, `\`\`\`${lang}\n${expected}\n\`\`\``);

  await part('indentation', async () => {
    await run1('a whole function, typed as in any editor', '',
      '```def two_sum(nums, target):<Enter>seen = {}<Enter>for i, n in enumerate(nums):<Enter>if target - n in seen:<Enter>'
      + 'return [seen[target - n], i]<Enter>seen[n] = i<Enter><Backspace>return []',
      py('def two_sum(nums, target):\n    seen = {}\n    for i, n in enumerate(nums):\n        if target - n in seen:\n'
        + '            return [seen[target - n], i]\n        seen[n] = i\n    return []|'));
    await inPython('Enter after a colon goes one level in', 'if x:|', '<Enter>', 'if x:\n    |');
    await inPython('after return it steps out', 'def f():\n    if x:\n        return 1|', '<Enter>', 'def f():\n    if x:\n        return 1\n    |');
    await inPython('between brackets it opens a fresh line', 'x = |', '[<Enter>1,', 'x = [\n    1,|\n]');
    await inPython('in an argument list it lines up', 'print(a,|)', '<Enter>', 'print(a,\n      |)');
    await inPython('an empty line keeps no blanks', 'if x:\n    y\n    |', '<Enter>', 'if x:\n    y\n\n    |');
    await inPython('Enter splits a line', 'if x: |y = 1', '<Enter>', 'if x: \n    |y = 1');
    await inPython('Enter replaces a selection', 'if x:|  # why|', '<Enter>', 'if x:\n    |');
    await inPython('else: goes back to its if', 'if a:\n    b\n    |', 'else:', 'if a:\n    b\nelse:|');
    await play('<Meta+z>');
    await is('undo leaves it where it was typed', py('if a:\n    b\n    else:|'));
    await inPython('so does elif', 'if a:\n    b\n    |', 'elif c:<Enter>d', 'if a:\n    b\nelif c:\n    d|');
    await inPython('except and finally go to their try', 'try:\n    a\n    |', 'except E:<Enter>b<Enter>finally:', 'try:\n    a\nexcept E:\n    b\nfinally:|');
    await inPython('case goes to the one above', 'match x:\n    case 1:\n        a\n        |', 'case 2:', 'match x:\n    case 1:\n        a\n    case 2:|');
    await inPython('a closing bracket goes to its line', 'x = [\n    1,\n    |', ']', 'x = [\n    1,\n]|');
    await inPython('else in a string stays', 's = """\n    |\n"""', 'else:', 's = """\n    else:|\n"""');
    await inPython('Tab goes to the next stop', 'x|', '<Tab>', 'x   |');
    await inPython('Tab on an empty line is one level', '|', '<Tab>', '    |');
    await inPython('Backspace takes one level away', '        |x', '<Backspace>', '    |x');
    await inPython('also when the blanks are uneven', '      |x', '<Backspace>', '    |x');
    await inPython('but one character within the line', 'x  |', '<Backspace>', 'x |');
    await inPython('Shift+Tab takes one level away from anywhere', '        x = 1|', '<Shift+Tab>', '    x = 1|');
    await inPython('Tab moves all selected lines in', '|a\n\nb|', '<Tab>', '    |a\n\n    b|');
    await inPython('and Shift+Tab out', '|    a\n        b|\n    c', '<Shift+Tab>', '|a\n    b|\n    c');
    await inPython('Backspace at the start of a line joins it with the one above', 'a\n|b', '<Backspace>', 'a|b');
    await inPython('at the very start of the code it does nothing', '|a', '<Backspace>', '|a');
    await inPython('an empty first line goes', '|\na', '<Backspace>', '|a');
    await run1('in an empty block it takes the block away', `text\n${py('|')}\nmore`, '<Backspace>', 'text\n|\nmore');
    await inPython('Delete before the closing fence does nothing', 'a|', '<Delete>', 'a|');
    await inPython('Delete joins the next line', 'a|\nb', '<Delete>', 'a|b');
    await inPython('Cmd+Backspace clears the line up to the cursor', '    a = 1|2', '<Meta+Backspace>', '|2');
    await inPython('a block with two blanks keeps to two', 'if a:\n  if b:|', '<Enter>c<Enter><Tab>d', 'if a:\n  if b:\n    c\n      d|');
    await inLang('js', 'two blanks, and } goes back', 'function f() |', '{<Enter>if (a) {<Enter>b();', 'function f() {\n  if (a) {\n    b();|\n  }\n}');
    await inLang('java', 'case and break', 'switch (x) {|}', '<Enter>case 1:<Enter>f();<Enter>break;<Enter>case 2:', 'switch (x) {\n    case 1:\n        f();\n        break;\n    case 2:|\n}');
    await inLang('go', 'tabs', 'func f() |', '{<Enter>x := 1', 'func f() {\n\tx := 1|\n}');
    await inLang('sh', 'if, else and fi', '|', 'if a; then<Enter>b<Enter>else<Enter>c<Enter>fi<Enter>d', 'if a; then\n  b\nelse\n  c\nfi\nd|');
    await inLang('html', 'between tags', '<ul>|</ul>', '<Enter>', '<ul>\n  |\n</ul>');
    await inLang('yaml', 'after a key', 'a:|', '<Enter>b: 1<Enter>c: 2', 'a:\n  b: 1\n  c: 2|');

    // In a list every line has its blanks in front, in a quote its mark.
    await run1('in a list: Enter', '- ```python\n  if x:|\n  ```', '<Enter>y<Enter>z', '- ```python\n  if x:\n      y\n      z|\n  ```');
    await run1('in a list: else', '- ```python\n  if x:\n      y\n      |\n  ```', 'else:', '- ```python\n  if x:\n      y\n  else:|\n  ```');
    await run1('in a list: Backspace joins lines', '- ```python\n  a\n  |b\n  ```', '<Backspace>', '- ```python\n  a|b\n  ```');
    await run1('in a list: Delete too', '- ```python\n  a|\n  b\n  ```', '<Delete>', '- ```python\n  a|b\n  ```');
    await run1('in a list: Tab and Shift+Tab', '- ```python\n  |a\n  b|\n  ```', '<Tab><Tab><Shift+Tab>', '- ```python\n      |a\n      b|\n  ```');
    await run1('in a list: text on an empty line stays in the block', '- ```python\n  a\n|\n  b\n  ```', 'x', '- ```python\n  a\n  x|\n  b\n  ```');
    await run1('in a quote', '> ```python\n> if x:|\n> ```', '<Enter>y', '> ```python\n> if x:\n>     y|\n> ```');
  });

  await part('brackets', async () => {
    await inPython('brackets close themselves', '|', 'f(x[0], {', 'f(x[0], {|})');
    await inPython('and are typed over', '|', 'f(a[0])', 'f(a[0])|');
    await inPython('quotes too', '|', 'x = "a"', 'x = "a"|');
    await inPython('but not an apostrophe in a word', '# |', "don't", "# don't|");
    await inPython('not in front of a word', '|abc', '(', '(|abc');
    await inPython('Backspace takes both away', '|', 'f([<Backspace>', 'f(|)');
    await inPython('a bracket goes around a selection', 'x = |a + b|', '(', 'x = (|a + b|)');
    await inPython('a quote as well', 'x = |a|', '"', 'x = "|a|"');
    await inPython('three quotes open a long string', '|', '"""', '"""|"""');
    await inPython('in which Enter keeps the closing ones below', '|', "'''<Enter>", "'''\n|\n'''");
    await inPython('a prefix does not stop it', '|', 'print(f"{x', 'print(f"{x|}")');
    await run1('none of it in prose', '', 'a (b [c {d "e', 'a (b [c {d "e|');
    await run1('where brackets go around a selection only', 'a |b| c', '(', 'a (|b|) c');
    await run1('as do * _ ~ = [ and quotes', 'a |b| c', '**', 'a **|b|** c');
    const set = (patch) => page.evaluate(async (p) => (await import('/js/settings.js')).applySettings(p), patch);
    await set({ closeBrackets: false });
    await inPython('all of it can be turned off', 'x = |a|', '(b [', 'x = (b [|');
    await inPython('indentation stays', 'x = [|]', '<Enter>', 'x = [\n    |\n]');
    await set({ closeBrackets: true });
  });

  await part('lines', async () => {
    await inPython('Cmd+/ makes a comment', 'a\nb|', '<Meta+/>', 'a\n# b|');
    await play('<Meta+/>');
    await is('and takes it away again', py('a\nb|'));
    await inPython('several lines in one column, leaving out empty ones', '|if a:\n\n    b|', '<Meta+/>', '# |if a:\n\n#     b|');
    await play('<Meta+/>');
    await is('and back', py('|if a:\n\n    b|'));
    await inPython('indented lines keep their indentation', 'if a:\n    b|\n', '<Meta+/>', 'if a:\n    # b|\n');
    await inLang('js', 'two slashes', '  a|', '<Meta+/>', '  // a|');
    await inLang('css', 'around the line', '  color: red;|', '<Meta+/>', '  /* color: red;| */');
    await play('<Meta+/>');
    await is('css: and back', '```css\n  color: red;|\n```');
    await inLang('html', 'around the line', '<b>a</b>|', '<Meta+/>', '<!-- <b>a</b>| -->');
    await inLang('sql', 'two dashes', 'select 1|', '<Meta+/>', '-- select 1|');
    await run1('<!-- --> in prose', 'some text|', '<Meta+/>', '<!-- some text| -->');
    await play('<Meta+/>');
    await is('and back in prose', 'some text|');
    await run1('in a list item the marker stays outside', '- some| text', '<Meta+/>', '- <!-- some| text -->');

    await inPython('Alt+Down moves a line', 'a|\nb\nc', '<Alt+ArrowDown>', 'b\na|\nc');
    await inPython('Alt+Up moves it back up', 'a\nb\nc|', '<Alt+ArrowUp><Alt+ArrowUp>', 'c|\na\nb');
    await inPython('but not out of the block', 'a|\nb', '<Alt+ArrowUp>', 'a|\nb');
    await inPython('neither below', 'a\nb|', '<Alt+ArrowDown>', 'a\nb|');
    await inPython('several lines', '|a\nb|\nc', '<Alt+ArrowDown>', 'c\n|a\nb|');
    await inPython('Shift+Alt+Down copies below', 'a|\nb', '<Shift+Alt+ArrowDown>', 'a\na|\nb');
    await inPython('Shift+Alt+Up copies above', 'a|\nb', '<Shift+Alt+ArrowUp>', 'a|\na\nb');
    await inPython('Cmd+Shift+K deletes the line', 'a\nb|b\nc', '<Meta+Shift+k>', 'a\nc|');
    await inPython('the last one leaves the cursor above', 'a\nb|', '<Meta+Shift+k>', 'a|');
    await inPython('the only one is emptied', 'a|', '<Meta+Shift+k>', '|');
    await run1('a fence stands for its block: it moves', 'a\n```|py\nx\n```\nb', '<Alt+ArrowDown>', 'a\nb\n```|py\nx\n```');
    await run1('and is deleted', 'a\n```|py\nx\n```\nb', '<Meta+Shift+k>', 'a\nb|');
    await run1('text jumps over a block', 'a|\n```py\nx\n```', '<Alt+ArrowDown>', '```py\nx\n```\na|');
    await run1('list items change places with what is under them', '1. a|\n   - x\n2. b\n   - y\n3. c', '<Alt+ArrowDown>', '1. b\n   - y\n2. a|\n   - x\n3. c');
    await run1('and up', '3. a\n4. b\n5. c|', '<Alt+ArrowUp><Alt+ArrowUp>', '3. c|\n4. a\n5. b');
    await run1('the first stays first', '- a|\n- b', '<Alt+ArrowUp>', '- a|\n- b');
    await run1('a copied item counts on', '1. a|\n2. b', '<Shift+Alt+ArrowDown>', '1. a\n2. a|\n3. b');
    await run1('Cmd+Shift+K in a list', '1. a\n2. b|\n3. c', '<Meta+Shift+k>', '1. a\n2. c|');
  });

  /** The text with "|" at every cursor. */
  const cursors = () => page.evaluate(async () => {
    const { EditorView } = await import('/vendor/codemirror.mjs');
    const { state } = EditorView.findFromDOM(document.querySelector('.editor'));
    const heads = state.selection.ranges.map((r) => r.head);
    return heads.reduceRight((text, at) => `${text.slice(0, at)}|${text.slice(at)}`, state.doc.toString());
  });
  const all = async (label, expected) => { const got = await cursors(); check(label, got === expected, `${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`); };

  await part('cursors', async () => {
    await fresh(py('foo = 1\nbar(|foo|)\nfoo'));
    await play('<Meta+d>');
    await all('Cmd+D selects the next occurrence', py('foo = 1\nbar(foo|)\nfoo|'));
    await play('<Meta+d>x');
    await all('and typing changes them all', py('x| = 1\nbar(x|)\nx|'));
    await play('<Escape>');
    await all('Escape drops the extra cursors first', py('x = 1\nbar(x|)\nx'));
    await fresh(py('a|b\nab\nab'));
    await play('<Meta+Alt+ArrowDown><Meta+Alt+ArrowDown><Meta+Alt+ArrowDown>-');
    await all('Cmd+Alt+Down adds cursors below, within the code', py('a-|b\na-|b\na-|b'));
    await play('<Escape>');
    await fresh(py('ab\nab|'));
    await play('<Meta+Alt+ArrowUp>(');
    await all('Cmd+Alt+Up above', py('ab(|)\nab(|)'));
    await play('<Enter>');
    await all('Enter at every cursor', py('ab(\n    |\n)\nab(\n    |\n)'));
    await play('<Escape>');
    await fresh(py('one|\ntwo'));
    const at = await page.evaluate(() => {
      const range = document.createRange();
      const line = [...document.querySelectorAll('.code-line')].at(-1);
      const node = document.createTreeWalker(line, NodeFilter.SHOW_TEXT).nextNode();
      range.setStart(node, 3);
      const r = range.getBoundingClientRect();
      return { x: r.left, y: r.top + r.height / 2 };
    });
    await keyboard.down('Alt');
    await page.mouse.click(at.x, at.y);
    await keyboard.up('Alt');
    await play('!');
    await all('Alt+click adds a cursor', py('one!|\ntwo!|'));
    check('every cursor is drawn', await page.locator('.extra-cursor').count() === 1);
    await play('<Escape>');

    await inPython('Home goes to the first character, then to the start', '    a = 1|', '<Home>', '    |a = 1');
    await play('<Home>');
    await is('Home again', py('|    a = 1'));
    await play('<Home>');
    await is('and once more', py('    |a = 1'));
    await run1('in a list after the marker', '- [ ] some text|', '<Home>', '- [ ] |some text');
    await play('<Home>');
    await is('then before it', '|- [ ] some text');
    await run1('Shift+Home selects', '- some text|', '<Shift+Home>', '- |some text|');

    await fresh(py('|total| = 1\ntotal += 1\ntotals = 2\nx = total'));
    await page.waitForSelector('.cm-selectionMatch');
    const same = await page.locator('.code-line .cm-selectionMatch').count();
    check('the same word is marked elsewhere', same === 2, `${same}`);
    await fresh(py('f(a, (b))|'));
    await page.waitForSelector('.cm-matchingBracket');
    const pair = (await page.locator('.cm-matchingBracket').allInnerTexts()).join('');
    check('matching brackets are marked', pair === '()', pair);
    check('the line of the cursor is marked', await page.locator('.code-line.active').count() === 1);
  });

  /** The names in the list of suggestions, once it is decided whether there is one. */
  const offered = async () => {
    const names = await page.evaluate(async () => {
      const { EditorView, completionStatus, currentCompletions } = await import('/vendor/codemirror.mjs');
      const view = EditorView.findFromDOM(document.querySelector('.editor'));
      while (completionStatus(view.state) === 'pending') await new Promise((done) => { setTimeout(done, 10); });
      return currentCompletions(view.state).map((option) => option.label);
    });
    // A list that just appeared does not take Enter or Tab yet, lest it swallows a key meant for the text.
    if (names.length) await page.waitForTimeout(90);
    return names;
  };
  const list = (names) => JSON.stringify(names.slice(0, 12));
  /** After typing, the list begins with `first` and has all of `names` in it. */
  async function offers(label, start, script, first, ...names) {
    await fresh(start);
    await play(script);
    const got = await offered();
    check(label, got[0] === first && names.every((name) => got.includes(name)), list(got));
  }
  async function offersNothing(label, start, script) {
    await fresh(start);
    await play(script);
    const got = await offered();
    check(label, !got.length, list(got));
  }
  const settings = (patch) => page.evaluate(async (p) => (await import('/js/settings.js')).applySettings(p), patch);

  await part('suggestions', async () => {
    await offersNothing('nothing after one letter', py('|'), 'w');
    await offers('keywords after two', py('|'), 'wh', 'while');
    await offers('names near the cursor first', py('lower = 1\nlonger = 2\n|'), 'lo', 'longer', 'lower', 'locals');
    await offers('methods of a list', py('nums = [3, 1]\n|'), 'nums.', 'append', 'sort', 'pop', 'extend');
    await offers('what one letter more leaves of them', py('nums = [3, 1]\n|'), 'nums.so', 'sort');
    await offers('methods of a dict of lists', py('graph = defaultdict(list)\n|'), 'graph[a].', 'append');
    await offers('methods of a string', py('|'), '", ".jo', 'join');
    await offers('what is in a module', py('|'), 'heapq.', 'heappush', 'heappop', 'heapify');
    await offers('modules after import', py('|'), 'import he', 'heapq');
    await offers('names after from … import', py('|'), 'from collections import de', 'deque', 'defaultdict');
    await offers('names of the usual modules', py('|'), 'q = deq', 'deque');
    await offers('what a class of the note has', py('class Node:\n    def __init__(self, val):\n        self.val = val\n        self.next = None\n    def last(self):\n        |'), 'self.', 'val', 'next', 'last');
    await offers('a class from another block', `${py('class Trie:\n    def insert(self, word):\n        pass')}\n\n${py('t = Trie()\n|')}`, 't.', 'insert');
    await offers('key= where it goes', py('|'), 'sorted(a, ke', 'key=');
    await offers('inside the braces of an f-string', py('total = 1\n|'), 'print(f"{to', 'total');
    await offers('words of another language in the note', `${py('handle_request = 1')}\n\n\`\`\`js\n|\n\`\`\``, 'han', 'handle_request');
    await offers('keywords of other languages', '```js\n|\n```', 'fun', 'function');
    await offers('and their types', '```java\n|\n```', 'Arr', 'Arrays', 'ArrayList', 'ArrayDeque');
    await offers('tags in HTML', '```html\n|\n```', '<sect', 'section');
    await offers('properties in CSS', '```css\na {\n  |\n}\n```', 'justify-c', 'justify-content');
    await offersNothing('nothing in a string', py('total = 1\n|'), 'x = "to');
    await offersNothing('nothing in a comment', py('total = 1\n|'), '# to');
    await offersNothing('nothing where a new name is made up', py('total = 1\n|'), 'def to');
    await offersNothing('nothing in a number', py('|'), 'x = 0x1fa');
    await offersNothing('nothing in prose', '|', 'while for def re');
    await offersNothing('nothing when the word is complete', py('tally = 1\n|'), 'tally');
    await offersNothing('nothing in a block without a language', '```text\nabcd\n|\n```', 'abc');

    await fresh(py('nums = []\n|'));
    await play('nums.ap');
    await offered();
    await play('<Enter>');
    await is('Enter takes the suggestion', py('nums = []\nnums.append|'));
    await play('<Meta+z>');
    await is('undo takes it back', py('nums = []\nnums.ap|'));
    await fresh(py('|'));
    await play('retu');
    await offered();
    await play('<Tab>');
    await is('so does Tab', py('return|'));
    await fresh(py('nums = []\n|'));
    await play('nums.');
    const methods = await offered();
    await play('<ArrowDown><ArrowDown><Enter>');
    await is('the arrow keys choose another one', py(`nums = []\nnums.${methods[2]}|`));
    await fresh(py('lo = 1\nlonger = 2\n|'));
    await play('return lo');
    const both = await offered();
    check('a whole word is offered together with longer ones', both[0] === 'lo' && both.includes('longer'), list(both));
    await play('<Enter>');
    await is('but Enter after it is a new line', py('lo = 1\nlonger = 2\nreturn lo\n|'));
    await fresh(py('lo = 1\nlonger = 2\n|'));
    await play('return lo');
    await offered();
    await play('<ArrowDown><Enter>');
    await is('unless somebody went to the list', py('lo = 1\nlonger = 2\nreturn longer|'));
    await fresh(py('longer = 2\n|'));
    await play('lon');
    await offered();
    await play('<Escape>');
    check('Escape closes the list', !(await offered()).length && await page.locator('.editor').count() === 1);
    await play('g');
    check('which stays closed for this word', !(await offered()).length);
    await play(' lon');
    check('but not for the next one', (await offered())[0] === 'longer');
    await play('<Escape><Escape>');
    check('Escape without a list ends editing', await page.locator('.editor').count() === 0);

    await fresh(py('|'));
    await play('whi');
    await offered();
    await play('<Tab>');
    await is('a snippet, with the first place to fill in selected', py('while |condition|:\n    pass'));
    await play('lo < hi<Tab>');
    await is('Tab goes to the next one', py('while lo < hi:\n    |pass|'));
    await play('lo += 1');
    await is('where typing replaces it', py('while lo < hi:\n    lo += 1|'));
    await fresh(py('|'));
    await play('binary');
    await offered();
    await play('<Tab>');
    const search = (lead, nums) => ['lo, hi = 0, len(NUMS) - 1', 'while lo <= hi:', '    mid = (lo + hi) // 2', '    if NUMS[mid] == target:', '        return mid',
      '    if NUMS[mid] < target:', '        lo = mid + 1', '    else:', '        hi = mid - 1', 'return -1'].map((line) => lead + line.replace('NUMS', nums)).join('\n');
    const text = async () => page.locator('.editor').evaluate((el) => el.value);
    check('binary search comes as a function', await text() === py(`def binary_search(nums, target):\n${search('    ', 'nums')}`), JSON.stringify(await text()));
    await play('a');
    check('a name in several places is typed once', await text() === py(`def binary_search(a, target):\n${search('    ', 'a')}`), JSON.stringify(await text()));
    await fresh(py('def find(self, nums, target):\n    |'));
    await play('binary');
    await offered();
    await play('<Tab>');
    check('inside a function only what goes there', await text() === py(`def find(self, nums, target):\n${search('    ', 'nums')}`), JSON.stringify(await text()));
    await fresh(py('|'));
    await play('bfs');
    await offered();
    await play('<Tab>');
    check('what a snippet needs is imported', (await text()).startsWith('```python\nfrom collections import deque\n\n\ndef bfs(graph, start):\n    queue = deque([start])\n'), JSON.stringify(await text()));
    await fresh('> ```python\n> |\n> ```');
    await play('whi');
    await offered();
    await play('<Tab>');
    await is('a snippet in a quote keeps the marks', '> ```python\n> while |condition|:\n>     pass\n> ```');
    await fresh('- ```python\n  |\n  ```');
    await play('whi');
    await offered();
    await play('<Tab>');
    await is('and in a list the blanks', '- ```python\n  while |condition|:\n      pass\n  ```');

    await fresh(py('nums = []\n|'));
    await play('nums.');
    await offered();
    const popup = page.locator('.cm-tooltip.suggestions');
    await popup.locator('li', { hasText: 'extend' }).click();
    await is('a click takes a suggestion, and editing goes on', py('nums = []\nnums.extend|'));
    await settings({ autocomplete: false });
    await offersNothing('the setting turns it off', py('|'), 'whil');
    await play('<Control+Space>');
    check('though one can still ask for it', (await offered())[0] === 'while');
    await settings({ autocomplete: true });

    await offers('pages after [[', '|', 'see [[', 'Work');
    await play('<Enter>');
    await is('Enter closes the link', 'see [[Work]]|');
    await run1('a link typed by hand stays as typed', '|', '[[Work]] and [[Work|that]]', '[[Work]] and [[Work|that]]|');
  });

  await part('languages', async () => {
    const button = page.locator('.code-lang');
    const picker = page.locator('.lang-picker');
    const entries = () => picker.locator('[role=option]').allInnerTexts();
    const focused = () => page.evaluate(() => document.activeElement.className);
    await fresh(py('a = 1|'));
    check('the first line of a block has a button with its language', await button.innerText() === 'Python');
    await button.click();
    check('a click opens the list', await picker.isVisible() && (await entries()).length > 20 && await picker.locator('.current').innerText() === 'Python');
    check('with the focus in its field', await picker.locator('input').evaluate((el) => el === document.activeElement));
    await keyboard.type('ja');
    check('typing makes it shorter', JSON.stringify((await entries()).slice(0, 2)) === '["JavaScript","Java"]' || JSON.stringify((await entries()).slice(0, 2)) === '["Java","JavaScript"]', JSON.stringify(await entries()));
    await play('<ArrowDown><ArrowUp>');
    const name = await picker.locator('[aria-selected=true]').innerText();
    await play('<Enter>');
    await is('Enter takes the language; the cursor is where it was', `\`\`\`${name.toLowerCase()}\na = 1|\n\`\`\``);
    check('and writing goes on', (await focused()).includes('editor') && await button.innerText() === name);
    await play('<Meta+a><ArrowRight><Enter>```');
    await is('the next block in this box has that language too', `\`\`\`${name.toLowerCase()}\na = 1\n\`\`\`\n\`\`\`${name.toLowerCase()}\n|\n\`\`\``);

    await fresh('```py|\nx\n```');
    await play('<Tab>');
    check('Tab on that line goes to the button', (await focused()).includes('code-lang'));
    await play('<Enter>rus<Enter>');
    await is('Enter opens the list', '```rust\n|x\n```');
    await button.click();
    await play('<Escape>');
    check('Escape closes it and nothing else', !await picker.isVisible() && (await focused()).includes('editor'));
    await button.click();
    await play('elixir<Enter>');
    await is('any other word will do', '```elixir\n|x\n```');
    await button.click();
    await button.click();
    check('a second click closes it', !await picker.isVisible() && (await focused()).includes('editor'));
    await button.click();
    await page.locator('#surface').click({ position: { x: 700, y: 620 } });
    check('a click elsewhere ends it all', !await picker.isVisible() && await page.locator('.codeblock').count() === 1
      && await page.locator('.editor').evaluate((el) => el.value) === '');

    await fresh('```|py|\nx = 1\n```');
    await play('ja');
    const names = await offered();
    check('names of languages while typing one', JSON.stringify(names) === '["java","javascript"]' || JSON.stringify(names) === '["javascript","java"]', list(names));
    await play('va<Enter>');
    await is('Enter after a whole name goes on to the code', '```java\n|x = 1\n```');
    await fresh('```py|\n\n```');
    await play('<Backspace><Backspace>js');
    await play('<Enter>');
    await is('also into an empty block', '```js\n|\n```');
    await play('a<Meta+a><ArrowRight><Enter>```');
    await is('a name typed by hand counts for the next block', '```js\na\n```\n```js\n|\n```');
  });
});

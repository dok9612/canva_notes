// The editor in a real browser, by really typing: every behaviour with the exact text that
// comes out of it and the place of the cursor.
//   ONLY=lists node test/ui/editor.js   runs the parts whose name matches
'use strict';
const { MAC, devices, run } = require('../harness.js');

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
    await run1('also in a language where backticks close themselves', '```js\nx\n|', '```', '```js\nx\n```|');
    await run1('behind a checkbox Markdown knows no blocks', '- [ ] |', '```', '- [ ] ```|');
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
    await run1('not at the end of a formula', '', '$$<Enter>x<Meta+End><Enter>', '$$\nx\n$$\n|');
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
    await run1('in plain text Tab puts in two blanks', 'some|', '<Tab>x', 'some  x|');
    await run1('but moves selected lines in', 'a |b\n\nc| d', '<Tab>', '  a |b\n\n  c| d');
    await run1('Shift+Tab moves them out', '   a |b\n\tc\nd| e', '<Shift+Tab>', ' a |b\nc\nd| e');
    await run1('in a quote behind its mark', '> |a|', '<Tab><Tab><Shift+Tab>', '>   |a|');
    await run1('whose own blank stays', '>  |a|', '<Shift+Tab><Shift+Tab>', '> |a|');
    await run1('Cmd+] moves the line in, Cmd+[ out', 'a b|', '<Meta+]><Meta+]><Meta+[>', '  a b|');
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
    await inPython('Cmd+] moves the line in, Cmd+[ out', 'a = 1|', '<Meta+]><Meta+]><Meta+[>', '    a = 1|');
    await inPython('Shift+Tab takes one level away from anywhere', '        x = 1|', '<Shift+Tab>', '    x = 1|');
    await inPython('Tab moves all selected lines in', '|a\n\nb|', '<Tab>', '    |a\n\n    b|');
    await inPython('and Shift+Tab out', '|    a\n        b|\n    c', '<Shift+Tab>', '|a\n    b|\n    c');
    await inPython('Backspace at the start of a line joins it with the one above', 'a\n|b', '<Backspace>', 'a|b');
    await inPython('at the very start of the code it does nothing', '|a', '<Backspace>', '|a');
    await inPython('an empty first line goes', '|\na', '<Backspace>', '|a');
    await run1('in an empty block it takes the block away', `text\n${py('|')}\nmore`, '<Backspace>', 'text\n|\nmore');
    await inPython('Delete before the closing fence does nothing', 'a|', '<Delete>', 'a|');
    await inPython('Delete joins the next line', 'a|\nb', '<Delete>', 'a|b');
    if (MAC) await inPython('Cmd+Backspace clears the line up to the cursor', '    a = 1|2', '<Meta+Backspace>', '|2');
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

    await fresh(py('abcd = 1\nabcd = 2\nabcd = 3|'));
    const [from, to] = await page.evaluate(async () => {
      const { EditorView } = await import('/vendor/codemirror.mjs');
      const view = EditorView.findFromDOM(document.querySelector('.editor'));
      return [[2, 1], [4, 3]].map(([line, ch]) => {
        const r = view.coordsAtPos(view.state.doc.line(line).from + ch, 1);
        return { x: r.left, y: (r.top + r.bottom) / 2 };
      });
    });
    await keyboard.down('Shift');
    await keyboard.down('Alt');
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2);
    await page.mouse.move(to.x, to.y);
    await page.mouse.up();
    await keyboard.up('Alt');
    await keyboard.up('Shift');
    await play('X');
    await all('Shift+Alt+drag selects a column', py('aX|d = 1\naX|d = 2\naX|d = 3'));
    await play('<Escape>');

    await inPython('Home goes to the first character, then to the start', '    a = 1|', '<Home>', '    |a = 1');
    await play('<Home>');
    await is('Home again', py('|    a = 1'));
    await play('<Home>');
    await is('and once more', py('    |a = 1'));
    if (MAC) await inPython('Cmd+Left does the same', '    a = 1|', '<Meta+ArrowLeft>', '    |a = 1');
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
    await fresh('==one== and x^2^, H~2~O\n\n$$\ne^{-x^2}\n$$|');
    const marked = (await page.locator('.md-highlight:not(.md-mark)').allInnerTexts()).join();
    check('only ==marked text== has the marker under it, not what is raised or in a formula', marked === 'one', marked);

    const guides = async () => (await page.locator('.code-line').evaluateAll((lines) => lines.map((l) => l.style.getPropertyValue('--guides') || '0'))).join('');
    await fresh(py('class A:\n\n    def f(x):\n        a = [\n\n        ]\n\n        return a\n\n\nprint(1)|'));
    const ran = await guides();
    check('indentation guides run through a body and end with it', ran === '01123222000', ran);
    await fresh(py('def f():\n    a = 1|'));
    await play('<Enter>');
    check('and are there on the line about to be written', await guides() === '011', await guides());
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
    await offers('words in a language only highlight.js knows', '```ruby\ntotal = 1\n|\n```', 'to', 'total');
    await offersNothing('but not in its strings', '```ruby\ntotal = 1\n|\n```', 'puts "to');
    await offersNothing('nor in its comments', '```ruby\ntotal = 1\n|\n```', 'x # to');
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
    await play('<Escape><Backspace><Backspace><Backspace>lon');
    check('nor for one typed anew', (await offered())[0] === 'longer');
    await fresh(py('nums = []\n|'));
    await play('nums.');
    await offered();
    await play('<Escape>a');
    check('also after a dot', !(await offered()).length && await now() === py('nums = []\nnums.a|'), JSON.stringify(await now()));
    await play('<Escape>');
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

  // The suggestions are up whenever somebody types at the pace of a person. Whoever just
  // writes must get what was written, line after line.
  await part('plain Enter', async () => {
    const write = async (label, lang, start, ...lines) => {
      await fresh(`\`\`\`${lang}\n${start}\n|\n\`\`\``);
      for (const line of lines) {
        await play(line);
        await offered();
        await play('<Enter>');
      }
      const got = (await now()).split('\n').slice(1 + start.split('\n').length).map((line) => line.trim());
      const wrong = lines.map((line, i) => [line, got[i]]).filter(([line, is]) => line !== is);
      check(`plain Enter: ${label}`, !wrong.length, JSON.stringify(wrong));
    };
    await write('Python', 'python', 'def walk(node, edge):', 'import json', 'import numpy as np', 'total = 0', 'totals = total', 'total = totals',
      'if not total', 'return total', 'else', 'pass', 'raise', 'cur = None', 'ans = True', 'cur = ans');
    await write('attributes nobody knows about', 'python', 'def walk(node, edge):', 'a = node.val', 'b = node.next', 'c = node.child', 'd = edge.key', 'e = edge.item',
      'f = edge.low', 'g = edge.start', 'h = edge.end', 'i = edge.u', 'j = edge.v', 'k = edge.w');
    await write('JavaScript', 'js', 'const values = map.values()', 'const val = node.val', 'const value = val', 'const e = edge.v', 'return value', 'default', 'do', 'break');
    await write('shell', 'bash', 'node server.js', 'cd re', 'echo no', 'sort un', 'git push', 'for f in a b', 'do', 'echo lo', 'done', 'ls', 'se');
    await write('SQL in capitals', 'sql', 'select id, name from users', 'SELECT', 'Id, Name', 'FROM Users', 'WHERE id', 'ORDER BY name DESC', 'select', 'in', 'where age');
    await write('names that differ in case only', 'rust', 'let node = 1;', 'struct Node', 'enum Kind');

    // Whole programs, from the first backtick on; the editor does the indentation.
    const program = async (label, lines, expected) => {
      await fresh();
      for (const [i, line] of lines.entries()) {
        await play(line);
        await offered();
        if (i < lines.length - 1) await play('<Enter>');
      }
      await is(`a whole program: ${label}`, expected);
    };
    await program('Python', ['```def two_sum(nums, target):', 'seen = {}', 'for i, n in enumerate(nums):', 'if target - n in seen:', 'return [seen[target - n], i]', 'seen[n] = i', '<Backspace>return []'],
      py('def two_sum(nums, target):\n    seen = {}\n    for i, n in enumerate(nums):\n        if target - n in seen:\n            return [seen[target - n], i]\n        seen[n] = i\n    return []|'));
    await program('Python with branches', ['```for x in xs:', 'try:', 'if x > 1:', 'pass', 'elif x:', 'break', 'else:', 'continue', 'except ValueError:', 'raise', 'finally:', 'done = {"a": 1}'],
      py('for x in xs:\n    try:\n        if x > 1:\n            pass\n        elif x:\n            break\n        else:\n            continue\n    except ValueError:\n        raise\n    finally:\n        done = {"a": 1}|'));
    await program('JavaScript', ['```js', 'function depth(node) {', 'if (!node) return 0', 'const val = node.val', 'for (const child of node.children) {', 'depth(child)<ArrowDown>', 'return val'],
      '```js\nfunction depth(node) {\n  if (!node) return 0\n  const val = node.val\n  for (const child of node.children) {\n    depth(child)\n  }\n  return val|\n}\n```');
    await program('shell', ['```sh', 'for f in a b; do', 'echo "$f"', 'done', 'cd src'], '```sh\nfor f in a b; do\n  echo "$f"\ndone\ncd src|\n```');

    // And the other way round: a word that is only begun is completed.
    const completes = async (label, lang, start, typed, whole) => {
      await fresh(`\`\`\`${lang}\n${start}\n|\n\`\`\``);
      await play(typed);
      await offered();
      await play('<Enter>');
      await is(`Enter completes ${label}`, `\`\`\`${lang}\n${start}\n${whole}|\n\`\`\``);
    };
    await completes('a method of a list, by its name', 'python', 'def f(nums):', 'nums.app', 'nums.append');
    await completes('one of a string', 'python', 'def f(s):', 's.low', 's.lower');
    await completes('part of a tree', 'python', 'def f(root):', 'root.l', 'root.left');
    await completes('a method of anything', 'python', 'def f(thing):', 'thing.app', 'thing.append');
    await completes('a keyword', 'js', 'let a = 1', 'retu', 'return');
    await completes('SQL the way it is typed', 'sql', 'select 1', 'SEL', 'SELECT');
    await offers('what a node has', py('def f(root):\n    |'), 'root.', 'val', 'next', 'left', 'right', 'children');
    await offers('and what else the note says about it', py('def f(node):\n    node.is_word = True\n    |'), 'node.', 'is_word', 'left');
    await offers('what the other one of a class has', py('class Job:\n    def __init__(self, cost):\n        self.cost = cost\n    def __lt__(self, other):\n        |'), 'return self.cost < other.', 'cost');
    await offers('commands where a command stands', '```bash\n|\n```', 'cat a | gre', 'grep');
    await offersNothing('but not behind one', '```bash\n|\n```', 'cd gre');
    await fresh('```bash\nls\n|\n```');
    await play('gre');
    await offered();
    await play('<Tab>');
    await is('in a shell script Tab completes', '```bash\nls\ngrep|\n```');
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

    // ``` then java then Enter, at the pace of a person: by then there is a list of suggestions.
    const above = `${py('javas = rusty = goal = shell = 1')}\n`;
    for (const [word, label] of [['java', 'Java'], ['go', 'Go'], ['sh', 'Shell'], ['py', 'Python']]) {
      await fresh(`${above}|`);
      await play(`\`\`\`${word}`);
      const got = await offered();
      const detail = await page.locator('.suggestions [aria-selected=true] .cm-completionDetail').innerText();
      await play('<Enter>');
      const text = await now();
      check(`a language named in an empty block: ${label}`, got[0] === word && detail === label && text === `${above}\`\`\`${word}\n|\n\`\`\``, `${list(got)} ${detail} ${JSON.stringify(text)}`);
    }
    await fresh(`${above}|`);
    await play('```rus');
    await offered();
    await play('<Tab>');
    await is('Tab takes it, too', `${above}\`\`\`rust\n|\n\`\`\``);
    await play('<Meta+z>');
    await is('undo brings the word back', `${above}${py('rus|')}`);
    await fresh(`${above}|`);
    await play('```go');
    await offered();
    await play('<ArrowDown><Enter>');
    await is('but whoever goes to another suggestion gets that', `${above}${py('goal|')}`);
    await fresh('|');
    await play('```ma');
    const ma = await offered();
    check('words of the language itself come first', ma.indexOf('max') >= 0 && ma.indexOf('max') < ma.indexOf('markdown'), list(ma));
    await offersNothing('no languages once there is more in the block', py('|\nx = 1'), 'jav');
    await fresh('```bash\n|\n```');
    await play('python');
    await offered();
    await play('<Enter>');
    await is('a shell block may well hold the command', '```bash\npython\n|\n```');
  });

  /** Put a rendered note on the page, 400 wide. */
  async function rendered(text, width = 400) {
    await clear();
    await page.evaluate(async ({ value, w }) => (await import('/js/boxes.js')).addTextBox(60, 60, value, w), { value: text, w: width });
    await page.waitForSelector('.md [data-line]');
    // Formulas have fonts of their own; the text next to them moves when those arrive.
    await page.evaluate(async () => { document.body.getBoundingClientRect(); await document.fonts.ready; });
  }
  /** Where on the screen "|" is in a piece of the rendered text. */
  const spot = (shown) => page.evaluate((piece) => {
    const at = piece.indexOf('|');
    const walk = document.createTreeWalker(document.querySelector('.md'), NodeFilter.SHOW_TEXT);
    const nodes = [];
    let text = '';
    for (let node = walk.nextNode(); node; node = walk.nextNode()) { nodes.push([node, text.length]); text += node.data; }
    const index = text.indexOf(piece.replace('|', '')) + at;
    const [node, start] = nodes.findLast(([, from]) => (at ? from < index : from <= index));
    const range = document.createRange();
    const offset = index - start;
    if (at) { range.setStart(node, offset - 1); range.setEnd(node, offset); } else { range.setStart(node, offset); range.setEnd(node, offset + 1); }
    // At 300% it can be below the window.
    const { top } = range.getBoundingClientRect();
    if (top > innerHeight - 60) document.getElementById('scroller').scrollBy(0, top - innerHeight / 2);
    const r = [...range.getClientRects()].at(-1);
    // Whole pixels: a click event has no others, and at 25% a letter is two of them wide.
    return { x: at ? Math.round(r.right) : Math.ceil(r.left), y: r.top + r.height / 2 };
  }, shown);
  /** Where the cursor is: { x, top, bottom } on the screen, and its place in the text. */
  const caret = () => page.evaluate(async () => {
    const { EditorView } = await import('/vendor/codemirror.mjs');
    const view = EditorView.findFromDOM(document.querySelector('.editor'));
    const { head } = view.state.selection.main;
    const r = view.coordsAtPos(head, 1) || view.coordsAtPos(head, -1);
    return { head, x: r.left, top: r.top, bottom: r.bottom };
  });
  /** Click at "|" in the rendered text; the cursor must be at "¦" in the Markdown, and where the pointer is. */
  async function clicks(label, text, shown, expected, { width, near = 12 } = {}) {
    await rendered(text, width);
    const at = typeof shown === 'string' ? await spot(shown) : await shown();
    await page.mouse.click(at.x, at.y);
    await page.waitForSelector('.editor');
    const { head, x, top, bottom } = await caret();
    const want = text.indexOf(expected.replace('¦', '')) + expected.indexOf('¦');
    check(label, head === want, `${JSON.stringify(`${text.slice(0, head)}¦${text.slice(head)}`)}`);
    if (near) check('…right under the pointer', at.y >= top - 3 && at.y <= bottom + 3 && Math.abs(at.x - x) <= near, `pointer ${at.x.toFixed(1)}, ${at.y.toFixed(1)}; cursor ${x.toFixed(1)}, ${top.toFixed(1)} to ${bottom.toFixed(1)}`);
  }
  const zoom = (z) => page.evaluate(async (value) => (await import('/js/zoom.js')).setCanvasZoom(value), z);

  const LONG = 'Two pointers start at both ends of the sorted list and move toward each other; each step rules out one number, so it takes n steps at most.';
  await part('clicks', async () => {
    await clicks('a click puts the cursor where it was made', 'some plain text here', 'plain te|xt', 'plain te¦xt');
    await clicks('at the start', 'some plain text', '|some', '¦some');
    await clicks('at the end', 'some plain text', 'text|', 'text¦');
    await clicks('in the second line of a paragraph', 'first line\nsecond line', 'second l|ine', 'second l¦ine');
    await clicks('on the second row of a long line', LONG, 'ru|les out', 'ru¦les out');
    await clicks('behind bold words', 'some **bold** and *thin* words', 'thin wo|rds', 'thin* wo¦rds', { near: 60 });
    await clicks('in bold words', 'some **bold** words', 'bo|ld', 'bo¦ld', { near: 30 });
    await clicks('in inline code', 'call `nums[lo]` now', 'nums|[lo]', 'nums¦[lo]', { near: 20 });
    await clicks('behind a link', '[this](https://example.com/a) and that', 'and th|at', 'and th¦at', { near: 0 });
    await clicks('in a heading', '## Two sum, sorted\n\ntext', 'sum, s|orted', 'sum, s¦orted', { near: 45 });
    await clicks('in a list', '- one\n- two\n  - three four\n- five', 'three f|our', 'three f¦our');
    await clicks('in a numbered one', '1. one\n2. two\n10. ten eleven', 'ten el|even', 'ten el¦even');
    await clicks('in a task', '- [ ] do it\n- [x] done that', 'done th|at', 'done th¦at', { near: 24 });
    await clicks('in a quote', 'a\n\n> first\n> second one', 'second o|ne', 'second o¦ne');
    await clicks('in a table', '| case | time |\n|---|---|\n| best | short |\n| worst | long one |', 'long o|ne', 'long o¦ne', { near: 0 });
    await clicks('in an empty cell', '| a | b |\n|---|---|\n| x |  |', () => page.locator('.md td').nth(1).boundingBox().then((r) => ({ x: r.x + 8, y: r.y + r.height / 2 })), '| x | ¦', { near: 0 });
    await clicks('behind a formula', 'so $O(n)$ is the time', 'the ti|me', 'the ti¦me', { near: 40 });
    await clicks('in a block of HTML', 'a\n\n<div>\n  <b>some</b> HTML\n</div>\n\nb', 'HT|ML', 'HT¦ML', { near: 0 });
    await clicks('below a block of HTML', 'a\n\n<div>x</div>\n\nlast words', 'last w|ords', 'last w¦ords', { near: 0 });
    const code = `intro\n\n${py('def f(x):\n    return x + 1\n\nprint(f(2))')}\n\nend`;
    await clicks('in code', code, 'return| x + 1', '    return¦ x + 1');
    await clicks('on the last line of code', code, 'print(f|(2))', 'print(f¦(2))');
    await clicks('to the right of a line of code', code, async () => { const p = await spot('x + 1|'); return { x: p.x + 120, y: p.y }; }, 'x + 1¦', { near: 130 });
    await clicks('on the number of a line', code, async () => { const p = await spot('|return x'); return { x: p.x - 60, y: p.y }; }, '¦    return x', { near: 40 });
    await clicks('on an empty line', code, async () => { const p = await spot('|print'); return { x: p.x + 30, y: p.y - 20 }; }, 'x + 1\n¦', { near: 40 });
    await clicks('in code in a list', `- item\n\n  \`\`\`python\n  if x:\n      y = 1\n  \`\`\`\n- more`, 'y |= 1', '      y ¦= 1');
    await clicks('in code in a quote', '> ```js\n> const a = 1;\n> ```', 'a = |1;', 'a = ¦1;');
    await clicks('in indented code', 'a\n\n    x = 1\n    y = 2\n\nb', 'y = |2', '    y = ¦2', { near: 0 });
    await rendered('some text\n\nand more');
    await page.locator('.md').focus();
    await play('<Enter>');
    await is('the keyboard opens it at the end', 'some text\n\nand more|');
    await rendered('tap [that](https://example.com)');
    await page.evaluate(() => { document.querySelector('.md a').addEventListener('click', (e) => e.preventDefault()); });
    await page.locator('.md a').click();
    check('a click on a link does not edit', await page.locator('.editor').count() === 0);

    // What was typed right after the click must all arrive, where the click was.
    await rendered('some plain text here');
    const at = await spot('plain| text');
    await page.mouse.click(at.x, at.y);
    await keyboard.type(' and quick');
    await is('typing goes on at once', 'some plain and quick| text here');
  });

  await part('zoom', async () => {
    const note = `# Title\n\n${LONG}\n\n${py('def add(first, second):\n    total = first + second\n    return total\n# one more line to have a longer one than the box is wide, so that it scrolls')}\n\nlast line`;
    for (const z of [0.25, 0.5, 0.75, 1.5, 2, 3]) {
      await zoom(z);
      const near = 12 * z;
      const width = Math.min(400, 840 / z); // no wider than the window, whatever letters this system has
      await page.evaluate(() => { document.getElementById('scroller').scrollTo(0, 0); });
      await clicks(`at ${z * 100}%: a click in text`, note, 'each step ru|les', 'each step ru¦les', { near, width });
      await clicks(`at ${z * 100}%: a click in code`, note, 'first + sec|ond', 'first + sec¦ond', { near, width });
      // Select with the mouse, in the editor.
      const a = await page.evaluate(async () => {
        const { EditorView } = await import('/vendor/codemirror.mjs');
        const view = EditorView.findFromDOM(document.querySelector('.editor'));
        const from = view.state.doc.toString().indexOf('total = ');
        const [p, q] = [from, from + 5].map((pos) => view.coordsAtPos(pos, 1));
        return { x1: p.left + 0.5, x2: q.left + 0.5, y: (p.top + p.bottom) / 2 };
      });
      await page.mouse.move(a.x1, a.y);
      await page.mouse.down();
      await page.mouse.move((a.x1 + a.x2) / 2, a.y);
      await page.mouse.move(a.x2, a.y);
      await page.mouse.up();
      check(`at ${z * 100}%: selecting with the mouse`, (await now()).includes('    |total| = first'), JSON.stringify(await now()));
      await play('<ArrowRight><End><Enter>tot');
      const names = await offered();
      const where = await page.evaluate(() => {
        const rect = (el) => { const { left, top, right, bottom } = el.getBoundingClientRect(); return { left, top, right, bottom }; };
        const line = document.querySelector('.code-line.active');
        return { list: rect(document.querySelector('.cm-tooltip.suggestions')), line: rect(line), number: getComputedStyle(line, '::before').content, w: innerWidth, h: innerHeight };
      });
      const { x } = await caret();
      check(`at ${z * 100}%: suggestions next to the cursor, within the window`, names[0] === 'total'
        && where.list.left >= 0 && where.list.top >= 0 && where.list.right <= where.w && where.list.bottom <= where.h
        && Math.abs(where.list.left - x) < 40 * Math.max(1, z) && (Math.abs(where.list.top - where.line.bottom) < 8 * Math.max(1, z) || Math.abs(where.list.bottom - where.line.top) < 8 * Math.max(1, z)),
      JSON.stringify({ names: names.slice(0, 3), x, ...where }));
      await play('<Escape>');
      await page.locator('.code-lang').click();
      const pick = await page.evaluate(() => {
        const rect = (el) => { const { left, top, right, bottom } = el.getBoundingClientRect(); return { left, top, right, bottom }; };
        return { list: rect(document.querySelector('.lang-picker')), button: rect(document.querySelector('.code-lang')), w: innerWidth, h: innerHeight };
      });
      check(`at ${z * 100}%: the list of languages at its button, within the window`, pick.list.left >= 0 && pick.list.right <= pick.w && pick.list.bottom <= pick.h && pick.list.top >= 0
        && Math.abs(pick.list.right - pick.button.right) < 12 && (Math.abs(pick.list.top - pick.button.bottom) < 12 || Math.abs(pick.list.bottom - pick.button.top) < 12), JSON.stringify(pick));
      await play('<Escape>');
      await t.shot(`editor-zoom-${z * 100}`);
    }
    await zoom(1);
  });

  /** Paste as the browser delivers it. */
  const paste = (data) => page.locator('.editor').evaluate((el, { text, html }) => {
    const dt = new DataTransfer();
    if (text) dt.setData('text/plain', text);
    if (html) dt.setData('text/html', html);
    const taken = !el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    // What nobody takes the browser puts in; an event made by hand has no such effect.
    if (!taken) document.execCommand('insertText', false, text);
  }, data);

  await part('marks', async () => {
    await run1('Cmd+B makes the selection bold', 'some |bold| words', '<Meta+b>', 'some **|bold|** words');
    await play('<Meta+b>');
    await is('and takes it back', 'some |bold| words');
    await run1('without a selection the word', 'some bo|ld words', '<Meta+b>', 'some **bo|ld** words');
    await play('<Meta+b>');
    await is('and back again', 'some bo|ld words');
    await run1('between words it starts bold text', 'some | words', '<Meta+b>bold<Meta+b> and', 'some **bold** and| words');
    await run1('undo takes the marks away', 'some |bold| words', '<Meta+b><Meta+z>', 'some |bold| words');
    await run1('Cmd+I: italic', 'some |thin| words', '<Meta+i>', 'some *|thin|* words');
    await run1('both at once', 'some |thin| words', '<Meta+i><Meta+b>', 'some ***|thin|*** words');
    await play('<Meta+i>');
    await is('and one of them off again', 'some **|thin|** words');
    await run1('Cmd+E: code', 'call |nums[lo]| now', '<Meta+e>', 'call `|nums[lo]|` now');
    await play('<Meta+e>');
    await is('off', 'call |nums[lo]| now');
    await run1('code with a backtick in it', 'a |b`c| d', '<Meta+e>', 'a `` |b`c| `` d');
    await run1('Cmd+Shift+X: struck out', 'no |longer| so', '<Meta+Shift+x>', 'no ~~|longer|~~ so');
    await play('<Meta+Shift+x>');
    await is('off again', 'no |longer| so');
    await run1('several list items are marked one by one', '|- a\n- b c|', '<Meta+b>', '- |**a**\n- **b c**|');
    await play('<Meta+b>');
    await is('and unmarked', '- |a\n- b c|');
    await run1('also when the selection begins inside of the marks', '- **|a**\n- **b c**|', '<Meta+b>', '- |a\n- b c|');
    await run1('in code Cmd+B does nothing', py('a |b| c'), '<Meta+b>', py('a |b| c'));
    await run1('an asterisk typed over a selection goes around it', 'some |thin| words', '*', 'some *|thin|* words');
    await run1('a letter replaces it', 'some |thin| words', 'x', 'some x| words');

    await run1('Cmd+K makes a link', 'see |that| page', '<Meta+k>', 'see [that](|) page');
    await run1('of the word at the cursor', 'see th|at page', '<Meta+k>', 'see [that](|) page');
    await run1('of an address', 'see |https://example.com/a| now', '<Meta+k>', 'see [|](https://example.com/a) now');
    await run1('of nothing yet', 'see |', '<Meta+k>', 'see [|]()');
    await run1('and takes a link apart', 'see [th|at](https://example.com) page', '<Meta+k>', 'see th|at page');
    check('the search in the sidebar does not hear Cmd+K', await page.evaluate(() => document.activeElement.classList.contains('editor')));
    await fresh('see |that| page');
    await paste({ text: 'https://example.com/a' });
    await is('an address pasted over words makes a link', 'see [that](https://example.com/a)| page');
    await play('<Meta+z>');
    await is('undo', 'see |that| page');
    await fresh('see | page');
    await paste({ text: 'https://example.com/a' });
    await is('elsewhere it is pasted as it is', 'see https://example.com/a| page');
    await fresh('|see| page');
    await paste({ text: 'two words' });
    await is('other text replaces the selection', 'two words| page');
    await fresh('a | b');
    await paste({ text: 'and ' });
    await is('blanks at the end included', 'a and | b');
    await fresh('a |');
    await paste({ text: 'x', html: '<p>some <b>bold</b> text</p><ul><li>one</li></ul>' });
    await is('rich text arrives as Markdown', 'a some **bold** text\n\n- one|');
    await fresh(py('def f():\n    |'));
    await paste({ text: 'if x:\n    y = 1\nz = 2', html: '<pre><b>if</b> x</pre>' });
    await is('code pasted into code goes along with the indentation', py('def f():\n    if x:\n        y = 1\n    z = 2|'));
    await fresh('> ```python\n> |\n> ```');
    await paste({ text: 'a = 1\n\nb = 2' });
    await is('and gets the marks of a quote', '> ```python\n> a = 1\n>\n> b = 2|\n> ```');
  });

  await part('undo', async () => {
    // Cmd+Z takes back what the editor did by itself; where somebody typed something that set
    // it off, the typed text stays.
    const back = async (label, start, script, after, before = start) => {
      await fresh(start);
      await play(script);
      const first = await now();
      await play('<Meta+z>');
      const second = await now();
      check(`undo: ${label}`, first === after && second === before, `${JSON.stringify(first)}, then ${JSON.stringify(second)}`);
    };
    await back('the next item of a list', '1. a|\n2. b', '<Enter>', '1. a\n2. |\n3. b');
    await back('the end of a list', '- a\n- |', '<Enter>', '- a\n\n|');
    await back('an item moved in', '- a\n- b|', '<Tab>', '- a\n  - b|');
    await back('and out', '- a\n  - b|', '<Shift+Tab>', '- a\n- b|');
    await back('a marker taken away', '- a\n- |b', '<Backspace>', '- a\n|b');
    await back('a new block', '|', '```', '```python\n|\n```', '```|');
    await back('a wrapped one', '|a|', '```', '```python\n|a|\n```', '```|a|```');
    await back('a closing fence moved back', '```python\nif x:\n    |', '```', '```python\nif x:\n```|', '```python\nif x:\n    ```|');
    await back('a formula closed', '$$|', '<Enter>', '$$\n|\n$$', '$$\n|');
    await back('a bracket that closed itself', py('f|'), '(', py('f(|)'));
    await back('brackets around a selection', py('|a|'), '(', py('(|a|)'));
    await back('the line between brackets', py('x = [|]'), '<Enter>', py('x = [\n    |\n]'));
    await back('else: moved out', py('if a:\n    b\n    |'), 'else:', py('if a:\n    b\nelse:|'), py('if a:\n    b\n    else:|'));
    await back('fi moved out', '```bash\nif a; then\n  b\n  |\n```', 'fi<Enter>', '```bash\nif a; then\n  b\nfi\n|\n```', '```bash\nif a; then\n  b\n  fi\n  |\n```');
    await back('a comment', py('a|'), '<Meta+/>', py('# a|'));
    await back('a moved line', py('a|\nb'), '<Alt+ArrowDown>', py('b\na|'));
    await back('a deleted one', py('a|\nb'), '<Meta+Shift+k>', py('b|'));
    await back('a link', 'see |that|', '<Meta+k>', 'see [that](|)');
    await fresh(py('a|'));
    await page.locator('.code-lang').click();
    await play('rust<Enter><Meta+z>');
    await is('undo: another language', py('a|'));
    // With nothing left to undo, the key must not reach the undo of the whole page.
    const reached = await page.evaluate(async (cmd) => {
      let seen = 0;
      document.addEventListener('keydown', () => { seen += 1; }, { once: true });
      await new Promise((done) => { setTimeout(done, 0); });
      document.querySelector('.editor').dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', keyCode: 90, [cmd]: true, bubbles: true, cancelable: true }));
      return seen;
    }, MAC ? 'metaKey' : 'ctrlKey');
    check('Cmd+Z stays in the editor', reached === 0);
  });

  await part('copying', async () => {
    // With the real keys and the (headless browser's own) clipboard.
    const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
    await run1('with nothing selected Cmd+C and Cmd+V double the line', py('a = 1\nb =| 2\nc'), '<Meta+c><Meta+v>', py('a = 1\nb = 2\nb =| 2\nc'));
    check('only the line is on the clipboard', await clipboard() === 'b = 2', JSON.stringify(await clipboard()));
    await run1('it goes above another line', py('    a = 1|\nif b:'), '<Meta+c><ArrowDown><Meta+v>', py('    a = 1\n    a = 1\nif b:|'));
    await run1('Cmd+X takes the line away', py('a\nb|\nc'), '<Meta+x>', py('a\n|c'));
    await play('<Meta+v>');
    await is('and Cmd+V puts it back', py('a\nb\n|c'));
    await fresh('> ```python\n> |if a:\n>     b|\n> ```');
    await play('<Meta+c>');
    check('code in a quote is copied without its marks', await clipboard() === 'if a:\n    b', JSON.stringify(await clipboard()));
    await play('<ArrowRight><Enter><Meta+v>');
    await is('and gets them back where it is pasted', '> ```python\n> if a:\n>     b\n>     if a:\n>         b|\n> ```');
    await run1('a line of text as well', 'one\ntwo|', '<Meta+c><Meta+v>', 'one\ntwo\ntwo|');
  });

  await part('dropping', async () => {
    const drop = (at, data) => page.evaluate(async ({ x, y, text, files }) => {
      const dt = new DataTransfer();
      if (text) dt.setData('text/plain', text);
      for (const [name, type, content] of files || []) dt.items.add(new File([content], name, { type }));
      const target = document.elementFromPoint(x, y);
      for (const type of ['dragenter', 'dragover', 'drop']) {
        target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
        await new Promise((done) => { requestAnimationFrame(done); });
      }
    }, { ...at, ...data });
    const at = (piece) => page.evaluate(async (text) => {
      const { EditorView } = await import('/vendor/codemirror.mjs');
      const view = EditorView.findFromDOM(document.querySelector('.editor'));
      const r = view.coordsAtPos(view.state.doc.toString().indexOf(text));
      return { x: r.left + 1, y: (r.top + r.bottom) / 2 };
    }, piece);
    await fresh('one two\n\nthree|');
    await drop(await at('two'), { text: 'and ' });
    await is('text from elsewhere goes where it is dropped', 'one and |two\n\nthree');
    await fresh(`${py('a = 1\nb = 2')}|`);
    await drop(await at('b = 2'), { text: 'x\t1\ny\t2\n' });
    await is('into code as it is', `${py('a = 1\nx\t1\ny\t2\n|b = 2')}`);
    await fresh('one\ntwo|');
    await drop(await at('one'), { files: [['notes.pdf', 'application/pdf', '%PDF-1.4']] });
    await t.until(async () => (await now()).includes('notes'));
    await is('a file becomes a link on a line of its own', '[notes.pdf](assets/notes.pdf)\n|one\ntwo');
    await fresh(`${py('a = 1\nb = 2')}\n|`);
    await drop(await at('a = 1'), { files: [['plot.svg', 'image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>']] });
    await t.until(async () => (await now()).includes('plot'));
    await is('a picture dropped on code goes below the block', `${py('a = 1\nb = 2')}\n![plot](assets/plot.svg)\n|\n`);

    // Moving text by dragging it.
    await fresh('one |two |three four');
    const from = await at('two');
    const to = await at('four');
    await page.mouse.move(from.x + 8, from.y);
    await page.mouse.down();
    await page.waitForTimeout(250); // a Mac takes a quick move for the start of a new selection
    await page.mouse.move(from.x + 30, from.y, { steps: 4 });
    await page.mouse.move(to.x, to.y, { steps: 8 });
    await page.mouse.up();
    await is('selected text can be dragged to another place', 'one three |two |four');
    await play('<ArrowRight>');
    await drop(await at('one'), { text: 'from elsewhere ' });
    await is('and text from elsewhere still be dropped', 'from elsewhere |one three two four');
  });

  await part('composition', async () => {
    // What the browser does while a Japanese or Korean keyboard is in use.
    const cdp = await page.context().newCDPSession(page);
    const compose = async (steps, result) => {
      for (const text of steps) await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
      await cdp.send('Input.insertText', { text: result });
    };
    await fresh('|');
    await compose(['ㅎ', '하', '한'], '한');
    await compose(['ㄱ', '그', '글'], '글');
    await is('Korean in prose', '한글|');
    await fresh('- a|');
    await play('<Enter>');
    await compose(['に', 'にほ', 'にほん', '日本'], '日本');
    await is('Japanese in a list', '- a\n- 日本|');
    await play('<Enter>b');
    await is('and the list goes on after it', '- a\n- 日本\n- b|');
    await fresh(py('x = "|"'));
    await compose(['か', 'かん', '漢字'], '漢字');
    await is('in a string', py('x = "漢字|"'));
    await fresh(py('# |'));
    await compose(['ㅎ', '하'], '하');
    await play('<Enter>y');
    await is('in a comment', py('# 하\ny|'));
    await fresh('``|');
    await play('`');
    await compose(['ㅂ', '벼', '변'], '변');
    await compose(['ㅅ', '수'], '수');
    await is('as the first thing in a block of code', py('변수|'));
    await fresh(py('|x = 1'));
    await compose(['ㅂ', '벼', '변'], '변');
    await is('and in front of its first line', py('변|x = 1'));
    await fresh(py('|'));
    await cdp.send('Input.imeSetComposition', { text: '(', selectionStart: 1, selectionEnd: 1 });
    await is('nothing closes itself while composing', py('(|'));
    await cdp.send('Input.insertText', { text: '(' });
    await fresh('``|');
    await cdp.send('Input.imeSetComposition', { text: '`', selectionStart: 1, selectionEnd: 1 });
    await is('and no block comes of it', '```|');
    await cdp.send('Input.insertText', { text: '`' });
    await fresh('a |b| c');
    await compose(['ㅎ', '하'], '하');
    await is('it replaces a selection', 'a 하| c');
    await play('<Meta+z>');
    await is('in one step to undo', 'a |b| c');
    check('no list pops up in the middle', await page.locator('.cm-tooltip').count() === 0);
  });

  await part('right to left', async () => {
    const ways = (selector) => page.locator(selector).evaluateAll((list) => list.map((el) => getComputedStyle(el).direction).join(' '));
    const note = 'שלום `x = 1` עולם.\n\n- אחד\n- שניים\n\nEnglish, with מילה in it.\n\n```python\n# הערה\n```';
    await rendered(note);
    check('a paragraph and a list run as their first letter says', await ways('.md > *') === 'rtl rtl ltr ltr', await ways('.md > *'));
    check('…and code from left to right', await ways('.md code') === 'ltr ltr', await ways('.md code'));
    await page.locator('.md > p').first().click();
    const lines = await ways('.cm-line');
    check('in the editor, too', lines === 'rtl ltr rtl rtl ltr ltr ltr ltr ltr ltr', lines);
    await play('<Meta+Home><ArrowLeft>X');
    check('there the left arrow goes on in the text', (await now()).startsWith('שX|לום'), await now());
    await rendered('Nothing of that kind');
    check('other notes say nothing about it', await page.locator('.md [dir]').count() === 0);
    await page.locator('.md > p').click();
    await play('<End><Enter>ש');
    check('…until such a letter is typed', await ways('.cm-line') === 'ltr rtl', await ways('.cm-line'));
  });

  await part('leaving', async () => {
    const elsewhere = () => page.locator('#surface').click({ position: { x: 900, y: 500 } });
    const texts = () => page.evaluate(async () => [...(await import('/js/core.js')).state.boxes.values()].map(({ box }) => box.text));
    const editing = async () => await page.locator('.box.editing .editor').count() === 1;
    await fresh('|');
    await play('some text<Escape>');
    check('Escape finishes', !await editing() && JSON.stringify(await texts()) === '["some text"]', JSON.stringify(await texts()));
    check('with the focus on the box', await page.evaluate(() => document.activeElement.matches('.md')));
    await play('<Enter>');
    check('Enter goes on editing', await editing());
    await play(' and more\n\n  <Meta+Enter>');
    check('Cmd+Enter finishes too, without the blank space at the end', JSON.stringify(await texts()) === '["some text and more"]', JSON.stringify(await texts()));
    await page.locator('.box .md').click({ position: { x: 20, y: 20 } });
    await page.evaluate(() => {
      const { hasFocus } = document;
      document.hasFocus = () => false;
      document.querySelector('.editor').dispatchEvent(new FocusEvent('blur'));
      document.hasFocus = hasFocus;
    });
    check('switching to another window does not', await editing());
    await page.evaluate(() => { const d = document.createElement('dialog'); d.id = 'probe'; d.innerHTML = '<input>'; document.body.append(d); d.showModal(); });
    check('nor does a dialog', await editing() && await page.evaluate(() => document.activeElement.matches('#probe input')));
    await page.evaluate(() => { document.getElementById('probe').close(); document.getElementById('probe').remove(); });
    check('after which typing goes on', await editing() && await page.evaluate(() => document.activeElement.matches('.editor')));
    await page.locator('#page-filter, #filter, input[type=search]').first().click();
    check('clicking in the sidebar does', !await editing());
    await page.locator('.box .md').click({ position: { x: 20, y: 20 } });
    await elsewhere();
    check('so does a click on the canvas, where a new box begins', await editing() && await page.locator('.box').count() === 2);
    await play('<Escape>');
    check('an empty box is gone when it is left', JSON.stringify(await texts()) === '["some text and more"]', JSON.stringify(await texts()));
    await page.locator('.box .md').click({ position: { x: 20, y: 20 } });
    await play('<Meta+a><Backspace>');
    await elsewhere();
    await play('<Escape>');
    check('also one that was emptied', JSON.stringify(await texts()) === '[]', JSON.stringify(await texts()));
    const popups = page.locator('.editor-popups > *');
    check('nothing is left behind of what popped up', await popups.count() === 0);
    for (const [how, leave] of [['a click elsewhere', elsewhere], ['Cmd+Enter', () => play('<Meta+Enter>')]]) {
      await fresh(py('nums = []\n|'));
      await play('nums.');
      await offered();
      const lists = page.locator('.cm-tooltip');
      const open = await lists.count();
      await leave();
      check(`nor with a list still open: ${how}`, open === 1 && await lists.count() === 0 && (await texts())[0] === py('nums = []\nnums.'), JSON.stringify(await texts()));
    }

    await fresh('some text|');
    await page.locator('.editor').fill('filled\nin');
    check('a tool can fill in the text', await t.editorText() === 'filled\nin', await t.editorText());
    check('and it counts', await t.until(() => t.read('Work').includes('filled\nin')), t.read('Work'));
  });

  await part('rendered', async () => {
    const code = `${py('def f(x):\n    return x\n\nprint(f(2))')}\n\ntext`;
    await rendered(code);
    const numbers = page.locator('.md .code-numbers');
    check('code has line numbers', await numbers.innerText() === '1\n2\n3\n4' && await numbers.isVisible());
    const lines = await page.evaluate(() => { const r = (sel) => document.querySelector(sel).getBoundingClientRect(); return [r('.md .code-numbers'), r('.md pre')].map(({ top, height }) => [top, height]); });
    check('next to its lines', JSON.stringify(lines[0]) === JSON.stringify(lines[1]), JSON.stringify(lines));
    check('its language', await page.locator('.codeblock-head span').innerText() === 'python');
    await page.locator('.codeblock').hover();
    await page.locator('.copy-btn').click();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    check('a button copies the code alone', copied.trimEnd() === 'def f(x):\n    return x\n\nprint(f(2))', JSON.stringify(copied));
    await page.evaluate(() => getSelection().selectAllChildren(document.querySelector('.md')));
    check('and selecting leaves the numbers out', !/^\s*1\s*$/m.test(await page.evaluate(() => getSelection().toString())), await page.evaluate(() => getSelection().toString()));
    await settings({ lineNumbers: false });
    check('the setting turns the numbers off at once', !await numbers.isVisible());
    await page.locator('.md').focus();
    await play('<Enter>');
    const number = () => page.evaluate(() => getComputedStyle(document.querySelector('.code-line'), '::before').content);
    check('in the editor too', await number() === 'none', await number());
    await settings({ lineNumbers: true });
    check('and on, while it is open', await number() === 'counter' || /attr|"1"/.test(await number()), await number());
  });

  await part('long notes', async () => {
    const problem = (i) => `## Problem ${i}: pairs with a sum\n\nSome words about the idea, with **bold** and *thin* ones, \`nums[lo]\` and a [link](https://example.com/${i}) that make this line longer than the box is wide.\n\n`
      + `- first think of the brute force\n- then what it does twice\n  - the same pair\n- use a dict\n\n${py(`def two_sum_${i}(nums, target):\n    seen = {}\n    for i, n in enumerate(nums):\n        if target - n in seen:  # found it\n            return [seen[target - n], i]\n        seen[n] = i\n    return []`)}\n\n1. time is O(n)\n2. space too\n\n> A note to remember.\n\n`;
    const note = Array.from({ length: 23 }, (_, i) => problem(i + 1)).join('').split('\n').slice(0, 500).join('\n').trimEnd();
    const lineCount = note.split('\n').length;
    for (const [i, name] of [[1, 'at the top'], [12, 'in the middle'], [20, 'near the end']]) {
      await rendered(note, 560);
      const at = await page.evaluate((n) => {
        const all = [...document.querySelectorAll('.md .codeblock')];
        all[n - 1].scrollIntoView({ block: 'center' });
        const walk = document.createTreeWalker(all[n - 1], NodeFilter.SHOW_TEXT);
        for (let node = walk.nextNode(); node; node = walk.nextNode()) {
          const k = node.data.indexOf('# found');
          if (k < 0) continue;
          const range = document.createRange();
          range.setStart(node, k);
          range.setEnd(node, k + 1);
          const r = range.getBoundingClientRect();
          return { x: r.left + 0.5, y: r.top + r.height / 2 };
        }
        return null;
      }, i);
      const top = () => page.evaluate(() => document.getElementById('scroller').scrollTop);
      const before = await top();
      await page.mouse.click(at.x, at.y);
      await keyboard.type('well, ');
      const spotAt = await caret();
      const lines = note.split('\n');
      const row = lines.findIndex((line) => line.startsWith(`def two_sum_${i}(`)) + 3;
      const expected = [...lines];
      expected[row] = expected[row].replace('# found', 'well, # found');
      check(`${lineCount} lines: a click ${name} and typing at once`, await t.editorText() === expected.join('\n'), expected[row]);
      // The app leaves the page alone for less than 40 (keepInPlace in editor.js).
      check('…in the place where it was made', Math.abs((spotAt.top + spotAt.bottom) / 2 - at.y) < 41, `${at.y}, ${JSON.stringify(spotAt)}`);
      await play('<Escape><Escape>');
      check('…and back without a jump', Math.abs(await top() - before) < 2, `${before} -> ${await top()}`);
    }
    // How long the browser is busy with one letter.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    const busy = async () => (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'TaskDuration').value * 1000;
    for (const [sel, name, words] of [['.md p', 'prose', 'some plain words, '], ['.md pre', 'code', 'total = first + second ']]) {
      await rendered(note, 560);
      await page.evaluate((s) => [...document.querySelectorAll(s)].at(10).scrollIntoView({ block: 'center' }), sel);
      await page.locator(sel).nth(10).click({ position: { x: 120, y: 24 } });
      await page.waitForTimeout(300);
      const before = await busy();
      const text = words.repeat(3);
      for (const letter of text) { await keyboard.type(letter); await page.waitForTimeout(16); }
      const each = (await busy() - before) / text.length;
      console.log(`${lineCount} lines, typing in ${name}: ${each.toFixed(1)} ms for each letter`);
      check(`typing in ${name} stays fluid`, each < 60, `${each} ms`);
      await play('<Escape><Escape>');
    }

    // A picture above takes one line in the editor: the text that was clicked stays where it is.
    const picture = '<img src="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%22300%22 height=%22400%22/%3E" width="300" height="400">';
    const below = `${picture}\n\nsome words below\n\n${'line\n\n'.repeat(60)}end`;
    await rendered(below);
    await t.until(() => page.evaluate(() => document.querySelector('.md img').getBoundingClientRect().height > 300));
    await page.evaluate(() => { document.getElementById('scroller').scrollTop = 420; });
    const top0 = await page.evaluate(() => document.getElementById('scroller').scrollTop);
    const word = await spot('some w|ords');
    await page.mouse.click(word.x, word.y);
    await page.waitForSelector('.editor');
    const under = await caret();
    check('text below a picture stays under the pointer', Math.abs(word.y - (under.top + under.bottom) / 2) < 24, `${word.y}, ${JSON.stringify(under)}`);
    await play('<Escape>');
    check('and all is as before afterwards', Math.abs(await page.evaluate(() => document.getElementById('scroller').scrollTop) - top0) < 2);
  });

  await part('loading', async () => {
    // The very first click after the page appears, and typing right after it.
    await clear();
    await page.evaluate(async () => {
      const { addTextBox, changed } = await import('/js/boxes.js');
      addTextBox(60, 60, 'a note that is there when the page opens', 400);
      changed('Add');
    });
    await t.until(() => t.read('Work').includes('a note that is there'));
    await page.waitForTimeout(300);
    const other = await t.newPage();
    await other.goto(`${t.url}#/page/Work`, { waitUntil: 'commit' });
    await other.locator('.box .md').waitFor();
    const r = await other.locator('.box .md').boundingBox();
    await other.mouse.click(r.x + 14, r.y + r.height / 2);
    await other.keyboard.type('Here is ');
    const text = await other.locator('.editor').evaluate((el) => el.value);
    check('the first click after loading edits, and no key is lost', text.replace('Here is ', '') === 'a note that is there when the page opens' && text.length === 48, JSON.stringify(text));
    const loads = (name) => other.evaluate((part) => performance.getEntriesByType('resource').filter((e) => e.name.includes(part)).map((e) => Math.round(e.startTime)), name);
    const [bundle, own] = [await loads('/vendor/codemirror.mjs'), await loads('/js/editor/setup.js')];
    check('the editor is loaded once, and early', bundle.length === 1 && bundle[0] <= own[0], `${bundle}, ${own}`);
    await other.close();
  });

  await part('phone', async () => {
    const phone = await t.newPage({ ...devices['iPhone 15'] });
    await phone.goto(`${t.url}#/page/Work`);
    await phone.waitForFunction(() => document.title.startsWith('Work'));
    const code = py('def two_sum(nums, target):\n    seen = {}\n    for i, n in enumerate(nums):\n        seen[n] = i');
    await phone.evaluate(async (text) => {
      const [{ state }, { addTextBox, removeBox }] = await Promise.all(['core', 'boxes'].map((name) => import(`/js/${name}.js`)));
      for (const id of [...state.boxes.keys()]) removeBox(id);
      addTextBox(10, 50, text, 360);
    }, `Some words.\n\n${code}`);
    await phone.waitForSelector('.md pre');
    const height = () => phone.locator('.box').evaluate((el) => el.getBoundingClientRect().height);
    const before = await height();
    const tap = async (locator, dx = 0.5) => { const r = await locator.boundingBox(); await phone.touchscreen.tap(r.x + r.width * dx, r.y + r.height / 2); };
    const at = await phone.evaluate(() => {
      const walk = document.createTreeWalker(document.querySelector('.md pre'), NodeFilter.SHOW_TEXT);
      for (let node = walk.nextNode(); node; node = walk.nextNode()) {
        const k = node.data.indexOf('seen =');
        if (k < 0) continue;
        const range = document.createRange();
        range.setStart(node, k + 4);
        range.setEnd(node, k + 5);
        const r = range.getBoundingClientRect();
        return { x: r.left, y: r.top + r.height / 2 };
      }
      return null;
    });
    await phone.touchscreen.tap(at.x, at.y); // picks the box
    await phone.waitForTimeout(450); // not a double tap
    await phone.touchscreen.tap(at.x, at.y);
    const editor = phone.locator('.editor');
    await editor.waitFor();
    const text = () => editor.evaluate((el) => `${el.value.slice(0, el.selectionStart)}|${el.value.slice(el.selectionEnd)}`);
    check('a tap edits where it was made', await text() === `Some words.\n\n${code}`.replace('seen =', 'seen| ='), JSON.stringify(await text()));
    check('and nothing moves', Math.abs(await height() - before) < 1, `${before}, ${await height()}`);
    const helps = () => editor.evaluate((el) => [el.spellcheck, el.getAttribute('autocorrect'), el.getAttribute('autocapitalize')].join(' '));
    check('the phone does not correct code', await helps() === 'false off off', await helps());
    await phone.keyboard.press('End');
    await phone.keyboard.press('Enter');
    await phone.keyboard.type('en');
    const entries = phone.locator('.cm-tooltip.suggestions li');
    await entries.first().waitFor();
    await phone.waitForTimeout(90);
    check('suggestions are big enough for a finger', (await entries.first().boundingBox()).height >= 36, String((await entries.first().boundingBox()).height));
    await tap(entries.filter({ hasText: 'enumerate' }).first(), 0.3);
    check('a tap takes one, and editing goes on', (await text()).includes('    enumerate|\n'), JSON.stringify(await text()));
    await tap(phone.locator('.code-lang'));
    const picker = phone.locator('.lang-picker');
    await picker.waitFor();
    const r = await picker.boundingBox();
    check('the list of languages is at the top, above the keyboard', r.y >= 0 && r.y < 20 && r.y + r.height < 340 && r.x >= 0 && r.x + r.width <= 393, JSON.stringify(r));
    await tap(picker.locator('[role=option]', { hasText: 'Java' }).filter({ hasNotText: 'Script' }).first(), 0.3);
    check('and works by touch', (await text()).startsWith('Some words.\n\n```java\n') && await phone.locator('.box.editing').count() === 1, JSON.stringify(await text()));
    await phone.keyboard.press('Meta+Home');
    check('but it corrects words', await helps() === 'true on sentences', await helps());
    await phone.touchscreen.tap(200, 600);
    check('a tap elsewhere finishes', await t.until(async () => await phone.locator('.box:not(.editing) .md pre').count() === 1));
    await phone.context().close();
  });
});

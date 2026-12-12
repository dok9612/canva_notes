// Where the parts meet: things a person does in one go that pass through several modules, and
// files that were written somewhere else.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { run } = require('../harness');

// Everything that has a checkbox, between things that only look like one.
const TASKS = `<!-- box id=t x=80 y=80 w=600 -->
- [x](https://example.com) a link called x
- [ ]no space after it
- [ ] first
- [ ] second

> - [ ] quoted

\`\`\`\`md
- [ ] in a fence
\`\`\`
- [ ] still in it
\`\`\`\`

    - [ ] indented code

$$
- [ ] math
$$

1. [ ] numbered

* [ ] star
+ [X] plus
- item
  - [ ] nested
`;
const OLD = `<!-- box id=a1 x=80 y=80 w=520 -->
# Old page

Written by the first version.

<!-- box id=h1 x=640 y=80 w=400 h=300 zoom=1.25 type=html -->
![[assets/demo.html]]
`;

// What Word and Excel put on the clipboard, shortened. A bullet or a number is text there.
const wordItem = (level, list, sign, text) => `<p class=MsoListParagraphCxSpMiddle style='text-indent:-.25in;mso-list:l${list} level${level} lfo${list + 1}'><![if !supportLists]><span
 style='font-family:Symbol'><span style='mso-list:Ignore'>${sign}<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp; </span></span></span><![endif]>${text}<o:p></o:p></p>`;
const WORD = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><meta name=Generator content="Microsoft Word 15"><style><!-- p.MsoNormal {font-size:12.0pt;} --></style></head><body>
<h1>Trip<o:p></o:p></h1>${wordItem(1, 0, '·', 'Passport')}${wordItem(2, 0, 'o', 'and a copy')}${wordItem(1, 0, '·', 'Tickets')}${wordItem(1, 1, '3.', 'Pack')}${wordItem(1, 1, '4.', 'Go')}</body></html>`;
const CELLS = `<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta name=Generator content="Microsoft Excel 15"><style><!-- td {white-space:nowrap;} --></style></head>
<body><table><tr><td>Month</td><td>Sum</td></tr><tr><td>May</td><td>12.5</td></tr></table></body></html>`;
const TABLE = '| Month | Sum |\n| --- | --- |\n| May | 12.5 |';
const CODE = 'def first(nums):\n    # of them all\n    return nums[0]';
const inVSCode = (mode) => ({ text: CODE, html: `<div style="font-family: Menlo, monospace; white-space: pre;"><div><span>${CODE}</span></div></div>`, data: JSON.stringify({ version: 1, mode }) });

const BOARD = `<!-- box id=a x=96 y=96 w=360 -->
Alpha has words to read

<!-- box id=b x=96 y=300 w=360 -->
Beta

<!-- box id=g x=600 y=96 w=440 h=300 type=group title="Week" -->

<!-- box id=m x=624 y=168 w=380 group=g -->
Member
`;

// The note "half" starts in the frame, but most of it is outside: it is not in the group.
const BESIDE = `<!-- box id=g x=96 y=96 w=440 h=300 type=group title="Week" color=blue border=dashed -->

<!-- box id=m x=120 y=168 w=380 color=green group=g -->
Member

<!-- box id=half x=120 y=360 w=380 -->
One

Two

Three
`;

run('together', {
  allow: /status of 409 .*name=Shared/, // two windows save the same page at once
  pages: {
    Tasks: TASKS,
    Keys: BOARD,
    Keys2: BOARD,
    Shared: BOARD,
    Beside: BESIDE,
    Blank: '',
    Paste: '<!-- box id=a x=80 y=600 w=500 -->\nBefore after\n',
    Old: OLD,
    Windows: OLD.replace(/\n/g, '\r\n'),
    Foreign: '# Plain file\n\nNo box lines here.  \nTwo blanks at the end of the line above.',
  },
  files: { 'assets/demo.html': '<h1>Demo</h1>' },
}, async (t) => {
  const { page, check, sleep, until } = t;
  const bytes = (id) => fs.readFileSync(path.join(t.vault, `${id}.md`));
  /** The lines of a file that are not as they were, as "before => after". */
  const changes = (before, after) => {
    const now = after.split('\n');
    return before.split('\n').map((line, i) => (line === now[i] ? '' : `${line} => ${now[i]}`)).filter(Boolean);
  };

  // ---------- ticking tasks ----------
  await t.open('Tasks');
  const boxes = page.locator('.md .task-item input');
  const names = await boxes.evaluateAll((all) => all.map((el) => el.closest('li').textContent.trim()));
  check('only real tasks have a checkbox', names.join() === 'first,second,quoted,numbered,star,plus,nested', names.join());
  const wrong = [];
  for (const [i, name] of names.entries()) {
    const before = t.read('Tasks');
    await boxes.nth(i).click();
    await until(() => t.read('Tasks') !== before);
    const changed = changes(before, t.read('Tasks'));
    if (changed.length !== 1 || !changed[0].split(' => ')[0].endsWith(`] ${name}`)) wrong.push(`${name}: ${changed.join(' | ') || 'nothing'}`);
  }
  check('each checkbox ticks its own line', !wrong.length, wrong.join('\n'));
  await boxes.nth(1).focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('Tab');
  check('the keyboard goes on from the checkbox it ticked', await boxes.nth(2).evaluate((el) => document.activeElement === el));

  // ---------- files from elsewhere ----------
  for (const id of ['Old', 'Windows', 'Foreign']) {
    const before = bytes(id);
    await t.open(id);
    await page.mouse.click(1300, 800);
    check(`${id}: a click on empty canvas opens a box`, await page.locator('.cm-editor').count() === 1);
    await page.keyboard.press('Escape');
    await page.locator('.box-text .md').first().click();
    await page.locator('.cm-editor').waitFor();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Escape');
    await sleep(700); // longer than a save waits
    check(`${id}: as long as nothing is changed, the file stays as it is`, bytes(id).equals(before), String(bytes(id)));
  }

  // ---------- what other programs put on the clipboard ----------
  await t.open('Paste');
  /** Paste what is given as html, text, a picture, or VS Code's own data. Not the real clipboard. */
  const paste = (content) => page.evaluate((content) => {
    const data = new DataTransfer();
    const types = { html: 'text/html', text: 'text/plain', data: 'vscode-editor-data' };
    for (const [key, type] of Object.entries(types)) if (content[key]) data.setData(type, content[key]);
    if (content.picture) data.items.add(new File(['x'], content.picture, { type: 'image/png' }));
    (document.activeElement || document.body).dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, content);
  /** The text of the box that a paste on the canvas makes. */
  async function pasted(content) {
    const before = await t.boxIds();
    await page.locator('#scroller').focus();
    await paste(content);
    let id;
    await until(async () => { id = (await t.boxIds()).find((b) => !before.includes(b)); return id && t.read('Paste').includes(`id=${id} `); });
    return (t.read('Paste').split(`id=${id} `)[1] || '').replace(/^.*-->\n/, '').split('\n<!-- box')[0].trim();
  }
  const is = (label, got, expected) => check(label, got === expected, JSON.stringify(got));
  is('cells from Excel are a table, not the picture Excel adds', await pasted({ html: CELLS, text: 'Month\tSum\nMay\t12.5\n', picture: 'image.png' }), TABLE);
  is('lists from Word are lists', await pasted({ html: WORD, text: 'Trip' }), '# Trip\n\n- Passport\n  - and a copy\n- Tickets\n\n3. Pack\n4. Go');
  is('…also as plain text', await pasted({ text: '·\tPassport\no\tand a copy\n1.\tPack\n2.\tGo' }), '- Passport\n  - and a copy\n1. Pack\n2. Go');
  is('code from VS Code is a code block in its language', await pasted(inVSCode('python')), `\`\`\`python\n${CODE}\n\`\`\``);
  is('Markdown from VS Code is Markdown', await pasted({ ...inVSCode('markdown'), text: '# One\n\n- two' }), '# One\n\n- two');
  check('a picture from a web page is a picture', /^!\[image.*\]\(assets\/image.*\.png\)$/.test(await pasted({ html: '<meta charset="utf-8"><img src="https://example.com/cat.png" alt="A cat">', picture: 'image.png' })));
  check('a file is that file', /^!\[my cat\]/.test(await pasted({ text: 'my cat.png', picture: 'my cat.png' })));

  await page.locator(`${t.boxSel('a')} .md`).click();
  await page.locator('.cm-editor').waitFor();
  await page.keyboard.press('Home');
  for (let i = 0; i < 'Before '.length; i++) await page.keyboard.press('ArrowRight');
  await paste({ html: CELLS, text: 'Month\tSum\nMay\t12.5\n', picture: 'image.png' });
  is('a table pasted into a sentence gets lines of its own', await t.editorText(), `Before \n${TABLE}\n\nafter`);
  await page.keyboard.press('Escape');

  // ---------- a file that takes its time ----------
  let letGo;
  await page.route('**/api/asset?**', async (route) => { await new Promise((go) => { letGo = go; }); await route.continue(); });
  /** Paste a picture, do something else, and only then let it arrive. */
  async function late(name, meanwhile) {
    letGo = null;
    await paste({ picture: name });
    await until(() => letGo);
    await meanwhile();
    letGo();
  }
  await page.locator('#scroller').focus();
  await late('first.png', () => t.open('Foreign'));
  check('a picture lands on the page it was pasted on, also if another one is open by then',
    await until(() => /\n<!-- box id=\w+ [^\n]*-->\n!\[first\]\(assets\/first\.png\)\n$/.test(t.read('Paste'))) && !t.read('Foreign').includes('first'), t.read('Paste'));
  await t.open('Paste');
  check('…and is there when one comes back', await page.locator('.box img[alt="first"]').count() === 1);
  await page.locator(`${t.boxSel('a')} .md`).click();
  await page.locator('.cm-editor').waitFor();
  await late('second.png', async () => { await page.keyboard.press('Escape'); await page.locator('.cm-editor').waitFor({ state: 'detached' }); });
  check('a picture pasted into a box lands in it, also if the box was closed by then',
    await until(() => /<!-- box id=a [^<]*\(assets\/second\.png\)/.test(t.read('Paste'))) && await page.locator(`${t.boxSel('a')} img[alt="second"]`).count() === 1, t.read('Paste'));
  await page.unroute('**/api/asset?**');

  // ---------- closing something, and the key after that ----------
  await t.open('Keys');
  const at = async (id) => { const r = await t.box(id); return r && `${r.x},${r.y}`; };
  const selected = () => page.evaluate(() => [...document.querySelectorAll('.box.selected')].map((el) => el.dataset.id).join(' '));
  const edit = async (id) => { await page.locator(`${t.boxSel(id)} .md`).click(); await page.locator('.cm-editor').waitFor(); };
  const editing = () => page.locator('.cm-editor').count();
  const key = (k) => page.keyboard.press(k);

  await edit('a');
  await key('Escape');
  await key('ArrowRight');
  is('after Escape in a note the arrow keys move it', await at('a'), '111,96');
  await key('ArrowLeft');
  const words = await page.locator(`${t.boxSel('a')} .md`).boundingBox();
  await t.drag({ x: words.x + 2, y: words.y + 12 }, { x: words.x + 120, y: words.y + 12 });
  check('…and the mouse still selects words in it', /Alpha/.test(await page.evaluate(() => String(getSelection()))) && await at('a') === '96,96', await at('a'));
  await edit('a');
  await key('Escape');
  await key('Escape');
  await key('ArrowRight');
  check('a second Escape lets go of it', await selected() === '' && await at('a') === '96,96', `${await selected()} ${await at('a')}`);
  await edit('a');
  await key('Escape');
  await page.mouse.click(900, 700);
  check('a click on empty canvas starts the next note at once', await editing() === 1 && await selected() === '');
  await key('Escape');
  await edit('b');
  await key('Escape');
  await key('Backspace');
  check('Delete removes the note that Escape closed', !(await t.boxIds()).includes('b') && await editing() === 0);
  await key('ControlOrMeta+z');
  check('…and undo brings it back', (await t.boxIds()).includes('b'));

  await page.locator(`${t.boxSel('g')} .group-title`).click();
  await page.keyboard.type('Days');
  await key('Enter');
  await key('ArrowDown');
  check('after Enter in the title of a group the arrow keys move the group', await at('g') === '600,111' && await at('m') === '624,183', `${await at('g')} ${await at('m')}`);
  await key('ControlOrMeta+z');
  await page.locator(t.boxSel('a')).click({ modifiers: ['Shift'] });
  await page.locator(t.boxSel('b')).click({ modifiers: ['Shift'] });
  await key('ControlOrMeta+g');
  await page.locator('.group-name').waitFor();
  await key('Enter');
  const made = (await t.boxIds()).find((id) => !['a', 'b', 'g', 'm'].includes(id));
  check('a group that was just made is what the keys are for, not the notes in it', await selected() === made, await selected());
  await key('ControlOrMeta+z');

  // The browser would make a bookmark.
  await t.dragBox('a', 45, 30);
  await key('ControlOrMeta+d');
  const copyOfA = (await t.boxIds()).find((id) => !['a', 'b', 'g', 'm'].includes(id));
  check('Cmd+D duplicates the box that was just dragged', copyOfA && await selected() === copyOfA, (await t.boxIds()).join());
  await t.dragBox('b', 45, 30);
  const onClipboard = await page.evaluate(() => {
    const data = new DataTransfer();
    document.activeElement.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }));
    return data.getData('text/plain');
  });
  check('…and Cmd+C copies another one after its drag', /^<!-- box id=b [^\n]*\nBeta\n$/.test(onClipboard), JSON.stringify(onClipboard));
  await t.boxMenu('m', 'Duplicate');
  const copyOfM = (await t.boxIds()).at(-1);
  check('Duplicate in a menu selects the copy', !['a', 'b', 'g', 'm', copyOfA].includes(copyOfM) && await selected() === copyOfM, await selected());
  await key('Escape');

  await edit('b');
  await key('Escape');
  await page.evaluate(() => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
    key: '\u3138', code: 'KeyE', metaKey: true, shiftKey: true, bubbles: true, cancelable: true,
  })));
  is('Shift+Cmd+E works with a Korean keyboard too', await page.locator(t.boxSel('b')).getAttribute('data-border'), 'solid');

  await t.open('Keys2');
  await page.locator('.page-link', { hasText: 'Keys2' }).click();
  await key('ControlOrMeta+a');
  is('Cmd+A right after a click in the list of pages selects the boxes', await selected(), 'a b g');

  // ---------- the arrows in the top bar ----------
  await key('Escape');
  await t.dragBox('b', 45, 30);
  const moved = await at('b');
  await edit('a');
  await key('End');
  await page.keyboard.type(' one');
  await sleep(700); // a pause: what follows is another step
  await page.keyboard.type(' two');
  const [undo, redo] = [page.locator('#undo'), page.locator('#redo')];
  await undo.click();
  is('in an open note Undo takes back a little, as Cmd+Z does', await editing() && await t.editorText(), 'Alpha has words to read one');
  await redo.click();
  is('…and Redo brings it back', await editing() && await t.editorText(), 'Alpha has words to read one two');
  await undo.click();
  await undo.click();
  is('…until nothing is left to take back', await editing() && await t.editorText(), 'Alpha has words to read');
  check('…with a button that says so', /Undo move/i.test(await undo.getAttribute('aria-label')) && await redo.isEnabled(), await undo.getAttribute('aria-label'));
  await undo.click();
  check('then it goes on with the page', await editing() === 0 && moved !== '96,300' && await at('b') === '96,300', await at('b'));
  check('…and Redo no longer offers the typing', /Redo move/i.test(await redo.getAttribute('aria-label')), await redo.getAttribute('aria-label'));

  // ---------- a group and what lies beside it, on another page ----------
  await t.open('Beside');
  await key('ControlOrMeta+a');
  const board = await page.evaluateHandle(() => new DataTransfer());
  const clip = (type) => page.evaluate(([data, type]) => {
    document.activeElement.dispatchEvent(new ClipboardEvent(type, { clipboardData: data, bubbles: true, cancelable: true }));
  }, [board, type]);
  await clip('copy');
  await t.open('Blank');
  await page.locator('#scroller').focus();
  await clip('paste');
  await until(() => t.read('Blank').includes('Three'));
  /** A page without what a copy has of its own: names and places. */
  const alike = (id) => t.read(id).replace(/ id=\S+ x=\d+ y=\d+/g, '').replace(/ group=\S+/g, ' group');
  is('a copy of everything on another page is the same, also who is in which group', alike('Blank'), alike('Beside'));

  // ---------- undo, while another window works on the same page ----------
  await t.open('Shared');
  const there = t.on(await t.newPage());
  await there.open('Shared');
  const wroteThere = async (id, text) => {
    await there.page.locator(`${t.boxSel(id)} .md`).click();
    await there.page.locator('.cm-editor').waitFor();
    await there.page.keyboard.press('ControlOrMeta+End');
    await there.page.keyboard.type(text);
    await there.page.keyboard.press('Escape');
  };
  const here = async (id, text) => (await page.locator(`${t.boxSel(id)} .md`).textContent()).includes(text);
  await t.dragBox('a', 45, 30);
  await wroteThere('b', ' one');
  await until(() => here('b', 'one'));
  await key('ControlOrMeta+z');
  check('undo takes back a move here, and not what another window wrote since', await at('a') === '96,96' && await here('b', 'one'), await at('a'));
  await key('ControlOrMeta+Shift+z');
  check('…and redo makes it again', await at('a') === '141,126' && await here('b', 'one'), await at('a'));
  await page.locator(t.boxSel('a')).hover();
  const bar = await page.locator(`${t.boxSel('a')} .box-handle`).boundingBox();
  const from = { x: bar.x + bar.width / 2, y: bar.y + bar.height / 2 };
  await t.drag(from, { x: from.x + 60, y: from.y + 45 }, { hold: async () => { await wroteThere('b', ' two'); await until(() => here('b', 'two')); } });
  is('a drag ends where it should if another window writes meanwhile', await at('a'), '201,171');
  await key('ControlOrMeta+z');
  check('…and undo puts the box back to where the drag began', await at('a') === '141,126' && await here('b', 'two'), await at('a'));

  await page.locator(t.boxSel('a')).click({ modifiers: ['Shift'] });
  await page.locator(t.boxSel('b')).click({ modifiers: ['Shift'] });
  await key('ControlOrMeta+g');
  await page.locator('.group-name').waitFor();
  await key('Enter');
  await until(async () => await there.page.locator('.box-group').count() === 2);
  await there.dragBox('b', 15, 40);
  await until(async () => await at('b') === '111,340');
  await key('ControlOrMeta+z');
  check('a group made here can be undone after another window moved a note in it',
    await page.locator('.box-group').count() === 1 && await at('b') === '111,340' && await until(() => !/group=(?!g )/.test(t.read('Shared'))), t.read('Shared'));

  await page.locator('#add-text').click();
  await page.keyboard.type('Added here');
  await key('Escape');
  const added = (await t.boxIds()).at(-1);
  await until(() => t.read('Shared').includes('Added here'));
  await there.page.locator(t.boxSel(added)).waitFor();
  await wroteThere(added, ', words from there');
  await until(() => here(added, 'words from there'));
  await key('ControlOrMeta+z');
  check('a note added here stays if somebody else has written in it since', await page.locator(t.boxSel(added)).count() === 1 && await here(added, 'Added here, words from there'), t.read('Shared'));
  await t.boxMenu(added, 'Delete');
  await key('ControlOrMeta+z');
  await until(() => t.read('Shared').includes('words from there'));
  await wroteThere(added, ', and more');
  await until(() => here(added, 'and more'));
  await key('ControlOrMeta+Shift+z');
  check('…and is not deleted again by redo', await page.locator(t.boxSel(added)).count() === 1 && await here(added, 'and more'), t.read('Shared'));

  await t.open('Blank');
  await wroteThere('m', ' three');
  await until(() => t.read('Shared').includes('three'));
  await t.open('Shared');
  await key('ControlOrMeta+z');
  check('a page that was changed while it was not open here still has its steps', await at('a') === '96,96' && await here('m', 'three'), await at('a'));
  check('…and both windows show the same in the end', await until(async () => {
    const [mine, theirs] = await Promise.all([page, there.page].map((p) => p.evaluate(async () => (await import('/js/save.js')).pageText())));
    return mine === theirs && mine === t.read('Shared');
  }), t.read('Shared'));
  await there.page.context().close();
});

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

const FOLDED = `<!-- box id=g x=80 y=900 w=460 h=1100 type=group title="Old ideas" collapsed=1 -->

<!-- box id=m1 x=104 y=972 w=400 group=g -->
Nothing of interest

<!-- box id=m2 x=104 y=1900 w=400 group=g -->
A xylophone is hidden in here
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
    Room: '# A plain page\n\nWith a line of text that has been there since the beginning of it.\n',
    Room2: BOARD,
    Room3: `<!-- box id=l x=80 y=80 w=620 -->\n${Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1}`).join('\n\n')}\n`,
    Paste: '<!-- box id=a x=80 y=600 w=500 -->\nBefore after\n',
    Old: OLD,
    Windows: OLD.replace(/\n/g, '\r\n'),
    Titled: '<!-- box id=d x=80 y=80 w=400 h=200 type=html -->\n![[assets/demo.html|A demo]]\n',
    Pinch: '<!-- box id=e x=600 y=300 w=500 h=400 type=html -->\n![[assets/demo.html]]\n',
    Folded: FOLDED,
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
  await t.open('Titled');
  check('an embedded file with a title of its own is shown', await until(async () => await page.frameLocator('.box iframe').locator('h1').textContent({ timeout: 1000 }).catch(() => '') === 'Demo')
    && await page.locator('.box iframe').getAttribute('title') === 'A demo');
  await t.dragBox('d', 48, 0);
  check('…and keeps it', await until(() => t.read('Titled') === '<!-- box id=d x=128 y=80 w=400 h=200 type=html -->\n![[assets/demo.html|A demo]]\n'), t.read('Titled'));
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
  is('…and one with a level that does not exist arrives as text', await pasted({ html: `<h1>Trip</h1>${wordItem(0, 0, '·', 'Nought')}${wordItem(1, 0, '·', 'One')}`, text: 'Trip' }), '# Trip\n\n· Nought\n\n- One');
  is('…also as plain text', await pasted({ text: '·\tPassport\no\tand a copy\n1.\tPack\n2.\tGo' }), '- Passport\n  - and a copy\n1. Pack\n2. Go');
  is('code from VS Code is a code block in its language', await pasted(inVSCode('python')), `\`\`\`python\n${CODE}\n\`\`\``);
  is('…also if that is called like something every object has', await pasted(inVSCode('constructor')), `\`\`\`constructor\n${CODE}\n\`\`\``);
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

  // ---------- a pinch on the canvas that passes over an embedded file ----------
  // The canvas does not scroll past its corner, so what is on it moves under the pointer.
  await t.open('Pinch');
  await page.frameLocator('.box iframe').locator('h1').waitFor();
  const file = await page.locator(t.boxSel('e')).boundingBox();
  const beside = { x: file.x - 40, y: file.y + 20 };
  await page.mouse.move(beside.x, beside.y);
  const cdp = await page.context().newCDPSession(page);
  const pinch = async (times, by) => {
    for (let i = 0; i < times; i++) {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...beside, deltaX: 0, deltaY: by, modifiers: 2 });
      await sleep(16);
    }
  };
  const zooms = () => page.evaluate(async () => { const { state } = await import('/js/core.js'); return { canvas: state.zoom, file: state.boxes.get('e').box.zoom || 1 }; });
  await pinch(12, 3);
  const canvasOnly = await zooms();
  check('a pinch that began on the canvas zooms the canvas to its end', Math.abs(canvasOnly.canvas - Math.exp(-0.36)) < 0.03 && canvasOnly.file === 1, JSON.stringify(canvasOnly));
  check('(the file is under the pointer by now)', await page.evaluate(({ x, y }) => document.elementsFromPoint(x, y).some((el) => el.closest('.box-html')), beside));
  await sleep(400);
  await pinch(10, -3);
  check('…and the next one there is for the file', await until(async () => (await zooms()).file > 1.2) && (await zooms()).canvas === canvasOnly.canvas, JSON.stringify(await zooms()));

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

  // ---------- a search that ends in a folded group ----------
  await key('ControlOrMeta+k');
  await page.keyboard.type('xylophone');
  await page.locator('.search-hit').waitFor();
  await key('ArrowDown');
  await key('Enter');
  await page.locator(t.boxSel('g')).waitFor();
  const isOnScreen = (id) => page.locator(t.boxSel(id)).evaluate((el) => { const r = el.getBoundingClientRect(); return r.height > 0 && r.top >= 60 && r.bottom <= innerHeight; });
  check('a search ends at the group that hides the note, and opens nothing', await until(() => isOnScreen('g')) && !(await isOnScreen('m2')) && t.read('Folded') === FOLDED);
  await key('Enter');
  check('…Enter opens it, and there is the note, with the word marked', await until(() => isOnScreen('m2')) && await page.evaluate(() => [...CSS.highlights.get('found') || []].join()) === 'xylophone'
    && await page.evaluate(() => document.activeElement.closest('.box')?.dataset.id) === 'm2');
  await key('ControlOrMeta+z');
  check('…and undo folds it again', await until(() => t.read('Folded') === FOLDED) && !(await isOnScreen('m2')), t.read('Folded'));
  await page.locator('#page-filter').fill('');

  // ---------- something new, and nobody said where ----------
  /** The boxes that cover each other. (The notes in a group lie on it, of course.) */
  const covered = () => page.evaluate(async () => {
    const { state } = await import('/js/core.js');
    const all = [...state.boxes.values()].filter(({ box, el }) => !box.group && !el.hidden).map(({ box, el }) => ({ id: box.id, r: el.getBoundingClientRect() }));
    return all.flatMap((a, i) => all.slice(i + 1)
      .filter((b) => a.r.left < b.r.right && b.r.left < a.r.right && a.r.top < b.r.bottom && b.r.top < a.r.bottom)
      .map((b) => `${a.id} and ${b.id}`)).join();
  });
  const isSeen = (sel) => page.locator(sel).evaluateAll((els) => {
    const view = document.getElementById('scroller').getBoundingClientRect();
    return els.length > 0 && els.every((el) => {
      const r = el.getBoundingClientRect();
      return r.left >= view.left && r.right <= view.right && r.top >= view.top && r.bottom <= view.bottom;
    });
  });
  for (const id of ['Room', 'Room2', 'Room3']) {
    await t.open(id);
    const seen = [];
    for (const word of ['One more', 'And another', 'A third']) {
      await page.locator('#add-text').click();
      await page.keyboard.type(word);
      seen.push(await isSeen('.box.editing'));
    }
    await key('Escape');
    check(`${id}: “Add text box” covers nothing, and is in view`, !(await covered()) && seen.every(Boolean), `${await covered()} / ${seen}`);
  }
  await page.evaluate(() => document.getElementById('scroller').scrollTo(0, 900));
  await page.locator('#add-text').click();
  await page.keyboard.type('Half way down');
  check('…also half way down a long note', await isSeen('.box.editing') && !(await covered()), await covered());
  await key('Escape');

  await t.open('Room2');
  const had = (await t.boxIds()).length;
  const picture = (w, h) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="teal"/></svg>`);
  await page.locator('#file-input').setInputFiles([
    { name: 'wide.svg', mimeType: 'image/svg+xml', buffer: picture(800, 600) },
    { name: 'tall.svg', mimeType: 'image/svg+xml', buffer: picture(300, 900) },
    { name: 'page.html', mimeType: 'text/html', buffer: Buffer.from('<h1>Hello</h1>') },
  ]);
  await until(async () => (await t.boxIds()).length === had + 3 && await page.evaluate(() => [...document.images].every((img) => img.complete)));
  await sleep(200);
  check('added files cover nothing, pictures at their full height neither', !(await covered()), await covered());

  // Copied here, pasted on a page that was just opened: the pointer is over the sidebar.
  await t.open('Keys2');
  await page.locator(t.boxSel('a')).click({ modifiers: ['Shift'] });
  await page.locator(t.boxSel('b')).click({ modifiers: ['Shift'] });
  await key('ControlOrMeta+c');
  await page.locator('#page-list').getByText('Room', { exact: true }).click();
  await page.locator('.box', { hasText: 'A plain page' }).waitFor();
  const before = (await t.boxIds()).length;
  await key('ControlOrMeta+v');
  await until(async () => (await t.boxIds()).length === before + 2);
  check('boxes pasted right after opening a page cover nothing', !(await covered()), await covered());
  check('…and are selected and in view', await page.locator('.box.selected').count() === 2 && await isSeen('.box.selected'));
  await key('ControlOrMeta+z');

  await t.open('Keys2');
  await page.locator(`${t.boxSel('g')} .box-handle`).click({ modifiers: ['Shift'] });
  await key('ControlOrMeta+d');
  await until(async () => await page.locator('.box-group').count() === 2);
  check('Cmd+D puts the copy of a group beside it, as its menu does', !(await covered()), await covered());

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

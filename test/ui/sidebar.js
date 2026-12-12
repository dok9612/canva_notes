// The sidebar: folders and pages as a tree, what can be done to them by menu, by dragging and
// by keyboard, addresses and [[links]], search, the trash, its width, and two windows at once.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { run, devices } = require('../harness');

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
const box = (text, id = 'a', x = 60, y = 70, w = 320) => `<!-- box id=${id} x=${x} y=${y} w=${w} -->\n${text}\n`;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Two pages are called Trees, and folders nest.
const PAGES = {
  Welcome: box('# Welcome'),
  Inbox: box('# Inbox'),
  'DSA/Arrays': box('# Arrays'),
  'DSA/Graphs/BFS': box('# BFS'),
  'DSA/Graphs/DFS': box('# DFS'),
  'DSA/Trees': box('# Trees, with nodes'),
  'Garden/Trees': box('# Trees, with apples'),
};
const ORDER = { '': ['Welcome', 'DSA/', 'Garden/', 'Inbox'], DSA: ['Arrays', 'Graphs/', 'Trees'] };
const LISTED = ['Welcome', 'DSA/', 'DSA/Arrays', 'DSA/Graphs/', 'DSA/Graphs/BFS', 'DSA/Graphs/DFS', 'DSA/Trees', 'Garden/', 'Garden/Trees', 'Inbox'];

// Asking for a name that is taken, or a page that is gone, is part of the test.
const allow = /status of (409|404)/;

run('sidebar', { pages: PAGES, allow }, async (t) => {
  const { page, check, sleep, vault, write, startServer, stopServer, newPage, shot } = t;

  // ---------- helpers ----------
  // On a busy machine the disk can take seconds.
  const until = (fn, ms = 20000) => t.until(fn, ms);
  // The server moves a file first and writes the order after that, so one `until` has to wait for both.
  const on = (file) => path.join(vault, file);
  const there = (id) => fs.existsSync(on(`${id}.md`));
  const order = () => JSON.parse(fs.readFileSync(on('.canvas-notes/order.json'), 'utf8')).order;

  const pageRow = (id) => `.page-item[data-id="${id}"]`;
  const folderRow = (id) => `.folder-item[data-folder="${id}"] > .folder-row`;
  const link = (id, p = page) => p.locator(`${pageRow(id)} > .page-link`);
  const folder = (id, p = page) => p.locator(`${folderRow(id)} > .folder-toggle`);

  /** The rows that can be seen, from top to bottom; a folder ends in "/". */
  const listed = (p = page) => p.evaluate(() => [...document.querySelectorAll('.page-item, .folder-row')]
    .filter((el) => el.getClientRects().length).map((el) => el.dataset.id ?? `${el.parentElement.dataset.folder}/`));
  const lists = (ids, p = page) => until(async () => same(await listed(p), ids));
  const title = (p = page) => p.locator('#page-title').inputValue();
  const address = (p = page) => decodeURIComponent(new URL(p.url()).hash);
  const crumbs = () => page.locator('#crumbs .crumb').allInnerTexts();
  const isOpen = (id, p = page) => until(async () => address(p) === `#/page/${id}` && await title(p) === id.split('/').pop()
    && await p.title() === `${id.split('/').pop()} · Canvas Notes`);
  const toastText = (p = page) => p.locator('#toast:not([hidden])').innerText().catch(() => '');
  const focusedRow = (p = page) => p.evaluate(() => {
    const row = document.activeElement.closest('.page-item, .folder-row');
    return row && (row.dataset.id ?? `${row.parentElement.dataset.folder}/`);
  });
  async function menu(row, label) {
    await page.locator(row).click({ button: 'right' });
    if (label) await t.choose(label);
  }
  const middle = async (row) => { const r = await page.locator(row).boundingBox(); return { x: r.x + 90, y: r.y + r.height / 2, top: r.y, height: r.height }; };

  /** Start over with these pages, in a browser that remembers nothing. */
  async function fresh(pages = PAGES, { orders = ORDER, open = 'Welcome' } = {}) {
    await page.goto('about:blank');
    await stopServer();
    for (const name of fs.readdirSync(vault)) fs.rmSync(on(name), { recursive: true, force: true });
    for (const [id, text] of Object.entries(pages)) write(id, text);
    fs.mkdirSync(on('.canvas-notes'), { recursive: true });
    fs.writeFileSync(on('.canvas-notes/order.json'), JSON.stringify({ version: 2, order: orders }));
    await startServer();
    await page.goto(`${t.url}healthz`);
    await page.evaluate(() => localStorage.clear());
    await t.open(open);
  }

  // ---------- the tree ----------
  await fresh();
  check('folders and pages show as a tree, in their order', same(await listed(), LISTED), String(await listed()));
  check('folders say whether they are open', await page.getByRole('button', { name: 'Graphs', exact: true, expanded: true }).count() === 1
    && await page.getByRole('list', { name: 'Graphs' }).getByRole('link').count() === 2);
  await link('DSA/Graphs/BFS').click();
  check('a page in a folder opens under its path', await isOpen('DSA/Graphs/BFS') && page.url().endsWith('#/page/DSA%2FGraphs%2FBFS'), page.url());
  check('its row is marked', await page.locator('.page-link[aria-current="page"]').count() === 1 && await link('DSA/Graphs/BFS').getAttribute('aria-current') === 'page');
  check('its folders stand before its name', same(await crumbs(), ['DSA', 'Graphs']), String(await crumbs()));
  await folder('DSA').click();
  await page.locator('.crumb', { hasText: 'Graphs' }).click();
  check('a folder there shows itself in the list', await focusedRow() === 'DSA/Graphs/' && same(await listed(), LISTED), String(await listed()));

  // ---------- open and closed folders ----------
  await folder('DSA').click();
  check('a click closes a folder', same(await listed(), ['Welcome', 'DSA/', 'Garden/', 'Garden/Trees', 'Inbox'])
    && await folder('DSA').getAttribute('aria-expanded') === 'false');
  await page.reload();
  check('it is still closed after a reload, with the open page in it', await lists(['Welcome', 'DSA/', 'Garden/', 'Garden/Trees', 'Inbox'])
    && await isOpen('DSA/Graphs/BFS') && await page.locator('.folder-row.has-current:visible').count() === 1);

  // ---------- walking through it with the keyboard ----------
  const press = async (...keys) => { for (const key of keys) await page.keyboard.press(key); return focusedRow(); };
  await page.locator('#page-filter').focus();
  check('arrow down goes from the search box into the list', await press('ArrowDown') === 'Welcome');
  check('the arrow keys walk through the rows', await press('ArrowDown', 'ArrowDown') === 'Garden/' && await press('ArrowUp') === 'DSA/');
  check('right opens a folder, then goes into it', await press('ArrowRight') === 'DSA/' && same(await listed(), LISTED)
    && await press('ArrowRight') === 'DSA/Arrays');
  check('left goes to the folder, then closes it', await press('ArrowLeft') === 'DSA/' && await press('ArrowLeft') === 'DSA/'
    && await folder('DSA').getAttribute('aria-expanded') === 'false');
  check('End and Home go to the last and the first row', await press('End') === 'Inbox' && await press('Home') === 'Welcome');
  check('typing a name goes to it', await press('g') === 'Garden/');
  await sleep(750);
  check('the same letter again goes on to the next', await press('ArrowLeft', 'ArrowUp', 'ArrowRight', 't') === 'DSA/Trees' && await press('t') === 'DSA/Trees');
  await press('Enter');
  check('Enter opens the page and the keyboard stays in the list', await isOpen('DSA/Trees') && await focusedRow() === 'DSA/Trees');
  check('only one row is a stop for the Tab key', await page.locator('#page-list .page-link[tabindex="0"], #page-list .folder-toggle[tabindex="0"]').count() === 1);
  check('arrow up from the first row goes to the search box', await press('Home', 'ArrowUp') === null
    && await page.evaluate(() => document.activeElement.id) === 'page-filter');

  // ---------- creating ----------
  await fresh(PAGES, { open: 'DSA/Arrays' });
  await page.click('#new-page');
  check('a new page goes beside the open one, with its name ready to be typed', await isOpen('DSA/Untitled')
    && await page.evaluate(() => document.activeElement.id === 'page-title' && getSelection().toString()) === 'Untitled');
  await page.keyboard.type('Two pointers');
  await page.keyboard.press('Enter');
  check('it keeps its folder when it is named', await isOpen('DSA/Two pointers') && there('DSA/Two pointers') && !there('DSA/Untitled')
    && same(order().DSA, ['Arrays', 'Two pointers', 'Graphs/', 'Trees']), JSON.stringify(order()));
  await page.click('#new-folder');
  const renaming = page.locator('.row-rename');
  await renaming.waitFor();
  check('a new folder starts with its name being typed', await renaming.inputValue() === 'New folder'
    && await renaming.evaluate((el) => document.activeElement === el && el.selectionEnd - el.selectionStart === el.value.length));
  await page.keyboard.type('Week 1');
  await page.keyboard.press('Enter');
  check('and gets that name, in the folder of the open page', await until(() => fs.existsSync(on('DSA/Week 1'))) && !fs.existsSync(on('DSA/New folder')));
  check('its row has the keyboard then', await until(async () => await focusedRow() === 'DSA/Week 1/'));
  check('an empty folder says so', await page.locator('.folder-item[data-folder="DSA/Week 1"] .folder-empty').innerText() === 'No pages here yet');
  await menu(folderRow('DSA/Week 1'), 'New page here');
  check('“New page here” creates in that folder', await isOpen('DSA/Week 1/Untitled') && there('DSA/Week 1/Untitled'));
  await menu(folderRow('DSA/Week 1'), 'New folder here');
  await renaming.waitFor();
  await page.keyboard.press('Escape');
  check('“New folder here” too; Escape keeps the name it has', await until(() => fs.existsSync(on('DSA/Week 1/New folder')))
    && await renaming.count() === 0 && await focusedRow() === 'DSA/Week 1/New folder/');
  await menu(folderRow('DSA/Week 1/New folder'));
  check('folders go three deep', await page.locator('.menu-pop:popover-open button', { hasText: 'New folder here' }).isDisabled());
  await page.keyboard.press('Escape');

  // ---------- renaming ----------
  await fresh(PAGES, { open: 'DSA/Graphs/BFS' });
  await page.keyboard.press(`${MOD}+=`); // a zoom of its own, to see whether it follows
  const zoom = await page.locator('#zoom-level').innerText();
  await link('DSA/Graphs/BFS').focus();
  await page.keyboard.press('F2');
  await page.keyboard.type('Breadth-first search');
  await page.keyboard.press('Enter');
  check('F2 renames the open page, which stays open', await isOpen('DSA/Graphs/Breadth-first search') && there('DSA/Graphs/Breadth-first search') && !there('DSA/Graphs/BFS'));
  check('its row keeps the keyboard', await focusedRow() === 'DSA/Graphs/Breadth-first search');
  await folder('DSA').dblclick();
  await renaming.fill('Algorithms');
  await page.keyboard.press('Enter');
  check('a double-click renames a folder, and the open page goes along', await isOpen('Algorithms/Graphs/Breadth-first search')
    && same(await crumbs(), ['Algorithms', 'Graphs']) && there('Algorithms/Arrays') && !fs.existsSync(on('DSA')), address());
  check('its place and the order in it stay', same(order()[''], ['Welcome', 'Algorithms/', 'Garden/', 'Inbox']) && same(order().Algorithms, ORDER.DSA), JSON.stringify(order()));
  await link('Welcome').click();
  await isOpen('Welcome');
  await link('Algorithms/Graphs/Breadth-first search').click();
  await isOpen('Algorithms/Graphs/Breadth-first search');
  check('the zoom of a page follows its name', zoom !== '100%' && await page.locator('#zoom-level').innerText() === zoom, `${zoom} ${await page.locator('#zoom-level').innerText()}`);

  await link('Inbox').dblclick();
  await renaming.fill('Something else');
  await page.keyboard.press('Escape');
  check('Escape leaves a name as it was', await renaming.count() === 0 && there('Inbox') && await link('Inbox').innerText() === 'Inbox');
  await link('Inbox').dblclick();
  await renaming.fill('To sort');
  await page.locator('#scroller').click({ position: { x: 700, y: 600 } });
  check('a click elsewhere keeps the new name', await until(() => there('To sort') && !there('Inbox')));
  await page.keyboard.press('Escape');
  await menu(pageRow('To sort'), 'Rename');
  await renaming.fill('welcome');
  await page.keyboard.press('Enter');
  check('a name that is taken is refused, and the old one comes back', await until(async () => /already exists/.test(await toastText()))
    && await until(async () => await link('To sort').innerText() === 'To sort') && there('To sort'));
  await menu(pageRow('To sort'), 'Rename');
  await renaming.evaluate((el) => {
    el.value = 'x';
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }));
  });
  check('the Enter that ends a Korean syllable does not end the name', await renaming.count() === 1);
  await page.keyboard.press('Escape');
  await link('Algorithms/Graphs/DFS').click();
  await isOpen('Algorithms/Graphs/DFS');
  await page.locator('#page-title').fill('depth/first');
  await page.keyboard.press('Enter');
  check('the title renames within the folder; a slash does not make a new one', await isOpen('Algorithms/Graphs/depth first') && there('Algorithms/Graphs/depth first'), address());
  await page.locator('#page-title').fill('Depth first');
  await page.keyboard.press('Enter');
  check('only the case can change', await isOpen('Algorithms/Graphs/Depth first') && fs.readdirSync(on('Algorithms/Graphs')).includes('Depth first.md'), address());

  // ---------- moving by menu and keyboard ----------
  await fresh(PAGES, { open: 'DSA/Trees' });
  await menu(pageRow('DSA/Trees'), 'Move to…');
  const choices = page.locator('#folder-picker .folder-choice');
  check('“Move to…” offers every folder', same(await choices.allInnerTexts().then((all) => all.map((text) => text.split('\n')[0])), ['Top level', 'DSA', 'Graphs', 'Garden'])
    && await choices.nth(1).isDisabled() && await choices.nth(1).innerText().then((text) => /here now/.test(text)), String(await choices.allInnerTexts()));
  await shot('move-to');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  check('the page moves there and stays open', await isOpen('DSA/Graphs/Trees') && there('DSA/Graphs/Trees') && !there('DSA/Trees'), address());
  await page.locator('#toast .btn', { hasText: 'Undo' }).click();
  check('Undo brings it back to its place', await isOpen('DSA/Trees') && await until(async () => same(await listed(), LISTED)), String(await listed()));
  await menu(pageRow('DSA/Trees'), 'Move to…');
  await choices.filter({ hasText: 'Garden' }).click();
  check('a name that is taken there is refused', await until(async () => /already exists/.test(await toastText())) && there('DSA/Trees'));
  await menu(folderRow('DSA'), 'Move to…');
  check('a folder cannot go into itself', await choices.filter({ hasText: 'Graphs' }).isDisabled() && await choices.filter({ hasText: 'Garden' }).isEnabled());
  await choices.filter({ hasText: 'Garden' }).click();
  check('but into another one, with the open page', await isOpen('Garden/DSA/Trees') && there('Garden/DSA/Graphs/BFS') && !fs.existsSync(on('DSA')));

  await fresh();
  await menu(pageRow('DSA/Trees'), 'Move up');
  check('“Move up” changes the order on disk', await until(() => same(order().DSA, ['Arrays', 'Trees', 'Graphs/'])), JSON.stringify(order()));
  await menu(folderRow('Garden'), 'Move down');
  check('folders move among the pages', await until(() => same(order()[''], ['Welcome', 'DSA/', 'Inbox', 'Garden/'])), JSON.stringify(order()));
  await menu(pageRow('Welcome'));
  check('the first one cannot go up', await page.locator('.menu-pop:popover-open button', { hasText: 'Move up' }).isDisabled());
  await page.keyboard.press('Escape');
  await folder('DSA/Graphs').focus();
  await page.keyboard.press('Alt+ArrowUp');
  check('Alt and an arrow key move the row that has the keyboard', await until(() => same(order().DSA, ['Arrays', 'Graphs/', 'Trees'])) && await focusedRow() === 'DSA/Graphs/');
  await page.keyboard.press('Alt+ArrowUp');
  check('as often as you like', await until(() => same(order().DSA, ['Graphs/', 'Arrays', 'Trees'])) && await focusedRow() === 'DSA/Graphs/');

  // ---------- dragging ----------
  await fresh();
  const { drag } = t;
  const line = page.locator('.drop-line');
  let from = await middle(pageRow('DSA/Trees'));
  let to = await middle(pageRow('DSA/Arrays'));
  let seen;
  await drag(from, { x: to.x, y: to.top + 4 }, {
    hold: async () => {
      const r = await line.boundingBox();
      seen = { line: Math.abs(r.y + r.height / 2 - to.top) < 3, dragged: await page.locator('.page-item.dragged').count() };
      await shot('drag');
    },
  });
  check('while a page is dragged a line shows where it will go', seen.line && seen.dragged === 1, JSON.stringify(seen));
  check('it goes there', await until(() => same(order().DSA, ['Trees', 'Arrays', 'Graphs/'])) && await lists(['Welcome', 'DSA/', 'DSA/Trees', 'DSA/Arrays', 'DSA/Graphs/', 'DSA/Graphs/BFS', 'DSA/Graphs/DFS', 'Garden/', 'Garden/Trees', 'Inbox']));
  check('letting go is not a click', address() === '#/page/Welcome' && await page.locator('.dragged, .drop-into, .drag-ghost, .drop-line:not([hidden])').count() === 0);

  from = await middle(pageRow('Inbox'));
  to = await middle(folderRow('DSA/Graphs'));
  await drag(from, to, { hold: async () => { seen = await page.locator(`${folderRow('DSA/Graphs')}.drop-into`).count(); } });
  check('over a folder it lights up, and the page goes into it', seen === 1 && await until(() => there('DSA/Graphs/Inbox') && !there('Inbox')));

  fs.mkdirSync(on('Empty'));
  await folder('Empty').waitFor();
  from = await middle(pageRow('DSA/Graphs/Inbox'));
  to = await middle(folderRow('Empty'));
  await drag(from, { x: to.x, y: to.top + to.height - 3 }, { hold: async () => { seen = await page.locator(`${folderRow('Empty')}.drop-into`).count(); } });
  check('also into an empty one, wherever it is held over its row', seen === 1 && await until(() => there('Empty/Inbox')));
  await drag(await middle(pageRow('Empty/Inbox')), await middle(folderRow('DSA/Graphs')));
  await until(() => there('DSA/Graphs/Inbox'));
  fs.rmdirSync(on('Empty'));
  check('a folder that is gone from the disk goes from the list', await until(async () => await folder('Empty').count() === 0));

  await folder('Garden').click();
  from = await middle(pageRow('DSA/Graphs/Inbox'));
  to = await middle(folderRow('Garden'));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await link('Garden/Trees').waitFor();
  const inside = await middle(pageRow('Garden/Trees'));
  await page.mouse.move(inside.x, inside.top + 4, { steps: 4 });
  await page.mouse.up();
  check('a closed folder opens when you wait over it, for a place in it', await until(() => there('Garden/Inbox') && same(order().Garden, ['Inbox', 'Trees'])), JSON.stringify(order()));
  check('it stays open with what was put in it', await folder('Garden').getAttribute('aria-expanded') === 'true');

  from = await middle(pageRow('Garden/Trees'));
  await drag(from, { x: 30, y: from.y + 60 });
  check('below everything means the end of the top level', await until(() => there('Trees') && order()[''].at(-1) === 'Trees'), JSON.stringify(order()));

  from = await middle(folderRow('DSA/Graphs'));
  to = await middle(pageRow('Welcome'));
  await drag(from, { x: to.x, y: to.top + 4 });
  check('a folder can be dragged with all it holds', await until(() => there('Graphs/BFS') && order()[''][0] === 'Graphs/'), JSON.stringify(order()));
  from = await middle(folderRow('Graphs'));
  to = await middle(pageRow('Graphs/BFS'));
  await drag(from, to, { hold: async () => { seen = [await page.locator('.drop-into').count(), await line.isVisible()]; } });
  await sleep(150);
  check('but not into itself', same(seen, [0, false]) && there('Graphs/BFS'), JSON.stringify(seen));

  // The last page of a folder: how far left the pointer is says whether it stays in there.
  const before = order();
  from = await middle(pageRow('Graphs/DFS'));
  const left = (await page.locator(pageRow('Welcome')).boundingBox()).x + 12;
  await drag(from, { x: left, y: from.y + 10 });
  check('the last page of a folder leaves it by going left', await until(() => there('DFS') && same(order()[''].slice(0, 3), ['Graphs/', 'DFS', 'Welcome'])), JSON.stringify([before, order()]));

  await folder('DSA').click();
  const kept = [await listed(), JSON.stringify(order())];
  from = await middle(pageRow('DFS'));
  to = await middle(folderRow('DSA'));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await link('DSA/Arrays').waitFor(); // it has opened
  await page.keyboard.press('Escape');
  const after = await listed();
  await page.mouse.up();
  await sleep(150);
  check('Escape puts everything back', same(after, kept[0]) && same([await listed(), JSON.stringify(order())], kept) && address() === '#/page/Welcome'
    && await page.locator('.dragged, .drop-into, .drag-ghost').count() === 0, String(after));

  // A long list scrolls when something is held near its end.
  const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`Page ${String(i + 1).padStart(2, '0')}`, box(`# ${i + 1}`)]));
  await fresh(many, { orders: {}, open: 'Page 01' });
  const nav = page.locator('.sidebar nav');
  from = await middle(pageRow('Page 01'));
  const view = await nav.boundingBox();
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, view.y + view.height - 4, { steps: 8 });
  const reached = await until(() => nav.evaluate((el) => el.scrollTop + el.clientHeight > el.scrollHeight - 2));
  await page.mouse.up();
  check('a long list scrolls while you drag near its edge', reached && await until(() => order()[''].indexOf('Page 01') > 50), JSON.stringify(order()).slice(-80));
  await nav.evaluate((el) => { el.scrollTop = 0; });
  from = await middle(pageRow('Page 04'));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, from.y + 100, { steps: 4 });
  await page.mouse.wheel(0, 640);
  await until(() => nav.evaluate((el) => el.scrollTop > 600));
  await until(async () => { const r = await line.boundingBox(); return Math.abs(r.y - from.y - 100) < 34; });
  await page.mouse.up();
  check('or with the wheel', await until(() => order()[''].indexOf('Page 04') > 20), String(order()[''].indexOf('Page 04')));

  // ---------- addresses ----------
  const tall = box('# Top') + box('Further down', 'far', 1900, 2600);
  await fresh({ ...PAGES, 'DSA/Tall': tall });
  const flashing = (id, p = page) => p.locator(`.box[data-id="${id}"]`)
    .evaluate((el) => [el, ...el.querySelectorAll(':scope > .box-bar')].every((part) => part.getAnimations().length > 0));
  const inView = (id) => page.locator(`.box[data-id="${id}"]`).evaluate((el) => {
    const r = el.getBoundingClientRect();
    const v = document.getElementById('scroller').getBoundingClientRect();
    return r.left >= v.left && r.right <= v.right && r.top >= v.top && r.bottom <= v.bottom;
  });
  await page.goto(`${t.url}#/page/DSA%2FTall&box=far`);
  check('an address can point at a box, which is shown and flashes', await until(() => inView('far')) && await flashing('far') && await title() === 'Tall');
  await page.goto(`${t.url}#/page/DSA%2FTall&box=a`);
  check('also on the page that is open already', await until(() => inView('a')) && await title() === 'Tall');
  await link('DSA/Arrays').click();
  await isOpen('DSA/Arrays');
  await link('Inbox').click();
  await isOpen('Inbox');
  await page.goBack();
  check('Back goes to the page before', await isOpen('DSA/Arrays'));
  await page.goForward();
  check('Forward again to the next', await isOpen('Inbox'));
  await menu(folderRow('DSA'), 'Rename');
  await renaming.fill('Code');
  await page.keyboard.press('Enter');
  await link('Code/Arrays').waitFor();
  await page.goBack();
  check('Back finds a page whose folder has a new name', await isOpen('Code/Arrays') && !fs.existsSync(on('DSA')), address());
  await link('Welcome').click();
  await isOpen('Welcome');
  await menu(pageRow('Code/Arrays'), 'Delete');
  await page.click('#confirm-ok');
  await until(async () => /in the trash/.test(await toastText()));
  await page.goBack();
  check('Back does not make a deleted page again', await until(async () => /not in your notes any more/.test(await toastText())) && await isOpen('Welcome') && !there('Code/Arrays'), await toastText());
  await page.goto(`${t.url}#/page/Garden%2FRoses`);
  check('an address of a page that never was still creates it', await isOpen('Garden/Roses') && there('Garden/Roses'));

  // ---------- [[links]] ----------
  const links = ['Trees', 'graphs', 'Arrays', 'DSA/Trees', 'A new idea', 'Plans/2027/Travel', 'What is “this”?', 'BFS|the first one']
    .map((name) => `- [[${name}]]`).join('\n');
  await fresh({ ...PAGES, 'Garden/Index': box(links), 'DSA/Graphs/Index': box(links), 'Work/Graphs': box('# Graphs') });
  const follow = async (start, text) => {
    await t.open(start);
    await page.locator('a.wikilink', { hasText: text }).click();
    await until(async () => address() !== `#/page/${start}` && await isOpen(address().slice('#/page/'.length)));
    return address();
  };
  check('a link goes to the nearest page of that name', await follow('Garden/Index', /^Trees$/) === '#/page/Garden/Trees'
    && await follow('DSA/Graphs/Index', /^Trees$/) === '#/page/DSA/Trees', address());
  check('whatever the case, in any folder', await follow('Garden/Index', /^graphs$/) === '#/page/Work/Graphs' && await isOpen('Work/Graphs'), address());
  check('a link with a folder is a path', await follow('Garden/Index', 'DSA/Trees') === '#/page/DSA/Trees', address());
  check('a link can show other words', await follow('Garden/Index', 'the first one') === '#/page/DSA/Graphs/BFS', address());
  check('a link to nothing creates the page beside this one', await follow('Garden/Index', 'A new idea') === '#/page/Garden/A new idea' && there('Garden/A new idea'), address());
  check('or where its path says, with the folders it needs', await follow('Garden/Index', 'Plans/2027') === '#/page/Plans/2027/Travel' && there('Plans/2027/Travel'), address());
  check('what a file name cannot hold is left out', await follow('Garden/Index', 'What is') === '#/page/Garden/What is “this”' && there('Garden/What is “this”'), address());
  check('and the link finds that page again', await follow('DSA/Graphs/Index', 'What is') === '#/page/Garden/What is “this”' && fs.readdirSync(on('DSA/Graphs')).length === 3, address());
  // In a new tab, where nothing says which page the link was on. (Cmd+click selects the box, see js/select.js.)
  const treesLink = page.locator('a.wikilink', { hasText: /^Trees$/ });
  const inNewTab = async (openIt) => {
    await t.open('Welcome');
    await t.open('Garden/Index');
    const [tab] = await Promise.all([page.context().waitForEvent('page'), openIt()]);
    await until(async () => await isOpen(address(tab).slice('#/page/'.length), tab));
    const opened = address(tab);
    await tab.close();
    return opened;
  };
  const withKeys = await inNewTab(async () => { await treesLink.focus(); await page.keyboard.press(`${MOD}+Enter`); });
  check('a link opened in a new tab with the keyboard means the same page', withKeys === '#/page/Garden/Trees', withKeys);
  const withMouse = await inNewTab(() => treesLink.click({ button: 'middle' }));
  check('with the mouse too', withMouse === '#/page/Garden/Trees', withMouse);
  await menu(pageRow('Garden/Index'), 'Move to…');
  await page.locator('#folder-picker button', { hasText: 'DSA' }).first().click();
  await isOpen('DSA/Index');
  await treesLink.click();
  check('and it looks around the folder its page is in by now', await isOpen('DSA/Trees'), address());

  // ---------- search ----------
  const notes = {
    ...PAGES,
    'DSA/Graphs/BFS': box('# BFS\n\nVisits level by level.') + box('A *breadth*-first walk uses a queue, and the queue is first in, first out.', 'q', 900, 1500),
    'Garden/Trees': box('# Trees, with apples\n\nWater the queue of pots. <img src=x onerror="window.hacked = true"> &lt;b&gt;queue&lt;/b&gt;'),
    '한국어/단어장': box('# 단어장\n\n나무는 tree'),
  };
  await fresh(notes);
  const search = page.locator('#page-filter');
  const hits = page.locator('.search-hit');
  await folder('DSA').click();
  await search.fill('tree');
  check('names are found at once, in closed folders too', same(await listed(), ['DSA/', 'DSA/Trees', 'Garden/', 'Garden/Trees']), String(await listed()));
  await search.fill('graph');
  check('a folder that matches keeps what is in it', same(await listed(), ['DSA/', 'DSA/Graphs/', 'DSA/Graphs/BFS', 'DSA/Graphs/DFS']), String(await listed()));
  await search.fill('dsa tree');
  check('words may be in the names of the folders', same(await listed(), ['DSA/', 'DSA/Trees']), String(await listed()));
  await search.fill('다');
  check('Korean is found while a syllable is still being typed', same(await listed(), ['한국어/', '한국어/단어장']), String(await listed()));
  await search.fill('queue');
  check('text is found below, with its page and folder', await until(async () => await hits.count() === 2) && same(await page.locator('.hit-where').allInnerTexts(), ['BFS DSA / Graphs', 'Trees Garden']), String(await page.locator('.hit-where').allInnerTexts()));
  check('the match is marked', same(await hits.first().locator('mark').allInnerTexts(), ['queue', 'queue']), await hits.first().innerHTML());
  check('nothing from a note is taken for HTML', await page.locator('#search-results :is(img, b)').count() === 0 && !(await page.evaluate(() => window.hacked)));
  await shot('search');
  await page.keyboard.press('ArrowDown');
  check('the arrow keys go into what was found', await page.evaluate(() => document.activeElement.className) === 'search-hit');
  await page.keyboard.press('Enter');
  check('Enter opens the page at that box', await isOpen('DSA/Graphs/BFS') && await until(() => inView('q')) && await flashing('q') && await search.inputValue() === 'queue');
  check('with the words marked on the page', await page.evaluate(() => CSS.highlights.get('found')?.size) === 2);
  await page.keyboard.press(`${MOD}+k`);
  check('the shortcut goes back to the search box', await page.evaluate(() => document.activeElement.id === 'page-filter' && getSelection().toString()) === 'queue');
  await page.keyboard.press('Escape');
  check('Escape clears it and goes back to the page', await search.inputValue() === '' && await page.locator('#search-results').isHidden()
    && await page.evaluate(() => Boolean(document.activeElement.closest('.box[data-id="q"]')) && !CSS.highlights.has('found')));
  check('the folders are open or closed as they were', await folder('Garden').getAttribute('aria-expanded') === 'true');
  await page.keyboard.press(`${MOD}+p`);
  await page.keyboard.type('welc');
  await page.keyboard.press('Enter');
  check('Enter in the box opens the page whose name fits best', await isOpen('Welcome') && await search.inputValue() === '' && await page.evaluate(() => document.activeElement.id) === 'scroller');
  await page.keyboard.press(`${MOD}+k`);
  await page.keyboard.type('level by');
  await page.keyboard.press('Enter'); // before there is an answer
  check('or the first place in the text, as soon as it is found', await isOpen('DSA/Graphs/BFS'));
  // A group is made by js/groups.js, and the server has to know its title.
  await search.fill('');
  write('DSA/Plan', '<!-- box id=g type=group title="Reading week" x=1400 y=1800 w=420 h=260 -->\n');
  await link('DSA/Plan').waitFor();
  await search.fill('reading we');
  if (await until(async () => await hits.count() || await page.locator('#search-none').isVisible()) && await hits.count()) {
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    check('a group is found by its title', await isOpen('DSA/Plan') && await until(() => inView('g')) && await flashing('g')
      && await page.evaluate(() => [...CSS.highlights.get('found')].join()) === 'Reading we');
    await search.fill('');
    await link('DSA/Graphs/BFS').click();
    await isOpen('DSA/Graphs/BFS');
  }
  await search.fill('nowhere to be found');
  check('it says when there is nothing', await until(async () => await page.locator('#search-none').innerText() === 'Nothing found.'));
  await page.keyboard.press('Escape');

  // The first answer comes last: it must not win.
  await page.route('**/api/search**', async (route) => {
    if (/q=queue/.test(route.request().url())) await sleep(700);
    await route.continue();
  });
  await search.fill('queue');
  await sleep(260);
  await search.fill('apples');
  await until(async () => await hits.count() === 1);
  await sleep(700);
  check('an answer to an older question is dropped', same(await hits.locator('mark').allInnerTexts(), ['apples']), String(await hits.allInnerTexts()));
  await page.unroute('**/api/search**');
  await page.keyboard.press('Escape');
  await page.locator('.box .md').first().dblclick();
  await page.locator('.editor').waitFor();
  await page.keyboard.press(`${MOD}+k`);
  check('while a text box is being edited the shortcut is left to the editor', await page.evaluate(() => document.activeElement.id) !== 'page-filter');
  await page.keyboard.press('Escape');

  // ---------- the trash ----------
  await fresh(PAGES, { open: 'DSA/Arrays' });
  await menu(pageRow('DSA/Arrays'), 'Delete');
  check('deleting a page asks first', await page.locator('#confirm-title').innerText() === 'Delete “Arrays”?');
  await page.click('#confirm-ok');
  check('the next page in the folder opens', await isOpen('DSA/Trees') && !there('DSA/Arrays'), address());
  check('and the message offers to undo it', /“Arrays” is in the trash/.test(await toastText()));
  await page.locator('#toast .btn', { hasText: 'Undo' }).click();
  check('Undo brings the page back, in its place, and opens it', await isOpen('DSA/Arrays') && await lists(LISTED), String(await listed()));
  // On a slow line the list that comes with the server's own word of a change can be here
  // before the answer, and another one after it.
  write('DSA/Two pointers', box('# Two pointers'));
  await link('DSA/Two pointers').waitFor();
  await link('DSA/Trees').click();
  await isOpen('DSA/Trees');
  let news = 0;
  let answered = false;
  await page.route('**/api/pages', async (route) => { await route.continue(); news += 1; });
  await page.route('**/api/page?*', async (route) => {
    if (route.request().method() !== 'DELETE') { await route.continue(); return; }
    const response = await route.fetch();
    await until(() => news > 0);
    await sleep(150);
    await route.fulfill({ response });
    answered = true;
  });
  await menu(pageRow('DSA/Trees'), 'Delete');
  await page.click('#confirm-ok');
  await until(() => answered);
  await until(async () => /“Trees” is in the trash/.test(await toastText()));
  check('the next one also opens when the answers come slowly', await isOpen('DSA/Two pointers'), address());
  await page.unroute('**/api/page?*');
  await page.unroute('**/api/pages');
  await page.locator('#toast .btn', { hasText: 'Undo' }).click();
  await isOpen('DSA/Trees');
  fs.rmSync(on('DSA/Two pointers.md'));
  await lists(LISTED);
  await link('DSA/Arrays').click();
  await isOpen('DSA/Arrays');
  await menu(folderRow('DSA'), 'Delete');
  check('deleting a folder says how many pages go with it', /^4 pages go to the trash/.test(await page.locator('#confirm-text').innerText()), await page.locator('#confirm-text').innerText());
  await page.click('#confirm-ok');
  check('the nearest page outside it opens', await until(async () => ['#/page/Welcome', '#/page/Garden/Trees'].includes(address())) && !fs.existsSync(on('DSA')), address());
  await page.locator('#toast .btn', { hasText: 'Undo' }).click();
  check('Undo brings it all back, with the page that was open', await isOpen('DSA/Arrays') && await lists(LISTED), String(await listed()));

  await link('Garden/Trees').focus();
  await page.keyboard.press('Delete');
  await page.keyboard.press('Escape');
  await sleep(100);
  check('the Delete key asks too; Escape keeps the page', there('Garden/Trees') && await focusedRow() === 'Garden/Trees');
  await page.keyboard.press('Delete');
  await page.click('#confirm-ok');
  await until(() => !there('Garden/Trees'));
  check('then the keyboard is on the row that took its place', await until(async () => await focusedRow() === 'Inbox'), String(await focusedRow()));
  await menu(folderRow('DSA/Graphs'), 'Delete');
  await page.click('#confirm-ok');
  await until(() => !fs.existsSync(on('DSA/Graphs')));
  await page.click('#open-trash');
  const trashed = page.locator('.trash-item');
  await trashed.first().waitFor();
  const about = await trashed.allInnerTexts();
  check('the trash lists what, when and from where', await trashed.count() === 2 && /^Graphs\nFolder with 2 pages, deleted just now, from DSA/.test(about[0])
    && /^Trees\nDeleted just now, from Garden/.test(about[1]), JSON.stringify(about));
  await shot('trash');
  await trashed.filter({ hasText: 'Trees' }).getByRole('button', { name: /^Restore/ }).click();
  check('Restore puts a page back', await until(() => there('Garden/Trees')) && await until(async () => await trashed.count() === 1));
  await trashed.getByRole('button', { name: /^Delete forever/ }).click();
  check('“Delete forever” asks first', /Graphs.* forever/.test(await page.locator('#confirm-title').innerText()));
  await page.locator('#confirm .btn', { hasText: 'Cancel' }).click();
  check('and can be called off', await trashed.count() === 1 && await page.locator('#trash').isVisible());
  await trashed.getByRole('button', { name: /^Delete forever/ }).click();
  await page.click('#confirm-ok');
  check('then it is gone', await until(() => page.locator('#trash-none').isVisible()) && await page.locator('#trash-empty').isDisabled()
    && fs.readdirSync(on('.trash')).filter((name) => name.includes('Graphs')).length === 0);
  await page.click('#trash-done');
  await menu(pageRow('Inbox'), 'Delete');
  await page.click('#confirm-ok');
  await until(() => !there('Inbox'));
  const index = JSON.parse(fs.readFileSync(on('.trash/.index.json'), 'utf8'));
  Object.values(index.items)[0].deletedAt = new Date(Date.now() - 2.4 * 3600 * 1000).toISOString();
  fs.writeFileSync(on('.trash/.index.json'), JSON.stringify(index));
  await page.click('#open-trash');
  check('it says how long ago', /^Inbox\nDeleted 2 hours ago/.test(await trashed.innerText()), await trashed.innerText());
  await page.click('#trash-empty');
  check('so does emptying the trash', await page.locator('#confirm-title').innerText() === 'Empty the trash?');
  await page.click('#confirm-ok');
  check('which leaves nothing', await until(() => page.locator('#trash-none').isVisible()) && await trashed.count() === 0);
  await page.click('#trash-done');

  // ---------- what other parts add to the menus ----------
  await page.evaluate(async () => {
    const { pageMenuParts, folderMenuParts } = await import('/js/sidebar.js');
    pageMenuParts.push((id) => [{ label: `Export ${id}`, action: () => { window.exported = id; } }]);
    folderMenuParts.push((id) => [{ label: `Export all of ${id}`, action: () => { window.exported = id; } }]);
  });
  await menu(pageRow('Garden/Trees'), 'Export Garden/Trees');
  const exported = [await page.evaluate(() => window.exported)];
  await menu(folderRow('DSA'), 'Export all of DSA');
  exported.push(await page.evaluate(() => window.exported));
  check('others can add to the menus of pages and folders', same(exported, ['Garden/Trees', 'DSA']), String(exported));

  // ---------- duplicate ----------
  await menu(pageRow('Garden/Trees'), 'Duplicate');
  check('a copy lands beside the page and opens', await until(async () => /^#\/page\/Garden\/Trees./.test(address())) && fs.readdirSync(on('Garden')).length === 2, address());

  // ---------- width, and hiding ----------
  await fresh({ ...PAGES, 'Garden/A name that has no room in the sidebar at its usual width': box('# Long') });
  const width = () => page.locator('#sidebar').evaluate((el) => el.offsetWidth);
  const edge = async () => { const r = await page.locator('#sidebar-edge').boundingBox(); return { x: r.x + r.width / 2, y: 400 }; };
  const start = await width();
  from = await edge();
  await drag(from, { x: from.x + 90, y: 420 });
  check('its edge can be dragged', await width() === start + 90, `${start} ${await width()}`);
  await page.reload();
  check('the width is remembered', await until(async () => await width() === start + 90), String(await width()));
  from = await edge();
  await drag(from, { x: from.x - 60, y: 420 }, { hold: () => page.keyboard.press('Escape') });
  check('Escape puts the edge back', await width() === start + 90, String(await width()));
  from = await edge();
  let shared;
  await drag(from, { x: from.x + 30, y: 420 }, { hold: async () => {
    // A second finger on a tablet: it goes down on the edge, moves and leaves.
    await page.evaluate((x) => {
      for (const [type, clientX] of [['pointerdown', x], ['pointermove', x + 200], ['pointerup', x + 200]]) {
        document.querySelector('#sidebar-edge').dispatchEvent(new PointerEvent(type, { pointerId: 99, clientX, clientY: 300, button: 0, bubbles: true }));
      }
    }, from.x);
    shared = await width();
  } });
  check('only the pointer that took the edge moves it', shared === start + 120 && await width() === start + 120, `${shared} ${await width()}`);
  from = await edge();
  await drag(from, { x: 40, y: 420 });
  check('it never gets too narrow to use', await width() === 190, String(await width()));
  from = await edge();
  await page.mouse.dblclick(from.x, from.y);
  check('a double-click brings the usual width back', await width() === start, String(await width()));
  const cutOff = () => page.locator('.page-link').evaluateAll((all) => all.some((el) => el.scrollWidth > el.clientWidth));
  const wasCut = await cutOff();
  from = await edge();
  await page.mouse.dblclick(from.x, from.y);
  check('…and the next one makes room for the longest name', wasCut && !(await cutOff()) && await width() > start, `${wasCut} ${await width()}`);
  await page.locator('#sidebar-edge').focus();
  await page.keyboard.press('Enter');
  check('so does Enter', await width() === start, String(await width()));
  await page.keyboard.press('ArrowRight');
  check('the arrow keys change it too', await width() === start + 16 && await page.locator('#sidebar-edge').getAttribute('aria-valuenow') === String(start + 16));
  await page.locator('#page-filter').focus();
  await page.keyboard.press(`${MOD}+\\`);
  check('a shortcut hides the sidebar, and the keyboard is not lost with it', await page.locator('#sidebar').isHidden()
    && await page.evaluate(() => document.activeElement.id) === 'toggle-sidebar');
  await page.reload();
  await isOpen('Welcome');
  check('it stays hidden', await page.locator('#sidebar').isHidden());
  await page.keyboard.press(`${MOD}+k`);
  check('searching brings it out', await page.locator('#sidebar').isVisible());
  await page.keyboard.type('inbox');
  await page.keyboard.press('Enter');
  check('and it goes away again after that', await isOpen('Inbox') && await page.locator('#sidebar').isHidden());
  await page.click('#toggle-sidebar');
  check('its button shows it again', await page.locator('#sidebar').isVisible() && await page.locator('#toggle-sidebar').getAttribute('aria-expanded') === 'true');

  // ---------- two windows ----------
  await fresh({ ...many, ...PAGES }, { orders: {}, open: 'Welcome' });
  const other = await newPage();
  await t.on(other).open('Welcome');
  const api = (method, url, body) => other.evaluate(([m, u, b]) => fetch(u, { method: m, headers: { 'Content-Type': 'application/json' }, body: b && JSON.stringify(b) }).then((r) => r.json()), [method, url, body]);
  const create = (name, into) => api('POST', '/api/page', { name, folder: into });

  await nav.evaluate((el) => { el.scrollTop = 600; });
  await link('Page 30').focus();
  const place = () => link('Page 30').evaluate((el) => Math.round(el.getBoundingClientRect().top));
  const was = await place();
  await api('POST', '/api/page', { name: 'Aardvark', after: 'Inbox' });
  check('a page made in another window shows up here', await until(async () => { const all = await listed(); return all.indexOf('Aardvark') === all.indexOf('Inbox') + 1; }), String((await listed()).slice(0, 12)));
  check('the keyboard stays, and what is on screen does not move', await focusedRow() === 'Page 30' && await until(async () => Math.abs(await place() - was) <= 1), `${await focusedRow()} ${was} ${await place()}`);
  await create('Bison');

  await link('Page 30').dblclick();
  await renaming.waitFor();
  await isOpen('Page 30');
  await renaming.fill('Half a na');
  await create('Badger');
  await sleep(900);
  check('a name being typed in the list survives a change elsewhere', await renaming.inputValue() === 'Half a na' && await renaming.evaluate((el) => document.activeElement === el));
  await page.keyboard.type('me');
  await page.keyboard.press('Enter');
  check('and the change shows once it is done', await isOpen('Half a name') && (await listed()).includes('Badger'));

  await menu(pageRow('Badger'));
  await create('Cormorant');
  await sleep(900);
  check('an open menu stays open', await page.locator('.menu-pop:popover-open').count() === 1);
  await t.choose('Rename');
  await page.keyboard.press('Escape');
  check('and still does what it says', await until(async () => (await listed()).includes('Cormorant')));

  const titled = page.locator('#page-title');
  await titled.focus();
  await page.keyboard.press('End');
  await page.keyboard.type(' and a half');
  await create('Dingo');
  await until(async () => (await listed()).includes('Dingo'));
  check('a title being typed is not overwritten', await titled.inputValue() === 'Half a name and a half' && await titled.evaluate((el) => document.activeElement === el));
  await page.keyboard.press('Enter');
  check('and can be finished', await isOpen('Half a name and a half'));

  await nav.evaluate((el) => { el.scrollTop = el.scrollHeight; }); // new ones come last
  from = await middle(pageRow('Bison'));
  to = await middle(pageRow('Cormorant'));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.top + 4, { steps: 8 });
  await create('Echidna');
  await sleep(900);
  check('a drag goes on through a change elsewhere', await page.locator('.page-item.dragged').count() === 1 && await line.isVisible() && !(await listed()).includes('Echidna'));
  await page.mouse.up();
  check('and lands where the line was', await until(async () => { const all = await listed(); return all.includes('Echidna') && all.indexOf('Bison') === all.indexOf('Cormorant') - 1; }), String((await listed()).slice(-8)));

  // The page that is open here is renamed, moved and deleted there.
  await link('DSA/Arrays').click();
  await isOpen('DSA/Arrays');
  await titled.focus(); // the caret is in the title, but nothing has been typed
  await api('POST', '/api/folder/rename', { from: 'DSA', to: 'Algorithms' });
  check('a folder renamed in the other window takes the open page along', await isOpen('Algorithms/Arrays'), address());
  await api('POST', '/api/page/rename', { from: 'Algorithms/Arrays', to: 'Algorithms/Lists' });
  check('so does a new name', await isOpen('Algorithms/Lists'), address());
  await page.locator('#scroller').focus();
  await sleep(200);
  check('leaving the title then does not bring the old name back', await isOpen('Algorithms/Lists') && there('Algorithms/Lists') && !there('Algorithms/Arrays'));
  await api('DELETE', `/api/page?name=${encodeURIComponent('Algorithms/Lists')}`);
  check('when it is deleted there, the page beside it opens here', await isOpen('Algorithms/Trees') && !there('Algorithms/Lists'), address());

  // A page that was also written to is found later, by its boxes (js/sync.js). The list has its
  // new name by then, and another page may have the old one.
  await link('Inbox').click();
  await isOpen('Inbox');
  await page.evaluate(async (text) => {
    const { follow, refreshPages } = await import('/js/pages.js');
    const send = (method, url, body) => fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    await send('POST', '/api/page/rename', { from: 'Inbox', to: 'To sort' });
    await send('PUT', '/api/page?name=To%20sort', { content: text });
    await send('POST', '/api/page', { name: 'Inbox' });
    await refreshPages();
    follow({ kind: 'page', from: 'Inbox', to: 'To sort' });
  }, box('# To sort'));
  check('the open page can follow a name that the list has already', await isOpen('To sort')
    && same(await page.locator('.page-link[aria-current="page"]').allInnerTexts(), ['To sort']), address());
  check('and the page that has the old name is left alone', await page.locator(pageRow('Inbox')).count() === 1
    && await link('Inbox').innerText() === 'Inbox' && await page.locator(pageRow('To sort')).count() === 1);
  await menu(pageRow('Inbox'), 'Delete');
  check('its menu is still its own', await page.locator('#confirm-title').innerText() === 'Delete “Inbox”?');
  await page.keyboard.press('Escape');
  await sleep(100);

  await page.click('#open-trash');
  await trashed.first().waitFor();
  await api('DELETE', '/api/trash');
  check('an open trash window keeps up too', await until(() => page.locator('#trash-none').isVisible()));
  await page.click('#trash-done');
  await other.context().close();

  // ---------- names of all kinds ----------
  await fresh();
  const odd = ['C++ & quotes', '100% sure?', 'Budget 🧾 2027', '한국어 단어장', 'a#b &box=c', "it's <b>bold</b>"];
  const clean = ['C++ & quotes', '100% sure', 'Budget 🧾 2027', '한국어 단어장', 'a b &box=c', "it's b bold b"];
  for (const [i, name] of odd.entries()) {
    await page.click('#new-page');
    await until(() => page.evaluate(() => document.activeElement.id === 'page-title' && document.activeElement.value === 'Untitled'));
    await page.keyboard.type(name === 'C++ & quotes' ? 'C++ & "quotes"' : name);
    await page.keyboard.press('Enter');
    check(`a page can be called ${name}`, await isOpen(clean[i]) && there(clean[i]), `${address()} ${await title()}`);
    await page.reload();
    check(`and is found again under its address`, await isOpen(clean[i]) && fs.readdirSync(vault).filter((f) => f.endsWith('.md')).length === 3 + i, address());
  }
  await folder('Garden').dblclick();
  await renaming.fill('정원 🌳 50%');
  await page.keyboard.press('Enter');
  await until(() => fs.existsSync(on('정원 🌳 50%')));
  await link('정원 🌳 50%/Trees').click();
  check('folders too', await isOpen('정원 🌳 50%/Trees') && same(await crumbs(), ['정원 🌳 50%']), address());
  const long = 'A name that is much too long for the sidebar, whatever its width may be';
  await page.locator('#page-title').fill(long);
  await page.keyboard.press('Enter');
  await isOpen(`정원 🌳 50%/${long}`);
  await link(`정원 🌳 50%/${long}`).hover();
  check('a long name is cut, and shown in full when the pointer rests on it', await link(`정원 🌳 50%/${long}`).evaluate((el) => el.scrollWidth > el.clientWidth) && await link(`정원 🌳 50%/${long}`).getAttribute('title') === long);

  // ---------- on a phone ----------
  await fresh();
  const phone = await newPage(devices['iPhone 15']);
  const small = t.on(phone);
  await small.open('DSA/Graphs/BFS');
  check('a phone has its own way to show the list', await phone.locator('#toggle-sidebar:visible, #sidebar-edge:visible').count() === 0);
  const [over, name] = [await phone.locator('#crumbs').boundingBox(), await phone.locator('#page-title').boundingBox()];
  check('the folders stand above the name there', over.y + over.height <= name.y + 8 && name.width > 120, JSON.stringify([over, name]));
  await small.shot('phone');
  const heights = await phone.locator('.page-link, .folder-toggle').evaluateAll((all) => all.map((el) => el.offsetHeight));
  check('its rows are tall enough for a finger', heights.length === LISTED.length && heights.every((h) => h >= 44 && h <= 48), String(heights));
  // The drawer is made by js/touch/.
  if (await phone.locator('.drawer-toggle').count()) {
    await phone.locator('.drawer-toggle').tap();
    await small.shot('phone-list');
    await phone.locator(`${pageRow('DSA/Trees')} > .menu-trigger`).tap();
    await small.choose('Rename');
    await phone.locator('.row-rename').fill('Heaps');
    await phone.keyboard.press('Enter');
    check('a page can be renamed in the drawer', await until(() => there('DSA/Heaps')));
    await link('DSA/Heaps', phone).tap();
    check('and opened from it', await isOpen('DSA/Heaps', phone));
    await phone.locator('#crumbs .crumb').tap();
    check('a folder above the name opens the drawer at that folder', await until(async () => await focusedRow(phone) === 'DSA/'));
    const drawer = phone.locator('.app.drawer-open');
    await phone.keyboard.press(`${MOD}+\\`);
    const closed = await drawer.count();
    await phone.keyboard.press(`${MOD}+k`);
    check('with a keyboard the shortcuts work on the drawer', closed === 0 && await drawer.count() === 1
      && await phone.evaluate(() => document.activeElement.id) === 'page-filter');
    await phone.keyboard.type('heap');
    await phone.keyboard.press('Escape');
    check('Escape puts it away again', await drawer.count() === 0 && await phone.evaluate(() => document.getElementById('page-filter').value) === '');
  }
  await phone.context().close();
});

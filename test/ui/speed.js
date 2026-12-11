// A page with many boxes, and a folder with many pages, stay quick. Nothing here looks at a
// clock, which would tell more about the computer than about the app. It counts how much the
// browser does over again: the elements it styles for a letter, for a step of a drag, for a key
// that goes down. That must not grow with the page.
'use strict';
const { run } = require('../harness');

const NOTES = [
  (i) => `## Note ${i}\n\nSome text with a [link](https://example.com) and *more*\n\n- one\n- two\n- [ ] three`,
  (i) => `\`\`\`python\ndef visit_${i}(graph):\n    for node in graph:\n        print(node)\n\`\`\``,
  (i) => `| name | value |\n| --- | --- |\n| row | ${i} |\n\nText under it`,
];
/** 150 boxes, some of them in groups, some coloured. */
const MANY = Array.from({ length: 150 }, (_, i) => {
  const x = 40 + (i % 15) * 400;
  const y = 60 + Math.floor(i / 15) * 340;
  if (i % 30 === 0) return `<!-- box id=g${i} x=${x} y=${y} w=1560 h=320 type=group title="Group ${i}" color=blue -->\n`;
  const group = i % 30 < 4 ? ` group=g${i - (i % 30)}` : '';
  return `<!-- box id=b${i} x=${x + 20} y=${y + 60} w=340${i % 5 ? '' : ' color=green'}${group} -->\n${NOTES[i % 3](i)}\n`;
}).join('\n');

const pages = { Many: MANY };
for (let i = 0; i < 400; i++) pages[`Folder ${i % 20}/Page ${i}`] = `<!-- box id=a x=40 y=80 w=400 -->\nPage ${i}\n`;

run('speed', { pages, settings: { snap: true } }, async (t) => {
  const { page, browser, check } = t;
  const frame = () => page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); }));

  /** How many elements the browser styled while fn ran. */
  async function styled(fn) {
    await frame();
    await browser.startTracing(page, { categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline'] });
    await fn();
    await frame();
    const { traceEvents } = JSON.parse(String(await browser.stopTracing()));
    return traceEvents.reduce((sum, e) => sum + (e.name === 'UpdateLayoutTree' ? e.args.elementCount || 0 : 0), 0);
  }
  const few = (label, count, most) => check(label, count < most, `${Math.round(count)} elements, expected fewer than ${most}`);

  await t.open('Many');
  const all = await page.evaluate(() => document.querySelectorAll('#surface *').length);
  check('the page is a large one', all > 4000, String(all));

  // ---------- typing ----------
  await page.locator(`${t.boxSel('b16')} .md`).click();
  await page.locator('.cm-editor').waitFor();
  await page.keyboard.type('ab');
  const letters = 'some words';
  const letter = await styled(async () => {
    for (const key of letters) { await page.keyboard.type(key); await frame(); }
  }) / letters.length;
  few('a letter does not style the boxes of the page again', letter, 100);
  check('…and the letters are there', (await t.editorText()).includes(`ab${letters}`), await t.editorText());
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  // ---------- keys that are down ----------
  await page.mouse.move(1380, 890);
  const key = await styled(async () => { await page.keyboard.down('Shift'); await frame(); });
  check('Shift makes the canvas ready for a rectangle', await page.locator('#surface.picking').count() === 1);
  few('…without styling all that is in the boxes', key, 150 * 5);
  await page.keyboard.up('Shift');

  // ---------- moving ----------
  const steps = 10;
  /** Drag a box by its grip: what the beginning costs, and what one step costs after that. */
  async function dragging(id) {
    await page.locator(t.boxSel(id)).hover();
    const r = await page.locator(`${t.boxSel(id)} .box-handle`).boundingBox();
    const at = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    await page.mouse.move(at.x, at.y);
    const begin = await styled(async () => { await page.mouse.down(); await page.mouse.move(at.x + 8, at.y + 8, { steps: 3 }); });
    const from = await t.box(id);
    const step = await styled(async () => {
      for (let i = 1; i <= steps; i++) { await page.mouse.move(at.x + 8 + i * 7, at.y + 8 + i * 5); await frame(); }
    }) / steps;
    const to = await t.box(id);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    check(`(${id} was dragged)`, to.x - from.x > 40 && to.y - from.y > 30, JSON.stringify({ from, to }));
    return { begin, step };
  }
  const one = await dragging('b17');
  few('a drag begins without styling the whole page', one.begin, 150 * 12);
  few('a step of it styles only what moves', one.step, 100);

  await page.locator('#scroller').focus();
  await page.keyboard.press('ControlOrMeta+a');
  // (What is in a group goes along with it.)
  const chosen = await page.locator('.box.selected').count();
  check('all boxes are selected', chosen === 135, String(chosen));
  const every = await dragging('b17');
  few('a step with all boxes selected does not style what is in them', every.step, 150 * 5);
  await page.keyboard.press('Escape');

  // ---------- many pages ----------
  const contained = await page.evaluate(() => getComputedStyle(document.querySelector('.sidebar nav')).contain);
  check('the list of pages is laid out by itself', contained === 'strict', contained);
  const last = page.locator('#page-list .page-link').last();
  await last.scrollIntoViewIfNeeded();
  const row = await last.boundingBox();
  await page.mouse.click(row.x + 60, row.y + 10, { button: 'right' });
  await page.locator('.menu-pop:popover-open').waitFor();
  const menu = await page.locator('.menu-pop:popover-open').boundingBox();
  const under = menu.y + menu.height / 2 > row.y + 10 ? menu.y : menu.y + menu.height;
  check('a right-click far down in it opens the menu at the pointer', Math.abs(menu.x - row.x - 60) < 6 && Math.abs(under - row.y - 10) < 6,
    JSON.stringify({ menu, row }));
  await page.keyboard.press('Escape');
});

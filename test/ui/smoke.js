// The least that must work: a page opens, a box can be written, moved and saved.
'use strict';
const { run } = require('../harness');

run('smoke', { pages: { One: '<!-- box id=a x=100 y=100 w=300 -->\n# Hello\n' } }, async (t) => {
  await t.open('One');
  t.check('the page shows its box', await t.page.locator('.box .md h1').innerText() === 'Hello');
  await t.dragBox('a', 160, 90);
  const at = await t.box('a');
  t.check('dragging moves it', Math.abs(at.x - 260) <= 8 && Math.abs(at.y - 190) <= 8, JSON.stringify(at));
  t.check('the new place is saved', await t.until(() => t.read('One').includes(`id=a x=${at.x} y=${at.y} `)), t.read('One'));
  await t.page.mouse.click(900, 600);
  await t.page.keyboard.type('New note');
  t.check('clicking empty canvas starts a note', await t.editorText() === 'New note');
  await t.page.keyboard.press('Escape');
  t.check('it is saved', await t.until(() => t.read('One').includes('New note')));
});

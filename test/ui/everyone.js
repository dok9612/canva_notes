// For everybody: names for those who hear the page, all of it with the keyboard or with single
// clicks, larger text, less motion, colours chosen by the system.
'use strict';
const { run } = require('../harness');

const box = (id, x, y, text, more = '') => `<!-- box id=${id} x=${x} y=${y} w=300${more} -->\n${text}\n`;
const PAGE = [
  '<!-- box id=g type=group x=60 y=60 w=420 h=300 title="Errands" -->\n',
  box('milk', 84, 120, '## Buy milk\n\nTwo bottles.', ' group=g'),
  box('list', 84, 230, '- [ ] post the letter\n- [x] return the books', ' group=g'),
  box('free', 560, 80, 'A note on its own, with **bold** words.'),
].join('\n');
const pages = { Errands: PAGE, 'Garden/Trees/Apple': 'Apple.', 'Garden/Herbs': 'Herbs.', Other: 'Other.' };

run('everyone', { pages, settings: { suggest: true } }, async (t) => {
  const { page, check, until } = t;

  // ---------- names ----------
  await t.open('Errands');
  const cdp = await page.context().newCDPSession(page);
  const { nodes } = await cdp.send('Accessibility.getFullAXTree');
  const controls = nodes.filter((n) => !n.ignored && n.properties?.some((p) => p.name === 'focusable' && p.value.value))
    .map((n) => ({ role: n.role.value, name: n.name?.value || '', says: n.description?.value || '' }))
    .filter((n) => n.role !== 'RootWebArea');
  const nameless = controls.filter((n) => !n.name);
  check('everything one can reach has a name', controls.length > 30 && !nameless.length, JSON.stringify(nameless));
  const names = controls.filter((n) => n.role === 'button').map((n) => n.name);
  const twice = names.filter((name, i) => names.indexOf(name) !== i);
  check('no two buttons have the same name', !twice.length, twice.join(', '));
  for (const name of ['Move Buy milk', 'Actions for Buy milk', 'Resize Buy milk', 'Move A note on its own, with bold words.', 'Actions for the group Errands']) {
    check(`“${name}” is one of them`, names.includes(name), names.join(', '));
  }
  check('a note says how to edit it', controls.some((n) => n.role === 'group' && n.name === 'Buy milk' && n.says === 'Press Enter to edit.'), JSON.stringify(controls.filter((n) => n.role === 'group')));

  // ---------- the way of the Tab key ----------
  const stops = [];
  await page.locator('#new-page').focus();
  for (let i = 0; i < 90; i += 1) {
    await page.keyboard.press('Tab');
    const stop = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const r = el.getBoundingClientRect();
      const ring = [getComputedStyle(el), getComputedStyle(el, '::after')]
        .some((s, i) => (i ? el.matches('.sidebar-edge') && s.opacity === '1' : s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2));
      const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return { name: (el.getAttribute('aria-label') || el.textContent || el.id).trim().slice(0, 40), kind: el.className || el.localName, w: r.width, h: r.height,
        ring, seen: r.x >= -1 && r.y >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 && (el.contains(top) || top?.contains(el)), first: el.id === 'new-page' };
    });
    if (!stop || stop.first) break;
    stops.push(stop);
  }
  const list = (some) => some.map((s) => `${s.name} (${s.kind}) ${Math.round(s.w)}x${Math.round(s.h)}`).join(', ');
  check('Tab goes once around everything', stops.length > 30 && stops.length < 90, String(stops.length));
  check('every stop shows a ring', !stops.some((s) => !s.ring), list(stops.filter((s) => !s.ring)));
  check('…and is in view, with nothing over it', !stops.some((s) => !s.seen), list(stops.filter((s) => !s.seen)));
  // The narrow grips have a larger twin in the menu, and a check box in a note has its line.
  const small = stops.filter((s) => (s.w < 24 || s.h < 24) && !/box-resize|^input$|sidebar-edge/.test(s.kind));
  check('every stop is 24 px or more', !small.length, list(small));
  const order = stops.map((s) => s.name);
  check('a group comes before what is in it, and that before the next box', ['the group Errands', 'Buy milk', 'post the letter', 'A note on its own'].map((what) => order.findIndex((name) => name.includes(what)))
    .every((at, i, all) => at >= 0 && (!i || at > all[i - 1])), order.join(' | '));

  // ---------- moving and resizing with single clicks ----------
  const was = await t.box('free');
  await t.boxMenu('free', 'Move or resize…');
  const menu = page.locator('.menu-pop:popover-open');
  const right = menu.locator('button', { hasText: 'Right' });
  const at = await right.boundingBox();
  await right.click();
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
  const moved = await t.box('free');
  check('buttons move a box, and stay under the pointer', moved.x === was.x + 120 && moved.y === was.y, JSON.stringify({ was, moved }));
  await menu.locator('button', { hasText: 'Narrower' }).click();
  await menu.locator('button', { hasText: 'Down' }).click();
  const then = await t.box('free');
  check('…and make it narrower', then.w === was.w - 60 && then.y === was.y + 60, JSON.stringify({ was, then }));
  await page.keyboard.press('Escape');
  await t.boxMenu('free');
  check('the next time the menu starts as usual', await menu.locator('button', { hasText: 'Duplicate' }).isVisible());
  await page.keyboard.press('Escape');
  check('it is saved', await until(() => t.read('Errands').includes(`id=free x=${then.x} y=${then.y} w=${then.w}`)), t.read('Errands'));

  // ---------- with the keyboard: into a group, and heard ----------
  await page.evaluate(() => {
    const live = document.getElementById('live');
    window.said = [];
    new MutationObserver(() => { if (live.textContent) window.said.push(live.textContent); }).observe(live, { childList: true });
  });
  await page.locator(`${t.boxSel('free')} .box-handle`).focus();
  for (let i = 0; i < 30; i += 1) await page.keyboard.press('ArrowLeft');
  check('a box that the arrow keys move into a group is in it, and that is said',
    await until(() => page.evaluate(() => window.said.includes('Now in Errands'))) && await until(() => /id=free [^>]*group=g/.test(t.read('Errands'))), t.read('Errands'));

  // ---------- a message does not go away from under the pointer ----------
  const slow = await t.newPage();
  await slow.clock.install();
  const s = t.on(slow);
  await s.open('Other');
  await s.boxMenu((await s.boxIds())[0], 'Delete');
  const message = slow.locator('#toast');
  await message.hover();
  await slow.clock.runFor(20000);
  check('a message stays while the pointer is on it', await message.isVisible());
  await slow.mouse.move(5, 5);
  await slow.clock.runFor(1500);
  check('…and goes afterwards', await message.isHidden());
  await slow.context().close();

  // ---------- text at twice the size ----------
  const large = await t.newPage({ viewport: { width: 1280, height: 860 } });
  await (await large.context().newCDPSession(large)).send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 26 } });
  const l = t.on(large);
  await l.open('Garden/Trees/Apple');
  check('text follows the size set in the browser', await large.evaluate(() => getComputedStyle(document.querySelector('.page-link')).fontSize) === '30px');
  check('…not on the canvas, which has its own zoom', await large.evaluate(() => getComputedStyle(document.querySelector('.md')).fontSize) === '15px');
  const cutOff = () => large.evaluate(() => [...document.querySelectorAll(':is(.sidebar, .topbar, dialog[open], .menu-pop:popover-open, .toast) *')].filter((el) => {
    const r = el.getBoundingClientRect();
    if (!r.width || el.closest('svg, bdi, .visually-hidden') || !el.checkVisibility({ checkVisibilityCSS: true })) return false;
    const style = getComputedStyle(el);
    // The foot of a dialog reaches into its padding on purpose, so there the dialog itself counts.
    const dialog = el.matches('dialog, :has(> .dialog-actions)') && el.closest('dialog');
    const wide = dialog ? dialog.scrollWidth > dialog.clientWidth + 1
      : el.scrollWidth > el.clientWidth + 1 && el.clientWidth && style.overflowX !== 'auto' && style.textOverflow !== 'ellipsis' && style.display !== 'inline';
    return wide || r.left < -1 || r.right > innerWidth + 1;
  }).map((el) => `${el.localName}.${el.className}#${el.id}`).slice(0, 5).join(', '));
  check('nothing is cut off in the bar and the list', !(await cutOff()), await cutOff());
  for (const [what, opener] of [['settings', '#open-settings'], ['import and export', '#open-transfer'], ['the trash', '#open-trash']]) {
    await large.locator(opener).click();
    await large.locator('dialog[open]').waitFor();
    check(`…nor in ${what}`, !(await cutOff()), await cutOff());
    await t.shot(`large-${what.split(' ')[0]}`);
    await large.keyboard.press('Escape');
  }
  await l.boxMenu((await l.boxIds())[0]);
  check('…nor in the menu of a box', !(await cutOff()), await cutOff());
  await large.context().close();

  // ---------- less motion ----------
  const calm = await t.newPage({ reducedMotion: 'reduce' });
  const c = t.on(calm);
  await c.open('Errands');
  await calm.locator('.group-fold').click();
  const moving = await calm.evaluate(() => document.getAnimations().flatMap((a) => a.effect.getKeyframes().flatMap(Object.keys))
    .filter((key) => /^(width|height|left|top|translate|rotate|scale|transform)$/.test(key)));
  check('with reduced motion a group folds at once', await calm.locator(t.boxSel('milk')).isHidden() && !moving.length, moving.join(', '));
  await calm.context().close();

  // ---------- colours chosen by the system ----------
  const forced = await t.newPage({ forcedColors: 'active' });
  const f = t.on(forced);
  await f.open('Other');
  const lined = (selector) => forced.locator(selector).first().evaluate((el) => getComputedStyle(el).outlineStyle === 'solid' && parseFloat(getComputedStyle(el).outlineWidth) >= 1);
  check('with forced colours the open page is marked by a line', await lined('.page-item:has([aria-current="page"])'));
  await forced.locator('#page-filter').fill('her');
  check('…and what Enter opens', await until(() => lined('.best-match')));
  await forced.context().close();
});

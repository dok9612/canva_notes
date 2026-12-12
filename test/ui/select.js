// Selecting several boxes, what can be done with them, and undo and redo, with the mouse and
// the keyboard of a real browser.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { run, devices, MAC } = require('../harness');

// Written exactly as the app writes it, so that a page can be compared with what it was.
const pageOf = (...boxes) => boxes.map(([attrs, body]) => `<!-- box ${attrs} -->\n${body}${body ? '\n' : ''}`).join('\n');
const BOARD = pageOf(
  ['id=a x=60 y=80 w=260', '# Alpha\n\nRead [the docs](https://example.com/docs) and [[Other]].'],
  ['id=b x=360 y=80 w=260', '- [ ] one\n- [ ] two'],
  ['id=c x=660 y=80 w=260', 'Gamma'],
  ['id=d x=60 y=360 w=400 h=240 type=html', '![[assets/counter.html]]'],
  ['id=e x=660 y=360 w=260 color=blue border=dashed', 'Echo'],
);
// Counts the clicks that reach it, and says which keys it saw.
const COUNTER = `<!doctype html><title>Counter</title><body style="margin:0;height:100vh;font:16px system-ui">
<p id="n">0</p><script>let n = 0; addEventListener('click', () => { document.getElementById('n').textContent = ++n; });</script>`;
const TALL = pageOf(['id=top x=80 y=100 w=260', 'Top'], ['id=low x=80 y=1500 w=260', 'Low'], ['id=far x=700 y=1500 w=260', 'Far']);
const GROUPED = pageOf(
  ['id=g x=60 y=80 w=620 h=360 type=group title="Ideas" color=green', ''],
  ['id=m1 x=100 y=160 w=220 group=g', 'First'],
  ['id=m2 x=380 y=160 w=220 group=g', 'Second'],
  ['id=out x=780 y=160 w=220', 'Outside'],
);
// The frame was made smaller than the note in it.
const CRAMPED = pageOf(
  ['id=g x=60 y=80 w=300 h=130 type=group title="Small"', ''],
  ['id=m1 x=80 y=130 w=240 group=g', 'One\n\ntwo\n\nthree\n\nfour'],
);
const DENSE = pageOf(...Array.from({ length: 48 }, (_, i) => [`id=p${i} x=${20 + (i % 8) * 170} y=${40 + Math.floor(i / 8) * 150} w=160`, `Note ${i}\n\nSome text\n\nMore`]));

// groups.js is another module. While it is empty, a minimal group stands in for it here.
const JS = path.join(__dirname, '..', '..', 'public', 'js');
const has = (name, word) => fs.existsSync(path.join(JS, name)) && fs.readFileSync(path.join(JS, name), 'utf8').includes(word);
const hasGroups = has('groups.js', 'kinds');
// So are these two. While one of them is empty, the checks on what it changes wait.
const hasEdges = has('box-style.js', 'selectionParts');
const hasAlign = has('snap.js', 'selectionParts');
const GROUP_STAND_IN = `
import { state } from './core.js';
import { kinds } from './boxes.js';
import { arrange, beginMove } from './arrange.js';
kinds.group = { label: 'group', items: () => [], mount(box) {
  const el = document.createElement('section');
  el.className = 'box box-group';
  Object.assign(el.style, { pointerEvents: 'none', zIndex: '0', border: '1px solid green' });
  const handle = document.createElement('button');
  handle.className = 'box-handle';
  handle.textContent = box.title;
  Object.assign(handle.style, { pointerEvents: 'auto', width: '100%' });
  handle.addEventListener('pointerdown', (e) => beginMove(box.id, handle, e));
  el.append(handle);
  return { box, el, body: el };
} };
arrange.companions.push((ids) => { for (const { box } of state.boxes.values()) if (ids.has(box.group)) ids.add(box.id); });
`;

const MODS = ['Shift', 'Meta', 'Control'];
const CMD = MAC ? 'Cmd' : 'Ctrl'; // as the app calls it
const near = (a, b, by = 1.5) => Math.abs(a - b) <= by;

/** What these checks need on top of the harness, for one page. */
function tools(t) {
  const { page } = t;
  const ids = (sel) => page.evaluate((sel) => [...document.querySelectorAll(sel)].map((b) => b.dataset.id).sort().join(' '), sel);
  const h = {
    selected: () => ids('.box.selected'),
    touched: () => ids('.box.touched'),
    /** Where a spot on the canvas is on screen. */
    at: (x, y) => page.evaluate(([x, y]) => {
      const s = document.getElementById('surface');
      const r = s.getBoundingClientRect();
      const z = parseFloat(getComputedStyle(s).zoom) || 1;
      return { x: r.left + x * z, y: r.top + y * z };
    }, [x, y]),
    /** Click with keys held. */
    async click(point, ...keys) {
      for (const key of keys) await page.keyboard.down(key);
      await page.mouse.click(point.x, point.y);
      for (const key of keys) await page.keyboard.up(key);
    },
    async middle(sel) {
      const r = await page.locator(sel).first().boundingBox();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    },
    async select(...list) {
      await page.keyboard.press('Escape');
      for (const id of list) await h.click(await h.spot(id), 'Shift');
    },
    /** A spot in a box with nothing to click on: right of the text, away from the edges. */
    async spot(id) {
      const r = await page.locator(t.boxSel(id)).boundingBox();
      return { x: r.x + r.width * 0.85, y: r.y + r.height / 2 };
    },
    /** The open page as it would be saved now. */
    text: () => page.evaluate(async () => (await import('/js/save.js')).pageText()),
    /** The same once the page has come to rest: a group grows with its notes a moment after they did. */
    async settled() {
      await page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); }));
      return h.text();
    },
    /** Wait until the file reads like this. */
    file: (name, text) => t.until(() => t.read(name) === text),
    where: async (...list) => Object.fromEntries(await Promise.all(list.map(async (id) => [id, await t.box(id)]))),
    menus: () => page.evaluate(() => window.menus.splice(0)),
    count: () => page.locator('.box iframe').first().contentFrame().locator('#n').innerText(),
    bar: () => page.evaluate(() => {
      const bar = document.querySelector('.selection-bar');
      if (bar.hidden || getComputedStyle(bar).visibility === 'hidden') return null;
      const { x, y, width, height } = bar.getBoundingClientRect();
      return { x, y, w: width, h: height, text: bar.innerText.replace(/\s+/g, ' ').trim() };
    }),
    rect: (sel) => page.evaluate((sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const { x, y, width, height } = el.getBoundingClientRect();
      return { x, y, w: width, h: height };
    }, sel),
    async key(combo, times = 1) { for (let i = 0; i < times; i++) await page.keyboard.press(combo); },
    async zoomTo(label) {
      const button = parseInt(label, 10) < parseInt(await page.locator('#zoom-level').innerText(), 10) ? '#zoom-out' : '#zoom-in';
      while (await page.locator('#zoom-level').innerText() !== label) await page.locator(button).click();
    },
    live: (pattern) => t.until(async () => pattern.test(await page.locator('#live').textContent()), 1400),
    undoable: async () => ({ undo: await page.locator('#undo').isEnabled(), redo: await page.locator('#redo').isEnabled() }),
  };
  return h;
}

/** Remember for every press that would open a menu whether it was suppressed. */
const watchMenus = (page) => page.evaluate(() => {
  window.menus = [];
  window.addEventListener('contextmenu', (e) => { setTimeout(() => window.menus.push(e.defaultPrevented ? 'none' : 'menu')); }, true);
});

const PAGES = {
  Board: BOARD, Clicks: BOARD, Move: BOARD, Keys: BOARD, Bar: BOARD, Copy: BOARD, Steps: BOARD, Toast: BOARD, Away: BOARD, Outside: BOARD,
  Random: BOARD, Zoomed: BOARD, Tall: TALL, Dense: DENSE, Empty: '', Other: 'Another page.\n', Grouped: GROUPED, Cramped: CRAMPED,
};

run('select', { pages: PAGES, files: { 'assets/counter.html': COUNTER }, allow: /example\.com/ }, async (t) => {
  await watchMenus(t.page);
  await rectangle(t);
  await clicks(t);
  await moving(t);
  await keys(t);
  await theBar(t);
  await clipboard(t);
  await groups(t);
  await steps(t);
  await toastAndHistory(t);
  await otherPages(t);
  await atRandom(t);
  await onAPhone(t);
});

// ---------- the rectangle ----------
async function rectangle(t) {
  const { page, check } = t;
  const h = tools(t);
  await t.open('Board');
  for (const key of MODS) {
    const from = await h.at(30, 40);
    const to = await h.at(640, 250);
    let during;
    await t.drag(from, to, {
      modifiers: [key],
      hold: async () => { during = { rect: await h.rect('.select-rect'), touched: await h.touched(), selected: await h.selected() }; await t.shot(`rectangle-${key}`); },
    });
    check(`${key}+drag draws a rectangle from where it began to the pointer`,
      during.rect && near(during.rect.x, from.x) && near(during.rect.y, from.y) && near(during.rect.w, to.x - from.x) && near(during.rect.h, to.y - from.y), JSON.stringify({ from, to, during }));
    check('…the boxes it touches light up at once, and are selected on release',
      during.touched === 'a b' && during.selected === '' && await h.selected() === 'a b' && await h.touched() === '', JSON.stringify({ during, after: await h.selected() }));
    check('…it is gone then, and nothing else happened', await page.locator('.select-rect, .editor').count() === 0 && await h.text() === BOARD);
    const menus = await h.menus();
    check(`…and no menu opened (${menus.length ? 'one was on its way' : 'none was asked for'})`, !menus.includes('menu'), menus.join());
    await page.keyboard.press('Escape');
    check('…Escape clears the selection', await h.selected() === '');
  }

  await h.select('c');
  await t.drag(await h.at(30, 40), await h.at(330, 250), { modifiers: ['Meta'] });
  check('a rectangle adds to what is selected already', await h.selected() === 'a c', await h.selected());
  await t.drag(await h.at(30, 300), await h.at(640, 700), { modifiers: ['Shift'], hold: () => page.keyboard.press('Escape') });
  check('Escape calls it off and leaves the selection alone', await h.selected() === 'a c' && await page.locator('.select-rect').count() === 0, await h.selected());
  await page.keyboard.press('Escape');

  // Backwards, and started on a box: on its text, on its handle, on a link, on a checkbox.
  await t.drag(await h.at(700, 100), await h.at(500, 60), { modifiers: ['Control'] });
  check('a rectangle can start on a box, and go any way', await h.selected() === 'b c', await h.selected());
  await page.keyboard.press('Escape');
  const link = await h.middle('.box[data-id="a"] a');
  await t.drag(link, { x: link.x + 300, y: link.y + 40 }, { modifiers: ['Shift'] });
  const tick = await h.middle('.box[data-id="b"] input');
  await t.drag(tick, { x: tick.x + 300, y: tick.y + 40 }, { modifiers: ['Shift'] });
  check('…but not on a link or a checkbox', await h.selected() === '' && await h.text() === BOARD, await h.selected());
  await t.dragBox('c', 40, 30, { modifiers: ['Shift'] });
  check('…and on a handle it moves the box', JSON.stringify(await h.where('c')) === JSON.stringify({ c: { x: 700, y: 110, w: 260, h: (await t.box('c')).h } }) && await h.selected() === '', JSON.stringify(await h.where('c')));
  await h.key('Meta+z');

  // While a text box is open, the rectangle closes it first. In the text itself, Shift selects text.
  await page.locator('.box[data-id="c"] .md').click();
  const ed = await h.middle('.editor');
  await t.drag(ed, { x: ed.x + 60, y: ed.y }, { modifiers: ['Shift'] });
  check('in an open editor Shift+drag is the editor\'s', await page.locator('.editor').count() === 1 && await h.selected() === '');
  await t.drag(await h.at(30, 40), await h.at(330, 250), { modifiers: ['Shift'] });
  check('a rectangle on the canvas closes the editor', await page.locator('.editor').count() === 0 && await h.selected() === 'a');
  await page.keyboard.press('Escape');

  await h.menus();
  await page.mouse.click(1250, 800, { button: 'right' });
  const asked = await t.until(async () => { const m = await h.menus(); return m.length && m; });
  check('a plain right-click on empty canvas keeps the browser\'s menu', String(asked) === 'menu', String(asked));
  await t.drag(await h.at(1000, 600), await h.at(900, 560));
  check('a plain drag still pans and selects nothing', await h.selected() === '' && await page.locator('.select-rect').count() === 0);

  await t.open('Zoomed');
  for (const [label, z] of [['50%', 0.5], ['200%', 2]]) {
    await h.zoomTo(label);
    await page.evaluate(() => document.getElementById('scroller').scrollTo(0, 0));
    const from = await h.at(40, 40);
    const to = await h.at(440, 240);
    let during;
    await t.drag(from, to, {
      modifiers: ['Control'],
      hold: async () => {
        during = { rect: await h.rect('.select-rect'), edge: await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.select-rect')).borderTopWidth)) };
        await t.shot(`rectangle-${z * 100}`);
      },
    });
    check(`at ${label} the rectangle follows the pointer, with an edge one pixel thin`,
      near(during.rect.x, from.x) && near(during.rect.y, from.y) && near(during.rect.w, 400 * z) && near(during.rect.h, 200 * z) && near(during.edge * z, 1, 0.3), JSON.stringify(during));
    check('…and selects the boxes it touches', await h.selected() === 'a b', await h.selected());
    const outline = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.box.selected')).outlineWidth));
    check('…whose outline is as thick as ever', near(outline * z, 2, 0.6), `${outline} at ${label}`);
    const before = await h.where('a', 'b', 'c');
    await t.drag(await h.spot('a'), { x: (await h.spot('a')).x + 80, y: (await h.spot('a')).y + 60 });
    const after = await h.where('a', 'b', 'c');
    check('…and moving them moves them as far as the pointer went',
      near(after.a.x - before.a.x, 80 / z) && near(after.b.y - before.b.y, 60 / z) && after.c.x === before.c.x, JSON.stringify({ before, after }));
    await h.key('Meta+z');
    await page.keyboard.press('Escape');
  }
  await h.zoomTo('100%');

  await t.open('Tall');
  const start = await h.at(40, 50);
  let scrolled;
  await t.drag(start, { x: start.x + 340, y: 890 }, {
    modifiers: ['Shift'],
    hold: async () => {
      await t.until(async () => (await h.touched()) === 'low top');
      scrolled = await page.evaluate(() => ({ by: document.getElementById('scroller').scrollTop, top: parseFloat(document.querySelector('.select-rect').style.top) }));
      await t.shot('rectangle-scrolled');
    },
  });
  check('near the edge the canvas scrolls, and the rectangle stays tied to where it began', scrolled.by > 500 && near(scrolled.top, 50), JSON.stringify(scrolled));
  check('…so it reaches boxes that were out of view', await h.selected() === 'low top', await h.selected());
  await page.keyboard.press('Escape');
}

// ---------- clicks ----------
async function clicks(t) {
  const { page, check } = t;
  const h = tools(t);
  await t.open('Clicks');
  for (const key of MODS) {
    await h.click(await h.spot('a'), key);
    await h.click(await h.spot('c'), key);
    const two = await h.selected();
    await h.click(await h.spot('a'), key);
    check(`${key}+click adds a box or takes it out, and opens no editor`, two === 'a c' && await h.selected() === 'c' && await page.locator('.editor').count() === 0, `${two} / ${await h.selected()}`);
    await h.click(await h.spot('c'), key);
  }
  check('taking out the last one is announced', await h.live(/Nothing selected/) !== false);

  const tabs = page.context().pages().length;
  const url = page.url();
  await h.click(await h.middle('.box[data-id="a"] a[href*="docs"]'), 'Meta');
  check('Cmd+click on a link selects the box and follows nothing', await h.selected() === 'a' && page.context().pages().length === tabs && page.url() === url, await h.selected());
  await h.click(await h.middle('.box[data-id="a"] a.wikilink'), 'Shift');
  check('…nor does Shift+click on a link to a page', await h.selected() === '' && page.url() === url);
  await h.click(await h.middle('.box[data-id="b"] input'), 'Control');
  check('Ctrl+click on a checkbox selects the box and ticks nothing', await h.selected() === 'b' && await h.text() === BOARD && !(await h.menus()).includes('menu'), await h.selected());
  check('…and the count is announced', await h.click(await h.spot('e'), 'Shift').then(() => h.live(/2 boxes selected/)) !== false);
  check('…and the handles say which ones are', await page.evaluate(() => ['a', 'b', 'e'].map((id) => document.querySelector(`.box[data-id="${id}"] .box-handle`).getAttribute('aria-pressed')).join()) === 'false,true,true');

  // A screen reader clicks without a press before it. The last press had Ctrl down.
  const pressByItself = (sel) => page.evaluate((sel) => document.querySelector(sel).dispatchEvent(new PointerEvent('click', { detail: 1, bubbles: true, cancelable: true })), sel);
  await h.click(await h.spot('c'), 'Control');
  await h.click(await h.spot('c'), 'Control');
  await pressByItself('.box[data-id="b"] input');
  check('a click that no pointer made does its job: it ticks a task', (await h.text()).includes('- [x] one') && await h.selected() === 'b e', await h.selected());
  await h.key('Meta+z');

  // Embedded files take clicks themselves, but not while one of the keys is down.
  const frame = await h.middle('.box[data-id="d"]');
  await h.click(frame, 'Shift');
  check('Shift+click in an embedded file selects its box, and the file does not see it', await h.selected() === 'b d e' && await h.count() === '0', `${await h.selected()} / ${await h.count()}`);
  await page.keyboard.press('Escape');
  await h.click(frame);
  check('…a plain click reaches the file again', await t.until(async () => await h.count() === '1'), await h.count());
  // Now the file has the keyboard, and the app only hears of the key through it.
  const passedOn = () => t.until(async () => await page.locator('.surface.picking').count() === 1);
  for (const [times, want] of [['once', 'd'], ['again', '']]) {
    await page.keyboard.down('Meta');
    await passedOn();
    // What the browser may send now that something else is under the pointer.
    await page.locator('.box[data-id="d"] .box-body').dispatchEvent('pointerover', { bubbles: true, metaKey: false });
    await page.mouse.click(frame.x, frame.y);
    await page.keyboard.up('Meta');
    check(`…and it does not with the keyboard in the file, ${times}`, await h.selected() === want && await h.count() === '1', `${await h.selected()} / ${await h.count()}`);
  }
  await page.mouse.move(1300, 300);
  await h.click(await h.spot('c'), 'Shift');
  await page.keyboard.press('Escape');
  await h.click(await h.spot('c'), 'Shift');
  await h.click(frame);
  check('a click into a file that is not selected ends the selection', await t.until(async () => await h.selected() === '') && await h.count() === '2', `${await h.selected()} / ${await h.count()}`);
  await page.mouse.move(1300, 300);
  await page.keyboard.down('Meta');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  const stuck = await page.locator('.surface.picking').count();
  await page.keyboard.up('Meta');
  check('a key let go in another window leaves nothing stuck', stuck === 0);

  // Plain clicks.
  await h.select('a', 'c');
  const boxes = (await t.boxIds()).length;
  const empty = await h.at(560, 640);
  await h.click(empty);
  check('a plain click on the canvas clears the selection and nothing else', await h.selected() === '' && (await t.boxIds()).length === boxes && await page.locator('.editor').count() === 0);
  await h.click(empty);
  check('…and the next one starts a text box', await page.locator('.editor').count() === 1);
  await page.keyboard.press('Escape');
  await h.select('a', 'b');
  await page.locator('.box[data-id="c"] .md').click();
  check('a click into another box clears the selection and edits it', await h.selected() === '' && await t.editorText() === 'Gamma');
  await page.keyboard.press('Escape');
  await h.select('a', 'c');
  await page.locator('.box[data-id="c"] .md').click();
  check('…and so does one into a selected box', await h.selected() === '' && await t.editorText() === 'Gamma');
  await page.keyboard.press('Escape');
  await h.select('a', 'b', 'c');
  await t.drag(await h.at(560, 640), await h.at(500, 610));
  check('panning keeps the selection', await h.selected() === 'a b c', await h.selected());
  await page.evaluate(() => document.getElementById('scroller').scrollTo(0, 0));
  await page.locator('.box[data-id="b"]').hover();
  await page.locator('.box[data-id="b"] .box-handle').click();
  check('a click on a handle selects just that box', await h.selected() === 'b', await h.selected());
  await page.locator('.box[data-id="c"] .box-handle').focus();
  await page.keyboard.press('Space');
  check('Space on a handle adds its box', await h.selected() === 'b c', await h.selected());
  await page.keyboard.press('Escape');

  // Selecting text and letting go outside the box is not a click on the canvas.
  const word = await h.middle('.box[data-id="a"] h1');
  await t.drag(word, { x: word.x, y: word.y + 190 });
  check('selecting text in a box and letting go on the canvas starts no text box',
    (await t.boxIds()).length === boxes && await page.locator('.editor').count() === 0 && await page.evaluate(() => !document.getSelection().isCollapsed), String((await t.boxIds()).length - boxes));
  await page.evaluate(() => document.getSelection().removeAllRanges());
  await page.locator('.box[data-id="c"] .md').click();
  const ed = await h.middle('.editor');
  await t.drag(ed, { x: ed.x, y: ed.y + 160 });
  check('dragging out of the editor leaves it open', await t.editorText() === 'Gamma' && (await t.boxIds()).length === boxes, String((await t.boxIds()).length - boxes));
  await page.keyboard.press('Escape');
  check('after all this the page reads as it did', await h.text() === BOARD);
}

// ---------- moving a selection ----------
async function moving(t) {
  const { page, check } = t;
  const h = tools(t);
  await t.open('Move');
  const start = await h.where('a', 'b', 'c', 'd', 'e');
  const movedBy = async (dx, dy, ...moved) => {
    const now = await h.where('a', 'b', 'c', 'd', 'e');
    return Object.keys(now).every((id) => now[id].x - start[id].x === (moved.includes(id) ? dx : 0) && now[id].y - start[id].y === (moved.includes(id) ? dy : 0))
      || JSON.stringify(now);
  };
  await h.select('a', 'b', 'd');
  await t.dragBox('b', 50, 40);
  check('dragging one handle moves every selected box, and only those', await movedBy(50, 40, 'a', 'b', 'd') === true, await movedBy(50, 40, 'a', 'b', 'd'));
  check('…and they stay selected', await h.selected() === 'a b d');
  const text = await h.middle('.box[data-id="a"] h1');
  await t.drag(text, { x: text.x + 30, y: text.y + 10 });
  check('dragging the text of one moves them too', await movedBy(80, 50, 'a', 'b', 'd') === true && await page.locator('.editor').count() === 0, await movedBy(80, 50, 'a', 'b', 'd'));
  const embed = await h.middle('.box[data-id="d"]');
  await t.drag(embed, { x: embed.x - 30, y: embed.y + 20 });
  check('…or the middle of an embedded file', await movedBy(50, 70, 'a', 'b', 'd') === true && await h.count() === '0', await movedBy(50, 70, 'a', 'b', 'd'));
  const url = page.url();
  const link = await h.middle('.box[data-id="a"] a');
  await t.drag(link, { x: link.x + 20, y: link.y }, { steps: 2 });
  check('…or a link, which is not followed', await movedBy(70, 70, 'a', 'b', 'd') === true && page.url() === url && page.context().pages().length === 1, await movedBy(70, 70, 'a', 'b', 'd'));
  // One single move from press to release, as a quick flick can come in.
  await t.drag(text, { x: text.x + 300, y: text.y + 10 }, { steps: 1 });
  check('…and a quick flick counts in full', await movedBy(370, 80, 'a', 'b', 'd') === true, await movedBy(370, 80, 'a', 'b', 'd'));
  await t.dragBox('a', -2000, -2000);
  const now = await h.where('a', 'b', 'd');
  check('at the edge of the canvas they stop together', now.a.x === 0 && now.b.x - now.a.x === start.b.x - start.a.x && now.d.y - now.a.y === start.d.y - start.a.y, JSON.stringify(now));
  check('their new places are in the file', await t.until(() => Object.entries(now).every(([id, b]) => t.read('Move').includes(`id=${id} x=${b.x} y=${b.y} `))), t.read('Move'));
  await h.select('a', 'b');
  const c = await t.box('c');
  await t.dragBox('c', 30, 30);
  check('a box that is not selected moves alone', (await t.box('c')).x === c.x + 30 && (await t.box('a')).x === now.a.x && await h.selected() === 'a b');
  await h.key('Meta+z', 7);
  check('undoing every move puts all of them back', await h.text() === BOARD && await h.file('Move', BOARD), await h.text());
}

// ---------- keys ----------
async function keys(t) {
  const { page, check } = t;
  const h = tools(t);
  await t.open('Keys');
  const start = await h.where('a', 'c');
  await h.select('a', 'c');
  await h.key('ArrowRight', 2);
  await h.key('ArrowDown');
  await h.key('Shift+ArrowLeft');
  let now = await h.where('a', 'c');
  check('arrow keys move the selection by 15, with Shift by 1', now.a.x - start.a.x === 29 && now.a.y - start.a.y === 15 && now.c.x - start.c.x === 29 && now.c.y - start.c.y === 15, JSON.stringify(now));
  await h.key('Meta+z');
  check('…and one undo takes back the whole run of them', await h.text() === BOARD, await h.text());

  await page.evaluate(() => document.getElementById('scroller').scrollTo(0, 0));
  await h.key('ArrowDown', 60);
  const a = await page.locator('.box[data-id="a"]').boundingBox();
  check('…the canvas follows when they leave the view', a.y > 0 && a.y + a.height < 900, JSON.stringify(a));
  await h.key('Meta+z');

  for (const key of ['Delete', 'Backspace']) {
    await h.select('a', 'c');
    await h.key(key);
    check(`${key} removes them`, (await t.boxIds()).sort().join(' ') === 'b d e' && await h.selected() === '' && await page.locator('#toast').innerText().then((s) => s.includes('2 boxes deleted.')), await page.locator('#toast').innerText());
    await page.locator('#toast button').click();
    check('…and one click on Undo brings them back, in their old places in the file', await h.text() === BOARD, await h.text());
  }

  for (const key of ['Meta+d', 'Control+d']) {
    await h.select('b', 'e');
    await h.key(key);
    const copies = (await h.selected()).split(' ');
    const [b, e] = await Promise.all(['b', 'e'].map((id) => t.box(id)));
    const at = await Promise.all(copies.map((id) => t.box(id)));
    check(`${key} duplicates them and selects the copies`, copies.length === 2 && !copies.includes('b') && [b, e].every((o) => at.some((n) => n.x === o.x + 24 && n.y === o.y + 24)), JSON.stringify(at));
    await h.key('ArrowDown');
    check('…so that the arrow keys move those', (await t.box('b')).y === b.y && (await t.box(copies[0])).y !== at[0].y);
    await h.key('Meta+z', 2);
    check('…and undo removes them', await h.text() === BOARD);
  }

  for (const key of ['Meta+a', 'Control+a']) {
    await page.keyboard.press('Escape');
    await h.key(key);
    check(`${key} selects everything on the page`, await h.selected() === 'a b c d e', await h.selected());
  }
  await h.key('Escape');
  check('Escape clears it', await h.selected() === '');
  await h.select('c');
  await h.key('Enter');
  check('Enter edits the one selected text box', await t.editorText() === 'Gamma' && await h.selected() === '');
  await page.keyboard.press('Escape');
  await h.select('a', 'c');
  await h.key('Enter');
  check('…but not two', await page.locator('.editor').count() === 0 && await h.selected() === 'a c');

  // The same keys mean something else while typing.
  const all = ['ArrowLeft', 'Backspace', 'Delete', 'Enter', 'Meta+d', 'Meta+a', 'Escape'];
  await page.locator('#page-filter').click();
  for (const key of all) await h.key(key);
  check('in the filter field they leave the boxes alone', await h.text() === BOARD && await h.selected() === 'a c', await h.selected());
  await page.locator('#page-title').click();
  for (const key of ['ArrowLeft', 'Delete', 'Meta+a', 'ArrowRight']) await h.key(key);
  await page.keyboard.press('Escape');
  check('…and in the page title', await h.text() === BOARD && await h.selected() === 'a c');
  await page.locator('#open-settings').click();
  for (const key of all.slice(0, 6)) if (key !== 'Enter') await h.key(key);
  check('…and in a dialog', await h.text() === BOARD && await h.selected() === 'a c');
  await page.keyboard.press('Escape');
  await page.locator('.page-link').first().focus();
  for (const key of ['Backspace', 'ArrowLeft', 'Meta+d', 'Delete']) await h.key(key);
  check('…and in the sidebar', await h.text() === BOARD && await h.selected() === 'a c', await h.selected());
  await page.locator('#confirm').waitFor(); // Delete asks whether to delete that page
  await page.keyboard.press('Escape');
  await h.key('Meta+a');
  check('…except the one that selects everything', await h.selected() === 'a b c d e', await h.selected());
  await page.locator('.box[data-id="c"] .md').click();
  await page.keyboard.press('Meta+a');
  await page.keyboard.press('Backspace');
  check('in the editor they are for the text', await t.editorText() === '' && (await t.boxIds()).length === 5 && await h.selected() === '');
  await page.keyboard.type('Gamma');
  await page.keyboard.press('Escape');
  check('…which is as it was', await h.text() === BOARD, await h.text());

  // With the focus on a handle, the keys are for that box, unless it is part of the selection.
  await h.select('a', 'b');
  await page.locator('.box[data-id="c"] .box-handle').focus();
  await h.key('ArrowDown');
  now = await h.where('a', 'c');
  check('the handle of another box still moves that one', now.c.y === start.c.y + 15 && now.a.y === start.a.y);
  await page.locator('.box[data-id="a"] .box-handle').focus();
  await h.key('ArrowDown');
  now = await h.where('a', 'b');
  check('…the handle of a selected one moves them all', now.a.y === start.a.y + 15 && now.b.y === 95);
  await h.key('Meta+z', 2);
}

// ---------- the bar ----------
async function theBar(t) {
  const { page, check } = t;
  const h = tools(t);
  await t.open('Bar');
  // What other modules offer is tested with offers of our own.
  await page.evaluate(async () => {
    const { selectionParts } = await import('/js/boxes.js');
    window.parts = selectionParts.splice(0);
    selectionParts.push((ids) => { window.askedFor = ids; return window.offer || []; });
  });
  const view = await h.rect('#scroller');
  const inView = (b) => b.x >= view.x && b.y >= view.y && b.x + b.w <= view.x + view.w && b.y + b.h <= view.y + view.h;
  const covers = async (b) => {
    for (const id of (await h.selected()).split(' ')) {
      const r = await h.rect(t.boxSel(id));
      if (b.x < r.x + r.w && b.x + b.w > r.x && b.y < r.y + r.h && b.y + b.h > r.y) return id;
    }
    return '';
  };
  await h.select('b');
  check('one selected box has no bar', await h.bar() === null);
  await h.select('b', 'c');
  const bar = await h.bar();
  check('two have one: how many, Duplicate and Delete', bar?.text === '2 selected Duplicate Delete', bar?.text);
  check('…in view and not on top of them', inView(bar) && await covers(bar) === '', JSON.stringify(bar));
  check('…and the focus is still on the canvas', await page.evaluate(() => document.activeElement.id) === 'scroller');
  await t.shot('bar');

  await h.key('Meta+a');
  const all = await h.bar();
  check('with everything selected it finds a free spot', inView(all) && await covers(all) === '', `${JSON.stringify(all)} over ${await covers(all)}`);
  for (const label of ['50%', '200%']) {
    await h.zoomTo(label);
    const zoomed = await t.until(async () => { const b = await h.bar(); return b && inView(b) ? b : false; });
    check(`at ${label} it has the same size, and is in view`, zoomed && zoomed.w === all.w && zoomed.h === all.h, JSON.stringify({ all, zoomed }));
    await t.shot(`bar-${label.slice(0, -1)}`);
  }
  await h.zoomTo('100%');
  await page.evaluate(() => document.getElementById('scroller').scrollTo(300, 420));
  check('scrolled half away, it stays in view', await t.until(async () => inView(await h.bar())), JSON.stringify(await h.bar()));
  await page.evaluate(() => document.getElementById('scroller').scrollTo(0, 0));

  await h.select('b', 'c');
  let hidden;
  await t.drag(await h.spot('c'), await h.at(800, 300), { hold: async () => { hidden = await h.bar(); } });
  check('it is out of the way during a drag, and there again after it', hidden === null && await t.until(async () => { const b = await h.bar(); return b && await covers(b) === ''; }));
  await h.key('Meta+z');

  await page.locator('.selection-bar button', { hasText: 'Duplicate' }).click();
  check('its Duplicate works', (await t.boxIds()).length === 7 && (await h.selected()).split(' ').length === 2 && await page.evaluate(() => document.activeElement.id) === 'scroller');
  await page.locator('.selection-bar button', { hasText: 'Delete' }).click();
  check('…and its Delete', await h.text() === BOARD && await h.bar() === null, await h.text());

  // What other modules offer: one or two plain things are buttons, anything else is a menu.
  await page.evaluate(() => { window.offer = [{ label: 'Group', action: () => { window.did = 'group'; } }]; });
  await h.select('b', 'c');
  check('something another module offers is a button', (await h.bar()).text === '2 selected Group Duplicate Delete' && await page.evaluate(() => window.askedFor.join()) === 'b,c', (await h.bar()).text);
  await page.locator('.selection-bar button', { hasText: 'Group' }).click();
  check('…that does it', await page.evaluate(() => window.did) === 'group');
  await page.evaluate(() => {
    window.offer = ['Left', 'Middle', 'Right'].map((label) => ({ label: `Align ${label.toLowerCase()}`, action: () => { window.did = label; } }));
  });
  await h.select('b', 'c');
  check('several go into a menu', (await h.bar()).text === '2 selected Duplicate Delete' && await page.locator('.selection-bar .menu-trigger').count() === 1, (await h.bar()).text);
  await page.locator('.selection-bar .menu-trigger').click();
  await t.shot('bar-menu');
  const listed = await page.locator('.selection-bar .menu-pop button').allInnerTexts();
  await t.choose('Align middle');
  check('…with all of them in it', listed.join() === 'Align left,Align middle,Align right' && await page.evaluate(() => window.did) === 'Middle' && await h.selected() === 'b c', listed.join());
  await page.evaluate(() => { window.offer = [{ label: 'Group', action: () => {} }, { label: 'Fancy', action: () => {}, hint: 'kept as it is' }]; });
  await h.select('b', 'c');
  await page.locator('.selection-bar .menu-trigger').click();
  check('…and anything out of the ordinary always does', (await page.locator('.selection-bar .menu-pop button').allInnerTexts()).join() === 'Fancy' && (await h.bar()).text.includes('Group'));
  await page.keyboard.press('Escape');
  check('Escape closes the menu first, and keeps the selection', await page.locator('.menu-pop:popover-open').count() === 0 && await h.selected() === 'b c');
  await page.evaluate(async () => {
    const { selectionParts } = await import('/js/boxes.js');
    window.offer = null;
    selectionParts.splice(0, Infinity, ...window.parts);
  });

  await t.open('Dense');
  await h.key('Meta+a');
  check('on a page full of boxes it is still in view', inView(await h.bar()), JSON.stringify(await h.bar()));
  await t.shot('bar-dense');
  await page.keyboard.press('Escape');
}

// ---------- copy, cut and paste ----------
async function clipboard(t) {
  const { page, check } = t;
  const h = tools(t);
  const clip = () => page.evaluate(() => navigator.clipboard.readText());
  const setClip = (text) => page.evaluate((text) => navigator.clipboard.writeText(text), text);
  await t.open('Copy');
  await h.select('b', 'd', 'e');
  await h.key('ControlOrMeta+c');
  const copied = await clip();
  check('copying puts the boxes on the clipboard as the page file has them', copied === pageOf(
    ['id=b x=360 y=80 w=260', '- [ ] one\n- [ ] two'],
    ['id=d x=60 y=360 w=400 h=240 type=html', '![[assets/counter.html]]'],
    ['id=e x=660 y=360 w=260 color=blue border=dashed', 'Echo'],
  ), copied);
  check('…and changes nothing', await h.text() === BOARD && await h.selected() === 'b d e');

  await t.open('Empty');
  const point = await h.at(200, 120);
  await page.mouse.move(point.x, point.y);
  await h.key('ControlOrMeta+v');
  const pasted = await page.evaluate(() => [...document.querySelectorAll('.box')].map((b) => ({ id: b.dataset.id, x: parseFloat(b.style.left), y: parseFloat(b.style.top), html: b.className.includes('box-html') })));
  const find = (x, y) => pasted.find((b) => b.x === x && b.y === y);
  const corner = { x: Math.min(...pasted.map((b) => b.x)), y: Math.min(...pasted.map((b) => b.y)) };
  check('pasting on another page adds them at the pointer, with new names and the layout kept',
    pasted.length === 3 && near(corner.x, 200, 16) && near(corner.y, 120, 16) && !pasted.some((b) => ['b', 'd', 'e'].includes(b.id))
    && find(corner.x + 300, corner.y) && find(corner.x, corner.y + 280)?.html && find(corner.x + 600, corner.y + 280), JSON.stringify(pasted));
  check('…selected, and with their edges', (await h.selected()).split(' ').length === 3 && /color=blue border=dashed/.test(await h.text()));
  await h.key('ControlOrMeta+v');
  const places = await page.evaluate(() => [...document.querySelectorAll('.box')].map((b) => `${b.style.left} ${b.style.top}`));
  check('a second paste does not hide the first', places.length === 6 && new Set(places).size === 6, places.join(' | '));
  await h.key('Meta+z', 2);
  check('undo removes one paste at a time', (await t.boxIds()).length === 0);

  // A click on the spot has opened an empty editor there: the boxes take its place.
  await page.mouse.click(point.x, point.y);
  await h.key('ControlOrMeta+v');
  check('pasted into a fresh, empty text box, they take its place', (await t.boxIds()).length === 3 && await page.locator('.editor').count() === 0, String((await t.boxIds()).length));
  await h.key('Meta+z');
  await page.mouse.click(point.x, point.y);
  await page.keyboard.type('Note: ');
  await h.key('ControlOrMeta+v');
  check('pasted into a text, they are text', (await t.editorText()).startsWith('Note: <!-- box id=b '), await t.editorText());
  await page.keyboard.press('Escape');
  await h.key('Meta+z');

  // Cut, on a page with the same boxes.
  await t.open('Copy');
  await h.select('a', 'c');
  await h.key('ControlOrMeta+x');
  check('cutting takes them away', (await t.boxIds()).sort().join(' ') === 'b d e' && (await clip()).startsWith('<!-- box id=a ') && /2 boxes cut/.test(await page.locator('#toast').innerText()));
  await h.key('ControlOrMeta+v');
  check('…and pasting puts them back on the page', (await t.boxIds()).length === 5 && (await h.text()).includes('# Alpha'));
  await h.key('Meta+z', 2);
  check('…and undo gives back the very page', await h.text() === BOARD, await h.text());

  // Text that only looks like it is text.
  await t.open('Empty');
  for (const look of ['<!-- box of chocolates -->\nMilk', '<!-- box id=q -->\nNo place', 'Intro\n\n<!-- box id=q x=10 y=40 w=300 -->\nLater on', '<!-- box id=q x=10 y=40 w=300\nnot closed']) {
    await setClip(look);
    await page.mouse.move(point.x, point.y);
    await h.key('ControlOrMeta+v');
    await page.locator('.box .md').first().waitFor();
    const read = await page.evaluate(async () => (await import('/js/core.js')).state.boxes.values().next().value.box.text);
    check(`"${look.split('\n')[0].slice(0, 28)}…" is pasted as a text`, (await t.boxIds()).length === 1 && read === look, read);
    await h.key('Meta+z');
  }
  // Text selected in a box is copied as text.
  await t.open('Copy');
  await h.select('b');
  await page.evaluate(() => document.getSelection().selectAllChildren(document.querySelector('.box[data-id="c"] .md')));
  await h.key('ControlOrMeta+c');
  check('selected text is copied as text', (await clip()).trim() === 'Gamma', await clip());
  await page.keyboard.press('Escape');
}

// ---------- groups ----------
async function groups(t) {
  const page = await t.newPage();
  if (!hasGroups) await page.route('**/js/groups.js', (r) => r.fulfill({ contentType: 'text/javascript', body: GROUP_STAND_IN }));
  const g = t.on(page);
  const h = tools(g);
  const check = (label, ...rest) => t.check(`${label}${hasGroups ? '' : ' (with a stand-in for groups.js)'}`, ...rest);
  h.file = (name, text) => t.until(() => t.read(name) === text);
  await g.open('Grouped');
  const header = `${g.boxSel('g')} .box-handle`;
  await page.locator(header).click();
  check('a click on a group\'s header selects the group', await h.selected() === 'g', await h.selected());
  const start = await h.where('g', 'm1', 'm2', 'out');
  await h.click(await h.spot('out'), 'Shift');
  await h.key('ArrowRight');
  let now = await h.where('g', 'm1', 'm2', 'out');
  check('…and what is in it moves along, once', Object.keys(now).every((id) => now[id].x === start[id].x + 15), JSON.stringify(now));
  await h.key('Meta+z');
  const member = await h.spot('m1');
  await g.drag(member, { x: member.x + 40, y: member.y + 30 });
  now = await h.where('g', 'm1', 'm2', 'out');
  check('…also when it is dragged by a box in it', Object.keys(now).every((id) => now[id].x === start[id].x + 40 && now[id].y === start[id].y + 30), JSON.stringify(now));
  await h.key('Meta+z');
  check('…and undo puts all of it back', await h.text() === GROUPED, await h.text());
  await page.keyboard.press('Escape');
  await page.locator(header).click();
  await h.click(await h.spot('m1'), 'Shift');
  check('Shift+click on a box in it leaves the others selected', await h.selected() === 'm2', await h.selected());
  await page.keyboard.press('Escape');

  // In the empty part of the frame the pointer goes through to the canvas.
  const from = await h.at(80, 300);
  await g.drag(from, await h.at(330, 175), { modifiers: ['Control'], hold: () => g.shot('in-a-group') });
  check('a rectangle that starts inside a frame selects the boxes in it', await h.selected() === 'm1', await h.selected());
  await page.keyboard.press('Escape');
  await g.drag(await h.at(30, 40), await h.at(720, 480), { modifiers: ['Shift'] });
  check('…one around the whole frame selects the group', await h.selected() === 'g', await h.selected());
  await h.key('ControlOrMeta+c');
  await page.evaluate(() => { document.getElementById('scroller').scrollTo(0, 400); });
  const point = await h.at(100, 700);
  await page.mouse.move(point.x, point.y);
  await h.key('ControlOrMeta+v');
  const text = await h.text();
  const copies = [...text.matchAll(/<!-- box id=(\S+) .*? -->/g)].map((m) => ({ id: m[1], group: /group=(\S+)/.exec(m[0])?.[1], isGroup: m[0].includes('type=group') })).slice(4);
  const frame = copies.find((b) => b.isGroup);
  check('a copied group brings its boxes, and they are in the copy', copies.length === 3 && frame && frame.id !== 'g' && copies.filter((b) => b.group === frame.id).length === 2, text);
  await h.key('Meta+z');
  await page.locator(header).click();
  await h.key('Meta+d');
  check('so does a duplicated one', (await g.boxIds()).length === 7 && (await h.selected()).split(' ').length === 1, await h.selected());
  await h.key('Meta+z');
  await page.locator(header).click();
  await h.key('Delete');
  check('deleting a group deletes what is in it', (await g.boxIds()).join() === 'out' && /2 boxes/.test(await page.locator('#toast').innerText()), await page.locator('#toast').innerText());
  await h.key('Meta+z');
  check('…and undo brings back both', await h.text() === GROUPED && await h.file('Grouped', GROUPED), await h.text());

  if (hasGroups) {
    for (const item of ['Collapse', 'Fit to its boxes', 'Ungroup']) {
      await page.locator(header).hover();
      await page.locator(`${g.boxSel('g')} .menu-trigger`).first().click();
      await g.choose(item);
      const result = await thereAndBack(h, GROUPED);
      check(`${item}: one undo takes it back, one redo does it again`, result === 'fine', result);
    }
    await page.keyboard.press('Escape');
    await h.click(await h.spot('m1'), 'Shift');
    await h.click(await h.spot('out'), 'Shift');
    await page.locator(`${g.boxSel('g')} .group-fold`).focus();
    await page.keyboard.press('Enter');
    check('a box that its group hides is no longer selected', await h.selected() === 'out', await h.selected());
    await h.key('Meta+z');

    await g.open('Cramped');
    await page.locator(`${g.boxSel('m1')} .md`).click();
    await page.keyboard.press('Meta+a');
    await page.keyboard.type('Short');
    await page.keyboard.press('Escape');
    const result = await thereAndBack(h, CRAMPED);
    check('undo leaves a frame as it was, also when that makes a note in it taller', result === 'fine', result);
  }
  await page.context().close();
}

/** Undo the last change, do it again and undo it: 'fine' if the page is as it should be each time. */
async function thereAndBack(h, start) {
  const after = await h.settled();
  const seen = [];
  for (const key of ['Meta+z', 'Shift+Meta+z', 'Control+z']) { await h.key(key); seen.push(await h.settled()); }
  if (after === start) return 'nothing had changed';
  return seen[0] === start && seen[1] === after && seen[2] === start ? 'fine' : JSON.stringify({ after, seen }, null, 1);
}

// ---------- undo and redo ----------
async function steps(t) {
  const { page, check } = t;
  const h = tools(t);
  await t.open('Steps');
  check('on a page just opened there is nothing to undo', JSON.stringify(await h.undoable()) === '{"undo":false,"redo":false}');
  await page.locator('.box[data-id="d"] iframe').click();
  await t.until(async () => await h.count() === '1');
  await page.mouse.move(1300, 800);

  const kinds = {
    Move: () => t.dragBox('c', 40, 60),
    'Move with the arrow keys': async () => { await page.locator('.box[data-id="c"] .box-handle').focus(); await h.key('ArrowDown', 3); },
    Resize: async () => {
      await page.locator('.box[data-id="c"]').hover();
      const grip = await h.middle('.box[data-id="c"] .box-resize');
      await t.drag(grip, { x: grip.x + 80, y: grip.y });
    },
    Add: async () => {
      await h.click(await h.at(560, 560));
      await page.keyboard.type('New note');
      await page.keyboard.press('Escape');
    },
    Typing: async () => {
      await page.locator('.box[data-id="c"] .md').click();
      await page.keyboard.type(' and\n\nmore ');
      await page.keyboard.press('Escape');
    },
    'Typing a box empty': async () => {
      await page.locator('.box[data-id="c"] .md').click();
      await page.keyboard.press('Meta+a');
      await page.keyboard.press('Backspace');
      await page.keyboard.press('Escape');
    },
    Delete: () => t.boxMenu('c', 'Delete'),
    Duplicate: () => t.boxMenu('b', 'Duplicate'),
    Tick: () => page.locator('.box[data-id="b"] input').first().click(),
    Zoom: () => t.boxMenu('d', 'Zoom in'),
    Paste: async () => {
      await page.evaluate(() => navigator.clipboard.writeText('Pasted **text**'));
      await page.mouse.move(850, 700);
      await h.key('ControlOrMeta+v');
    },
    'Add files': async () => {
      await page.locator('#file-input').setInputFiles({ name: 'list.txt', mimeType: 'text/plain', buffer: Buffer.from('From a file') });
      await t.until(async () => (await t.boxIds()).length === 6);
    },
  };
  if (hasEdges) kinds.Edge = async () => { await h.select('b', 'c'); await h.key('Meta+Shift+e'); };
  if (hasGroups) kinds.Group = async () => { await h.select('b', 'c'); await h.key('Meta+g'); await page.keyboard.press('Escape'); };
  if (hasAlign) {
    kinds.Align = async () => {
      await h.select('b', 'e');
      await page.locator('.selection-bar .menu-trigger').click();
      await t.choose('Left');
    };
  }
  for (const [name, act] of Object.entries(kinds)) {
    await act();
    const result = await thereAndBack(h, BOARD);
    check(`${name}: one undo takes it back, one redo does it again`, result === 'fine', result);
  }
  await page.locator('#file-input').setInputFiles({ name: 'list.txt', mimeType: 'text/plain', buffer: Buffer.from('From a file') });
  await t.until(async () => (await t.boxIds()).length === 6);
  await h.key('Meta+z');
  await h.key('Control+y');
  check('Ctrl+Y is redo too', (await h.text()).includes('From a file'));
  await h.key('Meta+z');
  check('the file is back to what it was as well', await h.file('Steps', BOARD), t.read('Steps'));
  check('through all this an embedded file kept running', await h.count() === '1', await h.count());

  // What was undone is announced, lights up, and comes into view.
  const dark = () => t.until(async () => await page.locator('.box.undone').count() === 0);
  await dark(); // the boxes from before
  await t.dragBox('c', 30, 0);
  await h.key('Meta+z');
  check('it says what was undone', await h.live(/Undid move/) !== false, await page.locator('#live').textContent());
  const lit = await page.evaluate(() => [...document.querySelectorAll('.box.undone')].map((b) => b.dataset.id).join(' '));
  check('…and the box lights up, for a moment', lit === 'c' && await dark(), lit);
  await h.key('Shift+Meta+z');
  check('…and what was redone', await h.live(/Redid move/) !== false);
  await page.evaluate(() => document.getElementById('scroller').scrollTo(0, 1400));
  await h.key('Meta+z');
  const c = await page.locator('.box[data-id="c"]').boundingBox();
  check('a box out of view is brought into it', c.y > 50 && c.y + c.height < 900, JSON.stringify(c));
  await page.evaluate(() => document.getElementById('scroller').scrollTo(0, 0));

  // A group grows by itself, a moment after a note in it did. That is no step of its own.
  await t.dragBox('c', 30, 0);
  await page.evaluate(async () => {
    const { emit, state } = await import('/js/core.js');
    state.boxes.get('e').box.w = 300;
    emit('adjust');
  });
  const result = await thereAndBack(h, BOARD);
  check('what the page changes by itself is undone and redone with the step before it', result === 'fine' && !(await h.undoable()).undo, result);

  // In the editor the keys are for the text there; closed, all of the typing is one step.
  await page.locator('.box[data-id="c"] .md').click();
  await page.keyboard.type(' one');
  await h.key('Meta+z');
  check('in the editor undo is for the text', await page.locator('.editor').count() === 1 && !(await t.editorText()).includes('one'), await t.editorText());
  await page.keyboard.type(' two');
  await page.keyboard.type(' three');
  const first = await t.editorText();
  await page.keyboard.press('Escape');
  await page.locator('.box[data-id="c"] .md').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' four');
  await page.keyboard.press('Escape');
  const twice = await h.text();
  await h.key('Meta+z');
  const once = await h.text();
  await h.key('Meta+z');
  check('each time a text box was open is one step', twice.includes(`${first} four\n`) && once.includes(`${first}\n`) && !once.includes('four') && await h.text() === BOARD, `${once}\n---\n${await h.text()}`);
  await page.locator('#page-filter').fill('abc');
  await page.keyboard.press('Meta+z');
  check('in a field the keys are for the field', await h.text() === BOARD && (await h.undoable()).redo);
  await page.locator('#page-filter').fill('');

  // The buttons.
  await t.dragBox('e', 20, 20);
  const moved = await h.text();
  const undo = page.locator('#undo');
  check('the Undo button says what it would undo', await undo.getAttribute('title') === `Undo move (${CMD}+Z)` && await undo.isEnabled() && await page.locator('#redo').isDisabled(), await undo.getAttribute('title'));
  await undo.click();
  const back = await h.text();
  check('…and does it', back === BOARD && await undo.isDisabled() && await page.locator('#redo').getAttribute('title') === `Redo move (Shift+${CMD}+Z)`);
  await page.locator('#redo').click();
  check('the Redo button does it again', await h.text() === moved);
  await undo.click();
  await t.dragBox('c', 0, 50);
  check('a new change ends redo', await page.locator('#redo').isDisabled());
  await undo.focus();
  await page.keyboard.press('Enter');
  check('used with the keyboard, the buttons pass on the focus', await page.evaluate(() => document.activeElement.id) === 'redo' && await h.text() === BOARD);

  // A keyboard set to another alphabet sends its own letters.
  await t.dragBox('c', 0, 50);
  await page.evaluate(() => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ㅋ', code: 'KeyZ', metaKey: true, bubbles: true, cancelable: true })));
  check('the keys work with a Korean keyboard too', await h.text() === BOARD);
  await t.shot('undo-buttons');
}

// ---------- the Undo in the message, and the history ----------
async function toastAndHistory(t) {
  const { page, check } = t;
  const h = tools(t);
  const offer = page.locator('#toast button', { hasText: 'Undo' });
  const without = (...ids) => h.text().then((text) => ids.every((id) => !text.includes(`id=${id} `)));
  await t.open('Toast');
  await t.boxMenu('b', 'Delete');
  await h.key('Meta+z');
  check('a deletion undone with the keys takes back its offer', await h.text() === BOARD && await page.locator('#toast').isHidden());
  await h.key('Shift+Meta+z');
  check('…and can be redone', await without('b'));
  await h.key('Meta+z');

  await t.boxMenu('b', 'Delete');
  await offer.click();
  check('Undo in the message takes it back', await h.text() === BOARD);
  await h.key('Meta+z');
  check('…after which there is nothing more to undo', await h.text() === BOARD && !(await h.undoable()).undo);
  await h.key('Shift+Meta+z');
  check('…and redo deletes again', await without('b') && (await t.boxIds()).length === 4);
  await h.key('Meta+z');

  // Something else happened before the click.
  await t.boxMenu('b', 'Delete');
  await t.dragBox('c', 40, 0);
  await offer.click();
  const both = await h.text();
  check('with another change after it, only the deletion is taken back', both === BOARD.replace('id=c x=660', 'id=c x=700'), both);
  await h.key('Meta+z');
  check('…and that can be undone too', await without('b') && (await t.boxIds()).length === 4);
  await h.key('Meta+z', 2);
  check('…and the rest, in order, without losing or doubling a box', await h.text() === BOARD, await h.text());
  await h.key('Shift+Meta+z', 3);
  check('…and all of it redone', await h.text() === both, await h.text());
  await h.key('Meta+z', 3);

  await t.boxMenu('b', 'Delete');
  await h.key('Meta+z');
  await t.boxMenu('e', 'Delete');
  await offer.click();
  check('an offer is for its own deletion only', await h.text() === BOARD);
}

// ---------- other pages, other editors ----------
async function otherPages(t) {
  const { page, check } = t;
  const h = tools(t);
  await t.open('Away');
  await t.dragBox('c', 40, 0);
  await t.dragBox('e', 0, 40);
  const moved = await h.text();
  await t.open('Other');
  check('each page has its own steps', !(await h.undoable()).undo);
  const other = await h.text();
  await t.boxMenu((await t.boxIds())[0], 'Delete');
  const offer = page.locator('#toast button', { hasText: 'Undo' });
  const offered = await offer.isVisible();
  await t.open('Away');
  check('the offer to undo a deletion goes when its page is left', offered && await offer.isHidden());
  await page.evaluate(async () => (await import('/js/core.js')).toast('Something else', { label: 'Undo', run: () => {} }));
  await t.open('Other');
  check('…any other message stays', await offer.isVisible());
  await h.key('Meta+z');
  check('…and the deletion can still be undone there', other.includes('Another page.') && await h.text() === other, await h.text());
  await t.open('Away');
  check('coming back to a page, its steps are still there', await h.text() === moved && (await h.undoable()).undo);
  await h.key('Meta+z', 2);
  check('…and undo what was done before', await h.text() === BOARD, await h.text());
  await h.key('Shift+Meta+z', 2);
  await t.until(() => t.read('Away') === moved);

  await page.locator('#page-title').fill('Renamed');
  await page.keyboard.press('Enter');
  await t.until(() => page.evaluate(() => document.title.startsWith('Renamed') && location.hash.endsWith('/Renamed')));
  await t.open('Other');
  await t.open('Renamed');
  await h.key('Meta+z', 2);
  check('…also under a new name', await h.text() === BOARD, await h.text());
  await h.key('Shift+Meta+z', 2);
  await t.until(() => t.read('Renamed') === moved);

  await t.open('Other');
  const changed = moved.replace('Gamma', 'Gamma, changed by hand');
  t.write('Renamed', changed);
  await t.open('Renamed');
  check('…also if the file was changed meanwhile', await t.until(async () => await h.text() === changed) && (await h.undoable()).undo);
  await h.key('Meta+z', 2);
  const both = BOARD.replace('Gamma', 'Gamma, changed by hand');
  check('…and that change stays', await h.text() === both && await h.file('Renamed', both), await h.text());
  await t.open('Other');
  t.write('Renamed', '<!-- box id=z x=80 y=80 w=300 -->\nAnother page by that name\n');
  await t.open('Renamed');
  check('but not if it is another page altogether', await t.until(async () => (await h.text()).includes('by that name')) && !(await h.undoable()).undo);

  // Another editor changes the page that is open.
  await t.open('Outside');
  await page.locator('.box[data-id="d"] iframe').click();
  await t.until(async () => await h.count() === '1');
  await page.mouse.move(1300, 800);
  await t.dragBox('c', 40, 0);
  const mine = BOARD.replace('id=c x=660', 'id=c x=700');
  await h.file('Outside', mine);
  const theirs = mine.replace('Echo', 'Echo, from my phone');
  t.write('Outside', theirs);
  await t.until(async () => await h.text() === theirs);
  await h.key('Meta+z', 3);
  const onlyTheirs = BOARD.replace('Echo', 'Echo, from my phone');
  check('a change made elsewhere cannot be undone by accident, only what was done here', await h.text() === onlyTheirs && !(await h.undoable()).undo && await h.count() === '1', await h.text());
  await h.key('Shift+Meta+z', 3);
  check('…and that can be redone', await h.text() === theirs && !(await h.undoable()).redo && await h.count() === '1', await h.text());
  await t.dragBox('a', 30, 0);
  await h.key('Meta+z');
  check('…and what is done after it can be undone', await h.text() === theirs && await h.file('Outside', theirs), await h.text());
  await h.key('Shift+Meta+z');
  check('…and redone', (await h.text()) === theirs.replace('id=a x=60', 'id=a x=90'));

  // With the offer of a deletion on screen when the change comes in.
  await t.boxMenu('b', 'Delete');
  await t.until(() => !t.read('Outside').includes('id=b '));
  const later = t.read('Outside').replace('from my phone', 'from my laptop');
  t.write('Outside', later);
  await t.until(async () => (await h.text()) === later);
  await page.locator('#toast button', { hasText: 'Undo' }).click();
  const brought = await h.text();
  check('the message can still bring back the box, and keeps their change', brought.includes('from my laptop') && brought.includes('id=b ') && (await t.boxIds()).length === 5, brought);
}

// ---------- a long sequence ----------
function randomFrom(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6D2B79F5) | 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  return { int: (n) => Math.floor(next() * n), pick: (list) => list[Math.floor(next() * list.length)] };
}

async function atRandom(t) {
  const { page, check } = t;
  const h = tools(t);
  const seed = Number(process.env.SEED) || 20260712;
  const r = randomFrom(seed);
  await t.open('Random');
  await page.evaluate(() => document.getElementById('scroller').scrollTo(0, 0));
  // Boxes that can be reached without scrolling.
  const reachable = () => page.evaluate(() => [...document.querySelectorAll('.box')].filter((b) => {
    const { left, top, right, bottom } = b.getBoundingClientRect();
    return left > 255 && top > 95 && right < 1390 && bottom < 890;
  }).map((b) => ({ id: b.dataset.id, type: /box-(html|group)/.exec(b.className)?.[1] || 'text', tasks: b.querySelectorAll('.md input').length })));
  const pull = async (id, part, dx, dy) => {
    await page.locator(t.boxSel(id)).hover({ force: true });
    const el = page.locator(`${t.boxSel(id)} ${part}`).first();
    if (!await el.isVisible()) return;
    const p = await h.middle(`${t.boxSel(id)} ${part}`);
    await t.drag(p, { x: p.x + dx, y: p.y + dy }, { steps: 3 });
  };
  const states = [BOARD]; // the page after each change
  const note = async () => {
    const now = await h.settled();
    if (now === states.at(-1)) return false;
    states.push(now);
    return true;
  };
  // Pressed one by one: with a pause in between (on a busy machine), each can be a step.
  const press = async (key, times) => { for (let i = 0; i < times; i++) { await h.key(key); await note(); } };
  const over = () => page.mouse.move(300 + r.int(700), 150 + r.int(500));
  const acts = {
    move: ({ id }) => pull(id, '.box-handle', r.int(300) - 150, r.int(300) - 150),
    nudge: async ({ id }) => { await page.locator(`${t.boxSel(id)} .box-handle`).focus(); await press(r.pick(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Shift+ArrowUp']), 1 + r.int(4)); },
    resize: ({ id }) => pull(id, '.box-resize', r.int(160) - 80, r.int(80) - 40),
    write: async () => {
      await page.keyboard.press('Escape');
      await page.locator('#add-text').click();
      await page.keyboard.type(r.pick(['Plain', '# Title', '- [ ] task\nnext', 'Ends with lines\n\n', '<!-- box of notes -->', '   ']));
      await page.keyboard.press('Escape');
    },
    edit: async ({ id, type }) => {
      if (type !== 'text') return;
      await page.locator(`${t.boxSel(id)} .md`).focus();
      await page.keyboard.press('Enter');
      await page.keyboard.type(r.pick([' more', '\n\nparagraph', ' é ü 漢字', '\n- [x] done']));
      await page.keyboard.press('Escape');
    },
    empty: async ({ id, type }) => {
      if (type !== 'text') return;
      await page.locator(`${t.boxSel(id)} .md`).focus();
      await page.keyboard.press('Enter');
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.press('Backspace');
      if (r.int(2)) await page.keyboard.type('Refilled');
      await page.keyboard.press('Escape');
    },
    tick: async ({ id, tasks }) => { if (tasks) await page.locator(`${t.boxSel(id)} input`).nth(r.int(tasks)).click({ force: true }); },
    remove: async () => h.key(r.pick(['Delete', 'Backspace'])),
    duplicate: async () => h.key('Meta+d'),
    cutAndPaste: async () => { await h.key('ControlOrMeta+x'); await note(); await over(); await h.key('ControlOrMeta+v'); },
    copyAndPaste: async () => { await h.key('ControlOrMeta+c'); await over(); await h.key('ControlOrMeta+v'); },
    zoom: async ({ id, type }) => { if (type === 'html') { await page.locator(`${t.boxSel(id)} .box-handle`).focus(); await h.key('Meta+Equal'); } },
    slide: async () => { await press(r.pick(['ArrowRight', 'ArrowDown']), 1 + r.int(3)); },
  };
  const needSelection = new Set(['remove', 'duplicate', 'cutAndPaste', 'copyAndPaste', 'slide', 'edge', 'group']);
  if (hasEdges) acts.edge = () => h.key('Meta+Shift+e');
  if (hasGroups) {
    acts.group = async () => {
      await h.key('Meta+g');
      await note();
      if (!await page.locator('input.group-name').count()) return;
      await page.keyboard.type(r.pick(['Ideas', 'To "do" -->']));
      await page.keyboard.press('Enter');
    };
    acts.fold = async ({ id, type }) => {
      if (type !== 'group') return;
      await page.locator(`${t.boxSel(id)} .group-fold`).focus();
      await page.keyboard.press('Enter');
    };
    acts.ungroup = async ({ id, type }) => {
      if (type !== 'group' || r.int(2)) return;
      await page.locator(`${t.boxSel(id)} .menu-trigger`).first().focus();
      await page.keyboard.press('Enter');
      await t.choose('Ungroup');
    };
  }
  const names = Object.keys(acts);
  const log = [];
  for (let i = 0; i < 60; i++) {
    const boxes = await reachable();
    const name = boxes.length ? r.pick(boxes.length > 8 ? ['remove', 'empty', ...names] : names) : 'write';
    const box = boxes.length ? r.pick(boxes) : null;
    if (needSelection.has(name)) {
      await page.keyboard.press('Escape');
      await page.locator(`${t.boxSel(box.id)} .box-handle`).focus();
      await page.keyboard.press('Space');
      if (boxes.length > 2 && r.int(2)) { await page.locator(`${t.boxSel(r.pick(boxes).id)} .box-handle`).focus(); await page.keyboard.press('Space'); }
    }
    const before = states.length;
    await acts[name](box);
    // Where another box lies on top, a press on a handle or grip goes to that one and may open it.
    if (await page.locator('.editor').count()) await page.keyboard.press('Escape');
    await note();
    log.push(`${name}${states.length === before ? ' (nothing)' : ''}`);
  }
  const end = states.at(-1);
  const at = `seed ${seed}: ${log.join(', ')}`;
  check(`60 random actions changed the page ${states.length - 1} times`, states.length > 30, at);
  await t.shot('random-end');

  // The last press may have been in an embedded file, which then has the keyboard.
  await page.locator('#scroller').focus();

  // Back through the page as it was after each change. (Some quick ones are one step together.)
  const walk = async (combo, button, list) => {
    let i = 0;
    let wrong = '';
    let pressed = 0;
    while (await page.locator(button).isEnabled() && pressed < 200) {
      await h.key(combo);
      pressed += 1;
      const now = await h.settled();
      const found = list.indexOf(now, i);
      if (found < 0) wrong ||= `after ${pressed} times ${combo} the page is none it has been:\n${now}`;
      else i = found;
    }
    return { pressed, wrong };
  };
  const back = await walk('Meta+z', '#undo', [...states].reverse());
  check(`undoing it all (${back.pressed} steps) goes back the same way`, !back.wrong && back.pressed >= 30, `${back.wrong} ${at}`);
  check('…and ends at exactly the starting text, in the file too', await h.text() === BOARD && await h.file('Random', BOARD), `${await h.text()}\n${at}`);
  const forth = await walk('Shift+Meta+z', '#redo', states);
  check('redoing it all goes forward the same way', !forth.wrong && forth.pressed === back.pressed, `${forth.wrong} ${at}`);
  check('…and ends at exactly the final text, in the file too', await h.text() === end && await h.file('Random', end), `${await h.text()}\n${at}`);
}

// ---------- on a phone ----------
async function onAPhone(t) {
  const page = await t.newPage({ ...devices['iPhone 15'] });
  const p = t.on(page);
  const h = tools(p);
  await p.open('Other');
  const undo = page.locator('#undo');
  const at = await undo.boundingBox();
  t.check('on a phone the buttons are in view, large enough for a finger', at && at.x > 0 && at.x + at.width < 393 && at.width >= 44 && at.height >= 44, JSON.stringify(at));
  const before = await h.text();
  await page.evaluate(async () => {
    const { addTextBox, changed } = await import('/js/boxes.js');
    addTextBox(40, 300, 'From the phone', 200);
    changed('Add');
  });
  await p.shot('phone');
  await undo.tap();
  t.check('…and a tap undoes', await h.text() === before && await page.locator('#redo').isEnabled(), await h.text());

  await p.open('Board');
  const long = 'Put all of these boxes together in one group';
  const offer = (label) => page.evaluate(async (label) => {
    const { selectionParts } = await import('/js/boxes.js');
    selectionParts.splice(0, Infinity, () => [{ label, action: () => { window.did = label; } }]);
    const { setSelection } = await import('/js/select.js');
    setSelection([]);
    setSelection(['a', 'b']);
    return [...document.querySelectorAll('.selection-bar > button')].map((b) => {
      const { left, right, top, bottom } = b.getBoundingClientRect();
      return { text: b.textContent, left, right, middle: (top + bottom) / 2 };
    });
  }, label);
  const inOneRow = (row) => row.every((b) => b.left >= 0 && b.right <= 393 && near(b.middle, row[0].middle, 3));
  const short = await offer('Group');
  t.check('on a phone, what others offer is a button in the bar if it has room', inOneRow(short) && short[0].text === 'Group', JSON.stringify(short));
  await p.shot('phone-bar-short');
  const row = await offer(long);
  t.check('a bar that has no room for all its buttons stays in one row and in view', inOneRow(row) && !row.some((b) => b.text === long), JSON.stringify(row));
  await p.shot('phone-bar');
  await page.locator('.selection-bar .menu-trigger').tap();
  await p.choose(long);
  t.check('…with what does not fit in its menu', await page.evaluate(() => window.did) === long);
  await page.context().close();
}

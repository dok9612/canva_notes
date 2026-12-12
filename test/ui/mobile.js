// Phones and tablets. The touches go in where a real screen's touches do (the browser's own
// input pipeline), so it is the browser that decides what scrolls, as on a phone.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { run, devices } = require('../harness');

const device = (name, more = {}) => {
  const { defaultBrowserType, ...options } = devices[name];
  return { ...options, ...more };
};
const IPHONE = device('iPhone 15');
const PIXEL = device('Pixel 7');
const SMALL = device('iPhone 15', { viewport: { width: 320, height: 568 }, screen: { width: 320, height: 568 } });
const NARROW = device('Pixel 7', { viewport: { width: 360, height: 740 }, screen: { width: 360, height: 740 } });

const lines = (n) => Array.from({ length: n }, (_, i) => `Line ${i + 1} of a long note.`).join('\n\n');
const pages = {
  One: [
    '<!-- box id=a x=40 y=90 w=300 -->', '# Hello', '', 'Some text with a [[Two|link]].', '',
    '- [ ] first', '- [x] second', '', '```js', 'let x = 1;', '```', '',
    '<!-- box id=e x=40 y=460 w=320 h=300 type=html -->', '![[assets/w.html]]', '',
    `<!-- box id=c x=40 y=800 w=300 -->`, lines(40), '',
    '<!-- box id=f x=900 y=1500 w=300 -->', 'Far away', '',
  ].join('\n'),
  Two: '<!-- box id=t x=60 y=90 w=280 -->\nSecond page\n',
  Empty: '',
  Wide: '<!-- box id=w x=500 y=200 w=480 -->\nA wide note that does not fit a phone\n',
  Several: '<!-- box id=p x=40 y=300 w=240 -->\nFirst\n\n<!-- box id=q x=40 y=400 w=240 -->\nSecond\n',
  Sprint: [
    '<!-- box id=g x=24 y=70 w=345 h=260 type=group title="Ideas" color=blue -->', '',
    '<!-- box id=n x=48 y=130 w=290 group=g -->', 'In the group', '',
  ].join('\n'),
};
const files = {
  'assets/w.html': `<!doctype html><title>Counter</title><body style="margin:0;font:16px sans-serif"><button id="b" style="width:100%;height:120px">0</button>${'<p>Text in the file.</p>'.repeat(40)}<script>let n = 0; b.onclick = () => { b.textContent = ++n; };</script>`,
};

// ---------- fingers ----------
async function fingers(page) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type, points) => cdp.send('Input.dispatchTouchEvent', {
    type, touchPoints: points.map((p, i) => ({ id: p.id ?? i, x: p.x, y: p.y, radiusX: 4, radiusY: 4, force: 1 })),
  });
  const between = (a, b, part) => ({ ...a, x: a.x + (b.x - a.x) * part, y: a.y + (b.y - a.y) * part });
  const frame = () => page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => done()); }));
  const h = {
    send,
    frame,
    /** Move any number of fingers from one set of places to another, a step per frame. */
    async move(from, to, { steps = 12, each = null } = {}) {
      for (let i = 1; i <= steps; i++) {
        await send('touchMove', from.map((p, n) => between(p, to[n], i / steps)));
        await frame();
        if (each) await each(i / steps);
      }
    },
    async tap({ x, y }, ms = 20) {
      await send('touchStart', [{ x, y }]);
      await page.waitForTimeout(ms);
      await send('touchEnd', []);
    },
    async doubleTap(at) { await h.tap(at); await h.tap(at); },
    async swipe(from, to, options) {
      await send('touchStart', [from]);
      await h.move([from], [to], options);
      await send('touchEnd', []);
    },
    async pinch(from, to, options) {
      await send('touchStart', from);
      await h.move(from, to, options);
      await send('touchEnd', []);
    },
  };
  return h;
}
/** In the page: how wide and how high the area is in which a tap goes to an element. It can be
 *  larger than what one sees, or smaller where something covers it or cuts it off. */
function reach(sel) {
  const el = document.querySelector(sel);
  const r = el.getBoundingClientRect();
  const [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
  const far = (dx, dy) => { let n = 0; while (n < 400 && el.contains(document.elementFromPoint(x + dx * (n + 1), y + dy * (n + 1)))) n += 1; return n; };
  return [far(-1, 0) + far(1, 0) + 1, far(0, -1) + far(0, 1) + 1];
}
/** Two fingers around a point, this far from it. */
const around = ({ x, y }, d) => [{ id: 0, x: x - d, y: y - d }, { id: 1, x: x + d, y: y + d }];

run('mobile', { pages, files }, async (t) => {
  const { check, until } = t;

  /** The page on a device, with the helpers of the harness and fingers. */
  async function on(options, id = 'One', { before = null } = {}) {
    const page = await t.newPage(options);
    if (before) await before(page);
    const h = { ...t.on(page), ...(await fingers(page)), page };
    await h.open(id);
    const inPage = (fn, arg) => page.evaluate(fn, arg);
    return {
      ...h,
      inPage,
      is: (sel) => page.locator(sel).first().isVisible(),
      tapOn: (sel) => page.locator(sel).first().tap(),
      choose: (label) => page.locator('.menu-pop:popover-open button', { hasText: label }).first().tap(),
      centre: async (sel) => { const r = await page.locator(sel).first().boundingBox(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; },
      scroll: () => inPage(() => [scroller.scrollLeft, scroller.scrollTop]),
      scrollTo: async (x, y) => { await inPage(([x, y]) => scroller.scrollTo(x, y), [x, y]); await h.frame(); },
      picked: () => inPage(() => [...document.querySelectorAll('.touch-active')].map((b) => b.dataset.id).join()),
      editing: () => inPage(() => document.querySelector('.box.editing')?.dataset.id || ''),
      zoom: () => inPage(() => parseInt(document.getElementById('zoom-level').textContent, 10)),
      close: () => page.context().close(),
    };
  }

  // ---------- pinching ----------
  // iPhones have no CSS zoom worth the name; the app scales the canvas there (see zoom.js).
  const asOnIphone = (page) => page.addInitScript(() => { window.GestureEvent = class extends UIEvent {}; });
  for (const [engine, before] of [['', null], [' (as on an iPhone)', asOnIphone]]) {
    const p = await on(IPHONE, 'One', { before });
    await p.scrollTo(30, 400);
    const mid = { x: 190, y: 430 };
    // Where a spot of the canvas is on screen, whatever the zoom.
    const spotAt = ({ x, y }) => p.inPage(([x, y]) => {
      const r = surface.getBoundingClientRect();
      const z = r.width / surface.offsetWidth;
      return [(x - r.left) / z, (y - r.top) / z, z];
    }, [x, y]);
    const start = await spotAt(mid);
    let drift = 0;
    const watch = async () => { const now = await spotAt(mid); drift = Math.max(drift, Math.hypot(now[0] - start[0], now[1] - start[1]) * now[2]); };
    await p.pinch(around(mid, 50), around(mid, 90), { steps: 20, each: watch });
    await watch();
    const pct = await p.zoom();
    // (The fingers go from 100% to 180%; the first bit of that only tells a pinch from a tap.)
    check(`a pinch zooms the canvas${engine}`, pct >= 150 && pct <= 180, `${pct}%`);
    check(`…the spot between the fingers stays there${engine}`, drift < 2, `${drift.toFixed(2)} px`);
    check(`…and not the whole page${engine}`, await p.inPage(() => visualViewport.scale === 1 && document.documentElement.scrollWidth <= innerWidth));
    check(`…the zoom is real once the fingers are up${engine}`, await p.inPage(() => !surface.style.transform && Math.abs(surface.getBoundingClientRect().width / surface.offsetWidth - parseInt(document.getElementById('zoom-level').textContent, 10) / 100) < 0.01));
    await p.pinch(around(mid, 100), around(mid, 30), { steps: 20 });
    const out = await p.zoom();
    check(`pinching in zooms out${engine}`, out < 70, `${out}%`);

    // One finger goes up first: the other one carries on moving the canvas, without a jump.
    await p.scrollTo(0, 300);
    const at = around(mid, 60);
    await p.send('touchStart', at);
    await p.move(at, around(mid, 80));
    const [, y0, z0] = await spotAt(mid);
    await p.send('touchEnd', [{ ...around(mid, 80)[1] }]);
    await p.frame();
    const [, y1] = await spotAt(mid);
    check(`lifting one finger does not make the canvas jump${engine}`, Math.abs(y1 - y0) * z0 < 1.5, `${((y1 - y0) * z0).toFixed(2)} px`);
    const left = around(mid, 80)[0];
    await p.move([left], [{ ...left, y: left.y - 60 }]);
    await p.send('touchEnd', []);
    const [, y2] = await spotAt(mid);
    check(`…and the other goes on moving it${engine}`, Math.abs((y2 - y1) * z0 - 60) < 3, `${((y2 - y1) * z0).toFixed(1)} px`);

    // A finger that scrolls, rests, and is joined by a second one.
    await p.inPage(async () => { (await import('/js/zoom.js')).setCanvasZoom(1); scroller.scrollTo(0, 600); });
    const [first, second] = around(mid, 40);
    await p.send('touchStart', [{ ...first, y: first.y + 100 }]);
    await p.move([{ ...first, y: first.y + 100 }], [first]);
    await t.sleep(300);
    const [x3, y3] = await spotAt(mid);
    await p.send('touchStart', [first, second]);
    let off = 0;
    await p.move([first, second], around(mid, 100), { steps: 24, each: async () => { const [x, y, z] = await spotAt(mid); off = Math.max(off, Math.hypot(x - x3, y - y3) * z); } });
    const joined = (await spotAt(mid))[2];
    await p.send('touchEnd', []);
    check(`a second finger can join one that scrolls: the canvas zooms and does not slide${engine}`, joined > 1.8 && off < 2, `${joined.toFixed(2)} ${off.toFixed(2)} px`);

    const twoTaps = async () => { for (let i = 0; i < 2; i++) { await p.send('touchStart', around(mid, 40)); await p.send('touchEnd', []); } };
    await twoTaps();
    check(`a double tap with two fingers goes back to 100%${engine}`, await until(async () => (await p.zoom()) === 100), `${await p.zoom()}%`);
    await p.close();
  }

  // ---------- one finger ----------
  {
    const p = await on(IPHONE);
    const box = await p.centre('.box[data-id="a"] .md p');
    await p.swipe({ x: box.x, y: box.y + 100 }, { x: box.x, y: box.y - 100 }, { steps: 16 });
    await t.sleep(200);
    const [, down] = await p.scroll();
    check('one finger scrolls the canvas, also over a text box', down > 150, `${down} px`);
    check('…and picks nothing on the way', (await p.picked()) === '' && (await p.editing()) === '');
    await p.scrollTo(0, 300);
    const embed = await p.centre('.box[data-id="e"] .box-body');
    await p.swipe({ x: embed.x, y: embed.y + 60 }, { x: embed.x, y: embed.y - 120 }, { steps: 16 });
    await t.sleep(200);
    const [, further] = await p.scroll();
    check('…also over an embedded file', further > 300 + 130, `${further} px`);
    check('…which does not scroll itself', await p.page.frames().at(-1).evaluate(() => scrollY) === 0);

    // ---------- an embedded file in use ----------
    await p.scrollTo(0, 300);
    const inFile = (what) => p.page.frames().at(-1).evaluate(what);
    const spot = await p.centre('.box[data-id="e"] .box-body');
    await p.tap(spot);
    check('a tap puts an embedded file to use', await until(() => p.is('.embed-exit')) && await p.inPage(() => Boolean(document.querySelector('.box[data-id="e"].embed-live.touch-active'))));
    check('…that tap is not for the file', await inFile(() => b.textContent) === '0');
    const button = await p.page.locator('.box[data-id="e"] iframe').boundingBox();
    await p.tap({ x: button.x + 60, y: button.y + 60 });
    check('…the next one is', await until(async () => (await inFile(() => b.textContent)) === '1'));
    await p.swipe({ x: spot.x, y: spot.y + 60 }, { x: spot.x, y: spot.y - 60 });
    check('…and a finger scrolls the file', await until(() => inFile(() => scrollY > 40)));
    const asWide = await inFile(() => innerWidth);
    await p.pinch(around(spot, 40), around(spot, 60), { steps: 16 });
    const fileZoom = () => Number(/ zoom=([\d.]+)/.exec(t.read('One'))?.[1]);
    check('two fingers zoom the file that is in use', await until(() => Math.abs(fileZoom() - 1.5) < 0.1), `${fileZoom()}`);
    check('…which is laid out anew', Math.abs(await inFile(() => innerWidth) - asWide / fileZoom()) < 2, `${await inFile(() => innerWidth)} of ${asWide}`);
    check('…and neither the canvas nor the page', await p.zoom() === 100 && await p.inPage(() => visualViewport.scale) === 1);
    await p.tapOn('.box[data-id="e"] .menu-trigger');
    await p.choose('Actual size');
    check('…and its menu takes it back', await until(async () => !fileZoom() && await inFile(() => innerWidth) === asWide), `${fileZoom()}`);
    await p.tapOn('.embed-exit');
    check('“Done” is the way out', !(await p.is('.embed-exit')) && !(await p.inPage(() => document.querySelector('.embed-live, .touch-active'))));
    await p.swipe({ x: spot.x, y: spot.y + 60 }, { x: spot.x, y: spot.y - 60 });
    await t.sleep(200);
    check('…and a finger over the file scrolls the canvas again', (await p.scroll())[1] > 380, String(await p.scroll()));
    await p.close();
  }

  // ---------- the zoom of an embedded file on an iPhone ----------
  {
    const p = await on(IPHONE, 'One', { before: asOnIphone });
    await p.scrollTo(0, 300);
    const inFile = (what, arg) => p.page.frames().at(-1).evaluate(what, arg);
    const asWide = await inFile(() => innerWidth);
    await p.tap(await p.centre('.box[data-id="e"] .box-body'));
    await p.tapOn('.box[data-id="e"] .menu-trigger');
    await p.choose('Zoom in');
    const rects = () => p.inPage(() => ['.box-body', 'iframe'].map((sel) => { const r = document.querySelector(`.box[data-id="e"] ${sel}`).getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round).join(); }));
    check('an iPhone zooms an embedded file too', await until(async () => Math.abs(await inFile(() => innerWidth) - asWide / 1.1) < 2), `${await inFile(() => innerWidth)} of ${asWide}`);
    check('…which fills its box as before', new Set(await rects()).size === 1, JSON.stringify(await rects()));
    // Safari's own report of a pinch, as with the trackpad of an iPad.
    const gesture = (type, scale) => inFile(([type, scale]) => !window.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { scale })), [type, scale]);
    const kept = [await gesture('gesturestart', 1), await gesture('gesturechange', 1.2), await gesture('gesturechange', 1.5)];
    check('…and never the whole app', kept.every(Boolean), String(kept));
    check('…with a pinch on a trackpad as well', await until(async () => Math.abs(await inFile(() => innerWidth) - asWide / 1.65) < 3), `${await inFile(() => innerWidth)} of ${asWide}`);
    await p.tapOn('.box[data-id="e"] .menu-trigger');
    await p.choose('Actual size');
    check('…and back', await until(async () => await inFile(() => innerWidth) === asWide) && new Set(await rects()).size === 1, JSON.stringify(await rects()));
    await until(() => !/zoom=/.test(t.read('One')));
    await p.close();
  }

  // ---------- picking, editing, moving ----------
  {
    const p = await on(IPHONE);
    const text = await p.centre('.box[data-id="a"] .md h1');
    await p.tap(text);
    check('a tap picks a box', await until(async () => (await p.picked()) === 'a') && (await p.editing()) === '');
    check('…and shows its bar', await p.is('.box[data-id="a"] .box-handle') && await p.inPage(() => getComputedStyle(document.querySelector('.box[data-id="a"] .box-bar')).opacity === '1'));
    await p.shot('picked');
    const barAt = () => p.page.locator('.box[data-id="a"] .box-bar').boundingBox();
    await t.sleep(250); // it slides into place
    const beside = await barAt();
    await p.scrollTo(0, 900);
    await t.sleep(400);
    check('…which leaves the screen with it', (await barAt()).y + beside.height < 60, JSON.stringify(await barAt()));
    await p.scrollTo(0, 0);
    check('…and comes back with it', await until(async () => Math.abs((await barAt()).y - beside.y) < 1), JSON.stringify([beside, await barAt()]));
    await t.sleep(450); // not a double tap
    const asRead = await p.box('a');
    await p.tap(text);
    check('a second tap edits it', await until(async () => (await p.editing()) === 'a'));
    if (await p.page.locator('.cm-content').count()) { // this editor looks like the note
      const cursor = await p.page.locator('.editor').evaluate((el) => el.selectionStart);
      check('…with the cursor where the finger is', cursor >= 2 && cursor <= '# Hello'.length, String(cursor));
      const asWritten = await p.box('a');
      check('…and nothing moves', Math.abs(asWritten.h - asRead.h) < 1 && asWritten.w === asRead.w, JSON.stringify([asRead, asWritten]));
    }
    check('the keyboard row and “Done” are there', await p.is('.keys') && await p.is('.edit-done'));
    await p.shot('editing');
    await p.page.keyboard.type(' and more');
    await p.tapOn('.edit-done');
    check('“Done” ends it', await until(async () => (await p.editing()) === '') && !(await p.is('.keys')));
    check('…and it is saved', await until(() => t.read('One').includes('and more')));
    const count = () => p.inPage(() => document.querySelectorAll('.box').length);
    const boxes = await count();
    await t.sleep(450);
    const between = await p.inPage(() => {
      const [note, file] = ['a', 'e'].map((id) => document.querySelector(`.box[data-id="${id}"]`).getBoundingClientRect());
      const spot = { x: 200, y: (note.bottom + file.top) / 2 };
      return { ...spot, on: document.elementFromPoint(spot.x, spot.y)?.id };
    });
    await p.tap(between);
    await t.sleep(450);
    check('…and one tap on the empty canvas after it starts nothing', between.on === 'surface' && (await p.editing()) === '' && await count() === boxes,
      `${JSON.stringify(between)} ${await p.editing()} ${await count()}`);

    await t.sleep(450);
    await p.tap(await p.centre('.box[data-id="a"] .md h1'));
    await until(async () => (await p.picked()) === 'a');
    await t.sleep(250);
    const from = await p.box('a');
    const grip = await p.centre('.box[data-id="a"] .box-handle');
    await p.swipe(grip, { x: grip.x + 40, y: grip.y + 120 });
    const to = await p.box('a');
    check('dragging the handle moves the box', Math.abs(to.x - from.x - 40) <= 3 && Math.abs(to.y - from.y - 120) <= 3, JSON.stringify([from, to]));
    check('…and not the canvas', String(await p.scroll()) === '0,0');
    check('…the new place is saved', await until(() => t.read('One').includes(`id=a x=${to.x} y=${to.y} `)));
    const edge = await p.page.locator('.box[data-id="a"] .box-resize').boundingBox();
    await p.swipe({ x: edge.x + 14, y: edge.y + edge.height / 2 }, { x: edge.x - 46, y: edge.y + edge.height / 2 });
    check('dragging its side makes it narrower', Math.abs((await p.box('a')).w - (to.w - 60)) <= 3, JSON.stringify(await p.box('a')));
    await p.close();
  }

  // ---------- starting a text box ----------
  {
    const p = await on(IPHONE, 'Empty');
    const spot = { x: 200, y: 400 };
    check('an empty page says how to begin', await p.inPage(() => getComputedStyle(surface, '::before').content.includes('Double-tap')));
    await p.tap(spot);
    check('a tap on empty canvas starts nothing', !(await p.inPage(() => document.querySelector('.box, .editor'))));
    check('…and says once how to write', await until(() => p.is('#toast')) && (await p.page.locator('#toast').innerText()).includes('Double-tap'));
    await t.sleep(500);
    await p.doubleTap(spot);
    check('a double tap starts a text box there', await until(() => p.inPage(() => document.activeElement.matches('.editor'))));
    const [box] = await p.boxIds();
    const r = await p.page.locator(p.boxSel(box)).boundingBox();
    check('…that fits the screen', r.x >= 0 && r.x + r.width <= 393 && r.width > 250 && Math.abs(r.y - spot.y) < 30, JSON.stringify(r));
    await p.page.keyboard.type('Two taps');
    await p.tap({ x: 200, y: 560 });
    check('a tap beside it ends the writing and starts nothing new', await until(async () => (await p.editing()) === '') && (await p.boxIds()).length === 1);
    check('…what was written is saved', await until(() => t.read('Empty').includes('Two taps')));
    await t.sleep(500);
    await p.tap({ x: 200, y: 560 });
    check('a tap alone never brings up the keyboard', !(await p.inPage(() => document.activeElement.matches('input, textarea, .editor'))));
    await p.tapOn('.add-here');
    check('the round button starts one too', await until(async () => (await p.editing()) !== ''));
    const fresh = await p.box((await p.boxIds()).at(-1));
    check('…where there is room, in view', fresh.x === 16 && fresh.w === 361 && fresh.y >= 30 && fresh.y < 500, JSON.stringify(fresh));
    const first = await p.box(box);
    check('…not on top of another box', fresh.y + fresh.h <= first.y || fresh.y >= first.y + first.h, JSON.stringify([first, fresh]));

    // ---------- the row of keys ----------
    const value = () => p.page.locator('.editor').evaluate((el) => el.value);
    const before = () => p.page.locator('.editor').evaluate((el) => el.value.slice(0, el.selectionStart));
    const key = (name) => p.page.getByRole('toolbar', { name: 'More keys' }).getByRole('button', { name, exact: true }).tap();
    await key('List');
    await p.page.keyboard.type('milk');
    await key('Task');
    await p.page.keyboard.type('bread');
    check('“List” and “Task” start a line', (await value()) === '- milk\n- [ ] bread', JSON.stringify(await value()));
    await key('`');
    await t.sleep(700); // what is typed without a pause is undone together
    await key('[');
    check('a bracket and a backtick go in where the cursor is', (await before()).endsWith('bread`['), JSON.stringify(await value()));
    await key('Undo');
    check('“Undo” takes back what was put in last', await until(async () => /bread`?$/.test(await value())), JSON.stringify(await value()));
    check('the cursor never left the text', await p.inPage(() => document.activeElement.matches('.editor')));
    await key('Code block');
    await p.page.keyboard.type('x = 1');
    check('“Code block” starts one on a line of its own', /bread`?\n```\w*\nx = 1/.test(await value()), JSON.stringify(await value()));
    await p.tapOn('.edit-done');
    await p.close();
  }
  // Text reaches the editor in one way on an iPhone and in another on Android.
  for (const [phone, options] of [['iPhone', IPHONE], ['Android', PIXEL]]) {
    const p = await on(options, 'Two');
    await p.tapOn('.add-here');
    await until(async () => (await p.editing()) !== '');
    const key = (name) => p.page.getByRole('toolbar', { name: 'More keys' }).getByRole('button', { name, exact: true }).tap();
    await key('Code block');
    await p.page.keyboard.type('f');
    await key('(');
    await p.page.keyboard.type('x');
    await key(')');
    const text = await p.page.locator('.editor').evaluate((el) => el.value);
    // (An editor may put in the language, the bracket that closes and the end of the block.)
    check(`the keys do what typing does (${phone})`, /^```\w*\nf\(x\)(\n```)?$/.test(text), JSON.stringify(text));
    await p.close();
  }
  {
    // Written at a glance: from far away the canvas first comes back to a size you can read.
    const p = await on(IPHONE, 'Wide');
    await p.tapOn('.tools-toggle');
    await p.tapOn('.fit-screen');
    const z = await p.zoom();
    const inView = () => p.inPage(() => [...document.querySelectorAll('.box')].every((b) => {
      const r = b.getBoundingClientRect(); const v = scroller.getBoundingClientRect();
      return r.left >= v.left - 1 && r.top >= v.top - 1 && r.right <= v.right + 1 && r.bottom <= v.bottom + 1;
    }));
    check('“Fit to screen” shows every box', z < 100 && await inView(), `${z}%`);
    const w = await p.centre('.box[data-id="w"] .md');
    await p.tap(w);
    await t.sleep(450);
    await p.tap(w);
    await until(async () => (await p.editing()) === 'w');
    await p.frame();
    const r = await p.page.locator('.box[data-id="w"]').boundingBox();
    check('editing brings the canvas to 100% and the whole width of the box in view', await p.zoom() === 100 && r.x >= 0 && r.x + r.width <= 393, `${await p.zoom()}% ${JSON.stringify(r)}`);
    await p.tapOn('.edit-done');
    check('…and leaves the box as wide as it was', (await p.box('w')).w === 480 && t.read('Wide').includes('id=w x=500 y=200 w=480'));
    await p.close();
  }

  // ---------- the on-screen keyboard ----------
  // There is none in a test, so do to the page what one does: Android makes it less high, an
  // iPhone covers its lower part and moves it up.
  for (const [phone, options, before, open] of [
    ['Android', PIXEL, null, (p) => p.page.setViewportSize({ width: 412, height: 500 })],
    ['iPhone', IPHONE, (page) => page.addInitScript(() => {
      const fake = Object.assign(new EventTarget(), { width: innerWidth, height: innerHeight, offsetTop: 0, offsetLeft: 0, scale: 1 });
      Object.defineProperty(window, 'visualViewport', { value: fake, configurable: true });
    }), (p) => p.inPage(() => { Object.assign(visualViewport, { height: 330, offsetTop: 120 }); visualViewport.dispatchEvent(new Event('resize')); })],
  ]) {
    const p = await on(options, 'One', { before });
    await p.scrollTo(0, 1700);
    const line = p.page.locator('.box[data-id="c"] .md p', { hasText: 'Line 30 ' });
    const at = await line.boundingBox();
    await p.doubleTap({ x: at.x + 60, y: at.y + at.height / 2 });
    await until(async () => (await p.editing()) === 'c');
    // The cursor far down in a long note.
    await p.page.keyboard.press('End');
    await p.page.keyboard.press('ControlOrMeta+End');
    await open(p);
    await t.sleep(200);
    await p.page.keyboard.type(' typed');
    await t.sleep(100);
    const look = await p.inPage(() => {
      const keys = document.querySelector('.keys').getBoundingClientRect();
      const box = document.querySelector('.box.editing').getBoundingClientRect();
      const top = document.querySelector('.topbar').getBoundingClientRect().top;
      const v = visualViewport;
      return { keys: [keys.top, keys.bottom], text: box.bottom, top, seen: [v.offsetTop, v.offsetTop + v.height] };
    });
    check(`the keys sit on the keyboard (${phone})`, Math.abs(look.keys[1] - look.seen[1]) < 1.5 && look.top >= look.seen[0] - 1, JSON.stringify(look));
    check(`…and the line with the cursor is above them (${phone})`, look.text > look.seen[0] + 60 && look.text <= look.keys[0] + 40, JSON.stringify(look));
    await p.shot(`keyboard-${phone}`);
    await p.tapOn('.edit-done');
    if (phone === 'iPhone') {
      await p.inPage(() => { Object.assign(visualViewport, { height: innerHeight, offsetTop: 0 }); visualViewport.dispatchEvent(new Event('resize')); });
      check('…and all is back in its place once the keyboard is away', await p.inPage(() => { const r = document.querySelector('.app').getBoundingClientRect(); return r.top === 0 && Math.abs(r.height - innerHeight) < 1; }));
    }
    await p.close();
  }

  // ---------- things in a box that do their own job ----------
  {
    const p = await on(PIXEL);
    const task = await p.centre('.box[data-id="a"] .task-item input');
    await p.tap({ x: task.x - 14, y: task.y - 6 });
    check('a tap on or near a task ticks it at once', await until(() => t.read('One').includes('- [x] first')) && (await p.picked()) === '');
    // Zoomed out far nobody can aim at a link or a task: there a tap is for the box.
    await p.inPage(async () => { (await import('/js/zoom.js')).setCanvasZoom(0.25); });
    for (const small of ['.wikilink', '.task-item input']) {
      await p.inPage(async () => { (await import('/js/touch/boxes.js')).letGo(); });
      await p.tap(await p.centre(`.box[data-id="a"] ${small}`));
      check(`…but on a canvas zoomed out far it picks the box (${small})`, await until(async () => (await p.picked()) === 'a') && t.read('One').includes('- [x] first') && (await p.page.title()).startsWith('One'));
      await t.sleep(450);
    }
    await p.inPage(async () => { (await import('/js/zoom.js')).setCanvasZoom(1); (await import('/js/touch/boxes.js')).letGo(); scroller.scrollTo(0, 0); });
    const copyReach = await p.inPage(reach, '.box[data-id="a"] .copy-btn');
    check('“Copy” looks small, but a thumb hits it', Math.min(...copyReach) >= 44, String(copyReach));
    await p.page.evaluate(() => { window.copied = ''; navigator.clipboard.writeText = async (text) => { window.copied = text; }; });
    await p.tapOn('.box[data-id="a"] .copy-btn');
    check('a copy button works at once', await until(() => p.inPage(() => window.copied.includes('let x = 1'))) && (await p.picked()) === '');
    await p.tapOn('.box[data-id="a"] .wikilink');
    check('a link works at once', await until(() => p.page.title().then((s) => s.startsWith('Two'))));
    await p.close();
  }

  // ---------- a long press ----------
  {
    const p = await on(PIXEL);
    const menu = () => p.page.locator('.menu-pop:popover-open');
    const heading = await p.centre('.box[data-id="a"] .md h1');
    await p.tap(heading, 700);
    check('a long press on a box opens its menu', await until(() => menu().count()) && (await menu().innerText()).includes('Duplicate'));
    await t.sleep(300);
    check('…which stays when the finger goes up', await menu().count() === 1 && (await p.picked()) === '');
    const r = await menu().boundingBox();
    const beside = r.y >= heading.y || r.y + r.height <= heading.y;
    check('…next to the finger and all on screen', beside && r.x <= heading.x && r.x + r.width >= heading.x && r.x >= 0 && r.x + r.width <= 412 && r.y > 0 && r.y + r.height <= 839, JSON.stringify([heading, r]));
    await p.tap({ x: 380, y: 800 });
    check('a tap beside it closes it', await until(async () => !(await menu().count())));
    const still = await p.scroll();
    await p.send('touchStart', [heading]);
    await p.move([heading], [{ ...heading, y: heading.y + 90 }]);
    await t.sleep(600);
    check('a finger that moves opens none', !(await menu().count()));
    await p.send('touchEnd', []);
    await p.scrollTo(...still);

    await p.tapOn('.drawer-toggle');
    await t.sleep(300);
    await p.tap(await p.centre('.page-link[href$="Two"]'), 700);
    check('a long press on a page in the list opens its menu', await until(() => menu().count()) && (await menu().innerText()).includes('Rename'));
    await t.sleep(300);
    check('…and does not open the page', await menu().count() === 1 && (await p.page.title()).startsWith('One'));
    await p.close();
  }

  // ---------- several boxes ----------
  // select.js does the work. The app can be built without it, and then this has no meaning.
  const canSelect = (p) => p.inPage(async () => 'setSelection' in await import('/js/select.js'));
  const p1 = await on(PIXEL, 'Several');
  if (await canSelect(p1)) {
    const p = p1;
    const selected = () => p.inPage(() => [...document.querySelectorAll('.box.selected')].map((b) => b.dataset.id).sort().join());
    const boxes = async () => [await p.box('p'), await p.box('q')];
    const first = await p.page.locator('.box[data-id="p"]').boundingBox();
    const last = await p.page.locator('.box[data-id="q"]').boundingBox();
    const from = { x: first.x + first.width + 50, y: first.y - 30 };
    await p.send('touchStart', [from]);
    check('a long press on the empty canvas shows that it counts', await until(() => p.is('.hold-ring')));
    await p.move([from], [{ x: last.x + 60, y: last.y + 10 }]);
    await p.send('touchEnd', []);
    check('…and a drag after it selects the boxes it touches', await until(async () => (await selected()) === 'p,q'), await selected());
    check('…without scrolling, and without opening anything', String(await p.scroll()) === '0,0' && (await p.editing()) === '' && !(await p.is('.hold-ring')));
    await p.shot('selected');
    const before = await boxes();
    const at = await p.centre('.box[data-id="q"] .md');
    await p.swipe(at, { x: at.x + 30, y: at.y + 70 });
    const after = await boxes();
    const moved = after.map((r, i) => [r.x - before[i].x, r.y - before[i].y]);
    check('a finger on one of them moves them all', moved.every(([x, y]) => Math.abs(x - 30) <= 3 && Math.abs(y - 70) <= 3), JSON.stringify(moved));
    check('…and they are saved there', await until(() => after.every((r) => t.read('Several').includes(`x=${r.x} y=${r.y} `))));
    await t.sleep(600);
    check('…with no menu opening behind it', !(await p.page.locator('.menu-pop:popover-open').count()));
    await p.tap({ x: from.x, y: first.y - 60 });
    check('a tap on the canvas lets go of them and starts nothing', await until(async () => (await selected()) === '') && (await p.editing()) === '' && (await p.boxIds()).length === 2);
  }
  await p1.close();

  // ---------- groups ----------
  // The same goes for these and groups.js.
  const p2 = await on(PIXEL, 'Two');
  if (await p2.inPage(async () => 'group' in (await import('/js/boxes.js')).kinds)) {
    const p = p2;
    await p.open('Sprint');
    const title = await p.centre('.box[data-id="g"] .group-title');
    await p.tap(title);
    check('a tap on the title of a group picks the group', await until(async () => (await p.picked()) === 'g'));
    check('…which stays behind the notes in it', await p.inPage(() => {
      const r = document.querySelector('.box[data-id="n"] .md').getBoundingClientRect();
      return Boolean(document.elementFromPoint(r.x + 20, r.y + r.height / 2).closest('.box[data-id="n"]'));
    }));
    await t.sleep(450);
    await p.tap(title);
    check('a second tap lets you type a new title', await until(() => p.inPage(() => document.activeElement.matches('.box[data-id="g"] input') && parseFloat(getComputedStyle(document.activeElement).fontSize) >= 16)));
    await p.page.keyboard.press('ControlOrMeta+A');
    await p.page.keyboard.type('Plans');
    await p.page.keyboard.press('Enter');
    check('…which is saved', await until(() => /type=group title="?Plans"? /.test(t.read('Sprint'))), t.read('Sprint'));
    const both = async () => [await p.box('g'), await p.box('n')];
    const before = await both();
    const grip = await p.centre('.box[data-id="g"] .box-handle');
    await p.swipe(grip, { x: grip.x + 10, y: grip.y + 120 });
    const moved = (await both()).map((r, i) => [r.x - before[i].x, r.y - before[i].y]);
    check('dragging its handle moves it and what is in it', moved.every(([x, y]) => Math.abs(x - 10) <= 3 && Math.abs(y - 120) <= 3), JSON.stringify(moved));
    await t.sleep(450);
    const frame = await p.page.locator('.box[data-id="g"]').boundingBox();
    await p.doubleTap({ x: frame.x + 60, y: frame.y + frame.height - 70 });
    check('a double tap in its frame starts a note', await until(async () => !['', 'g', 'n'].includes(await p.editing())));
    const id = await p.editing();
    await p.page.keyboard.type('One more');
    await p.tapOn('.edit-done');
    const [g, note] = [await p.box('g'), await p.box(id)];
    check('…that fits in the frame and belongs to the group', note.x >= g.x + 16 && note.x + note.w <= g.x + g.w - 16 && await until(() => new RegExp(`id=${id} [^>]*group=g`).test(t.read('Sprint'))), JSON.stringify([g, note]));
  }
  await p2.close();

  // ---------- the drawer ----------
  {
    const p = await on(IPHONE);
    const open = () => p.inPage(() => document.querySelector('.app').classList.contains('drawer-open'));
    const left = () => p.inPage(() => document.querySelector('.sidebar').getBoundingClientRect().left);
    const settled = async (x) => until(async () => Math.abs((await left()) - x) < 1);
    check('the page list is away at first', (await left()) < -300 && await p.inPage(() => document.querySelector('.sidebar').inert));
    await p.tapOn('.drawer-toggle');
    check('the menu button brings it in', await settled(0) && await open());
    check('…with the focus in it, on the page that is open', await p.inPage(() => document.activeElement.getAttribute('aria-current') === 'page'));
    check('…and the page behind it out of reach', await p.inPage(() => document.querySelector('.main').inert));
    await p.shot('drawer');
    await p.page.keyboard.press('Escape');
    check('Escape closes it', await until(async () => !(await open())) && await settled(-340 * 1.05));
    check('…and the focus goes back to the button', await p.inPage(() => document.activeElement.matches('.drawer-toggle')));
    await p.tapOn('.drawer-toggle');
    await settled(0);
    await p.tap({ x: 380, y: 400 });
    check('a tap beside it closes it', await until(async () => !(await open())));
    await p.tapOn('.drawer-toggle');
    await settled(0);
    await p.page.locator('.page-link', { hasText: 'Two' }).tap();
    check('choosing a page opens it and closes the list', await until(async () => !(await open()) && (await p.page.title()).startsWith('Two')));
    await p.tapOn('.drawer-toggle');
    await settled(0);
    await p.page.locator('.page-link', { hasText: 'Two' }).tap();
    check('…also when it is the page that is open already', await until(async () => !(await open())));
    await t.sleep(300);
    await p.swipe({ x: 40, y: 400 }, { x: 190, y: 410 });
    check('a swipe to the right brings it in', await until(open) && await settled(0));
    await p.swipe({ x: 250, y: 400 }, { x: 90, y: 396 });
    check('a swipe to the left sends it away', await until(async () => !(await open())));
    await t.sleep(300);
    await p.swipe({ x: 4, y: 400 }, { x: 190, y: 400 });
    check('a swipe from the very edge is left to the phone', !(await open()));
    await p.scrollTo(200, 0);
    await p.swipe({ x: 40, y: 400 }, { x: 190, y: 400 });
    await t.sleep(200);
    check('where the canvas can scroll that way, a swipe scrolls it', !(await open()) && (await p.scroll())[0] < 120, String(await p.scroll()));

    await p.tapOn('.drawer-toggle');
    await settled(0);
    await p.page.locator('li', { hasText: 'Two' }).locator('.menu-trigger').tap();
    await p.choose('Rename');
    // That may be the title of the page or a field in the list. Wherever it is, it is in reach.
    check('“Rename” from the list puts the cursor in the name', await until(() => p.inPage(() => {
      const field = document.activeElement;
      const inList = Boolean(field.closest('.sidebar'));
      return field.matches('input') && field.value === 'Two' && !field.closest('[inert]')
        && inList === document.querySelector('.app').classList.contains('drawer-open');
    })));
    await p.close();
  }

  // ---------- small screens: nothing sticks out, everything is large enough ----------
  const tooWide = () => {
    const out = [];
    if (document.documentElement.scrollWidth > innerWidth || scrollX) out.push(`the page is ${document.documentElement.scrollWidth}px wide`);
    if (document.documentElement.scrollHeight > innerHeight || scrollY) out.push(`the page is ${document.documentElement.scrollHeight}px high`);
    for (const el of document.querySelectorAll('body *')) {
      if (el.closest('.surface, .keys-strip') && !el.closest('.menu-pop, .box-bar')) continue;
      if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) || el.closest('.visually-hidden')) continue;
      const r = el.getBoundingClientRect();
      if (r.width && (r.left < -1 || r.right > innerWidth + 1)) out.push(`${el.tagName}.${el.className} ${Math.round(r.left)}..${Math.round(r.right)}`);
    }
    return out.slice(0, 5).join('; ');
  };
  const tooSmall = () => {
    const out = [];
    for (const el of document.querySelectorAll('button, a[href], input, select, textarea, summary, [role="button"]')) {
      if (el.closest('.md, .box-text > .box-resize') || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      if (el.closest('[inert]') || (document.querySelector('dialog:modal') && !el.closest('dialog'))) continue;
      // While a name is being typed in the list, the field takes the place of the link.
      if (el.closest('.renaming') && !el.matches('input')) continue;
      // A checkbox is as large as the label around it.
      const r = (el.closest('label') || el).getBoundingClientRect();
      if (!r.width || (r.width >= 43.5 && r.height >= 43.5)) continue;
      // The area that takes the tap may be larger than what one sees.
      const [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
      const far = (dx, dy) => { let n = 0; while (n < 50 && el.contains(document.elementFromPoint(x + dx * (n + 1), y + dy * (n + 1)))) n += 1; return n; };
      const [w, h] = [far(-1, 0) + far(1, 0) + 1, far(0, -1) + far(0, 1) + 1];
      if (w < 44 || h < 44) out.push(`${el.tagName}.${el.className}#${el.id} ${Math.round(r.width)}x${Math.round(r.height)}, a finger hits ${w}x${h}`);
    }
    return out.slice(0, 5).join('; ');
  };
  const smallText = () => [...document.querySelectorAll('input:not([type="checkbox"], [type="radio"], [type="file"]), textarea, select, .editor')]
    .filter((el) => parseFloat(getComputedStyle(el).fontSize) < 16).map((el) => `${el.className}#${el.id} ${getComputedStyle(el).fontSize}`).join('; ');

  for (const [width, options] of [[320, SMALL], [360, NARROW]]) {
    const p = await on(options);
    const look = async (what) => {
      await t.sleep(250); // let it slide in
      const wide = await p.inPage(tooWide);
      check(`at ${width} px nothing sticks out: ${what}`, !wide, wide);
      const small = await p.inPage(tooSmall);
      check(`…and everything to tap is at least 44 px: ${what}`, !small, small);
      const text = await p.inPage(smallText);
      check(`…and text fields have 16 px text: ${what}`, !text, text);
      await p.shot(`${width}-${what.replaceAll(' ', '-')}`);
    };
    await look('a page');
    await p.tapOn('.tools-toggle');
    await look('the tools');
    await p.page.keyboard.press('Escape');
    await p.tap(await p.centre('.box[data-id="a"] .md h1'));
    await until(async () => (await p.picked()) === 'a');
    await look('a picked box');
    await p.tapOn('.box[data-id="a"] .menu-trigger');
    await look('the menu of a box');
    await p.page.keyboard.press('Escape');
    await p.tapOn('.box[data-id="a"] .touch-edit');
    await until(async () => (await p.editing()) === 'a');
    await look('editing');
    await p.tapOn('.edit-done');
    await p.tapOn('.drawer-toggle');
    await look('the page list');
    await p.tapOn('#open-settings');
    await look('the settings');
    const done = await p.inPage(() => {
      const dialog = document.querySelector('#settings');
      const bar = dialog.querySelector('.dialog-actions');
      const inView = () => { const r = bar.querySelector('button').getBoundingClientRect(); return r.top > 0 && r.bottom <= innerHeight; };
      const atStart = inView();
      dialog.scrollTo(0, dialog.scrollHeight);
      const last = Math.max(...[...dialog.querySelectorAll('label')].map((el) => el.getBoundingClientRect().bottom));
      return { atStart, atEnd: inView(), coversNothing: last <= bar.getBoundingClientRect().top + 1 };
    });
    check('…and their “Done” is in view all the time', done.atStart && done.atEnd && done.coversNothing, JSON.stringify(done));
    await p.page.keyboard.press('Escape');
    await p.tapOn('li .menu-trigger');
    await p.choose('Delete');
    await look('a question');
    await p.page.keyboard.press('Escape');
    await p.tapOn('li .menu-trigger');
    await p.choose('Rename');
    await look('a new name for a page');
    await p.page.keyboard.press('Escape');
    if (await canSelect(p)) {
      await p.open('Several');
      await p.inPage(async () => (await import('/js/select.js')).setSelection(['p', 'q']));
      await look('several boxes selected');
      const bar = await p.page.locator('.selection-bar').boundingBox();
      check('…and their bar is one row', bar.height < 60, JSON.stringify(bar));
    }
    await p.close();
  }

  // ---------- other shapes ----------
  {
    const p = await on(device('iPhone 15 landscape'));
    check('a phone held sideways has the drawer too', await p.is('.drawer-toggle') && await p.inPage(() => document.querySelector('.sidebar').inert));
    check('…and nothing sticks out', !(await p.inPage(tooWide)), await p.inPage(tooWide));
    await p.shot('landscape');
    await p.tapOn('.drawer-toggle');
    await p.tapOn('#open-settings');
    const done = await p.page.locator('#settings .dialog-actions button').boundingBox();
    check('…the button that closes the settings is in view', done.y + done.height <= p.page.viewportSize().height, JSON.stringify(done));
    await p.shot('landscape-settings');
    await p.close();
  }
  // From the home screen of an iPhone the page runs on under the clock, the camera and the line
  // at the bottom. What one reads or taps does not.
  for (const [way, width, height, inset] of [
    ['upright', 393, 852, { top: 59, right: 0, bottom: 34, left: 0 }],
    ['sideways', 852, 393, { top: 0, right: 59, bottom: 21, left: 59 }],
  ]) {
    const p = await on(device('iPhone 15', { viewport: { width, height }, screen: { width, height } }), 'One', {
      before: (page) => page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true })),
    });
    const insets = Object.fromEntries(Object.entries(inset).flatMap(([side, px]) => [[side, px], [`${side}Max`, px]]));
    await (await p.page.context().newCDPSession(p.page)).send('Emulation.setSafeAreaInsetsOverride', { insets });
    const clear = async (what) => {
      await t.sleep(250); // let it slide in
      const under = await p.inPage((inset) => {
        const modal = document.querySelector('dialog:modal');
        return [...document.querySelectorAll('button, input, select, h1, h2, dialog, .menu-pop, .lang-picker')].filter((el) => {
          if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) || el.closest('[inert], .visually-hidden, .keys-strip')) return false;
          if (el.closest('.surface') && !el.closest('.menu-pop')) return false;
          if (modal && !modal.contains(el)) return false;
          const r = el.getBoundingClientRect();
          // What a list has scrolled out of view does not count.
          const list = el.parentElement.closest('nav, dialog, .menu-pop, .lang-picker')?.getBoundingClientRect();
          if (list && (r.top < list.top || r.bottom > list.bottom)) return false;
          return r.top < inset.top || r.left < inset.left || r.right > innerWidth - inset.right || r.bottom > innerHeight - inset.bottom + 14;
        }).map((el) => `${el.tagName}.${el.className}#${el.id} ${Math.round(el.getBoundingClientRect().left)},${Math.round(el.getBoundingClientRect().top)}`).slice(0, 4).join('; ');
      }, inset);
      check(`an iPhone’s clock and camera cover nothing (${way}): ${what}`, !under, under);
    };
    await clear('a page');
    check('…and the canvas starts beside the camera', await p.inPage(() => scroller.getBoundingClientRect().left) === inset.left);
    await p.tapOn('.tools-toggle');
    await clear('the tools');
    await p.page.keyboard.press('Escape');
    await p.tapOn('.drawer-toggle');
    await clear('the page list');
    await p.tapOn('#open-settings');
    await clear('the settings');
    await p.page.keyboard.press('Escape');
    await p.tapOn('.drawer-close');
    await p.tap(await p.centre('.box[data-id="a"] .md h1'));
    await until(async () => (await p.picked()) === 'a');
    await p.tapOn('.box[data-id="a"] .menu-trigger');
    await clear('the menu of a box');
    await p.page.keyboard.press('Escape');
    // From any height, also where the menu just does not fit above the finger.
    for (let y = height - 30; y > 60; y -= 30) {
      await p.inPage(([x, y]) => { document.querySelector('.box[data-id="a"] .box-bar').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y })); }, [width - 30, y]);
      await p.frame();
      await p.frame();
      const r = await p.page.locator('.menu-pop:popover-open').boundingBox();
      if (r.y >= inset.top && r.y + r.height <= height - inset.bottom && r.x >= inset.left && r.x + r.width <= width - inset.right) continue;
      check(`…wherever the menu is opened (${way})`, false, `at ${y}: ${JSON.stringify(r)}`);
      break;
    }
    await p.page.keyboard.press('Escape');
    await p.tapOn('.box[data-id="a"] .touch-edit');
    await until(async () => (await p.editing()) === 'a');
    await clear('writing');
    // The button for the language of a code block comes with the new editor.
    if (await p.page.locator('.code-lang').count()) {
      const size = await p.inPage(reach, '.code-lang');
      check('…a thumb hits the language of a code block', Math.min(...size) >= 44, String(size));
      await p.tapOn('.code-lang');
      await clear('the languages');
    }
    await p.shot(`notch-${way}`);
    await p.close();
  }
  for (const [name, title] of [['iPad (gen 7)', 'upright'], ['iPad (gen 7) landscape', 'sideways']]) {
    const p = await on(device(name));
    const r = await p.page.locator('.sidebar').boundingBox();
    check(`a tablet keeps the page list (${title})`, r.x === 0 && r.width === 250 && !(await p.is('.drawer-toggle')) && !(await p.inPage(() => document.querySelector('.sidebar').inert)));
    const titleBox = await p.page.locator('#page-title').boundingBox();
    check(`…and the title has room (${title})`, titleBox.width >= 200 && !(await p.inPage(tooWide)), `${titleBox.width} ${await p.inPage(tooWide)}`);
    await p.shot(`tablet-${title}`);
    await p.close();
  }

  // ---------- on the home screen ----------
  {
    const get = async (file) => { const r = await fetch(t.url + file); return { type: r.headers.get('content-type'), ok: r.ok, body: Buffer.from(await r.arrayBuffer()) }; };
    const html = (await get('')).body.toString();
    const manifest = await get('manifest.json');
    check('the manifest is there, as JSON', manifest.ok && /^application\/(manifest\+)?json/.test(manifest.type), manifest.type);
    const { name, short_name: short, display, start_url: start, icons, background_color: back, theme_color: theme } = JSON.parse(manifest.body);
    check('…with what an app on the home screen needs', name && short && display === 'standalone' && start === '/' && back && theme);
    for (const { src, sizes, type } of icons) {
      const icon = await get(src.replace(/^\//, ''));
      // A PNG says its size in its first bytes.
      const size = icon.body.subarray(1, 4).toString() === 'PNG' ? `${icon.body.readUInt32BE(16)}x${icon.body.readUInt32BE(20)}` : 'any';
      check(`…icon ${src}`, icon.ok && icon.type === type && size === sizes, `${icon.type} ${size}`);
    }
    check('…one of them 192, one 512, one to be cut into a shape', ['192x192', '512x512'].every((s) => icons.some((i) => i.sizes === s)) && icons.some((i) => i.purpose?.includes('maskable')));
    const apple = /rel="apple-touch-icon" href="([^"]+)"/.exec(html)?.[1];
    const touch = await get(apple);
    check('…and one for the iPhone', touch.ok && touch.type === 'image/png' && touch.body.readUInt32BE(16) === 180);

    const p = await on(IPHONE, 'Two');
    check('the bar with the clock takes the colour of the theme', await p.inPage(() => [...document.querySelectorAll('meta[name="theme-color"]')].every((m) => m.content === '#1f1f1e')));
    await p.page.goto('about:blank');
    await p.page.goto(t.url);
    check('opened from the home screen, the app goes on with the last page', await until(async () => (await p.page.title()).startsWith('Two')), await p.page.title());
    await p.page.addInitScript(() => { if (window === top && location.pathname === '/' && !location.hash) localStorage.setItem('canvas-notes:last-page', 'Gone'); });
    await p.page.goto('about:blank');
    await p.page.goto(t.url);
    check('…or with the first one, if that is gone', await until(async () => (await p.page.title()).startsWith('Empty')) && !fs.existsSync(path.join(t.vault, 'Gone.md')), await p.page.title());
    await p.open('One');

    // Switching to another app while writing: what was typed is sent at once, not after a pause.
    await p.tap(await p.centre('.box[data-id="a"] .md h1'));
    await until(async () => (await p.picked()) === 'a');
    await p.tapOn('.box[data-id="a"] .touch-edit');
    await until(async () => (await p.editing()) === 'a');
    const calls = await p.inPage(async () => {
      const calls = [];
      const real = window.fetch;
      window.fetch = (url, options) => { calls.push({ method: options?.method, keepalive: Boolean(options?.keepalive) }); return real(url, options); };
      document.querySelector('.editor').focus();
      document.execCommand('insertText', false, ' on the train');
      await new Promise((done) => { setTimeout(done, 50); }); // much less than the pause that saves
      Object.defineProperty(document, 'hidden', { value: true, configurable: true });
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      await 0;
      return calls;
    });
    check('switching to another app saves at once what was typed', calls.some((c) => c.method === 'PUT') && await until(() => t.read('One').includes('on the train')), JSON.stringify(calls));
    check('…in a way that outlives the page', calls.some((c) => c.method === 'PUT' && c.keepalive), JSON.stringify(calls));
    await p.close();
  }

  // ---------- with a mouse nothing changed ----------
  {
    // The same page with and without this part of the app: every element in the same place,
    // with the same look.
    const picture = async (without) => {
      const page = await t.newPage();
      if (without) {
        await page.route('**/js/touch.js', (r) => r.fulfill({ contentType: 'text/javascript', body: '' }));
        await page.route('**/css/mobile.css', (r) => r.fulfill({ contentType: 'text/css', body: '' }));
      }
      const h = t.on(page);
      await h.open('One');
      await page.waitForFunction(() => document.querySelectorAll('.box').length === 4);
      await page.mouse.move(150, 200);
      await page.waitForTimeout(300);
      const looks = await page.evaluate(() => {
        const props = ['color', 'backgroundColor', 'fontSize', 'lineHeight', 'padding', 'borderColor', 'borderWidth', 'borderRadius', 'opacity', 'zIndex', 'boxShadow', 'cursor', 'userSelect', 'touchAction', 'pointerEvents'];
        return [...document.querySelectorAll('body *')].filter((el) => el.checkVisibility({ checkVisibilityCSS: true })).map((el) => {
          const r = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          return `${el.tagName} ${el.id || el.className} ${[r.x, r.y, r.width, r.height].map(Math.round)} ${props.map((p) => style[p]).join('|')}`;
        });
      });
      return { page, h, looks };
    };
    const now = await picture(false);
    const before = await picture(true);
    const other = now.looks.filter((line) => !before.looks.includes(line)).concat(before.looks.filter((line) => !now.looks.includes(line)));
    check('a wide window with a mouse looks the same as without all this', !other.length && now.looks.length > 60, other.slice(0, 6).join('\n     '));
    await before.page.context().close();
    const { page, h } = now;
    await page.locator('.box[data-id="a"] .md h1').click();
    check('…a click on a note edits it at once', await page.locator('.box[data-id="a"].editing').count() === 1 && !(await page.locator('.keys').isVisible()));
    await page.keyboard.press('Escape');
    await page.mouse.click(1100, 700);
    check('…a click on empty canvas starts a note', await until(() => page.locator('.editor').count()));
    await page.keyboard.press('Escape');
    await h.open('One');
    await page.locator('.box[data-id="a"] .md h1').hover();
    await page.locator('.box[data-id="a"] .box-bar').click({ button: 'right', position: { x: 30, y: 10 } });
    check('…a right-click on a box’s bar opens its menu at the pointer', await until(() => page.locator('.menu-pop:popover-open:not(.js-pos)').count()));
    await page.context().close();
  }
});

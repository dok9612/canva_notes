// Phones and tablets. The touches go in where a real screen's touches do (the browser's own
// input pipeline), so it is the browser that decides what scrolls, as on a phone.
'use strict';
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
  for (const [engine, before] of [
    ['', null],
    // iPhones have no CSS zoom worth the name; the app scales the canvas there (see zoom.js).
    [' (as on an iPhone)', (page) => page.addInitScript(() => { window.GestureEvent = class extends UIEvent {}; })],
  ]) {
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
    await p.tapOn('.embed-exit');
    check('“Done” is the way out', !(await p.is('.embed-exit')) && !(await p.inPage(() => document.querySelector('.embed-live, .touch-active'))));
    await p.swipe({ x: spot.x, y: spot.y + 60 }, { x: spot.x, y: spot.y - 60 });
    await t.sleep(200);
    check('…and a finger over the file scrolls the canvas again', (await p.scroll())[1] > 380, String(await p.scroll()));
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
    await t.sleep(450); // not a double tap
    await p.tap(text);
    check('a second tap edits it', await until(async () => (await p.editing()) === 'a'));
    check('the keyboard row and “Done” are there', await p.is('.keys') && await p.is('.edit-done'));
    await p.shot('editing');
    await p.page.keyboard.type(' and more');
    await p.tapOn('.edit-done');
    check('“Done” ends it', await until(async () => (await p.editing()) === '') && !(await p.is('.keys')));
    check('…and it is saved', await until(() => t.read('One').includes('and more')));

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
    const key = (name) => p.page.getByRole('toolbar', { name: 'More keys' }).getByRole('button', { name, exact: true }).tap();
    await key('List');
    await p.page.keyboard.type('milk');
    await key('Task');
    await p.page.keyboard.type('bread');
    check('“List” and “Task” start a line', (await value()) === '- milk\n- [ ] bread', JSON.stringify(await value()));
    await key('`');
    await key('[');
    check('a bracket and a backtick go in where the cursor is', (await value()).endsWith('bread`['), JSON.stringify(await value()));
    await key('Undo');
    check('“Undo” takes back what was put in last', await until(async () => /bread`?$/.test(await value())), JSON.stringify(await value()));
    check('the cursor never left the text', await p.inPage(() => document.activeElement.matches('.editor')));
    await key('Code block');
    await p.page.keyboard.type('x = 1');
    check('“Code block” starts one on a line of its own', /bread`?\n```\w*\nx = 1/.test(await value()), JSON.stringify(await value()));
    await p.tapOn('.edit-done');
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

  // ---------- things in a box that do their own job ----------
  {
    const p = await on(PIXEL);
    const task = await p.centre('.box[data-id="a"] .task-item input');
    await p.tap({ x: task.x - 14, y: task.y - 6 });
    check('a tap on or near a task ticks it at once', await until(() => t.read('One').includes('- [x] first')) && (await p.picked()) === '');
    await p.page.evaluate(() => { window.copied = ''; navigator.clipboard.writeText = async (text) => { window.copied = text; }; });
    await p.tapOn('.box[data-id="a"] .copy-btn');
    check('a copy button works at once', await until(() => p.inPage(() => window.copied.includes('let x = 1'))) && (await p.picked()) === '');
    await p.tapOn('.box[data-id="a"] .wikilink');
    check('a link works at once', await until(() => p.page.title().then((s) => s.startsWith('Two'))));
    await p.close();
  }
});

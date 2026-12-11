// Snapping with guide lines, resizing from every side, putting a drag back, and lining boxes
// up from a menu, all with real drags in a real browser. The geometry by itself is tested in
// test/snap.test.js.
//   TEST_PORT=4900 node test/ui/snap.js        (SHOTS=/some/folder for pictures)
'use strict';
const { run } = require('../harness');

const text = (id, x, y, w, h = 0, words = id, more = '') => `<!-- box id=${id} x=${x} y=${y} w=${w}${h ? ` h=${h}` : ''}${more} -->\n${words}\n`;
const embed = (id, x, y, w, h) => `<!-- box id=${id} x=${x} y=${y} w=${w} h=${h} type=html -->\n![[assets/card.html]]\n`;
const group = (id, x, y, w, h, more = '') => `<!-- box id=${id} x=${x} y=${y} w=${w} h=${h} type=group title="Things"${more} -->\n`;
const page = (...boxes) => boxes.join('\n');

// Longer than its frame, so that it has a scrollbar.
const CARD = '<!doctype html><meta name="color-scheme" content="light dark"><style>body{margin:0;padding:12px;font:14px system-ui;height:2000px}</style><b>Card</b>';
const NOTE = 'A note with enough words in it to need a few lines when its box is as narrow as this one.';

// The first in the alphabet opens first: it must not hold a group (see the stand-in below).
const pages = {
  Lines: page(text('a', 100, 100, 300, 120), text('b', 520, 300, 200, 70), text('m', 800, 500, 180, 90)),
  Gaps: page(text('a', 60, 100, 200, 100), text('b', 310, 100, 150, 100), text('m', 700, 450, 140, 100)),
  Back: page(text('a', 100, 100, 300, 120), text('m', 520, 400, 180, 90)),
  Far: page(text('m', 300, 200, 180, 90), text('f', 420, 2300, 260, 100), text('end', 60, 3600, 200)),
  Alone: page(embed('e', 300, 300, 300, 200)),
  Note: page(text('n', 300, 250, 260, 0, NOTE)),
  Sizes: page(text('a', 60, 100, 320, 130), text('b', 500, 400, 200, 90), embed('e', 60, 400, 250, 110)),
  Group: page(group('g', 100, 150, 600, 420), text('in', 164, 210, 200, 80, 'in', ' group=g'), text('m', 420, 400, 140, 60, 'm', ' group=g'), text('o', 913, 60, 140)),
  Folded: page(group('g', 100, 100, 500, 400, ' collapsed=1'), text('hid', 333, 250, 200, 80, 'hid', ' group=g'), text('m', 700, 600, 140, 60)),
  Rows: page(text('a', 100, 100, 200, 80), text('b', 390, 160, 140, 100), text('c', 700, 220, 160, 60), group('g', 100, 400, 300, 200), text('in', 150, 480, 180, 60, 'in', ' group=g')),
  Many: page(...Array.from({ length: 500 }, (_, i) => text(`n${i}`, (i % 25) * 180, 60 + Math.floor(i / 25) * 130, 140 + ((i * 37) % 30), 40 + ((i * 53) % 50)))),
};

run('snap', { pages, files: { 'assets/card.html': CARD }, settings: { snap: true } }, async (t) => {
  const { page: view, check, until } = t;
  const eq = (label, got, want) => check(label, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);

  // ---------- looking ----------
  const at = async (id, on = t) => { const b = await on.box(id); return b && [b.x, b.y, b.w, b.h]; };
  /** The guides on screen, such as "edge x 100 from 100 to 590". */
  const guides = () => view.evaluate(() => [...document.querySelectorAll('.guide')].map((g) => {
    const { axis, at: place, from, to } = g.dataset;
    return `${g.getAttribute('class').replace('guide guide-', '')} ${axis} ${place} from ${from} to ${to}`;
  }).sort());
  const attrs = (name, id) => new RegExp(`<!-- box id=${id} (.*?) -->`).exec(t.read(name))?.[1] || '';
  const saved = (name, id, want) => until(() => attrs(name, id) === want);
  const boxOnScreen = (id) => view.locator(t.boxSel(id)).boundingBox();
  // What undo and saving would hear of.
  await view.evaluate(async () => {
    window.changes = [];
    (await import('/js/core.js')).on('change', ({ label }) => window.changes.push(label));
  });
  const changes = () => view.evaluate(() => window.changes.splice(0));
  const state = (key) => view.evaluate(async (key) => (await import('/js/core.js')).state[key], key);

  // ---------- doing ----------
  const zoomTo = (z) => view.evaluate(async (z) => {
    (await import('/js/zoom.js')).setCanvasZoom(z);
    document.getElementById('scroller').scrollTo(0, 0);
  }, z);
  /** Put a box somewhere without a drag, to start a test from. */
  const put = (id, rect) => view.evaluate(async ([id, rect]) => {
    const { state } = await import('/js/core.js');
    const record = state.boxes.get(id);
    Object.assign(record.box, rect);
    (await import('/js/canvas.js')).place(record);
  }, [id, rect]);
  /** Drag a box by its handle so that, without snapping, it would end at (x, y). */
  const moveTo = async (id, x, y, opts) => {
    const [fromX, fromY] = await at(id);
    const zoom = await state('zoom');
    const r = await boxOnScreen(id);
    await view.mouse.move(r.x + 4, r.y + 4); // its bar shows
    const h = await view.locator(`${t.boxSel(id)} .box-handle`).boundingBox();
    const from = { x: h.x + h.width / 2, y: h.y + h.height / 2 };
    await t.drag(from, { x: from.x + (x - fromX) * zoom, y: from.y + (y - fromY) * zoom }, opts);
  };
  /** A point 4 pixels outside a side or corner of a box: n, s, w, e, nw, … past the bar. */
  const sideOf = async (id, side) => {
    const r = await boxOnScreen(id);
    await view.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
    const top = await view.evaluate((sel) => (document.querySelector(`${sel} > .box-bar`) || document.querySelector(sel)).getBoundingClientRect().top, t.boxSel(id));
    return {
      x: side.includes('w') ? r.x - 4 : side.includes('e') ? r.x + r.width + 4 : r.x + r.width / 2 + 30,
      y: side.includes('n') ? top - 4 : side.includes('s') ? r.y + r.height + 4 : r.y + r.height / 2,
    };
  };
  const pull = async (id, side, dx, dy, opts) => {
    const from = await sideOf(id, side);
    await t.drag(from, { x: from.x + dx, y: from.y + dy }, opts);
  };
  let seen;
  let where;
  const look = async () => { seen = await guides(); };

  // ---------- moving: lines ----------
  await t.open('Lines');
  await moveTo('m', 104, 500, { hold: async () => { await look(); where = await at('m'); await t.shot('edge'); } });
  eq('a drag that ends 4 px off an edge lands exactly on it', await at('m'), [100, 500, 180, 90]);
  eq('it was there before the release', where, [100, 500, 180, 90]);
  eq('a guide ran through both boxes', seen, ['edge x 100 from 100 to 590']);
  eq('and is gone after the drag', [await guides(), await view.locator('.lined-up').count()], [[], 0]);
  check('the file says so', await saved('Lines', 'm', 'x=100 y=500 w=180 h=90'), attrs('Lines', 'm'));
  eq('it was one change', await changes(), ['Move']);
  for (const [name, x, y, want, guide] of [
    ['centres', 165, 500, [160, 500], 'centre x 250 from 100 to 590'],
    ['right edges', 216, 500, [220, 500], 'edge x 400 from 100 to 590'],
    ['tops', 800, 97, [800, 100], 'edge y 100 from 100 to 980'],
    ['middles', 800, 118, [800, 115], 'centre y 160 from 100 to 980'],
    ['bottoms', 800, 126, [800, 130], 'edge y 220 from 100 to 980'],
  ]) {
    await moveTo('m', x, y, { hold: look });
    eq(`${name} line up`, [(await at('m')).slice(0, 2), seen], [want, [guide]]);
  }
  await moveTo('m', 524, 104, { hold: async () => { await look(); await t.shot('both-axes'); } });
  eq('both ways at once, each with a box of its own', [(await at('m')).slice(0, 2), seen], [[520, 100], ['edge x 520 from 100 to 370', 'edge y 100 from 100 to 700']]);

  // A slow hand passing a line: the box stops there once, and never goes back.
  await put('m', { x: 60, y: 500 });
  const path = [];
  await moveTo('m', 88, 500, { hold: async () => {
    const r = await view.locator(`${t.boxSel('m')} .box-handle`).boundingBox();
    for (let i = 0; i <= 26; i++) {
      await view.mouse.move(r.x + r.width / 2 + i, r.y + r.height / 2);
      path.push((await at('m'))[0]);
    }
  } });
  check('passing a line slowly, it stops once and does not shiver', path.every((x, i) => !i || x >= path[i - 1])
    && path.filter((x) => x === 100).length >= 10 && path[0] === 88 && path.at(-1) === 114, path.join(' '));

  // ---------- at every zoom ----------
  await put('b', { x: 1200, y: 1500 });
  for (const z of [0.5, 1, 2]) {
    await zoomTo(z);
    await put('m', { x: 330, y: 270 });
    const line = {};
    await moveTo('m', 100 + 5 / z, 270, { hold: async () => {
      Object.assign(line, await view.evaluate((sel) => {
        const g = document.querySelector('.guide-edge').getBoundingClientRect();
        const b = document.querySelector(sel).getBoundingClientRect();
        return { off: g.left - b.left, above: b.top - g.top, length: g.height };
      }, t.boxSel('a')));
      await t.shot(`zoom-${z * 100}`);
    } });
    eq(`at ${z * 100}%, 5 pixels away is near enough`, (await at('m')).slice(0, 2), [100, 270]);
    check(`at ${z * 100}%, the guide stands on the edge and runs a little past the boxes`,
      Math.abs(line.off - 0.5) <= 0.6 && Math.abs(line.above - 14) <= 1.1 && Math.abs(line.length - 260 * z - 28) <= 2, JSON.stringify(line));
    await moveTo('m', 100 + 9 / z, 270);
    check(`at ${z * 100}%, 9 pixels away it is free again`, Math.abs((await at('m'))[0] - 100 - 9 / z) <= 0.5, String(await at('m')));
  }
  await zoomTo(1);

  // ---------- equal spaces ----------
  await t.open('Gaps');
  await moveTo('m', 514, 103, { hold: async () => { await look(); await t.shot('gaps'); } });
  eq('a third box keeps the space between the first two', await at('m'), [510, 100, 140, 100]);
  eq('both spaces are marked', seen.filter((g) => g.startsWith('gap')), ['gap x 150 from 260 to 310', 'gap x 150 from 460 to 510']);
  await put('b', { x: 60, y: 240, w: 200, h: 60 });
  await moveTo('m', 64, 343, { hold: look });
  eq('in a column too', [(await at('m')).slice(0, 2), seen.filter((g) => g.startsWith('gap'))], [[60, 340], ['gap y 130 from 200 to 240', 'gap y 130 from 300 to 340']]);
  await put('b', { x: 660, y: 120, w: 150, h: 100 });
  await moveTo('m', 394, 103, { hold: async () => { await look(); await t.shot('half-way'); } });
  eq('half way between two boxes', [(await at('m'))[0], seen.filter((g) => g.startsWith('gap'))], [390, ['gap x 160 from 260 to 390', 'gap x 160 from 530 to 660']]);

  // ---------- turning it off ----------
  await t.open('Lines');
  await put('m', { x: 800, y: 500 });
  await moveTo('m', 104, 500, { modifiers: ['Alt'], hold: look });
  eq('with Alt held a box goes exactly where it is put', [(await at('m'))[0], seen], [104, []]);
  await put('m', { x: 800, y: 500 });
  const steps = [];
  await moveTo('m', 104, 500, { hold: async () => {
    const note = async () => steps.push([(await at('m'))[0], (await guides()).length]);
    await note();
    await view.keyboard.down('Alt');
    await note();
    await view.keyboard.up('Alt');
    await note();
  } });
  eq('Alt works in the middle of a drag, for as long as it is held', steps, [[100, 1], [104, 0], [100, 1]]);
  const hint = () => view.locator(`${t.boxSel('m')} .box-handle`).getAttribute('title');
  check('the handle says so', / Hold (Option|Alt) to turn snapping off\.$/.test(await hint()), await hint());
  const setSnap = async () => {
    await view.locator('#open-settings').click();
    await view.locator('#settings input[name="snap"]').click();
    await view.keyboard.press('Escape');
  };
  await setSnap();
  await put('m', { x: 800, y: 500 });
  await moveTo('m', 104, 500, { hold: look });
  eq('the setting turns it off altogether', [(await at('m'))[0], seen], [104, []]);
  check('and then the handle says nothing of it', !/snapping/.test(await hint()), await hint());
  await setSnap();
  await put('m', { x: 800, y: 500 });
  await moveTo('m', 104, 500);
  eq('and on again', (await at('m'))[0], 100);

  // ---------- the keyboard ----------
  await put('m', { x: 88, y: 500 });
  await view.locator(`${t.boxSel('m')} .box-handle`).focus();
  await view.keyboard.press('ArrowRight');
  eq('arrow keys move by exact steps, lines or not', (await at('m'))[0], 103);
  await view.keyboard.press('Shift+ArrowLeft');
  eq('Shift and an arrow key by one', (await at('m'))[0], 102);
  await view.locator(`${t.boxSel('m')} .box-resize`).focus();
  await view.keyboard.press('ArrowRight');
  await view.keyboard.press('ArrowDown');
  eq('on the grip they resize, a text box in height too', await at('m'), [102, 500, 195, 105]);

  // ---------- putting a drag back ----------
  await t.open('Back');
  await t.sleep(700); // anything that was still being saved is
  const before = t.read('Back');
  const count = (await t.boxIds()).length;
  await changes();
  const escape = async () => {
    where = await at('m');
    await view.keyboard.press('Escape');
    await view.mouse.move(900, 700, { steps: 4 });
  };
  await moveTo('m', 104, 300, { hold: escape });
  check('(the box had moved)', where[0] === 100, String(where));
  eq('Escape puts a moved box back, and the rest of the drag does nothing', [await at('m'), await guides()], [[520, 400, 180, 90], []]);
  await pull('m', 'se', 90, 70, { hold: escape });
  check('(the box had grown)', where[2] === 270 && where[3] === 160, String(where));
  eq('Escape puts a resized box back', await at('m'), [520, 400, 180, 90]);
  eq('the click that follows does nothing', [(await t.boxIds()).length, await state('editing')], [count, null]);
  eq('nothing was changed or saved', [await changes(), await state('dirty'), t.read('Back') === before], [[], false, true]);
  await moveTo('m', 561, 437);
  eq('the next drag is an ordinary one', (await at('m')).slice(0, 2), [561, 437]);

  // A phone call, an alert: the browser takes the finger away.
  const phone = await t.newPage({ hasTouch: true });
  const touch = t.on(phone);
  await touch.open('Back');
  await phone.waitForSelector(t.boxSel('m'));
  where = await at('m', touch);
  await phone.locator(`${t.boxSel('m')} .box-handle`).focus();
  const grip = await phone.locator(`${t.boxSel('m')} .box-handle`).boundingBox();
  const finger = await phone.context().newCDPSession(phone);
  const send = (type, dx, dy) => finger.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchCancel' ? [] : [{ x: grip.x + grip.width / 2 + dx, y: grip.y + 10 + dy }] });
  await send('touchStart', 0, 0);
  for (let i = 1; i <= 6; i++) await send('touchMove', i * 10, i * 7);
  check('(a finger moves a box)', await until(async () => (await at('m', touch))[0] > where[0] + 40), String(await at('m', touch)));
  await send('touchCancel');
  check('when the pointer is taken away, the box goes back', await until(async () => String(await at('m', touch)) === String(where)), String(await at('m', touch)));
  await phone.close();

  // ---------- scrolling during a drag ----------
  await t.open('Far');
  const scrolled = (top) => until(() => view.evaluate((top) => Math.abs(document.getElementById('scroller').scrollTop - top) < 1, top));
  await moveTo('m', 424, 260, { hold: async () => {
    await view.mouse.wheel(0, 1900);
    await scrolled(1900);
    await until(async () => (await guides()).length);
    await look();
  } });
  eq('a box dragged far down snaps to what is there', [(await at('m')).slice(0, 2), seen], [[420, 2160], ['edge x 420 from 2160 to 2400']]);
  await moveTo('m', 500, 2200, { hold: async () => {
    await view.mouse.wheel(0, -900);
    await scrolled(1000);
    await view.keyboard.press('Escape');
  } });
  check('Escape also goes back to where the canvas was', await scrolled(1900));
  eq('with the box in its old place', (await at('m')).slice(0, 2), [420, 2160]);
  await put('m', { x: 300, y: 200 });
  await view.evaluate(() => document.getElementById('scroller').scrollTo(0, 0));
  await pull('m', 's', 0, 40, { hold: async () => {
    await view.mouse.wheel(0, 1200);
    await scrolled(1200);
    await view.mouse.move(500, 400);
    await view.mouse.move(500, 410);
  } });
  check('a side can be dragged as far', (await at('m'))[3] > 1200, String(await at('m')));

  // ---------- every side and corner ----------
  await t.open('Alone');
  const under = (p) => view.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    const side = el.closest('.box-side');
    if (side) return `${side.dataset.side} ${getComputedStyle(el).cursor}`;
    return el.id === 'surface' ? 'canvas' : el.closest('.box-bar') ? 'bar' : el.closest('.box-resize') ? 'grip' : el.tagName.toLowerCase();
  }, p);
  const CURSOR = { n: 'ns', s: 'ns', w: 'ew', e: 'ew', nw: 'nwse', se: 'nwse', ne: 'nesw', sw: 'nesw' };
  for (const side of Object.keys(CURSOR)) {
    await put('e', { x: 300, y: 300, w: 300, h: 200 });
    const cursor = await under(await sideOf('e', side));
    await pull('e', side, 37, -23);
    eq(`side ${side}: the right cursor, and only what it is for moves`, [cursor, await at('e')], [`${side} ${CURSOR[side]}-resize`, [
      300 + (side.includes('w') ? 37 : 0), 300 - (side.includes('n') ? 23 : 0),
      300 + (side.includes('w') ? -37 : side.includes('e') ? 37 : 0), 200 + (side.includes('n') ? 23 : side.includes('s') ? -23 : 0),
    ]]);
  }
  check('the new size is saved', await saved('Alone', 'e', 'x=337 y=300 w=263 h=177 type=html'), attrs('Alone', 'e'));
  await put('e', { x: 300, y: 300, w: 300, h: 200 });
  await pull('e', 'w', 250, 0);
  eq('a side stops at the smallest size, and the other side stays', await at('e'), [460, 300, 140, 200]);
  await put('e', { x: 300, y: 300, w: 300, h: 200 });
  await pull('e', 'nw', -420, -400);
  eq('and at the edge of the canvas', await at('e'), [0, 30, 600, 470]);
  await put('e', { x: 300, y: 300, w: 300, h: 200 });
  await pull('e', 'se', 150, 10, { modifiers: ['Shift'] });
  eq('Shift keeps the proportions of an embedded file', await at('e'), [300, 300, 450, 300]);

  // ---------- what the strips cover ----------
  await put('e', { x: 300, y: 300, w: 300, h: 200 });
  let r = await boxOnScreen('e');
  await view.mouse.move(r.x + 100, r.y + 100);
  const inside = [[r.width - 3, 80], [3, 80], [120, r.height - 3], [120, 3]];
  eq('not the embedded file, nor its scrollbar', await Promise.all(inside.map(([x, y]) => under({ x: r.x + x, y: r.y + y }))), ['iframe', 'iframe', 'iframe', 'iframe']);
  const bar = await view.locator(`${t.boxSel('e')} > .box-bar`).boundingBox();
  const onBar = [[3, 13], [bar.width / 2, 3], [bar.width / 2, 24], [bar.width - 3, 13]];
  eq('nor the bar above', await Promise.all(onBar.map(([x, y]) => under({ x: bar.x + x, y: bar.y + y }))), ['bar', 'bar', 'bar', 'bar']);
  await t.open('Note');
  r = await boxOnScreen('n');
  await view.mouse.move(r.x + 500, r.y + 300);
  const around = [[-7, 40], [r.width + 7, 40], [120, r.height + 7], [120, -7]];
  eq('8 pixels around a box', await Promise.all(around.map(([x, y]) => under({ x: r.x + x, y: r.y + y }))), ['w ew-resize', 'e ew-resize', 's ns-resize', 'n ns-resize']);
  const beyond = [[-11, 40], [r.width + 11, 40], [120, r.height + 11], [120, -16], [-7, -20]];
  eq('and no more, also where the bar will be', await Promise.all(beyond.map(([x, y]) => under({ x: r.x + x, y: r.y + y }))), beyond.map(() => 'canvas'));
  const letters = await view.evaluate((sel) => {
    const range = document.createRange();
    range.selectNodeContents(document.querySelector(`${sel} p`));
    return [...range.getClientRects()].flatMap((q) => [{ x: q.left + 1, y: q.top + 3 }, { x: q.right - 1, y: q.bottom - 3 }]);
  }, t.boxSel('n'));
  eq('nor any of the text', new Set(await Promise.all(letters.map(under))).size === 1 && await under(letters[0]), 'p');
  const marks = (side) => view.evaluate((sel) => {
    const { content, opacity } = getComputedStyle(document.querySelector(sel), '::after');
    return content !== 'none' && opacity === '1';
  }, `${t.boxSel('n')} > .box-side[data-side="${side}"]`);
  check('no marks on a box that is left alone', !(await marks('w')));
  await view.mouse.move(r.x + 100, r.y + 40);
  check('they show under the pointer', await until(() => marks('w')));

  // ---------- the height of a text box ----------
  const tall = async () => (await at('n'))[3];
  const natural = await tall();
  await pull('n', 's', 0, 80);
  eq('a text box can be made taller than its text', await at('n'), [300, 250, 260, natural + 80]);
  check('that is saved as its least height', await saved('Note', 'n', `x=300 y=250 w=260 h=${natural + 80}`), attrs('Note', 'n'));
  await pull('n', 's', 0, -400);
  eq('but not less tall', await tall(), natural);
  check('then the file does not name a height', await saved('Note', 'n', 'x=300 y=250 w=260'), attrs('Note', 'n'));
  await pull('n', 'w', 80, 0);
  where = await at('n');
  check('a narrower box gets taller, so no text is cut off', where[0] === 380 && where[2] === 180 && where[3] > natural
    && await view.evaluate((sel) => { const b = document.querySelector(sel); return b.scrollHeight <= b.clientHeight; }, `${t.boxSel('n')} .box-body`), String(where));
  const now = where[3];
  await pull('n', 'n', 0, -60);
  eq('pulled up, its bottom stays', await at('n'), [380, 190, 180, now + 60]);
  let edge = await sideOf('n', 's');
  await view.mouse.dblclick(edge.x, edge.y);
  eq('a double-click on the bottom makes it as tall as its text', await at('n'), [380, 190, 180, now]);
  check('in the file too', await saved('Note', 'n', 'x=380 y=190 w=180'), attrs('Note', 'n'));
  await pull('n', 's', 0, 50);
  edge = await sideOf('n', 'n');
  await view.mouse.dblclick(edge.x, edge.y);
  eq('a double-click on the top does the same', await at('n'), [380, 190, 180, now]);
  await pull('n', 'se', 80, 4);
  eq('a corner pulled sideways changes the width alone', [(await at('n'))[2], await tall() === natural], [260, true]);

  // ---------- resizing while writing ----------
  await view.locator(`${t.boxSel('n')} p`).click();
  await until(() => state('editing'));
  await pull('n', 'e', 60, 0);
  const writing = () => view.evaluate(() => Boolean(document.activeElement.closest('.box.editing .box-body')));
  eq('resizing a box does not interrupt writing in it', [await state('editing'), await writing(), (await at('n'))[2]], ['n', true, 320]);
  await view.keyboard.press('Escape');
  await view.mouse.click(900, 700);
  const fresh = await state('editing');
  await pull(fresh, 'e', -100, 0);
  eq('not even in a box that is still empty', [await state('editing'), await writing(), (await at(fresh))?.[2]], [fresh, true, 380]);
  await view.keyboard.press('Escape');

  // ---------- snapping while resizing ----------
  await t.open('Sizes');
  await pull('e', 'e', 66, 0, { hold: async () => { await look(); await t.shot('same-width'); } });
  eq('a side dragged to 4 px off an edge lands on it', await at('e'), [60, 400, 320, 110]);
  eq('the edge shows a line, and an equal width is marked on both boxes', seen, ['edge x 380 from 100 to 510', 'size x 230 from 60 to 380', 'size x 510 from 60 to 380']);
  await put('e', { w: 250 });
  await pull('b', 'e', 117, 0, { hold: look });
  eq('a width snaps to that of another box', [await at('b'), seen], [[500, 400, 320, 90], ['size x 230 from 60 to 380', 'size x 490 from 500 to 820']]);
  await put('b', { w: 200 });
  await pull('b', 's', 0, 43, { hold: look });
  eq('and so does a height', [await at('b'), seen], [[500, 400, 200, 130], ['size y 380 from 100 to 230', 'size y 700 from 400 to 530']]);
  await put('b', { h: 90 });
  await pull('b', 'nw', -116, -174, { hold: async () => { await look(); await t.shot('corner'); } });
  eq('a corner snaps both ways, and the opposite one stays', await at('b'), [380, 230, 320, 260]);
  await put('b', { x: 500, y: 400, w: 200, h: 90 });
  await pull('b', 'w', -116, 0, { modifiers: ['Alt'], hold: look });
  eq('not with Alt held', [await at('b'), seen], [[384, 400, 316, 90], []]);

  // ---------- groups ----------
  // In a build without group frames, a plain frame that takes its boxes along stands in.
  await view.evaluate(async () => {
    const { kinds } = await import('/js/boxes.js');
    const { state } = await import('/js/core.js');
    const { arrange } = await import('/js/arrange.js');
    if (kinds.group) return;
    kinds.group = { label: 'group', build({ el }) { el.style.zIndex = 0; }, items: () => [] };
    arrange.companions.push((ids) => { for (const { box } of state.boxes.values()) if (ids.has(box.group)) ids.add(box.id); });
  });
  await t.open('Group');
  await moveTo('m', 127, 406, { hold: look });
  eq('a box in a group keeps the usual room to its edge', [(await at('m')).slice(0, 2), seen], [[124, 406], ['gap x 436 from 100 to 124']]);
  await put('m', { x: 420, y: 400 });
  await moveTo('m', 420, 214, { hold: look });
  eq('at the top there is room for its header', [(await at('m')).slice(0, 2), seen.filter((g) => g.startsWith('gap'))], [[420, 210], ['gap y 490 from 150 to 210']]);
  await put('m', { x: 420, y: 400 });
  await moveTo('g', 161, 183, { hold: look });
  eq('a group does not snap to what moves with it', [(await at('g')).slice(0, 2), (await at('in')).slice(0, 2), seen], [[161, 183], [225, 243], []]);
  await moveTo('g', 300, 300, { hold: () => view.keyboard.press('Escape') });
  eq('Escape puts a whole group back', [(await at('g')).slice(0, 2), (await at('in')).slice(0, 2)], [[161, 183], [225, 243]]);
  await put('g', { x: 100, y: 150 });
  await put('in', { x: 164, y: 210 });
  await put('m', { x: 420, y: 400 });
  await pull('g', 'se', 587 - 700, 481 - 570, { hold: look });
  eq('a frame fits itself around its boxes', [(await at('g')), seen], [[100, 150, 484, 334], ['gap x 335 from 560 to 584', 'gap y 362 from 460 to 484']]);
  await t.open('Folded');
  await moveTo('m', 336, 600, { hold: look });
  eq('boxes in a collapsed group are not there to snap to', [(await at('m')).slice(0, 2), seen], [[336, 600], []]);

  // ---------- lining up without dragging ----------
  await t.open('Rows');
  await changes();
  /** Select boxes, look what the menu for several boxes has to offer, and choose some of it. */
  const choose = (ids, ...choice) => view.evaluate(async ([ids, choice]) => {
    const { state, emit } = await import('/js/core.js');
    const { selectionParts } = await import('/js/boxes.js');
    state.selected.clear();
    for (const id of ids) state.selected.add(id);
    emit('select', state.selected);
    const rows = selectionParts.flatMap((part) => part([...state.selected])).filter((item) => /^(Align|Space evenly)$/.test(item.row));
    rows.filter((r) => r.row === choice[0]).flatMap((r) => r.choices).find((item) => item.label === choice[1])?.action();
    return rows.map((r) => `${r.row}: ${r.choices.map((item) => item.label).join(', ')}`);
  }, [ids, choice]);
  const xs = async (...ids) => Promise.all(ids.map(async (id) => (await at(id))[0]));
  const ys = async (...ids) => Promise.all(ids.map(async (id) => (await at(id))[1]));
  const six = ['Align: Left, Centre, Right', 'Align: Top, Middle, Bottom'];
  eq('two boxes can be lined up', await choose(['a', 'b']), six);
  eq('three can be spaced evenly too', await choose(['a', 'b', 'c']), [...six, 'Space evenly: Across, Down']);
  eq('one box alone cannot', await choose(['a']), []);
  const start = async () => { await put('a', { x: 100, y: 100 }); await put('b', { x: 390, y: 160 }); await put('c', { x: 700, y: 220 }); };
  for (const [row, label, read, want] of [
    ['Align', 'Left', xs, [100, 100, 100]], ['Align', 'Centre', xs, [380, 410, 400]], ['Align', 'Right', xs, [660, 720, 700]],
    ['Align', 'Top', ys, [100, 100, 100]], ['Align', 'Middle', ys, [150, 140, 160]], ['Align', 'Bottom', ys, [200, 180, 220]],
    ['Space evenly', 'Across', xs, [100, 430, 700]],
  ]) {
    await start();
    await choose(['a', 'b', 'c'], row, label);
    eq(`${row}: ${label}`, await read('a', 'b', 'c'), want);
  }
  eq('each is one change', await changes(), Array(7).fill('Align'));
  await start();
  await choose(['a', 'b', 'c'], 'Align', 'Left');
  await choose(['a', 'b', 'c'], 'Space evenly', 'Down');
  eq('boxes on top of each other make room', await ys('a', 'b', 'c'), [100, 204, 328]);
  check('and it is saved', await saved('Rows', 'c', 'x=100 y=328 w=160 h=60'), attrs('Rows', 'c'));
  await put('a', { x: 40, y: 100 });
  eq('a group with its boxes counts as one thing', await choose(['g', 'in', 'a'], 'Align', 'Left'), six);
  eq('and they stay together', await xs('a', 'g', 'in'), [40, 40, 90]);
  await view.mouse.move(1200, 800);
  check('selected boxes show their handles', await until(() => view.evaluate((sel) => {
    const { content, opacity } = getComputedStyle(document.querySelector(sel), '::after');
    return content !== 'none' && opacity === '1';
  }, `${t.boxSel('a')} > .box-side[data-side="e"]`)));

  // ---------- hundreds of boxes ----------
  await t.open('Many');
  await zoomTo(0.25);
  let costs;
  await moveTo('n30', 2600, 1300, { hold: async () => {
    // One move in each frame, timed from before the first listener to after the last.
    costs = await view.evaluate(async (sel) => {
      const handle = document.querySelector(sel);
      const times = [];
      for (let i = 0; i < 90; i++) {
        await new Promise(requestAnimationFrame);
        const move = new PointerEvent('pointermove', { pointerId: 1, bubbles: true, clientX: 320 + i * 7, clientY: 160 + i * 5 });
        const from = performance.now();
        handle.dispatchEvent(move);
        times.push(performance.now() - from);
      }
      return times.sort((a, b) => a - b);
    }, `${t.boxSel('n30')} .box-handle`);
  } });
  const cost = (part) => costs[Math.floor(costs.length * part)];
  check(`with 500 boxes in view a pointer event takes ${cost(0.5).toFixed(1)} ms, and 19 in 20 no more than ${cost(0.95).toFixed(1)}`, cost(0.5) < 4, costs.join(' '));
});

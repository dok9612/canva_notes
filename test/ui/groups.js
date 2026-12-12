// Groups in a real browser: making them, what is in them, moving, folding, copying, deleting.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { run, devices } = require('../harness');

const box = (attrs, text = '') => `<!-- box ${attrs} -->\n${text}${text && '\n'}`;
const page = (...boxes) => boxes.join('\n');

// An embedded file that loses its count when it is loaded again, and its place when it is gone.
const COUNTER = `<!doctype html><title>Counter</title><body style="margin:0;height:2000px"><button id="b">Clicked 0</button>
<script>let n = 0; b.onclick = () => { b.textContent = 'Clicked ' + (++n); };</script>`;

const PLAIN = page(
  box('id=a x=72 y=64 w=560', '# Title\n\n- list\n- [ ] task'),
  box('id=b x=700 y=64 w=480 h=200 color=green border=dotted', 'Tall'),
  box('id=c x=700 y=400 w=640 h=300 zoom=0.9 type=html', '![[assets/counter.html]]'),
);

const SPRINT = page(
  box('id=g1 x=72 y=64 w=760 h=440 type=group title="Sprint ideas" color=blue'),
  box('id=a1 x=96 y=124 w=340 group=g1', 'First'),
  box('id=a2 x=96 y=220 w=340 group=g1', 'Second'),
  box('id=e1 x=460 y=124 w=340 h=200 type=html group=g1', '![[assets/counter.html]]'),
  box('id=f1 x=900 y=100 w=300', 'Free'),
  box('id=g2 x=900 y=300 w=440 h=260 type=group title=Later'),
);

const MANY = page(
  box('id=g x=72 y=64 w=1240 h=2400 type=group title=Everything'),
  ...Array.from({ length: 40 }, (_, i) => box(
    `id=n${i} x=${96 + (i % 4) * 300 + (i * 7) % 20} y=${124 + Math.floor(i / 4) * 220 + (i * 13) % 40} w=270 group=g`,
    `### Note ${i}\n${'Some words to fill it. '.repeat(1 + (i % 5))}`,
  )),
);

const options = {
  pages: {
    Plain: PLAIN, Sprint: SPRINT, Many: MANY, New: '',
    Typing: page(
      box('id=g x=72 y=64 w=560 h=300 type=group title=Notes'),
      box('id=a x=96 y=124 w=300 group=g', 'One'),
    ),
    Late: page(
      box('id=g x=72 y=64 w=560 h=200 type=group title=Pictures'),
      box('id=a x=96 y=124 w=300 group=g', 'One\n\n![[assets/tall.svg]]'),
    ),
    Wrap: page(box('id=a x=300 y=200 w=300', 'A'), box('id=b x=640 y=320 w=300', 'B'), box('id=c x=300 y=700 w=300', 'C')),
    Edge: page(box('id=a x=4 y=36 w=300', 'In the corner')),
    Overlap: page(
      box('id=big x=72 y=64 w=900 h=600 type=group title=Big'),
      box('id=small x=400 y=200 w=400 h=300 type=group title=Small'),
      box('id=n x=1100 y=100 w=240', 'Note'),
    ),
    Zoom: page(
      box('id=g x=200 y=100 w=600 h=400 type=group title="A title to read" color=teal'),
      box('id=in x=224 y=160 w=300 group=g', 'Inside'),
      box('id=out x=900 y=120 w=240', 'Outside'),
    ),
    Tidy: page(
      box('id=g x=72 y=64 w=800 h=700 type=group title=Messy'),
      box('id=a x=90 y=130 w=340 group=g', 'A'),
      box('id=b x=120 y=300 w=340 group=g', 'B\n\nwith more\n\nlines'),
      box('id=c x=480 y=150 w=340 group=g', 'C'),
      box('id=d x=470 y=400 w=340 group=g', 'D'),
    ),
    Wide: page(
      box('id=g x=72 y=64 w=500 h=400 type=group title=Narrow'),
      box('id=a x=90 y=130 w=400 group=g', 'A'),
      box('id=b x=500 y=130 w=400 group=g', 'B'),
    ),
    Other: page(
      box('id=g x=72 y=64 w=500 h=300 type=group title=Mine', 'Written by another program'),
      box('id=lost x=700 y=64 w=300 group=gone', 'Its group is gone'),
      box('id=h x=72 y=600 w=-5 h=lots type=group color=nope', ''),
    ),
    Order: page(
      box('id=last x=96 y=300 w=300 group=g', 'Last'),
      box('id=before x=72 y=40 w=300', 'Before'),
      box('id=g x=72 y=120 w=800 h=400 type=group title=Middle'),
      box('id=right x=440 y=184 w=300 group=g', 'Right'),
      box('id=left x=96 y=180 w=300 group=g', 'Left'),
      box('id=after x=72 y=600 w=300', 'After'),
    ),
    Colours: page(...['', 'gray', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink'].map((color, i) => (
      box(`id=c${i} x=${72 + (i % 4) * 340} y=${64 + Math.floor(i / 4) * 220} w=300 h=180 type=group title="${color || 'None'}"${color && ` color=${color}`}`)))),
  },
  files: {
    'assets/counter.html': COUNTER,
    'assets/tall.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="400"><rect width="200" height="400" fill="teal"/></svg>',
  },
  context: { viewport: { width: 1700, height: 1000 } },
};

const { defaultBrowserType, ...touchScreen } = devices['Pixel 7'];

/** One finger, put in where a real screen's touches go in: the browser decides what scrolls. */
async function fingers(page) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type, ...points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(({ x, y }) => ({ x, y })) });
  const frame = () => page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => done()); }));
  return {
    async tap(at) { await send('touchStart', at); await send('touchEnd'); await frame(); },
    async swipe(from, to) {
      await send('touchStart', from);
      for (let i = 1; i <= 12; i += 1) {
        await send('touchMove', { x: from.x + (to.x - from.x) * i / 12, y: from.y + (to.y - from.y) * i / 12 });
        await frame();
      }
      await send('touchEnd');
    },
  };
}

run('groups', options, async (t) => {
  const { check, until, vault } = t;
  const { parsePage } = await import('../../public/js/format.js');
  const win = t.page;

  // ---------- helpers ----------
  const inFile = (id) => Object.fromEntries(parsePage(t.read(id)).map((b) => [b.id, b]));
  const saved = (id, test) => until(() => test(inFile(id)));
  const sel = t.boxSel;
  const part = (id, what) => win.locator(`${sel(id)} > .group-bar > ${what}`);
  const title = (id) => part(id, '.group-title');
  const centre = async (locator) => {
    const r = await locator.boundingBox();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  };
  const pull = async (locator, dx, dy, opts) => {
    // Go there first, then aim, as a person does: the buttons of a group come with the pointer.
    const near = await centre(locator);
    await win.mouse.move(near.x, near.y);
    const from = await centre(locator);
    await t.drag(from, { x: from.x + dx, y: from.y + dy }, opts);
  };
  const dragGroup = (id, dx, dy, opts) => pull(part(id, '.box-handle'), dx, dy, opts);
  const resize = (id, dx, dy, opts) => pull(win.locator(`${sel(id)} > .box-resize`), dx, dy, opts);
  const menu = async (id, label) => {
    await win.locator(`${sel(id)} > .group-bar`).hover();
    await part(id, '.menu-trigger').click();
    if (label) await t.choose(label);
  };
  /** A spot on screen for a place on the canvas. */
  const at = (x, y) => win.evaluate(([x, y]) => {
    const r = document.getElementById('surface').getBoundingClientRect();
    const z = window.app.state.zoom;
    return { x: r.left + x * z, y: r.top + y * z };
  }, [x, y]);
  const places = async (...ids) => Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await t.box(id)])));
  const movedBy = (was, now) => Object.keys(was).map((id) => `${now[id].x - was[id].x},${now[id].y - was[id].y}`);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  /** Wait until everything on the page is in its file. */
  const flushed = () => until(() => win.evaluate(() => !window.app.state.dirty && window.app.savesDone().then(() => !window.app.state.dirty)));
  const lit = () => win.evaluate(() => [...document.querySelectorAll('.surface.busy > .box-group.takes')].map((el) => el.dataset.id).join());
  /** Wait until nothing glides any more. */
  const still = () => until(() => win.evaluate(() => !document.getAnimations().some((a) => a.playState === 'running')));
  const inside = (a, b, by = 0) => a.x >= b.x + by && a.y >= b.y + by && a.x + a.w <= b.x + b.w - by && a.y + a.h <= b.y + b.h - by;
  const clicks = (id = 'e1') => win.frameLocator(`${sel(id)} iframe`).locator('#b');

  /** The app's own modules, and every announcement since the page was loaded. */
  const hookUp = (p = win) => p.evaluate(async () => {
    const modules = await Promise.all(['core', 'boxes', 'zoom', 'save'].map((m) => import(`/js/${m}.js`)));
    window.app = Object.assign({}, ...modules);
    window.said = [];
    new MutationObserver(() => { const text = document.getElementById('live').textContent; if (text) window.said.push(text); })
      .observe(document.getElementById('live'), { childList: true, characterData: true, subtree: true });
  });
  const said = (text) => until(() => win.evaluate((text) => window.said.some((s) => s.includes(text)), text), 2500);
  const heard = () => win.evaluate(() => window.said.join(' | '));
  const hush = () => win.evaluate(() => { window.said.length = 0; });
  const focused = () => win.evaluate(() => {
    const el = document.activeElement;
    return `${el.closest('.box')?.dataset.id || '-'} ${[...el.classList][0] || el.tagName}`;
  });
  const zoomTo = (z) => win.evaluate((z) => { window.app.setCanvasZoom(z); document.getElementById('scroller').scrollTo(0, 0); }, z);
  await hookUp();

  // ---------- pages without groups ----------
  await t.open('Plain');
  await clicks('c').waitFor();
  await t.dragBox('a', 40, 0);
  check('a plain page is saved', await until(() => t.read('Plain') !== PLAIN));
  await t.dragBox('a', -40, 0);
  check('without groups a page is saved byte for byte as before', await until(() => t.read('Plain') === PLAIN), t.read('Plain'));
  check('and nothing on it is about groups', await win.evaluate(() => !document.querySelector('.box-group, .in-group, .has-groups')));

  // ---------- opening a page with groups ----------
  const file = path.join(vault, 'Sprint.md');
  const written = fs.statSync(file).mtimeMs;
  await t.open('Sprint');
  await clicks().waitFor();
  check('a group shows its title', await title('g1').innerText() === 'Sprint ideas');
  const look = () => win.locator(sel('g1')).evaluate((el) => ({
    name: `${el.tagName} ${el.getAttribute('role')} ${el.getAttribute('aria-label')}`,
    z: [el, document.querySelector('.box[data-id="a1"]')].map((e) => Number(getComputedStyle(e).zIndex)),
  }));
  check('it is a region with a name', (await look()).name === 'ARTICLE region Group: Sprint ideas, 3 boxes', (await look()).name);
  check('an empty one says so', await win.locator(sel('g2')).getAttribute('aria-label') === 'Group: Later, empty'
    && await win.locator(`${sel('g2')} .group-hint`).isVisible() && !(await win.locator(`${sel('g1')} .group-hint`).isVisible()));
  check('the frame is behind its boxes', (await look()).z.join() === '0,1', (await look()).z.join());
  await t.shot('1-open');
  await t.sleep(900);
  check('opening a page with groups writes nothing', fs.statSync(file).mtimeMs === written && t.read('Sprint') === SPRINT);

  await clicks().click();
  await clicks().click();
  check('an embedded file in a group can be used', await clicks().innerText() === 'Clicked 2');

  // ---------- in and out ----------
  let glow = '';
  let from = await t.box('f1');
  await t.dragBox('f1', 0, 260, { hold: async () => { glow = await lit(); await t.shot('2-over-a-group'); } });
  check('the group that would take a dragged box lights up', glow === 'g2', glow);
  check('a box dropped in a group joins it', await saved('Sprint', (b) => b.f1.group === 'g2'), t.read('Sprint'));
  check('and keeps its place on the page', inFile('Sprint').f1.y === from.y + 260 && inFile('Sprint').f1.x === from.x);
  check('it is said', await said('Now in Later'), await heard());
  check('the light goes out', await lit() === '');
  check('the name of the group counts it', await win.locator(sel('g2')).getAttribute('aria-label') === 'Group: Later, 1 box');
  await hush();
  await t.dragBox('f1', 30, 20, { hold: async () => { glow = await lit(); } });
  check('moving it within the group changes nothing', await saved('Sprint', (b) => b.f1.x === from.x + 30 && b.f1.group === 'g2'));
  check('and nothing is said about groups', !(await heard()).includes('Later'), await heard());
  await t.dragBox('f1', -30, -280, { hold: async () => { glow = await lit(); } });
  check('a box dragged out of a group leaves it', glow === '' && await saved('Sprint', (b) => b.f1.y === from.y && !('group' in b.f1)), t.read('Sprint'));
  check('that is said too', await said('Out of Later'), await heard());
  await t.dragBox('e1', 440, 240);
  check('an embedded file can change groups', await saved('Sprint', (b) => b.e1.group === 'g2'));
  check('without being loaded again', await clicks().innerText() === 'Clicked 2');
  await still();
  await t.dragBox('e1', -440, -240);
  check('and come back', await saved('Sprint', (b) => b.e1.group === 'g1' && b.e1.x === 460 && b.e1.y === 124) && await clicks().innerText() === 'Clicked 2');
  await win.locator(sel('a1')).hover();
  await win.locator(`${sel('a1')} .box-handle`).focus();
  for (let i = 0; i < 24; i += 1) await win.keyboard.press('ArrowRight');
  check('arrow keys take a box out of a group as well', await saved('Sprint', (b) => b.a1.x === 96 + 24 * 15 && b.a1.group === 'g1'));
  for (let i = 0; i < 24; i += 1) await win.keyboard.press('ArrowRight');
  check('once its middle is outside', await saved('Sprint', (b) => b.a1.x === 96 + 48 * 15 && !b.a1.group), JSON.stringify(inFile('Sprint').a1));
  for (let i = 0; i < 48; i += 1) await win.keyboard.press('ArrowLeft');
  check('and back in', await saved('Sprint', (b) => b.a1.x === 96 && b.a1.group === 'g1'));

  // ---------- moving a group ----------
  const grown = await t.box('g1');
  let was = await places('g1', 'a1', 'a2', 'e1');
  const others = await places('f1', 'g2');
  await dragGroup('g1', 60, 130);
  let now = await places('g1', 'a1', 'a2', 'e1');
  check('a group takes its boxes along, all by the same distance', movedBy(was, now).every((d) => d === '60,130'), movedBy(was, now).join(' '));
  check('and leaves the others where they are', same(others, await places('f1', 'g2')));
  check('its new place is saved', await saved('Sprint', (b) => b.g1.x === now.g1.x && b.a2.y === now.a2.y));
  await pull(title('g1'), -60, -130);
  check('its title is a handle too', same(await places('g1', 'a1', 'a2', 'e1'), was));
  check('and dragging it does not rename the group', !(await win.locator('.group-name').count()));
  await part('g1', '.box-handle').focus();
  await win.keyboard.press('ArrowDown');
  await win.keyboard.press('Shift+ArrowRight');
  now = await places('g1', 'a1', 'a2', 'e1');
  check('arrow keys on its handle move it with its boxes', movedBy(was, now).every((d) => d === '1,15'), movedBy(was, now).join(' '));
  await win.keyboard.press('ArrowUp');
  await win.keyboard.press('Shift+ArrowLeft');
  was = await places('f1', 'g2');
  await dragGroup('g2', -20, -230);
  check('a group that lands on a box does not take it in', inside(await t.box('f1'), await t.box('g2')) && await saved('Sprint', (b) => b.g2.x === was.g2.x - 20 && !b.f1.group), t.read('Sprint'));
  await dragGroup('g2', 20, 230);
  await dragGroup('g2', -700, -150, { hold: async () => { glow = await lit(); } });
  check('a group dropped on a group stays beside it: one is never in another', glow === '' && await saved('Sprint', (b) => b.g2.x === 200 && !b.g2.group && b.a1.group === 'g1'));
  await dragGroup('g2', 700, 150);
  check('the embedded file went through all of it', await clicks().innerText() === 'Clicked 2');
  check('the frame is as large as it was', same(await t.box('g1'), grown));

  // ---------- resizing ----------
  await resize('g1', 420, 0);
  check('a frame made larger takes in the boxes in it', await saved('Sprint', (b) => b.g1.w === grown.w + 420 && b.f1.group === 'g1'), t.read('Sprint'));
  check('but not the groups', !inFile('Sprint').g2.group);
  await still();
  await resize('g1', -420, -200);
  check('a frame made smaller lets the boxes outside it go', await saved('Sprint', (b) => b.g1.w === grown.w && !b.f1.group && b.a2.group === 'g1'), t.read('Sprint'));
  await win.locator(`${sel('g1')} > .box-resize`).focus();
  for (let i = 0; i < 5; i += 1) await win.keyboard.press('ArrowUp');
  check('so do the arrow keys on its corner', await saved('Sprint', (b) => !b.a2.group && b.a1.group === 'g1'), t.read('Sprint'));
  for (let i = 0; i < 5; i += 1) await win.keyboard.press('ArrowDown');
  await resize('g1', 0, 200);
  check('and back', await saved('Sprint', (b) => b.g1.h === grown.h && b.a2.group === 'g1'));
  check('the box is not small enough to lose its header', await win.evaluate(() => getComputedStyle(document.querySelector('.box-group')).minWidth) === '220px');

  // ---------- folding ----------
  was = await places('g1', 'a1', 'a2', 'e1');
  await clicks().evaluate(() => scrollTo(0, 700));
  for (let i = 0; i < 2; i += 1) { await part('g1', '.group-fold').click(); await still(); }
  check('folded and opened again, its embedded file is where it was', await until(() => clicks().evaluate(() => scrollY === 700)));
  await hush();
  await part('g1', '.group-fold').click();
  await still();
  check('a folded group is only its header', (await t.box('g1')).h < 60 && await part('g1', '.group-count').innerText() === '3 boxes');
  check('its boxes are out of sight', !(await win.locator(sel('a1')).isVisible()) && !(await win.locator(sel('e1')).isVisible()));
  check('that is saved', await saved('Sprint', (b) => b.g1.collapsed === true && b.g1.h === grown.h));
  check('and said', await said('Sprint ideas collapsed, 3 boxes'), await heard());
  check('its name says it too', (await look()).name.endsWith('Group: Sprint ideas, 3 boxes, collapsed'));
  check('its button says what it does', await part('g1', '.group-fold').getAttribute('aria-expanded') === 'false');
  await t.shot('3-folded');
  await dragGroup('g1', 40, 60);
  now = await places('g1', 'a1', 'a2', 'e1');
  check('a folded group takes its boxes along', movedBy(was, now).every((d) => d === '40,60'), movedBy(was, now).join(' '));
  const header = await t.box('g1');
  const f1 = await t.box('f1');
  await t.dragBox('f1', header.x + 200 - f1.x, header.y + 5 - f1.y, { hold: async () => { glow = await lit(); } });
  check('a box dropped on a folded group does not join it', glow === '' && await saved('Sprint', (b) => b.f1.x === header.x + 200 && !b.f1.group), t.read('Sprint'));
  await t.dragBox('f1', f1.x - header.x - 200, f1.y - header.y - 5);
  check('its embedded file runs on while folded', await clicks().evaluate((el) => el.textContent) === 'Clicked 2');
  const spot = await at(now.a2.x + 60, now.a2.y + 12);
  await win.mouse.click(spot.x, spot.y);
  check('where its boxes were, a click writes on the canvas', await until(() => win.evaluate(() => Boolean(document.querySelector('.editor')))) && await win.evaluate(() => !document.querySelector('.editor').closest('.in-group')));
  await win.keyboard.press('Escape');
  await win.reload();
  await win.waitForFunction(() => document.querySelector('.box-group'));
  await hookUp();
  check('it is still folded after a reload', (await t.box('g1')).h < 60 && !(await win.locator(sel('a1')).isVisible()));
  await menu('g1', 'Expand');
  await still();
  now = await places('g1', 'a1', 'a2', 'e1');
  check('opened again, its boxes are where they went', movedBy(was, now).every((d) => d === '40,60') && await win.locator(sel('a2')).isVisible(), movedBy(was, now).join(' '));
  check('and as large as they were', Object.keys(was).every((id) => now[id].w === was[id].w && now[id].h === was[id].h) && now.g1.h === grown.h, JSON.stringify(now));
  check('"collapsed" is gone from the file', await saved('Sprint', (b) => !b.g1.collapsed) && !t.read('Sprint').includes('collapsed'));
  await dragGroup('g1', -40, -60);

  // ---------- copying and deleting ----------
  await clicks().waitFor();
  await clicks().click();
  await flushed();
  const before = t.read('Sprint');
  await menu('g1', 'Duplicate');
  check('a copy of a group has copies of its boxes', await saved('Sprint', (b) => {
    const all = Object.values(b);
    const copy = all.find((x) => x.type === 'group' && x.title === 'Sprint ideas' && x.id !== 'g1');
    return copy && all.filter((x) => x.group === copy.id).map((x) => x.text).join() === 'First,Second,![[assets/counter.html]]' && all.filter((x) => x.group === 'g1').length === 3;
  }), t.read('Sprint'));
  const copyId = Object.values(inFile('Sprint')).find((x) => x.title === 'Sprint ideas' && x.id !== 'g1').id;
  const free = await win.evaluate((id) => {
    const r = (b) => document.querySelector(`.box[data-id="${b}"]`).getBoundingClientRect();
    const c = r(id);
    return ['g1', 'g2', 'f1'].every((b) => { const o = r(b); return c.left >= o.right || o.left >= c.right || c.top >= o.bottom || o.top >= c.bottom; });
  }, copyId);
  check('the copy lies on nothing', free);
  await hush();
  await menu(copyId, 'Delete');
  check('deleting a group deletes what is in it, and says how much', await win.locator('#toast').innerText().then((s) => s.startsWith('Group and 3 boxes deleted.')), await win.locator('#toast').innerText());
  check('and nothing else', await until(() => t.read('Sprint') === before), t.read('Sprint'));
  await menu('g1', 'Delete');
  check('all its boxes are gone', await saved('Sprint', (b) => Object.keys(b).sort().join() === 'f1,g2'), t.read('Sprint'));
  await win.locator('#toast button').click();
  const back = (b) => ['g1', 'a1', 'a2', 'e1'].every((id) => same(b[id], Object.fromEntries(parsePage(before).map((x) => [x.id, x]))[id]));
  check('undo brings back the group and everything in it', await saved('Sprint', (b) => b.e1 && back(b)), t.read('Sprint'));
  await menu('g2', 'Delete');
  check('an empty group just goes', (await win.locator('#toast').innerText()).startsWith('Group deleted.'));
  await win.locator('#toast button').click();
  await clicks().waitFor();
  await clicks().click();
  was = await places('a1', 'a2', 'e1');
  await hush();
  await menu('g1', 'Ungroup');
  check('ungrouping takes the frame away and leaves the notes', await saved('Sprint', (b) => !b.g1 && !b.a1.group && !b.e1.group) && same(was, await places('a1', 'a2', 'e1')), t.read('Sprint'));
  check('the embedded file does not notice', await clicks().innerText() === 'Clicked 1');
  check('it is said how many stay', await said('3 boxes stay'), await heard());

  // ---------- making groups ----------
  await t.open('New');
  await win.click('#add-group');
  await win.locator('.group-name').waitFor();
  const made = await win.evaluate(() => document.querySelector('.box-group').dataset.id);
  check('"Add group" makes one with its title ready to type', await win.evaluate(() => {
    const el = document.activeElement;
    return el.className.includes('group-name') && el.value.slice(el.selectionStart, el.selectionEnd) === 'Group';
  }));
  await win.keyboard.type('Plans "A" & <b>');
  await win.keyboard.press('Enter');
  check('the title is saved, whatever is in it (quotes become curly)', await saved('New', (b) => b[made].title === 'Plans “A” & <b>') && await title(made).innerText() === 'Plans “A” & <b>', t.read('New'));
  const inView = await win.evaluate((id) => {
    const a = document.querySelector(`.box[data-id="${id}"]`).getBoundingClientRect();
    const b = document.getElementById('scroller').getBoundingClientRect();
    return a.left >= b.left && a.top >= b.top && a.right <= b.right && a.bottom <= b.bottom;
  }, made);
  check('it is in view', inView);
  await win.click('#add-group');
  await win.keyboard.press('Escape');
  await win.click('#add-group');
  await win.keyboard.press('Escape');
  const rects = await win.evaluate(() => [...document.querySelectorAll('.box-group')].map((el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; }));
  const apart = rects.every((a, i) => rects.every((b, j) => i === j || a[0] >= b[2] || b[0] >= a[2] || a[1] >= b[3] || b[1] >= a[3]));
  check('the next ones find room beside and below it', rects.length === 3 && apart, JSON.stringify(rects));
  const first = await t.box(made);
  let p = await at(first.x + 100, first.y + 150);
  await win.mouse.click(p.x, p.y);
  await win.keyboard.type('Written inside');
  await win.keyboard.press('Escape');
  check('a click inside a group starts a note that belongs to it', await saved('New', (b) => Object.values(b).some((x) => x.text === 'Written inside' && x.group === made)), t.read('New'));
  const wrote = Object.values(inFile('New')).find((x) => x.text === 'Written inside');
  check('as wide as there is room for', wrote.x + wrote.w <= first.x + first.w - 24 && wrote.w >= 200, JSON.stringify(wrote));

  await t.open('Wrap');
  await t.boxMenu('c', 'Put in a new group');
  await win.keyboard.type('Around C');
  await win.keyboard.press('Enter');
  check('a box goes in a new group from its menu', await saved('Wrap', (b) => {
    const g = Object.values(b).find((x) => x.title === 'Around C');
    return g && b.c.group === g.id && b.c.x === 300 && b.c.y === 700;
  }), t.read('Wrap'));
  const frame = Object.values(inFile('Wrap')).find((x) => x.type === 'group');
  check('with a margin and room for the header', frame.x === 276 && frame.y === 640 && frame.w === 348 && inside(await t.box('c'), frame, 24), JSON.stringify(frame));
  const group = (ids) => win.evaluate((ids) => { window.app.state.selected.clear(); for (const id of ids) window.app.state.selected.add(id); }, ids);
  await group(['a', 'b']);
  await win.keyboard.press('ControlOrMeta+g');
  await win.keyboard.type('A and B');
  await win.keyboard.press('Enter');
  check('Cmd+G puts the selected boxes in a group', await saved('Wrap', (b) => {
    const g = Object.values(b).find((x) => x.title === 'A and B');
    return g && b.a.group === g.id && b.b.group === g.id && b.c.group !== g.id && b.a.x === 300 && b.b.x === 640;
  }), t.read('Wrap'));
  await group([]);
  await t.shot('4-made');
  const offered = await win.evaluate(() => {
    const items = (ids) => window.app.selectionParts.flatMap((part) => part(ids)).find((i) => i.label === 'Group these');
    return [Boolean(items(['a', 'b']).disabled), Boolean(items([document.querySelector('.box-group').dataset.id]).disabled)].join();
  });
  check('"Group these" is in the menu of a selection, for boxes that are no groups', offered === 'false,true', offered);

  await t.open('Edge');
  await t.boxMenu('a', 'Put in a new group');
  await win.keyboard.press('Enter');
  check('in the corner of the canvas the box moves over to make room', await saved('Edge', (b) => {
    const g = Object.values(b).find((x) => x.type === 'group');
    return g && g.x >= 0 && g.y >= 30 && b.a.x - g.x === 24 && b.a.y - g.y === 60 && b.a.group === g.id;
  }), t.read('Edge'));

  // ---------- titles ----------
  await t.open('Typing');
  await title('g').click();
  check('a click on a title edits it in place', await win.locator('.group-name').inputValue() === 'Notes' && !(await win.locator('.editor').count()));
  await win.keyboard.press('ControlOrMeta+ArrowRight');
  await win.keyboard.type(' for me');
  check('it is saved while you type', await saved('Typing', (b) => b.g.title === 'Notes for me'), t.read('Typing'));
  await win.keyboard.press('Escape');
  check('Escape keeps it and puts the focus back on the title', await title('g').innerText() === 'Notes for me' && await focused() === 'g group-title', await focused());
  await win.keyboard.press('Enter');
  await win.keyboard.press('Backspace');
  await win.keyboard.press('Enter');
  check('a title left empty becomes "Group"', await title('g').innerText() === 'Group' && await saved('Typing', (b) => b.g.title === 'Group'), t.read('Typing'));
  await title('g').click();
  await win.keyboard.type('Notes');
  p = await at(900, 600);
  await win.mouse.click(p.x, p.y);
  check('a click elsewhere ends it', await title('g').innerText() === 'Notes' && !(await win.locator('.group-name').count()));
  await win.keyboard.press('Escape');
  await menu('g', 'Rename');
  check('the menu can do it too', await win.locator('.group-name').count() === 1);
  await flushed();
  // The field may close at once, or the news may wait until it is left (save.js decides).
  const news = t.read('Typing').replace('title="Notes"', 'title="Elsewhere"').replace('\nOne\n', '\nOne, two\n');
  t.write('Typing', news);
  await until(async () => await win.locator(`${sel('a')} .md`).innerText() === 'One, two');
  await win.keyboard.press('Escape');
  check('a title given elsewhere while the field was open is there once it is left', await until(async () => await title('g').innerText() === 'Elsewhere') && t.read('Typing') === news, t.read('Typing'));

  // ---------- writing in a group ----------
  const size = await t.box('g');
  await win.locator(`${sel('a')} .md`).click();
  await win.keyboard.type('\nmore');
  check('the frame stays as it is while there is room', same(await t.box('g'), size));
  await win.keyboard.type('\nline'.repeat(14));
  check('a note that is written past the bottom makes its frame grow', await until(async () => inside(await t.box('a'), await t.box('g'), 24)), JSON.stringify(await places('a', 'g')));
  const tall = await t.box('g');
  check('only down, and as far as needed', tall.w === size.w && tall.x === size.x && tall.y === size.y && tall.y + tall.h === (await t.box('a')).y + (await t.box('a')).h + 24, JSON.stringify(await places('a', 'g')));
  await win.keyboard.press('ControlOrMeta+a');
  await win.keyboard.type('Short again');
  await win.keyboard.press('Escape');
  check('it does not shrink by itself', same(await t.box('g'), tall) && await saved('Typing', (b) => b.a.text === 'Short again' && b.a.group === 'g' && b.g.h === tall.h));
  await menu('g', 'Fit to its boxes');
  const fitted = await t.box('g');
  check('"Fit to its boxes" makes it as large as they need', fitted.h === (await t.box('a')).h + 84 && fitted.w === 348, JSON.stringify(await places('a', 'g')));
  await still();
  await part('g', '.group-add').click();
  const second = await win.evaluate(() => document.querySelector('.editor').closest('.box').dataset.id);
  const above = await t.box('a');
  check('"+" starts a note under the last one, as wide', same([(await t.box(second)).x, (await t.box(second)).y, (await t.box(second)).w], [above.x, above.y + above.h + 24, above.w]), JSON.stringify(await places('a', second)));
  check('and makes room for it', inside(await t.box(second), await t.box('g'), 24));
  await win.keyboard.press('Escape');
  check('if nothing is written the frame is what it was', same(await t.box('g'), fitted) && await win.locator('.box').count() === 2, JSON.stringify(await t.box('g')));
  await still();
  await part('g', '.group-add').click();
  await win.keyboard.type('Second');
  await win.keyboard.press('Escape');
  check('what is written there is in the group', await saved('Typing', (b) => Object.values(b).some((x) => x.text === 'Second' && x.group === 'g')), t.read('Typing'));
  await part('g', '.group-fold').click();
  await menu('g', 'Add text box');
  await win.keyboard.type('Third');
  await win.keyboard.press('Escape');
  check('a folded group opens for a new note', await saved('Typing', (b) => !b.g.collapsed && Object.values(b).some((x) => x.text === 'Third' && x.group === 'g')));
  await still();
  const full = await t.box('g');
  p = await at(full.x + 100, full.y + full.h - 6);
  await win.mouse.click(p.x, p.y);
  await win.locator('.editor').waitFor();
  await win.keyboard.press('Escape');
  check('a click too many leaves no trace', same(await t.box('g'), full), JSON.stringify(await t.box('g')));
  const held = [];
  await still();
  await t.dragBox('a', 120, 150, { hold: async () => { held.push(await t.box('g')); } });
  check('the frame does not change while a box is dragged', same(held[0], full), JSON.stringify(held[0]));
  check('a box dropped over its edge makes it grow', inside(await t.box('a'), await t.box('g'), 24), JSON.stringify(await places('a', 'g')));

  // ---------- what takes its time ----------
  let arrive = () => {};
  const late = new Promise((done) => { arrive = done; });
  await win.route('**/tall.svg', async (route) => { await late; await route.continue(); });
  await t.open('Late');
  await win.evaluate(() => {
    window.heard = [];
    for (const name of ['change', 'adjust']) window.app.on(name, () => window.heard.push(name));
  });
  await title('g').click();
  await win.keyboard.type('Pictures here');
  await win.keyboard.press('Enter');
  was = await places('g');
  arrive();
  check('a picture that arrives late makes the frame grow', await until(async () => (await t.box('a')).h > 400 && inside(await t.box('a'), await t.box('g'), 24)), JSON.stringify(await places('g', 'a')));
  check('that is saved, and is no change of the person\'s own', await saved('Late', (b) => b.g.h > was.g.h) && same(await win.evaluate(() => window.heard), ['change', 'adjust']), JSON.stringify(await win.evaluate(() => window.heard)));
  await win.unroute('**/tall.svg');
  t.write('Late', options.pages.Late);
  await t.open('New');
  await t.open('Late');
  await until(async () => (await t.box('a')).h > 400);
  await t.sleep(100);
  check('looking at a page changes nothing', t.read('Late') === options.pages.Late && (await t.box('g')).h === 200, t.read('Late'));

  // ---------- the canvas under a frame ----------
  await t.open('Sprint');
  await menu('g2', 'Rename');
  await win.keyboard.press('Escape');
  await win.evaluate(() => { document.getElementById('surface').style.minHeight = '3000px'; document.getElementById('scroller').scrollTo(0, 100); });
  p = await at(1100, 480);
  const scrolled = () => win.evaluate(() => document.getElementById('scroller').scrollTop);
  const top = await scrolled();
  await t.drag(p, { x: p.x, y: p.y - 80 });
  check('dragging inside a frame pans the canvas', Math.abs(await scrolled() - top - 80) <= 2, `${top} -> ${await scrolled()}`);
  check('and the frame stays', (await t.box('g2')).x === 900);
  check('a pan starts no note', !(await win.locator('.editor').count()));

  // ---------- one group over another ----------
  await t.open('Overlap');
  await t.dragBox('n', -560, 200, { hold: async () => { glow = await lit(); } });
  check('where groups overlap the smallest one gets the box', glow === 'small' && await saved('Overlap', (b) => b.n.group === 'small'), t.read('Overlap'));
  await t.dragBox('n', -380, 0, { hold: async () => { glow = await lit(); } });
  check('next to it, the large one', glow === 'big' && await saved('Overlap', (b) => b.n.group === 'big'), t.read('Overlap'));

  // ---------- tidying ----------
  await t.open('Tidy');
  await menu('g', 'Tidy up');
  await still();
  now = await places('g', 'a', 'b', 'c', 'd');
  check('"Tidy up" makes straight columns', now.a.x === 96 && now.b.x === 96 && now.c.x === 460 && now.d.x === 460 && now.a.y === 124 && now.c.y === 124, JSON.stringify(now));
  check('with even gaps', now.b.y - now.a.y - now.a.h === 24 && now.d.y - now.c.y - now.c.h === 24, JSON.stringify(now));
  check('in a frame that fits', now.g.h === now.b.y + now.b.h + 24 - now.g.y && now.g.w === 800);
  await t.open('Wide');
  await menu('g', 'Tidy up');
  await still();
  now = await places('g', 'a', 'b');
  check('columns that are too wide for the frame become one', now.a.x === 96 && now.b.x === 96 && now.b.y === now.a.y + now.a.h + 24 && now.g.w === 500, JSON.stringify(now));

  // ---------- zoom ----------
  for (const z of [0.25, 0.5, 2]) {
    await flushed();
    await t.open('New');
    t.write('Zoom', options.pages.Zoom);
    await t.open('Zoom');
    await zoomTo(z);
    const name = `at ${z * 100}%`;
    const type = await title('g').evaluate((el, z) => ({ px: parseFloat(getComputedStyle(el).fontSize) * z, cut: el.scrollWidth > el.clientWidth }), z);
    check(`${name} the title can be read`, type.px >= 11.5 && !type.cut, JSON.stringify(type));
    was = await places('g', 'in');
    await dragGroup('g', 100 * z, 60 * z);
    now = await places('g', 'in');
    check(`${name} a group moves with its boxes`, movedBy(was, now).every((d) => { const [x, y] = d.split(',').map(Number); return Math.abs(x - 100) <= 3 && Math.abs(y - 60) <= 3; }) && new Set(movedBy(was, now)).size === 1, movedBy(was, now).join(' '));
    await t.dragBox('out', -320 * z, 160 * z, { hold: async () => { glow = await lit(); } });
    check(`${name} a box can be dragged in`, glow === 'g' && await saved('Zoom', (b) => b.out.group === 'g'), t.read('Zoom'));
    await t.shot(`5-zoom-${z * 100}`);
    await part('g', '.group-fold').click();
    await still();
    const r = await t.box('g');
    check(`${name} it folds to its header`, r.h <= 60 && r.h >= 40, JSON.stringify(r));
    await part('g', '.group-fold').click();
  }
  await zoomTo(1);

  // ---------- Tab ----------
  await t.open('Order');
  await win.locator(`${sel('before')} .md`).focus();
  const visited = [];
  for (let i = 0; i < 24; i += 1) {
    await win.keyboard.press('Tab');
    const id = (await focused()).split(' ')[0];
    if (visited.at(-1) !== id) visited.push(id);
  }
  check('Tab goes to a group, then through its boxes as they are read', visited.join().startsWith('before,g,left,right,last,after'), visited.join());
  await part('g', '.group-fold').click();
  await win.locator(`${sel('before')} .md`).focus();
  visited.length = 0;
  for (let i = 0; i < 12; i += 1) {
    await win.keyboard.press('Tab');
    const id = (await focused()).split(' ')[0];
    if (visited.at(-1) !== id) visited.push(id);
  }
  check('and past the boxes of a folded one', visited.join().startsWith('before,g,after'), visited.join());

  // ---------- many notes ----------
  await t.open('Many');
  check('a group can hold 40 notes', await win.locator(sel('g')).getAttribute('aria-label') === 'Group: Everything, 40 boxes');
  const ids = Array.from({ length: 40 }, (_, i) => `n${i}`);
  was = await places('g', ...ids);
  const clock = Date.now();
  await dragGroup('g', 200, 40);
  now = await places('g', ...ids);
  check('and moves with all of them', movedBy(was, now).every((d) => d === '200,40'), [...new Set(movedBy(was, now))].join(' '));
  check('without delay', Date.now() - clock < 5000, `${Date.now() - clock} ms`);
  await menu('g', 'Tidy up');
  await still();
  now = await places('g', ...ids);
  const clash = ids.filter((a) => ids.some((b) => a !== b && now[a].x < now[b].x + now[b].w + 24 && now[b].x < now[a].x + now[a].w + 24 && now[a].y < now[b].y + now[b].h + 24 && now[b].y < now[a].y + now[a].h + 24));
  check('tidied up, none is on another and all are inside', !clash.length && ids.every((id) => inside(now[id], now.g, 24)), clash.join());
  await t.shot('6-forty');
  await part('g', '.group-fold').click();
  check('folded, it says how many there are', await part('g', '.group-count').innerText() === '40 boxes');
  check('all of it is saved', await saved('Many', (b) => b.g.collapsed && ids.every((id) => b[id].group === 'g' && b[id].x === now[id].x && b[id].y === now[id].y)));

  // ---------- changes from elsewhere ----------
  await flushed();
  await t.open('New');
  t.write('Sprint', SPRINT);
  await t.open('Sprint');
  await clicks().waitFor();
  await clicks().click();
  t.write('Sprint', SPRINT.replace('title="Sprint ideas" color=blue', 'title="New name" color=pink collapsed=1').replace('x=900 y=100 w=300', 'x=900 y=340 w=300 group=g2'));
  check('a change made elsewhere shows: title, colour, folded, members', await until(async () => await title('g1').innerText() === 'New name'
    && (await t.box('g1')).h < 60 && !(await win.locator(sel('a1')).isVisible()) && await win.locator(sel('g1')).getAttribute('data-color') === 'pink'
    && await win.locator(sel('g2')).getAttribute('aria-label') === 'Group: Later, 1 box'), await win.locator(sel('g1')).getAttribute('aria-label'));
  t.write('Sprint', SPRINT.replace(/<!-- box id=g1.*-->\n/, ''));
  check('boxes whose group is gone are free', await until(async () => !(await win.locator(sel('g1')).count()) && await win.locator(sel('a1')).isVisible() && await win.evaluate(() => !document.querySelector('.in-group'))));
  check('and the embedded file never noticed', await clicks().innerText() === 'Clicked 1');

  // ---------- undo, as history.js does it ----------
  await t.open('New');
  t.write('Sprint', SPRINT);
  await t.open('Sprint');
  await clicks().waitFor();
  await clicks().click();
  const steps = await win.evaluate(async () => {
    const { state, showBoxes } = window.app;
    const take = () => structuredClone([...state.boxes.values()].map((r) => r.box));
    const shown = () => [...document.querySelectorAll('.box')].map((el) => `${el.dataset.id}:${el.hidden ? 'hidden' : ''}${el.classList.contains('in-group') ? 'in' : ''}:${el.querySelector('.group-title')?.textContent || ''}:${el.style.left},${el.style.top},${el.offsetHeight}`).sort().join(' ');
    const settle = () => new Promise((done) => { setTimeout(done, 50); });
    const start = take();
    const look = shown();
    const g = state.boxes.get('g1');
    g.fold.click();
    await settle();
    const folded = shown();
    showBoxes(structuredClone(start));
    await settle();
    const opened = shown();
    for (const id of ['g1', 'a1', 'a2']) window.app.removeBox(id);
    await settle();
    showBoxes(structuredClone(start));
    await settle();
    const again = shown();
    // A state in which a box stands out of its frame: it comes back like that.
    window.app.removeBox('a2');
    showBoxes(structuredClone(start).map((b) => (b.id === 'a2' ? { ...b, y: 490 } : b)));
    window.app.changed('Undo');
    await settle();
    return { look, folded, opened, again, frame: state.boxes.get('g1').box.h };
  });
  check('an earlier state of the page can be put back', steps.look === steps.opened && steps.look !== steps.folded && steps.again === steps.look, JSON.stringify(steps));
  check('without loading the embedded file again', await clicks().innerText() === 'Clicked 1');
  check('and its frames are no larger than they were', steps.frame === 440, String(steps.frame));

  // ---------- odd files ----------
  await t.open('Other');
  check('text under a group\'s line is a note in it', await until(() => win.evaluate(() => [...document.querySelectorAll('.in-group .md')].some((el) => el.innerText === 'Written by another program'))));
  check('a group with odd values is a group like any other', await title('h').innerText() === 'Group' && (await t.box('h')).w >= 220 && (await t.box('h')).h >= 80, JSON.stringify(await t.box('h')));
  check('a box in a group that is gone is free', await win.evaluate(() => !document.querySelector('.box[data-id="lost"].in-group')));
  await dragGroup('g', 24, 24);
  check('and all of it is kept when the page is saved', await saved('Other', (b) => Object.values(b).some((x) => x.text === 'Written by another program' && x.group === 'g') && b.lost.text === 'Its group is gone'), t.read('Other'));

  // ---------- fingers ----------
  await flushed();
  t.write('Sprint', SPRINT);
  const tablet = t.on(await t.newPage({ ...touchScreen, viewport: { width: 1100, height: 800 } }));
  await tablet.open('Sprint');
  const { swipe, tap } = await fingers(tablet.page);
  const middleOf = (what) => tablet.page.evaluate((what) => {
    const rect = (sel) => document.querySelector(`[data-id="g1"] ${sel}`).getBoundingClientRect();
    const middle = (r) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height });
    if (what !== 'room') return middle(document.querySelector(what).getBoundingClientRect());
    return { x: (rect('.group-title').right + rect('.group-add').left) / 2, y: middle(rect('.group-title')).y };
  }, what);
  const G1 = '[data-id="g1"] > .group-bar >';
  const toTop = () => tablet.page.evaluate(() => { document.getElementById('surface').style.minHeight = '3000px'; document.getElementById('scroller').scrollTo(0, 0); });
  const small = [];
  for (const what of ['.group-fold', '.group-title', '.group-add', '.menu-trigger']) {
    const r = await middleOf(`${G1} ${what}`);
    if (r.w < 44 || r.h < 44) small.push(`${what} ${r.w}x${r.h}`);
  }
  check('everything in the header is large enough for a finger', !small.length, small.join());
  for (const [name, what] of [['the title', `${G1} .group-title`], ['the header beside it', 'room'], ['a box', '[data-id="a2"] .md']]) {
    await toTop();
    const from = await middleOf(what);
    await swipe(from, { x: from.x, y: from.y - 110 });
    check(`a swipe that starts on ${name} scrolls the canvas`, await until(() => tablet.page.evaluate(() => document.getElementById('scroller').scrollTop > 60)) && t.read('Sprint') === SPRINT, t.read('Sprint'));
  }
  await toTop();
  await tap(await middleOf(`${G1} .group-title`));
  await tablet.page.locator('.group-name').press('Enter', { timeout: 500 }).catch(() => { /* touch.js: the first tap picks the group */ });
  check('a group that was tapped stays behind its boxes', await tablet.page.evaluate(() => {
    const r = document.querySelector('[data-id="a2"] .md').getBoundingClientRect();
    return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2).closest('.box').dataset.id === 'a2';
  }));
  const dots = await middleOf(`${G1} .box-handle`);
  await swipe(dots, { x: dots.x + 40, y: dots.y + 100 });
  check('the dots move it with all its boxes', dots.w >= 44 && await saved('Sprint', (b) => b.g1.x - 72 > 30 && b.g1.y - 64 > 90 && ['a1', 'a2', 'e1'].every((id, i) => b[id].x - b.g1.x === [24, 24, 388][i] && b[id].y - b.g1.y === [60, 156, 60][i])), `${JSON.stringify(dots)} ${t.read('Sprint')}`);
  await tablet.page.context().close();

  // ---------- colours ----------
  for (const theme of ['dark', 'light']) {
    await win.evaluate((theme) => { document.documentElement.dataset.theme = theme; }, theme);
    await t.open('New');
    await t.open('Colours');
    const weak = await win.evaluate(() => {
      const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      const light = (color) => {
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
        const [r, g, b] = [...ctx.getImageData(0, 0, 1, 1).data].map((v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      return [...document.querySelectorAll('.box-group')].flatMap((el) => {
        const panel = light(getComputedStyle(el.querySelector('.box-body')).backgroundColor);
        return [['.group-title', 4.5], ['.group-count', 4.5], ['.group-hint', 4.5], ['.group-fold', 3]].map(([what, least]) => {
          const ink = light(getComputedStyle(el.querySelector(what)).color);
          return { what: `${el.querySelector('.group-title').textContent} ${what}`, least, ratio: (Math.max(ink, panel) + 0.05) / (Math.min(ink, panel) + 0.05) };
        });
      }).filter((c) => !(c.ratio >= c.least)).map((c) => `${c.what} ${c.ratio.toFixed(2)}`);
    });
    check(`everything on a panel can be read in every colour (${theme})`, !weak.length, weak.join(', '));
    await t.shot(`7-colours-${theme}`);
  }
});

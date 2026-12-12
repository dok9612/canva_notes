// Saving and syncing: two devices on one notes folder, files that change on disk, slow
// answers, lost connections, crashes, and the races between all of them.
//   ONLY=offline,crash node test/ui/sync.js   only these scenarios
//   SOAK=120 SEED=7 node test/ui/sync.js      a longer soak test (seconds), from this seed
//   PROXY_PORT=4790 node test/ui/sync.js      the port of the proxy in `deadLine`, if not any free one
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { run } = require('../harness');

const box = (id, x, y, text, more = '') => `<!-- box id=${id} x=${x} y=${y} w=300${more} -->\n${text}\n`;
const revOf = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
const count = (text, part) => text.split(part).length - 1;

// ---------- windows ----------
// Runs in every window before the app does: writes down what the person is told.
function listenIn() {
  Object.assign(window, { toasts: [], statuses: [], said: [] });
  document.addEventListener('DOMContentLoaded', () => {
    for (const [id, list] of [['toast', window.toasts], ['save-status', window.statuses], ['live', window.said]]) {
      const el = document.getElementById(id);
      if (!el) return; // an embedded file
      let last = '';
      new MutationObserver(() => {
        const text = el.hidden ? '' : [...el.childNodes].filter((n) => n.nodeName !== 'BUTTON').map((n) => n.textContent).join('');
        if (text && text !== last) list.push(text);
        last = text;
      }).observe(el, { attributes: true, childList: true, characterData: true, subtree: true });
    }
  });
}

/** Show a page in a window, and add what these tests need to the helpers for it. */
async function show(t, page, id, url = t.url) {
  await page.addInitScript(listenIn);
  await page.goto(`${url}#/page/${encodeURIComponent(id)}`);
  const h = t.on(page);
  const fromApp = (fn, arg) => page.evaluate(`(async () => {
    const [{ state }, { api }, boxes, save] = await Promise.all(['core', 'api', 'boxes', 'save'].map((name) => import('/js/' + name + '.js')));
    return (${fn})({ state, api, boxes, save, arg: ${JSON.stringify(arg) ?? 'undefined'} });
  })()`);
  const d = {
    ...h,
    /** Run a function in the window, with the app's own modules at hand. */
    app: fromApp,
    isOn: (name) => t.until(() => fromApp(({ state, arg }) => state.current === arg, name)),
    text: (box) => fromApp(({ state, arg }) => state.boxes.get(arg)?.box.text, box),
    texts: () => fromApp(({ state }) => [...state.boxes.values()].map(({ box }) => box.text)),
    /** Everything is with the server. */
    saved: () => t.until(() => fromApp(({ save }) => !save.isDirty() && !save.openDraft()?.sending)),
    status: () => page.locator('#save-status').textContent(),
    toasts: () => page.evaluate(() => window.toasts),
    offline: (is) => page.context().setOffline(is),
    /** Open a text box for writing. The caret is at the end of its text. */
    async edit(box) {
      await page.locator(`${h.boxSel(box)} .md`).focus();
      await page.keyboard.press('Enter');
      if (!(await t.until(() => fromApp(({ state, arg }) => state.editing === arg, box)))) throw new Error(`${box} cannot be edited`);
    },
    async write(box, text) {
      await d.edit(box);
      await page.keyboard.type(text);
      await page.keyboard.press('Escape');
    },
    /** Answers to saves take this long (the server has them at once). Returns the saves. */
    async slowSaves(ms) {
      const puts = [];
      puts.most = 0;
      let atOnce = 0;
      await page.unroute('**/api/page?*').catch(() => {});
      await page.route('**/api/page?*', async (route) => {
        if (route.request().method() !== 'PUT') { await route.continue(); return; }
        atOnce += 1;
        puts.most = Math.max(puts.most, atOnce);
        try {
          const answer = await route.fetch();
          puts.push({ sent: route.request().postDataJSON(), status: answer.status(), answer: await answer.json() });
          await t.sleep(ms);
          await route.fulfill({ response: answer });
        } catch { await route.abort().catch(() => { /* the window is gone */ }); }
        atOnce -= 1;
      });
      return puts;
    },
    close: () => page.context().close(),
  };
  if (!(await d.isOn(id))) throw new Error(`“${id}” does not open`);
  return d;
}

/** What a page hears when its window is put away, and when it is seen again. */
const hide = (page, is = true) => page.evaluate((is) => {
  Object.defineProperty(document, 'hidden', { value: is, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}, is);

/** Windows on devices of their own, all with the same page open. */
const devices = (t, id, count = 2) => Promise.all(Array.from({ length: count }, async () => show(t, await t.newPage(), id)));

// ---------- saving ----------
async function saves(t) {
  const [laptop] = await devices(t, 'Saves', 1);
  const first = await laptop.app(({ state }) => state.rev);
  const puts = await laptop.slowSaves(300);
  await laptop.edit('a');
  await laptop.page.keyboard.type(' one two three four five six seven eight nine ten', { delay: 80 });
  await laptop.page.keyboard.press('Escape');
  const all = 'Start one two three four five six seven eight nine ten';
  t.check('what is typed while a save is on its way is saved too', await t.until(() => t.read('Saves').includes(all)), t.read('Saves'));
  await laptop.saved();
  t.check('there is one save at a time', puts.most === 1 && puts.length > 1, `${puts.most} at once, ${puts.length} in all`);
  t.check('a save says which version it was made from', puts.every(({ sent }, i) => sent.baseRev === (i ? puts[i - 1].answer.rev : first)), JSON.stringify(puts.map((p) => [p.sent.baseRev, p.answer.rev])));
  t.check('the window knows the version of the file', await laptop.app(({ state }) => state.rev) === revOf(t.read('Saves')));
  await laptop.close();
}

async function switching(t) {
  const [laptop] = await devices(t, 'Here', 1);
  await laptop.slowSaves(500);
  const go = async (name) => {
    await laptop.page.evaluate((hash) => { location.hash = hash; }, `#/page/${name}`);
    await laptop.isOn(name);
  };
  await laptop.edit('h');
  await laptop.page.keyboard.type(' h1');
  await go('There');
  await laptop.edit('t');
  await laptop.page.keyboard.type(' t1');
  await go('Here');
  t.check('a page that is opened again has what was just written', await laptop.text('h') === 'Here h1', await laptop.text('h'));
  await laptop.edit('h');
  await laptop.page.keyboard.type(' h2');
  await go('There');
  await laptop.edit('t');
  await laptop.page.keyboard.type(' t2');
  await laptop.page.keyboard.press('Escape');
  t.check('switching pages quickly loses nothing and mixes nothing up', await t.until(() => t.read('Here') === box('h', 100, 100, 'Here h1 h2') && t.read('There') === box('t', 100, 100, 'There t1 t2')), `${t.read('Here')}${t.read('There')}`);

  // The page that is open changes while the next one is still loading.
  await laptop.page.route('**/api/page?name=Here', async (route) => { await t.sleep(700); await route.continue(); });
  await laptop.page.evaluate(() => { location.hash = '#/page/Here'; });
  await t.sleep(150);
  await laptop.edit('t');
  await laptop.page.keyboard.type(' t3');
  await laptop.isOn('Here');
  t.check('what is written while another page loads is saved', await t.until(() => t.read('There').includes('There t1 t2 t3')), t.read('There'));
  t.check('the new page is not touched by it', t.read('Here') === box('h', 100, 100, 'Here h1 h2'), t.read('Here'));
  await laptop.close();
}

// This window renames, moves and deletes pages while there is something to save.
async function ownMoves(t) {
  const [laptop] = await devices(t, 'Draft', 1);
  await laptop.slowSaves(600);
  await laptop.edit('a');
  await laptop.page.keyboard.type(' before');
  await laptop.app(({ save }) => { save.save(); }); // on its way now
  await laptop.page.keyboard.type(' during');
  await laptop.page.fill('#page-title', 'Final');
  await laptop.page.keyboard.press('Enter');
  t.check('a page that is renamed during a save takes its changes along', await t.until(() => t.exists('Final') && t.read('Final').includes('Draft before during')), t.list());
  // A request from before the rename, made behind the back of the page list.
  await laptop.edit('a');
  await laptop.page.keyboard.type(' after');
  await laptop.app(async ({ api }) => { await api.createFolder('Old'); await api.move('Final', 'Old'); });
  t.check('a page that is moved while there is something to save takes it along', await t.until(() => t.exists('Old/Final') && t.read('Old/Final').includes('Draft before during after')), t.list());
  t.check('the window follows, without a word about it', await laptop.isOn('Old/Final') && !(await laptop.toasts()).length, JSON.stringify(await laptop.toasts()));
  await laptop.page.keyboard.type(' again');
  await laptop.app(async ({ api }) => { await api.renameFolder('Old', 'Older'); });
  t.check('so does one whose folder is renamed', await t.until(() => t.exists('Older/Final') && t.read('Older/Final').includes('during after again')), t.list());
  await laptop.page.keyboard.type(' last words');
  await laptop.app(async ({ api }) => { await api.remove('Older/Final'); });
  await t.sleep(1500);
  t.check('a page that is deleted here does not come back', !t.exists('Older/Final') && !t.exists('Final') && !t.exists('Draft'), t.list());
  await laptop.app(async ({ api }) => { await api.restore((await api.trash()).items[0].id); });
  t.check('it went to the trash with its last words', await t.until(() => t.exists('Older/Final')) && t.read('Older/Final').includes('again last words'), t.read('Older/Final'));
  await laptop.close();

  const [next] = await devices(t, 'Older/Final', 1);
  await next.edit('a');
  await next.page.keyboard.type(' and more');
  const copy = await next.app(async ({ api }) => (await api.duplicate('Older/Final')).name);
  t.check('a copy of a page has what was just written on it', t.read(copy).includes('last words and more'), t.read(copy));
  await next.page.route('**/api/page?*', (route) => (route.request().method() === 'PUT' ? route.abort() : route.continue()));
  await next.page.keyboard.type(' and this');
  const answer = await next.app(({ api }) => api.remove('Older/Final').catch((err) => err.message));
  t.check('a page is not deleted while its last words cannot be saved', /not saved yet/.test(answer) && t.exists('Older/Final'), JSON.stringify(answer));
  await next.page.unroute('**/api/page?*');
  t.check('they are saved later', await t.until(() => t.read('Older/Final').includes('and more and this')), t.read('Older/Final'));
  await next.close();
}

// ---------- two devices ----------
// Several files are added, and all but the first take a while to upload.
async function slowFiles(t) {
  const [laptop, phone] = await devices(t, 'Album');
  let arrive; // lets the uploads that wait go on
  let sent = 0;
  await laptop.page.route('**/api/asset?*', async (route) => {
    sent += 1;
    if (sent % 3 !== 1) await new Promise((resolve) => { const before = arrive; arrive = () => { before?.(); resolve(); }; });
    await route.continue();
  });
  const add = (...names) => laptop.page.evaluate(`(async () => {
    const { addFiles } = await import('/js/files.js');
    window.adding = addFiles(${JSON.stringify(names)}.map((name) => new File([name], name)));
  })()`);
  const everythingArrives = async () => {
    for (let i = 0; i < 2; i += 1) { await t.until(() => arrive); const go = arrive; arrive = null; go(); }
    await laptop.page.evaluate(() => window.adding);
  };
  const linksOn = (d) => d.texts().then((texts) => texts.flatMap((text) => text.match(/\w+(?=\.zip\))/g) || []).join());

  await add('one.zip', 'two.zip', 'three.zip');
  await t.until(async () => await linksOn(laptop) === 'one');
  t.check('a file that was added is saved while the next ones are on their way', await t.until(() => /one\.zip/.test(t.read('Album')), 4000), t.read('Album'));
  await phone.write('a', ' from the phone');
  await t.until(async () => (await laptop.text('a')).includes('from the phone'));
  t.check('it stays when something changes elsewhere meanwhile', await linksOn(laptop) === 'one', await linksOn(laptop));
  await everythingArrives();
  t.check('then all of them are there, on both devices', await t.until(async () => await linksOn(laptop) === 'one,two,three' && await linksOn(phone) === 'one,two,three'), t.read('Album'));

  await add('four.zip', 'five.zip', 'six.zip');
  await t.until(async () => await linksOn(laptop) === 'one,two,three,four');
  await laptop.page.evaluate(() => { location.hash = '#/page/Elsewhere'; });
  await laptop.isOn('Elsewhere');
  await everythingArrives();
  t.check('files go to the page they were added to, also when another one is open by then', await t.until(() => /one[^]*two[^]*three[^]*four[^]*five[^]*six/.test(t.read('Album'))), t.read('Album'));
  t.check('and not to the one that is open', !(await linksOn(laptop)) && !/zip/.test(t.read('Elsewhere')), t.read('Elsewhere'));

  // Their page is renamed or deleted in this window before they are there.
  const open = async (id) => {
    await laptop.page.evaluate((to) => { location.hash = `#/page/${to}`; }, id);
    await laptop.isOn(id);
  };
  const addTo = async (id, ...names) => {
    await open(id);
    await add(...names);
    await t.until(() => t.read(id).includes(names[0]));
  };
  await addTo('Scrap', 'a.zip', 'b.zip', 'c.zip');
  await open('Elsewhere');
  await laptop.app(({ api }) => api.rename('Scrap', 'Scraps'));
  await everythingArrives();
  t.check('they find their page when it has another name by then', await t.until(() => /a\.zip[^]*b\.zip[^]*c\.zip/.test(t.read('Scraps'))) && !t.exists('Scrap'), t.list());
  for (const [where, next] of [['still open', null], ['not open any more', 'Elsewhere']]) {
    await addTo('Scraps', 'd.zip', 'e.zip', 'f.zip');
    if (next) await open(next);
    await laptop.app(({ api }) => api.remove('Scraps'));
    if (!next) await open('Elsewhere'); // as the app does then
    await everythingArrives();
    await t.sleep(1500);
    t.check(`a page that is deleted meanwhile does not come back (${where})`, !t.exists('Scraps') && !(await laptop.toasts()).length, `${t.list()} ${JSON.stringify(await laptop.toasts())}`);
    await laptop.app(async ({ api }) => { await api.restore((await api.trash()).items[0].id); });
    await t.until(() => t.exists('Scraps'));
  }
  await addTo('Scraps', 'g.zip', 'h.zip', 'i.zip');
  await laptop.app(async ({ api }) => { await api.remove('Scraps'); await api.restore((await api.trash()).items[0].id); });
  await open('Elsewhere');
  await everythingArrives();
  t.check('taken back out of the trash, it gets them', await t.until(() => t.exists('Scraps') && /g\.zip[^]*h\.zip[^]*i\.zip/.test(t.read('Scraps'))), t.read('Scraps'));
  await addTo('Scraps', 'j.zip', 'k.zip', 'l.zip');
  await laptop.app(async ({ api }) => { await api.remove('Scraps'); await api.create('Scraps', null, ''); });
  await open('Elsewhere');
  await open('Scraps');
  await everythingArrives();
  await t.sleep(1500);
  t.check('a new page with the same name does not', !/zip/.test(t.read('Scraps')) && !(await laptop.toasts()).length, `${t.read('Scraps')} ${JSON.stringify(await laptop.toasts())}`);
  await Promise.all([laptop.close(), phone.close()]);
}

async function merging(t) {
  const [laptop, phone] = await devices(t, 'Shared');
  await laptop.write('a', ' from the laptop');
  t.check('a change shows on the other device', await t.until(async () => await phone.text('a') === 'Apples from the laptop'));
  t.check('the other device says nothing about it', !(await phone.toasts()).length && await phone.status() === '');

  // Both change the page without knowing of each other.
  await laptop.offline(true);
  await laptop.write('a', ' and more');
  await laptop.dragBox('b', 0, 120);
  await phone.write('b', ' from the phone');
  await phone.write('c', '\nOats');
  await t.until(() => t.read('Shared').includes('Oats'));
  await laptop.write('c', '\nMilk');
  await laptop.offline(false);
  const merged = [box('a', 100, 100, 'Apples from the laptop and more'), box('b', 100, 320, 'Bread from the phone')].join('\n');
  t.check('changes to different notes are brought together', await t.until(() => t.read('Shared').startsWith(merged)), t.read('Shared'));
  t.check('so are lines added to one note', /Corn\n(Milk\nOats|Oats\nMilk)\n/.test(t.read('Shared')) && count(t.read('Shared'), '<!--') === 3, t.read('Shared'));
  const same = () => Promise.all([laptop, phone].map((d) => d.app(({ save }) => save.pageText())));
  t.check('both devices show the result', await t.until(async () => (await same()).every((text) => text === t.read('Shared'))), JSON.stringify(await same()));
  t.check('nobody is bothered with it', ![...await laptop.toasts(), ...await phone.toasts()].some((text) => /device/.test(text)), JSON.stringify(await laptop.toasts()));
  await Promise.all([laptop.close(), phone.close()]);
}

/** Both devices write different things in the same line of note `a`, the phone first. */
async function disagree(t, laptop, phone, name) {
  await laptop.offline(true);
  await laptop.write('a', ' on Monday');
  await phone.write('a', ' on Friday');
  await t.until(() => t.read(name).includes(' on Friday\n\n'));
  await phone.saved();
  await laptop.offline(false);
  await t.until(() => t.read(name).includes('conflict=a'));
}

async function conflicts(t) {
  const [laptop, phone] = await devices(t, 'Conflict');
  await disagree(t, laptop, phone, 'Conflict');
  const file = t.read('Conflict');
  t.check('a line written on two devices: both versions are kept', file.includes('Meet on Monday') && file.includes('Meet on Friday') && count(file, '<!--') === 3, file);
  const said = await laptop.toasts();
  t.check('the person is told, once', said.filter((text) => /changed on another device\. Both versions are kept/.test(text)).length === 1, JSON.stringify(said));
  const copy = (await laptop.boxIds()).find((id) => !['a', 'b'].includes(id));
  t.check('the version from here stays in place', await laptop.text('a') === 'Meet on Monday' && (await laptop.box('a')).x === 100);
  const [mine, other] = [await laptop.box('a'), await laptop.box(copy)];
  t.check('the other one is beside it', other.y === mine.y && other.x >= mine.x + mine.w && other.x < mine.x + mine.w + 100, JSON.stringify([mine, other]));
  t.check('and it says what it is', await laptop.page.locator(`${laptop.boxSel(copy)} .version-label`).innerText().then((text) => text.startsWith('Other version')));
  t.check('the other device sees the same', await t.until(async () => await phone.page.locator(`${phone.boxSel(copy)} .version-label`).count() === 1 && await phone.text('a') === 'Meet on Monday'));
  await laptop.shot('conflict-dark');
  await laptop.page.emulateMedia({ colorScheme: 'light' });
  await laptop.page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await laptop.shot('conflict-light');

  // "Show" in the message leads to the other version.
  await laptop.page.locator('#toast button', { hasText: 'Show' }).click();
  t.check('the message leads to it', await laptop.page.evaluate((id) => document.activeElement.closest('.box')?.dataset.id === id, copy));

  // Choosing: the other version, with a way back; then both; then only mine.
  const label = (d, text) => d.page.locator('.version-label button', { hasText: text });
  await label(laptop, 'Use this').click();
  t.check('“Use this” puts the other version in its place', await t.until(() => /Meet on Friday/.test(t.read('Conflict')) && !/Monday|conflict/.test(t.read('Conflict'))), t.read('Conflict'));
  t.check('on the other device too', await t.until(async () => await phone.text('a') === 'Meet on Friday' && !(await phone.page.locator('.version-label').count())));
  await laptop.page.locator('#toast button', { hasText: 'Undo' }).click();
  t.check('and that can be undone', await t.until(() => /Meet on Monday[^]*conflict=a/.test(t.read('Conflict'))), t.read('Conflict'));
  await t.until(async () => await phone.page.locator('.version-label').count() === 1);
  await label(phone, 'Keep both').click();
  t.check('“Keep both” makes it a note like any other', await t.until(() => /Monday/.test(t.read('Conflict')) && /Friday/.test(t.read('Conflict')) && !/conflict=/.test(t.read('Conflict'))), t.read('Conflict'));
  t.check('its label goes on both devices', await t.until(async () => !(await laptop.page.locator('.version-label').count()) && !(await phone.page.locator('.version-label').count())));

  await disagree(t, laptop, phone, 'Conflict');
  await label(laptop, 'Delete').click();
  t.check('“Delete” leaves the version that is in place', await t.until(() => /Meet on Monday on Monday/.test(t.read('Conflict')) && !/conflict=/.test(t.read('Conflict'))), t.read('Conflict'));

  // The one device deletes the one version, and the other device the other one.
  await disagree(t, laptop, phone, 'Conflict');
  await phone.page.locator('.version-label').waitFor();
  await laptop.offline(true);
  await label(laptop, 'Delete').click();
  await phone.boxMenu('a', 'Delete');
  await t.until(() => !/ id=a /.test(t.read('Conflict')));
  await laptop.offline(false);
  t.check('two versions that were each deleted on another device are both back', await t.until(() => / id=a [^]*Monday[^]*conflict=a[^]*Friday/.test(t.read('Conflict'))), t.read('Conflict'));
  t.check('on both devices', await t.until(async () => (await Promise.all([laptop, phone].map((d) => d.page.locator('.version-label').count()))).join() === '1,1' && await phone.text('a') === await laptop.text('a')));
  t.check('and the person is told why', (await laptop.toasts()).some((text) => /Both are back/.test(text)), JSON.stringify(await laptop.toasts()));
  await Promise.all([laptop.close(), phone.close()]);
}

async function deletions(t) {
  const [laptop, phone] = await devices(t, 'Deletions');
  // Changed here, deleted there.
  await laptop.offline(true);
  await laptop.write('a', ' with news');
  await phone.boxMenu('a', 'Delete');
  await t.until(() => !t.read('Deletions').includes('id=a'));
  await laptop.offline(false);
  t.check('a note changed here and deleted there stays', await t.until(() => t.read('Deletions').includes('First with news')), t.read('Deletions'));
  t.check('the person is told', (await laptop.toasts()).filter((text) => /deleted on another device/.test(text)).length === 1, JSON.stringify(await laptop.toasts()));
  t.check('it is back on the device that deleted it', await t.until(async () => await phone.text('a') === 'First with news'));
  // Deleted here, changed there.
  await laptop.offline(true);
  await laptop.boxMenu('b', 'Delete');
  await phone.write('b', ' with news');
  await t.until(() => t.read('Deletions').includes('Second with news'));
  await laptop.offline(false);
  t.check('a note deleted here and changed there comes back', await t.until(async () => await laptop.text('b') === 'Second with news') && t.read('Deletions').includes('Second with news'), t.read('Deletions'));
  t.check('the person is told that, too', (await laptop.toasts()).filter((text) => /so it is back/.test(text)).length === 1, JSON.stringify(await laptop.toasts()));
  // Deleted here, only moved there: nothing new is in it.
  await laptop.offline(true);
  await laptop.boxMenu('c', 'Delete');
  await phone.dragBox('c', 60, 0);
  await t.until(() => t.read('Deletions').includes('id=c x=160'));
  await laptop.offline(false);
  t.check('a note deleted here and only moved there is gone', await t.until(() => !t.read('Deletions').includes('id=c')) && await t.until(async () => !(await phone.boxIds()).includes('c')), t.read('Deletions'));
  await Promise.all([laptop.close(), phone.close()]);

  // Most notes of a page deleted there, while there are changes here: it is still the same page.
  const [here, there] = await devices(t, 'Cleared');
  await here.offline(true);
  await here.write('a', ' and more');
  for (const id of ['b', 'c', 'd']) await there.boxMenu(id, 'Delete');
  await t.until(() => !/id=[bcd]/.test(t.read('Cleared')));
  await here.offline(false);
  t.check('a page that was mostly cleared out elsewhere is still the same page', await t.until(() => t.read('Cleared').includes('One and more')) && !/id=[bcd]/.test(t.read('Cleared')), t.read('Cleared'));
  t.check('there is no second one', !t.exists('Cleared 2') && (await here.boxIds()).join() === 'a' && !(await here.toasts()).length, JSON.stringify(await here.toasts()));
  await Promise.all([here.close(), there.close()]);
}

// ---------- a box in hand ----------
async function inHand(t) {
  const [laptop, phone] = await devices(t, 'Hand');
  const frame = await t.until(() => laptop.page.frames().find((f) => f.url().includes('/embed/')));
  const started = await t.until(() => frame.evaluate(() => window.started));
  await laptop.page.evaluate(() => document.getElementById('scroller').scrollTo(60, 90));

  // Writing in one note while the other device changes it and two others.
  await laptop.edit('a');
  for (const _ of 'note') await laptop.page.keyboard.press('ArrowLeft');
  await phone.write('b', ' was changed');
  await phone.write('a', '\nA line from the phone');
  await phone.dragBox('c', 40, 0);
  t.check('other notes change at once while one is being written', await t.until(async () => await laptop.text('b') === 'Second was changed' && (await laptop.box('c')).x === 140));
  t.check('the one being written is left alone', await laptop.app(({ state }) => state.editing) === 'a' && await laptop.text('a') === 'First note', await laptop.text('a'));
  await laptop.page.keyboard.type('big ');
  t.check('the caret is where it was', await laptop.text('a') === 'First big note', await laptop.text('a'));
  t.check('what is written meanwhile is saved together with the other change', await t.until(() => t.read('Hand').includes('First big note\nA line from the phone')), t.read('Hand'));
  t.check('and still the one being written is left alone', await laptop.text('a') === 'First big note');
  await laptop.page.keyboard.press('Escape');
  t.check('once the person is done it has both', await t.until(async () => await laptop.text('a') === 'First big note\nA line from the phone'), await laptop.text('a'));
  t.check('the keyboard is still on it', await laptop.page.evaluate(() => document.activeElement.closest('.box')?.dataset.id === 'a' && document.activeElement.className === 'md'), await laptop.page.evaluate(() => document.activeElement.outerHTML.slice(0, 80)));

  // Dragging one while the other device changes it and another.
  await laptop.dragBox('b', 30, 50, {
    hold: async () => {
      const before = await laptop.box('b');
      await phone.write('c', ' was changed');
      await phone.write('b', ' again');
      t.check('other notes change during a drag', await t.until(async () => await laptop.text('c') === 'Third was changed'));
      t.check('the one being dragged does not', await laptop.text('b') === 'Second was changed' && JSON.stringify(await laptop.box('b')) === JSON.stringify(before));
      t.check('a drag that is not over is not saved', !t.read('Hand').includes(`x=${before.x} y=${before.y}`), t.read('Hand'));
    },
  });
  t.check('after the drag it has its new place and the new text', await t.until(() => /id=b x=130 y=250 w=300 -->\nSecond was changed again/.test(t.read('Hand'))) && await laptop.text('b') === 'Second was changed again', t.read('Hand'));
  t.check('on both devices', await t.until(async () => (await phone.box('b')).x === 130 && await phone.text('b') === 'Second was changed again'));

  // Pressed, but not moved yet, when the other device deletes it.
  const id = await phone.app(({ boxes }) => { const { id } = boxes.addTextBox(700, 600, 'To be deleted'); boxes.changed(); return id; });
  await t.until(async () => (await laptop.boxIds()).includes(id));
  await laptop.page.locator(laptop.boxSel(id)).hover();
  const handle = await laptop.page.locator(`${laptop.boxSel(id)} .box-handle`).boundingBox();
  await laptop.page.mouse.move(handle.x + 10, handle.y + 5);
  await laptop.page.mouse.down();
  await phone.boxMenu(id, 'Delete');
  await t.until(() => !t.read('Hand').includes('To be deleted'));
  await t.sleep(500);
  t.check('a note that is pressed stays, though it was deleted elsewhere', (await laptop.boxIds()).includes(id));
  await laptop.page.mouse.move(handle.x + 60, handle.y + 45, { steps: 5 });
  await laptop.page.mouse.up();
  t.check('and goes after the drag', await t.until(async () => !(await laptop.boxIds()).includes(id)) && !(await laptop.app(({ state }) => state.busy)));

  // Written in, and then dragged or selected before that was saved. Neither has to end in a change.
  const places = () => laptop.box('b');
  const place = await places();
  await laptop.edit('b');
  await laptop.page.keyboard.type(' typed');
  await laptop.dragBox('b', 200, 60, { hold: async () => {
    t.check('what was written right before a drag is saved during it', await t.until(() => t.read('Hand').includes('again typed')), t.read('Hand'));
    t.check('but not where the note is held', t.read('Hand').includes(`id=b x=${place.x} y=${place.y} `), t.read('Hand'));
  } });
  await laptop.dragBox('b', -200, -60);
  await laptop.edit('b');
  await laptop.page.keyboard.type(' more');
  await laptop.app(({ state }) => { document.activeElement.blur(); state.busy = true; setTimeout(() => { state.busy = false; }, 1200); });
  t.check('what was written right before a selection rectangle is saved, too', await t.until(() => t.read('Hand').includes('again typed more')), t.read('Hand'));
  t.check('a page that was touched during a drag does not stay unsaved', await laptop.saved() && t.read('Hand').includes(`id=b x=${place.x} y=${place.y} `), t.read('Hand'));

  const at = await laptop.page.evaluate(() => { const s = document.getElementById('scroller'); return [s.scrollLeft, s.scrollTop]; });
  t.check('the view has not moved', at.join() === '60,90', at.join());
  t.check('an embedded file has kept running', await frame.evaluate(() => window.started).catch(() => 'gone') === started);

  // A note that is being written is deleted elsewhere.
  await laptop.edit('c');
  await phone.boxMenu('c', 'Delete');
  await t.until(() => !t.read('Hand').includes('id=c'));
  await t.sleep(400);
  await laptop.page.keyboard.type(' and kept');
  await laptop.page.keyboard.press('Escape');
  t.check('a note deleted elsewhere while it is being written is kept', await t.until(() => t.read('Hand').includes('Third was changed and kept')), t.read('Hand'));
  await laptop.edit('c');
  await phone.boxMenu('c', 'Delete');
  await t.until(() => !t.read('Hand').includes('id=c'));
  t.check('it waits while it is open', (await laptop.boxIds()).includes('c'));
  await laptop.page.keyboard.press('Escape');
  t.check('and goes when nothing new was written', await t.until(async () => !(await laptop.boxIds()).includes('c')) && !t.read('Hand').includes('id=c'), t.read('Hand'));

  // A release that the app does not hear of: the browser's own menu takes it, for one.
  const note = laptop.page.locator(`${laptop.boxSel('b')} .md`);
  const r = await note.boundingBox();
  await laptop.page.mouse.move(r.x + 20, r.y + 8);
  await laptop.page.mouse.down({ button: 'right' });
  await phone.write('b', ' after a right click');
  t.check('a note is not in hand after a right click', await t.until(async () => (await laptop.text('b')).includes('after a right click')), await laptop.text('b'));
  await laptop.page.mouse.up({ button: 'right' });
  await note.dispatchEvent('pointerdown', { button: 0, buttons: 1 });
  await laptop.page.mouse.move(r.x + 30, r.y + 10);
  await phone.write('b', ' and a lost release');
  t.check('nor once the mouse moves with no button down', await t.until(async () => (await laptop.text('b')).includes('and a lost release')), await laptop.text('b'));
  await Promise.all([laptop.close(), phone.close()]);
}

// Files changed by another program.
async function onDisk(t) {
  const [laptop] = await devices(t, 'Disk', 1);
  const heard = await laptop.page.evaluate(async () => { const { on } = await import('/js/core.js'); window.externals = 0; on('external', () => { window.externals += 1; }); return true; });
  await laptop.write('a', ' of mine');
  await laptop.saved();
  await t.sleep(700);
  t.check('a save of its own does not count as a change from elsewhere', heard && await laptop.page.evaluate(() => window.externals) === 0);
  t.write('Disk', t.read('Disk').replace('Other', 'Another'));
  t.check('a change on disk shows', await t.until(async () => await laptop.text('b') === 'Another'));
  t.check('and is announced to the other parts of the app', await laptop.page.evaluate(() => window.externals) === 1, `${await laptop.page.evaluate(() => window.externals)}`);

  // Thirty changes in half a second.
  let asked = 0;
  laptop.page.on('request', (request) => { if (request.url().includes('/api/page?name=Disk')) asked += 1; });
  for (let i = 1; i <= 30; i += 1) { t.write('Disk', t.read('Disk').replace(/Another.*/, `Another ${i}`)); await t.sleep(15); }
  t.check('the last of many changes shows', await t.until(async () => await laptop.text('b') === 'Another 30'), await laptop.text('b'));
  t.check('they are looked at together', asked <= 6, `${asked} requests`);

  // Some programs empty the file first.
  await laptop.page.evaluate(() => { window.blinks = 0; new MutationObserver(() => { if (!document.querySelector('.box')) window.blinks += 1; }).observe(document.getElementById('surface'), { childList: true }); });
  const text = t.read('Disk').replace('Another 30', 'Yet another');
  t.write('Disk', '');
  await t.sleep(250);
  t.write('Disk', text);
  t.check('a file that is emptied and written again does not blink', await t.until(async () => await laptop.text('b') === 'Yet another') && !(await laptop.page.evaluate(() => window.blinks)));

  // Written over while there is something unsaved here.
  await laptop.slowSaves(0);
  await laptop.edit('a');
  await laptop.page.keyboard.type('!');
  t.write('Disk', t.read('Disk').replace('Yet another', 'From disk'));
  t.check('a change on disk and one made here come together', await t.until(() => t.read('Disk').includes('Mine of mine!') && t.read('Disk').includes('From disk')), t.read('Disk'));

  // A save gets there when the file has just been emptied.
  await laptop.saved();
  const whole = t.read('Disk').replace('From disk', 'From disk again');
  await laptop.page.evaluate(() => { window.blinks = 0; new MutationObserver(() => { if (!document.querySelector('.box[data-id="b"]')) window.blinks += 1; }).observe(document.getElementById('surface'), { childList: true }); });
  let isFirst = true;
  await laptop.page.unroute('**/api/page?*');
  await laptop.page.route('**/api/page?*', async (route) => {
    if (isFirst && route.request().method() === 'PUT') {
      isFirst = false;
      t.write('Disk', '');
      setTimeout(() => t.write('Disk', whole), 250);
    }
    await route.continue();
  });
  await laptop.page.keyboard.type('?');
  t.check('a save does not take a file that is being written for an empty page', await t.until(() => t.read('Disk').includes('Mine of mine!?') && t.read('Disk').includes('From disk again')) && !(await laptop.page.evaluate(() => window.blinks)), t.read('Disk'));
  t.check('so there is no other version of anything', !t.read('Disk').includes('conflict=') && !(await laptop.page.locator('.version-label').count()), t.read('Disk'));
  await laptop.close();
}

// ---------- pages that are renamed or deleted elsewhere ----------
async function movedElsewhere(t) {
  // While a save is on its way.
  const [laptop, phone] = await devices(t, 'Trip');
  await laptop.slowSaves(0);
  await laptop.offline(true);
  await laptop.edit('a');
  await laptop.page.keyboard.type(' and passport');
  await phone.page.fill('#page-title', 'Journey');
  await phone.page.keyboard.press('Enter');
  await t.until(() => t.exists('Journey'));
  await laptop.offline(false);
  t.check('a page renamed on another device gets the changes from here', await t.until(() => t.read('Journey').includes('Pack socks and passport')), t.list());
  t.check('the old name does not come back', !t.exists('Trip'), t.list());
  t.check('the window follows', await laptop.isOn('Journey') && await laptop.page.inputValue('#page-title') === 'Journey' && decodeURIComponent(new URL(laptop.page.url()).hash) === '#/page/Journey', laptop.page.url());
  const renames = (await laptop.toasts()).filter((text) => /renamed/.test(text));
  t.check('and says so once', renames.length === 1 && renames[0] === 'This page was renamed to “Journey” on another device.', JSON.stringify(renames));
  t.check('the note can still be written', await laptop.app(({ state }) => state.editing) === 'a');
  await laptop.page.keyboard.type(' and map');
  await laptop.page.keyboard.press('Escape');
  t.check('what comes after goes to the new name', await t.until(() => t.read('Journey').includes('passport and map')), t.read('Journey'));
  await Promise.all([laptop.close(), phone.close()]);

  // Its folder is renamed, then the file in Finder, with and without something unsaved.
  const [other, helper] = await devices(t, 'Work/Plan');
  await other.offline(true);
  await other.write('a', ' more');
  await helper.app(({ api }) => api.renameFolder('Work', 'Jobs'));
  await other.offline(false);
  t.check('a page in a folder that is renamed elsewhere gets the changes from here', await t.until(() => t.exists('Jobs/Plan') && t.read('Jobs/Plan').includes('Plan text more')) && await other.isOn('Jobs/Plan'), t.list());
  await t.sleep(300);
  fs.renameSync(path.join(t.vault, 'Jobs/Plan.md'), path.join(t.vault, 'Jobs/Old plan.md'));
  t.check('a page renamed in Finder is followed', await other.isOn('Jobs/Old plan') && await helper.isOn('Jobs/Old plan'), t.list());
  await other.offline(true);
  await other.write('a', ' and more');
  fs.renameSync(path.join(t.vault, 'Jobs/Old plan.md'), path.join(t.vault, 'Plan B.md'));
  await other.offline(false);
  t.check('also when there is something unsaved here', await t.until(() => t.read('Plan B').includes('Plan text more and more')) && await other.isOn('Plan B') && !t.exists('Jobs/Old plan'), t.list());
  await Promise.all([other.close(), helper.close()]);
}

async function deletedElsewhere(t) {
  const [laptop, phone] = await devices(t, 'Doomed');
  const told = async () => (await laptop.toasts()).filter((text) => /deleted on another device/.test(text));
  // With something unsaved.
  await laptop.offline(true);
  await laptop.write('a', ' that matters');
  await phone.app(({ api }) => api.remove('Doomed'));
  await t.until(() => !t.exists('Doomed'));
  await laptop.offline(false);
  t.check('a page deleted elsewhere comes back with the unsaved changes', await t.until(() => t.exists('Doomed') && t.read('Doomed').includes('Text that matters') && t.read('Doomed').includes('Second')), t.list());
  t.check('it stays open', await laptop.isOn('Doomed') && await laptop.text('a') === 'Text that matters');
  t.check('the person is told once', await t.until(async () => (await told()).length === 1 && /It is back/.test((await told())[0])), JSON.stringify(await laptop.toasts()));
  await laptop.saved();
  await t.sleep(600);
  // With nothing unsaved.
  await phone.app(({ api }) => api.remove('Doomed'));
  t.check('with nothing unsaved it closes and another page opens', await t.until(async () => ![null, 'Doomed'].includes(await laptop.app(({ state }) => state.current))), `${await laptop.app(({ state }) => state.current)}`);
  t.check('it does not come back', !t.exists('Doomed'), t.list());
  t.check('the person is told that, too', (await told()).length === 2, JSON.stringify(await laptop.toasts()));
  await Promise.all([laptop.close(), phone.close()]);

  // Another page has taken its name: the two have nothing in common.
  const [one] = await devices(t, 'Same name', 1);
  await one.offline(true);
  await one.write('a', ' of the first');
  t.write('Same name', box('z', 100, 100, 'A different page altogether'));
  await one.offline(false);
  t.check('a different page that has the name now is left as it is', await t.until(() => t.exists('Same name 2') && t.read('Same name 2').includes('Text of the first')) && t.read('Same name') === box('z', 100, 100, 'A different page altogether'), t.list());
  t.check('the window stays with its own', await one.isOn('Same name 2') && await one.text('a') === 'Text of the first', JSON.stringify(await one.toasts()));
  await one.close();
}

// The open page is deleted, and no other one can open in its place: the connection goes just
// then. The page is still on the screen, and somebody may go on writing on it.
async function leftOver(t) {
  const [laptop] = await devices(t, 'Left', 1);
  const isGone = async (d, id) => ![null, id].includes(await d.app(({ state }) => state.current));
  await laptop.app(({ api }) => api.remove('Left'));
  await laptop.offline(true);
  await laptop.write('a', ' and more');
  t.check('what is written on a deleted page that is still there is kept', await t.until(async () => await laptop.status() === 'Offline. Your changes are kept here and will be saved.') && (await keptCopies(laptop)).some((copy) => copy.includes('Text and more')), await laptop.status());
  await laptop.offline(false);
  t.check('the page comes back with that', await t.until(() => t.exists('Left') && t.read('Left').includes('Text and more')), t.list());
  t.check('the person is told', await t.until(async () => (await laptop.toasts()).length === 1 && /^“Left” was deleted\. It is back/.test((await laptop.toasts())[0])), JSON.stringify(await laptop.toasts()));
  await laptop.saved();
  await laptop.app(({ api }) => api.remove('Left'));
  await laptop.offline(true);
  await t.sleep(300);
  await laptop.offline(false);
  t.check('with nothing written on it, another page opens when the connection is back', await t.until(() => isGone(laptop, 'Left')), `${await laptop.app(({ state }) => state.current)}`);
  t.check('and it stays deleted, without a word', !t.exists('Left') && (await laptop.toasts()).length === 1, `${t.list()} ${JSON.stringify(await laptop.toasts())}`);
  await laptop.close();

  // It is deleted on another device.
  const [one, other] = await devices(t, 'Left too');
  await one.page.route('**/api/page?*', (route) => (/Left/.test(route.request().url()) ? route.continue() : route.abort()));
  await other.app(({ api }) => api.remove('Left too'));
  await t.until(async () => (await one.toasts()).some((text) => /deleted on another device/.test(text)));
  await one.write('a', ' on the laptop');
  t.check('so does one that was deleted on another device', await t.until(() => t.exists('Left too') && t.read('Left too').includes('Text on the laptop')), `${t.list()} ${JSON.stringify(await one.toasts())}`);
  t.check('and it is open again', await one.isOn('Left too') && await one.text('a') === 'Text on the laptop');
  await Promise.all([one.close(), other.close()]);

  // Deleting it takes a moment, and somebody writes on it until then.
  const [quick] = await devices(t, 'Thrown away', 1);
  await quick.page.route('**/api/page?*', async (route) => {
    if (route.request().method() !== 'DELETE') { await route.continue(); return; }
    const answer = await route.fetch();
    await t.sleep(2000);
    await route.fulfill({ response: answer });
  });
  await quick.app(({ api }) => { api.remove('Thrown away'); });
  await t.until(() => !t.exists('Thrown away'));
  await quick.write('a', ' at the last moment');
  t.check('what is written while a page is being deleted is not lost', await t.until(() => t.exists('Thrown away') && t.read('Thrown away').includes('Text at the last moment'), 9000), t.list());
  t.check('the person is told that the page is back', await t.until(async () => (await quick.toasts()).length === 1 && /^“Thrown away” was deleted\. It is back/.test((await quick.toasts())[0])), JSON.stringify(await quick.toasts()));
  await quick.close();

  // Everything on it was deleted here, and then the page was deleted elsewhere. But before that
  // is known here, there is something new on it.
  const [busy] = await devices(t, 'Emptied', 1);
  await busy.page.route('**/api/page?*', async (route) => {
    if (route.request().method() === 'PUT') await t.sleep(1500);
    await route.continue();
  });
  await busy.app(({ state, boxes }) => { for (const id of [...state.boxes.keys()]) boxes.removeBox(id); boxes.changed(); });
  await busy.app(({ save }) => { save.save(); }); // on its way now
  fs.rmSync(path.join(t.vault, 'Emptied.md'));
  await busy.app(({ boxes }) => { boxes.addTextBox(100, 100, 'A new thought'); boxes.changed(); });
  t.check('what was written on an emptied page while it was deleted is not lost', await t.until(() => t.exists('Emptied') && t.read('Emptied').includes('A new thought'), 9000), `${t.list()} ${JSON.stringify(await busy.toasts())}`);
  await busy.close();

  // As a rule the next page does open. A note that somebody was still writing in is no reason
  // to bring the deleted one back.
  const [last] = await devices(t, 'Thrown away', 1);
  await last.edit('a');
  await last.page.keyboard.type(' half a sentence ');
  await last.app(async ({ state, api }) => {
    const { refreshPages, route } = await import('/js/pages.js');
    await api.remove('Thrown away');
    await refreshPages();
    Object.assign(state, { current: null, dirty: false });
    history.replaceState(null, '', '#');
    await route();
  });
  await t.until(() => isGone(last, 'Thrown away'));
  await t.sleep(1500);
  t.check('a page that is deleted while a note in it is open stays deleted', !t.exists('Thrown away') && !(await last.toasts()).length, `${t.list()} ${JSON.stringify(await last.toasts())}`);
  await last.close();
}

// ---------- without a connection ----------
const keptCopies = (d) => d.page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('canvas-notes:kept:')).map((key) => localStorage[key]));

async function offline(t) {
  const [laptop, phone] = await devices(t, 'Offline');
  await laptop.offline(true);
  await laptop.write('a', ' in the tunnel');
  t.check('without a connection the status says so', await t.until(async () => await laptop.status() === 'Offline. Your changes are kept here and will be saved.'), await laptop.status());
  t.check('a copy is kept in the browser', (await keptCopies(laptop)).some((copy) => copy.includes('in the tunnel')));
  t.check('screen readers hear it', (await laptop.page.evaluate(() => window.said)).some((text) => text.startsWith('Offline.')), JSON.stringify(await laptop.page.evaluate(() => window.said)));
  await laptop.shot('offline');
  for (const word of [' one', ' two', ' three']) { await laptop.write('a', word); await t.sleep(700); }
  t.check('there is no stream of messages', (await laptop.toasts()).length === 0, JSON.stringify(await laptop.toasts()));
  t.check('the file is as it was', !t.read('Offline').includes('tunnel'));
  await phone.write('b', ' by phone');
  const start = Date.now();
  await laptop.offline(false);
  t.check('back online everything is saved', await t.until(() => t.read('Offline').includes('Note in the tunnel one two three') && t.read('Offline').includes('Second by phone')), t.read('Offline'));
  t.check('at once', Date.now() - start < 3000, `${Date.now() - start} ms`);
  t.check('the status says so', await t.until(async () => await laptop.status() === 'Saved'), await laptop.status());
  t.check('the copy is gone', await t.until(async () => !(await keptCopies(laptop)).length));
  t.check('what changed meanwhile shows', await t.until(async () => await laptop.text('b') === 'Second by phone'));

  // Another page can be opened neither then nor later be mixed up with the first.
  await laptop.offline(true);
  await laptop.write('a', ' four');
  await laptop.page.evaluate(() => { location.hash = '#/page/Elsewhere'; });
  await t.sleep(300);
  await laptop.offline(false);
  t.check('a page that could not be opened does not cost the changes', await t.until(() => t.read('Offline').includes('three four')), t.read('Offline'));
  await Promise.all([laptop.close(), phone.close()]);
}

async function serverAway(t) {
  const [laptop] = await devices(t, 'Restart', 1);
  await laptop.slowSaves(0);
  await t.stopServer();
  await laptop.write('a', ' while it was down');
  t.check('when the server is down the status says that changes are kept', await t.until(async () => (await laptop.status()).startsWith('Offline. Your changes are kept')), await laptop.status());
  t.write('Restart', t.read('Restart').replace('Second', 'Changed on disk'));
  await t.startServer();
  t.check('it is saved when the server is back', await t.until(() => t.read('Restart').includes('Note while it was down') && t.read('Restart').includes('Changed on disk'), 12000), t.read('Restart'));
  t.check('what changed meanwhile shows', await t.until(async () => await laptop.text('b') === 'Changed on disk', 12000));
  await t.until(async () => await laptop.status() === 'Saved');
  t.write('Restart', t.read('Restart').replace('Changed on disk', 'Changed again'));
  t.check('and it hears of changes again', await t.until(async () => await laptop.text('b') === 'Changed again'));
  t.check('without a word about it', !(await laptop.toasts()).length, JSON.stringify(await laptop.toasts()));

  // A short interruption is not worth a word.
  await laptop.page.evaluate(() => { window.statuses.length = 0; });
  await laptop.offline(true);
  await laptop.offline(false);
  await t.sleep(1800);
  t.check('a short interruption is not mentioned', !(await laptop.page.evaluate(() => window.statuses)).some((text) => /Offline/.test(text)), JSON.stringify(await laptop.page.evaluate(() => window.statuses)));
  await laptop.close();
}

// ---------- windows that close or crash ----------
async function crash(t) {
  const [laptop] = await devices(t, 'Crash', 1);
  const context = laptop.page.context();
  // A window that crashes has no time for a last request, unlike one that is closed.
  const crashed = async (d) => {
    const gone = d.page.waitForEvent('crash');
    d.page.goto('chrome://crash').catch(() => {});
    await gone;
    await d.page.close();
  };
  await laptop.offline(true);
  await laptop.write('a', ' before the crash');
  await t.until(async () => (await keptCopies(laptop)).length === 1);
  await crashed(laptop);
  t.write('Crash', t.read('Crash').replace('Second', 'Second, changed since'));
  await context.setOffline(false);
  // The next window opens another page first.
  const next = await show(t, await context.newPage(), 'Elsewhere');
  t.check('changes from before a crash are saved, also to a page that is not open', await t.until(() => t.read('Crash').includes('Text before the crash') && t.read('Crash').includes('changed since')), t.read('Crash'));
  t.check('the copy is gone then', await t.until(async () => !(await keptCopies(next)).length));
  await next.page.evaluate(() => { location.hash = '#/page/Crash'; });
  await next.isOn('Crash');
  t.check('the page has them', await next.text('a') === 'Text before the crash' && await next.text('b') === 'Second, changed since', JSON.stringify(await next.texts()));

  // Now the page that opens is the one with changes, and it was changed in the same place.
  await next.offline(true);
  await next.write('a', ' and mine');
  await t.until(async () => (await keptCopies(next)).some((copy) => copy.includes('and mine')));
  await crashed(next);
  t.write('Crash', t.read('Crash').replace('before the crash', 'before the crash and theirs'));
  await context.setOffline(false);
  const last = await show(t, await context.newPage(), 'Crash');
  t.check('a conflict with a kept copy loses nothing either', await t.until(() => /and mine/.test(t.read('Crash')) && /and theirs/.test(t.read('Crash')) && /conflict=a/.test(t.read('Crash'))), t.read('Crash'));
  t.check('and shows', await t.until(async () => (await last.texts()).some((text) => /and mine/.test(text)) && await last.page.locator('.version-label').count() === 1), JSON.stringify(await last.texts()));

  // A copy from another notes folder that was served at this address is none of our business.
  await last.page.evaluate(() => { localStorage['canvas-notes:kept:strange:1'] = JSON.stringify({ vault: '/another/folder', time: 1, left: true, id: 'Crash', rev: 'x', file: '', next: '<!-- box id=q x=1 y=40 w=300 -->\nStrange', own: [] }); });
  await last.page.reload();
  await last.isOn('Crash');
  await t.sleep(900);
  t.check('a copy from another notes folder is left alone', !t.read('Crash').includes('Strange') && (await keptCopies(last)).length === 1);
  await last.close();
}

async function closing(t) {
  const [laptop] = await devices(t, 'Closing', 1);
  const context = laptop.page.context();
  await laptop.edit('a');
  await laptop.page.keyboard.type(' at the last moment');
  await laptop.page.goto('about:blank');
  t.check('a change made right before the window closes is saved', await t.until(() => t.read('Closing').includes('Text at the last moment')), t.read('Closing'));

  // More than a closing window can be sure to send, and the server is away at that moment, so
  // that it surely does not arrive. Another window of this browser takes over …
  const [one, two] = [await show(t, await context.newPage(), 'Long'), await show(t, await context.newPage(), 'Elsewhere')];
  await one.edit('a');
  await t.stopServer();
  await one.page.keyboard.type(' first');
  await one.page.goto('about:blank');
  await t.startServer();
  t.check('a long page is saved by another window that is open', await t.until(() => t.read('Long').includes('Text first')), t.read('Long').slice(0, 80));
  t.check('and that leaves no copy', await t.until(async () => !(await keptCopies(two)).length));
  // … or the next one that is opened.
  const three = await show(t, await context.newPage(), 'Long');
  await two.page.close();
  await three.edit('a');
  await t.stopServer();
  await three.page.keyboard.type(' second');
  await three.page.goto('about:blank');
  await t.startServer();
  await t.sleep(500);
  t.check('without one it is not lost, but waits', !t.read('Long').includes('second'));
  const four = await show(t, await context.newPage(), 'Elsewhere');
  t.check('until this browser opens the app again', await t.until(() => t.read('Long').includes('Text first second')), t.read('Long').slice(0, 80));

  // A window that is still there keeps its copies to itself.
  const five = await show(t, await context.newPage(), 'Closing');
  await five.page.route('**/api/page?*', (route) => (route.request().method() === 'PUT' ? route.abort() : route.continue()));
  await five.write('a', ' and held');
  await t.until(async () => (await keptCopies(five)).length === 1);
  await four.page.reload();
  await four.isOn('Elsewhere');
  await t.sleep(900);
  t.check('a window does not take over what another open one is saving', !t.read('Closing').includes('held') && (await keptCopies(four)).length === 1);
  await five.page.unroute('**/api/page?*');
  t.check('that one saves it itself', await t.until(() => t.read('Closing').includes('and held'), 10000), t.read('Closing'));
  await context.close();
}

/** A phone is locked, or its app is put away. It may stop the page right then, and with it every
 *  request that was not sent as one that outlives the page. */
async function putAway(t) {
  const page = await t.newPage();
  await page.addInitScript(() => {
    Object.assign(window, { puts: [], answersTake: 0 });
    const real = window.fetch;
    window.fetch = async (url, init = {}) => {
      if (init.method !== 'PUT') return real(url, init);
      const { content } = JSON.parse(init.body);
      window.puts.push({ text: content.split('\n')[1], lasts: Boolean(init.keepalive) });
      const answer = await real(url, init);
      await new Promise((done) => { setTimeout(done, window.answersTake); });
      return answer;
    };
  });
  const phone = await show(t, page, 'Pocket');
  const puts = (after) => page.evaluate((after) => window.puts.filter(({ text }) => text.endsWith(after)), after);
  const closes = () => page.evaluate(() => { window.dispatchEvent(new PageTransitionEvent('pagehide')); });
  const lasting = (list) => list.length === 1 && list[0].lasts;
  const type = (text) => page.keyboard.type(text);

  await phone.edit('a');
  await type(' one');
  await hide(page);
  t.check('what was written right before the window is put away goes in a request that outlives it', await t.until(async () => lasting(await puts('one'))), JSON.stringify(await puts('')));
  await closes();
  await t.sleep(300);
  t.check('and is not sent again when the window closes then', lasting(await puts('one')), JSON.stringify(await puts('one')));
  // Seen again, it looks at once whether there is anything to save. Let it.
  const line = page.waitForResponse((response) => response.url().endsWith('/api/events'));
  await hide(page, false);
  await line;
  await t.sleep(200);
  await type(' two');
  // When a window closes, the browser says so and that it is hidden, in one go.
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide'));
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await t.sleep(300);
  t.check('nor when it is hidden as it closes', lasting(await puts('two')), JSON.stringify(await puts('two')));

  // An ordinary save is on its way already.
  await hide(page, false);
  await phone.saved();
  await page.evaluate(() => { window.answersTake = 1500; });
  await type(' three');
  await t.until(async () => (await puts('three')).length);
  await hide(page);
  const both = await puts('three');
  t.check('a save that is on its way is sent once more, to outlive the window', both.map(({ lasts }) => lasts).join() === 'false,true', JSON.stringify(both));
  await hide(page, false);
  await phone.saved();
  await type(' four');
  await t.until(async () => (await puts('four')).length);
  await type(' five');
  await hide(page);
  t.check('so is what was written since, without waiting for the answer', lasting(await puts('five')) && (await puts('four')).length === 1, JSON.stringify(await puts('')));
  await hide(page, false);
  t.check('all of it is saved, and nothing looks like a change from elsewhere', await phone.saved() && t.read('Pocket') === box('a', 100, 100, 'Text one two three four five') && !(await phone.toasts()).length, `${t.read('Pocket')} ${JSON.stringify(await phone.toasts())}`);
  await phone.close();

  // More than 64 KB cannot be sent like that, and trying would be an error.
  const other = await show(t, await t.newPage(), 'Long');
  await other.edit('a');
  await other.page.keyboard.type(' in the pocket');
  await hide(other.page);
  t.check('a page that is too long for that goes as ever', await t.until(() => t.read('Long').includes(' in the pocket')) && !/Offline/.test(await other.status()), await other.status());
  await other.close();
}

// ---------- the line to the server ----------
/** Between a browser and the server: can fall silent without closing anything, as a network
 *  does when a laptop sleeps or a router forgets a connection. */
async function startProxy(target) {
  const pairs = new Set();
  const server = net.createServer((client) => {
    const pair = { client, dead: false };
    const up = net.connect(target, '127.0.0.1');
    pairs.add(pair);
    client.on('data', (data) => { if (!pair.dead) up.write(data); });
    up.on('data', (data) => { if (!pair.dead) client.write(data); });
    up.on('close', () => { if (!pair.dead) client.end(); });
    client.on('close', () => { up.destroy(); pairs.delete(pair); });
    for (const socket of [client, up]) socket.on('error', () => { /* closed */ });
  });
  // Not the port next to the server's: run-ui.js gives that one to another test.
  await new Promise((resolve) => { server.listen(Number(process.env.PROXY_PORT) || 0, '127.0.0.1', resolve); });
  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    silence() { for (const pair of pairs) pair.dead = true; },
    cut() { for (const { client } of pairs) client.destroy(); },
    close() { server.close(); for (const { client } of pairs) client.destroy(); },
  };
}

async function deadLine(t) {
  const proxy = await startProxy(t.port);
  try {
    const page = await t.newPage();
    await page.clock.install();
    const laptop = await show(t, page, 'Line', proxy.url);
    t.write('Line', box('a', 100, 100, 'Heard'));
    t.check('changes arrive through a proxy', await t.until(async () => await laptop.text('a') === 'Heard'));

    // Something on the way closes the connection.
    proxy.cut();
    t.write('Line', box('a', 100, 100, 'After a cut'));
    t.check('a line that was cut is made again', await t.until(async () => await laptop.text('a') === 'After a cut', 10000), await laptop.text('a'));

    // It goes silent, and nothing says so.
    await t.sleep(300);
    proxy.silence();
    t.write('Line', box('a', 100, 100, 'After a silence'));
    await t.sleep(800);
    t.check('a dead line does not show by itself', await laptop.text('a') === 'After a cut');
    await page.clock.fastForward(50000);
    t.check('the app notices that it is dead and catches up', await t.until(async () => { await page.clock.runFor(500); return await laptop.text('a') === 'After a silence'; }, 20000), await laptop.text('a'));

    // A save gets lost that way, too.
    await t.sleep(300);
    await laptop.edit('a');
    proxy.silence();
    await page.keyboard.type(' and a save');
    await page.keyboard.press('Escape');
    await page.clock.runFor(1500);
    t.check('a save into a dead line does not arrive', !t.read('Line').includes('and a save'));
    await page.clock.fastForward(50000);
    t.check('it is sent again', await t.until(async () => { await page.clock.runFor(500); return t.read('Line').includes('After a silence and a save'); }, 20000), t.read('Line'));

    // The window was hidden meanwhile, as when a laptop is closed.
    await t.sleep(300);
    await hide(page);
    proxy.silence();
    t.write('Line', box('a', 100, 100, 'After a sleep'));
    await page.clock.fastForward(20000);
    const clock = () => page.evaluate(() => Date.now());
    const start = await clock();
    await hide(page, false);
    const caughtUp = await t.until(async () => { await page.clock.runFor(200); return await laptop.text('a') === 'After a sleep'; }, 20000);
    const took = await clock() - start;
    t.check('when the window is seen again it does not wait until then', caughtUp && took < 25000, `${took} ms, ${await laptop.text('a')}`);
    await laptop.close();
  } finally { proxy.close(); }
}

/** A browser opens six connections to one server at most, for all its windows together. */
async function manyTabs(t) {
  const context = await t.browser.newContext();
  const tabs = [];
  for (let n = 1; n <= 8; n += 1) {
    const tab = await show(t, await context.newPage(), 'Tabs').catch(() => null);
    if (!tab) break;
    if (tabs.length) await hide(tabs.at(-1).page); // the new one lies on top of it
    tabs.push(tab);
  }
  t.check('eight tabs of the app can be open in one browser', tabs.length === 8, `${tabs.length} were shown`);
  const [first, last] = [tabs[0], tabs.at(-1)];
  await last.write('a', ', saved from the last one');
  t.check('and it can still save', await t.until(() => t.read('Tabs').includes('from the last one')), await last.status());

  // A tab that was in the back is up to date when it is seen again, and stays so.
  await hide(last.page);
  const lines = [];
  first.page.on('request', (request) => { if (request.url().endsWith('/api/events')) lines.push(request); });
  await hide(first.page, false);
  await first.page.evaluate(() => { window.dispatchEvent(new Event('focus')); }); // browsers say both
  t.check('a tab that is seen again catches up', await t.until(async () => /last one$/.test(await first.text('a'))), await first.text('a'));
  t.write('Tabs', box('a', 100, 100, 'Written on disk'));
  t.check('and hears of changes again', await t.until(async () => await first.text('a') === 'Written on disk'), await first.text('a'));
  t.check('on one new connection', lines.length === 1, `${lines.length}`);
  t.check('the ones in the back wait until they are seen', await last.text('a') === 'Start, saved from the last one' && !(await last.toasts()).length, await last.text('a'));

  // One that was opened in the back and has never been seen.
  const page = await context.newPage();
  await page.addInitScript(() => { Object.defineProperty(document, 'hidden', { value: true, configurable: true }); });
  const behind = await show(t, page, 'Tabs');
  await hide(page, false);
  t.write('Tabs', box('a', 100, 100, 'Written again'));
  t.check('a tab that was opened in the back hears of changes once it is seen', await t.until(async () => await behind.text('a') === 'Written again'), await behind.text('a'));
  await context.close();
}

// ---------- what the person reads ----------
async function status(t) {
  const [laptop] = await devices(t, 'Status', 1);
  const statuses = () => laptop.page.evaluate(() => window.statuses);
  t.check('nothing is said before there is something to say', await laptop.status() === '');
  await laptop.edit('a');
  await laptop.page.keyboard.type(' and on it goes, word by word, for a while', { delay: 90 });
  t.check('while somebody writes the status is steady', (await statuses()).join('|') === 'Saving…', (await statuses()).join('|'));
  await laptop.page.keyboard.press('Escape');
  t.check('then it says “Saved”', await t.until(async () => await laptop.status() === 'Saved') && (await statuses()).join('|') === 'Saving…|Saved', (await statuses()).join('|'));
  t.check('a screen reader does not hear that each time', await laptop.page.getAttribute('#save-status', 'aria-live') === 'off' && !(await laptop.page.evaluate(() => window.said)).length);

  // The server refuses.
  const refuse = (answer) => laptop.page.route('**/api/page?*', (route) => (route.request().method() === 'PUT' ? route.fulfill(answer) : route.continue()));
  await refuse({ status: 500, json: { error: 'The disk is full.' } });
  await laptop.write('a', ' …');
  t.check('when the server cannot save the person hears why', await t.until(async () => (await laptop.toasts()).includes('Could not save: The disk is full.')), JSON.stringify(await laptop.toasts()));
  t.check('the status says so, too', await t.until(async () => await laptop.status() === 'Not saved. Your changes are kept here.'), await laptop.status());
  await t.sleep(3500);
  t.check('but only once', (await laptop.toasts()).length === 1, JSON.stringify(await laptop.toasts()));
  await laptop.page.unroute('**/api/page?*');
  t.check('it is saved as soon as that is possible', await t.until(() => t.read('Status').includes('…'), 12000));

  // It cannot for another reason, or cannot be reached at all.
  await refuse({ status: 503, json: { error: 'The notes folder is not there.' } });
  await laptop.write('a', ' and then');
  t.check('a server that says what is wrong is not “offline”', await t.until(async () => (await laptop.toasts()).includes('Could not save: The notes folder is not there.')) && await laptop.status() === 'Not saved. Your changes are kept here.', `${await laptop.status()} ${JSON.stringify(await laptop.toasts())}`);
  await laptop.page.unroute('**/api/page?*');
  await refuse({ status: 502, body: 'Bad gateway' });
  t.check('one that a proxy cannot reach is', await t.until(async () => /^Offline/.test(await laptop.status()), 12000), await laptop.status());
  await laptop.page.unroute('**/api/page?*');
  t.check('and everything is saved once it is there', await t.until(() => t.read('Status').includes('and then'), 12000) && await t.until(async () => await laptop.status() === 'Saved'), await laptop.status());

  // The password was changed.
  await refuse({ status: 401, json: { error: 'Please sign in.', login: '/login' } });
  await laptop.write('a', ' signed out');
  t.check('a window that is signed out says so', await t.until(async () => (await laptop.toasts()).some((text) => /signed out/.test(text))) && await t.until(async () => await laptop.status() === 'Not saved. Please sign in.'), await laptop.status());
  t.check('and keeps the changes', (await keptCopies(laptop)).some((copy) => copy.includes('signed out')));
  await laptop.close();

  // On a phone there is no room for a sentence in the bar.
  const phone = await show(t, await t.newPage({ viewport: { width: 390, height: 780 } }), 'Status');
  await phone.offline(true);
  await phone.write('a', ' on the train');
  t.check('on a narrow screen the bar says “Offline”', await t.until(async () => (await phone.page.locator('#save-status').innerText()).trim() === 'Offline'), await phone.page.locator('#save-status').innerText());
  t.check('and the rest comes as a message', (await phone.toasts()).join() === 'Offline. Your changes are kept here and will be saved.', JSON.stringify(await phone.toasts()));
  await phone.shot('offline-narrow');
  await phone.offline(false);
  await phone.saved();
  await phone.close();
}

// ---------- everything at once ----------
// Two devices write, move, add and delete notes at random and lose their connection now and
// then. Every word is written once, so it is easy to see whether one is missing at the end.
async function soak(t) {
  const seconds = Number(process.env.SOAK) || 20;
  const seed = Number(process.env.SEED) || Math.floor(Math.random() * 1e6);
  let n = seed;
  const random = () => { n = (Math.imul(n, 1103515245) + 12345) & 0x7fffffff; return n / 0x7fffffff; };
  const any = (list) => list[Math.floor(random() * list.length)];
  const both = await devices(t, 'Soak');
  for (const d of both) d.page.setDefaultTimeout(2000);
  const written = new Map(); // word -> who wrote it
  const removed = new Set(); // words somebody deleted, having seen them
  const wordsIn = (text) => text?.match(/\bw\d+x\b/g) || [];
  const done = {};
  let next = 0;

  const actions = {
    async write(d, id, who) {
      await d.edit(id);
      const word = `w${next += 1}x`;
      if (random() < 0.4) await d.page.keyboard.press('Enter');
      await d.page.keyboard.type(` ${word}`, { delay: random() * 60 });
      if (wordsIn(await d.text(id)).includes(word)) written.set(word, who);
      if (random() < 0.3) await t.sleep(random() * 900);
      await d.page.keyboard.press('Escape');
    },
    async replace(d, id, who) {
      await d.edit(id);
      const before = wordsIn(await d.text(id));
      const word = `w${next += 1}x`;
      await d.page.keyboard.press('ControlOrMeta+a');
      await d.page.keyboard.type(word);
      if (await d.text(id) === word) { written.set(word, who); before.forEach((w) => removed.add(w)); }
      await d.page.keyboard.press('Escape');
    },
    async add(d, id, who) {
      await d.page.locator('#add-text').click();
      const word = `w${next += 1}x`;
      await d.page.keyboard.type(word);
      if ((await d.texts()).includes(word)) written.set(word, who);
      await d.page.keyboard.press('Escape');
    },
    async nudge(d, id) {
      await d.page.locator(`${d.boxSel(id)} .box-handle`).focus();
      await d.page.keyboard.press(any(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']));
    },
    async drag(d, id) {
      const r = await d.page.locator(`${d.boxSel(id)} .box-handle`).boundingBox();
      if (!r || r.y < 60 || r.y > 850 || r.x > 1350) return;
      const from = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      await d.drag(from, { x: from.x + 10 + random() * 80, y: from.y + 10 + random() * 60 }, { steps: 6, hold: () => t.sleep(random() * 500) });
    },
    async remove(d, id) {
      const text = await d.app(({ state, boxes, arg }) => {
        const record = state.boxes.get(arg);
        if (!record || state.boxes.size < 4) return '';
        const { text } = record.box;
        boxes.deleteBox(record.box);
        return text;
      }, id);
      wordsIn(text).forEach((w) => removed.add(w));
    },
    // What somebody wrote can go with their own undo, but not with somebody else's.
    async undo(d, id, who) {
      const [before, after] = await d.app(async ({ state, arg }) => {
        const history = await import('/js/history.js');
        const all = () => [...state.boxes.values()].map(({ box }) => box.text).join(' ');
        const before = all();
        for (let i = 0; i < arg.times; i++) history[arg.way]();
        return [before, all()];
      }, { way: random() < 0.6 ? 'undo' : 'redo', times: Math.ceil(random() * 6) });
      const left = wordsIn(after);
      for (const word of wordsIn(before)) if (!left.includes(word) && written.get(word) === who) removed.add(word);
    },
    async away(d) {
      await d.offline(true);
      setTimeout(() => d.offline(false).catch(() => {}), 300 + random() * 2500);
    },
  };
  const mix = ['write', 'write', 'write', 'write', 'write', 'replace', 'add', 'add', 'nudge', 'nudge', 'drag', 'drag', 'remove', 'remove', 'undo', 'undo', 'undo', 'away'];

  const end = Date.now() + seconds * 1000;
  await Promise.all(both.map(async (d, who) => {
    while (Date.now() < end) {
      const ids = await d.app(({ state }) => [...state.boxes.keys()]);
      const action = any(mix);
      // A note may be gone before it can be touched. Then something else is done.
      try { await actions[action](d, any(ids), who); done[action] = (done[action] || 0) + 1; } catch (err) { if (process.env.VERBOSE) console.log(action, err.message.split('\n')[0]); }
      await t.sleep(random() * 150);
    }
  }));
  await t.sleep(3000);
  // What is in hand waits. A drag over the text of a note ends in writing there, for one.
  await Promise.all(both.map(async (d) => { await d.offline(false); await d.page.keyboard.press('Escape'); }));

  const shown = () => Promise.all(both.map((d) => d.app(({ save }) => save.pageText())));
  const isQuiet = async () => {
    const texts = await shown();
    return texts.every((text) => text === t.read('Soak')) && (await Promise.all(both.map((d) => d.app(({ save }) => !save.isDirty())))).every(Boolean);
  };
  const info = `seed ${seed}, ${JSON.stringify(done)}`;
  const inHand = (d) => d.app(({ state }) => ({ editing: state.editing, busy: state.busy, focus: document.activeElement?.closest('.box')?.dataset.id, on: document.activeElement?.className }));
  t.check(`soak: both devices end up with the same page (${info})`, await t.until(isQuiet, 15000), JSON.stringify([...await shown(), t.read('Soak'), ...await Promise.all(both.map(inHand))]));
  const there = new Set(wordsIn(t.read('Soak')));
  const missing = [...written.keys()].filter((word) => !there.has(word) && !removed.has(word));
  t.check(`soak: none of the ${written.size} words written is missing`, written.size > 5 && !missing.length, `${info}; missing ${missing.map((w) => `${w} (${written.get(w)})`)}\n${t.read('Soak')}`);
  t.check('soak: no copies are left behind', (await Promise.all(both.map(keptCopies))).every((copies) => !copies.length));
  await Promise.all(both.map((d) => d.close()));
}

// ---------- running them ----------
const scenarios = { saves, switching, ownMoves, slowFiles, merging, conflicts, deletions, inHand, onDisk, movedElsewhere, deletedElsewhere, leftOver, offline, serverAway, crash, closing, putAway, deadLine, manyTabs, status, soak };
const only = process.env.ONLY?.split(',');

const three = (a, b, c) => [box('a', 100, 100, a), box('b', 100, 200, b), ...(c ? [box('c', 100, 400, c)] : [])].join('\n');
run('sync', {
  // Refused and impossible requests are what this is about. Everything else in the console counts.
  allow: /status of (40[149]|50[023])|ERR_(INTERNET_DISCONNECTED|CONNECTION_|EMPTY_RESPONSE|FAILED|NETWORK_CHANGED|INCOMPLETE_CHUNKED)/,
  files: { 'assets/counter.html': '<!doctype html><title>Counter</title><p>Running</p><script>window.started = Math.random();</script>' },
  pages: {
    Elsewhere: box('e', 100, 100, 'Another page'),
    Saves: box('a', 100, 100, 'Start'),
    Here: box('h', 100, 100, 'Here'),
    There: box('t', 100, 100, 'There'),
    Draft: box('a', 100, 100, 'Draft'),
    Album: box('a', 100, 100, 'Pictures'),
    Scrap: box('a', 100, 100, 'Cuttings'),
    Shared: three('Apples', 'Bread', 'Corn'),
    Conflict: [box('a', 100, 100, 'Meet'), box('b', 100, 300, 'Other')].join('\n'),
    Deletions: three('First', 'Second', 'Third'),
    Cleared: `${three('One', 'Two', 'Three')}\n${box('d', 100, 600, 'Four')}`,
    Hand: `${three('First note', 'Second', 'Third')}\n<!-- box id=e x=600 y=200 w=400 h=200 type=html -->\n![[assets/counter.html]]\n`,
    Disk: three('Mine', 'Other'),
    Trip: box('a', 100, 100, 'Pack socks'),
    'Work/Plan': box('a', 100, 100, 'Plan text'),
    Doomed: three('Text', 'Second'),
    'Same name': box('a', 100, 100, 'Text'),
    Left: box('a', 100, 100, 'Text'),
    'Left too': box('a', 100, 100, 'Text'),
    'Thrown away': box('a', 100, 100, 'Text'),
    Emptied: box('a', 100, 100, 'Text'),
    Offline: three('Note', 'Second'),
    Restart: three('Note', 'Second'),
    Crash: three('Text', 'Second'),
    Closing: box('a', 100, 100, 'Text'),
    Pocket: box('a', 100, 100, 'Text'),
    Long: [box('a', 100, 100, 'Text'), box('b', 600, 100, 'A long line of text that goes on and on. '.repeat(2000).trim())].join('\n'),
    Line: box('a', 100, 100, 'Start'),
    Tabs: box('a', 100, 100, 'Start'),
    Status: box('a', 100, 100, 'Text'),
    Soak: three('w9001x', 'w9002x', 'w9003x'),
  },
}, async (t) => {
  t.exists = (id) => fs.existsSync(path.join(t.vault, `${id}.md`));
  t.list = () => fs.readdirSync(t.vault, { recursive: true }).filter((file) => file.endsWith('.md')).join(', ');
  for (const [name, scenario] of Object.entries(scenarios)) {
    if (only && !only.includes(name)) continue;
    try { await scenario(t); } catch (err) { t.check(`${name} ran to its end`, false, err.stack); }
  }
});

// Import and export: the dialog, downloads, imports with their progress and results, files
// dropped on the app, the share sheet, the menu entries and printing.
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run } = require('../harness');
const { bufferSource, openZip, zipToBuffer } = require('../../lib/zip');

const box = (text, id = 'a') => `<!-- box id=${id} x=80 y=80 w=420 -->\n${text}\n`;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
const makeZip = (files) => zipToBuffer(Object.entries(files).map(([name, data]) => ({ name, data: Buffer.from(data) })));
/** The files in a zip: name -> contents. Reading them also checks every checksum. */
async function unzip(data) {
  const zip = await openZip(bufferSource(Buffer.isBuffer(data) ? data : fs.readFileSync(data)));
  const files = {};
  for (const entry of zip.entries) if (!entry.directory) files[entry.name] = await zip.read(entry);
  return files;
}

const pages = {
  Welcome: box('# Welcome'),
  Ideas: box('# My ideas'),
  'DSA/Binary Search': `${box('# Binary search\n\n![picture](assets/p.png)')}\n<!-- box id=b x=80 y=400 w=420 h=200 type=html -->\n![[assets/widget.html]]\n`,
  'DSA/Trees/AVL': box('# AVL\n\n[[DSA/Binary Search]]'),
  '알고리즘/이진 탐색 “메모”': box('# 이진 탐색'),
};
const files = {
  'assets/p.png': PNG, 'assets/widget.html': '<p>widget</p>', 'assets/unused.pdf': '%PDF-1.4 unused',
  '.trash/Old.md': 'thrown away',
};
// Failures this test causes on purpose.
const allow = /ERR_CONNECTION_REFUSED|ERR_INCOMPLETE_CHUNKED_ENCODING .*api\/events|\/api\/import\?name=(broken|binary|pictures)|status of 507/;

run('transfer', { pages, files, allow }, async (t) => {
  const { page, check, until, vault } = t;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-notes-transfer-files-'));
  const file = (name, data) => { const p = path.join(tmp, name); fs.writeFileSync(p, data); return p; };
  const has = (rel) => fs.existsSync(path.join(vault, rel));

  const open = async (id, on = page) => {
    await on.goto(`${t.url}#/page/${encodeURIComponent(id)}`);
    await on.waitForFunction((name) => document.title.includes(name), id.split('/').pop());
  };
  const press = (name, on = page) => on.click(`#transfer [data-do="${name}"]:visible`);
  const openDialog = async (on = page) => { await on.click('#open-transfer'); await on.waitForSelector('#transfer[open]'); };
  const closeDialog = async () => { await page.keyboard.press('Escape'); await page.waitForSelector('#transfer', { state: 'hidden' }); };
  const note = () => page.textContent('#transfer [role="status"]');
  const view = (name) => until(() => page.isVisible(`#transfer [data-view="${name}"]`));
  const summary = async () => { await view('result'); return page.textContent('#transfer [data-part="summary"]'); };
  const inList = (id) => page.evaluate(async (id) => (await import('/js/core.js')).state.pages.includes(id), id);
  const toast = () => page.evaluate(() => { const el = document.getElementById('toast'); return el.hidden ? '' : el.textContent; });
  const tidyToast = () => page.evaluate(() => { document.getElementById('toast').hidden = true; });
  const exported = async (name) => {
    const [download] = await Promise.all([page.waitForEvent('download'), press(name)]);
    return { name: download.suggestedFilename(), file: await download.path() };
  };
  /** Choose files in the dialog, set the options, import, and give back the summary. */
  const importFiles = async (paths, { folder, conflict } = {}) => {
    await openDialog();
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), press('choose')]);
    await chooser.setFiles(paths);
    await view('setup');
    if (folder) {
      await until(() => page.locator('#transfer option', { hasText: folder }).count());
      await page.selectOption('#transfer select', { label: folder });
    }
    if (conflict) await page.check(`#transfer input[value="${conflict}"]`);
    await page.click('#transfer [data-part="go"]');
    return summary();
  };
  /** Drag files over an element and, unless told otherwise, let go of them. */
  const drop = (selector, list, { release = true, at = null } = {}) => page.evaluate(async ({ selector, list, release, at }) => {
    const dt = new DataTransfer();
    for (const { name, type, b64 } of list) dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], name, { type }));
    const target = document.querySelector(selector);
    const r = target.getBoundingClientRect();
    const init = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: at?.x ?? r.x + 20, clientY: at?.y ?? r.y + 10 };
    for (const type of release ? ['dragenter', 'dragover', 'drop'] : ['dragenter', 'dragover']) target.dispatchEvent(new DragEvent(type, init));
  }, { selector, release, at, list: list.map(({ name, type = '', data }) => ({ name, type, b64: Buffer.from(data).toString('base64') })) });

  // ---------- the button and the dialog ----------
  await open('Ideas');
  await page.evaluate(() => { window.sameWindow = true; });
  await openDialog();
  check('focus moves into the dialog, to its first button', await page.evaluate(() => document.activeElement.dataset.do) === 'everything');
  check('the dialog has a name', await page.evaluate(() => document.getElementById(document.getElementById('transfer').getAttribute('aria-labelledby')).textContent) === 'Import and export');
  check('a page at the top level offers no folder to export', !(await page.isVisible('#transfer [data-do="folder"]')));
  check('no Share button where the browser cannot share files', !(await page.isVisible('#transfer [data-do="share"]')));
  await t.shot('home');
  await closeDialog();
  check('Escape closes it and focus goes back to the button', await page.evaluate(() => document.activeElement.id) === 'open-transfer');
  await openDialog();
  await page.mouse.click(5, 300);
  check('a click outside closes it too', await until(() => page.isHidden('#transfer')));

  // ---------- export ----------
  await open('DSA/Binary Search');
  // Saving takes a while, so an export that did not wait for it would miss the new text.
  await page.route('**/api/page?*', async (route) => {
    if (route.request().method() === 'PUT') await t.sleep(600);
    await route.continue().catch(() => { /* the test has moved on */ });
  });
  await page.mouse.click(1000, 500);
  await page.keyboard.type('Typed a moment ago');
  await openDialog();
  const all = await exported('everything');
  const allFiles = await unzip(all.file);
  const names = Object.keys(allFiles);
  check('“Everything” is named after the notes folder and the day', new RegExp(`^${path.basename(vault)} \\d{4}-\\d\\d-\\d\\d\\.zip$`).test(all.name), all.name);
  check('…and holds every page in its folder', Object.keys(pages).every((id) => names.includes(`${id}.md`)), names.join());
  check('…and every file, used or not', Object.keys(files).filter((f) => f.startsWith('assets/')).every((f) => allFiles[f]?.equals(Buffer.from(files[f]))), names.join());
  check('…but not the trash', !names.some((n) => n.startsWith('.trash')), names.join());
  check('text typed just before is in it', allFiles['DSA/Binary Search.md'].includes('Typed a moment ago'));
  check('the dialog says what is being downloaded', await note() === `Downloading “${all.name}”.`, await note());
  await page.unroute('**/api/page?*');

  const one = await exported('page');
  const oneFiles = await unzip(one.file);
  check('“This page” as .zip holds the page and the files it uses', one.name === 'Binary Search.zip'
    && ['Binary Search.md', 'assets/p.png', 'assets/widget.html'].every((n) => oneFiles[n]) && !oneFiles['assets/unused.pdf'] && !oneFiles['Ideas.md'], `${one.name}: ${Object.keys(oneFiles)}`);
  const text = await exported('text');
  check('“This page” as .md is the file itself', text.name === 'Binary Search.md' && fs.readFileSync(text.file, 'utf8') === t.read('DSA/Binary Search'), text.name);
  const folder = await exported('folder');
  const folderFiles = await unzip(folder.file);
  check('“This folder” holds its pages, those deeper down, and their files', folder.name === 'DSA.zip'
    && ['DSA/Binary Search.md', 'DSA/Trees/AVL.md', 'assets/p.png'].every((n) => folderFiles[n]) && !Object.keys(folderFiles).some((n) => n.includes('Ideas')), `${folder.name}: ${Object.keys(folderFiles)}`);
  await closeDialog();

  // A save that fails: better no export than one that silently lacks the latest text.
  let downloads = 0;
  page.on('download', () => { downloads += 1; });
  await page.route('**/api/page?*', (route) => (route.request().method() === 'PUT' ? route.fulfill({ status: 507, json: { error: 'The disk is full.' } }) : route.continue()));
  await page.mouse.click(1000, 300);
  await page.keyboard.type('Not on the disk');
  await openDialog();
  await press('everything');
  check('changes that cannot be saved stop the export, and the dialog says so', await until(async () => (await note()).includes('could not be saved')) && downloads === 0, await note());
  await page.unroute('**/api/page?*');
  await closeDialog();
  check('…they are saved as soon as that works again', await until(() => t.read('DSA/Binary Search').includes('Not on the disk')));

  // ---------- import: choosing files ----------
  const bundle = file('Course notes.zip', await makeZip({
    'Course/Graphs/BFS.md': '# BFS\n\n![graph](graph.png)\n', 'Course/Graphs/graph.png': PNG, 'Course/Ideas.md': 'ideas from the course', 'Course/Plan.md': 'the plan',
  }));
  const loose = file('Loose note.md', '# Loose\n');
  const broken = file('broken.zip', Buffer.concat([Buffer.from('PK\x03\x04'), crypto.randomBytes(300)]));
  await openDialog();
  await page.setInputFiles('#transfer-files', [bundle, loose]);
  await view('setup');
  check('chosen files are listed, and Import is ready under the Enter key', await page.locator('.transfer-files li').count() === 2
    && await page.evaluate(() => document.activeElement.textContent) === 'Import 2 files');
  await page.setInputFiles('#transfer-files', [broken, file('photo.png', PNG)]);
  check('more can be added; what cannot be imported is refused with a reason', await until(() => page.locator('.transfer-files li').count().then((n) => n === 3))
    && /photo\.png.*Only \.zip, \.md/.test(await note()), await note());
  check('“Keep both” is the choice to start with', await page.isChecked('#transfer input[value="rename"]'));
  check('the folders are there to choose from', await until(async () => (await page.locator('#transfer option').allTextContents()).join() === 'Top level,DSA,DSA / Trees,알고리즘'), (await page.locator('#transfer option').allTextContents()).join());
  await t.shot('setup');
  await page.click('#transfer [data-part="go"]');
  const said = await summary();
  check('the result is in plain words', said === 'Added 4 pages, 1 folder and 1 file. 1 page was renamed because the name was taken: “Ideas” is now “Ideas 2”.', said);
  const failed = await page.textContent('.transfer-failed');
  check('a damaged .zip is named, with what is wrong and what to do', /^broken\.zip .*(zip).*again/i.test(failed), failed);
  check('focus is on the result', await page.evaluate(() => document.activeElement.dataset.part) === 'summary');
  check('the pages are in the notes folder', t.read('Ideas 2') === 'ideas from the course' && t.read('Loose note') === '# Loose\n' && t.read('Graphs/BFS').includes('assets/graph.png') && has('assets/graph.png'), t.read('Graphs/BFS'));
  check('yours is as it was', t.read('Ideas') === pages.Ideas);
  check('the sidebar shows them without a reload', await page.locator('.sidebar a', { hasText: 'Loose note' }).isVisible() && await inList('Graphs/BFS') && await page.evaluate(() => window.sameWindow));
  await t.shot('result');
  await page.click('.transfer-pages a:has-text("Loose note")');
  check('a link in the result opens the new page and closes the dialog', await until(() => page.evaluate(() => document.title.startsWith('Loose note'))) && await page.isHidden('#transfer'));

  // ---------- import: names that are taken ----------
  const mine = file('Ideas.md', 'other ideas');
  const skipped = await importFiles([mine], { conflict: 'skip' });
  check('“Skip it” leaves yours and says so', t.read('Ideas') === pages.Ideas && skipped === 'Nothing was added. 1 page was skipped because the name was taken: “Ideas”.', skipped);
  await closeDialog();
  const inFolder = await importFiles([mine], { folder: 'DSA / Trees' });
  check('pages go into the folder that was chosen', t.read('DSA/Trees/Ideas') === 'other ideas' && inFolder === 'Added the page “DSA / Trees / Ideas”.', inFolder);
  await closeDialog();
  await open('Ideas');
  const replaced = await importFiles([mine], { conflict: 'replace' });
  check('“Replace mine” replaces it and says so', t.read('Ideas') === 'other ideas' && replaced === 'Replaced 1 page: “Ideas”. The old one is in the trash.', replaced);
  const trash = path.join(vault, '.trash');
  check('…with the old one in the trash, as it says', fs.readdirSync(trash).some((name) => fs.readFileSync(path.join(trash, name), 'utf8') === pages.Ideas), fs.readdirSync(trash).join());
  check('…and the open page shows the new text', await until(async () => (await page.textContent('#surface')).includes('other ideas')), await page.textContent('#surface'));
  await closeDialog();
  const same = await importFiles([mine]);
  check('a page that is already there, word for word, is not doubled', !has('Ideas 3.md') && same === 'Nothing was added. 1 page was already here, exactly the same: “Ideas”.', same);
  await closeDialog();
  const nothing = await importFiles([file('binary.md', Buffer.from([0, 1, 2, 0])), file('pictures.zip', await makeZip({ 'a.png': PNG }))]);
  check('when nothing worked the title says so', nothing === 'Nothing was added.' && await page.textContent('#transfer-title') === 'Nothing was imported', nothing);
  const reasons = await page.locator('.transfer-failed li').allTextContents();
  check('…and each file has its own reason', reasons.length === 2 && /^binary\.md .*not hold text\.$/.test(reasons[0]) && /^pictures\.zip There are no notes in this zip.* files\.$/.test(reasons[1]), reasons.join(' | '));
  await closeDialog();
  const advice = await page.evaluate(async () => {
    const { advice } = await import('/js/import.js');
    return [
      advice(400, 'This zip file is cut short or damaged.'),
      advice(413, 'This zip holds 90,000 files; the most Canvas Notes takes at once is 50,000.'),
      advice(413, '“film.mp4” in this zip is 900 MB unzipped; the most one file can be is 500 MB.'),
      advice(401, 'Please sign in.'),
      advice(400, 'This zip is protected with a password. Unzip it first, then zip the folder again without a password.'),
    ].map((text) => text.trim().split(' ').slice(0, 3).join(' '));
  });
  check('what to do is added where the server does not say it', advice.join() === 'Make or download,Split it into,Leave that file,Reload the page,', advice.join());
  const long = await page.evaluate(async () => {
    const { describe } = await import('/js/import.js');
    const pages = Array.from({ length: 1200 }, (_, i) => `Old/Page ${i}`);
    return describe({ pages, folders: ['Old'], assets: 0, renamed: [], replaced: pages.slice(0, 9), skipped: [], unchanged: [], warnings: ['A warning.'], unsent: [], stopped: false });
  });
  check('long lists are cut short', long === 'Added 1,191 pages and 1 folder. Replaced 9 pages: “Old / Page 0”, “Old / Page 1”, “Old / Page 2”, “Old / Page 3”, “Old / Page 4” and 4 more. The old ones are in the trash. A warning.', long);
  const why = await page.evaluate(async () => {
    const { describe } = await import('/js/import.js');
    const renamed = [{ from: 'Ideas', to: 'Ideas 2', reason: 'taken' }, { from: 'What?', to: 'What', reason: 'not allowed' }];
    return describe({ pages: ['Ideas 2', 'What'], folders: [], assets: 0, renamed, replaced: [], skipped: [], unchanged: [], warnings: [], unsent: [], stopped: false });
  });
  check('each new name comes with its own reason', why === 'Added 2 pages. 1 page was renamed because the name was taken: “Ideas” is now “Ideas 2”. 1 page was renamed because its name held something a page name cannot have: “What?” is now “What”.', why);

  // ---------- files dropped on the app ----------
  const aZip = { name: 'dropped.zip', type: 'application/zip', data: await makeZip({ 'Dropped/From a zip.md': 'zipped' }) };
  const boxes = () => page.locator('.box').count();
  const before = await boxes();
  await drop('#surface', [aZip], { release: false, at: { x: 900, y: 500 } });
  check('dragging a .zip over the page says it will be imported', await page.textContent('#drop-hint') === 'Drop to import the .zip' && await page.isVisible('#drop-hint'));
  await drop('#surface', [aZip, { name: 'dot.png', type: 'image/png', data: PNG }], { at: { x: 900, y: 500 } });
  check('a .zip dropped on the page is offered for import', await view('setup') && (await page.textContent('.transfer-files')).includes('dropped.zip') && !has('assets/dropped.zip'));
  check('…while a picture dropped with it goes on the page', await until(async () => await boxes() === before + 1) && has('assets/dot.png'));
  await t.shot('dropped-zip');
  await page.keyboard.press('Enter');
  check('…and Enter imports it', await summary() === 'Added the page “From a zip”.' && t.read('From a zip') === 'zipped', await summary());
  await closeDialog();
  await drop('#surface', [aZip], { at: { x: 900, y: 600 } });
  await view('setup');
  await press('attach');
  check('it can be attached to the page after all', await until(() => has('assets/dropped.zip')) && await until(async () => await boxes() === before + 2) && await page.isHidden('#transfer'));

  await drop('#surface', [{ name: 'Canvas note.md', type: 'text/markdown', data: 'stays a text box' }], { at: { x: 700, y: 400 } });
  check('a .md dropped on the page stays a text box', await until(async () => (await page.textContent('#surface')).includes('stays a text box')) && !has('Canvas note.md') && await page.isHidden('#transfer'));

  await drop('.sidebar nav', [{ name: 'Side note.md', data: 'from the side' }], { release: false });
  check('dragging over the sidebar marks it, and not the page', await page.locator('.sidebar.import-here').count() === 1 && await page.isHidden('#drop-hint'));
  await drop('.sidebar nav', [{ name: 'Side note.md', data: 'from the side' }]);
  check('a .md dropped on the sidebar becomes a page', await until(() => has('Side note.md')) && await until(async () => await toast() === 'Added the page “Side note”.Open'), await toast());
  check('…and the mark is gone', await page.locator('.import-here').count() === 0);
  await page.click('#toast button');
  check('…which the message opens', await until(() => page.evaluate(() => document.title.startsWith('Side note'))));
  /** The folder in the sidebar. Until the sidebar has folders of its own, the test adds one. */
  const dsaFolder = () => page.evaluate(() => {
    const selector = '.sidebar .folder-item[data-folder="DSA"]';
    if (document.querySelector(selector)) return selector;
    const item = Object.assign(document.createElement('li'), { className: 'folder-item', textContent: 'DSA' });
    item.dataset.folder = 'DSA';
    document.getElementById('page-list').append(item);
    return selector;
  });
  await drop(await dsaFolder(), [{ name: 'One.md', data: '1' }, { name: 'Two.txt', data: '2' }]);
  check('dropped on a folder they go into it', await until(() => has('DSA/One.md') && has('DSA/Two.md')) && await until(async () => (await toast()).startsWith('Added 2 pages.')), await toast());
  await tidyToast();
  await drop('.sidebar nav', [{ name: 'photo.png', type: 'image/png', data: PNG }]);
  check('a picture dropped on the sidebar is refused with a reason', await until(async () => /photo\.png.*Only \.zip/.test(await toast())), await toast());
  await drop(await dsaFolder(), [aZip]);
  await view('setup');
  check('a .zip dropped on a folder is offered for that folder', await until(async () => await page.inputValue('#transfer select') === 'DSA'));
  await drop('#transfer', [{ name: 'Another.md', data: 'another' }]);
  check('files dropped on the dialog join the list', await until(async () => await page.locator('.transfer-files li').count() === 2));
  await page.click('.transfer-files li:first-child button');
  check('one can be left out again, and focus stays in the list', await page.locator('.transfer-files li').count() === 1 && await page.evaluate(() => Boolean(document.activeElement.closest('.transfer-files'))));
  await closeDialog();
  await page.click('#open-settings');
  await drop('#settings', [aZip]);
  check('with another dialog in front a dropped file does nothing', await page.isHidden('#transfer'));
  await page.keyboard.press('Escape');

  // ---------- a large file: progress, stopping, going on in the background ----------
  const big = file('big.zip', await makeZip({ 'Big page.md': 'big', 'assets/noise.bin': crypto.randomBytes(3e6) }));
  const cdp = await page.context().newCDPSession(page);
  const uploadSpeed = (bytes) => cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: bytes });
  await page.evaluate(() => {
    window.said = [];
    const status = document.querySelector('#transfer [role="status"]');
    new MutationObserver(() => { if (status.textContent) window.said.push(status.textContent); }).observe(status, { childList: true });
  });
  await uploadSpeed(1.5e6);
  await openDialog();
  await page.setInputFiles('#transfer-files', [big]);
  await page.click('#transfer [data-part="go"]');
  const percent = async () => parseInt(await page.textContent('#transfer [data-part="percent"]'), 10) || 0;
  check('a large file shows how far it is', await until(async () => await percent() > 10 && await page.locator('#transfer progress').evaluate((el) => el.value > 0.1 && el.value < 1)), String(await percent()));
  await t.shot('progress');
  check('…and focus is on Hide: Enter pressed twice stops nothing', await page.evaluate(() => document.activeElement.textContent) === 'Hide');
  await press('stop');
  const stopped = await summary();
  check('Stop leaves nothing behind', stopped === 'Stopped. Nothing was added. 1 file was left out: “big.zip”.' && !has('Big page.md') && !has('assets/noise.bin'), stopped);
  await press('more');
  await uploadSpeed(3e6);
  await page.setInputFiles('#transfer-files', [big]);
  await page.click('#transfer [data-part="go"]');
  await view('progress');
  await page.evaluate(() => { window.said = []; });
  await closeDialog();
  check('closing the dialog does not stop an import', await until(() => has('Big page.md')) && await until(async () => (await toast()).startsWith('Added the page “Big page” and 1 file.')), await toast());
  const stages = await page.evaluate(() => window.said);
  check('each stage is announced once', stages.filter((s) => s === 'Adding the pages of “big.zip”…').length === 1 && stages.length <= 2, stages.join(' | '));
  await page.click('#toast button');
  check('“Details” shows the result, with the focus on it', (await summary()).startsWith('Added the page “Big page”') && await page.evaluate(() => document.activeElement.dataset.part) === 'summary');
  await uploadSpeed(-1);
  await closeDialog();

  // ---------- on a phone, with a share sheet ----------
  const phone = await t.newPage({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  await phone.addInitScript(() => {
    window.shared = [];
    navigator.canShare = ({ files }) => files.every((f) => f.type === 'application/zip');
    navigator.share = async ({ files }) => {
      window.shared.push(files[0]);
      if (window.shared.length === 1) throw new DOMException('too late', 'NotAllowedError');
    };
  });
  await open('DSA/Binary Search', phone);
  // The list of pages is a drawer here. Until that has its button, the test pulls it out.
  if (await phone.locator('.drawer-toggle').count()) await phone.click('.drawer-toggle');
  else await phone.evaluate(() => document.querySelector('.app').classList.add('drawer-open'));
  await until(() => phone.isVisible('#open-transfer'));
  await openDialog(phone);
  const fits = await phone.evaluate(() => {
    const dialog = document.getElementById('transfer');
    const r = dialog.getBoundingClientRect();
    const buttons = [...dialog.querySelectorAll('button')].filter((b) => b.offsetWidth);
    return {
      inside: r.left >= 0 && r.right <= 360 && dialog.scrollWidth <= dialog.clientWidth && document.documentElement.scrollWidth <= 360,
      small: buttons.filter((b) => b.offsetHeight < 44 || b.offsetWidth < 44).map((b) => b.textContent.trim() || b.ariaLabel),
    };
  });
  check('on a 360 px phone the dialog fits', fits.inside, JSON.stringify(fits));
  check('…and its buttons are large enough to tap', !fits.small.length, fits.small.join());
  if (process.env.SHOTS) await phone.screenshot({ path: path.join(process.env.SHOTS, 'transfer-phone.png') });
  await press('share', phone);
  check('when the .zip took too long for the share sheet, one more press is asked for', await until(async () => /Press Share once more/.test(await phone.textContent('#transfer [role="status"]'))));
  await press('share', phone);
  await until(() => phone.evaluate(() => window.shared.length === 2));
  const shared = await phone.evaluate(async () => {
    const [first, second] = window.shared;
    const reader = new FileReader();
    await new Promise((done) => { reader.onload = done; reader.readAsDataURL(second); });
    return { name: second.name, same: first === second, b64: reader.result.split(',')[1] };
  });
  const sharedFiles = await unzip(Buffer.from(shared.b64, 'base64'));
  check('Share hands over the .zip with everything', shared.same && shared.name.endsWith('.zip') && Boolean(sharedFiles['Ideas.md'] && sharedFiles['DSA/Trees/AVL.md']), shared.name);
  await phone.close();

  // ---------- the menus of pages and folders ----------
  const other = await t.newPage();
  await other.route('**/js/sidebar.js', async (route) => {
    // The sidebar's own lists if it has them, or stand-ins.
    const response = await route.fetch();
    const body = await response.text();
    await route.fulfill({ response, body: /pageMenuParts/.test(body) ? body : `${body}\nexport const pageMenuParts = [];\nexport const folderMenuParts = [];\n` });
  });
  await open('Ideas', other);
  const items = await until(() => other.evaluate(async () => {
    const { pageMenuParts, folderMenuParts } = await import('/js/sidebar.js');
    const flat = (parts, id) => parts.flatMap((part) => part(id));
    window.pick = (parts, id, label) => flat(parts, id).find((item) => item.label === label).action();
    window.lists = { page: pageMenuParts, folder: folderMenuParts };
    const labels = { page: flat(pageMenuParts, 'DSA/Trees/AVL').map((i) => i.label), folder: flat(folderMenuParts, 'DSA').map((i) => i.label) };
    return labels.page.includes('Export…') && labels.folder.includes('Export as .zip') && labels;
  }));
  check('the menus of pages and folders have an entry for exporting', items, JSON.stringify(items));
  await other.evaluate(() => window.pick(window.lists.page, 'DSA/Trees/AVL', 'Export…'));
  check('…for a page it opens the dialog for that page', await until(() => other.isVisible('#transfer')) && await other.textContent('[data-part="page-name"]') === 'AVL');
  const [avl] = await Promise.all([other.waitForEvent('download'), press('text', other)]);
  check('…whichever page is open', avl.suggestedFilename() === 'AVL.md');
  await other.evaluate(() => { window.print = () => { window.printed = document.querySelector('#surface h1').textContent; }; });
  await press('print', other);
  check('…and it can be printed, which opens it first', await until(() => other.evaluate(() => window.printed === 'AVL')));
  const [dsa] = await Promise.all([other.waitForEvent('download'), other.evaluate(() => window.pick(window.lists.folder, 'DSA', 'Export as .zip'))]);
  check('…for a folder it downloads the .zip', dsa.suggestedFilename() === 'DSA.zip');
  await other.close();

  // ---------- printing ----------
  const wide = Array.from({ length: 6 }, (_, i) => `<!-- box id=w${i} x=${100 + i * 500} y=100 w=420${i ? '' : ' color=red'} -->\n# Column ${i}\n\ntext\n`).join('\n');
  const tall = Array.from({ length: 12 }, (_, i) => `<!-- box id=h${i} x=100 y=${100 + i * 420} w=420 h=260 type=html -->\n![[assets/widget.html]]\n`).join('\n');
  t.write('Wide', wide);
  t.write('Tall', tall);
  const print = async (id) => {
    await open(id);
    const pdf = (await page.pdf({ preferCSSPageSize: true, printBackground: true })).toString('latin1');
    const [, w, h] = /\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)/.exec(pdf);
    return { sheets: pdf.match(/\/Type\s*\/Page\b/g).length, across: Number(w) > Number(h) };
  };
  const printedWide = await print('Wide');
  check('a page wider than the paper prints on one sheet, on its side', printedWide.sheets === 1 && printedWide.across, JSON.stringify(printedWide));
  const printedTall = await print('Tall');
  check('a tall page runs over several upright sheets', printedTall.sheets >= 4 && !printedTall.across, JSON.stringify(printedTall));
  await page.emulateMedia({ media: 'print' });
  /** The room on an upright sheet, in canvas units, by the page rule that was set. */
  const sheetRoom = () => page.evaluate(() => {
    window.dispatchEvent(new Event('beforeprint'));
    const rule = [...document.querySelectorAll('head style')].map((s) => s.textContent).find((s) => s.startsWith('@page'));
    const zoom = Number(document.getElementById('surface').style.getPropertyValue('--print-zoom'));
    return Math.floor(((/letter/.test(rule) ? 279.4 : 297) - 20) * 96 / 25.4) / zoom;
  });
  const cut = await page.evaluate((height) => [...document.querySelectorAll('.box')].filter((el) => {
    const [y, h] = ['y', 'h'].map((name) => parseFloat(el.style.getPropertyValue(`--print-${name}`)));
    return Math.floor(y / height) !== Math.floor((y + h - 1) / height);
  }).length, await sheetRoom());
  check('no box is cut where one sheet ends and the next begins', cut === 0, `${cut} cut`);
  // Whatever state the canvas is in, and whatever other parts of the app draw on it.
  const seen = await page.evaluate(() => {
    const surface = document.getElementById('surface');
    const box = surface.querySelector('.box');
    for (const el of [surface, box]) el.append(Object.assign(document.createElement('div'), { className: 'a-mark', textContent: 'mark' }));
    box.classList.add('touch-active', 'selected');
    surface.style.scale = '0.5'; // how the canvas is zoomed in Safari
    const shows = (el) => el.checkVisibility();
    const answer = {
      extra: ['.sidebar', '.topbar', '.box-bar', '.box-resize', '.a-mark'].filter((s) => [...document.querySelectorAll(s)].some(shows)),
      box: shows(box), content: shows(box.querySelector('iframe')), scale: getComputedStyle(surface).scale, line: getComputedStyle(box).outlineStyle,
    };
    document.querySelectorAll('.a-mark').forEach((el) => el.remove());
    box.classList.remove('touch-active', 'selected');
    surface.style.scale = '';
    return answer;
  });
  check('only the boxes are on paper, without handles or marks', JSON.stringify(seen) === JSON.stringify({ extra: [], box: true, content: true, scale: 'none', line: 'none' }), JSON.stringify(seen));
  /** Where everything goes on paper, worked out with the canvas at some zoom. */
  const layout = (zoom) => page.evaluate(async (zoom) => {
    (await import('/js/zoom.js')).setCanvasZoom(zoom);
    window.dispatchEvent(new Event('beforeprint'));
    return [...document.querySelectorAll('.surface, .box')].map((el) => ['zoom', 'x', 'y', 'h'].map((name) => el.style.getPropertyValue(`--print-${name}`)).join(' ')).join(' | ');
  }, zoom);
  await open('Wide');
  const layouts = [await layout(0.4), await layout(3), await layout(1)];
  check('the zoom of the canvas makes no difference on paper', new Set(layouts).size === 1 && layouts[0].length > 60, layouts.join('\n'));
  const lines = await page.evaluate(() => {
    const box = document.querySelector('.box[data-edge]');
    box.querySelector('.md').focus();
    const style = getComputedStyle(box, '::before');
    return ['Top', 'Right', 'Bottom', 'Left'].map((side) => style[`border${side}Width`]);
  });
  check('an edge is whole on paper, also around the box one is in', new Set(lines).size === 1 && parseFloat(lines[0]) > 0, lines.join(' '));
  if (await page.evaluate(async () => Boolean((await import('/js/boxes.js')).kinds.group))) {
    t.write('Grouped', ['<!-- box id=g x=100 y=1300 w=1000 h=600 type=group title="Sorting" -->',
      '<!-- box id=above x=100 y=100 w=420 h=300 type=html -->\n![[assets/widget.html]]',
      '<!-- box id=first x=140 y=1360 w=420 h=400 type=html group=g -->\n![[assets/widget.html]]', ''].join('\n'));
    await open('Grouped');
    const sheet = await sheetRoom();
    const [group, first] = await page.evaluate(() => ['g', 'first'].map((id) => parseFloat(document.querySelector(`.box[data-id="${id}"]`).style.getPropertyValue('--print-y'))));
    check('a group’s title goes to the next sheet with its first box', Math.abs(group - sheet - 1) < 0.01 && Math.abs(first - group - 60) < 0.01, `${group} ${first} ${sheet}`);
    check('…and is on paper, without its buttons', await page.evaluate(() => {
      const bar = document.querySelector('.box[data-id="g"] .group-bar');
      return [...bar.children].filter((el) => el.checkVisibility()).map((el) => el.textContent).join() === 'Sorting';
    }));
  }
  await page.emulateMedia({ media: null });
  await open('Tall');
  await page.evaluate(() => { window.print = () => { window.printed = document.title; }; });
  await openDialog();
  await press('print');
  check('“Print or save as PDF” closes the dialog and prints', await until(() => page.evaluate(() => window.printed?.startsWith('Tall'))) && await page.isHidden('#transfer'));

  // ---------- the server is gone ----------
  await openDialog();
  await t.stopServer();
  await press('everything');
  check('an export without a server says what is wrong', await until(async () => (await note()).startsWith('Cannot reach Canvas Notes')), await note());
  await page.setInputFiles('#transfer-files', [loose, mine]);
  await page.click('#transfer [data-part="go"]');
  const offline = await summary();
  check('…and so does an import, which then leaves the other files out', /connection to Canvas Notes broke off/.test(await page.textContent('.transfer-failed')) && offline === 'Nothing was added. 1 file was left out: “Ideas.md”.', offline);
  await closeDialog();

  // ---------- everything, out of one notes folder and into another ----------
  await t.startServer();
  await page.reload();
  await page.waitForFunction(() => document.title !== 'Canvas Notes');
  await openDialog();
  const last = file('Everything.zip', fs.readFileSync((await exported('everything')).file));
  /** Every note and file: path -> contents. The app's own folders are left out. */
  const contents = (dir, rel = '') => Object.fromEntries(fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).filter((d) => !d.name.startsWith('.')).sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((d) => (d.isDirectory() ? Object.entries(contents(dir, path.join(rel, d.name))) : [[path.join(rel, d.name), fs.readFileSync(path.join(dir, rel, d.name), 'base64')]])));
  const here = contents(vault);
  await t.stopServer();
  for (const name of fs.readdirSync(vault)) fs.rmSync(path.join(vault, name), { recursive: true });
  await t.startServer(); // a new notes folder starts with a welcome page
  for (const name of ['Welcome.md', 'assets/welcome-demo.html']) fs.rmSync(path.join(vault, name));
  await page.goto('about:blank');
  await page.goto(t.url);
  check('the second notes folder is empty', await until(() => page.isVisible('#empty')) && Object.keys(contents(vault)).length === 0, Object.keys(contents(vault)).join());
  await drop('#empty', [{ name: 'Everything.zip', data: fs.readFileSync(last) }]);
  check('a .zip can be dropped there as well', await view('setup') && (await page.textContent('.transfer-files')).includes('Everything.zip'));
  await page.click('#transfer [data-part="go"]');
  const back = await summary();
  const there = contents(vault);
  check('everything exported and imported into an empty notes folder is the same', Object.keys(here).length > 10 && JSON.stringify(there) === JSON.stringify(here),
    `${back} missing: ${Object.keys(here).filter((k) => here[k] !== there[k])}; extra: ${Object.keys(there).filter((k) => !(k in here))}`);
  check('…and one of its pages is opened', await until(() => page.evaluate(() => document.title !== 'Canvas Notes')));
  await t.shot('second-folder');
  fs.rmSync(tmp, { recursive: true });
});

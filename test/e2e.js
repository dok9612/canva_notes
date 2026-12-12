// End-to-end check of Canvas Notes in a real browser.
// Needs Playwright (not required to use the app):  node test/e2e.js
'use strict';
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ownKeys, patient, free } = require('./harness');

const PORT = Number(process.env.TEST_PORT) || 4790;
const URL = `http://127.0.0.1:${PORT}/`;
const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-notes-test-'));
const shots = process.env.SHOTS || '';
const results = [];
let failed = 0;

function check(name, ok, detail = '') {
  results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `  -> ${detail}`}`);
  if (!ok) failed += 1;
}
const read = (name) => fs.readFileSync(path.join(vault, `${name}.md`), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 4000) {
  const end = Date.now() + ms;
  for (;;) {
    try { const v = await fn(); if (v) return v; } catch { /* retry */ }
    if (Date.now() > end) return false;
    await sleep(60);
  }
}

// 1x1 red PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
const HTML_FILE = `<!doctype html><title>t</title><body style="margin:0"><button id="b">hits: 0</button>
<p id="probe"></p><script>let n=0;b.onclick=()=>{b.textContent='hits: '+(++n)};
let out=[];try{parent.document.title;out.push('parent-readable')}catch(e){out.push('parent-blocked')}
fetch('/api/pages').then(r=>r.ok?'api-readable':'api-blocked',()=> 'api-blocked').then(v=>{out.push(v);
return fetch('/api/page?name=Welcome',{method:'PUT',headers:{'Content-Type':'application/json'},body:'{"content":"pwned"}'}).then(r=>r.ok?'write-ok':'write-blocked',()=> 'write-blocked')})
.then(v=>{out.push(v);probe.textContent=out.join(' ')});</script>`;

async function dropFiles(page, files, x, y, selector = '#surface') {
  await page.evaluate(({ files, x, y, selector }) => {
    const dt = new DataTransfer();
    for (const f of files) {
      const bytes = Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0));
      dt.items.add(new File([bytes], f.name, { type: f.type }));
    }
    const target = document.elementFromPoint(x, y) || document.querySelector(selector);
    for (const type of ['dragenter', 'dragover', 'drop']) {
      target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
    }
  }, { files: files.map((f) => ({ ...f, b64: Buffer.from(f.data).toString('base64') })), x, y, selector });
}

// A paste or drop as the browser delivers it: a DataTransfer with text and/or files.
async function sendData(page, kind, data, { selector = null, x = 0, y = 0 } = {}) {
  await page.evaluate(({ kind, data, selector, x, y }) => {
    const dt = new DataTransfer();
    for (const [type, value] of Object.entries(data)) if (type !== 'files') dt.setData(type, value);
    for (const f of data.files || []) dt.items.add(new File([f.data], f.name, { type: f.type }));
    if (kind === 'paste') {
      const target = selector ? document.querySelector(selector) : document.activeElement || document.body;
      target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      return;
    }
    const target = document.elementFromPoint(x, y);
    for (const type of ['dragenter', 'dragover', 'drop']) {
      target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
    }
  }, { kind, data, selector, x, y });
}

// What Chrome hands a page when rich text is copied from a native Mac app such as
// Claude Duet: the app's RTF, turned into HTML by "Cocoa HTML Writer".
const COCOA_HTML = `<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01//EN" "http://www.w3.org/TR/html4/strict.dtd">
<html><head><meta http-equiv="Content-Type" content="text/html; charset=UTF-8"><title></title><meta name="Generator" content="Cocoa HTML Writer">
<style type="text/css">
p.p1 {margin: 0.0px 0.0px 14.9px 0.0px; font: 18.0px Times}
p.p2 {margin: 0.0px 0.0px 12.0px 0.0px; font: 12.0px Times}
p.p3 {margin: 0.0px 0.0px 0.0px 0.0px; font: 12.0px Times}
p.p4 {margin: 0.0px 0.0px 0.0px 0.0px; font: 13.0px Courier}
p.p5 {margin: 0.0px 0.0px 0.0px 0.0px; text-align: center; font: 12.0px Times}
li.li3 {margin: 0.0px 0.0px 0.0px 0.0px; font: 12.0px Times}
span.s1 {font-kerning: none}
span.s2 {font: 13.0px Courier; font-kerning: none}
ol.ol1 {list-style-type: decimal}
ul.ul1 {list-style-type: disc}
ul.ul2 {list-style-type: circle}
</style></head><body>
<p class="p1"><span class="s1"><b>Binary search</b></span></p>
<p class="p2"><span class="s1">Use <b>lo</b> and <i>hi</i> with </span><span class="s2">mid = (lo + hi) // 2</span><span class="s1">.</span></p>
<ul class="ul1">
<li class="li3"><span class="s1">First item</span></li>
<li class="li3"><span class="s1">Second <b>bold</b></span></li>
<ul class="ul2"><li class="li3"><span class="s1">Nested</span></li></ul>
</ul>
<ol class="ol1"><li class="li3"><span class="s1">one</span></li><li class="li3"><span class="s1">two</span></li></ol>
<p class="p4"><span class="s1">def f(x):</span></p>
<p class="p4"><span class="s1"><span class="Apple-converted-space">\u00a0\u00a0\u00a0 </span>return x * 2</span></p>
<table cellspacing="0" cellpadding="0"><tbody>
<tr><td><p class="p5"><span class="s1"><b>n</b></span></p></td><td><p class="p5"><span class="s1"><b>steps</b></span></p></td></tr>
<tr><td><p class="p3"><span class="s1">8</span></p></td><td><p class="p3"><span class="s1">3</span></p></td></tr>
</tbody></table>
</body></html>`;
const COCOA_TEXT = 'Binary search\nUse lo and hi with mid = (lo + hi) // 2.\n\t•\tFirst item\n\t•\tSecond bold\n\t◦\tNested\n\t1\tone\n\t2\ttwo\ndef f(x):\n    return x * 2\nn\nsteps\n8\n3\n';
const COCOA_MD = [
  '## Binary search', '', 'Use **lo** and *hi* with `mid = (lo + hi) // 2`.', '',
  '- First item', '- Second **bold**', '  - Nested', '', '1. one', '2. two', '',
  '```', 'def f(x):', '    return x * 2', '```', '', '| n | steps |', '| --- | --- |', '| 8 | 3 |',
].join('\n');
// A visualization like the ones Claude makes: its own light and dark styles.
const SCHEMED_HTML = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>bs_guess_50_too_low</title>
<style>:root{color-scheme:light dark}body{margin:0;background:#ffffff}@media (prefers-color-scheme:dark){body{background:#123456}}</style>
</head><body><p id="w">wide</p></body></html>`;

const ZOOM_LEVELS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];
const boxInfo = (page, id) => page.evaluate((id) => {
  const el = document.querySelector(`.box[data-id="${id}"]`);
  if (!el) return null;
  return { x: parseFloat(el.style.left), y: parseFloat(el.style.top), w: el.offsetWidth, h: el.offsetHeight };
}, id);
// The open editor's text. Whatever it is built from, its element has class "editor" and a `value`.
const edValue = (page) => page.locator('.editor').evaluate((el) => el.value);
const lastBoxId = (page) => page.evaluate(() => [...document.querySelectorAll('.box')].pop()?.dataset.id);

let server = null;
async function main() {
  // No snapping here: these checks want a drag to move a box by exactly the distance dragged.
  fs.mkdirSync(path.join(vault, '.canvas-notes'));
  fs.writeFileSync(path.join(vault, '.canvas-notes', 'settings.json'), '{"snap":false}');
  await free(PORT);
  server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), '--vault', vault, '--port', String(PORT)], { stdio: 'pipe' });
  await until(() => fetch(URL, { signal: AbortSignal.timeout(1000) }).then((r) => r.ok), 20000);

  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: shots ? 2 : 1 });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const page = ownKeys(patient(await context.newPage()));
  // Expected noise from this test's own attacks: the hostile note (blocked handler,
  // missing image "x") and the embedded file probing the notes API (blocked).
  const expected = (m) => /inline event handler|origin 'null'|ERR_FAILED/.test(m.text()) || m.location().url.endsWith('/files/x');
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error' && !expected(m)) errors.push(`${m.text()} [${m.location().url}]`); });
  page.on('pageerror', (e) => errors.push(String(e)));

  // ---- first run ----
  await page.goto(URL);
  await page.waitForSelector('.box');
  check('first run creates a Welcome page file', fs.existsSync(path.join(vault, 'Welcome.md')));
  check('sidebar lists the page and marks it current', await page.locator('.page-link[aria-current="page"]').innerText() === 'Welcome');
  check('title shows the page name', await page.inputValue('#page-title') === 'Welcome');

  // ---- markdown quality ----
  check('markdown: heading', await page.locator('.md h1').first().innerText() === 'Welcome to Canvas Notes');
  check('markdown: table', await page.locator('.md table tbody tr').count() === 3);
  check('markdown: inline + block math rendered by KaTeX', await page.locator('.md .katex').count() >= 2 && await page.locator('.md .math-block .katex-display').count() === 1);
  check('markdown: code block highlighted with language label', await page.locator('.md .codeblock .hljs-keyword').count() > 0 && await page.locator('.codeblock-head span').first().innerText() === 'js');
  check('markdown: task list checkboxes', await page.locator('.md li.task-item input[type=checkbox]').count() === 2);
  check('markdown: blockquote + inline code', await page.locator('.md blockquote code').count() === 1);
  const demoBg = () => page.frameLocator('.box-html iframe[src*="welcome-demo"]').locator('body').evaluate((b) => getComputedStyle(b).backgroundColor).catch(() => '');
  check('the bundled demo embed is dark too', await until(async () => (await demoBg()) === 'rgb(38, 38, 36)'), await demoBg());
  if (shots) await page.screenshot({ path: path.join(shots, '1-welcome.png') });

  await page.locator('.copy-btn').first().click();
  check('code copy button copies the code', (await page.evaluate(() => navigator.clipboard.readText())).startsWith('function greet(name)'));
  check('clicking copy does not open the editor', await page.locator('.editor').count() === 0);

  // ---- task checkbox edits the file without opening the editor ----
  await page.locator('.md li.task-item input').nth(1).check();
  await until(() => /- \[x\] Without opening/.test(read('Welcome')));
  check('ticking a task updates the Markdown file', /- \[x\] Without opening/.test(read('Welcome')));

  // ---- click anywhere to create a text box (on an empty stretch of the page) ----
  await page.evaluate(() => scroller.scrollTo(0, 1000));
  await page.mouse.click(1000, 700);
  await page.waitForSelector('.editor');
  const created = await lastBoxId(page);
  const area = await page.locator('.editor').boundingBox();
  check('click on empty canvas opens an editor at that spot', Math.abs(area.x - 1000) < 30 && Math.abs(area.y - 700) < 30, JSON.stringify(area));
  check('editor is focused', await page.evaluate(() => document.activeElement?.classList.contains('editor')));
  await page.keyboard.type('# Typed here\nSome **bold** and $x^2$ math\n- one');
  await page.keyboard.press('Enter');
  await page.keyboard.type('two');
  const h1 = await page.locator('.editor').evaluate((t) => t.offsetHeight);
  check('editor grows with its content', h1 > 80, String(h1));
  check('Enter continues a list', (await edValue(page)).endsWith('- one\n- two'));

  // click elsewhere: first box renders, a new empty one opens there
  await page.mouse.click(500, 300);
  await until(() => page.locator(`.box[data-id="${created}"] .md h1`).count());
  check('clicking away renders the box as Markdown', await page.locator(`.box[data-id="${created}"] .md h1`).innerText() === 'Typed here'
    && await page.locator(`.box[data-id="${created}"] .md strong`).count() === 1
    && await page.locator(`.box[data-id="${created}"] .md .katex`).count() === 1
    && await page.locator(`.box[data-id="${created}"] .md li`).count() === 2);
  const countBefore = await page.locator('.box').count();
  await page.keyboard.press('Escape');
  await until(async () => (await page.locator('.box').count()) === countBefore - 1);
  check('an empty box disappears when you leave it', await page.locator('.box').count() === countBefore - 1);
  await until(() => read('Welcome').includes('# Typed here'));
  check('new box is saved into the page file with its position', new RegExp(`<!-- box id=${created} x=\\d+ y=\\d+ w=\\d+ -->\\n# Typed here`).test(read('Welcome')));

  // ---- click a rendered box to edit its source ----
  await page.locator(`.box[data-id="${created}"] .md p`).first().click();
  await page.waitForSelector('.editor');
  check('clicking a rendered box shows its Markdown source', (await edValue(page)).startsWith('# Typed here\nSome **bold**'));
  await page.keyboard.press('Escape');
  check('Escape returns to the rendered view', await page.locator('.editor').count() === 0);

  // ---- XSS: raw HTML in a note must not run ----
  await page.mouse.click(500, 500);
  await page.waitForSelector('.editor');
  await page.locator('.editor').fill('<img src=x onerror="window.__xss=1"><script>window.__xss=2</script>\n<b>kept</b> <kbd>K</kbd> List<T> stays\n\n[bad](javascript:window.__xss=3)\n\n| what | how many |\n| --- | ---: |\n| pears | 12 |');
  await page.keyboard.press('Escape');
  const xssBox = await lastBoxId(page);
  await sleep(300);
  check('raw HTML is sanitized (no script ran, safe tags kept)', await page.evaluate(() => window.__xss === undefined)
    && await page.locator(`.box[data-id="${xssBox}"] .md b`).count() === 1
    && await page.locator(`.box[data-id="${xssBox}"] .md kbd`).count() === 1
    && await page.locator(`.box[data-id="${xssBox}"] .md script`).count() === 0
    && await page.locator(`.box[data-id="${xssBox}"] .md [onerror]`).count() === 0
    && await page.locator(`.box[data-id="${xssBox}"] .md a[href^="javascript"]`).count() === 0);
  check('unknown tags in prose stay visible as text', (await page.locator(`.box[data-id="${xssBox}"] .md`).innerText()).includes('List<T> stays'));
  const columns = (p) => p.locator(`.box[data-id="${xssBox}"] .md :is(th, td)`).evaluateAll((cells) => cells.map((cell) => getComputedStyle(cell).textAlign.replace('-webkit-', '')).join(' '));
  check('a column of a table is aligned as its "---:" says', await columns(page) === 'start right start right', await columns(page));

  // ---- move with the drag handle ----
  let before = await boxInfo(page, created);
  await page.locator(`.box[data-id="${created}"]`).hover();
  const handle = page.locator(`.box[data-id="${created}"] .box-handle`);
  let hb = await handle.boundingBox();
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.mouse.move(hb.x + hb.width / 2 - 100, hb.y + hb.height / 2 - 60, { steps: 6 });
  await page.mouse.move(hb.x + hb.width / 2 - 200, hb.y + hb.height / 2 - 120, { steps: 6 });
  await page.mouse.up();
  let after = await boxInfo(page, created);
  check('dragging the handle moves the box by the drag distance', after.x === before.x - 200 && after.y === before.y - 120, `${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
  await until(() => read('Welcome').includes(`id=${created} x=${after.x} y=${after.y}`));
  check('the new position is saved', read('Welcome').includes(`id=${created} x=${after.x} y=${after.y}`));

  // keyboard move
  await handle.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  const keyed = await boxInfo(page, created);
  check('arrow keys on the handle move the box', keyed.x === after.x + 15 && keyed.y === after.y + 15);

  // ---- resize a text box ----
  before = await boxInfo(page, created);
  await page.locator(`.box[data-id="${created}"]`).hover();
  const grip = await page.locator(`.box[data-id="${created}"] .box-resize`).boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 + 120, grip.y + grip.height / 2, { steps: 5 });
  await page.mouse.up();
  after = await boxInfo(page, created);
  check('dragging the right edge resizes a text box', Math.abs(after.w - before.w - 120) <= 2, `${before.w} -> ${after.w}`);

  // ---- near-infinite canvas ----
  const size0 = await page.evaluate(() => ({ w: surface.offsetWidth, h: surface.offsetHeight }));
  let pos;
  for (let i = 0; i < 12; i++) {
    await page.mouse.move(700, 500);
    await page.mouse.wheel(3000, 2500);
    await sleep(80);
  }
  pos = await page.evaluate(() => ({ x: scroller.scrollLeft, y: scroller.scrollTop, w: surface.offsetWidth, h: surface.offsetHeight }));
  check('scrolling right and down keeps going (canvas grows)', pos.x >= 20000 && pos.y >= 15000 && pos.w > size0.w && pos.h > size0.h, JSON.stringify({ size0, pos }));
  await page.mouse.click(700, 500);
  await page.waitForSelector('.editor');
  await page.keyboard.type('Far away note');
  await page.keyboard.press('Escape');
  const far = await lastBoxId(page);
  const farInfo = await boxInfo(page, far);
  check('a box can be created far out on the canvas', farInfo.x > 20000 && farInfo.y > 15000, JSON.stringify(farInfo));
  await page.evaluate(() => scroller.scrollTo(0, 0));
  await sleep(100);
  check('scrolling back left/up returns to the start', await page.evaluate(() => scroller.scrollLeft === 0 && scroller.scrollTop === 0));

  // drag-to-pan on empty canvas with the mouse, and no box is created by it
  const nBoxes = await page.locator('.box').count();
  await page.mouse.move(1300, 850);
  await page.mouse.down();
  await page.mouse.move(1000, 600, { steps: 8 });
  await page.mouse.up();
  pos = await page.evaluate(() => ({ x: scroller.scrollLeft, y: scroller.scrollTop }));
  check('dragging the empty canvas pans it', pos.x === 300 && pos.y === 250 && await page.locator('.box').count() === nBoxes, JSON.stringify(pos));
  await page.evaluate(() => scroller.scrollTo(0, 2000));

  // ---- embed a standalone HTML file by dropping it ----
  await dropFiles(page, [{ name: 'my widget.html', type: 'text/html', data: HTML_FILE }], 500, 200);
  await page.waitForSelector('.box-html iframe[src*="my%20widget"]');
  const embedId = await lastBoxId(page);
  check('dropped HTML file is stored in the notes folder', fs.existsSync(path.join(vault, 'assets', 'my widget.html')));
  const frame = page.frameLocator(`.box[data-id="${embedId}"] iframe`);
  await frame.locator('#b').click();
  await frame.locator('#b').click();
  check('embedded HTML is live and clickable', await frame.locator('#b').innerText() === 'hits: 2');
  await until(async () => (await frame.locator('#probe').innerText()).includes('write-'));
  const probe = await frame.locator('#probe').innerText();
  check('embedded HTML is isolated from the app and the notes API', probe === 'parent-blocked api-blocked write-blocked', probe);
  check('…and the page file was not overwritten by the embed', !read('Welcome').includes('pwned'));
  const emb0 = await boxInfo(page, embedId);
  check('embed appears where it was dropped', emb0.x === 250 && Math.abs(emb0.y - 2141) <= 3 && emb0.w === 640 && emb0.h === 420, JSON.stringify(emb0));
  await page.locator(`.box[data-id="${embedId}"]`).hover();
  const corner = await page.locator(`.box[data-id="${embedId}"] .box-resize`).boundingBox();
  await page.mouse.move(corner.x + 10, corner.y + 10);
  await page.mouse.down();
  await page.mouse.move(corner.x + 10 - 240, corner.y + 10 - 180, { steps: 8 });
  await page.mouse.up();
  const emb1 = await boxInfo(page, embedId);
  const frameSize = await page.locator(`.box[data-id="${embedId}"] iframe`).boundingBox();
  check('embed resizes with its box, frame stays inside it', emb1.w === emb0.w - 240 && emb1.h === emb0.h - 180
    && Math.abs(frameSize.width - (emb1.w - 2)) <= 1 && Math.abs(frameSize.height - (emb1.h - 2)) <= 1, JSON.stringify({ emb0, emb1, frameSize }));
  check('embed state survives the resize (still interactive)', await frame.locator('#b').innerText() === 'hits: 2');
  await until(() => new RegExp(`id=${embedId} .* h=\\d+ type=html -->\\n!\\[\\[assets/my widget.html\\]\\]`).test(read('Welcome')));
  check('embed is saved in the page file as ![[assets/…html]]', new RegExp(`id=${embedId} .* h=\\d+ type=html -->\\n!\\[\\[assets/my widget.html\\]\\]`).test(read('Welcome')));
  // move the embed by its handle
  await page.locator(`.box[data-id="${embedId}"]`).hover();
  hb = await page.locator(`.box[data-id="${embedId}"] .box-handle`).boundingBox();
  await page.mouse.move(hb.x + 30, hb.y + 10);
  await page.mouse.down();
  await page.mouse.move(hb.x + 30 + 90, hb.y + 10 + 200, { steps: 8 });
  await page.mouse.up();
  const emb2 = await boxInfo(page, embedId);
  check('embed can be dragged to a new spot', emb2.x === emb1.x + 90 && emb2.y === emb1.y + 200, JSON.stringify({ emb1, emb2 }));

  // ---- images: drop on canvas, paste into an editor ----
  await dropFiles(page, [{ name: 'red dot.png', type: 'image/png', data: PNG }], 1150, 120);
  await until(() => page.locator('.md img[src*="red%20dot"]').count());
  check('dropped image shows in a new box', await until(() => page.locator('.md img[src*="red%20dot"]').evaluate((i) => i.complete && i.naturalWidth === 1)));
  check('image file is stored in assets/', fs.existsSync(path.join(vault, 'assets', 'red dot.png')));
  await page.mouse.click(1250, 760);
  await page.waitForSelector('.editor');
  await page.keyboard.type('Pasted:');
  await page.evaluate((b64) => {
    const dt = new DataTransfer();
    dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'image.png', { type: 'image/png' }));
    document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, PNG.toString('base64'));
  await until(async () => (await edValue(page)).includes('![image](assets/image.png)'));
  check('pasting an image into the editor inserts it', (await edValue(page)) === 'Pasted:\n![image](assets/image.png)\n');
  await page.keyboard.press('Escape');
  check('pasted image renders', await until(() => page.locator('.md img[src="/files/assets/image.png"]').evaluate((i) => i.naturalWidth === 1)));

  // ---- box menu: keyboard, duplicate, delete + undo ----
  const menuBtn = page.locator(`.box[data-id="${created}"] .menu-trigger`);
  await menuBtn.focus();
  await page.keyboard.press('Enter');
  check('menu opens from the keyboard and focuses its first item', await until(() => page.evaluate(() => document.activeElement?.textContent === 'Edit' && document.activeElement.closest(':popover-open') !== null)));
  await page.keyboard.press('ArrowDown');
  check('arrow keys move through the menu', await until(() => page.evaluate(() => document.activeElement?.textContent === 'Duplicate')));
  await page.keyboard.press('Escape');
  check('Escape closes the menu and returns focus to its button', await page.evaluate(() => document.activeElement?.classList.contains('menu-trigger') && !document.querySelector(':popover-open')));
  await page.locator(`.box[data-id="${created}"]`).hover();
  await menuBtn.click();
  const menuBox = await page.locator('.menu-pop:popover-open').boundingBox();
  const trigBox = await menuBtn.boundingBox();
  check('menu is positioned next to its button', Math.abs(menuBox.y - (trigBox.y + trigBox.height)) < 8 && menuBox.x <= trigBox.x && menuBox.x + menuBox.width >= trigBox.x && menuBox.x + menuBox.width <= 1400, JSON.stringify({ menuBox, trigBox }));
  const n1 = await page.locator('.box').count();
  await page.locator('.menu-pop:popover-open button', { hasText: 'Delete' }).click();
  check('Delete removes the box', await page.locator('.box').count() === n1 - 1);
  await page.locator('#toast button', { hasText: 'Undo' }).click();
  check('Undo brings it back', await page.locator(`.box[data-id="${created}"] .md h1`).count() === 1);
  await page.locator(`.box[data-id="${created}"]`).hover();
  await page.locator(`.box[data-id="${created}"] .box-bar`).click({ button: 'right', position: { x: 40, y: 12 } });
  const ctx = await page.locator('.menu-pop:popover-open').boundingBox();
  const barBox = await page.locator(`.box[data-id="${created}"] .box-bar`).boundingBox();
  check('right-click opens the menu at the pointer', ctx && Math.abs(ctx.x - (barBox.x + 40)) < 6 && Math.abs(ctx.y - (barBox.y + 12)) < 6, JSON.stringify({ ctx, barBox }));
  await page.keyboard.press('Escape');

  // ---- pages ----
  await page.click('#new-page');
  await until(() => page.inputValue('#page-title').then((v) => v === 'Untitled'));
  check('New page creates a real file and opens it', fs.existsSync(path.join(vault, 'Untitled.md')) && await page.locator('.box').count() === 0);
  await page.keyboard.type('Project ideas');
  await page.keyboard.press('Enter');
  await until(() => fs.existsSync(path.join(vault, 'Project ideas.md')));
  check('renaming the title renames the file', fs.existsSync(path.join(vault, 'Project ideas.md')) && !fs.existsSync(path.join(vault, 'Untitled.md')));
  check('sidebar and address follow the rename', await until(async () => await page.locator('.page-link[aria-current="page"]').innerText() === 'Project ideas' && page.url().endsWith('#/page/Project%20ideas')));
  await page.mouse.click(600, 300);
  await page.keyboard.type('Go to [[Reading list]] or back to [[Welcome|the start]]');
  await page.keyboard.press('Escape');
  await until(() => read('Project ideas').includes('[[Reading list]]'));
  await page.locator('a.wikilink', { hasText: 'Reading list' }).click();
  await until(() => fs.existsSync(path.join(vault, 'Reading list.md')));
  check('a [[wikilink]] to a new page creates and opens it', await until(() => page.inputValue('#page-title').then((v) => v === 'Reading list')) && await page.locator('.page-link').count() === 3);
  await page.locator('.page-link', { hasText: 'Welcome' }).click();
  await until(() => page.locator(`.box[data-id="${created}"]`).count());
  check('switching pages in the sidebar loads that page', await page.inputValue('#page-title') === 'Welcome' && await page.locator('.box').count() >= 6);
  await page.goBack();
  check('browser Back returns to the previous page', await until(() => page.inputValue('#page-title').then((v) => v === 'Reading list')));

  await page.locator('#page-list li', { hasText: 'Reading list' }).locator('.menu-trigger').click();
  await page.locator('.menu-pop:popover-open button', { hasText: 'Move up' }).click();
  await until(async () => (await page.locator('.page-link').allInnerTexts()).join('|') === 'Welcome|Reading list|Project ideas');
  check('pages can be reordered', (await page.locator('.page-link').allInnerTexts()).join('|') === 'Welcome|Reading list|Project ideas');
  await page.fill('#page-filter', 'proj');
  check('filter narrows the page list', (await page.locator('.page-link').allInnerTexts()).join('|') === 'Project ideas');
  await page.fill('#page-filter', '');

  await page.locator('#page-list li', { hasText: 'Reading list' }).click({ button: 'right' });
  await page.locator('.menu-pop:popover-open button', { hasText: 'Delete' }).click();
  check('deleting a page asks first, with Cancel focused', await page.evaluate(() => document.querySelector('dialog[open]') && document.activeElement?.value === 'cancel'));
  await page.keyboard.press('Escape');
  await sleep(100);
  check('Escape cancels the delete', fs.existsSync(path.join(vault, 'Reading list.md')));
  await page.locator('#page-list li', { hasText: 'Reading list' }).locator('.menu-trigger').click();
  await page.locator('.menu-pop:popover-open button', { hasText: 'Delete' }).click();
  await page.click('#confirm-ok');
  await until(() => !fs.existsSync(path.join(vault, 'Reading list.md')));
  check('deleted page goes to .trash, not gone for good', !fs.existsSync(path.join(vault, 'Reading list.md')) && fs.readdirSync(path.join(vault, '.trash')).some((f) => f.startsWith('Reading list')));
  check('after deleting the open page another page opens', await until(() => page.inputValue('#page-title').then((v) => v === 'Project ideas')));

  // ---- persistence across reload ----
  await page.locator('.page-link', { hasText: 'Welcome' }).click();
  await until(() => page.locator(`.box[data-id="${created}"]`).count());
  await sleep(700);
  const snapshot = await page.evaluate(() => [...document.querySelectorAll('.box')].map((b) => [b.dataset.id, b.style.left, b.style.top, b.style.width, b.style.height].join()).sort().join(';'));
  await page.reload();
  await page.waitForSelector(`.box[data-id="${created}"]`);
  const snapshot2 = await page.evaluate(() => [...document.querySelectorAll('.box')].map((b) => [b.dataset.id, b.style.left, b.style.top, b.style.width, b.style.height].join()).sort().join(';'));
  check('everything is where it was after a reload', snapshot === snapshot2 && snapshot.split(';').length >= 6, `${snapshot}\n${snapshot2}`);
  check('the embed loads again after reload', await page.frameLocator(`.box[data-id="${embedId}"] iframe`).locator('#b').innerText() === 'hits: 0');

  // ---- edits made outside the app show up ----
  fs.writeFileSync(path.join(vault, 'Welcome.md'), `${read('Welcome')}\n<!-- box id=outside1 x=900 y=640 w=300 -->\nWritten by **another app**\n`);
  check('a change to the file on disk appears in the open page', await until(() => page.locator('.box[data-id="outside1"] .md strong').count(), 5000));
  fs.writeFileSync(path.join(vault, 'Plain note.md'), '# Plain\nA normal Markdown file with no box markers.\n');
  check('a plain .md file dropped in the folder becomes a page', await until(() => page.locator('.page-link', { hasText: 'Plain note' }).count(), 5000));
  await page.locator('.page-link', { hasText: 'Plain note' }).click();
  check('…and opens as one text box', await until(() => page.locator('.box .md h1', { hasText: 'Plain' }).count()));

  // ---- theme: dark by default, whatever the Mac is set to ----
  const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  check('the app is dark by default (the browser here prefers light)', await page.evaluate(() => document.documentElement.dataset.theme === 'dark' && matchMedia('(prefers-color-scheme: light)').matches) && await bg() === 'rgb(31, 31, 30)', await bg());
  await page.evaluate(() => scroller.scrollTo(0, 0));
  await dropFiles(page, [{ name: 'schemed.html', type: 'text/html', data: SCHEMED_HTML }], 700, 320);
  await page.waitForSelector('.box-html iframe[src*="schemed"]');
  const schemedId = await lastBoxId(page);
  const schemedSel = `.box[data-id="${schemedId}"] iframe`;
  const sf = page.frameLocator(schemedSel);
  const frameBg = () => sf.locator('body').evaluate((b) => getComputedStyle(b).backgroundColor).catch(() => '');
  check('an embed with its own dark styles shows them in the dark theme', await until(async () => (await frameBg()) === 'rgb(18, 52, 86)'), await frameBg());
  check('…because its frame asks for the dark scheme', (await page.locator(schemedSel).getAttribute('src')).endsWith('?scheme=dark'));
  check('…while the HTML file on disk stays as it was', fs.readFileSync(path.join(vault, 'assets', 'schemed.html'), 'utf8') === SCHEMED_HTML);
  const plainEmbed = await page.evaluate(() => fetch('/embed/assets/my%20widget.html?scheme=dark').then((r) => r.text()));
  check('a page without dark styles is not restyled', !plainEmbed.includes('color-scheme:dark') && plainEmbed.includes('canvasNotes'));

  await page.click('#open-settings');
  check('Settings opens with the current theme chosen', await page.locator('#settings input[value="dark"]').isChecked());
  await page.locator('#settings input[value="light"]').check();
  check('choosing Light turns the app light', await until(async () => (await bg()) === 'rgb(255, 255, 255)'));
  check('…and the embed switches to its light styles', await until(async () => (await frameBg()) === 'rgb(255, 255, 255)'));
  const settingsFile = path.join(vault, '.canvas-notes', 'settings.json');
  check('…and the choice is saved in the notes folder', await until(() => JSON.parse(fs.readFileSync(settingsFile, 'utf8')).theme === 'light'));
  await page.keyboard.press('Escape');
  await page.reload();
  await page.waitForSelector(schemedSel);
  check('the theme survives a reload (served light from the first frame)', await page.evaluate(() => document.documentElement.dataset.theme === 'light') && await bg() === 'rgb(255, 255, 255)');
  await page.click('#open-settings');
  await page.locator('#settings input[value="system"]').check();
  await page.emulateMedia({ colorScheme: 'dark' });
  const followsDark = await until(async () => (await bg()) === 'rgb(31, 31, 30)');
  await page.emulateMedia({ colorScheme: 'light' });
  check('"Match this device" follows it both ways', followsDark && await until(async () => (await bg()) === 'rgb(255, 255, 255)'));
  await page.locator('#settings input[name="embedTheme"]').uncheck();
  await page.locator('#settings input[value="dark"]').check();
  check('embeds can be left in their own scheme', await until(async () => !(await page.locator(schemedSel).getAttribute('src')).includes('scheme=')) && await until(async () => (await frameBg()) === 'rgb(255, 255, 255)'));
  await page.locator('#settings input[name="embedTheme"]').check();
  await page.keyboard.press('Escape');
  check('back to dark, embeds included', await until(async () => (await bg()) === 'rgb(31, 31, 30)' && (await frameBg()) === 'rgb(18, 52, 86)'));

  // ---- zoom inside an embed, like zooming a page in Chrome ----
  const frameZoom = () => page.locator(schemedSel).evaluate((f) => f.style.zoom);
  const innerW = () => sf.locator('body').evaluate(() => innerWidth);
  const w0 = await innerW();
  const zoomBox0 = await boxInfo(page, schemedId);
  await sf.locator('#w').click();
  await page.keyboard.press('Meta+Equal');
  check('Cmd+plus inside an embed zooms it to the next level (110%)', await until(async () => (await frameZoom()) === '1.1'), await frameZoom());
  const w1 = await innerW();
  check('…the page reflows to a narrower viewport, as Chrome zoom does', Math.abs(w1 - w0 / 1.1) <= 2, `${w0} -> ${w1}`);
  check('…and the box keeps its size', JSON.stringify(await boxInfo(page, schemedId)) === JSON.stringify(zoomBox0));
  check('the zoom is saved with the box', await until(() => new RegExp(`id=${schemedId} .* zoom=1\\.1 type=html`).test(read('Plain note'))));
  await page.keyboard.press('Meta+Minus');
  await page.keyboard.press('Meta+Minus');
  check('Cmd+minus zooms out a level at a time', await until(async () => (await frameZoom()) === '0.9'), await frameZoom());
  await page.keyboard.press('Meta+Digit0');
  check('Cmd+0 returns to 100%', await until(async () => (await frameZoom()) === ''));
  const fb = await page.locator(schemedSel).boundingBox();
  await page.mouse.move(fb.x + 60, fb.y + 60);
  await page.keyboard.down('Control');
  for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -8);
  await page.keyboard.up('Control');
  // Six ticks of -8 px (Playwright halves that at 2x): e^(6 * 0.08), every tick counted.
  const pinchWant = Math.exp((6 * 0.08) / (shots ? 2 : 1));
  check('a pinch (Ctrl+wheel) over an embed zooms it smoothly', await until(async () => Math.abs(parseFloat(await frameZoom()) - pinchWant) <= 0.02), `${await frameZoom()} want ${pinchWant.toFixed(2)}`);
  const pinched = await frameZoom();
  await page.locator(`.box[data-id="${schemedId}"]`).hover();
  check('the bar shows the zoom level', await page.locator(`.box[data-id="${schemedId}"] .zoom-badge`).innerText() === `${Math.round(parseFloat(pinched) * 100)}%`);
  await until(() => read('Plain note').includes(`zoom=${pinched} type=html`));
  await page.reload();
  await page.waitForSelector(schemedSel);
  check('the zoom is back after a reload', await until(async () => (await frameZoom()) === pinched), `${pinched} vs ${await frameZoom()}`);
  await page.locator(`.box[data-id="${schemedId}"]`).hover();
  await page.locator(`.box[data-id="${schemedId}"] .zoom-badge`).click();
  check('clicking the badge goes back to 100% and saves that', await until(() => (frameZoom().then((z) => z === '')) && !new RegExp(`id=${schemedId} .*zoom=`).test(read('Plain note'))));

  // ---- paste: rich text from Claude Duet arrives as Markdown ----
  await page.evaluate(() => { document.activeElement?.blur(); scroller.scrollTo(0, 0); });
  await page.evaluate(() => { surface.style.width = '30000px'; scroller.scrollTo(12000, 0); });
  await page.mouse.move(500, 560);
  const surfaceTop = await page.evaluate(() => surface.getBoundingClientRect().top);
  let nBefore = await page.locator('.box').count();
  await sendData(page, 'paste', { 'text/html': COCOA_HTML, 'text/plain': COCOA_TEXT });
  await until(async () => (await page.locator('.box').count()) === nBefore + 1);
  const cocoaId = await lastBoxId(page);
  const cocoaBox = page.locator(`.box[data-id="${cocoaId}"]`);
  const cocoaAt = await boxInfo(page, cocoaId);
  check('Cmd+V of rich text on the page makes a text box where the pointer is', cocoaAt.x === 12000 + 500 - 250 - 12 && cocoaAt.y === Math.round(560 - surfaceTop - 14), JSON.stringify(cocoaAt));
  check('…its heading, bold, code, lists, nesting and table are real Markdown', await until(() => read('Plain note').includes(COCOA_MD)), read('Plain note').slice(-700));
  check('…and render as such', await cocoaBox.locator('.md h2').innerText() === 'Binary search' && await cocoaBox.locator('.md ul ul li').count() === 1
    && await cocoaBox.locator('.md ol li').count() === 2 && await cocoaBox.locator('.md pre code').count() === 1 && await cocoaBox.locator('.md table td').count() === 2
    && await cocoaBox.locator('.md p code').innerText() === 'mid = (lo + hi) // 2');

  nBefore = await page.locator('.box').count();
  await sendData(page, 'paste', { 'text/plain': 'Plain line one\n\t•\tA native bullet' });
  await until(async () => (await page.locator('.box').count()) === nBefore + 1);
  const plainId = await lastBoxId(page);
  check('plain text pastes as a text box, native bullets as a list', await page.locator(`.box[data-id="${plainId}"] .md li`).innerText() === 'A native bullet');
  const plainAt = await boxInfo(page, plainId);
  check('a second paste in the same spot is offset, not stacked on the first', plainAt.x === cocoaAt.x + 32 && plainAt.y === cocoaAt.y + 32, JSON.stringify({ cocoaAt, plainAt }));

  nBefore = await page.locator('.box').count();
  await sendData(page, 'paste', { files: [{ name: 'bs_mid_odd_vs_even.html', type: 'text/html', data: SCHEMED_HTML }] });
  check('Cmd+V of a copied .html file embeds it', await until(() => page.locator('.box-html iframe[src*="bs_mid_odd_vs_even"]').count()) && fs.existsSync(path.join(vault, 'assets', 'bs_mid_odd_vs_even.html')));

  await sendData(page, 'paste', { 'text/plain': SCHEMED_HTML });
  check('Cmd+V of a whole HTML page (its source) embeds it, named by its <title>', await until(() => page.locator('.box-html iframe[src*="bs_guess_50_too_low"]').count()) && fs.existsSync(path.join(vault, 'assets', 'bs_guess_50_too_low.html')));

  const COUNTER_PAGE = '<!doctype html><html><head><title>Live counter</title></head><body><button>Count</button><script>let n = 0</script></body></html>';
  await sendData(page, 'paste', { 'text/html': COUNTER_PAGE, 'text/plain': 'Count' });
  check('…and so does a whole page that runs a script, copied with its text', await until(() => page.locator('.box-html iframe[src*="Live%20counter"]').count()) && fs.existsSync(path.join(vault, 'assets', 'Live counter.html')));

  // into a text box being edited
  await page.evaluate(() => scroller.scrollTo(14000, 0));
  await page.mouse.click(400, 500);
  await page.waitForSelector('.editor');
  await page.keyboard.type('Intro: ');
  await sendData(page, 'paste', { 'text/html': '<meta charset="utf-8"><p>Some <strong>bold</strong> and a <a href="https://example.com">link</a></p>', 'text/plain': 'Some bold and a link' }, { selector: '.editor' });
  check('rich text pasted into a text box goes in as Markdown', await edValue(page) === 'Intro: Some **bold** and a [link](https://example.com)');
  await page.keyboard.press('Escape');
  await page.mouse.click(900, 520);
  await page.waitForSelector('.editor');
  const emptyAt = await page.evaluate(() => { const b = document.querySelector('.box.editing'); return { x: parseFloat(b.style.left), y: parseFloat(b.style.top) }; });
  await sendData(page, 'paste', { files: [{ name: 'lc48_rotate.html', type: 'text/html', data: SCHEMED_HTML }] }, { selector: '.editor' });
  await page.waitForSelector('.box-html iframe[src*="lc48_rotate"]');
  const rotId = await lastBoxId(page);
  check('an HTML file pasted into a new, empty text box takes its place', JSON.stringify(await boxInfo(page, rotId).then((b) => ({ x: b.x, y: b.y }))) === JSON.stringify(emptyAt) && await page.locator('.editor').count() === 0);

  // drag text in from another app
  nBefore = await page.locator('.box').count();
  await sendData(page, 'drop', { 'text/html': '<h3>Dragged</h3><ul><li>from Duet</li></ul>', 'text/plain': 'Dragged\nfrom Duet' }, { x: 1100, y: 700 });
  await until(async () => (await page.locator('.box').count()) === nBefore + 1);
  const dropped = await lastBoxId(page);
  check('text dragged in from another app becomes a Markdown text box at the drop point', await page.locator(`.box[data-id="${dropped}"] .md h3`).innerText() === 'Dragged'
    && Math.abs((await boxInfo(page, dropped)).x - (await page.evaluate(() => scroller.scrollLeft) + 1100 - 250 - 12)) <= 2, JSON.stringify(await boxInfo(page, dropped)));

  // ---- zooming the whole canvas ----
  fs.writeFileSync(path.join(vault, 'Zoom.md'), [
    '<!-- box id=zt x=200 y=150 w=300 -->', '# Zoom me', '',
    '<!-- box id=ze x=700 y=150 w=400 h=300 type=html -->', '![[assets/schemed.html]]', '',
  ].join('\n'));
  await until(() => page.locator('.page-link', { hasText: 'Zoom' }).count(), 5000);
  await page.locator('.page-link', { hasText: 'Zoom' }).click();
  await page.waitForSelector('.box[data-id="zt"]');
  const czoom = () => page.evaluate(() => getComputedStyle(document.getElementById('surface')).zoom);
  const zlabel = () => page.locator('#zoom-level').innerText();
  const sideW = () => page.evaluate(() => document.querySelector('.sidebar').getBoundingClientRect().width);
  const side0 = await sideW();
  check('a page opens at 100% canvas zoom', await zlabel() === '100%' && await czoom() === '1');
  await page.locator('#scroller').focus();
  await page.keyboard.press('Meta+Equal');
  check('Cmd+plus zooms the canvas a level (110%)', await until(async () => await zlabel() === '110%' && await czoom() === '1.1'), await zlabel());
  const ztBox = await page.locator('.box[data-id="zt"]').boundingBox();
  check('…everything on it grows: a 300 px box is 330 px on screen', Math.abs(ztBox.width - 330) <= 1.5, JSON.stringify(ztBox));
  check('…while the sidebar and the bar stay as they are', await sideW() === side0 && await page.evaluate(() => getComputedStyle(document.querySelector('.topbar')).zoom) === '1');
  await page.keyboard.press('Meta+Minus');
  await page.keyboard.press('Meta+Minus');
  check('Cmd+minus zooms the canvas out a level at a time', await until(async () => await zlabel() === '90%'), await zlabel());
  await page.keyboard.press('Meta+Digit0');
  check('Cmd+0 puts the canvas back at 100%', await until(async () => await zlabel() === '100%' && await czoom() === '1'));
  await page.click('#zoom-out');
  check('the − button zooms out', await until(async () => await zlabel() === '90%'));
  await page.click('#zoom-in');
  await page.click('#zoom-in');
  check('the + button zooms in', await until(async () => await zlabel() === '110%'));
  await page.click('#zoom-level');
  check('clicking the percentage goes back to 100%', await until(async () => await zlabel() === '100%'));

  const sr = await page.locator('#scroller').boundingBox();
  const canvasAt = (x, y) => page.evaluate(([x, y]) => {
    const s = document.getElementById('surface');
    const r = s.getBoundingClientRect();
    const z = parseFloat(getComputedStyle(s).zoom);
    return { x: (x - r.left) / z, y: (y - r.top) / z };
  }, [x, y]);
  const px = sr.x + 600;
  const py = sr.y + 470;
  const spot0 = await canvasAt(px, py);
  await page.mouse.move(px, py);
  await page.keyboard.down('Control');
  for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -8);
  await page.keyboard.up('Control');
  const pinchPct = Math.round(Math.exp((6 * 0.08) / (shots ? 2 : 1)) * 100);
  check('a pinch over the canvas zooms it smoothly', await until(async () => Math.abs(parseInt(await zlabel(), 10) - pinchPct) <= 1), `${await zlabel()} want ${pinchPct}%`);
  const spot1 = await canvasAt(px, py);
  check('…around the pointer: the spot under it stays put', Math.abs(spot1.x - spot0.x) < 2 && Math.abs(spot1.y - spot0.y) < 2, JSON.stringify({ spot0, spot1 }));

  const zBefore = await zlabel();
  const embedZ = () => page.locator('.box[data-id="ze"] iframe').evaluate((f) => f.style.zoom);
  const eb = await page.locator('.box[data-id="ze"] iframe').boundingBox();
  await page.mouse.move(eb.x + eb.width / 2, eb.y + eb.height / 2);
  await page.keyboard.down('Control');
  for (let i = 0; i < 3; i++) await page.mouse.wheel(0, -8);
  await page.keyboard.up('Control');
  const wantEmbed = Math.exp((3 * 0.08) / (shots ? 2 : 1));
  check('a pinch over an embed on a zoomed canvas zooms that embed, not the canvas',
    await until(async () => Math.abs(parseFloat(await embedZ()) - wantEmbed) <= 0.02) && await zlabel() === zBefore,
    `${await embedZ()} want ${wantEmbed.toFixed(2)}; canvas ${await zlabel()}`);

  await page.locator('#scroller').focus();
  await page.keyboard.press('Meta+Digit0');
  for (let i = 0; i < 5; i++) await page.keyboard.press('Meta+Minus');
  check('five steps out is 50%', await until(async () => await zlabel() === '50%' && await czoom() === '0.5'), await zlabel());
  await page.evaluate(() => scroller.scrollTo(0, 0));
  const cx = sr.x + 700;
  const cy = sr.y + 500;
  await page.mouse.click(cx, cy);
  await page.waitForSelector('.editor');
  const ed = await page.locator('.editor').boundingBox();
  check('at 50%, clicking an empty spot starts a text box right under the pointer', Math.abs(ed.x - cx) < 20 && Math.abs(ed.y - cy) < 20, `${cx},${cy} ${JSON.stringify(ed)}`);
  await page.keyboard.type('Half size');
  await page.keyboard.press('Escape');
  const halfId = await lastBoxId(page);
  const half = await boxInfo(page, halfId);
  check('…placed in canvas units (twice the distance on screen)', Math.abs(half.x - (1400 - 12)) <= 2 && Math.abs(half.y - (1000 - 14)) <= 2, JSON.stringify(half));
  await page.locator(`.box[data-id="${halfId}"]`).hover();
  const hh = await page.locator(`.box[data-id="${halfId}"] .box-handle`).boundingBox();
  await page.mouse.move(hh.x + hh.width / 2, hh.y + hh.height / 2);
  await page.mouse.down();
  await page.mouse.move(hh.x + hh.width / 2 + 50, hh.y + hh.height / 2 + 30, { steps: 5 });
  await page.mouse.move(hh.x + hh.width / 2 + 100, hh.y + hh.height / 2 + 60, { steps: 5 });
  await page.mouse.up();
  const movedHalf = await boxInfo(page, halfId);
  check('at 50%, dragging a box 100 px on screen moves it 200 on the canvas', movedHalf.x === half.x + 200 && movedHalf.y === half.y + 120, JSON.stringify({ half, movedHalf }));
  await page.mouse.move(sr.x + 300, sr.y + 560);
  nBefore = await page.locator('.box').count();
  await sendData(page, 'paste', { 'text/plain': 'Pasted at half size' });
  await until(async () => (await page.locator('.box').count()) === nBefore + 1);
  const pastedHalf = await boxInfo(page, await lastBoxId(page));
  check('…and a paste lands under the pointer', Math.abs(pastedHalf.x - (600 - 12)) <= 2 && Math.abs(pastedHalf.y - (1120 - 14)) <= 2, JSON.stringify(pastedHalf));
  if (shots) await page.screenshot({ path: path.join(shots, '5-canvas-50.png') });

  await until(() => read('Zoom').includes('Pasted at half size'));
  await page.reload();
  await page.waitForSelector('.box[data-id="zt"]');
  check('each page keeps its zoom: still 50% after a reload', await until(async () => await zlabel() === '50%' && await czoom() === '0.5'), await zlabel());
  await page.locator('.page-link', { hasText: 'Welcome' }).click();
  await page.waitForSelector(`.box[data-id="${embedId}"]`);
  check('…another page opens at its own zoom (100%)', await until(async () => await zlabel() === '100%' && await czoom() === '1'));
  await page.locator('.page-link', { hasText: 'Zoom' }).click();
  await page.waitForSelector('.box[data-id="zt"]');
  check('…and going back brings 50% back', await until(async () => await zlabel() === '50%'));
  await page.click('#zoom-level');
  await page.locator('.page-link', { hasText: 'Welcome' }).click();
  await page.waitForSelector(`.box[data-id="${embedId}"]`);

  if (shots) {
    await page.locator('.page-link', { hasText: 'Welcome' }).click();
    await page.waitForSelector(`.box[data-id="${embedId}"]`);
    await sleep(500);
    await page.screenshot({ path: path.join(shots, '2-after-tests-dark.png') });
    await page.click('#open-settings');
    await page.screenshot({ path: path.join(shots, '3-settings.png') });
    await page.locator('#settings input[value="light"]').check();
    await page.keyboard.press('Escape');
    await sleep(300);
    await page.locator(`.box[data-id="${created}"]`).hover();
    await page.screenshot({ path: path.join(shots, '4-light.png') });
    await page.click('#open-settings');
    await page.locator('#settings input[value="dark"]').check();
    await page.keyboard.press('Escape');
  }
  check('no errors in the browser console', errors.length === 0, errors.join(' | '));

  // ---- fallback paths: a browser without the newest APIs ----
  const old = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  await old.addInitScript(() => {
    delete Element.prototype.setHTML;
    delete HTMLButtonElement.prototype.commandForElement;
    delete HTMLElement.prototype.focusGroup;
    delete HTMLDialogElement.prototype.closedBy;
    const supports = CSS.supports.bind(CSS);
    CSS.supports = (...a) => (/position-area|field-sizing/.test(a.join(' ')) ? false : supports(...a));
  });
  const p2 = patient(await old.newPage());
  const errors2 = [];
  p2.on('console', (m) => { if (m.type() === 'error' && !expected(m)) errors2.push(m.text()); });
  p2.on('pageerror', (e) => errors2.push(String(e)));
  await p2.goto(`${URL}#/page/Welcome`);
  await p2.waitForSelector(`.box[data-id="${xssBox}"] .md`);
  check('fallback: DOMPurify renders and sanitizes when the Sanitizer API is missing',
    await p2.evaluate(() => window.__xss === undefined && typeof Element.prototype.setHTML === 'undefined')
    && await p2.locator(`.box[data-id="${xssBox}"] .md b`).count() === 1
    && await p2.locator(`.box[data-id="${xssBox}"] .md script, .box[data-id="${xssBox}"] .md [onerror]`).count() === 0
    && await p2.locator('.md .katex').count() >= 2 && await columns(p2) === 'start right start right', await columns(p2));
  await p2.locator(`.box[data-id="${created}"]`).hover();
  const trig2 = p2.locator(`.box[data-id="${created}"] .menu-trigger`);
  await trig2.click();
  const m2 = await p2.locator('.menu-pop:popover-open').boundingBox();
  const t2 = await trig2.boundingBox();
  check('fallback: menu opens by popovertarget and is placed by script', m2 && Math.abs(m2.y - (t2.y + t2.height)) < 8 && m2.x >= 0 && m2.x <= t2.x && m2.x + m2.width <= 1400, JSON.stringify({ m2, t2 }));
  await p2.keyboard.press('ArrowDown');
  await p2.keyboard.press('ArrowDown');
  check('fallback: arrow keys work without focusgroup', await until(() => p2.evaluate(() => document.activeElement?.textContent === 'Duplicate' && document.activeElement.getAttribute('role') === 'menuitem')));
  await p2.keyboard.press('Escape');
  await p2.locator(`.box[data-id="${created}"] .md p`).first().click();
  await p2.waitForSelector('.editor');
  const hA = await p2.locator('.editor').evaluate((t) => t.offsetHeight);
  await p2.keyboard.type('\nline\nline\nline');
  const hB = await p2.locator('.editor').evaluate((t) => t.offsetHeight);
  check('fallback: editor still grows without field-sizing', hB > hA + 40, `${hA} -> ${hB}`);
  await p2.keyboard.press('Escape');
  check('fallback: no console errors', errors2.length === 0, errors2.join(' | '));

  await browser.close();
  server.kill();
}

main().catch((err) => { check('test run completed', false, err.stack); }).finally(() => {
  server?.kill();
  console.log(results.join('\n'));
  console.log(`\n${results.length - failed}/${results.length} checks passed. Test notes folder: ${vault}`);
  process.exit(failed ? 1 : 0);
});

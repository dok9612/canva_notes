// What another website, a note or the clipboard could do to the app, in a real browser.
// The same seen from the server is in test/access.test.js and test/api.test.js.
'use strict';
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { run } = require('../harness');

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const EMBED = `<!doctype html><link rel="stylesheet" href="lib/look.css"><script src="../Shared/data.js"></script>
<body>Embedded <img src="pixel.png">`;
const box = (id, at, text, more = '') => `<!-- box id=${id} x=80 y=${at} w=480${more} -->\n${text}\n\n`;
const eight = (line) => Array.from({ length: 8 }, (_, i) => line(i)).join('\n');
const LONG = 'x'.repeat(40000);
const PLAYGROUND = `https://notes.invalid/play#code/${'x'.repeat(5000)}`; // a long address, and a real one
// Notes in which it is hard to tell what place in the Markdown a click was on.
const HARD = {
  'code inside of HTML': '<div><pre><code>Some code</code></pre></div>',
  'HTML that calls itself a code block': '<div class="codeblock">Some words</div>',
  'HTML with a line number of its own': '<p data-line="-5">Some words</p>',
  'a number that no character has': 'Some words &#99999999;',
  'a formula that goes on in the next line': `Some words $$ ${'\\alpha '.repeat(40)}`,
};

run('security', {
  pages: {
    Embed: box('e', 80, '![[assets/demo.html]]', ' h=300 type=html'),
    Pictures: box('a', 80, 'Start') + box('b', 200, eight((i) => `<img src="/api/events?${i}"> ![](../api/events?${i})`)),
    Sounds: box('a', 80, 'Start') + box('b', 200, eight((i) => `<audio controls src="/api/events?${i}"></audio><video controls><source src="/api/events?${i}"></video>`)),
    Frames: box('a', 80, 'Start') + eight((i) => box(`e${i}`, 200 + i * 200, '![[../api/export]]', ' h=150 type=html')),
    Formulas: box('a', 80, `\\(a\\) and ${'\\(b '.repeat(40000)}`) + box('b', 900, `$$\na\n$$\n\n${'$$b\n\n'.repeat(20000)}`) + box('c', 1800, `\\[a\\] and\n\n${'\\[b\n'.repeat(40000)}`),
    Code: box('a', 80, `\`\`\`ini\nsize = 1\n\`\`\`\n\n\`\`\`ini\n${LONG}\n\`\`\`\n\n\`\`\`php\n$${LONG} = 1;\n\`\`\`\n\n\`\`\`ini\n${'size = 1\n'.repeat(4000)}\`\`\``),
    Stars: box('a', 80, `\`\`\`ts\n${'*'.repeat(40000)}\n\`\`\``),
    Quotes: box('a', 80, `\`\`\`ini\n${'\\"'.repeat(40000)}\n\`\`\``),
    Addresses: box('a', 80, `See http://notes.invalid/one and\n${'http://a.b/('.repeat(14000)}\nand ${PLAYGROUND}\nand www.example.org/two`),
    // Each a little further to the right than the one before, at heights all over the window.
    Crowd: Array.from({ length: 2000 }, (_, i) => `<!-- box id=c${i} x=${40 + i} y=${80 + ((i * 37) % 700)} w=80 -->\n${i}\n\n`).join(''),
    Clicks: Object.values(HARD).map((text, i) => box(`c${i}`, 80 + i * 150, text)).join(''),
    Links: box('a', 80, 'Go to [[A new idea]]'),
    Covers: box('a', 80, `A note
<div class="app drawer-open"><a class="drawer-backdrop" href="https://notes.invalid/">Please sign in again</a></div>
<div><a href="https://notes.invalid/"><img class="toast" src="assets/pixel.png" width="3000" height="3000"></a></div>`),
  },
  files: {
    'assets/demo.html': EMBED,
    'assets/pixel.png': PIXEL,
    'assets/lib/look.css': 'body { color: rgb(1, 2, 3); }',
    'Shared/data.js': 'window.data = "private";',
  },
  allow: /404 .*\/embed\/api\/export/, // a frame that leads to the API finds nothing there
}, async (t) => {
  const { page, check, until } = t;
  // Something of the page with what it got from a file of the notes, in an embed or on a website.
  const seen = (frame) => frame.evaluate(() => ({
    script: window.data || '', style: getComputedStyle(document.body).color === 'rgb(1, 2, 3)', pictures: [...document.images].map((img) => img.naturalWidth),
  }));

  // ---- files of the notes: for the embed they belong to, not for another website ----
  await t.open('Embed');
  const frame = await until(() => page.frames().find((f) => f.url().includes('/assets/demo.html')));
  const got = frame && await until(async () => { const s = await seen(frame); return s.script && s.style && s.pictures[0] && s; });
  check('an embed gets its script, its stylesheet and its picture', Boolean(got), frame && JSON.stringify(await seen(frame)));

  const site = http.createServer((req, res) => {
    const from = (way) => `${t.url}${way}`;
    res.setHeader('Content-Type', 'text/html');
    res.end(`<!doctype html><link rel="stylesheet" href="${from('embed/assets/lib/look.css')}"><link rel="stylesheet" href="${from('files/assets/lib/look.css')}">
      <script src="${from('embed/Shared/data.js')}"></script><script src="${from('files/Shared/data.js')}"></script>
      <body>Another website <img src="${from('embed/assets/pixel.png')}"><img src="${from('files/assets/pixel.png')}">`);
  });
  await new Promise((resolve) => { site.listen(0, '127.0.0.1', resolve); });
  for (const name of ['localhost', '127.0.0.1']) {
    const foreign = await t.browser.newPage();
    await foreign.goto(`http://${name}:${site.address().port}/`);
    const stolen = await seen(foreign);
    check(`a website at http://${name}:<port> gets none of them`, !stolen.script && !stolen.style && stolen.pictures.join() === '0,0', JSON.stringify(stolen));
    await foreign.close();
  }

  // ---- a link to a page that is not there makes it, but only from inside the app ----
  const made = (name) => fs.existsSync(path.join(t.vault, name));
  const visitor = await t.browser.newPage();
  await visitor.goto(`http://localhost:${site.address().port}/`);
  await visitor.evaluate((to) => { window.location.href = to; }, `${t.url}#/page/Made/By a website`);
  const told = await until(() => visitor.locator('#toast', { hasText: 'not in your notes' }).count());
  check('a link on a website makes no page', Boolean(told) && !made('Made'), fs.readdirSync(t.vault).join());
  await visitor.close();
  site.close();
  await t.open('Links');
  const [tab] = await Promise.all([page.context().waitForEvent('page'), page.locator('a.wikilink').click({ button: 'middle' })]);
  check('…one in a note does, in a new tab too', Boolean(await until(() => made('A new idea.md'))), fs.readdirSync(t.vault).join());
  await tab.close();

  // ---- HTML in a note that borrows the styles of the app's own parts ----
  for (const [where, options] of [['in a window', {}], ['on a phone', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]]) {
    const view = await t.newPage(options);
    await t.on(view).open('Covers');
    await view.waitForFunction(() => document.querySelector('.box .md img')?.naturalWidth);
    const covered = await view.evaluate(() => [...document.querySelectorAll('.topbar, .topbar button, .sidebar, .sidebar button')].filter((el) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return document.elementFromPoint(x + width / 2, y + height / 2)?.closest('.md');
    }).map((el) => el.id || el.className));
    check(`it cannot lie over them ${where}`, covered.length === 0, covered.join());
    await view.context().close();
  }

  // ---- a browser has six connections for the app: a note may not take them all ----
  let downloads = 0;
  let asked = 0;
  page.on('download', () => { downloads += 1; });
  page.on('request', (r) => { if (r.url().startsWith(`${t.url}api/`) && !['fetch', 'eventsource'].includes(r.resourceType())) asked += 1; });
  for (const id of ['Pictures', 'Sounds', 'Frames']) {
    await t.open(id);
    await page.locator(t.boxSel('a')).locator('.md').click();
    await page.keyboard.type(' typed');
    check(`${id.toLowerCase()} that lead to the API do not stop the app from saving`, await until(() => t.read(id).includes('typed'), 4000));
  }
  check('…and they get nothing from it', asked === 0 && downloads === 0, `${asked} requests, ${downloads} downloads`);

  // ---- notes made to be slow ----
  const quick = async (what, act) => {
    const from = Date.now();
    const done = await Promise.race([act().then(() => true), t.sleep(5000)]);
    return check(what, done === true, `${Date.now() - from} ms`);
  };
  await quick('thousands of formulas without an end open like any note', () => t.open('Formulas'));
  check('…and the ones with an end are shown', await page.locator('.katex').count() === 3, String(await page.locator('.katex').count()));
  await quick('code with a very long word opens like any note', () => t.open('Code'));
  const colours = await page.locator('.md pre code').evaluateAll((all) => all.map((code) => code.querySelectorAll('[class^="hljs-"]').length > 0));
  check('…without colours, which other code still has', colours.join() === 'true,false,false,true', colours.join());
  await quick('code that is nothing but stars opens like any note', () => t.open('Stars'));
  await quick('…and so does code that is nothing but quotes', () => t.open('Quotes'));
  await quick('a long word made of addresses opens like any note', () => t.open('Addresses'));
  const links = await page.locator(t.boxSel('a')).locator('.md a').evaluateAll((all) => all.map((a) => a.textContent));
  const ordinary = ['http://notes.invalid/one', PLAYGROUND, 'www.example.org/two'];
  check('…and the others are links, a long one, too', ordinary.every((address) => links.includes(address)), links.map((address) => address.slice(0, 40)).join().slice(-200));

  await t.open('Crowd');
  await quick('two thousand boxes in view do not hold up a new one', async () => {
    await page.locator('#add-text').click();
    await page.locator('.cm-content').waitFor();
  });

  // ---- notes that are hard to click into ----
  await t.open('Clicks');
  for (const [i, what] of Object.keys(HARD).entries()) {
    const note = page.locator(t.boxSel(`c${i}`));
    await quick(`a click opens ${what}`, async () => {
      await note.locator('.md').click({ position: { x: 60, y: 14 } });
      await note.locator('.cm-content').waitFor();
      await page.keyboard.press('Escape');
    });
  }

  // ---- what a website put on the clipboard ----
  const lines = '\n'.repeat(200000);
  const toMarkdown = (html) => page.evaluate(async (html) => (await import('/js/clip.js')).clipboardToMarkdown({ html, text: 'x' }), html);
  let read = '';
  await quick('thousands of empty lines are turned into Markdown at once', async () => { read = await toMarkdown(`<b>Bold</b><pre>a${lines}b${lines}</pre>`); });
  check('…and the right one', read === `**Bold**\n\n\`\`\`\na${lines}b\n\`\`\``, JSON.stringify(read.slice(0, 40)));

  const boxesIn = (end) => page.evaluate(async (text) => (await import('/js/select.js')).boxesIn(text).length, `<!-- box id=a x=1 y=1 w=1${' a="b"'.repeat(30)}${end}\ntext`);
  let boxes = null;
  await quick('a text that is almost that of copied boxes is read at once', async () => { boxes = await boxesIn(' x'); });
  check('…and is none, but the one without a mistake is', boxes === 0 && await boxesIn(' -->') === 1);
});

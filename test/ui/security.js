// What another website, a note or the clipboard could do to the app, in a real browser.
// The same seen from the server is in test/access.test.js and test/api.test.js.
'use strict';
const http = require('node:http');
const { run } = require('../harness');

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const EMBED = `<!doctype html><link rel="stylesheet" href="lib/look.css"><script src="../Shared/data.js"></script>
<body>Embedded <img src="pixel.png">`;
const box = (id, at, text, more = '') => `<!-- box id=${id} x=80 y=${at} w=480${more} -->\n${text}\n\n`;
const eight = (line) => Array.from({ length: 8 }, (_, i) => line(i)).join('\n');
const LONG = 'x'.repeat(40000);

run('security', {
  pages: {
    Embed: box('e', 80, '![[assets/demo.html]]', ' h=300 type=html'),
    Pictures: box('a', 80, 'Start') + box('b', 200, eight((i) => `<img src="/api/events?${i}"> ![](../api/events?${i})`)),
    Sounds: box('a', 80, 'Start') + box('b', 200, eight((i) => `<audio controls src="/api/events?${i}"></audio><video controls><source src="/api/events?${i}"></video>`)),
    Frames: box('a', 80, 'Start') + eight((i) => box(`e${i}`, 200 + i * 200, '![[../api/export]]', ' h=150 type=html')),
    Formulas: box('a', 80, `\\(a\\) and ${'\\(b '.repeat(40000)}`) + box('b', 900, `$$\na\n$$\n\n${'$$b\n\n'.repeat(20000)}`) + box('c', 1800, `\\[a\\] and\n\n${'\\[b\n'.repeat(40000)}`),
    Code: box('a', 80, `\`\`\`ini\nsize = 1\n\`\`\`\n\n\`\`\`ini\n${LONG}\n\`\`\`\n\n\`\`\`java\nint ${LONG};\n\`\`\``),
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
  site.close();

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
  check('…without colours, which other code still has', colours.join() === 'true,false,false', colours.join());

  // ---- what a website put on the clipboard ----
  const lines = '\n'.repeat(200000);
  const toMarkdown = (html) => page.evaluate(async (html) => (await import('/js/clip.js')).clipboardToMarkdown({ html, text: 'x' }), html);
  let read = '';
  await quick('thousands of empty lines are turned into Markdown at once', async () => { read = await toMarkdown(`<b>Bold</b><pre>a${lines}b${lines}</pre>`); });
  check('…and the right one', read === `**Bold**\n\n\`\`\`\na${lines}b\n\`\`\``, JSON.stringify(read.slice(0, 40)));
});

// Shared by the browser tests in test/ui/: a temporary notes folder, the real server, a
// real browser, and the gestures every test needs. Each test file is run on its own:
//   node test/ui/groups.js            (TEST_PORT=4880 to choose the port)
//   SHOTS=/some/folder node test/ui/groups.js   also saves screenshots
'use strict';
const { chromium, devices } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Wait for fn() to be truthy. Returns its value, or false when time is up. */
async function until(fn, ms = 6000) {
  const end = Date.now() + ms;
  for (;;) {
    try { const v = await fn(); if (v) return v; } catch { /* try again */ }
    if (Date.now() > end) return false;
    await sleep(40);
  }
}

/** Resolves if nobody listens on the port. Or the test would click around in somebody else's app. */
const free = (port) => new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.once('error', () => reject(new Error(`port ${port} is in use: choose another one with TEST_PORT`)));
  probe.listen(port, '127.0.0.1', () => probe.close(resolve));
});

/**
 * The tests press the keys of a Mac. On other systems the app listens for Ctrl in place of Cmd,
 * and there the letter pressed with Shift arrives as a capital.
 */
const MAC = process.platform === 'darwin';
function ownKeys(page) {
  for (const name of MAC ? [] : ['press', 'down', 'up']) {
    const send = page.keyboard[name].bind(page.keyboard);
    page.keyboard[name] = (key, ...rest) => send(
      (key.includes('Shift+') ? key.replace(/\b[a-z]$/, (letter) => letter.toUpperCase()) : key).replace(/\bMeta\b/, 'Control'), ...rest,
    );
  }
  return page;
}

/**
 * Opens pages patiently. A computer that is busy, with a virus scanner for example, leaves a new
 * connection without an answer now and then, also one to itself. Then ask again. Anything the
 * server does answer, however wrong, stays as it is.
 */
function patient(page) {
  for (const name of ['goto', 'reload']) {
    const ask = page[name].bind(page);
    page[name] = async (...args) => {
      for (let tries = 1; ; tries += 1) {
        try { return await ask(...args); } catch (err) {
          if (tries === 4 || !/ERR_CONNECTION_TIMED_OUT/.test(err.message)) throw err;
        }
      }
    };
  }
  return page;
}

/**
 * Run one test file.
 * @param {string} name
 * @param {{ pages?: Record<string, string>, files?: Record<string, string|Buffer>, settings?: object, context?: object, args?: string[], env?: object, allow?: RegExp, vault?: string }} options
 *   pages: page id -> file text, written before the server starts; files: other files in the vault;
 *   settings: app settings to start with. Snapping is off unless a test turns it on, so that a
 *   drag moves a box by exactly the distance dragged;
 *   context: Playwright context options (viewport, hasTouch, …devices['iPhone 15']);
 *   allow: console errors this test causes on purpose;
 *   vault: the notes folder, where its name is seen (docs/images/make.js). Usually a new one is made.
 * @param {(t: object) => Promise<void>} fn
 */
async function run(name, options, fn) {
  const { pages = {}, files = {}, settings = {}, context: contextOptions = {}, args = [], env = {}, allow = null } = options;
  const port = Number(process.env.TEST_PORT) || 4790;
  const url = `http://127.0.0.1:${port}/`;
  const vault = options.vault || fs.mkdtempSync(path.join(os.tmpdir(), `canvas-notes-${name}-`));
  const results = [];
  let failed = 0;
  let server = null;
  let browser = null;

  const check = (label, ok, detail = '') => {
    results.push(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok || !detail ? '' : `  -> ${detail}`}`);
    if (!ok) failed += 1;
    return Boolean(ok);
  };
  const write = (id, text) => {
    const file = path.join(vault, `${id}.md`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  const read = (id) => fs.readFileSync(path.join(vault, `${id}.md`), 'utf8');

  async function startServer() {
    await free(port);
    server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), '--vault', vault, '--port', String(port), ...args],
      { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } });
    server.stderr.on('data', (d) => { if (process.env.VERBOSE) process.stderr.write(d); });
    const answers = () => fetch(`${url}healthz`, { signal: AbortSignal.timeout(1000) }).then((r) => r.ok);
    if (!(await until(answers, 20000))) throw new Error('the server did not start');
  }
  async function stopServer() {
    if (!server) return;
    const gone = new Promise((r) => { server.once('exit', r); });
    server.kill();
    await gone;
    server = null;
  }

  const errors = [];
  /** A page in a window of its own (a second device, say). */
  async function newPage(extra = {}) {
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, ...contextOptions, ...extra });
    if (!contextOptions.isMobile) await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
    const page = ownKeys(patient(await context.newPage()));
    page.on('console', (m) => { if (m.type() === 'error' && !allow?.test(`${m.text()} ${m.location().url}`)) errors.push(`${m.text()} [${m.location().url}]`); });
    page.on('pageerror', (e) => errors.push(String(e)));
    return page;
  }

  /** The helpers below act on one page; `t.on(page)` gives the same set for another page. */
  function helpers(page) {
    const boxSel = (id) => `.box[data-id="${id}"]`;
    const h = {
      page,
      boxSel,
      /** Open a page by its id and wait until it is on screen. */
      async open(id) {
        await page.goto(`${url}#/page/${encodeURIComponent(id)}`);
        await page.waitForFunction((id) => document.title.startsWith(id.split('/').pop()), id);
      },
      /** A box's place and size in canvas units, or null. */
      box: (id) => page.evaluate((sel) => {
        const el = document.querySelector(sel);
        return el && { x: parseFloat(el.style.left), y: parseFloat(el.style.top), w: el.offsetWidth, h: el.offsetHeight };
      }, boxSel(id)),
      boxIds: () => page.evaluate(() => [...document.querySelectorAll('.box')].map((b) => b.dataset.id)),
      /** Press at `from`, move to `to` in small steps, release. `hold` runs before the release. */
      async drag(from, to, { modifiers = [], steps = 12, hold = null } = {}) {
        for (const key of modifiers) await page.keyboard.down(key);
        await page.mouse.move(from.x, from.y);
        await page.mouse.down();
        await page.mouse.move(to.x, to.y, { steps });
        if (hold) await hold();
        await page.mouse.up();
        for (const key of modifiers) await page.keyboard.up(key);
      },
      /** Drag a box by its handle, by a distance on screen. */
      async dragBox(id, dx, dy, opts = {}) {
        await page.locator(boxSel(id)).hover();
        const r = await page.locator(`${boxSel(id)} .box-handle`).boundingBox();
        const from = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
        await h.drag(from, { x: from.x + dx, y: from.y + dy }, opts);
      },
      /** The open editor's text and caret position. */
      editorText: () => page.locator('.editor').evaluate((el) => el.value),
      /** Choose an item from the menu that is open. */
      choose: (label) => page.locator('.menu-pop:popover-open button', { hasText: label }).first().click(),
      async boxMenu(id, label) {
        await page.locator(boxSel(id)).hover();
        await page.locator(`${boxSel(id)} .menu-trigger`).click();
        if (label) await h.choose(label);
      },
      async shot(label) {
        if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `${name}-${label}.png`) });
      },
      on: helpers,
    };
    return h;
  }

  try {
    for (const [id, text] of Object.entries(pages)) write(id, text);
    for (const [rel, data] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(vault, rel)), { recursive: true });
      fs.writeFileSync(path.join(vault, rel), data);
    }
    fs.mkdirSync(path.join(vault, '.canvas-notes'), { recursive: true });
    fs.writeFileSync(path.join(vault, '.canvas-notes', 'settings.json'), JSON.stringify({ snap: false, ...settings }));
    await startServer();
    browser = await chromium.launch();
    const page = await newPage();
    await page.goto(url);
    await page.waitForFunction(() => document.title !== 'Canvas Notes' || !document.getElementById('empty').hidden);
    await fn({ ...helpers(page), browser, newPage, vault, url, port, check, until, sleep, read, write, startServer, stopServer, errors });
    check('no errors in the browser console', errors.length === 0, errors.join(' | '));
  } catch (err) {
    check('the test ran to its end', false, err.stack);
  } finally {
    await browser?.close().catch(() => {});
    server?.kill();
    console.log(results.join('\n'));
    console.log(`\n${name}: ${results.length - failed}/${results.length} checks passed. Test notes folder: ${vault}`);
    process.exitCode = failed ? 1 : 0;
  }
}

module.exports = { run, until, sleep, devices, MAC, ownKeys, patient, free };

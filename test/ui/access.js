// The password in a real browser: the sign-in page, signing out, and a session that ends
// while the app is open and something is not saved yet. What the server lets through is
// checked in test/access.test.js; this is about what a person sees, and about what browsers
// do that the server counts on.
'use strict';
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { run, devices } = require('../harness');

const PASSWORD = 'tide pool lantern';
const SERVER = path.join(__dirname, '..', '..', 'server.js');
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

// An embedded file that uses what lies next to it, and tries to read more than it may.
const EMBED = `<!DOCTYPE html><link rel="stylesheet" href="look.css"><p id="styled">embedded</p>
<img id="pic" src="pic.png"><p id="script">no script</p><p id="stolen">nothing</p><script src="run.js"></script>`;
const RUN = `document.getElementById('script').textContent = 'script ran';
const here = location.pathname;
const tries = [
  '/api/pages', '/api/page?name=One', '/files/One.md', '/login/status', 'secret.txt', 'look.css',
  here.replace(/demo\\/.*/, 'One.md'), here.replace(/demo\\/.*/, 'demo/../../One.md'), here.replace(/demo\\/.*/, 'other/mine.html'),
];
Promise.all(tries.map((url) => fetch(url).then((r) => r.text()).then((text) => url + ': ' + text.slice(0, 40), () => '')))
  .then((got) => { document.getElementById('stolen').textContent = got.filter(Boolean).join(' | ') || 'nothing at all'; });`;

const options = {
  pages: {
    One: '<!-- box id=a x=100 y=100 w=300 -->\n# First page\n\n![a picture](assets/demo/pic.png)\n',
    Two: '<!-- box id=b x=100 y=100 w=300 -->\n# Second page\n',
    'Folder/Three': '<!-- box id=c x=100 y=100 w=300 -->\n# Third page\n',
    Embeds: '<!-- box id=d x=100 y=100 w=500 h=300 type=html -->\n![[assets/demo/page.html]]\n',
  },
  files: {
    'assets/demo/page.html': EMBED,
    'assets/demo/look.css': '#styled { color: rgb(1, 2, 3); }',
    'assets/demo/run.js': RUN,
    'assets/demo/pic.png': PIXEL,
    'assets/demo/secret.txt': 'a text file',
    'assets/other/mine.html': 'another embed',
  },
  // A wrong password and an ended session are meant to show up here, and so are the tries of
  // the embedded file and the moment the server is stopped.
  allow: /status of (401|403|404|429)|CORS policy|net::ERR_(FAILED|BLOCKED_BY_RESPONSE|CONNECTION_REFUSED)/,
};

run('access', options, async (t) => {
  const { page, check, until } = t;

  // ---------- helpers ----------
  const command = (args, input) => new Promise((resolve) => {
    const child = spawn(process.execPath, [SERVER, ...args, '--vault', t.vault], { stdio: ['pipe', 'ignore', 'inherit'] });
    child.on('exit', resolve);
    child.stdin.end(input);
  });
  const onSignIn = (p = page) => p.waitForFunction(() => document.title.startsWith('Sign in'));
  const onPage = (name, p = page) => p.waitForFunction((name) => document.title.replace(' · Canvas Notes', '').split('/').pop() === name, name);
  const errorOf = (p = page) => p.locator('#error').innerText();
  const signIn = async (password = PASSWORD, p = page) => {
    await onSignIn(p);
    await p.fill('#password', password);
    await p.keyboard.press('Enter');
  };
  /** Start a note on an empty spot and type into it, without finishing. */
  const write = async (text, p = page, y = 600) => {
    await p.mouse.click(800, y);
    await p.locator('.editor').waitFor();
    await p.keyboard.type(text);
  };
  /** End this browser's session as another device could: with a copy of its cookies. */
  const endSession = async (p = page) => {
    const cookies = (await p.context().cookies(t.url)).map((c) => `${c.name}=${c.value}`).join('; ');
    const res = await fetch(`${t.url}logout`, {
      method: 'POST', headers: { Cookie: cookies, Origin: t.url.slice(0, -1), 'Content-Type': 'application/json' }, body: '{}',
    });
    if (!res.ok) throw new Error(`signing out elsewhere: ${res.status}`);
  };
  const openSettings = (p = page) => p.evaluate(() => document.getElementById('open-settings').click());
  // Any call may be the first to hear that the session is over. These tests say which one, so
  // this window gets no live updates, which would make it look at the list of pages by itself.
  await page.route('**/api/events', (route) => route.abort());
  await page.reload();

  // ---------- without a password, and the moment one is set ----------
  await t.open('One');
  await openSettings();
  await page.waitForLoadState('networkidle').catch(() => {});
  check('without a password there is nothing to sign out of', await page.locator('#sign-out').count() === 0);
  await page.keyboard.press('Escape');
  await t.sleep(300); // a click right after closing a dialog may still count as closing it
  await write('typed before there was a password');
  await until(() => t.read('One').includes('typed before there was a password'));
  await command(['--set-password'], `${PASSWORD}\n`);
  await t.sleep(2100); // the running server looks at most every two seconds
  await page.keyboard.type(', and after');
  await onSignIn();
  check('a first password sends an open window to the sign-in page', page.url().includes('/login?next=%2F#/page/One'), page.url());
  check('where the notes are not', !(await page.content()).includes('First page'));
  await signIn();
  await onPage('One');
  check('signing in leads back, with the text that was not saved',
    await until(() => page.locator('.box', { hasText: 'typed before there was a password, and after' }).count()));
  check('and it is in the file', await until(() => t.read('One').includes('typed before there was a password, and after')), t.read('One'));

  // ---------- the sign-in page ----------
  const phone = { ...devices['iPhone 15'] };
  delete phone.defaultBrowserType;
  for (const [label, theme, context] of [
    ['desktop dark', 'dark', {}], ['desktop light', 'light', {}], ['phone dark', 'dark', phone], ['phone light', 'light', phone],
  ]) {
    fs.writeFileSync(path.join(t.vault, '.canvas-notes', 'settings.json'), JSON.stringify({ theme, snap: false }));
    const p = await t.newPage(context);
    await p.goto(`${t.url}#/page/Folder%2FThree`);
    await onSignIn(p);
    const look = await p.evaluate(() => {
      const card = document.querySelector('.card').getBoundingClientRect();
      const bg = getComputedStyle(document.querySelector('.card')).backgroundColor.match(/\d+/g).map(Number);
      return {
        light: bg[0] > 128, focus: document.activeElement.id,
        fits: card.left >= 0 && card.right <= innerWidth && card.top >= 0 && card.bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth,
        small: [...document.querySelectorAll('#password, #submit')].filter((el) => el.getBoundingClientRect().height < 44).map((el) => el.id),
      };
    });
    check(`${label}: the page has the theme of the app, fits, and is ready to type in`,
      look.light === (theme === 'light') && look.fits && look.focus === 'password' && !look.small.length, JSON.stringify(look));
    await t.on(p).shot(`${label.replace(' ', '-')}-empty`);
    await signIn('not the password', p);
    check(`${label}: a wrong password says so, and the field is ready for another try`,
      await until(async () => await errorOf(p) === 'That password is not right.')
      && await until(() => p.evaluate(() => document.activeElement.id === 'password' && getSelection().toString() !== null && !document.getElementById('submit').disabled)), await errorOf(p));
    await t.on(p).shot(`${label.replace(' ', '-')}-wrong`);
    await signIn(PASSWORD, p);
    check(`${label}: signing in opens the page that was asked for`, Boolean(await onPage('Three', p).catch(() => false)), p.url());
    await p.context().close();
  }

  // A browser that refuses cookies would be sent back and forth for ever.
  const visitor = await t.newPage(phone);
  await visitor.route('**/login', async (route) => {
    if (route.request().method() !== 'POST') { await route.continue(); return; }
    const { url, headers, body } = { url: route.request().url(), headers: await route.request().allHeaders(), body: route.request().postData() };
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: headers.origin }, body });
    await route.fulfill({ status: res.status, contentType: 'application/json', body: await res.text() }); // without the cookie
  });
  await visitor.goto(t.url);
  await signIn(PASSWORD, visitor);
  check('a browser that does not keep the cookie is told so', await until(async () => (await errorOf(visitor)).includes('Allow cookies')) && (await visitor.title()).startsWith('Sign in'), await errorOf(visitor));
  await t.on(visitor).shot('phone-no-cookies');
  await visitor.unroute('**/login');

  // ---------- guessing ----------
  for (let i = 1; i <= 6; i += 1) {
    await signIn(`guess ${i}`, visitor);
    await until(() => visitor.locator('#submit').isEnabled());
  }
  check('after five wrong tries it says how long to wait', /^Too many tries\. Wait \d+ seconds, then try again\.$/.test(await errorOf(visitor)), await errorOf(visitor));
  await signIn(PASSWORD, visitor);
  check('also to the right password', await until(async () => (await errorOf(visitor)).startsWith('Too many tries')) && (await visitor.title()).startsWith('Sign in'));
  await t.on(visitor).shot('phone-wait');
  await visitor.reload();
  check('and for a reload nothing is wrong yet', await visitor.locator('#error').isHidden());
  await visitor.context().close();

  // ---------- already signed in, and more than one tab ----------
  await page.goto(`${t.url}login?next=%2F#/page/Two`);
  check('signed in already: the sign-in page says so', await until(() => page.locator('#signed-in').isVisible()));
  await t.shot('signed-in-already');
  await page.click('#open');
  await onPage('Two');

  // ---------- signing out while the server refuses what is new on a page ----------
  await page.route('**/api/page?*', (route) => (route.request().method() === 'PUT' ? route.fulfill({ status: 403, json: { error: 'That folder is locked.' } }) : route.continue()));
  await write('not for everyone', page, 300);
  await until(() => page.locator('#toast', { hasText: 'That folder is locked.' }).isVisible());
  await page.evaluate(() => { window.location.hash = '#/page/One'; });
  await onPage('One');
  await openSettings();
  await page.click('#sign-out');
  check('signing out tells which page is not saved, and that its changes stay', await until(() => page.locator('#settings', { hasText: '“Two” is not saved yet. Its changes stay in this browser until you sign in here again.' }).isVisible()));
  await t.shot('signing-out-unsaved');
  check('and leaves the choice', await page.locator('#sign-out').innerText() === 'Sign out anyway');
  await page.click('#sign-out');
  await onSignIn();
  await page.unroute('**/api/page?*');
  await signIn();
  check('after the next sign-in they are saved', await until(() => t.read('Two').includes('not for everyone')), t.read('Two'));

  // ---------- signing out ----------
  const second = await page.context().newPage();
  await second.goto(`${t.url}#/page/Folder%2FThree`);
  await onPage('Three', second);
  await write('typed in the other tab', second);
  await page.bringToFront();
  await openSettings();
  await page.locator('#sign-out').waitFor();
  await t.shot('settings');
  const buttons = await page.evaluate(() => ['#sign-out', '#settings .btn.primary'].map((sel) => document.querySelector(sel).getBoundingClientRect().toJSON()));
  check('Settings has a Sign out button, across from Done', buttons[0].right < buttons[1].left && Math.abs(buttons[0].top - buttons[1].top) < 2, JSON.stringify(buttons));
  await t.stopServer();
  await page.click('#sign-out');
  check('it says so when that did not work', await until(() => page.locator('#settings', { hasText: 'Could not sign out. Is Canvas Notes still running?' }).isVisible()));
  await t.shot('could-not-sign-out');
  await page.setViewportSize({ width: 390, height: 800 });
  await t.shot('could-not-sign-out-narrow');
  check('in a narrow window too', await page.evaluate(() => {
    const dialog = document.getElementById('settings');
    return dialog.scrollWidth <= dialog.clientWidth && document.querySelector('#sign-out').getBoundingClientRect().height < 50;
  }));
  await page.setViewportSize({ width: 1400, height: 900 });
  await t.startServer();
  await page.click('#sign-out');
  await onSignIn();
  check('signing out leads to the sign-in page', !page.url().includes('next='), page.url());
  check('where one has to sign in again', await page.locator('#sign-in').isVisible());
  await page.goBack().catch(() => {});
  await t.sleep(300);
  check('and the Back button does not bring the notes back', await until(async () => (await page.title()).startsWith('Sign in') && !(await page.content()).includes('Second page')), await page.title());
  await onSignIn(second);
  check('the other tab is signed out too, and knows where it was', second.url().includes('#/page/Folder'), second.url());
  await signIn(PASSWORD, second);
  await onPage('Three', second);
  check('what was typed there is not lost', await until(() => t.read('Folder/Three').includes('typed in the other tab')));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  check('a sign-in page in another tab goes on by itself', await until(async () => !(await page.title()).startsWith('Sign in')));
  await second.close();

  // ---------- the session ends while the app is open ----------
  const idle = await page.context().newPage(); // this one does get live updates
  await idle.goto(`${t.url}#/page/Folder%2FThree`);
  await onPage('Three', idle);
  await endSession();
  await onSignIn(idle);
  check('a window that nobody touches leaves the notes by itself', !(await idle.content()).includes('Third page') && idle.url().includes('#/page/Folder'), idle.url());
  await signIn(PASSWORD, idle);
  await onPage('Three', idle);
  await idle.close();

  await t.open('Two');
  await write('half a sentence');
  await endSession();
  await page.keyboard.type(' and the rest');
  await onSignIn();
  await signIn();
  await onPage('Two');
  check('a session that ended while typing: the whole text is there', await until(() => t.read('Two').includes('half a sentence and the rest')), t.read('Two'));
  check('once', t.read('Two').split('half a sentence').length === 2);

  // Something in between, such as a proxy, may have a password of its own. Ours is no help there.
  await page.route('**/api/page?*', (route) => (route.request().method() === 'PUT' ? route.fulfill({ status: 401, body: 'who are you?' }) : route.continue()));
  await Promise.all([page.waitForResponse((res) => res.status() === 401), write('stopped on the way', page, 450)]);
  await t.sleep(500);
  check('a 401 from something in between sends nobody to the sign-in page', (await page.title()).startsWith('Two'), await page.title());
  await page.unroute('**/api/page?*');
  check('and what it stopped is saved later', await until(() => t.read('Two').includes('stopped on the way'), 9000), t.read('Two'));
  await page.keyboard.press('Escape');

  await endSession();
  await write('not even sent', page, 700);
  await page.evaluate(() => window.dispatchEvent(new Event('focus'))); // looks at the list of pages
  await onSignIn();
  await signIn();
  await onPage('Two');
  check('also when something else noticed it before the text was sent', await until(() => t.read('Two').includes('not even sent')), t.read('Two'));

  await write('mine, not saved', page, 800);
  await endSession();
  await page.keyboard.type(' yet');
  await onSignIn();
  t.write('Two', '<!-- box id=b x=100 y=100 w=300 -->\n# Second page, as another device left it\n');
  await signIn();
  await onPage('Two');
  check('a page that was changed elsewhere meanwhile gets what was typed here', await until(() => t.read('Two').includes('mine, not saved yet')), t.read('Two'));
  check('and keeps that change', t.read('Two').includes('as another device left it'), t.read('Two'));
  check('in one page, not two', fs.readdirSync(t.vault).filter((name) => name.startsWith('Two')).join() === 'Two.md', fs.readdirSync(t.vault).join());
  await t.shot('changed-elsewhere');

  await page.goto(`${t.url}#/page/Folder%2FThree`);
  await onPage('Three');
  await write('this page is about to go', page, 700);
  await endSession();
  await page.keyboard.type(' away');
  await onSignIn();
  fs.rmSync(path.join(t.vault, 'Folder'), { recursive: true });
  await signIn();
  check('a page that was deleted with its folder is made again', await until(() => t.read('Folder/Three').includes('this page is about to go away')));

  // ---------- too much to keep ----------
  await t.open('One');
  await page.evaluate(() => {
    const { setItem } = Storage.prototype;
    Storage.prototype.setItem = function (...item) {
      if (this === localStorage) throw new DOMException('full', 'QuotaExceededError');
      setItem.apply(this, item);
    };
  });
  await write('too much to keep', page, 750);
  await endSession();
  await page.keyboard.type(' in the browser');
  check('text that cannot be kept: the page stays, and offers to sign in elsewhere',
    await until(() => page.locator('#toast button', { hasText: 'Sign in' }).isVisible(), 9000) && (await page.title()).startsWith('One'), await page.title());
  await t.shot('cannot-keep');
  const [elsewhere] = await Promise.all([page.context().waitForEvent('page'), page.locator('#toast button', { hasText: 'Sign in' }).click()]);
  await signIn(PASSWORD, elsewhere);
  await until(async () => !(await elsewhere.title()).startsWith('Sign in'));
  await elsewhere.close();
  check('and then it saves by itself', await until(() => t.read('One').includes('too much to keep in the browser'), 9000), t.read('One'));
  await page.reload();
  await onPage('One');

  // ---------- pictures and embedded files behind the password ----------
  check('a picture in a note shows', await until(() => page.locator('.box[data-id="a"] img').evaluate((img) => img.complete && img.naturalWidth === 1)));
  await t.open('Embeds');
  const frame = await until(() => page.frames().find((f) => f.url().includes('/embed/')));
  const inFrame = (id) => frame.locator(`#${id}`);
  check('an embedded file loads its script', await until(async () => await inFrame('script').innerText() === 'script ran'));
  check('its stylesheet', await inFrame('styled').evaluate((el) => getComputedStyle(el).color) === 'rgb(1, 2, 3)');
  check('and its picture', await until(() => inFrame('pic').evaluate((img) => img.naturalWidth === 1)));
  check('and can read nothing, not even what lies next to it', await until(async () => await inFrame('stolen').innerText() === 'nothing at all'), await inFrame('stolen').innerText());
  check('nor what another embedded file could load, nor the app around it', await frame.evaluate(() => {
    try { return !parent.document; } catch { return !document.referrer.includes('~t') && origin === 'null'; }
  }));

  // ---------- what the rule for *.ts.net counts on ----------
  // On a hostile network such a name can lead to this computer. Then the browser must not send
  // Sec-Fetch-Site, for that is how the server tells (see guardHost in lib/access.js).
  await command(['--clear-password'], '');
  await t.sleep(2100);
  const rebound = await t.browser.browserType().launch({ args: ['--host-resolver-rules=MAP *.ts.net 127.0.0.1'] });
  try {
    const visitor = await rebound.newPage();
    const answer = await visitor.goto(`http://evil.tail6666.ts.net:${t.port}/`);
    check('a page under a *.ts.net name without https gets nothing', answer.status() === 403 && !(await answer.request().allHeaders())['sec-fetch-site'], String(answer.status()));
    await visitor.goto(`http://evil.tail6666.ts.net:${t.port}/healthz`); // a page of that "site", to try from
    const tries = await visitor.evaluate(async () => {
      const forged = { 'Sec-Fetch-Site': 'same-origin', 'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': location.host };
      const get = (url, init) => fetch(url, init).then((r) => r.status, () => 'refused by the browser');
      return Promise.all([get('/api/pages'), get('/api/pages', { headers: forged }), get('/files/One.md', { headers: forged }),
        get('/api/page?name=One', { method: 'PUT', headers: { ...forged, 'Content-Type': 'application/json' }, body: '{"content":"gone"}' })]);
    });
    check('whatever headers it makes up', tries.every((status) => status === 403), JSON.stringify(tries));
    check('and nothing was changed', t.read('One').includes('First page'));
  } finally { await rebound.close(); }
});

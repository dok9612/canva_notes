// scripts/phone.sh against a pretend `tailscale` command: what it says, and what it runs, in
// every situation. The real command is never started.  node --test test/phone.test.js
'use strict';
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'phone.sh');
const NAME = 'my-mac.tail1234.ts.net';
const skip = process.platform === 'win32' ? 'phone.sh needs a Unix shell' : false;
// The only things the script may ever ask of Tailscale.
const ALLOWED = /^(status --json --peers=false|serve status --json|serve --bg( --https=\d+)? \d+|serve --https=\d+ --set-path=\/ off)$/;

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-notes-phone-sh-'));
// Stand-ins for Canvas Notes, without and with a password: only what the script looks at.
const apps = [false, true].map((password) => http.createServer((req, res) => {
  res.end(req.url === '/healthz' ? 'ok' : JSON.stringify({ password, signedIn: false }));
}));
let port = 0;
let lockedPort = 0;

before(async () => {
  await Promise.all(apps.map((app) => new Promise((r) => app.listen(0, '127.0.0.1', r))));
  [port, lockedPort] = apps.map((app) => app.address().port);
});
after(() => { for (const app of apps) app.close(); fs.rmSync(root, { recursive: true, force: true }); });

// ---------- the pretend tailscale ----------
// It keeps what it shares in state.json and writes down every call. Its answers have the
// shape of Tailscale 1.104's.
function fakeTailscale() {
  const dir = process.env.FAKE;
  const state = JSON.parse(fs.readFileSync(`${dir}/state.json`, 'utf8'));
  const args = process.argv.slice(2);
  const command = args.join(' ');
  fs.appendFileSync(`${dir}/calls.txt`, `${command}\n`);
  const print = (value) => console.log(JSON.stringify(value, null, 2));
  const end = (message, code) => { console.error(message); process.exit(code); };
  if (state.backend === 'none') end('failed to connect to local Tailscale service; is Tailscale running?', 1);

  if (args[0] === 'status') {
    const on = state.backend === 'Running';
    return print({
      Version: '1.104.7', TUN: true, BackendState: state.backend, HaveNodeKey: on, AuthURL: '',
      Self: { ID: 'n1', HostName: 'My "Mac"', DNSName: on ? `${state.name}.` : '', OS: 'macOS', Online: on },
      Health: [], MagicDNSSuffix: 'tail1234.ts.net',
      CurrentTailnet: on ? { Name: 'my tailnet', MagicDNSSuffix: 'tail1234.ts.net', MagicDNSEnabled: state.magicDns } : null,
      CertDomains: on && state.https ? [state.name] : state.noNames, Peer: null,
    });
  }
  const web = (https) => `${state.name}:${https}`;
  if (command === 'serve status --json') {
    const config = {};
    for (const [https, paths] of Object.entries(state.shared)) {
      config.TCP = { ...config.TCP, [https]: { HTTPS: true } };
      const handlers = Object.fromEntries(Object.entries(paths).map(([at, to]) => [at, { Proxy: to }]));
      // Another name of this computer's, which is not the one the phone opens.
      config.Web = { 'other.tail1234.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:1' } } }, ...config.Web, [web(https)]: { Handlers: handlers } };
    }
    if (state.public.length) config.AllowFunnel = Object.fromEntries(state.public.map((https) => [web(https), true]));
    return print(config);
  }
  if (state.denied) end('sending serve config: Access denied: serve config denied', 1);
  const https = /--https=(\d+)/.exec(command)?.[1] || '443';
  if (args[args.length - 1] === 'off') {
    if (!state.shared[https]?.['/']) end('error: failed to remove web serve: handler does not exist', 1);
    delete state.shared[https]['/'];
  } else {
    if (!state.https) {
      console.log('\nServe is not enabled on your tailnet.\nTo enable, visit:\n\n         https://login.tailscale.com/f/serve?node=n1\n');
      if (!state.agrees) process.exit(0); // really: no error, and nothing was done
      state.https = true;
    }
    state.shared[https] = { ...state.shared[https], '/': `http://127.0.0.1:${args[args.length - 1]}` };
    state.public = state.public.filter((p) => p !== https);
  }
  fs.writeFileSync(`${dir}/state.json`, JSON.stringify(state));
}

// Run the script with that command, and a curl that can open the https address.
// `at` is where the command is, `bare` leaves only the tools the script uses on the PATH.
let count = 0;
function phone(args, given = {}, { script = SCRIPT, uname, at = 'bin/tailscale', bare = false } = {}) {
  const dir = path.join(root, String(count += 1));
  const state = { backend: 'Running', name: NAME, magicDns: true, https: true, noNames: null, agrees: false, denied: false, shared: {}, public: [], ...given };
  const program = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
  };
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state));
  fs.writeFileSync(path.join(dir, 'calls.txt'), '');
  fs.writeFileSync(path.join(dir, 'tailscale.js'), `const fs = require('node:fs');\n(${fakeTailscale})();\n`);
  if (at) program(at, `exec "${process.execPath}" "${dir}/tailscale.js" "$@"`);
  program('bin/curl', `case "$*" in *https://*) echo "$*" >> "${dir}/opened.txt"; echo ok ;; *) PATH=/usr/bin:/bin:/usr/local/bin exec curl "$@" ;; esac`);
  if (uname) program('bin/uname', `echo ${uname}`);
  if (bare) {
    for (const tool of ['awk', 'dirname', 'grep', 'head', 'sed', 'uname']) {
      fs.symlinkSync(['/usr/bin', '/bin'].map((d) => `${d}/${tool}`).find(fs.existsSync), path.join(dir, 'bin', tool));
    }
  }
  return new Promise((resolve) => {
    const child = spawn('/bin/sh', [script, ...args], {
      env: { PATH: bare ? `${dir}/bin` : `${dir}/bin:/usr/bin:/bin`, HOME: dir, USER: 'me', FAKE: dir, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (code) => {
      const calls = fs.readFileSync(path.join(dir, 'calls.txt'), 'utf8').trim().split('\n').filter(Boolean);
      for (const call of calls) assert.match(call, ALLOWED);
      const changes = calls.filter((c) => c.startsWith('serve --'));
      resolve({ code, out, changes, ...JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')) });
    });
  });
}
const ours = () => `http://127.0.0.1:${port}`;

describe('scripts/phone.sh', { skip, concurrency: 4 }, () => {
  // ---------- Tailscale is not ready ----------
  test('says where to get Tailscale when it is missing', async () => {
    // Without the places it normally is in, so that a real one is not found either.
    const script = path.join(root, 'phone-without-app.sh');
    fs.writeFileSync(script, fs.readFileSync(SCRIPT, 'utf8').replace('in /Applications "$HOME', 'in "$HOME'));
    const run = await phone([], {}, { script, at: null, bare: true });
    assert.equal(run.code, 1);
    assert.match(run.out, /not installed[\s\S]*https:\/\/tailscale\.com\/download/);
    // The App Store version: the command is only inside the app.
    const inApp = await phone(['status'], {}, { script, at: 'Applications/Tailscale.app/Contents/MacOS/Tailscale', bare: true });
    assert.equal(inApp.code, 0, inApp.out);
    assert.match(inApp.out, /running, this computer is my-mac/);
  });

  for (const [backend, words] of Object.entries({
    none: /installed, but it is not running/, Stopped: /switched off/, NeedsLogin: /not signed in/,
    NeedsMachineAuth: /approved/, Starting: /still starting/,
  })) {
    test(`changes nothing when Tailscale is "${backend}"`, async () => {
      for (const uname of ['Darwin', 'Linux']) {
        const run = await phone(['--yes'], { backend }, { uname });
        assert.equal(run.code, 1);
        assert.match(run.out, words);
        assert.equal(/sudo/.test(run.out), uname === 'Linux' && /none|Stopped|NeedsLogin/.test(backend), run.out);
        assert.deepEqual(run.changes, []);
      }
    });
  }

  test('says where to switch on MagicDNS', async () => {
    const run = await phone(['--yes'], { magicDns: false });
    assert.equal(run.code, 1);
    assert.match(run.out, /MagicDNS[\s\S]*admin\/dns/);
    assert.deepEqual(run.changes, []);
  });

  test('needs the app to answer first', async () => {
    const run = await phone(['--yes', '--port', '9']);
    assert.equal(run.code, 1);
    assert.match(run.out, /does not answer on port 9 /);
    assert.deepEqual(run.changes, []);
  });

  // ---------- on ----------
  test('says what it will do, and does it only after a yes', async () => {
    const asked = await phone([]);
    assert.equal(asked.code, 1);
    assert.match(asked.out, new RegExp(`https://${NAME}/[\\s\\S]*serve --bg ${port}[\\s\\S]*Nothing was changed`));
    assert.deepEqual(asked.changes, []);

    const run = await phone(['--yes']);
    assert.equal(run.code, 0, run.out);
    assert.deepEqual(run.changes, [`serve --bg ${port}`]);
    assert.match(run.out, new RegExp(`It works\\.[\\s\\S]*Open this address on your phone:\\s+https://${NAME}/\n`));
    assert.match(run.out, /does not ask for a password/);
  });

  test('does not mention the password when there is one', async () => {
    const run = await phone(['--yes', '--port', String(lockedPort)]);
    const status = await phone(['status', '--port', String(lockedPort)]);
    assert.equal(run.code, 0, run.out);
    assert.doesNotMatch(run.out, /password/);
    assert.match(status.out, /password on/);
  });

  test('shows the address again when it is on already, on any port', async () => {
    for (const [https, address] of [['443', `https://${NAME}/`], ['8443', `https://${NAME}:8443/`]]) {
      const run = await phone([], { shared: { [https]: { '/': ours() } } });
      assert.equal(run.code, 0, run.out);
      assert.ok(run.out.includes(`already on`) && run.out.includes(`    ${address}\n`), run.out);
      assert.deepEqual(run.changes, []);
    }
    const byHand = await phone([], { shared: { 443: { '/': ours().replace('127.0.0.1', 'localhost') } } });
    assert.match(byHand.out, /already on/);
  });

  test('never takes an address away from something else', async () => {
    const shared = { 443: { '/': 'http://127.0.0.1:3000' } };
    const refused = await phone(['--yes'], { shared });
    assert.equal(refused.code, 1);
    assert.match(refused.out, /Something else[\s\S]*http:\/\/127\.0\.0\.1:3000[\s\S]*--https 8443[\s\S]*off --port 3000/);
    assert.deepEqual(refused.changes, []);
    const folder = await phone(['--yes'], { shared: { 443: { '/': '/srv/www' } } });
    assert.equal(folder.code, 1);
    assert.doesNotMatch(folder.out, /old address/);

    const other = await phone(['--https=8443', '--yes'], { shared });
    assert.equal(other.code, 0, other.out);
    assert.deepEqual(other.changes, [`serve --bg --https=8443 ${port}`]);
    assert.deepEqual(other.shared, { ...shared, 8443: { '/': ours() } });
    assert.ok(other.out.includes(`https://${NAME}:8443/`));
  });

  test('explains what to do while HTTPS is off', async () => {
    for (const noNames of [null, []]) {
      const off = await phone(['--yes'], { https: false, noNames });
      assert.equal(off.code, 1);
      assert.match(off.out, /Tailscale will show a link[\s\S]*login\.tailscale\.com[\s\S]*It is not on[\s\S]*Enable HTTPS/);
    }
    const agreed = await phone(['--yes'], { https: false, agrees: true });
    assert.equal(agreed.code, 0, agreed.out);
    assert.match(agreed.out, /It works/);
  });

  test('explains "access denied" on Linux', async () => {
    const run = await phone(['--yes'], { denied: true }, { uname: 'Linux' });
    assert.equal(run.code, 1);
    assert.match(run.out, /Access denied[\s\S]*sudo tailscale set --operator=\$USER/);
  });

  test('closes an address that Funnel had opened to the internet', async () => {
    const given = { shared: { 443: { '/': ours() } }, public: ['443'] };
    assert.match((await phone(['status'], given)).out, /open to the whole internet/);
    const run = await phone(['--yes'], given);
    assert.equal(run.code, 0, run.out);
    assert.match(run.out, /open to the whole internet now/);
    assert.deepEqual(run.public, []);
    const denied = await phone(['--yes'], { ...given, denied: true });
    assert.equal(denied.code, 1);
    assert.match(denied.out, /still open to the whole internet/);
    assert.doesNotMatch(denied.out, /It is on/);
  });

  // ---------- status and off ----------
  test('shows the status', async () => {
    const off = await phone(['status'], { shared: { 443: { '/': 'http://127.0.0.1:3000' } } });
    assert.equal(off.code, 0);
    assert.match(off.out, /running on port \d+, password off\n.*On the phone: {2}off/);
    const on = await phone(['status'], { shared: { 443: { '/': ours() } } });
    assert.match(on.out, new RegExp(`On the phone: {2}https://${NAME}/`));
    const gone = await phone(['status', '--port', '9']);
    assert.match(gone.out, /no answer on port 9/);
  });

  test('turns off only its own address', async () => {
    const run = await phone(['off'], { shared: { 443: { '/': 'http://127.0.0.1:3000' }, 8443: { '/': ours(), '/other': 'http://127.0.0.1:3001' } } });
    assert.equal(run.code, 0, run.out);
    assert.deepEqual(run.changes, ['serve --https=8443 --set-path=/ off']);
    assert.deepEqual(run.shared, { 443: { '/': 'http://127.0.0.1:3000' }, 8443: { '/other': 'http://127.0.0.1:3001' } });
    assert.match(run.out, /It is off/);

    const nothing = await phone(['off'], { shared: { 443: { '/': 'http://127.0.0.1:3000' } } });
    assert.equal(nothing.code, 0);
    assert.match(nothing.out, /It was not on/);
    assert.deepEqual(nothing.changes, []);

    const both = { 443: { '/': ours() }, 8443: { '/': ours() } };
    assert.deepEqual((await phone(['off', '--https', '8443'], { shared: both })).changes, ['serve --https=8443 --set-path=/ off']);
    assert.equal((await phone(['off'], { shared: both })).changes.length, 2);

    const denied = await phone(['off'], { shared: { 443: { '/': ours() } }, denied: true });
    assert.equal(denied.code, 1);
    assert.match(denied.out, /It is still on/);
  });

  test('refuses options it does not know', async () => {
    for (const args of [['of'], ['--port', 'x'], ['--https']]) {
      const run = await phone(args);
      assert.equal(run.code, 1);
      assert.match(run.out, /There is no option|needs a number/);
      assert.deepEqual(run.changes, []);
    }
    assert.match((await phone(['--help'])).out, /scripts\/phone\.sh off +turn it off again/);
  });
});

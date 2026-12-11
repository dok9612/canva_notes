// Access tests for Canvas Notes: who can reach it, under which names, and what a
// password changes. They run the real server on throwaway notes folders, and speak to it
// the way a browser, a proxy or an attacker would. No dependencies:
//   node --test test/access.test.js        (TEST_PORT=4840 to choose the first port)
// Nothing here listens beyond this computer, also where a test asks for 0.0.0.0.
'use strict';
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const FIRST_PORT = Number(process.env.TEST_PORT) || 4840;
const ROOT = path.join(__dirname, '..');
const SERVER = path.join(ROOT, 'server.js');
const PASSWORD = 'correct horse battery';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(fn, ms = 6000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await Promise.resolve().then(fn).catch(() => false);
    if (v) return v;
    if (Date.now() > end) return false;
    await sleep(30);
  }
}

// ---------- the server under test ----------
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-notes-access-'));
// Loaded into each server first: a clock the tests can move (so a lock or a month passes
// at once), and "everywhere" means this computer, so no firewall asks about a test.
const PRELOAD = path.join(home, 'preload.js');
fs.writeFileSync(PRELOAD, `
const fs = require('node:fs');
const net = require('node:net');
const now = Date.now.bind(Date);
Date.now = () => { let by = 0; try { by = Number(fs.readFileSync(process.env.TEST_CLOCK, 'utf8')) || 0; } catch {} return now() + by; };
const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function (port, host, ...rest) { return listen.call(this, port, host === '0.0.0.0' ? '127.0.0.1' : host, ...rest); };
`);

const ports = Array.from({ length: 10 }, (_, i) => FIRST_PORT + i);
const running = new Set();
let count = 0;

// Nothing of the person running the tests gets through: not their notes folder, not their settings.
const cleanEnv = (env) => ({ PATH: process.env.PATH, HOME: home, TMPDIR: os.tmpdir(), ...env });

function newVault() {
  const vault = path.join(home, `vault ${count += 1}`);
  fs.mkdirSync(path.join(vault, 'Box'), { recursive: true });
  fs.mkdirSync(path.join(vault, 'assets'));
  fs.writeFileSync(path.join(vault, 'Secret.md'), '<!-- box id=a x=80 y=120 w=480 -->\nthe secret note\n');
  return vault;
}

/** Run server.js and wait until it listens. With a test's `t`, it is stopped when that test ends. */
async function start(t, { args = [], env = {}, vault = newVault(), port = ports.shift(), host = '127.0.0.1', strict = true } = {}) {
  const clock = path.join(home, `clock ${count += 1}`);
  const child = spawn(process.execPath, ['--require', PRELOAD, SERVER, '--vault', vault, '--port', String(port), ...(strict ? ['--strict-port'] : []), ...args],
    { stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv({ TEST_CLOCK: clock, ...env }) });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const gone = new Promise((resolve) => { child.once('exit', (code, signal) => resolve({ code, signal })); });
  const s = {
    vault, port, child, gone, host,
    out: () => out,
    /** Let this many milliseconds pass on the server's clock. */
    advance(ms) { fs.writeFileSync(clock, String((Number(fs.existsSync(clock) && fs.readFileSync(clock, 'utf8')) || 0) + ms)); },
    file: (...rel) => path.join(vault, ...rel),
    read: (...rel) => fs.readFileSync(path.join(vault, ...rel), 'utf8'),
    async stop() {
      if (!running.delete(s)) return;
      child.kill('SIGKILL');
      await gone;
      ports.push(s.port);
    },
    ask: (method, where, options) => ask(s, method, where, options),
    page: (where, options) => ask(s, 'GET', where, { ...options, headers: { ...PAGE_VIEW, ...options?.headers } }),
    api: (method, where, body, options) => ask(s, method, where, { ...options, body, headers: { ...ownPage(s), ...options?.headers } }),
  };
  running.add(s);
  t?.after(() => s.stop());
  const up = await until(() => {
    if (child.exitCode !== null) throw new Error('gone');
    return /Press Ctrl\+C to stop/.test(out);
  }, 10000);
  if (!up) { await s.stop(); throw new Error(`the server did not start: ${out}`); }
  s.port = Number(/running at http:\/\/\S+:(\d+)\//.exec(out)[1]);
  return s;
}

/** `node server.js <args>` as a command: what it printed and its exit code. */
function command(args, { input = '', env = {} } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SERVER, ...args], { env: cleanEnv(env) });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (code) => resolve({ code, out }));
    child.stdin.end(input);
  });
}
const setPassword = (vault, password) => command(['--set-password', '--vault', vault], { input: `${password}\n` });

after(async () => {
  for (const s of [...running]) await s.stop();
  fs.rmSync(home, { recursive: true, force: true });
});

// ---------- speaking to it ----------
// What a browser sends when someone opens an address.
const PAGE_VIEW = { Accept: 'text/html,application/xhtml+xml', 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };
// What it sends for the app's own calls.
const ownPage = (s) => ({ Origin: `http://127.0.0.1:${s.port}`, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' });
// What `tailscale serve` (or any proxy that adds https) passes on for the app's own calls.
const overHttps = (name, from = '100.101.102.103') => ({
  Host: name, Origin: `https://${name}`, 'Sec-Fetch-Site': 'same-origin',
  'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': name, 'X-Forwarded-For': from,
});

/** One request, on a connection of its own. A header set to null is left out. */
function ask(s, method, where, { headers = {}, body, cookie } = {}) {
  const all = { Host: `127.0.0.1:${s.port}`, ...headers };
  if (cookie) all.Cookie = String(cookie);
  let data;
  if (Buffer.isBuffer(body) || typeof body === 'string') data = body;
  else if (body !== undefined) { data = JSON.stringify(body); all['Content-Type'] ??= 'application/json'; }
  if (data !== undefined) all['Content-Length'] = Buffer.byteLength(data);
  for (const key of Object.keys(all)) if (all[key] === null) delete all[key];
  return new Promise((resolve, reject) => {
    const req = http.request({ host: s.host, port: s.port, method, path: where, headers: all, setHost: false, agent: false }, (res) => {
      const type = res.headers['content-type'] || '';
      const answer = { status: res.statusCode, headers: res.headers, text: '', json: null };
      if (type.startsWith('text/event-stream')) { resolve(answer); req.destroy(); return; }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        answer.text = Buffer.concat(chunks).toString('utf8');
        try { answer.json = JSON.parse(answer.text); } catch { /* not JSON */ }
        resolve(answer);
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(data);
  });
}

/** Send exact bytes, for requests no HTTP library would make. */
function raw(s, text) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(s.port, s.host, () => socket.write(text));
    let out = '';
    socket.on('data', (d) => { out += d; });
    socket.on('end', () => resolve(out));
    socket.on('error', reject);
    setTimeout(() => socket.destroy(), 3000).unref();
    socket.on('close', () => resolve(out));
  });
}

/** The cookies a browser would hold after these answers. */
class Jar {
  constructor() { this.held = new Map(); }

  take(answer) {
    for (const line of answer.headers['set-cookie'] || []) {
      const [pair, ...attrs] = line.split(';').map((x) => x.trim());
      const at = pair.indexOf('=');
      const age = attrs.map((a) => /^max-age=(-?\d+)$/i.exec(a)).find(Boolean);
      if (age && Number(age[1]) <= 0) this.held.delete(pair.slice(0, at));
      else this.held.set(pair.slice(0, at), pair.slice(at + 1));
    }
    return this;
  }

  toString() { return [...this.held].map(([k, v]) => `${k}=${v}`).join('; '); }
}

const signIn = (s, password, options) => s.api('POST', '/login', { password }, options);
/** Sign in and return the cookies, as a jar. */
async function signedIn(s, options) {
  const r = await signIn(s, PASSWORD, options);
  assert.equal(r.status, 200, r.text);
  return new Jar().take(r);
}
const opens = async (s, cookie, headers) => (await s.api('GET', '/api/page?name=Secret', undefined, { cookie, headers })).status;

// Every file in a notes folder with its contents, to prove nothing changed.
function snapshot(dir, out = {}, rel = '') {
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const name = path.join(rel, e.name);
    if (e.isDirectory()) { out[`${name}/`] = ''; snapshot(dir, out, name); } else out[name] = fs.readFileSync(path.join(dir, name), 'utf8');
  }
  return out;
}

// ---------------------------------------------------------------------------
describe('Host names', () => {
  const refused = [
    'evil.com', 'evil.com:4840', 'evil.ts.net.evil.com', 'notts.net', 'ts.net', 'ts.net.evil.com', 'localhost.evil.com',
    '127.0.0.1.evil.com', '127.0.0.1.nip.io', 'my-mac.local', 'notes', 'notes.example.com',
    // An address has to be written the plain way, which is how browsers send it.
    '127.1', '2130706433', '0x7f000001', '[::1', '::1', '[evil.com]', '[::1].evil.com',
    'localhost@evil.com', 'evil.com#localhost', 'localhost evil.com', 'localhost:', 'localhost:99999999', '%6cocalhost', `${'a'.repeat(300)}.com`,
  ];
  const accepted = (port) => [
    `localhost:${port}`, 'localhost', `LOCALHOST:${port}`, `127.0.0.1:${port}`, '127.0.0.1',
    '192.168.1.20:4747', '10.0.0.5', '100.101.102.103:4747', `[::1]:${port}`, '[::1]', '[fd7a:115c:a1e0::ab12:4843]:4747',
  ];

  test('this computer and plain addresses are answered, other names are not', async (t) => {
    const s = await start(t);
    for (const Host of accepted(s.port)) {
      assert.equal((await s.ask('GET', '/api/page?name=Secret', { headers: { Host } })).status, 200, Host);
      assert.equal((await s.page('/', { headers: { Host } })).status, 200, Host);
    }
    for (const Host of refused) {
      for (const where of ['/', '/api/page?name=Secret', '/api/pages', '/files/Secret.md', '/embed/assets/x.html', '/login', '/login/status', '/js/app.js']) {
        const r = await s.page(where, { headers: { Host } });
        assert.equal(r.status, 403, `${Host} ${where}`);
        assert.ok(!r.text.includes('secret note'), Host);
      }
    }
    await s.stop();
  });

  test('the refusal says how to allow a name, and repeats nothing unsafe', async (t) => {
    const s = await start(t);
    const r = await s.ask('GET', '/', { headers: { Host: 'notes.example.com' } });
    assert.match(r.json.error, /notes\.example\.com.*--allow-host.*ALLOWED_HOSTS/);
    const odd = await s.ask('GET', '/', { headers: { Host: 'a<script>"&.com' } });
    assert.equal(odd.status, 403);
    assert.ok(!/[<>&]/.test(odd.json.error), odd.json.error);
    await s.stop();
  });

  test('a port other than its own is fine in a Host (a published container port), not as an origin', async (t) => {
    const s = await start(t);
    const Host = 'localhost:9999';
    assert.equal((await s.ask('GET', '/api/page?name=Secret', { headers: { Host } })).status, 200);
    assert.equal((await s.ask('GET', '/api/page?name=Secret', { headers: { Host, Origin: 'http://localhost:9999' } })).status, 200);
    // A page served by another program on this computer is another site.
    assert.equal((await s.ask('GET', '/api/page?name=Secret', { headers: { Host: `localhost:${s.port}`, Origin: 'http://localhost:9999' } })).status, 403);
    await s.stop();
  });

  test('a request with no Host is refused', async (t) => {
    const s = await start(t);
    assert.match(await raw(s, 'GET /api/pages HTTP/1.1\r\nConnection: close\r\n\r\n'), /^HTTP\/1\.1 400 /);
    const old = await raw(s, 'GET /api/pages HTTP/1.0\r\n\r\n');
    assert.match(old, /^HTTP\/1\.1 403 /);
    assert.ok(!old.includes('Secret'));
    // The address in the request line does not count as a Host.
    const absolute = await raw(s, `GET http://localhost:${s.port}/api/pages HTTP/1.1\r\nHost: evil.com\r\nConnection: close\r\n\r\n`);
    assert.match(absolute, /^HTTP\/1\.1 403 /);
    await s.stop();
  });

  test('names given with --allow-host or ALLOWED_HOSTS are answered, with and without a wildcard', async (t) => {
    const s = await start(t, {
      args: ['--allow-host', 'notes.example.com', '--allow-host=*.lan.example'],
      env: { ALLOWED_HOSTS: ' https://Wiki.Example.com:8443/notes , *.home.arpa,bad/name?, *' },
    });
    const ok = ['notes.example.com', 'notes.example.com:8080', 'NOTES.example.com', 'a.lan.example', 'b.a.lan.example', 'wiki.example.com', 'mac.home.arpa'];
    const no = ['example.com', 'x.notes.example.com', 'notes.example.com.evil.com', 'lan.example', 'evillan.example', 'home.arpa', 'evilhome.arpa', 'evil.com'];
    for (const Host of ok) assert.equal((await s.ask('GET', '/api/page?name=Secret', { headers: { Host } })).status, 200, Host);
    for (const Host of no) assert.equal((await s.ask('GET', '/api/page?name=Secret', { headers: { Host } })).status, 403, Host);
    // A pattern that is not a name is pointed out rather than quietly dropped.
    assert.match(s.out(), /Ignored "\*"/);
    await s.stop();
  });

  test('*.ts.net can be switched off', async (t) => {
    for (const off of [{ args: ['--no-tailscale'] }, { env: { ALLOW_TAILSCALE: '0' } }, { env: { ALLOW_TAILSCALE: 'false' } }]) {
      const s = await start(t, off);
      assert.equal((await s.ask('GET', '/api/pages', { headers: overHttps('my-mac.tail1234.ts.net') })).status, 403, JSON.stringify(off));
      await s.stop();
    }
  });
});

// ---------------------------------------------------------------------------
describe('other websites', () => {
  let s;
  before(async () => { s = await start(null); });
  after(() => s.stop());

  // Every API route there is, read from the source, so a new one is covered by itself.
  const routes = [...new Set(['server.js', 'lib/access.js', 'lib/transfer.js'].flatMap((file) => {
    const source = fs.existsSync(path.join(ROOT, file)) ? fs.readFileSync(path.join(ROOT, file), 'utf8') : '';
    return [...source.matchAll(/(GET|PUT|POST|DELETE|PATCH) +(\/api\/[a-z/]+[a-z])/g)].map((m) => `${m[1]} ${m[2]}`);
  }))].map((route) => route.split(' '));
  const query = (where) => `${where}?name=Secret&q=secret&page=Secret&id=x`;
  const bodyFor = (method, where) => (method === 'GET' || method === 'DELETE' ? undefined
    : { name: 'Secret', from: 'Secret', to: 'Taken', folder: 'Box', content: 'taken over', order: ['Secret'], id: 'x', theme: 'light', where });

  test('the list of routes is complete enough to mean something', () => {
    const list = routes.map((r) => r.join(' '));
    for (const route of ['GET /api/pages', 'GET /api/page', 'PUT /api/page', 'DELETE /api/page', 'POST /api/asset', 'GET /api/search', 'GET /api/events', 'GET /api/settings']) {
      assert.ok(list.includes(route), route);
    }
    assert.ok(list.length >= 20, String(list.length));
  });

  const strangers = {
    'another site': { Origin: 'https://evil.com', 'Sec-Fetch-Site': 'cross-site' },
    'another site, in a browser without Sec-Fetch-Site': { Origin: 'https://evil.com' },
    'a read another site makes without CORS (an <img>, a <script>)': { 'Sec-Fetch-Site': 'cross-site' },
    'a sibling name': { Origin: 'http://evil.localhost', 'Sec-Fetch-Site': 'same-site' },
    'another program on this computer': { Origin: 'http://127.0.0.1:3000', 'Sec-Fetch-Site': 'same-site' },
    'a sibling name, without CORS': { 'Sec-Fetch-Site': 'same-site' },
    'an embedded file (a sandbox)': { Origin: 'null', 'Sec-Fetch-Site': 'cross-site' },
    'an embedded file, in a browser without Sec-Fetch-Site': { Origin: 'null' },
    'a page that says its origin is ours but is not': { Origin: () => `http://127.0.0.1:${s.port}`, 'Sec-Fetch-Site': 'cross-site' },
    'an origin that only starts like ours': { Origin: () => `http://127.0.0.1:${s.port}.evil.com` },
    'an empty origin': { Origin: '' },
  };
  for (const [who, headers] of Object.entries(strangers)) {
    test(`no API route answers ${who}`, async () => {
      const before = snapshot(s.vault);
      const sent = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, typeof v === 'function' ? v() : v]));
      for (const [method, where] of routes) {
        // As JSON, and as the plain-text body a cross-site form can send without asking first.
        for (const type of ['application/json', 'text/plain']) {
          const r = await s.ask(method, query(where), { headers: { ...sent, 'Content-Type': type }, body: bodyFor(method, where) });
          assert.equal(r.status, 403, `${method} ${where} (${type}) -> ${r.status}`);
          assert.ok(!r.text.toLowerCase().includes('secret'), `${method} ${where}`);
          assert.equal(r.headers['access-control-allow-origin'], undefined);
        }
      }
      assert.deepEqual(snapshot(s.vault), before);
    });
  }

  test('a change with nothing to say where it comes from is refused', async () => {
    const r = await s.ask('PUT', '/api/page?name=Secret', { body: { content: 'x' } });
    assert.equal(r.status, 403);
    assert.match(s.read('Secret.md'), /the secret note/);
  });

  test('a CORS question gets no permission', async () => {
    for (const where of ['/api/pages', '/api/page?name=Secret', '/login']) {
      const r = await s.ask('OPTIONS', where, { headers: { Origin: 'https://evil.com', 'Access-Control-Request-Method': 'PUT', 'Access-Control-Request-Headers': 'content-type' } });
      assert.ok(r.status >= 400, `${where} ${r.status}`);
      assert.deepEqual(Object.keys(r.headers).filter((h) => h.startsWith('access-control')), []);
    }
  });

  test('the app itself gets through, and so does a tool on this computer that only reads', async () => {
    assert.equal((await s.api('GET', '/api/page?name=Secret')).status, 200);
    assert.equal((await s.api('PUT', '/api/page?name=Secret', { content: 'the secret note, again' })).status, 200);
    // The menu-bar helper, curl: no Origin and no Sec-Fetch-Site.
    const helper = await s.ask('GET', '/api/settings');
    assert.equal(helper.status, 200);
    assert.ok(helper.json.theme);
  });
});

// ---------------------------------------------------------------------------
describe('behind a proxy that adds https', () => {
  const NAME = 'my-mac.tail1234.ts.net';

  test('the app works at https://<name>.ts.net without any setting', async (t) => {
    const s = await start(t);
    const headers = overHttps(NAME);
    assert.equal((await s.ask('GET', '/api/page?name=Secret', { headers })).status, 200);
    const saved = await s.ask('PUT', '/api/page?name=Secret', { headers, body: { content: 'from the phone' } });
    assert.equal(saved.status, 200);
    assert.equal(s.read('Secret.md'), 'from the phone');
    assert.equal((await s.page('/', { headers: { Host: NAME, 'X-Forwarded-Proto': 'https' } })).status, 200);
    await s.stop();
  });

  test('another site is still another site there', async (t) => {
    const s = await start(t);
    const bad = [
      { Origin: 'https://evil.tail1234.ts.net', 'Sec-Fetch-Site': 'cross-site' },
      { Origin: 'https://evil.tail1234.ts.net', 'Sec-Fetch-Site': undefined },
      { Origin: `https://${NAME}:8443`, 'Sec-Fetch-Site': 'same-site' },
      { Origin: `http://${NAME}`, 'Sec-Fetch-Site': 'cross-site' },
      { Origin: 'null', 'Sec-Fetch-Site': 'cross-site' },
    ];
    for (const extra of bad) {
      const headers = { ...overHttps(NAME), ...extra };
      if (headers['Sec-Fetch-Site'] === undefined) headers['Sec-Fetch-Site'] = null;
      const r = await s.ask('PUT', '/api/page?name=Secret', { headers, body: { content: 'x' } });
      assert.equal(r.status, 403, JSON.stringify(extra));
    }
    assert.match(s.read('Secret.md'), /the secret note/);
    await s.stop();
  });
});

// ---------------------------------------------------------------------------
describe('the password', () => {
  test('--set-password keeps only a salted hash, readable by the owner alone', async () => {
    const vault = newVault();
    const r = await setPassword(vault, PASSWORD);
    assert.equal(r.code, 0, r.out);
    assert.ok(!r.out.includes(PASSWORD));
    const file = path.join(vault, '.canvas-notes', 'server.json');
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(!text.includes(PASSWORD));
    assert.equal(JSON.parse(text).password.algo, 'scrypt');
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ['server.json']);
    // The same password twice gives a different hash (a salt of its own).
    await setPassword(vault, PASSWORD);
    assert.notEqual(fs.readFileSync(file, 'utf8'), text);
  });

  test('--set-password refuses a short one and changes nothing', async () => {
    const vault = newVault();
    const r = await setPassword(vault, 'short');
    assert.equal(r.code, 1);
    assert.match(r.out, /at least 8 characters/);
    assert.ok(!fs.existsSync(path.join(vault, '.canvas-notes', 'server.json')));
  });

  for (const [how, options] of Object.entries({
    'NOTES_PASSWORD': { env: { NOTES_PASSWORD: PASSWORD } },
    '--password': { args: ['--password', PASSWORD] },
    '--set-password': { saved: true },
  })) {
    test(`${how}: pages go to the sign-in page, the API answers 401, and the password opens both`, async (t) => {
      const vault = newVault();
      if (options.saved) await setPassword(vault, PASSWORD);
      const s = await start(t, { vault, ...options });
      assert.match(s.out(), /Password: on/);
      assert.ok(!s.out().includes(PASSWORD));

      let r = await s.page('/');
      assert.equal(r.status, 302);
      assert.equal(r.headers.location, '/login?next=%2F');
      r = await s.page('/files/Secret.md?x=1');
      assert.equal(r.status, 302);
      assert.equal(r.headers.location, '/login?next=%2Ffiles%2FSecret.md%3Fx%3D1');
      for (const where of ['/api/pages', '/api/page?name=Secret', '/api/events', '/api/search?q=secret', '/api/trash']) {
        r = await s.api('GET', where);
        assert.equal(r.status, 401, where);
        assert.deepEqual(r.json, { error: 'Please sign in.', login: '/login' });
      }
      r = await s.api('PUT', '/api/page?name=Secret', { content: 'x' });
      assert.equal(r.status, 401);
      for (const where of ['/js/app.js', '/app.css', '/files/Secret.md', '/embed/assets/welcome-demo.html']) {
        r = await s.ask('GET', where, { headers: { 'Sec-Fetch-Dest': 'script' } });
        assert.equal(r.status, 401, where);
      }
      assert.match(s.read('Secret.md'), /the secret note/);

      r = await s.page('/login');
      assert.equal(r.status, 200);
      assert.match(r.text, /Enter the password/);

      const jar = await signedIn(s);
      assert.equal(await opens(s, jar), 200);
      assert.equal((await s.page('/', { cookie: jar })).status, 200);
      assert.equal((await s.ask('GET', '/files/Secret.md', { cookie: jar })).status, 200);
      await s.stop();
    });
  }

  test('a password set while it runs takes effect by itself, a new one ends old sessions, and so does switching it off', async (t) => {
    const s = await start(t);
    assert.match(s.out(), /Password: off/);
    assert.equal(await opens(s), 200);
    await setPassword(s.vault, PASSWORD);
    assert.ok(await until(async () => await opens(s) === 401), 'the new password is asked for');
    const jar = await signedIn(s);
    assert.equal(await opens(s, jar), 200);

    await setPassword(s.vault, 'another password');
    assert.ok(await until(async () => await opens(s, jar) === 401), 'the old session has ended');
    assert.equal((await signIn(s, PASSWORD)).status, 401);
    assert.equal((await signIn(s, 'another password')).status, 200);

    const off = await command(['--clear-password', '--vault', s.vault]);
    assert.equal(off.code, 0, off.out);
    assert.ok(await until(async () => await opens(s) === 200), 'no password is asked for any more');
    assert.equal((await s.page('/login')).headers.location, '/');
    await s.stop();
  });

  test('a damaged password file locks everyone out rather than letting everyone in', async (t) => {
    const s = await start(t);
    fs.mkdirSync(s.file('.canvas-notes'), { recursive: true });
    for (const bad of ['{ not json', '[]', '{"password":"plain text"}', '{"password":{"algo":"scrypt","N":1,"r":8,"p":1,"salt":"00","hash":"00"}}', '{"password":false}']) {
      fs.writeFileSync(s.file('.canvas-notes', 'server.json'), bad);
      s.advance(5000);
      assert.equal(await opens(s), 401, bad);
      assert.equal((await signIn(s, 'plain text')).status, 401, bad);
      fs.writeFileSync(s.file('.canvas-notes', 'server.json'), '{"password":null}');
      s.advance(5000);
      assert.equal(await opens(s), 200, bad);
    }
    await s.stop();
  });
});

// ---------------------------------------------------------------------------
describe('signing in', () => {
  let s;
  before(async () => { s = await start(null, { env: { NOTES_PASSWORD: PASSWORD } }); });
  after(() => s.stop());

  test('a wrong password is refused and sets no cookie', async () => {
    for (const wrong of ['nope', '', null, 12, ['x'], { $ne: 1 }, `${PASSWORD} `, PASSWORD.toUpperCase()]) {
      const r = await signIn(s, wrong);
      assert.equal(r.status, 401, JSON.stringify(wrong));
      assert.equal(r.headers['set-cookie'], undefined);
      s.advance(60 * 60 * 1000);
    }
    const garbage = await s.api('POST', '/login', '{ nonsense', { headers: { 'Content-Type': 'application/json' } });
    assert.equal(garbage.status, 400);
  });

  test('it works without script too, as a plain form', async () => {
    const headers = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'text/html' };
    let r = await s.api('POST', '/login', `password=nope&next=${encodeURIComponent('/files/Secret.md')}`, { headers });
    assert.equal(r.status, 303);
    assert.equal(r.headers.location, '/login?error=wrong&next=%2Ffiles%2FSecret.md');
    const again = await s.page(r.headers.location);
    assert.match(again.text, /That password is not right/);
    assert.match(again.text, /name="next" value="[^"]*Secret/);
    r = await s.api('POST', '/login', `password=${encodeURIComponent(PASSWORD)}&next=${encodeURIComponent('/files/Secret.md')}`, { headers });
    assert.equal(r.status, 303);
    assert.equal(r.headers.location, '/files/Secret.md');
    assert.equal(await opens(s, new Jar().take(r)), 200);
  });

  test('other sites cannot sign someone in or out', async () => {
    const jar = await signedIn(s);
    for (const headers of [{ Origin: 'https://evil.com', 'Sec-Fetch-Site': 'cross-site' }, { Origin: 'null', 'Sec-Fetch-Site': 'cross-site' }, { Origin: 'https://evil.com', 'Sec-Fetch-Site': null }]) {
      assert.equal((await s.api('POST', '/login', { password: PASSWORD }, { headers })).status, 403);
      assert.equal((await s.api('POST', '/logout', {}, { headers, cookie: jar })).status, 403);
      assert.equal((await s.api('GET', '/login/status', undefined, { headers, cookie: jar })).status, 403);
    }
    assert.equal((await s.ask('GET', '/logout', { cookie: jar })).status, 405);
    assert.equal(await opens(s, jar), 200);
  });

  test('a huge body is cut off', async () => {
    const r = await s.api('POST', '/login', { password: 'x'.repeat(100000) }).catch((err) => err);
    assert.ok(r instanceof Error || r.status === 413, String(r.status));
    assert.equal((await s.api('GET', '/login/status')).status, 200);
  });

  test('the cookie is out of reach of scripts and other sites, and Secure over https', async () => {
    const plain = (await signIn(s, PASSWORD)).headers['set-cookie'].join('\n');
    for (const line of plain.split('\n')) {
      assert.match(line, /; Path=\/;/);
      assert.match(line, /; HttpOnly/);
      assert.match(line, /; SameSite=Lax/);
      assert.doesNotMatch(line, /Secure|Domain/);
      assert.ok(!line.includes(PASSWORD));
    }
    const secure = (await signIn(s, PASSWORD, { headers: overHttps('my-mac.tail1234.ts.net') })).headers['set-cookie'];
    for (const line of secure) assert.match(line, /; HttpOnly; SameSite=Lax; Secure$/);
  });

  test('two Canvas Notes on one computer do not sign each other out', async (t) => {
    // Browsers share cookies between ports, so the two must use different names.
    const other = await start(t, { env: { NOTES_PASSWORD: PASSWORD } });
    const jar = await signedIn(s);
    jar.take(await signIn(other, PASSWORD));
    assert.equal(await opens(s, jar), 200);
    assert.equal(await opens(other, jar), 200);
    await other.stop();
  });
});

// ---------------------------------------------------------------------------
describe('sessions', () => {
  test('a session outlives a restart; signing out ends it for good', async (t) => {
    const vault = newVault();
    await setPassword(vault, PASSWORD);
    let s = await start(t, { vault });
    const jar = await signedIn(s);
    const other = await signedIn(s);
    await s.stop();

    s = await start(t, { vault });
    assert.equal(await opens(s, jar), 200);
    assert.deepEqual((await s.api('GET', '/login/status', undefined, { cookie: jar })).json, { password: true, signedIn: true });
    const copy = jar.toString();
    const out = await s.api('POST', '/logout', {}, { cookie: jar });
    assert.equal(out.status, 200);
    jar.take(out);
    assert.notEqual(jar.toString(), copy, 'the browser is told to drop the cookie');
    assert.equal(await opens(s, copy), 401, 'a copy of the cookie no longer works');
    assert.deepEqual((await s.api('GET', '/login/status', undefined, { cookie: copy })).json, { password: true, signedIn: false });
    assert.equal(await opens(s, other), 200, 'another device stays signed in');
    await s.stop();

    s = await start(t, { vault });
    assert.equal(await opens(s, copy), 401, 'not after a restart either');
    assert.equal(await opens(s, other), 200);
    await s.stop();
  });

  test('signing out works without script too', async (t) => {
    const s = await start(t, { env: { NOTES_PASSWORD: PASSWORD } });
    const jar = await signedIn(s);
    const r = await s.api('POST', '/logout', '', { cookie: jar, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    assert.equal(r.status, 303);
    assert.equal(r.headers.location, '/login');
    assert.equal(await opens(s, jar), 401);
    await s.stop();
  });

  test('a changed cookie is refused', async (t) => {
    const s = await start(t, { env: { NOTES_PASSWORD: PASSWORD } });
    const jar = await signedIn(s);
    const [name, value] = [...jar.held].find(([, v]) => v.startsWith('v1.'));
    const parts = value.split('.');
    const flip = (text, at) => text.slice(0, at) + (text[at] === 'a' ? 'b' : 'a') + text.slice(at + 1);
    const later = (parseInt(parts[1], 36) + 1e10).toString(36);
    const bad = [
      [parts[0], later, parts[2], parts[3]], // a later end
      [parts[0], parts[1], flip(parts[2], 3), parts[3]], // another session
      ...[0, 10, 20, 41].map((at) => [parts[0], parts[1], parts[2], flip(parts[3], at)]), // another signature
      [parts[0], parts[1], parts[2], ''], [parts[0], parts[1], parts[2]], ['v2', ...parts.slice(1)], ['v1', 'zzzz', 'x', 'y'], [''],
      [parts[0], parts[1], parts[2], parts[3], 'x'],
    ].map((p) => p.join('.'));
    for (const v of bad) assert.equal(await opens(s, `${name}=${v}`), 401, v);
    assert.equal(await opens(s, `${name}=${value}`), 200);
    // A bad cookie of the same name (another site under the same domain can plant one) does not hide the good one.
    assert.equal(await opens(s, `${name}=${bad[0]}; ${name}=${value}`), 200);
    await s.stop();
  });

  test('a session ends after 30 days, unless it is used', async (t) => {
    const s = await start(t, { env: { NOTES_PASSWORD: PASSWORD } });
    const day = 24 * 3600 * 1000;
    const idle = await signedIn(s);
    const used = await signedIn(s);
    s.advance(20 * day);
    assert.equal(await opens(s, idle), 200);
    const first = used.toString();
    used.take(await s.page('/', { cookie: used }));
    assert.notEqual(used.toString(), first, 'opening the app renews it');
    s.advance(11 * day);
    assert.equal(await opens(s, idle), 401);
    assert.equal(await opens(s, first), 401);
    assert.equal(await opens(s, used), 200);
    // Signing out also ends the version of the cookie from before it was renewed, and the other way round.
    await s.api('POST', '/logout', {}, { cookie: used });
    assert.equal(await opens(s, used), 401);
    await s.stop();
  });
});

// ---------------------------------------------------------------------------
describe('guessing the password', () => {
  const MINUTE = 60 * 1000;

  test('five wrong tries close the door for a minute, also to the right password, and then it opens again', async (t) => {
    const s = await start(t, { env: { NOTES_PASSWORD: PASSWORD } });
    for (let i = 0; i < 5; i++) assert.equal((await signIn(s, `guess ${i}`)).status, 401);
    const locked = await signIn(s, PASSWORD);
    assert.equal(locked.status, 429);
    assert.match(locked.json.error, /Too many/);
    assert.ok(Number(locked.headers['retry-after']) > 50 && Number(locked.headers['retry-after']) <= 60);
    assert.equal(locked.headers['set-cookie'], undefined);
    const form = await s.api('POST', '/login', `password=${PASSWORD}&next=/`, { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    assert.equal(form.status, 303);
    assert.match((await s.page(form.headers.location)).text, /Too many/);
    s.advance(61 * 1000);
    assert.equal((await signIn(s, PASSWORD)).status, 200);
    // A success wipes the slate: five more tries, not one.
    for (let i = 0; i < 4; i++) assert.equal((await signIn(s, `guess ${i}`)).status, 401);
    assert.equal((await signIn(s, PASSWORD)).status, 200);
    await s.stop();
  });

  test('the wait grows with every round', async (t) => {
    const s = await start(t, { env: { NOTES_PASSWORD: PASSWORD } });
    const waits = [];
    for (let round = 0; round < 8; round++) {
      for (let i = 0; i < 5; i++) assert.equal((await signIn(s, `guess ${round} ${i}`)).status, 401);
      const r = await signIn(s, 'one more');
      assert.equal(r.status, 429);
      waits.push(Math.round(Number(r.headers['retry-after']) / 60));
      s.advance(Number(r.headers['retry-after']) * 1000 + 1000);
    }
    assert.deepEqual(waits, [1, 2, 4, 8, 15, 15, 15, 15]);
    await s.stop();
  });
});

// ---------------------------------------------------------------------------
describe('what is never handed out', () => {
  test('the password hash, the session secret and the list of ended sessions, signed in or not', async (t) => {
    const vault = newVault();
    await setPassword(vault, PASSWORD);
    const s = await start(t, { vault });
    const jar = await signedIn(s);
    await s.api('POST', '/logout', {}, { cookie: await signedIn(s) });
    const kept = fs.readdirSync(s.file('.canvas-notes')).filter((name) => !['settings.json', 'order.json'].includes(name));
    assert.ok(kept.includes('server.json') && kept.length >= 3, kept.join());
    for (const name of kept) {
      assert.equal(fs.statSync(s.file('.canvas-notes', name)).mode & 0o777, 0o600, name);
      const ways = [
        `/files/.canvas-notes/${name}`, `/embed/.canvas-notes/${name}`, `/files/%2ecanvas-notes/${name}`, `/files/assets/../.canvas-notes/${name}`,
        `/files/assets/%2e%2e/.canvas-notes/${name}`, `/files/assets%2f..%2f.canvas-notes%2f${name}`, `/files//.canvas-notes/${name}`,
        `/files/.CANVAS-NOTES/${name}`, `/files/./.canvas-notes/${name}`, `/files/.canvas-notes%5c${name}`, `/.canvas-notes/${name}`, `/../.canvas-notes/${name}`,
      ];
      for (const where of ways) {
        for (const cookie of [jar, undefined]) {
          const r = await s.ask('GET', where, { cookie });
          assert.ok(r.status === 404 || (!cookie && r.status === 401), `${where} ${r.status}`);
          assert.ok(!/scrypt|"hash"|[0-9a-f]{64}/.test(r.text), where);
        }
      }
    }
    await s.stop();
  });

  test('an export holds none of them', async (t) => {
    const vault = newVault();
    await setPassword(vault, PASSWORD);
    const s = await start(t, { vault });
    const r = await s.api('GET', '/api/export', undefined, { cookie: await signedIn(s) });
    if (r.status === 404) { t.skip('there is no export in this version'); return; }
    assert.equal(r.status, 200);
    assert.ok(r.text.includes('Secret.md'));
    for (const name of ['server.json', 'session', 'revoked']) assert.ok(!r.text.includes(name), name);
    await s.stop();
  });
});

// ---------------------------------------------------------------------------
describe('/healthz', () => {
  test('answers without a password and tells nothing', async (t) => {
    const open = await start(t);
    const locked = await start(t, { env: { NOTES_PASSWORD: PASSWORD } });
    const strip = ({ date, ...rest }) => rest;
    const a = await open.ask('GET', '/healthz');
    const b = await locked.ask('GET', '/healthz');
    assert.equal(b.status, 200);
    assert.equal(b.text, 'ok\n');
    assert.deepEqual([a.status, a.text, strip(a.headers)], [b.status, b.text, strip(b.headers)], 'not even whether there is a password');
    assert.equal((await locked.ask('HEAD', '/healthz')).status, 200);
    assert.equal((await locked.ask('POST', '/healthz')).status, 405);
    assert.equal((await locked.ask('GET', '/healthz', { headers: { Host: 'evil.com' } })).status, 403);
    await open.stop();
    await locked.stop();
  });
});

// ---------------------------------------------------------------------------
describe('starting and stopping', () => {
  test('--strict-port and STRICT_PORT: that port or none; without them the next free one', async (t) => {
    const taken = net.createServer();
    ports.sort();
    const [port, next] = ports.splice(ports.findIndex((p, i) => ports[i + 1] === p + 1), 2);
    await new Promise((r) => { taken.listen(port, '127.0.0.1', r); });
    t.after(() => { taken.close(); ports.push(port); });
    for (const strict of [{ args: ['--strict-port'] }, { env: { STRICT_PORT: '1' } }]) {
      const r = await command(['--vault', newVault(), '--port', String(port), ...(strict.args || [])], { env: strict.env });
      assert.equal(r.code, 1);
      assert.match(r.out, new RegExp(`Port ${port} is already in use`));
    }
    const s = await start(t, { port, strict: false });
    assert.equal(s.port, next);
    assert.equal(s.out().split('running at').length, 2, 'it says so once');
  });

  test('SIGTERM: a save under way is finished, and an open event stream does not hold it up', async (t) => {
    const s = await start(t);
    const stream = http.get({ host: s.host, port: s.port, path: '/api/events', agent: false });
    stream.on('error', () => {});
    await new Promise((r) => { stream.on('response', r); });

    // Half of a save has arrived when the signal comes.
    const content = `the new text\n${'x'.repeat(200000)}`;
    const body = JSON.stringify({ content });
    const answer = new Promise((resolve, reject) => {
      const req = http.request({
        host: s.host, port: s.port, method: 'PUT', path: '/api/page?name=Secret', agent: false,
        headers: { ...ownPage(s), 'Content-Type': 'application/json', 'Content-Length': body.length },
      }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
      req.on('error', reject);
      req.write(body.slice(0, 100));
      setTimeout(() => s.child.kill('SIGTERM'), 100);
      setTimeout(() => req.end(body.slice(100)), 300);
    });
    assert.equal(await answer, 200);
    const started = Date.now();
    assert.deepEqual(await s.gone, { code: 0, signal: null });
    assert.ok(Date.now() - started < 1500, 'it leaves at once');
    assert.equal(s.read('Secret.md'), content);
    await s.stop();
  });

  test('SIGTERM with nothing to do but an open event stream: gone within a second', async (t) => {
    const s = await start(t);
    const stream = http.get({ host: s.host, port: s.port, path: '/api/events', agent: false });
    stream.on('error', () => {});
    await new Promise((r) => { stream.on('response', r); });
    const started = Date.now();
    s.child.kill('SIGTERM');
    assert.deepEqual(await s.gone, { code: 0, signal: null });
    assert.ok(Date.now() - started < 1000);
    await s.stop();
  });
});

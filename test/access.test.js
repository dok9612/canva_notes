// Access tests for Canvas Notes: who can reach it, under which names, and what a
// password changes. They run the real server on throwaway notes folders, and speak to it
// the way a browser, a proxy or an attacker would. No dependencies:
//   node --test test/access.test.js        (TEST_PORT=4840 to choose the first port)
// Nothing here listens beyond this computer, also where a test asks for 0.0.0.0.
'use strict';
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const FIRST_PORT = Number(process.env.TEST_PORT) || 4840;
const ROOT = path.join(__dirname, '..');
const SERVER = path.join(ROOT, 'server.js');
const PASSWORD = 'correct horse battery';
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
// Windows has no file modes, and ends a program without asking it to stop.
const WINDOWS = process.platform === 'win32';
const NO_SIGNALS = WINDOWS && 'Windows ends a program without asking it';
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
// at once), a regular check that comes round sooner, a slow disk when a test asks for one,
// and "everywhere" means this computer, so no firewall asks about a test.
const PRELOAD = path.join(home, 'preload.js');
fs.writeFileSync(PRELOAD, `
const fs = require('node:fs');
const net = require('node:net');
const now = Date.now.bind(Date);
Date.now = () => { let by = 0; try { by = Number(fs.readFileSync(process.env.TEST_CLOCK, 'utf8')) || 0; } catch {} return now() + by; };
const every = setInterval;
globalThis.setInterval = (fn, ms, ...rest) => every(fn, ms === 5000 ? 200 : ms, ...rest);
const fsp = require('node:fs/promises');
const rename = fsp.rename;
if (process.env.TEST_SLOW_WRITES) fsp.rename = (...files) => new Promise((done) => { setTimeout(done, 400); }).then(() => rename(...files));
const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function (port, host, ...rest) { return listen.call(this, port, host === '0.0.0.0' ? '127.0.0.1' : host, ...rest); };
`);

// The ports that no server of ours has, the one given back longest ago first.
const ports = new Set(Array.from({ length: 10 }, (_, i) => FIRST_PORT + i));
const takePort = () => { const [port] = ports; ports.delete(port); return port; };
const running = new Set();
let count = 0;

// Nothing of the person running the tests gets through: not their notes folder, not their settings.
const cleanEnv = (env) => ({
  PATH: process.env.PATH, HOME: home, TMPDIR: os.tmpdir(), ...(WINDOWS && { SystemRoot: process.env.SystemRoot, TEMP: os.tmpdir() }), ...env,
});

function newVault() {
  const vault = path.join(home, `vault ${count += 1}`);
  fs.mkdirSync(path.join(vault, 'Box'), { recursive: true });
  fs.mkdirSync(path.join(vault, 'assets'));
  fs.writeFileSync(path.join(vault, 'Secret.md'), '<!-- box id=a x=80 y=120 w=480 -->\nthe secret note\n');
  return vault;
}

/** Run server.js and wait until it listens. With a test's `t`, it is stopped when that test ends. */
async function start(t, { args = [], env = {}, vault = newVault(), port = takePort(), host = '127.0.0.1' } = {}) {
  const clock = path.join(home, `clock ${count += 1}`);
  const child = spawn(process.execPath, ['--require', PRELOAD, SERVER, '--vault', vault, '--port', String(port), ...args],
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
      ports.add(s.port);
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
  // If another program has that port, the server took the next free one.
  ports.add(port);
  s.port = Number(/running at http:\/\/\S+:(\d+)\//.exec(out)[1]);
  ports.delete(s.port);
  return s;
}

/** `node server.js <args>` as a command: what it printed and its exit code, or null if it did
 *  not end by itself. */
function command(args, { input = '', env = {} } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SERVER, ...args], { env: cleanEnv(env), timeout: 15000 });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (code) => resolve({ code, out }));
    child.stdin.end(input);
  });
}
const setPassword = (vault, password) => command(['--set-password', '--vault', vault], { input: `${password}\n` });

/** Save a password that is quick to check, for tests that try many. */
function lock(vault, password = PASSWORD) {
  const cost = { N: 16384, r: 8, p: 1 };
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64, cost);
  fs.mkdirSync(path.join(vault, '.canvas-notes'), { recursive: true });
  fs.writeFileSync(path.join(vault, '.canvas-notes', 'server.json'),
    JSON.stringify({ password: { algo: 'scrypt', ...cost, salt: salt.toString('hex'), hash: hash.toString('hex') } }));
  return vault;
}
const lockedVault = (password) => lock(newVault(), password);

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
/** Old cookies under the names that the new password gave them. Those are no secret: every
 *  answer to a sign-out says them. */
const renamed = (old, fresh) => [...fresh.held.keys()].map((name, i) => `${name}=${[...old.held.values()][i]}`).join('; ');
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
    'localhost@evil.com', 'evil.com#localhost', 'localhost evil.com', 'localhost:', 'localhost:99999', 'localhost:99999999', '%6cocalhost', `${'a'.repeat(300)}.com`,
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
    // Newer versions of Node answer this one by themselves, with 400.
    assert.match(await raw(s, 'GET /api/pages HTTP/1.1\r\nConnection: close\r\n\r\n'), /^HTTP\/1\.1 40[03] /);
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

  // Pictures, films and frames in a note are asked for by the app's own page. A few that lead
  // to the stream of events would take every connection the browser has for the app.
  test('nor a picture, a film or a frame in a note', async () => {
    for (const dest of ['image', 'audio', 'video', 'track', 'script', 'style', 'iframe', 'embed', 'object']) {
      for (const where of ['/api/events', '/api/export', '/api/pages']) {
        const r = await s.ask('GET', where, { headers: { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Dest': dest } });
        assert.equal(r.status, 403, `${where} as ${dest}`);
      }
    }
    const link = await s.ask('GET', '/api/export', { headers: { ...PAGE_VIEW, 'Sec-Fetch-Site': 'same-origin' } });
    assert.equal(link.status, 200, 'a link to a download still works');
  });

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

  // DNS on a hostile network can say that x.ts.net is this computer. A page under that name
  // is then "the same site" to the browser, but never over https: it has no certificate.
  test('a page that merely has a *.ts.net name gets nothing, whatever headers it makes up', async (t) => {
    const s = await start(t);
    const Host = `evil.tail6666.ts.net:${s.port}`;
    const forged = {
      'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': Host, 'X-Forwarded-For': '100.101.102.103', 'X-Forwarded-Ssl': 'on', Forwarded: 'proto=https',
      'Tailscale-User-Login': 'owner@example.com', 'Tailscale-User-Name': 'The Owner', 'Tailscale-Headers-Info': 'https://tailscale.com/s/serve-headers',
      Referer: `https://${Host}/`,
    };
    const before = snapshot(s.vault);
    for (const headers of [{ Host }, { Host, ...forged }, { Host, ...forged, Origin: `https://${Host}` }, { Host, ...forged, Origin: `http://${Host}` }]) {
      for (const where of ['/', '/index.html', '/js/app.js', '/files/Secret.md', '/embed/assets/x.html', '/login', '/login/status', '/api/pages', '/api/page?name=Secret', '/api/events', '//x/healthz', '/healthz/../api/pages', '/login.css/../files/Secret.md']) {
        const r = await s.ask('GET', where, { headers: { Accept: 'text/html', ...headers } });
        assert.equal(r.status, 403, `${where} ${Object.keys(headers)}`);
        assert.ok(!r.text.includes('secret note'));
      }
      const r = await s.ask('PUT', '/api/page?name=Secret', { headers, body: { content: 'x' } });
      assert.equal(r.status, 403);
      assert.match(r.json.error, /Open your notes at https:\/\/evil\.tail6666\.ts\.net\/.*--set-password.*--allow-host evil\.tail6666\.ts\.net/);
    }
    assert.deepEqual(snapshot(s.vault), before);
    // What holds no notes is there for anyone, so a script can see whether the address works.
    for (const where of ['/healthz', '/icon.svg', '/login.css']) assert.equal((await s.ask('GET', where, { headers: { Host } })).status, 200, where);
  });

  test('a *.ts.net name without https works once it is allowed by name, or a password guards it', async (t) => {
    const Host = 'my-mac.tail1234.ts.net:4747';
    const named = await start(t, { args: ['--allow-host', 'my-mac.tail1234.ts.net'] });
    assert.equal((await named.ask('GET', '/api/page?name=Secret', { headers: { Host } })).status, 200);
    assert.equal((await named.ask('GET', '/api/page?name=Secret', { headers: { Host: `other.tail1234.ts.net` } })).status, 403);
    const locked = await start(t, { vault: lockedVault() });
    assert.equal((await locked.ask('GET', '/api/page?name=Secret', { headers: { Host } })).status, 401);
    const jar = new Jar().take(await signIn(locked, PASSWORD, { headers: { Host, Origin: `http://${Host}`, 'Sec-Fetch-Site': null } }));
    assert.equal((await locked.ask('GET', '/api/page?name=Secret', { headers: { Host }, cookie: jar })).status, 200);
  });

  test('Tailscale Funnel (the public internet) is refused without a password', async (t) => {
    const open = await start(t);
    const headers = { ...overHttps(NAME), 'Tailscale-Funnel-Request': '?1' };
    const r = await open.ask('GET', '/api/page?name=Secret', { headers });
    assert.equal(r.status, 403);
    assert.match(r.json.error, /public internet.*no password/);
    const locked = await start(t, { vault: lockedVault() });
    assert.equal((await locked.ask('GET', '/api/page?name=Secret', { headers })).status, 401);
    assert.equal((await signIn(locked, PASSWORD, { headers })).status, 200);
  });

  test('headers that name a Tailscale user sign nobody in', async (t) => {
    const s = await start(t, { vault: lockedVault() });
    const headers = { ...overHttps(NAME), 'Tailscale-User-Login': 'owner@example.com', 'Tailscale-User-Name': 'The Owner' };
    assert.equal((await s.ask('GET', '/api/page?name=Secret', { headers })).status, 401);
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

  // Somebody on a hostile network can make up a page under the same name, only not with https.
  test('the same name without https is another site too, in any browser', async (t) => {
    const name = 'notes.example.com';
    const s = await start(t, { args: ['--allow-host', name] });
    const read = async (headers) => (await s.ask('GET', '/api/page?name=Secret', { headers: { ...overHttps(name), 'Sec-Fetch-Site': null, ...headers } })).status;
    assert.equal(await read({}), 200);
    assert.equal(await read({ Origin: `http://${name}` }), 403);
    // A proxy that does not say how the browser came: then either may be right.
    assert.equal(await read({ Origin: `http://${name}`, 'X-Forwarded-Proto': null }), 200);
    assert.equal(await read({ 'X-Forwarded-Proto': null }), 200);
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
    if (!WINDOWS) assert.equal(fs.statSync(file).mode & 0o777, 0o600);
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
    const fresh = new Jar().take(await signIn(s, 'another password'));
    assert.equal(await opens(s, fresh), 200);
    assert.equal(await opens(s, renamed(jar, fresh)), 401, 'the old session, under the new name');

    const off = await command(['--clear-password', '--vault', s.vault]);
    assert.equal(off.code, 0, off.out);
    assert.ok(await until(async () => await opens(s) === 200), 'no password is asked for any more');
    assert.equal((await s.page('/login')).headers.location, '/');
    await s.stop();
  });

  test('a damaged password file locks everyone out rather than letting everyone in', async (t) => {
    const s = await start(t);
    fs.mkdirSync(s.file('.canvas-notes'), { recursive: true });
    for (const bad of ['', '{ not json', '[]', 'null', '"text"', '{"password":"plain text"}', '{"password":{"algo":"scrypt","N":1,"r":8,"p":1,"salt":"00","hash":"00"}}', '{"password":false}']) {
      fs.writeFileSync(s.file('.canvas-notes', 'server.json'), bad);
      s.advance(5000);
      assert.equal(await opens(s), 401, bad);
      const r = await signIn(s, 'plain text');
      assert.equal(r.status, 503, bad);
      assert.match(r.json.error, /cannot be read.*--set-password/);
      assert.equal(r.headers['set-cookie'], undefined);
      assert.match((await s.page('/login')).text, /cannot be read/);
      fs.writeFileSync(s.file('.canvas-notes', 'server.json'), '{"password":null}');
      s.advance(5000);
      assert.equal(await opens(s), 200, bad);
    }
  });

  test('a password file that may not be read, or that goes missing, does not open the door', async (t) => {
    const s = await start(t, { vault: lockedVault() });
    const jar = await signedIn(s);
    const file = s.file('.canvas-notes', 'server.json');
    const text = fs.readFileSync(file, 'utf8');
    if (!WINDOWS && process.getuid() !== 0) { // "root" may read every file
      fs.chmodSync(file, 0);
      fs.utimesSync(file, 1, 1);
      s.advance(5000);
      assert.equal(await opens(s), 401);
      assert.equal(await opens(s, jar), 401);
    }
    fs.rmSync(file);
    s.advance(5000);
    assert.equal(await opens(s), 401);
    fs.writeFileSync(file, text);
    s.advance(5000);
    assert.equal(await opens(s), 401);
    assert.equal(await opens(s, jar), 200, 'the same password again: the session still counts');
    // The whole folder gone for a moment, as with a disk that is unplugged.
    fs.renameSync(s.file('.canvas-notes'), s.file('away'));
    s.advance(5000);
    assert.equal(await opens(s), 401);
    assert.equal(await opens(s, jar), 200);
  });

  test('NOTES_PASSWORD wins over the saved password, and --set-password says so', async (t) => {
    const vault = lockedVault('the saved password');
    const s = await start(t, { vault, env: { NOTES_PASSWORD: `${PASSWORD}\n` } }); // with the line end of a secrets file
    assert.equal((await signIn(s, 'the saved password')).status, 401);
    assert.equal((await signIn(s, PASSWORD)).status, 200);
    const r = await command(['--set-password', '--vault', vault], { input: 'another password\n', env: { NOTES_PASSWORD: PASSWORD } });
    assert.match(r.out, /NOTES_PASSWORD is set here, and it wins/);
    s.advance(5000);
    assert.equal((await signIn(s, 'another password')).status, 401);
    const empty = await start(t, { vault, env: { NOTES_PASSWORD: '' } }); // as compose passes one that is not set
    assert.equal((await signIn(empty, 'another password')).status, 200);
  });

  test('the secret behind the sign-ins is made when it is needed, kept private, and replaced when it is damaged', async (t) => {
    const s = await start(t);
    const file = s.file('.canvas-notes', 'session-secret');
    assert.equal((await s.page('/')).status, 200);
    assert.equal((await s.page('/login')).status, 302);
    assert.equal(fs.existsSync(file), false, 'without a password there is nothing to sign');
    lock(s.vault);
    s.advance(5000);
    const jar = await signedIn(s);
    const secret = fs.readFileSync(file, 'utf8');
    assert.match(secret, /^[0-9a-f]{64}\n$/);

    if (!WINDOWS) fs.chmodSync(file, 0o644); // as a sync program or a backup may leave it
    const again = await start(t, { vault: s.vault });
    assert.equal(await opens(again, jar), 200);
    if (!WINDOWS) assert.equal(fs.statSync(file).mode & 0o777, 0o600);

    fs.writeFileSync(file, 'not a secret');
    const last = await start(t, { vault: s.vault });
    assert.equal(await opens(last, jar), 401);
    assert.equal(await opens(last, await signedIn(last)), 200);
    assert.match(fs.readFileSync(file, 'utf8'), /^[0-9a-f]{64}\n$/);
  });

  test('letters typed in another way are the same password', async (t) => {
    const vault = newVault();
    await setPassword(vault, 'caf\u00e9 au lait');
    const s = await start(t, { vault });
    assert.equal((await signIn(s, 'cafe\u0301 au lait')).status, 200);
    assert.equal((await signIn(s, 'cafe au lait')).status, 401);
  });

  test('an option without its value stops the start, rather than quietly doing without', async () => {
    for (const args of [['--password'], ['--password', ''], ['--password='], ['--password', '--open'], ['--allow-host'], ['--host', '--strict-port'],
      ['--vault'], ['--vault='], ['--port', '--open']]) {
      const r = await command(['--vault', path.join(home, 'never made'), ...args]);
      assert.equal(r.code, 1, args.join(' '));
      assert.match(r.out, new RegExp(`^  ${args[0].replace('=', '')} needs a value after it\\.\\n$`));
    }
    assert.ok(!fs.existsSync(path.join(home, 'never made')));
  });

  test('so does an option that does not exist: a typing mistake must not open the usual notes folder', async () => {
    const usual = path.join(home, 'never made either');
    const stops = async (args, says) => {
      const r = await command(args, { env: { NOTES_DIR: usual } });
      assert.match(r.out, says, args.join(' '));
      assert.equal(r.code, 1, args.join(' '));
    };
    for (const args of [['--valut', '/some/folder'], ['/some/folder'], ['--open=yes'], ['--open', 'yes'], ['--Port=4800']]) {
      await stops(args, /^ {2}There is no option "[^"]+"\. The options: --open, --vault <folder>, .*\n$/);
    }
    for (const port of ['abc', '-5', '4747.5', '99999']) await stops(['--port', port], new RegExp(`^ {2}A port is a number up to 65535, not "${port}"\\.\\n$`));
    assert.ok(!fs.existsSync(usual));
  });

  test('--help lists the options, and starts nothing', async () => {
    const usual = path.join(home, 'never made by help');
    for (const args of [['--help'], ['-h'], ['--open', '--help']]) {
      const r = await command(args, { env: { NOTES_DIR: usual } });
      assert.equal(r.code, 0, r.out);
      for (const option of ['--open', '--vault <folder>', '--port <number>', '--set-password', '--help']) assert.ok(r.out.includes(`  ${option} `), option);
    }
    assert.ok(!fs.existsSync(usual));
  });

  test('the folder and the port can be given with "=" too', async (t) => {
    const [vault, usual] = [newVault(), newVault()];
    const r = await command([`--vault=${vault}`, '--port=4800', '--set-password'], { input: `${PASSWORD}\n`, env: { NOTES_DIR: usual } });
    assert.equal(r.code, 0, r.out);
    assert.deepEqual([vault, usual].map((dir) => fs.existsSync(path.join(dir, '.canvas-notes', 'server.json'))), [true, false]);
    const s = await start(t, { vault, args: ['--port=1'] }); // the first one counts
    assert.equal((await signIn(s, PASSWORD)).status, 200);
  });
});

// ---------------------------------------------------------------------------
describe('signing in', () => {
  let s;
  before(async () => { s = await start(null, { vault: lockedVault() }); });
  after(() => s.stop());

  test('a wrong password is refused and sets no cookie', async () => {
    for (const wrong of ['nope', '', null, 12, ['x'], { $ne: 1 }, `${PASSWORD} `, PASSWORD.toUpperCase(), 'x'.repeat(2000)]) {
      const r = await signIn(s, wrong);
      assert.equal(r.status, 401, JSON.stringify(wrong));
      assert.equal(r.headers['set-cookie'], undefined);
      s.advance(60 * 60 * 1000);
    }
    const garbage = await s.api('POST', '/login', '{ nonsense', { headers: { 'Content-Type': 'application/json' } });
    assert.equal(garbage.status, 400);
    await signedIn(s); // the tests after this one start with a clean slate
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
    const plain = (await signIn(s, PASSWORD)).headers['set-cookie'];
    assert.match(plain[0], /^canvas_notes_[0-9a-f]{8}=v1\.[\w.-]+; Path=\/; Max-Age=2592000; HttpOnly; SameSite=Lax$/);
    // This one opens nothing; it only tells the sign-in page that the browser was here before.
    assert.match(plain[1], /^canvas_notes_[0-9a-f]{8}_device=d1\.[\w.-]+; Path=\/login; Max-Age=31536000; HttpOnly; SameSite=Lax$/);
    assert.equal(plain.length, 2);
    const https = overHttps('my-mac.tail1234.ts.net');
    const secure = await signIn(s, PASSWORD, { headers: https });
    // With this prefix no other name under the same domain can put a cookie in its place.
    assert.match(secure.headers['set-cookie'][0], /^__Host-canvas_notes_[0-9a-f]{8}=v1\.[\w.-]+; Path=\/; Max-Age=2592000; HttpOnly; SameSite=Lax; Secure$/);
    assert.match(secure.headers['set-cookie'][1], /; Path=\/login; .*; HttpOnly; SameSite=Lax; Secure$/);
    const jar = new Jar().take(secure);
    assert.equal(await opens(s, jar, https), 200);
    const out = await s.api('POST', '/logout', {}, { cookie: jar, headers: https });
    assert.match(out.headers['set-cookie'][0], /^__Host-canvas_notes_[0-9a-f]{8}=; Path=\/; Max-Age=0; HttpOnly; SameSite=Lax; Secure$/);
  });

  test('the cookie that marks a known browser opens nothing by itself', async () => {
    const [session, device] = [...(await signedIn(s)).held];
    assert.match(device[0], /_device$/);
    assert.equal(await opens(s, `${device[0]}=${device[1]}`), 401);
    assert.equal(await opens(s, `${session[0]}=${device[1]}`), 401);
    assert.equal(await opens(s, `${session[0]}=${device[1].replace('d1.', 'v1.zzzzzzzz.')}`), 401);
  });

  test('after signing in, only to a page of this site', async () => {
    const headers = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'text/html' };
    const cases = {
      '/': '/', '/files/Secret.md?a=1&b=2': '/files/Secret.md?a=1&b=2', '/files/한글 노트.md': '/files/%ED%95%9C%EA%B8%80%20%EB%85%B8%ED%8A%B8.md',
      '/?x=//evil.com': '/?x=//evil.com', '': '/', 'index.html': '/index.html',
      'https://evil.com/': '/', '//evil.com': '/', '/\\evil.com': '/', '\\\\evil.com': '/', '/\t/evil.com': '/', '/\n//evil.com': '/', '/.//evil.com': '/', '/x/..//evil.com': '/',
      '/%2e//evil.com': '/', 'https:evil.com': '/', 'javascript:alert(1)': '/', 'data:text/html,x': '/', '///evil.com': '/', 'http://notes.invalid@evil.com/': '/',
      '/login': '/', '/login?next=/login': '/', '/logout': '/', '/api/page?name=Secret': '/', [`/${'x'.repeat(5000)}`]: '/',
      '/\r\nSet-Cookie: a=b': '/Set-Cookie:%20a=b',
    };
    for (const [next, want] of Object.entries(cases)) {
      const json = await s.api('POST', '/login', { password: PASSWORD, next });
      assert.equal(json.json.next, want, JSON.stringify(next));
      const form = await s.api('POST', '/login', `password=${encodeURIComponent(PASSWORD)}&next=${encodeURIComponent(next)}`, { headers });
      assert.equal(form.status, 303);
      assert.equal(form.headers.location, want, JSON.stringify(next));
      const page = await s.page(`/login?next=${encodeURIComponent(next)}`);
      assert.ok(page.text.includes(`name="next" value="${want.replace(/&/g, '&#38;')}"`), JSON.stringify(next));
    }
    for (const next of [12, null, {}, ['/x'], { toString: 1 }]) {
      assert.match((await s.api('POST', '/login', { password: PASSWORD, next })).json.next, /^\/(?!\/)/, JSON.stringify(next));
    }
  });

  test('the sign-in page cannot be framed, and a name in its address is only text', async () => {
    const r = await s.page(`/login?error=wrong&next=${encodeURIComponent('/"><script>alert(1)</script>')}`);
    assert.equal(r.headers['x-frame-options'], 'DENY');
    const csp = r.headers['content-security-policy'];
    for (const rule of ["default-src 'none'", "script-src 'self'", "frame-ancestors 'none'", "form-action 'self'", "base-uri 'none'"]) assert.ok(csp.includes(rule), rule);
    assert.equal(r.headers['referrer-policy'], 'same-origin', 'with "no-referrer" a form posted without script says "Origin: null"');
    assert.equal(r.headers['cache-control'], 'no-store');
    assert.ok(!r.text.includes('<script>alert'));
    assert.ok(r.text.includes('name="next" value="/%22%3E%3Cscript%3Ealert(1)%3C/script%3E"'), 'nothing breaks out of the field');
    assert.equal((await s.page('/login?error=<b>')).text.includes('<b>'), false);
  });

  test('two Canvas Notes on one computer do not sign each other out', async (t) => {
    // Browsers share cookies between ports, so the two must use different names.
    const other = await start(t, { vault: lockedVault() });
    // Also when one notes folder started as a copy of the other, secret and all.
    const copy = lockedVault('another password');
    const secret = s.file('.canvas-notes', 'session-secret');
    await signedIn(s);
    fs.copyFileSync(secret, path.join(copy, '.canvas-notes', 'session-secret'));
    const third = await start(t, { vault: copy });
    const jar = await signedIn(s);
    jar.take(await signIn(other, PASSWORD)).take(await signIn(third, 'another password'));
    for (const one of [s, other, third]) assert.equal(await opens(one, jar), 200);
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
      ...[0, 10, 20, 42].map((at) => [parts[0], parts[1], parts[2], flip(parts[3], at)]), // another signature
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
    const s = await start(t, { vault: lockedVault() });
    const idle = await signedIn(s);
    const used = await signedIn(s);
    s.advance(20 * DAY);
    assert.equal(await opens(s, idle), 200);
    const first = used.toString();
    used.take(await s.page('/', { cookie: used }));
    assert.notEqual(used.toString(), first, 'opening the app renews it');
    s.advance(11 * DAY);
    assert.equal(await opens(s, idle), 401);
    assert.equal(await opens(s, first), 401);
    assert.equal(await opens(s, used), 200);
  });

  test('an open app that is never loaded again stays signed in, and signing out ends every version of its cookie', async (t) => {
    const s = await start(t, { vault: lockedVault() });
    const jar = await signedIn(s);
    const versions = [jar.toString()];
    for (let i = 0; i < 4; i++) {
      s.advance(16 * DAY);
      const r = await s.api('GET', '/api/page?name=Secret', undefined, { cookie: jar });
      assert.equal(r.status, 200);
      versions.push(jar.take(r).toString());
    }
    assert.equal(new Set(versions).size, 5, 'renewed each time it was past its half');
    // Half way between two renewals both the old and the new cookie are good.
    assert.equal(await opens(s, versions[3]), 200);
    await s.api('POST', '/logout', {}, { cookie: versions[3] });
    for (const copy of versions) assert.equal(await opens(s, copy), 401);
    s.advance(29 * DAY);
    for (const copy of versions) assert.equal(await opens(s, copy), 401, 'not later either');
  });

  test('two servers on the same notes: signing out at one counts at the other', async (t) => {
    const vault = lockedVault();
    const a = await start(t, { vault });
    const b = await start(t, { vault });
    const jars = [await signedIn(a), await signedIn(a), await signedIn(b)];
    for (const jar of jars) assert.deepEqual([await opens(a, jar), await opens(b, jar)], [200, 200]);
    await a.api('POST', '/logout', {}, { cookie: jars[0] });
    await b.api('POST', '/logout', {}, { cookie: jars[1] });
    for (const server of [a, b]) server.advance(5000);
    for (const jar of jars.slice(0, 2)) assert.deepEqual([await opens(a, jar), await opens(b, jar)], [401, 401]);
    assert.deepEqual([await opens(a, jars[2]), await opens(b, jars[2])], [200, 200]);
    assert.equal(Object.keys(JSON.parse(a.read('.canvas-notes', 'revoked-sessions.json'))).length, 2);
  });

  test('an open event stream ends with the session, with a new password, and with a first one', async (t) => {
    const s = await start(t);
    /** Open a stream; returns a promise that resolves when the server ends it. */
    const stream = (cookie) => new Promise((resolve, reject) => {
      const req = http.get({ host: s.host, port: s.port, path: '/api/events', agent: false, headers: cookie ? { Cookie: String(cookie) } : {} }, (res) => {
        assert.equal(res.statusCode, 200);
        let open = true;
        const over = new Promise((done) => { res.on('close', () => { open = false; done(); }); });
        res.resume();
        resolve({ over, isOpen: () => open });
      });
      req.on('error', reject);
    });
    const soon = (one) => Promise.race([one.over.then(() => true), sleep(12000).then(() => false)]);

    const before = await stream();
    await setPassword(s.vault, PASSWORD);
    assert.ok(await soon(before), 'there was no password yet when it opened');
    const jar = await signedIn(s);
    const other = await signedIn(s);
    const [first, second] = [await stream(jar), await stream(other)];
    await s.api('POST', '/logout', {}, { cookie: jar });
    assert.ok(await soon(first), 'signed out');
    assert.ok(second.isOpen(), 'the other device keeps its stream');
    await setPassword(s.vault, 'another password');
    assert.ok(await soon(second), 'a new password');
  });
});

// ---------------------------------------------------------------------------
describe('guessing the password', () => {
  const from = (address, extra) => ({ headers: { ...overHttps('my-mac.tail1234.ts.net', address), ...extra } });
  const status = async (s, password, options) => (await signIn(s, password, options)).status;
  /** Try wrong passwords until the door closes; returns how many were looked at. */
  async function guessUntilClosed(s, options, most = 60) {
    for (let i = 0; i < most; i++) if (await status(s, `guess ${i}`, options) === 429) return i;
    return most;
  }

  test('five wrong tries close the door for a minute, also to the right password, and then it opens again', async (t) => {
    const s = await start(t, { vault: lockedVault() });
    assert.equal(await guessUntilClosed(s), 5);
    const locked = await signIn(s, PASSWORD);
    assert.equal(locked.status, 429);
    assert.match(locked.json.error, /^Too many tries\. Wait \d\d seconds, then try again\.$/);
    assert.ok(Number(locked.headers['retry-after']) > 50 && Number(locked.headers['retry-after']) <= 60);
    assert.equal(locked.headers['set-cookie'], undefined);
    const form = await s.api('POST', '/login', `password=${PASSWORD}&next=/`, { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    assert.equal(form.status, 303);
    assert.match((await s.page(form.headers.location)).text, /Too many tries\. Wait \d\d seconds/);
    s.advance(MINUTE + 1000);
    assert.doesNotMatch((await s.page(form.headers.location)).text, /Too many/, 'the page does not repeat what is over');
    assert.equal(await status(s, PASSWORD), 200);
    // A success wipes the slate: five more tries, not one.
    assert.equal(await guessUntilClosed(s), 5);
  });

  test('the wait grows with every round, and starts over after a quiet day', async (t) => {
    const s = await start(t, { vault: lockedVault() });
    const waits = [];
    for (let round = 0; round < 8; round++) {
      assert.equal(await guessUntilClosed(s), 5);
      const r = await signIn(s, 'one more');
      waits.push(Math.round(Number(r.headers['retry-after']) / 60));
      s.advance(Number(r.headers['retry-after']) * 1000 + 1000);
    }
    assert.deepEqual(waits, [1, 2, 4, 8, 15, 15, 15, 15]);
    assert.equal(await guessUntilClosed(s), 5);
    assert.match((await signIn(s, 'one more')).json.error, /Wait 15 minutes/);
    s.advance(DAY + MINUTE);
    assert.equal(await guessUntilClosed(s), 5);
    assert.match((await signIn(s, 'one more')).json.error, /Wait \d\d seconds/);
  });

  test('many guesses at the same moment get no more tries than one after the other', async (t) => {
    const s = await start(t, { vault: lockedVault() });
    const answers = await Promise.all(Array.from({ length: 30 }, (_, i) => status(s, `guess ${i}`)));
    assert.equal(answers.filter((a) => a === 401).length, 5);
    assert.equal(answers.filter((a) => a === 429).length, 25);
  });

  test('behind a proxy one visitor cannot lock out another', async (t) => {
    const s = await start(t, { vault: lockedVault() });
    assert.equal(await guessUntilClosed(s, from('100.64.0.66')), 5);
    assert.equal(await status(s, PASSWORD, from('100.64.0.66')), 429);
    assert.equal(await status(s, PASSWORD, from('100.64.0.1')), 200);
    assert.equal(await status(s, PASSWORD), 200, 'this computer');
    // The address the proxy added is the last one; what comes before it was sent by the visitor.
    assert.equal(await status(s, PASSWORD, from('100.64.0.1, 100.64.0.66')), 429);
    assert.equal(await status(s, PASSWORD, from('100.64.0.66, 100.64.0.1')), 200);
  });

  test('a made-up address for every guess does not give endless guesses, nor does it keep the owner out', async (t) => {
    const s = await start(t, { vault: lockedVault() });
    const phone = await signedIn(s, from('100.64.0.1'));
    await s.api('POST', '/logout', {}, { cookie: phone, ...from('100.64.0.1') });
    let looked = 0;
    for (let i = 0; i < 120; i++) {
      const answer = await status(s, `guess ${i}`, from(`10.0.${i}.1`, i % 2 ? { 'X-Forwarded-For': `1.2.3.4, 10.1.${i}.1` } : {}));
      if (answer === 401) looked += 1; else assert.equal(answer, 429);
    }
    assert.equal(looked, 50);
    assert.equal(await status(s, PASSWORD, from('100.64.0.9')), 429, 'a new device has to wait');
    assert.equal(await status(s, PASSWORD), 200, 'this computer gets in');
    assert.equal(await status(s, PASSWORD, { cookie: phone, ...from('100.64.0.1') }), 200, 'and so does a browser that signed in before');
    // That browser has a door of its own, with the same limit. A cookie somebody made up is no help.
    assert.equal(await guessUntilClosed(s, { cookie: phone, ...from('100.64.0.1') }), 5);
    const [name, value] = [...phone.held].find(([key]) => key.endsWith('_device'));
    assert.equal(await status(s, PASSWORD, { cookie: `${name}=${value.slice(0, -2)}xx`, ...from('100.64.0.1') }), 429);
    s.advance(61 * MINUTE);
    assert.equal(await status(s, PASSWORD, from('100.64.0.9')), 200, 'an hour later new devices get in again');
  });

  test('a page under another name, or a proxy that says nothing, does not count as this computer', async (t) => {
    const s = await start(t, { vault: lockedVault() });
    const Host = `evil.tail6666.ts.net:${s.port}`;
    const rebound = { headers: { Host, Origin: `http://${Host}`, 'Sec-Fetch-Site': null } };
    assert.equal(await guessUntilClosed(s, rebound), 5);
    assert.equal(await status(s, PASSWORD), 200, 'it closed its own door, not the one of this computer');
    for (let i = 0; i < 60; i++) await status(s, `guess ${i}`, { headers: { ...rebound.headers, 'X-Forwarded-For': `10.0.0.${i}` } });
    s.advance(2 * MINUTE);
    assert.equal(await status(s, PASSWORD, rebound), 429, 'and it shares the limit of all strangers');
    assert.equal(await status(s, PASSWORD), 200);
    for (const header of ['X-Forwarded-For', 'X-Forwarded-Host', 'Forwarded', 'X-Real-IP', 'Via']) {
      assert.equal(await status(s, PASSWORD, { headers: { [header]: 'x' } }), 429, header);
    }
  });

  test('a new password opens every door at once, and no longer knows the old browsers', async (t) => {
    const s = await start(t, { vault: lockedVault() });
    const phone = await signedIn(s, from('100.64.0.1'));
    for (let i = 0; i < 60; i++) await status(s, `guess ${i}`, from(`10.0.0.${i}`));
    assert.equal(await guessUntilClosed(s), 5);
    lock(s.vault, 'another password');
    s.advance(5000);
    const fresh = new Jar().take(await signIn(s, 'another password'));
    assert.equal(await status(s, 'another password', from('100.64.0.2')), 200);
    for (let i = 0; i < 60; i++) await status(s, `guess ${i}`, from(`10.0.0.${i}`));
    for (const cookie of [phone, renamed(phone, fresh)]) {
      assert.equal(await status(s, 'another password', { cookie, ...from('100.64.0.1') }), 429);
    }
    assert.equal(await status(s, 'another password', { cookie: fresh, ...from('100.64.0.1') }), 200);
  });

  test('another website cannot use up the tries', async (t) => {
    const s = await start(t, { vault: lockedVault() });
    for (let i = 0; i < 20; i++) {
      assert.equal(await status(s, `guess ${i}`, { headers: { Origin: 'https://evil.com', 'Sec-Fetch-Site': 'cross-site' } }), 403);
    }
    assert.equal(await status(s, PASSWORD), 200);
  });
});

// ---------------------------------------------------------------------------
describe('embedded files behind a password', () => {
  // What the sandboxed page asks for has an opaque origin: no cookie goes along.
  const inSandbox = { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Dest': 'script', 'Sec-Fetch-Mode': 'no-cors' };
  const frame = (s) => ({ 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Dest': 'iframe', 'Sec-Fetch-Mode': 'navigate', Referer: `http://127.0.0.1:${s.port}/` });
  const HTML = '<!doctype html><script src="lib/app.js"></script>hello';

  function embedVault(vault = lockedVault()) {
    const files = {
      'assets/demo.html': HTML, 'assets/other.html': 'other', 'assets/app.js': 'var a;', 'assets/pic 1.png': 'PNG', 'assets/taxes.pdf': 'PDF',
      'assets/list.csv': 'a,b', 'assets/data.json': '{}', 'assets/notes.md': 'the secret note', 'assets/lib/app.js': 'var b;', 'assets/lib/deep/x.css': 'b{}',
      'Box/inner.html': 'inner', 'Box/private.png': 'PNG', 'Box/private.js': 'var c;', 'top.html': 'top', 'top.js': 'var d;',
    };
    for (const [name, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(vault, name)), { recursive: true });
      fs.writeFileSync(path.join(vault, name), text);
    }
    return vault;
  }
  /** Open an embedded page the way the app does; returns the address with its pass. */
  async function passFor(s, jar, where = '/embed/assets/demo.html', headers = {}) {
    const r = await s.ask('GET', where, { cookie: jar, headers: { ...frame(s), ...headers } });
    assert.equal(r.status, 302, where);
    assert.equal(r.headers['cache-control'], 'no-store');
    assert.equal(r.headers['referrer-policy'], 'no-referrer');
    return r.headers.location;
  }
  const load = (s, where, options = {}) => s.ask('GET', where, { ...options, headers: { ...inSandbox, ...options.headers } });

  let s;
  let jar;
  before(async () => { s = await start(null, { vault: embedVault() }); jar = await signedIn(s); });
  after(() => s.stop());

  test('the page and what lies next to it load without the cookie', async () => {
    const address = await passFor(s, jar, '/embed/assets/demo.html?scheme=dark');
    assert.match(address, /^\/embed\/~t[\w.-]+\/assets\/demo\.html\?scheme=dark$/);
    assert.ok(!jar.toString().split('.').some((part) => part.length > 20 && address.includes(part)), 'no signature of the cookie in the address');
    const page = await s.ask('GET', address, { headers: frame(s) });
    assert.equal(page.status, 200);
    assert.ok(page.text.includes('hello'));
    assert.match(page.headers['content-security-policy'], /^sandbox (?!.*allow-same-origin)/);
    assert.equal(page.headers['referrer-policy'], 'no-referrer');
    for (const [name, text] of Object.entries({ 'app.js': 'var a;', 'lib/app.js': 'var b;', 'lib/deep/x.css': 'b{}', 'pic%201.png': 'PNG', 'other.html': /other/ })) {
      const r = await load(s, new URL(name, `http://x${address}`).pathname);
      assert.equal(r.status, 200, name);
      assert.match(r.text, typeof text === 'string' ? new RegExp(`^${text.replace(/[{}]/g, '\\$&')}$`) : text);
      // Without this header, or the sandbox could not load it; and nobody may read it.
      assert.equal(r.headers['cross-origin-resource-policy'], undefined, name);
      assert.equal(r.headers['access-control-allow-origin'], undefined, name);
      assert.equal(r.headers['referrer-policy'], 'no-referrer', name);
    }
  });

  test('the pass opens no note, no document, and nothing outside its folder', async () => {
    const address = await passFor(s, jar);
    const pass = /^\/embed\/(~t[^/]+)\//.exec(address)[1];
    const no = [
      'Secret.md', 'assets/notes.md', 'assets/notes.MD', 'assets/taxes.pdf', 'assets/list.csv', 'assets/data.json', 'assets', 'assets/', 'assets/lib', '',
      'Box/inner.html', 'Box/private.png', 'Box/private.js', 'top.html', 'top.js', 'assets/../Box/private.js', 'assets/%2e%2e/Box/private.js',
      'assets%2f..%2fBox%2fprivate.js', 'assets/..%2fBox%2fprivate.js', '/Box/private.js', 'ASSETS/app.js', '.canvas-notes/server.json', '.canvas-notes/session-secret',
      'assets/../.canvas-notes/server.json', 'assets/%00app.js', 'assets/..%5cBox%5cprivate.js',
    ];
    for (const name of no) {
      const r = await load(s, `/embed/${pass}/${name}`);
      assert.ok([400, 401, 404].includes(r.status), `${name} ${r.status}`);
      assert.ok(!/secret note|PNG|PDF|var |a,b/.test(r.text), name);
    }
    // Nor does it open anything but embedded files.
    for (const where of [`/files/${pass}/assets/app.js`, `/${pass}/assets/app.js`, `/api/page?name=Secret&${pass}`, `/api/${pass}/pages`]) {
      assert.notEqual((await load(s, where)).status, 200, where);
    }
  });

  test('an embedded page at the top of the notes folder gets only the files beside it', async () => {
    for (const where of ['/embed/top.html', '/embed//top.html', '/embed/./top.html', '/embed///top.html']) {
      const address = await passFor(s, jar, where);
      const pass = /^\/embed\/(~t[^/]+)\/top\.html$/.exec(address)[1];
      assert.equal((await load(s, `/embed/${pass}/top.js`)).status, 200, where);
      for (const name of ['Box/private.js', 'Box%2Fprivate.js', '/Box/private.js', '%2FBox%2Fprivate.js', 'assets/app.js', 'Secret.md']) {
        assert.equal((await load(s, `/embed/${pass}/${name}`)).status, 401, `${where} ${name}`);
      }
    }
    // The same through a folder written as one piece.
    const pass = /^\/embed\/(~t[^/]+)\//.exec(await passFor(s, jar, '/embed/assets%2Fdemo.html'))[1];
    assert.equal((await load(s, `/embed/${pass}/assets/app.js`)).status, 200);
    for (const name of ['Box%2Fprivate.js', 'Box/private.js', 'top.js']) assert.equal((await load(s, `/embed/${pass}/${name}`)).status, 401, name);
  });

  test('a pass that leaks is worth nothing to anyone else, and ends when its owner signs out', async (t) => {
    const other = await start(t, { vault: embedVault() });
    const owner = overHttps('my-mac.tail1234.ts.net', '100.64.0.1');
    const mine = await signedIn(other, { headers: owner });
    const address = await passFor(other, mine, '/embed/assets/demo.html', { ...owner, 'Sec-Fetch-Site': 'same-origin' });
    const script = address.replace('demo.html', 'app.js');
    const at = (forwarded) => ({ headers: { ...owner, Origin: null, 'X-Forwarded-For': forwarded } });
    assert.equal((await load(other, script, at('100.64.0.1'))).status, 200);
    assert.equal((await load(other, script, at('100.64.0.66'))).status, 401, 'another device in the tailnet');
    assert.equal((await load(other, script)).status, 401, 'somebody who reaches the port directly');
    const viewed = await other.page(address, { headers: { Host: owner.Host, 'X-Forwarded-For': '100.64.0.66', 'X-Forwarded-Proto': 'https' } });
    assert.equal(viewed.headers.location, '/login?next=%2Fembed%2Fassets%2Fdemo.html', 'the sign-in page, and no trace of the pass');

    const changed = [address.replace(/~t./, '~tz'), address.replace('.1.', '.0.'), address.replace(/(~t[^/]{60})(.)/, (_all, start, letter) => start + (letter === '_' ? '-' : '_'))];
    for (const bad of changed) assert.equal((await load(other, bad.replace('demo.html', 'app.js'), at('100.64.0.1'))).status, 401, bad);

    other.advance(13 * 60 * MINUTE);
    assert.equal((await load(other, script, at('100.64.0.1'))).status, 401, 'half a day later');
    const fresh = await passFor(other, mine, address, { ...owner, 'Sec-Fetch-Site': 'same-origin' });
    assert.notEqual(fresh, address, 'opened again by its owner it gets a new one');
    const again = fresh.replace('demo.html', 'app.js');
    assert.equal((await load(other, again, at('100.64.0.1'))).status, 200);
    await other.api('POST', '/logout', {}, { cookie: mine, headers: owner });
    assert.equal((await load(other, again, at('100.64.0.1'))).status, 401, 'signed out');
  });

  test('a new password ends the passes too, and without a password an old address still leads to the file', async (t) => {
    const own = await start(t, { vault: embedVault() });
    const script = (await passFor(own, await signedIn(own))).replace('demo.html', 'app.js');
    assert.equal((await load(own, script)).status, 200);
    await setPassword(own.vault, 'another password');
    own.advance(5000);
    assert.equal((await load(own, script)).status, 401);
    await command(['--clear-password', '--vault', own.vault]);
    own.advance(5000);
    assert.equal((await load(own, script)).status, 200);
    assert.equal((await load(own, '/embed/assets/app.js')).status, 200);
    const page = await own.ask('GET', script.replace('app.js', 'demo.html'), { headers: frame(own) });
    assert.match(page.headers.location, /^\/embed\/~o[\w-]{43}\/assets\/demo\.html$/);
    assert.ok((await own.ask('GET', page.headers.location, { headers: frame(own) })).text.includes('hello'));
  });

  test('other files of the signed-in person open without a pass, deep folders too', async () => {
    const deep = `${'d/'.repeat(12)}x.html`;
    fs.mkdirSync(path.dirname(s.file(deep)), { recursive: true });
    fs.writeFileSync(s.file(deep), 'deep');
    const address = await passFor(s, jar, `/embed/${deep}`);
    assert.equal((await s.ask('GET', address, { headers: frame(s) })).status, 200);
    const pass = /~t[^/]+/.exec(address)[0];
    for (const where of ['/embed/assets/taxes.pdf', `/embed/${pass}/assets/taxes.pdf`, '/embed/assets/notes.md', '/files/assets/taxes.pdf']) {
      const r = await s.ask('GET', where, { cookie: jar, headers: { ...PAGE_VIEW, 'Sec-Fetch-Site': 'same-origin' } });
      assert.equal(r.status, 200, where);
      assert.equal(r.headers['cross-origin-resource-policy'], 'same-origin', where);
    }
  });
});

// ---------------------------------------------------------------------------
describe('files of the notes in a page of another site', () => {
  // Sec-Fetch-Site is not sent to http://192.168.1.20, so there a browser has to be told
  // not to hand these to a foreign <img> or <script>.
  const policy = async (s, where, options) => (await s.ask('GET', where, options)).headers['cross-origin-resource-policy'];
  function withFiles() {
    const vault = newVault();
    for (const [name, text] of Object.entries({ 'assets/demo.html': 'the embed', 'assets/data.js': 'var x;', 'assets/lib/x.css': 'b{}', 'Box/shared.js': 'var y;' })) {
      fs.mkdirSync(path.dirname(path.join(vault, name)), { recursive: true });
      fs.writeFileSync(path.join(vault, name), text);
    }
    return vault;
  }

  test('browsers are told to keep them to this app', async (t) => {
    const s = await start(t, { vault: withFiles() });
    for (const where of ['/', '/js/app.js', '/files/assets/data.js', '/files/nothing.png', '/embed/assets/data.js', '/embed/assets/demo.html', '/api/pages', '/api/page?name=Secret', '/login/status', '/healthz']) {
      assert.equal(await policy(s, where), 'same-origin', where);
    }
    assert.match((await s.ask('GET', '/files/assets/demo.html')).headers['content-security-policy'], /frame-ancestors 'self'/, 'nor may another site show them in a frame');
    assert.equal((await s.ask('GET', '/api/page?name=Secret')).headers['cache-control'], 'no-store', 'notes are not kept in the browser cache');
  });

  // An embedded file is another site to the browser, like any website. What it asks for next
  // to itself is told from the rest by a key in its address, which no website knows.
  test('an embedded file gets a key, and what it loads with that key is let through', async (t) => {
    const vault = withFiles();
    let s = await start(t, { vault });
    const opened = await s.ask('GET', '/embed/assets/demo.html?scheme=dark');
    assert.equal(opened.status, 302);
    assert.equal(opened.headers['cache-control'], 'no-store');
    const address = opened.headers.location;
    assert.match(address, /^\/embed\/~o[\w-]{43}\/assets\/demo\.html\?scheme=dark$/);
    const beside = (name) => new URL(name, `http://x${address}`).pathname;
    const works = async () => {
      for (const [name, text] of Object.entries({ 'demo.html?scheme=dark': 'the embed', 'data.js': 'var x;', 'lib/x.css': 'b{}', '../Box/shared.js': 'var y;' })) {
        const r = await s.ask('GET', beside(name));
        assert.equal(r.status, 200, name);
        assert.ok(r.text.includes(text), name);
        assert.equal(r.headers['cross-origin-resource-policy'], undefined, name);
        assert.equal(r.headers['access-control-allow-origin'], undefined, `${name} can be used, not read`);
      }
    };
    await works();

    const wrong = (name) => beside(name).replace(/(?<=~o)./, (c) => (c === 'A' ? 'B' : 'A'));
    assert.equal(await policy(s, wrong('data.js')), 'same-origin', 'a made-up key is none');
    assert.equal((await s.ask('GET', wrong('demo.html'))).headers.location, beside('demo.html'), 'and an embedded file is sent on to the right one');
    for (const name of ['.canvas-notes/session-secret', '../.canvas-notes/session-secret', '%2e%2e/%2e%2e/%2e%2e/etc/hosts']) {
      assert.equal((await s.ask('GET', beside(name))).status, 404, `${name} stays closed`);
    }

    // Pages that were open keep working when the app is started again.
    await s.stop();
    s = await start(t, { vault });
    await works();
    // With a password it takes a pass.
    await setPassword(vault, PASSWORD);
    s.advance(5000);
    for (const name of ['demo.html', 'data.js']) assert.equal((await s.ask('GET', beside(name))).status, 401, name);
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
      if (!WINDOWS) assert.equal(fs.statSync(s.file('.canvas-notes', name)).mode & 0o777, 0o600, name);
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
    const port = await new Promise((resolve) => {
      const hold = () => taken.listen(takePort(), '127.0.0.1');
      taken.on('error', hold); // another program has it
      taken.once('listening', () => resolve(taken.address().port));
      hold();
    });
    t.after(() => { taken.close(); ports.add(port); });
    for (const strict of [{ args: ['--strict-port'] }, { env: { STRICT_PORT: '1' } }]) {
      const r = await command(['--vault', newVault(), '--port', String(port), ...(strict.args || [])], { env: strict.env });
      assert.equal(r.code, 1);
      assert.match(r.out, new RegExp(`Port ${port} is already in use`));
    }
    const s = await start(t, { port });
    ports.delete(port);
    const isTaken = (p) => new Promise((resolve) => { const c = net.connect(p, '127.0.0.1', () => { c.destroy(); resolve(true); }).on('error', () => resolve(false)); });
    assert.ok(s.port > port);
    for (let p = port + 1; p < s.port; p += 1) assert.ok(await isTaken(p), `${p} was free, and it took ${s.port}`);
    assert.equal(s.out().split('running at').length, 2, 'it says so once');
  });

  test('what it says about who can reach it', async (t) => {
    const has = (s, ...parts) => { for (const part of parts) assert.ok(s.out().includes(part), `${part}\n${s.out()}`); };
    const hasNot = (s, ...parts) => { for (const part of parts) assert.ok(!s.out().includes(part), `${part}\n${s.out()}`); };

    const here = await start(t);
    has(here, `running at http://127.0.0.1:${here.port}/`, 'Open to: this computer only.', 'Password: off.');
    hasNot(here, 'WARNING', 'Ignored');

    const network = await start(t, { args: ['--host', '0.0.0.0'] });
    has(network, `running at http://127.0.0.1:${network.port}/`, 'Open to: every device that can reach this computer on the network.',
      'WARNING: no password is set.', 'can read and change these notes', `node server.js --set-password --vault '${network.vault}'`);
    const guarded = await start(t, { env: { HOST: '0.0.0.0', NOTES_PASSWORD: PASSWORD } });
    has(guarded, 'every device', 'Password: on (from NOTES_PASSWORD).');
    hasNot(guarded, 'WARNING', PASSWORD, 'short');
    const short = await start(t, { env: { NOTES_PASSWORD: 'abc' } });
    has(short, 'Password: on', 'It is short');
    hasNot(short, 'abc');

    const box = { CANVAS_NOTES_CONTAINER: '1' };
    const container = await start(t, { env: { ...box, HOST: '0.0.0.0' } });
    has(container, 'It runs in a container: open the address you published it at', 'WARNING: no password is set.', 'NOTES_PASSWORD in the .env file');
    const beside = await start(t, { env: { ...box, HOST: '127.0.0.1' } });
    has(beside, 'It runs in a container and listens only inside it', 'Password: off.');
    hasNot(beside, 'published', 'WARNING');
  });

  test('HOST counts only when it is an address: some shells put the name of the computer in it', async (t) => {
    const named = await start(t, { env: { HOST: os.hostname() } });
    assert.match(named.out(), /Open to: this computer only/);
    assert.match(named.out(), /Ignored HOST="/);
    const local = await start(t, { args: ['--host', 'localhost'], host: 'localhost' });
    assert.match(local.out(), new RegExp(`running at http://localhost:${local.port}/`));
    assert.match(local.out(), /Open to: this computer only/);
    assert.equal((await local.ask('GET', '/healthz')).status, 200);
  });

  test('SIGTERM: a save that arrived is finished, also when the sender has gone', { skip: NO_SIGNALS }, async (t) => {
    const s = await start(t, { env: { TEST_SLOW_WRITES: '1' } });
    const content = 'sent just before the connection was lost';
    const body = JSON.stringify({ content });
    const req = http.request({
      host: s.host, port: s.port, method: 'PUT', path: '/api/page?name=Secret', agent: false,
      headers: { ...ownPage(s), 'Content-Type': 'application/json', 'Content-Length': body.length },
    });
    req.on('error', () => {});
    const unfinished = () => fs.readdirSync(s.vault).filter((name) => name.endsWith('.tmp'));
    req.end(body);
    assert.ok(await until(() => unfinished().length), 'the new text is being written');
    req.destroy();
    await sleep(50); // time for the server to hear that the sender has gone
    assert.ok(unfinished().length, 'and still is');
    s.child.kill('SIGTERM');
    assert.deepEqual(await s.gone, { code: 0, signal: null });
    assert.equal(s.read('Secret.md'), content);
    assert.deepEqual(unfinished(), []);
  });

  test('SIGTERM: a save under way is finished, and an open event stream does not hold it up', { skip: NO_SIGNALS }, async (t) => {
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

  test('SIGTERM with nothing to do but an open event stream: gone within a second', { skip: NO_SIGNALS }, async (t) => {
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

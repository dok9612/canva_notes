// API tests for the Canvas Notes server: every route, against the real server and a
// throwaway notes folder. No dependencies:  node --test test/api.test.js
'use strict';
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const WINDOWS = process.platform === 'win32';
const FIRST_PORT = Number(process.env.TEST_PORT) || 4801;
const SERVER = path.join(__dirname, '..', 'server.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const servers = [];

// Start the real server on a fresh notes folder. prepare(vault) can fill it first, and env
// can be a function of the folder around it.
async function start({ prepare, env } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-notes-api-'));
  const vault = path.join(home, 'vault');
  fs.mkdirSync(vault);
  if (prepare) prepare(vault, home);
  // The first port that no running server of ours has. If some other program has it, the
  // server tries the next one, and says which it got.
  let wanted = FIRST_PORT;
  while (servers.some((s) => s.running() && s.port === wanted)) wanted += 1;
  const child = spawn(process.execPath, [SERVER, '--vault', vault, '--port', String(wanted)], {
    stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...(typeof env === 'function' ? env(home) : env) },
  });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  const end = Date.now() + 8000;
  let port = 0;
  while (!port) {
    const m = /running at http:\/\/127\.0\.0\.1:(\d+)\//.exec(out);
    if (m) port = Number(m[1]);
    else if (child.exitCode !== null || Date.now() > end) throw new Error(`server did not start: ${out}${err}`);
    else await sleep(25);
  }
  const base = `http://127.0.0.1:${port}`;
  // Like the app's own fetch: JSON in, JSON out, same-origin.
  const call = async (method, url, body, headers = {}) => {
    const init = { method, headers: { Origin: base, ...headers } };
    if (method === 'GET') delete init.headers.Origin;
    if (Buffer.isBuffer(body)) {
      init.body = body;
      init.headers['Content-Type'] = 'application/octet-stream';
    } else if (body !== undefined) {
      init.body = JSON.stringify(body);
      init.headers['Content-Type'] = 'application/json';
    }
    const res = await fetch(base + url, init);
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, json, text };
  };
  const server = {
    home, vault, base, port, call,
    pid: child.pid,
    running: () => child.exitCode === null,
    stderr: () => err,
    get: (url) => call('GET', url),
    post: (url, body) => call('POST', url, body),
    put: (url, body) => call('PUT', url, body),
    del: (url) => call('DELETE', url),
    pages: async () => (await call('GET', '/api/pages')).json,
    page: (id) => call('GET', `/api/page?name=${encodeURIComponent(id)}`),
    save: (id, content, baseRev) => call('PUT', `/api/page?name=${encodeURIComponent(id)}`, { content, baseRev }),
    file: (...rel) => path.join(vault, ...rel),
    has: (...rel) => fs.existsSync(path.join(vault, ...rel)),
    read: (...rel) => fs.readFileSync(path.join(vault, ...rel), 'utf8'),
    order: () => JSON.parse(fs.readFileSync(path.join(vault, '.canvas-notes', 'order.json'), 'utf8')),
    stop: () => new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', resolve);
      child.kill();
    }),
  };
  servers.push(server);
  return server;
}

after(async () => {
  await Promise.all(servers.map((s) => s.stop()));
  for (const s of servers) fs.rmSync(s.home, { recursive: true, force: true });
});

// Every file under a directory with its contents, to prove nothing changed. A link is
// noted as a link, not followed.
function snapshot(dir) {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      const rel = path.relative(dir, full);
      if (e.isDirectory()) { out[`${rel}/`] = ''; walk(full); }
      else out[rel] = e.isSymbolicLink() ? `-> ${fs.readlinkSync(full)}` : fs.readFileSync(full, 'utf8');
    }
  };
  walk(dir);
  return out;
}

// Listen to the server's change events.
function events(server) {
  let count = 0;
  let waiting = null;
  let opened;
  const ready = new Promise((r) => { opened = r; });
  const req = http.get(`${server.base}/api/events`, (res) => {
    res.setEncoding('utf8');
    res.on('data', (chunk) => {
      if (chunk.includes('retry:')) opened();
      const n = chunk.split('event: change').length - 1;
      if (!n) return;
      count += n;
      if (waiting) { waiting(true); waiting = null; }
    });
  });
  req.on('error', () => {});
  return {
    ready,
    count: () => count,
    // True if a change event arrives within ms (events already seen do not count).
    next: (ms = 3000) => new Promise((resolve) => {
      const timer = setTimeout(() => { waiting = null; resolve(false); }, ms);
      waiting = (v) => { clearTimeout(timer); resolve(v); };
    }),
    close: () => req.destroy(),
  };
}

// Send a request by hand: a body in pieces, with the option to hang up half way.
function raw(server, method, url, headers, pieces = [], { hangUp = false } = {}) {
  return new Promise((resolve) => {
    const options = { host: '127.0.0.1', port: server.port, method, path: url, headers: { Origin: server.base, ...headers } };
    const req = http.request(options, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { text += d; });
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('error', (err) => resolve({ status: 0, text: err.code }));
    for (const piece of pieces) req.write(piece);
    if (hangUp) setTimeout(() => req.destroy(), 100);
    else req.end();
  });
}

// Wait until something is true, for a while.
async function until(check, ms = 4000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(25)) if (await check()) return true;
  return false;
}

// Taking away permission means nothing to the administrator, or on Windows.
const needsUser = process.platform === 'win32' || process.getuid() === 0 ? 'needs a normal user' : false;

const BOX = (id, text) => `<!-- box id=${id} x=80 y=120 w=480 -->\n${text}\n`;

const DEFAULTS = {
  theme: 'dark', embedTheme: true, snap: true, boxBorder: 'none',
  codeLang: 'python', closeBrackets: true, autocomplete: true, lineNumbers: true,
};
// The settings are the defaults, apart from these. Keys added later do not break this.
function hasSettings(json, changed = {}) {
  for (const [key, value] of Object.entries({ ...DEFAULTS, ...changed })) assert.equal(json[key], value, key);
}

// ---------------------------------------------------------------------------
describe('folders, tree and order', () => {
  let s;
  before(async () => { s = await start(); });

  test('a fresh notes folder lists the Welcome page in the new shape', async () => {
    const { status, json } = await s.get('/api/pages');
    assert.equal(status, 200);
    assert.equal(typeof json.vault, 'string');
    assert.deepEqual(json.pages, ['Welcome']);
    assert.deepEqual(json.folders, []);
    assert.equal(json.tree.length, 1);
    assert.deepEqual({ ...json.tree[0], mtime: 0 }, { type: 'page', id: 'Welcome', name: 'Welcome', mtime: 0 });
    assert.ok(Number.isInteger(json.tree[0].mtime) && json.tree[0].mtime > 1.6e12);
  });

  test('POST /api/folder makes real directories with unique names', async () => {
    let r = await s.post('/api/folder', {});
    assert.equal(r.status, 201);
    assert.deepEqual(r.json, { id: 'New folder' });
    assert.deepEqual((await s.post('/api/folder', {})).json, { id: 'New folder 2' });
    assert.deepEqual((await s.post('/api/folder', { name: 'new FOLDER' })).json, { id: 'new FOLDER 3' });
    r = await s.post('/api/folder', { name: 'DSA' });
    assert.deepEqual(r.json, { id: 'DSA' });
    assert.deepEqual((await s.post('/api/folder', { name: 'Trees', parent: 'DSA' })).json, { id: 'DSA/Trees' });
    assert.ok(fs.statSync(s.file('DSA', 'Trees')).isDirectory());
    const listed = await s.pages();
    assert.deepEqual(listed.folders, ['New folder', 'New folder 2', 'new FOLDER 3', 'DSA', 'DSA/Trees']);
    assert.deepEqual(listed.tree.find((n) => n.id === 'DSA'), {
      type: 'folder', id: 'DSA', name: 'DSA', children: [{ type: 'folder', id: 'DSA/Trees', name: 'Trees', children: [] }],
    });
    for (const id of ['New folder', 'New folder 2', 'new FOLDER 3']) assert.equal((await s.del(`/api/folder?name=${encodeURIComponent(id)}`)).status, 200);
  });

  test('folders nest three deep and no deeper', async () => {
    assert.equal((await s.post('/api/folder', { name: 'Deep', parent: 'DSA/Trees' })).json.id, 'DSA/Trees/Deep');
    const r = await s.post('/api/folder', { name: 'Deeper', parent: 'DSA/Trees/Deep' });
    assert.equal(r.status, 400);
    assert.match(r.json.error, /3 deep/);
    assert.ok(!s.has('DSA', 'Trees', 'Deep', 'Deeper'));
    // A page can still live in the deepest folder.
    assert.equal((await s.post('/api/page', { name: 'Leaf', folder: 'DSA/Trees/Deep' })).json.name, 'DSA/Trees/Deep/Leaf');
  });

  test('the top-level assets folder is reserved, in any case', async () => {
    for (const name of ['assets', 'Assets', 'ASSETS']) {
      const r = await s.post('/api/folder', { name });
      assert.equal(r.status, 400, name);
    }
    assert.equal((await s.post('/api/folder', { name: 'Elsewhere' })).status, 201);
    assert.equal((await s.post('/api/folder/rename', { from: 'Elsewhere', to: 'Assets' })).status, 400);
    assert.equal((await s.post('/api/page', { name: 'x', folder: 'assets' })).status, 404);
    assert.equal((await s.post('/api/page', { name: 'assets/x' })).status, 404);
    assert.equal((await s.post('/api/page/move', { name: 'Welcome', folder: 'assets' })).status, 404);
    assert.ok(!(await s.pages()).folders.some((f) => f.toLowerCase() === 'assets'));
    // Inside a folder the name is free, and a page may be called assets.
    assert.equal((await s.post('/api/folder', { name: 'assets', parent: 'Elsewhere' })).json.id, 'Elsewhere/assets');
    assert.equal((await s.post('/api/page', { name: 'assets' })).json.name, 'assets');
    assert.ok(s.has('assets.md') && fs.statSync(s.file('assets')).isDirectory());
    await s.del('/api/page?name=assets');
    await s.del('/api/folder?name=Elsewhere');
  });

  test('POST /api/page creates pages in folders, with unique names and a rev', async () => {
    let r = await s.post('/api/page', { name: 'Binary Search', folder: 'DSA', content: 'lo hi mid' });
    assert.equal(r.status, 201);
    assert.equal(r.json.name, 'DSA/Binary Search');
    assert.equal(typeof r.json.rev, 'string');
    assert.equal(s.read('DSA', 'Binary Search.md'), 'lo hi mid');
    assert.equal((await s.page('DSA/Binary Search')).json.rev, r.json.rev);

    assert.equal((await s.post('/api/page', { folder: 'DSA' })).json.name, 'DSA/Untitled');
    assert.equal((await s.post('/api/page', { folder: 'DSA' })).json.name, 'DSA/Untitled 2');
    // The same name in another case is the same file on a Mac, so it gets a new name too.
    assert.equal((await s.post('/api/page', { name: 'untitled', folder: 'DSA' })).json.name, 'DSA/untitled 3');
    assert.equal((await s.post('/api/page', { name: 'BINARY search', folder: 'DSA', content: 'other' })).json.name, 'DSA/BINARY search 2');
    assert.equal(s.read('DSA', 'Binary Search.md'), 'lo hi mid');

    // Without a folder, a path in the name picks the folder.
    assert.equal((await s.post('/api/page', { name: 'DSA/Graphs' })).json.name, 'DSA/Graphs');
    // With a folder, the name is only a name: a slash in it is cleaned away.
    assert.equal((await s.post('/api/page', { name: 'a/b', folder: 'DSA' })).json.name, 'DSA/a b');
    r = await s.post('/api/page', { name: 'x', folder: 'Nowhere' });
    assert.equal(r.status, 404);
    assert.equal((await s.post('/api/page', { name: 'Nowhere/x' })).status, 404);
    assert.ok(!s.has('Nowhere'));
    for (const id of ['DSA/Untitled', 'DSA/Untitled 2', 'DSA/untitled 3', 'DSA/BINARY search 2', 'DSA/a b']) {
      assert.equal((await s.del(`/api/page?name=${encodeURIComponent(id)}`)).status, 200, id);
    }
  });

  test('"after" places a new page right after a sibling', async () => {
    await s.post('/api/page', { name: 'Arrays', folder: 'DSA', after: 'DSA/Binary Search' });
    const dsa = (await s.pages()).tree.find((n) => n.id === 'DSA');
    assert.deepEqual(dsa.children.map((c) => c.id), ['DSA/Trees', 'DSA/Binary Search', 'DSA/Arrays', 'DSA/Graphs']);
    // A sibling from another folder is ignored: the page goes to the end.
    await s.post('/api/page', { name: 'Zed', after: 'DSA/Binary Search' });
    assert.equal((await s.pages()).tree.at(-1).id, 'Zed');
    await s.del('/api/page?name=Zed');
  });

  test('pages and folders come back depth-first, in sidebar order', async () => {
    const listed = await s.pages();
    assert.deepEqual(listed.pages, ['Welcome', 'DSA/Trees/Deep/Leaf', 'DSA/Binary Search', 'DSA/Arrays', 'DSA/Graphs']);
    assert.deepEqual(listed.folders, ['DSA', 'DSA/Trees', 'DSA/Trees/Deep']);
  });

  test('PUT /api/order reorders one folder and answers like GET /api/pages', async () => {
    let r = await s.put('/api/order', { parent: 'DSA', order: ['Graphs', 'Trees/', 'Arrays', 'Binary Search'] });
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.json).sort(), ['folders', 'pages', 'tree', 'vault']);
    assert.deepEqual(r.json.pages, ['Welcome', 'DSA/Graphs', 'DSA/Trees/Deep/Leaf', 'DSA/Arrays', 'DSA/Binary Search']);
    assert.deepEqual(s.order().order.DSA, ['Graphs', 'Trees/', 'Arrays', 'Binary Search']);
    assert.equal(s.order().version, 2);

    // The root, in the old form (no parent): folders end in "/".
    r = await s.put('/api/order', { order: ['DSA/', 'Welcome'] });
    assert.deepEqual(r.json.tree.map((n) => n.id), ['DSA', 'Welcome']);
    assert.deepEqual(s.order().order[''], ['DSA/', 'Welcome']);

    // Children left out sort after the listed ones by name; unknown names are dropped;
    // a full id is forgiven.
    r = await s.put('/api/order', { parent: 'DSA', order: ['DSA/Binary Search', 'ghost', 42, 'Binary Search'] });
    assert.deepEqual(r.json.tree[0].children.map((c) => c.name), ['Binary Search', 'Arrays', 'Graphs', 'Trees']);
    assert.deepEqual(s.order().order.DSA, ['Binary Search']);

    assert.equal((await s.put('/api/order', { parent: 'Nowhere', order: [] })).status, 404);
    assert.equal((await s.put('/api/order', { parent: 'DSA' })).status, 400);
    assert.equal((await s.put('/api/order', { parent: '../', order: [] })).status, 404);
    await s.put('/api/order', { order: ['Welcome', 'DSA/'] });
    await s.put('/api/order', { parent: 'DSA', order: ['Trees/', 'Binary Search', 'Arrays', 'Graphs'] });
  });

  test('renaming a page keeps its place; a new folder in "to" moves it', async () => {
    let r = await s.post('/api/page/rename', { from: 'DSA/Binary Search', to: 'DSA/Bisect' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { name: 'DSA/Bisect' });
    assert.ok(s.has('DSA', 'Bisect.md') && !s.has('DSA', 'Binary Search.md'));
    assert.deepEqual(s.order().order.DSA, ['Trees/', 'Bisect', 'Arrays', 'Graphs']);

    r = await s.post('/api/page/rename', { from: 'DSA/Bisect', to: 'DSA/Trees/Binary Search' });
    assert.deepEqual(r.json, { name: 'DSA/Trees/Binary Search' });
    assert.ok(s.has('DSA', 'Trees', 'Binary Search.md'));
    assert.deepEqual(s.order().order.DSA, ['Trees/', 'Arrays', 'Graphs']);
    assert.deepEqual(s.order().order['DSA/Trees'], ['Deep/', 'Binary Search']);

    r = await s.post('/api/page/rename', { from: 'DSA/Trees/Binary Search', to: 'Binary Search' });
    assert.deepEqual(r.json, { name: 'Binary Search' });
    assert.deepEqual(s.order().order[''], ['Welcome', 'DSA/', 'Binary Search']);
    await s.post('/api/page/rename', { from: 'Binary Search', to: 'DSA/Binary Search' });
    await s.put('/api/order', { parent: 'DSA', order: ['Trees/', 'Binary Search', 'Arrays', 'Graphs'] });

    assert.equal((await s.post('/api/page/rename', { from: 'DSA/Nope', to: 'DSA/Yes' })).status, 404);
    assert.equal((await s.post('/api/page/rename', { from: 'DSA/Arrays', to: 'Nowhere/Arrays' })).status, 404);
    assert.equal((await s.post('/api/page/rename', { from: 'DSA/Arrays', to: 'DSA/' })).status, 400);
    assert.deepEqual((await s.post('/api/page/rename', { from: 'DSA/Arrays', to: 'DSA/Arrays' })).json, { name: 'DSA/Arrays' });
  });

  test('a rename never overwrites: clashes are 409, in any case', async () => {
    const before = s.read('DSA', 'Graphs.md');
    await s.save('DSA/Arrays', 'arrays text');
    for (const to of ['DSA/Graphs', 'DSA/graphs', 'DSA/GRAPHS']) {
      const r = await s.post('/api/page/rename', { from: 'DSA/Arrays', to });
      assert.equal(r.status, 409, to);
      assert.match(r.json.error, /already exists/);
    }
    assert.equal((await s.post('/api/page/rename', { from: 'Welcome', to: 'DSA/graphs' })).status, 409);
    assert.equal(s.read('DSA', 'Graphs.md'), before);
    assert.equal(s.read('DSA', 'Arrays.md'), 'arrays text');
  });

  test('a case-only rename works and really renames the file', async () => {
    const r = await s.post('/api/page/rename', { from: 'DSA/Arrays', to: 'DSA/ARRAYS' });
    assert.deepEqual(r.json, { name: 'DSA/ARRAYS' });
    assert.ok(fs.readdirSync(s.file('DSA')).includes('ARRAYS.md'));
    assert.ok(!fs.readdirSync(s.file('DSA')).includes('Arrays.md'));
    assert.equal(s.read('DSA', 'ARRAYS.md'), 'arrays text');
    assert.deepEqual(s.order().order.DSA, ['Trees/', 'Binary Search', 'ARRAYS', 'Graphs']);
    await s.post('/api/page/rename', { from: 'DSA/ARRAYS', to: 'DSA/Arrays' });
    assert.ok(fs.readdirSync(s.file('DSA')).includes('Arrays.md'));
  });

  test('POST /api/page/move puts a page in a folder at an index', async () => {
    let r = await s.post('/api/page/move', { name: 'DSA/Graphs', folder: '', index: 0 });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { name: 'Graphs' });
    assert.deepEqual((await s.pages()).tree.map((n) => n.id), ['Graphs', 'Welcome', 'DSA']);
    assert.deepEqual(s.order().order.DSA, ['Trees/', 'Binary Search', 'Arrays']);

    r = await s.post('/api/page/move', { name: 'Graphs', folder: 'DSA', index: 1 });
    assert.deepEqual(r.json, { name: 'DSA/Graphs' });
    assert.deepEqual(s.order().order.DSA, ['Trees/', 'Graphs', 'Binary Search', 'Arrays']);
    assert.deepEqual(s.order().order[''], ['Welcome', 'DSA/']);

    // Within its own folder a move is a reorder; without an index it changes nothing.
    r = await s.post('/api/page/move', { name: 'DSA/Graphs', folder: 'DSA', index: 99 });
    assert.deepEqual(r.json, { name: 'DSA/Graphs' });
    assert.deepEqual(s.order().order.DSA, ['Trees/', 'Binary Search', 'Arrays', 'Graphs']);
    await s.post('/api/page/move', { name: 'DSA/Graphs', folder: 'DSA' });
    assert.deepEqual(s.order().order.DSA, ['Trees/', 'Binary Search', 'Arrays', 'Graphs']);

    // No index: the end of the new folder.
    r = await s.post('/api/page/move', { name: 'DSA/Graphs', folder: 'DSA/Trees' });
    assert.deepEqual(r.json, { name: 'DSA/Trees/Graphs' });
    assert.equal(s.order().order['DSA/Trees'].at(-1), 'Graphs');
    await s.post('/api/page/move', { name: 'DSA/Trees/Graphs', folder: 'DSA' });

    await s.post('/api/page', { name: 'graphs', content: 'root one' });
    r = await s.post('/api/page/move', { name: 'DSA/Graphs', folder: '' });
    assert.equal(r.status, 409);
    assert.equal(s.read('graphs.md'), 'root one');
    assert.ok(s.has('DSA', 'Graphs.md'));
    await s.del('/api/page?name=graphs');
    assert.equal((await s.post('/api/page/move', { name: 'DSA/Graphs', folder: 'Nowhere' })).status, 404);
    assert.equal((await s.post('/api/page/move', { name: 'DSA/Nope', folder: '' })).status, 404);
  });

  test('POST /api/page/duplicate makes "X copy" right after X', async () => {
    await s.save('DSA/Graphs', BOX('g1', 'graph notes'));
    let r = await s.post('/api/page/duplicate', { name: 'DSA/Graphs' });
    assert.equal(r.status, 201);
    assert.equal(r.json.name, 'DSA/Graphs copy');
    assert.equal(s.read('DSA', 'Graphs copy.md'), BOX('g1', 'graph notes'));
    r = await s.post('/api/page/duplicate', { name: 'DSA/Graphs' });
    assert.equal(r.json.name, 'DSA/Graphs copy 2');
    assert.deepEqual(s.order().order.DSA, ['Trees/', 'Binary Search', 'Arrays', 'Graphs', 'Graphs copy 2', 'Graphs copy']);
    assert.equal((await s.post('/api/page/duplicate', { name: 'DSA/Nope' })).status, 404);
    await s.del(`/api/page?name=${encodeURIComponent('DSA/Graphs copy')}`);
    await s.del(`/api/page?name=${encodeURIComponent('DSA/Graphs copy 2')}`);
  });

  test('renaming a folder carries its pages and its order along', async () => {
    await s.put('/api/order', { parent: 'DSA/Trees', order: ['Deep/'] });
    let r = await s.post('/api/folder/rename', { from: 'DSA', to: 'Algorithms' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { id: 'Algorithms' });
    const listed = await s.pages();
    assert.deepEqual(listed.folders, ['Algorithms', 'Algorithms/Trees', 'Algorithms/Trees/Deep']);
    assert.deepEqual(listed.pages, ['Welcome', 'Algorithms/Trees/Deep/Leaf', 'Algorithms/Binary Search', 'Algorithms/Arrays', 'Algorithms/Graphs']);
    const order = s.order().order;
    assert.deepEqual(order[''], ['Welcome', 'Algorithms/']);
    assert.deepEqual(order.Algorithms, ['Trees/', 'Binary Search', 'Arrays', 'Graphs']);
    assert.deepEqual(order['Algorithms/Trees'], ['Deep/']);
    assert.ok(!Object.keys(order).some((k) => k === 'DSA' || k.startsWith('DSA/')));

    // Case-only rename.
    r = await s.post('/api/folder/rename', { from: 'Algorithms', to: 'ALGORITHMS' });
    assert.deepEqual(r.json, { id: 'ALGORITHMS' });
    assert.ok(fs.readdirSync(s.vault).includes('ALGORITHMS'));
    r = await s.post('/api/folder/rename', { from: 'ALGORITHMS', to: 'DSA' });
    assert.deepEqual(r.json, { id: 'DSA' });
  });

  test('a folder can move into another, but not into itself, a clash, or too deep', async () => {
    await s.post('/api/folder', { name: 'Box' });
    let r = await s.post('/api/folder/rename', { from: 'DSA/Trees', to: 'Box/Trees' });
    assert.deepEqual(r.json, { id: 'Box/Trees' });
    assert.ok(s.has('Box', 'Trees', 'Deep', 'Leaf.md'));
    assert.deepEqual(s.order().order['Box/Trees'], ['Deep/']);
    assert.deepEqual(s.order().order.Box, ['Trees/']);
    assert.ok(!s.order().order.DSA.includes('Trees/'));

    assert.equal((await s.post('/api/folder/rename', { from: 'Box', to: 'Box/Trees/Box' })).status, 400);
    assert.equal((await s.post('/api/folder/rename', { from: 'Box', to: 'Box/Inner' })).status, 400);
    // Box holds two more levels, so it cannot go two levels down.
    await s.post('/api/folder', { name: 'Sub', parent: 'DSA' });
    r = await s.post('/api/folder/rename', { from: 'Box', to: 'DSA/Sub/Box' });
    assert.equal(r.status, 400);
    assert.match(r.json.error, /3 deep/);
    assert.ok(s.has('Box', 'Trees'));

    await s.post('/api/folder', { name: 'trees', parent: 'DSA' });
    r = await s.post('/api/folder/rename', { from: 'Box/Trees', to: 'DSA/Trees' });
    assert.equal(r.status, 409);
    assert.match(r.json.error, /already exists/);
    assert.equal((await s.post('/api/folder/rename', { from: 'Nowhere', to: 'X' })).status, 404);
    assert.equal((await s.post('/api/folder/rename', { from: '', to: 'X' })).status, 400);
    assert.equal((await s.post('/api/folder/rename', { from: 'Box', to: 'Nowhere/Box' })).status, 404);
    await s.del('/api/folder?name=DSA/trees');
    await s.del('/api/folder?name=DSA/Sub');

    // Back where it was, first in DSA (the optional index).
    r = await s.post('/api/folder/rename', { from: 'Box/Trees', to: 'DSA/Trees', index: 0 });
    assert.deepEqual(r.json, { id: 'DSA/Trees' });
    assert.deepEqual(s.order().order.DSA, ['Trees/', 'Binary Search', 'Arrays', 'Graphs']);
    await s.del('/api/folder?name=Box');
  });

  test('deleting a folder trashes it with its pages; restoring brings it all back', async () => {
    const beforeTree = (await s.pages()).tree;
    const leaf = s.read('DSA', 'Trees', 'Deep', 'Leaf.md');
    let r = await s.del('/api/folder?name=DSA');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { ok: true, pages: 4 });
    assert.ok(!s.has('DSA'));
    assert.deepEqual((await s.pages()).pages, ['Welcome']);
    assert.deepEqual((await s.pages()).folders, []);
    assert.deepEqual(Object.keys(s.order().order), ['']);

    const { items } = (await s.get('/api/trash')).json;
    const item = items.find((i) => i.from === 'DSA');
    assert.equal(item.kind, 'folder');
    assert.equal(item.name, 'DSA');
    assert.equal(item.pages, 4);
    assert.ok(!Number.isNaN(Date.parse(item.deletedAt)));
    assert.ok(fs.statSync(s.file('.trash', item.id)).isDirectory());

    r = await s.post('/api/trash/restore', { id: item.id });
    assert.equal(r.status, 200);
    assert.equal(r.json.name, 'DSA');
    assert.equal(s.read('DSA', 'Trees', 'Deep', 'Leaf.md'), leaf);
    const strip = (nodes) => nodes.map((n) => (n.children ? { id: n.id, children: strip(n.children) } : { id: n.id }));
    assert.deepEqual(strip((await s.pages()).tree), strip(beforeTree));
    assert.ok(!(await s.get('/api/trash')).json.items.some((i) => i.id === item.id));

    assert.equal((await s.del('/api/folder?name=Nowhere')).status, 404);
    assert.equal((await s.del('/api/folder?name=')).status, 400);
    assert.equal((await s.del('/api/folder')).status, 400);
    assert.ok(s.has('Welcome.md'));
  });
});

// ---------------------------------------------------------------------------
describe('path safety', () => {
  let s;
  let outside;
  before(async () => {
    s = await start({
      prepare: (vault, home) => {
        fs.writeFileSync(path.join(home, 'outside.md'), 'OUTSIDE SECRET');
        fs.mkdirSync(path.join(home, 'outdir'));
        fs.writeFileSync(path.join(home, 'outdir', 'note.md'), 'OUTSIDE SECRET');
        fs.writeFileSync(path.join(vault, 'Welcome.md'), 'welcome');
        fs.writeFileSync(path.join(vault, '.secret.md'), 'HIDDEN SECRET');
        fs.mkdirSync(path.join(vault, '.hidden'));
        fs.writeFileSync(path.join(vault, '.hidden', 'note.md'), 'HIDDEN SECRET');
        fs.mkdirSync(path.join(vault, 'assets'));
        fs.writeFileSync(path.join(vault, 'assets', 'inside.md'), 'ASSET SECRET');
        fs.mkdirSync(path.join(vault, 'Real'));
        fs.writeFileSync(path.join(vault, 'Real', 'Page.md'), 'real page');
        // Links out of the vault must not be followed.
        fs.symlinkSync(path.join(home, 'outdir'), path.join(vault, 'Linked'));
        fs.symlinkSync(path.join(home, 'outside.md'), path.join(vault, 'LinkedPage.md'));
      },
    });
    outside = path.join(s.home, 'outside');
  });

  const evil = () => [
    '../outside', '..', '.', '../', '/..', '../../outside', 'Real/../../outside', 'Real/../Welcome', 'Real/..',
    '..\\outside', '..%2foutside', '%2e%2e%2foutside', '%2e%2e/outside', './Welcome', 'Real/./Page',
    outside, `/${outside}`, '/Welcome', '//Welcome', 'Real//Page', 'Welcome/', '/',
    '.secret', '.hidden/note', '.trash/x', '.canvas-notes/order', '.canvas-notes/settings', 'Real/.secret',
    'assets/inside', 'Assets/inside', 'ASSETS/inside', 'assets', 'assets/',
    'Linked/note', 'LinkedPage', 'Welcome\u0000', '..\u0000', 'Real/Page\u0000/x', 'C:\\Windows\\win', '~/outside',
    'a/b/c/d/e/f/g/h/i/j/k/l', ' ', '',
  ];

  test('no evil id reads, writes, moves or deletes anything', async () => {
    const vaultBefore = snapshot(s.vault);
    const homeBefore = fs.readdirSync(s.home).sort();
    const q = encodeURIComponent;
    for (const id of evil()) {
      const tries = [
        ['GET', `/api/page?name=${q(id)}`],
        ['PUT', `/api/page?name=${q(id)}`, { content: 'pwned' }],
        ['DELETE', `/api/page?name=${q(id)}`],
        ['POST', '/api/page/rename', { from: id, to: 'Stolen' }],
        ['POST', '/api/page/move', { name: id, folder: '' }],
        ['POST', '/api/page/move', { name: 'Welcome', folder: id || '..' }],
        ['POST', '/api/page/duplicate', { name: id }],
        ['POST', '/api/page', { name: 'x', folder: id || '..' }],
        ['POST', '/api/folder', { name: 'x', parent: id || '..' }],
        ['POST', '/api/folder/rename', { from: id, to: 'Stolen' }],
        ['POST', '/api/folder/rename', { from: 'Real', to: `${id || '..'}/Stolen` }],
        ['DELETE', `/api/folder?name=${q(id)}`],
        ['PUT', '/api/order', { parent: id || '..', order: [] }],
        ['POST', '/api/trash/restore', { id }],
        ['DELETE', `/api/trash?id=${q(id)}`],
      ];
      for (const [method, url, body] of tries) {
        const r = await s.call(method, url, body);
        const what = `${method} ${url} ${JSON.stringify(body || '')} for ${JSON.stringify(id)}`;
        assert.ok(r.status === 400 || r.status === 404, `${what} answered ${r.status} ${r.text}`);
        assert.ok(!/SECRET/.test(r.text), `${what} leaked a file`);
      }
    }
    assert.deepEqual(snapshot(s.vault), vaultBefore);
    assert.deepEqual(fs.readdirSync(s.home).sort(), homeBefore);
    assert.equal(fs.readFileSync(`${outside}.md`, 'utf8'), 'OUTSIDE SECRET');
  });

  test('raw encoded slashes and dots in the query do not get through either', async () => {
    for (const raw of ['..%2Foutside', '%2e%2e%2Foutside', '..%5Coutside', '%252e%252e%252foutside', '.%2e/outside', 'Real%2F..%2F..%2Foutside', '%2Fetc%2Fpasswd', '%00']) {
      const r = await s.get(`/api/page?name=${raw}`);
      assert.ok(r.status === 400 || r.status === 404, `${raw} answered ${r.status}`);
      assert.ok(!/SECRET/.test(r.text));
    }
    for (const url of ['/files/..%2Foutside.md', '/files/%2e%2e/outside.md', '/files/.secret.md', '/files/.hidden/note.md', '/files/Real/..%2F..%2Foutside.md', '/embed/..%2Foutside.md']) {
      const r = await s.get(url);
      assert.equal(r.status, 404, url);
      assert.ok(!/SECRET/.test(r.text));
    }
  });

  test('new names are cleaned, so they can only ever land inside the vault', async () => {
    const homeBefore = fs.readdirSync(s.home).sort();
    const made = [];
    for (const name of ['../escape', '..\\escape', '.dotted', '/abs/olute', 'a\u0000b', '....', 'x/../../y', '. .spaced', '. . . dots', '.. .trash', '?.\u0000.canvas-notes']) {
      for (const [url, body] of [
        ['/api/page', { name, folder: '' }], ['/api/folder', { name }],
        ['/api/page/rename', { from: 'Real/Page', to: `Real/${name.replace(/\//g, '\\')}` }],
      ]) {
        const r = await s.post(url, body);
        if (r.status >= 400) { assert.equal(r.status, 400, `${url} ${name}`); continue; }
        const id = r.json.name || r.json.id;
        made.push(id);
        assert.ok(id.split('/').every((part) => part && !part.startsWith('.') && !/[\\\u0000]/.test(part)), `${name} became ${id}`);
        if (url === '/api/page/rename') await s.post(url, { from: id, to: 'Real/Page' });
      }
    }
    assert.ok(made.length > 5);
    assert.deepEqual(fs.readdirSync(s.home).sort(), homeBefore);
    assert.ok(!fs.readdirSync(s.vault).some((n) => n.startsWith('.') && !['.secret.md', '.hidden', '.canvas-notes', '.trash'].includes(n)));
    assert.equal(s.read('Real', 'Page.md'), 'real page');
  });

  test('hidden entries, assets and links out of the vault are never listed', async () => {
    const listed = await s.pages();
    assert.ok(listed.pages.includes('Welcome') && listed.pages.includes('Real/Page'));
    for (const id of [...listed.pages, ...listed.folders]) {
      assert.ok(!/secret|hidden|assets|Linked|inside/i.test(id), id);
    }
    assert.deepEqual((await s.get('/api/search?q=SECRET')).json.results, []);
  });

  test('a link in the notes folder is followed only to places inside it', async () => {
    fs.symlinkSync(path.join(s.home, 'outside.md'), s.file('assets', 'out.md'));
    fs.symlinkSync(path.join(s.home, 'outdir'), s.file('assets', 'outdir'));
    fs.symlinkSync(s.file('.secret.md'), s.file('assets', 'hidden.md'));
    fs.symlinkSync(s.file('Real', 'Page.md'), s.file('assets', 'in.md'));
    for (const base of ['/files/', '/embed/']) {
      for (const rel of ['assets/out.md', 'assets/outdir/note.md', 'assets/hidden.md', 'Linked/note.md', 'LinkedPage.md']) {
        const r = await s.get(base + rel);
        assert.equal(r.status, 404, base + rel);
        assert.ok(!/SECRET/.test(r.text));
      }
      assert.equal((await s.get(`${base}assets/in.md`)).text, 'real page');
    }
  });

  test('the app does not keep its own things, or empty the trash, outside the notes folder', async () => {
    // A notes folder copied from someone else could hold links like these.
    const t = await start({
      prepare: (vault, home) => {
        fs.writeFileSync(path.join(vault, 'Page.md'), 'p');
        fs.mkdirSync(path.join(home, 'Documents', 'Work'), { recursive: true });
        fs.writeFileSync(path.join(home, 'Documents', 'Important.md'), 'important');
        fs.writeFileSync(path.join(home, 'Documents', 'Work', 'Plan.md'), 'plan');
        fs.writeFileSync(path.join(home, 'Documents', '.index.json'), 'not ours');
        for (const name of ['.trash', 'assets', '.canvas-notes']) fs.symlinkSync(path.join(home, 'Documents'), path.join(vault, name));
      },
    });
    const before = snapshot(path.join(t.home, 'Documents'));
    assert.deepEqual((await t.get('/api/trash')).json.items, []);
    assert.deepEqual((await t.del('/api/trash')).json, { ok: true, removed: 0 });
    assert.equal((await t.del('/api/trash?id=Important.md')).status, 404);
    assert.equal((await t.post('/api/trash/restore', { id: 'Important.md' })).status, 404);
    for (const [name, r] of [
      ['.trash', await t.del('/api/page?name=Page')],
      ['assets', await t.call('POST', '/api/asset?name=a.png', Buffer.from('x'))],
      ['.canvas-notes', await t.put('/api/settings', { theme: 'light' })],
      ['.canvas-notes', await t.put('/api/order', { order: ['Page'] })],
    ]) {
      assert.equal(r.status, 400, name);
      assert.ok(r.json.error.includes(`“${name}” folder is a link`), r.json.error);
    }
    assert.equal(t.read('Page.md'), 'p');
    assert.deepEqual(snapshot(path.join(t.home, 'Documents')), before);
    await t.stop();
  });

  test('the request guards still hold', async () => {
    const json = { 'Content-Type': 'application/json' };
    const send = (headers, method = 'POST') => fetch(`${s.base}/api/page`, { method, headers, body: '{"name":"Guard"}' }).then((r) => r.status);
    assert.equal(await send(json), 403, 'no Origin');
    assert.equal(await send({ ...json, Origin: 'http://evil.example' }), 403, 'cross origin');
    assert.equal(await send({ ...json, Origin: 'null' }), 403, 'sandboxed embed');
    assert.equal(await send({ ...json, Origin: s.base, 'Sec-Fetch-Site': 'cross-site' }), 403);
    assert.equal(await send({ Origin: s.base, 'Content-Type': 'text/plain' }), 415);
    assert.equal((await s.call('POST', '/api/page', undefined, { 'Content-Type': 'application/json' })).status, 400);
    for (const body of ['null', '[]', '"x"', '{oops']) {
      const r = await fetch(`${s.base}/api/page`, { method: 'POST', headers: { ...json, Origin: s.base }, body });
      assert.equal(r.status, 400, body);
    }
    const wrongHost = await new Promise((resolve) => {
      http.get({ host: '127.0.0.1', port: s.port, path: '/api/pages', headers: { Host: 'evil.example' } }, (res) => { res.resume(); resolve(res.statusCode); });
    });
    assert.equal(wrongHost, 403);
    assert.ok(!(await s.pages()).pages.some((p) => p.startsWith('Guard')));
    assert.equal((await s.get('/api/nope')).status, 404);
    for (const odd of ['//', '/%']) assert.equal((await raw(s, 'GET', odd)).status, 400, odd);
  });
});

// ---------------------------------------------------------------------------
describe('revisions and conflicts', () => {
  let s;
  before(async () => { s = await start(); });

  test('rev follows the bytes of the file', async () => {
    const made = (await s.post('/api/page', { name: 'Rev', content: 'one' })).json;
    const got = (await s.page('Rev')).json;
    assert.deepEqual(got, { name: 'Rev', content: 'one', rev: made.rev });
    const saved = await s.save('Rev', 'two');
    assert.equal(saved.status, 200);
    assert.equal(saved.json.ok, true);
    assert.notEqual(saved.json.rev, made.rev);
    assert.equal((await s.page('Rev')).json.rev, saved.json.rev);
    // The same bytes give the same rev again; an edit on disk changes it.
    assert.equal((await s.save('Rev', 'one')).json.rev, made.rev);
    fs.writeFileSync(s.file('Rev.md'), 'edited in another app');
    const after = (await s.page('Rev')).json;
    assert.notEqual(after.rev, made.rev);
    assert.equal(after.content, 'edited in another app');
  });

  test('a save with a stale baseRev is refused with the current file', async () => {
    await s.save('Rev', 'start');
    const phone = (await s.page('Rev')).json;
    const laptop = (await s.page('Rev')).json;
    const first = await s.save('Rev', 'from the laptop', laptop.rev);
    assert.equal(first.status, 200);

    const second = await s.save('Rev', 'from the phone', phone.rev);
    assert.equal(second.status, 409);
    assert.equal(second.json.conflict, true);
    assert.equal(typeof second.json.error, 'string');
    assert.equal(second.json.content, 'from the laptop');
    assert.equal(second.json.rev, first.json.rev);
    assert.equal(s.read('Rev.md'), 'from the laptop');

    // Having seen the other side's text, the phone can save on top of it.
    const third = await s.save('Rev', 'from the laptop\nand the phone', second.json.rev);
    assert.equal(third.status, 200);
    assert.equal(s.read('Rev.md'), 'from the laptop\nand the phone');
  });

  test('an edit made outside the app is a conflict too', async () => {
    const mine = (await s.page('Rev')).json;
    fs.writeFileSync(s.file('Rev.md'), 'obsidian was here');
    const r = await s.save('Rev', 'mine', mine.rev);
    assert.equal(r.status, 409);
    assert.equal(r.json.content, 'obsidian was here');
    assert.equal(s.read('Rev.md'), 'obsidian was here');
  });

  test('a window from before an update cannot take groups, colours and edges out of a page', async () => {
    const line = (more) => `<!-- box id=a x=80 y=80 w=300${more} -->\nText\n`;
    await s.post('/api/page', { name: 'Old window', content: 'one' });
    for (const more of [' color=blue', ' border=dashed', ' group=g', ' h=200 type=group title="T"']) {
      await s.save('Old window', line(more));
      const r = await s.save('Old window', line(''));
      assert.equal(r.status, 409, more);
      assert.match(r.json.error, /updated.*reload/i);
      assert.equal(s.read('Old window.md'), line(more));
      // Whoever knows the page as it is may take them out, and so may a text that has some.
      assert.equal((await s.save('Old window', line(' color=red'))).status, 200);
      assert.equal((await s.save('Old window', line(''), (await s.page('Old window')).json.rev)).status, 200);
    }
    // On any other page it goes on as before, also where a note only talks about such things.
    await s.save('Old window', `${line('')}<!-- a box with color=blue -->\n`);
    assert.equal((await s.save('Old window', line(''))).status, 200);
  });

  test('no baseRev overwrites, as before; the same text again is never a conflict', async () => {
    const r = await s.save('Rev', 'old client');
    assert.equal(r.status, 200);
    assert.equal(s.read('Rev.md'), 'old client');
    // A retry after a lost answer: stale baseRev, but the file already holds this text.
    const again = await s.save('Rev', 'old client', 'stale-rev');
    assert.equal(again.status, 200);
    assert.equal(again.json.rev, r.json.rev);
    assert.equal((await s.save('Rev', 'x', null)).status, 200);
  });

  test('saving needs content and an existing page', async () => {
    assert.equal((await s.put('/api/page?name=Rev', {})).status, 400);
    assert.equal((await s.put('/api/page?name=Rev', { content: 5 })).status, 400);
    assert.equal((await s.save('Missing', 'x')).status, 404);
    assert.ok(!s.has('Missing.md'));
    assert.equal((await s.put('/api/page', { content: 'x' })).status, 400);
    assert.equal((await s.page('Missing')).status, 404);
  });

  test('a page renamed on one device can still be saved by another', async () => {
    const phone = (await s.post('/api/page', { name: 'Draft', content: 'one' })).json;
    assert.equal((await s.post('/api/page/rename', { from: 'Draft', to: 'Essay' })).json.name, 'Essay');
    let r = await s.save('Draft', 'typed on the phone', phone.rev);
    assert.deepEqual(r.json, { ok: true, rev: r.json.rev, name: 'Essay' }, 'the answer gives the new id');
    assert.equal(s.read('Essay.md'), 'typed on the phone');
    assert.ok(!s.has('Draft.md'));
    assert.equal((await s.page('Draft')).json.name, 'Essay');

    // It is followed through several moves, and when a folder around it gets a new name.
    await s.post('/api/folder', { name: 'Work' });
    await s.post('/api/page/move', { name: 'Essay', folder: 'Work' });
    await s.post('/api/folder/rename', { from: 'Work', to: 'Job' });
    for (const old of ['Draft', 'Essay', 'Work/Essay']) assert.equal((await s.page(old)).json.name, 'Job/Essay', old);
    r = await s.save('Draft', 'too late', phone.rev);
    assert.equal(r.status, 409);
    assert.equal(r.json.name, 'Job/Essay');
    assert.equal(r.json.content, 'typed on the phone');

    // Only opening and saving follow; whatever else is done to the old name is a mistake.
    assert.equal((await s.del('/api/page?name=Draft')).status, 404);
    assert.equal((await s.post('/api/page/rename', { from: 'Draft', to: 'Other' })).status, 404);
    assert.equal((await s.post('/api/page/duplicate', { name: 'Draft' })).status, 404);

    // A new page with the old name is the one that name means from then on.
    await s.post('/api/page', { name: 'Draft', content: 'new' });
    assert.equal((await s.page('Draft')).json.content, 'new');
    r = await s.save('Draft', 'newer');
    assert.ok(!('name' in r.json));
    assert.equal(s.read('Job', 'Essay.md'), 'typed on the phone');
    await s.del('/api/page?name=Draft');
    assert.equal((await s.page('Draft')).status, 404);

    // And where the page itself is gone, so is the old name.
    await s.del('/api/folder?name=Job');
    assert.equal((await s.save('Essay', 'x')).status, 404);
  });

  test('text for a page that is gone never replaces another that has its name by now', async () => {
    const make = (name, content) => s.post('/api/page', { name, content });
    const rename = async (from, to) => assert.equal((await s.post('/api/page/rename', { from, to })).json.name, to);
    const gone = async (id, other, text) => {
      assert.equal((await s.save(id, `typed in ${id}`)).status, 404, id);
      assert.equal((await s.page(id)).status, 404, id);
      assert.equal((await s.page(other)).json.content, text);
    };
    await make('Plan', 'old');
    await rename('Plan', 'Plan B');
    await s.del('/api/page?name=Plan B');
    await make('Plan B', 'new');
    await gone('Plan', 'Plan B', 'new');

    // The name went to another page, while the first one moved on: its text goes after it.
    await make('One', 'first');
    await make('Two', 'second');
    await rename('One', 'Three');
    await rename('Three', 'Four');
    await rename('Two', 'Three');
    await s.post('/api/folder', { name: 'One' }); // a folder is not a page of that name
    assert.equal((await s.save('One', 'typed in One')).json.name, 'Four');
    assert.equal(s.read('Four.md'), 'typed in One');
    assert.equal(s.read('Three.md'), 'second');

    // The same for pages in a folder that got another name, or went to the trash.
    await s.post('/api/folder', { name: 'Box' });
    for (const name of ['Box/a', 'Box/b', 'Loose']) await make(name, 'old');
    await rename('Loose', 'Box/c');
    await s.post('/api/folder/rename', { from: 'Box', to: 'Crate' });
    assert.equal((await s.save('Loose', 'still followed')).json.name, 'Crate/c');
    await s.del('/api/page?name=Crate/a');
    await make('Crate/a', 'new');
    await gone('Box/a', 'Crate/a', 'new');
    await s.del('/api/folder?name=Crate');
    await s.post('/api/folder', { name: 'Crate' });
    for (const name of ['Crate/b', 'Crate/c']) await make(name, 'new');
    await gone('Box/b', 'Crate/b', 'new');
    await gone('Loose', 'Crate/c', 'new');
    for (const name of ['Crate', 'One']) await s.del(`/api/folder?name=${name}`);

    // Also when it was deleted outside the app, and the name was taken again in it.
    for (const take of [() => make('Spare', 'new'), async () => { await make('Other', 'new'); await rename('Other', 'Spare'); }]) {
      await make('Mine', 'old');
      await rename('Mine', 'Spare');
      fs.rmSync(s.file('Spare.md'));
      await take();
      await gone('Mine', 'Spare', 'new');
      await s.del('/api/page?name=Spare');
    }
  });

  test('a save keeps who may read the file and, on a Mac, when it was made', { skip: process.platform === 'win32' }, async () => {
    await s.post('/api/page', { name: 'Private', content: 'x' });
    const made = new Date('2020-02-02T02:02:02Z');
    for (const mode of [0o600, 0o664]) {
      fs.chmodSync(s.file('Private.md'), mode);
      fs.utimesSync(s.file('Private.md'), made, made);
      for (const text of [`text ${mode}`, '']) {
        assert.equal((await s.save('Private', text)).status, 200);
        const stat = fs.statSync(s.file('Private.md'));
        assert.equal(stat.mode & 0o777, mode);
        assert.ok(Date.now() - stat.mtimeMs < 60000, 'the date of the last change is now');
        if (process.platform === 'darwin') assert.equal(stat.birthtimeMs, made.getTime());
      }
    }
  });

  test('saving and renaming at the same moment loses nothing', async () => {
    let name = 'Race';
    await s.post('/api/page', { name });
    for (let i = 0; i < 15; i++) {
      const to = `Race ${i}`;
      const both = [() => s.save(name, `text ${i}`), () => s.post('/api/page/rename', { from: name, to })];
      const results = await Promise.all((i % 2 ? both : both.reverse()).map((send) => send()));
      assert.deepEqual(results.map((r) => r.status), [200, 200]);
      assert.equal(s.read(`${to}.md`), `text ${i}`);
      name = to;
    }
    assert.deepEqual((await s.pages()).pages.filter((p) => p.startsWith('Race')), [name]);
    await s.del(`/api/page?name=${encodeURIComponent(name)}`);
  });

  test('the list of pages is never short while pages and folders move', async () => {
    for (const name of ['Here', 'There']) await s.post('/api/folder', { name });
    for (let i = 0; i < 5; i++) await s.post('/api/page', { name: `Mover ${i}`, folder: 'Here' });
    const count = (await s.pages()).pages.length;
    let moving = true;
    const look = async () => { while (moving) assert.equal((await s.pages()).pages.length, count); };
    const looking = Promise.all([look(), look(), look()]);
    for (let i = 0; i < 10; i++) {
      const [from, to] = i % 2 ? ['There', 'Here'] : ['Here', 'There'];
      await s.post('/api/page/move', { name: `${from}/Mover 1`, folder: to });
      await s.post('/api/folder/rename', { from, to: `${from} again` });
      await s.post('/api/folder/rename', { from: `${from} again`, to: from });
    }
    moving = false;
    await looking;
    for (const name of ['Here', 'There']) await s.del(`/api/folder?name=${name}`);
    await s.del('/api/trash');
  });

  test('many saves at once never interleave or leave temp files', async () => {
    await s.post('/api/page', { name: 'Busy', folder: '' });
    const texts = Array.from({ length: 40 }, (_, i) => `${String(i).padStart(2, '0')} `.repeat(20000));
    const results = await Promise.all(texts.map((t) => s.save('Busy', t)));
    assert.ok(results.every((r) => r.status === 200));
    const final = s.read('Busy.md');
    assert.ok(texts.includes(final), 'the file is exactly one of the saved texts');
    assert.equal((await s.page('Busy')).json.rev, results[texts.indexOf(final)].json.rev);
    assert.deepEqual(fs.readdirSync(s.vault).filter((n) => n.endsWith('.tmp')), []);
  });

  test('of many saves from the same base, exactly one wins', async () => {
    const base = (await s.page('Busy')).json.rev;
    const results = await Promise.all(Array.from({ length: 25 }, (_, i) => s.save('Busy', `writer ${i}`, base)));
    const won = results.filter((r) => r.status === 200);
    const lost = results.filter((r) => r.status === 409);
    assert.equal(won.length, 1);
    assert.equal(lost.length, 24);
    const winner = `writer ${results.indexOf(won[0])}`;
    assert.equal(s.read('Busy.md'), winner);
    assert.ok(lost.every((r) => r.json.content === winner && r.json.rev === won[0].json.rev));
  });

  test('many creates at once all get their own name and a place in the order', async () => {
    const results = await Promise.all(Array.from({ length: 30 }, (_, i) => s.post('/api/page', { name: 'Same', content: `#${i}` })));
    assert.ok(results.every((r) => r.status === 201));
    const names = results.map((r) => r.json.name);
    assert.equal(new Set(names.map((n) => n.toLowerCase())).size, 30);
    results.forEach((r, i) => assert.equal(s.read(`${r.json.name}.md`), `#${i}`));
    const order = s.order().order[''];
    assert.ok(names.every((n) => order.includes(n)));
    assert.equal(new Set(order).size, order.length);
    // A mix of changes at once still leaves a consistent order file.
    await Promise.all(names.map((n, i) => (i % 3 === 0 ? s.del(`/api/page?name=${encodeURIComponent(n)}`)
      : i % 3 === 1 ? s.post('/api/page/rename', { from: n, to: `Renamed ${i}` })
        : s.post('/api/page/duplicate', { name: n }))));
    const listed = await s.pages();
    const after = s.order().order[''];
    assert.deepEqual([...after].sort(), [...listed.pages].sort());
    assert.equal(listed.pages.filter((p) => p.startsWith('Renamed ')).length, 10);
    assert.equal((await s.get('/api/trash')).json.items.length, 10);
  });

  test('uploads of the same name at once never overwrite each other', async () => {
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => s.call('POST', '/api/asset?name=shot.png', Buffer.from(`image ${i}`))));
    assert.ok(results.every((r) => r.status === 201), results.map((r) => r.status).join());
    assert.equal(new Set(results.map((r) => r.json.name)).size, 12);
    results.forEach((r, i) => assert.equal(s.read(r.json.path), `image ${i}`));
  });
});

// ---------------------------------------------------------------------------
describe('when things go wrong', () => {
  let s;
  before(async () => {
    s = await start({
      prepare: (vault) => {
        fs.writeFileSync(path.join(vault, 'Page.md'), 'as it was');
        fs.mkdirSync(path.join(vault, 'assets'));
        fs.writeFileSync(path.join(vault, 'assets', 'film.mp4'), Buffer.alloc(20 * 1024 * 1024, 1));
      },
    });
  });

  test('too much at once gets a clear answer, and the next request works', async () => {
    const json = { 'Content-Type': 'application/json' };
    const meg = Buffer.alloc(1024 * 1024, 32);
    const url = '/api/page?name=Page';
    for (const [what, r] of [
      ['a declared size', await raw(s, 'PUT', url, { ...json, 'Content-Length': 60 * meg.length }, Array(60).fill(meg))],
      ['a size that shows on the way', await raw(s, 'PUT', url, json, Array(60).fill(meg))],
      ['an upload', await raw(s, 'POST', '/api/asset?name=big.mp4', { 'Content-Length': 600 * meg.length }, [meg], { hangUp: true })],
    ]) {
      assert.equal(r.status, 413, `${what}: ${r.text}`);
      assert.equal(JSON.parse(r.text).error, 'That is too large.');
    }
    assert.equal(s.read('Page.md'), 'as it was');
    assert.equal((await s.save('Page', 'as it was')).status, 200);
  });

  test('a save or an upload that is cut off leaves no trace', async () => {
    const half = { 'Content-Length': 1000 };
    await raw(s, 'PUT', '/api/page?name=Page', { ...half, 'Content-Type': 'application/json' }, ['{"content":"abc'], { hangUp: true });
    await raw(s, 'POST', '/api/asset?name=half.png', half, ['abc'], { hangUp: true });
    assert.ok(await until(() => fs.readdirSync(s.file('assets')).join() === 'film.mp4'), 'half an upload stayed behind');
    assert.equal(s.read('Page.md'), 'as it was');
    assert.equal(s.stderr(), '');
  });

  test('a large upload arrives whole, and is not seen before it has', async () => {
    const pieces = Array.from({ length: 24 }, (_, i) => Buffer.alloc(300_007, i + 1));
    const r = await raw(s, 'POST', '/api/asset?name=large.bin', {}, pieces);
    assert.equal(r.status, 201, r.text);
    assert.ok(fs.readFileSync(s.file('assets', 'large.bin')).equals(Buffer.concat(pieces)));
    const sending = raw(s, 'POST', '/api/asset?name=slow.bin', { 'Content-Length': 10 }, ['abc'], { hangUp: true });
    await sleep(60);
    assert.ok(!s.has('assets', 'slow.bin'));
    await sending;
    for (const name of ['. .hidden.png', '.. .x.png', `${'🔍'.repeat(60)}.png`]) {
      const up = (await s.call('POST', `/api/asset?name=${encodeURIComponent(name)}`, Buffer.from('x'))).json;
      assert.ok(!up.name.startsWith('.') && !/\p{Cs}/u.test(up.name), up.name);
      assert.equal((await s.get(`/files/${encodeURI(up.path)}`)).text, 'x');
    }
  });

  test('a download that is broken off lets go of the file', async (t) => {
    const open = () => {
      const tool = fs.existsSync('/proc/self/fd') ? ['ls', ['-l', `/proc/${s.pid}/fd`]] : ['lsof', ['-p', String(s.pid)]];
      return execFileSync(...tool).toString().split('film.mp4').length - 1;
    };
    try { open(); } catch { t.skip('cannot see open files here'); return; }
    for (const headers of [{}, { Range: 'bytes=0-' }, {}, { Range: 'bytes=5-' }]) {
      await new Promise((resolve) => {
        const req = http.get({ host: '127.0.0.1', port: s.port, path: '/files/assets/film.mp4', headers }, (res) => {
          res.once('data', () => { req.destroy(); resolve(); });
        });
        req.on('error', () => {});
      });
    }
    assert.ok(await until(() => open() === 0), `${open()} files are still open`);
  });

  test('a file that cannot be read does not stop the server', { skip: needsUser }, async () => {
    fs.writeFileSync(s.file('assets', 'locked.mp4'), 'locked');
    fs.chmodSync(s.file('assets', 'locked.mp4'), 0);
    for (const headers of [{}, { Range: 'bytes=0-1' }]) await raw(s, 'GET', '/files/assets/locked.mp4', headers);
    assert.equal((await s.get('/api/pages')).status, 200);
  });

  test('a folder that cannot be read does not hide the others', { skip: needsUser }, async () => {
    await s.post('/api/folder', { name: 'Locked' });
    fs.chmodSync(s.file('Locked'), 0);
    try {
      const listed = await s.pages();
      assert.ok(listed.pages.includes('Page') && listed.folders.includes('Locked'));
      assert.equal((await s.get('/api/search?q=page')).json.results[0].page, 'Page');
      assert.equal((await s.post('/api/page/rename', { from: 'Page', to: 'Page 2' })).status, 200);
      assert.equal((await s.post('/api/page/rename', { from: 'Page 2', to: 'Page' })).status, 200);
      const r = await s.post('/api/page', { name: 'x', folder: 'Locked' });
      assert.equal(r.status, 500);
      assert.match(r.json.error, /not allowed/);
    } finally { fs.chmodSync(s.file('Locked'), 0o755); }
  });

  test('an order file that cannot be read is left alone, and stops nothing', { skip: needsUser }, async () => {
    await s.put('/api/order', { order: ['Page', 'Locked/'] });
    const before = s.read('.canvas-notes', 'order.json');
    fs.chmodSync(s.file('.canvas-notes', 'order.json'), 0);
    assert.equal((await s.post('/api/page', { name: 'Still works' })).status, 201);
    assert.ok((await s.pages()).pages.includes('Still works'));
    assert.equal((await s.put('/api/order', { order: ['Locked/'] })).status, 500);
    fs.chmodSync(s.file('.canvas-notes', 'order.json'), 0o644);
    assert.equal(s.read('.canvas-notes', 'order.json'), before);
  });

  test('a notes folder that goes away is not taken for an empty one, or made again', async () => {
    await s.put('/api/settings', { theme: 'light' });
    const away = path.join(s.home, 'away');
    const tries = [
      ['GET', '/api/pages'], ['GET', '/api/page?name=Page'], ['GET', '/api/search?q=x'],
      ['PUT', '/api/page?name=Page', { content: 'lost?' }], ['POST', '/api/page', { name: 'New' }], ['POST', '/api/folder', { name: 'New' }],
      ['PUT', '/api/settings', { theme: 'dark' }], ['POST', '/api/asset?name=a.png', Buffer.from('a')],
    ];
    fs.renameSync(s.vault, away);
    for (const [method, url, body] of tries) {
      const r = await s.call(method, url, body);
      assert.equal(r.status, 503, `${method} ${url}`);
      assert.match(r.json.error, /^The notes folder is not there/);
    }
    assert.ok(!fs.existsSync(s.vault));
    // Where a disk is not connected, the place it belongs may still be there, empty.
    fs.mkdirSync(s.vault);
    for (const [method, url, body] of tries) assert.equal((await s.call(method, url, body)).status, 503, `${method} ${url}`);
    assert.deepEqual(fs.readdirSync(s.vault), []);
    fs.rmdirSync(s.vault);
    fs.renameSync(away, s.vault);
    assert.ok((await s.pages()).pages.includes('Page'));
    assert.equal((await s.save('Page', 'and on we go')).status, 200);
  });

  // The store on its own, with a disk that fails when told to.
  function failingStore(files) {
    const VAULT = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-notes-api-'));
    after(() => fs.rmSync(VAULT, { recursive: true, force: true }));
    for (const [name, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(VAULT, name)), { recursive: true });
      fs.writeFileSync(path.join(VAULT, name), text);
    }
    class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
    const disk = { full: false };
    let changes = 0;
    const store = require('../lib/store')({
      onChange: () => { changes += 1; },
      VAULT, META_DIR: path.join(VAULT, '.canvas-notes'), HttpError, cleanPageName: (name) => name.trim(), clip: (name) => name,
      writeAtomic: async (file, data) => {
        if (disk.full) throw Object.assign(new Error('no space left'), { code: 'ENOSPC' });
        await fs.promises.writeFile(file, data);
      },
    });
    return { store, disk, VAULT, told: () => changes, read: (...rel) => fs.readFileSync(path.join(VAULT, ...rel), 'utf8') };
  }

  test('a change made of several steps has its turn to itself, and can use the store', async () => {
    const { store, read, told } = failingStore({ 'A.md': 'a', 'DSA/B.md': 'b' });
    let inside = false;
    const work = store.exclusive(async () => {
      inside = true;
      const { name } = await store.createPage({ name: 'Made inside', folder: 'DSA' });
      await store.renamePage(name, 'DSA/Made');
      await sleep(50);
      const { pages } = await store.listing();
      inside = false;
      return pages;
    });
    // Asked for a moment later, from outside: these wait until it is done.
    const others = [store.savePage('A', 'later'), store.listing(), store.createPage({ name: 'Last' })].map((p) => p.then(() => inside));
    assert.deepEqual(await work, ['A', 'DSA/B', 'DSA/Made']);
    assert.deepEqual(await Promise.all(others), [false, false, false]);
    assert.equal(read('A.md'), 'later');
    assert.ok(told() > 0 && !store.busy());

    // One that fails does not hold up the next, and what it started late has to queue.
    let late;
    await assert.rejects(store.exclusive(async () => {
      late = sleep(60).then(() => store.createPage({ name: 'Late' }));
      throw new Error('half way');
    }), /half way/);
    const long = store.exclusive(() => sleep(120).then(() => read('A.md')));
    assert.equal((await late).name, 'Late');
    assert.equal(await Promise.race([long, sleep(0).then(() => 'still waiting')]), 'later', 'the late one waited for the long one');
  });

  test('a full disk loses nothing: what is done is done, and the rest is left as it was', async (t) => {
    const log = t.mock.method(console, 'error', () => {});
    const { store, disk, VAULT, read } = failingStore({ 'A.md': 'a', 'B.md': 'see [[A]]', 'DSA/C.md': 'c' });
    await store.setOrder('', ['B', 'A', 'DSA/']);
    disk.full = true;
    await assert.rejects(store.savePage('A', 'never lands'), { code: 'ENOSPC' });
    await assert.rejects(store.setOrder('', ['A']), { code: 'ENOSPC' });
    assert.equal(read('A.md'), 'a');

    // Moving and deleting need no room, so they work; only the bookkeeping is missing.
    assert.equal(log.mock.callCount(), 0);
    assert.deepEqual(await store.renamePage('A', 'A2'), { name: 'A2' });
    assert.deepEqual(await store.movePage('A2', 'DSA'), { name: 'DSA/A2' });
    assert.deepEqual(await store.renameFolder('DSA', 'Algorithms'), { id: 'Algorithms' });
    assert.deepEqual(await store.deletePage('Algorithms/A2'), { ok: true });
    assert.ok(log.mock.callCount() >= 4, 'it is written in the log');
    assert.equal(read('B.md'), 'see [[A]]');
    const [item] = (await store.listTrash()).items;
    assert.equal(item.name, 'A2');
    assert.deepEqual(await store.restore(item.id), { name: 'A2', kind: 'page' });
    assert.equal(read('A2.md'), 'a');

    // Room again: everything is as it should be from here on.
    disk.full = false;
    await store.savePage('A2', 'fits now');
    await store.setOrder('', ['A2', 'B', 'Algorithms/']);
    assert.deepEqual((await store.listing()).pages, ['A2', 'B', 'Algorithms/C']);
    assert.ok(!fs.readdirSync(VAULT).includes('A.md'));
  });

  test('where a deleted thing came from is written down before it moves', async (t) => {
    t.mock.method(console, 'error', () => {});
    const { store, VAULT, read } = failingStore({ 'DSA/A.md': 'a', 'DSA/B.md': 'b' });
    // Stop dead at the move itself, as if the power went.
    const rename = t.mock.method(fs.promises, 'rename', async () => { throw new Error('power cut'); });
    await assert.rejects(store.deletePage('DSA/A'), /power cut/);
    assert.equal(read('DSA', 'A.md'), 'a');
    const noted = Object.values(JSON.parse(read('.trash', '.index.json')).items);
    assert.deepEqual(noted.map((i) => i.from), ['DSA/A']);
    rename.mock.restore();
    assert.deepEqual((await store.listTrash()).items, [], 'a note about nothing shows nothing');
    // The next delete tidies up.
    await store.deletePage('DSA/B');
    assert.deepEqual(Object.values(JSON.parse(read('.trash', '.index.json')).items).map((i) => i.from), ['DSA/B']);
    assert.ok(fs.existsSync(path.join(VAULT, 'DSA', 'A.md')));
  });
});

// ---------------------------------------------------------------------------
describe('trash', () => {
  let s;
  const LEGACY = 'Old note 2025-01-02T03-04-05-678Z.md';
  before(async () => {
    s = await start({
      prepare: (vault) => {
        fs.writeFileSync(path.join(vault, 'Welcome.md'), 'welcome');
        fs.mkdirSync(path.join(vault, '.trash'));
        fs.writeFileSync(path.join(vault, '.trash', LEGACY), 'from the old version');
        fs.writeFileSync(path.join(vault, '.trash', 'Dropped in.md'), 'by hand');
        fs.writeFileSync(path.join(vault, '.trash', 'picture.png'), 'not a page');
      },
    });
  });
  const trash = async () => (await s.get('/api/trash')).json.items;

  test('entries from the old version are listed', async () => {
    const items = await trash();
    assert.deepEqual(items.find((i) => i.id === LEGACY), {
      id: LEGACY, name: 'Old note', kind: 'page', from: 'Old note', deletedAt: '2025-01-02T03:04:05.678Z',
    });
    const dropped = items.find((i) => i.id === 'Dropped in.md');
    assert.equal(dropped.from, 'Dropped in');
    assert.ok(!Number.isNaN(Date.parse(dropped.deletedAt)));
    assert.equal(items.length, 2);
  });

  test('a deleted page goes to .trash under its name and remembers its folder', async () => {
    await s.post('/api/folder', { name: 'Work' });
    for (const name of ['A', 'B', 'C']) await s.post('/api/page', { name, folder: 'Work', content: `page ${name}` });
    const r = await s.del(`/api/page?name=${encodeURIComponent('Work/B')}`);
    assert.deepEqual(r.json, { ok: true });
    assert.ok(!s.has('Work', 'B.md'));
    assert.deepEqual(s.order().order.Work, ['A', 'C']);
    const files = fs.readdirSync(s.file('.trash'));
    assert.ok(files.some((f) => /^B \d{4}-\d\d-\d\dT[\d-]+Z\.md$/.test(f)), files.join());

    const items = await trash();
    assert.equal(items[0].from, 'Work/B', 'newest first');
    assert.deepEqual(Object.keys(items[0]).sort(), ['deletedAt', 'from', 'id', 'kind', 'name']);
    assert.equal(items[0].name, 'B');
    assert.equal(items[0].kind, 'page');
    assert.ok(Date.now() - Date.parse(items[0].deletedAt) < 60000);
    assert.equal(items.at(-1).id, LEGACY, 'oldest last');
    assert.equal((await s.del('/api/page?name=Work/B')).status, 404);
  });

  test('restore puts a page back where it was, in its old place', async () => {
    const item = (await trash())[0];
    const r = await s.post('/api/trash/restore', { id: item.id });
    assert.equal(r.status, 200);
    assert.equal(r.json.name, 'Work/B');
    assert.equal(s.read('Work', 'B.md'), 'page B');
    assert.deepEqual(s.order().order.Work, ['A', 'B', 'C']);
    assert.ok(!(await trash()).some((i) => i.id === item.id));
    assert.equal((await s.post('/api/trash/restore', { id: item.id })).status, 404);
  });

  test('restore picks a free name when the old one is taken, in any case', async () => {
    await s.del('/api/page?name=Work/A');
    await s.post('/api/page', { name: 'a', folder: 'Work', content: 'the new a' });
    const item = (await trash()).find((i) => i.from === 'Work/A');
    const r = await s.post('/api/trash/restore', { id: item.id });
    assert.equal(r.json.name, 'Work/A 2');
    assert.equal(s.read('Work', 'A 2.md'), 'page A');
    assert.equal(s.read('Work', 'a.md'), 'the new a');
  });

  test('restore makes the folder again when it is gone', async () => {
    await s.post('/api/folder', { name: 'Inner', parent: 'Work' });
    await s.post('/api/page', { name: 'Deep one', folder: 'Work/Inner', content: 'deep' });
    await s.del(`/api/page?name=${encodeURIComponent('Work/Inner/Deep one')}`);
    assert.deepEqual((await s.del('/api/folder?name=Work')).json, { ok: true, pages: 4 });
    const item = (await trash()).find((i) => i.from === 'Work/Inner/Deep one');
    const r = await s.post('/api/trash/restore', { id: item.id });
    assert.equal(r.json.name, 'Work/Inner/Deep one');
    assert.equal(s.read('Work', 'Inner', 'Deep one.md'), 'deep');
    assert.deepEqual((await s.pages()).folders, ['Work', 'Work/Inner']);

    // The folder itself comes back beside the one made meanwhile.
    const folder = (await trash()).find((i) => i.kind === 'folder' && i.from === 'Work');
    assert.equal(folder.pages, 4);
    const back = await s.post('/api/trash/restore', { id: folder.id });
    assert.equal(back.json.name, 'Work 2');
    assert.equal(s.read('Work 2', 'C.md'), 'page C');
    // Its order too: "A" had gone back to the first place, and "a" was made after it.
    assert.deepEqual(s.order().order['Work 2'], ['A 2', 'B', 'C', 'a', 'Inner/']);
  });

  test('an old-version entry restores to the top level', async () => {
    const r = await s.post('/api/trash/restore', { id: LEGACY });
    assert.equal(r.json.name, 'Old note');
    assert.equal(s.read('Old note.md'), 'from the old version');
    assert.ok(!s.has('.trash', LEGACY));
    assert.ok((await s.pages()).pages.includes('Old note'));
  });

  test('delete forever removes one entry; an empty id never empties the trash', async () => {
    await s.del(`/api/page?name=${encodeURIComponent('Old note')}`);
    await s.del(`/api/folder?name=${encodeURIComponent('Work 2')}`);
    const before = await trash();
    assert.ok(before.length >= 3);
    assert.equal((await s.del('/api/trash?id=')).status, 404);
    assert.equal((await s.del('/api/trash?id=nope.md')).status, 404);
    assert.equal((await s.del(`/api/trash?id=${encodeURIComponent('picture.png')}`)).status, 404);
    assert.equal((await trash()).length, before.length);

    const folder = before.find((i) => i.kind === 'folder');
    const r = await s.del(`/api/trash?id=${encodeURIComponent(folder.id)}`);
    assert.deepEqual(r.json, { ok: true });
    assert.ok(!s.has('.trash', folder.id));
    assert.equal((await trash()).length, before.length - 1);
  });

  test('a damaged trash index only costs the folders things came from', async () => {
    await s.post('/api/page', { name: 'Indexed', folder: 'Work', content: 'x' });
    await s.del('/api/page?name=Work/Indexed');
    fs.writeFileSync(s.file('.trash', '.index.json'), '{ not json');
    const item = (await trash()).find((i) => i.name === 'Indexed');
    assert.equal(item.from, 'Indexed');
    assert.equal(item.kind, 'page');
    // Deleting still works and rewrites the index.
    await s.post('/api/page', { name: 'After', folder: 'Work' });
    assert.equal((await s.del('/api/page?name=Work/After')).status, 200);
    assert.equal((await trash()).find((i) => i.name === 'After').from, 'Work/After');
    assert.equal(s.read('.trash', '.index.damaged.json'), '{ not json', 'what was there is kept');
  });

  test('things go back under the exact name they had, and only into the notes folder', async () => {
    // Made in another app: the app itself gives no such names, but does not take them away.
    const odd = WINDOWS ? 'What is #1!' : 'What is #1?'; // Windows has no "?" in names
    fs.mkdirSync(s.file('C# [old]'));
    fs.writeFileSync(s.file('C# [old]', `${odd}.md`), 'odd');
    await s.del(`/api/page?name=${encodeURIComponent(`C# [old]/${odd}`)}`);
    await s.del(`/api/folder?name=${encodeURIComponent('C# [old]')}`);
    let item = (await trash()).find((i) => i.kind === 'page' && i.from === `C# [old]/${odd}`);
    assert.equal((await s.post('/api/trash/restore', { id: item.id })).json.name, `C# [old]/${odd}`);
    assert.equal(s.read('C# [old]', `${odd}.md`), 'odd');
    // A move keeps such a name too.
    assert.equal((await s.post('/api/page/move', { name: `C# [old]/${odd}`, folder: 'Work' })).json.name, `Work/${odd}`);

    // The index is only a file: whatever it says, nothing lands outside or out of sight.
    const homeBefore = fs.readdirSync(s.home).sort();
    const { items } = JSON.parse(s.read('.trash', '.index.json'));
    const evil = ['../../up', '/etc/x', '.hidden/x', '.x', 'a\\..\\..\\b', '. .x', 'assets/x', '..', 'x/../../../y', 'Work/\u0000', 'Work/', '/'];
    evil.forEach((from, i) => {
      fs.writeFileSync(s.file('.trash', `Evil ${i}.md`), `evil ${i}`);
      items[`Evil ${i}.md`] = { kind: 'page', from, deletedAt: new Date().toISOString(), after: 5, order: 'x' };
    });
    fs.writeFileSync(s.file('.trash', '.index.json'), JSON.stringify({ version: 1, items }));
    for (let i = 0; i < evil.length; i++) {
      const r = await s.post('/api/trash/restore', { id: `Evil ${i}.md` });
      assert.equal(r.status, 200, evil[i]);
      assert.ok(r.json.name.split('/').every((part) => part && !part.startsWith('.')), `${evil[i]} became ${r.json.name}`);
      assert.ok(!r.json.name.startsWith('assets/'));
      assert.equal((await s.page(r.json.name)).json.content, `evil ${i}`);
      await s.del(`/api/page?name=${encodeURIComponent(r.json.name)}`);
    }
    assert.deepEqual(fs.readdirSync(s.home).sort(), homeBefore);
  });

  test('DELETE /api/trash empties it', async () => {
    const count = (await trash()).length;
    assert.ok(count >= 3);
    const r = await s.del('/api/trash');
    assert.deepEqual(r.json, { ok: true, removed: count });
    assert.deepEqual(await trash(), []);
    assert.deepEqual(fs.readdirSync(s.file('.trash')), ['picture.png']);
    assert.deepEqual((await s.del('/api/trash')).json, { ok: true, removed: 0 });
  });
});

// ---------------------------------------------------------------------------
describe('search', () => {
  let s;
  before(async () => {
    s = await start({
      prepare: (vault) => {
        fs.mkdirSync(path.join(vault, 'DSA'));
        fs.writeFileSync(path.join(vault, 'Welcome.md'), `${BOX('w1', '# Hello\nThe quick brown Fox')}\n${BOX('w2', 'second box\nanother fox here')}`);
        fs.writeFileSync(path.join(vault, 'DSA', 'Fox hunting.md'), `loose line about nothing\n${BOX('f1', 'no match here')}`);
        fs.writeFileSync(path.join(vault, 'DSA', 'Graphs.md'), `${BOX('"g 1"', `${'pad '.repeat(100)}needle in a long line ${'pad '.repeat(100)}`)}`);
        fs.writeFileSync(path.join(vault, '한글 노트.md'), BOX('k1', '이진 탐색은 빠르다\nCafé au lait'));
        fs.writeFileSync(path.join(vault, 'Many.md'), BOX('m1', Array.from({ length: 30 }, (_, i) => `repeat ${i}`).join('\n')));
        fs.writeFileSync(path.join(vault, '.hidden.md'), 'fox in hiding');
      },
    });
  });
  const search = async (q, limit) => (await s.get(`/api/search?q=${encodeURIComponent(q)}${limit ? `&limit=${limit}` : ''}`)).json.results;

  test('page names come first, then lines, with the box each line is in', async () => {
    const results = await search('fox');
    assert.deepEqual(results, [
      { page: 'DSA/Fox hunting', box: null, line: 0, snippet: 'Fox hunting', title: true },
      { page: 'Welcome', box: 'w1', line: 3, snippet: 'The quick brown Fox' },
      { page: 'Welcome', box: 'w2', line: 7, snippet: 'another fox here' },
    ]);
  });

  test('box marker lines are skipped; loose lines have no box', async () => {
    assert.deepEqual(await search('box id='), []);
    assert.deepEqual(await search('x=80'), []);
    assert.deepEqual(await search('about nothing'), [{ page: 'DSA/Fox hunting', box: null, line: 1, snippet: 'loose line about nothing' }]);
  });

  test('the title of a group is found, with the group it belongs to', async () => {
    fs.writeFileSync(s.file('Plans.md'), '<!-- box id=g1 x=40 y=40 w=900 h=600 type=group title="Sprint ideas" color=blue -->\n\n<!-- box id=a1 x=80 y=120 w=480 group=g1 -->\nsome text\n');
    assert.deepEqual((await s.get('/api/search?q=SPRINT%20ID')).json.results, [{ page: 'Plans', box: 'g1', line: 1, snippet: 'Sprint ideas' }]);
    // The rest of such a line is not text, and does not turn up.
    for (const q of ['type=group', 'w=900', 'blue', 'g1']) assert.deepEqual((await s.get(`/api/search?q=${encodeURIComponent(q)}`)).json.results, [], q);
    fs.rmSync(s.file('Plans.md'));
  });

  test('matching ignores case and works for Korean and accents', async () => {
    assert.equal((await search('탐색'))[0].page, '한글 노트');
    assert.equal((await search('탐색'))[0].box, 'k1');
    assert.equal((await search('노트'))[0].title, true);
    assert.equal((await search('CAFÉ'))[0].snippet, 'Café au lait');
    // The same text typed in decomposed form (as a Mac keyboard may) still matches.
    assert.equal((await search('Café'.normalize('NFD')))[0].snippet, 'Café au lait');
    assert.equal((await search('탐색'.normalize('NFD'))).length, 1);
  });

  test('long lines are cut around the match; quoted box ids are read', async () => {
    const [hit] = await search('NEEDLE');
    assert.equal(hit.box, 'g 1');
    assert.ok(hit.snippet.includes('needle in a long line'));
    assert.ok(hit.snippet.length <= 162 && hit.snippet.startsWith('…') && hit.snippet.endsWith('…'));
  });

  test('limit caps the results; one page cannot take them all', async () => {
    assert.equal((await search('repeat')).length, 10);
    assert.equal((await search('repeat', 3)).length, 3);
    assert.equal((await search('a', 1)).length, 1);
    assert.equal((await search('repeat', 'lots')).length, 10);
    assert.equal((await search('o', 100000)).length <= 200, true);
  });

  test('nothing to look for gives nothing', async () => {
    assert.deepEqual(await search(''), []);
    assert.deepEqual(await search('   '), []);
    assert.deepEqual((await s.get('/api/search')).json, { results: [] });
    assert.deepEqual(await search('zzzz-not-there'), []);
    assert.deepEqual(await search('hiding'), []);
  });
});

// ---------------------------------------------------------------------------
describe('notes folders from the old version, or damaged ones', () => {
  test('a page another program saved in another encoding says what it says', async () => {
    const KOREAN = Buffer.from([0xb3, 0xbb, 0x20, 0xb3, 0xeb, 0xc6, 0xae, 0x0a]); // “내 노트”, as older Windows programs save it
    const s = await start({
      prepare: (vault) => {
        fs.writeFileSync(path.join(vault, 'Korean.md'), KOREAN);
        fs.writeFileSync(path.join(vault, 'Wide.md'), Buffer.from(`\ufeff${BOX('w', '한글')}`, 'utf16le'));
        fs.writeFileSync(path.join(vault, 'Mark.md'), `\ufeff${BOX('m', 'with a byte order mark')}`);
      },
    });
    const { rev, content } = (await s.page('Korean')).json;
    assert.equal(content, '내 노트\n');
    assert.equal((await s.page('Wide')).json.content, BOX('w', '한글'));
    assert.equal((await s.page('Mark')).json.content, BOX('m', 'with a byte order mark'));
    const found = async (q) => (await s.get(`/api/search?q=${encodeURIComponent(q)}`)).json.results.map((r) => [r.page, r.box]);
    assert.deepEqual(await found('노트'), [['Korean', null]]);
    assert.deepEqual(await found('한글'), [['Wide', 'w']]);
    assert.deepEqual(await found('byte order'), [['Mark', 'm']]);
    assert.ok(fs.readFileSync(s.file('Korean.md')).equals(KOREAN), 'looking at it changes nothing');
    // A save over a newer version gets that version back in words, too.
    const clash = await s.put('/api/page?name=Korean', { content: 'mine', baseRev: 'older' });
    assert.equal(clash.status, 409);
    assert.equal(clash.json.content, '내 노트\n');
    assert.equal((await s.put('/api/page?name=Korean', { content: `${content}more\n`, baseRev: rev })).status, 200);
    assert.equal(fs.readFileSync(s.file('Korean.md'), 'utf8'), '내 노트\nmore\n');
    await s.stop();
  });

  test('the old order.json list is honoured, and kept when first rewritten', async () => {
    const s = await start({
      prepare: (vault) => {
        for (const name of ['Alpha', 'Beta', 'Gamma', 'Delta']) fs.writeFileSync(path.join(vault, `${name}.md`), name);
        fs.mkdirSync(path.join(vault, 'Folder'));
        fs.mkdirSync(path.join(vault, '.canvas-notes'));
        fs.writeFileSync(path.join(vault, '.canvas-notes', 'order.json'), JSON.stringify(['Gamma', 'Alpha', 'Delta', 'Beta'], null, 2));
      },
    });
    const raw = s.read('.canvas-notes', 'order.json');
    assert.deepEqual((await s.pages()).pages, ['Gamma', 'Alpha', 'Delta', 'Beta']);
    assert.deepEqual((await s.pages()).tree.map((n) => n.id), ['Gamma', 'Alpha', 'Delta', 'Beta', 'Folder']);
    await s.get('/api/search?q=alpha');
    await s.page('Alpha');
    assert.equal(s.read('.canvas-notes', 'order.json'), raw, 'reading never rewrites it');

    // The old client's calls still work, and the first write moves to the new form.
    const made = await s.post('/api/page', { name: 'New', after: 'Alpha', content: '' });
    assert.equal(made.json.name, 'New');
    assert.deepEqual(s.order(), { version: 2, order: { '': ['Gamma', 'Alpha', 'New', 'Delta', 'Beta', 'Folder/'] } });
    assert.equal(s.read('.canvas-notes', 'order.v1.json'), raw);
    const renamed = await s.post('/api/page/rename', { from: 'Delta', to: 'Delta 4' });
    assert.deepEqual(renamed.json, { name: 'Delta 4' });
    const reordered = await s.put('/api/order', { order: ['Beta', 'Gamma', 'Alpha', 'New', 'Delta 4'] });
    assert.deepEqual(reordered.json.pages, ['Beta', 'Gamma', 'Alpha', 'New', 'Delta 4']);
    assert.deepEqual((await s.del('/api/page?name=New')).json, { ok: true });
    assert.deepEqual((await s.pages()).pages, ['Beta', 'Gamma', 'Alpha', 'Delta 4']);
    await s.stop();
  });

  test('a damaged order.json or settings.json does not stop the server', async () => {
    const s = await start({
      prepare: (vault) => {
        for (const name of ['b', 'A', 'c10', 'c9']) fs.writeFileSync(path.join(vault, `${name}.md`), name);
        fs.mkdirSync(path.join(vault, '.canvas-notes'));
        fs.writeFileSync(path.join(vault, '.canvas-notes', 'order.json'), '{"version":2,"order":{"":["c10"');
        fs.writeFileSync(path.join(vault, '.canvas-notes', 'settings.json'), '\u0000\u0000garbage');
        fs.writeFileSync(path.join(vault, '.A.md.0a1b2c3d.tmp'), 'left by a crash');
        fs.utimesSync(path.join(vault, '.A.md.0a1b2c3d.tmp'), new Date(Date.now() - 3600e3), new Date(Date.now() - 3600e3));
        fs.writeFileSync(path.join(vault, '.A.md.99999999.tmp'), 'a save in flight');
      },
    });
    assert.deepEqual((await s.pages()).pages, ['A', 'b', 'c9', 'c10']);
    hasSettings((await s.get('/api/settings')).json);
    hasSettings((await s.put('/api/settings', { theme: 'light' })).json, { theme: 'light' });
    hasSettings((await s.get('/api/settings')).json, { theme: 'light' });
    assert.equal((await s.get('/')).status, 200);
    assert.equal((await s.put('/api/order', { order: ['c10', 'A'] })).status, 200);
    assert.deepEqual(s.order().order[''], ['c10', 'A']);
    assert.equal(s.read('.canvas-notes', 'order.damaged.json'), '{"version":2,"order":{"":["c10"');
    assert.ok(!s.has('.A.md.0a1b2c3d.tmp'), 'old temp files are swept at startup');
    assert.ok(s.has('.A.md.99999999.tmp'), 'fresh ones are left alone');
    // Damaged while the app was running: what was there is kept just the same.
    fs.writeFileSync(s.file('.canvas-notes', 'order.json'), 'half of a sy');
    await s.post('/api/page', { name: 'After' });
    assert.equal(s.read('.canvas-notes', 'order.damaged.json'), 'half of a sy');
    assert.ok(s.order().order[''].includes('After'));
    assert.equal(s.stderr(), '');
    await s.stop();
  });

  test('a dozen busy ports in a row: the next free one is used, and it says so once', async () => {
    const net = require('node:net');
    let first = 0;
    let busy = [];
    // Anywhere out of the way of the other servers of this file.
    for (let at = FIRST_PORT + 300; !first; at += 20) {
      const tries = await Promise.all(Array.from({ length: 12 }, (_, i) => new Promise((resolve) => {
        const s = net.createServer();
        s.once('error', () => resolve(null));
        s.listen(at + i, '127.0.0.1', () => resolve(s));
      })));
      busy = tries.filter(Boolean);
      if (busy.length === 12) first = at;
      else for (const s of busy) s.close();
    }
    const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-notes-busy-'));
    const child = spawn(process.execPath, [SERVER, '--vault', vault, '--port', String(first)], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    for (const end = Date.now() + 8000; !out.includes('running at') && Date.now() < end;) await sleep(25);
    await sleep(100);
    child.kill();
    for (const s of busy) s.close();
    const said = out.match(/running at http:\/\/127\.0\.0\.1:\d+/g) || [];
    assert.equal(said.length, 1, out + err);
    assert.ok(Number(said[0].split(':').pop()) >= first + 12);
    assert.equal(err, '');
  });

  test('odd shapes inside order.json are ignored, not trusted', async () => {
    const s = await start({
      prepare: (vault) => {
        for (const name of ['A', 'B']) fs.writeFileSync(path.join(vault, `${name}.md`), name);
        fs.mkdirSync(path.join(vault, '__proto__'));
        fs.writeFileSync(path.join(vault, '__proto__', 'P.md'), 'p');
        fs.mkdirSync(path.join(vault, '.canvas-notes'));
        fs.writeFileSync(path.join(vault, '.canvas-notes', 'order.json'),
          '{"version":2,"order":{"":["B",7,null,"B","../x","A"],"__proto__":["P"],"ghost":"nope","gone/away":["x"]}}');
      },
    });
    assert.deepEqual((await s.pages()).pages, ['B', 'A', '__proto__/P']);
    await s.post('/api/page', { name: 'Q', folder: '__proto__' });
    assert.deepEqual(s.order().order.__proto__, ['P', 'Q']);
    assert.deepEqual(s.order().order[''], ['B', '../x', 'A']);
    await s.stop();
  });
});

// ---------------------------------------------------------------------------
describe('names', () => {
  let s;
  before(async () => {
    s = await start({
      prepare: (vault) => {
        fs.writeFileSync(path.join(vault, 'Welcome.md'), 'welcome');
        // Files another app made, with names the app itself would have cleaned.
        fs.writeFileSync(path.join(vault, 'Weird #1 [draft].md'), 'weird');
        fs.mkdirSync(path.join(vault, 'Notes & More'));
        fs.writeFileSync(path.join(vault, 'Notes & More', 'Q&A.md'), 'q and a');
        fs.writeFileSync(path.join(vault, 'not a page.txt'), 'text');
        fs.writeFileSync(path.join(vault, '.md'), 'no name');
      },
    });
  });

  test('Korean, emoji and accented names work for pages and folders', async () => {
    assert.equal((await s.post('/api/folder', { name: '알고리즘' })).json.id, '알고리즘');
    const made = await s.post('/api/page', { name: '이진 탐색 🔍', folder: '알고리즘', content: '내용' });
    assert.equal(made.json.name, '알고리즘/이진 탐색 🔍');
    assert.deepEqual((await s.page('알고리즘/이진 탐색 🔍')).json, { name: '알고리즘/이진 탐색 🔍', content: '내용', rev: made.json.rev });
    assert.ok(fs.readdirSync(s.file('알고리즘')).includes('이진 탐색 🔍.md'));
    const renamed = await s.post('/api/page/rename', { from: '알고리즘/이진 탐색 🔍', to: '알고리즘/Café Ünïcode' });
    assert.equal(renamed.json.name, '알고리즘/Café Ünïcode');
    assert.equal((await s.post('/api/folder/rename', { from: '알고리즘', to: '자료구조' })).json.id, '자료구조');
    assert.deepEqual((await s.pages()).pages.filter((p) => p.includes('/Café')), ['자료구조/Café Ünïcode']);
  });

  test('decomposed (NFD) names mean the same page; ids are always NFC', async () => {
    const nfd = '자료구조/Café Ünïcode'.normalize('NFD');
    assert.notEqual(nfd, '자료구조/Café Ünïcode');
    const got = await s.page(nfd);
    assert.equal(got.status, 200);
    assert.equal(got.json.name, '자료구조/Café Ünïcode');
    const made = await s.post('/api/page', { name: 'Résumé 한글'.normalize('NFD') });
    assert.equal(made.json.name, 'Résumé 한글');
    assert.ok(fs.readdirSync(s.vault).includes('Résumé 한글.md'));
    // A second one, typed the other way, is a clash and not a twin.
    assert.equal((await s.post('/api/page', { name: 'Résumé 한글' })).json.name, 'Résumé 한글 2');
    assert.equal((await s.post('/api/page/rename', { from: 'Welcome', to: 'Résumé 한글'.normalize('NFD') })).status, 409);
    // A file whose name is decomposed on disk is listed, and opened, by its NFC id.
    fs.writeFileSync(s.file(`${'Zoë'.normalize('NFD')}.md`), 'zoe');
    assert.ok((await s.pages()).pages.includes('Zoë'));
    assert.equal((await s.page('Zoë')).json.content, 'zoe');
    assert.equal((await s.save('Zoë', 'zoe 2')).status, 200);
    assert.equal(fs.readdirSync(s.vault).filter((n) => n.normalize('NFC') === 'Zoë.md').length, 1);
  });

  test('a page is found whatever the case, and answers with its real id', async () => {
    const got = await s.page('WELCOME');
    assert.equal(got.status, 200);
    assert.equal(got.json.name, 'Welcome');
    assert.equal((await s.page('자료구조/café ünïcode')).json.name, '자료구조/Café Ünïcode');
    assert.equal((await s.save('welcome', 'saved by another case')).status, 200);
    assert.equal(s.read('Welcome.md'), 'saved by another case');
    assert.deepEqual(fs.readdirSync(s.vault).filter((n) => n.toLowerCase() === 'welcome.md'), ['Welcome.md']);
  });

  test('files made elsewhere with unusual names can be opened and renamed', async () => {
    const listed = await s.pages();
    assert.ok(listed.pages.includes('Weird #1 [draft]'));
    assert.ok(listed.pages.includes('Notes & More/Q&A'));
    assert.ok(!listed.pages.some((p) => p === '' || p.includes('not a page')));
    assert.equal((await s.page('Weird #1 [draft]')).json.content, 'weird');
    assert.equal((await s.save('Weird #1 [draft]', 'still weird')).status, 200);
    assert.equal(s.read('Weird #1 [draft].md'), 'still weird');
    // The app's own names stay clean: characters that break links or paths become spaces.
    const renamed = await s.post('/api/page/rename', { from: 'Weird #1 [draft]', to: 'Tidy: #2 [final]?' });
    assert.equal(renamed.json.name, 'Tidy 2 final');
    // A [[link]] typed with such characters still opens the cleaned page, or one in a folder.
    assert.equal((await s.page('Tidy: 2 final?')).json.name, 'Tidy 2 final');
    assert.equal((await s.post('/api/page', { name: 'Notes & More?/What is DSA?' })).json.name, 'Notes & More/What is DSA');
    assert.equal((await s.page('Notes & More?/What is DSA?')).json.name, 'Notes & More/What is DSA');
    const long = await s.post('/api/page', { name: 'x'.repeat(300) });
    assert.equal(long.json.name, 'x'.repeat(120));
    assert.equal((await s.post('/api/page', { name: '   ' })).json.name, 'Untitled');
    assert.equal((await s.post('/api/page', { name: '...' })).status, 400);
  });

  test('a page that is gone is never mistaken for one with a similar name', async () => {
    const q = encodeURIComponent;
    fs.writeFileSync(s.file('C#.md'), 'about C sharp');
    fs.writeFileSync(s.file('C.md'), 'about C');
    fs.mkdirSync(s.file('D#'));
    fs.mkdirSync(s.file('D'));
    fs.writeFileSync(s.file('D', 'Page.md'), 'in D');
    assert.equal((await s.page('C#')).json.content, 'about C sharp');
    assert.equal((await s.save('C#', 'more about C sharp')).status, 200);
    // One device deletes "C#" and "D#"; another, a moment behind, still has them open.
    assert.equal((await s.del(`/api/page?name=${q('C#')}`)).status, 200);
    assert.equal((await s.del(`/api/folder?name=${q('D#')}`)).json.pages, 0);
    for (const [method, url, body] of [
      ['PUT', `/api/page?name=${q('C#')}`, { content: 'late' }], ['DELETE', `/api/page?name=${q('C#')}`],
      ['POST', '/api/page/rename', { from: 'C#', to: 'E' }], ['POST', '/api/page/move', { name: 'C#', folder: 'D' }],
      ['POST', '/api/page/move', { name: 'C', folder: 'D#' }], ['POST', '/api/page/duplicate', { name: 'C#' }],
      ['DELETE', `/api/folder?name=${q('D#')}`], ['POST', '/api/folder/rename', { from: 'D#', to: 'E' }],
      ['PUT', '/api/order', { parent: 'D#', order: [] }],
    ]) assert.equal((await s.call(method, url, body)).status, 404, `${method} ${url}`);
    assert.equal(s.read('C.md'), 'about C');
    assert.equal(s.read('D', 'Page.md'), 'in D');
    await s.del('/api/page?name=C');
    await s.del('/api/folder?name=D');
  });

  test('a name that only the disk takes for another never costs a note', async () => {
    // To a Mac these pairs are one file name, though they differ in more than case; on
    // Linux they are two. Either way both texts must still be there at the end.
    for (const [one, other] of [['5 \u00b5m', '5 \u03bcm'], ['stra\u00dfe', 'strasse'], ['\ufb01n', 'fin'], ['\u039f\u0394\u039f\u03a3', '\u03bf\u03b4\u03bf\u03c3']]) {
      const ids = { first: one, second: 'Second', third: null };
      await s.post('/api/page', { name: one, content: 'first' });
      await s.post('/api/page', { name: 'Second', content: 'second' });
      const r = await s.post('/api/page/rename', { from: 'Second', to: other });
      assert.ok(r.status === 200 || r.status === 409, `${r.status}`);
      if (r.status === 200) ids.second = other;
      ids.third = (await s.post('/api/page', { name: other, content: 'third' })).json.name;
      await s.del(`/api/page?name=${encodeURIComponent(one)}`);
      await s.post('/api/page', { name: other, content: 'fourth' });
      const item = (await s.get('/api/trash')).json.items.find((i) => i.from === one);
      ids.first = (await s.post('/api/trash/restore', { id: item.id })).json.name;
      for (const [content, id] of Object.entries(ids)) assert.equal((await s.page(id)).json.content, content, id);
      // The same in a folder, and for folders.
      await s.post('/api/folder', { name: 'Twins' });
      await s.post('/api/page/move', { name: ids.first, folder: 'Twins' });
      await s.post('/api/page', { name: other, folder: 'Twins', content: 'fifth' });
      assert.equal(fs.readdirSync(s.file('Twins')).length, 2);
      for (const id of (await s.pages()).pages.filter((p) => /^Twins/.test(p) || Object.values(ids).includes(p) || p.startsWith(other))) {
        await s.del(`/api/page?name=${encodeURIComponent(id)}`);
      }
      await s.post('/api/folder', { name: one });
      fs.writeFileSync(s.file(one, 'In.md'), 'in');
      const f = await s.post('/api/folder/rename', { from: 'Twins', to: other });
      assert.ok(f.status === 200 || f.status === 409, `${f.status}`);
      assert.equal((await s.page(`${one}/In`)).json.content, 'in');
      await s.del(`/api/folder?name=${encodeURIComponent(one)}`);
      await s.del(`/api/folder?name=${encodeURIComponent(f.status === 200 ? other : 'Twins')}`);
    }
  });

  test('a long name is cut to fit any disk, and never through a character', async () => {
    // A Mac allows 255 characters in a file name, Linux 255 bytes: the shorter one counts.
    for (const name of ['가'.repeat(120), '🔍'.repeat(100), `a${'🔍'.repeat(100)}`, `${'é'.repeat(200)}`]) {
      const ids = [(await s.post('/api/page', { name, content: 'long' })).json.name];
      ids.push((await s.post('/api/page', { name })).json.name);
      ids.push((await s.post('/api/page/duplicate', { name: ids[0] })).json.name);
      ids.push((await s.post('/api/page/duplicate', { name: ids[0] })).json.name);
      assert.ok(ids[1].endsWith(' 2') && ids[2].endsWith(' copy') && ids[3].endsWith(' copy 2'), ids.join());
      for (const id of ids) {
        assert.ok(name.startsWith(id.replace(/( copy)?( 2)?$/, '')), id);
        assert.ok(Buffer.byteLength(`${id}.md`) <= 255, id);
        assert.ok(!/\p{Cs}/u.test(id), 'half a character');
        assert.ok(fs.readdirSync(s.vault).includes(`${id}.md`), id);
        assert.equal((await s.page(id)).status, 200);
      }
      assert.equal((await s.page(ids[2])).json.content, 'long');
      for (const id of ids) assert.equal((await s.del(`/api/page?name=${encodeURIComponent(id)}`)).status, 200);
      assert.ok(fs.readdirSync(s.file('.trash')).every((f) => Buffer.byteLength(f) <= 255));
      assert.equal((await s.post('/api/trash/restore', { id: (await s.get('/api/trash')).json.items.find((i) => i.from === ids[0]).id })).json.name, ids[0]);
    }
    // Half a character, sent by a confused client, is cleaned away.
    assert.equal((await s.post('/api/page', { name: 'half \ud83d here' })).json.name, 'half here');
  });
});

// ---------------------------------------------------------------------------
describe('links follow a rename', () => {
  let s;
  const LINKS = [
    'See [[Target]] and [[Target|the target]] and [[ Target ]] and [[target]].',
    'Not these: ![[Target]] `[[Target]]` [[Target 2]] [[Other/Target]] [Target](x)',
    '```',
    '[[Target]] in a code block',
    '```',
    '[[Target]]',
  ].join('\n');
  before(async () => {
    s = await start({
      prepare: (vault) => {
        fs.mkdirSync(path.join(vault, 'Old'));
        fs.mkdirSync(path.join(vault, 'Other'));
        fs.writeFileSync(path.join(vault, 'Target.md'), 'I link to myself: [[Target]]');
        fs.writeFileSync(path.join(vault, 'Linker.md'), BOX('a1', LINKS));
        fs.writeFileSync(path.join(vault, 'Other', 'Deep linker.md'), 'x [[Target]] y [[Old/Inside]] z [[Old/Sub/Leaf|leaf]] [[Old]] [[Older/Inside]]');
        fs.writeFileSync(path.join(vault, 'Old', 'Inside.md'), 'inside');
        fs.writeFileSync(path.join(vault, 'Binary.md'), Buffer.concat([Buffer.from('[[Target]] '), Buffer.from([0xff, 0xfe, 0xfd])]));
        fs.writeFileSync(path.join(vault, 'Untouched.md'), 'no links here');
      },
    });
  });

  test('renaming a page updates [[links]] to it and nothing else', async () => {
    const untouched = fs.statSync(s.file('Untouched.md')).mtimeMs;
    const binary = fs.readFileSync(s.file('Binary.md'));
    assert.equal((await s.post('/api/page/rename', { from: 'Target', to: 'Goal' })).json.name, 'Goal');
    assert.equal(s.read('Linker.md'), BOX('a1', [
      'See [[Goal]] and [[Goal|the target]] and [[ Goal ]] and [[Goal]].',
      'Not these: ![[Target]] `[[Target]]` [[Target 2]] [[Other/Target]] [Target](x)',
      '```',
      '[[Target]] in a code block',
      '```',
      '[[Goal]]',
    ].join('\n')));
    assert.equal(s.read('Goal.md'), 'I link to myself: [[Goal]]');
    assert.ok(s.read('Other', 'Deep linker.md').startsWith('x [[Goal]] y'));
    assert.equal(fs.statSync(s.file('Untouched.md')).mtimeMs, untouched, 'pages without the link are not rewritten');
    assert.ok(fs.readFileSync(s.file('Binary.md')).equals(binary), 'a file that is not clean UTF-8 is left alone');
  });

  test('moving a page, and renaming a folder, update links by id', async () => {
    assert.equal((await s.post('/api/page/move', { name: 'Goal', folder: 'Other' })).json.name, 'Other/Goal');
    assert.ok(s.read('Linker.md').includes('See [[Other/Goal]] and [[Other/Goal|the target]]'));
    assert.equal(s.read('Other', 'Goal.md'), 'I link to myself: [[Other/Goal]]');

    assert.equal((await s.post('/api/folder/rename', { from: 'Old', to: 'New' })).json.id, 'New');
    assert.equal(s.read('Other', 'Deep linker.md'), 'x [[Other/Goal]] y [[New/Inside]] z [[New/Sub/Leaf|leaf]] [[Old]] [[Older/Inside]]');
    assert.deepEqual(fs.readdirSync(s.vault).filter((n) => n.endsWith('.tmp')), []);
  });

  // A plain name means the nearest page with that name. What is renamed or moved, the pages with
  // a link, then the same after the change.
  const PLAIN = [
    ['the page beside it gets another name', ['page', 'Work/Plan', 'Work/Goals'], { 'Work/Plan': 'To myself: [[Plan]]', 'Work/Index': '[[Plan]] and [[plan|it]]', Home: '[[Plan]]' },
      { 'Work/Goals': 'To myself: [[Goals]]', 'Work/Index': '[[Goals]] and [[Goals|it]]', Home: '[[Goals]]' }],
    ['one of the heading of a page', ['page', 'Work/Plan', 'Work/Goals'], { 'Work/Plan': '', Home: '[[Plan#Next year|then]] [[Work/Plan#Costs]] [[work/plan]]' }, { Home: '[[Goals#Next year|then]] [[Work/Goals#Costs]] [[Work/Goals]]' }],
    ['it is found under its new name only with the folder', ['page', 'Work/Plan', 'Work/Goals'], { 'Work/Plan': '', Goals: '', Home: '[[Plan]]' }, { Home: '[[Work/Goals]]' }],
    ['it is still found after a move', ['page', 'Work/Plan', 'Later/Plan'], { 'Work/Plan': '', 'Later/Some': '', Home: '[[Plan]]' }, { Home: '[[Plan]]' }],
    ['another one with that name is nearer after a move', ['page', 'Work/Plan', 'Later/Plan'], { 'Work/Plan': '', 'Work/Old/Plan': '', 'Later/Some': '', 'Work/Index': '[[Plan]]' }, { 'Work/Index': '[[Later/Plan]]' }],
    ['another page gets that name', ['page', 'Some', 'Plan'], { Some: '', 'Work/Plan': '', Home: '[[Plan]], not [[Nothing yet]]' }, { Home: '[[Work/Plan]], not [[Nothing yet]]' }],
    ['the page with the link moves to where another one is nearer', ['page', 'Work/Index', 'Later/Index'], { 'Work/Index': '[[Plan]]', 'Work/Plan': '', 'Later/Plan': '' }, { 'Later/Index': '[[Work/Plan]]' }],
    ['the folder gets another name', ['folder', 'Work', 'Job'], { 'Work/Plan': '', 'Work/Index': '[[Plan]]', Home: '[[Plan]] [[Work/Plan]] [[work/Plan]]' }, { 'Job/Index': '[[Plan]]', Home: '[[Plan]] [[Job/Plan]] [[Job/Plan]]' }],
    ['the one listed first is meant, of two that are as near', ['page', 'B/Plan', 'B/Goals'], { 'A/Plan': '', 'B/Plan': '', Home: '[[Plan]]' }, { Home: '[[Goals]]' }, ['B/', 'A/']],
    ['a name that cannot stand in a link', ['page', 'Work/Plan', 'Work/A [b] c'], { 'Work/Plan': '', Home: '[[Plan]]' }, { Home: '[[A b c]]' }],
  ];
  test('a link by plain name leads to the same page as before', async () => {
    for (const [what, [kind, from, to], pages, changed, order] of PLAIN) {
      for (const name of fs.readdirSync(s.vault)) if (!name.startsWith('.') && name !== 'assets') fs.rmSync(s.file(name), { recursive: true });
      for (const [id, text] of Object.entries(pages)) {
        fs.mkdirSync(path.dirname(s.file(`${id}.md`)), { recursive: true });
        fs.writeFileSync(s.file(`${id}.md`), text);
      }
      if (order) await s.put('/api/order', { parent: '', order });
      assert.equal((await s.post(`/api/${kind}/rename`, { from, to })).status, 200, what);
      for (const [id, text] of Object.entries(changed)) assert.equal(s.read(`${id}.md`), text, `${what}: ${id}`);
    }
  });
});

// ---------------------------------------------------------------------------
describe('links and what only looks like one', () => {
  // "@" stands for the page that is renamed, wherever the app shows a link to it, and "%" for
  // its name in small letters.
  const PAGE = [
    '<!-- box id=a x=80 y=120 w=480 -->',
    '# Heading [[@]]', '',
    'Text [[@]], [[@|shown]], [[ @ ]], **[[@]]**, ==[[@]]== and [[%]]; not [[Tree 2]], [[a/Tree]] or [[Tree',
    'it`s [[@]], it costs $5 [[@]] or $6, \\\\[[@]]', '',
    '- item [[@]]', '    - deep [[@]]', '        - deeper [[@]]', '- [ ] to do [[@]]', '',
    '> quote [[@]]', '',
    '| a | b |', '| - | - |', '| [[@\\|shown]] | `[[Tree]]` |', '',
    '```one line [[Tree]]``` and then [[@]]', '',
    'An embed ![[Tree]] or ![[Tree|200]], `[[Tree]]`, ``a ` [[Tree]]``, `over two', 'lines [[Tree]]`, \\[[Tree]], $[[Tree]]$ and \\([[Tree]]\\)', '',
    '$$', '[[Tree]]', '$$', '',
    '```js', '[[Tree]]', '', '[[Tree]]', '```', '',
    '~~~', '```', '[[Tree]]', '~~~', '[[@]]', '',
    '- code in a list', '  ```', '  [[Tree]]', '  ```', '  [[@]]', '',
    '1. and deeper', '', '    ```py', '    [[Tree]]', '    ```', '',
    '> ```', '> [[Tree]] in a quote, never closed', '', 'so this is text: [[@]]', '',
    '    [[Tree]] indented code', '',
    '```', '[[Tree]] never closed, so it ends with its box',
    '<!-- box id=b x=80 y=900 w=480 type=group title="[[Tree]]" -->',
    'the next box [[@]]', '',
  ];

  test('a rename changes every link to the page, and not one character more', async () => {
    const s = await start({
      prepare: (vault) => {
        fs.writeFileSync(path.join(vault, 'Tree.md'), 'a tree');
        for (const [name, eol] of [['Unix', '\n'], ['Windows', '\r\n'], ['Old Mac', '\r']]) {
          fs.writeFileSync(path.join(vault, `${name}.md`), PAGE.join(eol).replaceAll('@', 'Tree').replaceAll('%', 'tree'));
        }
        fs.writeFileSync(path.join(vault, 'Mixed.md'), '\ufeffone [[Tree]]\r\ntwo [[Tree]]\nthree [[Tree]]');
        fs.writeFileSync(path.join(vault, 'Only code.md'), '```\n[[Tree]]\n```\n');
      },
    });
    const before = fs.statSync(s.file('Only code.md')).ino;
    const phone = (await s.page('Unix')).json;

    assert.equal((await s.post('/api/page/rename', { from: 'Tree', to: 'Bush' })).json.name, 'Bush');
    for (const [name, eol] of [['Unix', '\n'], ['Windows', '\r\n'], ['Old Mac', '\r']]) {
      assert.deepEqual(s.read(`${name}.md`).split(eol), PAGE.map((line) => line.replace(/[@%]/g, 'Bush')), name);
    }
    const mixed = (to) => `\ufeffone [[${to}]]\r\ntwo [[${to}]]\nthree [[${to}]]`;
    assert.equal(s.read('Mixed.md'), mixed('Bush'));
    assert.equal(fs.statSync(s.file('Only code.md')).ino, before, 'a page with nothing to change is not written');

    // Another device that has the page open notices, and cannot write the old links back.
    const now = (await s.page('Unix')).json;
    assert.notEqual(now.rev, phone.rev);
    const late = await s.save('Unix', `${phone.content}typed`, phone.rev);
    assert.equal(late.status, 409);
    assert.equal(late.json.rev, now.rev);
    assert.ok(late.json.content.includes('[[Bush]]'));

    // A new name goes in as it is, also one that means something to a search and replace.
    assert.equal((await s.post('/api/page/rename', { from: 'Bush', to: "$& $1 $' tree" })).json.name, "$& $1 $' tree");
    assert.equal(s.read('Mixed.md'), mixed("$& $1 $' tree"));
    await s.stop();
  });
});

// ---------------------------------------------------------------------------
describe('change events', () => {
  test('changes inside folders are announced; hidden and temp files are not', async () => {
    const s = await start({
      prepare: (vault) => {
        fs.mkdirSync(path.join(vault, 'DSA', 'Trees'), { recursive: true });
        fs.writeFileSync(path.join(vault, 'DSA', 'Trees', 'Page.md'), 'one');
      },
    });
    const ev = events(s);
    await ev.ready;
    await sleep(400); // let the events from starting up settle

    let wait = ev.next();
    fs.writeFileSync(s.file('DSA', 'Trees', 'Page.md'), 'edited in another app');
    assert.equal(await wait, true, 'an outside edit deep in a folder');
    await sleep(400);

    wait = ev.next();
    await s.save('DSA/Trees/Page', 'saved through the API');
    assert.equal(await wait, true, 'a save through the API');
    await sleep(400);

    wait = ev.next();
    await s.post('/api/folder', { name: 'Empty', parent: 'DSA' });
    assert.equal(await wait, true, 'a new folder');
    await sleep(400);

    wait = ev.next(900);
    fs.writeFileSync(s.file('DSA', 'Trees', '.Page.md.0a1b2c3d.tmp'), 'temp');
    fs.rmSync(s.file('DSA', 'Trees', '.Page.md.0a1b2c3d.tmp'));
    fs.mkdirSync(s.file('.trash'), { recursive: true });
    fs.writeFileSync(s.file('.trash', 'x.md'), 'trash');
    fs.writeFileSync(s.file('.canvas-notes-scratch'), 'hidden');
    assert.equal(await wait, false, 'hidden files, temp files and the trash stay quiet');

    // One burst of changes is one event, not one per file.
    const seen = ev.count();
    wait = ev.next();
    for (let i = 0; i < 10; i++) fs.writeFileSync(s.file('DSA', `Burst ${i}.md`), 'b');
    await wait;
    await sleep(500);
    assert.ok(ev.count() - seen <= 2, `a burst made ${ev.count() - seen} events`);

    // A program that never stops writing is still heard, but not at every write.
    const before = ev.count();
    for (let i = 0; i < 50; i++) { fs.writeFileSync(s.file('DSA', 'Burst 1.md'), `again ${i}`); await sleep(50); }
    const heard = ev.count() - before;
    assert.ok(heard >= 1 && heard <= 4, `${heard} events in two and a half seconds`);
    ev.close();
    await s.stop();
  });

  // Both ways of watching, side by side. (Windows keeps a folder that is watched on its own from
  // being renamed, and has no need of it.)
  const ways = [['the whole tree', {}], ...(WINDOWS ? [] : [['folder by folder', { NOTES_WATCH: 'folders' }]])];
  test('one change is one event, sent when it is complete', () => Promise.all(ways.map(async ([way, env]) => {
    const s = await start({
      env,
      prepare: (vault) => {
        fs.mkdirSync(path.join(vault, 'DSA', 'Trees'), { recursive: true });
        fs.writeFileSync(path.join(vault, 'Hub.md'), 'hub');
        for (let i = 0; i < 80; i++) fs.writeFileSync(path.join(vault, 'DSA', `Link ${i}.md`), 'see [[Hub]]');
      },
    });
    const ev = events(s);
    await ev.ready;
    await sleep(500);
    const links = (to) => Array.from({ length: 80 }, (_, i) => s.read('DSA', `Link ${i}.md`)).every((text) => text === `see [[${to}]]`);

    for (const [what, change, done] of [
      ['a save', () => s.save('Hub', 'changed')],
      ['a new page', () => s.post('/api/page', { name: 'New', folder: 'DSA/Trees' })],
      ['a rename that changes many links', () => s.post('/api/page/rename', { from: 'Hub', to: 'Center' }), () => links('Center')],
      ['a folder rename', () => s.post('/api/folder/rename', { from: 'DSA/Trees', to: 'DSA/Woods' }), () => s.has('DSA', 'Woods', 'New.md')],
      ['a new order', () => s.put('/api/order', { order: ['DSA/', 'Center'] })],
      ['an upload', () => s.call('POST', '/api/asset?name=a.bin', Buffer.alloc(3 * 1024 * 1024, 1))],
      ['a deleted page', () => s.del(`/api/page?name=${encodeURIComponent('DSA/Woods/New')}`)],
    ]) {
      const seen = ev.count();
      const wait = ev.next();
      const changing = change();
      assert.equal(await wait, true, `${way}: ${what}`);
      if (done) assert.ok(done(), `${way}: told of ${what} before it was complete`);
      assert.ok((await changing).status < 300);
      await sleep(350);
      assert.ok(ev.count() - seen <= 2, `${way}: ${what} made ${ev.count() - seen} events`);
    }

    // What changes nothing in the notes is not worth a word. Windows tells of a file once more
    // when it has really written it, so let that pass first.
    for (let i = 0; WINDOWS && i < 8 && await ev.next(1500); i++);
    const names = [];
    const own = way === 'the whole tree' && process.platform !== 'linux'
      && fs.watch(s.vault, { recursive: true }, (type, name) => names.push(`${type} ${name}`));
    const wait = ev.next(700);
    await s.save('Center', 'changed');
    await s.put('/api/settings', { theme: 'light' });
    await s.save('Center', 'a conflict', 'stale');
    await s.post('/api/page/rename', { from: 'Center', to: 'Center' });
    await s.post('/api/page/rename', { from: 'Nowhere', to: 'Center' });
    await s.pages();
    assert.equal(await wait, false, `${way}: nothing happened, but it heard of ${names.join(', ')}`);
    if (own) own.close();
    ev.close();
    await s.stop();
  })));

  test('watching folder by folder, as on Linux, hears the same changes', { skip: WINDOWS }, async () => {
    const s = await start({
      // With a disk that takes its time, so that a new folder is not watched at once.
      env: (home) => {
        fs.writeFileSync(path.join(home, 'slow.js'), `const fsp = require('node:fs/promises');
          const { readdir } = fsp;
          fsp.readdir = (...args) => new Promise((done) => setTimeout(done, 60)).then(() => readdir(...args));`);
        return { NOTES_WATCH: 'folders', NODE_OPTIONS: `--require "${path.join(home, 'slow.js')}"` };
      },
      prepare: (vault) => {
        fs.mkdirSync(path.join(vault, 'DSA', 'Trees'), { recursive: true });
        fs.writeFileSync(path.join(vault, 'DSA', 'Trees', 'Page.md'), 'one');
      },
    });
    const ev = events(s);
    await ev.ready;
    const hears = async (what, change, ms = 5000) => {
      const heard = ev.next(ms);
      change();
      assert.equal(await heard, true, what);
    };
    // It starts to watch while it starts to answer, so the first edit may come too early.
    let edits = 0;
    assert.ok(await until(() => {
      fs.writeFileSync(s.file('DSA', 'Trees', 'Page.md'), `edited in another app ${edits += 1}`);
      return ev.next(1500);
    }, 10000), 'an outside edit deep in a folder');
    await sleep(600);

    // A folder made later is watched from before anyone hears of it.
    await hears('a new folder', () => fs.mkdirSync(s.file('DSA', 'Later')));
    await hears('a page in it, put there at once', () => fs.writeFileSync(s.file('DSA', 'Later', 'New.md'), 'new'));
    await sleep(600);
    // So is one that takes the place of another, as when a sync program replaces it.
    await hears('a folder replaced', () => {
      fs.rmSync(s.file('DSA', 'Later'), { recursive: true });
      fs.mkdirSync(s.file('DSA', 'Later'));
    });
    await hears('a page in the new one', () => fs.writeFileSync(s.file('DSA', 'Later', 'New.md'), 'newer'));
    await sleep(600);

    const quiet = ev.next(900);
    fs.writeFileSync(s.file('DSA', 'Later', '.New.md.0a1b2c3d.tmp'), 'temp');
    assert.equal(await quiet, false);
    ev.close();
    await s.stop();
  });
});

// ---------------------------------------------------------------------------
// The server does one thing at a time, so a text that keeps it busy keeps everybody waiting.
// These are made to do that: each took the server from ten seconds to several minutes once.
describe('texts made to be slow', () => {
  const ACCENTS = '\u0316\u0301'.repeat(80000);
  const EMBEDS = { head: '<head ', html: '<html ', doctype: '<!doctype ', scheme: 'color-scheme:', meta: 'name=color-scheme ' };
  let s;
  before(async () => {
    s = await start({
      prepare: (vault) => {
        fs.mkdirSync(path.join(vault, 'assets'));
        fs.writeFileSync(path.join(vault, 'Target.md'), 'here');
        fs.writeFileSync(path.join(vault, 'Long word.md'), `<!-- box id=a ${'x'.repeat(300000)} -->\na needle\n`);
        fs.writeFileSync(path.join(vault, 'Accents.md'), `a needle ${ACCENTS}\n`);
        fs.writeFileSync(path.join(vault, 'Blanks.md'), `[[Target]] [[a${' '.repeat(300000)}b]] [[ Target ]]`);
        fs.writeFileSync(path.join(vault, 'Brackets.md'), `[[Target]] ${'\\('.repeat(200000)} [[Target]]`);
        fs.writeFileSync(path.join(vault, 'Names.md'), `[[Target]] [[a${ACCENTS}]] [[a${'.'.repeat(100000)}b]] [[Target]]`);
        for (const [name, piece] of Object.entries(EMBEDS)) fs.writeFileSync(path.join(vault, 'assets', `${name}.html`), piece.repeat(300000 / piece.length));
      },
    });
  });
  const quick = async (what, ask) => {
    const from = Date.now();
    const answer = await ask();
    assert.ok(Date.now() - from < 4000, `${what} took ${Date.now() - from} ms`);
    return answer;
  };

  test('searching', async () => {
    const { json } = await quick('a search', () => s.get('/api/search?q=needle'));
    assert.deepEqual(json.results.map((r) => r.page).sort(), ['Accents', 'Long word']);
  });

  test('renaming a page that they link to', async () => {
    assert.equal((await quick('the rename', () => s.post('/api/page/rename', { from: 'Target', to: 'Goal' }))).status, 200);
    assert.equal(s.read('Blanks.md'), `[[Goal]] [[a${' '.repeat(300000)}b]] [[ Goal ]]`);
    assert.equal(s.read('Brackets.md'), `[[Goal]] ${'\\('.repeat(200000)} [[Goal]]`);
    assert.equal(s.read('Names.md'), `[[Goal]] [[a${ACCENTS}]] [[a${'.'.repeat(100000)}b]] [[Goal]]`);
  });

  test('names with a heap of accents', async () => {
    // Some disks take what is left of such a name, others (the one of a Mac) do not.
    const r = await quick('a new page', () => s.post('/api/page', { name: `a${ACCENTS}` }));
    if (r.status === 201) assert.ok(s.has(`${r.json.name}.md`));
    else assert.deepEqual([r.status, r.json.error], [400, 'That name cannot be used on this computer.']);
  });

  test('embedded files, made ready for the dark theme', async () => {
    for (const [name, piece] of Object.entries(EMBEDS)) {
      const { status, text } = await quick(name, () => s.get(`/embed/assets/${name}.html?scheme=dark`));
      assert.equal(status, 200);
      assert.ok(text.includes(piece.repeat(100)), name);
    }
  });
});

// ---------------------------------------------------------------------------
describe('embedded files in the theme of the app', () => {
  // Each file as it was written, and as it is sent for the dark theme: "+" is where the app's
  // own lines go, "*" the same with the line that switches the file's dark styles on.
  const FILES = {
    whole: [
      '<!doctype html><html lang=en><head data-a="1"><title>T</title></head><style>@media (prefers-color-scheme:dark){b{color:red}}</style>',
      '<!doctype html><html lang=en><head data-a="1">*<title>T</title></head><style>@media (min-width: 0px){b{color:red}}</style>',
    ],
    'a header is no head': [
      '<!DOCTYPE html><header>x</header><style>:root{color-scheme: light dark}</style>',
      '<!DOCTYPE html>*<header>x</header><style>:root{color-scheme: light dark}</style>',
    ],
    'a head without an end': ['<!doctype html><html><p>light-dark(red, blue)</p><head ', '<!doctype html><html>*<p>light-dark(red, blue)</p><head '],
    'a part of a page': ['<meta name="color-scheme" content="dark"><p>x', '*<meta name="color-scheme" content="dark"><p>x'],
    'dark, but no dark styles': ['<!doctype html><p>color-scheme: light; dark', '<!doctype html>+<p>color-scheme: light; dark'],
  };
  test('its own dark styles are switched on, and the rest stays as it was', async () => {
    const s = await start({
      prepare: (vault) => {
        fs.mkdirSync(path.join(vault, 'assets'));
        for (const [name, [written]] of Object.entries(FILES)) fs.writeFileSync(path.join(vault, 'assets', `${name}.html`), written);
      },
    });
    for (const [name, [written, sent]] of Object.entries(FILES)) {
      const get = async (scheme) => (await s.get(`/embed/assets/${encodeURIComponent(name)}.html${scheme}`)).text;
      const short = (text) => text.replace(/(<style>:root\{color-scheme:dark !important\}<\/style>)?<script>.*?<\/script>/s, (_all, dark) => (dark ? '*' : '+'));
      assert.equal(short(await get('?scheme=dark')), sent, name);
      assert.equal((await get('')).replace(/<script>.*?<\/script>/s, ''), written, name);
    }
    await s.stop();
  });
});

// ---------------------------------------------------------------------------
describe('the rest of the API still works', () => {
  let s;
  before(async () => { s = await start(); });

  test('the first run makes a Welcome page; a vault with pages only in folders gets none', async () => {
    assert.ok(s.has('Welcome.md') && s.has('assets', 'welcome-demo.html'));
    const t = await start({
      prepare: (vault) => {
        fs.mkdirSync(path.join(vault, 'Only'));
        fs.writeFileSync(path.join(vault, 'Only', 'Page.md'), 'p');
      },
    });
    assert.deepEqual((await t.pages()).pages, ['Only/Page']);
    assert.ok(!t.has('Welcome.md'));
    await t.stop();
  });

  test('where an embedded file is gone, its box says so, in the theme of the app', async () => {
    const r = await s.get('/embed/assets/gone.html?scheme=dark');
    assert.equal(r.status, 404);
    assert.match(r.text, /This file is not there any more\./);
    assert.match(r.text, /color-scheme:dark/);
  });

  test('the old client calls answer in shapes it understands', async () => {
    const created = await s.post('/api/page', { name: 'Untitled', after: 'Welcome', content: '' });
    assert.equal(created.status, 201);
    assert.equal(created.json.name, 'Untitled');
    const saved = await s.put('/api/page?name=Untitled', { content: 'text' });
    assert.equal(saved.json.ok, true);
    const got = await s.page('Untitled');
    assert.equal(got.json.name, 'Untitled');
    assert.equal(got.json.content, 'text');
    assert.deepEqual((await s.post('/api/page/rename', { from: 'Untitled', to: 'Project ideas' })).json, { name: 'Project ideas' });
    const clash = await s.post('/api/page/rename', { from: 'Project ideas', to: 'welcome' });
    assert.equal(clash.status, 409);
    assert.equal(clash.json.error, 'A page named “welcome” already exists.');
    const order = await s.put('/api/order', { order: ['Project ideas', 'Welcome'] });
    assert.deepEqual(order.json.pages, ['Project ideas', 'Welcome']);
    assert.deepEqual((await s.del('/api/page?name=Project%20ideas')).json, { ok: true });
    assert.ok(fs.readdirSync(s.file('.trash')).some((f) => f.startsWith('Project ideas')));
    assert.deepEqual((await s.pages()).pages, ['Welcome']);
  });

  test('settings: defaults, a partial change, and a bad value that changes nothing', async () => {
    hasSettings((await s.get('/api/settings')).json);
    hasSettings((await s.put('/api/settings', { embedTheme: false })).json, { embedTheme: false });
    const changed = {
      theme: 'system', embedTheme: false, snap: false, boxBorder: 'dashed', codeLang: 'c++',
      closeBrackets: false, autocomplete: false, lineNumbers: false,
    };
    hasSettings((await s.put('/api/settings', changed)).json, changed);
    hasSettings((await s.put('/api/settings', { codeLang: '' })).json, { ...changed, codeLang: '' });
    await s.put('/api/settings', { codeLang: 'c++' });

    const bad = {
      theme: ['neon', null, 1], embedTheme: ['yes', 0, null], snap: ['true', 1], boxBorder: ['wavy', '', true, null],
      codeLang: ['two words', '<b>', 'x'.repeat(31), 5, null, ['js']], closeBrackets: ['on'], autocomplete: [1], lineNumbers: [{}],
    };
    for (const [key, values] of Object.entries(bad)) {
      for (const value of values) {
        // A good value beside a bad one is not saved either.
        const r = await s.put('/api/settings', { theme: 'light', [key]: value });
        assert.equal(r.status, 400, `${key}: ${JSON.stringify(value)}`);
        assert.ok(r.json.error.includes(key), r.json.error);
      }
    }
    // Keys the server does not know are ignored, not stored.
    const r = await s.put('/api/settings', { zoom: 3, __proto__x: 1, constructor: 'x' });
    assert.equal(r.status, 200);
    assert.ok(!('zoom' in r.json) && !Object.hasOwn(r.json, 'constructor'));
    hasSettings((await s.get('/api/settings')).json, changed);
    assert.ok(!s.read('.canvas-notes', 'settings.json').includes('zoom'));
    for (const body of [null, [], 'dark']) assert.equal((await s.put('/api/settings', body)).status, 400);
  });

  test('settings changed at the same moment are all kept', async () => {
    const keys = ['snap', 'closeBrackets', 'autocomplete', 'lineNumbers', 'embedTheme'];
    for (const on of [true, false, true, false]) {
      await Promise.all(keys.map((key) => s.put('/api/settings', { [key]: on })));
      const now = (await s.get('/api/settings')).json;
      for (const key of keys) assert.equal(now[key], on, key);
    }
  });

  test('a damaged setting falls back to its default, and only that one', async () => {
    const t = await start({
      prepare: (vault) => {
        fs.writeFileSync(path.join(vault, 'Page.md'), 'p');
        fs.mkdirSync(path.join(vault, '.canvas-notes'));
        fs.writeFileSync(path.join(vault, '.canvas-notes', 'settings.json'),
          JSON.stringify({ theme: 'neon', embedTheme: 'no', snap: false, boxBorder: 7, codeLang: 'js', lineNumbers: false }));
      },
    });
    hasSettings((await t.get('/api/settings')).json, { snap: false, codeLang: 'js', lineNumbers: false });
    assert.ok((await t.get('/')).text.includes('data-theme="dark"'));
    for (const odd of ['null', '[]', '"dark"', '7', '']) {
      fs.writeFileSync(t.file('.canvas-notes', 'settings.json'), odd);
      hasSettings((await t.get('/api/settings')).json);
    }
    assert.equal(t.stderr(), '');
    await t.stop();
  });

  test('uploads are unchanged', async () => {
    const up = await s.call('POST', `/api/asset?name=${encodeURIComponent('../../evil name.PNG')}`, Buffer.from('png'));
    assert.deepEqual(up.json, { path: 'assets/evil name.png', name: 'evil name.png' });
    assert.equal((await s.get('/files/assets/evil%20name.png')).text, 'png');
    assert.equal((await s.get('/files/Welcome.md')).status, 200);
  });
});

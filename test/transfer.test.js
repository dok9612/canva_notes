// Tests for import and export: the zip reader and writer on their own, then the routes on
// the real server with a throwaway notes folder. No dependencies:
//   node --test test/transfer.test.js
'use strict';
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { Readable } = require('node:stream');

const zip = require('../lib/zip');
const refs = require('../lib/refs');
const createTransfer = require('../lib/transfer');
const createStore = require('../lib/store');
const { weave, toUtf8, parseOrder } = require('../lib/import');

const FIRST_PORT = Number(process.env.TEST_PORT) || 4820;
const SERVER = path.join(__dirname, '..', 'server.js');
const SECRET = 'TOP-SECRET-7f3a';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-notes-zips-'));
const tempDir = (name) => fs.mkdtempSync(path.join(temp, `${name}-`));
const servers = new Set();
after(async () => {
  await Promise.all([...servers].map((s) => s.stop()));
  fs.rmSync(temp, { recursive: true, force: true });
});

// ---------- files ----------
function write(dir, files) {
  for (const [name, data] of Object.entries(files)) {
    const file = path.join(dir, name);
    if (name.endsWith('/')) { fs.mkdirSync(file, { recursive: true }); continue; }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
  }
}
// Every file under a directory with a digest of its bytes, and every folder, names in NFC.
function snapshot(dir, { hidden = true } = {}) {
  const out = {};
  const walk = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (!hidden && e.name.startsWith('.')) continue;
      const name = rel + e.name.normalize('NFC');
      if (e.isDirectory()) { out[`${name}/`] = ''; walk(path.join(d, e.name), `${name}/`); } else out[name] = crypto.createHash('sha1').update(fs.readFileSync(path.join(d, e.name))).digest('hex').slice(0, 12);
    }
  };
  walk(dir, '');
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
}
const noise = (size, seed = 1) => {
  const out = Buffer.alloc(size);
  for (let i = 0, x = seed; i < size; i++) { x = (Math.imul(x, 1103515245) + 12345) >>> 0; out[i] = x >>> 16; }
  return out;
};
const has = (command) => spawnSync('/bin/sh', ['-c', `command -v ${command}`]).status === 0;
const run = (command, args, options = {}) => {
  const done = spawnSync(command, args, { encoding: 'utf8', ...options });
  assert.equal(done.status, 0, `${command} ${args.join(' ')}: ${done.stdout}${done.stderr}`);
  return done.stdout;
};

// ---------- zips ----------
/** { 'A.md': 'text', 'Empty/': null } as a zip. */
const zipOf = (files) => zip.zipToBuffer(Object.entries(files)
  .map(([name, data]) => (name.endsWith('/') ? { name, directory: true } : { name, data })));
/** A zip as { name: Buffer }; folders are null. */
async function unzip(buffer) {
  const { entries, read } = await zip.openZip(zip.bufferSource(buffer));
  const out = {};
  for (const entry of entries) out[entry.directory ? `${entry.name}/` : entry.name] = entry.directory ? null : await read(entry);
  return out;
}
// A zip put together by hand, in which any field of any entry can be a lie.
function rawZip(files, { before: lead = Buffer.alloc(0), comment = '', end = {} } = {}) {
  const parts = [lead];
  const central = [];
  let at = 0;
  for (const f of files) {
    const name = Buffer.isBuffer(f.name) ? f.name : Buffer.from(f.name);
    const data = Buffer.from(f.data ?? '');
    const method = f.method ?? 0;
    const body = f.body ?? (method === 8 ? zlib.deflateRawSync(data) : data);
    const v = { flags: 0, crc: zip.crc32(data), size: data.length, packed: body.length, offset: at, madeBy: 0x0314, attributes: 0, extra: Buffer.alloc(0), ...f };
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(v.flags, 6); local.writeUInt16LE(method, 8);
    local.writeUInt32LE(v.crc >>> 0, 14); local.writeUInt32LE(v.packed >>> 0, 18); local.writeUInt32LE(v.size >>> 0, 22); local.writeUInt16LE(name.length, 26);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0); head.writeUInt16LE(v.madeBy, 4); head.writeUInt16LE(20, 6); head.writeUInt16LE(v.flags, 8); head.writeUInt16LE(method, 10);
    head.writeUInt32LE(v.crc >>> 0, 16); head.writeUInt32LE(v.packed >>> 0, 20); head.writeUInt32LE(v.size >>> 0, 24); head.writeUInt16LE(name.length, 28);
    head.writeUInt16LE(v.extra.length, 30); head.writeUInt32LE(v.attributes >>> 0, 38); head.writeUInt32LE(v.offset >>> 0, 42);
    central.push(head, name, v.extra);
    if (f.shared) continue; // uses the bytes of another entry
    parts.push(local, name, body);
    at += 30 + name.length + body.length;
  }
  const directory = Buffer.concat(central);
  const tail = Buffer.alloc(22);
  const e = { count: files.length, total: files.length, size: directory.length, offset: at, disk: 0, ...end };
  tail.writeUInt32LE(0x06054b50, 0); tail.writeUInt16LE(e.disk, 4); tail.writeUInt16LE(e.count, 8); tail.writeUInt16LE(e.total, 10);
  tail.writeUInt32LE(e.size >>> 0, 12); tail.writeUInt32LE(e.offset >>> 0, 16); tail.writeUInt16LE(Buffer.byteLength(comment), 20);
  return Buffer.concat([...parts, directory, tail, Buffer.from(comment)]);
}
const openRaw = (files, options, limits) => zip.openZip(zip.bufferSource(rawZip(files, options)), limits);
const refuses = (promise, code, words) => assert.rejects(promise, (err) => {
  assert.ok(err instanceof zip.ZipError, `a ${err.name}, not a ZipError: ${err.stack}`);
  assert.equal(err.code, code, err.message);
  if (words) assert.match(err.message, words);
  return true;
});
const SYMLINK = 0o120777 * 0x10000;

// ---------- the server ----------
async function start({ files = {}, prepare, env } = {}) {
  const home = tempDir('server');
  const vault = path.join(home, 'vault');
  fs.mkdirSync(vault);
  write(vault, files);
  if (prepare) prepare(vault, home);
  let wanted = FIRST_PORT;
  while ([...servers].some((s) => s.port === wanted)) wanted += 1;
  const child = spawn(process.execPath, [SERVER, '--vault', vault, '--port', String(wanted)], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const server = { home, vault, port: wanted, output: () => out };
  server.stop = () => new Promise((resolve) => {
    servers.delete(server);
    if (child.exitCode !== null || child.signalCode) return resolve();
    child.once('exit', resolve);
    child.kill();
  });
  servers.add(server);
  let running = null;
  for (const end = Date.now() + 20000; !running; running = /running at http:\/\/127\.0\.0\.1:(\d+)\//.exec(out)) {
    if (child.exitCode !== null || Date.now() > end) throw new Error(`the server did not start: ${out}`);
    await sleep(25);
  }
  server.port = Number(running[1]); // the next one, if another program had that port
  server.base = `http://127.0.0.1:${server.port}`;

  server.fetch = (url, init = {}) => fetch(server.base + url, init);
  server.json = async (method, url, body) => {
    const res = await server.fetch(url, { method, headers: { Origin: server.base, ...(body !== undefined && { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, ...(await res.json()) };
  };
  server.export = async (query = '') => {
    const res = await server.fetch(`/api/export${query}`);
    const body = Buffer.from(await res.arrayBuffer());
    assert.equal(res.status, 200, body.toString('utf8').slice(0, 300));
    return body;
  };
  server.import = async (name, body, options = {}) => {
    const query = new URLSearchParams({ name, ...options });
    const res = await server.fetch(`/api/import?${query}`, { method: 'POST', headers: { Origin: server.base }, body });
    return { status: res.status, ...(await res.json()) };
  };
  server.importZip = async (files, options) => {
    const done = await server.import('notes.zip', Buffer.isBuffer(files) ? files : await zipOf(files), options);
    assert.equal(done.status, 200, done.error);
    return done;
  };
  server.read = (...rel) => fs.readFileSync(path.join(vault, ...rel), 'utf8');
  server.has = (...rel) => fs.existsSync(path.join(vault, ...rel));
  server.pages = async () => (await server.json('GET', '/api/pages')).pages;
  server.order = () => JSON.parse(server.read('.canvas-notes', 'order.json')).order;
  server.leftovers = () => Object.keys(snapshot(vault)).filter((name) => name.endsWith('.tmp'));
  // Everything a page shows or links to, fetched the way the app would: { path: bytes }.
  server.shown = async (id) => {
    const got = {};
    for (const ref of refs.findRefs(server.read(`${id}.md`))) {
      const file = refs.appFile(ref);
      if (!file) continue;
      const res = await server.fetch(`/files/${file.split('/').map(encodeURIComponent).join('/')}`);
      got[file] = res.status === 200 ? Buffer.from(await res.arrayBuffer()).toString('latin1') : res.status;
    }
    return got;
  };
  return server;
}
// A server on a folder that holds nothing but what is given: no Welcome page.
async function startEmpty(files = {}, options = {}) {
  const s = await start({ files: { 'x.md': '', ...files }, ...options });
  fs.rmSync(path.join(s.vault, 'x.md'));
  return s;
}
async function withServer(files, task, options) {
  const s = await startEmpty(files, options);
  try { await task(s); } finally { await s.stop(); }
}

// ---------------------------------------------------------------------------
describe('zip: writing and reading back', () => {
  test('the checksum is right, with and without the one in zlib', () => {
    const data = noise(100000);
    assert.equal(zip.tableCrc32(Buffer.from('123456789')), 0xcbf43926);
    assert.equal(zip.crc32(Buffer.from('123456789')), 0xcbf43926);
    assert.equal(zip.tableCrc32(data), zip.crc32(data));
    assert.equal(zip.tableCrc32(data.subarray(777), zip.tableCrc32(data.subarray(0, 777))), zip.crc32(data));
  });

  test('times survive, and impossible ones are pulled into range', () => {
    const when = new Date(2024, 1, 29, 23, 59, 58);
    const { time, day } = zip.toDosTime(when);
    assert.equal(zip.fromDosTime(time, day).getTime(), when.getTime());
    const old = zip.toDosTime(new Date(1960, 0, 1));
    assert.equal(zip.fromDosTime(old.time, old.day).getFullYear(), 1980);
    const far = zip.toDosTime(new Date(2300, 0, 1));
    assert.equal(zip.fromDosTime(far.time, far.day).getFullYear(), 2107);
  });

  test('names in any language, empty files, folders and large files come back as they were', async () => {
    const big = noise(6 * 1024 * 1024);
    const text = Buffer.from('가나다 abc\n'.repeat(400000));
    const mtime = new Date('2023-05-06T07:08:09Z');
    const files = [
      { name: 'DSA/이진 탐색.md', data: '# 이진 탐색', mtime }, { name: 'emoji 🚀 & ünïcödé.md', data: 'x' },
      { name: 'empty.md', data: '' }, { name: 'Empty folder', directory: true },
      { name: 'assets/big.bin', data: big }, { name: 'assets/pic.png', data: noise(5000) },
      { name: 'streamed.txt', data: Readable.from([text.subarray(0, 1e6), text.subarray(1e6)]) },
      { name: 'streamed.png', data: Readable.from([big]) }, { name: 'streamed empty', data: Readable.from([]) },
    ];
    const archive = await zip.zipToBuffer(files);
    const { entries, read, skipped } = await zip.openZip(zip.bufferSource(archive));
    assert.deepEqual(entries.map((e) => e.name), files.map((f) => f.name));
    assert.deepEqual(skipped, []);
    const got = Object.fromEntries(await Promise.all(entries.map(async (e) => [e.name, await read(e)])));
    assert.equal(got['DSA/이진 탐색.md'].toString(), '# 이진 탐색');
    assert.equal(got['empty.md'].length, 0);
    assert.equal(got['streamed empty'].length, 0);
    assert.ok(got['assets/big.bin'].equals(big) && got['streamed.png'].equals(big) && got['streamed.txt'].equals(text));
    assert.equal(entries[0].mtime.getTime(), mtime.getTime());
    assert.equal(entries[3].directory, true);
    assert.equal(entries.find((e) => e.name === 'assets/pic.png').method, 0, 'a picture is stored, not deflated');
    assert.ok(archive.length < 2 * big.length + text.length / 10, 'text is deflated');
    // Flag bit 11 says the names are UTF-8.
    assert.equal(archive.readUInt16LE(6) & 0x0800, 0x0800);
  });

  test('thousands of files', async () => {
    const files = Array.from({ length: 5000 }, (_, i) => ({ name: `f${i % 50}/note ${i}.md`, data: `note ${i}` }));
    const { entries, read } = await zip.openZip(zip.bufferSource(await zip.zipToBuffer(files)));
    assert.equal(entries.length, 5000);
    assert.equal((await read(entries[4321])).toString(), 'note 4321');
  });

  test('the writer waits for the reader, and never runs ahead of it', async () => {
    let waiting = 0;
    let most = 0;
    const writer = zip.createZipWriter(async (chunk) => {
      waiting += chunk.length;
      most = Math.max(most, waiting);
      await sleep(0);
      waiting -= chunk.length;
    });
    const piece = noise(64 * 1024);
    await writer.add('big.bin', (async function* many() { for (let i = 0; i < 400; i++) yield piece; })());
    await writer.end();
    assert.ok(most < 1024 * 1024, `${most} bytes were waiting at once`);
  });

  test('a writer that fails stops the whole thing', async () => {
    let closed = false;
    const source = (async function* endless() { try { for (;;) yield noise(100000); } finally { closed = true; } })();
    const writer = zip.createZipWriter((chunk) => { if (chunk.length > 1000) throw new Error('gone'); });
    await assert.rejects(writer.add('big.bin', source), /gone/);
    assert.equal(closed, true, 'the file being read was let go');
  });

  test('bad names and doubles cannot be written', async () => {
    for (const name of ['../x', 'a//b', '', 'a/./b', 'a\0b']) await refuses(zipOf({ [name || ' /../']: 'x' }), 'BAD_NAME');
    await refuses(zip.zipToBuffer([{ name: 'a', data: '' }, { name: 'a', data: '' }]), 'DUPLICATE');
  });
});

// ---------------------------------------------------------------------------
describe('zip: with other programs', () => {
  const files = {
    'My Vault/이진 탐색.md': '# 이진 탐색\n', 'My Vault/sub/ünï.md': 'x', 'My Vault/empty.md': '',
    'My Vault/pic.png': noise(300000), 'My Vault/big.txt': Buffer.from('line of text\n'.repeat(500000)),
  };
  const expected = () => { const dir = tempDir('expected'); write(dir, files); return snapshot(dir); };
  async function ours() {
    const file = path.join(tempDir('ours'), 'ours.zip');
    const items = Object.entries(files).map(([name, data]) => ({ name, data: name.endsWith('big.txt') ? Readable.from([data]) : data }));
    fs.writeFileSync(file, await zip.zipToBuffer([{ name: 'My Vault', directory: true }, { name: 'My Vault/sub', directory: true }, ...items]));
    return file;
  }

  test('unzip opens ours', { skip: !has('unzip') }, async () => {
    const file = await ours();
    assert.match(run('unzip', ['-t', file]), /No errors detected/);
    const dir = tempDir('unzip');
    run('unzip', ['-q', file, '-d', dir], { env: { ...process.env, LC_ALL: 'en_US.UTF-8' } });
    assert.deepEqual(snapshot(dir), expected());
  });
  test('ditto, which is what Archive Utility uses, opens ours', { skip: !has('ditto') }, async () => {
    const dir = tempDir('ditto');
    run('ditto', ['-x', '-k', await ours(), dir]);
    assert.deepEqual(snapshot(dir), expected());
  });
  test('bsdtar opens ours', { skip: !has('bsdtar') }, async () => {
    const dir = tempDir('bsdtar');
    run('bsdtar', ['-xf', await ours(), '-C', dir], { env: { ...process.env, LC_ALL: 'en_US.UTF-8' } });
    assert.deepEqual(snapshot(dir), expected());
  });

  async function readBack(file) {
    const dir = tempDir('read');
    write(dir, Object.fromEntries(Object.entries(await unzip(fs.readFileSync(file))).filter(([name]) => !/__MACOSX|\/$/.test(name))));
    return snapshot(dir);
  }
  const source = () => { const dir = tempDir('source'); write(dir, files); return dir; };
  test('we open what zip makes, from files and from a pipe', { skip: !has('zip') }, async () => {
    const dir = source();
    run('zip', ['-q', '-r', 'a.zip', 'My Vault'], { cwd: dir });
    assert.deepEqual(await readBack(path.join(dir, 'a.zip')), expected());
    fs.writeFileSync(path.join(dir, 'b.zip'), run('/bin/sh', ['-c', 'zip -q -r - "My Vault" | cat'], { cwd: dir, encoding: 'buffer' }));
    assert.deepEqual(await readBack(path.join(dir, 'b.zip')), expected());
  });
  test('we open what Finder makes', { skip: !has('ditto') }, async () => {
    const dir = source();
    run('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', path.join(dir, 'My Vault'), path.join(dir, 'a.zip')]);
    assert.deepEqual(await readBack(path.join(dir, 'a.zip')), expected());
  });
  test('we open what bsdtar makes', { skip: !has('bsdtar') }, async () => {
    const dir = source();
    run('bsdtar', ['-a', '-cf', 'a.zip', 'My Vault'], { cwd: dir, env: { ...process.env, LC_ALL: 'en_US.UTF-8' } });
    assert.deepEqual(await readBack(path.join(dir, 'a.zip')), expected());
  });
  test('a symbolic link in a zip is left out', { skip: !has('zip') }, async () => {
    const dir = source();
    fs.symlinkSync('/etc/passwd', path.join(dir, 'My Vault', 'link.md'));
    run('zip', ['-q', '-r', '-y', 'a.zip', 'My Vault'], { cwd: dir });
    const { entries, skipped } = await zip.openZip(zip.bufferSource(fs.readFileSync(path.join(dir, 'a.zip'))));
    assert.deepEqual(skipped, [{ name: 'My Vault/link.md', reason: 'link' }]);
    assert.ok(!entries.some((e) => e.name.endsWith('link.md')));
  });
});

// ---------------------------------------------------------------------------
describe('zip: hostile and damaged archives', () => {
  test('no name can lead out of the folder', async () => {
    for (const name of ['../evil.md', 'a/../../evil.md', '/etc/evil', '\\evil', '..\\evil.md', 'a\\..\\..\\evil', 'C:\\evil.md', 'c:/evil.md', 'a\0.md', '//server/share', 'a/..', `${'d/'.repeat(70)}x.md`]) {
      await refuses(openRaw([{ name: 'ok.md', data: 'x' }, { name, data: 'x' }]), 'UNSAFE_PATH', /Nothing was read/);
    }
  });
  test('names that only look odd are fine', async () => {
    const names = ['I:O streams.md', 'a..b.md', '...md', './dot.md', 'a//b.md', 'back\\slash.md', '-rf.md'];
    const { entries } = await openRaw(names.map((name) => ({ name, data: 'x' })));
    assert.deepEqual(entries.map((e) => e.name), ['I:O streams.md', 'a..b.md', '...md', 'dot.md', 'a/b.md', 'back/slash.md', '-rf.md']);
  });
  test('old code pages: Western, Korean, and the Unicode field', async () => {
    const { entries } = await openRaw([
      { name: Buffer.from([0x63, 0x61, 0x66, 0x82, 0x2e, 0x6d, 0x64]), data: '' },
      { name: Buffer.from([0xb3, 0xbb, 0x20, 0xb3, 0xeb, 0xc6, 0xae, 0x2e, 0x6d, 0x64]), data: '' },
      { name: Buffer.from('한글.md'), data: '' }, // UTF-8 that does not say so, as Finder writes it
      (() => {
        const name = Buffer.from('?.md');
        const real = Buffer.from('é.md');
        const extra = Buffer.alloc(9 + real.length);
        extra.writeUInt16LE(0x7075, 0); extra.writeUInt16LE(5 + real.length, 2); extra[4] = 1; extra.writeUInt32LE(zip.crc32(name), 5); real.copy(extra, 9);
        return { name, data: '', extra };
      })(),
    ]);
    assert.deepEqual(entries.map((e) => e.name), ['café.md', '내 노트.md', '한글.md', 'é.md']);
  });
  test('passwords, zip64, split archives and other compression are explained', async () => {
    await refuses(openRaw([{ name: 'a', data: 'x', flags: 1 }]), 'ENCRYPTED', /password/);
    await refuses(openRaw([{ name: 'a', data: 'x', method: 99 }]), 'ENCRYPTED', /password/);
    await refuses(openRaw([{ name: 'a', data: 'x', size: 0xffffffff }]), 'ZIP64', /zip64/);
    await refuses(openRaw([{ name: 'a', data: 'x' }], { end: { count: 0xffff, total: 0xffff } }), 'ZIP64', /zip64/);
    await refuses(openRaw([{ name: 'a', data: 'x' }], { end: { disk: 1 } }), 'MULTI_DISK', /split/);
    await refuses(openRaw([{ name: 'a', data: 'x', method: 12 }]), 'UNSUPPORTED', /BZIP2/);
    await refuses(zip.openZip(zip.bufferSource(Buffer.from('not a zip at all, just some text'))), 'NOT_ZIP');
    await refuses(zip.openZip(zip.bufferSource(Buffer.alloc(0))), 'NOT_ZIP');
  });
  test('links and devices are left out, whatever system the zip claims to be from', async () => {
    const { entries, skipped } = await openRaw([
      { name: 'a.md', data: '/etc/passwd', attributes: SYMLINK }, { name: 'b.md', data: '/etc/passwd', attributes: SYMLINK, madeBy: 20 },
      { name: 'pipe', attributes: 0o010644 * 0x10000 }, { name: 'c.md', data: 'x' },
    ]);
    assert.deepEqual(entries.map((e) => e.name), ['c.md']);
    assert.deepEqual(skipped.map((s) => s.name), ['a.md', 'b.md', 'pipe']);
  });
  test('the number of files, the size of one, and the size of all are capped', async () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ name: `${i}.md`, data: 'x'.repeat(100) }));
    await refuses(openRaw(many, {}, { maxEntries: 11 }), 'TOO_MANY');
    await refuses(openRaw(many, {}, { maxEntrySize: 99 }), 'TOO_LARGE');
    await refuses(openRaw(many, {}, { maxTotalSize: 1199 }), 'TOO_LARGE');
    assert.equal((await openRaw(many, {}, { maxEntries: 12, maxEntrySize: 100, maxTotalSize: 1200 })).entries.length, 12);
  });
  test('a file that unpacks to more than it said is cut off there', async () => {
    const bomb = Buffer.alloc(200 * 1024 * 1024);
    const { entries, stream } = await openRaw([{ name: 'bomb.md', method: 8, data: '', body: zlib.deflateRawSync(bomb), size: 1000 }]);
    let seen = 0;
    await refuses((async () => { for await (const chunk of stream(entries[0])) seen += chunk.length; })(), 'BAD_SIZE');
    assert.ok(seen <= 1000, `${seen} bytes came out`);
  });
  test('files that share their packed bytes are refused', async () => {
    const body = zlib.deflateRawSync(Buffer.alloc(1e6));
    const one = { method: 8, data: Buffer.alloc(1e6), body };
    await refuses(openRaw([{ ...one, name: '0' }, ...Array.from({ length: 50 }, (_, i) => ({ ...one, name: `${i + 1}`, offset: 0, shared: true }))]), 'DAMAGED');
  });
  test('a wrong checksum or size is noticed', async () => {
    for (const [lie, code] of [[{ crc: 1 }, 'BAD_CRC'], [{ size: 4 }, 'BAD_SIZE'], [{ size: 6 }, 'BAD_SIZE']]) {
      const { entries, read } = await openRaw([{ name: 'a.md', data: 'hello', method: 8, ...lie }]);
      await refuses(read(entries[0]), code);
    }
    const { entries, read } = await openRaw([{ name: 'a.md', data: 'hello', method: 8, body: Buffer.from('garbage, not deflate') }]);
    await refuses(read(entries[0]), 'CORRUPT');
  });
  test('bytes before the zip, after it, and a comment that looks like its end', async () => {
    const lead = Buffer.from('#!/bin/sh\nexit\n');
    const names = async (buffer) => Object.keys(await unzip(buffer));
    assert.deepEqual(await names(rawZip([{ name: 'a.md', data: 'x' }], { before: lead })), ['a.md']);
    assert.deepEqual(await names(Buffer.concat([rawZip([{ name: 'a.md', data: 'x' }]), Buffer.from('trailing')])), ['a.md']);
    assert.deepEqual(await names(rawZip([{ name: 'a.md', data: 'x' }], { comment: 'PK\x05\x06 a comment' })), ['a.md']);
    assert.deepEqual(await names(rawZip([{ name: 'a.md', method: 8, data: '', body: Buffer.alloc(0) }])), ['a.md'], 'an empty file called deflated');
  });
  test('cut short anywhere, or with any byte changed, it is refused or read right, and never hangs', async () => {
    const good = await zipOf({ 'a.md': 'hello hello hello hello', 'b/c.md': 'x', 'pic.png': noise(64), 'd/': null });
    const attempt = async (buffer, what) => {
      try { await unzip(buffer); return true; } catch (err) {
        assert.ok(err instanceof zip.ZipError, `${what}: ${err.stack}`);
        return false;
      }
    };
    for (let cut = 0; cut < good.length; cut++) assert.equal(await attempt(good.subarray(0, cut), `cut at ${cut}`), false, `cut at ${cut}`);
    for (let at = 0; at < good.length; at++) {
      for (const bit of [0x01, 0x80, 0xff]) {
        const bad = Buffer.from(good);
        bad[at] ^= bit;
        await attempt(bad, `byte ${at} ^ ${bit}`);
      }
    }
  });
});

// ---------------------------------------------------------------------------
describe('references in a page', () => {
  const found = (text, options) => refs.findRefs(text, options).map((r) => `${r.kind} ${r.target}`);

  test('every form the app and Obsidian write', () => {
    assert.deepEqual(found('![[assets/x.html]] ![[pic.png|300]] [[DSA/Heap|the heap]]'), ['embed assets/x.html', 'embed pic.png', 'link DSA/Heap']);
    assert.deepEqual(found('![a](assets/my%20pic%20%281%29.png "title") [b](<a b.pdf>) [c](x(1).pdf) [d](a.md#part)'), ['url assets/my pic (1).png', 'url a b.pdf', 'url x(1).pdf', 'url a.md']);
    assert.deepEqual(found('[![small](small.png)](big.png)'), ['url small.png', 'url big.png']);
    assert.deepEqual(found('<img src="assets/a&amp;b.png"> <video src=\'v.mp4\'></video>'), ['url assets/a&b.png', 'url v.mp4']);
    assert.deepEqual(found('[ref]: <my pic.png> "t"\n[^1]: pic.png is a note'), ['url my pic.png']);
    assert.deepEqual(found('| [[A\\|text]] | [[B]] |').length, 2);
    assert.equal(refs.findRefs('| [[A\\|text]] |')[0].target, 'A');
  });
  test('addresses elsewhere are not references', () => {
    assert.deepEqual(found('[a](https://x.y/z.png) [b](/abs.png) [c](#part) [d](mailto:a@b) ![](data:image/png;base64,AA)'), []);
    assert.deepEqual(found('[a](/files/assets/x.png)'), ['url assets/x.png'], 'except where the app serves the vault');
  });
  test('code is left alone, unless it is asked for', () => {
    const text = '```js\n![[in.png]]\n```\r\n`[[A]]` and ``a ` [[B]]`` then [[C]]\n~~~\n[[D]]\n<!-- box id=a -->\n[[E]]';
    assert.deepEqual(found(text), ['link C', 'link E']);
    assert.deepEqual(found(text, { code: true }).length, 6);
    assert.deepEqual(found('` [[A]] `` [[B]] `` [[C]] ``` [[D]]'), ['link A', 'link C', 'link D'], 'backticks that nothing closes are only backticks');
  });
  test('a path is worked out, and cannot step outside', () => {
    assert.equal(refs.resolvePath('../img/./a.png', ['DSA', 'Trees']), 'DSA/img/a.png');
    assert.equal(refs.resolvePath('../../a.png', ['DSA']), null);
  });
  test('no text can make the search slow', () => {
    const before = Date.now();
    for (const bit of ['](a', '](a "', '](<a', '[[a', '`` `', 'src="', '](a(', '(', '\\', '](a](', '> |', '<!-- box -->', '```\n']) {
      const text = bit.repeat(Math.ceil(5e5 / bit.length));
      refs.findRefs(text);
      refs.findLoaded(text);
    }
    assert.ok(Date.now() - before < 15000, `${Date.now() - before} ms`);
  });
  test('nor make it take all the memory', () => {
    // A zip of 50 kB can hold a page like these.
    assert.deepEqual(found(`${'` '.repeat(18e6)}`), []);
    assert.deepEqual(found(`[[${'a/'.repeat(1e6)}]] ![](${'a/'.repeat(1e6)}) <img src="${'a/'.repeat(1e6)}">[[A]]`), ['link A'], 'no path is that long');
  });
  test('what an HTML file loads', () => {
    const names = refs.findLoaded('<script src="lib.js"></script><img src=pic.png><style>a{background:url(bg.png)}</style><script>fetch(\'data.json?x\'); import("./m.mjs"); const s = "it is";</script><a href="https://x.y/z.js">');
    for (const name of ['lib.js', 'pic.png', 'bg.png', 'data.json', './m.mjs']) assert.ok(names.has(name), name);
    assert.ok(!names.has('https://x.y/z.js'));
  });
  test('text saved in older encodings', () => {
    assert.equal(toUtf8(Buffer.from('\ufeff한글', 'utf16le')).toString(), '한글');
    assert.equal(toUtf8(Buffer.from('\ufeff한글', 'utf16le').swap16()).toString(), '한글');
    assert.equal(toUtf8(Buffer.from('\ufeffabc')).toString(), 'abc');
    assert.equal(toUtf8(Buffer.from([0xb3, 0xbb, 0x20, 0xb3, 0xeb, 0xc6, 0xae])).toString(), '내 노트');
    assert.equal(toUtf8(Buffer.from([0x93, 0x63, 0x61, 0x66, 0xe9, 0x94])).toString(), '“café”');
    // One broken character does not make a UTF-8 file something else.
    const broken = Buffer.concat([Buffer.from('한글 노트 '), Buffer.from([0xed, 0x95]), Buffer.from(' café')]);
    assert.equal(toUtf8(broken), broken);
  });
  test('two orders are woven together', () => {
    assert.deepEqual(weave(['A', 'B', 'C'], ['x', 'A', 'y', 'C', 'z']), ['x', 'A', 'y', 'B', 'C', 'z']);
    assert.deepEqual(weave(['A', 'B'], ['x', 'y']), ['A', 'B', 'x', 'y']);
    assert.deepEqual(weave([], ['x', 'y']), ['x', 'y']);
    assert.deepEqual(weave(['A', 'B', 'C'], ['x', 'B']), ['A', 'x', 'B', 'C']);
    assert.equal(parseOrder(Buffer.from('{"version":2}')), null);
    assert.equal(parseOrder(Buffer.from('{bad')), null);
    assert.deepEqual([...parseOrder(Buffer.from('["A",1,"A"]')).lists], [['', ['A']]]);
  });
});

// ---------------------------------------------------------------------------
describe('export', () => {
  let s;
  const files = {
    'Welcome.md': '<!-- box id=a x=1 y=2 w=3 -->\nhi\n\n<!-- box id=b x=1 y=2 w=3 h=9 type=html -->\n![[assets/demo.html]]\n',
    'DSA/Heap.md': 'A ![pic](assets/my%20pic%20%281%29.png) B [pdf](assets/%ED%95%9C%EA%B8%80.pdf) C ![[plain.png]] D <img src="assets/tag.png"> E ![](DSA/beside.png) F [[Welcome]]',
    'DSA/Trees/Deep.md': 'code: `assets/in-code.png` and `![](assets/in-code.png)`',
    'DSA/beside.png': 'beside', 'Empty folder/': '', 'Other/Page.md': 'nothing used here',
    'assets/demo.html': '<script src="lib/app.js"></script><img src="shot 1.png">', 'assets/lib/app.js': 'fetch("data.json")', 'assets/lib/data.json': '{}',
    'assets/shot 1.png': 'shot', 'assets/my pic (1).png': 'one', 'assets/한글.pdf': 'pdf', 'assets/plain.png': 'plain', 'assets/tag.png': 'tag',
    'assets/in-code.png': 'code', 'assets/unused.png': 'unused', 'assets/big.bin': noise(5 * 1024 * 1024),
    // None of these may ever leave.
    '.trash/Old.md': SECRET, '.canvas-notes/session-secret': SECRET, '.canvas-notes/settings.json': JSON.stringify({ theme: 'dark', note: SECRET }),
    '.canvas-notes/server.json': JSON.stringify({ note: SECRET }), '.hidden.md': SECRET, 'DSA/.hidden/x.md': SECRET, 'assets/.env': SECRET, '.obsidian/app.json': SECRET,
    'Asks.md': [
      '![](.canvas-notes/server.json)', '![[.canvas-notes/session-secret]]', '![](assets/../.canvas-notes/server.json)', '![](%2Ecanvas-notes/server.json)',
      '![](.trash/Old.md)', '![](assets/.env)', '![](../outside.txt)', '![](../../outside.txt)', '![](/etc/passwd)', '![](assets/link.txt)', '![](assets/linked/outside.txt)',
      '![](.hidden.md)', '<img src="/files/.canvas-notes/server.json">', '![[../outside.txt]]', '![](assets\\..\\.canvas-notes\\server.json)', '![](assets/asks.html)',
    ].join('\n'),
    'assets/asks.html': '<img src="../.canvas-notes/server.json"><img src=".env"><img src="../../outside.txt"><img src="link.txt">',
    '.canvas-notes/order.json': JSON.stringify({ version: 2, order: { '': ['Welcome', 'DSA/', 'Asks'], DSA: ['Trees/', 'Heap'], 'DSA/Trees': ['Deep'], Other: ['Page'] } }, null, 2),
  };
  before(async () => {
    s = await start({
      files,
      prepare: (vault, home) => {
        fs.writeFileSync(path.join(home, 'outside.txt'), SECRET);
        fs.symlinkSync(path.join(home, 'outside.txt'), path.join(vault, 'assets', 'link.txt'));
        fs.symlinkSync(home, path.join(vault, 'assets', 'linked'));
        fs.symlinkSync(home, path.join(vault, 'Linked folder'));
      },
    });
  });
  after(() => s.stop());

  test('the whole vault: every page, folder and file, and the order', async () => {
    const got = await unzip(await s.export());
    const expected = Object.keys(files).filter((name) => !/(^|\/)\./.test(name) || name === '.canvas-notes/order.json');
    const folders = ['DSA/', 'DSA/Trees/', 'Empty folder/', 'Other/', 'assets/', 'assets/lib/'];
    assert.deepEqual(Object.keys(got).sort(), [...new Set([...expected, ...folders])].sort());
    for (const name of expected) if (got[name]) assert.ok(got[name].equals(Buffer.from(files[name])), name);
  });

  test('a page: its text and the files it uses, with what its HTML files load', async () => {
    assert.deepEqual(Object.keys(await unzip(await s.export('?page=Welcome'))).sort(), ['Welcome.md', 'assets/demo.html', 'assets/lib/app.js', 'assets/lib/data.json', 'assets/shot 1.png']);
    const heap = await unzip(await s.export('?page=DSA%2FHeap'));
    assert.deepEqual(Object.keys(heap).sort(), ['DSA/beside.png', 'Heap.md', 'assets/my pic (1).png', 'assets/plain.png', 'assets/tag.png', 'assets/한글.pdf']);
    assert.equal(heap['Heap.md'].toString(), files['DSA/Heap.md']);
  });

  test('a page as .md is the file itself', async () => {
    const res = await s.fetch('/api/export?page=DSA%2FHeap&format=md');
    assert.equal(res.headers.get('content-type'), 'text/markdown; charset=utf-8');
    assert.match(res.headers.get('content-disposition'), /^attachment; filename="Heap\.md"/);
    assert.equal(await res.text(), files['DSA/Heap.md']);
  });

  test('a folder: everything in it, the files its pages use, and its part of the order', async () => {
    const got = await unzip(await s.export('?folder=DSA'));
    assert.deepEqual(Object.keys(got).sort(), ['.canvas-notes/order.json', 'DSA/', 'DSA/Heap.md', 'DSA/Trees/', 'DSA/Trees/Deep.md', 'DSA/beside.png',
      'assets/in-code.png', 'assets/my pic (1).png', 'assets/plain.png', 'assets/tag.png', 'assets/한글.pdf']);
    assert.deepEqual(JSON.parse(got['.canvas-notes/order.json']), { version: 2, from: 'DSA', order: { '': ['DSA/'], DSA: ['Trees/', 'Heap'], 'DSA/Trees': ['Deep'] } });
    const inner = await unzip(await s.export('?folder=DSA/Trees'));
    assert.deepEqual(Object.keys(inner).sort(), ['.canvas-notes/order.json', 'Trees/', 'Trees/Deep.md', 'assets/in-code.png']);
  });

  test('nothing secret is in any export, not even when a page asks for it', async () => {
    const all = ['', '?page=Asks', '?page=Welcome', '?folder=DSA', '?folder=Other', '?folder='];
    for (const query of all) {
      for (const [name, data] of Object.entries(await unzip(await s.export(query)))) {
        assert.ok(!data || !data.includes(SECRET), `${name} in ${query || 'the whole vault'}`);
        assert.ok(name === '.canvas-notes/order.json' || !name.split('/').some((part) => part.startsWith('.')), name);
        assert.ok(!/link/i.test(name), `${name} is a link`);
      }
    }
    assert.deepEqual(Object.keys(await unzip(await s.export('?page=Asks'))), ['Asks.md', 'assets/asks.html']);
  });

  test('the download is named after what is in it, in any language', async () => {
    await s.json('POST', '/api/page', { name: '이진 탐색 (100%)', content: 'x' });
    const res = await s.fetch(`/api/export?page=${encodeURIComponent('이진 탐색 (100%)')}`);
    assert.equal(res.headers.get('content-type'), 'application/zip');
    const disposition = res.headers.get('content-disposition');
    assert.match(disposition, /^attachment; filename="[\x20-\x7e]+\.zip"; filename\*=UTF-8''/);
    assert.equal(decodeURIComponent(disposition.split("UTF-8''")[1]), '이진 탐색 (100%).zip');
    await res.arrayBuffer();
    assert.match((await s.fetch('/api/export')).headers.get('content-disposition'), /vault \d{4}-\d\d-\d\d\.zip/);
  });

  test('what is not there, or makes no sense, is refused', async () => {
    const status = async (query) => (await s.fetch(`/api/export${query}`)).status;
    for (const query of ['?page=Nope', '?folder=Nope', '?folder=assets', '?page=.hidden', '?page=../outside', '?folder=.trash', '?page=assets/demo.html', '?folder=Linked%20folder']) assert.equal(await status(query), 404, query);
    for (const query of ['?page=', '?page=Welcome&folder=DSA', '?page=Welcome&format=pdf', '?format=md', '?folder=DSA&format=md']) assert.equal(await status(query), 400, query);
  });

  test('only the app itself can start an export or an import', async () => {
    const get = async (headers, url = '/api/export?page=Welcome') => { const res = await s.fetch(url, { headers }); await res.arrayBuffer(); return res.status; };
    // What Chrome sends for <a download>, a plain link and a fetch in the app.
    assert.equal(await get({ 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'empty' }), 200);
    assert.equal(await get({ 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' }), 200);
    assert.equal(await get({ 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' }), 200);
    // Another site, another port of this computer, and a sandboxed embed.
    assert.equal(await get({ 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' }), 403);
    assert.equal(await get({ 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'empty' }), 403);
    assert.equal(await get({ 'Sec-Fetch-Site': 'cross-site', Origin: 'null' }), 403);
    const post = async (headers) => (await s.fetch('/api/import?name=Evil.md', { method: 'POST', headers, body: 'x' })).status;
    assert.equal(await post({}), 403);
    assert.equal(await post({ Origin: 'https://evil.example' }), 403);
    assert.equal(await post({ Origin: 'null' }), 403);
    assert.equal(await post({ Origin: s.base, 'Sec-Fetch-Site': 'cross-site' }), 403);
    assert.equal(s.has('Evil.md'), false);
  });

  test('what cannot be read is named before the download begins, and is no bother to the rest', { skip: !process.getuid?.() }, () => withServer({
    'A.md': '![](assets/pic.png)', 'B.md': 'b', 'DSA/C.md': 'c', 'DSA/D.md': 'd', 'assets/pic.png': 'x',
  }, async (other) => {
    const refusesFor = async (locked, queries) => {
      const file = path.join(other.vault, locked);
      fs.chmodSync(file, 0);
      try {
        for (const query of queries) {
          const res = await other.fetch(`/api/export${query}`);
          assert.equal(res.status, 500, query);
          assert.ok((await res.json()).error.startsWith(`“${locked}” cannot be read`), query);
        }
        assert.deepEqual(Object.keys(await unzip(await other.export('?page=B'))), ['B.md']);
      } finally { fs.chmodSync(file, 0o755); }
    };
    await refusesFor('assets/pic.png', ['', '?page=A']);
    await refusesFor('DSA', ['', '?folder=DSA']);
    await refusesFor('DSA/C.md', ['', '?folder=DSA']);
    await refusesFor('A.md', ['', '?page=A']);
  }));

  test('a download that is stopped half way ends there, and lets go of the file', () => withServer({ 'A.md': 'a', 'assets/big.bin': noise(12 * 1024 * 1024) }, async (other) => {
    for (let i = 0; i < 5; i++) {
      await new Promise((resolve, reject) => {
        http.get(`${other.base}/api/export`, (res) => {
          let got = 0;
          res.on('data', (chunk) => { got += chunk.length; if (got > 1e6) { res.destroy(); resolve(); } });
          res.on('error', () => {});
        }).on('error', reject);
      });
    }
    const count = (words) => other.output().split(words).length - 1;
    for (const end = Date.now() + 5000; count('let go') < 5 && Date.now() < end;) await sleep(20);
    assert.deepEqual([count('took up'), count('let go')], [5, 5]);
    assert.ok(!/Export failed|Error/.test(other.output()), other.output());
    assert.equal((await unzip(await other.export()))['assets/big.bin'].length, 12 * 1024 * 1024);
  }, inside(`
    const fs = require('node:fs');
    const { createReadStream } = fs;
    fs.createReadStream = (...args) => { console.log('took up'); return createReadStream(...args).on('close', () => console.log('let go')); };`)));
});

// ---------------------------------------------------------------------------
// Code that runs inside the server before it starts, to make things go wrong in there.
function inside(code) {
  const file = path.join(tempDir('inside'), 'inside.js');
  fs.writeFileSync(file, `const fsp = require('node:fs/promises');\n${code}`);
  return { env: { NODE_OPTIONS: `--require ${file}` } };
}
const withLimits = (limits) => inside(`
  const file = require.resolve(${JSON.stringify(path.join(__dirname, '..', 'lib', 'transfer.js'))});
  const real = require(file);
  require.cache[file].exports = (options) => real({ ...options, limits: ${JSON.stringify(limits)} });`);
const OWN = { '.canvas-notes/order.json': '{"version":2,"order":{"":[]}}' }; // marks a zip as one of the app's own
const notes = (vault) => snapshot(vault, { hidden: false });
/** The text of every page, by id. */
const texts = (s) => Object.fromEntries(Object.keys(notes(s.vault)).filter((name) => /^(?!assets\/).*\.md$/.test(name)).map((name) => [name.slice(0, -3), s.read(name)]));
/** Every [[link]] in every page opens a page, and every file a page names is there. */
async function allLinksWork(s) {
  for (const [id, text] of Object.entries(texts(s))) {
    for (const ref of refs.findRefs(text)) {
      if (ref.kind !== 'link') continue;
      assert.equal((await s.fetch(`/api/page?name=${encodeURIComponent(ref.target)}`)).status, 200, `[[${ref.target}]] in ${id}`);
    }
    for (const [file, data] of Object.entries(await s.shown(id))) assert.equal(typeof data, 'string', `${file} in ${id}: ${data}`);
  }
}

describe('import: there and back', () => {
  const files = {
    'Welcome.md': '<!-- box id=a x=1 y=2 w=3 -->\n[[DSA/이진 탐색]] [[DSA/Trees/Heaps/Deep|deep]]\n\n<!-- box id=b x=1 y=2 w=3 h=9 type=html -->\n![[assets/데모 (1).html]]\n',
    'DSA/이진 탐색.md': '# 이진 탐색\n![pic](assets/pic%20%281%29.png) ![[pic (1).png]] [x](DSA/beside.png)', 'DSA/Trees/Heaps/Deep.md': 'deep [[Welcome]]',
    'Empty page.md': '', 'Windows.md': 'one\r\ntwo [[welcome]]\r\n', 'Old Mac.md': 'one\rtwo', 'Latin.md': Buffer.from([0x63, 0x61, 0x66, 0xe9]), 'BOM.md': '\ufeff# x', 'C#.md': 'a name from elsewhere',
    'Empty folder/Inner/': '', 'DSA/beside.png': 'beside', 'loose file.pdf': 'loose',
    'assets/데모 (1).html': '<script src="lib/app.js"></script>', 'assets/lib/app.js': 'x', 'assets/pic (1).png': noise(70000), 'assets/empty.txt': '',
    'assets/notes.md': 'a file, not a page', 'assets/big.bin': noise(5 * 1024 * 1024),
    '.canvas-notes/order.json': '{ "version": 2,   "order": { "": ["Windows", "DSA/", "Welcome"], "DSA": ["Trees/", "이진 탐색"] } }\n',
  };
  let archive;
  before(async () => {
    const s = await start({ files });
    fs.utimesSync(path.join(s.vault, 'Windows.md'), new Date(), new Date('2021-03-04T05:06:08Z'));
    archive = await s.export();
    files.dsa = await s.export('?folder=DSA');
    files.trees = await s.export('?folder=DSA/Trees');
    files.page = await s.export('?page=DSA/%EC%9D%B4%EC%A7%84%20%ED%83%90%EC%83%89');
    files.expected = notes(s.vault);
    files.list = (await s.json('GET', '/api/pages')).tree;
    await s.stop();
  });

  test('a whole export put into an empty vault gives the same files, byte for byte', async () => {
    await withServer({}, async (s) => {
      const done = await s.importZip(archive);
      assert.deepEqual(notes(s.vault), files.expected);
      assert.equal(s.read('.canvas-notes/order.json'), files['.canvas-notes/order.json']);
      const times = (tree) => tree.map(({ mtime, children, ...item }) => ({ ...item, ...(children && { children: times(children) }) }));
      assert.deepEqual(times((await s.json('GET', '/api/pages')).tree), times(files.list), 'the sidebar looks the same');
      assert.equal(fs.statSync(path.join(s.vault, 'Windows.md')).mtime.toISOString(), '2021-03-04T05:06:08.000Z');
      assert.equal(done.pages.length, 9);
      assert.deepEqual(done.pages.slice(0, 2), ['Windows', 'DSA/Trees/Heaps/Deep'], 'in the order of the sidebar');
      assert.deepEqual(done.folders, ['DSA', 'DSA/Trees', 'DSA/Trees/Heaps', 'Empty folder', 'Empty folder/Inner']);
      assert.equal(done.assets, 8);
      for (const key of ['renamed', 'skipped', 'replaced', 'unchanged', 'foldersRenamed', 'assetsRenamed', 'warnings']) assert.deepEqual(done[key], [], key);
      assert.deepEqual(s.leftovers(), []);

      // Once more: everything is there already, so nothing changes.
      for (const conflict of ['rename', 'skip', 'replace']) {
        const before = snapshot(s.vault);
        const again = await s.importZip(archive, { conflict });
        assert.deepEqual(snapshot(s.vault), before, conflict);
        assert.deepEqual([again.pages, again.folders, again.assets, again.unchanged.length, again.skipped.length], [[], [], 0, 9, 9]);
      }
    });
  });

  test('an exported folder comes back as that folder, with its order, and its links still work', async () => {
    await withServer({ 'Welcome.md': 'mine' }, async (s) => {
      const done = await s.importZip(files.dsa);
      assert.deepEqual(done.folders, ['DSA', 'DSA/Trees', 'DSA/Trees/Heaps']);
      assert.equal(s.read('DSA/이진 탐색.md'), files['DSA/이진 탐색.md']);
      assert.deepEqual(s.order().DSA, ['Trees/', '이진 탐색']);
      await allLinksWork(s);
    });
    await withServer({ 'Welcome.md': 'mine' }, async (s) => {
      // This one was inside DSA. Alone, it comes in at the top, and links to it follow.
      const done = await s.importZip(files.trees);
      assert.deepEqual([done.pages, done.folders], [['Trees/Heaps/Deep'], ['Trees', 'Trees/Heaps']]);
    });
  });

  test('links inside an exported folder follow it to a new place', async () => {
    const s = await start({ files: { 'Top/Sub/A.md': '[[Top/Sub/B]] [[Top/Sub/B|b]] [[Top/Other]] ![](Top/Sub/pic.png)', 'Top/Sub/B.md': 'b', 'Top/Sub/pic.png': 'pic', 'Top/Other.md': 'other', 'New/x.md': '' } });
    const sub = await s.export('?folder=Top/Sub');
    const done = await s.importZip(sub, { folder: 'New' });
    assert.deepEqual(done.pages, ['New/Sub/A', 'New/Sub/B']);
    assert.equal(s.read('New/Sub/A.md'), '[[New/Sub/B]] [[New/Sub/B|b]] [[Top/Other]] ![](New/Sub/pic.png)');
    await allLinksWork(s);
    await s.stop();
  });

  test('an exported page comes back with its files', async () => {
    await withServer({ 'Welcome.md': 'mine' }, async (s) => {
      const done = await s.importZip(files.page);
      assert.deepEqual([done.pages, done.assets], [['이진 탐색'], 2]);
      const shown = await s.shown('이진 탐색');
      assert.equal(shown['assets/pic (1).png'], files['assets/pic (1).png'].toString('latin1'));
      assert.ok(Object.values(shown).includes('beside'));
    });
  });
});

// ---------------------------------------------------------------------------
describe('import: names that are taken', () => {
  const mine = { 'Ideas.md': 'mine', 'Plan.md': 'my plan, see [[Ideas]]', 'assets/pic.png': 'my picture', 'assets/same.png': 'same' };
  const theirs = {
    ...OWN, 'Ideas.md': 'theirs', 'New.md': 'new',
    'Plan.md': 'see [[Ideas]], [[Ideas|these]], [[ideas]] and [[New]]; `[[Ideas]]`\n```\n[[Ideas]] ![[pic.png]]\n```\n| [[Ideas\\|cell]] |\n![[pic.png]] ![[assets/pic.png|300]] ![a](assets/pic.png "t") <img src="assets/pic.png"> ![](assets/same.png)',
    'assets/pic.png': 'their picture', 'assets/same.png': 'same',
  };

  test('rename: both stay, and the new pages point at each other and at their own pictures', () => withServer(mine, async (s) => {
    const done = await s.importZip(theirs);
    assert.deepEqual(done.pages, ['Ideas 2', 'New', 'Plan 2']);
    assert.deepEqual(done.renamed, [{ from: 'Ideas', to: 'Ideas 2', reason: 'taken' }, { from: 'Plan', to: 'Plan 2', reason: 'taken' }]);
    assert.deepEqual([done.assets, done.assetsReused, done.assetsRenamed], [1, 1, [{ from: 'assets/pic.png', to: 'assets/pic 2.png' }]]);
    assert.equal(s.read('Plan 2.md'), 'see [[Ideas 2]], [[Ideas 2|these]], [[Ideas 2]] and [[New]]; `[[Ideas]]`\n```\n[[Ideas]] ![[pic.png]]\n```\n| [[Ideas 2\\|cell]] |\n![[pic 2.png]] ![[assets/pic 2.png|300]] ![a](assets/pic%202.png "t") <img src="assets/pic%202.png"> ![](assets/same.png)');
    for (const [name, data] of Object.entries(mine)) assert.equal(s.read(name), data, name);
    assert.deepEqual(await s.shown('Plan 2'), { 'assets/pic 2.png': 'their picture', 'assets/same.png': 'same' });
    await allLinksWork(s);
    // The numbers go on from there.
    assert.deepEqual((await s.importZip({ 'Ideas.md': 'a third' })).renamed, [{ from: 'Ideas', to: 'Ideas 3', reason: 'taken' }]);
  }));

  test('skip: yours stay, only new pages come in, without the files nothing uses', () => withServer(mine, async (s) => {
    const done = await s.importZip(theirs, { conflict: 'skip' });
    assert.deepEqual([done.pages, done.skipped, done.unchanged, done.renamed, done.assets], [['New'], ['Ideas', 'Plan'], [], [], 0]);
    for (const [name, data] of Object.entries(mine)) assert.equal(s.read(name), data, name);
    assert.equal(s.has('assets/pic 2.png'), false);
  }));

  test('replace: yours go to the trash, from where they can come back', () => withServer(mine, async (s) => {
    const done = await s.importZip(theirs, { conflict: 'replace' });
    assert.deepEqual([done.pages, done.replaced, done.renamed, done.skipped], [['Ideas', 'New', 'Plan'], ['Ideas', 'Plan'], [], []]);
    assert.equal(s.read('Ideas.md'), 'theirs');
    assert.match(s.read('Plan.md'), /^see \[\[Ideas\]\], .*!\[\[pic 2\.png\]\]/s);
    assert.equal(s.read('assets/pic.png'), 'my picture', 'a file that other pages may use is not replaced');
    const { items } = await s.json('GET', '/api/trash');
    assert.deepEqual(items.map((item) => item.from).sort(), ['Ideas', 'Plan']);
    const back = await s.json('POST', '/api/trash/restore', { id: items.find((item) => item.from === 'Ideas').id });
    assert.equal(back.status, 200, back.error);
    assert.equal(s.read(`${back.name}.md`), 'mine');
    assert.equal(s.read('Ideas.md'), 'theirs');
  }));

  test('two pages of the zip that end up with one name both come in', () => withServer({ 'What.md': 'mine' }, async (s) => {
    const zipped = { 'What?.md': 'one', 'What.md': 'two', 'WHAT.md': 'three', 'b.md': '[[What?]] [[What]]' };
    const done = await s.importZip(zipped, { conflict: 'replace' });
    assert.deepEqual([done.pages.length, done.replaced], [4, ['What']]);
    const got = texts(s);
    assert.deepEqual(Object.values(got).filter((text) => !text.includes('[[')).sort(), ['one', 'three', 'two']);
    assert.equal((await s.json('GET', '/api/trash')).items.length, 1);
    await allLinksWork(s);
  }));

  test('the same file under many names, and many files of one name', () => withServer({ 'assets/image.png': 'mine', 'assets/image 2.png': 'b' }, async (s) => {
    const folders = Object.fromEntries(['a', 'b', 'c', 'a', 'mine'].map((data, i) => [`f${i}`, data]));
    const done = await s.importZip(Object.fromEntries(Object.entries(folders).flatMap(([name, data]) => [[`${name}/Page.md`, '![](image.png)'], [`${name}/image.png`, data]])));
    assert.deepEqual([done.assets, done.assetsReused], [2, 3]);
    for (const [name, data] of Object.entries(folders)) assert.deepEqual(Object.values(await s.shown(`${name}/Page`)), [data], name);
    assert.equal(Object.keys(notes(s.vault)).filter((name) => /^assets\/.+/.test(name)).length, 4);
  }));

  test('a page and a folder are never put in place of a file or a link', () => withServer({ 'Folder.md/x.md': 'in an odd folder', Clash: 'a file without an ending' }, async (s) => {
    const done = await s.importZip({ 'Folder.md': 'a page', 'Clash/In.md': 'x', 'Linked/Out.md': 'x' });
    assert.deepEqual(done.pages.sort(), ['Clash 2/In', 'Folder 2', 'Linked 2/Out']);
    assert.deepEqual(done.foldersRenamed, [{ from: 'Clash', to: 'Clash 2' }, { from: 'Linked', to: 'Linked 2' }]);
    assert.equal(s.read('Clash'), 'a file without an ending');
    assert.deepEqual(fs.readdirSync(path.join(s.home, 'elsewhere')), []);
  }, { prepare: (vault, home) => { fs.mkdirSync(path.join(home, 'elsewhere')); fs.symlinkSync(path.join(home, 'elsewhere'), path.join(vault, 'Linked')); } }));
});

// ---------------------------------------------------------------------------
describe('import: zips from elsewhere', () => {
  const vault = {
    'My Vault/.obsidian/app.json': '{}', 'My Vault/.trash/Old.md': 'old', 'My Vault/Empty/': null,
    'My Vault/Home.md': [
      '![[diagram.png]] ![[diagram.png|300]] ![[Attachments/diagram.png]] ![alt](Attachments/photo%201.jpg) ![](<Attachments/photo 1.jpg>)',
      '[[Heap]] [[Heap|the heap]] [[Heap#Build it]] [[heap#Build it|building]] [[#Here]] [[DSA/Heap]] [[DSA/Heap.md]] [[Nowhere]]',
      '[paper](Attachments/paper.pdf#page=3) [[paper.pdf]] [[paper.pdf|the paper]] ![[paper.pdf#page=3]] ![[Heap]]',
      '[text](DSA/Heap.md) [**bold**](DSA/Heap.md#top) [web](https://x.y/a.png) [mail](mailto:a@b.c) [[What is DSA?]]',
      '| [[Heap]] | [a](DSA/Heap.md) |', '`![[diagram.png]]`', '```', '![[diagram.png]]', '```',
    ].join('\n'),
    'My Vault/DSA/Heap.md': '![[diagram.png]] ![](images/tree.png) ![up](../Attachments/photo%201.jpg) ![[image.png]] [[Home]]',
    'My Vault/DSA/images/tree.png': 'tree', 'My Vault/DSA/image.png': 'image of DSA', 'My Vault/Other/image.png': 'image of Other',
    'My Vault/Other/Note.md': '![[image.png]] ![](image.png) ![[../DSA/image.png]]',
    'My Vault/What is DSA?.md': 'a question', 'My Vault/A/B/C/D/Deep.md': '[[Home]] ![](../../../../Attachments/diagram.png)', 'My Vault/A/B/C/Less.md': '[[Deep]]',
    'My Vault/Attachments/diagram.png': 'diagram', 'My Vault/Attachments/photo 1.jpg': 'photo', 'My Vault/Attachments/paper.pdf': 'paper', 'My Vault/Attachments/unused.mp3': 'song',
  };

  test('an Obsidian vault: pictures show, links lead somewhere, and code is left alone', () => withServer({}, async (s) => {
    const done = await s.importZip(vault);
    assert.deepEqual(texts(s), {
      'A/B/C - D/Deep': '[[Home]] ![](assets/diagram.png)', 'A/B/C/Less': '[[A/B/C - D/Deep|Deep]]',
      'DSA/Heap': '![[diagram.png]] ![](assets/tree.png) ![up](assets/photo%201.jpg) ![[image.png]] [[Home]]',
      Home: [
        '![[diagram.png]] ![[diagram.png|300]] ![[assets/diagram.png]] ![alt](assets/photo%201.jpg) ![](<assets/photo%201.jpg>)',
        '[[DSA/Heap|Heap]] [[DSA/Heap|the heap]] [[DSA/Heap|Heap#Build it]] [[DSA/Heap|building]] [[Home|#Here]] [[DSA/Heap]] [[DSA/Heap]] [[Nowhere]]',
        '[paper](assets/paper.pdf#page=3) [paper.pdf](assets/paper.pdf) [the paper](assets/paper.pdf) ![[paper.pdf]] [[DSA/Heap|Heap]]',
        '[[DSA/Heap|text]] [**bold**](#/page/DSA%2FHeap) [web](https://x.y/a.png) [mail](mailto:a@b.c) [[What is DSA]]',
        '| [[DSA/Heap\\|Heap]] | [[DSA/Heap\\|a]] |', '`![[diagram.png]]`', '```', '![[diagram.png]]', '```',
      ].join('\n'),
      'Other/Note': '![[image 2.png]] ![](assets/image%202.png) ![[assets/image.png]]', 'What is DSA': 'a question',
    });
    assert.deepEqual(done.folders, ['A', 'A/B', 'A/B/C', 'A/B/C - D', 'DSA', 'Empty', 'Other'], 'a folder with only pictures is not one of notes');
    assert.deepEqual(done.renamed, [{ from: 'What is DSA?', to: 'What is DSA', reason: 'not allowed' }]);
    assert.deepEqual([done.assets, done.ignored], [7, 2]);
    assert.equal(done.warnings.length, 1);
    assert.match(done.warnings[0], /3 deep/);
    assert.deepEqual(await s.shown('Other/Note'), { 'assets/image 2.png': 'image of Other', 'assets/image.png': 'image of DSA' });
    assert.deepEqual(await s.shown('DSA/Heap'), { 'assets/diagram.png': 'diagram', 'assets/tree.png': 'tree', 'assets/photo 1.jpg': 'photo', 'assets/image.png': 'image of DSA' });
    assert.ok(s.has('assets/unused.mp3'), 'files no note mentions come along too');
    assert.ok(!s.has('.obsidian') && !s.has('.trash'));
  }));

  test('the same vault in a folder of its own', () => withServer({ 'School/Notes/x.md': '' }, async (s) => {
    const done = await s.importZip(vault, { folder: 'School/Notes' });
    assert.deepEqual(done.pages.map((id) => id.split('/').length), done.pages.map(() => 3).map((n, i) => (done.pages[i].includes('/DSA/') || /\/(A|Other|A - .*)\//.test(done.pages[i]) ? 4 : n)));
    assert.ok(done.pages.every((id) => id.startsWith('School/Notes/')));
    await allLinksWork({ ...s, vault: s.vault, read: s.read }).catch((err) => assert.match(err.message, /\[\[Nowhere\]\]/));
    assert.deepEqual(await s.shown('School/Notes/Other/Note'), { 'assets/image 2.png': 'image of Other', 'assets/image.png': 'image of DSA' });
  }));

  test('zips that Finder and zip make of a folder', { skip: !has('ditto') || !has('zip') }, async () => {
    const dir = tempDir('finder');
    write(dir, { 'Course/Intro.md': '![[graph.png]] [[그래프]]', 'Course/Week 1/그래프.md': 'x', 'Course/graph.png': 'graph', 'Course/.DS_Store': 'x' });
    run('xattr', ['-w', 'com.example.note', 'makes Finder add a ._ file', path.join(dir, 'Course/Intro.md')]);
    run('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', path.join(dir, 'Course'), path.join(dir, 'finder.zip')]);
    run('zip', ['-q', '-r', 'zip.zip', 'Course'], { cwd: dir });
    for (const name of ['finder.zip', 'zip.zip']) {
      await withServer({}, async (s) => {
        const done = await s.importZip(fs.readFileSync(path.join(dir, name)));
        assert.deepEqual(Object.keys(notes(s.vault)), ['Intro.md', 'Week 1/', 'Week 1/그래프.md', 'assets/', 'assets/graph.png'], name);
        assert.equal(s.read('Intro.md'), '![[graph.png]] [[Week 1/그래프|그래프]]');
        assert.deepEqual([done.pages, done.ignored, done.warnings], [['Intro', 'Week 1/그래프'], 0, []]);
      });
    }
  });

  test('a Canvas Notes folder zipped in Finder, hidden files and all', () => withServer({}, async (s) => {
    const done = await s.importZip({
      'Notes/.canvas-notes/order.json': '{"version":2,"order":{"":["B","A"]}}', 'Notes/.canvas-notes/server.json': '{"x":1}', 'Notes/.canvas-notes/session-secret': SECRET,
      'Notes/.canvas-notes/settings.json': '{"theme":"dark"}', 'Notes/.trash/Old.md': 'old', 'Notes/A.md': 'a', 'Notes/B.md': 'b', 'Notes/assets/.env': SECRET, 'Notes/assets/x.png': 'x',
    });
    assert.deepEqual([done.pages, done.ignored], [['B', 'A'], 5]);
    assert.deepEqual(Object.keys(snapshot(s.vault)), ['.canvas-notes/', '.canvas-notes/order.json', 'A.md', 'B.md', 'assets/', 'assets/x.png']);
  }));

  test('text in other encodings and with other line ends', () => withServer({ 'x/y.md': '' }, async (s) => {
    const done = await s.importZip({
      'UTF-16.txt': Buffer.from('\ufeff한글 [[Korean]]', 'utf16le'), 'Korean.md': Buffer.from([0xb3, 0xbb, 0x20, 0xb3, 0xeb, 0xc6, 0xae]), 'Western.markdown': Buffer.from([0x63, 0x61, 0x66, 0xe9]),
      'BOM.md': '\ufeff# title', 'sub/Lines.md': 'one\r\n[[Korean]]\r\n',
    }, { folder: 'x' });
    assert.deepEqual(texts(s), { 'x/UTF-16': '한글 [[x/Korean|Korean]]', 'x/Korean': '내 노트', 'x/Western': 'café', 'x/BOM': '# title', 'x/sub/Lines': 'one\r\n[[x/Korean|Korean]]\r\n', 'x/y': '' });
    assert.equal(done.pages.length, 5);
  }));

  test('a .txt that a note links to stays a file', () => withServer({}, async (s) => {
    const done = await s.importZip({ 'A.md': '[data](data/numbers.txt) [[log.txt]]', 'data/numbers.txt': '1 2 3', 'log.txt': 'log', 'Diary.txt': 'dear diary' });
    assert.deepEqual(done.pages, ['A', 'Diary']);
    assert.equal(s.read('A.md'), '[data](assets/numbers.txt) [log.txt](assets/log.txt)');
    assert.deepEqual(done.folders, []);
  }));

  test('names that cannot stay as they are', () => withServer({}, async (s) => {
    const long = '긴이름'.repeat(60);
    const done = await s.importZip({
      'a:b*c.md': '1', 'x/  .. spaced . .md': '2', '???.md': '3', 'Assets.md': '4', ' assets/In a folder.md': '![[pic?.png]]', ' assets/pic?.png': 'pic', [`${long}.md`]: '5', [`${long}/${long}.md`]: '6',
      'CASE.md': '7', 'case.md': '8', 'Case/x.md': '9', 'case/y.md': '10', 'cafe\u0301.md': '11', 'caf\u00e9.md': '12',
    });
    assert.equal(done.pages.length, 13);
    const ids = await s.pages();
    assert.equal(new Set(ids.map((id) => id.toLowerCase())).size, 13);
    for (const id of ['a b c', 'x/spaced', 'Untitled', 'Assets', 'assets 2/In a folder', 'café', 'café 2', 'CASE', 'case 2', 'Case/x', 'Case/y']) assert.ok(ids.includes(id), `${id} in ${ids}`);
    assert.deepEqual(Object.values(texts(s)).filter((text) => /^\d+$/.test(text)).map(Number).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    assert.deepEqual(Object.values(await s.shown('assets 2/In a folder')), ['pic']);
    for (const name of Object.keys(notes(s.vault))) assert.ok(name.split('/').every((part) => part.length <= 255), name);
    await allLinksWork(s);
  }));
});

// ---------------------------------------------------------------------------
describe('import: the order of the sidebar', () => {
  const order = (lists) => ({ '.canvas-notes/order.json': JSON.stringify({ version: 2, order: lists }) });

  test('new pages and folders go after the neighbours they had', () => withServer({ 'A.md': 'a', 'B.md': 'b', 'C.md': 'c', 'F/1.md': '1', 'F/2.md': '2', ...order({ '': ['C', 'F/', 'B', 'A'], F: ['2', '1'] }) }, async (s) => {
    await s.importZip({ 'A.md': 'a', 'B.md': 'b', 'X.md': 'x', 'New/Z.md': 'z', 'F/3.md': '3', 'F/2.md': '2', ...order({ '': ['X', 'B', 'New/', 'A', 'Gone', 'F/'], F: ['2', '3'], New: ['Z'] }) });
    assert.deepEqual(s.order()[''], ['C', 'F/', 'X', 'B', 'New/', 'A']);
    assert.deepEqual(s.order().F, ['2', '3', '1']);
  }));
  test('a list of pages from the first version works too', () => withServer({ 'A.md': 'a', '.canvas-notes/order.json': '["A"]' }, async (s) => {
    const done = await s.importZip({ 'C.md': 'c', 'B.md': 'b', 'D.md': 'd', '.canvas-notes/order.json': '["D","B"]' });
    assert.deepEqual(done.pages, ['D', 'B', 'C']);
    assert.deepEqual(await s.pages(), ['A', 'D', 'B', 'C']);
  }));
  test('a renamed page keeps its place, in a folder that was chosen', () => withServer({ 'In/A.md': 'mine', 'In/B.md': 'b' }, async (s) => {
    const done = await s.importZip({ 'A.md': 'theirs', 'Z.md': 'z', 'M.md': 'm', ...order({ '': ['Z', 'A', 'M'] }) }, { folder: 'In' });
    assert.deepEqual(done.pages, ['In/Z', 'In/A 2', 'In/M']);
    assert.deepEqual(s.order().In, ['A', 'B', 'Z', 'A 2', 'M']);
  }));
  test('a damaged order file in the zip does no harm', async () => {
    for (const bad of ['{"version":2,"ord', 'null', '[]', '{"order":5}', '{"order":{"":[1,null,{}],"__proto__":["x"],"../x":["y"]}}']) {
      await withServer({ 'A.md': 'a', ...order({ '': ['A'] }) }, async (s) => {
        const done = await s.importZip({ 'B.md': 'b', '.canvas-notes/order.json': bad });
        assert.deepEqual([done.pages, await s.pages()], [['B'], ['A', 'B']], bad);
        assert.deepEqual(s.order()[''], ['A'].concat(s.order()[''].includes('B') ? ['B'] : []), bad);
      });
    }
  });
});

// ---------------------------------------------------------------------------
describe('import: one text file', () => {
  let s;
  before(async () => { s = await start({ files: { 'Note.md': 'mine', 'DSA/Trees/x.md': '' } }); });
  after(() => s.stop());

  test('becomes a page named after it', async () => {
    for (const [name, id] of [['Hello.md', 'Hello'], ['이진 탐색.markdown', '이진 탐색'], ['READ ME.TXT', 'READ ME'], ['v1.2 notes.md', 'v1.2 notes'], ['C:\\fake\\path.md', 'path'], ['../../up.md', 'up'], ['.md', 'Untitled'], ['What? #1.txt', null]]) {
      const done = await s.import(name, `text of ${name}`);
      assert.equal(done.status, 200, done.error);
      assert.equal(done.pages.length, 1);
      if (id) assert.equal(done.pages[0], id, name);
      assert.equal(s.read(`${done.pages[0]}.md`), `text of ${name}`);
    }
  });
  test('in a folder, and with a name that is taken', async () => {
    assert.deepEqual((await s.import('Note.md', 'other', { folder: 'DSA/Trees' })).pages, ['DSA/Trees/Note']);
    assert.deepEqual((await s.import('Note.md', 'other')).renamed, [{ from: 'Note', to: 'Note 2', reason: 'taken' }]);
    assert.deepEqual((await s.import('Note.md', 'mine')).unchanged, ['Note']);
    assert.deepEqual((await s.import('note.md', 'other', { conflict: 'skip' })).skipped, ['Note']);
    assert.equal(s.read('Note.md'), 'mine');
    assert.deepEqual((await s.import('Note.md', 'newest', { conflict: 'replace' })).replaced, ['Note']);
    assert.equal(s.read('Note.md'), 'newest');
  });
  test('what is not text, not known or not there is refused', async () => {
    const before = snapshot(s.vault);
    const refused = async (status, words, ...request) => {
      const done = await s.import(...request);
      assert.equal(done.status, status, `${request[0]}: ${done.error}`);
      assert.match(done.error, words);
    };
    await refused(415, /does not hold text/, 'Photo.md', Buffer.from([0x89, 0x50, 0, 0, 1]));
    await refused(415, /can import a \.zip/, 'photo.png', 'x');
    await refused(415, /can import a \.zip/, 'no ending', 'x');
    await refused(415, /can import a \.zip/, '', 'x');
    await refused(400, /empty/, 'Empty.md', '');
    await refused(400, /empty/, 'Empty.zip', '');
    await refused(404, /folder/, 'A.md', 'x', { folder: 'Nope' });
    await refused(404, /folder/, 'A.md', 'x', { folder: '../outside' });
    await refused(404, /folder/, 'A.md', 'x', { folder: '.trash' });
    await refused(404, /folder/, 'A.md', 'x', { folder: 'assets' });
    await refused(400, /conflict/, 'A.md', 'x', { conflict: 'merge' });
    assert.deepEqual(snapshot(s.vault), before);
  });
  test('a zip is known by what is in it when its name has no ending', async () => {
    const done = await s.import('export', await zipOf({ 'Inside.md': 'x' }));
    assert.deepEqual(done.pages, ['Inside']);
  });
});

// ---------------------------------------------------------------------------
describe('import: when things go wrong', () => {
  test('a bad zip is refused whole, with the reason, and leaves no trace', () => withServer({ 'Mine.md': 'mine', ...OWN }, async (s) => {
    const before = snapshot(s.vault);
    const fine = { name: 'Fine.md', data: 'fine' };
    const damaged = await zipOf({ 'A.md': 'hello '.repeat(99), 'B.md': 'x' });
    const cases = {
      'a path that leads out': [rawZip([fine, { name: '../../evil.md', data: 'x' }]), 400, /unsafe path/],
      'an absolute path': [rawZip([fine, { name: '/tmp/evil.md', data: 'x' }]), 400, /unsafe path/],
      'a backslash path': [rawZip([fine, { name: '..\\..\\evil.md', data: 'x' }]), 400, /unsafe path/],
      'a drive letter': [rawZip([fine, { name: 'C:\\evil.md', data: 'x' }]), 400, /unsafe path/],
      'a password': [rawZip([fine, { name: 'a.md', data: 'x', flags: 1 }]), 400, /password/],
      zip64: [rawZip([fine, { name: 'a.md', data: 'x', size: 0xffffffff }]), 400, /zip64/],
      'a wrong checksum': [rawZip([fine, { name: 'a.md', data: 'x', crc: 5 }]), 400, /damaged/],
      'a file larger than it says': [rawZip([fine, { name: 'a.md', data: '', method: 8, body: zlib.deflateRawSync(Buffer.alloc(1e6)), size: 9 }]), 400, /larger than the zip says/],
      'half a zip': [damaged.subarray(0, damaged.length / 2), 400, /zip/],
      'no zip at all': [Buffer.from('just text'), 400, /zip/],
      'no notes in it': [await zipOf({ 'photo.png': 'x' }), 400, /no notes/i],
    };
    for (const [what, [body, status, words]] of Object.entries(cases)) {
      const done = await s.import('bad.zip', body);
      assert.equal(done.status, status, `${what}: ${done.error}`);
      assert.match(done.error, words, what);
      assert.deepEqual(snapshot(s.vault), before, what);
    }
    assert.deepEqual(fs.readdirSync(s.home), ['vault']);
  }));

  test('when the answer arrives, the temporary files are gone', () => withServer({ 'Mine.md': 'mine' }, async (s) => {
    const body = await zipOf({ 'A.md': 'a', 'Mine.md': 'theirs', 'p.png': 'p' });
    for (const conflict of ['rename', 'replace', 'skip']) {
      await s.importZip(body, { conflict });
      assert.deepEqual(s.leftovers(), [], conflict);
    }
    await s.import('bad.zip', body.subarray(0, 100));
    assert.deepEqual(s.leftovers(), []);
  }, inside(`
    const { rm } = fsp;
    fsp.rm = async (...args) => { await new Promise((resolve) => setTimeout(resolve, 60)); return rm(...args); };`)));

  test('names that are heaps of accents do not hold up the server', () => withServer({ 'Mine.md': 'mine' }, async (s) => {
    const before = snapshot(s.vault, { hidden: false });
    const files = Array.from({ length: 16 }, (_, i) => ({ name: `a${i}${'\u0301\u0316'.repeat(15000)}.md`, data: 'x' }));
    const from = Date.now();
    const done = await s.import('accents.zip', rawZip([{ name: 'ok.md', data: 'ok' }, ...files]));
    assert.ok(Date.now() - from < 3000, `${Date.now() - from} ms`);
    // Some disks take what is left of such a name, others (the one of a Mac) do not.
    if (done.status === 200) return;
    assert.deepEqual([done.status, done.error], [400, 'Some names in this zip cannot be used on this computer. Nothing was added.']);
    assert.deepEqual(snapshot(s.vault, { hidden: false }), before);
    assert.deepEqual(s.leftovers(), []);
  }));

  test('links in a zip are left out, and it says so', () => withServer({}, async (s) => {
    const done = await s.importZip(rawZip([{ name: 'A.md', data: 'a' }, { name: 'secrets.md', data: '/etc/passwd', attributes: SYMLINK }]));
    assert.deepEqual([done.pages, done.ignored], [['A'], 1]);
    assert.match(done.warnings[0], /link/);
  }));

  test('too many files, too much data, too large an upload', () => withServer({ 'Mine.md': 'mine' }, async (s) => {
    const before = notes(s.vault);
    const refused = async (words, ...request) => {
      const done = await s.import(...request);
      assert.equal(done.status, 413, done.error);
      assert.match(done.error, words);
      assert.deepEqual(notes(s.vault), before);
      assert.deepEqual(s.leftovers(), []);
    };
    await refused(/files/, 'a.zip', await zipOf(Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`${i}.md`, 'x']))));
    await refused(/the most one file can be/, 'a.zip', await zipOf({ 'a.md': 'x'.repeat(50001) }));
    await refused(/unpacks to more than/, 'a.zip', await zipOf({ 'a.md': 'x'.repeat(45000), 'b.md': 'x'.repeat(45000) }));
    await refused(/too large/, 'a.zip', noise(200001));
    await refused(/too large to be a page/, 'a.md', 'x'.repeat(40001));
    await refused(/more links than/, 'a.zip', await zipOf({ 'a.md': '[[b]] [[c]]', 'b.md': '[[a]] [[c]]', 'c.md': '[[a]]' }));
    // Also when the browser does not say beforehand how long it will be.
    const chunked = await new Promise((resolve, reject) => {
      const req = http.request(`${s.base}/api/import?name=a.zip`, { method: 'POST', headers: { Origin: s.base } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
      req.on('error', reject);
      for (let i = 0; i < 30; i++) req.write(noise(10000, i));
      req.end();
    });
    assert.equal(chunked, 413);
    assert.deepEqual(s.leftovers(), []);
    // A page that is too long to be one comes in as a file.
    const done = await s.importZip({ 'a.md': 'x'.repeat(40001), 'b.md': 'b' });
    assert.deepEqual([done.pages, done.assets, done.warnings.length], [['b'], 1, 1]);
  }, withLimits({ maxEntries: 20, maxEntrySize: 50000, maxTotalSize: 80000, maxUpload: 200000, maxPage: 40000, maxLinks: 4 })));

  test('an export that is too much for one zip says what to do instead', () => withServer({ 'A.md': 'x'.repeat(3000), 'B/C.md': 'x' }, async (s) => {
    const res = await s.fetch('/api/export');
    assert.equal(res.status, 413);
    assert.match((await res.json()).error, /one folder at a time/);
    assert.equal((await s.fetch('/api/export?folder=B')).status, 200);
  }, withLimits({ maxExport: 2000 })));

  const breaks = inside(`
    for (const name of ['link', 'rename']) {
      const real = fsp[name];
      fsp[name] = async (from, to) => { if (/Zz/.test(to)) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); return real(from, to); };
    }`);
  test('if it fails half way, everything is put back', () => withServer({ 'A.md': 'mine', 'Sub/B.md': 'mine', 'assets/p.png': 'mine', ...OWN }, async (s) => {
    const before = notes(s.vault);
    for (const conflict of ['rename', 'replace']) {
      const done = await s.import('a.zip', await zipOf({ ...OWN, 'A.md': 'theirs', 'New/Deep/C.md': 'c ![](assets/p.png)', 'Sub/B.md': 'theirs', 'assets/p.png': 'theirs', 'assets/sub/q.png': 'q', 'Zz.md': 'the one that fails' }), { conflict });
      assert.equal(done.status, 507, String(done.error));
      assert.match(done.error, /Nothing was added/);
      assert.deepEqual(notes(s.vault), before, conflict);
      assert.deepEqual((await s.json('GET', '/api/trash')).items, [], conflict);
      assert.deepEqual(s.leftovers(), []);
      assert.equal(s.read('.canvas-notes/order.json'), OWN['.canvas-notes/order.json']);
    }
    assert.deepEqual((await s.importZip({ 'D.md': 'd' })).pages, ['D'], 'the next one works');
  }, breaks));

  const noLinks = inside("fsp.link = async () => { throw Object.assign(new Error('not supported'), { code: 'ENOTSUP' }); };");
  test('a disk without hard links works the same', () => withServer({ 'A.md': 'mine', 'assets/p.png': 'mine' }, async (s) => {
    const files = { ...OWN, 'A.md': 'theirs ![](assets/p.png)', 'B/C.md': 'c', 'assets/p.png': 'theirs' };
    assert.deepEqual((await s.importZip(files)).pages, ['A 2', 'B/C']);
    assert.deepEqual((await s.importZip(files, { conflict: 'replace' })).replaced, ['A']);
    assert.equal((await s.json('GET', '/api/trash')).items.length, 1);
    assert.deepEqual(texts(s), { A: 'theirs ![](assets/p%202.png)', 'A 2': 'theirs ![](assets/p%202.png)', 'B/C': 'c' });
    assert.deepEqual(s.leftovers(), []);
  }, noLinks));

  test('the app’s own folders are not followed to a place outside the notes folder', async () => {
    for (const name of ['assets', '.canvas-notes']) {
      const s = await start({ files: { 'A.md': 'a ![](assets/secret.txt)' } });
      const outside = path.join(s.home, 'outside');
      write(outside, { 'secret.txt': SECRET });
      fs.rmSync(path.join(s.vault, name), { recursive: true, force: true });
      fs.symlinkSync(outside, path.join(s.vault, name));
      const done = await s.import('a.zip', await zipOf({ 'B.md': '![](p.png)', 'p.png': 'p' }));
      assert.equal(done.status, 400, name);
      assert.match(done.error, /link to a place outside/);
      assert.deepEqual([fs.readdirSync(outside), s.has('B.md')], [['secret.txt'], false]);
      for (const query of ['', '?page=A']) assert.ok(!(await s.export(query)).includes(SECRET), `${name} ${query}`);
      await s.stop();
    }
  });

  test('an upload that breaks off leaves nothing behind', () => withServer({ 'Mine.md': 'mine' }, async (s) => {
    const before = notes(s.vault);
    for (let i = 0; i < 3; i++) {
      await new Promise((resolve) => {
        const req = http.request(`${s.base}/api/import?name=a.zip`, { method: 'POST', headers: { Origin: s.base, 'Content-Length': 1e6 } });
        req.on('error', resolve);
        req.write(noise(300000), () => setTimeout(() => req.destroy(new Error('gone')), 50));
      });
    }
    for (const end = Date.now() + 5000; s.leftovers().length && Date.now() < end;) await sleep(20);
    assert.deepEqual(s.leftovers(), []);
    assert.deepEqual(notes(s.vault), before);
    assert.deepEqual((await s.importZip({ 'A.md': 'a' })).pages, ['A']);
  }));

  test('imports, saves and changes at the same moment do not get in each other’s way', () => withServer({ 'Open.md': 'v0', 'Move.md': 'm' }, async (s) => {
    const zips = await Promise.all(Array.from({ length: 6 }, (_, i) => zipOf({ ...OWN, 'Same.md': `same ${i} ![](assets/p.png)`, [`Own ${i}.md`]: `own ${i}`, 'F/In.md': `in ${i}`, 'assets/p.png': `p ${i}` })));
    const [imports] = await Promise.all([
      Promise.all(zips.map((body) => s.importZip(body))),
      (async () => { for (let i = 1; i <= 20; i++) assert.equal((await s.json('PUT', '/api/page?name=Open', { content: `v${i}` })).status, 200); })(),
      (async () => { for (let i = 0; i < 5; i++) await s.json('POST', '/api/page', { name: 'Same', content: 'made by hand' }); })(),
    ]);
    const all = texts(s);
    assert.equal(all.Open, 'v20');
    const ids = imports.flatMap((done) => done.pages);
    assert.equal(new Set(ids).size, 18, 'no two imports say they made the same page');
    for (const [i, done] of imports.entries()) {
      const same = done.pages.find((id) => id.startsWith('Same'));
      assert.match(all[same], new RegExp(`^same ${i} `));
      assert.deepEqual(Object.values(await s.shown(same)), [`p ${i}`]);
    }
    assert.deepEqual((await s.pages()).sort(), Object.keys(all).sort());
    assert.doesNotThrow(() => s.order());
    assert.deepEqual(s.leftovers(), []);
  }));

  test('a file dropped on a page at the same moment keeps its name', () => withServer({ 'A.md': 'a' }, async (s) => {
    // Between the plan and the moment the file is put in, another one takes the name.
    const done = await s.importZip({ 'B.md': '![](late.png)', 'late.png': 'mine' });
    assert.deepEqual(done.assetsRenamed, [{ from: 'assets/late.png', to: 'assets/late 2.png' }]);
    assert.equal(s.read('assets/late.png'), 'dropped');
    assert.deepEqual(await s.shown('B'), { 'assets/late 2.png': 'mine' });
  }, inside(`
    const { link } = fsp;
    fsp.link = async (from, to) => { if (/late\\.png$/.test(to)) await fsp.writeFile(to, 'dropped', { flag: 'wx' }).catch(() => {}); return link(from, to); };`)));

  test('other windows hear that pages came in', () => withServer({ 'A.md': 'a' }, async (s) => {
    let heard = '';
    const req = http.get(`${s.base}/api/events`, (res) => { res.setEncoding('utf8'); res.on('data', (text) => { heard += text; }); });
    req.on('error', () => {});
    for (const end = Date.now() + 5000; !heard && Date.now() < end;) await sleep(10);
    heard = '';
    await s.importZip({ 'B.md': 'b' });
    for (const end = Date.now() + 5000; !/event: change/.test(heard) && Date.now() < end;) await sleep(10);
    assert.match(heard, /event: change/);
    req.destroy();
  }));
});

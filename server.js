#!/usr/bin/env node
// Canvas Notes: a local notes server. No dependencies; needs Node 18 or newer.
// Notes are plain Markdown files in a folder (the "vault"), like Obsidian's.
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

if (Number(process.versions.node.split('.')[0]) < 18) {
  console.error(`Canvas Notes needs Node 18 or newer (this is ${process.versions.node}). Get it from https://nodejs.org`);
  process.exit(1);
}

// ---------- options ----------
const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const VAULT = path.resolve(
  opt('vault') || process.env.NOTES_DIR || path.join(os.homedir(), 'Documents', 'Canvas Notes'),
);
const START_PORT = Number(opt('port') || process.env.PORT || 4747);
const OPEN = args.includes('--open');
const PUBLIC = path.join(__dirname, 'public');
const META_DIR = path.join(VAULT, '.canvas-notes');
const SETTINGS_FILE = path.join(META_DIR, 'settings.json');
const ASSETS = 'assets';
const MAX_UPLOAD = 500 * 1024 * 1024;
const MAX_JSON = 50 * 1024 * 1024;

let port = START_PORT;

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.bmp': 'image/bmp', '.heic': 'image/heic', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ttf': 'font/ttf', '.pdf': 'application/pdf', '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.mov': 'video/quicktime', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4',
  '.wasm': 'application/wasm', '.csv': 'text/csv; charset=utf-8',
};

// The app shell: only its own scripts run; embedded files are framed from /embed/.
const APP_CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https: http:", "media-src 'self' data: blob: https: http:",
  "font-src 'self' data:", "connect-src 'self'", "frame-src 'self'", "object-src 'none'",
  "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join('; ');
// Files from the vault never run in the app's origin. A dropped HTML file gets an
// opaque origin: its scripts run, but it cannot read the app or call the notes API.
const EMBED_SANDBOX = 'allow-scripts allow-forms allow-modals allow-popups allow-pointer-lock allow-downloads';
const EMBED_CSP = `sandbox ${EMBED_SANDBOX}; frame-ancestors 'self'`;
const FILE_CSP = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; media-src 'self'";

// ---------- helpers ----------
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function cleanPageName(raw) {
  let name = String(raw ?? '').normalize('NFC')
    .replace(/[\\/:*?"<>|#^[\]\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  name = name.replace(/^\.+/, '').replace(/[. ]+$/, '').slice(0, 120).trim();
  if (!name) throw new HttpError(400, 'A page needs a name.');
  return name;
}

// Resolve a vault-relative path, refusing anything outside the vault or hidden.
function vaultPath(rel) {
  const parts = String(rel).split('/').filter(Boolean);
  if (!parts.length || parts.some((p) => p === '..' || p.startsWith('.') || p.includes('\\') || p.includes('\0'))) {
    throw new HttpError(404, 'Not found');
  }
  const full = path.join(VAULT, ...parts);
  if (!full.startsWith(VAULT + path.sep)) throw new HttpError(404, 'Not found');
  return full;
}

async function exists(p) {
  try { await fsp.access(p); return true; } catch { return false; }
}

// Replace a file in one step: readers see the old bytes or the new, never half of each.
// The data is flushed to disk before the swap, so a power cut cannot leave an empty file.
async function writeAtomic(file, data) {
  const dir = path.dirname(file);
  // The hidden temp name is kept short, so a long page name still fits beside its suffix.
  const tmp = path.join(dir, `.${path.basename(file).slice(0, 60)}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  try {
    const fh = await fsp.open(tmp, 'w');
    try {
      await fh.writeFile(data);
      await fh.sync();
    } finally { await fh.close(); }
    await fsp.rename(tmp, file);
  } catch (err) {
    await fsp.rm(tmp, { force: true });
    throw err;
  }
  // Make the rename itself durable where the system allows it (not on Windows).
  try {
    const dh = await fsp.open(dir, 'r');
    try { await dh.sync(); } finally { await dh.close(); }
  } catch { /* best effort */ }
}

// Pages, folders, their order, the trash and search: everything stored in the vault.
const store = require('./lib/store')({ VAULT, META_DIR, HttpError, cleanPageName, writeAtomic, onChange: announce });

// App settings live in the vault, so they survive a change of port or browser.
// Each one: its default, and the test a new value must pass.
const bool = (v) => typeof v === 'boolean';
const oneOf = (...list) => (v) => list.includes(v);
const SETTINGS = {
  theme: ['dark', oneOf('dark', 'light', 'system')],
  embedTheme: [true, bool],
  // The canvas: snap boxes to each other with guide lines; the edge of a box that has none of its own.
  snap: [true, bool],
  boxBorder: ['none', oneOf('none', 'solid', 'dashed', 'dotted')],
  // The editor: the language a new ``` block starts with, and what it does as you type.
  codeLang: ['python', (v) => typeof v === 'string' && /^[\w+#.-]{0,30}$/.test(v)],
  closeBrackets: [true, bool],
  autocomplete: [true, bool],
  lineNumbers: [true, bool],
};
async function readSettings() {
  let saved = {};
  try { saved = JSON.parse(await fsp.readFile(SETTINGS_FILE, 'utf8')) || {}; } catch { /* first run, or a damaged file */ }
  return Object.fromEntries(Object.entries(SETTINGS).map(([key, [fallback, ok]]) => [key, ok(saved[key]) ? saved[key] : fallback]));
}
async function writeSettings(patch) {
  const next = await readSettings();
  for (const [key, [, ok]] of Object.entries(SETTINGS)) {
    if (!(key in patch)) continue;
    if (!ok(patch[key])) throw new HttpError(400, `That is not a valid value for ${key}.`);
    next[key] = patch[key];
  }
  await fsp.mkdir(META_DIR, { recursive: true });
  await writeAtomic(SETTINGS_FILE, JSON.stringify(next, null, 2));
  return next;
}

// ---------- embedded HTML files ----------
// Each embedded page gets a tiny script that sends zoom gestures (pinch, Cmd+scroll,
// Cmd+plus/minus/0) to the app, which zooms the frame the way Chrome zooms a page.
// It does nothing when the file is opened in its own tab.
const EMBED_HELPER = `<script>(() => {
  if (window.parent === window) return;
  const send = (m) => { try { parent.postMessage(Object.assign({ canvasNotes: 1 }, m), '*'); } catch (e) {} };
  addEventListener('wheel', (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    send({ zoom: 'wheel', dy: e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY });
  }, { passive: false, capture: true });
  // Two fingers on a touch screen, unless the file does something with them itself. They are
  // measured on the screen: the file grows or shrinks under them meanwhile.
  let fingers = 0;
  let apart = 0;
  for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) addEventListener(type, (e) => {
    const [a, b] = e.touches;
    const now = b && !e.defaultPrevented ? Math.hypot(a.screenX - b.screenX, a.screenY - b.screenY) : 0;
    if (now && apart) send({ zoom: 'pinch', by: now / apart });
    apart = now;
    fingers = e.touches.length;
  }, { passive: true });
  // Safari would zoom the whole app with them, and has no other report of a trackpad's pinch.
  let scale = 1;
  for (const type of ['gesturestart', 'gesturechange']) addEventListener(type, (e) => {
    e.preventDefault();
    if (type === 'gesturechange' && !fingers) send({ zoom: 'pinch', by: e.scale / scale });
    scale = e.scale;
  }, { passive: false, capture: true });
  addEventListener('keydown', (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
    const act = { '=': 'in', '+': 'in', '-': 'out', '_': 'out', '0': 'reset' }[e.key];
    if (!act) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    send({ zoom: act });
  }, true);
})();</script>`;

// A page that has its own dark (or light) styles is shown in the app's theme: its
// prefers-color-scheme rules are switched on or off to match. Pages without such
// styles are left exactly as written.
const ALWAYS = '(min-width: 0px)';
const NEVER = '(max-width: 0px) and (min-width: 1px)';
const hasSchemeStyles = (html) => /prefers-color-scheme|light-dark\(|color-scheme\s*:[^;"'}>]*dark|name=["']?color-scheme["']?[^>]*dark/i.test(html);

function prepareEmbed(html, scheme) {
  let head = EMBED_HELPER;
  if ((scheme === 'dark' || scheme === 'light') && hasSchemeStyles(html)) {
    html = html.replace(/\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)/gi, (_m, want) => (want.toLowerCase() === scheme ? ALWAYS : NEVER));
    head = `<style>:root{color-scheme:${scheme} !important}</style>${head}`;
  }
  // After <head> (or <html>, or the doctype), never before the doctype: that would
  // switch the page into quirks mode.
  for (const re of [/<head\b[^>]*>/i, /<html\b[^>]*>/i, /<!doctype[^>]*>/i]) {
    const m = re.exec(html);
    if (m) return html.slice(0, m.index + m[0].length) + head + html.slice(m.index + m[0].length);
  }
  return head + html;
}

async function sendEmbed(req, res, file, scheme) {
  if (!/\.html?$/i.test(file)) return sendFile(req, res, file, { 'Content-Security-Policy': EMBED_CSP });
  let html;
  try {
    if (!(await fsp.stat(file)).isFile()) throw new Error('not a file');
    html = await fsp.readFile(file, 'utf8');
  } catch { throw new HttpError(404, 'Not found'); }
  const body = Buffer.from(prepareEmbed(html, scheme));
  res.writeHead(200, {
    'Content-Type': TYPES['.html'], 'Content-Length': body.length, 'Content-Security-Policy': EMBED_CSP,
    'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache', 'Referrer-Policy': 'no-referrer',
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

// Write a new file under the first free name ("photo.png", "photo 2.png", …), never
// over one that is there, even when two uploads of the same name arrive together.
async function writeUnique(dir, base, ext, data) {
  for (let i = 1; ; i++) {
    const name = i === 1 ? `${base}${ext}` : `${base} ${i}${ext}`;
    try {
      await fsp.writeFile(path.join(dir, name), data, { flag: 'wx' });
      return name;
    } catch (err) {
      if (err.code !== 'EEXIST' || i > 9999) throw err;
    }
  }
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new HttpError(413, 'Too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req) {
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) throw new HttpError(415, 'Expected JSON');
  let value;
  try { value = JSON.parse((await readBody(req, MAX_JSON)).toString('utf8')); } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, 'Bad JSON');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'Expected a JSON object');
  return value;
}

function send(res, status, body, headers = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  res.writeHead(status, {
    'Content-Length': buf.length, 'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-cache', 'Referrer-Policy': 'no-referrer', ...headers,
  });
  res.end(buf);
}
const sendJson = (res, status, value) =>
  send(res, status, JSON.stringify(value), { 'Content-Type': TYPES['.json'], 'Content-Security-Policy': "default-src 'none'" });

async function sendFile(req, res, file, headers) {
  let stat;
  try { stat = await fsp.stat(file); } catch { throw new HttpError(404, 'Not found'); }
  if (!stat.isFile()) throw new HttpError(404, 'Not found');
  const type = TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const base = {
    'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache',
    'Referrer-Policy': 'no-referrer', 'Accept-Ranges': 'bytes', ...headers,
  };
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (range && (range[1] || range[2]) && stat.size > 0) {
    let start = range[1] ? Number(range[1]) : Math.max(0, stat.size - Number(range[2]));
    let end = range[1] && range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
    if (start > end || start >= stat.size) {
      res.writeHead(416, { ...base, 'Content-Range': `bytes */${stat.size}` });
      return res.end();
    }
    res.writeHead(206, { ...base, 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${stat.size}` });
    if (req.method === 'HEAD') return res.end();
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...base, 'Content-Length': stat.size });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

// ---------- request guards ----------
// Who may reach the app (bind address, allowed Host names, same-origin checks, the
// optional password, /healthz) lives in lib/access.js.
const access = require('./lib/access')({
  args, env: process.env, VAULT, META_DIR, HttpError, send, sendJson, readBody, getPort: () => port,
});
const { guardHost, guardApi } = access;

// ---------- live change events ----------
const listeners = new Set();
let watchTimer = null;
// Tell every open window that something changed, once per burst of changes. The API
// calls this after its own changes, so a second device hears of them even where
// watching the folder does not work; the watcher calls it for edits made outside the app.
function announce() {
  if (watchTimer) return;
  watchTimer = setTimeout(() => {
    watchTimer = null;
    for (const res of listeners) res.write('event: change\ndata: {}\n\n');
  }, 150);
}
// Hidden entries never count: the trash, the app's own metadata, and the temp files
// that atomic writes leave for a moment.
const hiddenPath = (name) => String(name || '').split(/[\\/]/).some((p) => p.startsWith('.'));

function startWatching() {
  try {
    if (process.env.NOTES_WATCH === 'folders') throw new Error('asked to watch folder by folder');
    fs.watch(VAULT, { recursive: true }, (_event, filename) => {
      if (!hiddenPath(filename)) announce();
    }).on('error', () => {});
  } catch {
    // Older Node on Linux cannot watch a whole tree, so watch each folder instead.
    watchFolders().catch(() => { /* watching is a convenience; the app works without it */ });
  }
}

const watched = new Map();
let rewatchTimer = null;
async function watchFolders() {
  const dirs = new Set([VAULT, path.join(VAULT, ASSETS), ...(await store.folderDirs())]);
  for (const [dir, watcher] of watched) {
    if (!dirs.has(dir)) { watcher.close(); watched.delete(dir); }
  }
  for (const dir of dirs) {
    if (watched.has(dir)) continue;
    try {
      const watcher = fs.watch(dir, (_event, filename) => {
        if (hiddenPath(filename)) return;
        announce();
        // A folder may have come or gone: bring the set of watchers up to date.
        clearTimeout(rewatchTimer);
        rewatchTimer = setTimeout(() => watchFolders().catch(() => {}), 300);
      });
      watcher.on('error', () => { watcher.close(); watched.delete(dir); });
      watched.set(dir, watcher);
    } catch { /* gone again already */ }
  }
}

// ---------- API ----------
// The notes folder as shown in the sidebar, with the home directory written as "~".
function vaultLabel() {
  const home = os.homedir();
  return VAULT.startsWith(home + path.sep) ? `~${VAULT.slice(home.length)}` : VAULT;
}

async function api(req, res, url) {
  guardApi(req);
  const route = `${req.method} ${url.pathname}`;
  const q = url.searchParams;

  if (route === 'GET /api/pages') {
    return sendJson(res, 200, { vault: vaultLabel(), ...(await store.listing()) });
  }
  if (route === 'GET /api/page') return sendJson(res, 200, await store.readPage(q.get('name')));
  if (route === 'PUT /api/page') {
    const body = await readJson(req);
    if (typeof body.content !== 'string') throw new HttpError(400, 'Missing content');
    const saved = await store.savePage(q.get('name'), body.content, body.baseRev);
    // Someone else changed the page first: hand back the file as it is now.
    if (saved.conflict) return sendJson(res, 409, { error: 'This page was changed somewhere else.', ...saved });
    return sendJson(res, 200, saved);
  }
  if (route === 'POST /api/page') return sendJson(res, 201, await store.createPage(await readJson(req)));
  if (route === 'POST /api/page/rename') {
    const body = await readJson(req);
    return sendJson(res, 200, await store.renamePage(body.from, body.to));
  }
  if (route === 'POST /api/page/move') {
    const body = await readJson(req);
    return sendJson(res, 200, await store.movePage(body.name, body.folder ?? '', body.index));
  }
  if (route === 'POST /api/page/duplicate') return sendJson(res, 201, await store.duplicatePage((await readJson(req)).name));
  if (route === 'DELETE /api/page') return sendJson(res, 200, await store.deletePage(q.get('name')));
  if (route === 'PUT /api/order') {
    const body = await readJson(req);
    if (!Array.isArray(body.order)) throw new HttpError(400, 'Missing order');
    return sendJson(res, 200, { vault: vaultLabel(), ...(await store.setOrder(body.parent ?? '', body.order)) });
  }
  if (route === 'POST /api/folder') return sendJson(res, 201, await store.createFolder(await readJson(req)));
  if (route === 'POST /api/folder/rename') {
    const body = await readJson(req);
    return sendJson(res, 200, await store.renameFolder(body.from, body.to, body.index));
  }
  if (route === 'DELETE /api/folder') return sendJson(res, 200, await store.deleteFolder(q.get('name')));
  if (route === 'GET /api/trash') return sendJson(res, 200, await store.listTrash());
  if (route === 'POST /api/trash/restore') return sendJson(res, 200, await store.restore((await readJson(req)).id));
  if (route === 'DELETE /api/trash') {
    // Only a request with no id at all empties the trash; an empty id is a mistake.
    return sendJson(res, 200, q.has('id') ? await store.purge(q.get('id')) : await store.emptyTrash());
  }
  if (route === 'GET /api/search') {
    return sendJson(res, 200, await store.search(q.get('q'), q.has('limit') ? Number(q.get('limit')) : 50));
  }
  if (route === 'GET /api/settings') return sendJson(res, 200, await readSettings());
  if (route === 'PUT /api/settings') {
    const body = await readJson(req);
    if (!body || typeof body !== 'object') throw new HttpError(400, 'Expected settings');
    return sendJson(res, 200, await writeSettings(body));
  }
  if (route === 'POST /api/asset') {
    const raw = path.basename(String(q.get('name') || 'file').replace(/\\/g, '/')).normalize('NFC');
    let ext = path.extname(raw).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 12);
    let base = path.basename(raw, path.extname(raw))
      .replace(/[\\/:*?"<>|#^[\]()\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').replace(/^\.+/, '').trim().slice(0, 80);
    if (!base) base = 'file';
    const dir = path.join(VAULT, ASSETS);
    await fsp.mkdir(dir, { recursive: true });
    const file = await writeUnique(dir, base, ext, await readBody(req, MAX_UPLOAD));
    return sendJson(res, 201, { path: `${ASSETS}/${file}`, name: file });
  }
  if (route === 'GET /api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive',
      'X-Content-Type-Options': 'nosniff',
    });
    res.write('retry: 2000\n\n');
    listeners.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    req.on('close', () => { clearInterval(ping); listeners.delete(res); });
    return;
  }
  throw new HttpError(404, 'Not found');
}

async function handle(req, res) {
  guardHost(req);
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (await access.handle(req, res, url)) return; // sign-in, /healthz; may rewrite url.pathname
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); } catch { throw new HttpError(400, 'Bad path'); }

  if (pathname.startsWith('/api/')) return api(req, res, url);
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');

  if (pathname.startsWith('/embed/')) {
    return sendEmbed(req, res, vaultPath(pathname.slice(7)), url.searchParams.get('scheme'));
  }
  if (pathname.startsWith('/files/')) {
    return sendFile(req, res, vaultPath(pathname.slice(7)), { 'Content-Security-Policy': FILE_CSP });
  }
  const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
  const file = path.join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC + path.sep) || rel.split('/').some((p) => p.startsWith('.'))) throw new HttpError(404, 'Not found');
  const appHeaders = { 'Content-Security-Policy': APP_CSP, 'Cross-Origin-Opener-Policy': 'same-origin' };
  if (rel === 'index.html') {
    // Paint the chosen theme from the first frame, with no flash of the other one.
    const { theme } = await readSettings();
    const html = (await fsp.readFile(file, 'utf8')).replace('data-theme="dark"', `data-theme="${theme}"`);
    return send(res, 200, req.method === 'HEAD' ? '' : html, { 'Content-Type': TYPES['.html'], ...appHeaders });
  }
  return sendFile(req, res, file, appHeaders);
}

// ---------- first run ----------
const WELCOME = `<!-- box id=welcome1 x=72 y=64 w=520 -->
# Welcome to Canvas Notes

Click **anywhere** on the page to start a text box, like OneNote. Click a box to edit it; click away and it renders as Markdown.

- Drag the grip above a box to move it; drag its right edge to resize.
- Scroll right and down as far as you like. The page keeps growing.
- Drop **images** onto the page, or paste them into a box.
- Drop a standalone **.html** file to embed it as a live, resizable frame.

> Every page is a real \`.md\` file in your notes folder.

<!-- box id=welcome2 x=660 y=64 w=460 -->
## Markdown that renders properly

| Feature | Example |
| --- | --- |
| Math | $e^{i\\pi} + 1 = 0$ |
| Code | \`const x = 1\` |
| Links | [[Welcome]] or [a site](https://example.com) |

\`\`\`js
function greet(name) {
  return \`Hello, \${name}!\`;
}
\`\`\`

- [x] Task lists you can tick
- [ ] Without opening the editor

$$\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}$$

<!-- box id=welcome3 x=72 y=520 w=520 h=300 type=html -->
![[assets/welcome-demo.html]]
`;

async function ensureVault() {
  await fsp.mkdir(path.join(VAULT, ASSETS), { recursive: true });
  await store.sweepTemp().catch(() => { /* tidying up is optional */ });
  if ((await store.listing()).pages.length === 0) {
    const demo = path.join(VAULT, ASSETS, 'welcome-demo.html');
    if (!(await exists(demo))) await fsp.copyFile(path.join(PUBLIC, 'welcome-demo.html'), demo);
    await fsp.writeFile(path.join(VAULT, 'Welcome.md'), WELCOME, { flag: 'wx' });
  }
}

// ---------- start ----------
const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    const status = err instanceof HttpError ? err.status : 500;
    if (status === 500) console.error(err);
    if (res.headersSent) return res.destroy();
    sendJson(res, status, { error: err instanceof HttpError ? err.message : 'Something went wrong on the server.' });
  });
});

access.stopGracefully(server);

function listen() {
  server.once('error', (err) => {
    if (err.code === 'EADDRINUSE' && !access.strictPort && port < START_PORT + 20) { port += 1; listen(); return; }
    console.error(err.code === 'EADDRINUSE' ? `Port ${port} is already in use.` : err.message);
    process.exit(1);
  });
  server.listen(port, access.host, () => {
    console.log(access.banner());
    if (OPEN) {
      const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
      try { spawn(cmd, [access.url()], { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch { /* open it by hand */ }
    }
  });
}

// `--set-password` and `--clear-password` do their job and leave; otherwise serve.
if (!access.runCommand()) ensureVault().then(() => { startWatching(); listen(); }).catch((err) => {
  console.error(`Could not prepare the notes folder at ${VAULT}: ${err.message}`);
  process.exit(1);
});

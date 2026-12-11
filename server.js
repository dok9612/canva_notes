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
const ORDER_FILE = path.join(META_DIR, 'order.json');
const SETTINGS_FILE = path.join(META_DIR, 'settings.json');
const TRASH_DIR = path.join(VAULT, '.trash');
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
const pageFile = (name) => path.join(VAULT, `${cleanPageName(name)}.md`);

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

async function writeAtomic(file, data) {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  try {
    await fsp.writeFile(tmp, data);
    await fsp.rename(tmp, file);
  } catch (err) {
    await fsp.rm(tmp, { force: true });
    throw err;
  }
}

async function readOrder() {
  try {
    const v = JSON.parse(await fsp.readFile(ORDER_FILE, 'utf8'));
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch { return []; }
}
async function writeOrder(order) {
  await fsp.mkdir(META_DIR, { recursive: true });
  await writeAtomic(ORDER_FILE, JSON.stringify(order, null, 2));
}

// App settings live in the vault, so they survive a change of port or browser.
const THEMES = ['dark', 'light', 'system'];
const DEFAULT_SETTINGS = { theme: 'dark', embedTheme: true };
async function readSettings() {
  let saved = {};
  try { saved = JSON.parse(await fsp.readFile(SETTINGS_FILE, 'utf8')) || {}; } catch { /* first run */ }
  return {
    theme: THEMES.includes(saved.theme) ? saved.theme : DEFAULT_SETTINGS.theme,
    embedTheme: typeof saved.embedTheme === 'boolean' ? saved.embedTheme : DEFAULT_SETTINGS.embedTheme,
  };
}
async function writeSettings(patch) {
  const next = await readSettings();
  if ('theme' in patch) {
    if (!THEMES.includes(patch.theme)) throw new HttpError(400, 'Unknown theme');
    next.theme = patch.theme;
  }
  if ('embedTheme' in patch) {
    if (typeof patch.embedTheme !== 'boolean') throw new HttpError(400, 'embedTheme must be true or false');
    next.embedTheme = patch.embedTheme;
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

async function listPages() {
  const entries = await fsp.readdir(VAULT, { withFileTypes: true });
  const names = entries
    .filter((e) => e.isFile() && e.name.endsWith('.md') && !e.name.startsWith('.'))
    .map((e) => e.name.slice(0, -3));
  const order = await readOrder();
  const rank = new Map(order.map((n, i) => [n, i]));
  names.sort((a, b) => {
    const ra = rank.has(a) ? rank.get(a) : Infinity;
    const rb = rank.has(b) ? rank.get(b) : Infinity;
    return ra - rb || a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  });
  return names;
}

async function uniqueName(dir, base, ext) {
  let candidate = `${base}${ext}`;
  for (let i = 2; await exists(path.join(dir, candidate)); i++) candidate = `${base} ${i}${ext}`;
  return candidate;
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
  try { return JSON.parse((await readBody(req, MAX_JSON)).toString('utf8')); } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, 'Bad JSON');
  }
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
// Only this machine's browser, on this app's own pages, may use the API. This stops
// other websites (and embedded HTML files, whose origin is "null") from reading or
// changing notes, and blocks DNS-rebinding by checking the Host header.
function allowedHosts() {
  return new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
}
function guardHost(req) {
  if (!allowedHosts().has(req.headers.host)) throw new HttpError(403, 'Forbidden host');
}
function guardApi(req) {
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin') throw new HttpError(403, 'Forbidden');
  const origin = req.headers.origin;
  if (origin !== undefined && origin !== `http://${req.headers.host}`) throw new HttpError(403, 'Forbidden');
  if (req.method !== 'GET' && origin === undefined && !site) throw new HttpError(403, 'Forbidden');
}

// ---------- live change events ----------
const listeners = new Set();
let watchTimer = null;
function startWatching() {
  try {
    fs.watch(VAULT, { recursive: true }, (_event, filename) => {
      const name = String(filename || '');
      if (name.split(/[\\/]/).some((p) => p.startsWith('.'))) return;
      clearTimeout(watchTimer);
      watchTimer = setTimeout(() => {
        for (const res of listeners) res.write('event: change\ndata: {}\n\n');
      }, 150);
    }).on('error', () => {});
  } catch { /* watching is a convenience; the app works without it */ }
}

// ---------- API ----------
async function api(req, res, url) {
  guardApi(req);
  const route = `${req.method} ${url.pathname}`;
  const q = url.searchParams;

  if (route === 'GET /api/pages') {
    const home = os.homedir();
    const vault = VAULT.startsWith(home + path.sep) ? `~${VAULT.slice(home.length)}` : VAULT;
    return sendJson(res, 200, { pages: await listPages(), vault });
  }
  if (route === 'GET /api/page') {
    const name = cleanPageName(q.get('name'));
    let content;
    try { content = await fsp.readFile(pageFile(name), 'utf8'); } catch { throw new HttpError(404, 'No such page'); }
    return sendJson(res, 200, { name, content });
  }
  if (route === 'PUT /api/page') {
    const name = cleanPageName(q.get('name'));
    const body = await readJson(req);
    if (typeof body.content !== 'string') throw new HttpError(400, 'Missing content');
    if (!(await exists(pageFile(name)))) throw new HttpError(404, 'No such page');
    await writeAtomic(pageFile(name), body.content);
    return sendJson(res, 200, { ok: true });
  }
  if (route === 'POST /api/page') {
    const body = await readJson(req);
    const base = cleanPageName(body.name || 'Untitled');
    const file = await uniqueName(VAULT, base, '.md');
    const name = file.slice(0, -3);
    await fsp.writeFile(path.join(VAULT, file), typeof body.content === 'string' ? body.content : '', { flag: 'wx' });
    const order = (await listPages()).filter((n) => n !== name);
    const after = order.indexOf(body.after);
    order.splice(after >= 0 ? after + 1 : order.length, 0, name);
    await writeOrder(order);
    return sendJson(res, 201, { name });
  }
  if (route === 'POST /api/page/rename') {
    const body = await readJson(req);
    const from = cleanPageName(body.from);
    const to = cleanPageName(body.to);
    if (from === to) return sendJson(res, 200, { name: to });
    if (!(await exists(pageFile(from)))) throw new HttpError(404, 'No such page');
    // A case-only rename is the same file on macOS, so only block real clashes.
    if (from.toLowerCase() !== to.toLowerCase() && (await exists(pageFile(to)))) {
      throw new HttpError(409, `A page named “${to}” already exists.`);
    }
    const order = await listPages();
    await fsp.rename(pageFile(from), pageFile(to));
    await writeOrder(order.map((n) => (n === from ? to : n)));
    return sendJson(res, 200, { name: to });
  }
  if (route === 'DELETE /api/page') {
    const name = cleanPageName(q.get('name'));
    if (!(await exists(pageFile(name)))) throw new HttpError(404, 'No such page');
    await fsp.mkdir(TRASH_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    await fsp.rename(pageFile(name), path.join(TRASH_DIR, `${name} ${stamp}.md`));
    await writeOrder((await listPages()).filter((n) => n !== name));
    return sendJson(res, 200, { ok: true });
  }
  if (route === 'PUT /api/order') {
    const body = await readJson(req);
    if (!Array.isArray(body.order)) throw new HttpError(400, 'Missing order');
    await writeOrder(body.order.filter((x) => typeof x === 'string'));
    return sendJson(res, 200, { pages: await listPages() });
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
    const data = await readBody(req, MAX_UPLOAD);
    const file = await uniqueName(dir, base, ext);
    await fsp.writeFile(path.join(dir, file), data, { flag: 'wx' });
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
  if ((await listPages()).length === 0) {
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

function listen() {
  server.once('error', (err) => {
    if (err.code === 'EADDRINUSE' && port < START_PORT + 20) { port += 1; listen(); } else { console.error(err.message); process.exit(1); }
  });
  server.listen(port, '127.0.0.1', () => {
    const address = `http://127.0.0.1:${port}/`;
    console.log(`\n  Canvas Notes is running at ${address}`);
    console.log(`  Notes folder: ${VAULT}`);
    console.log('  Press Ctrl+C to stop.\n');
    if (OPEN) {
      const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
      try { spawn(cmd, [address], { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch { /* open it by hand */ }
    }
  });
}

ensureVault().then(() => { startWatching(); listen(); }).catch((err) => {
  console.error(`Could not prepare the notes folder at ${VAULT}: ${err.message}`);
  process.exit(1);
});

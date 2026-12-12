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
const { pipeline } = require('node:stream');
const { nfc } = require('./lib/names');

if (Number(process.versions.node.split('.')[0]) < 18) {
  console.error(`Canvas Notes needs Node 18 or newer (this is ${process.versions.node}). Get it from https://nodejs.org`);
  process.exit(1);
}

// ---------- options ----------
// "--port 4800" or "--port=4800". Whatever is wrong with them, lib/access.js says so.
const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  return args[i] === `--${name}` ? args[i + 1] : args[i]?.slice(name.length + 3);
};
if (args.includes('--help') || args.includes('-h')) {
  console.log(require('./lib/access').HELP);
  process.exit(0);
}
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
  '.wasm': 'application/wasm', '.csv': 'text/csv; charset=utf-8', '.zip': 'application/zip',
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
const FILE_CSP = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; media-src 'self'; frame-ancestors 'self'";

// ---------- helpers ----------
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// What can go wrong on a disk, in words that help the person in front of the screen.
const DISK_ERRORS = {
  ENOSPC: [507, 'The disk is full. Make some room on it and try again.'],
  EDQUOT: [507, 'The disk is full. Make some room on it and try again.'],
  EACCES: [500, 'Canvas Notes is not allowed to use that file or folder.'],
  EPERM: [500, 'Canvas Notes is not allowed to use that file or folder.'],
  EROFS: [500, 'The notes folder can only be read, not changed.'],
  ENAMETOOLONG: [400, 'That name is too long.'],
  EILSEQ: [400, 'That name cannot be used on this computer.'],
  ENOENT: [404, 'That is not there any more.'],
};

// Cut a name to so many bytes and characters, never through the middle of a character.
function clip(name, bytes, chars = Infinity) {
  let out = '';
  for (const ch of name) {
    bytes -= Buffer.byteLength(ch);
    chars -= 1;
    if (bytes < 0 || chars < 0) break;
    out += ch;
  }
  return out;
}

// No slashes, no leading dot (that would hide the page), nothing a [[link]] cannot hold.
// A long name is cut to 120 characters, and to fit the 255 bytes a file name may have on
// Linux, with room for " copy 2.md": the same notes folder may live on a Mac today and in
// a container tomorrow.
function cleanPageName(raw) {
  const name = nfc(raw ?? '')
    .replace(/[\\/:*?"<>|#^[\]\u0000-\u001f\p{Cs}]/gu, ' ').replace(/\s+/g, ' ').replace(/^[. ]+/, '');
  const cut = clip(name, 240, 120).replace(/[. ]+$/, '');
  if (!cut) throw new HttpError(400, 'A page needs a name.');
  return cut;
}

// Hidden entries never count: the trash, the app's own metadata, and the temp files
// that atomic writes leave for a moment.
const hiddenPath = (name) => String(name || '').split(/[\\/]/).some((p) => p.startsWith('.'));

// Resolve a vault-relative path, refusing anything outside the vault or hidden, also where
// a link inside the vault leads there.
async function vaultPath(rel) {
  if (hiddenPath(rel) || /[\\\0]/.test(rel)) throw new HttpError(404, 'Not found');
  const root = await fsp.realpath(VAULT);
  const full = await fsp.realpath(path.join(root, rel)).catch(() => '');
  if (!full.startsWith(root + path.sep) || hiddenPath(full.slice(root.length))) throw new HttpError(404, 'Not found');
  return full;
}

const bytesOf = (file) => { try { return fs.readFileSync(file); } catch { return null; } };
async function exists(p) {
  try { await fsp.access(p); return true; } catch { return false; }
}

// A file that takes the place of another keeps its permissions and, on a Mac, the date it
// was made: that date goes back along with the date of the last change, but never forward.
async function keepMarks(fh, was) {
  await fh.chmod(was.mode).catch(() => { /* not every disk has permissions */ });
  for (const date of [was.birthtime, new Date()]) await fh.utimes(date, date).catch(() => {});
}

// Replace a file in one step: readers see the old bytes or the new, never half of each.
// The data is flushed to disk before the swap, so a power cut cannot leave an empty file.
// `before` is what the file had when the new data was made. Another program may write to it
// until the swap, and that must not be lost: so there is a last look.
async function writeAtomic(file, data, before = bytesOf(file)) {
  const dir = path.dirname(file);
  // The hidden temp name is kept short, so a long page name still fits beside its suffix.
  const tmp = path.join(dir, `.${path.basename(file).slice(0, 60)}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  const was = await fsp.stat(file).catch(() => null);
  try {
    const fh = await fsp.open(tmp, 'w');
    try {
      if (was) await keepMarks(fh, was);
      await fh.writeFile(data);
      await fh.sync();
    } finally { await fh.close(); }
    const now = bytesOf(file);
    if (now && !before?.equals(now)) throw Object.assign(new HttpError(409, 'Another program is changing this file right now.'), { code: 'CHANGED' });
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
const store = require('./lib/store')({ VAULT, META_DIR, HttpError, cleanPageName, clip, writeAtomic, onChange: announce });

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
  await store.makeDir(META_DIR);
  await writeAtomic(SETTINGS_FILE, JSON.stringify(next, null, 2));
  return next;
}

// One change at a time, or two made together would undo each other.
let lastChange = Promise.resolve();
function changeSettings(patch) {
  const run = lastChange.then(() => writeSettings(patch));
  lastChange = run.catch(() => {});
  return run;
}

// ---------- embedded HTML files ----------
// Each embedded page gets a tiny script that sends zoom gestures (pinch, Cmd+scroll,
// Cmd+plus/minus/0) to the app, which zooms the frame the way Chrome zooms a page.
// It also says when Shift, Cmd or Ctrl goes down or up, so that a click with one of them
// reaches the box around the page and selects it.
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
  for (const type of ['keydown', 'keyup']) addEventListener(type, (e) => {
    if (/^(Shift|Meta|Control)$/.test(e.key)) send({ held: e.shiftKey || e.metaKey || e.ctrlKey });
  }, true);
})();</script>`;

// A page that has its own dark (or light) styles is shown in the app's theme: its
// prefers-color-scheme rules are switched on or off to match. Pages without such
// styles are left exactly as written.
const ALWAYS = '(min-width: 0px)';
const NEVER = '(max-width: 0px) and (min-width: 1px)';
// Each piece is read once, to its end: a file may hold thousands that never end.
const saysDark = (html, piece) => [...html.matchAll(piece)].some(([text]) => /dark/i.test(text));
const hasSchemeStyles = (html) => /prefers-color-scheme|light-dark\(/i.test(html)
  || saysDark(html, /color-scheme\s*:[^;"'}>]*/gi) || saysDark(html, /name=["']?color-scheme["']?[^>]*/gi);

function prepareEmbed(html, scheme) {
  let head = EMBED_HELPER;
  if ((scheme === 'dark' || scheme === 'light') && hasSchemeStyles(html)) {
    html = html.replace(/\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)/gi, (_m, want) => (want.toLowerCase() === scheme ? ALWAYS : NEVER));
    head = `<style>:root{color-scheme:${scheme} !important}</style>${head}`;
  }
  // After <head> (or <html>, or the doctype), never before the doctype: that would
  // switch the page into quirks mode.
  for (const tag of [/<head\b/i, /<html\b/i, /<!doctype/i]) {
    const start = html.search(tag);
    const end = start < 0 ? 0 : html.indexOf('>', start) + 1;
    if (end) return html.slice(0, end) + head + html.slice(end);
  }
  return head + html;
}

// What a box shows when its file was moved or deleted.
const GONE = `<!doctype html><html lang="en"><meta name="color-scheme" content="light dark"><title>Not there any more</title>
<p style="margin: 1em; font: 15px/1.6 system-ui, sans-serif">This file is not there any more. Was it moved or renamed?</p>`;

async function sendEmbed(req, res, rel, scheme) {
  const isHtml = (name) => /\.html?$/i.test(name);
  const file = await vaultPath(rel).catch((err) => { if (isHtml(rel)) return ''; throw err; });
  if (file && !isHtml(file)) return sendFile(req, res, file, { 'Content-Security-Policy': EMBED_CSP });
  let status = 200;
  let html;
  try {
    if (!(await fsp.stat(file)).isFile()) throw new Error('not a file');
    html = await fsp.readFile(file, 'utf8');
  } catch { [status, html] = [404, GONE]; }
  const body = Buffer.from(prepareEmbed(html, scheme));
  res.writeHead(status, {
    'Content-Type': TYPES['.html'], 'Content-Length': body.length, 'Content-Security-Policy': EMBED_CSP,
    'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache', 'Referrer-Policy': 'no-referrer',
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

// Hand a request's body to `take`, piece by piece. One that is too large, or that cannot be
// stored, is still read to its end and dropped: a browser that is busy sending does not look
// at the answer, and would only report a broken connection.
async function takeBody(req, limit, take) {
  const tooLarge = () => new HttpError(413, 'That is too large.');
  if (Number(req.headers['content-length']) > limit) throw tooLarge(); // Node itself drops the rest
  let size = 0;
  let problem = null;
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) problem ||= tooLarge();
      if (problem) continue;
      try { await take(chunk); } catch (err) { problem = err; }
    }
  } catch { throw new HttpError(400, 'The request was cut off.'); }
  if (problem) throw problem;
}

async function readBody(req, limit) {
  const chunks = [];
  await takeBody(req, limit, (chunk) => { chunks.push(chunk); });
  return Buffer.concat(chunks);
}

// Store an upload under the first free name ("photo.png", "photo 2.png", …), never over one
// that is there, even when two of the same name arrive together. It goes straight to a hidden
// temp file, so that a long video need not fit in memory and half an upload is never seen.
async function saveUpload(req, dir, base, ext) {
  const tmp = path.join(dir, `.upload.${crypto.randomBytes(4).toString('hex')}.tmp`);
  try {
    const fh = await fsp.open(tmp, 'wx');
    try {
      await takeBody(req, MAX_UPLOAD, (chunk) => fh.appendFile(chunk));
      await fh.sync();
    } finally { await fh.close(); }
    for (let i = 1; ; i++) {
      const name = i === 1 ? `${base}${ext}` : `${base} ${i}${ext}`;
      const file = path.join(dir, name);
      try { await (await fsp.open(file, 'wx')).close(); } catch (err) {
        if (err.code !== 'EEXIST' || i > 9999) throw err;
        continue; // taken
      }
      await fsp.rename(tmp, file);
      return name;
    }
  } finally { await fsp.rm(tmp, { force: true }); }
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
  send(res, status, JSON.stringify(value), { 'Content-Type': TYPES['.json'], 'Content-Security-Policy': "default-src 'none'", 'Cache-Control': 'no-store' });

async function sendFile(req, res, file, headers) {
  // A pipeline lets go of the file when the reader hangs up, and takes it calmly when the
  // file cannot be read after all.
  const sendBytes = (part) => pipeline(fs.createReadStream(file, part), res, () => {});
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
    return sendBytes({ start, end });
  }
  res.writeHead(200, { ...base, 'Content-Length': stat.size });
  if (req.method === 'HEAD') return res.end();
  sendBytes();
}

// ---------- request guards ----------
// Who may reach the app (bind address, allowed Host names, same-origin checks, the
// optional password, /healthz) lives in lib/access.js.
const access = require('./lib/access')({
  args, env: process.env, VAULT, META_DIR, HttpError, send, sendJson, readBody, getPort: () => port,
});
const { guardHost, guardApi } = access;

// Import and export (zip files of notes) live in lib/transfer.js.
const transfer = require('./lib/transfer')({ VAULT, META_DIR, HttpError, send, sendJson, cleanPageName, writeAtomic, store });

// ---------- live change events ----------
// Tell every open window that something changed, once it has been quiet for a moment. The
// API calls this after its own changes, so a second device hears of them even where watching
// the folder does not work; the watcher calls it for edits made outside the app.
const listeners = new Set();
const QUIET = 150;
const LATEST = 1000; // another program that keeps writing is reported this often
let quietTimer = null;
let changedAt = 0; // when the first change that nobody has been told of happened
function announce() {
  changedAt ||= Date.now();
  clearTimeout(quietTimer);
  quietTimer = setTimeout(async () => {
    changedAt = 0;
    // Not in the middle of a change of our own: a page that is moving can seem gone. And not
    // before a new folder is watched, or a page put in it next would go unnoticed.
    if (store.busy() || await watchFolders()) return announce();
    for (const res of listeners) res.write('event: change\ndata: {}\n\n');
  }, Math.max(0, Math.min(QUIET, changedAt + LATEST - Date.now())));
}
const heard = (_event, filename) => { if (!hiddenPath(filename)) announce(); };

const watched = new Map(); // where each folder is watched on its own: folder -> { id, watcher }
let oneByOne = false;
function startWatching() {
  // Only macOS and Windows can watch a whole tree. Node imitates it on Linux, but its older
  // versions go deaf to a file once it has been replaced, as every save does here. So watch
  // each folder there instead.
  oneByOne = !['darwin', 'win32'].includes(process.platform) || process.env.NOTES_WATCH === 'folders';
  try {
    if (!oneByOne) fs.watch(VAULT, { recursive: true }, heard).on('error', () => {});
  } catch { oneByOne = true; }
  watchFolders();
}

// Bring the watchers up to date with the folders there are. True if any of them are new.
// Watching is a convenience: where it fails, the app works without it.
async function watchFolders() {
  if (!oneByOne) return false;
  const dirs = new Map();
  for (const dir of [VAULT, path.join(VAULT, ASSETS), ...await store.folderDirs().catch(() => [])]) {
    // A folder that took the place of another needs a watcher of its own, so compare those. On
    // Linux it can have the number of the one that is gone, but not its age.
    dirs.set(dir, await fsp.stat(dir).then((s) => `${s.dev}:${s.ino}:${s.birthtimeMs}`, () => null));
  }
  for (const [dir, { id, watcher }] of watched) {
    if (dirs.get(dir) !== id) { watcher.close(); watched.delete(dir); }
  }
  let any = false;
  for (const [dir, id] of dirs) {
    if (!id || watched.has(dir)) continue;
    try {
      const watcher = fs.watch(dir, heard);
      watcher.on('error', () => watcher.close()); // and is not tried again: it would be new each time
      watched.set(dir, { id, watcher });
      any = true;
    } catch { /* gone again already */ }
  }
  return any;
}

// ---------- API ----------
// The notes folder as shown in the sidebar, with the home directory written as "~".
function vaultLabel() {
  const home = os.homedir();
  return VAULT.startsWith(home + path.sep) ? `~${VAULT.slice(home.length)}` : VAULT;
}

async function api(req, res, url) {
  guardApi(req);
  if (await transfer.handle(req, res, url)) return;
  const route = `${req.method} ${url.pathname}`;
  const q = url.searchParams;

  if (route === 'GET /api/pages') {
    return sendJson(res, 200, { vault: vaultLabel(), ...(await store.listing()) });
  }
  if (route === 'GET /api/page') return sendJson(res, 200, await store.readPage(q.get('name')));
  if (route === 'PUT /api/page') {
    const body = await readJson(req);
    if (typeof body.content !== 'string') throw new HttpError(400, 'Missing content');
    const save = () => store.savePage(q.get('name'), body.content, body.baseRev);
    // Another program wrote to it at that very moment. Once that is done, it is a conflict.
    const saved = await save().catch(async (err) => {
      if (err.code !== 'CHANGED') throw err;
      await new Promise((resolve) => { setTimeout(resolve, 50); });
      return save();
    });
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
    return sendJson(res, 200, await changeSettings(await readJson(req)));
  }
  if (route === 'POST /api/asset') {
    const raw = path.basename(String(q.get('name') || 'file').replace(/\\/g, '/')).normalize('NFC');
    const ext = path.extname(raw).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 12);
    const base = clip(path.basename(raw, path.extname(raw))
      .replace(/[\\/:*?"<>|#^[\]()\u0000-\u001f\p{Cs}]/gu, ' ').replace(/\s+/g, ' ').replace(/^[. ]+/, ''), 200, 80).trim() || 'file';
    const dir = path.join(VAULT, ASSETS);
    await store.makeDir(dir);
    const file = await saveUpload(req, dir, base, ext);
    announce();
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
    res.on('close', () => { clearInterval(ping); listeners.delete(res); });
    return;
  }
  throw new HttpError(404, 'Not found');
}

async function handle(req, res) {
  try { await answer(req, res); } catch (err) {
    if (!DISK_ERRORS[err.code]) throw err;
    const [status, message] = DISK_ERRORS[err.code];
    if (status >= 500) console.error(err.message);
    throw new HttpError(status, message);
  }
}

async function answer(req, res) {
  guardHost(req);
  let url;
  try { url = new URL(req.url, `http://${req.headers.host}`); } catch { throw new HttpError(400, 'Bad path'); }
  if (await access.handle(req, res, url)) return; // sign-in, /healthz; may rewrite url.pathname
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); } catch { throw new HttpError(400, 'Bad path'); }

  if (pathname.startsWith('/api/')) return api(req, res, url);
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');

  if (pathname.startsWith('/embed/')) {
    return sendEmbed(req, res, pathname.slice(7), url.searchParams.get('scheme'));
  }
  if (pathname.startsWith('/files/')) {
    return sendFile(req, res, await vaultPath(pathname.slice(7)), { 'Content-Security-Policy': FILE_CSP });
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

Click **anywhere** on the page and write. Click away, and your Markdown is shown finished; click a box to change it.

- Drag the grip above a box to move it; drag a side or a corner to resize it.
- Hold Shift and drag over some boxes to select them, then choose **Group these**.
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
  access.track(handle(req, res).catch((err) => {
    const status = err instanceof HttpError ? err.status : 500;
    if (status === 500) console.error(err);
    if (res.headersSent) return res.destroy();
    sendJson(res, status, { error: err instanceof HttpError ? err.message : 'Something went wrong in Canvas Notes.' });
  }));
});

access.stopGracefully(server);
// A long video over a slow connection takes a while: allow an hour, not Node's five minutes.
server.requestTimeout = 60 * 60 * 1000;
// Tailscale's proxy keeps an idle connection for 90 seconds. Closing it sooner, as Node does by
// itself, can cut off a request that is just being sent on it.
server.keepAliveTimeout = 100 * 1000;

// On the usual port, or the next free one after it.
const listen = () => server.listen(port, access.host);
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE' && !access.strictPort && port < START_PORT + 20) { port += 1; listen(); return; }
  console.error(err.code === 'EADDRINUSE' ? `Port ${port} is already in use.` : err.message);
  process.exit(1);
});
// Not given to listen() itself: each port that was tried would say so, and open a tab, of its own.
server.once('listening', () => {
  console.log(access.banner());
  if (OPEN) {
    const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
    try { spawn(cmd, [access.url()], { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch { /* open it by hand */ }
  }
});

// `--set-password` and `--clear-password` do their job and leave; otherwise serve.
if (!access.runCommand()) ensureVault().then(() => { startWatching(); listen(); }).catch((err) => {
  console.error(`Could not prepare the notes folder at ${VAULT}: ${err.message}`);
  process.exit(1);
});

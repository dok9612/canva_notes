// Who may reach Canvas Notes, and how: the address it listens on, which Host names
// it answers to, the same-origin checks, the optional password, and /healthz.
// Built as a factory so it does not depend on the rest of server.js.
'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const crypto = require('node:crypto');

const PUBLIC = path.join(__dirname, '..', 'public');
const SCRYPT = { N: 32768, r: 8, p: 1 };
const SCRYPT_MAXMEM = 256 * 1024 * 1024;
const KEY_BYTES = 64;
const MIN_PASSWORD = 8;
const MAX_PASSWORD = 1024;
const SESSION_MS = 30 * 24 * 3600 * 1000;
const EMBED_MS = 12 * 3600 * 1000;
const RECHECK_MS = 2000;
// Sign-in tries: five wrong ones lock that visitor out for a minute, then longer.
const MAX_FAILS = 5;
const FAIL_WINDOW_MS = 15 * 60 * 1000;
const FIRST_LOCK_MS = 60 * 1000;
const MAX_LOCK_MS = 15 * 60 * 1000;
const GLOBAL_FAILS = 50;
const GLOBAL_WINDOW_MS = 5 * 60 * 1000;
const MAX_CHECKS_AT_ONCE = 4;

// The sign-in page runs one script of its own and posts only to this server.
const LOGIN_CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self'", "connect-src 'self'",
  "form-action 'self'", "base-uri 'none'", "frame-ancestors 'none'",
].join('; ');
// Parts of the app shell a browser fetches without cookies (the icon, the home-screen
// manifest and its icons) and the sign-in page's own files. None of them hold notes.
const OPEN_FILES = /^\/(?:login\.css|login\.js|icon\.svg|favicon\.ico|manifest\.(?:json|webmanifest)|(?:apple-touch-)?icon[\w.-]*\.(?:png|svg|ico)|icons\/[\w.-]+\.(?:png|svg|ico|webp))$/;

const isOff = (v) => /^(0|false|off|no)$/i.test(String(v ?? '').trim());
const isOn = (v) => /^(1|true|on|yes)$/i.test(String(v ?? '').trim());
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// "Notes.Example.com:8080" or "https://notes.example.com/" -> "notes.example.com".
// A leading "*." allows every name under that one.
function cleanHostPattern(raw) {
  let h = String(raw ?? '').trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/\/.*$/, '');
  if (!h.startsWith('[')) h = h.replace(/:\d+$/, '');
  h = h.replace(/\.$/, '');
  return /^(\*\.)?[a-z0-9]([a-z0-9._-]*[a-z0-9])?$/.test(h) ? h : '';
}

// The name in a Host header, without its port. An IP address must be written the
// plain way (browsers always send it so); anything odd is refused.
function parseHost(header) {
  if (typeof header !== 'string' || !header || header.length > 255) return null;
  const h = header.toLowerCase();
  if (h.startsWith('[')) {
    const m = /^\[([0-9a-f:.]+)\](?::\d{1,5})?$/.exec(h);
    return m && net.isIPv6(m[1]) ? { name: m[1], ip: true } : null;
  }
  const m = /^([a-z0-9._-]+?)\.?(?::\d{1,5})?$/.exec(h);
  return m ? { name: m[1], ip: net.isIPv4(m[1]) } : null;
}

function readOptions(args, env) {
  const has = (name) => args.includes(`--${name}`);
  const all = (name) => {
    const out = [];
    args.forEach((a, i) => {
      if (a === `--${name}` && args[i + 1] !== undefined) out.push(args[i + 1]);
      else if (a.startsWith(`--${name}=`)) out.push(a.slice(name.length + 3));
    });
    return out;
  };
  const named = [...all('allow-host'), ...String(env.ALLOWED_HOSTS || '').split(',')].map((s) => s.trim()).filter(Boolean);
  return {
    host: all('host')[0] || env.HOST || '127.0.0.1',
    allowHosts: named.map(cleanHostPattern).filter(Boolean),
    badHosts: named.filter((h) => !cleanHostPattern(h)),
    tailscale: !has('no-tailscale') && !isOff(env.ALLOW_TAILSCALE),
    strictPort: has('strict-port') || isOn(env.STRICT_PORT),
    password: all('password')[0] || env.NOTES_PASSWORD || '',
    passwordFrom: all('password')[0] ? '--password' : 'NOTES_PASSWORD',
    setPassword: has('set-password'),
    clearPassword: has('clear-password'),
  };
}

module.exports = function createAccess({ args, env, VAULT, META_DIR, HttpError, send, sendJson, readBody, getPort }) {
  const opts = readOptions(args, env);
  const SERVER_FILE = path.join(META_DIR, 'server.json');
  const SECRET_FILE = path.join(META_DIR, 'session-secret');
  const REVOKED_FILE = path.join(META_DIR, 'revoked-sessions.json');
  const SETTINGS_FILE = path.join(META_DIR, 'settings.json');
  const inContainer = isOn(env.CANVAS_NOTES_CONTAINER) || fs.existsSync('/.dockerenv');

  // ---------- which Host names are answered ----------
  // A web page elsewhere can point a name it controls at this computer ("DNS
  // rebinding") and then talk to the app as if it were its own site. The browser
  // still sends that name in the Host header, so only known names are answered:
  //   - localhost, as before;
  //   - any IP address: rebinding needs a name, an address cannot be re-pointed;
  //   - names given with --allow-host / ALLOWED_HOSTS;
  //   - *.ts.net (Tailscale), unless switched off. Those names belong to Tailscale and
  //     only ever point at tailnet addresses, never at 127.0.0.1 or a home network, so
  //     with the app listening on this computer only, such a request can only have
  //     come through this computer's own `tailscale serve`.
  function hostAllowed(header) {
    const host = parseHost(header);
    if (!host) return false;
    if (host.ip || host.name === 'localhost') return true;
    if (opts.tailscale && host.name.endsWith('.ts.net')) return true;
    return opts.allowHosts.some((p) => (p.startsWith('*.') ? host.name.endsWith(p.slice(1)) : host.name === p));
  }

  function guardHost(req) {
    if (!hostAllowed(req.headers.host)) {
      const shown = String(req.headers.host || '').replace(/[^\w.:[\]-]/g, '').slice(0, 80);
      throw new HttpError(403, `Forbidden host. To use Canvas Notes under the name "${shown}", start it with --allow-host (or ALLOWED_HOSTS) and that name.`);
    }
    // `tailscale funnel` marks what it passes on from the public internet. Without a
    // password that would hand the notes to anyone, so refuse it outright.
    if (req.headers['tailscale-funnel-request'] && !password()) {
      throw new HttpError(403, 'Canvas Notes is being reached from the public internet (Tailscale Funnel) and has no password. Set a password first, or use `tailscale serve` instead of funnel.');
    }
  }

  // Only the app's own pages may use the API. This stops other websites (and
  // embedded HTML files, whose origin is "null") from reading or changing notes.
  // Behind a proxy that adds HTTPS (tailscale serve), the browser's origin is
  // https://<host> while the app itself is still spoken to over http, so either
  // scheme is accepted for the very same host and port; a different site on the
  // same name is still caught by Sec-Fetch-Site.
  function guardApi(req) {
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin') throw new HttpError(403, 'Forbidden');
    const origin = req.headers.origin;
    const host = String(req.headers.host || '').toLowerCase();
    if (origin !== undefined && origin !== `http://${host}` && origin !== `https://${host}`) throw new HttpError(403, 'Forbidden');
    if (req.method !== 'GET' && origin === undefined && !site) throw new HttpError(403, 'Forbidden');
  }

  // True when the browser reached us over HTTPS (a proxy in front says so).
  const viaHttps = (req) => String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() === 'https';

  // ---------- the password ----------
  // It comes from --password / NOTES_PASSWORD, or from <vault>/.canvas-notes/server.json,
  // which holds a salted scrypt hash (written by `node server.js --set-password`).
  // The file is looked at again every couple of seconds, so a server that something
  // else started (the menu-bar helper) picks a new password up without a restart.
  let secret = null;
  function getSecret() {
    if (secret) return secret;
    try {
      fs.mkdirSync(META_DIR, { recursive: true });
      let hex = '';
      try { hex = fs.readFileSync(SECRET_FILE, 'utf8').trim(); } catch { /* first time */ }
      if (!/^[0-9a-f]{64}$/.test(hex)) {
        hex = crypto.randomBytes(32).toString('hex');
        fs.writeFileSync(SECRET_FILE, `${hex}\n`, { mode: 0o600 });
      }
      fs.chmodSync(SECRET_FILE, 0o600);
      secret = Buffer.from(hex, 'hex');
    } catch {
      secret = crypto.randomBytes(32);
      console.error('  Could not keep the sign-in secret in the notes folder, so everyone will need to sign in again after a restart.');
    }
    return secret;
  }
  const sign = (...parts) => crypto.createHmac('sha256', getSecret()).update(parts.join('\n')).digest('base64url');
  function safeEqual(a, b) {
    const x = Buffer.from(String(a));
    const y = Buffer.from(String(b));
    return x.length === y.length && crypto.timingSafeEqual(x, y);
  }

  const scrypt = (text, salt, params) => new Promise((resolve, reject) => {
    crypto.scrypt(text, salt, KEY_BYTES, { ...params, maxmem: SCRYPT_MAXMEM }, (err, key) => (err ? reject(err) : resolve(key)));
  });

  // `tag` changes whenever the password does, which signs everyone out.
  let fixed = null;
  function fixedPassword() {
    if (!opts.password) return null;
    if (!fixed) {
      const salt = crypto.randomBytes(16);
      fixed = {
        from: opts.passwordFrom, salt, params: SCRYPT, short: opts.password.length < MIN_PASSWORD,
        hash: crypto.scryptSync(opts.password, salt, KEY_BYTES, { ...SCRYPT, maxmem: SCRYPT_MAXMEM }),
        tag: sign('password', opts.password),
      };
      opts.password = true; // the plain text is not kept
    }
    return fixed;
  }

  function readSavedPassword() {
    let saved;
    try { saved = JSON.parse(fs.readFileSync(SERVER_FILE, 'utf8')); } catch { return { broken: true, from: 'server.json', tag: 'broken' }; }
    const p = saved && saved.password;
    if (p === undefined || p === null) return null;
    const pow2 = (n) => Number.isInteger(n) && n >= 2 ** 14 && n <= 2 ** 20 && (n & (n - 1)) === 0;
    const ok = p && p.algo === 'scrypt' && pow2(p.N) && Number.isInteger(p.r) && p.r >= 1 && p.r <= 16
      && Number.isInteger(p.p) && p.p >= 1 && p.p <= 4
      && /^([0-9a-f]{2}){16,64}$/.test(p.salt) && new RegExp(`^[0-9a-f]{${KEY_BYTES * 2}}$`).test(p.hash);
    // A damaged file must never mean "no password": nobody gets in until it is fixed.
    if (!ok) return { broken: true, from: 'server.json', tag: 'broken' };
    return {
      from: 'server.json', salt: Buffer.from(p.salt, 'hex'), hash: Buffer.from(p.hash, 'hex'),
      params: { N: p.N, r: p.r, p: p.p }, tag: sign('password', p.salt, p.hash),
    };
  }

  let savedPw = null;
  let savedStamp = null;
  let checkedAt = 0;
  function password() {
    const set = fixedPassword();
    if (set) return set;
    const now = Date.now();
    if (now - checkedAt < RECHECK_MS && savedStamp !== null) return savedPw;
    checkedAt = now;
    let stamp = '';
    try { const s = fs.statSync(SERVER_FILE); stamp = `${s.mtimeMs}:${s.size}`; } catch { /* no file: no password */ }
    if (stamp !== savedStamp) {
      savedStamp = stamp;
      savedPw = stamp ? readSavedPassword() : null;
      if (savedPw && savedPw.broken) console.error(`  ${SERVER_FILE} cannot be read. Nobody can sign in until you run: node server.js --set-password`);
    }
    return savedPw;
  }

  async function passwordMatches(pw, candidate) {
    if (pw.broken || typeof candidate !== 'string' || !candidate || candidate.length > MAX_PASSWORD) return false;
    const key = await scrypt(candidate, pw.salt, pw.params);
    return crypto.timingSafeEqual(key, pw.hash);
  }

  // ---------- sign-in tries ----------
  const tries = new Map(); // visitor -> { fails, since, lock, until }
  let recentFails = [];
  let checking = 0;
  // Behind a proxy on this computer (tailscale serve) every request comes from
  // 127.0.0.1; the proxy says who it was for. That header is believed only then.
  function visitor(req) {
    const peer = req.socket.remoteAddress || '';
    const local = peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1';
    const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim().slice(0, 64);
    return local && forwarded ? forwarded : peer;
  }
  function waitSeconds(who) {
    const now = Date.now();
    recentFails = recentFails.filter((t) => now - t < GLOBAL_WINDOW_MS);
    const rec = tries.get(who);
    let until = rec && rec.until > now ? rec.until : 0;
    if (recentFails.length >= GLOBAL_FAILS) until = Math.max(until, recentFails[recentFails.length - GLOBAL_FAILS] + GLOBAL_WINDOW_MS);
    return until ? Math.ceil((until - now) / 1000) : 0;
  }
  function noteFail(who) {
    const now = Date.now();
    recentFails.push(now);
    if (tries.size > 2000) for (const [k, r] of tries) if (r.until < now && now - r.since > FAIL_WINDOW_MS) tries.delete(k);
    let rec = tries.get(who);
    if (!rec || (now - rec.since > FAIL_WINDOW_MS && rec.until < now)) rec = { fails: 0, since: now, lock: FIRST_LOCK_MS, until: 0 };
    rec.fails += 1;
    if (rec.fails >= MAX_FAILS) {
      rec.until = now + rec.lock;
      rec.lock = Math.min(rec.lock * 2, MAX_LOCK_MS);
      rec.fails = 0;
      rec.since = now;
    }
    tries.set(who, rec);
  }

  // ---------- sessions ----------
  // The cookie is "v1.<expiry>.<id>.<signature>", signed with a secret kept in the
  // vault's hidden folder, so it still works after a restart. Signing out puts the
  // id on a small list of ended sessions.
  let cookieName = '';
  const sessionCookie = () => (cookieName ||= `canvas_notes_${crypto.createHash('sha256').update(getSecret()).update('cookie').digest('hex').slice(0, 8)}`);

  let revoked = null;
  function ended() {
    if (revoked) return revoked;
    revoked = new Map();
    try {
      const now = Date.now();
      for (const [id, exp] of Object.entries(JSON.parse(fs.readFileSync(REVOKED_FILE, 'utf8')))) if (exp > now) revoked.set(id, exp);
    } catch { /* none yet */ }
    return revoked;
  }
  async function endSession(session) {
    const now = Date.now();
    const list = ended();
    for (const [id, exp] of list) if (exp <= now) list.delete(id);
    list.set(session.id, session.exp);
    try {
      await fsp.mkdir(META_DIR, { recursive: true });
      const tmp = `${REVOKED_FILE}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      await fsp.writeFile(tmp, JSON.stringify(Object.fromEntries(list)), { mode: 0o600 });
      await fsp.rename(tmp, REVOKED_FILE);
    } catch { /* still ended until the next restart */ }
  }

  function readCookie(req, name) {
    for (const part of String(req.headers.cookie || '').split(';')) {
      const i = part.indexOf('=');
      if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
    }
    return '';
  }
  function readSession(req, pw) {
    const m = /^v1\.([0-9a-z]{1,12})\.([\w-]{16})\.([\w-]{43})$/.exec(readCookie(req, sessionCookie()));
    if (!m) return null;
    const exp = parseInt(m[1], 36);
    if (!(exp > Date.now()) || ended().has(m[2])) return null;
    return safeEqual(m[3], sign('session', exp, m[2], pw.tag)) ? { id: m[2], exp } : null;
  }
  // HttpOnly: page scripts cannot read it. SameSite=Lax: other sites cannot use it,
  // but a link to the notes still opens them. Secure only when the browser came
  // over HTTPS, or it would refuse to keep the cookie on plain http://localhost.
  function cookieHeader(req, value, maxAgeMs) {
    return `${sessionCookie()}=${value}; Path=/; Max-Age=${Math.floor(maxAgeMs / 1000)}; HttpOnly; SameSite=Lax${viaHttps(req) ? '; Secure' : ''}`;
  }
  function newSessionCookie(req, pw) {
    const exp = Date.now() + SESSION_MS;
    const id = crypto.randomBytes(12).toString('base64url');
    return cookieHeader(req, `v1.${exp.toString(36)}.${id}.${sign('session', exp, id, pw.tag)}`, SESSION_MS);
  }

  // ---------- embedded files behind a password ----------
  // An embedded HTML file runs in a sandbox with an opaque origin, and what it loads
  // from there (its own stylesheet, script, images) counts as cross-site: the browser
  // leaves the SameSite cookie out. So a signed-in request for /embed/<folder>/x.html
  // is sent on to /embed/~t<expiry>.<depth>.<signature>/<folder>/x.html. That address
  // carries a short-lived pass for that folder only, and relative links inside the
  // file keep it. The pass never opens pages (.md) and never the rest of the vault.
  function splitEmbed(pathname) {
    if (!pathname.startsWith('/embed/')) return null;
    const raw = pathname.slice(7).split('/');
    const pass = /^~t([0-9a-z]{1,12})\.(\d)\.([\w-]{43})$/.exec(raw[0]);
    if (pass) raw.shift();
    let segs;
    try { segs = raw.map(decodeURIComponent); } catch { throw new HttpError(400, 'Bad path'); }
    const last = (segs[segs.length - 1] || '').toLowerCase();
    return { pass, raw, segs, html: /\.html?$/.test(last), page: /\.(md|markdown)$/.test(last) };
  }
  const passSignature = (exp, depth, segs, pw) => sign('embed', exp, depth, segs.slice(0, depth).join('/'), pw.tag);
  function passValid(em, pw) {
    const exp = parseInt(em.pass[1], 36);
    const depth = Number(em.pass[2]);
    if (!(exp > Date.now()) || depth < 1 || em.segs.length <= depth || em.page) return false;
    return safeEqual(em.pass[3], passSignature(exp, depth, em.segs, pw));
  }
  function passAddress(em, url, pw) {
    const exp = Date.now() + EMBED_MS;
    const depth = em.segs.length - 1;
    return `/embed/~t${exp.toString(36)}.${depth}.${passSignature(exp, depth, em.segs, pw)}/${em.raw.join('/')}${url.search}`;
  }

  // ---------- answers ----------
  const redirect = (res, status, location, headers = {}) =>
    send(res, status, '', { Location: location, 'Cache-Control': 'no-store', ...headers });

  // Where to go after signing in: a path on this site, nothing else.
  function safeNext(value) {
    const next = typeof value === 'string' ? value : '';
    return /^\/(?![/\\])[^\\\u0000-\u001f]*$/.test(next) && !/^\/log(in|out)\b/.test(next) ? next.slice(0, 2000) : '/';
  }

  async function readTheme() {
    let saved = {};
    try { saved = JSON.parse(await fsp.readFile(SETTINGS_FILE, 'utf8')) || {}; } catch { /* defaults */ }
    return {
      theme: ['dark', 'light', 'system'].includes(saved.theme) ? saved.theme : 'dark',
      embedTheme: typeof saved.embedTheme === 'boolean' ? saved.embedTheme : true,
    };
  }

  const LOGIN_ERRORS = {
    wrong: 'That password is not right.',
    wait: 'Too many tries. Wait a minute, then try again.',
  };
  async function sendLoginPage(req, res, url) {
    const { theme } = await readTheme();
    const error = LOGIN_ERRORS[url.searchParams.get('error')];
    const html = (await fsp.readFile(path.join(PUBLIC, 'login.html'), 'utf8'))
      .replace('data-theme="dark"', `data-theme="${theme}"`)
      .replace('name="next" value="/"', () => `name="next" value="${escapeHtml(safeNext(url.searchParams.get('next')))}"`)
      .replace('<p id="error" class="error" role="alert" hidden></p>', (m) => (error ? `<p id="error" class="error" role="alert">${escapeHtml(error)}</p>` : m));
    send(res, 200, req.method === 'HEAD' ? '' : html, {
      'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': LOGIN_CSP,
      'Cross-Origin-Opener-Policy': 'same-origin', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex',
    });
  }

  async function signIn(req, res) {
    guardApi(req);
    const pw = password();
    const asJson = /^application\/json\b/i.test(req.headers['content-type'] || '');
    const raw = (await readBody(req, 8192)).toString('utf8');
    let given;
    let next;
    if (asJson) {
      try { ({ password: given, next } = JSON.parse(raw) || {}); } catch { throw new HttpError(400, 'Bad JSON'); }
    } else {
      const form = new URLSearchParams(raw);
      given = form.get('password');
      next = form.get('next');
    }
    next = safeNext(next);
    const fail = (status, code, message, headers = {}) => (asJson
      ? send(res, status, JSON.stringify({ error: message }), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers })
      : redirect(res, 303, `/login?error=${code}&next=${encodeURIComponent(next)}`, headers));
    if (!pw) return asJson ? sendJson(res, 200, { ok: true, next }) : redirect(res, 303, next);

    const who = visitor(req);
    const wait = waitSeconds(who);
    if (wait || checking >= MAX_CHECKS_AT_ONCE) {
      const seconds = wait || 2;
      const when = seconds > 90 ? `${Math.ceil(seconds / 60)} minutes` : `${seconds} seconds`;
      return fail(429, 'wait', `Too many tries. Wait ${when}, then try again.`, { 'Retry-After': String(seconds) });
    }
    checking += 1;
    let ok = false;
    try { ok = await passwordMatches(pw, given); } finally { checking -= 1; }
    if (!ok) {
      noteFail(who);
      return fail(401, 'wrong', LOGIN_ERRORS.wrong);
    }
    tries.delete(who);
    const cookie = { 'Set-Cookie': newSessionCookie(req, pw) };
    if (asJson) return send(res, 200, JSON.stringify({ ok: true, next }), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cookie });
    return redirect(res, 303, next, cookie);
  }

  async function signOut(req, res) {
    guardApi(req);
    const pw = password();
    const session = pw && readSession(req, pw);
    if (session) await endSession(session);
    const cookie = { 'Set-Cookie': cookieHeader(req, '', 0) };
    if (/^application\/json\b/i.test(req.headers['content-type'] || '')) {
      return send(res, 200, JSON.stringify({ ok: true }), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cookie });
    }
    return redirect(res, 303, pw ? '/login' : '/', cookie);
  }

  // Not signed in: a page view goes to the sign-in page, anything else gets a 401.
  function refuse(req, res, url) {
    const p = url.pathname;
    const dest = req.headers['sec-fetch-dest'];
    const reading = req.method === 'GET' || req.method === 'HEAD';
    const pageView = reading && !p.startsWith('/api/') && (dest ? dest === 'document' : /\btext\/html\b/.test(req.headers.accept || ''));
    if (pageView) return redirect(res, 302, `/login?next=${encodeURIComponent(safeNext(p + url.search))}`);
    return send(res, 401, JSON.stringify({ error: 'Please sign in.', login: '/login' }), {
      'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'",
    });
  }

  // Answers /healthz, the sign-in routes, and everything a visitor without a session
  // may not see. Returns true when it answered; false lets server.js carry on.
  // It may rewrite url.pathname (an embed address with a pass), so call it before
  // the path is read from `url`.
  async function handle(req, res, url) {
    const p = url.pathname;
    const reading = req.method === 'GET' || req.method === 'HEAD';

    if (p === '/healthz') {
      if (!reading) throw new HttpError(405, 'Method not allowed');
      send(res, 200, req.method === 'HEAD' ? '' : 'ok\n', { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return true;
    }

    const pw = password();
    const session = pw ? readSession(req, pw) : null;

    if (p === '/login' || p === '/login.html') {
      if (req.method === 'POST' && p === '/login') { await signIn(req, res); return true; }
      if (!reading) throw new HttpError(405, 'Method not allowed');
      if (!pw) redirect(res, 302, '/');
      else if (p === '/login.html') redirect(res, 302, `/login${url.search}`);
      else await sendLoginPage(req, res, url);
      return true;
    }
    if (p === '/login/status') {
      if (!reading) throw new HttpError(405, 'Method not allowed');
      guardApi(req);
      send(res, 200, JSON.stringify({ password: Boolean(pw), signedIn: !pw || Boolean(session) }), {
        'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'",
      });
      return true;
    }
    if (p === '/logout') {
      if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed');
      await signOut(req, res);
      return true;
    }
    if (!pw) return false;

    const em = reading ? splitEmbed(p) : null;
    if (em && em.pass) {
      if (passValid(em, pw)) {
        url.pathname = `/embed/${em.raw.join('/')}`;
        req.url = url.pathname + url.search;
        return false;
      }
      if (!session || !em.html || em.segs.length < 2) { refuse(req, res, url); return true; }
      redirect(res, 302, passAddress(em, url, pw)); // the pass ran out: hand over a new one
      return true;
    }
    if (session) {
      if (em && em.html && em.segs.length >= 2) { redirect(res, 302, passAddress(em, url, pw)); return true; }
      // Opening the app renews a session that is past its half-life.
      if (p === '/' && session.exp - Date.now() < SESSION_MS / 2) res.setHeader('Set-Cookie', newSessionCookie(req, pw));
      return false;
    }
    if (reading && OPEN_FILES.test(p)) return false;
    // The menu-bar helper asks this to see whether Canvas Notes is up. It tells
    // only the theme, which the sign-in page shows anyway.
    if (req.method === 'GET' && p === '/api/settings') {
      guardApi(req);
      sendJson(res, 200, { ...(await readTheme()), locked: true });
      return true;
    }
    refuse(req, res, url);
    return true;
  }

  // ---------- start-up ----------
  const loopback = (h) => h === 'localhost' || h === '::1' || /^127\./.test(h);
  const everywhere = (h) => h === '0.0.0.0' || h === '::' || h === '';
  function url() {
    const h = opts.host;
    const name = everywhere(h) || loopback(h) && h !== '::1' ? '127.0.0.1' : net.isIPv6(h) ? `[${h}]` : h;
    return `http://${name}:${getPort()}/`;
  }
  function networkAddresses() {
    const out = [];
    for (const list of Object.values(os.networkInterfaces())) {
      for (const a of list || []) {
        if (a.internal || a.family !== 'IPv4') continue;
        const [x, y] = a.address.split('.').map(Number);
        out.push(`http://${a.address}:${getPort()}/${x === 100 && y >= 64 && y < 128 ? '  (Tailscale)' : ''}`);
      }
    }
    return out;
  }

  // Says plainly where the app can be reached, and warns when that is more than
  // this computer and there is no password.
  function banner() {
    const pw = password();
    const open = !loopback(opts.host);
    const lines = ['', `  Canvas Notes is running at ${url()}`, `  Notes folder: ${VAULT}`];
    if (inContainer) {
      lines.push('  It runs in a container: open the address you published it at', '  (http://localhost:4747/ with the compose file that comes with it).');
    } else if (!open) {
      lines.push('  Open to: this computer only. (For your phone, see docs/tailscale.md.)');
    } else if (everywhere(opts.host)) {
      const found = networkAddresses();
      lines.push('  Open to: every device that can reach this computer on the network.', ...found.map((a) => `    ${a}`));
    } else {
      lines.push(`  Open to: every device that can reach ${opts.host}.`);
    }
    if (pw && pw.broken) lines.push('  Password: the saved one cannot be read. Nobody can sign in until you run: node server.js --set-password');
    else if (pw) lines.push(`  Password: on (from ${pw.from}).${pw.short ? ' It is short; a longer one is safer.' : ''}`);
    else if (!open) lines.push('  Password: off.');
    else if (inContainer) {
      lines.push(
        '',
        '  WARNING: no password is set. That is fine while the port is published to',
        '  this computer only (127.0.0.1, the compose default). Before you open it to',
        '  your network, set NOTES_PASSWORD in the .env file.',
      );
    } else {
      lines.push(
        '',
        '  WARNING: no password is set. Anyone who can reach this computer on the',
        '  network can read and change these notes. Set one with NOTES_PASSWORD, or run:',
        '    node server.js --set-password',
      );
    }
    for (const bad of opts.badHosts) lines.push(`  Ignored "${bad}": --allow-host / ALLOWED_HOSTS take plain names such as notes.example.com.`);
    lines.push('  Press Ctrl+C to stop.', '');
    return lines.join('\n');
  }

  // Stop cleanly on SIGTERM (docker stop) and Ctrl+C: take no new requests, let the
  // ones under way finish their writes, then leave. Without this a container's
  // first process ignores SIGTERM and Docker kills it after ten seconds.
  function stopGracefully(server) {
    let active = 0;
    let stopping = false;
    const leave = () => { server.closeAllConnections?.(); process.exit(0); };
    server.on('request', (req, res) => {
      if (String(req.url).startsWith('/api/events')) return; // an open event stream is not work
      active += 1;
      res.on('close', () => { active -= 1; if (stopping && active <= 0) leave(); });
    });
    const stop = () => {
      if (stopping) return leave();
      stopping = true;
      server.close();
      server.closeIdleConnections?.();
      if (active <= 0) return leave();
      setTimeout(leave, 8000).unref();
    };
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
  }

  // ---------- `node server.js --set-password` / `--clear-password` ----------
  function ask(question) {
    const { stdin, stdout } = process;
    return new Promise((resolve, reject) => {
      if (!stdin.isTTY) { // piped in: the first line is the password
        let text = '';
        stdin.setEncoding('utf8');
        stdin.on('data', (c) => { text += c; });
        stdin.on('end', () => resolve(text.split(/\r?\n/)[0]));
        stdin.on('error', reject);
        return;
      }
      stdout.write(question);
      let text = '';
      stdin.setRawMode(true);
      stdin.resume();
      stdin.setEncoding('utf8');
      const done = (fn, value) => { stdin.setRawMode(false); stdin.pause(); stdin.off('data', onData); stdout.write('\n'); fn(value); };
      const onData = (chunk) => {
        for (const ch of chunk) {
          if (ch === '\r' || ch === '\n') return done(resolve, text);
          if (ch === '\u0003' || ch === '\u0004') return done(reject, new Error('Cancelled.'));
          if (ch === '\u007f' || ch === '\b') text = text.slice(0, -1);
          else if (ch >= ' ') text += ch;
        }
      };
      stdin.on('data', onData);
    });
  }

  async function readServerFile() {
    try {
      const v = JSON.parse(await fsp.readFile(SERVER_FILE, 'utf8'));
      return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    } catch { return {}; }
  }
  async function writeServerFile(value) {
    await fsp.mkdir(META_DIR, { recursive: true });
    const tmp = `${SERVER_FILE}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    await fsp.writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    await fsp.rename(tmp, SERVER_FILE);
  }

  async function setPassword() {
    const typed = process.stdin.isTTY;
    const first = await ask('  New password for Canvas Notes: ');
    if (first.length < MIN_PASSWORD) throw new Error(`Use at least ${MIN_PASSWORD} characters. Nothing was changed.`);
    if (first.length > MAX_PASSWORD) throw new Error('That is too long. Nothing was changed.');
    if (typed && (await ask('  Type it again: ')) !== first) throw new Error('Those two did not match. Nothing was changed.');
    const salt = crypto.randomBytes(16);
    const hash = await scrypt(first, salt, SCRYPT);
    const saved = await readServerFile();
    saved.password = { algo: 'scrypt', ...SCRYPT, salt: salt.toString('hex'), hash: hash.toString('hex') };
    await writeServerFile(saved);
    console.log(`  Password saved (as a salted hash) in ${SERVER_FILE}`);
    console.log('  A running Canvas Notes picks it up within a few seconds. Everyone signs in again.');
    if (env.NOTES_PASSWORD) console.log('  Note: NOTES_PASSWORD is set here, and it wins over the saved password.');
  }
  async function clearPassword() {
    const saved = await readServerFile();
    delete saved.password;
    if (Object.keys(saved).length) await writeServerFile(saved);
    else await fsp.rm(SERVER_FILE, { force: true });
    console.log('  The saved password is removed. Canvas Notes no longer asks for one');
    console.log('  (unless NOTES_PASSWORD or --password is used when it starts).');
  }

  // Runs --set-password or --clear-password instead of the server. True if it did.
  function runCommand() {
    if (!opts.setPassword && !opts.clearPassword) return false;
    (opts.clearPassword ? clearPassword() : setPassword()).then(
      () => process.exit(0),
      (err) => { console.error(`  ${err.message}`); process.exit(1); },
    );
    return true;
  }

  return {
    host: opts.host, strictPort: opts.strictPort, guardHost, guardApi, handle, banner, url,
    stopGracefully, runCommand, hostAllowed,
  };
};

// Who may reach Canvas Notes, and how: the address it listens on, which Host names
// it answers to, the same-origin checks, the optional password, and /healthz.
// Built as a factory so it does not depend on the rest of server.js.
//
// Whoever reaches the port directly can write any header by hand, also the ones a proxy
// adds (X-Forwarded-…, Tailscale-…). So those may make the app refuse more, label a cookie
// or tell visitors apart, but nothing is ever let in because of what they say.
'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const crypto = require('node:crypto');

const PUBLIC = path.join(__dirname, '..', 'public');
const SCRYPT = { N: 32768, r: 8, p: 3 };
const SCRYPT_MAXMEM = 128 * 1024 * 1024;
const KEY_BYTES = 64;
const MIN_PASSWORD = 8;
const MAX_PASSWORD = 1024;
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const SESSION_MS = 30 * DAY;
const DEVICE_MS = 365 * DAY;
const EMBED_MS = DAY / 2;
const RECHECK_MS = 2000;
const STREAM_CHECK_MS = 5000;
// Sign-in tries; see "sign-in tries" below for how these work together.
const MAX_FAILS = 5;
const FIRST_LOCK_MS = MINUTE;
const MAX_LOCK_MS = 15 * MINUTE;
const STRANGER_FAILS = 50;
const STRANGER_WINDOW_MS = 60 * MINUTE;

// The sign-in page runs one script of its own and posts only to this server.
const LOGIN_CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self'", "connect-src 'self'",
  "form-action 'self'", "base-uri 'none'", "frame-ancestors 'none'",
].join('; ');
// Parts of the app shell a browser fetches without cookies (the icon, the home-screen
// manifest and its icons) and the sign-in page's own files. None of them hold notes.
const OPEN_FILES = /^\/(?:login\.css|login\.js|icon\.svg|favicon\.ico|manifest\.(?:json|webmanifest)|(?:apple-touch-)?icon[\w.-]*\.(?:png|svg|ico)|icons\/[\w.-]+\.(?:png|svg|ico|webp))$/;

// What an embedded page can use from the files next to it: pages, scripts, styles,
// pictures, sound and film. Never a note, a PDF or any other document.
const EMBED_TYPES = /\.(?:html?|m?js|css|png|jpe?g|gif|webp|avif|svg|ico|bmp|mp4|m4v|webm|mov|mp3|m4a|wav|og[gav])$/i;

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
  if (typeof header !== 'string' || header.length > 255) return null;
  const m = /^(?:\[([0-9a-f:.]+)\]|([a-z0-9_][a-z0-9._-]*?)\.?)(?::(\d{1,5}))?$/.exec(header.toLowerCase());
  if (!m || Number(m[3] || 0) > 65535) return null;
  if (m[1]) return net.isIPv6(m[1]) ? { name: m[1], ip: true } : null;
  return { name: m[2], ip: net.isIPv4(m[2]) };
}

// The options of server.js. Those with "<…>" have a value after them.
const OPTIONS = {
  '--open': 'Open the browser',
  '--vault <folder>': 'The notes folder (else Documents/Canvas Notes)',
  '--port <number>': 'The port (else 4747, or the next free one)',
  '--strict-port': 'That port or none',
  '--host <address>': 'The address to listen on (else only this computer)',
  '--allow-host <name>': 'Another name that the app may be opened under',
  '--no-tailscale': 'Refuse names that end in .ts.net',
  '--set-password': 'Set a password, or change it',
  '--clear-password': 'Remove the password',
  '--help': 'Show this list',
};
const HELP = `
  Canvas Notes. Start it with: node server.js --open

${Object.entries(OPTIONS).map(([option, what]) => `  ${option.padEnd(22)}${what}`).join('\n')}
`;

// The first thing that was given and is no option. A mistyped --vault must not open the usual
// notes folder, or make one, as if nothing was wrong.
function unknownIn(args) {
  const values = new Map([...Object.keys(OPTIONS), '--password <password>'].map((option) => [option.split(' ')[0], option.includes('<')]));
  return args.find((a, i) => {
    if (values.get(args[i - 1]) && !a.startsWith('--')) return false; // the value of the one before
    const [name] = a.split('=', 1);
    return name === a ? !values.has(a) : !values.get(name);
  });
}

function readOptions(args, env) {
  const problems = [];
  const notes = [];
  const has = (name) => args.includes(`--${name}`);
  // Every value given for an option. One without a value stops the start: a forgotten
  // --password "$NAME" must not quietly open the notes to everyone.
  const all = (name) => args.flatMap((a, i) => {
    if (a !== `--${name}` && !a.startsWith(`--${name}=`)) return [];
    const value = a === `--${name}` ? args[i + 1] || '' : a.slice(name.length + 3);
    if (value && !(a === `--${name}` && value.startsWith('--'))) return [value];
    problems.push(`--${name} needs a value after it.`);
    return [];
  });
  // These two are read in server.js, and only looked at here.
  all('vault');
  const port = all('port')[0] || env.PORT || 0;
  if (!Number.isInteger(Number(port)) || port < 0 || port > 65535) problems.push(`A port is a number up to 65535, not "${port}".`);
  const unknown = unknownIn(args);
  if (unknown !== undefined) problems.push(`There is no option "${unknown}". The options: ${Object.keys(OPTIONS).join(', ')}.`);
  const named = [...all('allow-host'), env.ALLOWED_HOSTS || ''].flatMap((v) => v.split(',')).map((s) => s.trim()).filter(Boolean);
  for (const bad of named.filter((h) => !cleanHostPattern(h))) {
    notes.push(`Ignored "${bad}": --allow-host / ALLOWED_HOSTS take plain names such as notes.example.com.`);
  }
  // Some shells put the computer's own name in HOST. Listening there would open the notes to
  // the network by accident, so only an address counts.
  const envHost = String(env.HOST || '').trim();
  const addressGiven = net.isIP(envHost) > 0 || envHost === 'localhost';
  if (envHost && !addressGiven) notes.push(`Ignored HOST="${envHost}": it takes an address such as 0.0.0.0.`);
  const [password] = all('password');
  return {
    problems, notes,
    host: (all('host')[0] || (addressGiven ? envHost : '127.0.0.1')).replace(/^\[(.*)\]$/, '$1'),
    allowHosts: named.map(cleanHostPattern).filter(Boolean),
    tailscale: !has('no-tailscale') && !isOff(env.ALLOW_TAILSCALE),
    strictPort: has('strict-port') || isOn(env.STRICT_PORT),
    password: password || String(env.NOTES_PASSWORD || '').replace(/[\r\n]+$/, ''),
    passwordFrom: password ? '--password' : 'NOTES_PASSWORD',
    setPassword: has('set-password'),
    clearPassword: has('clear-password'),
  };
}

module.exports = function createAccess({ args, env, VAULT, META_DIR, HttpError, send, sendJson, readBody, getPort }) {
  const opts = readOptions(args, env);
  if (opts.problems.length) {
    console.error(opts.problems.map((p) => `  ${p}`).join('\n'));
    process.exit(1);
  }
  const SERVER_FILE = path.join(META_DIR, 'server.json');
  const SECRET_FILE = path.join(META_DIR, 'session-secret');
  const ENDED_FILE = path.join(META_DIR, 'revoked-sessions.json');
  const SETTINGS_FILE = path.join(META_DIR, 'settings.json');
  const inContainer = isOn(env.CANVAS_NOTES_CONTAINER) || fs.existsSync('/.dockerenv');
  const loopback = (h) => h === 'localhost' || h === '::1' || /^127\./.test(h);
  // The command that sets a password for these notes, the way it has to be typed.
  const SET_PASSWORD = `node server.js --set-password${args.includes('--vault') ? ` --vault '${VAULT.replace(/'/g, "'\\''")}'` : ''}`;

  // ---------- which Host names are answered ----------
  // A web page elsewhere can point a name it controls at this computer ("DNS
  // rebinding") and then talk to the app as if it were its own site. The browser
  // still sends that name in the Host header, so only known names are answered:
  //   - localhost;
  //   - any IP address: rebinding needs a name, an address cannot be re-pointed. A page
  //     elsewhere can still send requests to it, but as another site, which guardApi sees;
  //   - names given with --allow-host / ALLOWED_HOSTS;
  //   - *.ts.net (Tailscale), so that `tailscale serve` needs no setting here, but with a
  //     condition. Those names only lead to tailnet addresses as long as DNS is honest,
  //     and on a hostile network it is not: there, x.ts.net can be this very computer, or
  //     one on the home network. What such a page cannot have is https, for want of a
  //     certificate. So the request must show that the browser sees https, which it does
  //     by sending Sec-Fetch-Site: browsers send that to https and localhost addresses
  //     only, and no page can add it. (X-Forwarded-Proto proves nothing: a page can.)
  //     With a password set this is not needed: the sign-in cookie belongs to one name, so
  //     a page under another name is just one more visitor without the password.
  function guardHost(req) {
    const host = parseHost(req.headers.host);
    const named = host && opts.allowHosts.some((p) => (p.startsWith('*.') ? host.name.endsWith(p.slice(1)) : host.name === p));
    const tailscale = host && opts.tailscale && host.name.endsWith('.ts.net');
    if (!host || !(host.ip || host.name === 'localhost' || named || tailscale)) {
      const shown = String(req.headers.host || '').replace(/[^\w.:[\]-]/g, '').slice(0, 80);
      throw new HttpError(403, `Forbidden host. To use Canvas Notes under the name "${shown}", start it with --allow-host (or ALLOWED_HOSTS) and that name.`);
    }
    if (tailscale && !named && req.headers['sec-fetch-site'] === undefined && !holdsNoNotes(req) && !password()) {
      throw new HttpError(403, `Open your notes at https://${host.name}/ in an up-to-date browser. To use them another way under this name, set a password (node server.js --set-password), or start Canvas Notes with --allow-host ${host.name}.`);
    }
    // `tailscale funnel` marks what it passes on from the public internet. Without a
    // password that would hand the notes to anyone, so refuse it outright.
    if (req.headers['tailscale-funnel-request'] && !password()) {
      throw new HttpError(403, 'Canvas Notes is being reached from the public internet (Tailscale Funnel) and has no password. Set a password first, or use `tailscale serve` instead of funnel.');
    }
  }
  function holdsNoNotes(req) {
    const [where] = String(req.url).split('?');
    return where === '/healthz' || OPEN_FILES.test(where);
  }

  // Only the app's own pages may use the API. This stops other websites (and
  // embedded HTML files, whose origin is "null") from reading or changing notes.
  // Behind a proxy that adds https (tailscale serve) the browser's origin is
  // https://<host>, while the app itself is still spoken to over http. A proxy that says
  // it did so leaves only that one; with one that does not say, either may be right.
  //
  // And only their scripts, forms and links: a picture or a frame in a note is the app's own
  // too, and a few that lead to /api/events would hold every connection the browser has for
  // the app, so that nothing could be saved.
  function guardApi(req) {
    const site = req.headers['sec-fetch-site'];
    const dest = req.headers['sec-fetch-dest'];
    const origin = req.headers.origin;
    const host = String(req.headers.host || '').toLowerCase();
    const ours = origin === `https://${host}` || (origin === `http://${host}` && !viaHttps(req));
    if (site !== undefined && site !== 'same-origin') throw new HttpError(403, 'Forbidden');
    if (dest !== undefined && dest !== 'empty' && dest !== 'document') throw new HttpError(403, 'Forbidden');
    if (origin !== undefined && !ours) throw new HttpError(403, 'Forbidden: this came from another site. If Canvas Notes is behind a proxy, let that pass on the Host header unchanged.');
    if (req.method !== 'GET' && origin === undefined && site === undefined) throw new HttpError(403, 'Forbidden');
  }

  // True when the browser reached us over https, according to a proxy in front.
  const viaHttps = (req) => String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() === 'https';

  // ---------- small private files ----------
  // Readable by the owner alone, and replaced in one step: the old text or the new one,
  // never half of it. Hidden folders are never served (see vaultPath in server.js).
  function writePrivate(file, text) {
    fs.mkdirSync(META_DIR, { recursive: true });
    const tmp = path.join(META_DIR, `.${path.basename(file)}.${crypto.randomBytes(4).toString('hex')}.tmp`);
    try {
      fs.writeFileSync(tmp, text, { mode: 0o600, flag: 'wx', flush: true });
      fs.renameSync(tmp, file);
    } catch (err) {
      fs.rmSync(tmp, { force: true });
      throw err;
    }
  }

  // A file that may change while we run: `--set-password` writes it, or a second server on
  // the same notes. The function this returns looks again, every couple of seconds at most
  // (or at once, with `true`), and calls `changed` when there is something new, with
  // false if there is no such file.
  function follow(file, changed) {
    let stamp = null;
    let lookedAt = 0;
    return (atOnce = false) => {
      const now = Date.now();
      if (!atOnce && stamp !== null && Math.abs(now - lookedAt) < RECHECK_MS) return;
      lookedAt = now;
      let found = 'none';
      try {
        const stat = fs.statSync(file);
        found = `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
      } catch (err) {
        if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') found = String(err.code);
      }
      if (found === stamp) return;
      stamp = found;
      changed(found !== 'none');
    };
  }

  // ---------- the password ----------
  // It comes from --password / NOTES_PASSWORD, or from <vault>/.canvas-notes/server.json,
  // which holds a salted scrypt hash (written by `node server.js --set-password`). That
  // file is looked at again every couple of seconds, so a server that something else
  // started (the menu-bar helper) picks a new password up without a restart.
  //
  // `tag` changes whenever the password does, and every signature below includes it: a new
  // password signs everyone out. Nobody can make one from the secret alone.
  let secret = null;
  function getSecret() {
    if (secret) return secret;
    const read = () => {
      let hex = '';
      try { hex = fs.readFileSync(SECRET_FILE, 'utf8').trim(); } catch { /* not there yet */ }
      return /^[0-9a-f]{64}$/.test(hex) ? Buffer.from(hex, 'hex') : null;
    };
    secret = read();
    try {
      if (secret) fs.chmodSync(SECRET_FILE, 0o600);
      else writePrivate(SECRET_FILE, `${crypto.randomBytes(32).toString('hex')}\n`);
    } catch { /* a folder we may not change */ }
    secret ||= read(); // read back: a second server on these notes may have been faster
    if (!secret) {
      secret = crypto.randomBytes(32);
      console.error('  Could not keep a secret in the notes folder. After a restart, open pages need a reload, and with a password everyone signs in again.');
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
  // The same letters can be typed in more than one way ("é" as one character or two).
  const asTyped = (text) => text.normalize('NFKC');

  let fixed = null;
  function fixedPassword() {
    if (!opts.password) return null;
    if (!fixed) {
      const text = asTyped(opts.password);
      const salt = crypto.randomBytes(16);
      fixed = {
        from: opts.passwordFrom, salt, params: SCRYPT, short: text.length < MIN_PASSWORD,
        hash: crypto.scryptSync(text, salt, KEY_BYTES, { ...SCRYPT, maxmem: SCRYPT_MAXMEM }),
        tag: sign('password', text),
      };
      opts.password = true; // the plain text is not kept
    }
    return fixed;
  }

  // A file that is damaged, or that we may not read, must never mean "no password":
  // then nobody gets in until it is put right.
  function readSavedPassword() {
    const broken = { broken: true, from: 'server.json', tag: 'broken' };
    let saved;
    try { saved = JSON.parse(fs.readFileSync(SERVER_FILE, 'utf8')); } catch { return broken; }
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return broken;
    const p = saved.password;
    if (p === undefined || p === null) return null;
    const whole = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;
    const ok = p.algo === 'scrypt' && whole(p.N, 2 ** 14, 2 ** 20) && (p.N & (p.N - 1)) === 0 && whole(p.r, 1, 16) && whole(p.p, 1, 4)
      && 128 * p.N * p.r < SCRYPT_MAXMEM
      && /^([0-9a-f]{2}){16,64}$/.test(p.salt) && new RegExp(`^[0-9a-f]{${KEY_BYTES * 2}}$`).test(p.hash);
    if (!ok) return broken;
    return {
      from: 'server.json', salt: Buffer.from(p.salt, 'hex'), hash: Buffer.from(p.hash, 'hex'),
      params: { N: p.N, r: p.r, p: p.p }, tag: sign('password', p.salt, p.hash),
    };
  }

  let saved = null;
  const lookForSaved = follow(SERVER_FILE, (there) => {
    // Gone while in use: a disk that was unplugged, or a sync program at work. That must not
    // open the door, so the last password stays (`--clear-password` leaves a file behind).
    if (!there) return;
    const before = saved && saved.tag;
    saved = readSavedPassword();
    if ((saved && saved.tag) !== before) { doors.clear(); strangers = []; usedFrom.clear(); }
    if (saved && saved.broken) console.error(`  ${SERVER_FILE} cannot be read. Nobody can sign in until you run: ${SET_PASSWORD}`);
  });
  function password() {
    const set = fixedPassword();
    if (set) return set;
    lookForSaved();
    return saved;
  }

  // One check at a time: each needs 32 MB for a moment, and a crowd must not add that up.
  let lastCheck = Promise.resolve();
  function passwordMatches(pw, given) {
    if (pw.broken || typeof given !== 'string' || !given || given.length > MAX_PASSWORD) return false;
    const check = lastCheck.then(() => scrypt(asTyped(given), pw.salt, pw.params)).then((key) => crypto.timingSafeEqual(key, pw.hash));
    lastCheck = check.catch(() => {});
    return check;
  }

  // ---------- sign-in tries ----------
  // Five wrong tries close the door for a minute, every further five for twice as long, up
  // to a quarter of an hour. Each visitor has a door of their own, so nobody can lock out
  // somebody else. Behind a proxy every visitor has the proxy's address, and the last name
  // in X-Forwarded-For (the one the proxy added) tells them apart. Someone who reaches the
  // port directly can make up that name, and with it a new door for every guess; so all
  // strangers together also get no more than so many wrong tries an hour. To keep that from
  // locking out the owner, two visitors are no strangers: a browser that has signed in
  // before (it holds a signed cookie that says so), and this computer itself, which speaks
  // to the app directly and by a name that cannot lead anywhere else. They have only their
  // own door to mind.
  const doors = new Map(); // visitor -> { left, lock, until, last }
  let strangers = []; // when strangers last tried a wrong password

  const peer = (req) => String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  const visitor = (req) => `${peer(req)}|${String(req.headers['x-forwarded-for'] || '').split(',').pop().trim().slice(0, 64)}`;
  const atThisComputer = (req) => loopback(peer(req)) && loopback(parseHost(req.headers.host).name)
    && !Object.keys(req.headers).some((h) => /^(?:x-forwarded-.*|forwarded|x-real-ip|via)$/.test(h));

  function doorFor(req, pw) {
    const device = knownDevice(req, pw);
    if (device) return { who: `device ${device}`, stranger: false };
    return atThisComputer(req) ? { who: 'this computer', stranger: false } : { who: visitor(req), stranger: true };
  }
  // How long until this visitor may try again, in milliseconds.
  function waitAt({ who, stranger }) {
    const now = Date.now();
    strangers = strangers.filter((t) => now - t < STRANGER_WINDOW_MS);
    const crowd = stranger && strangers.length >= STRANGER_FAILS ? strangers[0] + STRANGER_WINDOW_MS : 0;
    return Math.max(0, crowd - now, (doors.get(who)?.until || 0) - now);
  }
  // Counts a try, before the password is looked at, so that many at once get no extra ones.
  // Returns the function that takes it back: the password was right.
  function countTry({ who, stranger }) {
    const now = Date.now();
    for (const [key, door] of doors) if (now - door.last > DAY) doors.delete(key);
    const door = doors.get(who) || { left: MAX_FAILS, lock: FIRST_LOCK_MS, until: 0 };
    door.last = now;
    door.left -= 1;
    if (door.left <= 0) {
      door.until = now + door.lock;
      door.lock = Math.min(door.lock * 2, MAX_LOCK_MS);
      door.left = MAX_FAILS;
    }
    doors.set(who, door);
    if (stranger) strangers.push(now);
    return () => {
      doors.delete(who);
      if (stranger && strangers.includes(now)) strangers.splice(strangers.indexOf(now), 1);
    };
  }

  // ---------- cookies ----------
  // Browsers share cookies between all ports of a computer, so the name differs for every
  // notes folder and password: two Canvas Notes do not sign each other out.
  const cookieName = (pw) => `canvas_notes_${Buffer.from(sign('cookie', pw.tag), 'base64url').toString('hex').slice(0, 8)}`;

  // HttpOnly: page scripts cannot read it. SameSite=Lax: other sites cannot use it,
  // but a link to the notes still opens them. Secure only when the browser came
  // over https, or it would refuse to keep the cookie on plain http://localhost; the
  // prefix then keeps a neighbour under the same domain from planting one of its own.
  function makeCookie(req, name, value, ageMs, where = '/') {
    const https = viaHttps(req);
    return `${https && where === '/' ? '__Host-' : ''}${name}=${value}; Path=${where}; Max-Age=${Math.floor(ageMs / 1000)}; HttpOnly; SameSite=Lax${https ? '; Secure' : ''}`;
  }
  // Every value sent under a name: a planted one must not hide the real one behind it.
  function cookieValues(req, name) {
    return String(req.headers.cookie || '').split(';').map((part) => part.trim().split('='))
      .filter(([key]) => key === name || key === `__Host-${name}`).map(([, ...value]) => value.join('='));
  }

  // ---------- sessions ----------
  // The cookie is "v1.<end>.<id>.<signature>", signed with a secret kept in the
  // vault's hidden folder, so it still works after a restart. Signing out puts the
  // id on a small list of ended sessions, which ends every copy of the cookie.
  const ended = new Map(); // id -> when it can be forgotten
  const usedFrom = new Map(); // id -> the visitors (see above) it was lately used by
  const lookForEnded = follow(ENDED_FILE, () => {
    let list = {};
    try { list = JSON.parse(fs.readFileSync(ENDED_FILE, 'utf8')) || {}; } catch { /* none yet */ }
    for (const [id, until] of Object.entries(list)) ended.set(id, Number(until) || 0);
  });
  function hasEnded(id) {
    lookForEnded();
    return ended.get(id) > Date.now();
  }
  function endSession(id) {
    const now = Date.now();
    lookForEnded(true); // the list is written whole, so nothing on it may be missed
    ended.set(id, now + SESSION_MS); // no cookie with this id can last longer than that
    for (const [old, until] of ended) if (until <= now) ended.delete(old);
    usedFrom.delete(id);
    try { writePrivate(ENDED_FILE, JSON.stringify(Object.fromEntries(ended))); } catch { /* ended all the same, until the next restart */ }
  }

  const newId = () => crypto.randomBytes(12).toString('base64url');
  function sessionCookie(req, pw, id) {
    const until = Date.now() + SESSION_MS;
    return makeCookie(req, cookieName(pw), `v1.${until.toString(36)}.${id}.${sign('session', until, id, pw.tag)}`, SESSION_MS);
  }
  function sessionsOf(req, pw) {
    return cookieValues(req, cookieName(pw)).flatMap((value) => {
      const m = /^v1\.([0-9a-z]{1,12})\.([\w-]{16})\.([\w-]{43})$/.exec(value);
      if (!m) return [];
      const [, end, id, signature] = m;
      const until = parseInt(end, 36);
      const good = until > Date.now() && safeEqual(signature, sign('session', until, id, pw.tag)) && !hasEnded(id);
      return good ? [{ id, until }] : [];
    });
  }
  function noteUse(session, req) {
    const visitors = usedFrom.get(session.id) || new Set();
    visitors.delete(visitor(req));
    visitors.add(visitor(req));
    if (visitors.size > 20) visitors.delete(visitors.values().next().value);
    usedFrom.set(session.id, visitors);
  }

  // A browser that has signed in keeps this one, also after signing out. It opens nothing:
  // it only gives the browser a door of its own (see "sign-in tries").
  const deviceCookie = (req, pw, id) => makeCookie(req, `${cookieName(pw)}_device`, `d1.${id}.${sign('device', id, pw.tag)}`, DEVICE_MS, '/login');
  function knownDevice(req, pw) {
    for (const value of cookieValues(req, `${cookieName(pw)}_device`)) {
      const m = /^d1\.([\w-]{16})\.([\w-]{43})$/.exec(value);
      if (m && safeEqual(m[2], sign('device', m[1], pw.tag))) return m[1];
    }
    return null;
  }

  // ---------- embedded files ----------
  // An embedded HTML file runs in a sandbox with an opaque origin, and what it loads
  // from there (its own stylesheet, script, images) counts as cross-site: the browser
  // leaves the SameSite cookie out, and nothing in the request tells it from some other
  // website that asks for the same file. So the address has to. A request for
  // /embed/<folder>/x.html is sent on to one with a word of our own in it, which relative
  // links inside the file keep:
  //   without a password  /embed/~o<key>/<folder>/x.html
  //   with one            /embed/~t<end>.<depth>.<session>.<signature>/<folder>/x.html
  // The key is the same for every file. It only has to be something that no other website
  // knows: without a password, everyone who can reach the app may see all of it anyway.
  //
  // The second kind is a pass, and stands in for the cookie.
  // The embedded file is not to be trusted, and it can read its own address and send it
  // anywhere. So a pass opens little, and only for its owner: files of the kinds a web page
  // is made of (never a note), in that folder and below, for half a day, until that session
  // signs out, and only for a visitor that session was used by. The embedded page itself
  // can show or run what is next to it but not read it, as without a password.
  function splitEmbed(pathname) {
    if (!pathname.startsWith('/embed/')) return null;
    let segs;
    try { segs = decodeURIComponent(pathname.slice(7)).split('/').filter(Boolean); } catch { throw new HttpError(400, 'Bad path'); }
    // The same names as vaultPath in server.js refuses. "..", above all, would lead out of
    // the folder that a pass is for.
    if (segs.some((s) => s.startsWith('.') || /[\\\0]/.test(s))) throw new HttpError(404, 'Not found');
    const pass = /^~t([0-9a-z]{1,12})\.(\d{1,3})\.([\w-]{16})\.([\w-]{43})$/.exec(segs[0] || '');
    const key = /^~o([\w-]{43})$/.exec(segs[0] || '');
    if (pass || key) segs.shift();
    return { pass, key, segs, address: segs.map(encodeURIComponent).join('/'), html: /\.html?$/i.test(segs.at(-1) || '') };
  }
  const openKey = () => sign('open embeds');
  const signPass = (until, depth, id, segs, pw) => sign('embed', until, depth, id, pw.tag, segs.slice(0, depth).join('/'));
  function passOpens(em, req, pw) {
    const [, end, folders, id, signature] = em.pass;
    const until = parseInt(end, 36);
    const depth = Number(folders);
    // A page at the top of the notes folder gets the files beside it, not every folder.
    const inside = depth ? em.segs.length > depth : em.segs.length === 1;
    return until > Date.now() && inside && EMBED_TYPES.test(em.segs.at(-1))
      && safeEqual(signature, signPass(until, depth, id, em.segs, pw))
      && !hasEnded(id) && Boolean(usedFrom.get(id)?.has(visitor(req)));
  }
  function passAddress(em, session, pw) {
    const until = Date.now() + EMBED_MS;
    const depth = em.segs.length - 1;
    return `/embed/~t${until.toString(36)}.${depth}.${session.id}.${signPass(until, depth, session.id, em.segs, pw)}/${em.address}`;
  }

  // ---------- answers ----------
  const redirect = (res, status, location, headers = {}) =>
    send(res, status, '', { Location: location, 'Cache-Control': 'no-store', ...headers });
  const sendPlainJson = (res, status, value, headers = {}) => send(res, status, JSON.stringify(value), {
    'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'", ...headers,
  });

  // Where to go after signing in: a page on this site, nothing else. Read the way the
  // browser will read it, so that "//elsewhere" or "/\elsewhere" in disguise cannot slip by.
  function safeNext(value) {
    const here = 'http://notes.invalid';
    let url;
    try { url = new URL(String(value || '/'), here); } catch { return '/'; }
    const next = url.pathname + url.search;
    const ours = url.origin === here && !next.startsWith('//') && !/^\/(?:login|logout|api)\b/.test(next);
    return ours && next.length < 2000 ? next : '/';
  }

  async function readTheme() {
    let kept = {};
    try { kept = JSON.parse(await fsp.readFile(SETTINGS_FILE, 'utf8')) || {}; } catch { /* defaults */ }
    return {
      theme: ['dark', 'light', 'system'].includes(kept.theme) ? kept.theme : 'dark',
      embedTheme: typeof kept.embedTheme === 'boolean' ? kept.embedTheme : true,
    };
  }

  const WRONG = 'That password is not right.';
  const BROKEN = 'The saved password cannot be read, so nobody can sign in. On the computer that runs Canvas Notes, set it again: node server.js --set-password';
  function tooMany(ms) {
    const seconds = Math.ceil(ms / 1000);
    return `Too many tries. Wait ${seconds > 90 ? `${Math.ceil(seconds / 60)} minutes` : `${seconds} seconds`}, then try again.`;
  }

  async function sendLoginPage(req, res, url, pw) {
    const { theme } = await readTheme();
    const wait = waitAt(doorFor(req, pw));
    const asked = url.searchParams.get('error');
    const error = pw.broken ? BROKEN : asked === 'wait' && wait ? tooMany(wait) : asked === 'wrong' ? WRONG : '';
    const html = (await fsp.readFile(path.join(PUBLIC, 'login.html'), 'utf8'))
      .replace('data-theme="dark"', `data-theme="${theme}"`)
      .replace('name="next" value="/"', () => `name="next" value="${escapeHtml(safeNext(url.searchParams.get('next')))}"`)
      .replace('<p id="error" class="error" role="alert" hidden></p>', (m) => (error ? `<p id="error" class="error" role="alert">${escapeHtml(error)}</p>` : m));
    send(res, 200, req.method === 'HEAD' ? '' : html, {
      'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': LOGIN_CSP, 'X-Frame-Options': 'DENY',
      'Cross-Origin-Opener-Policy': 'same-origin', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex',
      // Not "no-referrer": with that a form that is posted without script has no origin.
      'Referrer-Policy': 'same-origin',
    });
  }

  const isJson = (req) => /^application\/json\b/i.test(req.headers['content-type'] || '');
  async function signIn(req, res) {
    guardApi(req); // first: another website must not be able to use up the tries
    const pw = password();
    const asJson = isJson(req);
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
    const welcome = (headers) => (asJson ? sendPlainJson(res, 200, { ok: true, next }, headers) : redirect(res, 303, next, headers));
    const fail = (status, code, message, headers) => (asJson
      ? sendPlainJson(res, status, { error: message }, headers)
      : redirect(res, 303, `/login?error=${code}&next=${encodeURIComponent(next)}`, headers));
    if (!pw) return welcome();
    if (pw.broken) return fail(503, 'broken', BROKEN);

    const door = doorFor(req, pw);
    const wait = waitAt(door);
    if (wait) return fail(429, 'wait', tooMany(wait), { 'Retry-After': String(Math.ceil(wait / 1000)) });
    const takeBack = countTry(door);
    if (!(await passwordMatches(pw, given))) return fail(401, 'wrong', WRONG);
    takeBack();
    return welcome({ 'Set-Cookie': [sessionCookie(req, pw, newId()), deviceCookie(req, pw, knownDevice(req, pw) || newId())] });
  }

  function signOut(req, res) {
    guardApi(req);
    const pw = password();
    const headers = {};
    if (pw) {
      for (const session of sessionsOf(req, pw)) endSession(session.id);
      headers['Set-Cookie'] = makeCookie(req, cookieName(pw), '', 0);
    }
    return isJson(req) ? sendPlainJson(res, 200, { ok: true }, headers) : redirect(res, 303, pw ? '/login' : '/', headers);
  }

  // Not signed in: a page view goes to the sign-in page, anything else gets a 401.
  function refuse(req, res, url) {
    const dest = req.headers['sec-fetch-dest'];
    const reading = req.method === 'GET' || req.method === 'HEAD';
    const pageView = reading && !url.pathname.startsWith('/api/') && (dest ? dest === 'document' : /\btext\/html\b/.test(req.headers.accept || ''));
    if (pageView) return redirect(res, 302, `/login?next=${encodeURIComponent(safeNext(url.pathname + url.search))}`);
    return sendPlainJson(res, 401, { error: 'Please sign in.', login: '/login' });
  }

  // An event stream can stay open for days. It ends when the right to it does: signed out,
  // a new password, or a first one. The browser then asks again, and gets a 401.
  function endStreamWith(session, pw, res) {
    const timer = setInterval(() => {
      const now = password();
      const fine = !now || (pw && now.tag === pw.tag && session && session.until > Date.now() && !hasEnded(session.id));
      if (!fine) res.end();
    }, STREAM_CHECK_MS);
    res.once('close', () => clearInterval(timer));
  }

  // Answers /healthz, the sign-in routes, and everything a visitor without a session
  // may not see. Returns true when it answered; false lets server.js carry on.
  // It may rewrite url.pathname (an embed address with a pass), so call it before
  // the path is read from `url`.
  async function handle(req, res, url) {
    const p = url.pathname;
    const reading = req.method === 'GET' || req.method === 'HEAD';
    const pw = password();
    const session = pw ? sessionsOf(req, pw)[0] : null;
    if (session) noteUse(session, req);

    const em = reading ? splitEmbed(p) : null;
    const passed = Boolean(em && (pw ? em.pass && passOpens(em, req, pw) : em.key && safeEqual(em.key[1], openKey())));
    // Browsers then keep other sites from pulling a picture or a script from here into a
    // page of theirs. Embedded files count as another site, so what they load goes without.
    if (!passed) res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    if (p === '/api/events') endStreamWith(session, pw, res);
    else whileBusy(res);

    if (p === '/healthz') {
      if (!reading) throw new HttpError(405, 'Method not allowed');
      send(res, 200, req.method === 'HEAD' ? '' : 'ok\n', { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return true;
    }
    if (p === '/login' || p === '/login.html') {
      if (req.method === 'POST' && p === '/login') { await signIn(req, res); return true; }
      if (!reading) throw new HttpError(405, 'Method not allowed');
      if (!pw) redirect(res, 302, '/');
      else if (p === '/login.html') redirect(res, 302, `/login${url.search}`);
      else await sendLoginPage(req, res, url, pw);
      return true;
    }
    if (p === '/login/status') {
      if (!reading) throw new HttpError(405, 'Method not allowed');
      guardApi(req);
      sendPlainJson(res, 200, { password: Boolean(pw), signedIn: !pw || Boolean(session) });
      return true;
    }
    if (p === '/logout') {
      if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed');
      signOut(req, res);
      return true;
    }

    if (em && (em.pass || em.key)) { // from here on, the address without its pass or key
      url.pathname = `/embed/${em.address}`;
      req.url = url.pathname + url.search;
    }
    if (passed) return false;
    // With a fresh pass or the key; also when the one in the address is no good any more.
    if (em && em.html && (!pw || session)) {
      redirect(res, 302, (pw ? passAddress(em, session, pw) : `/embed/~o${openKey()}/${em.address}`) + url.search);
      return true;
    }
    if (!pw) return false;
    if (session) {
      // Using the app renews a session that is past its half-life.
      if (session.until - Date.now() < SESSION_MS / 2) res.setHeader('Set-Cookie', sessionCookie(req, pw, session.id));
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
  const everywhere = (h) => h === '0.0.0.0' || h === '::';
  function url() {
    const name = everywhere(opts.host) ? '127.0.0.1' : net.isIPv6(opts.host) ? `[${opts.host}]` : opts.host;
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
    if (inContainer && open) {
      lines.push('  It runs in a container: open the address you published it at', '  (http://localhost:4747/ with the compose file that comes with it).');
    } else if (inContainer) {
      lines.push('  It runs in a container and listens only inside it: open the address of what', '  passes visitors on to it, such as Tailscale (see docs/tailscale.md).');
    } else if (!open) {
      lines.push('  Open to: this computer only. (For your phone, see docs/tailscale.md.)');
    } else if (everywhere(opts.host)) {
      lines.push('  Open to: every device that can reach this computer on the network.', ...networkAddresses().map((a) => `    ${a}`));
    } else {
      lines.push(`  Open to: every device that can reach ${opts.host}.`);
    }
    if (pw && pw.broken) lines.push('  Password: the saved one cannot be read. Nobody can sign in until you run:', `    ${SET_PASSWORD}`);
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
        `    ${SET_PASSWORD}`,
      );
    }
    lines.push(...opts.notes.map((note) => `  ${note}`), '  Press Ctrl+C to stop.', '');
    return lines.join('\n');
  }

  // ---------- stopping ----------
  // Stop cleanly on SIGTERM (docker stop) and Ctrl+C: take no new requests, let the
  // ones under way finish their writes, then leave. Without this a container's
  // first process ignores SIGTERM and Docker kills it after ten seconds.
  let busy = 0;
  let stopping = null; // once we are: what to do when nothing is under way any more
  const done = () => { busy -= 1; if (stopping && busy <= 0) stopping(); };
  // An answer is under way until it is sent. (An open event stream is not work.)
  function whileBusy(res) {
    busy += 1;
    res.once('close', done);
  }
  // And a request until its work is done, also when the visitor is gone by then: what a
  // phone sent just before it lost the connection is still being saved.
  function track(work) {
    busy += 1;
    work.then(done, done);
  }
  function stopGracefully(server) {
    const leave = () => { server.closeAllConnections?.(); process.exit(0); };
    const stop = () => {
      if (stopping) return leave();
      stopping = leave;
      server.close();
      server.closeIdleConnections?.();
      if (busy <= 0) return leave();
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
          if (ch === '\u007f' || ch === '\b') text = [...text].slice(0, -1).join('');
          else if (ch >= ' ') text += ch;
        }
      };
      stdin.on('data', onData);
    });
  }

  // Anything else in the file is kept; one that cannot be read is written anew.
  function savePassword(value) {
    let file = null;
    try { file = JSON.parse(fs.readFileSync(SERVER_FILE, 'utf8')); } catch { /* none yet, or damaged */ }
    writePrivate(SERVER_FILE, `${JSON.stringify({ ...(file && typeof file === 'object' && !Array.isArray(file) ? file : {}), password: value }, null, 2)}\n`);
  }
  const WINS = '  Note: NOTES_PASSWORD is set here, and it wins over the saved password.';

  async function setPassword() {
    const typed = process.stdin.isTTY;
    const first = asTyped(await ask('  New password for Canvas Notes: '));
    if (first.length < MIN_PASSWORD) throw new Error(`Use at least ${MIN_PASSWORD} characters. Nothing was changed.`);
    if (first.length > MAX_PASSWORD) throw new Error('That is too long. Nothing was changed.');
    if (typed && asTyped(await ask('  Type it again: ')) !== first) throw new Error('Those two did not match. Nothing was changed.');
    const salt = crypto.randomBytes(16);
    const hash = await scrypt(first, salt, SCRYPT);
    savePassword({ algo: 'scrypt', ...SCRYPT, salt: salt.toString('hex'), hash: hash.toString('hex') });
    console.log(`  Password saved (as a salted hash) in ${SERVER_FILE}`);
    console.log('  A running Canvas Notes picks it up within a few seconds. Everyone signs in again.');
    if (env.NOTES_PASSWORD) console.log(WINS);
  }
  // Writes "no password" rather than removing the file: a running server takes a file that
  // is gone for a mishap, and keeps asking.
  function clearPassword() {
    savePassword(null);
    console.log('  The saved password is removed. A running Canvas Notes stops asking for it within');
    console.log('  a few seconds, and then everyone who can reach it can open the notes.');
    if (env.NOTES_PASSWORD) console.log(WINS);
  }

  // Runs --set-password or --clear-password instead of the server. True if it did.
  function runCommand() {
    if (!opts.setPassword && !opts.clearPassword) return false;
    (opts.clearPassword ? Promise.resolve().then(clearPassword) : setPassword()).then(
      () => process.exit(0),
      (err) => { console.error(`  ${err.message}`); process.exit(1); },
    );
    return true;
  }

  return {
    host: opts.host, strictPort: opts.strictPort, guardHost, guardApi, handle, track, banner, url,
    stopGracefully, runCommand,
  };
};
module.exports.HELP = HELP;

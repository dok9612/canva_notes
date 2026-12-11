// Signing out, and signing in again when the session ends while the app is open: the person
// goes to the sign-in page and comes back to the page they were on, with what was not saved
// yet. Without a password, nothing of this shows.
//
// api.js needs this module, and the parts of the app below need api.js. So it loads them only
// when something happens; by then they are there.
const app = async () => {
  const parts = await Promise.all([import('./core.js'), import('./save.js'), import('./editor.js')]);
  return Object.assign({}, ...parts);
};

const tabs = new BroadcastChannel('canvas-notes-session');

async function ask(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  return { ok: res.ok, status: res.status, data: await res.json().catch(() => ({})) };
}

// ---------- text that could not be saved ----------
// It waits in this tab's own storage, which the browser clears when the tab is closed: the
// notes should not stay behind on a device that may not open them any more.
const KEPT = 'canvas-notes-unsaved';

function kept() {
  try { return JSON.parse(sessionStorage.getItem(KEPT)) || []; } catch { return []; }
}

/** Save what was kept. This runs before the app starts, so the page opens with it in place. */
async function bringBack() {
  const texts = kept();
  if (!texts.length) return;
  const waiting = [];
  const news = [];
  for (const text of texts) {
    try { news.push(await putBack(text)); } catch { waiting.push(text); }
  }
  if (waiting.length) news.push('What you wrote before you signed in is not saved yet. Reload this page to try again.');
  sessionStorage.setItem(KEPT, JSON.stringify(waiting));
  const message = news.filter(Boolean).join(' ');
  if (message) (await import('./core.js')).toast(message);
}

// Returns what the person has to know about it, if anything.
async function putBack({ name, base, content }) {
  const address = `/api/page?name=${encodeURIComponent(name)}`;
  const now = await ask('GET', address);
  if (now.data.content === content) return ''; // it was saved after all, only the answer was lost
  if (now.data.content === base) {
    const saved = await ask('PUT', address, { content, baseRev: now.data.rev });
    if (saved.ok) return '';
    if (saved.status !== 409) throw new Error('not saved');
  } else if (!now.ok && now.status !== 404) {
    throw new Error('not saved');
  }
  // Somebody changed the page: both texts stay, side by side. Or deleted it: then it is back.
  const path = name.split('/');
  const title = path.pop() + (now.ok ? ' (your changes)' : '');
  const make = (folder) => ask('POST', '/api/page', { name: title, folder, after: name, content });
  let made = await make(path.join('/'));
  if (made.status === 404) made = await make(''); // its folder is gone too
  if (!made.ok) throw new Error('not saved');
  if (made.data.name === name) return '';
  return `“${name}” was ${now.ok ? 'changed' : 'deleted'} somewhere else meanwhile. What you wrote is in “${made.data.name}”.`;
}

// ---------- when the session ends ----------
let leaving = null;
/** Call this when the server answers 401: it wants the password again. */
export function sessionEnded() {
  leaving ||= leave().catch(() => { leaving = null; });
}

async function leave() {
  const { state, toast, save, pageText, commitEditing } = await app();
  commitEditing();
  await save(); // also waits for a save that is on its way
  commitEditing();
  if (state.dirty && state.current) {
    const text = { name: state.current, base: state.saved, content: pageText() };
    try {
      sessionStorage.setItem(KEPT, JSON.stringify([...kept(), text]));
    } catch {
      // Too much to keep, or the browser does not allow it. So this page stays: it saves by
      // itself once the person has signed in somewhere else.
      toast('Sign in again, in another tab, to save your last changes.', { label: 'Sign in', run: () => window.open('/login') });
      throw new Error('not kept');
    }
    state.dirty = false;
  }
  location.replace(`/login?next=${encodeURIComponent(location.pathname + location.search)}${location.hash}`);
}

// ---------- signing out ----------
async function signOut(button, note) {
  button.disabled = true;
  note.textContent = '';
  try {
    const { state, save, commitEditing } = await app();
    commitEditing();
    await save(); // once signed out, nothing can be saved
    if (state.dirty) throw new Error('Your last changes are not saved yet. Try again in a moment.');
    leaving = true; // a call that fails from here on is no news
    const { ok } = await ask('POST', '/logout', {}).catch(() => ({}));
    if (!ok) throw new Error('Could not sign out. Is Canvas Notes still running?');
    tabs.postMessage('signed out');
    location.replace('/login');
  } catch (err) {
    leaving = null;
    note.textContent = err.message;
    button.disabled = false;
  }
}

/** A button in the Settings dialog, across from Done. */
function offerSignOut() {
  const row = document.querySelector('#settings .dialog-actions');
  if (!row || document.getElementById('sign-out')) return;
  const button = document.createElement('button');
  button.type = 'button'; // it must not close the dialog
  button.id = 'sign-out';
  button.className = 'btn';
  button.textContent = 'Sign out';
  const note = document.createElement('small');
  note.setAttribute('role', 'status');
  Object.assign(note.style, { flex: '1', alignSelf: 'center', padding: '0 12px', color: 'var(--danger)' });
  button.addEventListener('click', () => signOut(button, note));
  row.prepend(button, note);
}

async function look() {
  const { data } = await ask('GET', '/login/status').catch(() => ({ data: {} }));
  if (data.password) offerSignOut();
  if (data.signedIn === false) sessionEnded();
}

tabs.addEventListener('message', sessionEnded); // signed out in another tab
// The Back button can show a page as it was when it was left, also after signing out.
window.addEventListener('pageshow', (e) => { if (e.persisted) look(); });
look();
await bringBack();

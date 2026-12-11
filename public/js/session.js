// Signing out, and signing in again when the session ends while the app is open: the person
// goes to the sign-in page and comes back to the page they were on. What the server did not
// take any more is in this browser by then: save.js keeps it, and goes on with it after the
// sign-in. Without a password, nothing of this shows.
//
// api.js needs this module, and the parts of the app below need api.js. So it loads them only
// when something happens; by then they are there.
const app = async () => ({ ...await import('./core.js'), ...await import('./save.js') });

const tabs = new BroadcastChannel('canvas-notes-session');

async function ask(method, url) {
  const isChange = method !== 'GET';
  const res = await fetch(url, {
    method,
    headers: isChange ? { 'Content-Type': 'application/json' } : {},
    body: isChange ? '{}' : undefined,
    signal: AbortSignal.timeout(10000),
  });
  return { ok: res.ok, data: await res.json().catch(() => ({})) };
}

// ---------- when the session ends ----------
let leaving = null;
/** Call this when the server answers 401: it wants the password again. */
export function sessionEnded() {
  leaving ||= leave().catch(() => { leaving = null; });
}

async function leave() {
  const { state, toast, save, openDraft } = await app();
  await save(); // the server says no, but from then on there is a copy
  if (state.dirty && !openDraft?.()?.kept) {
    // The browser has no room for one, or does not allow it. So this page stays: it saves by
    // itself once the person has signed in somewhere else.
    toast('Sign in again, in another tab, to save your last changes.', { label: 'Sign in', run: () => window.open('/login') });
    throw new Error('not kept');
  }
  location.replace(`/login?next=${encodeURIComponent(location.pathname + location.search)}${location.hash}`);
}

// ---------- signing out ----------
async function signOut(button, note) {
  button.disabled = true;
  note.textContent = '';
  try {
    const { state, save } = await app();
    await save(); // once signed out, nothing can be saved
    if (state.dirty) throw new Error('Your last changes are not saved yet. Try again in a moment.');
    leaving = true; // a call that fails from here on is no news
    const { ok } = await ask('POST', '/logout').catch(() => ({}));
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

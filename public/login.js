// The sign-in page. It works without this script too (the form posts the plain
// way); the script keeps you on the page for a wrong password and brings you back
// to the page you were on, including its #/page/… part.

const $ = (id) => document.getElementById(id);
const form = $('sign-in');
const field = $('password');
const error = $('error');
const button = $('submit');

const post = (url, body) => fetch(url, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});
const status = () => fetch('/login/status').then((res) => res.json());

function showError(text) {
  error.textContent = text;
  error.hidden = !text;
  field.setAttribute('aria-invalid', text ? 'true' : 'false');
}

// The address to open after signing in: only a path on this site.
function nextPage() {
  const next = form.elements.next.value;
  return (/^\/(?![/\\])/.test(next) ? next : '/') + location.hash;
}

$('show-row').hidden = false;
$('show').addEventListener('change', (e) => {
  field.type = e.target.checked ? 'text' : 'password';
});
field.addEventListener('input', () => showError(''));
$('open').href = nextPage();

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!field.value) { showError('Enter the password.'); field.focus(); return; }
  button.disabled = true;
  showError('');
  try {
    const res = await post('/login', { password: field.value, next: form.elements.next.value });
    const data = await res.json().catch(() => ({}));
    // Without the cookie the notes would only send the person back here.
    if (res.ok && (await status()).signedIn) { location.replace(nextPage()); return; }
    showError(res.ok ? 'The password is right, but this browser did not keep the sign-in. Allow cookies for this address, then try again.'
      : data.error || 'Could not sign in. Try again.');
    field.select();
  } catch {
    showError('Cannot reach Canvas Notes. Is it still running?');
  }
  button.disabled = false;
  field.focus();
});

$('sign-out').addEventListener('submit', async (e) => {
  e.preventDefault();
  await post('/logout', {}).catch(() => {});
  location.replace('/login');
});

// Already signed in (or no password at all)? Say so instead of asking again.
status().then((now) => {
  if (!now.password) { location.replace('/'); return; }
  if (!now.signedIn) return;
  form.hidden = true;
  $('signed-in').hidden = false;
}).catch(() => {});

// Signed in meanwhile, in another tab? Then go on from here too.
window.addEventListener('focus', () => {
  if (!form.hidden) status().then((now) => { if (now.signedIn) location.replace(nextPage()); }).catch(() => {});
});

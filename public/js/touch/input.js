// What the other parts in this folder share: whether a finger is in use, and small pieces
// of interface.

const root = document.documentElement;

// ---------- finger or mouse ----------
// A finger cannot hover, and its tap has to be both "show me what I can do with this" and
// "do it". So boxes act differently under a finger: css/mobile.css goes by the class "touch".
// What was used last counts, because a tablet can have a trackpad too. (A pen is a finger.)
let finger = matchMedia('(pointer: coarse)').matches;
root.classList.toggle('touch', finger);

export const usingFinger = () => finger;

function notice(e) {
  const next = e.pointerType !== 'mouse';
  if (next === finger || !e.isTrusted) return; // (a script can press things too)
  finger = next;
  root.classList.toggle('touch', finger);
}
window.addEventListener('pointerdown', notice, true);
window.addEventListener('pointermove', notice, { capture: true, passive: true });

// ---------- small pieces ----------
/** A button with a drawing on it. `shape` is the path of a 24 by 24 icon, drawn as lines. */
export function iconButton(className, label, shape) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.setAttribute('aria-label', label);
  button.innerHTML = `<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="${shape}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  return button;
}

/** A button with a word on it. */
export function textButton(className, label) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = label;
  return button;
}

/** Call `close` when the person wants out: Escape, or the back gesture on Android. Returns a
 *  function that stops listening. */
export function onWayOut(close) {
  if ('CloseWatcher' in window) {
    const watcher = new CloseWatcher();
    watcher.onclose = close;
    return () => watcher.destroy();
  }
  const onKey = (e) => {
    // Whatever is open on top of it goes first.
    if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('dialog[open], :popover-open')) close();
  };
  document.addEventListener('keydown', onKey);
  return () => document.removeEventListener('keydown', onKey);
}

/** Remember something small in this browser, or look it up. */
export const memory = {
  get(key) { try { return localStorage.getItem(`canvas-notes:${key}`); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(`canvas-notes:${key}`, value); } catch { /* private mode */ } },
};

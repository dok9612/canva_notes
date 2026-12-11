// Picking up changes made somewhere else: another device, Finder, Obsidian, another editor.
import { emit, state } from './core.js';
import { api } from './api.js';
import { refreshPages, route } from './pages.js';
import { showBoxes } from './boxes.js';
import { parsePage } from './format.js';
import { savesDone } from './save.js';

let externalTimer;
export function onExternalChange() {
  clearTimeout(externalTimer);
  externalTimer = setTimeout(async () => {
    try {
      await refreshPages();
      const name = state.current;
      if (!name) { if (state.pages.length) route(); return; }
      if (!state.pages.includes(name)) {
        state.current = null;
        state.dirty = false;
        history.replaceState(null, '', '#');
        route();
        return;
      }
      if (state.dirty || state.editing || state.busy) return;
      await savesDone();
      const { content, rev } = await api.page(name);
      if (state.current !== name || state.dirty || state.editing || state.busy) return;
      if (content !== state.saved) {
        // Only what differs is redrawn, so the view stays put and embeds keep running.
        state.saved = content;
        state.rev = rev;
        showBoxes(parsePage(content));
        emit('external');
      }
    } catch { /* the server is away; saving will report it */ }
  }, 300);
}

/** Start listening. Returns a function to call once the first page is on screen. */
export function listenForChanges() {
  // Listen before the first load, then resync once loaded, so a change made
  // in between is not missed. "open" also fires on reconnect (after sleep).
  let ready = false;
  const events = new EventSource('/api/events');
  const resync = () => { if (ready) onExternalChange(); };
  events.addEventListener('change', resync);
  events.addEventListener('open', resync);
  window.addEventListener('focus', resync);
  return () => { ready = true; onExternalChange(); };
}

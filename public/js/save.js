// Saving the open page: shortly after the last change, and at once when the person leaves.
import { state, statusEl, toast } from './core.js';
import { api } from './api.js';
import { serializeBoxes } from './format.js';
import { commitEditing } from './editor.js';

let saveTimer;
let saveChain = Promise.resolve();

/** The open page as it would be saved now. */
export const pageText = () => serializeBoxes([...state.boxes.values()].map((r) => r.box));

/** Resolves when no save is on its way to the server. */
export const savesDone = () => saveChain;

export function markDirty() {
  state.dirty = true;
  statusEl.textContent = 'Saving…';
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 500);
}

export function save(keepalive = false) {
  clearTimeout(saveTimer);
  if (!state.dirty || !state.current) return saveChain;
  const name = state.current;
  const content = pageText();
  state.dirty = false;
  saveChain = saveChain.then(() => api.save(name, content, { keepalive: keepalive && content.length < 30000 })).then(() => {
    if (state.current === name) state.saved = content;
    if (!state.dirty) statusEl.textContent = 'Saved';
  }).catch((err) => {
    if (state.current === name) {
      state.dirty = true;
      statusEl.textContent = 'Not saved';
      clearTimeout(saveTimer);
      saveTimer = setTimeout(save, 3000);
    }
    toast(`Could not save: ${err.message}`);
  });
  return saveChain;
}

// A phone may stop the page right after it is hidden: let the request outlive it.
document.addEventListener('visibilitychange', () => { if (document.hidden) save(true); });
window.addEventListener('pagehide', () => { commitEditing(); save(true); });

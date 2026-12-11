// Canvas Notes: puts the parts together and opens the first page. Each part is a module
// of its own; core.js holds what they share, and how they hear about each other.
import { toast } from './core.js';
import { api } from './api.js';
import { initSanitizer } from './md.js';
import { applySettings } from './settings.js';
import { refreshPages, route } from './pages.js';
import { listenForChanges } from './sync.js';
import './session.js';
import './zoom.js';
import './files.js';
// Features that plug into the canvas by themselves.
import './groups.js';
import './select.js';
import './history.js';
import './snap.js';
import './box-style.js';
import './touch.js';
import './transfer.js';

async function start() {
  try {
    const ready = listenForChanges();
    await initSanitizer();
    try { applySettings(await api.settings()); } catch { /* keep the theme the page was served with */ }
    await refreshPages();
    await route();
    ready();
  } catch (err) {
    toast(err.message);
  }
}
start();

// Taking notes out: a .zip or .md made by the server, as a download or as a file for the
// system's share sheet. `what` is {} for everything, { page }, { page, format: 'md' } or
// { folder }.
import { state } from './core.js';
import { commitEditing } from './editor.js';
import { save } from './save.js';

const address = (what) => `/api/export?${new URLSearchParams(what)}`;

/** Ask the server for an export: the answer and the file's name, or an error in plain words. */
async function request(what, signal) {
  // The server exports what it has on disk, so that has to be what is on screen.
  commitEditing();
  await save();
  if (state.dirty) throw new Error('The latest changes to this page could not be saved, so they would be missing. Check that the notes server is running, then try again.');
  let res;
  try { res = await fetch(address(what), { signal }); } catch { throw new Error('Cannot reach the notes server. Is it still running?'); }
  if (!res.ok) {
    const { error } = await res.json().catch(() => ({}));
    throw new Error((error || `The export did not work (error ${res.status}).`) + (res.status === 401 ? ' Reload the page to do so.' : ''));
  }
  const [, name] = /filename\*=UTF-8''([^;]+)/i.exec(res.headers.get('Content-Disposition')) || [];
  return { res, name: name ? decodeURIComponent(name) : 'notes.zip' };
}

/** Download an export. Resolves to the file's name once the browser has taken over. */
export async function download(what) {
  // This request only finds out whether it works and what the file is called; it is hung
  // up on right away. The browser's own download then starts afresh, so a large export is
  // never held in memory and is listed among the downloads from the start.
  const enough = new AbortController();
  const { name } = await request(what, enough.signal);
  enough.abort();
  const link = document.createElement('a');
  link.href = address(what);
  link.download = name;
  link.click();
  return name;
}

/** An export as a file in memory, which is what sharing takes. */
export async function exportFile(what) {
  const { res, name } = await request(what);
  let data;
  try { data = await res.blob(); } catch { throw new Error('The export broke off halfway. Try again.'); }
  return new File([data], name, { type: 'application/zip' });
}

/** Whether this browser can hand a .zip to the system's share sheet (phones, mostly). */
export function canShareZip() {
  try { return navigator.canShare({ files: [new File(['x'], 'notes.zip', { type: 'application/zip' })] }); } catch { return false; }
}

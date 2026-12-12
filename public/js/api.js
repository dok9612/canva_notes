// Thin client for the notes server: one method per route.
import { sessionEnded } from './session.js';

// Long enough for a big page on a slow link, short enough that a dead connection
// (a laptop that slept, a phone that left the Wi-Fi) is noticed and retried.
const TIMEOUT = 25000;

async function call(method, url, body, init = {}) {
  // Past the browser's cache. There a request that hangs on a dead connection (the laptop slept)
  // holds up the next one to the same address, for 20 seconds in Chrome.
  const opts = { method, headers: {}, cache: 'no-store', ...init };
  let timer;
  if (body instanceof Blob) {
    // An upload takes as long as it needs.
    opts.body = body;
    opts.headers['Content-Type'] = 'application/octet-stream';
  } else {
    if (body !== undefined) {
      opts.body = JSON.stringify(body);
      opts.headers['Content-Type'] = 'application/json';
    }
    if (!opts.keepalive) {
      const abort = new AbortController();
      opts.signal = abort.signal;
      timer = setTimeout(() => abort.abort(), TIMEOUT);
    }
  }
  let res;
  let data;
  try {
    res = await fetch(url, opts);
    data = await res.json().catch((err) => { if (err.name === 'AbortError') throw err; return {}; });
  } catch {
    const err = new Error('Cannot reach the notes server. Is it still running?');
    err.offline = true;
    throw err;
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    if (res.status === 401) sessionEnded();
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    // A proxy in front of a server that is down answers 502, 503 or 504.
    err.offline = res.status >= 502 && res.status <= 504;
    throw err;
  }
  return data;
}

const q = (name) => `name=${encodeURIComponent(name)}`;

export const api = {
  // Pages. A page id is its path in the notes folder without ".md": "DSA/Binary Search".
  tree: () => call('GET', '/api/pages'),
  pages: () => call('GET', '/api/pages'),
  page: (id) => call('GET', `/api/page?${q(id)}`),
  /** `baseRev` is the version the edits were made on: the server answers 409 if the file changed since. */
  save: (id, content, { baseRev, keepalive = false } = {}) =>
    call('PUT', `/api/page?${q(id)}`, { content, baseRev: baseRev || undefined }, { keepalive }),
  create: (name, after, content, folder) =>
    call('POST', '/api/page', { name, folder: folder || undefined, after: after || undefined, content }),
  rename: (from, to) => call('POST', '/api/page/rename', { from, to }),
  move: (id, folder, index) => call('POST', '/api/page/move', { name: id, folder, index }),
  duplicate: (id) => call('POST', '/api/page/duplicate', { name: id }),
  remove: (id) => call('DELETE', `/api/page?${q(id)}`),
  /** `order` lists the children of `parent` ("" is the top level); a folder is written "Name/". */
  order: (order, parent = '') => call('PUT', '/api/order', { parent, order }),

  // Folders
  createFolder: (name, parent = '') => call('POST', '/api/folder', { name, parent }),
  /** Also moves it: `to` is the whole new id. `index` is its place among what is in that folder. */
  renameFolder: (from, to, index) => call('POST', '/api/folder/rename', { from, to, index }),
  removeFolder: (id) => call('DELETE', `/api/folder?${q(id)}`),

  // Trash
  trash: () => call('GET', '/api/trash'),
  restore: (id) => call('POST', '/api/trash/restore', { id }),
  purge: (id) => call('DELETE', `/api/trash?id=${encodeURIComponent(id)}`),
  emptyTrash: () => call('DELETE', '/api/trash'),

  search: (text, limit = 50) => call('GET', `/api/search?q=${encodeURIComponent(text)}&limit=${limit}`),

  upload: (file) => call('POST', `/api/asset?${q(file.name || 'pasted')}`, file),
  settings: () => call('GET', '/api/settings'),
  saveSettings: (patch) => call('PUT', '/api/settings', patch),
};

// Saving has to know when this window gives pages another id or deletes them, so that no
// save goes to the old one: fn({ kind: 'page' or 'folder', id }, answer) for each such request.
export const moves = [];
for (const [method, kind] of [['rename', 'page'], ['move', 'page'], ['remove', 'page'], ['renameFolder', 'folder'], ['removeFolder', 'folder']]) {
  const send = api[method];
  api[method] = (id, ...rest) => {
    const answer = send(id, ...rest);
    for (const fn of moves) fn({ kind, id }, answer);
    return answer;
  };
}

export const fileUrl = (rel) => `/files/${rel.split('/').map(encodeURIComponent).join('/')}`;
// A frame shows files of the notes only: ".." may not lead out of them, to the app's own addresses.
export const embedUrl = (rel) => `/embed/${rel.split('/')
  .reduce((way, part) => (part === '..' ? way.slice(0, -1) : [...way, encodeURIComponent(part)]), []).join('/')}`;

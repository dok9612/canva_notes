// Bringing notes in: sends files to the server one after another, and puts what came of it
// into plain words. No ties to the page, so tests can load it in Node.

// Types as well as endings, because phones go by the type.
export const ACCEPT = '.zip,.md,.markdown,.txt,application/zip,text/markdown,text/plain';
const MAX_SIZE = 4 * 1024 ** 3; // the most the server takes at once

export const isZip = (file) => /\.zip$/i.test(file.name);
const isNote = (file) => /\.(md|markdown|txt)$/i.test(file.name);

/** Why a file cannot be imported and what to do about it, or '' if it can. */
export function refusal(file) {
  if (isZip(file) || isNote(file)) {
    return file.size > MAX_SIZE ? 'It is over 4 GB, the most one import can take. Split it into smaller .zip files.' : '';
  }
  const folder = !/\.[^.\s]+$/.test(file.name); // a dropped folder is a file without an ending
  return `Only .zip, .md, .markdown and .txt files can be imported. ${folder
    ? 'If this is a folder, make a .zip of it first (on a Mac: right-click it, then Compress).'
    : 'Pictures and other files go straight onto a page: drop them there.'}`;
}

// ---------- sending ----------
/** The server says what is wrong; this adds what to do, where its sentence does not. */
export function advice(status, problem) {
  if (status === 401) return ' Reload the page to do so.'; // "Please sign in."
  if (/\b(Split|Make|Unzip) it\b/.test(problem)) return '';
  if (status === 413) {
    return /” in this zip/.test(problem)
      ? ' Leave that file out of the .zip, then try once more.'
      : ' Split it into smaller files and import them one by one.';
  }
  if (/names .*too long/.test(problem)) return ' Shorten them and make the .zip again.';
  return /damaged|look like a zip|the zip says|unsafe path|split archive/.test(problem)
    ? ' Make or download the .zip again, then try once more.' : '';
}

/** Upload one file. Uses XMLHttpRequest, since fetch cannot tell how far an upload is. */
function send(file, { folder, conflict, signal }, { onProgress, onSent }) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/import?${new URLSearchParams({ name: file.name, folder, conflict })}`);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.responseType = 'json';
    const stop = () => xhr.abort();
    signal?.addEventListener('abort', stop, { once: true });
    xhr.upload.addEventListener('progress', (e) => onProgress(e.loaded));
    // With the whole file in hand the server finishes the job by itself: too late to stop.
    xhr.upload.addEventListener('load', () => { signal?.removeEventListener('abort', stop); onSent(); });
    xhr.addEventListener('load', () => {
      if (xhr.status === 200 && xhr.response) { resolve(xhr.response); return; }
      const problem = xhr.response?.error || `The notes server could not take it (error ${xhr.status}).`;
      reject(new Error(problem + advice(xhr.status, problem)));
    });
    xhr.addEventListener('error', () => {
      const err = new Error('The connection to the notes server broke off. Check that it is still running, then try again.');
      err.offline = true;
      reject(err);
    });
    xhr.addEventListener('abort', () => reject(new DOMException('Stopped', 'AbortError')));
    xhr.send(file);
  });
}

async function checkReadable(file) {
  try { await file.slice(0, 1).arrayBuffer(); } catch {
    throw new Error('It cannot be read. If it is a folder, make a .zip of it first; if it was moved or changed, choose it again.');
  }
}

const LISTS = ['pages', 'folders', 'renamed', 'replaced', 'skipped', 'unchanged', 'warnings'];

/**
 * Import files into `folder` ("" is the top level). A taken name is handled as `conflict`
 * says: 'rename' (keep both), 'skip' or 'replace'. Stopping through `signal` leaves out the
 * file that is being sent and those after it; what is in stays in.
 * `onStep` hears { file, index, count, sent, total, adding }: bytes sent so far, and whether
 * the server is now working on the file.
 * Resolves to the server's answers put together, plus `failed`, `unsent` and `stopped`.
 */
export async function importFiles(files, { folder = '', conflict = 'rename', signal = null, onStep = () => {} } = {}) {
  const result = { assets: 0, failed: [], unsent: [], stopped: false, ...Object.fromEntries(LISTS.map((key) => [key, []])) };
  const total = files.reduce((sum, file) => sum + file.size, 0);
  let before = 0;
  for (const [index, file] of files.entries()) {
    const step = (sent, adding = false) => onStep({ file, index, count: files.length, sent: before + sent, total, adding });
    try {
      signal?.throwIfAborted();
      const refused = refusal(file);
      if (refused) throw new Error(refused);
      step(0);
      await checkReadable(file);
      const answer = await send(file, { folder, conflict, signal }, {
        onProgress: (sent) => step(Math.min(sent, file.size)),
        onSent: () => step(file.size, true),
      });
      result.assets += answer.assets || 0;
      for (const key of LISTS) result[key].push(...(answer[key] || []));
    } catch (err) {
      result.stopped = err.name === 'AbortError';
      if (!result.stopped) result.failed.push({ name: file.name, problem: err.message });
      if (result.stopped || err.offline) {
        result.unsent = files.slice(result.stopped ? index : index + 1).map((f) => f.name);
        break;
      }
    }
    before += file.size;
  }
  // Two files can bring in pages of one folder; a warning can come with each of them.
  for (const key of ['pages', 'folders', 'warnings']) result[key] = [...new Set(result[key])];
  return result;
}

// ---------- in plain words ----------
const and = new Intl.ListFormat('en-GB', { type: 'conjunction' });
const count = (n, word) => `${n.toLocaleString('en')} ${word}${n === 1 ? '' : 's'}`;
const quoted = (name) => `“${name}”`;
/** A page or folder id as people read it: "DSA / Binary Search". */
export const shown = (id) => id.split('/').join(' / ');
const short = (list) => and.format(list.length > 6 ? [...list.slice(0, 5), `${list.length - 5} more`] : list);
const names = (ids) => short(ids.map((id) => quoted(shown(id))));

/** What an import did, as a few sentences. What failed is told apart, see `failed`. */
export function describe({ pages, folders, assets, renamed, replaced, skipped, unchanged, warnings, unsent, stopped }) {
  const added = pages.filter((id) => !replaced.includes(id));
  const passed = skipped.filter((id) => !unchanged.includes(id));
  const taken = (n) => (n === 1 ? 'the name was taken' : 'their names were taken');
  const were = (n) => `${count(n, 'page')} ${n === 1 ? 'was' : 'were'}`;

  const things = [];
  if (added.length === 1) things.push(`the page ${quoted(shown(added[0]))}`);
  else if (added.length) things.push(count(added.length, 'page'));
  if (folders.length) things.push(count(folders.length, 'folder'));
  if (assets) things.push(count(assets, 'file'));

  const said = [];
  if (stopped) said.push('Stopped.');
  if (things.length) said.push(`Added ${and.format(things)}.`);
  if (replaced.length) {
    said.push(`Replaced ${count(replaced.length, 'page')}: ${names(replaced)}.`,
      replaced.length === 1 ? 'The old one is in the trash.' : 'The old ones are in the trash.');
  }
  if (!things.length && !replaced.length) said.push('Nothing was added.');
  // Most new names are for a name that was taken; some held characters that a page name cannot have.
  const badName = ({ reason }) => reason === 'not allowed';
  for (const [list, why] of [
    [renamed.filter((r) => !badName(r)), taken],
    [renamed.filter(badName), (n) => `${n === 1 ? 'its name' : 'their names'} held something a page name cannot have`],
  ]) {
    const pairs = list.map(({ from, to }) => `${quoted(shown(from))} is now ${quoted(to.split('/').pop())}`);
    if (list.length) said.push(`${were(list.length)} renamed because ${why(list.length)}: ${short(pairs)}.`);
  }
  if (passed.length) said.push(`${were(passed.length)} skipped because ${taken(passed.length)}: ${names(passed)}.`);
  if (unchanged.length) said.push(`${were(unchanged.length)} already here, exactly the same: ${names(unchanged)}.`);
  if (assets && !pages.length && !skipped.length) said.push('There were no pages in it, so the files are in the assets folder but on no page yet.');
  said.push(...warnings);
  if (unsent.length) said.push(`${count(unsent.length, 'file')} ${unsent.length === 1 ? 'was' : 'were'} left out: ${short(unsent.map(quoted))}.`);
  return said.join(' ');
}

// Import and export: the dialog and its button, files dropped on the app, and the entries
// in the menus of pages and folders. The work itself is in export.js, import.js and print.js.
import { $, closeOnOutsideClick, state, toast } from './core.js';
import { addFiles, dropTakers } from './files.js';
import { clientToSurface } from './canvas.js';
import { commitEditing } from './editor.js';
import { save } from './save.js';
import { refreshPages, route } from './pages.js';
import { api } from './api.js';
import { canShareZip, download, exportFile } from './export.js';
import { ACCEPT, describe, importFiles, isZip, refusal, shown } from './import.js';
import { canPrint, printPage } from './print.js';

const CROSS = '<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="M5.5 5.5l9 9m0-9l-9 9" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';

const dialog = document.createElement('dialog');
dialog.id = 'transfer';
dialog.setAttribute('closedby', 'any');
dialog.setAttribute('aria-labelledby', 'transfer-title');
// Fixed text only. Names of pages and files are put in as text, further down.
dialog.innerHTML = `
  <h1 id="transfer-title"></h1>

  <section data-view="home">
    <h2>Export</h2>
    <div class="transfer-row" role="group" aria-labelledby="transfer-everything">
      <p><strong id="transfer-everything">Everything</strong>
        All pages, folders and files. Import the .zip here again, or unzip it and open the folder in Obsidian.</p>
      <div>
        <button type="button" class="btn" data-do="everything">Download .zip</button>
        <button type="button" class="btn" data-do="share">Share…</button>
      </div>
    </div>
    <div class="transfer-row" role="group" aria-labelledby="transfer-page" data-part="page">
      <p><strong id="transfer-page">This page</strong> <span data-part="page-name"></span></p>
      <div>
        <button type="button" class="btn" data-do="page">.zip with its files</button>
        <button type="button" class="btn" data-do="text">.md, text only</button>
        <button type="button" class="btn" data-do="print">Print or save as PDF</button>
      </div>
    </div>
    <div class="transfer-row" role="group" aria-labelledby="transfer-folder" data-part="folder">
      <p><strong id="transfer-folder">This folder</strong> <span data-part="folder-name"></span></p>
      <div><button type="button" class="btn" data-do="folder">Download .zip</button></div>
    </div>
    <h2>Import</h2>
    <div class="transfer-drop">
      <div><button type="button" class="btn" data-do="choose">Choose files…</button> <span class="with-mouse">or drop them here</span></div>
      <p>A .zip from Canvas Notes, a zipped Obsidian vault or other folder of Markdown files, or single .md and .txt files.</p>
    </div>
  </section>

  <form data-view="setup" hidden>
    <ul class="transfer-files" data-part="files" aria-label="Files to import"></ul>
    <button type="button" class="btn" data-do="choose">Add more…</button>
    <label class="transfer-where" data-part="where">Put the pages in <select name="folder"></select></label>
    <fieldset>
      <legend>If a page of the same name is already there</legend>
      <label><input type="radio" name="conflict" value="rename" checked>
        <span>Keep both <small>The new page gets a number, as in “Ideas 2”.</small></span></label>
      <label><input type="radio" name="conflict" value="skip">
        <span>Skip it <small>Your page stays and the new one is left out.</small></span></label>
      <label><input type="radio" name="conflict" value="replace">
        <span>Replace mine <small>The new page takes the place of yours, which goes to the trash.</small></span></label>
    </fieldset>
    <div class="transfer-actions">
      <button type="button" class="btn" data-do="attach">Attach to this page instead</button>
      <button type="button" class="btn" data-do="close">Cancel</button>
      <button class="btn primary" data-part="go"></button>
    </div>
  </form>

  <section data-view="progress" hidden>
    <div class="transfer-bar"><progress aria-labelledby="transfer-title"></progress> <span data-part="percent"></span></div>
    <div class="transfer-actions">
      <button type="button" class="btn" data-do="stop">Stop</button>
      <button type="button" class="btn primary" data-do="close">Hide</button>
    </div>
  </section>

  <section data-view="result" hidden>
    <p data-part="summary" tabindex="-1"></p>
    <ul class="transfer-failed" data-part="failed" aria-label="What could not be imported"></ul>
    <ul class="transfer-pages" data-part="pages" aria-label="New pages"></ul>
    <div class="transfer-actions">
      <button type="button" class="btn" data-do="more">Import more</button>
      <button type="button" class="btn primary" data-do="close">Done</button>
    </div>
  </section>

  <div class="transfer-foot dialog-actions">
    <p class="transfer-note" role="status" data-part="note"></p>
    <button type="button" class="btn primary" data-do="close">Done</button>
  </div>
  <input type="file" id="transfer-files" accept="${ACCEPT}" multiple hidden>`;
document.body.append(dialog);
closeOnOutsideClick(dialog);

const part = (name) => dialog.querySelector(`[data-part="${name}"]`);
const button = (name) => dialog.querySelector(`[data-do="${name}"]`);
const form = dialog.querySelector('form');
const picker = $('transfer-files');
const note = part('note');
const progress = dialog.querySelector('progress');

function make(tag, className, ...children) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  el.append(...children);
  return el;
}

/** One line about what is going on. Screen readers read it out; `kind` is 'problem' for
 *  what went wrong, or 'visually-hidden' for what anyone who sees the dialog knows. */
function say(text = '', kind = '') {
  note.textContent = text;
  note.className = `transfer-note ${kind}`;
}

function show(view, title) {
  dialog.dataset.shows = view;
  for (const el of dialog.querySelectorAll('[data-view]')) el.hidden = el.dataset.view !== view;
  $('transfer-title').textContent = title;
  dialog.scrollTop = 0;
  say();
}

const folderOf = (id) => id.split('/').slice(0, -1).join('/');
const pageHash = (id) => `#/page/${encodeURIComponent(id)}`;

// ---------- export ----------
let subject = null; // the page that "This page" means
let shareable = null; // a finished .zip that waits for one more press

function showHome(page) {
  subject = page;
  shareable = null;
  const folder = page ? folderOf(page) : '';
  show('home', 'Import and export');
  part('page').hidden = !page;
  part('folder').hidden = !folder;
  part('page-name').textContent = page ? page.split('/').pop() : '';
  part('folder-name').textContent = shown(folder);
  button('share').hidden = !canShareZip();
  button('print').hidden = !canPrint;
}

/** Open the dialog, for the open page or another one. */
export function openTransfer(page = state.current) {
  if (job) show('progress', 'Importing'); else showHome(page);
  if (!dialog.open) dialog.showModal();
}

let exporting = false;
/** One export at a time; the line at the bottom says how it goes. */
async function exportBy(run) {
  if (exporting) return;
  exporting = true;
  say('Preparing…');
  try { say(await run()); } catch (err) { say(err.message, 'problem'); } finally { exporting = false; }
}
const downloading = async (what) => `Downloading “${await download(what)}”.`;

async function share() {
  const waited = shareable;
  const file = waited || await exportFile({});
  shareable = null;
  try { await navigator.share({ files: [file] }); } catch (err) {
    // Sharing has to come right after a press, and making a large .zip takes too long for that.
    if (err.name === 'NotAllowedError' && !waited) {
      shareable = file;
      return 'The .zip is ready. Press Share once more to send it.';
    }
    if (err.name !== 'AbortError') throw new Error('It cannot be shared from here. Download it instead.');
  }
  return '';
}

// ---------- import: which files, and where to ----------
let chosen = [];
let attach = null; // puts dropped .zip files on the page after all

function size(bytes) {
  const [n, unit] = bytes >= 1e9 ? [bytes / 1e9, 'GB'] : bytes >= 1e6 ? [bytes / 1e6, 'MB'] : [Math.max(0.1, bytes / 1e3), 'KB'];
  return `${n.toLocaleString('en', { maximumFractionDigits: n < 10 ? 1 : 0 })} ${unit}`;
}

function listFiles() {
  part('files').replaceChildren(...chosen.map((file, i) => {
    const remove = make('button', 'icon-btn');
    remove.type = 'button';
    remove.title = 'Leave out';
    remove.setAttribute('aria-label', `Leave out ${file.name}`);
    remove.innerHTML = CROSS;
    remove.addEventListener('click', () => {
      chosen.splice(i, 1);
      if (!chosen.length) { showHome(state.current); button('choose').focus(); return; }
      listFiles();
      part('files').querySelectorAll('button')[Math.min(i, chosen.length - 1)].focus();
    });
    return make('li', '', make('span', '', file.name), make('small', '', size(file.size)), remove);
  }));
  part('go').textContent = chosen.length > 1 ? `Import ${chosen.length} files` : 'Import';
}

/** Fill the list of folders: at once with those that have pages, then with all of them. */
async function listFolders(folder) {
  const select = form.elements.folder;
  const fill = (folders, value) => {
    select.replaceChildren(new Option('Top level', ''), ...folders.map((id) => new Option(shown(id), id)));
    select.value = folders.includes(value) ? value : '';
    part('where').hidden = !folders.length; // nothing to choose from
  };
  fill([...new Set([folder, ...state.pages.map(folderOf)])].filter(Boolean).sort(), folder);
  try { fill((await api.pages()).folders || [], select.value); } catch { /* the import itself will tell */ }
}

/** Show files in the dialog, ready to be imported. `instead` puts them on the page after all. */
function offer(files, { folder = '', instead = null } = {}) {
  if (job) { openTransfer(); say('Wait until this import is done, then add the next files.', 'problem'); return; }
  const refused = files.filter(refusal);
  const fine = files.filter((file) => !refusal(file));
  const showing = dialog.open ? dialog.dataset.shows : '';
  chosen = showing === 'setup' ? [...chosen, ...fine] : fine;
  if (chosen.length) {
    if (showing !== 'setup') {
      form.reset();
      show('setup', 'Import');
      listFolders(folder);
      attach = instead;
      button('attach').hidden = !instead;
    }
    listFiles();
  } else if (showing !== 'home') {
    showHome(state.current);
  }
  if (!dialog.open) dialog.showModal();
  if (fine.length) part('go').focus();
  if (refused.length) say(refused.map((file) => `“${file.name}”: ${refusal(file)}`).join(' '), 'problem');
  else say(chosen.length > 1 ? `${chosen.length} files chosen.` : `“${chosen[0].name}” chosen.`, 'visually-hidden');
}

picker.addEventListener('change', () => {
  const files = [...picker.files];
  picker.value = ''; // so that the same file can be chosen again
  if (files.length) offer(files);
});

// ---------- import: under way, and done ----------
let job = null; // an AbortController while the files of the dialog are being imported

const onLeave = (e) => e.preventDefault(); // the browser then asks before it closes the page

function onStep({ file, index, count, sent, total, adding }) {
  const which = count > 1 ? ` (${index + 1} of ${count})` : '';
  const text = adding ? `Adding the pages of “${file.name}”${which}…` : `Sending “${file.name}”${which}…`;
  // Once for each file and stage, not at every percent: this line is read out.
  if (note.textContent !== text) say(text);
  const done = total ? sent / total : 1;
  if (adding) progress.removeAttribute('value'); else progress.value = done;
  part('percent').textContent = adding ? '' : `${Math.floor(done * 100)}%`;
}

/** Import files and bring the app up to date with what is then in the notes folder. */
async function takeIn(files, options) {
  commitEditing();
  await save(); // "Replace mine" may be about the open page
  const result = await importFiles(files, options);
  try {
    await refreshPages();
    if (!state.current) await route();
  } catch { /* the pages are in; the list catches up by itself */ }
  return result;
}

async function start() {
  if (job || !chosen.length) return;
  const files = chosen;
  chosen = [];
  job = new AbortController();
  window.addEventListener('beforeunload', onLeave);
  let step = null;
  let visible = false;
  // A quick import goes straight to its result.
  const slow = setTimeout(() => {
    visible = true;
    show('progress', 'Importing');
    if (step) onStep(step);
    dialog.querySelector('[data-view="progress"] [data-do="close"]').focus(); // not Stop: Enter may be pressed twice
  }, 300);
  const result = await takeIn(files, {
    folder: form.elements.folder.value,
    conflict: form.elements.conflict.value,
    signal: job.signal,
    onStep: (next) => { step = next; if (visible) onStep(step); },
  });
  clearTimeout(slow);
  window.removeEventListener('beforeunload', onLeave);
  job = null;
  showResult(result);
  if (dialog.open) part('summary').focus();
  else toast(describe(result), { label: 'Details', run: () => dialog.showModal() });
}

function stop() {
  job?.abort();
  say(progress.hasAttribute('value') ? 'Stopping…' : 'Stopping after this file: it is being added already.');
}

const MOST_LINKS = 8;
function showResult(result) {
  const { pages, assets, failed, stopped } = result;
  const nothing = !pages.length && !assets;
  show('result', stopped ? 'Import stopped' : failed.length && nothing ? 'Nothing was imported' : 'Import finished');
  part('summary').textContent = describe(result);
  part('failed').replaceChildren(...failed.map(({ name, problem }) => make('li', '', make('strong', '', name), ` ${problem}`)));
  const links = pages.slice(0, pages.length > MOST_LINKS + 1 ? MOST_LINKS : pages.length).map((id) => {
    const link = make('a', '', shown(id));
    link.href = pageHash(id);
    link.addEventListener('click', () => dialog.close());
    return make('li', '', link);
  });
  if (links.length < pages.length) links.push(make('li', '', `and ${pages.length - links.length} more in the sidebar`));
  part('pages').replaceChildren(...links);
  for (const name of ['failed', 'pages']) part(name).hidden = !part(name).children.length;
}

// ---------- the dialog's buttons, and the one that opens it ----------
const actions = {
  close: () => dialog.close(),
  everything: () => exportBy(() => downloading({})),
  share: () => exportBy(share),
  page: () => exportBy(() => downloading({ page: subject })),
  text: () => exportBy(() => downloading({ page: subject, format: 'md' })),
  folder: () => exportBy(() => downloading({ folder: folderOf(subject) })),
  print: () => { dialog.close(); printPage(subject).catch((err) => toast(err.message)); },
  choose: () => picker.click(),
  attach: () => { dialog.close(); attach(); },
  stop,
  more: () => { showHome(state.current); button('choose').focus(); },
};
dialog.addEventListener('click', (e) => { actions[e.target.closest('[data-do]')?.dataset.do]?.(); });
form.addEventListener('submit', (e) => { e.preventDefault(); start(); });

const opener = make('button', 'icon-btn');
opener.type = 'button';
opener.id = 'open-transfer';
opener.title = 'Import and export';
opener.setAttribute('aria-label', 'Import and export');
opener.innerHTML = '<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="M6.5 16V4.2M3.2 7.5l3.3-3.3 3.3 3.3M13.5 4v11.8M10.2 12.5l3.3 3.3 3.3-3.3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
opener.addEventListener('click', () => openTransfer());
$('open-settings').before(opener);

// ---------- files dropped on the app ----------
// A .zip is offered for import wherever it is dropped. Notes dropped on the sidebar become
// pages, in the folder under the pointer; on the canvas they stay text boxes (files.js).
const hint = $('drop-hint');
const hintText = hint.textContent;
const anotherDialog = () => Boolean(document.querySelector('dialog:modal:not(#transfer)'));

/** The part of the app that takes files dropped at `target` as pages, or null. */
function takerAt(target) {
  if (dialog.contains(target)) return dialog;
  if (anotherDialog()) return null;
  if (target.closest?.('.sidebar')) return target.closest('.folder-item') || target.closest('.sidebar');
  return state.current ? null : target.closest?.('.main') || null;
}

let marked = null;
/** Show where files would land; nothing ends it. */
function mark(el = null) {
  if (el === marked) return;
  marked?.classList.remove('import-here');
  el?.classList.add('import-here');
  marked = el;
}

// These run after the ones in files.js, which know the canvas only.
window.addEventListener('dragover', (e) => {
  if (![...(e.dataTransfer?.types || [])].includes('Files')) return;
  const taker = takerAt(e.target);
  mark(taker);
  if (taker) e.dataTransfer.dropEffect = 'copy';
  hint.hidden = Boolean(taker) || !state.current;
  hint.textContent = [...e.dataTransfer.items].some((item) => /zip/.test(item.type)) ? 'Drop to import the .zip' : hintText;
});
function endDrag() {
  mark();
  hint.textContent = hintText;
}
window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) endDrag(); });
window.addEventListener('drop', endDrag);

/** Notes dropped on the list of pages are brought in at once. */
async function addPages(files, folder) {
  const slow = setTimeout(() => toast(files.length > 1 ? `Adding ${files.length} files…` : `Adding “${files[0].name}”…`), 400);
  const result = await takeIn(files, { folder });
  clearTimeout(slow);
  const said = result.failed.map(({ name, problem }) => `“${name}”: ${problem}`);
  if (result.pages.length || !said.length) said.unshift(describe(result));
  const [first] = result.pages;
  toast(said.join(' '), first && { label: 'Open', run: () => { location.hash = pageHash(first); } });
}

dropTakers.push((files, e) => {
  if (!files.length) return files;
  const taker = takerAt(e.target);
  const zips = files.filter(isZip);
  if (taker) {
    const folder = taker.dataset.folder || '';
    if (taker === dialog || zips.length) offer(files, { folder }); else addPages(files, folder);
    return [];
  }
  if (!zips.length || anotherDialog()) return files;
  const point = clientToSurface(e.clientX, e.clientY);
  offer(zips, { instead: () => addFiles(zips, point, null) });
  return files.filter((file) => !isZip(file));
});

// ---------- the menus of pages and folders ----------
// The sidebar lets others add to its menus: functions from an id to a list of items.
import('./sidebar.js').then(({ pageMenuParts, folderMenuParts }) => {
  pageMenuParts?.push((id) => [{ label: 'Export…', action: () => openTransfer(id) }]);
  folderMenuParts?.push((id) => [{
    label: 'Export as .zip',
    action: () => downloading({ folder: id }).then((text) => toast(text), (err) => toast(err.message)),
  }]);
}).catch(() => { /* no such sidebar: the dialog has it all */ });

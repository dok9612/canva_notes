// The trash: a window that lists what was deleted, puts it back, or deletes it for good.
import { $, confirmDialog, toast } from '../core.js';
import { api } from '../api.js';
import { folderOf } from './ids.js';
import { make } from './dom.js';

const dialog = $('trash');
const list = $('trash-list');
const problem = $('trash-problem');
const emptyButton = $('trash-empty');
const done = $('trash-done');

const UNITS = [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]];
const ago = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

/** "2 hours ago", for a time as the server writes it. */
function timeAgo(iso) {
  const seconds = (Date.now() - Date.parse(iso)) / 1000;
  const [unit, size] = UNITS.find((u) => seconds >= u[1]) || [];
  return unit ? ago.format(-Math.floor(seconds / size), unit) : 'just now';
}

export const pagesText = (n) => (n === 1 ? '1 page' : `${n} pages`);

/** @param {{ restore: (item: object) => Promise<void> }} ops */
export function enableTrash({ restore }) {
  let items = [];

  function row(item) {
    const folder = item.kind === 'folder';
    const el = make('li', 'trash-item');
    el.dataset.id = item.id;
    const about = make('div', 'trash-about');
    const name = make('span', 'trash-name', item.name);
    name.title = item.name;
    const when = make('time', '', timeAgo(item.deletedAt));
    when.dateTime = item.deletedAt;
    when.title = new Date(item.deletedAt).toLocaleString();
    const from = folderOf(item.from);
    const small = make('span', 'trash-from');
    small.append(
      folder ? `Folder with ${pagesText(item.pages)}, deleted ` : 'Deleted ', when,
      from ? `, from ${from.split('/').join(' / ')}` : '',
    );
    about.append(name, small);
    const button = (label, cls, run) => {
      const b = make('button', cls, label);
      b.setAttribute('aria-label', `${label}: ${item.name}`);
      b.addEventListener('click', run);
      return b;
    };
    el.append(
      about,
      button('Restore', 'btn', () => act(() => restore(item))),
      button('Delete forever', 'btn danger', () => purge(item)),
    );
    return el;
  }

  function show() {
    // Keep the keyboard where it was: on the same button of the row that is there now.
    const rows = [...list.children];
    const at = rows.findIndex((el) => el.contains(document.activeElement));
    const which = at < 0 ? -1 : [...rows[at].querySelectorAll('button')].indexOf(document.activeElement);
    const was = rows[at]?.dataset.id;
    list.replaceChildren(...items.map(row));
    $('trash-none').hidden = items.length > 0;
    if (!items.length && document.activeElement === emptyButton) done.focus();
    emptyButton.disabled = !items.length;
    if (at < 0) return;
    const now = items.findIndex((item) => item.id === was);
    const next = list.children[now < 0 ? Math.min(at, items.length - 1) : now];
    (next?.querySelectorAll('button')[which] || done).focus();
  }

  // Drawn anew only if something in it changed: a button must not go away under the pointer
  // because somebody is writing on another device.
  async function refresh() {
    const was = JSON.stringify(items);
    ({ items } = await api.trash());
    if (JSON.stringify(items) !== was) show();
  }

  // Afterwards the list is shown as it is then, whatever came of it.
  async function act(task) {
    problem.textContent = '';
    try { await task(); } catch (err) { problem.textContent = err.message; }
    await refresh().catch(() => {});
  }

  async function purge(item) {
    const ok = await confirmDialog({
      title: `Delete “${item.name}” forever?`,
      text: item.kind === 'folder' && item.pages
        ? `The folder and the ${pagesText(item.pages)} in it cannot be brought back after this.` : 'It cannot be brought back after this.',
      ok: 'Delete forever',
    });
    if (ok) await act(() => api.purge(item.id));
  }

  async function empty() {
    const ok = await confirmDialog({
      title: 'Empty the trash?',
      text: `${items.length === 1 ? 'One thing is' : `All ${items.length} things in it are`} deleted forever and cannot be brought back.`,
      ok: 'Empty trash',
    });
    if (ok) await act(() => api.emptyTrash());
  }

  async function open() {
    try { ({ items } = await api.trash()); } catch (err) { toast(err.message); return; }
    problem.textContent = '';
    show();
    dialog.showModal();
  }

  $('open-trash').addEventListener('click', open);
  emptyButton.addEventListener('click', empty);

  return {
    /** Something changed in the notes folder: keep an open trash window up to date. */
    refresh() { if (dialog.open) refresh().catch(() => {}); },
  };
}

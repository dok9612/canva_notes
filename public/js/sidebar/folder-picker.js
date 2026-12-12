// "Move to…": a small window that asks which folder a page or folder should go to.
import { $ } from '../core.js';
import { canMoveInto, depthOf, folderOf, foldersIn } from './ids.js';
import { listKeys } from './keys.js';
import { make } from './dom.js';

const dialog = $('folder-picker');
const list = $('folder-picker-list');

/** Whether there is any other place for it to go. */
export const hasElsewhere = (node, tree) => ['', ...foldersIn(tree).map((f) => f.id)]
  .some((folder) => folder !== folderOf(node.id) && canMoveInto(node, folder));

/** Resolves to the folder chosen ("" is the top level), or null if nothing was. */
export function pickFolder(node, tree) {
  const here = folderOf(node.id);
  const choice = (id, name) => {
    const item = make('li');
    const button = make('button', 'folder-choice', name);
    button.value = id;
    button.style.setProperty('--depth', depthOf(id));
    button.disabled = id === here || !canMoveInto(node, id);
    if (id === here) button.append(make('small', '', 'It is here now'));
    item.append(button);
    return item;
  };
  $('folder-picker-title').textContent = `Move “${node.name}” to`;
  list.replaceChildren(choice('', 'Top level'), ...foldersIn(tree).map((f) => choice(f.id, f.name)));
  dialog.showModal();
  choices()[0]?.focus();
  return new Promise((resolve) => {
    let chosen = null;
    list.onclick = (e) => {
      const button = e.target.closest('button');
      if (button) { chosen = button.value; dialog.close(); }
    };
    dialog.addEventListener('close', () => resolve(chosen), { once: true });
  });
}

const choices = () => [...list.querySelectorAll('button:not(:disabled)')];
const nextChoice = listKeys((button) => button.firstChild.data);
list.addEventListener('keydown', (e) => {
  const next = nextChoice(e, choices(), document.activeElement);
  if (!next) return;
  e.preventDefault();
  next.focus();
});

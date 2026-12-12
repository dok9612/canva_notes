// Two versions of one note. When a note was changed on two devices at once, the version from
// here stays where it is and the other one becomes a box beside it, with conflict=<id of the
// first> in the page file. Here that box gets its label, and the person a word about it.
import { announce, emit, on, state, toast } from './core.js';
import { changed, deleteBoxes, mountBox, removeBox, renderText } from './boxes.js';
import { go } from './pages.js';
import { openDraft } from './save.js';

const MARK = 'conflict=';
const isMark = (attribute) => attribute.startsWith(MARK);

/** The note that a box is the other version of, if it is one: its id. */
const otherOf = (box) => box.extra?.find(isMark)?.slice(MARK.length);

// ---------- the label ----------
on('paint', ({ box, el, body }) => {
  const label = el.querySelector(':scope > .version-label');
  const isOther = Boolean(otherOf(box));
  el.classList.toggle('other-version', isOther);
  if (!isOther) label?.remove();
  else if (!label) body.before(buildLabel(box));
});

function buildLabel(box) {
  const label = document.createElement('div');
  label.className = 'version-label';
  label.setAttribute('role', 'group');
  label.setAttribute('aria-label', 'Other version');
  const text = document.createElement('span');
  text.textContent = 'Other version';
  text.title = 'This note was changed on two devices at once. This is how the other one left it.';
  const buttons = document.createElement('span');
  buttons.className = 'version-buttons';
  label.append(text, buttons);
  for (const [name, hint, run] of [
    ['Use this', 'Put this text in the note beside it', useOther],
    ['Keep both', 'Make this a note of its own', keepBoth],
    ['Delete', 'Keep only the note beside it', deleteOther],
  ]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = name;
    button.title = hint;
    button.classList.toggle('danger', run === deleteOther);
    button.addEventListener('click', () => run(box));
    buttons.append(button);
  }
  return label;
}

function focusNote(id) {
  const el = state.boxes.get(id)?.el;
  (el?.querySelector('.md') || el?.querySelector('.box-handle'))?.focus({ preventScroll: true });
}

// The other version takes the place of the first. If that is gone, it is simply a note now.
function useOther(box) {
  const page = state.current;
  const first = state.boxes.get(otherOf(box))?.box;
  if (!first || first.type !== box.type) { keepBoth(box); return; }
  const part = box.type === 'html' ? 'src' : 'text';
  const was = first[part];
  const put = (value) => {
    first[part] = value;
    if (part === 'text') { renderText(first); return; }
    removeBox(first.id); // an embedded file is loaded anew
    mountBox(first);
  };
  put(box[part]);
  removeBox(box.id);
  changed('Use other version');
  focusNote(first.id);
  toast('The note has the other version now.', {
    label: 'Undo',
    run: () => {
      if (state.current !== page || !state.boxes.has(first.id) || first[part] !== box[part]) return;
      put(was);
      if (!state.boxes.has(box.id)) mountBox(box);
      changed('Undo');
    },
  });
}

function keepBoth(box) {
  box.extra = box.extra.filter((attribute) => !isMark(attribute));
  if (!box.extra.length) delete box.extra;
  emit('paint', state.boxes.get(box.id));
  changed('Keep both versions');
  focusNote(box.id);
  announce('Both notes are kept');
}

function deleteOther(box) {
  const first = otherOf(box);
  deleteBoxes([box.id], 'The other version is deleted.');
  focusNote(first);
}

// ---------- telling the person ----------
const AGAIN = 60000;    // two people typing in one note conflict again and again: once is enough (ms)
const told = new Map(); // what was said, and when it last came up

const MESSAGES = {
  both: ['This note was also changed on another device. Both versions are kept.', 'Some notes were also changed on another device. Both versions are kept.'],
  kept: ['A note you changed was deleted on another device. It is kept.', 'Some notes you changed were deleted on another device. They are kept.'],
  back: ['A note you deleted was changed on another device, so it is back.', 'Some notes you deleted were changed on another device, so they are back.'],
  each: ['The other version of a note you deleted was deleted on another device. Both are back.', 'The other versions of some notes you deleted were deleted on another device. All of them are back.'],
};

/** Conflicts as mergePages reports them, in one message and only once for each. */
export function tellConflicts(draft, conflicts) {
  const news = conflicts.filter(({ id, kind, copy }) => {
    const key = [draft.id, id, kind, copy].join(' ');
    const isNew = !(Date.now() - told.get(key) < AGAIN);
    told.set(key, Date.now());
    return isNew;
  });
  if (!news.length) return;
  const kind = Object.keys(MESSAGES).find((k) => news.some((conflict) => conflict.kind === k));
  const some = news.filter((conflict) => conflict.kind === kind);
  const message = MESSAGES[kind][some.length > 1 ? 1 : 0];
  const { id } = draft;
  if (draft === openDraft()) toast(message, { label: 'Show', run: () => { if (state.current === draft.id) showNote(some[0].copy || some[0].id); } });
  else toast(`On “${id.split('/').pop()}”: ${message}`, { label: 'Open', run: () => go(id) });
}

function showNote(id) {
  state.boxes.get(id)?.el.scrollIntoView({ block: 'center', inline: 'center' });
  focusNote(id);
}

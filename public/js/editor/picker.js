// The language of a code block: a button at the right end of its first line, and the list it
// opens, which gets shorter as one types. It works without a mouse: Tab on that line goes to
// the button, Enter opens the list, Escape comes back to the text.
import { Decoration, ViewPlugin, WidgetType } from '../../vendor/codemirror.mjs';
import { setLanguage } from './fence.js';
import { LANGUAGES, findLanguage } from './languages.js';
import { cursorOf, noteOf } from './note.js';
import { announce } from '../core.js';

// ---------- the button ----------
class LanguageButton extends WidgetType {
  constructor(label, app) { super(); this.label = label; this.app = app; }
  eq(other) { return other.label === this.label; }
  // The editor leaves the button's events alone.
  ignoreEvent() { return true; }
  toDOM(view) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'code-lang';
    button.tabIndex = -1;
    button.textContent = this.label;
    button.setAttribute('aria-label', `Language: ${this.label}. Change it`);
    button.setAttribute('aria-haspopup', 'listbox');
    button.setAttribute('aria-expanded', 'false');
    // The press itself already closes an open list; the click must not open it again.
    let wasOpen = false;
    button.addEventListener('pointerdown', () => { wasOpen = isOpen(); });
    // Keep the cursor where it is: the press alone must not move the focus.
    button.addEventListener('mousedown', (e) => e.preventDefault());
    button.addEventListener('click', (e) => {
      if (e.detail && wasOpen) view.focus();
      else open(view, button, this.app);
    });
    button.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') open(view, button, this.app);
      else if (e.key === 'Tab' || e.key === 'Escape' || e.key === 'ArrowUp') view.focus();
      else return;
      e.preventDefault();
      e.stopPropagation();
    });
    return button;
  }
}

function buttons(view, app) {
  const { state } = view;
  const note = noteOf(state);
  const found = [];
  for (const block of note.blocks) {
    if (block.kind !== 'code') continue;
    const line = state.doc.line(block.open + 1);
    if (line.to < view.viewport.from || line.from > view.viewport.to) continue;
    const word = line.text.slice(block.wordFrom, block.wordTo);
    found.push(Decoration.widget({ widget: new LanguageButton(findLanguage(word)?.label || word || 'Language', app), side: 1 }).range(line.to));
  }
  return Decoration.set(found);
}

/** @param {{ boxId: string, left: () => void }} app `left` is called when the focus went elsewhere */
export function languageButtons(app) {
  return ViewPlugin.define((view) => ({
    decorations: buttons(view, app),
    update(update) { if (update.docChanged || update.viewportChanged) this.decorations = buttons(update.view, app); },
  }), { decorations: (plugin) => plugin.decorations });
}

/** Tab on the first line of a block goes to its button. */
export function toLanguage(view) {
  const at = cursorOf(view.state);
  const block = at && noteOf(view.state).info[at.line].block;
  if (block?.kind !== 'code' || at.line !== block.open || at.ch < block.wordFrom) return false;
  const { node } = view.domAtPos(at.from);
  const button = (node.nodeType === 1 ? node : node.parentElement).closest('.code-head')?.querySelector('.code-lang');
  button?.focus();
  return Boolean(button);
}

// ---------- the list ----------
// Where the browser can tie a popover to its button it does; elsewhere place() does it.
const tied = CSS.supports('position-area: block-end') && 'source' in (globalThis.ToggleEvent?.prototype || {});
let picker = null;
const isOpen = () => Boolean(picker?.pop.matches(':popover-open'));

function build() {
  const pop = document.createElement('div');
  pop.className = tied ? 'lang-picker' : 'lang-picker js-pos';
  pop.setAttribute('popover', 'auto');
  const input = document.createElement('input');
  const list = document.createElement('ul');
  list.id = 'lang-picker-list';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Languages');
  Object.assign(input, { type: 'text', placeholder: 'Find a language', autocomplete: 'off', spellcheck: false, enterKeyHint: 'done' });
  for (const [name, value] of Object.entries({
    role: 'combobox', 'aria-label': 'Language of this code block', 'aria-expanded': 'true', 'aria-controls': list.id,
    'aria-autocomplete': 'list', autocapitalize: 'off', autocorrect: 'off',
  })) input.setAttribute(name, value);
  pop.append(input, list);
  document.body.append(pop);

  input.addEventListener('input', () => show(input.value));
  input.addEventListener('keydown', onKey);
  // Pressing an entry leaves the focus, and a phone's keyboard, where they are.
  list.addEventListener('mousedown', (e) => e.preventDefault());
  list.addEventListener('click', (e) => { const entry = e.target.closest('[role=option]'); if (entry) choose(entry.dataset.word); });
  pop.addEventListener('toggle', (e) => { if (e.newState === 'closed') closed(); });
  return { pop, input, list, target: null };
}

/** What fits the text in the field: [{ word, label, hint }], the likeliest first. */
export function languagesLike(text) {
  const typed = text.trim().toLowerCase();
  const rank = ({ id, label, names }) => {
    if (names.includes(typed)) return 0;
    if (id.startsWith(typed) || label.toLowerCase().startsWith(typed)) return 1;
    if (names.some((name) => name.startsWith(typed))) return 2;
    return label.toLowerCase().includes(typed) ? 3 : 4;
  };
  const found = LANGUAGES.map((lang) => ({ rank: typed ? rank(lang) : 1, word: lang.id, label: lang.label }))
    .filter((entry) => entry.rank < 4).sort((a, b) => a.rank - b.rank);
  // Any other word will do as well; the block is then shown without colours.
  if (typed && !findLanguage(typed) && /^[\w+#.-]+$/.test(typed)) found.push({ word: text.trim(), label: `Use “${text.trim()}”` });
  return found;
}

function show(text) {
  const { input, list, target } = picker;
  const found = languagesLike(text);
  list.replaceChildren(...found.map(({ word, label }, i) => {
    const entry = document.createElement('li');
    entry.id = `lang-picker-${i}`;
    entry.dataset.word = word;
    entry.textContent = label;
    entry.setAttribute('role', 'option');
    if (findLanguage(word) && findLanguage(word) === findLanguage(target.word)) entry.classList.add('current');
    return entry;
  }));
  if (!found.length) list.replaceChildren(Object.assign(document.createElement('li'), { className: 'none', textContent: 'No language of that name' }));
  activate(text ? 0 : Math.max(0, found.findIndex(({ word }) => findLanguage(word) === findLanguage(target.word))));
  input.setAttribute('aria-expanded', String(found.length > 0));
}

const entries = () => [...picker.list.querySelectorAll('[role=option]')];
const active = () => picker.list.querySelector('[aria-selected=true]');

function activate(i) {
  const all = entries();
  all.forEach((entry, n) => entry.setAttribute('aria-selected', String(n === i)));
  if (all[i]) picker.input.setAttribute('aria-activedescendant', all[i].id);
  else picker.input.removeAttribute('aria-activedescendant');
  all[i]?.scrollIntoView({ block: 'nearest' });
}

function onKey(e) {
  const all = entries();
  const at = all.indexOf(active());
  const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 }[e.key];
  if (e.isComposing) return;
  if (step && all.length) {
    const next = at + step;
    activate(Math.abs(step) === 1 ? (next + all.length) % all.length : Math.min(Math.max(0, next), all.length - 1));
  } else if (e.key === 'Enter') {
    if (active()) choose(active().dataset.word);
  } else if (e.key === 'Tab' || e.key === 'Escape') finish();
  else return;
  e.preventDefault();
}

function open(view, button, app) {
  if (isOpen()) { finish(); return; }
  picker ||= build();
  const { pop, input } = picker;
  const line = view.state.doc.lineAt(view.posAtDOM(button));
  const { block } = noteOf(view.state).info[line.number - 1];
  picker.target = { view, button, app, line: line.number - 1, word: line.text.slice(block.wordFrom, block.wordTo) };
  input.value = '';
  pop.showPopover({ source: button });
  button.setAttribute('aria-expanded', 'true');
  show('');
  if (!tied) place(pop, button);
  input.focus({ preventScroll: true });
}

// Below the button, or above it where there is no room; never outside of the window.
function place(pop, button) {
  const at = button.getBoundingClientRect();
  const { width, height } = pop.getBoundingClientRect();
  const { clientWidth, clientHeight } = document.documentElement;
  const top = at.bottom + height + 8 > clientHeight && at.top > height + 8 ? at.top - height - 4 : at.bottom + 4;
  pop.style.left = `${Math.max(4, Math.min(at.right - width, clientWidth - width - 4))}px`;
  pop.style.top = `${Math.max(4, Math.min(top, clientHeight - height - 4))}px`;
}

function choose(word) {
  const { view, app, line, word: old } = picker.target;
  finish();
  // "js" stays "js" when JavaScript is picked again.
  const same = findLanguage(word) && findLanguage(word) === findLanguage(old);
  setLanguage(view, app.boxId, line, same ? old : word);
  announce(`Language: ${findLanguage(word)?.label || word}`);
}

// Close the list and go back to the text.
function finish() {
  const { view } = picker.target;
  picker.pop.hidePopover();
  view.focus();
}

// Closed, by whatever way: back to the text, unless somebody clicked elsewhere.
function closed() {
  const { view, button, app } = picker.target;
  button.setAttribute('aria-expanded', 'false');
  const { activeElement } = document;
  if (activeElement === button) view.focus();
  else if (!view.hasFocus) app.left(activeElement);
}

// The search box above the list. Names are found at once: the list narrows down to them.
// The text of all pages is searched on the server a moment after the last key, and what is
// found there is listed below.
import { $, announce } from '../core.js';
import { api } from '../api.js';
import { folderOf, nameOf, pageHash, textPattern } from './ids.js';
import { clearFound } from './found.js';
import { make } from './dom.js';

const PAUSE = 180;    // ms after the last key before the server is asked
const AT_FIRST = 3;   // matches shown for a page before "2 more on this page"

const plainClick = (e) => !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

/**
 * @param {{
 *   filter: HTMLInputElement, changed: () => void,
 *   first: () => HTMLElement|undefined, best: () => string|undefined,
 *   open: (id: string, spot?: object) => void, leave: (back?: boolean) => void,
 * }} sidebar `changed` narrows the list down; `first` is the first thing to walk to from the
 *   box, `best` the page whose name fits best; `leave` gives the keyboard back to the page:
 *   to where it was, or with false to the canvas.
 */
export function enableSearch({ filter, changed, first, best, open, leave }) {
  const section = $('search-results');
  const list = $('search-list');
  const none = $('search-none');
  let run = 0;         // which question the server was last asked
  let timer;
  let asking = false;
  let waiting = false; // Enter was pressed before the answer came
  let drawn = '';

  const typed = () => filter.value.normalize('NFC').trim();

  // ---------- what was found ----------
  function hitLink(hit, text) {
    const link = make('a', 'search-hit');
    link.href = pageHash(hit.page, hit.box);
    link.tabIndex = -1;
    let at = 0;
    for (const m of hit.snippet.matchAll(textPattern(text))) {
      link.append(hit.snippet.slice(at, m.index), make('mark', '', m[0]));
      at = m.index + m[0].length;
    }
    link.append(hit.snippet.slice(at));
    link.addEventListener('click', (e) => {
      if (!plainClick(e)) return;
      e.preventDefault();
      open(hit.page, { box: hit.box, text, nth: hit.nth });
    });
    const item = make('li');
    item.append(link);
    return item;
  }

  function pageHits(page, hits, text, i) {
    const el = make('li', 'hit-group');
    const title = make('p', 'hit-where');
    title.id = `hits-${i}`;
    title.append(make('span', 'hit-page', nameOf(page)));
    if (folderOf(page)) title.append(' ', make('span', 'hit-folder', folderOf(page).split('/').join(' / ')));
    title.title = page;
    const items = make('ul');
    items.setAttribute('aria-labelledby', title.id);
    const links = hits.map((hit) => hitLink(hit, text));
    const rest = links.length > AT_FIRST + 1 ? links.splice(AT_FIRST) : [];
    items.append(...links);
    if (rest.length) {
      const more = make('button', 'more-hits', `${rest.length} more on this page`);
      more.tabIndex = -1;
      more.addEventListener('click', () => {
        more.parentElement.replaceWith(...rest);
        rest[0].firstChild.focus();
      });
      const item = make('li');
      item.append(more);
      items.append(item);
    }
    el.append(title, items);
    return el;
  }

  function show(results, text) {
    // Names are in the list above already.
    const hits = results.filter((r) => !r.title).map((r) => ({ ...r, snippet: r.snippet.normalize('NFC') }));
    none.hidden = !text || hits.length > 0 || $('page-list').childElementCount > 0;
    const now = JSON.stringify([text, hits]);
    if (now === drawn) return;
    drawn = now;
    // The focus stays on the same place in the list if something changed below it.
    const stops = () => [...list.querySelectorAll('.search-hit, .more-hits')];
    const at = stops().indexOf(document.activeElement);
    const pages = new Map();
    const seen = new Map(); // how often the text came up before, in the same box
    for (const hit of hits) {
      const place = `${hit.page} ${hit.box}`;
      const nth = seen.get(place) || 0;
      seen.set(place, nth + Math.max(1, [...hit.snippet.matchAll(textPattern(text))].length));
      if (!pages.has(hit.page)) pages.set(hit.page, []);
      pages.get(hit.page).push({ ...hit, nth });
    }
    list.replaceChildren(...[...pages].map(([page, found], i) => pageHits(page, found, text, i)));
    section.hidden = !hits.length;
    const links = stops();
    if (links.length) links[0].tabIndex = 0;
    if (at >= 0) (links[Math.min(at, links.length - 1)] || filter).focus({ preventScroll: true });
  }
  // One match at a time is a stop for the Tab key, as in the list above.
  list.addEventListener('focusin', (e) => {
    for (const el of list.querySelectorAll('[tabindex="0"]')) el.tabIndex = -1;
    e.target.tabIndex = 0;
  });

  // ---------- asking ----------
  async function ask(text) {
    const mine = run += 1;
    const answer = { results: [] };
    asking = true;
    try { Object.assign(answer, await api.search(text)); } catch { answer.failed = true; /* names are still found */ }
    if (mine !== run) return; // an answer to an older question
    asking = false;
    none.textContent = answer.failed ? 'The text of pages cannot be searched right now.' : 'Nothing found.';
    const before = drawn;
    show(answer.results, text);
    const n = list.querySelectorAll('.search-hit').length;
    if (!none.hidden) announce(none.textContent);
    else if (n && drawn !== before) announce(n === 1 ? '1 match in the text of pages' : `${n} matches in the text of pages`);
    if (waiting) { waiting = false; openBest(); }
  }

  function onInput() {
    clearTimeout(timer);
    run += 1;
    waiting = false;
    changed();
    const text = typed();
    asking = Boolean(text);
    if (!text) { show([], ''); clearFound(); return; }
    none.hidden = true; // not before the server has answered too
    timer = setTimeout(() => ask(text), PAUSE);
  }

  /** Enter in the box: the page whose name fits best, else the first match in the text. */
  function openBest() {
    const id = best();
    const hit = list.querySelector('.search-hit');
    if (id) {
      clear();
      open(id);
      leave(false);
    } else if (asking) waiting = true;
    else hit?.click(); // the results stay, to try the next one
  }

  function clear() {
    if (!filter.value) return;
    filter.value = '';
    onInput();
  }

  filter.addEventListener('input', onInput);
  filter.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); first()?.focus(); }
    else if (e.key === 'Enter') { e.preventDefault(); if (typed()) openBest(); }
    else if (e.key === 'Escape') { e.preventDefault(); clear(); leave(); }
  });

  return {
    clear,
    /** Pages changed: look again, quietly. */
    refresh() { if (typed() && !asking) ask(typed()); },
  };
}

// Popup menus: a visible trigger button plus optional right-click, built on the
// Popover API with invoker commands and anchor positioning, each with a fallback
// for browsers that lack it. Besides plain items a menu can hold rows of choices
// (colours, line styles), small headings and separators: see createMenu below.

const hasCommands = 'commandForElement' in HTMLButtonElement.prototype;
const hasAnchor = CSS.supports('position-area: block-end');
const hasSource = typeof ToggleEvent !== 'undefined' && 'source' in ToggleEvent.prototype;

const enterOnOpen = new WeakSet();
let uid = 0;

const buttonsOf = (group) => [...group.querySelectorAll('button')];

/** What the arrow keys can reach, line by line: an item is a line of its own, a row's choices share one. */
const linesOf = (group) => [...group.children]
  .map((el) => (el.matches('button') ? [el] : buttonsOf(el)).filter((b) => !b.disabled))
  .filter((line) => line.length);

// Place a menu from script, flipping and clamping so it stays on screen.
function placeAt(pop, x, y, alignEnd = false) {
  pop.classList.add('js-pos');
  const { width, height } = pop.getBoundingClientRect();
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  let left = alignEnd ? x - width : x;
  let top = y;
  if (left + width > vw - 4) left = vw - width - 4;
  if (top + height > vh - 4) top = Math.max(4, y - height);
  pop.style.left = `${Math.max(4, left)}px`;
  pop.style.top = `${Math.max(4, top)}px`;
}

// ---------- what a menu is made of ----------
function headingNode({ heading }) {
  const el = document.createElement('div');
  el.className = 'menu-heading';
  el.textContent = heading;
  // Only for the eye: each row of choices has a name of its own.
  el.setAttribute('aria-hidden', 'true');
  return el;
}

// A choice drawn as what it stands for: a dot of colour, or a piece of line.
function drawingNode({ swatch, line }) {
  const el = document.createElement('span');
  el.className = line ? 'menu-line' : 'menu-swatch';
  if (line) el.dataset.line = line;
  else if (swatch) el.dataset.color = swatch;
  return el;
}

function buttonNode(item) {
  const el = document.createElement('button');
  el.type = 'button';
  el.setAttribute('role', item.checked === undefined ? 'menuitem' : 'menuitemradio');
  if (item.danger) el.classList.add('danger');
  if (item.swatch === undefined && !item.line) {
    el.textContent = item.label;
  } else {
    el.setAttribute('aria-label', item.label);
    el.title = item.label;
    el.append(drawingNode(item));
  }
  return el;
}

function rowNode({ row }, buttons) {
  const el = document.createElement('div');
  el.className = 'menu-row';
  el.setAttribute('role', 'group');
  el.setAttribute('aria-label', row);
  el.append(...buttons);
  return el;
}

let current = null; // the menu that was opened last: { pop, refresh }

/** If a menu is open, show its items as they are now: something changed under it (undo, say). */
export function refreshMenu() {
  if (current?.pop.matches(':popover-open')) current.refresh();
}

/**
 * `items()` is asked each time the menu opens. It returns a list of
 *   { label, action, disabled?, danger?, keepOpen? }      an item
 *   { row: 'Edge color', choices, keepOpen?, preview? }   choices side by side; `row` names them for screen readers
 *   { heading: 'Edge' }                                   a small title for what follows
 *   { separator: true }                                   a line between two parts (never first, last or doubled)
 * and a choice in a row is
 *   { label, action, disabled?, checked?, swatch?, line?, value? }
 * `swatch` (a colour of util.js, or null for none) or `line` ('auto' or one of BORDERS) draws
 * the choice, with `label` as its name and tooltip; a choice with neither shows its label.
 * `checked` (true or false) makes the row a set of which one is on.
 * keepOpen: the menu stays open after a choice, and items() is asked again for what is on now.
 * preview(choice) is called while the pointer or the focus is on a choice, preview(null) after it.
 *
 * @param {{label: string, items: () => Array<object>}} config
 * @returns {{trigger: HTMLButtonElement, anchor: HTMLElement, popover: HTMLElement, openAt: (x: number, y: number) => void, nodes: Node[]}}
 */
export function createMenu({ label, items }) {
  const id = `menu-${++uid}`;

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.id = `${id}-trigger`;
  trigger.className = 'icon-btn menu-trigger';
  trigger.setAttribute('aria-haspopup', 'menu');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-label', label);
  trigger.innerHTML = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M3 8h0m5 0h0m5 0h0" stroke="currentColor" stroke-width="2.8" stroke-linecap="round"/></svg>';

  // Zero-size element moved to the pointer so a right-click menu has an anchor.
  const anchor = document.createElement('span');
  anchor.className = 'menu-anchor';

  const pop = document.createElement('div');
  pop.id = id;
  pop.className = 'menu-pop';
  pop.setAttribute('popover', 'auto');

  // The menu role sits inside the popover, not on it.
  const group = document.createElement('div');
  group.className = 'menu-items';
  group.setAttribute('role', 'menu');
  group.setAttribute('aria-labelledby', trigger.id);
  pop.append(group);

  if (hasCommands) {
    trigger.setAttribute('commandfor', id);
    trigger.setAttribute('command', 'toggle-popover');
  } else {
    trigger.setAttribute('popovertarget', id);
  }

  let pointAt = null;

  // ---------- drawing ----------
  let shown = new Map(); // button -> { item, row }, what it stands for

  // The part of a button that can change while the menu is open.
  function update(button, entry) {
    button.disabled = Boolean(entry.item.disabled);
    if (entry.item.checked !== undefined) button.setAttribute('aria-checked', String(entry.item.checked));
    shown.set(button, entry);
  }

  function draw(list) {
    shown = new Map();
    const add = (item, row = null) => {
      const button = buttonNode(item);
      update(button, { item, row });
      return button;
    };
    const nodes = [];
    let parted = false;
    for (const item of list) {
      if (item.separator) { parted = nodes.length > 0; continue; }
      if (parted) nodes.push(document.createElement('hr'));
      parted = false;
      if (item.heading) nodes.push(headingNode(item));
      else if (item.row) nodes.push(rowNode(item, item.choices.map((choice) => add(choice, item))));
      else nodes.push(add(item));
    }
    group.replaceChildren(...nodes);
  }

  // As long as the items are the same ones, their buttons stay and only take on the new
  // state, so the focus and the pointer keep their place. Otherwise the focus goes to the one
  // with the same name, or to the first.
  function refresh() {
    const list = items();
    const entries = list.filter((item) => item.row || item.label)
      .flatMap((item) => (item.row ? item.choices.map((choice) => ({ item: choice, row: item })) : { item, row: null }));
    const buttons = buttonsOf(group);
    const had = shown.get(document.activeElement);
    const same = entries.length === buttons.length && entries.every(({ item }, i) => item.label === shown.get(buttons[i]).item.label);
    if (same) entries.forEach((entry, i) => update(buttons[i], entry));
    else draw(list);
    if (!had) return;
    const there = buttonsOf(group).find((button) => {
      const { item, row } = shown.get(button);
      return !button.disabled && item.label === had.item.label && row?.row === had.row?.row;
    });
    const next = there || linesOf(group)[0]?.[0];
    if (next !== document.activeElement) next?.focus({ preventScroll: true });
  }

  // ---------- choosing ----------
  group.addEventListener('click', (event) => {
    const { item, row } = shown.get(event.target.closest('button')) || {};
    if (!item) return;
    const stay = item.keepOpen || row?.keepOpen;
    if (!stay) { pop.hidePopover(); item.action(); return; }
    const from = trigger.getBoundingClientRect();
    const { left, top } = pop.getBoundingClientRect();
    item.action();
    if (!pop.matches(':popover-open')) return;
    refresh();
    // If that moved the box the menu hangs on, the menu stays, under the pointer.
    const to = trigger.getBoundingClientRect();
    if (to.left !== from.left || to.top !== from.top) placeAt(pop, left, top);
  });

  // Trying a choice on before choosing it.
  let tried = null; // the entry being previewed
  function tryOn(entry = null) {
    if (entry?.item === tried?.item) return;
    if (tried && tried.row !== entry?.row) tried.row.preview(null);
    tried = entry?.row?.preview && !entry.item.disabled ? entry : null;
    tried?.row.preview(tried.item);
  }

  // ---------- keyboard ----------
  // Up and down go from line to line, left and right along a row. A row is entered at the
  // choice that is on.
  function moveTo(key) {
    const lines = linesOf(group);
    if (!lines.length) return null;
    const at = lines.findIndex((line) => line.includes(document.activeElement));
    const pick = (list, i) => list[(i + list.length) % list.length];
    const enter = (line) => line.find((b) => b.getAttribute('aria-checked') === 'true') || line[0];
    const along = (dir) => (lines[at]?.length > 1 ? pick(lines[at], lines[at].indexOf(document.activeElement) + dir) : null);
    switch (key) {
      case 'Home': return lines[0][0];
      case 'End': return lines.at(-1).at(-1);
      case 'ArrowDown': return enter(pick(lines, at + 1));
      case 'ArrowUp': return enter(pick(lines, Math.max(at, 0) - 1));
      case 'ArrowRight': return along(1);
      case 'ArrowLeft': return along(-1);
      default: return null;
    }
  }

  // Letters go to the next item that starts with what was typed; the same letter again
  // goes on to the one after it. A letter that does not continue the word starts a new one.
  let typed = '';
  let typedAt = 0;
  function jumpTo({ key, timeStamp }) {
    if (key.length !== 1 || key === ' ') return null;
    const letter = key.toLowerCase();
    const goOn = timeStamp - typedAt < 700;
    typedAt = timeStamp;
    const all = linesOf(group).flat();
    const at = all.indexOf(document.activeElement);
    const find = (word, start) => [...all.slice(start), ...all.slice(0, start)]
      .find((b) => shown.get(b).item.label.toLowerCase().startsWith(word));
    const word = goOn && typed + letter;
    const same = word && find(word, Math.max(0, at));
    typed = same ? word : letter;
    return same || find(letter, at + 1);
  }

  function onKey(event) {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    // An open menu has the keyboard: Delete, letters, or the Escape that closes it are not
    // meant for the canvas behind it.
    event.stopPropagation();
    const target = moveTo(event.key) || jumpTo(event);
    if (!target) return;
    event.preventDefault();
    target.focus();
  }

  // Keyboard opens (Enter/Space report detail 0) move focus into the menu.
  trigger.addEventListener('click', (event) => {
    if (event.detail === 0 && !pop.matches(':popover-open')) enterOnOpen.add(pop);
  });
  trigger.addEventListener('keydown', (event) => {
    if (event.key === 'Tab') return;
    if (pop.matches(':popover-open')) { onKey(event); return; }
    if (event.key !== 'ArrowDown') return;
    event.preventDefault();
    enterOnOpen.add(pop);
    trigger.click();
  });
  group.addEventListener('keydown', (event) => {
    if (event.key === 'Tab') pop.hidePopover();
    else onKey(event);
  });

  // ---------- pointer ----------
  // Hover follows focus, so pointer and keyboard highlight the same item. (A finger that
  // scrolls the menu points at nothing.)
  group.addEventListener('focusin', (event) => tryOn(shown.get(event.target)));
  group.addEventListener('pointermove', (event) => {
    if (event.pointerType === 'touch') return;
    const button = event.target.closest('button');
    if (!button || button.disabled) return;
    if (document.activeElement !== button) button.focus({ preventScroll: true });
    else tryOn(shown.get(button));
  });
  pop.addEventListener('pointerleave', () => tryOn());

  // ---------- opening and closing ----------
  // A menu is as large as the rest of the app, and opens in the right spot, whatever the
  // zoom of the canvas it sits in.
  function undoZoom() {
    const zoom = trigger.currentCSSZoom ?? 1;
    for (const el of [anchor, pop]) el.style.zoom = zoom === 1 ? '' : String(1 / zoom);
  }

  // Where the menu goes, if the browser cannot place it by itself (null if it can).
  function spot() {
    if (pointAt) return hasAnchor && hasSource ? null : pointAt;
    if (hasAnchor) return null;
    const rect = trigger.getBoundingClientRect();
    return { x: rect.left, y: rect.bottom + 2 };
  }

  pop.addEventListener('beforetoggle', (event) => {
    if (event.newState !== 'open') { tryOn(); return; }
    undoZoom();
    draw(items());
    current = { pop, refresh };
    // Measured and placed before it shows, so that it is never seen anywhere else.
    pop.classList.remove('js-pos');
    pop.style.left = pop.style.top = '';
    const at = spot();
    if (!at) return;
    pop.style.display = 'block';
    placeAt(pop, at.x, at.y);
    pop.style.display = '';
  });
  pop.addEventListener('toggle', (event) => {
    const open = event.newState === 'open';
    trigger.setAttribute('aria-expanded', String(open));
    if (!open) { pointAt = null; return; }
    // (Unless a quick key has moved it there already.)
    if (enterOnOpen.delete(pop) && !group.contains(document.activeElement)) linesOf(group)[0]?.[0].focus();
  });

  function openAt(x, y) {
    if (pop.matches(':popover-open')) pop.hidePopover();
    pointAt = { x, y };
    undoZoom();
    const put = (left, top) => Object.assign(anchor.style, { left: `${left}px`, top: `${top}px` });
    put(x, y);
    // "Fixed" is counted from a parent that has CSS containment, as the sidebar's list does.
    const at = anchor.getBoundingClientRect();
    put(2 * x - at.left, 2 * y - at.top);
    enterOnOpen.add(pop);
    pop.showPopover({ source: anchor });
  }

  // Popover directly after its trigger; the cursor anchor directly before the menu button.
  return { trigger, anchor, popover: pop, openAt, nodes: [anchor, trigger, pop] };
}

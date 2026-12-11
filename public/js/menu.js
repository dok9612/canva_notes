// Popup menus: a visible trigger button plus optional right-click, built on the
// Popover API with invoker commands, focusgroup and anchor positioning, each with
// a fallback for browsers that lack it.

const hasCommands = 'commandForElement' in HTMLButtonElement.prototype;
const hasFocusgroup = 'focusGroup' in HTMLElement.prototype;
const hasAnchor = CSS.supports('position-area: block-end');
const hasSource = typeof ToggleEvent !== 'undefined' && 'source' in ToggleEvent.prototype;

const enterOnOpen = new WeakSet();
let uid = 0;

function enabledItems(group) {
  return [...group.querySelectorAll('button')].filter((b) => !b.disabled);
}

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

/**
 * @param {{label: string, items: () => Array<{label: string, action: () => void, disabled?: boolean, danger?: boolean}>}} config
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
  trigger.innerHTML = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="3" cy="8" r="1.4"/><circle cx="8" cy="8" r="1.4"/><circle cx="13" cy="8" r="1.4"/></svg>';

  // Zero-size element moved to the pointer so a right-click menu has an anchor.
  const anchor = document.createElement('span');
  anchor.className = 'menu-anchor';

  const pop = document.createElement('div');
  pop.id = id;
  pop.className = 'menu-pop';
  pop.setAttribute('popover', 'auto');

  // The focusgroup sits inside the popover, not on it.
  const group = document.createElement('div');
  group.setAttribute('focusgroup', 'menu nomemory');
  group.setAttribute('aria-labelledby', trigger.id);
  pop.append(group);

  if (hasCommands) {
    trigger.setAttribute('commandfor', id);
    trigger.setAttribute('command', 'toggle-popover');
  } else {
    trigger.setAttribute('popovertarget', id);
  }

  let pointAt = null;

  function build() {
    group.replaceChildren();
    for (const item of items()) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = item.label;
      button.disabled = Boolean(item.disabled);
      if (item.danger) button.classList.add('danger');
      if (!hasFocusgroup) button.setAttribute('role', 'menuitem');
      button.addEventListener('click', () => {
        pop.hidePopover();
        item.action();
      });
      group.append(button);
    }
  }

  // Keyboard opens (Enter/Space report detail 0) move focus into the menu.
  trigger.addEventListener('click', (event) => {
    if (event.detail === 0 && !pop.matches(':popover-open')) enterOnOpen.add(pop);
  });
  trigger.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowDown') return;
    event.preventDefault();
    if (pop.matches(':popover-open')) enabledItems(group)[0]?.focus();
    else { enterOnOpen.add(pop); trigger.click(); }
  });

  pop.addEventListener('beforetoggle', (event) => {
    if (event.newState === 'open') build();
  });
  pop.addEventListener('toggle', (event) => {
    const open = event.newState === 'open';
    trigger.setAttribute('aria-expanded', String(open));
    if (!open) { pointAt = null; return; }
    if (pointAt) {
      if (!(hasAnchor && hasSource)) placeAt(pop, pointAt.x, pointAt.y);
    } else if (!hasAnchor) {
      const rect = trigger.getBoundingClientRect();
      placeAt(pop, rect.left, rect.bottom + 2);
    }
    if (enterOnOpen.delete(pop)) enabledItems(group)[0]?.focus();
  });

  // Hover follows focus, so pointer and keyboard highlight the same item.
  group.addEventListener('pointermove', (event) => {
    const item = event.target.closest('button');
    if (item && !item.disabled && document.activeElement !== item) item.focus({ preventScroll: true });
  });
  group.addEventListener('keydown', (event) => {
    if (event.key === 'Tab') { pop.hidePopover(); return; }
    const jump = event.key === 'Home' || event.key === 'End';
    const step = event.key === 'ArrowDown' || event.key === 'ArrowUp';
    // Native focusgroup already handles the arrow keys.
    if (!jump && !(step && !hasFocusgroup)) return;
    const list = enabledItems(group);
    const current = list.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? list.length - 1
      : (current + (event.key === 'ArrowUp' ? -1 : 1) + list.length) % list.length;
    event.preventDefault();
    list[next]?.focus({ preventScroll: true });
  });
  if (!hasFocusgroup) group.setAttribute('role', 'menu');

  function openAt(x, y) {
    if (pop.matches(':popover-open')) pop.hidePopover();
    pointAt = { x, y };
    pop.classList.remove('js-pos');
    anchor.style.left = `${x}px`;
    anchor.style.top = `${y}px`;
    enterOnOpen.add(pop);
    pop.showPopover({ source: anchor });
  }

  // Clear script positioning before a trigger-opened menu uses CSS anchoring.
  trigger.addEventListener('pointerdown', () => { if (hasAnchor) pop.classList.remove('js-pos'); });

  // Popover directly after its trigger; the cursor anchor directly before the menu button.
  return { trigger, anchor, popover: pop, openAt, nodes: [anchor, trigger, pop] };
}

// A box's edge: which line it shows and in which colour, and choosing both from a menu or
// with the keyboard. Both are in the page file (color=blue border=dashed). A box without a
// line of its own is "automatic": solid once it has a colour, else as the setting says.
import { COLORS, announce, emit, letterOf, on, state, surface } from './core.js';
import { changed, menuParts, selectionParts } from './boxes.js';
import { refreshMenu } from './menu.js';
import { settings } from './settings.js';

const KEYS = ['color', 'border'];
const COLOR_NAMES = {
  gray: 'Grey', red: 'Red', orange: 'Orange', yellow: 'Yellow', green: 'Green', teal: 'Teal', blue: 'Blue', purple: 'Purple', pink: 'Pink',
};
const LINE_NAMES = { auto: 'Automatic', none: 'No edge', solid: 'Solid', dashed: 'Dashed', dotted: 'Dotted' };

// ---------- showing ----------
// A group has a panel with a line of its own (groups.css), so this is about the other boxes.
const lineOf = ({ type, color, border }) => (type === 'group' ? 'none' : border || (color ? 'solid' : settings.boxBorder));

/** Show a box's edge as its data says, or as it would be with another style. */
function show({ box, el }, style = {}) {
  const look = { ...box, ...style };
  const set = (name, value) => { if (value) el.dataset[name] = value; else delete el.dataset[name]; };
  for (const key of KEYS) set(key, look[key]);
  const line = lineOf(look);
  set('edge', line === 'none' ? '' : line);
}

on('paint', (record) => { show(record); refreshMenu(); });
on('settings', () => { for (const record of state.boxes.values()) show(record); });
// Lines that should not get too thin when the canvas is zoomed out are sized by this.
on('zoom', (z) => surface.style.setProperty('--zoom', z));

// ---------- changing ----------
function restyle(ids, styleFor) {
  let any = false;
  for (const id of ids) {
    const record = state.boxes.get(id);
    if (!record) continue;
    const { box } = record;
    const style = styleFor(box);
    for (const key of KEYS) {
      if (!(key in style) || (box[key] || null) === (style[key] || null)) continue;
      if (style[key]) box[key] = style[key];
      else delete box[key];
      any = true;
    }
    emit('paint', record);
  }
  if (any) changed('Edge');
}

/** Give boxes a colour, a line or both: { color: 'blue', border: 'dashed' }. null takes it away. */
export function setStyle(ids, style) {
  restyle(ids, () => style);
}

// ---------- the menu ----------
// A colour nobody can see is of no use: choosing one shows an edge that was turned off.
const inColor = (color) => (box) => (color && box.border === 'none' && box.type !== 'group' ? { color, border: null } : { color });
const withLine = (border) => () => ({ border });

function edgeItems(ids) {
  const records = ids.map((id) => state.boxes.get(id)).filter(Boolean);
  // What all these boxes have in common, or undefined.
  const shared = (key) => {
    const values = new Set(records.map(({ box }) => box[key] || null));
    return values.size === 1 ? [...values][0] : undefined;
  };
  const row = (name, key, values, styleFor, draw) => ({
    row: name,
    keepOpen: true,
    preview: (choice) => { for (const r of records) show(r, choice ? styleFor(choice.value)(r.box) : {}); },
    choices: values.map((value) => ({
      ...draw(value), value, checked: shared(key) === value, action: () => restyle(ids, styleFor(value)),
    })),
  });
  return [
    { separator: true },
    { heading: 'Edge' },
    row('Edge colour', 'color', [null, ...COLORS], inColor, (color) => ({ label: COLOR_NAMES[color] || 'No colour', swatch: color })),
    row('Edge line', 'border', [null, 'none', 'solid', 'dashed', 'dotted'], withLine, (border) => ({ label: LINE_NAMES[border || 'auto'], line: border || 'auto' })),
    { separator: true },
  ];
}
menuParts.push((box) => edgeItems([box.id]));
selectionParts.push(edgeItems);

// ---------- keyboard ----------
// Cmd+Shift+E (Ctrl+Shift+E) goes through the lines, for the selected boxes or else the one
// that has the focus. (Cmd+Shift+B belongs to the browser: it shows the bookmarks bar.)
const CYCLE = [null, 'solid', 'dashed', 'dotted', 'none'];

document.addEventListener('keydown', (e) => {
  if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.altKey || letterOf(e) !== 'e') return;
  const at = document.activeElement;
  if (state.editing || at?.matches('input, textarea, select') || document.querySelector('dialog[open]')) return;
  const ids = state.selected.size ? [...state.selected] : [at?.closest('.box')?.dataset.id].filter(Boolean);
  if (!ids.length) return;
  e.preventDefault();
  const now = state.boxes.get(ids[0])?.box.border || null;
  const next = CYCLE[(CYCLE.indexOf(now) + 1) % CYCLE.length];
  setStyle(ids, { border: next });
  announce(`Edge: ${LINE_NAMES[next || 'auto'].toLowerCase()}`);
});

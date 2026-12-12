// Boxes on the canvas: building, changing, copying and removing them, and their menus.
import { MIN_W, STEP, TOP_GAP, announce, emit, newId, on, state, surface, toast } from './core.js';
import { clientToSurface, endedDrag, fitSurface, place, viewNow } from './canvas.js';
import { beginMove, beginResize, giveRoom, nudge, nudgeSize, settle } from './arrange.js';
import { buildEmbed, embedItems } from './embed.js';
import { commitEditing, startEdit } from './editor.js';
import { markDirty } from './save.js';
import { renderMarkdown, toggleTask } from './md.js';
import { createMenu } from './menu.js';

/** What each type of box is called and how it is built. groups.js adds "group".
 *  build(record) fills a framed box; mount(box) => record replaces the whole frame.
 *  A type that holds other boxes also has members(box) => ids (they are copied and deleted
 *  with it), duplicate(box) and deleted(box) => what to say when it is gone. */
export const kinds = {
  text: { label: 'text box', build: (record) => renderText(record.box), items: (box) => [{ label: 'Edit', action: () => startEdit(box) }] },
  html: { label: 'embedded file', build: buildEmbed, items: embedItems },
};

/** Other modules add to a box's menu by pushing a function (box) => [menu items]. */
export const menuParts = [];
/** The same for several selected boxes: (ids: string[]) => [menu items]. select.js shows them. */
export const selectionParts = [];

/** The person changed the page: save it soon, make room, and tell the other modules. Returns
 *  { label, undo }: history.js adds undo(), which takes back this change and nothing else. */
export function changed(label = '') {
  const change = { label };
  markDirty();
  fitSurface();
  emit('change', change);
  return change;
}

// ---------- building ----------
// Every type of box carries its colour and its own edge (if it has one) as attributes;
// app.css turns data-color into --tint, box-style.css draws the edge.
on('paint', ({ box, el }) => {
  for (const key of ['color', 'border']) {
    if (box[key]) el.dataset[key] = box[key];
    else delete el.dataset[key];
  }
});

// The usual frame: a bar with a handle and a menu above the box, its body, and a grip.
function frameBox(box, kind) {
  const el = document.createElement('article');
  el.className = `box box-${box.type}`;

  const bar = document.createElement('div');
  bar.className = 'box-bar';

  const handle = document.createElement('button');
  handle.type = 'button';
  handle.className = 'box-handle';
  handle.setAttribute('aria-label', `Move this ${kind.label}. Drag, or use the arrow keys. Delete removes it.`);
  handle.title = 'Drag to move (arrow keys also work)';
  // Six dots as one shape: a page may have hundreds of these.
  handle.innerHTML = '<svg viewBox="0 0 20 10" width="20" height="10" aria-hidden="true"><path d="M4 2.5h0m6 0h0m6 0h0m-12 5h0m6 0h0m6 0h0" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>';

  const menu = createMenu({ label: `Actions for this ${kind.label}`, items: () => boxMenuItems(box) });
  bar.append(handle, ...menu.nodes);
  bar.addEventListener('contextmenu', (e) => { e.preventDefault(); menu.openAt(e.clientX, e.clientY); });

  const body = document.createElement('div');
  body.className = 'box-body';

  const grip = document.createElement('button');
  grip.type = 'button';
  grip.className = 'box-resize';
  grip.setAttribute('aria-label', `Resize this ${kind.label}. Drag, or use the arrow keys.`);
  grip.title = 'Drag to resize (arrow keys also work)';

  el.append(bar, body, grip);

  handle.addEventListener('pointerdown', (e) => {
    beginMove(box.id, handle, e, (ids) => announce(ids.size > 1 ? `${ids.size} boxes moved` : `${kind.label} moved`));
  });
  handle.addEventListener('keydown', (e) => {
    const dir = { ArrowLeft: [-1, 0, 'left'], ArrowRight: [1, 0, 'right'], ArrowUp: [0, -1, 'up'], ArrowDown: [0, 1, 'down'] }[e.key];
    if (dir) {
      e.preventDefault();
      const step = e.shiftKey ? 1 : STEP;
      nudge(box.id, dir[0] * step, dir[1] * step);
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      announce(`Moved ${dir[2]}`);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      deleteBox(box);
    }
  });

  grip.addEventListener('pointerdown', (e) => beginResize(box.id, grip, e, null, () => announce(`${kind.label} resized`)));
  grip.addEventListener('keydown', (e) => {
    const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!dir) return;
    e.preventDefault();
    const step = e.shiftKey ? 1 : STEP;
    nudgeSize(box.id, dir[0] * step, dir[1] * step);
    announce(dir[0] + dir[1] > 0 ? 'Made larger' : 'Made smaller');
  });
  return { box, el, bar, menu, body, grip };
}

/** Put a box on the canvas. Changes nothing else: call `changed()` if the person did it. */
export function mountBox(box) {
  const kind = kinds[box.type];
  const record = kind.mount ? kind.mount(box) : frameBox(box, kind);
  record.el.dataset.id = box.id;
  state.boxes.set(box.id, record);
  place(record);
  kind.build?.(record);
  surface.append(record.el);
  emit('mount', record);
  emit('paint', record);
  return record;
}

export function renderText(box) {
  const record = state.boxes.get(box.id);
  const view = document.createElement('div');
  view.className = 'md';
  view.tabIndex = 0;
  renderMarkdown(view, box.text, {
    // Only the checkbox changes: what is open, playing or has the focus in the note stays so.
    onTask(line, checked) {
      box.text = toggleTask(box.text, line, checked);
      changed('Tick');
    },
  });
  // Click to edit, unless the click was on something that has its own job
  // (a link, a checkbox, a copy button) or was the end of selecting text.
  view.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.target.closest('a, button, input, summary, video, audio')) return;
    if (!document.getSelection().isCollapsed) return;
    startEdit(box, e);
  });
  view.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target === view) { e.preventDefault(); startEdit(box); }
  });
  // Images load after layout; the page may need to grow for them.
  view.addEventListener('load', fitSurface, true);
  record.body.replaceChildren(view);
  return view;
}

export function boxMenuItems(box) {
  return [
    ...kinds[box.type].items(box),
    { label: 'Duplicate', action: () => (kinds[box.type].duplicate ? kinds[box.type].duplicate(box) : duplicateBoxes([box.id])) },
    ...menuParts.flatMap((part) => part(box)),
    { label: 'Delete', danger: true, action: () => deleteBox(box) },
  ];
}

// ---------- adding, copying, removing ----------
/** Put a new box on the canvas, letting it join the group it lands in. If `anywhere` will do, it
 *  goes where it covers nothing, and is brought into view. */
export function addBox(box, anywhere = false) {
  if (anywhere) box.w = Math.max(MIN_W, Math.min(box.w, Math.round(viewNow().w) - 48));
  mountBox(box);
  if (anywhere) giveRoom([box.id]);
  settle('add', new Set([box.id]));
  fitSurface();
  return box;
}

export function addTextBox(x, y, text = '', width = 480) {
  return addBox({ id: newId(), type: 'text', x: Math.max(0, Math.round(x)), y: Math.max(TOP_GAP, Math.round(y)), w: width, text });
}

/** These boxes and the ones that go wherever they go: a group brings its members. */
export function withMembers(ids) {
  const records = [...ids].map((id) => state.boxes.get(id)).filter(Boolean);
  return new Set(records.flatMap(({ box }) => [box.id, ...(kinds[box.type].members?.(box) || [])]));
}

/** Copy boxes, a little down and to the right. Copies of a group's members join its copy. */
export function duplicateBoxes(ids, { dx = 24, dy = 24 } = {}) {
  const fresh = new Map([...withMembers(ids)].map((id) => [id, newId()]));
  for (const [id, copyId] of fresh) {
    const { box } = state.boxes.get(id);
    const copy = { ...structuredClone(box), id: copyId, x: box.x + dx, y: box.y + dy };
    if (fresh.has(copy.group)) copy.group = fresh.get(copy.group);
    mountBox(copy);
  }
  changed('Duplicate');
  const copies = [...fresh.values()];
  emit('copied', copies);
  return copies;
}

/** Take a box off the canvas. Changes nothing else: call `changed()` if the person did it. */
export function removeBox(id) {
  const record = state.boxes.get(id);
  if (!record) return;
  if (state.editing === id) state.editing = null;
  record.el.remove();
  state.boxes.delete(id);
  emit('unmount', record);
}

/** Delete boxes, with a way back. The boxes in a group go with it. */
export function deleteBoxes(ids, message, label = 'Delete') {
  for (const id of [...withMembers(ids)]) removeBox(id);
  const change = changed(label);
  change.withdraw = toast(message, change.undo && { label: 'Undo', run: change.undo });
}

export function deleteBox(box) {
  const said = kinds[box.type].deleted?.(box);
  deleteBoxes([box.id], said || (box.type === 'html' ? 'Embedded file removed from the page.' : 'Text box deleted.'));
}

// ---------- bringing the canvas in line with a list of boxes ----------
/** Show exactly these boxes, touching only what differs, so embedded files that did not
 *  change keep running. Used for undo and for changes that come from another device. */
export function showBoxes(next) {
  const keep = new Set(next.map((b) => b.id));
  for (const id of [...state.boxes.keys()]) if (!keep.has(id)) removeBox(id);
  for (const box of next) {
    let record = state.boxes.get(box.id);
    if (record && (record.box.type !== box.type || record.box.src !== box.src)) {
      removeBox(box.id);
      record = null;
    }
    if (!record) { mountBox(box); continue; }
    const old = record.box;
    const textChanged = old.text !== box.text;
    // Handlers hold on to the record's own box object, so change it in place.
    for (const key of Object.keys(old)) if (!(key in box)) delete old[key];
    Object.assign(old, box);
    place(record);
    if (box.type === 'text' && textChanged) renderText(old);
    emit('paint', record);
  }
  // Keep the file order: it is the order boxes are saved in.
  const records = next.map((b) => state.boxes.get(b.id));
  state.boxes.clear();
  for (const record of records) state.boxes.set(record.box.id, record);
  fitSurface();
}

// ---------- starting a text box ----------
document.getElementById('add-text').addEventListener('click', () => {
  if (!state.current) return;
  commitEditing();
  startEdit(addBox({ id: newId(), type: 'text', x: 0, y: 0, w: 480, text: '' }, true));
});

// Click an empty spot to type there.
surface.addEventListener('click', (e) => {
  const drag = endedDrag();
  if (e.target !== surface || !state.current || drag) return;
  const at = clientToSurface(e.clientX, e.clientY);
  startEdit(addTextBox(at.x - 12, at.y - 14));
});

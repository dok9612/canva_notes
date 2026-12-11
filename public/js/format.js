// The page file format. A page is one Markdown file. Each box is a block introduced by a
// comment line, followed by that box's Markdown:
//   <!-- box id=ab12 x=80 y=120 w=480 -->
// An embedded HTML file is a box of type=html whose body is an Obsidian-style embed,
// ![[assets/file.html]]. A group is a box of type=group with a title and a size; the boxes
// in it say group=<its id> and keep their own place on the canvas:
//   <!-- box id=g1 x=40 y=40 w=900 h=600 type=group title="Sprint ideas" color=blue -->
//   <!-- box id=a1 x=80 y=120 w=480 color=red border=dashed group=g1 -->
import { BORDERS, COLORS, MIN_H, MIN_W, TOP_GAP, ZOOM_MAX, ZOOM_MIN, clamp, newId } from './util.js';

const MARKER = /^<!-- box (.*?) -->\s*$/;
const ATTR = /([a-zA-Z][\w-]*)=("[^"]*"|\S+)/g;
const KNOWN = new Set(['id', 'x', 'y', 'w', 'h', 'zoom', 'type', 'title', 'collapsed', 'color', 'border', 'group']);
const TYPES = new Set(['text', 'html', 'group']);

/** A group's title on one line, without the characters that would end the comment or the quotes. */
export const cleanTitle = (title) => String(title ?? '')
  .replace(/[\u0000-\u001f]+/g, ' ').replace(/"/g, '”').replace(/--+/g, '–').trim().slice(0, 120);

function num(value, fallback, min) {
  const n = value === undefined || value === '' ? NaN : Number(value);
  return Number.isFinite(n) ? Math.max(min, n) : fallback;
}

/** A page file's text -> its boxes. A file with no box lines is one text box. */
export function parsePage(content) {
  const blocks = [];
  const loose = [];
  let current = null;
  for (const line of content.replace(/\r\n?/g, '\n').split('\n')) {
    const match = MARKER.exec(line);
    if (match) {
      current = { attrs: {}, extra: [], lines: [] };
      for (const [raw, name, value] of match[1].matchAll(ATTR)) {
        // Attributes this version does not know are kept and written back as they were.
        if (KNOWN.has(name)) current.attrs[name] = value.replace(/^"|"$/g, '');
        else current.extra.push(raw);
      }
      blocks.push(current);
    } else {
      (current ? current.lines : loose).push(line.startsWith('\\<!-- box ') ? line.slice(1) : line);
    }
  }
  // A box that has no id, or the id of a box before it (a copy made in another program), gets
  // one that is the same every time the file is read, on every device: that is how a change
  // made elsewhere finds the box it belongs to.
  const taken = new Set(blocks.map(({ attrs }) => attrs.id));
  const idLike = (name) => {
    let id = name;
    for (let n = 2; taken.has(id); n += 1) id = `${name}-${n}`;
    taken.add(id);
    return id;
  };
  const boxes = [];
  const seen = new Set();
  const looseText = loose.join('\n').trim();
  if (looseText) boxes.push({ id: idLike('note'), type: 'text', x: 72, y: 64, w: 560, text: looseText });
  for (const { attrs, extra, lines } of blocks) {
    const text = lines.join('\n').replace(/^\n+/, '').replace(/\s+$/, '');
    const box = {
      id: attrs.id && !seen.has(attrs.id) ? attrs.id : idLike(attrs.id || 'box'),
      type: 'text',
      x: num(attrs.x, 72, 0), y: num(attrs.y, 64, TOP_GAP), w: num(attrs.w, 480, MIN_W), text,
    };
    const embed = /^!\[\[(.+?)\]\]\s*$/.exec(text);
    if (attrs.type === 'html' && embed) {
      box.type = 'html';
      box.src = embed[1];
      box.h = num(attrs.h, 320, MIN_H);
      box.zoom = clamp(num(attrs.zoom, 1, ZOOM_MIN), ZOOM_MIN, ZOOM_MAX);
    } else if (attrs.type === 'group') {
      box.type = 'group';
      box.title = cleanTitle(attrs.title);
      box.w = num(attrs.w, 560, MIN_W);
      box.h = num(attrs.h, 360, MIN_H);
      if (attrs.collapsed === '1') box.collapsed = true;
    } else if (attrs.h !== undefined) {
      // A text box is as tall as its text, or at least this tall.
      box.h = num(attrs.h, MIN_H, 24);
    }
    if (attrs.type && !TYPES.has(attrs.type)) extra.unshift(`type=${attrs.type}`);
    if (COLORS.includes(attrs.color)) box.color = attrs.color;
    if (BORDERS.includes(attrs.border)) box.border = attrs.border;
    if (attrs.group) box.group = attrs.group;
    if (extra.length) box.extra = extra;
    seen.add(box.id);
    boxes.push(box);
  }
  // A box whose group is gone (or that claims to be in itself, or in a box) is in no group.
  const groups = new Set(boxes.filter((b) => b.type === 'group').map((b) => b.id));
  for (const box of boxes) if (box.group && (box.type === 'group' || !groups.has(box.group))) delete box.group;
  return boxes;
}

/** Boxes -> the page file's text. Boxes with nothing new in them come out exactly as before. */
export function serializeBoxes(boxes) {
  const out = [];
  for (const box of boxes) {
    if (box.type === 'text' && !box.text.trim()) continue;
    const attrs = [`id=${box.id}`, `x=${Math.round(box.x)}`, `y=${Math.round(box.y)}`, `w=${Math.round(box.w)}`];
    if (box.h) attrs.push(`h=${Math.round(box.h)}`);
    if (box.type === 'html' && box.zoom && box.zoom !== 1) attrs.push(`zoom=${box.zoom}`);
    if (box.type !== 'text') attrs.push(`type=${box.type}`);
    if (box.type === 'group') {
      attrs.push(`title="${cleanTitle(box.title)}"`);
      if (box.collapsed) attrs.push('collapsed=1');
    }
    if (box.color) attrs.push(`color=${box.color}`);
    if (box.border) attrs.push(`border=${box.border}`);
    if (box.group) attrs.push(`group=${box.group}`);
    if (box.extra) attrs.push(...box.extra);
    const body = box.type === 'html' ? `![[${box.src}]]`
      : (box.text || '').split('\n').map((l) => (l.startsWith('<!-- box ') ? `\\${l}` : l)).join('\n');
    out.push(`<!-- box ${attrs.join(' ')} -->\n${body}${body ? '\n' : ''}`);
  }
  return out.join('\n');
}

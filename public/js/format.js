// The page file format. A page is one Markdown file. Each box is a block introduced by a
// comment line, followed by that box's Markdown:
//   <!-- box id=ab12 x=80 y=120 w=480 -->
// An embedded HTML file is a box of type=html whose body is an Obsidian-style embed,
// ![[assets/file.html]]. A group is a box of type=group with a title and a size; the boxes
// in it say group=<its id> and keep their own place on the canvas:
//   <!-- box id=g1 x=40 y=40 w=900 h=600 type=group title="Sprint ideas" color=blue -->
//   <!-- box id=a1 x=80 y=120 w=480 color=red border=dashed group=g1 -->
import {
  BORDERS, COLORS, GROUP_HEAD, GROUP_MAX, GROUP_MIN_W, GROUP_PAD, MIN_H, MIN_W, TOP_GAP, ZOOM_MAX, ZOOM_MIN, clamp,
} from './util.js';

const MARKER = /^<!-- box (.*?) -->\s*$/;
// A word without a "=" is taken whole, or a very long one would be gone through from each letter.
const ATTR = /([a-zA-Z][\w-]*)=("[^"]*"|\S+)|[a-zA-Z][\w-]*/g;
const KNOWN = new Set(['id', 'x', 'y', 'w', 'h', 'zoom', 'type', 'title', 'collapsed', 'color', 'border', 'group']);
const TYPES = new Set(['text', 'html', 'group']);
// A line of a note that reads like the beginning of a box is written with a backslash before it.
const LOOKS_LIKE_BOX = /^\\*<!-- box /;

/** A group's title on one line, without the characters that would end the line, the comment
 *  or the quotes (straight quotes become “curly” ones). Cut by whole characters, so an
 *  emoji is never left in half. */
export const cleanTitle = (title) => [...String(title ?? '')
  .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim()
  .replace(/(^|[\s([{‘])"/g, '$1“').replace(/"/g, '”').replace(/--+/g, '–')]
  .slice(0, 120).join('').trimEnd();

/** What a text is about, to call a box by: its first line with words in it, without the
 *  Markdown and no longer than about `most` characters. */
export function firstWords(text, most = 50) {
  // Not the whole of a long text: brackets alone, say, would keep the app busy for seconds.
  for (const line of text.slice(0, 5000).split('\n')) {
    const words = line.slice(0, 500)
      .replace(/^\s*(`{3,}|~{3,}).*/, '') // where a block of code begins
      .replace(/(!?)\[\[([^\]]*)\]\]/g, (_all, shown, to) => (shown ? to.split('|')[0].split('/') : to.split('|')).at(-1))
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/^[\s>]*(?:#{1,6}\s|(?:[-*+]|\d+[.)])\s)?\s*(?:\[[ xX]\]\s)?/, '')
      .replace(/<\/?[a-z][^>]*>|[*`~|$]+|={2,}/gi, ' ')
      .replace(/\s+/g, ' ').trim();
    if (!/[\p{L}\p{N}]/u.test(words)) continue;
    const cut = [...words].slice(0, most + 1).join('');
    return cut === words ? words : `${cut.replace(/\s+\S*$/, '')}…`;
  }
  return '';
}

// No further away than the canvas goes (see canvas.js). With a box at 1e300 no sum comes out
// right any more, and laying the page out on paper does not end.
const FAR = 8_000_000;
function num(value, fallback, min) {
  const n = value === undefined || value === '' ? NaN : Number(value);
  return Number.isFinite(n) ? Math.min(FAR, Math.max(min, n)) : fallback;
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
        if (!name) continue;
        // Attributes this version does not know are kept and written back as they were.
        if (KNOWN.has(name)) current.attrs[name] = value.replace(/^"|"$/g, '');
        else current.extra.push(raw);
      }
      blocks.push(current);
    } else {
      (current ? current.lines : loose).push(line[0] === '\\' && LOOKS_LIKE_BOX.test(line) ? line.slice(1) : line);
    }
  }
  // A box that has no id, or the id of a box before it (a copy made in another program), gets
  // one that is the same every time the file is read, on every device: that is how a change
  // made elsewhere, or a link, finds the box it belongs to.
  const taken = new Set(blocks.map(({ attrs }) => attrs.id)); // in the file, or given out here
  const idLike = (name) => {
    let id = name;
    let n = next.get(name) || 2;
    for (; taken.has(id); n += 1) id = `${name}-${n}`;
    next.set(name, n);
    taken.add(id);
    return id;
  };
  const boxes = [];
  const times = new Map();  // an id in the file -> how many boxes had it so far
  const groups = new Map(); // an id in the file -> the groups that have it
  const members = [];       // boxes that name a group
  const next = new Map();   // a name -> the number to go on with, as thousands of boxes may have it
  const looseText = loose.join('\n').trim();
  if (looseText) boxes.push({ id: idLike('note'), type: 'text', x: 72, y: 64, w: 560, text: looseText });
  for (const { attrs, extra, lines } of blocks) {
    const text = lines.join('\n').replace(/^\n+/, '').trimEnd();
    const nth = (attrs.id && times.get(attrs.id)) || 0; // 1 for the second box with its id
    times.set(attrs.id, nth + 1);
    const box = {
      id: attrs.id && !nth ? attrs.id : idLike(attrs.id || 'box'),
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
      box.w = Math.min(GROUP_MAX, num(attrs.w, 560, GROUP_MIN_W));
      box.h = Math.min(GROUP_MAX, num(attrs.h, 360, MIN_H));
      if (attrs.collapsed === '1') box.collapsed = true;
      groups.set(attrs.id, [...(groups.get(attrs.id) || []), box]);
    } else if (attrs.h !== undefined) {
      // A text box is as tall as its text, or at least this tall.
      box.h = num(attrs.h, MIN_H, 24);
    }
    if (attrs.type && !TYPES.has(attrs.type)) extra.unshift(`type=${attrs.type}`);
    if (COLORS.includes(attrs.color)) box.color = attrs.color;
    if (BORDERS.includes(attrs.border)) box.border = attrs.border;
    if (extra.length) box.extra = extra;
    if (attrs.group && box.type !== 'group') members.push({ box, named: attrs.group, nth });
    boxes.push(box);
  }
  // A box whose group is gone (or is not a group) is in no group. Where a whole group was
  // copied inside the file, both have the same id: the copy got a new one above, and the
  // copies of its boxes go with it.
  for (const { box, named, nth } of members) {
    const same = groups.get(named);
    if (same) box.group = (same[nth] || same[0]).id;
  }
  return boxes.flatMap((box) => (box.type === 'group' ? [box, ...strayText(box, boxes, idLike)] : [box]));
}

// A group has no text of its own. Text under its line (another program put it there) is kept
// as a note below the group's boxes, with the frame made taller to hold it.
function strayText(group, boxes, idLike) {
  const { text } = group;
  group.text = '';
  if (!text) return [];
  const w = Math.max(MIN_W, group.w - 2 * GROUP_PAD);
  const lines = text.split('\n').reduce((n, line) => n + Math.max(1, Math.ceil((line.length * 8) / (w - 26))), 0);
  const top = boxes.some((b) => b.group === group.id) ? group.h + TOP_GAP - GROUP_PAD : GROUP_HEAD;
  group.h = Math.min(GROUP_MAX, Math.max(group.h, top + lines * 24 + 16 + GROUP_PAD));
  return [{ id: idLike(`${group.id}-text`), type: 'text', x: group.x + GROUP_PAD, y: group.y + top, w, text, group: group.id }];
}

// An id somebody wrote by hand may have a space in it.
const idValue = (id) => (/\s/.test(id) ? `"${id}"` : id);

/** Boxes -> the page file's text. Boxes with nothing new in them come out exactly as before. */
export function serializeBoxes(boxes) {
  const out = [];
  for (const box of boxes) {
    if (box.type === 'text' && !box.text.trim()) continue;
    const attrs = [`id=${idValue(box.id)}`, `x=${Math.round(box.x)}`, `y=${Math.round(box.y)}`, `w=${Math.round(box.w)}`];
    if (box.h) attrs.push(`h=${Math.round(box.h)}`);
    if (box.type === 'html' && box.zoom && box.zoom !== 1) attrs.push(`zoom=${box.zoom}`);
    if (box.type !== 'text') attrs.push(`type=${box.type}`);
    if (box.type === 'group') {
      attrs.push(`title="${cleanTitle(box.title)}"`);
      if (box.collapsed) attrs.push('collapsed=1');
    }
    if (box.color) attrs.push(`color=${box.color}`);
    if (box.border) attrs.push(`border=${box.border}`);
    if (box.group) attrs.push(`group=${idValue(box.group)}`);
    if (box.extra) attrs.push(...box.extra);
    const body = box.type === 'html' ? `![[${box.src}]]`
      : (box.text || '').split('\n').map((l) => (LOOKS_LIKE_BOX.test(l) ? `\\${l}` : l)).join('\n');
    out.push(`<!-- box ${attrs.join(' ')} -->\n${body}${body ? '\n' : ''}`);
  }
  return out.join('\n');
}

// ---------- one box as text ----------
function split(text) {
  const end = text.indexOf('\n');
  const attrs = new Map([...MARKER.exec(text.slice(0, end))[1].matchAll(ATTR)].map(([raw, name]) => [name, raw]));
  return { attrs, body: text.slice(end + 1) };
}

/** A box as it was once, with a later change made in it too: `from` and `to` are the box before
 *  and after that change. Where it is, how large, its text and every other attribute count by
 *  themselves. All three are one box's text, as serializeBoxes writes it. */
export function alsoChanged(text, from, to) {
  if (text === from) return to;
  const [old, was, is] = [text, from, to].map(split);
  const together = [['x', 'y', 'group'], ['w', 'h']];
  const differs = (name) => (together.find((names) => names.includes(name)) || [name]).some((n) => was.attrs.get(n) !== is.attrs.get(n));
  const names = new Set([...KNOWN, ...old.attrs.keys(), ...is.attrs.keys()]);
  const attrs = [...names].map((name) => (differs(name) ? is : old).attrs.get(name)).filter(Boolean);
  return `<!-- box ${attrs.join(' ')} -->\n${(was.body === is.body ? old : is).body}`;
}

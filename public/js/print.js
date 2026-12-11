// Printing the open page, or saving it as a PDF: the boxes alone, in light colours, each in
// its place, scaled to fit the width of the paper. A tall page runs over several sheets and
// is cut between boxes where it can be. The browser's own Print command gives the same.
// The looks are in the print part of css/transfer.css; this works out the measures, which
// only count on paper, so they can stay on the elements afterwards.
import { state, surface } from './core.js';
import { commitEditing } from './editor.js';
import { rectOf } from './arrange.js';
import { go } from './pages.js';

const MM = 96 / 25.4;
const MARGIN = 10;
// Where people print on Letter; everywhere else it is A4. A printer with other paper in it
// scales the sheet to fit.
const LETTER = new Set(['US', 'CA', 'MX', 'PH', 'CO', 'VE', 'CL', 'CR', 'GT', 'PA', 'DO', 'PR']);

/** The sheet to print on, the room on it in pixels, and the style rule that asks for it. */
function paper(across) {
  let region = '';
  try { region = new Intl.Locale(navigator.language).region; } catch { /* an odd language tag */ }
  const [name, ...sides] = LETTER.has(region) ? ['letter', 215.9, 279.4] : ['A4', 210, 297];
  const [w, h] = (across ? sides.reverse() : sides).map((side) => side * MM);
  const room = { w: Math.floor(w - 2 * MARGIN * MM), h: Math.floor(h - 2 * MARGIN * MM) };
  // Chrome makes the room on a sheet a whole number of pixels, rounding up. Ask for a little
  // less than `room.h`, so that every sheet starts exactly where it is worked out to start.
  const margins = `${(h - room.h + 0.25) / 2}px ${(w - room.w) / 2}px`;
  return { ...room, rule: `@page { size: ${name} ${across ? 'landscape' : 'portrait'}; margin: ${margins}; }` };
}

/**
 * Where each sheet starts, in canvas units. A cut moves up until it goes through none of
 * these rectangles, unless that leaves half of the sheet empty.
 */
export function sheetStarts(rects, top, bottom, height) {
  const starts = [top];
  while (bottom - starts.at(-1) > height) {
    const start = starts.at(-1);
    let cut = start + height;
    let hit;
    while ((hit = rects.find((r) => r.y < cut && r.y + r.h > cut))) cut = hit.y;
    starts.push(cut > start + height / 2 ? cut : start + height);
  }
  return starts;
}

const pageRule = document.createElement('style');

/** The boxes that show, and the rectangle around them. The line around a box runs one unit outside it. */
function boxesNow() {
  const items = [...state.boxes.values()].map((record) => ({ ...rectOf(record), box: record.box, el: record.el })).filter((r) => r.w);
  const left = Math.min(...items.map((r) => r.x)) - 1;
  const right = Math.max(...items.map((r) => r.x + r.w)) + 1;
  return { items, left, width: right - left, top: Math.min(...items.map((r) => r.y)), bottom: Math.max(...items.map((r) => r.y + r.h)) };
}

function measure() {
  commitEditing();
  const { items, width, top, bottom } = boxesNow();
  if (!items.length) return;
  let sheet = paper(false);
  if (width > sheet.w && width > bottom - top) sheet = paper(true);
  // Scaled down to fit, never up.
  const zoom = Math.min(1, sheet.w / width);
  surface.style.setProperty('--print-zoom', zoom);
  // Measured at the zoom of the paper: a thin line is never less than a pixel, so the
  // smaller the boxes are drawn, the more room their lines take in them.
  surface.classList.add('as-printed');
  layOut(sheet, zoom);
  surface.classList.remove('as-printed');
  pageRule.textContent = sheet.rule;
  document.head.append(pageRule);
}
window.addEventListener('beforeprint', measure);

function layOut(sheet, zoom) {
  const { items, left, width, top, bottom } = boxesNow();
  const height = sheet.h / zoom;
  // A group may be cut, but not between its title and its first box.
  const uncut = (r) => {
    if (r.box.type !== 'group') return r;
    const first = Math.min(...items.filter(({ box }) => box.group === r.box.id).map(({ y }) => y));
    return { ...r, h: Math.min(r.h, Math.max(40, first + 1 - r.y)) };
  };
  // A box taller than a sheet has to be cut: the browser breaks its text between two lines.
  const whole = items.map(uncut).filter((r) => r.h <= height - 2);
  // One unit is kept free at the top and the bottom, for what rounding may do to a hairline.
  const starts = sheetStarts(whole, top, bottom, height - 2);
  const onPaper = (y) => {
    const i = starts.findLastIndex((start) => start <= y);
    return i * height + 1 + y - starts[i];
  };

  const set = (el, name, value) => el.style.setProperty(`--print-${name}`, value);
  set(surface, 'w', `${width}px`);
  set(surface, 'h', `${onPaper(bottom - 1) + 1}px`);
  for (const { el, box, x, y, h } of items) {
    set(el, 'x', `${x - left}px`);
    set(el, 'y', `${onPaper(y)}px`);
    set(el, 'h', `${onPaper(y + h - 1) + 1 - onPaper(y)}px`);
    if (box.type === 'html') set(el, 'embed', zoom * (box.zoom || 1));
  }
  // Paper does not scroll: code, tables and formulas wider than their box are made smaller.
  for (const el of surface.querySelectorAll('.md pre, .md .table-wrap, .md .math-block')) {
    const fits = el.scrollWidth <= el.clientWidth;
    el.classList.toggle('print-fit', !fits);
    if (!fits) set(el, 'fit', Math.max(0.4, 0.95 * el.clientWidth / el.scrollWidth));
  }
}

export const canPrint = typeof window.print === 'function';

/** Wait for things to load, but not for ever: what is missing does not hold up the rest. */
const loaded = (waits) => Promise.race([Promise.allSettled(waits), new Promise((done) => { setTimeout(done, 5000); })]);

/** Print a page, opening it first if it is not the open one. */
export async function printPage(id = state.current) {
  commitEditing();
  if (id !== state.current) {
    await go(id);
    if (id !== state.current) return; // it could not be opened, and the app has said so
    await loaded([...surface.querySelectorAll('iframe')].map((frame) => new Promise((done) => { frame.addEventListener('load', done, { once: true }); })));
  }
  await loaded([...surface.querySelectorAll('img')].map((img) => {
    img.loading = 'eager';
    return img.decode();
  }));
  window.print();
}

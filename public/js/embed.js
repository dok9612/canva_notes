// Embedded HTML files: the frame they run in, their zoom, and their part of the box menu.
import {
  ZOOM_MAX, ZOOM_MIN, announce, baseName, clamp, nextZoomStep, on, state, surface, wheelChange, zoomLevel,
} from './core.js';
import { embedUrl } from './api.js';
import { settings } from './settings.js';
import { changed, nameBox } from './boxes.js';

// Scripts in an embedded file run, but without same-origin access: the frame gets
// an opaque origin and cannot touch the app, the notes API, or other notes.
const EMBED_SANDBOX = 'allow-scripts allow-forms allow-modals allow-popups allow-pointer-lock allow-downloads';

// Embedded pages that have their own dark and light styles are shown in the app's
// theme. "Match this device" needs nothing: such pages follow it by themselves.
export function frameSrc(box) {
  const scheme = settings.embedTheme && settings.theme !== 'system' ? settings.theme : '';
  return embedUrl(fileOf(box)) + (scheme ? `?scheme=${scheme}` : '');
}
// Another program may have given it a title: ![[file|title]], as in a link.
const fileOf = ({ src }) => src.split('|')[0].trim();
const titleOf = ({ src }) => src.split('|').slice(1).join('|').trim() || baseName(src);

export function buildEmbed(record) {
  const { box } = record;
  nameBox(record, baseName(box.src));
  const badge = document.createElement('button');
  badge.type = 'button';
  badge.className = 'zoom-badge';
  badge.hidden = true;
  badge.addEventListener('click', () => setZoom(box, 1));
  record.menu.trigger.before(badge);

  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', EMBED_SANDBOX);
  frame.setAttribute('allow', 'fullscreen; clipboard-write');
  frame.referrerPolicy = 'no-referrer';
  frame.title = titleOf(box);
  frame.src = frameSrc(box);
  record.body.append(frame);
  record.badge = badge;
  record.frame = frame;
}

export function embedItems(box) {
  const zoom = box.zoom || 1;
  return [
    { label: 'Reload', action: () => { const f = state.boxes.get(box.id)?.frame; if (f) f.src = frameSrc(box); } },
    { label: 'Open in new tab', action: () => window.open(frameSrc(box), '_blank', 'noopener') },
    { label: 'Zoom in', disabled: zoom >= ZOOM_MAX, action: () => zoomStep(box, 1) },
    { label: 'Zoom out', disabled: zoom <= ZOOM_MIN, action: () => zoomStep(box, -1) },
    { label: `Actual size${zoom === 1 ? '' : ` (now ${Math.round(zoom * 100)}%)`}`, disabled: zoom === 1, action: () => setZoom(box, 1) },
  ];
}

// A change of theme reloads only the frames whose address it changes.
on('settings', () => {
  for (const { frame, box } of state.boxes.values()) {
    if (!frame) continue;
    const src = frameSrc(box);
    if (frame.getAttribute('src') !== src) frame.src = src;
  }
});

// ---------- zoom ----------
// Pinch, Cmd+scroll or Cmd+plus/minus/0 over an embedded file zooms that file the
// way Chrome zooms a page. Its zoom is saved with the page (zoom=1.25).
/** Safari leaves what is in a frame as large as it was, whatever the CSS zoom. Where the canvas
 *  is scaled for that reason (see zoom.js), the frame gets that much less room and is drawn
 *  larger, which comes to the same. */
function drawZoom({ style }, z) {
  if (!surface.classList.contains('scaled')) { style.zoom = z === 1 ? '' : String(z); return; }
  style.width = style.height = z === 1 ? '' : `${100 / z}%`;
  style.scale = z === 1 ? '' : String(z);
}

function applyZoom(record) {
  const z = record.box.zoom || 1;
  if (record.frame) drawZoom(record.frame, z);
  if (record.badge) {
    record.badge.hidden = z === 1;
    record.badge.textContent = `${Math.round(z * 100)}%`;
    record.badge.title = `Zoomed to ${Math.round(z * 100)}%. Click for 100%.`;
    record.badge.setAttribute('aria-label', `Zoom ${Math.round(z * 100)}%. Reset to 100%`);
  }
}

function flashZoom(record) {
  let flash = record.el.querySelector('.zoom-flash');
  if (!flash) {
    flash = document.createElement('div');
    flash.className = 'zoom-flash';
    flash.setAttribute('aria-hidden', 'true');
    record.el.append(flash);
  }
  flash.textContent = `${Math.round((record.box.zoom || 1) * 100)}%`;
  flash.classList.add('show');
  clearTimeout(record.flashTimer);
  record.flashTimer = setTimeout(() => flash.classList.remove('show'), 900);
}
on('paint', (record) => { if (record.frame) applyZoom(record); });

export function setZoom(box, value) {
  const record = state.boxes.get(box.id);
  if (!record?.frame) return;
  // The running value is kept between pinch events, so small ones add up.
  record.zoomRaw = clamp(value, ZOOM_MIN, ZOOM_MAX);
  const z = zoomLevel(value, ZOOM_MIN, ZOOM_MAX);
  if (z === (box.zoom || 1)) return;
  box.zoom = z;
  applyZoom(record);
  flashZoom(record);
  changed('Zoom');
  announce(`Zoom ${Math.round(z * 100)}%`);
}

export function zoomStep(box, dir) {
  if (dir === 0) return setZoom(box, 1);
  const next = nextZoomStep(box.zoom || 1, dir, ZOOM_MIN, ZOOM_MAX);
  if (next) setZoom(box, next);
}

export function wheelZoom(box, dy) {
  const change = wheelChange(dy);
  if (change.step) zoomStep(box, change.step);
  else setZoom(box, (state.boxes.get(box.id)?.zoomRaw ?? box.zoom ?? 1) * change.factor);
}

window.addEventListener('message', (e) => {
  const d = e.data;
  if (!d || d.canvasNotes !== 1 || !d.zoom) return;
  const record = [...state.boxes.values()].find((r) => r.frame && r.frame.contentWindow === e.source);
  if (!record) return;
  if (d.zoom === 'wheel') {
    // The embed measures in its own, zoomed pixels (its zoom times the canvas zoom);
    // bring that back to screen pixels.
    wheelZoom(record.box, (Number(d.dy) || 0) * (record.box.zoom || 1) * state.zoom);
  } else if (d.zoom === 'pinch') {
    setZoom(record.box, (record.zoomRaw ?? record.box.zoom ?? 1) * (Number(d.by) || 1));
  } else {
    zoomStep(record.box, { in: 1, out: -1, reset: 0 }[d.zoom] ?? 0);
  }
});

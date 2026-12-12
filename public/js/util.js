// Constants and small helpers with no ties to the page, so tests can load them in Node.

export const MIN_W = 140;
export const MIN_H = 80;
export const TOP_GAP = 30; // room for the bar that sits above each box
export const STEP = 15;    // one press of an arrow key, in canvas units
export const GROUP_HEAD = 60;    // room at the top of a group for its header and the bar of its first box
export const GROUP_PAD = 24;     // room between a group's edge and its boxes
export const GROUP_MIN_W = 220;  // enough for a group's header
export const GROUP_MAX = 60_000; // the widest and tallest a group can be
export const ZOOM_MIN = 0.25; // an embedded file's own zoom
export const ZOOM_MAX = 5;

// Colours a box's edge or a group can have, as written in the page file (color=blue).
// app.css gives each one a value that reads well in the dark and the light theme.
export const COLORS = ['gray', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink'];
// How a box's edge is drawn (border=dashed). Left out, a box follows the setting.
export const BORDERS = ['none', 'solid', 'dashed', 'dotted'];

export const newId = () => Math.random().toString(36).slice(2, 10);
export const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
export const baseName = (p) => p.split('/').pop();
/** The letter of a key press, also while the keyboard is set to another alphabet. */
export const letterOf = (e) => (/^[a-z]$/i.test(e.key) ? e.key : (e.code || '').replace(/^Key/, '')).toLowerCase();

/** A letter of Hebrew, Arabic or another script that runs from right to left. */
export const RIGHT_TO_LEFT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/;

// ---------- zoom levels, shared by the canvas and embedded files ----------
// Chrome's own zoom levels, used by Cmd+plus/minus and a mouse-wheel notch.
const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];

/** Whole percents, with a slight catch at 100% so a pinch can stop right there. */
export function zoomLevel(value, min, max) {
  const z = Math.round(clamp(value, min, max) * 100) / 100;
  return Math.abs(z - 1) < 0.03 ? 1 : z;
}

export function nextZoomStep(z, dir, min, max) {
  const steps = ZOOM_STEPS.filter((s) => s >= min && s <= max);
  return dir > 0 ? steps.find((s) => s > z + 0.001) : [...steps].reverse().find((s) => s < z - 0.001);
}

/** A mouse-wheel notch is one zoom step; a pinch or smooth scroll is a factor. */
export function wheelChange(dy) {
  // (A notch from a zoomed embed comes back as 99.99999 or so, hence the rounding.)
  const whole = Math.round(dy);
  if (Math.abs(whole) >= 50 && Math.abs(dy - whole) < 0.01) return { step: dy < 0 ? 1 : -1 };
  return { factor: clamp(Math.exp(-dy / 100), 0.5, 2) };
}

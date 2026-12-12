// The keyboard: shortcuts, and moving the focus through a list with the arrow keys, Home
// and End, or by typing the first letters of a name.
import { fold } from './ids.js';

export const MAC = /^(Mac|iP)/.test(navigator.platform);

/** What these keys are called on this computer, for the text people read. */
export const CMD = MAC ? 'Cmd' : 'Ctrl';
export const ALT = MAC ? 'Option' : 'Alt';

/** Cmd on a Mac, Ctrl elsewhere, with nothing else held. (Ctrl+K and Ctrl+P edit text on a Mac.) */
export const isCommand = (e) => !e.altKey && !e.shiftKey && (MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey);

/** Whether a key was pressed, also when the keyboard is set to write Korean, Russian, Greek, … */
export const isKey = (e, key, code) => e.key.toLowerCase() === key || (e.code === code && !/^[ -~]$/.test(e.key));

const PAUSE = 700; // ms without a key, after which typing starts a new name

/**
 * A function (event, items, current) => the item to focus, or null when the key is not for
 * moving around. `labelOf(item)` is the text that typing is matched against.
 */
export function listKeys(labelOf = (item) => item.textContent) {
  let typed = '';
  let last = 0;

  function jump(e, items, at) {
    if (e.timeStamp - last > PAUSE) typed = '';
    // Space is part of a name only once a name has been started.
    if (e.key === ' ' && !typed) return null;
    last = e.timeStamp;
    typed += fold(e.key);
    // The same letter over and over walks through the names that begin with it.
    const letter = [...typed].every((c) => c === typed[0]) ? typed[0] : null;
    const from = letter ? at + 1 : Math.max(at, 0);
    const around = [...items.slice(from), ...items.slice(0, from)];
    return around.find((item) => fold(labelOf(item)).startsWith(letter || typed)) || items[at] || null;
  }

  return (e, items, current) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return null;
    const at = items.indexOf(current);
    if (e.key === 'ArrowDown') return items[at + 1] || items[at];
    if (e.key === 'ArrowUp') return items[at - 1] || items[at];
    if (e.key === 'Home') return items[0];
    if (e.key === 'End') return items[items.length - 1];
    return [...e.key].length === 1 ? jump(e, items, at) : null;
  };
}

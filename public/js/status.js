// The word or two in the top bar about saving, and what a screen reader hears of it.
import { announce, statusEl, toast } from './core.js';

const CALM = 400; // "Saved" comes this much later, so that the text is steady while somebody types (ms)

// Not after every few words: what matters is read out below.
statusEl.setAttribute('aria-live', 'off');

// The start of the text, and the rest of it where there is room (see sync.css).
function words({ unsaved, kept, offline, signIn, refused, saved }) {
  if (!unsaved) return [signIn ? 'Signed out' : offline ? 'Offline' : saved ? 'Saved' : ''];
  if (signIn) return ['Not saved', '. Please sign in.'];
  if (offline) return ['Offline', kept ? '. Your changes are kept here and will be saved.' : '. Your changes are not saved yet.'];
  if (refused) return ['Not saved', kept ? '. Your changes are kept here.' : ''];
  return ['Saving…'];
}

let calmTimer = 0;
let saidOffline = false;

/**
 * @param {object} now
 * @param {boolean} now.unsaved  something is not with the server yet
 * @param {boolean} now.kept     … but this browser has a copy of it
 * @param {boolean} now.offline  the server cannot be reached
 * @param {boolean} now.signIn   the server wants the password first
 * @param {boolean} now.refused  the server does not take it, for a reason the person was told
 * @param {boolean} now.saved    something was saved since the page was opened
 */
export function showStatus(now) {
  const [text, rest = ''] = words(now);
  clearTimeout(calmTimer);
  if (text === 'Saved' && statusEl.textContent === 'Saving…' && !now.calm) {
    calmTimer = setTimeout(showStatus, CALM, { ...now, calm: true });
    return;
  }
  if (statusEl.textContent !== text + rest) {
    const more = document.createElement('span');
    more.className = 'save-more';
    more.textContent = rest;
    statusEl.replaceChildren(text, more);
    statusEl.title = rest && text + rest;
  }
  if (now.unsaved && now.offline && !saidOffline) {
    saidOffline = true;
    // Where the bar has no room for the sentence (on a phone), it comes as a message, once.
    if (statusEl.lastElementChild.offsetWidth) announce(text + rest);
    else toast(text + rest);
  } else if (saidOffline && !now.unsaved && !now.offline) {
    saidOffline = false;
    announce('Everything is saved.');
  }
}

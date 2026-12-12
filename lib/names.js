// Bringing text into one form, so that names and words can be compared.
'use strict';

// Putting the accents on one letter in their standard order takes time by the square of
// their number: a page with one heap of them could hold up the server for hours. No writing
// puts a hundred on a letter, so text with such a heap is left the way it was written.
const HEAP = /\p{M}{100}/u;
const hasHeap = (text) => HEAP.test(text);

/** The same letters can be written in more than one way ("é" as one character or two). */
function nfc(value) {
  const text = String(value);
  return hasHeap(text) ? text : text.normalize('NFC');
}

/** Two names that fold to the same text are the same file on a Mac, so they clash everywhere. */
const fold = (value) => nfc(value).toLowerCase();

module.exports = { nfc, fold, hasHeap };

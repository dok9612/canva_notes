// Two small helpers for building the sidebar's elements. Names and note text only ever go
// in as text, never as HTML.

/** A new element: make('span', 'row-name', 'Graphs'). */
export function make(tag, className = '', text = '') {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  if (tag === 'button') el.type = 'button';
  return el;
}

/** Whether an element takes up any room on screen. */
export const isShown = (el) => Boolean(el?.getClientRects().length);

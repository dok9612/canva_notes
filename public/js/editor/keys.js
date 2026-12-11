// Which key does what. What a key means depends on where the cursor is: in code or in prose.
import {
  Prec, defaultKeymap, historyKeymap, keymap,
} from '../../vendor/codemirror.mjs';
import { enterAtFence } from './fence.js';
import * as prose from './prose.js';
import { codeBlockAt } from './note.js';

// Pick the command for where the cursor is.
const either = (inCode, inProse) => (view) => (codeBlockAt(view.state, view.state.selection.main.head) ? inCode : inProse)(view);

export function keys({ boxId, finish }) {
  const done = (view) => { finish(view); return true; };
  return [
    Prec.high(keymap.of([
      { key: 'Enter', run: (view) => enterAtFence(view, boxId) || either(() => false, prose.enter)(view), shift: either(() => false, prose.breakLine) },
      { key: 'Tab', run: either(() => false, prose.tab), shift: either(() => false, prose.shiftTab) },
      { key: 'Backspace', run: either(() => false, prose.backspace) },
      { key: 'Mod-Enter', run: done },
      { key: 'Escape', run: done },
    ])),
    keymap.of([...historyKeymap, ...defaultKeymap]),
  ];
}

// Which key does what. What a key means depends on where the cursor is: in code or in prose.
import {
  Prec, defaultKeymap, historyKeymap, keymap, selectNextOccurrence, simplifySelection,
} from '../../vendor/codemirror.mjs';
import * as code from './code.js';
import { acceptOnEnter, acceptOnTab, closeList } from './complete.js';
import { enterAtFence } from './fence.js';
import * as lines from './lines.js';
import { codeBlockAt } from './note.js';
import { toLanguage } from './picker.js';
import * as prose from './prose.js';

// Pick the command for where the cursor is.
const either = (inCode, inProse) => (view) => (codeBlockAt(view.state, view.state.selection.main.head) ? inCode : inProse)(view);
const each = (command) => either(command.code, command.prose);
const no = () => false;

// Keys the browser or the rest of the app has plans for too: in here they are the editor's.
// Cmd+Z never undoes something else on the page, even when there is nothing left to undo here.
const mine = (bindings) => bindings.map((binding) => ({ ...binding, preventDefault: true, stopPropagation: true }));

export function keys({ boxId, finish }) {
  const done = (view) => { finish(view); return true; };
  // Escape closes a popup or drops the extra cursors first.
  const escape = (view) => closeList(view) || (view.state.selection.ranges.length > 1 && simplifySelection(view)) || done(view);
  return [
    Prec.high(keymap.of([
      {
        key: 'Enter', run: (view) => acceptOnEnter(view) || enterAtFence(view, boxId) || either(code.enter, prose.enter)(view),
        shift: either(code.enter, prose.breakLine),
      },
      {
        key: 'Tab', run: (view) => acceptOnTab(view) || toLanguage(view) || either(code.tab, prose.tab)(view),
        shift: either(code.shiftTab, prose.shiftTab),
      },
      { key: 'Backspace', run: either(code.backspace, prose.backspace), shift: either(code.backspace, prose.backspace) },
      { key: 'Delete', run: either(code.deleteForward, no) },
      { mac: 'Mod-Backspace', run: either(code.clearLine, no) },
      { key: 'Home', run: prose.home(false), shift: prose.home(true) },
      { mac: 'Cmd-ArrowLeft', run: prose.home(false), shift: prose.home(true) },
      ...mine([
        { key: 'Mod-Enter', run: done },
        { key: 'Escape', run: escape },
        { key: 'Mod-]', run: either(code.indent, prose.indent) },
        { key: 'Mod-[', run: either(code.shiftTab, prose.shiftTab) },
        { key: 'Mod-/', run: either(lines.commentCode, lines.commentProse) },
        { key: 'Alt-ArrowUp', run: each(lines.moveUp) },
        { key: 'Alt-ArrowDown', run: each(lines.moveDown) },
        { key: 'Shift-Alt-ArrowUp', run: each(lines.copyUp) },
        { key: 'Shift-Alt-ArrowDown', run: each(lines.copyDown) },
        { key: 'Shift-Mod-k', run: lines.removeLines },
        { key: 'Mod-d', run: (view) => selectNextOccurrence(view) || true },
        { key: 'Mod-Alt-ArrowUp', run: lines.cursorAbove },
        { key: 'Mod-Alt-ArrowDown', run: lines.cursorBelow },
        { key: 'Mod-b', run: prose.bold },
        { key: 'Mod-i', run: prose.italic },
        { key: 'Mod-e', run: prose.inlineCode },
        { key: 'Shift-Mod-x', run: prose.strike },
        { key: 'Mod-k', run: prose.link },
      ]),
    ])),
    keymap.of([...mine(historyKeymap), ...defaultKeymap]),
  ];
}

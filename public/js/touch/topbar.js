// Where the title and all the tools do not fit side by side, the tools fold into a panel
// under one button. Whatever other parts of the app put among the tools folds with them.
import { statusEl } from '../core.js';
import { iconButton, textButton } from './input.js';
import { narrow } from './drawer.js';
import { fitToScreen } from './pinch.js';

const TITLE = 16 * parseFloat(getComputedStyle(document.documentElement).fontSize); // room the title needs next to the tools

const bar = document.querySelector('.topbar');
const tools = document.querySelector('.tools');
const steps = document.getElementById('undo-redo');
tools.id ||= 'tools';
tools.setAttribute('role', 'group');
tools.setAttribute('aria-label', 'Tools');

const toggle = iconButton('icon-btn tools-toggle', 'Tools', 'M5 12h.01M12 12h.01M19 12h.01');
toggle.hidden = true;
toggle.popoverTargetElement = tools;
tools.before(toggle);

const fit = textButton('btn fit-screen', 'Fit to screen');
fit.addEventListener('click', fitToScreen);
tools.querySelector('.zoom-control').after(fit);

let compact = false;
let needed = 0; // how wide the bar must be to show everything

function setCompact(next) {
  if (next === compact) return;
  compact = next;
  bar.classList.toggle('compact', compact);
  toggle.hidden = !compact;
  // Whether everything is saved stays in view, and so do Undo and Redo: a phone has no keys for them.
  if (compact) { tools.popover = 'auto'; toggle.before(statusEl, steps); }
  else { tools.popover = null; tools.prepend(statusEl, steps); }
}

function measure() {
  if (!compact) needed = tools.offsetWidth + TITLE;
  setCompact(narrow.matches || bar.clientWidth < needed);
}
new ResizeObserver(measure).observe(bar);
narrow.addEventListener('change', measure);
measure();

// Right under the bar, however tall that is.
tools.addEventListener('beforetoggle', () => {
  tools.style.setProperty('--bar-bottom', `${Math.round(bar.getBoundingClientRect().bottom)}px`);
});
// What a tool does happens on the canvas, so the panel makes way first. Not for zooming:
// those buttons you press more than once.
tools.addEventListener('click', (e) => {
  if (compact && e.target.closest('button') && !e.target.closest('.zoom-control')) tools.hidePopover();
}, true);

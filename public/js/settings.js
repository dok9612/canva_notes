// Settings: the dialog, the theme, and one `settings` object for everyone to read.
import { $, emit, toast } from './core.js';
import { api } from './api.js';

/** The same keys and defaults as SETTINGS in server.js. */
export const settings = {
  theme: document.documentElement.dataset.theme || 'dark',
  embedTheme: true,
  snap: true,
  boxBorder: 'none',
  codeLang: 'python',
  closeBrackets: true,
  autocomplete: true,
  lineNumbers: true,
};

const dialog = $('settings');
const form = dialog.querySelector('form');

/** Take over new values; modules that care listen for the 'settings' event. */
export function applySettings(next) {
  Object.assign(settings, next);
  document.documentElement.dataset.theme = settings.theme;
  emit('settings', settings);
}

/** Change settings and keep them (they are saved in the notes folder). */
export async function changeSettings(patch) {
  applySettings(patch);
  try { applySettings(await api.saveSettings(patch)); } catch (err) { toast(`Could not save settings: ${err.message}`); }
}

// A control in the dialog is tied to a setting by its name alone: a checkbox for a yes/no
// setting, radio buttons or a <select> for the others.
const controls = () => Object.keys(settings).filter((key) => form.elements[key]);
const valueOf = (control) => (control.type === 'checkbox' ? control.checked : control.value);

$('open-settings').addEventListener('click', () => {
  for (const key of controls()) {
    const control = form.elements[key];
    if (control.type === 'checkbox') control.checked = settings[key];
    else control.value = settings[key];
  }
  dialog.showModal();
});
form.addEventListener('change', () => {
  changeSettings(Object.fromEntries(controls().map((key) => [key, valueOf(form.elements[key])])));
});

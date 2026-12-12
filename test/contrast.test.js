// The colours of the app against what they are used on, counted as WCAG 2.2 does: text needs a
// contrast of 4.5 to 1, the lines and signs by which one knows a control or a box 3 to 1.
// The values come from the style sheets, so this says when a new one is too faint.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', 'public', file), 'utf8');
const [app, login, snap, groups, boxes, editor] = ['app.css', 'login.css', 'css/snap.css', 'css/groups.css', 'css/box-style.css', 'css/editor.css'].map(read);
// A few greys come twice: as they are, and stronger for who has asked the system for that.
const strongerIn = (css) => /@media \(prefers-contrast: more\) \{[^}]*\}\s*\}/.exec(css)[0];
const more = strongerIn(app);
const plain = app.replace(more, '');
const BOX_COLORS = ['gray', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink'];

/** The colours of a theme by name, from what is written as "--bg-l: #ffffff;". */
const colorsOf = (css, letter) => Object.fromEntries([...css.matchAll(new RegExp(`--([a-z-]+)-${letter}: #([0-9a-f]{6});`, 'g'))]
  .map(([, name, hex]) => [name, hex.match(/../g).map((x) => parseInt(x, 16))]));
/** How much of a colour is in a mix, from the rule that mixes it. */
const share = (css, rule) => Number(rule.exec(css)[1]) / 100;
const mix = (color, part, under) => color.map((v, i) => v * part + under[i] * (1 - part));

const light = (color) => color.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

for (const [theme, letter, css] of [['light', 'l', plain], ['dark', 'd', plain], ['light', 'l', app], ['dark', 'd', app]]) {
  test(`the ${theme} theme can be read${css === app ? ', with more contrast' : ''}`, () => {
    const c = { ...colorsOf(css, letter), ...colorsOf(snap, letter) };
    const low = [];
    const need = (least, names, on) => {
      for (const name of names) for (const [what, color] of Object.entries(on)) {
        const ratio = contrast(c[name], color);
        if (ratio < least) low.push(`${name} on ${what}: ${ratio.toFixed(2)}, needs ${least}`);
      }
    };
    const pick = (...names) => Object.fromEntries(names.map((name) => [name, c[name]]));
    const hover = share(app, /--hover: color-mix\(in srgb, currentColor (\d+)%/);
    const hovered = mix(c.text, hover, c.panel);
    const activeLine = mix(c.text, share(editor, /\.code-line\.active \{ background-color: color-mix\(in srgb, var\(--text\) (\d+)%/), c.code);
    const sameWord = mix(c.accent, share(editor, /\.cm-selectionMatch[^}]*var\(--accent\) (\d+)%, var\(--code\)/), c.code);

    need(4.5, ['text', 'muted', 'accent', 'danger'], pick('bg', 'panel', 'soft'));
    need(4.5, ['text', 'muted'], { 'a row that is pointed at': hovered });
    need(4.5, ['text', 'muted', ...Object.keys(c).filter((name) => name.startsWith('tok-'))], { ...pick('code'), 'the line of the cursor': activeLine });
    need(4.5, Object.keys(c).filter((name) => name.startsWith('tok-')), { 'the same word elsewhere': sameWord });
    for (const name of ['accent', 'danger']) need(4.5, [name], { 'its button, pointed at': mix(c[name], hover, c.bg), 'its button on a label, pointed at': mix(c[name], hover, c.soft) });
    need(4.5, ['text'], pick('marker'));
    need(4.5, ['on-accent'], pick('accent'));
    need(4.5, ['bg'], pick('text')); // messages

    // A group is a panel with a little of its colour, or of grey.
    const tint = share(groups, /background: color-mix\(in srgb, var\(--tone\) (\d+)%, var\(--bg\)\)/);
    const panels = Object.fromEntries(['muted', ...BOX_COLORS].map((name) => [`the panel of a ${name} group`, mix(c[name], tint, c.bg)]));
    const [tone, strength] = /--frame: color-mix\(in srgb, color-mix\(in srgb, var\(--tone\) (\d+)%, var\(--field\)\) (\d+)%, var\(--bg\)\)/.exec(groups).slice(1).map((n) => n / 100);
    for (const name of ['muted', ...BOX_COLORS]) c[`frame of a ${name} group`] = mix(mix(c[name], tone, c.field), strength, c.bg);
    c['edge without a colour'] = mix(c.muted, share(boxes, /--edge-color: var\(--tint, color-mix\(in srgb, var\(--muted\) (\d+)%/), c.bg);
    need(3, ['field'], pick('bg', 'panel', 'code'));
    need(3, ['accent'], { ...pick('bg', 'panel', 'soft', 'code'), ...panels });
    need(3, [...BOX_COLORS, 'edge without a colour', 'guide'], { ...pick('bg'), ...panels });
    need(3, Object.keys(c).filter((name) => name.startsWith('frame of')), pick('bg'));

    assert.deepEqual(low, []);
  });
}

test('more contrast is more', () => {
  for (const letter of ['l', 'd']) {
    const usual = colorsOf(plain, letter);
    for (const [name, color] of Object.entries(colorsOf(more, letter))) {
      assert.ok(contrast(color, usual.bg) > 1.4 * contrast(usual[name], usual.bg), `${name}-${letter}`);
    }
  }
});

test('words that were found have the colours of marked text', () => {
  const both = (name) => ['l', 'd'].map((letter) => new RegExp(`--${name}-${letter}: (#[0-9a-f]{6});`).exec(plain)[1]).join(', ');
  assert.ok(read('css/sidebar.css').includes(`::highlight(found) { background-color: light-dark(${both('marker')}); color: light-dark(${both('text')}); }`));
});

// It loads nothing that is behind the password, so it has its own copy.
test('the sign-in page has the colours of the app', () => {
  for (const letter of ['l', 'd']) {
    const theirs = colorsOf(plain, letter);
    const stronger = strongerIn(login);
    for (const [name, color] of Object.entries(colorsOf(login.replace(stronger, ''), letter))) assert.deepEqual([name, color], [name, theirs[name]]);
    assert.deepEqual(colorsOf(stronger, letter), colorsOf(more, letter));
  }
});

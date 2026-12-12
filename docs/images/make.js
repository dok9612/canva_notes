// Takes the pictures for the README and writes them next to this file:
//
//   node docs/images/make.js        (it needs Playwright, as the browser tests do)
//
// Everything on them is made up. The notes are in a temporary home folder, so that the foot of
// the sidebar shows "~/Canvas Notes" and nothing of this computer.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run } = require('../../test/harness.js');

// ---------- the notes ----------
const PENDULUM = `<!-- box id=todo x=28 y=30 w=290 -->
# How long is a swing?
A weight on a string. What changes its period: the weight or the length?

- [x] Time ten swings at five lengths
- [x] The same with twice the weight
- [x] Work out $g$ and compare
- [ ] Try a much longer string
- [ ] Write the report

<!-- box id=idea x=28 y=314 w=290 h=368 type=group title="The idea" color=blue -->

<!-- box id=formula x=42 y=362 w=262 group=idea -->
In small swings only the length $L$ counts, not the weight:

$$T = 2\\pi\\sqrt{\\frac{L}{g}}$$

<!-- box id=tip x=42 y=532 w=262 group=idea color=orange border=dashed -->
**Keep it small.** Below 10° the formula is good to 0.2%.

<!-- box id=next x=42 y=606 w=262 group=idea -->
**Next:** a weight on a spring. It has a formula of its own: [[Springs]].

<!-- box id=measured x=342 y=30 w=660 h=292 type=group title="Measurements" color=green -->

<!-- box id=table x=356 y=78 w=268 group=measured -->
| Length | Ten swings | One |
| ---: | ---: | ---: |
| 0.20 m | 9.2 s | 0.92 s |
| 0.40 m | 12.6 s | 1.26 s |
| 0.60 m | 15.7 s | 1.57 s |
| 0.80 m | 17.8 s | 1.78 s |
| 1.00 m | 20.2 s | 2.02 s |

<!-- box id=chart x=636 y=78 w=352 h=230 type=html group=measured -->
![[assets/pendulum.html]]

<!-- box id=work x=342 y=346 w=660 h=336 type=group title="Working out g" color=purple -->

<!-- box id=code x=356 y=394 w=480 group=work -->
\`\`\`python
from math import pi

length = [0.20, 0.40, 0.60, 0.80, 1.00]  # metres
period = [0.92, 1.26, 1.57, 1.78, 2.02]  # seconds

def gravity(L, T):  # the formula, solved for g
    return 4 * pi**2 * L / T**2

g = [gravity(L, T) for L, T in zip(length, period)]
print(f"{sum(g) / len(g):.2f} m/s²")
\`\`\`

<!-- box id=result x=848 y=394 w=140 group=work -->
==**9.71 m/s²**==

1% below the 9.81 in the book. Not bad for a stopwatch.
`;

const SPRINGS = `<!-- box id=code x=48 y=60 w=440 -->
\`\`\`python
from math import pi

mass = [0.10, 0.20, 0.30, 0.40]    # kilograms
period = [0.45, 0.63, 0.77, 0.89]  # seconds
stiffness = []

for m, T in zip(mass, period):
\`\`\`
`;

const note = (id, x, y, w, text, more = '') => `<!-- box id=${id} x=${x} y=${y} w=${w}${more} -->\n${text}\n`;
const SEASONS = [
  note('spring', 48, 60, 200, '### Spring\n- peas\n- radishes\n- spinach', ' color=green border=solid'),
  note('summer', 300, 60, 200, '### Summer\n- tomatoes\n- basil\n- beans', ' color=yellow border=solid'),
  note('autumn', 566, 112, 200, '### Autumn\n- kale\n- leeks\n- beetroot', ' color=orange border=solid'),
].join('\n');

const pages = {
  'Physics/Pendulum': PENDULUM,
  'Physics/Springs': SPRINGS,
  'Balcony/What to sow': SEASONS,
  ...Object.fromEntries(['Balcony/Herbs', 'Kitchen/Bread', 'Kitchen/Soups for winter', 'Physics/Light and lenses', 'Books to read', 'Packing list']
    .map((id) => [id, note('a', 48, 60, 300, 'Nothing here yet.')])),
};

// ---------- the chart ----------
// Five measured points and the formula. The slider moves a mark along the line.
const CHART = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>One swing, by length</title>
<style>
  :root { color-scheme: light dark; --text: light-dark(#1f2328, #ececea); --muted: light-dark(#5c636e, #a8a69e);
    --grid: light-dark(#dcdde3, #3d3c39); --page: light-dark(#ffffff, #1f1f1e); --dot: light-dark(#257de0, #338ced); }
  body { margin: 12px 16px; background: var(--page); color: var(--text); font: 13px/1.4 system-ui, sans-serif; }
  h1 { margin: 0; font-size: 14px; font-weight: 600; }
  svg { display: block; width: 100%; height: auto; overflow: visible; }
  text, .key { fill: var(--muted); color: var(--muted); font-size: 12px; }
  .key { display: flex; gap: 14px; margin: 2px 0 4px; }
  .key span::before { content: ""; display: inline-block; margin-right: 5px; vertical-align: middle; }
  .key .dot::before { width: 8px; height: 8px; border-radius: 50%; background: var(--dot); }
  .key .line::before { width: 14px; height: 2px; background: var(--muted); }
  .grid { stroke: var(--grid); }
  .curve { fill: none; stroke: var(--muted); stroke-width: 2; stroke-linecap: round; }
  .points circle { fill: var(--dot); stroke: var(--page); stroke-width: 2; }
  .mark { fill: var(--page); stroke: var(--text); stroke-width: 2; }
  label { display: flex; align-items: center; gap: 10px; }
  input { flex: 1; min-width: 0; margin: 0; accent-color: var(--dot); }
  output { font-variant-numeric: tabular-nums; }
</style>
<h1>One swing, in seconds</h1>
<div class="key"><span class="dot">measured</span><span class="line">formula</span></div>
<svg viewBox="0 0 300 142" role="img" aria-label="The period grows with the square root of the length. The five measured points lie on the line of the formula.">
  <g class="grid"></g><path class="curve"/><g class="points"></g><circle class="mark" r="4"/>
</svg>
<label>Length <input type="range" min="0.05" max="1.1" step="0.01" value="0.7"> <output></output></label>
<script>
  const [LEFT, BOTTOM, WIDE, HIGH] = [18, 118, 282, 110];
  const x = (length) => LEFT + length / 1.1 * WIDE;
  const y = (time) => BOTTOM - time / 2.2 * HIGH;
  const period = (length) => 2 * Math.PI * Math.sqrt(length / 9.81);
  const draw = (name, attributes, text = '') => {
    const el = document.createElementNS('http://www.w3.org/2000/svg', name);
    for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, value);
    el.textContent = text;
    return el;
  };
  const grid = document.querySelector('.grid');
  for (const time of [0, 1, 2]) grid.append(draw('line', { x1: LEFT, x2: LEFT + WIDE, y1: y(time), y2: y(time) }), draw('text', { x: 0, y: y(time) + 4, stroke: 'none' }, time));
  for (const length of [0.2, 0.4, 0.6, 0.8, 1]) grid.append(draw('text', { x: x(length), y: BOTTOM + 16, 'text-anchor': 'middle', stroke: 'none' }, length + ' m'));
  const curve = Array.from({ length: 43 }, (_, i) => i / 20).map((time) => x(9.81 * (time / 2 / Math.PI) ** 2) + ' ' + y(time));
  document.querySelector('.curve').setAttribute('d', 'M' + curve.join('L'));
  for (const [length, time] of [[0.2, 0.92], [0.4, 1.26], [0.6, 1.57], [0.8, 1.78], [1, 2.02]]) {
    const dot = draw('circle', { cx: x(length), cy: y(time), r: 5.5 });
    dot.append(draw('title', {}, length + ' m: ' + time + ' s'));
    document.querySelector('.points').append(dot);
  }
  const slider = document.querySelector('input');
  slider.oninput = () => {
    const length = Number(slider.value);
    const mark = document.querySelector('.mark');
    mark.setAttribute('cx', x(length));
    mark.setAttribute('cy', y(period(length)));
    document.querySelector('output').textContent = length.toFixed(2) + ' m: ' + period(length).toFixed(2) + ' s';
  };
  slider.oninput();
</script>
</html>
`;

// ---------- the pictures ----------
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-notes-home-')));
const vault = path.join(home, 'Canvas Notes');
fs.mkdirSync(vault);

run('pictures', {
  vault, pages, files: { 'assets/pendulum.html': CHART }, env: { HOME: home, USERPROFILE: home },
  settings: { snap: true, theme: 'dark' },
  context: { viewport: { width: 1280, height: 760 }, deviceScaleFactor: 2, reducedMotion: 'reduce' },
}, async (t) => {
  const { page } = t;
  async function take(name, clip) {
    const file = path.join(__dirname, `${name}.png`);
    await page.screenshot({ path: file, clip });
    const size = fs.statSync(file).size;
    t.check(`${name}.png is small enough`, size < 500e3, `${Math.round(size / 1000)} KB`);
  }
  /** What is around these elements, and a little more. */
  async function around(selectors, margin) {
    const rects = [];
    for (const selector of selectors) rects.push(await page.locator(selector).first().boundingBox());
    const left = Math.min(...rects.map((r) => r.x)) - margin;
    const top = Math.min(...rects.map((r) => r.y)) - margin;
    const right = Math.max(...rects.map((r) => r.x + r.width)) + margin;
    const bottom = Math.max(...rects.map((r) => r.y + r.height)) + margin;
    return { x: left, y: top, width: right - left, height: bottom - top };
  }
  /** Choose a theme as a person does, and put the pointer where nothing answers to it. */
  async function wear(theme) {
    await page.locator('#open-settings').click();
    await page.getByRole('radio', { name: theme }).check();
    await page.locator('#settings').getByRole('button', { name: 'Done' }).click();
    await page.mouse.move(640, 4);
    await t.sleep(700);
  }

  await t.open('Physics/Pendulum');
  await page.frameLocator(`${t.boxSel('chart')} iframe`).locator('.points circle').last().waitFor();
  await page.evaluate(() => document.fonts.ready);
  await t.sleep(500);
  await take('canvas-dark');

  await wear('Light');
  await take('canvas-light');
  await wear('Dark');

  // Writing code: the suggestions know that "stiffness" is a list.
  await t.open('Physics/Springs');
  await page.locator(`${t.boxSel('code')} pre`).click();
  await page.locator('.cm-editor').waitFor();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('stiffness.');
  await page.locator('.cm-tooltip-autocomplete').waitFor();
  await t.sleep(400);
  await take('editor', await around([`${t.boxSel('code')} > .box-bar`, t.boxSel('code'), '.cm-tooltip-autocomplete'], 24));
  await page.keyboard.press('Escape');

  // A box on its way to a place in line with the others, and as far apart.
  await t.open('Balcony/What to sow');
  await t.dragBox('autumn', -13, -49, {
    steps: 20,
    hold: async () => { await t.sleep(300); await take('guides', await around(['spring', 'summer', 'autumn'].map(t.boxSel), 44)); },
  });
}).finally(() => fs.rmSync(home, { recursive: true, force: true }));

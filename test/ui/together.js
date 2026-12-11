// Where the parts meet: things a person does in one go that pass through several modules, and
// files that were written somewhere else.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { run } = require('../harness');

// Everything that has a checkbox, between things that only look like one.
const TASKS = `<!-- box id=t x=80 y=80 w=600 -->
- [x](https://example.com) a link called x
- [ ]no space after it
- [ ] first
- [ ] second

> - [ ] quoted

\`\`\`\`md
- [ ] in a fence
\`\`\`
- [ ] still in it
\`\`\`\`

    - [ ] indented code

$$
- [ ] math
$$

1. [ ] numbered

* [ ] star
+ [X] plus
- item
  - [ ] nested
`;
const OLD = `<!-- box id=a1 x=80 y=80 w=520 -->
# Old page

Written by the first version.

<!-- box id=h1 x=640 y=80 w=400 h=300 zoom=1.25 type=html -->
![[assets/demo.html]]
`;

run('together', {
  pages: {
    Tasks: TASKS,
    Old: OLD,
    Windows: OLD.replace(/\n/g, '\r\n'),
    Foreign: '# Plain file\n\nNo box lines here.  \nTwo blanks at the end of the line above.',
  },
  files: { 'assets/demo.html': '<h1>Demo</h1>' },
}, async (t) => {
  const { page, check, sleep, until } = t;
  const bytes = (id) => fs.readFileSync(path.join(t.vault, `${id}.md`));
  /** The lines of a file that are not as they were, as "before => after". */
  const changes = (before, after) => {
    const now = after.split('\n');
    return before.split('\n').map((line, i) => (line === now[i] ? '' : `${line} => ${now[i]}`)).filter(Boolean);
  };

  // ---------- ticking tasks ----------
  await t.open('Tasks');
  const boxes = page.locator('.md .task-item input');
  const names = await boxes.evaluateAll((all) => all.map((el) => el.closest('li').textContent.trim()));
  check('only real tasks have a checkbox', names.join() === 'first,second,quoted,numbered,star,plus,nested', names.join());
  const wrong = [];
  for (const [i, name] of names.entries()) {
    const before = t.read('Tasks');
    await boxes.nth(i).click();
    await until(() => t.read('Tasks') !== before);
    const changed = changes(before, t.read('Tasks'));
    if (changed.length !== 1 || !changed[0].split(' => ')[0].endsWith(`] ${name}`)) wrong.push(`${name}: ${changed.join(' | ') || 'nothing'}`);
  }
  check('each checkbox ticks its own line', !wrong.length, wrong.join('\n'));
  await boxes.nth(1).focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('Tab');
  check('the keyboard goes on from the checkbox it ticked', await boxes.nth(2).evaluate((el) => document.activeElement === el));

  // ---------- files from elsewhere ----------
  for (const id of ['Old', 'Windows', 'Foreign']) {
    const before = bytes(id);
    await t.open(id);
    await page.mouse.click(1300, 800);
    check(`${id}: a click on empty canvas opens a box`, await page.locator('.cm-editor').count() === 1);
    await page.keyboard.press('Escape');
    await page.locator('.box-text .md').first().click();
    await page.locator('.cm-editor').waitFor();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Escape');
    await sleep(700); // longer than a save waits
    check(`${id}: as long as nothing is changed, the file stays as it is`, bytes(id).equals(before), String(bytes(id)));
  }
});

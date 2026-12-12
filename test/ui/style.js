// The edge of a box: choosing its colour and its line from the menu or with the keyboard, what
// ends up in the page file, and that none of it moves the text. Also what menu.js can do
// beyond plain items, since these rows of choices are the first to use it.
'use strict';
const { run, devices, patient } = require('../harness');

const PAGE = [
  '<!-- box id=a x=60 y=80 w=300 -->\n## First\nSome text with `code` in it.\n',
  '<!-- box id=b x=420 y=80 w=300 -->\nText, then code.\n\n```python\nprint("hi")\n```\n',
  '<!-- box id=e x=780 y=80 w=300 h=160 type=html -->\n![[assets/demo.html]]\n',
  '<!-- box id=own x=60 y=360 w=300 color=red border=dashed -->\nHas an edge of its own.\n',
  '<!-- box id=off x=420 y=360 w=300 border=none -->\nNever shows an edge.\n',
].join('\n');
const FRAMES = '<!-- box id=g x=60 y=60 w=420 h=260 type=group title="Ideas" -->\n\n<!-- box id=in x=90 y=130 w=300 group=g -->\nA note in a group.\n';

// A browser that lacks the newest APIs (the same ones as in e2e.js).
function makeOld() {
  delete HTMLButtonElement.prototype.commandForElement;
  delete HTMLElement.prototype.focusGroup;
  delete HTMLDialogElement.prototype.closedBy;
  const supports = CSS.supports.bind(CSS);
  CSS.supports = (...a) => (/position-area|field-sizing/.test(a.join(' ')) ? false : supports(...a));
}

const OPEN = '.menu-pop:popover-open';

/** What this file asks of a page, on top of the harness. */
function tools(h) {
  const { page, boxSel } = h;
  const s = {
    /** The line drawn around a box, as "solid rgb(…)", or "none". It lies on the box's ::before. */
    edge: (id) => page.evaluate((sel) => {
      const style = getComputedStyle(document.querySelector(sel), '::before');
      return style.content === 'none' ? 'none' : `${style.borderTopStyle} ${style.borderTopColor}`;
    }, boxSel(id)),
    /** The colour a name stands for in this theme. */
    tint: (color) => page.evaluate((color) => {
      const probe = document.createElement('i');
      probe.dataset.color = color;
      probe.style.color = 'var(--tint)';
      document.body.append(probe);
      const value = getComputedStyle(probe).color;
      probe.remove();
      return value;
    }, color),
    /** Where every line of text (or the embedded file) is, to a hundredth of a pixel. */
    content: (id) => page.evaluate((sel) => {
      const body = document.querySelector(`${sel} > .box-body`);
      const rects = [...body.querySelectorAll('iframe')].map((el) => el.getBoundingClientRect());
      const range = document.createRange();
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) { range.selectNodeContents(walker.currentNode); rects.push(...range.getClientRects()); }
      return rects.map((r) => [r.x, r.y, r.width, r.height].map((n) => n.toFixed(2)).join(' ')).join('\n');
    }, boxSel(id)),
    menuOf: (id) => page.locator(`${boxSel(id)} ${OPEN}`),
    async openMenu(id) { if (!(await s.menuOf(id).count())) await h.boxMenu(id); },
    choice: (name) => page.locator(OPEN).getByRole('menuitemradio', { name, exact: true }),
    async pick(id, name) { await s.openMenu(id); await s.choice(name).click(); },
    /** The names of the choices that are marked as being on now. */
    marked: () => page.locator(`${OPEN} [aria-checked="true"]`).evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')).join(', ')),
    focused: () => page.evaluate(() => document.activeElement.getAttribute('aria-label') || document.activeElement.textContent),
    /** Change boxes the way other modules do: setStyle(ids, style) of box-style.js. */
    setStyle: (ids, style) => page.evaluate(([ids, style]) => import('/js/box-style.js').then((m) => m.setStyle(ids, style)), [ids, style]),
    zoomTo: (z) => page.evaluate((z) => import('/js/zoom.js').then((m) => m.setCanvasZoom(z)), z),
    rect: (selector) => page.locator(selector).evaluate((el) => {
      const { left, top, right, bottom, width, height } = el.getBoundingClientRect();
      return { left, top, right, bottom, width, height };
    }),
  };
  return s;
}

const near = (a, b, by) => Math.abs(a - b) <= by;

run('style', {
  pages: { Styles: PAGE },
  files: { 'assets/demo.html': '<!doctype html><title>demo</title><p>An embedded page</p>' },
}, async (t) => {
  const { page, check, until, read, write, boxSel } = t;
  const { edge, tint, content, menuOf, openMenu, choice, pick, marked, focused, setStyle, zoomTo, rect } = tools(t);
  const saved = (id, ...parts) => until(() => {
    const line = read('Styles').split('\n').find((l) => l.startsWith(`<!-- box id=${id} `));
    return parts.every((part) => (part.startsWith('!') ? !line.includes(` ${part.slice(1)}`) : line.includes(` ${part} `)));
  });
  const untouched = () => until(() => read('Styles') === PAGE);

  await t.open('Styles');
  const colors = await page.evaluate(() => import('/js/util.js').then((m) => m.COLORS));
  const nameOf = (color) => color[0].toUpperCase() + color.slice(1);

  // ---- a colour ----
  const still = await content('a');
  check('a plain box has no edge', await edge('a') === 'none');
  let bad = { look: [], file: [], mark: [], text: [] };
  for (const color of colors) {
    await pick('a', nameOf(color));
    if (await edge('a') !== `solid ${await tint(color)}`) bad.look.push(`${color}: ${await edge('a')}`);
    if (!(await saved('a', `color=${color}`, '!border='))) bad.file.push(color);
    if (await marked() !== `${nameOf(color)}, Automatic`) bad.mark.push(`${color}: ${await marked()}`);
    if (await content('a') !== still) bad.text.push(color);
  }
  check('each of the nine colours gives the box a solid edge in that colour', colors.length === 9 && !bad.look.length, bad.look.join('; '));
  check('…is saved in the page file', !bad.file.length, bad.file.join(', '));
  check('…is marked as the one that is on', !bad.mark.length, bad.mark.join('; '));
  check('…and leaves the menu open, to try the next', await menuOf('a').count() === 1);
  await t.shot('menu');

  // ---- a line ----
  const pink = await tint('pink');
  for (const line of ['dashed', 'dotted', 'solid']) {
    await pick('a', nameOf(line));
    if (await edge('a') !== `${line} ${pink}`) bad.look.push(`${line}: ${await edge('a')}`);
    if (!(await saved('a', 'color=pink', `border=${line}`))) bad.file.push(line);
    if (await marked() !== `Pink, ${nameOf(line)}`) bad.mark.push(`${line}: ${await marked()}`);
    if (await content('a') !== still) bad.text.push(line);
  }
  check('each line style shows, in the colour the box has', !bad.look.length, bad.look.join('; '));
  check('…is saved, and marked', !bad.file.length && !bad.mark.length, [...bad.file, ...bad.mark].join('; '));
  await pick('a', 'No edge');
  check('"No edge" hides the edge and keeps the colour', await edge('a') === 'none' && await saved('a', 'color=pink', 'border=none'), await edge('a'));
  await pick('a', 'Blue');
  check('choosing a colour then shows the edge again', await edge('a') === `solid ${await tint('blue')}` && await saved('a', 'color=blue', '!border='), await edge('a'));
  await pick('a', 'No color');
  await pick('a', 'Dotted');
  check('a line without a colour is a neutral grey', /^dotted /.test(await edge('a')) && await saved('a', '!color=', 'border=dotted'), await edge('a'));
  await page.keyboard.press('Escape');
  await page.mouse.move(5, 700);
  check('the text does not move by a hundredth of a pixel through any of this', !bad.text.length && await content('a') === still, bad.text.join(', '));
  await pick('a', 'Automatic');
  await page.keyboard.press('Escape');
  check('taking it all away leaves the page file as it was, byte for byte', await untouched(), read('Styles'));

  // ---- an embedded file ----
  const frame = await content('e');
  await page.evaluate((sel) => document.querySelector(sel).addEventListener('load', () => { window.reloaded = true; }), `${boxSel('e')} iframe`);
  await pick('e', 'Teal');
  await pick('e', 'Dashed');
  await page.keyboard.press('Escape');
  check('an embedded file gets an edge too', await edge('e') === `dashed ${await tint('teal')}` && await saved('e', 'color=teal', 'border=dashed'), await edge('e'));
  check('…without moving or reloading', await content('e') === frame && !(await page.evaluate(() => window.reloaded)));
  await setStyle(['e'], { border: 'none', color: null });
  await page.evaluate(() => document.activeElement.blur());
  await page.mouse.move(5, 700);
  const faint = (id) => page.locator(boxSel(id)).evaluate((el) => getComputedStyle(el).borderTopColor);
  check('"No edge" also hides the faint line an embedded file has by itself', await until(async () => await faint('e') === 'rgba(0, 0, 0, 0)'), await faint('e'));
  await setStyle(['e'], { border: null });
  check('…which is back once the edge is automatic', await until(async () => await faint('e') !== 'rgba(0, 0, 0, 0)') && await untouched());

  // ---- trying a choice on ----
  const red = `solid ${await tint('red')}`;
  await openMenu('b');
  await choice('Red').hover();
  check('pointing at a colour shows it on the box', await until(async () => await edge('b') === red), await edge('b'));
  await choice('Dotted').hover();
  check('…pointing at a line shows that instead', await until(async () => /^dotted /.test(await edge('b'))), await edge('b'));
  const spots = new Set();
  for (const name of ['No color', 'Blue', 'Automatic', 'Dashed', 'No edge']) { await choice(name).hover(); spots.add(JSON.stringify(await rect(OPEN))); }
  check('…while the menu itself holds still', spots.size === 1, [...spots].join(' | '));
  await page.mouse.move(5, 700);
  check('…and leaving the menu ends it', await until(async () => await edge('b') === 'none'), await edge('b'));
  await choice('Red').hover();
  await until(async () => await edge('b') === red);
  await page.keyboard.press('Escape');
  check('…as does closing the menu', await until(async () => await edge('b') === 'none'), await edge('b'));
  await t.sleep(600); // longer than the app waits before it saves
  check('nothing of that is saved', read('Styles') === PAGE, read('Styles'));

  // ---- the setting for boxes without an edge of their own ----
  const dashedRed = `dashed ${await tint('red')}`;
  const all = async () => Promise.all(['a', 'b', 'e', 'own', 'off'].map((id) => edge(id)));
  const everything = () => Promise.all(['a', 'b', 'e', 'own', 'off'].map((id) => content(id))).then((list) => list.join('\n\n'));
  const places = await everything();
  const choose = async (value) => {
    await page.locator('#open-settings').click();
    await page.locator('#settings select[name="boxBorder"]').selectOption(value);
    await page.keyboard.press('Escape');
  };
  await choose('dotted');
  let now = await all();
  check('the setting gives every plain box that edge at once', now.slice(0, 3).every((look) => /^dotted /.test(look)), now.join(' | '));
  check('…but not a box with an edge of its own, or one whose edge is off', now[3] === dashedRed && now[4] === 'none', now.join(' | '));
  check('…moves no text', await everything() === places);
  await t.open('Styles');
  await page.reload();
  check('…and is still there after a reload', await until(async () => (await all()).slice(0, 3).every((look) => /^dotted /.test(look))));
  check('…without a change to the page', read('Styles') === PAGE);
  await setStyle(['a'], { color: 'green' });
  check('a box with a colour has a solid edge whatever the setting', await edge('a') === `solid ${await tint('green')}`, await edge('a'));
  await setStyle(['a'], { color: null });
  await choose('none');
  now = await all();
  check('switched off, plain boxes are bare again', now.slice(0, 3).every((look) => look === 'none') && now[3] === dashedRed, now.join(' | '));

  // ---- several boxes at once ----
  await page.evaluate(async () => {
    const [{ state, on }, { selectionParts }, { createMenu }] = await Promise.all(['core', 'boxes', 'menu'].map((name) => import(`/js/${name}.js`)));
    window.changes = [];
    on('change', ({ label }) => window.changes.push(label));
    state.selected.add('a').add('own');
    const ids = [...state.selected];
    const menu = createMenu({ label: 'Actions for the selection', items: () => selectionParts.flatMap((part) => part(ids)) });
    document.body.append(...menu.nodes);
    menu.openAt(700, 420);
  });
  const changes = () => page.evaluate(() => window.changes.splice(0).join(', '));
  check('for boxes that differ, nothing is marked as on', await choice('Green').count() === 1 && await marked() === '', await marked());
  await choice('Green').click();
  const green = await tint('green');
  check('a colour goes to all of them, each with the line it has', await edge('a') === `solid ${green}` && await edge('own') === `dashed ${green}`, `${await edge('a')} | ${await edge('own')}`);
  check('…as one change', await changes() === 'Edge');
  check('…and is then marked', await marked() === 'Green', await marked());
  check('…and saved', await saved('a', 'color=green') && await saved('own', 'color=green', 'border=dashed'));
  await page.keyboard.press('Escape');
  await page.evaluate(() => import('/js/core.js').then(({ state }) => state.selected.clear()));
  await setStyle(['a'], { color: null });
  await setStyle(['own'], { color: 'red' });
  await changes();

  await setStyle(['a', 'b', 'gone'], { color: 'pink', border: 'dotted' });
  check('setStyle() styles several boxes as one change', await edge('a') === `dotted ${pink}` && await edge('b') === `dotted ${pink}` && await changes() === 'Edge');
  await setStyle(['a', 'b'], { border: 'dotted' });
  check('…and changes nothing if they look like that already', await changes() === '');
  await saved('b', 'color=pink', 'border=dotted');
  await page.reload();
  check('a reload keeps it', await until(async () => await edge('a') === `dotted ${pink}` && await edge('b') === `dotted ${pink}`));
  await setStyle(['a', 'b'], { color: null, border: null });
  check('null takes it out of the file again', await untouched(), read('Styles'));

  // ---- the keyboard, in the menu ----
  const press = async (...keys) => { for (const key of keys) await page.keyboard.press(key); return focused(); };
  const trigger = page.locator(`${boxSel('a')} .menu-trigger`);
  await trigger.focus();
  await press('Enter');
  check('Enter opens the menu on its first item', await until(async () => await focused() === 'Edit'), await focused());
  check('End goes to the last item, Home to the first', await press('End') === 'Delete' && await press('Home') === 'Edit');
  check('a letter goes to the next item that starts with it', await press('b') === 'Blue', await focused());
  check('right and left go along a row', await press('ArrowRight') === 'Purple' && await press('ArrowLeft', 'ArrowLeft') === 'Teal', await focused());
  check('…and around its end', await press('p', 'p') === 'Pink' && await press('ArrowRight') === 'No color' && await press('ArrowLeft') === 'Pink', await focused());
  check('down leaves the row, to the choice that is on in the next', await press('ArrowDown') === 'Automatic', await focused());
  check('…and up comes back', await press('ArrowUp') === 'No color', await focused());
  await t.sleep(800); // a pause starts a new word
  check('several letters make a word', await press('d', 'a') === 'Dashed', await focused());
  check('moving along a row tries the choices on', await until(async () => /^dashed /.test(await edge('a'))));
  await press('Enter');
  check('Enter picks, and stays where it is', await saved('a', 'border=dashed') && await focused() === 'Dashed' && await menuOf('a').count() === 1, await focused());
  await press('Delete');
  check('keys pressed in the menu are not for the canvas behind it', (await t.boxIds()).length === 5);
  const { group, spoken } = await page.evaluate(() => {
    const el = document.activeElement;
    return { group: el.parentElement.getAttribute('aria-label'), spoken: [el.getAttribute('role'), el.getAttribute('aria-label'), el.getAttribute('aria-checked')].join(' ') };
  });
  check('a screen reader hears the row, the name and that it is on', group === 'Edge line' && spoken === 'menuitemradio Dashed true', `${group} / ${spoken}`);
  await press('Escape');
  check('Escape closes and gives the focus back', await menuOf('a').count() === 0 && await trigger.evaluate((el) => el === document.activeElement));
  await setStyle(['a'], { border: null });

  // A change that comes from elsewhere (undo, another device) while the menu is open.
  await openMenu('a');
  const repaint = (color) => page.evaluate((color) => import('/js/core.js').then(({ state, emit }) => {
    const record = state.boxes.get('a');
    if (color) record.box.color = color; else delete record.box.color;
    emit('paint', record);
  }), color);
  await repaint('teal');
  check('box and menu follow the data when it changes under them', await edge('a') === `solid ${await tint('teal')}` && await marked() === 'Teal, Automatic', await marked());
  await repaint(null);
  await page.keyboard.press('Escape');

  // ---- the keyboard, on the canvas ----
  const cycle = async () => { await page.keyboard.press('ControlOrMeta+Shift+KeyE'); return page.evaluate(() => document.getElementById('live').textContent); };
  await page.locator(`${boxSel('a')} .box-handle`).focus();
  const said = [];
  for (let i = 0; i < 5; i++) said.push(`${await cycle()} = ${(await edge('a')).split(' ')[0]}`);
  check('Cmd+Shift+E goes through the lines and says which', said.join(', ') === 'Edge: solid = solid, Edge: dashed = dashed, Edge: dotted = dotted, Edge: no edge = none, Edge: automatic = none', said.join(', '));
  await page.evaluate(() => import('/js/core.js').then(({ state }) => state.selected.add('a').add('b')));
  await cycle();
  check('…for all selected boxes', /^solid/.test(await edge('a')) && /^solid/.test(await edge('b')));
  await page.evaluate(() => import('/js/core.js').then(({ state }) => state.selected.clear()));
  await setStyle(['a', 'b'], { border: null });
  await page.locator(`${boxSel('a')} .md`).click({ position: { x: 200, y: 60 } });
  await page.waitForSelector('.editor');
  await cycle();
  check('…but not while you are writing', await edge('a') === 'none');
  await page.keyboard.press('Escape');

  // ---- a box in use still shows its edge ----
  await setStyle(['a'], { color: 'blue' });
  const glow = () => page.locator(boxSel('a')).evaluate((el) => getComputedStyle(el, '::before').boxShadow);
  const calm = await glow();
  await page.locator(`${boxSel('a')} .md`).click({ position: { x: 200, y: 60 } });
  await page.waitForSelector('.editor');
  check('the box you write in keeps its edge and gets a glow around it', calm === 'none' && await glow() !== 'none' && await edge('a') === `solid ${await tint('blue')}`, await glow());
  await t.shot('writing');
  await page.keyboard.press('Escape');
  await page.locator(`${boxSel('a')} .menu-trigger`).focus();
  await page.keyboard.press('Tab');
  check('the ring around focused text does not move it', await page.evaluate(() => document.activeElement.matches('.md:focus-visible')) && await content('a') === still);
  await setStyle(['a'], { color: null });
  check('the page file is as it was at the start', await untouched(), read('Styles'));

  // ---- a group (js/groups.js): its panel has a thin line, which a chosen one replaces ----
  if (await page.evaluate(() => import('/js/boxes.js').then(({ kinds }) => Boolean(kinds.group)))) {
    write('Frames', FRAMES);
    await page.reload();
    await t.open('Frames');
    const panel = () => page.locator(`${boxSel('g')} > .box-body`).evaluate((el) => {
      const { borderTopStyle, borderTopColor } = getComputedStyle(el);
      return `${borderTopStyle} ${borderTopColor}`;
    });
    const inTheEnd = (look) => until(async () => await panel() === look); // groups.css fades colours
    const thin = await panel();
    const note = await content('in');
    await page.locator(`${boxSel('g')} .menu-trigger`).focus();
    await page.keyboard.press('Enter');
    await choice('Blue').click();
    check('a colour tints the line of a group', await until(async () => /^solid /.test(await panel()) && await panel() !== thin) && await edge('g') === 'none', await panel());
    await choice('Dashed').click();
    check('…a line of its own has the full colour', await inTheEnd(`dashed ${await tint('blue')}`), await panel());
    await choice('No edge').click();
    check('…and "No edge" takes it away', await inTheEnd('solid rgba(0, 0, 0, 0)'), await panel());
    check('…all of it in the page file', await until(() => / color=blue border=none -->/.test(read('Frames'))), read('Frames'));
    check('…and without moving the note inside', await content('in') === note);
    await choice('Automatic').click();
    await choice('No color').click();
    check('…until both are gone again', await inTheEnd(thin) && await until(() => read('Frames') === FRAMES), `${await panel()} ${read('Frames')}`);
    await page.keyboard.press('Escape');
    await t.open('Styles');
  }

  // ---- the colours can be told from the canvas, in both themes ----
  for (const theme of ['light', 'dark']) {
    const ratios = await page.evaluate(async ([theme, colors]) => {
      document.documentElement.dataset.theme = theme;
      const ink = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      const lum = (color) => {
        ink.fillStyle = color;
        ink.fillRect(0, 0, 1, 1);
        const [r, g, b] = [...ink.getImageData(0, 0, 1, 1).data].map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const { setStyle } = await import('/js/box-style.js');
      const el = document.querySelector('.box[data-id="a"]');
      const canvas = lum(getComputedStyle(document.body).backgroundColor);
      return ['neutral', ...colors].map((color) => {
        setStyle(['a'], { color: color === 'neutral' ? null : color, border: 'solid' });
        const line = lum(getComputedStyle(el, '::before').borderTopColor);
        return [color, (Math.max(line, canvas) + 0.05) / (Math.min(line, canvas) + 0.05)];
      });
    }, [theme, colors]);
    const weak = ratios.filter(([, ratio]) => ratio < 3);
    check(`every edge has a contrast of at least 3 to 1 on the ${theme} canvas (lowest: ${Math.min(...ratios.map(([, r]) => r)).toFixed(2)})`, ratios.length === 10 && !weak.length, weak.join(' | '));
    await t.shot(`${theme}`);
  }
  await setStyle(['a'], { color: null, border: null });

  // ---- other zooms, and little room ----
  await openMenu('a');
  const normal = await rect(OPEN);
  await page.keyboard.press('Escape');
  await setStyle(['a'], { color: 'blue' });
  const off = [];
  const width = (side) => page.evaluate(([sel, side]) => parseFloat(getComputedStyle(document.querySelector(sel), '::before')[`border${side}Width`]), [boxSel('a'), side]);
  for (const z of [0.25, 0.5, 2, 3]) {
    await zoomTo(z);
    const thin = await width('Left') * z;
    if (thin < 1) off.push(`${z}: a line of ${thin} px`);
    await page.locator(`${boxSel('a')} .md`).hover();
    if (await width('Top')) off.push(`${z}: a line between the bar and the box`);
    await trigger.click();
    const menu = await rect(OPEN);
    const button = await rect(`${boxSel('a')} .menu-trigger`);
    if (!near(menu.width, normal.width, 1) || !near(menu.height, normal.height, 1)) off.push(`${z}: ${menu.width} x ${menu.height}`);
    if (!near(menu.top, button.bottom, 8)) off.push(`${z}: ${menu.top} under ${button.bottom}`);
    await page.keyboard.press('Escape');
    const handle = await rect(`${boxSel('a')} .box-handle`);
    const at = { x: handle.left + handle.width / 2, y: handle.top + handle.height / 2 };
    await page.mouse.click(at.x, at.y, { button: 'right' });
    const popup = await rect(OPEN);
    if (!near(popup.left, at.x, 6) || !near(popup.top, at.y, 6)) off.push(`${z}: right-click at ${at.x}, ${at.y} opens at ${popup.left}, ${popup.top}`);
    await page.keyboard.press('Escape');
  }
  check('at any zoom the menu has its normal size and place, and the edge is at least a pixel wide, with no line left under the bar', !off.length, off.join(' | '));
  await zoomTo(1);
  await setStyle(['a'], { color: null });

  const inside = (r, view) => r.left >= 0 && r.top >= 0 && r.right <= view.width && r.bottom <= view.height;
  for (const height of [420, 200]) {
    const view = { width: 1000, height };
    await page.setViewportSize(view);
    await page.locator(`${boxSel('a')} .menu-trigger`).focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('End');
    const menu = await rect(OPEN);
    const last = await page.evaluate(() => document.activeElement.getBoundingClientRect().toJSON());
    check(`in a window ${height} px high the whole menu can be reached`, inside(menu, view) && inside(last, view) && await focused() === 'Delete', JSON.stringify({ menu, last }));
    await t.shot(`low-${height}`);
    await page.keyboard.press('Escape');
  }
  await page.setViewportSize({ width: 1400, height: 900 });

  // ---- a phone ----
  const phone = t.on(await t.newPage({ ...devices['iPhone 15'] }));
  const p = tools(phone);
  await phone.open('Styles');
  await phone.page.evaluate((sel) => document.querySelector(sel).click(), `${boxSel('a')} .menu-trigger`);
  await phone.page.waitForSelector(OPEN);
  const small = await phone.page.locator(`${OPEN} button`).evaluateAll((els) => els.map((el) => [el.getAttribute('aria-label') || el.textContent, el.getBoundingClientRect()])
    .filter(([, r]) => r.width < 44 || r.height < 44).map(([name, r]) => `${name} ${r.width} x ${r.height}`));
  const sheet = await p.rect(OPEN);
  check('on a phone every choice is at least 44 px large, and the menu fits', !small.length && inside(sheet, await phone.page.evaluate(() => ({ width: innerWidth, height: innerHeight })))
    && await phone.page.locator(OPEN).evaluate((el) => el.scrollWidth <= el.clientWidth), `${small.join(', ')} ${JSON.stringify(sheet)}`);
  await p.choice('Orange').tap();
  check('…and a tap picks one', await until(async () => await p.edge('a') === `solid ${await p.tint('orange')}`) && await saved('a', 'color=orange') && await p.menuOf('a').count() === 1, await p.edge('a'));
  await phone.shot('phone');
  await p.choice('No color').tap();
  await untouched();
  await phone.page.context().close();

  // ---- a browser without the newest APIs ----
  const context = await t.browser.newContext({ viewport: { width: 1400, height: 900 } });
  await context.addInitScript(makeOld);
  const old = t.on(patient(await context.newPage()));
  const o = tools(old);
  old.page.on('pageerror', (e) => t.errors.push(String(e)));
  await old.open('Styles');
  for (const z of [1, 0.5]) {
    await o.zoomTo(z);
    await o.openMenu('a');
    const menu = await o.rect(OPEN);
    const button = await o.rect(`${boxSel('a')} .menu-trigger`);
    check(`an older browser: the menu opens under its button at ${z * 100}%`, near(menu.left, button.left, 4) && near(menu.top, button.bottom, 8) && near(menu.width, normal.width, 1), JSON.stringify({ menu, button }));
    await old.page.keyboard.press('Escape');
  }
  await old.page.locator(`${boxSel('a')} .menu-trigger`).focus();
  await old.page.keyboard.press('Enter');
  for (const key of ['t', 'ArrowRight', 'Enter']) await old.page.keyboard.press(key);
  check('…and the keyboard picks a colour there too', await o.focused() === 'Blue' && await o.edge('a') === `solid ${await o.tint('blue')}` && await o.marked() === 'Blue, Automatic', await o.focused());
  await o.choice('No color').click();
  await old.page.keyboard.press('Escape');
  check('…and takes it away again', await untouched(), read('Styles'));
  await context.close();
});

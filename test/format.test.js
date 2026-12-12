// The page file format, above all for groups. No browser needed: node --test test/format.test.js
'use strict';
const { before, describe, it } = require('node:test');
const assert = require('node:assert/strict');

let parsePage;
let serializeBoxes;
let cleanTitle;
let alsoChanged;
let firstWords;
let util;
let clip;
before(async () => {
  ({ parsePage, serializeBoxes, cleanTitle, alsoChanged, firstWords } = await import('../public/js/format.js'));
  util = await import('../public/js/util.js');
  clip = await import('../public/js/clip.js');
});

const byId = (boxes) => Object.fromEntries(boxes.map((b) => [b.id, b]));
const again = (text) => serializeBoxes(parsePage(text));

const PAGE = [
  '<!-- box id=g1 x=40 y=40 w=900 h=600 type=group title="Sprint ideas" color=blue -->',
  '',
  '<!-- box id=a1 x=80 y=120 w=480 color=red border=dashed group=g1 -->',
  '# One',
  '',
  '<!-- box id=e1 x=80 y=300 w=400 h=300 zoom=1.25 type=html group=g1 -->',
  '![[assets/file.html]]',
  '',
  '<!-- box id=f1 x=1200 y=80 w=300 -->',
  'Free',
  '',
].join('\n');

describe('pages without groups', () => {
  it('come out byte for byte as they went in', () => {
    const plain = [
      '<!-- box id=a x=72 y=64 w=560 -->\n# Title\n\nText with a\n\n- list\n- [ ] task\n',
      '<!-- box id=b x=700 y=64 w=480 h=200 -->\nTall\n',
      '<!-- box id=c x=700 y=400 w=640 h=420 zoom=0.9 type=html -->\n![[assets/a b.html]]\n',
      '<!-- box id=d x=72 y=900 w=300 future=1 other="two words" -->\nFrom a newer version\n',
      '<!-- box id=e x=72 y=1200 w=300 -->\nAbout the format:\n\\<!-- box id=x -->\nstill text\n',
      '<!-- box id=f x=72 y=1500 w=300 color=green border=dotted -->\nWith an edge\n',
    ].join('\n');
    assert.equal(again(plain), plain);
  });

  it('a file with no box lines is one text box', () => {
    const boxes = parsePage('# Just Markdown\n\nNo markers.\n');
    assert.equal(boxes.length, 1);
    assert.equal(boxes[0].type, 'text');
    assert.equal(boxes[0].text, '# Just Markdown\n\nNo markers.');
    assert.equal(boxes[0].group, undefined);
  });
});

describe('groups', () => {
  it('keep every attribute through a round trip', () => {
    const text = [
      '<!-- box id=g1 x=40 y=40 w=900 h=600 type=group title="Sprint ideas" collapsed=1 color=teal border=dotted -->',
      '',
      '<!-- box id=a1 x=80 y=120 w=480 h=200 color=red border=dashed group=g1 -->',
      'One',
      '',
    ].join('\n');
    assert.equal(again(text), text);
    const { g1, a1 } = byId(parsePage(text));
    assert.deepEqual(
      { type: g1.type, title: g1.title, x: g1.x, y: g1.y, w: g1.w, h: g1.h, collapsed: g1.collapsed, color: g1.color, border: g1.border },
      { type: 'group', title: 'Sprint ideas', x: 40, y: 40, w: 900, h: 600, collapsed: true, color: 'teal', border: 'dotted' },
    );
    assert.equal(a1.group, 'g1');
  });

  it('hold notes and embedded files, and leave the rest alone', () => {
    assert.equal(again(PAGE), PAGE);
    const { g1, a1, e1, f1 } = byId(parsePage(PAGE));
    assert.deepEqual([g1.group, a1.group, e1.group, f1.group], [undefined, 'g1', 'g1', undefined]);
    assert.equal(g1.collapsed, undefined);
  });

  it('may come after their boxes in the file', () => {
    const text = '<!-- box id=a x=80 y=120 w=300 group=g -->\nOne\n\n<!-- box id=g x=40 y=40 w=400 h=300 type=group title="Late" -->\n';
    assert.equal(parsePage(text)[0].group, 'g');
    assert.equal(again(text), text);
  });

  it('keep attributes this version does not know', () => {
    const text = '<!-- box id=g x=40 y=40 w=400 h=300 type=group title="T" icon=star note="two words" -->\n';
    assert.equal(again(text), text);
  });

  it('get defaults for what is missing or makes no sense', () => {
    const [bare] = parsePage('<!-- box id=g type=group -->\n');
    assert.deepEqual([bare.x, bare.y, bare.w, bare.h, bare.title, bare.collapsed], [72, 64, 560, 360, '', undefined]);
    const [odd] = parsePage('<!-- box id=g x=-50 y=abc w=2 h=1e99 type=group title="T" color=beige border=wavy collapsed=maybe -->\n');
    assert.deepEqual([odd.x, odd.y, odd.w, odd.h], [0, 64, util.GROUP_MIN_W, util.GROUP_MAX]);
    assert.deepEqual([odd.color, odd.border, odd.collapsed], [undefined, undefined, undefined]);
  });

  it('one level only: a group is never inside a group', () => {
    const { b } = byId(parsePage('<!-- box id=a x=40 y=40 w=900 h=600 type=group title="A" -->\n\n<!-- box id=b x=80 y=120 w=300 h=200 type=group title="B" group=a -->\n'));
    assert.equal(b.group, undefined);
  });
});

describe('titles', () => {
  const trip = (title) => parsePage(serializeBoxes([{ id: 'g', type: 'group', x: 40, y: 40, w: 300, h: 200, title }]));

  it('never break out of the line, whatever is in them', () => {
    const hostile = [
      'x --> <script>alert(1)</script>', '-->', '--!>', '"', '" color=red group="a', 'a\nb', 'a\r\n<!-- box id=evil x=1 y=1 w=1 -->\nb',
      'a\u2028b', 'a\u2029b', 'a\u0085b', 'a\u0000b', '\\', 'title="x"', 'x=1 y=2 type=html', '-', '---', '  spaces  ', '<!-- box id=z -->',
    ];
    for (const title of hostile) {
      const boxes = trip(title);
      assert.equal(boxes.length, 1, JSON.stringify(title));
      const [g] = boxes;
      assert.deepEqual([g.id, g.type, g.x, g.y, g.w, g.h, g.color, g.group, g.extra], ['g', 'group', 40, 40, 300, 200, undefined, undefined, undefined], JSON.stringify(title));
      assert.equal(g.title, cleanTitle(title), JSON.stringify(title));
      // Once cleaned, a title stays the same: saving again changes nothing.
      assert.equal(cleanTitle(g.title), g.title, JSON.stringify(title));
      assert.ok(!/--|"|[\u0000-\u001f\u2028\u2029]/.test(g.title), JSON.stringify(g.title));
    }
  });

  it('keep ordinary text in any language', () => {
    for (const title of ['Sprint ideas', '스프린트 아이디어', 'Q1 – plan & “goals”', 'naïve café', '🚀 Launch', "Dana's list", 'a - b', '50% / 100%', '<T> & [x]']) {
      assert.equal(trip(title)[0].title, title);
    }
  });

  it('are cut at 120 characters without breaking one in half', () => {
    const [g] = trip('🚀'.repeat(200));
    assert.equal([...g.title].length, 120);
    assert.equal(g.title, '🚀'.repeat(120));
    assert.equal(cleanTitle(`${'a'.repeat(119)} b`), 'a'.repeat(119));
  });

  it('anything that is not text becomes a title or nothing', () => {
    assert.equal(cleanTitle(undefined), '');
    assert.equal(cleanTitle(null), '');
    assert.equal(cleanTitle(2026), '2026');
  });
});

describe('files changed by another program', () => {
  it('boxes of a group that is gone are free, and saving tidies the file', () => {
    const boxes = parsePage('<!-- box id=a x=80 y=120 w=300 group=gone -->\nOne\n');
    assert.equal(boxes[0].group, undefined);
    assert.equal(serializeBoxes(boxes), '<!-- box id=a x=80 y=120 w=300 -->\nOne\n');
  });

  it('a box cannot be in a note, or in itself', () => {
    const { a, b } = byId(parsePage('<!-- box id=a x=80 y=120 w=300 group=a -->\nOne\n\n<!-- box id=b x=80 y=300 w=300 group=a -->\nTwo\n'));
    assert.deepEqual([a.group, b.group], [undefined, undefined]);
  });

  it('text under a group\'s line becomes a note in that group', () => {
    const text = '<!-- box id=g x=40 y=40 w=400 h=200 type=group title="T" -->\nWritten in another editor\n\n- and a list\n\n<!-- box id=a x=64 y=100 w=300 group=g -->\nOne\n';
    const boxes = parsePage(text);
    assert.deepEqual(boxes.map((b) => b.id), ['g', 'g-text', 'a']);
    const { g, 'g-text': note, a } = byId(boxes);
    assert.equal(g.text, '');
    assert.equal(note.type, 'text');
    assert.equal(note.text, 'Written in another editor\n\n- and a list');
    assert.equal(note.group, 'g');
    assert.equal(a.group, 'g');
    // It sits below the boxes that were there, and the frame was made taller to hold it.
    assert.ok(note.y >= 240 && note.x >= g.x && note.x + note.w <= g.x + g.w, JSON.stringify(note));
    assert.ok(g.y + g.h > note.y + 3 * 24, JSON.stringify(g));
    // Saved, it is a note like any other, and reading the file again changes nothing.
    const saved = serializeBoxes(boxes);
    assert.equal(again(saved), saved);
    assert.deepEqual(parsePage(text), boxes);
  });

  it('…with the same id on every device, also where that is taken', () => {
    const text = '<!-- box id=g x=40 y=40 w=400 h=200 type=group title="T" -->\nMore\n\n<!-- box id=g-text x=64 y=100 w=300 group=g -->\nOne\n';
    assert.deepEqual(parsePage(text).map((b) => b.id), ['g', 'g-text-2', 'g-text']);
    assert.deepEqual(parsePage(text), parsePage(text));
  });

  it('text under an empty group starts at its top', () => {
    const { g, 'g-text': note } = byId(parsePage('<!-- box id=g x=40 y=40 w=400 h=300 type=group title="T" -->\nHello\n'));
    assert.ok(note.y >= g.y + 40 && note.y < g.y + 100);
    assert.equal(g.h, 300);
  });

  it('two groups with one id both stay, each with its own boxes', () => {
    const block = (x) => `<!-- box id=g x=${x} y=40 w=300 h=200 type=group title="T" -->\n\n<!-- box id=a x=${x + 24} y=100 w=200 group=g -->\nNote\n`;
    const boxes = parsePage(`${block(40)}\n${block(440)}`);
    assert.equal(boxes.length, 4);
    assert.equal(new Set(boxes.map((b) => b.id)).size, 4);
    const [first, second] = boxes.filter((b) => b.type === 'group');
    assert.equal(first.id, 'g');
    assert.deepEqual(boxes.filter((b) => b.type === 'text').map((b) => [b.x, b.group]), [[64, first.id], [464, second.id]]);
    const saved = serializeBoxes(boxes);
    assert.equal(again(saved), saved);
  });

  it('a group whose id a note already has keeps its boxes', () => {
    const boxes = parsePage('<!-- box id=x x=40 y=40 w=300 -->\nNote\n\n<!-- box id=x x=400 y=40 w=300 h=200 type=group title="T" -->\n\n<!-- box id=a x=420 y=100 w=200 group=x -->\nIn it\n');
    const group = boxes.find((b) => b.type === 'group');
    assert.notEqual(group.id, 'x');
    assert.equal(byId(boxes).a.group, group.id);
  });

  it('a box without an id of its own gets the same one each time', () => {
    const text = 'Loose text\n\n<!-- box id=a x=40 y=90 w=300 -->\nOne\n\n<!-- box id=a x=400 y=90 w=300 -->\nA copy\n\n'
      + '<!-- box x=40 y=300 w=300 -->\nNo id\n\n<!-- box id= y=300 -->\nNone either\n\n<!-- box id=a-2 x=40 y=500 w=300 -->\nTaken already\n';
    const ids = parsePage(text).map((b) => b.id);
    assert.equal(new Set(ids).size, 6);
    assert.deepEqual(parsePage(text).map((b) => b.id), ids);
    assert.equal(byId(parsePage(text))['a-2'].text, 'Taken already');
    // …and keeps it once the page is saved.
    assert.deepEqual(parsePage(again(text)).map((b) => b.id), ids);
  });

  it('an id with a space in it stays one', () => {
    const text = '<!-- box id="my group" x=40 y=40 w=400 h=300 type=group title="T" -->\n\n<!-- box id="my note" x=64 y=100 w=300 group="my group" -->\nNote\n';
    assert.deepEqual(parsePage(text).map((b) => [b.id, b.group]), [['my group', undefined], ['my note', 'my group']]);
    assert.equal(again(text), text);
  });

  it('text about the format comes back letter for letter', () => {
    const lines = ['<!-- box id=x -->', '\\<!-- box id=x -->', '\\\\<!-- box id=x -->', '\\ <!-- box', '\\'];
    const text = `About it:\n${lines.join('\n')}\nend`;
    const [box] = parsePage(serializeBoxes([{ id: 'a', type: 'text', x: 72, y: 64, w: 300, text }]));
    assert.equal(box.text, text);
  });

  it('a box at the other end of the universe comes back to the end of the canvas', () => {
    const [box] = parsePage('<!-- box id=a x=1e300 y=1e300 w=1e300 h=1e300 -->\nFar away\n');
    assert.deepEqual([box.x, box.y, box.w, box.h], [8e6, 8e6, 8e6, 8e6]);
  });
});

describe('a change made in an earlier version of a box too', () => {
  const box = (attrs, text) => `<!-- box id=a ${attrs} -->\n${text}${text ? '\n' : ''}`;
  for (const [what, old, from, to, expected] of [
    ['moved there, written here', ['x=80 y=80 w=400', 'A'], ['x=80 y=80 w=400', 'A, b'], ['x=200 y=90 w=400', 'A, b'], ['x=200 y=90 w=400', 'A']],
    ['written there, moved here', ['x=80 y=80 w=400', 'A'], ['x=140 y=80 w=400', 'A'], ['x=140 y=80 w=400', 'A, b'], ['x=80 y=80 w=400', 'A, b']],
    ['moved there only sideways: the place is one thing', ['x=80 y=80 w=400', 'A'], ['x=80 y=300 w=400 group=g', 'A'], ['x=90 y=300 w=400 group=g', 'A'], ['x=90 y=300 w=400 group=g', 'A']],
    ['made wider there, coloured here', ['x=80 y=80 w=400', 'A'], ['x=80 y=80 w=400 color=red', 'A'], ['x=80 y=80 w=500 h=90 color=red', 'A'], ['x=80 y=80 w=500 h=90', 'A']],
    ['colour taken off there', ['x=80 y=80 w=400 color=red', 'A'], ['x=90 y=80 w=400 color=red', 'A'], ['x=90 y=80 w=400', 'A'], ['x=80 y=80 w=400', 'A']],
    ['a title with spaces, and what this version does not know', ['x=80 y=80 w=400 h=300 type=group title="Week 1" pin=1', ''], ['x=90 y=80 w=400 h=300 type=group title="Week 1" pin=1', ''],
      ['x=90 y=80 w=400 h=300 type=group title="Week 2" collapsed=1 pin=1', ''], ['x=80 y=80 w=400 h=300 type=group title="Week 2" collapsed=1 pin=1', '']],
    ['nothing was done here since', ['x=80 y=80 w=400', 'A'], ['x=80 y=80 w=400', 'A'], ['x=90 y=80 w=400', 'B\n\nC'], ['x=90 y=80 w=400', 'B\n\nC']],
  ]) it(what, () => { assert.equal(alsoChanged(box(...old), box(...from), box(...to)), box(...expected)); });
});

// What a website or another program wrote is read by the page itself, and while it is at it
// the app stands still. Each of these took from ten seconds to longer than anybody lives.
describe('texts made to be slow', () => {
  const quick = (what, read) => {
    const from = performance.now();
    const found = read();
    assert.ok(performance.now() - from < 2000, `${what} took ${Math.round(performance.now() - from)} ms`);
    return found;
  };
  const many = (text, length = 300000) => text.repeat(length / text.length);

  it('opening a page', () => {
    const [named] = quick('a long word in a box line', () => parsePage(`<!-- box id=a ${many('x')} future=1 x=90 -->\ntext`));
    assert.deepEqual([named.id, named.x, named.extra], ['a', 90, ['future=1']]);
    for (const blank of [' ', '\n', '\u00a0']) {
      const [box] = quick(`a run of ${JSON.stringify(blank)}`, () => parsePage(`<!-- box id=a -->\na${many(blank)}b${blank}\n`));
      assert.equal(box.text, `a${many(blank)}b`);
    }
    const boxes = quick('very many boxes without an id', () => parsePage('<!-- box x=40 y=90 w=300 -->\nA\n\n'.repeat(20000)));
    assert.equal(new Set(boxes.map((b) => b.id)).size, 20000);
    assert.deepEqual([boxes[0], boxes[1], boxes.at(-1)].map((b) => b.id), ['box', 'box-2', 'box-20000']);
  });

  it('pasting', () => {
    const comments = '<!-- a -->\n'.repeat(30);
    assert.equal(quick('comments before something else', () => clip.isHtmlDocument(`${comments}text`)), false);
    assert.equal(clip.isHtmlDocument(`${comments}<!doctype html>`), true);
    assert.equal(clip.isHtmlDocument(`${comments}<!-- <html>`), false);
    assert.equal(quick('a run of blanks', () => clip.plainToMarkdown(`\n\na${many(' ')}b  \n`)), `a${many(' ')}b`);
    const page = `<html>${many('<meta name=')}<script>`;
    assert.equal(quick('tags that never end', () => clip.htmlFileFromClipboard({ html: page })), page);
    assert.equal(quick('titles that never end', () => clip.htmlTitle(many('<title '))), '');
    const formula = { t: 'atom', s: `$a${many(' ', 100000)}b$` };
    const runs = [formula, { t: 'br' }, { t: 'text', s: ' c ' }, { t: 'br' }, { t: 'text', s: ' d' }];
    assert.equal(quick('blanks in a formula before a line break', () => clip.emit(runs)), `${formula.s}\nc\nd`);
  });
});

describe('what a box is called', () => {
  for (const [text, name] of [
    ['# Shopping list\n\n- milk', 'Shopping list'],
    ['\n---\n\nAfter a line', 'After a line'],
    ['- [ ] **Buy** `seeds`', 'Buy seeds'],
    ['> 2. A ==marked== ~~word~~', 'A marked word'],
    ['```python\ndef water(plants):\n    pass\n```', 'def water(plants):'],
    ['| Plant | Water |\n| --- | --- |', 'Plant Water'],
    ['![[assets/garden.png|300]]', 'garden.png'],
    ['![The garden](assets/garden.png)', 'The garden'],
    ['See [[Ideas/Trees|the trees]] and [a site](https://example.com)', 'See the trees and a site'],
    ['x = 1 if a < b and c > d', 'x = 1 if a < b and c > d'],
    ['정원 <b>일지</b>', '정원 일지'],
    ['', ''],
    ['$$\n***\n$$', ''],
    ['One two three four five six seven eight nine ten eleven', 'One two three four five six seven eight nine ten…'],
    [`${'[['.repeat(3000)}\nToo far down`, ''], // a whole page of such signs would hold up the app
  ]) it(JSON.stringify(text).slice(0, 60), () => assert.equal(firstWords(text), name));
});

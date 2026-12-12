// Merging two versions of a page. No browser needed: node --test test/merge.test.js
'use strict';
const { before, describe, it } = require('node:test');
const assert = require('node:assert/strict');

let mergePages;
let mergeText;
let parsePage;
let serializeBoxes;
before(async () => {
  ({ mergePages, mergeText } = await import('../public/js/merge.js'));
  ({ parsePage, serializeBoxes } = await import('../public/js/format.js'));
});

const note = (id, text, more = {}) => ({ id, type: 'text', x: 100, y: 100, w: 300, text, ...more });
const frame = (id, title, more = {}) => ({ id, type: 'group', x: 100, y: 100, w: 600, h: 400, title, text: '', ...more });
const byId = (boxes) => Object.fromEntries(boxes.map((b) => [b.id, b]));
const ids = (boxes) => boxes.map((b) => b.id);
const change = (boxes, id, more) => boxes.map((b) => (b.id === id ? { ...b, ...more } : b));
const without = (boxes, ...gone) => boxes.filter((b) => !gone.includes(b.id));

/** Merge, and make sure the three lists that went in are as they were. */
function merge(base, mine, theirs) {
  const had = JSON.stringify([base, mine, theirs]);
  const result = mergePages(base, mine, theirs);
  assert.equal(JSON.stringify([base, mine, theirs]), had, 'the versions that went in were changed');
  return result;
}

const BASE = [note('a', 'One'), note('b', 'Two', { x: 500 }), note('c', 'Three', { x: 900, color: 'red' })];

describe('changes that do not touch each other', () => {
  it('nothing changed', () => {
    assert.deepEqual(merge(BASE, BASE, BASE), { boxes: BASE, conflicts: [] });
  });

  it('a change on one side is taken as it is', () => {
    const changed = [note('new', 'New'), ...change(without(BASE, 'b'), 'a', { text: 'One!', x: 7, h: 90, color: 'blue' })];
    assert.deepEqual(merge(BASE, changed, BASE), { boxes: changed, conflicts: [] });
    assert.deepEqual(merge(BASE, BASE, changed), { boxes: changed, conflicts: [] });
  });

  it('the same change on both sides is made once', () => {
    const changed = [...change(without(BASE, 'b'), 'a', { text: 'One!' }), note('d', 'Four')];
    assert.deepEqual(merge(BASE, changed, changed), { boxes: changed, conflicts: [] });
  });

  it('different boxes', () => {
    const { boxes, conflicts } = merge(BASE, change(BASE, 'a', { text: 'One, mine' }), change(BASE, 'b', { text: 'Two, theirs' }));
    assert.deepEqual(boxes.map((b) => b.text), ['One, mine', 'Two, theirs', 'Three']);
    assert.deepEqual(conflicts, []);
  });

  it('different parts of one box', () => {
    const { boxes, conflicts } = merge(BASE,
      change(BASE, 'a', { text: 'One, mine', color: 'blue' }),
      change(BASE, 'a', { x: 40, y: 400, w: 520, border: 'dashed' }));
    assert.deepEqual(byId(boxes).a, note('a', 'One, mine', { x: 40, y: 400, w: 520, color: 'blue', border: 'dashed' }));
    assert.deepEqual(conflicts, []);
  });

  it('an attribute that was taken away stays away', () => {
    const plain = BASE.map(({ color, ...box }) => box);
    assert.equal('color' in byId(merge(BASE, plain, change(BASE, 'c', { x: 5 })).boxes).c, false);
    assert.equal('color' in byId(merge(BASE, change(BASE, 'c', { x: 5 }), plain).boxes).c, false);
  });

  it('attributes this version does not know, one by one', () => {
    const base = [note('a', 'One', { extra: ['tag=x', 'deadline="next week"', 'old=1'] })];
    const mine = [note('a', 'One', { extra: ['tag=y', 'deadline="next week"', 'old=1'] })];
    const theirs = [note('a', 'One', { extra: ['tag=x', 'deadline=today', 'pinned=1'] })];
    assert.deepEqual(merge(base, mine, theirs).boxes[0].extra, ['tag=y', 'deadline=today', 'pinned=1']);
    assert.equal('extra' in merge(base, BASE.slice(0, 1), base).boxes[0], false);
  });
});

describe('both sides changed the same thing', () => {
  it('place, size and colour: mine, the later save', () => {
    const { boxes, conflicts } = merge(BASE,
      change(BASE, 'c', { x: 10, y: 50, w: 400, color: 'green' }),
      change(BASE, 'c', { x: 20, y: 60, w: 450, color: 'pink' }));
    assert.deepEqual(byId(boxes).c, note('c', 'Three', { x: 10, y: 50, w: 400, color: 'green' }));
    assert.deepEqual(conflicts, []);
  });

  it('text in the same line: both versions are kept, side by side', () => {
    const { boxes, conflicts } = merge(BASE, change(BASE, 'a', { text: 'One, mine' }), change(BASE, 'a', { text: 'One, theirs', color: 'teal' }));
    assert.equal(boxes.length, 4);
    const [mine, other] = boxes; // the copy comes right after its box
    assert.deepEqual([mine.id, mine.text, mine.x, mine.y], ['a', 'One, mine', 100, 100]);
    assert.equal(other.text, 'One, theirs');
    assert.deepEqual(other.extra, ['conflict=a']);
    assert.equal(other.color, 'teal');
    assert.equal(other.y, 100);
    assert.ok(other.x >= 1200, `beside the boxes that are there, not on them: ${other.x}`);
    assert.deepEqual(conflicts, [{ id: 'a', kind: 'both', copy: other.id }]);
  });

  it('the copy goes right beside its box when that place is free', () => {
    const base = [note('a', 'One'), note('b', 'Two', { y: 900 })];
    const [, other] = merge(base, change(base, 'a', { text: 'Mine' }), change(base, 'a', { text: 'Theirs' })).boxes;
    assert.deepEqual([other.x, other.y, other.w], [424, 100, 300]);
  });

  it('two devices that settle the same conflict make the same box', () => {
    const [mine, theirs] = ['One, mine', 'One, theirs'].map((text) => change(BASE, 'a', { text }));
    const here = merge(BASE, mine, theirs);
    assert.deepEqual(merge(BASE, mine, theirs), here);
    // Someone else's version that already has that box does not bring a second one.
    const after = merge(theirs, here.boxes, here.boxes);
    assert.deepEqual(after, { boxes: here.boxes, conflicts: [] });
  });

  it('changed here, deleted there: the box stays', () => {
    const { boxes, conflicts } = merge(BASE, change(BASE, 'b', { text: 'Two, mine' }), without(BASE, 'b'));
    assert.deepEqual(ids(boxes), ['a', 'b', 'c']);
    assert.equal(byId(boxes).b.text, 'Two, mine');
    assert.deepEqual(conflicts, [{ id: 'b', kind: 'kept' }]);
  });

  it('deleted here, changed there: the box comes back', () => {
    const { boxes, conflicts } = merge(BASE, without(BASE, 'b'), change(BASE, 'b', { text: 'Two, theirs' }));
    assert.deepEqual(ids(boxes), ['a', 'b', 'c']);
    assert.equal(byId(boxes).b.text, 'Two, theirs');
    assert.deepEqual(conflicts, [{ id: 'b', kind: 'back' }]);
  });

  it('only moved or recoloured here, deleted there: it is deleted', () => {
    assert.deepEqual(merge(BASE, change(BASE, 'b', { x: 1, color: 'red' }), without(BASE, 'b')), { boxes: without(BASE, 'b'), conflicts: [] });
    assert.deepEqual(merge(BASE, without(BASE, 'b'), change(BASE, 'b', { x: 1, color: 'red' })), { boxes: without(BASE, 'b'), conflicts: [] });
  });

  it('a text box that was emptied counts as deleted', () => {
    assert.deepEqual(ids(merge(BASE, change(BASE, 'b', { text: ' \n' }), BASE).boxes), ['a', 'c']);
    const { boxes, conflicts } = merge(BASE, change(BASE, 'b', { text: '' }), change(BASE, 'b', { text: 'Two, theirs' }));
    assert.equal(byId(boxes).b.text, 'Two, theirs');
    assert.deepEqual(conflicts, [{ id: 'b', kind: 'back' }]);
  });

  it('an embedded file that was exchanged on both sides: both files stay', () => {
    const embed = (src) => ({ id: 'e', type: 'html', x: 72, y: 64, w: 400, h: 300, zoom: 1, src, text: `![[${src}]]` });
    const { boxes } = merge([embed('assets/1.html')], [embed('assets/2.html')], [embed('assets/3.html')]);
    assert.deepEqual(boxes.map((b) => [b.type, b.src]), [['html', 'assets/2.html'], ['html', 'assets/3.html']]);
    assert.deepEqual(parsePage(serializeBoxes(boxes)), boxes.map((b) => ({ ...b, text: `![[${b.src}]]` })));
  });
});

describe('text', () => {
  const both = (was, mine, theirs) => {
    const [here, there] = [mergeText(was, mine, theirs), mergeText(was, theirs, mine)];
    assert.equal(here, there, 'the same whoever merges');
    return here;
  };

  it('changes in different lines', () => {
    assert.equal(both('a\nb\nc\nd', 'A\nb\nc\nd', 'a\nb\nc\nD'), 'A\nb\nc\nD');
    assert.equal(both('a\nb\nc', 'a\nc', 'a\nb\nc\nd'), 'a\nc\nd');
    assert.equal(both('- [ ] milk\n- [ ] eggs\n- [ ] tea', '- [x] milk\n- [ ] eggs\n- [ ] tea', '- [ ] milk\n- [x] eggs\n- [ ] tea'),
      '- [x] milk\n- [x] eggs\n- [ ] tea');
  });

  it('both sides went on writing at the end', () => {
    assert.equal(both('Shopping', 'Shopping\n- milk', 'Shopping\n- eggs'), 'Shopping\n- eggs\n- milk');
    assert.equal(both('Start', 'Start\n\nMine', 'Start\n\nTheirs'), 'Start\n\nMine\n\nTheirs');
    // A new paragraph does not get between a list and its next item.
    assert.equal(both('- a', '- a\n\nAnd so on', '- a\n- b'), '- a\n- b\n\nAnd so on');
  });

  it('a change that goes on where the other stops is not a conflict', () => {
    assert.equal(both('Hello', 'Hello world', 'Hello world, how are you?'), 'Hello world, how are you?');
    assert.equal(both('', 'New', 'New note'), 'New note');
    assert.equal(both('a', 'a\nb', 'a\nb\nc'), 'a\nb\nc');
  });

  it('the same line changed in two ways is one', () => {
    assert.equal(both('a\nb\nc', 'a\nB\nc', 'a\nß\nc'), null);
    assert.equal(both('banana', 'bananas', 'a banana'), null);
    // Short text that happens to be part of the other one is not thrown away.
    assert.equal(both('x', 'banana', 'a'), null);
  });

  it('a line that one side deleted and the other changed is one too', () => {
    assert.equal(both('a\nb\nc', 'a', 'a\nb\nC'), null);
  });

  it('lines that were taken out on both sides', () => {
    assert.equal(both('a\nb\nc\nd', 'a\nc\nd', 'a\nb\nc'), 'a\nc');
    assert.equal(both('a\nb', 'a', 'a'), 'a');
  });

  it('very long texts', () => {
    const lines = Array.from({ length: 30_000 }, (_, i) => `line ${i}`);
    const mine = lines.map((l, i) => (i % 2 ? l : `${l} mine`)).join('\n');
    const started = Date.now();
    assert.equal(mergeText(lines.join('\n'), `${lines.join('\n')}\nmine`, `theirs\n${lines.join('\n')}`), `theirs\n${lines.join('\n')}\nmine`);
    // Too many differences to compare them one by one: both versions stay whole.
    assert.equal(mergeText(lines.join('\n'), mine, lines.map((line, i) => (i === 15_001 ? 'theirs' : line)).join('\n')), null);
    assert.ok(Date.now() - started < 3000);
  });
});

it('blanks by the thousand do not hold up a merge', () => {
  const from = Date.now();
  const blanks = ' '.repeat(100000);
  assert.equal(mergeText(`a${blanks}b\nc`, `a${blanks}b\nmine`, `theirs\na${blanks}b\nc`), `theirs\na${blanks}b\nmine`);
  assert.ok(Date.now() - from < 1000, `${Date.now() - from} ms`);
});

describe('typing in one box on two devices', () => {
  /** Two windows that save in turns. Each goes on typing from what it had on screen. */
  function duel(rounds, type) {
    let file = [note('a', 'Start')];
    const windows = ['x', 'y'].map(() => ({ base: file, mine: file }));
    for (let i = 0; i < rounds; i += 1) {
      const w = windows[i % 2];
      w.mine = w.mine.map((b) => (b.id === 'a' ? { ...b, text: type(b.text, 'xy'[i % 2], i) } : b));
      file = merge(w.base, w.mine, file).boxes;
      w.base = w.mine = file;
    }
    return file;
  }

  it('in the same line leaves two versions, not a pile of them', () => {
    const file = duel(40, (text, who, i) => `${text} ${who}${i}`);
    assert.equal(file.length, 2);
    const text = file.map((b) => b.text).join(' ');
    for (let i = 0; i < 40; i += 1) assert.ok(text.includes(`${'xy'[i % 2]}${i}`), `${i} is there`);
  });

  it('in lines of their own ends in one box with everything', () => {
    const file = duel(40, (text, who, i) => `${text}\n${who}${i}`);
    assert.equal(file.length, 1);
    assert.equal(file[0].text.split('\n').length, 41);
  });

  it('a copy that is the only one to have their text is not taken for an old one', () => {
    // My text was never saved. Their first version is beside it, and here comes their second.
    const theirs = change(BASE, 'a', { text: 'One, theirs' });
    const first = merge(BASE, change(BASE, 'a', { text: 'One, mine' }), theirs);
    for (const later of [theirs, [...theirs, byId(first.boxes)[first.conflicts[0].copy]]]) {
      const { boxes } = merge(theirs, first.boxes, change(later, 'a', { text: 'Something else' }));
      assert.deepEqual(boxes.filter((b) => b.id === 'a' || b.extra).map((b) => b.text).sort(), ['One, mine', 'One, theirs', 'Something else']);
    }
  });

  it('nor is one that the person changed, though they have it as it was', () => {
    const theirs = change(BASE, 'a', { text: 'One, theirs' });
    const first = merge(BASE, change(BASE, 'a', { text: 'One, mine' }), theirs);
    const copy = byId(first.boxes)[first.conflicts[0].copy];
    // Somebody else has settled the same conflict in the same way, and has saved it.
    const later = [...change(theirs, 'a', { text: 'Something else' }), copy];
    const { boxes } = merge(theirs, change(first.boxes, copy.id, { text: 'One, theirs, edited' }), later);
    const texts = boxes.filter((b) => b.id === 'a' || b.extra).map((b) => b.text);
    assert.deepEqual(texts.filter((text) => !/theirs/.test(text)).sort(), ['One, mine', 'Something else']);
    assert.ok(texts.some((text) => /One, theirs, edited/.test(text)), texts.join(' | '));
  });

  it('a copy makes room when they only went on writing', () => {
    const theirs = change(BASE, 'a', { text: 'One, theirs' });
    const first = merge(BASE, change(BASE, 'a', { text: 'One, mine' }), theirs);
    const { boxes, conflicts } = merge(theirs, first.boxes, change(BASE, 'a', { text: 'One, theirs, and so on' }));
    assert.deepEqual(boxes.filter((b) => b.id === 'a' || b.extra).map((b) => b.text).sort(), ['One, mine', 'One, theirs, and so on']);
    assert.equal(conflicts[0].copy, first.conflicts[0].copy);
  });

  it('a copy that the person changed is not taken for an old one', () => {
    const theirs = change(BASE, 'a', { text: 'One, theirs' });
    const first = merge(BASE, change(BASE, 'a', { text: 'One, mine' }), theirs);
    const copy = first.conflicts[0].copy;
    const edited = change(change(first.boxes, copy, { text: 'One, theirs, and more' }), 'a', { text: 'One, mine 2' });
    const again = merge(first.boxes, edited, change(first.boxes, 'a', { text: 'One, theirs 2' }));
    assert.deepEqual(again.boxes.filter((b) => /^One/.test(b.text)).map((b) => b.text).sort(),
      ['One, mine 2', 'One, theirs 2', 'One, theirs, and more']);
  });
});

describe('two boxes with the same text', () => {
  const SAME = 'A text\nthat is there twice';
  const textsOf = (boxes) => boxes.map((b) => b.text).sort();
  /** The texts after a merge, which have to be the same whoever merges. */
  function afterwards(base, one, two) {
    const [here, there] = [merge(base, one, two), merge(base, two, one)].map(({ boxes }) => textsOf(boxes));
    assert.deepEqual(here, there);
    return here;
  }

  it('a note and its other version: what one side gave up of the one and the other side of the other is kept', () => {
    const page = [note('a', SAME), note('k', SAME, { x: 500, extra: ['conflict=a'] }), note('z', 'Else', { y: 900 })];
    // Here the other version made room for a newer one, because the note still had the text. There
    // the note has another text, because the other version had it.
    const [k, a] = [change(page, 'k', { text: 'Newer' }), change(page, 'a', { text: 'Rewritten' })];
    assert.deepEqual(afterwards(page, k, a), [SAME, 'Else', 'Newer', 'Rewritten']);
    assert.deepEqual(afterwards(page, k, without(page, 'a')), [SAME, 'Else', 'Newer']);
    assert.deepEqual(afterwards(page, without(page, 'k'), a), [SAME, 'Else', 'Rewritten']);
    assert.deepEqual(afterwards(page, without(page, 'k'), without(page, 'a')), [SAME, 'Else']);
    // It is no different when the other version has become a note of its own meanwhile.
    const own = page.map(({ extra, ...box }) => box);
    assert.deepEqual(afterwards(page, k, change(own, 'a', { text: 'Rewritten' })), [SAME, 'Else', 'Newer', 'Rewritten']);
    assert.deepEqual(afterwards(own, k, without(own, 'a')), [SAME, 'Else', 'Newer']);
  });

  it('two notes: when each side has deleted one of them, one stays', () => {
    const page = [note('a', SAME), note('b', SAME, { x: 500 }), note('z', 'Else', { y: 900 })];
    assert.deepEqual(afterwards(page, without(page, 'a'), without(page, 'b')), [SAME, 'Else']);
    assert.deepEqual(afterwards(page, without(page, 'a'), without(page, 'a')), [SAME, 'Else']);
    assert.deepEqual(afterwards(page, without(page, 'a', 'b'), without(page, 'b')), ['Else'], 'one side wanted none');
  });

  it('two notes: when one got another text here and the other one was deleted there, that stays', () => {
    const page = [note('a', SAME), note('b', SAME, { x: 500 })];
    assert.deepEqual(afterwards(page, change(page, 'a', { text: 'Rewritten' }), without(page, 'b')), [SAME, 'Rewritten']);
    const more = `${SAME}\nand more`;
    assert.deepEqual(afterwards(page, change(page, 'a', { text: more }), without(page, 'b')), [more], 'nothing is missing');
  });

  it('two versions of a note: when each side has deleted another one, both stay', () => {
    const page = [note('a', 'Meet on Monday'), note('k', 'Meet on Friday', { x: 500, extra: ['conflict=a'] }), note('z', 'Else', { y: 900 })];
    const [k, a] = [without(page, 'k'), without(page, 'a')];
    assert.deepEqual(afterwards(page, k, a), ['Else', 'Meet on Friday', 'Meet on Monday']);
    assert.deepEqual(merge(page, k, a).conflicts, [{ id: 'k', kind: 'each' }]);
    assert.deepEqual(merge(page, a, k).conflicts, [{ id: 'a', kind: 'each' }]);
    for (const id of ['k', '1']) { // whatever the other version is called
      const named = page.map((b) => (b.id === 'k' ? { ...b, id } : b));
      for (const [one, two] of [['a', id], [id, 'a']]) assert.deepEqual(ids(merge(named, without(named, one), without(named, two)).boxes), ['a', id, 'z']);
    }
    assert.deepEqual(merge(page, k, a).boxes[1].extra, ['conflict=a'], 'and which is which');
    assert.deepEqual(merge(page, change(page, 'k', { text: ' ' }), a).conflicts, [{ id: 'k', kind: 'each' }], 'a note without text counts as deleted');
    assert.deepEqual(afterwards(page, k, without(page, 'a', 'k')), ['Else'], 'one side wanted none');
    assert.deepEqual(afterwards(page, k, k), ['Else', 'Meet on Monday'], 'both wanted the same');
    const more = [...page, note('l', 'Meet on Sunday', { x: 900, extra: ['conflict=a'] })];
    assert.deepEqual(afterwards(more, without(more, 'k'), without(more, 'a')), ['Else', 'Meet on Sunday'], 'one version is left');
  });

  it('more than two versions: one that each side has kept is there', () => {
    const only = (page, ...keep) => page.filter((b) => keep.includes(b.id));
    const [a, k, l] = [note('a', 'Monday'), note('k', 'Friday', { x: 500, extra: ['conflict=a'] }), note('l', 'Sunday', { x: 900, extra: ['conflict=a'] })];
    assert.deepEqual(afterwards([a, k, l], [k], [l]), ['Friday', 'Sunday'], 'both are versions of a note that is gone');
    assert.deepEqual(afterwards([a, k, l], [l], [a, k]), ['Monday', 'Sunday']);
    const chain = [a, k, { ...l, extra: ['conflict=k'] }];
    assert.deepEqual(afterwards(chain, [a], only(chain, 'l')), ['Monday', 'Sunday'], 'a version of a version');
    // Somebody changed the file by hand, and now each is a version of the other one.
    const circle = [{ ...a, extra: ['conflict=k'] }, k];
    assert.equal(merge(circle, only(circle, 'a'), only(circle, 'k')).boxes.length < 3, true, 'it comes to an end');
    // The other title of a group is a note, and the group itself is not.
    const titled = [frame('g', 'One'), note('k', 'Two', { x: 900, extra: ['conflict=g'] })];
    assert.deepEqual(afterwards(titled, only(titled, 'g'), only(titled, 'k')), []);
  });

  it('a note from the same template is not a version of it', () => {
    const form = (who) => `Weekly review. What went well, what did not, what to do next week, whom to thank: ${who}`;
    const page = [note('a', form('Ann')), note('k', form('Ben'), { x: 500, extra: ['conflict=a'] }), note('t', form('Cleo'), { y: 900 })];
    assert.deepEqual(afterwards(page, without(page, 'k'), without(page, 'a')), textsOf(page));
    // Nothing says that these belong together, and there is another one like them.
    const loose = page.map(({ extra, ...b }) => b);
    assert.deepEqual(afterwards(loose, without(loose, 'k'), without(loose, 'a')), [form('Cleo')]);
  });

  it('a note and a changed copy of it: the same', () => {
    const plan = 'Take the early train to the coast, walk along the cliffs and have lunch at the lighthouse';
    const page = [note('a', `${plan}. Bring sandwiches.`), note('b', `${plan}. Ask Ann to come, too.`, { x: 500 }), note('z', 'Else', { y: 900 })];
    assert.deepEqual(afterwards(page, without(page, 'a'), without(page, 'b')), textsOf(page));
    const third = [...page, note('c', `${plan}!`, { x: 900 })];
    assert.deepEqual(afterwards(third, without(third, 'a'), without(third, 'b')), ['Else', `${plan}!`], 'one version is left');
    // In a group that was deleted with everything in it.
    const framed = [frame('g', 'One'), { ...page[0], group: 'g' }, frame('h', 'Two'), { ...page[1], group: 'h' }, page[2]];
    const { boxes } = merge(framed, without(framed, 'g', 'a'), without(framed, 'h', 'b'));
    assert.deepEqual(boxes.map(({ id, group }) => [id, group]), [['a', undefined], ['b', undefined], ['z', undefined]]);
  });

  it('short notes, and ones that only have some words in common, are just two notes', () => {
    const page = [note('a', 'Buy milk at the corner shop'), note('b', 'Buy bread at the corner shop', { x: 500 })];
    assert.deepEqual(afterwards(page, without(page, 'a'), without(page, 'b')), []);
    const long = [note('a', 'The report about the second quarter has to be sent to Ann before she leaves for her holidays in the mountains'),
      note('b', 'The cat has to go to the vet before we leave, and somebody has to look after the plants in the garden', { x: 500 })];
    assert.deepEqual(afterwards(long, without(long, 'a'), without(long, 'b')), []);
  });

  it('two copies of a template that are filled in do not bring the empty one back', () => {
    const page = [note('a', SAME), note('b', SAME, { x: 500 })];
    const [a, b] = [change(page, 'a', { text: 'Filled in' }), change(page, 'b', { text: 'Filled in, too' })];
    assert.deepEqual(afterwards(page, a, b), ['Filled in', 'Filled in, too']);
  });

  it('lines count, too: the other version was used here, and changed since', () => {
    const lines = ['one', 'two', 'three', 'four', 'five'];
    const page = [note('a', lines.join('\n')), note('k', lines.join('\n'), { x: 500, extra: ['conflict=a'] })];
    const there = change(page, 'a', { text: 'one\ntwo' }); // the rest of it is in the other version
    for (const text of ['one\ntwo\nthree\nfour\nfive\nsix', 'ONE\ntwo\nthree\nfour\nfive', 'ONE\ntwo\n\nthree\nfour\nfive\nsix']) {
      const left = afterwards(page, change(without(page, 'k'), 'a', { text }), there).join('\n').split('\n');
      for (const line of new Set([...lines.slice(1), ...text.split('\n')])) assert.ok(left.includes(line), `${line} is missing after ${JSON.stringify(text)}`);
    }
  });

  it('what is on the page in another way needs no second box', () => {
    const page = [note('a', SAME), note('k', SAME, { x: 500, extra: ['conflict=a'] })];
    const longer = `Title\n${SAME}\nand so on`;
    assert.deepEqual(afterwards(page, change(page, 'k', { text: 'Newer' }), change(page, 'a', { text: longer })), ['Newer', longer].sort());
    assert.deepEqual(afterwards(page, without(page, 'k'), [...change(page, 'a', { text: 'Rewritten' }), note('n', longer)]), ['Rewritten', longer].sort());
  });
});

describe('order', () => {
  const five = ['a', 'b', 'c', 'd', 'e'].map((id) => note(id, id));
  const put = (boxes, after, ...added) => boxes.flatMap((b) => (b.id === after ? [b, ...added] : [b]));

  it('new boxes keep their place, whoever merges', () => {
    const mine = put(five, 'b', note('m1', 'm1'), note('m2', 'm2'));
    const theirs = [note('t0', 't0'), ...put(put(five, 'b', note('t1', 't1')), 'e', note('t2', 't2'))];
    const here = ids(merge(five, mine, theirs).boxes);
    assert.deepEqual(here, ['t0', 'a', 'b', 'm1', 'm2', 't1', 'c', 'd', 'e', 't2']);
    assert.deepEqual(ids(merge(five, theirs, mine).boxes), here);
  });

  it('who rearranged the boxes decides', () => {
    const turned = [...five].reverse();
    assert.deepEqual(ids(merge(five, turned, put(five, 'c', note('t', 't'))).boxes), ['e', 'd', 'c', 't', 'b', 'a']);
    assert.deepEqual(ids(merge(five, put(five, 'c', note('m', 'm')), turned).boxes), ['e', 'd', 'c', 'm', 'b', 'a']);
  });

  it('the box before it is gone', () => {
    const theirs = without(five, 'b', 'c');
    assert.deepEqual(ids(merge(five, put(five, 'c', note('m', 'm')), theirs).boxes), ['a', 'm', 'd', 'e']);
  });
});

describe('groups', () => {
  const PAGE = [frame('g', 'Plans'), note('a', 'One', { x: 124, y: 160, w: 200, group: 'g' }), note('b', 'Two', { x: 400, y: 160, w: 200, group: 'g' }), note('c', 'Free', { x: 900 })];
  const movedBy = (boxes, dx, dy, ...which) => boxes.map((b) => (which.includes(b.id) ? { ...b, x: b.x + dx, y: b.y + dy } : b));
  const ungrouped = (boxes) => without(boxes, 'g').map(({ group, ...box }) => box);

  it('no box is in a group that is gone', () => {
    // Ungrouped there, while a box in it was changed and another one was added here.
    const mine = [...change(PAGE, 'a', { text: 'One, mine' }), note('n', 'New', { x: 150, y: 300, group: 'g' })];
    const { boxes } = merge(PAGE, mine, ungrouped(PAGE));
    assert.deepEqual(boxes.map((b) => [b.id, b.group]), [['a', undefined], ['b', undefined], ['c', undefined], ['n', undefined]]);
    assert.deepEqual([byId(boxes).n.x, byId(boxes).n.y], [150, 300]);
    assert.equal(byId(boxes).a.text, 'One, mine');
  });

  it('a group that was deleted with its boxes leaves the one that was changed', () => {
    const { boxes, conflicts } = merge(PAGE, change(PAGE, 'a', { text: 'One, mine' }), without(PAGE, 'g', 'a', 'b'));
    assert.deepEqual(ids(boxes), ['a', 'c']);
    assert.equal('group' in boxes[0], false);
    assert.deepEqual(conflicts, [{ id: 'a', kind: 'kept' }]);
  });

  it('moved as a whole on one side, with changes in it on the other', () => {
    const moved = movedBy(PAGE, 1000, 50, 'g', 'a', 'b');
    const inside = [...movedBy(PAGE, 0, 80, 'a'), note('n', 'New', { x: 150, y: 300, group: 'g' })];
    for (const [mine, theirs] of [[moved, inside], [inside, moved]]) {
      const { g, a, b, n } = byId(merge(PAGE, mine, theirs).boxes);
      assert.deepEqual([g.x, g.y], [1100, 150]);
      assert.deepEqual([a.x, a.y, a.group], [1124, 290, 'g'], 'moved in the group, and with it');
      assert.deepEqual([b.x, b.y, b.group], [1400, 210, 'g']);
      assert.deepEqual([n.x, n.y, n.group], [1150, 350, 'g'], 'added to the group, and moved with it');
    }
  });

  it('a box that was put into the group there goes where the group went here', () => {
    const joined = change(PAGE, 'c', { x: 150, y: 300, group: 'g' });
    const { c } = byId(merge(PAGE, movedBy(PAGE, 0, 500, 'g', 'a', 'b'), joined).boxes);
    assert.deepEqual([c.x, c.y, c.group], [150, 800, 'g']);
  });

  it('a box that was taken out there stays out, when the group was only moved here', () => {
    const { group, ...free } = byId(PAGE).a;
    const out = PAGE.map((b) => (b.id === 'a' ? { ...free, x: 50, y: 900 } : b));
    const { a } = byId(merge(PAGE, movedBy(PAGE, 300, 0, 'g', 'a', 'b'), out).boxes);
    assert.deepEqual([a.x, a.y, a.group], [50, 900, undefined]);
  });

  it('a left edge that was pulled does not move the boxes', () => {
    const wider = change(PAGE, 'g', { x: 40, w: 660 });
    const { g, a } = byId(merge(PAGE, wider, change(PAGE, 'a', { y: 300 })).boxes);
    assert.deepEqual([g.x, g.w, a.x, a.y], [40, 660, 124, 300]);
  });

  it('made larger on both sides: large enough for both', () => {
    const { g } = byId(merge(PAGE, change(PAGE, 'g', { w: 900 }), change(PAGE, 'g', { h: 800 })).boxes);
    assert.deepEqual([g.w, g.h], [900, 800]);
  });

  it('two new titles make one', () => {
    const { boxes, conflicts } = merge(PAGE, change(PAGE, 'g', { title: 'Goals' }), change(PAGE, 'g', { title: 'Ideas' }));
    assert.equal(byId(boxes).g.title, 'Goals / Ideas');
    assert.deepEqual(conflicts, []);
    // Typing on in one of them does not make the title longer and longer.
    const next = merge(change(PAGE, 'g', { title: 'Goals' }), change(PAGE, 'g', { title: 'Goals 2027' }), boxes);
    assert.equal(byId(next.boxes).g.title, 'Goals 2027 / Ideas');
  });

  it('two titles that do not fit in one line: the other one becomes a note', () => {
    const [mine, theirs] = ['M', 'T'].map((c) => change(PAGE, 'g', { title: c.repeat(100) }));
    const { boxes, conflicts } = merge(PAGE, mine, theirs);
    assert.equal(byId(boxes).g.title, 'M'.repeat(100));
    const copy = byId(boxes)[conflicts[0].copy];
    assert.deepEqual([copy.type, copy.text, copy.extra], ['text', 'T'.repeat(100), ['conflict=g']]);
    assert.deepEqual(byId(parsePage(serializeBoxes(boxes)))[copy.id], copy);
  });

  it('the other version of a box goes into its group if there is room', () => {
    const page = [frame('g', 'Plans', { w: 900 }), note('a', 'One', { x: 124, y: 160, group: 'g' })];
    const conflict = (p) => merge(p, change(p, 'a', { text: 'Mine' }), change(p, 'a', { text: 'Theirs' }));
    const roomy = conflict(page).boxes[2];
    assert.deepEqual([roomy.x, roomy.y, roomy.group], [448, 160, 'g']);
    const tight = conflict(change(page, 'g', { w: 400 })).boxes[2];
    assert.deepEqual([tight.x, tight.y, tight.group], [524, 160, undefined]);
    // Boxes of a collapsed group are out of sight. The other version should not be.
    const folded = conflict(change(page, 'g', { collapsed: true })).boxes[2];
    assert.equal(folded.group, undefined);
  });
});

// ---------- whatever people do ----------
// Two people start from the same page and each makes a number of random changes. Every word is
// unique, so it is easy to tell where it went.
describe('thousands of random changes', () => {
  let words = 0;
  const word = () => `w${words += 1}x`; // none is the start of another one

  /** Random numbers that are the same on every run, so that a failure can be looked at. */
  function dice(seed) {
    words = 0;
    let n = seed * 2654435761;
    const next = () => {
      n = (n + 0x6d2b79f5) | 0;
      let t = Math.imul(n ^ (n >>> 15), 1 | n);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return { upTo: (max) => Math.floor(next() * max), one: (list) => list[Math.floor(next() * list.length)], chance: (p) => next() < p };
  }

  const allWords = (boxes) => boxes.flatMap((b) => `${b.text || ''} ${b.title || ''}`.match(/w\d+x/g) || []);
  const wordsIn = (boxes) => new Set(allWords(boxes));
  const COLOR = ['red', 'blue', undefined];

  function randomPage(r) {
    const boxes = [];
    for (let i = r.upTo(9); i > 0; i -= 1) {
      const text = Array.from({ length: 1 + r.upTo(5) }, () => (r.chance(0.2) ? '' : word())).join('\n').trim() || word();
      boxes.push(note(`b${words}`, text, { x: r.upTo(2000), y: 30 + r.upTo(2000), w: 140 + r.upTo(500) }));
    }
    for (let i = r.upTo(3); i > 0 && boxes.length; i -= 1) changes.group(boxes, r);
    return boxes;
  }

  const texts = (boxes) => boxes.filter((b) => b.type === 'text');
  const changes = {
    add: (boxes, r) => boxes.splice(r.upTo(boxes.length + 1), 0, note(`n${word()}`, word(), { x: r.upTo(2000), y: 30 + r.upTo(2000) })),
    addToGroup(boxes, r) {
      const g = r.one(boxes.filter((b) => b.type === 'group'));
      if (g) boxes.push(note(`n${word()}`, word(), { x: g.x + 20, y: g.y + 60, w: 200, group: g.id }));
    },
    remove: (boxes, r) => { boxes.splice(r.upTo(boxes.length), 1); settle(boxes); },
    removeGroup(boxes, r) {
      const g = r.one(boxes.filter((b) => b.type === 'group'));
      if (g) boxes.splice(0, boxes.length, ...boxes.filter((b) => b !== g && b.group !== g.id));
    },
    ungroup(boxes, r) {
      const g = r.one(boxes.filter((b) => b.type === 'group'));
      if (g) { boxes.splice(boxes.indexOf(g), 1); settle(boxes); }
    },
    group(boxes, r) {
      const some = texts(boxes).filter(() => r.chance(0.4));
      const g = frame(`g${word()}`, word(), { x: r.upTo(900), y: 30 + r.upTo(900) });
      for (const b of some) b.group = g.id;
      boxes.splice(r.upTo(boxes.length + 1), 0, g);
    },
    moveGroup(boxes, r) {
      const g = r.one(boxes.filter((b) => b.type === 'group'));
      const [dx, dy] = [r.upTo(400), r.upTo(400)];
      for (const b of boxes) if (g && (b === g || b.group === g.id)) { b.x += dx; b.y += dy; }
    },
    title: (boxes, r) => { const g = r.one(boxes.filter((b) => b.type === 'group')); if (g) g.title = word(); },
    move: (boxes, r) => { const b = r.one(boxes); if (b) Object.assign(b, { x: r.upTo(2000), y: 30 + r.upTo(2000) }); },
    resize: (boxes, r) => { const b = r.one(boxes); if (b) b.w = 140 + r.upTo(700); },
    colour: (boxes, r) => { const b = r.one(boxes); const c = r.one(COLOR); if (b) { if (c) b.color = c; else delete b.color; } },
    unknown: (boxes, r) => { const b = r.one(boxes); if (b) b.extra = [`a${r.upTo(3)}=${r.upTo(9)}`, ...(b.extra || []).slice(0, 1).filter((e) => e[1] === '9')]; },
    reorder: (boxes, r) => { if (boxes.length) boxes.push(...boxes.splice(r.upTo(boxes.length), 1)); },
    append: (boxes, r) => { const b = r.one(texts(boxes)); if (b) b.text += `${r.one(['\n', '\n\n', ' '])}${word()}`; },
    insertLine: (boxes, r) => edit(boxes, r, (lines, at) => lines.splice(at, 0, word())),
    changeLine: (boxes, r) => edit(boxes, r, (lines, at) => lines.splice(at, 1, word())),
    addToLine: (boxes, r) => edit(boxes, r, (lines, at) => { lines[at] = r.chance(0.5) ? `${lines[at]} ${word()}` : `${word()} ${lines[at]}`; }),
    removeLine: (boxes, r) => edit(boxes, r, (lines, at) => lines.splice(at, 1)),
    moveLine: (boxes, r) => edit(boxes, r, (lines, at) => lines.push(...lines.splice(at, 1))),
  };
  const edit = (boxes, r, fn) => {
    const b = r.one(texts(boxes));
    if (!b) return;
    const lines = b.text.split('\n');
    fn(lines, r.upTo(lines.length));
    b.text = lines.join('\n').trim() || word();
  };
  const settle = (boxes) => { for (const b of boxes) if (b.group && !boxes.some((g) => g.id === b.group)) delete b.group; };
  const asInFile = (boxes) => parsePage(serializeBoxes(boxes));

  function someChanges(page, r, count) {
    const boxes = structuredClone(page);
    for (let i = r.upTo(count); i > 0; i -= 1) changes[r.one(Object.keys(changes))](boxes, r);
    return asInFile(boxes);
  }

  // `after` (one of the two sides) has its boxes in the order of `before`: nobody rearranged them.
  const sameOrder = (before, after) => {
    const both = new Set(ids(before).filter((id) => ids(after).includes(id)));
    return ids(before).filter((id) => both.has(id)).join() === ids(after).filter((id) => both.has(id)).join();
  };

  function checkResult(base, mine, theirs, boxes) {
    const [inBase, inMine, inTheirs, inResult] = [base, mine, theirs, boxes].map(wordsIn);
    for (const w of new Set([...inMine, ...inTheirs])) {
      // A word may only be missing when one of the two took it out.
      const takenOut = inBase.has(w) && (!inMine.has(w) || !inTheirs.has(w));
      if (!takenOut) assert.ok(inResult.has(w), `${w} is missing`);
    }
    for (const w of inResult) assert.ok(inMine.has(w) || inTheirs.has(w), `${w} came back from nowhere`);
    assert.equal(new Set(ids(boxes)).size, boxes.length, 'every box once');
    for (const b of boxes) {
      if (b.group) assert.equal(boxes.find((g) => g.id === b.group)?.type, 'group', `${b.id} is in a group that is there`);
      if (b.type === 'group') assert.equal(b.group, undefined);
    }
    assert.deepEqual(asInFile(boxes), boxes, 'the file says the same');
    const inOrder = (side) => sameOrder(side, boxes);
    if (sameOrder(base, mine)) assert.ok(inOrder(theirs), 'their boxes are in their order');
    if (sameOrder(base, theirs)) assert.ok(inOrder(mine), 'my boxes are in my order');
  }

  /** What is on the page, without what depends on who saved last. */
  const gist = (boxes) => boxes.map((b) => (b.type === 'group' ? b.title.split(' / ').sort().join(' / ') : b.text)).sort();

  it('lose no word, keep the order and the groups, whoever merges', () => {
    let conflicts = 0;
    for (let seed = 1; seed <= 6000; seed += 1) {
      const r = dice(seed);
      const base = asInFile(randomPage(r));
      const [mine, theirs] = [someChanges(base, r, 14), someChanges(base, r, 14)];
      try {
        const here = merge(base, mine, theirs);
        const there = merge(base, theirs, mine);
        checkResult(base, mine, theirs, here.boxes);
        checkResult(base, theirs, mine, there.boxes);
        assert.deepEqual(gist(here.boxes), gist(there.boxes), 'the same texts whoever merges');
        const kinds = (list, back) => list.map((c) => `${c.id} ${back[c.kind] || c.kind}`).sort();
        assert.deepEqual(kinds(here.conflicts, {}), kinds(there.conflicts, { kept: 'back', back: 'kept' }));
        // Once merged there is nothing left to do, on either side.
        assert.deepEqual(merge(here.boxes, here.boxes, here.boxes).boxes, here.boxes);
        assert.deepEqual(merge(theirs, here.boxes, theirs).boxes, here.boxes);
        assert.deepEqual(merge(mine, mine, here.boxes).boxes, here.boxes);
        conflicts += here.conflicts.length;
      } catch (err) {
        throw new Error(`seed ${seed}: ${err.message}\n${[base, mine, theirs].map(serializeBoxes).join('\n=======\n')}`, { cause: err });
      }
    }
    assert.ok(conflicts > 1000, `there were real conflicts among them: ${conflicts}`);
  });

  it('without a change in the same place the result is the same, box for box', () => {
    let compared = 0;
    for (let seed = 1; seed <= 4000; seed += 1) {
      const r = dice(seed + 100_000);
      const base = asInFile(randomPage(r));
      // One side changes some boxes, the other side the rest, and both add new ones.
      const own = new Set(ids(base).filter(() => r.chance(0.5)));
      const some = (mineOnly) => {
        const boxes = structuredClone(base);
        for (let i = r.upTo(10); i > 0; i -= 1) {
          const b = r.one(boxes.filter((box) => own.has(box.id) === mineOnly && box.type === 'text'));
          if (r.chance(0.3) || !b) changes.add(boxes, r);
          else if (r.chance(0.2)) boxes.splice(boxes.indexOf(b), 1);
          else if (r.chance(0.5)) b.text += ` ${word()}`;
          else Object.assign(b, { x: r.upTo(2000), color: 'red' });
        }
        return asInFile(boxes);
      };
      const [mine, theirs] = [some(true), some(false)];
      const [here, there] = [merge(base, mine, theirs), merge(base, theirs, mine)];
      assert.deepEqual(here.conflicts, []);
      assert.equal(serializeBoxes(here.boxes), serializeBoxes(there.boxes), `seed ${seed}`);
      compared += 1;
    }
    assert.equal(compared, 4000);
  });

  it('a note that both sides still have in some version does not go', () => {
    let saved = 0;
    for (let seed = 1; seed <= 5000; seed += 1) {
      const r = dice(seed + 300_000);
      const page = randomPage(r);
      // One note gets one to three other versions, also versions of versions.
      const family = [note('v0', `${word()}\n${word()}`)];
      for (let i = r.upTo(3); i >= 0; i -= 1) family.push(note(`v${i + 1}`, word(), { x: 500, extra: [`conflict=${r.one(family).id}`] }));
      for (const b of family) page.splice(r.upTo(page.length + 1), 0, b);
      const base = asInFile(page);
      const some = () => {
        const boxes = structuredClone(base);
        const versions = () => boxes.filter((b) => /^v/.test(b.id));
        for (let i = r.upTo(6); i > 0; i -= 1) {
          const b = r.one(versions());
          if (!b || r.chance(0.2)) changes[r.one(Object.keys(changes))](boxes, r);
          else if (r.chance(0.8)) boxes.splice(boxes.indexOf(b), 1);
          else if (r.chance(0.5)) delete b.extra; // “Keep both”
          else b.text = r.one(versions()).text; // “Use this”
        }
        return asInFile(boxes);
      };
      const [mine, theirs] = [some(), some()];
      const has = (boxes) => boxes.some((b) => /^v/.test(b.id) || b.extra?.some((raw) => /^conflict=v/.test(raw)));
      for (const [one, other] of [[mine, theirs], [theirs, mine]]) {
        const { boxes, conflicts } = merge(base, one, other);
        checkResult(base, one, other, boxes);
        if (has(one) && has(other)) assert.ok(has(boxes), `seed ${seed}: both had a version\n${[base, one, other].map(serializeBoxes).join('\n=======\n')}`);
        if (conflicts.some((c) => c.kind === 'each')) saved += 1;
      }
    }
    assert.ok(saved > 300, `it was like that now and then: ${saved}`);
  });

  it('several people saving in turns end up with the same page and every word', () => {
    for (let seed = 1; seed <= 600; seed += 1) {
      const r = dice(seed + 200_000);
      let file = asInFile(randomPage(r));
      const windows = Array.from({ length: 2 + r.upTo(3) }, () => ({ base: file, mine: file }));
      const gone = new Set();    // words that somebody took out on purpose
      const typed = new Set();
      for (let i = 0; i < 40; i += 1) {
        const w = r.one(windows);
        if (r.chance(0.6)) {
          const next = someChanges(w.mine, r, 5);
          // (After a conflict a word can be in two boxes. Each of them can be taken out.)
          const left = allWords(next);
          for (const x of allWords(w.mine)) {
            if (left.includes(x)) left.splice(left.indexOf(x), 1); else gone.add(x);
          }
          for (const x of allWords(next)) typed.add(x);
          w.mine = next;
        } else {
          file = asInFile(merge(w.base, w.mine, file).boxes);
          w.base = w.mine = file;
        }
      }
      for (const w of [...windows, ...windows]) {
        file = asInFile(merge(w.base, w.mine, file).boxes);
        w.base = w.mine = file;
      }
      const left = wordsIn(file);
      for (const x of typed) if (!gone.has(x)) assert.ok(left.has(x), `seed ${seed}: ${x} is missing`);
    }
  });
});

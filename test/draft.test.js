// What a window knows about a page, and several windows saving the same one over a bad
// connection. No browser needed: node --test test/draft.test.js
'use strict';
const { before, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');

let d; // draft.js
let parsePage;
let serializeBoxes;
before(async () => {
  d = await import('../public/js/draft.js');
  ({ parsePage, serializeBoxes } = await import('../public/js/format.js'));
});

const note = (id, text, more = {}) => ({ id, type: 'text', x: 100, y: 100, w: 300, text, ...more });
const byId = (boxes) => Object.fromEntries(boxes.map((b) => [b.id, b]));
const change = (boxes, id, more) => boxes.map((b) => (b.id === id ? { ...b, ...more } : b));
const revOf = (content) => createHash('sha256').update(content).digest('hex').slice(0, 16);
const PAGE = [note('a', 'One'), note('b', 'Two', { x: 500 })];
const content = (boxes) => serializeBoxes(boxes);
const open = (boxes) => d.createDraft({ id: 'Page', rev: revOf(content(boxes)), content: content(boxes) });
const theyHave = (boxes) => ({ rev: revOf(content(boxes)), content: content(boxes) });

describe('knowing a page by its boxes', () => {
  const lone = (text) => `${text}\n`; // a file from another program, with no box lines in it
  it('finds it again after boxes were changed, moved, added or removed', () => {
    const draft = open([...PAGE, note('c', 'Three')]);
    assert.ok(d.isSamePage(draft, content(change(PAGE, 'a', { text: 'Rewritten', x: 900 }))));
    assert.ok(d.isSamePage(draft, content([...PAGE, note('n', 'New')])));
  });
  it('is not taken in by another page', () => {
    const draft = open(PAGE);
    assert.ok(!d.isSamePage(draft, content([note('n', 'One'), note('m', 'Two')])));
    assert.ok(!d.isSamePage(draft, ''));
    assert.ok(!d.isSamePage(open([note('a', '1'), note('b', '2'), note('c', '3')]), content([note('a', '1')])), 'one box that was carried over');
  });
  it('counts what is left of it, for a page that was mostly cleared out', () => {
    const draft = open([note('a', '1'), note('b', '2'), note('c', '3')]);
    assert.equal(d.boxesIn(content([note('c', 'Three'), note('n', 'New')]), draft), 1);
    assert.equal(d.boxesIn(content([note('n', '3')]), draft), 0);
    assert.equal(d.boxesIn('', draft), 0);
  });
  it('pages without ids are compared by what they say', () => {
    const draft = d.createDraft({ id: 'Page', rev: '1', content: lone('Shopping\n- milk') });
    assert.ok(d.isSamePage(draft, lone('Shopping\n- eggs')));
    assert.ok(!d.isSamePage(draft, lone('Something else')));
  });
});

describe('a page that is opened again before it was saved', () => {
  it('shows what was changed, whatever the file says', () => {
    const draft = open(PAGE);
    d.take(draft, change(PAGE, 'a', { text: 'One, changed' }));
    const live = structuredClone(PAGE); // the canvas, as the file was read
    d.opened(draft, live);
    const { boxes, changed, waiting } = d.toShow(draft, live);
    assert.deepEqual([boxes.map((b) => b.text), changed, waiting], [['One, changed', 'Two'], true, false]);
    assert.equal(boxes[1], live[1], 'what is the same is not touched');
    d.wasShown(draft, boxes);
    assert.deepEqual(d.take(draft, boxes), []);
    assert.equal(byId(draft.next).a.text, 'One, changed');
  });
});

describe('a save whose answer got lost', () => {
  /** The person typed, it was sent, nothing came back, and they typed on. */
  function typedOn(first, then) {
    const draft = open(PAGE);
    d.take(draft, first);
    const sent = draft.next;
    d.unanswered(draft, sent);
    d.take(draft, then);
    return { draft, sent };
  }

  it('it had arrived: typing on is not a conflict', () => {
    const { draft, sent } = typedOn(change(PAGE, 'a', { text: 'One and' }), change(PAGE, 'a', { text: 'One and more' }));
    assert.deepEqual(d.learn(draft, theyHave(sent)), []);
    assert.deepEqual(draft.next.map((b) => b.text), ['One and more', 'Two']);
  });

  it('it had arrived, and somebody went on from there', () => {
    const { draft, sent } = typedOn([...change(PAGE, 'a', { text: 'One\nmine' }), note('n', 'New')], [...change(PAGE, 'a', { text: 'One\nmine, more' }), note('n', 'New, more')]);
    const theirs = change(change(sent, 'a', { text: 'One\nmine\ntheirs' }), 'b', { text: 'Two, theirs' });
    assert.deepEqual(d.learn(draft, theyHave(theirs)), []);
    assert.deepEqual(draft.next.map((b) => b.text), ['One\nmine, more\ntheirs', 'Two, theirs', 'New, more']);
  });

  it('it had not arrived: what they wrote does not push mine out', () => {
    const { draft } = typedOn(change(PAGE, 'a', { text: 'One\n\nmine' }), change(PAGE, 'a', { text: 'One\n\nmine' }));
    assert.deepEqual(d.learn(draft, theyHave(change(PAGE, 'a', { text: 'One\n\ntheirs' }))), []);
    assert.equal(byId(draft.next).a.text, 'One\n\nmine\n\ntheirs');
  });

  it('it is still on its way while the page is looked at: later it is not taken for a change of theirs', () => {
    const { draft, sent } = typedOn(change(PAGE, 'a', { text: 'Alpha' }), change(PAGE, 'a', { text: 'Beta' }));
    assert.deepEqual(d.learn(draft, theyHave(PAGE)), []);
    assert.equal(byId(draft.next).a.text, 'Beta');
    assert.deepEqual(d.learn(draft, theyHave(sent)), []);
    assert.deepEqual(draft.next.map((b) => b.text), ['Beta', 'Two']);
  });

  it('a box that was deleted and brought back meanwhile stays', () => {
    const { draft, sent } = typedOn(PAGE.slice(1), PAGE);
    assert.deepEqual(d.learn(draft, theyHave(sent)), []);
    assert.deepEqual(draft.next.map((b) => b.id).sort(), ['a', 'b']);
  });

  it('a box that was added and deleted meanwhile stays away', () => {
    const { draft, sent } = typedOn([...PAGE, note('n', 'New')], PAGE);
    assert.deepEqual(d.learn(draft, theyHave(sent)), []);
    assert.deepEqual(draft.next.map((b) => b.id), ['a', 'b']);
  });

  it('a copy that was edited here is not taken for an old one, though it may have arrived', () => {
    // Beside my text is their first version, and I have taken a line out of it. No answer yet.
    const draft = open(change(PAGE, 'a', { text: 'theirs\nand more' }));
    const copy = note('c', 'theirs', { extra: ['conflict=a'] });
    d.take(draft, [...change(PAGE, 'a', { text: 'mine' }), copy]);
    d.unanswered(draft, draft.next);
    // Somebody else has put the same version aside, in the same box, for a third one.
    d.learn(draft, theyHave([...change(PAGE, 'a', { text: 'a third one' }), { ...copy, text: 'theirs\nand more' }]));
    const texts = draft.next.filter((b) => b.id === 'a' || b.extra).map((b) => b.text);
    assert.deepEqual([texts.length, texts.includes('mine'), texts.includes('a third one'), texts.some((text) => text.startsWith('theirs'))], [3, true, true, true], texts.join(' | '));
  });

  it('only a few versions are remembered', () => {
    const draft = open(PAGE);
    for (let i = 0; i < 50; i += 1) { d.take(draft, change(PAGE, 'a', { text: `One ${i}` })); d.unanswered(draft, draft.next); d.unanswered(draft, draft.next); }
    assert.equal(draft.own.length, 8);
    assert.deepEqual(draft.own.map((v) => byId(v).a.text).filter((t) => /^One (0|1|49)$/.test(t)), ['One 0', 'One 1', 'One 49']);
  });
});

describe('a box in somebody\'s hand', () => {
  it('is left alone while the others are updated, and merged when they let go', () => {
    const draft = open(PAGE);
    const live = structuredClone(PAGE);
    const held = new Set(['a']);
    d.learn(draft, theyHave([note('a', 'One\ntheirs', { x: 40 }), note('b', 'Two, theirs'), note('c', 'Three')]));
    const first = d.toShow(draft, live, held);
    assert.deepEqual([first.changed, first.waiting], [true, true]);
    assert.equal(first.boxes[0], live[0], 'the very same object');
    assert.deepEqual(first.boxes.slice(1).map((b) => b.text), ['Two, theirs', 'Three']);
    d.wasShown(draft, first.boxes);

    first.boxes[0].text = 'One, mine';
    assert.deepEqual(d.take(draft, first.boxes), []);
    assert.equal(byId(draft.next).a.text, 'One, mine\ntheirs', 'this is what is saved meanwhile');
    const then = d.toShow(draft, first.boxes);
    assert.deepEqual([then.changed, then.waiting], [true, false]);
    assert.deepEqual([then.boxes[0].text, then.boxes[0].x], ['One, mine\ntheirs', 40]);
  });

  it('that was deleted elsewhere stays until they let go, and for good if they changed it', () => {
    for (const changed of [false, true]) {
      const draft = open(PAGE);
      const live = structuredClone(PAGE);
      d.learn(draft, theyHave(PAGE.slice(1)));
      const first = d.toShow(draft, live, new Set(['a']));
      assert.deepEqual(first.boxes.map((b) => b.id), ['a', 'b']);
      assert.equal(first.waiting, true);
      d.wasShown(draft, first.boxes);
      if (changed) live[0].text = 'One, mine';
      assert.deepEqual(d.take(draft, first.boxes).map((c) => c.kind), changed ? ['kept'] : []);
      assert.deepEqual(d.toShow(draft, first.boxes).boxes.map((b) => b.id), changed ? ['a', 'b'] : ['b']);
    }
  });

  it('a drag counts once it is over', () => {
    const draft = open(PAGE);
    const live = change(PAGE, 'b', { x: 777 });
    d.take(draft, live, new Set(['b']));
    assert.equal(d.isSaved(draft), true, 'nothing to save in the middle of a drag');
    d.learn(draft, theyHave([note('a', 'One'), note('b', 'Two, theirs', { x: 500 })]));
    const { boxes } = d.toShow(draft, live, new Set(['b']));
    assert.equal(boxes[1], live[1]);
    d.wasShown(draft, boxes, new Set(['b']));
    d.take(draft, boxes);
    assert.deepEqual([byId(draft.next).b.x, byId(draft.next).b.text], [777, 'Two, theirs']);
  });

  it('what was written right before a drag counts during it', () => {
    const draft = open(PAGE);
    const live = [...change(PAGE, 'b', { x: 777, group: 'g', h: 90, text: 'Two, and more' }), note('n', 'New')];
    d.take(draft, live, new Set(['b', 'n']));
    assert.deepEqual(byId(draft.next).b, { ...PAGE[1], text: 'Two, and more' }, 'the text, but not the place');
    assert.equal(byId(draft.next).n.text, 'New', 'a new box counts where it is');
    const { boxes } = d.toShow(draft, live, new Set(['b', 'n']));
    d.wasShown(draft, boxes, new Set(['b', 'n']));
    assert.deepEqual(d.take(draft, boxes, new Set(['b', 'n'])), []);
    assert.equal(byId(draft.next).b.x, 500, 'still not the place');
    d.take(draft, boxes);
    assert.deepEqual(byId(draft.next).b, { ...PAGE[1], x: 777, h: 90, text: 'Two, and more' });
  });

  it('whose group was taken apart elsewhere is in no group once they let go', () => {
    const page = [{ id: 'g', type: 'group', title: 'Group', x: 50, y: 50, w: 600, h: 300, text: '' }, note('a', 'One', { group: 'g' })];
    const draft = open(page);
    const live = structuredClone(parsePage(content(page)));
    d.learn(draft, theyHave([note('a', 'One')]));
    const first = d.toShow(draft, live, new Set(['a']));
    assert.deepEqual([first.boxes.map((b) => b.id), first.waiting], [['a'], true]);
    assert.equal(first.boxes[0], live[1]);
    // It still names the group, but the page file would not say so.
    d.wasShown(draft, first.boxes);
    d.take(draft, first.boxes);
    const then = d.toShow(draft, first.boxes);
    assert.deepEqual([then.changed, 'group' in then.boxes[0]], [true, false]);
  });

  it('a new box with nothing in it yet is not in the file, and not taken away', () => {
    const draft = open(PAGE);
    const live = [PAGE[0], note('n', ''), PAGE[1]];
    d.take(draft, live);
    assert.equal(d.isSaved(draft), true);
    d.learn(draft, theyHave([PAGE[0]]));
    const { boxes, waiting } = d.toShow(draft, live, new Set(['n']));
    assert.deepEqual(boxes.map((b) => b.id), ['a', 'n']);
    assert.equal(waiting, false);
  });
});

describe('a box that was just added', () => {
  it('stays on the canvas, even if nobody has said yet that it is there', () => {
    const draft = open(PAGE);
    const live = [...structuredClone(PAGE), note('n', 'New', { y: 600 })];
    d.learn(draft, theyHave(change(PAGE, 'b', { text: 'Two from elsewhere' })));
    const { boxes, changed, waiting } = d.toShow(draft, live);
    assert.deepEqual([boxes.map((b) => b.text), changed, waiting], [['One', 'Two from elsewhere', 'New'], true, false]);
    assert.equal(boxes[2], live[2]);
    d.wasShown(draft, boxes);
    assert.equal(d.isSaved(draft), true, 'it is not taken in behind anybody\'s back');
    d.take(draft, boxes); // now they have
    assert.deepEqual(draft.next.map((b) => b.id), ['a', 'b', 'n']);
    d.learn(draft, theyHave(PAGE));
    assert.deepEqual(d.toShow(draft, boxes).boxes.map((b) => b.id), ['a', 'b', 'n']);
  });

  it('goes to a page that is not open any more, whatever happened to that', () => {
    const draft = open(PAGE);
    d.add(draft, note('n', 'New', { y: 600 }));
    assert.equal(d.isSaved(draft), false);
    d.learn(draft, theyHave([PAGE[1]]));
    assert.deepEqual(draft.next.map((b) => b.id), ['b', 'n']);
  });
});

describe('keeping a draft', () => {
  it('comes back as it was', () => {
    const draft = open(PAGE);
    d.take(draft, [...change(PAGE, 'a', { text: 'One, mine' }), { id: 'g', type: 'group', x: 5, y: 40, w: 300, h: 200, title: 'G', text: '', color: 'red' }]);
    d.unanswered(draft, draft.next);
    const back = d.unpack(JSON.parse(JSON.stringify(d.pack(draft))));
    assert.deepEqual(back, { ...draft, shown: draft.next });
    assert.equal(d.textOf(back), d.textOf(draft));
    assert.equal(d.isSaved(back), false);
  });

  it('a page that nobody touched has nothing to save, however it is written', () => {
    for (const text of ['Just text', '\n\n<!-- box id=a x=5 y=1 w=20 -->\n\n\nOne   \n\n', '']) {
      const draft = d.createDraft({ id: 'P', rev: 'r', content: text });
      d.take(draft, parsePage(text));
      assert.equal(d.isSaved(draft), true, JSON.stringify(text));
    }
  });
});

// ---------- several windows and a bad connection ----------
describe('thousands of sessions over a bad connection', () => {
  let words = 0;
  const word = () => `w${words += 1}x`; // none is the start of another one
  const allWords = (boxes) => boxes.flatMap((b) => `${b.text || ''} ${b.title || ''}`.match(/w\d+x/g) || []);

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

  /** The server's side of PUT and GET /api/page. */
  function createServer(first) {
    let file = first;
    return {
      get: () => ({ rev: revOf(file), content: file }),
      put({ text, baseRev }) {
        if (text !== file && baseRev !== revOf(file)) return { conflict: true, rev: revOf(file), content: file };
        file = text;
        return { rev: revOf(file) };
      },
    };
  }

  /** A window: the canvas, what it holds, and its one save at a time. */
  function createWindow(server, record) {
    const w = { held: new Set(), dragged: new Map(), request: null, reply: null };
    const load = () => { const page = server.get(); w.draft = d.createDraft({ id: 'P', ...page }); w.live = parsePage(page.content); };
    load();

    const take = () => d.take(w.draft, w.live, w.dragged);
    const show = () => {
      const { boxes, waiting } = d.toShow(w.draft, w.live, new Set([...w.held, ...w.dragged.keys()]));
      w.live = boxes;
      w.waiting = waiting;
      d.wasShown(w.draft, boxes, w.dragged);
    };
    const bring = () => { take(); show(); };

    w.edit = (r, count) => {
      if (w.dragged.size) return;
      for (let i = r.upTo(count) + 1; i > 0; i -= 1) {
        const before = structuredClone(w.live);
        person(w, r);
        const left = allWords(w.live);
        for (const x of left) record.typed.add(x);
        // Deleting one of two notes that are alike does not mean that the text should go.
        const isSpare = (b) => !w.live.some((other) => other.id === b.id) && w.live.some((other) => isAlike(other, b));
        for (const x of allWords(before.filter((b) => !isSpare(b)))) if (left.includes(x)) left.splice(left.indexOf(x), 1); else record.gone.add(x);
      }
    };
    w.hold = (r) => { w.letGo(); const box = r.one(w.live.filter((b) => b.type === 'text')); if (box) w.held.add(box.id); };
    // What the editor does when it closes: an empty box goes.
    const close = () => {
      for (const id of w.held) w.live = w.live.filter((b) => b.id !== id || b.text.trim());
      w.held.clear();
    };
    w.letGo = () => { close(); w.dragged.clear(); bring(); };
    /** A drag begins or goes on, and a group takes its boxes along. What was written before may
     *  not have been taken in yet. */
    w.drag = (r) => {
      close();
      const box = w.live.find((b) => w.dragged.has(b.id)) || r.one(w.live);
      if (!box) return;
      if (!w.dragged.size) for (const b of withMembers(w.live, box)) w.dragged.set(b.id, { x: b.x, y: b.y });
      moveBy(w.live.filter((b) => w.dragged.has(b.id)), r);
    };
    /** It is called off: the box goes back to where it was. */
    w.callOff = () => {
      for (const [id, place] of w.dragged) Object.assign(w.live.find((b) => b.id === id), place);
      w.dragged.clear();
    };
    w.send = () => {
      if (w.request) return;
      bring();
      if (d.isSaved(w.draft)) return;
      d.unanswered(w.draft, w.draft.next);
      w.request = { version: w.draft.next, text: d.textOf(w.draft), baseRev: w.draft.rev };
    };
    /** The request reaches the server. */
    w.reach = () => { if (w.request && !w.reply) w.reply = server.put(w.request); };
    /** The answer reaches the window. */
    w.hear = () => {
      if (!w.reply) return;
      const { request, reply } = w;
      w.request = w.reply = null;
      if (reply.conflict) { take(); d.learn(w.draft, reply); show(); } else d.arrived(w.draft, request.version, reply.rev);
    };
    /** The window gives up waiting. The request may still reach the server later. */
    w.giveUp = () => { const late = w.request; const arrived = Boolean(w.reply); w.request = w.reply = null; return late && !arrived ? late : null; };
    /** The window asks for the page, as it does when something changed. */
    w.look = () => { if (w.request) return; const page = server.get(); if (page.rev === w.draft.rev) return; take(); d.learn(w.draft, page); show(); };
    /** The browser crashed. What was kept is merged into the page when it opens again. */
    w.crash = (r) => {
      take();
      const kept = JSON.parse(JSON.stringify(d.pack(w.draft)));
      w.request = w.reply = null;
      w.held.clear();
      w.dragged.clear();
      load();
      if (r.chance(0.5)) { w.draft = d.unpack(kept); d.learn(w.draft, server.get()); w.live = parsePage(server.get().content); w.draft.shown = d.createDraft({ id: 'P', ...server.get() }).file; show(); return; }
      // Or in the background, while the person already works on the page again.
      record.background.push(d.unpack(kept));
    };
    return w;
  }

  const trimmed = (text) => text.replace(/^\n+/, '').replace(/\s+$/, '');
  const isAlike = (a, b) => a.type === 'text' && b.type === 'text' && trimmed(a.text) === trimmed(b.text);
  const withMembers = (boxes, box) => boxes.filter((b) => b === box || b.group === box.id);
  function moveBy(boxes, r) {
    const [dx, dy] = [r.upTo(300), r.upTo(300)];
    for (const b of boxes) Object.assign(b, { x: b.x + dx, y: b.y + dy });
  }

  /** Make a group, take one apart, give one another title, move one, or delete one with all that is in it. */
  function groupThings(w, r) {
    const group = r.one(w.live.filter((b) => b.type === 'group'));
    const what = r.upTo(group ? 6 : 1);
    if (!what) {
      const id = `g${word()}`;
      for (const b of w.live) if (b.type === 'text' && !b.group && r.chance(0.5)) b.group = id;
      w.live = [...w.live, { id, type: 'group', title: word(), x: r.upTo(900), y: 30 + r.upTo(900), w: 700, h: 400, text: '' }];
    } else if (what === 1) {
      for (const b of w.live) if (b.group === group.id) delete b.group;
      w.live = w.live.filter((b) => b !== group);
    } else if (what === 2) group.title = word();
    else if (what === 3) { const all = withMembers(w.live, group); w.live = w.live.filter((b) => !all.includes(b)); }
    else if (what === 4) { const b = r.one(w.live.filter((other) => other.type === 'text')); if (b) b.group = group.id; }
    else moveBy(withMembers(w.live, group), r);
  }

  /** The buttons of the other version of a note: use it, keep both, or delete it. */
  function settleOther(w, r) {
    const other = r.one(w.live.filter((b) => b.extra));
    if (!other) return;
    const first = w.live.find((b) => other.extra.includes(`conflict=${b.id}`) && b.type === 'text');
    const what = r.upTo(3);
    if (what === 0 && first) first.text = other.text;
    if (what === 1 || (what === 0 && !first)) delete other.extra;
    else w.live = w.live.filter((b) => b !== other);
  }

  /** One thing a person does. Only the box in their hand, if there is one. */
  function person(w, r) {
    const texts = w.live.filter((b) => b.type === 'text');
    const inHand = texts.find((b) => w.held.has(b.id));
    const box = inHand || r.one(texts);
    const what = r.upTo(inHand ? 6 : 19);
    if (what > 16) { settleOther(w, r); return; }
    if (what > 12) { groupThings(w, r); return; }
    if (box && what === 12) { w.live = [...w.live, { ...structuredClone(box), id: `d${word()}`, x: box.x + 24, y: box.y + 24 }]; return; }
    if (!box || what === 6) { w.live = [...w.live, note(`n${word()}`, word(), { x: r.upTo(900), y: 30 + r.upTo(900) })]; return; }
    const lines = box.text.split('\n');
    const at = r.upTo(lines.length);
    if (what <= 1) box.text += `${r.one(['\n', '\n\n', ' '])}${word()}`;
    else if (what === 2) { lines.splice(at, 0, word()); box.text = lines.join('\n'); }
    else if (what === 3) { lines[at] += ` ${word()}`; box.text = lines.join('\n'); }
    else if (what === 4) { lines.splice(at, 1); box.text = lines.join('\n'); if (!inHand && !box.text.trim()) w.live = w.live.filter((b) => b !== box); }
    else if (what === 5) { lines[at] = word(); box.text = lines.join('\n'); }
    else if (what === 7) w.live = w.live.filter((b) => b !== box);
    else if (what === 8) box.color = r.one(['red', 'blue']);
    else Object.assign(box, { x: r.upTo(900), y: 30 + r.upTo(900) });
  }

  function saveInBackground(server, drafts) {
    for (const draft of drafts.splice(0)) {
      for (let i = 0; i < 5; i += 1) {
        d.learn(draft, server.get());
        if (d.isSaved(draft)) break;
        const version = draft.next;
        const reply = server.put({ text: d.textOf(draft), baseRev: draft.rev });
        assert.ok(!reply.conflict);
        d.arrived(draft, version, reply.rev);
      }
    }
  }

  function session(seed) {
    const r = dice(seed);
    const first = serializeBoxes(Array.from({ length: r.upTo(4) }, () => note(`b${word()}`, `${word()}\n${word()}\n${word()}`, { x: r.upTo(900) })));
    const server = createServer(first);
    const record = { typed: new Set(allWords(parsePage(first))), gone: new Set(), background: [] };
    const windows = Array.from({ length: 2 + r.upTo(2) }, () => createWindow(server, record));
    const late = [];
    for (let i = 0; i < 80; i += 1) {
      const w = r.one(windows);
      const what = r.upTo(100);
      if (what < 28) w.edit(r, 3);
      else if (what < 34) w.hold(r);
      else if (what < 38) w.drag(r);
      else if (what < 40) w.callOff();
      else if (what < 46) w.letGo();
      else if (what < 62) w.send();
      else if (what < 76) w.reach();
      else if (what < 88) w.hear();
      else if (what < 92) { const request = w.giveUp(); if (request) late.push(request); }
      else if (what < 93 && late.length) server.put(late.shift());
      else if (what < 98) w.look();
      else if (what === 98) w.crash(r);
      else saveInBackground(server, record.background);
    }
    // The connection is fine again, and everybody lets go of what they hold.
    saveInBackground(server, record.background);
    for (const w of windows) { w.reach(); w.hear(); w.letGo(); }
    for (let round = 0; round < 4; round += 1) for (const w of windows) { w.look(); w.send(); w.reach(); w.hear(); }
    for (const w of windows) w.look();

    const { content: file } = server.get();
    for (const w of windows) {
      assert.equal(w.request, null);
      assert.equal(d.isSaved(w.draft), true, 'everything is saved');
      // (Blank lines around a text are not written to the file.)
      assert.deepEqual(parsePage(serializeBoxes(w.live)), parsePage(file), 'every window shows the file');
      const homes = (boxes) => boxes.map((b) => `${b.id} in ${b.group}`);
      assert.deepEqual(homes(w.live), homes(parsePage(file)), 'and has every box in the right group');
    }
    const left = new Set(allWords(parsePage(file)));
    for (const x of record.typed) if (!record.gone.has(x)) assert.ok(left.has(x), `${x} is missing`);
    return parsePage(file).length;
  }

  it('end with the same page in every window, and no word lost', () => {
    for (let seed = 1; seed <= 1500; seed += 1) {
      try { session(seed); } catch (err) { throw new Error(`seed ${seed}: ${err.message}`, { cause: err }); }
    }
  });
});

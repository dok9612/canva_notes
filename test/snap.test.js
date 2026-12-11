// Tests for the geometry of snapping (public/js/snap-math.js). No browser, no dependencies:
//   node --test test/snap.test.js
'use strict';
const { test, describe, before } = require('node:test');
const assert = require('node:assert/strict');

let m;
let PAD;
let HEAD;
before(async () => {
  m = await import('../public/js/snap-math.js');
  ({ GROUP_PAD: PAD, GROUP_HEAD: HEAD } = await import('../public/js/util.js'));
});

const box = (id, x, y, w, h, more = {}) => ({ id, x, y, w, h, ...more });
const scene = (...boxes) => ({ boxes });
const lines = (guides, axis, kind) => guides.filter((g) => g.axis === axis && g.kind === kind);
const at = (guides, axis, kind) => lines(guides, axis, kind).map((g) => g.at);
/** Numbers that come out the same on every run. */
function dice(seed) {
  let s = seed;
  const next = () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; };
  return { next, int: (a, b) => a + Math.floor(next() * (b - a + 1)) };
}

describe('moving: lining up', () => {
  // One box far from the moving one on the other axis, so that only lines matter, not gaps.
  const still = box('a', 200, 100, 300, 120);
  const size = { w: 180, h: 90 };
  const cases = [
    ['left edges', 'x', 200, -1, 'edge'],
    ['centres', 'x', 350 - 90, 0, 'centre'],
    ['right edges', 'x', 500 - 180, 1, 'edge'],
    ['tops', 'y', 100, -1, 'edge'],
    ['middles', 'y', 160 - 45, 0, 'centre'],
    ['bottoms', 'y', 220 - 90, 1, 'edge'],
  ];
  for (const [name, axis, place, side, kind] of cases) {
    for (const off of [-6, -4, 0, 3, 6]) {
      test(`${name}, from ${off} away`, () => {
        const raw = { x: 900, y: 900, ...size, [axis]: place + off };
        const to = m.snapMove(raw, scene(still));
        assert.equal(to[axis], place);
        assert.equal(to[axis === 'x' ? 'y' : 'x'], 900, 'the other axis is left alone');
        const found = to.guides.filter((g) => g.axis === axis);
        assert.equal(found.length, 1);
        assert.equal(found[0].kind, kind);
        assert.equal(found[0].side, side);
      });
    }
    test(`${name}: 7 away is too far`, () => {
      const to = m.snapMove({ x: 900, y: 900, ...size, [axis]: place + 7 }, scene(still));
      assert.equal(to[axis], place + 7);
      assert.deepEqual(to.guides, []);
    });
  }

  test('both axes at once, each on its own', () => {
    const to = m.snapMove({ x: 203, y: 604, w: 180, h: 90 }, scene(still, box('b', 900, 600, 200, 200)));
    assert.deepEqual([to.x, to.y], [200, 600]);
    assert.deepEqual(at(to.guides, 'x', 'edge'), [200]);
    assert.deepEqual(at(to.guides, 'y', 'edge'), [600]);
  });

  test('a guide runs through every box that shares the line, and only those', () => {
    const to = m.snapMove({ x: 102, y: 640, w: 80, h: 50 }, scene(
      box('a', 100, 40, 300, 60), box('b', 100, 400, 200, 60), box('c', 130, 1000, 150, 60)));
    const [guide] = lines(to.guides, 'x', 'edge');
    assert.deepEqual([guide.at, guide.from, guide.to], [100, 40, 690]);
    assert.deepEqual(guide.boxes.map((b) => b.id), ['a', 'b']);
  });

  test('two boxes of one size line up on both edges and in the middle', () => {
    const to = m.snapMove({ x: 198, y: 500, w: 300, h: 120 }, scene(still));
    assert.equal(to.x, 200);
    assert.deepEqual(to.guides.filter((g) => g.axis === 'x').map((g) => [g.kind, g.at]), [['edge', 200], ['centre', 350], ['edge', 500]]);
  });

  test('centres of an odd and an even width end up on whole units, half a unit apart at most', () => {
    const to = m.snapMove({ x: 262, y: 900, w: 181, h: 90 }, scene(still));
    assert.equal(to.x, Math.round(350 - 90.5));
    assert.equal(at(to.guides, 'x', 'centre').length, 1);
  });

  test('nothing near: the box stays where the hand is, on a whole unit, without guides', () => {
    const to = m.snapMove({ x: 700.4, y: 800.6, w: 100, h: 60 }, scene(still));
    assert.deepEqual([to.x, to.y, to.held, to.guides], [700, 801, { x: null, y: null }, []]);
    assert.deepEqual(m.snapMove({ x: 5, y: 40, w: 100, h: 60 }, scene()).guides, []);
  });

  test('a stop beyond the edge of the canvas does not count', () => {
    const wide = box('a', 0, 30, 100, 50);
    const to = m.snapMove({ x: 2, y: 500, w: 108, h: 50 }, scene(wide), { min: { x: 0, y: 30 } });
    assert.equal(to.x, 0);
    const none = m.snapMove({ x: 1, y: 500, w: 106, h: 50 }, scene(box('a', 40, 30, 60, 50)), { min: { x: 0, y: 30 } });
    assert.equal(none.x, 1, 'the right edges would line up at -6');
  });
});

describe('moving: which line wins', () => {
  test('the nearest line', () => {
    const boxes = scene(box('a', 100, 0, 50, 50), box('b', 108, 2000, 50, 50));
    assert.equal(m.snapMove({ x: 103, y: 900, w: 400, h: 50 }, boxes).x, 100);
    assert.equal(m.snapMove({ x: 105, y: 900, w: 400, h: 50 }, boxes).x, 108);
  });
  test('in a tie, the line of the nearest box', () => {
    const raw = { x: 103, y: 900, w: 400, h: 50 };
    assert.equal(m.snapMove(raw, scene(box('far', 100, 0, 50, 50), box('near', 106, 1100, 50, 50))).x, 106);
    assert.equal(m.snapMove(raw, scene(box('near', 100, 700, 50, 50), box('far', 106, 2000, 50, 50))).x, 100);
  });

  test('a line holds on a little further than it catches, then lets go at once', () => {
    const boxes = scene(box('a', 100, 0, 50, 50));
    const from = (x, held) => m.snapMove({ x, y: 900, w: 400, h: 50 }, boxes, { held });
    assert.equal(from(107, {}).x, 107, 'not caught from 7 away');
    assert.equal(from(107, { x: 100 }).x, 100, 'but held there');
    const free = from(108, { x: 100 });
    assert.equal(free.x, 108);
    assert.equal(free.held.x, null);
  });

  test('a trembling hand between two lines does not make the box jump back and forth', () => {
    for (const distance of [2, 3, 4, 6, 8, 10]) {
      const boxes = scene(box('a', 100, 0, 50, 50), box('b', 100 + distance, 2000, 50, 50));
      let held = {};
      const seen = [];
      // Slowly from one line to the other, shaking half a pixel each way.
      for (let x = 98; x <= 102 + distance; x += 0.1) {
        const to = m.snapMove({ x: x + (Math.round(x * 10) % 2 ? 0.45 : -0.45), y: 900, w: 400, h: 50 }, boxes, { held });
        held = to.held;
        if (seen.at(-1) !== to.x) seen.push(to.x);
      }
      assert.deepEqual(seen, [100, 100 + distance], `lines ${distance} apart`);
    }
  });

  test('the line nearest to the hand can always be reached', () => {
    for (const distance of [1, 2, 3, 5, 9]) {
      const boxes = scene(box('a', 100, 0, 50, 50), box('b', 100 + distance, 2000, 50, 50));
      const to = m.snapMove({ x: 100 + distance, y: 900, w: 400, h: 50 }, boxes, { held: { x: 100 } });
      assert.equal(to.x, 100 + distance);
    }
  });

  test('on a crowded page, far boxes pull only half as hard', () => {
    const crowd = Array.from({ length: m.CLOSE }, (_, i) => box(`c${i}`, 1000 + i * 37, 900 + i * 61, 23, 29));
    const far = box('far', 100, 5000, 50, 50);
    const raw = (off) => ({ x: 100 + off, y: 900, w: 700, h: 50 });
    assert.equal(m.snapMove(raw(5), scene(...crowd, far)).x, 105);
    assert.equal(m.snapMove(raw(3), scene(...crowd, far)).x, 100);
    assert.equal(m.snapMove(raw(5), scene(...crowd.slice(1), far)).x, 100, 'with fewer boxes it pulls as hard as any');
  });
});

describe('moving: zoom', () => {
  const still = box('a', 1000, 100, 300, 120);
  test('the pull is as far on screen at every zoom', () => {
    for (const zoom of [0.25, 0.5, 1, 2, 3]) {
      const px = 1 / zoom;
      const from = (pixels) => m.snapMove({ x: 1000 + pixels * px, y: 2000, w: 80, h: 90 }, scene(still), { px }).x;
      assert.equal(from(5.5), 1000, `5.5 pixels at ${zoom}`);
      assert.equal(from(-5.5), 1000, `-5.5 pixels at ${zoom}`);
      assert.equal(from(8), Math.round(1000 + 8 * px), `8 pixels at ${zoom}`);
    }
  });
});

describe('moving: spaces between boxes', () => {
  const a = box('a', 100, 100, 200, 100);
  const b = box('b', 350, 110, 150, 100); // 50 after a

  test('after two boxes, at the same space again', () => {
    const to = m.snapMove({ x: 553, y: 305 - 200, w: 120, h: 80 }, scene(a, b));
    assert.equal(to.x, 550);
    assert.deepEqual(lines(to.guides, 'x', 'gap').map((g) => [g.from, g.to]).sort(), [[300, 350], [500, 550]]);
  });
  test('before two boxes', () => {
    const to = m.snapMove({ x: 1100 - 20 - 4, y: 120, w: 20, h: 60 }, scene(box('a', 1150, 100, 200, 100), box('b', 1400, 110, 150, 100)));
    assert.equal(to.x, 1150 - 50 - 20);
    assert.equal(lines(to.guides, 'x', 'gap').length, 2);
  });
  test('half way between two boxes, with the markers at one height', () => {
    const to = m.snapMove({ x: 447, y: 130, w: 100, h: 40 }, scene(a, box('c', 690, 90, 80, 100)));
    assert.equal(to.x, 445);
    const gaps = lines(to.guides, 'x', 'gap');
    assert.deepEqual(gaps.map((g) => [g.from, g.to]), [[300, 445], [545, 690]]);
    assert.equal(gaps[0].at, gaps[1].at);
  });
  test('half way when the space does not divide evenly', () => {
    const to = m.snapMove({ x: 447, y: 130, w: 100, h: 40 }, scene(a, box('c', 691, 90, 80, 100)));
    assert.ok(to.x === 445 || to.x === 446);
    assert.equal(lines(to.guides, 'x', 'gap').length, 2);
  });
  test('in a column too', () => {
    const column = scene(box('a', 100, 100, 200, 60), box('b', 100, 230, 260, 60)); // 70 apart
    const to = m.snapMove({ x: 120, y: 357, w: 90, h: 50 }, column);
    assert.equal(to.y, 360);
    assert.deepEqual(lines(to.guides, 'y', 'gap').map((g) => [g.from, g.to]).sort(), [[160, 230], [290, 360]].sort());
  });
  test('the usual space next to a box, and right against it', () => {
    assert.equal(m.snapMove({ x: 300 + m.GAP + 5, y: 113, w: 77, h: 41 }, scene(a)).x, 300 + m.GAP);
    const usual = m.snapMove({ x: 300 + m.GAP - 5, y: 113, w: 77, h: 41 }, scene(a));
    assert.equal(usual.x, 300 + m.GAP);
    assert.deepEqual(lines(usual.guides, 'x', 'gap').map((g) => [g.from, g.to]), [[300, 300 + m.GAP]]);
    const touching = m.snapMove({ x: 304, y: 113, w: 77, h: 41 }, scene(a));
    assert.equal(touching.x, 300);
    assert.deepEqual(at(touching.guides, 'x', 'edge'), [300]);
  });
  test('only boxes in the same row count', () => {
    const to = m.snapMove({ x: 553, y: 1000, w: 120, h: 80 }, scene(a, b));
    assert.equal(to.x, 553);
    assert.equal(lines(to.guides, 'x', 'gap').length, 0);
  });
  test('not while the box lies over another one', () => {
    const to = m.snapMove({ x: 553, y: 112, w: 120, h: 81 }, scene(a, b, box('under', 560, 90, 300, 300)));
    assert.equal(lines(to.guides, 'x', 'gap').length, 0);
  });
});

describe('moving: groups', () => {
  const frame = box('g', 1000, 1000, 800, 600, { frame: true });
  const fellow = box('a', 1100, 1100, 200, 100, { group: 'g' });

  test('a box in a group snaps to the margin inside its frame', () => {
    const to = m.snapMove({ x: 1000 + PAD + 4, y: 1600 - PAD - 50 + 3, w: 90, h: 50 }, scene(frame, fellow));
    assert.deepEqual([to.x, to.y], [1000 + PAD, 1600 - PAD - 50]);
    assert.deepEqual(lines(to.guides, 'x', 'gap').map((g) => [g.from, g.to]), [[1000, 1000 + PAD]]);
    assert.deepEqual(lines(to.guides, 'y', 'gap').map((g) => [g.from, g.to]), [[1600 - PAD, 1600]]);
  });
  test('at the top there is room for the header of the group', () => {
    const to = m.snapMove({ x: 1207, y: 1000 + HEAD + 5, w: 90, h: 20 }, scene(frame));
    assert.equal(to.y, 1000 + HEAD);
    assert.deepEqual(lines(to.guides, 'y', 'gap').map((g) => [g.from, g.to]), [[1000, 1000 + HEAD]]);
    const under = m.snapMove({ x: 1207, y: 1000 + PAD + 3, w: 90, h: 20 }, scene(frame));
    assert.equal(under.y, 1000 + PAD + 3, 'under the header there is nothing to line up with');
    const grown = m.snapResize({ x: 1000, y: 1000, w: 800, h: 600 }, { top: true, left: true }, 1100 - PAD - 1000 + 4, 1100 - HEAD - 1000 - 4,
      { boxes: [], solo: true, inside: { x: 1100, y: 1100, w: 300, h: 200 } },
      { limits: { minW: 220, max: 60000, x: 0, y: 30, height: (w, h) => Math.max(80, h) } });
    assert.deepEqual([grown.x, grown.y], [1100 - PAD, 1100 - HEAD]);
  });
  test('and to the middle of it', () => {
    const to = m.snapMove({ x: 1400 - 45 + 5, y: 1403, w: 90, h: 50 }, scene(frame, fellow));
    assert.equal(to.x, 1355);
    assert.deepEqual(at(to.guides, 'x', 'centre'), [1400]);
  });
  test('its fellows come first, even when a line outside is nearer', () => {
    const outside = box('o', 1104, 100, 60, 60);
    const to = m.snapMove({ x: 1104, y: 1450, w: 90, h: 50 }, scene(outside, frame, fellow));
    assert.equal(to.x, 1100);
  });
  test('lines outside the group count when nothing inside is near', () => {
    const outside = box('o', 1500, 100, 60, 60);
    assert.equal(m.snapMove({ x: 1503, y: 1450, w: 90, h: 50 }, scene(outside, frame, fellow)).x, 1500);
  });
  test('the edge of the frame itself is not a line for what is inside', () => {
    assert.equal(m.snapMove({ x: 1003, y: 1450, w: 90, h: 50 }, scene(frame, fellow)).x, 1003);
  });
  test('from outside, the frame is a box like any other', () => {
    const to = m.snapMove({ x: 1003, y: 300, w: 90, h: 50 }, scene(frame, fellow));
    assert.equal(to.x, 1000);
    const beside = m.snapMove({ x: 1800 + m.GAP + 3, y: 1207, w: 90, h: 50 }, scene(frame, fellow));
    assert.equal(beside.x, 1800 + m.GAP);
  });
  test('a group being moved does not snap to the inside of another', () => {
    const raw = { x: 1000 + PAD + 2, y: 1207, w: 300, h: 200 };
    assert.equal(m.snapMove(raw, scene(frame)).x, 1000 + PAD);
    assert.equal(m.snapMove(raw, { ...scene(frame), solo: true }).x, 1000 + PAD + 2);
  });
});

describe('resizing', () => {
  const limits = { minW: 140, max: 6000, x: 0, y: 30, height: (w, h) => Math.max(80, h) };
  const start = { x: 1000, y: 1000, w: 300, h: 200 };
  const resize = (sides, dx, dy, boxes, more = {}) => m.snapResize(start, sides, dx, dy, scene(...boxes), { limits, ...more });

  test('each side meets the edges and the middle of another box', () => {
    // The sides of this box are at 1500, 1600 (middle), 1700 across and 1400, 1450, 1500 down.
    const t = box('t', 1500, 1400, 200, 100);
    for (const [line, kind] of [[1500, 'edge'], [1600, 'centre'], [1700, 'edge']]) {
      const to = resize({ right: true }, line - 1300 + 4, 0, [t]);
      assert.deepEqual([to.x, to.y, to.w, to.h], [1000, 1000, line - 1000, 200]);
      assert.deepEqual(at(to.guides, 'x', kind), [line]);
    }
    for (const [line, kind] of [[1400, 'edge'], [1450, 'centre'], [1500, 'edge']]) {
      const to = resize({ bottom: true }, 0, line - 1200 - 5, [t]);
      assert.deepEqual([to.x, to.y, to.w, to.h], [1000, 1000, 300, line - 1000]);
      assert.deepEqual(at(to.guides, 'y', kind), [line]);
    }
    const u = box('u', 500, 600, 200, 100); // 500, 600, 700 and 600, 650, 700
    for (const [line, kind] of [[500, 'edge'], [600, 'centre'], [700, 'edge']]) {
      const to = resize({ left: true }, line - 1000 + 3, 0, [u]);
      assert.deepEqual([to.x, to.y, to.w, to.h], [line, 1000, 1300 - line, 200]);
      assert.deepEqual(at(to.guides, 'x', kind), [line]);
    }
    for (const [line, kind] of [[600, 'edge'], [650, 'centre'], [700, 'edge']]) {
      const to = resize({ top: true }, 0, line - 1000 - 4, [u]);
      assert.deepEqual([to.x, to.y, to.w, to.h], [1000, line, 300, 1200 - line]);
      assert.deepEqual(at(to.guides, 'y', kind), [line]);
    }
  });

  test('a corner snaps both ways at once', () => {
    const to = resize({ left: true, top: true }, 600 - 1000 + 4, 700 - 1000 - 4, [box('a', 600, 100, 90, 70), box('b', 100, 700, 90, 70)]);
    assert.deepEqual([to.x, to.y, to.w, to.h], [600, 700, 700, 500]);
  });

  test('the same width or height as another box, marked on both', () => {
    const twin = box('t', 100, 3000, 420, 333);
    const wide = resize({ right: true }, 117, 0, [twin]);
    assert.equal(wide.w, 420);
    assert.deepEqual(lines(wide.guides, 'x', 'size').map((g) => [g.from, g.to, g.at]), [[1000, 1420, 1200], [100, 520, 3333]]);
    const tall = resize({ top: true }, 0, -(333 - 200) + 5, [twin]);
    assert.deepEqual([tall.y, tall.h], [1200 - 333, 333]);
    assert.equal(lines(tall.guides, 'y', 'size').length, 2);
    assert.equal(lines(tall.guides, 'x', 'size').length, 0, 'only the side being dragged is compared');
  });

  test('the usual space to the next box, and the space it has on the other side', () => {
    const to = resize({ right: true }, 1500 - m.GAP - 1300 + 3, 0, [box('t', 1500, 1050, 777, 60)]);
    assert.equal(to.x + to.w, 1500 - m.GAP);
    const even = resize({ right: true }, 1500 - 55 - 1300 - 2, 0, [box('t', 1500, 1050, 777, 60), box('s', 745, 1050, 200, 60)]);
    assert.equal(even.x + even.w, 1500 - 55);
    assert.equal(lines(even.guides, 'x', 'gap').length, 2);
  });

  test('never smaller than allowed, nor off the canvas, and the other side stays put', () => {
    const small = resize({ right: true }, -1000, 0, [box('t', 1136, 100, 50, 50)]);
    assert.equal(small.w, 140, 'the line at 1136 would make it too narrow');
    const left = resize({ left: true }, 900, 0, []);
    assert.deepEqual([left.x, left.w], [1160, 140]);
    const out = resize({ left: true, top: true }, -5000, -5000, []);
    assert.deepEqual([out.x, out.y, out.w, out.h], [0, 30, 1300, 1170]);
  });

  test('a text box is never less tall than its text, and likes to be exactly as tall', () => {
    const text = { ...limits, snug: true, height: (w, h) => Math.max(h, 60000 / w) }; // 200 tall at 300 wide
    const from = { ...start, h: 200 };
    const go = (sides, dx, dy, boxes = []) => m.snapResize(from, sides, dx, dy, scene(...boxes), { limits: text });
    assert.equal(go({ bottom: true }, 0, -90).h, 200);
    assert.equal(go({ bottom: true }, 0, 5).h, 200, 'close to its own height it stays there');
    assert.equal(go({ bottom: true }, 0, 40).h, 240);
    const top = go({ top: true }, 0, 90);
    assert.deepEqual([top.y, top.h], [1000, 200]);
    const corner = go({ top: true, left: true }, 100, 50); // 200 wide: 300 tall, the bottom stays
    assert.deepEqual([corner.x, corner.y, corner.w, corner.h], [1100, 900, 200, 300]);
    // A line of another box just below its own height still wins when it is nearer.
    assert.equal(go({ bottom: true }, 0, 5, [box('t', 100, 1100, 50, 104)]).h, 204);
  });

  test('the height of text is that of the width it snaps to', () => {
    const text = { ...limits, height: (w, h) => Math.max(h, w >= 400 ? 100 : 124) };
    const to = m.snapResize({ ...start, h: 0 }, { right: true }, 96, 0, scene(box('t', 1400, 3000, 50, 50)), { limits: text });
    assert.deepEqual([to.w, to.h], [400, 100]);
  });

  test('keeping the proportions', () => {
    const ratio = 300 / 200;
    const free = resize({ right: true, bottom: true }, 150, 10, [], { ratio });
    assert.deepEqual([free.w, free.h], [450, 300]);
    const right = resize({ right: true, bottom: true }, 148, 10, [box('t', 1450, 3000, 90, 70)], { ratio });
    assert.deepEqual([right.w, right.h], [450, 300]);
    assert.deepEqual(at(right.guides, 'x', 'edge'), [1450]);
    const up = resize({ left: true, top: true }, -10, -103, [box('t', 3000, 900, 90, 70)], { ratio });
    assert.deepEqual([up.x, up.y, up.w, up.h], [850, 900, 450, 300]);
    const least = resize({ right: true, bottom: true }, -900, -900, [], { ratio });
    assert.ok(least.w >= 140 && least.h >= 80 && Math.abs(least.w / least.h - ratio) < 0.02, JSON.stringify(least));
    const most = resize({ left: true, top: true }, -5000, -5000, [], { ratio });
    assert.ok(most.x >= 0 && most.y >= 30 && Math.abs(most.w / most.h - ratio) < 0.02, JSON.stringify(most));
  });

  test('a group fits itself around what is in it', () => {
    const inside = { x: 1060, y: 1080, w: 400, h: 300 };
    const to = m.snapResize(start, { right: true, bottom: true }, 1460 + PAD - 1300 + 5, 1380 + PAD - 1200 - 5,
      { boxes: [], solo: true, inside }, { limits });
    assert.deepEqual([to.x + to.w, to.y + to.h], [1460 + PAD, 1380 + PAD]);
    assert.equal(to.guides.filter((g) => g.kind === 'gap').length, 2);
  });

  test('a side holds on to its line, then lets go', () => {
    const boxes = [box('t', 1500, 3000, 700, 50)];
    assert.equal(resize({ right: true }, 207, 0, boxes).w, 507);
    assert.equal(resize({ right: true }, 207, 0, boxes, { held: { x: 1500 } }).w, 500);
    assert.equal(resize({ right: true }, 208, 0, boxes, { held: { x: 1500 } }).w, 508);
  });
});

// ---------- random pages ----------
/** Is this guide true? Worked out from the rectangles alone, not with the module's helpers. */
function isTrue(guide, rect, boxes, inside = []) {
  const [p, s, q, t] = guide.axis === 'x' ? ['x', 'w', 'y', 'h'] : ['y', 'h', 'x', 'w'];
  const close = (a, b) => Math.abs(a - b) <= 0.5;
  const all = [rect, ...boxes];
  const linesOf = (r) => [r[p], r[p] + r[s] / 2, r[p] + r[s]];
  if (guide.kind === 'edge' || guide.kind === 'centre') {
    const mine = linesOf(rect)[guide.side + 1];
    const sharing = boxes.filter((b) => linesOf(b).some((v) => close(v, mine)));
    if (!close(mine, guide.at) || !sharing.length) return false;
    // It runs from the first to the last of some boxes that share it, the dragged one included.
    const ends = [rect, ...sharing];
    return ends.some((r) => r[q] === guide.from) && ends.some((r) => r[q] + r[t] === guide.to)
      && guide.from <= rect[q] && guide.to >= rect[q] + rect[t];
  }
  if (guide.kind === 'size') return all.some((r) => r[p] === guide.from && r[p] + r[s] === guide.to) && boxes.some((b) => close(b[s], rect[s]));
  // A gap: from the end of one thing to the start of another, or a margin inside a frame.
  const ends = [...all.map((r) => r[p] + r[s]), ...boxes.filter((b) => b.frame).map((r) => r[p]), ...inside.map((r) => r[p] + r[s])];
  const starts = [...all.map((r) => r[p]), ...boxes.filter((b) => b.frame).map((r) => r[p] + r[s]), ...inside.map((r) => r[p])];
  return guide.to > guide.from && ends.includes(guide.from) && starts.includes(guide.to);
}

/** Markers for equal spaces come in equal sizes; one on its own has the usual size. */
function areEqual(guides) {
  return ['x', 'y'].every((axis) => {
    const sizes = lines(guides, axis, 'gap').map((g) => g.to - g.from);
    const usual = (n) => [m.GAP, PAD, HEAD].some((u) => Math.abs(u - n) < 0.51);
    return sizes.every((n, i) => usual(n) || sizes.some((o, k) => k !== i && Math.abs(o - n) < 1.01));
  });
}

function randomPage(d) {
  const boxes = [];
  const frames = d.int(0, 2);
  for (let i = 0; i < frames; i++) boxes.push(box(`g${i}`, d.int(0, 900), d.int(30, 700), d.int(300, 900), d.int(200, 700), { frame: true }));
  const n = d.int(1, 30);
  for (let i = 0; i < n; i++) {
    const group = frames && d.next() < 0.4 ? `g${d.int(0, frames - 1)}` : undefined;
    // Half of the boxes on a grid, so that there are plenty of lines, ties and equal gaps.
    const g = d.next() < 0.5 ? 20 : 1;
    boxes.push(box(`b${i}`, d.int(0, 1500 / g) * g, d.int(30 / g + 1, 1000 / g) * g, d.int(140 / g, 500 / g) * g, d.int(40 / g, 300 / g) * g, group ? { group } : {}));
  }
  return { boxes, solo: d.next() < 0.2 };
}

describe('random pages', () => {
  test('moving never goes further than the pull, and every guide is true', () => {
    const d = dice(7);
    let snapped = 0;
    for (let i = 0; i < 1500; i++) {
      const page = randomPage(d);
      const px = [0.34, 0.5, 1, 2, 4][d.int(0, 4)];
      const raw = { x: d.int(0, 1600) + d.next(), y: d.int(30, 1100) + d.next(), w: d.int(140, 500), h: d.int(40, 300) };
      const to = m.snapMove(raw, page, { px, min: { x: 0, y: 30 } });
      const label = `page ${i}`;
      for (const a of ['x', 'y']) {
        const went = Math.abs(to[a] - raw[a]);
        assert.ok(Number.isInteger(to[a]), label);
        assert.ok(went <= Math.max(0.5, m.PULL * px) + 1e-9, `${label}: ${a} went ${went}`);
        if (to.held[a] !== null) {
          snapped += 1;
          assert.equal(to.held[a], to[a], label);
          assert.ok(to.guides.some((g) => g.axis === a), `${label}: stopped on ${a} without a guide`);
        }
      }
      const at = { ...to, w: raw.w, h: raw.h };
      for (const g of to.guides) assert.ok(isTrue(g, at, page.boxes), `${label}: ${JSON.stringify({ g, at })}`);
      assert.ok(areEqual(to.guides), `${label}: ${JSON.stringify(to.guides)}`);
      // With the hand at rest, the box is at rest.
      const again = m.snapMove(raw, page, { px, min: { x: 0, y: 30 }, held: to.held });
      assert.deepEqual([again.x, again.y, again.guides], [to.x, to.y, to.guides], label);
    }
    assert.ok(snapped > 500, `only ${snapped} stops: these pages test nothing`);
  });

  test('a whole drag: held lines let go within reach, and it ends where the hand is or on a line', () => {
    const d = dice(21);
    for (let i = 0; i < 150; i++) {
      const page = randomPage(d);
      const size = { w: d.int(140, 500), h: d.int(40, 300) };
      let held = {};
      const from = { x: d.int(0, 900), y: d.int(30, 600) };
      const by = { x: d.next() * 12 - 6, y: d.next() * 12 - 6 };
      for (let k = 0; k < 60; k++) {
        const raw = { x: Math.max(0, from.x + by.x * k), y: Math.max(30, from.y + by.y * k), ...size };
        const to = m.snapMove(raw, page, { held, min: { x: 0, y: 30 } });
        held = to.held;
        for (const a of ['x', 'y']) assert.ok(Math.abs(to[a] - raw[a]) <= m.HOLD + 1e-9, `drag ${i}, step ${k}`);
        for (const g of to.guides) assert.ok(isTrue(g, { ...to, ...size }, page.boxes), `drag ${i}: ${JSON.stringify(g)}`);
        assert.ok(areEqual(to.guides), `drag ${i}: ${JSON.stringify(to.guides)}`);
      }
    }
  });

  test('resizing: the same, and the sides that are not dragged do not move', () => {
    const d = dice(99);
    const choices = [{ left: true }, { right: true }, { top: true }, { bottom: true },
      { left: true, top: true }, { right: true, top: true }, { left: true, bottom: true }, { right: true, bottom: true }];
    const limits = { minW: 140, max: 6000, x: 0, y: 30, height: (w, h) => Math.max(80, h) };
    let snapped = 0;
    for (let i = 0; i < 1500; i++) {
      const page = randomPage(d);
      const px = [0.34, 1, 2, 4][d.int(0, 3)];
      const start = { x: d.int(0, 1200), y: d.int(30, 900), w: d.int(140, 600), h: d.int(80, 400) };
      const sides = choices[d.int(0, 7)];
      const ratio = (sides.left || sides.right) && (sides.top || sides.bottom) && d.next() < 0.4 ? start.w / start.h : 0;
      const [dx, dy] = [d.int(-300, 300) + d.next(), d.int(-300, 300) + d.next()];
      const raw = m.stretch(start, sides, dx, dy, limits, ratio);
      const to = m.snapResize(start, sides, dx, dy, page, { px, limits, ratio });
      const label = `page ${i} ${JSON.stringify(sides)}${ratio ? ' in proportion' : ''}`;
      const reach = Math.max(0.5, m.PULL * px) + (ratio ? 0.5 : 0) + 1e-9;
      for (const r of [(r) => r.x, (r) => r.y, (r) => r.x + r.w, (r) => r.y + r.h]) {
        assert.ok(Math.abs(r(to) - r(raw)) <= reach, `${label}: ${JSON.stringify({ raw, to })}`);
      }
      if (!sides.left) assert.equal(to.x, start.x, label);
      if (!sides.top) assert.equal(to.y, start.y, label);
      if (!sides.right) assert.equal(to.x + to.w, start.x + start.w, label);
      if (!sides.bottom) assert.equal(to.y + to.h, start.y + start.h, label);
      assert.ok(to.w >= 139.5 && to.h >= 79.5 && to.x >= 0 && to.y >= 30, label);
      if (ratio) assert.ok(Math.abs(to.w - to.h * ratio) <= 1 + ratio, `${label}: ${to.w} x ${to.h}`);
      for (const g of to.guides) assert.ok(isTrue(g, to, page.boxes), `${label}: ${JSON.stringify({ g, to })}`);
      assert.ok(areEqual(to.guides), `${label}: ${JSON.stringify(to.guides)}`);
      snapped += (to.held.x !== null) + (to.held.y !== null);
    }
    assert.ok(snapped > 500, `only ${snapped} stops`);
  });
});

describe('lining up without dragging', () => {
  const rects = [{ x: 100, y: 50, w: 200, h: 100 }, { x: 340, y: 90, w: 101, h: 40 }, { x: 180, y: 300, w: 50, h: 60 }];
  test('every way', () => {
    const go = (how, key) => m.aligned(rects, how).map((r) => r[key]);
    assert.deepEqual(go('left', 'x'), [100, 100, 100]);
    assert.deepEqual(go('right', 'x'), [241, 340, 391]);
    assert.deepEqual(go('centre', 'x'), [171, 220, 246]);
    assert.deepEqual(go('top', 'y'), [50, 50, 50]);
    assert.deepEqual(go('bottom', 'y'), [260, 320, 300]);
    assert.deepEqual(go('middle', 'y'), [155, 185, 175]);
    assert.deepEqual(go('left', 'y'), [50, 90, 300], 'the other axis is left alone');
  });
  test('evenly across and down, whatever order they come in', () => {
    const row = [{ x: 700, y: 10, w: 100, h: 50 }, { x: 0, y: 0, w: 200, h: 50 }, { x: 210, y: 40, w: 90, h: 50 }];
    assert.deepEqual(m.spaced(row, 'x').map((r) => r.x), [700, 0, 405]); // 410 free: 205 between each
    const column = [{ x: 0, y: 30, w: 10, h: 40 }, { x: 0, y: 75, w: 10, h: 41 }, { x: 0, y: 300, w: 10, h: 20 }];
    const ys = m.spaced(column, 'y').map((r) => r.y);
    assert.deepEqual([ys[0], ys[2]], [30, 300], 'the first and the last stay');
    assert.ok(Math.abs((ys[1] - 70) - (300 - ys[1] - 41)) <= 1);
  });
  test('boxes that do not fit between the first and the last get the usual space', () => {
    const pile = [{ x: 100, y: 0, w: 300, h: 50 }, { x: 120, y: 0, w: 300, h: 50 }, { x: 140, y: 0, w: 300, h: 50 }];
    assert.deepEqual(m.spaced(pile, 'x').map((r) => r.x), [100, 400 + m.GAP, 700 + 2 * m.GAP]);
  });
});

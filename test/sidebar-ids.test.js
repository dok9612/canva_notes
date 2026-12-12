// The rules behind the sidebar that need no browser: addresses, what a [[link]] means, what may
// go where, which page comes next, and finding names.
//   node --test test/sidebar-ids.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const load = import('../public/js/sidebar/ids.js');

const page = (id) => ({ type: 'page', id, name: id.split('/').pop() });
const folder = (id, ...children) => ({ type: 'folder', id, name: id.split('/').pop(), children });

const TREE = [
  page('Welcome'),
  folder('DSA', page('DSA/Arrays'), folder('DSA/Graphs', page('DSA/Graphs/BFS'), page('DSA/Graphs/DFS')), page('DSA/Trees')),
  folder('Empty'),
  folder('Garden', page('Garden/Trees')),
  page('Inbox'),
];

test('an address leads back to the page and box it was made for', async () => {
  const { pageHash, parseHash } = await load;
  const odd = ['Welcome', 'DSA/Graphs/BFS', 'C++ & "quotes"', '100% & 50%', 'a#b &box=c', '한국어/단어장', 'Budget 🧾', "it's (fine)"];
  for (const id of odd) {
    assert.deepEqual(parseHash(pageHash(id)), { id, box: null });
    assert.deepEqual(parseHash(pageHash(id, 'ab 1&2')), { id, box: 'ab 1&2' });
  }
  for (const other of ['', '#', '#/', '#/page/', '#/settings', '#/page/%E0%A4%A']) assert.equal(parseHash(other), null);
  // As long as a name can be, eight folders deep; and longer than any page has.
  const deep = Array(9).fill('a'.repeat(255)).join('/');
  assert.equal(parseHash(pageHash(deep)).id, deep);
  assert.equal(parseHash(pageHash(`x${'.'.repeat(100000)}y`)), null);
});

test('what is in a folder follows its new name', async () => {
  const { idAfter } = await load;
  const change = { kind: 'folder', from: 'DSA', to: 'Work/Algorithms' };
  assert.equal(idAfter('page', 'DSA/Graphs/BFS', change), 'Work/Algorithms/Graphs/BFS');
  assert.equal(idAfter('folder', 'DSA', change), 'Work/Algorithms');
  assert.equal(idAfter('page', 'DSA', change), 'DSA', 'a page may have the same id as a folder');
  assert.equal(idAfter('page', 'DSA notes/One', change), 'DSA notes/One');
  assert.equal(idAfter('folder', 'DSA/Graphs', { kind: 'page', from: 'DSA/Graphs', to: 'X' }), 'DSA/Graphs');
});

test('a link means the exact page, or else the nearest one of that name', async () => {
  const { findLinked } = await load;
  const pages = ['Welcome', 'DSA/Arrays', 'DSA/Trees', 'DSA/Graphs/BFS', 'Garden/Trees', 'Garden/Deep/Er/Oaks', 'Plants/Oaks', 'What is DSA', 'Café', 'Issue 12'];
  const find = (target, here) => findLinked(target, pages, here);
  assert.equal(find('DSA/Trees', 'Garden'), 'DSA/Trees');
  assert.equal(find('dsa/trees', 'Garden'), 'DSA/Trees');
  assert.equal(find('Trees', 'Garden'), 'Garden/Trees');
  assert.equal(find('trees', 'DSA/Graphs'), 'DSA/Trees');
  assert.equal(find('Oaks', 'Garden'), 'Garden/Deep/Er/Oaks', 'two folders down is as near as one up and one down, and it comes first');
  assert.equal(find('Oaks', ''), 'Plants/Oaks');
  assert.equal(find('BFS', ''), 'DSA/Graphs/BFS');
  assert.equal(find('What is DSA?', 'DSA'), 'What is DSA', 'a file name cannot hold a question mark');
  assert.equal(find('Café', ''), 'Café');
  assert.equal(find('BFS#How it works', 'DSA'), 'DSA/Graphs/BFS');
  assert.equal(find('Nowhere/Trees', 'DSA'), null, 'a link with a folder is a path');
  for (const nothing of ['', ' ', '?', '#Top', 'Tree']) assert.equal(find(nothing, 'DSA'), null);
  const from = performance.now();
  assert.equal(find(`BFS${'.'.repeat(100000)}x`, 'DSA'), null);
  assert.ok(performance.now() - from < 2000, 'a link made to be slow');
});

test('the nearest page is the one with the fewest folders in between, and the first of those', async () => {
  const { findLinked, folderOf } = await load;
  const steps = (a, b) => {
    const [from, to] = [a, b].map((id) => id.split('/').filter(Boolean));
    let same = 0;
    while (same < from.length && from[same] === to[same]) same += 1;
    return from.length + to.length - 2 * same;
  };
  let seed = 7;
  const any = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const anyFolder = () => Array.from({ length: any(5) }, () => 'ABC'[any(3)]).join('/');
  for (let round = 0; round < 2000; round++) {
    const pages = [...new Set(Array.from({ length: 1 + any(14) }, () => `${anyFolder() || 'Z'}/${'xy'[any(2)]}`))];
    const here = anyFolder();
    const called = pages.filter((id) => id.endsWith('/x'));
    const far = (id) => steps(here, folderOf(id));
    const want = called.reduce((best, id) => (best && far(best) <= far(id) ? best : id), null);
    assert.equal(findLinked('x', pages, here), want, `from “${here}” in ${pages}`);
  }
});

test('thousands of pages of one name, and links to them, are looked through in a moment', async () => {
  const { linkFinder } = await load;
  const pages = Array.from({ length: 3000 }, (_, i) => `Folder ${i}/Notes/a`);
  const began = performance.now();
  const find = linkFinder(pages);
  for (let i = 0; i < 10000; i++) assert.equal(find('a', 'Folder 7'), 'Folder 7/Notes/a');
  for (let i = 0; i < 3000; i++) assert.equal(find('a', `Folder ${i}/Work`), `Folder ${i}/Notes/a`);
  const took = performance.now() - began;
  assert.ok(took < 2000, `${Math.round(took)} ms`); // about 30, and 12,000 if each link looks at each page
});

test('when something goes away the page beside it comes next', async () => {
  const { neighbourOf } = await load;
  const without = (...ids) => (id) => !ids.includes(id);
  assert.equal(neighbourOf(TREE, page('DSA/Arrays'), without('DSA/Arrays')), 'DSA/Trees', 'past the folder in between');
  assert.equal(neighbourOf(TREE, page('DSA/Trees'), without('DSA/Trees')), 'DSA/Arrays', 'the one before, if it was the last');
  assert.equal(neighbourOf(TREE, page('Garden/Trees'), without('Garden/Trees')), 'Inbox', 'alone in its folder: the next in the list');
  assert.equal(neighbourOf(TREE, TREE[1], (id) => !id.startsWith('DSA/')), 'Inbox');
  assert.equal(neighbourOf([page('One')], page('One'), () => false), null);
});

test('a folder cannot go into itself, nor too deep', async () => {
  const { canMoveInto, childrenOf } = await load;
  const [, dsa, empty] = TREE;
  const graphs = childrenOf(TREE, 'DSA').find((n) => n.name === 'Graphs');
  assert.equal(canMoveInto(page('Welcome'), 'A/B/C'), true);
  assert.equal(canMoveInto(dsa, 'DSA'), false);
  assert.equal(canMoveInto(dsa, 'DSA/Graphs'), false);
  assert.equal(canMoveInto(dsa, 'Garden'), true);
  assert.equal(canMoveInto(dsa, 'Garden/Deep'), false, 'it has a folder in it, which would be the fourth level');
  assert.equal(canMoveInto(empty, 'Garden/Deep'), true);
  assert.equal(canMoveInto(empty, 'A/B/C'), false);
  assert.equal(canMoveInto(graphs, ''), true);
  const deep = folder('A/B/C/D/E');
  assert.equal(canMoveInto(deep, 'A/B/C'), true, 'what nests deeper already may go up');
  assert.equal(childrenOf(TREE, 'No/Such'), null);
});

test('names are found by their words, whatever the case or the accents', async () => {
  const { bestMatch, filterTree, pagesIn, wordsOf } = await load;
  const found = (text) => pagesIn(filterTree(TREE, wordsOf(text))).map((p) => p.id);
  assert.deepEqual(found('TREE'), ['DSA/Trees', 'Garden/Trees']);
  assert.deepEqual(found('dsa tree'), ['DSA/Trees'], 'a word may be in the name of the folder');
  assert.deepEqual(found('graphs'), ['DSA/Graphs/BFS', 'DSA/Graphs/DFS'], 'a folder that matches keeps what is in it');
  assert.deepEqual(found('graphs/b'), ['DSA/Graphs/BFS']);
  assert.deepEqual(found('xyz'), []);
  assert.deepEqual(filterTree(TREE, wordsOf('empty')).map((n) => n.id), ['Empty']);

  const names = [page('한국어 단어장'), page('Café notes'), page('My trees'), page('Trees'), page('Trees of Seoul')];
  const ids = (text) => filterTree(names, wordsOf(text)).map((n) => n.id);
  for (const typed of ['ㄷ', '다', '단', '단ㅇ', '단어']) assert.deepEqual(ids(typed), ['한국어 단어장'], `while typing ${typed}`);
  assert.deepEqual(ids('cafe'), ['Café notes']);
  const best = (text) => bestMatch(filterTree(names, wordsOf(text)), wordsOf(text))?.id;
  assert.equal(best('trees'), 'Trees', 'the exact name before the ones that only hold it');
  assert.equal(best('trees o'), 'Trees of Seoul');
  assert.equal(best('my'), 'My trees');
  assert.equal(best('zzz'), undefined);
});

test('a name that is typed cannot become a path', async () => {
  const { plainName } = await load;
  assert.equal(plainName('  a/b\\c   d '), 'a b c d');
  assert.equal(plainName('café'), 'café');
  assert.equal(plainName(' / '), '');
});

test('text that is searched for is found as it is written', async () => {
  const { textPattern } = await load;
  const places = (text, all) => [...all.matchAll(textPattern(text))].map((m) => m.index);
  assert.deepEqual(places('c++', 'C++ or c++?'), [0, 7]);
  assert.deepEqual(places('a.b', 'a.b axb'), [0]);
  assert.deepEqual(places('[[x]]', 'see [[X]]'), [4]);
  assert.deepEqual(places('(1-2) {3} /4/ ^5$ |6', 'is (1-2) {3} /4/ ^5$ |6'), [3]);
});

// Page and folder ids, addresses, and the tree they form. An id is the path in the notes
// folder without ".md": "DSA/Binary Search". Nothing here touches the page, so the server and
// the tests can load it in Node.

export const MAX_DEPTH = 3; // the server lets folders nest this deep and no deeper

export const folderOf = (id) => (id.includes('/') ? id.slice(0, id.lastIndexOf('/')) : '');
export const nameOf = (id) => id.slice(id.lastIndexOf('/') + 1);
export const joinId = (folder, name) => (folder ? `${folder}/${name}` : name);
export const depthOf = (folder) => (folder ? folder.split('/').length : 0);
export const isInside = (id, folder) => id.startsWith(`${folder}/`);

/** The folders around a page or folder, from the top down: "A/B/C" is in "A" and "A/B". */
export const foldersAround = (id) => id.split('/').slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join('/'));

/** What was typed as a name, without what would make it a path. The server cleans the rest. */
export const plainName = (text) => text.normalize('NFC').replace(/[\\/]/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * The id a page or folder has after a change { kind, from, to }: the page or the folder
 * that was called `from` is now called `to`, and what is in a folder goes along.
 */
export function idAfter(type, id, { kind, from, to }) {
  const concerned = (type === kind && id === from) || (kind === 'folder' && isInside(id, from));
  return concerned ? to + id.slice(from.length) : id;
}

// ---------- addresses ----------
export const pageHash = (id, box) => `#/page/${encodeURIComponent(id)}${box ? `&box=${encodeURIComponent(box)}` : ''}`;

/** The page (and box) an address like "#/page/DSA%2FTrees&box=ab12" points at, or null. */
export function parseHash(hash) {
  const m = /^#\/page\/([^&]+)(?:&box=([^&]*))?/.exec(hash);
  if (!m) return null;
  try {
    const id = decodeURIComponent(m[1]);
    // No page has a name as long as this, and comparing it with the ones there are takes a while.
    if (id.length > 5000) return null;
    return { id, box: m[2] ? decodeURIComponent(m[2]) : null };
  } catch { return null; }
}

// ---------- [[links]] ----------
// Names are compared as files are on a Mac, without regard to case, and once cleaned as the
// server cleans them: a link may hold characters a file name cannot ("What is DSA?"). Dots at
// the end are looked for from the first of a row only: a link may be 100,000 of them.
const loose = (name) => name.normalize('NFC').replace(/[\\:*?"<>|#^[\]\u0000-\u001f]/g, ' ')
  .replace(/\s+/g, ' ').replace(/^[. ]+|(?<![. ])[. ]+$/g, '').toLowerCase();
const looseId = (id) => id.split('/').map(loose).join('/');

/**
 * What [[links]] and addresses mean in this list of pages, as a function: (target, here) => the
 * page, or null if there is none. That is the page with that id; else, for a plain name, the
 * page of that name in any folder, the one nearest to the folder `here` if there are several.
 */
export function linkFinder(pages) {
  const ids = new Set(pages);
  const byId = new Map(); // as the names are compared, filled in when that is first needed
  const highest = new Map(); // "folder/name" => the page of that name that is least deep in there
  const fillIn = () => {
    for (const [at, page] of pages.entries()) {
      const id = looseId(page);
      if (!byId.has(id)) byId.set(id, page);
      const depth = depthOf(folderOf(page));
      for (const folder of ['', ...foldersAround(page)]) {
        const key = joinId(folder, nameOf(id));
        if (!highest.has(key) || depth < highest.get(key).depth) highest.set(key, { page, depth, at });
      }
    }
  };
  /** The way to the nearest page goes up from the folder `here`, and from there down to the page
   *  that is least deep. Thousands of folders may have a page of this name: they need not all be
   *  looked at for every link. */
  const nearest = (name, here) => {
    let best = null;
    for (const folder of ['', ...foldersAround(joinId(here, name))]) {
      const found = highest.get(joinId(folder, name));
      if (!found) continue;
      const steps = depthOf(here) + found.depth - 2 * depthOf(folder);
      if (!best || steps < best.steps || (steps === best.steps && found.at < best.at)) best = { ...found, steps };
    }
    return best?.page;
  };
  return function find(target, here = '') {
    const id = target.normalize('NFC').trim();
    if (ids.has(id)) return id;
    if (!byId.size) fillIn();
    const key = looseId(id);
    if (key && byId.has(key)) return byId.get(key);
    const near = key && !id.includes('/') && nearest(key, here);
    if (near) return near;
    // "Page#Heading" is how other Markdown apps link to a part of a page.
    const part = id.indexOf('#');
    return part > 0 ? find(id.slice(0, part), here) : null;
  };
}

/** The page that a single [[link]] or address means, or null. */
export const findLinked = (target, pages, here) => linkFinder(pages)(target, here);

// ---------- the tree ----------
// A node is { type: 'page', id, name } or { type: 'folder', id, name, children }.
export const sameNode = (a, b) => a.type === b.type && a.id === b.id;
export const pagesIn = (nodes) => nodes.flatMap((n) => (n.type === 'page' ? n : pagesIn(n.children)));
export const foldersIn = (nodes) => nodes.flatMap((n) => (n.type === 'page' ? [] : [n, ...foldersIn(n.children)]));

/** The children of a folder ("" is the top level), or null when there is no such folder. */
export function childrenOf(tree, folder) {
  let nodes = tree;
  for (const id of folder ? [...foldersAround(folder), folder] : []) {
    nodes = nodes.find((n) => n.type === 'folder' && n.id === id)?.children;
    if (!nodes) return null;
  }
  return nodes;
}

/**
 * The page to open when a page or folder goes away: the next one beside it, else the one
 * before it, else the nearest in the whole list. `stays(id)` tells which pages remain.
 */
export function neighbourOf(tree, node, stays) {
  const open = (n) => n.type === 'page' && stays(n.id);
  const near = (nodes, at) => nodes.slice(Math.max(at, 0)).find(open) || nodes.slice(0, Math.max(at, 0)).findLast(open);
  const siblings = childrenOf(tree, folderOf(node.id)) || [];
  const all = pagesIn(tree);
  const next = near(siblings, siblings.findIndex((n) => sameNode(n, node)))
    || near(all, all.findIndex((p) => p.id === node.id || isInside(p.id, node.id)));
  return next ? next.id : null;
}

const levelsIn = (nodes) => nodes.reduce((n, node) => (node.type === 'folder' ? Math.max(n, 1 + levelsIn(node.children)) : n), 0);

/** Whether a page or folder may be put into `folder`. */
export function canMoveInto(node, folder) {
  if (node.type === 'page') return true;
  if (folder === node.id || isInside(folder, node.id)) return false;
  // Folders made elsewhere may nest deeper; moving one is fine as long as it goes no deeper.
  const depth = depthOf(folder) + 1;
  return depth <= depthOf(node.id) || depth + levelsIn(node.children) <= MAX_DEPTH;
}

// ---------- searching names ----------
/** Text as it is compared: accents count for nothing, and a Korean syllable that is still
 *  being typed already finds the names it will become part of. */
export const fold = (text) => text.normalize('NFKD').toLowerCase();

/** The words of a search, as the functions below want them. */
export const wordsOf = (text) => fold(text).split(/\s+/).filter(Boolean);

// Every word must be in the path and at least one in the name itself, so "dsa graph" finds
// the page Graphs in the folder DSA.
function matches(id, words) {
  const path = fold(id);
  const name = nameOf(path);
  return words.every((w) => path.includes(w)) && words.some((w) => w.includes('/') || name.includes(w));
}

/** The part of the tree whose names match. A folder that matches keeps everything in it. */
export function filterTree(nodes, words) {
  return nodes.flatMap((node) => {
    if (matches(node.id, words)) return [node];
    if (node.type === 'page') return [];
    const children = filterTree(node.children, words);
    return children.length ? [{ ...node, children }] : [];
  });
}

/** Every place some text stands, whatever its case. */
export const textPattern = (text) => new RegExp(text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'), 'giu');

/** Of the pages found, the one whose name is closest to what was typed. */
export function bestMatch(nodes, words) {
  const text = words.join(' ');
  const rank = ({ name }) => {
    const at = fold(name).indexOf(text);
    return at < 0 ? 3 : at > 0 ? 2 : fold(name).length > text.length ? 1 : 0;
  };
  return pagesIn(nodes).reduce((best, page) => (!best || rank(page) < rank(best) ? page : best), null);
}

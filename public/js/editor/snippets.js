// Pieces of Python one writes all the time, with the places to fill in: ${name} is selected
// first, Tab goes on to the next one, and what has the same name in two places is typed once.

/** What a statement can begin with; each replaces the bare keyword in the suggestions. */
const STATEMENTS = [
  { label: 'def', detail: 'name(args):', code: 'def ${name}(${args}):\n\t${pass}' },
  { label: 'class', detail: 'Name:', code: 'class ${Name}:\n\tdef __init__(self, ${args}):\n\t\t${pass}' },
  { label: 'for', detail: 'item in items:', code: 'for ${item} in ${items}:\n\t${pass}' },
  { label: 'while', detail: 'condition:', code: 'while ${condition}:\n\t${pass}' },
  { label: 'if', detail: 'condition:', code: 'if ${condition}:\n\t${pass}' },
  { label: 'try', detail: 'except:', code: 'try:\n\t${pass}\nexcept ${Exception} as ${error}:\n\t${raise}' },
  { label: 'with', detail: 'open(path) as file:', code: 'with open(${path}) as ${file}:\n\t${pass}' },
  { label: 'main', detail: 'if __name__ == "__main__":', code: 'if __name__ == "__main__":\n\t${main()}' },
  {
    label: 'class Solution', detail: 'with a method', find: 'solution',
    code: 'class Solution:\n\tdef ${solve}(self, ${nums}: ${list[int]}) -> ${int}:\n\t\t${pass}',
  },
];

// The usual ways to solve a problem. `head` goes above them outside of a function, as they
// return something.
const METHODS = [
  {
    label: 'binary search', detail: 'in a sorted list', find: 'search bisect', head: 'def binary_search(${nums}, ${target}):',
    code: `lo, hi = 0, len(\${nums}) - 1
while lo <= hi:
	mid = (lo + hi) // 2
	if \${nums}[mid] == \${target}:
		return mid
	if \${nums}[mid] < \${target}:
		lo = mid + 1
	else:
		hi = mid - 1
return -1`,
  },
  {
    label: 'bfs', detail: 'breadth-first search', find: 'breadth queue', head: 'def bfs(${graph}, ${start}):', needs: ['collections', 'deque'],
    code: `queue = deque([\${start}])
seen = {\${start}}
while queue:
	node = queue.popleft()
	for neighbor in \${graph}[node]:
		if neighbor not in seen:
			seen.add(neighbor)
			queue.append(neighbor)
return seen`,
  },
  {
    label: 'dfs', detail: 'depth-first search', find: 'depth',
    code: `def dfs(\${node}, \${seen}):
	\${seen}.add(\${node})
	for neighbor in \${graph}[\${node}]:
		if neighbor not in \${seen}:
			dfs(neighbor, \${seen})
	return \${seen}`,
  },
  {
    label: 'two pointers', detail: 'from both ends', find: 'pointers', head: 'def pair_sum(${nums}, ${target}):',
    code: `left, right = 0, len(\${nums}) - 1
while left < right:
	total = \${nums}[left] + \${nums}[right]
	if total == \${target}:
		return [left, right]
	if total < \${target}:
		left += 1
	else:
		right -= 1
return []`,
  },
  {
    label: 'sliding window', detail: 'longest without repeats', find: 'window', head: 'def longest_window(${s}):',
    code: `window = set()
left = best = 0
for right, char in enumerate(\${s}):
	while \${char in window}:
		window.remove(\${s}[left])
		left += 1
	window.add(char)
	best = max(best, right - left + 1)
return best`,
  },
];

const COMPREHENSION = { label: 'list comprehension', detail: '[x for x in items]', find: 'comprehension', code: '[${item} for ${item} in ${items}]' };

/**
 * The snippets that fit: [{ label, detail, find, code }].
 * @param {{ first: boolean, inside: boolean, imported: (name: string) => boolean }} at whether
 *   the word is the first on its line, whether that is inside a function, what is imported
 */
export function snippetsFor({ first, inside, imported }) {
  if (!first) return [COMPREHENSION];
  return [...STATEMENTS, ...METHODS.map((method) => {
    if (inside || !method.head) return method;
    const { needs } = method;
    const top = needs && !imported(needs[1]) ? `from ${needs[0]} import ${needs[1]}\n\n\n` : '';
    return { ...method, code: `${top}${method.head}\n\t${method.code.replaceAll('\n', '\n\t')}` };
  })];
}

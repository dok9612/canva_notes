// The languages a code block can be in, as the editor needs to know them: the words people
// write after ```, how a comment looks, how far one level is indented and which family of
// indentation rules applies (indent.js). The order is the order the picker lists them in.

const SLASHES = { line: '//', block: ['/*', '*/'] };
const HASH = { line: '#' };
const TAGS = { block: ['<!--', '-->'] };

const entry = (id, label, names, more = {}) => ({ id, label, names: [id, ...names], unit: '    ', style: 'plain', ...more });

export const LANGUAGES = [
  entry('python', 'Python', ['py', 'python3', 'py3', 'ipython'], { ...HASH, style: 'python' }),
  entry('javascript', 'JavaScript', ['js', 'jsx', 'mjs', 'cjs', 'node'], { ...SLASHES, unit: '  ', style: 'braces' }),
  entry('typescript', 'TypeScript', ['ts', 'tsx', 'mts', 'cts'], { ...SLASHES, unit: '  ', style: 'braces' }),
  entry('java', 'Java', [], { ...SLASHES, style: 'braces' }),
  entry('c', 'C', ['h'], { ...SLASHES, style: 'braces' }),
  entry('cpp', 'C++', ['c++', 'cc', 'cxx', 'hpp', 'h++'], { ...SLASHES, style: 'braces' }),
  entry('csharp', 'C#', ['cs', 'c#'], { ...SLASHES, style: 'braces' }),
  entry('go', 'Go', ['golang'], { ...SLASHES, unit: '\t', style: 'braces' }),
  entry('rust', 'Rust', ['rs'], { ...SLASHES, style: 'braces' }),
  entry('kotlin', 'Kotlin', ['kt', 'kts'], { ...SLASHES, style: 'braces' }),
  entry('swift', 'Swift', [], { ...SLASHES, style: 'braces' }),
  entry('sql', 'SQL', ['mysql', 'postgres', 'postgresql', 'sqlite'], { line: '--', block: ['/*', '*/'], style: 'sql' }),
  entry('bash', 'Shell', ['sh', 'shell', 'zsh', 'console', 'shellsession'], { ...HASH, unit: '  ', style: 'shell' }),
  entry('html', 'HTML', ['xhtml', 'vue', 'svelte'], { ...TAGS, unit: '  ', style: 'markup' }),
  entry('css', 'CSS', [], { block: ['/*', '*/'], unit: '  ', style: 'braces' }),
  entry('json', 'JSON', ['jsonc', 'json5'], { line: '//', unit: '  ', style: 'braces' }),
  entry('yaml', 'YAML', ['yml'], { ...HASH, unit: '  ', style: 'yaml' }),
  entry('text', 'Plain text', ['txt', 'plaintext', 'plain']),
  entry('markdown', 'Markdown', ['md'], { ...TAGS, unit: '  ' }),
  entry('diff', 'Diff', ['patch']),
  entry('graphql', 'GraphQL', ['gql'], { ...HASH, unit: '  ', style: 'braces' }),
  entry('ini', 'INI, TOML', ['toml'], { line: '#' }),
  entry('less', 'Less', [], { ...SLASHES, unit: '  ', style: 'braces' }),
  entry('lua', 'Lua', [], { line: '--', unit: '  ', style: 'words' }),
  entry('makefile', 'Makefile', ['make', 'mk'], { ...HASH, unit: '\t' }),
  entry('objectivec', 'Objective-C', ['objc', 'objective-c', 'mm'], { ...SLASHES, style: 'braces' }),
  entry('perl', 'Perl', ['pl'], { ...HASH, style: 'braces' }),
  entry('php', 'PHP', [], { ...SLASHES, style: 'braces' }),
  entry('r', 'R', [], { ...HASH, unit: '  ', style: 'braces' }),
  entry('ruby', 'Ruby', ['rb'], { ...HASH, unit: '  ', style: 'words' }),
  entry('scss', 'SCSS', ['sass'], { ...SLASHES, unit: '  ', style: 'braces' }),
  entry('vbnet', 'Visual Basic', ['vb'], { line: "'", style: 'plain' }),
  entry('xml', 'XML', ['svg', 'plist', 'rss'], { ...TAGS, unit: '  ', style: 'markup' }),
];

const byName = new Map(LANGUAGES.flatMap((lang) => lang.names.map((name) => [name, lang])));

/** The language a word after ``` stands for, or null. */
export const findLanguage = (word) => (word && byName.get(word.toLowerCase())) || null;

/** What to assume about a block whose language is missing or unknown. */
export const PLAIN = { id: '', label: 'Plain text', names: [], unit: '    ', style: 'plain' };

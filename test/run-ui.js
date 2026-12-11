// Runs every browser test, a few at a time, each on a port of its own.
//   node test/run-ui.js               all of them
//   node test/run-ui.js groups snap   only these
// Needs Playwright (the app itself does not): npm i --no-save playwright && npx playwright install chromium
'use strict';
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const BASE = Number(process.env.TEST_PORT) || 4950;
const AT_ONCE = Number(process.env.TEST_JOBS) || 3;
const wanted = process.argv.slice(2);
const files = ['e2e.js', ...fs.readdirSync(path.join(__dirname, 'ui')).filter((f) => f.endsWith('.js')).sort().map((f) => `ui/${f}`)]
  .filter((f) => !wanted.length || wanted.includes(path.basename(f, '.js')));

let failed = 0;
const queue = files.map((file, i) => ({ file, port: BASE + i }));

function runOne({ file, port }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(__dirname, file)], { env: { ...process.env, TEST_PORT: String(port) } });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (code) => {
      const lines = out.trim().split('\n');
      const bad = lines.filter((l) => !l.startsWith('PASS'));
      console.log(`${code ? 'FAIL' : 'ok  '}  ${file}  ${code ? `\n${bad.join('\n')}\n` : lines.at(-1).replace(/ Test notes.*/, '')}`);
      if (code) failed += 1;
      resolve();
    });
  });
}

(async () => {
  await Promise.all(Array.from({ length: AT_ONCE }, async () => { while (queue.length) await runOne(queue.shift()); }));
  console.log(failed ? `\n${failed} of ${files.length} test files failed.` : `\nAll ${files.length} test files passed.`);
  process.exit(failed ? 1 : 0);
})();

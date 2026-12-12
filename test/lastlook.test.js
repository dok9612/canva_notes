// Another program writes a page at the very moment the app saves it. What it wrote must not be
// replaced without a word.  node --test test/lastlook.test.js   (TEST_PORT=4830 to choose the port)
'use strict';
const { after, before, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = process.env.TEST_PORT || '4830';
const SERVER = path.join(__dirname, '..', 'server.js');
const skip = process.platform === 'win32' && 'Windows does not let a file be replaced while another program has it open';

describe('a page that another program writes while it is saved', { skip }, () => {
  let vault;
  let server;
  let base;
  before(async () => {
    vault = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-notes-lastlook-'));
    server = spawn(process.execPath, [SERVER, '--vault', vault, '--port', PORT], { stdio: ['ignore', 'pipe', 'inherit'] });
    base = await new Promise((resolve, reject) => {
      let out = '';
      server.stdout.on('data', (data) => {
        out += data;
        const url = /running at (http:\/\/127\.0\.0\.1:\d+)\//.exec(out);
        if (url) resolve(url[1]);
      });
      server.once('exit', () => reject(new Error(`the server did not start: ${out}`)));
    });
  });
  after(async () => {
    await new Promise((resolve) => { server.once('exit', resolve); server.kill(); });
    fs.rmSync(vault, { recursive: true, force: true });
  });

  async function call(method, body) {
    const res = await fetch(`${base}/api/page?name=Page`, {
      method, headers: { Origin: base, ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body),
    });
    return { status: res.status, ...await res.json() };
  }
  const isBeingWritten = () => fs.readdirSync(vault).some((name) => name.endsWith('.tmp'));

  it('what it wrote is still there, and the app hears of it', async () => {
    const file = path.join(vault, 'Page.md');
    let refused = 0;
    for (let round = 0; round < 50 && refused < 5; round += 1) {
      const theirs = `From another program ${round}\n`;
      fs.writeFileSync(file, `Before ${round}\n`);
      const { rev } = await call('GET');
      // A long page takes a moment to write. The server has looked at the old one by then.
      let isAnswered = false;
      const answer = call('PUT', { content: `${`From the app ${round}. `.repeat(100_000)}\n`, baseRev: rev })
        .finally(() => { isAnswered = true; });
      while (!isBeingWritten() && !isAnswered) await new Promise((resolve) => { setImmediate(resolve); });
      fs.writeFileSync(file, theirs);
      const { status, conflict, content } = await answer;
      assert.equal(fs.readFileSync(file, 'utf8'), theirs);
      if (status === 200) continue; // it came after the save
      assert.deepEqual([status, conflict, content], [409, true, theirs]);
      refused += 1;
    }
    assert.ok(refused > 0, 'some of it came in the middle of a save');
    assert.ok(!isBeingWritten(), 'nothing is left lying around');
  });
});

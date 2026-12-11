// Loaded before the app in the Docker image (see the Dockerfile). If the notes folder
// cannot be written to, this says so in plain words, with the commands that fix it.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const NOTES = process.env.NOTES_DIR || '/notes';
const HELP = 'https://github.com/dok9612/canva_notes/blob/main/docs/docker.md';

// Only a real write tells the truth. Permission bits do not show a read-only mount,
// SELinux, or the way Docker Desktop maps users.
function writeError(dir) {
  const probe = path.join(dir, `.write-check-${process.pid}`);
  try {
    fs.writeFileSync(probe, '');
    fs.rmSync(probe, { force: true });
    return null;
  } catch (err) {
    return err;
  }
}

function explain(dir, err) {
  const inside = path.relative(NOTES, dir);
  const lines = ['', `  Canvas Notes cannot write to your notes folder${inside ? ` (in "${inside}")` : ''}: ${err.code || err.message}.`, ''];
  const uid = process.getuid();
  const gid = process.getgid();
  let owner = null;
  try { owner = fs.statSync(dir); } catch { /* then there is nothing to say about it */ }

  if (err.code === 'ENOSPC') {
    lines.push('  The disk is full.');
  } else if (err.code === 'EROFS') {
    lines.push('  It is mounted read-only. Take ":ro" (or "read_only") off the line that mounts the notes folder.');
  } else if (owner && owner.uid !== uid) {
    lines.push(
      `  The folder belongs to user ${owner.uid}, group ${owner.gid}. The app runs as user ${uid}, group ${gid}.`,
      '  Do ONE of these on your computer, in the folder that holds compose.yaml:',
      '',
      '  - Hand the notes folder to the app (use its own path if it is not called "notes"):',
      `      sudo chown -R ${uid}:${gid} notes`,
    );
    if (owner.uid) {
      lines.push('  - Or run the app as the owner of the folder. Put this in the file .env:', `      PUID=${owner.uid}`, `      PGID=${owner.gid}`);
    } else {
      lines.push('  - Only if Docker runs without root (rootless Docker, Podman): put PUID=0 and PGID=0', '    in the file .env. In there, user 0 is you.');
    }
  } else {
    lines.push(
      '  The folder has the right owner, so something else is in the way. It may be set to',
      '  read-only (try: chmod -R u+rwX notes), SELinux may block it (Fedora, Red Hat), or',
      '  Docker may not be allowed to use it (Mac).',
    );
  }
  lines.push('', '  Then start it again: docker compose up -d', `  More help: ${HELP}#permission-denied-on-the-notes-folder`, '');
  return lines.join('\n');
}

// The folders the app writes to all the time. It makes the ones that are not there yet.
for (const name of ['', 'assets', '.canvas-notes', '.trash']) {
  const dir = path.join(NOTES, name);
  if (!fs.existsSync(dir)) continue;
  const err = writeError(dir);
  if (err) {
    console.error(explain(dir, err));
    process.exit(1);
  }
}

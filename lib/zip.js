// A small zip writer and reader for Canvas Notes. No dependencies: only node:zlib.
//
// The writer streams: it hands finished bytes to a `write` function one piece at a
// time, so a large vault is never held in memory whole. The reader works from the
// central directory through a tiny random-access source ({ size, read(pos, len) }),
// so an uploaded archive can stay on disk, and it treats every archive as hostile:
// names cannot escape, sizes are capped, and what is inflated is counted and checked.
'use strict';

const zlib = require('node:zlib');

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_END = 0x06054b50;
const SIG_DESCRIPTOR = 0x08074b50;
const END_SIZE = 22;
const MAX_U16 = 0xffff;
const MAX_U32 = 0xffffffff;
const FLAG_ENCRYPTED = 0x0001;
const FLAG_DESCRIPTOR = 0x0008;
const FLAG_STRONG_ENCRYPTION = 0x0040;
const FLAG_UTF8 = 0x0800;
const FLAG_MASKED = 0x2000;
const STORE = 0;
const DEFLATE = 8;
// Files up to this size are compressed in memory, so their header can carry the real
// sizes. Larger ones are streamed and followed by a data descriptor.
const SMALL_FILE = 4 * 1024 * 1024;

// What the reader takes: everything a plain zip (one that is not zip64) can hold.
const DEFAULT_LIMITS = {
  maxEntries: MAX_U16 - 1,
  maxEntrySize: MAX_U32 - 1,
  maxTotalSize: MAX_U32,
};
const MAX_DIRECTORY = 64 * 1024 * 1024; // the list of contents, which is read into memory whole
const MAX_LEVELS = 64; // folders inside folders; no real archive comes near

class ZipError extends Error {
  constructor(code, message) { super(message); this.name = 'ZipError'; this.code = code; }
}
const damaged = () => new ZipError('DAMAGED', 'This zip file is cut short or damaged.');
const locked = () => new ZipError('ENCRYPTED', 'This zip is protected with a password. Unzip it first, then zip the folder again without a password.');
const zip64 = () => new ZipError('ZIP64', 'This is a zip64 archive (over 4 GB, or more than 65,534 files), which Canvas Notes cannot read. Split it into smaller zips.');

// ---------- CRC-32 ----------
let table = null;
function tableCrc32(data, previous = 0) {
  if (!table) {
    table = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c;
    }
  }
  let crc = ~previous;
  for (let i = 0; i < data.length; i++) crc = table[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return ~crc >>> 0;
}
// zlib.crc32 arrived in Node 20.15 / 22.2; Node 18 uses the table.
const crc32 = typeof zlib.crc32 === 'function' ? (data, previous = 0) => zlib.crc32(data, previous) : tableCrc32;

// ---------- shared helpers ----------
// Types that are compressed already: deflating them again only costs time.
const PACKED = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'heic', 'heif', 'jxl',
  'mp4', 'm4v', 'mov', 'webm', 'mkv', 'avi', 'mp3', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'flac',
  'zip', 'gz', 'tgz', 'bz2', 'xz', 'zst', '7z', 'rar', 'br', 'jar', 'apk', 'dmg',
  'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'epub', 'woff', 'woff2',
]);
function isPacked(name) {
  const dot = name.lastIndexOf('.');
  return dot >= 0 && PACKED.has(name.slice(dot + 1).toLowerCase());
}

// DOS timestamps are local time with two-second steps, from 1980 to 2107.
function toDosTime(date) {
  const year = date.getFullYear();
  if (year < 1980) return { time: 0, day: (1 << 5) | 1 };
  if (year > 2107) return { time: (23 << 11) | (59 << 5) | 29, day: (127 << 9) | (12 << 5) | 31 };
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    day: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}
function fromDosTime(time, day) {
  const date = new Date(
    1980 + (day >>> 9), Math.max(0, ((day >>> 5) & 15) - 1), Math.max(1, day & 31),
    time >>> 11, (time >>> 5) & 63, (time & 31) * 2,
  );
  return Number.isNaN(date.getTime()) ? new Date(0) : date;
}

// Feed an async iterable of buffers through a zlib stream; yields what comes out.
async function* through(transform, input) {
  const feeding = (async () => {
    try {
      for await (const chunk of input) {
        if (transform.destroyed) return;
        if (!transform.write(chunk)) {
          // Wait for room, or for the stream to be torn down (the reader gave up).
          await new Promise((resolve) => {
            const done = () => { transform.off('drain', done); transform.off('close', done); resolve(); };
            transform.once('drain', done);
            transform.once('close', done);
          });
        }
      }
      if (!transform.destroyed) transform.end();
    } catch (err) {
      transform.destroy(err);
    }
  })();
  try {
    for await (const chunk of transform) yield chunk;
  } finally {
    transform.destroy();
    await feeding;
  }
}

const deflateRaw = (data) => new Promise((resolve, reject) => {
  zlib.deflateRaw(data, (err, out) => (err ? reject(err) : resolve(out)));
});

// ---------- writer ----------
function cleanEntryName(raw, directory) {
  const name = String(raw).replace(/\\/g, '/').replace(/\/+$/, '');
  const parts = name.split('/');
  if (!name || name.includes('\0') || parts.some((p) => !p || p === '.' || p === '..')) {
    throw new ZipError('BAD_NAME', `“${raw}” cannot be a name inside a zip.`);
  }
  return directory ? `${name}/` : name;
}

// The "extended timestamp" extra field: the modification time in UTC seconds, which
// unzip and Archive Utility prefer over the coarse, zoneless DOS time.
function timeExtra(date) {
  const seconds = Math.floor(date.getTime() / 1000);
  if (!(seconds >= 0 && seconds < 0x7fffffff)) return Buffer.alloc(0);
  const extra = Buffer.alloc(9);
  extra.writeUInt16LE(0x5455, 0);
  extra.writeUInt16LE(5, 2);
  extra.writeUInt8(1, 4);
  extra.writeUInt32LE(seconds, 5);
  return extra;
}

/**
 * @param {(chunk: Buffer) => (void | Promise<void>)} write receives the archive, piece by piece
 */
function createZipWriter(write) {
  const entries = [];
  const names = new Set();
  let offset = 0;
  let ended = false;

  async function out(buffer) {
    offset += buffer.length;
    await write(buffer);
  }

  function begin(rawName, { mtime, mode, directory = false } = {}) {
    if (ended) throw new ZipError('ENDED', 'This zip is already finished.');
    const name = cleanEntryName(rawName, directory);
    if (Buffer.byteLength(name) > MAX_U16) throw new ZipError('BAD_NAME', `“${name}” is too long a name for a zip.`);
    if (names.has(name)) throw new ZipError('DUPLICATE', `“${name}” is already in this zip.`);
    if (entries.length >= MAX_U16 - 1) throw new ZipError('TOO_MANY', 'A zip made here can hold at most 65,534 files.');
    if (offset >= MAX_U32) throw new ZipError('TOO_LARGE', 'A zip made here can be at most 4 GB.');
    names.add(name);
    const date = mtime instanceof Date && !Number.isNaN(mtime.getTime()) ? mtime : new Date();
    // The name stays a string until it is written. As a small Buffer it would hold on to the
    // whole block of memory it was cut from: for many thousand files, hundreds of megabytes.
    const entry = {
      name, date, offset,
      flags: FLAG_UTF8, method: STORE, crc: 0, size: 0, compressedSize: 0,
      // Unix file type and permissions in the high half; the DOS "directory" bit below.
      attributes: directory ? ((((0o040000 | 0o755) << 16) | 0x10) >>> 0) : ((0o100000 | ((mode ?? 0o644) & 0o777)) << 16) >>> 0,
    };
    entries.push(entry);
    return entry;
  }

  function localHeader(entry) {
    const head = Buffer.alloc(30);
    const name = Buffer.from(entry.name, 'utf8');
    const extra = timeExtra(entry.date);
    const { time, day } = toDosTime(entry.date);
    const later = entry.flags & FLAG_DESCRIPTOR;
    head.writeUInt32LE(SIG_LOCAL, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(entry.flags, 6);
    head.writeUInt16LE(entry.method, 8);
    head.writeUInt16LE(time, 10);
    head.writeUInt16LE(day, 12);
    head.writeUInt32LE(later ? 0 : entry.crc, 14);
    head.writeUInt32LE(later ? 0 : entry.compressedSize, 18);
    head.writeUInt32LE(later ? 0 : entry.size, 22);
    head.writeUInt16LE(name.length, 26);
    head.writeUInt16LE(extra.length, 28);
    return Buffer.concat([head, name, extra]);
  }

  async function addBuffer(name, data, options) {
    if (data.length >= MAX_U32) throw new ZipError('TOO_LARGE', `“${name}” is too large for a zip made here (4 GB at most).`);
    let body = data;
    let method = STORE;
    if (data.length && !(options.store ?? isPacked(name))) {
      const packed = await deflateRaw(data);
      if (packed.length < data.length) { body = packed; method = DEFLATE; }
    }
    const entry = begin(name, options);
    entry.method = method;
    entry.crc = crc32(data);
    entry.size = data.length;
    entry.compressedSize = body.length;
    await out(localHeader(entry));
    if (body.length) await out(body);
  }

  // Unknown length: deflate as it comes (level 0 for packed types, which only wraps
  // the bytes) and write the sizes after the data, in a data descriptor.
  async function addStream(name, chunks, options) {
    const entry = begin(name, options);
    entry.flags |= FLAG_DESCRIPTOR;
    entry.method = DEFLATE;
    await out(localHeader(entry));
    const counted = (async function* count() {
      for await (const chunk of chunks) {
        entry.crc = crc32(chunk, entry.crc);
        entry.size += chunk.length;
        yield chunk;
      }
    })();
    const level = (options.store ?? isPacked(name)) ? 0 : zlib.constants.Z_DEFAULT_COMPRESSION;
    for await (const chunk of through(zlib.createDeflateRaw({ level }), counted)) {
      entry.compressedSize += chunk.length;
      await out(chunk);
    }
    if (entry.size >= MAX_U32 || entry.compressedSize >= MAX_U32) {
      throw new ZipError('TOO_LARGE', `“${name}” is too large for a zip made here (4 GB at most).`);
    }
    const tail = Buffer.alloc(16);
    tail.writeUInt32LE(SIG_DESCRIPTOR, 0);
    tail.writeUInt32LE(entry.crc, 4);
    tail.writeUInt32LE(entry.compressedSize, 8);
    tail.writeUInt32LE(entry.size, 12);
    await out(tail);
  }

  return {
    /**
     * Add a file. `data` is a Buffer or string, or an async iterable of Buffers (a
     * read stream) for something too large to hold in memory.
     * @param {string} name path inside the zip, with / between folders
     * @param {Buffer | string | AsyncIterable<Buffer>} data
     * @param {{ mtime?: Date, mode?: number, store?: boolean }} [options]
     */
    async add(name, data, options = {}) {
      if (typeof data === 'string') data = Buffer.from(data, 'utf8');
      if (Buffer.isBuffer(data) || data instanceof Uint8Array) return addBuffer(name, Buffer.from(data.buffer, data.byteOffset, data.length), options);
      return addStream(name, data, options);
    },
    /** Add a folder entry, so an empty folder survives the trip. */
    async addDirectory(name, options = {}) {
      const entry = begin(name, { ...options, directory: true });
      await out(localHeader(entry));
    },
    /** Write the central directory. Nothing can be added afterwards. */
    async end(comment = '') {
      if (ended) return;
      ended = true;
      const start = offset;
      if (start >= MAX_U32) throw new ZipError('TOO_LARGE', 'A zip made here can be at most 4 GB.');
      for (const entry of entries) {
        const head = Buffer.alloc(46);
        const name = Buffer.from(entry.name, 'utf8');
        const extra = timeExtra(entry.date);
        const { time, day } = toDosTime(entry.date);
        head.writeUInt32LE(SIG_CENTRAL, 0);
        head.writeUInt16LE((3 << 8) | 20, 4); // made on Unix, zip spec 2.0
        head.writeUInt16LE(20, 6);
        head.writeUInt16LE(entry.flags, 8);
        head.writeUInt16LE(entry.method, 10);
        head.writeUInt16LE(time, 12);
        head.writeUInt16LE(day, 14);
        head.writeUInt32LE(entry.crc, 16);
        head.writeUInt32LE(entry.compressedSize, 20);
        head.writeUInt32LE(entry.size, 24);
        head.writeUInt16LE(name.length, 28);
        head.writeUInt16LE(extra.length, 30);
        head.writeUInt32LE(entry.attributes, 38);
        head.writeUInt32LE(entry.offset, 42);
        await out(Buffer.concat([head, name, extra]));
      }
      const size = offset - start;
      if (offset >= MAX_U32) throw new ZipError('TOO_LARGE', 'A zip made here can be at most 4 GB.');
      const note = Buffer.from(comment, 'utf8').subarray(0, MAX_U16);
      const end = Buffer.alloc(END_SIZE);
      end.writeUInt32LE(SIG_END, 0);
      end.writeUInt16LE(entries.length, 8);
      end.writeUInt16LE(entries.length, 10);
      end.writeUInt32LE(size, 12);
      end.writeUInt32LE(start, 16);
      end.writeUInt16LE(note.length, 20);
      await out(Buffer.concat([end, note]));
    },
    get size() { return offset; },
    get count() { return entries.length; },
  };
}

/** Build a whole zip in memory: for tests and small archives. */
async function zipToBuffer(files) {
  const chunks = [];
  const writer = createZipWriter((chunk) => { chunks.push(chunk); });
  for (const file of files) {
    if (file.directory) await writer.addDirectory(file.name, file);
    else await writer.add(file.name, file.data, file);
  }
  await writer.end();
  return Buffer.concat(chunks);
}

// ---------- reader ----------
const bufferSource = (buffer) => ({
  size: buffer.length,
  read: async (position, length) => buffer.subarray(position, position + length),
});

const utf8Strict = new TextDecoder('utf-8', { fatal: true });
// The upper half of code page 437, the encoding of zip names that are not UTF-8.
const CP437 = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';

function extraField(extra, id) {
  for (let at = 0; at + 4 <= extra.length;) {
    const size = extra.readUInt16LE(at + 2);
    if (at + 4 + size > extra.length) return null;
    if (extra.readUInt16LE(at) === id) return extra.subarray(at + 4, at + 4 + size);
    at += 4 + size;
  }
  return null;
}

// When a file was last changed: the extended timestamp if there is one (UTC seconds).
function entryTime(time, day, extra) {
  const stamp = extraField(extra, 0x5455);
  return stamp && stamp.length >= 5 && stamp[0] & 1 ? new Date(stamp.readInt32LE(1) * 1000) : fromDosTime(time, day);
}

function decodeName(raw, flags, extra) {
  if (flags & FLAG_UTF8) return raw.toString('utf8');
  // Info-ZIP's Unicode path field, valid only while it matches the header's name.
  const unicode = extraField(extra, 0x7075);
  if (unicode && unicode.length > 5 && unicode[0] === 1 && unicode.readUInt32LE(1) === crc32(raw)) {
    return unicode.subarray(5).toString('utf8');
  }
  // Finder writes UTF-8 without saying so; anything else is an old code page.
  try { return utf8Strict.decode(raw); } catch { /* not UTF-8 */ }
  const korean = koreanText(raw);
  if (korean !== null) return korean;
  let name = '';
  for (const byte of raw) name += byte < 0x80 ? String.fromCharCode(byte) : CP437[byte - 0x80];
  return name;
}

/**
 * Text in code page 949, which Windows set to Korean writes without saying so, or null
 * if it is not that. Common Hangul syllables give it away: pairs of bytes that would be
 * nothing but box-drawing marks or stray accents in a Western code page.
 */
function koreanText(raw) {
  let pairs = 0;
  let common = 0;
  for (let i = 0; i < raw.length; i++) {
    const lead = raw[i];
    if (lead < 0x80) continue;
    const trail = raw[i += 1];
    if (lead === 0x80 || lead === 0xff || trail === undefined || trail < 0x41) return null;
    pairs += 1;
    if (lead >= 0xb0 && lead <= 0xc8 && trail >= 0xa1) common += 1;
  }
  if (!common || common * 2 < pairs) return null;
  try { return new TextDecoder('euc-kr', { fatal: true }).decode(raw); } catch { return null; }
}

// A name is safe when it can only ever point below the folder it is unpacked into.
// Backslashes count as separators (Windows tools write them, and Windows reads them
// that way), so "..\..\x" is caught like "../../x". A colon alone is no drive letter:
// a note called "I/O streams" in Finder is "I:O streams.md" in its zip.
function safePath(name) {
  const fail = (why) => { throw new ZipError('UNSAFE_PATH', `This zip holds a file with an unsafe path (${why}): “${name.slice(0, 120)}”. Nothing was read from it.`); };
  if (name.includes('\0')) fail('a NUL character');
  const path = name.replace(/\\/g, '/');
  if (path.startsWith('/')) fail('an absolute path');
  if (/^[a-z]:\//i.test(path)) fail('a drive letter');
  const parts = path.split('/').filter((p) => p && p !== '.');
  if (parts.includes('..')) fail('“..” steps out of the folder');
  if (parts.length > MAX_LEVELS) fail('too many folders inside each other');
  return parts.join('/');
}

const METHOD_NAMES = { 1: 'Shrink', 6: 'Implode', 9: 'Deflate64', 12: 'BZIP2', 14: 'LZMA', 93: 'Zstandard', 95: 'XZ', 98: 'PPMd', 99: 'AES encryption' };
const megabytes = (n) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1024 ** 2))} MB`);

async function readExactly(source, position, length) {
  if (position < 0 || position + length > source.size) throw damaged();
  const data = await source.read(position, length);
  if (data.length !== length) throw damaged();
  return data;
}

async function findEnd(source) {
  if (source.size < END_SIZE) throw new ZipError('NOT_ZIP', 'This does not look like a zip file.');
  const span = Math.min(source.size, END_SIZE + MAX_U16);
  const tail = await readExactly(source, source.size - span, span);
  let loose = -1;
  for (let at = tail.length - END_SIZE; at >= 0; at--) {
    if (tail.readUInt32LE(at) !== SIG_END) continue;
    const rest = tail.length - at - END_SIZE - tail.readUInt16LE(at + 20);
    if (rest === 0) return { record: tail.subarray(at, at + END_SIZE), position: source.size - span + at };
    if (rest > 0 && loose < 0) loose = at; // bytes after the end record: tolerated
  }
  if (loose < 0) throw new ZipError('NOT_ZIP', 'This does not look like a zip file.');
  return { record: tail.subarray(loose, loose + END_SIZE), position: source.size - span + loose };
}

/**
 * Read a zip's list of contents. Throws a ZipError with a plain-English message for
 * anything that is not a normal, safe archive.
 * @param {{ size: number, read: (position: number, length: number) => Promise<Buffer> }} source
 * @param {{ maxEntries?: number, maxEntrySize?: number, maxTotalSize?: number }} [limits]
 */
async function openZip(source, limits = {}) {
  const { maxEntries, maxEntrySize, maxTotalSize } = { ...DEFAULT_LIMITS, ...limits };
  const { record, position: endAt } = await findEnd(source);
  const count = record.readUInt16LE(10);
  const directorySize = record.readUInt32LE(12);
  const directoryOffset = record.readUInt32LE(16);
  if (count === MAX_U16 || directorySize === MAX_U32 || directoryOffset === MAX_U32) throw zip64();
  if (record.readUInt16LE(4) !== 0 || record.readUInt16LE(6) !== 0 || record.readUInt16LE(8) !== count) {
    throw new ZipError('MULTI_DISK', 'This zip is one part of a split archive, which Canvas Notes cannot read.');
  }
  if (count > maxEntries) {
    throw new ZipError('TOO_MANY', `This zip holds ${count.toLocaleString('en')} files; the most Canvas Notes takes at once is ${maxEntries.toLocaleString('en')}.`);
  }
  if (directoryOffset + directorySize > endAt) throw damaged();
  if (directorySize > MAX_DIRECTORY) throw new ZipError('TOO_MANY', 'The list of files in this zip is too long to read.');
  // Bytes glued on before the archive (a self-extractor) shift every offset alike.
  let shift = 0;
  if (count) {
    const gap = endAt - directorySize - directoryOffset;
    const at = async (pos) => (await readExactly(source, pos, 4)).readUInt32LE(0) === SIG_CENTRAL;
    if (directorySize < 46) throw damaged();
    if (!(await at(directoryOffset))) {
      if (gap > 0 && await at(directoryOffset + gap)) shift = gap;
      else throw damaged();
    }
  }
  const directoryStart = directoryOffset + shift;
  const directory = count ? await readExactly(source, directoryStart, directorySize) : Buffer.alloc(0);

  const entries = [];
  const skipped = [];
  let total = 0;
  let packed = 0;
  let at = 0;
  for (let i = 0; i < count; i++) {
    if (at + 46 > directory.length || directory.readUInt32LE(at) !== SIG_CENTRAL) {
      throw damaged();
    }
    const flags = directory.readUInt16LE(at + 8);
    const method = directory.readUInt16LE(at + 10);
    const crc = directory.readUInt32LE(at + 16);
    const compressedSize = directory.readUInt32LE(at + 20);
    const size = directory.readUInt32LE(at + 24);
    const nameLength = directory.readUInt16LE(at + 28);
    const extraLength = directory.readUInt16LE(at + 30);
    const commentLength = directory.readUInt16LE(at + 32);
    const attributes = directory.readUInt32LE(at + 38);
    const offset = directory.readUInt32LE(at + 42);
    const next = at + 46 + nameLength + extraLength + commentLength;
    if (next > directory.length) throw damaged();
    const rawName = directory.subarray(at + 46, at + 46 + nameLength);
    const extra = directory.subarray(at + 46 + nameLength, at + 46 + nameLength + extraLength);
    const dosTime = directory.readUInt16LE(at + 12);
    const dosDay = directory.readUInt16LE(at + 14);
    at = next;

    const fullName = decodeName(rawName, flags, extra);
    if (flags & (FLAG_ENCRYPTED | FLAG_STRONG_ENCRYPTION | FLAG_MASKED) || method === 99) throw locked();
    if (compressedSize === MAX_U32 || size === MAX_U32 || offset === MAX_U32) throw zip64();
    const name = safePath(fullName);
    if (!name) continue; // "./" and the like
    // The Unix mode, where there is one, says what kind of thing this is. Links and
    // devices are left out, whatever system the archive claims to come from.
    const mode = attributes >>> 16;
    const kind = mode & 0o170000;
    if (kind === 0o120000) { skipped.push({ name, reason: 'link' }); continue; }
    if (kind && kind !== 0o100000 && kind !== 0o040000) { skipped.push({ name, reason: 'special file' }); continue; }
    const mtime = entryTime(dosTime, dosDay, extra);
    if (/[\\/]$/.test(fullName) || kind === 0o040000 || (!kind && !size && attributes & 0x10)) {
      entries.push({ name, directory: true, size: 0, compressedSize: 0, crc: 0, method: STORE, mtime, mode });
      continue;
    }
    if (method !== STORE && method !== DEFLATE) {
      throw new ZipError('UNSUPPORTED', `This zip uses a kind of compression Canvas Notes cannot read (${METHOD_NAMES[method] || `method ${method}`}). Make it again as a standard zip.`);
    }
    if (method === STORE && compressedSize !== size) throw damaged();
    if (size > maxEntrySize) {
      throw new ZipError('TOO_LARGE', `“${name}” in this zip is ${megabytes(size)} unzipped; the most one file can be is ${megabytes(maxEntrySize)}.`);
    }
    total += size;
    if (total > maxTotalSize) {
      throw new ZipError('TOO_LARGE', `This zip unpacks to more than ${megabytes(maxTotalSize)}, which is the most Canvas Notes takes at once.`);
    }
    // Files that share their packed bytes are how a tiny zip unpacks to a mountain.
    packed += compressedSize;
    if (packed > directoryOffset) throw damaged();
    entries.push({ name, directory: false, size, compressedSize, crc, method, mtime, mode, offset: offset + shift });
  }

  // Where an entry's bytes start: after its local header, whose own name and extra
  // lengths may differ from the central directory's.
  async function dataStart(entry) {
    const head = await readExactly(source, entry.offset, 30);
    if (head.readUInt16LE(6) & FLAG_ENCRYPTED) throw locked();
    const start = entry.offset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
    if (head.readUInt32LE(0) !== SIG_LOCAL || head.readUInt16LE(8) !== entry.method || start + entry.compressedSize > directoryStart) {
      throw new ZipError('DAMAGED', `“${entry.name}” in this zip is damaged.`);
    }
    return start;
  }

  async function* slices(start, length) {
    for (let done = 0; done < length;) {
      const piece = await readExactly(source, start + done, Math.min(64 * 1024, length - done));
      done += piece.length;
      yield piece;
    }
  }

  /**
   * An entry's contents, piece by piece. The real size is counted as it inflates
   * (a zip bomb is cut off at the size its header claimed, which openZip has already
   * capped), and the CRC is checked at the end: the last step throws if it is wrong,
   * so write to a temporary place and keep the result only once the loop has finished.
   */
  async function* stream(entry) {
    if (entry.directory) return;
    const start = await dataStart(entry);
    const raw = slices(start, entry.compressedSize);
    // Some tools call an empty file deflated and then write no data for it at all.
    const plain = entry.method === STORE || !entry.compressedSize ? raw : through(zlib.createInflateRaw(), raw);
    let size = 0;
    let crc = 0;
    try {
      for await (const chunk of plain) {
        size += chunk.length;
        if (size > entry.size) throw new ZipError('BAD_SIZE', `“${entry.name}” in this zip is larger than the zip says it is. Nothing was read from it.`);
        crc = crc32(chunk, crc);
        yield chunk;
      }
    } catch (err) {
      if (err instanceof ZipError) throw err;
      throw new ZipError('CORRUPT', `“${entry.name}” in this zip is damaged and cannot be unpacked.`);
    }
    if (size !== entry.size) throw new ZipError('BAD_SIZE', `“${entry.name}” in this zip is not the size the zip says it is.`);
    if (crc !== entry.crc) throw new ZipError('BAD_CRC', `“${entry.name}” in this zip is damaged (its checksum does not match).`);
  }

  /** An entry's whole contents, checked. `maxSize` guards memory. */
  async function read(entry, maxSize = maxEntrySize) {
    if (entry.size > maxSize) throw new ZipError('TOO_LARGE', `“${entry.name}” in this zip is too large (${megabytes(entry.size)}).`);
    const chunks = [];
    for await (const chunk of stream(entry)) chunks.push(chunk);
    return Buffer.concat(chunks);
  }

  return { entries, skipped, stream, read };
}

module.exports = {
  ZipError, createZipWriter, zipToBuffer, openZip, bufferSource, koreanText,
  crc32, tableCrc32, isPacked, toDosTime, fromDosTime, DEFAULT_LIMITS, SMALL_FILE,
};

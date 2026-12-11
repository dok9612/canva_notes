// Draws a QR code in the terminal, so that a phone can open an address without typing it.
//   node scripts/qr.js https://example.ts.net/
// Only what an address needs: plain bytes, at most 106 of them, in the five smallest sizes
// with the lowest error correction. These sizes need no split into blocks.
'use strict';

// How many bytes each size holds, and how many more it adds to correct errors.
const SIZES = [{ data: 19, extra: 7 }, { data: 34, extra: 10 }, { data: 55, extra: 15 }, { data: 80, extra: 20 }, { data: 108, extra: 26 }];
const MASKS = [
  (r, c) => (r + c) % 2, (r) => r % 2, (r, c) => c % 3, (r, c) => (r + c) % 3,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2, (r, c) => ((r * c) % 2) + ((r * c) % 3),
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2,
];

// Multiplication of bytes as QR codes define it.
function times(a, b) {
  let out = 0;
  for (; b; b >>= 1, a = (a << 1) ^ (a & 128 ? 0x11d : 0)) if (b & 1) out ^= a;
  return out;
}

// The bytes that let a scanner correct errors: the rest of a polynomial division.
function correction(data, count) {
  let divisor = [1];
  for (let i = 0, root = 1; i < count; i++, root = times(root, 2)) {
    divisor = [...divisor, 0].map((v, k) => v ^ (k ? times(divisor[k - 1], root) : 0));
  }
  const rest = [...data, ...Array(count).fill(0)];
  for (let i = 0; i < data.length; i++) {
    const lead = rest[i];
    divisor.forEach((v, k) => { rest[i + k] ^= times(v, lead); });
  }
  return rest.slice(data.length);
}

function codewords(bytes, { data, extra }) {
  const bits = `0100${bytes.length.toString(2).padStart(8, '0')}${[...bytes].map((b) => b.toString(2).padStart(8, '0')).join('')}0000`;
  const out = bits.match(/.{8}/g).map((b) => parseInt(b, 2));
  for (let i = 0; out.length < data; i++) out.push(i % 2 ? 17 : 236);
  return [...out, ...correction(out, extra)];
}

// The fixed parts (corner squares, dotted lines, small square), then the data around them.
function draw(words, size, mask) {
  const grid = Array.from({ length: size }, () => Array(size).fill(null));
  const square = (row, col, reach) => {
    for (let r = -reach; r <= reach; r++) {
      for (let c = -reach; c <= reach; c++) {
        const ring = Math.max(Math.abs(r), Math.abs(c));
        if (grid[row + r]?.[col + c] !== undefined) grid[row + r][col + c] = ring !== 2 - (reach === 2) && ring !== 4;
      }
    }
  };
  square(3, 3, 4); square(3, size - 4, 4); square(size - 4, 3, 4);
  if (size > 21) square(size - 7, size - 7, 2);
  for (let i = 8; i < size - 8; i++) grid[6][i] = grid[i][6] = i % 2 === 0;

  // Which mask was used, written twice, with its own error correction.
  let rest = (8 | mask) << 10;
  for (let bit = 14; bit >= 10; bit--) if (rest >> bit & 1) rest ^= 0x537 << (bit - 10);
  const format = ((8 | mask) << 10 | rest) ^ 0x5412;
  for (let i = 0; i < 15; i++) {
    const on = (format >> i & 1) === 1;
    grid[i < 6 ? i : i < 8 ? i + 1 : size - 15 + i][8] = on;
    grid[8][i < 8 ? size - 1 - i : i < 9 ? 7 : 14 - i] = on;
  }
  grid[size - 8][8] = true;

  // Two columns at a time from the right, up and down in turns, past the dotted line.
  let next = 0;
  for (let right = size - 1, up = true; right > 0; right -= 2, up = !up) {
    if (right === 6) right = 5;
    for (let i = 0; i < size; i++) {
      const r = up ? size - 1 - i : i;
      for (const c of [right, right - 1]) {
        if (grid[r][c] !== null) continue;
        const bit = (words[next >> 3] >> (7 - (next & 7)) & 1) === 1;
        grid[r][c] = bit !== (MASKS[mask](r, c) === 0);
        next++;
      }
    }
  }
  return grid;
}

// How hard a drawing is to scan: long runs, solid blocks, look-alikes of the corners, and
// too much of one colour all count against it.
function penalty(grid) {
  const size = grid.length;
  const lines = [...grid, ...grid.map((_, c) => grid.map((row) => row[c]))].map((l) => l.map(Number).join(''));
  let sum = 0;
  for (const line of lines) {
    for (const run of line.match(/0{5,}|1{5,}/g) || []) sum += run.length - 2;
    sum += 40 * ((line.match(/(?=00001011101|10111010000)/g) || []).length);
  }
  let dark = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      dark += grid[r][c];
      if (r && c && grid[r][c] === grid[r - 1][c] && grid[r][c] === grid[r][c - 1] && grid[r][c] === grid[r - 1][c - 1]) sum += 3;
    }
  }
  return sum + 10 * Math.floor(Math.abs(dark / size / size - 0.5) * 20);
}

function qr(text) {
  const bytes = Buffer.from(text, 'utf8');
  const version = SIZES.findIndex((s) => bytes.length + 2 <= s.data) + 1;
  if (!version) return null;
  const words = codewords(bytes, SIZES[version - 1]);
  return MASKS.map((_, mask) => draw(words, 17 + 4 * version, mask))
    .reduce((best, grid) => (penalty(grid) < penalty(best) ? grid : best));
}

// Two rows per line of text, in true black on white whatever the colours of the terminal.
function print(grid) {
  const edge = 4;
  const at = (r, c) => grid[r - edge]?.[c - edge] === true;
  const total = grid.length + 2 * edge;
  const lines = [];
  for (let r = 0; r < total; r += 2) {
    let line = '';
    for (let c = 0; c < total; c++) line += [' ', '▄', '▀', '█'][at(r, c) * 2 + at(r + 1, c)];
    lines.push(`    \x1b[38;5;16;48;5;231m${line}\x1b[0m`);
  }
  return `${lines.join('\n')}\n`;
}

const grid = process.argv[2] ? qr(process.argv[2]) : null;
if (grid) console.log(print(grid));

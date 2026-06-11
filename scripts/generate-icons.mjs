/**
 * Generates the four placeholder PNG icons the manifest references, so the
 * project builds out-of-the-box. Replace public/icons/*.png with real branding
 * whenever you like — this just produces a solid rounded-square mark.
 *
 *   node scripts/generate-icons.mjs
 */
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = resolve(__dirname, '..', 'public', 'icons');
const SIZES = [16, 32, 48, 128];

// Brand colors (matches the popup header / primary button).
const BG = [37, 99, 235]; // #2563eb
const FG = [255, 255, 255];

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function chunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodePng(size) {
  const radius = size * 0.22;
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter byte
    for (let x = 0; x < size; x++) {
      const inside = roundedRect(x, y, size, radius);
      // Draw a simple "W" glyph in the foreground color.
      const glyph = inside && isW(x, y, size);
      const [r, g, b] = glyph ? FG : BG;
      const a = inside ? 255 : 0;
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = r;
      raw[o + 1] = g;
      raw[o + 2] = b;
      raw[o + 3] = a;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function roundedRect(x, y, size, r) {
  const minX = r;
  const maxX = size - r;
  const minY = r;
  const maxY = size - r;
  if (x >= minX && x <= maxX) return y >= 0 && y < size;
  if (y >= minY && y <= maxY) return x >= 0 && x < size;
  const cx = x < minX ? minX : maxX;
  const cy = y < minY ? minY : maxY;
  return (x - cx) ** 2 + (y - cy) ** 2 <= r ** 2;
}

// Crude vector "W" so the icon reads as Workday-ish at a glance.
function isW(x, y, size) {
  const nx = x / size;
  const ny = y / size;
  if (ny < 0.3 || ny > 0.72) return false;
  const t = (ny - 0.3) / 0.42; // 0..1 down the strokes
  const stroke = 0.06;
  const legs = [0.2 + t * 0.12, 0.5 - t * 0.0, 0.8 - t * 0.12];
  return legs.some((cx) => Math.abs(nx - cx) < stroke);
}

mkdirSync(OUT_DIR, { recursive: true });
for (const size of SIZES) {
  writeFileSync(resolve(OUT_DIR, `icon-${size}.png`), encodePng(size));
  // eslint-disable-next-line no-console
  console.log(`✓ public/icons/icon-${size}.png`);
}

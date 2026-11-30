// SPDX-License-Identifier: Apache-2.0
// Draws the icons into assets/ (run once; the PNGs are committed): a "C" ring. The tray's are 32×32, green for
// Windows and Linux and black with alpha for macOS, where the menu bar tints a template image itself. icon.png is
// the app icon, 512×512, from which the packager makes each system's format. Smoothed edges.
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

function crc32(bytes) {
  let crc = ~0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** How much of the pixel at (x, y) the ring covers, 0..1, sampled 4×4. The ring scales with the image. */
function coverage(x, y, size) {
  const scale = size / 32;
  let hits = 0;
  for (let i = 0; i < 4; i++)
    for (let j = 0; j < 4; j++) {
      const dx = (x + (i + 0.5) / 4 - size / 2) / scale;
      const dy = (y + (j + 0.5) / 4 - size / 2) / scale;
      const r = Math.hypot(dx, dy);
      const angle = Math.abs(Math.atan2(dy, dx));
      if (r <= 14 && r >= 8 && angle > 0.75) hits++;
    }
  return hits / 16;
}

function png([red, green, blue], size = 32) {
  const rows = [];
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 4);
    for (let x = 0; x < size; x++)
      row.set([red, green, blue, Math.round(255 * coverage(x, y, size))], 1 + x * 4);
    rows.push(row);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8); // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const at = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
mkdirSync(at('assets'), { recursive: true });
writeFileSync(at('assets/tray.png'), png([22, 163, 74]));
writeFileSync(at('assets/trayTemplate.png'), png([0, 0, 0]));
writeFileSync(at('assets/icon.png'), png([22, 163, 74], 512));
console.log('wrote assets/tray.png, assets/trayTemplate.png and assets/icon.png');

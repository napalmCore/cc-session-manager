// Draws the app icons in src/web/public (FR-49). Run with: node scripts/make-icons.mjs
// Plain shapes drawn into pixels, so no image tools are needed.
import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

const BACKGROUND = [13, 17, 23];
const BAR = [230, 237, 243];
const DOT = [121, 192, 255];
const ATTENTION = [253, 186, 116];

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (bytes) => {
  let c = 0xffffffff;
  for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
};
const png = (size, pixels) => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  const rows = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y += 1) {
    pixels.copy(rows, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
};

// Coordinates are fractions of the icon. `inset` shrinks the drawing toward the centre, for the
// maskable icon's safe zone.
const shapeAt = (x, y, { rounded, inset }) => {
  if (rounded) {
    const r = 0.2;
    const cx = Math.min(Math.max(x, r), 1 - r);
    const cy = Math.min(Math.max(y, r), 1 - r);
    if ((x - cx) ** 2 + (y - cy) ** 2 > r * r) return null;
  }
  const u = (x - 0.5) / inset + 0.5;
  const v = (y - 0.5) / inset + 0.5;
  const rows = [0.3, 0.5, 0.7];
  for (const [index, row] of rows.entries()) {
    if (Math.abs(v - row) > 0.055) continue;
    // A status dot, then a bar; the first row's dot is the "needs you" colour.
    if ((u - 0.27) ** 2 + (v - row) ** 2 <= 0.055 ** 2) {
      return index === 0 ? ATTENTION : DOT;
    }
    const end = [0.78, 0.68, 0.73][index];
    if (u >= 0.38 && u <= end) {
      const capped = Math.min(Math.max(u, 0.38 + 0.04), end - 0.04);
      if ((u - capped) ** 2 + (v - row) ** 2 <= 0.04 ** 2) return BAR;
    }
  }
  return BACKGROUND;
};

const draw = (size, options) => {
  const pixels = Buffer.alloc(size * size * 4);
  const samples = 4;
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < samples; sy += 1) {
        for (let sx = 0; sx < samples; sx += 1) {
          const colour = shapeAt(
            (px + (sx + 0.5) / samples) / size,
            (py + (sy + 0.5) / samples) / size,
            options,
          );
          if (colour === null) continue;
          r += colour[0];
          g += colour[1];
          b += colour[2];
          a += 1;
        }
      }
      const offset = (py * size + px) * 4;
      if (a > 0) {
        pixels[offset] = Math.round(r / a);
        pixels[offset + 1] = Math.round(g / a);
        pixels[offset + 2] = Math.round(b / a);
      }
      pixels[offset + 3] = Math.round((a / samples ** 2) * 255);
    }
  }
  return png(size, pixels);
};

const out = new URL("../src/web/public/", import.meta.url);
writeFileSync(
  new URL("icon-192.png", out),
  draw(192, { rounded: true, inset: 1 }),
);
writeFileSync(
  new URL("icon-512.png", out),
  draw(512, { rounded: true, inset: 1 }),
);
writeFileSync(
  new URL("icon-maskable-512.png", out),
  draw(512, { rounded: false, inset: 0.75 }),
);

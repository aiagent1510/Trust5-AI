#!/usr/bin/env node
// Trust5 icon generator — the Freebuff edition mark.
//
// Draws one vector design (a white shield with the Trust5 green check and a
// small gold trust dot, on a rounded green tile) and rasterises it to every
// PNG size the manifest uses. No npm packages, no image tools: pure Node with
// zlib for the PNG stream. Run: node tools/make-icons.mjs
//
// The shapes are signed "inside" tests in a 0..1 square, sampled on a
// supersampled grid so edges come out anti-aliased at every size.

import { deflateSync } from "node:zlib";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// ----- PNG writer ----------------------------------------------------------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([
    sig,
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// ----- The design ----------------------------------------------------------

const hex = (s) => [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16)];

const BG_TOP = hex("#0e9c5c"); // Trust5 green, lighter at the top-left
const BG_BOTTOM = hex("#06603a"); // deep Trust5 green
const SHIELD = hex("#ffffff");
const CHECK = hex("#087c46"); // brand green
const GOLD = hex("#e8b23a"); // trust dot

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const smooth = (edge0, edge1, x) => {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
};

// Rounded square tile: 1 inside, 0 outside.
function tile(x, y) {
  const r = 0.225;
  const dx = Math.abs(x - 0.5) - (0.5 - r);
  const dy = Math.abs(y - 0.5) - (0.5 - r);
  const ox = Math.max(dx, 0);
  const oy = Math.max(dy, 0);
  const d = Math.hypot(ox, oy) + Math.min(Math.max(dx, dy), 0) - r;
  return 1 - smooth(-0.004, 0.004, d);
}

// Shield: rounded shoulders at the top, straight sides, curved taper to a point.
const SHIELD_TOP = 0.185;
const SHIELD_BOTTOM = 0.845;
const SHIELD_W = 0.275;
const SHIELD_R = 0.075;
function shield(x, y) {
  const cx = 0.5;
  const ax = Math.abs(x - cx);
  if (y < SHIELD_TOP || y > SHIELD_BOTTOM) return 0;
  const t = (y - SHIELD_TOP) / (SHIELD_BOTTOM - SHIELD_TOP);
  // Sides stay straight until 40% down, then close in a quarter-ellipse to the point.
  let half = SHIELD_W;
  if (t > 0.4) {
    const u = (t - 0.4) / 0.6;
    half = SHIELD_W * Math.sqrt(Math.max(0, 1 - u * u));
  }
  if (ax > half) return 0;
  // Round the two top corners.
  if (y < SHIELD_TOP + SHIELD_R && ax > SHIELD_W - SHIELD_R) {
    const rx = ax - (SHIELD_W - SHIELD_R);
    const ry = y - (SHIELD_TOP + SHIELD_R);
    if (rx * rx + ry * ry > SHIELD_R * SHIELD_R) return 0;
  }
  return 1;
}

// Distance from a point to a line segment.
function segDist(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const t = clamp(((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy), 0, 1);
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

// The green check inside the shield: two strokes with round ends.
const CHECK_W = 0.052;
function check(x, y) {
  const d = Math.min(
    segDist(x, y, 0.355, 0.505, 0.455, 0.605),
    segDist(x, y, 0.455, 0.605, 0.655, 0.385),
  );
  return 1 - smooth(CHECK_W - 0.004, CHECK_W + 0.004, d);
}

// Small gold trust dot near the top-right of the shield.
const DOT_X = 0.795;
const DOT_Y = 0.2;
const DOT_R = 0.058;
function dot(x, y) {
  const d = Math.hypot(x - DOT_X, y - DOT_Y);
  return 1 - smooth(DOT_R - 0.004, DOT_R + 0.004, d);
}

function blend(dst, rgb, a) {
  if (a <= 0) return;
  const inv = 1 - a;
  dst[0] = rgb[0] * a + dst[0] * inv;
  dst[1] = rgb[1] * a + dst[1] * inv;
  dst[2] = rgb[2] * a + dst[2] * inv;
  dst[3] = 1 * a + dst[3] * inv;
}

function sample(x, y) {
  const out = [0, 0, 0, 0];
  const t = tile(x, y);
  if (t > 0) {
    // Diagonal gradient across the tile, with a soft top-left sheen.
    const g = clamp((x + y) / 2, 0, 1);
    const col = [
      BG_TOP[0] * (1 - g) + BG_BOTTOM[0] * g,
      BG_TOP[1] * (1 - g) + BG_BOTTOM[1] * g,
      BG_TOP[2] * (1 - g) + BG_BOTTOM[2] * g,
    ];
    const sheen = Math.max(0, 0.16 - Math.hypot(x - 0.22, y - 0.16) * 0.35);
    col[0] += (255 - col[0]) * sheen;
    col[1] += (255 - col[1]) * sheen;
    col[2] += (255 - col[2]) * sheen;
    blend(out, col, t);
  }
  const s = shield(x, y);
  if (s > 0) blend(out, SHIELD, s);
  const c = check(x, y) * (s > 0 ? 1 : 0);
  if (c > 0) blend(out, CHECK, c);
  const d = dot(x, y);
  if (d > 0) blend(out, GOLD, d * t);
  return out;
}

function render(size) {
  const ss = size <= 32 ? 8 : size <= 64 ? 6 : 4; // supersample grid per axis
  const buf = Buffer.alloc(size * size * 4);
  const n = ss * ss;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const x = (px + (sx + 0.5) / ss) / size;
          const y = (py + (sy + 0.5) / ss) / size;
          const c = sample(x, y);
          r += c[0] * c[3];
          g += c[1] * c[3];
          b += c[2] * c[3];
          a += c[3];
        }
      }
      const i = (py * size + px) * 4;
      if (a > 0) {
        buf[i] = Math.round(clamp(r / a, 0, 255));
        buf[i + 1] = Math.round(clamp(g / a, 0, 255));
        buf[i + 2] = Math.round(clamp(b / a, 0, 255));
      }
      buf[i + 3] = Math.round(clamp((a / n) * 255, 0, 255));
    }
  }
  return encodePng(size, size, buf);
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "icons");
mkdirSync(outDir, { recursive: true });
for (const size of [16, 32, 48, 128, 256]) {
  const path = join(outDir, `icon${size}.png`);
  const png = render(size);
  writeFileSync(path, png);
  console.log(`icons/icon${size}.png  ${png.length} bytes`);
}

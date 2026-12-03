#!/usr/bin/env node
/**
 * Generates crisp anti-aliased PNG icons (16, 32, 48, 128) for UltraQuota
 * using pure Node.js + zlib (zero external dependencies).
 * Motif: Precision Swiss gauge ring — pure white plate, ink ring, cobalt (#1d5fbf) 270-deg arc & indicator dot.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "extension/assets/icons");
fs.mkdirSync(outDir, { recursive: true });

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const body = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(size, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function samplePixel(nx, ny) {
  // Rounded square badge in [-1, 1] x [-1, 1]
  const rx = Math.abs(nx) - 0.62;
  const ry = Math.abs(ny) - 0.62;
  const dRound = Math.hypot(Math.max(rx, 0), Math.max(ry, 0)) + Math.min(Math.max(rx, ry), 0) - 0.34;
  if (dRound > 0) return [0, 0, 0, 0];

  // Dark obsidian plate (#141414) so icon reads crisply on both light and dark Chrome toolbars
  let col = [20, 20, 20, 255];

  // Subtle inner plate border
  if (dRound > -0.055) {
    col = [42, 46, 54, 255];
  }

  const r = Math.hypot(nx, ny);
  const angle = Math.atan2(ny, nx); // -PI..PI

  // Precision gauge track ring (radius 0.42..0.60)
  const inRing = r >= 0.40 && r <= 0.60;
  if (inRing) {
    // 270-degree active arc from -135deg (-2.356) clockwise to +135deg (+2.356), gap at bottom
    const deg = (angle * 180) / Math.PI; // 0=right, 90=down, -90=up
    // Gap centered at bottom (60..120 deg)
    const inGap = deg > 55 && deg < 125;
    if (!inGap) {
      // Active cobalt arc from left-bottom (125deg) clockwise around top to +15deg
      const isCobalt = deg >= 125 || deg <= 18;
      col = isCobalt ? [47, 129, 247, 255] : [64, 70, 82, 255];
    }
  }

  // Crisp precision needle / dial dot at center + tip toward 18 deg
  if (r <= 0.14) {
    col = [248, 250, 252, 255];
  } else {
    // Line segment from (0,0) to (0.48*cos(18deg), 0.48*sin(18deg))
    const tx = Math.cos((18 * Math.PI) / 180) * 0.44;
    const ty = Math.sin((18 * Math.PI) / 180) * 0.44;
    const l2 = tx * tx + ty * ty;
    const t = Math.max(0, Math.min(1, (nx * tx + ny * ty) / l2));
    const px = t * tx;
    const py = t * ty;
    if (Math.hypot(nx - px, ny - py) <= 0.068) {
      col = [248, 250, 252, 255];
    }
  }

  return col;
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const ss = 4; // 4x4 supersampling for crisp anti-aliased edges
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < ss; sy += 1) {
        for (let sx = 0; sx < ss; sx += 1) {
          const nx = ((x + (sx + 0.5) / ss) / size) * 2 - 1;
          const ny = ((y + (sy + 0.5) / ss) / size) * 2 - 1;
          const [pr, pg, pb, pa] = samplePixel(nx, ny);
          r += pr * (pa / 255);
          g += pg * (pa / 255);
          b += pb * (pa / 255);
          a += pa;
        }
      }
      const samples = ss * ss;
      const outA = Math.round(a / samples);
      const idx = (y * size + x) * 4;
      if (outA > 0) {
        const norm = a / 255;
        rgba[idx] = Math.min(255, Math.round(r / norm));
        rgba[idx + 1] = Math.min(255, Math.round(g / norm));
        rgba[idx + 2] = Math.min(255, Math.round(b / norm));
        rgba[idx + 3] = outA;
      }
    }
  }
  return encodePng(size, rgba);
}

for (const size of [16, 32, 48, 128]) {
  const buf = renderIcon(size);
  const target = path.join(outDir, `icon${size}.png`);
  fs.writeFileSync(target, buf);
  console.log(`generated ${path.relative(root, target)} (${buf.length} bytes)`);
}

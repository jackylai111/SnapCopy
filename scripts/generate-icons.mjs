import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const SIZES = [16, 32, 48, 128];
const OUT_DIR = path.resolve('assets/icons');
const SUPERSAMPLE = 4; // 4x4 subpixel supersampling for razor-sharp edges

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0;
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function sdRoundedRect(px, py, x, y, w, h, r) {
  const cx = x + w * 0.5;
  const cy = y + h * 0.5;
  const dx = Math.abs(px - cx) - (w * 0.5 - r);
  const dy = Math.abs(py - cy) - (h * 0.5 - r);
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
}

function sdSegment(px, py, ax, ay, bx, by, radius) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const denom = bax * bax + bay * bay || 1;
  const h = clamp01((pax * bax + pay * bay) / denom);
  return Math.hypot(pax - bax * h, pay - bay * h) - radius;
}

function sdQuarterArc(px, py, cx, cy, arcR, sx, sy, halfStroke) {
  // sx, sy indicate quadrant direction pointing outward from arc center toward the bracket arms
  const rx = (px - cx) * sx;
  const ry = (py - cy) * sy;
  if (rx >= 0 && ry >= 0) {
    return Math.abs(Math.hypot(rx, ry) - arcR) - halfStroke;
  }
  const d1 = Math.hypot(rx - arcR, ry);
  const d2 = Math.hypot(rx, ry - arcR);
  return Math.min(d1, d2) - halfStroke;
}

function sdBracketCorner(px, py, cornerX, cornerY, sx, sy, armLen, arcR, halfStroke) {
  // sx, sy are +1 if arms extend right/down, -1 if left/up
  const arcCx = cornerX + sx * arcR;
  const arcCy = cornerY + sy * arcR;
  const dArc = sdQuarterArc(px, py, arcCx, arcCy, arcR, -sx, -sy, halfStroke);
  const dH = sdSegment(px, py, arcCx, cornerY, cornerX + sx * armLen, cornerY, halfStroke);
  const dV = sdSegment(px, py, cornerX, arcCy, cornerX, cornerY + sy * armLen, halfStroke);
  return Math.min(dArc, dH, dV);
}

function sdBrackets(px, py, inset, strokeWidth, armLen, arcR) {
  const half = strokeWidth * 0.5;
  const c0 = inset + half;
  const c1 = 128 - inset - half;
  const dTL = sdBracketCorner(px, py, c0, c0, 1, 1, armLen, arcR, half);
  const dTR = sdBracketCorner(px, py, c1, c0, -1, 1, armLen, arcR, half);
  const dBR = sdBracketCorner(px, py, c1, c1, -1, -1, armLen, arcR, half);
  const dBL = sdBracketCorner(px, py, c0, c1, 1, -1, armLen, arcR, half);
  return Math.min(dTL, dTR, dBR, dBL);
}

function composite(dst, srcR, srcG, srcB, srcA) {
  if (srcA <= 0) return;
  const da = dst[3];
  const outA = srcA + da * (1 - srcA);
  if (outA <= 0) return;
  dst[0] = (srcR * srcA + dst[0] * da * (1 - srcA)) / outA;
  dst[1] = (srcG * srcA + dst[1] * da * (1 - srcA)) / outA;
  dst[2] = (srcB * srcA + dst[2] * da * (1 - srcA)) / outA;
  dst[3] = outA;
}

function sampleBackground(x, y, dst) {
  // Diagonal 3-stop gradient: #1e3a8a -> #0369a1 -> #0d9488
  const t = clamp01(((x - 4) + (y - 4)) / 240);
  let r, g, b;
  if (t < 0.52) {
    const k = t / 0.52;
    r = lerp(30, 3, k);
    g = lerp(58, 105, k);
    b = lerp(138, 161, k);
  } else {
    const k = (t - 0.52) / 0.48;
    r = lerp(3, 13, k);
    g = lerp(105, 148, k);
    b = lerp(161, 136, k);
  }
  composite(dst, r, g, b, 1);

  // Luminous top-left cyan sheen (#38bdf8 @ 0.34 -> 0)
  const sx = (x - (4 + 120 * 0.22)) / (120 * 0.65);
  const sy = (y - (4 + 120 * 0.18)) / (120 * 0.65);
  const sDist = Math.hypot(sx, sy);
  if (sDist < 1) {
    composite(dst, 56, 189, 248, 0.34 * (1 - sDist));
  }

  // Crisp 2px inner rim highlight (x=5..123, y=5..123, rx=27, stroke=2)
  const rimOuter = sdRoundedRect(x, y, 4, 4, 120, 120, 28);
  const rimInner = sdRoundedRect(x, y, 6, 6, 116, 116, 26);
  if (rimOuter <= 0 && rimInner > 0) {
    composite(dst, 255, 255, 255, 0.22);
  }
}

function sampleIcon(x, y, isSmall) {
  const dst = [0, 0, 0, 0];

  const bgDist = sdRoundedRect(x, y, 4, 4, 120, 120, 28);
  if (bgDist > 0) return dst;

  sampleBackground(x, y, dst);

  // Viewfinder brackets (optical adjustment for 16x16)
  const inset = isSmall ? 20 : 24;
  const stroke = isSmall ? 12 : 10;
  const armLen = isSmall ? 22 : 20;
  const arcR = 8;

  // Soft drop shadow beneath brackets
  const shadowDist = sdBrackets(x, y - 3, inset, stroke, armLen, arcR);
  if (shadowDist < 5) {
    const falloff = clamp01(1 - Math.max(0, shadowDist) / 5);
    composite(dst, 7, 24, 48, 0.28 * falloff * falloff);
  }

  // Crisp white brackets
  if (sdBrackets(x, y, inset, stroke, armLen, arcR) <= 0) {
    composite(dst, 255, 255, 255, 1);
  }

  if (isSmall) {
    // Optical 16x16 layout: 2 bold high-contrast bars + bright highlight & caret
    const pillDist = sdRoundedRect(x, y, 36, 38, 56, 24, 7);
    if (pillDist <= 0) {
      composite(dst, 56, 189, 248, 0.42);
      if (pillDist > -2) {
        composite(dst, 125, 211, 252, 0.9);
      }
    }
    if (sdRoundedRect(x, y, 42, 45, 38, 10, 5) <= 0) {
      composite(dst, 255, 255, 255, 1);
    }
    if (sdRoundedRect(x, y, 83, 42, 4.5, 16, 2.25) <= 0) {
      composite(dst, 224, 242, 254, 1);
    }
    if (sdRoundedRect(x, y, 42, 72, 36, 10, 5) <= 0) {
      composite(dst, 94, 234, 212, 1);
    }
  } else {
    // Standard layout: selection highlight pill + caret + 3 crisp text bars
    const pillDist = sdRoundedRect(x, y, 36, 40, 56, 20, 6);
    if (pillDist <= 0) {
      composite(dst, 56, 189, 248, 0.38);
      if (pillDist > -1.5) {
        composite(dst, 125, 211, 252, 1);
      }
    }
    if (sdRoundedRect(x, y, 42, 46, 38, 8, 4) <= 0) {
      composite(dst, 255, 255, 255, 1);
    }
    if (sdRoundedRect(x, y, 84, 43, 3.5, 14, 1.75) <= 0) {
      composite(dst, 224, 242, 254, 1);
    }
    if (sdRoundedRect(x, y, 42, 67, 44, 8, 4) <= 0) {
      composite(dst, 255, 255, 255, 1);
    }
    if (sdRoundedRect(x, y, 42, 83, 28, 8, 4) <= 0) {
      composite(dst, 94, 234, 212, 1);
    }
  }

  return dst;
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const scale = 128 / size;
  const invSamples = 1 / (SUPERSAMPLE * SUPERSAMPLE);
  const isSmall = size <= 16;

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = 0;

      for (let sy = 0; sy < SUPERSAMPLE; sy++) {
        const y = (py + (sy + 0.5) / SUPERSAMPLE) * scale;
        for (let sx = 0; sx < SUPERSAMPLE; sx++) {
          const x = (px + (sx + 0.5) / SUPERSAMPLE) * scale;
          const [r, g, b, a] = sampleIcon(x, y, isSmall);
          accR += r * a;
          accG += g * a;
          accB += b * a;
          accA += a;
        }
      }

      const outA = accA * invSamples;
      const idx = (py * size + px) * 4;
      if (outA > 0) {
        rgba[idx] = Math.round(accR / accA);
        rgba[idx + 1] = Math.round(accG / accA);
        rgba[idx + 2] = Math.round(accB / accA);
        rgba[idx + 3] = Math.round(outA * 255);
      }
    }
  }

  return encodePng(size, size, rgba);
}

fs.mkdirSync(OUT_DIR, { recursive: true });
for (const size of SIZES) {
  const png = renderIcon(size);
  const outPath = path.join(OUT_DIR, `icon-${size}.png`);
  fs.writeFileSync(outPath, png);
  console.log(`Generated ${outPath} (${png.length} bytes)`);
}

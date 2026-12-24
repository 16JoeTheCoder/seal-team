import * as THREE from 'three';
import type { PBRMaterialSet, TextureRegistry } from './types';

// ============================================================================
// Procedural ground PBR texture sets (1024x1024, seamless, deterministic)
//   - asphalt_cracked : sun-baked dusty asphalt, aggregate, hairline cracks,
//                       tar patch repairs, faded lane paint, sand drifts
//   - desert_sand     : wind ripples, fine grain, pebbles, warm hue shifts
//   - courtyard_stone : irregular flagstones, sandy grout, worn footpaths,
//                       chipped edges, occasional weed tufts
// ============================================================================

const TILE_SIZE = 1024;
const TAU = Math.PI * 2;

interface PixelBuffers {
  size: number;
  color: Uint8ClampedArray;
  height: Float32Array;
  rough: Float32Array;
}

interface VoronoiResult {
  f1: number;
  f2: number;
  edge: number;
  cellX: number;
  cellY: number;
  rnd: number;
}

interface BlobOptions {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  rot: number;
  color: [number, number, number];
  alpha: number;
  heightDelta: number;
  rough?: number;
  roughBlend?: number;
  seed: number;
  irregular?: number;
}

// ---------------------------------------------------------------------------
// Math / PRNG helpers
// ---------------------------------------------------------------------------

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function wrapInt(v: number, size: number): number {
  return ((v % size) + size) % size;
}

function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(ix: number, iy: number, seed: number): number {
  let h =
    Math.imul(ix | 0, 0x27d4eb2d) ^
    Math.imul(iy | 0, 0x165667b1) ^
    Math.imul(seed | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

// Periodic value noise: lattice wraps at `period` (integer).
function valueNoise(x: number, y: number, period: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const x0 = wrapInt(ix, period);
  const x1 = (x0 + 1) % period;
  const y0 = wrapInt(iy, period);
  const y1 = (y0 + 1) % period;
  const a = hash2(x0, y0, seed);
  const b = hash2(x1, y0, seed);
  const c = hash2(x0, y1, seed);
  const d = hash2(x1, y1, seed);
  return lerp(lerp(a, b, ux), lerp(c, d, ux), uy);
}

// Tileable fractal noise over [0,1)^2, base period in lattice cells (power of 2).
function fbm(
  u: number,
  v: number,
  basePeriod: number,
  octaves: number,
  seed: number,
  gain = 0.5,
): number {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let p = basePeriod;
  for (let o = 0; o < octaves; o++) {
    sum += amp * valueNoise(u * p, v * p, p, seed + o * 131);
    norm += amp;
    amp *= gain;
    p *= 2;
  }
  return sum / norm;
}

// Tileable jittered-grid Voronoi (3x3 neighborhood). Distances in cell units.
function periodicVoronoi(
  u: number,
  v: number,
  nx: number,
  ny: number,
  seed: number,
  jitter: number,
): VoronoiResult {
  const gx = u * nx;
  const gy = v * ny;
  const ix = Math.floor(gx);
  const iy = Math.floor(gy);
  let f1 = 1e9;
  let f2 = 1e9;
  let bestX = 0;
  let bestY = 0;
  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      const cx = ix + ox;
      const cy = iy + oy;
      const wx = wrapInt(cx, nx);
      const wy = wrapInt(cy, ny);
      const jx = 0.5 + jitter * (hash2(wx, wy, seed) - 0.5);
      const jy = 0.5 + jitter * (hash2(wx, wy, seed + 977) - 0.5);
      const dx = cx + jx - gx;
      const dy = cy + jy - gy;
      const d2 = dx * dx + dy * dy;
      if (d2 < f1) {
        f2 = f1;
        f1 = d2;
        bestX = wx;
        bestY = wy;
      } else if (d2 < f2) {
        f2 = d2;
      }
    }
  }
  const d1 = Math.sqrt(f1);
  const d2v = Math.sqrt(f2);
  return {
    f1: d1,
    f2: d2v,
    edge: d2v - d1,
    cellX: bestX,
    cellY: bestY,
    rnd: hash2(bestX, bestY, seed + 3137),
  };
}

// ---------------------------------------------------------------------------
// Buffer creation + stamping helpers
// ---------------------------------------------------------------------------

function createBuffers(): PixelBuffers {
  const size = TILE_SIZE;
  return {
    size,
    color: new Uint8ClampedArray(size * size * 4),
    height: new Float32Array(size * size),
    rough: new Float32Array(size * size),
  };
}

// Stamps an irregular softly-edged elliptical blob with wrap-around blending.
function stampBlob(buf: PixelBuffers, o: BlobOptions): void {
  const S = buf.size;
  const p0x = Math.floor(o.cx);
  const p0y = Math.floor(o.cy);
  const reach = Math.ceil(Math.max(o.rx, o.ry)) + 2;
  const cosR = Math.cos(o.rot);
  const sinR = Math.sin(o.rot);
  const irregular = o.irregular ?? 0.24;
  const roughBlend = o.roughBlend ?? 0;
  const roughTarget = o.rough ?? 0;
  const [cr, cg, cb] = o.color;

  for (let oy = -reach; oy <= reach; oy++) {
    for (let ox = -reach; ox <= reach; ox++) {
      const dx = p0x + ox + 0.5 - o.cx;
      const dy = p0y + oy + 0.5 - o.cy;
      const lx = dx * cosR + dy * sinR;
      const ly = -dx * sinR + dy * cosR;
      const q = Math.sqrt((lx * lx) / (o.rx * o.rx) + (ly * ly) / (o.ry * o.ry));
      if (q > 1.45) continue;

      const px = wrapInt(p0x + ox, S);
      const py = wrapInt(p0y + oy, S);
      const boundary = 1 + irregular * (hash2(px, py, o.seed) - 0.5);
      if (q >= boundary) continue;
      const cov = o.alpha * (1 - smoothstep(boundary - 0.28, boundary, q));
      if (cov <= 0.001) continue;

      const idx = py * S + px;
      const ci = idx * 4;
      const shade = clamp(1 - 0.14 * (ly / o.ry), 0.82, 1.14);
      buf.color[ci] = lerp(buf.color[ci], cr * shade, cov);
      buf.color[ci + 1] = lerp(buf.color[ci + 1], cg * shade, cov);
      buf.color[ci + 2] = lerp(buf.color[ci + 2], cb * shade, cov);
      buf.color[ci + 3] = 255;
      buf.height[idx] += o.heightDelta * cov;
      if (roughBlend > 0) {
        buf.rough[idx] = lerp(buf.rough[idx], roughTarget, cov * roughBlend);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 1) asphalt_cracked
// ---------------------------------------------------------------------------

function generateAsphalt(): PixelBuffers {
  const buf = createBuffers();
  const S = buf.size;
  const { color, height, rough } = buf;

  interface TarPatch {
    cx: number;
    cy: number;
    hx: number;
    hy: number;
    cos: number;
    sin: number;
  }
  const rng = createRng(0xa5fa17);
  const patches: TarPatch[] = [];
  for (let i = 0; i < 5; i++) {
    const cx = rng();
    const cy = rng();
    const hx = 0.055 + rng() * 0.11;
    const hy = 0.035 + rng() * 0.07;
    const rot = rng() * Math.PI;
    patches.push({ cx, cy, hx, hy, cos: Math.cos(rot), sin: Math.sin(rot) });
  }

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const u = (x + 0.5) / S;
      const v = (y + 0.5) / S;

      const low = fbm(u, v, 3, 4, 101);
      const mid = fbm(u, v, 10, 3, 202);
      const fine = fbm(u, v, 120, 2, 303);
      const micro = valueNoise(u * 256, v * 256, 256, 304);
      const grain = hash2(x, y, 404);
      const agg = hash2(x >> 1, y >> 1, 505);

      // Base dusty, sun-baked asphalt
      let r = 77 + (low - 0.5) * 20 + (mid - 0.5) * 14 + (fine - 0.5) * 9;
      let g = 73 + (low - 0.5) * 18 + (mid - 0.5) * 13 + (fine - 0.5) * 8;
      let b = 66 + (low - 0.5) * 16 + (mid - 0.5) * 11 + (fine - 0.5) * 7;
      r += (grain - 0.5) * 10;
      g += (grain - 0.5) * 9;
      b += (grain - 0.5) * 8;
      r += (micro - 0.5) * 7;
      g += (micro - 0.5) * 6;
      b += (micro - 0.5) * 6;

      // Aggregate grit
      let h =
        0.5 +
        (low - 0.5) * 0.05 +
        (mid - 0.5) * 0.045 +
        (fine - 0.5) * 0.05 +
        (grain - 0.5) * 0.055 +
        (micro - 0.5) * 0.03;
      if (agg > 0.87) {
        const t = (agg - 0.87) / 0.13;
        const k = t * 0.55;
        r = lerp(r, 132 + 22 * mid, k);
        g = lerp(g, 126 + 20 * mid, k);
        b = lerp(b, 116 + 16 * mid, k);
        h += t * 0.07;
      } else if (agg < 0.09) {
        const t = 1 - agg / 0.09;
        const k = t * 0.5;
        r = lerp(r, 48, k);
        g = lerp(g, 46, k);
        b = lerp(b, 43, k);
        h -= t * 0.035;
      }

      let ro = 0.86 + (low - 0.5) * 0.07 + (fine - 0.5) * 0.09 + (micro - 0.5) * 0.05;

      // Tar patch repairs
      let tar = 0;
      const patchWarp = (fbm(u, v, 12, 2, 711) - 0.5) * 0.35;
      for (const p of patches) {
        let dx = u - p.cx;
        dx -= Math.round(dx);
        let dy = v - p.cy;
        dy -= Math.round(dy);
        const lx = dx * p.cos + dy * p.sin;
        const ly = -dx * p.sin + dy * p.cos;
        const box = Math.max(Math.abs(lx) / p.hx, Math.abs(ly) / p.hy);
        const t = 1 - smoothstep(0.86, 1.02, box + patchWarp);
        if (t > tar) tar = t;
      }
      if (tar > 0.001) {
        r = lerp(r, 43 + (mid - 0.5) * 8, tar);
        g = lerp(g, 42 + (mid - 0.5) * 7, tar);
        b = lerp(b, 40 + (mid - 0.5) * 6, tar);
        h = lerp(h, 0.548 + (mid - 0.5) * 0.018 + (fine - 0.5) * 0.008, tar);
        ro = lerp(ro, 0.46 + (mid - 0.5) * 0.12, tar);
      }

      // Faded dashed lane paint fragments
      const dashFrac = (u * 3) % 1;
      const dash =
        smoothstep(0.0, 0.035, dashFrac) * (1 - smoothstep(0.55, 0.6, dashFrac));
      const vStrip = Math.abs(v - 0.52);
      const halfW = 0.024;
      const edgeWarp = (fbm(u, v, 36, 2, 909) - 0.5) * 0.014;
      const strip = 1 - smoothstep(halfW * 0.82 + edgeWarp, halfW + edgeWarp, vStrip);
      const paintWear = fbm(u, v, 30, 3, 910);
      const paint = strip * dash * smoothstep(0.36, 0.6, paintWear) * 0.82;
      if (paint > 0.001) {
        r = lerp(r, 214 + (mid - 0.5) * 16, paint);
        g = lerp(g, 206 + (mid - 0.5) * 14, paint);
        b = lerp(b, 184 + (mid - 0.5) * 16, paint);
        h += paint * 0.018;
        ro = lerp(ro, 0.7 + (paintWear - 0.5) * 0.12, paint * 0.75);
      }

      // Hairline crack network (two scales)
      const vor = periodicVoronoi(u, v, 5, 5, 707, 0.92);
      const cWarp = (fbm(u, v, 22, 2, 708) - 0.5) * 0.05;
      const crackMain = 1 - smoothstep(0.008, 0.05, vor.edge + cWarp);
      const vor2 = periodicVoronoi(u + 0.13, v + 0.37, 13, 13, 808, 0.95);
      const cWarp2 = (fbm(u, v, 40, 2, 809) - 0.5) * 0.06;
      const crackMask = smoothstep(0.38, 0.66, fbm(u, v, 6, 2, 810));
      const crack2 =
        (1 - smoothstep(0.01, 0.045, vor2.edge + cWarp2)) * crackMask * 0.55;
      const crack = Math.min(1, Math.max(crackMain, crack2));
      if (crack > 0.001) {
        r = lerp(r, 27, crack * 0.88);
        g = lerp(g, 25, crack * 0.88);
        b = lerp(b, 23, crack * 0.88);
        h -= crack * 0.52;
        ro = Math.min(1, ro + crack * 0.08);
      }

      // Windblown sand drifts (softly cover cracks)
      const driftField = fbm(u, v, 4, 4, 606);
      const driftNoise = fbm(u, v, 14, 2, 607);
      const drift = smoothstep(0.54, 0.74, driftField * 0.78 + driftNoise * 0.22);
      if (drift > 0.001) {
        r = lerp(r, 176 + (mid - 0.5) * 18, drift * 0.85);
        g = lerp(g, 147 + (mid - 0.5) * 16, drift * 0.85);
        b = lerp(b, 106 + (mid - 0.5) * 14, drift * 0.85);
        h = lerp(h, 0.565 + (fine - 0.5) * 0.05 + (driftField - 0.5) * 0.04, drift * 0.85);
        const sandRipple = Math.sin(
          TAU * (u * 22 + v * 5 + fbm(u, v, 5, 2, 611) * 0.7),
        );
        h += sandRipple * 0.012 * drift;
        ro = lerp(ro, 0.94 + (fine - 0.5) * 0.04, drift * 0.85);
      }

      const pi = y * S + x;
      const ci = pi * 4;
      color[ci] = r;
      color[ci + 1] = g;
      color[ci + 2] = b;
      color[ci + 3] = 255;
      height[pi] = clamp(h, 0, 1);
      rough[pi] = clamp(ro, 0.04, 1);
    }
  }
  return buf;
}

// ---------------------------------------------------------------------------
// 2) desert_sand
// ---------------------------------------------------------------------------

function generateDesertSand(): PixelBuffers {
  const buf = createBuffers();
  const S = buf.size;
  const { color, height, rough } = buf;

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const u = (x + 0.5) / S;
      const v = (y + 0.5) / S;

      const dunes = fbm(u, v, 3, 4, 121);
      const hue = fbm(u, v, 5, 3, 122);
      const mid = fbm(u, v, 14, 3, 123);
      const fine = fbm(u, v, 110, 2, 124);
      const grain = hash2(x, y, 125);
      const micro = hash2(x >> 1, y >> 1, 126);

      // Wind ripples: warped directional waves, integer frequencies for tiling
      const warp = (fbm(u, v, 4, 3, 127) - 0.5) * 1.35 + (mid - 0.5) * 0.3 + (hue - 0.5) * 0.5;
      const ampMod = 0.45 + 0.55 * dunes;
      const phaseA = TAU * (u * 17 + v * 5 + warp);
      const rippleA = Math.pow(0.5 + 0.5 * Math.sin(phaseA), 1.7) - 0.5;
      const phaseB = TAU * (u * 31 - v * 9 + warp * 1.65 + 0.35 * (fbm(u, v, 7, 2, 129) - 0.5));
      const rippleB = 0.5 * Math.sin(phaseB);
      const ripple = (rippleA * 0.75 + rippleB * 0.25) * ampMod;

      // Warm sand palette with subtle hue shifts
      let r = 211 + (dunes - 0.5) * 34 + (hue - 0.5) * 20;
      let g = 174 + (dunes - 0.5) * 30 + (hue - 0.5) * 12;
      let b = 118 + (dunes - 0.5) * 24 + (hue - 0.5) * 8;
      r += ripple * 26;
      g += ripple * 19;
      b += ripple * 10;
      r += (mid - 0.5) * 14;
      g += (mid - 0.5) * 12;
      b += (mid - 0.5) * 10;
      r += (fine - 0.5) * 8;
      g += (fine - 0.5) * 7;
      b += (fine - 0.5) * 6;
      const gr = (grain - 0.5) * 14 + (micro - 0.5) * 8;
      r += gr;
      g += gr * 0.9;
      b += gr * 0.8;
      if (micro > 0.96) {
        const k = ((micro - 0.96) / 0.04) * 0.45;
        r = lerp(r, 120, k);
        g = lerp(g, 100, k);
        b = lerp(b, 78, k);
      }

      const h =
        0.5 +
        ripple * 0.14 +
        (dunes - 0.5) * 0.12 +
        (mid - 0.5) * 0.055 +
        (fine - 0.5) * 0.03 +
        (grain - 0.5) * 0.05 +
        (micro - 0.5) * 0.03;

      const ro =
        0.9 +
        (mid - 0.5) * 0.07 +
        (fine - 0.5) * 0.07 -
        ripple * 0.06 +
        (grain - 0.5) * 0.05;

      const pi = y * S + x;
      const ci = pi * 4;
      color[ci] = r;
      color[ci + 1] = g;
      color[ci + 2] = b;
      color[ci + 3] = 255;
      height[pi] = clamp(h, 0, 1);
      rough[pi] = clamp(ro, 0.04, 1);
    }
  }

  // Scattered pebbles
  const rng = createRng(0x5a4d);
  const palette: Array<[number, number, number]> = [
    [203, 188, 160],
    [108, 94, 78],
    [156, 116, 86],
    [150, 145, 136],
    [187, 160, 126],
    [84, 76, 68],
  ];
  for (let i = 0; i < 90; i++) {
    const cx = rng() * S;
    const cy = rng() * S;
    const big = rng() < 0.12;
    const rx = big ? 5 + rng() * 5 : 1.8 + rng() * 3.8;
    const ry = rx * (0.65 + rng() * 0.45);
    const rot = rng() * Math.PI;
    const col = palette[Math.floor(rng() * palette.length) % palette.length];
    // Small contact shadow
    stampBlob(buf, {
      cx: cx + rx * 0.28,
      cy: cy + ry * 0.32,
      rx: rx * 1.15,
      ry: ry * 1.1,
      rot,
      color: [118, 96, 70],
      alpha: 0.26,
      heightDelta: 0,
      seed: 5000 + i,
      irregular: 0.2,
    });
    stampBlob(buf, {
      cx,
      cy,
      rx,
      ry,
      rot,
      color: col,
      alpha: 0.92,
      heightDelta: 0.055 + rng() * 0.07,
      rough: 0.64,
      roughBlend: 0.8,
      seed: 6000 + i,
      irregular: 0.3,
    });
  }

  return buf;
}

// ---------------------------------------------------------------------------
// 3) courtyard_stone
// ---------------------------------------------------------------------------

function generateCourtyardStone(): PixelBuffers {
  const buf = createBuffers();
  const S = buf.size;
  const { color, height, rough } = buf;

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const u = (x + 0.5) / S;
      const v = (y + 0.5) / S;

      const warpU = (fbm(u, v, 4, 2, 221) - 0.5) * 0.032;
      const warpV = (fbm(u, v, 4, 2, 222) - 0.5) * 0.032;
      const vor = periodicVoronoi(u + warpU + 1, v + warpV + 1, 5, 5, 211, 0.94);

      const low = fbm(u, v, 3, 3, 224);
      const mid = fbm(u, v, 16, 3, 223);
      const fine = fbm(u, v, 128, 2, 225);
      const grain = hash2(x, y, 226);
      const dustNoise = fbm(u, v, 6, 3, 229);

      const border = vor.edge;
      const edgeW = 0.052 + (fbm(u, v, 38, 2, 227) - 0.5) * 0.03;
      const groutBase = 1 - smoothstep(edgeW * 0.78, edgeW * 1.3, border);

      // Subtle chipped edges
      const chipNoise = fbm(u, v, 26, 3, 228);
      const chipZone = 1 - smoothstep(edgeW * 1.35, edgeW * 3.0, border);
      const chip = chipZone * smoothstep(0.52, 0.74, chipNoise);

      // Per-stone limestone / sandstone color variation
      const rnd = vor.rnd;
      const tA = smoothstep(0.0, 0.55, rnd);
      const tB = smoothstep(0.55, 1.0, rnd);
      let sr = 176;
      let sg = 159;
      let sb = 133;
      sr = lerp(sr, 158, tA * 0.8);
      sg = lerp(sg, 140, tA * 0.8);
      sb = lerp(sb, 116, tA * 0.8);
      sr = lerp(sr, 190, tB * 0.7);
      sg = lerp(sg, 174, tB * 0.7);
      sb = lerp(sb, 148, tB * 0.7);
      if (rnd > 0.7) {
        const k = ((rnd - 0.7) / 0.3) * 0.55;
        sr = lerp(sr, 178, k);
        sg = lerp(sg, 150, k);
        sb = lerp(sb, 110, k);
      }

      // Stone surface texture
      const surf = (low - 0.5) * 18 + (mid - 0.5) * 13 + (fine - 0.5) * 8 + (grain - 0.5) * 7;
      sr += surf;
      sg += surf * 0.92;
      sb += surf * 0.82;

      // Sandy dust accumulation
      const dust = smoothstep(0.52, 0.8, dustNoise) * 0.32;
      sr = lerp(sr, 198, dust);
      sg = lerp(sg, 174, dust);
      sb = lerp(sb, 134, dust);

      // Worn footpaths (wavy cross paths, toroidal distance)
      const pathCenterU = 0.47 + 0.11 * Math.sin(TAU * v) + 0.045 * Math.sin(TAU * 2 * v + 1.1);
      let du = u - pathCenterU;
      du -= Math.round(du);
      const path1 = 1 - smoothstep(0.055, 0.14, Math.abs(du));
      const pathCenterV = 0.63 + 0.09 * Math.sin(TAU * u + 0.8) + 0.04 * Math.sin(TAU * 2 * u + 2.3);
      let dv = v - pathCenterV;
      dv -= Math.round(dv);
      const path2 = 1 - smoothstep(0.045, 0.12, Math.abs(dv));
      const wearMask = 0.55 + 0.45 * fbm(u, v, 7, 2, 230);
      const wear = Math.min(1, Math.max(path1, path2 * 0.85) * wearMask);
      sr = lerp(sr, sr + 14, wear * 0.7) + wear * 3;
      sg = lerp(sg, sg + 12, wear * 0.7) + wear * 2.5;
      sb = lerp(sb, sb + 9, wear * 0.7) + wear * 2;

      // Sandy grout color, darkened in crevices next to stone edge
      const shadow = (1 - smoothstep(0, edgeW * 0.9, border)) * 0.2;
      const groutR = (163 + (mid - 0.5) * 20 + (fine - 0.5) * 12 + (grain - 0.5) * 14) * (1 - shadow);
      const groutG = (141 + (mid - 0.5) * 17 + (fine - 0.5) * 10 + (grain - 0.5) * 12) * (1 - shadow);
      const groutB = (105 + (mid - 0.5) * 14 + (fine - 0.5) * 8 + (grain - 0.5) * 12) * (1 - shadow);

      // Chips blend toward lighter, dustier broken stone
      const rFinal = lerp(sr, groutR, groutBase);
      const gFinal = lerp(sg, groutG, groutBase);
      const bFinal = lerp(sb, groutB, groutBase);
      const chipTone = chip * (1 - groutBase);
      let r = lerp(rFinal, 184 + (mid - 0.5) * 14, chipTone * 0.55);
      let g = lerp(gFinal, 162 + (mid - 0.5) * 12, chipTone * 0.55);
      let b = lerp(bFinal, 128 + (mid - 0.5) * 10, chipTone * 0.55);

      // Height: beveled raised flagstones over recessed grout
      const bevel = smoothstep(edgeW * 0.9, edgeW * 2.4, border);
      const microRelief = (fine - 0.5) * 0.026 + (grain - 0.5) * 0.036;
      const hStone =
        0.62 +
        bevel * 0.13 +
        (low - 0.5) * 0.035 +
        (mid - 0.5) * 0.032 +
        microRelief * (1 - 0.55 * wear) -
        wear * 0.012;
      const hGrout = 0.34 + (mid - 0.5) * 0.055 + (fine - 0.5) * 0.045 + (grain - 0.5) * 0.05;
      const hChip = 0.45 + (fine - 0.5) * 0.04 + (grain - 0.5) * 0.04;
      let h = lerp(hStone, hGrout, groutBase);
      h = lerp(h, hChip, chipTone * 0.85);

      // Roughness
      let ro = 0.82 + (mid - 0.5) * 0.1 + (low - 0.5) * 0.05 + (grain - 0.5) * 0.05;
      ro = lerp(ro, 0.56, wear * 0.8);
      const gro = 0.95 + (fine - 0.5) * 0.04;
      ro = lerp(ro, gro, Math.max(groutBase, chipTone * 0.9));
      ro = Math.min(ro, 0.98);

      const pi = y * S + x;
      const ci = pi * 4;
      color[ci] = r;
      color[ci + 1] = g;
      color[ci + 2] = b;
      color[ci + 3] = 255;
      height[pi] = clamp(h, 0, 1);
      rough[pi] = clamp(ro, 0.04, 1);
    }
  }

  // Occasional weed tufts poking out of grout lines
  const rng = createRng(0x7733);
  const greenPalette: Array<[number, number, number]> = [
    [86, 106, 48],
    [104, 118, 62],
    [70, 92, 44],
    [118, 112, 58],
  ];
  for (let t = 0; t < 5; t++) {
    const bx = 70 + rng() * (S - 140);
    const by = 70 + rng() * (S - 140);
    const bladeCount = 9 + Math.floor(rng() * 6);
    // Soft dark base patch
    stampBlob(buf, {
      cx: bx,
      cy: by,
      rx: 5 + rng() * 2,
      ry: 4 + rng() * 2,
      rot: rng() * Math.PI,
      color: [72, 66, 46],
      alpha: 0.35,
      heightDelta: 0,
      rough: 0.92,
      roughBlend: 0.5,
      seed: 7000 + t,
      irregular: 0.35,
    });
    for (let k = 0; k < bladeCount; k++) {
      const angle = rng() * TAU;
      const length = 6 + rng() * 9;
      const width = 1.1 + rng() * 1.1;
      const off = 1 + rng() * 2.5;
      const cx = bx + Math.cos(angle) * (off + length * 0.45);
      const cy = by + Math.sin(angle) * (off + length * 0.45);
      const col = greenPalette[Math.floor(rng() * greenPalette.length) % greenPalette.length];
      stampBlob(buf, {
        cx,
        cy,
        rx: width,
        ry: length * 0.55,
        rot: angle - Math.PI / 2,
        color: col,
        alpha: 0.86,
        heightDelta: 0.025 + rng() * 0.025,
        rough: 0.86,
        roughBlend: 0.7,
        seed: 8000 + t * 32 + k,
        irregular: 0.12,
      });
    }
  }

  return buf;
}

// ---------------------------------------------------------------------------
// Texture assembly
// ---------------------------------------------------------------------------

function buildNormalCanvas(heightMap: Float32Array, size: number, strength: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas context unavailable');
  const img = ctx.createImageData(size, size);
  const data = img.data;
  const at = (x: number, y: number): number => wrapInt(y, size) * size + wrapInt(x, size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const tl = heightMap[at(x - 1, y - 1)];
      const tc = heightMap[at(x, y - 1)];
      const tr = heightMap[at(x + 1, y - 1)];
      const ml = heightMap[at(x - 1, y)];
      const mr = heightMap[at(x + 1, y)];
      const bl = heightMap[at(x - 1, y + 1)];
      const bc = heightMap[at(x, y + 1)];
      const br = heightMap[at(x + 1, y + 1)];

      const dX = tr + 2 * mr + br - (tl + 2 * ml + bl);
      const dY = bl + 2 * bc + br - (tl + 2 * tc + tr);

      let nx = -dX * strength;
      let ny = dY * strength;
      let nz = 1;
      const inv = 1 / Math.sqrt(nx * nx + ny * ny + 1);
      nx *= inv;
      ny *= inv;
      nz *= inv;

      const o = (y * size + x) * 4;
      data[o] = Math.round((nx * 0.5 + 0.5) * 255);
      data[o + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      data[o + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

function buildRoughnessCanvas(roughMap: Float32Array, size: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas context unavailable');
  const img = ctx.createImageData(size, size);
  const data = img.data;
  const count = size * size;
  for (let i = 0; i < count; i++) {
    const r = Math.round(clamp(roughMap[i], 0.04, 1) * 255);
    const o = i * 4;
    data[o] = r;
    data[o + 1] = r;
    data[o + 2] = r;
    data[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

function buildColorCanvas(colorData: Uint8ClampedArray, size: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas context unavailable');
  const img = ctx.createImageData(size, size);
  img.data.set(colorData);
  ctx.putImageData(img, 0, 0);
  return canvas;
}

function createTexture(canvas: HTMLCanvasElement, colorSpace: THREE.ColorSpace): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  tex.colorSpace = colorSpace;
  tex.needsUpdate = true;
  return tex;
}

function buildPbrSet(buffers: PixelBuffers, normalStrength: number): PBRMaterialSet {
  const S = buffers.size;
  const colorCanvas = buildColorCanvas(buffers.color, S);
  const normalCanvas = buildNormalCanvas(buffers.height, S, normalStrength);
  const roughCanvas = buildRoughnessCanvas(buffers.rough, S);
  return {
    map: createTexture(colorCanvas, THREE.SRGBColorSpace),
    normalMap: createTexture(normalCanvas, THREE.NoColorSpace),
    roughnessMap: createTexture(roughCanvas, THREE.NoColorSpace),
  };
}

export function createGroundPbr(): Pick<
  TextureRegistry,
  'asphalt_cracked' | 'desert_sand' | 'courtyard_stone'
> {
  return {
    asphalt_cracked: buildPbrSet(generateAsphalt(), 4.5),
    desert_sand: buildPbrSet(generateDesertSand(), 4.0),
    courtyard_stone: buildPbrSet(generateCourtyardStone(), 5.0),
  };
}

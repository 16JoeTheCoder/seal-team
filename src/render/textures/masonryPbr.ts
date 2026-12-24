import * as THREE from 'three';
import type { PBRMaterialSet, TextureRegistry } from './types';

// ============================================================================
// Procedural masonry PBR texture sets (1024x1024, seamlessly tileable)
//   stucco_wall / mud_brick / reinforced_concrete
// All randomness is seeded and deterministic; all feature fields are periodic
// over the tile so the albedo, normal and roughness maps wrap cleanly.
// ============================================================================

const SIZE = 1024;
const PIXELS = SIZE * SIZE;

interface Lattice {
  cellsX: number;
  cellsY: number;
  maskX: number;
  maskY: number;
  scaleX: number;
  scaleY: number;
  data: Float32Array;
}

function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeLattice(cellsX: number, cellsY: number, seed: number): Lattice {
  const data = new Float32Array(cellsX * cellsY);
  const rand = mulberry32(seed);
  for (let i = 0; i < data.length; i++) data[i] = rand();
  return {
    cellsX,
    cellsY,
    maskX: cellsX - 1,
    maskY: cellsY - 1,
    scaleX: cellsX / SIZE,
    scaleY: cellsY / SIZE,
    data,
  };
}

/** Periodic bilinear value noise. Coordinates are in tile pixels [0, SIZE). */
function sampleNoise(l: Lattice, x: number, y: number): number {
  const fx = x * l.scaleX;
  const fy = y * l.scaleY;
  const ix = fx | 0;
  const iy = fy | 0;
  const tx = fx - ix;
  const ty = fy - iy;
  const ux = tx * tx * (3 - 2 * tx);
  const uy = ty * ty * (3 - 2 * ty);
  const x0 = ix & l.maskX;
  const x1 = (ix + 1) & l.maskX;
  const y0 = (iy & l.maskY) * l.cellsX;
  const y1 = ((iy + 1) & l.maskY) * l.cellsX;
  const d = l.data;
  const a = d[y0 + x0];
  const b = d[y0 + x1];
  const c = d[y1 + x0];
  const e = d[y1 + x1];
  const top = a + (b - a) * ux;
  const bot = c + (e - c) * ux;
  return top + (bot - top) * uy;
}

/** Deterministic integer hash in [0, 1). */
function hash2(x: number, y: number, seed: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) * 2.3283064365386963e-10;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

/**
 * Sobel-gradient tangent-space normal map.
 * R = +X (right), G = +Y (up in UV space, OpenGL convention), B = +Z.
 * Slopes are clamped so the blue channel stays in ~[200, 255].
 */
function writeNormalMap(height: Float32Array, strength: number, out: Uint8ClampedArray): void {
  const maxSlopeSq = 1.45 * 1.45;
  for (let y = 0; y < SIZE; y++) {
    const ym = ((y - 1) & (SIZE - 1)) * SIZE;
    const y0 = y * SIZE;
    const yp = ((y + 1) & (SIZE - 1)) * SIZE;
    for (let x = 0; x < SIZE; x++) {
      const xm = (x - 1) & (SIZE - 1);
      const xp = (x + 1) & (SIZE - 1);

      const tl = height[ym + xm];
      const tc = height[ym + x];
      const tr = height[ym + xp];
      const ml = height[y0 + xm];
      const mr = height[y0 + xp];
      const bl = height[yp + xm];
      const bc = height[yp + x];
      const br = height[yp + xp];

      const gx = (tr + 2 * mr + br - tl - 2 * ml - bl) * 0.125;
      const gy = (bl + 2 * bc + br - tl - 2 * tc - tr) * 0.125;

      let nx = -gx * strength;
      let ny = gy * strength;
      const m2 = nx * nx + ny * ny;
      if (m2 > maxSlopeSq) {
        const k = 1.45 / Math.sqrt(m2);
        nx *= k;
        ny *= k;
      }
      const inv = 1 / Math.sqrt(nx * nx + ny * ny + 1);
      const o = (y0 + x) * 4;
      out[o] = (nx * inv * 0.5 + 0.5) * 255;
      out[o + 1] = (ny * inv * 0.5 + 0.5) * 255;
      out[o + 2] = (inv * 0.5 + 0.5) * 255;
      out[o + 3] = 255;
    }
  }
}

function imageDataToCanvas(data: ImageData): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas context unavailable for procedural textures');
  ctx.putImageData(data, 0, 0);
  return canvas;
}

function makeCanvasTexture(canvas: HTMLCanvasElement, colorSpace: THREE.ColorSpace): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = colorSpace;
  tex.anisotropy = 4;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

function finishPbrSet(
  albedo: ImageData,
  roughness: ImageData,
  height: Float32Array,
  normalStrength: number,
): PBRMaterialSet {
  const normal = new ImageData(SIZE, SIZE);
  writeNormalMap(height, normalStrength, normal.data);
  return {
    map: makeCanvasTexture(imageDataToCanvas(albedo), THREE.SRGBColorSpace),
    normalMap: makeCanvasTexture(imageDataToCanvas(normal), THREE.NoColorSpace),
    roughnessMap: makeCanvasTexture(imageDataToCanvas(roughness), THREE.NoColorSpace),
  };
}

// ============================================================================
// 1. STUCCO WALL
// Sun-bleached ochre/tan plaster, trowel mottling, hairline cracks, peeling
// patches revealing darker mud brick, periodic weathering grime and streaks.
// ============================================================================
function createStuccoWall(): PBRMaterialSet {
  const albedo = new ImageData(SIZE, SIZE);
  const roughness = new ImageData(SIZE, SIZE);
  const a = albedo.data;
  const ro = roughness.data;
  const height = new Float32Array(PIXELS);

  const lCoarse = makeLattice(8, 8, 1101);
  const lTrowel = makeLattice(4, 24, 1102);
  const lMid = makeLattice(32, 32, 1103);
  const lPeelA = makeLattice(4, 4, 1104);
  const lPeelB = makeLattice(8, 8, 1105);
  const lStreak = makeLattice(32, 4, 1106);
  const lCrackA = makeLattice(8, 8, 1107);
  const lCrackB = makeLattice(16, 16, 1108);
  const lGrain = makeLattice(256, 256, 1109);

  for (let y = 0; y < SIZE; y++) {
    const rowOff = y * SIZE;
    for (let x = 0; x < SIZE; x++) {
      const idx = rowOff + x;
      const coarse = sampleNoise(lCoarse, x, y);
      const trowel = sampleNoise(lTrowel, x, y);
      const mid = sampleNoise(lMid, x, y);
      const grain = sampleNoise(lGrain, x, y);

      const peelField = sampleNoise(lPeelA, x, y) * 0.62 + sampleNoise(lPeelB, x, y) * 0.38;
      const peel = smoothstep(0.604, 0.626, peelField);

      // Plaster height (undulating trowel surface + fine sand grain)
      let h =
        0.7 +
        (coarse - 0.5) * 0.11 +
        (trowel - 0.5) * 0.1 +
        (mid - 0.5) * 0.05 +
        (grain - 0.5) * 0.035;

      // Sun-bleached ochre / tan plaster color
      const bleach = clamp01(coarse * 0.55 + trowel * 0.28 + mid * 0.17);
      let r = lerp(182, 229, bleach);
      let g = lerp(148, 207, bleach);
      let b = lerp(100, 164, bleach);
      const shade = (trowel - 0.5) * 26 + (mid - 0.5) * 22 + (grain - 0.5) * 12;
      r += shade + 3;
      g += shade * 0.86;
      b += shade * 0.68;

      let rough = 0.8 + (trowel - 0.5) * 0.1 + (mid - 0.5) * 0.08 + (grain - 0.5) * 0.07;

      // Darker trowel burnish marks
      const tmark = smoothstep(0.58, 0.72, trowel) * smoothstep(0.35, 0.55, coarse);
      r -= tmark * 14;
      g -= tmark * 16;
      b -= tmark * 18;
      rough -= tmark * 0.04;

      const rim = peel * (1 - peel) * 4;

      if (peel > 0.001) {
        // Exposed mud brick beneath the plaster (wrapping running bond)
        const rowB = (y >> 6) & 15;
        const xb = (x + ((rowB & 1) << 6)) & (SIZE - 1);
        const bxB = xb >> 7;
        const fxB = xb & 127;
        const fyB = y & 63;
        const distB = Math.min(fxB, 128 - fxB, fyB, 64 - fyB);
        const jointB = 1 - smoothstep(1.2, 3.4, distB);
        const brickVar = hash2(bxB, rowB, 1120);

        let pr = lerp(126, 158, brickVar) + (mid - 0.5) * 26 + (grain - 0.5) * 16;
        let pg = lerp(86, 112, brickVar) + (mid - 0.5) * 18 + (grain - 0.5) * 12;
        let pb = lerp(56, 76, brickVar) + (mid - 0.5) * 13 + (grain - 0.5) * 9;

        // A few pale straw flecks in the exposed brick
        const fleck = smoothstep(0.8, 0.9, grain) * (1 - jointB);
        pr += fleck * 46;
        pg += fleck * 40;
        pb += fleck * 24;

        // Recessed brick joints
        pr = lerp(pr, 82, jointB * 0.72);
        pg = lerp(pg, 62, jointB * 0.72);
        pb = lerp(pb, 45, jointB * 0.72);

        const ph =
          0.33 +
          (brickVar - 0.5) * 0.06 +
          (mid - 0.5) * 0.07 +
          (grain - 0.5) * 0.06 -
          jointB * 0.1;

        r = lerp(r + rim * 14, pr, peel);
        g = lerp(g + rim * 12, pg, peel);
        b = lerp(b + rim * 9, pb, peel);
        h = lerp(h + rim * 0.035, ph, peel);
        rough = lerp(rough, 0.92 + (grain - 0.5) * 0.07 - jointB * 0.04, peel);
      }

      // Hairline cracks: perturbed iso-contours of periodic noise, sparsely gated
      const nA = sampleNoise(lCrackA, x, y);
      const nB = sampleNoise(lCrackB, x, y);
      const zoneA = smoothstep(0.46, 0.6, coarse + trowel - 0.5);
      const zoneB = smoothstep(0.5, 0.64, mid + trowel - 0.5);
      const jA = Math.abs(nA + (nB - 0.5) * 0.24 - 0.5);
      const jB = Math.abs(nB + (mid - 0.5) * 0.22 - 0.46);
      const crackA = (1 - smoothstep(0.0028, 0.0072, jA)) * zoneA;
      const crackB = (1 - smoothstep(0.0022, 0.0058, jB)) * zoneB * 0.7;
      const crack = Math.min(1, crackA + crackB) * (1 - peel);
      if (crack > 0.001) {
        r = lerp(r, 86, crack * 0.6);
        g = lerp(g, 72, crack * 0.6);
        b = lerp(b, 54, crack * 0.6);
        h -= crack * 0.075;
        rough += crack * 0.08;
      }

      // Weathering grime: vertical streaks + blotchy dirt
      const streak = smoothstep(0.6, 0.84, sampleNoise(lStreak, x, y));
      const blot = smoothstep(0.58, 0.82, coarse * 0.6 + mid * 0.4);
      const grime = clamp01(streak * 0.42 + blot * 0.26);
      if (grime > 0.001) {
        r *= 1 - grime * 0.22;
        g *= 1 - grime * 0.25;
        b *= 1 - grime * 0.3;
        rough += grime * 0.07;
        h -= grime * 0.008;
      }

      height[idx] = clamp01(h);
      const o = idx * 4;
      a[o] = r;
      a[o + 1] = g;
      a[o + 2] = b;
      a[o + 3] = 255;
      const rv = clamp01(rough) * 255;
      ro[o] = rv;
      ro[o + 1] = rv;
      ro[o + 2] = rv;
      ro[o + 3] = 255;
    }
  }

  return finishPbrSet(albedo, roughness, height, 20);
}

// ============================================================================
// 2. MUD BRICK
// Irregular sun-dried mud brick courses, recessed mortar joints, chipped
// corners, embedded straw flecks and per-brick tonal variation.
// ============================================================================
function createMudBrick(): PBRMaterialSet {
  const albedo = new ImageData(SIZE, SIZE);
  const roughness = new ImageData(SIZE, SIZE);
  const a = albedo.data;
  const ro = roughness.data;
  const height = new Float32Array(PIXELS);

  const ROWS = 10;
  const COLS = 6;
  const BRICKS = ROWS * COLS;
  const CELL_W = SIZE / COLS;
  const CELL_H = SIZE / ROWS;

  const brickTone = new Float32Array(BRICKS);
  const brickHue = new Float32Array(BRICKS);
  const brickLift = new Float32Array(BRICKS);
  const chipRx = new Float32Array(BRICKS * 4);
  const chipRy = new Float32Array(BRICKS * 4);

  for (let bi = 0; bi < BRICKS; bi++) {
    brickTone[bi] = hash2(bi, 1, 2101);
    brickHue[bi] = hash2(bi, 2, 2101);
    brickLift[bi] = (hash2(bi, 3, 2101) - 0.5) * 0.1;
    for (let c = 0; c < 4; c++) {
      const h = hash2(bi, 10 + c, 2102);
      if (h > 0.58) {
        chipRx[bi * 4 + c] = 10 + hash2(bi, 20 + c, 2102) * 22;
        chipRy[bi * 4 + c] = 7 + hash2(bi, 30 + c, 2102) * 13;
      }
    }
  }

  // Sparse straw fleck table: 8x4 px cells, each cell holds at most one fleck.
  const STRAW_CX = SIZE >> 3; // 128
  const STRAW_CY = SIZE >> 2; // 256
  const strawFlag = new Uint8Array(STRAW_CX * STRAW_CY);
  const strawSlope = new Float32Array(STRAW_CX * STRAW_CY);
  const strawOff = new Float32Array(STRAW_CX * STRAW_CY);
  for (let cy = 0; cy < STRAW_CY; cy++) {
    for (let cx = 0; cx < STRAW_CX; cx++) {
      if (hash2(cx, cy, 2103) > 0.935) {
        const k = cy * STRAW_CX + cx;
        strawFlag[k] = 1;
        strawSlope[k] = (hash2(cx, cy, 2104) - 0.5) * 0.7;
        strawOff[k] = (hash2(cx, cy, 2105) - 0.5) * 1.2;
      }
    }
  }

  const lWarp = makeLattice(8, 8, 2201);
  const lWarpFine = makeLattice(32, 32, 2202);
  const lSurface = makeLattice(32, 32, 2203);
  const lGrain = makeLattice(256, 256, 2204);

  for (let y = 0; y < SIZE; y++) {
    const rowOff = y * SIZE;
    const strawRow = (y >> 2) * STRAW_CX;
    for (let x = 0; x < SIZE; x++) {
      const idx = rowOff + x;
      const warp = sampleNoise(lWarp, x, y);
      const warpFine = sampleNoise(lWarpFine, x, y);
      const surface = sampleNoise(lSurface, x, y);
      const grain = sampleNoise(lGrain, x, y);

      // Periodic domain warp gives irregular hand-laid brick outlines
      const xs = x + (warp - 0.5) * 24 + (warpFine - 0.5) * 6;
      const ys = y + (warp - 0.5) * 14 + (warpFine - 0.5) * 5;

      const gy = ys * (ROWS / SIZE);
      const gyF = Math.floor(gy);
      const fy = gy - gyF;
      let row = gyF % ROWS;
      if (row < 0) row += ROWS;

      const gx = xs * (COLS / SIZE) + (row & 1) * 0.5;
      const gxF = Math.floor(gx);
      const fx = gx - gxF;
      let bx = gxF % COLS;
      if (bx < 0) bx += COLS;
      const bi = row * COLS + bx;

      const dxB = Math.min(fx, 1 - fx) * CELL_W;
      const dyB = Math.min(fy, 1 - fy) * CELL_H;
      const edgeDist = Math.min(dxB, dyB);

      const halfGap = 2.7 + (warp - 0.5) * 2;
      let gap = 1 - smoothstep(halfGap - 1, halfGap + 1.2, edgeDist);

      // Chipped / worn corners on individual bricks
      const cxBit = fx < 0.5 ? 0 : 1;
      const cyBit = fy < 0.5 ? 0 : 1;
      const ci = bi * 4 + (cyBit * 2 + cxBit);
      const rx = chipRx[ci];
      if (rx > 0) {
        const ry = chipRy[ci];
        const px = (cxBit === 0 ? fx : 1 - fx) * CELL_W;
        const py = (cyBit === 0 ? fy : 1 - fy) * CELL_H;
        if (px < rx && py < ry) {
          const q = (px * px) / (rx * rx) + (py * py) / (ry * ry);
          const chip = 1 - smoothstep(0.78, 1, q);
          if (chip > gap) gap = chip;
        }
      }

      // Per-brick tone from a sun-dried earth palette
      const tone = brickTone[bi];
      const hue = brickHue[bi];
      let baseR: number;
      let baseG: number;
      let baseB: number;
      if (tone < 0.5) {
        const t = tone * 2;
        baseR = lerp(188, 204, t) + (hue - 0.5) * 22;
        baseG = lerp(150, 164, t) + (hue - 0.5) * 6;
        baseB = lerp(102, 104, t) - (hue - 0.5) * 6;
      } else {
        const t = (tone - 0.5) * 2;
        baseR = lerp(204, 160, t) + (hue - 0.5) * 22;
        baseG = lerp(164, 118, t) + (hue - 0.5) * 6;
        baseB = lerp(104, 76, t) - (hue - 0.5) * 6;
      }

      const shade = (surface - 0.5) * 30 + (grain - 0.5) * 20 + (warp - 0.5) * 10;
      let r = baseR + shade;
      let g = baseG + shade * 0.86;
      let b = baseB + shade * 0.7;

      // Sandy mud mortar
      const mshade = (grain - 0.5) * 26 + (surface - 0.5) * 22 + (warpFine - 0.5) * 10;
      const mr = 124 + mshade;
      const mg = 104 + mshade * 0.86;
      const mb = 80 + mshade * 0.68;

      const gapMix = clamp01(gap);
      r = lerp(r, mr, gapMix);
      g = lerp(g, mg, gapMix);
      b = lerp(b, mb, gapMix);

      // Straw flecks (mostly on brick faces, sparse in mortar)
      let straw = 0;
      const sIdx = strawRow + (x >> 3);
      if (strawFlag[sIdx]) {
        const lx = (x & 7) - 3.5;
        const ly = (y & 3) - 1.5;
        const d = Math.abs(ly - strawSlope[sIdx] * lx - strawOff[sIdx]);
        const taper = 1 - smoothstep(2.6, 3.5, Math.abs(lx));
        straw = (1 - smoothstep(0.45, 0.95, d)) * taper * (1 - gapMix * 0.65);
        if (straw > 0.001) {
          r = lerp(r, 224, straw * 0.86);
          g = lerp(g, 200, straw * 0.86);
          b = lerp(b, 142, straw * 0.86);
        }
      }

      // Height: raised, softly beveled brick faces vs recessed mortar
      const bevel = smoothstep(0, 10, edgeDist);
      let brickH =
        0.72 +
        brickLift[bi] +
        (surface - 0.5) * 0.085 +
        (grain - 0.5) * 0.05 -
        (1 - bevel) * 0.09;
      brickH += straw * 0.025;
      const mortarH =
        0.36 + (grain - 0.5) * 0.07 + (surface - 0.5) * 0.05 + (warpFine - 0.5) * 0.05;
      const h = lerp(brickH, mortarH, gapMix);

      const roughBrick = 0.88 + (grain - 0.5) * 0.1 + (surface - 0.5) * 0.06;
      const roughMortar = 0.94 + (grain - 0.5) * 0.05;
      let rough = lerp(roughBrick, roughMortar, gapMix) - straw * 0.16;

      height[idx] = clamp01(h);
      const o = idx * 4;
      a[o] = r;
      a[o + 1] = g;
      a[o + 2] = b;
      a[o + 3] = 255;
      const rv = clamp01(rough) * 255;
      ro[o] = rv;
      ro[o + 1] = rv;
      ro[o + 2] = rv;
      ro[o + 3] = 255;
    }
  }

  return finishPbrSet(albedo, roughness, height, 16);
}

// ============================================================================
// 3. REINFORCED CONCRETE
// Pale grey cast concrete, formwork panel seams, tie-rod cone holes,
// weathered aggregate speckle and subtle vertical rain streaks.
// ============================================================================
function createReinforcedConcrete(): PBRMaterialSet {
  const albedo = new ImageData(SIZE, SIZE);
  const roughness = new ImageData(SIZE, SIZE);
  const a = albedo.data;
  const ro = roughness.data;
  const height = new Float32Array(PIXELS);

  const panelTone = new Float32Array(4);
  const panelRough = new Float32Array(4);
  const panelLift = new Float32Array(4);
  for (let p = 0; p < 4; p++) {
    panelTone[p] = (hash2(p, 1, 3101) - 0.5) * 14;
    panelRough[p] = (hash2(p, 2, 3101) - 0.5) * 0.06;
    panelLift[p] = (hash2(p, 7, 3101) - 0.5) * 0.04;
  }

  // 4x4 grid of tie-rod holes (one every 256 px)
  const holeR = new Float32Array(16);
  const holeOffX = new Float32Array(16);
  const holeOffY = new Float32Array(16);
  for (let i = 0; i < 16; i++) {
    holeR[i] = 9.4 + hash2(i, 3, 3102) * 2.4;
    holeOffX[i] = (hash2(i, 4, 3102) - 0.5) * 3;
    holeOffY[i] = (hash2(i, 5, 3102) - 0.5) * 3;
  }

  const lMottle = makeLattice(8, 8, 3201);
  const lCloud = makeLattice(32, 32, 3202);
  const lAggr = makeLattice(128, 128, 3203);
  const lGrain = makeLattice(256, 256, 3204);
  const lStreak = makeLattice(32, 4, 3205);

  for (let y = 0; y < SIZE; y++) {
    const rowOff = y * SIZE;
    const holeRow = ((y >> 8) & 3) << 2;
    for (let x = 0; x < SIZE; x++) {
      const idx = rowOff + x;
      const mottle = sampleNoise(lMottle, x, y);
      const cloud = sampleNoise(lCloud, x, y);
      const aggr = sampleNoise(lAggr, x, y);
      const grain = sampleNoise(lGrain, x, y);
      const streakRaw = sampleNoise(lStreak, x, y);

      const pIdx = (((y >> 9) & 1) << 1) | ((x >> 9) & 1);
      const toneShift = panelTone[pIdx];

      // Formwork panel seams at 0/512 px (wrapping across the tile edge)
      const lx = x & 511;
      const ly = y & 511;
      const seamDist = Math.min(lx, 512 - lx, ly, 512 - ly);
      const seam = 1 - smoothstep(1, 3.4, seamDist);
      const seamHalo = 1 - smoothstep(0, 16, seamDist);

      // Tie-rod cone holes at cell centres (128 + 256k)
      const hIdx = holeRow | ((x >> 8) & 3);
      const dxh = (x & 255) - 128 - holeOffX[hIdx];
      const dyh = (y & 255) - 128 - holeOffY[hIdx];
      const rHole = Math.sqrt(dxh * dxh + dyh * dyh);
      const R = holeR[hIdx];
      const hole = 1 - smoothstep(R - 1.2, R + 1, rHole);
      const cone = 1 - smoothstep(R - 0.5, R + 7, rHole);
      const rim = Math.max(0, cone - hole);

      // Pale grey concrete base tone
      const tone = clamp01(0.5 + (mottle - 0.5) * 0.74 + (cloud - 0.5) * 0.42);
      let r = lerp(158, 206, tone) + toneShift;
      let g = lerp(161, 207, tone) + toneShift;
      let b = lerp(156, 199, tone) + toneShift * 0.9;

      // Weathered exposed aggregate
      const aggShift = (aggr - 0.5) * 22 + (grain - 0.5) * 16;
      r += aggShift;
      g += aggShift;
      b += aggShift * 0.95;
      const speckL = smoothstep(0.74, 0.88, grain);
      const speckD = smoothstep(0.74, 0.9, 1 - grain);
      r += speckL * 16 - speckD * 16;
      g += speckL * 16 - speckD * 16;
      b += speckL * 14 - speckD * 14;

      // Subtle vertical rain streaks
      const streak =
        smoothstep(0.56, 0.82, streakRaw) * (0.55 + 0.45 * smoothstep(0.35, 0.65, cloud));
      if (streak > 0.001) {
        r *= 1 - streak * 0.11;
        g *= 1 - streak * 0.12;
        b *= 1 - streak * 0.13;
      }

      // Grimy seam halo, then recessed dark seam
      const seamGrime = seamHalo * (0.5 + 0.5 * aggr) * 0.16;
      r *= 1 - seamGrime;
      g *= 1 - seamGrime;
      b *= 1 - seamGrime;
      r = lerp(r, 108, seam * 0.8);
      g = lerp(g, 110, seam * 0.8);
      b = lerp(b, 106, seam * 0.8);

      // Rusty weathered cone rim and dark recessed hole
      if (rim > 0.001) {
        r = lerp(r, 138, rim * 0.32);
        g = lerp(g, 122, rim * 0.32);
        b = lerp(b, 104, rim * 0.32);
      }
      if (hole > 0.001) {
        r = lerp(r, 66, hole * 0.86);
        g = lerp(g, 68, hole * 0.86);
        b = lerp(b, 66, hole * 0.86);
      }

      // Height field
      let h =
        0.68 +
        panelLift[pIdx] +
        (mottle - 0.5) * 0.11 +
        (cloud - 0.5) * 0.055 +
        (aggr - 0.5) * 0.045 +
        (grain - 0.5) * 0.035;
      h += speckL * 0.03 - speckD * 0.03;
      h -= streak * 0.005;
      h -= seam * 0.19 + rim * 0.06 + hole * 0.28;

      // Roughness: smooth cast faces, rougher seams, holes, streaks and aggregate
      let rough =
        0.81 +
        panelRough[pIdx] +
        (mottle - 0.5) * 0.1 +
        (aggr - 0.5) * 0.08 +
        (grain - 0.5) * 0.08 +
        streak * 0.06 +
        speckL * 0.04;
      rough += seam * 0.1 + rim * 0.06 + hole * 0.1;

      height[idx] = clamp01(h);
      const o = idx * 4;
      a[o] = r;
      a[o + 1] = g;
      a[o + 2] = b;
      a[o + 3] = 255;
      const rv = clamp01(rough) * 255;
      ro[o] = rv;
      ro[o + 1] = rv;
      ro[o + 2] = rv;
      ro[o + 3] = 255;
    }
  }

  return finishPbrSet(albedo, roughness, height, 18);
}

export function createMasonryPbr(): Pick<
  TextureRegistry,
  'stucco_wall' | 'mud_brick' | 'reinforced_concrete'
> {
  return {
    stucco_wall: createStuccoWall(),
    mud_brick: createMudBrick(),
    reinforced_concrete: createReinforcedConcrete(),
  };
}

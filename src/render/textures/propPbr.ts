import * as THREE from 'three';
import type { PBRMaterialSet, TextureRegistry } from './types';

// ============================================================================
// Procedural prop PBR texture sets (corrugated roof, weathered timber planks,
// woven burlap sandbag, sun-faded bazaar cloth).
//
// Every set is generated in the browser with Canvas 2D + a deterministic
// seeded PRNG (no Math.random). All noise is periodic over the unit square so
// each map tiles seamlessly; normals are derived from the generated height
// field with a wrap-around Sobel filter.
// ============================================================================

const TAU = Math.PI * 2;

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

function mod1(x: number): number {
  return x - Math.floor(x);
}

/** Signed shortest distance on the unit circle, result in [-0.5, 0.5]. */
function wrapDelta(x: number): number {
  return x - Math.round(x);
}

/** Mulberry32 deterministic PRNG. */
function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(ix: number, iy: number, seed: number): number {
  let h = Math.imul(ix | 0, 0x1f123bb5) ^ Math.imul(iy | 0, 0x5f356495) ^ Math.imul(seed | 0, 0x27d4eb2d);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

/**
 * Tileable value noise. Lattice indices are wrapped at (px, py), so sampling
 * x in [0, px), y in [0, py) produces a periodic field.
 */
function pnoise(x: number, y: number, px: number, py: number, seed: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const ix0 = ((x0 % px) + px) % px;
  const ix1 = (ix0 + 1) % px;
  const iy0 = ((y0 % py) + py) % py;
  const iy1 = (iy0 + 1) % py;
  const a = hash2(ix0, iy0, seed);
  const b = hash2(ix1, iy0, seed);
  const c = hash2(ix0, iy1, seed);
  const d = hash2(ix1, iy1, seed);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

/**
 * Tileable fractal Brownian motion over u, v in [0, 1]. (px, py) are the base
 * lattice periods along u and v; they double each octave so the sum tiles.
 */
function fbm(u: number, v: number, px: number, py: number, octaves: number, seed: number, gain = 0.5): number {
  let amp = 1;
  let sum = 0;
  let norm = 0;
  let fx = px;
  let fy = py;
  for (let o = 0; o < octaves; o++) {
    sum += amp * pnoise(u * fx, v * fy, fx, fy, seed + o * 131);
    norm += amp;
    amp *= gain;
    fx *= 2;
    fy *= 2;
  }
  return sum / norm;
}

/** 1D tileable fbm along u (period px). */
function fbmU(u: number, px: number, octaves: number, seed: number, gain = 0.5): number {
  return fbm(u, 0.37, px, 1, octaves, seed, gain);
}

// ----------------------------------------------------------------------------
// Canvas / texture helpers
// ----------------------------------------------------------------------------

function makeCanvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas context unavailable for procedural PBR textures');
  return [canvas, ctx];
}

function makeTexture(canvas: HTMLCanvasElement, srgb: boolean): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Converts generated albedo / height / roughness buffers into the three
 * textures required by PBRMaterialSet. Normal map encoding is OpenGL-style
 * (+Y up in texture space) to match three.js tangent frames; the height field
 * is sampled with toroidal wrap so the Sobel derivative is seamless.
 */
function buildMaterialSet(
  size: number,
  albedo: Uint8ClampedArray,
  height: Float32Array,
  rough: Float32Array,
  normalStrength: number,
): PBRMaterialSet {
  const [colorCanvas, colorCtx] = makeCanvas(size);
  const colorImg = colorCtx.createImageData(size, size);
  colorImg.data.set(albedo);
  colorCtx.putImageData(colorImg, 0, 0);

  const [roughCanvas, roughCtx] = makeCanvas(size);
  const [normalCanvas, normalCtx] = makeCanvas(size);
  const roughImg = roughCtx.createImageData(size, size);
  const normalImg = normalCtx.createImageData(size, size);
  const rd = roughImg.data;
  const nd = normalImg.data;

  for (let y = 0; y < size; y++) {
    const ym = ((y - 1 + size) % size) * size;
    const y0 = y * size;
    const yp = ((y + 1) % size) * size;
    for (let x = 0; x < size; x++) {
      const i = y0 + x;
      const o = i * 4;

      const rg = Math.round(clamp01(rough[i]) * 255);
      rd[o] = rg;
      rd[o + 1] = rg;
      rd[o + 2] = rg;
      rd[o + 3] = 255;

      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      const tl = height[ym + xm];
      const tc = height[ym + x];
      const tr = height[ym + xp];
      const ml = height[y0 + xm];
      const mr = height[y0 + xp];
      const bl = height[yp + xm];
      const bc = height[yp + x];
      const br = height[yp + xp];

      const gx = tr + 2 * mr + br - (tl + 2 * ml + bl);
      const gy = bl + 2 * bc + br - (tl + 2 * tc + tr);
      let nx = -gx * normalStrength;
      let ny = gy * normalStrength;
      let nz = 1;
      const inv = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx *= inv;
      ny *= inv;
      nz *= inv;

      nd[o] = Math.round((nx * 0.5 + 0.5) * 255);
      nd[o + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      nd[o + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      nd[o + 3] = 255;
    }
  }

  roughCtx.putImageData(roughImg, 0, 0);
  normalCtx.putImageData(normalImg, 0, 0);

  return {
    map: makeTexture(colorCanvas, true),
    normalMap: makeTexture(normalCanvas, false),
    roughnessMap: makeTexture(roughCanvas, false),
  };
}

// ----------------------------------------------------------------------------
// Shared plain-weave height field (burlap + cloth)
// ----------------------------------------------------------------------------

/**
 * Height of a plain weave in [0, ~1] at uv. `threads` threads per unit each
 * way, `halfWidth` is the thread half-width in cell units, and (shiftX,
 * shiftY) are small periodic lane wobbles. Threads alternate over/under with
 * cell parity, and the along-thread wave is continuous across cell borders.
 */
function weaveHeight(
  u: number,
  v: number,
  threads: number,
  halfWidth: number,
  shiftX: number,
  shiftY: number,
): number {
  const tx = u * threads;
  const ty = v * threads;
  const ix = Math.floor(tx);
  const iy = Math.floor(ty);
  const fx = tx - ix;
  const fy = ty - iy;

  // Keep the (shifted) thread profile inside its own cell so the field stays
  // continuous at cell borders.
  const hwx = Math.min(halfWidth, 0.5 - Math.abs(shiftX) - 0.012);
  const hwy = Math.min(halfWidth, 0.5 - Math.abs(shiftY) - 0.012);

  const dx = Math.abs(fx + shiftX - 0.5) / hwx;
  const dy = Math.abs(fy + shiftY - 0.5) / hwy;
  const profX = dx < 1 ? Math.pow(1 - dx * dx, 0.55) : 0;
  const profY = dy < 1 ? Math.pow(1 - dy * dy, 0.55) : 0;

  const sign = ((ix + iy) & 1) === 0 ? 1 : -1;
  const waveY = Math.sin(Math.PI * fy);
  const waveX = Math.sin(Math.PI * fx);

  const hv = profX * (0.5 + 0.5 * sign * waveY);
  const hh = profY * (0.5 - 0.5 * sign * waveX);

  // Fine fiber striations running along each thread.
  const fiberX = profX * 0.04 * Math.sin((fx + shiftX - 0.5) * TAU * 2 + shiftY * 9);
  const fiberY = profY * 0.04 * Math.sin((fy + shiftY - 0.5) * TAU * 2 - shiftX * 9);

  return Math.max(hv + (hv >= hh ? fiberX : 0), hh + (hh > hv ? fiberY : 0));
}

// ----------------------------------------------------------------------------
// 1. Corrugated galvanized roof (1024)
// ----------------------------------------------------------------------------

function createCorrugatedRoof(): PBRMaterialSet {
  const S = 1024;
  const RIBS = 16;
  const seed = 0x1a2b3c4d;
  const seams = [0.25, 0.75];
  // Screw heads sit on rib crests adjacent to the panel seams.
  const screwCols = [0, 3, 4, 7, 8, 11, 12, 15].map((m) => (m + 0.25) / RIBS);
  const screwRows = [0.09, 0.34, 0.59, 0.84];

  const albedo = new Uint8ClampedArray(S * S * 4);
  const height = new Float32Array(S * S);
  const rough = new Float32Array(S * S);

  for (let y = 0; y < S; y++) {
    const v = (y + 0.5) / S;
    for (let x = 0; x < S; x++) {
      const u = (x + 0.5) / S;
      const i = y * S + x;
      const o = i * 4;

      // Sinusoidal ribbing across u.
      const ang = TAU * RIBS * u;
      const sw = Math.sin(ang);
      const cw = Math.cos(ang);
      const ribH = 0.5 + 0.5 * sw;
      const valley = 1 - ribH;

      // Zinc spangle, large weathering, vertical (v) streaks, rust & grime.
      const nSpangle = fbm(u, v, 40, 40, 2, seed + 11);
      const nSpangle2 = fbm(u, v, 19, 26, 2, seed + 23);
      const nPatch = fbm(u, v, 5, 5, 3, seed + 31);
      const nStreak = fbm(u, v, 28, 3, 3, seed + 41, 0.58);
      const nRust = fbm(u, v, 7, 7, 3, seed + 53);
      const nDust = fbm(u, v, 9, 9, 2, seed + 67);

      // Lap seams between overlapping sheets (seam lines at u = 0.25, 0.75).
      let lip = 0;
      let seamShadow = 0;
      for (let s = 0; s < seams.length; s++) {
        const d = wrapDelta(u - seams[s]);
        const l = smoothstep(0.0, 0.006, d) * (1 - smoothstep(0.028, 0.052, d));
        if (l > lip) lip = l;
        const g = Math.exp(-Math.pow((d - 0.003) / 0.0045, 2));
        if (g > seamShadow) seamShadow = g;
      }

      // Nearest screw column.
      let ci = 0;
      let dxCol = 1;
      for (let c = 0; c < screwCols.length; c++) {
        const dx = wrapDelta(u - screwCols[c]);
        if (Math.abs(dx) < Math.abs(dxCol)) {
          dxCol = dx;
          ci = c;
        }
      }

      let screwDome = 0;
      let screwDark = 0;
      let screwHi = 0;
      let halo = 0;
      let streak = 0;
      if (Math.abs(dxCol) < 0.036) {
        const rHead = 0.0085;
        for (let ri = 0; ri < screwRows.length; ri++) {
          const row = screwRows[ri];
          const dys = wrapDelta(v - row);

          // Fastener head + corrosion halo.
          if (Math.abs(dxCol) < rHead * 2.4) {
            const rr = Math.sqrt(dxCol * dxCol + dys * dys) / rHead;
            if (rr < 1) {
              const dome = 1 - rr * rr;
              if (dome > screwDome) screwDome = dome;
              const dark = 1 - smoothstep(0.72, 1.0, rr);
              if (dark > screwDark) screwDark = dark;
              const hx = (dxCol + 0.0028) / rHead;
              const hy = (dys + 0.0028) / rHead;
              const hi = Math.exp(-(hx * hx + hy * hy) / 0.09) * dark;
              if (hi > screwHi) screwHi = hi;
            }
            if (rr > 0.85 && rr < 2.2) {
              const hl = Math.exp(-Math.pow((rr - 1.08) / 0.42, 2));
              if (hl > halo) halo = hl;
            }
          }

          // Rust streak draining downward (increasing v) from each fastener.
          const dv = mod1(v - row);
          const len = 0.1 + 0.11 * hash2(ci, ri, seed + 7);
          if (dv > 0.008 && dv < len) {
            const str = 0.3 + 0.6 * hash2(ci + 31, ri + 17, seed + 19);
            const width = 0.0035 + 0.011 * (dv / len) + 0.002 * (nStreak - 0.5);
            const across = 1 - smoothstep(0.25, 1.0, Math.abs(dxCol) / Math.max(width, 0.001));
            const env = smoothstep(0.008, 0.022, dv) * (1 - smoothstep(len * 0.5, len, dv));
            const sn = clamp01(0.45 + 0.85 * (nStreak - 0.5) + 0.25 * str);
            streak += str * across * env * sn;
          }
        }
        if (streak > 1) streak = 1;
      }

      const seamDist = Math.min(Math.abs(wrapDelta(u - 0.25)), Math.abs(wrapDelta(u - 0.75)));
      const seamProx = Math.exp(-Math.pow(seamDist / 0.04, 2));

      // Rust: patches biased toward seams and rib valleys, plus streaks/halos.
      const rustBase = nRust * 0.72 + nPatch * 0.16 + nStreak * 0.12;
      const patchRust = smoothstep(0.6, 0.8, rustBase) * (0.3 + 0.7 * seamProx) * (0.35 + 0.65 * valley);
      const rust = clamp01(
        patchRust * 0.85 + streak * 0.92 + halo * (0.38 + 0.35 * nStreak) * (0.55 + 0.45 * seamProx),
      );
      const grime = smoothstep(0.55, 0.82, nDust) * (0.4 + 0.6 * seamProx);

      // Galvanized steel base with zinc spangle variation, cool blue-grey.
      const sp = clamp01(
        0.5 + 0.85 * (nSpangle - 0.5) + 0.45 * (nSpangle2 - 0.5) + 0.3 * (nPatch - 0.5),
      );
      let cr = lerp(124, 180, sp);
      let cg = lerp(134, 189, sp);
      let cb = lerp(142, 196, sp);

      // Baked directional rib shading (light from -u) so the ribbing also
      // reads clearly in the base color map, not only in the normal map.
      const shade = 0.87 + 0.15 * cw + 0.07 * ribH + 0.03 * valley;
      cr *= shade;
      cg *= shade;
      cb *= shade;

      const gk = 1 - 0.14 * grime;
      cr *= gk;
      cg *= gk;
      cb *= gk;

      const rc = clamp01(
        0.5 + 0.9 * (nStreak - 0.5) + 0.5 * (nPatch - 0.5) + 0.3 * (nSpangle - 0.5),
      );
      const rrust = lerp(84, 158, rc);
      const grust = lerp(42, 88, rc);
      const brust = lerp(24, 40, rc);
      const rk = rust * 0.93;
      cr = lerp(cr, rrust, rk);
      cg = lerp(cg, grust, rk);
      cb = lerp(cb, brust, rk);

      // Seam groove shadow + darker overlap lip.
      const seamK = 1 - 0.58 * seamShadow - 0.08 * lip;
      cr *= seamK;
      cg *= seamK;
      cb *= seamK;

      // Fastener head (dark zinc/iron) with a specular-ish highlight.
      cr = lerp(cr, 78, screwDark * 0.9);
      cg = lerp(cg, 80, screwDark * 0.9);
      cb = lerp(cb, 83, screwDark * 0.9);
      const hi = 46 * screwHi;
      cr += hi;
      cg += hi;
      cb += hi;

      albedo[o] = cr;
      albedo[o + 1] = cg;
      albedo[o + 2] = cb;
      albedo[o + 3] = 255;

      let h = 0.16 + 0.62 * ribH + 0.085 * lip - 0.15 * seamShadow;
      h += 0.022 * (nPatch - 0.5) + 0.01 * (nSpangle2 - 0.5);
      h += 0.016 * (nStreak - 0.5) * (0.5 + 0.5 * rust);
      h += 0.07 * screwDome - 0.022 * halo * (1 - screwDome);
      h -= 0.006 * streak;
      height[i] = clamp01(h);

      // Roughness: sheen variation across the sheet (smoother ribs/spangles),
      // much rougher rust/grime, glossy nail heads.
      let ro = lerp(0.26, 0.44, nPatch) + 0.12 * (nSpangle2 - 0.5) + 0.06 * (nSpangle - 0.5);
      ro += 0.06 * valley + 0.08 * grime;
      ro = lerp(ro, 0.9, clamp01(rust * 0.92));
      ro += 0.2 * seamShadow;
      ro = lerp(ro, 0.4, screwDark * 0.85);
      ro -= 0.06 * screwHi;
      rough[i] = clamp01(ro);
    }
  }

  return buildMaterialSet(S, albedo, height, rough, 2.6);
}

// ----------------------------------------------------------------------------
// 2. Weathered timber planks (1024)
// ----------------------------------------------------------------------------

interface WoodBoard {
  seed: number;
  tone: number;
  joint: number;
  grainPhase: number;
  knots: Array<{ u: number; y: number; rx: number; ry: number }>;
}

function createWoodPlank(): PBRMaterialSet {
  const S = 1024;
  const seed = 0x51c3a7;
  const BOARDS = 6;
  const jointBase = [0.18, 0.63, 0.36, 0.86, 0.09, 0.54];

  const boards: WoodBoard[] = [];
  for (let b = 0; b < BOARDS; b++) {
    const rng = makeRng(seed + b * 7919);
    const tone = rng();
    const joint = mod1(jointBase[b % jointBase.length] + (rng() - 0.5) * 0.05);
    const grainPhase = rng();
    const knotCount = Math.floor(rng() * 3);
    const knots: WoodBoard['knots'] = [];
    for (let k = 0; k < knotCount; k++) {
      const rx = 0.022 + rng() * 0.03;
      const ry = rx * BOARDS * (0.3 + rng() * 0.18);
      knots.push({
        u: mod1(joint + 0.14 + rng() * 0.72),
        y: 0.3 + rng() * 0.4,
        rx,
        ry,
      });
    }
    boards.push({ seed: seed + b * 977 + 13, tone, joint, grainPhase, knots });
  }

  const albedo = new Uint8ClampedArray(S * S * 4);
  const height = new Float32Array(S * S);
  const rough = new Float32Array(S * S);

  for (let y = 0; y < S; y++) {
    const v = (y + 0.5) / S;
    const vv = v * BOARDS;
    const bi = Math.floor(vv) % BOARDS;
    const yl = vv - Math.floor(vv);
    const cfg = boards[bi];
    const bseed = cfg.seed;
    const tone = cfg.tone;

    for (let x = 0; x < S; x++) {
      const u = (x + 0.5) / S;
      const i = y * S + x;
      const o = i * 4;

      // Butt joint position on this board (toroidal in u).
      const rv = wrapDelta(u - cfg.joint);
      const ab = Math.abs(rv);
      const seg = rv >= 0 ? 1 : 0;

      const warp = fbmU(u, 4, 2, bseed + 5) - 0.5;
      const fiber = fbm(u, yl, 26, 20, 2, bseed + 33);
      const grainAmp = fbm(u, yl, 6, 3, 2, bseed + 47);
      const crackN = fbm(u, yl, 5, 24, 2, bseed + 55);
      const weather = fbm(u, v, 4, 4, 3, seed + 71);

      // Knots warp the grain and add concentric rings.
      let knotWarp = 0;
      let knotMask = 0;
      let knotRing = 0;
      let knotCore = 0;
      for (let k = 0; k < cfg.knots.length; k++) {
        const kn = cfg.knots[k];
        const dxk = wrapDelta(u - kn.u);
        const dyk = yl - kn.y;
        const q = Math.sqrt((dxk / kn.rx) * (dxk / kn.rx) + (dyk / kn.ry) * (dyk / kn.ry));
        if (q < 2.4) {
          const fall = Math.exp(-q * q * 0.55);
          if (fall > knotWarp) knotWarp = fall;
          const inside = 1 - smoothstep(0.72, 1.05, q);
          if (inside > knotMask) knotMask = inside;
          const ring = inside * (0.5 + 0.5 * Math.sin(q * 13));
          if (ring > knotRing) knotRing = ring;
          const core = 1 - smoothstep(0, 0.5, q);
          if (core > knotCore) knotCore = core;
        }
      }

      // Long grain bands along u (15 bands per board, wobbled + knot-swirled).
      const gy = yl * 15 + warp * 2.4 + knotWarp * 1.8 + seg * 0.41 + cfg.grainPhase;
      const sAbs = Math.abs(Math.sin(Math.PI * gy));
      const darkLine = Math.pow(1 - sAbs, 3);
      const lightLine = Math.pow(sAbs, 2);

      // Board gaps and butt-joint gap.
      const edge = Math.min(yl, 1 - yl);
      const gapCore = 1 - smoothstep(0, 0.013, edge);
      const edgeRound = smoothstep(0, 0.085, edge);
      const jointGap = 1 - smoothstep(0, 0.0045, ab);
      const jointShade = 1 - smoothstep(0, 0.016, ab);

      // Weather cracks: thin fissures stretched along the grain.
      const crackRaw = crackN + 0.1 * (darkLine - 0.3) + 0.05 * (grainAmp - 0.5);
      const crack =
        smoothstep(0.655, 0.7, crackRaw) * smoothstep(0.015, 0.03, edge) * (1 - knotMask * 0.6);

      // Nail heads flanking each butt joint (two per side, top/bottom).
      let nailHead = 0;
      let nailDark = 0;
      let nailHi = 0;
      let nailRust = 0;
      const rN = 0.0052;
      for (let si = 0; si < 2; si++) {
        const sgn = si === 0 ? -1 : 1;
        const dxn = wrapDelta(u - (cfg.joint + sgn * 0.034));
        for (let ni = 0; ni < 2; ni++) {
          const ny = ni === 0 ? 0.3 : 0.7;
          const dyn = (yl - ny) / BOARDS;
          const dn = Math.sqrt(dxn * dxn + dyn * dyn) / rN;
          if (dn < 1) {
            const a = 1 - smoothstep(0.78, 1.0, dn);
            if (a > nailHead) nailHead = a;
            const dk = a * (0.6 + 0.4 * smoothstep(0.55, 1.0, dn));
            if (dk > nailDark) nailDark = dk;
            const hx = (dxn + 0.0016) / rN;
            const hy = (dyn + 0.0016) / rN;
            const hh = Math.exp(-(hx * hx + hy * hy) / 0.1) * a;
            if (hh > nailHi) nailHi = hh;
          } else if (dn < 2.8) {
            const ru = Math.exp(-Math.pow((dn - 1.05) / 0.55, 2));
            if (ru > nailRust) nailRust = ru;
          }
        }
      }

      // Base weathered timber per board, sun-bleaching toward pale grey-tan.
      let cr = lerp(98, 152, tone);
      let cg = lerp(76, 122, tone);
      let cb = lerp(56, 92, tone);

      const bleach = clamp01(0.2 + 0.75 * (weather - 0.35) + 0.25 * (tone - 0.5));
      cr = lerp(cr, 176, bleach * 0.5);
      cg = lerp(cg, 160, bleach * 0.5);
      cb = lerp(cb, 136, bleach * 0.5);

      const fl = (fiber - 0.5) * 30;
      cr += fl;
      cg += fl * 0.9;
      cb += fl * 0.8;

      const grainAmt = clamp01(darkLine * (0.45 + 0.75 * grainAmp));
      const gline = clamp01(grainAmt * 0.72 + crack * 0.85);
      cr = lerp(cr, 46, gline);
      cg = lerp(cg, 34, gline);
      cb = lerp(cb, 24, gline);

      const hl = lightLine * (grainAmp - 0.35) * 18;
      cr += hl;
      cg += hl;
      cb += hl * 0.85;

      // Knots: dark resinous rings with a dense core.
      const kAmt = clamp01(knotMask * (0.58 + 0.34 * knotRing) + knotCore * 0.3);
      cr = lerp(cr, 66, kAmt);
      cg = lerp(cg, 44, kAmt);
      cb = lerp(cb, 28, kAmt);

      // Slight tone step across the butt joint.
      const segK = seg === 1 ? 1.03 : 0.975;
      cr *= segK;
      cg *= segK;
      cb *= segK;

      const js = 1 - 0.2 * jointShade * (1 - jointGap);
      cr *= js;
      cg *= js;
      cb *= js;

      // Rust blooming around iron nails.
      const nrk = nailRust * 0.55 * (1 - nailHead * 0.5);
      cr = lerp(cr, 126, nrk);
      cg = lerp(cg, 70, nrk);
      cb = lerp(cb, 36, nrk);

      // Dark voids in the gaps.
      const gapK = clamp01(gapCore * 0.92 + jointGap * 0.92);
      cr = lerp(cr, 24, gapK);
      cg = lerp(cg, 19, gapK);
      cb = lerp(cb, 15, gapK);

      // Iron nail head + highlight.
      cr = lerp(cr, 52, nailDark);
      cg = lerp(cg, 50, nailDark);
      cb = lerp(cb, 48, nailDark);
      const nHi = 80 * nailHi;
      cr += nHi;
      cg += nHi * 0.98;
      cb += nHi * 0.94;

      albedo[o] = cr;
      albedo[o + 1] = cg;
      albedo[o + 2] = cb;
      albedo[o + 3] = 255;

      let ro = 0.68 + 0.14 * (1 - tone) + 0.07 * (fiber - 0.5) + 0.06 * bleach;
      ro += 0.07 * grainAmt + 0.05 * crack;
      ro = lerp(ro, 0.66, knotMask * 0.5);
      ro = lerp(ro, 0.86, nrk * 0.8);
      ro = lerp(ro, 0.4, nailDark * 0.9);
      ro = lerp(ro, 0.95, gapK);
      rough[i] = clamp01(ro);

      let h = 0.55 + 0.04 * (tone - 0.5) + 0.055 * (fiber - 0.5);
      h += 0.004 * (grainAmp - 0.5);
      h -= 0.07 * darkLine * grainAmp + 0.22 * crack;
      h += 0.03 * knotMask - 0.05 * knotCore;
      h -= 0.12 * (1 - edgeRound);
      h -= 0.34 * gapCore + 0.3 * jointGap;
      h -= 0.03 * jointShade * (1 - jointGap);
      h += 0.06 * nailHead - 0.025 * nailRust * (1 - nailHead);
      height[i] = clamp01(h);
    }
  }

  return buildMaterialSet(S, albedo, height, rough, 2.0);
}

// ----------------------------------------------------------------------------
// 3. Woven burlap sandbag (512)
// ----------------------------------------------------------------------------

function createBurlapSandbag(): PBRMaterialSet {
  const S = 512;
  const seed = 0x5a17b3c;
  const N = 48;
  const albedo = new Uint8ClampedArray(S * S * 4);
  const height = new Float32Array(S * S);
  const rough = new Float32Array(S * S);

  for (let y = 0; y < S; y++) {
    const v = (y + 0.5) / S;
    for (let x = 0; x < S; x++) {
      const u = (x + 0.5) / S;
      const i = y * S + x;
      const o = i * 4;

      const wobX = fbm(u, v, 10, 10, 2, seed + 3) - 0.5;
      const wobY = fbm(u, v, 10, 10, 2, seed + 7) - 0.5;
      const thick = fbm(u, v, 22, 22, 2, seed + 13);
      const batch = fbm(u, v, 5, 5, 2, seed + 77);
      const threadTone = fbm(u, v, 30, 30, 1, seed + 61);
      const dustN = fbm(u, v, 5, 5, 3, seed + 91);

      const halfW = 0.415 + 0.035 * (thick - 0.5);
      const wH = clamp01(weaveHeight(u, v, N, halfW, wobX * 0.14, wobY * 0.14));

      // Jute: dark raw gaps, pale worn thread crowns.
      const weaveLum = clamp01(0.1 + 1.05 * Math.pow(wH, 0.85));
      let cr = lerp(66, 194, weaveLum);
      let cg = lerp(50, 168, weaveLum);
      let cb = lerp(32, 116, weaveLum);

      const tint = (0.88 + 0.24 * batch) * (0.9 + 0.2 * threadTone);
      cr *= tint;
      cg *= tint;
      cb *= tint;

      // Stitched seam band running horizontally across the tile at v = 0.5.
      const dvS = wrapDelta(v - 0.5);
      const ad = Math.abs(dvS);
      const seamBand = 1 - smoothstep(0.014, 0.028, ad);
      const crease = Math.exp(-Math.pow(dvS / 0.0055, 2));
      const rowBand = Math.exp(-Math.pow((ad - 0.0115) / 0.0038, 2));
      const su = mod1(u * 20 + (dvS > 0 ? 0 : 0.5));
      const dash = smoothstep(0.08, 0.14, su) * (1 - smoothstep(0.58, 0.64, su));
      const stitch = rowBand * dash;

      const seamK = 1 - 0.12 * seamBand;
      cr *= seamK;
      cg *= seamK;
      cb *= seamK;
      cr = lerp(cr, cr * 0.48, crease);
      cg = lerp(cg, cg * 0.48, crease);
      cb = lerp(cb, cb * 0.48, crease);

      cr = lerp(cr, 78, stitch * 0.92);
      cg = lerp(cg, 58, stitch * 0.92);
      cb = lerp(cb, 36, stitch * 0.92);

      // Sandy dust settled into the weave valleys and broad patches.
      const dust = smoothstep(0.5, 0.74, dustN + 0.16 * (1 - wH) + 0.05 * (batch - 0.5));
      const dustAmt = dust * 0.55 * (1 - stitch * 0.5);
      cr = lerp(cr, 198, dustAmt);
      cg = lerp(cg, 180, dustAmt);
      cb = lerp(cb, 140, dustAmt);

      albedo[o] = cr;
      albedo[o + 1] = cg;
      albedo[o + 2] = cb;
      albedo[o + 3] = 255;

      let hf = wH * 0.86;
      hf = lerp(hf, 0.42 + 0.3 * hf, seamBand);
      hf -= 0.16 * crease;
      hf += 0.2 * stitch;
      hf += 0.04 * dust * (1 - wH);
      height[i] = clamp01(hf);

      let ro = 0.84 + 0.05 * (1 - wH) + 0.05 * (batch - 0.5) + 0.04 * (weaveLum - 0.5);
      ro = lerp(ro, 0.82, stitch * 0.8);
      ro = lerp(ro, 0.96, dust * 0.7);
      ro = lerp(ro, 0.95, crease * 0.6);
      rough[i] = clamp01(ro);
    }
  }

  return buildMaterialSet(S, albedo, height, rough, 0.9);
}

// ----------------------------------------------------------------------------
// 4. Sun-faded bazaar awning cloth (512)
// ----------------------------------------------------------------------------

interface ClothColor {
  deep: [number, number, number];
  faded: [number, number, number];
}

function createBazaarCloth(): PBRMaterialSet {
  const S = 512;
  const seed = 0x7b4a11d;
  const N = 64;
  const STRIPES = 8;
  // Vertical awning stripes cycling the four bazaar dyes; each stripe is
  // faded from its deep dye toward a sun-bleached version.
  const palette: ClothColor[] = [
    { deep: [171, 82, 54], faded: [225, 158, 122] }, // terracotta
    { deep: [182, 128, 48], faded: [232, 196, 124] }, // ochre
    { deep: [142, 44, 52], faded: [202, 108, 106] }, // crimson
    { deep: [48, 58, 104], faded: [114, 130, 172] }, // indigo
    { deep: [171, 82, 54], faded: [225, 158, 122] }, // terracotta
    { deep: [142, 44, 52], faded: [202, 108, 106] }, // crimson
    { deep: [182, 128, 48], faded: [232, 196, 124] }, // ochre
    { deep: [48, 58, 104], faded: [114, 130, 172] }, // indigo
  ];

  const albedo = new Uint8ClampedArray(S * S * 4);
  const height = new Float32Array(S * S);
  const rough = new Float32Array(S * S);

  for (let y = 0; y < S; y++) {
    const v = (y + 0.5) / S;
    for (let x = 0; x < S; x++) {
      const u = (x + 0.5) / S;
      const i = y * S + x;
      const o = i * 4;

      // Stripe cell.
      const sfTotal = u * STRIPES;
      const si = Math.min(STRIPES - 1, Math.floor(sfTotal));
      const sf = sfTotal - si;
      const bd = Math.min(sf, 1 - sf) / STRIPES; // uv distance to panel seam

      // Fine plain weave with gentle lane wobble.
      const wobX = fbm(u, v, 9, 9, 2, seed + 3) - 0.5;
      const wobY = fbm(u, v, 9, 9, 2, seed + 7) - 0.5;
      const thick = fbm(u, v, 34, 34, 1, seed + 13) - 0.5;
      const wH = clamp01(weaveHeight(u, v, N, 0.445 + 0.035 * thick, wobX * 0.1, wobY * 0.1));

      // Large sun-bleach patches + gentle v-band fade, plus soft drape folds.
      const sun = fbm(u, v, 3, 3, 3, seed + 5);
      const stainN = fbm(u, v, 6, 6, 2, seed + 29);
      const threadTone = fbm(u, v, 40, 40, 1, seed + 61) - 0.5;
      const foldWarp = fbm(u, v, 2, 3, 2, seed + 13) - 0.5;
      const fold = 0.5 + 0.5 * Math.sin(TAU * (u * 2 + v) + foldWarp * 4.5);
      const vBand = 0.5 + 0.5 * Math.cos(TAU * v);
      const fade = clamp01(0.02 + (sun * 0.8 + vBand * 0.2 - 0.16) * 1.7);

      const pal = palette[si];
      let cr = lerp(pal.deep[0], pal.faded[0], fade);
      let cg = lerp(pal.deep[1], pal.faded[1], fade);
      let cb = lerp(pal.deep[2], pal.faded[2], fade);

      // Chalky sun-bleach where exposure is strongest.
      const chalk = smoothstep(0.72, 1.0, fade) * 0.32;
      cr = lerp(cr, 226, chalk);
      cg = lerp(cg, 210, chalk);
      cb = lerp(cb, 184, chalk);

      // Stitched panel seam between stripes (uniform dashes tile across u).
      const seamBand = 1 - smoothstep(0.0028, 0.0075, bd);
      const crease = Math.exp(-Math.pow(bd / 0.0017, 2));
      const rowBand = Math.exp(-Math.pow((bd - 0.0052) / 0.0015, 2));
      const sv = mod1(v * 26);
      const dash = smoothstep(0.1, 0.16, sv) * (1 - smoothstep(0.56, 0.62, sv));
      const stitch = rowBand * dash;

      const lum = (0.74 + 0.42 * wH) * (0.94 + 0.1 * (fold - 0.5)) * (1 + 0.1 * threadTone);
      cr *= lum;
      cg *= lum;
      cb *= lum;

      const seamK = 1 - 0.09 * seamBand - 0.42 * crease;
      cr *= seamK;
      cg *= seamK;
      cb *= seamK;

      cr = lerp(cr, 70, stitch * 0.86);
      cg = lerp(cg, 58, stitch * 0.86);
      cb = lerp(cb, 48, stitch * 0.86);

      // Dusty desert staining.
      const dust = smoothstep(0.6, 0.84, stainN + 0.1 * (1 - wH)) * 0.2;
      cr = lerp(cr, 204, dust);
      cg = lerp(cg, 188, dust);
      cb = lerp(cb, 158, dust);

      albedo[o] = cr;
      albedo[o + 1] = cg;
      albedo[o + 2] = cb;
      albedo[o + 3] = 255;

      let h = 0.24 + 0.36 * wH + 0.16 * fold;
      h -= 0.1 * crease;
      h += 0.16 * stitch;
      h += 0.015 * dust;
      height[i] = clamp01(h);

      let ro = 0.8 + 0.09 * fade + 0.06 * (1 - wH) + 0.05 * (fold - 0.5);
      ro += 0.06 * (dust / 0.2) + 0.08 * crease;
      ro = lerp(ro, 0.78, stitch * 0.85);
      rough[i] = clamp01(ro);
    }
  }

  return buildMaterialSet(S, albedo, height, rough, 1.2);
}

// ----------------------------------------------------------------------------
// Public factory
// ----------------------------------------------------------------------------

export function createPropPbr(): Pick<
  TextureRegistry,
  'corrugated_roof' | 'wood_plank' | 'burlap_sandbag' | 'bazaar_cloth'
> {
  return {
    corrugated_roof: createCorrugatedRoof(),
    wood_plank: createWoodPlank(),
    burlap_sandbag: createBurlapSandbag(),
    bazaar_cloth: createBazaarCloth(),
  };
}

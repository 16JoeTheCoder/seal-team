// ============================================================================
// SANDLINE: BLACK DUST — Cycle 5 / B3: Volumetrics
// Soft depth-faded procedural billboard smoke / fire / dust.
// Deterministic (zero Math.random), pooled sprites (<= 160 live), cheap
// per-emitter state driven by SimState. Textures are generated once on a
// 256px browser canvas with seeded value-noise FBM.
// ============================================================================

import * as THREE from 'three';
import type { SimState } from '../../sim/types';
import { ROOF_HEIGHT } from '../../sim/config';
import type { VolumetricsAPI } from './types';

// ----------------------------------------------------------------------------
// Deterministic PRNG (mulberry32) — never Math.random
// ----------------------------------------------------------------------------

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Stable per-emitter phase from a string key (FNV-1a). */
function hashPhase(key: string): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (((h >>> 0) % 4096) / 4096) * Math.PI * 2;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

// ----------------------------------------------------------------------------
// Procedural canvas textures (256px, seeded value-noise FBM)
// ----------------------------------------------------------------------------

const TEX_SIZE = 256;

/** Tileable value noise on a size×size lattice, smoothstep-interpolated. */
function makeValueNoise(rng: () => number, size: number): (x: number, y: number) => number {
  const grid = new Float32Array(size * size);
  for (let i = 0; i < grid.length; i++) grid[i] = rng();
  return (x: number, y: number) => {
    const gx = x * size;
    const gy = y * size;
    const x0 = Math.floor(gx);
    const y0 = Math.floor(gy);
    const fx = gx - x0;
    const fy = gy - y0;
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const xa = ((x0 % size) + size) % size;
    const xb = (xa + 1) % size;
    const ya = ((y0 % size) + size) % size;
    const yb = (ya + 1) % size;
    const v00 = grid[ya * size + xa];
    const v10 = grid[ya * size + xb];
    const v01 = grid[yb * size + xa];
    const v11 = grid[yb * size + xb];
    return lerp(lerp(v00, v10, sx), lerp(v01, v11, sx), sy);
  };
}

/** 4-octave FBM in [0,1]. */
function fbm(noise: (x: number, y: number) => number, x: number, y: number): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let o = 0; o < 4; o++) {
    sum += noise(x * freq, y * freq) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.13;
  }
  return sum / norm;
}

function canvasTexture(draw: (data: Uint8ClampedArray) => void): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = TEX_SIZE;
  canvas.height = TEX_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('volumetrics: 2d canvas context unavailable');
  const img = ctx.createImageData(TEX_SIZE, TEX_SIZE);
  draw(img.data);
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

/** Soft curled smoke puff: radial falloff × domain-warped FBM wisps. */
function makeSmokeTexture(rng: () => number): THREE.CanvasTexture {
  const n1 = makeValueNoise(rng, 16);
  const n2 = makeValueNoise(rng, 32);
  return canvasTexture((data) => {
    for (let py = 0; py < TEX_SIZE; py++) {
      for (let px = 0; px < TEX_SIZE; px++) {
        const u = px / TEX_SIZE;
        const v = py / TEX_SIZE;
        const nx = (u - 0.5) * 2;
        const ny = (v - 0.5) * 2;
        const r = Math.sqrt(nx * nx + ny * ny);
        // Domain warp gives the curled / billowing look.
        const wx = fbm(n1, u * 2.4 + 3.7, v * 2.4 + 1.3) - 0.5;
        const wy = fbm(n1, u * 2.4 + 9.2, v * 2.4 + 6.1) - 0.5;
        const wisp = fbm(n2, u * 3.2 + wx * 1.4, v * 3.2 + wy * 1.4);
        const radial = Math.pow(clamp01(1 - r), 1.7);
        const alpha = radial * (0.45 + 0.55 * wisp);
        const shade = 226 + Math.floor(wisp * 26);
        const i = (py * TEX_SIZE + px) * 4;
        data[i] = shade;
        data[i + 1] = shade;
        data[i + 2] = shade + 3;
        data[i + 3] = Math.floor(clamp01(alpha) * 255);
      }
    }
  });
}

/** Fire puff: white-hot core → yellow → orange → deep ember edge. */
function makeFireTexture(rng: () => number): THREE.CanvasTexture {
  const n = makeValueNoise(rng, 24);
  return canvasTexture((data) => {
    for (let py = 0; py < TEX_SIZE; py++) {
      for (let px = 0; px < TEX_SIZE; px++) {
        const u = px / TEX_SIZE;
        const v = py / TEX_SIZE;
        const nx = (u - 0.5) * 2;
        const ny = (v - 0.5) * 2;
        const r = Math.sqrt(nx * nx + ny * ny);
        const flick = fbm(n, u * 4.1, v * 4.1);
        const core = clamp01(1 - r * (0.9 + flick * 0.35));
        const t = Math.pow(core, 1.35);
        // Warm gradient stops.
        let cr: number;
        let cg: number;
        let cb: number;
        if (t > 0.72) {
          const k = (t - 0.72) / 0.28;
          cr = 255;
          cg = lerp(214, 252, k);
          cb = lerp(96, 214, k);
        } else if (t > 0.38) {
          const k = (t - 0.38) / 0.34;
          cr = 255;
          cg = lerp(96, 214, k);
          cb = lerp(22, 96, k);
        } else {
          const k = t / 0.38;
          cr = lerp(96, 255, k);
          cg = lerp(18, 96, k);
          cb = lerp(6, 22, k);
        }
        const alpha = Math.pow(clamp01(1 - r), 1.5) * (0.7 + 0.3 * flick);
        const i = (py * TEX_SIZE + px) * 4;
        data[i] = cr;
        data[i + 1] = cg;
        data[i + 2] = cb;
        data[i + 3] = Math.floor(clamp01(alpha) * 255);
      }
    }
  });
}

/** Dust puff: gritty brown / ochre with high-frequency grain. */
function makeDustTexture(rng: () => number): THREE.CanvasTexture {
  const n1 = makeValueNoise(rng, 20);
  const n2 = makeValueNoise(rng, 64);
  return canvasTexture((data) => {
    for (let py = 0; py < TEX_SIZE; py++) {
      for (let px = 0; px < TEX_SIZE; px++) {
        const u = px / TEX_SIZE;
        const v = py / TEX_SIZE;
        const nx = (u - 0.5) * 2;
        const ny = (v - 0.5) * 2;
        const r = Math.sqrt(nx * nx + ny * ny);
        const body = fbm(n1, u * 3.4 + 5.5, v * 3.4 + 2.2);
        const grit = n2(u * 7.3, v * 7.3);
        const radial = Math.pow(clamp01(1 - r), 1.45);
        const alpha = radial * (0.4 + 0.5 * body) * (0.72 + 0.28 * grit);
        const shade = 0.78 + body * 0.3 + (grit - 0.5) * 0.16;
        const i = (py * TEX_SIZE + px) * 4;
        data[i] = Math.floor(clamp01(0.69 * shade) * 255);
        data[i + 1] = Math.floor(clamp01(0.575 * shade) * 255);
        data[i + 2] = Math.floor(clamp01(0.415 * shade) * 255);
        data[i + 3] = Math.floor(clamp01(alpha) * 255);
      }
    }
  });
}

// ----------------------------------------------------------------------------
// Pooled billboard particles
// ----------------------------------------------------------------------------

type PuffKind = 'smoke' | 'fire' | 'dust' | 'glow';

interface PuffSpec {
  kind: PuffKind;
  x: number;
  y: number;
  z: number;
  vx?: number;
  vy?: number;
  vz?: number;
  ttl: number;
  scale: number;
  growth?: number;   // relative scale growth over lifetime
  opacity: number;   // peak opacity
  color?: number;    // tint (multiplies texture)
  spin?: number;     // rad/s billboard rotation
  swirl?: number;    // curl amplitude (world units/s)
  buoyancy?: number; // upward acceleration
  drag?: number;     // velocity damping per second
  wind?: number;     // wind influence factor
}

interface Puff {
  sprite: THREE.Sprite;
  mat: THREE.SpriteMaterial;
  active: boolean;
  seq: number;
  kind: PuffKind;
  age: number;
  ttl: number;
  vx: number;
  vy: number;
  vz: number;
  baseScale: number;
  growth: number;
  peakOpacity: number;
  spin: number;
  swirl: number;
  swirlFreq: number;
  phase: number;
  buoyancy: number;
  drag: number;
  wind: number;
}

interface Emitter {
  key: string;
  phase: number;
  acc: number;    // primary emission accumulator
  acc2: number;   // secondary emission accumulator
  age: number;    // seconds since emitter first seen
  lastSeen: number; // frame stamp of last observation
  done: boolean;  // one-shot (explosions) already fired
}

const MAX_SPRITES = 160;
const MAX_SMOKE_EMITTERS = 8;
const MAX_FIRE_EMITTERS = 6;

// Ambient wind (deterministic, gently veering with clock time).
const WIND_X = 0.55;
const WIND_Z = 0.22;

export function createVolumetrics(): VolumetricsAPI {
  const rng = mulberry32(0x5eed_b3);
  const group = new THREE.Group();
  group.name = 'volumetrics';

  const smokeTex = makeSmokeTexture(rng);
  const fireTex = makeFireTexture(rng);
  const dustTex = makeDustTexture(rng);

  const pool: Puff[] = [];
  const emitters = new Map<string, Emitter>();
  let seqCounter = 0;
  let frameStamp = 0;
  let disposed = false;

  function textureFor(kind: PuffKind): THREE.Texture {
    switch (kind) {
      case 'smoke': return smokeTex;
      case 'dust': return dustTex;
      case 'fire':
      case 'glow': return fireTex;
    }
  }

  function deactivate(p: Puff): void {
    p.active = false;
    p.sprite.visible = false;
  }

  /** Grab a free pooled sprite; at cap, recycle the oldest live one. */
  function acquire(): Puff {
    for (let i = 0; i < pool.length; i++) {
      if (!pool[i].active) return pool[i];
    }
    if (pool.length < MAX_SPRITES) {
      const mat = new THREE.SpriteMaterial({
        map: smokeTex,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        depthTest: true,
        blending: THREE.NormalBlending,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.visible = false;
      group.add(sprite);
      const p: Puff = {
        sprite,
        mat,
        active: false,
        seq: 0,
        kind: 'smoke',
        age: 0,
        ttl: 1,
        vx: 0,
        vy: 0,
        vz: 0,
        baseScale: 1,
        growth: 0,
        peakOpacity: 0,
        spin: 0,
        swirl: 0,
        swirlFreq: 1,
        phase: 0,
        buoyancy: 0,
        drag: 0,
        wind: 0,
      };
      pool.push(p);
      return p;
    }
    let oldest = pool[0];
    for (let i = 1; i < pool.length; i++) {
      if (pool[i].active && pool[i].seq < oldest.seq) oldest = pool[i];
    }
    deactivate(oldest);
    return oldest;
  }

  function spawnPuff(spec: PuffSpec): void {
    const p = acquire();
    p.active = true;
    p.seq = ++seqCounter;
    p.kind = spec.kind;
    p.age = 0;
    p.ttl = Math.max(0.05, spec.ttl);
    p.vx = spec.vx ?? 0;
    p.vy = spec.vy ?? 0;
    p.vz = spec.vz ?? 0;
    p.baseScale = spec.scale;
    p.growth = spec.growth ?? 0.6;
    p.peakOpacity = spec.opacity;
    p.spin = spec.spin ?? (rng() - 0.5) * 0.7;
    p.swirl = spec.swirl ?? 0;
    p.swirlFreq = 0.6 + rng() * 0.9;
    p.phase = rng() * Math.PI * 2;
    p.buoyancy = spec.buoyancy ?? 0;
    p.drag = spec.drag ?? 0.25;
    p.wind = spec.wind ?? 0;
    p.mat.map = textureFor(spec.kind);
    p.mat.blending = spec.kind === 'fire' || spec.kind === 'glow'
      ? THREE.AdditiveBlending
      : THREE.NormalBlending;
    p.mat.color.setHex(spec.color ?? 0xffffff);
    p.mat.rotation = rng() * Math.PI * 2;
    p.mat.opacity = 0;
    p.sprite.position.set(spec.x, spec.y, spec.z);
    p.sprite.scale.set(spec.scale, spec.scale, 1);
    p.sprite.visible = true;
  }

  // --------------------------------------------------------------------------
  // Emitter helpers
  // --------------------------------------------------------------------------

  function emitter(key: string): Emitter {
    let e = emitters.get(key);
    if (!e) {
      e = { key, phase: hashPhase(key), acc: 0, acc2: 0, age: 0, lastSeen: frameStamp, done: false };
      emitters.set(key, e);
    }
    e.lastSeen = frameStamp;
    return e;
  }

  /** Time-based emission with a hard per-frame safety cap. */
  function emit(e: Emitter, which: 'acc' | 'acc2', rate: number, dt: number, spawn: () => void): void {
    if (rate <= 0) return;
    e[which] += rate * dt;
    let guard = 0;
    while (e[which] >= 1 && guard < 8) {
      e[which] -= 1;
      guard++;
      spawn();
    }
    if (e[which] > 3) e[which] = 3;
  }

  function baseY(elevation: number): number {
    return elevation === 1 ? ROOF_HEIGHT : 0;
  }

  // --------------------------------------------------------------------------
  // Sim-state emitters
  // --------------------------------------------------------------------------

  function updateSmokeClouds(state: SimState, dt: number): void {
    const clouds = state.smokes;
    const count = Math.min(clouds.length, MAX_SMOKE_EMITTERS);
    for (let i = 0; i < count; i++) {
      const c = clouds[i];
      const e = emitter(`smoke:${c.id}`);
      e.age += dt;
      const life = c.maxTicks > 0 ? clamp01(c.ticksLeft / c.maxTicks) : 0;
      const strength = clamp01(life * 4); // fade emission near expiry
      const isDust = c.kind === 'MASONRY_DUST';
      const y0 = baseY(c.elevation);
      emit(e, 'acc', 6.5 * strength, dt, () => {
        const a = rng() * Math.PI * 2;
        const rr = Math.sqrt(rng()) * c.radius * 0.85;
        spawnPuff({
          kind: isDust ? 'dust' : 'smoke',
          x: c.x + Math.cos(a) * rr,
          y: y0 + 0.25 + rng() * 0.5,
          z: c.z + Math.sin(a) * rr,
          vx: (rng() - 0.5) * 0.35,
          vy: 0.45 + rng() * 0.5,
          vz: (rng() - 0.5) * 0.35,
          ttl: 3.2 + rng() * 2.2,
          scale: c.radius * (0.42 + rng() * 0.3),
          growth: 0.85,
          opacity: (isDust ? 0.34 : 0.38) * (0.6 + 0.4 * strength),
          color: isDust ? 0xffffff : 0xd6d2ca,
          swirl: 0.32,
          buoyancy: 0.12,
          drag: 0.35,
          wind: 0.8,
        });
      });
    }
  }

  function updateFirePools(state: SimState, dt: number, clockTime: number): void {
    const pools = state.firePools;
    const count = Math.min(pools.length, MAX_FIRE_EMITTERS);
    for (let i = 0; i < count; i++) {
      const f = pools[i];
      const e = emitter(`fire:${f.id}`);
      e.age += dt;
      const y0 = baseY(f.elevation);
      const life = clamp01(f.ticksLeft / 60); // die down over final 3s
      const strength = 0.35 + 0.65 * life;
      // Flames — additive, flickering, under-lit core.
      emit(e, 'acc', 11 * strength, dt, () => {
        const a = rng() * Math.PI * 2;
        const rr = Math.sqrt(rng()) * f.radius * 0.72;
        spawnPuff({
          kind: 'fire',
          x: f.x + Math.cos(a) * rr,
          y: y0 + 0.12 + rng() * 0.2,
          z: f.z + Math.sin(a) * rr,
          vx: (rng() - 0.5) * 0.3,
          vy: 1.1 + rng() * 1.1,
          vz: (rng() - 0.5) * 0.3,
          ttl: 0.45 + rng() * 0.5,
          scale: f.radius * (0.5 + rng() * 0.35),
          growth: 0.5,
          opacity: 0.85 * strength,
          swirl: 0.14,
          drag: 0.6,
          wind: 0.25,
        });
      });
      // Black smoke billows rising above the pool.
      emit(e, 'acc2', 3.2 * strength, dt, () => {
        const a = rng() * Math.PI * 2;
        const rr = Math.sqrt(rng()) * f.radius * 0.6;
        spawnPuff({
          kind: 'smoke',
          x: f.x + Math.cos(a) * rr,
          y: y0 + 0.8 + rng() * 0.5,
          z: f.z + Math.sin(a) * rr,
          vx: (rng() - 0.5) * 0.3,
          vy: 1.2 + rng() * 0.8,
          vz: (rng() - 0.5) * 0.3,
          ttl: 3 + rng() * 2,
          scale: f.radius * (0.6 + rng() * 0.4),
          growth: 1.1,
          opacity: 0.42 * strength,
          color: 0x26221e,
          swirl: 0.4,
          buoyancy: 0.25,
          drag: 0.3,
          wind: 1,
        });
      });
      // Ground glow flicker (cheap under-lit look).
      if (rng() < dt * 6) {
        spawnPuff({
          kind: 'glow',
          x: f.x,
          y: y0 + 0.08,
          z: f.z,
          ttl: 0.16,
          scale: f.radius * 1.7,
          growth: 0.1,
          opacity: 0.22 * strength * (0.75 + 0.25 * Math.sin(clockTime * 19 + e.phase)),
          color: 0xff8a2a,
          spin: 0,
          drag: 0,
        });
      }
    }
  }

  function updateTechnicals(state: SimState, dt: number): void {
    for (let i = 0; i < state.technicals.length; i++) {
      const t = state.technicals[i];
      if (!t.burning) continue;
      const e = emitter(`tech:${t.id}`);
      e.age += dt;
      emit(e, 'acc', 6, dt, () => {
        spawnPuff({
          kind: 'fire',
          x: t.x + (rng() - 0.5) * 1.2,
          y: 0.55 + rng() * 0.4,
          z: t.z + (rng() - 0.5) * 1.2,
          vx: (rng() - 0.5) * 0.3,
          vy: 1.2 + rng() * 0.9,
          vz: (rng() - 0.5) * 0.3,
          ttl: 0.4 + rng() * 0.45,
          scale: 0.8 + rng() * 0.6,
          growth: 0.5,
          opacity: 0.8,
          swirl: 0.15,
          drag: 0.6,
          wind: 0.25,
        });
      });
      emit(e, 'acc2', 4.5, dt, () => {
        spawnPuff({
          kind: 'smoke',
          x: t.x + (rng() - 0.5) * 1.1,
          y: 1.1 + rng() * 0.5,
          z: t.z + (rng() - 0.5) * 1.1,
          vx: (rng() - 0.5) * 0.3,
          vy: 1.3 + rng() * 0.8,
          vz: (rng() - 0.5) * 0.3,
          ttl: 3 + rng() * 2,
          scale: 1.1 + rng() * 0.8,
          growth: 1.1,
          opacity: 0.44,
          color: 0x211d1a,
          swirl: 0.42,
          buoyancy: 0.25,
          drag: 0.3,
          wind: 1,
        });
      });
    }
  }

  function updateHazards(state: SimState, dt: number): void {
    for (let i = 0; i < state.hazards.length; i++) {
      const h = state.hazards[i];
      if (h.kind !== 'PARKED_CAR' && h.kind !== 'FUEL_DRUM' && h.kind !== 'PROPANE_TANK') continue;
      if (h.state !== 'TRIGGERED' && h.state !== 'BURNING' && h.state !== 'DETONATED') continue;
      const e = emitter(`hazard:${h.id}`);
      e.age += dt;
      const y0 = baseY(h.elevation);
      if (h.state === 'TRIGGERED') {
        // Fuse hiss — thin wisp only.
        emit(e, 'acc', 2, dt, () => {
          spawnPuff({
            kind: 'smoke',
            x: h.x + (rng() - 0.5) * 0.4,
            y: y0 + 0.4,
            z: h.z + (rng() - 0.5) * 0.4,
            vy: 0.7 + rng() * 0.4,
            ttl: 1.4 + rng() * 0.8,
            scale: 0.45 + rng() * 0.3,
            growth: 0.9,
            opacity: 0.26,
            color: 0xcfcac2,
            swirl: 0.3,
            wind: 0.8,
          });
        });
      } else if (h.state === 'BURNING') {
        emit(e, 'acc', 6, dt, () => {
          spawnPuff({
            kind: 'fire',
            x: h.x + (rng() - 0.5) * 1.1,
            y: y0 + 0.2 + rng() * 0.3,
            z: h.z + (rng() - 0.5) * 1.1,
            vy: 1.1 + rng() * 1,
            ttl: 0.4 + rng() * 0.45,
            scale: 0.8 + rng() * 0.6,
            growth: 0.5,
            opacity: 0.82,
            swirl: 0.15,
            drag: 0.6,
            wind: 0.25,
          });
        });
        emit(e, 'acc2', 4, dt, () => {
          spawnPuff({
            kind: 'smoke',
            x: h.x + (rng() - 0.5) * 0.9,
            y: y0 + 1 + rng() * 0.5,
            z: h.z + (rng() - 0.5) * 0.9,
            vy: 1.3 + rng() * 0.8,
            ttl: 3 + rng() * 2,
            scale: 1.1 + rng() * 0.8,
            growth: 1.1,
            opacity: 0.42,
            color: 0x26221e,
            swirl: 0.42,
            buoyancy: 0.25,
            wind: 1,
          });
        });
      } else {
        // DETONATED — lingering plume that dies out ~15s after first seen.
        const rate = Math.max(0, 5 - e.age * 0.38);
        emit(e, 'acc', rate, dt, () => {
          spawnPuff({
            kind: 'smoke',
            x: h.x + (rng() - 0.5) * 1.4,
            y: y0 + 0.4 + rng() * 0.6,
            z: h.z + (rng() - 0.5) * 1.4,
            vy: 1 + rng() * 0.9,
            ttl: 3.5 + rng() * 2.5,
            scale: 1.4 + rng() * 1,
            growth: 1.2,
            opacity: 0.4,
            color: 0x35302a,
            swirl: 0.45,
            buoyancy: 0.22,
            wind: 1,
          });
        });
      }
    }
  }

  function updateCasRuns(state: SimState, dt: number): void {
    for (let i = 0; i < state.casRuns.length; i++) {
      const run = state.casRuns[i];
      if (run.countdownTicks > 0 || run.activeTicks <= 0) continue;
      const e = emitter(`cas:${run.id}`);
      e.age += dt;
      const p = clamp01(run.progress);
      // Rotor-wash brownout: dust kicked up along the swept strafe vector.
      emit(e, 'acc', 26, dt, () => {
        const t = clamp01(p - rng() * 0.18);
        const gx = lerp(run.startX, run.endX, t);
        const gz = lerp(run.startZ, run.endZ, t);
        const a = rng() * Math.PI * 2;
        const rr = 0.6 + rng() * 2.4;
        const ox = Math.cos(a);
        const oz = Math.sin(a);
        spawnPuff({
          kind: 'dust',
          x: gx + ox * rr * 0.4,
          y: 0.12 + rng() * 0.3,
          z: gz + oz * rr * 0.4,
          vx: ox * (1.4 + rng() * 1.6),
          vy: 0.5 + rng() * 0.7,
          vz: oz * (1.4 + rng() * 1.6),
          ttl: 2 + rng() * 1.6,
          scale: 1.6 + rng() * 1.6,
          growth: 1.4,
          opacity: 0.34,
          swirl: 0.5,
          drag: 0.9,
          wind: 0.5,
        });
      });
    }
  }

  function updateFlares(state: SimState, dt: number, clockTime: number): void {
    for (let i = 0; i < state.flares.length; i++) {
      const f = state.flares[i];
      const e = emitter(`flare:${f.id}`);
      e.age += dt;
      const life = f.maxTicks > 0 ? clamp01(f.ticksLeft / f.maxTicks) : 0;
      const strength = clamp01(life * 6); // sputter out at the end
      // Bright hanging glow (short-lived additive puffs refreshed each frame).
      emit(e, 'acc', 9, dt, () => {
        spawnPuff({
          kind: 'glow',
          x: f.x + (rng() - 0.5) * 0.12,
          y: f.y,
          z: f.z + (rng() - 0.5) * 0.12,
          ttl: 0.18,
          scale: 1.5 + rng() * 0.4,
          growth: 0.15,
          opacity: 0.9 * strength * (0.8 + 0.2 * Math.sin(clockTime * 23 + e.phase)),
          color: 0xffe9b0,
          spin: 0,
          drag: 0,
        });
      });
      // Smoke trail drifting down below the descending flare.
      emit(e, 'acc2', 6 * strength, dt, () => {
        spawnPuff({
          kind: 'smoke',
          x: f.x + (rng() - 0.5) * 0.3,
          y: f.y - 0.45 - rng() * 0.4,
          z: f.z + (rng() - 0.5) * 0.3,
          vx: (rng() - 0.5) * 0.2,
          vy: -0.25 - rng() * 0.2,
          vz: (rng() - 0.5) * 0.2,
          ttl: 1.5 + rng() * 1.1,
          scale: 0.4 + rng() * 0.35,
          growth: 1,
          opacity: 0.25 * strength,
          color: 0xc9c4bc,
          swirl: 0.22,
          drag: 0.5,
          wind: 0.7,
        });
      });
    }
  }

  function updateExplosions(state: SimState): void {
    for (let i = 0; i < state.explosions.length; i++) {
      const ex = state.explosions[i];
      const e = emitter(`boom:${ex.id}`);
      if (e.done) continue;
      e.done = true;
      const r = Math.max(0.8, ex.radius);
      if (ex.kind === 'FLASHBANG') {
        spawnPuff({
          kind: 'glow',
          x: ex.x, y: ex.y + 0.3, z: ex.z,
          ttl: 0.35,
          scale: r * 2.2,
          growth: 0.6,
          opacity: 0.95,
          color: 0xffffff,
          spin: 0,
          drag: 0,
        });
        for (let k = 0; k < 2; k++) {
          spawnPuff({
            kind: 'smoke',
            x: ex.x + (rng() - 0.5) * r * 0.5,
            y: ex.y + 0.3,
            z: ex.z + (rng() - 0.5) * r * 0.5,
            vy: 0.8 + rng() * 0.5,
            ttl: 1.6 + rng(),
            scale: r * 0.5,
            growth: 1,
            opacity: 0.3,
            color: 0xd6d2ca,
            swirl: 0.3,
            wind: 0.8,
          });
        }
        continue;
      }
      // Fireball core.
      spawnPuff({
        kind: 'fire',
        x: ex.x, y: ex.y + 0.35, z: ex.z,
        vy: 0.9,
        ttl: 0.5,
        scale: r * 1.5,
        growth: 0.7,
        opacity: 0.95,
        swirl: 0.1,
        drag: 0.8,
      });
      for (let k = 0; k < 3; k++) {
        const a = rng() * Math.PI * 2;
        spawnPuff({
          kind: 'fire',
          x: ex.x + Math.cos(a) * r * 0.4,
          y: ex.y + 0.2 + rng() * 0.4,
          z: ex.z + Math.sin(a) * r * 0.4,
          vx: Math.cos(a) * 0.8,
          vy: 1.4 + rng() * 1.2,
          vz: Math.sin(a) * 0.8,
          ttl: 0.5 + rng() * 0.35,
          scale: r * (0.5 + rng() * 0.35),
          growth: 0.6,
          opacity: 0.85,
          drag: 0.7,
        });
      }
      // Smoke + dust shroud.
      for (let k = 0; k < 4; k++) {
        const a = rng() * Math.PI * 2;
        const rr = rng() * r * 0.5;
        spawnPuff({
          kind: 'smoke',
          x: ex.x + Math.cos(a) * rr,
          y: ex.y + 0.4 + rng() * 0.5,
          z: ex.z + Math.sin(a) * rr,
          vx: Math.cos(a) * 0.5,
          vy: 1 + rng() * 0.9,
          vz: Math.sin(a) * 0.5,
          ttl: 2.4 + rng() * 1.8,
          scale: r * (0.6 + rng() * 0.4),
          growth: 1.2,
          opacity: 0.42,
          color: 0x3a352f,
          swirl: 0.4,
          buoyancy: 0.2,
          wind: 0.9,
        });
      }
      for (let k = 0; k < 3; k++) {
        const a = rng() * Math.PI * 2;
        spawnPuff({
          kind: 'dust',
          x: ex.x,
          y: ex.y + 0.15,
          z: ex.z,
          vx: Math.cos(a) * (1.6 + rng()),
          vy: 0.4 + rng() * 0.4,
          vz: Math.sin(a) * (1.6 + rng()),
          ttl: 1.6 + rng() * 1.2,
          scale: r * 0.55,
          growth: 1.5,
          opacity: 0.3,
          drag: 1.1,
        });
      }
    }
  }

  // --------------------------------------------------------------------------
  // Public burst API (Cycle 6 renderer / AirSupport events)
  // --------------------------------------------------------------------------

  function spawnBurst(
    kind: 'JDAM' | 'AC130' | 'MORTAR' | 'ROTOR' | 'DUST' | 'SMOKE' | 'FIRE',
    x: number,
    y: number,
    z: number,
    radius = 2,
  ): void {
    if (disposed) return;
    const r = Math.max(0.5, radius);
    switch (kind) {
      case 'JDAM': {
        // Towering fireball + 8s smoke plume.
        spawnPuff({
          kind: 'fire', x, y: y + 0.5, z,
          vy: 1.4, ttl: 0.8, scale: r * 2.1, growth: 0.9, opacity: 0.95, drag: 0.7,
        });
        for (let k = 0; k < 5; k++) {
          const a = rng() * Math.PI * 2;
          const rr = rng() * r * 0.6;
          spawnPuff({
            kind: 'fire',
            x: x + Math.cos(a) * rr, y: y + 0.4 + rng() * 1.2, z: z + Math.sin(a) * rr,
            vx: Math.cos(a) * 0.7, vy: 2 + rng() * 1.8, vz: Math.sin(a) * 0.7,
            ttl: 0.7 + rng() * 0.6, scale: r * (0.7 + rng() * 0.5), growth: 0.7,
            opacity: 0.85, drag: 0.6,
          });
        }
        for (let k = 0; k < 8; k++) {
          const a = rng() * Math.PI * 2;
          const rr = rng() * r * 0.7;
          spawnPuff({
            kind: 'smoke',
            x: x + Math.cos(a) * rr, y: y + 0.8 + rng() * 1.4, z: z + Math.sin(a) * rr,
            vx: Math.cos(a) * 0.4, vy: 1.6 + rng() * 1.4, vz: Math.sin(a) * 0.4,
            ttl: 5 + rng() * 3, scale: r * (0.8 + rng() * 0.6), growth: 1.5,
            opacity: 0.46, color: 0x2b2723, swirl: 0.5, buoyancy: 0.3, wind: 1,
          });
        }
        for (let k = 0; k < 5; k++) {
          const a = (k / 5) * Math.PI * 2 + rng() * 0.5;
          spawnPuff({
            kind: 'dust',
            x, y: y + 0.15, z,
            vx: Math.cos(a) * (2.4 + rng() * 1.4), vy: 0.5 + rng() * 0.5,
            vz: Math.sin(a) * (2.4 + rng() * 1.4),
            ttl: 2.4 + rng() * 1.4, scale: r * 0.8, growth: 1.6, opacity: 0.34, drag: 0.9,
          });
        }
        break;
      }
      case 'AC130': {
        // 3–6s smoke / dust churn from the gun run.
        for (let k = 0; k < 6; k++) {
          const a = rng() * Math.PI * 2;
          const rr = Math.sqrt(rng()) * r;
          spawnPuff({
            kind: 'smoke',
            x: x + Math.cos(a) * rr, y: y + 0.3 + rng() * 0.6, z: z + Math.sin(a) * rr,
            vx: (rng() - 0.5) * 0.8, vy: 0.9 + rng() * 0.9, vz: (rng() - 0.5) * 0.8,
            ttl: 3 + rng() * 3, scale: r * (0.55 + rng() * 0.45), growth: 1.3,
            opacity: 0.4, color: 0x4a443c, swirl: 0.45, buoyancy: 0.15, wind: 0.9,
          });
        }
        for (let k = 0; k < 4; k++) {
          const a = rng() * Math.PI * 2;
          spawnPuff({
            kind: 'dust',
            x: x + Math.cos(a) * r * 0.5, y: y + 0.15, z: z + Math.sin(a) * r * 0.5,
            vx: Math.cos(a) * (1.2 + rng()), vy: 0.5 + rng() * 0.5, vz: Math.sin(a) * (1.2 + rng()),
            ttl: 3 + rng() * 2.5, scale: r * 0.7, growth: 1.5, opacity: 0.32, drag: 0.8,
          });
        }
        break;
      }
      case 'MORTAR': {
        // 4s dust column + brief flash.
        spawnPuff({
          kind: 'fire', x, y: y + 0.3, z,
          vy: 1, ttl: 0.35, scale: r * 1.1, growth: 0.6, opacity: 0.9, drag: 0.8,
        });
        for (let k = 0; k < 7; k++) {
          const a = rng() * Math.PI * 2;
          const rr = Math.sqrt(rng()) * r * 0.7;
          spawnPuff({
            kind: 'dust',
            x: x + Math.cos(a) * rr, y: y + 0.15 + rng() * 0.4, z: z + Math.sin(a) * rr,
            vx: Math.cos(a) * (0.8 + rng() * 0.8), vy: 0.9 + rng() * 0.9,
            vz: Math.sin(a) * (0.8 + rng() * 0.8),
            ttl: 2.8 + rng() * 1.4, scale: r * (0.55 + rng() * 0.45), growth: 1.5,
            opacity: 0.36, swirl: 0.35, drag: 0.7, wind: 0.7,
          });
        }
        break;
      }
      case 'ROTOR': {
        // Brownout dust ring.
        const n = 10;
        for (let k = 0; k < n; k++) {
          const a = (k / n) * Math.PI * 2 + rng() * 0.3;
          spawnPuff({
            kind: 'dust',
            x: x + Math.cos(a) * r * 0.5, y: y + 0.12, z: z + Math.sin(a) * r * 0.5,
            vx: Math.cos(a) * (1.8 + rng() * 1.2), vy: 0.5 + rng() * 0.6,
            vz: Math.sin(a) * (1.8 + rng() * 1.2),
            ttl: 2.2 + rng() * 1.3, scale: r * (0.6 + rng() * 0.4), growth: 1.6,
            opacity: 0.34, swirl: 0.5, drag: 0.85, wind: 0.4,
          });
        }
        break;
      }
      case 'DUST': {
        for (let k = 0; k < 4; k++) {
          const a = rng() * Math.PI * 2;
          const rr = Math.sqrt(rng()) * r * 0.6;
          spawnPuff({
            kind: 'dust',
            x: x + Math.cos(a) * rr, y: y + 0.12 + rng() * 0.25, z: z + Math.sin(a) * rr,
            vx: (rng() - 0.5) * 0.9, vy: 0.4 + rng() * 0.5, vz: (rng() - 0.5) * 0.9,
            ttl: 1.4 + rng() * 1.1, scale: r * (0.5 + rng() * 0.4), growth: 1.4,
            opacity: 0.3, swirl: 0.3, drag: 0.8, wind: 0.6,
          });
        }
        break;
      }
      case 'SMOKE': {
        for (let k = 0; k < 6; k++) {
          const a = rng() * Math.PI * 2;
          const rr = Math.sqrt(rng()) * r * 0.6;
          spawnPuff({
            kind: 'smoke',
            x: x + Math.cos(a) * rr, y: y + 0.25 + rng() * 0.4, z: z + Math.sin(a) * rr,
            vx: (rng() - 0.5) * 0.35, vy: 0.5 + rng() * 0.5, vz: (rng() - 0.5) * 0.35,
            ttl: 4 + rng() * 2, scale: r * (0.5 + rng() * 0.4), growth: 1.2,
            opacity: 0.38, color: 0xd6d2ca, swirl: 0.35, buoyancy: 0.12, wind: 0.8,
          });
        }
        break;
      }
      case 'FIRE': {
        for (let k = 0; k < 6; k++) {
          const a = rng() * Math.PI * 2;
          const rr = Math.sqrt(rng()) * r * 0.6;
          spawnPuff({
            kind: 'fire',
            x: x + Math.cos(a) * rr, y: y + 0.15 + rng() * 0.3, z: z + Math.sin(a) * rr,
            vx: (rng() - 0.5) * 0.3, vy: 1.1 + rng() * 1, vz: (rng() - 0.5) * 0.3,
            ttl: 0.7 + rng() * 0.9, scale: r * (0.45 + rng() * 0.35), growth: 0.5,
            opacity: 0.85, swirl: 0.15, drag: 0.6, wind: 0.25,
          });
        }
        for (let k = 0; k < 2; k++) {
          spawnPuff({
            kind: 'smoke',
            x: x + (rng() - 0.5) * r * 0.5, y: y + 0.9, z: z + (rng() - 0.5) * r * 0.5,
            vy: 1.2 + rng() * 0.6,
            ttl: 2.5 + rng() * 1.5, scale: r * 0.6, growth: 1.2,
            opacity: 0.36, color: 0x2b2723, swirl: 0.4, buoyancy: 0.2, wind: 1,
          });
        }
        break;
      }
    }
  }

  // --------------------------------------------------------------------------
  // Per-frame update
  // --------------------------------------------------------------------------

  function updateParticles(dt: number, clockTime: number): void {
    const windX = WIND_X + Math.sin(clockTime * 0.13) * 0.18;
    const windZ = WIND_Z + Math.cos(clockTime * 0.09) * 0.12;
    for (let i = 0; i < pool.length; i++) {
      const p = pool[i];
      if (!p.active) continue;
      p.age += dt;
      if (p.age >= p.ttl) {
        deactivate(p);
        continue;
      }
      const u = p.age / p.ttl;
      // Integrate motion: buoyancy, drag, wind, procedural curl.
      p.vy += p.buoyancy * dt;
      const damp = Math.max(0, 1 - p.drag * dt);
      p.vx *= damp;
      p.vy *= damp;
      p.vz *= damp;
      const curlX = Math.sin(clockTime * p.swirlFreq + p.phase) * p.swirl;
      const curlZ = Math.cos(clockTime * p.swirlFreq * 0.83 + p.phase * 1.7) * p.swirl;
      const pos = p.sprite.position;
      pos.x += (p.vx + windX * p.wind + curlX) * dt;
      pos.y += p.vy * dt;
      pos.z += (p.vz + windZ * p.wind + curlZ) * dt;
      // Scale growth + soft opacity envelope (fast in, slow out).
      const s = p.baseScale * (1 + p.growth * u);
      p.sprite.scale.set(s, s, 1);
      const fadeIn = clamp01(u / (p.kind === 'fire' || p.kind === 'glow' ? 0.06 : 0.14));
      const fadeOut = u > 0.55 ? Math.pow(1 - (u - 0.55) / 0.45, 1.4) : 1;
      let opacity = p.peakOpacity * fadeIn * fadeOut;
      if (p.kind === 'fire' || p.kind === 'glow') {
        opacity *= 0.82 + 0.18 * Math.sin(clockTime * 21 + p.phase * 7);
      }
      p.mat.opacity = opacity;
      p.mat.rotation += p.spin * dt;
    }
  }

  function update(dt: number, state: SimState | null, clockTime: number): void {
    if (disposed) return;
    const step = Math.min(Math.max(dt, 0), 0.1);
    frameStamp++;
    if (state) {
      updateSmokeClouds(state, step);
      updateFirePools(state, step, clockTime);
      updateTechnicals(state, step);
      updateHazards(state, step);
      updateCasRuns(state, step);
      updateFlares(state, step, clockTime);
      updateExplosions(state);
    }
    // Retire emitters whose source entity vanished this frame.
    for (const [key, e] of emitters) {
      if (e.lastSeen !== frameStamp) emitters.delete(key);
    }
    updateParticles(step, clockTime);
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    for (let i = 0; i < pool.length; i++) {
      const p = pool[i];
      group.remove(p.sprite);
      p.mat.dispose();
    }
    pool.length = 0;
    emitters.clear();
    smokeTex.dispose();
    fireTex.dispose();
    dustTex.dispose();
    group.clear();
  }

  return { group, update, spawnBurst, dispose };
}
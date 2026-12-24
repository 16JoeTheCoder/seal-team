import * as THREE from 'three';
import type { BloodDecalsAPI } from './types.ts';
import type { GoreEvent } from '../../sim/types.ts';
import { GORE_POOL_CAPS } from '../../sim/config.ts';

// ============================================================================
// CYCLE 6 — BLOOD DECALS (pooled instanced floor pools, wall splatters, craters)
// ============================================================================

const MAX_POOLS = GORE_POOL_CAPS.MAX_FLOOR_DECALS; // 3500
const MAX_WALLS = GORE_POOL_CAPS.MAX_WALL_DECALS; // 500
const MAX_CRATERS = 200;

const POOL_GROW_SEC = 3.5;
const POOL_COAG_SEC = 26.0;

const UP_AXIS = new THREE.Vector3(0, 1, 0);
const FORWARD_Z = new THREE.Vector3(0, 0, 1);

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

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function finalizeTexture(tex: THREE.Texture, srgb: boolean): THREE.Texture {
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function createCanvasTexture(
  width: number,
  height: number,
  srgb: boolean,
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
): THREE.Texture {
  if (typeof document === 'undefined') {
    const data = new Uint8Array([0, 0, 0, 0]);
    const fallback = new THREE.DataTexture(data, 1, 1);
    return finalizeTexture(fallback, srgb);
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    const data = new Uint8Array([0, 0, 0, 0]);
    const fallback = new THREE.DataTexture(data, 1, 1);
    return finalizeTexture(fallback, srgb);
  }
  draw(ctx, width, height);
  const tex = new THREE.CanvasTexture(canvas);
  return finalizeTexture(tex, srgb);
}

// ----------------------------------------------------------------------------
// Procedural Textures (deterministic PRNG, no Math.random)
// ----------------------------------------------------------------------------

function createPoolTexture(): THREE.Texture {
  return createCanvasTexture(256, 256, true, (ctx, w, h) => {
    const img = ctx.createImageData(w, h);
    const data = img.data;
    for (let py = 0; py < h; py++) {
      for (let px = 0; px < w; px++) {
        const nx = ((px + 0.5) / w) * 2 - 1;
        const ny = ((py + 0.5) / h) * 2 - 1;
        const r = Math.hypot(nx, ny);
        const ang = Math.atan2(ny, nx);
        const bound =
          0.8 +
          0.065 * Math.sin(3 * ang + 0.9) +
          0.045 * Math.sin(5 * ang + 2.3) +
          0.03 * Math.sin(8 * ang + 0.2) +
          0.022 * Math.sin(13 * ang + 1.7);
        const rr = r / bound;
        const o = (py * w + px) * 4;
        if (rr >= 1.0) {
          data[o] = 0;
          data[o + 1] = 0;
          data[o + 2] = 0;
          data[o + 3] = 0;
          continue;
        }
        const lobe = 0.5 + 0.5 * Math.sin(6 * ang + rr * 5.0 + 0.3);
        const edge = smoothstep(1.0, 0.84, rr);
        const rim = smoothstep(0.6, 0.9, rr);
        const gloss = Math.max(0, Math.sin(4 * ang + 1.3 + rr * 7.0) - 0.55) / 0.45;

        let R = 122 + (lobe - 0.5) * 26 - rr * 12 + gloss * 26;
        let G = 14 + (lobe - 0.5) * 6 + gloss * 5;
        let B = 18 + (lobe - 0.5) * 6 + gloss * 6;

        const rimFactor = 1 - 0.6 * rim;
        R *= rimFactor;
        G *= rimFactor;
        B *= rimFactor;

        data[o] = clamp(R, 0, 255);
        data[o + 1] = clamp(G, 0, 255);
        data[o + 2] = clamp(B, 0, 255);
        data[o + 3] = clamp(edge * (0.95 - 0.07 * rr) * 255, 0, 255);
      }
    }
    ctx.putImageData(img, 0, 0);
  });
}

function createWallSplatterTexture(): THREE.Texture {
  return createCanvasTexture(256, 512, true, (ctx, w, h) => {
    const rng = mulberry32(0x51a7c0de);
    ctx.clearRect(0, 0, w, h);

    // Main splatter: clustered blobs with dark rim, upper portion of plane
    const blobs = 26;
    for (let i = 0; i < blobs; i++) {
      const a = rng() * Math.PI * 2;
      const dist = Math.pow(rng(), 0.7) * 82;
      const cx = w * 0.5 + Math.cos(a) * dist * 1.05;
      const cy = 100 + Math.sin(a) * dist * 0.62;
      const rad = 16 + rng() * 44 * (1 - dist / 140);
      const grad = ctx.createRadialGradient(cx, cy, rad * 0.05, cx, cy, rad);
      grad.addColorStop(0, 'rgba(172, 18, 24, 0.94)');
      grad.addColorStop(0.55, 'rgba(124, 10, 16, 0.90)');
      grad.addColorStop(0.82, 'rgba(64, 5, 9, 0.80)');
      grad.addColorStop(1, 'rgba(34, 3, 5, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rad * (0.85 + rng() * 0.4), rad * (0.7 + rng() * 0.35), rng() * Math.PI, 0, Math.PI * 2);
      ctx.fill();
    }

    // Satellite droplets
    for (let i = 0; i < 34; i++) {
      const cx = w * 0.5 + (rng() * 2 - 1) * 118;
      const cy = 100 + (rng() * 2 - 1) * 92;
      const rad = 1.4 + rng() * 5.2;
      ctx.fillStyle = `rgba(${90 + Math.floor(rng() * 40)}, 9, 13, ${0.55 + rng() * 0.35})`;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rad, rad * (1.0 + rng() * 0.6), rng() * Math.PI, 0, Math.PI * 2);
      ctx.fill();
    }

    // Gravity drips trailing downward
    const drips = 16;
    for (let i = 0; i < drips; i++) {
      const x0 = w * 0.5 + (rng() * 2 - 1) * 86;
      const y0 = 96 + rng() * 68;
      const len = 42 + Math.pow(rng(), 1.5) * 320;
      const yEnd = Math.min(h - 10, y0 + len);
      const width = 2.4 + rng() * 6.2;
      const grad = ctx.createLinearGradient(0, y0, 0, yEnd);
      grad.addColorStop(0, 'rgba(118, 11, 16, 0.82)');
      grad.addColorStop(0.7, 'rgba(84, 8, 12, 0.62)');
      grad.addColorStop(1, 'rgba(52, 5, 8, 0.34)');
      ctx.strokeStyle = grad;
      ctx.lineWidth = width;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      const wobble = (rng() * 2 - 1) * 3;
      ctx.quadraticCurveTo(x0 + wobble, (y0 + yEnd) * 0.5, x0 + wobble * 0.6, yEnd);
      ctx.stroke();
      // Droplet bulb at drip end
      const bulbR = width * (0.62 + rng() * 0.35);
      ctx.fillStyle = 'rgba(96, 9, 14, 0.68)';
      ctx.beginPath();
      ctx.ellipse(x0 + wobble * 0.6, yEnd, bulbR, bulbR * 1.25, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Wet glints
    for (let i = 0; i < 10; i++) {
      const cx = w * 0.5 + (rng() * 2 - 1) * 62;
      const cy = 74 + rng() * 80;
      ctx.fillStyle = 'rgba(255, 210, 210, 0.10)';
      ctx.beginPath();
      ctx.ellipse(cx, cy, 4 + rng() * 9, 1.6 + rng() * 2.4, rng() * Math.PI, 0, Math.PI * 2);
      ctx.fill();
    }
  });
}

function createScorchTexture(): THREE.Texture {
  return createCanvasTexture(256, 256, true, (ctx, w, h) => {
    const img = ctx.createImageData(w, h);
    const data = img.data;
    for (let py = 0; py < h; py++) {
      for (let px = 0; px < w; px++) {
        const nx = ((px + 0.5) / w) * 2 - 1;
        const ny = ((py + 0.5) / h) * 2 - 1;
        const r = Math.hypot(nx, ny);
        const ang = Math.atan2(ny, nx);
        const bound =
          0.86 +
          0.05 * Math.sin(4 * ang + 0.6) +
          0.035 * Math.sin(7 * ang + 2.4) +
          0.02 * Math.sin(11 * ang + 1.1);
        const rr = r / bound;
        const o = (py * w + px) * 4;
        if (rr >= 1.0) {
          data[o + 3] = 0;
          continue;
        }
        const soot = smoothstep(1.0, 0.12, rr);
        const ringA = Math.exp(-Math.pow((rr - 0.27) / 0.05, 2));
        const ringB = Math.exp(-Math.pow((rr - 0.52) / 0.065, 2));
        const spoke = 0.5 + 0.5 * Math.sin(ang * 9 + Math.sin(rr * 12) * 1.8);
        const mid = smoothstep(0.15, 0.45, rr);

        const R = 9 + 26 * mid + ringB * (18 + 22 * spoke) + ringA * 10;
        const G = 7 + 19 * mid + ringB * (14 + 16 * spoke) + ringA * 7;
        const B = 6 + 12 * mid + ringB * (9 + 10 * spoke) + ringA * 5;
        const edge = smoothstep(1.0, 0.82, rr);

        data[o] = clamp(R, 0, 255);
        data[o + 1] = clamp(G, 0, 255);
        data[o + 2] = clamp(B, 0, 255);
        data[o + 3] = clamp((soot * 0.86 + ringA * 0.1 + ringB * 0.08) * edge * 255, 0, 255);
      }
    }
    ctx.putImageData(img, 0, 0);
  });
}

function createScorchBumpTexture(): THREE.Texture {
  return createCanvasTexture(256, 256, false, (ctx, w, h) => {
    const img = ctx.createImageData(w, h);
    const data = img.data;
    for (let py = 0; py < h; py++) {
      for (let px = 0; px < w; px++) {
        const nx = ((px + 0.5) / w) * 2 - 1;
        const ny = ((py + 0.5) / h) * 2 - 1;
        const r = Math.hypot(nx, ny);
        const ang = Math.atan2(ny, nx);
        const rr = r / 0.86;
        const ringA = Math.exp(-Math.pow((rr - 0.27) / 0.06, 2));
        const ringB = Math.exp(-Math.pow((rr - 0.52) / 0.08, 2));
        const bowl = Math.exp(-Math.pow(Math.max(0, rr) / 0.22, 2));
        const spoke = Math.sin(ang * 9) * ringB * 0.5;
        const v = clamp(128 + ringA * 60 - ringB * 58 - bowl * 36 + spoke * 22, 0, 255);
        const o = (py * w + px) * 4;
        data[o] = v;
        data[o + 1] = v;
        data[o + 2] = v;
        data[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  });
}

// ----------------------------------------------------------------------------
// Procedural Geometries
// ----------------------------------------------------------------------------

function createIrregularDiscGeometry(): THREE.BufferGeometry {
  const segments = 36;
  const positions: number[] = [0, 0, 0];
  const normals: number[] = [0, 1, 0];
  const uvs: number[] = [0.5, 0.5];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    const rr =
      1.0 + 0.085 * Math.sin(3 * a + 0.7) + 0.045 * Math.sin(5 * a + 2.1) + 0.03 * Math.sin(9 * a + 4.4);
    const x = Math.cos(a) * rr;
    const z = Math.sin(a) * rr;
    positions.push(x, 0, z);
    normals.push(0, 1, 0);
    uvs.push(0.5 + x * 0.43, 0.5 + z * 0.43);
  }
  const indices: number[] = [];
  for (let i = 0; i < segments; i++) {
    const cur = 1 + i;
    const next = 1 + ((i + 1) % segments);
    indices.push(0, next, cur);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

// ----------------------------------------------------------------------------
// Pooled Entry State
// ----------------------------------------------------------------------------

interface PoolEntry {
  active: boolean;
  done: boolean;
  x: number;
  y: number;
  z: number;
  yaw: number;
  baseSx: number;
  baseSz: number;
  age: number;
  grow: number;
  coag: number;
  br: number;
  bg: number;
  bb: number;
}

interface WallEntry {
  active: boolean;
  done: boolean;
  age: number;
  coag: number;
  br: number;
  bg: number;
  bb: number;
  isHole: boolean;
}

interface CraterEntry {
  active: boolean;
}

export function createBloodDecals(): BloodDecalsAPI {
  const group = new THREE.Group();
  group.name = 'gore-blood-decals';

  const rng = mulberry32(0x0b100d5);

  // ---- Textures & Materials ------------------------------------------------
  const poolTex = createPoolTexture();
  const wallTex = createWallSplatterTexture();
  const scorchTex = createScorchTexture();
  const scorchBumpTex = createScorchBumpTexture();

  const poolMat = new THREE.MeshStandardMaterial({
    map: poolTex,
    roughness: 0.08,
    metalness: 0.05,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
    side: THREE.FrontSide,
  });

  const wallMat = new THREE.MeshStandardMaterial({
    map: wallTex,
    roughness: 0.16,
    metalness: 0.04,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
    side: THREE.DoubleSide,
  });

  const scorchMat = new THREE.MeshStandardMaterial({
    map: scorchTex,
    bumpMap: scorchBumpTex,
    bumpScale: 0.06,
    roughness: 0.95,
    metalness: 0.0,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
    side: THREE.FrontSide,
  });

  // ---- Geometries ----------------------------------------------------------
  const poolGeo = createIrregularDiscGeometry();

  const wallGeo = new THREE.PlaneGeometry(1, 1.5);
  wallGeo.translate(0, -0.75, 0); // origin at top-center, drips extend downward

  const craterGeo = new THREE.CircleGeometry(1, 36);
  craterGeo.rotateX(-Math.PI / 2);

  // ---- Instanced Meshes ----------------------------------------------------
  const poolsMesh = new THREE.InstancedMesh(poolGeo, poolMat, MAX_POOLS);
  poolsMesh.name = 'blood-floor-pools';
  poolsMesh.frustumCulled = false;
  poolsMesh.renderOrder = 2;
  poolsMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

  const wallsMesh = new THREE.InstancedMesh(wallGeo, wallMat, MAX_WALLS);
  wallsMesh.name = 'blood-wall-splatters';
  wallsMesh.frustumCulled = false;
  wallsMesh.renderOrder = 2;
  wallsMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

  const cratersMesh = new THREE.InstancedMesh(craterGeo, scorchMat, MAX_CRATERS);
  cratersMesh.name = 'blast-craters';
  cratersMesh.frustumCulled = false;
  cratersMesh.renderOrder = 1;
  cratersMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

  group.add(cratersMesh, poolsMesh, wallsMesh);

  // ---- Scratch Objects -----------------------------------------------------
  const dummy = new THREE.Object3D();
  const tmpColor = new THREE.Color();
  const white = new THREE.Color(1, 1, 1);
  const qAlign = new THREE.Quaternion();
  const qRoll = new THREE.Quaternion();
  const qFinal = new THREE.Quaternion();
  const nVec = new THREE.Vector3();

  // ---- Pool State ----------------------------------------------------------
  const pools: PoolEntry[] = new Array(MAX_POOLS);
  for (let i = 0; i < MAX_POOLS; i++) {
    pools[i] = {
      active: false,
      done: true,
      x: 0,
      y: 0,
      z: 0,
      yaw: 0,
      baseSx: 0.5,
      baseSz: 0.5,
      age: 0,
      grow: POOL_GROW_SEC,
      coag: POOL_COAG_SEC,
      br: 1,
      bg: 1,
      bb: 1,
    };
  }
  let poolWrite = 0;
  let poolActive = 0;

  // ---- Wall State ----------------------------------------------------------
  const walls: WallEntry[] = new Array(MAX_WALLS);
  for (let i = 0; i < MAX_WALLS; i++) {
    walls[i] = { active: false, done: true, age: 0, coag: 60, br: 1, bg: 1, bb: 1, isHole: false };
  }
  let wallWrite = 0;
  let wallActive = 0;

  // ---- Crater State --------------------------------------------------------
  const craters: CraterEntry[] = new Array(MAX_CRATERS);
  for (let i = 0; i < MAX_CRATERS; i++) {
    craters[i] = { active: false };
  }
  let craterWrite = 0;

  // ---- Initialize ALL instance matrices to zero scale ----------------------
  dummy.position.set(0, -999, 0);
  dummy.quaternion.identity();
  dummy.scale.set(0, 0, 0);
  dummy.updateMatrix();
  for (let i = 0; i < MAX_POOLS; i++) {
    poolsMesh.setMatrixAt(i, dummy.matrix);
    poolsMesh.setColorAt(i, white);
  }
  for (let i = 0; i < MAX_WALLS; i++) {
    wallsMesh.setMatrixAt(i, dummy.matrix);
    wallsMesh.setColorAt(i, white);
  }
  for (let i = 0; i < MAX_CRATERS; i++) {
    cratersMesh.setMatrixAt(i, dummy.matrix);
    cratersMesh.setColorAt(i, white);
  }
  poolsMesh.instanceMatrix.needsUpdate = true;
  wallsMesh.instanceMatrix.needsUpdate = true;
  cratersMesh.instanceMatrix.needsUpdate = true;
  if (poolsMesh.instanceColor) poolsMesh.instanceColor.needsUpdate = true;
  if (wallsMesh.instanceColor) wallsMesh.instanceColor.needsUpdate = true;
  if (cratersMesh.instanceColor) cratersMesh.instanceColor.needsUpdate = true;

  // ---- Helpers -------------------------------------------------------------
  function floorY(y: number | undefined): number {
    if (y === undefined) return 0.014;
    return Math.abs(y) < 0.001 ? 0.014 : y + 0.012;
  }

  function writePoolMatrix(e: PoolEntry, idx: number, growScale: number, coagP: number): void {
    const shrink = 1 - 0.05 * coagP;
    dummy.position.set(e.x, e.y, e.z);
    dummy.quaternion.setFromAxisAngle(UP_AXIS, e.yaw);
    dummy.scale.set(Math.max(0.0001, e.baseSx * growScale * shrink), 1, Math.max(0.0001, e.baseSz * growScale * shrink));
    dummy.updateMatrix();
    poolsMesh.setMatrixAt(idx, dummy.matrix);
  }

  function writePoolColor(e: PoolEntry, idx: number, coagP: number): void {
    const f = 1 - 0.46 * coagP;
    tmpColor.setRGB(e.br * f, e.bg * f, e.bb * f);
    poolsMesh.setColorAt(idx, tmpColor);
  }

  function spawnFloorDecal(
    x: number,
    z: number,
    baseSx: number,
    baseSz: number,
    y: number,
    yaw: number,
    grow: number,
    coag: number,
  ): void {
    const idx = poolWrite;
    poolWrite = (poolWrite + 1) % MAX_POOLS;
    if (poolActive < MAX_POOLS) poolActive++;

    const e = pools[idx];
    e.active = true;
    e.done = false;
    e.x = x;
    e.y = y;
    e.z = z;
    e.yaw = yaw;
    e.baseSx = Math.max(0.05, baseSx);
    e.baseSz = Math.max(0.05, baseSz);
    e.age = 0;
    e.grow = Math.max(0.05, grow);
    e.coag = Math.max(0.1, coag);
    e.br = 0.84 + rng() * 0.16;
    e.bg = 0.60 + rng() * 0.26;
    e.bb = 0.60 + rng() * 0.24;

    writePoolMatrix(e, idx, 0.25, 0);
    writePoolColor(e, idx, 0);
    poolsMesh.instanceMatrix.needsUpdate = true;
    if (poolsMesh.instanceColor) poolsMesh.instanceColor.needsUpdate = true;
  }

  function spawnPool(x: number, z: number, radius: number, y?: number): void {
    const r = clamp(radius, 0.12, 6.5);
    spawnFloorDecal(x, z, r, r, floorY(y), rng() * Math.PI * 2, POOL_GROW_SEC, POOL_COAG_SEC);
  }

  function spawnWallInternal(
    x: number,
    y: number,
    z: number,
    nx: number,
    nz: number,
    size: number,
    isHole: boolean,
  ): void {
    let len = Math.hypot(nx, nz);
    let ux = nx;
    let uz = nz;
    if (len < 1e-4) {
      ux = 0;
      uz = 1;
      len = 1;
    }
    ux /= len;
    uz /= len;

    const s = clamp(size, 0.06, 2.6);
    const idx = wallWrite;
    wallWrite = (wallWrite + 1) % MAX_WALLS;
    if (wallActive < MAX_WALLS) wallActive++;

    const e = walls[idx];
    e.active = true;
    e.done = false;
    e.age = 0;
    e.coag = isHole ? 40 : 60;
    e.isHole = isHole;
    if (isHole) {
      e.br = 0.07 + rng() * 0.03;
      e.bg = 0.05 + rng() * 0.02;
      e.bb = 0.04 + rng() * 0.02;
    } else {
      e.br = 0.80 + rng() * 0.20;
      e.bg = 0.58 + rng() * 0.28;
      e.bb = 0.58 + rng() * 0.26;
    }

    nVec.set(ux, 0, uz);
    qAlign.setFromUnitVectors(FORWARD_Z, nVec);
    qRoll.setFromAxisAngle(FORWARD_Z, (rng() * 2 - 1) * 0.35);
    qFinal.copy(qAlign).multiply(qRoll);

    dummy.position.set(x + ux * 0.032, y, z + uz * 0.032);
    dummy.quaternion.copy(qFinal);
    dummy.scale.set(s, s, s);
    dummy.updateMatrix();
    wallsMesh.setMatrixAt(idx, dummy.matrix);
    tmpColor.setRGB(e.br, e.bg, e.bb);
    wallsMesh.setColorAt(idx, tmpColor);

    wallsMesh.instanceMatrix.needsUpdate = true;
    if (wallsMesh.instanceColor) wallsMesh.instanceColor.needsUpdate = true;
  }

  function spawnWallSplatter(x: number, y: number, z: number, nx: number, nz: number, size: number): void {
    spawnWallInternal(x, y, z, nx, nz, size, false);
  }

  function spawnCrater(x: number, z: number, radius: number, y?: number): void {
    const r = clamp(radius, 0.3, 12);
    const idx = craterWrite;
    craterWrite = (craterWrite + 1) % MAX_CRATERS;
    craters[idx].active = true;

    const baseY = (y === undefined ? 0.02 : y) + (idx % 5) * 0.0008;
    const yaw = rng() * Math.PI * 2;
    const s = r * (0.95 + rng() * 0.1);

    dummy.position.set(x, baseY, z);
    dummy.quaternion.setFromAxisAngle(UP_AXIS, yaw);
    dummy.scale.set(s, 1, s);
    dummy.updateMatrix();
    cratersMesh.setMatrixAt(idx, dummy.matrix);

    const cr = 0.82 + rng() * 0.18;
    tmpColor.setRGB(cr, cr * (0.9 + rng() * 0.08), cr * (0.86 + rng() * 0.1));
    cratersMesh.setColorAt(idx, tmpColor);

    cratersMesh.instanceMatrix.needsUpdate = true;
    if (cratersMesh.instanceColor) cratersMesh.instanceColor.needsUpdate = true;
  }

  function spawnDragSmear(ev: Extract<GoreEvent, { kind: 'DRAG_SMEAR' }>): void {
    const width = clamp(ev.width, 0.25, 1.8);
    let dx = ev.dir.x;
    let dz = ev.dir.z;
    const dlen = Math.hypot(dx, dz);
    if (dlen < 1e-4) {
      dx = 1;
      dz = 0;
    } else {
      dx /= dlen;
      dz /= dlen;
    }
    const length = clamp(1.7 + Math.max(0, ev.force) * 0.9, 1.3, 6.5);
    const count = clamp(Math.ceil(length / (width * 0.5)), 2, 16);
    const step = length / count;
    const yaw = Math.atan2(-dz, dx);
    const y = floorY(ev.pos.y);

    for (let i = 0; i < count; i++) {
      const t = (i + 0.5) * step;
      const cx = ev.pos.x + dx * t;
      const cz = ev.pos.z + dz * t;
      const sz = width * 0.5 * (0.85 + rng() * 0.32);
      const sx = Math.max(sz * 0.85, step * (0.95 + rng() * 0.2));
      spawnFloorDecal(cx, cz, sx, sz, y, yaw + (rng() - 0.5) * 0.12, 1.0, 20.0);
    }
  }

  // ---- Event Dispatch ------------------------------------------------------
  function emit(ev: GoreEvent): void {
    switch (ev.kind) {
      case 'BLOOD_POOL': {
        spawnPool(ev.pos.x, ev.pos.z, ev.radius, ev.pos.y);
        break;
      }
      case 'WALL_SPLATTER': {
        const size = clamp(0.7 + ev.force * 0.3, 0.35, 2.2);
        spawnWallSplatter(ev.pos.x, ev.pos.y, ev.pos.z, ev.wallNormal.x, ev.wallNormal.z, size);
        break;
      }
      case 'DRAG_SMEAR': {
        spawnDragSmear(ev);
        break;
      }
      case 'BLAST_CHAR': {
        const baseY = ev.pos.y > 1 ? ev.pos.y + 0.02 : 0.02;
        spawnCrater(ev.pos.x, ev.pos.z, ev.radius > 0.2 ? ev.radius : 5.0, baseY);
        break;
      }
      case 'CRUSH_GORE': {
        const r = clamp(ev.radius, 0.15, 5.0);
        spawnPool(ev.pos.x, ev.pos.z, r, ev.pos.y);
        // Small satellite splashes around the crush point
        for (let i = 0; i < 3; i++) {
          const a = rng() * Math.PI * 2;
          const d = r * (1.15 + rng() * 0.55);
          spawnPool(ev.pos.x + Math.cos(a) * d, ev.pos.z + Math.sin(a) * d, r * (0.22 + rng() * 0.18), ev.pos.y);
        }
        break;
      }
      case 'BULLET_HOLE': {
        spawnWallInternal(
          ev.pos.x,
          ev.pos.y,
          ev.pos.z,
          ev.wallNormal.x,
          ev.wallNormal.z,
          0.075 + Math.min(0.12, Math.max(0, ev.force) * 0.015),
          true,
        );
        break;
      }
      case 'DEBRIS_BURST':
      case 'ARTERIAL_SPRAY':
      case 'DISMEMBERMENT':
      case 'CORPSE_DROP':
      case 'COUGH_BLOOD':
      case 'CRANIAL_MIST': {
        break;
      }
      default: {
        break;
      }
    }
  }

  // ---- Per-Frame Update ----------------------------------------------------
  function update(dt: number): void {
    if (!(dt > 0)) return;
    const step = Math.min(dt, 0.25);

    // Floor pools: expand over grow duration, then coagulate (darken/shrink)
    let poolMatDirty = false;
    let poolColDirty = false;
    for (let i = 0; i < poolActive; i++) {
      const e = pools[i];
      if (!e.active || e.done) continue;
      e.age += step;
      const total = e.grow + e.coag;
      if (e.age >= total) {
        e.age = total;
        e.done = true;
      }
      const tGrow = clamp(e.age / e.grow, 0, 1);
      const ease = 1 - Math.pow(1 - tGrow, 3);
      const growScale = 0.25 + 0.75 * ease;
      const coagP = e.age <= e.grow ? 0 : clamp((e.age - e.grow) / e.coag, 0, 1);

      writePoolMatrix(e, i, growScale, coagP);
      writePoolColor(e, i, coagP);
      poolMatDirty = true;
      poolColDirty = true;
    }
    if (poolMatDirty) poolsMesh.instanceMatrix.needsUpdate = true;
    if (poolColDirty && poolsMesh.instanceColor) poolsMesh.instanceColor.needsUpdate = true;

    // Wall splatters: dry/darken over long lifetime
    let wallColDirty = false;
    for (let i = 0; i < wallActive; i++) {
      const e = walls[i];
      if (!e.active || e.done) continue;
      e.age += step;
      if (e.age >= e.coag) {
        e.age = e.coag;
        e.done = true;
      }
      const p = clamp(e.age / e.coag, 0, 1);
      const f = 1 - (e.isHole ? 0.25 : 0.42) * p;
      tmpColor.setRGB(e.br * f, e.bg * f, e.bb * f);
      wallsMesh.setColorAt(i, tmpColor);
      wallColDirty = true;
    }
    if (wallColDirty && wallsMesh.instanceColor) wallsMesh.instanceColor.needsUpdate = true;
  }

  // ---- Reset ---------------------------------------------------------------
  function reset(): void {
    dummy.position.set(0, -999, 0);
    dummy.quaternion.identity();
    dummy.scale.set(0, 0, 0);
    dummy.updateMatrix();

    for (let i = 0; i < MAX_POOLS; i++) {
      const e = pools[i];
      e.active = false;
      e.done = true;
      e.age = 0;
      poolsMesh.setMatrixAt(i, dummy.matrix);
      poolsMesh.setColorAt(i, white);
    }
    for (let i = 0; i < MAX_WALLS; i++) {
      const e = walls[i];
      e.active = false;
      e.done = true;
      e.age = 0;
      wallsMesh.setMatrixAt(i, dummy.matrix);
      wallsMesh.setColorAt(i, white);
    }
    for (let i = 0; i < MAX_CRATERS; i++) {
      craters[i].active = false;
      cratersMesh.setMatrixAt(i, dummy.matrix);
      cratersMesh.setColorAt(i, white);
    }

    poolWrite = 0;
    poolActive = 0;
    wallWrite = 0;
    wallActive = 0;
    craterWrite = 0;

    poolsMesh.instanceMatrix.needsUpdate = true;
    wallsMesh.instanceMatrix.needsUpdate = true;
    cratersMesh.instanceMatrix.needsUpdate = true;
    if (poolsMesh.instanceColor) poolsMesh.instanceColor.needsUpdate = true;
    if (wallsMesh.instanceColor) wallsMesh.instanceColor.needsUpdate = true;
    if (cratersMesh.instanceColor) cratersMesh.instanceColor.needsUpdate = true;
  }

  function getPoolCount(): number {
    return poolActive;
  }

  function dispose(): void {
    group.remove(cratersMesh, poolsMesh, wallsMesh);
    poolGeo.dispose();
    wallGeo.dispose();
    craterGeo.dispose();
    poolMat.dispose();
    wallMat.dispose();
    scorchMat.dispose();
    poolTex.dispose();
    wallTex.dispose();
    scorchTex.dispose();
    scorchBumpTex.dispose();
    poolsMesh.dispose();
    wallsMesh.dispose();
    cratersMesh.dispose();
  }

  return {
    group,
    emit,
    spawnPool,
    spawnWallSplatter,
    spawnCrater,
    update,
    reset,
    dispose,
    getPoolCount,
  };
}

import * as THREE from 'three';
import type { MapVignettesAPI, MapVignettesFactory } from '../../ui/polishContracts';
import type { TextureRegistry } from '../textures/types';
import type { FogOfWarAPI } from '../contracts';
import type { Elevation, GameMode, MapState, SimState, TileKind } from '../../sim/types';
import { TILE_SIZE } from '../../sim/config';
import { getTile, idx, tileToWorld, worldToTile } from '../../sim/maps';

// ============================================================================
// CYCLE 7 — MAP VIGNETTES (handcrafted non-blocking storytelling dressing)
//
// Purely visual set-dressing per scenario. Never mutates SimState, never
// blocks sim paths (placement avoids doors / covers / hazards / spawns /
// extract / objectives). Deterministic PRNG + deterministic tile scans.
// Repeated props are batched into InstancedMesh; every MeshStandardMaterial
// is injected into the Fog of War shader.
// ============================================================================

// ----------------------------------------------------------------------------
// Deterministic PRNG (mulberry32 — no Math.random anywhere)
// ----------------------------------------------------------------------------

type Rng = () => number;

function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function modeSeed(mode: GameMode): number {
  return mode === 'RAID' ? 0x5eeda11 : mode === 'DEFEND' ? 0x5eedb13 : 0x5eedc07;
}

// ----------------------------------------------------------------------------
// Placement helpers (deterministic scans over state.map)
// ----------------------------------------------------------------------------

interface Spot {
  tx: number;
  tz: number;
  x: number;
  z: number;
  elevation: Elevation;
}

const GROUND_KINDS: TileKind[] = ['OPEN', 'COURTYARD', 'INTERIOR', 'ROOF_FLOOR'];

/** Tiles the sim cares about — vignettes must not dress over these. */
function makeBlockedSet(state: SimState): Set<number> {
  const map = state.map;
  const blocked = new Set<number>();
  const markWorld = (x: number, z: number): void => {
    const t = worldToTile(x, z);
    blocked.add(idx(t.tx, t.tz));
  };
  for (const d of map.doors) blocked.add(idx(d.tx, d.tz));
  for (const c of map.covers) markWorld(c.x, c.z);
  for (const h of state.hazards) markWorld(h.x, h.z);
  for (const it of state.interactables) blocked.add(idx(it.tx, it.tz));
  for (const l of map.ladders) {
    blocked.add(idx(l.tx, l.tz));
    blocked.add(idx(l.roofTx, l.roofTz));
  }
  for (const s of map.spawnPoints) markWorld(s.x, s.z);
  for (const s of map.coopSpawnPoints) markWorld(s.x, s.z);
  for (const s of map.spawnPoints.concat(map.coopSpawnPoints)) {
    // Keep a one-tile halo around insertion points clear.
    const t = worldToTile(s.x, s.z);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const tx = t.tx + dx;
        const tz = t.tz + dz;
        if (tx >= 0 && tz >= 0 && tx < map.width && tz < map.height) blocked.add(idx(tx, tz));
      }
    }
  }
  const ex = map.extractZone;
  for (let tz = 0; tz < map.height; tz++) {
    for (let tx = 0; tx < map.width; tx++) {
      const w = tileToWorld(tx, tz);
      const dx = w.x - ex.x;
      const dz = w.z - ex.z;
      if (dx * dx + dz * dz < (ex.radius + 0.5) * (ex.radius + 0.5)) blocked.add(idx(tx, tz));
    }
  }
  if (map.intelPos) markWorld(map.intelPos.x, map.intelPos.z);
  if (map.ammoCrate) markWorld(map.ammoCrate.x, map.ammoCrate.z);
  return blocked;
}

function hasWallNeighbor(map: MapState, tx: number, tz: number): boolean {
  return (
    getTile(map, tx - 1, tz, 0) === 'WALL' ||
    getTile(map, tx + 1, tz, 0) === 'WALL' ||
    getTile(map, tx, tz - 1, 0) === 'WALL' ||
    getTile(map, tx, tz + 1, 0) === 'WALL'
  );
}

interface FindOpts {
  elevation?: Elevation;
  nearWall?: boolean;
  /** Mark a Chebyshev halo as used so sibling props spread out. */
  spread?: number;
}

/**
 * Deterministic row-major scan: lowest score wins, ties resolve to the first
 * tile in scan order. Score = squared distance to anchor (+ wall penalty).
 */
function findSpot(
  map: MapState,
  blocked: Set<number>,
  used: Set<number>,
  anchorTx: number,
  anchorTz: number,
  kinds: TileKind[],
  opts: FindOpts = {}
): Spot | null {
  const elevation: Elevation = opts.elevation ?? 0;
  let best: Spot | null = null;
  let bestScore = Infinity;
  for (let tz = 0; tz < map.height; tz++) {
    for (let tx = 0; tx < map.width; tx++) {
      const i = idx(tx, tz);
      if (blocked.has(i) || used.has(i)) continue;
      const kind = elevation === 0 ? map.ground[i] : map.roof[i];
      if (!kinds.includes(kind)) continue;
      const dx = tx - anchorTx;
      const dz = tz - anchorTz;
      let score = dx * dx + dz * dz;
      if (opts.nearWall && !hasWallNeighbor(map, tx, tz)) score += 1000;
      if (score < bestScore) {
        bestScore = score;
        const w = tileToWorld(tx, tz);
        best = { tx, tz, x: w.x, z: w.z, elevation };
      }
    }
  }
  if (best) {
    const spread = opts.spread ?? 0;
    for (let dz = -spread; dz <= spread; dz++) {
      for (let dx = -spread; dx <= spread; dx++) {
        const tx = best.tx + dx;
        const tz = best.tz + dz;
        if (tx >= 0 && tz >= 0 && tx < map.width && tz < map.height) used.add(idx(tx, tz));
      }
    }
  }
  return best;
}

interface WallFace {
  spot: Spot;
  /** Unit normal pointing from the wall into the open tile. */
  nx: number;
  nz: number;
}

/** Find a dressable floor tile flush against a wall (for shutters / wall maps). */
function findWallFace(
  map: MapState,
  blocked: Set<number>,
  used: Set<number>,
  anchorTx: number,
  anchorTz: number,
  kinds: TileKind[]
): WallFace | null {
  const spot = findSpot(map, blocked, used, anchorTx, anchorTz, kinds, { nearWall: true });
  if (!spot) return null;
  const dirs: [number, number][] = [
    [0, -1],
    [1, 0],
    [0, 1],
    [-1, 0],
  ];
  for (const [dx, dz] of dirs) {
    if (getTile(map, spot.tx + dx, spot.tz + dz, 0) === 'WALL') {
      return { spot, nx: -dx, nz: -dz };
    }
  }
  return null;
}

// ----------------------------------------------------------------------------
// Canvas texture factory (no network assets)
// ----------------------------------------------------------------------------

function makeCanvas(w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('mapVignettes: 2D canvas unavailable');
  return { canvas, ctx };
}

function canvasTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 2;
  return tex;
}

/** Corrugated shop shutter steel riddled with bullet holes. */
function makeShutterTexture(rng: Rng): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(128, 256);
  ctx.fillStyle = '#686d72';
  ctx.fillRect(0, 0, 128, 256);
  for (let x = 0; x < 128; x += 8) {
    const g = ctx.createLinearGradient(x, 0, x + 8, 0);
    g.addColorStop(0, '#7c8288');
    g.addColorStop(0.5, '#565b60');
    g.addColorStop(1, '#43484d');
    ctx.fillStyle = g;
    ctx.fillRect(x, 0, 8, 256);
  }
  // Rust streaks + grime
  for (let i = 0; i < 14; i++) {
    ctx.fillStyle = `rgba(120, 74, 40, ${0.08 + rng() * 0.12})`;
    const x = rng() * 128;
    ctx.fillRect(x, rng() * 120, 2 + rng() * 3, 40 + rng() * 120);
  }
  // Bullet holes: dark punch + bright torn rim
  for (let i = 0; i < 16; i++) {
    const x = 8 + rng() * 112;
    const y = 12 + rng() * 232;
    const r = 2.2 + rng() * 2.6;
    ctx.fillStyle = 'rgba(190, 196, 200, 0.85)';
    ctx.beginPath();
    ctx.arc(x, y, r + 1.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#0c0d0e';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  return canvasTexture(canvas);
}

/** Soft radial smoke puff. */
function makeSmokeTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(128, 128);
  const g = ctx.createRadialGradient(64, 64, 6, 64, 64, 62);
  g.addColorStop(0, 'rgba(52, 48, 46, 0.9)');
  g.addColorStop(0.55, 'rgba(44, 42, 40, 0.5)');
  g.addColorStop(1, 'rgba(38, 36, 34, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  return canvasTexture(canvas);
}

/** Hot additive fire glow. */
function makeFireTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(128, 128);
  const g = ctx.createRadialGradient(64, 74, 4, 64, 74, 60);
  g.addColorStop(0, 'rgba(255, 244, 200, 1)');
  g.addColorStop(0.3, 'rgba(255, 160, 40, 0.9)');
  g.addColorStop(0.7, 'rgba(255, 80, 10, 0.35)');
  g.addColorStop(1, 'rgba(255, 40, 0, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  return canvasTexture(canvas);
}

/** White medical crate with red cross. */
function makeCrossTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(128, 128);
  ctx.fillStyle = '#e8e6e0';
  ctx.fillRect(0, 0, 128, 128);
  ctx.strokeStyle = 'rgba(90, 88, 82, 0.5)';
  ctx.lineWidth = 4;
  ctx.strokeRect(4, 4, 120, 120);
  ctx.fillStyle = '#c8281e';
  ctx.fillRect(52, 24, 24, 80);
  ctx.fillRect(24, 52, 80, 24);
  return canvasTexture(canvas);
}

/** Hand-drawn ops wall map (colored sectors + routes). */
function makeWallMapTexture(rng: Rng, tint: string): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(256, 192);
  ctx.fillStyle = '#d8c9a3';
  ctx.fillRect(0, 0, 256, 192);
  ctx.strokeStyle = 'rgba(90, 80, 60, 0.35)';
  ctx.lineWidth = 1;
  for (let x = 0; x <= 256; x += 24) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, 192);
    ctx.stroke();
  }
  for (let y = 0; y <= 192; y += 24) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(256, y);
    ctx.stroke();
  }
  // Terrain / sector blobs
  const colors = [tint, 'rgba(70, 110, 160, 0.5)', 'rgba(120, 150, 90, 0.5)'];
  for (let i = 0; i < 6; i++) {
    ctx.fillStyle = colors[i % colors.length];
    ctx.beginPath();
    const cx = 30 + rng() * 196;
    const cy = 30 + rng() * 132;
    ctx.ellipse(cx, cy, 16 + rng() * 26, 12 + rng() * 18, rng() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }
  // Routes
  ctx.strokeStyle = '#22242a';
  ctx.lineWidth = 2.5;
  for (let i = 0; i < 3; i++) {
    ctx.beginPath();
    ctx.moveTo(rng() * 60, 192);
    ctx.bezierCurveTo(60 + rng() * 60, 120, 120 + rng() * 60, 80, 160 + rng() * 90, rng() * 50);
    ctx.stroke();
  }
  // Objective X marks
  ctx.strokeStyle = '#c8281e';
  ctx.lineWidth = 3;
  for (let i = 0; i < 3; i++) {
    const x = 40 + rng() * 180;
    const y = 30 + rng() * 130;
    ctx.beginPath();
    ctx.moveTo(x - 6, y - 6);
    ctx.lineTo(x + 6, y + 6);
    ctx.moveTo(x + 6, y - 6);
    ctx.lineTo(x - 6, y + 6);
    ctx.stroke();
  }
  ctx.strokeStyle = '#3a3428';
  ctx.lineWidth = 6;
  ctx.strokeRect(3, 3, 250, 186);
  return canvasTexture(canvas);
}

// ----------------------------------------------------------------------------
// Build context — tracks GPU resources per build for clean teardown
// ----------------------------------------------------------------------------

interface Transform {
  p: [number, number, number];
  r?: [number, number, number];
  s?: [number, number, number];
  c?: number;
}

interface BuildCtx {
  rng: Rng;
  group: THREE.Group;
  geos: THREE.BufferGeometry[];
  mats: THREE.Material[];
  texs: THREE.Texture[];
  std: (opts: THREE.MeshStandardMaterialParameters) => THREE.MeshStandardMaterial;
  basic: (opts: THREE.MeshBasicMaterialParameters) => THREE.MeshBasicMaterial;
  geo: <T extends THREE.BufferGeometry>(g: T) => T;
  tex: <T extends THREE.Texture>(t: T) => T;
  instanced: (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    xfs: Transform[],
    cast?: boolean,
    receive?: boolean
  ) => THREE.InstancedMesh;
  mesh: (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    x: number,
    y: number,
    z: number,
    cast?: boolean,
    receive?: boolean
  ) => THREE.Mesh;
}

const dummy = new THREE.Object3D();
const tmpColor = new THREE.Color();

function makeBuildCtx(
  group: THREE.Group,
  rng: Rng,
  fow: FogOfWarAPI
): BuildCtx {
  const geos: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [];
  const texs: THREE.Texture[] = [];
  const ctx: BuildCtx = {
    rng,
    group,
    geos,
    mats,
    texs,
    std: (opts) => {
      const m = new THREE.MeshStandardMaterial(opts);
      fow.injectIntoMaterial(m);
      mats.push(m);
      return m;
    },
    basic: (opts) => {
      const m = new THREE.MeshBasicMaterial(opts);
      mats.push(m);
      return m;
    },
    geo: <T extends THREE.BufferGeometry>(g: T): T => {
      geos.push(g);
      return g;
    },
    tex: <T extends THREE.Texture>(t: T): T => {
      texs.push(t);
      return t;
    },
    instanced: (geo, mat, xfs, cast = true, receive = true) => {
      const im = new THREE.InstancedMesh(geo, mat, Math.max(1, xfs.length));
      let hasColor = false;
      for (let i = 0; i < xfs.length; i++) {
        const xf = xfs[i];
        dummy.position.set(xf.p[0], xf.p[1], xf.p[2]);
        dummy.rotation.set(xf.r?.[0] ?? 0, xf.r?.[1] ?? 0, xf.r?.[2] ?? 0);
        const s = xf.s ?? [1, 1, 1];
        dummy.scale.set(s[0], s[1], s[2]);
        dummy.updateMatrix();
        im.setMatrixAt(i, dummy.matrix);
        if (xf.c !== undefined) {
          hasColor = true;
          im.setColorAt(i, tmpColor.setHex(xf.c));
        }
      }
      if (hasColor && im.instanceColor) im.instanceColor.needsUpdate = true;
      im.count = xfs.length;
      im.castShadow = cast;
      im.receiveShadow = receive;
      im.instanceMatrix.needsUpdate = true;
      group.add(im);
      return im;
    },
    mesh: (geo, mat, x, y, z, cast = true, receive = true) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.castShadow = cast;
      m.receiveShadow = receive;
      group.add(m);
      return m;
    },
  };
  return ctx;
}

// ----------------------------------------------------------------------------
// Shared prop builders
// ----------------------------------------------------------------------------

function addFireSprite(
  ctx: BuildCtx,
  fireTex: THREE.Texture,
  x: number,
  y: number,
  z: number,
  scale: number,
  phase: number
): THREE.Sprite {
  const mat = new THREE.SpriteMaterial({
    map: fireTex,
    color: 0xffc060,
    transparent: true,
    opacity: 0.85,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  ctx.mats.push(mat);
  const sprite = new THREE.Sprite(mat);
  sprite.position.set(x, y, z);
  sprite.scale.setScalar(scale);
  sprite.userData.baseScale = scale;
  sprite.userData.phase = phase;
  sprite.onBeforeRender = () => {
    const t = performance.now() * 0.001;
    const flicker = 1 + 0.08 * Math.sin(t * 11 + phase) + 0.05 * Math.sin(t * 23 + phase * 2);
    sprite.scale.setScalar(sprite.userData.baseScale * flicker);
    mat.opacity = 0.72 + 0.18 * Math.sin(t * 17 + phase);
  };
  ctx.group.add(sprite);
  return sprite;
}

function addSmokeSprite(
  ctx: BuildCtx,
  smokeTex: THREE.Texture,
  x: number,
  y: number,
  z: number,
  scale: number,
  opacity: number
): THREE.Sprite {
  const mat = new THREE.SpriteMaterial({
    map: smokeTex,
    color: 0x55504c,
    transparent: true,
    opacity,
    depthWrite: false,
  });
  ctx.mats.push(mat);
  const sprite = new THREE.Sprite(mat);
  sprite.position.set(x, y, z);
  sprite.scale.setScalar(scale);
  ctx.group.add(sprite);
  return sprite;
}

/** Simple table: plank top + 4 legs (legs batched by caller when possible). */
function tableLegs(x: number, z: number, w: number, d: number, h: number): Transform[] {
  const out: Transform[] = [];
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      out.push({ p: [x + sx * (w / 2 - 0.06), h / 2, z + sz * (d / 2 - 0.06)] });
    }
  }
  return out;
}

// ============================================================================
// RAID — Operation Red Alley
// ============================================================================

function buildRaid(
  ctx: BuildCtx,
  state: SimState,
  registry: TextureRegistry,
  blocked: Set<number>,
  used: Set<number>,
  fireTex: THREE.Texture,
  smokeTex: THREE.Texture,
  shutterTex: THREE.Texture
): void {
  const map = state.map;
  const rng = ctx.rng;

  // --- Burning tire roadblock (stacked tires + embers + cheap fire sprites) ---
  const roadblock = findSpot(map, blocked, used, 10, 21, GROUND_KINDS, { spread: 1 });
  if (roadblock) {
    const { x, z } = roadblock;
    const rubber = ctx.std({ color: 0x181614, roughness: 0.95, metalness: 0 });
    const tireGeo = ctx.geo(new THREE.TorusGeometry(0.4, 0.16, 8, 14));
    const tires: Transform[] = [];
    const stackA: [number, number] = [x - 0.5, z + 0.2];
    const stackB: [number, number] = [x + 0.55, z - 0.3];
    for (let i = 0; i < 4; i++) {
      tires.push({ p: [stackA[0], 0.16 + i * 0.29, stackA[1]], r: [Math.PI / 2, 0, rng() * 0.5] });
    }
    for (let i = 0; i < 3; i++) {
      tires.push({ p: [stackB[0], 0.16 + i * 0.29, stackB[1]], r: [Math.PI / 2, 0, rng() * 0.5] });
    }
    tires.push({ p: [x + 0.1, 0.32, z + 0.75], r: [1.25, 0.3, 0.35] }); // leaning tire
    ctx.instanced(tireGeo, rubber, tires);

    // Glowing embers nestled in the stacks (MeshBasic orange)
    const emberMat = ctx.basic({ color: 0xffffff });
    const emberGeo = ctx.geo(new THREE.IcosahedronGeometry(0.07, 0));
    const embers: Transform[] = [];
    for (let i = 0; i < 10; i++) {
      const stack = i % 2 === 0 ? stackA : stackB;
      embers.push({
        p: [stack[0] + (rng() - 0.5) * 0.5, 0.3 + rng() * 0.9, stack[1] + (rng() - 0.5) * 0.5],
        s: [0.6 + rng() * 0.9, 0.6 + rng() * 0.9, 0.6 + rng() * 0.9],
        c: rng() < 0.5 ? 0xff6a1a : 0xffb347,
      });
    }
    ctx.instanced(emberGeo, emberMat, embers, false, false);

    // Charred ground scar
    const charMat = ctx.std({ color: 0x12100e, roughness: 1 });
    const scar = ctx.mesh(ctx.geo(new THREE.CircleGeometry(1.35, 18)), charMat, x, 0.02, z, false, true);
    scar.rotation.x = -Math.PI / 2;

    addFireSprite(ctx, fireTex, stackA[0], 1.35, stackA[1], 1.35, rng() * 6);
    addFireSprite(ctx, fireTex, stackB[0], 1.1, stackB[1], 1.05, rng() * 6);
    addFireSprite(ctx, fireTex, x + 0.1, 0.7, z + 0.7, 0.7, rng() * 6);
    addSmokeSprite(ctx, smokeTex, x, 2.4, z, 1.6, 0.4);
    addSmokeSprite(ctx, smokeTex, x + 0.3, 3.6, z - 0.2, 2.2, 0.28);
  }

  // --- Strung overhead bazaar flags (catenary across the alley) ---
  const flagPalette = [0xc8322b, 0x2ba8a0, 0xe0b83c, 0xd9682a, 0xe8e2d0, 0x4a9e4e];
  const clothMat = ctx.std({
    color: 0xffffff,
    map: registry.bazaar_cloth.map,
    roughness: 0.9,
    side: THREE.DoubleSide,
  });
  const flagGeo = ctx.geo(new THREE.PlaneGeometry(0.36, 0.44));
  flagGeo.translate(0, -0.22, 0); // hang from the top edge
  const lineMat = new THREE.LineBasicMaterial({ color: 0x2c2620 });
  ctx.mats.push(lineMat);
  const flags: Transform[] = [];
  for (const tz of [15, 18]) {
    // West market block (x3..7) vs east overlook block (x22..26) wall faces.
    if (getTile(map, 7, tz, 0) !== 'WALL' || getTile(map, 22, tz, 0) !== 'WALL') continue;
    const x0 = 8 * TILE_SIZE;
    const x1 = 22 * TILE_SIZE;
    const z = tileToWorld(0, tz).z;
    const h = 3.6;
    const sag = 0.75;
    const pts: THREE.Vector3[] = [];
    const SEG = 24;
    for (let i = 0; i <= SEG; i++) {
      const t = i / SEG;
      pts.push(new THREE.Vector3(x0 + (x1 - x0) * t, h - sag * 4 * t * (1 - t), z));
    }
    const lineGeo = ctx.geo(new THREE.BufferGeometry().setFromPoints(pts));
    ctx.group.add(new THREE.Line(lineGeo, lineMat));
    const COUNT = 13;
    for (let i = 0; i < COUNT; i++) {
      const t = (i + 0.5) / COUNT;
      flags.push({
        p: [x0 + (x1 - x0) * t, h - sag * 4 * t * (1 - t), z],
        r: [(rng() - 0.5) * 0.25, (rng() - 0.5) * 0.5, (rng() - 0.5) * 0.2],
        c: flagPalette[Math.floor(rng() * flagPalette.length)],
      });
    }
  }
  if (flags.length > 0) ctx.instanced(flagGeo, clothMat, flags, false, false);

  // --- Bullet-riddled shop shutters flush against wall faces ---
  const shutterMat = ctx.std({ map: shutterTex, roughness: 0.6, metalness: 0.55 });
  const shutterGeo = ctx.geo(new THREE.BoxGeometry(1.7, 2.2, 0.07));
  const holeMat = ctx.std({ color: 0x0a0b0c, roughness: 0.9 });
  const holeGeo = ctx.geo(new THREE.SphereGeometry(0.035, 6, 5));
  const holes: Transform[] = [];
  for (const anchor of [
    [6, 21],
    [16, 21],
    [24, 21],
  ] as [number, number][]) {
    const face = findWallFace(map, blocked, used, anchor[0], anchor[1], GROUND_KINDS);
    if (!face) continue;
    const { spot, nx, nz } = face;
    const px = spot.x - nx * (TILE_SIZE / 2 - 0.05);
    const pz = spot.z - nz * (TILE_SIZE / 2 - 0.05);
    const rotY = Math.atan2(nx, nz);
    const panel = ctx.mesh(shutterGeo, shutterMat, px, 1.1, pz);
    panel.rotation.y = rotY;
    const cos = Math.cos(rotY);
    const sin = Math.sin(rotY);
    for (let i = 0; i < 6; i++) {
      const lx = (rng() - 0.5) * 1.4;
      const ly = 0.35 + rng() * 1.6;
      const lz = 0.045;
      holes.push({
        p: [px + lx * cos + lz * sin, ly, pz - lx * sin + lz * cos],
      });
    }
  }
  if (holes.length > 0) ctx.instanced(holeGeo, holeMat, holes, false, false);

  // --- Distant downed-helo wreck + rising smoke column ---
  const wreckSpot = findSpot(map, blocked, used, 26, 3, GROUND_KINDS, { spread: 1 });
  if (wreckSpot) {
    const { x, z } = wreckSpot;
    const charMetal = ctx.std({ color: 0x1d1a17, roughness: 0.9, metalness: 0.4 });
    const yaw = rng() * Math.PI * 2;
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    const local = (lx: number, ly: number, lz: number): [number, number, number] => [
      x + lx * cos + lz * sin,
      ly,
      z - lx * sin + lz * cos,
    ];
    // Fuselage silhouette (tilted), tail boom, fin, rotor blades, skids
    const fuselage = ctx.mesh(ctx.geo(new THREE.BoxGeometry(2.3, 0.85, 0.95)), charMetal, ...local(0, 0.45, 0));
    fuselage.rotation.set(0, yaw, 0.16);
    const boom = ctx.mesh(ctx.geo(new THREE.BoxGeometry(2.6, 0.2, 0.2)), charMetal, ...local(-2.2, 0.6, 0));
    boom.rotation.set(0, yaw, -0.1);
    const fin = ctx.mesh(ctx.geo(new THREE.BoxGeometry(0.12, 0.8, 0.5)), charMetal, ...local(-3.4, 0.9, 0));
    fin.rotation.y = yaw;
    const bladeGeo = ctx.geo(new THREE.BoxGeometry(3.4, 0.04, 0.16));
    const blades: Transform[] = [];
    for (let i = 0; i < 3; i++) {
      const a = yaw + (i * Math.PI * 2) / 3 + rng() * 0.3;
      blades.push({ p: local(0, 1.0, 0), r: [0.12 * (i - 1), a, 0.08] });
    }
    ctx.instanced(bladeGeo, charMetal, blades);
    const skidGeo = ctx.geo(new THREE.BoxGeometry(2.0, 0.07, 0.09));
    ctx.instanced(skidGeo, charMetal, [
      { p: local(0, 0.06, 0.55), r: [0, yaw, 0] },
      { p: local(0, 0.06, -0.55), r: [0, yaw, 0] },
    ]);
    // Burn glow + smoke column
    const emberMat = ctx.basic({ color: 0xff7020 });
    ctx.instanced(ctx.geo(new THREE.IcosahedronGeometry(0.1, 0)), emberMat, [
      { p: local(0.4, 0.5, 0.2) },
      { p: local(-0.5, 0.4, -0.2), s: [0.7, 0.7, 0.7] },
    ], false, false);
    addFireSprite(ctx, fireTex, ...local(0.2, 0.9, 0), 1.5, rng() * 6);
    let sx = x;
    let sz = z;
    for (let i = 0; i < 8; i++) {
      const t = i / 7;
      sx += (rng() - 0.35) * 0.5;
      sz += (rng() - 0.5) * 0.4;
      addSmokeSprite(ctx, smokeTex, sx, 1.4 + t * 8.0, sz, 1.3 + t * 3.6, 0.5 - t * 0.36);
    }
  }

  // --- Tea tables with stools & kettle ---
  const woodMat = ctx.std({ color: 0x8a6a48, map: registry.wood_plank.map, roughness: 0.85 });
  const topGeo = ctx.geo(new THREE.BoxGeometry(1.1, 0.07, 0.7));
  const legGeo = ctx.geo(new THREE.BoxGeometry(0.06, 0.55, 0.06));
  const stoolGeo = ctx.geo(new THREE.CylinderGeometry(0.16, 0.14, 0.32, 10));
  const kettleMat = ctx.std({ color: 0xb8b2a4, roughness: 0.35, metalness: 0.8 });
  const kettleGeo = ctx.geo(new THREE.CylinderGeometry(0.09, 0.11, 0.15, 10));
  const glassMat = ctx.std({ color: 0xc87830, roughness: 0.2, metalness: 0.1 });
  const glassGeo = ctx.geo(new THREE.CylinderGeometry(0.025, 0.02, 0.07, 6));
  const legs: Transform[] = [];
  const stools: Transform[] = [];
  const kettles: Transform[] = [];
  const glasses: Transform[] = [];
  for (const anchor of [
    [4, 22],
    [20, 24],
  ] as [number, number][]) {
    const spot = findSpot(map, blocked, used, anchor[0], anchor[1], GROUND_KINDS, { spread: 1 });
    if (!spot) continue;
    const { x, z } = spot;
    ctx.mesh(topGeo, woodMat, x, 0.58, z);
    legs.push(...tableLegs(x, z, 1.1, 0.7, 0.55));
    const stoolCount = 2 + Math.floor(rng() * 2);
    for (let i = 0; i < stoolCount; i++) {
      const a = (i / stoolCount) * Math.PI * 2 + rng() * 0.6;
      stools.push({ p: [x + Math.cos(a) * 0.85, 0.16, z + Math.sin(a) * 0.85], r: [0, rng() * Math.PI, 0] });
    }
    kettles.push({ p: [x + 0.2, 0.69, z - 0.1] });
    glasses.push({ p: [x - 0.25, 0.65, z + 0.15] });
    glasses.push({ p: [x - 0.05, 0.65, z + 0.22] });
  }
  if (legs.length > 0) ctx.instanced(legGeo, woodMat, legs);
  if (stools.length > 0) ctx.instanced(stoolGeo, woodMat, stools);
  if (kettles.length > 0) ctx.instanced(kettleGeo, kettleMat, kettles);
  if (glasses.length > 0) ctx.instanced(glassGeo, glassMat, glasses, false, false);
}

// ============================================================================
// DEFEND — Annex 13
// ============================================================================

function buildDefend(
  ctx: BuildCtx,
  state: SimState,
  registry: TextureRegistry,
  blocked: Set<number>,
  used: Set<number>,
  fireTex: THREE.Texture
): void {
  const map = state.map;
  const rng = ctx.rng;
  const steelMat = ctx.std({ color: 0x4e5359, roughness: 0.55, metalness: 0.7 });
  const woodMat = ctx.std({ color: 0x8a6a48, map: registry.wood_plank.map, roughness: 0.85 });

  // --- Floodlit perimeter watchtowers at the four courtyard corners ---
  const towerAnchors: [number, number][] = [
    [8, 8],
    [21, 8],
    [8, 21],
    [21, 21],
  ];
  const legXf: Transform[] = [];
  const braceXf: Transform[] = [];
  const platformXf: Transform[] = [];
  const railXf: Transform[] = [];
  const roofXf: Transform[] = [];
  const ladderXf: Transform[] = [];
  const lampXf: Transform[] = [];
  const towerSpots: Spot[] = [];
  for (const [ax, az] of towerAnchors) {
    const spot = findSpot(map, blocked, used, ax, az, GROUND_KINDS, { spread: 1 });
    if (!spot) continue;
    towerSpots.push(spot);
    const { x, z } = spot;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        legXf.push({ p: [x + sx * 0.65, 1.5, z + sz * 0.65] });
        railXf.push({ p: [x + sx * 0.85, 3.4, z + sz * 0.85] }); // roof corner posts
      }
    }
    // Horizontal lattice rings + face diagonals
    for (const y of [1.0, 2.0]) {
      braceXf.push({ p: [x, y, z - 0.65] });
      braceXf.push({ p: [x, y, z + 0.65] });
      braceXf.push({ p: [x - 0.65, y, z], r: [0, Math.PI / 2, 0] });
      braceXf.push({ p: [x + 0.65, y, z], r: [0, Math.PI / 2, 0] });
    }
    for (const sz of [-1, 1]) {
      braceXf.push({ p: [x, 1.5, z + sz * 0.65], r: [0, 0, 0.72], s: [1.5, 1, 1] });
      braceXf.push({ p: [x, 1.5, z + sz * 0.65], r: [0, 0, -0.72], s: [1.5, 1, 1] });
    }
    for (const sx of [-1, 1]) {
      braceXf.push({ p: [x + sx * 0.65, 1.5, z], r: [0.72, Math.PI / 2, 0], s: [1.5, 1, 1] });
      braceXf.push({ p: [x + sx * 0.65, 1.5, z], r: [-0.72, Math.PI / 2, 0], s: [1.5, 1, 1] });
    }
    platformXf.push({ p: [x, 3.05, z] });
    // Guard rails
    railXf.push({ p: [x, 3.62, z - 0.9], s: [1.47, 1, 1] });
    railXf.push({ p: [x, 3.62, z + 0.9], s: [1.47, 1, 1] });
    railXf.push({ p: [x - 0.9, 3.62, z], r: [0, Math.PI / 2, 0], s: [1.47, 1, 1] });
    railXf.push({ p: [x + 0.9, 3.62, z], r: [0, Math.PI / 2, 0], s: [1.47, 1, 1] });
    roofXf.push({ p: [x, 4.2, z], r: [0, Math.PI / 4, 0] });
    // Ladder on the inward face
    const inwardX = x < 30 ? 1 : -1;
    ladderXf.push({ p: [x + inwardX * 0.72, 1.55, z - 0.22], s: [1, 20, 1] });
    ladderXf.push({ p: [x + inwardX * 0.72, 1.55, z + 0.22], s: [1, 20, 1] });
    for (let i = 0; i < 6; i++) {
      ladderXf.push({ p: [x + inwardX * 0.72, 0.4 + i * 0.5, z], r: [Math.PI / 2, 0, 0], s: [1, 3.4, 1] });
    }
    lampXf.push({ p: [x, 3.3, z] });
  }
  if (towerSpots.length > 0) {
    ctx.instanced(ctx.geo(new THREE.BoxGeometry(0.12, 3.0, 0.12)), steelMat, legXf);
    ctx.instanced(ctx.geo(new THREE.BoxGeometry(1.3, 0.05, 0.05)), steelMat, braceXf);
    ctx.instanced(ctx.geo(new THREE.BoxGeometry(1.9, 0.12, 1.9)), woodMat, platformXf);
    ctx.instanced(ctx.geo(new THREE.BoxGeometry(1.3, 0.06, 0.06)), steelMat, railXf);
    ctx.instanced(ctx.geo(new THREE.ConeGeometry(1.55, 0.7, 4)), woodMat, roofXf);
    ctx.instanced(ctx.geo(new THREE.BoxGeometry(0.05, 0.15, 0.05)), steelMat, ladderXf);
    ctx.instanced(ctx.geo(new THREE.BoxGeometry(0.32, 0.22, 0.32)), steelMat, lampXf);
    // Bright lamp glow + downward light cones (cheap additive, non-blocking)
    const coneMat = ctx.basic({
      color: 0xffd9a0,
      transparent: true,
      opacity: 0.1,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const coneGeo = ctx.geo(new THREE.ConeGeometry(2.1, 3.2, 12, 1, true));
    for (const spot of towerSpots) {
      const cone = ctx.mesh(coneGeo, coneMat, spot.x, 1.62, spot.z, false, false);
      cone.renderOrder = 2;
      const glowMat = new THREE.SpriteMaterial({
        map: fireTex,
        color: 0xffe8b8,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      ctx.mats.push(glowMat);
      const glow = new THREE.Sprite(glowMat);
      glow.position.set(spot.x, 3.28, spot.z);
      glow.scale.setScalar(1.0);
      ctx.group.add(glow);
    }
  }

  // --- Ammo staging bay: pallets, strapped ammo boxes, barrels ---
  const ammoSpot = findSpot(map, blocked, used, 20, 18, GROUND_KINDS, { spread: 1 });
  if (ammoSpot) {
    const { x, z } = ammoSpot;
    const palletGeo = ctx.geo(new THREE.BoxGeometry(1.2, 0.09, 1.0));
    ctx.instanced(palletGeo, woodMat, [
      { p: [x - 0.65, 0.045, z] },
      { p: [x + 0.65, 0.045, z + 0.15], r: [0, 0.2, 0] },
    ]);
    const boxMat = ctx.std({ color: 0x4a5d3a, roughness: 0.8 });
    const boxGeo = ctx.geo(new THREE.BoxGeometry(0.42, 0.24, 0.26));
    const strapGeo = ctx.geo(new THREE.BoxGeometry(0.44, 0.26, 0.05));
    const strapMat = ctx.std({ color: 0x24282c, roughness: 0.7 });
    const boxes: Transform[] = [];
    const straps: Transform[] = [];
    for (let p = 0; p < 2; p++) {
      const px = x - 0.65 + p * 1.3;
      const pz = z + p * 0.15;
      for (let layer = 0; layer < 2; layer++) {
        const count = layer === 0 ? 3 : 2;
        for (let i = 0; i < count; i++) {
          const bx = px - 0.35 + i * 0.45 + (layer === 1 ? 0.22 : 0);
          const by = 0.09 + 0.12 + layer * 0.25;
          const ry = (rng() - 0.5) * 0.12;
          boxes.push({ p: [bx, by, pz], r: [0, ry, 0], c: rng() < 0.3 ? 0x55663f : 0x4a5d3a });
          straps.push({ p: [bx, by, pz], r: [0, ry, 0] });
        }
      }
    }
    ctx.instanced(boxGeo, boxMat, boxes);
    ctx.instanced(strapGeo, strapMat, straps, false, false);
    const barrelGeo = ctx.geo(new THREE.CylinderGeometry(0.24, 0.24, 0.62, 12));
    const barrelMat = ctx.std({ color: 0xffffff, roughness: 0.6, metalness: 0.4 });
    ctx.instanced(barrelGeo, barrelMat, [
      { p: [x + 0.2, 0.31, z - 0.85], c: 0x5a5f52 },
      { p: [x + 0.75, 0.31, z - 0.7], c: 0x7a4a30 },
      { p: [x + 0.5, 0.31, z - 1.15], c: 0x4a5d3a },
    ]);
  }

  // --- Sandbagged comms bunker with glowing laptops / radio stack ---
  const commsSpot = findSpot(map, blocked, used, 9, 19, GROUND_KINDS, { spread: 1 });
  if (commsSpot) {
    const { x, z } = commsSpot;
    const bagMat = ctx.std({ color: 0x9a8a68, map: registry.burlap_sandbag.map, roughness: 1 });
    const bagGeo = ctx.geo(new THREE.CapsuleGeometry(0.16, 0.34, 3, 8));
    const bags: Transform[] = [];
    // U-shape opening east (toward the courtyard center)
    const rows: [number, number, number][] = [];
    for (let i = -2; i <= 2; i++) rows.push([x - 0.85, z + i * 0.5, Math.PI / 2]); // west wall of bags
    for (let i = 0; i < 2; i++) {
      rows.push([x - 0.4 + i * 0.5, z - 1.05, 0]);
      rows.push([x - 0.4 + i * 0.5, z + 1.05, 0]);
    }
    for (const [bx, bz, yaw] of rows) {
      bags.push({ p: [bx, 0.17, bz], r: [0, yaw, Math.PI / 2] });
      bags.push({ p: [bx + 0.06, 0.47, bz + 0.08], r: [0, yaw + 0.15, Math.PI / 2] });
    }
    ctx.instanced(bagGeo, bagMat, bags);
    // Desk + glowing laptops
    ctx.mesh(ctx.geo(new THREE.BoxGeometry(0.9, 0.06, 0.6)), woodMat, x - 0.25, 0.62, z);
    ctx.instanced(ctx.geo(new THREE.BoxGeometry(0.06, 0.6, 0.06)), woodMat, tableLegs(x - 0.25, z, 0.9, 0.6, 0.6));
    const laptopBase = ctx.geo(new THREE.BoxGeometry(0.3, 0.02, 0.22));
    const laptopMat = ctx.std({ color: 0x22262a, roughness: 0.6 });
    const screenMat = ctx.std({
      color: 0x0a1410,
      emissive: 0x66ffc9,
      emissiveIntensity: 1.3,
      roughness: 0.4,
    });
    const screenGeo = ctx.geo(new THREE.PlaneGeometry(0.28, 0.19));
    for (const dz of [-0.18, 0.18]) {
      ctx.mesh(laptopBase, laptopMat, x - 0.3, 0.66, z + dz, false, false);
      const screen = ctx.mesh(screenGeo, screenMat, x - 0.42, 0.78, z + dz, false, false);
      screen.rotation.set(0, Math.PI / 2, 0);
      screen.rotateX(-0.3);
    }
    // Radio stack + antenna
    const radioMat = ctx.std({ color: 0x2c3028, roughness: 0.7 });
    const radioGeo = ctx.geo(new THREE.BoxGeometry(0.34, 0.16, 0.26));
    ctx.instanced(radioGeo, radioMat, [
      { p: [x + 0.15, 0.08, z + 0.55] },
      { p: [x + 0.15, 0.24, z + 0.55], r: [0, 0.1, 0] },
      { p: [x + 0.15, 0.4, z + 0.55], r: [0, -0.08, 0] },
    ]);
    ctx.mesh(ctx.geo(new THREE.CylinderGeometry(0.012, 0.012, 1.0, 5)), steelMat, x + 0.28, 0.95, z + 0.62, false, false);
    const ledMat = ctx.basic({ color: 0xff4030 });
    ctx.mesh(ctx.geo(new THREE.SphereGeometry(0.022, 6, 5)), ledMat, x + 0.15, 0.49, z + 0.42, false, false);
  }

  // --- Medical cot corner: white cots, red cross crate, IV stand ---
  const medSpot = findSpot(map, blocked, used, 9, 12, GROUND_KINDS, { spread: 1 });
  if (medSpot) {
    const { x, z } = medSpot;
    const cotFrameMat = ctx.std({ color: 0x6a6f72, roughness: 0.5, metalness: 0.6 });
    const whiteMat = ctx.std({ color: 0xe8e6e0, roughness: 0.9 });
    const frameGeo = ctx.geo(new THREE.BoxGeometry(0.6, 0.07, 1.7));
    const mattressGeo = ctx.geo(new THREE.BoxGeometry(0.55, 0.08, 1.62));
    const cotLegGeo = ctx.geo(new THREE.BoxGeometry(0.05, 0.4, 0.05));
    const cotLegs: Transform[] = [];
    for (const dz of [-0.55, 0.55]) {
      ctx.mesh(frameGeo, cotFrameMat, x, 0.42, z + dz);
      ctx.mesh(mattressGeo, whiteMat, x, 0.5, z + dz);
      cotLegs.push(...tableLegs(x, z + dz, 0.6, 1.7, 0.4));
    }
    ctx.instanced(cotLegGeo, cotFrameMat, cotLegs);
    // Red cross crate
    const crossMat = ctx.std({ map: ctx.tex(makeCrossTexture()), roughness: 0.8 });
    ctx.mesh(ctx.geo(new THREE.BoxGeometry(0.5, 0.4, 0.5)), crossMat, x + 0.75, 0.2, z - 0.9);
    // IV stand
    ctx.mesh(ctx.geo(new THREE.CylinderGeometry(0.02, 0.02, 1.7, 6)), cotFrameMat, x + 0.7, 0.85, z + 0.2, false, false);
    ctx.mesh(ctx.geo(new THREE.CylinderGeometry(0.16, 0.16, 0.03, 10)), cotFrameMat, x + 0.7, 0.02, z + 0.2, false, true);
    const bagMat = ctx.std({ color: 0xdfe8ea, transparent: true, opacity: 0.85, roughness: 0.4 });
    ctx.mesh(ctx.geo(new THREE.BoxGeometry(0.1, 0.17, 0.045)), bagMat, x + 0.7, 1.55, z + 0.2, false, false);
  }
}

// ============================================================================
// NIGHT_RAID — Compound Zero
// ============================================================================

function buildNightRaid(
  ctx: BuildCtx,
  state: SimState,
  registry: TextureRegistry,
  blocked: Set<number>,
  used: Set<number>,
  fireTex: THREE.Texture
): void {
  const map = state.map;
  const rng = ctx.rng;
  const steelMat = ctx.std({ color: 0x3c4046, roughness: 0.55, metalness: 0.7 });

  // --- Barbed-wire concrete perimeter: low blocks + razor coil + posts + wire ---
  const concreteMat = ctx.std({ color: 0x9a9a96, map: registry.reinforced_concrete.map, roughness: 0.95 });
  const blockGeo = ctx.geo(new THREE.BoxGeometry(1.7, 0.75, 0.45));
  const coilGeo = ctx.geo(new THREE.TorusGeometry(0.28, 0.018, 5, 14));
  const postGeo = ctx.geo(new THREE.CylinderGeometry(0.035, 0.035, 1.5, 6));
  const blocks: Transform[] = [];
  const coils: Transform[] = [];
  const posts: Transform[] = [];
  const wirePts: number[] = [];
  interface Run {
    spots: { x: number; z: number; px: number; pz: number }[];
  }
  const runs: Run[] = [];
  const runDefs: { fixed: number; axis: 'x' | 'z'; from: number; to: number; outward: [number, number] }[] = [
    { fixed: 21, axis: 'x', from: 6, to: 23, outward: [0, 1] }, // south exterior
    { fixed: 3, axis: 'x', from: 6, to: 23, outward: [0, -1] }, // north exterior
    { fixed: 4, axis: 'z', from: 6, to: 18, outward: [-1, 0] }, // west exterior
    { fixed: 25, axis: 'z', from: 6, to: 18, outward: [1, 0] }, // east exterior
  ];
  for (const def of runDefs) {
    const run: Run = { spots: [] };
    for (let v = def.from; v <= def.to; v += 3) {
      const tx = def.axis === 'x' ? v : def.fixed;
      const tz = def.axis === 'x' ? def.fixed : v;
      const i = idx(tx, tz);
      if (blocked.has(i) || used.has(i)) continue;
      if (!GROUND_KINDS.includes(map.ground[i])) continue;
      used.add(i);
      const w = tileToWorld(tx, tz);
      const dirX = def.axis === 'x' ? 1 : 0;
      const dirZ = def.axis === 'z' ? 1 : 0;
      const px = w.x + def.outward[0] * 0.55;
      const pz = w.z + def.outward[1] * 0.55;
      run.spots.push({ x: w.x, z: w.z, px, pz });
      blocks.push({
        p: [w.x, 0.375, w.z],
        r: [0, def.axis === 'z' ? Math.PI / 2 : 0, 0],
      });
      for (let c = -1; c <= 1; c++) {
        coils.push({
          p: [w.x + dirX * c * 0.5, 0.86, w.z + dirZ * c * 0.5],
          r: [Math.PI / 2 + (rng() - 0.5) * 0.3, 0, (rng() - 0.5) * 0.4],
        });
      }
      posts.push({ p: [px, 0.75, pz] });
    }
    runs.push(run);
  }
  // Wire strands between successive posts (3 heights + barb crosses)
  for (const run of runs) {
    for (let i = 0; i + 1 < run.spots.length; i++) {
      const a = run.spots[i];
      const b = run.spots[i + 1];
      const ax = a.px;
      const az = a.pz;
      const bx = b.px;
      const bz = b.pz;
      for (const h of [0.95, 1.2, 1.45]) {
        wirePts.push(ax, h, az, bx, h, bz);
        // Barb cross at midpoint
        const mx = (ax + bx) / 2;
        const mz = (az + bz) / 2;
        wirePts.push(mx - 0.05, h - 0.05, mz, mx + 0.05, h + 0.05, mz);
        wirePts.push(mx - 0.05, h + 0.05, mz, mx + 0.05, h - 0.05, mz);
      }
    }
  }
  if (blocks.length > 0) {
    ctx.instanced(blockGeo, concreteMat, blocks);
    ctx.instanced(coilGeo, steelMat, coils, false, false);
    ctx.instanced(postGeo, steelMat, posts);
    const wireGeo = ctx.geo(new THREE.BufferGeometry());
    wireGeo.setAttribute('position', new THREE.Float32BufferAttribute(wirePts, 3));
    const wireMat = new THREE.LineBasicMaterial({ color: 0x3a3d40 });
    ctx.mats.push(wireMat);
    ctx.group.add(new THREE.LineSegments(wireGeo, wireMat));
  }

  // --- Dark courtyard fountain: stone basin + water disc + center tier ---
  const fountainSpot = findSpot(map, blocked, used, 13, 17, ['COURTYARD'], { spread: 1 });
  if (fountainSpot) {
    const { x, z } = fountainSpot;
    const stoneMat = ctx.std({ color: 0x8a8580, map: registry.courtyard_stone.map, roughness: 0.9 });
    const waterMat = ctx.std({
      color: 0x0d1b26,
      roughness: 0.12,
      metalness: 0.7,
      emissive: 0x06121c,
      emissiveIntensity: 0.5,
    });
    ctx.mesh(ctx.geo(new THREE.CylinderGeometry(1.15, 1.25, 0.5, 18)), stoneMat, x, 0.25, z);
    const rim = ctx.mesh(ctx.geo(new THREE.TorusGeometry(1.12, 0.09, 8, 20)), stoneMat, x, 0.52, z);
    rim.rotation.x = Math.PI / 2;
    const water = ctx.mesh(ctx.geo(new THREE.CircleGeometry(1.05, 20)), waterMat, x, 0.46, z, false, true);
    water.rotation.x = -Math.PI / 2;
    ctx.mesh(ctx.geo(new THREE.CylinderGeometry(0.16, 0.22, 0.7, 10)), stoneMat, x, 0.8, z);
    ctx.mesh(ctx.geo(new THREE.CylinderGeometry(0.45, 0.3, 0.18, 12)), stoneMat, x, 1.15, z);
    const tierWater = ctx.mesh(ctx.geo(new THREE.CircleGeometry(0.4, 14)), waterMat, x, 1.25, z, false, false);
    tierWater.rotation.x = -Math.PI / 2;
  }

  // --- Interior briefing room: wall maps, table & chairs ---
  const briefSpot = findSpot(map, blocked, used, 12, 8, ['INTERIOR'], { nearWall: true, spread: 1 });
  if (briefSpot) {
    const { x, z } = briefSpot;
    const woodMat = ctx.std({ color: 0x6a5238, map: registry.wood_plank.map, roughness: 0.85 });
    ctx.mesh(ctx.geo(new THREE.BoxGeometry(1.6, 0.08, 0.9)), woodMat, x, 0.74, z);
    ctx.instanced(ctx.geo(new THREE.BoxGeometry(0.07, 0.72, 0.07)), woodMat, tableLegs(x, z, 1.6, 0.9, 0.72));
    // Chairs on the long sides
    const seatGeo = ctx.geo(new THREE.BoxGeometry(0.36, 0.05, 0.36));
    const backGeo = ctx.geo(new THREE.BoxGeometry(0.36, 0.42, 0.05));
    const chairLegGeo = ctx.geo(new THREE.BoxGeometry(0.04, 0.44, 0.04));
    const seats: Transform[] = [];
    const backs: Transform[] = [];
    const chairLegs: Transform[] = [];
    for (const sx of [-0.5, 0.5]) {
      for (const sz of [-1, 1]) {
        const cx = x + sx;
        const cz = z + sz * 0.85;
        seats.push({ p: [cx, 0.45, cz] });
        backs.push({ p: [cx, 0.68, cz + sz * 0.17] });
        chairLegs.push(...tableLegs(cx, cz, 0.36, 0.36, 0.44));
      }
    }
    ctx.instanced(seatGeo, woodMat, seats);
    ctx.instanced(backGeo, woodMat, backs);
    ctx.instanced(chairLegGeo, woodMat, chairLegs);
    // Colored canvas wall maps on adjacent wall faces
    const mapTints = ['rgba(180, 60, 40, 0.5)', 'rgba(60, 90, 150, 0.5)'];
    let mapIdx = 0;
    const dirs: [number, number][] = [
      [0, -1],
      [1, 0],
      [0, 1],
      [-1, 0],
    ];
    for (const [dx, dz] of dirs) {
      if (mapIdx >= 2) break;
      if (getTile(map, briefSpot.tx + dx, briefSpot.tz + dz, 0) !== 'WALL') continue;
      const nx = -dx;
      const nz = -dz;
      const px = x - nx * (TILE_SIZE / 2 - 0.06);
      const pz = z - nz * (TILE_SIZE / 2 - 0.06);
      const mapMat = ctx.std({
        map: ctx.tex(makeWallMapTexture(rng, mapTints[mapIdx])),
        roughness: 0.9,
        emissive: 0x1a1610,
        emissiveIntensity: 0.35,
      });
      const plane = ctx.mesh(ctx.geo(new THREE.PlaneGeometry(1.3, 0.95)), mapMat, px, 1.75, pz, false, false);
      plane.rotation.y = Math.atan2(nx, nz);
      mapIdx++;
    }
  }

  // --- Humming server racks with blinking green LEDs ---
  const serverSpot = findSpot(map, blocked, used, 18, 10, ['INTERIOR'], { nearWall: true, spread: 1 });
  if (serverSpot) {
    const { x, z } = serverSpot;
    const rackMat = ctx.std({ color: 0x14161a, roughness: 0.6, metalness: 0.5 });
    const rackGeo = ctx.geo(new THREE.BoxGeometry(0.65, 1.85, 0.5));
    const rackXf: Transform[] = [];
    const ledXf: Transform[] = [];
    for (let r = 0; r < 3; r++) {
      const rx = x - 0.8 + r * 0.8;
      rackXf.push({ p: [rx, 0.925, z] });
      for (let row = 0; row < 6; row++) {
        for (let col = 0; col < 3; col++) {
          ledXf.push({ p: [rx - 0.18 + col * 0.18, 0.35 + row * 0.26, z + 0.26] });
        }
      }
    }
    ctx.instanced(rackGeo, rackMat, rackXf);
    const ledMat = ctx.basic({ color: 0xffffff });
    const leds = ctx.instanced(ctx.geo(new THREE.BoxGeometry(0.035, 0.035, 0.02)), ledMat, ledXf, false, false);
    const ledCount = ledXf.length;
    leds.onBeforeRender = () => {
      const t = performance.now() * 0.001;
      for (let i = 0; i < ledCount; i++) {
        const on = (t * 1.7 + i * 0.618) % 1 < 0.55;
        leds.setColorAt(i, tmpColor.setHex(on ? 0x52ff7a : 0x0c3a1a));
      }
      if (leds.instanceColor) leds.instanceColor.needsUpdate = true;
    };
    // Faint status strip glow per rack
    const stripMat = ctx.std({ color: 0x0a1410, emissive: 0x1f6a3a, emissiveIntensity: 0.8, roughness: 0.5 });
    const stripGeo = ctx.geo(new THREE.PlaneGeometry(0.5, 0.06));
    for (let r = 0; r < 3; r++) {
      ctx.mesh(stripGeo, stripMat, x - 0.8 + r * 0.8, 1.72, z + 0.255, false, false);
    }
  }

  // --- Exterior sodium floodlight masts ---
  const mastAnchors: [number, number][] = [
    [11, 19],
    [19, 19],
  ];
  const poleGeo = ctx.geo(new THREE.CylinderGeometry(0.07, 0.09, 4.4, 8));
  const armGeo = ctx.geo(new THREE.BoxGeometry(0.7, 0.06, 0.06));
  const headGeo = ctx.geo(new THREE.BoxGeometry(0.3, 0.14, 0.22));
  const coneMat = ctx.basic({
    color: 0xffc266,
    transparent: true,
    opacity: 0.08,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const coneGeo = ctx.geo(new THREE.ConeGeometry(1.9, 4.2, 12, 1, true));
  for (const [ax, az] of mastAnchors) {
    const spot = findSpot(map, blocked, used, ax, az, GROUND_KINDS, { spread: 1 });
    if (!spot) continue;
    const { x, z } = spot;
    ctx.mesh(poleGeo, steelMat, x, 2.2, z);
    ctx.mesh(armGeo, steelMat, x, 4.32, z, false, false);
    const head = ctx.mesh(headGeo, steelMat, x, 4.24, z, false, false);
    head.rotation.z = 0.25;
    const cone = ctx.mesh(coneGeo, coneMat, x, 2.1, z, false, false);
    cone.renderOrder = 2;
    const glowMat = new THREE.SpriteMaterial({
      map: fireTex,
      color: 0xffd080,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    ctx.mats.push(glowMat);
    const glow = new THREE.Sprite(glowMat);
    glow.position.set(x, 4.2, z);
    glow.scale.setScalar(1.15);
    ctx.group.add(glow);
  }
}

// ============================================================================
// Factory
// ============================================================================

export function createMapVignettes(registry: TextureRegistry, fow: FogOfWarAPI): MapVignettesAPI {
  const group = new THREE.Group();
  group.name = 'MapVignettes';

  // Cached procedural textures (owned here, disposed on dispose()).
  let fireTex: THREE.CanvasTexture | null = null;
  let smokeTex: THREE.CanvasTexture | null = null;
  let shutterTex: THREE.CanvasTexture | null = null;
  const ownedTextures: THREE.Texture[] = [];

  let buildGeos: THREE.BufferGeometry[] = [];
  let buildMats: THREE.Material[] = [];
  let buildTexs: THREE.Texture[] = [];

  function clearBuild(): void {
    group.traverse((obj) => {
      const im = obj as THREE.InstancedMesh;
      if (im.isInstancedMesh) im.dispose();
    });
    for (const g of buildGeos) g.dispose();
    for (const m of buildMats) m.dispose();
    for (const t of buildTexs) t.dispose();
    buildGeos = [];
    buildMats = [];
    buildTexs = [];
    group.clear();
  }

  function build(mode: GameMode, state: SimState): void {
    clearBuild();
    const rng = mulberry32((state.seed ^ modeSeed(mode)) >>> 0);
    const ctx = makeBuildCtx(group, rng, fow);
    buildGeos = ctx.geos;
    buildMats = ctx.mats;
    buildTexs = ctx.texs;

    if (!fireTex) {
      fireTex = makeFireTexture();
      ownedTextures.push(fireTex);
    }
    if (!smokeTex) {
      smokeTex = makeSmokeTexture();
      ownedTextures.push(smokeTex);
    }
    if (!shutterTex) {
      shutterTex = makeShutterTexture(mulberry32(0xb011e7));
      ownedTextures.push(shutterTex);
    }

    const blocked = makeBlockedSet(state);
    const used = new Set<number>();
    switch (mode) {
      case 'RAID':
        buildRaid(ctx, state, registry, blocked, used, fireTex, smokeTex, shutterTex);
        break;
      case 'DEFEND':
        buildDefend(ctx, state, registry, blocked, used, fireTex);
        break;
      case 'NIGHT_RAID':
        buildNightRaid(ctx, state, registry, blocked, used, fireTex);
        break;
    }
  }

  function dispose(): void {
    clearBuild();
    for (const tex of ownedTextures) tex.dispose();
    ownedTextures.length = 0;
    fireTex = null;
    smokeTex = null;
    shutterTex = null;
  }

  return { group, build, dispose };
}

/** Named factory-compatible export for the polish registry. */
export const mapVignettesFactory: MapVignettesFactory = createMapVignettes;

import * as THREE from 'three';
import { TILE_SIZE } from '../../sim/config.ts';
import type { SimState } from '../../sim/types.ts';
import type { TextureKey, TextureRegistry, AlleyClutterAPI } from '../textures/types.ts';
import type { FogOfWarAPI } from '../contracts.ts';

// ============================================================================
// Cycle 2 — Alley Clutter (B5)
// Utility poles, overhead catenary power cables, desert trash, corrugated
// lean-tos and roadside stone clusters. Deterministic (seeded PRNG), batched
// into a small number of draw calls, FoW-injected MeshStandardMaterials.
// ============================================================================

const HALF_TILE = TILE_SIZE * 0.5;

const WIRE_Y_MAIN = 5.66;
const WIRE_Y_TOP = 6.06;
const WIRE_OFFSETS = [-0.62, 0.62] as const;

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

function hashSeed(seed: number, x: number, z: number): number {
  let h = (seed ^ Math.imul(x + 17, 374761393) ^ Math.imul(z + 31, 668265263)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

/** Merge freshly created geometries (with position/normal/uv) into one non-indexed BufferGeometry. */
function mergeGeos(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let total = 0;
  const flat: THREE.BufferGeometry[] = [];
  for (const src of geos) {
    const g = src.index ? src.toNonIndexed() : src;
    flat.push(g);
    total += g.getAttribute('position').count;
  }
  const pos = new Float32Array(total * 3);
  const nor = new Float32Array(total * 3);
  const uv = new Float32Array(total * 2);
  let v = 0;
  for (const g of flat) {
    const p = g.getAttribute('position');
    const n = g.getAttribute('normal');
    const u = g.getAttribute('uv');
    for (let i = 0; i < p.count; i++, v++) {
      pos[v * 3] = p.getX(i);
      pos[v * 3 + 1] = p.getY(i);
      pos[v * 3 + 2] = p.getZ(i);
      if (n) {
        nor[v * 3] = n.getX(i);
        nor[v * 3 + 1] = n.getY(i);
        nor[v * 3 + 2] = n.getZ(i);
      }
      if (u) {
        uv[v * 2] = u.getX(i);
        uv[v * 2 + 1] = u.getY(i);
      }
    }
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

function buildPoleGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  // Main shaft: ~0.22 radius, 6.5 tall, base at y=0
  const shaft = new THREE.CylinderGeometry(0.19, 0.25, 6.5, 10, 1);
  shaft.translate(0, 3.25, 0);
  parts.push(shaft);

  // Concrete footing collar
  const collar = new THREE.CylinderGeometry(0.31, 0.36, 0.34, 8);
  collar.translate(0, 0.17, 0);
  parts.push(collar);

  // Crossarms (local X spans wire offsets)
  const armMain = new THREE.BoxGeometry(1.9, 0.13, 0.13);
  armMain.translate(0, 5.55, 0);
  parts.push(armMain);

  const armTop = new THREE.BoxGeometry(1.45, 0.11, 0.11);
  armTop.translate(0, 5.95, 0);
  parts.push(armTop);

  // Diagonal braces
  const braceL = new THREE.BoxGeometry(0.72, 0.08, 0.08);
  braceL.rotateZ(Math.PI * 0.25);
  braceL.translate(-0.28, 5.2, 0);
  parts.push(braceL);

  const braceR = new THREE.BoxGeometry(0.72, 0.08, 0.08);
  braceR.rotateZ(-Math.PI * 0.25);
  braceR.translate(0.28, 5.2, 0);
  parts.push(braceR);

  // Insulators
  for (const ox of [-0.62, 0.62]) {
    const ins = new THREE.CylinderGeometry(0.065, 0.075, 0.2, 6);
    ins.translate(ox, 5.68, 0);
    parts.push(ins);
  }
  const insMid = new THREE.CylinderGeometry(0.06, 0.07, 0.16, 6);
  insMid.translate(0, WIRE_Y_MAIN + 0.02, 0);
  parts.push(insMid);
  const insTop = new THREE.CylinderGeometry(0.06, 0.07, 0.18, 6);
  insTop.translate(0, 6.08, 0);
  parts.push(insTop);

  return mergeGeos(parts);
}

interface Pole {
  x: number;
  z: number;
  yaw: number;
  concrete: boolean;
}

interface PoleLink {
  a: number;
  b: number;
  dist: number;
}

const WORLD_DIRS: ReadonlyArray<{ dx: number; dz: number }> = [
  { dx: 1, dz: 0 },
  { dx: -1, dz: 0 },
  { dx: 0, dz: 1 },
  { dx: 0, dz: -1 },
];

export function createAlleyClutter(): AlleyClutterAPI {
  const group = new THREE.Group();
  group.name = 'alleyClutter';

  let geos: THREE.BufferGeometry[] = [];
  let mats: THREE.Material[] = [];
  let instanced: THREE.InstancedMesh[] = [];

  function clearContent(): void {
    for (const child of [...group.children]) group.remove(child);
    for (const m of instanced) m.dispose();
    instanced = [];
    for (const g of geos) g.dispose();
    geos = [];
    for (const m of mats) m.dispose();
    mats = [];
  }

  function build(state: SimState, registry: TextureRegistry, fow: FogOfWarAPI): void {
    clearContent();

    const map = state.map;
    const W = map.width;
    const H = map.height;
    const idxOf = (tx: number, tz: number): number => tz * W + tx;
    const inBounds = (tx: number, tz: number): boolean => tx >= 0 && tz >= 0 && tx < W && tz < H;

    const isIntactWall = (tx: number, tz: number): boolean => {
      if (!inBounds(tx, tz)) return true;
      const i = idxOf(tx, tz);
      return map.ground[i] === 'WALL' && !map.wallRubble[i];
    };
    const isWallMaterial = (tx: number, tz: number): string => {
      if (!inBounds(tx, tz)) return 'REINFORCED';
      return map.wallMaterials[idxOf(tx, tz)] ?? 'REINFORCED';
    };
    const isOpenTile = (tx: number, tz: number): boolean => {
      const k = map.ground[idxOf(tx, tz)];
      return k === 'OPEN' || k === 'COURTYARD';
    };

    const seed =
      ((state.seed >>> 0) ^
        0x9e3779b9 ^
        (state.mode === 'RAID' ? 0x11 : state.mode === 'DEFEND' ? 0x22 : 0x33)) >>>
      0;
    const rng = mulberry32(seed);

    // ------------------------------------------------------------------
    // Tile occupancy mask (avoid props on covers, hazards, spawns, extract)
    // ------------------------------------------------------------------
    const blocked = new Set<number>();
    const markTile = (tx: number, tz: number): void => {
      if (inBounds(tx, tz)) blocked.add(idxOf(tx, tz));
    };
    const markWorld = (x: number, z: number): void => {
      markTile(Math.floor(x / TILE_SIZE), Math.floor(z / TILE_SIZE));
    };

    for (const c of map.covers ?? []) if (c.elevation === 0) markWorld(c.x, c.z);
    for (const h of state.hazards ?? []) if (h.elevation === 0) markWorld(h.x, h.z);
    for (const it of state.interactables ?? []) if (it.elevation === 0) markTile(it.tx, it.tz);
    for (const l of map.ladders ?? []) markTile(l.tx, l.tz);
    for (const s of map.spawnPoints ?? []) markWorld(s.x, s.z);
    for (const s of map.coopSpawnPoints ?? []) markWorld(s.x, s.z);
    for (const d of map.doors ?? []) markTile(d.tx, d.tz);

    // Keep the extract zone clear of clutter
    const ez = map.extractZone;
    if (ez) {
      const r = ez.radius + 0.8;
      const t0x = Math.floor((ez.x - r) / TILE_SIZE);
      const t1x = Math.floor((ez.x + r) / TILE_SIZE);
      const t0z = Math.floor((ez.z - r) / TILE_SIZE);
      const t1z = Math.floor((ez.z + r) / TILE_SIZE);
      for (let tz = t0z; tz <= t1z; tz++) {
        for (let tx = t0x; tx <= t1x; tx++) {
          if (!inBounds(tx, tz)) continue;
          const cx = (tx + 0.5) * TILE_SIZE;
          const cz = (tz + 0.5) * TILE_SIZE;
          if ((cx - ez.x) ** 2 + (cz - ez.z) ** 2 <= r * r) markTile(tx, tz);
        }
      }
    }

    const wallDirs = (tx: number, tz: number): { dx: number; dz: number }[] =>
      WORLD_DIRS.filter((d) => isIntactWall(tx + d.dx, tz + d.dz));

    // ------------------------------------------------------------------
    // 1. Utility poles at alley corners (open tile bordering walls)
    // ------------------------------------------------------------------
    const poles: Pole[] = [];
    const MAX_POLES = 46;
    const POLE_INSET = 0.42;

    const poleFarEnough = (x: number, z: number, minDist: number): boolean => {
      for (const p of poles) {
        if ((p.x - x) ** 2 + (p.z - z) ** 2 < minDist * minDist) return false;
      }
      return true;
    };
    const worldMargin = (x: number, z: number): boolean =>
      x > HALF_TILE + 0.6 && z > HALF_TILE + 0.6 && x < W * TILE_SIZE - HALF_TILE - 0.6 && z < H * TILE_SIZE - HALF_TILE - 0.6;

    // Pass 1: true corners — open tile with at least one horizontal + one vertical wall
    for (let tz = 0; tz < H && poles.length < MAX_POLES; tz++) {
      for (let tx = 0; tx < W && poles.length < MAX_POLES; tx++) {
        if (!isOpenTile(tx, tz) || blocked.has(idxOf(tx, tz))) continue;
        const wd = wallDirs(tx, tz);
        if (wd.length < 2) continue;
        const horiz = wd.filter((d) => d.dx !== 0);
        const vert = wd.filter((d) => d.dz !== 0);
        if (horiz.length === 0 || vert.length === 0) continue;

        const pairs: { h: { dx: number; dz: number }; v: { dx: number; dz: number } }[] = [];
        for (const h of horiz) for (const v of vert) pairs.push({ h, v });
        // Deterministic pick; for a 3-4 walled tile vary via rng
        const pick = pairs.length === 1 ? 0 : Math.floor(rng() * pairs.length);
        const { h, v } = pairs[pick];

        const cx = (tx + 0.5) * TILE_SIZE;
        const cz = (tz + 0.5) * TILE_SIZE;
        const x = cx + h.dx * (HALF_TILE - POLE_INSET) + v.dx * (HALF_TILE - POLE_INSET);
        const z = cz + h.dz * (HALF_TILE - POLE_INSET) + v.dz * (HALF_TILE - POLE_INSET);

        if (!worldMargin(x, z) || !poleFarEnough(x, z, 3.0)) continue;

        const reinforced =
          isWallMaterial(tx + h.dx, tz + h.dz) === 'REINFORCED' ||
          isWallMaterial(tx + v.dx, tz + v.dz) === 'REINFORCED';
        const concrete = rng() < (reinforced ? 0.82 : 0.3);

        poles.push({ x, z, yaw: 0, concrete });
      }
    }

    // Pass 2: single-wall roadside / wall-line pole spacing
    for (let tz = 0; tz < H && poles.length < MAX_POLES; tz++) {
      for (let tx = 0; tx < W && poles.length < MAX_POLES; tx++) {
        if (!isOpenTile(tx, tz) || blocked.has(idxOf(tx, tz))) continue;
        const wd = wallDirs(tx, tz);
        if (wd.length !== 1) continue;
        if (rng() > 0.24) continue;
        const d = wd[0];
        const cx = (tx + 0.5) * TILE_SIZE;
        const cz = (tz + 0.5) * TILE_SIZE;
        const along = (rng() - 0.5) * 1.1;
        const tx2 = d.dz !== 0 ? 1 : 0;
        const tz2 = d.dx !== 0 ? 1 : 0;
        const x = cx + d.dx * (HALF_TILE - POLE_INSET) + tx2 * along;
        const z = cz + d.dz * (HALF_TILE - POLE_INSET) + tz2 * along;
        if (!worldMargin(x, z) || !poleFarEnough(x, z, 5.0)) continue;
        const concrete = rng() < (isWallMaterial(tx + d.dx, tz + d.dz) === 'REINFORCED' ? 0.7 : 0.28);
        poles.push({ x, z, yaw: 0, concrete });
      }
    }

    // Pass 3: sparse-map fallback so overhead cable spans always exist
    if (poles.length < 6) {
      for (let tz = 0; tz < H && poles.length < MAX_POLES; tz++) {
        for (let tx = 0; tx < W && poles.length < MAX_POLES; tx++) {
          if (!isOpenTile(tx, tz) || blocked.has(idxOf(tx, tz))) continue;
          const wd = wallDirs(tx, tz);
          if (wd.length === 0) continue;
          if (rng() > 0.55) continue;
          const d = wd[Math.floor(rng() * wd.length)];
          const cx = (tx + 0.5) * TILE_SIZE;
          const cz = (tz + 0.5) * TILE_SIZE;
          const along = (rng() - 0.5) * 1.0;
          const tx2 = d.dz !== 0 ? 1 : 0;
          const tz2 = d.dx !== 0 ? 1 : 0;
          const x = cx + d.dx * (HALF_TILE - POLE_INSET) + tx2 * along;
          const z = cz + d.dz * (HALF_TILE - POLE_INSET) + tz2 * along;
          if (!worldMargin(x, z) || !poleFarEnough(x, z, 4.0)) continue;
          poles.push({ x, z, yaw: 0, concrete: rng() < 0.35 });
        }
      }
    }

    // ------------------------------------------------------------------
    // 2. Link nearby poles and layer catenary cable spans across alleys
    // ------------------------------------------------------------------
    const links: PoleLink[] = [];
    const linked = new Set<string>();
    const deg: number[] = poles.map(() => 0);
    const linkDirs: { x: number; z: number }[][] = poles.map(() => []);
    const MAX_LINKS = 34;

    const tryLink = (i: number, j: number, maxDeg: number, maxDot: number): boolean => {
      if (i === j || links.length >= MAX_LINKS) return false;
      const key = i < j ? `${i}_${j}` : `${j}_${i}`;
      if (linked.has(key)) return false;
      const dx = poles[j].x - poles[i].x;
      const dz = poles[j].z - poles[i].z;
      const dist = Math.hypot(dx, dz);
      if (dist < 3.0 || dist > 15.0) return false;
      if (deg[i] >= maxDeg || deg[j] >= maxDeg) return false;
      const ux = dx / dist;
      const uz = dz / dist;
      for (const d of linkDirs[i]) {
        if (d.x * ux + d.z * uz > maxDot) return false;
      }
      for (const d of linkDirs[j]) {
        if (d.x * -ux + d.z * -uz > maxDot) return false;
      }
      linked.add(key);
      links.push({ a: i, b: j, dist });
      deg[i]++;
      deg[j]++;
      linkDirs[i].push({ x: ux, z: uz });
      linkDirs[j].push({ x: -ux, z: -uz });
      return true;
    };

    for (let i = 0; i < poles.length && links.length < MAX_LINKS; i++) {
      const order: { j: number; d: number }[] = [];
      for (let j = 0; j < poles.length; j++) {
        if (j === i) continue;
        const d = Math.hypot(poles[j].x - poles[i].x, poles[j].z - poles[i].z);
        if (d >= 3.0 && d <= 15.0) order.push({ j, d });
      }
      order.sort((a, b) => a.d - b.d || a.j - b.j);
      for (const o of order) {
        if (deg[i] >= 2) break;
        tryLink(i, o.j, 2, 0.55);
      }
    }
    // Ensure stragglers participate in overhead spans
    for (let i = 0; i < poles.length && links.length < MAX_LINKS; i++) {
      if (deg[i] > 0) continue;
      const order: { j: number; d: number }[] = [];
      for (let j = 0; j < poles.length; j++) {
        if (j === i) continue;
        const d = Math.hypot(poles[j].x - poles[i].x, poles[j].z - poles[i].z);
        if (d >= 2.6 && d <= 18.0) order.push({ j, d });
      }
      order.sort((a, b) => a.d - b.d || a.j - b.j);
      for (const o of order) {
        if (tryLink(i, o.j, 3, 0.92)) break;
      }
    }

    // Orient each pole's crossarm roughly perpendicular to its cable runs
    const YAW_OPTIONS = [0, Math.PI * 0.25, Math.PI * 0.5, Math.PI * 0.75];
    for (let i = 0; i < poles.length; i++) {
      const dirs = linkDirs[i];
      if (dirs.length === 0) {
        const r = hashSeed(seed, Math.round(poles[i].x * 10), Math.round(poles[i].z * 10));
        poles[i].yaw = (r & 1) === 0 ? 0 : Math.PI * 0.5;
        continue;
      }
      let sx = 0;
      let sz = 0;
      for (const d of dirs) {
        sx += d.x;
        sz += d.z;
      }
      const sl = Math.hypot(sx, sz) || 1;
      sx /= sl;
      sz /= sl;
      let bestYaw = 0;
      let bestScore = Infinity;
      for (const yaw of YAW_OPTIONS) {
        // Ry(yaw) applied to local +X gives (cos yaw, 0, -sin yaw)
        const ax = Math.cos(yaw);
        const az = -Math.sin(yaw);
        const score = Math.abs(ax * sx + az * sz);
        if (score < bestScore - 1e-6) {
          bestScore = score;
          bestYaw = yaw;
        }
      }
      poles[i].yaw = bestYaw;
    }

    // ------------------------------------------------------------------
    // Materials (every MeshStandardMaterial is FoW-injected)
    // ------------------------------------------------------------------
    const makeMat = (
      texKey: TextureKey | null,
      params: THREE.MeshStandardMaterialParameters
    ): THREE.MeshStandardMaterial => {
      const tex = texKey ? registry?.[texKey] : undefined;
      const mat = new THREE.MeshStandardMaterial({
        ...params,
        ...(tex
          ? {
              map: tex.map,
              normalMap: tex.normalMap,
              roughnessMap: tex.roughnessMap,
            }
          : {}),
      });
      fow.injectIntoMaterial(mat);
      mats.push(mat);
      return mat;
    };

    const woodPoleMat = makeMat('wood_plank', {
      color: 0xa78b68,
      roughness: 0.9,
      metalness: 0.0,
    });
    const concretePoleMat = makeMat('reinforced_concrete', {
      color: 0x9b978e,
      roughness: 0.92,
      metalness: 0.02,
    });
    const cableMat = makeMat(null, {
      color: 0x121317,
      roughness: 0.55,
      metalness: 0.4,
    });
    const cardboardMat = makeMat('wood_plank', {
      color: 0xc9a878,
      roughness: 0.95,
      metalness: 0.0,
    });
    const corrugatedMat = makeMat('corrugated_roof', {
      color: 0xbfb8a8,
      roughness: 0.66,
      metalness: 0.36,
    });
    const stoneMat = makeMat('reinforced_concrete', {
      color: 0xac9f8a,
      roughness: 0.96,
      metalness: 0.0,
      flatShading: true,
    });

    const addInstanced = (
      name: string,
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      transforms: THREE.Matrix4[],
      castShadow = true,
      receiveShadow = true
    ): void => {
      if (transforms.length === 0) return;
      const mesh = new THREE.InstancedMesh(geo, mat, transforms.length);
      for (let i = 0; i < transforms.length; i++) mesh.setMatrixAt(i, transforms[i]);
      mesh.instanceMatrix.needsUpdate = true;
      mesh.castShadow = castShadow;
      mesh.receiveShadow = receiveShadow;
      mesh.name = name;
      if (typeof mesh.computeBoundingSphere === 'function') mesh.computeBoundingSphere();
      if (typeof mesh.computeBoundingBox === 'function') mesh.computeBoundingBox();
      instanced.push(mesh);
      group.add(mesh);
    };

    // ------------------------------------------------------------------
    // 3. Poles (InstancedMesh per material, merged pole+crossarm geometry)
    // ------------------------------------------------------------------
    const poleGeo = buildPoleGeometry();
    geos.push(poleGeo);

    const woodMatrices: THREE.Matrix4[] = [];
    const concreteMatrices: THREE.Matrix4[] = [];
    for (const p of poles) {
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3(p.x, 0, p.z),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(0, p.yaw, 0)),
        new THREE.Vector3(1, 1, 1)
      );
      if (p.concrete) concreteMatrices.push(m);
      else woodMatrices.push(m);
    }
    addInstanced('alleyPolesWood', poleGeo, woodPoleMat, woodMatrices);
    addInstanced('alleyPolesConcrete', poleGeo, concretePoleMat, concreteMatrices);

    // ------------------------------------------------------------------
    // 4. Overhead catenary power cables — ONE merged mesh
    // ------------------------------------------------------------------
    const wireGeos: THREE.BufferGeometry[] = [];
    const wireSets: { off: number; y: number; sagMul: number }[] = [
      { off: WIRE_OFFSETS[0], y: WIRE_Y_MAIN, sagMul: 1.0 },
      { off: WIRE_OFFSETS[1], y: WIRE_Y_MAIN, sagMul: 1.12 },
      { off: 0, y: WIRE_Y_MAIN, sagMul: 0.9 },
      { off: 0, y: WIRE_Y_TOP, sagMul: 1.5 },
    ];

    for (const link of links) {
      const pa = poles[link.a];
      const pb = poles[link.b];
      const axA = Math.cos(pa.yaw);
      const azA = -Math.sin(pa.yaw);
      const axB = Math.cos(pb.yaw);
      const azB = -Math.sin(pb.yaw);
      const dist = link.dist;
      const tubular = Math.max(8, Math.min(16, Math.round(dist * 1.4)));

      for (const ws of wireSets) {
        const A = new THREE.Vector3(pa.x + axA * ws.off, ws.y, pa.z + azA * ws.off);
        const B = new THREE.Vector3(pb.x + axB * ws.off, ws.y, pb.z + azB * ws.off);

        // Cross-alley spans get deeper sag; keep bottoms above roof height
        const sag = (0.42 + 0.058 * dist) * ws.sagMul + rng() * 0.14;
        const sway = (rng() - 0.5) * 0.22;
        const sideX = -(B.z - A.z) / dist;
        const sideZ = (B.x - A.x) / dist;

        const pts: THREE.Vector3[] = [];
        const STEPS = 10;
        for (let s = 0; s <= STEPS; s++) {
          const t = s / STEPS;
          const p = new THREE.Vector3().lerpVectors(A, B, t);
          p.y -= 4 * sag * t * (1 - t);
          const lat = sway * 4 * t * (1 - t);
          p.x += sideX * lat;
          p.z += sideZ * lat;
          pts.push(p);
        }
        const curve = new THREE.CatmullRomCurve3(pts);
        const tube = new THREE.TubeGeometry(curve, tubular, 0.055, 5, false);
        wireGeos.push(tube);
      }
    }

    if (wireGeos.length > 0) {
      const cableGeo = mergeGeos(wireGeos);
      geos.push(cableGeo);
      const cableMesh = new THREE.Mesh(cableGeo, cableMat);
      cableMesh.name = 'alleyPowerCables';
      cableMesh.castShadow = true;
      cableMesh.receiveShadow = true;
      group.add(cableMesh);
    }

    // ------------------------------------------------------------------
    // 5. Desert trash, cartons, corrugated lean-tos, roadside stones
    // ------------------------------------------------------------------
    const boxMats: THREE.Matrix4[] = [];
    const cartonMats: THREE.Matrix4[] = [];
    const leanMats: THREE.Matrix4[] = [];
    const stoneMats: THREE.Matrix4[] = [];

    const _p = new THREE.Vector3();
    const _q = new THREE.Quaternion();
    const _s = new THREE.Vector3();
    const _e = new THREE.Euler();
    const pushTransform = (
      arr: THREE.Matrix4[],
      x: number,
      y: number,
      z: number,
      rx: number,
      ry: number,
      rz: number,
      sx: number,
      sy: number,
      sz: number
    ): void => {
      _e.set(rx, ry, rz, 'YXZ');
      _q.setFromEuler(_e);
      _p.set(x, y, z);
      _s.set(sx, sy, sz);
      arr.push(new THREE.Matrix4().compose(_p, _q, _s));
    };

    const nearPole = (x: number, z: number, radius: number): boolean => {
      for (const p of poles) {
        if ((p.x - x) ** 2 + (p.z - z) ** 2 < radius * radius) return true;
      }
      return false;
    };

    const poleTileSet = new Set<number>();
    for (const p of poles) {
      const ptx = Math.floor(p.x / TILE_SIZE);
      const ptz = Math.floor(p.z / TILE_SIZE);
      if (inBounds(ptx, ptz)) poleTileSet.add(idxOf(ptx, ptz));
    }

    const MAX_BOXES = 120;
    const MAX_CARTONS = 90;
    const MAX_LEANTOS = 30;
    const MAX_STONES = 340;

    for (let tz = 0; tz < H; tz++) {
      for (let tx = 0; tx < W; tx++) {
        if (!isOpenTile(tx, tz) || blocked.has(idxOf(tx, tz))) continue;

        const trng = mulberry32(hashSeed(seed ^ 0x5f3759df, tx, tz));
        const cx = (tx + 0.5) * TILE_SIZE;
        const cz = (tz + 0.5) * TILE_SIZE;
        const wd = wallDirs(tx, tz);
        const hasPoleOnTile = poleTileSet.has(idxOf(tx, tz));

        if (wd.length > 0) {
          const n = wd[Math.floor(trng() * wd.length)];
          // Tangent along wall line
          const tanX = -n.dz;
          const tanZ = n.dx;
          // Wall face nearest this open tile
          const faceX = cx + n.dx * HALF_TILE;
          const faceZ = cz + n.dz * HALF_TILE;

          // --- Corrugated lean-to propped against the wall ---
          if (trng() < 0.09 && leanMats.length < MAX_LEANTOS && !hasPoleOnTile) {
            const along = (trng() - 0.5) * 0.42;
            const width = 1.5 + trng() * 0.42;
            const run = 1.28 + trng() * 0.3;
            const rise = 1.02 + trng() * 0.36;
            const slope = Math.atan2(rise, run);
            const sxp = faceX + tanX * along;
            const szp = faceZ + tanZ * along;
            const lx = sxp - n.dx * (0.05 + Math.cos(slope) * run * 0.5);
            const lz = szp - n.dz * (0.05 + Math.cos(slope) * run * 0.5);
            const ly = Math.sin(slope) * run * 0.5 + 0.04;
            const yaw = Math.atan2(n.dx, n.dz) + (trng() - 0.5) * 0.14;
            // Euler YXZ: -slope raises the local +Z end toward the wall
            pushTransform(leanMats, lx, ly, lz, -slope, yaw, 0, width, 1, run);
            continue;
          }

          // --- Cardboard boxes (sometimes stacked) ---
          if (trng() < 0.24 && boxMats.length < MAX_BOXES) {
            const along = (trng() - 0.5) * 0.9;
            const inset = 0.36 + trng() * 0.26;
            const bx = faceX + tanX * along - n.dx * inset;
            const bz = faceZ + tanZ * along - n.dz * inset;
            const count = trng() < 0.32 ? 2 : 1;
            if (!nearPole(bx, bz, 0.62)) {
              let stackY = 0;
              for (let k = 0; k < count && boxMats.length < MAX_BOXES; k++) {
                const sx = 0.42 + trng() * 0.28;
                const sy = 0.3 + trng() * 0.24;
                const sz = 0.4 + trng() * 0.26;
                const ox = k === 0 ? 0 : (trng() - 0.5) * 0.14;
                const oz = k === 0 ? 0 : (trng() - 0.5) * 0.14;
                pushTransform(
                  boxMats,
                  bx + tanX * ox - n.dx * (k === 0 ? 0 : 0.04),
                  stackY + sy * 0.5,
                  bz + tanZ * oz - n.dz * (k === 0 ? 0 : 0.04),
                  (trng() - 0.5) * 0.07,
                  trng() * Math.PI * 2,
                  (trng() - 0.5) * 0.07,
                  sx,
                  sy,
                  sz
                );
                stackY += sy;
              }
            }
          }

          // --- Flattened cartons lying against the wall line ---
          if (trng() < 0.17 && cartonMats.length < MAX_CARTONS) {
            const along = (trng() - 0.5) * 0.95;
            const inset = 0.34 + trng() * 0.32;
            const fx = faceX + tanX * along - n.dx * inset;
            const fz = faceZ + tanZ * along - n.dz * inset;
            if (!nearPole(fx, fz, 0.5)) {
              const width = 0.82 + trng() * 0.56;
              const depth = 0.52 + trng() * 0.3;
              const wallYaw = Math.atan2(tanX, tanZ);
              const yaw = wallYaw + (trng() - 0.5) * 0.7;
              const layered = trng() < 0.3;
              const y = layered ? 0.075 : 0.028;
              pushTransform(
                cartonMats,
                fx,
                y,
                fz,
                (trng() - 0.5) * 0.07,
                yaw,
                (trng() - 0.5) * 0.07,
                width,
                0.045,
                depth
              );
              if (layered && cartonMats.length < MAX_CARTONS) {
                pushTransform(
                  cartonMats,
                  fx + tanX * 0.06,
                  y + 0.05,
                  fz + tanZ * 0.06,
                  (trng() - 0.5) * 0.09,
                  yaw + 0.24 + (trng() - 0.5) * 0.3,
                  (trng() - 0.5) * 0.08,
                  width * 0.86,
                  0.04,
                  depth * 0.9
                );
              }
            }
          }
        }

        // --- Roadside stone clusters ---
        if (trng() < 0.13 && stoneMats.length < MAX_STONES) {
          // Prefer hugging a wall edge when one exists, otherwise scatter on roadside
          let baseX = cx + (trng() - 0.5) * 1.35;
          let baseZ = cz + (trng() - 0.5) * 1.35;
          if (wd.length > 0) {
            const n = wd[Math.floor(trng() * wd.length)];
            const tanX = -n.dz;
            const tanZ = n.dx;
            const along = (trng() - 0.5) * 1.2;
            const inset = 0.3 + trng() * 0.3;
            baseX = cx + n.dx * (HALF_TILE - inset) + tanX * along;
            baseZ = cz + n.dz * (HALF_TILE - inset) + tanZ * along;
          }
          if (!nearPole(baseX, baseZ, 0.55)) {
            const cluster = 2 + Math.floor(trng() * 4);
            for (let k = 0; k < cluster && stoneMats.length < MAX_STONES; k++) {
              const spread = 0.3;
              const sxPos = baseX + (trng() - 0.5) * 2 * spread;
              const szPos = baseZ + (trng() - 0.5) * 2 * spread;
              const s = 0.07 + trng() * 0.15;
              const sx = s * (0.85 + trng() * 0.45);
              const sy = s * (0.48 + trng() * 0.32);
              const sz = s * (0.8 + trng() * 0.4);
              pushTransform(
                stoneMats,
                sxPos,
                sy * 0.72,
                szPos,
                (trng() - 0.5) * 0.9,
                trng() * Math.PI * 2,
                (trng() - 0.5) * 0.9,
                sx,
                sy,
                sz
              );
            }
          }
        }
      }
    }

    const unitBoxGeo = new THREE.BoxGeometry(1, 1, 1);
    geos.push(unitBoxGeo);
    addInstanced('alleyCardboardBoxes', unitBoxGeo, cardboardMat, boxMats);
    addInstanced('alleyFlattenedCartons', unitBoxGeo, cardboardMat, cartonMats);

    const leanGeo = new THREE.BoxGeometry(1, 0.055, 1);
    geos.push(leanGeo);
    addInstanced('alleyCorrugatedLeanTos', leanGeo, corrugatedMat, leanMats);

    const stoneGeo = new THREE.DodecahedronGeometry(1, 0);
    geos.push(stoneGeo);
    addInstanced('alleyRoadsideStones', stoneGeo, stoneMat, stoneMats);
  }

  function dispose(): void {
    clearContent();
  }

  return { group, build, dispose };
}

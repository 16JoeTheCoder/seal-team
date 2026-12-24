import * as THREE from 'three';
import type { WeaponId } from '../../sim/types';
import type { WeaponVisualId } from './types';

// ============================================================================
// CYCLE 3 — PROCEDURAL WEAPON MESH FACTORY (Builder B3)
// Local +Z is forward. Grip sits near the origin, stock/body near z=0,
// barrel extends toward +z. All geometry is deterministic (no Math.random).
// Shared geometry/material caches are reference-counted so disposal is safe
// across multiple weapon instances.
// ============================================================================

export interface WeaponVisualResult {
  group: THREE.Group;
  muzzlePoint: THREE.Object3D;
  visualId: WeaponVisualId;
}

// ----------------------------------------------------------------------------
// Mapping
// ----------------------------------------------------------------------------

const WEAPON_TO_VISUAL: Record<WeaponId, WeaponVisualId> = {
  M4_SUPPRESSED: 'M4_SD',
  SHOTGUN_12G: 'SHOTGUN_12G',
  MK11_DMR: 'MK11_DMR',
  PISTOL_9MM_SD: 'PISTOL_SD',
  AK47: 'AK47',
  RPK_LMG: 'RPK',
  RPG7: 'RPG7',
  DSHK_127: 'DSHK',
};

export function weaponIdToVisual(id: WeaponId): WeaponVisualId {
  return WEAPON_TO_VISUAL[id];
}

// ----------------------------------------------------------------------------
// Shared resource cache (reference-counted)
// ----------------------------------------------------------------------------

type MatKey =
  | 'metal'
  | 'wood'
  | 'woodLight'
  | 'polymer'
  | 'shellRed'
  | 'olive'
  | 'lensBlue'
  | 'lensRed';

const geoCache = new Map<string, THREE.BufferGeometry>();
const matCache = new Map<string, THREE.Material>();
const resourceRefs = new Map<string, number>();

function makeMaterial(key: MatKey): THREE.Material {
  switch (key) {
    case 'metal':
      return new THREE.MeshStandardMaterial({ color: 0x222427, roughness: 0.4, metalness: 0.75 });
    case 'wood':
      return new THREE.MeshStandardMaterial({ color: 0x6e4a26, roughness: 0.75, metalness: 0.05 });
    case 'woodLight':
      return new THREE.MeshStandardMaterial({ color: 0x8a6134, roughness: 0.7, metalness: 0.05 });
    case 'polymer':
      return new THREE.MeshStandardMaterial({ color: 0x17181b, roughness: 0.65, metalness: 0.15 });
    case 'shellRed':
      return new THREE.MeshStandardMaterial({ color: 0xb3241f, roughness: 0.5, metalness: 0.1 });
    case 'olive':
      return new THREE.MeshStandardMaterial({ color: 0x4d5238, roughness: 0.6, metalness: 0.2 });
    case 'lensBlue':
      return new THREE.MeshBasicMaterial({ color: 0x16324f });
    case 'lensRed':
      return new THREE.MeshBasicMaterial({ color: 0xff3b1f });
  }
}

interface BuildCtx {
  group: THREE.Group;
  keys: Set<string>;
}

function acquireGeo(ctx: BuildCtx, key: string, make: () => THREE.BufferGeometry): THREE.BufferGeometry {
  let geo = geoCache.get(key);
  if (!geo) {
    geo = make();
    geoCache.set(key, geo);
  }
  if (!ctx.keys.has(key)) {
    ctx.keys.add(key);
    resourceRefs.set(key, (resourceRefs.get(key) ?? 0) + 1);
  }
  return geo;
}

function acquireMat(ctx: BuildCtx, key: MatKey): THREE.Material {
  const cacheKey = `mat:${key}`;
  let mat = matCache.get(cacheKey);
  if (!mat) {
    mat = makeMaterial(key);
    matCache.set(cacheKey, mat);
  }
  if (!ctx.keys.has(cacheKey)) {
    ctx.keys.add(cacheKey);
    resourceRefs.set(cacheKey, (resourceRefs.get(cacheKey) ?? 0) + 1);
  }
  return mat;
}

function newCtx(): BuildCtx {
  const group = new THREE.Group();
  group.name = 'weapon';
  return { group, keys: new Set<string>() };
}

// ----------------------------------------------------------------------------
// Primitive helpers (all deterministic, cached geometry)
// ----------------------------------------------------------------------------

function place(
  mesh: THREE.Mesh,
  x: number,
  y: number,
  z: number,
  rx: number,
  ry: number,
  rz: number
): THREE.Mesh {
  mesh.position.set(x, y, z);
  mesh.rotation.set(rx, ry, rz);
  return mesh;
}

/** Box primitive. 12 tris. */
function addBox(
  ctx: BuildCtx,
  w: number,
  h: number,
  d: number,
  matKey: MatKey,
  x: number,
  y: number,
  z: number,
  rx = 0,
  ry = 0,
  rz = 0
): THREE.Mesh {
  const geo = acquireGeo(ctx, `b:${w}:${h}:${d}`, () => new THREE.BoxGeometry(w, h, d));
  const mesh = new THREE.Mesh(geo, acquireMat(ctx, matKey));
  mesh.castShadow = true;
  ctx.group.add(place(mesh, x, y, z, rx, ry, rz));
  return mesh;
}

/** Cylinder aligned with +Z (top radius faces +z). */
function addCylZ(
  ctx: BuildCtx,
  rTop: number,
  rBottom: number,
  h: number,
  seg: number,
  matKey: MatKey,
  x: number,
  y: number,
  z: number
): THREE.Mesh {
  const geo = acquireGeo(
    ctx,
    `cz:${rTop}:${rBottom}:${h}:${seg}`,
    () => new THREE.CylinderGeometry(rTop, rBottom, h, seg)
  );
  const mesh = new THREE.Mesh(geo, acquireMat(ctx, matKey));
  mesh.castShadow = true;
  ctx.group.add(place(mesh, x, y, z, Math.PI / 2, 0, 0));
  return mesh;
}

/** Cylinder aligned with +Y (vertical). */
function addCylY(
  ctx: BuildCtx,
  rTop: number,
  rBottom: number,
  h: number,
  seg: number,
  matKey: MatKey,
  x: number,
  y: number,
  z: number
): THREE.Mesh {
  const geo = acquireGeo(
    ctx,
    `cy:${rTop}:${rBottom}:${h}:${seg}`,
    () => new THREE.CylinderGeometry(rTop, rBottom, h, seg)
  );
  const mesh = new THREE.Mesh(geo, acquireMat(ctx, matKey));
  mesh.castShadow = true;
  ctx.group.add(place(mesh, x, y, z, 0, 0, 0));
  return mesh;
}

/** Cone with tip pointing +Z. */
function addConeZ(
  ctx: BuildCtx,
  r: number,
  h: number,
  seg: number,
  matKey: MatKey,
  x: number,
  y: number,
  z: number
): THREE.Mesh {
  const geo = acquireGeo(ctx, `kz:${r}:${h}:${seg}`, () => new THREE.ConeGeometry(r, h, seg));
  const mesh = new THREE.Mesh(geo, acquireMat(ctx, matKey));
  mesh.castShadow = true;
  ctx.group.add(place(mesh, x, y, z, Math.PI / 2, 0, 0));
  return mesh;
}

/** Flat quad facing +Z (lens glass). 2 tris, no shadow. */
function addPlane(
  ctx: BuildCtx,
  w: number,
  h: number,
  matKey: MatKey,
  x: number,
  y: number,
  z: number
): THREE.Mesh {
  const geo = acquireGeo(ctx, `p:${w}:${h}`, () => new THREE.PlaneGeometry(w, h));
  const mesh = new THREE.Mesh(geo, acquireMat(ctx, matKey));
  mesh.castShadow = false;
  ctx.group.add(place(mesh, x, y, z, 0, 0, 0));
  return mesh;
}

/** Circular lens facing +Z. */
function addCircle(
  ctx: BuildCtx,
  r: number,
  seg: number,
  matKey: MatKey,
  x: number,
  y: number,
  z: number
): THREE.Mesh {
  const geo = acquireGeo(ctx, `ci:${r}:${seg}`, () => new THREE.CircleGeometry(r, seg));
  const mesh = new THREE.Mesh(geo, acquireMat(ctx, matKey));
  mesh.castShadow = false;
  ctx.group.add(place(mesh, x, y, z, 0, 0, 0));
  return mesh;
}

/** Ring in the XY plane (axis along Z) — ghost-ring sights. */
function addTorus(
  ctx: BuildCtx,
  r: number,
  tube: number,
  radialSeg: number,
  tubularSeg: number,
  matKey: MatKey,
  x: number,
  y: number,
  z: number
): THREE.Mesh {
  const geo = acquireGeo(
    ctx,
    `t:${r}:${tube}:${radialSeg}:${tubularSeg}`,
    () => new THREE.TorusGeometry(r, tube, radialSeg, tubularSeg)
  );
  const mesh = new THREE.Mesh(geo, acquireMat(ctx, matKey));
  mesh.castShadow = true;
  ctx.group.add(place(mesh, x, y, z, 0, 0, 0));
  return mesh;
}

/** Cylinder strut between two points (tripod legs, bipods). */
function addStrut(
  ctx: BuildCtx,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  r: number,
  matKey: MatKey
): THREE.Mesh {
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;
  const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
  const geo = acquireGeo(ctx, `cy:${r}:${r}:${len}:6`, () => new THREE.CylinderGeometry(r, r, len, 6));
  const mesh = new THREE.Mesh(geo, acquireMat(ctx, matKey));
  mesh.castShadow = true;
  mesh.position.set((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2);
  const dir = new THREE.Vector3(dx, dy, dz).normalize();
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
  ctx.group.add(mesh);
  return mesh;
}

function finish(ctx: BuildCtx, visualId: WeaponVisualId, mx: number, my: number, mz: number): WeaponVisualResult {
  const muzzlePoint = new THREE.Object3D();
  muzzlePoint.name = 'muzzlePoint';
  muzzlePoint.position.set(mx, my, mz);
  ctx.group.add(muzzlePoint);
  ctx.group.userData.weaponResourceKeys = Array.from(ctx.keys);
  return { group: ctx.group, muzzlePoint, visualId };
}

// ----------------------------------------------------------------------------
// M4_SD — suppressed M4 with EOTech, PEQ-15, angled grip, PMAG (~390 tris)
// ----------------------------------------------------------------------------

function buildM4Sd(): WeaponVisualResult {
  const ctx = newCtx();
  const B = 0.055; // bore axis height

  // Grip / trigger group (origin = grip).
  addBox(ctx, 0.034, 0.095, 0.05, 'polymer', 0, -0.048, 0.005, 0.22);
  addBox(ctx, 0.012, 0.012, 0.1, 'metal', 0, -0.018, 0.075);

  // Receiver + charging handle.
  addBox(ctx, 0.056, 0.075, 0.3, 'metal', 0, 0.045, 0.08);
  addBox(ctx, 0.02, 0.014, 0.05, 'metal', 0, 0.085, -0.06);

  // PMAG magazine (dark polymer, slight forward curve).
  addBox(ctx, 0.042, 0.13, 0.065, 'polymer', 0, -0.075, 0.155, -0.18);
  addBox(ctx, 0.046, 0.02, 0.07, 'polymer', 0, -0.135, 0.168, -0.18);

  // Buffer tube + stock.
  addCylZ(ctx, 0.021, 0.021, 0.17, 8, 'metal', 0, 0.048, -0.155);
  addBox(ctx, 0.044, 0.085, 0.15, 'polymer', 0, 0.038, -0.195);
  addBox(ctx, 0.05, 0.095, 0.02, 'polymer', 0, 0.033, -0.275);

  // Rail handguard + top picatinny rail + side rail slots.
  addBox(ctx, 0.052, 0.056, 0.27, 'metal', 0, 0.05, 0.365);
  addBox(ctx, 0.034, 0.014, 0.42, 'metal', 0, 0.088, 0.2);
  addBox(ctx, 0.058, 0.012, 0.02, 'metal', 0, 0.078, 0.27);
  addBox(ctx, 0.058, 0.012, 0.02, 'metal', 0, 0.078, 0.33);
  addBox(ctx, 0.058, 0.012, 0.02, 'metal', 0, 0.078, 0.39);

  // 14.5" barrel + suppressor.
  addCylZ(ctx, 0.011, 0.011, 0.16, 8, 'metal', 0, B, 0.55);
  addCylZ(ctx, 0.024, 0.024, 0.18, 10, 'metal', 0, B, 0.71);
  addCylZ(ctx, 0.025, 0.025, 0.012, 10, 'metal', 0, B, 0.795);

  // Front sight (base, post, protective ears).
  addBox(ctx, 0.02, 0.02, 0.02, 'metal', 0, 0.075, 0.5);
  addBox(ctx, 0.008, 0.03, 0.008, 'metal', 0, 0.098, 0.5);
  addBox(ctx, 0.006, 0.026, 0.01, 'metal', -0.012, 0.095, 0.5);
  addBox(ctx, 0.006, 0.026, 0.01, 'metal', 0.012, 0.095, 0.5);

  // EOTech holographic sight (body, hood, glass, red dot).
  addBox(ctx, 0.046, 0.05, 0.085, 'metal', 0, 0.125, 0.02);
  addBox(ctx, 0.052, 0.056, 0.016, 'metal', 0, 0.125, 0.062);
  addPlane(ctx, 0.038, 0.038, 'lensBlue', 0, 0.125, 0.055);
  addPlane(ctx, 0.006, 0.006, 'lensRed', 0, 0.125, 0.056);

  // PEQ-15 laser box on the top rail.
  addBox(ctx, 0.042, 0.032, 0.075, 'polymer', 0, 0.111, 0.36);

  // Angled foregrip under the handguard.
  addBox(ctx, 0.03, 0.075, 0.034, 'polymer', 0, -0.008, 0.4, 0.55);

  return finish(ctx, 'M4_SD', 0, B, 0.8);
}

// ----------------------------------------------------------------------------
// SHOTGUN_12G — M1014-style, extended tube, breacher muzzle, side-saddle
// ----------------------------------------------------------------------------

function buildShotgun(): WeaponVisualResult {
  const ctx = newCtx();
  const B = 0.062; // bore axis height

  // Receiver, pistol grip, stock.
  addBox(ctx, 0.055, 0.08, 0.3, 'metal', 0, 0.05, 0.08);
  addBox(ctx, 0.034, 0.095, 0.05, 'polymer', 0, -0.045, 0, 0.25);
  addBox(ctx, 0.045, 0.09, 0.22, 'polymer', 0, 0.03, -0.19, -0.06);
  addBox(ctx, 0.05, 0.1, 0.02, 'polymer', 0, 0.022, -0.3);

  // Barrel + extended magazine tube + cap + clamp.
  addCylZ(ctx, 0.014, 0.014, 0.52, 8, 'metal', 0, B, 0.49);
  addCylZ(ctx, 0.013, 0.013, 0.46, 8, 'metal', 0, 0.028, 0.46);
  addCylZ(ctx, 0.016, 0.016, 0.02, 8, 'metal', 0, 0.028, 0.7);
  addBox(ctx, 0.02, 0.05, 0.02, 'metal', 0, 0.045, 0.66);

  // Standoff breacher muzzle with teeth.
  addCylZ(ctx, 0.02, 0.018, 0.05, 8, 'metal', 0, B, 0.775);
  addBox(ctx, 0.008, 0.008, 0.02, 'metal', -0.013, B, 0.805);
  addBox(ctx, 0.008, 0.008, 0.02, 'metal', 0.013, B, 0.805);
  addBox(ctx, 0.008, 0.008, 0.02, 'metal', 0, B - 0.013, 0.805);
  addBox(ctx, 0.008, 0.008, 0.02, 'metal', 0, B + 0.013, 0.805);

  // Side-saddle: 5 red shotgun shells on the left side.
  addBox(ctx, 0.008, 0.05, 0.24, 'polymer', -0.034, 0.05, 0.1);
  for (let i = 0; i < 5; i++) {
    addCylZ(ctx, 0.0095, 0.0095, 0.055, 6, 'shellRed', -0.045, 0.05, 0.01 + i * 0.045);
  }

  // Ghost-ring rear sight + front post.
  addBox(ctx, 0.01, 0.03, 0.012, 'metal', 0, 0.088, -0.045);
  addTorus(ctx, 0.012, 0.003, 4, 8, 'metal', 0, 0.105, -0.045);
  addBox(ctx, 0.008, 0.03, 0.01, 'metal', 0, 0.092, 0.72);

  return finish(ctx, 'SHOTGUN_12G', 0, B, 0.81);
}

// ----------------------------------------------------------------------------
// MK11_DMR — long 7.62 DMR, big scope, folded bipod, suppressor, 20-rd mag
// ----------------------------------------------------------------------------

function buildMk11(): WeaponVisualResult {
  const ctx = newCtx();
  const B = 0.058; // bore axis height

  // Receiver, grip, trigger guard.
  addBox(ctx, 0.058, 0.08, 0.34, 'metal', 0, 0.05, 0.09);
  addBox(ctx, 0.034, 0.095, 0.05, 'polymer', 0, -0.048, 0.01, 0.22);
  addBox(ctx, 0.012, 0.012, 0.1, 'metal', 0, -0.018, 0.08);

  // Handguard + rail.
  addBox(ctx, 0.054, 0.06, 0.3, 'metal', 0, 0.052, 0.41);
  addBox(ctx, 0.034, 0.012, 0.3, 'metal', 0, 0.088, 0.41);

  // Long barrel + suppressor.
  addCylZ(ctx, 0.012, 0.012, 0.2, 8, 'metal', 0, B, 0.66);
  addCylZ(ctx, 0.026, 0.026, 0.16, 10, 'metal', 0, B, 0.84);

  // Large scope: tube, objective bell, ocular, dark-blue objective lens.
  addCylZ(ctx, 0.023, 0.023, 0.24, 10, 'metal', 0, 0.135, 0.06);
  addCylZ(ctx, 0.032, 0.024, 0.07, 10, 'metal', 0, 0.135, 0.215);
  addCylZ(ctx, 0.027, 0.023, 0.05, 10, 'metal', 0, 0.135, -0.085);
  addCircle(ctx, 0.028, 10, 'lensBlue', 0, 0.135, 0.2505);

  // Turrets (top + side) and mount rings.
  addCylY(ctx, 0.012, 0.012, 0.02, 8, 'metal', 0, 0.165, 0.06);
  addCylY(ctx, 0.012, 0.012, 0.02, 8, 'metal', 0.03, 0.135, 0.06);
  addBox(ctx, 0.05, 0.045, 0.02, 'metal', 0, 0.105, 0);
  addBox(ctx, 0.05, 0.045, 0.02, 'metal', 0, 0.105, 0.12);

  // 20-rd magazine.
  addBox(ctx, 0.045, 0.12, 0.07, 'metal', 0, -0.065, 0.16, -0.12);

  // Bipod legs folded back under the handguard.
  addBox(ctx, 0.03, 0.02, 0.03, 'metal', 0, 0.018, 0.52);
  addBox(ctx, 0.012, 0.012, 0.2, 'metal', -0.025, 0.012, 0.42, 0, 0.06);
  addBox(ctx, 0.012, 0.012, 0.2, 'metal', 0.025, 0.012, 0.42, 0, -0.06);

  // Adjustable stock + cheek rest.
  addCylZ(ctx, 0.022, 0.022, 0.18, 8, 'metal', 0, 0.05, -0.17);
  addBox(ctx, 0.05, 0.1, 0.16, 'polymer', 0, 0.035, -0.24);
  addBox(ctx, 0.04, 0.025, 0.1, 'polymer', 0, 0.095, -0.22);
  addBox(ctx, 0.054, 0.105, 0.02, 'polymer', 0, 0.03, -0.325);

  return finish(ctx, 'MK11_DMR', 0, B, 0.92);
}

// ----------------------------------------------------------------------------
// AK47 — wood furniture, curved steel mag, gas tube, muzzle brake
// ----------------------------------------------------------------------------

function buildAk47(): WeaponVisualResult {
  const ctx = newCtx();
  const B = 0.055; // bore axis height

  // Steel receiver + dust cover + rear sight.
  addBox(ctx, 0.05, 0.075, 0.3, 'metal', 0, 0.05, 0.08);
  addBox(ctx, 0.048, 0.015, 0.24, 'metal', 0, 0.093, 0.06);
  addBox(ctx, 0.02, 0.015, 0.04, 'metal', 0, 0.092, 0.2);

  // Grip + trigger guard.
  addBox(ctx, 0.034, 0.095, 0.05, 'polymer', 0, -0.045, 0, 0.25);
  addBox(ctx, 0.012, 0.012, 0.1, 'metal', 0, -0.018, 0.075);

  // Wooden stock + butt plate.
  addBox(ctx, 0.042, 0.085, 0.22, 'wood', 0, 0.035, -0.19, -0.08);
  addBox(ctx, 0.046, 0.095, 0.018, 'metal', 0, 0.024, -0.3);

  // Barrel + gas tube above it.
  addCylZ(ctx, 0.011, 0.011, 0.34, 8, 'metal', 0, B, 0.44);
  addCylZ(ctx, 0.009, 0.009, 0.2, 6, 'metal', 0, 0.085, 0.36);

  // Wooden handguards (lower + upper).
  addBox(ctx, 0.048, 0.04, 0.18, 'wood', 0, 0.035, 0.35);
  addBox(ctx, 0.042, 0.025, 0.16, 'wood', 0, 0.075, 0.34);

  // Front sight (base, post, ears).
  addBox(ctx, 0.02, 0.025, 0.02, 'metal', 0, 0.075, 0.58);
  addBox(ctx, 0.007, 0.028, 0.007, 'metal', 0, 0.1, 0.58);
  addBox(ctx, 0.006, 0.024, 0.01, 'metal', -0.012, 0.097, 0.58);
  addBox(ctx, 0.006, 0.024, 0.01, 'metal', 0.012, 0.097, 0.58);

  // Muzzle brake.
  addCylZ(ctx, 0.016, 0.014, 0.05, 8, 'metal', 0, B, 0.635);

  // Curved magazine — three angled box segments.
  addBox(ctx, 0.042, 0.07, 0.06, 'metal', 0, -0.06, 0.14, -0.1);
  addBox(ctx, 0.042, 0.06, 0.058, 'metal', 0, -0.115, 0.155, -0.35);
  addBox(ctx, 0.042, 0.05, 0.056, 'metal', 0, -0.16, 0.185, -0.6);

  return finish(ctx, 'AK47', 0, B, 0.66);
}

// ----------------------------------------------------------------------------
// RPK — long barrel, deployed bipod, drum mag, wood stock, carry handle
// ----------------------------------------------------------------------------

function buildRpk(): WeaponVisualResult {
  const ctx = newCtx();
  const B = 0.058; // bore axis height

  // Receiver + rear sight.
  addBox(ctx, 0.055, 0.08, 0.34, 'metal', 0, 0.05, 0.09);
  addBox(ctx, 0.02, 0.015, 0.04, 'metal', 0, 0.095, 0.22);

  // Grip + trigger guard.
  addBox(ctx, 0.034, 0.095, 0.05, 'polymer', 0, -0.045, 0, 0.25);
  addBox(ctx, 0.012, 0.012, 0.1, 'metal', 0, -0.018, 0.08);

  // Wooden stock + butt plate.
  addBox(ctx, 0.045, 0.09, 0.24, 'wood', 0, 0.03, -0.21, -0.07);
  addBox(ctx, 0.049, 0.1, 0.018, 'metal', 0, 0.018, -0.33);

  // Long barrel + gas tube + wooden handguard.
  addCylZ(ctx, 0.013, 0.013, 0.46, 8, 'metal', 0, B, 0.49);
  addCylZ(ctx, 0.01, 0.01, 0.24, 6, 'metal', 0, 0.088, 0.38);
  addBox(ctx, 0.05, 0.045, 0.2, 'wood', 0, 0.038, 0.36);

  // Deployed bipod near the muzzle.
  addBox(ctx, 0.03, 0.02, 0.03, 'metal', 0, 0.03, 0.6);
  addStrut(ctx, -0.02, 0.025, 0.6, -0.06, -0.15, 0.64, 0.007, 'metal');
  addStrut(ctx, 0.02, 0.025, 0.6, 0.06, -0.15, 0.64, 0.007, 'metal');

  // Drum magazine (cylinder, axis across the weapon).
  const drumGeo = acquireGeo(ctx, 'cy:0.055:0.055:0.045:12', () => new THREE.CylinderGeometry(0.055, 0.055, 0.045, 12));
  const drum = new THREE.Mesh(drumGeo, acquireMat(ctx, 'metal'));
  drum.castShadow = true;
  drum.position.set(0, -0.075, 0.16);
  drum.rotation.set(0, 0, Math.PI / 2);
  ctx.group.add(drum);
  addBox(ctx, 0.04, 0.04, 0.06, 'metal', 0, -0.035, 0.16);

  // Carry handle over the barrel.
  addBox(ctx, 0.012, 0.03, 0.012, 'metal', 0, 0.095, 0.39);
  addBox(ctx, 0.012, 0.03, 0.012, 'metal', 0, 0.095, 0.49);
  addBox(ctx, 0.014, 0.012, 0.12, 'metal', 0, 0.115, 0.44);

  // Front sight + muzzle brake.
  addBox(ctx, 0.02, 0.025, 0.02, 'metal', 0, 0.078, 0.68);
  addBox(ctx, 0.007, 0.028, 0.007, 'metal', 0, 0.103, 0.68);
  addCylZ(ctx, 0.017, 0.015, 0.05, 8, 'metal', 0, B, 0.745);

  return finish(ctx, 'RPK', 0, B, 0.77);
}

// ----------------------------------------------------------------------------
// RPG7 — launcher tube, wood heat shield, PGO-7 scope, PG-7V warhead
// ----------------------------------------------------------------------------

function buildRpg7(): WeaponVisualResult {
  const ctx = newCtx();
  const B = 0.05; // tube axis height

  // Main tube + rear venturi flare.
  addCylZ(ctx, 0.021, 0.021, 0.95, 10, 'metal', 0, B, 0.125);
  addCylZ(ctx, 0.021, 0.03, 0.06, 10, 'metal', 0, B, -0.38);

  // Wood heat shield + flared muzzle.
  addCylZ(ctx, 0.028, 0.028, 0.3, 10, 'woodLight', 0, B, 0.1);
  addCylZ(ctx, 0.032, 0.021, 0.07, 10, 'metal', 0, B, 0.635);

  // Pistol grip + trigger guard + forward grip.
  addBox(ctx, 0.034, 0.09, 0.05, 'polymer', 0, -0.045, 0, 0.2);
  addBox(ctx, 0.012, 0.012, 0.09, 'metal', 0, -0.015, 0.06);
  addBox(ctx, 0.03, 0.06, 0.034, 'polymer', 0, -0.02, 0.28, 0.3);

  // PGO-7 scope (top-left) with lens.
  addBox(ctx, 0.016, 0.03, 0.03, 'metal', -0.02, 0.085, 0.05);
  addBox(ctx, 0.04, 0.05, 0.1, 'metal', -0.02, 0.115, 0.05);
  addCircle(ctx, 0.014, 8, 'lensBlue', -0.02, 0.115, 0.101);

  // PG-7V rocket: sustainer body, ogive warhead, piezo probe tip.
  addCylZ(ctx, 0.028, 0.028, 0.14, 10, 'olive', 0, B, 0.69);
  addConeZ(ctx, 0.04, 0.12, 10, 'olive', 0, B, 0.82);
  addCylZ(ctx, 0.004, 0.004, 0.04, 6, 'metal', 0, B, 0.9);
  // Stabilizer fins at the warhead base.
  addBox(ctx, 0.002, 0.05, 0.05, 'metal', 0, B, 0.635);
  addBox(ctx, 0.05, 0.002, 0.05, 'metal', 0, B, 0.635);

  return finish(ctx, 'RPG7', 0, B, 0.92);
}

// ----------------------------------------------------------------------------
// PISTOL_SD — compact suppressed sidearm
// ----------------------------------------------------------------------------

function buildPistolSd(): WeaponVisualResult {
  const ctx = newCtx();
  const B = 0.058; // bore axis height

  // Slide + frame + grip.
  addBox(ctx, 0.03, 0.042, 0.18, 'metal', 0, B, 0.05);
  addBox(ctx, 0.028, 0.03, 0.14, 'polymer', 0, 0.028, 0.04);
  addBox(ctx, 0.03, 0.09, 0.045, 'polymer', 0, -0.03, 0, 0.28);
  addBox(ctx, 0.01, 0.01, 0.06, 'metal', 0, 0.005, 0.07);

  // Slide serrations.
  addBox(ctx, 0.032, 0.03, 0.006, 'metal', 0, B, -0.02);
  addBox(ctx, 0.032, 0.03, 0.006, 'metal', 0, B, -0.005);

  // Suppressor.
  addCylZ(ctx, 0.017, 0.017, 0.13, 10, 'metal', 0, B, 0.205);

  // Iron sights.
  addBox(ctx, 0.006, 0.014, 0.008, 'metal', 0, 0.086, 0.12);
  addBox(ctx, 0.024, 0.012, 0.01, 'metal', 0, 0.085, -0.03);

  return finish(ctx, 'PISTOL_SD', 0, B, 0.27);
}

// ----------------------------------------------------------------------------
// DSHK — heavy tripod-mounted 12.7mm MG (enemy heavy MG)
// ----------------------------------------------------------------------------

function buildDshk(): WeaponVisualResult {
  const ctx = newCtx();
  const B = 0.16; // bore axis height (pintle-mounted)

  // Receiver + feed cover.
  addBox(ctx, 0.075, 0.1, 0.38, 'metal', 0, B, 0.19);
  addBox(ctx, 0.07, 0.02, 0.2, 'metal', 0, 0.22, 0.15);

  // Long barrel + cooling rings + muzzle brake cone.
  addCylZ(ctx, 0.015, 0.015, 0.66, 8, 'metal', 0, B, 0.71);
  addCylZ(ctx, 0.019, 0.019, 0.015, 8, 'metal', 0, B, 0.45);
  addCylZ(ctx, 0.019, 0.019, 0.015, 8, 'metal', 0, B, 0.55);
  addCylZ(ctx, 0.024, 0.017, 0.09, 10, 'metal', 0, B, 1.085);

  // Spade grips + crossbar + thumb trigger.
  addBox(ctx, 0.014, 0.09, 0.02, 'metal', -0.055, 0.14, -0.03, -0.15);
  addBox(ctx, 0.014, 0.09, 0.02, 'metal', 0.055, 0.14, -0.03, -0.15);
  addBox(ctx, 0.12, 0.014, 0.014, 'metal', 0, 0.1, -0.03);
  addBox(ctx, 0.02, 0.012, 0.03, 'metal', 0, 0.185, -0.02);

  // Ammo box + feed belt.
  addBox(ctx, 0.05, 0.09, 0.14, 'metal', 0.075, 0.1, 0.14);
  addBox(ctx, 0.03, 0.02, 0.06, 'metal', 0.05, 0.17, 0.14);

  // Pintle post + tripod legs.
  addCylY(ctx, 0.018, 0.018, 0.12, 8, 'metal', 0, 0.05, 0.15);
  addStrut(ctx, 0, 0.04, 0.22, 0, -0.34, 0.55, 0.011, 'metal');
  addStrut(ctx, -0.02, 0.04, 0.12, -0.26, -0.34, -0.14, 0.011, 'metal');
  addStrut(ctx, 0.02, 0.04, 0.12, 0.26, -0.34, -0.14, 0.011, 'metal');

  return finish(ctx, 'DSHK', 0, B, 1.13);
}

// ----------------------------------------------------------------------------
// Public factories
// ----------------------------------------------------------------------------

export function createWeaponVisualById(id: WeaponVisualId): WeaponVisualResult {
  switch (id) {
    case 'M4_SD':
      return buildM4Sd();
    case 'SHOTGUN_12G':
      return buildShotgun();
    case 'MK11_DMR':
      return buildMk11();
    case 'PISTOL_SD':
      return buildPistolSd();
    case 'AK47':
      return buildAk47();
    case 'RPK':
      return buildRpk();
    case 'RPG7':
      return buildRpg7();
    case 'DSHK':
      return buildDshk();
  }
}

export function createWeaponVisual(id: WeaponId): WeaponVisualResult {
  return createWeaponVisualById(weaponIdToVisual(id));
}

/**
 * Safely release a weapon visual. Shared geometries/materials are
 * reference-counted: a resource is only disposed when the last weapon
 * using it is released.
 */
export function disposeWeaponVisual(visual: WeaponVisualResult): void {
  const keys = visual.group.userData.weaponResourceKeys as string[] | undefined;
  visual.group.removeFromParent();
  if (!keys) return;
  for (const key of keys) {
    const remaining = (resourceRefs.get(key) ?? 1) - 1;
    if (remaining > 0) {
      resourceRefs.set(key, remaining);
      continue;
    }
    resourceRefs.delete(key);
    if (key.startsWith('mat:')) {
      const mat = matCache.get(key);
      if (mat) {
        mat.dispose();
        matCache.delete(key);
      }
    } else {
      const geo = geoCache.get(key);
      if (geo) {
        geo.dispose();
        geoCache.delete(key);
      }
    }
  }
  delete visual.group.userData.weaponResourceKeys;
}

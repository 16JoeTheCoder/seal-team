import * as THREE from 'three';
import { ROOF_HEIGHT, TILE_SIZE } from '../../sim/config.ts';
import { getWallMaterial, tileToWorld } from '../../sim/maps.ts';
import type { CoverProp, DoorState, SimState } from '../../sim/types.ts';
import type { FogOfWarAPI } from '../contracts.ts';
import type { TextureKey, TextureRegistry } from '../textures/types.ts';
import type { DestructionSwapperAPI } from './types.ts';

// ============================================================================
// Destruction Swapper — cover stage swaps, breach walls, doors & debris pool
// ============================================================================

const TAU = Math.PI * 2;
const DEBRIS_POOL_SIZE = 1000;
const DEBRIS_GRAVITY = -9.8;
const MAX_DEBRIS_STEPS = 180;
const REBAR_RADIUS = 0.028;

type DebrisMaterial = 'CONCRETE' | 'WOOD' | 'GLASS' | 'METAL';
type BreachMaterial = 'REINFORCED' | 'MUD_BRICK' | 'WOOD_SHEET';
type EffectiveCoverStage = 'INTACT' | 'CHIPPED' | 'COLLAPSED';

const DEBRIS_PALETTES: Record<DebrisMaterial, number[]> = {
  CONCRETE: [0x8f887c, 0x7a746b, 0xa59d90, 0x6b665f, 0x999182],
  WOOD: [0x8b5a2b, 0x6f4522, 0xa6753f, 0x5a381c, 0xb2834c],
  GLASS: [0xbcd9e0, 0xd8eef2, 0x9dc4cf, 0xe8f6f8],
  METAL: [0x5a5f64, 0x7b4a28, 0x434a4f, 0x8b9399, 0x6a4c31],
};

// ----------------------------------------------------------------------------
// Deterministic hashing / PRNG (no Math.random)
// ----------------------------------------------------------------------------

function hashString(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function hashInts(a: number, b: number, c = 0): number {
  let h =
    (Math.imul(a | 0, 374761393) +
      Math.imul(b | 0, 668265263) +
      Math.imul(c | 0, 2147483647) +
      0x9e3779b9) |
    0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return h >>> 0;
}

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

function randRange(rng: () => number, min: number, max: number): number {
  return min + (max - min) * rng();
}

// ----------------------------------------------------------------------------
// Internal records
// ----------------------------------------------------------------------------

interface CoverRecord {
  id: string;
  kind: CoverProp['kind'];
  obj: THREE.Object3D;
  originalPosition: THREE.Vector3;
  originalQuaternion: THREE.Quaternion;
  originalScale: THREE.Vector3;
  originalVisible: boolean;
  worldAnchor: THREE.Vector3;
  overlayCenter: THREE.Vector3;
  overlaySize: THREE.Vector3;
  overlay: THREE.Group | null;
  pile: THREE.Group | null;
  appliedStage: EffectiveCoverStage | null;
}

interface DoorRecord {
  id: string;
  obj: THREE.Object3D;
  baseYaw: number;
  initialVisible: boolean;
  currentState: DoorState['state'] | null;
  burstSpawned: boolean;
}

interface DebrisParticle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  wx: number;
  wy: number;
  wz: number;
  scale: number;
  ttl: number;
  maxTtl: number;
  floorY: number;
  r: number;
  g: number;
  b: number;
}

// ============================================================================
// Factory
// ============================================================================

export function createDestructionSwapper(
  registry: TextureRegistry,
  fow: FogOfWarAPI
): DestructionSwapperAPI {
  let disposed = false;
  let elapsed = 0;

  const group = new THREE.Group();
  group.name = 'DestructionSwapper';

  // --------------------------------------------------------------------------
  // Shared persistent geometry (disposed only in dispose)
  // --------------------------------------------------------------------------
  const boxGeo = new THREE.BoxGeometry(1, 1, 1);
  const rubbleGeo = new THREE.DodecahedronGeometry(0.5, 0);
  const sackGeo = new THREE.SphereGeometry(0.5, 8, 5);
  const rebarGeo = new THREE.CylinderGeometry(1, 1, 1, 6, 1);
  const persistentGeos: THREE.BufferGeometry[] = [boxGeo, rubbleGeo, sackGeo, rebarGeo];

  // Temporary visual resources (disposed on reset & dispose)
  const visualGeos = new Set<THREE.BufferGeometry>();
  const visualMats = new Set<THREE.MeshStandardMaterial>();
  const matCache = new Map<string, THREE.MeshStandardMaterial>();

  // --------------------------------------------------------------------------
  // Materials
  // --------------------------------------------------------------------------
  function registerMat(mat: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial {
    fow.injectIntoMaterial(mat);
    visualMats.add(mat);
    return mat;
  }

  function makeTexturedMat(
    color: number,
    textureKey: TextureKey,
    roughness = 0.92,
    metalness = 0.02,
    extra?: THREE.MeshStandardMaterialParameters
  ): THREE.MeshStandardMaterial {
    const mat = new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra });
    const set = registry[textureKey];
    if (set) {
      mat.map = set.map;
      mat.normalMap = set.normalMap;
      mat.roughnessMap = set.roughnessMap;
    }
    return registerMat(mat);
  }

  function getCachedMat(key: string, build: () => THREE.MeshStandardMaterial): THREE.MeshStandardMaterial {
    let mat = matCache.get(key);
    if (!mat) {
      mat = build();
      matCache.set(key, mat);
    }
    return mat;
  }

  function getHoleMat(): THREE.MeshStandardMaterial {
    return getCachedMat('hole', () =>
      registerMat(
        new THREE.MeshStandardMaterial({
          color: 0x090706,
          roughness: 1.0,
          metalness: 0.02,
        })
      )
    );
  }

  function getRebarMat(): THREE.MeshStandardMaterial {
    return getCachedMat('rebar', () =>
      registerMat(
        new THREE.MeshStandardMaterial({
          color: 0x5c3d2b,
          roughness: 0.62,
          metalness: 0.55,
          flatShading: true,
        })
      )
    );
  }

  function getOverlayMat(): THREE.MeshStandardMaterial {
    return getCachedMat('overlay', () =>
      registerMat(
        new THREE.MeshStandardMaterial({
          color: 0x1c1511,
          roughness: 0.95,
          metalness: 0.0,
          transparent: true,
          opacity: 0.52,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
        })
      )
    );
  }

  function getChipSolidMat(): THREE.MeshStandardMaterial {
    return getCachedMat('chipSolid', () =>
      registerMat(
        new THREE.MeshStandardMaterial({
          color: 0x231b15,
          roughness: 0.95,
          metalness: 0.0,
          flatShading: true,
        })
      )
    );
  }

  function getMasonryMat(material: BreachMaterial): THREE.MeshStandardMaterial {
    return getCachedMat(`masonry_${material}`, () => {
      if (material === 'REINFORCED') {
        return makeTexturedMat(0xd8d4ca, 'reinforced_concrete', 0.93, 0.03, { flatShading: true });
      }
      if (material === 'MUD_BRICK') {
        return makeTexturedMat(0xe4c39a, 'mud_brick', 0.95, 0.0, { flatShading: true });
      }
      return makeTexturedMat(0xd6ae78, 'wood_plank', 0.9, 0.0);
    });
  }

  function getSandbagMat(): THREE.MeshStandardMaterial {
    return getCachedMat('sandbag', () => makeTexturedMat(0xe2cda8, 'burlap_sandbag', 0.96, 0.0));
  }

  function getBarrierMat(): THREE.MeshStandardMaterial {
    return getCachedMat('barrier', () =>
      makeTexturedMat(0xd0cec6, 'reinforced_concrete', 0.92, 0.02, { flatShading: true })
    );
  }

  function getCrateMat(): THREE.MeshStandardMaterial {
    return getCachedMat('crate', () => makeTexturedMat(0xc89c64, 'wood_plank', 0.88, 0.0));
  }

  function getMarketWoodMat(): THREE.MeshStandardMaterial {
    return getCachedMat('marketWood', () => makeTexturedMat(0xb88c5e, 'wood_plank', 0.9, 0.0));
  }

  function getClothMat(): THREE.MeshStandardMaterial {
    return getCachedMat('marketCloth', () =>
      makeTexturedMat(0xe0d0b8, 'bazaar_cloth', 0.96, 0.0, { side: THREE.DoubleSide })
    );
  }

  // --------------------------------------------------------------------------
  // Debris pool (single InstancedMesh, capacity 1000)
  // --------------------------------------------------------------------------
  const debrisMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.9,
    metalness: 0.06,
    flatShading: true,
  });
  fow.injectIntoMaterial(debrisMat);

  const debrisMesh = new THREE.InstancedMesh(rubbleGeo, debrisMat, DEBRIS_POOL_SIZE);
  debrisMesh.name = 'DebrisPool';
  debrisMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  debrisMesh.frustumCulled = false;

  const zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
  const whiteColor = new THREE.Color(0xffffff);
  for (let i = 0; i < DEBRIS_POOL_SIZE; i++) {
    debrisMesh.setMatrixAt(i, zeroMatrix);
    debrisMesh.setColorAt(i, whiteColor);
  }
  debrisMesh.count = 0;
  debrisMesh.instanceMatrix.needsUpdate = true;
  if (debrisMesh.instanceColor) debrisMesh.instanceColor.needsUpdate = true;
  group.add(debrisMesh);

  const particles: DebrisParticle[] = [];
  let debrisColorsDirty = false;
  const debrisRng = mulberry32(hashString('destruction-debris-v1'));
  const scratchColor = new THREE.Color();
  const debrisDummy = new THREE.Object3D();

  // --------------------------------------------------------------------------
  // Small mesh helpers
  // --------------------------------------------------------------------------
  const upAxis = new THREE.Vector3(0, 1, 0);
  const rodQuat = new THREE.Quaternion();
  const rodDir = new THREE.Vector3();
  const tiltEuler = new THREE.Euler();
  const tiltQuat = new THREE.Quaternion();

  function addBox(
    parent: THREE.Object3D,
    mat: THREE.Material,
    w: number,
    h: number,
    d: number,
    x: number,
    y: number,
    z: number,
    rx = 0,
    ry = 0,
    rz = 0
  ): THREE.Mesh {
    const mesh = new THREE.Mesh(boxGeo, mat);
    mesh.position.set(x, y, z);
    mesh.scale.set(w, h, d);
    mesh.rotation.set(rx, ry, rz);
    parent.add(mesh);
    return mesh;
  }

  function addRock(
    parent: THREE.Object3D,
    mat: THREE.Material,
    sx: number,
    sy: number,
    sz: number,
    x: number,
    y: number,
    z: number,
    rng: () => number
  ): THREE.Mesh {
    const mesh = new THREE.Mesh(rubbleGeo, mat);
    mesh.position.set(x, y, z);
    mesh.scale.set(sx, sy, sz);
    mesh.rotation.set(rng() * TAU, rng() * TAU, rng() * TAU);
    parent.add(mesh);
    return mesh;
  }

  function addRod(
    parent: THREE.Object3D,
    mat: THREE.Material,
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    radius: number
  ): THREE.Mesh | null {
    const dx = bx - ax;
    const dy = by - ay;
    const dz = bz - az;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-4) return null;
    rodDir.set(dx / len, dy / len, dz / len);
    rodQuat.setFromUnitVectors(upAxis, rodDir);
    const mesh = new THREE.Mesh(rebarGeo, mat);
    mesh.position.set((ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5);
    mesh.quaternion.copy(rodQuat);
    mesh.scale.set(radius, len, radius);
    parent.add(mesh);
    return mesh;
  }

  // ==========================================================================
  // COVER STAGE SWAPPING
  // ==========================================================================
  const covers = new Map<string, CoverRecord>();

  function restoreCoverObject(rec: CoverRecord): void {
    rec.obj.position.copy(rec.originalPosition);
    rec.obj.quaternion.copy(rec.originalQuaternion);
    rec.obj.scale.copy(rec.originalScale);
    rec.obj.visible = rec.originalVisible;
    if (rec.overlay) rec.overlay.visible = false;
    if (rec.pile) rec.pile.visible = false;
  }

  function ensureOverlay(rec: CoverRecord): THREE.Group {
    if (rec.overlay) return rec.overlay;

    const overlay = new THREE.Group();
    overlay.name = `chip_overlay_${rec.id}`;
    overlay.position.copy(rec.overlayCenter);

    const shell = new THREE.Mesh(boxGeo, getOverlayMat());
    shell.name = 'chip_shell';
    shell.scale.copy(rec.overlaySize).multiplyScalar(1.05);
    shell.renderOrder = 2;
    overlay.add(shell);

    // Dark chipped/spalled plates clustered on the shell
    const chipMat = getChipSolidMat();
    const rng = mulberry32(hashString(`chip:${rec.id}`));
    for (let i = 0; i < 4; i++) {
      const plate = new THREE.Mesh(rubbleGeo, chipMat);
      const base = Math.min(rec.overlaySize.x, rec.overlaySize.y, rec.overlaySize.z);
      const s = Math.max(0.14, base * randRange(rng, 0.2, 0.32));
      plate.position.set(
        (rng() - 0.5) * rec.overlaySize.x * 0.78,
        randRange(rng, -0.28, 0.34) * rec.overlaySize.y,
        (rng() - 0.5) * rec.overlaySize.z * 0.78
      );
      plate.scale.set(s, s * 0.72, s * 0.92);
      plate.rotation.set(rng() * TAU, rng() * TAU, rng() * TAU);
      overlay.add(plate);
    }

    overlay.visible = false;
    group.add(overlay);
    rec.overlay = overlay;
    return overlay;
  }

  function buildSandbagPile(pile: THREE.Group, rng: () => number): void {
    const mat = getSandbagMat();
    const bagCount = 7 + Math.floor(rng() * 2);
    for (let i = 0; i < bagCount; i++) {
      const layer = i < 4 ? 0 : i < 7 ? 1 : 2;
      const angle = rng() * TAU;
      const radius = randRange(rng, 0.08, 0.56) * (layer === 0 ? 1.0 : layer === 1 ? 0.72 : 0.46);
      const bag = new THREE.Mesh(sackGeo, mat);
      bag.position.set(
        Math.cos(angle) * radius,
        0.13 + layer * 0.19 + rng() * 0.03,
        Math.sin(angle) * radius
      );
      bag.scale.set(
        randRange(rng, 0.62, 0.82),
        randRange(rng, 0.22, 0.3),
        randRange(rng, 0.36, 0.48)
      );
      bag.rotation.set(randRange(rng, -0.18, 0.18), rng() * TAU, randRange(rng, -0.22, 0.22));
      pile.add(bag);
    }
  }

  function buildBarrierPile(pile: THREE.Group, rng: () => number): void {
    const mat = getBarrierMat();
    // Toppled main jersey slab
    addBox(
      pile,
      mat,
      1.35,
      0.3,
      0.48,
      randRange(rng, -0.08, 0.08),
      0.24,
      0.05,
      randRange(rng, -0.15, 0.15),
      randRange(rng, -0.5, 0.5),
      randRange(rng, 0.28, 0.42)
    );
    for (let i = 0; i < 5; i++) {
      const s = randRange(rng, 0.34, 0.62);
      addRock(
        pile,
        mat,
        s,
        s * randRange(rng, 0.55, 0.85),
        s * randRange(rng, 0.7, 1.0),
        randRange(rng, -0.68, 0.68),
        0.1 + rng() * 0.24,
        randRange(rng, -0.42, 0.42),
        rng
      );
    }
  }

  function addCrateBits(pile: THREE.Group, rng: () => number): void {
    const wood = getCrateMat();
    const plankCount = 11 + Math.floor(rng() * 4);
    for (let i = 0; i < plankCount; i++) {
      addBox(
        pile,
        wood,
        randRange(rng, 0.07, 0.14),
        randRange(rng, 0.035, 0.075),
        randRange(rng, 0.42, 0.95),
        randRange(rng, -0.55, 0.55),
        0.05 + rng() * 0.22,
        randRange(rng, -0.5, 0.5),
        randRange(rng, -0.35, 0.35),
        rng() * TAU,
        randRange(rng, -0.35, 0.35)
      );
    }
    for (let i = 0; i < 3; i++) {
      addBox(
        pile,
        wood,
        randRange(rng, 0.45, 0.7),
        0.05,
        randRange(rng, 0.35, 0.55),
        randRange(rng, -0.35, 0.35),
        0.1 + i * 0.09,
        randRange(rng, -0.3, 0.3),
        randRange(rng, -0.25, 0.25),
        rng() * TAU,
        randRange(rng, -0.4, 0.4)
      );
    }
    for (let i = 0; i < 3; i++) {
      const s = randRange(rng, 0.2, 0.34);
      addRock(
        pile,
        wood,
        s,
        s * 0.8,
        s,
        randRange(rng, -0.45, 0.45),
        0.12 + rng() * 0.12,
        randRange(rng, -0.4, 0.4),
        rng
      );
    }
  }

  function ensurePile(rec: CoverRecord): THREE.Group {
    if (rec.pile) return rec.pile;

    const pile = new THREE.Group();
    pile.name = `collapsed_${rec.kind}_${rec.id}`;
    pile.position.copy(rec.worldAnchor);
    const rng = mulberry32(hashString(`pile:${rec.kind}:${rec.id}`));

    // Stalls need a smaller crate-debris footprint, build inline
    if (rec.kind === 'MARKET_STALL') {
      const wood = getMarketWoodMat();
      for (let i = 0; i < 5; i++) {
        addBox(
          pile,
          wood,
          randRange(rng, 0.08, 0.12),
          randRange(rng, 0.06, 0.1),
          randRange(rng, 0.8, 1.25),
          randRange(rng, -0.55, 0.55),
          0.09 + i * 0.03,
          randRange(rng, -0.45, 0.45),
          randRange(rng, -0.25, 0.25),
          rng() * TAU,
          randRange(rng, -0.5, 0.5)
        );
      }
      const cloth = getClothMat();
      for (let i = 0; i < 3; i++) {
        addBox(
          pile,
          cloth,
          randRange(rng, 0.5, 0.85),
          0.025,
          randRange(rng, 0.38, 0.6),
          randRange(rng, -0.35, 0.35),
          0.06 + i * 0.05,
          randRange(rng, -0.3, 0.3),
          randRange(rng, -0.22, 0.22),
          rng() * TAU,
          randRange(rng, -0.2, 0.2)
        );
      }
      for (let i = 0; i < 3; i++) {
        const s = randRange(rng, 0.2, 0.34);
        addRock(
          pile,
          wood,
          s,
          s * 0.8,
          s,
          randRange(rng, -0.45, 0.45),
          0.12 + rng() * 0.12,
          randRange(rng, -0.4, 0.4),
          rng
        );
      }
    } else if (rec.kind === 'SANDBAG') {
      buildSandbagPile(pile, rng);
    } else if (rec.kind === 'BARRIER') {
      buildBarrierPile(pile, rng);
    } else {
      addCrateBits(pile, rng);
    }

    pile.visible = false;
    group.add(pile);
    rec.pile = pile;
    return pile;
  }

  function registerCover(id: string, kind: CoverProp['kind'], obj: THREE.Object3D): void {
    if (disposed) return;

    const previous = covers.get(id);
    if (previous) {
      restoreCoverObject(previous);
      if (previous.overlay) previous.overlay.removeFromParent();
      if (previous.pile) previous.pile.removeFromParent();
    }

    obj.updateWorldMatrix(true, true);
    const worldAnchor = obj.getWorldPosition(new THREE.Vector3());

    const box = new THREE.Box3().setFromObject(obj);
    const overlayCenter = new THREE.Vector3();
    const overlaySize = new THREE.Vector3();
    if (box.isEmpty() || !Number.isFinite(box.min.x)) {
      overlayCenter.set(worldAnchor.x, worldAnchor.y + 0.6, worldAnchor.z);
      overlaySize.set(1.1, 1.2, 1.1);
    } else {
      box.getCenter(overlayCenter);
      box.getSize(overlaySize);
      overlaySize.x = Math.max(0.35, overlaySize.x);
      overlaySize.y = Math.max(0.35, overlaySize.y);
      overlaySize.z = Math.max(0.35, overlaySize.z);
    }

    const rec: CoverRecord = {
      id,
      kind,
      obj,
      originalPosition: obj.position.clone(),
      originalQuaternion: obj.quaternion.clone(),
      originalScale: obj.scale.clone(),
      originalVisible: obj.visible,
      worldAnchor,
      overlayCenter,
      overlaySize,
      overlay: null,
      pile: null,
      appliedStage: null,
    };
    covers.set(id, rec);
  }

  function swapCoverStage(
    id: string,
    stage: CoverProp['stage'] | 'DESTROYED',
    destroyed: boolean
  ): void {
    if (disposed) return;
    const rec = covers.get(id);
    if (!rec) return;

    const effective: EffectiveCoverStage =
      destroyed || stage === 'COLLAPSED' || stage === 'DESTROYED'
        ? 'COLLAPSED'
        : stage === 'CHIPPED'
          ? 'CHIPPED'
          : 'INTACT';

    if (rec.appliedStage === effective) return;
    rec.appliedStage = effective;

    const obj = rec.obj;
    if (effective === 'INTACT') {
      restoreCoverObject(rec);
      return;
    }

    if (effective === 'CHIPPED') {
      obj.visible = rec.originalVisible;
      obj.position.copy(rec.originalPosition);
      obj.quaternion.copy(rec.originalQuaternion);
      obj.scale.copy(rec.originalScale);
      obj.scale.y *= 0.62;
      obj.scale.x *= 1.04;
      obj.scale.z *= 1.04;
      tiltEuler.set(-0.06, 0, 0.085, 'XYZ');
      tiltQuat.setFromEuler(tiltEuler);
      obj.quaternion.multiply(tiltQuat);

      const overlay = ensureOverlay(rec);
      overlay.visible = true;
      if (rec.pile) rec.pile.visible = false;
      return;
    }

    // COLLAPSED / DESTROYED
    obj.visible = false;
    if (rec.overlay) rec.overlay.visible = false;
    const pile = ensurePile(rec);
    pile.position.copy(rec.worldAnchor);
    pile.visible = true;
  }

  // ==========================================================================
  // BREACH WALL RENDERING
  // ==========================================================================
  const breachWalls = new Map<string, THREE.Group>();

  function renderBreachWall(tx: number, tz: number, material: BreachMaterial): void {
    if (disposed) return;
    const key = `${tx},${tz}`;
    if (breachWalls.has(key)) return;

    const world = tileToWorld(tx, tz);
    const rng = mulberry32(hashInts(tx, tz, hashString(material) | 0));

    const g = new THREE.Group();
    g.name = `breach_wall_${tx}_${tz}`;
    g.position.set(world.x, 0, world.z);

    const holeW = TILE_SIZE * randRange(rng, 0.8, 0.88);
    const holeH = ROOF_HEIGHT * 0.82;
    const holeDepth = TILE_SIZE * 0.48;
    const jitter = (amt: number): number => (rng() - 0.5) * 2 * amt;

    // Jagged breached opening silhouette (CCW polygon)
    const pts: Array<[number, number]> = [];
    const bottomN = 5;
    for (let i = 0; i < bottomN; i++) {
      const t = i / bottomN;
      pts.push([-holeW / 2 + t * holeW, Math.max(0, 0.03 + jitter(0.06))]);
    }
    for (let i = 0; i < 4; i++) {
      const y = (holeH * i) / 4 + (i === 0 ? 0.05 : 0);
      pts.push([holeW / 2 + jitter(0.07), y]);
    }
    for (let i = 0; i < 5; i++) {
      const t = i / 5;
      pts.push([holeW / 2 - t * holeW, holeH + jitter(0.07)]);
    }
    for (let i = 0; i < 4; i++) {
      const t = i / 4;
      pts.push([-holeW / 2 + jitter(0.07), holeH * (1 - t)]);
    }

    const shape = new THREE.Shape();
    shape.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) shape.lineTo(pts[i][0], pts[i][1]);
    shape.closePath();

    const holeGeo = new THREE.ExtrudeGeometry(shape, {
      depth: holeDepth,
      bevelEnabled: false,
      curveSegments: 1,
      steps: 1,
    });
    holeGeo.translate(0, 0, -holeDepth / 2);
    visualGeos.add(holeGeo);

    const holeMesh = new THREE.Mesh(holeGeo, getHoleMat());
    holeMesh.name = 'breach_hole';
    g.add(holeMesh);

    const masonry = getMasonryMat(material);
    const isWood = material === 'WOOD_SHEET';

    // Broken rim chunks along the vertical edges
    for (let i = 0; i < 6; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const y = randRange(rng, 0.35, holeH - 0.14);
      const z = randRange(rng, -0.26, 0.26);
      if (isWood) {
        addBox(
          g,
          masonry,
          randRange(rng, 0.08, 0.13),
          randRange(rng, 0.28, 0.52),
          randRange(rng, 0.1, 0.16),
          side * (holeW / 2 + randRange(rng, -0.02, 0.05)),
          y,
          z,
          randRange(rng, -0.25, 0.25),
          0,
          side * randRange(rng, -0.25, 0.25)
        );
      } else {
        const sc = randRange(rng, 0.16, 0.3);
        addRock(
          g,
          masonry,
          sc,
          sc * randRange(rng, 0.6, 1.0),
          sc * randRange(rng, 0.7, 1.0),
          side * (holeW / 2 + randRange(rng, -0.02, 0.06)),
          y,
          z,
          rng
        );
      }
    }

    // Broken top lintel chunks
    for (let i = 0; i < 2; i++) {
      const x = randRange(rng, -holeW * 0.3, holeW * 0.3);
      const z = randRange(rng, -0.22, 0.22);
      if (isWood) {
        addBox(g, masonry, randRange(rng, 0.28, 0.5), 0.1, 0.14, x, holeH + 0.02, z, 0, 0, randRange(rng, -0.3, 0.3));
      } else {
        const sc = randRange(rng, 0.16, 0.26);
        addRock(g, masonry, sc, sc * 0.7, sc, x, holeH + 0.01, z, rng);
      }
    }

    // Tumbled masonry / planks at the base
    if (isWood) {
      for (let i = 0; i < 4; i++) {
        addBox(
          g,
          masonry,
          randRange(rng, 0.5, 0.9),
          randRange(rng, 0.05, 0.08),
          randRange(rng, 0.1, 0.18),
          randRange(rng, -holeW * 0.48, holeW * 0.48),
          0.05 + rng() * 0.14,
          randRange(rng, -TILE_SIZE * 0.34, TILE_SIZE * 0.34),
          randRange(rng, -0.3, 0.3),
          rng() * TAU,
          randRange(rng, -0.35, 0.35)
        );
      }
    } else {
      for (let i = 0; i < 8; i++) {
        const sc = randRange(rng, 0.22, 0.42);
        addRock(
          g,
          masonry,
          sc,
          sc * randRange(rng, 0.55, 0.85),
          sc * randRange(rng, 0.7, 1.05),
          randRange(rng, -holeW * 0.48, holeW * 0.48),
          sc * 0.3,
          randRange(rng, -TILE_SIZE * 0.34, TILE_SIZE * 0.34),
          rng
        );
      }
      for (let i = 0; i < 3; i++) {
        addBox(
          g,
          masonry,
          randRange(rng, 0.3, 0.5),
          randRange(rng, 0.12, 0.18),
          randRange(rng, 0.18, 0.26),
          randRange(rng, -0.55, 0.55),
          0.08 + rng() * 0.12,
          randRange(rng, -0.45, 0.45),
          randRange(rng, -0.3, 0.3),
          rng() * TAU,
          randRange(rng, -0.25, 0.25)
        );
      }
    }

    // Bent steel rebar (3-5 rods)
    const rebarMat = getRebarMat();
    const rebarCount = 3 + Math.floor(rng() * 3);
    for (let i = 0; i < rebarCount; i++) {
      let ax: number;
      let ay: number;
      let az: number;
      if (i === rebarCount - 1 && rng() < 0.55) {
        ax = randRange(rng, -holeW * 0.3, holeW * 0.3);
        ay = holeH - 0.06;
        az = randRange(rng, -TILE_SIZE * 0.2, TILE_SIZE * 0.2);
      } else {
        const side = i % 2 === 0 ? -1 : 1;
        ax = side * (holeW / 2 - 0.03);
        ay = holeH * (0.28 + 0.2 * (i % 3)) + randRange(rng, -0.15, 0.15);
        az = randRange(rng, -TILE_SIZE * 0.22, TILE_SIZE * 0.22);
      }

      const inward =
        Math.abs(ax) > holeW * 0.4 ? -Math.sign(ax) : randRange(rng, -0.4, 0.4);
      const t1x = ax + inward * randRange(rng, 0.3, 0.55);
      const t1y = Math.min(holeH + 0.05, ay + randRange(rng, -0.25, 0.28));
      const t1z = az + randRange(rng, -0.25, 0.25);
      const t2x = t1x + randRange(rng, -0.25, 0.25);
      const t2y = Math.max(
        0.2,
        Math.min(holeH + 0.08, t1y + (rng() < 0.5 ? -1 : 1) * randRange(rng, 0.22, 0.42))
      );
      const t2z = t1z + randRange(rng, -0.25, 0.25);

      addRod(g, rebarMat, ax, ay, az, t1x, t1y, t1z, REBAR_RADIUS);
      addRod(g, rebarMat, t1x, t1y, t1z, t2x, t2y, t2z, REBAR_RADIUS * 0.9);
    }

    group.add(g);
    breachWalls.set(key, g);
  }

  // ==========================================================================
  // DOORS
  // ==========================================================================
  const doors = new Map<string, DoorRecord>();
  const pendingDoorStates = new Map<string, DoorState['state']>();
  const doorTmpVec = new THREE.Vector3();

  function applyDoorState(rec: DoorRecord, state: DoorState['state']): void {
    if (rec.currentState === state) return;
    const obj = rec.obj;

    if (state === 'CLOSED') {
      obj.rotation.y = rec.baseYaw;
      obj.visible = true;
      rec.burstSpawned = false;
      rec.currentState = state;
      return;
    }
    if (state === 'PEEKED') {
      obj.rotation.y = rec.baseYaw + 0.38;
      obj.visible = true;
      rec.burstSpawned = false;
      rec.currentState = state;
      return;
    }
    if (state === 'OPEN') {
      obj.rotation.y = rec.baseYaw + 1.45;
      obj.visible = true;
      rec.burstSpawned = false;
      rec.currentState = state;
      return;
    }

    // BREACHED | BLOWN_OFF
    if (!rec.burstSpawned) {
      obj.getWorldPosition(doorTmpVec);
      const bx = doorTmpVec.x;
      const by = doorTmpVec.y + 0.65;
      const bz = doorTmpVec.z;
      spawnDebrisBurst(bx, by, bz, 'METAL', 12);
      spawnDebrisBurst(bx, by, bz, 'WOOD', 12);
      rec.burstSpawned = true;
    }
    obj.visible = false;
    rec.currentState = state;
  }

  function registerDoor(id: string, obj: THREE.Object3D, baseYaw?: number): void {
    if (disposed) return;
    const base = baseYaw !== undefined ? baseYaw : obj.rotation.y;
    obj.rotation.y = base;
    const rec: DoorRecord = {
      id,
      obj,
      baseYaw: base,
      initialVisible: obj.visible,
      currentState: null,
      burstSpawned: false,
    };
    doors.set(id, rec);

    const pending = pendingDoorStates.get(id);
    if (pending !== undefined) {
      pendingDoorStates.delete(id);
      applyDoorState(rec, pending);
    }
  }

  function setDoorState(id: string, state: DoorState['state']): void {
    if (disposed) return;
    const rec = doors.get(id);
    if (!rec) {
      pendingDoorStates.set(id, state);
      return;
    }
    applyDoorState(rec, state);
  }

  // ==========================================================================
  // DEBRIS PARTICLE POOL
  // ==========================================================================
  function getDebrisInstanceCount(): number {
    return particles.length;
  }

  function stepParticles(h: number): void {
    const count = particles.length;
    for (let i = count - 1; i >= 0; i--) {
      const p = particles[i];
      p.ttl -= h;
      if (p.ttl <= 0) {
        const last = particles.length - 1;
        if (i !== last) {
          particles[i] = particles[last];
        }
        particles.pop();
        debrisColorsDirty = true;
        continue;
      }

      p.vy += DEBRIS_GRAVITY * h;
      p.x += p.vx * h;
      p.y += p.vy * h;
      p.z += p.vz * h;

      const floor = p.floorY + p.scale * 0.34;
      if (p.y <= floor) {
        p.y = floor;
        if (p.vy < -0.75) {
          p.vy = -p.vy * 0.34;
          p.vx *= 0.7;
          p.vz *= 0.7;
          p.wx *= 0.65;
          p.wy *= 0.65;
          p.wz *= 0.65;
        } else {
          p.vy = 0;
          const damp = Math.exp(-7 * h);
          p.vx *= damp;
          p.vz *= damp;
          p.wx *= damp;
          p.wy *= damp;
          p.wz *= damp;
        }
      }

      p.rx += p.wx * h;
      p.ry += p.wy * h;
      p.rz += p.wz * h;
    }
  }

  function writeDebrisInstances(): void {
    const n = particles.length;
    if (n === 0) {
      if (debrisMesh.count !== 0) {
        debrisMesh.count = 0;
        debrisMesh.instanceMatrix.needsUpdate = true;
      }
      debrisColorsDirty = false;
      return;
    }

    for (let i = 0; i < n; i++) {
      const p = particles[i];
      const lifeFrac = p.maxTtl > 0 ? p.ttl / p.maxTtl : 0;
      let s = p.scale;
      if (lifeFrac < 0.25) {
        s *= Math.max(0.001, lifeFrac / 0.25);
      }
      debrisDummy.position.set(p.x, p.y, p.z);
      debrisDummy.rotation.set(p.rx, p.ry, p.rz);
      debrisDummy.scale.setScalar(Math.max(0.001, s));
      debrisDummy.updateMatrix();
      debrisMesh.setMatrixAt(i, debrisDummy.matrix);
      if (debrisColorsDirty) {
        scratchColor.setRGB(p.r, p.g, p.b);
        debrisMesh.setColorAt(i, scratchColor);
      }
    }
    debrisMesh.count = n;
    debrisMesh.instanceMatrix.needsUpdate = true;
    if (debrisColorsDirty && debrisMesh.instanceColor) {
      debrisMesh.instanceColor.needsUpdate = true;
    }
    debrisColorsDirty = false;
  }

  function spawnDebrisBurst(
    x: number,
    y: number,
    z: number,
    material: DebrisMaterial = 'CONCRETE',
    count = 30
  ): void {
    if (disposed) return;

    const validMaterial: DebrisMaterial =
      material === 'CONCRETE' || material === 'WOOD' || material === 'GLASS' || material === 'METAL'
        ? material
        : 'CONCRETE';
    const palette = DEBRIS_PALETTES[validMaterial];

    const requested = Number.isFinite(count) ? Math.floor(count) : 0;
    if (requested <= 0) return;
    const room = DEBRIS_POOL_SIZE - particles.length;
    if (room <= 0) return;
    const n = Math.min(requested, room);
    const floorY = y >= ROOF_HEIGHT * 0.88 ? ROOF_HEIGHT : 0;

    for (let i = 0; i < n; i++) {
      const theta = debrisRng() * TAU;
      const speed = randRange(debrisRng, 2.4, 6.6);
      const up = randRange(debrisRng, 2.2, 6.4);
      const hex = palette[Math.floor(debrisRng() * palette.length) % palette.length];
      scratchColor.setHex(hex);

      let baseScale: number;
      switch (validMaterial) {
        case 'WOOD':
          baseScale = randRange(debrisRng, 0.12, 0.3);
          break;
        case 'GLASS':
          baseScale = randRange(debrisRng, 0.06, 0.15);
          break;
        case 'METAL':
          baseScale = randRange(debrisRng, 0.09, 0.22);
          break;
        case 'CONCRETE':
        default:
          baseScale = randRange(debrisRng, 0.16, 0.34);
          break;
      }

      const maxTtl = randRange(debrisRng, 2.0, 3.0);
      particles.push({
        x: x + randRange(debrisRng, -0.18, 0.18),
        y: y + randRange(debrisRng, -0.12, 0.18),
        z: z + randRange(debrisRng, -0.18, 0.18),
        vx: Math.cos(theta) * speed,
        vy: up,
        vz: Math.sin(theta) * speed,
        rx: debrisRng() * TAU,
        ry: debrisRng() * TAU,
        rz: debrisRng() * TAU,
        wx: randRange(debrisRng, -10, 10),
        wy: randRange(debrisRng, -10, 10),
        wz: randRange(debrisRng, -10, 10),
        scale: baseScale,
        ttl: maxTtl,
        maxTtl,
        floorY,
        r: scratchColor.r,
        g: scratchColor.g,
        b: scratchColor.b,
      });
    }

    if (n > 0) {
      debrisColorsDirty = true;
      writeDebrisInstances();
    }
  }

  // ==========================================================================
  // UPDATE / RESET / DISPOSE
  // ==========================================================================
  function update(dt: number): void {
    if (disposed) return;
    const d = Number.isFinite(dt) && dt > 0 ? dt : 0;
    elapsed += d;

    const overlayMat = matCache.get('overlay');
    if (overlayMat) {
      overlayMat.opacity = 0.46 + 0.09 * Math.sin(elapsed * 3.4);
    }

    if (particles.length > 0) {
      const simTime = Math.min(d, 5);
      if (simTime > 0) {
        const steps = Math.min(MAX_DEBRIS_STEPS, Math.max(1, Math.ceil(simTime / (1 / 30))));
        const h = simTime / steps;
        for (let s = 0; s < steps; s++) stepParticles(h);
      }
      writeDebrisInstances();
    } else if (debrisMesh.count !== 0) {
      debrisMesh.count = 0;
      debrisMesh.instanceMatrix.needsUpdate = true;
    }
  }

  function clearTemporaryResources(): void {
    for (const geo of visualGeos) geo.dispose();
    visualGeos.clear();
    for (const mat of visualMats) mat.dispose();
    visualMats.clear();
    matCache.clear();
  }

  function reset(state?: SimState): void {
    if (disposed) return;

    for (const rec of covers.values()) {
      restoreCoverObject(rec);
      if (rec.overlay) rec.overlay.removeFromParent();
      if (rec.pile) rec.pile.removeFromParent();
      rec.overlay = null;
      rec.pile = null;
      rec.appliedStage = null;
    }

    for (const rec of doors.values()) {
      rec.obj.rotation.y = rec.baseYaw;
      rec.obj.visible = rec.initialVisible;
      rec.currentState = null;
      rec.burstSpawned = false;
    }
    pendingDoorStates.clear();

    for (const child of [...group.children]) {
      if (child !== debrisMesh) group.remove(child);
    }

    clearTemporaryResources();

    particles.length = 0;
    debrisColorsDirty = true;
    debrisMesh.count = 0;
    debrisMesh.instanceMatrix.needsUpdate = true;

    breachWalls.clear();
    elapsed = 0;

    if (state) {
      const map = state.map;
      const w = map.width;
      const h = map.height;
      for (let tz = 0; tz < h; tz++) {
        for (let tx = 0; tx < w; tx++) {
          const i = tz * w + tx;
          if (map.wallRubble[i]) {
            renderBreachWall(tx, tz, getWallMaterial(map, tx, tz));
          }
        }
      }
      for (const doorState of map.doors) {
        const rec = doors.get(doorState.id);
        if (rec) applyDoorState(rec, doorState.state);
      }
      for (const cover of map.covers) {
        if (!covers.has(cover.id)) continue;
        const stage = cover.stage ?? (cover.destroyed ? 'COLLAPSED' : 'INTACT');
        swapCoverStage(cover.id, stage, cover.destroyed);
      }
    }
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;

    for (const rec of covers.values()) {
      if (rec.overlay) rec.overlay.removeFromParent();
      if (rec.pile) rec.pile.removeFromParent();
      rec.obj.position.copy(rec.originalPosition);
      rec.obj.quaternion.copy(rec.originalQuaternion);
      rec.obj.scale.copy(rec.originalScale);
      rec.obj.visible = rec.originalVisible;
    }
    covers.clear();

    for (const rec of doors.values()) {
      rec.obj.rotation.y = rec.baseYaw;
      rec.obj.visible = rec.initialVisible;
    }
    doors.clear();
    pendingDoorStates.clear();
    breachWalls.clear();

    particles.length = 0;
    for (const child of [...group.children]) group.remove(child);

    clearTemporaryResources();
    for (const geo of persistentGeos) geo.dispose();
    debrisMat.dispose();
    debrisMesh.dispose();
  }

  return {
    group,
    registerCover,
    swapCoverStage,
    renderBreachWall,
    setDoorState,
    registerDoor,
    spawnDebrisBurst,
    update,
    reset,
    dispose,
    getDebrisInstanceCount,
  };
}

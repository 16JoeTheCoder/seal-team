import * as THREE from 'three';
import type { GoreEvent, LimbTag, SimOperator, SimState, Vec3 } from '../../sim/types';
import { GORE_POOL_CAPS, ROOF_HEIGHT } from '../../sim/config';
import type { GibsAndTrailsAPI } from './types';

// ============================================================================
// CYCLE 6 — Gibs, Corpses, Shell Casings, Bootprints & Drag Smears
// Pooled InstancedMesh implementation. Deterministic PRNG, no Math.random.
// ============================================================================

const PI = Math.PI;
const TAU = Math.PI * 2;
const GRAVITY = -15;
const FLOOR_Y = 0.04;
const ROOF_Y = ROOF_HEIGHT + 0.04; // 3.24

const MAX_GIBS = GORE_POOL_CAPS.MAX_GIBS;               // 500
const MAX_CORPSES = GORE_POOL_CAPS.MAX_CORPSES;         // 128
const MAX_CASINGS = GORE_POOL_CAPS.MAX_SHELL_CASINGS;   // 1200
const MAX_BOOTPRINTS = 300;
const MAX_SMEARS = 200;
const MAX_BOOTSTRAP_SMEARS = MAX_SMEARS + MAX_CORPSES;  // 328 (smear pool + corpse pools)

const INITIAL_SEED = 0x51a7d3c9;

type GibShape = 'LIMB' | 'TORSO' | 'HELMET' | 'BOX';
const SHAPE_KEYS: readonly GibShape[] = ['LIMB', 'TORSO', 'HELMET', 'BOX'];

interface GibMeshData {
  mesh: THREE.InstancedMesh;
  capacity: number;
  free: number[];
  matrixDirty: boolean;
  colorDirty: boolean;
}

interface Gib {
  shape: GibShape;
  slot: number;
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
  sx: number;
  sy: number;
  sz: number;
  groundY: number;
  restOffset: number;
  restRx: number | null;
  restitution: number;
  bounces: number;
  rest: boolean;
}

interface GibSpawnSpec {
  shape: GibShape;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rx?: number;
  ry?: number;
  rz?: number;
  wx?: number;
  wy?: number;
  wz?: number;
  sx: number;
  sy: number;
  sz: number;
  color: number;
  restRx: number | null;
  restOffset: number;
  groundY: number;
  restitution: number;
}

interface Casing {
  active: boolean;
  rest: boolean;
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
  groundY: number;
  lenScale: number;
  radiusScale: number;
  bounces: number;
}

interface BootprintRec {
  active: boolean;
  age: number;
  life: number;
}

interface CorpsePiece {
  shape: GibShape;
  slot: number;
}

interface Corpse {
  pieces: CorpsePiece[];
  poolSlot: number | null;
  x: number;
  z: number;
  y: number;
  yaw: number;
}

interface OpTrack {
  x: number;
  z: number;
  cell: string;
  bootCd: number;
  smearCd: number;
  moved: number;
  cellChanged: boolean;
  cellNow: string;
}

// ----------------------------------------------------------------------------
// Palettes
// ----------------------------------------------------------------------------
const SKIN_COLORS: readonly number[] = [0xb5835f, 0x9a6a4a, 0x7d5238, 0xc2946f, 0x8b5e42, 0xa87856];
const CAMO_COLORS: readonly number[] = [0x39412c, 0x4a5038, 0x5b5a45, 0x2c3226, 0x6a5c44, 0x3d3b32, 0x4b4a38];
const BLOOD_COLORS: readonly number[] = [0x5a0a0a, 0x470707, 0x6b0e0e, 0x3d0606];
const HELMET_COLORS: readonly number[] = [0x2f3527, 0x3f4433, 0x4b4a38, 0x23271c, 0x363b2c];
const CORPSE_CAMO: readonly number[] = [0x39412c, 0x4a5038, 0x55513f, 0x2c3226, 0x665a42, 0x3e3a30];
const CORPSE_PANTS: readonly number[] = [0x33372b, 0x3d3b31, 0x2b2f26, 0x4a4234, 0x2e3029];
const WEAPON_STEEL: readonly number[] = [0x24262a, 0x2f3237, 0x1d1f22, 0x3a3d42];
const WEAPON_WOOD: readonly number[] = [0x3a2a1c, 0x4a3421, 0x2f2419];
const BRASS_COLORS: readonly number[] = [0xd4a92e, 0xc79b26, 0xe0b63a, 0xcaa030];
const HULL_COLORS: readonly number[] = [0xa8281e, 0xb53022, 0x9c241a];

const DEBRIS_COLORS: Record<'CONCRETE' | 'WOOD' | 'GLASS' | 'BURLAP' | 'METAL', readonly number[]> = {
  CONCRETE: [0x9c978d, 0x8a857c, 0xaaa59b, 0x7f7a71],
  WOOD: [0x7a5630, 0x6a4a2a, 0x8a6238, 0x5b3f24],
  GLASS: [0x9fc3c9, 0x86b0b8, 0xb8d4d8, 0x7ca6ae],
  BURLAP: [0x8b7a56, 0x7a6a48, 0x998763],
  METAL: [0x70757a, 0x5c6166, 0x8a8f94, 0x4b4f53],
};

export function createGibsAndTrails(): GibsAndTrailsAPI {
  const group = new THREE.Group();
  group.name = 'gibsAndTrails';

  // --------------------------------------------------------------------------
  // Deterministic PRNG (Mulberry32)
  // --------------------------------------------------------------------------
  let rngState = INITIAL_SEED;

  function seedRng(seed: number): void {
    rngState = seed | 0;
  }

  function rand(): number {
    rngState = (rngState + 0x6d2b79f5) | 0;
    let t = Math.imul(rngState ^ (rngState >>> 15), 1 | rngState);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  function rrange(a: number, b: number): number {
    return a + (b - a) * rand();
  }

  function pick<T>(arr: readonly T[]): T {
    const i = Math.floor(rand() * arr.length);
    return arr[i < 0 ? 0 : i >= arr.length ? arr.length - 1 : i]!;
  }

  function clamp(v: number, lo: number, hi: number): number {
    return v < lo ? lo : v > hi ? hi : v;
  }

  // --------------------------------------------------------------------------
  // Scratch objects (module-instance local, no per-frame allocations)
  // --------------------------------------------------------------------------
  const _m = new THREE.Matrix4();
  const _q = new THREE.Quaternion();
  const _e = new THREE.Euler();
  const _p = new THREE.Vector3();
  const _s = new THREE.Vector3();
  const _c = new THREE.Color();

  function composeInto(target: THREE.InstancedMesh, slot: number, x: number, y: number, z: number, rx: number, ry: number, rz: number, sx: number, sy: number, sz: number): void {
    _e.set(rx, ry, rz, 'YXZ');
    _q.setFromEuler(_e);
    _p.set(x, y, z);
    _s.set(sx, sy, sz);
    _m.compose(_p, _q, _s);
    target.setMatrixAt(slot, _m);
  }

  // --------------------------------------------------------------------------
  // Materials & geometries
  // --------------------------------------------------------------------------
  const limbMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.86, metalness: 0.04 });
  const torsoMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0.02, flatShading: true });
  const helmetMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.62, metalness: 0.28 });
  const boxMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.7, metalness: 0.35 });
  const casingMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.32, metalness: 0.65 });

  function makeDecalMaterial(color: number): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(color) },
        uOpacityScale: { value: 1 },
      },
      vertexShader: /* glsl */ `
        attribute float instanceOpacity;
        varying float vOpacity;
        void main() {
          vOpacity = instanceOpacity;
          vec4 mvPosition = vec4(position, 1.0);
          #ifdef USE_INSTANCING
            mvPosition = instanceMatrix * mvPosition;
          #endif
          gl_Position = projectionMatrix * modelViewMatrix * mvPosition;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        uniform float uOpacityScale;
        varying float vOpacity;
        void main() {
          float a = vOpacity * uOpacityScale;
          if (a < 0.008) discard;
          gl_FragColor = vec4(uColor, a);
        }
      `,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      toneMapped: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });
  }

  const bootprintMaterial = makeDecalMaterial(0x5e0a0a);
  const smearMaterial = makeDecalMaterial(0x4a0708);

  function buildGibMesh(geometry: THREE.BufferGeometry, material: THREE.Material, capacity: number): GibMeshData {
    const mesh = new THREE.InstancedMesh(geometry, material, capacity);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    const white = new THREE.Color(0xffffff);
    for (let i = 0; i < capacity; i++) {
      mesh.setMatrixAt(i, zero);
      mesh.setColorAt(i, white);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) {
      mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
      mesh.instanceColor.needsUpdate = true;
    }
    mesh.frustumCulled = false;
    group.add(mesh);
    return { mesh, capacity, free: [], matrixDirty: false, colorDirty: false };
  }

  const gibData: Record<GibShape, GibMeshData> = {
    LIMB: buildGibMesh(
      new THREE.CapsuleGeometry(0.14, 0.55, 4, 8),
      limbMaterial,
      MAX_GIBS + MAX_CORPSES * 5,
    ),
    TORSO: buildGibMesh(new THREE.DodecahedronGeometry(0.25, 0), torsoMaterial, MAX_GIBS),
    HELMET: buildGibMesh(new THREE.SphereGeometry(0.2, 12, 8), helmetMaterial, MAX_GIBS + MAX_CORPSES),
    BOX: buildGibMesh(new THREE.BoxGeometry(1, 1, 1), boxMaterial, MAX_GIBS),
  };

  const casingGeometry = new THREE.CylinderGeometry(0.018, 0.018, 0.085, 6);
  const casingMesh = new THREE.InstancedMesh(casingGeometry, casingMaterial, MAX_CASINGS);
  casingMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  {
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    const brass = new THREE.Color(0xc79b26);
    for (let i = 0; i < MAX_CASINGS; i++) {
      casingMesh.setMatrixAt(i, zero);
      casingMesh.setColorAt(i, brass);
    }
    casingMesh.instanceMatrix.needsUpdate = true;
    if (casingMesh.instanceColor) {
      casingMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
      casingMesh.instanceColor.needsUpdate = true;
    }
    casingMesh.frustumCulled = false;
    group.add(casingMesh);
  }

  function createFootprintGeometry(): THREE.BufferGeometry {
    const positions: number[] = [];
    const indices: number[] = [];

    function addEllipse(cx: number, cz: number, rx: number, rz: number): void {
      const base = positions.length / 3;
      positions.push(cx, 0, cz);
      const segs = 14;
      for (let i = 0; i < segs; i++) {
        const a = (i / segs) * TAU;
        positions.push(cx + Math.cos(a) * rx, 0, cz + Math.sin(a) * rz);
      }
      for (let i = 0; i < segs; i++) {
        const a = base + 1 + i;
        const b = base + 1 + ((i + 1) % segs);
        indices.push(base, b, a);
      }
    }

    // Boot sole lobes: heel, ball, toe cap (toe points +Z)
    addEllipse(0, -0.075, 0.055, 0.07);
    addEllipse(0, 0.065, 0.076, 0.095);
    addEllipse(0, 0.155, 0.056, 0.042);

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geom.setIndex(indices);
    geom.computeVertexNormals();
    return geom;
  }

  function createGroundQuadGeometry(): THREE.BufferGeometry {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(
        [-0.5, 0, -0.5, 0.5, 0, -0.5, 0.5, 0, 0.5, -0.5, 0, 0.5],
        3,
      ),
    );
    geom.setIndex([0, 2, 1, 0, 3, 2]);
    geom.computeVertexNormals();
    return geom;
  }

  // Bootprints: pool of 300 fading footprint decals
  const bootprintGeometry = createFootprintGeometry();
  const bootprintOpacity = new Float32Array(MAX_BOOTPRINTS);
  const bootprintOpacityAttr = new THREE.InstancedBufferAttribute(bootprintOpacity, 1);
  bootprintOpacityAttr.setUsage(THREE.DynamicDrawUsage);
  bootprintGeometry.setAttribute('instanceOpacity', bootprintOpacityAttr);
  const bootprintMesh = new THREE.InstancedMesh(bootprintGeometry, bootprintMaterial, MAX_BOOTPRINTS);
  bootprintMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  bootprintMesh.frustumCulled = false;
  bootprintMesh.renderOrder = 2;
  group.add(bootprintMesh);

  // Drag smears (+ extra pool slots for corpse blood pools)
  const smearGeometry = createGroundQuadGeometry();
  const smearOpacity = new Float32Array(MAX_BOOTSTRAP_SMEARS);
  const smearOpacityAttr = new THREE.InstancedBufferAttribute(smearOpacity, 1);
  smearOpacityAttr.setUsage(THREE.DynamicDrawUsage);
  smearGeometry.setAttribute('instanceOpacity', smearOpacityAttr);
  const smearMesh = new THREE.InstancedMesh(smearGeometry, smearMaterial, MAX_BOOTSTRAP_SMEARS);
  smearMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  smearMesh.frustumCulled = false;
  smearMesh.renderOrder = 1;
  group.add(smearMesh);

  // --------------------------------------------------------------------------
  // Pool state
  // --------------------------------------------------------------------------
  const gibs: Gib[] = [];
  const corpses: Corpse[] = [];
  const freeCorpsePool: number[] = [];

  const casings: Casing[] = [];
  for (let i = 0; i < MAX_CASINGS; i++) {
    casings.push({
      active: false,
      rest: true,
      x: 0,
      y: FLOOR_Y,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      rx: 0,
      ry: 0,
      rz: 0,
      wx: 0,
      wy: 0,
      wz: 0,
      groundY: FLOOR_Y,
      lenScale: 1,
      radiusScale: 1,
      bounces: 0,
    });
  }
  let casingCursor = 0;

  const bootprints: BootprintRec[] = [];
  for (let i = 0; i < MAX_BOOTPRINTS; i++) {
    bootprints.push({ active: false, age: 0, life: 12 });
  }
  let bootprintCursor = 0;
  let bootprintCounter = 0;
  let bootprintActiveCount = 0;

  let smearCursor = 0;
  const opTracks = new Map<string, OpTrack>();

  // --------------------------------------------------------------------------
  // Low-level instance writers
  // --------------------------------------------------------------------------
  function flushGibMeshes(): void {
    for (const key of SHAPE_KEYS) {
      const data = gibData[key];
      if (data.matrixDirty) {
        data.mesh.instanceMatrix.needsUpdate = true;
        data.matrixDirty = false;
      }
      if (data.colorDirty) {
        if (data.mesh.instanceColor) data.mesh.instanceColor.needsUpdate = true;
        data.colorDirty = false;
      }
    }
  }

  function writeGibTransform(g: Gib): void {
    const data = gibData[g.shape];
    composeInto(data.mesh, g.slot, g.x, g.y, g.z, g.rx, g.ry, g.rz, g.sx, g.sy, g.sz);
    data.matrixDirty = true;
  }

  function writeGibRaw(
    shape: GibShape,
    slot: number,
    x: number,
    y: number,
    z: number,
    rx: number,
    ry: number,
    rz: number,
    sx: number,
    sy: number,
    sz: number,
  ): void {
    const data = gibData[shape];
    composeInto(data.mesh, slot, x, y, z, rx, ry, rz, sx, sy, sz);
    data.matrixDirty = true;
  }

  function zeroGibSlot(shape: GibShape, slot: number): void {
    const data = gibData[shape];
    _m.makeScale(0, 0, 0);
    data.mesh.setMatrixAt(slot, _m);
    data.matrixDirty = true;
  }

  function releaseGibSlot(shape: GibShape, slot: number): void {
    zeroGibSlot(shape, slot);
    gibData[shape].free.push(slot);
  }

  function writeCasingSlot(slot: number, c: Casing): void {
    composeInto(casingMesh, slot, c.x, c.y, c.z, c.rx, c.ry, c.rz, c.radiusScale, c.lenScale, c.radiusScale);
  }

  function writeSmearRaw(
    slot: number,
    x: number,
    y: number,
    z: number,
    rx: number,
    ry: number,
    rz: number,
    sx: number,
    sy: number,
    sz: number,
    opacity: number,
  ): void {
    composeInto(smearMesh, slot, x, y, z, rx, ry, rz, sx, sy, sz);
    smearOpacityAttr.setX(slot, opacity);
    smearMesh.instanceMatrix.needsUpdate = true;
    smearOpacityAttr.needsUpdate = true;
  }

  function zeroSmearSlot(slot: number): void {
    _m.makeScale(0, 0, 0);
    smearMesh.setMatrixAt(slot, _m);
    smearMesh.instanceMatrix.needsUpdate = true;
    smearOpacityAttr.setX(slot, 0);
    smearOpacityAttr.needsUpdate = true;
  }

  function zeroBootSlot(slot: number): void {
    _m.makeScale(0, 0, 0);
    bootprintMesh.setMatrixAt(slot, _m);
    bootprintOpacityAttr.setX(slot, 0);
    bootprintMesh.instanceMatrix.needsUpdate = true;
    bootprintOpacityAttr.needsUpdate = true;
  }

  // --------------------------------------------------------------------------
  // Gib spawning
  // --------------------------------------------------------------------------
  function spawnGib(spec: GibSpawnSpec): Gib | null {
    if (gibs.length >= MAX_GIBS) {
      const oldest = gibs.shift();
      if (oldest) releaseGibSlot(oldest.shape, oldest.slot);
    }
    const data = gibData[spec.shape];
    const slot = data.free.pop();
    if (slot === undefined) return null;

    const groundY = spec.groundY;
    const floorRest = groundY + spec.restOffset;
    let y = spec.y;
    if (y < floorRest) y = floorRest + Math.max(0, spec.vy) * 0.02 + rrange(0.05, 0.2);

    const g: Gib = {
      shape: spec.shape,
      slot,
      x: clamp(spec.x, -3, 63),
      y,
      z: clamp(spec.z, -3, 63),
      vx: spec.vx,
      vy: spec.vy,
      vz: spec.vz,
      rx: spec.rx ?? rand() * TAU,
      ry: spec.ry ?? rand() * TAU,
      rz: spec.rz ?? rand() * TAU,
      wx: spec.wx ?? rrange(-7.5, 7.5),
      wy: spec.wy ?? rrange(-5.5, 5.5),
      wz: spec.wz ?? rrange(-7.5, 7.5),
      sx: spec.sx,
      sy: spec.sy,
      sz: spec.sz,
      groundY,
      restOffset: spec.restOffset,
      restRx: spec.restRx,
      restitution: spec.restitution,
      bounces: 0,
      rest: false,
    };

    _c.setHex(spec.color);
    data.mesh.setColorAt(slot, _c);
    data.colorDirty = true;
    writeGibTransform(g);
    gibs.push(g);
    return g;
  }

  function burstGibs(pos: Vec3, dir: Vec3, force: number, count: number, heavy: boolean, preferred?: LimbTag): void {
    const dl = Math.hypot(dir.x, dir.z);
    const dx = dl > 1e-4 ? dir.x / dl : 0;
    const dz = dl > 1e-4 ? dir.z / dl : 0;
    const f = clamp(Math.abs(force) * 0.06, 0.8, 9);
    const groundY = pos.y > 2 ? ROOF_Y : FLOOR_Y;
    const baseY = pos.y > 2 ? Math.max(pos.y, ROOF_Y + 0.5) : Math.max(pos.y + 0.35, 0.55);
    const bulk = heavy ? 1.22 : 1.0;

    for (let i = 0; i < count; i++) {
      const roll = rand();
      let shape: GibShape;
      if (i === 0 && (preferred === 'HEAD' || preferred === 'TORSO')) {
        shape = preferred === 'HEAD' ? 'HELMET' : 'TORSO';
      } else if (preferred !== undefined && preferred !== 'NONE' && preferred !== 'HEAD' && preferred !== 'TORSO' && i === 0) {
        shape = 'LIMB';
      } else if (roll < 0.55) {
        shape = 'LIMB';
      } else if (roll < 0.76) {
        shape = 'TORSO';
      } else if (roll < 0.86) {
        shape = 'HELMET';
      } else {
        shape = 'LIMB';
      }

      let sx = 1;
      let sy = 1;
      let sz = 1;
      let color = 0x9a6a4a;
      let restRx: number | null = null;
      let restOffset = 0.12;

      if (shape === 'LIMB') {
        const t = rrange(0.85, 1.25) * bulk;
        const l = rrange(0.8, 1.3) * bulk;
        sx = t;
        sy = l;
        sz = t * rrange(0.95, 1.08);
        color = rand() < 0.62 ? pick(CAMO_COLORS) : pick(SKIN_COLORS);
        restRx = rand() < 0.5 ? PI * 0.5 : -PI * 0.5;
        restOffset = 0.12 * sz;
      } else if (shape === 'TORSO') {
        const chunk = rrange(0.8, 1.2) * bulk;
        sx = chunk * rrange(0.9, 1.12);
        sy = chunk * rrange(0.82, 1.05);
        sz = chunk * rrange(0.8, 1.05);
        const c = rand();
        color = c < 0.42 ? pick(CAMO_COLORS) : c < 0.78 ? pick(BLOOD_COLORS) : pick(SKIN_COLORS);
        restRx = null;
        restOffset = 0.19 * Math.min(sy, 1.3);
      } else {
        sx = rrange(0.95, 1.18) * bulk;
        sy = rrange(0.58, 0.68);
        sz = rrange(1.02, 1.22) * bulk;
        color = pick(HELMET_COLORS);
        restRx = 0;
        restOffset = 0.2 * sy;
      }

      const ang = rand() * TAU;
      const ox = Math.cos(ang);
      const oz = Math.sin(ang);
      const radial = rrange(0.7, 2.3) * (heavy ? 1.4 : 1);
      const speedF = f * rrange(0.55, 1.15) * (heavy ? 0.85 : 1);
      const velY = Math.max(0, dir.y) * speedF * 0.25;

      spawnGib({
        shape,
        x: pos.x + ox * rrange(0.05, 0.35),
        y: baseY + rrange(0.1, 0.45),
        z: pos.z + oz * rrange(0.05, 0.35),
        vx: dx * speedF + ox * radial + rrange(-0.5, 0.5),
        vy: rrange(1.9, 3.8) * (heavy ? 1.2 : 1) + velY,
        vz: dz * speedF + oz * radial + rrange(-0.5, 0.5),
        sx,
        sy,
        sz,
        color,
        restRx,
        restOffset,
        groundY,
        restitution: heavy ? rrange(0.24, 0.34) : rrange(0.3, 0.42),
      });
    }
  }

  function dropWeapon(ev: Extract<GoreEvent, { kind: 'DISMEMBERMENT' }>): void {
    const dl = Math.hypot(ev.dir.x, ev.dir.z);
    const dx = dl > 1e-4 ? ev.dir.x / dl : 0;
    const dz = dl > 1e-4 ? ev.dir.z / dl : 0;
    const f = clamp(Math.abs(ev.force) * 0.055, 0.6, 7);
    const onRoof = ev.pos.y > 2;
    const groundY = onRoof ? ROOF_Y : FLOOR_Y;
    const baseY = onRoof ? Math.max(ev.pos.y, ROOF_Y + 0.5) + rrange(0.2, 0.4) : Math.max(ev.pos.y + 0.45, 0.55);

    let wl = 0.8;
    if (ev.weaponId === 'PISTOL_9MM_SD') wl = 0.38;
    else if (ev.weaponId === 'SHOTGUN_12G' || ev.weaponId === 'RPK_LMG' || ev.weaponId === 'DSHK_127') wl = 0.95;
    else if (ev.weaponId === 'RPG7') wl = 1.05;

    const wooden = ev.weaponId === 'AK47' || ev.weaponId === 'RPK_LMG' || ev.weaponId === 'RPG7';
    const color = wooden ? pick(WEAPON_WOOD) : pick(WEAPON_STEEL);
    const ang = rand() * TAU;
    const ox = Math.cos(ang);
    const oz = Math.sin(ang);

    spawnGib({
      shape: 'BOX',
      x: ev.pos.x + rrange(-0.2, 0.2),
      y: baseY,
      z: ev.pos.z + rrange(-0.2, 0.2),
      vx: dx * f * rrange(0.5, 0.9) + ox * rrange(0.4, 1.4),
      vy: rrange(1.5, 2.7),
      vz: dz * f * rrange(0.5, 0.9) + oz * rrange(0.4, 1.4),
      sx: wl,
      sy: 0.085,
      sz: 0.095,
      color,
      restRx: 0,
      restOffset: 0.045,
      groundY,
      restitution: rrange(0.24, 0.36),
      wx: rrange(-9, 9),
      wy: rrange(-4, 4),
      wz: rrange(-9, 9),
    });
  }

  // --------------------------------------------------------------------------
  // Corpses
  // --------------------------------------------------------------------------
  function releaseCorpse(c: Corpse): void {
    for (const piece of c.pieces) {
      zeroGibSlot(piece.shape, piece.slot);
      gibData[piece.shape].free.push(piece.slot);
    }
    if (c.poolSlot !== null) {
      zeroSmearSlot(c.poolSlot);
      freeCorpsePool.push(c.poolSlot);
    }
  }

  function spawnCorpseInternal(ev: GoreEvent): void {
    if (ev.kind !== 'CORPSE_DROP' && ev.kind !== 'DISMEMBERMENT' && ev.kind !== 'CRUSH_GORE') return;

    let missing: LimbTag = 'NONE';
    let yaw: number;
    if (ev.kind === 'CORPSE_DROP') {
      missing = ev.missingLimb;
      yaw = Number.isFinite(ev.yaw) ? ev.yaw : 0;
    } else if (ev.kind === 'DISMEMBERMENT') {
      missing = ev.limbTag;
      const dl = Math.hypot(ev.dir.x, ev.dir.z);
      yaw = (dl > 1e-4 ? Math.atan2(ev.dir.x, ev.dir.z) : rrange(0, TAU)) + rrange(-0.5, 0.5);
    } else {
      const opts: readonly LimbTag[] = ['NONE', 'LEFT_ARM', 'RIGHT_ARM', 'LEFT_LEG', 'RIGHT_LEG'];
      missing = pick(opts);
      const dl = Math.hypot(ev.dir.x, ev.dir.z);
      yaw = (dl > 1e-4 ? Math.atan2(ev.dir.x, ev.dir.z) : rrange(0, TAU)) + rrange(-0.6, 0.6);
    }

    if (corpses.length >= MAX_CORPSES) {
      const old = corpses.shift();
      if (old) releaseCorpse(old);
    }

    const baseY = ev.pos.y > 2 ? ROOF_Y : FLOOR_Y;
    const cx = clamp(ev.pos.x + rrange(-0.25, 0.25), 0.5, 59.5);
    const cz = clamp(ev.pos.z + rrange(-0.25, 0.25), 0.5, 59.5);
    const camo = pick(CORPSE_CAMO);
    const pants = pick(CORPSE_PANTS);
    const skin = pick(SKIN_COLORS);
    const syw = Math.sin(yaw);
    const cyw = Math.cos(yaw);
    const pieces: CorpsePiece[] = [];

    const addPart = (
      shape: GibShape,
      lx: number,
      lz: number,
      py: number,
      rx: number,
      ry: number,
      rz: number,
      sx: number,
      sy: number,
      sz: number,
      color: number,
    ): void => {
      const data = gibData[shape];
      const slot = data.free.pop();
      if (slot === undefined) return;
      const wx = cx + lx * cyw + lz * syw;
      const wz = cz - lx * syw + lz * cyw;
      _c.setHex(color);
      data.mesh.setColorAt(slot, _c);
      data.colorDirty = true;
      writeGibRaw(shape, slot, wx, py, wz, rx, ry, rz, sx, sy, sz);
      pieces.push({ shape, slot });
    };

    // Torso (capsule laid on its side)
    if (missing !== 'TORSO') {
      addPart('LIMB', 0, -0.02, baseY + 0.105, PI * 0.5, yaw, 0, 1.75, 1.28, 0.72, camo);
    }
    // Head
    if (missing !== 'HEAD') {
      addPart('HELMET', 0.02, 0.66, baseY + 0.125, 0, yaw + rrange(-0.5, 0.5), 0, 0.82, 0.62, 0.92, skin);
    }
    // Arms
    if (missing !== 'LEFT_ARM') {
      addPart('LIMB', 0.39, 0.18, baseY + 0.1, PI * 0.5, yaw - rrange(0.35, 0.95), 0, 0.72, 0.78, 0.72, rand() < 0.5 ? skin : camo);
    }
    if (missing !== 'RIGHT_ARM') {
      addPart('LIMB', -0.39, 0.18, baseY + 0.1, PI * 0.5, yaw + rrange(0.35, 0.95), 0, 0.72, 0.78, 0.72, rand() < 0.5 ? skin : camo);
    }
    // Legs
    if (missing !== 'LEFT_LEG') {
      addPart('LIMB', 0.17, -0.74, baseY + 0.13, PI * 0.5, yaw - rrange(0.05, 0.28), 0, 0.95, 1.18, 0.95, pants);
    }
    if (missing !== 'RIGHT_LEG') {
      addPart('LIMB', -0.17, -0.74, baseY + 0.13, PI * 0.5, yaw + rrange(0.05, 0.28), 0, 0.95, 1.18, 0.95, pants);
    }

    // Persistent blood pool under the corpse (dedicated extra pool slots)
    let poolSlot: number | null = null;
    const freePool = freeCorpsePool.pop();
    if (freePool !== undefined) {
      poolSlot = freePool;
      const r1 = rrange(1.15, 1.65);
      const r2 = rrange(0.85, 1.25);
      writeSmearRaw(
        poolSlot,
        cx + rrange(-0.12, 0.12),
        baseY + 0.012,
        cz + rrange(-0.12, 0.12),
        0,
        rrange(0, TAU),
        0,
        r1,
        1,
        r2,
        0.94,
      );
    }

    corpses.push({ pieces, poolSlot, x: cx, z: cz, y: baseY, yaw });
  }

  function spawnCorpse(ev: GoreEvent): void {
    spawnCorpseInternal(ev);
    flushGibMeshes();
  }

  // --------------------------------------------------------------------------
  // Debris burst
  // --------------------------------------------------------------------------
  function spawnDebris(ev: Extract<GoreEvent, { kind: 'DEBRIS_BURST' }>): void {
    const rawCount = Number.isFinite(ev.count) ? Math.round(ev.count) : 0;
    const count = clamp(rawCount, 0, 36);
    if (count <= 0) return;

    const cols = DEBRIS_COLORS[ev.material] ?? DEBRIS_COLORS.CONCRETE;
    const onRoof = ev.pos.y > 2;
    const groundY = onRoof ? ROOF_Y : FLOOR_Y;
    const baseY = onRoof ? Math.max(ev.pos.y, ROOF_Y + 0.3) : Math.max(ev.pos.y, 0.3);
    const dl = Math.hypot(ev.dir.x, ev.dir.z);
    const dx = dl > 1e-4 ? ev.dir.x / dl : 0;
    const dz = dl > 1e-4 ? ev.dir.z / dl : 0;
    const f = clamp(Math.abs(ev.force) * 0.06, 0.8, 8);

    for (let i = 0; i < count; i++) {
      let sx: number;
      let sy: number;
      let sz: number;
      let restOffset: number;

      if (ev.material === 'GLASS') {
        sx = rrange(0.07, 0.16);
        sy = rrange(0.012, 0.022);
        sz = rrange(0.07, 0.18);
        restOffset = Math.max(0.012, sy * 0.5);
      } else if (ev.material === 'WOOD') {
        const l = rrange(0.12, 0.28);
        sx = l;
        sy = rrange(0.022, 0.045);
        sz = rrange(0.035, 0.08);
        restOffset = Math.max(0.014, sy * 0.5);
      } else if (ev.material === 'BURLAP') {
        sx = rrange(0.08, 0.16);
        sy = rrange(0.04, 0.08);
        sz = rrange(0.06, 0.12);
        restOffset = Math.max(0.02, sy * 0.5);
      } else {
        sx = rrange(0.07, 0.18);
        sy = rrange(0.05, 0.13);
        sz = rrange(0.07, 0.17);
        restOffset = Math.max(0.025, sy * 0.5);
      }

      const ang = rand() * TAU;
      const ox = Math.cos(ang);
      const oz = Math.sin(ang);
      const radial = rrange(0.8, 3.0);
      const speedF = f * rrange(0.4, 1.0);

      spawnGib({
        shape: 'BOX',
        x: ev.pos.x + ox * rrange(0.0, 0.3),
        y: baseY + rrange(0.05, 0.4),
        z: ev.pos.z + oz * rrange(0.0, 0.3),
        vx: dx * speedF + ox * radial + rrange(-0.5, 0.5),
        vy: rrange(1.5, 4.0) + Math.max(0, dirY(ev.dir)) * speedF * 0.2,
        vz: dz * speedF + oz * radial + rrange(-0.5, 0.5),
        sx,
        sy,
        sz,
        color: pick(cols),
        restRx: 0,
        restOffset,
        groundY,
        restitution: ev.material === 'GLASS' ? rrange(0.18, 0.3) : rrange(0.28, 0.42),
        wx: rrange(-10, 10),
        wy: rrange(-7, 7),
        wz: rrange(-10, 10),
      });
    }
  }

  function dirY(v: Vec3): number {
    return Number.isFinite(v.y) ? v.y : 0;
  }

  // --------------------------------------------------------------------------
  // Event ingestion
  // --------------------------------------------------------------------------
  function emit(ev: GoreEvent): void {
    switch (ev.kind) {
      case 'DISMEMBERMENT': {
        const rawN = Number.isFinite(ev.gibCount) && ev.gibCount > 0 ? Math.round(ev.gibCount) : 5 + Math.floor(rand() * 5);
        const n = clamp(rawN, 4, 10);
        burstGibs(ev.pos, ev.dir, ev.force, n, false, ev.limbTag);
        dropWeapon(ev);
        if (ev.weaponId) spawnCorpseInternal(ev);
        break;
      }
      case 'CORPSE_DROP': {
        spawnCorpseInternal(ev);
        break;
      }
      case 'CRUSH_GORE': {
        const n = clamp(7 + Math.floor(rand() * 6), 7, 12);
        burstGibs(ev.pos, ev.dir, ev.force, n, true);
        spawnCorpseInternal(ev);
        break;
      }
      case 'DEBRIS_BURST': {
        spawnDebris(ev);
        break;
      }
      case 'BULLET_HOLE':
      default:
        break;
    }
    flushGibMeshes();
  }

  // --------------------------------------------------------------------------
  // Shell casings
  // --------------------------------------------------------------------------
  function spawnShellCasing(x: number, y: number, z: number, yaw: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    const yawSafe = Number.isFinite(yaw) ? yaw : 0;

    const slot = casingCursor;
    casingCursor = (casingCursor + 1) % MAX_CASINGS;
    const c = casings[slot]!;

    const hull = rand() < 0.24;
    c.active = true;
    c.rest = false;
    c.x = clamp(x, -3, 63);
    c.z = clamp(z, -3, 63);
    c.groundY = y > 2 ? ROOF_Y : FLOOR_Y;
    c.y = Math.max(y, c.groundY) + 0.03;
    c.lenScale = hull ? 0.95 : 0.7;
    c.radiusScale = hull ? 1.15 : 0.85;

    const cy = Math.cos(yawSafe);
    const sy = Math.sin(yawSafe);
    const side = rand() < 0.85 ? 1 : -1;
    const eject = 1.0 + rand() * 1.4;
    c.vx = cy * side * eject + sy * (rand() - 0.3) * 0.8 + (rand() - 0.5) * 0.4;
    c.vz = -sy * side * eject + cy * (rand() - 0.3) * 0.8 + (rand() - 0.5) * 0.4;
    c.vy = 1.4 + rand() * 1.8;
    c.rx = rand() * TAU;
    c.ry = rand() * TAU;
    c.rz = rand() * TAU;
    c.wx = (rand() - 0.5) * 28;
    c.wy = (rand() - 0.5) * 18;
    c.wz = (rand() - 0.5) * 28;
    c.bounces = 0;

    writeCasingSlot(slot, c);
    casingMesh.instanceMatrix.needsUpdate = true;

    _c.setHex(hull ? pick(HULL_COLORS) : pick(BRASS_COLORS));
    casingMesh.setColorAt(slot, _c);
    if (casingMesh.instanceColor) casingMesh.instanceColor.needsUpdate = true;
  }

  // --------------------------------------------------------------------------
  // Bootprints & drag smears
  // --------------------------------------------------------------------------
  function addBootprint(x: number, z: number, yaw: number, y?: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(yaw)) return;
    const slot = bootprintCursor;
    bootprintCursor = (bootprintCursor + 1) % MAX_BOOTPRINTS;
    const rec = bootprints[slot]!;
    if (!rec.active) bootprintActiveCount++;
    rec.active = true;
    rec.age = 0;
    rec.life = rrange(11.5, 12.5);

    const side = bootprintCounter % 2 === 0 ? 1 : -1;
    bootprintCounter++;

    const rightX = Math.cos(yaw);
    const rightZ = -Math.sin(yaw);
    const px = x + rightX * side * 0.11;
    const pz = z + rightZ * side * 0.11;
    const py = y ?? FLOOR_Y;
    const jitterYaw = yaw + rrange(-0.14, 0.14);
    const sc = rrange(0.9, 1.08);

    _m.compose(_p.set(px, py, pz), _q.setFromEuler(_e.set(0, jitterYaw, 0, 'YXZ')), _s.set(sc, 1, sc));
    bootprintMesh.setMatrixAt(slot, _m);
    bootprintOpacityAttr.setX(slot, 0.8);
    bootprintMesh.instanceMatrix.needsUpdate = true;
    bootprintOpacityAttr.needsUpdate = true;
  }

  function addDragSmear(x0: number, z0: number, x1: number, z1: number, width: number, y?: number): void {
    if (
      !Number.isFinite(x0) ||
      !Number.isFinite(z0) ||
      !Number.isFinite(x1) ||
      !Number.isFinite(z1) ||
      !Number.isFinite(width)
    ) {
      return;
    }
    const dx = x1 - x0;
    const dz = z1 - z0;
    const len = Math.hypot(dx, dz);
    if (len < 1e-3) return;

    const slot = smearCursor;
    smearCursor = (smearCursor + 1) % MAX_SMEARS;
    const w = clamp(width, 0.08, 2.5);
    const ang = Math.atan2(-dz, dx);
    const py = y ?? 0.036;
    const mx = (x0 + x1) * 0.5;
    const mz = (z0 + z1) * 0.5;

    writeSmearRaw(slot, mx, py, mz, 0, ang, 0, len + w * 0.4, 1, w, 0.72);
  }

  // --------------------------------------------------------------------------
  // State-driven bootprints & drag smears
  // --------------------------------------------------------------------------
  function cellKey(x: number, z: number, elevation: number): string {
    return `${Math.floor(x * 2)}:${Math.floor(z * 2)}:${elevation}`;
  }

  function processState(state: SimState, dt: number): void {
    const ops = state.operators;
    if (!ops || ops.length === 0) {
      opTracks.clear();
      return;
    }

    const opById = new Map<string, SimOperator>();
    for (const op of ops) opById.set(op.id, op);

    const present = new Set<string>();

    // Pass 1: snapshot deltas and decay per-op timers.
    for (const op of ops) {
      present.add(op.id);
      let tr = opTracks.get(op.id);
      if (!tr) {
        tr = {
          x: op.x,
          z: op.z,
          cell: cellKey(op.x, op.z, op.elevation),
          bootCd: 0,
          smearCd: 0,
          moved: 0,
          cellChanged: false,
          cellNow: '',
        };
        opTracks.set(op.id, tr);
      }
      tr.moved = Math.hypot(op.x - tr.x, op.z - tr.z);
      tr.cellNow = cellKey(op.x, op.z, op.elevation);
      tr.cellChanged = tr.cellNow !== tr.cell;
      tr.bootCd = Math.max(0, tr.bootCd - dt);
      tr.smearCd = Math.max(0, tr.smearCd - dt);
    }

    // Pass 2: emit bootprints & drag smears.
    const pairs = new Set<string>();
    for (const op of ops) {
      const tr = opTracks.get(op.id);
      if (!tr) continue;
      if (op.healthState === 'KIA') continue;

      if (tr.cellChanged && tr.moved > 0.03 && tr.bootCd <= 0) {
        const by = op.elevation === 1 ? ROOF_Y : FLOOR_Y;
        addBootprint(op.x, op.z, Number.isFinite(op.yaw) ? op.yaw : 0, by);
        tr.bootCd = 0.34;
      }

      let dragger: SimOperator | null = null;
      let dragged: SimOperator | null = null;
      if (op.draggingOpId) {
        const p = opById.get(op.draggingOpId);
        if (p) {
          dragger = op;
          dragged = p;
        }
      }
      if (!dragger && op.draggedByOpId) {
        const p = opById.get(op.draggedByOpId);
        if (p) {
          dragger = p;
          dragged = op;
        }
      }

      if (dragger && dragged && dragged.healthState !== 'KIA') {
        const a = dragger.id < dragged.id ? dragger.id : dragged.id;
        const b = dragger.id < dragged.id ? dragged.id : dragger.id;
        const key = `${a}\u0000${b}`;
        if (!pairs.has(key)) {
          pairs.add(key);
          const dtr = opTracks.get(dragger.id);
          if (dtr && dtr.smearCd <= 0 && dtr.moved > 0.03) {
            const spread = Math.hypot(dragger.x - dragged.x, dragger.z - dragged.z);
            if (spread > 0.3) {
              const sy = dragged.elevation === 1 || dragger.elevation === 1 ? ROOF_Y + 0.012 : FLOOR_Y + 0.012;
              addDragSmear(dragged.x, dragged.z, dragger.x, dragger.z, 0.52, sy);
              dtr.smearCd = 0.15;
            }
          }
        }
      }
    }

    // Pass 3: commit previous positions.
    for (const op of ops) {
      const tr = opTracks.get(op.id);
      if (!tr) continue;
      tr.x = op.x;
      tr.z = op.z;
      tr.cell = tr.cellNow;
    }
    for (const id of Array.from(opTracks.keys())) {
      if (!present.has(id)) opTracks.delete(id);
    }
  }

  // --------------------------------------------------------------------------
  // Per-frame update
  // --------------------------------------------------------------------------
  function update(dt: number, state?: SimState): void {
    if (!Number.isFinite(dt) || dt <= 0) {
      if (state) processState(state, 0);
      return;
    }
    const step = Math.min(dt, 0.1);

    // --- Gibs ---
    for (const g of gibs) {
      if (g.rest) continue;

      g.vy += GRAVITY * step;
      g.x += g.vx * step;
      g.y += g.vy * step;
      g.z += g.vz * step;

      const restY = g.groundY + g.restOffset;
      let onGround = false;

      if (g.y <= restY) {
        g.y = restY;
        if (g.vy < -1.3 && g.bounces < 4) {
          g.vy = -g.vy * g.restitution;
          g.vx *= 0.64;
          g.vz *= 0.64;
          g.wx *= 0.58;
          g.wy *= 0.7;
          g.wz *= 0.58;
          g.bounces++;
        } else {
          g.vy = 0;
          onGround = true;
        }
      }

      if (onGround) {
        const fr = Math.exp(-6.5 * step);
        g.vx *= fr;
        g.vz *= fr;
        const af = Math.exp(-8 * step);
        g.wx *= af;
        g.wy *= af;
        g.wz *= af;
        g.ry += g.wy * step;

        if (g.restRx !== null) {
          const target = g.restRx + Math.round((g.rx - g.restRx) / TAU) * TAU;
          const k = 1 - Math.exp(-11 * step);
          g.rx += (target - g.rx) * k;
          const rzTarget = Math.round(-g.rz / TAU) * TAU;
          g.rz += (rzTarget - g.rz) * k;
        } else {
          g.rx += g.wx * step;
          g.rz += g.wz * step;
        }

        if (Math.hypot(g.vx, g.vz) < 0.1 && Math.hypot(g.wx, g.wy, g.wz) < 0.45) {
          g.vx = 0;
          g.vz = 0;
          g.wx = 0;
          g.wy = 0;
          g.wz = 0;
          if (g.restRx !== null) {
            g.rx = g.restRx + Math.round((g.rx - g.restRx) / TAU) * TAU;
            g.rz = Math.round(-g.rz / TAU) * TAU;
          }
          g.rest = true;
        }
      } else {
        g.rx += g.wx * step;
        g.ry += g.wy * step;
        g.rz += g.wz * step;
      }

      // Keep debris inside the playable map envelope.
      if (g.x < -3) {
        g.x = -3;
        if (g.vx < 0) g.vx *= -0.35;
      } else if (g.x > 63) {
        g.x = 63;
        if (g.vx > 0) g.vx *= -0.35;
      }
      if (g.z < -3) {
        g.z = -3;
        if (g.vz < 0) g.vz *= -0.35;
      } else if (g.z > 63) {
        g.z = 63;
        if (g.vz > 0) g.vz *= -0.35;
      }

      writeGibTransform(g);
    }
    flushGibMeshes();

    // --- Shell casings ---
    let casingsDirty = false;
    for (let i = 0; i < MAX_CASINGS; i++) {
      const c = casings[i]!;
      if (!c.active || c.rest) continue;

      c.vy += GRAVITY * step;
      c.x += c.vx * step;
      c.y += c.vy * step;
      c.z += c.vz * step;
      c.rx += c.wx * step;
      c.ry += c.wy * step;
      c.rz += c.wz * step;

      if (c.y <= c.groundY) {
        c.y = c.groundY;
        if (c.vy < -0.75 && c.bounces < 3) {
          c.vy = -c.vy * 0.36;
          c.vx *= 0.6;
          c.vz *= 0.6;
          c.wx *= 0.55;
          c.wy *= 0.55;
          c.wz *= 0.55;
          c.bounces++;
        } else {
          c.vy = 0;
          c.vx = 0;
          c.vz = 0;
          c.wx = 0;
          c.wy = 0;
          c.wz = 0;
          c.rx = PI * 0.5;
          c.rz = 0;
          c.rest = true;
        }
      }

      if (c.x < -3) {
        c.x = -3;
        c.vx = Math.abs(c.vx) * 0.4;
      } else if (c.x > 63) {
        c.x = 63;
        c.vx = -Math.abs(c.vx) * 0.4;
      }
      if (c.z < -3) {
        c.z = -3;
        c.vz = Math.abs(c.vz) * 0.4;
      } else if (c.z > 63) {
        c.z = 63;
        c.vz = -Math.abs(c.vz) * 0.4;
      }

      writeCasingSlot(i, c);
      casingsDirty = true;
    }
    if (casingsDirty) casingMesh.instanceMatrix.needsUpdate = true;

    // --- Bootprint fade (~12s) ---
    if (bootprintActiveCount > 0) {
      let bootsDirty = false;
      for (let i = 0; i < MAX_BOOTPRINTS; i++) {
        const rec = bootprints[i]!;
        if (!rec.active) continue;
        rec.age += step;
        if (rec.age >= rec.life) {
          rec.active = false;
          bootprintActiveCount = Math.max(0, bootprintActiveCount - 1);
          _m.makeScale(0, 0, 0);
          bootprintMesh.setMatrixAt(i, _m);
          bootprintOpacityAttr.setX(i, 0);
          bootsDirty = true;
        } else {
          const remaining = rec.life - rec.age;
          const fade = Math.min(1, remaining / 3.2);
          bootprintOpacityAttr.setX(i, 0.8 * Math.max(0, fade));
          bootsDirty = true;
        }
      }
      if (bootsDirty) {
        bootprintOpacityAttr.needsUpdate = true;
        bootprintMesh.instanceMatrix.needsUpdate = true;
      }
    }

    // --- State-driven trail emission ---
    if (state) processState(state, step);
  }

  // --------------------------------------------------------------------------
  // Reset / dispose / counters
  // --------------------------------------------------------------------------
  function reset(): void {
    seedRng(INITIAL_SEED);
    _m.makeScale(0, 0, 0);

    for (const key of SHAPE_KEYS) {
      const data = gibData[key];
      data.free.length = 0;
      for (let i = data.capacity - 1; i >= 0; i--) data.free.push(i);
      for (let i = 0; i < data.capacity; i++) data.mesh.setMatrixAt(i, _m);
      data.mesh.instanceMatrix.needsUpdate = true;
      data.matrixDirty = false;
      data.colorDirty = false;
    }
    gibs.length = 0;
    corpses.length = 0;

    for (let i = 0; i < MAX_BOOTPRINTS; i++) {
      const rec = bootprints[i]!;
      rec.active = false;
      rec.age = 0;
      rec.life = 12;
      bootprintMesh.setMatrixAt(i, _m);
      bootprintOpacityAttr.setX(i, 0);
    }
    bootprintMesh.instanceMatrix.needsUpdate = true;
    bootprintOpacityAttr.needsUpdate = true;
    bootprintCursor = 0;
    bootprintCounter = 0;
    bootprintActiveCount = 0;

    for (let i = 0; i < MAX_BOOTSTRAP_SMEARS; i++) {
      smearMesh.setMatrixAt(i, _m);
      smearOpacityAttr.setX(i, 0);
    }
    smearMesh.instanceMatrix.needsUpdate = true;
    smearOpacityAttr.needsUpdate = true;
    smearCursor = 0;
    freeCorpsePool.length = 0;
    for (let i = MAX_BOOTSTRAP_SMEARS - 1; i >= MAX_SMEARS; i--) freeCorpsePool.push(i);

    for (let i = 0; i < MAX_CASINGS; i++) {
      const c = casings[i]!;
      c.active = false;
      c.rest = true;
      c.x = 0;
      c.y = FLOOR_Y;
      c.z = 0;
      c.vx = 0;
      c.vy = 0;
      c.vz = 0;
      c.rx = 0;
      c.ry = 0;
      c.rz = 0;
      c.wx = 0;
      c.wy = 0;
      c.wz = 0;
      c.groundY = FLOOR_Y;
      c.lenScale = 1;
      c.radiusScale = 1;
      c.bounces = 0;
      casingMesh.setMatrixAt(i, _m);
    }
    casingMesh.instanceMatrix.needsUpdate = true;
    casingCursor = 0;

    opTracks.clear();
  }

  function dispose(): void {
    group.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.geometry.dispose();
      const material = mesh.material;
      if (Array.isArray(material)) {
        for (const m of material) m.dispose();
      } else {
        material.dispose();
      }
    });
    while (group.children.length > 0) {
      group.remove(group.children[0]!);
    }
    gibs.length = 0;
    corpses.length = 0;
    opTracks.clear();
  }

  function getGibCount(): number {
    return gibs.length + corpses.length;
  }

  function getBootprintCount(): number {
    return bootprintActiveCount;
  }

  reset();

  return {
    group,
    emit,
    spawnCorpse,
    spawnShellCasing,
    addBootprint,
    addDragSmear,
    update,
    reset,
    dispose,
    getGibCount,
    getBootprintCount,
  };
}

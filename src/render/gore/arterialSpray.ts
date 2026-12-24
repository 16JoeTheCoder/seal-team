import * as THREE from 'three';
import type { GoreEvent } from '../../sim/types';
import type { ArterialSprayAPI } from './types';

// ============================================================================
// Cycle 6 — Arterial Spray, Cranial Mist, Blood Cough, Gunsmoke & Air Tracers
// Owned pools: droplets (500 instanced capsules), tracers (40 additive
// instanced streaks), gunsmoke wisps (32 instanced puffs). Deterministic PRNG.
// ============================================================================

const DROPLET_CAP = 500;
const TRACER_CAP = 40;
const SMOKE_CAP = 32;

const GRAVITY = -12;
const UP = new THREE.Vector3(0, 1, 0);
const INITIAL_SEED = 0x5eed1a7e;

// Module-level scratch (no per-frame allocations)
const _dummy = new THREE.Object3D();
const _dir = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _color = new THREE.Color();
const _zeroMat = new THREE.Matrix4().makeScale(0, 0, 0);
const _d = { x: 0, y: 1, z: 0 };
const _v = { x: 0, y: 0, z: 0 };

function normInto(x: number, y: number, z: number, out: { x: number; y: number; z: number }): void {
  const len = Math.hypot(x, y, z);
  if (len > 1e-6) {
    out.x = x / len;
    out.y = y / len;
    out.z = z / len;
  } else {
    out.x = 0;
    out.y = 1;
    out.z = 0;
  }
}

interface Droplet {
  life: number;
  maxLife: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  radius: number;
  elong: number;
  gravity: number;
  drag: number;
}

interface Tracer {
  life: number;
  maxLife: number;
  x: number;
  y: number;
  z: number;
  dirX: number;
  dirY: number;
  dirZ: number;
  speed: number;
  length: number;
  width: number;
  r: number;
  g: number;
  b: number;
}

interface Wisp {
  life: number;
  maxLife: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  size: number;
  rot: number;
  spin: number;
}

class ArterialSpray implements ArterialSprayAPI {
  readonly group: THREE.Group;

  private readonly dropletMesh: THREE.InstancedMesh;
  private readonly dropletMat: THREE.MeshBasicMaterial;
  private readonly dropletGeo: THREE.CapsuleGeometry;
  private readonly droplets: Droplet[] = [];
  private dropletCursor = 0;
  private dropletDirty = false;

  private readonly tracerMesh: THREE.InstancedMesh;
  private readonly tracerMat: THREE.MeshBasicMaterial;
  private readonly tracerGeo: THREE.CylinderGeometry;
  private readonly tracers: Tracer[] = [];
  private tracerCursor = 0;
  private tracerSeq = 0;
  private tracerFadeDirty = false;

  private readonly smokeMesh: THREE.InstancedMesh;
  private readonly smokeMat: THREE.MeshBasicMaterial;
  private readonly smokeGeo: THREE.IcosahedronGeometry;
  private readonly wisps: Wisp[] = [];
  private wispCursor = 0;

  private rngState = INITIAL_SEED;

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'arterial-spray';

    // --- Blood / mist / spark droplets: elongated capsule, 2 units long along Y
    this.dropletGeo = new THREE.CapsuleGeometry(0.5, 1.0, 2, 6);
    this.dropletMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      toneMapped: false,
      depthWrite: true,
    });
    this.dropletMesh = new THREE.InstancedMesh(this.dropletGeo, this.dropletMat, DROPLET_CAP);
    this.dropletMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.dropletMesh.frustumCulled = false;
    this.dropletMesh.renderOrder = 4;
    for (let i = 0; i < DROPLET_CAP; i++) {
      this.dropletMesh.setMatrixAt(i, _zeroMat);
      _color.setRGB(1, 1, 1);
      this.dropletMesh.setColorAt(i, _color);
      this.droplets.push({
        life: 0,
        maxLife: 1,
        x: 0,
        y: -100,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        radius: 0.03,
        elong: 3,
        gravity: GRAVITY,
        drag: 0.4,
      });
    }
    this.dropletMesh.instanceMatrix.needsUpdate = true;
    if (this.dropletMesh.instanceColor) this.dropletMesh.instanceColor.needsUpdate = true;
    this.group.add(this.dropletMesh);

    // --- Air support tracers / shockwave ribbons: additive cylinder streak
    this.tracerGeo = new THREE.CylinderGeometry(0.5, 0.5, 1.0, 6, 1, true);
    this.tracerMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      blending: THREE.AdditiveBlending,
      transparent: true,
      opacity: 1,
      depthWrite: false,
      toneMapped: false,
      side: THREE.DoubleSide,
    });
    this.tracerMesh = new THREE.InstancedMesh(this.tracerGeo, this.tracerMat, TRACER_CAP);
    this.tracerMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.tracerMesh.frustumCulled = false;
    this.tracerMesh.renderOrder = 12;
    for (let i = 0; i < TRACER_CAP; i++) {
      this.tracerMesh.setMatrixAt(i, _zeroMat);
      _color.setRGB(0, 0, 0);
      this.tracerMesh.setColorAt(i, _color);
      this.tracers.push({
        life: 0,
        maxLife: 1,
        x: 0,
        y: -100,
        z: 0,
        dirX: 0,
        dirY: -1,
        dirZ: 0,
        speed: 150,
        length: 3,
        width: 0.04,
        r: 1,
        g: 0.7,
        b: 0.3,
      });
    }
    this.tracerMesh.instanceMatrix.needsUpdate = true;
    if (this.tracerMesh.instanceColor) this.tracerMesh.instanceColor.needsUpdate = true;
    this.group.add(this.tracerMesh);

    // --- Hot-barrel gunsmoke / dust wisps: soft grey transparent puffs
    this.smokeGeo = new THREE.IcosahedronGeometry(0.5, 1);
    this.smokeMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.26,
      depthWrite: false,
      toneMapped: false,
    });
    this.smokeMesh = new THREE.InstancedMesh(this.smokeGeo, this.smokeMat, SMOKE_CAP);
    this.smokeMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.smokeMesh.frustumCulled = false;
    this.smokeMesh.renderOrder = 8;
    for (let i = 0; i < SMOKE_CAP; i++) {
      this.smokeMesh.setMatrixAt(i, _zeroMat);
      _color.setRGB(0.5, 0.5, 0.5);
      this.smokeMesh.setColorAt(i, _color);
      this.wisps.push({
        life: 0,
        maxLife: 1,
        x: 0,
        y: -100,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        size: 0.2,
        rot: 0,
        spin: 0.6,
      });
    }
    this.smokeMesh.instanceMatrix.needsUpdate = true;
    if (this.smokeMesh.instanceColor) this.smokeMesh.instanceColor.needsUpdate = true;
    this.group.add(this.smokeMesh);
  }

  // --------------------------------------------------------------------------
  // Deterministic PRNG (mulberry32)
  // --------------------------------------------------------------------------
  private rand(): number {
    this.rngState = (this.rngState + 0x6d2b79f5) | 0;
    let t = this.rngState;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  private range(a: number, b: number): number {
    return a + (b - a) * this.rand();
  }

  /** Writes a directional cone velocity (dir + random unit * spread) into _v. */
  private coneVel(dx: number, dy: number, dz: number, spread: number, speed: number): void {
    const rx = this.rand() * 2 - 1;
    const ry = this.rand() * 2 - 1;
    const rz = this.rand() * 2 - 1;
    const rl = Math.hypot(rx, ry, rz) || 1;
    const vx = dx + (rx / rl) * spread;
    const vy = dy + (ry / rl) * spread;
    const vz = dz + (rz / rl) * spread;
    const vl = Math.hypot(vx, vy, vz) || 1;
    _v.x = (vx / vl) * speed;
    _v.y = (vy / vl) * speed;
    _v.z = (vz / vl) * speed;
  }

  private setDropletColor(index: number, r: number, g: number, b: number): void {
    _color.setRGB(r, g, b, THREE.SRGBColorSpace);
    this.dropletMesh.setColorAt(index, _color);
    this.dropletDirty = true;
  }

  private spawnDroplet(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    life: number,
    radius: number,
    elong: number,
    gravity: number,
    drag: number,
    r: number,
    g: number,
    b: number,
  ): void {
    const idx = this.dropletCursor;
    this.dropletCursor = (idx + 1) % DROPLET_CAP;
    const p = this.droplets[idx];
    p.life = life;
    p.maxLife = life;
    p.x = x;
    p.y = y;
    p.z = z;
    p.vx = vx;
    p.vy = vy;
    p.vz = vz;
    p.radius = radius;
    p.elong = elong;
    p.gravity = gravity;
    p.drag = drag;
    this.setDropletColor(idx, r, g, b);
  }

  private spawnTracer(
    x: number,
    y: number,
    z: number,
    dx: number,
    dy: number,
    dz: number,
    speed: number,
    life: number,
    length: number,
    width: number,
    r: number,
    g: number,
    b: number,
  ): void {
    const idx = this.tracerCursor;
    this.tracerCursor = (idx + 1) % TRACER_CAP;
    const t = this.tracers[idx];
    t.life = life;
    t.maxLife = life;
    t.x = x;
    t.y = y;
    t.z = z;
    t.dirX = dx;
    t.dirY = dy;
    t.dirZ = dz;
    t.speed = speed;
    t.length = length;
    t.width = width;
    t.r = r;
    t.g = g;
    t.b = b;
    _color.setRGB(r, g, b);
    this.tracerMesh.setColorAt(idx, _color);
    this.tracerFadeDirty = true;
  }

  private spawnWisp(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    life: number,
    size: number,
    grey: number,
  ): void {
    const idx = this.wispCursor;
    this.wispCursor = (idx + 1) % SMOKE_CAP;
    const w = this.wisps[idx];
    w.life = life;
    w.maxLife = life;
    w.x = x;
    w.y = y;
    w.z = z;
    w.vx = vx;
    w.vy = vy;
    w.vz = vz;
    w.size = size;
    w.rot = this.rand() * Math.PI * 2;
    w.spin = (this.rand() * 2 - 1) * 0.9;
    const shade = grey * this.range(0.85, 1.1);
    _color.setRGB(shade, shade, shade, THREE.SRGBColorSpace);
    this.smokeMesh.setColorAt(idx, _color);
    if (this.smokeMesh.instanceColor) this.smokeMesh.instanceColor.needsUpdate = true;
  }

  // --------------------------------------------------------------------------
  // Event emission
  // --------------------------------------------------------------------------
  emit(ev: GoreEvent): void {
    normInto(ev.dir.x, ev.dir.y, ev.dir.z, _d);
    const dx = _d.x;
    const dy = _d.y;
    const dz = _d.z;
    const px0 = ev.pos.x;
    const py0 = ev.pos.y;
    const pz0 = ev.pos.z;
    const force = Math.max(0, ev.force);
    const forceNorm = Math.min(1, force / 85);

    switch (ev.kind) {
      case 'ARTERIAL_SPRAY': {
        // 14-24 high-velocity crimson ribbons along wound direction
        const count = 14 + Math.floor(this.rand() * 11);
        const speedScale = 0.82 + forceNorm * 0.78;
        const sizeScale = 0.85 + forceNorm * 0.62;
        for (let i = 0; i < count; i++) {
          const speed = this.range(5.2, 10.4) * speedScale;
          this.coneVel(dx, dy, dz, 0.34, speed);
          const jx = px0 + (this.rand() * 2 - 1) * 0.1;
          const jy = py0 + (this.rand() * 2 - 1) * 0.12;
          const jz = pz0 + (this.rand() * 2 - 1) * 0.1;
          const life = this.range(0.85, 1.35);
          const radius = this.range(0.019, 0.046) * sizeScale;
          const r = this.range(0.36, 0.66);
          const g = this.range(0.015, 0.05);
          const b = this.range(0.02, 0.05);
          this.spawnDroplet(
            jx,
            jy,
            jz,
            _v.x,
            _v.y + this.range(0.6, 2.2),
            _v.z,
            life,
            radius,
            this.range(3.0, 4.4),
            GRAVITY,
            0.35,
            r,
            g,
            b,
          );
        }
        // Fine atomized spray trailing the arterial jet
        const mistCount = 6 + Math.floor(this.rand() * 4);
        for (let i = 0; i < mistCount; i++) {
          this.coneVel(dx, dy, dz, 0.52, this.range(1.8, 4.6) * speedScale);
          this.spawnDroplet(
            px0 + (this.rand() * 2 - 1) * 0.14,
            py0 + (this.rand() * 2 - 1) * 0.14 + 0.05,
            pz0 + (this.rand() * 2 - 1) * 0.14,
            _v.x,
            _v.y + this.range(0.4, 1.4),
            _v.z,
            this.range(0.45, 0.85),
            this.range(0.01, 0.022),
            1.7,
            -7,
            1.4,
            this.range(0.62, 0.85),
            this.range(0.16, 0.32),
            this.range(0.18, 0.32),
          );
        }
        if (this.rand() < 0.5) {
          this.spawnWisp(
            px0 + (this.rand() * 2 - 1) * 0.15,
            py0 + this.range(0.1, 0.4),
            pz0 + (this.rand() * 2 - 1) * 0.15,
            dx * 0.5 + this.range(-0.3, 0.3),
            this.range(0.25, 0.6),
            dz * 0.5 + this.range(-0.3, 0.3),
            this.range(0.8, 1.3),
            this.range(0.14, 0.26),
            this.range(0.3, 0.44),
          );
        }
        break;
      }

      case 'CRANIAL_MIST': {
        // 18 fine pink-red mist droplets + upward/forward spurts
        const mistCount = 18 + (ev.flyingHelmet ? 6 : 0);
        for (let i = 0; i < mistCount; i++) {
          const upBias = this.range(0.25, 0.85);
          const vxRaw = dx * 0.55 + (this.rand() * 2 - 1) * 0.5;
          const vyRaw = upBias + dy * 0.25;
          const vzRaw = dz * 0.55 + (this.rand() * 2 - 1) * 0.5;
          normInto(vxRaw, vyRaw, vzRaw, _v);
          const speed = this.range(2.6, 8.4) * (0.85 + forceNorm * 0.5);
          this.spawnDroplet(
            px0 + (this.rand() * 2 - 1) * 0.16,
            py0 + 0.05 + (this.rand() * 2 - 1) * 0.14,
            pz0 + (this.rand() * 2 - 1) * 0.16,
            _v.x * speed,
            _v.y * speed,
            _v.z * speed,
            this.range(0.5, 0.98),
            this.range(0.011, 0.026),
            this.range(1.25, 1.9),
            -5.5,
            1.7,
            this.range(0.72, 0.94),
            this.range(0.2, 0.42),
            this.range(0.22, 0.4),
          );
        }
        // A few heavier crimson spurts arcing out of the cranial cavity
        for (let i = 0; i < 6; i++) {
          this.coneVel(dx, dy, dz, 0.42, this.range(3.2, 7.4) * (0.8 + forceNorm * 0.5));
          this.spawnDroplet(
            px0 + (this.rand() * 2 - 1) * 0.1,
            py0 + 0.04 + (this.rand() * 2 - 1) * 0.1,
            pz0 + (this.rand() * 2 - 1) * 0.1,
            _v.x,
            _v.y + this.range(1.2, 2.8),
            _v.z,
            this.range(0.65, 1.05),
            this.range(0.015, 0.03),
            this.range(2.4, 3.2),
            -9,
            0.7,
            this.range(0.4, 0.66),
            this.range(0.02, 0.06),
            this.range(0.025, 0.06),
          );
        }
        break;
      }

      case 'COUGH_BLOOD': {
        // 8 short low-velocity wet crimson bursts forward from ~mouth height
        const baseY = py0 + 1.3;
        for (let i = 0; i < 8; i++) {
          this.coneVel(dx, dy, dz, 0.46, this.range(1.25, 3.5));
          this.spawnDroplet(
            px0 + (this.rand() * 2 - 1) * 0.06,
            baseY + (this.rand() * 2 - 1) * 0.06,
            pz0 + (this.rand() * 2 - 1) * 0.06,
            _v.x,
            _v.y + this.range(-0.15, 0.45),
            _v.z,
            this.range(0.55, 0.92),
            this.range(0.015, 0.033),
            this.range(1.9, 2.7),
            -8.5,
            0.85,
            this.range(0.42, 0.68),
            this.range(0.02, 0.055),
            this.range(0.025, 0.055),
          );
        }
        // Fine mist accompanying the cough
        for (let i = 0; i < 5; i++) {
          this.coneVel(dx, dy, dz, 0.65, this.range(0.6, 1.9));
          this.spawnDroplet(
            px0 + dx * 0.28 + (this.rand() * 2 - 1) * 0.08,
            baseY + (this.rand() * 2 - 1) * 0.08,
            pz0 + dz * 0.28 + (this.rand() * 2 - 1) * 0.08,
            _v.x,
            _v.y + 0.15,
            _v.z,
            this.range(0.32, 0.62),
            this.range(0.008, 0.017),
            1.5,
            -6,
            1.9,
            this.range(0.58, 0.82),
            this.range(0.12, 0.26),
            this.range(0.14, 0.28),
          );
        }
        break;
      }

      case 'DISMEMBERMENT':
      case 'CRUSH_GORE': {
        // Extra upward spurts (20-30 droplets) mixed with wound direction
        const count = 20 + Math.floor(this.rand() * 11);
        const heavy = ev.kind === 'CRUSH_GORE' ? 1.15 : 1.0;
        for (let i = 0; i < count; i++) {
          const vxRaw = dx * 0.65 + (this.rand() * 2 - 1) * 0.55;
          const vyRaw = this.range(0.55, 1.4) + dy * 0.25;
          const vzRaw = dz * 0.65 + (this.rand() * 2 - 1) * 0.55;
          normInto(vxRaw, vyRaw, vzRaw, _v);
          const speed = this.range(3.6, 10.2) * heavy * (0.85 + forceNorm * 0.5);
          this.spawnDroplet(
            px0 + (this.rand() * 2 - 1) * 0.2,
            py0 + (this.rand() * 2 - 1) * 0.16,
            pz0 + (this.rand() * 2 - 1) * 0.2,
            _v.x * speed,
            _v.y * speed,
            _v.z * speed,
            this.range(0.9, 1.65),
            this.range(0.018, 0.05) * heavy,
            this.range(3.0, 4.4),
            GRAVITY,
            0.3,
            this.range(0.34, 0.64),
            this.range(0.015, 0.05),
            this.range(0.02, 0.05),
          );
        }
        // Wet fine mist plume
        for (let i = 0; i < 8; i++) {
          this.coneVel(dx, dy + 0.35, dz, 0.6, this.range(1.6, 4.4) * heavy);
          this.spawnDroplet(
            px0 + (this.rand() * 2 - 1) * 0.22,
            py0 + (this.rand() * 2 - 1) * 0.18,
            pz0 + (this.rand() * 2 - 1) * 0.22,
            _v.x,
            _v.y + 0.5,
            _v.z,
            this.range(0.5, 0.95),
            this.range(0.01, 0.024),
            1.6,
            -6.5,
            1.6,
            this.range(0.6, 0.84),
            this.range(0.14, 0.3),
            this.range(0.16, 0.3),
          );
        }
        if (this.rand() < 0.55) {
          this.spawnWisp(
            px0 + this.range(-0.25, 0.25),
            py0 + this.range(0.15, 0.45),
            pz0 + this.range(-0.25, 0.25),
            this.range(-0.4, 0.4),
            this.range(0.3, 0.7),
            this.range(-0.4, 0.4),
            this.range(0.9, 1.5),
            this.range(0.18, 0.32),
            this.range(0.28, 0.42),
          );
        }
        break;
      }

      case 'WALL_SPLATTER': {
        // Small directional cone spraying toward the wall normal
        normInto(ev.wallNormal.x, ev.wallNormal.y, ev.wallNormal.z, _d);
        const nx = _d.x;
        const ny = _d.y;
        const nz = _d.z;
        const count = 8 + Math.floor(this.rand() * 5);
        for (let i = 0; i < count; i++) {
          this.coneVel(nx, ny, nz, 0.58, this.range(1.6, 5.2) * (0.85 + forceNorm * 0.4));
          this.spawnDroplet(
            px0 + (this.rand() * 2 - 1) * 0.12 + nx * 0.1,
            py0 + (this.rand() * 2 - 1) * 0.12 + ny * 0.1,
            pz0 + (this.rand() * 2 - 1) * 0.12 + nz * 0.1,
            _v.x,
            _v.y + this.range(0.2, 1.1),
            _v.z,
            this.range(0.42, 0.8),
            this.range(0.013, 0.032),
            this.range(2.0, 3.0),
            -8,
            0.8,
            this.range(0.36, 0.62),
            this.range(0.015, 0.045),
            this.range(0.02, 0.05),
          );
        }
        break;
      }

      case 'DEBRIS_BURST': {
        if (ev.material === 'METAL' || ev.material === 'CONCRETE') {
          const count = Math.min(10, 6 + Math.floor(this.rand() * 5));
          const metal = ev.material === 'METAL';
          for (let i = 0; i < count; i++) {
            this.coneVel(dx, dy, dz, 0.72, this.range(4.2, 11.5));
            this.spawnDroplet(
              px0 + (this.rand() * 2 - 1) * 0.18,
              py0 + (this.rand() * 2 - 1) * 0.16,
              pz0 + (this.rand() * 2 - 1) * 0.18,
              _v.x,
              _v.y + this.range(0.8, 2.6),
              _v.z,
              this.range(0.24, 0.52),
              this.range(0.007, 0.016),
              this.range(4.6, 6.2),
              -16,
              0.2,
              this.range(0.95, 1.0),
              metal ? this.range(0.55, 0.82) : this.range(0.42, 0.68),
              metal ? this.range(0.16, 0.3) : this.range(0.08, 0.2),
            );
          }
          if (this.rand() < 0.45) {
            this.spawnWisp(
              px0,
              py0 + this.range(0.1, 0.35),
              pz0,
              this.range(-0.35, 0.35),
              this.range(0.25, 0.6),
              this.range(-0.35, 0.35),
              this.range(0.8, 1.3),
              this.range(0.16, 0.3),
              this.range(0.32, 0.48),
            );
          }
        }
        break;
      }

      default: {
        // Other gore events occasionally shed a faint gunsmoke / dust wisp
        if (this.rand() < 0.14) {
          this.spawnWisp(
            px0 + this.range(-0.15, 0.15),
            py0 + this.range(0.05, 0.35),
            pz0 + this.range(-0.15, 0.15),
            this.range(-0.25, 0.25),
            this.range(0.2, 0.55),
            this.range(-0.25, 0.25),
            this.range(0.7, 1.2),
            this.range(0.12, 0.24),
            this.range(0.28, 0.42),
          );
        }
        break;
      }
    }
  }

  // --------------------------------------------------------------------------
  // Air support tracers (AC-130 25/40/105mm, A-10 BRRRT, shockwave ribbons)
  // --------------------------------------------------------------------------
  emitTracer(x: number, y: number, z: number, dx: number, dy: number, dz: number, color?: number): void {
    normInto(dx, dy, dz, _d);
    const ndx = _d.x;
    const ndy = _d.y;
    const ndz = _d.z;

    if (color !== undefined) {
      _color.setHex(color);
    } else {
      _color.setHex(0xffd27a);
    }
    let cr = _color.r;
    let cg = _color.g;
    let cb = _color.b;
    // Ensure a hot core even if a dark color is supplied
    const lum = cr * 0.3 + cg * 0.59 + cb * 0.11;
    if (lum < 0.35) {
      const boost = 0.35 / Math.max(lum, 0.05);
      cr = Math.min(1, cr * boost + 0.2);
      cg = Math.min(1, cg * boost + 0.14);
      cb = Math.min(1, cb * boost + 0.05);
    }

    const speed = this.range(120, 165);
    const life = this.range(0.28, 0.38);
    const length = this.range(2.6, 4.6);
    const width = this.range(0.022, 0.048);

    this.spawnTracer(x, y, z, ndx, ndy, ndz, speed, life, length, width, cr, cg, cb);

    // Secondary shockwave ribbon (wider, dimmer, shorter-lived) on every other shot
    if ((this.tracerSeq++ & 1) === 0) {
      const back = this.range(0.4, 1.1);
      this.spawnTracer(
        x - ndx * back,
        y - ndy * back,
        z - ndz * back,
        ndx,
        ndy,
        ndz,
        speed * 0.88,
        life * 0.7,
        length * this.range(1.25, 1.6),
        width * this.range(2.4, 3.6),
        cr * 0.4,
        cg * 0.36,
        cb * 0.3,
      );
    }

    // Hot-barrel gunsmoke wisp at the firing origin
    if (this.rand() < 0.78) {
      const puffs = 1 + (this.rand() < 0.35 ? 1 : 0);
      for (let i = 0; i < puffs; i++) {
        const back = this.range(0.2, 1.0);
        this.spawnWisp(
          x - ndx * back + this.range(-0.2, 0.2),
          y - ndy * back + this.range(-0.2, 0.2),
          z - ndz * back + this.range(-0.2, 0.2),
          -ndx * this.range(0.6, 2.2) + this.range(-0.3, 0.3),
          this.range(0.3, 0.9) - ndy * 0.4,
          -ndz * this.range(0.6, 2.2) + this.range(-0.3, 0.3),
          this.range(0.85, 1.5),
          this.range(0.26, 0.46),
          this.range(0.36, 0.56),
        );
      }
    }
  }

  // --------------------------------------------------------------------------
  // Update
  // --------------------------------------------------------------------------
  update(dt: number): void {
    if (!(dt > 0)) return;
    const step = Math.min(dt, 0.1);

    // --- Droplets
    let dropletActive = false;
    for (let i = 0; i < DROPLET_CAP; i++) {
      const p = this.droplets[i];
      if (p.life <= 0) continue;
      dropletActive = true;
      p.life -= step;
      if (p.life <= 0) {
        p.life = 0;
        this.dropletMesh.setMatrixAt(i, _zeroMat);
        continue;
      }
      p.vy += p.gravity * step;
      const damp = Math.max(0, 1 - p.drag * step);
      p.vx *= damp;
      p.vz *= damp;
      if (p.drag > 0) p.vy *= Math.max(0, 1 - p.drag * step * 0.35);
      p.x += p.vx * step;
      p.y += p.vy * step;
      p.z += p.vz * step;

      // Ground contact: brief pooling squash then expire
      if (p.y < 0.015) {
        p.y = 0.015;
        p.vy = 0;
        p.vx *= 0.8;
        p.vz *= 0.8;
        if (p.life > 0.18) p.life = 0.18;
      }

      const lr = p.life / p.maxLife;
      const fade = lr < 0.32 ? lr / 0.32 : 1;
      const speed = Math.hypot(p.vx, p.vy, p.vz);
      if (speed > 0.01) {
        _dir.set(p.vx / speed, p.vy / speed, p.vz / speed);
        _quat.setFromUnitVectors(UP, _dir);
        _dummy.quaternion.copy(_quat);
      } else {
        _dummy.quaternion.identity();
      }
      _dummy.position.set(p.x, p.y, p.z);
      const sx = p.radius * 2 * fade;
      const sy = p.radius * p.elong * fade;
      _dummy.scale.set(sx, sy, sx);
      _dummy.updateMatrix();
      this.dropletMesh.setMatrixAt(i, _dummy.matrix);
    }
    if (dropletActive || this.dropletDirty) {
      this.dropletMesh.instanceMatrix.needsUpdate = true;
      if (this.dropletDirty && this.dropletMesh.instanceColor) {
        this.dropletMesh.instanceColor.needsUpdate = true;
        this.dropletDirty = false;
      }
    }

    // --- Tracers
    let tracerActive = false;
    this.tracerFadeDirty = false;
    for (let i = 0; i < TRACER_CAP; i++) {
      const t = this.tracers[i];
      if (t.life <= 0) continue;
      tracerActive = true;
      t.life -= step;
      if (t.life <= 0) {
        t.life = 0;
        this.tracerMesh.setMatrixAt(i, _zeroMat);
        _color.setRGB(0, 0, 0);
        this.tracerMesh.setColorAt(i, _color);
        this.tracerFadeDirty = true;
        continue;
      }
      const travel = t.speed * step;
      t.x += t.dirX * travel;
      t.y += t.dirY * travel;
      t.z += t.dirZ * travel;

      // Hit ground / roof plane: flash out instead of tunneling
      if (t.y < 0.03 && t.dirY < 0) {
        t.life = 0;
        this.tracerMesh.setMatrixAt(i, _zeroMat);
        _color.setRGB(0, 0, 0);
        this.tracerMesh.setColorAt(i, _color);
        this.tracerFadeDirty = true;
        continue;
      }

      const lr = t.life / t.maxLife;
      const glow = lr < 0.45 ? lr / 0.45 : 1;
      const taper = 0.45 + 0.55 * lr;
      _dir.set(t.dirX, t.dirY, t.dirZ);
      _quat.setFromUnitVectors(UP, _dir);
      _dummy.quaternion.copy(_quat);
      _dummy.position.set(t.x, t.y, t.z);
      const w = t.width * 2 * (0.35 + 0.65 * glow);
      _dummy.scale.set(w, t.length * taper, w);
      _dummy.updateMatrix();
      this.tracerMesh.setMatrixAt(i, _dummy.matrix);

      _color.setRGB(t.r * glow, t.g * glow, t.b * glow);
      this.tracerMesh.setColorAt(i, _color);
      this.tracerFadeDirty = true;
    }
    if (tracerActive || this.tracerFadeDirty) {
      this.tracerMesh.instanceMatrix.needsUpdate = true;
      if (this.tracerFadeDirty && this.tracerMesh.instanceColor) {
        this.tracerMesh.instanceColor.needsUpdate = true;
      }
    }

    // --- Wisps
    let wispActive = false;
    for (let i = 0; i < SMOKE_CAP; i++) {
      const w = this.wisps[i];
      if (w.life <= 0) continue;
      wispActive = true;
      w.life -= step;
      if (w.life <= 0) {
        w.life = 0;
        this.smokeMesh.setMatrixAt(i, _zeroMat);
        continue;
      }
      w.vy += 0.32 * step;
      const damp = Math.max(0, 1 - 1.15 * step);
      w.vx *= damp;
      w.vz *= damp;
      w.vy *= Math.max(0, 1 - 0.35 * step);
      w.x += (w.vx + 0.22) * step;
      w.y += w.vy * step;
      w.z += w.vz * step;
      w.rot += w.spin * step;

      const lr = w.life / w.maxLife;
      const age = 1 - lr;
      const tail = lr < 0.35 ? lr / 0.35 : 1;
      const breath = 0.55 + age * 2.3;
      const scale = w.size * 2 * breath * tail;
      _dummy.position.set(w.x, w.y, w.z);
      _dummy.quaternion.setFromAxisAngle(UP, w.rot);
      _dummy.scale.set(scale, scale * 0.82, scale);
      _dummy.updateMatrix();
      this.smokeMesh.setMatrixAt(i, _dummy.matrix);
    }
    if (wispActive) {
      this.smokeMesh.instanceMatrix.needsUpdate = true;
    }
  }

  // --------------------------------------------------------------------------
  // Reset / Dispose
  // --------------------------------------------------------------------------
  reset(): void {
    this.rngState = INITIAL_SEED;
    this.dropletCursor = 0;
    this.dropletDirty = false;
    this.tracerCursor = 0;
    this.tracerSeq = 0;
    this.tracerFadeDirty = false;
    this.wispCursor = 0;

    for (let i = 0; i < DROPLET_CAP; i++) {
      this.droplets[i].life = 0;
      this.dropletMesh.setMatrixAt(i, _zeroMat);
    }
    this.dropletMesh.instanceMatrix.needsUpdate = true;
    if (this.dropletMesh.instanceColor) this.dropletMesh.instanceColor.needsUpdate = true;

    for (let i = 0; i < TRACER_CAP; i++) {
      this.tracers[i].life = 0;
      this.tracerMesh.setMatrixAt(i, _zeroMat);
      _color.setRGB(0, 0, 0);
      this.tracerMesh.setColorAt(i, _color);
    }
    this.tracerMesh.instanceMatrix.needsUpdate = true;
    if (this.tracerMesh.instanceColor) this.tracerMesh.instanceColor.needsUpdate = true;

    for (let i = 0; i < SMOKE_CAP; i++) {
      this.wisps[i].life = 0;
      this.smokeMesh.setMatrixAt(i, _zeroMat);
    }
    this.smokeMesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.reset();
    this.group.remove(this.dropletMesh, this.tracerMesh, this.smokeMesh);
    this.dropletMesh.dispose();
    this.tracerMesh.dispose();
    this.smokeMesh.dispose();
    this.dropletGeo.dispose();
    this.tracerGeo.dispose();
    this.smokeGeo.dispose();
    this.dropletMat.dispose();
    this.tracerMat.dispose();
    this.smokeMat.dispose();
    this.group.clear();
  }
}

export function createArterialSpray(): ArterialSprayAPI {
  return new ArterialSpray();
}

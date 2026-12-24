import * as THREE from 'three';
import { GORE_POOL_CAPS } from '../sim/config';
import type { GoreEvent, GoreMode, LimbTag } from '../sim/types';
import type { ProceduralTextures } from './textures';

interface ExpandingPool {
  index: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  targetScale: number;
  age: number;
  growDuration: number;
}

interface BloodParticle {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  maxAge: number;
}

interface GibInstance {
  active: boolean;
  settled: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  vrx: number;
  vry: number;
  vrz: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  floorY: number;
  trailTimer: number;
}

export interface GoreStats {
  floorDecals: number;
  wallDecals: number;
  activeParticles: number;
  gibs: number;
  corpses: number;
  totalEvents: number;
}

// ============================================================================
// 18+ Visceral Combat Gore Engine (Client-Side GPU Pooled, Zero Sim Pollution)
// ============================================================================

export class GoreEngine {
  private group = new THREE.Group();
  private mode: GoreMode = 'BRUTAL';

  // Instanced floor blood pools
  private floorPoolMesh: THREE.InstancedMesh;
  private floorPoolCursor = 0;
  private floorPoolCount = 0;
  private expandingPools: ExpandingPool[] = [];

  // Instanced drag smears
  private dragSmearMesh: THREE.InstancedMesh;
  private dragSmearCursor = 0;
  private dragSmearCount = 0;

  // Instanced wall splatters
  private wallSplatterMesh: THREE.InstancedMesh;
  private wallSplatterCursor = 0;
  private wallSplatterCount = 0;

  // Instanced blast char craters
  private blastCharMesh: THREE.InstancedMesh;
  private blastCharCursor = 0;

  // Pooled arterial spray particles (Points BufferGeometry)
  private particles: BloodParticle[] = [];
  private particleCursor = 0;
  private particlePositions: Float32Array;
  private particleGeom: THREE.BufferGeometry;
  private particlePoints: THREE.Points;

  // Pooled 18+ ballistic gibs / dismembered limbs
  private gibs: GibInstance[] = [];
  private gibCursor = 0;
  private gibCount = 0;
  private gibMesh: THREE.InstancedMesh;

  // Pooled environmental debris chunks (concrete/wood/glass/burlap/metal)
  private debris: GibInstance[] = [];
  private debrisCursor = 0;
  private debrisMesh: THREE.InstancedMesh;

  // Instanced wall bullet-hole scars
  private bulletHoleMesh: THREE.InstancedMesh;
  private bulletHoleCursor = 0;

  // Persistent battlefield corpses
  private corpseGroup = new THREE.Group();
  private corpseCount = 0;
  private corpseIds = new Set<string>();

  private totalEvents = 0;
  private dummy = new THREE.Object3D();
  private colorTmp = new THREE.Color();
  private prng = 424242;

  constructor(scene: THREE.Scene, textures: ProceduralTextures) {
    this.group.name = 'GoreRoot';
    scene.add(this.group);
    this.group.add(this.corpseGroup);

    const zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);

    // 1. Glossy wet floor blood pools (roughness 0.12 vs matte desert 0.92)
    const poolGeo = new THREE.PlaneGeometry(1, 1);
    poolGeo.rotateX(-Math.PI / 2);
    const poolMat = new THREE.MeshStandardMaterial({
      map: textures.bloodPoolMap,
      roughnessMap: textures.bloodPoolRoughness,
      roughness: 0.12,
      metalness: 0.14,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    this.floorPoolMesh = new THREE.InstancedMesh(
      poolGeo,
      poolMat,
      GORE_POOL_CAPS.MAX_FLOOR_DECALS
    );
    this.floorPoolMesh.frustumCulled = false;
    this.floorPoolMesh.receiveShadow = true;
    for (let i = 0; i < GORE_POOL_CAPS.MAX_FLOOR_DECALS; i++) {
      this.floorPoolMesh.setMatrixAt(i, zeroMatrix);
    }
    this.floorPoolMesh.instanceMatrix.needsUpdate = true;
    this.group.add(this.floorPoolMesh);

    // 2. Drag blood smear decals
    const smearGeo = new THREE.PlaneGeometry(0.9, 1.5);
    smearGeo.rotateX(-Math.PI / 2);
    const smearMat = new THREE.MeshStandardMaterial({
      map: textures.dragSmearMap,
      roughness: 0.18,
      metalness: 0.1,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
    });
    this.dragSmearMesh = new THREE.InstancedMesh(smearGeo, smearMat, 600);
    this.dragSmearMesh.frustumCulled = false;
    for (let i = 0; i < 600; i++) this.dragSmearMesh.setMatrixAt(i, zeroMatrix);
    this.dragSmearMesh.instanceMatrix.needsUpdate = true;
    this.group.add(this.dragSmearMesh);

    // 3. Wall splatters
    const wallGeo = new THREE.PlaneGeometry(1.3, 1.3);
    const wallMat = new THREE.MeshStandardMaterial({
      map: textures.bloodSplatterMap,
      roughness: 0.14,
      metalness: 0.1,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    this.wallSplatterMesh = new THREE.InstancedMesh(
      wallGeo,
      wallMat,
      GORE_POOL_CAPS.MAX_WALL_DECALS
    );
    this.wallSplatterMesh.frustumCulled = false;
    for (let i = 0; i < GORE_POOL_CAPS.MAX_WALL_DECALS; i++) {
      this.wallSplatterMesh.setMatrixAt(i, zeroMatrix);
    }
    this.wallSplatterMesh.instanceMatrix.needsUpdate = true;
    this.group.add(this.wallSplatterMesh);

    // 4. Blast char craters
    const charGeo = new THREE.PlaneGeometry(1, 1);
    charGeo.rotateX(-Math.PI / 2);
    const charMat = new THREE.MeshStandardMaterial({
      map: textures.blastCharMap,
      roughness: 0.96,
      metalness: 0.0,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    this.blastCharMesh = new THREE.InstancedMesh(charGeo, charMat, 128);
    this.blastCharMesh.frustumCulled = false;
    for (let i = 0; i < 128; i++) this.blastCharMesh.setMatrixAt(i, zeroMatrix);
    this.blastCharMesh.instanceMatrix.needsUpdate = true;
    this.group.add(this.blastCharMesh);

    // 5. Arterial spray particle pool
    const pCap = GORE_POOL_CAPS.MAX_BLOOD_PARTICLES;
    this.particlePositions = new Float32Array(pCap * 3);
    for (let i = 0; i < pCap; i++) {
      this.particlePositions[i * 3 + 1] = -999;
      this.particles.push({
        active: false,
        x: 0,
        y: -999,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        age: 0,
        maxAge: 0.5,
      });
    }
    this.particleGeom = new THREE.BufferGeometry();
    this.particleGeom.setAttribute(
      'position',
      new THREE.BufferAttribute(this.particlePositions, 3)
    );
    const pMat = new THREE.PointsMaterial({
      color: 0x8e080e,
      size: 0.24,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.94,
    });
    this.particlePoints = new THREE.Points(this.particleGeom, pMat);
    this.particlePoints.frustumCulled = false;
    this.group.add(this.particlePoints);

    // 6. Ballistic gibs / dismembered limbs pool
    const gibGeo = new THREE.BoxGeometry(0.24, 0.18, 0.42);
    const gibMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.22,
      metalness: 0.08,
    });
    this.gibMesh = new THREE.InstancedMesh(gibGeo, gibMat, GORE_POOL_CAPS.MAX_GIBS);
    this.gibMesh.castShadow = true;
    this.gibMesh.frustumCulled = false;
    for (let i = 0; i < GORE_POOL_CAPS.MAX_GIBS; i++) {
      this.gibMesh.setMatrixAt(i, zeroMatrix);
      this.gibMesh.setColorAt(i, this.colorTmp.setHex(0x6e0b0f));
      this.gibs.push({
        active: false,
        settled: false,
        x: 0,
        y: -999,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        rx: 0,
        ry: 0,
        rz: 0,
        vrx: 0,
        vry: 0,
        vrz: 0,
        scaleX: 1,
        scaleY: 1,
        scaleZ: 1,
        floorY: 0.09,
        trailTimer: 0,
      });
    }
    this.gibMesh.instanceMatrix.needsUpdate = true;
    if (this.gibMesh.instanceColor) this.gibMesh.instanceColor.needsUpdate = true;
    this.group.add(this.gibMesh);

    // 7. Pooled environmental debris chunks (concrete/wood/glass/burlap/metal)
    const debGeo = new THREE.BoxGeometry(0.18, 0.14, 0.22);
    const debMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.82 });
    this.debrisMesh = new THREE.InstancedMesh(debGeo, debMat, 260);
    this.debrisMesh.frustumCulled = false;
    for (let i = 0; i < 260; i++) {
      this.debrisMesh.setMatrixAt(i, zeroMatrix);
      this.debrisMesh.setColorAt(i, this.colorTmp.setHex(0xb89f78));
      this.debris.push({
        active: false,
        settled: false,
        x: 0,
        y: -999,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        rx: 0,
        ry: 0,
        rz: 0,
        vrx: 0,
        vry: 0,
        vrz: 0,
        scaleX: 1,
        scaleY: 1,
        scaleZ: 1,
        floorY: 0.08,
        trailTimer: 0,
      });
    }
    this.debrisMesh.instanceMatrix.needsUpdate = true;
    if (this.debrisMesh.instanceColor) this.debrisMesh.instanceColor.needsUpdate = true;
    this.group.add(this.debrisMesh);

    // 8. Persistent wall bullet-hole scar decals
    const holeGeo = new THREE.PlaneGeometry(0.24, 0.24);
    const holeMat = new THREE.MeshBasicMaterial({
      color: 0x161210,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
    });
    this.bulletHoleMesh = new THREE.InstancedMesh(holeGeo, holeMat, 300);
    this.bulletHoleMesh.frustumCulled = false;
    for (let i = 0; i < 300; i++) this.bulletHoleMesh.setMatrixAt(i, zeroMatrix);
    this.bulletHoleMesh.instanceMatrix.needsUpdate = true;
    this.group.add(this.bulletHoleMesh);
  }

  private rand(): number {
    this.prng = (this.prng + 0x6d2b79f5) | 0;
    let t = Math.imul(this.prng ^ (this.prng >>> 15), this.prng | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  public setMode(mode: GoreMode): void {
    this.mode = mode;
    this.gibMesh.visible = mode === 'BRUTAL';
  }

  public getMode(): GoreMode {
    return this.mode;
  }

  public getStats(): GoreStats {
    let activeParticles = 0;
    for (const p of this.particles) if (p.active) activeParticles++;
    return {
      floorDecals: this.floorPoolCount + this.dragSmearCount,
      wallDecals: this.wallSplatterCount,
      activeParticles,
      gibs: this.gibCount,
      corpses: this.corpseCount,
      totalEvents: this.totalEvents,
    };
  }

  public reset(): void {
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < GORE_POOL_CAPS.MAX_FLOOR_DECALS; i++) this.floorPoolMesh.setMatrixAt(i, zero);
    this.floorPoolMesh.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < 600; i++) this.dragSmearMesh.setMatrixAt(i, zero);
    this.dragSmearMesh.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < GORE_POOL_CAPS.MAX_WALL_DECALS; i++) this.wallSplatterMesh.setMatrixAt(i, zero);
    this.wallSplatterMesh.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < 128; i++) this.blastCharMesh.setMatrixAt(i, zero);
    this.blastCharMesh.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < GORE_POOL_CAPS.MAX_GIBS; i++) {
      this.gibMesh.setMatrixAt(i, zero);
      this.gibs[i].active = false;
    }
    this.gibMesh.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < this.debris.length; i++) {
      this.debrisMesh.setMatrixAt(i, zero);
      this.debris[i].active = false;
    }
    this.debrisMesh.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < 300; i++) this.bulletHoleMesh.setMatrixAt(i, zero);
    this.bulletHoleMesh.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < this.particles.length; i++) {
      this.particles[i].active = false;
      this.particlePositions[i * 3 + 1] = -999;
    }
    this.particleGeom.attributes.position.needsUpdate = true;
    while (this.corpseGroup.children.length > 0) {
      this.corpseGroup.remove(this.corpseGroup.children[0]);
    }
    this.expandingPools = [];
    this.corpseIds.clear();
    this.floorPoolCursor = 0;
    this.floorPoolCount = 0;
    this.dragSmearCursor = 0;
    this.dragSmearCount = 0;
    this.wallSplatterCursor = 0;
    this.wallSplatterCount = 0;
    this.blastCharCursor = 0;
    this.gibCursor = 0;
    this.gibCount = 0;
    this.corpseCount = 0;
    this.totalEvents = 0;
  }

  public consumeEvents(events: GoreEvent[]): { triggeredDismember: boolean } {
    let triggeredDismember = false;
    const scaleMult = this.mode === 'REDUCED' ? 0.5 : 1.0;

    for (const ev of events) {
      this.totalEvents++;
      switch (ev.kind) {
        case 'ARTERIAL_SPRAY': {
          const count = Math.round((this.mode === 'BRUTAL' ? 24 : 8) * Math.min(2, ev.force));
          this.spawnSpray(ev.pos.x, ev.pos.y, ev.pos.z, ev.dir.x, ev.dir.y, ev.dir.z, ev.force, count);
          // Secondary splatter drop behind target
          this.spawnFloorPool(
            ev.pos.x + ev.dir.x * (0.4 + this.rand() * 0.9),
            Math.max(0.03, ev.pos.y - 1.0),
            ev.pos.z + ev.dir.z * (0.4 + this.rand() * 0.9),
            (0.45 + this.rand() * 0.35) * scaleMult,
            0.35
          );
          break;
        }
        case 'WALL_SPLATTER': {
          this.spawnWallSplatter(
            ev.pos.x,
            ev.pos.y,
            ev.pos.z,
            ev.wallNormal.x,
            ev.wallNormal.z,
            (0.75 + ev.force * 0.45) * scaleMult
          );
          break;
        }
        case 'BLOOD_POOL': {
          this.spawnFloorPool(
            ev.pos.x,
            ev.pos.y,
            ev.pos.z,
            ev.radius * 1.9 * scaleMult,
            3.0 // Slowly expands over 3s
          );
          break;
        }
        case 'DRAG_SMEAR': {
          this.spawnDragSmear(
            ev.pos.x,
            ev.pos.y,
            ev.pos.z,
            Math.atan2(ev.dir.x, ev.dir.z),
            ev.width * scaleMult
          );
          break;
        }
        case 'BLAST_CHAR': {
          this.spawnBlastChar(ev.pos.x, ev.pos.y, ev.pos.z, ev.radius * 2.1);
          break;
        }
        case 'DISMEMBERMENT': {
          triggeredDismember = true;
          this.spawnSpray(
            ev.pos.x,
            ev.pos.y,
            ev.pos.z,
            ev.dir.x,
            0.45,
            ev.dir.z,
            ev.force * 1.4,
            this.mode === 'BRUTAL' ? 58 : 14
          );
          if (this.mode === 'BRUTAL') {
            this.spawnGibs(
              ev.pos.x,
              ev.pos.y,
              ev.pos.z,
              ev.dir.x,
              ev.dir.z,
              ev.force,
              ev.gibCount,
              ev.isOperator
            );
          }
          break;
        }
        case 'CORPSE_DROP': {
          this.spawnCorpse(
            ev.entityId,
            ev.pos.x,
            ev.pos.y,
            ev.pos.z,
            ev.yaw,
            ev.isOperator,
            ev.missingLimb
          );
          break;
        }
        case 'COUGH_BLOOD': {
          this.spawnSpray(ev.pos.x, ev.pos.y, ev.pos.z, ev.dir.x, -0.1, ev.dir.z, 0.55, 14);
          this.spawnFloorPool(
            ev.pos.x + ev.dir.x * 0.55,
            Math.max(0.03, ev.pos.y - 1.25),
            ev.pos.z + ev.dir.z * 0.55,
            0.35 * scaleMult,
            0.5
          );
          break;
        }
        case 'CRANIAL_MIST': {
          triggeredDismember = true;
          this.spawnSpray(ev.pos.x, ev.pos.y, ev.pos.z, ev.dir.x, 0.35, ev.dir.z, ev.force * 1.5, 42);
          if (this.mode === 'BRUTAL') {
            this.spawnGibs(
              ev.pos.x,
              ev.pos.y,
              ev.pos.z,
              ev.dir.x,
              ev.dir.z,
              ev.force,
              ev.flyingHelmet ? 3 : 2,
              ev.isOperator
            );
          }
          break;
        }
        case 'CRUSH_GORE': {
          triggeredDismember = true;
          this.spawnFloorPool(ev.pos.x, ev.pos.y + 0.03, ev.pos.z, ev.radius * 1.4 * scaleMult, 2.2);
          this.spawnSpray(ev.pos.x, ev.pos.y + 0.4, ev.pos.z, 0, 0.7, 0, 1.6, 40);
          if (this.mode === 'BRUTAL') {
            this.spawnGibs(ev.pos.x, ev.pos.y + 0.4, ev.pos.z, 0.2, 0.2, 1.6, 5, false);
          }
          break;
        }
        case 'DEBRIS_BURST': {
          this.spawnDebris(ev.pos.x, ev.pos.y, ev.pos.z, ev.dir.x, ev.dir.y, ev.dir.z, ev.force, ev.material, ev.count);
          break;
        }
        case 'BULLET_HOLE': {
          const idx = this.bulletHoleCursor % 300;
          this.bulletHoleCursor++;
          this.dummy.position.set(
            ev.pos.x + ev.wallNormal.x * 0.07,
            Math.max(0.45, ev.pos.y + (this.rand() - 0.5) * 0.4),
            ev.pos.z + ev.wallNormal.z * 0.07
          );
          this.dummy.rotation.set(0, Math.atan2(ev.wallNormal.x, ev.wallNormal.z), this.rand() * 3.14);
          this.dummy.scale.set(0.8 + this.rand() * 0.5, 0.8 + this.rand() * 0.5, 1);
          this.dummy.updateMatrix();
          this.bulletHoleMesh.setMatrixAt(idx, this.dummy.matrix);
          this.bulletHoleMesh.instanceMatrix.needsUpdate = true;
          break;
        }
      }
    }

    return { triggeredDismember };
  }

  private spawnFloorPool(
    x: number,
    y: number,
    z: number,
    targetScale: number,
    growDuration: number
  ): void {
    const idx = this.floorPoolCursor % GORE_POOL_CAPS.MAX_FLOOR_DECALS;
    this.floorPoolCursor++;
    this.floorPoolCount = Math.min(GORE_POOL_CAPS.MAX_FLOOR_DECALS, this.floorPoolCount + 1);

    const yaw = this.rand() * Math.PI * 2;
    const initScale = targetScale * 0.28;
    this.dummy.position.set(x, y + 0.015 + (idx % 7) * 0.001, z);
    this.dummy.rotation.set(0, yaw, 0);
    this.dummy.scale.set(initScale, 1, initScale);
    this.dummy.updateMatrix();
    this.floorPoolMesh.setMatrixAt(idx, this.dummy.matrix);
    this.floorPoolMesh.instanceMatrix.needsUpdate = true;

    this.expandingPools.push({
      index: idx,
      x,
      y: y + 0.015 + (idx % 7) * 0.001,
      z,
      yaw,
      targetScale,
      age: 0,
      growDuration,
    });
  }

  private spawnDragSmear(x: number, y: number, z: number, yaw: number, width: number): void {
    const idx = this.dragSmearCursor % 600;
    this.dragSmearCursor++;
    this.dragSmearCount = Math.min(600, this.dragSmearCount + 1);

    this.dummy.position.set(x, y + 0.02, z);
    this.dummy.rotation.set(0, yaw, 0);
    this.dummy.scale.set(width * 1.4, 1, 1.05);
    this.dummy.updateMatrix();
    this.dragSmearMesh.setMatrixAt(idx, this.dummy.matrix);
    this.dragSmearMesh.instanceMatrix.needsUpdate = true;
  }

  private spawnWallSplatter(
    x: number,
    y: number,
    z: number,
    nx: number,
    nz: number,
    scale: number
  ): void {
    const idx = this.wallSplatterCursor % GORE_POOL_CAPS.MAX_WALL_DECALS;
    this.wallSplatterCursor++;
    this.wallSplatterCount = Math.min(GORE_POOL_CAPS.MAX_WALL_DECALS, this.wallSplatterCount + 1);

    this.dummy.position.set(x + nx * 0.06, Math.max(0.55, y), z + nz * 0.06);
    this.dummy.rotation.set(0, Math.atan2(nx, nz), (this.rand() - 0.5) * 0.4);
    this.dummy.scale.set(scale, scale * 1.15, 1);
    this.dummy.updateMatrix();
    this.wallSplatterMesh.setMatrixAt(idx, this.dummy.matrix);
    this.wallSplatterMesh.instanceMatrix.needsUpdate = true;
  }

  private spawnBlastChar(x: number, y: number, z: number, scale: number): void {
    const idx = this.blastCharCursor % 128;
    this.blastCharCursor++;
    this.dummy.position.set(x, y + 0.01, z);
    this.dummy.rotation.set(0, this.rand() * Math.PI * 2, 0);
    this.dummy.scale.set(scale, 1, scale);
    this.dummy.updateMatrix();
    this.blastCharMesh.setMatrixAt(idx, this.dummy.matrix);
    this.blastCharMesh.instanceMatrix.needsUpdate = true;
  }

  private spawnSpray(
    x: number,
    y: number,
    z: number,
    dx: number,
    dy: number,
    dz: number,
    force: number,
    count: number
  ): void {
    const cap = this.particles.length;
    for (let i = 0; i < count; i++) {
      const idx = this.particleCursor % cap;
      this.particleCursor++;
      const p = this.particles[idx];
      const spd = (2.6 + this.rand() * 5.2) * Math.min(2.2, force);
      p.active = true;
      p.x = x + (this.rand() - 0.5) * 0.2;
      p.y = y + (this.rand() - 0.5) * 0.25;
      p.z = z + (this.rand() - 0.5) * 0.2;
      p.vx = (dx + (this.rand() - 0.5) * 0.9) * spd;
      p.vy = (dy + 0.25 + this.rand() * 0.7) * spd * 0.65;
      p.vz = (dz + (this.rand() - 0.5) * 0.9) * spd;
      p.age = 0;
      p.maxAge = 0.28 + this.rand() * 0.45;
    }
  }

  private spawnDebris(
    x: number,
    y: number,
    z: number,
    dx: number,
    dy: number,
    dz: number,
    force: number,
    material: 'CONCRETE' | 'WOOD' | 'GLASS' | 'BURLAP' | 'METAL',
    count: number
  ): void {
    const colorHex =
      material === 'CONCRETE'
        ? 0xbda47d
        : material === 'WOOD'
          ? 0x82572f
          : material === 'GLASS'
            ? 0xaee6ff
            : material === 'BURLAP'
              ? 0xa68c60
              : 0x626b73;
    const cap = this.debris.length;
    for (let i = 0; i < count; i++) {
      const idx = this.debrisCursor % cap;
      this.debrisCursor++;
      const d = this.debris[idx];
      const spd = (2.2 + this.rand() * 4.5) * Math.min(2, force);
      d.active = true;
      d.settled = false;
      d.x = x + (this.rand() - 0.5) * 0.4;
      d.y = Math.max(0.2, y + (this.rand() - 0.5) * 0.4);
      d.z = z + (this.rand() - 0.5) * 0.4;
      d.vx = (dx + (this.rand() - 0.5) * 1.4) * spd;
      d.vy = (dy + 0.5 + this.rand() * 0.9) * spd * 0.7;
      d.vz = (dz + (this.rand() - 0.5) * 1.4) * spd;
      d.rx = this.rand() * 6;
      d.ry = this.rand() * 6;
      d.rz = this.rand() * 6;
      d.vrx = (this.rand() - 0.5) * 14;
      d.vry = (this.rand() - 0.5) * 14;
      d.vrz = (this.rand() - 0.5) * 14;
      d.scaleX = material === 'WOOD' ? 0.5 : 0.7 + this.rand() * 0.8;
      d.scaleY = material === 'GLASS' ? 0.25 : 0.6 + this.rand() * 0.6;
      d.scaleZ = material === 'WOOD' ? 1.8 : 0.7 + this.rand() * 0.8;
      d.floorY = y > 2.4 ? 3.26 : 0.07;
      this.debrisMesh.setColorAt(idx, this.colorTmp.setHex(colorHex));
    }
    if (this.debrisMesh.instanceColor) this.debrisMesh.instanceColor.needsUpdate = true;
  }

  private spawnGibs(
    x: number,
    y: number,
    z: number,
    dx: number,
    dz: number,
    force: number,
    count: number,
    isOperator: boolean
  ): void {
    const floorY = y > 2.0 ? 3.28 : 0.09;
    const cap = GORE_POOL_CAPS.MAX_GIBS;
    for (let i = 0; i < count; i++) {
      const idx = this.gibCursor % cap;
      this.gibCursor++;
      this.gibCount = Math.min(cap, this.gibCount + 1);
      const g = this.gibs[idx];
      const spd = (3.0 + this.rand() * 5.5) * Math.min(2.0, force);
      g.active = true;
      g.settled = false;
      g.x = x + (this.rand() - 0.5) * 0.35;
      g.y = y + (this.rand() - 0.5) * 0.3;
      g.z = z + (this.rand() - 0.5) * 0.35;
      g.vx = (dx + (this.rand() - 0.5) * 1.4) * spd;
      g.vy = 2.8 + this.rand() * 4.2;
      g.vz = (dz + (this.rand() - 0.5) * 1.4) * spd;
      g.rx = this.rand() * 6;
      g.ry = this.rand() * 6;
      g.rz = this.rand() * 6;
      g.vrx = (this.rand() - 0.5) * 16;
      g.vry = (this.rand() - 0.5) * 16;
      g.vrz = (this.rand() - 0.5) * 16;
      g.floorY = floorY;
      g.trailTimer = 0;

      // Distinct shapes/colors: limbs, helmet/gear chunk, gore chunks
      if (i === 0) {
        // Helmet / head gear chunk
        g.scaleX = 1.1;
        g.scaleY = 1.1;
        g.scaleZ = 0.7;
        this.colorTmp.setHex(isOperator ? 0x3b4439 : 0x6b5c49);
      } else if (i <= 2) {
        // Detached limb
        g.scaleX = 0.72;
        g.scaleY = 0.72;
        g.scaleZ = 1.65;
        this.colorTmp.setHex(0x6c0a0f);
      } else {
        // Flesh/vest chunk
        g.scaleX = 0.6 + this.rand() * 0.6;
        g.scaleY = 0.5 + this.rand() * 0.5;
        g.scaleZ = 0.5 + this.rand() * 0.6;
        this.colorTmp.setHex(0x520509);
      }
      this.gibMesh.setColorAt(idx, this.colorTmp);
    }
    if (this.gibMesh.instanceColor) this.gibMesh.instanceColor.needsUpdate = true;
  }

  private spawnCorpse(
    entityId: string,
    x: number,
    y: number,
    z: number,
    yaw: number,
    isOperator: boolean,
    missingLimb: LimbTag
  ): void {
    if (this.corpseIds.has(entityId) || this.corpseCount >= GORE_POOL_CAPS.MAX_CORPSES) return;
    this.corpseIds.add(entityId);
    this.corpseCount++;

    const root = new THREE.Group();
    root.position.set(x, y + 0.14, z);
    root.rotation.y = yaw + (this.rand() - 0.5) * 0.6;

    const vestMat = new THREE.MeshStandardMaterial({
      color: isOperator ? 0x454f3d : 0x5c4b3c,
      roughness: 0.85,
    });
    const clothMat = new THREE.MeshStandardMaterial({
      color: isOperator ? 0x6b604d : 0x3a322b,
      roughness: 0.9,
    });
    const bloodStumpMat = new THREE.MeshStandardMaterial({
      color: 0x74070c,
      roughness: 0.15,
    });

    // Sprawled torso
    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.22, 0.66), vestMat);
    torso.castShadow = true;
    root.add(torso);

    // Head (unless dismembered)
    if (missingLimb !== 'HEAD') {
      const head = new THREE.Mesh(
        new THREE.BoxGeometry(0.24, 0.22, 0.24),
        isOperator
          ? new THREE.MeshStandardMaterial({ color: 0x363d33, roughness: 0.7 })
          : new THREE.MeshStandardMaterial({ color: 0x806a56, roughness: 0.85 })
      );
      head.position.set(0, 0.02, 0.45);
      root.add(head);
    } else {
      const stump = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.1, 0.12, 6), bloodStumpMat);
      stump.position.set(0, 0.02, 0.36);
      stump.rotation.x = Math.PI / 2;
      root.add(stump);
    }

    // Arms
    if (missingLimb !== 'LEFT_ARM') {
      const la = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.14, 0.52), clothMat);
      la.position.set(-0.34, -0.02, 0.12);
      la.rotation.y = -0.45;
      root.add(la);
    }
    if (missingLimb !== 'RIGHT_ARM') {
      const ra = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.14, 0.52), clothMat);
      ra.position.set(0.34, -0.02, 0.08);
      ra.rotation.y = 0.55;
      root.add(ra);
    }

    // Legs
    if (missingLimb !== 'LEFT_LEG') {
      const ll = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.15, 0.62), clothMat);
      ll.position.set(-0.15, -0.02, -0.58);
      ll.rotation.y = -0.18;
      root.add(ll);
    }
    if (missingLimb !== 'RIGHT_LEG') {
      const rl = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.15, 0.62), clothMat);
      rl.position.set(0.16, -0.02, -0.55);
      rl.rotation.y = 0.24;
      root.add(rl);
    }

    this.corpseGroup.add(root);
  }

  public update(dt: number): void {
    // 1. Expand growing floor blood pools smoothly over 3s
    if (this.expandingPools.length > 0) {
      let dirty = false;
      const stillGrowing: ExpandingPool[] = [];
      for (const ep of this.expandingPools) {
        ep.age += dt;
        const t = Math.min(1, ep.age / ep.growDuration);
        const eased = 1 - Math.pow(1 - t, 3);
        const scale = ep.targetScale * (0.28 + 0.72 * eased);
        this.dummy.position.set(ep.x, ep.y, ep.z);
        this.dummy.rotation.set(0, ep.yaw, 0);
        this.dummy.scale.set(scale, 1, scale);
        this.dummy.updateMatrix();
        this.floorPoolMesh.setMatrixAt(ep.index, this.dummy.matrix);
        dirty = true;
        if (t < 1) stillGrowing.push(ep);
      }
      this.expandingPools = stillGrowing;
      if (dirty) this.floorPoolMesh.instanceMatrix.needsUpdate = true;
    }

    // 2. Step arterial spray particles
    let pDirty = false;
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      if (!p.active) continue;
      p.age += dt;
      p.vy -= 14.5 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      if (p.age >= p.maxAge || p.y <= 0.02) {
        p.active = false;
        this.particlePositions[i * 3 + 1] = -999;
      } else {
        this.particlePositions[i * 3] = p.x;
        this.particlePositions[i * 3 + 1] = p.y;
        this.particlePositions[i * 3 + 2] = p.z;
      }
      pDirty = true;
    }
    if (pDirty) {
      this.particleGeom.attributes.position.needsUpdate = true;
    }

    // 3. Step bouncing ballistic gibs
    let gDirty = false;
    for (let i = 0; i < this.gibs.length; i++) {
      const g = this.gibs[i];
      if (!g.active || g.settled) continue;
      g.vy -= 18.0 * dt;
      g.x += g.vx * dt;
      g.y += g.vy * dt;
      g.z += g.vz * dt;
      g.rx += g.vrx * dt;
      g.ry += g.vry * dt;
      g.rz += g.vrz * dt;

      // Trailing blood droplets while flying
      g.trailTimer += dt;
      if (g.trailTimer > 0.07) {
        g.trailTimer = 0;
        this.spawnSpray(g.x, g.y, g.z, -g.vx * 0.1, 0, -g.vz * 0.1, 0.35, 2);
      }

      if (g.y <= g.floorY) {
        g.y = g.floorY;
        g.vy = -g.vy * 0.36;
        g.vx *= 0.56;
        g.vz *= 0.56;
        g.vrx *= 0.5;
        g.vry *= 0.5;
        g.vrz *= 0.5;
        if (Math.abs(g.vy) < 0.65 && Math.hypot(g.vx, g.vz) < 0.5) {
          g.settled = true;
          this.spawnFloorPool(g.x, g.floorY - 0.05, g.z, 0.55, 1.2);
        }
      }

      this.dummy.position.set(g.x, g.y, g.z);
      this.dummy.rotation.set(g.rx, g.ry, g.rz);
      this.dummy.scale.set(g.scaleX, g.scaleY, g.scaleZ);
      this.dummy.updateMatrix();
      this.gibMesh.setMatrixAt(i, this.dummy.matrix);
      gDirty = true;
    }
    if (gDirty) {
      this.gibMesh.instanceMatrix.needsUpdate = true;
    }

    // 4. Step environmental debris chunks
    let dDirty = false;
    for (let i = 0; i < this.debris.length; i++) {
      const d = this.debris[i];
      if (!d.active || d.settled) continue;
      d.vy -= 17.5 * dt;
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.z += d.vz * dt;
      d.rx += d.vrx * dt;
      d.ry += d.vry * dt;
      d.rz += d.vrz * dt;
      if (d.y <= d.floorY) {
        d.y = d.floorY;
        d.vy = -d.vy * 0.32;
        d.vx *= 0.52;
        d.vz *= 0.52;
        if (Math.abs(d.vy) < 0.5 && Math.hypot(d.vx, d.vz) < 0.4) d.settled = true;
      }
      this.dummy.position.set(d.x, d.y, d.z);
      this.dummy.rotation.set(d.rx, d.ry, d.rz);
      this.dummy.scale.set(d.scaleX, d.scaleY, d.scaleZ);
      this.dummy.updateMatrix();
      this.debrisMesh.setMatrixAt(i, this.dummy.matrix);
      dDirty = true;
    }
    if (dDirty) {
      this.debrisMesh.instanceMatrix.needsUpdate = true;
    }
  }
}

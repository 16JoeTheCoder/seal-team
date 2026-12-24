import * as THREE from 'three';
import type { SimState } from '../../sim/types.ts';
import type { FogOfWarAPI } from '../contracts.ts';
import type { PBRMaterialSet, StreetDressingAPI, TextureRegistry } from '../textures/types.ts';
import { TILE_SIZE } from '../../sim/config.ts';
import { getTile, getWallMaterial, tileToWorld } from '../../sim/maps.ts';

// ============================================================================
// Street Grounding Layer
// Batched curbs, wall-base drifts/grime, rubble, drains and ground decals.
// Fully deterministic from sim seed + tile coordinates.
// ============================================================================

const DIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

function hash2(seed: number, a: number, b: number, salt: number): number {
  let h =
    (seed | 0) ^
    Math.imul(a + 0x9e3779b9, 0x85ebca6b) ^
    Math.imul(b + 0x7f4a7c15, 0xc2b2ae35) ^
    Math.imul(salt + 1, 0x27d4eb2f);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

class StreetGroundingLayer implements StreetDressingAPI {
  readonly group = new THREE.Group();

  private geometries: THREE.BufferGeometry[] = [];
  private materials: THREE.MeshStandardMaterial[] = [];
  private textures: THREE.Texture[] = [];

  constructor() {
    this.group.name = 'StreetGrounding';
  }

  build(state: SimState, registry: TextureRegistry, fow: FogOfWarAPI): void {
    this.dispose();

    const map = state.map;
    const width = map.width;
    const height = map.height;
    const seed = (state.seed | 0) || 1;

    const dummy = new THREE.Object3D();
    const pushMatrix = (
      out: THREE.Matrix4[],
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
      dummy.position.set(x, y, z);
      dummy.rotation.set(rx, ry, rz);
      dummy.scale.set(sx, sy, sz);
      dummy.updateMatrix();
      out.push(dummy.matrix.clone());
    };

    const makeMaterial = (
      set: PBRMaterialSet | null,
      overrides: THREE.MeshStandardMaterialParameters
    ): THREE.MeshStandardMaterial => {
      const params: THREE.MeshStandardMaterialParameters = set
        ? {
            map: set.map,
            normalMap: set.normalMap,
            roughnessMap: set.roughnessMap,
            roughness: 1,
            metalness: 0,
            ...overrides,
          }
        : {
            roughness: 1,
            metalness: 0,
            ...overrides,
          };
      const mat = new THREE.MeshStandardMaterial(params);
      fow.injectIntoMaterial(mat);
      return mat;
    };

    const addInstanced = (
      geometry: THREE.BufferGeometry,
      material: THREE.MeshStandardMaterial,
      matrices: THREE.Matrix4[],
      castShadow: boolean,
      receiveShadow: boolean
    ): void => {
      if (matrices.length === 0) {
        geometry.dispose();
        material.dispose();
        return;
      }
      const mesh = new THREE.InstancedMesh(geometry, material, matrices.length);
      for (let i = 0; i < matrices.length; i++) {
        mesh.setMatrixAt(i, matrices[i]);
      }
      mesh.instanceMatrix.needsUpdate = true;
      mesh.castShadow = castShadow;
      mesh.receiveShadow = receiveShadow;
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.group.add(mesh);
      this.geometries.push(geometry);
      this.materials.push(material);
    };

    const makeCanvasTexture = (
      draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
      w: number,
      h: number
    ): THREE.CanvasTexture => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (ctx) draw(ctx, w, h);
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.anisotropy = 4;
      tex.needsUpdate = true;
      this.textures.push(tex);
      return tex;
    };

    // ---- Decal / prop textures ------------------------------------------------

    const skidTex = makeCanvasTexture(
      (ctx, w, h) => {
        ctx.clearRect(0, 0, w, h);
        const drawBand = (cy: number, salt: number): void => {
          const grad = ctx.createLinearGradient(0, 0, w, 0);
          grad.addColorStop(0, 'rgba(18,14,11,0)');
          grad.addColorStop(0.12, 'rgba(18,14,11,0.55)');
          grad.addColorStop(0.5, 'rgba(18,14,11,0.32)');
          grad.addColorStop(0.88, 'rgba(18,14,11,0.55)');
          grad.addColorStop(1, 'rgba(18,14,11,0)');
          ctx.fillStyle = grad;
          ctx.fillRect(0, cy - 8, w, 16);

          for (let i = 0; i < 64; i++) {
            const x = hash2(seed, i, salt, 13) * w;
            const y = cy + (hash2(seed, i, salt, 17) - 0.5) * 11;
            const len = 8 + hash2(seed, i, salt, 19) * 34;
            const hh = 1.5 + hash2(seed, i, salt, 23) * 4;
            ctx.fillStyle = `rgba(10,8,6,${0.1 + hash2(seed, i, salt, 29) * 0.28})`;
            ctx.fillRect(x - len * 0.5, y - hh * 0.5, len, hh);
          }
        };
        drawBand(42, 3);
        drawBand(86, 5);

        // Faint central drag smear
        const smear = ctx.createLinearGradient(0, 0, w, 0);
        smear.addColorStop(0, 'rgba(20,16,12,0)');
        smear.addColorStop(0.5, 'rgba(20,16,12,0.14)');
        smear.addColorStop(1, 'rgba(20,16,12,0)');
        ctx.fillStyle = smear;
        ctx.fillRect(0, 62, w, 5);
      },
      256,
      128
    );

    const gratingTex = makeCanvasTexture(
      (ctx, w, h) => {
        ctx.fillStyle = '#1d1d1b';
        ctx.fillRect(0, 0, w, h);
        ctx.strokeStyle = '#4b4b43';
        ctx.lineWidth = 3;
        ctx.strokeRect(2, 2, w - 4, h - 4);

        for (let row = 0; row < 4; row++) {
          for (let col = 0; col < 4; col++) {
            const bx = 7 + col * 13;
            const by = 7 + row * 13;
            ctx.fillStyle = '#060605';
            ctx.fillRect(bx, by, 9, 9);
            ctx.fillStyle = 'rgba(130,130,118,0.28)';
            ctx.fillRect(bx, by, 9, 1);
          }
        }
      },
      64,
      64
    );

    const scorchTex = makeCanvasTexture(
      (ctx, w, h) => {
        ctx.clearRect(0, 0, w, h);
        const cx = w * 0.5;
        const cy = h * 0.5;
        const maxR = Math.min(w, h) * 0.5;

        const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, maxR);
        grad.addColorStop(0, 'rgba(8,7,6,0.95)');
        grad.addColorStop(0.28, 'rgba(16,13,10,0.82)');
        grad.addColorStop(0.55, 'rgba(32,25,18,0.48)');
        grad.addColorStop(0.8, 'rgba(54,42,30,0.16)');
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, w, h);

        ctx.save();
        ctx.translate(cx, cy);
        ctx.lineCap = 'round';
        for (let i = 0; i < 30; i++) {
          const ang = hash2(seed, i, 401, 31) * Math.PI * 2;
          const len = maxR * (0.25 + hash2(seed, i, 401, 37) * 0.65);
          const wid = 1 + hash2(seed, i, 401, 41) * 4;
          ctx.strokeStyle = `rgba(8,6,5,${0.05 + hash2(seed, i, 401, 43) * 0.12})`;
          ctx.lineWidth = wid;
          ctx.beginPath();
          ctx.moveTo(Math.cos(ang) * maxR * 0.08, Math.sin(ang) * maxR * 0.08);
          ctx.lineTo(Math.cos(ang) * len, Math.sin(ang) * len);
          ctx.stroke();
        }
        for (let i = 0; i < 14; i++) {
          const ang = hash2(seed, i, 409, 47) * Math.PI * 2;
          const dist = hash2(seed, i, 409, 53) * maxR * 0.55;
          const r = 2 + hash2(seed, i, 409, 59) * 7;
          const px = Math.cos(ang) * dist;
          const py = Math.sin(ang) * dist;
          ctx.fillStyle = `rgba(12,10,8,${0.08 + hash2(seed, i, 409, 61) * 0.16})`;
          ctx.beginPath();
          ctx.arc(px, py, r, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      },
      128,
      128
    );

    // ---- Transform buckets ----------------------------------------------------

    const curbConcrete: THREE.Matrix4[] = [];
    const curbStone: THREE.Matrix4[] = [];
    const drifts: THREE.Matrix4[] = [];
    const grimes: THREE.Matrix4[] = [];
    const rubble: THREE.Matrix4[] = [];
    const drains: THREE.Matrix4[] = [];
    const skids: THREE.Matrix4[] = [];
    const scorches: THREE.Matrix4[] = [];

    // ---- Wall perimeter scan: curbs, drifts, grime, rubble -------------------

    for (let tz = 0; tz < height; tz++) {
      for (let tx = 0; tx < width; tx++) {
        if (getTile(map, tx, tz, 0) !== 'WALL') continue;
        if (map.wallRubble[tz * width + tx]) continue;

        const center = tileToWorld(tx, tz);
        const wallMat = getWallMaterial(map, tx, tz);

        for (let d = 0; d < DIRS.length; d++) {
          const dx = DIRS[d][0];
          const dz = DIRS[d][1];
          const nx = tx + dx;
          const nz = tz + dz;
          if (nx < 0 || nz < 0 || nx >= width || nz >= height) continue;

          const neighbor = getTile(map, nx, nz, 0);
          if (neighbor === 'WALL') continue;

          const street = neighbor === 'OPEN' || neighbor === 'COURTYARD';
          const alongX = dx !== 0; // edge normal on X -> curb runs along Z
          const edgeX = center.x + dx * (TILE_SIZE * 0.5);
          const edgeZ = center.z + dz * (TILE_SIZE * 0.5);

          if (street) {
            // Sidewalk curb segment hugging the wall base
            const curbH = 0.12 + hash2(seed, tx * 4 + d, tz, 5) * 0.035;
            const curbLen = TILE_SIZE - 0.04;
            const curbOff = 0.10 + (hash2(seed, tx * 4 + d, tz, 7) - 0.5) * 0.025;
            const cx = edgeX + dx * curbOff;
            const cz = edgeZ + dz * curbOff;
            const curbTarget = wallMat === 'REINFORCED' ? curbConcrete : curbStone;
            if (alongX) {
              pushMatrix(
                curbTarget,
                cx,
                curbH * 0.5,
                cz,
                0,
                0,
                0,
                0.22,
                curbH,
                curbLen
              );
            } else {
              pushMatrix(
                curbTarget,
                cx,
                curbH * 0.5,
                cz,
                0,
                0,
                0,
                curbLen,
                curbH,
                0.22
              );
            }

            // Low wide sand drift skirt overflowing the seam
            const driftH = 0.05 + hash2(seed, tx * 4 + d, tz, 11) * 0.045;
            const driftWidth = 0.34 + hash2(seed, tx * 4 + d, tz, 13) * 0.28;
            const halfW = driftWidth * 0.5;
            const halfLen = (TILE_SIZE * 0.98 + (hash2(seed, tx * 4 + d, tz, 17) - 0.5) * 0.25) * 0.5;
            const outDist = TILE_SIZE * 0.5 + 0.03 + halfW * 0.55;
            const driftX = center.x + dx * outDist;
            const driftZ = center.z + dz * outDist;
            const driftYaw = (hash2(seed, tx * 4 + d, tz, 19) - 0.5) * 0.09;
            if (alongX) {
              pushMatrix(
                drifts,
                driftX,
                driftH * 0.35,
                driftZ,
                0,
                driftYaw,
                0,
                halfW,
                driftH,
                halfLen
              );
            } else {
              pushMatrix(
                drifts,
                driftX,
                driftH * 0.35,
                driftZ,
                0,
                driftYaw,
                0,
                halfLen,
                driftH,
                halfW
              );
            }

            // Subtle dark grime strip right at the wall toe
            const grimeX = edgeX + dx * 0.045;
            const grimeZ = edgeZ + dz * 0.045;
            if (alongX) {
              pushMatrix(grimes, grimeX, 0.012, grimeZ, 0, 0, 0, 0.095, 0.02, TILE_SIZE - 0.02);
            } else {
              pushMatrix(grimes, grimeX, 0.012, grimeZ, 0, 0, 0, TILE_SIZE - 0.02, 0.02, 0.095);
            }

            // Deterministic rubble pebbles / chunks along some wall bases
            if (hash2(seed, tx * 4 + d, tz, 23) < 0.38) {
              const rockCount = 1 + Math.floor(hash2(seed, tx * 4 + d, tz, 29) * 3);
              for (let k = 0; k < rockCount; k++) {
                if (rubble.length >= 640) break;
                const tang = (hash2(seed, tx * 4 + d, tz * 5 + k, 31) - 0.5) * 1.7;
                const out = 0.22 + hash2(seed, tx * 4 + d, tz * 5 + k, 37) * 0.55;
                const run = hash2(seed, tx * 4 + d, tz * 5 + k, 41);
                const rx =
                  center.x + dx * (TILE_SIZE * 0.5 + out) + (alongX ? 0 : tang);
                const rz =
                  center.z + dz * (TILE_SIZE * 0.5 + out) + (alongX ? tang : 0);
                const size = 0.055 + hash2(seed, tx * 4 + d, tz * 5 + k, 43) * 0.105;
                pushMatrix(
                  rubble,
                  rx,
                  size * 0.55,
                  rz,
                  run * Math.PI,
                  hash2(seed, tx * 4 + d, tz * 5 + k, 47) * Math.PI * 2,
                  hash2(seed, tx * 4 + d, tz * 5 + k, 53) * Math.PI,
                  size * (0.8 + hash2(seed, tx * 4 + d, tz * 5 + k, 59) * 0.6),
                  size * (0.55 + hash2(seed, tx * 4 + d, tz * 5 + k, 61) * 0.4),
                  size * (0.8 + hash2(seed, tx * 4 + d, tz * 5 + k, 67) * 0.6)
                );
              }
            }
          } else {
            // Interior / low-cover wall bases still receive a dark grime strip
            const grimeX = edgeX + dx * 0.045;
            const grimeZ = edgeZ + dz * 0.045;
            if (alongX) {
              pushMatrix(grimes, grimeX, 0.012, grimeZ, 0, 0, 0, 0.095, 0.02, TILE_SIZE - 0.02);
            } else {
              pushMatrix(grimes, grimeX, 0.012, grimeZ, 0, 0, 0, TILE_SIZE - 0.02, 0.02, 0.095);
            }
          }
        }
      }
    }

    // ---- Street tile scan: drains, tire skids, blast scorch decals -----------

    for (let tz = 0; tz < height; tz++) {
      for (let tx = 0; tx < width; tx++) {
        const tile = getTile(map, tx, tz, 0);
        if (tile !== 'OPEN' && tile !== 'COURTYARD') continue;

        const center = tileToWorld(tx, tz);
        const wallDirs: Array<readonly [number, number]> = [];
        for (let d = 0; d < DIRS.length; d++) {
          const nx = tx + DIRS[d][0];
          const nz = tz + DIRS[d][1];
          if (nx < 0 || nz < 0 || nx >= width || nz >= height) continue;
          if (getTile(map, nx, nz, 0) === 'WALL') wallDirs.push(DIRS[d]);
        }

        // Storm drain grate near a curb / road edge
        if (drains.length < 96 && hash2(seed, tx, tz, 101) < 0.1) {
          let wallDirX = 0;
          let wallDirZ = 0;
          if (wallDirs.length > 0) {
            const pick = wallDirs[
              Math.floor(hash2(seed, tx, tz, 103) * wallDirs.length) % wallDirs.length
            ];
            wallDirX = pick[0];
            wallDirZ = pick[1];
          } else {
            const axis = hash2(seed, tx, tz, 107);
            if (axis < 0.25) wallDirX = 1;
            else if (axis < 0.5) wallDirX = -1;
            else if (axis < 0.75) wallDirZ = 1;
            else wallDirZ = -1;
          }

          const alongX = wallDirX !== 0;
          const tang = (hash2(seed, tx, tz, 109) - 0.5) * 0.55;
          const off = 0.62;
          const gx =
            center.x + wallDirX * off + (alongX ? 0 : tang);
          const gz =
            center.z + wallDirZ * off + (alongX ? tang : 0);
          const gw = 0.34;
          const gl = 0.78;
          if (alongX) {
            pushMatrix(drains, gx, 0.018, gz, 0, 0, 0, gw, 0.036, gl);
          } else {
            pushMatrix(drains, gx, 0.018, gz, 0, 0, 0, gl, 0.036, gw);
          }
        }

        // Tire skid marks
        if (skids.length < 48 && hash2(seed, tx, tz, 137) < 0.085) {
          const hasWallX = wallDirs.some((dir) => dir[0] !== 0);
          const hasWallZ = wallDirs.some((dir) => dir[1] !== 0);
          let yaw = hash2(seed, tx, tz, 149) < 0.5 ? 0 : Math.PI * 0.5;
          if (hasWallX && !hasWallZ) yaw = Math.PI * 0.5;
          else if (hasWallZ && !hasWallX) yaw = 0;
          yaw += (hash2(seed, tx, tz, 151) - 0.5) * 0.32;

          const sx = center.x + (hash2(seed, tx, tz, 157) - 0.5) * 0.5;
          const sz = center.z + (hash2(seed, tx, tz, 163) - 0.5) * 0.5;
          const len = 1.55 + hash2(seed, tx, tz, 167) * 1.35;
          const wid = 0.52 + hash2(seed, tx, tz, 173) * 0.34;
          pushMatrix(skids, sx, 0.024, sz, 0, yaw, 0, len, 1, wid);
        }

        // Blast scorch decal
        if (scorches.length < 28 && hash2(seed, tx, tz, 181) < 0.05) {
          const sx = center.x + (hash2(seed, tx, tz, 191) - 0.5) * 0.7;
          const sz = center.z + (hash2(seed, tx, tz, 193) - 0.5) * 0.7;
          const diameter = 1.25 + hash2(seed, tx, tz, 197) * 1.35;
          const rot = hash2(seed, tx, tz, 199) * Math.PI * 2;
          pushMatrix(scorches, sx, 0.028, sz, 0, rot, 0, diameter, 1, diameter);
        }
      }
    }

    // ---- Materials & instanced meshes -----------------------------------------

    const concreteMat = makeMaterial(registry.reinforced_concrete, {
      color: 0xc8c4b8,
      roughness: 0.95,
    });
    const stoneMat = makeMaterial(registry.courtyard_stone, {
      color: 0xd0c6b0,
      roughness: 0.95,
    });
    const driftMat = makeMaterial(registry.desert_sand, {
      color: 0xd8c7a6,
      roughness: 1,
    });
    const grimeMat = makeMaterial(registry.courtyard_stone, {
      color: 0x4a3f33,
      roughness: 1,
    });
    const rubbleMat = makeMaterial(registry.desert_sand, {
      color: 0xb8a886,
      roughness: 1,
    });
    const drainMat = makeMaterial(null, {
      map: gratingTex,
      color: 0xffffff,
      roughness: 0.55,
      metalness: 0.6,
    });
    const skidMat = makeMaterial(null, {
      map: skidTex,
      color: 0xffffff,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      roughness: 0.95,
      metalness: 0,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });
    const scorchMat = makeMaterial(null, {
      map: scorchTex,
      color: 0xffffff,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      roughness: 1,
      metalness: 0,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });

    addInstanced(
      new THREE.BoxGeometry(1, 1, 1),
      concreteMat,
      curbConcrete,
      false,
      true
    );
    addInstanced(new THREE.BoxGeometry(1, 1, 1), stoneMat, curbStone, false, true);
    addInstanced(
      new THREE.SphereGeometry(1, 8, 4),
      driftMat,
      drifts,
      false,
      true
    );
    addInstanced(new THREE.BoxGeometry(1, 1, 1), grimeMat, grimes, false, true);
    addInstanced(
      new THREE.DodecahedronGeometry(1, 0),
      rubbleMat,
      rubble,
      true,
      true
    );
    addInstanced(new THREE.BoxGeometry(1, 1, 1), drainMat, drains, false, true);

    const decalGeo = new THREE.PlaneGeometry(1, 1);
    decalGeo.rotateX(-Math.PI * 0.5);
    addInstanced(decalGeo, skidMat, skids, false, false);

    const scorchGeo = new THREE.PlaneGeometry(1, 1);
    scorchGeo.rotateX(-Math.PI * 0.5);
    addInstanced(scorchGeo, scorchMat, scorches, false, false);
  }

  dispose(): void {
    while (this.group.children.length > 0) {
      const child = this.group.children[0];
      this.group.remove(child);
    }
    for (let i = 0; i < this.geometries.length; i++) {
      this.geometries[i].dispose();
    }
    for (let i = 0; i < this.materials.length; i++) {
      this.materials[i].dispose();
    }
    for (let i = 0; i < this.textures.length; i++) {
      this.textures[i].dispose();
    }
    this.geometries.length = 0;
    this.materials.length = 0;
    this.textures.length = 0;
  }
}

export function createStreetGrounding(): StreetDressingAPI {
  return new StreetGroundingLayer();
}

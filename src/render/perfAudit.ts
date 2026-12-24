import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { PerfAuditAPI, PerfTelemetry } from '../ui/polishContracts';

export type { PerfAuditAPI, PerfTelemetry } from '../ui/polishContracts';

// ============================================================================
// CYCLE 7 — PERF AUDIT (B4)
// Telemetry hook, static vignette merging, shadow frustum clamping, and
// ownership-scoped GPU resource disposal.
// ============================================================================

/** Structural view of renderer.info (defensive against @types/three drift). */
interface RendererInfoLike {
  autoReset: boolean;
  reset(): void;
  render: { calls: number; triangles: number };
  memory: { geometries: number; textures: number };
}

const TELEMETRY_KEY = '__SANDLINE_PERF__';
const MERGED_FLAG = '__sandlineMergedStatic';

function getWindow(): (Window & Record<string, unknown>) | null {
  if (typeof window === 'undefined') return null;
  return window as unknown as Window & Record<string, unknown>;
}

class PerfAudit implements PerfAuditAPI {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly info: RendererInfoLike;
  private readonly priorAutoReset: boolean;
  private telemetry: PerfTelemetry;
  private disposed = false;

  constructor(renderer: THREE.WebGLRenderer, _scene?: THREE.Scene) {
    this.renderer = renderer;
    this.info = renderer.info as unknown as RendererInfoLike;
    this.priorAutoReset = this.info.autoReset;
    // We reset manually once per frame in update() so counts span the whole frame.
    this.info.autoReset = false;
    this.telemetry = { drawCalls: 0, triangles: 0, geometries: 0, textures: 0, fps: 0 };
    this.installTelemetryHook();
  }

  installTelemetryHook(): void {
    const win = getWindow();
    if (!win) return;
    const existing = win[TELEMETRY_KEY] as PerfTelemetry | undefined;
    if (existing && typeof existing === 'object') {
      // Adopt the already-published object so external references stay stable.
      existing.drawCalls = this.telemetry.drawCalls;
      existing.triangles = this.telemetry.triangles;
      existing.geometries = this.telemetry.geometries;
      existing.textures = this.telemetry.textures;
      existing.fps = this.telemetry.fps;
      this.telemetry = existing;
    } else {
      win[TELEMETRY_KEY] = this.telemetry;
    }
  }

  update(dt: number): void {
    if (this.disposed) return;
    const render = this.info.render;
    const drawCalls = render && typeof render.calls === 'number' ? render.calls : 0;
    const triangles = render && typeof render.triangles === 'number' ? render.triangles : 0;
    this.info.reset();
    const memory = this.info.memory;
    this.telemetry.drawCalls = drawCalls;
    this.telemetry.triangles = triangles;
    this.telemetry.geometries = memory && typeof memory.geometries === 'number' ? memory.geometries : 0;
    this.telemetry.textures = memory && typeof memory.textures === 'number' ? memory.textures : 0;
    if (Number.isFinite(dt) && dt > 0) {
      const instant = 1 / dt;
      if (this.telemetry.fps > 0) {
        // Exponential smoothing (~0.25s time constant), clamped for long frames.
        const alpha = Math.min(1, dt * 4);
        this.telemetry.fps += (instant - this.telemetry.fps) * alpha;
      } else {
        this.telemetry.fps = instant;
      }
    }
    // Telemetry object is mutated in place; ensure it is published.
    const win = getWindow();
    if (win && win[TELEMETRY_KEY] !== this.telemetry) {
      win[TELEMETRY_KEY] = this.telemetry;
    }
  }

  getTelemetry(): PerfTelemetry {
    return { ...this.telemetry };
  }

  mergeStaticVignettes(group: THREE.Object3D): void {
    try {
      group.updateMatrixWorld(true);
      const invGroup = new THREE.Matrix4().copy(group.matrixWorld).invert();

      interface Bucket {
        material: THREE.Material;
        castShadow: boolean;
        receiveShadow: boolean;
        meshes: THREE.Mesh[];
      }
      const buckets = new Map<string, Bucket>();

      group.traverse((obj: THREE.Object3D) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        if ((mesh as unknown as { isInstancedMesh?: boolean }).isInstancedMesh) return;
        if ((mesh as unknown as { isSkinnedMesh?: boolean }).isSkinnedMesh) return;
        if (!mesh.visible) return;
        if (/dynamic/i.test(mesh.name)) return;
        if (mesh.userData && mesh.userData.dynamic === true) return;
        if (mesh.userData && mesh.userData[MERGED_FLAG] === true) return;
        if (Array.isArray(mesh.material)) return; // multi-material: skip
        const material = mesh.material as THREE.Material | undefined;
        if (!material) return;
        const geometry = mesh.geometry as THREE.BufferGeometry | undefined;
        if (!geometry || !geometry.isBufferGeometry) return;
        if (!geometry.getAttribute('position')) return;
        if (geometry.morphAttributes && Object.keys(geometry.morphAttributes).length > 0) return;

        // Attribute signature keeps mergeGeometries inputs compatible.
        const attrSignature = Object.keys(geometry.attributes).sort().join(',');
        const key = [
          material.uuid,
          mesh.castShadow ? 1 : 0,
          mesh.receiveShadow ? 1 : 0,
          material.side,
          attrSignature,
        ].join('|');
        let bucket = buckets.get(key);
        if (!bucket) {
          bucket = {
            material,
            castShadow: mesh.castShadow,
            receiveShadow: mesh.receiveShadow,
            meshes: [],
          };
          buckets.set(key, bucket);
        }
        bucket.meshes.push(mesh);
      });

      const relative = new THREE.Matrix4();
      for (const bucket of buckets.values()) {
        if (bucket.meshes.length < 2) continue;
        const temps: THREE.BufferGeometry[] = [];
        try {
          for (const mesh of bucket.meshes) {
            let clone = (mesh.geometry as THREE.BufferGeometry).clone();
            if (clone.index) {
              const nonIndexed = clone.toNonIndexed();
              clone.dispose();
              clone = nonIndexed;
            }
            relative.multiplyMatrices(invGroup, mesh.matrixWorld);
            clone.applyMatrix4(relative);
            temps.push(clone);
          }
          const merged = mergeGeometries(temps, false);
          if (!merged) continue;
          const mergedMesh = new THREE.Mesh(merged, bucket.material);
          mergedMesh.name = 'merged-static-vignettes';
          mergedMesh.castShadow = bucket.castShadow;
          mergedMesh.receiveShadow = bucket.receiveShadow;
          mergedMesh.userData[MERGED_FLAG] = true;
          for (const mesh of bucket.meshes) {
            if (mesh.parent) mesh.parent.remove(mesh);
          }
          group.add(mergedMesh);
        } catch {
          // Graceful degradation: leave this bucket unmerged.
        } finally {
          // Only dispose the temporary clones; originals may be shared and
          // materials are never disposed here (teardown owns that).
          for (const temp of temps) {
            try {
              temp.dispose();
            } catch {
              /* ignore */
            }
          }
        }
      }
    } catch {
      // Never let an audit helper break the render loop.
    }
  }

  clampShadowFrustum(
    light: THREE.DirectionalLight,
    target: THREE.Vector3,
    halfExtent = 30
  ): void {
    try {
      light.target.position.copy(target);
      light.position.set(target.x + 24, target.y + 40, target.z + 28);
      const camera = light.shadow.camera;
      camera.left = -halfExtent;
      camera.right = halfExtent;
      camera.top = halfExtent;
      camera.bottom = -halfExtent;
      camera.near = 5;
      camera.far = 120;
      camera.updateProjectionMatrix();
      light.target.updateMatrixWorld();
      light.updateMatrixWorld();
    } catch {
      /* ignore */
    }
  }

  auditDispose(
    root: THREE.Object3D,
    renderer?: THREE.WebGLRenderer
  ): { geometries: number; textures: number } {
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    const textures = new Set<THREE.Texture>();
    try {
      root.traverse((obj: THREE.Object3D) => {
        const holder = obj as unknown as {
          geometry?: THREE.BufferGeometry;
          material?: THREE.Material | THREE.Material[];
        };
        if (holder.geometry && holder.geometry.isBufferGeometry) {
          geometries.add(holder.geometry);
        }
        const material = holder.material;
        if (Array.isArray(material)) {
          for (const m of material) if (m) materials.add(m);
        } else if (material) {
          materials.add(material);
        }
      });
      // Collect texture-valued material properties (maps, envMap, etc.).
      for (const material of materials) {
        const record = material as unknown as Record<string, unknown>;
        for (const key of Object.keys(record)) {
          const value = record[key];
          if (value && (value as THREE.Texture).isTexture) {
            textures.add(value as THREE.Texture);
          } else if (Array.isArray(value)) {
            for (const item of value) {
              if (item && (item as THREE.Texture).isTexture) {
                textures.add(item as THREE.Texture);
              }
            }
          }
        }
      }
      for (const geometry of geometries) {
        try {
          geometry.dispose();
        } catch {
          /* ignore */
        }
      }
      for (const texture of textures) {
        try {
          texture.dispose();
        } catch {
          /* ignore */
        }
      }
      for (const material of materials) {
        try {
          material.dispose();
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* ignore */
    }
    if (renderer) {
      const memory = (renderer.info as unknown as RendererInfoLike).memory;
      return {
        geometries: memory && typeof memory.geometries === 'number' ? memory.geometries : 0,
        textures: memory && typeof memory.textures === 'number' ? memory.textures : 0,
      };
    }
    return { geometries: 0, textures: 0 };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    try {
      this.info.autoReset = this.priorAutoReset;
    } catch {
      /* ignore */
    }
    const win = getWindow();
    if (win && win[TELEMETRY_KEY] === this.telemetry) {
      delete win[TELEMETRY_KEY];
    }
  }
}

/**
 * Create the perf audit helper. Disables renderer.info.autoReset so update(dt)
 * can sample full-frame draw stats, publishes window.__SANDLINE_PERF__, and
 * provides static-merge / shadow-clamp / disposal audit utilities.
 */
export function createPerfAudit(
  renderer: THREE.WebGLRenderer,
  scene?: THREE.Scene
): PerfAuditAPI {
  return new PerfAudit(renderer, scene);
}

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

// ============================================================================
// CYCLE 7 DRAW-CALL OPTIMIZER (Lead)
// Collapses static Mesh children per parent:
//  - untextured MeshStandardMaterial children -> one vertex-colored batch
//  - textured children sharing a material -> one merged batch
// Preserves named/dynamic meshes & skipped subtrees (weapons excepted).
// ============================================================================

export interface BatchOptimizeOptions {
  /** Subtrees whose descendants are never merged (e.g. preserved refs). */
  skipSubtrees?: THREE.Object3D[];
  /** Only cast shadows from merged batches above this triangle count. */
  castShadowThresholdTris?: number;
  /** Custom name-preservation regex (defaults to PRESERVE_NAME_RE). */
  preserveNames?: RegExp;
  /** Hook to re-apply FoW/game shader injection to newly created merged materials. */
  onNewMaterial?: (mat: THREE.Material) => void;
}

const PRESERVE_NAME_RE =
  /led|shutter|signal|glass|muzzle|strobe|laser|lens|glow|plume|fan|turret|rotor|sensor|flame|burn|screen|bulb|beacon|smoke|fire|flash/i;

function inSkipped(obj: THREE.Object3D, skipped: Set<THREE.Object3D>): boolean {
  let cur: THREE.Object3D | null = obj;
  while (cur) {
    if (skipped.has(cur)) return true;
    cur = cur.parent;
  }
  return false;
}

interface BakedGeo {
  geo: THREE.BufferGeometry;
  mesh: THREE.Mesh;
  tris: number;
}

function prepBakedGeometry(
  mesh: THREE.Mesh,
  withVertexColor: boolean,
  keepUv = false
): BakedGeo | null {
  const src = mesh.geometry as THREE.BufferGeometry;
  if (!src || !src.isBufferGeometry) return null;
  if (!src.getAttribute('position')) return null;
  if (keepUv && !src.getAttribute('uv')) return null;
  try {
    let geo: THREE.BufferGeometry = src.index ? src.toNonIndexed() : src.clone();
    if (geo === src) geo = src.clone();
    for (const key of Object.keys(geo.attributes)) {
      if (key !== 'position' && key !== 'normal' && !(keepUv && key === 'uv')) {
        geo.deleteAttribute(key);
      }
    }
    if (!geo.getAttribute('normal')) geo.computeVertexNormals();
    const pos = geo.getAttribute('position');
    const tris = Math.floor(pos.count / 3);
    if (withVertexColor) {
      const mat = mesh.material as THREE.MeshStandardMaterial;
      const col = mat.color ?? new THREE.Color(0xffffff);
      const colors = new Float32Array(pos.count * 3);
      for (let i = 0; i < pos.count; i++) {
        colors[i * 3] = col.r;
        colors[i * 3 + 1] = col.g;
        colors[i * 3 + 2] = col.b;
      }
      geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    }
    return { geo, mesh, tris };
  } catch {
    return null;
  }
}

interface CollectEntry {
  mesh: THREE.Mesh;
  geo: THREE.BufferGeometry;
  withVertexColor: boolean;
  keepUv: boolean;
}

export interface FlattenOptions {
  preserveNames?: RegExp;
  skipSubtrees?: THREE.Object3D[];
  castShadowThresholdTris?: number;
  onNewMaterial?: (mat: THREE.Material) => void;
}

/**
 * Flatten every eligible descendant mesh of a static Group into a handful of
 * batches directly under that Group (preserving named/dynamic meshes).
 */
export function flattenStaticGroup(group: THREE.Group, opts: FlattenOptions = {}): number {
  const preserveRe = opts.preserveNames ?? PRESERVE_NAME_RE;
  const skipped = new Set(opts.skipSubtrees ?? []);
  const castThreshold = opts.castShadowThresholdTris ?? 260;
  group.updateMatrixWorld(true);
  const invGroup = new THREE.Matrix4().copy(group.matrixWorld).invert();

  const texBuckets = new Map<string, CollectEntry[]>();
  const vertexBucket: CollectEntry[] = [];
  const basicBucket: CollectEntry[] = [];

  group.traverse((obj) => {
    if (obj === group) return;
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    if ((mesh as unknown as { isInstancedMesh?: boolean }).isInstancedMesh) return;
    if (!mesh.visible) return;
    if (mesh.userData && mesh.userData.preserveMerge === true) return;
    if (mesh.name && preserveRe.test(mesh.name)) return;
    if (inSkipped(mesh, skipped)) return;
    if (Array.isArray(mesh.material)) return;
    const mat = mesh.material as THREE.MeshStandardMaterial;
    if (
      (mat as unknown as THREE.MeshStandardMaterial).isMeshStandardMaterial !== true &&
      (mat as unknown as THREE.MeshBasicMaterial).isMeshBasicMaterial !== true
    )
      return;
    if (!mat.map && !mat.normalMap && !mat.roughnessMap) {
      if ((mat as unknown as THREE.MeshBasicMaterial).isMeshBasicMaterial === true) {
        basicBucket.push({ mesh, geo: mesh.geometry, withVertexColor: true, keepUv: false });
      } else {
        vertexBucket.push({ mesh, geo: mesh.geometry, withVertexColor: true, keepUv: false });
      }
      return;
    }
    if (!(mesh.geometry as THREE.BufferGeometry).getAttribute('uv')) return;
    const key = [
      mat.map ? mat.map.uuid : '',
      mat.normalMap ? mat.normalMap.uuid : '',
      mat.roughnessMap ? mat.roughnessMap.uuid : '',
    ].join('|');
    const arr = texBuckets.get(key);
    const entry: CollectEntry = { mesh, geo: mesh.geometry, withVertexColor: true, keepUv: true };
    if (arr) arr.push(entry);
    else texBuckets.set(key, [entry]);
  });

  const removedGeos = new Set<THREE.BufferGeometry>();
  let saved = 0;

  const bake = (entries: CollectEntry[]) => {
    const baked: BakedGeo[] = [];
    let roughness = 0;
    let metalness = 0;
    let anyDouble = false;
    let anyCast = false;
    let anyReceive = false;
    for (const e of entries) {
      const mesh = e.mesh;
      const src = e.geo as THREE.BufferGeometry;
      try {
        let geo: THREE.BufferGeometry = src.index ? src.toNonIndexed() : src.clone();
        if (geo === src) geo = src.clone();
        for (const key of Object.keys(geo.attributes)) {
          if (key !== 'position' && key !== 'normal' && !(e.keepUv && key === 'uv')) {
            geo.deleteAttribute(key);
          }
        }
        if (!geo.getAttribute('normal')) geo.computeVertexNormals();
        const pos = geo.getAttribute('position');
        const tris = Math.floor(pos.count / 3);
        if (e.withVertexColor) {
          const mat = mesh.material as THREE.MeshStandardMaterial;
          const col = mat.color ?? new THREE.Color(0xffffff);
          const colors = new Float32Array(pos.count * 3);
          for (let i = 0; i < pos.count; i++) {
            colors[i * 3] = col.r;
            colors[i * 3 + 1] = col.g;
            colors[i * 3 + 2] = col.b;
          }
          geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
        }
        const rel = new THREE.Matrix4().multiplyMatrices(invGroup, mesh.matrixWorld);
        geo.applyMatrix4(rel);
        baked.push({ geo, mesh, tris });
        const mat = mesh.material as THREE.MeshStandardMaterial;
        roughness += mat.roughness ?? 0.8;
        metalness += mat.metalness ?? 0.1;
        if (mat.side === THREE.DoubleSide) anyDouble = true;
        if (mesh.castShadow) anyCast = true;
        if (mesh.receiveShadow) anyReceive = true;
      } catch {
        /* skip */
      }
    }
    return { baked, roughness, metalness, anyDouble, anyCast, anyReceive };
  };

  const removeOriginalsAndAdd = (entries: CollectEntry[], mergedMesh: THREE.Mesh) => {
    // Only remove entries actually baked (same order); easy: remove those still parented
    for (const e of entries) {
      const m = e.mesh;
      if (m.parent) {
        m.parent.remove(m);
        removedGeos.add(e.geo as THREE.BufferGeometry);
      }
    }
    group.add(mergedMesh);
    saved += Math.max(0, entries.length - 1);
  };

  // Vertex-colored standard batch
  if (vertexBucket.length >= 2) {
    const { baked, roughness, metalness, anyDouble, anyCast, anyReceive } = bake(vertexBucket);
    if (baked.length >= 2) {
      try {
        const merged = mergeGeometries(
          baked.map((b) => b.geo),
          false
        );
        if (merged) {
          const totalTris = baked.reduce((s, b) => s + b.tris, 0);
          const mat = new THREE.MeshStandardMaterial({
            vertexColors: true,
            roughness: Math.min(1, roughness / baked.length),
            metalness: Math.min(1, metalness / baked.length),
            side: anyDouble ? THREE.DoubleSide : THREE.FrontSide,
          });
          opts.onNewMaterial?.(mat);
          const mergedMesh = new THREE.Mesh(merged, mat);
          mergedMesh.name = 'flatten-batch-std';
          mergedMesh.userData.batchOptimized = true;
          mergedMesh.receiveShadow = anyReceive;
          mergedMesh.castShadow = anyCast && totalTris >= castThreshold;
          const originals = baked.map((b) => b.mesh);
          removeOriginalsAndAdd(
            originals.map((m) => ({ mesh: m, geo: m.geometry as THREE.BufferGeometry, withVertexColor: true, keepUv: false })),
            mergedMesh
          );
        }
      } catch {
        /* ignore */
      }
    }
    for (const b of baked) b.geo.dispose();
  }

  // Vertex-colored unlit batch
  if (basicBucket.length >= 2) {
    const { baked, anyDouble, anyCast, anyReceive } = bake(basicBucket);
    if (baked.length >= 2) {
      try {
        const merged = mergeGeometries(
          baked.map((b) => b.geo),
          false
        );
        if (merged) {
          const totalTris = baked.reduce((s, b) => s + b.tris, 0);
          const mat = new THREE.MeshBasicMaterial({
            vertexColors: true,
            side: anyDouble ? THREE.DoubleSide : THREE.FrontSide,
          });
          opts.onNewMaterial?.(mat);
          const mergedMesh = new THREE.Mesh(merged, mat);
          mergedMesh.name = 'flatten-batch-basic';
          mergedMesh.userData.batchOptimized = true;
          mergedMesh.receiveShadow = anyReceive;
          mergedMesh.castShadow = anyCast && totalTris >= castThreshold;
          const originals = baked.map((b) => b.mesh);
          removeOriginalsAndAdd(
            originals.map((m) => ({ mesh: m, geo: m.geometry as THREE.BufferGeometry, withVertexColor: true, keepUv: false })),
            mergedMesh
          );
        }
      } catch {
        /* ignore */
      }
    }
    for (const b of baked) b.geo.dispose();
  }

  // Texture-set batches
  for (const entries of texBuckets.values()) {
    if (entries.length < 2) continue;
    const { baked, roughness, metalness, anyDouble, anyCast, anyReceive } = bake(entries);
    if (baked.length < 2) {
      for (const b of baked) b.geo.dispose();
      continue;
    }
    try {
      const merged = mergeGeometries(
        baked.map((b) => b.geo),
        false
      );
      if (merged) {
        const firstMat = baked[0].mesh.material as THREE.MeshStandardMaterial;
        const totalTris = baked.reduce((s, b) => s + b.tris, 0);
        const isBasic = (firstMat as unknown as THREE.MeshBasicMaterial).isMeshBasicMaterial === true;
        const mat = isBasic
          ? new THREE.MeshBasicMaterial({
              map: firstMat.map ?? null,
              vertexColors: true,
              side: anyDouble ? THREE.DoubleSide : THREE.FrontSide,
            })
          : new THREE.MeshStandardMaterial({
              map: firstMat.map ?? null,
              normalMap: firstMat.normalMap ?? null,
              roughnessMap: firstMat.roughnessMap ?? null,
              vertexColors: true,
              roughness: Math.min(1, roughness / baked.length),
              metalness: Math.min(1, metalness / baked.length),
              side: anyDouble ? THREE.DoubleSide : THREE.FrontSide,
            });
        opts.onNewMaterial?.(mat);
        const mergedMesh = new THREE.Mesh(merged, mat);
        mergedMesh.name = 'flatten-batch-tex';
        mergedMesh.userData.batchOptimized = true;
        mergedMesh.receiveShadow = anyReceive;
        mergedMesh.castShadow = anyCast && totalTris >= castThreshold;
        const originals = baked.map((b) => b.mesh);
        removeOriginalsAndAdd(
          originals.map((m) => ({ mesh: m, geo: m.geometry as THREE.BufferGeometry, withVertexColor: true, keepUv: true })),
          mergedMesh
        );
      }
    } catch {
      /* ignore */
    }
    for (const b of baked) b.geo.dispose();
  }

  if (removedGeos.size > 0) {
    const stillUsed = new Set<THREE.BufferGeometry>();
    group.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (m.isMesh && m.geometry) stillUsed.add(m.geometry as THREE.BufferGeometry);
    });
    for (const g of removedGeos) {
      if (!stillUsed.has(g)) {
        try {
          g.dispose();
        } catch {
          /* ignore */
        }
      }
    }
  }
  return saved;
}

/**
 * Merge meshes sharing the exact same Material instance (preserves custom shaders,
 * triplanar/FoW injections and textures). Used for ArchitectureAPI wall runs.
 */
export function mergeSameMaterialBatch(root: THREE.Object3D): number {
  root.updateMatrixWorld(true);
  const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const buckets = new Map<string, THREE.Mesh[]>();
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    if ((mesh as unknown as { isInstancedMesh?: boolean }).isInstancedMesh) return;
    if (mesh.userData && mesh.userData.batchOptimized === true) return;
    if (!mesh.visible) return;
    if (Array.isArray(mesh.material) || !mesh.material) return;
    const g = mesh.geometry as THREE.BufferGeometry;
    if (!g || !g.isBufferGeometry || !g.getAttribute('position')) return;
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    const attrSig = Object.keys(g.attributes).sort().join(',');
    const key = `${(mesh.material as THREE.Material).uuid}|${attrSig}`;
    const arr = buckets.get(key);
    if (arr) arr.push(mesh);
    else buckets.set(key, [mesh]);
  });
  const removed: THREE.BufferGeometry[] = [];
  let saved = 0;
  for (const meshes of buckets.values()) {
    if (meshes.length < 2) continue;
    const temps: THREE.BufferGeometry[] = [];
    try {
      for (const mesh of meshes) {
        const g = mesh.geometry as THREE.BufferGeometry;
        let clone: THREE.BufferGeometry = g.index ? g.toNonIndexed() : g.clone();
        if (clone === g) clone = g.clone();
        const rel = new THREE.Matrix4().multiplyMatrices(invRoot, mesh.matrixWorld);
        clone.applyMatrix4(rel);
        temps.push(clone);
      }
      const merged = mergeGeometries(temps, false);
      if (!merged) continue;
      const out = new THREE.Mesh(merged, meshes[0].material as THREE.Material);
      out.name = 'merged-same-material';
      out.userData.batchOptimized = true;
      out.castShadow = meshes.some((m) => m.castShadow);
      out.receiveShadow = meshes.some((m) => m.receiveShadow);
      for (const m of meshes) {
        if (m.parent) m.parent.remove(m);
        removed.push(m.geometry as THREE.BufferGeometry);
      }
      root.add(out);
      saved += meshes.length - 1;
    } catch {
      /* leave originals */
    } finally {
      for (const t of temps) {
        try {
          t.dispose();
        } catch {
          /* ignore */
        }
      }
    }
  }
  if (removed.length > 0) {
    const used = new Set<THREE.BufferGeometry>();
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry) used.add(m.geometry as THREE.BufferGeometry);
    });
    for (const g of removed) if (!used.has(g)) g.dispose();
  }
  return saved;
}

/**
 * Keep only the N largest shadow-casting meshes under a root to bound shadow-pass draws.
 */
export function limitShadowCasters(root: THREE.Object3D, maxCount: number): void {
  const casters: { mesh: THREE.Mesh; count: number }[] = [];
  root.traverse((obj) => {
    const m = obj as THREE.Mesh;
    if (!m.isMesh || !m.castShadow) return;
    const pos = m.geometry?.getAttribute('position');
    casters.push({ mesh: m, count: pos ? pos.count : 0 });
  });
  casters.sort((a, b) => b.count - a.count);
  for (let i = maxCount; i < casters.length; i++) {
    casters[i].mesh.castShadow = false;
  }
}

/**
 * Optimize an object hierarchy in place. Returns number of draw calls saved.
 */
export function optimizeHierarchy(
  root: THREE.Object3D,
  opts: BatchOptimizeOptions = {}
): number {
  const optsResolved = opts ?? {};
  const preserveRe = optsResolved.preserveNames ?? PRESERVE_NAME_RE;
  const skipped = new Set(opts.skipSubtrees ?? []);
  const castThreshold = optsResolved.castShadowThresholdTris ?? 260;
  const parents = new Set<THREE.Object3D>();
  root.traverse((obj) => {
    if (obj.parent) parents.add(obj.parent);
  });
  const removedGeos = new Set<THREE.BufferGeometry>();
  let saved = 0;

  for (const parent of parents) {
    if (parent.userData && parent.userData.preserveMerge === true) continue;
    if (inSkipped(parent, skipped)) continue;

    const direct: THREE.Mesh[] = [];
    for (const child of parent.children) {
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh) continue;
      if ((mesh as unknown as { isInstancedMesh?: boolean }).isInstancedMesh) continue;
      if (!mesh.visible) continue;
      if (mesh.userData && mesh.userData.preserveMerge === true) continue;
      if (mesh.name && preserveRe.test(mesh.name)) continue;
      if (inSkipped(mesh, skipped)) continue;
      if (Array.isArray(mesh.material)) continue;
      const mat = mesh.material as THREE.Material | undefined;
      if (
        !mat ||
        ((mat as THREE.MeshStandardMaterial).isMeshStandardMaterial !== true &&
          (mat as THREE.MeshBasicMaterial).isMeshBasicMaterial !== true)
      )
        continue;
      direct.push(mesh);
    }
    if (direct.length < 2) continue;

    // Bucket A: untextured standard materials -> vertex-colored single batch
    const vertexBucket: THREE.Mesh[] = [];
    // Bucket A2: untextured basic materials (lenses/LEDs/flames) -> vertex-colored unlit batch
    const basicBucket: THREE.Mesh[] = [];
    // Bucket B: textured materials -> merge only identical texture set + attr signature
    const texBuckets = new Map<string, THREE.Mesh[]>();

    for (const mesh of direct) {
      const mat = mesh.material as THREE.MeshStandardMaterial;
      mesh.updateMatrix();
      if (mat.map || mat.normalMap || mat.roughnessMap) {
        if (!(mesh.geometry as THREE.BufferGeometry).getAttribute('uv')) continue;
        // Merge across material instances that share the same texture set (tint baked to vertex color).
        const key = [
          mat.map ? mat.map.uuid : '',
          mat.normalMap ? mat.normalMap.uuid : '',
          mat.roughnessMap ? mat.roughnessMap.uuid : '',
        ].join('|');
        const arr = texBuckets.get(key);
        if (arr) arr.push(mesh);
        else texBuckets.set(key, [mesh]);
      } else if (
        (mat as unknown as THREE.MeshBasicMaterial).isMeshBasicMaterial === true
      ) {
        basicBucket.push(mesh);
      } else {
        vertexBucket.push(mesh);
      }
    }

    // --- Process unlit basic bucket (merge into vertex-colored MeshBasicMaterial) ---
    if (basicBucket.length >= 2) {
      const baked: BakedGeo[] = [];
      let anyDouble = false;
      let anyCast = false;
      let anyReceive = false;
      for (const mesh of basicBucket) {
        const b = prepBakedGeometry(mesh, true);
        if (!b) continue;
        b.geo.applyMatrix4(mesh.matrix);
        baked.push(b);
        const mat = mesh.material as THREE.MeshBasicMaterial;
        if (mat.side === THREE.DoubleSide) anyDouble = true;
        if (mesh.castShadow) anyCast = true;
        if (mesh.receiveShadow) anyReceive = true;
      }
      if (baked.length >= 2) {
        try {
          const merged = mergeGeometries(
            baked.map((b) => b.geo),
            false
          );
          if (merged) {
            const totalTris = baked.reduce((s, b) => s + b.tris, 0);
            const mat = new THREE.MeshBasicMaterial({
              vertexColors: true,
              side: anyDouble ? THREE.DoubleSide : THREE.FrontSide,
            });
            optsResolved.onNewMaterial?.(mat);
            const mergedMesh = new THREE.Mesh(merged, mat);
            mergedMesh.name = 'batch-optimized-basic';
            mergedMesh.userData.batchOptimized = true;
            mergedMesh.receiveShadow = anyReceive;
            mergedMesh.castShadow = anyCast && totalTris >= castThreshold;
            for (const b of baked) {
              parent.remove(b.mesh);
              if (b.mesh.geometry) removedGeos.add(b.mesh.geometry as THREE.BufferGeometry);
            }
            parent.add(mergedMesh);
            saved += baked.length - 1;
          }
        } catch {
          /* leave originals */
        }
        for (const b of baked) b.geo.dispose();
      } else {
        for (const b of baked) b.geo.dispose();
      }
    }

    // --- Process vertex-colored bucket ---
    if (vertexBucket.length >= 2) {
      const baked: BakedGeo[] = [];
      let roughness = 0;
      let metalness = 0;
      let anyDouble = false;
      let anyCast = false;
      let anyReceive = false;
      for (const mesh of vertexBucket) {
        const b = prepBakedGeometry(mesh, true);
        if (!b) continue;
        b.geo.applyMatrix4(mesh.matrix);
        baked.push(b);
        const mat = mesh.material as THREE.MeshStandardMaterial;
        roughness += mat.roughness ?? 0.8;
        metalness += mat.metalness ?? 0.1;
        if (mat.side === THREE.DoubleSide) anyDouble = true;
        if (mesh.castShadow) anyCast = true;
        if (mesh.receiveShadow) anyReceive = true;
      }
      if (baked.length >= 2) {
        try {
          const merged = mergeGeometries(
            baked.map((b) => b.geo),
            false
          );
          if (merged) {
            const totalTris = baked.reduce((s, b) => s + b.tris, 0);
            const mat = new THREE.MeshStandardMaterial({
              vertexColors: true,
              roughness: Math.min(1, roughness / baked.length),
              metalness: Math.min(1, metalness / baked.length),
              side: anyDouble ? THREE.DoubleSide : THREE.FrontSide,
            });
            optsResolved.onNewMaterial?.(mat);
            const mergedMesh = new THREE.Mesh(merged, mat);
            mergedMesh.name = 'batch-optimized';
            mergedMesh.userData.batchOptimized = true;
            mergedMesh.receiveShadow = anyReceive;
            mergedMesh.castShadow = anyCast && totalTris >= castThreshold;
            for (const b of baked) {
              parent.remove(b.mesh);
              if (b.mesh.geometry) removedGeos.add(b.mesh.geometry as THREE.BufferGeometry);
            }
            parent.add(mergedMesh);
            saved += baked.length - 1;
          }
        } catch {
          // Leave originals untouched
        }
        for (const b of baked) {
          if (b.geo) b.geo.dispose();
        }
      } else {
        for (const b of baked) b.geo.dispose();
      }
    }

    // --- Process textured buckets (grouped by shared texture set) ---
    for (const meshes of texBuckets.values()) {
      if (meshes.length < 2) continue;
      const baked: BakedGeo[] = [];
      let roughness = 0;
      let metalness = 0;
      let anyDouble = false;
      let anyCast = false;
      let anyReceive = false;
      for (const mesh of meshes) {
        const b = prepBakedGeometry(mesh, true, true);
        if (!b) continue;
        b.geo.applyMatrix4(mesh.matrix);
        baked.push(b);
        const mat = mesh.material as THREE.MeshStandardMaterial;
        roughness += mat.roughness ?? 0.8;
        metalness += mat.metalness ?? 0.1;
        if (mat.side === THREE.DoubleSide) anyDouble = true;
        if (mesh.castShadow) anyCast = true;
        if (mesh.receiveShadow) anyReceive = true;
      }
      if (baked.length < 2) {
        for (const b of baked) b.geo.dispose();
        continue;
      }
      try {
        const merged = mergeGeometries(
          baked.map((b) => b.geo),
          false
        );
        for (const b of baked) b.geo.dispose();
        if (!merged) continue;
        const firstMat = baked[0].mesh.material as THREE.MeshStandardMaterial;
        const totalTris = baked.reduce((s, b) => s + b.tris, 0);
        const mat = new THREE.MeshStandardMaterial({
          map: firstMat.map ?? null,
          normalMap: firstMat.normalMap ?? null,
          roughnessMap: firstMat.roughnessMap ?? null,
          vertexColors: true,
          roughness: Math.min(1, roughness / baked.length),
          metalness: Math.min(1, metalness / baked.length),
          side: anyDouble ? THREE.DoubleSide : THREE.FrontSide,
        });
        optsResolved.onNewMaterial?.(mat);
        const mergedMesh = new THREE.Mesh(merged, mat);
        mergedMesh.name = 'batch-optimized-tex';
        mergedMesh.userData.batchOptimized = true;
        mergedMesh.castShadow = anyCast && totalTris >= castThreshold;
        mergedMesh.receiveShadow = anyReceive;
        for (const b of baked) {
          parent.remove(b.mesh);
          if (b.mesh.geometry) removedGeos.add(b.mesh.geometry as THREE.BufferGeometry);
        }
        parent.add(mergedMesh);
        saved += baked.length - 1;
      } catch {
        for (const b of baked) b.geo.dispose();
      }
    }
  }

  // Dispose geometries that are no longer referenced anywhere in the hierarchy.
  if (removedGeos.size > 0) {
    const stillUsed = new Set<THREE.BufferGeometry>();
    root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh && mesh.geometry) stillUsed.add(mesh.geometry as THREE.BufferGeometry);
    });
    for (const geo of removedGeos) {
      if (!stillUsed.has(geo)) {
        try {
          geo.dispose();
        } catch {
          /* ignore */
        }
      }
    }
  }
  return saved;
}

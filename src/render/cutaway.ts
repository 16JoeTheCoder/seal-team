// ============================================================================
// SANDLINE: BLACK DUST — Cycle 1 / Builder B4: Isometric Wall Cutaway
// ----------------------------------------------------------------------------
// Smoothly lowers any wall run that occludes a living ground operator from the
// orthographic (+1,+1,+1) camera ray down to waist height, and caps the cut
// with a dark architectural cross-section slab. Transform-based (scale.y with
// base-grounded geometry), one-time transparent flag per material (no repeated
// shader recompiles), pooled caps, fully deterministic (no Math.random).
// ============================================================================

import * as THREE from 'three';
import type { CutawayAPI } from './contracts';
import type { SimOperator } from '../sim/types';

// --- Tunables ---------------------------------------------------------------
const CUT_SCALE = 0.42; // waist-height fraction of the original wall height
const CUT_OPACITY = 0.82; // opacity multiplier applied while cut
const CUT_IN_RATE = 7.0; // exponential damping rate when lowering into a cut
const CUT_OUT_RATE = 4.5; // exponential damping rate when restoring full height
const CAP_SHOW_THRESHOLD = 0.15; // cutFactor above which the section cap shows
const CAP_THICKNESS = 0.07; // world units, thin cross-section slab
const CAP_LIFT = 0.02; // y offset above the cut top to avoid z-fighting
const CAP_OVERHANG = 0.05; // slight footprint overhang so the cap reads as a section
const MIN_DIAGONAL = 0.6; // min operator->wall distance along the +X/+Z diagonal
const MAX_DIAGONAL = 14.0; // max diagonal reach of the occlusion test
const MAX_LATERAL = 3.4; // max |dx - dz| spread around the diagonal
const BACK_TOLERANCE = -0.6; // walls may sit this far behind the operator
const RAY_HEAD_CLEARANCE = 0.1; // wall top must exceed the camera ray by this much
const MAX_DT = 0.1; // clamp frame delta so tab-switches don't snap animations

const UD_KEY = '__cutawayB4';

interface WallCutState {
  /** scale.y captured before any cut (default 1). */
  originalScaleY: number;
  /** 0 = full height, 1 = fully cut to waist height. */
  cutFactor: number;
  /** Cached world AABB of the FULL-height wall run (kept stable while cut). */
  aabb: THREE.Box3 | null;
  /** Pooled dark cross-section slab, lazily created. */
  cap: THREE.Mesh | null;
  /** Material opacity captured before any cut. */
  baseOpacity: number;
  /** One-time transparent/needsUpdate patch applied on first cut. */
  transparentPatched: boolean;
}

// Shared resources (created once per module, reused across all caps).
const capGeometry = new THREE.BoxGeometry(1, 1, 1);
const capMaterial = new THREE.MeshBasicMaterial({
  color: 0x17171a, // dark charcoal cross-section
  transparent: true,
  opacity: 0.9,
  toneMapped: false,
  polygonOffset: true,
  polygonOffsetFactor: -1,
  polygonOffsetUnits: -1,
});

// Scratch objects — zero per-frame allocation.
const scratchForward = new THREE.Vector3();
const scratchCapPos = new THREE.Vector3();
const groundOps: SimOperator[] = [];
const activeWallSet = new Set<THREE.Mesh>();

/**
 * True when the full-height wall AABB blocks the isometric camera ray from a
 * ground operator. Uses the closest point of the wall run's XZ AABB (so long
 * runs are tested along their whole length, not just their origin) and the
 * classic diagonal conditions: dx,dz > -0.6, 0.6 <= dx+dz <= 14, |dx-dz| < 3.4.
 * `slope` is the camera ray's rise per unit of (dx+dz) — 0.5 for (+1,+1,+1).
 */
function wallOccludesOperator(
  box: THREE.Box3,
  op: SimOperator,
  slope: number
): boolean {
  // Closest point on the wall run's XZ footprint to the operator.
  const cx = Math.min(Math.max(op.x, box.min.x), box.max.x);
  const cz = Math.min(Math.max(op.z, box.min.z), box.max.z);
  const dx = cx - op.x;
  const dz = cz - op.z;
  if (dx <= BACK_TOLERANCE || dz <= BACK_TOLERANCE) return false;
  const diag = dx + dz;
  if (diag < MIN_DIAGONAL || diag > MAX_DIAGONAL) return false;
  if (Math.abs(dx - dz) >= MAX_LATERAL) return false;
  // The ray toward the camera climbs `slope` per diagonal unit; the wall must
  // actually straddle that height to occlude (uses the cached FULL-height box,
  // which also gives free hysteresis: a cut wall still counts as an occluder
  // until the operator moves away, so it never flickers up/down).
  const rayY = op.y + diag * slope;
  return box.max.y >= rayY + RAY_HEAD_CLEARANCE && box.min.y <= rayY + 0.05;
}

function forEachMaterial(
  mesh: THREE.Mesh,
  fn: (mat: THREE.Material) => void
): void {
  if (Array.isArray(mesh.material)) {
    for (const mat of mesh.material) fn(mat);
  } else {
    fn(mesh.material);
  }
}

export function createCutaway(): CutawayAPI {
  /** Every wall we have ever touched, so reset() can restore them all. */
  const tracked = new Map<THREE.Mesh, WallCutState>();
  /** Detached caps waiting for reuse (map rebuilds, wall removal). */
  const capPool: THREE.Mesh[] = [];

  function getState(mesh: THREE.Mesh): WallCutState {
    let state = tracked.get(mesh);
    if (state) return state;
    let baseOpacity = 1;
    forEachMaterial(mesh, (mat) => {
      baseOpacity = mat.opacity;
    });
    state = {
      originalScaleY: mesh.scale.y > 0 ? mesh.scale.y : 1,
      cutFactor: 0,
      aabb: null,
      cap: null,
      baseOpacity,
      transparentPatched: false,
    };
    tracked.set(mesh, state);
    mesh.userData[UD_KEY] = state;
    return state;
  }

  function acquireCap(state: WallCutState): THREE.Mesh {
    if (state.cap) return state.cap;
    const cap = capPool.pop() ?? new THREE.Mesh(capGeometry, capMaterial);
    cap.visible = false;
    cap.matrixAutoUpdate = true;
    state.cap = cap;
    return cap;
  }

  function releaseCap(state: WallCutState): void {
    const cap = state.cap;
    if (!cap) return;
    cap.visible = false;
    if (cap.parent) cap.parent.remove(cap);
    state.cap = null;
    capPool.push(cap);
  }

  function applyCut(mesh: THREE.Mesh, state: WallCutState): void {
    // Base-grounded geometry: scaling y alone keeps the wall base on the floor.
    const scaleRatio = 1 - state.cutFactor * (1 - CUT_SCALE);
    mesh.scale.y = state.originalScaleY * scaleRatio;

    // Opacity fade (transparent flag is patched exactly once, on first cut).
    if (state.cutFactor > 0 && !state.transparentPatched) {
      forEachMaterial(mesh, (mat) => {
        if (!mat.transparent) {
          mat.transparent = true;
          mat.needsUpdate = true;
        }
      });
      state.transparentPatched = true;
    }
    const opacity = state.baseOpacity * (1 - state.cutFactor * (1 - CUT_OPACITY));
    forEachMaterial(mesh, (mat) => {
      mat.opacity = opacity;
    });

    // Dark architectural cross-section cap riding the cut top.
    const box = state.aabb;
    if (state.cutFactor > CAP_SHOW_THRESHOLD && box) {
      const cap = acquireCap(state);
      const parent = mesh.parent;
      if (parent && cap.parent !== parent) parent.add(cap);
      const fullHeight = box.max.y - box.min.y;
      const topY = box.min.y + fullHeight * scaleRatio;
      scratchCapPos.set(
        (box.min.x + box.max.x) * 0.5,
        topY + CAP_LIFT + CAP_THICKNESS * 0.5,
        (box.min.z + box.max.z) * 0.5
      );
      if (parent) parent.worldToLocal(scratchCapPos);
      cap.position.copy(scratchCapPos);
      cap.scale.set(
        box.max.x - box.min.x + CAP_OVERHANG,
        CAP_THICKNESS,
        box.max.z - box.min.z + CAP_OVERHANG
      );
      cap.visible = true;
    } else if (state.cap) {
      state.cap.visible = false;
    }
  }

  function update(
    camera: THREE.OrthographicCamera,
    operators: SimOperator[],
    walls: THREE.Mesh[],
    dt: number
  ): void {
    const step = Math.min(Math.max(dt, 0), MAX_DT);

    // Camera ray direction (toward the camera). The rig is orthographic from
    // (+1,+1,+1); derive the vertical slope from the actual camera so the
    // height test stays correct, with a safe fallback to the canonical diag.
    camera.getWorldDirection(scratchForward);
    let rx = -scratchForward.x;
    let ry = -scratchForward.y;
    let rz = -scratchForward.z;
    if (rx <= 1e-4 || rz <= 1e-4) {
      rx = 1;
      ry = 1;
      rz = 1;
    }
    const slope = ry / (rx + rz);

    // Living ground operators only (KIA and rooftop ops never trigger cuts).
    groundOps.length = 0;
    for (const op of operators) {
      if (op.healthState !== 'KIA' && op.elevation === 0) groundOps.push(op);
    }

    // Prune tracked walls that vanished from the architecture (map rebuild):
    // detach their caps back into the pool so nothing leaks.
    activeWallSet.clear();
    for (const wall of walls) activeWallSet.add(wall);
    for (const [mesh, state] of tracked) {
      if (!activeWallSet.has(mesh)) {
        releaseCap(state);
        delete mesh.userData[UD_KEY];
        tracked.delete(mesh);
      }
    }

    for (const mesh of walls) {
      let state = tracked.get(mesh);
      if (!state) {
        // Never seen before and currently invisible: nothing to do.
        if (!mesh.visible) continue;
        state = getState(mesh);
      }

      // Refresh the cached world AABB only while the wall stands at full
      // height; during a cut the cached FULL-height box is authoritative
      // (stable occlusion test + hysteresis, no per-frame box recomputation).
      if (state.cutFactor === 0 || !state.aabb) {
        if (!state.aabb) state.aabb = new THREE.Box3();
        state.aabb.setFromObject(mesh);
      }

      // Invisible walls are ignored as occluders but still ease back to full.
      let occludes = false;
      if (mesh.visible && groundOps.length > 0 && state.aabb) {
        for (const op of groundOps) {
          if (wallOccludesOperator(state.aabb, op, slope)) {
            occludes = true;
            break;
          }
        }
      }

      // Smooth exponential approach toward the target cut factor.
      const target = occludes ? 1 : 0;
      const rate = target > state.cutFactor ? CUT_IN_RATE : CUT_OUT_RATE;
      state.cutFactor += (target - state.cutFactor) * (1 - Math.exp(-rate * step));
      if (Math.abs(target - state.cutFactor) < 0.001) state.cutFactor = target;

      applyCut(mesh, state);
    }
  }

  function reset(): void {
    for (const [mesh, state] of tracked) {
      state.cutFactor = 0;
      mesh.scale.y = state.originalScaleY;
      forEachMaterial(mesh, (mat) => {
        mat.opacity = state.baseOpacity;
      });
      if (state.cap) state.cap.visible = false;
    }
    for (const cap of capPool) cap.visible = false;
  }

  return { update, reset };
}

import * as THREE from 'three';
import type { SimOperator, SimState } from '../sim/types';

// ============================================================================
// CYCLE 1 FROZEN RENDER CONTRACTS (Camera, FoW, Architecture, Cutaway)
// ============================================================================

export interface CameraRigAPI {
  camera: THREE.OrthographicCamera;
  /** Damped tactical follow-cam + zoom/shake integration. aimDir is a normalized 2D vector. */
  update(
    dt: number,
    activeOpPos: THREE.Vector3 | null,
    aimDir: THREE.Vector2,
    captainHopPulse: boolean
  ): void;
  pan(dx: number, dz: number): void;
  zoom(delta: number): void;
  snapToActive(): void;
  screenToWorld(ndcX: number, ndcY: number, elevationY: number): THREE.Vector3;
  isFollowLocked(): boolean;
  /** Extra helpers used by TacticalScene/main integration. */
  setAspect(aspect: number): void;
  focusOn(x: number, z: number, instant?: boolean): void;
  setActiveOperatorPosition(x: number, z: number): void;
  triggerShake(amount: number): void;
  triggerHitstop(durationSec: number): void;
  isHitstopped(dt: number): boolean;
  getShakeOffset(): THREE.Vector3;
  syncTransform(): void;
  readonly cameraTarget: THREE.Vector3;
}

export interface FogOfWarAPI {
  maskTexture: THREE.Texture;
  /** worldBounds = (minX, minZ, sizeX, sizeZ) */
  worldBounds: THREE.Vector4;
  updateFromSim(
    state: SimState,
    renderer: THREE.WebGLRenderer,
    isrCircle?: { x: number; z: number; r: number }
  ): void;
  isWorldPointVisible(x: number, z: number): boolean;
  injectIntoMaterial(mat: THREE.MeshStandardMaterial): void;
}

export interface ArchitectureAPI {
  group: THREE.Group;
  rebuildMap(state: SimState): void;
  markTileDirty(tx: number, tz: number, state: SimState): void;
  getWallMeshes(): THREE.Mesh[];
  dispose(): void;
}

export interface CutawayAPI {
  update(
    camera: THREE.OrthographicCamera,
    operators: SimOperator[],
    walls: THREE.Mesh[],
    dt: number
  ): void;
  reset(): void;
}

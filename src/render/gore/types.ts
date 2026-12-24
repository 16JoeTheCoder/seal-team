import * as THREE from 'three';
import type { AudioEvent, GoreEvent, GoreMode, SimState } from '../../sim/types';

// ============================================================================
// CYCLE 6 FROZEN GORE POOL & OCCLUDED AUDIO CONTRACTS
// ============================================================================

export interface ArterialSprayAPI {
  group: THREE.Group;
  emit(ev: GoreEvent): void;
  emitTracer(x: number, y: number, z: number, dx: number, dy: number, dz: number, color?: number): void;
  update(dt: number): void;
  reset(): void;
  dispose(): void;
}

export interface BloodDecalsAPI {
  group: THREE.Group;
  emit(ev: GoreEvent): void;
  spawnPool(x: number, z: number, radius: number, y?: number): void;
  spawnWallSplatter(x: number, y: number, z: number, nx: number, nz: number, size: number): void;
  spawnCrater(x: number, z: number, radius: number, y?: number): void;
  update(dt: number): void;
  reset(): void;
  dispose(): void;
  getPoolCount(): number;
}

export interface GibsAndTrailsAPI {
  group: THREE.Group;
  emit(ev: GoreEvent): void;
  spawnCorpse(ev: GoreEvent): void;
  spawnShellCasing(x: number, y: number, z: number, yaw: number): void;
  addBootprint(x: number, z: number, yaw: number, y?: number): void;
  addDragSmear(x0: number, z0: number, x1: number, z1: number, width: number, y?: number): void;
  update(dt: number, state?: SimState): void;
  reset(): void;
  dispose(): void;
  getGibCount(): number;
  getBootprintCount(): number;
}

export interface GoreMasterStats {
  pools: number;
  sprays: number;
  gibs: number;
  bootprints: number;
  activeParticles: number;
}

export interface GoreMasterAPI {
  group: THREE.Group;
  arterial: ArterialSprayAPI;
  decals: BloodDecalsAPI;
  gibs: GibsAndTrailsAPI;
  consumeEvents(events: GoreEvent[], state?: SimState): void;
  update(dt: number, state?: SimState): void;
  reset(): void;
  setMode(mode: GoreMode): void;
  getStats(): GoreMasterStats;
  dispose(): void;
}

export interface OccludedAudioAPI {
  unlock(): void;
  setMuted(muted: boolean): void;
  isMuted(): boolean;
  setWallOcclusion(x0: number, z0: number, x1: number, z1: number, blocked: boolean): void;
  consumeEvents(events: AudioEvent[], listener?: { x: number; z: number }, state?: SimState): void;
  update(dt: number, state?: SimState): void;
  dispose(): void;
}

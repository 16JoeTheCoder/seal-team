import * as THREE from 'three';
import type { EnemyArchetype, HealthState, Role, WeaponId } from '../../sim/types';

// ============================================================================
// CYCLE 3 FROZEN HIGH-DETAIL UNIT / WEAPON / ANIMATION CONTRACTS
// ============================================================================

export type OpticMode = 'OFF' | 'NVG_GREEN' | 'NVG_WHITE' | 'FLIR_THERMAL';

export type WeaponVisualId =
  | 'M4_SD'
  | 'SHOTGUN_12G'
  | 'MK11_DMR'
  | 'PISTOL_SD'
  | 'AK47'
  | 'RPK'
  | 'RPG7'
  | 'DSHK';

export interface RigParts {
  pelvis: THREE.Object3D;
  torso: THREE.Object3D;
  head: THREE.Object3D;
  upperArmL: THREE.Object3D;
  lowerArmL: THREE.Object3D;
  upperArmR: THREE.Object3D;
  lowerArmR: THREE.Object3D;
  upperLegL: THREE.Object3D;
  lowerLegL: THREE.Object3D;
  upperLegR: THREE.Object3D;
  lowerLegR: THREE.Object3D;
  weaponMount: THREE.Object3D;
  muzzlePoint: THREE.Object3D;
  helmetMesh: THREE.Object3D;
  nvgMount: THREE.Object3D;
  strobeLight: THREE.Object3D;
}

export interface UnitAnimInput {
  /** Locomotion cycle phase in radians/units (use sim stridePhase or own accumulation). */
  stridePhase: number;
  /** 0..1 movement intensity. */
  moveIntensity: number;
  /** Normalized aim yaw relative to body (-PI..PI). */
  aimYaw: number;
  /** 0..1 recoil kick decay. */
  recoil: number;
  healthState: HealthState;
  pinned: boolean;
  legWounded: boolean;
  armWounded: boolean;
  lungTrauma: boolean;
  dragging: boolean;
  draggingBody: boolean;
  medicKneel: boolean;
  reloadProgress: number;
  jamClearProgress: number;
  mounted: boolean;
  nvgMode: OpticMode;
  time: number;
}

export interface UnitRig {
  root: THREE.Group;
  body: THREE.Group;
  parts: RigParts;
  weapon: THREE.Group;
  muzzleFlash: THREE.Mesh;
  laserLine: THREE.Line;
  laserMat: THREE.LineBasicMaterial;
  isOperator: boolean;
  /** Optional internal animation accumulator state. */
  animState?: { phase: number; recoil: number; nvgFlip: number };
  setWeapon(weaponId: WeaponId): void;
  setNvgMode(mode: OpticMode): void;
  dispose?(): void;
}

export type OperatorRigFactory = (
  role: Role,
  weaponId: WeaponId,
  isCoopAlly?: boolean
) => UnitRig;

export type InsurgentRigFactory = (
  archetype: EnemyArchetype,
  weaponId: WeaponId,
  isHvt?: boolean
) => UnitRig;

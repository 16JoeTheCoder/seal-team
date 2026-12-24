import * as THREE from 'three';
import type { CoverProp, DoorState, Elevation, SimState } from '../../sim/types';
import type { FogOfWarAPI } from '../contracts';
import type { TextureRegistry } from '../textures/types';

// ============================================================================
// CYCLE 4 FROZEN HERO PROP / VEHICLE / DESTRUCTION / INTERACT PROMPT CONTRACTS
// ============================================================================

export type FurnitureKind = 'DESK' | 'RUG' | 'WEAPON_RACK' | 'GENERATOR';

export interface PropFactoryAPI {
  createBazaarStall(registry: TextureRegistry, fow: FogOfWarAPI): THREE.Group;
  createAmmoCrate(registry: TextureRegistry, fow: FogOfWarAPI): THREE.Group;
  createSandbagWall(registry: TextureRegistry, fow: FogOfWarAPI): THREE.Group;
  createJerseyBarrier(registry: TextureRegistry, fow: FogOfWarAPI): THREE.Group;
  createCompoundFurniture(
    kind: FurnitureKind,
    registry: TextureRegistry,
    fow: FogOfWarAPI
  ): THREE.Group;
}

export interface RooftopInteractableFactoryAPI {
  createRooftopAC(registry: TextureRegistry, fow: FogOfWarAPI): THREE.Group;
  createSatelliteDish(registry: TextureRegistry, fow: FogOfWarAPI): THREE.Group;
  createWaterTank(registry: TextureRegistry, fow: FogOfWarAPI): THREE.Group;
  createBreakerBox(active: boolean, registry: TextureRegistry, fow: FogOfWarAPI): THREE.Group;
  createRollupShutter(
    active: boolean,
    orientation: 'NS' | 'EW',
    registry: TextureRegistry,
    fow: FogOfWarAPI
  ): THREE.Group;
  createRoofLadder(registry: TextureRegistry, fow: FogOfWarAPI): THREE.Group;
  createDShK(registry: TextureRegistry, fow: FogOfWarAPI): THREE.Group;
  createEWJammer(registry: TextureRegistry, fow: FogOfWarAPI): THREE.Group;
  createChemlight(colorHex: number, registry: TextureRegistry, fow: FogOfWarAPI): THREE.Group;
}

export interface VehicleVisualAPI {
  createTechnical(registry: TextureRegistry, fow: FogOfWarAPI): THREE.Group;
  createParkedSedan(registry: TextureRegistry, fow: FogOfWarAPI): THREE.Group;
  createBlackHawk(registry: TextureRegistry, fow: FogOfWarAPI): THREE.Group;
  updateTechnical(group: THREE.Group, yaw: number, burning: boolean, dt: number): void;
  updateBlackHawk(
    group: THREE.Group,
    x: number,
    y: number,
    z: number,
    rotorSpeed: number,
    dt: number
  ): void;
  dispose(group: THREE.Group): void;
}

export interface DestructionSwapperAPI {
  group: THREE.Group;
  registerCover(id: string, kind: CoverProp['kind'], obj: THREE.Object3D): void;
  swapCoverStage(id: string, stage: CoverProp['stage'] | 'DESTROYED', destroyed: boolean): void;
  renderBreachWall(
    tx: number,
    tz: number,
    material: 'REINFORCED' | 'MUD_BRICK' | 'WOOD_SHEET'
  ): void;
  setDoorState(id: string, state: DoorState['state']): void;
  registerDoor(id: string, obj: THREE.Object3D, baseYaw?: number): void;
  spawnDebrisBurst(
    x: number,
    y: number,
    z: number,
    material?: 'CONCRETE' | 'WOOD' | 'GLASS' | 'METAL',
    count?: number
  ): void;
  update(dt: number): void;
  reset(state?: SimState): void;
  dispose(): void;
  getDebrisInstanceCount(): number;
}

export interface PromptTarget {
  id: string;
  label: string;
  x: number;
  y: number;
  z: number;
  radius: number;
}

export interface InteractPromptAPI {
  group: THREE.Group;
  setTargets(targets: PromptTarget[]): void;
  update(
    camera: THREE.OrthographicCamera,
    activeOp: { x: number; z: number; elevation: Elevation } | null,
    dt: number
  ): void;
  getActivePrompt(): string | null;
  dispose(): void;
}

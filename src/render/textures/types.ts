import * as THREE from 'three';
import type { SimState } from '../../sim/types';
import type { FogOfWarAPI } from '../contracts';

// ============================================================================
// CYCLE 2 FROZEN PBR TEXTURE & STREET DRESSING CONTRACTS
// ============================================================================

export interface PBRMaterialSet {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
}

export type TextureKey =
  | 'stucco_wall'
  | 'mud_brick'
  | 'reinforced_concrete'
  | 'asphalt_cracked'
  | 'desert_sand'
  | 'courtyard_stone'
  | 'corrugated_roof'
  | 'wood_plank'
  | 'burlap_sandbag'
  | 'bazaar_cloth';

export type TextureRegistry = Record<TextureKey, PBRMaterialSet>;

export interface StreetDressingAPI {
  group: THREE.Group;
  build(state: SimState, registry: TextureRegistry, fow: FogOfWarAPI): void;
  dispose(): void;
}

export interface AlleyClutterAPI {
  group: THREE.Group;
  build(state: SimState, registry: TextureRegistry, fow: FogOfWarAPI): void;
  dispose(): void;
}

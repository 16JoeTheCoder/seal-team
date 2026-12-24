import type { TextureRegistry } from './types';
import { createMasonryPbr } from './masonryPbr';
import { createGroundPbr } from './groundPbr';
import { createPropPbr } from './propPbr';

export type { PBRMaterialSet, TextureKey, TextureRegistry, StreetDressingAPI, AlleyClutterAPI } from './types';

/** Builds the complete 1024×1024 procedural PBR library (albedo + Sobel normal + roughness). */
export function createTextureRegistry(): TextureRegistry {
  return {
    ...createMasonryPbr(),
    ...createGroundPbr(),
    ...createPropPbr(),
  };
}

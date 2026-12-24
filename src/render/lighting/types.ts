import * as THREE from 'three';
import type { SimState } from '../../sim/types';
import type { OpticMode } from '../units/types';

export type { OpticMode };

// ============================================================================
// CYCLE 5 FROZEN LIGHTING / POST / NVG / VOLUMETRICS CONTRACTS
// ============================================================================

export interface PostPipelineAPI {
  composer: unknown;
  render(): void;
  setSize(width: number, height: number): void;
  setVignetteDarkness(value: number): void;
  setBloomIntensity(value: number): void;
  setNoiseOpacity(value: number): void;
  setQualityFallback?(fallback: boolean): void;
  dispose(): void;
}

export interface NVGSystemAPI {
  mode: OpticMode;
  setMode(mode: OpticMode, renderer?: THREE.WebGLRenderer): void;
  cycleMode(): OpticMode;
  applyToScene(scene: THREE.Scene, sun: THREE.DirectionalLight, hemi: THREE.HemisphereLight, mapLights: { light: THREE.PointLight; baseIntensity: number }[], isNight: boolean): void;
  update(dt: number, state: SimState | null, renderer: THREE.WebGLRenderer): void;
}

export interface VolumetricsAPI {
  group: THREE.Group;
  update(dt: number, state: SimState | null, clockTime: number): void;
  spawnBurst(kind: 'JDAM' | 'AC130' | 'MORTAR' | 'ROTOR' | 'DUST' | 'SMOKE' | 'FIRE', x: number, y: number, z: number, radius?: number): void;
  dispose(): void;
}

export interface DynamicLightsAPI {
  group: THREE.Group;
  update(dt: number, state: SimState | null, clockTime: number, nvgMode: OpticMode, isNight: boolean): void;
  flash(x: number, y: number, z: number, color: number, intensity: number, ttl: number): void;
  dispose(): void;
}

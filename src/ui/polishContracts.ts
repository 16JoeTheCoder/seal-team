import * as THREE from 'three';
import type { FogOfWarAPI } from '../render/contracts';
import type { TextureRegistry } from '../render/textures/types';
import type { GameMode, OperatorProfile, SimState } from '../sim/types';

// ============================================================================
// CYCLE 7 FROZEN POLISH CONTRACTS (Vignettes, 3D Portrait, HUD, Perf Audit)
// ============================================================================

export interface MapVignettesAPI {
  group: THREE.Group;
  build(mode: GameMode, state: SimState): void;
  dispose(): void;
}

export interface PortraitPreviewAPI {
  canvas: HTMLCanvasElement;
  /** Renders the inspected barracks operator (or memorialized KIA) with live idle breathing. */
  setOperator(profile: OperatorProfile | null, isKia?: boolean): void;
  /** Drive idle animation + render one frame (call from RAF or Barracks UI loop). */
  update(dt: number): void;
  resize(width: number, height: number): void;
  dispose(): void;
}

export interface HudPolishInfo {
  followLocked: boolean;
  opticMode: string;
  replayActive?: boolean;
  replaySlowMo?: boolean;
  replayPaused?: boolean;
}

export interface HudPolishAPI {
  root: HTMLElement;
  attach(container: HTMLElement): void;
  update(state: SimState, localPlayerId: string, info: HudPolishInfo): void;
  dispose(): void;
}

export interface PerfTelemetry {
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  fps: number;
}

export interface PerfAuditAPI {
  update(dt: number): void;
  getTelemetry(): PerfTelemetry;
  /** Merge static vignette child meshes where possible to reduce draw calls. */
  mergeStaticVignettes(group: THREE.Object3D): void;
  /** Clamp the directional shadow camera around the given focus target. */
  clampShadowFrustum(
    light: THREE.DirectionalLight,
    target: THREE.Vector3,
    halfExtent?: number
  ): void;
  /** Count / clean leaked GPU resources. Returns remaining resources. */
  auditDispose(root: THREE.Object3D, renderer?: THREE.WebGLRenderer): { geometries: number; textures: number };
  installTelemetryHook(): void;
  dispose(): void;
}

export type MapVignettesFactory = (
  registry: TextureRegistry,
  fow: FogOfWarAPI
) => MapVignettesAPI;

export type PortraitPreviewFactory = () => PortraitPreviewAPI;
export type HudPolishFactory = () => HudPolishAPI;
export type PerfAuditFactory = (
  renderer: THREE.WebGLRenderer,
  scene?: THREE.Scene
) => PerfAuditAPI;

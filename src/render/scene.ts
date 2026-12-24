import * as THREE from 'three';
import {
  BlendFunction,
  BloomEffect,
  EffectComposer,
  EffectPass,
  NoiseEffect,
  RenderPass,
  ToneMappingEffect,
  ToneMappingMode,
  VignetteEffect,
} from 'postprocessing';
import { GORE_POOL_CAPS, MAP_SIZE, ROOF_HEIGHT, TILE_SIZE } from '../sim/config';
import { getTile, getWallMaterial, idx as tileIdx, tileToWorld, worldToTile } from '../sim/maps';
import { raycastLOS } from '../sim/nav';
import type {
  Elevation,
  EnemyArchetype,
  GoreMode,
  Role,
  SimEnemy,
  SimOperator,
  SimState,
  WeaponId,
} from '../sim/types';
import { createArchitecture } from './architecture';
import { createCameraRig } from './camera';
import type {
  ArchitectureAPI,
  CameraRigAPI,
  CutawayAPI,
  FogOfWarAPI,
} from './contracts';
import { createCutaway } from './cutaway';
import {
  createDynamicLights,
  createNVGSystem,
  createPostPipeline,
  createVolumetrics,
} from './lighting';
import type {
  DynamicLightsAPI,
  NVGSystemAPI,
  PostPipelineAPI,
  VolumetricsAPI,
} from './lighting/types';
import {
  createDestructionSwapper,
  createInteractPrompts,
  createPropFactory,
  createRooftopFactory,
  createVehicleVisual,
} from './props';
import type {
  DestructionSwapperAPI,
  InteractPromptAPI,
  PromptTarget,
  PropFactoryAPI,
  RooftopInteractableFactoryAPI,
  VehicleVisualAPI,
} from './props/types';
import { createAlleyClutter } from './environment/alleyClutter';
import { createMapVignettes } from './environment/mapVignettes';
import { createStreetGrounding } from './environment/streetGrounding';
import {
  flattenStaticGroup,
  limitShadowCasters,
  mergeSameMaterialBatch,
  optimizeHierarchy,
} from './batchOptimizer';
import { createPerfAudit } from './perfAudit';
import type { MapVignettesAPI, PerfAuditAPI } from '../ui/polishContracts';
import { createFogOfWar } from './fogOfWar';
import { GoreEngine, type GoreStats } from './gore';
import { createGoreMaster } from './gore/index';
import type { GoreMasterAPI } from './gore/types';
import { createOccludedFoley } from '../audio/occludedFoley';
import { createProceduralTextures, type ProceduralTextures } from './textures';
import { createTextureRegistry } from './textures/index';
import type {
  AlleyClutterAPI,
  StreetDressingAPI,
  TextureRegistry,
} from './textures/types';
import {
  createHostageRig,
  createInsurgentRig,
  createOperatorRig,
  updateUnitAnimation,
  type OpticMode,
  type UnitAnimInput,
  type UnitRig,
} from './units';

const ISO_DIR = new THREE.Vector3(1, 1, 1).normalize();
const CAM_DIST = 58;
const WALL_HEIGHT = ROOF_HEIGHT;
const A10_STRAFE_LEN_HALF = 11;
const AC130_105_RING = 7.4;

interface WallColumn {
  tx: number;
  tz: number;
  idx: number;
  x: number;
  z: number;
  mesh: THREE.Mesh;
  rubbleGroup: THREE.Group;
  mat: THREE.MeshStandardMaterial;
  cutFactor: number;
  hasRoof: boolean;
  collapsed: boolean;
}

interface CharacterRig {
  root: THREE.Group;
  body: THREE.Group;
  leftLeg: THREE.Mesh;
  rightLeg: THREE.Mesh;
  leftArm: THREE.Mesh;
  rightArm: THREE.Mesh;
  weapon: THREE.Group;
  laserLine: THREE.Line;
  laserMat: THREE.LineBasicMaterial;
  muzzleFlash: THREE.Mesh;
  chevron?: THREE.Mesh;
  selectRing?: THREE.Mesh;
  supRing?: THREE.Mesh;
  unitRig: UnitRig;
  animClock: number;
  lastOpticMode?: OpticMode;
}

interface ShellCasing {
  active: boolean;
  settled: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  floorY: number;
}

interface FlashLightSlot {
  light: THREE.PointLight;
  ttl: number;
  maxTtl: number;
  baseIntensity: number;
}

export interface PickResult {
  x: number;
  y: number;
  z: number;
  elevation: Elevation;
  tx: number;
  tz: number;
}

// ============================================================================
// Tactical 2.5D Isometric Renderer
// ============================================================================

export class TacticalScene {
  public readonly container: HTMLElement;
  public readonly renderer: THREE.WebGLRenderer;
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.OrthographicCamera;
  public readonly cameraRig: CameraRigAPI;
  public readonly fow: FogOfWarAPI;
  public readonly arch: ArchitectureAPI;
  public readonly cutaway: CutawayAPI;
  public readonly gore: GoreEngine;

  private postPipeline: PostPipelineAPI;
  private nvgSystem: NVGSystemAPI;
  private volumetrics: VolumetricsAPI;
  private dynamicLights: DynamicLightsAPI;
  private opticMode: OpticMode = 'OFF';
  private perfAudit: PerfAuditAPI;
  private mapVignettes: MapVignettesAPI;
  private textures: ProceduralTextures;
  private pbrRegistry: TextureRegistry;
  private streetDressing: StreetDressingAPI;
  private alleyClutter: AlleyClutterAPI;
  private propFactory: PropFactoryAPI;
  private rooftopFactory: RooftopInteractableFactoryAPI;
  private vehicleVisual: VehicleVisualAPI;
  private destruction: DestructionSwapperAPI;
  private prompts: InteractPromptAPI;
  private previousCoverDestroyed = new Set<string>();
  private decorativeJammer: THREE.Object3D | null = null;
  private chemLightMeshes: Map<string, THREE.Group> = new Map();
  private ewJammerMeshes: Map<string, THREE.Group> = new Map();
  private hostageMeshes: Map<string, THREE.Group> = new Map();
  private isrDroneVisual: THREE.Group | null = null;
  private ac130Visual: THREE.Group | null = null;
  private promptTargets: PromptTarget[] = [];
  public readonly goreMaster: GoreMasterAPI;
  public readonly occludedFoley = createOccludedFoley();

  // Lighting
  private sunLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private mapLights: { id: string; light: THREE.PointLight; bulb: THREE.Mesh; baseIntensity: number }[] = [];
  private flareLights: THREE.PointLight[] = [];
  private flashPool: FlashLightSlot[] = [];
  private flashCursor = 0;

  // Groups
  private mapGroup = new THREE.Group();
  private entityGroup = new THREE.Group();
  private overlayGroup = new THREE.Group();
  private fxGroup = new THREE.Group();

  // Dynamic map references
  private wallColumns: WallColumn[] = [];
  private doorMeshes = new Map<string, { mesh: THREE.Mesh; baseYaw: number }>();
  private coverMeshes = new Map<string, THREE.Object3D>();
  private ladderMeshes = new Map<string, THREE.Object3D>();
  private interactableMeshes = new Map<string, THREE.Object3D>();
  private hazardMeshes = new Map<string, THREE.Group>();
  private technicalMeshes = new Map<string, THREE.Group>();
  private intelBeacon: THREE.Object3D | null = null;
  private lzRing: THREE.Mesh | null = null;
  private dustMotes: THREE.Points | null = null;

  // Entity rigs
  private opRigs = new Map<string, CharacterRig>();
  private enemyRigs = new Map<string, CharacterRig>();

  // Overlays
  private losConeMesh: THREE.Mesh;
  private losConeGeom: THREE.BufferGeometry;
  private losConeMat: THREE.MeshBasicMaterial;
  private pathLinesGroup = new THREE.Group();
  private tracerLinesGroup = new THREE.Group();
  private smokeGroup = new THREE.Group();
  private explosionGroup = new THREE.Group();
  private ringGroup = new THREE.Group();
  private pingGroup = new THREE.Group();
  private claymoreGroup = new THREE.Group();
  private dynamicFxGroup = new THREE.Group();
  private ringInstanced: THREE.InstancedMesh;
  private tracerSegments: THREE.LineSegments;
  private tracerGeom: THREE.BufferGeometry;
  private tracerPositions = new Float32Array(96 * 6);
  private tracerColors = new Float32Array(96 * 6);

  // Pooled brass shell casings
  private casingMesh: THREE.InstancedMesh;
  private casings: ShellCasing[] = [];
  private casingCursor = 0;
  private dummy = new THREE.Object3D();

  // Camera + FoW state (locked true isometric — ZERO rotation)
  private captainHopPulse = false;
  private reportedRubble = new Set<number>();
  private lastAimDir = new THREE.Vector2(0, 1);
  private lastActiveOpPos = new THREE.Vector3();

  // Mode / NVG / Damage Vignette
  private isNight = false;
  private nvgEnabled = false;
  private crimsonOverlayEl: HTMLElement | null = null;
  private nvgOverlayEl: HTMLElement | null = null;
  private prng = 771199;
  private clockTime = 0;

  constructor(container: HTMLElement) {
    this.container = container;
    const width = Math.max(320, container.clientWidth || window.innerWidth);
    const height = Math.max(240, container.clientHeight || window.innerHeight);

    this.renderer = new THREE.WebGLRenderer({
      antialias: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: true,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.NoToneMapping;

    container.innerHTML = '';
    container.appendChild(this.renderer.domElement);

    // Subtle full-screen NVG phosphor + crimson bleed overlays
    this.nvgOverlayEl = document.createElement('div');
    this.nvgOverlayEl.className = 'nvg-screen-overlay';
    container.appendChild(this.nvgOverlayEl);

    this.crimsonOverlayEl = document.createElement('div');
    this.crimsonOverlayEl.className = 'crimson-screen-overlay';
    container.appendChild(this.crimsonOverlayEl);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x282119);
    this.scene.fog = new THREE.FogExp2(0xd8bc92, 0.0045);

    const aspect = width / height;
    this.cameraRig = createCameraRig(aspect);
    this.camera = this.cameraRig.camera;
    this.fow = createFogOfWar(MAP_SIZE * TILE_SIZE);
    this.cutaway = createCutaway();
    this.syncCameraTransform();
    void this.occludedFoley;

    // Lighting
    this.hemiLight = new THREE.HemisphereLight(0xa8c8e8, 0xb88b58, 0.72);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff1d6, 2.55);
    this.sunLight.position.set(52, 62, 42);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 160;
    this.sunLight.shadow.camera.left = -42;
    this.sunLight.shadow.camera.right = 42;
    this.sunLight.shadow.camera.top = 42;
    this.sunLight.shadow.camera.bottom = -42;
    this.sunLight.shadow.normalBias = 0.035;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.target.position.set(30, 0, 30);
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    // Pooled dynamic muzzle/explosion lights
    for (let i = 0; i < 6; i++) {
      const pl = new THREE.PointLight(0xffb454, 0, 12);
      pl.position.set(0, -50, 0);
      this.scene.add(pl);
      this.flashPool.push({ light: pl, ttl: 0, maxTtl: 0.1, baseIntensity: 0 });
    }

    // Procedural PBR textures + 1024px PBR library + street dressing + Gore engine
    this.textures = createProceduralTextures();
    this.pbrRegistry = createTextureRegistry();
    // Upgrade legacy 256px surfaces in-place with the 1024px Cycle-2 PBR library
    this.textures.stuccoWall.map = this.pbrRegistry.stucco_wall.map;
    this.textures.stuccoWall.roughnessMap = this.pbrRegistry.stucco_wall.roughnessMap;
    this.textures.asphalt.map = this.pbrRegistry.asphalt_cracked.map;
    this.textures.asphalt.roughnessMap = this.pbrRegistry.asphalt_cracked.roughnessMap;
    this.textures.courtyard.map = this.pbrRegistry.courtyard_stone.map;
    this.textures.courtyard.roughnessMap = this.pbrRegistry.courtyard_stone.roughnessMap;
    this.textures.corrugatedRoof.map = this.pbrRegistry.corrugated_roof.map;
    this.textures.corrugatedRoof.roughnessMap = this.pbrRegistry.corrugated_roof.roughnessMap;
    this.textures.sandbag.map = this.pbrRegistry.burlap_sandbag.map;
    this.textures.sandbag.roughnessMap = this.pbrRegistry.burlap_sandbag.roughnessMap;
    this.textures.woodCrate.map = this.pbrRegistry.wood_plank.map;
    this.textures.woodCrate.roughnessMap = this.pbrRegistry.wood_plank.roughnessMap;
    this.streetDressing = createStreetGrounding();
    this.alleyClutter = createAlleyClutter();
    this.scene.add(this.streetDressing.group, this.alleyClutter.group);
    this.arch = createArchitecture(this.textures, this.fow);
    this.scene.add(this.arch.group);
    this.propFactory = createPropFactory(this.pbrRegistry, this.fow);
    this.rooftopFactory = createRooftopFactory(this.pbrRegistry, this.fow);
    this.vehicleVisual = createVehicleVisual(this.pbrRegistry, this.fow);
    this.destruction = createDestructionSwapper(this.pbrRegistry, this.fow);
    this.prompts = createInteractPrompts();
    this.scene.add(this.destruction.group);
    this.scene.add(this.prompts.group);
    this.scene.add(this.mapGroup);
    this.scene.add(this.entityGroup);
    this.scene.add(this.overlayGroup);
    this.scene.add(this.fxGroup);
    this.overlayGroup.add(this.pathLinesGroup);
    this.overlayGroup.add(this.ringGroup);
    this.overlayGroup.add(this.pingGroup);
    this.overlayGroup.add(this.claymoreGroup);
    this.fxGroup.add(this.tracerLinesGroup);
    this.fxGroup.add(this.smokeGroup);
    this.fxGroup.add(this.explosionGroup);
    this.fxGroup.add(this.dynamicFxGroup);

    // Cycle 7: instanced acoustic rings + single-line-batch tracers (cuts overlay draw calls)
    const ringGeo = new THREE.RingGeometry(0.82, 1.0, 20);
    ringGeo.rotateX(-Math.PI / 2);
    this.ringInstanced = new THREE.InstancedMesh(
      ringGeo,
      new THREE.MeshBasicMaterial({
        color: 0xff3b2f,
        transparent: true,
        opacity: 0.72,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
      96
    );
    this.ringInstanced.frustumCulled = false;
    this.ringInstanced.count = 0;
    this.overlayGroup.add(this.ringInstanced);

    this.tracerGeom = new THREE.BufferGeometry();
    this.tracerGeom.setAttribute(
      'position',
      new THREE.BufferAttribute(this.tracerPositions, 3).setUsage(THREE.DynamicDrawUsage)
    );
    this.tracerGeom.setAttribute(
      'color',
      new THREE.BufferAttribute(this.tracerColors, 3).setUsage(THREE.DynamicDrawUsage)
    );
    this.tracerGeom.setDrawRange(0, 0);
    this.tracerSegments = new THREE.LineSegments(
      this.tracerGeom,
      new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.95,
      })
    );
    this.tracerSegments.frustumCulled = false;
    this.fxGroup.add(this.tracerSegments);

    // 2 pooled illumination flare lights
    for (let i = 0; i < 2; i++) {
      const fl = new THREE.PointLight(0xffebb0, 0, 34, 1.3);
      fl.position.set(0, -50, 0);
      this.scene.add(fl);
      this.flareLights.push(fl);
    }

    // Subtle drifting desert dust motes catching sunlight
    const moteCount = 220;
    const motePos = new Float32Array(moteCount * 3);
    for (let i = 0; i < moteCount; i++) {
      motePos[i * 3] = this.rand() * MAP_SIZE * TILE_SIZE;
      motePos[i * 3 + 1] = 0.6 + this.rand() * 5.2;
      motePos[i * 3 + 2] = this.rand() * MAP_SIZE * TILE_SIZE;
    }
    const moteGeo = new THREE.BufferGeometry();
    moteGeo.setAttribute('position', new THREE.BufferAttribute(motePos, 3));
    const moteMat = new THREE.PointsMaterial({
      color: 0xf2d9b0,
      size: 0.14,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
    });
    this.dustMotes = new THREE.Points(moteGeo, moteMat);
    this.scene.add(this.dustMotes);

    this.gore = new GoreEngine(this.scene, this.textures);
    this.goreMaster = createGoreMaster();
    this.scene.add(this.goreMaster.group);

    // Projected 2D LOS vision cone mesh
    this.losConeGeom = new THREE.BufferGeometry();
    this.losConeMat = new THREE.MeshBasicMaterial({
      color: 0xe8b85a,
      transparent: true,
      opacity: 0.14,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.losConeMesh = new THREE.Mesh(this.losConeGeom, this.losConeMat);
    this.losConeMesh.frustumCulled = false;
    this.overlayGroup.add(this.losConeMesh);

    // Pooled instanced brass shell casings
    const casingGeo = new THREE.CylinderGeometry(0.022, 0.022, 0.09, 5);
    casingGeo.rotateZ(Math.PI / 2);
    const casingMat = new THREE.MeshStandardMaterial({
      color: 0xe3b84c,
      roughness: 0.3,
      metalness: 0.85,
    });
    this.casingMesh = new THREE.InstancedMesh(
      casingGeo,
      casingMat,
      GORE_POOL_CAPS.MAX_SHELL_CASINGS
    );
    this.casingMesh.frustumCulled = false;
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < GORE_POOL_CAPS.MAX_SHELL_CASINGS; i++) {
      this.casingMesh.setMatrixAt(i, zero);
      this.casings.push({
        active: false,
        settled: false,
        x: 0,
        y: -50,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        rx: 0,
        ry: 0,
        rz: 0,
        floorY: 0.03,
      });
    }
    this.casingMesh.instanceMatrix.needsUpdate = true;
    this.fxGroup.add(this.casingMesh);

    // Cycle 5: 4096 shadow + N8AOPostPass + selective HDR bloom/ACES grade/SMAA pipeline
    this.sunLight.shadow.mapSize.set(4096, 4096);
    this.postPipeline = createPostPipeline(
      this.renderer,
      this.scene,
      this.camera,
      width,
      height
    );
    try {
      const gl = this.renderer.getContext();
      const dbgExt = gl.getExtension('WEBGL_debug_renderer_info');
      const gpuName = String(
        dbgExt
          ? gl.getParameter((dbgExt as { UNMASKED_RENDERER_WEBGL: number }).UNMASKED_RENDERER_WEBGL)
          : gl.getParameter(gl.RENDERER)
      );
      if (/swiftshader|llvmpipe|software|basic render/i.test(gpuName)) {
        this.postPipeline.setQualityFallback?.(true);
      }
    } catch {
      /* keep default pipeline */
    }
    this.nvgSystem = createNVGSystem();
    this.volumetrics = createVolumetrics();
    this.dynamicLights = createDynamicLights();
    this.scene.add(this.volumetrics.group);
    this.scene.add(this.dynamicLights.group);
    this.mapVignettes = createMapVignettes(this.pbrRegistry, this.fow);
    this.scene.add(this.mapVignettes.group);
    this.perfAudit = createPerfAudit(this.renderer, this.scene);
    this.perfAudit.installTelemetryHook();
    this.perfAudit.clampShadowFrustum(this.sunLight, this.cameraRig.cameraTarget, 32);
  }

  private rand(): number {
    this.prng = (this.prng + 0x6d2b79f5) | 0;
    let t = Math.imul(this.prng ^ (this.prng >>> 15), this.prng | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  public resize(): void {
    const w = Math.max(320, this.container.clientWidth || window.innerWidth);
    const h = Math.max(240, this.container.clientHeight || window.innerHeight);
    this.renderer.setSize(w, h);
    this.postPipeline.setSize(w, h);
    this.updateCameraFrustum();
  }

  private updateCameraFrustum(): void {
    const w = Math.max(320, this.container.clientWidth || window.innerWidth);
    const h = Math.max(240, this.container.clientHeight || window.innerHeight);
    this.cameraRig.setAspect(w / h);
  }

  private syncCameraTransform(): void {
    this.cameraRig.syncTransform();
  }

  public panCamera(screenDx: number, screenDz: number): void {
    this.cameraRig.pan(screenDx, screenDz);
  }

  public focusCameraOn(x: number, z: number, instant = false): void {
    this.cameraRig.setActiveOperatorPosition(x, z);
    this.cameraRig.focusOn(x, z, instant);
  }

  public snapCameraToActive(): void {
    this.cameraRig.snapToActive();
  }

  public zoomBy(delta: number): void {
    this.cameraRig.zoom(delta);
  }

  public triggerShake(amount: number): void {
    this.cameraRig.triggerShake(amount);
  }

  public triggerHitstop(durationSec = 0.045): void {
    this.cameraRig.triggerHitstop(durationSec);
  }

  public setFollowCamLocked(locked: boolean): void {
    if (locked) this.cameraRig.snapToActive();
  }

  public isFollowCamLocked(): boolean {
    return this.cameraRig.isFollowLocked();
  }

  public setNvg(enabled: boolean): void {
    this.setOpticMode(enabled ? 'NVG_GREEN' : 'OFF');
  }

  public isNvgEnabled(): boolean {
    return this.opticMode !== 'OFF';
  }

  public getOpticMode(): OpticMode {
    return this.opticMode;
  }

  public setOpticMode(mode: OpticMode): void {
    this.opticMode = mode;
    this.nvgEnabled = mode !== 'OFF';
    this.nvgSystem.setMode(mode, this.renderer);
    this.applyLightingPreset();
    if (this.nvgOverlayEl) {
      this.nvgOverlayEl.classList.toggle('active', false);
    }
  }

  public cycleOpticMode(): OpticMode {
    const next = this.nvgSystem.cycleMode();
    this.setOpticMode(next);
    return next;
  }

  public setGoreMode(mode: GoreMode): void {
    this.gore.setMode(mode);
    this.goreMaster.setMode(mode);
  }

  public getGoreStats(): GoreStats {
    return this.gore.getStats();
  }

  public getPerfTelemetry() {
    return this.perfAudit.getTelemetry();
  }

  // ==========================================================================
  // Analytical Mathematical Ray-Plane Picking (Zero Brittle Mesh Raycasting)
  // ==========================================================================

  public pickWorld(clientX: number, clientY: number, state: SimState): PickResult {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndcX = ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    const ndcY = -((clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;

    // Exact orthographic ray via locked isometric CameraRig analytical picking
    const roofHit = this.cameraRig.screenToWorld(ndcX, ndcY, ROOF_HEIGHT);
    const rTileCoord = worldToTile(roofHit.x, roofHit.z);
    const rTile = getTile(state.map, rTileCoord.tx, rTileCoord.tz, 1);
    if (rTile === 'ROOF_FLOOR' || rTile === 'ROOF_PARAPET') {
      return {
        x: Math.max(1, Math.min(MAP_SIZE * TILE_SIZE - 1, roofHit.x)),
        y: ROOF_HEIGHT,
        z: Math.max(1, Math.min(MAP_SIZE * TILE_SIZE - 1, roofHit.z)),
        elevation: 1,
        tx: rTileCoord.tx,
        tz: rTileCoord.tz,
      };
    }

    // Ground plane (y = 0)
    const groundHit = this.cameraRig.screenToWorld(ndcX, ndcY, 0);
    const clampedX = Math.max(1, Math.min(MAP_SIZE * TILE_SIZE - 1, groundHit.x));
    const clampedZ = Math.max(1, Math.min(MAP_SIZE * TILE_SIZE - 1, groundHit.z));
    const gTileCoord = worldToTile(clampedX, clampedZ);
    return {
      x: clampedX,
      y: 0,
      z: clampedZ,
      elevation: 0,
      tx: gTileCoord.tx,
      tz: gTileCoord.tz,
    };
  }

  // ==========================================================================
  // Lighting Presets (Day / Night / NVG Green Phosphor)
  // ==========================================================================

  private applyLightingPreset(): void {
    const mode = this.opticMode;
    this.nvgSystem.applyToScene(
      this.scene,
      this.sunLight,
      this.hemiLight,
      this.mapLights.map((l) => ({ light: l.light, baseIntensity: l.baseIntensity })),
      this.isNight
    );
    // Re-assert powered-off/destroyed map fixtures stay dark until breaker/shoot state changes
    for (const l of this.mapLights) l.light.intensity = l.baseIntensity;

    if (mode === 'NVG_GREEN') {
      this.postPipeline.setBloomIntensity(1.05);
      this.postPipeline.setNoiseOpacity(0.14);
      this.losConeMat.color.setHex(0x52ff77);
    } else if (mode === 'NVG_WHITE') {
      this.postPipeline.setBloomIntensity(1.0);
      this.postPipeline.setNoiseOpacity(0.12);
      this.losConeMat.color.setHex(0xd6e6ff);
    } else if (mode === 'FLIR_THERMAL') {
      this.postPipeline.setBloomIntensity(0.9);
      this.postPipeline.setNoiseOpacity(0.16);
      this.losConeMat.color.setHex(0xd8f0ff);
    } else if (this.isNight) {
      this.postPipeline.setBloomIntensity(0.9);
      this.postPipeline.setNoiseOpacity(0.1);
      this.losConeMat.color.setHex(0x7cc8ff);
    } else {
      this.postPipeline.setBloomIntensity(0.72);
      this.postPipeline.setNoiseOpacity(0.06);
      this.losConeMat.color.setHex(0xe8b85a);
    }
  }

  // ==========================================================================
  // Build Map Scene Geometry from SimState
  // ==========================================================================

  public loadMap(state: SimState): void {
    this.isNight = state.mode === 'NIGHT_RAID';
    this.nvgEnabled = false;
    this.opticMode = 'OFF';
    this.nvgSystem.setMode('OFF', this.renderer);
    if (this.nvgOverlayEl) this.nvgOverlayEl.classList.remove('active');

    // Clear previous scene content
    this.clearGroup(this.mapGroup);
    this.clearGroup(this.entityGroup);
    this.clearGroup(this.pathLinesGroup);
    this.clearGroup(this.tracerLinesGroup);
    this.clearGroup(this.smokeGroup);
    this.clearGroup(this.explosionGroup);
    this.clearGroup(this.ringGroup);
    this.clearGroup(this.pingGroup);
    this.clearGroup(this.claymoreGroup);
    this.clearGroup(this.dynamicFxGroup);
    for (const l of this.mapLights) this.scene.remove(l.light);
    this.mapLights = [];
    for (const fl of this.flareLights) fl.intensity = 0;
    this.wallColumns = [];
    this.doorMeshes.clear();
    this.coverMeshes.clear();
    this.ladderMeshes.clear();
    this.interactableMeshes.clear();
    this.hazardMeshes.clear();
    this.technicalMeshes.clear();
    this.opRigs.clear();
    this.enemyRigs.clear();
    this.intelBeacon = null;
    this.lzRing = null;
    this.reportedRubble.clear();
    this.captainHopPulse = false;
    this.previousCoverDestroyed.clear();
    this.chemLightMeshes.clear();
    this.ewJammerMeshes.clear();
    this.hostageMeshes.clear();
    this.isrDroneVisual = null;
    this.ac130Visual = null;
    this.promptTargets = [];
    this.destruction.reset(state);
    this.goreMaster?.reset();
    this.gore.reset();

    const worldSize = MAP_SIZE * TILE_SIZE;

    // 1. Base cracked desert asphalt ground plane
    const groundGeo = new THREE.PlaneGeometry(worldSize + 18, worldSize + 18);
    groundGeo.rotateX(-Math.PI / 2);
    const groundMat = new THREE.MeshStandardMaterial({
      map: this.textures.asphalt.map,
      bumpMap: this.textures.asphalt.bumpMap,
      bumpScale: 0.08,
      roughnessMap: this.textures.asphalt.roughnessMap,
      roughness: 0.92,
      metalness: 0.02,
    });
    this.fow.injectIntoMaterial(groundMat);
    const groundMesh = new THREE.Mesh(groundGeo, groundMat);
    groundMesh.position.set(worldSize / 2, 0, worldSize / 2);
    groundMesh.receiveShadow = true;
    groundMesh.userData.preserveMerge = true;
    this.mapGroup.add(groundMesh);

    // Reusable geometries & materials
    const tileFloorGeo = new THREE.PlaneGeometry(TILE_SIZE, TILE_SIZE);
    tileFloorGeo.rotateX(-Math.PI / 2);
    const floorGroup = new THREE.Group();
    floorGroup.name = 'floor-tiles';
    this.mapGroup.add(floorGroup);
    const courtyardMat = new THREE.MeshStandardMaterial({
      map: this.textures.courtyard.map,
      bumpMap: this.textures.courtyard.bumpMap,
      bumpScale: 0.06,
      roughness: 0.9,
    });
    const interiorMat = new THREE.MeshStandardMaterial({
      map: this.textures.interiorFloor.map,
      bumpMap: this.textures.interiorFloor.bumpMap,
      bumpScale: 0.04,
      roughness: 0.86,
    });
    const roofGeo = new THREE.BoxGeometry(TILE_SIZE + 0.012, 0.24, TILE_SIZE + 0.012);
    const roofMat = new THREE.MeshStandardMaterial({
      map: this.textures.corrugatedRoof.map,
      bumpMap: this.textures.corrugatedRoof.bumpMap,
      bumpScale: 0.09,
      roughness: 0.72,
      metalness: 0.25,
    });
    const parapetGeo = new THREE.BoxGeometry(TILE_SIZE + 0.01, 0.56, TILE_SIZE + 0.01);
    const parapetMat = new THREE.MeshStandardMaterial({
      map: this.textures.stuccoWall.map,
      bumpMap: this.textures.stuccoWall.bumpMap,
      bumpScale: 0.08,
      roughness: 0.9,
      color: 0xd4bb95,
    });
    this.fow.injectIntoMaterial(courtyardMat);
    this.fow.injectIntoMaterial(interiorMat);
    this.fow.injectIntoMaterial(roofMat);
    this.fow.injectIntoMaterial(parapetMat);
    const wallGeo = new THREE.BoxGeometry(TILE_SIZE + 0.012, WALL_HEIGHT, TILE_SIZE + 0.012);
    wallGeo.translate(0, WALL_HEIGHT / 2, 0);

    // 2. Build floor tiles; seamless merged walls, parapets & rooftops are built by ArchitectureAPI
    for (let tz = 0; tz < MAP_SIZE; tz++) {
      for (let tx = 0; tx < MAP_SIZE; tx++) {
        const w = tileToWorld(tx, tz);
        const gTile = getTile(state.map, tx, tz, 0);
        const rTile = getTile(state.map, tx, tz, 1);

        if (gTile === 'COURTYARD') {
          const m = new THREE.Mesh(tileFloorGeo, courtyardMat);
          m.position.set(w.x, 0.01, w.z);
          m.receiveShadow = true;
          floorGroup.add(m);
        } else if (gTile === 'INTERIOR') {
          const m = new THREE.Mesh(tileFloorGeo, interiorMat);
          m.position.set(w.x, 0.012, w.z);
          m.receiveShadow = true;
          floorGroup.add(m);
        } else if (gTile === 'WALL' && false) {
          const isBorder = tx === 0 || tz === 0 || tx === MAP_SIZE - 1 || tz === MAP_SIZE - 1;
          const tileMatKind = getWallMaterial(state.map, tx, tz);
          const isWood = tileMatKind === 'WOOD_SHEET';
          const wallMat = new THREE.MeshStandardMaterial({
            map: isWood ? this.textures.woodCrate.map : this.textures.stuccoWall.map,
            bumpMap: isWood ? this.textures.woodCrate.bumpMap : this.textures.stuccoWall.bumpMap,
            bumpScale: 0.1,
            roughness: isWood ? 0.85 : 0.91,
            transparent: !isBorder,
            opacity: 1,
            color: isWood
              ? 0x997046
              : tileMatKind === 'REINFORCED'
                ? 0xb8a384
                : (tx + tz) % 3 === 0
                  ? 0xd2b890
                  : 0xc6a87d,
          });
          const mesh = new THREE.Mesh(wallGeo, wallMat);
          mesh.position.set(w.x, 0, w.z);
          if (isWood) mesh.scale.set(0.95, 0.85, 0.95);
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          this.mapGroup.add(mesh);

          if (!isBorder) {
            // Pre-built jagged rubble + rusted rebar stub group revealed on wall collapse!
            const rubbleGroup = new THREE.Group();
            rubbleGroup.position.set(w.x, 0, w.z);
            rubbleGroup.visible = false;
            const rubMat = new THREE.MeshStandardMaterial({
              color: isWood ? 0x6b4728 : 0x9c8868,
              roughness: 0.95,
            });
            const rebarMat = new THREE.MeshStandardMaterial({
              color: 0x5c3824,
              roughness: 0.55,
              metalness: 0.7,
            });
            for (let k = 0; k < 4; k++) {
              const chunk = new THREE.Mesh(new THREE.DodecahedronGeometry(0.32 + (k % 2) * 0.14, 0), rubMat);
              chunk.position.set((k - 1.5) * 0.35, 0.16, ((k % 2) - 0.5) * 0.65);
              chunk.scale.set(1.2, 0.55, 1.0);
              rubbleGroup.add(chunk);
            }
            const rebar = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.85, 5), rebarMat);
            rebar.position.set(0.3, 0.35, -0.2);
            rebar.rotation.z = 0.45;
            rubbleGroup.add(rebar);
            this.mapGroup.add(rubbleGroup);

            this.wallColumns.push({
              tx,
              tz,
              idx: tileIdx(tx, tz),
              x: w.x,
              z: w.z,
              mesh,
              rubbleGroup,
              mat: wallMat,
              cutFactor: 0,
              hasRoof: rTile !== 'OPEN',
              collapsed: false,
            });
          }
        }

        // Rooftop slabs & parapets (rendered by merged ArchitectureAPI)
        if ((rTile === 'ROOF_FLOOR' || rTile === 'ROOF_PARAPET') && false) {
          const slab = new THREE.Mesh(roofGeo, roofMat);
          slab.position.set(w.x, ROOF_HEIGHT - 0.12, w.z);
          slab.castShadow = true;
          slab.receiveShadow = true;
          this.mapGroup.add(slab);

          if (rTile === 'ROOF_PARAPET') {
            // Low perimeter trim edges facing open air
            const pTrim = new THREE.Mesh(parapetGeo, parapetMat);
            pTrim.position.set(w.x, ROOF_HEIGHT + 0.18, w.z);
            pTrim.scale.set(0.98, 0.32, 0.98);
            pTrim.receiveShadow = true;
            this.mapGroup.add(pTrim);
          }
        }
      }
    }

    // 2b. Seamless merged walls & rooftops via ArchitectureAPI (triplanar UV + FoW-injected)
    this.arch.rebuildMap(state);
    // 2c. Cycle 2: batched street grounding (curbs, sand skirts, rubble, drains, skid decals) + alley clutter
    this.streetDressing.build(state, this.pbrRegistry, this.fow);
    this.alleyClutter.build(state, this.pbrRegistry, this.fow);
    this.mapVignettes.build(state.mode, state);
    this.perfAudit.mergeStaticVignettes(this.mapVignettes.group);
    flattenStaticGroup(this.mapVignettes.group, {
      preserveNames: /^(keep)$/,
      castShadowThresholdTris: 500,
      onNewMaterial: (m) => {
        if ((m as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
          this.fow.injectIntoMaterial(m as THREE.MeshStandardMaterial);
        }
      },
    });
    limitShadowCasters(this.mapVignettes.group, 1);

    // 3. Breachable Doors
    const woodDoorMat = new THREE.MeshStandardMaterial({
      map: this.textures.woodCrate.map,
      bumpMap: this.textures.woodCrate.bumpMap,
      bumpScale: 0.08,
      roughness: 0.82,
    });
    const steelDoorMat = new THREE.MeshStandardMaterial({
      map: this.textures.steelDoor.map,
      bumpMap: this.textures.steelDoor.bumpMap,
      bumpScale: 0.07,
      roughness: 0.55,
      metalness: 0.45,
    });
    this.fow.injectIntoMaterial(woodDoorMat);
    this.fow.injectIntoMaterial(steelDoorMat);
    for (const d of state.map.doors) {
      const w = tileToWorld(d.tx, d.tz);
      const geo =
        d.orientation === 'NS'
          ? new THREE.BoxGeometry(TILE_SIZE * 0.96, WALL_HEIGHT * 0.82, 0.28)
          : new THREE.BoxGeometry(0.28, WALL_HEIGHT * 0.82, TILE_SIZE * 0.96);
      const mesh = new THREE.Mesh(geo, d.material === 'STEEL' ? steelDoorMat : woodDoorMat);
      mesh.position.set(w.x, WALL_HEIGHT * 0.41, w.z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.preserveMerge = true;
      this.mapGroup.add(mesh);
      this.doorMeshes.set(d.id, { mesh, baseYaw: 0 });
      this.destruction.registerDoor(d.id, mesh, 0);
      this.promptTargets.push({
        id: d.id,
        label: d.state === 'CLOSED' ? '[F] Peek Door' : '[F] Shut Door',
        x: mesh.position.x,
        y: 1.2,
        z: mesh.position.z,
        radius: 3.0,
      });
    }

    // 4. Destructible Cover Props (Sandbags, Jersey Barriers, Crates, Market Stalls)
    const sandbagMat = new THREE.MeshStandardMaterial({
      map: this.textures.sandbag.map,
      bumpMap: this.textures.sandbag.bumpMap,
      bumpScale: 0.1,
      roughness: 0.94,
    });
    const barrierMat = new THREE.MeshStandardMaterial({
      map: this.textures.concreteBarrier.map,
      bumpMap: this.textures.concreteBarrier.bumpMap,
      bumpScale: 0.07,
      roughness: 0.88,
    });
    const crateMat = new THREE.MeshStandardMaterial({
      map: this.textures.woodCrate.map,
      bumpMap: this.textures.woodCrate.bumpMap,
      bumpScale: 0.08,
      roughness: 0.84,
    });
    const tarpMat = new THREE.MeshStandardMaterial({
      color: 0xa64830,
      roughness: 0.9,
      side: THREE.DoubleSide,
    });
    this.fow.injectIntoMaterial(sandbagMat);
    this.fow.injectIntoMaterial(barrierMat);
    this.fow.injectIntoMaterial(crateMat);
    this.fow.injectIntoMaterial(tarpMat);

    for (const c of state.map.covers) {
      const baseY = c.elevation === 1 ? ROOF_HEIGHT : 0;
      let g: THREE.Group;
      if (c.kind === 'SANDBAG') g = this.propFactory.createSandbagWall(this.pbrRegistry, this.fow);
      else if (c.kind === 'BARRIER') g = this.propFactory.createJerseyBarrier(this.pbrRegistry, this.fow);
      else if (c.kind === 'CRATE') g = this.propFactory.createAmmoCrate(this.pbrRegistry, this.fow);
      else g = this.propFactory.createBazaarStall(this.pbrRegistry, this.fow);
      g.position.set(c.x, baseY, c.z);
      this.mapGroup.add(g);
      this.coverMeshes.set(c.id, g);
      this.destruction.registerCover(c.id, c.kind, g);
    }

    // 5. Climbable Ladders (Elevation 0 <-> 1)
    const ironMat = new THREE.MeshStandardMaterial({
      color: 0xd9a13b,
      roughness: 0.45,
      metalness: 0.7,
    });
    for (const lad of state.map.ladders) {
      const rw = tileToWorld(lad.roofTx, lad.roofTz);
      const midX = (lad.x + rw.x) * 0.5;
      const midZ = (lad.z + rw.z) * 0.5;
      const yaw = Math.atan2(rw.x - lad.x, rw.z - lad.z);
      const lg = new THREE.Group();
      lg.position.set(midX, 0, midZ);
      lg.rotation.y = yaw;
      const railGeo = new THREE.BoxGeometry(0.08, ROOF_HEIGHT + 0.3, 0.08);
      const r1 = new THREE.Mesh(railGeo, ironMat);
      r1.position.set(-0.28, ROOF_HEIGHT * 0.5, 0);
      const r2 = new THREE.Mesh(railGeo, ironMat);
      r2.position.set(0.28, ROOF_HEIGHT * 0.5, 0);
      lg.add(r1, r2);
      for (let h = 0.35; h < ROOF_HEIGHT; h += 0.42) {
        const rung = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.06, 0.06), ironMat);
        rung.position.set(0, h, 0);
        lg.add(rung);
      }
      this.mapGroup.add(lg);
      this.ladderMeshes.set(lad.id, lg);
    }

    // 5b. Tactical Interactables (Cycle 4 hero factories)
    for (const inter of state.interactables) {
      const baseY = inter.elevation === 1 ? ROOF_HEIGHT : 0;
      let g: THREE.Group | null = null;
      if (inter.kind === 'BREAKER_BOX') {
        g = this.rooftopFactory.createBreakerBox(inter.active, this.pbrRegistry, this.fow);
      } else if (inter.kind === 'SHUTTER_GATE') {
        g = this.rooftopFactory.createRollupShutter(
          inter.active,
          inter.orientation ?? 'EW',
          this.pbrRegistry,
          this.fow
        );
      } else if (inter.kind === 'MOUNTED_MG') {
        g = this.rooftopFactory.createDShK(this.pbrRegistry, this.fow);
      }
      if (!g) continue;
      g.position.set(inter.x, baseY, inter.z);
      if (inter.kind === 'MOUNTED_MG') g.rotation.y = inter.facingYaw ?? 0;
      this.mapGroup.add(g);
      this.interactableMeshes.set(inter.id, g);
      this.promptTargets.push({
        id: inter.id,
        label: `[F] ${inter.label}`,
        x: inter.x,
        y: baseY + 1.2,
        z: inter.z,
        radius: 3.4,
      });
    }

    // 5b-2. Rooftop set-dressing (A/C condensers, satellite dishes, water tanks)
    let roofDecorPlaced = 0;
    for (let tz = 2; tz < MAP_SIZE - 2 && roofDecorPlaced < 6; tz++) {
      for (let tx = 2; tx < MAP_SIZE - 2 && roofDecorPlaced < 6; tx++) {
        if (getTile(state.map, tx, tz, 1) !== 'ROOF_FLOOR') continue;
        if ((tx * 7 + tz * 13) % 11 !== 0) continue;
        const w = tileToWorld(tx, tz);
        const kind = roofDecorPlaced % 3;
        const g =
          kind === 0
            ? this.rooftopFactory.createRooftopAC(this.pbrRegistry, this.fow)
            : kind === 1
              ? this.rooftopFactory.createSatelliteDish(this.pbrRegistry, this.fow)
              : this.rooftopFactory.createWaterTank(this.pbrRegistry, this.fow);
        g.position.set(w.x + 0.4, ROOF_HEIGHT, w.z - 0.3);
        this.mapGroup.add(g);
        roofDecorPlaced++;
      }
    }

    // Annex 13 defensive EW jammer antenna array (decorative until Cycle 6 sim wiring)
    this.decorativeJammer = null;
    if (state.mode === 'DEFEND' && state.ewJammers.length === 0) {
      let placed = false;
      for (let tz = 2; tz < MAP_SIZE - 2 && !placed; tz++) {
        for (let tx = 2; tx < MAP_SIZE - 2 && !placed; tx++) {
          if (getTile(state.map, tx, tz, 1) !== 'ROOF_FLOOR') continue;
          if (Math.abs(tx - 16) > 2 || Math.abs(tz - 15) > 2) continue;
          const jam = this.rooftopFactory.createEWJammer(this.pbrRegistry, this.fow);
          const jw = tileToWorld(tx, tz);
          jam.position.set(jw.x, ROOF_HEIGHT, jw.z);
          this.mapGroup.add(jam);
          this.decorativeJammer = jam;
          placed = true;
        }
      }
    }

    // 5c. Weaponized Environmental Hazards (Propane, Fuel Drum, Parked Car, Flour Sack, Roof A/C)
    for (const haz of state.hazards) {
      if (haz.kind === 'PARKED_CAR') {
        const car = this.vehicleVisual.createParkedSedan(this.pbrRegistry, this.fow);
        car.position.set(haz.x, haz.y, haz.z);
        this.mapGroup.add(car);
        this.hazardMeshes.set(haz.id, car);
        continue;
      }
      const g = new THREE.Group();
      g.position.set(haz.x, haz.y, haz.z);

      if (haz.kind === 'PROPANE_TANK') {
        const cyl = new THREE.Mesh(
          new THREE.CylinderGeometry(0.22, 0.22, 0.92, 10),
          new THREE.MeshStandardMaterial({ color: 0x4c7c9c, roughness: 0.35, metalness: 0.65 })
        );
        cyl.position.y = 0.46;
        cyl.castShadow = true;
        const cap = new THREE.Mesh(
          new THREE.CylinderGeometry(0.08, 0.14, 0.18, 8),
          new THREE.MeshStandardMaterial({ color: 0xd8442e, roughness: 0.4 })
        );
        cap.position.y = 0.98;
        g.add(cyl, cap);
      } else if (haz.kind === 'FUEL_DRUM') {
        const drum = new THREE.Mesh(
          new THREE.CylinderGeometry(0.36, 0.36, 0.96, 12),
          new THREE.MeshStandardMaterial({ color: 0xb82924, roughness: 0.45, metalness: 0.45 })
        );
        drum.position.y = 0.48;
        drum.castShadow = true;
        g.add(drum);
      } else if (haz.kind === 'CONCEALMENT_HAZARD') {
        for (let i = 0; i < 3; i++) {
          const sack = new THREE.Mesh(
            new THREE.BoxGeometry(0.55, 0.32, 0.72),
            new THREE.MeshStandardMaterial({ color: 0xe2dac8, roughness: 0.95 })
          );
          sack.position.set((i - 1) * 0.32, 0.18 + (i === 1 ? 0.25 : 0), 0);
          sack.castShadow = true;
          g.add(sack);
        }
      } else if (haz.kind === 'ROOF_DROP') {
        const ac = new THREE.Mesh(
          new THREE.BoxGeometry(0.95, 0.68, 0.85),
          new THREE.MeshStandardMaterial({ color: 0x9aa2a8, roughness: 0.6, metalness: 0.5 })
        );
        ac.position.y = 0.34;
        ac.castShadow = true;
        g.add(ac);
      }

      this.mapGroup.add(g);
      this.hazardMeshes.set(haz.id, g);
    }

    // 6. Map Interior Tungsten & Exterior Floodlights (Shootable & Breaker-Controlled)
    for (const ml of state.map.lights) {
      const baseIntensity = this.isNight ? ml.intensity * 1.45 : ml.intensity * 0.65;
      const pl = new THREE.PointLight(
        ml.color,
        ml.alive === false ? 0 : baseIntensity,
        ml.distance,
        1.6
      );
      pl.position.set(ml.x, ml.y, ml.z);
      this.scene.add(pl);

      const bulb = new THREE.Mesh(
        new THREE.SphereGeometry(0.16, 8, 8),
        new THREE.MeshBasicMaterial({ color: ml.color })
      );
      bulb.position.set(ml.x, ml.y, ml.z);
      bulb.visible = ml.alive !== false;
      bulb.userData.preserveMerge = true;
      this.mapGroup.add(bulb);
      this.mapLights.push({ id: ml.id, light: pl, bulb, baseIntensity });
    }

    // 7. Extract LZ Pad Ring
    const lzGeo = new THREE.RingGeometry(
      state.map.extractZone.radius - 0.35,
      state.map.extractZone.radius,
      36
    );
    lzGeo.rotateX(-Math.PI / 2);
    const lzMat = new THREE.MeshBasicMaterial({
      color: 0xe6a83c,
      transparent: true,
      opacity: 0.48,
      side: THREE.DoubleSide,
    });
    this.lzRing = new THREE.Mesh(lzGeo, lzMat);
    this.lzRing.userData.preserveMerge = true;
    this.lzRing.position.set(state.map.extractZone.x, 0.05, state.map.extractZone.z);
    this.mapGroup.add(this.lzRing);

    // 8. Intel Terminal (Night Raid) & Ammo Crate (Defend)
    if (state.map.intelPos) {
      const ig = new THREE.Group();
      ig.position.set(state.map.intelPos.x, 0.6, state.map.intelPos.z);
      const caseMesh = new THREE.Mesh(
        new THREE.BoxGeometry(0.65, 0.35, 0.48),
        new THREE.MeshStandardMaterial({ color: 0x1c2832, roughness: 0.4 })
      );
      const screen = new THREE.Mesh(
        new THREE.BoxGeometry(0.5, 0.3, 0.04),
        new THREE.MeshBasicMaterial({ color: 0x3ef0ff })
      );
      screen.position.set(0, 0.3, -0.18);
      ig.add(caseMesh, screen);
      this.mapGroup.add(ig);
      this.intelBeacon = ig;
    }

    if (state.map.ammoCrate) {
      const ac = new THREE.Mesh(
        new THREE.BoxGeometry(1.1, 0.65, 0.72),
        new THREE.MeshStandardMaterial({ color: 0x3e5232, roughness: 0.7 })
      );
      ac.position.set(state.map.ammoCrate.x, 0.33, state.map.ammoCrate.z);
      ac.castShadow = true;
      this.mapGroup.add(ac);
    }

    // Cycle 6: EW Jammer arrays (replaces decorative Cycle-4 stand-in when present)
    for (const j of state.ewJammers) {
      const jam = this.rooftopFactory.createEWJammer(this.pbrRegistry, this.fow);
      const jy = j.elevation === 1 ? ROOF_HEIGHT : 0;
      jam.position.set(j.x, jy, j.z);
      this.mapGroup.add(jam);
      this.ewJammerMeshes.set(j.id, jam);
      if (!this.decorativeJammer) this.decorativeJammer = jam;
    }

    // Cycle 6: tactical chemlights dropped in cleared rooms
    for (const cl of state.chemlights) {
      const cm = this.rooftopFactory.createChemlight(cl.color, this.pbrRegistry, this.fow);
      cm.position.set(cl.x, (cl.elevation === 1 ? ROOF_HEIGHT : 0) + 0.05, cl.z);
      this.mapGroup.add(cm);
      this.chemLightMeshes.set(cl.id, cm);
    }

    // Cycle 6: bound hostages & wounded HVT interrogation targets
    for (const h of state.hostages) {
      const holder = new THREE.Group();
      const visual = h.hvtWounded
        ? createInsurgentRig('HVT', 'AK47', true)
        : createHostageRig();
      holder.add(visual.root);
      visual.root.position.set(0, 0, 0);
      optimizeHierarchy(visual.root, {
        preserveNames: /muzzle|strobe|laser|led|glass/i,
        castShadowThresholdTris: 99999,
      });
      visual.root.traverse((obj) => {
        const m = obj as THREE.Mesh;
        if (m.isMesh) m.castShadow = false;
      });
      holder.position.set(h.x, h.elevation === 1 ? ROOF_HEIGHT : 0, h.z);
      holder.rotation.y = (Math.abs(h.x * 7 + h.z * 13) % 6) * 0.5;
      this.mapGroup.add(holder);
      this.hostageMeshes.set(h.id, holder);
      this.promptTargets.push({
        id: h.id,
        label: h.hvtWounded ? '[F] ZIP-TIE HVT' : h.bound ? '[F] RESCUE HOSTAGE' : '[F] HOSTAGE',
        x: h.x,
        y: (h.elevation === 1 ? ROOF_HEIGHT : 0) + 1.0,
        z: h.z,
        radius: 3.2,
      });
    }

    // Cycle 6: MQ-9 Reaper ISR drone visual (shown while loiter active)
    {
      const drone = new THREE.Group();
      const darkMat = new THREE.MeshStandardMaterial({ color: 0x2a2f35, roughness: 0.5, metalness: 0.5 });
      const body = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.22, 1.4, 8), darkMat);
      body.rotation.x = Math.PI / 2;
      const wing = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.06, 0.42), darkMat);
      wing.position.z = -0.05;
      const tail = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.05, 0.22), darkMat);
      tail.position.z = -0.7;
      const sensor = new THREE.Mesh(
        new THREE.SphereGeometry(0.14, 8, 8),
        new THREE.MeshBasicMaterial({ color: 0x6ee8ff })
      );
      sensor.position.set(0, -0.22, 0.32);
      drone.add(body, wing, tail, sensor);
      drone.visible = false;
      this.mapGroup.add(drone);
      this.isrDroneVisual = drone;
    }

    // Cycle 6: AC-130 Spectre gunship silhouette orbiting overhead
    {
      const gunship = new THREE.Group();
      const skin = new THREE.MeshStandardMaterial({ color: 0x3a3f42, roughness: 0.6, metalness: 0.4 });
      const fuselage = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 0.9, 12, 10), skin);
      fuselage.rotation.x = Math.PI / 2;
      const wing = new THREE.Mesh(new THREE.BoxGeometry(22, 0.4, 3.2), skin);
      wing.position.set(0, 0.6, 0.5);
      const tailWing = new THREE.Mesh(new THREE.BoxGeometry(8, 0.3, 1.8), skin);
      tailWing.position.set(0, 1.2, -5.2);
      const tailFin = new THREE.Mesh(new THREE.BoxGeometry(0.3, 2.6, 1.8), skin);
      tailFin.position.set(0, 2.4, -5.2);
      const engineMat = new THREE.MeshBasicMaterial({ color: 0xffb45a });
      for (const ex of [-4.5, -2.2, 2.2, 4.5]) {
        const eng = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 2.2, 8), skin);
        eng.rotation.x = Math.PI / 2;
        eng.position.set(ex, 0.6, 1.8);
        const flame = new THREE.Mesh(new THREE.SphereGeometry(0.42, 8, 8), engineMat);
        flame.position.set(ex, 0.6, 3.0);
        gunship.add(eng, flame);
      }
      gunship.add(fuselage, wing, tailWing, tailFin);
      gunship.scale.setScalar(1.0);
      gunship.visible = false;
      this.mapGroup.add(gunship);
      this.ac130Visual = gunship;
    }

    // Cycle 7 static batching: flatten static prop groups into texture/vertex batches
    for (const child of [...this.mapGroup.children]) {
      const grp = child as THREE.Group;
      if (grp.isGroup && grp.userData.preserveMerge !== true) {
        flattenStaticGroup(grp, {
          preserveNames: /led|shutter|signal|glass/i,
          castShadowThresholdTris: 800,
          onNewMaterial: (m) => {
            if ((m as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
              this.fow.injectIntoMaterial(m as THREE.MeshStandardMaterial);
            }
          },
        });
      }
    }
    optimizeHierarchy(this.mapGroup, {
      preserveNames: /led|shutter|signal|glass/i,
      castShadowThresholdTris: 800,
      onNewMaterial: (m) => {
        if ((m as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
          this.fow.injectIntoMaterial(m as THREE.MeshStandardMaterial);
        }
      },
    });
    limitShadowCasters(this.mapGroup, 3);
    mergeSameMaterialBatch(this.arch.group);
    limitShadowCasters(this.arch.group, 2);
    limitShadowCasters(this.streetDressing.group, 0);
    limitShadowCasters(this.alleyClutter.group, 0);

    this.applyLightingPreset();

    // Focus camera rig on player 1's active operator + prime FoW mask
    const firstOp = state.operators[0];
    if (firstOp) {
      this.cameraRig.setActiveOperatorPosition(firstOp.x, firstOp.z);
      this.cameraRig.focusOn(firstOp.x, firstOp.z, true);
      this.cameraRig.snapToActive();
    }
    this.fow.updateFromSim(state, this.renderer);
    this.prompts.setTargets(this.promptTargets);
    this.cutaway.reset();
  }

  // ==========================================================================
  // Articulated Procedural Operator & Insurgent Meshes
  // ==========================================================================

  private buildWeaponMesh(weaponId: WeaponId): THREE.Group {
    const g = new THREE.Group();
    const gunMat = new THREE.MeshStandardMaterial({
      color: 0x222427,
      roughness: 0.45,
      metalness: 0.65,
    });
    const woodMat = new THREE.MeshStandardMaterial({ color: 0x734422, roughness: 0.8 });

    if (weaponId === 'RPG7') {
      const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 1.15, 7), gunMat);
      tube.rotation.x = Math.PI / 2;
      tube.position.set(0, 0.06, 0.25);
      const warhead = new THREE.Mesh(
        new THREE.ConeGeometry(0.11, 0.34, 7),
        new THREE.MeshStandardMaterial({ color: 0x4b5c34, roughness: 0.6 })
      );
      warhead.rotation.x = Math.PI / 2;
      warhead.position.set(0, 0.06, 0.92);
      g.add(tube, warhead);
    } else if (weaponId === 'SHOTGUN_12G') {
      const body = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.12, 0.82), gunMat);
      body.position.set(0, 0, 0.32);
      g.add(body);
    } else if (weaponId === 'MK11_DMR') {
      const body = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.1, 1.12), gunMat);
      body.position.set(0, 0, 0.46);
      const scope = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.28, 6), gunMat);
      scope.rotation.x = Math.PI / 2;
      scope.position.set(0, 0.09, 0.28);
      g.add(body, scope);
    } else if (weaponId === 'AK47' || weaponId === 'RPK_LMG') {
      const len = weaponId === 'RPK_LMG' ? 1.05 : 0.85;
      const body = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.1, len), gunMat);
      body.position.set(0, 0, len * 0.45);
      const stock = new THREE.Mesh(new THREE.BoxGeometry(0.065, 0.11, 0.25), woodMat);
      stock.position.set(0, -0.02, -0.02);
      g.add(body, stock);
    } else {
      // M4 Suppressed
      const body = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.1, 0.72), gunMat);
      body.position.set(0, 0, 0.28);
      const supp = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.28, 6), gunMat);
      supp.rotation.x = Math.PI / 2;
      supp.position.set(0, 0.01, 0.75);
      g.add(body, supp);
    }
    return g;
  }

  private legacyCreateCharacterRig(
    isOperator: boolean,
    weaponId: WeaponId,
    roleOrArch: string,
    isHvt = false,
    isCoopAlly = false
  ): CharacterRig {
    const root = new THREE.Group();
    const body = new THREE.Group();
    root.add(body);

    const clothColor = isOperator
      ? isCoopAlly
        ? 0x4b5c6e
        : 0x6b604b
      : isHvt
        ? 0x262228
        : 0x453b31;
    const vestColor = isOperator
      ? isCoopAlly
        ? 0x334454
        : 0x47523e
      : isHvt
        ? 0x8f6b24
        : 0x5c4a38;
    const headColor = isOperator ? 0x363d34 : isHvt ? 0xd9c7a6 : 0x7a6550;

    const clothMat = new THREE.MeshStandardMaterial({ color: clothColor, roughness: 0.88 });
    const vestMat = new THREE.MeshStandardMaterial({ color: vestColor, roughness: 0.8 });
    const headMat = new THREE.MeshStandardMaterial({ color: headColor, roughness: 0.75 });

    // Legs
    const legGeo = new THREE.BoxGeometry(0.17, 0.62, 0.18);
    legGeo.translate(0, -0.31, 0);
    const leftLeg = new THREE.Mesh(legGeo, clothMat);
    leftLeg.position.set(-0.13, 0.64, 0);
    leftLeg.castShadow = true;
    const rightLeg = new THREE.Mesh(legGeo, clothMat);
    rightLeg.position.set(0.13, 0.64, 0);
    rightLeg.castShadow = true;
    body.add(leftLeg, rightLeg);

    // Plate carrier torso
    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.62, 0.28), vestMat);
    torso.position.y = 0.96;
    torso.castShadow = true;
    body.add(torso);

    // Role gear pack (medic cross pack / breacher frame pack)
    if (isOperator) {
      const packColor =
        roleOrArch === 'MEDIC'
          ? 0x9e3232
          : roleOrArch === 'BREACHER'
            ? 0x7c5a2c
            : 0x3f4739;
      const pack = new THREE.Mesh(
        new THREE.BoxGeometry(0.32, 0.42, 0.16),
        new THREE.MeshStandardMaterial({ color: packColor, roughness: 0.82 })
      );
      pack.position.set(0, 0.98, -0.2);
      body.add(pack);
    }

    // Helmet / Headwrap + NVG mount
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.27, 0.26, 0.27), headMat);
    head.position.y = 1.42;
    head.castShadow = true;
    body.add(head);

    if (isOperator) {
      const nvg = new THREE.Mesh(
        new THREE.BoxGeometry(0.16, 0.07, 0.1),
        new THREE.MeshStandardMaterial({ color: 0x181a1c, roughness: 0.4, metalness: 0.6 })
      );
      nvg.position.set(0, 1.48, 0.16);
      body.add(nvg);
    }

    // Arms
    const armGeo = new THREE.BoxGeometry(0.14, 0.48, 0.14);
    armGeo.translate(0, -0.22, 0);
    const leftArm = new THREE.Mesh(armGeo, clothMat);
    leftArm.position.set(-0.29, 1.2, 0.08);
    leftArm.rotation.x = -0.85;
    const rightArm = new THREE.Mesh(armGeo, clothMat);
    rightArm.position.set(0.29, 1.2, 0.08);
    rightArm.rotation.x = -0.95;
    body.add(leftArm, rightArm);

    // Weapon
    const weapon = this.buildWeaponMesh(weaponId);
    weapon.position.set(0.18, 1.06, 0.18);
    body.add(weapon);

    // Muzzle flash star (emissive > 1.0 to trigger selective Bloom!)
    const muzzleFlash = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.24, 0),
      new THREE.MeshBasicMaterial({ color: 0xffd86b })
    );
    muzzleFlash.position.set(0.18, 1.08, 1.15);
    muzzleFlash.visible = false;
    body.add(muzzleFlash);

    // Laser sight (IR laser glows green in NVG mode!)
    const laserGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0.18, 1.07, 0.85),
      new THREE.Vector3(0.18, 1.07, 13.5),
    ]);
    const laserMat = new THREE.LineBasicMaterial({
      color: isOperator ? 0x26ff64 : 0xff3232,
      transparent: true,
      opacity: isOperator ? 0.32 : 0.0,
    });
    const laserLine = new THREE.Line(laserGeo, laserMat);
    body.add(laserLine);

    let chevron: THREE.Mesh | undefined;
    let selectRing: THREE.Mesh | undefined;
    let supRing: THREE.Mesh | undefined;

    if (isOperator) {
      const chevColor = isCoopAlly ? 0x52c4ff : 0xf2b949;
      chevron = new THREE.Mesh(
        new THREE.ConeGeometry(0.16, 0.24, 4),
        new THREE.MeshBasicMaterial({ color: chevColor })
      );
      chevron.position.set(0, 1.98, 0);
      chevron.rotation.x = Math.PI;
      root.add(chevron);

      const sGeo = new THREE.RingGeometry(0.55, 0.72, 24);
      sGeo.rotateX(-Math.PI / 2);
      selectRing = new THREE.Mesh(
        sGeo,
        new THREE.MeshBasicMaterial({
          color: 0xffcf56,
          transparent: true,
          opacity: 0.9,
          side: THREE.DoubleSide,
        })
      );
      selectRing.position.y = 0.06;
      selectRing.visible = false;
      root.add(selectRing);

      const supGeo = new THREE.RingGeometry(0.76, 0.88, 24);
      supGeo.rotateX(-Math.PI / 2);
      supRing = new THREE.Mesh(
        supGeo,
        new THREE.MeshBasicMaterial({
          color: 0xff4636,
          transparent: true,
          opacity: 0.75,
          side: THREE.DoubleSide,
        })
      );
      supRing.position.y = 0.065;
      supRing.visible = false;
      root.add(supRing);
    } else if (isHvt) {
      chevron = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.22, 0),
        new THREE.MeshBasicMaterial({ color: 0xff4422 })
      );
      chevron.position.set(0, 2.05, 0);
      root.add(chevron);
    }

    this.entityGroup.add(root);
    return {
      root,
      body,
      leftLeg,
      rightLeg,
      leftArm,
      rightArm,
      weapon,
      laserLine,
      laserMat,
      muzzleFlash,
      chevron,
      selectRing,
      supRing,
      unitRig: null as unknown as UnitRig,
      animClock: 0,
    };
  }

  // ==========================================================================
  // Cycle 3 High-Detail Unit Rig Adapter (Operator / Insurgent / Hostage)
  // ==========================================================================

  private createCharacterRig(
    isOperator: boolean,
    weaponId: WeaponId,
    roleOrArch: string,
    isHvt = false,
    isCoopAlly = false
  ): CharacterRig {
    const unit: UnitRig = isOperator
      ? createOperatorRig(roleOrArch as Role, weaponId, isCoopAlly)
      : createInsurgentRig(roleOrArch as EnemyArchetype, weaponId, isHvt);

    let chevron: THREE.Mesh | undefined;
    let selectRing: THREE.Mesh | undefined;
    let supRing: THREE.Mesh | undefined;

    if (isOperator) {
      const chevColor = isCoopAlly ? 0x52c4ff : 0xf2b949;
      chevron = new THREE.Mesh(
        new THREE.ConeGeometry(0.16, 0.24, 4),
        new THREE.MeshBasicMaterial({ color: chevColor })
      );
      chevron.position.set(0, 2.04, 0);
      chevron.rotation.x = Math.PI;
      unit.root.add(chevron);

      // Low-profile tactical corner brackets (replaces oversized floor ring)
      const bracketMat = new THREE.MeshBasicMaterial({
        color: 0xffcf56,
        transparent: true,
        opacity: 0.92,
        side: THREE.DoubleSide,
      });
      const bracketGroup = new THREE.Group();
      for (let i = 0; i < 4; i++) {
        const h = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.025, 0.045), bracketMat);
        const v = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.025, 0.22), bracketMat);
        const sx = i < 2 ? -1 : 1;
        const sz = i % 2 === 0 ? -1 : 1;
        h.position.set(sx * 0.42, 0, sz * 0.54);
        v.position.set(sx * 0.54, 0, sz * 0.42);
        bracketGroup.add(h, v);
      }
      bracketGroup.position.y = 0.07;
      unit.root.add(bracketGroup);
      selectRing = bracketGroup as unknown as THREE.Mesh;
      selectRing.visible = false;

      const supGeo = new THREE.RingGeometry(0.76, 0.88, 24);
      supGeo.rotateX(-Math.PI / 2);
      supRing = new THREE.Mesh(
        supGeo,
        new THREE.MeshBasicMaterial({
          color: 0xff4636,
          transparent: true,
          opacity: 0.75,
          side: THREE.DoubleSide,
        })
      );
      supRing.position.y = 0.065;
      supRing.visible = false;
      unit.root.add(supRing);
    } else if (isHvt) {
      chevron = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.22, 0),
        new THREE.MeshBasicMaterial({ color: 0xff4422 })
      );
      chevron.position.set(0, 2.08, 0);
      unit.root.add(chevron);
    }

    this.entityGroup.add(unit.root);
    // Cycle 7: collapse per-rig sub-meshes into per-limb vertex-color batches (prune draw calls)
    if (unit.parts.strobeLight) unit.parts.strobeLight.userData.preserveMerge = true;
    if (isOperator) {
      optimizeHierarchy(unit.root, {
        preserveNames: /muzzle|strobe|laser|led|glass/i,
        castShadowThresholdTris: 99999,
      });
      // Collapse nested static sub-groups inside animated parts (keeps limb transforms intact)
      flattenStaticGroup(unit.parts.nvgMount as THREE.Group, {
        preserveNames: /^(keep)$/,
        castShadowThresholdTris: 99999,
      });
      flattenStaticGroup(unit.weapon as THREE.Group, {
        preserveNames: /^(keep)$/,
        castShadowThresholdTris: 99999,
      });
      flattenStaticGroup(unit.parts.head as THREE.Group, {
        skipSubtrees: [unit.parts.nvgMount],
        preserveNames: /muzzle|strobe|laser/i,
        castShadowThresholdTris: 99999,
      });
      // Rigid-batch forearm/shin geometry into upper limbs (retains shoulder/hip articulation)
      for (const limb of [
        unit.parts.upperArmL,
        unit.parts.upperArmR,
        unit.parts.upperLegL,
        unit.parts.upperLegR,
      ]) {
        flattenStaticGroup(limb as THREE.Group, {
          preserveNames: /muzzle|strobe|laser/i,
          castShadowThresholdTris: 99999,
        });
      }
    } else {
      // Enemy / HVT / hostage rigs: rigid-batch whole mesh into texture/color batches
      // (keeps draw calls low during large firefights while retaining detailed silhouettes).
      flattenStaticGroup(unit.root, {
        preserveNames: /muzzle|strobe|laser|led|glass/i,
        castShadowThresholdTris: 99999,
      });
    }
    // Single-shadow-caster per rig: pick the largest merged batch
    let shadowCandidate: THREE.Mesh | null = null;
    let shadowTris = 0;
    unit.root.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (!m.isMesh) return;
      m.castShadow = false;
      const pos = m.geometry?.getAttribute('position');
      const c = pos ? pos.count : 0;
      if (m.visible && c > shadowTris) {
        shadowTris = c;
        shadowCandidate = m;
      }
    });
    if (shadowCandidate && isOperator) (shadowCandidate as THREE.Mesh).castShadow = true;
    return {
      root: unit.root,
      body: unit.body,
      leftLeg: unit.parts.upperLegL as THREE.Mesh,
      rightLeg: unit.parts.upperLegR as THREE.Mesh,
      leftArm: unit.parts.upperArmL as THREE.Mesh,
      rightArm: unit.parts.upperArmR as THREE.Mesh,
      weapon: unit.weapon,
      laserLine: unit.laserLine,
      laserMat: unit.laserMat,
      muzzleFlash: unit.muzzleFlash,
      chevron,
      selectRing,
      supRing,
      unitRig: unit,
      animClock: 0,
    };
  }

  // ==========================================================================
  // Visual Juice Helpers: Shell Casings, Muzzle Flash Lights, Wall Cutaway, LOS
  // ==========================================================================

  private spawnShellCasing(x: number, y: number, z: number, yaw: number): void {
    const idx = this.casingCursor % this.casings.length;
    this.casingCursor++;
    const c = this.casings[idx];
    // Eject to the right of weapon barrel
    const rightX = Math.cos(yaw);
    const rightZ = -Math.sin(yaw);
    c.active = true;
    c.settled = false;
    c.x = x;
    c.y = y + 1.05;
    c.z = z;
    c.vx = rightX * (1.6 + this.rand() * 1.4) + (this.rand() - 0.5) * 0.6;
    c.vy = 1.6 + this.rand() * 1.2;
    c.vz = rightZ * (1.6 + this.rand() * 1.4) + (this.rand() - 0.5) * 0.6;
    c.rx = this.rand() * 6;
    c.ry = this.rand() * 6;
    c.rz = this.rand() * 6;
    c.floorY = y + 0.03;
  }

  private spawnFlashLight(
    x: number,
    y: number,
    z: number,
    color: number,
    intensity: number,
    ttl: number
  ): void {
    const slot = this.flashPool[this.flashCursor % this.flashPool.length];
    this.flashCursor++;
    slot.light.color.setHex(color);
    slot.light.position.set(x, y, z);
    slot.light.intensity = intensity;
    slot.baseIntensity = intensity;
    slot.ttl = ttl;
    slot.maxTtl = ttl;
  }

  private updateWallCutaways(state: SimState, dt: number): void {
    const livingOps = state.operators.filter((o) => o.healthState !== 'KIA');
    const lerpSpeed = Math.min(1, dt * 10);

    for (const wc of this.wallColumns) {
      let occludes = false;
      for (const op of livingOps) {
        if (op.elevation === 1) continue;
        // Because isometric camera is in the (+X, +Y, +Z) direction from target,
        // walls with (wx > op.x && wz > op.z) near the isometric diagonal occlude the operator!
        const dx = wc.x - op.x;
        const dz = wc.z - op.z;
        if (dx > -1.0 && dz > -1.0 && dx < 6.5 && dz < 6.5 && Math.abs(dx - dz) < 4.2) {
          if (dx + dz > 0.6) {
            occludes = true;
            break;
          }
        }
      }

      const target = occludes ? 1 : 0;
      wc.cutFactor += (target - wc.cutFactor) * lerpSpeed;
      const scaleY = 1 - wc.cutFactor * 0.74;
      wc.mesh.scale.y = scaleY;
      wc.mat.opacity = 1 - wc.cutFactor * 0.48;
    }
  }

  private updateLosCone(state: SimState, localPlayerId: string): void {
    const activeId = state.activeOpByPlayer[localPlayerId];
    const op = state.operators.find((o) => o.id === activeId && o.healthState !== 'KIA');
    if (!op) {
      this.losConeMesh.visible = false;
      return;
    }

    this.losConeMesh.visible = true;
    const rays = 26;
    const fov = op.overwatchActive ? 0.95 : 1.35;
    const range = op.overwatchActive ? 24 : 17;
    const startAngle = op.yaw - fov / 2;
    const y = op.y + 0.08;

    const vertices: number[] = [];
    let prevX = op.x;
    let prevZ = op.z;
    for (let i = 0; i <= rays; i++) {
      const a = startAngle + (i / rays) * fov;
      const tx = op.x + Math.sin(a) * range;
      const tz = op.z + Math.cos(a) * range;
      const hit = raycastLOS(
        state.map,
        { x: op.x, z: op.z, elevation: op.elevation },
        { x: tx, z: tz, elevation: op.elevation },
        state.smokes,
        true,
        state.interactables
      );
      if (i > 0) {
        vertices.push(op.x, y, op.z, prevX, y, prevZ, hit.hitX, y, hit.hitZ);
      }
      prevX = hit.hitX;
      prevZ = hit.hitZ;
    }

    this.losConeGeom.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(vertices, 3)
    );
    this.losConeGeom.computeBoundingSphere();
  }

  // ==========================================================================
  // Sync SimState -> 3D Visuals & Render Frame
  // ==========================================================================

  public syncAndRender(state: SimState, localPlayerId: string, rawDt: number): void {
    const dt = Math.min(0.05, Math.max(0.001, rawDt));
    this.clockTime += dt;
    const activeOpId = state.activeOpByPlayer[localPlayerId];

    // 45ms visual hitstop on brutal kills / dismemberment / captain-hop
    if (this.cameraRig.isHitstopped(dt)) {
      this.postPipeline.render();
      this.perfAudit.update(dt);
      return;
    }

    // Consume Gore & Audio visual triggers from latest tick
    if (state.goreEvents.length > 0) {
      const { triggeredDismember } = this.gore.consumeEvents(state.goreEvents);
      this.goreMaster?.consumeEvents(state.goreEvents, state);
      if (triggeredDismember) {
        this.triggerShake(0.45);
        this.triggerHitstop(0.045);
      }
    }

    for (const ev of state.audioEvents) {
      if (ev.kind === 'GUNSHOT') {
        this.spawnFlashLight(ev.pos.x, ev.pos.y, ev.pos.z, 0xffc864, ev.suppressed ? 2.4 : 4.6, 0.07);
      } else if (ev.kind === 'EXPLOSION') {
        const col = ev.blastKind === 'FLASHBANG' ? 0xeef8ff : 0xff7b28;
        this.spawnFlashLight(ev.pos.x, ev.pos.y + 0.5, ev.pos.z, col, 10.5, 0.25);
        this.dynamicLights.flash(ev.pos.x, ev.pos.y + 0.6, ev.pos.z, col, 9, 0.25);
        this.volumetrics.spawnBurst('AC130', ev.pos.x, 0.4, ev.pos.z, 2.4);
        this.triggerShake(ev.blastKind === 'RPG' ? 0.95 : 0.6);
      } else if (ev.kind === 'AC130_FIRE') {
        const col = ev.caliber === '105MM' ? 0xffb450 : 0xffd27a;
        this.spawnFlashLight(ev.pos.x, ev.pos.y + 0.5, ev.pos.z, col, ev.caliber === '105MM' ? 12 : 6, 0.3);
        this.dynamicLights.flash(ev.pos.x, 2, ev.pos.z, col, ev.caliber === '105MM' ? 11 : 6, 0.3);
        this.volumetrics.spawnBurst(
          ev.caliber === '105MM' ? 'AC130' : ev.caliber === '40MM' ? 'FIRE' : 'DUST',
          ev.pos.x,
          0.5,
          ev.pos.z,
          ev.caliber === '105MM' ? 5.5 : 2.2
        );
        this.triggerShake(ev.caliber === '105MM' ? 1.1 : ev.caliber === '40MM' ? 0.55 : 0.25);
      } else if (ev.kind === 'AIRSTRIKE_A10') {
        this.spawnFlashLight(ev.pos.x, 1.5, ev.pos.z, 0xffd27a, 10, 0.35);
        this.dynamicLights.flash(ev.pos.x, 1.6, ev.pos.z, 0xffb24e, 10, 0.35);
        this.volumetrics.spawnBurst('ROTOR', ev.pos.x, 0.4, ev.pos.z, 4.5);
        this.triggerShake(0.9);
      } else if (ev.kind === 'AIRSTRIKE_JDAM') {
        this.spawnFlashLight(ev.pos.x, 2, ev.pos.z, 0xffc266, 14, 0.5);
        this.dynamicLights.flash(ev.pos.x, 2, ev.pos.z, 0xffb24e, 12, 0.5);
        this.volumetrics.spawnBurst('JDAM', ev.pos.x, 0.6, ev.pos.z, 7.5);
        this.triggerShake(1.2);
        this.triggerHitstop(0.065);
      } else if (ev.kind === 'MORTAR_IMPACT') {
        this.spawnFlashLight(ev.pos.x, 1.2, ev.pos.z, 0xff9a44, 7, 0.28);
        this.dynamicLights.flash(ev.pos.x, 1.2, ev.pos.z, 0xff9a44, 7, 0.28);
        this.volumetrics.spawnBurst('MORTAR', ev.pos.x, 0.4, ev.pos.z, 3.4);
        this.triggerShake(0.45);
      } else if (ev.kind === 'SVEST_DETONATE') {
        this.spawnFlashLight(ev.pos.x, 1.2, ev.pos.z, 0xff8c3a, 8, 0.26);
        this.dynamicLights.flash(ev.pos.x, 1.2, ev.pos.z, 0xff8c3a, 8, 0.26);
        this.volumetrics.spawnBurst('MORTAR', ev.pos.x, 0.4, ev.pos.z, 3.0);
        this.triggerShake(0.55);
      } else if (ev.kind === 'CAPTAIN_HOP' && ev.playerId === localPlayerId) {
        this.cameraRig.setActiveOperatorPosition(ev.newPos.x, ev.newPos.z);
        this.cameraRig.focusOn(ev.newPos.x, ev.newPos.z, false);
        this.captainHopPulse = true;
        this.triggerShake(0.65);
        this.triggerHitstop(0.065);
      }
    }

    // Update locked isometric camera rig: tighter zoom, subtle deadzone follow-cam + shake
    const camOp = state.operators.find((o) => o.id === activeOpId && o.healthState !== 'KIA');
    if (camOp) {
      this.lastActiveOpPos.set(camOp.x, camOp.y, camOp.z);
      this.cameraRig.setActiveOperatorPosition(camOp.x, camOp.z);
      const aimYaw = camOp.aimSectorYaw ?? camOp.yaw;
      this.lastAimDir.set(Math.sin(aimYaw), Math.cos(aimYaw));
    }
    this.cameraRig.update(
      dt,
      camOp ? this.lastActiveOpPos : null,
      this.lastAimDir,
      this.captainHopPulse
    );
    this.captainHopPulse = false;

    // World-space hover outline + diegetic interact bracket
    this.prompts.update(
      this.camera,
      camOp ? { x: camOp.x, z: camOp.z, elevation: camOp.elevation } : null,
      dt
    );

    // Update doors via Cycle-4 DestructionSwapper (CLOSED/PEEKED/OPEN/BLOWN_OFF)
    for (const d of state.map.doors) {
      this.destruction.setDoorState(d.id, d.state);
    }
    // Architecture dirty-tile re-mesh on breach/105mm impact (rubble walls) + jagged rebar breach visuals
    for (let i = 0; i < state.map.wallRubble.length; i++) {
      if (!state.map.wallRubble[i] || this.reportedRubble.has(i)) continue;
      this.reportedRubble.add(i);
      const tx = i % MAP_SIZE;
      const tz = Math.floor(i / MAP_SIZE);
      this.arch.markTileDirty(tx, tz, state);
      mergeSameMaterialBatch(this.arch.group);
      limitShadowCasters(this.arch.group, 5);
      this.destruction.renderBreachWall(tx, tz, getWallMaterial(state.map, tx, tz));
      const bw = tileToWorld(tx, tz);
      this.destruction.spawnDebrisBurst(bw.x, 1.0, bw.z, 'CONCRETE', 34);
    }
    for (const c of state.map.covers) {
      const wasDestroyed = this.previousCoverDestroyed.has(c.id);
      if (c.destroyed && !wasDestroyed) {
        this.previousCoverDestroyed.add(c.id);
        const mat = c.kind === 'SANDBAG' ? 'BURLAP' : c.kind === 'CRATE' ? 'WOOD' : 'CONCRETE';
        this.destruction.spawnDebrisBurst(c.x, 0.7, c.z, mat as 'CONCRETE' | 'WOOD' | 'GLASS' | 'METAL', 28);
      }
      this.destruction.swapCoverStage(c.id, c.destroyed ? 'DESTROYED' : (c.stage ?? 'INTACT'), c.destroyed);
    }
    for (const lad of state.map.ladders) {
      const lm = this.ladderMeshes.get(lad.id);
      if (lm) lm.visible = !lad.retracted;
    }
    for (const ml of state.map.lights) {
      const entry = this.mapLights.find((x) => x.id === ml.id);
      if (entry) {
        const on = ml.alive !== false;
        entry.light.intensity = on ? entry.baseIntensity : 0;
        entry.bulb.visible = on;
      }
    }
    for (const inter of state.interactables) {
      const obj = this.interactableMeshes.get(inter.id);
      if (!obj) continue;
      obj.visible = !inter.destroyed;
      if (inter.kind === 'BREAKER_BOX') {
        const led = obj.getObjectByName('led') as THREE.Mesh | undefined;
        if (led) {
          (led.material as THREE.MeshBasicMaterial).color.setHex(inter.active ? 0x42ff78 : 0xd62a24);
        }
      } else if (inter.kind === 'SHUTTER_GATE') {
        const panel = obj.getObjectByName('shutterPanel');
        if (panel) {
          const targetY = inter.active ? WALL_HEIGHT * 0.44 : WALL_HEIGHT - 0.22;
          const targetSy = inter.active ? 1.0 : 0.06;
          panel.position.y += (targetY - panel.position.y) * Math.min(1, dt * 8);
          panel.scale.y += (targetSy - panel.scale.y) * Math.min(1, dt * 8);
        }
      }
    }
    for (const haz of state.hazards) {
      const g = this.hazardMeshes.get(haz.id);
      if (!g) continue;
      g.position.set(haz.x, haz.y, haz.z);
      if (haz.kind === 'PARKED_CAR') {
        g.visible = true;
        g.traverse((child) => {
          const mesh = child as THREE.Mesh;
          if (!mesh.isMesh || !mesh.name) return;
          if (mesh.name.startsWith('glass')) {
            mesh.visible = haz.glassIntact !== false && haz.state !== 'DETONATED';
          }
          if (haz.state === 'DETONATED' && mesh.material instanceof THREE.MeshStandardMaterial) {
            mesh.material.color.setHex(0x1c1917);
          }
        });
      } else {
        g.visible = haz.state !== 'DETONATED';
        if (haz.state === 'TRIGGERED' && haz.kind === 'PROPANE_TANK') {
          g.rotation.x = Math.PI / 2;
          g.rotation.z += dt * 14;
        }
      }
    }

    // Illumination Flares (descending warm PointLight + NVG bloom washout!)
    for (let i = 0; i < this.flareLights.length; i++) {
      const fl = this.flareLights[i];
      const f = state.flares[i];
      if (f) {
        fl.position.set(f.x, f.y, f.z);
        fl.intensity = this.nvgEnabled ? 9.5 : 5.5;
      } else {
        fl.intensity = 0;
      }
    }
    if (this.opticMode !== 'OFF') {
      this.postPipeline.setBloomIntensity(state.flares.length > 0 ? 1.85 : 1.05);
    }

    // Armored Pickup Technicals (Cycle 4 hero vehicle meshes + rotating DShK turret)
    for (const tech of state.technicals) {
      let tg = this.technicalMeshes.get(tech.id);
      if (!tg) {
        tg = this.vehicleVisual.createTechnical(this.pbrRegistry, this.fow);
        this.entityGroup.add(tg);
        this.technicalMeshes.set(tech.id, tg);
      }
      tg.position.set(tech.x, 0, tech.z);
      tg.rotation.y = tech.yaw;
      this.vehicleVisual.updateTechnical(tg, tech.yaw, tech.burning, dt);
      if (tech.burning) {
        const body = tg.getObjectByName('techBody') as THREE.Mesh | undefined;
        if (body && body.material instanceof THREE.MeshStandardMaterial) {
          body.material.color.setHex(0x28211e);
        }
      }
    }

    // Slowly drift desert dust motes
    if (this.dustMotes) {
      this.dustMotes.position.x = Math.sin(this.clockTime * 0.15) * 1.4;
      this.dustMotes.position.z = Math.cos(this.clockTime * 0.12) * 1.1;
    }
    if (this.intelBeacon && state.map.intelPos) {
      this.intelBeacon.visible = !state.map.intelPos.secured;
      this.intelBeacon.rotation.y = this.clockTime * 1.4;
    }
    if (this.lzRing) {
      const pulse = 1 + Math.sin(this.clockTime * 4) * 0.04;
      this.lzRing.scale.set(pulse, 1, pulse);
      const mat = this.lzRing.material as THREE.MeshBasicMaterial;
      mat.color.setHex(
        state.phase === 'EXTRACTING' ? 0x4cff7c : state.hvtEliminated || state.intelSecured ? 0xffd052 : 0xb58636
      );
    }

    // Refresh Door Kickers dark shroud mask (squad LOS + optional ISR circle)
    { const isr = (state as unknown as { isrDrone?: { active?: boolean; x: number; z: number; radius: number } }).isrDrone;
      this.fow.updateFromSim(state, this.renderer, isr && isr.active ? { x: isr.x, z: isr.z, r: isr.radius } : undefined); }

    // Sync Operators
    let activeOp: SimOperator | undefined;
    for (const op of state.operators) {
      if (op.id === activeOpId) activeOp = op;
      let rig = this.opRigs.get(op.id);
      if (!rig) {
        rig = this.createCharacterRig(
          true,
          op.weaponId,
          op.role,
          false,
          op.playerId !== localPlayerId
        );
        this.opRigs.set(op.id, rig);
      }

      if (op.healthState === 'KIA') {
        rig.root.visible = false;
        continue;
      }

      rig.root.visible = true;
      rig.root.position.set(op.x, op.y, op.z);
      rig.body.rotation.y = op.yaw;
      rig.animClock += dt;

      const opticMode: OpticMode = this.opticMode;
      if (rig.lastOpticMode !== opticMode) {
        rig.unitRig.setNvgMode(opticMode);
        rig.lastOpticMode = opticMode;
      }
      const unitInput: UnitAnimInput = {
        stridePhase: op.stridePhase,
        moveIntensity: op.path.length > 0 ? 1 : 0,
        aimYaw: op.aimSectorYaw !== null ? op.aimSectorYaw - op.yaw : 0,
        recoil: op.muzzleFlashTicks > 0 ? Math.min(1, op.muzzleFlashTicks / 4) : 0,
        healthState: op.healthState,
        pinned: op.suppression >= 62,
        legWounded: op.legWounded,
        armWounded: op.armWounded,
        lungTrauma: op.lungTrauma,
        dragging: op.draggedByOpId !== null,
        draggingBody: op.draggingOpId !== null,
        medicKneel: op.role === 'MEDIC' && op.draggingOpId !== null,
        reloadProgress:
          op.reloadTicksLeft > 0
            ? Math.max(0, Math.min(1, 1 - op.reloadTicksLeft / 44))
            : 0,
        jamClearProgress:
          op.jamTicksLeft > 0 ? Math.max(0, Math.min(1, 1 - op.jamTicksLeft / 32)) : 0,
        mounted: op.mountedMgId !== null,
        nvgMode: opticMode,
        time: this.clockTime,
      };
      updateUnitAnimation(rig.unitRig, unitInput, dt);

      rig.muzzleFlash.visible = op.muzzleFlashTicks > 0;
      if (op.muzzleFlashTicks === 2) {
        this.spawnShellCasing(op.x, op.y, op.z, op.yaw);
      }

      // IR laser glows brightly in NVG mode & stops cleanly at walls/closed doors!
      rig.laserLine.visible = op.healthState !== 'DOWNED';
      if (rig.laserLine.visible) {
        const maxLaserLen = op.overwatchActive ? 18 : 13.5;
        const laserHit = raycastLOS(
          state.map,
          { x: op.x, z: op.z, elevation: op.elevation },
          {
            x: op.x + Math.sin(op.yaw) * maxLaserLen,
            z: op.z + Math.cos(op.yaw) * maxLaserLen,
            elevation: op.elevation,
          },
          state.smokes,
          false
        );
        const clippedLen = Math.max(
          0.9,
          Math.hypot(laserHit.hitX - op.x, laserHit.hitZ - op.z)
        );
        const posAttr = rig.laserLine.geometry.getAttribute('position') as THREE.BufferAttribute;
        if (posAttr.count >= 2) {
          posAttr.setXYZ(0, 0, 0, 0);
          posAttr.setXYZ(1, 0, 0, clippedLen);
          posAttr.needsUpdate = true;
        }
      }
      rig.laserMat.color.setHex(this.nvgEnabled ? 0x6dff8c : op.overwatchActive ? 0xff4632 : 0x56f078);
      rig.laserMat.opacity = this.nvgEnabled ? 0.85 : op.overwatchActive ? 0.55 : 0.24;

      if (rig.selectRing) rig.selectRing.visible = op.id === activeOpId;
      if (rig.supRing) {
        rig.supRing.visible = op.suppression > 22 || op.healthState === 'BLEEDING';
        const sMat = rig.supRing.material as THREE.MeshBasicMaterial;
        sMat.color.setHex(op.healthState === 'BLEEDING' ? 0xd81822 : 0xff8828);
        sMat.opacity = Math.min(0.9, 0.25 + (op.suppression / 100) * 0.7);
      }
    }

    // Dynamic crimson vignette when active operator is bleeding / pinned
    if (this.crimsonOverlayEl) {
      const bleedOrPin =
        activeOp &&
        (activeOp.healthState === 'BLEEDING' ||
          activeOp.healthState === 'DOWNED' ||
          activeOp.suppression >= 60);
      const pulse = bleedOrPin ? 0.32 + Math.sin(this.clockTime * 7) * 0.14 : 0;
      this.crimsonOverlayEl.style.opacity = pulse.toFixed(3);
      this.postPipeline.setVignetteDarkness(bleedOrPin ? 0.72 : 0.54);
    }

    // Sync Enemies
    for (const en of state.enemies) {
      let rig = this.enemyRigs.get(en.id);
      if (!rig) {
        rig = this.createCharacterRig(false, en.weaponId, en.archetype, en.isHvt, false);
        this.enemyRigs.set(en.id, rig);
      }
      if (!en.alive) {
        rig.root.visible = false;
        continue;
      }
      // Show enemy when spotted by players AND inside visible FoW (or ISR thermal sweep), or PLANNING brief
      const isrActive = !!state.isrDrone && state.isrDrone.active;
      const inIsr =
        isrActive &&
        state.isrDrone !== null &&
        Math.hypot(en.x - state.isrDrone.x, en.z - state.isrDrone.z) <= state.isrDrone.radius;
      const fowSees = state.phase === 'PLANNING' || inIsr || this.fow.isWorldPointVisible(en.x, en.z);
      const visible =
        state.phase === 'PLANNING' ||
        (fowSees && (en.spottedByPlayers || en.muzzleFlashTicks > 0 || en.elevation === 1 || inIsr));
      rig.root.visible = visible;
      if (!visible) continue;

      rig.root.position.set(en.x, en.y, en.z);
      rig.body.rotation.y = en.yaw;
      rig.animClock += dt;
      if (rig.lastOpticMode !== 'OFF') {
        rig.unitRig.setNvgMode('OFF');
        rig.lastOpticMode = 'OFF';
      }
      updateUnitAnimation(
        rig.unitRig,
        {
          stridePhase: en.stridePhase,
          moveIntensity: en.path.length > 0 ? 1 : 0,
          aimYaw: 0,
          recoil: en.muzzleFlashTicks > 0 ? Math.min(1, en.muzzleFlashTicks / 4) : 0,
          healthState: 'HEALTHY',
          pinned: en.alertState === 'SUPPRESSING',
          legWounded: false,
          armWounded: false,
          lungTrauma: false,
          dragging: false,
          draggingBody: false,
          medicKneel: false,
          reloadProgress: en.reloadTicksLeft > 0 ? 1 - Math.min(1, en.reloadTicksLeft / 40) : 0,
          jamClearProgress: 0,
          mounted: false,
          nvgMode: 'OFF',
          time: this.clockTime,
        },
        dt
      );
      rig.muzzleFlash.visible = en.muzzleFlashTicks > 0;
      if (en.muzzleFlashTicks === 2) {
        this.spawnShellCasing(en.x, en.y, en.z, en.yaw);
      }
      if (en.archetype === 'SVEST_RUSHER' && rig.unitRig.parts.strobeLight) {
        const blink = Math.sin(this.clockTime * 20 + en.x) > 0.1;
        rig.unitRig.parts.strobeLight.visible = blink;
        rig.unitRig.parts.strobeLight.scale.setScalar(blink ? 1.5 : 0.6);
      }
    }

    // Rebuild lightweight dynamic overlays (waypoints, tracers, smokes, explosions, pings, acoustic rings)
    this.syncDynamicOverlays(state, localPlayerId);
    this.syncCycle6SetPieces(state, dt);
    this.updateLosCone(state, localPlayerId);
    this.cutaway.update(this.camera, state.operators, this.arch.getWallMeshes(), dt);
    this.destruction.update(dt);
    this.updateShellCasings(dt);
    this.updateFlashLights(dt);
    this.gore.update(dt);
    this.goreMaster?.update(dt, state);
    this.nvgSystem.update(dt, state, this.renderer);
    this.volumetrics.update(dt, state, this.clockTime);
    this.dynamicLights.update(dt, state, this.clockTime, this.opticMode, this.isNight);
    this.perfAudit.clampShadowFrustum(this.sunLight, this.cameraRig.cameraTarget, 32);

    this.postPipeline.render();
    this.perfAudit.update(dt);
  }

  private syncCycle6SetPieces(state: SimState, _dt: number): void {
    // EW Jammers: pulse signal rings while alive, destroy visual when dead
    for (const j of state.ewJammers) {
      let mesh = this.ewJammerMeshes.get(j.id);
      if (!mesh) {
        mesh = this.rooftopFactory.createEWJammer(this.pbrRegistry, this.fow);
        mesh.position.set(j.x, j.elevation === 1 ? ROOF_HEIGHT : 0, j.z);
        this.mapGroup.add(mesh);
        this.ewJammerMeshes.set(j.id, mesh);
      }
      mesh.visible = j.alive;
      if (j.alive) {
        const ring = mesh.getObjectByName('signalRing');
        if (ring) {
          const pulse = 1 + Math.sin(this.clockTime * 6 + j.x) * 0.16;
          ring.scale.set(pulse, pulse, pulse);
          ring.rotation.z = this.clockTime * 2;
        }
      }
    }

    // Tactical chemlights: keep only live state entries visible
    const liveChem = new Set(state.chemlights.map((c) => c.id));
    for (const [id, mesh] of this.chemLightMeshes) {
      const alive = liveChem.has(id);
      mesh.visible = alive;
      if (alive) {
        const glow = mesh.children[0] as THREE.Mesh | undefined;
        if (glow) {
          const s = 1 + Math.sin(this.clockTime * 5 + mesh.position.x) * 0.12;
          glow.scale.setScalar(s);
        }
      }
    }

    // Hostages / wounded HVT
    for (const h of state.hostages) {
      const mesh = this.hostageMeshes.get(h.id);
      if (!mesh) continue;
      mesh.visible = h.alive;
      if (!h.alive) {
        mesh.rotation.z = Math.PI / 2;
      } else if (h.zipTied) {
        mesh.rotation.x = -0.18;
      }
    }

    // MQ-9 Reaper ISR orbit
    if (this.isrDroneVisual) {
      const isr = state.isrDrone;
      const active = !!isr && isr.active;
      this.isrDroneVisual.visible = active;
      if (isr && isr.active) {
        const ang = this.clockTime * 0.55 + state.tick * 0.008;
        this.isrDroneVisual.position.set(
          isr.x + Math.cos(ang) * isr.radius * 0.52,
          16.5 + Math.sin(ang * 2) * 0.7,
          isr.z + Math.sin(ang) * isr.radius * 0.52
        );
        this.isrDroneVisual.rotation.y = -ang;
      }
    }

    // AC-130 Spectre orbit silhouette
    if (this.ac130Visual) {
      const ac = state.ac130Orbit;
      const active = !!ac && ac.active;
      this.ac130Visual.visible = active;
      if (ac && ac.active) {
        const ang = this.clockTime * 0.16 + 0.4;
        const rad = 27;
        this.ac130Visual.position.set(30 + Math.cos(ang) * rad, 33, 30 + Math.sin(ang) * rad);
        this.ac130Visual.rotation.y = -ang + Math.PI / 2;
        this.ac130Visual.rotation.z = 0.12;
      }
    }
  }

  private syncDynamicOverlays(state: SimState, localPlayerId: string): void {
    // 1. Waypoint splines & aim-sector indicators
    this.clearGroup(this.pathLinesGroup);
    for (const op of state.operators) {
      if (op.healthState === 'KIA') continue;
      if (op.path.length > 0) {
        const pts = [
          new THREE.Vector3(op.x, op.y + 0.14, op.z),
          ...op.path.map(
            (w) => new THREE.Vector3(w.x, (w.elevation === 1 ? ROOF_HEIGHT : 0) + 0.14, w.z)
          ),
        ];
        const geo = new THREE.BufferGeometry().setFromPoints(pts);
        const mat = new THREE.LineBasicMaterial({
          color: op.playerId === localPlayerId ? 0xf2b949 : 0x52c4ff,
          transparent: true,
          opacity: 0.78,
        });
        this.pathLinesGroup.add(new THREE.Line(geo, mat));
      }
    }

    // 2. Tracers & RPG projectiles (single batched LineSegments draw call)
    this.clearGroup(this.tracerLinesGroup);
    {
      let segs = 0;
      for (const p of state.projectiles) {
        if (segs >= 96) break;
        const o = segs * 6;
        this.tracerPositions[o] = p.prevX;
        this.tracerPositions[o + 1] = p.prevY;
        this.tracerPositions[o + 2] = p.prevZ;
        this.tracerPositions[o + 3] = p.x;
        this.tracerPositions[o + 4] = p.y;
        this.tracerPositions[o + 5] = p.z;
        const cr = p.isRpg ? 1.0 : p.isOperator ? 1.0 : 1.0;
        const cg = p.isRpg ? 0.48 : p.isOperator ? 0.89 : 0.35;
        const cb = p.isRpg ? 0.14 : p.isOperator ? 0.54 : 0.21;
        for (let k = 0; k < 2; k++) {
          this.tracerColors[o + k * 3] = cr;
          this.tracerColors[o + k * 3 + 1] = cg;
          this.tracerColors[o + k * 3 + 2] = cb;
        }
        segs++;
      }
      this.tracerGeom.setDrawRange(0, segs * 2);
      const posAttr = this.tracerGeom.getAttribute('position') as THREE.BufferAttribute;
      const colAttr = this.tracerGeom.getAttribute('color') as THREE.BufferAttribute;
      posAttr.needsUpdate = true;
      colAttr.needsUpdate = true;
    }

    // 3. Volumetric-style Smoke Clouds
    this.clearGroup(this.smokeGroup);
    for (const s of state.smokes) {
      const alpha = Math.min(0.75, (s.ticksLeft / 60) * 0.75);
      const baseY = s.elevation === 1 ? ROOF_HEIGHT : 0;
      for (let i = 0; i < 4; i++) {
        const spMat = new THREE.SpriteMaterial({
          map: this.textures.smokePuffMap,
          transparent: true,
          opacity: alpha * (0.75 - i * 0.1),
          depthWrite: false,
          color: this.nvgEnabled ? 0x72d484 : 0xd9d2c5,
        });
        const sp = new THREE.Sprite(spMat);
        const ang = i * 1.57 + this.clockTime * 0.25;
        sp.position.set(
          s.x + Math.cos(ang) * 1.1,
          baseY + 1.2 + i * 0.55,
          s.z + Math.sin(ang) * 1.1
        );
        const sc = s.radius * (1.35 + i * 0.2);
        sp.scale.set(sc, sc, 1);
        this.smokeGroup.add(sp);
      }
    }

    // 4. Explosions & Flashbang Glare
    this.clearGroup(this.explosionGroup);
    for (const ex of state.explosions) {
      const t = 1 - ex.ticksLeft / 16;
      const rad = ex.radius * (0.25 + t * 0.85);
      const col = ex.kind === 'FLASHBANG' ? 0xffffff : 0xff8428;
      const sphere = new THREE.Mesh(
        new THREE.SphereGeometry(rad * 0.45, 10, 10),
        new THREE.MeshBasicMaterial({
          color: col,
          transparent: true,
          opacity: Math.max(0, 0.88 * (1 - t)),
        })
      );
      sphere.position.set(ex.x, ex.y + 0.4, ex.z);
      this.explosionGroup.add(sphere);
    }

    // 5. Red Expanding Acoustic Rings (single instanced draw call)
    this.clearGroup(this.ringGroup);
    {
      let rc = 0;
      for (const r of state.acousticRings) {
        if (!r.fromEnemy) continue;
        if (rc >= 96) break;
        const t = 1 - r.ticksLeft / 24;
        const rad = 0.8 + t * 4.2;
        this.dummy.position.set(r.x, 0.08, r.z);
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.set(rad, 1, rad);
        this.dummy.updateMatrix();
        this.ringInstanced.setMatrixAt(rc, this.dummy.matrix);
        rc++;
      }
      this.ringInstanced.count = rc;
      this.ringInstanced.instanceMatrix.needsUpdate = true;
    }

    // 6. Co-op Tactical Pings
    this.clearGroup(this.pingGroup);
    for (const p of state.pings) {
      const y = p.elevation === 1 ? ROOF_HEIGHT + 0.1 : 0.1;
      const geo = new THREE.RingGeometry(0.45, 0.7, 16);
      geo.rotateX(-Math.PI / 2);
      const mesh = new THREE.Mesh(
        geo,
        new THREE.MeshBasicMaterial({
          color: 0x38e4ff,
          transparent: true,
          opacity: 0.85,
          side: THREE.DoubleSide,
        })
      );
      mesh.position.set(p.x, y, p.z);
      this.pingGroup.add(mesh);
      const pillar = new THREE.Mesh(
        new THREE.CylinderGeometry(0.05, 0.05, 2.2, 6),
        new THREE.MeshBasicMaterial({ color: 0x38e4ff, transparent: true, opacity: 0.7 })
      );
      pillar.position.set(p.x, y + 1.1, p.z);
      this.pingGroup.add(pillar);
    }

    // 7. Armed Claymores + Laser Trip Arc
    this.clearGroup(this.claymoreGroup);
    for (const c of state.claymores) {
      if (c.detonated) continue;
      const y = c.elevation === 1 ? ROOF_HEIGHT + 0.12 : 0.12;
      const box = new THREE.Mesh(
        new THREE.BoxGeometry(0.32, 0.18, 0.1),
        new THREE.MeshStandardMaterial({ color: 0x384d2d, roughness: 0.6 })
      );
      box.position.set(c.x, y, c.z);
      box.rotation.y = Math.atan2(c.dirX, c.dirZ);
      this.claymoreGroup.add(box);

      const yaw = Math.atan2(c.dirX, c.dirZ);
      const p0 = new THREE.Vector3(c.x, y + 0.05, c.z);
      const p1 = new THREE.Vector3(
        c.x + Math.sin(yaw - 0.5) * 4.5,
        y + 0.05,
        c.z + Math.cos(yaw - 0.5) * 4.5
      );
      const p2 = new THREE.Vector3(
        c.x + Math.sin(yaw + 0.5) * 4.5,
        y + 0.05,
        c.z + Math.cos(yaw + 0.5) * 4.5
      );
      const lineGeo = new THREE.BufferGeometry().setFromPoints([p1, p0, p2]);
      const line = new THREE.Line(
        lineGeo,
        new THREE.LineBasicMaterial({ color: 0xff3b2f, transparent: true, opacity: 0.55 })
      );
      this.claymoreGroup.add(line);
    }

    // 8. Dynamic Set-Pieces: Fire Pools, CAS Little Bird Strafe Curtain, Flares, Wall C4, Burning Plumes, Sniper Glint, OpFor IEDs
    this.clearGroup(this.dynamicFxGroup);
    for (const fp of state.firePools) {
      const y = fp.elevation === 1 ? ROOF_HEIGHT + 0.08 : 0.08;
      const flick = 0.88 + Math.sin(this.clockTime * 16 + fp.x) * 0.14;
      // Layered ember glow + billowing fiery sprites (replaces flat single orange disc)
      const ember = new THREE.Mesh(
        new THREE.CircleGeometry(fp.radius * 0.65 * flick, 14),
        new THREE.MeshBasicMaterial({
          map: this.textures.smokePuffMap,
          color: 0xff5a12,
          transparent: true,
          opacity: 0.72,
          depthWrite: false,
          side: THREE.DoubleSide,
        })
      );
      ember.rotation.x = -Math.PI / 2;
      ember.position.set(fp.x, y, fp.z);
      this.dynamicFxGroup.add(ember);

      for (let k = 0; k < 3; k++) {
        const ang = k * 2.1 + this.clockTime * 1.4;
        const sp = new THREE.Sprite(
          new THREE.SpriteMaterial({
            map: this.textures.smokePuffMap,
            color: k === 0 ? 0xffc842 : k === 1 ? 0xff6a18 : 0x3b2c24,
            transparent: true,
            opacity: k === 2 ? 0.48 : 0.74,
            depthWrite: false,
          })
        );
        sp.position.set(
          fp.x + Math.cos(ang) * fp.radius * 0.25,
          y + 0.45 + k * 0.55 + Math.sin(this.clockTime * 9 + k) * 0.12,
          fp.z + Math.sin(ang) * fp.radius * 0.25
        );
        const sc = fp.radius * (0.7 + k * 0.22);
        sp.scale.set(sc, sc * 1.15, 1);
        this.dynamicFxGroup.add(sp);
      }
    }

    for (const run of state.casRuns) {
      // Strafe vector ground warning line
      const lineGeo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(run.startX, 0.16, run.startZ),
        new THREE.Vector3(run.endX, 0.16, run.endZ),
      ]);
      this.dynamicFxGroup.add(
        new THREE.Line(
          lineGeo,
          new THREE.LineBasicMaterial({ color: run.countdownTicks > 0 ? 0xffaa28 : 0xff3b2f })
        )
      );
      if (run.countdownTicks <= 0) {
        const sx = run.startX + (run.endX - run.startX) * run.progress;
        const sz = run.startZ + (run.endZ - run.startZ) * run.progress;
        // Procedural Little Bird AH-6 shadow sweeping across vector + twin M134 minigun tracer curtains!
        const shadow = new THREE.Mesh(
          new THREE.CircleGeometry(2.6, 12),
          new THREE.MeshBasicMaterial({ color: 0x050505, transparent: true, opacity: 0.55 })
        );
        shadow.rotation.x = -Math.PI / 2;
        shadow.position.set(sx + 1.5, 0.12, sz + 1.5);
        this.dynamicFxGroup.add(shadow);

        for (const offset of [-0.7, 0.7]) {
          const tGeo = new THREE.BufferGeometry().setFromPoints([
            new THREE.Vector3(sx + offset + 5.5, 16, sz + 5.5),
            new THREE.Vector3(sx + offset, 0.2, sz),
          ]);
          this.dynamicFxGroup.add(
            new THREE.Line(tGeo, new THREE.LineBasicMaterial({ color: 0xffdf6b }))
          );
        }
      }
    }

    for (const f of state.flares) {
      const orb = new THREE.Mesh(
        new THREE.SphereGeometry(0.32, 8, 8),
        new THREE.MeshBasicMaterial({ color: 0xfff5c0 })
      );
      orb.position.set(f.x, f.y, f.z);
      this.dynamicFxGroup.add(orb);
    }

    for (const c4 of state.wallC4Charges) {
      const blink = Math.floor(this.clockTime * 12) % 2 === 0;
      const box = new THREE.Mesh(
        new THREE.BoxGeometry(0.28, 0.22, 0.28),
        new THREE.MeshBasicMaterial({ color: blink ? 0xff2c24 : 0x551815 })
      );
      box.position.set(c4.x, 1.15, c4.z);
      this.dynamicFxGroup.add(box);
    }

    for (const ied of state.map.ieds) {
      if (!ied.armed || ied.disarmed || ied.detonated) continue;
      const wire = new THREE.Mesh(
        new THREE.BoxGeometry(0.9, 0.05, 0.05),
        new THREE.MeshBasicMaterial({ color: 0xff4238 })
      );
      wire.position.set(ied.x, 0.22, ied.z);
      this.dynamicFxGroup.add(wire);
    }

    // Counter-Sniper scope lens glint telegraphing
    for (const en of state.enemies) {
      if (en.alive && en.lensGlintTicks && en.lensGlintTicks > 0) {
        const glint = new THREE.Mesh(
          new THREE.OctahedronGeometry(0.28, 0),
          new THREE.MeshBasicMaterial({ color: 0xe6fbff })
        );
        glint.position.set(en.x, en.y + 1.48, en.z);
        this.dynamicFxGroup.add(glint);
      }
    }

    // Cycle 6: ISR Reaper thermal sweep circle + cyan diamond tags on revealed contacts
    if (state.isrDrone && state.isrDrone.active) {
      const isr = state.isrDrone;
      const ringGeo = new THREE.RingGeometry(isr.radius - 0.18, isr.radius, 48);
      ringGeo.rotateX(-Math.PI / 2);
      const ring = new THREE.Mesh(
        ringGeo,
        new THREE.MeshBasicMaterial({
          color: 0x6ee8ff,
          transparent: true,
          opacity: 0.35 + Math.sin(this.clockTime * 5) * 0.12,
          side: THREE.DoubleSide,
          depthWrite: false,
        })
      );
      ring.position.set(isr.x, 0.14, isr.z);
      this.dynamicFxGroup.add(ring);
      for (const en of state.enemies) {
        if (!en.alive || !en.spottedByPlayers) continue;
        if (Math.hypot(en.x - isr.x, en.z - isr.z) > isr.radius) continue;
        const diamond = new THREE.Mesh(
          new THREE.OctahedronGeometry(0.24, 0),
          new THREE.MeshBasicMaterial({ color: 0x8ff4ff })
        );
        diamond.position.set(en.x, en.y + 2.1 + Math.sin(this.clockTime * 5 + en.x) * 0.08, en.z);
        this.dynamicFxGroup.add(diamond);
      }
    }

    // Cycle 6: OpFor mortar incoming telegraph (2.2s high-pitched whistle + red pulsing impact ring/bracket)
    for (const m of state.mortarShells) {
      const baseY = (m.elevation === 1 ? ROOF_HEIGHT : 0) + 0.1;
      const pulse = 1 + Math.sin(this.clockTime * 18) * 0.10;
      const ringGeo = new THREE.RingGeometry(m.radius * 0.86, m.radius, 32);
      ringGeo.rotateX(-Math.PI / 2);
      const ring = new THREE.Mesh(
        ringGeo,
        new THREE.MeshBasicMaterial({
          color: 0xff3524,
          transparent: true,
          opacity: 0.72,
          side: THREE.DoubleSide,
          depthWrite: false,
        })
      );
      ring.position.set(m.x, baseY, m.z);
      ring.scale.set(pulse, pulse, pulse);
      this.dynamicFxGroup.add(ring);
      // crosshair brackets
      const armMat = new THREE.MeshBasicMaterial({ color: 0xff3524, transparent: true, opacity: 0.9 });
      for (const [dx, dz] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        const arm = new THREE.Mesh(
          new THREE.BoxGeometry(dx !== 0 ? 0.9 : 0.1, 0.06, dz !== 0 ? 0.9 : 0.1),
          armMat
        );
        arm.position.set(m.x + dx * (m.radius + 0.35), baseY + 0.05, m.z + dz * (m.radius + 0.35));
        this.dynamicFxGroup.add(arm);
      }
      const t = 1 - Math.max(0, m.ticksLeft) / Math.max(1, m.totalTicks);
      const shell = new THREE.Mesh(
        new THREE.SphereGeometry(0.22, 6, 6),
        new THREE.MeshBasicMaterial({ color: 0xd9d2c5 })
      );
      shell.position.set(m.x, baseY + 1 + (1 - t) * 18, m.z);
      this.dynamicFxGroup.add(shell);
    }

    // Cycle 6: AC-130 / A-10 / JDAM airstrike telegraphs & inbound shells
    for (const s of state.airstrikes) {
      const baseY = (s.elevation === 1 ? ROOF_HEIGHT : 0) + 0.12;
      if (s.kind === 'A10_BRRRT') {
        const half = A10_STRAFE_LEN_HALF;
        const x0 = s.x - s.dirX * half;
        const z0 = s.z - s.dirZ * half;
        const x1 = s.x + s.dirX * half;
        const z1 = s.z + s.dirZ * half;
        const lineGeo = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(x0, baseY, z0),
          new THREE.Vector3(x1, baseY, z1),
        ]);
        this.dynamicFxGroup.add(
          new THREE.Line(
            lineGeo,
            new THREE.LineBasicMaterial({ color: s.triggered ? 0xffc24a : 0xff3b2f })
          )
        );
        // strafe impact puffs along line as strike progresses
        if (s.triggered) {
          const amt = 1 - Math.max(0, s.ticksLeft) / 70;
          for (let k = -2; k <= 2; k++) {
            const px = s.x + s.dirX * (k * (half / 2.5)) * Math.min(1, amt * 1.6);
            const pz = s.z + s.dirZ * (k * (half / 2.5)) * Math.min(1, amt * 1.6);
            const tracer = new THREE.Mesh(
              new THREE.CylinderGeometry(0.05, 0.05, 5.5, 5),
              new THREE.MeshBasicMaterial({ color: 0xffd27a, transparent: true, opacity: 0.85 })
            );
            tracer.position.set(px, baseY + 2.6, pz);
            tracer.rotation.z = Math.atan2(s.dirX, s.dirZ);
            this.dynamicFxGroup.add(tracer);
          }
        }
      } else {
        // JDAM / AC-130 target reticle + inbound tracer/bomb
        const col = s.kind === 'F16_JDAM' ? 0xff4a2e : s.kind === 'AC130_105MM' ? 0xff8c32 : 0xffc24a;
        const rad = s.kind === 'F16_JDAM' ? 4.2 : s.kind === 'AC130_105MM' ? AC130_105_RING : 1.8;
        const ringGeo = new THREE.RingGeometry(rad * 0.86, rad, 28);
        ringGeo.rotateX(-Math.PI / 2);
        const ring = new THREE.Mesh(
          ringGeo,
          new THREE.MeshBasicMaterial({
            color: col,
            transparent: true,
            opacity: s.triggered ? 0.45 : 0.78 + Math.sin(this.clockTime * 14) * 0.15,
            side: THREE.DoubleSide,
            depthWrite: false,
          })
        );
        ring.position.set(s.x, baseY, s.z);
        this.dynamicFxGroup.add(ring);
        if (!s.triggered) {
          // descending inbound ordnance marker from high above
          const total = Math.max(1, s.kind === 'F16_JDAM' ? 36 : s.kind === 'AC130_105MM' ? 64 : s.kind === 'AC130_40MM' ? 14 : 6);
          const progress = 1 - Math.max(0, s.countdownTicks) / total;
          const ord = new THREE.Mesh(
            new THREE.ConeGeometry(0.28, 1.4, 6),
            new THREE.MeshBasicMaterial({ color: col })
          );
          ord.position.set(s.x, baseY + 0.6 + (1 - progress) * 20, s.z);
          ord.rotation.x = Math.PI;
          this.dynamicFxGroup.add(ord);
          const streak = new THREE.Line(
            new THREE.BufferGeometry().setFromPoints([
              new THREE.Vector3(s.x, ord.position.y, s.z),
              new THREE.Vector3(s.x, ord.position.y + 5, s.z),
            ]),
            new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: 0.7 })
          );
          this.dynamicFxGroup.add(streak);
        }
      }
    }
    if (state.ac130Orbit && state.ac130Orbit.active) {
      // gunship lateral fire streak when last shot recently fired
      const since = state.tick - state.ac130Orbit.lastFireTick;
      if (since >= 0 && since < 6) {
        const beam = new THREE.Mesh(
          new THREE.CylinderGeometry(0.08, 0.08, 22, 5),
          new THREE.MeshBasicMaterial({ color: 0xffd27a, transparent: true, opacity: 0.55 })
        );
        beam.position.set(30, 30, 30);
        beam.rotation.z = 0.8;
        this.dynamicFxGroup.add(beam);
      }
    }
  }

  private updateShellCasings(dt: number): void {
    let dirty = false;
    for (let i = 0; i < this.casings.length; i++) {
      const c = this.casings[i];
      if (!c.active || c.settled) continue;
      c.vy -= 15 * dt;
      c.x += c.vx * dt;
      c.y += c.vy * dt;
      c.z += c.vz * dt;
      c.rx += 14 * dt;
      c.ry += 11 * dt;
      if (c.y <= c.floorY) {
        c.y = c.floorY;
        c.vy = -c.vy * 0.35;
        c.vx *= 0.5;
        c.vz *= 0.5;
        if (Math.abs(c.vy) < 0.3) c.settled = true;
      }
      this.dummy.position.set(c.x, c.y, c.z);
      this.dummy.rotation.set(c.rx, c.ry, c.rz);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      this.casingMesh.setMatrixAt(i, this.dummy.matrix);
      dirty = true;
    }
    if (dirty) this.casingMesh.instanceMatrix.needsUpdate = true;
  }

  private updateFlashLights(dt: number): void {
    for (const s of this.flashPool) {
      if (s.ttl <= 0) continue;
      s.ttl = Math.max(0, s.ttl - dt);
      s.light.intensity = s.baseIntensity * (s.ttl / s.maxTtl);
    }
  }

  private clearGroup(g: THREE.Group): void {
    const geos = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    const collect = (obj: THREE.Object3D): void => {
      obj.traverse((child) => {
        const mesh = child as THREE.Mesh;
        if (mesh.geometry) geos.add(mesh.geometry);
        const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((m) => mats.add(m));
        else if (mat) mats.add(mat);
      });
    };
    while (g.children.length > 0) {
      const child = g.children[0];
      g.remove(child);
      collect(child);
    }
    // Avoid disposing shared registry CanvasTextures (materials only reference them)
    geos.forEach((geo) => geo.dispose());
    mats.forEach((mat) => mat.dispose());
  }
}

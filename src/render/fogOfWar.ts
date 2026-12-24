import * as THREE from 'three';
import type { FogOfWarAPI } from './contracts';
import { raycastLOS } from '../sim/nav';
import type { SimOperator, SimState } from '../sim/types';

// ============================================================================
// Fog of War — Door Kickers 2 style dark shroud
// 512x512 CPU visibility mask (raycast LOS fans + ISR disc) injected into
// standard materials via onBeforeCompile. White = visible, black = unseen.
// ============================================================================

const MASK_SIZE = 512;
const RAY_COUNT = 64;
const SIGHT_RANGE = 17; // world units (~8.5 tiles)
const SELF_HALO_RADIUS = 2.2; // guaranteed lit bubble around each operator
const EDGE_BLUR_PX = 3; // soft grey feather on shroud edges
const FOW_CACHE_KEY = 'sandline-fow-v1';
const INJECT_FLAG = '__sandlineFowInjected';

interface FowShaderUniforms {
  fowMask: { value: THREE.Texture };
  fowBounds: { value: THREE.Vector4 };
  fowEnabled: { value: number };
}

function isLivingOperator(op: SimOperator): boolean {
  return op.healthState !== 'KIA';
}

export function createFogOfWar(worldSize = 60): FogOfWarAPI {
  // --- Mask canvases -------------------------------------------------------
  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = MASK_SIZE;
  maskCanvas.height = MASK_SIZE;
  const maskCtxOrNull = maskCanvas.getContext('2d');
  if (!maskCtxOrNull) throw new Error('FogOfWar: unable to acquire 2D mask context');
  const maskCtx: CanvasRenderingContext2D = maskCtxOrNull;

  // Offscreen sharp-visibility layer; blurred onto the mask for soft edges.
  const visCanvas = document.createElement('canvas');
  visCanvas.width = MASK_SIZE;
  visCanvas.height = MASK_SIZE;
  const visCtxOrNull = visCanvas.getContext('2d');
  if (!visCtxOrNull) throw new Error('FogOfWar: unable to acquire 2D visibility context');
  const visCtx: CanvasRenderingContext2D = visCtxOrNull;

  const maskTexture = new THREE.CanvasTexture(maskCanvas);
  maskTexture.minFilter = THREE.LinearFilter;
  maskTexture.magFilter = THREE.LinearFilter;
  maskTexture.wrapS = THREE.ClampToEdgeWrapping;
  maskTexture.wrapT = THREE.ClampToEdgeWrapping;
  maskTexture.colorSpace = THREE.NoColorSpace;
  maskTexture.generateMipmaps = false;
  // Canvas row 0 (z = minZ) must map to v = 0 so shader XZ->UV is direct.
  maskTexture.flipY = false;
  maskTexture.needsUpdate = true;

  const worldBounds = new THREE.Vector4(0, 0, worldSize, worldSize);

  // Shared uniform objects: every injected material references these, so a
  // single update in updateFromSim propagates to all programs.
  const fowUniforms: FowShaderUniforms = {
    fowMask: { value: maskTexture },
    fowBounds: { value: worldBounds },
    fowEnabled: { value: 1.0 },
  };

  let lastState: SimState | null = null;
  let lastIsr: { x: number; z: number; r: number } | null = null;

  const toCanvasX = (x: number): number => ((x - worldBounds.x) / worldBounds.z) * MASK_SIZE;
  const toCanvasY = (z: number): number => ((z - worldBounds.y) / worldBounds.w) * MASK_SIZE;
  const toCanvasScale = (r: number): number => (r / worldBounds.z) * MASK_SIZE;

  // --- Visibility painting -------------------------------------------------

  function paintOperatorFan(op: SimOperator, state: SimState): void {
    const cx = toCanvasX(op.x);
    const cy = toCanvasY(op.z);
    const from = { x: op.x, z: op.z, elevation: op.elevation };

    // 360-degree LOS fan; blocked rays terminate at the wall/door/smoke hit.
    visCtx.fillStyle = '#ffffff';
    visCtx.beginPath();
    for (let i = 0; i < RAY_COUNT; i++) {
      const ang = (i / RAY_COUNT) * Math.PI * 2;
      const tx = op.x + Math.cos(ang) * SIGHT_RANGE;
      const tz = op.z + Math.sin(ang) * SIGHT_RANGE;
      const hit = raycastLOS(
        state.map,
        from,
        { x: tx, z: tz, elevation: op.elevation },
        state.smokes,
        true,
        state.interactables
      );
      const ex = toCanvasX(hit.blocked ? hit.hitX : tx);
      const ey = toCanvasY(hit.blocked ? hit.hitZ : tz);
      if (i === 0) visCtx.moveTo(ex, ey);
      else visCtx.lineTo(ex, ey);
    }
    visCtx.closePath();
    visCtx.fill();

    // Soft radial halo guarantees the operator's own footprint stays lit.
    const haloR = toCanvasScale(SELF_HALO_RADIUS);
    const halo = visCtx.createRadialGradient(cx, cy, 0, cx, cy, haloR);
    halo.addColorStop(0, 'rgba(255,255,255,1)');
    halo.addColorStop(0.6, 'rgba(255,255,255,1)');
    halo.addColorStop(1, 'rgba(255,255,255,0)');
    visCtx.fillStyle = halo;
    visCtx.beginPath();
    visCtx.arc(cx, cy, haloR, 0, Math.PI * 2);
    visCtx.fill();
  }

  function paintIsrDisc(isr: { x: number; z: number; r: number }): void {
    const cx = toCanvasX(isr.x);
    const cy = toCanvasY(isr.z);
    const r = toCanvasScale(isr.r);
    if (r <= 0) return;
    const grad = visCtx.createRadialGradient(cx, cy, 0, cx, cy, r);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.72, 'rgba(255,255,255,1)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    visCtx.fillStyle = grad;
    visCtx.beginPath();
    visCtx.arc(cx, cy, r, 0, Math.PI * 2);
    visCtx.fill();
  }

  function rebuildMask(state: SimState, isr: { x: number; z: number; r: number } | null): void {
    if (state.phase === 'PLANNING') {
      // Full visibility while planning so the player can read the whole map.
      maskCtx.filter = 'none';
      maskCtx.fillStyle = '#ffffff';
      maskCtx.fillRect(0, 0, MASK_SIZE, MASK_SIZE);
      maskTexture.needsUpdate = true;
      return;
    }

    // Sharp visibility layer: black base + white LOS polygons / ISR disc.
    visCtx.filter = 'none';
    visCtx.globalCompositeOperation = 'source-over';
    visCtx.fillStyle = '#000000';
    visCtx.fillRect(0, 0, MASK_SIZE, MASK_SIZE);

    // Team-shared squad vision: every living operator contributes.
    for (const op of state.operators) {
      if (!isLivingOperator(op)) continue;
      paintOperatorFan(op, state);
    }
    if (isr) paintIsrDisc(isr);

    // Composite with a blur for the soft grey feathered shroud edge.
    maskCtx.filter = 'none';
    maskCtx.fillStyle = '#000000';
    maskCtx.fillRect(0, 0, MASK_SIZE, MASK_SIZE);
    maskCtx.filter = `blur(${EDGE_BLUR_PX}px)`;
    maskCtx.drawImage(visCanvas, 0, 0);
    maskCtx.filter = 'none';

    maskTexture.needsUpdate = true;
  }

  // --- API ------------------------------------------------------------------

  function updateFromSim(
    state: SimState,
    renderer: THREE.WebGLRenderer,
    isrCircle?: { x: number; z: number; r: number }
  ): void {
    lastState = state;
    lastIsr = isrCircle ?? null;

    rebuildMask(state, lastIsr);

    // Keep shared uniforms current (mask object identity is stable, but be
    // explicit so any future texture swap propagates to injected materials).
    fowUniforms.fowMask.value = maskTexture;
    fowUniforms.fowBounds.value = worldBounds;
    fowUniforms.fowEnabled.value = 1.0;

    // Push the canvas to the GPU immediately so the first frame is correct.
    renderer.initTexture(maskTexture);
  }

  function isWorldPointVisible(x: number, z: number): boolean {
    if (!lastState) return false;
    if (lastState.phase === 'PLANNING') return true;

    // Outside the tracked world bounds is never visible.
    if (
      x < worldBounds.x ||
      z < worldBounds.y ||
      x > worldBounds.x + worldBounds.z ||
      z > worldBounds.y + worldBounds.w
    ) {
      return false;
    }

    // Stored ISR recon disc.
    if (lastIsr) {
      const dx = x - lastIsr.x;
      const dz = z - lastIsr.z;
      if (dx * dx + dz * dz <= lastIsr.r * lastIsr.r) return true;
    }

    // Squad-shared LOS from any living operator.
    for (const op of lastState.operators) {
      if (!isLivingOperator(op)) continue;
      const dx = x - op.x;
      const dz = z - op.z;
      const distSq = dx * dx + dz * dz;
      if (distSq > SIGHT_RANGE * SIGHT_RANGE) continue;
      if (distSq <= SELF_HALO_RADIUS * SELF_HALO_RADIUS) return true;
      const hit = raycastLOS(
        lastState.map,
        { x: op.x, z: op.z, elevation: op.elevation },
        { x, z, elevation: op.elevation },
        lastState.smokes,
        true,
        lastState.interactables
      );
      if (!hit.blocked) return true;
    }
    return false;
  }

  function injectIntoMaterial(mat: THREE.MeshStandardMaterial): void {
    const userData = mat.userData as Record<string, unknown>;
    if (userData[INJECT_FLAG] === true) return;
    Object.defineProperty(userData, INJECT_FLAG, {
      value: true,
      enumerable: false,
      writable: false,
      configurable: false,
    });

    mat.onBeforeCompile = (shader): void => {
      shader.uniforms.fowMask = fowUniforms.fowMask;
      shader.uniforms.fowBounds = fowUniforms.fowBounds;
      shader.uniforms.fowEnabled = fowUniforms.fowEnabled;

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          '#include <common>\nvarying vec3 vFowWorldPos;'
        )
        .replace(
          '#include <worldpos_vertex>',
          '#include <worldpos_vertex>\nvFowWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;'
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          [
            '#include <common>',
            'uniform sampler2D fowMask;',
            'uniform vec4 fowBounds;',
            'uniform float fowEnabled;',
            'varying vec3 vFowWorldPos;',
          ].join('\n')
        )
        .replace(
          '#include <color_fragment>',
          [
            '#include <color_fragment>',
            '{',
            '  vec2 fowUV = (vFowWorldPos.xz - fowBounds.xy) / max(fowBounds.zw, vec2(1e-5));',
            '  float fowVis = texture2D(fowMask, clamp(fowUV, vec2(0.0), vec2(1.0))).r;',
            '  fowVis = mix(1.0, fowVis, clamp(fowEnabled, 0.0, 1.0));',
            '  float fowLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));',
            '  vec3 fowGloom = fowLuma * vec3(0.20, 0.22, 0.26) * 0.85 + vec3(0.008, 0.010, 0.012);',
            '  diffuseColor.rgb = mix(fowGloom, diffuseColor.rgb, fowVis);',
            '}',
          ].join('\n')
        );
    };

    mat.customProgramCacheKey = (): string => FOW_CACHE_KEY;
    mat.needsUpdate = true; // first injection only — flag guards re-entry
  }

  return {
    maskTexture,
    worldBounds,
    updateFromSim,
    isWorldPointVisible,
    injectIntoMaterial,
  };
}

/**
 * Cycle 5 — B1: Post-processing pipeline.
 *
 * RenderPass -> N8AOPostPass (guarded, auto-fallback) -> single merged
 * EffectPass(bloom, toneMapping, colorGrade, vignette, noise, smaa).
 *
 * The directional sun + 4096x4096 PCFSoftShadowMap setup is owned by the
 * scene; this pipeline only renders. No Math.random anywhere in this file.
 */

import * as THREE from 'three';
import {
  BlendFunction,
  BloomEffect,
  BrightnessContrastEffect,
  EffectComposer,
  EffectPass,
  HueSaturationEffect,
  NoiseEffect,
  RenderPass,
  SMAAEffect,
  SMAAPreset,
  ToneMappingEffect,
  ToneMappingMode,
  VignetteEffect,
} from 'postprocessing';
import type { Effect, Pass } from 'postprocessing';
// n8ao ships without TypeScript declarations; the static import is untyped.
// @ts-ignore -- no type declarations published for n8ao
import { N8AOPostPass } from 'n8ao';
import type { PostPipelineAPI } from './types';

/** Minimal structural contract for the untyped n8ao post pass. */
interface N8AOPassLike {
  enabled: boolean;
  configuration: {
    aoRadius: number;
    intensity: number;
    distanceFalloff: number;
    halfRes: boolean;
    gammaCorrection: boolean;
  };
  setQualityMode?: (mode: 'Performance' | 'Low' | 'Medium' | 'High' | 'Ultra') => void;
  setSize(width: number, height: number): void;
  dispose(): void;
}

export interface PostPipeline extends PostPipelineAPI {
  /** True when AO is unavailable (creation failed) or disabled via quality fallback. */
  isN8AOFallback(): boolean;
}

export function createPostPipeline(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.OrthographicCamera,
  width: number,
  height: number,
): PostPipeline {
  // HDR buffers on WebGL2; LDR fallback keeps SwiftShader / WebGL1 alive.
  const frameBufferType = renderer.capabilities.isWebGL2
    ? THREE.HalfFloatType
    : THREE.UnsignedByteType;

  const composer = new EffectComposer(renderer, { frameBufferType });

  // The ToneMappingEffect below is the sole tone mapper; disable the
  // renderer's built-in tone mapping to avoid double application.
  renderer.toneMapping = THREE.NoToneMapping;

  // --- Pass 1: scene render (sun shadows are configured by the scene) ------
  const renderPass = new RenderPass(scene, camera);
  composer.addPass(renderPass);

  // --- Pass 2: N8AO (must follow a RenderPass). Guarded auto-fallback. -----
  let n8aoPass: N8AOPassLike | null = null;
  let n8aoActive = false;
  try {
    const pass = new N8AOPostPass(scene, camera, width, height) as N8AOPassLike;
    pass.setQualityMode?.('Medium');
    pass.configuration.aoRadius = 1.6;
    pass.configuration.intensity = 2.2;
    pass.configuration.distanceFalloff = 1.0;
    pass.configuration.halfRes = true;
    // gammaCorrection is handled automatically by n8ao (autosetGamma).
    composer.addPass(pass as unknown as Pass);
    n8aoPass = pass;
    n8aoActive = true;
  } catch (error) {
    // SwiftShader / WebGL1 or missing float-target support: run without AO.
    console.warn('[postPipeline] N8AO unavailable, continuing without AO:', error);
    n8aoPass = null;
    n8aoActive = false;
  }

  // --- Pass 3: single merged effect pass ----------------------------------
  // Order matters: bloom operates on linear HDR *before* tone mapping so the
  // tone mapper never feeds the bloom threshold.
  const bloom = new BloomEffect({
    luminanceThreshold: 0.88,
    intensity: 0.78,
    mipmapBlur: true,
  });

  const toneMapping = new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC });

  // Subtle bleached-ochre / slate grade: desaturate, then lift contrast.
  const hueSaturation = new HueSaturationEffect({ saturation: -0.12 });
  const brightnessContrast = new BrightnessContrastEffect({ contrast: 0.08 });

  const vignette = new VignetteEffect({ eskil: false, offset: 0.28, darkness: 0.56 });

  const noise = new NoiseEffect({ blendFunction: BlendFunction.SOFT_LIGHT });
  noise.blendMode.opacity.value = 0.07;

  const effects: Effect[] = [
    bloom,
    toneMapping,
    hueSaturation,
    brightnessContrast,
    vignette,
    noise,
  ];

  // SMAA is optional: omit it entirely if construction fails on this GPU.
  try {
    effects.push(new SMAAEffect({ preset: SMAAPreset.HIGH }));
  } catch (error) {
    console.warn('[postPipeline] SMAA unavailable, continuing without AA:', error);
  }

  const effectPass = new EffectPass(camera, ...effects);
  composer.addPass(effectPass);

  // --- Runtime controls ----------------------------------------------------
  let baseBloomIntensity = 0.78;
  let qualityFallback = false;
  let disposed = false;

  return {
    composer: composer as unknown,

    render(): void {
      if (disposed) return;
      composer.render();
    },

    setSize(w: number, h: number): void {
      if (disposed) return;
      // Propagates to every pass, including the n8ao pass when present.
      composer.setSize(w, h);
    },

    setVignetteDarkness(value: number): void {
      vignette.darkness = value;
    },

    setBloomIntensity(value: number): void {
      baseBloomIntensity = value;
      bloom.intensity = baseBloomIntensity;
    },

    setNoiseOpacity(value: number): void {
      noise.blendMode.opacity.value = value;
    },

    setQualityFallback(fallback: boolean): void {
      qualityFallback = fallback;
      if (n8aoPass) {
        n8aoPass.enabled = !fallback;
        n8aoActive = !fallback;
      }
    },

    isN8AOFallback(): boolean {
      return !n8aoActive || qualityFallback;
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      try {
        // EffectComposer.dispose() disposes the composer and all its passes
        // (RenderPass, n8ao, and the merged EffectPass incl. its effects).
        composer.dispose();
      } catch (error) {
        console.warn('[postPipeline] composer dispose failed:', error);
      }
      n8aoPass = null;
      n8aoActive = false;
    },
  };
}

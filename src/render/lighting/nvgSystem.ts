import * as THREE from 'three';
import type { SimState } from '../../sim/types';
import type { NVGSystemAPI, OpticMode } from './types';

// ============================================================================
// TRI-MODE TACTICAL OPTICS — NVG P43 / P45 + FLIR WHITE-HOT
// CSS-filter post look on the canvas + fixed DOM overlays (vignette, scanlines,
// FLIR reticle HUD, mode label). No shader passes, no CSS file dependency.
// ============================================================================

const FILTERS: Record<OpticMode, string> = {
  OFF: '',
  NVG_GREEN: 'contrast(1.28) saturate(0.35) sepia(1) hue-rotate(55deg) brightness(0.95)',
  NVG_WHITE: 'grayscale(1) contrast(1.5) brightness(1.08)',
  FLIR_THERMAL: 'grayscale(1) contrast(1.9) invert(0.88) brightness(1.05)',
};

const MODE_ORDER: OpticMode[] = ['OFF', 'NVG_GREEN', 'NVG_WHITE', 'FLIR_THERMAL'];

interface ScenePreset {
  bg: number;
  fog: number;
  fogDensity: number;
  sun: number;
  sunIntensity: number;
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  map: number;
}

const PRESETS: Record<Exclude<OpticMode, 'OFF'>, ScenePreset> = {
  NVG_GREEN: {
    bg: 0x05170a, fog: 0x0c3515, fogDensity: 0.008,
    sun: 0x88ff9e, sunIntensity: 2.05,
    hemiSky: 0x7aff94, hemiGround: 0x16441d, hemiIntensity: 1.25,
    map: 0xa8ffb4,
  },
  NVG_WHITE: {
    bg: 0x0a0d10, fog: 0x1a2228, fogDensity: 0.008,
    sun: 0xe6f2ff, sunIntensity: 2.15,
    hemiSky: 0xbfd0e0, hemiGround: 0x20262c, hemiIntensity: 1.1,
    map: 0xe8f4ff,
  },
  FLIR_THERMAL: {
    bg: 0x05070a, fog: 0x0a1016, fogDensity: 0.006,
    sun: 0x9fb0bd, sunIntensity: 1.15,
    hemiSky: 0x5a6b78, hemiGround: 0x10141a, hemiIntensity: 0.55,
    map: 0xd8e6f0,
  },
};

const DAY_PRESET: ScenePreset = {
  bg: 0x2a2219, fog: 0xd9be96, fogDensity: 0.0042,
  sun: 0xfff0d4, sunIntensity: 2.6,
  hemiSky: 0x9ec4e8, hemiGround: 0xba8d58, hemiIntensity: 0.72,
  map: 0xffaa52,
};

const NIGHT_PRESET: ScenePreset = {
  bg: 0x090e18, fog: 0x0d1524, fogDensity: 0.0095,
  sun: 0x5c80c4, sunIntensity: 0.72,
  hemiSky: 0x3a5284, hemiGround: 0x1a1c22, hemiIntensity: 0.45,
  map: 0xff9e44,
};

interface OverlayTheme {
  vignette: string;
  scanline: string;
  labelColor: string;
  labelGlow: string;
  labelText: string;
}

const THEMES: Record<Exclude<OpticMode, 'OFF'>, OverlayTheme> = {
  NVG_GREEN: {
    vignette: 'radial-gradient(ellipse at center, rgba(0,0,0,0) 46%, rgba(2,26,8,0.55) 78%, rgba(1,12,4,0.92) 100%)',
    scanline: 'rgba(0,18,6,0.28)',
    labelColor: '#8dffa4',
    labelGlow: 'rgba(80,255,130,0.55)',
    labelText: 'NVG // P43 GREEN PHOSPHOR',
  },
  NVG_WHITE: {
    vignette: 'radial-gradient(ellipse at center, rgba(0,0,0,0) 50%, rgba(10,12,14,0.45) 80%, rgba(4,5,6,0.85) 100%)',
    scanline: 'rgba(8,10,12,0.24)',
    labelColor: '#e8f2fa',
    labelGlow: 'rgba(210,230,250,0.5)',
    labelText: 'NVG // P45 WHITE PHOSPHOR',
  },
  FLIR_THERMAL: {
    vignette: 'radial-gradient(ellipse at center, rgba(0,0,0,0) 44%, rgba(6,10,14,0.5) 76%, rgba(2,4,6,0.9) 100%)',
    scanline: 'rgba(4,8,12,0.2)',
    labelColor: '#dce8f2',
    labelGlow: 'rgba(200,220,240,0.45)',
    labelText: 'FLIR // WHITE-HOT // AC-130 ISR',
  },
};

const RETICLE_COLOR = 'rgba(235,245,255,0.9)';

function buildReticleHTML(): string {
  // Crosshair segments with a center gap, tick marks, center ring, corner brackets.
  const parts: string[] = [];
  const line = (extra: string) =>
    `<div style="position:absolute;background:${RETICLE_COLOR};${extra}"></div>`;

  // Horizontal / vertical crosshair arms (gap around center).
  parts.push(line('left:calc(50% - 130px);top:50%;width:104px;height:1px;transform:translateY(-50%);'));
  parts.push(line('left:calc(50% + 26px);top:50%;width:104px;height:1px;transform:translateY(-50%);'));
  parts.push(line('left:50%;top:calc(50% - 130px);width:1px;height:104px;transform:translateX(-50%);'));
  parts.push(line('left:50%;top:calc(50% + 26px);width:1px;height:104px;transform:translateX(-50%);'));

  // Tick marks along both axes.
  for (let i = 1; i <= 4; i++) {
    const off = 26 + i * 24;
    const h = i % 2 === 0 ? 9 : 5;
    parts.push(line(`left:calc(50% - ${off}px);top:50%;width:1px;height:${h}px;transform:translate(-50%,-50%);`));
    parts.push(line(`left:calc(50% + ${off}px);top:50%;width:1px;height:${h}px;transform:translate(-50%,-50%);`));
    parts.push(line(`left:50%;top:calc(50% - ${off}px);width:${h}px;height:1px;transform:translate(-50%,-50%);`));
    parts.push(line(`left:50%;top:calc(50% + ${off}px);width:${h}px;height:1px;transform:translate(-50%,-50%);`));
  }

  // Center ring + dot.
  parts.push(
    `<div style="position:absolute;left:50%;top:50%;width:30px;height:30px;border:1px solid ${RETICLE_COLOR};border-radius:50%;transform:translate(-50%,-50%);box-sizing:border-box;"></div>`,
  );
  parts.push(line('left:50%;top:50%;width:2px;height:2px;transform:translate(-50%,-50%);'));

  // Corner brackets framing the sensor viewport.
  const bracket = 'position:absolute;width:34px;height:34px;border:0 solid rgba(220,235,250,0.65);';
  parts.push(`<div style="${bracket}left:8%;top:10%;border-left-width:1px;border-top-width:1px;"></div>`);
  parts.push(`<div style="${bracket}right:8%;top:10%;border-right-width:1px;border-top-width:1px;"></div>`);
  parts.push(`<div style="${bracket}left:8%;bottom:12%;border-left-width:1px;border-bottom-width:1px;"></div>`);
  parts.push(`<div style="${bracket}right:8%;bottom:12%;border-right-width:1px;border-bottom-width:1px;"></div>`);

  // Sensor readout strip.
  parts.push(
    `<div style="position:absolute;left:50%;bottom:9%;transform:translateX(-50%);font:10px/1.4 monospace;letter-spacing:2px;color:rgba(220,235,250,0.75);white-space:nowrap;">WHT // 30Hz // NARROW FOV</div>`,
  );
  return parts.join('');
}

export function createNVGSystem(): NVGSystemAPI {
  let mode: OpticMode = 'OFF';
  let rendererRef: THREE.WebGLRenderer | null = null;
  let isNightBaseline = false;
  let time = 0;

  // Overlay DOM (lazily created, inline styles only).
  let container: HTMLDivElement | null = null;
  let vignette: HTMLDivElement | null = null;
  let scanlines: HTMLDivElement | null = null;
  let reticle: HTMLDivElement | null = null;
  let label: HTMLDivElement | null = null;
  let mountedParent: HTMLElement | null = null;

  function ensureOverlays(): void {
    if (container || typeof document === 'undefined') return;

    container = document.createElement('div');
    container.className = 'optic-overlay';
    container.style.cssText =
      'position:fixed;inset:0;pointer-events:none;z-index:900;overflow:hidden;';

    vignette = document.createElement('div');
    vignette.className = 'optic-vignette';
    vignette.style.cssText = 'position:absolute;inset:0;';

    scanlines = document.createElement('div');
    scanlines.className = 'optic-scanlines';
    scanlines.style.cssText = 'position:absolute;inset:0;mix-blend-mode:multiply;';

    reticle = document.createElement('div');
    reticle.className = 'optic-reticle';
    reticle.style.cssText = 'position:absolute;inset:0;';
    reticle.innerHTML = buildReticleHTML();

    label = document.createElement('div');
    label.className = 'optic-label';
    label.style.cssText =
      'position:absolute;top:12px;left:14px;font:10px/1.4 monospace;letter-spacing:2px;white-space:nowrap;';

    container.appendChild(vignette);
    container.appendChild(scanlines);
    container.appendChild(reticle);
    container.appendChild(label);
  }

  function mountOverlays(renderer: THREE.WebGLRenderer | null): void {
    if (typeof document === 'undefined') return;
    ensureOverlays();
    if (!container) return;
    const parent: HTMLElement =
      (renderer ? renderer.domElement.parentElement : null) ?? document.body;
    if (mountedParent !== parent || container.parentElement !== parent) {
      parent.appendChild(container);
      mountedParent = parent;
    }
  }

  function applyFilter(renderer: THREE.WebGLRenderer | null): void {
    if (!renderer) return;
    renderer.domElement.style.filter = FILTERS[mode];
  }

  function styleOverlays(): void {
    if (!container || !vignette || !scanlines || !reticle || !label) return;
    container.dataset.opticMode = mode;

    if (mode === 'OFF') {
      container.style.display = 'none';
      container.style.opacity = '1';
      reticle.style.display = 'none';
      label.style.display = 'none';
      return;
    }

    const theme = THEMES[mode];
    container.style.display = 'block';
    container.style.opacity = '1';
    vignette.style.background = theme.vignette;
    vignette.style.opacity = '1';
    scanlines.style.background =
      `repeating-linear-gradient(0deg, ${theme.scanline} 0px, ${theme.scanline} 1px, transparent 1px, transparent 3px)`;
    scanlines.style.opacity = '0.55';

    const isFlir = mode === 'FLIR_THERMAL';
    reticle.style.display = isFlir ? 'block' : 'none';
    reticle.style.opacity = '0.9';

    label.style.display = 'block';
    label.style.color = theme.labelColor;
    label.style.textShadow = `0 0 6px ${theme.labelGlow}`;
    label.textContent = theme.labelText;
  }

  function presetFor(current: OpticMode): ScenePreset {
    if (current === 'OFF') return isNightBaseline ? NIGHT_PRESET : DAY_PRESET;
    return PRESETS[current];
  }

  const api: NVGSystemAPI = {
    get mode(): OpticMode {
      return mode;
    },

    setMode(next: OpticMode, renderer?: THREE.WebGLRenderer): void {
      if (renderer) rendererRef = renderer;
      mode = next;
      mountOverlays(rendererRef);
      styleOverlays();
      applyFilter(rendererRef);
    },

    cycleMode(): OpticMode {
      const idx = MODE_ORDER.indexOf(mode);
      const next = MODE_ORDER[(idx + 1) % MODE_ORDER.length];
      api.setMode(next);
      return next;
    },

    applyToScene(
      scene: THREE.Scene,
      sun: THREE.DirectionalLight,
      hemi: THREE.HemisphereLight,
      mapLights: { light: THREE.PointLight; baseIntensity: number }[],
      isNight: boolean,
    ): void {
      isNightBaseline = isNight;
      const p = presetFor(mode);

      scene.background = new THREE.Color(p.bg);
      scene.fog = new THREE.FogExp2(p.fog, p.fogDensity);

      sun.color.setHex(p.sun);
      sun.intensity = p.sunIntensity;
      hemi.color.setHex(p.hemiSky);
      hemi.groundColor.setHex(p.hemiGround);
      hemi.intensity = p.hemiIntensity;

      for (const entry of mapLights) {
        entry.light.color.setHex(p.map);
        entry.light.intensity = entry.baseIntensity;
      }

      // Re-assert the canvas look in case something cleared the CSS filter.
      applyFilter(rendererRef);
    },

    update(dt: number, state: SimState | null, renderer: THREE.WebGLRenderer): void {
      rendererRef = renderer;
      time += dt;
      mountOverlays(renderer);

      // Refresh filter if an external system wiped it.
      if (mode !== 'OFF' && renderer.domElement.style.filter !== FILTERS[mode]) {
        applyFilter(renderer);
      }

      if (!container || !vignette || !scanlines || !reticle || mode === 'OFF') return;

      // Deterministic animation — sin(time) only, no randomness.
      if (mode === 'FLIR_THERMAL') {
        // Reticle flicker + slow sensor breathing.
        reticle.style.opacity = String(
          0.82 + 0.1 * Math.sin(time * 11.7) + 0.05 * Math.sin(time * 3.1),
        );
        scanlines.style.opacity = String(0.4 + 0.08 * Math.sin(time * 7.9));
        vignette.style.opacity = String(0.92 + 0.05 * Math.sin(time * 1.6));

        // Dim the HUD chrome while an AC-130 orbit / ISR drone feed is live.
        const s = state as unknown as Record<string, unknown> | null;
        const feedActive =
          s !== null && (s['ac130Orbit'] === true || s['isrDrone'] === true);
        container.style.opacity = feedActive ? '0.72' : '1';
      } else {
        // NVG tube heartbeat: slow swell + faint fast ripple.
        vignette.style.opacity = String(
          0.88 + 0.08 * Math.sin(time * 2.4) + 0.03 * Math.sin(time * 7.3),
        );
        scanlines.style.opacity = String(0.5 + 0.12 * Math.sin(time * 9.1));
        container.style.opacity = '1';
      }
    },
  };

  return api;
}
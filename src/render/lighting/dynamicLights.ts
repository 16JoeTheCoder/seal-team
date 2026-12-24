import * as THREE from 'three';
import type { SimState, MapLight } from '../../sim/types';
import { ROOF_HEIGHT, MAP_SIZE, TILE_SIZE } from '../../sim/config';
import type { DynamicLightsAPI, OpticMode } from './types';

// ============================================================================
// CYCLE 5 — DYNAMIC LIGHTS (B4)
// Pooled muzzle/explosion flashes, descending illumination flares, fire pools,
// lamp bulb halos and weapon flashlights. Hard cap: 16 PointLights total
// (10 flash + 3 flare + 3 fire; flashlights borrow idle flash slots).
// Zero Math.random — all flicker is deterministic sin(clockTime).
// ============================================================================

const FLASH_POOL_SIZE = 10;
const FLASH_GLOW_POOL_SIZE = 6;
const FLARE_POOL_SIZE = 3;
const FIRE_POOL_SIZE = 3;
const FLASHLIGHT_MAX = 5;
const MAX_FLASH_TTL = 0.6;

const FLARE_COLOR = 0xffebb0;
const FIRE_COLOR = 0xff7a22;
const FLASHLIGHT_COLOR = 0xfff1d0;

interface FlashSlot {
  light: THREE.PointLight;
  glow: THREE.Mesh | null;
  ttl: number;
  maxTtl: number;
  base: number;
  reserved: boolean; // borrowed as a weapon flashlight this frame
}

interface GlowEntry {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  owner: number; // flash slot index, -1 when free
  baseScale: number;
}

interface FlareSlot {
  light: THREE.PointLight;
  glow: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
}

interface FireSlot {
  light: THREE.PointLight;
  glow: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
}

interface LampGlow {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  baseOpacity: number;
  phase: number;
}

/** Deterministic 0..1 hash of a string id (no Math.random). */
function hashId(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) {
    h = (h * 31 + id.charCodeAt(i)) | 0;
  }
  return (h >>> 0) / 4294967295;
}

export function createDynamicLights(): DynamicLightsAPI {
  const group = new THREE.Group();
  group.name = 'dynamicLights';

  const disposables: { dispose(): void }[] = [];
  const glowGeo = new THREE.SphereGeometry(1, 10, 8);
  disposables.push(glowGeo);

  const makeGlowMat = (color: number, opacity: number): THREE.MeshBasicMaterial => {
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    disposables.push(mat);
    return mat;
  };

  // --- Flash pool (10 PointLights) + additive glow pool (6 meshes) ----------
  const flashSlots: FlashSlot[] = [];
  for (let i = 0; i < FLASH_POOL_SIZE; i++) {
    const light = new THREE.PointLight(0xffffff, 0, 14, 1.8);
    group.add(light);
    flashSlots.push({ light, glow: null, ttl: 0, maxTtl: 1, base: 0, reserved: false });
  }

  const flashGlows: GlowEntry[] = [];
  for (let i = 0; i < FLASH_GLOW_POOL_SIZE; i++) {
    const mat = makeGlowMat(0xffffff, 0);
    const mesh = new THREE.Mesh(glowGeo, mat);
    mesh.visible = false;
    group.add(mesh);
    flashGlows.push({ mesh, mat, owner: -1, baseScale: 0.3 });
  }

  // --- Persistent flare lights (3) ------------------------------------------
  const flareSlots: FlareSlot[] = [];
  for (let i = 0; i < FLARE_POOL_SIZE; i++) {
    const light = new THREE.PointLight(FLARE_COLOR, 0, 34, 1.7);
    group.add(light);
    const mat = makeGlowMat(FLARE_COLOR, 0.8);
    const glow = new THREE.Mesh(glowGeo, mat);
    glow.scale.setScalar(0.45);
    glow.visible = false;
    group.add(glow);
    flareSlots.push({ light, glow, mat });
  }

  // --- Fire pool lights (3) --------------------------------------------------
  const fireSlots: FireSlot[] = [];
  for (let i = 0; i < FIRE_POOL_SIZE; i++) {
    const light = new THREE.PointLight(FIRE_COLOR, 0, 12, 1.8);
    group.add(light);
    const mat = makeGlowMat(FIRE_COLOR, 0.4);
    const glow = new THREE.Mesh(glowGeo, mat);
    glow.visible = false;
    group.add(glow);
    fireSlots.push({ light, glow, mat });
  }

  // --- Lamp bulb halos (keyed by map light id) -------------------------------
  const lampGlows = new Map<string, LampGlow>();

  let flashCursor = 0;
  let glowCursor = 0;

  // ==========================================================================
  // flash — short-lived muzzle / 105mm / JDAM / mortar burst
  // ==========================================================================
  function flash(x: number, y: number, z: number, color: number, intensity: number, ttl: number): void {
    // Pick next free non-reserved slot (round robin); fall back to overwriting
    // the next non-reserved slot if all are busy.
    let slotIdx = -1;
    for (let n = 0; n < FLASH_POOL_SIZE; n++) {
      const idx = (flashCursor + n) % FLASH_POOL_SIZE;
      const s = flashSlots[idx];
      if (!s.reserved && s.ttl <= 0) {
        slotIdx = idx;
        break;
      }
    }
    if (slotIdx < 0) {
      for (let n = 0; n < FLASH_POOL_SIZE; n++) {
        const idx = (flashCursor + n) % FLASH_POOL_SIZE;
        if (!flashSlots[idx].reserved) {
          slotIdx = idx;
          break;
        }
      }
    }
    if (slotIdx < 0) return; // every slot borrowed as flashlight (cannot happen: max 5)
    flashCursor = (slotIdx + 1) % FLASH_POOL_SIZE;

    const slot = flashSlots[slotIdx];
    const life = Math.min(Math.max(ttl, 0.02), MAX_FLASH_TTL);
    slot.ttl = life;
    slot.maxTtl = life;
    slot.base = intensity;
    slot.light.color.setHex(color);
    slot.light.position.set(x, y, z);
    slot.light.distance = Math.min(30, 8 + intensity * 2);
    slot.light.intensity = intensity;

    // Attach an additive glow billboard so the source reads even if the
    // light pool is saturated. Steal the next glow round robin.
    const g = flashGlows[glowCursor % FLASH_GLOW_POOL_SIZE];
    glowCursor = (glowCursor + 1) % FLASH_GLOW_POOL_SIZE;
    if (g.owner >= 0 && flashSlots[g.owner].glow === g.mesh) {
      flashSlots[g.owner].glow = null;
    }
    g.owner = slotIdx;
    slot.glow = g.mesh;
    g.baseScale = 0.22 + Math.min(1.2, intensity * 0.08);
    g.mat.color.setHex(color);
    g.mat.opacity = 0.95;
    g.mesh.position.set(x, y, z);
    g.mesh.scale.setScalar(g.baseScale);
    g.mesh.visible = true;
  }

  // ==========================================================================
  // update
  // ==========================================================================
  function update(
    dt: number,
    state: SimState | null,
    clockTime: number,
    nvgMode: OpticMode,
    isNight: boolean,
  ): void {
    const nvgOn = nvgMode !== 'OFF';

    // --- 1. Flash decay: intensity = base * (ttl/maxTtl)^1.5 ----------------
    for (let i = 0; i < FLASH_POOL_SIZE; i++) {
      const slot = flashSlots[i];
      if (slot.reserved || slot.ttl <= 0) continue;
      slot.ttl -= dt;
      if (slot.ttl <= 0) {
        slot.ttl = 0;
        slot.light.intensity = 0;
        if (slot.glow) {
          slot.glow.visible = false;
          const entry = flashGlows.find((g) => g.mesh === slot.glow);
          if (entry) entry.owner = -1;
          slot.glow = null;
        }
        continue;
      }
      const k = Math.pow(slot.ttl / slot.maxTtl, 1.5);
      const flicker = 0.86 + 0.14 * Math.sin(clockTime * 47 + i * 1.7);
      slot.light.intensity = slot.base * k * flicker;
      if (slot.glow) {
        const entry = flashGlows.find((g) => g.mesh === slot.glow);
        if (entry) {
          entry.mat.opacity = 0.95 * k;
          entry.mesh.scale.setScalar(entry.baseScale * (0.5 + 0.5 * k));
        }
      }
    }

    // --- 2. Descending parachute illumination flares (up to 3) --------------
    const flares = state?.flares ?? [];
    const flareBase = nvgOn ? 9.5 : 5.5;
    for (let i = 0; i < FLARE_POOL_SIZE; i++) {
      const slot = flareSlots[i];
      const f = flares[i];
      if (f && f.ticksLeft > 0) {
        const fade = Math.min(1, f.ticksLeft / 20); // fade out over final second
        const sway = 1 + 0.05 * Math.sin(clockTime * 2.6 + i * 2.4);
        slot.light.position.set(f.x, f.y, f.z);
        slot.light.intensity = flareBase * fade * sway;
        slot.glow.position.set(f.x, f.y, f.z);
        slot.glow.scale.setScalar(0.45 * (0.9 + 0.1 * Math.sin(clockTime * 3.1 + i)));
        slot.mat.opacity = 0.8 * fade;
        slot.glow.visible = true;
      } else {
        slot.light.intensity = 0;
        slot.glow.visible = false;
      }
    }

    // --- 3. Fire pools: 3 nearest, pulsing warm flicker ----------------------
    const pools = state?.firePools ?? [];
    let cx = (MAP_SIZE * TILE_SIZE) / 2;
    let cz = (MAP_SIZE * TILE_SIZE) / 2;
    if (state && state.operators.length > 0) {
      let sx = 0;
      let sz = 0;
      for (const op of state.operators) {
        sx += op.x;
        sz += op.z;
      }
      cx = sx / state.operators.length;
      cz = sz / state.operators.length;
    }
    const nearest = pools
      .map((p) => ({ p, d2: (p.x - cx) * (p.x - cx) + (p.z - cz) * (p.z - cz) }))
      .sort((a, b) => a.d2 - b.d2)
      .slice(0, FIRE_POOL_SIZE);
    for (let i = 0; i < FIRE_POOL_SIZE; i++) {
      const slot = fireSlots[i];
      const hit = nearest[i];
      if (hit) {
        const p = hit.p;
        const y = (p.elevation === 1 ? ROOF_HEIGHT : 0) + 0.45;
        const flick =
          0.75 + 0.25 * Math.sin(clockTime * 11 + i * 2.1) * Math.sin(clockTime * 5.3 + i * 0.9);
        slot.light.position.set(p.x, y, p.z);
        slot.light.distance = 6 + p.radius * 2;
        slot.light.intensity = 2.2 * flick;
        slot.glow.position.set(p.x, y - 0.2, p.z);
        slot.glow.scale.set(p.radius * 0.8, p.radius * 0.3, p.radius * 0.8);
        slot.mat.opacity = 0.3 + 0.15 * flick;
        slot.glow.visible = true;
      } else {
        slot.light.intensity = 0;
        slot.glow.visible = false;
      }
    }

    // --- 4. Lamp bulb halos (map lights already emit real PointLights) ------
    if (state) {
      const breaker = state.interactables.find((it) => it.kind === 'BREAKER_BOX');
      const breakerOff = breaker !== undefined && !breaker.active;
      const seen = new Set<string>();
      for (const ml of state.map.lights) {
        seen.add(ml.id);
        let entry = lampGlows.get(ml.id);
        if (!entry) {
          const mat = makeGlowMat(ml.color, 0.8);
          const mesh = new THREE.Mesh(glowGeo, mat);
          group.add(mesh);
          entry = { mesh, mat, baseOpacity: 0.8, phase: hashId(ml.id) * Math.PI * 2 };
          lampGlows.set(ml.id, entry);
        }
        const sectorDead =
          breakerOff && breaker?.sectorId !== undefined && ml.sectorId === breaker.sectorId;
        const dead = ml.alive === false || sectorDead;
        entry.mesh.position.set(ml.x, ml.y, ml.z);
        if (dead) {
          entry.mesh.visible = false;
          continue;
        }
        entry.mat.color.setHex(ml.color);
        let scale = 0.12;
        let opacity = 0.8;
        if (ml.kind === 'FLOOD') {
          scale = 0.2;
          opacity = 0.65 * (0.97 + 0.03 * Math.sin(clockTime * 7 + entry.phase));
        } else if (ml.kind === 'FLARE') {
          scale = 0.16;
          opacity = 0.85;
        } else {
          // TUNGSTEN: gentle mains hum flicker
          opacity = 0.8 * (0.8 + 0.2 * Math.sin(clockTime * 13 + entry.phase));
        }
        entry.baseOpacity = opacity;
        entry.mat.opacity = opacity;
        entry.mesh.scale.setScalar(scale);
        entry.mesh.visible = true;
      }
      // Prune halos whose map light disappeared (mission change).
      for (const [id, entry] of lampGlows) {
        if (!seen.has(id)) {
          group.remove(entry.mesh);
          entry.mat.dispose();
          lampGlows.delete(id);
        }
      }
    } else {
      for (const entry of lampGlows.values()) {
        entry.mesh.visible = false;
      }
    }

    // --- 5. Weapon flashlights (borrow idle flash slots, max 5) --------------
    for (const slot of flashSlots) {
      if (slot.reserved) {
        slot.reserved = false;
        slot.light.intensity = 0;
      }
    }
    if (state && nvgMode === 'OFF' && isNight) {
      const living = state.operators.filter((op) => op.healthState !== 'KIA').slice(0, FLASHLIGHT_MAX);
      for (const op of living) {
        const slot = flashSlots.find((s) => !s.reserved && s.ttl <= 0);
        if (!slot) break;
        slot.reserved = true;
        slot.light.color.setHex(FLASHLIGHT_COLOR);
        slot.light.distance = 8;
        slot.light.intensity = 2.5;
        slot.light.position.set(
          op.x + Math.sin(op.yaw) * 0.5,
          op.y + 1.1,
          op.z + Math.cos(op.yaw) * 0.5,
        );
      }
    }
    // NVG active or no state: reserved slots were released above (intensity 0).
  }

  // ==========================================================================
  // dispose
  // ==========================================================================
  function dispose(): void {
    for (const d of disposables) d.dispose();
    disposables.length = 0;
    lampGlows.clear();
    flashSlots.length = 0;
    flashGlows.length = 0;
    flareSlots.length = 0;
    fireSlots.length = 0;
    group.clear();
  }

  return { group, update, flash, dispose };
}
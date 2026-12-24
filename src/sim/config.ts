import type { GameMode, Role, WeaponId } from './types.ts';

// ============================================================================
// Simulation Constants (Fixed 20 Hz Deterministic Tick)
// ============================================================================

export const TICK_RATE = 20;
export const FIXED_DT = 1 / TICK_RATE; // 0.05s

export const MAP_SIZE = 30;
export const TILE_SIZE = 2.0; // World units per tile -> 60x60 world
export const ROOF_HEIGHT = 3.2;

export const PLANNING_DURATION_TICKS = 30 * TICK_RATE; // 30s Pre-Mission Planning
export const EXTRACT_DURATION_TICKS = 15 * TICK_RATE;  // 15s Helo inbound
export const DEFEND_QRF_DURATION_TICKS = 110 * TICK_RATE; // 110s QRF arrival

export const OP_BASE_SPEED = 3.6;        // World units / sec (deliberate tactical pace)
export const OP_DRAG_SPEED = 1.85;       // Speed while dragging a downed ally
export const ENEMY_BASE_SPEED = 3.1;

export const BLEED_TICK_INTERVAL = 20;   // 1 second between bleed hp loss
export const BLEED_DAMAGE_PER_SEC = 3.2;
export const DOWNED_BLEEDOUT_TICKS = 45 * TICK_RATE; // 45s to stabilize a downed ally
export const STABILIZE_TICKS = 40;       // 2s tourniquet application

export const SUPPRESSION_PINNED_THRESHOLD = 62;
export const SUPPRESSION_DECAY_PER_TICK = 0.85;

export const SMOKE_DURATION_TICKS = 18 * TICK_RATE; // 18s smoke screen
export const SMOKE_RADIUS = 4.2;

export const CLAYMORE_ARM_TICKS = 20;
export const CLAYMORE_TRIGGER_RANGE = 5.5;
export const CLAYMORE_BLAST_RADIUS = 5.2;
export const CLAYMORE_DAMAGE = 135;

export const FLASHBANG_RADIUS = 6.2;
export const FLASHBANG_BLIND_TICKS = 70; // 3.5s stunned

export const BREACH_SHRAPNEL_RANGE = 5.6;
export const BREACH_SHRAPNEL_DAMAGE = 95;

// Gore GPU Pool Caps (Client Renderer Only)
export const GORE_POOL_CAPS = {
  MAX_FLOOR_DECALS: 3500,
  MAX_WALL_DECALS: 500,
  MAX_BLOOD_PARTICLES: 1600,
  MAX_GIBS: 500,
  MAX_CORPSES: 128,
  MAX_SHELL_CASINGS: 1200,
} as const;

// ============================================================================
// Cycle 6: Air Support, Fire Missions & Escalated OpFor Threat Constants
// ============================================================================

export const AC130_DURATION_TICKS = 25 * TICK_RATE; // 25s on-station orbit
export const AC130_25MM_DELAY_TICKS = 6;   // 0.3s burst travel
export const AC130_40MM_DELAY_TICKS = 14;  // 0.7s salvoe travel
export const AC130_105MM_DELAY_TICKS = 64; // 3.2s howitzer flight delay
export const AC130_105MM_RADIUS = 7.4;
export const AC130_40MM_RADIUS = 3.6;
export const AC130_25MM_RADIUS = 1.3;
export const AIRSTRIKE_COUNTDOWN_TICKS = 36; // 1.8s JTAC talk-on
export const A10_STRAFE_LENGTH = 22;
export const A10_STRAFE_RADIUS = 2.2;
export const JDAM_RADIUS = 6.8;
export const ISR_DRONE_DURATION_TICKS = 18 * TICK_RATE; // 18s thermal loiter
export const ISR_DRONE_DEFAULT_RADIUS = 20; // 10 tiles
export const MORTAR_FLIGHT_TICKS = 44; // 2.2s whistle telegraph
export const MORTAR_RADIUS = 4.2;
export const MORTAR_DAMAGE = 88;
export const MORTAR_INTERVAL_TICKS = 150;
export const SVEST_TRIGGER_RANGE = 3.2;
export const SVEST_BLAST_RADIUS = 4.4;
export const SVEST_BLAST_DAMAGE = 105;
export const EW_JAMMER_BLOCK_RADIUS = 28;
export const CHEMLIGHT_LIFETIME_TICKS = 20 * 60 * TICK_RATE;
export const CHEMLIGHT_INTERVAL_TICKS = 40;

// Co-op 5x2 Scaling
export const COOP_SCALING = {
  enemyCountMultiplier: 1.55,
  enemyHpMultiplier: 1.1,
  waveIntervalMultiplier: 0.88,
} as const;

// ============================================================================
// Weapon Ballistics Table
// ============================================================================

export interface WeaponSpec {
  id: WeaponId;
  name: string;
  shortName: string;
  damage: number;
  pellets: number;
  range: number;
  fireCooldownTicks: number;
  magSize: number;
  reserveAmmo: number;
  reloadTicks: number;
  spreadRad: number;
  suppressionPerShot: number;
  projectileSpeed: number; // world units/sec
  blastRadius: number;
  dismemberChance: number; // 0..1 on lethal hit
  dismemberCloseRange: number;
  loudRadius: number;
  suppressed: boolean;
  isRpg?: boolean;
}

export const WEAPONS: Record<WeaponId, WeaponSpec> = {
  M4_SUPPRESSED: {
    id: 'M4_SUPPRESSED',
    name: 'Mk18 Mod 1 Suppressed',
    shortName: 'M4-SD',
    damage: 27,
    pellets: 1,
    range: 20,
    fireCooldownTicks: 4,
    magSize: 30,
    reserveAmmo: 180,
    reloadTicks: 34,
    spreadRad: 0.045,
    suppressionPerShot: 14,
    projectileSpeed: 48,
    blastRadius: 0,
    dismemberChance: 0.14,
    dismemberCloseRange: 5,
    loudRadius: 11,
    suppressed: true,
  },
  SHOTGUN_12G: {
    id: 'SHOTGUN_12G',
    name: 'M1014 12G Breacher',
    shortName: '12G',
    damage: 19,
    pellets: 6,
    range: 11.5,
    fireCooldownTicks: 14,
    magSize: 8,
    reserveAmmo: 48,
    reloadTicks: 44,
    spreadRad: 0.17,
    suppressionPerShot: 24,
    projectileSpeed: 42,
    blastRadius: 0,
    dismemberChance: 0.88,
    dismemberCloseRange: 8.5,
    loudRadius: 24,
    suppressed: false,
  },
  MK11_DMR: {
    id: 'MK11_DMR',
    name: 'Mk11 Mod 0 7.62 DMR',
    shortName: 'MK11',
    damage: 58,
    pellets: 1,
    range: 34,
    fireCooldownTicks: 15,
    magSize: 20,
    reserveAmmo: 100,
    reloadTicks: 42,
    spreadRad: 0.015,
    suppressionPerShot: 28,
    projectileSpeed: 64,
    blastRadius: 0,
    dismemberChance: 0.45,
    dismemberCloseRange: 14,
    loudRadius: 28,
    suppressed: false,
  },
  AK47: {
    id: 'AK47',
    name: 'AKM 7.62×39',
    shortName: 'AK-47',
    damage: 21,
    pellets: 1,
    range: 18,
    fireCooldownTicks: 6,
    magSize: 30,
    reserveAmmo: 240,
    reloadTicks: 42,
    spreadRad: 0.085,
    suppressionPerShot: 15,
    projectileSpeed: 44,
    blastRadius: 0,
    dismemberChance: 0.18,
    dismemberCloseRange: 6,
    loudRadius: 24,
    suppressed: false,
  },
  RPK_LMG: {
    id: 'RPK_LMG',
    name: 'RPK-74 Support LMG',
    shortName: 'RPK',
    damage: 17,
    pellets: 1,
    range: 23,
    fireCooldownTicks: 3,
    magSize: 60,
    reserveAmmo: 360,
    reloadTicks: 58,
    spreadRad: 0.11,
    suppressionPerShot: 20,
    projectileSpeed: 46,
    blastRadius: 0,
    dismemberChance: 0.28,
    dismemberCloseRange: 8,
    loudRadius: 30,
    suppressed: false,
  },
  RPG7: {
    id: 'RPG7',
    name: 'RPG-7V Anti-Structure',
    shortName: 'RPG-7',
    damage: 125,
    pellets: 1,
    range: 28,
    fireCooldownTicks: 75,
    magSize: 1,
    reserveAmmo: 4,
    reloadTicks: 70,
    spreadRad: 0.06,
    suppressionPerShot: 55,
    projectileSpeed: 21,
    blastRadius: 4.8,
    dismemberChance: 0.96,
    dismemberCloseRange: 28,
    loudRadius: 40,
    suppressed: false,
    isRpg: true,
  },
  PISTOL_9MM_SD: {
    id: 'PISTOL_9MM_SD',
    name: 'Mk24 9mm Suppressed Sidearm',
    shortName: '9MM-SD',
    damage: 19,
    pellets: 1,
    range: 11,
    fireCooldownTicks: 5,
    magSize: 15,
    reserveAmmo: 45,
    reloadTicks: 24,
    spreadRad: 0.06,
    suppressionPerShot: 8,
    projectileSpeed: 40,
    blastRadius: 0,
    dismemberChance: 0.05,
    dismemberCloseRange: 3,
    loudRadius: 8,
    suppressed: true,
  },
  DSHK_127: {
    id: 'DSHK_127',
    name: 'DShK 12.7mm Heavy MG',
    shortName: 'DShK',
    damage: 44,
    pellets: 1,
    range: 30,
    fireCooldownTicks: 3,
    magSize: 100,
    reserveAmmo: 400,
    reloadTicks: 60,
    spreadRad: 0.07,
    suppressionPerShot: 34,
    projectileSpeed: 62,
    blastRadius: 0,
    dismemberChance: 0.78,
    dismemberCloseRange: 22,
    loudRadius: 38,
    suppressed: false,
  },
};

export const MATERIAL_MAX_HP = {
  REINFORCED: 999999,
  MUD_BRICK: 180,
  WOOD_SHEET: 60,
} as const;

export const CAS_COUNTDOWN_TICKS = 70; // 3.5s radio countdown
export const CAS_ACTIVE_TICKS = 26;    // 1.3s M134 minigun sweep
export const FLARE_DURATION_TICKS = 260; // 13s descending parachute flare
export const FIRE_POOL_DURATION_TICKS = 200; // 10s lingering fire pool
export const TAP_RACK_CLEAR_TICKS = 32; // 1.6s jam clear
export const SHUTTER_TOGGLE_TICKS = 24; // 1.2s shutter crank

export const ROLE_DEFAULT_WEAPON: Record<Role, WeaponId> = {
  CAPTAIN: 'M4_SUPPRESSED',
  POINTMAN: 'M4_SUPPRESSED',
  BREACHER: 'SHOTGUN_12G',
  MEDIC: 'M4_SUPPRESSED',
  OVERWATCH: 'MK11_DMR',
};

export const ROLE_LOADOUT: Record<
  Role,
  { smokes: number; flashbangs: number; claymores: number; maxHp: number }
> = {
  CAPTAIN: { smokes: 2, flashbangs: 2, claymores: 1, maxHp: 110 },
  POINTMAN: { smokes: 1, flashbangs: 3, claymores: 1, maxHp: 105 },
  BREACHER: { smokes: 1, flashbangs: 4, claymores: 2, maxHp: 115 },
  MEDIC: { smokes: 4, flashbangs: 1, claymores: 1, maxHp: 100 },
  OVERWATCH: { smokes: 1, flashbangs: 1, claymores: 2, maxHp: 95 },
};

export const SCENARIO_META: Record<
  GameMode,
  {
    name: string;
    subtitle: string;
    brief: string;
    isNight: boolean;
  }
> = {
  RAID: {
    name: 'Operation Red Alley',
    subtitle: 'DAYLIGHT HVT RAID',
    brief:
      'Infiltrate the market alleys, breach the walled inner compound, eliminate the HVT, and hold the courtyard for helo extract.',
    isNight: false,
  },
  DEFEND: {
    name: 'Annex 13',
    subtitle: 'PERIMETER SIEGE DEFENSE',
    brief:
      'Hold the fortified annex against 4 escalating insurgent waves. Use twin rooftop perches, claymores, and fallback rooms until QRF arrives.',
    isNight: false,
  },
  NIGHT_RAID: {
    name: 'Compound Zero',
    subtitle: 'NOCTURNAL INTEL STRIKE',
    brief:
      'Zero-illumination compound infiltration. Toggle NVG (N), exploit IR laser sightlines, breach silently, secure intel, and extract.',
    isNight: true,
  },
};

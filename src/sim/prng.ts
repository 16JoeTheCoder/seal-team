import type { SimState } from './types.ts';

// ============================================================================
// Mulberry32 Deterministic PRNG (Zero Math.random)
// ============================================================================

export function nextRngU32(state: { rngState: number }): number {
  let t = (state.rngState + 0x6d2b79f5) | 0;
  state.rngState = t;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return (t ^ (t >>> 14)) >>> 0;
}

export function rngFloat(state: { rngState: number }): number {
  return nextRngU32(state) / 4294967296;
}

export function rngRange(state: { rngState: number }, min: number, max: number): number {
  return min + rngFloat(state) * (max - min);
}

export function rngInt(state: { rngState: number }, minInclusive: number, maxInclusive: number): number {
  if (maxInclusive <= minInclusive) return minInclusive;
  const span = maxInclusive - minInclusive + 1;
  return minInclusive + (nextRngU32(state) % span);
}

export function rngPick<T>(state: { rngState: number }, items: readonly T[]): T {
  return items[nextRngU32(state) % items.length];
}

// ============================================================================
// FNV-1a 32-bit Deterministic State Checksum
// ============================================================================

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

function fnvMixInt(h: number, v: number): number {
  let x = v | 0;
  h ^= x & 0xff;
  h = Math.imul(h, FNV_PRIME);
  h ^= (x >>> 8) & 0xff;
  h = Math.imul(h, FNV_PRIME);
  h ^= (x >>> 16) & 0xff;
  h = Math.imul(h, FNV_PRIME);
  h ^= (x >>> 24) & 0xff;
  h = Math.imul(h, FNV_PRIME);
  return h >>> 0;
}

function fnvMixStr(h: number, s: string): number {
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i) & 0xff;
    h = Math.imul(h, FNV_PRIME);
  }
  return h >>> 0;
}

function q(n: number): number {
  return Math.round(n * 1000) | 0;
}

export function computeStateHash(state: SimState): string {
  let h = FNV_OFFSET;
  h = fnvMixInt(h, state.tick);
  h = fnvMixInt(h, state.rngState);
  h = fnvMixStr(h, state.mode);
  h = fnvMixStr(h, state.phase);
  h = fnvMixInt(h, state.planningTicksLeft);
  h = fnvMixInt(h, state.objectiveTimerTicks);
  h = fnvMixInt(h, state.extractTimerTicks);
  h = fnvMixInt(h, state.wave);
  h = fnvMixInt(h, state.hvtEliminated ? 1 : 0);
  h = fnvMixInt(h, state.intelSecured ? 1 : 0);
  h = fnvMixInt(h, state.extractCalled ? 1 : 0);

  for (const pid of state.playerIds) {
    h = fnvMixStr(h, pid);
    h = fnvMixStr(h, state.activeOpByPlayer[pid] ?? '');
  }

  for (const op of state.operators) {
    h = fnvMixStr(h, op.id);
    h = fnvMixInt(h, q(op.x));
    h = fnvMixInt(h, q(op.y));
    h = fnvMixInt(h, q(op.z));
    h = fnvMixInt(h, op.elevation);
    h = fnvMixInt(h, q(op.yaw));
    h = fnvMixInt(h, q(op.hp));
    h = fnvMixInt(h, q(op.suppression));
    h = fnvMixStr(h, op.healthState);
    h = fnvMixInt(h, op.ammoInMag);
    h = fnvMixInt(h, op.reserveAmmo);
    h = fnvMixInt(h, op.overwatchActive ? 1 : 0);
    h = fnvMixStr(h, op.draggingOpId ?? '');
    h = fnvMixInt(h, op.kills);
    h = fnvMixInt(h, op.woundsTaken);
    h = fnvMixInt(h, op.bleedTimerTicks);
    h = fnvMixInt(h, op.downedTimerTicks);
    h = fnvMixStr(h, op.missingLimb);
    h = fnvMixInt(h, op.helmetIntact ? 1 : 0);
    h = fnvMixInt(h, op.lungTrauma ? 1 : 0);
    h = fnvMixInt(h, op.armWounded ? 1 : 0);
    h = fnvMixInt(h, op.legWounded ? 1 : 0);
    h = fnvMixInt(h, op.jamTicksLeft);
    h = fnvMixInt(h, op.usingSidearm ? 1 : 0);
    h = fnvMixStr(h, op.mountedMgId ?? '');
    h = fnvMixInt(h, op.casChargesLeft);
    h = fnvMixInt(h, op.supportChargesLeft);
  }

  for (const en of state.enemies) {
    h = fnvMixStr(h, en.id);
    h = fnvMixInt(h, q(en.x));
    h = fnvMixInt(h, q(en.z));
    h = fnvMixInt(h, en.elevation);
    h = fnvMixInt(h, q(en.hp));
    h = fnvMixInt(h, en.alive ? 1 : 0);
    h = fnvMixInt(h, q(en.suppression));
    h = fnvMixStr(h, en.alertState);
    h = fnvMixStr(h, en.missingLimb);
  }

  for (const door of state.map.doors) {
    h = fnvMixStr(h, door.id);
    h = fnvMixStr(h, door.state);
    h = fnvMixInt(h, q(door.hp));
  }

  for (const cover of state.map.covers) {
    h = fnvMixStr(h, cover.id);
    h = fnvMixInt(h, q(cover.hp));
    h = fnvMixInt(h, cover.destroyed ? 1 : 0);
    h = fnvMixStr(h, cover.stage ?? 'INTACT');
  }

  // Destructible walls & lights
  for (let i = 0; i < state.map.wallRubble.length; i++) {
    if (state.map.wallRubble[i] || state.map.wallHp[i] < 180) {
      h = fnvMixInt(h, i);
      h = fnvMixInt(h, q(state.map.wallHp[i]));
      h = fnvMixInt(h, state.map.wallRubble[i] ? 1 : 0);
    }
  }
  for (const l of state.map.lights) {
    h = fnvMixStr(h, l.id);
    h = fnvMixInt(h, l.alive === false ? 0 : 1);
  }
  for (const lad of state.map.ladders) {
    h = fnvMixStr(h, lad.id);
    h = fnvMixInt(h, lad.retracted ? 1 : 0);
  }
  for (const inter of state.interactables) {
    h = fnvMixStr(h, inter.id);
    h = fnvMixInt(h, inter.active ? 1 : 0);
    h = fnvMixInt(h, inter.destroyed ? 1 : 0);
    h = fnvMixInt(h, q(inter.hp));
  }
  for (const haz of state.hazards) {
    h = fnvMixStr(h, haz.id);
    h = fnvMixStr(h, haz.state);
    h = fnvMixInt(h, q(haz.x));
    h = fnvMixInt(h, q(haz.z));
    h = fnvMixInt(h, haz.fuseTicks);
  }
  h = fnvMixInt(h, state.firePools.length);
  for (const fp of state.firePools) {
    h = fnvMixInt(h, fp.ticksLeft);
  }
  h = fnvMixInt(h, state.casRuns.length);
  for (const cr of state.casRuns) {
    h = fnvMixInt(h, cr.countdownTicks);
    h = fnvMixInt(h, cr.activeTicks);
  }
  h = fnvMixInt(h, state.technicals.length);
  for (const tv of state.technicals) {
    h = fnvMixInt(h, q(tv.x));
    h = fnvMixInt(h, q(tv.z));
    h = fnvMixInt(h, q(tv.hp));
    h = fnvMixInt(h, tv.breachedGate ? 1 : 0);
  }

  h = fnvMixInt(h, state.projectiles.length);
  for (const p of state.projectiles) {
    h = fnvMixInt(h, q(p.x));
    h = fnvMixInt(h, q(p.z));
    h = fnvMixInt(h, p.ttlTicks);
  }

  h = fnvMixInt(h, state.claymores.length);
  for (const c of state.claymores) {
    h = fnvMixInt(h, q(c.x));
    h = fnvMixInt(h, q(c.z));
    h = fnvMixInt(h, c.detonated ? 1 : 0);
  }

  h = fnvMixInt(h, state.smokes.length);
  for (const s of state.smokes) {
    h = fnvMixInt(h, s.ticksLeft);
  }

  // Cycle 6 deterministic air support / chaos state
  h = fnvMixInt(h, state.ac130Orbit ? 1 : 0);
  if (state.ac130Orbit) {
    h = fnvMixInt(h, state.ac130Orbit.active ? 1 : 0);
    h = fnvMixInt(h, state.ac130Orbit.ticksLeft);
    h = fnvMixInt(h, state.ac130Orbit.totalTicks);
    h = fnvMixInt(h, state.ac130Orbit.shotsFired);
    h = fnvMixInt(h, state.ac130Orbit.lastFireTick);
  }
  h = fnvMixInt(h, state.airstrikes.length);
  for (const a of state.airstrikes) {
    h = fnvMixStr(h, a.id);
    h = fnvMixStr(h, a.kind);
    h = fnvMixInt(h, q(a.x));
    h = fnvMixInt(h, q(a.z));
    h = fnvMixInt(h, a.elevation);
    h = fnvMixInt(h, q(a.dirX));
    h = fnvMixInt(h, q(a.dirZ));
    h = fnvMixInt(h, a.countdownTicks);
    h = fnvMixInt(h, a.ticksLeft);
    h = fnvMixInt(h, a.triggered ? 1 : 0);
  }
  h = fnvMixInt(h, state.isrDrone ? 1 : 0);
  if (state.isrDrone) {
    h = fnvMixInt(h, state.isrDrone.active ? 1 : 0);
    h = fnvMixInt(h, q(state.isrDrone.x));
    h = fnvMixInt(h, q(state.isrDrone.z));
    h = fnvMixInt(h, q(state.isrDrone.radius));
    h = fnvMixInt(h, state.isrDrone.ticksLeft);
  }
  h = fnvMixInt(h, state.mortarShells.length);
  for (const m of state.mortarShells) {
    h = fnvMixStr(h, m.id);
    h = fnvMixInt(h, q(m.x));
    h = fnvMixInt(h, q(m.z));
    h = fnvMixInt(h, m.elevation);
    h = fnvMixInt(h, m.ticksLeft);
    h = fnvMixInt(h, q(m.radius));
    h = fnvMixInt(h, q(m.damage));
  }
  h = fnvMixInt(h, state.ewJammers.length);
  for (const j of state.ewJammers) {
    h = fnvMixStr(h, j.id);
    h = fnvMixInt(h, q(j.x));
    h = fnvMixInt(h, q(j.z));
    h = fnvMixInt(h, j.elevation);
    h = fnvMixInt(h, j.alive ? 1 : 0);
    h = fnvMixInt(h, q(j.hp));
    h = fnvMixInt(h, j.pulseTicks);
  }
  h = fnvMixInt(h, state.chemlights.length);
  for (const c of state.chemlights) {
    h = fnvMixStr(h, c.id);
    h = fnvMixInt(h, q(c.x));
    h = fnvMixInt(h, q(c.z));
    h = fnvMixInt(h, c.elevation);
    h = fnvMixInt(h, c.color);
    h = fnvMixInt(h, c.ticksLeft);
  }
  h = fnvMixInt(h, state.hostages.length);
  for (const g of state.hostages) {
    h = fnvMixStr(h, g.id);
    h = fnvMixInt(h, q(g.x));
    h = fnvMixInt(h, q(g.z));
    h = fnvMixInt(h, g.bound ? 1 : 0);
    h = fnvMixInt(h, g.rescued ? 1 : 0);
    h = fnvMixInt(h, g.alive ? 1 : 0);
    h = fnvMixInt(h, g.hvtWounded ? 1 : 0);
    h = fnvMixInt(h, g.zipTied ? 1 : 0);
  }
  h = fnvMixInt(h, state.nextMortarTick);
  h = fnvMixInt(h, state.nextChemlightTick);

  h = fnvMixInt(h, state.stats.shotsFired);
  h = fnvMixInt(h, state.stats.hits);
  h = fnvMixInt(h, state.stats.enemiesKilled);
  h = fnvMixInt(h, state.stats.opsKia);
  h = fnvMixInt(h, state.stats.breaches);
  h = fnvMixInt(h, state.stats.alliesStabilized);
  h = fnvMixInt(h, state.stats.dismemberments);

  return h.toString(16).padStart(8, '0');
}

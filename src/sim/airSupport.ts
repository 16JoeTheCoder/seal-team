// ============================================================================
// CYCLE 6 — DETERMINISTIC AIR SUPPORT & CHAOS SIM (Pure TS, Zero Three/DOM/Math.random)
// AC-130 Spectre orbit, A-10/JDAM airstrikes, MQ-9 ISR, OpFor mortars, S-Vest
// rushers, EW Jammers, chemlights & hostage/HVT zip-tie interrogation.
// ============================================================================

import {
  AC130_25MM_DELAY_TICKS,
  AC130_25MM_RADIUS,
  AC130_40MM_DELAY_TICKS,
  AC130_40MM_RADIUS,
  AC130_105MM_DELAY_TICKS,
  AC130_105MM_RADIUS,
  AC130_DURATION_TICKS,
  A10_STRAFE_LENGTH,
  A10_STRAFE_RADIUS,
  AIRSTRIKE_COUNTDOWN_TICKS,
  CHEMLIGHT_INTERVAL_TICKS,
  CHEMLIGHT_LIFETIME_TICKS,
  EW_JAMMER_BLOCK_RADIUS,
  JDAM_RADIUS,
  ISR_DRONE_DEFAULT_RADIUS,
  ISR_DRONE_DURATION_TICKS,
  MATERIAL_MAX_HP,
  MORTAR_DAMAGE,
  MORTAR_FLIGHT_TICKS,
  MORTAR_INTERVAL_TICKS,
  MORTAR_RADIUS,
  ROOF_HEIGHT,
  SVEST_BLAST_DAMAGE,
  SVEST_BLAST_RADIUS,
  SVEST_TRIGGER_RANGE,
  TICK_RATE,
} from './config.ts';
import { idx, tileToWorld, worldToTile } from './maps.ts';
import type {
  Elevation,
  SimCommand,
  SimEnemy,
  SimOperator,
  SimState,
  Vec3,
  WeaponId,
} from './types.ts';

const BLAST_WEAPON: WeaponId = 'RPG7';
const TILE_WORLD = 2;

function radio(
  state: SimState,
  speaker: string,
  text: string,
  urgency: 'INFO' | 'WARN' | 'CRITICAL' = 'INFO'
): void {
  state.audioEvents.push({ kind: 'RADIO_CALLOUT', tick: state.tick, speaker, text, urgency });
}

function pushRadioJammed(state: SimState, detail: string): void {
  state.audioEvents.push({
    kind: 'RADIO_JAMMED',
    tick: state.tick,
    speaker: 'OVERLORD',
    text: `EW JAMMING — ${detail}`,
  });
  state.audioEvents.push({
    kind: 'RADIO_CALLOUT',
    tick: state.tick,
    speaker: 'OVERLORD',
    text: `Comms jammed by OpFor EW array — kill the jammer to restore CAS! (${detail})`,
    urgency: 'WARN',
  });
}

export function hasAliveEwJammer(state: SimState): boolean {
  return state.ewJammers.some((j) => j.alive && j.hp > 0);
}

export function damageEwJammer(state: SimState, jammerId: string, damage: number): boolean {
  const jam = state.ewJammers.find((j) => j.id === jammerId && j.alive);
  if (!jam) return false;
  jam.hp = Math.max(0, jam.hp - damage);
  if (jam.hp <= 0) {
    jam.alive = false;
    radio(state, 'ACTUAL', 'EW jammer destroyed — air support comms restored!', 'INFO');
    state.audioEvents.push({
      kind: 'RADIO_CALLOUT',
      tick: state.tick,
      speaker: 'OVERLORD',
      text: 'EW spike down. Fire support net is clear.',
      urgency: 'INFO',
    });
    return true;
  }
  return false;
}

export function damageEwJammersInRadius(
  state: SimState,
  x: number,
  z: number,
  radius: number,
  damage: number
): void {
  for (const j of state.ewJammers) {
    if (!j.alive) continue;
    if (Math.hypot(j.x - x, j.z - z) <= radius + 0.7) {
      damageEwJammer(state, j.id, damage);
    }
  }
}

export function checkProjectileHitEwJammers(
  state: SimState,
  x: number,
  y: number,
  z: number,
  damage: number
): boolean {
  for (const j of state.ewJammers) {
    if (!j.alive) continue;
    const jy = j.elevation === 1 ? ROOF_HEIGHT : 0;
    if (Math.abs(jy - y) > 3.2) continue;
    if (Math.hypot(j.x - x, j.z - z) <= 1.05) {
      damageEwJammer(state, j.id, damage);
      return true;
    }
  }
  return false;
}

function emitBlastGore(
  state: SimState,
  entityId: string,
  isOperator: boolean,
  x: number,
  y: number,
  z: number,
  force: number,
  lethal: boolean
): void {
  state.goreEvents.push({
    kind: 'BLAST_CHAR',
    tick: state.tick,
    entityId,
    isOperator,
    pos: { x, y, z },
    dir: { x: 0, y: 1, z: 0 },
    force: 1.5,
    limbTag: 'NONE',
    radius: 1.4,
  });
  state.goreEvents.push({
    kind: 'ARTERIAL_SPRAY',
    tick: state.tick,
    entityId,
    isOperator,
    pos: { x, y: y + 1.0, z },
    dir: { x: 0.2, y: 0.8, z: 0.2 },
    force,
    limbTag: 'TORSO',
  });
  if (lethal) {
    state.goreEvents.push({
      kind: 'DISMEMBERMENT',
      tick: state.tick,
      entityId,
      isOperator,
      pos: { x, y: y + 0.8, z },
      dir: { x: 0.4, y: 1.0, z: 0.2 },
      force: 2.2,
      limbTag: 'LEFT_ARM',
      weaponId: BLAST_WEAPON,
      gibCount: 5,
    });
    state.goreEvents.push({
      kind: 'CRUSH_GORE',
      tick: state.tick,
      entityId,
      isOperator,
      pos: { x, y: y + 0.4, z },
      dir: { x: 0, y: 1, z: 0 },
      force: 2.0,
      limbTag: 'TORSO',
      radius: 1.8,
    });
    state.goreEvents.push({
      kind: 'CORPSE_DROP',
      tick: state.tick,
      entityId,
      isOperator,
      pos: { x, y, z },
      dir: { x: 0, y: 1, z: 0 },
      force: 1.2,
      limbTag: 'LEFT_LEG',
      yaw: 0.6,
      missingLimb: 'LEFT_ARM',
    });
  }
}

function damageWallsInRadius(
  state: SimState,
  x: number,
  z: number,
  radius: number,
  damage: number
): number {
  const center = worldToTile(x, z);
  const radTiles = Math.ceil(radius / TILE_WORLD) + 1;
  let collapsed = 0;
  for (let dz = -radTiles; dz <= radTiles; dz++) {
    for (let dx = -radTiles; dx <= radTiles; dx++) {
      const tx = center.tx + dx;
      const tz = center.tz + dz;
      if (tx <= 0 || tz <= 0 || tx >= state.map.width - 1 || tz >= state.map.height - 1) continue;
      const i = idx(tx, tz);
      if (state.map.ground[i] !== 'WALL') continue;
      if (state.map.wallRubble[i]) continue;
      const mat = state.map.wallMaterials[i];
      if (mat === 'REINFORCED') continue;
      const w = tileToWorld(tx, tz);
      if (Math.hypot(w.x - x, w.z - z) > radius) continue;
      const mult = mat === 'WOOD_SHEET' ? 2.2 : 1.0;
      state.map.wallHp[i] = Math.max(0, state.map.wallHp[i] - damage * mult);
      if (state.map.wallHp[i] <= 0) {
        // Match engine collapse semantics: collapsed rubble stays false until wallHp<=0 triggers map rebuild
        state.map.wallRubble[i] = true;
        state.stats.breaches++;
        collapsed++;
        state.audioEvents.push({
          kind: mat === 'WOOD_SHEET' ? 'WOOD_SPLINTER' : 'CONCRETE_CRUMBLE',
          tick: state.tick,
          pos: { x: w.x, y: 1.0, z: w.z },
        });
        state.goreEvents.push({
          kind: 'DEBRIS_BURST',
          tick: state.tick,
          entityId: 'wall',
          isOperator: false,
          pos: { x: w.x, y: 1.0, z: w.z },
          dir: { x: 0, y: 1, z: 0 },
          force: 1.4,
          limbTag: 'NONE',
          material: mat === 'WOOD_SHEET' ? 'WOOD' : 'CONCRETE',
          count: 14,
        });
      }
    }
  }
  return collapsed;
}

export interface BlastOptions {
  radius: number;
  damage: number;
  /** Friendly-fire danger-close allowed (air support / mortars) */
  friendlyFire?: boolean;
  /** Sound kind to push (handled by caller usually) */
  label?: string;
  dismember?: boolean;
  wallMult?: number;
}

/** Deterministic area blast — damages enemies, operators (danger close), walls, jammers & hazards. */
export function applyBlast(
  state: SimState,
  x: number,
  y: number,
  z: number,
  elevation: Elevation,
  opts: BlastOptions
): { enemiesHit: number; operatorsHit: number; wallsCollapsed: number } {
  const { radius, damage } = opts;
  let enemiesHit = 0;
  let operatorsHit = 0;

  // Push an active explosion visual
  state.explosions.push({
    id: `ex_${state.nextEntitySeq++}`,
    kind: 'RPG',
    x,
    y,
    z,
    radius,
    ticksLeft: 16,
  });

  // Gore crater / blast char decal
  state.goreEvents.push({
    kind: 'BLAST_CHAR',
    tick: state.tick,
    entityId: 'blast',
    isOperator: false,
    pos: { x, y, z },
    dir: { x: 0, y: 1, z: 0 },
    force: opts.damage / 100,
    limbTag: 'NONE',
    radius: radius * 0.72,
  });

  // Operators (friendly fire danger-close)
  if (opts.friendlyFire !== false) {
    for (const op of state.operators) {
      if (op.healthState === 'KIA') continue;
      const opY = op.y;
      const d3 = Math.hypot(op.x - x, op.y - y, op.z - z);
      const d2 = Math.hypot(op.x - x, op.z - z);
      if (d3 > radius + 0.6 || d2 > radius) continue;
      const falloff = Math.max(0.28, 1 - (d2 / radius) * 0.62);
      const dmg = damage * falloff;
      op.hp = Math.max(0, op.hp - dmg);
      op.suppression = Math.min(100, op.suppression + 55);
      op.woundsTaken++;
      op.heartRateBpm = Math.min(170, op.heartRateBpm + 24);
      operatorsHit++;
      const lethal = op.hp <= 0 || dmg > 90;
      state.goreEvents.push({
        kind: 'ARTERIAL_SPRAY',
        tick: state.tick,
        entityId: op.id,
        isOperator: true,
        pos: { x: op.x, y: op.y + 1.0, z: op.z },
        dir: { x: 0.3, y: 0.9, z: 0.3 },
        force: 1.7,
        limbTag: 'TORSO',
      });
      if (lethal) {
        op.hp = 0;
        op.healthState = 'KIA';
        op.bleedTimerTicks = 0;
        state.stats.opsKia++;
        state.audioEvents.push({ kind: 'FLATLINE', tick: state.tick, opId: op.id });
        emitBlastGore(state, op.id, true, op.x, op.y, op.z, 2.0, true);
        // Captain hop if this was the active op for a player
        for (const pid of state.playerIds) {
          if (state.activeOpByPlayer[pid] !== op.id) continue;
          const next = state.operators.find(
            (o) => o.playerId === pid && o.id !== op.id && o.healthState !== 'KIA'
          );
          if (next) {
            state.activeOpByPlayer[pid] = next.id;
            state.audioEvents.push({
              kind: 'CAPTAIN_HOP',
              tick: state.tick,
              playerId: pid,
              deadOpId: op.id,
              deadCallsign: op.callsign,
              newOpId: next.id,
              newCallsign: next.callsign,
              newPos: { x: next.x, y: next.y, z: next.z },
            });
          }
        }
      } else if (op.hp > 0 && op.healthState === 'HEALTHY') {
        op.healthState = dmg >= 50 ? 'DOWNED' : 'BLEEDING';
        if (op.healthState === 'DOWNED') op.downedTimerTicks = 120;
        else op.bleedTimerTicks = 160;
      }
    }
  }

  // Enemies
  for (const en of state.enemies) {
    if (!en.alive) continue;
    const d2 = Math.hypot(en.x - x, en.z - z);
    if (d2 > radius) continue;
    const falloff = Math.max(0.3, 1 - (d2 / radius) * 0.62);
    const dmg = damage * falloff;
    en.hp = Math.max(0, en.hp - dmg);
    en.suppression = Math.min(100, en.suppression + 65);
    en.alertState = 'COMBAT';
    en.spottedByPlayers = true;
    enemiesHit++;
    const lethal = en.hp <= 0;
    if (lethal) {
      en.alive = false;
      state.stats.enemiesKilled++;
      if (en.isHvt || en.archetype === 'HVT') {
        state.hvtEliminated = true;
        state.matchEvents.push({
          tick: state.tick,
          kind: 'HVT_ELIMINATED',
          detail: `${en.archetype} neutralized by blast`,
        });
      }
      state.highlightTicks.push({
        tick: state.tick,
        kind: 'DISMEMBERMENT',
        label: opts.label ?? 'AIR SUPPORT KILL',
      });
    }
    emitBlastGore(state, en.id, false, en.x, en.y, en.z, lethal ? 2.1 : 1.2, lethal);
    if (lethal) {
      // Dismembered corpse persistence is represented by 18+ gore events
      state.goreEvents.push({
        kind: 'DISMEMBERMENT',
        tick: state.tick,
        entityId: en.id,
        isOperator: false,
        pos: { x: en.x, y: en.y + 0.9, z: en.z },
        dir: { x: 0.3, y: 1, z: 0.2 },
        force: 2.2,
        limbTag: 'RIGHT_ARM',
        weaponId: BLAST_WEAPON,
        gibCount: 6,
      });
    }
  }

  // Hostages caught in blast
  for (const h of state.hostages) {
    if (!h.alive || h.rescued) continue;
    if (Math.hypot(h.x - x, h.z - z) <= radius) {
      h.alive = false;
      h.rescued = false;
      radio(state, 'OVERLORD', 'Civilian hostage down in the strike zone — collateral!', 'CRITICAL');
      state.goreEvents.push({
        kind: 'CRUSH_GORE',
        tick: state.tick,
        entityId: h.id,
        isOperator: false,
        pos: { x: h.x, y: h.elevation === 1 ? ROOF_HEIGHT : 0.4, z: h.z },
        dir: { x: 0, y: 1, z: 0 },
        force: 1.8,
        limbTag: 'TORSO',
        radius: 1.2,
      });
    }
  }

  const wallsCollapsed = damageWallsInRadius(state, x, z, radius * 1.15, damage * (opts.wallMult ?? 1));
  damageEwJammersInRadius(state, x, z, radius, damage);
  // Detonate fuel/propane hazards caught in blast
  for (const hz of state.hazards) {
    if (hz.state === 'DETONATED' || hz.state === 'TRIGGERED') continue;
    if (Math.hypot(hz.x - x, hz.z - z) <= radius) {
      hz.hp = Math.max(0, hz.hp - damage);
      if (hz.hp <= 0) {
        hz.state = 'DETONATED';
        state.firePools.push({
          id: `fp_${state.nextEntitySeq++}`,
          x: hz.x,
          z: hz.z,
          elevation: hz.elevation,
          radius: 2.4,
          ticksLeft: 200,
        });
        state.audioEvents.push({
          kind: 'EXPLOSION',
          tick: state.tick,
          blastKind: 'RPG',
          pos: { x: hz.x, y: hz.y, z: hz.z },
        });
      }
    }
  }

  void elevation;
  return { enemiesHit, operatorsHit, wallsCollapsed };
}

function triggerAirstrike(state: SimState, strikeIdx: number): void {
  const s = state.airstrikes[strikeIdx];
  if (!s || s.triggered) return;
  s.triggered = true;
  radio(state, 'CAS', `Strike on target — ${s.kind}!`, 'INFO');

  if (s.kind === 'A10_BRRRT') {
    const len = A10_STRAFE_LENGTH;
    const dx = s.dirX;
    const dz = s.dirZ;
    for (let k = -2; k <= 2; k++) {
      const px = s.x + dx * k * (len / 5);
      const pz = s.z + dz * k * (len / 5);
      applyBlast(state, px, s.elevation === 1 ? ROOF_HEIGHT : 0.4, pz, s.elevation, {
        radius: A10_STRAFE_RADIUS,
        damage: 72,
        friendlyFire: true,
        dismember: true,
        wallMult: 0.7,
        label: 'A-10 BRRRRT',
      });
    }
    state.audioEvents.push({
      kind: 'AIRSTRIKE_A10',
      tick: state.tick,
      pos: { x: s.x, y: 1, z: s.z },
    });
    s.ticksLeft = 70;
  } else if (s.kind === 'F16_JDAM') {
    applyBlast(state, s.x, s.elevation === 1 ? ROOF_HEIGHT : 0.4, s.z, s.elevation, {
      radius: JDAM_RADIUS,
      damage: 165,
      friendlyFire: true,
      dismember: true,
      wallMult: 1.35,
      label: 'F-16 JDAM',
    });
    state.audioEvents.push({
      kind: 'AIRSTRIKE_JDAM',
      tick: state.tick,
      pos: { x: s.x, y: 1, z: s.z },
    });
    state.smokes.push({
      id: `smoke_${state.nextEntitySeq++}`,
      x: s.x,
      z: s.z,
      elevation: s.elevation,
      radius: 6.2,
      ticksLeft: 160,
      maxTicks: 160,
      kind: 'MASONRY_DUST',
    });
    state.highlightTicks.push({ tick: state.tick, kind: 'DISMEMBERMENT', label: 'JDAM BUNKER BUSTER' });
    s.ticksLeft = 90;
  } else {
    // AC-130 calibers
    const is105 = s.kind === 'AC130_105MM';
    const is40 = s.kind === 'AC130_40MM';
    const radius = is105 ? AC130_105MM_RADIUS : is40 ? AC130_40MM_RADIUS : AC130_25MM_RADIUS;
    const damage = is105 ? 165 : is40 ? 92 : 40;
    applyBlast(state, s.x, s.elevation === 1 ? ROOF_HEIGHT : 0.4, s.z, s.elevation, {
      radius,
      damage,
      friendlyFire: true,
      dismember: is105 || is40,
      wallMult: is105 ? 1.25 : is40 ? 0.85 : 0.25,
      label: is105 ? 'AC-130 105MM' : is40 ? 'AC-130 40MM' : 'AC-130 25MM',
    });
    if (is40) {
      // 3-round Bofors salvo stagger
      applyBlast(state, s.x + 0.8, 0.4, s.z - 0.5, s.elevation, {
        radius,
        damage: 58,
        friendlyFire: true,
        dismember: false,
        wallMult: 0.6,
      });
    }
    if (is105) {
      state.highlightTicks.push({ tick: state.tick, kind: 'DISMEMBERMENT', label: '105MM HOWITZER' });
      state.goreEvents.push({
        kind: 'BLAST_CHAR',
        tick: state.tick,
        entityId: 'crater',
        isOperator: false,
        pos: { x: s.x, y: s.elevation === 1 ? ROOF_HEIGHT : 0, z: s.z },
        dir: { x: 0, y: 1, z: 0 },
        force: 2.6,
        limbTag: 'NONE',
        radius: AC130_105MM_RADIUS * 0.9,
      });
    }
    state.audioEvents.push({
      kind: 'AC130_FIRE',
      tick: state.tick,
      caliber: is105 ? '105MM' : is40 ? '40MM' : '25MM',
      pos: { x: s.x, y: 1, z: s.z },
    });
    s.ticksLeft = 30;
  }
}

function triggerAirstrikeByKind(
  state: SimState,
  kind: 'A10_BRRRT' | 'F16_JDAM',
  x: number,
  z: number,
  dirX: number,
  dirZ: number,
  elevation: Elevation,
  playerId: string,
  countdown: number
): void {
  const len = Math.hypot(dirX, dirZ) || 1;
  state.airstrikes.push({
    id: `air_${state.nextEntitySeq++}`,
    kind,
    x,
    z,
    elevation,
    dirX: dirX / len,
    dirZ: dirZ / len,
    countdownTicks: countdown,
    ticksLeft: 120,
    triggered: false,
    playerId,
  });
}

export function applyAirSupportCommand(state: SimState, cmd: SimCommand): void {
  switch (cmd.type) {
    case 'CALL_AC130_ORBIT': {
      if (hasAliveEwJammer(state)) {
        pushRadioJammed(state, 'AC-130 orbit denied');
        break;
      }
      if (state.ac130Orbit && state.ac130Orbit.active) {
        radio(state, 'OVERLORD', 'Spectre already on station.', 'INFO');
        break;
      }
      const dur = Math.max(40, cmd.durationTicks ?? AC130_DURATION_TICKS);
      state.ac130Orbit = {
        active: true,
        playerId: cmd.playerId,
        ticksLeft: dur,
        totalTicks: dur,
        shotsFired: 0,
        lastFireTick: -999,
      };
      radio(state, 'OVERLORD', 'AC-130 Spectre on station — cleared hot, call your fire mission!', 'INFO');
      state.audioEvents.push({
        kind: 'AC130_FIRE',
        tick: state.tick,
        caliber: '25MM',
        pos: { x: 30, y: 24, z: 30 },
      });
      break;
    }
    case 'AC130_FIRE': {
      if (hasAliveEwJammer(state)) {
        pushRadioJammed(state, 'AC-130 fire mission denied');
        break;
      }
      if (!state.ac130Orbit || !state.ac130Orbit.active) {
        radio(state, 'OVERLORD', 'No Spectre on station — call AC-130 orbit first.', 'WARN');
        break;
      }
      const cal = cmd.caliber;
      const delay =
        cal === '105MM'
          ? AC130_105MM_DELAY_TICKS
          : cal === '40MM'
            ? AC130_40MM_DELAY_TICKS
            : AC130_25MM_DELAY_TICKS;
      state.ac130Orbit.shotsFired++;
      state.ac130Orbit.lastFireTick = state.tick;
      state.airstrikes.push({
        id: `air_${state.nextEntitySeq++}`,
        kind: cal === '105MM' ? 'AC130_105MM' : cal === '40MM' ? 'AC130_40MM' : 'AC130_25MM',
        x: cmd.x,
        z: cmd.z,
        elevation: cmd.elevation ?? 0,
        dirX: 0,
        dirZ: 1,
        countdownTicks: delay,
        ticksLeft: delay + 30,
        triggered: false,
        playerId: cmd.playerId,
      });
      const txt =
        cal === '105MM'
          ? 'Cleared hot, 105 out — splash in three...'
          : cal === '40MM'
            ? '40 mike-mike firing, two mikes out.'
            : '25 mike-mike, guns hot!';
      radio(state, 'SPECTRE', txt, 'WARN');
      break;
    }
    case 'CALL_AIRSTRIKE': {
      if (hasAliveEwJammer(state)) {
        pushRadioJammed(state, 'Airstrike denied');
        break;
      }
      const dx = cmd.dirX ?? 0;
      const dz = cmd.dirZ ?? 1;
      triggerAirstrikeByKind(
        state,
        cmd.kind,
        cmd.x,
        cmd.z,
        dx,
        dz,
        cmd.elevation ?? 0,
        cmd.playerId,
        AIRSTRIKE_COUNTDOWN_TICKS
      );
      radio(
        state,
        'JTAC',
        cmd.kind === 'A10_BRRRT'
          ? 'A-10 gun run inbound — stay clear of the street!'
          : 'F-16 JDAM inbound — danger close!',
        'WARN'
      );
      break;
    }
    case 'CALL_ISR_DRONE': {
      if (hasAliveEwJammer(state)) {
        pushRadioJammed(state, 'ISR tasking denied');
        break;
      }
      const radius = cmd.radius ?? ISR_DRONE_DEFAULT_RADIUS;
      state.isrDrone = {
        active: true,
        x: cmd.x,
        z: cmd.z,
        radius,
        ticksLeft: ISR_DRONE_DURATION_TICKS,
        totalTicks: ISR_DRONE_DURATION_TICKS,
      };
      state.audioEvents.push({
        kind: 'ISR_SWEEP',
        tick: state.tick,
        pos: { x: cmd.x, y: 8, z: cmd.z },
      });
      radio(state, 'REAPER', 'MQ-9 ISR on station — thermal feed active for 18 mikes.', 'INFO');
      tagIsrContacts(state, cmd.x, cmd.z, radius);
      break;
    }
    case 'ZIPTIE_HVT': {
      const activeId = state.activeOpByPlayer[cmd.playerId];
      const op =
        (cmd.opId ? state.operators.find((o) => o.id === cmd.opId) : undefined) ??
        state.operators.find((o) => o.id === activeId);
      if (!op || op.healthState === 'KIA') break;
      // Wounded HVT hostage or live HVT enemy within reach
      let tied = false;
      for (const h of state.hostages) {
        if (!h.hvtWounded || h.zipTied || !h.alive) continue;
        if (Math.hypot(h.x - op.x, h.z - op.z) <= 4.2) {
          h.zipTied = true;
          h.bound = false;
          h.rescued = true;
          tied = true;
        }
      }
      for (const en of state.enemies) {
        if (!en.alive || !(en.isHvt || en.archetype === 'HVT')) continue;
        if (Math.hypot(en.x - op.x, en.z - op.z) <= 4.2) {
          en.zipTied = true;
          en.alertState = 'SUPPRESSING';
          en.spottedByPlayers = true;
          tied = true;
          if (state.mode === 'RAID') state.hvtEliminated = true;
        }
      }
      if (tied) {
        for (const en of state.enemies) {
          if (en.alive) en.spottedByPlayers = true;
        }
        for (const j of state.ewJammers) {
          // mark jammer roof location visible via damage once? handled by enemy tags
          void j;
        }
        state.highlightTicks.push({ tick: state.tick, kind: 'CAPTAIN_HOP', label: 'HVT ZIP-TIED — INTEL REVEAL' });
        radio(state, 'ACTUAL', 'HVT zip-tied and secured — intel net wide open!', 'INFO');
      }
      break;
    }
    default:
      break;
  }
}

function tagIsrContacts(state: SimState, cx: number, cz: number, radius: number): void {
  let tagged = 0;
  for (const en of state.enemies) {
    if (!en.alive) continue;
    if (Math.hypot(en.x - cx, en.z - cz) <= radius) {
      if (!en.spottedByPlayers) tagged++;
      en.spottedByPlayers = true;
    }
  }
  for (const ied of state.map.ieds) {
    if (Math.hypot(ied.x - cx, ied.z - cz) <= radius) {
      ied.disarmed = true;
      ied.armed = false;
    }
  }
  void tagged;
}

export function stepAirSupport(state: SimState): void {
  // 0. Player projectiles/suppressive rounds can shoot out EW jammer antennas
  for (const p of state.projectiles) {
    if (!p.isOperator || p.ttlTicks <= 0) continue;
    if (checkProjectileHitEwJammers(state, p.x, p.y, p.z, Math.max(28, p.damage))) {
      p.ttlTicks = 0;
    }
  }

  // 1. AC-130 orbit lifetime
  if (state.ac130Orbit && state.ac130Orbit.active) {
    state.ac130Orbit.ticksLeft = Math.max(0, state.ac130Orbit.ticksLeft - 1);
    if (state.ac130Orbit.ticksLeft <= 0) {
      state.ac130Orbit.active = false;
      radio(state, 'SPECTRE', 'Spectre off station — winchester.', 'INFO');
    }
  }

  // 2. Pending airstrikes / AC-130 shells
  for (let i = state.airstrikes.length - 1; i >= 0; i--) {
    const s = state.airstrikes[i];
    if (!s.triggered) {
      s.countdownTicks = Math.max(0, s.countdownTicks - 1);
      if (s.countdownTicks <= 0) {
        triggerAirstrike(state, i);
      }
    } else {
      s.ticksLeft--;
    }
    if (s.ticksLeft <= 0) state.airstrikes.splice(i, 1);
  }

  // 3. OpFor mortar shells in flight
  for (let i = state.mortarShells.length - 1; i >= 0; i--) {
    const m = state.mortarShells[i];
    m.ticksLeft--;
    if (m.ticksLeft <= 0) {
      applyBlast(state, m.x, m.elevation === 1 ? ROOF_HEIGHT : 0.3, m.z, m.elevation, {
        radius: m.radius,
        damage: m.damage,
        friendlyFire: true,
        wallMult: 0.55,
        label: 'MORTAR',
      });
      state.goreEvents.push({
        kind: 'BLAST_CHAR',
        tick: state.tick,
        entityId: 'mortar_crater',
        isOperator: false,
        pos: { x: m.x, y: 0, z: m.z },
        dir: { x: 0, y: 1, z: 0 },
        force: 1.8,
        limbTag: 'NONE',
        radius: m.radius * 0.75,
      });
      state.audioEvents.push({
        kind: 'MORTAR_IMPACT',
        tick: state.tick,
        pos: { x: m.x, y: 0.2, z: m.z },
      });
      state.mortarShells.splice(i, 1);
    }
  }

  // 4. Scheduled OpFor mortar team fire (deterministic telegraph)
  if (
    state.phase === 'LIVE' &&
    state.tick >= state.nextMortarTick &&
    state.enemies.some((e) => e.alive && !e.zipTied)
  ) {
    const liveOps = state.operators.filter((o) => o.healthState !== 'KIA');
    if (liveOps.length > 0) {
      const idxPick = state.tick % liveOps.length;
      const op = liveOps[idxPick];
      const offset = ((state.tick % 5) - 2) * 0.7;
      const mx = Math.max(1, Math.min(59, op.x + offset));
      const mz = Math.max(1, Math.min(59, op.z - 1.6 + offset * 0.5));
      state.mortarShells.push({
        id: `mortar_${state.nextEntitySeq++}`,
        x: mx,
        z: mz,
        elevation: op.elevation,
        ticksLeft: MORTAR_FLIGHT_TICKS,
        totalTicks: MORTAR_FLIGHT_TICKS,
        radius: MORTAR_RADIUS,
        damage: MORTAR_DAMAGE,
      });
      state.audioEvents.push({
        kind: 'MORTAR_INCOMING',
        tick: state.tick,
        pos: { x: mx, y: 0.2, z: mz },
      });
      radio(state, 'ACTUAL', 'Incoming mortar! Whistle up — find cover!', 'CRITICAL');
    }
    state.nextMortarTick = state.tick + MORTAR_INTERVAL_TICKS;
  }

  // 5. S-Vest suicide rushers: sprint toward nearest living operator, beep, detonate in range
  for (const en of state.enemies) {
    if (!en.alive || en.archetype !== 'SVEST_RUSHER') continue;
    let nearest: SimOperator | null = null;
    let bestDist = Infinity;
    for (const op of state.operators) {
      if (op.healthState === 'KIA' || op.healthState === 'DOWNED') continue;
      const d = Math.hypot(op.x - en.x, op.z - en.z);
      if (d < bestDist) {
        bestDist = d;
        nearest = op;
      }
    }
    if (!nearest) continue;
    en.alertState = 'COMBAT';
    en.spottedByPlayers = true;
    if (state.tick % 12 === 0) {
      state.audioEvents.push({
        kind: 'SVEST_BEEP',
        tick: state.tick,
        pos: { x: en.x, y: en.y + 1.0, z: en.z },
      });
    }
    // Beeline pursuit on same elevation or descend to ground if needed
    const speed = 4.25 / TICK_RATE;
    if (bestDist > SVEST_TRIGGER_RANGE) {
      const nx = (nearest.x - en.x) / bestDist;
      const nz = (nearest.z - en.z) / bestDist;
      en.x = Math.max(1.2, Math.min(58.8, en.x + nx * speed));
      en.z = Math.max(1.2, Math.min(58.8, en.z + nz * speed));
      en.y = nearest.elevation === 1 ? ROOF_HEIGHT : 0;
      en.elevation = nearest.elevation;
      en.yaw = Math.atan2(nx, nz);
      en.path = [];
    } else {
      // Detonate!
      const ex = en.x;
      const ez = en.z;
      const ey = en.y;
      const elev = en.elevation;
      en.alive = false;
      state.stats.enemiesKilled++;
      state.audioEvents.push({ kind: 'SVEST_DETONATE', tick: state.tick, pos: { x: ex, y: ey, z: ez } });
      state.audioEvents.push({ kind: 'EXPLOSION', tick: state.tick, blastKind: 'RPG', pos: { x: ex, y: ey, z: ez } });
      state.highlightTicks.push({ tick: state.tick, kind: 'DISMEMBERMENT', label: 'S-VEST DETONATION' });
      emitBlastGore(state, en.id, false, ex, ey, ez, 2.4, true);
      applyBlast(state, ex, ey + 0.5, ez, elev, {
        radius: SVEST_BLAST_RADIUS,
        damage: SVEST_BLAST_DAMAGE,
        friendlyFire: true,
        wallMult: 0.45,
        dismember: true,
        label: 'S-VEST',
      });
    }
  }

  // 6. MQ-9 ISR drone loiter + auto-tagging
  if (state.isrDrone && state.isrDrone.active) {
    state.isrDrone.ticksLeft = Math.max(0, state.isrDrone.ticksLeft - 1);
    if (state.tick % 10 === 0) {
      tagIsrContacts(state, state.isrDrone.x, state.isrDrone.z, state.isrDrone.radius);
    }
    if (state.isrDrone.ticksLeft <= 0) {
      state.isrDrone.active = false;
      radio(state, 'REAPER', 'MQ-9 ISR loiter complete — feed lost.', 'INFO');
    }
  }

  // 7. EW Jammers pulse + hum
  for (const j of state.ewJammers) {
    if (!j.alive) continue;
    j.pulseTicks = (j.pulseTicks + 1) % 40;
    if (j.pulseTicks === 0) {
      state.audioEvents.push({
        kind: 'EW_JAMMER_HUM',
        tick: state.tick,
        pos: { x: j.x, y: j.elevation === 1 ? ROOF_HEIGHT + 1.2 : 1.2, z: j.z },
      });
    }
  }

  // 8. Auto-drop tactical chemlights in cleared interior rooms
  if (state.tick >= state.nextChemlightTick) {
    const activeOp = state.operators.find(
      (o) => o.healthState !== 'KIA' && state.activeOpByPlayer[o.playerId] === o.id
    );
    if (activeOp) {
      const wt = worldToTile(activeOp.x, activeOp.z);
      const i = idx(wt.tx, wt.tz);
      if (state.map.ground[i] === 'INTERIOR') {
        const exists = state.chemlights.some(
          (c) => Math.hypot(c.x - activeOp.x, c.z - activeOp.z) < 3.2
        );
        if (!exists && state.chemlights.length < 48) {
          state.chemlights.push({
            id: `chem_${state.nextEntitySeq++}`,
            x: activeOp.x + 0.4,
            z: activeOp.z - 0.4,
            elevation: activeOp.elevation,
            color: 0x5aff7a,
            ticksLeft: CHEMLIGHT_LIFETIME_TICKS,
          });
        }
      }
    }
    state.nextChemlightTick = state.tick + CHEMLIGHT_INTERVAL_TICKS;
  }

  // 9. Hostage rescue proximity
  for (const h of state.hostages) {
    if (!h.alive || !h.bound || h.rescued) continue;
    for (const op of state.operators) {
      if (op.healthState === 'KIA') continue;
      if (Math.hypot(op.x - h.x, op.z - h.z) <= 2.4 && Math.abs(op.elevation - h.elevation) <= 0) {
        h.bound = false;
        h.rescued = true;
        radio(state, op.callsign, 'Hostage secured — keep them clear of the blast zone!', 'INFO');
        break;
      }
    }
  }

  // 10. Chemlight expiry
  if (state.chemlights.length > 0) {
    state.chemlights = state.chemlights.filter((c) => --c.ticksLeft > 0);
  }
  void idx;
}

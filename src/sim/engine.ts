import { updateEnemyAI, updateSquadAI, type AIActions } from './ai.ts';
import { applyAirSupportCommand, stepAirSupport } from './airSupport.ts';
import {
  BLEED_DAMAGE_PER_SEC,
  BLEED_TICK_INTERVAL,
  BREACH_SHRAPNEL_DAMAGE,
  BREACH_SHRAPNEL_RANGE,
  CAS_ACTIVE_TICKS,
  CAS_COUNTDOWN_TICKS,
  CHEMLIGHT_LIFETIME_TICKS,
  CLAYMORE_ARM_TICKS,
  EW_JAMMER_BLOCK_RADIUS,
  MORTAR_INTERVAL_TICKS,
  CLAYMORE_BLAST_RADIUS,
  CLAYMORE_DAMAGE,
  CLAYMORE_TRIGGER_RANGE,
  COOP_SCALING,
  DEFEND_QRF_DURATION_TICKS,
  DOWNED_BLEEDOUT_TICKS,
  ENEMY_BASE_SPEED,
  EXTRACT_DURATION_TICKS,
  FIRE_POOL_DURATION_TICKS,
  FIXED_DT,
  FLARE_DURATION_TICKS,
  FLASHBANG_BLIND_TICKS,
  FLASHBANG_RADIUS,
  OP_BASE_SPEED,
  OP_DRAG_SPEED,
  PLANNING_DURATION_TICKS,
  ROLE_DEFAULT_WEAPON,
  ROLE_LOADOUT,
  ROOF_HEIGHT,
  SCENARIO_META,
  SHUTTER_TOGGLE_TICKS,
  SMOKE_DURATION_TICKS,
  SMOKE_RADIUS,
  STABILIZE_TICKS,
  SUPPRESSION_DECAY_PER_TICK,
  SUPPRESSION_PINNED_THRESHOLD,
  TAP_RACK_CLEAR_TICKS,
  TICK_RATE,
  WEAPONS,
} from './config.ts';
import {
  buildScenario,
  getDoorAtTile,
  getWallMaterial,
  idx,
  isWallIntact,
  patrolSpecsToWaypoints,
  tileToWorld,
  worldToTile,
  type EnemySpawnSpec,
} from './maps.ts';
import {
  findPath,
  getCoverProtection,
  hasLineOfSight,
  isPositionInCover,
  raycastLOS,
} from './nav.ts';
import { rngFloat, rngInt, rngPick } from './prng.ts';
import type {
  CoverProp,
  Elevation,
  EnemyArchetype,
  EnvHazard,
  GameMode,
  HitZone,
  LimbTag,
  MapLight,
  OperatorProfile,
  OpforMemory,
  SimCommand,
  SimEnemy,
  SimOperator,
  SimState,
  WeaponId,
} from './types.ts';

// ============================================================================
// Initialization
// ============================================================================

export interface CreateSimOptions {
  seed: number;
  mode: GameMode;
  playerSquads: { playerId: string; squad: OperatorProfile[] }[];
  skipPlanning?: boolean;
  opforMemory?: OpforMemory;
}

const ENEMY_ARCHETYPE_STATS: Record<
  EnemyArchetype,
  { weaponId: WeaponId; maxHp: number }
> = {
  RIFLEMAN: { weaponId: 'AK47', maxHp: 78 },
  SHOTGUN_RUSHER: { weaponId: 'SHOTGUN_12G', maxHp: 88 },
  RPK_GUNNER: { weaponId: 'RPK_LMG', maxHp: 96 },
  RPG_FLANKER: { weaponId: 'RPG7', maxHp: 85 },
  HVT: { weaponId: 'AK47', maxHp: 130 },
  COUNTER_SNIPER: { weaponId: 'MK11_DMR', maxHp: 82 },
  SVEST_RUSHER: { weaponId: 'AK47', maxHp: 74 },
};

const LIMB_POOL: readonly LimbTag[] = [
  'HEAD',
  'LEFT_ARM',
  'RIGHT_ARM',
  'LEFT_LEG',
  'RIGHT_LEG',
];

function createEnemyEntity(
  state: SimState,
  spec: EnemySpawnSpec,
  hpMult: number
): SimEnemy {
  const w = tileToWorld(spec.tx, spec.tz);
  const arch = ENEMY_ARCHETYPE_STATS[spec.archetype];
  const weapon = WEAPONS[arch.weaponId];
  const maxHp = Math.round(arch.maxHp * hpMult);
  return {
    id: `en_${state.nextEntitySeq++}`,
    archetype: spec.archetype,
    weaponId: arch.weaponId,
    isHvt: Boolean(spec.isHvt),
    x: w.x,
    y: spec.elevation === 1 ? ROOF_HEIGHT : 0,
    z: w.z,
    elevation: spec.elevation,
    yaw: Math.PI,
    hp: maxHp,
    maxHp,
    suppression: 0,
    alive: true,
    ammoInMag: weapon.magSize,
    reloadTicksLeft: 0,
    fireCooldownTicks: rngInt(state, 5, 18),
    alertState: 'PATROL',
    lastKnownTargetPos: null,
    patrolPoints: patrolSpecsToWaypoints(spec.patrol),
    patrolIndex: 0,
    path: [],
    repathCooldown: 0,
    flashBlindTicks: 0,
    muzzleFlashTicks: 0,
    missingLimb: 'NONE',
    stridePhase: 0,
    spottedByPlayers: false,
    heardTicksLeft: 0,
    lensGlintTicks: 0,
  };
}

export function createSimState(options: CreateSimOptions): SimState {
  const blueprint = buildScenario(options.mode, options.opforMemory);
  const coop = options.playerSquads.length > 1;
  const playerIds = options.playerSquads.map((p) => p.playerId);
  const activeOpByPlayer: Record<string, string> = {};

  const state: SimState = {
    tick: 0,
    seed: options.seed >>> 0,
    rngState: (options.seed || 1337) >>> 0,
    mode: options.mode,
    scenarioName: SCENARIO_META[options.mode].name,
    phase: options.skipPlanning ? 'LIVE' : 'PLANNING',
    planningTicksLeft: options.skipPlanning ? 0 : PLANNING_DURATION_TICKS,
    objectiveTimerTicks: options.mode === 'DEFEND' ? DEFEND_QRF_DURATION_TICKS : 0,
    extractTimerTicks: 0,
    wave: 1,
    maxWaves: options.mode === 'DEFEND' ? 4 : 1,
    nextWaveTicks:
      options.mode === 'DEFEND'
        ? Math.round(26 * TICK_RATE * (coop ? COOP_SCALING.waveIntervalMultiplier : 1))
        : 0,
    coop,
    playerIds,
    activeOpByPlayer,
    map: blueprint.map,
    operators: [],
    enemies: [],
    projectiles: [],
    smokes: [],
    claymores: [],
    pings: [],
    explosions: [],
    acousticRings: [],
    goreEvents: [],
    audioEvents: [],
    matchEvents: [],
    stats: {
      shotsFired: 0,
      hits: 0,
      enemiesKilled: 0,
      opsKia: 0,
      breaches: 0,
      alliesStabilized: 0,
      dismemberments: 0,
    },
    hvtEliminated: false,
    intelSecured: false,
    extractCalled: false,
    nextEntitySeq: 1,
    interactables: blueprint.interactables,
    hazards: blueprint.hazards,
    firePools: [],
    casRuns: [],
    flares: [],
    technicals: [],
    wallC4Charges: [],
    intelBriefWarning: blueprint.intelBriefWarning,
    highlightTicks: [],
    opforDelta: {
      doorBreachCounts: {},
      rooftopKillCount: 0,
      smokeUsageCount: 0,
      nightSilentKills: 0,
    },
    ac130Orbit: null,
    airstrikes: [],
    isrDrone: null,
    mortarShells: [],
    ewJammers: (blueprint.ewJammers ?? []).map((spec) => {
      const w = tileToWorld(spec.tx, spec.tz);
      return {
        id: spec.id,
        x: w.x,
        z: w.z,
        elevation: spec.elevation,
        alive: true,
        hp: 180,
        maxHp: 180,
        radius: EW_JAMMER_BLOCK_RADIUS,
        pulseTicks: 0,
      };
    }),
    chemlights: (blueprint.chemlights ?? []).map((spec) => {
      const w = tileToWorld(spec.tx, spec.tz);
      return {
        id: spec.id,
        x: w.x,
        z: w.z,
        elevation: spec.elevation,
        color: spec.color,
        ticksLeft: CHEMLIGHT_LIFETIME_TICKS,
      };
    }),
    hostages: (blueprint.hostages ?? []).map((spec) => {
      const w = tileToWorld(spec.tx, spec.tz);
      return {
        id: spec.id,
        x: w.x,
        z: w.z,
        elevation: spec.elevation,
        bound: spec.bound,
        rescued: false,
        alive: true,
        hvtWounded: Boolean(spec.hvtWounded),
        zipTied: false,
      };
    }),
    nextMortarTick: MORTAR_INTERVAL_TICKS,
    nextChemlightTick: 60,
  };

  options.playerSquads.forEach((ps, playerIdx) => {
    const spawns =
      playerIdx === 0 ? blueprint.map.spawnPoints : blueprint.map.coopSpawnPoints;
    ps.squad.slice(0, 5).forEach((profile, slotIdx) => {
      const sp = spawns[slotIdx % spawns.length];
      const loadout = ROLE_LOADOUT[profile.role];
      const weaponId = ROLE_DEFAULT_WEAPON[profile.role];
      const weapon = WEAPONS[weaponId];

      const effStats = { ...profile.stats };
      for (const tr of profile.traits) {
        if (tr.statMods.aim) effStats.aim += tr.statMods.aim;
        if (tr.statMods.reload) effStats.reload += tr.statMods.reload;
        if (tr.statMods.composure) effStats.composure += tr.statMods.composure;
        if (tr.statMods.moveSpeed) effStats.moveSpeed += tr.statMods.moveSpeed;
      }
      effStats.aim = Math.max(0.6, Math.min(1.5, effStats.aim));
      effStats.reload = Math.max(0.65, Math.min(1.5, effStats.reload));
      effStats.composure = Math.max(0.6, Math.min(1.5, effStats.composure));
      effStats.moveSpeed = Math.max(0.7, Math.min(1.35, effStats.moveSpeed));

      const numMags = Math.max(3, Math.ceil(weapon.reserveAmmo / weapon.magSize) + 1);
      const mags = new Array<number>(numMags).fill(weapon.magSize);

      const opId = `op_${ps.playerId}_${slotIdx + 1}`;
      const op: SimOperator = {
        id: opId,
        profileId: profile.id,
        playerId: ps.playerId,
        slotIndex: slotIdx,
        callsign: profile.callsign,
        role: profile.role,
        weaponId,
        x: sp.x,
        y: sp.elevation === 1 ? ROOF_HEIGHT : 0,
        z: sp.z,
        elevation: sp.elevation,
        yaw: 0,
        aimSectorYaw: null,
        hp: loadout.maxHp,
        maxHp: loadout.maxHp,
        suppression: 0,
        healthState: 'HEALTHY',
        bleedTimerTicks: 0,
        downedTimerTicks: 0,
        stabilized: false,
        ammoInMag: weapon.magSize,
        reserveAmmo: weapon.reserveAmmo,
        reloadTicksLeft: 0,
        fireCooldownTicks: 0,
        smokesLeft: loadout.smokes,
        flashbangsLeft: loadout.flashbangs,
        claymoresLeft: loadout.claymores,
        overwatchActive: profile.role === 'OVERWATCH' && sp.elevation === 1,
        draggingOpId: null,
        draggedByOpId: null,
        inCover: isPositionInCover(blueprint.map, sp.x, sp.z, sp.elevation),
        pinnedTicks: 0,
        path: [],
        pendingOrder: null,
        suppressTarget: null,
        stats: effStats,
        kills: 0,
        woundsTaken: 0,
        rooftopKills: 0,
        breachKills: 0,
        closeKills: 0,
        alliesSaved: 0,
        survivedBlast: false,
        missingLimb: 'NONE',
        flashBlindTicks: 0,
        muzzleFlashTicks: 0,
        stridePhase: 0,
        aiManaged: false,
        helmetIntact: true,
        lungTrauma: false,
        armWounded: false,
        legWounded: false,
        coughCooldownTicks: 0,
        mags,
        activeMagIdx: 0,
        dustJamHeat: 0,
        jamTicksLeft: 0,
        usingSidearm: false,
        mountedMgId: null,
        casChargesLeft: profile.role === 'CAPTAIN' || slotIdx === 0 ? 2 : 1,
        supportChargesLeft: 2,
        c4Left: profile.role === 'BREACHER' ? 3 : 1,
        heartRateBpm: 72,
      };
      state.operators.push(op);
      if (slotIdx === 0) {
        state.activeOpByPlayer[ps.playerId] = opId;
      }
    });
  });

  const hpMult = coop ? COOP_SCALING.enemyHpMultiplier : 1.0;
  for (const spec of blueprint.initialEnemies) {
    state.enemies.push(createEnemyEntity(state, spec, hpMult));
  }
  if (coop) {
    const extraCount = Math.max(
      3,
      Math.round(blueprint.initialEnemies.length * (COOP_SCALING.enemyCountMultiplier - 1))
    );
    for (let i = 0; i < extraCount; i++) {
      const ws = blueprint.waveSpawns[i % blueprint.waveSpawns.length];
      const archetype: EnemyArchetype =
        i % 3 === 0 ? 'SHOTGUN_RUSHER' : i % 3 === 1 ? 'RPK_GUNNER' : 'RIFLEMAN';
      state.enemies.push(
        createEnemyEntity(
          state,
          { archetype, tx: ws.tx, tz: ws.tz, elevation: ws.elevation },
          hpMult
        )
      );
    }
  }

  emitRadio(
    state,
    'ACTUAL',
    blueprint.intelBriefWarning
      ? `${blueprint.intelBriefWarning}`
      : options.skipPlanning
        ? `${state.scenarioName} — Weapons free. Execute!`
        : `${state.scenarioName} — 30s planning phase. Set breach & overwatch orders, or press READY.`,
    blueprint.intelBriefWarning ? 'WARN' : 'INFO'
  );

  return state;
}

// ============================================================================
// Core Helpers: Radio, Gore, Highlights, Damage, Per-Zone Trauma, Captain-Hop
// ============================================================================

function emitRadio(
  state: SimState,
  speaker: string,
  text: string,
  urgency: 'INFO' | 'WARN' | 'CRITICAL'
): void {
  state.audioEvents.push({
    kind: 'RADIO_CALLOUT',
    tick: state.tick,
    speaker,
    text,
    urgency,
  });
}

function recordHighlight(
  state: SimState,
  kind: 'DISMEMBERMENT' | 'CAPTAIN_HOP' | 'VBIED_BREACH',
  label: string
): void {
  state.highlightTicks.push({ tick: state.tick, kind, label });
  if (state.highlightTicks.length > 20) state.highlightTicks.shift();
}

function addAcousticRing(
  state: SimState,
  x: number,
  z: number,
  radius: number,
  fromEnemy: boolean
): void {
  state.acousticRings.push({
    id: `ac_${state.nextEntitySeq++}`,
    x,
    z,
    radius,
    ticksLeft: 24,
    fromEnemy,
  });
}

function maybeEmitWallSplatter(
  state: SimState,
  entityId: string,
  isOperator: boolean,
  pos: { x: number; y: number; z: number; elevation: Elevation },
  dir: { x: number; z: number },
  force: number
): void {
  const probeDist = 2.6;
  const hit = raycastLOS(
    state.map,
    { x: pos.x, z: pos.z, elevation: pos.elevation },
    { x: pos.x + dir.x * probeDist, z: pos.z + dir.z * probeDist, elevation: pos.elevation },
    [],
    false,
    state.interactables
  );
  if (hit.blocked && hit.hitWallNormal) {
    state.goreEvents.push({
      kind: 'WALL_SPLATTER',
      tick: state.tick,
      entityId,
      isOperator,
      pos: { x: hit.hitX, y: pos.y, z: hit.hitZ },
      dir: { x: dir.x, y: 0, z: dir.z },
      wallNormal: { x: hit.hitWallNormal.x, y: 0, z: hit.hitWallNormal.z },
      force,
      limbTag: 'NONE',
    });
  }
}

function rollHitZone(
  state: SimState,
  inCover: boolean,
  weaponId: WeaponId
): HitZone {
  const r = rngFloat(state);
  const precisionBonus = weaponId === 'MK11_DMR' ? 0.14 : 0;
  const headChance = (inCover ? 0.22 : 0.12) + precisionBonus;
  if (r < headChance) return 'HEAD';
  if (r < headChance + (inCover ? 0.42 : 0.48)) return 'TORSO';
  if (r < headChance + (inCover ? 0.78 : 0.72)) return 'ARM';
  return 'LEG';
}

export function performCaptainHopIfNeeded(state: SimState, deadOp: SimOperator): void {
  if (state.activeOpByPlayer[deadOp.playerId] !== deadOp.id) return;

  const candidates = state.operators.filter(
    (o) =>
      o.playerId === deadOp.playerId &&
      o.id !== deadOp.id &&
      o.healthState !== 'KIA'
  );
  if (candidates.length === 0) return;

  const standing = candidates.filter((o) => o.healthState !== 'DOWNED');
  const pool = standing.length > 0 ? standing : candidates;
  pool.sort(
    (a, b) =>
      Math.hypot(a.x - deadOp.x, a.z - deadOp.z) -
      Math.hypot(b.x - deadOp.x, b.z - deadOp.z)
  );
  const nextOp = pool[0];
  state.activeOpByPlayer[deadOp.playerId] = nextOp.id;

  state.audioEvents.push({
    kind: 'CAPTAIN_HOP',
    tick: state.tick,
    playerId: deadOp.playerId,
    deadOpId: deadOp.id,
    deadCallsign: deadOp.callsign,
    newOpId: nextOp.id,
    newCallsign: nextOp.callsign,
    newPos: { x: nextOp.x, y: nextOp.y, z: nextOp.z },
  });
  recordHighlight(state, 'CAPTAIN_HOP', `${deadOp.callsign} KIA — ${nextOp.callsign} took command`);

  emitRadio(
    state,
    nextOp.callsign,
    `Lead is KIA (${deadOp.callsign}) — taking command!`,
    'CRITICAL'
  );
}

function killOperator(
  state: SimState,
  op: SimOperator,
  dir: { x: number; z: number },
  weaponId: WeaponId,
  force: number,
  causeText: string,
  allowDismember: boolean,
  cranialHeadshot = false
): void {
  if (op.healthState === 'KIA') return;
  op.hp = 0;
  op.healthState = 'KIA';
  op.heartRateBpm = 0;
  op.path = [];
  op.overwatchActive = false;
  op.suppressTarget = null;
  if (op.mountedMgId) {
    const mg = state.interactables.find((i) => i.id === op.mountedMgId);
    if (mg) {
      mg.mountedByOpId = null;
      mg.active = false;
    }
    op.mountedMgId = null;
  }
  if (op.draggingOpId) {
    const dragged = state.operators.find((o) => o.id === op.draggingOpId);
    if (dragged) dragged.draggedByOpId = null;
    op.draggingOpId = null;
  }
  state.stats.opsKia++;

  state.audioEvents.push({
    kind: 'FLATLINE',
    tick: state.tick,
    opId: op.id,
  });

  const shouldDismember = allowDismember && force >= 1.2;
  const missingLimb: LimbTag = cranialHeadshot
    ? 'HEAD'
    : shouldDismember
      ? rngPick(state, LIMB_POOL)
      : 'NONE';
  op.missingLimb = missingLimb;

  state.goreEvents.push({
    kind: 'BLOOD_POOL',
    tick: state.tick,
    entityId: op.id,
    isOperator: true,
    pos: { x: op.x, y: op.y + 0.04, z: op.z },
    dir: { x: dir.x, y: 0, z: dir.z },
    force,
    limbTag: missingLimb,
    radius: 0.95 + rngFloat(state) * 0.45,
  });

  if (cranialHeadshot) {
    state.goreEvents.push({
      kind: 'CRANIAL_MIST',
      tick: state.tick,
      entityId: op.id,
      isOperator: true,
      pos: { x: op.x, y: op.y + 1.45, z: op.z },
      dir: { x: dir.x, y: 0.35, z: dir.z },
      force: Math.max(1.5, force),
      limbTag: 'HEAD',
      flyingHelmet: op.helmetIntact,
    });
  }

  if (shouldDismember) {
    state.stats.dismemberments++;
    recordHighlight(state, 'DISMEMBERMENT', `${op.callsign} hit by ${WEAPONS[weaponId].shortName}`);
    state.goreEvents.push({
      kind: 'DISMEMBERMENT',
      tick: state.tick,
      entityId: op.id,
      isOperator: true,
      pos: { x: op.x, y: op.y + 1.0, z: op.z },
      dir: { x: dir.x, y: 0.35, z: dir.z },
      force,
      limbTag: missingLimb,
      weaponId,
      gibCount: 4 + rngInt(state, 1, 3),
    });
    state.audioEvents.push({
      kind: 'GORE_SPLAT',
      tick: state.tick,
      pos: { x: op.x, y: op.y + 1.0, z: op.z },
      dismember: true,
    });
  }

  state.goreEvents.push({
    kind: 'CORPSE_DROP',
    tick: state.tick,
    entityId: op.id,
    isOperator: true,
    pos: { x: op.x, y: op.y, z: op.z },
    dir: { x: dir.x, y: 0, z: dir.z },
    force,
    limbTag: missingLimb,
    yaw: op.yaw,
    missingLimb,
  });

  state.matchEvents.push({
    tick: state.tick,
    kind: 'OP_KIA',
    opId: op.id,
    opCallsign: op.callsign,
    weaponId,
    detail: causeText,
  });

  emitRadio(state, 'ACTUAL', `${op.callsign} is KIA! ${causeText}`, 'CRITICAL');
  performCaptainHopIfNeeded(state, op);
}

export function applyDamageToOperator(
  state: SimState,
  op: SimOperator,
  damage: number,
  suppression: number,
  dir: { x: number; z: number },
  weaponId: WeaponId,
  isBlast = false,
  forceInstantKia = false,
  forcedZone?: HitZone
): void {
  if (op.healthState === 'KIA') return;

  const zone: HitZone = forcedZone ?? (isBlast ? 'TORSO' : rollHitZone(state, op.inCover, weaponId));

  // HEAD zone: tactical helmet deflects 1 grazing rifle round; heavy/DMR/unarmored = lethal cranial kill!
  if (zone === 'HEAD' && !isBlast && !forceInstantKia) {
    const grazingRifle =
      weaponId === 'AK47' ||
      weaponId === 'M4_SUPPRESSED' ||
      weaponId === 'RPK_LMG' ||
      weaponId === 'PISTOL_9MM_SD';
    if (op.helmetIntact && grazingRifle) {
      op.helmetIntact = false;
      op.suppression = Math.min(100, op.suppression + 52);
      op.flashBlindTicks = Math.max(op.flashBlindTicks, 18);
      state.audioEvents.push({
        kind: 'HELMET_PING',
        tick: state.tick,
        opId: op.id,
        pos: { x: op.x, y: op.y + 1.45, z: op.z },
      });
      state.goreEvents.push({
        kind: 'DEBRIS_BURST',
        tick: state.tick,
        entityId: op.id,
        isOperator: true,
        pos: { x: op.x, y: op.y + 1.45, z: op.z },
        dir: { x: dir.x, y: 0.4, z: dir.z },
        force: 1.0,
        limbTag: 'HEAD',
        material: 'METAL',
        count: 6,
      });
      emitRadio(state, op.callsign, 'Helmet took a round — bell rung, still up!', 'WARN');
      return;
    } else {
      killOperator(
        state,
        op,
        dir,
        weaponId,
        1.7,
        `Instant cranial headshot by ${WEAPONS[weaponId].name} during ${state.scenarioName}.`,
        true,
        true
      );
      return;
    }
  }

  const coverProt = !isBlast ? getCoverProtection(state.map, op.x, op.z, op.elevation) : 0;
  const coverMult = 1 - coverProt * 0.65;
  const zoneDmgMult = zone === 'TORSO' ? 1.05 : zone === 'ARM' ? 0.72 : 0.78;
  const finalDmg = damage * coverMult * zoneDmgMult;
  const finalSup = (suppression / op.stats.composure) * (1 - coverProt * 0.45);

  op.suppression = Math.min(100, op.suppression + finalSup);
  op.hp = Math.max(0, op.hp - finalDmg);
  op.woundsTaken++;

  const force = isBlast ? 1.8 : weaponId === 'SHOTGUN_12G' || weaponId === 'DSHK_127' ? 1.6 : 0.9;

  state.goreEvents.push({
    kind: 'ARTERIAL_SPRAY',
    tick: state.tick,
    entityId: op.id,
    isOperator: true,
    pos: { x: op.x, y: op.y + 1.05, z: op.z },
    dir: { x: dir.x, y: 0.12, z: dir.z },
    force,
    limbTag: zone === 'ARM' ? 'RIGHT_ARM' : zone === 'LEG' ? 'LEFT_LEG' : 'TORSO',
  });
  state.audioEvents.push({
    kind: 'FLESH_IMPACT',
    tick: state.tick,
    pos: { x: op.x, y: op.y + 1.0, z: op.z },
    heavy: force >= 1.3,
  });

  maybeEmitWallSplatter(
    state,
    op.id,
    true,
    { x: op.x, y: op.y + 1.0, z: op.z, elevation: op.elevation },
    dir,
    force
  );

  // Per-zone non-lethal trauma effects
  if (op.hp > 0) {
    if (zone === 'TORSO' && (finalDmg >= 18 || forcedZone === 'TORSO' || isBlast)) {
      if (!op.lungTrauma) {
        op.lungTrauma = true;
        op.coughCooldownTicks = 12;
        emitRadio(state, op.callsign, 'Chest hit — coughing blood! Need chest seal!', 'WARN');
      }
    } else if (zone === 'ARM') {
      op.armWounded = true;
    } else if (zone === 'LEG') {
      op.legWounded = true;
    }
  }

  if (isBlast && op.hp > 0) {
    op.survivedBlast = true;
    state.matchEvents.push({
      tick: state.tick,
      kind: 'OP_WOUNDED_BLAST',
      opId: op.id,
      opCallsign: op.callsign,
      weaponId,
      detail: `Caught in ${WEAPONS[weaponId].shortName} blast shockwave`,
    });
  }

  if (op.hp <= 0) {
    const lethalOverkill =
      forceInstantKia || isBlast || finalDmg >= 75 || op.healthState === 'DOWNED';
    if (lethalOverkill) {
      killOperator(
        state,
        op,
        dir,
        weaponId,
        force,
        `Killed by ${WEAPONS[weaponId].name} during ${state.scenarioName}.`,
        isBlast ||
          weaponId === 'SHOTGUN_12G' ||
          weaponId === 'MK11_DMR' ||
          weaponId === 'DSHK_127'
      );
    } else {
      op.healthState = 'DOWNED';
      op.downedTimerTicks = DOWNED_BLEEDOUT_TICKS;
      op.stabilized = false;
      op.path = [];
      op.overwatchActive = false;
      op.suppressTarget = null;
      state.goreEvents.push({
        kind: 'BLOOD_POOL',
        tick: state.tick,
        entityId: op.id,
        isOperator: true,
        pos: { x: op.x, y: op.y + 0.04, z: op.z },
        dir: { x: dir.x, y: 0, z: dir.z },
        force: 1.0,
        limbTag: 'NONE',
        radius: 0.85,
      });
      state.matchEvents.push({
        tick: state.tick,
        kind: 'OP_DOWNED',
        opId: op.id,
        opCallsign: op.callsign,
        weaponId,
        detail: `Downed by ${WEAPONS[weaponId].shortName} fire`,
      });
      emitRadio(
        state,
        op.callsign,
        `Man down! ${op.callsign} hit — need medic and smoke!`,
        'CRITICAL'
      );
    }
  } else if (op.hp < op.maxHp * 0.55 && op.healthState !== 'BLEEDING') {
    op.healthState = 'BLEEDING';
    op.bleedTimerTicks = BLEED_TICK_INTERVAL;
    emitRadio(state, op.callsign, `I'm hit — bleeding!`, 'WARN');
  } else if (
    op.suppression >= SUPPRESSION_PINNED_THRESHOLD &&
    op.healthState === 'HEALTHY'
  ) {
    op.healthState = 'PINNED';
  }
}

export function applyDamageToEnemy(
  state: SimState,
  en: SimEnemy,
  damage: number,
  suppression: number,
  dir: { x: number; z: number },
  weaponId: WeaponId,
  attackerOp: SimOperator | null,
  distToAttacker: number,
  isBlast = false,
  isBreachKill = false,
  forcedZone?: HitZone
): void {
  if (!en.alive) return;

  const zone = forcedZone ?? (isBlast ? 'TORSO' : rollHitZone(state, false, weaponId));
  const dmgMult = zone === 'HEAD' ? 2.4 : 1.0;

  en.suppression = Math.min(100, en.suppression + suppression);
  en.hp = Math.max(0, en.hp - damage * dmgMult);
  en.alertState = 'COMBAT';

  const spec = WEAPONS[weaponId];
  const force = isBlast
    ? 2.0
    : weaponId === 'SHOTGUN_12G' || weaponId === 'DSHK_127'
      ? 1.75
      : weaponId === 'MK11_DMR'
        ? 1.4
        : 0.95;

  state.goreEvents.push({
    kind: 'ARTERIAL_SPRAY',
    tick: state.tick,
    entityId: en.id,
    isOperator: false,
    pos: { x: en.x, y: en.y + 1.05, z: en.z },
    dir: { x: dir.x, y: 0.14, z: dir.z },
    force,
    limbTag: zone === 'HEAD' ? 'HEAD' : 'TORSO',
  });
  state.audioEvents.push({
    kind: 'FLESH_IMPACT',
    tick: state.tick,
    pos: { x: en.x, y: en.y + 1.0, z: en.z },
    heavy: force >= 1.3,
  });

  maybeEmitWallSplatter(
    state,
    en.id,
    false,
    { x: en.x, y: en.y + 1.0, z: en.z, elevation: en.elevation },
    dir,
    force
  );

  if (en.hp <= 0) {
    en.alive = false;
    en.path = [];
    state.stats.enemiesKilled++;

    const closeShotgun = weaponId === 'SHOTGUN_12G' && distToAttacker <= spec.dismemberCloseRange;
    const dismemberRoll =
      isBlast ||
      isBreachKill ||
      closeShotgun ||
      weaponId === 'DSHK_127' ||
      (distToAttacker <= spec.dismemberCloseRange && rngFloat(state) < spec.dismemberChance);

    const missingLimb: LimbTag =
      zone === 'HEAD' ? 'HEAD' : dismemberRoll ? rngPick(state, LIMB_POOL) : 'NONE';
    en.missingLimb = missingLimb;

    state.goreEvents.push({
      kind: 'BLOOD_POOL',
      tick: state.tick,
      entityId: en.id,
      isOperator: false,
      pos: { x: en.x, y: en.y + 0.04, z: en.z },
      dir: { x: dir.x, y: 0, z: dir.z },
      force,
      limbTag: missingLimb,
      radius: 0.9 + rngFloat(state) * 0.55,
    });

    if (zone === 'HEAD') {
      state.goreEvents.push({
        kind: 'CRANIAL_MIST',
        tick: state.tick,
        entityId: en.id,
        isOperator: false,
        pos: { x: en.x, y: en.y + 1.45, z: en.z },
        dir: { x: dir.x, y: 0.3, z: dir.z },
        force: Math.max(1.4, force),
        limbTag: 'HEAD',
        flyingHelmet: false,
      });
    }

    if (dismemberRoll) {
      state.stats.dismemberments++;
      recordHighlight(state, 'DISMEMBERMENT', `Hostile shredded by ${WEAPONS[weaponId].shortName}`);
      state.goreEvents.push({
        kind: 'DISMEMBERMENT',
        tick: state.tick,
        entityId: en.id,
        isOperator: false,
        pos: { x: en.x, y: en.y + 1.0, z: en.z },
        dir: { x: dir.x, y: 0.4, z: dir.z },
        force,
        limbTag: missingLimb,
        weaponId,
        gibCount: isBlast ? 7 : 5,
      });
      state.audioEvents.push({
        kind: 'GORE_SPLAT',
        tick: state.tick,
        pos: { x: en.x, y: en.y + 1.0, z: en.z },
        dismember: true,
      });
    }

    state.goreEvents.push({
      kind: 'CORPSE_DROP',
      tick: state.tick,
      entityId: en.id,
      isOperator: false,
      pos: { x: en.x, y: en.y, z: en.z },
      dir: { x: dir.x, y: 0, z: dir.z },
      force,
      limbTag: missingLimb,
      yaw: en.yaw,
      missingLimb,
    });

    if (attackerOp) {
      attackerOp.kills++;
      if (attackerOp.elevation === 1) {
        attackerOp.rooftopKills++;
        state.opforDelta.rooftopKillCount++;
        state.matchEvents.push({
          tick: state.tick,
          kind: 'OP_ROOFTOP_KILL',
          opId: attackerOp.id,
          opCallsign: attackerOp.callsign,
          weaponId,
          detail: `Dropped hostile from elevated rooftop perch`,
        });
      }
      if (state.mode === 'NIGHT_RAID' && WEAPONS[weaponId].suppressed) {
        state.opforDelta.nightSilentKills++;
      }
      if (isBreachKill) {
        attackerOp.breachKills++;
        state.matchEvents.push({
          tick: state.tick,
          kind: 'OP_BREACH_KILL',
          opId: attackerOp.id,
          opCallsign: attackerOp.callsign,
          weaponId,
          detail: `Eliminated hostile during explosive room breach`,
        });
      }
      if (distToAttacker < 7.0) {
        attackerOp.closeKills++;
        state.matchEvents.push({
          tick: state.tick,
          kind: 'OP_CLOSE_KILL',
          opId: attackerOp.id,
          opCallsign: attackerOp.callsign,
          weaponId,
          detail: `Point-blank CQB elimination`,
        });
      }
      if (dismemberRoll && distToAttacker < 8.5) {
        state.matchEvents.push({
          tick: state.tick,
          kind: 'OP_DISMEMBER_WITNESS',
          opId: attackerOp.id,
          opCallsign: attackerOp.callsign,
          weaponId,
          detail: `Witnessed point-blank catastrophic trauma`,
        });
      }
    }

    if (en.isHvt) {
      state.hvtEliminated = true;
      state.matchEvents.push({
        tick: state.tick,
        kind: 'HVT_ELIMINATED',
        opId: attackerOp?.id,
        opCallsign: attackerOp?.callsign,
        detail: `HVT neutralized inside compound sanctum`,
      });
      emitRadio(
        state,
        attackerOp?.callsign ?? 'ACTUAL',
        'Jackpot! HVT down! Move to courtyard and call helo extract!',
        'INFO'
      );
    }
  }
}

// ============================================================================
// Material-Based Wall Destruction, Multi-Stage Cover, Lights & Hazards
// ============================================================================

function damageCoverProp(state: SimState, cov: CoverProp, dmg: number): void {
  if (cov.destroyed) return;
  const prevStage = cov.stage ?? 'INTACT';
  cov.hp = Math.max(0, cov.hp - dmg);
  const ratio = cov.hp / cov.maxHp;

  if (cov.hp <= 0) {
    cov.destroyed = true;
    cov.stage = 'COLLAPSED';
    state.goreEvents.push({
      kind: 'DEBRIS_BURST',
      tick: state.tick,
      entityId: cov.id,
      isOperator: false,
      pos: { x: cov.x, y: (cov.elevation === 1 ? ROOF_HEIGHT : 0) + 0.6, z: cov.z },
      dir: { x: 0, y: 1, z: 0 },
      force: 1.5,
      limbTag: 'NONE',
      material:
        cov.kind === 'SANDBAG'
          ? 'BURLAP'
          : cov.kind === 'BARRIER'
            ? 'CONCRETE'
            : 'WOOD',
      count: 14,
    });
    state.audioEvents.push({
      kind: cov.kind === 'CRATE' || cov.kind === 'MARKET_STALL' ? 'WOOD_SPLINTER' : 'CONCRETE_CRUMBLE',
      tick: state.tick,
      pos: { x: cov.x, y: 0.5, z: cov.z },
    });
  } else if (ratio <= 0.6 && prevStage === 'INTACT') {
    cov.stage = 'CHIPPED';
    state.goreEvents.push({
      kind: 'DEBRIS_BURST',
      tick: state.tick,
      entityId: cov.id,
      isOperator: false,
      pos: { x: cov.x, y: (cov.elevation === 1 ? ROOF_HEIGHT : 0) + 0.6, z: cov.z },
      dir: { x: 0, y: 0.7, z: 0 },
      force: 0.9,
      limbTag: 'NONE',
      material: cov.kind === 'SANDBAG' ? 'BURLAP' : 'CONCRETE',
      count: 7,
    });
  }
}

export function damageWallTile(
  state: SimState,
  tx: number,
  tz: number,
  damage: number,
  dir: { x: number; z: number }
): boolean {
  if (!isWallIntact(state.map, tx, tz)) return false;
  const mat = getWallMaterial(state.map, tx, tz);
  const w = tileToWorld(tx, tz);
  const i = idx(tx, tz);

  if (mat === 'REINFORCED') {
    state.goreEvents.push({
      kind: 'DEBRIS_BURST',
      tick: state.tick,
      entityId: `wall_${tx}_${tz}`,
      isOperator: false,
      pos: { x: w.x - dir.x * 0.9, y: 1.1, z: w.z - dir.z * 0.9 },
      dir: { x: -dir.x, y: 0.3, z: -dir.z },
      force: 0.6,
      limbTag: 'NONE',
      material: 'CONCRETE',
      count: 4,
    });
    state.goreEvents.push({
      kind: 'BULLET_HOLE',
      tick: state.tick,
      entityId: `wall_${tx}_${tz}`,
      isOperator: false,
      pos: { x: w.x - dir.x * 0.95, y: 1.05, z: w.z - dir.z * 0.95 },
      dir: { x: dir.x, y: 0, z: dir.z },
      wallNormal: { x: -dir.x, y: 0, z: -dir.z },
      force: 0.8,
      limbTag: 'NONE',
    });
    return false;
  }

  state.map.wallHp[i] = Math.max(0, state.map.wallHp[i] - damage);
  state.goreEvents.push({
    kind: 'DEBRIS_BURST',
    tick: state.tick,
    entityId: `wall_${tx}_${tz}`,
    isOperator: false,
    pos: { x: w.x, y: 1.1, z: w.z },
    dir: { x: dir.x, y: 0.45, z: dir.z },
    force: 1.1,
    limbTag: 'NONE',
    material: mat === 'WOOD_SHEET' ? 'WOOD' : 'CONCRETE',
    count: mat === 'WOOD_SHEET' ? 8 : 10,
  });

  if (state.map.wallHp[i] <= 0) {
    state.map.wallRubble[i] = true;
    state.audioEvents.push({
      kind: mat === 'WOOD_SHEET' ? 'WOOD_SPLINTER' : 'CONCRETE_CRUMBLE',
      tick: state.tick,
      pos: { x: w.x, y: 1.2, z: w.z },
    });
    // 4-second LOS-blocking masonry dust plume on MUD_BRICK collapse
    if (mat === 'MUD_BRICK') {
      state.smokes.push({
        id: `dust_${state.nextEntitySeq++}`,
        x: w.x,
        z: w.z,
        elevation: 0,
        radius: 3.1,
        ticksLeft: 80, // 4 seconds
        maxTicks: 80,
        kind: 'MASONRY_DUST',
      });
    }
    return true;
  }
  return false;
}

export function shootLightFixture(state: SimState, light: MapLight): void {
  if (light.alive === false) return;
  light.alive = false;
  state.audioEvents.push({
    kind: 'LIGHT_POP',
    tick: state.tick,
    pos: { x: light.x, y: light.y, z: light.z },
  });
  state.audioEvents.push({
    kind: 'GLASS_SHATTER',
    tick: state.tick,
    pos: { x: light.x, y: light.y, z: light.z },
  });
  state.goreEvents.push({
    kind: 'DEBRIS_BURST',
    tick: state.tick,
    entityId: light.id,
    isOperator: false,
    pos: { x: light.x, y: light.y, z: light.z },
    dir: { x: 0, y: -0.6, z: 0 },
    force: 0.9,
    limbTag: 'NONE',
    material: 'GLASS',
    count: 10,
  });
}

export function triggerBreakerSector(state: SimState, breakerId: string): boolean {
  const brk = state.interactables.find(
    (i) => i.id === breakerId && i.kind === 'BREAKER_BOX'
  );
  if (!brk || !brk.active) return false;
  brk.active = false;
  brk.label = 'Power Cut';
  for (const l of state.map.lights) {
    if (!brk.sectorId || l.sectorId === brk.sectorId) {
      l.alive = false;
    }
  }
  state.audioEvents.push({
    kind: 'BREAKER_CUT',
    tick: state.tick,
    pos: { x: brk.x, y: 1.2, z: brk.z },
  });
  emitRadio(
    state,
    'ACTUAL',
    `Sector power killed (${brk.sectorId ?? 'GRID'}) — going dark!`,
    'INFO'
  );
  return true;
}

export function damageEnvHazard(
  state: SimState,
  haz: EnvHazard,
  dmg: number,
  dir: { x: number; z: number },
  attackerOp: SimOperator | null
): void {
  if (haz.state === 'DETONATED') return;
  haz.hp = Math.max(0, haz.hp - dmg);

  if (haz.kind === 'PROPANE_TANK') {
    if (haz.state === 'INTACT') {
      // First bullet punctures tank -> 0.8s (16 ticks) hissing jet scooting 2-4 tiles before blast!
      haz.state = 'TRIGGERED';
      haz.fuseTicks = 16;
      const len = Math.max(0.01, Math.hypot(dir.x, dir.z));
      haz.vx = (dir.x / len) * 7.5;
      haz.vz = (dir.z / len) * 7.5;
      state.audioEvents.push({
        kind: 'PROPANE_HISS',
        tick: state.tick,
        pos: { x: haz.x, y: haz.y + 0.5, z: haz.z },
      });
    } else if (haz.hp <= 0) {
      haz.fuseTicks = 1;
    }
    return;
  }

  if (haz.kind === 'FUEL_DRUM') {
    if (haz.hp <= 0) {
      detonateHazard(state, haz, attackerOp);
    }
    return;
  }

  if (haz.kind === 'PARKED_CAR') {
    if (haz.glassIntact) {
      haz.glassIntact = false;
      state.audioEvents.push({
        kind: 'GLASS_SHATTER',
        tick: state.tick,
        pos: { x: haz.x, y: 1.1, z: haz.z },
      });
      state.goreEvents.push({
        kind: 'DEBRIS_BURST',
        tick: state.tick,
        entityId: haz.id,
        isOperator: false,
        pos: { x: haz.x, y: 1.1, z: haz.z },
        dir: { x: dir.x, y: 0.4, z: dir.z },
        force: 1.0,
        limbTag: 'NONE',
        material: 'GLASS',
        count: 14,
      });
    }
    if (haz.alarmTicks <= 0 && haz.state === 'INTACT') {
      haz.alarmTicks = 80;
      state.audioEvents.push({
        kind: 'CAR_ALARM',
        tick: state.tick,
        pos: { x: haz.x, y: 1.0, z: haz.z },
      });
      addAcousticRing(state, haz.x, haz.z, 30, false);
    }
    if (haz.hp <= 70 && haz.state !== 'BURNING') {
      // 2.5s (50 ticks) smoke & flame warning before massive secondary car-bomb!
      haz.state = 'BURNING';
      haz.fuseTicks = 50;
      emitRadio(state, 'ACTUAL', 'Vehicle fuel tank ignited — clear the blast radius!', 'WARN');
    }
    return;
  }

  if (haz.kind === 'CONCEALMENT_HAZARD') {
    if (haz.hp <= 0) {
      haz.state = 'DETONATED';
      state.smokes.push({
        id: `flr_${state.nextEntitySeq++}`,
        x: haz.x,
        z: haz.z,
        elevation: haz.elevation,
        radius: 3.8,
        ticksLeft: 120, // 6 seconds white dust/steam cloud
        maxTicks: 120,
        kind: 'CONCEALMENT',
      });
      state.audioEvents.push({
        kind: 'SMOKE_HISS',
        tick: state.tick,
        pos: { x: haz.x, y: haz.y + 0.5, z: haz.z },
      });
    }
    return;
  }

  if (haz.kind === 'ROOF_DROP') {
    if (haz.hp <= 0) {
      haz.state = 'DETONATED';
      const dx = haz.dropTargetX ?? haz.x;
      const dz = haz.dropTargetZ ?? haz.z;
      state.audioEvents.push({
        kind: 'CONCRETE_CRUMBLE',
        tick: state.tick,
        pos: { x: dx, y: 0.4, z: dz },
      });
      state.goreEvents.push({
        kind: 'CRUSH_GORE',
        tick: state.tick,
        entityId: haz.id,
        isOperator: false,
        pos: { x: dx, y: 0.1, z: dz },
        dir: { x: 0, y: -1, z: 0 },
        force: 2.2,
        limbTag: 'TORSO',
        radius: 2.2,
      });
      state.smokes.push({
        id: `drop_${state.nextEntitySeq++}`,
        x: dx,
        z: dz,
        elevation: 0,
        radius: 2.8,
        ticksLeft: 60,
        maxTicks: 60,
        kind: 'MASONRY_DUST',
      });
      // Crush anyone standing below
      for (const en of state.enemies) {
        if (en.alive && en.elevation === 0 && Math.hypot(en.x - dx, en.z - dz) <= 2.3) {
          applyDamageToEnemy(state, en, 300, 100, { x: 0, z: 1 }, 'RPG7', attackerOp, 2, true);
        }
      }
      // Leave permanent rubble cover on street
      state.map.covers.push({
        id: `rub_${state.nextEntitySeq++}`,
        kind: 'BARRIER',
        x: dx,
        z: dz,
        elevation: 0,
        radius: 0.85,
        hp: 150,
        maxHp: 150,
        destroyed: false,
        stage: 'CHIPPED',
      });
    }
  }
}

function detonateHazard(
  state: SimState,
  haz: EnvHazard,
  attackerOp: SimOperator | null
): void {
  if (haz.state === 'DETONATED') return;
  haz.state = 'DETONATED';

  const isCar = haz.kind === 'PARKED_CAR';
  const radius = isCar ? 9.0 : 5.4; // Car-bomb = 4.5 tiles (9 world units)
  const dmg = isCar ? 210 : 145;

  triggerBlast(
    state,
    'RPG',
    haz.x,
    haz.y + 0.4,
    haz.z,
    radius,
    dmg,
    'RPG7',
    attackerOp
  );

  // 10-second lingering fire pool!
  state.firePools.push({
    id: `fire_${state.nextEntitySeq++}`,
    x: haz.x,
    z: haz.z,
    elevation: haz.elevation,
    radius: isCar ? 3.8 : 2.6,
    ticksLeft: FIRE_POOL_DURATION_TICKS,
  });

  // Chain-reaction trigger adjacent hazards within 3 tiles (6 world units)
  for (const other of state.hazards) {
    if (other.id === haz.id || other.state === 'DETONATED') continue;
    if (Math.hypot(other.x - haz.x, other.z - haz.z) <= 6.2) {
      if (other.kind === 'FUEL_DRUM' || other.kind === 'PROPANE_TANK') {
        other.state = 'TRIGGERED';
        other.fuseTicks = 6;
      } else if (other.kind === 'PARKED_CAR' && other.state !== 'BURNING') {
        other.state = 'BURNING';
        other.fuseTicks = 30;
      }
    }
  }
}

function triggerBlast(
  state: SimState,
  kind: 'RPG' | 'CLAYMORE' | 'BREACH',
  x: number,
  y: number,
  z: number,
  radius: number,
  maxDamage: number,
  weaponId: WeaponId,
  attackerOp: SimOperator | null,
  coneDir?: { x: number; z: number },
  allowFriendlyFire = false
): void {
  state.explosions.push({
    id: `exp_${state.nextEntitySeq++}`,
    kind,
    x,
    y,
    z,
    radius,
    ticksLeft: 16,
  });

  state.audioEvents.push({
    kind: 'EXPLOSION',
    tick: state.tick,
    blastKind: kind,
    pos: { x, y, z },
  });

  state.goreEvents.push({
    kind: 'BLAST_CHAR',
    tick: state.tick,
    entityId: `blast_${state.tick}`,
    isOperator: false,
    pos: { x, y: Math.max(0.03, y * 0.05 + 0.03), z },
    dir: { x: coneDir?.x ?? 0, y: 1, z: coneDir?.z ?? 0 },
    force: 2.2,
    limbTag: 'NONE',
    radius: radius * 0.75,
  });

  addAcousticRing(state, x, z, 36, attackerOp === null);

  // Damage destructible cover props (3-stage degradation)
  for (const cov of state.map.covers) {
    if (cov.destroyed) continue;
    const d = Math.hypot(cov.x - x, cov.z - z);
    if (d <= radius + cov.radius) {
      damageCoverProp(state, cov, maxDamage * (1 - d / (radius + 2)));
    }
  }

  // Damage MUD_BRICK / WOOD_SHEET wall tiles inside blast radius!
  const centerTile = worldToTile(x, z);
  const tileR = Math.ceil(radius / 2);
  for (let dz = -tileR; dz <= tileR; dz++) {
    for (let dx = -tileR; dx <= tileR; dx++) {
      const tx = centerTile.tx + dx;
      const tz = centerTile.tz + dz;
      if (!isWallIntact(state.map, tx, tz)) continue;
      const tw = tileToWorld(tx, tz);
      const d = Math.hypot(tw.x - x, tw.z - z);
      if (d <= radius * 0.85) {
        damageWallTile(state, tx, tz, maxDamage * 1.15 * (1 - d / (radius + 1)), {
          x: tw.x - x,
          z: tw.z - z,
        });
      }
    }
  }

  // Damage closed shutter gates inside blast radius
  for (const inter of state.interactables) {
    if (inter.kind === 'SHUTTER_GATE' && !inter.destroyed) {
      if (Math.hypot(inter.x - x, inter.z - z) <= radius) {
        inter.hp -= maxDamage;
        if (inter.hp <= 0) {
          inter.destroyed = true;
          inter.active = false;
        }
      }
    }
  }

  // Damage enemies
  for (const en of state.enemies) {
    if (!en.alive) continue;
    const dx = en.x - x;
    const dz = en.z - z;
    const d = Math.hypot(dx, dz);
    if (d > radius) continue;
    const nx = d > 0.01 ? dx / d : 0;
    const nz = d > 0.01 ? dz / d : 1;
    if (coneDir && d > 0.8) {
      const dot = nx * coneDir.x + nz * coneDir.z;
      if (dot < 0.25) continue;
    }
    const falloff = Math.max(0.25, 1 - d / (radius + 0.5));
    applyDamageToEnemy(
      state,
      en,
      maxDamage * falloff,
      80 * falloff,
      { x: nx, z: nz },
      weaponId,
      attackerOp,
      d,
      true,
      kind === 'BREACH'
    );
  }

  // Damage operators
  for (const op of state.operators) {
    if (op.healthState === 'KIA') continue;
    const dx = op.x - x;
    const dz = op.z - z;
    const d = Math.hypot(dx, dz);
    if (d > radius) continue;
    const nx = d > 0.01 ? dx / d : 0;
    const nz = d > 0.01 ? dz / d : 1;
    if (coneDir) {
      const dot = nx * coneDir.x + nz * coneDir.z;
      if (dot < 0.35) continue;
    }
    const friendlyMult = allowFriendlyFire || attackerOp === null ? 1.0 : 0.3;
    const falloff = Math.max(0.2, 1 - d / (radius + 0.5));
    applyDamageToOperator(
      state,
      op,
      maxDamage * falloff * friendlyMult,
      70 * falloff,
      { x: nx, z: nz },
      weaponId,
      true
    );
  }
}

// ============================================================================
// Weapon Firing, Tactical Mag Rotation & Dust Jams
// ============================================================================

export function triggerWeaponJam(state: SimState, op: SimOperator): void {
  const closeEnemy = state.enemies.some(
    (e) => e.alive && Math.hypot(e.x - op.x, e.z - op.z) <= 6.0
  );
  op.dustJamHeat = 0;

  if (closeEnemy) {
    op.usingSidearm = true;
    op.jamTicksLeft = 0;
    state.audioEvents.push({
      kind: 'WEAPON_JAM',
      tick: state.tick,
      opId: op.id,
      swappedSidearm: true,
      pos: { x: op.x, y: op.y + 1.1, z: op.z },
    });
    emitRadio(
      state,
      op.callsign,
      'Weapon jammed! Transitioning to 9mm sidearm!',
      'WARN'
    );
  } else {
    op.jamTicksLeft = TAP_RACK_CLEAR_TICKS;
    state.audioEvents.push({
      kind: 'WEAPON_JAM',
      tick: state.tick,
      opId: op.id,
      swappedSidearm: false,
      pos: { x: op.x, y: op.y + 1.1, z: op.z },
    });
    emitRadio(state, op.callsign, 'Malfunction — Tap-Rack clearing!', 'WARN');
  }
}

function rotateOperatorMag(state: SimState, op: SimOperator): void {
  if (op.mags.length === 0) return;
  op.mags[op.activeMagIdx] = op.ammoInMag;
  // Pick the fullest remaining magazine (rotating partially spent mag to back of rig)
  let bestIdx = op.activeMagIdx;
  let bestCount = -1;
  for (let i = 0; i < op.mags.length; i++) {
    if (i === op.activeMagIdx) continue;
    if (op.mags[i] > bestCount) {
      bestCount = op.mags[i];
      bestIdx = i;
    }
  }
  if (bestCount > 0) {
    op.activeMagIdx = bestIdx;
    op.ammoInMag = op.mags[bestIdx];
    op.reserveAmmo = op.mags.reduce((sum, m, idx2) => (idx2 === bestIdx ? sum : sum + m), 0);
  }
}

function fireWeapon(
  state: SimState,
  ownerId: string,
  isOperator: boolean,
  weaponId: WeaponId,
  from: { x: number; y: number; z: number },
  target: { x: number; y: number; z: number },
  aimMultiplier: number,
  suppression: number
): void {
  const spec = WEAPONS[weaponId];
  const baseYaw = Math.atan2(target.x - from.x, target.z - from.z);
  const supPenalty = 1 + (suppression / 100) * 1.4;
  const effectiveSpread = (spec.spreadRad / Math.max(0.45, aimMultiplier)) * supPenalty;

  const dx = target.x - from.x;
  const dy = target.y - from.y;
  const dz = target.z - from.z;
  const horizDist = Math.max(0.1, Math.hypot(dx, dz));
  const pitch = Math.atan2(dy, horizDist);

  for (let p = 0; p < spec.pellets; p++) {
    const yawOffset = (rngFloat(state) - 0.5) * 2 * effectiveSpread;
    const yaw = baseYaw + yawOffset;
    const speed = spec.projectileSpeed;
    const vx = Math.sin(yaw) * Math.cos(pitch) * speed;
    const vy = Math.sin(pitch) * speed;
    const vz = Math.cos(yaw) * Math.cos(pitch) * speed;

    const ttlTicks = Math.max(4, Math.ceil((spec.range / speed) * TICK_RATE) + 2);
    state.projectiles.push({
      id: `prj_${state.nextEntitySeq++}`,
      ownerId,
      isOperator,
      weaponId,
      x: from.x + Math.sin(yaw) * 0.45,
      y: from.y,
      z: from.z + Math.cos(yaw) * 0.45,
      prevX: from.x,
      prevY: from.y,
      prevZ: from.z,
      vx,
      vy,
      vz,
      damage: spec.damage,
      suppression: spec.suppressionPerShot,
      blastRadius: spec.blastRadius,
      ttlTicks,
      isRpg: Boolean(spec.isRpg),
    });
  }

  state.stats.shotsFired++;
  if (weaponId === 'DSHK_127') {
    state.audioEvents.push({
      kind: 'DSHK_THUMP',
      tick: state.tick,
      pos: { ...from },
    });
  } else {
    state.audioEvents.push({
      kind: 'GUNSHOT',
      tick: state.tick,
      weaponId,
      pos: { ...from },
      suppressed: spec.suppressed,
    });
  }

  if (!spec.isRpg && rngFloat(state) < 0.45) {
    state.audioEvents.push({
      kind: 'CASING_CLINK',
      tick: state.tick,
      pos: { x: from.x, y: from.y - 0.9, z: from.z },
    });
  }

  addAcousticRing(state, from.x, from.z, spec.loudRadius, !isOperator);
}

function executeDoorBreach(state: SimState, op: SimOperator, doorId: string): void {
  const door = state.map.doors.find((d) => d.id === doorId);
  if (!door || door.state === 'BREACHED' || door.state === 'BLOWN_OFF') return;

  door.state = 'BLOWN_OFF';
  door.hp = 0;
  state.stats.breaches++;
  const breachKey = `${state.mode}:${door.id}`;
  state.opforDelta.doorBreachCounts[breachKey] =
    (state.opforDelta.doorBreachCounts[breachKey] ?? 0) + 1;

  const dw = tileToWorld(door.tx, door.tz);
  const dx = dw.x - op.x;
  const dz = dw.z - op.z;
  const len = Math.max(0.01, Math.hypot(dx, dz));
  const dirX = dx / len;
  const dirZ = dz / len;

  state.audioEvents.push({
    kind: 'DOOR_BREACH',
    tick: state.tick,
    pos: { x: dw.x, y: 1.0, z: dw.z },
  });

  // Check if OpFor rigged an IED tripwire on this repeatedly breached door!
  const ied = state.map.ieds.find((t) => t.doorId === door.id && t.armed && !t.disarmed && !t.detonated);
  if (ied) {
    ied.detonated = true;
    emitRadio(state, op.callsign, 'IED TRIPWIRE ON THE DOOR — WATCH OUT!', 'CRITICAL');
    triggerBlast(state, 'CLAYMORE', ied.x, 0.5, ied.z, 5.0, 95, 'RPG7', null);
  }

  triggerBlast(
    state,
    'BREACH',
    dw.x + dirX * 0.4,
    0.9,
    dw.z + dirZ * 0.4,
    BREACH_SHRAPNEL_RANGE,
    BREACH_SHRAPNEL_DAMAGE,
    'SHOTGUN_12G',
    op,
    { x: dirX, z: dirZ }
  );

  if (op.flashbangsLeft > 0) {
    op.flashbangsLeft--;
    const fx = dw.x + dirX * 2.5;
    const fz = dw.z + dirZ * 2.5;
    state.explosions.push({
      id: `fl_${state.nextEntitySeq++}`,
      kind: 'FLASHBANG',
      x: fx,
      y: 0.6,
      z: fz,
      radius: FLASHBANG_RADIUS,
      ticksLeft: 12,
    });
    state.audioEvents.push({
      kind: 'EXPLOSION',
      tick: state.tick,
      blastKind: 'FLASHBANG',
      pos: { x: fx, y: 0.6, z: fz },
    });
    for (const en of state.enemies) {
      if (!en.alive) continue;
      if (Math.hypot(en.x - fx, en.z - fz) <= FLASHBANG_RADIUS) {
        en.flashBlindTicks = Math.max(en.flashBlindTicks, FLASHBANG_BLIND_TICKS);
        en.suppression = 100;
      }
    }
  }

  emitRadio(state, op.callsign, 'Breach! Flash out — clearing room!', 'INFO');
}

function executeWallC4(state: SimState, op: SimOperator, tx: number, tz: number): void {
  if (!isWallIntact(state.map, tx, tz)) return;
  const mat = getWallMaterial(state.map, tx, tz);
  if (mat === 'REINFORCED') {
    emitRadio(state, op.callsign, 'Reinforced structural pillar — C4 will not breach!', 'WARN');
    return;
  }
  if (op.c4Left <= 0) return;
  op.c4Left--;

  const tw = tileToWorld(tx, tz);
  const dx = tw.x - op.x;
  const dz = tw.z - op.z;
  const len = Math.max(0.01, Math.hypot(dx, dz));
  state.wallC4Charges.push({
    id: `c4_${state.nextEntitySeq++}`,
    opId: op.id,
    tx,
    tz,
    x: tw.x,
    z: tw.z,
    dirX: dx / len,
    dirZ: dz / len,
    fuseTicks: 18, // 0.9s clacker fuse
  });
  emitRadio(state, op.callsign, 'Wall C4 set — firing in the hole!', 'INFO');
}

function executeInteractEnv(state: SimState, op: SimOperator, targetId?: string): void {
  // 1. Disarm nearby IED if present
  const ied = state.map.ieds.find(
    (t) =>
      t.armed &&
      !t.disarmed &&
      !t.detonated &&
      Math.hypot(t.x - op.x, t.z - op.z) <= 3.0
  );
  if (ied) {
    ied.disarmed = true;
    ied.armed = false;
    emitRadio(state, op.callsign, 'OpFor IED tripwire disarmed!', 'INFO');
    return;
  }

  // 2. If already mounted on DShK MG -> dismount
  if (op.mountedMgId) {
    const mg = state.interactables.find((i) => i.id === op.mountedMgId);
    if (mg) {
      mg.mountedByOpId = null;
      mg.active = false;
      mg.label = 'Mount DShK';
    }
    op.mountedMgId = null;
    emitRadio(state, op.callsign, 'Dismounted heavy MG.', 'INFO');
    return;
  }

  // 3. Find specific or nearest interactable within 3.2 world units
  const inter = targetId
    ? state.interactables.find((i) => i.id === targetId && !i.destroyed)
    : state.interactables
        .filter((i) => !i.destroyed && i.elevation === op.elevation)
        .sort((a, b) => Math.hypot(a.x - op.x, a.z - op.z) - Math.hypot(b.x - op.x, b.z - op.z))
        .find((i) => Math.hypot(i.x - op.x, i.z - op.z) <= 3.4);

  if (inter) {
    if (inter.kind === 'BREAKER_BOX') {
      triggerBreakerSector(state, inter.id);
      return;
    }
    if (inter.kind === 'SHUTTER_GATE') {
      inter.active = !inter.active;
      inter.transitionTicks = SHUTTER_TOGGLE_TICKS;
      inter.label = inter.active ? 'Open Shutter' : 'Seal Shutter';
      state.audioEvents.push({
        kind: 'SHUTTER_GRIND',
        tick: state.tick,
        pos: { x: inter.x, y: 1.2, z: inter.z },
      });
      emitRadio(
        state,
        op.callsign,
        inter.active ? 'Metal shutter sealed!' : 'Metal shutter opened!',
        'INFO'
      );
      return;
    }
    if (inter.kind === 'ROOF_LADDER' && inter.ladderId) {
      const lad = state.map.ladders.find((l) => l.id === inter.ladderId);
      if (lad) {
        lad.retracted = !lad.retracted;
        inter.active = !lad.retracted;
        inter.label = lad.retracted ? 'Drop Ladder' : 'Kick Ladder';
        state.audioEvents.push({
          kind: 'SHUTTER_GRIND',
          tick: state.tick,
          pos: { x: inter.x, y: ROOF_HEIGHT, z: inter.z },
        });
        emitRadio(
          state,
          op.callsign,
          lad.retracted ? 'Rooftop ladder kicked — approach cut off!' : 'Rooftop ladder redeployed!',
          'INFO'
        );
      }
      return;
    }
    if (inter.kind === 'MOUNTED_MG' && !inter.mountedByOpId) {
      inter.mountedByOpId = op.id;
      inter.active = true;
      inter.label = 'Dismount DShK';
      op.mountedMgId = inter.id;
      op.x = inter.x;
      op.z = inter.z;
      op.path = [];
      op.yaw = inter.facingYaw ?? op.yaw;
      emitRadio(state, op.callsign, 'Mounted on 12.7mm DShK — covering arc!', 'INFO');
      return;
    }
  }

  // 4. Granular Door Peek (CLOSED <-> PEEKED)
  const nearDoor = state.map.doors
    .filter((d) => d.state === 'CLOSED' || d.state === 'PEEKED')
    .find((d) => {
      const dw = tileToWorld(d.tx, d.tz);
      return Math.hypot(dw.x - op.x, dw.z - op.z) <= 2.8;
    });
  if (nearDoor) {
    nearDoor.state = nearDoor.state === 'CLOSED' ? 'PEEKED' : 'CLOSED';
    emitRadio(
      state,
      op.callsign,
      nearDoor.state === 'PEEKED' ? 'Door cracked ajar — peeking sliver.' : 'Door pulled shut.',
      'INFO'
    );
  }
}

function deploySmokeInternal(
  state: SimState,
  op: SimOperator,
  x: number,
  z: number,
  elevation: Elevation
): void {
  if (op.smokesLeft <= 0) return;
  op.smokesLeft--;
  state.opforDelta.smokeUsageCount++;
  state.smokes.push({
    id: `smk_${state.nextEntitySeq++}`,
    x,
    z,
    elevation,
    radius: SMOKE_RADIUS,
    ticksLeft: SMOKE_DURATION_TICKS,
    maxTicks: SMOKE_DURATION_TICKS,
    kind: 'SMOKE',
  });
  state.audioEvents.push({
    kind: 'SMOKE_HISS',
    tick: state.tick,
    pos: { x, y: elevation === 1 ? ROOF_HEIGHT : 0.2, z },
  });
}

// ============================================================================
// Armored Technical / VBIED Spawner (Annex 13 Waves 3 & 4)
// ============================================================================

export function spawnDefendTechnical(state: SimState): void {
  const bp = buildScenario('DEFEND');
  const spline = bp.technicalSpline ?? [
    tileToWorld(15, 2),
    tileToWorld(15, 5),
    tileToWorld(15, 8),
    tileToWorld(15, 10),
  ];
  state.technicals.push({
    id: `tech_${state.nextEntitySeq++}`,
    x: spline[0].x,
    z: spline[0].z,
    yaw: 0,
    hp: 340,
    maxHp: 340,
    driverAlive: true,
    engineDisabled: false,
    breachedGate: false,
    burning: false,
    spline,
    splineIndex: 1,
    speed: 4.8,
    turretCooldownTicks: 16,
  });
  emitRadio(
    state,
    'OVERLORD',
    'WARNING: Armored VBIED Technical inbound on North Gate! Stop the driver or engine NOW!',
    'CRITICAL'
  );
}

// ============================================================================
// Command Processing
// ============================================================================

function getPlayerTargetOp(
  state: SimState,
  playerId: string,
  opId?: string
): SimOperator | undefined {
  if (opId) {
    return state.operators.find(
      (o) => o.id === opId && o.playerId === playerId && o.healthState !== 'KIA'
    );
  }
  const activeId = state.activeOpByPlayer[playerId];
  return state.operators.find((o) => o.id === activeId && o.healthState !== 'KIA');
}

function assignMovePath(
  state: SimState,
  op: SimOperator,
  x: number,
  z: number,
  elevation: Elevation,
  syncGroup?: 'ALPHA' | 'BRAVO'
): void {
  if (op.healthState === 'KIA' || op.healthState === 'DOWNED') return;
  if (op.mountedMgId) {
    const mg = state.interactables.find((i) => i.id === op.mountedMgId);
    if (mg) {
      mg.mountedByOpId = null;
      mg.active = false;
      mg.label = 'Mount DShK';
    }
    op.mountedMgId = null;
  }
  op.overwatchActive = false;
  const p = findPath(
    state.map,
    { x: op.x, z: op.z, elevation: op.elevation },
    { x, z, elevation },
    false,
    state.interactables
  );
  if (state.phase === 'PLANNING') {
    op.pendingOrder = { kind: 'MOVE', x, z, elevation, syncGroup };
    op.path = p;
  } else {
    op.pendingOrder = null;
    op.path = p;
  }
}

function applyCommand(state: SimState, cmd: SimCommand): void {
  switch (cmd.type) {
    case 'START_LIVE': {
      if (state.phase === 'PLANNING') {
        state.phase = 'LIVE';
        state.planningTicksLeft = 0;
        emitRadio(state, 'ACTUAL', 'Execute! All teams weapons free!', 'INFO');
      }
      break;
    }

    case 'SELECT_ACTIVE_OP': {
      const op = state.operators.find(
        (o) => o.id === cmd.opId && o.playerId === cmd.playerId && o.healthState !== 'KIA'
      );
      if (op) state.activeOpByPlayer[cmd.playerId] = op.id;
      break;
    }

    case 'MOVE_OP': {
      const op = getPlayerTargetOp(state, cmd.playerId, cmd.opId);
      if (op) assignMovePath(state, op, cmd.x, cmd.z, cmd.elevation, cmd.syncGroup);
      break;
    }

    case 'MOVE_SQUAD': {
      const squad = state.operators.filter(
        (o) =>
          o.playerId === cmd.playerId &&
          o.healthState !== 'KIA' &&
          o.healthState !== 'DOWNED' &&
          !o.overwatchActive &&
          !o.mountedMgId
      );
      const offsets: [number, number][] = [
        [0, 0],
        [-1.6, 1.2],
        [1.6, 1.2],
        [-1.4, -1.4],
        [1.4, -1.4],
      ];
      squad.forEach((op, i) => {
        const [ox, oz] = offsets[i % offsets.length];
        assignMovePath(
          state,
          op,
          Math.max(2, Math.min(58, cmd.x + ox)),
          Math.max(2, Math.min(58, cmd.z + oz)),
          cmd.elevation,
          cmd.syncGroup
        );
      });
      break;
    }

    case 'AIM_SECTOR': {
      const op = getPlayerTargetOp(state, cmd.playerId, cmd.opId);
      if (op && op.healthState !== 'DOWNED') {
        const yaw = Math.atan2(cmd.x - op.x, cmd.z - op.z);
        op.aimSectorYaw = yaw;
        op.yaw = yaw;
      }
      break;
    }

    case 'BREACH_FLASH': {
      const door = state.map.doors.find((d) => d.id === cmd.doorId);
      if (!door || door.state === 'BREACHED' || door.state === 'BLOWN_OFF') break;
      const op =
        getPlayerTargetOp(state, cmd.playerId, cmd.opId) ??
        state.operators.find(
          (o) =>
            o.playerId === cmd.playerId &&
            o.role === 'BREACHER' &&
            o.healthState !== 'KIA' &&
            o.healthState !== 'DOWNED'
        );
      if (!op) break;
      const dw = tileToWorld(door.tx, door.tz);
      if (Math.hypot(op.x - dw.x, op.z - dw.z) <= 2.7 && state.phase !== 'PLANNING') {
        executeDoorBreach(state, op, door.id);
      } else {
        op.pendingOrder = {
          kind: 'BREACH_FLASH',
          x: dw.x,
          z: dw.z,
          elevation: 0,
          doorId: door.id,
          syncGroup: cmd.syncGroup,
        };
        op.path = findPath(
          state.map,
          { x: op.x, z: op.z, elevation: op.elevation },
          { x: dw.x, z: dw.z, elevation: 0 },
          true,
          state.interactables
        );
      }
      break;
    }

    case 'PLACE_WALL_C4': {
      const op =
        getPlayerTargetOp(state, cmd.playerId, cmd.opId) ??
        state.operators.find(
          (o) =>
            o.playerId === cmd.playerId &&
            o.role === 'BREACHER' &&
            o.healthState !== 'KIA' &&
            o.healthState !== 'DOWNED'
        );
      if (!op || !isWallIntact(state.map, cmd.tx, cmd.tz)) break;
      const tw = tileToWorld(cmd.tx, cmd.tz);
      if (Math.hypot(op.x - tw.x, op.z - tw.z) <= 3.1 && state.phase !== 'PLANNING') {
        executeWallC4(state, op, cmd.tx, cmd.tz);
      } else {
        op.pendingOrder = {
          kind: 'WALL_C4',
          x: tw.x,
          z: tw.z,
          elevation: 0,
          tx: cmd.tx,
          tz: cmd.tz,
        };
        op.path = findPath(
          state.map,
          { x: op.x, z: op.z, elevation: op.elevation },
          { x: tw.x, z: tw.z, elevation: 0 },
          false,
          state.interactables
        );
      }
      break;
    }

    case 'INTERACT_ENV': {
      const op = getPlayerTargetOp(state, cmd.playerId, cmd.opId);
      if (!op || op.healthState === 'DOWNED') break;
      if (cmd.targetId) {
        const inter = state.interactables.find((i) => i.id === cmd.targetId);
        if (inter && Math.hypot(inter.x - op.x, inter.z - op.z) > 3.4) {
          op.pendingOrder = {
            kind: 'INTERACT',
            x: inter.x,
            z: inter.z,
            elevation: inter.elevation,
            targetId: inter.id,
          };
          op.path = findPath(
            state.map,
            { x: op.x, z: op.z, elevation: op.elevation },
            { x: inter.x, z: inter.z, elevation: inter.elevation },
            false,
            state.interactables
          );
          break;
        }
      }
      executeInteractEnv(state, op, cmd.targetId);
      break;
    }

    case 'CALL_CAS_STRAFE': {
      const lead = getPlayerTargetOp(state, cmd.playerId);
      if (!lead || lead.casChargesLeft <= 0) break;
      lead.casChargesLeft--;
      state.casRuns.push({
        id: `cas_${state.nextEntitySeq++}`,
        playerId: cmd.playerId,
        startX: cmd.startX,
        startZ: cmd.startZ,
        endX: cmd.endX,
        endZ: cmd.endZ,
        countdownTicks: CAS_COUNTDOWN_TICKS,
        activeTicks: CAS_ACTIVE_TICKS,
        progress: 0,
      });
      emitRadio(
        state,
        'BARBER 1-1',
        'Barber 1-1 inbound, danger close — heads down! 3.5 seconds to guns!',
        'CRITICAL'
      );
      break;
    }

    case 'CALL_FLARE_OR_SMOKE': {
      const lead = getPlayerTargetOp(state, cmd.playerId);
      if (!lead || lead.supportChargesLeft <= 0) break;
      lead.supportChargesLeft--;
      if (state.mode === 'NIGHT_RAID') {
        state.flares.push({
          id: `flr_${state.nextEntitySeq++}`,
          x: cmd.x,
          y: 18,
          z: cmd.z,
          ticksLeft: FLARE_DURATION_TICKS,
          maxTicks: FLARE_DURATION_TICKS,
        });
        state.audioEvents.push({
          kind: 'FLARE_POP',
          tick: state.tick,
          pos: { x: cmd.x, y: 14, z: cmd.z },
        });
        emitRadio(state, lead.callsign, 'Illumination flare popped overhead — watch NVG bloom!', 'INFO');
      } else {
        // 3-canister mortar smoke screen in Day modes
        for (const ox of [-3.2, 0, 3.2]) {
          state.smokes.push({
            id: `msmk_${state.nextEntitySeq++}`,
            x: cmd.x + ox,
            z: cmd.z,
            elevation: 0,
            radius: SMOKE_RADIUS,
            ticksLeft: SMOKE_DURATION_TICKS,
            maxTicks: SMOKE_DURATION_TICKS,
            kind: 'SMOKE',
          });
        }
        state.opforDelta.smokeUsageCount += 3;
        state.audioEvents.push({
          kind: 'SMOKE_HISS',
          tick: state.tick,
          pos: { x: cmd.x, y: 0.4, z: cmd.z },
        });
        emitRadio(state, 'OVERLORD', '3-round smoke barrage on target!', 'INFO');
      }
      break;
    }

    case 'AMMO_CHECK': {
      const op = getPlayerTargetOp(state, cmd.playerId, cmd.opId);
      if (!op) break;
      if (op.ammoInMag < WEAPONS[op.weaponId].magSize) {
        rotateOperatorMag(state, op);
        state.audioEvents.push({
          kind: 'RELOAD',
          tick: state.tick,
          pos: { x: op.x, y: op.y + 1, z: op.z },
        });
      }
      const nonEmptyMags = op.mags.filter((m) => m > 0).length;
      emitRadio(
        state,
        op.callsign,
        `Mag check: ${op.ammoInMag} in gun, ${nonEmptyMags} mags remaining.`,
        'INFO'
      );
      break;
    }

    case 'SUPPRESS_ZONE': {
      const op = getPlayerTargetOp(state, cmd.playerId, cmd.opId);
      if (op && op.healthState !== 'DOWNED') {
        op.suppressTarget = {
          x: cmd.x,
          z: cmd.z,
          elevation: cmd.elevation,
          ticksLeft: 80,
        };
        op.path = [];
        emitRadio(state, op.callsign, 'Suppressing sector!', 'INFO');
      }
      break;
    }

    case 'TOGGLE_OVERWATCH': {
      const op = getPlayerTargetOp(state, cmd.playerId, cmd.opId);
      if (op && op.healthState !== 'DOWNED') {
        op.overwatchActive = !op.overwatchActive;
        if (op.overwatchActive) {
          op.path = [];
          emitRadio(state, op.callsign, 'Overwatch set. Scanning lanes.', 'INFO');
        }
      }
      break;
    }

    case 'PLACE_CLAYMORE': {
      const op = getPlayerTargetOp(state, cmd.playerId, cmd.opId);
      if (!op || op.healthState === 'DOWNED' || op.claymoresLeft <= 0) break;
      const dist = Math.hypot(cmd.x - op.x, cmd.z - op.z);
      if (dist <= 3.5 || state.phase === 'PLANNING') {
        op.claymoresLeft--;
        const len = Math.max(0.01, Math.hypot(cmd.dirX, cmd.dirZ));
        state.claymores.push({
          id: `clm_${state.nextEntitySeq++}`,
          ownerId: op.id,
          playerId: op.playerId,
          x: dist <= 3.5 ? cmd.x : op.x,
          z: dist <= 3.5 ? cmd.z : op.z,
          elevation: cmd.elevation,
          dirX: cmd.dirX / len,
          dirZ: cmd.dirZ / len,
          armedTicksLeft: CLAYMORE_ARM_TICKS,
          detonated: false,
        });
        state.audioEvents.push({
          kind: 'CLAYMORE_ARM',
          tick: state.tick,
          pos: { x: cmd.x, y: cmd.elevation === 1 ? ROOF_HEIGHT : 0.1, z: cmd.z },
        });
        emitRadio(state, op.callsign, 'Claymore armed — front toward enemy.', 'INFO');
      } else {
        op.pendingOrder = {
          kind: 'CLAYMORE',
          x: cmd.x,
          z: cmd.z,
          elevation: cmd.elevation,
          dirX: cmd.dirX,
          dirZ: cmd.dirZ,
        };
        op.path = findPath(
          state.map,
          { x: op.x, z: op.z, elevation: op.elevation },
          { x: cmd.x, z: cmd.z, elevation: cmd.elevation },
          false,
          state.interactables
        );
      }
      break;
    }

    case 'DRAG_ALLY': {
      const medic = getPlayerTargetOp(state, cmd.playerId, cmd.medicId);
      const target = state.operators.find(
        (o) => o.id === cmd.targetOpId && o.healthState === 'DOWNED'
      );
      if (!medic || !target || medic.id === target.id || medic.healthState === 'DOWNED') break;
      const dist = Math.hypot(target.x - medic.x, target.z - medic.z);
      if (dist <= 2.4) {
        medic.draggingOpId = target.id;
        target.draggedByOpId = medic.id;
        if (cmd.destX !== undefined && cmd.destZ !== undefined) {
          medic.path = findPath(
            state.map,
            { x: medic.x, z: medic.z, elevation: medic.elevation },
            { x: cmd.destX, z: cmd.destZ, elevation: medic.elevation },
            false,
            state.interactables
          );
        }
        emitRadio(state, medic.callsign, `Dragging ${target.callsign} to cover!`, 'WARN');
      } else {
        medic.pendingOrder = {
          kind: 'DRAG',
          x: cmd.destX ?? target.x,
          z: cmd.destZ ?? target.z,
          elevation: target.elevation,
          targetOpId: target.id,
        };
        medic.path = findPath(
          state.map,
          { x: medic.x, z: medic.z, elevation: medic.elevation },
          { x: target.x, z: target.z, elevation: target.elevation },
          false,
          state.interactables
        );
      }
      break;
    }

    case 'POP_SMOKE': {
      const op = getPlayerTargetOp(state, cmd.playerId, cmd.opId);
      if (op && op.healthState !== 'DOWNED' && op.smokesLeft > 0) {
        deploySmokeInternal(state, op, cmd.x, cmd.z, cmd.elevation);
        emitRadio(state, op.callsign, 'Smoke out!', 'INFO');
      }
      break;
    }

    case 'SYNC_PING': {
      state.pings.push({
        id: `png_${state.nextEntitySeq++}`,
        playerId: cmd.playerId,
        x: cmd.x,
        z: cmd.z,
        elevation: cmd.elevation,
        label: cmd.label ?? 'TARGET',
        ticksLeft: 160,
      });
      emitRadio(state, cmd.playerId.toUpperCase(), `Tactical ping: ${cmd.label ?? 'MARK'}`, 'INFO');
      break;
    }

    case 'CALL_AC130_ORBIT':
    case 'AC130_FIRE':
    case 'CALL_AIRSTRIKE':
    case 'CALL_ISR_DRONE':
    case 'ZIPTIE_HVT': {
      applyAirSupportCommand(state, cmd);
      break;
    }

    case 'CALL_EXTRACT': {
      const canExtract =
        (state.mode === 'RAID' && state.hvtEliminated) ||
        (state.mode === 'NIGHT_RAID' && state.intelSecured);
      if (canExtract && !state.extractCalled && state.phase === 'LIVE') {
        state.extractCalled = true;
        state.phase = 'EXTRACTING';
        state.extractTimerTicks = EXTRACT_DURATION_TICKS;
        emitRadio(
          state,
          'OVERLORD',
          'Extract bird inbound! Hold LZ for 15 seconds!',
          'INFO'
        );
      }
      break;
    }
  }
}

// ============================================================================
// Step Subsystems: Movement, Trauma, CAS, Flares, Hazards, Technical, Wall C4
// ============================================================================

function stepEntityMovement(
  entity: {
    x: number;
    y: number;
    z: number;
    elevation: Elevation;
    yaw: number;
    path: { x: number; z: number; elevation: Elevation }[];
    stridePhase: number;
  },
  speed: number
): boolean {
  if (entity.path.length === 0) return false;
  const wp = entity.path[0];
  const dx = wp.x - entity.x;
  const dz = wp.z - entity.z;
  const dist = Math.hypot(dx, dz);
  const step = speed * FIXED_DT;

  if (dist <= step) {
    entity.x = wp.x;
    entity.z = wp.z;
    entity.elevation = wp.elevation;
    entity.y = wp.elevation === 1 ? ROOF_HEIGHT : 0;
    entity.path.shift();
  } else {
    entity.x += (dx / dist) * step;
    entity.z += (dz / dist) * step;
    entity.yaw = Math.atan2(dx, dz);
  }
  entity.stridePhase += step * 3.4;
  return true;
}

function stepOperators(state: SimState): void {
  for (const op of state.operators) {
    if (op.muzzleFlashTicks > 0) op.muzzleFlashTicks--;
    if (op.flashBlindTicks > 0) op.flashBlindTicks--;
    if (op.fireCooldownTicks > 0) op.fireCooldownTicks--;
    if (op.dustJamHeat > 0) op.dustJamHeat = Math.max(0, op.dustJamHeat - 0.18);
    if (op.healthState === 'KIA') {
      op.heartRateBpm = 0;
      continue;
    }

    // Biometric heart rate model (72 calm -> 145 combat/pinned -> erratic on trauma)
    const targetBpm =
      op.healthState === 'DOWNED'
        ? 48
        : op.lungTrauma || op.healthState === 'BLEEDING'
          ? 152 + Math.round(Math.sin(state.tick * 0.45) * 18)
          : 72 + Math.round((op.suppression / 100) * 74) + (op.muzzleFlashTicks > 0 ? 12 : 0);
    op.heartRateBpm = Math.round(op.heartRateBpm + (targetBpm - op.heartRateBpm) * 0.15);

    // Weapon jam Tap-Rack countdown
    if (op.jamTicksLeft > 0) {
      op.jamTicksLeft--;
      if (op.jamTicksLeft === 0) {
        emitRadio(state, op.callsign, 'Weapon cleared — back in action!', 'INFO');
      }
    }

    // LUNG_TRAUMA periodic coughing blood (until Medic chest seal!)
    if (op.lungTrauma && op.healthState !== 'DOWNED') {
      op.coughCooldownTicks--;
      if (op.coughCooldownTicks <= 0) {
        op.coughCooldownTicks = 55;
        state.goreEvents.push({
          kind: 'COUGH_BLOOD',
          tick: state.tick,
          entityId: op.id,
          isOperator: true,
          pos: { x: op.x, y: op.y + 1.32, z: op.z },
          dir: { x: Math.sin(op.yaw), y: -0.15, z: Math.cos(op.yaw) },
          force: 0.65,
          limbTag: 'TORSO',
        });
        state.audioEvents.push({
          kind: 'COUGH_SFX',
          tick: state.tick,
          opId: op.id,
          pos: { x: op.x, y: op.y + 1.3, z: op.z },
        });
      }
    }

    // Tactical Mag Reloading
    if (op.reloadTicksLeft > 0) {
      op.reloadTicksLeft--;
      if (op.reloadTicksLeft === 0) {
        rotateOperatorMag(state, op);
      }
    } else if (op.ammoInMag === 0 && op.reserveAmmo > 0 && op.jamTicksLeft === 0) {
      const spec = WEAPONS[op.weaponId];
      const armPenalty = op.armWounded ? 1.38 : 1.0;
      op.reloadTicksLeft = Math.max(
        12,
        Math.round((spec.reloadTicks / op.stats.reload) * armPenalty)
      );
      state.audioEvents.push({
        kind: 'RELOAD',
        tick: state.tick,
        pos: { x: op.x, y: op.y + 1, z: op.z },
      });
    }

    // Suppression decay
    if (op.suppression > 0) {
      op.suppression = Math.max(
        0,
        op.suppression - SUPPRESSION_DECAY_PER_TICK * op.stats.composure
      );
      if (op.suppression >= SUPPRESSION_PINNED_THRESHOLD) {
        op.pinnedTicks++;
        if (op.pinnedTicks === 160) {
          state.matchEvents.push({
            tick: state.tick,
            kind: 'OP_PINNED_LONG',
            opId: op.id,
            opCallsign: op.callsign,
            detail: 'Pinned under sustained automatic fire',
          });
        }
      } else if (op.healthState === 'PINNED') {
        op.healthState = 'HEALTHY';
      }
    }

    // Fire pool burn damage
    for (const fp of state.firePools) {
      if (fp.elevation === op.elevation && Math.hypot(op.x - fp.x, op.z - fp.z) <= fp.radius) {
        if (state.tick % 10 === 0) {
          op.hp = Math.max(0, op.hp - 6);
          op.suppression = Math.min(100, op.suppression + 18);
          if (op.hp <= 0) {
            killOperator(state, op, { x: 0, z: 1 }, 'RPG7', 0.9, 'Incinerated in fuel fire pool.', false);
          }
        }
      }
    }
    if ((op.healthState as string) === 'KIA') continue;

    // Bleeding pipeline
    if (op.healthState === 'BLEEDING') {
      op.bleedTimerTicks--;
      if (op.bleedTimerTicks <= 0) {
        op.bleedTimerTicks = BLEED_TICK_INTERVAL;
        op.hp = Math.max(0, op.hp - BLEED_DAMAGE_PER_SEC);
        state.goreEvents.push({
          kind: 'BLOOD_POOL',
          tick: state.tick,
          entityId: op.id,
          isOperator: true,
          pos: { x: op.x, y: op.y + 0.04, z: op.z },
          dir: { x: 0, y: -1, z: 0 },
          force: 0.4,
          limbTag: 'NONE',
          radius: 0.32,
        });
        if (op.hp <= 0) {
          op.healthState = 'DOWNED';
          op.downedTimerTicks = DOWNED_BLEEDOUT_TICKS;
          op.path = [];
        }
      }
    }

    if (op.healthState === 'DOWNED') {
      if (!op.stabilized) {
        op.downedTimerTicks--;
        if (op.downedTimerTicks <= 0) {
          killOperator(
            state,
            op,
            { x: 0, z: 1 },
            'AK47',
            0.8,
            `Bled out before stabilization during ${state.scenarioName}.`,
            false
          );
        }
      }
      continue;
    }

    // Movement
    if (state.phase === 'LIVE' || state.phase === 'EXTRACTING') {
      const limpMult = op.legWounded ? 0.55 : 1.0; // 45% move-speed limp penalty!
      const moveSpeed = op.draggingOpId
        ? OP_DRAG_SPEED * op.stats.moveSpeed * limpMult
        : OP_BASE_SPEED *
          op.stats.moveSpeed *
          limpMult *
          (op.suppression >= SUPPRESSION_PINNED_THRESHOLD ? 0.65 : 1);

      const moved = op.mountedMgId ? false : stepEntityMovement(op, moveSpeed);
      op.inCover = isPositionInCover(state.map, op.x, op.z, op.elevation);

      // Leg wound trailing blood drops while limping
      if (moved && op.legWounded && state.tick % 12 === 0) {
        state.goreEvents.push({
          kind: 'BLOOD_POOL',
          tick: state.tick,
          entityId: op.id,
          isOperator: true,
          pos: { x: op.x, y: op.y + 0.04, z: op.z },
          dir: { x: 0, y: -1, z: 0 },
          force: 0.3,
          limbTag: 'LEFT_LEG',
          radius: 0.22,
        });
      }

      // Medic auto chest-seal / splint on nearby walking wounded allies
      if (op.role === 'MEDIC' && state.tick % 20 === 0) {
        for (const ally of state.operators) {
          if (
            ally.id !== op.id &&
            ally.healthState !== 'KIA' &&
            ally.healthState !== 'DOWNED' &&
            (ally.lungTrauma || ally.armWounded || ally.legWounded) &&
            Math.hypot(ally.x - op.x, ally.z - op.z) <= 2.4
          ) {
            ally.lungTrauma = false;
            ally.armWounded = false;
            ally.legWounded = false;
            emitRadio(state, op.callsign, `Applied chest seal & splint on ${ally.callsign}.`, 'INFO');
          }
        }
      }

      // Update dragged ally & emit DRAG_SMEAR
      if (op.draggingOpId) {
        const ally = state.operators.find((o) => o.id === op.draggingOpId);
        if (!ally || ally.healthState !== 'DOWNED') {
          op.draggingOpId = null;
        } else {
          ally.x = op.x - Math.sin(op.yaw) * 0.85;
          ally.z = op.z - Math.cos(op.yaw) * 0.85;
          ally.elevation = op.elevation;
          ally.y = op.y;

          if (moved && state.tick % 4 === 0) {
            state.goreEvents.push({
              kind: 'DRAG_SMEAR',
              tick: state.tick,
              entityId: ally.id,
              isOperator: true,
              pos: { x: ally.x, y: ally.y + 0.04, z: ally.z },
              dir: { x: Math.sin(op.yaw), y: 0, z: Math.cos(op.yaw) },
              force: 0.7,
              limbTag: 'TORSO',
              width: 0.55,
            });
          }

          if (!moved) {
            ally.downedTimerTicks = Math.min(DOWNED_BLEEDOUT_TICKS, ally.downedTimerTicks + 2);
            op.bleedTimerTicks++;
            if (op.bleedTimerTicks >= STABILIZE_TICKS) {
              op.bleedTimerTicks = 0;
              ally.stabilized = true;
              ally.healthState = 'HEALTHY';
              ally.lungTrauma = false;
              ally.armWounded = false;
              ally.legWounded = false;
              ally.hp = Math.round(ally.maxHp * 0.5);
              ally.draggedByOpId = null;
              op.draggingOpId = null;
              op.alliesSaved++;
              state.stats.alliesStabilized++;
              state.matchEvents.push({
                tick: state.tick,
                kind: 'OP_STABILIZED',
                opId: op.id,
                opCallsign: op.callsign,
                allyCallsign: ally.callsign,
                detail: `Dragged ${ally.callsign} behind cover and applied tourniquet & chest seal`,
              });
              emitRadio(state, op.callsign, `${ally.callsign} stabilized and back in the fight!`, 'INFO');
            }
          }
        }
      }

      // Execute pending arrival orders
      if (op.pendingOrder && op.path.length === 0) {
        const ord = op.pendingOrder;
        if (ord.kind === 'BREACH_FLASH' && ord.doorId) {
          executeDoorBreach(state, op, ord.doorId);
          op.pendingOrder = null;
        } else if (ord.kind === 'WALL_C4' && ord.tx !== undefined && ord.tz !== undefined) {
          executeWallC4(state, op, ord.tx, ord.tz);
          op.pendingOrder = null;
        } else if (ord.kind === 'INTERACT') {
          executeInteractEnv(state, op, ord.targetId);
          op.pendingOrder = null;
        } else if (ord.kind === 'CLAYMORE' && op.claymoresLeft > 0) {
          op.claymoresLeft--;
          state.claymores.push({
            id: `clm_${state.nextEntitySeq++}`,
            ownerId: op.id,
            playerId: op.playerId,
            x: op.x,
            z: op.z,
            elevation: op.elevation,
            dirX: ord.dirX ?? Math.sin(op.yaw),
            dirZ: ord.dirZ ?? Math.cos(op.yaw),
            armedTicksLeft: CLAYMORE_ARM_TICKS,
            detonated: false,
          });
          op.pendingOrder = null;
        } else if (ord.kind === 'DRAG' && ord.targetOpId) {
          const ally = state.operators.find((o) => o.id === ord.targetOpId);
          if (ally && ally.healthState === 'DOWNED') {
            op.draggingOpId = ally.id;
            ally.draggedByOpId = op.id;
          }
          op.pendingOrder = null;
        } else if (ord.kind === 'MOVE') {
          op.pendingOrder = null;
        }
      }

      // Ammo resupply crate (DEFEND)
      if (state.map.ammoCrate && state.map.ammoCrate.charges > 0 && op.elevation === 0) {
        const dAmmo = Math.hypot(op.x - state.map.ammoCrate.x, op.z - state.map.ammoCrate.z);
        const spec = WEAPONS[op.weaponId];
        if (dAmmo < 2.2 && op.reserveAmmo < spec.reserveAmmo * 0.65) {
          op.reserveAmmo = spec.reserveAmmo;
          op.mags = op.mags.map(() => spec.magSize);
          op.usingSidearm = false;
          state.map.ammoCrate.charges--;
          emitRadio(
            state,
            op.callsign,
            `Resupplied from annex crate (${state.map.ammoCrate.charges} charges left).`,
            'INFO'
          );
        }
      }

      // Intel pickup (NIGHT_RAID)
      if (state.map.intelPos && !state.map.intelPos.secured && op.elevation === 0) {
        const dIntel = Math.hypot(op.x - state.map.intelPos.x, op.z - state.map.intelPos.z);
        if (dIntel < 2.2) {
          state.map.intelPos.secured = true;
          state.intelSecured = true;
          state.matchEvents.push({
            tick: state.tick,
            kind: 'INTEL_SECURED',
            opId: op.id,
            opCallsign: op.callsign,
            detail: 'Secured encrypted drive from Compound Zero sanctum',
          });
          emitRadio(
            state,
            op.callsign,
            'Intel secured! Fall back to southern LZ and call extract!',
            'INFO'
          );
        }
      }
    }
  }
}

function stepEnemies(state: SimState): void {
  const livingOps = state.operators.filter((o) => o.healthState !== 'KIA');

  for (const en of state.enemies) {
    if (en.muzzleFlashTicks > 0) en.muzzleFlashTicks--;
    if (en.lensGlintTicks && en.lensGlintTicks > 0) en.lensGlintTicks--;
    if (!en.alive) continue;
    if (en.fireCooldownTicks > 0) en.fireCooldownTicks--;

    if (en.reloadTicksLeft > 0) {
      en.reloadTicksLeft--;
      if (en.reloadTicksLeft === 0) {
        en.ammoInMag = WEAPONS[en.weaponId].magSize;
      }
    } else if (en.ammoInMag === 0) {
      en.reloadTicksLeft = WEAPONS[en.weaponId].reloadTicks;
    }

    if (en.suppression > 0) en.suppression = Math.max(0, en.suppression - 0.7);

    // Fire pool burn on enemies
    for (const fp of state.firePools) {
      if (fp.elevation === en.elevation && Math.hypot(en.x - fp.x, en.z - fp.z) <= fp.radius) {
        if (state.tick % 8 === 0) {
          applyDamageToEnemy(state, en, 14, 30, { x: 0, z: 1 }, 'AK47', null, 1, false);
        }
      }
    }
    if (!en.alive) continue;

    if (state.phase === 'LIVE' || state.phase === 'EXTRACTING') {
      const speed =
        en.archetype === 'SHOTGUN_RUSHER'
          ? ENEMY_BASE_SPEED * 1.25
          : en.archetype === 'RPK_GUNNER'
            ? ENEMY_BASE_SPEED * 0.85
            : ENEMY_BASE_SPEED;
      stepEntityMovement(en, speed);
    }

    let spotted = false;
    for (const op of livingOps) {
      if (Math.hypot(op.x - en.x, op.z - en.z) <= 28) {
        if (
          hasLineOfSight(
            state.map,
            { x: op.x, z: op.z, elevation: op.elevation },
            { x: en.x, z: en.z, elevation: en.elevation },
            state.smokes,
            state.interactables
          )
        ) {
          spotted = true;
          break;
        }
      }
    }
    en.spottedByPlayers = spotted;
  }
}

function stepProjectiles(state: SimState): void {
  const remaining: SimState['projectiles'] = [];

  for (const p of state.projectiles) {
    p.prevX = p.x;
    p.prevY = p.y;
    p.prevZ = p.z;
    p.x += p.vx * FIXED_DT;
    p.y += p.vy * FIXED_DT;
    p.z += p.vz * FIXED_DT;
    p.ttlTicks--;

    const dirLen = Math.max(0.01, Math.hypot(p.vx, p.vz));
    const dir = { x: p.vx / dirLen, z: p.vz / dirLen };
    const elev: Elevation = p.y >= ROOF_HEIGHT * 0.65 ? 1 : 0;
    const attacker = p.isOperator ? state.operators.find((o) => o.id === p.ownerId) ?? null : null;
    let consumed = false;

    // 0. Check shootable light fixtures & breaker boxes
    for (const light of state.map.lights) {
      if (light.alive === false) continue;
      if (Math.hypot(p.x - light.x, p.z - light.z) <= 0.75 && Math.abs(p.y - light.y) <= 2.2) {
        shootLightFixture(state, light);
      }
    }
    for (const inter of state.interactables) {
      if (inter.destroyed) continue;
      if (inter.kind === 'BREAKER_BOX' && inter.active) {
        if (Math.hypot(p.x - inter.x, p.z - inter.z) <= 0.8) {
          triggerBreakerSector(state, inter.id);
          consumed = true;
          break;
        }
      } else if (inter.kind === 'SHUTTER_GATE' && inter.active && elev === 0) {
        if (Math.hypot(p.x - inter.x, p.z - inter.z) <= 1.0) {
          inter.hp -= p.damage;
          if (inter.hp <= 0) {
            inter.destroyed = true;
            inter.active = false;
          }
          consumed = true;
          if (p.isRpg) {
            triggerBlast(state, 'RPG', p.x, p.y, p.z, p.blastRadius, p.damage, 'RPG7', attacker);
          }
          break;
        }
      }
    }

    // 1. Check weaponized environmental hazards
    if (!consumed) {
      for (const haz of state.hazards) {
        if (haz.state === 'DETONATED' || haz.elevation !== elev) continue;
        const hitR = haz.kind === 'PARKED_CAR' ? 1.55 : 0.85;
        if (Math.hypot(p.x - haz.x, p.z - haz.z) <= hitR) {
          damageEnvHazard(state, haz, p.damage, dir, attacker);
          consumed = true;
          if (p.isRpg) {
            triggerBlast(state, 'RPG', p.x, p.y, p.z, p.blastRadius, p.damage, 'RPG7', attacker);
          }
          break;
        }
      }
    }

    // 2. Check Armored Technical hit
    if (!consumed && p.isOperator) {
      for (const tech of state.technicals) {
        if (tech.breachedGate) continue;
        if (Math.hypot(p.x - tech.x, p.z - tech.z) <= 1.8) {
          tech.hp = Math.max(0, tech.hp - p.damage * (p.weaponId === 'DSHK_127' ? 1.8 : 1.0));
          // Overwatch DMR / precision shot can snipe driver through windshield!
          if (tech.driverAlive && (p.weaponId === 'MK11_DMR' || rngFloat(state) < 0.22)) {
            tech.driverAlive = false;
            emitRadio(state, attacker?.callsign ?? 'ACTUAL', 'Technical driver neutralized! Vehicle coasting to stop!', 'INFO');
          }
          if (tech.hp <= 0) {
            tech.engineDisabled = true;
            tech.burning = true;
            tech.driverAlive = false;
            emitRadio(state, 'ACTUAL', 'Armored Technical engine disabled!', 'INFO');
          }
          consumed = true;
          break;
        }
      }
    }

    // 3. Check Wall (with WOOD_SHEET 0.55x wallbang penetration!) & Closed Door
    if (!consumed) {
      const { tx, tz } = worldToTile(p.x, p.z);
      const wallIntact = isWallIntact(state.map, tx, tz);
      const door = getDoorAtTile(state.map.doors, tx, tz);

      if (elev === 0 && wallIntact) {
        const mat = getWallMaterial(state.map, tx, tz);
        damageWallTile(state, tx, tz, p.damage * (p.isRpg ? 1.8 : 0.9), dir);

        const canPenetrateWood =
          mat === 'WOOD_SHEET' &&
          !p.isRpg &&
          (p.weaponId === 'M4_SUPPRESSED' ||
            p.weaponId === 'MK11_DMR' ||
            p.weaponId === 'AK47' ||
            p.weaponId === 'RPK_LMG' ||
            p.weaponId === 'DSHK_127');

        if (canPenetrateWood) {
          // Wallbang! Penetrates WOOD_SHEET at 0.55x damage + wood splinters!
          p.damage *= 0.55;
          p.x += dir.x * 1.1;
          p.z += dir.z * 1.1;
          state.audioEvents.push({
            kind: 'WOOD_SPLINTER',
            tick: state.tick,
            pos: { x: p.x, y: p.y, z: p.z },
          });
        } else {
          consumed = true;
          if (p.isRpg) {
            triggerBlast(state, 'RPG', p.prevX, p.prevY, p.prevZ, p.blastRadius, p.damage, 'RPG7', attacker);
          }
        }
      } else if (elev === 0 && door && door.state === 'CLOSED') {
        consumed = true;
        door.hp -= p.damage * 0.5;
        if (door.hp <= 0) door.state = 'BLOWN_OFF';
        if (p.isRpg) {
          triggerBlast(state, 'RPG', p.prevX, p.prevY, p.prevZ, p.blastRadius, p.damage, 'RPG7', attacker);
        }
      }
    }

    // 4. Check destructible cover props (3-stage)
    if (!consumed) {
      for (const cov of state.map.covers) {
        if (cov.destroyed || cov.elevation !== elev) continue;
        if (Math.hypot(p.x - cov.x, p.z - cov.z) <= cov.radius) {
          if (p.isRpg || rngFloat(state) < 0.42) {
            damageCoverProp(state, cov, p.damage * (p.weaponId === 'RPK_LMG' || p.weaponId === 'DSHK_127' ? 1.5 : 1.0));
            consumed = true;
            if (p.isRpg) {
              triggerBlast(state, 'RPG', p.x, p.y, p.z, p.blastRadius, p.damage, 'RPG7', attacker);
            }
            break;
          }
        }
      }
    }

    // 5. Check entity hit
    if (!consumed) {
      if (p.isOperator) {
        for (const en of state.enemies) {
          if (!en.alive) continue;
          if (Math.abs(en.y + 1.0 - p.y) > 1.35) continue;
          if (Math.hypot(p.x - en.x, p.z - en.z) <= 0.72) {
            consumed = true;
            state.stats.hits++;
            const dist = attacker ? Math.hypot(en.x - attacker.x, en.z - attacker.z) : 10;
            applyDamageToEnemy(
              state,
              en,
              p.damage,
              p.suppression,
              dir,
              p.weaponId,
              attacker,
              dist,
              false,
              false
            );
            break;
          }
        }
      } else {
        for (const op of state.operators) {
          if (op.healthState === 'KIA') continue;
          if (Math.abs(op.y + 1.0 - p.y) > 1.35) continue;
          if (Math.hypot(p.x - op.x, p.z - op.z) <= 0.68) {
            consumed = true;
            if (p.isRpg) {
              triggerBlast(state, 'RPG', p.x, p.y, p.z, p.blastRadius, p.damage, 'RPG7', null);
            } else {
              applyDamageToOperator(state, op, p.damage, p.suppression, dir, p.weaponId, false);
            }
            break;
          }
        }
      }
    }

    if (!consumed && p.ttlTicks > 0) {
      remaining.push(p);
    } else if (!consumed && p.isRpg) {
      triggerBlast(state, 'RPG', p.x, p.y, p.z, p.blastRadius, p.damage, 'RPG7', attacker);
    }
  }

  state.projectiles = remaining;
}

function stepCasStrafes(state: SimState): void {
  const active: SimState['casRuns'] = [];
  for (const run of state.casRuns) {
    if (run.countdownTicks > 0) {
      run.countdownTicks--;
      active.push(run);
      continue;
    }

    // Active Little Bird M134 Minigun sweep along vector!
    const total = CAS_ACTIVE_TICKS;
    const elapsed = total - run.activeTicks;
    run.progress = Math.min(1, elapsed / total);
    const sx = run.startX + (run.endX - run.startX) * run.progress;
    const sz = run.startZ + (run.endZ - run.startZ) * run.progress;

    if (run.activeTicks % 3 === 0) {
      state.audioEvents.push({
        kind: 'CAS_MINIGUN',
        tick: state.tick,
        pos: { x: sx, y: 2.0, z: sz },
      });
      // Kick up heavy dust & shred everything (INCLUDING friendly fire!)
      triggerBlast(
        state,
        'RPG',
        sx,
        0.4,
        sz,
        3.6,
        95,
        'DSHK_127',
        null, // null attacker => REAL friendly fire!
        undefined,
        true
      );
      state.smokes.push({
        id: `casd_${state.nextEntitySeq++}`,
        x: sx,
        z: sz,
        elevation: 0,
        radius: 2.5,
        ticksLeft: 50,
        maxTicks: 50,
        kind: 'MASONRY_DUST',
      });
    }

    run.activeTicks--;
    if (run.activeTicks > 0) active.push(run);
  }
  state.casRuns = active;
}

function stepFlaresAndFire(state: SimState): void {
  state.flares = state.flares.filter((f) => {
    f.ticksLeft--;
    f.y = Math.max(2.2, f.y - 0.06);
    return f.ticksLeft > 0;
  });

  state.firePools = state.firePools.filter((fp) => --fp.ticksLeft > 0);
}

function stepHazards(state: SimState): void {
  for (const haz of state.hazards) {
    if (haz.state === 'DETONATED') continue;

    if (haz.alarmTicks > 0) {
      haz.alarmTicks--;
      if (haz.alarmTicks % 20 === 0) {
        addAcousticRing(state, haz.x, haz.z, 26, false);
      }
    }

    if (haz.state === 'TRIGGERED' && haz.kind === 'PROPANE_TANK') {
      const nx = haz.x + haz.vx * FIXED_DT;
      const nz = haz.z + haz.vz * FIXED_DT;
      const nt = worldToTile(nx, nz);
      if (!isWallIntact(state.map, nt.tx, nt.tz)) {
        haz.x = nx;
        haz.z = nz;
      } else {
        haz.vx = -haz.vx * 0.4;
        haz.vz = -haz.vz * 0.4;
      }
      haz.fuseTicks--;
      if (haz.fuseTicks <= 0) {
        detonateHazard(state, haz, null);
      }
    } else if (haz.state === 'TRIGGERED' && haz.kind === 'FUEL_DRUM') {
      haz.fuseTicks--;
      if (haz.fuseTicks <= 0) {
        detonateHazard(state, haz, null);
      }
    } else if (haz.state === 'BURNING' && haz.kind === 'PARKED_CAR') {
      haz.fuseTicks--;
      if (haz.fuseTicks <= 0) {
        detonateHazard(state, haz, null);
      }
    }
  }
}

function stepWallC4(state: SimState): void {
  const remaining: SimState['wallC4Charges'] = [];
  for (const c4 of state.wallC4Charges) {
    c4.fuseTicks--;
    if (c4.fuseTicks <= 0) {
      const op = state.operators.find((o) => o.id === c4.opId) ?? null;
      // Collapse wall tile into passable rubble immediately!
      damageWallTile(state, c4.tx, c4.tz, 999, { x: c4.dirX, z: c4.dirZ });
      // Lethal inward shrapnel + dismemberment cone + 4-tile stun
      triggerBlast(
        state,
        'BREACH',
        c4.x + c4.dirX * 0.6,
        1.0,
        c4.z + c4.dirZ * 0.6,
        6.5,
        130,
        'SHOTGUN_12G',
        op,
        { x: c4.dirX, z: c4.dirZ }
      );
      for (const en of state.enemies) {
        if (en.alive && Math.hypot(en.x - c4.x, en.z - c4.z) <= 8.0) {
          en.flashBlindTicks = Math.max(en.flashBlindTicks, 60);
          en.suppression = 100;
        }
      }
    } else {
      remaining.push(c4);
    }
  }
  state.wallC4Charges = remaining;
}

function stepTechnicals(state: SimState): void {
  for (const tech of state.technicals) {
    if (tech.breachedGate || !tech.driverAlive || tech.engineDisabled) continue;

    // Trigger any claymores along road spline!
    for (const clm of state.claymores) {
      if (!clm.detonated && Math.hypot(clm.x - tech.x, clm.z - tech.z) <= 3.6) {
        clm.detonated = true;
        tech.hp -= 160;
        triggerBlast(state, 'CLAYMORE', clm.x, 0.4, clm.z, 4.8, 120, 'RPG7', null);
        if (tech.hp <= 0) {
          tech.engineDisabled = true;
          tech.driverAlive = false;
          tech.burning = true;
          emitRadio(state, 'ACTUAL', 'Claymore disabled the Technical!', 'INFO');
          break;
        }
      }
    }
    if (tech.engineDisabled) continue;

    // Move along scripted road spline
    const target = tech.spline[tech.splineIndex];
    if (target) {
      const dx = target.x - tech.x;
      const dz = target.z - tech.z;
      const dist = Math.hypot(dx, dz);
      const step = tech.speed * FIXED_DT;
      if (dist <= step) {
        tech.x = target.x;
        tech.z = target.z;
        tech.splineIndex++;
      } else {
        tech.x += (dx / dist) * step;
        tech.z += (dz / dist) * step;
        tech.yaw = Math.atan2(dx, dz);
      }
    }

    // Bed-mounted DShK turret bursts at visible ops
    if (tech.turretCooldownTicks > 0) tech.turretCooldownTicks--;
    if (tech.turretCooldownTicks <= 0) {
      const targetOp = state.operators.find(
        (o) =>
          o.healthState !== 'KIA' &&
          Math.hypot(o.x - tech.x, o.z - tech.z) <= 22
      );
      if (targetOp) {
        tech.turretCooldownTicks = 10;
        fireWeapon(
          state,
          tech.id,
          false,
          'DSHK_127',
          { x: tech.x, y: 1.8, z: tech.z },
          { x: targetOp.x, y: targetOp.y + 1.0, z: targetOp.z },
          0.7,
          0
        );
      }
    }

    // Reached outer sandbag gate -> VBIED RAM & DISMOUNT 4 BREACHERS!
    if (tech.splineIndex >= tech.spline.length) {
      tech.breachedGate = true;
      tech.burning = true;
      tech.driverAlive = false;
      recordHighlight(state, 'VBIED_BREACH', 'Technical rammed Annex 13 north gate');
      triggerBlast(state, 'RPG', tech.x, 0.9, tech.z, 7.2, 165, 'RPG7', null);
      state.firePools.push({
        id: `tfire_${state.nextEntitySeq++}`,
        x: tech.x,
        z: tech.z,
        elevation: 0,
        radius: 3.4,
        ticksLeft: FIRE_POOL_DURATION_TICKS,
      });

      // Dismount 4 shotgun/rifle breachers
      const baseTile = worldToTile(tech.x, tech.z);
      const dismountOffsets: [number, number, EnemyArchetype][] = [
        [-1, -1, 'SHOTGUN_RUSHER'],
        [1, -1, 'SHOTGUN_RUSHER'],
        [-1, 0, 'RIFLEMAN'],
        [1, 0, 'RIFLEMAN'],
      ];
      for (const [ox, oz, arch] of dismountOffsets) {
        state.enemies.push(
          createEnemyEntity(
            state,
            {
              archetype: arch,
              tx: Math.max(2, Math.min(27, baseTile.tx + ox)),
              tz: Math.max(2, Math.min(27, baseTile.tz + oz)),
              elevation: 0,
            },
            1.0
          )
        );
      }
      emitRadio(
        state,
        'OVERLORD',
        'NORTH GATE BREACHED BY TECHNICAL! 4 breachers dismounting!',
        'CRITICAL'
      );
    }
  }
}

function stepClaymores(state: SimState): void {
  for (const c of state.claymores) {
    if (c.detonated) continue;
    if (c.armedTicksLeft > 0) {
      c.armedTicksLeft--;
      continue;
    }
    for (const en of state.enemies) {
      if (!en.alive || en.elevation !== c.elevation) continue;
      const dx = en.x - c.x;
      const dz = en.z - c.z;
      const dist = Math.hypot(dx, dz);
      if (dist <= CLAYMORE_TRIGGER_RANGE) {
        const dot = (dx / Math.max(0.01, dist)) * c.dirX + (dz / Math.max(0.01, dist)) * c.dirZ;
        if (dot >= 0.45) {
          c.detonated = true;
          const owner = state.operators.find((o) => o.id === c.ownerId) ?? null;
          triggerBlast(
            state,
            'CLAYMORE',
            c.x,
            c.elevation === 1 ? ROOF_HEIGHT + 0.3 : 0.3,
            c.z,
            CLAYMORE_BLAST_RADIUS,
            CLAYMORE_DAMAGE,
            'RPG7',
            owner,
            { x: c.dirX, z: c.dirZ }
          );
          emitRadio(state, owner?.callsign ?? 'ACTUAL', 'Claymore detonated! Hostiles shredded!', 'INFO');
          break;
        }
      }
    }
  }
}

function stepDefendWaves(state: SimState): void {
  if (state.mode !== 'DEFEND' || state.phase !== 'LIVE') return;
  if (state.objectiveTimerTicks > 0) state.objectiveTimerTicks--;

  if (state.wave < state.maxWaves) {
    state.nextWaveTicks--;
    if (state.nextWaveTicks <= 0) {
      state.wave++;
      const blueprint = buildScenario('DEFEND');
      const count = Math.round(
        (5 + state.wave * 2) * (state.coop ? COOP_SCALING.enemyCountMultiplier : 1)
      );
      const hpMult = state.coop ? COOP_SCALING.enemyHpMultiplier : 1.0;

      for (let i = 0; i < count; i++) {
        const sp = blueprint.waveSpawns[i % blueprint.waveSpawns.length];
        let archetype: EnemyArchetype = 'RIFLEMAN';
        if (state.wave >= 2 && i % 4 === 1) archetype = 'SHOTGUN_RUSHER';
        if (state.wave >= 3 && i % 5 === 2) archetype = 'RPK_GUNNER';
        if (state.wave >= 3 && i === count - 1) archetype = 'RPG_FLANKER';
        if (state.wave === 4 && i % 4 === 3) archetype = 'RPG_FLANKER';
        state.enemies.push(
          createEnemyEntity(
            state,
            { archetype, tx: sp.tx, tz: sp.tz, elevation: sp.elevation },
            hpMult
          )
        );
      }

      // Waves 3 & 4 escalate with Armored Pickup Technical / VBIED!
      if (state.wave === 3 || state.wave === 4) {
        spawnDefendTechnical(state);
      }

      state.nextWaveTicks = Math.round(
        26 * TICK_RATE * (state.coop ? COOP_SCALING.waveIntervalMultiplier : 1)
      );
      state.matchEvents.push({
        tick: state.tick,
        kind: 'WAVE_CLEARED',
        detail: `Wave ${state.wave} assault incoming at Annex 13`,
      });
      emitRadio(
        state,
        'OVERLORD',
        `Wave ${state.wave}/${state.maxWaves} closing from perimeter!`,
        'WARN'
      );
    }
  }

  if (state.objectiveTimerTicks <= 0) {
    state.phase = 'VICTORY';
    state.matchEvents.push({
      tick: state.tick,
      kind: 'MISSION_END',
      detail: 'QRF relief column arrived at Annex 13',
    });
    emitRadio(state, 'OVERLORD', 'QRF on deck! Annex 13 held — mission accomplished!', 'INFO');
  }
}

function stepVictoryAndDefeat(state: SimState): void {
  if (state.phase === 'VICTORY' || state.phase === 'DEFEAT') return;

  const anyAlive = state.operators.some((o) => o.healthState !== 'KIA');
  if (!anyAlive) {
    state.phase = 'DEFEAT';
    state.matchEvents.push({
      tick: state.tick,
      kind: 'MISSION_END',
      detail: 'All operators killed in action',
    });
    emitRadio(state, 'OVERLORD', 'All callsigns unresponsive. Mission failed.', 'CRITICAL');
    return;
  }

  const objectiveReady =
    (state.mode === 'RAID' && state.hvtEliminated) ||
    (state.mode === 'NIGHT_RAID' && state.intelSecured);

  if (objectiveReady && !state.extractCalled && state.phase === 'LIVE') {
    const insideLz = state.operators.some(
      (o) =>
        o.healthState !== 'KIA' &&
        Math.hypot(o.x - state.map.extractZone.x, o.z - state.map.extractZone.z) <=
          state.map.extractZone.radius
    );
    if (insideLz) {
      state.extractCalled = true;
      state.phase = 'EXTRACTING';
      state.extractTimerTicks = EXTRACT_DURATION_TICKS;
      emitRadio(state, 'OVERLORD', 'Squad in LZ — helo 15 seconds out! Hold perimeter!', 'INFO');
    }
  }

  if (state.phase === 'EXTRACTING') {
    state.extractTimerTicks--;
    if (state.extractTimerTicks <= 0) {
      state.phase = 'VICTORY';
      state.matchEvents.push({
        tick: state.tick,
        kind: 'MISSION_END',
        detail: `Extracted cleanly from ${state.scenarioName}`,
      });
      emitRadio(state, 'OVERLORD', 'Dustoff complete! Returning to base.', 'INFO');
    }
  }
}

// ============================================================================
// Main Fixed-Step Simulation Tick (20 Hz Deterministic)
// ============================================================================

const aiActions: AIActions = {
  fireOperatorWeapon(state, op, targetX, targetY, targetZ) {
    if (op.jamTicksLeft > 0) return;

    // Mounted static DShK heavy MG override
    if (op.mountedMgId) {
      const mg = state.interactables.find((i) => i.id === op.mountedMgId);
      if (mg && (mg.overheat ?? 0) < 95) {
        mg.overheat = Math.min(100, (mg.overheat ?? 0) + 5);
        op.fireCooldownTicks = WEAPONS.DSHK_127.fireCooldownTicks;
        op.muzzleFlashTicks = 2;
        fireWeapon(
          state,
          op.id,
          true,
          'DSHK_127',
          { x: op.x, y: op.y + 1.2, z: op.z },
          { x: targetX, y: targetY, z: targetZ },
          op.stats.aim * 1.1,
          op.suppression
        );
        return;
      }
    }

    const activeWeapon: WeaponId = op.usingSidearm ? 'PISTOL_9MM_SD' : op.weaponId;
    const spec = WEAPONS[activeWeapon];

    // Sustained full-auto dust jam risk in desert combat
    if (!op.usingSidearm && op.weaponId === 'M4_SUPPRESSED') {
      op.dustJamHeat += 1.4;
      if (op.dustJamHeat >= 22 && rngFloat(state) < 0.04) {
        triggerWeaponJam(state, op);
        return;
      }
    }

    if (!op.usingSidearm) {
      op.ammoInMag = Math.max(0, op.ammoInMag - 1);
      if (op.mags[op.activeMagIdx] !== undefined) {
        op.mags[op.activeMagIdx] = op.ammoInMag;
      }
    }
    op.fireCooldownTicks = spec.fireCooldownTicks;
    op.muzzleFlashTicks = 2;
    const aimPenalty =
      (op.armWounded ? 0.78 : 1.0) * (op.lungTrauma ? 0.82 : 1.0) * (op.overwatchActive ? 1.25 : 1.0);

    fireWeapon(
      state,
      op.id,
      true,
      activeWeapon,
      { x: op.x, y: op.y + 1.15, z: op.z },
      { x: targetX, y: targetY, z: targetZ },
      op.stats.aim * aimPenalty,
      op.suppression
    );
  },
  fireEnemyWeapon(state, enemy, targetX, targetY, targetZ) {
    const spec = WEAPONS[enemy.weaponId];
    enemy.ammoInMag = Math.max(0, enemy.ammoInMag - 1);
    enemy.fireCooldownTicks = spec.fireCooldownTicks + rngInt(state, 1, 4);
    enemy.muzzleFlashTicks = 2;
    enemy.heardTicksLeft = 40;
    fireWeapon(
      state,
      enemy.id,
      false,
      enemy.weaponId,
      { x: enemy.x, y: enemy.y + 1.15, z: enemy.z },
      { x: targetX, y: targetY, z: targetZ },
      enemy.archetype === 'COUNTER_SNIPER' ? 1.15 : 0.78,
      enemy.suppression
    );
  },
  deploySmoke(state, op, x, z, elevation) {
    deploySmokeInternal(state, op, x, z, elevation);
  },
  emitRadio(state, speaker, text, urgency) {
    emitRadio(state, speaker, text, urgency);
  },
};

export function stepSim(state: SimState, commands: SimCommand[] = []): void {
  state.goreEvents = [];
  state.audioEvents = [];
  state.tick++;

  const sortedCmds =
    commands.length > 1
      ? [...commands].sort((a, b) => a.playerId.localeCompare(b.playerId))
      : commands;
  for (const cmd of sortedCmds) {
    applyCommand(state, cmd);
  }

  if (state.phase === 'PLANNING') {
    state.planningTicksLeft--;
    if (state.planningTicksLeft <= 0) {
      state.phase = 'LIVE';
      emitRadio(state, 'ACTUAL', 'Planning window closed — going LIVE!', 'INFO');
    }
  }

  // Cool down mounted MGs & shutter transitions
  for (const inter of state.interactables) {
    if (inter.kind === 'MOUNTED_MG' && inter.overheat && inter.overheat > 0) {
      inter.overheat = Math.max(0, inter.overheat - 1.2);
    }
    if (inter.transitionTicks && inter.transitionTicks > 0) {
      inter.transitionTicks--;
    }
  }

  state.smokes = state.smokes.filter((s) => --s.ticksLeft > 0);
  state.pings = state.pings.filter((p) => --p.ticksLeft > 0);
  state.explosions = state.explosions.filter((e) => --e.ticksLeft > 0);
  state.acousticRings = state.acousticRings.filter((r) => --r.ticksLeft > 0);

  if (state.phase === 'LIVE' || state.phase === 'EXTRACTING') {
    updateSquadAI(state, aiActions);
    updateEnemyAI(state, aiActions);
    stepOperators(state);
    stepEnemies(state);
    stepProjectiles(state);
    stepClaymores(state);
    stepCasStrafes(state);
    stepFlaresAndFire(state);
    stepHazards(state);
    stepWallC4(state);
    stepTechnicals(state);
    stepAirSupport(state);
    stepDefendWaves(state);
    stepVictoryAndDefeat(state);
  }
}

export function setPlayerAiTakeover(
  state: SimState,
  playerId: string,
  aiManaged: boolean
): void {
  for (const op of state.operators) {
    if (op.playerId === playerId) {
      op.aiManaged = aiManaged;
    }
  }
}

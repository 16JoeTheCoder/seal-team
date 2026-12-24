import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';

import {
  createSimState,
  stepSim,
  applyDamageToEnemy,
  applyDamageToOperator,
  triggerWeaponJam,
  spawnDefendTechnical,
  triggerBreakerSector,
  damageEnvHazard,
} from '../src/sim/engine.ts';
import { computeStateHash } from '../src/sim/prng.ts';
import { isTileWalkable, tileToWorld } from '../src/sim/maps.ts';
import { findPath, hasLineOfSight } from '../src/sim/nav.ts';
import {
  createDefaultBarracks,
  buildMatchCommitPayload,
} from '../src/meta/barracks.ts';
import { startServer } from '../server/index.ts';
import type {
  BarracksState,
  GameMode,
  NetServerMessage,
  OpforMemory,
  SimCommand,
} from '../src/sim/types.ts';

function scriptedCommandsForTick(
  tick: number,
  playerId: string,
  opId: string,
  doorId?: string
): SimCommand[] {
  const cmds: SimCommand[] = [];
  if (tick === 2) {
    cmds.push({ tick, playerId, type: 'START_LIVE' });
  }
  if (tick === 10) {
    cmds.push({ tick, playerId, type: 'MOVE_SQUAD', x: 14, z: 14, elevation: 0 });
  }
  if (tick === 40 && doorId) {
    cmds.push({ tick, playerId, type: 'BREACH_FLASH', opId, doorId });
  }
  if (tick === 80) {
    cmds.push({ tick, playerId, type: 'AIM_SECTOR', opId, x: 20, z: 16 });
  }
  if (tick === 120) {
    cmds.push({ tick, playerId, type: 'SUPPRESS_ZONE', opId, x: 18, z: 18, elevation: 0 });
  }
  if (tick === 180) {
    cmds.push({ tick, playerId, type: 'POP_SMOKE', opId, x: 15, z: 15, elevation: 0 });
  }
  if (tick === 240) {
    cmds.push({ tick, playerId, type: 'MOVE_OP', opId, x: 16, z: 12, elevation: 0 });
  }
  return cmds;
}

test('determinism: 2 independent stepSim runs match hash every 20 ticks over 500 ticks across Raid, Defend, and Night Raid', () => {
  const modes: GameMode[] = ['RAID', 'DEFEND', 'NIGHT_RAID'];
  const barracks = createDefaultBarracks('p-det');
  const squad = barracks.roster.slice(0, 5);

  for (const mode of modes) {
    const seed = 42077 + mode.length * 13;
    const a = createSimState({ seed, mode, playerSquads: [{ playerId: 'p-det', squad }] });
    const b = createSimState({ seed, mode, playerSquads: [{ playerId: 'p-det', squad }] });

    const opId = a.operators[0].id;
    const doorId = a.map.doors[0]?.id;

    for (let t = 1; t <= 500; t++) {
      const cmdsA = scriptedCommandsForTick(t, 'p-det', opId, doorId);
      const cmdsB = scriptedCommandsForTick(t, 'p-det', opId, doorId);
      stepSim(a, cmdsA);
      stepSim(b, cmdsB);

      if (t % 20 === 0) {
        const hashA = computeStateHash(a);
        const hashB = computeStateHash(b);
        assert.equal(hashA, hashB, `Hash mismatch for ${mode} at tick ${t}`);
      }
    }
  }
});

test('gore events, dismemberment on shotgun/RPG, KIA CAPTAIN_HOP, and DRAG_SMEAR', () => {
  const barracks = createDefaultBarracks('p-gore');
  const squad = barracks.roster.slice(0, 5);
  const state = createSimState({
    seed: 9001,
    mode: 'RAID',
    playerSquads: [{ playerId: 'p-gore', squad }],
    skipPlanning: true,
  });

  // 1) Lethal rifle hit -> ARTERIAL_SPRAY + BLOOD_POOL
  const e0 = state.enemies[0];
  assert.ok(e0, 'Expected at least 1 enemy');
  state.goreEvents = [];
  applyDamageToEnemy(state, e0, 200, 50, { x: 1, z: 0 }, 'M4_SUPPRESSED', state.operators[0], 5, false, false);
  assert.equal(e0.alive, false);
  assert.ok(state.goreEvents.some((g) => g.kind === 'ARTERIAL_SPRAY'), 'Expected ARTERIAL_SPRAY on lethal rifle hit');
  assert.ok(state.goreEvents.some((g) => g.kind === 'BLOOD_POOL'), 'Expected BLOOD_POOL on lethal rifle hit');

  // 2) Lethal shotgun hit at close range -> DISMEMBERMENT
  const e1 = state.enemies[1];
  assert.ok(e1, 'Expected at least 2 enemies');
  state.goreEvents = [];
  applyDamageToEnemy(state, e1, 250, 90, { x: 0.7, z: -0.7 }, 'SHOTGUN_12G', state.operators[0], 2.5, false, true);
  assert.equal(e1.alive, false);
  assert.ok(state.goreEvents.some((g) => g.kind === 'DISMEMBERMENT'), 'Expected DISMEMBERMENT on lethal SHOTGUN_12G hit');

  // 3) Lethal RPG hit -> DISMEMBERMENT
  const e2 = state.enemies[2];
  assert.ok(e2, 'Expected at least 3 enemies');
  state.goreEvents = [];
  applyDamageToEnemy(state, e2, 250, 100, { x: -1, z: 0 }, 'RPG7', state.operators[0], 6, true, false);
  assert.equal(e2.alive, false);
  assert.ok(state.goreEvents.some((g) => g.kind === 'DISMEMBERMENT'), 'Expected DISMEMBERMENT on lethal RPG7 hit');

  // 4) Killing active operator -> KIA + immediate CAPTAIN_HOP to living mate
  const prevActiveId = state.activeOpByPlayer['p-gore'];
  const activeOp = state.operators.find((o) => o.id === prevActiveId);
  assert.ok(activeOp, 'Expected active operator');
  state.audioEvents = [];
  state.goreEvents = [];
  applyDamageToOperator(state, activeOp, 300, 100, { x: 0.5, z: 0.5 }, 'RPG7', true, true);
  assert.equal(activeOp.healthState, 'KIA');
  const newActiveId = state.activeOpByPlayer['p-gore'];
  assert.notEqual(newActiveId, prevActiveId, 'Expected active op to hop to a living mate');
  const hop = state.audioEvents.find((a) => a.kind === 'CAPTAIN_HOP');
  assert.ok(hop, 'Expected CAPTAIN_HOP audio event');
  assert.equal(hop.deadOpId, prevActiveId);
  assert.equal(hop.newOpId, newActiveId);

  // 5) Dragging a DOWNED op emits DRAG_SMEAR
  const living = state.operators.filter((o) => o.healthState !== 'KIA');
  assert.ok(living.length >= 2, 'Expected at least 2 living operators');
  const victim = living[0];
  const medic = living[1];
  victim.healthState = 'DOWNED';
  victim.hp = 0;
  victim.downedTimerTicks = 300;
  medic.x = victim.x + 0.6;
  medic.z = victim.z;
  medic.elevation = victim.elevation;
  medic.y = victim.y;

  let sawDragSmear = false;
  for (let i = 0; i < 40; i++) {
    const cmds: SimCommand[] =
      i === 0
        ? [
            {
              tick: state.tick + 1,
              playerId: 'p-gore',
              type: 'DRAG_ALLY',
              medicId: medic.id,
              targetOpId: victim.id,
              destX: Math.max(2, victim.x - 4),
              destZ: Math.max(2, victim.z - 2),
            },
          ]
        : [];
    stepSim(state, cmds);
    if (state.goreEvents.some((g) => g.kind === 'DRAG_SMEAR')) {
      sawDragSmear = true;
      break;
    }
  }
  assert.ok(sawDragSmear, 'Expected DRAG_SMEAR gore event while dragging a DOWNED operator');
});

test('Addendum #1: hit-zone COUGH_BLOOD, WEAPON_JAM sidearm swap & tap-rack, CALL_CAS_STRAFE, technical breach, opforMemory, replay hash', () => {
  const barracks = createDefaultBarracks('p-a1');
  const squad = barracks.roster.slice(0, 5);

  // 1) Torso lung trauma -> COUGH_BLOOD
  const sCough = createSimState({ seed: 101, mode: 'RAID', playerSquads: [{ playerId: 'p-a1', squad }], skipPlanning: true });
  const torsoOp = sCough.operators[0];
  torsoOp.hp = 100;
  torsoOp.inCover = false;
  for (let k = 0; k < 6 && !torsoOp.lungTrauma; k++) {
    torsoOp.hp = 100;
    applyDamageToOperator(sCough, torsoOp, 28, 10, { x: 1, z: 0 }, 'AK47', false, false, 'TORSO');
  }
  assert.equal(torsoOp.lungTrauma, true, 'Expected TORSO trauma to set lungTrauma');
  let sawCough = false;
  for (let t = 0; t < 120; t++) {
    stepSim(sCough, []);
    if (sCough.goreEvents.some((g) => g.kind === 'COUGH_BLOOD')) {
      sawCough = true;
      break;
    }
  }
  assert.ok(sawCough, 'Expected COUGH_BLOOD gore event after torso lung trauma');

  // 2) WEAPON_JAM: sidearm swap (< 6m enemy) vs Tap-Rack (> 6m)
  const sJamNear = createSimState({ seed: 102, mode: 'RAID', playerSquads: [{ playerId: 'p-a1', squad }], skipPlanning: true });
  const jamOpNear = sJamNear.operators[0];
  const nearEn = sJamNear.enemies[0];
  nearEn.x = jamOpNear.x + 3.0;
  nearEn.z = jamOpNear.z;
  nearEn.elevation = jamOpNear.elevation;
  nearEn.alive = true;
  triggerWeaponJam(sJamNear, jamOpNear);
  assert.equal(jamOpNear.usingSidearm, true, 'Expected usingSidearm when enemy < 6m');
  const jamEvNear = sJamNear.audioEvents.find((a) => a.kind === 'WEAPON_JAM');
  assert.ok(jamEvNear && jamEvNear.swappedSidearm === true, 'Expected WEAPON_JAM audio event with swappedSidearm: true when enemy < 6m');

  const sJamFar = createSimState({ seed: 103, mode: 'RAID', playerSquads: [{ playerId: 'p-a1', squad }], skipPlanning: true });
  const jamOpFar = sJamFar.operators[0];
  for (const e of sJamFar.enemies) {
    e.x = jamOpFar.x + 25;
    e.z = jamOpFar.z + 25;
  }
  triggerWeaponJam(sJamFar, jamOpFar);
  assert.ok(jamOpFar.jamTicksLeft > 0, 'Expected jamTicksLeft > 0 for Tap-Rack clear when no enemy within 6m');

  // 3) CALL_CAS_STRAFE deals area damage deterministically after countdown
  const sCasA = createSimState({ seed: 104, mode: 'RAID', playerSquads: [{ playerId: 'p-a1', squad }], skipPlanning: true });
  const sCasB = createSimState({ seed: 104, mode: 'RAID', playerSquads: [{ playerId: 'p-a1', squad }], skipPlanning: true });
  for (const s of [sCasA, sCasB]) {
    s.enemies[0].x = 16;
    s.enemies[0].z = 16;
    s.enemies[0].hp = 100;
    s.enemies[0].maxHp = 100;
    s.enemies[0].alive = true;
  }
  const casCmd: SimCommand = { tick: 1, playerId: 'p-a1', type: 'CALL_CAS_STRAFE', startX: 12, startZ: 16, endX: 20, endZ: 16 };
  for (let t = 1; t <= 90; t++) {
    stepSim(sCasA, t === 1 ? [casCmd] : []);
    stepSim(sCasB, t === 1 ? [casCmd] : []);
  }
  assert.equal(computeStateHash(sCasA), computeStateHash(sCasB), 'Expected deterministic CALL_CAS_STRAFE hash');
  assert.ok(!sCasA.enemies[0].alive || sCasA.enemies[0].hp < 100, 'Expected CAS strafe to damage enemy along path');

  // 4) Armored Technical spline breach on Annex 13 (DEFEND)
  const sDef = createSimState({ seed: 105, mode: 'DEFEND', playerSquads: [{ playerId: 'p-a1', squad }], skipPlanning: true });
  const initialEnemies = sDef.enemies.length;
  // Move ops out of sight so we test the unstopped technical breaching the gate & dismounting
  for (const op of sDef.operators) {
    op.x = 2;
    op.z = 26;
    op.elevation = 0;
    op.y = 0;
  }
  spawnDefendTechnical(sDef);
  assert.equal(sDef.technicals.length, 1, 'Expected technical spawned');
  for (let t = 0; t < 300; t++) {
    stepSim(sDef, []);
  }
  const tech = sDef.technicals[0];
  assert.ok(
    tech.breachedGate || sDef.enemies.length > initialEnemies,
    `Expected technical to breach gate/dismount (breachedGate=${tech.breachedGate}, driverAlive=${tech.driverAlive}, engineDisabled=${tech.engineDisabled}, hp=${tech.hp}, splineIdx=${tech.splineIndex}, enemies=${sDef.enemies.length} vs ${initialEnemies})`
  );

  // 5) opforMemory adapts next-run threat placement
  const defaultDoorId = createSimState({ seed: 106, mode: 'RAID', playerSquads: [{ playerId: 'p-a1', squad }] }).map.doors[0].id;
  const mem: OpforMemory = {
    doorBreachCounts: { [defaultDoorId]: 3 },
    rooftopKillCount: 7,
    smokeUsageCount: 0,
    nightSilentKills: 0,
  };
  const sAdapted = createSimState({
    seed: 106,
    mode: 'RAID',
    playerSquads: [{ playerId: 'p-a1', squad }],
    opforMemory: mem,
  });
  assert.ok(sAdapted.map.ieds.length >= 1, 'Expected IED trap spawned for doorBreachCounts >= 2');
  assert.ok(sAdapted.intelBriefWarning && sAdapted.intelBriefWarning.length > 0, 'Expected intelBriefWarning');
  assert.ok(
    sAdapted.enemies.some((e) => e.archetype === 'COUNTER_SNIPER' && e.elevation === 1),
    'Expected elevated COUNTER_SNIPER when rooftopKillCount >= 6'
  );

  // 6) Replay { seed, commands[] } produces identical final hash
  const recorded: { tick: number; cmds: SimCommand[] }[] = [];
  const orig = createSimState({ seed: 555, mode: 'RAID', playerSquads: [{ playerId: 'p-a1', squad }] });
  const doorId = orig.map.doors[0]?.id;
  for (let t = 1; t <= 160; t++) {
    const cmds = scriptedCommandsForTick(t, 'p-a1', orig.operators[0].id, doorId);
    if (cmds.length > 0) recorded.push({ tick: t, cmds });
    stepSim(orig, cmds);
  }
  const origHash = computeStateHash(orig);

  const replay = createSimState({ seed: 555, mode: 'RAID', playerSquads: [{ playerId: 'p-a1', squad }] });
  for (let t = 1; t <= 160; t++) {
    const entry = recorded.find((r) => r.tick === t);
    stepSim(replay, entry ? entry.cmds : []);
  }
  assert.equal(computeStateHash(replay), origHash, 'Expected replay hash to match original run');
});

test('Addendum #2: PLACE_WALL_C4 collapse/walkability/LOS/determinism, WOOD_SHEET penetration, BREAKER_BOX blackout, ROOF_LADDER kick, PROPANE_TANK fire+dismemberment', () => {
  const barracks = createDefaultBarracks('p-a2');
  const squad = barracks.roster.slice(0, 5);

  // 1) PLACE_WALL_C4 on a MUD_BRICK wall
  const sC4A = createSimState({ seed: 201, mode: 'RAID', playerSquads: [{ playerId: 'p-a2', squad }], skipPlanning: true });
  const sC4B = createSimState({ seed: 201, mode: 'RAID', playerSquads: [{ playerId: 'p-a2', squad }], skipPlanning: true });
  let wallTx = -1;
  let wallTz = -1;
  outer: for (let tz = 3; tz < 25; tz++) {
    for (let tx = 3; tx < 25; tx++) {
      const i = tz * 30 + tx;
      if (sC4A.map.ground[i] === 'WALL' && sC4A.map.wallMaterials[i] === 'MUD_BRICK') {
        wallTx = tx;
        wallTz = tz;
        break outer;
      }
    }
  }
  assert.ok(wallTx >= 0, 'Expected at least 1 MUD_BRICK wall tile');
  const wallWorld = tileToWorld(wallTx, wallTz);
  assert.equal(isTileWalkable(sC4A.map, wallTx, wallTz, 0), false, 'Wall should start unwalkable');
  assert.equal(
    hasLineOfSight(
      sC4A.map,
      { x: wallWorld.x - 2, z: wallWorld.z, elevation: 0 },
      { x: wallWorld.x + 2, z: wallWorld.z, elevation: 0 },
      [],
      sC4A.interactables
    ),
    false,
    'Wall should block LOS before collapse'
  );

  for (const s of [sC4A, sC4B]) {
    s.operators[0].x = wallWorld.x - 1.2;
    s.operators[0].z = wallWorld.z;
    s.operators[0].elevation = 0;
    s.operators[0].y = 0;
  }
  const c4Cmd: SimCommand = { tick: 1, playerId: 'p-a2', type: 'PLACE_WALL_C4', opId: sC4A.operators[0].id, tx: wallTx, tz: wallTz };
  for (let t = 1; t <= 120; t++) {
    stepSim(sC4A, t === 1 ? [c4Cmd] : []);
    stepSim(sC4B, t === 1 ? [c4Cmd] : []);
  }
  assert.equal(sC4A.map.wallRubble[wallTz * 30 + wallTx], true, 'Expected MUD_BRICK wall to collapse to rubble');
  assert.equal(isTileWalkable(sC4A.map, wallTx, wallTz, 0), true, 'Collapsed wall tile should become walkable');
  assert.equal(
    hasLineOfSight(
      sC4A.map,
      { x: wallWorld.x - 2, z: wallWorld.z, elevation: 0 },
      { x: wallWorld.x + 2, z: wallWorld.z, elevation: 0 },
      [],
      sC4A.interactables
    ),
    true,
    'Collapsed wall tile should open LOS'
  );
  assert.equal(computeStateHash(sC4A), computeStateHash(sC4B), 'Expected deterministic C4 wall breach');

  // 2) Rifle round penetrates a WOOD_SHEET wall to hit an enemy behind it
  const sPen = createSimState({ seed: 202, mode: 'RAID', playerSquads: [{ playerId: 'p-a2', squad }], skipPlanning: true });
  const wTx = 14;
  const wTz = 14;
  const wi = wTz * 30 + wTx;
  sPen.map.ground[wi] = 'WALL';
  sPen.map.wallMaterials[wi] = 'WOOD_SHEET';
  sPen.map.wallHp[wi] = 40;
  sPen.map.wallRubble[wi] = false;
  const ww = tileToWorld(wTx, wTz);
  const enBehind = sPen.enemies[0];
  enBehind.x = ww.x + 2.0;
  enBehind.z = ww.z;
  enBehind.elevation = 0;
  enBehind.y = 0;
  enBehind.hp = 80;
  enBehind.maxHp = 80;
  enBehind.alive = true;
  // Clear nearby tiles so projectile flies cleanly into WOOD_SHEET then enemy
  sPen.map.ground[wTz * 30 + (wTx - 1)] = 'OPEN';
  sPen.map.ground[wTz * 30 + (wTx + 1)] = 'OPEN';
  sPen.projectiles.push({
    id: 'pen-test-proj',
    ownerId: sPen.operators[0].id,
    isOperator: true,
    weaponId: 'MK11_DMR',
    x: ww.x - 1.5,
    y: 1.2,
    z: ww.z,
    prevX: ww.x - 1.5,
    prevY: 1.2,
    prevZ: ww.z,
    vx: 30,
    vy: 0,
    vz: 0,
    damage: 45,
    suppression: 25,
    blastRadius: 0,
    ttlTicks: 30,
    isRpg: false,
    penetrationsLeft: 2,
  });
  for (let t = 0; t < 15; t++) stepSim(sPen, []);
  assert.ok(enBehind.hp < 80 || !enBehind.alive, `Expected rifle round to penetrate WOOD_SHEET and hit enemy (hp=${enBehind.hp})`);

  // 3) BREAKER_BOX blackout turns off linked sector lights
  const sNight = createSimState({ seed: 203, mode: 'NIGHT_RAID', playerSquads: [{ playerId: 'p-a2', squad }], skipPlanning: true });
  const breaker = sNight.interactables.find((i) => i.kind === 'BREAKER_BOX' && i.active);
  assert.ok(breaker, 'Expected BREAKER_BOX in NIGHT_RAID');
  const blackoutOk = triggerBreakerSector(sNight, breaker.id);
  assert.equal(blackoutOk, true);
  const sectorLights = sNight.map.lights.filter((l) => l.sectorId === breaker.sectorId);
  assert.ok(sectorLights.length > 0, 'Expected linked sector lights');
  assert.ok(sectorLights.every((l) => l.alive === false), 'Expected all linked sector lights turned off');

  // 4) Kicking ROOF_LADDER (INTERACT_ENV) blocks elevation pathing in findPath
  const sLad = createSimState({ seed: 204, mode: 'RAID', playerSquads: [{ playerId: 'p-a2', squad }], skipPlanning: true });
  const ladInt = sLad.interactables.find((i) => i.kind === 'ROOF_LADDER' && i.active);
  assert.ok(ladInt, 'Expected ROOF_LADDER interactable');
  const ladNode = sLad.map.ladders.find((l) => l.id === ladInt.ladderId);
  assert.ok(ladNode, 'Expected matching LadderNode');
  const beforePath = findPath(sLad.map, ladNode.tx, ladNode.tz, 0, ladNode.roofTx, ladNode.roofTz, 1, sLad.interactables);
  assert.ok(beforePath.length > 0, 'Expected valid path up ladder before kicking');
  const kickOp = sLad.operators[0];
  kickOp.x = ladInt.x;
  kickOp.z = ladInt.z;
  kickOp.elevation = ladInt.elevation;
  kickOp.y = ladInt.elevation === 1 ? 3.2 : 0;
  stepSim(sLad, [{ tick: sLad.tick + 1, playerId: 'p-a2', type: 'INTERACT_ENV', opId: kickOp.id, targetId: ladInt.id }]);
  assert.equal(ladInt.active, false, 'Expected kicked ladder to become inactive');
  const afterPath = findPath(sLad.map, ladNode.tx, ladNode.tz, 0, ladNode.roofTx, ladNode.roofTz, 1, sLad.interactables);
  assert.equal(
    afterPath.some((w) => w.elevation === 1 && w.x === tileToWorld(ladNode.roofTx, ladNode.roofTz).x && w.z === tileToWorld(ladNode.roofTx, ladNode.roofTz).z),
    false,
    'Expected kicked ladder to block pathing up to that roof node'
  );

  // 5) Shooting PROPANE_TANK triggers delayed detonation + firePools + DISMEMBERMENT
  const sHaz = createSimState({ seed: 205, mode: 'RAID', playerSquads: [{ playerId: 'p-a2', squad }], skipPlanning: true });
  const tank = sHaz.hazards.find((h) => h.kind === 'PROPANE_TANK');
  assert.ok(tank, 'Expected PROPANE_TANK hazard');
  const victim = sHaz.enemies[0];
  victim.x = tank.x + 1.0;
  victim.z = tank.z;
  victim.elevation = tank.elevation;
  victim.y = 0;
  victim.hp = 60;
  victim.alive = true;
  damageEnvHazard(sHaz, tank, 200, { x: 1, z: 0 }, null);
  let sawDismember = false;
  for (let t = 0; t < 70; t++) {
    stepSim(sHaz, []);
    if (sHaz.goreEvents.some((g) => g.kind === 'DISMEMBERMENT')) sawDismember = true;
  }
  assert.equal(tank.state, 'DETONATED', 'Expected PROPANE_TANK to detonate');
  assert.ok(sHaz.firePools.length >= 1, 'Expected firePools spawned by PROPANE_TANK detonation');
  assert.ok(sawDismember, 'Expected DISMEMBERMENT gore event from PROPANE_TANK blast');
});

function connectWs(url: string): Promise<{
  ws: WebSocket;
  waitFor: <T extends NetServerMessage['type']>(
    type: T,
    timeoutMs?: number
  ) => Promise<Extract<NetServerMessage, { type: T }>>;
  close: () => void;
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages: NetServerMessage[] = [];
    const waiters: {
      predicate: (m: NetServerMessage) => boolean;
      res: (m: NetServerMessage) => void;
    }[] = [];

    ws.on('message', (data) => {
      const parsed = JSON.parse(String(data)) as NetServerMessage;
      messages.push(parsed);
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].predicate(parsed)) {
          const w = waiters.splice(i, 1)[0];
          w.res(parsed);
        }
      }
    });

    ws.once('open', () => {
      resolve({
        ws,
        waitFor: (type, timeoutMs = 4000) => {
          const existing = messages.find((m) => m.type === type);
          if (existing) {
            return Promise.resolve(existing as Extract<NetServerMessage, { type: typeof type }>);
          }
          return new Promise((res, rej) => {
            const timer = setTimeout(() => rej(new Error(`Timeout waiting for WS ${type}`)), timeoutMs);
            waiters.push({
              predicate: (m) => m.type === type,
              res: (m) => {
                clearTimeout(timer);
                res(m as Extract<NetServerMessage, { type: typeof type }>);
              },
            });
          });
        },
        close: () => ws.close(),
      });
    });

    ws.once('error', reject);
  });
}

test('server co-op 5x2 WebSocket lockstep, matching commit persistence across DB reopen, and mismatched hash rejection', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandline-qa-'));
  const dbPath = path.join(tmpDir, 'test.sqlite');
  let srv = await startServer({ port: 0, dbPath });

  const p1Id = 'qa-alpha';
  const p2Id = 'qa-bravo';
  const b1 = createDefaultBarracks(p1Id);
  const b2 = createDefaultBarracks(p2Id);
  const squad1 = b1.roster.slice(0, 5);
  const squad2 = b2.roster.slice(0, 5);

  try {
    const c1 = await connectWs(srv.wsUrl);
    const c2 = await connectWs(srv.wsUrl);
    const roomId = 'qa-room-coop-1';

    c1.ws.send(JSON.stringify({ type: 'JOIN_ROOM', roomId, playerId: p1Id, roster: squad1, mode: 'RAID', seed: 777 }));
    c2.ws.send(JSON.stringify({ type: 'JOIN_ROOM', roomId, playerId: p2Id, roster: squad2, mode: 'RAID', seed: 777 }));
    await Promise.all([c1.waitFor('ROOM_STATE'), c2.waitFor('ROOM_STATE')]);

    c1.ws.send(JSON.stringify({ type: 'READY', roomId, playerId: p1Id }));
    c2.ws.send(JSON.stringify({ type: 'READY', roomId, playerId: p2Id }));
    const [start1, start2] = await Promise.all([c1.waitFor('MATCH_START'), c2.waitFor('MATCH_START')]);
    assert.equal(start1.seed, 777);
    assert.equal(start2.players.length, 2);

    const cmd1: SimCommand = { tick: 1, playerId: p1Id, type: 'SYNC_PING', x: 12, z: 14, elevation: 0, label: 'BREACH' };
    const cmd2: SimCommand = { tick: 1, playerId: p2Id, type: 'SYNC_PING', x: 18, z: 14, elevation: 0, label: 'HOLD' };
    c1.ws.send(JSON.stringify({ type: 'CMD', roomId, playerId: p1Id, command: cmd1 }));
    c2.ws.send(JSON.stringify({ type: 'CMD', roomId, playerId: p2Id, command: cmd2 }));

    const waitForBothCmds = (ws: WebSocket) =>
      new Promise<SimCommand[]>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timeout waiting for TURN_BATCH with both cmds')), 4000);
        const handler = (data: WebSocket.RawData) => {
          const msg = JSON.parse(String(data)) as NetServerMessage;
          if (msg.type === 'TURN_BATCH' && msg.commands.length >= 2) {
            clearTimeout(timer);
            ws.off('message', handler);
            resolve(msg.commands);
          }
        };
        ws.on('message', handler);
      });

    const [batch1, batch2] = await Promise.all([waitForBothCmds(c1.ws), waitForBothCmds(c2.ws)]);
    assert.ok(batch1.some((c) => c.playerId === p1Id && c.type === 'SYNC_PING'));
    assert.ok(batch1.some((c) => c.playerId === p2Id && c.type === 'SYNC_PING'));
    assert.equal(batch1.length, batch2.length);

    c1.close();
    c2.close();

    const sim = createSimState({
      seed: 777,
      mode: 'RAID',
      playerSquads: [
        { playerId: p1Id, squad: squad1 },
        { playerId: p2Id, squad: squad2 },
      ],
      skipPlanning: true,
    });
    const p1Ops = sim.operators.filter((o) => o.playerId === p1Id);
    applyDamageToOperator(sim, p1Ops[0], 300, 100, { x: 1, z: 0 }, 'RPG7', true, true);
    p1Ops[1].kills = 4;
    p1Ops[1].breachKills = 2;
    p1Ops[1].pinnedTicks = 120;
    p1Ops[1].survivedBlast = true;
    sim.phase = 'VICTORY';

    const finalHash = computeStateHash(sim);
    const payload1 = buildMatchCommitPayload(b1, sim, p1Id, finalHash, roomId);
    const payload2 = buildMatchCommitPayload(b2, sim, p2Id, finalHash, roomId);

    const r1 = await fetch(`${srv.url}/api/match/commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload1),
    });
    assert.equal(r1.status, 202);
    const r2 = await fetch(`${srv.url}/api/match/commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload2),
    });
    assert.equal(r2.status, 200);
    const body2 = (await r2.json()) as { committed: boolean };
    assert.equal(body2.committed, true);

    const badRoom = 'qa-room-mismatch';
    await fetch(`${srv.url}/api/match/commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload1, roomId: badRoom, finalHash: 'aaaa1111' }),
    });
    const mismatchRes = await fetch(`${srv.url}/api/match/commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload2, roomId: badRoom, finalHash: 'bbbb2222' }),
    });
    assert.equal(mismatchRes.status, 409);
    const mismatchBody = (await mismatchRes.json()) as { committed: boolean; error: string };
    assert.equal(mismatchBody.committed, false);
    assert.equal(mismatchBody.error, 'HASH_MISMATCH');

    await srv.close();
    srv = await startServer({ port: 0, dbPath });

    const fetchB1 = await fetch(`${srv.url}/api/barracks/${p1Id}`);
    assert.equal(fetchB1.status, 200);
    const persisted = (await fetchB1.json()) as BarracksState;

    assert.equal(persisted.memorial.length, 1, 'Expected 1 KIA operator in memorial after DB reopen');
    assert.equal(persisted.memorial[0].status, 'KIA');
    assert.ok(persisted.memorial[0].kiaStory && persisted.memorial[0].kiaStory.length > 0, 'Expected non-empty kiaStory');

    const vetOp = persisted.roster.find((o) => o.id === p1Ops[1].profileId);
    assert.ok(vetOp, 'Expected surviving veteran operator in roster');
    assert.ok(vetOp.kills >= 4, 'Expected veteran kills to persist');
    assert.ok(vetOp.missionsSurvived >= 1, 'Expected missionsSurvived to persist');
    assert.ok(vetOp.traits.length >= 1, 'Expected at least 1 PTSD/veteran trait');
    assert.ok(vetOp.traits[0].story.trim().length > 0, 'Expected non-empty trait story');
  } finally {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

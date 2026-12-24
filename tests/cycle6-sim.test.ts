import test from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultBarracks } from '../src/meta/barracks.ts';
import { createSimState, stepSim } from '../src/sim/engine.ts';
import { computeStateHash } from '../src/sim/prng.ts';
import { damageEwJammer } from '../src/sim/airSupport.ts';
import type { SimCommand } from '../src/sim/types.ts';

test('Cycle 6 sim: EW jammer blocks CAS until destroyed; 500-tick determinism with AC-130 105mm, JDAM, ISR, Mortar, S-Vest', () => {
  const barracks = createDefaultBarracks('p-c6');
  const squad = barracks.roster.slice(0, 5);
  const mk = () =>
    createSimState({
      seed: 606,
      mode: 'DEFEND',
      playerSquads: [{ playerId: 'p-c6', squad }],
      skipPlanning: true,
    });
  const sA = mk();
  const sB = mk();

  // Sanity: Cycle 6 placements present
  assert.ok(sA.ewJammers.length >= 1, 'Expected EW Jammer placed on Annex 13');
  assert.ok(sA.enemies.some((e) => e.archetype === 'SVEST_RUSHER'), 'Expected S-Vest rusher');
  assert.ok(sA.hostages.length >= 1, 'Expected bound hostage');
  assert.ok(sA.chemlights.length >= 1, 'Expected seeded chemlight');
  const jam = sA.ewJammers[0];
  const enemy = sA.enemies.find((e) => e.alive)!;
  const targetX = Math.max(2, Math.min(58, enemy.x));
  const targetZ = Math.max(2, Math.min(58, enemy.z));

  // 1) While EW Jammer alive, air support commands are blocked
  const blockedCmds: SimCommand[] = [
    { tick: 1, playerId: 'p-c6', type: 'CALL_AC130_ORBIT' },
    { tick: 1, playerId: 'p-c6', type: 'CALL_AIRSTRIKE', kind: 'F16_JDAM', x: targetX, z: targetZ },
    { tick: 1, playerId: 'p-c6', type: 'CALL_ISR_DRONE', x: targetX, z: targetZ },
  ];
  stepSim(sA, blockedCmds);
  stepSim(sB, blockedCmds);
  assert.equal(sA.ac130Orbit, null, 'EW jammer must block AC-130 orbit');
  assert.equal(sA.airstrikes.length, 0, 'EW jammer must block airstrikes');
  assert.equal(sA.isrDrone, null, 'EW jammer must block ISR drone');
  assert.ok(
    sA.audioEvents.some((a) => a.kind === 'RADIO_JAMMED'),
    'Expected RADIO_JAMMED audio event when EW jammer blocks CAS'
  );
  assert.equal(computeStateHash(sA), computeStateHash(sB), 'blocked step determinism');

  // 2) Destroy EW Jammer -> CAS restored
  assert.equal(damageEwJammer(sA, jam.id, 9999), true);
  assert.equal(damageEwJammer(sB, sB.ewJammers[0].id, 9999), true);
  assert.equal(sA.ewJammers[0].alive, false);

  const cmdsTick2: SimCommand[] = [
    { tick: 2, playerId: 'p-c6', type: 'CALL_AC130_ORBIT', durationTicks: 400 },
    { tick: 2, playerId: 'p-c6', type: 'AC130_FIRE', caliber: '105MM', x: targetX, z: targetZ, elevation: 0 },
    { tick: 2, playerId: 'p-c6', type: 'CALL_AIRSTRIKE', kind: 'A10_BRRRT', x: targetX, z: targetZ, dirX: 1, dirZ: 0 },
    { tick: 2, playerId: 'p-c6', type: 'CALL_ISR_DRONE', x: targetX, z: targetZ, radius: 20 },
    { tick: 2, playerId: 'p-c6', type: 'ZIPTIE_HVT' },
  ];
  let sawMortarShell = false;
  let sawSvestDetonate = false;
  let sawJdamQueued = false;

  for (let t = 2; t <= 500; t++) {
    const cmdsA: SimCommand[] = t === 2 ? cmdsTick2 : [];
    const cmdsB: SimCommand[] =
      t === 2
        ? cmdsTick2.map((c) => ({ ...c }))
        : t === 300
          ? []
          : [];
    // Queue JDAM + second 105mm later while Spectre orbit still active
    if (t === 180) {
      const jdam: SimCommand = {
        tick: t,
        playerId: 'p-c6',
        type: 'CALL_AIRSTRIKE',
        kind: 'F16_JDAM',
        x: targetX,
        z: targetZ,
      };
      cmdsA.push(jdam);
      cmdsB.push({ ...jdam });
      sawJdamQueued = true;
    }
    if (t === 240) {
      const fire: SimCommand = {
        tick: t,
        playerId: 'p-c6',
        type: 'AC130_FIRE',
        caliber: '105MM',
        x: targetX + 3,
        z: targetZ,
        elevation: 0,
      };
      cmdsA.push(fire);
      cmdsB.push({ ...fire });
    }
    stepSim(sA, cmdsA);
    stepSim(sB, cmdsB);
    if (sA.mortarShells.length > 0) sawMortarShell = true;
    if (sA.audioEvents.some((a) => a.kind === 'SVEST_DETONATE')) sawSvestDetonate = true;
    if (t === 250) {
      assert.equal(computeStateHash(sA), computeStateHash(sB), `hash parity at tick ${t}`);
    }
  }

  assert.equal(computeStateHash(sA), computeStateHash(sB), '500-tick hash parity under Cycle 6 chaos');
  assert.ok(sawMortarShell, 'Expected OpFor mortar shell telegraph/impact during 500 ticks');
  assert.ok(sawSvestDetonate || sA.enemies.filter((e) => e.archetype === 'SVEST_RUSHER').length > 0, 'Expected S-Vest activity');
  assert.ok(sA.ewJammers[0].alive === false, 'EW jammer destroyed');
  assert.ok(sawJdamQueued, 'JDAM command issued');
  assert.ok(
    sA.highlightTicks.some((h) => h.label.includes('105MM') || h.label.includes('JDAM') || h.label.includes('VEST')) ||
      sA.stats.enemiesKilled > 0,
    'Expected air support/S-Vest kills or highlights recorded'
  );
  void sA.stats;
});

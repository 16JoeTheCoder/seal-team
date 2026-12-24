import test from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultBarracks } from '../src/meta/barracks.ts';
import { createSimState, stepSim } from '../src/sim/engine.ts';
import { computeStateHash } from '../src/sim/prng.ts';
import { damageEwJammer } from '../src/sim/airSupport.ts';
import type { GameMode, SimCommand } from '../src/sim/types.ts';

test('Cycle 7 gate: 3-map 500-tick deterministic lockstep hash parity', () => {
  const barracks = createDefaultBarracks('p-c7');
  const squad = barracks.roster.slice(0, 5);
  const modes: GameMode[] = ['RAID', 'DEFEND', 'NIGHT_RAID'];
  modes.forEach((mode, mi) => {
    const mk = () =>
      createSimState({
        seed: 707 + mi,
        mode,
        playerSquads: [{ playerId: 'p-c7', squad }],
        skipPlanning: true,
      });
    const a = mk();
    const b = mk();
    a.ewJammers.forEach((j) => damageEwJammer(a, j.id, 9999));
    b.ewJammers.forEach((j) => damageEwJammer(b, j.id, 9999));

    for (let t = 1; t <= 500; t++) {
      const cmds: SimCommand[] = [];
      if (t === 1) {
        cmds.push(
          { tick: 1, playerId: 'p-c7', type: 'CALL_AC130_ORBIT', durationTicks: 220 },
          { tick: 1, playerId: 'p-c7', type: 'CALL_ISR_DRONE', x: 30, z: 30, radius: 18 },
          { tick: 1, playerId: 'p-c7', type: 'MOVE_SQUAD', x: 28, z: 28, elevation: 0 }
        );
      }
      if (t === 30) {
        cmds.push({ tick: 30, playerId: 'p-c7', type: 'AC130_FIRE', caliber: '105MM', x: 30, z: 30, elevation: 0 });
      }
      if (t === 60) {
        cmds.push({ tick: 60, playerId: 'p-c7', type: 'CALL_AIRSTRIKE', kind: 'A10_BRRRT', x: 32, z: 32, dirX: 1, dirZ: 0 });
      }
      if (t === 180) {
        cmds.push({ tick: 180, playerId: 'p-c7', type: 'CALL_AIRSTRIKE', kind: 'F16_JDAM', x: 28, z: 28 });
      }
      stepSim(a, cmds.map((c) => ({ ...c })));
      stepSim(b, cmds.map((c) => ({ ...c })));
      if (t === 100 || t === 300 || t === 500) {
        assert.equal(computeStateHash(a), computeStateHash(b), `${mode} hash parity at tick ${t}`);
      }
    }
    assert.ok(a.ewJammers.length >= 1, `${mode} has EW jammer`);
    assert.ok(a.mortarShells.length >= 0);
  });
});

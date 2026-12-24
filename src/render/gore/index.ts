import * as THREE from 'three';
import type { GoreEvent, GoreMode, SimState } from '../../sim/types';
import { createArterialSpray } from './arterialSpray';
import { createBloodDecals } from './bloodDecals';
import { createGibsAndTrails } from './gibsAndTrails';
import type { GoreMasterAPI, GoreMasterStats } from './types';

export * from './types';
export { createArterialSpray } from './arterialSpray';
export { createBloodDecals } from './bloodDecals';
export { createGibsAndTrails } from './gibsAndTrails';
export { createOccludedFoley } from '../../audio/occludedFoley';

/** Composes the Cycle-6 18+ gore systems (sprays, 3500 decal pools, 500 gibs/trails). */
export function createGoreMaster(): GoreMasterAPI {
  const group = new THREE.Group();
  group.name = 'gore-master';

  const arterial = createArterialSpray();
  const decals = createBloodDecals();
  const gibs = createGibsAndTrails();
  group.add(arterial.group, decals.group, gibs.group);

  let mode: GoreMode = 'BRUTAL';
  let sprayEvents = 0;
  let activeParticles = 0;
  const lastOpPos = new Map<string, { x: number; z: number; elevation: number }>();
  const bootTimer = new Map<string, number>();
  const lastSmear = new Map<string, { x: number; z: number }>();

  const consumeEvents = (events: GoreEvent[], state?: SimState): void => {
    const reduced = mode === 'REDUCED';
    for (const ev of events) {
      // Arterial spray / mist / cough / tracer ribbons
      if (
        ev.kind === 'ARTERIAL_SPRAY' ||
        ev.kind === 'CRANIAL_MIST' ||
        ev.kind === 'COUGH_BLOOD' ||
        ev.kind === 'DISMEMBERMENT' ||
        ev.kind === 'CRUSH_GORE' ||
        ev.kind === 'WALL_SPLATTER'
      ) {
        arterial.emit(ev);
        sprayEvents++;
        activeParticles++;
      }

      // Persistent blood pools, wall splatters, drag smears, craters/scorch
      if (ev.kind === 'BLOOD_POOL' && !reduced) {
        decals.emit(ev);
      } else if (
        ev.kind === 'WALL_SPLATTER' ||
        ev.kind === 'DRAG_SMEAR' ||
        ev.kind === 'BLAST_CHAR' ||
        ev.kind === 'CRUSH_GORE' ||
        ev.kind === 'BULLET_HOLE' ||
        (ev.kind === 'BLOOD_POOL' && false)
      ) {
        decals.emit(ev);
      }
      if (ev.kind === 'ARTERIAL_SPRAY' || ev.kind === 'CRANIAL_MIST') {
        // Fresh bleeders also leave a small pool after a beat (sim emits pools too; avoid double by skipping)
      }

      // Gibs, corpses, debris, bootprints, drag smears
      if (
        ev.kind === 'DISMEMBERMENT' ||
        ev.kind === 'CORPSE_DROP' ||
        ev.kind === 'CRUSH_GORE' ||
        ev.kind === 'DEBRIS_BURST'
      ) {
        if (!reduced || ev.kind !== 'DISMEMBERMENT') gibs.emit(ev);
      }
      if (ev.kind === 'BLOOD_POOL' && state) {
        // stagger bootprint-able fresh pools are tracked implicitly by operator stepping
      }
    }
  };

  const update = (dt: number, state?: SimState): void => {
    arterial.update(dt);
    decals.update(dt);
    gibs.update(dt, state);
    if (!state) return;

    // Track operator footsteps for bloody bootprints + medic drag smears
    for (const op of state.operators) {
      if (op.healthState === 'KIA') {
        lastOpPos.delete(op.id);
        continue;
      }
      const prev = lastOpPos.get(op.id);
      if (!prev) {
        lastOpPos.set(op.id, { x: op.x, z: op.z, elevation: op.elevation });
        continue;
      }
      const moved = Math.hypot(op.x - prev.x, op.z - prev.z);
      if (moved > 0.18) {
        const timer = (bootTimer.get(op.id) ?? 0) + dt;
        if (timer >= 0.28) {
          bootTimer.set(op.id, 0);
          gibs.addBootprint(
            op.x - (op.x - prev.x) * 0.2,
            op.z - (op.z - prev.z) * 0.2,
            op.yaw,
            op.elevation === 1 ? 3.25 : 0.045
          );
        } else {
          bootTimer.set(op.id, timer);
        }
        lastOpPos.set(op.id, { x: op.x, z: op.z, elevation: op.elevation });
      }

      // Continuous Medic drag smears
      if (op.draggingOpId) {
        const dragged = state.operators.find((o) => o.id === op.draggingOpId);
        if (dragged) {
          const prevSmear = lastSmear.get(dragged.id);
          if (!prevSmear) {
            lastSmear.set(dragged.id, { x: dragged.x, z: dragged.z });
          } else if (Math.hypot(dragged.x - prevSmear.x, dragged.z - prevSmear.z) > 0.35) {
            gibs.addDragSmear(
              prevSmear.x,
              prevSmear.z,
              dragged.x,
              dragged.z,
              0.55,
              dragged.elevation === 1 ? 3.245 : 0.04
            );
            lastSmear.set(dragged.id, { x: dragged.x, z: dragged.z });
          }
        }
      }
    }
  };

  const reset = (): void => {
    arterial.reset();
    decals.reset();
    gibs.reset();
    lastOpPos.clear();
    bootTimer.clear();
    lastSmear.clear();
    sprayEvents = 0;
    activeParticles = 0;
  };

  const getStats = (): GoreMasterStats => ({
    pools: decals.getPoolCount(),
    sprays: sprayEvents,
    gibs: gibs.getGibCount(),
    bootprints: gibs.getBootprintCount(),
    activeParticles,
  });

  const dispose = (): void => {
    arterial.dispose();
    decals.dispose();
    gibs.dispose();
  };

  return {
    group,
    arterial,
    decals,
    gibs,
    consumeEvents,
    update,
    reset,
    setMode: (m: GoreMode) => {
      mode = m;
    },
    getStats,
    dispose,
  };
}

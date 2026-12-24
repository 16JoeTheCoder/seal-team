import {
  ROOF_HEIGHT,
  SMOKE_RADIUS,
  SUPPRESSION_PINNED_THRESHOLD,
  TILE_SIZE,
  WEAPONS,
} from './config.ts';
import { isTileWalkable, tileToWorld, worldToTile } from './maps.ts';
import { findPath, hasLineOfSight, isPositionInCover } from './nav.ts';
import { rngFloat, rngInt } from './prng.ts';
import type { Elevation, SimEnemy, SimOperator, SimState } from './types.ts';

export interface AIActions {
  fireOperatorWeapon: (
    state: SimState,
    op: SimOperator,
    targetX: number,
    targetY: number,
    targetZ: number
  ) => void;
  fireEnemyWeapon: (
    state: SimState,
    enemy: SimEnemy,
    targetX: number,
    targetY: number,
    targetZ: number
  ) => void;
  deploySmoke: (
    state: SimState,
    op: SimOperator,
    x: number,
    z: number,
    elevation: Elevation
  ) => void;
  emitRadio: (
    state: SimState,
    speaker: string,
    text: string,
    urgency: 'INFO' | 'WARN' | 'CRITICAL'
  ) => void;
}

function angleDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return Math.abs(d);
}

function findNearestCoverPos(
  state: SimState,
  x: number,
  z: number,
  elevation: Elevation
): { x: number; z: number } | null {
  const { tx, tz } = worldToTile(x, z);
  let best: { x: number; z: number; dist: number } | null = null;
  for (let dz = -3; dz <= 3; dz++) {
    for (let dx = -3; dx <= 3; dx++) {
      const nx = tx + dx;
      const nz = tz + dz;
      if (!isTileWalkable(state.map, nx, nz, elevation, false)) continue;
      const w = tileToWorld(nx, nz);
      if (isPositionInCover(state.map, w.x, w.z, elevation)) {
        const dist = Math.hypot(w.x - x, w.z - z);
        if (dist > 0.6 && (!best || dist < best.dist)) {
          best = { x: w.x, z: w.z, dist };
        }
      }
    }
  }
  return best ? { x: best.x, z: best.z } : null;
}

// ============================================================================
// Squad Utility AI
// ============================================================================

export function updateSquadAI(state: SimState, actions: AIActions): void {
  if (state.phase !== 'LIVE' && state.phase !== 'EXTRACTING') return;

  for (const op of state.operators) {
    if (op.healthState === 'KIA' || op.healthState === 'DOWNED') continue;
    if (op.flashBlindTicks > 0) continue;

    // 1. MEDIC autonomous smoke + rescue + tourniquet on DOWNED allies
    if (op.role === 'MEDIC' && !op.draggingOpId && op.path.length === 0) {
      const downedAlly = state.operators.find(
        (a) =>
          a.id !== op.id &&
          a.healthState === 'DOWNED' &&
          !a.stabilized &&
          (!a.draggedByOpId || a.draggedByOpId === op.id)
      );
      if (downedAlly) {
        const dist = Math.hypot(downedAlly.x - op.x, downedAlly.z - op.z);
        // Pop smoke on downed ally if not already smoked
        const alreadySmoked = state.smokes.some(
          (s) => Math.hypot(s.x - downedAlly.x, s.z - downedAlly.z) < SMOKE_RADIUS
        );
        if (!alreadySmoked && op.smokesLeft > 0 && dist < 16) {
          actions.deploySmoke(state, op, downedAlly.x, downedAlly.z, downedAlly.elevation);
          actions.emitRadio(
            state,
            op.callsign,
            `Popping smoke on ${downedAlly.callsign} — moving to stabilize!`,
            'WARN'
          );
        }
        if (dist > 1.7) {
          const p = findPath(
            state.map,
            { x: op.x, z: op.z, elevation: op.elevation },
            { x: downedAlly.x, z: downedAlly.z, elevation: downedAlly.elevation }
          );
          if (p.length > 0) {
            op.path = p;
            op.pendingOrder = {
              kind: 'DRAG',
              x: downedAlly.x,
              z: downedAlly.z,
              elevation: downedAlly.elevation,
              targetOpId: downedAlly.id,
            };
          }
        } else {
          // Grab & drag to nearest cover
          op.draggingOpId = downedAlly.id;
          downedAlly.draggedByOpId = op.id;
          const cov = findNearestCoverPos(state, downedAlly.x, downedAlly.z, downedAlly.elevation);
          if (cov) {
            op.path = findPath(
              state.map,
              { x: op.x, z: op.z, elevation: op.elevation },
              { x: cov.x, z: cov.z, elevation: op.elevation }
            );
          }
        }
      }
    }

    // 2. Snap to nearby cover when PINNED and not actively dragging/moving
    if (
      op.suppression >= SUPPRESSION_PINNED_THRESHOLD &&
      !op.inCover &&
      !op.draggingOpId &&
      op.path.length === 0 &&
      !op.overwatchActive &&
      state.tick % 10 === 0
    ) {
      const cov = findNearestCoverPos(state, op.x, op.z, op.elevation);
      if (cov) {
        op.path = findPath(
          state.map,
          { x: op.x, z: op.z, elevation: op.elevation },
          { x: cov.x, z: cov.z, elevation: op.elevation }
        );
      }
    }

    // 3. Disconnected co-op player AI takeover: gently advance toward objective
    if (op.aiManaged && op.path.length === 0 && state.tick % 40 === 0) {
      const target =
        state.mode === 'RAID'
          ? state.enemies.find((e) => e.alive && e.isHvt) ?? state.map.extractZone
          : state.mode === 'NIGHT_RAID' && state.map.intelPos && !state.map.intelPos.secured
            ? state.map.intelPos
            : state.map.extractZone;
      const dist = Math.hypot(target.x - op.x, target.z - op.z);
      if (dist > 6) {
        op.path = findPath(
          state.map,
          { x: op.x, z: op.z, elevation: op.elevation },
          { x: target.x, z: target.z, elevation: 0 }
        );
      }
    }

    // 4. Active Suppress-Zone Order
    if (op.suppressTarget && op.suppressTarget.ticksLeft > 0) {
      op.suppressTarget.ticksLeft--;
      const ty = op.suppressTarget.elevation === 1 ? ROOF_HEIGHT + 1.1 : 1.1;
      op.yaw = Math.atan2(op.suppressTarget.x - op.x, op.suppressTarget.z - op.z);
      if (op.fireCooldownTicks <= 0 && op.reloadTicksLeft <= 0 && op.ammoInMag > 0) {
        actions.fireOperatorWeapon(
          state,
          op,
          op.suppressTarget.x + (rngFloat(state) - 0.5) * 2.2,
          ty,
          op.suppressTarget.z + (rngFloat(state) - 0.5) * 2.2
        );
      }
      if (op.suppressTarget.ticksLeft <= 0) {
        op.suppressTarget = null;
      }
      continue;
    }

    // 5. Auto-Engage Visible Enemies within Weapon Envelope
    if (op.draggingOpId) continue; // hands full dragging ally
    const spec = WEAPONS[op.weaponId];
    const effectiveRange = op.overwatchActive ? spec.range * 1.2 : spec.range;
    let bestEnemy: SimEnemy | null = null;
    let bestScore = -1e9;

    for (const en of state.enemies) {
      if (!en.alive) continue;
      const dist = Math.hypot(en.x - op.x, en.z - op.z);
      if (dist > effectiveRange) continue;

      if (
        !hasLineOfSight(
          state.map,
          { x: op.x, z: op.z, elevation: op.elevation },
          { x: en.x, z: en.z, elevation: en.elevation },
          state.smokes,
          state.interactables
        )
      ) {
        continue;
      }

      const yawTo = Math.atan2(en.x - op.x, en.z - op.z);
      let score = 40 - dist;
      if (en.archetype === 'RPG_FLANKER') score += 25;
      if (en.archetype === 'SHOTGUN_RUSHER' && dist < 10) score += 22;
      if (en.isHvt) score += 18;
      if (op.aimSectorYaw !== null) {
        const diff = angleDiff(yawTo, op.aimSectorYaw);
        if (diff < 0.75) score += 20;
        else score -= 12;
      }
      if (op.overwatchActive && op.elevation === 1) score += 10;

      if (score > bestScore) {
        bestScore = score;
        bestEnemy = en;
      }
    }

    if (bestEnemy) {
      op.yaw = Math.atan2(bestEnemy.x - op.x, bestEnemy.z - op.z);
      if (op.fireCooldownTicks <= 0 && op.reloadTicksLeft <= 0 && op.ammoInMag > 0) {
        // Suppressed/pinned operators shoot slower and less frequently
        const pinnedSkip =
          op.suppression >= SUPPRESSION_PINNED_THRESHOLD && rngFloat(state) < 0.55;
        if (!pinnedSkip) {
          const ty = bestEnemy.elevation === 1 ? ROOF_HEIGHT + 1.05 : 1.05;
          actions.fireOperatorWeapon(state, op, bestEnemy.x, ty, bestEnemy.z);
        }
      }
    } else if (op.aimSectorYaw !== null && op.path.length === 0) {
      op.yaw = op.aimSectorYaw;
    }
  }
}

// ============================================================================
// Enemy Tactical AI
// ============================================================================

export function updateEnemyAI(state: SimState, actions: AIActions): void {
  if (state.phase !== 'LIVE' && state.phase !== 'EXTRACTING') return;

  const livingOps = state.operators.filter(
    (o) => o.healthState !== 'KIA' && o.healthState !== 'DOWNED'
  );
  if (livingOps.length === 0) return;

  for (const en of state.enemies) {
    if (!en.alive) continue;
    if (en.flashBlindTicks > 0) {
      en.flashBlindTicks--;
      continue;
    }
    if (en.heardTicksLeft > 0) en.heardTicksLeft--;
    if (en.repathCooldown > 0) en.repathCooldown--;

    const spec = WEAPONS[en.weaponId];

    // Check acoustic rings to alert patrolling insurgents
    for (const ring of state.acousticRings) {
      if (ring.fromEnemy) continue;
      const d = Math.hypot(ring.x - en.x, ring.z - en.z);
      if (d <= ring.radius) {
        if (en.alertState === 'PATROL') {
          en.alertState = 'INVESTIGATE';
        }
        en.lastKnownTargetPos = { x: ring.x, z: ring.z, elevation: 0 };
      }
    }

    // Acquire best visible operator
    let targetOp: SimOperator | null = null;
    let bestPriority = -1e9;
    const visionRange =
      state.mode === 'NIGHT_RAID' ? Math.min(spec.range, 16) : Math.max(spec.range, 20);

    for (const op of livingOps) {
      const dist = Math.hypot(op.x - en.x, op.z - en.z);
      if (dist > visionRange) continue;
      if (
        !hasLineOfSight(
          state.map,
          { x: en.x, z: en.z, elevation: en.elevation },
          { x: op.x, z: op.z, elevation: op.elevation },
          state.smokes,
          state.interactables
        )
      ) {
        continue;
      }

      let priority = 35 - dist;
      // RPG prioritizes clustered or rooftop operators
      if (en.archetype === 'RPG_FLANKER') {
        if (op.elevation === 1) priority += 20;
        const nearbyAllies = livingOps.filter(
          (other) => other.id !== op.id && Math.hypot(other.x - op.x, other.z - op.z) < 4.5
        ).length;
        priority += nearbyAllies * 14;
      }
      // RPK loves suppressing pinned targets
      if (en.archetype === 'RPK_GUNNER' && op.suppression > 30) {
        priority += 14;
      }
      if (priority > bestPriority) {
        bestPriority = priority;
        targetOp = op;
      }
    }

    if (targetOp) {
      en.alertState = en.archetype === 'RPK_GUNNER' ? 'SUPPRESSING' : 'COMBAT';
      en.lastKnownTargetPos = {
        x: targetOp.x,
        z: targetOp.z,
        elevation: targetOp.elevation,
      };
      en.yaw = Math.atan2(targetOp.x - en.x, targetOp.z - en.z);

      const dist = Math.hypot(targetOp.x - en.x, targetOp.z - en.z);

      // Shotgun rushers aggressively close distance
      if (en.archetype === 'SHOTGUN_RUSHER' && dist > 6.0 && en.repathCooldown <= 0) {
        en.path = findPath(
          state.map,
          { x: en.x, z: en.z, elevation: en.elevation },
          { x: targetOp.x, z: targetOp.z, elevation: targetOp.elevation }
        );
        en.repathCooldown = 25;
      } else if (en.archetype !== 'SHOTGUN_RUSHER' && dist <= spec.range * 0.85) {
        // Hold firing position when in effective range
        en.path = [];
      }

      // Counter-Sniper lens glint telegraphing before firing
      if (en.archetype === 'COUNTER_SNIPER') {
        en.lensGlintTicks = 12;
      }

      // Dark-sector reaction slowdown (45% slower enemy fire in blacked-out night/breaker zones)
      const sectorDark =
        state.mode === 'NIGHT_RAID' &&
        !state.flares.length &&
        !state.map.lights.some(
          (l) => l.alive !== false && Math.hypot(l.x - en.x, l.z - en.z) <= l.distance
        );

      // Fire weapon when within range & not overly suppressed
      if (
        dist <= spec.range &&
        en.fireCooldownTicks <= 0 &&
        en.reloadTicksLeft <= 0 &&
        en.ammoInMag > 0
      ) {
        const suppressedMiss = en.suppression >= 65 && rngFloat(state) < 0.6;
        const darkDelay = sectorDark && rngFloat(state) < 0.45;
        if (!suppressedMiss && !darkDelay) {
          const ty = targetOp.elevation === 1 ? ROOF_HEIGHT + 1.05 : 1.05;
          actions.fireEnemyWeapon(state, en, targetOp.x, ty, targetOp.z);
        }
      }
      continue;
    }

    // No direct target visible: advance in DEFEND mode, investigate alerts, or patrol
    if (state.mode === 'DEFEND' && en.path.length === 0 && en.repathCooldown <= 0) {
      // Assault nearest living operator or central annex courtyard
      const nearestOp = livingOps.reduce((best, o) =>
        Math.hypot(o.x - en.x, o.z - en.z) < Math.hypot(best.x - en.x, best.z - en.z) ? o : best
      );
      en.path = findPath(
        state.map,
        { x: en.x, z: en.z, elevation: en.elevation },
        { x: nearestOp.x, z: nearestOp.z, elevation: 0 },
        false
      );
      en.repathCooldown = 35 + rngInt(state, 0, 20);
      continue;
    }

    if (
      (en.alertState === 'INVESTIGATE' || en.alertState === 'COMBAT') &&
      en.lastKnownTargetPos &&
      en.path.length === 0 &&
      en.repathCooldown <= 0 &&
      !en.isHvt &&
      en.elevation === 0
    ) {
      const dist = Math.hypot(en.lastKnownTargetPos.x - en.x, en.lastKnownTargetPos.z - en.z);
      if (dist > 3.5) {
        en.path = findPath(
          state.map,
          { x: en.x, z: en.z, elevation: en.elevation },
          { x: en.lastKnownTargetPos.x, z: en.lastKnownTargetPos.z, elevation: 0 }
        );
        en.repathCooldown = 45;
      } else {
        en.alertState = 'PATROL';
      }
      continue;
    }

    // Patrol movement
    if (en.patrolPoints.length > 1 && en.path.length === 0 && en.repathCooldown <= 0) {
      en.patrolIndex = (en.patrolIndex + 1) % en.patrolPoints.length;
      const wp = en.patrolPoints[en.patrolIndex];
      en.path = findPath(
        state.map,
        { x: en.x, z: en.z, elevation: en.elevation },
        { x: wp.x, z: wp.z, elevation: wp.elevation }
      );
      en.repathCooldown = 30;
    }
  }
}

// Re-export TILE_SIZE reference cleanly to avoid unused warning if needed
export const _AI_TILE_REF = TILE_SIZE;

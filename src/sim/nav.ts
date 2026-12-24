import { MAP_SIZE, TILE_SIZE } from './config.ts';
import {
  getDoorAtTile,
  getTile,
  isTileWalkable,
  isWallIntact,
  tileToWorld,
  worldToTile,
} from './maps.ts';
import type { Elevation, Interactable, MapState, SmokeCloud, Waypoint } from './types.ts';

// ============================================================================
// Multi-Elevation A* Pathfinding (Across Deployable Ladder Portals 0 <-> 1)
// ============================================================================

interface NodeKey {
  tx: number;
  tz: number;
  el: Elevation;
}

function encodeNode(tx: number, tz: number, el: Elevation): number {
  return (el << 12) | (tz << 6) | tx;
}

function decodeNode(code: number): NodeKey {
  return {
    tx: code & 63,
    tz: (code >>> 6) & 63,
    el: ((code >>> 12) & 1) as Elevation,
  };
}

function heuristic(
  ax: number,
  az: number,
  ael: Elevation,
  bx: number,
  bz: number,
  bel: Elevation
): number {
  const dx = Math.abs(ax - bx);
  const dz = Math.abs(az - bz);
  return Math.max(dx, dz) + 0.414 * Math.min(dx, dz) + (ael !== bel ? 3.5 : 0);
}

const DIRS: readonly [number, number, number][] = [
  [1, 0, 1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, 1],
  [1, 1, 1.414],
  [-1, 1, 1.414],
  [1, -1, 1.414],
  [-1, -1, 1.414],
];

export function findNearestWalkableTile(
  map: MapState,
  tx: number,
  tz: number,
  el: Elevation,
  interactables?: Interactable[]
): { tx: number; tz: number } {
  if (isTileWalkable(map, tx, tz, el, false, interactables)) return { tx, tz };
  for (let r = 1; r <= 4; r++) {
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.abs(dx) !== r && Math.abs(dz) !== r) continue;
        const nx = tx + dx;
        const nz = tz + dz;
        if (isTileWalkable(map, nx, nz, el, false, interactables)) {
          return { tx: nx, tz: nz };
        }
      }
    }
  }
  return { tx, tz };
}

export function findPath(
  map: MapState,
  from: { x: number; z: number; elevation: Elevation },
  to: { x: number; z: number; elevation: Elevation },
  allowClosedDoor = false,
  interactables?: Interactable[]
): Waypoint[] {
  const startTile = worldToTile(from.x, from.z);
  const rawGoal = worldToTile(to.x, to.z);
  const goalTile = allowClosedDoor
    ? rawGoal
    : findNearestWalkableTile(map, rawGoal.tx, rawGoal.tz, to.elevation, interactables);

  const startCode = encodeNode(startTile.tx, startTile.tz, from.elevation);
  const goalCode = encodeNode(goalTile.tx, goalTile.tz, to.elevation);
  if (startCode === goalCode) {
    return [{ x: to.x, z: to.z, elevation: to.elevation }];
  }

  const open: number[] = [startCode];
  const openSet = new Set<number>([startCode]);
  const closed = new Set<number>();
  const cameFrom = new Map<number, number>();
  const gScore = new Map<number, number>([[startCode, 0]]);
  const fScore = new Map<number, number>([
    [
      startCode,
      heuristic(
        startTile.tx,
        startTile.tz,
        from.elevation,
        goalTile.tx,
        goalTile.tz,
        to.elevation
      ),
    ],
  ]);

  let iterations = 0;
  const MAX_ITERS = 700;

  while (open.length > 0 && iterations++ < MAX_ITERS) {
    let bestIdx = 0;
    let bestF = fScore.get(open[0]) ?? 1e9;
    for (let i = 1; i < open.length; i++) {
      const f = fScore.get(open[i]) ?? 1e9;
      if (f < bestF || (f === bestF && open[i] < open[bestIdx])) {
        bestF = f;
        bestIdx = i;
      }
    }

    const current = open[bestIdx];
    if (current === goalCode) {
      return reconstructPath(cameFrom, current, to);
    }

    open.splice(bestIdx, 1);
    openSet.delete(current);
    closed.add(current);

    const cur = decodeNode(current);
    const curG = gScore.get(current) ?? 1e9;

    for (const [dx, dz, stepCost] of DIRS) {
      const nx = cur.tx + dx;
      const nz = cur.tz + dz;
      if (!isTileWalkable(map, nx, nz, cur.el, allowClosedDoor, interactables)) continue;
      if (dx !== 0 && dz !== 0) {
        if (
          !isTileWalkable(map, cur.tx + dx, cur.tz, cur.el, allowClosedDoor, interactables) ||
          !isTileWalkable(map, cur.tx, cur.tz + dz, cur.el, allowClosedDoor, interactables)
        ) {
          continue;
        }
      }
      const nCode = encodeNode(nx, nz, cur.el);
      if (closed.has(nCode)) continue;
      const tentativeG = curG + stepCost;
      if (tentativeG < (gScore.get(nCode) ?? 1e9)) {
        cameFrom.set(nCode, current);
        gScore.set(nCode, tentativeG);
        fScore.set(
          nCode,
          tentativeG + heuristic(nx, nz, cur.el, goalTile.tx, goalTile.tz, to.elevation)
        );
        if (!openSet.has(nCode)) {
          open.push(nCode);
          openSet.add(nCode);
        }
      }
    }

    // Ladder elevation portals (0 <-> 1) — blocked if kicked/retracted!
    for (const lad of map.ladders) {
      if (lad.retracted) continue;
      let targetCode = -1;
      if (cur.el === 0 && cur.tx === lad.tx && cur.tz === lad.tz) {
        targetCode = encodeNode(lad.roofTx, lad.roofTz, 1);
      } else if (cur.el === 1 && cur.tx === lad.roofTx && cur.tz === lad.roofTz) {
        targetCode = encodeNode(lad.tx, lad.tz, 0);
      }
      if (targetCode !== -1 && !closed.has(targetCode)) {
        const tentativeG = curG + 2.2;
        if (tentativeG < (gScore.get(targetCode) ?? 1e9)) {
          cameFrom.set(targetCode, current);
          gScore.set(targetCode, tentativeG);
          const tn = decodeNode(targetCode);
          fScore.set(
            targetCode,
            tentativeG +
              heuristic(tn.tx, tn.tz, tn.el, goalTile.tx, goalTile.tz, to.elevation)
          );
          if (!openSet.has(targetCode)) {
            open.push(targetCode);
            openSet.add(targetCode);
          }
        }
      }
    }
  }

  return [];
}

function reconstructPath(
  cameFrom: Map<number, number>,
  goalCode: number,
  exactGoal: { x: number; z: number; elevation: Elevation }
): Waypoint[] {
  const rev: NodeKey[] = [];
  let cur: number | undefined = goalCode;
  while (cur !== undefined) {
    rev.push(decodeNode(cur));
    cur = cameFrom.get(cur);
  }
  rev.reverse();
  if (rev.length <= 1) return [];

  const waypoints: Waypoint[] = [];
  for (let i = 1; i < rev.length; i++) {
    const n = rev[i];
    const isLast = i === rev.length - 1;
    if (isLast && n.el === exactGoal.elevation) {
      waypoints.push({ x: exactGoal.x, z: exactGoal.z, elevation: n.el });
    } else {
      const w = tileToWorld(n.tx, n.tz);
      waypoints.push({ x: w.x, z: w.z, elevation: n.el });
    }
  }
  return waypoints;
}

// ============================================================================
// Fast 2D DDA Raycast Line-of-Sight (Rubble, Shutters, Peeked Doors & Smoke)
// ============================================================================

export function rayIntersectsCircle(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  r: number
): boolean {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-6) {
    const ex = ax - cx;
    const ez = az - cz;
    return ex * ex + ez * ez <= r * r;
  }
  let t = ((cx - ax) * dx + (cz - az) * dz) / lenSq;
  t = Math.max(0, Math.min(1, t));
  const px = ax + t * dx;
  const pz = az + t * dz;
  const ex = px - cx;
  const ez = pz - cz;
  return ex * ex + ez * ez <= r * r;
}

export interface RaycastHit {
  blocked: boolean;
  hitX: number;
  hitZ: number;
  hitWallNormal?: { x: number; z: number };
  blockedBySmoke?: boolean;
  blockedByDoorId?: string;
}

export function raycastLOS(
  map: MapState,
  from: { x: number; z: number; elevation: Elevation },
  to: { x: number; z: number; elevation: Elevation },
  smokes: SmokeCloud[],
  checkSmoke = true,
  interactables?: Interactable[]
): RaycastHit {
  if (checkSmoke) {
    for (const s of smokes) {
      if (s.ticksLeft <= 0) continue;
      if (rayIntersectsCircle(from.x, from.z, to.x, to.z, s.x, s.z, s.radius * 0.85)) {
        return { blocked: true, hitX: s.x, hitZ: s.z, blockedBySmoke: true };
      }
    }
  }

  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const dist = Math.hypot(dx, dz);
  if (dist < 0.05) {
    return { blocked: false, hitX: to.x, hitZ: to.z };
  }

  const elevated = from.elevation === 1 || to.elevation === 1;
  const bothElevated = from.elevation === 1 && to.elevation === 1;

  let x = from.x / TILE_SIZE;
  let z = from.z / TILE_SIZE;
  const gx = to.x / TILE_SIZE;
  const gz = to.z / TILE_SIZE;

  let tx = Math.floor(x);
  let tz = Math.floor(z);
  const endTx = Math.floor(gx);
  const endTz = Math.floor(gz);

  const dirX = gx - x;
  const dirZ = gz - z;
  const stepX = dirX > 0 ? 1 : -1;
  const stepZ = dirZ > 0 ? 1 : -1;

  const tDeltaX = dirX !== 0 ? Math.abs(1 / dirX) : 1e9;
  const tDeltaZ = dirZ !== 0 ? Math.abs(1 / dirZ) : 1e9;

  let tMaxX = dirX !== 0 ? (stepX > 0 ? tx + 1 - x : x - tx) * tDeltaX : 1e9;
  let tMaxZ = dirZ !== 0 ? (stepZ > 0 ? tz + 1 - z : z - tz) * tDeltaZ : 1e9;

  const maxSteps = MAP_SIZE * 3;
  let lastNormalX = 0;
  let lastNormalZ = 0;

  for (let step = 0; step < maxSteps; step++) {
    if (tx === endTx && tz === endTz) break;

    let tCurr: number;
    if (tMaxX < tMaxZ) {
      tCurr = tMaxX;
      tMaxX += tDeltaX;
      tx += stepX;
      lastNormalX = -stepX;
      lastNormalZ = 0;
    } else {
      tCurr = tMaxZ;
      tMaxZ += tDeltaZ;
      tz += stepZ;
      lastNormalX = 0;
      lastNormalZ = -stepZ;
    }

    if (tCurr > 1.0) break;
    if (tx === endTx && tz === endTz) break;

    const wallBlocked = isWallIntact(map, tx, tz);
    const rTile = getTile(map, tx, tz, 1);

    if (bothElevated) continue;

    // Closed shutter gate blocks ground LOS
    if (!bothElevated && interactables) {
      const shutter = interactables.find(
        (it) =>
          it.kind === 'SHUTTER_GATE' &&
          !it.destroyed &&
          it.active &&
          it.tx === tx &&
          it.tz === tz
      );
      if (shutter) {
        return {
          blocked: true,
          hitX: from.x + dx * tCurr,
          hitZ: from.z + dz * tCurr,
          hitWallNormal: { x: lastNormalX, z: lastNormalZ },
        };
      }
    }

    const door = getDoorAtTile(map.doors, tx, tz);
    let doorBlocks = false;
    if (door) {
      if (door.state === 'CLOSED') {
        doorBlocks = true;
      } else if (door.state === 'PEEKED') {
        // Peeked door permits narrow ~20-degree straight sightline sliver only
        const normDx = Math.abs(dx / dist);
        const normDz = Math.abs(dz / dist);
        const aligned = door.orientation === 'NS' ? normDz > 0.92 : normDx > 0.92;
        if (!aligned) doorBlocks = true;
      }
    }

    if (elevated) {
      const onStartRoof =
        from.elevation === 1 &&
        Math.abs(tx - Math.floor(from.x / TILE_SIZE)) <= 1 &&
        Math.abs(tz - Math.floor(from.z / TILE_SIZE)) <= 1 &&
        rTile === 'ROOF_PARAPET';
      const onEndRoof =
        to.elevation === 1 &&
        Math.abs(tx - endTx) <= 1 &&
        Math.abs(tz - endTz) <= 1 &&
        rTile === 'ROOF_PARAPET';

      if (wallBlocked && !onStartRoof && !onEndRoof) {
        return {
          blocked: true,
          hitX: from.x + dx * tCurr,
          hitZ: from.z + dz * tCurr,
          hitWallNormal: { x: lastNormalX, z: lastNormalZ },
        };
      }
      if (doorBlocks && door) {
        return {
          blocked: true,
          hitX: from.x + dx * tCurr,
          hitZ: from.z + dz * tCurr,
          hitWallNormal: { x: lastNormalX, z: lastNormalZ },
          blockedByDoorId: door.id,
        };
      }
    } else {
      if (wallBlocked) {
        return {
          blocked: true,
          hitX: from.x + dx * tCurr,
          hitZ: from.z + dz * tCurr,
          hitWallNormal: { x: lastNormalX, z: lastNormalZ },
        };
      }
      if (doorBlocks && door) {
        return {
          blocked: true,
          hitX: from.x + dx * tCurr,
          hitZ: from.z + dz * tCurr,
          hitWallNormal: { x: lastNormalX, z: lastNormalZ },
          blockedByDoorId: door.id,
        };
      }
    }
  }

  return { blocked: false, hitX: to.x, hitZ: to.z };
}

export function hasLineOfSight(
  map: MapState,
  from: { x: number; z: number; elevation: Elevation },
  to: { x: number; z: number; elevation: Elevation },
  smokes: SmokeCloud[],
  interactables?: Interactable[]
): boolean {
  return !raycastLOS(map, from, to, smokes, true, interactables).blocked;
}

// ============================================================================
// Cover Protection Multiplier (Multi-Stage Cover Degradation)
// ============================================================================

export function getCoverProtection(
  map: MapState,
  x: number,
  z: number,
  elevation: Elevation
): number {
  let best = 0;
  const { tx, tz } = worldToTile(x, z);
  if (elevation === 1) {
    if (getTile(map, tx, tz, 1) === 'ROOF_PARAPET') best = Math.max(best, 0.45);
  } else {
    const adj = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ];
    for (const [dx, dz] of adj) {
      if (isWallIntact(map, tx + dx, tz + dz)) {
        best = Math.max(best, 0.55);
      } else if (getTile(map, tx + dx, tz + dz, 0) === 'LOW_COVER') {
        best = Math.max(best, 0.4);
      }
    }
  }

  for (const c of map.covers) {
    if (c.destroyed || c.elevation !== elevation) continue;
    const d = Math.hypot(c.x - x, c.z - z);
    if (d <= c.radius + 1.35) {
      const stageProt =
        c.stage === 'COLLAPSED' ? 0 : c.stage === 'CHIPPED' ? 0.35 : 0.7;
      best = Math.max(best, stageProt);
    }
  }

  return best;
}

export function isPositionInCover(
  map: MapState,
  x: number,
  z: number,
  elevation: Elevation
): boolean {
  return getCoverProtection(map, x, z, elevation) >= 0.3;
}

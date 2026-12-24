import { MAP_SIZE, MATERIAL_MAX_HP, ROOF_HEIGHT, TILE_SIZE } from './config.ts';
import type {
  CoverProp,
  DoorState,
  Elevation,
  EnemyArchetype,
  EnvHazard,
  GameMode,
  IedTrap,
  Interactable,
  LadderNode,
  MapLight,
  MapState,
  OpforMemory,
  TileKind,
  TileMaterial,
  Vec2,
  Waypoint,
} from './types.ts';

// ============================================================================
// Coordinate Helpers
// ============================================================================

export function tileToWorld(tx: number, tz: number): { x: number; z: number } {
  return {
    x: (tx + 0.5) * TILE_SIZE,
    z: (tz + 0.5) * TILE_SIZE,
  };
}

export function worldToTile(x: number, z: number): { tx: number; tz: number } {
  return {
    tx: Math.max(0, Math.min(MAP_SIZE - 1, Math.floor(x / TILE_SIZE))),
    tz: Math.max(0, Math.min(MAP_SIZE - 1, Math.floor(z / TILE_SIZE))),
  };
}

export function idx(tx: number, tz: number): number {
  return tz * MAP_SIZE + tx;
}

export function getTile(map: MapState, tx: number, tz: number, elevation: Elevation): TileKind {
  if (tx < 0 || tz < 0 || tx >= map.width || tz >= map.height) return 'WALL';
  return elevation === 0 ? map.ground[idx(tx, tz)] : map.roof[idx(tx, tz)];
}

export function getWallMaterial(map: MapState, tx: number, tz: number): TileMaterial {
  if (tx < 0 || tz < 0 || tx >= map.width || tz >= map.height) return 'REINFORCED';
  return map.wallMaterials[idx(tx, tz)] ?? 'REINFORCED';
}

export function isWallIntact(map: MapState, tx: number, tz: number): boolean {
  if (tx < 0 || tz < 0 || tx >= map.width || tz >= map.height) return true;
  const i = idx(tx, tz);
  return map.ground[i] === 'WALL' && !map.wallRubble[i];
}

export function getDoorAtTile(doors: DoorState[], tx: number, tz: number): DoorState | undefined {
  return doors.find((d) => d.tx === tx && d.tz === tz);
}

export function isTileWalkable(
  map: MapState,
  tx: number,
  tz: number,
  elevation: Elevation,
  allowClosedDoor = false,
  interactables?: Interactable[]
): boolean {
  if (tx < 0 || tz < 0 || tx >= map.width || tz >= map.height) return false;
  if (elevation === 0) {
    const i = idx(tx, tz);
    const t = map.ground[i];
    if (t === 'LOW_COVER') return false;
    if (t === 'WALL' && !map.wallRubble[i]) return false;
    const door = getDoorAtTile(map.doors, tx, tz);
    if (door && (door.state === 'CLOSED' || door.state === 'PEEKED') && !allowClosedDoor) {
      return false;
    }
    if (interactables) {
      for (const inter of interactables) {
        if (
          inter.kind === 'SHUTTER_GATE' &&
          !inter.destroyed &&
          inter.active &&
          inter.tx === tx &&
          inter.tz === tz
        ) {
          return false;
        }
      }
    }
    return true;
  } else {
    const t = map.roof[idx(tx, tz)];
    return t === 'ROOF_FLOOR' || t === 'ROOF_PARAPET';
  }
}

// ============================================================================
// Map Builder Primitives
// ============================================================================

export interface EnemySpawnSpec {
  archetype: EnemyArchetype;
  tx: number;
  tz: number;
  elevation: Elevation;
  isHvt?: boolean;
  patrol?: { tx: number; tz: number; elevation: Elevation }[];
}

export interface EwJammerSpec {
  id: string;
  tx: number;
  tz: number;
  elevation: Elevation;
}

export interface HostageSpec {
  id: string;
  tx: number;
  tz: number;
  elevation: Elevation;
  bound: boolean;
  hvtWounded?: boolean;
}

export interface ChemlightSpec {
  id: string;
  tx: number;
  tz: number;
  elevation: Elevation;
  color: number;
}

export interface ScenarioBlueprint {
  map: MapState;
  initialEnemies: EnemySpawnSpec[];
  waveSpawns: { tx: number; tz: number; elevation: Elevation }[];
  interactables: Interactable[];
  hazards: EnvHazard[];
  intelBriefWarning: string | null;
  technicalSpline?: Vec2[];
  ewJammers?: EwJammerSpec[];
  hostages?: HostageSpec[];
  chemlights?: ChemlightSpec[];
}

class MapBuilder {
  ground: TileKind[] = new Array(MAP_SIZE * MAP_SIZE).fill('OPEN');
  roof: TileKind[] = new Array(MAP_SIZE * MAP_SIZE).fill('OPEN');
  wallMaterials: TileMaterial[] = new Array(MAP_SIZE * MAP_SIZE).fill('MUD_BRICK');
  wallHp: number[] = new Array(MAP_SIZE * MAP_SIZE).fill(MATERIAL_MAX_HP.MUD_BRICK);
  wallRubble: boolean[] = new Array(MAP_SIZE * MAP_SIZE).fill(false);
  doors: DoorState[] = [];
  covers: CoverProp[] = [];
  ladders: LadderNode[] = [];
  lights: MapLight[] = [];
  ieds: IedTrap[] = [];
  interactables: Interactable[] = [];
  hazards: EnvHazard[] = [];
  private seq = 1;

  setWall(tx: number, tz: number, material: TileMaterial = 'MUD_BRICK'): void {
    const i = idx(tx, tz);
    this.ground[i] = 'WALL';
    this.wallMaterials[i] = material;
    this.wallHp[i] = MATERIAL_MAX_HP[material];
    this.wallRubble[i] = false;
  }

  fillGround(x0: number, z0: number, x1: number, z1: number, kind: TileKind): void {
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        if (x >= 0 && x < MAP_SIZE && z >= 0 && z < MAP_SIZE) {
          this.ground[idx(x, z)] = kind;
        }
      }
    }
  }

  wallBorder(): void {
    for (let i = 0; i < MAP_SIZE; i++) {
      this.setWall(i, 0, 'REINFORCED');
      this.setWall(i, MAP_SIZE - 1, 'REINFORCED');
      this.setWall(0, i, 'REINFORCED');
      this.setWall(MAP_SIZE - 1, i, 'REINFORCED');
    }
  }

  building(
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    opts?: { walkableRoof?: boolean; interior?: TileKind; material?: TileMaterial }
  ): void {
    const floorKind = opts?.interior ?? 'INTERIOR';
    const mat = opts?.material ?? 'MUD_BRICK';
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        const edge = x === x0 || x === x1 || z === z0 || z === z1;
        const corner = (x === x0 || x === x1) && (z === z0 || z === z1);
        if (edge) {
          // Corners are reinforced load-bearing pillars; walls between are breachable MUD_BRICK
          this.setWall(x, z, corner ? 'REINFORCED' : mat);
        } else {
          this.ground[idx(x, z)] = floorKind;
        }
        if (opts?.walkableRoof) {
          this.roof[idx(x, z)] = edge ? 'ROOF_PARAPET' : 'ROOF_FLOOR';
        }
      }
    }
  }

  solidBlock(
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    walkableRoof = true,
    material: TileMaterial = 'REINFORCED'
  ): void {
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        const edge = x === x0 || x === x1 || z === z0 || z === z1;
        this.setWall(x, z, material);
        if (walkableRoof) {
          this.roof[idx(x, z)] = edge ? 'ROOF_PARAPET' : 'ROOF_FLOOR';
        }
      }
    }
  }

  wallLine(
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    material: TileMaterial = 'MUD_BRICK'
  ): void {
    const dx = Math.sign(x1 - x0);
    const dz = Math.sign(z1 - z0);
    let x = x0;
    let z = z0;
    while (true) {
      this.setWall(x, z, material);
      if (x === x1 && z === z1) break;
      x += dx;
      z += dz;
    }
  }

  carveOpen(tx: number, tz: number, kind: TileKind = 'INTERIOR'): void {
    this.ground[idx(tx, tz)] = kind;
  }

  door(tx: number, tz: number, orientation: 'NS' | 'EW', material: 'WOOD' | 'STEEL'): void {
    this.ground[idx(tx, tz)] = 'INTERIOR';
    const maxHp = material === 'STEEL' ? 140 : 80;
    this.doors.push({
      id: `door_${this.seq++}`,
      tx,
      tz,
      orientation,
      material,
      hp: maxHp,
      maxHp,
      state: 'CLOSED',
    });
  }

  cover(
    tx: number,
    tz: number,
    kind: CoverProp['kind'],
    elevation: Elevation = 0
  ): void {
    const w = tileToWorld(tx, tz);
    const maxHp =
      kind === 'BARRIER' ? 240 : kind === 'SANDBAG' ? 110 : kind === 'CRATE' ? 75 : 65;
    this.covers.push({
      id: `cov_${this.seq++}`,
      kind,
      x: w.x,
      z: w.z,
      elevation,
      radius: 0.78,
      hp: maxHp,
      maxHp,
      destroyed: false,
      stage: 'INTACT',
    });
  }

  ladder(tx: number, tz: number, roofTx: number, roofTz: number): void {
    const w = tileToWorld(tx, tz);
    const rw = tileToWorld(roofTx, roofTz);
    if (this.roof[idx(roofTx, roofTz)] === 'OPEN') {
      this.roof[idx(roofTx, roofTz)] = 'ROOF_FLOOR';
    }
    const ladId = `lad_${this.seq++}`;
    this.ladders.push({
      id: ladId,
      tx,
      tz,
      x: w.x,
      z: w.z,
      roofTx,
      roofTz,
      retracted: false,
    });
    // Matching kickable/retractable rooftop ladder interactable at top landing
    this.interactables.push({
      id: `inter_${this.seq++}`,
      kind: 'ROOF_LADDER',
      x: rw.x,
      z: rw.z,
      tx: roofTx,
      tz: roofTz,
      elevation: 1,
      label: 'Kick Ladder',
      active: true, // deployed
      ladderId: ladId,
      hp: 100,
      maxHp: 100,
      destroyed: false,
    });
  }

  light(
    tx: number,
    tz: number,
    y: number,
    kind: MapLight['kind'],
    color: number,
    intensity: number,
    distance: number,
    sectorId = 'MAIN'
  ): void {
    const w = tileToWorld(tx, tz);
    this.lights.push({
      id: `lgt_${this.seq++}`,
      x: w.x,
      y,
      z: w.z,
      color,
      intensity,
      distance,
      kind,
      alive: true,
      sectorId,
    });
  }

  breakerBox(tx: number, tz: number, sectorId: string, label = 'Cut Power'): void {
    const w = tileToWorld(tx, tz);
    this.interactables.push({
      id: `inter_${this.seq++}`,
      kind: 'BREAKER_BOX',
      x: w.x,
      z: w.z,
      tx,
      tz,
      elevation: 0,
      label,
      active: true, // power ON
      sectorId,
      hp: 35,
      maxHp: 35,
      destroyed: false,
    });
  }

  shutterGate(tx: number, tz: number, orientation: 'NS' | 'EW', startsClosed = false): void {
    const w = tileToWorld(tx, tz);
    this.interactables.push({
      id: `inter_${this.seq++}`,
      kind: 'SHUTTER_GATE',
      x: w.x,
      z: w.z,
      tx,
      tz,
      elevation: 0,
      label: startsClosed ? 'Open Shutter' : 'Seal Shutter',
      active: startsClosed,
      orientation,
      hp: 160,
      maxHp: 160,
      destroyed: false,
      transitionTicks: 0,
    });
  }

  mountedMg(tx: number, tz: number, facingYaw: number, elevation: Elevation = 0): void {
    const w = tileToWorld(tx, tz);
    this.interactables.push({
      id: `inter_${this.seq++}`,
      kind: 'MOUNTED_MG',
      x: w.x,
      z: w.z,
      tx,
      tz,
      elevation,
      label: 'Mount DShK',
      active: false,
      facingYaw,
      mountedByOpId: null,
      overheat: 0,
      hp: 180,
      maxHp: 180,
      destroyed: false,
    });
  }

  hazard(
    tx: number,
    tz: number,
    kind: EnvHazard['kind'],
    elevation: Elevation = 0,
    dropTarget?: { tx: number; tz: number }
  ): void {
    const w = tileToWorld(tx, tz);
    const maxHp =
      kind === 'PARKED_CAR'
        ? 140
        : kind === 'FUEL_DRUM'
          ? 40
          : kind === 'PROPANE_TANK'
            ? 25
            : kind === 'ROOF_DROP'
              ? 35
              : 22;
    const dropW = dropTarget ? tileToWorld(dropTarget.tx, dropTarget.tz) : undefined;
    this.hazards.push({
      id: `haz_${this.seq++}`,
      kind,
      x: w.x,
      y: elevation === 1 ? ROOF_HEIGHT : 0,
      z: w.z,
      elevation,
      hp: maxHp,
      maxHp,
      state: 'INTACT',
      fuseTicks: 0,
      vx: 0,
      vz: 0,
      alarmTicks: 0,
      glassIntact: kind === 'PARKED_CAR' ? true : undefined,
      dropTargetX: dropW?.x,
      dropTargetZ: dropW?.z,
    });
  }
}

// ============================================================================
// SCENARIO 1: RAID — "Operation Red Alley" (Black Hawk Down Vibe)
// ============================================================================

function buildRaidMap(): ScenarioBlueprint {
  const b = new MapBuilder();
  b.wallBorder();

  b.fillGround(11, 13, 18, 19, 'COURTYARD');

  // West Market Building (climbable sniper perch overlooking alley & plaza)
  b.solidBlock(3, 14, 7, 20, true, 'REINFORCED');
  b.ladder(8, 19, 7, 19);

  // Market plywood partition (WOOD_SHEET — wallbangable!)
  b.wallLine(9, 20, 9, 21, 'WOOD_SHEET');

  // South Market Stalls & Jersey Barriers along Red Alley approach
  b.cover(5, 23, 'MARKET_STALL');
  b.cover(9, 22, 'BARRIER');
  b.cover(12, 23, 'SANDBAG');
  b.cover(15, 22, 'MARKET_STALL');
  b.cover(19, 23, 'BARRIER');
  b.cover(10, 17, 'SANDBAG');
  b.cover(13, 16, 'CRATE');
  b.cover(16, 17, 'BARRIER');

  // East Alley Overlook Building (climbable enemy/overwatch roof)
  b.solidBlock(22, 14, 26, 20, true, 'REINFORCED');
  b.ladder(21, 19, 22, 19);
  b.cover(23, 16, 'SANDBAG', 1);
  b.cover(6, 16, 'SANDBAG', 1);

  // Main Walled HVT Compound (North-Center: x 9..21, z 4..12, MUD_BRICK breachable walls!)
  b.building(9, 4, 21, 12, { walkableRoof: false, interior: 'INTERIOR', material: 'MUD_BRICK' });
  // Internal wooden partition (WOOD_SHEET — wallbangable into HVT sanctum!)
  b.wallLine(15, 5, 15, 11, 'WOOD_SHEET');
  b.carveOpen(15, 8, 'INTERIOR');

  // Two breachable compound entrances + rear service door
  b.door(9, 9, 'EW', 'WOOD');
  b.door(13, 12, 'NS', 'STEEL');
  b.door(21, 7, 'EW', 'WOOD');

  b.cover(12, 7, 'CRATE');
  b.cover(17, 6, 'CRATE');
  b.cover(18, 10, 'SANDBAG');

  // Interior tungsten lights
  b.light(12, 8, 2.7, 'TUNGSTEN', 0xffaa55, 2.2, 12, 'COMPOUND_MAIN');
  b.light(18, 8, 2.7, 'TUNGSTEN', 0xff9944, 2.5, 13, 'COMPOUND_MAIN');

  // Addendum #2 Interactables & Weaponized Hazards
  b.breakerBox(10, 13, 'COMPOUND_MAIN', 'Cut Power');
  b.shutterGate(20, 16, 'NS', false);
  b.mountedMg(14, 18, Math.PI, 0); // DShK overlooking Red Alley courtyard

  b.hazard(11, 21, 'PROPANE_TANK', 0);
  b.hazard(14, 13, 'FUEL_DRUM', 0);
  b.hazard(15, 13, 'FUEL_DRUM', 0);
  b.hazard(17, 21, 'PARKED_CAR', 0);
  b.hazard(7, 22, 'CONCEALMENT_HAZARD', 0); // Market flour sacks
  b.hazard(7, 17, 'ROOF_DROP', 1, { tx: 8, tz: 17 }); // Rooftop A/C unit overhanging west alley

  const spawns = [
    { ...tileToWorld(6, 26), elevation: 0 as Elevation },
    { ...tileToWorld(8, 26), elevation: 0 as Elevation },
    { ...tileToWorld(10, 26), elevation: 0 as Elevation },
    { ...tileToWorld(12, 26), elevation: 0 as Elevation },
    { ...tileToWorld(14, 26), elevation: 0 as Elevation },
  ];

  const coopSpawns = [
    { ...tileToWorld(17, 26), elevation: 0 as Elevation },
    { ...tileToWorld(19, 26), elevation: 0 as Elevation },
    { ...tileToWorld(21, 26), elevation: 0 as Elevation },
    { ...tileToWorld(23, 26), elevation: 0 as Elevation },
    { ...tileToWorld(25, 26), elevation: 0 as Elevation },
  ];

  const extractWorld = tileToWorld(14, 16);

  const initialEnemies: EnemySpawnSpec[] = [
    {
      archetype: 'RIFLEMAN',
      tx: 11,
      tz: 19,
      elevation: 0,
      patrol: [
        { tx: 10, tz: 19, elevation: 0 },
        { tx: 16, tz: 19, elevation: 0 },
      ],
    },
    { archetype: 'RIFLEMAN', tx: 18, tz: 18, elevation: 0 },
    { archetype: 'SHOTGUN_RUSHER', tx: 8, tz: 14, elevation: 0 },
    { archetype: 'RPK_GUNNER', tx: 15, tz: 14, elevation: 0 },
    { archetype: 'RPG_FLANKER', tx: 23, tz: 16, elevation: 1 },
    {
      archetype: 'RIFLEMAN',
      tx: 5,
      tz: 11,
      elevation: 0,
      patrol: [
        { tx: 4, tz: 11, elevation: 0 },
        { tx: 7, tz: 7, elevation: 0 },
      ],
    },
    { archetype: 'SHOTGUN_RUSHER', tx: 11, tz: 9, elevation: 0 },
    { archetype: 'RIFLEMAN', tx: 13, tz: 10, elevation: 0 },
    { archetype: 'RPK_GUNNER', tx: 17, tz: 9, elevation: 0 },
    { archetype: 'RIFLEMAN', tx: 19, tz: 6, elevation: 0 },
    { archetype: 'HVT', tx: 19, tz: 8, elevation: 0, isHvt: true },
  ];

  return {
    map: {
      width: MAP_SIZE,
      height: MAP_SIZE,
      ground: b.ground,
      roof: b.roof,
      wallMaterials: b.wallMaterials,
      wallHp: b.wallHp,
      wallRubble: b.wallRubble,
      doors: b.doors,
      covers: b.covers,
      ladders: b.ladders,
      lights: b.lights,
      ieds: b.ieds,
      spawnPoints: spawns,
      coopSpawnPoints: coopSpawns,
      extractZone: { x: extractWorld.x, z: extractWorld.z, radius: 5.5 },
    },
    initialEnemies,
    waveSpawns: [
      { tx: 2, tz: 12, elevation: 0 },
      { tx: 27, tz: 11, elevation: 0 },
      { tx: 26, tz: 24, elevation: 0 },
    ],
    interactables: b.interactables,
    hazards: b.hazards,
    intelBriefWarning: null,
  };
}

// ============================================================================
// SCENARIO 2: DEFEND — "Annex 13" (13 Hours Benghazi Vibe)
// ============================================================================

function buildDefendMap(): ScenarioBlueprint {
  const b = new MapBuilder();
  b.wallBorder();

  b.fillGround(8, 8, 21, 21, 'COURTYARD');

  // Twin Annex Buildings with climbable rooftop overwatch pads + breachable MUD_BRICK walls
  b.building(10, 11, 13, 18, { walkableRoof: true, interior: 'INTERIOR', material: 'MUD_BRICK' });
  b.door(13, 14, 'EW', 'STEEL');
  b.door(11, 11, 'NS', 'WOOD');
  b.ladder(14, 13, 13, 13);

  b.building(16, 11, 19, 18, { walkableRoof: true, interior: 'INTERIOR', material: 'MUD_BRICK' });
  b.door(16, 15, 'EW', 'STEEL');
  b.door(18, 18, 'NS', 'WOOD');
  b.ladder(15, 16, 16, 16);

  // Wooden shed partition on east yard (WOOD_SHEET)
  b.wallLine(21, 12, 21, 13, 'WOOD_SHEET');

  b.cover(11, 12, 'SANDBAG', 1);
  b.cover(11, 17, 'SANDBAG', 1);
  b.cover(18, 12, 'SANDBAG', 1);
  b.cover(18, 17, 'SANDBAG', 1);

  const perimeterSandbags: [number, number][] = [
    [9, 8], [12, 8], [15, 8], [18, 8], [20, 8],
    [9, 21], [12, 21], [15, 21], [18, 21], [20, 21],
    [8, 11], [8, 14], [8, 17],
    [21, 11], [21, 14], [21, 17],
  ];
  for (const [tx, tz] of perimeterSandbags) {
    b.cover(tx, tz, 'SANDBAG', 0);
  }
  b.cover(14, 9, 'BARRIER', 0);
  b.cover(15, 20, 'BARRIER', 0);

  b.solidBlock(3, 4, 5, 7, false, 'MUD_BRICK');
  b.solidBlock(24, 4, 26, 7, false, 'MUD_BRICK');
  b.solidBlock(3, 22, 5, 25, false, 'MUD_BRICK');
  b.solidBlock(24, 22, 26, 25, false, 'MUD_BRICK');
  b.cover(6, 14, 'CRATE');
  b.cover(23, 15, 'CRATE');

  b.light(14, 14, 3.8, 'FLOOD', 0xffd28a, 2.4, 18, 'ANNEX_YARD');
  b.light(11, 14, 2.6, 'TUNGSTEN', 0xff9e4a, 2.0, 10, 'ANNEX_WEST');
  b.light(18, 14, 2.6, 'TUNGSTEN', 0xff9e4a, 2.0, 10, 'ANNEX_EAST');

  // Addendum #2 Interactables & Hazards
  b.breakerBox(14, 12, 'ANNEX_YARD', 'Cut Floodlights');
  b.shutterGate(14, 10, 'NS', false); // North choke shutter
  b.shutterGate(15, 19, 'NS', false); // South choke shutter
  b.mountedMg(15, 10, Math.PI, 0);    // Static DShK covering North Annex Gate!

  b.hazard(11, 7, 'PROPANE_TANK', 0);
  b.hazard(17, 7, 'FUEL_DRUM', 0);
  b.hazard(19, 23, 'PARKED_CAR', 0);
  b.hazard(9, 15, 'CONCEALMENT_HAZARD', 0);
  b.hazard(13, 11, 'ROOF_DROP', 1, { tx: 14, tz: 11 });

  const spawns = [
    { ...tileToWorld(14, 14), elevation: 0 as Elevation },
    { ...tileToWorld(15, 13), elevation: 0 as Elevation },
    { ...tileToWorld(14, 16), elevation: 0 as Elevation },
    { ...tileToWorld(15, 15), elevation: 0 as Elevation },
    { ...tileToWorld(12, 13), elevation: 1 as Elevation },
  ];

  const coopSpawns = [
    { ...tileToWorld(14, 12), elevation: 0 as Elevation },
    { ...tileToWorld(15, 17), elevation: 0 as Elevation },
    { ...tileToWorld(11, 15), elevation: 0 as Elevation },
    { ...tileToWorld(18, 14), elevation: 0 as Elevation },
    { ...tileToWorld(17, 16), elevation: 1 as Elevation },
  ];

  const extractWorld = tileToWorld(15, 14);
  const ammoWorld = tileToWorld(14, 15);

  const initialEnemies: EnemySpawnSpec[] = [
    { archetype: 'RIFLEMAN', tx: 6, tz: 4, elevation: 0 },
    { archetype: 'RIFLEMAN', tx: 15, tz: 3, elevation: 0 },
    { archetype: 'RIFLEMAN', tx: 23, tz: 5, elevation: 0 },
    { archetype: 'SHOTGUN_RUSHER', tx: 4, tz: 14, elevation: 0 },
    { archetype: 'RIFLEMAN', tx: 25, tz: 15, elevation: 0 },
    { archetype: 'RIFLEMAN', tx: 15, tz: 26, elevation: 0 },
  ];

  // Deterministic scripted road spline for Wave 3 & 4 Armored Technical / VBIED ramming the North Gate!
  const technicalSpline: Vec2[] = [
    tileToWorld(15, 2),
    tileToWorld(15, 5),
    tileToWorld(15, 8), // Outer sandbag gate!
    tileToWorld(15, 10),
  ];

  return {
    map: {
      width: MAP_SIZE,
      height: MAP_SIZE,
      ground: b.ground,
      roof: b.roof,
      wallMaterials: b.wallMaterials,
      wallHp: b.wallHp,
      wallRubble: b.wallRubble,
      doors: b.doors,
      covers: b.covers,
      ladders: b.ladders,
      lights: b.lights,
      ieds: b.ieds,
      spawnPoints: spawns,
      coopSpawnPoints: coopSpawns,
      extractZone: { x: extractWorld.x, z: extractWorld.z, radius: 5.5 },
      ammoCrate: { x: ammoWorld.x, z: ammoWorld.z, elevation: 0, charges: 6 },
    },
    initialEnemies,
    waveSpawns: [
      { tx: 14, tz: 2, elevation: 0 },
      { tx: 27, tz: 14, elevation: 0 },
      { tx: 15, tz: 27, elevation: 0 },
      { tx: 2, tz: 15, elevation: 0 },
      { tx: 7, tz: 3, elevation: 0 },
      { tx: 23, tz: 26, elevation: 0 },
    ],
    interactables: b.interactables,
    hazards: b.hazards,
    intelBriefWarning: null,
    technicalSpline,
  };
}

// ============================================================================
// SCENARIO 3: NIGHT RAID — "Compound Zero" (Zero Dark Thirty Vibe)
// ============================================================================

function buildNightRaidMap(): ScenarioBlueprint {
  const b = new MapBuilder();
  b.wallBorder();

  // Outer compound perimeter wall (MUD_BRICK — C4 breachable!)
  b.wallLine(5, 20, 24, 20, 'MUD_BRICK');
  b.wallLine(5, 4, 5, 20, 'MUD_BRICK');
  b.wallLine(24, 4, 24, 20, 'MUD_BRICK');
  b.wallLine(5, 4, 24, 4, 'MUD_BRICK');
  b.fillGround(6, 5, 23, 19, 'COURTYARD');

  b.door(11, 20, 'NS', 'WOOD');
  b.door(19, 20, 'NS', 'STEEL');
  b.door(5, 13, 'EW', 'WOOD');

  b.solidBlock(7, 14, 10, 17, true, 'REINFORCED');
  b.ladder(11, 16, 10, 16);

  // Main Inner Compound House with breachable MUD_BRICK walls + WOOD_SHEET divider
  b.building(10, 6, 21, 13, { walkableRoof: true, interior: 'INTERIOR', material: 'MUD_BRICK' });
  b.wallLine(15, 7, 15, 12, 'WOOD_SHEET');
  b.carveOpen(15, 9, 'INTERIOR');
  b.door(12, 13, 'NS', 'WOOD');
  b.door(18, 13, 'NS', 'STEEL');
  b.ladder(22, 10, 21, 10);

  b.cover(14, 17, 'BARRIER');
  b.cover(17, 16, 'SANDBAG');
  b.cover(21, 16, 'CRATE');
  b.cover(12, 9, 'CRATE');
  b.cover(18, 8, 'CRATE');
  b.cover(8, 22, 'BARRIER');
  b.cover(16, 22, 'SANDBAG');

  // Shootable & Breaker-Controlled Floodlights & Interior Tungsten Lamps
  b.light(11, 19, 4.0, 'FLOOD', 0xffd79a, 3.0, 14, 'EXTERIOR_FLOOD');
  b.light(19, 19, 4.0, 'FLOOD', 0xffd79a, 3.0, 14, 'EXTERIOR_FLOOD');
  b.light(13, 10, 2.7, 'TUNGSTEN', 0xff8c38, 2.4, 11, 'INNER_COMPOUND');
  b.light(18, 9, 2.7, 'TUNGSTEN', 0xff8c38, 2.6, 12, 'INNER_COMPOUND');

  // Addendum #2 Interactables & Hazards
  b.breakerBox(13, 21, 'EXTERIOR_FLOOD', 'Cut Floodlights');
  b.breakerBox(15, 14, 'INNER_COMPOUND', 'Cut Compound Power');
  b.shutterGate(22, 14, 'EW', false);

  b.hazard(14, 18, 'PROPANE_TANK', 0);
  b.hazard(20, 17, 'FUEL_DRUM', 0);
  b.hazard(15, 16, 'PARKED_CAR', 0);
  b.hazard(8, 19, 'CONCEALMENT_HAZARD', 0);
  b.hazard(10, 15, 'ROOF_DROP', 1, { tx: 11, tz: 15 });

  const spawns = [
    { ...tileToWorld(8, 25), elevation: 0 as Elevation },
    { ...tileToWorld(10, 25), elevation: 0 as Elevation },
    { ...tileToWorld(12, 25), elevation: 0 as Elevation },
    { ...tileToWorld(14, 25), elevation: 0 as Elevation },
    { ...tileToWorld(16, 25), elevation: 0 as Elevation },
  ];

  const coopSpawns = [
    { ...tileToWorld(18, 25), elevation: 0 as Elevation },
    { ...tileToWorld(20, 25), elevation: 0 as Elevation },
    { ...tileToWorld(22, 25), elevation: 0 as Elevation },
    { ...tileToWorld(6, 23), elevation: 0 as Elevation },
    { ...tileToWorld(24, 23), elevation: 0 as Elevation },
  ];

  const extractWorld = tileToWorld(14, 25);
  const intelWorld = tileToWorld(19, 8);

  const initialEnemies: EnemySpawnSpec[] = [
    {
      archetype: 'RIFLEMAN',
      tx: 13,
      tz: 18,
      elevation: 0,
      patrol: [
        { tx: 12, tz: 18, elevation: 0 },
        { tx: 19, tz: 18, elevation: 0 },
      ],
    },
    { archetype: 'RIFLEMAN', tx: 8, tz: 15, elevation: 1 },
    { archetype: 'SHOTGUN_RUSHER', tx: 12, tz: 15, elevation: 0 },
    { archetype: 'RIFLEMAN', tx: 21, tz: 15, elevation: 0 },
    { archetype: 'RPK_GUNNER', tx: 16, tz: 15, elevation: 0 },
    { archetype: 'SHOTGUN_RUSHER', tx: 12, tz: 11, elevation: 0 },
    { archetype: 'RIFLEMAN', tx: 13, tz: 8, elevation: 0 },
    { archetype: 'RPK_GUNNER', tx: 18, tz: 11, elevation: 0 },
    { archetype: 'RIFLEMAN', tx: 19, tz: 9, elevation: 0 },
    { archetype: 'RPG_FLANKER', tx: 16, tz: 9, elevation: 1 },
  ];

  return {
    map: {
      width: MAP_SIZE,
      height: MAP_SIZE,
      ground: b.ground,
      roof: b.roof,
      wallMaterials: b.wallMaterials,
      wallHp: b.wallHp,
      wallRubble: b.wallRubble,
      doors: b.doors,
      covers: b.covers,
      ladders: b.ladders,
      lights: b.lights,
      ieds: b.ieds,
      spawnPoints: spawns,
      coopSpawnPoints: coopSpawns,
      extractZone: { x: extractWorld.x, z: extractWorld.z, radius: 5.5 },
      intelPos: { x: intelWorld.x, z: intelWorld.z, elevation: 0, secured: false },
    },
    initialEnemies,
    waveSpawns: [
      { tx: 3, tz: 10, elevation: 0 },
      { tx: 26, tz: 10, elevation: 0 },
    ],
    interactables: b.interactables,
    hazards: b.hazards,
    intelBriefWarning: null,
  };
}

// ============================================================================
// Adaptive OpFor Commander (Cross-Mission Deterministic AI Memory)
// ============================================================================

function applyOpforMemoryAdaptation(
  blueprint: ScenarioBlueprint,
  mode: GameMode,
  memory?: OpforMemory
): void {
  if (!memory) return;
  const warnings: string[] = [];

  // 1. Repeated door breach (>= 2) -> rig visible IED tripwire + shotgun ambush behind that door
  for (const door of blueprint.map.doors) {
    const key = `${mode}:${door.id}`;
    const count = memory.doorBreachCounts[key] ?? memory.doorBreachCounts[door.id] ?? 0;
    if (count >= 2) {
      const dw = tileToWorld(door.tx, door.tz);
      blueprint.map.ieds.push({
        id: `ied_${door.id}`,
        doorId: door.id,
        x: dw.x,
        z: dw.z - 0.8,
        elevation: 0,
        armed: true,
        disarmed: false,
        detonated: false,
      });
      blueprint.initialEnemies.push({
        archetype: 'SHOTGUN_RUSHER',
        tx: Math.max(2, Math.min(MAP_SIZE - 3, door.tx)),
        tz: Math.max(2, Math.min(MAP_SIZE - 3, door.tz - 1)),
        elevation: 0,
      });
      warnings.push(
        `Insurgents rigged an IED tripwire & shotgun ambush behind breach point ${door.id.toUpperCase()} after prior raids.`
      );
      break;
    }
  }

  // 2. Rooftop dominance (>= 6 kills) -> spawn elevated Counter-Sniper with lens glint
  if (memory.rooftopKillCount >= 6) {
    const perch =
      mode === 'RAID'
        ? { tx: 24, tz: 15 }
        : mode === 'DEFEND'
          ? { tx: 18, tz: 12 }
          : { tx: 18, tz: 8 };
    blueprint.initialEnemies.push({
      archetype: 'COUNTER_SNIPER',
      tx: perch.tx,
      tz: perch.tz,
      elevation: 1,
    });
    warnings.push(
      `OpFor deployed an elevated Counter-Sniper zeroed on your rooftop perches — watch for scope glint.`
    );
  }

  if (warnings.length > 0) {
    blueprint.intelBriefWarning = `INTEL: ${warnings[0]}`;
  }
}

export function buildScenario(mode: GameMode, opforMemory?: OpforMemory): ScenarioBlueprint {
  let bp: ScenarioBlueprint;
  switch (mode) {
    case 'RAID':
      bp = buildRaidMap();
      break;
    case 'DEFEND':
      bp = buildDefendMap();
      break;
    case 'NIGHT_RAID':
      bp = buildNightRaidMap();
      break;
  }
  applyExtraCycle6Placements(mode, bp);
  applyOpforMemoryAdaptation(bp, mode, opforMemory);
  return bp;
}

function findPlacementTile(
  map: MapState,
  wantTx: number,
  wantTz: number,
  pred: (tx: number, tz: number, el: Elevation) => boolean
): { tx: number; tz: number; elevation: Elevation } {
  for (let r = 0; r < 12; r++) {
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        const tx = Math.max(1, Math.min(MAP_SIZE - 2, wantTx + dx));
        const tz = Math.max(1, Math.min(MAP_SIZE - 2, wantTz + dz));
        if (pred(tx, tz, 0)) return { tx, tz, elevation: 0 };
        if (pred(tx, tz, 1)) return { tx, tz, elevation: 1 };
      }
    }
  }
  return { tx: wantTx, tz: wantTz, elevation: 0 };
}

function applyExtraCycle6Placements(mode: GameMode, bp: ScenarioBlueprint): void {
  bp.ewJammers = [];
  bp.hostages = [];
  bp.chemlights = [];
  const map = bp.map;
  const isFloor = (tx: number, tz: number, el: Elevation): boolean => {
    const kind = el === 0 ? map.ground[tz * MAP_SIZE + tx] : map.roof[tz * MAP_SIZE + tx];
    return el === 0
      ? kind === 'OPEN' || kind === 'INTERIOR' || kind === 'COURTYARD'
      : kind === 'ROOF_FLOOR';
  };
  const isOpenGround = (tx: number, tz: number, el: Elevation): boolean =>
    el === 0 && isFloor(tx, tz, 0);
  const isRoof = (tx: number, tz: number, el: Elevation): boolean => el === 1 && isFloor(tx, tz, 1);

  if (mode === 'RAID') {
    const ew = findPlacementTile(map, 16, 12, (tx, tz) => isRoof(tx, tz, 1) || isOpenGround(tx, tz, 0));
    bp.ewJammers.push({ id: 'ew_raid_1', tx: ew.tx, tz: ew.tz, elevation: ew.elevation });
    const h1 = findPlacementTile(map, 14, 17, isOpenGround);
    bp.hostages.push({ id: 'hostage_raid_1', tx: h1.tx, tz: h1.tz, elevation: h1.elevation, bound: true });
    const hv = findPlacementTile(map, 20, 12, isOpenGround);
    bp.hostages.push({
      id: 'hostage_raid_hvt',
      tx: hv.tx,
      tz: hv.tz,
      elevation: hv.elevation,
      bound: false,
      hvtWounded: true,
    });
    const cl = findPlacementTile(map, 7, 24, isOpenGround);
    bp.chemlights.push({ id: 'chem_raid_1', tx: cl.tx, tz: cl.tz, elevation: cl.elevation, color: 0x5aff7a });
  } else if (mode === 'DEFEND') {
    const ew = findPlacementTile(map, 16, 15, isRoof);
    bp.ewJammers.push({ id: 'ew_defend_1', tx: ew.tx, tz: ew.tz, elevation: ew.elevation });
    const h1 = findPlacementTile(map, 20, 18, isOpenGround);
    bp.hostages.push({ id: 'hostage_defend_1', tx: h1.tx, tz: h1.tz, elevation: h1.elevation, bound: true });
    const cl = findPlacementTile(map, 14, 24, isOpenGround);
    bp.chemlights.push({ id: 'chem_defend_1', tx: cl.tx, tz: cl.tz, elevation: cl.elevation, color: 0x5aff7a });
  } else {
    const ew = findPlacementTile(map, 15, 14, (tx, tz) => isRoof(tx, tz, 1) || isOpenGround(tx, tz, 0));
    bp.ewJammers.push({ id: 'ew_night_1', tx: ew.tx, tz: ew.tz, elevation: ew.elevation });
    const h1 = findPlacementTile(map, 12, 16, isOpenGround);
    bp.hostages.push({ id: 'hostage_night_1', tx: h1.tx, tz: h1.tz, elevation: h1.elevation, bound: true });
    const hv = findPlacementTile(map, 19, 19, isOpenGround);
    bp.hostages.push({
      id: 'hostage_night_hvt',
      tx: hv.tx,
      tz: hv.tz,
      elevation: hv.elevation,
      bound: false,
      hvtWounded: true,
    });
    const cl = findPlacementTile(map, 10, 22, isOpenGround);
    bp.chemlights.push({ id: 'chem_night_1', tx: cl.tx, tz: cl.tz, elevation: cl.elevation, color: 0x62d8ff });
  }

  // Seed one S-Vest suicide rusher per defend/raid night scenario at a wave spawn / flank
  if (mode !== 'RAID') {
    const svestSpawn = bp.waveSpawns[Math.min(1, Math.max(0, bp.waveSpawns.length - 1))];
    if (svestSpawn) {
      bp.initialEnemies.push({
        archetype: 'SVEST_RUSHER',
        tx: svestSpawn.tx,
        tz: svestSpawn.tz,
        elevation: svestSpawn.elevation,
      });
    }
  }
}

export function patrolSpecsToWaypoints(
  specs?: { tx: number; tz: number; elevation: Elevation }[]
): Waypoint[] {
  if (!specs) return [];
  return specs.map((p) => {
    const w = tileToWorld(p.tx, p.tz);
    return { x: w.x, z: w.z, elevation: p.elevation };
  });
}

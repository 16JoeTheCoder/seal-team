// ============================================================================
// SANDLINE: BLACK DUST — Phase 0 Frozen Contracts (Pure TypeScript, Zero DOM/Three)
// ============================================================================

export type Elevation = 0 | 1;

export type Role = 'CAPTAIN' | 'POINTMAN' | 'BREACHER' | 'MEDIC' | 'OVERWATCH';

export type HealthState = 'HEALTHY' | 'PINNED' | 'BLEEDING' | 'DOWNED' | 'KIA';

export type GameMode = 'RAID' | 'DEFEND' | 'NIGHT_RAID';

export type WeaponId =
  | 'M4_SUPPRESSED'
  | 'SHOTGUN_12G'
  | 'MK11_DMR'
  | 'AK47'
  | 'RPK_LMG'
  | 'RPG7'
  | 'PISTOL_9MM_SD'
  | 'DSHK_127';

export type EnemyArchetype =
  | 'RIFLEMAN'
  | 'SHOTGUN_RUSHER'
  | 'RPK_GUNNER'
  | 'RPG_FLANKER'
  | 'HVT'
  | 'COUNTER_SNIPER'
  | 'SVEST_RUSHER';

export type HitZone = 'HEAD' | 'TORSO' | 'ARM' | 'LEG';

export type TileMaterial = 'REINFORCED' | 'MUD_BRICK' | 'WOOD_SHEET';

export type CoverStage = 'INTACT' | 'CHIPPED' | 'COLLAPSED';

export interface OpforMemory {
  doorBreachCounts: Record<string, number>;
  rooftopKillCount: number;
  smokeUsageCount: number;
  nightSilentKills: number;
}

export type LimbTag = 'HEAD' | 'LEFT_ARM' | 'RIGHT_ARM' | 'LEFT_LEG' | 'RIGHT_LEG' | 'TORSO' | 'NONE';

export type SyncGroup = 'ALPHA' | 'BRAVO';

export type GoreMode = 'BRUTAL' | 'REDUCED';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Vec2 {
  x: number;
  z: number;
}

export interface OperatorStats {
  aim: number;       // 0.65 .. 1.45 accuracy/hit multiplier
  reload: number;    // 0.70 .. 1.40 reload speed multiplier
  composure: number; // 0.65 .. 1.45 suppression resistance multiplier
  moveSpeed: number; // 0.75 .. 1.30 movement speed multiplier
}

export interface OperatorTrait {
  id: string;
  name: string;
  kind: 'SCAR' | 'VETERAN';
  statMods: Partial<OperatorStats>;
  story: string;
  missionName: string;
  dateIso: string;
}

export interface TraitDefinition {
  id: string;
  name: string;
  kind: 'SCAR' | 'VETERAN';
  statMods: Partial<OperatorStats>;
  triggerHint: string;
  storyTemplate: string;
}

export interface OperatorProfile {
  id: string;
  callsign: string;
  fullName: string;
  role: Role;
  status: 'ALIVE' | 'KIA';
  missionsSurvived: number;
  kills: number;
  woundsSustained: number;
  stats: OperatorStats;
  traits: OperatorTrait[];
  kiaStory?: string;
}

export interface MissionRecord {
  id: string;
  mode: GameMode;
  scenarioName: string;
  dateIso: string;
  outcome: 'VICTORY' | 'DEFEAT';
  survivors: number;
  kiaCount: number;
  enemiesEliminated: number;
  durationSec: number;
  coop: boolean;
  finalHash: string;
}

export interface BarracksState {
  playerId: string;
  unitName: string;
  maxSlots: 10;
  roster: OperatorProfile[];
  memorial: OperatorProfile[];
  missionHistory: MissionRecord[];
  opforMemory?: OpforMemory;
}

// ============================================================================
// Gore & Audio Events (Deterministic Sim -> Client-Side Renderer / Synth Only)
// ============================================================================

export type GoreEventKind =
  | 'ARTERIAL_SPRAY'
  | 'WALL_SPLATTER'
  | 'BLOOD_POOL'
  | 'DRAG_SMEAR'
  | 'DISMEMBERMENT'
  | 'BLAST_CHAR'
  | 'CORPSE_DROP'
  | 'COUGH_BLOOD'
  | 'CRANIAL_MIST'
  | 'CRUSH_GORE'
  | 'DEBRIS_BURST'
  | 'BULLET_HOLE';

export interface GoreEventBase {
  kind: GoreEventKind;
  tick: number;
  entityId: string;
  isOperator: boolean;
  pos: Vec3;
  dir: Vec3;
  force: number;
  limbTag: LimbTag;
}

export type GoreEvent =
  | (GoreEventBase & { kind: 'ARTERIAL_SPRAY' })
  | (GoreEventBase & { kind: 'WALL_SPLATTER'; wallNormal: Vec3 })
  | (GoreEventBase & { kind: 'BLOOD_POOL'; radius: number })
  | (GoreEventBase & { kind: 'DRAG_SMEAR'; width: number })
  | (GoreEventBase & { kind: 'DISMEMBERMENT'; weaponId: WeaponId; gibCount: number })
  | (GoreEventBase & { kind: 'BLAST_CHAR'; radius: number })
  | (GoreEventBase & { kind: 'CORPSE_DROP'; yaw: number; missingLimb: LimbTag })
  | (GoreEventBase & { kind: 'COUGH_BLOOD' })
  | (GoreEventBase & { kind: 'CRANIAL_MIST'; flyingHelmet: boolean })
  | (GoreEventBase & { kind: 'CRUSH_GORE'; radius: number })
  | (GoreEventBase & {
      kind: 'DEBRIS_BURST';
      material: 'CONCRETE' | 'WOOD' | 'GLASS' | 'BURLAP' | 'METAL';
      count: number;
    })
  | (GoreEventBase & { kind: 'BULLET_HOLE'; wallNormal: Vec3 });

export type AudioEvent =
  | { kind: 'GUNSHOT'; tick: number; weaponId: WeaponId; pos: Vec3; suppressed: boolean }
  | { kind: 'EXPLOSION'; tick: number; blastKind: 'RPG' | 'CLAYMORE' | 'BREACH' | 'FLASHBANG'; pos: Vec3 }
  | { kind: 'DOOR_BREACH'; tick: number; pos: Vec3 }
  | { kind: 'FLESH_IMPACT'; tick: number; pos: Vec3; heavy: boolean }
  | { kind: 'GORE_SPLAT'; tick: number; pos: Vec3; dismember: boolean }
  | { kind: 'CASING_CLINK'; tick: number; pos: Vec3 }
  | { kind: 'SMOKE_HISS'; tick: number; pos: Vec3 }
  | { kind: 'CLAYMORE_ARM'; tick: number; pos: Vec3 }
  | { kind: 'RELOAD'; tick: number; pos: Vec3 }
  | { kind: 'RADIO_CALLOUT'; tick: number; speaker: string; text: string; urgency: 'INFO' | 'WARN' | 'CRITICAL' }
  | {
      kind: 'CAPTAIN_HOP';
      tick: number;
      playerId: string;
      deadOpId: string;
      deadCallsign: string;
      newOpId: string;
      newCallsign: string;
      newPos: Vec3;
    }
  | { kind: 'WEAPON_JAM'; tick: number; opId: string; swappedSidearm: boolean; pos: Vec3 }
  | { kind: 'COUGH_SFX'; tick: number; opId: string; pos: Vec3 }
  | { kind: 'HELMET_PING'; tick: number; opId: string; pos: Vec3 }
  | { kind: 'CAS_MINIGUN'; tick: number; pos: Vec3 }
  | { kind: 'FLARE_POP'; tick: number; pos: Vec3 }
  | { kind: 'GLASS_SHATTER'; tick: number; pos: Vec3 }
  | { kind: 'LIGHT_POP'; tick: number; pos: Vec3 }
  | { kind: 'CONCRETE_CRUMBLE'; tick: number; pos: Vec3 }
  | { kind: 'WOOD_SPLINTER'; tick: number; pos: Vec3 }
  | { kind: 'PROPANE_HISS'; tick: number; pos: Vec3 }
  | { kind: 'SHUTTER_GRIND'; tick: number; pos: Vec3 }
  | { kind: 'BREAKER_CUT'; tick: number; pos: Vec3 }
  | { kind: 'CAR_ALARM'; tick: number; pos: Vec3 }
  | { kind: 'DSHK_THUMP'; tick: number; pos: Vec3 }
  | { kind: 'FLATLINE'; tick: number; opId: string }
  | { kind: 'AC130_FIRE'; tick: number; caliber: '25MM' | '40MM' | '105MM'; pos: Vec3 }
  | { kind: 'AIRSTRIKE_A10'; tick: number; pos: Vec3 }
  | { kind: 'AIRSTRIKE_JDAM'; tick: number; pos: Vec3 }
  | { kind: 'MORTAR_INCOMING'; tick: number; pos: Vec3 }
  | { kind: 'MORTAR_IMPACT'; tick: number; pos: Vec3 }
  | { kind: 'SVEST_BEEP'; tick: number; pos: Vec3 }
  | { kind: 'SVEST_DETONATE'; tick: number; pos: Vec3 }
  | { kind: 'EW_JAMMER_HUM'; tick: number; pos: Vec3 }
  | { kind: 'RADIO_JAMMED'; tick: number; speaker: string; text: string }
  | { kind: 'ISR_SWEEP'; tick: number; pos: Vec3 };

// ============================================================================
// Match Events (Feed Post-Mission Veteran & PTSD Trait Story Generator)
// ============================================================================

export type MatchEventKind =
  | 'OP_KIA'
  | 'OP_DOWNED'
  | 'OP_STABILIZED'
  | 'OP_DRAGGED'
  | 'OP_WOUNDED_BLAST'
  | 'OP_PINNED_LONG'
  | 'OP_BREACH_KILL'
  | 'OP_ROOFTOP_KILL'
  | 'OP_CLOSE_KILL'
  | 'OP_MULTI_KILL'
  | 'OP_DISMEMBER_WITNESS'
  | 'HVT_ELIMINATED'
  | 'INTEL_SECURED'
  | 'WAVE_CLEARED'
  | 'MISSION_END';

export interface MatchEvent {
  tick: number;
  kind: MatchEventKind;
  opId?: string;
  opCallsign?: string;
  allyCallsign?: string;
  weaponId?: WeaponId;
  detail: string;
}

// ============================================================================
// Sim Commands (Deterministic Input — Single-Player & 5x2 Lockstep Co-op)
// ============================================================================

export interface SimCommandBase {
  tick: number;
  playerId: string;
}

export type SimCommand =
  | (SimCommandBase & {
      type: 'MOVE_SQUAD';
      x: number;
      z: number;
      elevation: Elevation;
      syncGroup?: SyncGroup;
    })
  | (SimCommandBase & {
      type: 'MOVE_OP';
      opId: string;
      x: number;
      z: number;
      elevation: Elevation;
      syncGroup?: SyncGroup;
    })
  | (SimCommandBase & {
      type: 'AIM_SECTOR';
      opId?: string;
      x: number;
      z: number;
    })
  | (SimCommandBase & {
      type: 'BREACH_FLASH';
      opId?: string;
      doorId: string;
      syncGroup?: SyncGroup;
    })
  | (SimCommandBase & {
      type: 'SUPPRESS_ZONE';
      opId?: string;
      x: number;
      z: number;
      elevation: Elevation;
    })
  | (SimCommandBase & {
      type: 'TOGGLE_OVERWATCH';
      opId: string;
    })
  | (SimCommandBase & {
      type: 'PLACE_CLAYMORE';
      opId?: string;
      x: number;
      z: number;
      dirX: number;
      dirZ: number;
      elevation: Elevation;
    })
  | (SimCommandBase & {
      type: 'DRAG_ALLY';
      medicId?: string;
      targetOpId: string;
      destX?: number;
      destZ?: number;
    })
  | (SimCommandBase & {
      type: 'POP_SMOKE';
      opId?: string;
      x: number;
      z: number;
      elevation: Elevation;
    })
  | (SimCommandBase & {
      type: 'SELECT_ACTIVE_OP';
      opId: string;
    })
  | (SimCommandBase & {
      type: 'SYNC_PING';
      x: number;
      z: number;
      elevation: Elevation;
      label?: string;
    })
  | (SimCommandBase & {
      type: 'START_LIVE';
    })
  | (SimCommandBase & {
      type: 'CALL_EXTRACT';
    })
  | (SimCommandBase & {
      type: 'CALL_CAS_STRAFE';
      startX: number;
      startZ: number;
      endX: number;
      endZ: number;
    })
  | (SimCommandBase & {
      type: 'CALL_FLARE_OR_SMOKE';
      x: number;
      z: number;
    })
  | (SimCommandBase & {
      type: 'PLACE_WALL_C4';
      opId?: string;
      tx: number;
      tz: number;
    })
  | (SimCommandBase & {
      type: 'INTERACT_ENV';
      opId?: string;
      targetId?: string;
    })
  | (SimCommandBase & {
      type: 'AMMO_CHECK';
      opId?: string;
    })
  | (SimCommandBase & {
      type: 'CALL_AC130_ORBIT';
      durationTicks?: number;
    })
  | (SimCommandBase & {
      type: 'AC130_FIRE';
      caliber: '25MM' | '40MM' | '105MM';
      x: number;
      z: number;
      elevation?: Elevation;
    })
  | (SimCommandBase & {
      type: 'CALL_AIRSTRIKE';
      kind: 'A10_BRRRT' | 'F16_JDAM';
      x: number;
      z: number;
      dirX?: number;
      dirZ?: number;
      elevation?: Elevation;
    })
  | (SimCommandBase & {
      type: 'CALL_ISR_DRONE';
      x: number;
      z: number;
      radius?: number;
    })
  | (SimCommandBase & {
      type: 'ZIPTIE_HVT';
      opId?: string;
      hvtId?: string;
    });

// ============================================================================
// Cycle 6: Air Support, ISR, Mortars, EW Jammers, Chemlights & Hostages
// ============================================================================

export interface Ac130OrbitState {
  active: boolean;
  playerId: string;
  ticksLeft: number;
  totalTicks: number;
  shotsFired: number;
  lastFireTick: number;
}

export interface AirstrikeState {
  id: string;
  kind:
    | 'A10_BRRRT'
    | 'F16_JDAM'
    | 'AC130_25MM'
    | 'AC130_40MM'
    | 'AC130_105MM';
  x: number;
  z: number;
  elevation: Elevation;
  dirX: number;
  dirZ: number;
  countdownTicks: number;
  ticksLeft: number;
  triggered: boolean;
  playerId: string;
}

export interface IsrDroneState {
  active: boolean;
  x: number;
  z: number;
  radius: number;
  ticksLeft: number;
  totalTicks: number;
}

export interface MortarShellState {
  id: string;
  x: number;
  z: number;
  elevation: Elevation;
  ticksLeft: number;
  totalTicks: number;
  radius: number;
  damage: number;
}

export interface EwJammerState {
  id: string;
  x: number;
  z: number;
  elevation: Elevation;
  alive: boolean;
  hp: number;
  maxHp: number;
  radius: number;
  pulseTicks: number;
}

export interface ChemlightState {
  id: string;
  x: number;
  z: number;
  elevation: Elevation;
  color: number;
  ticksLeft: number;
}

export interface HostageState {
  id: string;
  x: number;
  z: number;
  elevation: Elevation;
  bound: boolean;
  rescued: boolean;
  alive: boolean;
  hvtWounded: boolean;
  zipTied: boolean;
}

// ============================================================================
// Map & Entity Simulation State
// ============================================================================

export type TileKind =
  | 'OPEN'
  | 'WALL'
  | 'LOW_COVER'
  | 'ROOF_FLOOR'
  | 'ROOF_PARAPET'
  | 'COURTYARD'
  | 'INTERIOR';

export interface DoorState {
  id: string;
  tx: number;
  tz: number;
  orientation: 'NS' | 'EW';
  material: 'WOOD' | 'STEEL';
  hp: number;
  maxHp: number;
  state: 'CLOSED' | 'PEEKED' | 'OPEN' | 'BREACHED' | 'BLOWN_OFF';
}

export interface CoverProp {
  id: string;
  kind: 'SANDBAG' | 'CRATE' | 'BARRIER' | 'MARKET_STALL';
  x: number;
  z: number;
  elevation: Elevation;
  radius: number;
  hp: number;
  maxHp: number;
  destroyed: boolean;
  stage?: CoverStage;
}

export interface LadderNode {
  id: string;
  tx: number;
  tz: number;
  x: number;
  z: number;
  roofTx: number;
  roofTz: number;
  retracted?: boolean;
}

export interface MapLight {
  id: string;
  x: number;
  y: number;
  z: number;
  color: number;
  intensity: number;
  distance: number;
  kind: 'FLOOD' | 'TUNGSTEN' | 'FLARE';
  alive?: boolean;
  sectorId?: string;
}

export interface IedTrap {
  id: string;
  doorId: string;
  x: number;
  z: number;
  elevation: Elevation;
  armed: boolean;
  disarmed: boolean;
  detonated: boolean;
}

export type InteractableKind =
  | 'BREAKER_BOX'
  | 'SHUTTER_GATE'
  | 'ROOF_LADDER'
  | 'MOUNTED_MG';

export interface Interactable {
  id: string;
  kind: InteractableKind;
  x: number;
  z: number;
  tx: number;
  tz: number;
  elevation: Elevation;
  label: string;
  active: boolean; // BREAKER: powerOn; SHUTTER: closed; LADDER: deployed; MG: mounted
  sectorId?: string;
  ladderId?: string;
  orientation?: 'NS' | 'EW';
  facingYaw?: number;
  mountedByOpId?: string | null;
  overheat?: number; // 0..100 for MOUNTED_MG
  hp: number;
  maxHp: number;
  destroyed: boolean;
  transitionTicks?: number;
}

export type EnvHazardKind =
  | 'PROPANE_TANK'
  | 'FUEL_DRUM'
  | 'PARKED_CAR'
  | 'CONCEALMENT_HAZARD'
  | 'ROOF_DROP';

export interface EnvHazard {
  id: string;
  kind: EnvHazardKind;
  x: number;
  y: number;
  z: number;
  elevation: Elevation;
  hp: number;
  maxHp: number;
  state: 'INTACT' | 'TRIGGERED' | 'BURNING' | 'DETONATED';
  fuseTicks: number;
  vx: number;
  vz: number;
  alarmTicks: number;
  glassIntact?: boolean;
  dropTargetX?: number;
  dropTargetZ?: number;
}

export interface FirePool {
  id: string;
  x: number;
  z: number;
  elevation: Elevation;
  radius: number;
  ticksLeft: number;
}

export interface CasStrafeRun {
  id: string;
  playerId: string;
  startX: number;
  startZ: number;
  endX: number;
  endZ: number;
  countdownTicks: number; // 3.5s = 70 ticks
  activeTicks: number;    // 26 ticks strafing sweep
  progress: number;       // 0..1
}

export interface IllumFlare {
  id: string;
  x: number;
  y: number;
  z: number;
  ticksLeft: number;
  maxTicks: number;
}

export interface TechnicalVehicle {
  id: string;
  x: number;
  z: number;
  yaw: number;
  hp: number;
  maxHp: number;
  driverAlive: boolean;
  engineDisabled: boolean;
  breachedGate: boolean;
  burning: boolean;
  spline: Vec2[];
  splineIndex: number;
  speed: number;
  turretCooldownTicks: number;
}

export interface WallC4 {
  id: string;
  opId: string;
  tx: number;
  tz: number;
  x: number;
  z: number;
  dirX: number;
  dirZ: number;
  fuseTicks: number;
}

export interface HighlightMoment {
  tick: number;
  kind: 'DISMEMBERMENT' | 'CAPTAIN_HOP' | 'VBIED_BREACH';
  label: string;
}

export interface MapState {
  width: number;  // 30
  height: number; // 30
  ground: TileKind[]; // length 900
  roof: TileKind[];   // length 900 (OPEN means void / no roof)
  wallMaterials: TileMaterial[]; // length 900
  wallHp: number[];              // length 900
  wallRubble: boolean[];         // length 900
  doors: DoorState[];
  covers: CoverProp[];
  ladders: LadderNode[];
  lights: MapLight[];
  ieds: IedTrap[];
  spawnPoints: { x: number; z: number; elevation: Elevation }[];
  coopSpawnPoints: { x: number; z: number; elevation: Elevation }[];
  extractZone: { x: number; z: number; radius: number };
  intelPos?: { x: number; z: number; elevation: Elevation; secured: boolean };
  ammoCrate?: { x: number; z: number; elevation: Elevation; charges: number };
}

export interface Waypoint {
  x: number;
  z: number;
  elevation: Elevation;
}

export interface PendingOrder {
  kind: 'MOVE' | 'BREACH_FLASH' | 'SUPPRESS' | 'CLAYMORE' | 'DRAG' | 'WALL_C4' | 'INTERACT';
  x: number;
  z: number;
  elevation: Elevation;
  doorId?: string;
  targetOpId?: string;
  targetId?: string;
  tx?: number;
  tz?: number;
  dirX?: number;
  dirZ?: number;
  syncGroup?: SyncGroup;
}

export interface SimOperator {
  id: string;
  profileId: string;
  playerId: string;
  slotIndex: number; // 0..4 per player
  callsign: string;
  role: Role;
  weaponId: WeaponId;
  x: number;
  y: number;
  z: number;
  elevation: Elevation;
  yaw: number;
  aimSectorYaw: number | null;
  hp: number;
  maxHp: number;
  suppression: number; // 0..100
  healthState: HealthState;
  bleedTimerTicks: number;
  downedTimerTicks: number;
  stabilized: boolean;
  ammoInMag: number;
  reserveAmmo: number;
  reloadTicksLeft: number;
  fireCooldownTicks: number;
  smokesLeft: number;
  flashbangsLeft: number;
  claymoresLeft: number;
  overwatchActive: boolean;
  draggingOpId: string | null;
  draggedByOpId: string | null;
  inCover: boolean;
  pinnedTicks: number;
  path: Waypoint[];
  pendingOrder: PendingOrder | null;
  suppressTarget: { x: number; z: number; elevation: Elevation; ticksLeft: number } | null;
  stats: OperatorStats;
  kills: number;
  woundsTaken: number;
  rooftopKills: number;
  breachKills: number;
  closeKills: number;
  alliesSaved: number;
  survivedBlast: boolean;
  missingLimb: LimbTag;
  flashBlindTicks: number;
  muzzleFlashTicks: number;
  stridePhase: number;
  aiManaged: boolean; // True if owning player disconnected in co-op
  // Addendum #1 & #2 Per-Zone Trauma, Mag Rotation, Dust Jams & Tactical Support
  helmetIntact: boolean;
  lungTrauma: boolean;
  armWounded: boolean;
  legWounded: boolean;
  coughCooldownTicks: number;
  mags: number[];
  activeMagIdx: number;
  dustJamHeat: number;
  jamTicksLeft: number;
  usingSidearm: boolean;
  mountedMgId: string | null;
  casChargesLeft: number;
  supportChargesLeft: number;
  c4Left: number;
  heartRateBpm: number;
}

export interface SimEnemy {
  id: string;
  archetype: EnemyArchetype;
  weaponId: WeaponId;
  isHvt: boolean;
  x: number;
  y: number;
  z: number;
  elevation: Elevation;
  yaw: number;
  hp: number;
  maxHp: number;
  suppression: number;
  alive: boolean;
  ammoInMag: number;
  reloadTicksLeft: number;
  fireCooldownTicks: number;
  alertState: 'PATROL' | 'INVESTIGATE' | 'COMBAT' | 'SUPPRESSING';
  lastKnownTargetPos: { x: number; z: number; elevation: Elevation } | null;
  patrolPoints: Waypoint[];
  patrolIndex: number;
  path: Waypoint[];
  repathCooldown: number;
  flashBlindTicks: number;
  muzzleFlashTicks: number;
  missingLimb: LimbTag;
  stridePhase: number;
  spottedByPlayers: boolean;
  heardTicksLeft: number;
  lensGlintTicks?: number;
  /** S-Vest suicide rusher fuse/beep state */
  svestBeepTicks?: number;
  zipTied?: boolean;
}

export interface Projectile {
  id: string;
  ownerId: string;
  isOperator: boolean;
  weaponId: WeaponId;
  x: number;
  y: number;
  z: number;
  prevX: number;
  prevY: number;
  prevZ: number;
  vx: number;
  vy: number;
  vz: number;
  damage: number;
  suppression: number;
  blastRadius: number;
  ttlTicks: number;
  isRpg: boolean;
}

export interface SmokeCloud {
  id: string;
  x: number;
  z: number;
  elevation: Elevation;
  radius: number;
  ticksLeft: number;
  maxTicks: number;
  kind?: 'SMOKE' | 'MASONRY_DUST' | 'CONCEALMENT';
}

export interface Claymore {
  id: string;
  ownerId: string;
  playerId: string;
  x: number;
  z: number;
  elevation: Elevation;
  dirX: number;
  dirZ: number;
  armedTicksLeft: number;
  detonated: boolean;
}

export interface TacticalPing {
  id: string;
  playerId: string;
  x: number;
  z: number;
  elevation: Elevation;
  label: string;
  ticksLeft: number;
}

export interface ActiveExplosion {
  id: string;
  kind: 'RPG' | 'CLAYMORE' | 'BREACH' | 'FLASHBANG';
  x: number;
  y: number;
  z: number;
  radius: number;
  ticksLeft: number;
}

export interface AcousticRing {
  id: string;
  x: number;
  z: number;
  radius: number;
  ticksLeft: number;
  fromEnemy: boolean;
}

export type SimPhase = 'PLANNING' | 'LIVE' | 'EXTRACTING' | 'VICTORY' | 'DEFEAT';

export interface SimStats {
  shotsFired: number;
  hits: number;
  enemiesKilled: number;
  opsKia: number;
  breaches: number;
  alliesStabilized: number;
  dismemberments: number;
}

export interface SimState {
  tick: number;
  seed: number;
  rngState: number;
  mode: GameMode;
  scenarioName: string;
  phase: SimPhase;
  planningTicksLeft: number;
  objectiveTimerTicks: number;
  extractTimerTicks: number;
  wave: number;
  maxWaves: number;
  nextWaveTicks: number;
  coop: boolean;
  playerIds: string[];
  activeOpByPlayer: Record<string, string>;
  map: MapState;
  operators: SimOperator[];
  enemies: SimEnemy[];
  projectiles: Projectile[];
  smokes: SmokeCloud[];
  claymores: Claymore[];
  pings: TacticalPing[];
  explosions: ActiveExplosion[];
  acousticRings: AcousticRing[];
  goreEvents: GoreEvent[];
  audioEvents: AudioEvent[];
  matchEvents: MatchEvent[];
  stats: SimStats;
  hvtEliminated: boolean;
  intelSecured: boolean;
  extractCalled: boolean;
  nextEntitySeq: number;
  // Addendum #1 & #2 Deterministic Subsystems
  interactables: Interactable[];
  hazards: EnvHazard[];
  firePools: FirePool[];
  casRuns: CasStrafeRun[];
  flares: IllumFlare[];
  technicals: TechnicalVehicle[];
  wallC4Charges: WallC4[];
  intelBriefWarning: string | null;
  highlightTicks: HighlightMoment[];
  opforDelta: OpforMemory;
  // Cycle 6: Deterministic Air Support, Chaos Sim & Tactical Extras
  ac130Orbit: Ac130OrbitState | null;
  airstrikes: AirstrikeState[];
  isrDrone: IsrDroneState | null;
  mortarShells: MortarShellState[];
  ewJammers: EwJammerState[];
  chemlights: ChemlightState[];
  hostages: HostageState[];
  nextMortarTick: number;
  nextChemlightTick: number;
}

// ============================================================================
// Post-Mission & Network Lockstep Protocol
// ============================================================================

export interface MatchCommitPayload {
  roomId: string;
  playerId: string;
  mode: GameMode;
  scenarioName: string;
  outcome: 'VICTORY' | 'DEFEAT';
  finalHash: string;
  durationSec: number;
  enemiesEliminated: number;
  coop: boolean;
  opforDelta?: OpforMemory;
  operatorOutcomes: {
    profileId: string;
    kia: boolean;
    kills: number;
    woundsTaken: number;
    rooftopKills: number;
    breachKills: number;
    closeKills: number;
    alliesSaved: number;
    survivedBlast: boolean;
    pinnedTicks: number;
    kiaStory?: string;
    newTrait?: OperatorTrait;
  }[];
}

export type NetClientMessage =
  | { type: 'JOIN_ROOM'; roomId: string; playerId: string; roster: OperatorProfile[]; mode: GameMode; seed?: number }
  | { type: 'READY'; roomId: string; playerId: string }
  | { type: 'CMD'; roomId: string; playerId: string; command: SimCommand }
  | { type: 'HASH_CHECK'; roomId: string; playerId: string; tick: number; hash: string }
  | { type: 'REJOIN'; roomId: string; playerId: string; lastTick: number };

export type NetServerMessage =
  | { type: 'ROOM_STATE'; roomId: string; mode: GameMode; seed: number; players: string[]; started: boolean; rosters: Record<string, OperatorProfile[]> }
  | { type: 'MATCH_START'; roomId: string; mode: GameMode; seed: number; players: string[]; rosters: Record<string, OperatorProfile[]> }
  | { type: 'TURN_BATCH'; tick: number; commands: SimCommand[] }
  | { type: 'DESYNC_WARN'; tick: number; hashes: Record<string, string> }
  | { type: 'PLAYER_AI_TAKEOVER'; playerId: string; active: boolean }
  | { type: 'REJOIN_LOG'; fromTick: number; batches: { tick: number; commands: SimCommand[] }[] }
  | { type: 'ERROR'; message: string };

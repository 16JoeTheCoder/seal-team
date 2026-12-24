import traitsJson from '../data/traits.json' with { type: 'json' };
import { TICK_RATE } from '../sim/config.ts';
import type {
  BarracksState,
  MatchCommitPayload,
  OperatorProfile,
  OperatorTrait,
  Role,
  SimOperator,
  SimState,
  TraitDefinition,
} from '../sim/types.ts';

export const TRAIT_DEFINITIONS: TraitDefinition[] = traitsJson as TraitDefinition[];

const DEFAULT_ROSTER_SEEDS: {
  callsign: string;
  fullName: string;
  role: Role;
}[] = [
  { callsign: 'NOMAD', fullName: 'Cpt. Marcus Vance', role: 'CAPTAIN' },
  { callsign: 'REAPER', fullName: 'Sgt. Elena Rostova', role: 'POINTMAN' },
  { callsign: 'HAMMER', fullName: 'Cpl. Darius Cole', role: 'BREACHER' },
  { callsign: 'DOC', fullName: 'HM1 Mateo Morales', role: 'MEDIC' },
  { callsign: 'SPECTRE', fullName: 'SSgt. Owen Brooks', role: 'OVERWATCH' },
  { callsign: 'VANGUARD', fullName: 'Lt. Jonah Hale', role: 'CAPTAIN' },
  { callsign: 'BLITZ', fullName: 'Sgt. Nadia Farah', role: 'POINTMAN' },
  { callsign: 'SLEDGE', fullName: 'Cpl. Viktor Novak', role: 'BREACHER' },
  { callsign: 'ANGEL', fullName: 'HM2 Clara Lind', role: 'MEDIC' },
  { callsign: 'GHOST', fullName: 'SSgt. Tariq Haddad', role: 'OVERWATCH' },
];

const ROOKIE_CALLSIGNS = [
  'VIPER',
  'JACKAL',
  'ANVIL',
  'RAVEN',
  'COBRA',
  'HOUND',
  'TALON',
  'SABER',
  'ECHO',
  'KESTREL',
  'IRON',
  'DRIFT',
];

const ROOKIE_NAMES = [
  'Pfc. Devon Reyes',
  'Spc. Liam Mercer',
  'Cpl. Samira Haddad',
  'Sgt. Cole Whitaker',
  'Spc. Henrik Solberg',
  'Pfc. Maya Sato',
  'Cpl. Roman Kovač',
  'Sgt. Isaac Boone',
];

const ROLES_CYCLE: Role[] = ['CAPTAIN', 'POINTMAN', 'BREACHER', 'MEDIC', 'OVERWATCH'];

export function createDefaultBarracks(playerId: string): BarracksState {
  const roster: OperatorProfile[] = DEFAULT_ROSTER_SEEDS.map((s, idx) => ({
    id: `${playerId}_op_${idx + 1}`,
    callsign: s.callsign,
    fullName: s.fullName,
    role: s.role,
    status: 'ALIVE',
    missionsSurvived: 0,
    kills: 0,
    woundsSustained: 0,
    stats: {
      aim: s.role === 'OVERWATCH' ? 1.12 : s.role === 'POINTMAN' ? 1.04 : 1.0,
      reload: s.role === 'BREACHER' ? 1.08 : 1.0,
      composure: s.role === 'CAPTAIN' ? 1.1 : s.role === 'MEDIC' ? 1.06 : 1.0,
      moveSpeed: s.role === 'POINTMAN' ? 1.08 : s.role === 'MEDIC' ? 1.05 : 1.0,
    },
    traits: [],
  }));

  return {
    playerId,
    unitName: 'TF SANDLINE // DET-A',
    maxSlots: 10,
    roster,
    memorial: [],
    missionHistory: [],
    opforMemory: {
      doorBreachCounts: {},
      rooftopKillCount: 0,
      smokeUsageCount: 0,
      nightSilentKills: 0,
    },
  };
}

export function createRookieOperator(barracks: BarracksState, preferredRole?: Role): OperatorProfile {
  const existingCount = barracks.roster.length + barracks.memorial.length;
  const usedCallsigns = new Set([
    ...barracks.roster.map((o) => o.callsign),
    ...barracks.memorial.map((o) => o.callsign),
  ]);
  const callsign =
    ROOKIE_CALLSIGNS.find((c) => !usedCallsigns.has(c)) ??
    `ROOK-${existingCount + 1}`;
  const fullName = ROOKIE_NAMES[existingCount % ROOKIE_NAMES.length];
  const role = preferredRole ?? ROLES_CYCLE[existingCount % ROLES_CYCLE.length];

  return {
    id: `${barracks.playerId}_op_${existingCount + 1}_${Date.now().toString(36).slice(-3)}`,
    callsign,
    fullName,
    role,
    status: 'ALIVE',
    missionsSurvived: 0,
    kills: 0,
    woundsSustained: 0,
    stats: {
      aim: 0.96,
      reload: 0.96,
      composure: 0.95,
      moveSpeed: 1.0,
    },
    traits: [],
  };
}

function hashSeed(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function renderStory(
  template: string,
  ctx: { callsign: string; mission: string; ally: string; count: number }
): string {
  return template
    .replaceAll('{callsign}', ctx.callsign)
    .replaceAll('{mission}', ctx.mission)
    .replaceAll('{ally}', ctx.ally)
    .replaceAll('{count}', String(ctx.count));
}

export function pickPostMissionTrait(
  op: SimOperator,
  profile: OperatorProfile,
  state: SimState,
  dateIso: string,
  usedInMission: Set<string> = new Set()
): OperatorTrait | undefined {
  const owned = new Set(profile.traits.map((t) => t.id));
  const kiaEvent = state.matchEvents.find((e) => e.kind === 'OP_KIA' && e.opId !== op.id);
  const savedEvent = state.matchEvents.find(
    (e) => e.kind === 'OP_STABILIZED' && e.opId === op.id
  );
  const witnessedDismember = state.matchEvents.some(
    (e) => e.kind === 'OP_DISMEMBER_WITNESS' && e.opId === op.id
  );

  // Ordered deterministic incident triggers (role-aware & diversified across squad)
  const candidateIds: string[] = [];
  if (op.survivedBlast) candidateIds.push('SHELL_SHOCKED');
  if (op.alliesSaved > 0) candidateIds.push('COMBAT_SURGEON');
  if (op.rooftopKills >= 1) candidateIds.push('ROOFTOP_GHOST');
  if (op.breachKills >= 1) candidateIds.push('BREACH_BREAKER');
  if (op.kills >= 3) candidateIds.push('COLD_BLOODED');
  if (op.woundsTaken >= 2) candidateIds.push('SHRAPNEL_LIMP');
  if (op.pinnedTicks >= 120) candidateIds.push('HYPERVIGILANT', 'IRON_NERVES');
  if (witnessedDismember) candidateIds.push('TUNNEL_VISION');
  if (op.closeKills >= 1) candidateIds.push('POINTMAN_INSTINCT', 'TRIGGER_HAPPY');
  if (kiaEvent) candidateIds.push('SURVIVORS_GUILT');
  if (state.mode === 'NIGHT_RAID') candidateIds.push('NIGHT_TERRORS');

  // Role-flavored deterministic fallbacks so each survivor earns a distinct record
  const rolePool: Record<Role, string[]> = {
    CAPTAIN: ['IRON_NERVES', 'SURVIVORS_GUILT', 'COLD_BLOODED', 'PHANTOM_SIRENS'],
    POINTMAN: ['POINTMAN_INSTINCT', 'TRIGGER_HAPPY', 'HYPERVIGILANT', 'COLD_BLOODED'],
    BREACHER: ['BREACH_BREAKER', 'TUNNEL_VISION', 'SHELL_SHOCKED', 'IRON_NERVES'],
    MEDIC: ['COMBAT_SURGEON', 'PHANTOM_SIRENS', 'NIGHT_TERRORS', 'IRON_NERVES'],
    OVERWATCH: ['ROOFTOP_GHOST', 'HYPERVIGILANT', 'COLD_BLOODED', 'NIGHT_TERRORS'],
  };
  const pool = rolePool[op.role];
  const offset = hashSeed(`${state.seed}_${op.profileId}_${state.tick}`) % pool.length;
  for (let i = 0; i < pool.length; i++) {
    candidateIds.push(pool[(offset + i) % pool.length]);
  }

  // Prefer a trait neither owned by this op nor already handed to a squadmate in this mission
  const chosenId =
    candidateIds.find((id) => !owned.has(id) && !usedInMission.has(id)) ??
    candidateIds.find((id) => !owned.has(id));
  if (!chosenId) return undefined;
  usedInMission.add(chosenId);
  const def = TRAIT_DEFINITIONS.find((t) => t.id === chosenId);
  if (!def) return undefined;

  const allyName =
    savedEvent?.allyCallsign ?? kiaEvent?.opCallsign ?? 'their wingman';
  const story = renderStory(def.storyTemplate, {
    callsign: op.callsign,
    mission: state.scenarioName,
    ally: allyName,
    count: Math.max(1, op.kills),
  });

  return {
    id: def.id,
    name: def.name,
    kind: def.kind,
    statMods: { ...def.statMods },
    story,
    missionName: state.scenarioName,
    dateIso,
  };
}

export interface DebriefSummary {
  outcome: 'VICTORY' | 'DEFEAT';
  scenarioName: string;
  survivors: number;
  kiaCount: number;
  enemiesEliminated: number;
  durationSec: number;
  finalHash: string;
  kiaEntries: { callsign: string; fullName: string; role: Role; kiaStory: string }[];
  traitGains: { callsign: string; trait: OperatorTrait }[];
  veteranUpgrades: { callsign: string; kills: number; missionsSurvived: number }[];
}

export function buildMatchCommitPayload(
  barracks: BarracksState,
  state: SimState,
  playerId: string,
  finalHash: string,
  roomId = 'solo'
): MatchCommitPayload {
  const dateIso = new Date().toISOString().slice(0, 10);
  const playerOps = state.operators.filter((o) => o.playerId === playerId);
  const outcome: 'VICTORY' | 'DEFEAT' = state.phase === 'VICTORY' ? 'VICTORY' : 'DEFEAT';

  const usedTraitsInMission = new Set<string>();
  const operatorOutcomes = playerOps.map((op) => {
    const profile = barracks.roster.find((r) => r.id === op.profileId);
    const kia = op.healthState === 'KIA';
    const kiaEv = state.matchEvents.find((e) => e.kind === 'OP_KIA' && e.opId === op.id);
    const kiaStory = kia
      ? kiaEv?.detail ?? `Killed in action during ${state.scenarioName}.`
      : undefined;
    const newTrait =
      !kia && profile
        ? pickPostMissionTrait(op, profile, state, dateIso, usedTraitsInMission)
        : undefined;

    return {
      profileId: op.profileId,
      kia,
      kills: op.kills,
      woundsTaken: op.woundsTaken,
      rooftopKills: op.rooftopKills,
      breachKills: op.breachKills,
      closeKills: op.closeKills,
      alliesSaved: op.alliesSaved,
      survivedBlast: op.survivedBlast,
      pinnedTicks: op.pinnedTicks,
      kiaStory,
      newTrait,
    };
  });

  return {
    roomId,
    playerId,
    mode: state.mode,
    scenarioName: state.scenarioName,
    outcome,
    finalHash,
    durationSec: Math.max(1, Math.round(state.tick / TICK_RATE)),
    enemiesEliminated: state.stats.enemiesKilled,
    coop: state.coop,
    opforDelta: state.opforDelta,
    operatorOutcomes,
  };
}

export function applyCommitPayloadToBarracks(
  barracks: BarracksState,
  payload: MatchCommitPayload
): { updated: BarracksState; debrief: DebriefSummary } {
  const cloned: BarracksState = JSON.parse(JSON.stringify(barracks)) as BarracksState;
  const kiaEntries: DebriefSummary['kiaEntries'] = [];
  const traitGains: DebriefSummary['traitGains'] = [];
  const veteranUpgrades: DebriefSummary['veteranUpgrades'] = [];

  let survivors = 0;
  let kiaCount = 0;

  for (const res of payload.operatorOutcomes) {
    const idx = cloned.roster.findIndex((r) => r.id === res.profileId);
    if (idx === -1) continue;
    const prof = cloned.roster[idx];
    prof.kills += res.kills;
    prof.woundsSustained += res.woundsTaken;

    if (res.kia) {
      kiaCount++;
      prof.status = 'KIA';
      prof.kiaStory =
        res.kiaStory ?? `Killed in action during ${payload.scenarioName}.`;
      cloned.memorial.unshift(prof);
      cloned.roster.splice(idx, 1);
      kiaEntries.push({
        callsign: prof.callsign,
        fullName: prof.fullName,
        role: prof.role,
        kiaStory: prof.kiaStory,
      });
    } else {
      survivors++;
      prof.missionsSurvived += 1;
      // Veteran stat growth per survived mission
      prof.stats.aim = Number(Math.min(1.4, prof.stats.aim + 0.03 + res.kills * 0.008).toFixed(3));
      prof.stats.reload = Number(Math.min(1.38, prof.stats.reload + 0.025).toFixed(3));
      prof.stats.composure = Number(Math.min(1.4, prof.stats.composure + 0.03).toFixed(3));
      prof.stats.moveSpeed = Number(Math.min(1.26, prof.stats.moveSpeed + 0.015).toFixed(3));

      if (res.newTrait && !prof.traits.some((t) => t.id === res.newTrait!.id)) {
        prof.traits.push(res.newTrait);
        traitGains.push({ callsign: prof.callsign, trait: res.newTrait });
      }
      veteranUpgrades.push({
        callsign: prof.callsign,
        kills: res.kills,
        missionsSurvived: prof.missionsSurvived,
      });
    }
  }

  cloned.missionHistory.unshift({
    id: `mis_${Date.now().toString(36)}`,
    mode: payload.mode,
    scenarioName: payload.scenarioName,
    dateIso: new Date().toISOString().slice(0, 10),
    outcome: payload.outcome,
    survivors,
    kiaCount,
    enemiesEliminated: payload.enemiesEliminated,
    durationSec: payload.durationSec,
    coop: payload.coop,
    finalHash: payload.finalHash,
  });
  cloned.missionHistory = cloned.missionHistory.slice(0, 25);

  // Persist cross-mission Adaptive OpFor Memory
  if (!cloned.opforMemory) {
    cloned.opforMemory = {
      doorBreachCounts: {},
      rooftopKillCount: 0,
      smokeUsageCount: 0,
      nightSilentKills: 0,
    };
  }
  if (payload.opforDelta) {
    for (const [doorKey, count] of Object.entries(payload.opforDelta.doorBreachCounts ?? {})) {
      cloned.opforMemory.doorBreachCounts[doorKey] =
        (cloned.opforMemory.doorBreachCounts[doorKey] ?? 0) + count;
    }
    cloned.opforMemory.rooftopKillCount += payload.opforDelta.rooftopKillCount ?? 0;
    cloned.opforMemory.smokeUsageCount += payload.opforDelta.smokeUsageCount ?? 0;
    cloned.opforMemory.nightSilentKills += payload.opforDelta.nightSilentKills ?? 0;
  }

  return {
    updated: cloned,
    debrief: {
      outcome: payload.outcome,
      scenarioName: payload.scenarioName,
      survivors,
      kiaCount,
      enemiesEliminated: payload.enemiesEliminated,
      durationSec: payload.durationSec,
      finalHash: payload.finalHash,
      kiaEntries,
      traitGains,
      veteranUpgrades,
    },
  };
}

// ============================================================================
// Barracks Repository (LocalStorage + Remote Bun HTTP/SQLite)
// ============================================================================

export interface BarracksRepository {
  load(playerId: string): Promise<BarracksState>;
  save(state: BarracksState): Promise<void>;
  recruit(playerId: string, role?: Role): Promise<BarracksState>;
  commitMatch(
    current: BarracksState,
    payload: MatchCommitPayload
  ): Promise<{ updated: BarracksState; debrief: DebriefSummary }>;
}

const STORAGE_PREFIX = 'sandline_barracks_v1_';

export class LocalBarracksRepository implements BarracksRepository {
  async load(playerId: string): Promise<BarracksState> {
    try {
      const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${playerId}`);
      if (raw) {
        const parsed = JSON.parse(raw) as BarracksState;
        if (parsed && Array.isArray(parsed.roster)) return parsed;
      }
    } catch {
      // ignore storage errors
    }
    const fresh = createDefaultBarracks(playerId);
    await this.save(fresh);
    return fresh;
  }

  async save(state: BarracksState): Promise<void> {
    try {
      window.localStorage.setItem(
        `${STORAGE_PREFIX}${state.playerId}`,
        JSON.stringify(state)
      );
    } catch {
      // ignore storage errors
    }
  }

  async recruit(playerId: string, role?: Role): Promise<BarracksState> {
    const state = await this.load(playerId);
    if (state.roster.length < state.maxSlots) {
      state.roster.push(createRookieOperator(state, role));
      await this.save(state);
    }
    return state;
  }

  async commitMatch(
    current: BarracksState,
    payload: MatchCommitPayload
  ): Promise<{ updated: BarracksState; debrief: DebriefSummary }> {
    const res = applyCommitPayloadToBarracks(current, payload);
    await this.save(res.updated);
    return res;
  }
}

export class RemoteBarracksRepository implements BarracksRepository {
  private fallback = new LocalBarracksRepository();
  private baseUrl: string;
  constructor(baseUrl = '') {
    this.baseUrl = baseUrl;
  }

  async load(playerId: string): Promise<BarracksState> {
    try {
      const res = await fetch(`${this.baseUrl}/api/barracks/${encodeURIComponent(playerId)}`);
      if (res.ok) {
        const data = (await res.json()) as BarracksState;
        await this.fallback.save(data);
        return data;
      }
    } catch {
      // offline fallback
    }
    return this.fallback.load(playerId);
  }

  async save(state: BarracksState): Promise<void> {
    await this.fallback.save(state);
  }

  async recruit(playerId: string, role?: Role): Promise<BarracksState> {
    try {
      const res = await fetch(
        `${this.baseUrl}/api/barracks/${encodeURIComponent(playerId)}/recruit`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ role }),
        }
      );
      if (res.ok) {
        const data = (await res.json()) as BarracksState;
        await this.fallback.save(data);
        return data;
      }
    } catch {
      // offline fallback
    }
    return this.fallback.recruit(playerId, role);
  }

  async commitMatch(
    current: BarracksState,
    payload: MatchCommitPayload
  ): Promise<{ updated: BarracksState; debrief: DebriefSummary }> {
    const localRes = applyCommitPayloadToBarracks(current, payload);
    try {
      const res = await fetch(`${this.baseUrl}/api/match/commit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        const body = (await res.json()) as { committed?: boolean; barracks?: BarracksState };
        if (body.barracks) {
          await this.fallback.save(body.barracks);
          return { updated: body.barracks, debrief: localRes.debrief };
        }
      }
    } catch {
      // offline fallback
    }
    await this.fallback.save(localRes.updated);
    return localRes;
  }
}

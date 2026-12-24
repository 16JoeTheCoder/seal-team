import './styles.css';
import { CombatAudioSynth } from './audio/synth';
import {
  buildMatchCommitPayload,
  LocalBarracksRepository,
  RemoteBarracksRepository,
} from './meta/barracks';
import { CoopNetClient } from './net/client';
import { TacticalScene } from './render/scene';
import { FIXED_DT } from './sim/config';
import {
  applyDamageToEnemy,
  applyDamageToOperator,
  createSimState,
  damageEnvHazard,
  damageWallTile,
  setPlayerAiTakeover,
  shootLightFixture,
  spawnDefendTechnical,
  stepSim,
  triggerBreakerSector,
  triggerWeaponJam,
} from './sim/engine';
import { isWallIntact, tileToWorld } from './sim/maps';
import { damageEwJammer } from './sim/airSupport';
import { computeStateHash } from './sim/prng';
import type {
  BarracksState,
  GameMode,
  GoreMode,
  OperatorProfile,
  OpforMemory,
  SimCommand,
  SimState,
} from './sim/types';
import { BarracksUI } from './ui/barracksUI';
import { MissionHUD, type OrderTool } from './ui/hud';
import type { HudPolishAPI, PortraitPreviewAPI } from './ui/polishContracts';
import { createPortraitPreview } from './ui/portraitPreview';
import { createHudPolish } from './ui/tacticalHudPolish';

// ============================================================================
// SANDLINE: BLACK DUST — Main Application Orchestrator
// ============================================================================

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type SimCommandInput = DistributiveOmit<SimCommand, 'tick' | 'playerId'>;

const PLAYER_ID_KEY = 'sandline_player_id_v1';

function getOrCreatePlayerId(): string {
  try {
    const existing = window.localStorage.getItem(PLAYER_ID_KEY);
    if (existing) return existing;
    const fresh = `p_${Math.random().toString(36).slice(2, 8)}`;
    window.localStorage.setItem(PLAYER_ID_KEY, fresh);
    return fresh;
  } catch {
    return 'p_local';
  }
}

interface MatchTape {
  seed: number;
  mode: GameMode;
  playerSquads: { playerId: string; squad: OperatorProfile[] }[];
  opforMemory?: OpforMemory;
  commandsByTick: Map<number, SimCommand[]>;
  endTick: number;
  highlightTick: number;
}

class SandlineApp {
  private playerId = getOrCreatePlayerId();
  private localRepo = new LocalBarracksRepository();
  private remoteRepo = new RemoteBarracksRepository();
  private scene: TacticalScene;
  private audio = new CombatAudioSynth();
  private barracksUI: BarracksUI;
  private portraitPreview: PortraitPreviewAPI;
  private hud: MissionHUD;
  private hudPolish: HudPolishAPI;
  private hudContainer!: HTMLElement;
  private net: CoopNetClient;

  private barracks!: BarracksState;
  private simState: SimState | null = null;
  private coopActive = false;
  private coopRoomId = 'solo';
  private pendingLocalCommands: SimCommand[] = [];
  private netTurnQueue = new Map<number, SimCommand[]>();

  // Deterministic After-Action Tape Recorder & Replay Player
  private currentTape: MatchTape | null = null;
  private lastCompletedTape: MatchTape | null = null;
  private replayState: SimState | null = null;
  private replayActive = false;
  private replayPaused = false;
  private replaySlowMo = false;
  private replayStartTick = 0;
  private replayAccumulator = 0;
  private replayBarEl!: HTMLElement;
  private replayScrubEl!: HTMLInputElement;
  private replayStatusEl!: HTMLElement;
  private casDragStart: { x: number; z: number } | null = null;
  private lastKeyRTime = 0;
  private lastDigitIdx = -1;
  private lastDigitTime = 0;

  private orderTool: OrderTool = 'DEFAULT';
  private goreMode: GoreMode = 'BRUTAL';
  private ac130Caliber: '25MM' | '40MM' | '105MM' = '105MM';

  // Camera input state
  private keysHeld = new Set<string>();
  private middleDragging = false;
  private lastMouseX = 0;
  private lastMouseY = 0;

  // Fixed-step loop
  private accumulator = 0;
  private lastFrameTime = performance.now();
  private missionFinalized = false;

  constructor() {
    const viewportEl = document.getElementById('viewport')!;
    const uiRoot = document.getElementById('ui-root')!;

    const barracksContainer = document.createElement('div');
    barracksContainer.className = 'barracks-root';
    uiRoot.appendChild(barracksContainer);

    const hudContainer = document.createElement('div');
    hudContainer.className = 'hud-root';
    hudContainer.style.display = 'none';
    uiRoot.appendChild(hudContainer);
    this.hudContainer = hudContainer;

    this.replayBarEl = document.createElement('div');
    this.replayBarEl.className = 'replay-bar';
    this.replayBarEl.setAttribute('data-testid', 'replay-bar');
    this.replayBarEl.innerHTML = `
      <span class="replay-tag">● AFTER-ACTION TAPE</span>
      <button class="btn-secondary btn-sm" data-rep="toggle" data-testid="replay-toggle">PAUSE</button>
      <button class="btn-secondary btn-sm" data-rep="slow" data-testid="replay-slow">0.5× SLOW-MO</button>
      <input type="range" class="replay-scrub" min="0" max="240" value="0" data-rep="scrub" />
      <span class="hash-tag" data-rep="status">0.0s</span>
      <button class="btn-primary btn-sm" data-rep="exit" data-testid="replay-exit">BACK TO DEBRIEF</button>
    `;
    uiRoot.appendChild(this.replayBarEl);
    this.replayScrubEl = this.replayBarEl.querySelector<HTMLInputElement>('[data-rep="scrub"]')!;
    this.replayStatusEl = this.replayBarEl.querySelector<HTMLElement>('[data-rep="status"]')!;
    this.replayBarEl.querySelector('[data-rep="toggle"]')!.addEventListener('click', (e) => {
      this.replayPaused = !this.replayPaused;
      (e.target as HTMLElement).textContent = this.replayPaused ? 'PLAY' : 'PAUSE';
    });
    this.replayBarEl.querySelector('[data-rep="slow"]')!.addEventListener('click', (e) => {
      this.replaySlowMo = !this.replaySlowMo;
      (e.target as HTMLElement).textContent = this.replaySlowMo ? '1.0× NORMAL' : '0.5× SLOW-MO';
    });
    this.replayScrubEl.addEventListener('input', () => {
      this.seekReplayToTick(Number(this.replayScrubEl.value));
    });
    this.replayBarEl.querySelector('[data-rep="exit"]')!.addEventListener('click', () => {
      this.stopAfterActionReplay();
    });

    this.scene = new TacticalScene(viewportEl);

    this.portraitPreview = createPortraitPreview();

    this.barracksUI = new BarracksUI(barracksContainer, {
      onDeploySolo: (mode, selectedIds) => this.startSoloMission(mode, selectedIds),
      onJoinCoop: (roomId, mode, selectedIds) => this.joinCoopRoom(roomId, mode, selectedIds),
      onReadyCoop: () => this.net.sendReady(),
      onRecruit: () => void this.handleRecruit(),
      onCloseDebrief: () => {
        this.stopAfterActionReplay();
        this.barracksUI.clearDebrief();
        this.barracksUI.setVisible(true);
      },
      onWatchTape: () => this.startAfterActionReplay(),
    });
    this.barracksUI.setPortraitPreview(this.portraitPreview);

    this.hud = new MissionHUD(hudContainer, {
      onReadyLive: () => this.enqueueCommand({ type: 'START_LIVE' }),
      onSelectOp: (opId) => this.selectOperator(opId),
      onSetOrderTool: (tool) => {
        this.orderTool = tool;
        this.hud.setOrderTool(tool);
      },
      onToggleNvg: () => this.toggleNvg(),
      onToggleOverwatch: () => {
        if (!this.simState) return;
        const opId = this.simState.activeOpByPlayer[this.playerId];
        if (opId) this.enqueueCommand({ type: 'TOGGLE_OVERWATCH', opId });
      },
      onInteractEnv: () => {
        if (!this.simState) return;
        const opId = this.simState.activeOpByPlayer[this.playerId];
        this.dragNearestDowned();
        this.enqueueCommand({ type: 'INTERACT_ENV', opId });
      },
      onDragNearestDowned: () => this.dragNearestDowned(),
      onCallExtract: () => this.enqueueCommand({ type: 'CALL_EXTRACT' }),
      onToggleGore: () => this.toggleGoreMode(),
      onToggleMute: () => this.toggleMute(),
      onAbortMission: () => void this.concludeMission(true),
    });

    this.hudPolish = createHudPolish();

    this.net = new CoopNetClient({
      onRoomState: (msg) => {
        this.barracksUI.setCoopStatus(
          `ROOM ${msg.roomId} — ${msg.players.length}/2 PLAYERS CONNECTED`,
          msg.players
        );
      },
      onMatchStart: (msg) => {
        this.startCoopMission(msg.roomId, msg.mode, msg.seed, msg.players, msg.rosters);
      },
      onTurnBatch: (tick, commands) => {
        this.netTurnQueue.set(tick, commands);
      },
      onAiTakeover: (pid, active) => {
        if (this.simState) setPlayerAiTakeover(this.simState, pid, active);
      },
      onStatus: (text) => {
        this.barracksUI.setCoopStatus(text);
      },
    });

    this.bindInputs();
    this.installDebugHook();
    void this.boot();
  }

  private get activeRepo() {
    return this.coopActive || window.location.search.includes('server=1')
      ? this.remoteRepo
      : this.localRepo;
  }

  private async boot(): Promise<void> {
    this.barracks = await this.activeRepo.load(this.playerId);
    this.barracksUI.setBarracks(this.barracks);
    this.barracksUI.setVisible(true);

    // Pre-render live desert map backdrop behind Barracks for immediate visual richness
    const previewState = createSimState({
      seed: 2026,
      mode: 'RAID',
      playerSquads: [{ playerId: this.playerId, squad: this.barracks.roster.slice(0, 5) }],
      skipPlanning: false,
    });
    this.scene.loadMap(previewState);
    this.scene.syncAndRender(previewState, this.playerId, 0.016);

    requestAnimationFrame((t) => this.loop(t));
  }

  private async handleRecruit(): Promise<void> {
    this.barracks = await this.activeRepo.recruit(this.playerId);
    this.barracksUI.setBarracks(this.barracks);
  }

  private startSoloMission(mode: GameMode, selectedIds: string[]): void {
    this.audio.unlock();
    this.scene.occludedFoley.unlock();
    const squad = this.barracks.roster.filter((o) => selectedIds.includes(o.id));
    if (squad.length === 0) return;

    this.coopActive = false;
    this.coopRoomId = 'solo';
    this.missionFinalized = false;
    this.pendingLocalCommands = [];
    this.orderTool = 'DEFAULT';

    const seed = (Date.now() & 0xfffffff) ^ 0x5a17d;
    const playerSquads = [{ playerId: this.playerId, squad: JSON.parse(JSON.stringify(squad)) as OperatorProfile[] }];
    const opforMemory = this.barracks.opforMemory
      ? (JSON.parse(JSON.stringify(this.barracks.opforMemory)) as OpforMemory)
      : undefined;

    this.currentTape = {
      seed,
      mode,
      playerSquads,
      opforMemory,
      commandsByTick: new Map(),
      endTick: 0,
      highlightTick: 0,
    };

    this.simState = createSimState({
      seed,
      mode,
      playerSquads,
      skipPlanning: false,
      opforMemory,
    });

    this.scene.loadMap(this.simState);
    this.barracksUI.setVisible(false);
    this.hud.reset();
    this.hud.setVisible(true);
    this.hudPolish.attach(this.hudContainer);
    this.hud.setOrderTool('DEFAULT');
    this.hud.setNvgState(false);
    this.hud.pushAudioEvents(
      this.simState.audioEvents,
      this.simState.activeOpByPlayer[this.playerId]
    );
    this.hud.update(this.simState, this.playerId, true);
  }

  private joinCoopRoom(roomId: string, mode: GameMode, selectedIds: string[]): void {
    this.audio.unlock();
    this.scene.occludedFoley.unlock();
    const squad = this.barracks.roster.filter((o) => selectedIds.includes(o.id));
    this.net.connect(roomId, this.playerId, squad, mode);
  }

  private startCoopMission(
    roomId: string,
    mode: GameMode,
    seed: number,
    players: string[],
    rosters: Record<string, OperatorProfile[]>
  ): void {
    this.coopActive = true;
    this.coopRoomId = roomId;
    this.missionFinalized = false;
    this.pendingLocalCommands = [];
    this.netTurnQueue.clear();
    this.orderTool = 'DEFAULT';

    const playerSquads = players.map((pid) => ({
      playerId: pid,
      squad: rosters[pid] ?? this.barracks.roster.slice(0, 5),
    }));

    this.simState = createSimState({
      seed,
      mode,
      playerSquads,
      skipPlanning: false,
    });
    this.scene.loadMap(this.simState);
    this.barracksUI.setVisible(false);
    this.hud.reset();
    this.hud.setVisible(true);
    this.hudPolish.attach(this.hudContainer);
    this.hud.setNvgState(false);
    this.hud.pushAudioEvents(
      this.simState.audioEvents,
      this.simState.activeOpByPlayer[this.playerId]
    );
    this.hud.update(this.simState, this.playerId, true);
  }

  private enqueueCommand(partial: SimCommandInput): void {
    if (!this.simState) return;
    const cmd = {
      ...partial,
      tick: this.simState.tick + 1,
      playerId: this.playerId,
    } as SimCommand;

    if (this.coopActive && this.net.isConnected()) {
      this.net.sendCommand(cmd);
    } else {
      this.pendingLocalCommands.push(cmd);
    }
  }

  private selectOperator(opId: string): void {
    if (!this.simState) return;
    const op = this.simState.operators.find(
      (o) => o.id === opId && o.playerId === this.playerId && o.healthState !== 'KIA'
    );
    if (!op) return;
    this.enqueueCommand({ type: 'SELECT_ACTIVE_OP', opId });
    this.scene.focusCameraOn(op.x, op.z, false);
  }

  private dragNearestDowned(): void {
    if (!this.simState) return;
    const activeId = this.simState.activeOpByPlayer[this.playerId];
    const activeOp = this.simState.operators.find((o) => o.id === activeId);
    const downed = this.simState.operators.find(
      (o) => o.playerId === this.playerId && o.healthState === 'DOWNED'
    );
    if (activeOp && downed && activeOp.id !== downed.id) {
      this.enqueueCommand({
        type: 'DRAG_ALLY',
        medicId: activeOp.id,
        targetOpId: downed.id,
        destX: activeOp.x,
        destZ: activeOp.z,
      });
    }
  }

  private toggleNvg(): void {
    const mode = this.scene.cycleOpticMode();
    this.hud.setNvgState(mode !== 'OFF', mode);
  }

  private toggleGoreMode(): void {
    this.goreMode = this.goreMode === 'BRUTAL' ? 'REDUCED' : 'BRUTAL';
    this.scene.setGoreMode(this.goreMode);
    this.hud.setGoreMode(this.goreMode);
  }

  private toggleMute(): void {
    const next = !this.audio.isMuted();
    this.audio.setMuted(next);
    this.scene.occludedFoley.setMuted(next);
    this.hud.setMuted(next);
  }

  private async concludeMission(aborted = false): Promise<void> {
    if (!this.simState || this.missionFinalized) return;
    this.missionFinalized = true;
    const st = this.simState;
    if (aborted && st.phase !== 'VICTORY' && st.phase !== 'DEFEAT') {
      const anyAlive = st.operators.some(
        (o) => o.playerId === this.playerId && o.healthState !== 'KIA'
      );
      st.phase = anyAlive ? 'VICTORY' : 'DEFEAT';
    }

    const finalHash = computeStateHash(st);
    if (this.currentTape) {
      this.currentTape.endTick = Math.max(1, st.tick);
      const lastHl = st.highlightTicks[st.highlightTicks.length - 1];
      this.currentTape.highlightTick = lastHl ? lastHl.tick : Math.max(0, st.tick - 120);
      this.lastCompletedTape = this.currentTape;
    }
    const payload = buildMatchCommitPayload(
      this.barracks,
      st,
      this.playerId,
      finalHash,
      this.coopRoomId
    );
    const { updated, debrief } = await this.activeRepo.commitMatch(this.barracks, payload);
    this.barracks = updated;
    this.simState = null;

    this.hud.setVisible(false);
    this.barracksUI.setVisible(true);
    this.barracksUI.showDebrief(debrief, updated);
  }

  // ==========================================================================
  // Deterministic Last-12s After-Action Tape Replay Player
  // ==========================================================================

  private startAfterActionReplay(): void {
    const tape = this.lastCompletedTape;
    if (!tape) return;
    this.replayActive = true;
    this.replayPaused = false;
    this.replaySlowMo = false;
    this.replayStartTick = Math.max(0, Math.min(tape.highlightTick - 40, tape.endTick - 240));
    if (this.replayStartTick < 0) this.replayStartTick = 0;

    this.barracksUI.setVisible(false);
    this.replayBarEl.style.display = 'flex';
    this.replayScrubEl.min = String(this.replayStartTick);
    this.replayScrubEl.max = String(Math.max(this.replayStartTick + 1, tape.endTick));
    this.seekReplayToTick(this.replayStartTick);
  }

  private seekReplayToTick(targetTick: number): void {
    const tape = this.lastCompletedTape;
    if (!tape) return;
    const st = createSimState({
      seed: tape.seed,
      mode: tape.mode,
      playerSquads: tape.playerSquads,
      skipPlanning: false,
      opforMemory: tape.opforMemory,
    });
    for (let t = 1; t <= targetTick; t++) {
      stepSim(st, tape.commandsByTick.get(t) ?? []);
    }
    this.replayState = st;
    this.scene.loadMap(st);
    this.scene.syncAndRender(st, this.playerId, 0.016);
    this.replayScrubEl.value = String(st.tick);
    this.replayStatusEl.textContent = `${(st.tick / 20).toFixed(1)}s / ${(tape.endTick / 20).toFixed(1)}s`;
  }

  private stopAfterActionReplay(): void {
    this.replayActive = false;
    this.replayState = null;
    this.replayBarEl.style.display = 'none';
    if (!this.simState) this.barracksUI.setVisible(true);
  }

  // ==========================================================================
  // Input Handling (Locked Isometric Pan/Zoom + Analytical Ray-Plane Orders)
  // ==========================================================================

  private bindInputs(): void {
    window.addEventListener('resize', () => this.scene.resize());

    window.addEventListener('keydown', (e) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      const code = e.code;
      this.keysHeld.add(code);

      if (!this.simState) return;
      this.audio.unlock();
      this.scene.occludedFoley.unlock();

      if (code === 'Space') {
        e.preventDefault();
        if (this.simState.phase === 'PLANNING') {
          this.enqueueCommand({ type: 'START_LIVE' });
        } else {
          this.scene.snapCameraToActive();
        }
      } else if (code >= 'Digit1' && code <= 'Digit5') {
        const idx = Number(code.slice(5)) - 1;
        const ops = this.simState.operators.filter((o) => o.playerId === this.playerId);
        if (ops[idx]) this.selectOperator(ops[idx].id);
        const now = performance.now();
        if (this.lastDigitIdx === idx && now - this.lastDigitTime < 420) {
          this.scene.snapCameraToActive();
        }
        this.lastDigitIdx = idx;
        this.lastDigitTime = now;
      } else if (code === 'KeyN') {
        this.toggleNvg();
      } else if (code === 'KeyQ') {
        this.orderTool = this.orderTool === 'BREACH' ? 'DEFAULT' : 'BREACH';
        this.hud.setOrderTool(this.orderTool);
      } else if (code === 'KeyU') {
        this.orderTool = this.orderTool === 'WALL_C4' ? 'DEFAULT' : 'WALL_C4';
        this.hud.setOrderTool(this.orderTool);
      } else if (code === 'KeyX') {
        this.orderTool = this.orderTool === 'CAS_STRAFE' ? 'DEFAULT' : 'CAS_STRAFE';
        this.hud.setOrderTool(this.orderTool);
      } else if (code === 'KeyB') {
        this.orderTool = this.orderTool === 'FLARE_SMOKE' ? 'DEFAULT' : 'FLARE_SMOKE';
        this.hud.setOrderTool(this.orderTool);
      } else if (code === 'KeyE') {
        this.orderTool = this.orderTool === 'SUPPRESS' ? 'DEFAULT' : 'SUPPRESS';
        this.hud.setOrderTool(this.orderTool);
      } else if (code === 'KeyC') {
        this.orderTool = this.orderTool === 'CLAYMORE' ? 'DEFAULT' : 'CLAYMORE';
        this.hud.setOrderTool(this.orderTool);
      } else if (code === 'KeyG') {
        this.orderTool = this.orderTool === 'SMOKE' ? 'DEFAULT' : 'SMOKE';
        this.hud.setOrderTool(this.orderTool);
      } else if (code === 'KeyV') {
        this.orderTool = this.orderTool === 'PING' ? 'DEFAULT' : 'PING';
        this.hud.setOrderTool(this.orderTool);
      } else if (code === 'KeyZ') {
        this.orderTool =
          this.orderTool === 'AIRSTRIKE_A10'
            ? 'AIRSTRIKE_JDAM'
            : this.orderTool === 'AIRSTRIKE_JDAM'
              ? 'DEFAULT'
              : 'AIRSTRIKE_A10';
        this.hud.setOrderTool(this.orderTool);
      } else if (code === 'KeyY') {
        if (!this.simState.ac130Orbit || !this.simState.ac130Orbit.active) {
          this.enqueueCommand({ type: 'CALL_AC130_ORBIT' });
          this.ac130Caliber = '105MM';
        } else if (this.orderTool !== 'AC130_FIRE') {
          this.orderTool = 'AC130_FIRE';
          this.hud.setOrderTool(this.orderTool);
        } else {
          this.ac130Caliber =
            this.ac130Caliber === '105MM'
              ? '25MM'
              : this.ac130Caliber === '25MM'
                ? '40MM'
                : '105MM';
        }
      } else if (code === 'KeyI') {
        this.orderTool = this.orderTool === 'ISR_DRONE' ? 'DEFAULT' : 'ISR_DRONE';
        this.hud.setOrderTool(this.orderTool);
      } else if (code === 'KeyF') {
        const opId = this.simState.activeOpByPlayer[this.playerId];
        const activeOp = this.simState.operators.find((o) => o.id === opId);
        const nearHvt =
          activeOp &&
          ((this.simState.hostages.some(
            (h) => h.hvtWounded && !h.zipTied && h.alive && Math.hypot(h.x - activeOp.x, h.z - activeOp.z) <= 4.2
          )) ||
            this.simState.enemies.some(
              (e) =>
                e.alive &&
                (e.isHvt || e.archetype === 'HVT') &&
                Math.hypot(e.x - activeOp.x, e.z - activeOp.z) <= 4.2
            ));
        if (nearHvt) {
          this.enqueueCommand({ type: 'ZIPTIE_HVT', opId });
        } else {
          this.dragNearestDowned();
          this.enqueueCommand({ type: 'INTERACT_ENV', opId });
        }
      } else if (code === 'KeyR') {
        const now = performance.now();
        if (now - this.lastKeyRTime < 420) {
          this.enqueueCommand({ type: 'AMMO_CHECK', opId: this.simState.activeOpByPlayer[this.playerId] });
        }
        this.lastKeyRTime = now;
      } else if (code === 'KeyH') {
        this.enqueueCommand({ type: 'CALL_EXTRACT' });
      } else if (code === 'Escape') {
        this.orderTool = 'DEFAULT';
        this.hud.setOrderTool('DEFAULT');
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keysHeld.delete(e.code);
    });

    const canvas = this.scene.renderer.domElement;
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    canvas.addEventListener(
      'wheel',
      (e) => {
        if (!this.simState) return;
        e.preventDefault();
        this.scene.zoomBy(e.deltaY > 0 ? 1.4 : -1.4);
      },
      { passive: false }
    );

    canvas.addEventListener('mousedown', (e) => {
      if (!this.simState) return;
      this.audio.unlock();
      this.scene.occludedFoley.unlock();

      if (e.button === 1) {
        this.middleDragging = true;
        this.lastMouseX = e.clientX;
        this.lastMouseY = e.clientY;
        return;
      }

      const pick = this.scene.pickWorld(e.clientX, e.clientY, this.simState);
      const activeId = this.simState.activeOpByPlayer[this.playerId];
      this.scene.occludedFoley.unlock();

      // Left-click: execute active tactical tool OR select operator under cursor
      if (e.button === 0) {
        if (this.orderTool === 'BREACH') {
          const door = this.findNearestDoor(pick.x, pick.z);
          if (door) {
            this.enqueueCommand({ type: 'BREACH_FLASH', opId: activeId, doorId: door.id });
          } else if (isWallIntact(this.simState.map, pick.tx, pick.tz)) {
            this.enqueueCommand({ type: 'PLACE_WALL_C4', opId: activeId, tx: pick.tx, tz: pick.tz });
          }
          this.orderTool = 'DEFAULT';
          this.hud.setOrderTool('DEFAULT');
          return;
        }
        if (this.orderTool === 'WALL_C4') {
          this.enqueueCommand({ type: 'PLACE_WALL_C4', opId: activeId, tx: pick.tx, tz: pick.tz });
          this.orderTool = 'DEFAULT';
          this.hud.setOrderTool('DEFAULT');
          return;
        }
        if (this.orderTool === 'AIRSTRIKE_A10' || this.orderTool === 'AIRSTRIKE_JDAM') {
          const activeOp = this.simState.operators.find((o) => o.id === activeId);
          let dx = activeOp ? pick.x - activeOp.x : 0;
          let dz = activeOp ? pick.z - activeOp.z : 1;
          if (Math.hypot(dx, dz) < 1.2) {
            const yaw = activeOp ? activeOp.yaw : 0;
            dx = Math.sin(yaw);
            dz = Math.cos(yaw);
          }
          this.enqueueCommand({
            type: 'CALL_AIRSTRIKE',
            kind: this.orderTool === 'AIRSTRIKE_A10' ? 'A10_BRRRT' : 'F16_JDAM',
            x: pick.x,
            z: pick.z,
            dirX: dx,
            dirZ: dz,
            elevation: pick.elevation,
          });
          this.orderTool = 'DEFAULT';
          this.hud.setOrderTool('DEFAULT');
          return;
        }
        if (this.orderTool === 'AC130_FIRE') {
          this.enqueueCommand({
            type: 'AC130_FIRE',
            caliber: this.ac130Caliber,
            x: pick.x,
            z: pick.z,
            elevation: pick.elevation,
          });
          this.orderTool = 'DEFAULT';
          this.hud.setOrderTool('DEFAULT');
          return;
        }
        if (this.orderTool === 'ISR_DRONE') {
          this.enqueueCommand({ type: 'CALL_ISR_DRONE', x: pick.x, z: pick.z, radius: 18 });
          this.orderTool = 'DEFAULT';
          this.hud.setOrderTool('DEFAULT');
          return;
        }
        if (this.orderTool === 'CAS_STRAFE') {
          this.casDragStart = { x: pick.x, z: pick.z };
          return;
        }
        if (this.orderTool === 'FLARE_SMOKE') {
          this.enqueueCommand({ type: 'CALL_FLARE_OR_SMOKE', x: pick.x, z: pick.z });
          this.orderTool = 'DEFAULT';
          this.hud.setOrderTool('DEFAULT');
          return;
        }
        if (this.orderTool === 'SUPPRESS') {
          this.enqueueCommand({
            type: 'SUPPRESS_ZONE',
            opId: activeId,
            x: pick.x,
            z: pick.z,
            elevation: pick.elevation,
          });
          this.orderTool = 'DEFAULT';
          this.hud.setOrderTool('DEFAULT');
          return;
        }
        if (this.orderTool === 'CLAYMORE') {
          const activeOp = this.simState.operators.find((o) => o.id === activeId);
          const dirX = activeOp ? pick.x - activeOp.x : 0;
          const dirZ = activeOp ? pick.z - activeOp.z : -1;
          this.enqueueCommand({
            type: 'PLACE_CLAYMORE',
            opId: activeId,
            x: pick.x,
            z: pick.z,
            dirX,
            dirZ,
            elevation: pick.elevation,
          });
          this.orderTool = 'DEFAULT';
          this.hud.setOrderTool('DEFAULT');
          return;
        }
        if (this.orderTool === 'SMOKE') {
          this.enqueueCommand({
            type: 'POP_SMOKE',
            opId: activeId,
            x: pick.x,
            z: pick.z,
            elevation: pick.elevation,
          });
          this.orderTool = 'DEFAULT';
          this.hud.setOrderTool('DEFAULT');
          return;
        }
        if (this.orderTool === 'PING') {
          this.enqueueCommand({
            type: 'SYNC_PING',
            x: pick.x,
            z: pick.z,
            elevation: pick.elevation,
            label: 'CONTACT',
          });
          this.orderTool = 'DEFAULT';
          this.hud.setOrderTool('DEFAULT');
          return;
        }

        // Default LMB: select operator near click
        const clickedOp = this.simState.operators.find(
          (o) =>
            o.playerId === this.playerId &&
            o.healthState !== 'KIA' &&
            Math.hypot(o.x - pick.x, o.z - pick.z) < 1.65
        );
        if (clickedOp) {
          this.selectOperator(clickedOp.id);
        }
      }

      // Right-click: Shift+RMB Aim Sector, Ctrl+RMB Move Active Op, RMB Move Squad
      if (e.button === 2) {
        if (e.shiftKey) {
          this.enqueueCommand({
            type: 'AIM_SECTOR',
            opId: activeId,
            x: pick.x,
            z: pick.z,
          });
        } else if (e.ctrlKey && activeId) {
          this.enqueueCommand({
            type: 'MOVE_OP',
            opId: activeId,
            x: pick.x,
            z: pick.z,
            elevation: pick.elevation,
          });
        } else {
          this.enqueueCommand({
            type: 'MOVE_SQUAD',
            x: pick.x,
            z: pick.z,
            elevation: pick.elevation,
          });
        }
      }
    });

    window.addEventListener('mousemove', (e) => {
      if (!this.middleDragging) return;
      const dx = e.clientX - this.lastMouseX;
      const dy = e.clientY - this.lastMouseY;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
      this.scene.panCamera(-dx * 0.055, dy * 0.055);
    });

    window.addEventListener('mouseup', (e) => {
      if (e.button === 1) this.middleDragging = false;
      if (e.button === 0 && this.casDragStart && this.simState) {
        const pick = this.scene.pickWorld(e.clientX, e.clientY, this.simState);
        const sx = this.casDragStart.x;
        const sz = this.casDragStart.z;
        const ex = Math.hypot(pick.x - sx, pick.z - sz) < 2 ? sx + 10 : pick.x;
        const ez = Math.hypot(pick.x - sx, pick.z - sz) < 2 ? sz : pick.z;
        this.enqueueCommand({
          type: 'CALL_CAS_STRAFE',
          startX: sx,
          startZ: sz,
          endX: ex,
          endZ: ez,
        });
        this.casDragStart = null;
        this.orderTool = 'DEFAULT';
        this.hud.setOrderTool('DEFAULT');
      }
    });
  }

  private findNearestDoor(x: number, z: number) {
    if (!this.simState) return undefined;
    let best = undefined;
    let bestDist = 12;
    for (const d of this.simState.map.doors) {
      if (d.state === 'BREACHED') continue;
      const w = tileToWorld(d.tx, d.tz);
      const dist = Math.hypot(w.x - x, w.z - z);
      if (dist < bestDist) {
        bestDist = dist;
        best = d;
      }
    }
    return best;
  }

  // ==========================================================================
  // Main Fixed 20 Hz Simulation Loop + 60 FPS Render
  // ==========================================================================

  private stepOneSimTick(cmds: SimCommand[]): void {
    if (!this.simState) return;
    if (this.currentTape && cmds.length > 0) {
      this.currentTape.commandsByTick.set(this.simState.tick + 1, cmds.map((c) => ({ ...c })));
    }
    stepSim(this.simState, cmds);
    this.audio.consumeEvents(this.simState.audioEvents);
    const listenerOp = this.simState.operators.find(
      (o) => o.id === this.simState!.activeOpByPlayer[this.playerId]
    );
    this.scene.occludedFoley.consumeEvents(
      this.simState.audioEvents,
      listenerOp ? { x: listenerOp.x, z: listenerOp.z } : undefined,
      this.simState
    );
    this.scene.occludedFoley.update(FIXED_DT, this.simState);
    this.hud.pushAudioEvents(
      this.simState.audioEvents,
      this.simState.activeOpByPlayer[this.playerId]
    );

    if (this.coopActive && this.simState.tick % 20 === 0) {
      this.net.sendHashCheck(this.simState.tick, computeStateHash(this.simState));
    }

    if (
      (this.simState.phase === 'VICTORY' || this.simState.phase === 'DEFEAT') &&
      !this.missionFinalized
    ) {
      void this.concludeMission(false);
    }
  }

  private loop(now: number): void {
    const dt = Math.min(0.1, (now - this.lastFrameTime) / 1000);
    this.lastFrameTime = now;

    if (this.simState) {
      // WASD / Arrow camera pan (locked isometric, zero rotation)
      const panSpeed = 22 * dt;
      let px = 0;
      let pz = 0;
      if (this.keysHeld.has('KeyD') || this.keysHeld.has('ArrowRight')) px += panSpeed;
      if (this.keysHeld.has('KeyA') || this.keysHeld.has('ArrowLeft')) px -= panSpeed;
      if (this.keysHeld.has('KeyW') || this.keysHeld.has('ArrowUp')) pz += panSpeed;
      if (this.keysHeld.has('KeyS') || this.keysHeld.has('ArrowDown')) pz -= panSpeed;
      if (px !== 0 || pz !== 0) this.scene.panCamera(px, pz);

      this.accumulator += dt;
      let maxSteps = 4;
      while (this.accumulator >= FIXED_DT && maxSteps-- > 0 && this.simState) {
        this.accumulator -= FIXED_DT;
        if (this.coopActive) {
          const nextTick = this.simState.tick + 1;
          const batch = this.netTurnQueue.get(nextTick);
          if (batch !== undefined) {
            this.netTurnQueue.delete(nextTick);
            this.stepOneSimTick(batch);
          }
        } else {
          const cmds = this.pendingLocalCommands.splice(0);
          this.stepOneSimTick(cmds);
        }
      }

      if (this.simState) {
        this.scene.syncAndRender(this.simState, this.playerId, dt);
        this.hud.update(this.simState, this.playerId);
        this.hud.updateEcg(this.simState, this.playerId, dt);
        this.hudPolish.update(this.simState, this.playerId, {
          followLocked: this.scene.isFollowCamLocked(),
          opticMode: this.scene.getOpticMode(),
          replayActive: false,
        });
      }
    } else if (this.replayActive && this.replayState && this.lastCompletedTape) {
      if (!this.replayPaused) {
        const rate = this.replaySlowMo ? 0.5 : 1.0;
        this.replayAccumulator += dt * rate;
        while (this.replayAccumulator >= FIXED_DT) {
          this.replayAccumulator -= FIXED_DT;
          if (this.replayState.tick < this.lastCompletedTape.endTick) {
            const cmds = this.lastCompletedTape.commandsByTick.get(this.replayState.tick + 1) ?? [];
            stepSim(this.replayState, cmds);
          } else {
            this.seekReplayToTick(this.replayStartTick);
          }
        }
      }
      this.scene.syncAndRender(this.replayState, this.playerId, dt);
      this.hudPolish.update(this.replayState, this.playerId, {
        followLocked: this.scene.isFollowCamLocked(),
        opticMode: this.scene.getOpticMode(),
        replayActive: true,
        replaySlowMo: this.replaySlowMo,
        replayPaused: this.replayPaused,
      });
      this.replayScrubEl.value = String(this.replayState.tick);
      this.replayStatusEl.textContent = `${(this.replayState.tick / 20).toFixed(1)}s / ${(
        this.lastCompletedTape.endTick / 20
      ).toFixed(1)}s`;
    }

    requestAnimationFrame((t) => this.loop(t));
  }

  // ==========================================================================
  // Automated QA Debug Hook (window.__SANDLINE_DEBUG__)
  // ==========================================================================

  private installDebugHook(): void {
    const api = {
      getPlayerId: () => this.playerId,
      getScene: () => this.scene,
      getState: () => this.simState,
      getBarracks: () => this.barracks,
      getGoreStats: () => this.scene.getGoreStats(),
      isNvgEnabled: () => this.scene.isNvgEnabled(),
      getOpticMode: () => this.scene.getOpticMode(),
      setNvg: (on: boolean) => {
        this.scene.setNvg(on);
        this.hud.setNvgState(on, this.scene.getOpticMode());
        if (this.simState) this.scene.syncAndRender(this.simState, this.playerId, 0.016);
      },
      setOpticMode: (mode: 'OFF' | 'NVG_GREEN' | 'NVG_WHITE' | 'FLIR_THERMAL') => {
        this.scene.setOpticMode(mode);
        this.hud.setNvgState(mode !== 'OFF', mode);
        if (this.simState) this.scene.syncAndRender(this.simState, this.playerId, 0.016);
      },
      cycleOpticMode: () => {
        const m = this.scene.cycleOpticMode();
        this.hud.setNvgState(m !== 'OFF', m);
        if (this.simState) this.scene.syncAndRender(this.simState, this.playerId, 0.016);
        return m;
      },
      deployScenario: (mode: GameMode) => {
        this.startSoloMission(mode, this.barracksUI.getSelectedIds());
      },
      startLive: () => {
        this.enqueueCommand({ type: 'START_LIVE' });
        if (this.simState) {
          this.stepOneSimTick(this.pendingLocalCommands.splice(0));
          this.scene.syncAndRender(this.simState, this.playerId, 0.016);
          this.hud.update(this.simState, this.playerId, true);
        }
      },
      issueCommand: (partial: SimCommandInput) => {
        this.enqueueCommand(partial);
      },
      stepTicks: (n: number) => {
        if (!this.simState) return;
        for (let i = 0; i < n && this.simState; i++) {
          const cmds = i === 0 ? this.pendingLocalCommands.splice(0) : [];
          this.stepOneSimTick(cmds);
        }
        if (this.simState) {
          this.scene.syncAndRender(this.simState, this.playerId, 0.016);
          this.hud.update(this.simState, this.playerId, true);
        }
      },
      triggerCombatAndGore: () => {
        if (!this.simState) return null;
        if (this.simState.phase === 'PLANNING') {
          this.simState.phase = 'LIVE';
          this.simState.planningTicksLeft = 0;
        }
        const op = this.simState.operators.find(
          (o) => o.playerId === this.playerId && o.healthState !== 'KIA'
        );
        const targetEnemy = this.simState.enemies.find((e) => e.alive);
        if (op && targetEnemy) {
          // Move enemy close to operator's camera view so gore & dismemberment are clearly visible on screen
          targetEnemy.x = op.x + 2.6;
          targetEnemy.z = op.z - 2.2;
          targetEnemy.elevation = op.elevation;
          targetEnemy.y = op.y;
          targetEnemy.spottedByPlayers = true;
          this.scene.focusCameraOn((op.x + targetEnemy.x) * 0.5, (op.z + targetEnemy.z) * 0.5, true);

          applyDamageToEnemy(
            this.simState,
            targetEnemy,
            200,
            90,
            { x: 0.7, z: -0.7 },
            'SHOTGUN_12G',
            op,
            3.2,
            false,
            true
          );
          this.scene.syncAndRender(this.simState, this.playerId, 0.016);
          this.scene.syncAndRender(this.simState, this.playerId, 0.05);
          this.hud.update(this.simState, this.playerId, true);
        }
        return this.scene.getGoreStats();
      },
      triggerActiveOpKia: () => {
        if (!this.simState) return null;
        if (this.simState.phase === 'PLANNING') {
          this.simState.phase = 'LIVE';
        }
        const prevActiveId = this.simState.activeOpByPlayer[this.playerId];
        const op = this.simState.operators.find((o) => o.id === prevActiveId);
        if (!op) return null;

        this.simState.goreEvents = [];
        this.simState.audioEvents = [];
        applyDamageToOperator(
          this.simState,
          op,
          250,
          100,
          { x: 0.6, z: 0.8 },
          'RPG7',
          true,
          true
        );
        const hopEvent = this.simState.audioEvents.find((e) => e.kind === 'CAPTAIN_HOP') ?? null;
        this.hud.pushAudioEvents(
      this.simState.audioEvents,
      this.simState.activeOpByPlayer[this.playerId]
    );
        this.scene.syncAndRender(this.simState, this.playerId, 0.016);
        this.scene.syncAndRender(this.simState, this.playerId, 0.08);
        this.hud.update(this.simState, this.playerId, true);
        return {
          prevActiveId,
          newActiveId: this.simState.activeOpByPlayer[this.playerId],
          deadOpHealthState: op.healthState,
          hopEvent,
        };
      },
      finishMission: async (outcome: 'VICTORY' | 'DEFEAT' = 'VICTORY') => {
        if (!this.simState) return null;
        this.simState.phase = outcome;
        await this.concludeMission(false);
        return this.barracks;
      },
      // Addendum #1 & #2 QA Hooks
      callCasStrafe: (sx?: number, sz?: number, ex?: number, ez?: number) => {
        if (!this.simState) return null;
        if (this.simState.phase === 'PLANNING') this.simState.phase = 'LIVE';
        const op = this.simState.operators.find((o) => o.playerId === this.playerId && o.healthState !== 'KIA');
        const startX = sx ?? (op ? op.x - 4 : 18);
        const startZ = sz ?? (op ? op.z - 6 : 22);
        const endX = ex ?? startX + 12;
        const endZ = ez ?? startZ - 4;
        this.enqueueCommand({ type: 'CALL_CAS_STRAFE', startX, startZ, endX, endZ });
        for (let i = 0; i < 82 && this.simState; i++) {
          const cmds = i === 0 ? this.pendingLocalCommands.splice(0) : [];
          this.stepOneSimTick(cmds);
        }
        if (this.simState) {
          this.scene.focusCameraOn((startX + endX) * 0.5, (startZ + endZ) * 0.5, true);
          this.scene.syncAndRender(this.simState, this.playerId, 0.016);
          this.hud.update(this.simState, this.playerId, true);
          this.hud.updateEcg(this.simState, this.playerId, 0.05);
        }
        return { casRuns: this.simState?.casRuns.length ?? 0, goreStats: this.scene.getGoreStats() };
      },
      shootNightLight: () => {
        if (!this.simState) return false;
        const light = this.simState.map.lights.find((l) => l.alive !== false);
        if (!light) return false;
        shootLightFixture(this.simState, light);
        this.scene.syncAndRender(this.simState, this.playerId, 0.016);
        return light.alive === false;
      },
      triggerBreakerBlackout: () => {
        if (!this.simState) return false;
        const brk = this.simState.interactables.find((i) => i.kind === 'BREAKER_BOX' && i.active);
        if (!brk) return false;
        const ok = triggerBreakerSector(this.simState, brk.id);
        this.scene.syncAndRender(this.simState, this.playerId, 0.016);
        return ok;
      },
      breachMudBrickWall: () => {
        if (!this.simState) return null;
        if (this.simState.phase === 'PLANNING') this.simState.phase = 'LIVE';
        // Find a MUD_BRICK wall tile near center compound
        let targetTx = 12;
        let targetTz = 12;
        outer: for (let tz = 4; tz < 22; tz++) {
          for (let tx = 5; tx < 25; tx++) {
            const i = tz * 30 + tx;
            if (this.simState.map.ground[i] === 'WALL' && this.simState.map.wallMaterials[i] === 'MUD_BRICK' && !this.simState.map.wallRubble[i]) {
              targetTx = tx;
              targetTz = tz;
              break outer;
            }
          }
        }
        const collapsed = damageWallTile(this.simState, targetTx, targetTz, 999, { x: 0, z: -1 });
        const tw = tileToWorld(targetTx, targetTz);
        this.scene.focusCameraOn(tw.x, tw.z, true);
        this.scene.syncAndRender(this.simState, this.playerId, 0.016);
        return { tx: targetTx, tz: targetTz, collapsed };
      },
      detonateHazard: (kind: 'PROPANE_TANK' | 'PARKED_CAR' = 'PROPANE_TANK') => {
        if (!this.simState) return null;
        if (this.simState.phase === 'PLANNING') this.simState.phase = 'LIVE';
        const haz = this.simState.hazards.find((h) => h.kind === kind && h.state !== 'DETONATED');
        if (!haz) return null;
        damageEnvHazard(this.simState, haz, 200, { x: 1, z: 0 }, null);
        for (let i = 0; i < 55 && this.simState; i++) {
          this.stepOneSimTick([]);
        }
        if (this.simState) {
          this.scene.focusCameraOn(haz.x, haz.z, true);
          this.scene.syncAndRender(this.simState, this.playerId, 0.016);
        }
        return { id: haz.id, state: haz.state, firePools: this.simState?.firePools.length ?? 0 };
      },
      triggerJamOnActive: () => {
        if (!this.simState) return false;
        const op = this.simState.operators.find((o) => o.id === this.simState!.activeOpByPlayer[this.playerId]);
        if (!op) return false;
        triggerWeaponJam(this.simState, op);
        this.hud.update(this.simState, this.playerId, true);
        return true;
      },
      spawnTechnical: () => {
        if (!this.simState) return 0;
        spawnDefendTechnical(this.simState);
        this.scene.syncAndRender(this.simState, this.playerId, 0.016);
        return this.simState.technicals.length;
      },
      isReplayActive: () => this.replayActive,
      // Cycle 6 QA Hooks
      getGoreMasterStats: () => this.scene.goreMaster.getStats(),
      triggerGoreShowcase: () => {
        if (!this.simState) return null;
        const st = this.simState;
        if (st.phase === 'PLANNING') st.phase = 'LIVE';
        const op = st.operators.find((o) => o.playerId === this.playerId && o.healthState !== 'KIA');
        if (!op) return null;
        const bx = op.x + 2.0;
        const bz = op.z - 1.0;
        const base = {
          tick: st.tick,
          entityId: 'showcase',
          isOperator: false,
          pos: { x: bx, y: 0.1, z: bz },
          dir: { x: 0.7, y: 0.2, z: -0.7 },
          force: 1.6,
          limbTag: 'TORSO' as const,
        };
        st.goreEvents = [
          { ...base, kind: 'BLOOD_POOL', radius: 1.6 },
          { ...base, kind: 'WALL_SPLATTER', wallNormal: { x: -1, y: 0, z: 0 } },
          { ...base, kind: 'ARTERIAL_SPRAY' },
          { ...base, kind: 'COUGH_BLOOD' },
          { ...base, kind: 'CRANIAL_MIST', flyingHelmet: true },
          { ...base, kind: 'DISMEMBERMENT', weaponId: 'SHOTGUN_12G', gibCount: 7 },
          { ...base, kind: 'CORPSE_DROP', yaw: 0.9, missingLimb: 'LEFT_ARM' },
          { ...base, kind: 'BLAST_CHAR', radius: 2.4 },
          { ...base, kind: 'DEBRIS_BURST', material: 'CONCRETE', count: 22 },
        ];
        this.scene.focusCameraOn(bx, bz, true);
        for (let i = 0; i < 4; i++) this.scene.syncAndRender(st, this.playerId, 0.05);
        return this.scene.goreMaster.getStats();
      },
      callAc130Orbit: (durationTicks?: number) => {
        if (!this.simState) return null;
        if (this.simState.phase === 'PLANNING') this.simState.phase = 'LIVE';
        this.enqueueCommand({ type: 'CALL_AC130_ORBIT', durationTicks });
        this.stepOneSimTick(this.pendingLocalCommands.splice(0));
        return this.simState.ac130Orbit;
      },
      ac130Fire: (caliber: '25MM' | '40MM' | '105MM', x: number, z: number, elevation: 0 | 1 = 0) => {
        if (!this.simState) return null;
        this.enqueueCommand({ type: 'AC130_FIRE', caliber, x, z, elevation });
        this.stepOneSimTick(this.pendingLocalCommands.splice(0));
        return this.simState.airstrikes.length;
      },
      callAirstrike: (
        kind: 'A10_BRRRT' | 'F16_JDAM',
        x: number,
        z: number,
        dirX = 0,
        dirZ = 1
      ) => {
        if (!this.simState) return null;
        this.enqueueCommand({ type: 'CALL_AIRSTRIKE', kind, x, z, dirX, dirZ });
        this.stepOneSimTick(this.pendingLocalCommands.splice(0));
        return this.simState.airstrikes.length;
      },
      callIsrDrone: (x: number, z: number, radius?: number) => {
        if (!this.simState) return null;
        this.enqueueCommand({ type: 'CALL_ISR_DRONE', x, z, radius });
        this.stepOneSimTick(this.pendingLocalCommands.splice(0));
        return this.simState.isrDrone;
      },
      zipTieHvt: () => {
        if (!this.simState) return null;
        this.enqueueCommand({ type: 'ZIPTIE_HVT' });
        this.stepOneSimTick(this.pendingLocalCommands.splice(0));
        return this.simState.hostages.filter((h) => h.zipTied).length;
      },
      killEwJammer: () => {
        if (!this.simState) return false;
        const jam = this.simState.ewJammers.find((j) => j.alive);
        if (!jam) return false;
        return damageEwJammer(this.simState, jam.id, 9999);
      },
      getAirSupportInfo: () => {
        if (!this.simState) return null;
        const s = this.simState;
        return {
          ac130Active: !!s.ac130Orbit?.active,
          ac130TicksLeft: s.ac130Orbit?.ticksLeft ?? 0,
          airstrikes: s.airstrikes.map((a) => ({ kind: a.kind, triggered: a.triggered, countdown: a.countdownTicks, ticksLeft: a.ticksLeft })),
          isrActive: !!s.isrDrone?.active,
          mortarShells: s.mortarShells.length,
          ewJammers: s.ewJammers.map((j) => ({ id: j.id, alive: j.alive, hp: j.hp })),
          chemlights: s.chemlights.length,
          hostages: s.hostages.map((h) => ({ id: h.id, bound: h.bound, rescued: h.rescued, alive: h.alive, zipTied: h.zipTied })),
          svestAlive: s.enemies.filter((e) => e.alive && e.archetype === 'SVEST_RUSHER').length,
        };
      },
    };

    (window as unknown as Record<string, unknown>).__SANDLINE_DEBUG__ = api;
  }
}

new SandlineApp();

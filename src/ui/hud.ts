import { TICK_RATE, WEAPONS } from '../sim/config';
import { tileToWorld } from '../sim/maps';
import type { AudioEvent, GoreMode, SimState } from '../sim/types';
import { BiometricEcgMonitor } from './ecg';

export type OrderTool =
  | 'DEFAULT'
  | 'BREACH'
  | 'WALL_C4'
  | 'CAS_STRAFE'
  | 'FLARE_SMOKE'
  | 'SUPPRESS'
  | 'CLAYMORE'
  | 'SMOKE'
  | 'PING'
  | 'AIRSTRIKE_A10'
  | 'AIRSTRIKE_JDAM'
  | 'AC130_FIRE'
  | 'ISR_DRONE';

export interface HudCallbacks {
  onReadyLive: () => void;
  onSelectOp: (opId: string) => void;
  onSetOrderTool: (tool: OrderTool) => void;
  onToggleNvg: () => void;
  onToggleOverwatch: () => void;
  onInteractEnv: () => void;
  onDragNearestDowned: () => void;
  onCallExtract: () => void;
  onToggleGore: () => void;
  onToggleMute: () => void;
  onAbortMission: () => void;
}

interface RadioLogEntry {
  speaker: string;
  text: string;
  urgency: 'INFO' | 'WARN' | 'CRITICAL';
}

interface CardSlotRefs {
  root: HTMLElement;
  hotkey: HTMLElement;
  callsign: HTMLElement;
  statusPill: HTMLElement;
  role: HTMLElement;
  ammo: HTMLElement;
  hpFill: HTMLElement;
  supFill: HTMLElement;
  opId: string;
}

export class MissionHUD {
  private container: HTMLElement;
  private callbacks: HudCallbacks;
  private radioLog: RadioLogEntry[] = [];
  private radioDirty = true;
  private activeTool: OrderTool = 'DEFAULT';
  private nvgOn = false;
  private goreMode: GoreMode = 'BRUTAL';
  private muted = false;
  private lastRenderTick = -1;
  private mounted = false;

  // Persistent DOM references (zero innerHTML churn on animation frames!)
  private titleEl!: HTMLElement;
  private objectiveEl!: HTMLElement;
  private phaseBadgeEl!: HTMLElement;
  private readyBtnEl!: HTMLButtonElement;
  private nvgBtnEl!: HTMLButtonElement;
  private goreBtnEl!: HTMLButtonElement;
  private muteBtnEl!: HTMLButtonElement;
  private extractBtnEl!: HTMLButtonElement;
  private radioEl!: HTMLElement;
  private intelBannerEl!: HTMLElement;
  private interactPromptEl!: HTMLElement;
  private ecgMonitor: BiometricEcgMonitor | null = null;
  private toolBtns = new Map<OrderTool, HTMLButtonElement>();
  private cardSlots: CardSlotRefs[] = [];

  constructor(container: HTMLElement, callbacks: HudCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
  }

  private ensureMounted(): void {
    if (this.mounted) return;
    this.mounted = true;

    this.container.innerHTML = `
      <div class="hud-top">
        <div class="hud-mission-box">
          <div class="hud-title" data-ref="title"></div>
          <div class="hud-objective" data-ref="objective"></div>
        </div>
        <div class="hud-phase-box">
          <span class="phase-pill planning" data-ref="phase-badge" data-testid="phase-badge">PLANNING</span>
          <button class="btn-ready" data-ref="btn-ready" data-testid="btn-ready-live">READY — GO LIVE [SPACE]</button>
        </div>
        <div class="hud-controls-box">
          <button class="hud-mini-btn" data-ref="btn-nvg" data-testid="btn-nvg">NVG [N] OFF</button>
          <button class="hud-mini-btn" data-ref="btn-gore" data-testid="btn-gore">GORE: 18+ BRUTAL</button>
          <button class="hud-mini-btn" data-ref="btn-mute">AUDIO ON</button>
          <button class="hud-mini-btn danger" data-ref="btn-abort" data-testid="btn-abort">EXFIL / END</button>
        </div>
      </div>

      <div class="hud-intel-banner" data-ref="intel-banner" style="display:none"></div>
      <div class="hud-interact-prompt" data-ref="interact-prompt" data-testid="interact-prompt" style="display:none"></div>

      <div class="hud-radio" data-ref="radio" data-testid="radio-log"></div>

      <div class="hud-ecg-panel">
        <canvas width="224" height="66" data-ref="ecg-canvas" data-testid="ecg-canvas"></canvas>
      </div>

      <div class="hud-bottom">
        <div class="order-strip">
          <span class="order-hint">RMB: Move &nbsp;|&nbsp; Shift+RMB: Aim &nbsp;|&nbsp; RR: Mag Check</span>
          <button class="order-btn" data-tool="BREACH" data-testid="tool-breach">[Q] Breach</button>
          <button class="order-btn" data-tool="WALL_C4" data-testid="tool-wall-c4">[U] Wall C4</button>
          <button class="order-btn" data-tool="CAS_STRAFE" data-testid="tool-cas">[X] CAS Strafe</button>
          <button class="order-btn" data-tool="FLARE_SMOKE" data-testid="tool-flare">[B] Flare/Smoke</button>
          <button class="order-btn" data-tool="SUPPRESS">[E] Suppress</button>
          <button class="order-btn" data-tool="CLAYMORE">[C] Claymore</button>
          <button class="order-btn" data-tool="SMOKE">[G] Smoke</button>
          <button class="order-btn" data-ref="btn-interact">[F] Interact/OW</button>
          <button class="order-btn" data-tool="PING">[V] Ping</button>
          <button class="order-btn extract-ready" data-ref="btn-extract" style="display:none">[H] CALL EXTRACT</button>
        </div>

        <div class="squad-cards" data-ref="squad-cards" data-testid="squad-cards"></div>
      </div>
    `;

    this.titleEl = this.container.querySelector('[data-ref="title"]')!;
    this.objectiveEl = this.container.querySelector('[data-ref="objective"]')!;
    this.phaseBadgeEl = this.container.querySelector('[data-ref="phase-badge"]')!;
    this.readyBtnEl = this.container.querySelector('[data-ref="btn-ready"]')!;
    this.nvgBtnEl = this.container.querySelector('[data-ref="btn-nvg"]')!;
    this.goreBtnEl = this.container.querySelector('[data-ref="btn-gore"]')!;
    this.muteBtnEl = this.container.querySelector('[data-ref="btn-mute"]')!;
    this.extractBtnEl = this.container.querySelector('[data-ref="btn-extract"]')!;
    this.radioEl = this.container.querySelector('[data-ref="radio"]')!;
    this.intelBannerEl = this.container.querySelector('[data-ref="intel-banner"]')!;
    this.interactPromptEl = this.container.querySelector('[data-ref="interact-prompt"]')!;
    const ecgCanvas = this.container.querySelector<HTMLCanvasElement>('[data-ref="ecg-canvas"]');
    if (ecgCanvas) this.ecgMonitor = new BiometricEcgMonitor(ecgCanvas);

    const abortBtn = this.container.querySelector<HTMLButtonElement>('[data-ref="btn-abort"]')!;
    const interactBtn = this.container.querySelector<HTMLButtonElement>('[data-ref="btn-interact"]')!;

    this.readyBtnEl.addEventListener('click', () => this.callbacks.onReadyLive());
    this.nvgBtnEl.addEventListener('click', () => this.callbacks.onToggleNvg());
    this.goreBtnEl.addEventListener('click', () => this.callbacks.onToggleGore());
    this.muteBtnEl.addEventListener('click', () => this.callbacks.onToggleMute());
    abortBtn.addEventListener('click', () => this.callbacks.onAbortMission());
    this.extractBtnEl.addEventListener('click', () => this.callbacks.onCallExtract());
    interactBtn.addEventListener('click', () => {
      this.callbacks.onInteractEnv();
    });

    this.container.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((btn) => {
      const tool = btn.dataset.tool as OrderTool;
      this.toolBtns.set(tool, btn);
      btn.addEventListener('click', () => {
        this.callbacks.onSetOrderTool(this.activeTool === tool ? 'DEFAULT' : tool);
      });
    });

    // Pre-create 5 stable squad card slots
    const cardsHost = this.container.querySelector('[data-ref="squad-cards"]')!;
    for (let i = 0; i < 5; i++) {
      const card = document.createElement('div');
      card.className = 'op-card';
      card.setAttribute('data-testid', 'hud-op-card');
      card.innerHTML = `
        <div class="op-card-top">
          <span class="hotkey">${i + 1}</span>
          <strong class="card-callsign"></strong>
          <span class="status-pill st-healthy">OK</span>
        </div>
        <div class="op-card-mid">
          <span class="card-role"></span>
          <span class="card-ammo"></span>
        </div>
        <div class="bar-hp"><div></div></div>
        <div class="bar-sup"><div></div></div>
      `;
      const slot: CardSlotRefs = {
        root: card,
        hotkey: card.querySelector('.hotkey')!,
        callsign: card.querySelector('.card-callsign')!,
        statusPill: card.querySelector('.status-pill')!,
        role: card.querySelector('.card-role')!,
        ammo: card.querySelector('.card-ammo')!,
        hpFill: card.querySelector('.bar-hp > div')!,
        supFill: card.querySelector('.bar-sup > div')!,
        opId: '',
      };
      card.addEventListener('click', () => {
        if (slot.opId) this.callbacks.onSelectOp(slot.opId);
      });
      cardsHost.appendChild(card);
      this.cardSlots.push(slot);
    }
  }

  public reset(): void {
    this.radioLog = [];
    this.radioDirty = true;
    this.activeTool = 'DEFAULT';
    this.lastRenderTick = -1;
    this.ecgMonitor?.reset();
    if (this.mounted) {
      this.radioEl.innerHTML = '';
      this.syncToolButtons();
    }
  }

  public setVisible(visible: boolean): void {
    this.ensureMounted();
    this.container.style.display = visible ? 'block' : 'none';
    if (!visible) {
      this.reset();
    }
  }

  public setOrderTool(tool: OrderTool): void {
    this.activeTool = tool;
    if (this.mounted) this.syncToolButtons();
  }

  private syncToolButtons(): void {
    for (const [tool, btn] of this.toolBtns.entries()) {
      btn.classList.toggle('active', this.activeTool === tool);
    }
  }

  public setNvgState(enabled: boolean, mode?: string): void {
    this.nvgOn = enabled;
    if (this.mounted) {
      const label = mode && mode !== 'OFF'
        ? mode === 'NVG_GREEN'
          ? 'P43 GREEN'
          : mode === 'NVG_WHITE'
            ? 'P45 WHITE'
            : mode === 'FLIR_THERMAL'
              ? 'FLIR THERMAL'
              : mode
        : enabled
          ? 'ON'
          : 'OFF';
      this.nvgBtnEl.textContent = enabled && mode && mode !== 'OFF'
        ? `OPTICS [N] ON · ${label}`
        : `OPTICS [N] ${label}`;
      this.nvgBtnEl.classList.toggle('active-nvg', enabled);
    }
  }

  public setGoreMode(mode: GoreMode): void {
    this.goreMode = mode;
    if (this.mounted) {
      this.goreBtnEl.textContent = `GORE: ${mode === 'BRUTAL' ? '18+ BRUTAL' : 'REDUCED'}`;
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.mounted) {
      this.muteBtnEl.textContent = muted ? 'AUDIO OFF' : 'AUDIO ON';
    }
  }

  public pushAudioEvents(events: AudioEvent[], activeOpId?: string): void {
    for (const ev of events) {
      if (ev.kind === 'RADIO_CALLOUT') {
        this.radioLog.unshift({
          speaker: ev.speaker,
          text: ev.text,
          urgency: ev.urgency,
        });
        if (this.radioLog.length > 6) this.radioLog.length = 6;
        this.radioDirty = true;
      } else if (
        ev.kind === 'CAPTAIN_HOP' ||
        (ev.kind === 'FLATLINE' && activeOpId && ev.opId === activeOpId)
      ) {
        this.ecgMonitor?.triggerFlatlineGlitch();
      }
    }
  }

  public updateEcg(state: SimState, localPlayerId: string, dt: number): void {
    if (!this.ecgMonitor) return;
    const activeId = state.activeOpByPlayer[localPlayerId];
    const activeOp = state.operators.find((o) => o.id === activeId);
    this.ecgMonitor.update(activeOp, dt);
  }

  public update(state: SimState, localPlayerId: string, force = false): void {
    this.ensureMounted();
    if (!force && !this.radioDirty && state.tick - this.lastRenderTick < 4 && this.lastRenderTick !== -1) {
      return;
    }
    this.lastRenderTick = state.tick;

    const ops = state.operators.filter((o) => o.playerId === localPlayerId);
    const activeId = state.activeOpByPlayer[localPlayerId];
    const aliveEnemies = state.enemies.filter((e) => e.alive).length;

    this.titleEl.textContent = `${state.scenarioName.toUpperCase()}${state.coop ? ' // 5×2 CO-OP' : ''}`;

    if (state.mode === 'RAID') {
      this.objectiveEl.textContent = state.hvtEliminated
        ? state.phase === 'EXTRACTING'
          ? `HELO INBOUND: ${Math.ceil(state.extractTimerTicks / TICK_RATE)}s — HOLD COURTYARD LZ`
          : 'HVT DOWN — MOVE TO COURTYARD LZ & CALL EXTRACT [X]'
        : `ELIMINATE HVT INSIDE COMPOUND (${aliveEnemies} HOSTILES)`;
    } else if (state.mode === 'DEFEND') {
      this.objectiveEl.textContent = `HOLD ANNEX 13 — WAVE ${state.wave}/${state.maxWaves} — QRF IN ${Math.ceil(
        state.objectiveTimerTicks / TICK_RATE
      )}s`;
    } else {
      this.objectiveEl.textContent = state.intelSecured
        ? state.phase === 'EXTRACTING'
          ? `EXTRACT INBOUND: ${Math.ceil(state.extractTimerTicks / TICK_RATE)}s — HOLD LZ`
          : 'INTEL SECURED — FALL BACK TO SOUTH LZ & CALL EXTRACT [X]'
        : `INFILTRATE COMPOUND ZERO & SECURE INTEL (${aliveEnemies} HOSTILES)`;
    }

    if (state.phase === 'PLANNING') {
      this.phaseBadgeEl.className = 'phase-pill planning';
      this.phaseBadgeEl.textContent = `PLANNING ${Math.ceil(state.planningTicksLeft / TICK_RATE)}s`;
      this.readyBtnEl.style.display = 'inline-block';
    } else if (state.phase === 'EXTRACTING') {
      this.phaseBadgeEl.className = 'phase-pill extracting';
      this.phaseBadgeEl.textContent = `EXTRACTING ${Math.ceil(state.extractTimerTicks / TICK_RATE)}s`;
      this.readyBtnEl.style.display = 'none';
    } else {
      this.phaseBadgeEl.className = 'phase-pill live';
      this.phaseBadgeEl.textContent = 'LIVE';
      this.readyBtnEl.style.display = 'none';
    }

    const canExtract =
      ((state.mode === 'RAID' && state.hvtEliminated) ||
        (state.mode === 'NIGHT_RAID' && state.intelSecured)) &&
      !state.extractCalled;
    this.extractBtnEl.style.display = canExtract ? 'inline-block' : 'none';

    // OpFor Adaptation Intel Brief Banner
    if (state.intelBriefWarning && state.tick < 240) {
      this.intelBannerEl.textContent = state.intelBriefWarning;
      this.intelBannerEl.style.display = 'block';
    } else {
      this.intelBannerEl.style.display = 'none';
    }

    // Contextual Tactical Interactable Prompt ([F] Cut Power / Seal Shutter / Kick Ladder / Mount DShK / Peek Door)
    const activeOp = ops.find((o) => o.id === activeId && o.healthState !== 'KIA');
    let promptText = '';
    if (activeOp) {
      if (activeOp.mountedMgId) {
        promptText = '[F] Dismount DShK';
      } else {
        const nearInter = state.interactables.find(
          (it) =>
            !it.destroyed &&
            it.elevation === activeOp.elevation &&
            Math.hypot(it.x - activeOp.x, it.z - activeOp.z) <= 3.6
        );
        if (nearInter) {
          promptText = `[F] ${nearInter.label}`;
        } else {
          const nearDoor = state.map.doors.find((d) => {
            if (d.state !== 'CLOSED' && d.state !== 'PEEKED') return false;
            const dw = tileToWorld(d.tx, d.tz);
            return Math.hypot(dw.x - activeOp.x, dw.z - activeOp.z) <= 3.0;
          });
          if (nearDoor) {
            promptText = nearDoor.state === 'CLOSED' ? '[F] Peek Door  |  [Q] Breach' : '[F] Shut Door';
          }
        }
      }
    }
    if (promptText) {
      this.interactPromptEl.textContent = promptText;
      this.interactPromptEl.style.display = 'block';
    } else {
      this.interactPromptEl.style.display = 'none';
    }

    if (this.radioDirty) {
      this.radioDirty = false;
      this.radioEl.innerHTML = '';
      for (const r of this.radioLog) {
        const line = document.createElement('div');
        line.className = `radio-line ${r.urgency.toLowerCase()}`;
        const strong = document.createElement('strong');
        strong.textContent = `[${r.speaker}] `;
        line.appendChild(strong);
        line.appendChild(document.createTextNode(r.text));
        this.radioEl.appendChild(line);
      }
    }

    for (let i = 0; i < this.cardSlots.length; i++) {
      const slot = this.cardSlots[i];
      const op = ops[i];
      if (!op) {
        slot.root.style.display = 'none';
        slot.opId = '';
        continue;
      }
      slot.root.style.display = 'block';
      slot.opId = op.id;
      const isAct = op.id === activeId;
      const stLower = op.healthState.toLowerCase();
      slot.root.className = `op-card ${isAct ? 'active' : ''} state-${stLower}`;
      slot.callsign.textContent = op.callsign;
      slot.statusPill.className = `status-pill st-${stLower}`;
      slot.statusPill.textContent =
        op.healthState === 'HEALTHY'
          ? 'OK'
          : op.healthState === 'BLEEDING'
            ? 'BLEED'
            : op.healthState === 'DOWNED'
              ? 'DOWN'
              : op.healthState;
      const wSpec = WEAPONS[op.usingSidearm ? 'PISTOL_9MM_SD' : op.weaponId];
      const traumaFlags = [
        op.lungTrauma ? 'LUNG' : '',
        op.armWounded ? 'ARM' : '',
        op.legWounded ? 'LIMP' : '',
        op.jamTicksLeft > 0 ? 'JAM' : '',
      ].filter(Boolean);
      const magsLeft = op.mags.filter((m) => m > 0).length;
      slot.role.textContent = `${op.role}${op.elevation === 1 ? ' · ROOF' : ''}${
        traumaFlags.length ? ` · ${traumaFlags.join('/')}` : op.overwatchActive ? ' · OW' : ''
      }`;
      slot.ammo.textContent = `${wSpec.shortName} ${op.ammoInMag} [${magsLeft}M]`;
      slot.hpFill.style.width = `${Math.max(0, Math.round((op.hp / op.maxHp) * 100))}%`;
      slot.supFill.style.width = `${Math.min(100, Math.round(op.suppression))}%`;
    }
  }
}

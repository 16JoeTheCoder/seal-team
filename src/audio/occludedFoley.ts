import type { AudioEvent, SimState, WeaponId } from '../sim/types';
import type { OccludedAudioAPI } from '../render/gore/types';
import { raycastLOS } from '../sim/nav';

// ============================================================================
// Cycle 6: Occluded, Spatialized Web Audio Foley (Zero External Audio Files)
// - Stereo panning from listener-relative X
// - 2D wall occlusion via explicit cache or sim raycastLOS
// - Low-pass + gain reduction when blocked by walls
// - Procedural desert slapback convolution echo
// ============================================================================

type OccProfile = 'gun' | 'blast' | 'foley';

const MASTER_LEVEL = 0.5;
const MAX_VOICES_PER_CONSUME = 10;
const OCC_SPEC: Record<OccProfile, { cutoff: number; gain: number }> = {
  gun: { cutoff: 600, gain: 0.55 },
  blast: { cutoff: 1350, gain: 0.82 },
  foley: { cutoff: 800, gain: 0.65 },
};

interface VoiceBus {
  input: GainNode;
  lowpass: BiquadFilterNode;
  panner: StereoPannerNode;
  post: GainNode;
}

export class OccludedFoleyEngine implements OccludedAudioAPI {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private convolver: ConvolverNode | null = null;
  private muted = false;
  private offsetCounter = 0;
  private listener = { x: 0, z: 0 };

  private wallOcclusion = new Map<string, boolean>();

  // Subtle EW jammer static / hum bed
  private bedCreated = false;
  private bedOsc: OscillatorNode | null = null;
  private bedNoise: AudioBufferSourceNode | null = null;
  private bedHumGain: GainNode | null = null;
  private bedStaticGain: GainNode | null = null;

  public unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {});
      }
      return;
    }
    const g = globalThis as unknown as {
      AudioContext?: typeof AudioContext;
      webkitAudioContext?: typeof AudioContext;
    };
    const AudioCtx = g.AudioContext || g.webkitAudioContext;
    if (!AudioCtx) return;
    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;

      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : MASTER_LEVEL;
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -14;
      limiter.knee.value = 18;
      limiter.ratio.value = 5;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.22;
      master.connect(limiter);
      limiter.connect(ctx.destination);
      this.masterGain = master;

      // Deterministic 2s white noise buffer (LCG, no Math.random)
      const length = Math.max(1, Math.floor(ctx.sampleRate * 2.0));
      const buf = ctx.createBuffer(1, length, ctx.sampleRate);
      const data = buf.getChannelData(0);
      let state = 1234567;
      for (let i = 0; i < length; i++) {
        state = (state * 16807) % 2147483647;
        data[i] = (state / 2147483647) * 2 - 1;
      }
      this.noiseBuffer = buf;

      // Short procedural desert slapback impulse (~0.35s decaying noise)
      const irLength = Math.max(1, Math.floor(ctx.sampleRate * 0.35));
      const ir = ctx.createBuffer(2, irLength, ctx.sampleRate);
      let irState = 987654321;
      for (let ch = 0; ch < 2; ch++) {
        const chData = ir.getChannelData(ch);
        for (let i = 0; i < irLength; i++) {
          irState = (irState * 1664525 + 1013904223) >>> 0;
          const n = (irState / 4294967296) * 2 - 1;
          const t = i / irLength;
          chData[i] = n * Math.pow(1 - t, 3.4) * (ch === 0 ? 1 : 0.72);
        }
      }
      const convolver = ctx.createConvolver();
      convolver.buffer = ir;
      convolver.connect(master);
      this.convolver = convolver;

      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }
    } catch {
      this.ctx = null;
      this.masterGain = null;
      this.noiseBuffer = null;
      this.convolver = null;
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      const target = muted ? 0 : MASTER_LEVEL;
      try {
        this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.02);
      } catch {
        this.masterGain.gain.value = target;
      }
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setWallOcclusion(x0: number, z0: number, x1: number, z1: number, blocked: boolean): void {
    if (this.wallOcclusion.size > 4096) this.wallOcclusion.clear();
    this.wallOcclusion.set(this.occlusionKey(x0, z0, x1, z1), blocked);
  }

  public consumeEvents(
    events: AudioEvent[],
    listener?: { x: number; z: number },
    state?: SimState
  ): void {
    if (listener) {
      this.listener = { x: listener.x, z: listener.z };
    }
    if (this.muted || !this.ctx || !this.masterGain) return;
    if (this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime;
    const lp = this.listener;
    let budget = MAX_VOICES_PER_CONSUME;

    for (const ev of events) {
      if (budget <= 0) break;
      budget--;

      const pos = this.getEventPos(ev);
      let dist = 0;
      let pan = 0;
      let occluded = false;
      let atten = 1;
      if (pos) {
        const dx = pos.x - lp.x;
        const dz = pos.z - lp.z;
        dist = Math.hypot(dx, dz);
        const dir = dist > 0.001 ? dx / Math.max(dist, 2.5) : 0;
        pan = Math.max(-0.9, Math.min(0.9, dir * 0.9));
        atten = Math.max(0.22, 1 / (1 + dist * 0.045));
        occluded = this.isOccluded(pos.x, pos.z, lp, state);
      }

      const profile = this.profileFor(ev);
      let echoWet = this.echoFor(ev);
      if (occluded) echoWet *= 0.35;

      const bus = this.createBus(now, pan, occluded, profile, atten, echoWet);
      if (!bus) continue;

      this.playEvent(ev, bus.input, now);
    }
  }

  public update(_dt: number, state?: SimState): void {
    if (this.muted || !this.ctx || !this.masterGain || this.ctx.state !== 'running') return;

    let level = 0;
    if (state && state.ewJammers) {
      const lp = this.listener;
      for (const j of state.ewJammers) {
        if (!j.alive) continue;
        const radius = Math.max(4, j.radius);
        const dist = Math.hypot(j.x - lp.x, j.z - lp.z);
        if (dist < radius) {
          level = Math.max(level, 1 - dist / radius);
        }
      }
    }

    if (level > 0.001) this.ensureBed();
    if (!this.bedCreated || !this.bedHumGain || !this.bedStaticGain) return;

    const t = this.ctx.currentTime;
    const humPulse = 0.62 + 0.38 * Math.sin(t * 8.2);
    const staticPulse = 0.8 + 0.2 * Math.sin(t * 11.3);
    try {
      this.bedHumGain.gain.setTargetAtTime(level * 0.075 * humPulse, t, 0.12);
      this.bedStaticGain.gain.setTargetAtTime(level * 0.05 * staticPulse, t, 0.1);
    } catch {
      // Context may be transitioning; ignore.
    }
  }

  public dispose(): void {
    const stopSafe = (n: { stop?: (when?: number) => void } | null): void => {
      if (!n || typeof n.stop !== 'function') return;
      try {
        n.stop();
      } catch {
        // Already stopped or invalid state.
      }
    };
    stopSafe(this.bedOsc);
    stopSafe(this.bedNoise);
    try {
      this.bedOsc?.disconnect();
      this.bedNoise?.disconnect();
      this.bedHumGain?.disconnect();
      this.bedStaticGain?.disconnect();
    } catch {
      // Ignore disconnect failures.
    }
    this.bedOsc = null;
    this.bedNoise = null;
    this.bedHumGain = null;
    this.bedStaticGain = null;
    this.bedCreated = false;

    if (this.ctx) {
      const closing = this.ctx;
      try {
        void closing.close().catch(() => {});
      } catch {
        // Ignore close failure.
      }
    }
    this.ctx = null;
    this.masterGain = null;
    this.noiseBuffer = null;
    this.convolver = null;
    this.wallOcclusion.clear();
  }

  // --------------------------------------------------------------------------
  // Spatialization / occlusion helpers
  // --------------------------------------------------------------------------

  private occlusionKey(x0: number, z0: number, x1: number, z1: number): string {
    const q = (v: number): number => Math.round(v * 4) / 4;
    let ax = q(x0);
    let az = q(z0);
    let bx = q(x1);
    let bz = q(z1);
    if (ax > bx || (ax === bx && az > bz)) {
      const tx = ax;
      const tz = az;
      ax = bx;
      az = bz;
      bx = tx;
      bz = tz;
    }
    return `${ax},${az}|${bx},${bz}`;
  }

  private isOccluded(
    x: number,
    z: number,
    listener: { x: number; z: number },
    state?: SimState
  ): boolean {
    const key = this.occlusionKey(listener.x, listener.z, x, z);
    const cached = this.wallOcclusion.get(key);
    if (cached !== undefined) return cached;

    if (state && state.map) {
      try {
        const hit = raycastLOS(
          state.map,
          { x: listener.x, z: listener.z, elevation: 0 },
          { x, z, elevation: 0 },
          state.smokes ?? [],
          false
        );
        return hit.blocked;
      } catch {
        return false;
      }
    }
    return false;
  }

  private getEventPos(ev: AudioEvent): { x: number; z: number } | null {
    if ('pos' in ev) {
      return { x: ev.pos.x, z: ev.pos.z };
    }
    if (ev.kind === 'CAPTAIN_HOP') {
      return { x: ev.newPos.x, z: ev.newPos.z };
    }
    return null;
  }

  private profileFor(ev: AudioEvent): OccProfile {
    switch (ev.kind) {
      case 'GUNSHOT':
      case 'DSHK_THUMP':
      case 'CAS_MINIGUN':
        return 'gun';
      case 'EXPLOSION':
      case 'DOOR_BREACH':
      case 'AC130_FIRE':
      case 'AIRSTRIKE_A10':
      case 'AIRSTRIKE_JDAM':
      case 'MORTAR_IMPACT':
      case 'SVEST_DETONATE':
      case 'CONCRETE_CRUMBLE':
        return 'blast';
      default:
        return 'foley';
    }
  }

  private echoFor(ev: AudioEvent): number {
    switch (ev.kind) {
      case 'GUNSHOT': {
        const inherentlySuppressed =
          ev.suppressed || ev.weaponId === 'M4_SUPPRESSED' || ev.weaponId === 'PISTOL_9MM_SD';
        return inherentlySuppressed ? 0.035 : 0.2;
      }
      case 'EXPLOSION':
        return ev.blastKind === 'FLASHBANG' ? 0.08 : 0.22;
      case 'DOOR_BREACH':
      case 'CONCRETE_CRUMBLE':
        return 0.12;
      case 'DSHK_THUMP':
      case 'CAS_MINIGUN':
      case 'AC130_FIRE':
      case 'AIRSTRIKE_A10':
      case 'AIRSTRIKE_JDAM':
      case 'MORTAR_IMPACT':
      case 'SVEST_DETONATE':
        return 0.22;
      default:
        return 0;
    }
  }

  private createBus(
    now: number,
    pan: number,
    occluded: boolean,
    profile: OccProfile,
    atten: number,
    echoWet: number
  ): VoiceBus | null {
    if (!this.ctx || !this.masterGain) return null;
    const ctx = this.ctx;

    const input = ctx.createGain();
    const lowpass = ctx.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.Q.value = 0.7;

    const spec = OCC_SPEC[profile];
    if (occluded) {
      lowpass.frequency.setValueAtTime(spec.cutoff, now);
    } else {
      lowpass.frequency.setValueAtTime(18000, now);
    }

    const panner = ctx.createStereoPanner();
    panner.pan.setValueAtTime(pan, now);

    const post = ctx.createGain();
    post.gain.setValueAtTime(atten * (occluded ? spec.gain : 1), now);

    input.connect(lowpass);
    lowpass.connect(panner);
    panner.connect(post);
    post.connect(this.masterGain);

    if (echoWet > 0.001 && this.convolver) {
      const echo = ctx.createGain();
      echo.gain.setValueAtTime(echoWet, now);
      post.connect(echo);
      echo.connect(this.convolver);
    }

    return { input, lowpass, panner, post };
  }

  // --------------------------------------------------------------------------
  // Primitive synth voices
  // --------------------------------------------------------------------------

  private noise(
    out: AudioNode,
    start: number,
    dur: number,
    type: BiquadFilterType,
    freq: number,
    q: number,
    gain: number,
    freqEnd?: number,
    attack = 0.004
  ): void {
    if (!this.ctx || !this.noiseBuffer) return;
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;

    const bufDur = this.noiseBuffer.duration || 2;
    const offset = (this.offsetCounter++ * 0.173) % bufDur;

    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.setValueAtTime(Math.max(20, freq), start);
    if (freqEnd !== undefined) {
      filter.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), start + dur);
    }
    filter.Q.value = q;

    const g = ctx.createGain();
    const peak = Math.max(0.0003, gain);
    const atk = Math.max(0.001, Math.min(attack, dur * 0.8));
    g.gain.setValueAtTime(0.0001, start);
    g.gain.exponentialRampToValueAtTime(peak, start + atk);
    g.gain.exponentialRampToValueAtTime(0.0001, start + Math.max(dur, atk + 0.01));

    src.connect(filter);
    filter.connect(g);
    g.connect(out);
    src.start(start, offset);
    src.stop(start + dur + 0.03);
  }

  private tone(
    out: AudioNode,
    start: number,
    dur: number,
    type: OscillatorType,
    freqStart: number,
    freqEnd: number,
    gain: number,
    attack = 0.004
  ): void {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(1, freqStart), start);
    if (freqEnd !== freqStart) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(1, freqEnd), start + dur);
    }

    const g = ctx.createGain();
    const peak = Math.max(0.0003, gain);
    const atk = Math.max(0.001, Math.min(attack, dur * 0.8));
    g.gain.setValueAtTime(0.0001, start);
    g.gain.exponentialRampToValueAtTime(peak, start + atk);
    g.gain.exponentialRampToValueAtTime(0.0001, start + Math.max(dur, atk + 0.01));

    osc.connect(g);
    g.connect(out);
    osc.start(start);
    osc.stop(start + dur + 0.03);
  }

  // --------------------------------------------------------------------------
  // Event -> synth dispatch
  // --------------------------------------------------------------------------

  private playEvent(ev: AudioEvent, out: AudioNode, now: number): void {
    switch (ev.kind) {
      case 'GUNSHOT':
        this.playGunshot(out, ev.weaponId, ev.suppressed, now);
        break;
      case 'EXPLOSION':
        this.playExplosion(out, ev.blastKind, now);
        break;
      case 'DOOR_BREACH':
        this.playDoorBreach(out, now);
        break;
      case 'FLESH_IMPACT':
        this.playFleshImpact(out, ev.heavy, now);
        break;
      case 'GORE_SPLAT':
        this.playGoreSplat(out, ev.dismember, now);
        break;
      case 'CASING_CLINK':
        this.tone(out, now + 0.18, 0.045, 'sine', 4600, 3800, 0.04);
        this.tone(out, now + 0.27, 0.04, 'sine', 3900, 3200, 0.022);
        break;
      case 'SMOKE_HISS':
        this.noise(out, now, 0.65, 'highpass', 2600, 0.9, 0.15);
        break;
      case 'CLAYMORE_ARM':
        this.tone(out, now, 0.08, 'square', 980, 1240, 0.07);
        this.noise(out, now, 0.025, 'bandpass', 3200, 2.5, 0.06);
        break;
      case 'RELOAD':
        this.tone(out, now, 0.045, 'square', 760, 520, 0.075);
        this.noise(out, now + 0.09, 0.055, 'bandpass', 1800, 2.0, 0.08);
        this.tone(out, now + 0.17, 0.05, 'square', 540, 720, 0.06);
        break;
      case 'RADIO_CALLOUT':
        this.playRadioSquelch(out, ev.urgency === 'CRITICAL', now);
        break;
      case 'CAPTAIN_HOP':
        this.playRadioSquelch(out, true, now);
        this.tone(out, now + 0.05, 0.24, 'sawtooth', 540, 320, 0.14);
        break;
      case 'WEAPON_JAM':
        this.playWeaponJam(out, now);
        break;
      case 'COUGH_SFX':
        this.playCough(out, now);
        break;
      case 'HELMET_PING':
        this.tone(out, now, 0.22, 'sine', 3400, 2100, 0.22);
        this.noise(out, now, 0.04, 'bandpass', 3000, 2.4, 0.1);
        break;
      case 'CAS_MINIGUN':
        this.playCasMinigun(out, now);
        break;
      case 'FLARE_POP':
        this.tone(out, now, 0.18, 'triangle', 420, 160, 0.22);
        this.noise(out, now + 0.06, 0.35, 'highpass', 1800, 0.8, 0.14);
        break;
      case 'GLASS_SHATTER':
        this.playGlassShatter(out, now);
        break;
      case 'LIGHT_POP':
        this.noise(out, now, 0.06, 'highpass', 4200, 0.8, 0.26);
        this.tone(out, now, 0.07, 'triangle', 1200, 700, 0.16);
        this.tone(out, now + 0.03, 0.09, 'sine', 3200, 2600, 0.06);
        break;
      case 'CONCRETE_CRUMBLE':
        this.noise(out, now, 0.55, 'lowpass', 380, 0.9, 0.46);
        this.tone(out, now, 0.4, 'triangle', 110, 34, 0.3);
        this.noise(out, now + 0.12, 0.25, 'bandpass', 1400, 1.2, 0.18);
        break;
      case 'WOOD_SPLINTER':
        this.noise(out, now, 0.18, 'bandpass', 1100, 1.4, 0.3);
        this.noise(out, now + 0.02, 0.08, 'bandpass', 2200, 1.8, 0.14);
        break;
      case 'PROPANE_HISS':
        this.noise(out, now, 0.75, 'highpass', 2400, 1.6, 0.24);
        break;
      case 'SHUTTER_GRIND':
        this.tone(out, now, 0.45, 'sawtooth', 150, 115, 0.16);
        this.noise(out, now, 0.45, 'bandpass', 620, 2.0, 0.18);
        this.noise(out, now + 0.2, 0.12, 'bandpass', 1800, 2.4, 0.08);
        break;
      case 'BREAKER_CUT':
        this.tone(out, now, 0.35, 'sawtooth', 120, 38, 0.22);
        this.noise(out, now, 0.12, 'bandpass', 2400, 1.6, 0.14);
        this.tone(out, now + 0.18, 0.04, 'square', 1800, 900, 0.15);
        break;
      case 'CAR_ALARM':
        this.tone(out, now, 0.12, 'square', 960, 960, 0.11);
        this.tone(out, now + 0.16, 0.12, 'square', 720, 720, 0.11);
        this.tone(out, now + 0.32, 0.12, 'square', 960, 960, 0.11);
        this.tone(out, now + 0.48, 0.12, 'square', 720, 720, 0.11);
        break;
      case 'DSHK_THUMP':
        this.playDshk(out, now);
        break;
      case 'FLATLINE':
        // Long continuous flatline tone
        this.tone(out, now, 4.0, 'sine', 1000, 1000, 0.12, 0.02);
        this.tone(out, now, 4.0, 'sine', 2000, 2000, 0.025, 0.02);
        break;
      case 'AC130_FIRE':
        this.playAc130(out, ev.caliber, now);
        break;
      case 'AIRSTRIKE_A10':
        this.playA10(out, now);
        break;
      case 'AIRSTRIKE_JDAM':
        this.playJdam(out, now);
        break;
      case 'MORTAR_INCOMING':
        this.playMortarIncoming(out, now);
        break;
      case 'MORTAR_IMPACT':
        this.playMortarImpact(out, now);
        break;
      case 'SVEST_BEEP':
        this.playSvestBeep(out, now);
        break;
      case 'SVEST_DETONATE':
        this.playSvestDetonate(out, now);
        break;
      case 'EW_JAMMER_HUM':
        this.playJammerHum(out, now);
        break;
      case 'RADIO_JAMMED':
        this.playRadioJammed(out, now);
        break;
      case 'ISR_SWEEP':
        this.playIsrSweep(out, now);
        break;
      default:
        break;
    }
  }

  // --------------------------------------------------------------------------
  // Existing / core combat foley
  // --------------------------------------------------------------------------

  private playGunshot(out: AudioNode, weaponId: WeaponId, suppressed: boolean, now: number): void {
    const isSuppressed =
      suppressed || weaponId === 'M4_SUPPRESSED' || weaponId === 'PISTOL_9MM_SD';
    if (weaponId === 'RPG7') {
      this.noise(out, now, 0.45, 'bandpass', 620, 1.4, 0.36);
      this.tone(out, now, 0.35, 'sawtooth', 160, 58, 0.22);
      return;
    }
    if (isSuppressed) {
      this.noise(out, now, 0.09, 'bandpass', 1100, 1.2, 0.22);
      this.tone(out, now, 0.07, 'triangle', 185, 65, 0.26);
      return;
    }
    if (weaponId === 'DSHK_127') {
      this.playDshk(out, now);
      return;
    }
    if (weaponId === 'SHOTGUN_12G') {
      this.noise(out, now, 0.26, 'lowpass', 950, 0.8, 0.55);
      this.tone(out, now, 0.22, 'sawtooth', 130, 34, 0.44);
      return;
    }
    if (weaponId === 'MK11_DMR') {
      this.noise(out, now, 0.18, 'highpass', 1800, 0.9, 0.4);
      this.tone(out, now, 0.16, 'triangle', 220, 48, 0.38);
      return;
    }
    // AK-47 / RPK / M4 unsuppressed sharp crack
    this.noise(out, now, 0.14, 'bandpass', 1450, 0.9, 0.34);
    this.tone(out, now, 0.11, 'sawtooth', 170, 52, 0.28);
  }

  private playDshk(out: AudioNode, now: number): void {
    this.tone(out, now, 0.16, 'sawtooth', 135, 36, 0.44);
    this.noise(out, now, 0.18, 'lowpass', 880, 0.8, 0.42);
    this.tone(out, now, 0.2, 'sine', 70, 28, 0.34);
  }

  private playExplosion(
    out: AudioNode,
    kind: 'RPG' | 'CLAYMORE' | 'BREACH' | 'FLASHBANG',
    now: number
  ): void {
    if (kind === 'FLASHBANG') {
      this.noise(out, now, 0.16, 'highpass', 1600, 0.7, 0.52);
      this.tone(out, now + 0.04, 0.85, 'sine', 4200, 3950, 0.09);
      return;
    }
    if (kind === 'CLAYMORE') {
      this.noise(out, now, 0.5, 'bandpass', 900, 0.8, 0.62);
      this.noise(out, now, 0.32, 'highpass', 2200, 1.0, 0.28);
      this.tone(out, now, 0.45, 'sine', 105, 26, 0.5);
      return;
    }
    // RPG / BREACH sub-bass detonation + debris rumble
    this.noise(out, now, 0.75, 'lowpass', 520, 0.7, 0.7);
    this.tone(out, now, 0.62, 'sine', 95, 22, 0.62);
    this.noise(out, now + 0.05, 0.32, 'bandpass', 1800, 1.2, 0.32);
  }

  private playDoorBreach(out: AudioNode, now: number): void {
    this.tone(out, now, 0.28, 'triangle', 145, 38, 0.5);
    this.noise(out, now, 0.28, 'bandpass', 780, 1.1, 0.48);
    this.noise(out, now + 0.06, 0.16, 'highpass', 2200, 1.5, 0.24);
  }

  private playFleshImpact(out: AudioNode, heavy: boolean, now: number): void {
    this.tone(out, now, heavy ? 0.11 : 0.07, 'sine', heavy ? 120 : 165, 42, heavy ? 0.28 : 0.16);
    this.noise(out, now, 0.06, 'lowpass', 650, 1.2, heavy ? 0.22 : 0.12);
  }

  private playGoreSplat(out: AudioNode, dismember: boolean, now: number): void {
    // Wet squelch
    this.noise(out, now, dismember ? 0.22 : 0.14, 'bandpass', 520, 3.4, dismember ? 0.34 : 0.22);
    this.noise(out, now + 0.02, 0.11, 'lowpass', 340, 1.5, 0.18);
    this.tone(out, now, 0.14, 'triangle', 210, 58, 0.2);
    if (dismember) {
      this.noise(out, now + 0.05, 0.12, 'bandpass', 900, 3.0, 0.2);
      this.tone(out, now + 0.04, 0.16, 'triangle', 125, 40, 0.2);
    }
  }

  private playCough(out: AudioNode, now: number): void {
    // Wet lung cough: double rasp + low chest thump
    this.noise(out, now, 0.14, 'bandpass', 480, 3.0, 0.2);
    this.noise(out, now + 0.13, 0.14, 'bandpass', 420, 3.2, 0.18);
    this.noise(out, now, 0.1, 'lowpass', 220, 0.9, 0.12);
    this.tone(out, now, 0.12, 'sawtooth', 160, 90, 0.055);
  }

  private playWeaponJam(out: AudioNode, now: number): void {
    this.tone(out, now, 0.04, 'square', 2200, 1400, 0.16);
    this.noise(out, now, 0.03, 'bandpass', 3000, 2.6, 0.08);
    this.tone(out, now + 0.08, 0.035, 'square', 1500, 900, 0.09);
  }

  private playCasMinigun(out: AudioNode, now: number): void {
    // M134 brrrt + rotor wash
    this.tone(out, now, 0.32, 'sawtooth', 88, 64, 0.28);
    this.noise(out, now, 0.32, 'lowpass', 720, 1.0, 0.3);
    for (let i = 0; i < 6; i++) {
      const t = now + i * 0.045;
      this.noise(out, t, 0.04, 'bandpass', 1500 + (i % 2) * 250, 1.1, 0.24);
      this.tone(out, t, 0.038, 'sawtooth', 190, 90, 0.14);
    }
  }

  private playGlassShatter(out: AudioNode, now: number): void {
    this.noise(out, now, 0.22, 'highpass', 3200, 1.2, 0.28);
    this.tone(out, now, 0.09, 'triangle', 2900, 1900, 0.15);
    this.tone(out, now + 0.05, 0.07, 'sine', 3900, 3400, 0.08);
    this.tone(out, now + 0.1, 0.06, 'sine', 4700, 4200, 0.055);
    this.noise(out, now + 0.1, 0.14, 'highpass', 5200, 1.4, 0.1);
  }

  private playRadioSquelch(out: AudioNode, critical: boolean, now: number): void {
    this.noise(out, now, 0.05, 'bandpass', 2400, 2.8, 0.12);
    this.tone(
      out,
      now + 0.03,
      0.09,
      'sine',
      critical ? 1050 : 880,
      critical ? 720 : 1080,
      0.09
    );
  }

  // --------------------------------------------------------------------------
  // Cycle 6 air support / mortars / S-Vest / EW / ISR
  // --------------------------------------------------------------------------

  private playAc130(
    out: AudioNode,
    caliber: '25MM' | '40MM' | '105MM',
    now: number
  ): void {
    if (caliber === '25MM') {
      // Rapid high crack burst
      for (let i = 0; i < 4; i++) {
        const t = now + i * 0.055;
        this.noise(out, t, 0.04, 'highpass', 2200, 0.9, 0.24);
        this.tone(out, t, 0.045, 'sawtooth', 560, 190, 0.17);
        this.tone(out, t, 0.05, 'sine', 120, 48, 0.2);
      }
      return;
    }
    if (caliber === '40MM') {
      // Double thump
      for (let i = 0; i < 2; i++) {
        const t = now + i * 0.115;
        this.noise(out, t, 0.24, 'lowpass', 440, 0.8, 0.46);
        this.tone(out, t, 0.22, 'sine', 92, 34, 0.48);
      }
      this.noise(out, now, 0.06, 'highpass', 2000, 0.9, 0.16);
      return;
    }
    // 105MM deep concussive boom with sub sweep
    this.tone(out, now, 0.95, 'sine', 78, 20, 0.74);
    this.noise(out, now, 0.9, 'lowpass', 320, 0.7, 0.68);
    this.noise(out, now, 0.07, 'highpass', 1800, 0.8, 0.24);
    this.tone(out, now + 0.05, 1.2, 'sine', 55, 16, 0.4, 0.02);
    this.noise(out, now + 0.3, 0.85, 'lowpass', 180, 0.6, 0.26, 80, 0.05);
  }

  private playA10(out: AudioNode, now: number): void {
    // Delayed iconic BRRRRRRT (~0.4s after callout) + shockwave boom
    const t0 = now + 0.4;
    this.noise(out, t0, 1.0, 'lowpass', 2400, 0.7, 0.22, 400, 0.08);
    for (let i = 0; i < 16; i++) {
      const t = t0 + i * 0.06;
      this.noise(out, t, 0.042, 'bandpass', 1400 + (i % 3) * 220, 1.0, 0.24);
      this.tone(out, t, 0.038, 'sawtooth', 250, 110, 0.15);
    }
    // Shockwave boom
    const tb = t0 + 0.6;
    this.tone(out, tb, 0.6, 'sine', 82, 22, 0.52);
    this.noise(out, tb, 0.58, 'lowpass', 520, 0.7, 0.48);
    this.tone(out, tb + 0.05, 0.9, 'sine', 48, 20, 0.28, 0.02);
  }

  private playJdam(out: AudioNode, now: number): void {
    // Huge double concussion boom + long rumble decay
    this.tone(out, now, 1.0, 'sine', 72, 20, 0.85);
    this.noise(out, now, 0.9, 'lowpass', 380, 0.7, 0.78);
    this.noise(out, now, 0.08, 'highpass', 1800, 0.8, 0.34);

    const t2 = now + 0.24;
    this.tone(out, t2, 1.2, 'sine', 56, 16, 0.7);
    this.noise(out, t2, 1.2, 'lowpass', 250, 0.7, 0.6);

    // Long rumble decay
    this.noise(out, now + 0.3, 2.6, 'lowpass', 170, 0.6, 0.5, 60, 0.08);
    this.tone(out, now + 0.3, 2.4, 'sine', 42, 28, 0.3, 0.06);
  }

  private playMortarIncoming(out: AudioNode, now: number): void {
    // Descending soft whistle: 1600 -> 400 Hz over 2.2s
    this.tone(out, now, 2.2, 'sine', 1600, 400, 0.085, 0.12);
    this.tone(out, now, 2.2, 'sine', 3200, 800, 0.022, 0.14);
  }

  private playMortarImpact(out: AudioNode, now: number): void {
    this.tone(out, now, 0.6, 'sine', 95, 24, 0.68);
    this.noise(out, now, 0.65, 'lowpass', 520, 0.75, 0.62);
    this.noise(out, now + 0.08, 0.35, 'bandpass', 1400, 1.2, 0.28);
    this.noise(out, now + 0.2, 0.5, 'lowpass', 220, 0.7, 0.24, 90, 0.04);
  }

  private playSvestBeep(out: AudioNode, now: number): void {
    // Frantic metallic click/beep, double pulse
    this.tone(out, now, 0.055, 'square', 1800, 1750, 0.12, 0.002);
    this.noise(out, now, 0.028, 'bandpass', 3200, 2.4, 0.05);
    this.tone(out, now + 0.09, 0.055, 'square', 1800, 1720, 0.11, 0.002);
  }

  private playSvestDetonate(out: AudioNode, now: number): void {
    this.tone(out, now, 0.85, 'sine', 88, 18, 0.85);
    this.noise(out, now, 0.8, 'lowpass', 700, 0.7, 0.75);
    this.noise(out, now, 0.12, 'highpass', 2400, 0.8, 0.35);
    this.noise(out, now + 0.06, 0.5, 'bandpass', 1200, 1.2, 0.3);
  }

  private playJammerHum(out: AudioNode, now: number): void {
    // Pulsing low saw hum + static buzz, short
    for (let i = 0; i < 3; i++) {
      const t = now + i * 0.28;
      this.tone(out, t, 0.24, 'sawtooth', 90, 84, 0.18, 0.02);
      this.noise(out, t, 0.24, 'bandpass', 1100, 1.2, 0.1, undefined, 0.02);
    }
  }

  private playRadioJammed(out: AudioNode, now: number): void {
    this.noise(out, now, 0.35, 'bandpass', 2400, 3.0, 0.18);
    this.tone(out, now + 0.05, 0.12, 'square', 1400, 900, 0.055);
    this.noise(out, now + 0.1, 0.22, 'highpass', 3000, 0.9, 0.08);
  }

  private playIsrSweep(out: AudioNode, now: number): void {
    // Soft radar ping with secondary return
    this.tone(out, now, 0.16, 'sine', 1320, 1280, 0.07, 0.02);
    this.tone(out, now + 0.34, 0.2, 'sine', 1300, 1260, 0.042, 0.02);
  }

  // --------------------------------------------------------------------------
  // Subtle EW jammer static bed (managed by update)
  // --------------------------------------------------------------------------

  private ensureBed(): void {
    if (this.bedCreated || !this.ctx || !this.masterGain || !this.noiseBuffer) return;
    const ctx = this.ctx;
    try {
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.value = 58;
      const humFilter = ctx.createBiquadFilter();
      humFilter.type = 'lowpass';
      humFilter.frequency.value = 190;
      humFilter.Q.value = 0.8;
      const humGain = ctx.createGain();
      humGain.gain.value = 0;
      osc.connect(humFilter);
      humFilter.connect(humGain);
      humGain.connect(this.masterGain);
      osc.start();

      const noiseSrc = ctx.createBufferSource();
      noiseSrc.buffer = this.noiseBuffer;
      noiseSrc.loop = true;
      const staticFilter = ctx.createBiquadFilter();
      staticFilter.type = 'bandpass';
      staticFilter.frequency.value = 1300;
      staticFilter.Q.value = 1.1;
      const staticGain = ctx.createGain();
      staticGain.gain.value = 0;
      noiseSrc.connect(staticFilter);
      staticFilter.connect(staticGain);
      staticGain.connect(this.masterGain);
      noiseSrc.start();

      this.bedOsc = osc;
      this.bedNoise = noiseSrc;
      this.bedHumGain = humGain;
      this.bedStaticGain = staticGain;
      this.bedCreated = true;
    } catch {
      this.bedCreated = false;
    }
  }
}

export function createOccludedFoley(): OccludedAudioAPI {
  return new OccludedFoleyEngine();
}

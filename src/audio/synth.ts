import type { AudioEvent, WeaponId } from '../sim/types';

// ============================================================================
// Pure Web Audio Procedural Foley & Combat Synth (Zero External Audio Files)
// ============================================================================

export class CombatAudioSynth {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private muted = false;
  private masterGain: GainNode | null = null;

  public unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {});
      }
      return;
    }
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    try {
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : 0.42;
      this.masterGain.connect(this.ctx.destination);

      // Pre-build 1.5s white noise buffer
      const length = Math.floor(this.ctx.sampleRate * 1.5);
      const buf = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
      const data = buf.getChannelData(0);
      let s = 1234567;
      for (let i = 0; i < length; i++) {
        s = (s * 16807) % 2147483647;
        data[i] = (s / 2147483647) * 2 - 1;
      }
      this.noiseBuffer = buf;
    } catch {
      this.ctx = null;
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.42, this.ctx.currentTime, 0.02);
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public consumeEvents(events: AudioEvent[]): void {
    if (this.muted || !this.ctx || !this.masterGain || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    // Cap simultaneous audio triggers per tick to prevent clipping
    let budget = 8;
    for (const ev of events) {
      if (budget-- <= 0) break;
      switch (ev.kind) {
        case 'GUNSHOT':
          this.playGunshot(ev.weaponId, ev.suppressed, now);
          break;
        case 'EXPLOSION':
          this.playExplosion(ev.blastKind, now);
          break;
        case 'DOOR_BREACH':
          this.playDoorBreach(now);
          break;
        case 'FLESH_IMPACT':
          this.playFleshImpact(ev.heavy, now);
          break;
        case 'GORE_SPLAT':
          this.playGoreSplat(ev.dismember, now);
          break;
        case 'CASING_CLINK':
          this.playCasingClink(now);
          break;
        case 'SMOKE_HISS':
          this.playSmokeHiss(now);
          break;
        case 'CLAYMORE_ARM':
          this.playTone(980, 1240, 0.08, 'square', 0.07, now);
          break;
        case 'RADIO_CALLOUT':
          this.playRadioSquelch(ev.urgency === 'CRITICAL', now);
          break;
        case 'CAPTAIN_HOP':
          this.playRadioSquelch(true, now);
          this.playTone(540, 320, 0.24, 'sawtooth', 0.14, now + 0.05);
          break;
        case 'WEAPON_JAM':
          this.playTone(2200, 1400, 0.04, 'square', 0.16, now);
          break;
        case 'COUGH_SFX':
          this.playNoiseBurst(0.18, 'bandpass', 520, 3.2, 0.16, now);
          break;
        case 'HELMET_PING':
          this.playTone(3400, 2100, 0.22, 'sine', 0.22, now);
          break;
        case 'CAS_MINIGUN':
          // Iconic M134 minigun brrrrt + low helicopter rotor wash
          this.playTone(88, 64, 0.26, 'sawtooth', 0.36, now);
          this.playNoiseBurst(0.28, 'lowpass', 720, 1.0, 0.42, now);
          break;
        case 'FLARE_POP':
          this.playTone(420, 160, 0.18, 'triangle', 0.22, now);
          this.playNoiseBurst(0.35, 'highpass', 1800, 0.8, 0.14, now + 0.06);
          break;
        case 'GLASS_SHATTER':
        case 'LIGHT_POP':
          this.playNoiseBurst(0.22, 'highpass', 3200, 1.2, 0.28, now);
          this.playTone(2900, 1900, 0.08, 'triangle', 0.15, now);
          break;
        case 'CONCRETE_CRUMBLE':
          this.playNoiseBurst(0.55, 'lowpass', 380, 0.9, 0.46, now);
          this.playTone(110, 34, 0.4, 'triangle', 0.3, now);
          break;
        case 'WOOD_SPLINTER':
          this.playNoiseBurst(0.18, 'bandpass', 1100, 1.4, 0.3, now);
          break;
        case 'PROPANE_HISS':
          this.playNoiseBurst(0.75, 'highpass', 2400, 1.6, 0.26, now);
          break;
        case 'SHUTTER_GRIND':
          this.playTone(150, 115, 0.45, 'sawtooth', 0.16, now);
          this.playNoiseBurst(0.45, 'bandpass', 620, 2.0, 0.18, now);
          break;
        case 'BREAKER_CUT':
          this.playTone(120, 38, 0.35, 'sawtooth', 0.22, now);
          this.playTone(1800, 900, 0.04, 'square', 0.15, now + 0.18);
          break;
        case 'CAR_ALARM':
          this.playTone(960, 960, 0.12, 'square', 0.16, now);
          this.playTone(720, 720, 0.12, 'square', 0.16, now + 0.16);
          break;
        case 'DSHK_THUMP':
          this.playTone(135, 36, 0.14, 'sawtooth', 0.44, now);
          this.playNoiseBurst(0.16, 'lowpass', 880, 0.8, 0.42, now);
          break;
        case 'FLATLINE':
          this.playTone(1420, 1420, 0.9, 'sine', 0.14, now);
          break;
      }
    }
  }

  private playNoiseBurst(
    duration: number,
    filterType: BiquadFilterType,
    freq: number,
    q: number,
    gainPeak: number,
    startTime: number
  ): void {
    if (!this.ctx || !this.noiseBuffer || !this.masterGain) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(freq, startTime);
    filter.Q.value = q;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gainPeak, startTime);
    g.gain.exponentialRampToValueAtTime(0.001, startTime + duration);

    src.connect(filter);
    filter.connect(g);
    g.connect(this.masterGain);
    src.start(startTime);
    src.stop(startTime + duration + 0.02);
  }

  private playTone(
    freqStart: number,
    freqEnd: number,
    duration: number,
    type: OscillatorType,
    gainPeak: number,
    startTime: number
  ): void {
    if (!this.ctx || !this.masterGain) return;
    const osc = this.ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freqStart, startTime);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), startTime + duration);

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gainPeak, startTime);
    g.gain.exponentialRampToValueAtTime(0.001, startTime + duration);

    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(startTime);
    osc.stop(startTime + duration + 0.02);
  }

  private playGunshot(weaponId: WeaponId, suppressed: boolean, now: number): void {
    if (weaponId === 'RPG7') {
      // RPG whoosh launch
      this.playNoiseBurst(0.45, 'bandpass', 620, 1.4, 0.36, now);
      this.playTone(160, 58, 0.35, 'sawtooth', 0.22, now);
      return;
    }
    if (suppressed) {
      // Tight muffled M4 punch
      this.playNoiseBurst(0.09, 'bandpass', 1100, 1.2, 0.22, now);
      this.playTone(185, 65, 0.07, 'triangle', 0.26, now);
      return;
    }
    if (weaponId === 'SHOTGUN_12G') {
      // Heavy 12G boom
      this.playNoiseBurst(0.26, 'lowpass', 950, 0.8, 0.55, now);
      this.playTone(130, 34, 0.22, 'sawtooth', 0.44, now);
      return;
    }
    if (weaponId === 'MK11_DMR') {
      // Supersonic 7.62 crack
      this.playNoiseBurst(0.18, 'highpass', 1800, 0.9, 0.4, now);
      this.playTone(220, 48, 0.16, 'triangle', 0.38, now);
      return;
    }
    // AK-47 / RPK sharp crack
    this.playNoiseBurst(0.14, 'bandpass', 1450, 0.9, 0.34, now);
    this.playTone(170, 52, 0.11, 'sawtooth', 0.28, now);
  }

  private playExplosion(
    kind: 'RPG' | 'CLAYMORE' | 'BREACH' | 'FLASHBANG',
    now: number
  ): void {
    if (kind === 'FLASHBANG') {
      // Sharp bang + brief high-pitched tinnitus ring
      this.playNoiseBurst(0.16, 'highpass', 1600, 0.7, 0.52, now);
      this.playTone(4200, 3950, 0.85, 'sine', 0.09, now + 0.04);
      return;
    }
    // Sub-bass detonation + debris rumble
    this.playNoiseBurst(0.75, 'lowpass', 520, 0.7, 0.7, now);
    this.playTone(95, 22, 0.62, 'sine', 0.62, now);
    this.playNoiseBurst(0.32, 'bandpass', 1800, 1.2, 0.32, now + 0.05);
  }

  private playDoorBreach(now: number): void {
    this.playTone(145, 38, 0.28, 'triangle', 0.5, now);
    this.playNoiseBurst(0.28, 'bandpass', 780, 1.1, 0.48, now);
    this.playNoiseBurst(0.16, 'highpass', 2200, 1.5, 0.24, now + 0.06);
  }

  private playFleshImpact(heavy: boolean, now: number): void {
    this.playTone(heavy ? 120 : 165, 42, heavy ? 0.11 : 0.07, 'sine', heavy ? 0.28 : 0.16, now);
    this.playNoiseBurst(0.06, 'lowpass', 650, 1.2, heavy ? 0.22 : 0.12, now);
  }

  private playGoreSplat(dismember: boolean, now: number): void {
    this.playNoiseBurst(dismember ? 0.22 : 0.12, 'bandpass', 540, 2.2, dismember ? 0.34 : 0.2, now);
    this.playTone(210, 58, 0.14, 'triangle', 0.22, now);
  }

  private playCasingClink(now: number): void {
    this.playTone(4600, 3800, 0.045, 'sine', 0.04, now + 0.18);
  }

  private playSmokeHiss(now: number): void {
    this.playNoiseBurst(0.65, 'highpass', 2600, 0.9, 0.15, now);
  }

  private playRadioSquelch(critical: boolean, now: number): void {
    this.playNoiseBurst(0.05, 'bandpass', 2400, 2.8, 0.12, now);
    this.playTone(critical ? 1050 : 880, critical ? 720 : 1080, 0.09, 'sine', 0.09, now + 0.03);
  }
}

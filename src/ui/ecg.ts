import type { SimOperator } from '../sim/types';

// ============================================================================
// Live Corner Biometric ECG Telemetry Monitor (Pure 2D Canvas — Zero 3D Pass)
// ============================================================================

export class BiometricEcgMonitor {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private samples: number[] = [];
  private maxSamples = 110;
  private phase = 0;
  private flatlineTimer = 0;
  private glitchTimer = 0;
  private lastOpId = '';

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.samples = new Array(this.maxSamples).fill(0);
  }

  public triggerFlatlineGlitch(): void {
    this.flatlineTimer = 0.85;
    this.glitchTimer = 0.4;
  }

  public reset(): void {
    this.flatlineTimer = 0;
    this.glitchTimer = 0;
    this.phase = 0;
    this.lastOpId = '';
    this.samples.fill(0);
  }

  public update(op: SimOperator | undefined, dt: number): void {
    const w = this.canvas.width;
    const h = this.canvas.height;
    const ctx = this.ctx;

    if (op && this.lastOpId && op.id !== this.lastOpId && this.flatlineTimer > 0) {
      // keep brief flatline/glitch transition visible as ECG snaps to new lead!
    }
    if (op) this.lastOpId = op.id;

    if (this.flatlineTimer > 0) this.flatlineTimer = Math.max(0, this.flatlineTimer - dt);
    if (this.glitchTimer > 0) this.glitchTimer = Math.max(0, this.glitchTimer - dt);

    const isFlatline = !op || op.healthState === 'KIA' || this.flatlineTimer > 0;
    const isCritical =
      !isFlatline &&
      (op.healthState === 'BLEEDING' || op.healthState === 'DOWNED' || op.lungTrauma);
    const isElevated = !isFlatline && !isCritical && (op.suppression >= 40 || op.heartRateBpm >= 115);

    const bpm = isFlatline ? 0 : Math.max(45, op.heartRateBpm || 72);
    const beatsPerSec = bpm / 60;

    // Advance ECG waveform synthesis (P-QRS-T complex + arrhythmia jitter on trauma)
    this.phase += dt * beatsPerSec;
    if (this.phase >= 1) this.phase -= 1;

    let sample = 0;
    if (!isFlatline) {
      const p = this.phase;
      if (p > 0.1 && p < 0.18) sample = 0.18 * Math.sin(((p - 0.1) / 0.08) * Math.PI);
      else if (p >= 0.22 && p < 0.25) sample = -0.22;
      else if (p >= 0.25 && p < 0.29) sample = 0.95; // R-spike
      else if (p >= 0.29 && p < 0.33) sample = -0.38;
      else if (p >= 0.44 && p < 0.56) sample = 0.26 * Math.sin(((p - 0.44) / 0.12) * Math.PI);
      if (isCritical) {
        sample += Math.sin(this.phase * 47) * 0.22; // Arrhythmia jitter
      }
    }

    this.samples.push(sample);
    if (this.samples.length > this.maxSamples) this.samples.shift();

    // Background + subtle medical grid
    ctx.fillStyle = '#081014';
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = 'rgba(72, 130, 110, 0.15)';
    ctx.lineWidth = 1;
    for (let x = 0; x < w; x += 18) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    for (let y = 0; y < h; y += 16) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    // Glitch static scanlines during KIA captain-hop transition
    if (this.glitchTimer > 0) {
      ctx.fillStyle = 'rgba(255, 64, 58, 0.26)';
      for (let i = 0; i < 6; i++) {
        ctx.fillRect(0, (i * 11 + Math.floor(this.glitchTimer * 80)) % h, w, 3);
      }
    }

    // Waveform trace
    const strokeColor = isFlatline
      ? '#ff3b30'
      : isCritical
        ? '#ff453a'
        : isElevated
          ? '#ffbd45'
          : '#48f082';

    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    const midY = h * 0.62;
    const amp = h * 0.38;
    for (let i = 0; i < this.samples.length; i++) {
      const px = (i / (this.maxSamples - 1)) * w;
      const py = midY - this.samples[i] * amp;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();

    // Top telemetry text (callsign + BPM + active trauma flags)
    ctx.font = 'bold 10px monospace';
    ctx.fillStyle = strokeColor;
    const label = isFlatline
      ? 'FLATLINE // KIA'
      : `${op.callsign}  ${bpm} BPM`;
    ctx.fillText(label, 6, 12);

    if (op && !isFlatline) {
      const flags: string[] = [];
      if (op.lungTrauma) flags.push('LUNG');
      if (op.armWounded) flags.push('ARM');
      if (op.legWounded) flags.push('LEG');
      if (op.jamTicksLeft > 0) flags.push('JAM');
      if (op.usingSidearm) flags.push('9MM');
      if (flags.length > 0) {
        ctx.fillStyle = '#ff6b5c';
        ctx.fillText(flags.join('·'), w - 6 - flags.join('·').length * 6.4, 12);
      }
    }
  }
}

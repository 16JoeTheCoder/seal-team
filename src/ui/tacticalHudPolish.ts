// ============================================================================
// SANDLINE: BLACK DUST — Cycle 7 Builder B3: Tactical HUD Polish (DOM-only)
// Crisp military HUD overlay injected into the live mission HUD container:
// compass bearing tape, fire-support bar, follow-cam / optics / AAR indicators.
// No three.js. All updates are cheap text/class/transform writes per frame.
// ============================================================================

import type { HudPolishAPI, HudPolishInfo } from './polishContracts';
import type { SimState } from '../sim/types';
import { TICK_RATE } from '../sim/config';

const STYLE_ID = 'sandline-hud-polish-style';
const PX_PER_DEG = 3; // compass tape scale
const TAPE_MIN_DEG = -360; // tape covers 3 full rotations for seamless wrap
const TAPE_MAX_DEG = 720;
const CARDINALS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

const HUD_CSS = `
.slp-root {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 30; /* above canvas, below debrief overlays */
  font-family: ui-monospace, 'Cascadia Mono', 'JetBrains Mono', Consolas, 'Courier New', monospace;
  color: #9fb8a4;
  letter-spacing: 0.06em;
  user-select: none;
  -webkit-user-select: none;
}
.slp-root * { box-sizing: border-box; margin: 0; padding: 0; }

/* ---- Compass bearing strip -------------------------------------------- */
.slp-compass {
  position: absolute;
  top: 10px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  flex-direction: column;
  align-items: center;
}
.slp-compass-window {
  position: relative;
  width: 340px;
  height: 34px;
  overflow: hidden;
  background: rgba(6, 10, 8, 0.62);
  border: 1px solid rgba(125, 255, 154, 0.28);
  border-radius: 3px;
  box-shadow: 0 0 12px rgba(0, 0, 0, 0.45) inset;
}
.slp-compass-window::before,
.slp-compass-window::after {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  width: 42px;
  z-index: 2;
  pointer-events: none;
}
.slp-compass-window::before { left: 0; background: linear-gradient(90deg, rgba(6,10,8,0.95), rgba(6,10,8,0)); }
.slp-compass-window::after { right: 0; background: linear-gradient(270deg, rgba(6,10,8,0.95), rgba(6,10,8,0)); }
.slp-compass-tape {
  position: absolute;
  top: 0;
  left: 50%;
  height: 100%;
  width: ${ (TAPE_MAX_DEG - TAPE_MIN_DEG) * PX_PER_DEG }px;
  transition: transform 90ms linear;
  will-change: transform;
}
.slp-tick {
  position: absolute;
  top: 0;
  width: 1px;
  height: 7px;
  background: rgba(159, 184, 164, 0.55);
}
.slp-tick-mid { height: 11px; background: rgba(159, 184, 164, 0.85); }
.slp-tick-major { height: 14px; width: 2px; background: #7dff9a; }
.slp-tick-label {
  position: absolute;
  top: 15px;
  left: 50%;
  transform: translateX(-50%);
  font-size: 10px;
  line-height: 1;
  color: #9fb8a4;
  white-space: nowrap;
}
.slp-tick-major .slp-tick-label {
  font-size: 12px;
  font-weight: 700;
  color: #7dff9a;
  text-shadow: 0 0 6px rgba(125, 255, 154, 0.5);
}
.slp-caret {
  width: 0;
  height: 0;
  margin-top: -1px;
  border-left: 6px solid transparent;
  border-right: 6px solid transparent;
  border-top: 7px solid #7dff9a;
  filter: drop-shadow(0 0 4px rgba(125, 255, 154, 0.6));
}
.slp-heading {
  margin-top: 3px;
  padding: 2px 10px;
  font-size: 12px;
  font-weight: 700;
  color: #7dff9a;
  background: rgba(6, 10, 8, 0.62);
  border: 1px solid rgba(125, 255, 154, 0.28);
  border-radius: 3px;
  text-shadow: 0 0 6px rgba(125, 255, 154, 0.4);
}

/* ---- Fire support bar --------------------------------------------------- */
.slp-firebar {
  position: absolute;
  left: 12px;
  bottom: 12px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  max-width: min(620px, calc(100% - 24px));
}
.slp-fs-btn {
  pointer-events: auto;
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 9px;
  font: inherit;
  font-size: 11px;
  letter-spacing: 0.06em;
  color: #cfe6d4;
  background: rgba(6, 10, 8, 0.72);
  border: 1px solid rgba(125, 255, 154, 0.3);
  border-radius: 3px;
  transition: background 120ms linear, border-color 120ms linear;
}
.slp-fs-btn:hover { background: rgba(20, 34, 24, 0.85); border-color: rgba(125, 255, 154, 0.65); }
.slp-fs-btn:active { background: rgba(38, 60, 42, 0.9); }
.slp-fs-key { color: #7dff9a; font-weight: 700; }
.slp-fs-badge {
  padding: 1px 5px;
  font-size: 10px;
  font-weight: 700;
  color: #7dff9a;
  border: 1px solid rgba(125, 255, 154, 0.35);
  border-radius: 2px;
}
.slp-fs-badge.slp-live {
  color: #ffd27d;
  border-color: rgba(255, 180, 84, 0.6);
  text-shadow: 0 0 6px rgba(255, 180, 84, 0.5);
}
.slp-fs-btn.slp-blocked { border-color: rgba(255, 77, 77, 0.55); }
.slp-fs-btn.slp-blocked .slp-fs-badge { color: #ff6b6b; border-color: rgba(255, 77, 77, 0.55); }
.slp-ew {
  padding: 6px 9px;
  font-size: 11px;
  font-weight: 700;
  color: #ff4d4d;
  background: rgba(40, 6, 6, 0.78);
  border: 1px solid rgba(255, 77, 77, 0.7);
  border-radius: 3px;
  text-shadow: 0 0 8px rgba(255, 77, 77, 0.6);
}
.slp-ew.slp-flash { animation: slp-ew-flash 0.7s steps(2, jump-none) infinite; }
.slp-hidden { display: none !important; }
@keyframes slp-ew-flash {
  0% { opacity: 1; }
  50% { opacity: 0.35; }
  100% { opacity: 1; }
}

/* ---- Follow-cam / optics / AAR indicators ------------------------------- */
.slp-status-col {
  position: absolute;
  right: 12px;
  bottom: 12px;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
}
.slp-follow, .slp-optics {
  padding: 5px 9px;
  font-size: 11px;
  font-weight: 700;
  background: rgba(6, 10, 8, 0.72);
  border: 1px solid rgba(159, 184, 164, 0.3);
  border-radius: 3px;
}
.slp-follow.slp-locked {
  color: #7dff9a;
  border-color: rgba(125, 255, 154, 0.45);
  text-shadow: 0 0 6px rgba(125, 255, 154, 0.4);
}
.slp-follow.slp-free {
  color: #ffb454;
  border-color: rgba(255, 180, 84, 0.55);
  text-shadow: 0 0 6px rgba(255, 180, 84, 0.45);
}
.slp-optics.slp-opt-green { color: #7dff9a; border-color: rgba(125, 255, 154, 0.45); }
.slp-optics.slp-opt-white { color: #f2f6f2; border-color: rgba(242, 246, 242, 0.5); }
.slp-optics.slp-opt-amber { color: #ffb454; border-color: rgba(255, 180, 84, 0.55); }
.slp-optics.slp-opt-off { color: #6d8272; border-color: rgba(109, 130, 114, 0.35); }
.slp-aar {
  position: absolute;
  top: 12px;
  right: 12px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 9px;
  font-size: 11px;
  font-weight: 700;
  color: #ff6b6b;
  background: rgba(24, 6, 6, 0.75);
  border: 1px solid rgba(255, 77, 77, 0.55);
  border-radius: 3px;
}
.slp-aar-dot { animation: slp-ew-flash 1.1s steps(2, jump-none) infinite; }
.slp-aar-slow { color: #ffb454; }
.slp-aar-state { color: #cfe6d4; }

/* ---- Responsive ---------------------------------------------------------- */
@media (max-width: 720px) {
  .slp-compass-window { width: 220px; height: 30px; }
  .slp-heading { font-size: 11px; }
  .slp-fs-btn { padding: 5px 6px; font-size: 10px; }
  .slp-firebar { left: 8px; bottom: 8px; gap: 4px; }
  .slp-status-col { right: 8px; bottom: 64px; }
  .slp-follow, .slp-optics, .slp-aar, .slp-ew { font-size: 10px; }
}
@media (max-width: 460px) {
  .slp-compass-window { width: 160px; }
  .slp-fs-label { display: none; }
}
`;

interface FireButton {
  el: HTMLButtonElement;
  badge: HTMLElement;
  code: string;
  key: string;
}

function div(className: string): HTMLDivElement {
  const el = document.createElement('div');
  el.className = className;
  return el;
}

function span(className: string, text: string): HTMLSpanElement {
  const el = document.createElement('span');
  el.className = className;
  el.textContent = text;
  return el;
}

/** Write text only when it actually changed (no per-frame churn). */
function setText(el: HTMLElement | null, text: string): void {
  if (el && el.textContent !== text) el.textContent = text;
}

function wrapDelta(deg: number): number {
  let d = deg % 360;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return d;
}

function ticksToSeconds(ticks: number): number {
  return Math.max(0, Math.ceil(ticks / TICK_RATE));
}

export function createHudPolish(): HudPolishAPI {
  // ---- Build DOM once -----------------------------------------------------
  const root = div('slp-root');

  // 1. Compass bearing strip
  const compass = div('slp-compass');
  compass.dataset.testid = 'compass-strip';
  const compassWindow = div('slp-compass-window');
  const tape = div('slp-compass-tape');
  const fragment = document.createDocumentFragment();
  for (let deg = TAPE_MIN_DEG; deg <= TAPE_MAX_DEG; deg += 5) {
    const norm = ((deg % 360) + 360) % 360;
    const isMajor = norm % 45 === 0;
    const isMid = !isMajor && norm % 15 === 0;
    const tick = span(
      isMajor ? 'slp-tick slp-tick-major' : isMid ? 'slp-tick slp-tick-mid' : 'slp-tick',
      ''
    );
    tick.style.left = `${(deg - TAPE_MIN_DEG) * PX_PER_DEG}px`;
    if (isMajor) {
      tick.appendChild(span('slp-tick-label', CARDINALS[norm / 45] ?? 'N'));
    } else if (isMid) {
      tick.appendChild(span('slp-tick-label', String(norm).padStart(3, '0')));
    }
    fragment.appendChild(tick);
  }
  tape.appendChild(fragment);
  compassWindow.appendChild(tape);
  const caret = div('slp-caret');
  const headingReadout = div('slp-heading');
  headingReadout.textContent = '000° N';
  compass.appendChild(compassWindow);
  compass.appendChild(caret);
  compass.appendChild(headingReadout);
  root.appendChild(compass);

  // 2. Fire support bar
  const firebar = div('slp-firebar');
  firebar.dataset.testid = 'fire-support-bar';
  const buttonDefs: { code: string; key: string; testid: string; label: string }[] = [
    { code: 'KeyX', key: 'x', testid: 'fs-littlebird', label: 'LITTLE BIRD' },
    { code: 'KeyZ', key: 'z', testid: 'fs-a10', label: 'A-10 / JDAM' },
    { code: 'KeyY', key: 'y', testid: 'fs-ac130', label: 'AC-130 ORBIT [25/40/105]' },
    { code: 'KeyI', key: 'i', testid: 'fs-isr', label: 'MQ-9 ISR' },
  ];
  const buttons: FireButton[] = [];
  const badges: Record<string, HTMLElement> = {};
  for (const def of buttonDefs) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'slp-fs-btn';
    btn.dataset.testid = def.testid;
    btn.appendChild(span('slp-fs-key', `[${def.key.toUpperCase()}]`));
    btn.appendChild(span('slp-fs-label', def.label));
    const badge = span('slp-fs-badge', 'RDY');
    btn.appendChild(badge);
    firebar.appendChild(btn);
    buttons.push({ el: btn, badge, code: def.code, key: def.key });
    badges[def.testid] = badge;
  }
  const ewWarning = div('slp-ew slp-flash slp-hidden');
  ewWarning.dataset.testid = 'ew-warning';
  ewWarning.textContent = 'EW JAMMED — CAS BLOCKED';
  firebar.appendChild(ewWarning);
  root.appendChild(firebar);

  // 3 + 4. Follow-cam lock & optics indicators
  const statusCol = div('slp-status-col');
  const followIndicator = div('slp-follow slp-free');
  followIndicator.dataset.testid = 'follow-indicator';
  followIndicator.textContent = 'FREE-CAM — [SPACE] RE-LOCK';
  const opticsIndicator = div('slp-optics slp-opt-off');
  opticsIndicator.dataset.testid = 'optics-indicator';
  opticsIndicator.textContent = 'OPTICS: OFF';
  statusCol.appendChild(followIndicator);
  statusCol.appendChild(opticsIndicator);
  root.appendChild(statusCol);

  // 5. After-action replay tape
  const aar = div('slp-aar slp-hidden');
  const aarDot = span('slp-aar-dot', '●');
  const aarLabel = span('slp-aar-label', 'AAR REPLAY');
  const aarSlow = span('slp-aar-slow slp-hidden', '0.5× SLOW-MO');
  const aarState = span('slp-aar-state', 'PLAYING');
  aar.appendChild(aarDot);
  aar.appendChild(aarLabel);
  aar.appendChild(aarSlow);
  aar.appendChild(aarState);
  root.appendChild(aar);

  // ---- Lifecycle state ----------------------------------------------------
  let attached = false;
  let currentContainer: HTMLElement | null = null;
  let ownedStyle: HTMLStyleElement | null = null;
  let disposed = false;
  let continuousHeading = 0;
  let lastHeading: number | null = null;
  let recenterRaf = 0;
  const clickHandlers: { el: HTMLButtonElement; fn: (ev: MouseEvent) => void }[] = [];

  function injectStyle(): void {
    if (typeof document === 'undefined' || !document.head) return;
    const existing = document.getElementById(STYLE_ID);
    if (existing) return; // single shared stylesheet, reuse if already present
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = HUD_CSS;
    document.head.appendChild(style);
    ownedStyle = style;
  }

  function applyTapeTransform(withTransition: boolean): void {
    tape.style.transition = withTransition ? '' : 'none';
    tape.style.transform = `translateX(${-(continuousHeading - TAPE_MIN_DEG) * PX_PER_DEG}px)`;
  }

  function updateCompass(yawRad: number): void {
    if (!Number.isFinite(yawRad)) return;
    const heading = (((yawRad * 180) / Math.PI) % 360 + 360) % 360;
    if (lastHeading === null) {
      continuousHeading = heading;
      applyTapeTransform(false);
    } else {
      continuousHeading += wrapDelta(heading - lastHeading);
      // Recenter when drifting far from [0,360) so the 3-rotation tape never runs out.
      if (continuousHeading < -180 || continuousHeading >= 540) {
        continuousHeading += continuousHeading < 0 ? 360 : -360;
        applyTapeTransform(false);
        if (recenterRaf) cancelAnimationFrame(recenterRaf);
        recenterRaf = requestAnimationFrame(() => {
          recenterRaf = 0;
          if (!disposed) tape.style.transition = '';
        });
      } else {
        applyTapeTransform(true);
      }
    }
    lastHeading = heading;
    const rounded = Math.round(heading) % 360;
    const cardinal = CARDINALS[Math.round(rounded / 45) % 8] ?? 'N';
    setText(headingReadout, `${String(rounded).padStart(3, '0')}° ${cardinal}`);
  }

  function updateFireSupport(state: SimState): void {
    const jammed = state.ewJammers.some((j) => j.alive);
    ewWarning.classList.toggle('slp-hidden', !jammed);

    const orbit = state.ac130Orbit;
    const orbitActive = orbit !== null && orbit.active;
    setText(badges['fs-ac130'] ?? null, orbitActive ? `ORBIT ${ticksToSeconds(orbit.ticksLeft)}s` : jammed ? 'BLOCKED' : 'RDY');
    badges['fs-ac130']?.classList.toggle('slp-live', orbitActive);

    const isr = state.isrDrone;
    const isrActive = isr !== null && isr.active;
    setText(badges['fs-isr'] ?? null, isrActive ? `LOITER ${ticksToSeconds(isr.ticksLeft)}s` : jammed ? 'BLOCKED' : 'RDY');
    badges['fs-isr']?.classList.toggle('slp-live', isrActive);

    setText(badges['fs-littlebird'] ?? null, jammed ? 'BLOCKED' : 'RDY');
    setText(badges['fs-a10'] ?? null, jammed ? 'BLOCKED' : 'RDY');

    for (const b of buttons) b.el.classList.toggle('slp-blocked', jammed);
  }

  function updateIndicators(info: HudPolishInfo): void {
    // Follow-cam lock
    const locked = info.followLocked === true;
    setText(
      followIndicator,
      locked ? '◎ FOLLOW-CAM LOCKED [SPACE]' : 'FREE-CAM — [SPACE] RE-LOCK'
    );
    followIndicator.classList.toggle('slp-locked', locked);
    followIndicator.classList.toggle('slp-free', !locked);

    // Optics mode
    const raw = (info.opticMode ?? 'OFF').toUpperCase();
    let label = 'OFF';
    let cls = 'slp-opt-off';
    if (raw.includes('P43')) {
      label = 'P43 GREEN';
      cls = 'slp-opt-green';
    } else if (raw.includes('P45')) {
      label = 'P45 WHITE';
      cls = 'slp-opt-white';
    } else if (raw.includes('FLIR') || raw.includes('THERMAL')) {
      label = 'FLIR THERMAL';
      cls = 'slp-opt-amber';
    }
    setText(opticsIndicator, `OPTICS: ${label}`);
    opticsIndicator.classList.toggle('slp-opt-green', cls === 'slp-opt-green');
    opticsIndicator.classList.toggle('slp-opt-white', cls === 'slp-opt-white');
    opticsIndicator.classList.toggle('slp-opt-amber', cls === 'slp-opt-amber');
    opticsIndicator.classList.toggle('slp-opt-off', cls === 'slp-opt-off');

    // After-action replay tape
    const replayActive = info.replayActive === true;
    aar.classList.toggle('slp-hidden', !replayActive);
    if (replayActive) {
      aarSlow.classList.toggle('slp-hidden', info.replaySlowMo !== true);
      setText(aarState, info.replayPaused === true ? 'PAUSED' : 'PLAYING');
    }
  }

  // ---- API ----------------------------------------------------------------
  const api: HudPolishAPI = {
    root,

    attach(container: HTMLElement): void {
      if (disposed || !container) return;
      if (attached && currentContainer === container) return; // reuse
      if (root.parentElement) root.parentElement.removeChild(root);
      // Clear any stale duplicate root left in the target container.
      const stale = container.querySelector(':scope > .slp-root');
      if (stale && stale !== root) stale.remove();
      container.appendChild(root);
      currentContainer = container;
      attached = true;
      injectStyle();
      // Re-seat the tape without a transition sweep on (re)attach.
      lastHeading = null;
    },

    update(state: SimState, localPlayerId: string, info: HudPolishInfo): void {
      if (!attached || disposed || !state) return;

      // Active operator yaw -> compass heading
      let yaw = 0;
      const opId = state.activeOpByPlayer ? state.activeOpByPlayer[localPlayerId] : undefined;
      if (opId && Array.isArray(state.operators)) {
        for (const op of state.operators) {
          if (op.id === opId) {
            yaw = op.yaw;
            break;
          }
        }
      }
      updateCompass(yaw);
      updateFireSupport(state);
      updateIndicators(info ?? { followLocked: false, opticMode: 'OFF' });
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      attached = false;
      currentContainer = null;
      if (recenterRaf) {
        cancelAnimationFrame(recenterRaf);
        recenterRaf = 0;
      }
      for (const h of clickHandlers) h.el.removeEventListener('click', h.fn);
      clickHandlers.length = 0;
      if (root.parentElement) root.parentElement.removeChild(root);
      if (ownedStyle && ownedStyle.parentElement) ownedStyle.parentElement.removeChild(ownedStyle);
      ownedStyle = null;
    },
  };

  // Wire fire-support buttons -> synthetic keydown on window for Lead handlers.
  for (const b of buttons) {
    const fn = (ev: MouseEvent): void => {
      ev.preventDefault();
      if (disposed || typeof window === 'undefined') return;
      window.dispatchEvent(
        new KeyboardEvent('keydown', { code: b.code, key: b.key, bubbles: true })
      );
    };
    b.el.addEventListener('click', fn);
    clickHandlers.push({ el: b.el, fn });
  }

  return api;
}
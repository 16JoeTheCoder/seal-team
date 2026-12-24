// ============================================================================
// CYCLE 3 — B4: Procedural unit animation.
//
// updateUnitAnimation() poses a UnitRig every frame using hierarchical child
// transforms only. It never touches rig.root, never touches body world yaw
// (rotation.y) and only writes body.rotation.x / body.position.y for the
// DOWNED/KIA collapse (and its recovery). All poses are computed absolutely
// from input each frame — no per-frame allocations, no Math.random.
//
// Local-space convention: weapons point along +Z, up is +Y. A negative
// rotation.x on weaponMount tumbles the barrel UP (recoil kick); positive
// rotation.x on a lower leg folds the shin BACK (knee bend).
// ============================================================================

import type { UnitAnimInput, UnitRig } from './types';

const PI = Math.PI;
const TWO_PI = PI * 2;

/** NaN-safe 0..1 clamp (NaN/undefined comparisons fall through to 0). */
function clamp01(v: number): number {
  return v > 0 ? (v < 1 ? v : 1) : 0;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** dt sanitizer: huge/NaN/negative steps cannot produce NaN or jumps. */
function safeStep(dt: number): number {
  return Number.isFinite(dt) ? clamp(dt, 0, 0.1) : 0;
}

// ---------------------------------------------------------------------------
// One-time-per-rig captured state (WeakMaps: allocated once, never in the hot
// loop). Base offsets are captured on the first animation frame so builder
// rest positions are preserved while we add procedural deltas on top.
// ---------------------------------------------------------------------------

interface RigBases {
  pelvisY: number;
  weaponX: number;
  weaponY: number;
  weaponZ: number;
  nvgY: number;
}

interface PoseBlends {
  crouch: number;
  kneel: number;
  drag: number;
  mount: number;
}

const rigBases = new WeakMap<UnitRig, RigBases>();
const poseBlends = new WeakMap<UnitRig, PoseBlends>();

function getBases(rig: UnitRig): RigBases {
  let b = rigBases.get(rig);
  if (!b) {
    b = {
      pelvisY: rig.parts.pelvis.position.y,
      weaponX: rig.parts.weaponMount.position.x,
      weaponY: rig.parts.weaponMount.position.y,
      weaponZ: rig.parts.weaponMount.position.z,
      nvgY: rig.parts.nvgMount ? rig.parts.nvgMount.position.y : 0,
    };
    rigBases.set(rig, b);
  }
  return b;
}

function getBlends(rig: UnitRig): PoseBlends {
  let s = poseBlends.get(rig);
  if (!s) {
    s = { crouch: 0, kneel: 0, drag: 0, mount: 0 };
    poseBlends.set(rig, s);
  }
  return s;
}

/** Normalize an angle to -PI..PI (NaN-safe). */
function normalizeYaw(yaw: number): number {
  if (!Number.isFinite(yaw)) return 0;
  let a = yaw % TWO_PI;
  if (a > PI) a -= TWO_PI;
  else if (a < -PI) a += TWO_PI;
  return a;
}

// ---------------------------------------------------------------------------
// Main entry
// ---------------------------------------------------------------------------

export function updateUnitAnimation(rig: UnitRig, input: UnitAnimInput, dt: number): void {
  const step = safeStep(dt);
  const parts = rig.parts;

  // Internal accumulator state (created once if the rig factory omitted it).
  const st = rig.animState ?? (rig.animState = { phase: 0, recoil: 0, nvgFlip: 0 });
  const bases = getBases(rig);
  const blends = getBlends(rig);

  const time = Number.isFinite(input.time) ? input.time : 0;
  const phase = Number.isFinite(input.stridePhase) ? input.stridePhase : 0;
  st.phase = phase;

  // --- NVG tube flip (smooth, only if this helmet actually has a mount) ----
  const nvg = parts.nvgMount;
  if (nvg) {
    const nvgTarget = input.nvgMode !== 'OFF' ? 1 : 0;
    st.nvgFlip += (nvgTarget - st.nvgFlip) * Math.min(1, step * 10);
    const flip = clamp01(st.nvgFlip);
    // Rotate around the helmet brow: +0.2 rad stowed up, -0.9 rad flipped down.
    nvg.rotation.x = lerp(0.2, -0.9, flip);
    nvg.position.y = bases.nvgY - 0.025 * flip;
  }

  // --- Recoil state: sharp attack from input, quick exponential settle -----
  const recoilIn = clamp01(input.recoil);
  st.recoil = Math.max(recoilIn > 0.01 ? recoilIn : 0, st.recoil - step * 8);
  const kick = clamp01(st.recoil);

  const downed = input.healthState === 'DOWNED' || input.healthState === 'KIA';

  // --- Pose blend smoothing (discrete stance targets eased over ~120 ms) ---
  const crouchTarget = downed ? 0 : input.pinned || input.healthState === 'PINNED' ? 1 : 0;
  const kneelTarget = !downed && input.medicKneel ? 1 : 0;
  const dragTarget = !downed && input.draggingBody ? 1 : 0;
  const mountTarget = !downed && input.mounted ? 1 : 0;
  const ease = Math.min(1, step * 8);
  blends.crouch += (crouchTarget - blends.crouch) * ease;
  blends.kneel += (kneelTarget - blends.kneel) * ease;
  blends.drag += (dragTarget - blends.drag) * ease;
  blends.mount += (mountTarget - blends.mount) * ease;

  // =========================================================================
  // DOWNED / KIA: collapse the whole body. Scene may not do this for us, so
  // body.rotation.x -> PI/2 and body.position.y -> 0.22 are owned here.
  // =========================================================================
  if (downed) {
    const fall = Math.min(1, step * 6);
    rig.body.rotation.x += (PI / 2 - rig.body.rotation.x) * fall;
    rig.body.position.y += (0.22 - rig.body.position.y) * fall;

    parts.pelvis.position.y = bases.pelvisY;
    parts.pelvis.rotation.set(0, 0, 0.06);
    parts.torso.rotation.set(0.05, 0, 0.08);
    parts.head.rotation.set(0.1, 0.2, 0.35); // head lolls to the side
    // Arms splayed out on the ground.
    parts.upperArmL.rotation.set(0.15, 0, 1.25);
    parts.lowerArmL.rotation.set(0.1, 0, 0.15);
    parts.upperArmR.rotation.set(0.2, 0, -1.15);
    parts.lowerArmR.rotation.set(0.12, 0, -0.1);
    parts.upperLegL.rotation.set(-0.08, 0, 0.12);
    parts.lowerLegL.rotation.set(0.18, 0, 0);
    parts.upperLegR.rotation.set(0.1, 0, -0.18);
    parts.lowerLegR.rotation.set(0.25, 0, 0);
    // Weapon dropped across the chest.
    parts.weaponMount.rotation.set(0.35, 0.3, 1.1);
    parts.weaponMount.position.set(bases.weaponX, bases.weaponY - 0.1, bases.weaponZ);
    return;
  }

  // Alive: body pitch is ours to relax back to upright (yaw stays scene-owned).
  rig.body.rotation.x += (0 - rig.body.rotation.x) * Math.min(1, step * 8);

  // =========================================================================
  // Aim twist: normalized, clamped, split between torso and weapon/arms.
  // =========================================================================
  const aim = clamp(normalizeYaw(input.aimYaw), -1.15, 1.15);
  const torsoYaw = aim * 0.55;
  const armYaw = aim - torsoYaw; // residual carried by weapon mount + arms

  // =========================================================================
  // Locomotion: decoupled lower-body stride. Wounded leg = uneven cadence.
  // =========================================================================
  const limp = input.legWounded ? 1 : 0;
  const move =
    clamp01(input.moveIntensity) *
    (limp ? 0.7 : 1) * // leg wound slows the whole gait
    (1 - 0.35 * blends.drag) *
    (1 - 0.8 * blends.crouch) *
    (1 - blends.kneel) *
    (1 - blends.mount);

  const swingAmp = 0.6 * move;
  const phR = phase;
  const phL = phase + PI + (limp ? 0.55 : 0); // skewed cadence on the bad leg
  const sR = Math.sin(phR);
  const sL = Math.sin(phL);
  const ampL = swingAmp * (limp ? 0.5 : 1); // short stride on the bad leg
  const limpDip = limp ? Math.max(0, sL) * 0.07 : 0; // torso dip on the bad step

  // --- Reload: magazine pull (0..1). Pull envelope peaks mid-progress. -----
  const rp = clamp01(input.reloadProgress);
  const pull = Math.sin(rp * PI);
  const slap = rp > 0.85 ? Math.sin(((rp - 0.85) / 0.15) * PI) * 0.15 : 0;

  // --- Jam clear: tap-rack. Envelope + fast oscillation = rack shake. ------
  const jp = clamp01(input.jamClearProgress);
  const jamEnv = Math.sin(jp * PI);
  const rackOsc = Math.sin(jp * PI * 5) * jamEnv;

  // --- Lung trauma: hunched torso + periodic cough shiver ------------------
  const lung = input.lungTrauma ? 1 : 0;
  const coughWave = Math.sin(time * 1.1);
  const cough = lung && coughWave > 0.9 ? (coughWave - 0.9) * 10 : 0;
  const shiver = cough * Math.sin(time * 42) * 0.06;

  // --- Arm wound: support (left) arm droops --------------------------------
  const armWound = input.armWounded ? 1 : 0;

  const crouch = blends.crouch;
  const kneel = blends.kneel;
  const drag = blends.drag;
  const mount = blends.mount;
  const handsForward = Math.max(kneel, mount); // both hands pushed forward/down

  // Idle breathing / weight shift when planted (moveIntensity low).
  const idle = 1 - clamp01(move * 12);
  const breathe = Math.sin(time * 1.7) * 0.012 * idle;

  // =========================================================================
  // Pelvis: bob, roll, counter-yaw, crouch/kneel drop.
  // =========================================================================
  const bob = Math.abs(sR) * 0.035 * move;
  parts.pelvis.position.y = bases.pelvisY + bob - crouch * 0.28 - kneel * 0.34 - mount * 0.3;
  parts.pelvis.rotation.x = -drag * 0.12;
  parts.pelvis.rotation.y = -torsoYaw * 0.25;
  parts.pelvis.rotation.z = sR * 0.04 * move + Math.sin(time * 0.8) * 0.01 * idle;

  // =========================================================================
  // Torso: aim twist + lean stack (crouch, kneel, drag lean-back, lung hunch,
  // limp dip, recoil lean-back, reload lean-in).
  // =========================================================================
  parts.torso.rotation.x =
    0.04 +
    breathe +
    crouch * 0.25 +
    kneel * 0.3 +
    mount * 0.18 -
    drag * 0.32 +
    lung * 0.22 +
    cough * 0.12 +
    shiver +
    limpDip +
    pull * 0.06 -
    kick * 0.07;
  parts.torso.rotation.y = torsoYaw + kick * 0.05;
  parts.torso.rotation.z = -sR * 0.03 * move + drag * 0.05;

  // =========================================================================
  // Head: tracks residual aim, looks down at the mag well / into the cough.
  // =========================================================================
  parts.head.rotation.x = pull * 0.25 + lung * 0.15 + cough * 0.1 - crouch * 0.18 - kick * 0.06;
  parts.head.rotation.y = armYaw * 0.4;
  parts.head.rotation.z = drag * 0.05;

  // =========================================================================
  // Legs: swing from stridePhase scaled by moveIntensity; knee bends on the
  // back-swing. Crouch/kneel/mount override toward bent, planted stances.
  // =========================================================================
  parts.upperLegL.rotation.x = -sL * ampL - crouch * 0.5 - kneel * 0.85 - mount * 0.45 + drag * 0.1;
  parts.upperLegL.rotation.y = 0;
  parts.upperLegL.rotation.z = 0.04 + limp * 0.03;
  parts.lowerLegL.rotation.x =
    Math.max(0, -sL) * 0.85 * move * (limp ? 0.6 : 1) + 0.06 + crouch * 0.95 + kneel * 0.9 + mount * 0.8;
  parts.lowerLegL.rotation.y = 0;
  parts.lowerLegL.rotation.z = 0;

  parts.upperLegR.rotation.x = -sR * swingAmp - crouch * 0.5 - kneel * 0.15 - mount * 0.45 + drag * 0.1;
  parts.upperLegR.rotation.y = 0;
  parts.upperLegR.rotation.z = -0.04;
  parts.lowerLegR.rotation.x =
    Math.max(0, -sR) * 0.85 * move + 0.06 + crouch * 0.95 + kneel * 1.5 + mount * 0.8;
  parts.lowerLegR.rotation.y = 0;
  parts.lowerLegR.rotation.z = 0;

  // =========================================================================
  // Arms: two-handed hold tracks aimYaw; reload pulls the left hand down/out
  // to the mag well and back; jam clear racks; wounds droop; drag reaches
  // back; kneel/mount push both hands forward/down. Recoil kicks arms back.
  // =========================================================================
  let armLX = -1.2 + pull * 0.55 + jamEnv * 0.35 + rackOsc * 0.15 + armWound * 0.55 + kick * 0.18;
  let armRX = -0.85 + kick * 0.28;
  armLX = lerp(armLX, -1.35, handsForward);
  armRX = lerp(armRX, -1.35, handsForward);
  // Collar drag: both arms reach back toward the body being dragged.
  armLX = lerp(armLX, 0.5, drag);
  armRX = lerp(armRX, 0.45, drag);

  let armLZ = 0.28 + pull * 0.25 + armWound * 0.25 + shiver * 2;
  let armRZ = -0.22 - shiver * 2;
  armLZ = lerp(armLZ, 0.55, drag);
  armRZ = lerp(armRZ, -0.55, drag);

  parts.upperArmL.rotation.x = armLX;
  parts.upperArmL.rotation.y = armYaw * 0.5 * (1 - drag);
  parts.upperArmL.rotation.z = armLZ;
  parts.lowerArmL.rotation.x = lerp(-0.4 + pull * 0.7 + slap + jamEnv * 0.4 + rackOsc * 0.2 + armWound * 0.3, -0.2, handsForward);
  parts.lowerArmL.rotation.y = 0;
  parts.lowerArmL.rotation.z = 0;

  parts.upperArmR.rotation.x = armRX;
  parts.upperArmR.rotation.y = armYaw * 0.5 * (1 - drag);
  parts.upperArmR.rotation.z = armRZ;
  parts.lowerArmR.rotation.x = lerp(-0.7 + kick * 0.15, -0.15, handsForward);
  parts.lowerArmR.rotation.y = 0;
  parts.lowerArmR.rotation.z = 0;

  // =========================================================================
  // Weapon mount: tracks residual aim yaw; recoil pushes it back and tumbles
  // the barrel UP (negative rotation.x — never invert past vertical).
  // =========================================================================
  parts.weaponMount.rotation.x =
    -kick * 0.2 + pull * 0.12 + jamEnv * 0.15 + kneel * 0.35 + drag * 0.9 - mount * 0.05;
  parts.weaponMount.rotation.y = armYaw * (1 - drag * 0.8);
  parts.weaponMount.rotation.z = pull * 0.3 - jamEnv * 0.4 + drag * 0.5 - armWound * 0.06;
  parts.weaponMount.position.x = bases.weaponX;
  parts.weaponMount.position.y = bases.weaponY + kick * 0.015 - kneel * 0.18 - drag * 0.08 + mount * 0.04;
  parts.weaponMount.position.z = bases.weaponZ - kick * 0.07 - jamEnv * 0.04;
}

export default updateUnitAnimation;

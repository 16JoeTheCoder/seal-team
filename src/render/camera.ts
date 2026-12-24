import * as THREE from 'three';
import { MAP_SIZE, TILE_SIZE, ROOF_HEIGHT } from '../sim/config';
import type { CameraRigAPI } from './contracts';

export type { CameraRigAPI } from './contracts';

// ============================================================================
// Locked true-isometric tactical camera rig (Cycle 1, Builder B1)
// ============================================================================

/** Fixed isometric view direction — the camera orientation NEVER changes. */
const ISO_DIR = new THREE.Vector3(1, 1, 1).normalize();
/** Distance from target along ISO_DIR (orthographic: only affects clipping). */
const CAM_DIST = 100;

const BASE_VIEW_SIZE = 14.5; // default half-height (40% tighter than 24)
const MIN_VIEW_SIZE = 8.0;
const MAX_VIEW_SIZE = 26.0;
const ZOOM_SMOOTH_TIME = 0.18;

const FOLLOW_SMOOTH_TIME = 0.45; // seconds, critically-damped feel
const DEADZONE = 1.6; // world units (~1.6 tiles)
const AIM_LEAD = 1.4; // slight look-ahead along aimDir

const SHAKE_DECAY = 6.0; // exponential decay rate (1/s)
const SHAKE_MAX = 1.25; // clamp accumulated shake amplitude

/** Screen-relative isometric pan axes (world space). */
const PAN_RIGHT = new THREE.Vector3(0.7071, 0, -0.7071);
const PAN_UP = new THREE.Vector3(-0.7071, 0, -0.7071);

const clamp = (v: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, v));

/** Frame-rate independent exponential damping factor. */
const dampAlpha = (dt: number, smoothTime: number): number =>
  1 - Math.exp(-dt / Math.max(smoothTime, 1e-4));

class CameraRig implements CameraRigAPI {
  readonly camera: THREE.OrthographicCamera;
  readonly cameraTarget: THREE.Vector3;

  private aspect: number;
  private viewSize = BASE_VIEW_SIZE;
  private targetViewSize = BASE_VIEW_SIZE;

  private followLocked = true;
  private goal = new THREE.Vector3();
  private lastActivePos = new THREE.Vector3();
  private hasActivePos = false;

  private elapsed = 0;
  private shakeAmount = 0;
  private shakeOffset = new THREE.Vector3();
  private hitstopRemaining = 0;

  // Scratch vectors (no per-frame allocation).
  private tmpDesired = new THREE.Vector3();
  private tmpDelta = new THREE.Vector3();
  private tmpLook = new THREE.Vector3();
  private tmpRayOrigin = new THREE.Vector3();
  private tmpRayDir = new THREE.Vector3();

  constructor(aspect: number) {
    this.aspect = aspect > 0 ? aspect : 1;
    const halfH = BASE_VIEW_SIZE;
    const halfW = halfH * this.aspect;
    this.camera = new THREE.OrthographicCamera(
      -halfW,
      halfW,
      halfH,
      -halfH,
      0.1,
      CAM_DIST * 2 + MAP_SIZE * TILE_SIZE
    );
    // Focus slightly above ground so roofs read well in true iso.
    this.cameraTarget = new THREE.Vector3(0, ROOF_HEIGHT * 0.5, 0);
    this.goal.copy(this.cameraTarget);
    this.applyFrustum();
    this.syncTransform();
  }

  // --------------------------------------------------------------------------
  // Frustum / zoom
  // --------------------------------------------------------------------------

  private applyFrustum(): void {
    const halfH = this.viewSize;
    const halfW = halfH * this.aspect;
    this.camera.left = -halfW;
    this.camera.right = halfW;
    this.camera.top = halfH;
    this.camera.bottom = -halfH;
    this.camera.updateProjectionMatrix();
  }

  setAspect(aspect: number): void {
    if (!(aspect > 0) || aspect === this.aspect) return;
    this.aspect = aspect;
    this.applyFrustum();
  }

  /** Positive delta zooms IN (tighter frustum); negative zooms out. */
  zoom(delta: number): void {
    this.targetViewSize = clamp(
      this.targetViewSize - delta,
      MIN_VIEW_SIZE,
      MAX_VIEW_SIZE
    );
  }

  // --------------------------------------------------------------------------
  // Follow / manual control
  // --------------------------------------------------------------------------

  isFollowLocked(): boolean {
    return this.followLocked;
  }

  pan(dx: number, dz: number): void {
    this.followLocked = false;
    this.goal.addScaledVector(PAN_RIGHT, dx);
    this.goal.addScaledVector(PAN_UP, dz);
    this.goal.y = this.cameraTarget.y;
  }

  focusOn(x: number, z: number, instant = false): void {
    this.followLocked = false;
    this.goal.set(x, this.cameraTarget.y, z);
    if (instant) {
      this.cameraTarget.copy(this.goal);
      this.syncTransform();
    }
  }

  setActiveOperatorPosition(x: number, z: number): void {
    this.lastActivePos.set(x, this.cameraTarget.y, z);
    this.hasActivePos = true;
  }

  snapToActive(): void {
    this.followLocked = true;
    if (this.hasActivePos) {
      this.goal.copy(this.lastActivePos);
      this.goal.y = this.cameraTarget.y;
      this.cameraTarget.copy(this.goal);
      this.syncTransform();
    }
  }

  // --------------------------------------------------------------------------
  // Shake / hitstop
  // --------------------------------------------------------------------------

  triggerShake(amount: number): void {
    if (!(amount > 0)) return;
    this.shakeAmount = clamp(Math.max(this.shakeAmount, amount), 0, SHAKE_MAX);
  }

  getShakeOffset(): THREE.Vector3 {
    return this.shakeOffset;
  }

  triggerHitstop(durationSec: number): void {
    if (!(durationSec > 0)) return;
    this.hitstopRemaining = Math.max(this.hitstopRemaining, durationSec);
  }

  /**
   * Sole decrement point for hitstop time. Returns true while hitstop is
   * active. `update()` only READS the remaining time, so calling this once
   * per frame never double-decrements.
   */
  isHitstopped(dt: number): boolean {
    if (this.hitstopRemaining <= 0) return false;
    this.hitstopRemaining = Math.max(0, this.hitstopRemaining - Math.max(0, dt));
    return true;
  }

  private computeShakeOffset(): void {
    const a = this.shakeAmount;
    if (a <= 1e-4) {
      this.shakeOffset.set(0, 0, 0);
      return;
    }
    // Deterministic multi-frequency wobble (no Math.random).
    const t = this.elapsed;
    this.shakeOffset.set(
      Math.sin(t * 47.0) * a * 0.35,
      Math.sin(t * 31.0 + 1.7) * a * 0.18,
      Math.cos(t * 53.0 + 0.6) * a * 0.35
    );
  }

  // --------------------------------------------------------------------------
  // Projection helpers
  // --------------------------------------------------------------------------

  /**
   * Exact analytical NDC -> world: unproject the NDC point on the near plane
   * (uses camera.projectionMatrixInverse + matrixWorld), then intersect the
   * camera-forward ray with the horizontal plane y = elevationY.
   */
  screenToWorld(ndcX: number, ndcY: number, elevationY: number): THREE.Vector3 {
    this.camera.updateMatrixWorld();
    this.tmpRayOrigin.set(ndcX, ndcY, -1).unproject(this.camera);
    this.camera.getWorldDirection(this.tmpRayDir); // constant -ISO_DIR
    const dy = this.tmpRayDir.y;
    if (Math.abs(dy) < 1e-6) {
      // Degenerate (never happens with locked iso); return near-plane point.
      return this.tmpRayOrigin.clone();
    }
    const t = (elevationY - this.tmpRayOrigin.y) / dy;
    return this.tmpRayOrigin.clone().addScaledVector(this.tmpRayDir, t);
  }

  syncTransform(): void {
    this.camera.position
      .copy(this.cameraTarget)
      .add(this.shakeOffset)
      .addScaledVector(ISO_DIR, CAM_DIST);
    this.tmpLook.copy(this.cameraTarget).add(this.shakeOffset);
    this.tmpLook.y = this.cameraTarget.y;
    // Offset direction is constant => orientation never changes.
    this.camera.lookAt(this.tmpLook);
    this.camera.updateMatrixWorld();
  }

  // --------------------------------------------------------------------------
  // Per-frame update
  // --------------------------------------------------------------------------

  update(
    dt: number,
    activeOpPos: THREE.Vector3 | null,
    aimDir: THREE.Vector2,
    captainHopPulse: boolean
  ): void {
    const step = clamp(dt, 0, 0.1);
    this.elapsed += step;

    // Captain hop re-locks the follow-cam.
    if (captainHopPulse) {
      this.followLocked = true;
    }

    if (activeOpPos) {
      this.lastActivePos.copy(activeOpPos);
      this.hasActivePos = true;
    }

    // Zoom smoothing (runs even during hitstop for responsive feel).
    if (Math.abs(this.targetViewSize - this.viewSize) > 1e-4) {
      this.viewSize +=
        (this.targetViewSize - this.viewSize) * dampAlpha(step, ZOOM_SMOOTH_TIME);
      if (Math.abs(this.targetViewSize - this.viewSize) <= 1e-4) {
        this.viewSize = this.targetViewSize;
      }
      this.applyFrustum();
    }

    const hitstopped = this.hitstopRemaining > 0; // read-only; isHitstopped() decrements

    // Follow-cam with deadzone + aim lead (frozen during hitstop).
    if (!hitstopped) {
      if (this.followLocked && activeOpPos) {
        this.tmpDesired.copy(activeOpPos);
        const aimLen = Math.hypot(aimDir.x, aimDir.y);
        if (aimLen > 1e-5) {
          this.tmpDesired.x += (aimDir.x / aimLen) * AIM_LEAD;
          this.tmpDesired.z += (aimDir.y / aimLen) * AIM_LEAD;
        }
        this.tmpDesired.y = this.cameraTarget.y;
        this.tmpDelta.copy(this.tmpDesired).sub(this.cameraTarget);
        this.tmpDelta.y = 0;
        const dist = this.tmpDelta.length();
        if (dist > DEADZONE) {
          // Keep the operator at the deadzone edge, not dead-center.
          this.goal
            .copy(this.tmpDesired)
            .addScaledVector(this.tmpDelta.normalize(), -DEADZONE);
          this.goal.y = this.cameraTarget.y;
        } else {
          this.goal.copy(this.cameraTarget);
        }
      }
      // Damped glide toward the goal.
      const alpha = dampAlpha(step, FOLLOW_SMOOTH_TIME);
      this.cameraTarget.lerp(this.goal, alpha);
    }

    // Shake decay + offset.
    if (this.shakeAmount > 0) {
      this.shakeAmount *= Math.exp(-SHAKE_DECAY * step);
      if (this.shakeAmount < 1e-4) this.shakeAmount = 0;
    }
    this.computeShakeOffset();

    this.syncTransform();
  }
}

export function createCameraRig(aspect: number): CameraRigAPI {
  return new CameraRig(aspect);
}
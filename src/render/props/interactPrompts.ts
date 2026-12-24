import * as THREE from 'three';
import type { Elevation } from '../../sim/types';
import type { InteractPromptAPI, PromptTarget } from './types';

const COLOR_BRACKET = 0x4ff0ff;
const COLOR_RING = 0x35e8ff;
const COLOR_BEACON = 0xffb84d;

const GROUND_Y_THRESHOLD = 1.5;
const MIN_HALF_SIZE = 0.7;
const MAX_HALF_SIZE = 2.6;
const CORNER_LENGTH = 0.38;
const CORNER_THICKNESS = 0.075;
const RENDER_ORDER = 1000;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function elevationForY(y: number): Elevation {
  return y > GROUND_Y_THRESHOLD ? 1 : 0;
}

class InteractPrompts implements InteractPromptAPI {
  readonly group: THREE.Group;

  private targets: PromptTarget[] = [];
  private activePrompt: string | null = null;
  private promptTime = 0;

  private readonly rig: THREE.Group;
  private readonly bracketRoot: THREE.Group;
  private readonly ringMesh: THREE.Mesh;
  private readonly fillMesh: THREE.Mesh;
  private readonly beaconRoot: THREE.Group;
  private readonly beamMesh: THREE.Mesh;
  private readonly tipMesh: THREE.Mesh;

  private readonly bracketMaterial: THREE.MeshBasicMaterial;
  private readonly ringMaterial: THREE.MeshBasicMaterial;
  private readonly fillMaterial: THREE.MeshBasicMaterial;
  private readonly beaconMaterial: THREE.MeshBasicMaterial;

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private disposed = false;

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'interactPrompts';
    this.group.userData.activeTargetId = null;
    this.group.userData.activePrompt = null;
    this.group.userData.hasTarget = false;

    this.rig = new THREE.Group();
    this.rig.name = 'promptHighlight';
    this.rig.visible = false;
    this.group.add(this.rig);

    this.bracketMaterial = new THREE.MeshBasicMaterial({
      color: COLOR_BRACKET,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.ringMaterial = new THREE.MeshBasicMaterial({
      color: COLOR_RING,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.fillMaterial = new THREE.MeshBasicMaterial({
      color: COLOR_RING,
      transparent: true,
      opacity: 0.07,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.beaconMaterial = new THREE.MeshBasicMaterial({
      color: COLOR_BEACON,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.materials.push(
      this.bracketMaterial,
      this.ringMaterial,
      this.fillMaterial,
      this.beaconMaterial
    );

    // --- Corner brackets (4 L-shapes, unit half-size, scaled per target) ---
    const barGeometry = new THREE.PlaneGeometry(1, 1);
    barGeometry.rotateX(-Math.PI / 2);
    this.geometries.push(barGeometry);

    this.bracketRoot = new THREE.Group();
    this.bracketRoot.name = 'promptBrackets';
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const horizontal = new THREE.Mesh(barGeometry, this.bracketMaterial);
        horizontal.position.set(
          sx * (1 - CORNER_LENGTH / 2),
          0,
          sz
        );
        horizontal.scale.set(CORNER_LENGTH, 1, CORNER_THICKNESS);
        horizontal.renderOrder = RENDER_ORDER;
        horizontal.frustumCulled = false;

        const vertical = new THREE.Mesh(barGeometry, this.bracketMaterial);
        vertical.position.set(
          sx,
          0,
          sz * (1 - CORNER_LENGTH / 2)
        );
        vertical.scale.set(CORNER_THICKNESS, 1, CORNER_LENGTH);
        vertical.renderOrder = RENDER_ORDER;
        vertical.frustumCulled = false;

        this.bracketRoot.add(horizontal, vertical);
      }
    }
    this.rig.add(this.bracketRoot);

    // --- Subtle translucent fill disc + ring ---
    const fillGeometry = new THREE.CircleGeometry(0.86, 40);
    fillGeometry.rotateX(-Math.PI / 2);
    this.geometries.push(fillGeometry);
    this.fillMesh = new THREE.Mesh(fillGeometry, this.fillMaterial);
    this.fillMesh.name = 'promptFill';
    this.fillMesh.position.y = -0.006;
    this.fillMesh.renderOrder = RENDER_ORDER - 2;
    this.fillMesh.frustumCulled = false;
    this.rig.add(this.fillMesh);

    const ringGeometry = new THREE.RingGeometry(0.87, 0.96, 48);
    ringGeometry.rotateX(-Math.PI / 2);
    this.geometries.push(ringGeometry);
    this.ringMesh = new THREE.Mesh(ringGeometry, this.ringMaterial);
    this.ringMesh.name = 'promptRing';
    this.ringMesh.position.y = -0.003;
    this.ringMesh.renderOrder = RENDER_ORDER - 1;
    this.ringMesh.frustumCulled = false;
    this.rig.add(this.ringMesh);

    // --- Floating vertical beacon ---
    const beamGeometry = new THREE.CylinderGeometry(0.022, 0.022, 1, 6, 1, true);
    beamGeometry.translate(0, 0.5, 0);
    this.geometries.push(beamGeometry);

    const tipGeometry = new THREE.OctahedronGeometry(0.11, 0);
    this.geometries.push(tipGeometry);

    this.beaconRoot = new THREE.Group();
    this.beaconRoot.name = 'promptBeacon';
    this.beaconRoot.position.y = 0.35;

    this.beamMesh = new THREE.Mesh(beamGeometry, this.beaconMaterial);
    this.beamMesh.position.y = 0.2;
    this.beamMesh.scale.set(1, 1.35, 1);
    this.beamMesh.renderOrder = RENDER_ORDER;
    this.beamMesh.frustumCulled = false;
    this.beaconRoot.add(this.beamMesh);

    this.tipMesh = new THREE.Mesh(tipGeometry, this.beaconMaterial);
    this.tipMesh.position.y = 1.85;
    this.tipMesh.scale.set(1, 1.5, 1);
    this.tipMesh.renderOrder = RENDER_ORDER;
    this.tipMesh.frustumCulled = false;
    this.beaconRoot.add(this.tipMesh);

    this.rig.add(this.beaconRoot);
  }

  setTargets(targets: PromptTarget[]): void {
    if (this.disposed) return;
    this.targets = targets.map((target) => ({ ...target }));

    const activeId = this.group.userData.activeTargetId as string | null;
    if (activeId !== null && !this.targets.some((target) => target.id === activeId)) {
      this.clearActive();
    }
    this.rig.visible = false;
  }

  update(
    camera: THREE.OrthographicCamera,
    activeOp: { x: number; z: number; elevation: Elevation } | null,
    dt: number
  ): void {
    void camera;
    if (this.disposed) return;

    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
    this.promptTime += step;

    if (!activeOp) {
      this.clearActive();
      return;
    }

    let best: PromptTarget | null = null;
    let bestDistSq = Infinity;

    for (const target of this.targets) {
      if (elevationForY(target.y) !== activeOp.elevation) continue;
      const dx = target.x - activeOp.x;
      const dz = target.z - activeOp.z;
      const distSq = dx * dx + dz * dz;
      const radius = Math.max(target.radius, 0.001);
      if (distSq > radius * radius) continue;
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        best = target;
      }
    }

    if (!best) {
      this.clearActive();
      return;
    }

    const pulse = 0.5 + 0.5 * Math.sin(this.promptTime * 5.2);
    const halfSize = clamp(Math.max(best.radius, 0.6) * 0.85, MIN_HALF_SIZE, MAX_HALF_SIZE);

    this.rig.visible = true;
    this.rig.position.set(best.x, best.y + 0.05, best.z);

    this.bracketRoot.scale.setScalar(halfSize * (1 + 0.045 * pulse));
    this.ringMesh.scale.setScalar(halfSize);
    this.fillMesh.scale.setScalar(halfSize);

    this.bracketMaterial.opacity = 0.7 + 0.3 * pulse;
    this.ringMaterial.opacity = 0.3 + 0.18 * pulse;
    this.fillMaterial.opacity = 0.05 + 0.04 * pulse;
    this.beaconMaterial.opacity = 0.6 + 0.4 * pulse;

    this.beaconRoot.position.y = 0.35 + Math.sin(this.promptTime * 3.1) * 0.08;
    this.tipMesh.rotation.y += step * 1.8;
    this.tipMesh.scale.set(0.85 + 0.25 * pulse, 1.3 + 0.35 * pulse, 0.85 + 0.25 * pulse);

    this.activePrompt = best.label;
    this.group.userData.activeTargetId = best.id;
    this.group.userData.activePrompt = best.label;
    this.group.userData.hasTarget = true;
  }

  getActivePrompt(): string | null {
    return this.activePrompt;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.targets = [];
    this.activePrompt = null;
    this.group.userData.activeTargetId = null;
    this.group.userData.activePrompt = null;
    this.group.userData.hasTarget = false;

    this.group.remove(this.rig);
    this.bracketRoot.clear();
    this.beaconRoot.clear();
    this.rig.clear();

    for (const geometry of this.geometries) {
      geometry.dispose();
    }
    this.geometries.length = 0;

    for (const material of this.materials) {
      material.dispose();
    }
    this.materials.length = 0;
  }

  private clearActive(): void {
    this.activePrompt = null;
    this.rig.visible = false;
    this.group.userData.activeTargetId = null;
    this.group.userData.activePrompt = null;
    this.group.userData.hasTarget = false;
  }
}

export function createInteractPrompts(): InteractPromptAPI {
  return new InteractPrompts();
}

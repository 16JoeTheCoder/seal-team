// ============================================================================
// CYCLE 7 — Live 3D Operator Portrait (Barracks Dossier)
// Owns its own mini WebGL renderer. Caller drives update(dt); no internal RAF.
// Renders the real Cycle-3 articulated SEAL rig with studio rim lighting,
// idle breathing, permanent scar/bandage wear markers and a somber KIA
// memorial staging (collapsed pose, cool light, folded flag + helmet).
// ============================================================================

import * as THREE from 'three';
import type { PortraitPreviewAPI } from './polishContracts';
import type { OperatorProfile, Role, WeaponId } from '../sim/types';
import type { UnitAnimInput, UnitRig } from '../render/units/types';
import { createOperatorRig } from '../render/units/operatorRig';
import { updateUnitAnimation } from '../render/units/animator';

const PORTRAIT_SIZE = 260;
const STUDIO_BG = 0x0c1014;
const BASE_YAW = 0.42; // three-quarter turn toward the camera

const WEAPON_FOR_ROLE: Record<Role, WeaponId> = {
  CAPTAIN: 'M4_SUPPRESSED',
  POINTMAN: 'M4_SUPPRESSED',
  MEDIC: 'M4_SUPPRESSED',
  BREACHER: 'SHOTGUN_12G',
  OVERWATCH: 'MK11_DMR',
};

interface WearMarker {
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
}

function disposeMeshTree(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh) {
      mesh.geometry?.dispose();
      const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else mat?.dispose();
    }
  });
}

/** Axis-aligned bounds of a subtree expressed in the subtree root's local space. */
function localBounds(root: THREE.Object3D): { center: THREE.Vector3; size: THREE.Vector3 } | null {
  const box = new THREE.Box3().setFromObject(root);
  if (box.isEmpty()) return null;
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  root.worldToLocal(center);
  return { center, size };
}

export function createPortraitPreview(): PortraitPreviewAPI {
  const canvas = document.createElement('canvas');
  canvas.width = PORTRAIT_SIZE;
  canvas.height = PORTRAIT_SIZE;
  canvas.style.width = '100%';
  canvas.style.height = 'auto';
  canvas.style.display = 'block';
  canvas.style.background = '#0c1014';
  canvas.setAttribute('data-testid', 'portrait-canvas');

  const noop = (): void => {};
  const fallback: PortraitPreviewAPI = {
    canvas,
    setOperator: noop,
    update: noop,
    resize: noop,
    dispose: noop,
  };

  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true,
    });
  } catch {
    return fallback;
  }

  const pixelRatio =
    typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)
      ? Math.min(window.devicePixelRatio, 2)
      : 1;
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(PORTRAIT_SIZE, PORTRAIT_SIZE, false);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const scene = new THREE.Scene();
  scene.background = null; // transparent; dark slate comes from the canvas CSS

  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 50);
  camera.position.set(1.6, 1.9, 3.2);
  camera.lookAt(0, 1.05, 0);

  // --- Studio lighting: warm key front-left, cool rim back-right, low ambient.
  const keyLight = new THREE.DirectionalLight(0xffd2a0, 2.4);
  keyLight.position.set(-2.6, 3.2, 2.4);
  const rimLight = new THREE.DirectionalLight(0x4f7dff, 1.8);
  rimLight.position.set(2.8, 2.4, -3.2);
  const hemiLight = new THREE.HemisphereLight(0x3a4552, 0x0a0d11, 0.55);
  scene.add(keyLight, rimLight, hemiLight);

  // --- Circular ground dais.
  const daisGroup = new THREE.Group();
  const daisGeo = new THREE.CircleGeometry(0.85, 48);
  const daisMat = new THREE.MeshStandardMaterial({ color: 0x1a222c, roughness: 0.9, metalness: 0.1 });
  const dais = new THREE.Mesh(daisGeo, daisMat);
  dais.rotation.x = -Math.PI / 2;
  dais.position.y = 0.001;
  const ringGeo = new THREE.RingGeometry(0.85, 0.9, 48);
  const ringMat = new THREE.MeshBasicMaterial({ color: 0x2c3a4a, side: THREE.DoubleSide });
  const ring = new THREE.Mesh(ringGeo, ringMat);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.002;
  daisGroup.add(dais, ring);
  scene.add(daisGroup);

  // --- Mutable state.
  let rig: UnitRig | null = null;
  let kia = false;
  let clock = 0;
  let disposed = false;
  let wearMarkers: WearMarker[] = [];
  let memorialGroup: THREE.Group | null = null;

  const idleInput: UnitAnimInput = {
    stridePhase: 0,
    moveIntensity: 0,
    aimYaw: 0,
    recoil: 0,
    healthState: 'HEALTHY',
    pinned: false,
    legWounded: false,
    armWounded: false,
    lungTrauma: false,
    dragging: false,
    draggingBody: false,
    medicKneel: false,
    reloadProgress: 0,
    jamClearProgress: 0,
    mounted: false,
    nvgMode: 'OFF',
    time: 0,
  };

  function setStudioLighting(): void {
    keyLight.color.setHex(0xffd2a0);
    keyLight.intensity = 2.4;
    rimLight.color.setHex(0x4f7dff);
    rimLight.intensity = 1.8;
    hemiLight.intensity = 0.55;
    scene.fog = null;
  }

  function setMemorialLighting(): void {
    keyLight.color.setHex(0x8fa8d8);
    keyLight.intensity = 0.65;
    rimLight.color.setHex(0x2f4f8f);
    rimLight.intensity = 1.0;
    hemiLight.intensity = 0.22;
    scene.fog = new THREE.Fog(0x0a0e14, 3.2, 9.5);
  }

  function clearWear(): void {
    for (const w of wearMarkers) {
      w.mesh.removeFromParent();
      w.geometry.dispose();
      w.material.dispose();
    }
    wearMarkers = [];
  }

  function clearMemorial(): void {
    if (memorialGroup) {
      scene.remove(memorialGroup);
      disposeMeshTree(memorialGroup);
      memorialGroup = null;
    }
  }

  function clearRig(): void {
    clearWear();
    if (rig) {
      scene.remove(rig.root);
      if (rig.dispose) rig.dispose();
      else disposeMeshTree(rig.root);
      rig = null;
    }
  }

  function addWearMarker(
    parent: THREE.Object3D,
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    position: THREE.Vector3,
    rotation?: THREE.Euler
  ): void {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.copy(position);
    if (rotation) mesh.rotation.copy(rotation);
    parent.add(mesh);
    wearMarkers.push({ mesh, geometry, material });
  }

  /** Permanent PTSD/scar wear: bandage wraps sized from the actual rig bounds. */
  function applyWearMarkers(profile: OperatorProfile): void {
    if (!rig || profile.traits.length === 0) return;
    scene.updateMatrixWorld(true);

    const bandageColor = 0xe8e4da;
    const wounds = profile.woundsSustained;

    // Forearm wrap on the support arm for any scarred operator.
    const armBounds = localBounds(rig.parts.upperArmL);
    if (armBounds && armBounds.size.lengthSq() > 1e-6) {
      const mat = new THREE.MeshStandardMaterial({ color: bandageColor, roughness: 0.95 });
      const geo = new THREE.BoxGeometry(
        Math.max(0.05, armBounds.size.x * 1.12),
        Math.max(0.04, armBounds.size.y * 0.22),
        Math.max(0.05, armBounds.size.z * 1.12)
      );
      const pos = armBounds.center.clone();
      pos.y += armBounds.size.y * 0.18; // upper forearm region
      addWearMarker(rig.parts.upperArmL, geo, mat, pos);
    }

    // Head wrap once the operator has taken multiple wounds.
    if (wounds >= 2) {
      const headBounds = localBounds(rig.parts.head);
      if (headBounds && headBounds.size.lengthSq() > 1e-6) {
        const mat = new THREE.MeshStandardMaterial({ color: bandageColor, roughness: 0.95 });
        const geo = new THREE.BoxGeometry(
          Math.max(0.06, headBounds.size.x * 1.06),
          Math.max(0.03, headBounds.size.y * 0.3),
          Math.max(0.06, headBounds.size.z * 1.06)
        );
        const pos = headBounds.center.clone();
        pos.y += headBounds.size.y * 0.12;
        addWearMarker(rig.parts.head, geo, mat, pos);
      }
    }

    // Heavy trauma: subtle red-rim marker on the chest plate.
    if (wounds >= 4) {
      const torsoBounds = localBounds(rig.parts.torso);
      if (torsoBounds && torsoBounds.size.lengthSq() > 1e-6) {
        const mat = new THREE.MeshStandardMaterial({
          color: 0x6e2424,
          emissive: 0x8a2f2f,
          emissiveIntensity: 0.55,
          roughness: 0.6,
        });
        const geo = new THREE.TorusGeometry(0.045, 0.011, 8, 20);
        const pos = torsoBounds.center.clone();
        pos.x += torsoBounds.size.x * 0.2;
        pos.y += torsoBounds.size.y * 0.18;
        pos.z = torsoBounds.center.z + torsoBounds.size.z * 0.5 + 0.012;
        addWearMarker(rig.parts.torso, geo, mat, pos);
      }
    }
  }

  /** Folded flag + helmet resting on the dais for KIA memorials. */
  function buildMemorialProps(): void {
    memorialGroup = new THREE.Group();

    const helmetGeo = new THREE.SphereGeometry(0.16, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2);
    const helmetMat = new THREE.MeshStandardMaterial({ color: 0x3b4a3a, roughness: 0.8, metalness: 0.15 });
    const helmet = new THREE.Mesh(helmetGeo, helmetMat);
    helmet.position.set(0.55, 0.015, 0.45);
    helmet.rotation.z = 0.12;

    // Folded flag: triangular prism laid on its side.
    const flagGeo = new THREE.CylinderGeometry(0.09, 0.09, 0.3, 3);
    const flagMat = new THREE.MeshStandardMaterial({ color: 0x1d2f4f, roughness: 0.85 });
    const flag = new THREE.Mesh(flagGeo, flagMat);
    flag.rotation.z = Math.PI / 2;
    flag.rotation.y = 0.5;
    flag.position.set(-0.55, 0.078, 0.5);

    memorialGroup.add(helmet, flag);
    scene.add(memorialGroup);
  }

  function setOperator(profile: OperatorProfile | null, isKia?: boolean): void {
    if (disposed) return;
    clearRig();
    clearMemorial();

    if (!profile) {
      kia = false;
      setStudioLighting();
      renderer.render(scene, camera);
      return;
    }

    kia = Boolean(isKia) || profile.status === 'KIA';
    rig = createOperatorRig(profile.role, WEAPON_FOR_ROLE[profile.role], false);
    rig.setNvgMode('OFF');
    rig.root.rotation.y = BASE_YAW;
    scene.add(rig.root);

    applyWearMarkers(profile);

    if (kia) {
      setMemorialLighting();
      buildMemorialProps();
      // Pre-settle the collapse pose so the memorial reads immediately.
      idleInput.healthState = 'KIA';
      idleInput.time = clock;
      for (let i = 0; i < 40; i++) updateUnitAnimation(rig, idleInput, 1 / 30);
      rig.root.position.y = 0;
    } else {
      setStudioLighting();
      idleInput.healthState = 'HEALTHY';
    }

    renderer.render(scene, camera);
  }

  function update(dt: number): void {
    if (disposed) return;
    const step = Number.isFinite(dt) ? Math.min(Math.max(dt, 0), 0.1) : 0;
    clock += step;

    if (rig) {
      idleInput.time = clock;
      idleInput.aimYaw = kia ? 0 : Math.sin(clock * 0.35) * 0.12;
      idleInput.healthState = kia ? 'KIA' : 'HEALTHY';
      updateUnitAnimation(rig, idleInput, step);
      if (!kia) {
        // Subtle whole-body breathing bob + slow weight-shift sway on top of
        // the animator's torso breathing.
        rig.root.position.y = Math.sin(clock * 1.7) * 0.006;
        rig.root.rotation.y = BASE_YAW + Math.sin(clock * 0.3) * 0.03;
      }
    }

    renderer.render(scene, camera);
  }

  function resize(width: number, height: number): void {
    if (disposed) return;
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    clearRig();
    clearMemorial();
    daisGeo.dispose();
    daisMat.dispose();
    ringGeo.dispose();
    ringMat.dispose();
    scene.clear();
    renderer.dispose();
  }

  // First frame: empty dark dais until an operator is inspected.
  renderer.render(scene, camera);

  return { canvas, setOperator, update, resize, dispose };
}

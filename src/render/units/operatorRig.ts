// ============================================================================
// CYCLE 3 — TIER-1 SEAL OPERATOR RIG (Builder B1)
// ~2,000-triangle articulated operator: MultiCam/Coyote Tan kit, Ops-Core FAST
// helmet, GPNVG-18 quad-tube NVGs, role-specific gear, weapon swap + NVG flip.
// Deterministic: zero Math.random. Faces +Z. Units in meters.
// ============================================================================

import * as THREE from 'three';
import type { Role, WeaponId } from '../../sim/types';
import type { OperatorRigFactory, OpticMode, RigParts, UnitRig } from './types';
import { createWeaponVisual } from './weaponsMesh';

// NVG mount flip angles (rotation.x): stowed up over helmet vs. down over eyes.
const NVG_UP = -2.45;
const NVG_DOWN = -0.1;
const LASER_LENGTH = 13.5;

/** Recursively dispose geometries + materials of a subtree (deduplicated). */
function disposeTree(root: THREE.Object3D): void {
  const geos = new Set<THREE.BufferGeometry>();
  const mats = new Set<THREE.Material>();
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh || (obj as THREE.Line).isLine) {
      if (mesh.geometry) geos.add(mesh.geometry);
      const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((m) => mats.add(m));
      else if (mat) mats.add(mat);
    }
  });
  geos.forEach((g) => g.dispose());
  mats.forEach((m) => m.dispose());
}

export const createOperatorRig: OperatorRigFactory = (
  role: Role,
  weaponId: WeaponId,
  isCoopAlly = false
): UnitRig => {
  // --------------------------------------------------------------------------
  // Materials (shared per rig; standard PBR except emissive/basic flash/lenses)
  // --------------------------------------------------------------------------
  const uniformColor = new THREE.Color(0x8b7a5a); // MultiCam / Coyote Tan base
  const pantsColor = new THREE.Color(0x6f6248);
  if (isCoopAlly) {
    // Co-op ally tint: slightly bluer uniform for friendly identification.
    uniformColor.lerp(new THREE.Color(0x5f7f9f), 0.22);
    pantsColor.lerp(new THREE.Color(0x5f7f9f), 0.16);
  }

  const uniformMat = new THREE.MeshStandardMaterial({ color: uniformColor, roughness: 0.92 });
  const pantsMat = new THREE.MeshStandardMaterial({ color: pantsColor, roughness: 0.95 });
  const gearMat = new THREE.MeshStandardMaterial({ color: 0x7a6a4a, roughness: 0.85 }); // coyote pouches
  const vestMat = new THREE.MeshStandardMaterial({ color: 0x6b5f43, roughness: 0.88 });
  const helmetMat = new THREE.MeshStandardMaterial({ color: 0x5d564a, roughness: 0.7 });
  const blackMat = new THREE.MeshStandardMaterial({ color: 0x1c1c1e, roughness: 0.6, metalness: 0.2 });
  const bootMat = new THREE.MeshStandardMaterial({ color: 0x2a2622, roughness: 0.9 });
  const balaclavaMat = new THREE.MeshStandardMaterial({ color: 0x2e2b28, roughness: 0.95 });
  const gloveMat = new THREE.MeshStandardMaterial({ color: 0x3a3630, roughness: 0.9 });
  const metalMat = new THREE.MeshStandardMaterial({ color: 0x3d4045, roughness: 0.4, metalness: 0.7 });
  const padMat = new THREE.MeshStandardMaterial({ color: 0x4a4234, roughness: 0.8 });
  const goggleMat = new THREE.MeshStandardMaterial({
    color: 0x11151c,
    roughness: 0.25,
    metalness: 0.4,
    emissive: 0x0a1420,
    emissiveIntensity: 0.5,
  });
  const scrimMat = new THREE.MeshStandardMaterial({ color: 0x9d8f6e, roughness: 1.0 });
  const medicRedMat = new THREE.MeshStandardMaterial({ color: 0x9a3324, roughness: 0.85 });
  const crossWhiteMat = new THREE.MeshStandardMaterial({ color: 0xe8e4da, roughness: 0.8 });

  // Basic (unlit) materials: flash, NVG lenses, strobe / chem-light LEDs.
  const flashMat = new THREE.MeshBasicMaterial({ color: 0xffd86b });
  const nvgLensMat = new THREE.MeshBasicMaterial({ color: 0x16211a });
  const strobeMat = new THREE.MeshBasicMaterial({ color: 0xff2a3c });
  const chemMat = new THREE.MeshBasicMaterial({ color: 0x54ff7a });
  const lampLensMat = new THREE.MeshBasicMaterial({ color: 0xfff2c0 });
  const rfLensMat = new THREE.MeshBasicMaterial({ color: 0x101c2a });
  const laserMat = new THREE.LineBasicMaterial({ color: 0x26ff64, transparent: true, opacity: 0.32 });

  // --------------------------------------------------------------------------
  // Geometry helpers (low-poly budget: ~1500-2500 triangles total)
  // --------------------------------------------------------------------------
  const B = (w: number, h: number, d: number): THREE.BoxGeometry => new THREE.BoxGeometry(w, h, d);
  const C = (rt: number, rb: number, h: number, seg = 7): THREE.CylinderGeometry =>
    new THREE.CylinderGeometry(rt, rb, h, seg);
  const S = (r: number, w = 10, h = 7): THREE.SphereGeometry => new THREE.SphereGeometry(r, w, h);
  const CAP = (r: number, len: number): THREE.CapsuleGeometry => new THREE.CapsuleGeometry(r, len, 3, 7);

  const mesh = (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    parent: THREE.Object3D,
    x = 0,
    y = 0,
    z = 0
  ): THREE.Mesh => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    parent.add(m);
    return m;
  };

  const grp = (parent: THREE.Object3D, x = 0, y = 0, z = 0): THREE.Group => {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    parent.add(g);
    return g;
  };

  // --------------------------------------------------------------------------
  // Skeleton hierarchy
  // --------------------------------------------------------------------------
  const root = new THREE.Group();
  root.name = 'operatorRoot';
  const body = grp(root);
  body.name = 'body';

  const pelvis = grp(body, 0, 0.92, 0);
  pelvis.name = 'pelvis';
  const torso = grp(body, 0, 1.12, 0);
  torso.name = 'torso';
  const head = grp(torso, 0, 0.34, 0.01);
  head.name = 'head';

  // --- Pelvis / belt ---------------------------------------------------------
  mesh(B(0.3, 0.15, 0.19), pantsMat, pelvis, 0, -0.01, 0);
  mesh(B(0.31, 0.045, 0.2), blackMat, pelvis, 0, 0.045, 0); // rigger belt
  mesh(B(0.05, 0.06, 0.05), gearMat, pelvis, -0.14, -0.02, 0.06); // belt pouch
  mesh(B(0.06, 0.12, 0.08), blackMat, pelvis, 0.16, -0.14, 0.02); // drop-leg holster

  // --- Legs ------------------------------------------------------------------
  const buildLeg = (side: 1 | -1): { upper: THREE.Group; lower: THREE.Group } => {
    const upper = grp(pelvis, 0.105 * side, -0.06, 0);
    upper.name = side === 1 ? 'upperLegR' : 'upperLegL';
    mesh(CAP(0.065, 0.28), pantsMat, upper, 0, -0.19, 0); // thigh
    mesh(B(0.09, 0.08, 0.05), gearMat, upper, 0.055 * side, -0.16, 0.045); // cargo pocket

    const lower = grp(upper, 0, -0.42, 0);
    lower.name = side === 1 ? 'lowerLegR' : 'lowerLegL';
    mesh(CAP(0.05, 0.26), pantsMat, lower, 0, -0.17, 0); // shin
    const knee = mesh(S(0.055, 8, 6), padMat, lower, 0, -0.02, 0.055); // knee pad
    knee.scale.set(1, 1.15, 0.8);
    mesh(B(0.075, 0.09, 0.02), blackMat, lower, 0, -0.02, 0.095); // knee pad cap

    // Sculpted tactical boot: sole + upper + toe cap + ankle collar.
    mesh(B(0.11, 0.04, 0.27), blackMat, lower, 0, -0.42, 0.03); // sole
    mesh(B(0.095, 0.09, 0.2), bootMat, lower, 0, -0.36, 0.01); // upper
    mesh(B(0.1, 0.05, 0.07), bootMat, lower, 0, -0.395, 0.14); // toe cap
    mesh(C(0.052, 0.056, 0.08, 8), bootMat, lower, 0, -0.295, 0); // ankle collar
    mesh(B(0.096, 0.02, 0.1), gearMat, lower, 0, -0.33, 0.06); // lace strap
    return { upper, lower };
  };
  const legL = buildLeg(-1);
  const legR = buildLeg(1);

  // --- Torso / plate carrier ---------------------------------------------------
  mesh(B(0.34, 0.2, 0.21), uniformMat, torso, 0, 0.13, 0); // upper chest
  mesh(B(0.28, 0.18, 0.18), uniformMat, torso, 0, -0.06, 0); // abdomen
  mesh(C(0.05, 0.055, 0.07, 8), balaclavaMat, torso, 0, 0.28, 0.01); // neck

  mesh(B(0.3, 0.3, 0.06), vestMat, torso, 0, 0.05, 0.125); // front plate
  mesh(B(0.3, 0.32, 0.06), vestMat, torso, 0, 0.06, -0.125); // back plate
  mesh(B(0.05, 0.16, 0.2), vestMat, torso, -0.165, 0.0, 0); // cummerbund L
  mesh(B(0.05, 0.16, 0.2), vestMat, torso, 0.165, 0.0, 0); // cummerbund R
  mesh(B(0.07, 0.05, 0.24), gearMat, torso, -0.12, 0.235, 0); // shoulder strap L
  mesh(B(0.07, 0.05, 0.24), gearMat, torso, 0.12, 0.235, 0); // shoulder strap R

  // Mag pouches (triple shingle) + admin pouch.
  for (let i = -1; i <= 1; i++) {
    mesh(B(0.075, 0.11, 0.05), gearMat, torso, i * 0.085, -0.08, 0.16);
    mesh(B(0.075, 0.03, 0.052), pantsMat, torso, i * 0.085, -0.035, 0.161); // flap
  }
  mesh(B(0.14, 0.07, 0.04), gearMat, torso, 0, 0.16, 0.155); // admin pouch

  // Shoulder radio + PTT + whip antenna (all roles).
  mesh(B(0.05, 0.1, 0.04), blackMat, torso, -0.13, 0.12, 0.1);
  const radioAnt = mesh(C(0.005, 0.003, 0.2, 5), blackMat, torso, -0.14, 0.27, 0.08);
  radioAnt.rotation.z = 0.12;
  mesh(B(0.035, 0.045, 0.025), blackMat, torso, -0.1, 0.2, 0.13); // PTT

  // Backpack + top lid.
  mesh(B(0.26, 0.34, 0.13), gearMat, torso, 0, 0.03, -0.21);
  mesh(B(0.26, 0.08, 0.14), pantsMat, torso, 0, 0.22, -0.21);
  mesh(B(0.2, 0.06, 0.05), gearMat, torso, 0, -0.12, -0.26); // bottom roll

  // --- Head: balaclava, goggles, Ops-Core FAST, Peltors ------------------------
  const skull = mesh(S(0.105, 10, 7), balaclavaMat, head, 0, 0.045, 0);
  skull.scale.set(0.92, 1.05, 0.98);
  mesh(B(0.16, 0.05, 0.05), goggleMat, head, 0, 0.055, 0.085); // goggles
  mesh(B(0.02, 0.04, 0.1), blackMat, head, -0.095, 0.055, 0.02); // strap L
  mesh(B(0.02, 0.04, 0.1), blackMat, head, 0.095, 0.055, 0.02); // strap R
  mesh(B(0.12, 0.035, 0.02), balaclavaMat, head, 0, -0.015, 0.095); // mouth cover

  const helmetMesh = grp(head, 0, 0.075, -0.005);
  helmetMesh.name = 'helmetMesh';
  const dome = mesh(S(0.125, 12, 8), helmetMat, helmetMesh, 0, 0.02, 0);
  dome.scale.set(1, 0.85, 1.05);
  const rim = mesh(new THREE.TorusGeometry(0.115, 0.012, 5, 14), helmetMat, helmetMesh, 0, -0.03, 0);
  rim.rotation.x = Math.PI / 2;
  mesh(B(0.02, 0.03, 0.1), blackMat, helmetMesh, -0.12, -0.01, 0.01); // side rail L
  mesh(B(0.02, 0.03, 0.1), blackMat, helmetMesh, 0.12, -0.01, 0.01); // side rail R
  mesh(B(0.05, 0.05, 0.02), blackMat, helmetMesh, 0, 0.0, 0.125); // NVG shroud
  mesh(B(0.07, 0.05, 0.01), pantsMat, helmetMesh, 0, 0.06, -0.115); // rear velcro

  // Peltor earmuffs + headset mic boom.
  const muffL = mesh(C(0.045, 0.045, 0.035, 9), padMat, head, -0.125, -0.01, 0.01);
  muffL.rotation.z = Math.PI / 2;
  const muffR = mesh(C(0.045, 0.045, 0.035, 9), padMat, head, 0.125, -0.01, 0.01);
  muffR.rotation.z = Math.PI / 2;
  const boom = mesh(C(0.004, 0.004, 0.09, 5), blackMat, head, -0.09, -0.05, 0.06);
  boom.rotation.x = Math.PI / 2.4;
  boom.rotation.z = -0.4;

  // Rear helmet strobe (IR / red identification).
  mesh(B(0.034, 0.024, 0.012), blackMat, head, 0, 0.09, -0.128);
  const strobeLight = mesh(B(0.026, 0.016, 0.008), strobeMat, head, 0, 0.09, -0.136);
  strobeLight.name = 'strobeLight';
  strobeLight.castShadow = false;

  // --- GPNVG-18 quad-tube NVG mount (flips down over eyes) ---------------------
  const nvgMount = grp(head, 0, 0.1, 0.115);
  nvgMount.name = 'nvgMount';
  nvgMount.rotation.x = NVG_UP; // stowed up on helmet by default
  mesh(B(0.035, 0.05, 0.04), blackMat, nvgMount, 0, -0.01, -0.015); // mount arm
  mesh(B(0.15, 0.032, 0.035), blackMat, nvgMount, 0, -0.045, 0.015); // panoramic bridge
  // Four tubes: inner pair straight, outer pair toed-out for panoramic FOV.
  const tubeSpecs: Array<[number, number, number]> = [
    [-0.028, 0.062, 0],
    [0.028, 0.062, 0],
    [-0.074, 0.045, 0.42],
    [0.074, 0.045, -0.42],
  ];
  for (const [tx, tz, ry] of tubeSpecs) {
    const tube = grp(nvgMount, tx, -0.045, tz);
    tube.rotation.y = ry;
    const barrel = mesh(C(0.021, 0.021, 0.075, 8), blackMat, tube, 0, 0, 0.02);
    barrel.rotation.x = Math.PI / 2;
    const lens = mesh(C(0.017, 0.017, 0.008, 8), nvgLensMat, tube, 0, 0, 0.062);
    lens.rotation.x = Math.PI / 2;
    lens.castShadow = false;
    const eyepiece = mesh(C(0.016, 0.019, 0.02, 8), padMat, tube, 0, 0, -0.025);
    eyepiece.rotation.x = Math.PI / 2;
  }

  // --- Arms (forward grip pose) -------------------------------------------------
  const buildArm = (side: 1 | -1): { upper: THREE.Group; lower: THREE.Group } => {
    const upper = grp(torso, 0.245 * side, 0.2, 0);
    upper.name = side === 1 ? 'upperArmR' : 'upperArmL';
    mesh(B(0.09, 0.06, 0.1), uniformMat, upper, 0, 0.02, 0); // shoulder pad
    mesh(CAP(0.045, 0.2), uniformMat, upper, 0, -0.14, 0);
    mesh(B(0.055, 0.07, 0.055), padMat, upper, 0, -0.26, -0.02); // elbow pad

    const lower = grp(upper, 0, -0.28, 0);
    lower.name = side === 1 ? 'lowerArmR' : 'lowerArmL';
    mesh(CAP(0.038, 0.18), uniformMat, lower, 0, -0.12, 0);
    const glove = mesh(S(0.045, 8, 6), gloveMat, lower, 0, -0.26, 0);
    glove.scale.set(0.85, 1.1, 1.3); // gripping hand
    mesh(B(0.05, 0.03, 0.05), gloveMat, lower, 0, -0.22, 0.03); // knuckle guard

    if (side === 1) {
      // Right arm: trigger hand, tighter bend.
      upper.rotation.set(-0.35, 0, -0.35);
      lower.rotation.x = -1.15;
    } else {
      // Left arm: extended to handguard.
      upper.rotation.set(-0.75, 0, 0.35);
      lower.rotation.x = -0.55;
    }
    return { upper, lower };
  };
  const armL = buildArm(-1);
  const armR = buildArm(1);

  // --- Weapon mount + muzzle + flash + laser ------------------------------------
  const weaponMount = grp(torso, 0.04, -0.05, 0.34);
  weaponMount.name = 'weaponMount';
  const muzzlePoint = grp(weaponMount);
  muzzlePoint.name = 'muzzlePoint';

  const muzzleFlash = new THREE.Mesh(new THREE.OctahedronGeometry(0.28), flashMat);
  muzzleFlash.scale.set(0.5, 0.5, 1.4);
  muzzleFlash.rotation.z = Math.PI / 4;
  muzzleFlash.visible = false;
  muzzleFlash.name = 'muzzleFlash';
  muzzlePoint.add(muzzleFlash);

  const laserGeo = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0, 0, LASER_LENGTH),
  ]);
  const laserLine = new THREE.Line(laserGeo, laserMat);
  laserLine.name = 'laserLine';
  muzzlePoint.add(laserLine);

  // --------------------------------------------------------------------------
  // Role-specific gear
  // --------------------------------------------------------------------------
  const addCross = (parent: THREE.Object3D, x: number, y: number, z: number, s = 1): void => {
    mesh(B(0.05 * s, 0.014 * s, 0.006), crossWhiteMat, parent, x, y, z);
    mesh(B(0.014 * s, 0.05 * s, 0.006), crossWhiteMat, parent, x, y, z);
  };

  switch (role) {
    case 'CAPTAIN': {
      // Long whip antenna off the pack + chem-light squad markers.
      mesh(B(0.03, 0.04, 0.03), blackMat, torso, 0.09, 0.24, -0.22);
      const whip = mesh(C(0.004, 0.002, 0.55, 5), blackMat, torso, 0.09, 0.52, -0.24);
      whip.rotation.x = -0.12;
      whip.rotation.z = 0.06;
      const tip = mesh(C(0.0025, 0.0015, 0.18, 4), blackMat, torso, 0.115, 0.85, -0.28);
      tip.rotation.x = -0.2;
      tip.rotation.z = 0.1;
      const chemPositions: Array<[number, number, number]> = [
        [-0.11, 0.17, 0.14],
        [0.11, 0.17, 0.14],
        [0, 0.27, -0.2],
      ];
      for (const [cx, cy, cz] of chemPositions) {
        const chem = mesh(C(0.007, 0.007, 0.05, 6), chemMat, torso, cx, cy, cz);
        chem.castShadow = false;
      }
      break;
    }
    case 'POINTMAN': {
      // Rail flashlight rides the weapon mount (survives weapon swaps).
      const lamp = grp(weaponMount, -0.06, 0.02, 0.1);
      const lampBody = mesh(C(0.015, 0.015, 0.09, 8), blackMat, lamp, 0, 0, 0);
      lampBody.rotation.x = Math.PI / 2;
      const lampHead = mesh(C(0.019, 0.019, 0.025, 8), blackMat, lamp, 0, 0, 0.05);
      lampHead.rotation.x = Math.PI / 2;
      const lampLens = mesh(C(0.016, 0.016, 0.006, 8), lampLensMat, lamp, 0, 0, 0.066);
      lampLens.rotation.x = Math.PI / 2;
      lampLens.castShadow = false;
      break;
    }
    case 'BREACHER': {
      // Sledgehammer slung on the pack + breach charge pack.
      const handle = mesh(C(0.011, 0.013, 0.52, 6), gearMat, torso, 0.11, 0.08, -0.3);
      handle.rotation.x = 0.12;
      mesh(B(0.15, 0.05, 0.05), metalMat, torso, 0.11, 0.35, -0.33); // sledge head
      mesh(B(0.17, 0.12, 0.055), padMat, torso, -0.04, -0.02, -0.295); // charge pack
      mesh(B(0.02, 0.13, 0.06), blackMat, torso, -0.09, -0.02, -0.296); // strap
      mesh(B(0.02, 0.13, 0.06), blackMat, torso, 0.01, -0.02, -0.296); // strap
      mesh(B(0.05, 0.04, 0.03), blackMat, torso, -0.04, 0.06, -0.29); // clacker
      break;
    }
    case 'MEDIC': {
      // Red-cross IFAK on the vest + expanded medic pack.
      mesh(B(0.09, 0.1, 0.06), medicRedMat, torso, 0.13, -0.1, 0.135);
      addCross(torso, 0.13, -0.1, 0.169);
      mesh(B(0.28, 0.2, 0.1), medicRedMat, torso, 0, -0.08, -0.28);
      addCross(torso, 0, -0.08, -0.335, 1.4);
      mesh(B(0.1, 0.05, 0.05), crossWhiteMat, torso, -0.12, -0.12, 0.14); // trauma shears pouch
      break;
    }
    case 'OVERWATCH': {
      // Scrim net draped over the helmet + chest-mounted rangefinder.
      for (let i = 0; i < 6; i++) {
        const strip = mesh(B(0.26, 0.004, 0.028), scrimMat, helmetMesh, 0, 0.055, 0);
        strip.rotation.y = (i * Math.PI) / 6;
        strip.rotation.z = 0.12 * (i % 2 === 0 ? 1 : -1);
      }
      mesh(B(0.004, 0.09, 0.028), scrimMat, helmetMesh, -0.115, -0.02, 0.03);
      mesh(B(0.004, 0.09, 0.028), scrimMat, helmetMesh, 0.115, -0.02, 0.03);
      mesh(B(0.028, 0.08, 0.004), scrimMat, helmetMesh, 0.04, -0.02, -0.12);
      const rf = grp(torso, 0.02, 0.16, 0.16);
      mesh(B(0.075, 0.05, 0.08), blackMat, rf, 0, 0, 0);
      const rfLensL = mesh(C(0.012, 0.012, 0.01, 8), rfLensMat, rf, -0.02, 0.005, 0.045);
      rfLensL.rotation.x = Math.PI / 2;
      const rfLensR = mesh(C(0.012, 0.012, 0.01, 8), rfLensMat, rf, 0.02, 0.005, 0.045);
      rfLensR.rotation.x = Math.PI / 2;
      break;
    }
  }

  // --------------------------------------------------------------------------
  // Weapon attach / swap + NVG mode
  // --------------------------------------------------------------------------
  const parts: RigParts = {
    pelvis,
    torso,
    head,
    upperArmL: armL.upper,
    lowerArmL: armL.lower,
    upperArmR: armR.upper,
    lowerArmR: armR.lower,
    upperLegL: legL.upper,
    lowerLegL: legL.lower,
    upperLegR: legR.upper,
    lowerLegR: legR.lower,
    weaponMount,
    muzzlePoint,
    helmetMesh,
    nvgMount,
    strobeLight,
  };

  let weaponGroup: THREE.Group = new THREE.Group();
  const tmpVec = new THREE.Vector3();

  const attachWeapon = (id: WeaponId): void => {
    const visual = createWeaponVisual(id);
    weaponMount.remove(weaponGroup);
    disposeTree(weaponGroup);
    weaponGroup = visual.group;
    weaponMount.add(weaponGroup);
    // Resolve the weapon's muzzle into weaponMount-local space (handles any
    // nesting inside the weapon visual) and park our muzzlePoint there.
    root.updateMatrixWorld(true);
    visual.muzzlePoint.getWorldPosition(tmpVec);
    muzzlePoint.position.copy(weaponMount.worldToLocal(tmpVec));
  };

  const animState = { phase: 0, recoil: 0, nvgFlip: 0 };

  const setNvgMode = (mode: OpticMode): void => {
    const down = mode !== 'OFF';
    animState.nvgFlip = down ? 1 : 0;
    nvgMount.rotation.x = down ? NVG_DOWN : NVG_UP;
    switch (mode) {
      case 'NVG_GREEN':
        nvgLensMat.color.setHex(0x39ff6a);
        break;
      case 'NVG_WHITE':
        nvgLensMat.color.setHex(0xe8f4ff);
        break;
      case 'FLIR_THERMAL':
        nvgLensMat.color.setHex(0xffb03a);
        break;
      case 'OFF':
        nvgLensMat.color.setHex(0x16211a);
        break;
    }
  };

  const rig: UnitRig = {
    root,
    body,
    parts,
    weapon: weaponGroup,
    muzzleFlash,
    laserLine,
    laserMat,
    isOperator: true,
    animState,
    setWeapon(id: WeaponId): void {
      attachWeapon(id);
      rig.weapon = weaponGroup;
    },
    setNvgMode,
    dispose(): void {
      disposeTree(root);
    },
  };

  attachWeapon(weaponId);
  rig.weapon = weaponGroup;
  setNvgMode('OFF');

  return rig;
};

export default createOperatorRig;

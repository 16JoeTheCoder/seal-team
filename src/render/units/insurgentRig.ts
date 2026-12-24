// ============================================================================
// CYCLE 3 — B2: INSURGENT / OPFOR UNIT RIGS
// Owns: src/render/units/insurgentRig.ts
// Builds archetype-distinct OPFOR rigs on the shared RigParts skeleton contract
// (see ./types.ts). Deterministic construction only — no Math.random.
// ============================================================================

import * as THREE from 'three';
import type { EnemyArchetype, WeaponId } from '../../sim/types';
import type { InsurgentRigFactory, OpticMode, RigParts, UnitRig } from './types';
import { createWeaponVisual } from './weaponsMesh';

// ----------------------------------------------------------------------------
// Palette — dusty browns, olive, black, keffiyeh red/white, canvas, gold.
// ----------------------------------------------------------------------------

interface Palette {
  skin: THREE.MeshStandardMaterial;
  dusty: THREE.MeshStandardMaterial;
  dustyDark: THREE.MeshStandardMaterial;
  olive: THREE.MeshStandardMaterial;
  oliveDark: THREE.MeshStandardMaterial;
  black: THREE.MeshStandardMaterial;
  vestBlack: THREE.MeshStandardMaterial;
  keffiyehWhite: THREE.MeshStandardMaterial;
  keffiyehRed: THREE.MeshStandardMaterial;
  canvas: THREE.MeshStandardMaterial;
  shellRed: THREE.MeshStandardMaterial;
  brass: THREE.MeshStandardMaterial;
  blockTan: THREE.MeshStandardMaterial;
  wire: THREE.MeshStandardMaterial;
  coat: THREE.MeshStandardMaterial;
  gold: THREE.MeshStandardMaterial;
  ghillieA: THREE.MeshStandardMaterial;
  ghillieB: THREE.MeshStandardMaterial;
  ghillieC: THREE.MeshStandardMaterial;
  rope: THREE.MeshStandardMaterial;
  civilian: THREE.MeshStandardMaterial;
  civPants: THREE.MeshStandardMaterial;
  hair: THREE.MeshStandardMaterial;
}

function std(color: number, roughness = 0.92, metalness = 0.02): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness });
}

function makePalette(): Palette {
  return {
    skin: std(0x9a7a58, 0.85),
    dusty: std(0x9c8a68),
    dustyDark: std(0x7a6a4e),
    olive: std(0x5f6b3e),
    oliveDark: std(0x47522e),
    black: std(0x1d1d20, 0.8),
    vestBlack: std(0x26262a, 0.82),
    keffiyehWhite: std(0xe8e2d2, 0.95),
    keffiyehRed: std(0xa83a30, 0.95),
    canvas: std(0x8f8358),
    shellRed: std(0xb03030, 0.7),
    brass: std(0xc9a24a, 0.5, 0.55),
    blockTan: std(0xb0a080),
    wire: std(0x2e2e30, 0.6),
    coat: std(0x2b2620),
    gold: std(0xc9a227, 0.45, 0.6),
    ghillieA: std(0x4a5236),
    ghillieB: std(0x5c5340),
    ghillieC: std(0x3a4030),
    rope: std(0xc8b48a),
    civilian: std(0xb8a888),
    civPants: std(0x555a60),
    hair: std(0x241d16),
  };
}

// ----------------------------------------------------------------------------
// Small deterministic mesh helpers. Major parts cast shadows.
// ----------------------------------------------------------------------------

function box(
  w: number,
  h: number,
  d: number,
  mat: THREE.Material,
  x = 0,
  y = 0,
  z = 0
): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  m.castShadow = true;
  return m;
}

function cyl(
  rTop: number,
  rBottom: number,
  h: number,
  mat: THREE.Material,
  x = 0,
  y = 0,
  z = 0,
  radialSeg = 8
): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBottom, h, radialSeg), mat);
  m.position.set(x, y, z);
  m.castShadow = true;
  return m;
}

function cone(
  r: number,
  h: number,
  mat: THREE.Material,
  x = 0,
  y = 0,
  z = 0,
  radialSeg = 8
): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.ConeGeometry(r, h, radialSeg), mat);
  m.position.set(x, y, z);
  m.castShadow = true;
  return m;
}

function disposeObject(obj: THREE.Object3D): void {
  obj.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(mat)) {
      for (const m of mat) m.dispose();
    } else if (mat) {
      mat.dispose();
    }
  });
}

// ----------------------------------------------------------------------------
// Shared skeleton — identical RigParts hierarchy to the operator rig.
// Limb groups pivot at joints; meshes hang below/above their pivots so the
// animator can rotate groups directly.
// ----------------------------------------------------------------------------

interface BaseSkeleton {
  root: THREE.Group;
  body: THREE.Group;
  parts: RigParts;
  palette: Palette;
}

function buildBase(
  palette: Palette,
  torsoMat: THREE.Material,
  armMat: THREE.Material,
  legMat: THREE.Material
): BaseSkeleton {
  const root = new THREE.Group();
  root.name = 'insurgent_root';
  const body = new THREE.Group();
  body.name = 'insurgent_body';
  root.add(body);

  // Pelvis
  const pelvis = new THREE.Group();
  pelvis.name = 'pelvis';
  pelvis.position.set(0, 1.0, 0);
  pelvis.add(box(0.34, 0.2, 0.22, legMat, 0, 0, 0));
  body.add(pelvis);

  // Torso (pivot at pelvis top)
  const torso = new THREE.Group();
  torso.name = 'torso';
  torso.position.set(0, 0.14, 0);
  torso.add(box(0.42, 0.54, 0.26, torsoMat, 0, 0.3, 0));
  pelvis.add(torso);

  // Head (pivot at neck)
  const head = new THREE.Group();
  head.name = 'head';
  head.position.set(0, 0.62, 0);
  head.add(box(0.2, 0.22, 0.22, palette.skin, 0, 0.13, 0));
  torso.add(head);

  // Arms — pivot at shoulder, elbow below
  const upperArmL = new THREE.Group();
  upperArmL.name = 'upperArmL';
  upperArmL.position.set(-0.27, 0.52, 0);
  upperArmL.add(box(0.11, 0.32, 0.11, armMat, 0, -0.16, 0));
  torso.add(upperArmL);

  const lowerArmL = new THREE.Group();
  lowerArmL.name = 'lowerArmL';
  lowerArmL.position.set(0, -0.32, 0);
  lowerArmL.add(box(0.095, 0.28, 0.095, armMat, 0, -0.14, 0));
  lowerArmL.add(box(0.09, 0.1, 0.09, palette.skin, 0, -0.31, 0));
  upperArmL.add(lowerArmL);

  const upperArmR = new THREE.Group();
  upperArmR.name = 'upperArmR';
  upperArmR.position.set(0.27, 0.52, 0);
  upperArmR.add(box(0.11, 0.32, 0.11, armMat, 0, -0.16, 0));
  torso.add(upperArmR);

  const lowerArmR = new THREE.Group();
  lowerArmR.name = 'lowerArmR';
  lowerArmR.position.set(0, -0.32, 0);
  lowerArmR.add(box(0.095, 0.28, 0.095, armMat, 0, -0.14, 0));
  lowerArmR.add(box(0.09, 0.1, 0.09, palette.skin, 0, -0.31, 0));
  upperArmR.add(lowerArmR);

  // Legs — pivot at hip, knee below
  const upperLegL = new THREE.Group();
  upperLegL.name = 'upperLegL';
  upperLegL.position.set(-0.11, -0.08, 0);
  upperLegL.add(box(0.145, 0.44, 0.145, legMat, 0, -0.22, 0));
  pelvis.add(upperLegL);

  const lowerLegL = new THREE.Group();
  lowerLegL.name = 'lowerLegL';
  lowerLegL.position.set(0, -0.44, 0);
  lowerLegL.add(box(0.12, 0.42, 0.12, legMat, 0, -0.21, 0));
  lowerLegL.add(box(0.13, 0.08, 0.24, palette.black, 0, -0.44, 0.05));
  upperLegL.add(lowerLegL);

  const upperLegR = new THREE.Group();
  upperLegR.name = 'upperLegR';
  upperLegR.position.set(0.11, -0.08, 0);
  upperLegR.add(box(0.145, 0.44, 0.145, legMat, 0, -0.22, 0));
  pelvis.add(upperLegR);

  const lowerLegR = new THREE.Group();
  lowerLegR.name = 'lowerLegR';
  lowerLegR.position.set(0, -0.44, 0);
  lowerLegR.add(box(0.12, 0.42, 0.12, legMat, 0, -0.21, 0));
  lowerLegR.add(box(0.13, 0.08, 0.24, palette.black, 0, -0.44, 0.05));
  upperLegR.add(lowerLegR);

  // Weapon mount on the right chest, weapon visual faces +Z.
  const weaponMount = new THREE.Group();
  weaponMount.name = 'weaponMount';
  weaponMount.position.set(0.13, 0.34, 0.2);
  torso.add(weaponMount);

  // Headwrap / cap acts as the "helmet" slot for OPFOR.
  const helmetMesh = new THREE.Group();
  helmetMesh.name = 'helmetMesh';
  helmetMesh.position.set(0, 0.13, 0);
  head.add(helmetMesh);

  // Insurgents never use NVG — keep an empty mount for contract parity.
  const nvgMount = new THREE.Group();
  nvgMount.name = 'nvgMount';
  nvgMount.position.set(0, 0.16, 0.12);
  head.add(nvgMount);

  // Strobe slot: repurposed as the S-VEST blinking red LED (animator toggles
  // visibility). Hidden on every other archetype.
  const strobeLight = new THREE.Mesh(
    new THREE.BoxGeometry(0.035, 0.035, 0.025),
    new THREE.MeshBasicMaterial({ color: 0xff2222 })
  );
  strobeLight.name = 'strobeLight';
  strobeLight.position.set(0.1, 0.46, 0.16);
  strobeLight.visible = false;
  torso.add(strobeLight);

  const parts: RigParts = {
    pelvis,
    torso,
    head,
    upperArmL,
    lowerArmL,
    upperArmR,
    lowerArmR,
    upperLegL,
    lowerLegL,
    upperLegR,
    lowerLegR,
    weaponMount,
    muzzlePoint: new THREE.Object3D(), // replaced when weapon attaches
    helmetMesh,
    nvgMount,
    strobeLight,
  };

  return { root, body, parts, palette };
}

// ----------------------------------------------------------------------------
// Keffiyeh / shemagh headwrap — red/white checks approximated with alternating
// boxes around the head, cloth cap on top, tail draping down the neck.
// ----------------------------------------------------------------------------

function addKeffiyeh(helmetMesh: THREE.Object3D, p: Palette, tailMat?: THREE.Material): void {
  const white = p.keffiyehWhite;
  const red = p.keffiyehRed;
  // Wrap ring: 10 alternating check blocks.
  for (let i = 0; i < 10; i++) {
    const angle = (i / 10) * Math.PI * 2;
    const check = box(0.075, 0.1, 0.035, i % 2 === 0 ? white : red);
    check.position.set(Math.sin(angle) * 0.135, 0.02, Math.cos(angle) * 0.135);
    check.rotation.y = angle;
    helmetMesh.add(check);
  }
  // Crown cloth + red forehead band.
  helmetMesh.add(box(0.25, 0.06, 0.25, white, 0, 0.11, 0));
  helmetMesh.add(box(0.24, 0.035, 0.05, red, 0, 0.075, 0.115));
  // Tail down the back of the neck.
  helmetMesh.add(box(0.17, 0.3, 0.04, tailMat ?? white, 0, -0.12, -0.14));
}

// ----------------------------------------------------------------------------
// Archetype dressing.
// ----------------------------------------------------------------------------

function dressRifleman(base: BaseSkeleton): void {
  const { parts, palette: p } = base;
  // Loose dusty tunic over torso + skirt flare over hips.
  parts.torso.add(box(0.5, 0.58, 0.32, p.dusty, 0, 0.28, 0));
  parts.pelvis.add(box(0.46, 0.24, 0.28, p.dusty, 0, -0.12, 0));
  // Chicom chest rig: three pouch cells + shoulder straps.
  for (let i = -1; i <= 1; i++) {
    parts.torso.add(box(0.11, 0.15, 0.07, p.oliveDark, i * 0.125, 0.28, 0.185));
    parts.torso.add(box(0.11, 0.03, 0.075, p.olive, i * 0.125, 0.36, 0.185));
  }
  parts.torso.add(box(0.05, 0.26, 0.02, p.oliveDark, -0.12, 0.48, 0.16));
  parts.torso.add(box(0.05, 0.26, 0.02, p.oliveDark, 0.12, 0.48, 0.16));
  // Keffiyeh headwrap.
  addKeffiyeh(parts.helmetMesh, p);
}

function dressShotgunRusher(base: BaseSkeleton): void {
  const { parts, palette: p } = base;
  // Black assault vest.
  parts.torso.add(box(0.46, 0.44, 0.3, p.vestBlack, 0, 0.32, 0));
  parts.torso.add(box(0.46, 0.06, 0.3, p.black, 0, 0.52, 0));
  // Diagonal bandolier strap with red 12g shells (deterministic layout).
  const strap = box(0.075, 0.66, 0.02, p.dustyDark, 0, 0.32, 0.165);
  strap.rotation.z = 0.58;
  parts.torso.add(strap);
  for (let i = 0; i < 7; i++) {
    const t = i / 6 - 0.5;
    const x = t * 0.4;
    const y = 0.32 - t * 0.56;
    const shell = cyl(0.022, 0.022, 0.09, p.shellRed, x, y, 0.19, 8);
    shell.rotation.z = 0.58;
    parts.torso.add(shell);
    const brassCap = cyl(0.023, 0.023, 0.02, p.brass, x, y - 0.05, 0.19, 8);
    brassCap.rotation.z = 0.58;
    parts.torso.add(brassCap);
  }
  // Black beanie instead of keffiyeh.
  parts.helmetMesh.add(box(0.23, 0.09, 0.23, p.black, 0, 0.09, 0));
  parts.helmetMesh.add(box(0.24, 0.035, 0.24, p.vestBlack, 0, 0.045, 0));
}

function dressHeavy(base: BaseSkeleton, rpg: boolean): void {
  const { parts, palette: p } = base;
  // Heavy olive shirt + canvas pack.
  parts.torso.add(box(0.48, 0.56, 0.3, p.oliveDark, 0, 0.29, 0));
  parts.torso.add(box(0.36, 0.42, 0.16, p.canvas, 0, 0.3, -0.23));
  parts.torso.add(box(0.3, 0.1, 0.12, p.dustyDark, 0, 0.55, -0.23));
  // Pack straps over the shoulders.
  parts.torso.add(box(0.06, 0.4, 0.02, p.canvas, -0.14, 0.4, 0.16));
  parts.torso.add(box(0.06, 0.4, 0.02, p.canvas, 0.14, 0.4, 0.16));
  // Hip ammo pouch.
  parts.pelvis.add(box(0.16, 0.16, 0.1, p.canvas, 0.21, -0.06, 0.04));
  if (rpg) {
    // Spare PG-7V warheads strapped to the pack side: body tube + ogive cone.
    for (let i = 0; i < 2; i++) {
      const warhead = new THREE.Group();
      warhead.name = `sparePG7V_${i}`;
      warhead.position.set(-0.25, 0.28 + i * 0.14, -0.22);
      warhead.rotation.z = 0.12;
      warhead.add(cyl(0.045, 0.045, 0.26, p.olive, 0, 0, 0, 10));
      warhead.add(cone(0.045, 0.11, p.oliveDark, 0, 0.185, 0, 10));
      warhead.add(cyl(0.02, 0.02, 0.1, p.wire, 0, -0.18, 0, 6));
      parts.torso.add(warhead);
    }
    // Retaining straps across the warheads.
    parts.torso.add(box(0.02, 0.34, 0.12, p.dustyDark, -0.25, 0.35, -0.22));
  } else {
    // RPK gunner: drum mag pouch on the pack face.
    parts.torso.add(box(0.2, 0.2, 0.08, p.olive, 0, 0.28, -0.33));
  }
  // Simple olive skullcap.
  parts.helmetMesh.add(box(0.23, 0.07, 0.23, p.oliveDark, 0, 0.1, 0));
}

function dressSVestRusher(base: BaseSkeleton): void {
  const { parts, palette: p } = base;
  // Bulky strapped explosive vest.
  parts.torso.add(box(0.54, 0.5, 0.36, p.vestBlack, 0, 0.3, 0));
  // Explosive blocks: 2 rows x 3 columns on the front face.
  for (let row = 0; row < 2; row++) {
    for (let col = -1; col <= 1; col++) {
      parts.torso.add(
        box(0.13, 0.12, 0.06, p.blockTan, col * 0.155, 0.2 + row * 0.16, 0.21)
      );
    }
  }
  // Retention straps: horizontal + shoulder.
  parts.torso.add(box(0.55, 0.04, 0.37, p.black, 0, 0.28, 0));
  parts.torso.add(box(0.55, 0.04, 0.37, p.black, 0, 0.44, 0));
  parts.torso.add(box(0.07, 0.3, 0.02, p.black, -0.16, 0.52, 0.18));
  parts.torso.add(box(0.07, 0.3, 0.02, p.black, 0.16, 0.52, 0.18));
  // Detonator box + wires running down to the block rows.
  parts.torso.add(box(0.09, 0.07, 0.05, p.wire, 0.18, 0.5, 0.2));
  for (let i = 0; i < 3; i++) {
    const wire = cyl(0.006, 0.006, 0.26, p.wire, 0.14 - i * 0.09, 0.36, 0.235, 5);
    wire.rotation.z = 0.25 - i * 0.22;
    parts.torso.add(wire);
  }
  // Blinking red LED — animator/Lead toggles strobeLight.visible.
  const led = parts.strobeLight;
  led.position.set(0, 0.52, 0.21);
  led.scale.setScalar(1.7);
  led.visible = true;
  // Red/white check headwrap, red-dominant tail.
  addKeffiyeh(parts.helmetMesh, p, p.keffiyehRed);
}

function dressHvt(base: BaseSkeleton, isHvt: boolean): void {
  const { parts, palette: p } = base;
  // Long dark coat over torso and thighs.
  parts.torso.add(box(0.48, 0.6, 0.3, p.coat, 0, 0.28, 0));
  parts.pelvis.add(box(0.46, 0.5, 0.28, p.coat, 0, -0.3, 0));
  // Gold-trim collar, front buttons, cuffs.
  parts.torso.add(box(0.32, 0.035, 0.02, p.gold, 0, 0.565, 0.155));
  for (let i = 0; i < 3; i++) {
    parts.torso.add(box(0.03, 0.03, 0.02, p.gold, 0, 0.44 - i * 0.12, 0.16));
  }
  parts.lowerArmL.add(box(0.1, 0.035, 0.1, p.gold, 0, -0.26, 0));
  parts.lowerArmR.add(box(0.1, 0.035, 0.1, p.gold, 0, -0.26, 0));
  // Radio handset on the left chest with whip antenna.
  parts.torso.add(box(0.06, 0.12, 0.04, p.black, -0.17, 0.42, 0.17));
  parts.torso.add(cyl(0.005, 0.005, 0.14, p.black, -0.19, 0.55, 0.17, 5));
  // White shemagh with gold agal band.
  addKeffiyeh(parts.helmetMesh, p);
  parts.helmetMesh.add(box(0.26, 0.03, 0.26, p.gold, 0, 0.13, 0));
  if (isHvt) {
    // Gold shoulder boards mark the high-value target.
    parts.torso.add(box(0.12, 0.03, 0.12, p.gold, -0.24, 0.565, 0));
    parts.torso.add(box(0.12, 0.03, 0.12, p.gold, 0.24, 0.565, 0));
  }
}

function dressCounterSniper(base: BaseSkeleton): void {
  const { parts, palette: p } = base;
  const strips: THREE.MeshStandardMaterial[] = [p.ghillieA, p.ghillieB, p.ghillieC];
  // Dark ghillie base layer.
  parts.torso.add(box(0.48, 0.56, 0.3, p.ghillieC, 0, 0.29, 0));
  // Scrim strips: deterministic rows hanging off torso front/back and arms.
  for (let i = 0; i < 9; i++) {
    const x = -0.2 + i * 0.05;
    const matF = strips[i % 3];
    const matB = strips[(i + 1) % 3];
    const front = box(0.03, 0.17, 0.012, matF, x, 0.16, 0.165);
    front.rotation.z = (i % 2 === 0 ? 1 : -1) * 0.12;
    parts.torso.add(front);
    const back = box(0.03, 0.19, 0.012, matB, x, 0.18, -0.165);
    back.rotation.z = (i % 2 === 0 ? -1 : 1) * 0.1;
    parts.torso.add(back);
  }
  for (let i = 0; i < 4; i++) {
    const mat = strips[(i + 2) % 3];
    const stripL = box(0.025, 0.15, 0.012, mat, -0.03 + i * 0.02, -0.24, 0.06);
    stripL.rotation.z = 0.1 * (i - 1.5);
    parts.upperArmL.add(stripL);
    const stripR = box(0.025, 0.15, 0.012, strips[i % 3], 0.03 - i * 0.02, -0.24, 0.06);
    stripR.rotation.z = -0.1 * (i - 1.5);
    parts.upperArmR.add(stripR);
  }
  // Hood + face scrim.
  parts.helmetMesh.add(box(0.26, 0.1, 0.26, p.ghillieA, 0, 0.09, 0));
  parts.helmetMesh.add(box(0.26, 0.05, 0.05, p.ghillieB, 0, 0.03, 0.12));
  for (let i = 0; i < 5; i++) {
    const hoodStrip = box(0.028, 0.13, 0.012, strips[i % 3], -0.1 + i * 0.05, -0.02, -0.135);
    hoodStrip.rotation.z = (i % 2 === 0 ? 1 : -1) * 0.14;
    parts.helmetMesh.add(hoodStrip);
  }
  // Scope glint lens — bright disc near the optic line; Lead can pulse it on
  // sim lensGlintTicks.
  const glint = new THREE.Mesh(
    new THREE.CircleGeometry(0.028, 12),
    new THREE.MeshBasicMaterial({ color: 0xd8ecff, side: THREE.DoubleSide })
  );
  glint.name = 'scopeGlint';
  glint.position.set(0, 0.07, 0.28);
  parts.weaponMount.add(glint);
}

// ----------------------------------------------------------------------------
// Rig assembly — weapon attach/swap, muzzle flash, laser, anim state, dispose.
// ----------------------------------------------------------------------------

function assembleRig(base: BaseSkeleton, initialWeapon: WeaponId | null): UnitRig {
  const { root, body, parts } = base;

  const muzzleFlash = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.07),
    new THREE.MeshBasicMaterial({ color: 0xffb060, transparent: true, opacity: 0.95 })
  );
  muzzleFlash.name = 'muzzleFlash';
  muzzleFlash.visible = false;

  const laserMat = new THREE.LineBasicMaterial({
    color: 0xff3232,
    transparent: true,
    opacity: 0,
  });
  const laserGeo = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0, 0, 1),
  ]);
  const laserLine = new THREE.Line(laserGeo, laserMat);
  laserLine.name = 'laserLine';
  laserLine.visible = false;
  laserLine.frustumCulled = false;

  const animState = { phase: 0, recoil: 0, nvgFlip: 0 };
  let nvgMode: OpticMode = 'OFF';

  const rig: UnitRig = {
    root,
    body,
    parts,
    weapon: new THREE.Group(),
    muzzleFlash,
    laserLine,
    laserMat,
    isOperator: false,
    animState,
    setWeapon,
    setNvgMode,
    dispose,
  };

  function attachToMuzzle(muzzle: THREE.Object3D): void {
    muzzleFlash.removeFromParent();
    laserLine.removeFromParent();
    muzzle.add(muzzleFlash);
    muzzle.add(laserLine);
    parts.muzzlePoint = muzzle;
  }

  function mountWeaponVisual(weaponId: WeaponId): void {
    const visual = createWeaponVisual(weaponId);
    parts.weaponMount.add(visual.group);
    rig.weapon = visual.group;
    attachToMuzzle(visual.muzzlePoint);
  }

  function mountEmptyWeapon(): void {
    // Bound hostage / unarmed shape: empty group + muzzlePoint stub keeps the
    // UnitRig contract valid without a weapon visual.
    const empty = new THREE.Group();
    empty.name = 'weapon_empty';
    const stub = new THREE.Object3D();
    stub.name = 'muzzlePointStub';
    stub.position.set(0, 0, 0.25);
    empty.add(stub);
    parts.weaponMount.add(empty);
    rig.weapon = empty;
    attachToMuzzle(stub);
  }

  function setWeapon(weaponId: WeaponId): void {
    // Detach shared flash/laser before disposing the old weapon subtree.
    muzzleFlash.removeFromParent();
    laserLine.removeFromParent();
    if (rig.weapon.parent) rig.weapon.parent.remove(rig.weapon);
    disposeObject(rig.weapon);
    mountWeaponVisual(weaponId);
  }

  function setNvgMode(mode: OpticMode): void {
    // Insurgents have no NVG — store the mode for animator parity only.
    nvgMode = mode;
    animState.nvgFlip = nvgMode === 'OFF' ? 0 : 1;
  }

  function dispose(): void {
    muzzleFlash.removeFromParent();
    laserLine.removeFromParent();
    disposeObject(root);
    muzzleFlash.geometry.dispose();
    (muzzleFlash.material as THREE.Material).dispose();
    laserGeo.dispose();
    laserMat.dispose();
  }

  if (initialWeapon === null) {
    mountEmptyWeapon();
  } else {
    mountWeaponVisual(initialWeapon);
  }

  return rig;
}

// ----------------------------------------------------------------------------
// Public factory.
// ----------------------------------------------------------------------------

export const createInsurgentRig: InsurgentRigFactory = (
  archetype: EnemyArchetype,
  weaponId: WeaponId,
  isHvt?: boolean
): UnitRig => {
  const palette = makePalette();
  const base = buildBase(palette, palette.dusty, palette.dusty, palette.oliveDark);

  // Widened to string so the S-VEST_RUSHER variant (pending sim-type addition)
  // can be dressed without breaking the frozen EnemyArchetype union.
  const kind: string = archetype;
  switch (kind) {
    case 'SHOTGUN_RUSHER':
      dressShotgunRusher(base);
      break;
    case 'RPK_GUNNER':
      dressHeavy(base, false);
      break;
    case 'RPG_FLANKER':
      dressHeavy(base, true);
      break;
    case 'S-VEST_RUSHER':
      dressSVestRusher(base);
      break;
    case 'HVT':
      dressHvt(base, isHvt !== false);
      break;
    case 'COUNTER_SNIPER':
      dressCounterSniper(base);
      break;
    case 'RIFLEMAN':
    default:
      dressRifleman(base);
      break;
  }

  return assembleRig(base, weaponId);
};

// ----------------------------------------------------------------------------
// Bound hostage — kneeling silhouette, hands bound behind the back, unarmed.
// Extra export for HVT-capture / rescue scenes; archetype-independent.
// ----------------------------------------------------------------------------

export function createHostageRig(): UnitRig {
  const palette = makePalette();
  const base = buildBase(palette, palette.civilian, palette.civilian, palette.civPants);
  const { parts, palette: p } = base;

  // Civilian head: dark hair cap, no headwrap.
  parts.helmetMesh.add(box(0.21, 0.06, 0.21, p.hair, 0, 0.1, -0.01));

  // Kneeling pose: pelvis low, thighs forward horizontal, shins folded down.
  parts.pelvis.position.set(0, 0.5, 0);
  parts.upperLegL.rotation.x = -Math.PI / 2;
  parts.upperLegR.rotation.x = -Math.PI / 2;
  parts.lowerLegL.rotation.x = Math.PI / 2 - 0.12;
  parts.lowerLegR.rotation.x = Math.PI / 2 - 0.12;

  // Hunched torso, bowed head.
  parts.torso.rotation.x = 0.14;
  parts.head.rotation.x = 0.28;

  // Arms swept behind the back, forearms folded inward toward the wrists.
  parts.upperArmL.rotation.x = 0.55;
  parts.upperArmR.rotation.x = 0.55;
  parts.upperArmL.rotation.z = -0.22;
  parts.upperArmR.rotation.z = 0.22;
  parts.lowerArmL.rotation.x = 0.95;
  parts.lowerArmR.rotation.x = 0.95;

  // Rope binding at the wrists behind the lower back + ankle hobble.
  parts.torso.add(box(0.17, 0.055, 0.06, p.rope, 0, 0.06, -0.17));
  parts.torso.add(box(0.05, 0.09, 0.05, p.rope, 0, 0.06, -0.17));
  parts.pelvis.add(box(0.3, 0.05, 0.06, p.rope, 0, -0.42, -0.12));

  // Unarmed: empty weapon group with muzzlePoint stub (UnitRig shape valid).
  return assembleRig(base, null);
}

export default createInsurgentRig;

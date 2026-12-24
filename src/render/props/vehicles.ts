import * as THREE from 'three';
import type { FogOfWarAPI } from '../contracts';
import type { TextureRegistry } from '../textures/types';
import type { VehicleVisualAPI } from './types';

// ============================================================================
// CYCLE 4 VEHICLES — Technical pickup, parked civilian sedan, MH-60 Black Hawk
// All geometry is deterministic (no Math.random). All MeshStandardMaterials
// are registered with the FogOfWar material injector.
// ============================================================================

interface PlaceOpts {
  name?: string;
  rx?: number;
  ry?: number;
  rz?: number;
}

interface StdOpts {
  transparent?: boolean;
  opacity?: number;
  side?: THREE.Side;
  emissive?: number;
  emissiveIntensity?: number;
}

interface BasicOpts {
  transparent?: boolean;
  opacity?: number;
  side?: THREE.Side;
  blending?: THREE.Blending;
  depthWrite?: boolean;
}

const CHAR_COLOR = new THREE.Color(0x141210);

function makeStd(
  fow: FogOfWarAPI,
  color: number,
  roughness = 0.8,
  metalness = 0.1,
  opts: StdOpts = {}
): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color,
    roughness,
    metalness,
    transparent: opts.transparent ?? false,
    opacity: opts.opacity ?? 1,
    side: opts.side ?? THREE.FrontSide,
  });
  if (opts.emissive !== undefined) {
    mat.emissive = new THREE.Color(opts.emissive);
    mat.emissiveIntensity = opts.emissiveIntensity ?? 1;
  }
  mat.userData.baseColor = mat.color.clone();
  fow.injectIntoMaterial(mat);
  return mat;
}

function makeBasic(color: number, opts: BasicOpts = {}): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    color,
    transparent: opts.transparent ?? false,
    opacity: opts.opacity ?? 1,
    side: opts.side ?? THREE.FrontSide,
    blending: opts.blending ?? THREE.NormalBlending,
    depthWrite: opts.depthWrite ?? true,
  });
}

function addBox(
  parent: THREE.Object3D,
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  mat: THREE.Material,
  opts: PlaceOpts = {}
): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  mesh.position.set(x, y, z);
  if (opts.rx !== undefined || opts.ry !== undefined || opts.rz !== undefined) {
    mesh.rotation.set(opts.rx ?? 0, opts.ry ?? 0, opts.rz ?? 0);
  }
  if (opts.name) mesh.name = opts.name;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function addCyl(
  parent: THREE.Object3D,
  rTop: number,
  rBottom: number,
  height: number,
  segments: number,
  x: number,
  y: number,
  z: number,
  mat: THREE.Material,
  opts: PlaceOpts & { axis?: 'x' | 'y' | 'z' } = {}
): THREE.Mesh {
  const geo = new THREE.CylinderGeometry(rTop, rBottom, height, segments);
  if (opts.axis === 'x') geo.rotateZ(-Math.PI / 2);
  else if (opts.axis === 'z') geo.rotateX(Math.PI / 2);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(x, y, z);
  if (opts.rx !== undefined || opts.ry !== undefined || opts.rz !== undefined) {
    mesh.rotation.set(opts.rx ?? 0, opts.ry ?? 0, opts.rz ?? 0);
  }
  if (opts.name) mesh.name = opts.name;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

/** Wheel group with axis along local X; spin by rotating group.rotation.x. */
function addWheel(
  parent: THREE.Object3D,
  x: number,
  y: number,
  z: number,
  radius: number,
  width: number,
  tireMat: THREE.Material,
  rimMat: THREE.Material,
  name?: string
): THREE.Group {
  const wheel = new THREE.Group();
  wheel.position.set(x, y, z);
  if (name) wheel.name = name;

  const tireGeo = new THREE.CylinderGeometry(radius, radius, width, 18);
  tireGeo.rotateZ(Math.PI / 2);
  const tire = new THREE.Mesh(tireGeo, tireMat);
  tire.castShadow = true;
  tire.receiveShadow = true;
  wheel.add(tire);

  const rimGeo = new THREE.CylinderGeometry(radius * 0.56, radius * 0.56, width + 0.03, 12);
  rimGeo.rotateZ(Math.PI / 2);
  const rim = new THREE.Mesh(rimGeo, rimMat);
  rim.castShadow = true;
  wheel.add(rim);

  const hubGeo = new THREE.CylinderGeometry(radius * 0.24, radius * 0.24, width + 0.08, 10);
  hubGeo.rotateZ(Math.PI / 2);
  const hub = new THREE.Mesh(hubGeo, rimMat);
  wheel.add(hub);

  // Deterministic tread lugs so wheel spin reads clearly.
  for (let i = 0; i < 8; i++) {
    const angle = (i / 8) * Math.PI * 2;
    const lugGeo = new THREE.BoxGeometry(width * 0.92, radius * 0.12, radius * 0.3);
    const lug = new THREE.Mesh(lugGeo, tireMat);
    lug.position.set(0, Math.cos(angle) * radius * 0.96, Math.sin(angle) * radius * 0.96);
    lug.rotation.x = -angle;
    wheel.add(lug);
  }

  parent.add(wheel);
  return wheel;
}

// ----------------------------------------------------------------------------
// Technical (armored desert pickup)
// ----------------------------------------------------------------------------

interface TechnicalData {
  wheels: THREE.Group[];
  turret: THREE.Group | null;
  burnGlow: THREE.Mesh | null;
  materials: THREE.MeshStandardMaterial[];
  baseColors: THREE.Color[];
  burn: number;
  time: number;
  burning: boolean;
}

function createTechnicalImpl(_registry: TextureRegistry, fow: FogOfWarAPI): THREE.Group {
  const group = new THREE.Group();
  group.name = 'technical';

  const sand = makeStd(fow, 0x8b7b5c, 0.9, 0.06);
  const sandDark = makeStd(fow, 0x6c5f46, 0.93, 0.06);
  const steel = makeStd(fow, 0x4b4a43, 0.62, 0.55);
  const steelDark = makeStd(fow, 0x2e2e2b, 0.7, 0.5);
  const rust = makeStd(fow, 0x7a4a2a, 0.94, 0.2);
  const rubber = makeStd(fow, 0x18181a, 0.96, 0.0);
  const rim = makeStd(fow, 0x3a3935, 0.55, 0.6);
  const tint = makeStd(fow, 0x111a1f, 0.1, 0.22, {
    transparent: true,
    opacity: 0.72,
    side: THREE.DoubleSide,
  });
  const headMat = makeBasic(0xffdf9a);
  const burnMat = makeBasic(0xff7418, {
    transparent: true,
    opacity: 0.8,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

  const standardMats: THREE.MeshStandardMaterial[] = [
    sand,
    sandDark,
    steel,
    steelDark,
    rust,
    rubber,
    rim,
    tint,
  ];

  // Chassis / underbody
  addBox(group, 1.45, 0.2, 4.55, 0, 0.66, 0.05, steelDark);
  addBox(group, 0.42, 0.2, 1.15, 0.44, 0.64, -0.95, rust);
  addBox(group, 0.34, 0.18, 0.8, -0.46, 0.64, 1.35, rust);

  // Cab
  addBox(group, 1.78, 0.74, 1.62, 0, 1.06, 0.82, sand);
  addBox(group, 0.95, 0.34, 0.05, 0.2, 0.78, 1.64, rust);
  addBox(group, 1.64, 0.1, 1.36, 0, 1.89, 0.76, sandDark);
  addBox(group, 0.52, 0.025, 1.2, 0.26, 1.955, 0.76, rust);

  // Hood + front clip
  addBox(group, 1.68, 0.3, 0.95, 0, 1.02, 1.98, sandDark);
  addBox(group, 1.5, 0.055, 0.72, 0, 1.2, 2.0, sand);
  addBox(group, 1.1, 0.26, 0.08, 0, 1.0, 2.47, steelDark);
  addBox(group, 1.76, 0.16, 0.15, 0, 0.72, 2.5, steel);
  addBox(group, 0.24, 0.15, 0.06, 0.62, 1.06, 2.5, headMat, { name: 'headlightL' });
  addBox(group, 0.24, 0.15, 0.06, -0.62, 1.06, 2.5, headMat, { name: 'headlightR' });

  // Fenders
  for (const x of [-0.94, 0.94]) {
    addBox(group, 0.26, 0.1, 1.18, x, 0.87, 1.58, sandDark);
    addBox(group, 0.26, 0.1, 1.18, x, 0.87, -1.46, sandDark);
  }

  // Cab glazing
  addBox(group, 1.5, 0.62, 0.05, 0, 1.57, 1.5, tint, { rx: -0.46 });
  addBox(group, 0.05, 0.44, 1.05, 0.86, 1.56, 0.84, tint);
  addBox(group, 0.05, 0.44, 1.05, -0.86, 1.56, 0.84, tint);
  addBox(group, 1.25, 0.36, 0.05, 0, 1.6, 0.02, tint);

  // Pillars / door frames
  for (const x of [-0.82, 0.82]) {
    addBox(group, 0.08, 0.68, 0.08, x, 1.58, 1.47, sandDark, { rx: -0.46 });
    addBox(group, 0.08, 0.58, 0.09, x, 1.6, 0.28, sandDark);
    addBox(group, 0.08, 0.58, 0.09, x, 1.6, 1.2, sandDark);
  }

  // Welded armor plates on doors + side skirts
  for (const sign of [-1, 1]) {
    addBox(group, 0.07, 0.68, 1.08, sign * 0.92, 1.08, 0.78, steel);
    addBox(group, 0.045, 0.44, 0.62, sign * 0.965, 1.13, 0.84, steelDark);
    addBox(group, 0.06, 0.06, 0.7, sign * 0.98, 1.3, 0.84, rust);
    addBox(group, 0.06, 0.3, 2.4, sign * 0.93, 0.72, -0.1, steel);
  }

  // Bed
  addBox(group, 1.76, 0.18, 2.1, 0, 0.95, -1.2, sandDark);
  for (const sign of [-1, 1]) {
    addBox(group, 0.1, 0.56, 2.1, sign * 0.87, 1.27, -1.2, sand);
    addBox(group, 0.07, 0.68, 1.45, sign * 0.94, 1.3, -1.15, steel);
    addBox(group, 0.045, 0.14, 1.15, sign * 0.985, 1.62, -1.15, steelDark);
    addBox(group, 0.05, 0.04, 0.95, sign * 0.99, 0.98, -1.15, rust);
  }
  addBox(group, 1.74, 0.56, 0.1, 0, 1.27, -2.23, sand);
  addBox(group, 1.5, 0.5, 0.06, 0, 1.28, -2.3, steel);
  addBox(group, 1.0, 0.05, 0.05, 0, 1.56, -2.34, rust);

  // Spare wheel leaning in the bed
  const spare = addWheel(group, 0.46, 1.3, -1.72, 0.36, 0.22, rubber, rim, 'spareWheel');
  spare.rotation.y = Math.PI / 2;
  spare.rotation.z = 0.08;

  // Jerry can
  addBox(group, 0.3, 0.42, 0.16, -0.5, 1.26, -1.72, rust, { rz: 0.06 });
  addBox(group, 0.07, 0.05, 0.07, -0.5, 1.49, -1.72, steelDark);

  // Rollbar over the bed
  for (const sign of [-1, 1]) {
    addCyl(group, 0.05, 0.05, 1.26, 10, sign * 0.74, 1.65, 0.04, steelDark);
    addCyl(group, 0.05, 0.05, 1.45, 10, sign * 0.74, 1.66, -0.34, steelDark, {
      rx: 0.62,
    });
  }
  addCyl(group, 0.05, 0.05, 1.64, 10, 0, 2.28, 0.04, steelDark, { axis: 'x' });
  addCyl(group, 0.04, 0.04, 1.64, 10, 0, 1.92, -0.52, steelDark, { axis: 'x' });

  // Roof antenna
  addCyl(group, 0.015, 0.02, 0.95, 6, -0.5, 2.42, 0.2, steelDark);
  addCyl(group, 0.035, 0.035, 0.1, 8, -0.5, 1.96, 0.2, steelDark);

  // Bullbar
  for (const sign of [-1, 1]) {
    addCyl(group, 0.045, 0.045, 0.72, 8, sign * 0.55, 1.02, 2.6, steelDark);
    addBox(group, 0.06, 0.06, 0.24, sign * 0.55, 0.95, 2.51, steelDark);
  }
  addCyl(group, 0.045, 0.045, 1.32, 8, 0, 1.36, 2.6, steelDark, { axis: 'x' });
  addCyl(group, 0.045, 0.045, 1.32, 8, 0, 1.0, 2.6, steelDark, { axis: 'x' });
  addBox(group, 0.9, 0.3, 0.05, 0, 0.92, 2.63, steel);

  // Rugged off-road wheels
  const wheels: THREE.Group[] = [];
  wheels.push(addWheel(group, 0.96, 0.43, 1.58, 0.43, 0.32, rubber, rim, 'wheelFL'));
  wheels.push(addWheel(group, -0.96, 0.43, 1.58, 0.43, 0.32, rubber, rim, 'wheelFR'));
  wheels.push(addWheel(group, 0.96, 0.43, -1.46, 0.43, 0.32, rubber, rim, 'wheelRL'));
  wheels.push(addWheel(group, -0.96, 0.43, -1.46, 0.43, 0.32, rubber, rim, 'wheelRR'));

  // Rotating DShK bed turret
  const turret = new THREE.Group();
  turret.name = 'turret';
  turret.position.set(0, 1.04, -1.18);
  group.add(turret);

  addCyl(turret, 0.13, 0.18, 0.62, 12, 0, 0.31, 0, steelDark);
  addCyl(turret, 0.21, 0.21, 0.08, 12, 0, 0.65, 0, steel);
  for (const sign of [-1, 1]) {
    addBox(turret, 0.06, 0.36, 0.16, sign * 0.2, 0.86, 0, steel);
  }
  addBox(turret, 0.2, 0.22, 0.86, 0, 0.97, 0.08, steelDark);
  addBox(turret, 0.25, 0.05, 0.46, 0, 1.1, 0.0, steel);
  addCyl(turret, 0.075, 0.085, 0.42, 10, 0, 0.98, 0.44, steel, { axis: 'z' });
  addCyl(turret, 0.045, 0.06, 1.45, 10, 0, 0.98, 0.82, steelDark, { axis: 'z' });
  addCyl(turret, 0.085, 0.085, 0.16, 10, 0, 0.98, 1.56, steelDark, { axis: 'z' });
  addBox(turret, 0.22, 0.26, 0.3, 0.29, 0.88, -0.05, rust);
  addBox(turret, 0.72, 0.46, 0.05, 0, 0.98, 0.32, steel);
  addCyl(turret, 0.025, 0.025, 0.32, 8, -0.27, 1.0, -0.1, steelDark, { axis: 'z' });
  addBox(turret, 0.16, 0.08, 0.16, 0, 1.15, -0.18, steelDark);

  // Burn glow (hidden until burning)
  const burnGlow = new THREE.Mesh(new THREE.SphereGeometry(0.6, 10, 8), burnMat);
  burnGlow.name = 'burnGlow';
  burnGlow.position.set(0, 1.45, -0.25);
  burnGlow.visible = false;
  burnGlow.scale.setScalar(0.01);
  group.add(burnGlow);

  const data: TechnicalData = {
    wheels,
    turret,
    burnGlow,
    materials: standardMats,
    baseColors: standardMats.map((m) => m.color.clone()),
    burn: 0,
    time: 0,
    burning: false,
  };
  group.userData = data;
  group.userData.isBurning = false;

  return group;
}

function updateTechnicalImpl(
  group: THREE.Group,
  yaw: number,
  burning: boolean,
  dt: number
): void {
  const data = group.userData as unknown as TechnicalData;
  if (!data || !Array.isArray(data.materials)) return;

  const d = Number.isFinite(dt) && dt > 0 ? dt : 0;

  if (Number.isFinite(yaw)) group.rotation.y = yaw;
  group.userData.isBurning = burning;
  data.burning = burning;
  data.time += d;

  // Turret
  if (data.turret) {
    data.turret.visible = !burning;
    if (!burning) {
      data.turret.rotation.y += d * 0.38;
      if (data.turret.rotation.y > Math.PI * 2) data.turret.rotation.y -= Math.PI * 2;
    }
  }

  // Wheels spin while alive; settle on char
  if (data.wheels) {
    for (let i = 0; i < data.wheels.length; i++) {
      const wheel = data.wheels[i];
      if (burning) {
        wheel.rotation.z *= Math.max(0, 1 - d * 6);
      } else {
        wheel.rotation.x += d * 6.2;
        const wobble = Math.sin(data.time * 11.0 + i * 1.7) * 0.025;
        wheel.rotation.z = wobble;
        wheel.position.y = 0.43 + Math.abs(wobble) * 0.5;
      }
    }
  }

  // Char blend
  const target = burning ? 1 : 0;
  if (data.burn < target) data.burn = Math.min(target, data.burn + d * 1.6);
  else if (data.burn > target) data.burn = Math.max(target, data.burn - d * 3.0);

  for (let i = 0; i < data.materials.length; i++) {
    const mat = data.materials[i];
    const base = data.baseColors[i] ?? mat.userData.baseColor;
    if (base instanceof THREE.Color) {
      mat.color.copy(base).lerp(CHAR_COLOR, data.burn);
    }
  }

  // Flicker burn glow
  if (data.burnGlow) {
    data.burnGlow.visible = burning;
    const glowMat = data.burnGlow.material as THREE.MeshBasicMaterial;
    if (burning) {
      const t = data.time;
      const scale = 0.9 + 0.2 * Math.sin(t * 23.0) + 0.12 * Math.sin(t * 37.0 + 0.7);
      const opacity = 0.68 + 0.22 * Math.sin(t * 19.0) + 0.1 * Math.sin(t * 31.7 + 1.1);
      data.burnGlow.scale.setScalar(Math.max(0.25, scale));
      glowMat.opacity = Math.max(0.15, Math.min(0.95, opacity));
      data.burnGlow.rotation.y += d * 1.4;
    } else {
      data.burnGlow.scale.setScalar(0.01);
    }
  }
}

// ----------------------------------------------------------------------------
// Parked civilian sedan
// ----------------------------------------------------------------------------

function createParkedSedanImpl(_registry: TextureRegistry, fow: FogOfWarAPI): THREE.Group {
  const group = new THREE.Group();
  group.name = 'parkedSedan';

  const paint = makeStd(fow, 0xb8a780, 0.6, 0.32);
  const paintDark = makeStd(fow, 0x8c7d61, 0.68, 0.28);
  const chrome = makeStd(fow, 0x8b8d8a, 0.35, 0.85);
  const dark = makeStd(fow, 0x24231f, 0.82, 0.22);
  const rust = makeStd(fow, 0x7c4a2a, 0.94, 0.18);
  const rubber = makeStd(fow, 0x18181a, 0.96, 0.0);
  const rim = makeStd(fow, 0x4a4a45, 0.5, 0.65);
  const glassMat = makeStd(fow, 0x0f171b, 0.08, 0.15, {
    transparent: true,
    opacity: 0.68,
    side: THREE.DoubleSide,
  });
  const hazardAmber = makeBasic(0xff9a22);
  const hazardRed = makeBasic(0xff2f1a);
  const headMat = makeBasic(0xfff0c4);
  const tailMat = makeBasic(0xc81f16);

  // Lower body
  addBox(group, 1.74, 0.5, 4.12, 0, 0.62, 0, paint);
  addBox(group, 1.76, 0.08, 3.96, 0, 0.44, 0, dark);
  addBox(group, 0.05, 0.2, 1.5, 0.875, 0.52, -0.45, rust);
  addBox(group, 0.05, 0.14, 0.9, -0.875, 0.56, 0.7, rust);

  // Hood, trunk, cabin
  addBox(group, 1.62, 0.14, 1.18, 0, 0.94, 1.42, paint);
  addBox(group, 1.6, 0.14, 1.0, 0, 0.94, -1.55, paint);
  addBox(group, 1.56, 0.6, 1.95, 0, 1.24, -0.05, paint);
  addBox(group, 1.48, 0.07, 1.66, 0, 1.56, -0.08, paintDark);
  addBox(group, 0.9, 0.02, 0.55, 0.18, 1.015, 1.62, rust);

  // Front fascia
  addBox(group, 1.72, 0.28, 0.12, 0, 0.72, 2.03, paintDark);
  addBox(group, 0.8, 0.16, 0.05, 0, 0.68, 2.1, dark);
  addBox(group, 0.26, 0.14, 0.05, 0.6, 0.72, 2.1, headMat, { name: 'headlightL' });
  addBox(group, 0.26, 0.14, 0.05, -0.6, 0.72, 2.1, headMat, { name: 'headlightR' });
  addBox(group, 1.78, 0.14, 0.16, 0, 0.48, 2.1, chrome, { name: 'bumperFront' });
  addBox(group, 1.78, 0.14, 0.16, 0, 0.48, -2.1, chrome, { name: 'bumperRear' });
  addBox(group, 0.38, 0.12, 0.03, 0, 0.6, -2.13, dark);
  addBox(group, 0.18, 0.1, 0.05, 0.62, 0.78, -2.05, tailMat, { name: 'taillightL' });
  addBox(group, 0.18, 0.1, 0.05, -0.62, 0.78, -2.05, tailMat, { name: 'taillightR' });

  // Hazard lights (small basic meshes)
  addBox(group, 0.16, 0.1, 0.06, 0.66, 0.58, 2.14, hazardAmber, { name: 'hazardL' });
  addBox(group, 0.16, 0.1, 0.06, -0.66, 0.58, 2.14, hazardRed, { name: 'hazardR' });

  // Glass panes — shatterable, named glass0..glass3
  const glass0 = addBox(group, 1.42, 0.64, 0.05, 0, 1.27, 0.97, glassMat, {
    name: 'glass0',
    rx: -0.52,
  });
  glass0.castShadow = false;
  const glass1 = addBox(group, 1.36, 0.58, 0.05, 0, 1.26, -1.05, glassMat, {
    name: 'glass1',
    rx: 0.58,
  });
  glass1.castShadow = false;
  const glass2 = addBox(group, 0.05, 0.42, 1.42, 0.795, 1.32, -0.08, glassMat, {
    name: 'glass2',
  });
  glass2.castShadow = false;
  const glass3 = addBox(group, 0.05, 0.42, 1.42, -0.795, 1.32, -0.08, glassMat, {
    name: 'glass3',
  });
  glass3.castShadow = false;

  // Window pillars, mirrors
  for (const sign of [-1, 1]) {
    addBox(group, 0.07, 0.5, 0.09, sign * 0.8, 1.31, -0.05, paintDark);
    addBox(group, 0.16, 0.09, 0.08, sign * 0.93, 1.12, 0.78, paintDark);
    addBox(group, 0.08, 0.08, 0.32, sign * 0.86, 1.33, 0.55, chrome);
  }

  // Fenders, exhaust
  for (const x of [-0.86, 0.86]) {
    addBox(group, 0.14, 0.1, 0.96, x, 0.82, 1.32, paintDark);
    addBox(group, 0.14, 0.1, 0.96, x, 0.82, -1.34, paintDark);
  }
  addCyl(group, 0.04, 0.04, 0.32, 8, -0.62, 0.38, -2.16, dark, { axis: 'z' });

  // Wheels
  const wheels: THREE.Group[] = [];
  wheels.push(addWheel(group, 0.86, 0.34, 1.32, 0.34, 0.24, rubber, rim, 'wheelFL'));
  wheels.push(addWheel(group, -0.86, 0.34, 1.32, 0.34, 0.24, rubber, rim, 'wheelFR'));
  wheels.push(addWheel(group, 0.86, 0.34, -1.34, 0.34, 0.24, rubber, rim, 'wheelRL'));
  wheels.push(addWheel(group, -0.86, 0.34, -1.34, 0.34, 0.24, rubber, rim, 'wheelRR'));

  // Hidden charred wreck version (Lead can toggle wreck.visible)
  const wreck = new THREE.Group();
  wreck.name = 'wreck';
  wreck.visible = false;
  const char = makeStd(fow, 0x1c1a17, 0.96, 0.22);
  const charRust = makeStd(fow, 0x4a2f1f, 0.95, 0.18);
  const charMetal = makeStd(fow, 0x2a2825, 0.85, 0.4);

  addBox(wreck, 1.72, 0.46, 4.0, 0, 0.56, 0, char, { rz: 0.02 });
  addBox(wreck, 1.6, 0.13, 1.1, 0, 0.9, 1.4, char, { rx: 0.16 });
  addBox(wreck, 1.58, 0.13, 0.94, 0, 0.92, -1.54, char, { rx: -0.1 });
  addBox(wreck, 1.52, 0.54, 1.86, 0, 1.18, -0.05, char, { rz: -0.035 });
  addBox(wreck, 1.4, 0.06, 1.5, 0, 1.48, -0.08, charRust, { rz: 0.04 });
  addBox(wreck, 0.7, 0.04, 0.6, 0.24, 1.06, 0.85, charRust, { rx: 0.2, rz: 0.1 });
  addBox(wreck, 1.74, 0.13, 0.15, 0, 0.46, 2.04, charMetal, { rz: 0.04 });
  addBox(wreck, 1.74, 0.13, 0.15, 0, 0.46, -2.04, charMetal, { rz: -0.05 });
  addBox(wreck, 0.24, 0.12, 0.05, 0.6, 0.7, 2.06, charMetal);
  addBox(wreck, 0.24, 0.12, 0.05, -0.6, 0.7, 2.06, charMetal);
  // Burnt wheel stubs
  addBox(wreck, 0.28, 0.58, 0.58, 0.84, 0.34, 1.32, charMetal);
  addBox(wreck, 0.28, 0.58, 0.58, -0.84, 0.34, 1.32, charMetal);
  addBox(wreck, 0.28, 0.58, 0.58, 0.84, 0.34, -1.34, charMetal);
  addBox(wreck, 0.28, 0.58, 0.58, -0.84, 0.34, -1.34, charMetal);
  group.add(wreck);

  group.userData = {
    glassMeshes: [glass0, glass1, glass2, glass3],
    glassMaterial: glassMat,
    bodyMaterials: [paint, paintDark],
    wreck,
    wheels,
  };

  return group;
}

// ----------------------------------------------------------------------------
// MH-60 Black Hawk
// ----------------------------------------------------------------------------

interface BlackHawkSpin {
  main: THREE.Group | null;
  tail: THREE.Group | null;
  mainAngle: number;
  tailAngle: number;
  time: number;
  rotorSpeed: number;
}

interface BlackHawkData {
  mainRotor: THREE.Group | null;
  tailRotor: THREE.Group | null;
  spin: BlackHawkSpin;
  time: number;
}

function addMainBlade(
  parent: THREE.Object3D,
  mat: THREE.Material,
  index: number,
  radius: number
): THREE.Mesh {
  const geo = new THREE.BoxGeometry(0.28, 0.045, radius);
  geo.translate(0, 0, radius * 0.5 + 0.2);
  const blade = new THREE.Mesh(geo, mat);
  blade.rotation.y = (index / 4) * Math.PI * 2 + 0.35;
  blade.position.y = 0.03;
  blade.castShadow = true;
  parent.add(blade);
  return blade;
}

function addTailBlade(
  parent: THREE.Object3D,
  mat: THREE.Material,
  index: number,
  length: number
): THREE.Mesh {
  const geo = new THREE.BoxGeometry(0.035, length, 0.14);
  geo.translate(0, length * 0.5 + 0.07, 0);
  const blade = new THREE.Mesh(geo, mat);
  blade.rotation.x = (index / 4) * Math.PI * 2;
  parent.add(blade);
  return blade;
}

function createBlackHawkImpl(_registry: TextureRegistry, fow: FogOfWarAPI): THREE.Group {
  const group = new THREE.Group();
  group.name = 'blackHawk';

  const olive = makeStd(fow, 0x3f4a2c, 0.78, 0.28);
  const oliveDark = makeStd(fow, 0x2d3520, 0.82, 0.3);
  const oliveLight = makeStd(fow, 0x4d5a36, 0.75, 0.25);
  const dark = makeStd(fow, 0x1c1e19, 0.72, 0.45);
  const metal = makeStd(fow, 0x565a55, 0.42, 0.78);
  const bladeMat = makeStd(fow, 0x23251f, 0.65, 0.45);
  const glassMat = makeStd(fow, 0x121c20, 0.08, 0.25, {
    transparent: true,
    opacity: 0.65,
    side: THREE.DoubleSide,
  });
  const navRed = makeBasic(0xff2418);
  const navGreen = makeBasic(0x2cff5a);
  const rotorBlurMat = makeBasic(0x1a1c18, {
    transparent: true,
    opacity: 0.18,
    side: THREE.DoubleSide,
    depthWrite: false,
  });

  // Fuselage
  addBox(group, 1.9, 1.5, 3.7, 0, 2.15, 0.55, olive);
  addBox(group, 1.62, 0.52, 3.3, 0, 1.42, 0.45, oliveDark);
  addBox(group, 1.56, 0.95, 1.0, 0, 1.88, 2.55, olive);
  addBox(group, 1.3, 0.46, 0.82, 0, 1.45, 2.5, oliveDark);
  addBox(group, 1.0, 0.2, 0.9, 0, 1.25, 2.5, oliveDark);

  // Engine cowling + exhausts
  addBox(group, 1.66, 0.55, 2.2, 0, 3.05, 0.35, oliveLight);
  addBox(group, 1.5, 0.4, 0.7, 0, 3.0, 1.36, oliveDark, { rx: 0.36 });
  addBox(group, 1.2, 0.24, 1.1, 0, 3.38, 0.25, olive);
  for (const sign of [-1, 1]) {
    addCyl(group, 0.14, 0.17, 0.55, 10, sign * 0.84, 2.95, -0.32, dark, {
      axis: 'z',
      ry: sign * -0.22,
    });
  }

  // Cockpit glazing + frames
  const cockpitGlass = addBox(group, 1.55, 0.86, 0.07, 0, 2.55, 2.02, glassMat, {
    name: 'cockpitGlass',
    rx: -0.52,
  });
  cockpitGlass.castShadow = false;
  const sideGlassL = addBox(group, 0.06, 0.56, 0.95, 0.935, 2.5, 1.55, glassMat, {
    name: 'cockpitGlassL',
  });
  sideGlassL.castShadow = false;
  const sideGlassR = addBox(group, 0.06, 0.56, 0.95, -0.935, 2.5, 1.55, glassMat, {
    name: 'cockpitGlassR',
  });
  sideGlassR.castShadow = false;
  addBox(group, 1.64, 0.09, 0.1, 0, 2.94, 1.82, oliveDark);
  for (const sign of [-1, 1]) {
    addBox(group, 0.09, 0.9, 0.09, sign * 0.8, 2.55, 2.02, oliveDark, { rx: -0.52 });
    addBox(group, 0.09, 0.66, 0.1, sign * 0.94, 2.5, 1.05, oliveDark);
  }

  // Open side door (right side of aircraft when facing +Z is -X)
  addBox(group, 0.06, 1.08, 0.95, -0.962, 2.1, 0.42, dark, { name: 'doorway' });
  addBox(group, 0.1, 1.2, 0.1, -0.95, 2.1, 0.94, oliveDark);
  addBox(group, 0.1, 1.2, 0.1, -0.95, 2.1, -0.1, oliveDark);
  addBox(group, 0.1, 0.1, 1.04, -0.95, 2.68, 0.42, oliveDark);
  addBox(group, 0.1, 0.1, 1.04, -0.95, 1.52, 0.42, oliveDark);
  const doorPanel = addBox(group, 0.075, 1.16, 1.0, -1.13, 2.08, -0.32, olive, {
    name: 'sideDoor',
    ry: 0.2,
    rz: 0.05,
  });
  doorPanel.castShadow = true;
  addBox(group, 0.045, 0.38, 0.74, -1.17, 2.4, -0.32, glassMat, { ry: 0.2 });
  addBox(group, 0.08, 0.08, 0.22, -1.18, 2.02, 0.02, metal, { ry: 0.2 });
  // Cargo cabin interior hint
  addBox(group, 0.05, 0.9, 0.8, -0.6, 2.05, 0.42, oliveDark);
  // Left side cabin window
  const leftCabinGlass = addBox(group, 0.05, 0.36, 0.74, 0.955, 2.5, 0.42, glassMat, {
    name: 'cabinGlassL',
  });
  leftCabinGlass.castShadow = false;

  // Tail boom + fins
  addBox(group, 0.62, 0.62, 3.7, 0, 2.28, -3.4, olive);
  addBox(group, 0.42, 0.38, 2.2, 0, 2.14, -4.1, oliveDark);
  addBox(group, 0.16, 1.15, 0.74, 0, 2.98, -5.18, olive, { rx: -0.2 });
  addBox(group, 1.7, 0.07, 0.55, 0, 2.3, -4.95, oliveDark);
  addBox(group, 0.3, 0.36, 1.3, 0, 2.68, -4.55, oliveLight);

  // Tail rotor
  const tailRotor = new THREE.Group();
  tailRotor.name = 'tailRotor';
  tailRotor.position.set(-0.27, 3.0, -5.5);
  group.add(tailRotor);
  addCyl(tailRotor, 0.085, 0.085, 0.2, 10, 0, 0, 0, metal, { axis: 'x' });
  for (let i = 0; i < 4; i++) {
    addTailBlade(tailRotor, bladeMat, i, 0.92);
  }

  // Main rotor mast + spinning rotor head / blur disc
  addCyl(group, 0.17, 0.21, 0.5, 12, 0, 3.32, 0.55, metal);
  addCyl(group, 0.26, 0.26, 0.13, 12, 0, 3.58, 0.55, oliveDark);

  const mainRotor = new THREE.Group();
  mainRotor.name = 'mainRotor';
  mainRotor.position.set(0, 3.78, 0.55);
  group.add(mainRotor);
  addCyl(mainRotor, 0.27, 0.27, 0.18, 12, 0, 0, 0, metal);
  for (let i = 0; i < 4; i++) {
    addMainBlade(mainRotor, bladeMat, i, 3.3);
  }
  const blurDiscGeo = new THREE.CircleGeometry(3.3, 40);
  blurDiscGeo.rotateX(-Math.PI / 2);
  const blurDisc = new THREE.Mesh(blurDiscGeo, rotorBlurMat);
  blurDisc.name = 'rotorBlur';
  blurDisc.position.y = -0.01;
  blurDisc.renderOrder = 1;
  mainRotor.add(blurDisc);

  // Landing skids
  for (const sign of [-1, 1]) {
    addCyl(group, 0.075, 0.075, 3.1, 10, sign * 0.98, 0.32, 0.55, dark, { axis: 'z' });
    addCyl(group, 0.075, 0.075, 0.45, 10, sign * 0.98, 0.43, 2.24, dark, {
      axis: 'z',
      rx: -0.55,
    });
    addCyl(group, 0.05, 0.05, 1.2, 8, sign * 0.9, 0.88, 1.55, dark, {
      rz: sign * 0.1,
    });
    addCyl(group, 0.05, 0.05, 1.2, 8, sign * 0.9, 0.88, -0.45, dark, {
      rz: sign * 0.1,
    });
  }
  addCyl(group, 0.05, 0.05, 1.96, 8, 0, 0.34, 1.55, dark, { axis: 'x' });
  addCyl(group, 0.05, 0.05, 1.96, 8, 0, 0.34, -0.45, dark, { axis: 'x' });

  // Rescue hoist on the left side
  const hoist = new THREE.Group();
  hoist.name = 'rescueHoist';
  group.add(hoist);
  addBox(hoist, 0.24, 0.24, 0.32, 0.99, 3.05, 0.92, oliveDark);
  addCyl(hoist, 0.06, 0.06, 0.86, 8, 1.24, 3.08, 0.92, metal, { axis: 'x' });
  addCyl(hoist, 0.12, 0.12, 0.22, 10, 1.62, 3.0, 0.92, dark, { axis: 'z' });
  addCyl(hoist, 0.018, 0.018, 1.34, 6, 1.62, 2.3, 0.92, dark);
  addBox(hoist, 0.09, 0.17, 0.09, 1.62, 1.57, 0.92, metal);
  addBox(hoist, 0.14, 0.05, 0.14, 1.62, 1.47, 0.92, dark);

  // Nav lights
  addBox(group, 0.07, 0.09, 0.18, 0.97, 2.32, 0.75, navRed, { name: 'navRed' });
  addBox(group, 0.07, 0.09, 0.18, -0.97, 2.72, -0.72, navGreen, { name: 'navGreen' });

  // Antenna + pitot
  addCyl(group, 0.012, 0.018, 0.7, 6, 0.45, 3.55, -0.6, dark);
  addCyl(group, 0.012, 0.012, 0.5, 6, 0.6, 1.78, 3.05, metal, { axis: 'z' });

  const spin: BlackHawkSpin = {
    main: mainRotor,
    tail: tailRotor,
    mainAngle: 0,
    tailAngle: 0,
    time: 0,
    rotorSpeed: 0,
  };
  const data: BlackHawkData = {
    mainRotor,
    tailRotor,
    spin,
    time: 0,
  };
  group.userData = data;
  group.userData.spin = spin;

  return group;
}

function updateBlackHawkImpl(
  group: THREE.Group,
  x: number,
  y: number,
  z: number,
  rotorSpeed: number,
  dt: number
): void {
  const data = group.userData as unknown as BlackHawkData;
  if (!data || !data.spin) return;

  const spin = data.spin;
  const d = Number.isFinite(dt) && dt > 0 ? dt : 0;
  const speed = Number.isFinite(rotorSpeed) ? rotorSpeed : 0;

  spin.mainAngle += speed * d;
  spin.tailAngle += speed * d * 3.2;
  spin.time += d;
  spin.rotorSpeed = speed;
  data.time = spin.time;

  if (data.mainRotor) data.mainRotor.rotation.y = spin.mainAngle;
  if (data.tailRotor) data.tailRotor.rotation.x = spin.tailAngle;

  const hover = Math.min(1, Math.abs(speed) / 12);
  const bob =
    Math.sin(spin.time * 2.2) * 0.11 * hover + Math.sin(spin.time * 3.7 + 0.6) * 0.035 * hover;

  group.position.set(x, y + bob, z);

  // Keep userData.spin stable as an object reference
  group.userData.spin = spin;
}

// ----------------------------------------------------------------------------
// Public API
// ----------------------------------------------------------------------------

function disposeImpl(group: THREE.Group): void {
  group.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if ((mesh as unknown as { isMesh?: boolean }).isMesh) {
      if (mesh.geometry) mesh.geometry.dispose();
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const mat of mats) {
        if (mat) mat.dispose();
      }
    }
  });
  group.clear();
}

const vehicleVisual: VehicleVisualAPI = {
  createTechnical: createTechnicalImpl,
  createParkedSedan: createParkedSedanImpl,
  createBlackHawk: createBlackHawkImpl,
  updateTechnical: updateTechnicalImpl,
  updateBlackHawk: updateBlackHawkImpl,
  dispose: disposeImpl,
};

export function createVehicleVisual(registry: TextureRegistry, fow: FogOfWarAPI): VehicleVisualAPI {
  // Bind registry/fow for any future extension while keeping the frozen API shape.
  void registry;
  void fow;
  return vehicleVisual;
}

export function createTechnical(registry: TextureRegistry, fow: FogOfWarAPI): THREE.Group {
  return createTechnicalImpl(registry, fow);
}

export function createParkedSedan(registry: TextureRegistry, fow: FogOfWarAPI): THREE.Group {
  return createParkedSedanImpl(registry, fow);
}

export function createBlackHawk(registry: TextureRegistry, fow: FogOfWarAPI): THREE.Group {
  return createBlackHawkImpl(registry, fow);
}

export function updateTechnical(
  group: THREE.Group,
  yaw: number,
  burning: boolean,
  dt: number
): void {
  updateTechnicalImpl(group, yaw, burning, dt);
}

export function updateBlackHawk(
  group: THREE.Group,
  x: number,
  y: number,
  z: number,
  rotorSpeed: number,
  dt: number
): void {
  updateBlackHawkImpl(group, x, y, z, rotorSpeed, dt);
}

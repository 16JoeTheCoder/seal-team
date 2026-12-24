import * as THREE from 'three';
import { ROOF_HEIGHT, TILE_SIZE } from '../../sim/config';
import type { FogOfWarAPI } from '../contracts';
import type { PBRMaterialSet, TextureRegistry } from '../textures/types';
import type { RooftopInteractableFactoryAPI } from './types';

// ============================================================================
// CYCLE 4 — ROOFTOP & INTERACTABLE PROPS
// Deterministic, self-contained builders. Every MeshStandardMaterial is
// registered with FogOfWar via fow.injectIntoMaterial().
// ============================================================================

const UP = new THREE.Vector3(0, 1, 0);

function std(
  fow: FogOfWarAPI,
  params: THREE.MeshStandardMaterialParameters
): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial(params);
  fow.injectIntoMaterial(mat);
  return mat;
}

function pbr(
  fow: FogOfWarAPI,
  set: PBRMaterialSet,
  color: number,
  metalness: number,
  roughness: number
): THREE.MeshStandardMaterial {
  return std(fow, {
    color,
    map: set.map,
    normalMap: set.normalMap,
    roughnessMap: set.roughnessMap,
    metalness,
    roughness,
  });
}

function basic(
  params: THREE.MeshBasicMaterialParameters
): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial(params);
}

function addBox(
  parent: THREE.Object3D,
  material: THREE.Material,
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  cast = true,
  receive = true
): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  mesh.position.set(x, y, z);
  mesh.castShadow = cast;
  mesh.receiveShadow = receive;
  parent.add(mesh);
  return mesh;
}

function addCyl(
  parent: THREE.Object3D,
  material: THREE.Material,
  radiusTop: number,
  radiusBottom: number,
  height: number,
  segments: number,
  x: number,
  y: number,
  z: number,
  cast = true,
  receive = true
): THREE.Mesh {
  const geo = new THREE.CylinderGeometry(
    radiusTop,
    radiusBottom,
    height,
    segments
  );
  const mesh = new THREE.Mesh(geo, material);
  mesh.position.set(x, y, z);
  mesh.castShadow = cast;
  mesh.receiveShadow = receive;
  parent.add(mesh);
  return mesh;
}

function addStrut(
  parent: THREE.Object3D,
  material: THREE.Material,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  radius: number,
  segments = 6
): THREE.Mesh {
  const a = new THREE.Vector3(ax, ay, az);
  const b = new THREE.Vector3(bx, by, bz);
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length();
  const mesh = new THREE.Mesh(
    new THREE.CylinderGeometry(radius, radius, len, segments),
    material
  );
  mesh.position.copy(a).addScaledVector(dir, 0.5);
  mesh.quaternion.setFromUnitVectors(UP, dir.normalize());
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function addTorus(
  parent: THREE.Object3D,
  material: THREE.Material,
  radius: number,
  tube: number,
  radialSegments: number,
  tubularSegments: number,
  x: number,
  y: number,
  z: number,
  cast = true,
  receive = true
): THREE.Mesh {
  const mesh = new THREE.Mesh(
    new THREE.TorusGeometry(radius, tube, radialSegments, tubularSegments),
    material
  );
  mesh.position.set(x, y, z);
  mesh.castShadow = cast;
  mesh.receiveShadow = receive;
  parent.add(mesh);
  return mesh;
}

// ============================================================================
// 1. ROOFTOP A/C CONDENSER
// ============================================================================

export function createRooftopAC(
  _registry: TextureRegistry,
  fow: FogOfWarAPI
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'rooftopAC';

  const bodyMat = std(fow, { color: 0x9aa1a3, roughness: 0.62, metalness: 0.55 });
  const darkMat = std(fow, { color: 0x2a2e32, roughness: 0.72, metalness: 0.5 });
  const bladeMat = std(fow, { color: 0x4c5358, roughness: 0.5, metalness: 0.65 });
  const pipeMat = std(fow, { color: 0x7c7258, roughness: 0.55, metalness: 0.6 });
  const rustMat = std(fow, { color: 0x8a4b2a, roughness: 0.95, metalness: 0.15 });

  // Feet
  const footPositions: ReadonlyArray<[number, number]> = [
    [-0.55, -0.36],
    [0.55, -0.36],
    [-0.55, 0.36],
    [0.55, 0.36],
  ];
  for (const [fx, fz] of footPositions) {
    addBox(group, darkMat, 0.16, 0.12, 0.16, fx, 0.06, fz);
  }

  // Condenser cabinet
  addBox(group, bodyMat, 1.4, 0.85, 0.95, 0, 0.545, 0);
  addBox(group, darkMat, 1.46, 0.08, 1.0, 0, 0.99, 0);

  // Front louver slats (facing +Z)
  for (let i = 0; i < 6; i++) {
    addBox(group, darkMat, 1.14, 0.04, 0.05, 0, 0.2 + i * 0.13, 0.487);
  }
  addBox(group, darkMat, 0.05, 0.72, 0.06, -0.62, 0.53, 0.487);
  addBox(group, darkMat, 0.05, 0.72, 0.06, 0.62, 0.53, 0.487);

  // Top fan shroud ring + dark well
  const fanRing = addTorus(group, darkMat, 0.36, 0.055, 8, 24, 0, 1.045, 0);
  fanRing.rotation.x = Math.PI / 2;
  addCyl(group, darkMat, 0.33, 0.33, 0.03, 24, 0, 1.042, 0);

  // Spinning fan blades group, named 'fan' so Scene Lead can rotate it
  const fan = new THREE.Group();
  fan.name = 'fan';
  fan.position.set(0, 1.068, 0);
  fan.userData.spinAxis = 'y';
  fan.userData.spinSpeed = 13.0;
  addCyl(fan, darkMat, 0.075, 0.075, 0.07, 12, 0, 0, 0);
  for (let i = 0; i < 4; i++) {
    const pivot = new THREE.Group();
    pivot.rotation.y = i * (Math.PI / 2) + 0.35;
    const blade = addBox(fan, bladeMat, 0.29, 0.024, 0.105, 0, 0, 0);
    blade.position.set(0.205, 0, 0);
    blade.rotation.x = 0.42;
    pivot.add(blade);
    fan.add(pivot);
  }
  group.add(fan);

  // Top grille slats over the fan housing
  for (let i = 0; i < 7; i++) {
    addBox(group, darkMat, 0.86, 0.022, 0.028, 0, 1.112, -0.33 + i * 0.11);
  }
  addBox(group, darkMat, 0.05, 0.026, 0.82, -0.42, 1.112, 0);
  addBox(group, darkMat, 0.05, 0.026, 0.82, 0.42, 1.112, 0);

  // Side refrigerant pipes (+X side)
  addCyl(group, pipeMat, 0.034, 0.034, 0.62, 8, 0.745, 0.4, -0.2);
  addCyl(group, pipeMat, 0.034, 0.034, 0.62, 8, 0.745, 0.4, 0.18);
  const elbowA = addCyl(group, pipeMat, 0.034, 0.034, 0.16, 8, 0.715, 0.71, -0.2);
  elbowA.rotation.z = Math.PI / 2;
  const elbowB = addCyl(group, pipeMat, 0.034, 0.034, 0.16, 8, 0.715, 0.71, 0.18);
  elbowB.rotation.z = Math.PI / 2;
  addBox(group, darkMat, 0.08, 0.12, 0.1, 0.725, 0.18, -0.01);

  // Rust / weathering patches
  addBox(group, rustMat, 0.34, 0.2, 0.014, -0.36, 0.24, 0.483);
  addBox(group, rustMat, 0.014, 0.24, 0.28, -0.707, 0.3, -0.18);
  addBox(group, rustMat, 0.014, 0.18, 0.34, 0.707, 0.72, 0.2);
  addBox(group, rustMat, 0.38, 0.014, 0.2, 0.22, 1.036, 0.3);
  addBox(group, rustMat, 0.24, 0.014, 0.18, -0.4, 1.036, -0.3);
  addBox(group, rustMat, 0.12, 0.04, 0.06, -0.5, 0.9, 0.49);

  group.userData.kind = 'rooftopAC';
  group.userData.fan = fan;
  return group;
}

// ============================================================================
// 2. SATELLITE DISH
// ============================================================================

export function createSatelliteDish(
  _registry: TextureRegistry,
  fow: FogOfWarAPI
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'satelliteDish';

  const steelMat = std(fow, { color: 0x8b9296, roughness: 0.45, metalness: 0.72 });
  const darkMat = std(fow, { color: 0x2c3034, roughness: 0.7, metalness: 0.5 });
  const dishMat = std(fow, {
    color: 0xb9bec0,
    roughness: 0.55,
    metalness: 0.45,
    side: THREE.DoubleSide,
  });
  const rustMat = std(fow, { color: 0x8a4b2a, roughness: 0.95, metalness: 0.15 });

  // Base plate
  addCyl(group, darkMat, 0.5, 0.56, 0.08, 20, 0, 0.04, 0);

  // Steel mount tripod
  const apex = new THREE.Vector3(0, 1.04, 0);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + Math.PI / 6;
    const fx = Math.cos(a) * 0.46;
    const fz = Math.sin(a) * 0.46;
    addBox(group, darkMat, 0.16, 0.04, 0.16, fx, 0.1, fz);
    addStrut(group, steelMat, fx, 0.11, fz, apex.x, apex.y, apex.z, 0.035, 8);
  }
  addCyl(group, darkMat, 0.11, 0.13, 0.16, 12, 0, 1.06, 0);

  // Mast
  addCyl(group, steelMat, 0.055, 0.065, 0.78, 12, 0, 1.45, 0);
  // Mount yoke
  addBox(group, steelMat, 0.32, 0.12, 0.22, 0, 1.82, 0);
  addBox(group, darkMat, 0.055, 0.3, 0.14, -0.16, 1.94, 0);
  addBox(group, darkMat, 0.055, 0.3, 0.14, 0.16, 1.94, 0);

  // Cable run down the mast
  addStrut(group, darkMat, 0.06, 1.78, 0.05, 0.42, 0.09, 0.2, 0.018, 5);

  // Parabolic dish built with LatheGeometry and tilted upward toward +Z
  const dishGroup = new THREE.Group();
  dishGroup.position.set(0, 2.04, 0.02);
  dishGroup.rotation.x = 0.72;
  group.add(dishGroup);

  const profile: THREE.Vector2[] = [];
  const samples = 14;
  const dishRadius = 0.68;
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const r = t * dishRadius;
    const y = 0.02 + 0.34 * t * t;
    profile.push(new THREE.Vector2(Math.max(r, 0.001), y));
  }
  const dishGeo = new THREE.LatheGeometry(profile, 28);
  const dish = new THREE.Mesh(dishGeo, dishMat);
  dish.castShadow = true;
  dish.receiveShadow = true;
  dishGroup.add(dish);

  // Rim ring
  const rim = addTorus(dishGroup, steelMat, dishRadius, 0.024, 6, 32, 0, 0.36, 0);
  rim.rotation.x = Math.PI / 2;

  // Rear hub / counterweight
  addBox(dishGroup, darkMat, 0.24, 0.2, 0.14, 0, -0.1, 0);
  addCyl(dishGroup, steelMat, 0.05, 0.05, 0.26, 8, 0, -0.2, 0);

  // Feed arm struts to receiver
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    const rx = Math.cos(a) * 0.6;
    const rz = Math.sin(a) * 0.6;
    addStrut(dishGroup, darkMat, rx, 0.3, rz, 0, 0.62, 0, 0.013, 5);
  }
  addCyl(dishGroup, steelMat, 0.045, 0.05, 0.15, 10, 0, 0.63, 0);
  addCyl(dishGroup, darkMat, 0.06, 0.035, 0.1, 10, 0, 0.52, 0);

  // Weathering / accent
  addBox(dishGroup, rustMat, 0.16, 0.016, 0.12, 0.4, 0.145, 0.12);

  group.userData.kind = 'satelliteDish';
  group.userData.dish = dishGroup;
  return group;
}

// ============================================================================
// 3. ELEVATED WATER TANK
// ============================================================================

export function createWaterTank(
  registry: TextureRegistry,
  fow: FogOfWarAPI
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'waterTank';

  const tankMat = pbr(fow, registry.corrugated_roof, 0xa9b0b2, 0.45, 0.88);
  const ringMat = std(fow, { color: 0x6f777b, roughness: 0.5, metalness: 0.6 });
  const steelMat = std(fow, { color: 0x555d61, roughness: 0.55, metalness: 0.62 });
  const braceMat = std(fow, { color: 0x454c50, roughness: 0.6, metalness: 0.58 });
  const ladderMat = std(fow, { color: 0x5f666a, roughness: 0.58, metalness: 0.55 });

  const legOffset = 0.52;
  const legTop = 1.26;

  // Legs + foot plates
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const lx = sx * legOffset;
      const lz = sz * legOffset;
      addBox(group, steelMat, 0.09, legTop, 0.09, lx, legTop / 2, lz);
      addBox(group, steelMat, 0.22, 0.05, 0.22, lx, 0.025, lz);
    }
  }

  // Cross-bracing on all four sides
  const low = 0.1;
  const high = 1.18;
  for (const sz of [-1, 1]) {
    const z = sz * legOffset;
    addStrut(group, braceMat, -legOffset, low, z, legOffset, high, z, 0.022, 5);
    addStrut(group, braceMat, legOffset, low, z, -legOffset, high, z, 0.022, 5);
  }
  for (const sx of [-1, 1]) {
    const x = sx * legOffset;
    addStrut(group, braceMat, x, low, -legOffset, x, high, legOffset, 0.022, 5);
    addStrut(group, braceMat, x, low, legOffset, x, high, -legOffset, 0.022, 5);
  }

  // Platform + beams
  addBox(group, steelMat, 1.36, 0.09, 1.36, 0, 1.3, 0);
  addBox(group, braceMat, 1.46, 0.06, 0.12, 0, 1.25, 0.52);
  addBox(group, braceMat, 1.46, 0.06, 0.12, 0, 1.25, -0.52);

  // Tank body (bottom 1.345, top 3.045)
  const tankBottom = 1.345;
  const tankHeight = 1.7;
  const tankCenter = tankBottom + tankHeight / 2;
  addCyl(group, tankMat, 0.72, 0.72, tankHeight, 24, 0, tankCenter, 0);

  // Corrugation bands
  for (let i = 0; i < 7; i++) {
    const by = tankBottom + 0.09 + i * 0.253;
    addCyl(group, ringMat, 0.742, 0.742, 0.05, 24, 0, by, 0);
  }

  // Conical top + finial
  addCyl(group, tankMat, 0.06, 0.79, 0.52, 24, 0, 3.3, 0);
  addCyl(group, ringMat, 0.75, 0.75, 0.05, 24, 0, 3.06, 0);
  addCyl(group, steelMat, 0.06, 0.06, 0.14, 8, 0, 3.61, 0);
  addCyl(group, steelMat, 0.09, 0.06, 0.06, 8, 0, 3.7, 0);

  // Overflow / outlet pipe
  addCyl(group, ringMat, 0.04, 0.04, 0.5, 8, 0.76, 2.78, 0.1);
  const spout = addCyl(group, ringMat, 0.04, 0.04, 0.22, 8, 0.86, 2.52, 0.1);
  spout.rotation.z = Math.PI / 2;

  // Ladder + rungs on front (+Z)
  const railBottomZ = 1.0;
  const railTopZ = 0.82;
  const railBottomY = 0.14;
  const railTopY = 3.0;
  for (const sx of [-1, 1]) {
    addStrut(
      group,
      ladderMat,
      sx * 0.17,
      railBottomY,
      railBottomZ,
      sx * 0.17,
      railTopY,
      railTopZ,
      0.023,
      6
    );
  }
  const rungCount = 9;
  for (let i = 1; i <= rungCount; i++) {
    const t = i / (rungCount + 1);
    const ry = railBottomY + (railTopY - railBottomY) * t;
    const rz = railBottomZ + (railTopZ - railBottomZ) * t;
    addStrut(group, ladderMat, -0.17, ry, rz, 0.17, ry, rz, 0.018, 5);
  }

  group.userData.kind = 'waterTank';
  return group;
}

// ============================================================================
// 4. BREAKER BOX
// ============================================================================

export function createBreakerBox(
  active: boolean,
  _registry: TextureRegistry,
  fow: FogOfWarAPI
): THREE.Group {
  const group = new THREE.Group();
  group.name = active ? 'breakerBoxActive' : 'breakerBoxInactive';

  const cabinetMat = std(fow, { color: 0x8a9294, roughness: 0.6, metalness: 0.55 });
  const doorMat = std(fow, { color: 0x737c7f, roughness: 0.62, metalness: 0.55 });
  const darkMat = std(fow, { color: 0x2c3033, roughness: 0.7, metalness: 0.5 });
  const pipeMat = std(fow, { color: 0x6c7376, roughness: 0.5, metalness: 0.62 });
  const yellowMat = std(fow, { color: 0xd8b02a, roughness: 0.8, metalness: 0.1 });
  const rustMat = std(fow, { color: 0x86482a, roughness: 0.95, metalness: 0.15 });

  // Wall backing plate
  addBox(group, darkMat, 0.82, 1.1, 0.05, 0, 0.86, -0.155);

  // Cabinet body
  addBox(group, cabinetMat, 0.72, 0.92, 0.24, 0, 0.88, 0);
  addBox(group, doorMat, 0.6, 0.78, 0.03, 0, 0.88, 0.132);
  // Hinges
  addBox(group, darkMat, 0.035, 0.12, 0.045, -0.372, 1.12, 0.13);
  addBox(group, darkMat, 0.035, 0.12, 0.045, -0.372, 0.64, 0.13);
  // Handle / lever
  addBox(group, darkMat, 0.09, 0.06, 0.05, 0.26, 0.86, 0.155);
  const lever = addBox(group, darkMat, 0.045, 0.18, 0.055, 0.26, 0.95, 0.165);
  lever.rotation.z = 0.28;

  // Illuminated LED mesh named 'led'
  const ledMat = basic({ color: active ? 0x35ff6a : 0xff3b2f });
  const led = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.075, 0.035), ledMat);
  led.name = 'led';
  led.position.set(0.21, 1.17, 0.152);
  led.castShadow = false;
  led.receiveShadow = false;
  led.userData.role = 'led';
  led.userData.active = active;
  group.add(led);
  addBox(group, darkMat, 0.11, 0.11, 0.022, 0.21, 1.17, 0.142, false, false);

  // Warning label
  addBox(group, yellowMat, 0.18, 0.21, 0.012, -0.16, 1.05, 0.152);
  const boltA = addBox(group, darkMat, 0.035, 0.11, 0.01, -0.16, 1.06, 0.16, false, false);
  boltA.rotation.z = 0.45;
  const boltB = addBox(group, darkMat, 0.035, 0.11, 0.01, -0.155, 1.03, 0.16, false, false);
  boltB.rotation.z = -0.45;
  addBox(group, darkMat, 0.12, 0.018, 0.01, -0.16, 0.975, 0.16, false, false);
  addBox(group, darkMat, 0.1, 0.014, 0.01, -0.16, 1.135, 0.16, false, false);

  // Conduit pipes into the top
  addCyl(group, pipeMat, 0.032, 0.032, 0.42, 8, -0.2, 1.54, -0.07);
  addCyl(group, pipeMat, 0.032, 0.032, 0.42, 8, 0.02, 1.54, -0.07);
  addBox(group, pipeMat, 0.1, 0.07, 0.1, -0.2, 1.35, -0.07);
  addBox(group, pipeMat, 0.1, 0.07, 0.1, 0.02, 1.35, -0.07);
  addCyl(group, pipeMat, 0.026, 0.026, 0.3, 8, 0.4, 0.88, -0.06);
  const sidePipe = addCyl(group, pipeMat, 0.036, 0.036, 0.2, 8, 0.43, 0.88, -0.06);
  sidePipe.rotation.z = Math.PI / 2;

  // Rust streaks
  addBox(group, rustMat, 0.26, 0.015, 0.02, 0.06, 0.46, 0.148);
  addBox(group, rustMat, 0.015, 0.22, 0.02, 0.34, 0.66, 0.148);
  addBox(group, rustMat, 0.014, 0.2, 0.16, 0.362, 0.46, -0.02);

  group.userData.kind = 'breakerBox';
  group.userData.active = active;
  group.userData.led = led;
  return group;
}

// ============================================================================
// 5. ROLL-UP SHUTTER
// ============================================================================

export function createRollupShutter(
  active: boolean,
  orientation: 'NS' | 'EW',
  registry: TextureRegistry,
  fow: FogOfWarAPI
): THREE.Group {
  const group = new THREE.Group();
  group.name = active ? 'rollupShutterClosed' : 'rollupShutterOpen';

  const isEW = orientation === 'EW';
  const width = TILE_SIZE * 0.9;
  const panelHeight = ROOF_HEIGHT * 0.88;
  const closedY = ROOF_HEIGHT * 0.44;
  const openY = ROOF_HEIGHT * 0.93;
  const retractedScaleY = 0.1;

  const panelMat = pbr(fow, registry.corrugated_roof, 0xbfc4c6, 0.5, 0.88);
  const ribMat = std(fow, { color: 0x8b9296, roughness: 0.6, metalness: 0.55 });
  const frameMat = std(fow, { color: 0x555c60, roughness: 0.55, metalness: 0.6 });
  const housingMat = std(fow, { color: 0x474d51, roughness: 0.58, metalness: 0.58 });
  const darkMat = std(fow, { color: 0x262a2d, roughness: 0.7, metalness: 0.45 });

  // Shutter panel (centered at local origin)
  const panelGeo = isEW
    ? new THREE.BoxGeometry(width, panelHeight, 0.24)
    : new THREE.BoxGeometry(0.24, panelHeight, width);
  const panel = new THREE.Mesh(panelGeo, panelMat);
  panel.name = 'shutterPanel';
  panel.castShadow = true;
  panel.receiveShadow = true;

  // Horizontal slat ribs parented to the panel
  const ribCount = 11;
  for (let i = 1; i <= ribCount; i++) {
    const ry = -panelHeight / 2 + (panelHeight / (ribCount + 1)) * i;
    const rib = isEW
      ? addBox(panel, ribMat, width - 0.02, 0.05, 0.29, 0, ry, 0)
      : addBox(panel, ribMat, 0.29, 0.05, width - 0.02, 0, ry, 0);
    rib.castShadow = false;
  }
  // Bottom rail
  if (isEW) {
    addBox(panel, frameMat, width, 0.1, 0.31, 0, -panelHeight / 2 + 0.06, 0);
  } else {
    addBox(panel, frameMat, 0.31, 0.1, width, 0, -panelHeight / 2 + 0.06, 0);
  }

  panel.position.set(0, active ? closedY : openY, 0);
  panel.scale.y = active ? 1 : retractedScaleY;
  panel.userData.kind = 'shutterPanel';
  panel.userData.active = active;
  panel.userData.closedY = closedY;
  panel.userData.openY = openY;
  panel.userData.retractedScaleY = retractedScaleY;
  group.add(panel);

  // Guide posts
  const postOffset = width / 2 + 0.12;
  for (const s of [-1, 1]) {
    if (isEW) {
      addBox(group, frameMat, 0.18, ROOF_HEIGHT, 0.34, s * postOffset, ROOF_HEIGHT / 2, 0);
      addBox(group, darkMat, 0.05, ROOF_HEIGHT - 0.1, 0.06, s * (postOffset - 0.075), ROOF_HEIGHT / 2, 0.13);
      addBox(group, darkMat, 0.05, ROOF_HEIGHT - 0.1, 0.06, s * (postOffset - 0.075), ROOF_HEIGHT / 2, -0.13);
      addBox(group, frameMat, 0.34, 0.06, 0.46, s * postOffset, 0.03, 0);
    } else {
      addBox(group, frameMat, 0.34, ROOF_HEIGHT, 0.18, 0, ROOF_HEIGHT / 2, s * postOffset);
      addBox(group, darkMat, 0.06, ROOF_HEIGHT - 0.1, 0.05, 0.13, ROOF_HEIGHT / 2, s * (postOffset - 0.075));
      addBox(group, darkMat, 0.06, ROOF_HEIGHT - 0.1, 0.05, -0.13, ROOF_HEIGHT / 2, s * (postOffset - 0.075));
      addBox(group, frameMat, 0.46, 0.06, 0.34, 0, 0.03, s * postOffset);
    }
  }

  // Overhead roll housing
  const housingY = ROOF_HEIGHT - 0.18;
  if (isEW) {
    addBox(group, housingMat, width + 0.62, 0.36, 0.44, 0, housingY, 0);
    addBox(group, frameMat, width + 0.36, 0.05, 0.5, 0, housingY - 0.2, 0);
    for (const s of [-1, 1]) {
      const cap = addCyl(group, darkMat, 0.15, 0.15, 0.07, 14, s * (width / 2 + 0.33), housingY, 0);
      cap.rotation.z = Math.PI / 2;
    }
  } else {
    addBox(group, housingMat, 0.44, 0.36, width + 0.62, 0, housingY, 0);
    addBox(group, frameMat, 0.5, 0.05, width + 0.36, 0, housingY - 0.2, 0);
    for (const s of [-1, 1]) {
      const cap = addCyl(group, darkMat, 0.15, 0.15, 0.07, 14, 0, housingY, s * (width / 2 + 0.33));
      cap.rotation.x = Math.PI / 2;
    }
  }

  group.userData.kind = 'rollupShutter';
  group.userData.orientation = orientation;
  group.userData.active = active;
  group.userData.panel = panel;
  group.userData.closedY = closedY;
  group.userData.openY = openY;
  group.userData.panelHeight = panelHeight;
  group.userData.width = width;
  group.userData.castShadowsOnPanel = true;
  return group;
}

// ============================================================================
// 6. ROOF LADDER
// ============================================================================

export function createRoofLadder(
  registry: TextureRegistry,
  fow: FogOfWarAPI
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'roofLadder';

  const railMat = pbr(fow, registry.wood_plank, 0x9a7a52, 0.05, 0.9);
  const rungMat = std(fow, { color: 0x6e5233, roughness: 0.88, metalness: 0.05 });
  const metalMat = std(fow, { color: 0x5c6266, roughness: 0.5, metalness: 0.65 });

  const bottomY = 0.04;
  const topY = ROOF_HEIGHT + 0.18;
  const bottomZ = 0.98;
  const topZ = 0.1;
  const dy = topY - bottomY;
  const dz = topZ - bottomZ;
  const length = Math.hypot(dy, dz);
  const tilt = Math.atan2(dz, dy);
  const midY = (bottomY + topY) / 2;
  const midZ = (bottomZ + topZ) / 2;

  // Two side rails
  for (const sx of [-1, 1]) {
    const rail = addBox(group, railMat, 0.075, length, 0.085, sx * 0.27, midY, midZ);
    rail.rotation.x = tilt;
  }

  // Rungs
  const rungCount = 10;
  for (let i = 1; i <= rungCount; i++) {
    const t = i / (rungCount + 1);
    const ry = bottomY + dy * t;
    const rz = bottomZ + dz * t;
    const rung = addBox(group, rungMat, 0.58, 0.055, 0.09, 0, ry, rz);
    rung.rotation.x = tilt;
  }

  // Metal wall brackets at top and feet at bottom
  for (const sx of [-1, 1]) {
    addBox(group, metalMat, 0.11, 0.2, 0.06, sx * 0.27, topY - 0.08, topZ - 0.04);
    addBox(group, metalMat, 0.12, 0.05, 0.17, sx * 0.27, 0.03, bottomZ);
  }
  // Mid brace
  const midT = 0.5;
  const brace = addBox(
    group,
    metalMat,
    0.6,
    0.05,
    0.05,
    0,
    bottomY + dy * midT,
    bottomZ + dz * midT - 0.05
  );
  brace.rotation.x = tilt;

  group.userData.kind = 'roofLadder';
  group.userData.height = ROOF_HEIGHT;
  return group;
}

// ============================================================================
// 7. DShK HEAVY MACHINE GUN
// ============================================================================

export function createDShK(
  _registry: TextureRegistry,
  fow: FogOfWarAPI
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'dshk';

  const gunMat = std(fow, { color: 0x2f3336, roughness: 0.45, metalness: 0.72 });
  const darkMat = std(fow, { color: 0x1d2022, roughness: 0.65, metalness: 0.55 });
  const shieldMat = std(fow, { color: 0x3a4044, roughness: 0.58, metalness: 0.65 });
  const woodMat = std(fow, { color: 0x5a3f28, roughness: 0.85, metalness: 0.05 });
  const oliveMat = std(fow, { color: 0x4c5638, roughness: 0.65, metalness: 0.35 });
  const brassMat = std(fow, { color: 0xb08a3c, roughness: 0.35, metalness: 0.8 });

  // Tripod
  addCyl(group, darkMat, 0.11, 0.13, 0.16, 12, 0, 0.96, 0);
  const footSpots: ReadonlyArray<[number, number]> = [
    [-0.52, 0.36],
    [0.52, 0.36],
    [0, -0.56],
  ];
  for (const [fx, fz] of footSpots) {
    addStrut(group, gunMat, 0, 0.94, 0, fx, 0.03, fz, 0.034, 6);
    addBox(group, darkMat, 0.16, 0.05, 0.16, fx, 0.025, fz);
  }
  // Traverse cradle
  addBox(group, darkMat, 0.2, 0.1, 0.26, 0, 1.02, 0);

  // Receiver
  addBox(group, gunMat, 0.26, 0.26, 0.64, 0, 1.14, -0.02);
  addBox(group, darkMat, 0.2, 0.055, 0.5, 0, 1.295, -0.04);
  // Charging handle
  const charge = addCyl(group, darkMat, 0.026, 0.026, 0.14, 8, 0.16, 1.16, -0.1);
  charge.rotation.z = Math.PI / 2;

  // Barrel shroud + barrel (muzzle points +Z)
  const shroud = addCyl(group, darkMat, 0.075, 0.085, 0.44, 12, 0, 1.14, 0.42);
  shroud.rotation.x = Math.PI / 2;
  const barrel = addCyl(group, gunMat, 0.032, 0.045, 1.2, 12, 0, 1.14, 0.85);
  barrel.rotation.x = Math.PI / 2;
  // Muzzle brake
  const muzzle = addCyl(group, darkMat, 0.065, 0.065, 0.16, 12, 0, 1.14, 1.49);
  muzzle.rotation.x = Math.PI / 2;
  const muzzleRing = addCyl(group, gunMat, 0.08, 0.08, 0.06, 12, 0, 1.14, 1.45);
  muzzleRing.rotation.x = Math.PI / 2;
  // Gas tube
  const gasTube = addCyl(group, gunMat, 0.018, 0.018, 0.68, 8, 0, 1.24, 0.62);
  gasTube.rotation.x = Math.PI / 2;

  // Shield plate with central barrel cutout, built from four panels in a sub-group
  const shield = new THREE.Group();
  shield.position.set(0, 1.32, 0.24);
  shield.rotation.x = -0.1;
  group.add(shield);
  addBox(shield, shieldMat, 0.27, 0.66, 0.045, -0.255, 0, 0);
  addBox(shield, shieldMat, 0.27, 0.66, 0.045, 0.255, 0, 0);
  addBox(shield, shieldMat, 0.24, 0.39, 0.045, 0, 0.135, 0);
  addBox(shield, shieldMat, 0.24, 0.05, 0.045, 0, -0.305, 0);
  // Rivets
  for (const rx of [-0.34, -0.17, 0.17, 0.34]) {
    for (const ry of [-0.26, 0.26]) {
      const rivet = addCyl(shield, darkMat, 0.018, 0.018, 0.06, 6, rx, ry, 0.005);
      rivet.rotation.x = Math.PI / 2;
    }
  }

  // Ammo box on right side + belt feed
  addBox(group, oliveMat, 0.32, 0.3, 0.44, 0.35, 1.04, -0.02);
  addBox(group, darkMat, 0.34, 0.035, 0.46, 0.35, 1.205, -0.02);
  addBox(group, darkMat, 0.08, 0.05, 0.06, 0.2, 1.19, -0.06);
  for (let i = 0; i < 5; i++) {
    addBox(group, brassMat, 0.045, 0.045, 0.075, 0.28 - i * 0.05, 1.235 + i * 0.008, -0.05, false);
  }
  addCyl(group, darkMat, 0.03, 0.03, 0.1, 8, 0.36, 1.22, 0.2);

  // Spade grips at rear
  addBox(group, darkMat, 0.26, 0.11, 0.045, 0, 1.13, -0.39);
  addCyl(group, woodMat, 0.036, 0.036, 0.16, 8, -0.085, 1.11, -0.46);
  addCyl(group, woodMat, 0.036, 0.036, 0.16, 8, 0.085, 1.11, -0.46);
  addBox(group, darkMat, 0.035, 0.08, 0.1, 0, 1.08, -0.4);

  group.userData.kind = 'dshk';
  group.userData.muzzleZ = 1.57;
  group.userData.muzzleY = 1.14;
  group.userData.shield = shield;
  return group;
}

// ============================================================================
// 8. EW JAMMER ANTENNA ARRAY
// ============================================================================

export function createEWJammer(
  _registry: TextureRegistry,
  fow: FogOfWarAPI
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'ewJammer';

  const frameMat = std(fow, { color: 0x4b5155, roughness: 0.5, metalness: 0.65 });
  const cabinetMat = std(fow, { color: 0x3c4245, roughness: 0.65, metalness: 0.45 });
  const darkMat = std(fow, { color: 0x222629, roughness: 0.7, metalness: 0.5 });
  const antMat = std(fow, { color: 0x9aa0a2, roughness: 0.35, metalness: 0.78 });
  const dishMat = std(fow, {
    color: 0x8f979a,
    roughness: 0.45,
    metalness: 0.6,
    side: THREE.DoubleSide,
  });
  const oliveMat = std(fow, { color: 0x4f5a44, roughness: 0.65, metalness: 0.35 });

  // Base skid + feet
  addBox(group, frameMat, 0.95, 0.18, 0.95, 0, 0.09, 0);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      addBox(group, darkMat, 0.16, 0.05, 0.16, sx * 0.36, 0.025, sz * 0.36);
    }
  }

  // Equipment cabinet
  addBox(group, cabinetMat, 0.7, 0.7, 0.5, 0, 0.55, -0.06);
  addBox(group, oliveMat, 0.74, 0.06, 0.54, 0, 0.92, -0.06);
  addBox(group, darkMat, 0.56, 0.46, 0.025, 0, 0.56, 0.2);
  // Vents
  for (let i = 0; i < 4; i++) {
    addBox(group, frameMat, 0.42, 0.03, 0.02, 0, 0.39 + i * 0.075, 0.218);
  }
  // Dials / knobs
  for (const kx of [-0.16, 0, 0.16]) {
    const knob = addCyl(group, darkMat, 0.045, 0.045, 0.04, 10, kx, 0.73, 0.215);
    knob.rotation.x = Math.PI / 2;
  }
  // Small red LED on cabinet
  const ledMat = basic({ color: 0xff2a1e });
  const ewLed = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.055, 0.03), ledMat);
  ewLed.name = 'ewLed';
  ewLed.position.set(0.26, 0.86, 0.215);
  ewLed.castShadow = false;
  ewLed.receiveShadow = false;
  group.add(ewLed);

  // Lattice mast from y=0.92 to y=3.12
  const mastBottom = 0.92;
  const mastTop = 3.12;
  const baseHalf = 0.14;
  const topHalf = 0.09;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      addStrut(
        group,
        frameMat,
        sx * baseHalf,
        mastBottom,
        sz * baseHalf,
        sx * topHalf,
        mastTop,
        sz * topHalf,
        0.022,
        6
      );
    }
  }
  const levels = [1.32, 1.72, 2.12, 2.52, 2.92];
  for (const y of levels) {
    const t = (y - mastBottom) / (mastTop - mastBottom);
    const half = baseHalf + (topHalf - baseHalf) * t + 0.02;
    addBox(group, frameMat, half * 2, 0.025, 0.025, 0, y, half);
    addBox(group, frameMat, half * 2, 0.025, 0.025, 0, y, -half);
    addBox(group, frameMat, 0.025, 0.025, half * 2, half, y, 0);
    addBox(group, frameMat, 0.025, 0.025, half * 2, -half, y, 0);
  }
  // Diagonal braces
  addStrut(group, frameMat, -0.14, 0.95, 0.14, 0.13, 1.3, 0.14, 0.014, 5);
  addStrut(group, frameMat, 0.14, 0.95, 0.14, -0.125, 1.3, 0.13, 0.014, 5);
  addStrut(group, frameMat, -0.13, 1.32, -0.14, 0.115, 1.7, -0.13, 0.014, 5);
  addStrut(group, frameMat, 0.125, 1.72, 0.13, -0.105, 2.1, 0.12, 0.014, 5);
  addStrut(group, frameMat, -0.12, 2.12, -0.12, 0.1, 2.5, -0.11, 0.014, 5);
  addStrut(group, frameMat, 0.11, 2.52, 0.11, -0.085, 2.9, 0.1, 0.014, 5);

  // Top whip antenna
  addCyl(group, antMat, 0.015, 0.022, 0.92, 8, 0, mastTop + 0.46, 0);
  addCyl(group, darkMat, 0.04, 0.05, 0.1, 8, 0, mastTop + 0.03, 0);
  const tipMat = basic({ color: 0xff2a1e });
  const tip = new THREE.Mesh(new THREE.SphereGeometry(0.035, 10, 8), tipMat);
  tip.position.set(0, mastTop + 0.94, 0);
  tip.castShadow = false;
  group.add(tip);

  // Dipole antenna elements at several heights
  const dipoles: ReadonlyArray<[number, number, 'X' | 'Z']> = [
    [2.6, 1.0, 'X'],
    [2.82, 0.78, 'Z'],
    [3.04, 0.58, 'X'],
  ];
  for (const [dy, len, axis] of dipoles) {
    if (axis === 'X') {
      const rod = addCyl(group, antMat, 0.016, 0.016, len, 8, 0, dy, 0);
      rod.rotation.z = Math.PI / 2;
    } else {
      const rod = addCyl(group, antMat, 0.016, 0.016, len, 8, 0, dy, 0);
      rod.rotation.x = Math.PI / 2;
    }
    addBox(group, darkMat, 0.09, 0.07, 0.09, 0, dy, 0);
  }

  // Side dish antenna facing -X
  const dishProfile: THREE.Vector2[] = [];
  for (let i = 0; i <= 8; i++) {
    const t = i / 8;
    dishProfile.push(new THREE.Vector2(Math.max(0.001, t * 0.27), 0.09 * t * t));
  }
  const sideDish = new THREE.Mesh(new THREE.LatheGeometry(dishProfile, 20), dishMat);
  sideDish.position.set(-0.44, 2.26, 0.02);
  sideDish.rotation.z = Math.PI / 2;
  sideDish.castShadow = true;
  sideDish.receiveShadow = true;
  group.add(sideDish);
  addStrut(group, frameMat, -0.12, 2.26, 0.02, -0.4, 2.26, 0.02, 0.028, 6);
  const feedPin = addCyl(group, antMat, 0.014, 0.014, 0.2, 6, -0.6, 2.26, 0.02);
  feedPin.rotation.z = Math.PI / 2;
  const feedTip = addCyl(group, darkMat, 0.04, 0.03, 0.08, 8, -0.69, 2.26, 0.02);
  feedTip.rotation.z = Math.PI / 2;

  // Flashing amber signal ring centered on the mast
  const signalRingMat = basic({
    color: 0xffb02e,
    transparent: true,
    opacity: 0.62,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const signalRing = new THREE.Mesh(
    new THREE.RingGeometry(0.46, 0.58, 32),
    signalRingMat
  );
  signalRing.name = 'signalRing';
  signalRing.rotation.x = -Math.PI / 2;
  signalRing.position.set(0, 2.04, 0);
  signalRing.renderOrder = 2;
  signalRing.castShadow = false;
  signalRing.receiveShadow = false;
  signalRing.userData.signalRing = true;
  signalRing.userData.baseOpacity = 0.62;
  group.add(signalRing);

  // Secondary small amber ring higher on the mast for visual depth
  const signalRingInnerMat = basic({
    color: 0xffcc66,
    transparent: true,
    opacity: 0.4,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const signalRingInner = new THREE.Mesh(
    new THREE.RingGeometry(0.2, 0.28, 24),
    signalRingInnerMat
  );
  signalRingInner.name = 'signalRingInner';
  signalRingInner.rotation.x = -Math.PI / 2;
  signalRingInner.position.set(0, 2.04, 0);
  signalRingInner.renderOrder = 2;
  signalRingInner.castShadow = false;
  signalRingInner.receiveShadow = false;
  group.add(signalRingInner);

  group.userData.kind = 'ewJammer';
  group.userData.ewJammer = true;
  group.userData.signalRing = signalRing;
  group.userData.led = ewLed;
  return group;
}

// ============================================================================
// 9. CHEMLIGHT
// ============================================================================

export function createChemlight(
  colorHex: number,
  _registry: TextureRegistry,
  _fow: FogOfWarAPI
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'chemLight';

  const stickMat = basic({ color: colorHex });
  const stick = new THREE.Mesh(
    new THREE.CylinderGeometry(0.018, 0.018, 0.11, 10),
    stickMat
  );
  stick.name = 'chemStick';
  stick.position.set(0, 0.055, 0);
  stick.castShadow = false;
  stick.receiveShadow = false;
  group.add(stick);

  // Small cap bands
  const capMat = basic({ color: 0x1b1d1f });
  const capA = new THREE.Mesh(
    new THREE.CylinderGeometry(0.021, 0.021, 0.016, 10),
    capMat
  );
  capA.position.set(0, 0.004, 0);
  capA.castShadow = false;
  capA.receiveShadow = false;
  group.add(capA);
  const capB = new THREE.Mesh(
    new THREE.CylinderGeometry(0.021, 0.021, 0.016, 10),
    capMat
  );
  capB.position.set(0, 0.114, 0);
  capB.castShadow = false;
  capB.receiveShadow = false;
  group.add(capB);

  // Subtle glowing halo ring flat on the ground
  const haloMat = basic({
    color: colorHex,
    transparent: true,
    opacity: 0.38,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const halo = new THREE.Mesh(new THREE.RingGeometry(0.045, 0.14, 20), haloMat);
  halo.name = 'halo';
  halo.rotation.x = -Math.PI / 2;
  halo.position.set(0, 0.012, 0);
  halo.renderOrder = 2;
  halo.castShadow = false;
  halo.receiveShadow = false;
  halo.userData.baseOpacity = 0.38;
  group.add(halo);

  group.userData.kind = 'chemLight';
  group.userData.color = colorHex;
  group.userData.stick = stick;
  group.userData.halo = halo;
  return group;
}

// ============================================================================
// FACTORY
// ============================================================================

export function createRooftopFactory(
  registry: TextureRegistry,
  fow: FogOfWarAPI
): RooftopInteractableFactoryAPI {
  return {
    createRooftopAC: (_registry, _fow) => createRooftopAC(registry, fow),
    createSatelliteDish: (_registry, _fow) => createSatelliteDish(registry, fow),
    createWaterTank: (_registry, _fow) => createWaterTank(registry, fow),
    createBreakerBox: (active, _registry, _fow) => createBreakerBox(active, registry, fow),
    createRollupShutter: (active, orientation, _registry, _fow) =>
      createRollupShutter(active, orientation, registry, fow),
    createRoofLadder: (_registry, _fow) => createRoofLadder(registry, fow),
    createDShK: (_registry, _fow) => createDShK(registry, fow),
    createEWJammer: (_registry, _fow) => createEWJammer(registry, fow),
    createChemlight: (colorHex, _registry, _fow) => createChemlight(colorHex, registry, fow),
  };
}

import * as THREE from 'three';
import type { FogOfWarAPI } from '../contracts';
import type { PBRMaterialSet, TextureKey, TextureRegistry } from '../textures/types';
import type { FurnitureKind, PropFactoryAPI } from './types';

// ============================================================================
// CYCLE 4 B1 — Bazaar, cover props & compound furniture
// Deterministic procedural builders. Local origin sits at ground (y = 0).
// ============================================================================

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeMaterial(
  registry: TextureRegistry,
  key: TextureKey,
  fow: FogOfWarAPI,
  options: {
    color?: THREE.ColorRepresentation;
    roughness?: number;
    metalness?: number;
    side?: THREE.Side;
    emissive?: THREE.ColorRepresentation;
    emissiveIntensity?: number;
    normalScale?: number;
    mapRepeat?: [number, number];
  } = {}
): THREE.MeshStandardMaterial {
  const set: PBRMaterialSet = registry[key];
  const mat = new THREE.MeshStandardMaterial({
    map: set.map,
    normalMap: set.normalMap,
    roughnessMap: set.roughnessMap,
    color: options.color ?? 0xffffff,
    roughness: options.roughness ?? 1.0,
    metalness: options.metalness ?? 0.0,
    side: options.side ?? THREE.FrontSide,
    emissive: options.emissive ?? 0x000000,
    emissiveIntensity: options.emissiveIntensity ?? 1.0,
  });
  if (options.normalScale !== undefined) {
    mat.normalScale.set(options.normalScale, options.normalScale);
  }
  fow.injectIntoMaterial(mat);
  return mat;
}

function plainMaterial(
  fow: FogOfWarAPI,
  color: THREE.ColorRepresentation,
  options: {
    roughness?: number;
    metalness?: number;
    side?: THREE.Side;
    emissive?: THREE.ColorRepresentation;
    emissiveIntensity?: number;
    transparent?: boolean;
    opacity?: number;
  } = {}
): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color,
    roughness: options.roughness ?? 0.7,
    metalness: options.metalness ?? 0.0,
    side: options.side ?? THREE.FrontSide,
    emissive: options.emissive ?? 0x000000,
    emissiveIntensity: options.emissiveIntensity ?? 1.0,
    transparent: options.transparent ?? false,
    opacity: options.opacity ?? 1.0,
  });
  fow.injectIntoMaterial(mat);
  return mat;
}

interface MeshOpts {
  cast?: boolean;
  receive?: boolean;
  pos?: [number, number, number];
  rot?: [number, number, number];
  scale?: [number, number, number];
  name?: string;
}

function addMesh(
  parent: THREE.Object3D,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  opts: MeshOpts = {}
): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.castShadow = opts.cast ?? true;
  mesh.receiveShadow = opts.receive ?? true;
  if (opts.pos) mesh.position.set(opts.pos[0], opts.pos[1], opts.pos[2]);
  if (opts.rot) mesh.rotation.set(opts.rot[0], opts.rot[1], opts.rot[2]);
  if (opts.scale) mesh.scale.set(opts.scale[0], opts.scale[1], opts.scale[2]);
  if (opts.name) mesh.name = opts.name;
  parent.add(mesh);
  return mesh;
}

function box(
  parent: THREE.Object3D,
  w: number,
  h: number,
  d: number,
  material: THREE.Material,
  opts: MeshOpts = {}
): THREE.Mesh {
  return addMesh(parent, new THREE.BoxGeometry(w, h, d), material, opts);
}

function cyl(
  parent: THREE.Object3D,
  rTop: number,
  rBot: number,
  h: number,
  material: THREE.Material,
  opts: MeshOpts & { seg?: number; open?: boolean } = {}
): THREE.Mesh {
  return addMesh(
    parent,
    new THREE.CylinderGeometry(rTop, rBot, h, opts.seg ?? 12, 1, opts.open ?? false),
    material,
    opts
  );
}

function sphere(
  parent: THREE.Object3D,
  r: number,
  material: THREE.Material,
  opts: MeshOpts & { seg?: number } = {}
): THREE.Mesh {
  const seg = opts.seg ?? 10;
  return addMesh(parent, new THREE.SphereGeometry(r, seg, seg), material, opts);
}

function setShadows(group: THREE.Object3D, cast: boolean, receive: boolean): void {
  group.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      const m = obj as THREE.Mesh;
      m.castShadow = cast;
      m.receiveShadow = receive;
    }
  });
}

// ============================================================================
// BAZAAR STALL
// ============================================================================

export function createBazaarStall(registry: TextureRegistry, fow: FogOfWarAPI): THREE.Group {
  const group = new THREE.Group();
  group.name = 'BazaarStall';
  const rng = mulberry32(0xba2aa1);

  const wood = makeMaterial(registry, 'wood_plank', fow, { color: 0x9c7a55, normalScale: 1.2 });
  const woodDark = makeMaterial(registry, 'wood_plank', fow, { color: 0x6b4e33, normalScale: 1.2 });
  const cloth = makeMaterial(registry, 'bazaar_cloth', fow, {
    side: THREE.DoubleSide,
    roughness: 0.95,
    normalScale: 1.1,
  });
  const clothRed = makeMaterial(registry, 'bazaar_cloth', fow, {
    side: THREE.DoubleSide,
    color: 0xc46a55,
    roughness: 0.95,
  });
  const clothTeal = makeMaterial(registry, 'bazaar_cloth', fow, {
    side: THREE.DoubleSide,
    color: 0x5d9c8f,
    roughness: 0.95,
  });
  const wicker = makeMaterial(registry, 'burlap_sandbag', fow, { color: 0xc6a065, normalScale: 1.4 });
  const steel = plainMaterial(fow, 0x4b4f52, { roughness: 0.5, metalness: 0.75 });
  const brass = plainMaterial(fow, 0xb08a3c, { roughness: 0.4, metalness: 0.8 });
  const lanternGlass = plainMaterial(fow, 0xffd27a, {
    roughness: 0.25,
    emissive: 0xffa63a,
    emissiveIntensity: 1.8,
  });

  // Timber frame: 4 posts + top crossbeams
  const postH = 2.05;
  const hx = 0.98;
  const hz = 0.82;
  const postGeo = new THREE.BoxGeometry(0.09, postH, 0.09);
  const cornerPos: Array<[number, number]> = [
    [-hx, -hz],
    [hx, -hz],
    [-hx, hz],
    [hx, hz],
  ];
  for (const [px, pz] of cornerPos) {
    addMesh(group, postGeo, woodDark, { pos: [px, postH / 2, pz] });
    // Stone-ish foot block
    box(group, 0.16, 0.1, 0.16, plainMaterial(fow, 0x8b8478, { roughness: 0.95 }), {
      pos: [px, 0.05, pz],
      cast: false,
    });
  }
  // Crossbeams along X at front/back and along Z at sides
  box(group, 2.2, 0.08, 0.07, woodDark, { pos: [0, postH + 0.02, -hz] });
  box(group, 2.2, 0.08, 0.07, woodDark, { pos: [0, postH + 0.02, hz] });
  box(group, 0.07, 0.08, 1.9, woodDark, { pos: [-hx, postH + 0.02, 0] });
  box(group, 0.07, 0.08, 1.9, woodDark, { pos: [hx, postH + 0.02, 0] });
  // Rafter poles
  for (const rx of [-0.5, 0, 0.5]) {
    box(group, 0.05, 0.05, 1.9, wood, { pos: [rx, postH + 0.06, 0] });
  }

  // Sagging striped awning (curved plane with vertex displacement)
  const awW = 2.35;
  const awD = 2.05;
  const awGeo = new THREE.PlaneGeometry(awW, awD, 12, 10);
  const posAttr = awGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const yLocal = posAttr.getY(i);
    // Plane spans x:[-awW/2,awW/2], yLocal:[-awD/2,awD/2] -> world z after rotation
    const nx = x / (awW / 2);
    const nz = yLocal / (awD / 2);
    const edgeLift = 0.09 * Math.pow(Math.abs(nx), 2.2) + 0.07 * Math.pow(Math.abs(nz), 2.2);
    const sag = -0.17 * (1 - nx * nx) * (1 - 0.55 * nz * nz);
    const ripple = Math.sin(x * 7.0 + 0.6) * 0.022 * (1 - nz * nz);
    posAttr.setZ(i, edgeLift + sag + ripple);
  }
  awGeo.computeVertexNormals();
  const awning = addMesh(group, awGeo, cloth, {
    pos: [0, postH + 0.13, 0],
    rot: [-Math.PI / 2, 0, 0],
    name: 'BazaarAwning',
  });
  awning.castShadow = true;
  awning.receiveShadow = true;

  // Front hanging valance strips (alternating colors)
  const stripGeo = new THREE.PlaneGeometry(0.26, 0.42, 3, 4);
  for (let i = 0; i < 8; i++) {
    const sx = -1.05 + i * 0.3;
    const strip = addMesh(group, stripGeo, i % 2 === 0 ? clothTeal : clothRed, {
      pos: [sx, postH + 0.02 - 0.2, hz + 0.05],
      rot: [0, 0, (rng() - 0.5) * 0.06],
    });
    strip.castShadow = true;
  }
  // Side draped cloth panels (hanging towards ground)
  box(group, 0.025, 1.15, 1.3, clothRed, { pos: [-hx - 0.01, 1.4, 0.05], rot: [0, 0, 0.015] });
  box(group, 0.025, 0.95, 1.15, clothTeal, { pos: [hx + 0.01, 1.5, -0.05] });

  // Counter / display table
  const counterW = 1.9;
  const counterH = 0.8;
  const counterD = 0.62;
  const counterZ = 0.36;
  box(group, counterW, 0.07, counterD + 0.08, wood, { pos: [0, counterH, counterZ] });
  box(group, counterW - 0.16, 0.08, counterD - 0.08, woodDark, {
    pos: [0, counterH - 0.2, counterZ],
  });
  for (const lx of [-counterW / 2 + 0.1, counterW / 2 - 0.1]) {
    box(group, 0.08, counterH - 0.04, 0.08, woodDark, { pos: [lx, (counterH - 0.04) / 2, counterZ + counterD / 2 - 0.08] });
    box(group, 0.08, counterH - 0.04, 0.08, woodDark, { pos: [lx, (counterH - 0.04) / 2, counterZ - counterD / 2 + 0.08] });
  }
  // Front plank facing
  box(group, counterW - 0.12, 0.36, 0.035, wood, { pos: [0, 0.58, counterZ + counterD / 2 - 0.02] });
  box(group, counterW - 0.12, 0.16, 0.035, woodDark, { pos: [0, 0.24, counterZ + counterD / 2 - 0.02] });

  // Woven baskets on / around the counter
  const basketMatOuter = wicker;
  const basketMatInner = plainMaterial(fow, 0x5c452a, { roughness: 0.95, side: THREE.DoubleSide });
  const basketGeo = new THREE.CylinderGeometry(0.21, 0.15, 0.2, 14, 1, true);
  const basketBottoms: Array<{ x: number; y: number; z: number; r: number }> = [
    { x: -0.62, y: counterH + 0.14, z: counterZ, r: 0.98 },
    { x: 0.08, y: counterH + 0.15, z: counterZ - 0.05, r: 1.08 },
    { x: 0.7, y: 0.1, z: 0.85, r: 1.25 },
    { x: -0.66, y: 0.1, z: -0.05, r: 1.1 },
  ];
  const produceColors = [0xd04a2f, 0xe2a13a, 0x7fa341, 0x9c2f3a, 0xe6c25a];
  const produceMats = produceColors.map((c) => plainMaterial(fow, c, { roughness: 0.65 }));
  const produceGeo = new THREE.SphereGeometry(0.055, 8, 8);
  for (const b of basketBottoms) {
    const g = new THREE.Group();
    g.position.set(b.x, b.y, b.z);
    g.scale.setScalar(b.r);
    const outer = addMesh(g, basketGeo, basketMatOuter, { pos: [0, 0, 0] });
    outer.material = basketMatOuter;
    addMesh(g, basketGeo, basketMatInner, {
      pos: [0, 0.004, 0],
      scale: [0.94, 0.98, 0.94],
      cast: false,
    });
    addMesh(g, new THREE.CircleGeometry(0.15, 14), basketMatInner, {
      pos: [0, -0.095, 0],
      rot: [-Math.PI / 2, 0, 0],
      cast: false,
    });
    // rim torus
    addMesh(g, new THREE.TorusGeometry(0.21, 0.022, 6, 16), basketMatOuter, {
      pos: [0, 0.1, 0],
      rot: [Math.PI / 2, 0, 0],
    });
    // produce heaped inside
    for (let i = 0; i < 7; i++) {
      const ang = (i / 7) * Math.PI * 2 + rng() * 0.8;
      const rad = i === 0 ? 0 : 0.105;
      sphere(g, 0.058, produceMats[Math.floor(rng() * produceMats.length)], {
        pos: [Math.cos(ang) * rad, 0.075 + (i === 0 ? 0.035 : rng() * 0.02), Math.sin(ang) * rad],
        scale: [1, 1, 1],
        cast: false,
      });
    }
    group.add(g);
  }

  // Produce crates on the ground / counter
  const cratePositions: Array<{ x: number; y: number; z: number; rot: number }> = [
    { x: 0.55, y: 0.0, z: 0.92, rot: 0.15 },
    { x: -0.2, y: 0.0, z: 1.0, rot: -0.1 },
    { x: 0.42, y: counterH + 0.035, z: counterZ - 0.08, rot: 0.22 },
  ];
  const crateGeoW = 0.38;
  const crateH = 0.16;
  for (const cp of cratePositions) {
    const c = new THREE.Group();
    c.position.set(cp.x, cp.y, cp.z);
    c.rotation.y = cp.rot;
    box(c, crateGeoW, crateH, 0.28, wood, { pos: [0, crateH / 2, 0] });
    box(c, crateGeoW + 0.03, 0.035, 0.31, woodDark, { pos: [0, crateH - 0.015, 0] });
    box(c, crateGeoW + 0.03, 0.035, 0.31, woodDark, { pos: [0, 0.02, 0] });
    for (let i = 0; i < 9; i++) {
      const px = (rng() - 0.5) * 0.27;
      const pz = (rng() - 0.5) * 0.17;
      sphere(c, 0.05, produceMats[Math.floor(rng() * produceMats.length)], {
        pos: [px, crateH + 0.02 + rng() * 0.025, pz],
        cast: false,
      });
    }
    group.add(c);
  }

  // Hanging rugs / cloth strips on the rear crossbeam
  const rugGeo = new THREE.PlaneGeometry(0.42, 1.15, 3, 6);
  const rugs: Array<{ x: number; mat: THREE.Material; len: number; z: number }> = [
    { x: -0.58, mat: clothRed, len: 1.05, z: -hz + 0.06 },
    { x: -0.06, mat: cloth, len: 1.25, z: -hz + 0.06 },
    { x: 0.48, mat: clothTeal, len: 0.95, z: -hz + 0.06 },
  ];
  for (const r of rugs) {
    const m = addMesh(group, rugGeo, r.mat, {
      pos: [r.x, postH - r.len / 2 + 0.02, r.z],
      scale: [1, r.len / 1.15, 1],
    });
    m.castShadow = true;
  }

  // Lantern hanging at front-left of the awning
  const lantern = new THREE.Group();
  lantern.position.set(-0.72, postH - 0.14, hz + 0.02);
  cyl(lantern, 0.008, 0.008, 0.24, steel, { pos: [0, 0.04, 0], seg: 6 });
  cyl(lantern, 0.075, 0.09, 0.06, brass, { pos: [0, -0.1, 0], seg: 8 });
  cyl(lantern, 0.062, 0.062, 0.16, lanternGlass, { pos: [0, -0.2, 0], seg: 8 });
  cyl(lantern, 0.09, 0.07, 0.05, brass, { pos: [0, -0.3, 0], seg: 8 });
  addMesh(lantern, new THREE.TorusGeometry(0.05, 0.008, 5, 10), brass, {
    pos: [0, -0.34, 0],
    rot: [Math.PI / 2, 0, 0],
  });
  group.add(lantern);

  // Small warm fill light (cheap, no shadow)
  const light = new THREE.PointLight(0xffb45a, 1.3, 4.2, 2);
  light.position.set(-0.72, postH - 0.34, hz + 0.02);
  group.add(light);

  setShadows(group, true, true);
  awning.castShadow = true;
  awning.receiveShadow = true;
  return group;
}

// ============================================================================
// AMMO CRATE
// ============================================================================

export function createAmmoCrate(registry: TextureRegistry, fow: FogOfWarAPI): THREE.Group {
  const group = new THREE.Group();
  group.name = 'AmmoCrate';

  const wood = makeMaterial(registry, 'wood_plank', fow, { color: 0x9d8558, normalScale: 1.25 });
  const woodDark = makeMaterial(registry, 'wood_plank', fow, { color: 0x5a452c, normalScale: 1.25 });
  const steel = plainMaterial(fow, 0x3b3f42, { roughness: 0.45, metalness: 0.8 });
  const latch = plainMaterial(fow, 0x8b8f92, { roughness: 0.35, metalness: 0.9 });
  const greenPaint = plainMaterial(fow, 0x3d6b3a, {
    roughness: 0.75,
    emissive: 0x163015,
    emissiveIntensity: 0.55,
  });
  const stencilWhite = plainMaterial(fow, 0xd9d5b8, { roughness: 0.8 });

  const W = 1.05;
  const H = 0.62;
  const D = 0.68;

  // Core box body
  box(group, W, H, D, wood, { pos: [0, H / 2, 0], name: 'AmmoCrateBody' });

  // Raised slats on front/back faces
  const slatCount = 4;
  for (let i = 0; i < slatCount; i++) {
    const y = 0.1 + i * ((H - 0.18) / (slatCount - 1));
    for (const sz of [-1, 1]) {
      box(group, W - 0.1, 0.075, 0.028, wood, { pos: [0, y, sz * (D / 2 + 0.012)] });
      // gap shadow strips
      box(group, W - 0.14, 0.012, 0.006, plainMaterial(fow, 0x1d1710, { roughness: 1 }), {
        pos: [0, y + 0.05, sz * (D / 2 + 0.026)],
        cast: false,
      });
    }
  }
  // Slats on ends
  for (const sx of [-1, 1]) {
    box(group, 0.028, 0.085, D - 0.1, wood, { pos: [sx * (W / 2 + 0.012), 0.16, 0] });
    box(group, 0.028, 0.085, D - 0.1, wood, { pos: [sx * (W / 2 + 0.012), H - 0.16, 0] });
  }
  // Lid with slats
  box(group, W + 0.04, 0.055, D + 0.04, woodDark, { pos: [0, H + 0.028, 0] });
  for (const lz of [-0.22, 0, 0.22]) {
    box(group, W + 0.06, 0.03, 0.12, wood, { pos: [0, H + 0.066, lz] });
  }
  // Lid top handle (folded steel)
  for (const hx of [-0.13, 0.13]) {
    box(group, 0.025, 0.075, 0.025, steel, { pos: [hx, H + 0.11, 0] });
  }
  box(group, 0.29, 0.025, 0.03, latch, { pos: [0, H + 0.145, 0] });

  // Steel corner brackets (4 vertical + top rim)
  const cornerGeo = new THREE.BoxGeometry(0.065, H + 0.02, 0.065);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      addMesh(group, cornerGeo, steel, {
        pos: [sx * (W / 2 - 0.02), H / 2, sz * (D / 2 - 0.02)],
      });
      box(group, 0.085, 0.045, 0.085, steel, {
        pos: [sx * (W / 2 - 0.02), H + 0.06, sz * (D / 2 - 0.02)],
      });
      box(group, 0.085, 0.045, 0.085, steel, {
        pos: [sx * (W / 2 - 0.02), 0.022, sz * (D / 2 - 0.02)],
      });
    }
  }
  // Steel banding straps front/back
  for (const bx of [-0.32, 0.32]) {
    box(group, 0.05, 0.018, D + 0.06, steel, { pos: [bx, H + 0.062, 0] });
    box(group, 0.05, H + 0.02, 0.012, steel, { pos: [bx, H / 2, D / 2 + 0.035] });
    box(group, 0.05, H + 0.02, 0.012, steel, { pos: [bx, H / 2, -D / 2 - 0.035] });
  }
  // Front latches
  for (const lx of [-0.18, 0.18]) {
    box(group, 0.08, 0.13, 0.025, latch, { pos: [lx, H - 0.03, D / 2 + 0.042] });
    box(group, 0.05, 0.05, 0.035, steel, { pos: [lx, H - 0.075, D / 2 + 0.052] });
  }
  // Side rope/steel carry handles
  for (const sx of [-1, 1]) {
    for (const hz of [-0.15, 0.15]) {
      box(group, 0.03, 0.06, 0.03, latch, { pos: [sx * (W / 2 + 0.04), H * 0.62, hz] });
    }
    box(group, 0.03, 0.03, 0.34, latch, { pos: [sx * (W / 2 + 0.06), H * 0.62, 0] });
  }

  // Green ammo markings on front + top
  box(group, 0.4, 0.19, 0.01, greenPaint, {
    pos: [0, H * 0.62, D / 2 + 0.035],
    cast: false,
  });
  box(group, 0.3, 0.035, 0.012, stencilWhite, {
    pos: [0, H * 0.66, D / 2 + 0.041],
    cast: false,
  });
  box(group, 0.22, 0.03, 0.012, stencilWhite, {
    pos: [0, H * 0.58, D / 2 + 0.041],
    cast: false,
  });
  // small red stripe (tracer indicator)
  box(group, 0.08, 0.07, 0.012, plainMaterial(fow, 0xb43a2c, { roughness: 0.8 }), {
    pos: [0.27, H * 0.62, D / 2 + 0.041],
    cast: false,
  });
  // Top green marking panel
  box(group, 0.36, 0.01, 0.2, greenPaint, { pos: [-0.06, H + 0.083, 0.01], cast: false });
  for (let i = 0; i < 3; i++) {
    box(group, 0.2 - i * 0.04, 0.011, 0.028, stencilWhite, {
      pos: [-0.06, H + 0.085, -0.04 + i * 0.05],
      cast: false,
    });
  }

  setShadows(group, true, true);
  return group;
}

// ============================================================================
// SANDBAG WALL
// ============================================================================

export function createSandbagWall(registry: TextureRegistry, fow: FogOfWarAPI): THREE.Group {
  const group = new THREE.Group();
  group.name = 'SandbagWall';
  const rng = mulberry32(0x5a4db46);

  const burlap = makeMaterial(registry, 'burlap_sandbag', fow, { normalScale: 1.35 });
  const burlapTan = makeMaterial(registry, 'burlap_sandbag', fow, {
    color: 0xd6c19a,
    normalScale: 1.35,
  });
  const burlapDark = makeMaterial(registry, 'burlap_sandbag', fow, {
    color: 0xb8a37c,
    normalScale: 1.35,
  });
  const bagMats = [burlap, burlapTan, burlapDark];

  // Capsule lying along local X: rotate Z by PI/2. Radius 0.21, length 0.42 -> ~0.84 long.
  const bagGeo = new THREE.CapsuleGeometry(0.21, 0.42, 5, 10);
  const bagLen = 0.92; // spacing along X before overlap
  const layerH = 0.3;
  const layerD = 0.34;

  const layers: Array<{ count: number; zShift: number; xShift: number }> = [
    { count: 4, zShift: 0, xShift: -0.09 },
    { count: 4, zShift: 0, xShift: 0.09 },
    { count: 3, zShift: 0.02, xShift: 0 },
  ];

  for (let l = 0; l < layers.length; l++) {
    const layer = layers[l];
    const totalW = (layer.count - 1) * bagLen * 0.62;
    for (let i = 0; i < layer.count; i++) {
      const x = -totalW / 2 + i * bagLen * 0.62 + (layer.xShift * 0.6) + (rng() - 0.5) * 0.07;
      const z = layer.zShift + (i % 2 === 0 ? -1 : 1) * 0.045 + (rng() - 0.5) * 0.05;
      const y = layerH * 0.5 + l * layerH * 0.86 + (rng() - 0.5) * 0.025;
      const roll = (rng() - 0.5) * 0.14;
      const yaw = (rng() - 0.5) * 0.16;
      const lenScale = 1.02 + (rng() - 0.5) * 0.1;
      const fat = 0.9 + (rng() - 0.5) * 0.12;
      const mat = bagMats[(i + l) % bagMats.length];
      const bag = addMesh(group, bagGeo, mat, {
        pos: [x, y, z],
        rot: [0, yaw, Math.PI / 2 + roll],
        scale: [fat, lenScale, 0.92 * fat],
      });
      bag.name = `Sandbag_${l}_${i}`;
    }
    // Front row of bags gives thickness to the wall
    const frontCount = layer.count;
    const frontW = (frontCount - 1) * bagLen * 0.62;
    for (let i = 0; i < frontCount; i++) {
      const x = -frontW / 2 + i * bagLen * 0.62 + (layer.xShift * 0.6) + (rng() - 0.5) * 0.09;
      const z = layer.zShift + (l % 2 === 0 ? 1 : -1) * 0.29 + (rng() - 0.5) * 0.04;
      const y = layerH * 0.44 + l * layerH * 0.84 + (rng() - 0.5) * 0.02;
      const bag = addMesh(group, bagGeo, bagMats[(i + l + 1) % bagMats.length], {
        pos: [x, y, z],
        rot: [0, (rng() - 0.5) * 0.12, Math.PI / 2 + (rng() - 0.5) * 0.1],
        scale: [0.92, 1.0 + (rng() - 0.5) * 0.08, 0.86],
      });
      bag.name = `SandbagFront_${l}_${i}`;
    }
  }

  // Loose top bag straddling the ridge for organic silhouette
  addMesh(group, bagGeo, burlapTan, {
    pos: [0.12, layerH * 3 * 0.86 + 0.05, 0.08],
    rot: [0.08, 0.22, Math.PI / 2 + 0.05],
    scale: [0.88, 0.95, 0.85],
  });
  // Spilled sand at base (flattened cone-ish)
  addMesh(
    group,
    new THREE.ConeGeometry(0.34, 0.11, 12),
    plainMaterial(fow, 0xbfa77c, { roughness: 1 }),
    { pos: [-0.55, 0.045, 0.42], scale: [1.25, 1, 0.75], cast: false }
  );
  void layerD;

  setShadows(group, true, true);
  return group;
}

// ============================================================================
// JERSEY BARRIER
// ============================================================================

export function createJerseyBarrier(registry: TextureRegistry, fow: FogOfWarAPI): THREE.Group {
  const group = new THREE.Group();
  group.name = 'JerseyBarrier';
  const rng = mulberry32(0x1e25e7);

  const concrete = makeMaterial(registry, 'reinforced_concrete', fow, {
    color: 0xb9b5aa,
    normalScale: 1.25,
  });
  const concreteDark = makeMaterial(registry, 'reinforced_concrete', fow, {
    color: 0x8c897e,
    normalScale: 1.25,
  });
  const grime = plainMaterial(fow, 0x544f42, { roughness: 1 });
  const yellow = plainMaterial(fow, 0xd0a630, { roughness: 0.8 });
  const steel = plainMaterial(fow, 0x5a5e61, { roughness: 0.5, metalness: 0.8 });

  // Extruded jersey profile along X. Shape drawn in (z,y) then mapped.
  // We build shape in XY (x = across barrier depth, y = height) and extrude along Z, then rotate Y by PI/2.
  const shape = new THREE.Shape();
  const halfBase = 0.36;
  const halfMid = 0.22;
  const topHalf = 0.1;
  const h = 1.0;
  shape.moveTo(-halfBase, 0);
  shape.lineTo(halfBase, 0);
  shape.lineTo(halfBase, 0.16);
  shape.lineTo(halfMid, 0.34);
  shape.lineTo(topHalf, h - 0.06);
  shape.quadraticCurveTo(topHalf, h, topHalf - 0.06, h);
  shape.lineTo(-topHalf + 0.06, h);
  shape.quadraticCurveTo(-topHalf, h, -topHalf, h - 0.06);
  shape.lineTo(-halfMid, 0.34);
  shape.lineTo(-halfBase, 0.16);
  shape.closePath();

  const L = 2.05;
  const bevel = 0.035;
  const extrude = new THREE.ExtrudeGeometry(shape, {
    depth: L - bevel * 2,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 2,
    steps: 1,
  });
  // Extruded along +Z from 0..depth; center it, rotate so length runs along X.
  extrude.translate(0, 0, -(L - bevel * 2) / 2);
  extrude.rotateY(Math.PI / 2);
  extrude.computeVertexNormals();
  const body = addMesh(group, extrude, concrete, { name: 'JerseyBarrierBody' });
  body.castShadow = true;
  body.receiveShadow = true;

  // End shoes / lifting loops
  for (const ex of [-L / 2 + 0.22, L / 2 - 0.22]) {
    addMesh(group, new THREE.TorusGeometry(0.055, 0.016, 6, 12, Math.PI), steel, {
      pos: [ex, h + 0.005, 0],
      rot: [0, Math.PI / 2, 0],
    });
  }
  // Darker base plinth strips to break silhouette + hide seam
  box(group, L - 0.1, 0.05, 0.68, concreteDark, { pos: [0, 0.026, 0], cast: false });
  // Grime band + scrape marks/stains along the lower base
  for (let i = 0; i < 14; i++) {
    const gx = (rng() - 0.5) * (L - 0.35);
    const gz = (rng() > 0.5 ? 1 : -1) * (halfBase + 0.004);
    const gh = 0.07 + rng() * 0.16;
    box(group, 0.12 + rng() * 0.22, gh, 0.006, grime, {
      pos: [gx, 0.03 + gh / 2, gz],
      cast: false,
    });
  }
  // Top edge grime streaks
  for (let i = 0; i < 5; i++) {
    const gx = (rng() - 0.5) * (L - 0.6);
    box(group, 0.05 + rng() * 0.06, 0.22 + rng() * 0.2, 0.012, grime, {
      pos: [gx, h - 0.17, halfBase * 0.35],
      rot: [0, 0, 0],
      cast: false,
    });
  }
  // Faded hazard stripe on one upper side
  box(group, 0.55, 0.085, 0.008, yellow, { pos: [-0.42, 0.6, halfMid * 0.62 + 0.035], cast: false });
  box(group, 0.16, 0.085, 0.009, concrete, { pos: [-0.3, 0.6, halfMid * 0.62 + 0.04], cast: false });
  box(group, 0.085, 0.085, 0.009, concrete, { pos: [-0.52, 0.6, halfMid * 0.62 + 0.04], cast: false });
  // Reflective marker plate
  box(group, 0.14, 0.1, 0.01, plainMaterial(fow, 0xd9d2bd, { roughness: 0.5 }), {
    pos: [0.58, 0.66, halfMid * 0.62 + 0.038],
    cast: false,
  });

  setShadows(group, true, true);
  return group;
}

// ============================================================================
// COMPOUND FURNITURE
// ============================================================================

function buildDesk(registry: TextureRegistry, fow: FogOfWarAPI): THREE.Group {
  const g = new THREE.Group();
  g.name = 'CompoundDesk';
  const rng = mulberry32(0xde5c01);

  const wood = makeMaterial(registry, 'wood_plank', fow, { color: 0x8a6a47, normalScale: 1.15 });
  const steel = plainMaterial(fow, 0x4e5558, { roughness: 0.48, metalness: 0.78 });
  const steelDark = plainMaterial(fow, 0x33383b, { roughness: 0.55, metalness: 0.72 });
  const paper = plainMaterial(fow, 0xe4dcc4, { roughness: 0.95 });
  const paperInk = plainMaterial(fow, 0x3a3a36, { roughness: 0.9 });
  const olive = plainMaterial(fow, 0x4a5634, { roughness: 0.65, metalness: 0.2 });
  const black = plainMaterial(fow, 0x1b1d1e, { roughness: 0.55, metalness: 0.35 });
  const ledRed = plainMaterial(fow, 0xff5a3c, {
    roughness: 0.3,
    emissive: 0xff3a20,
    emissiveIntensity: 2.0,
  });
  const ledGreen = plainMaterial(fow, 0x66e07a, {
    roughness: 0.3,
    emissive: 0x35d257,
    emissiveIntensity: 1.8,
  });
  const chairVinyl = plainMaterial(fow, 0x2f3538, { roughness: 0.6 });

  // Steel desk: top 1.65 x 0.75, height 0.78
  const W = 1.65;
  const H = 0.78;
  const D = 0.78;
  box(g, W, 0.055, D, wood, { pos: [0, H, 0], name: 'DeskTop' });
  box(g, W + 0.03, 0.035, D + 0.03, steel, { pos: [0, H - 0.045, 0] });
  // Drawer pedestal on the right
  box(g, 0.46, 0.62, D - 0.1, steel, { pos: [W / 2 - 0.28, 0.44, 0] });
  for (let i = 0; i < 3; i++) {
    const dy = 0.63 - i * 0.19;
    box(g, 0.4, 0.155, 0.02, steelDark, { pos: [W / 2 - 0.28, dy, D / 2 - 0.04] });
    box(g, 0.16, 0.022, 0.03, plainMaterial(fow, 0x9aa0a2, { roughness: 0.35, metalness: 0.9 }), {
      pos: [W / 2 - 0.28, dy, D / 2 - 0.02],
    });
  }
  // Left steel legs + modesty panel
  for (const lz of [-D / 2 + 0.08, D / 2 - 0.08]) {
    box(g, 0.06, H - 0.06, 0.06, steel, { pos: [-W / 2 + 0.1, (H - 0.06) / 2, lz] });
  }
  box(g, 0.035, 0.45, D - 0.24, steelDark, { pos: [-W / 2 + 0.1, 0.52, 0] });
  box(g, 0.04, 0.035, D - 0.1, steelDark, { pos: [-W / 2 + 0.1, 0.16, 0] });

  // Scattered papers on the desktop
  const paperGeo = new THREE.PlaneGeometry(0.25, 0.34);
  const papers: Array<{ x: number; z: number; r: number; y: number }> = [
    { x: -0.5, z: 0.08, r: 0.18, y: H + 0.032 },
    { x: -0.24, z: -0.06, r: -0.22, y: H + 0.034 },
    { x: 0.1, z: 0.16, r: 0.4, y: H + 0.032 },
    { x: 0.34, z: 0.02, r: -0.1, y: H + 0.036 },
    { x: 0.46, z: 0.24, r: 0.62, y: H + 0.034 },
  ];
  for (const p of papers) {
    addMesh(g, paperGeo, paper, { pos: [p.x, p.y, p.z], rot: [-Math.PI / 2, 0, p.r], cast: false });
    // "text lines" on each sheet
    for (let li = 0; li < 4; li++) {
      const off = (rng() - 0.5) * 0.02;
      box(
        g,
        0.13 + rng() * 0.07,
        0.004,
        0.012,
        paperInk,
        {
          pos: [
            p.x + Math.cos(p.r) * off - Math.sin(p.r) * (0.08 - li * 0.05),
            p.y + 0.004,
            p.z + Math.sin(p.r) * off + Math.cos(p.r) * (0.08 - li * 0.05),
          ],
          rot: [0, -p.r + Math.PI / 2, 0],
          cast: false,
        }
      );
    }
  }
  // Stacked folders / binders
  box(g, 0.3, 0.045, 0.23, olive, { pos: [-0.08, H + 0.06, -0.17], rot: [0, 0.12, 0] });
  box(g, 0.28, 0.035, 0.22, plainMaterial(fow, 0x7a6a4a, { roughness: 0.9 }), {
    pos: [-0.06, H + 0.1, -0.16],
    rot: [0, -0.08, 0],
  });

  // Field radio (olive box with dial, speaker grill, antenna, LEDs)
  const radio = new THREE.Group();
  radio.position.set(0.48, H + 0.03, -0.12);
  radio.rotation.y = -0.18;
  box(radio, 0.38, 0.25, 0.17, olive, { pos: [0, 0.125, 0] });
  box(radio, 0.36, 0.04, 0.16, black, { pos: [0, 0.02, 0] });
  box(radio, 0.15, 0.1, 0.012, black, { pos: [-0.08, 0.15, 0.091] });
  for (let i = 0; i < 5; i++) {
    box(radio, 0.13, 0.008, 0.016, olive, { pos: [-0.08, 0.118 + i * 0.017, 0.094], cast: false });
  }
  for (let i = 0; i < 2; i++) {
    cyl(radio, 0.032, 0.032, 0.035, black, {
      pos: [0.07 + i * 0.095, 0.16, 0.095],
      rot: [Math.PI / 2, 0, 0],
      seg: 10,
    });
  }
  box(radio, 0.055, 0.03, 0.015, ledRed, { pos: [0.09, 0.062, 0.09], cast: false });
  box(radio, 0.035, 0.03, 0.015, ledGreen, { pos: [0.145, 0.062, 0.09], cast: false });
  // Handset
  box(radio, 0.07, 0.2, 0.06, black, { pos: [-0.245, 0.14, 0.02], rot: [0, 0, 0.06] });
  addMesh(radio, new THREE.TorusGeometry(0.085, 0.012, 5, 12), black, {
    pos: [-0.24, 0.09, 0.04],
    rot: [Math.PI / 2, 0.3, 0],
  });
  // Whip antenna
  cyl(radio, 0.008, 0.012, 0.85, black, { pos: [0.14, 0.66, -0.05], seg: 6 });
  g.add(radio);

  // Desk lamp (small articulated arm) — adds a tiny warm accent
  const lamp = new THREE.Group();
  lamp.position.set(-0.66, H + 0.03, -0.22);
  cyl(lamp, 0.07, 0.085, 0.03, steelDark, { pos: [0, 0.015, 0], seg: 12 });
  cyl(lamp, 0.014, 0.014, 0.34, steel, { pos: [0.03, 0.19, 0], rot: [0, 0, -0.18], seg: 8 });
  cyl(lamp, 0.014, 0.014, 0.2, steel, { pos: [0.15, 0.36, 0], rot: [0, 0, -1.0], seg: 8 });
  addMesh(lamp, new THREE.ConeGeometry(0.085, 0.11, 12, 1, true), plainMaterial(fow, 0x3d6b4b, {
    roughness: 0.5,
    metalness: 0.4,
    side: THREE.DoubleSide,
  }), { pos: [0.22, 0.31, 0], rot: [0, 0, -0.55] });
  sphere(lamp, 0.04, plainMaterial(fow, 0xfff0c0, {
    roughness: 0.3,
    emissive: 0xffd88a,
    emissiveIntensity: 1.6,
  }), { pos: [0.235, 0.275, 0], cast: false });
  g.add(lamp);

  // Chair tucked behind the desk (facing +Z toward desk front)
  const chair = new THREE.Group();
  chair.position.set(-0.15, 0, -0.92);
  chair.rotation.y = 0.12;
  // seat
  box(chair, 0.46, 0.06, 0.45, chairVinyl, { pos: [0, 0.46, 0] });
  // backrest
  box(chair, 0.44, 0.44, 0.055, chairVinyl, { pos: [0, 0.74, -0.21], rot: [-0.1, 0, 0] });
  // metal frame/legs
  cyl(chair, 0.03, 0.03, 0.42, steelDark, { pos: [0, 0.23, 0], seg: 8 });
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + 0.3;
    box(chair, 0.055, 0.035, 0.3, steelDark, {
      pos: [Math.sin(a) * 0.15, 0.05, Math.cos(a) * 0.15],
      rot: [0, a, 0],
    });
    sphere(chair, 0.035, black, {
      pos: [Math.sin(a) * 0.28, 0.035, Math.cos(a) * 0.28],
      cast: false,
    });
  }
  g.add(chair);

  // Waste bin next to desk
  cyl(g, 0.15, 0.12, 0.34, steelDark, { pos: [1.02, 0.17, 0.1], seg: 12, open: true });
  cyl(g, 0.12, 0.12, 0.015, steelDark, { pos: [1.02, 0.012, 0.1], seg: 12, open: false });
  sphere(g, 0.06, paper, { pos: [1.0, 0.33, 0.06], cast: false });

  setShadows(g, true, true);
  return g;
}

function buildRug(registry: TextureRegistry, fow: FogOfWarAPI): THREE.Group {
  const g = new THREE.Group();
  g.name = 'CompoundRug';
  const rng = mulberry32(0x2a6c33);
  void rng;
  const cloth = makeMaterial(registry, 'bazaar_cloth', fow, {
    roughness: 0.98,
    normalScale: 0.9,
  });
  const clothCrimson = makeMaterial(registry, 'bazaar_cloth', fow, {
    color: 0xb5523f,
    roughness: 0.98,
  });
  const clothNavy = makeMaterial(registry, 'bazaar_cloth', fow, {
    color: 0x41506b,
    roughness: 0.98,
  });
  const clothGold = makeMaterial(registry, 'bazaar_cloth', fow, {
    color: 0xc9a45a,
    roughness: 0.98,
  });
  const fringe = plainMaterial(fow, 0xd9cfae, { roughness: 1.0 });

  // Main cloth slab with slight thickness, 2.1 x 1.4
  const W = 2.1;
  const D = 1.4;
  box(g, W, 0.035, D, cloth, { pos: [0, 0.022, 0], name: 'RugMain' });
  // Border frame bands
  const bw = 0.14;
  box(g, W - 0.08, 0.012, bw, clothNavy, { pos: [0, 0.044, -D / 2 + bw / 2 + 0.04], cast: false });
  box(g, W - 0.08, 0.012, bw, clothNavy, { pos: [0, 0.044, D / 2 - bw / 2 - 0.04], cast: false });
  box(g, bw, 0.012, D - 0.08 - bw * 2, clothNavy, { pos: [-W / 2 + bw / 2 + 0.04, 0.044, 0], cast: false });
  box(g, bw, 0.012, D - 0.08 - bw * 2, clothNavy, { pos: [W / 2 - bw / 2 - 0.04, 0.044, 0], cast: false });
  // Inner field
  box(g, W - 0.56, 0.01, D - 0.56, clothCrimson, { pos: [0, 0.043, 0], cast: false });
  // Central medallion (diamond) stacked in gold/navy/crimson
  const diamond = (sx: number, sz: number, mat: THREE.Material, y: number) => {
    box(g, sx, 0.01, sz, mat, { pos: [0, y, 0], rot: [0, Math.PI / 4, 0], cast: false });
  };
  diamond(0.72, 0.72, clothGold, 0.049);
  diamond(0.56, 0.56, clothNavy, 0.052);
  diamond(0.4, 0.4, clothCrimson, 0.055);
  diamond(0.22, 0.22, clothGold, 0.058);
  // Corner motifs
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      box(g, 0.26, 0.01, 0.26, clothGold, {
        pos: [sx * 0.72, 0.048, sz * 0.42],
        rot: [0, Math.PI / 4, 0],
        cast: false,
      });
      box(g, 0.14, 0.011, 0.14, clothNavy, {
        pos: [sx * 0.72, 0.05, sz * 0.42],
        rot: [0, Math.PI / 4, 0],
        cast: false,
      });
    }
  }
  // Side stripes on the field
  for (const sz of [-1, 1]) {
    box(g, W - 0.9, 0.01, 0.045, clothGold, { pos: [0, 0.047, sz * 0.47], cast: false });
  }
  // Slight fold/ripple at one corner: a lifted wedge to break the flat plane
  box(g, 0.3, 0.018, 0.5, clothCrimson, {
    pos: [W / 2 - 0.22, 0.05, 0.2],
    rot: [0, 0.04, 0.1],
    cast: false,
  });
  // Fringe tassels along the two short ends
  const tasselGeo = new THREE.BoxGeometry(0.022, 0.008, 0.12);
  for (const sx of [-1, 1]) {
    for (let i = 0; i < 22; i++) {
      const z = -D / 2 + 0.05 + i * ((D - 0.1) / 21);
      addMesh(g, tasselGeo, fringe, {
        pos: [sx * (W / 2 + 0.056), 0.012, z],
        rot: [0, (rng() - 0.5) * 0.14, 0],
        cast: false,
      });
    }
  }

  setShadows(g, true, true);
  return g;
}

function buildWeaponRack(registry: TextureRegistry, fow: FogOfWarAPI): THREE.Group {
  const g = new THREE.Group();
  g.name = 'CompoundWeaponRack';

  const wood = makeMaterial(registry, 'wood_plank', fow, { color: 0x6f573b, normalScale: 1.2 });
  const steel = plainMaterial(fow, 0x474d50, { roughness: 0.45, metalness: 0.8 });
  const steelDark = plainMaterial(fow, 0x2c3134, { roughness: 0.55, metalness: 0.7 });
  const gunmetal = plainMaterial(fow, 0x25292b, { roughness: 0.42, metalness: 0.85 });
  const woodGun = plainMaterial(fow, 0x6a4728, { roughness: 0.62, metalness: 0.05 });
  const bakelite = plainMaterial(fow, 0x3a2c22, { roughness: 0.55, metalness: 0.1 });
  const oliveBox = plainMaterial(fow, 0x4c5635, { roughness: 0.75 });
  const brass = plainMaterial(fow, 0xb8913d, { roughness: 0.4, metalness: 0.85 });
  const label = plainMaterial(fow, 0xd5cdb2, { roughness: 0.9 });

  const W = 1.9;
  const H = 1.72;
  const D = 0.46;

  // Frame: two A-frame-ish uprights + back panel slats
  for (const sx of [-1, 1]) {
    box(g, 0.075, 0.09, D + 0.08, steel, { pos: [sx * (W / 2 - 0.12), 0.045, 0] });
    for (const sz of [-1, 1]) {
      box(g, 0.06, H, 0.06, steel, { pos: [sx * (W / 2 - 0.12), H / 2, sz * (D / 2 - 0.06)] });
    }
    // side cross brace
    box(g, 0.045, 1.15, 0.045, steelDark, {
      pos: [sx * (W / 2 - 0.12), 0.72, 0.14],
      rot: [0.22, 0, 0],
    });
    box(g, 0.045, 1.15, 0.045, steelDark, {
      pos: [sx * (W / 2 - 0.12), 0.72, -0.14],
      rot: [-0.22, 0, 0],
    });
  }
  // Horizontal beams
  for (const y of [0.32, 0.92, 1.56]) {
    box(g, W, 0.06, 0.06, steel, { pos: [0, y, D / 2 - 0.06] });
    box(g, W, 0.06, 0.06, steel, { pos: [0, y, -D / 2 + 0.06] });
  }
  // Back wood slat panel
  for (let i = 0; i < 5; i++) {
    box(g, W - 0.28, 0.15, 0.028, wood, {
      pos: [0, 0.42 + i * 0.26, -D / 2 + 0.03],
    });
  }
  // Small shelf at bottom for ammo cans
  box(g, W - 0.3, 0.04, D - 0.06, wood, { pos: [0, 0.38, 0] });

  // AK silhouette builder (lying in XY plane, barrel pointing +X, displayed flat facing +Z)
  const akProfile = (): THREE.Shape => {
    const s = new THREE.Shape();
    // Stock (right-to-left along the top of the gun, origin at receiver front-bottom)
    s.moveTo(-0.04, 0);
    s.lineTo(0.28, 0);
    s.lineTo(0.33, 0.035);
    s.lineTo(0.52, 0.035);
    s.lineTo(0.52, 0.062);
    s.lineTo(0.62, 0.062);
    s.lineTo(0.62, 0.085);
    s.lineTo(0.74, 0.085);
    s.lineTo(0.74, 0.1);
    s.lineTo(0.62, 0.1);
    s.lineTo(0.62, 0.12);
    s.lineTo(0.36, 0.125);
    s.lineTo(0.34, 0.16);
    s.lineTo(0.3, 0.16);
    s.lineTo(0.26, 0.13);
    s.lineTo(0.12, 0.135);
    s.lineTo(0.06, 0.12);
    s.lineTo(-0.04, 0.11);
    s.lineTo(-0.3, 0.1);
    s.lineTo(-0.44, 0.075);
    s.lineTo(-0.48, 0.0);
    s.lineTo(-0.36, 0.0);
    s.lineTo(-0.3, 0.03);
    s.lineTo(-0.06, 0.015);
    s.closePath();
    // Magazine curved down-forward
    s.moveTo(0.1, 0.0);
    s.lineTo(0.2, 0.0);
    s.quadraticCurveTo(0.24, -0.11, 0.31, -0.24);
    s.lineTo(0.22, -0.27);
    s.quadraticCurveTo(0.15, -0.14, 0.06, -0.04);
    s.closePath();
    // Pistol grip
    s.moveTo(-0.09, 0.0);
    s.lineTo(0.0, 0.0);
    s.lineTo(-0.03, -0.13);
    s.lineTo(-0.11, -0.13);
    s.closePath();
    return s;
  };

  const akGeo = new THREE.ExtrudeGeometry(akProfile(), {
    depth: 0.035,
    bevelEnabled: true,
    bevelThickness: 0.008,
    bevelSize: 0.006,
    bevelSegments: 1,
    steps: 1,
  });
  akGeo.translate(0, 0, -0.0175);
  akGeo.computeVertexNormals();

  // Three AKs mounted on the rack face with slight individual tilt/yaw
  const gunXs = [-0.56, 0.0, 0.56];
  gunXs.forEach((gx, idx) => {
    const gun = new THREE.Group();
    gun.position.set(gx, 1.0 + (idx === 1 ? 0.05 : 0), D / 2 - 0.03);
    gun.rotation.y = (idx - 1) * -0.1;
    gun.rotation.z = idx === 0 ? 0.035 : idx === 2 ? -0.03 : 0;
    addMesh(gun, akGeo, idx === 1 ? gunmetal : steelDark, { pos: [0, 0, 0] });
    // Wooden stock + handguard overlay pieces
    box(gun, 0.3, 0.07, 0.05, woodGun, { pos: [-0.3, 0.054, 0] });
    box(gun, 0.16, 0.06, 0.052, woodGun, { pos: [0.43, 0.09, 0] });
    // Grip overlay
    box(gun, 0.075, 0.11, 0.055, bakelite, {
      pos: [-0.055, -0.065, 0],
      rot: [0, 0, 0.18],
    });
    // Front sight nub
    box(gun, 0.02, 0.035, 0.03, gunmetal, { pos: [0.715, 0.105, 0] });
    g.add(gun);
  });

  // Pegs / hooks holding the rifles
  for (const gx of gunXs) {
    for (const py of [1.06, 1.32]) {
      box(g, 0.035, 0.035, 0.12, steel, { pos: [gx - 0.3, py, D / 2 - 0.02] });
    }
  }

  // Lower shelf: ammo cans + magazines
  for (let i = 0; i < 3; i++) {
    const cx = -0.55 + i * 0.38;
    box(g, 0.3, 0.22, 0.24, oliveBox, { pos: [cx, 0.51, 0.0] });
    box(g, 0.32, 0.03, 0.26, steelDark, { pos: [cx, 0.63, 0.0] });
    box(g, 0.16, 0.07, 0.015, label, { pos: [cx, 0.53, 0.126], cast: false });
    box(g, 0.06, 0.09, 0.02, steel, { pos: [cx, 0.56, 0.132], cast: false });
  }
  // Spare magazines stacked upright
  for (let i = 0; i < 4; i++) {
    box(g, 0.055, 0.24, 0.09, gunmetal, {
      pos: [0.72 + i * 0.065, 0.52, 0.05],
      rot: [0.0, 0, 0.08],
    });
  }
  // Top shelf: two helmet silhouettes + rolled tarp
  sphere(g, 0.135, oliveBox, {
    pos: [-0.55, 1.62, 0.02],
    scale: [1.05, 0.72, 1.1],
  });
  box(g, 0.24, 0.025, 0.06, oliveBox, { pos: [-0.55, 1.665, 0.02] });
  sphere(g, 0.135, oliveBox, {
    pos: [-0.2, 1.62, 0.02],
    scale: [1.05, 0.72, 1.1],
  });
  box(g, 0.24, 0.025, 0.06, oliveBox, { pos: [-0.2, 1.665, 0.02] });
  // Rolled tarp with straps
  cyl(g, 0.09, 0.09, 0.52, plainMaterial(fow, 0x7b7558, { roughness: 0.95 }), {
    pos: [0.42, 1.62, 0.0],
    rot: [0, 0, Math.PI / 2],
    seg: 12,
  });
  for (const bx of [0.26, 0.58]) {
    cyl(g, 0.095, 0.095, 0.035, steelDark, {
      pos: [bx, 1.62, 0],
      rot: [0, 0, Math.PI / 2],
      seg: 12,
    });
  }
  // Small brass plaque
  box(g, 0.2, 0.06, 0.012, brass, { pos: [0, 1.5, D / 2 - 0.02], cast: false });

  setShadows(g, true, true);
  return g;
}

function buildGenerator(registry: TextureRegistry, fow: FogOfWarAPI): THREE.Group {
  const g = new THREE.Group();
  g.name = 'CompoundGenerator';
  const rng = mulberry32(0x6e4e2a);

  const steel = plainMaterial(fow, 0x4a5256, { roughness: 0.5, metalness: 0.72 });
  const steelDark = plainMaterial(fow, 0x2f3538, { roughness: 0.58, metalness: 0.68 });
  const oliveBody = makeMaterial(registry, 'reinforced_concrete', fow, {
    color: 0x7a7d5c,
    roughness: 0.7,
    metalness: 0.15,
    normalScale: 0.7,
  });
  const olivePaint = plainMaterial(fow, 0x596140, { roughness: 0.68, metalness: 0.25 });
  const black = plainMaterial(fow, 0x181a1b, { roughness: 0.6, metalness: 0.3 });
  const grillMat = plainMaterial(fow, 0x222627, { roughness: 0.7, metalness: 0.5 });
  const rubber = plainMaterial(fow, 0x111213, { roughness: 0.95 });
  const copper = plainMaterial(fow, 0xa8652f, { roughness: 0.4, metalness: 0.85 });
  const cableMat = plainMaterial(fow, 0x1c1e1f, { roughness: 0.85 });
  const cableRed = plainMaterial(fow, 0x8a2f24, { roughness: 0.85 });
  const ledGreen = plainMaterial(fow, 0x4fe06a, {
    roughness: 0.3,
    emissive: 0x2cd64e,
    emissiveIntensity: 2.2,
  });
  const ledAmber = plainMaterial(fow, 0xffb03a, {
    roughness: 0.3,
    emissive: 0xff961a,
    emissiveIntensity: 1.9,
  });
  const gaugeFace = plainMaterial(fow, 0xe4dfc8, { roughness: 0.5 });
  const needle = plainMaterial(fow, 0xb33124, { roughness: 0.6 });

  // Skid frame base
  const W = 1.5;
  const D = 0.86;
  const skidH = 0.09;
  box(g, W + 0.06, 0.07, D + 0.06, steelDark, { pos: [0, skidH, 0] });
  for (const sz of [-1, 1]) {
    box(g, W + 0.1, 0.1, 0.09, steel, { pos: [0, 0.05, sz * (D / 2 - 0.04)] });
  }
  // Vibration isolators / feet
  for (const sx of [-1, 0, 1]) {
    for (const sz of [-1, 1]) {
      cyl(g, 0.045, 0.05, 0.06, rubber, {
        pos: [sx * (W / 2 - 0.12), 0.03, sz * (D / 2 - 0.09)],
        seg: 10,
      });
    }
  }

  // Main housing: fuel tank hump (rear) + engine hood (front)
  const bodyY = skidH + 0.06;
  // Engine hood left/front
  box(g, W * 0.68, 0.66, D - 0.06, oliveBody, {
    pos: [-W * 0.12, bodyY + 0.33, 0],
    name: 'GeneratorHood',
  });
  // Fuel tank block on right side, slightly narrower + rounded top cap
  box(g, W * 0.3, 0.5, D - 0.1, olivePaint, {
    pos: [W * 0.32, bodyY + 0.25, 0],
    name: 'GeneratorTank',
  });
  box(g, W * 0.26, 0.12, D - 0.2, olivePaint, { pos: [W * 0.32, bodyY + 0.56, 0] });
  cyl(g, 0.075, 0.075, 0.05, steelDark, {
    pos: [W * 0.32 + 0.12, bodyY + 0.63, 0.16],
    seg: 12,
  });
  cyl(g, 0.055, 0.055, 0.04, black, {
    pos: [W * 0.32 + 0.12, bodyY + 0.67, 0.16],
    seg: 12,
  });
  // Fuel sight gauge strip
  box(g, 0.045, 0.16, 0.012, gaugeFace, {
    pos: [W * 0.32 + 0.221, bodyY + 0.34, -0.12],
    cast: false,
  });

  // Control panel on the right end (facing +X)
  box(g, 0.035, 0.34, D - 0.22, steelDark, {
    pos: [W * 0.47 + 0.018, bodyY + 0.32, 0],
  });
  // Outlets + breaker
  for (let i = 0; i < 2; i++) {
    cyl(g, 0.055, 0.055, 0.03, black, {
      pos: [W * 0.47 + 0.04, bodyY + 0.25, -0.16 + i * 0.18],
      rot: [0, 0, Math.PI / 2],
      seg: 12,
    });
    cyl(g, 0.022, 0.022, 0.034, copper, {
      pos: [W * 0.47 + 0.048, bodyY + 0.25, -0.16 + i * 0.18],
      rot: [0, 0, Math.PI / 2],
      seg: 8,
    });
  }
  box(g, 0.03, 0.07, 0.14, plainMaterial(fow, 0xb03a2c, { roughness: 0.55 }), {
    pos: [W * 0.47 + 0.04, bodyY + 0.41, -0.04],
  });
  box(g, 0.015, 0.035, 0.035, ledGreen, {
    pos: [W * 0.47 + 0.06, bodyY + 0.43, 0.14],
    cast: false,
  });
  box(g, 0.015, 0.035, 0.035, ledAmber, {
    pos: [W * 0.47 + 0.06, bodyY + 0.43, 0.21],
    cast: false,
  });
  // Analog gauge on panel
  cyl(g, 0.07, 0.07, 0.025, steel, {
    pos: [W * 0.47 + 0.035, bodyY + 0.36, 0.13],
    rot: [0, 0, Math.PI / 2],
    seg: 14,
  });
  cyl(g, 0.058, 0.058, 0.028, gaugeFace, {
    pos: [W * 0.47 + 0.04, bodyY + 0.36, 0.13],
    rot: [0, 0, Math.PI / 2],
    seg: 14,
  });
  box(g, 0.01, 0.055, 0.012, needle, {
    pos: [W * 0.47 + 0.056, bodyY + 0.372, 0.13],
    rot: [0.6, 0, 0],
    cast: false,
  });
  // Start handle/crank + keyswitch on panel
  cyl(g, 0.03, 0.03, 0.035, black, {
    pos: [W * 0.47 + 0.04, bodyY + 0.22, 0.02],
    rot: [0, 0, Math.PI / 2],
    seg: 10,
  });

  // Front grill on -X face of hood
  const gx = -W * 0.12 - (W * 0.68) / 2 - 0.012;
  box(g, 0.03, 0.44, D - 0.22, grillMat, { pos: [gx, bodyY + 0.3, 0] });
  const slatGeo = new THREE.BoxGeometry(0.03, 0.025, D - 0.26);
  for (let i = 0; i < 9; i++) {
    addMesh(g, slatGeo, steel, { pos: [gx - 0.018, bodyY + 0.11 + i * 0.048, 0] });
  }
  box(g, 0.02, 0.44, 0.04, steel, { pos: [gx - 0.024, bodyY + 0.3, 0] });

  // Side cooling louvers on both long sides of hood
  for (const sz of [-1, 1]) {
    const z = sz * ((D - 0.06) / 2 + 0.008);
    box(g, 0.72, 0.34, 0.018, grillMat, { pos: [-W * 0.12, bodyY + 0.34, z] });
    for (let i = 0; i < 7; i++) {
      box(g, 0.66, 0.022, 0.022, steel, {
        pos: [-W * 0.12, bodyY + 0.2 + i * 0.045, z + sz * 0.012],
        rot: [0, 0, 0],
      });
    }
    // mounting bolts
    for (const bx of [-0.42, 0.42]) {
      cyl(g, 0.018, 0.018, 0.02, steelDark, {
        pos: [-W * 0.12 + bx, bodyY + 0.34, z + sz * 0.018],
        rot: [Math.PI / 2, 0, 0],
        seg: 6,
      });
    }
  }

  // Top housing details: lifting eye + oil cap + sticker + exhaust
  addMesh(g, new THREE.TorusGeometry(0.06, 0.017, 6, 12, Math.PI), steelDark, {
    pos: [-W * 0.12 - 0.1, bodyY + 0.67, 0],
    rot: [0, Math.PI / 2, 0],
  });
  cyl(g, 0.045, 0.045, 0.05, black, { pos: [-W * 0.12 + 0.26, bodyY + 0.69, -0.22], seg: 10 });
  box(g, 0.24, 0.012, 0.16, gaugeFace, { pos: [-W * 0.12 + 0.08, bodyY + 0.667, 0.21], cast: false });
  box(g, 0.2, 0.013, 0.026, plainMaterial(fow, 0xc23a2b, { roughness: 0.8 }), {
    pos: [-W * 0.12 + 0.08, bodyY + 0.671, 0.23],
    cast: false,
  });
  box(g, 0.16, 0.013, 0.022, plainMaterial(fow, 0x252525, { roughness: 0.8 }), {
    pos: [-W * 0.12 + 0.08, bodyY + 0.671, 0.19],
    cast: false,
  });

  // Exhaust: elbow pipe + muffler rising on the rear-left corner
  const ex = new THREE.Group();
  ex.position.set(-W * 0.32, bodyY + 0.55, D / 2 - 0.16);
  cyl(ex, 0.042, 0.042, 0.26, steelDark, { pos: [0, 0.1, 0], seg: 10 });
  addMesh(ex, new THREE.TorusGeometry(0.07, 0.04, 8, 10, Math.PI / 2), copper, {
    pos: [0.07, 0.23, 0],
    rot: [0, 0, Math.PI / 2],
    scale: [1, 1, 1],
  });
  cyl(ex, 0.05, 0.05, 0.3, steelDark, { pos: [0.14, 0.3, 0], rot: [0, 0, -0.35], seg: 10 });
  cyl(ex, 0.065, 0.065, 0.24, steel, { pos: [0.24, 0.44, 0], rot: [0, 0, -0.35], seg: 12 });
  cyl(ex, 0.05, 0.06, 0.12, black, { pos: [0.33, 0.62, 0], rot: [0, 0, -0.35], seg: 10 });
  g.add(ex);

  // Coiled power cables + red/black leads draped off the panel to the ground
  const cablePts: THREE.Vector3[] = [
    new THREE.Vector3(W * 0.47 + 0.06, bodyY + 0.25, 0.14),
    new THREE.Vector3(W * 0.47 + 0.2, bodyY + 0.12, 0.24),
    new THREE.Vector3(W * 0.5 + 0.34, 0.14, 0.34),
    new THREE.Vector3(W * 0.5 + 0.22, 0.035, 0.52),
    new THREE.Vector3(W * 0.5 + 0.02, 0.035, 0.42),
    new THREE.Vector3(W * 0.5 - 0.14, 0.035, 0.24),
  ];
  const cableCurve = new THREE.CatmullRomCurve3(cablePts);
  addMesh(g, new THREE.TubeGeometry(cableCurve, 24, 0.022, 7, false), cableMat, {
    cast: true,
  });
  const coil = new THREE.Group();
  coil.position.set(W * 0.5 - 0.12, 0.07, 0.22);
  for (let i = 0; i < 4; i++) {
    addMesh(coil, new THREE.TorusGeometry(0.15 - i * 0.008, 0.02, 6, 18), i % 2 === 0 ? cableRed : cableMat, {
      pos: [0, i * 0.032, 0],
      rot: [Math.PI / 2 + 0.05, 0, i * 0.18],
    });
  }
  g.add(coil);
  // Loose plug at the end
  box(g, 0.09, 0.06, 0.11, black, {
    pos: [W * 0.5 - 0.16, 0.04, 0.25],
    rot: [0, 0.4, 0],
  });

  // Small drip of oil/grime under engine for grounding
  const oil = new THREE.Mesh(
    new THREE.CircleGeometry(0.34, 16),
    plainMaterial(fow, 0x2a241b, { roughness: 0.65 })
  );
  oil.rotation.x = -Math.PI / 2;
  oil.position.set(-W * 0.12 - 0.1, 0.008, 0.12 + rng() * 0.02);
  oil.scale.set(1.1, 0.7, 1);
  oil.receiveShadow = true;
  g.add(oil);

  setShadows(g, true, true);
  return g;
}

export function createCompoundFurniture(
  kind: FurnitureKind,
  registry: TextureRegistry,
  fow: FogOfWarAPI
): THREE.Group {
  switch (kind) {
    case 'DESK':
      return buildDesk(registry, fow);
    case 'RUG':
      return buildRug(registry, fow);
    case 'WEAPON_RACK':
      return buildWeaponRack(registry, fow);
    case 'GENERATOR':
      return buildGenerator(registry, fow);
  }
}

// ============================================================================
// FACTORY
// ============================================================================

export function createPropFactory(registry: TextureRegistry, fow: FogOfWarAPI): PropFactoryAPI {
  return {
    createBazaarStall: (r, f) => createBazaarStall(r, f),
    createAmmoCrate: (r, f) => createAmmoCrate(r, f),
    createSandbagWall: (r, f) => createSandbagWall(r, f),
    createJerseyBarrier: (r, f) => createJerseyBarrier(r, f),
    createCompoundFurniture: (kind, r, f) => createCompoundFurniture(kind, r, f),
  };
}

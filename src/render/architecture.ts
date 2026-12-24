import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { MAP_SIZE, ROOF_HEIGHT, TILE_SIZE } from '../sim/config';
import { getTile, getWallMaterial, idx, isWallIntact, tileToWorld } from '../sim/maps';
import type { MapState, SimState, TileKind, TileMaterial } from '../sim/types';
import type { ArchitectureAPI, FogOfWarAPI } from './contracts';
import type { ProceduralTextures } from './textures';

// ============================================================================
// Seamless Architecture — greedy-meshed wall runs, merged roof slabs/parapets,
// world-space triplanar texturing (zero cube-grid seams).
// ============================================================================

const WALL_HEIGHT = ROOF_HEIGHT;
const SLAB_THICKNESS = 0.18;
const DOOR_HEIGHT = 2.3;
const PARAPET_HEIGHT = 0.45;
const PARAPET_THICKNESS = 0.3;
const PARAPET_CAP_HEIGHT = 0.07;

const TRI_CACHE_KEY = 'seal-arch-triplanar-v1';

// ----------------------------------------------------------------------------
// World-space triplanar shader injection
// ----------------------------------------------------------------------------

const VERT_PARS = /* glsl */ `
varying vec3 vArchPos;
varying vec3 vArchNrm;
`;

const VERT_BODY = /* glsl */ `
#include <begin_vertex>
vArchPos = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
vArchNrm = normalize( mat3( modelMatrix ) * objectNormal );
`;

const FRAG_PARS = /* glsl */ `
#include <common>
varying vec3 vArchPos;
varying vec3 vArchNrm;
uniform float uArchScale;

// World-space triplanar projection: textures flow continuously across merged
// runs and neighboring structures — no per-tile UV seams anywhere.
vec2 archTriUv( vec3 p, vec3 n ) {
	vec3 a = abs( n );
	if ( a.y >= a.x && a.y >= a.z ) {
		return p.xz * uArchScale; // roofs / flat surfaces
	}
	if ( a.x >= a.z ) {
		return vec2( p.z, p.y ) * uArchScale; // X-facing walls
	}
	return vec2( p.x, p.y ) * uArchScale; // Z-facing walls
}
`;

const FRAG_MAP = /* glsl */ `
#ifdef USE_MAP
	vec4 sampledDiffuseColor = texture2D( map, archTriUv( vArchPos, normalize( vArchNrm ) ) );
	#ifdef DECODE_VIDEO_TEXTURE
		sampledDiffuseColor = sRGBTransferEOTF( sampledDiffuseColor );
	#endif
	diffuseColor *= sampledDiffuseColor;
#endif
`;

const FRAG_ROUGHNESS = /* glsl */ `
float roughnessFactor = roughness;
#ifdef USE_ROUGHNESSMAP
	vec4 texelRoughness = texture2D( roughnessMap, archTriUv( vArchPos, normalize( vArchNrm ) ) );
	roughnessFactor *= texelRoughness.g;
#endif
`;

const FRAG_BUMP_PARS = /* glsl */ `
#ifdef USE_BUMPMAP
	uniform sampler2D bumpMap;
	uniform float bumpScale;

	vec2 dHdxy_fwd() {
		vec2 archBumpUv = archTriUv( vArchPos, normalize( vArchNrm ) );
		vec2 dSTdx = dFdx( archBumpUv );
		vec2 dSTdy = dFdy( archBumpUv );
		float Hll = bumpScale * texture2D( bumpMap, archBumpUv ).x;
		float dBx = bumpScale * texture2D( bumpMap, archBumpUv + dSTdx ).x - Hll;
		float dBy = bumpScale * texture2D( bumpMap, archBumpUv + dSTdy ).x - Hll;
		return vec2( dBx, dBy );
	}

	vec3 perturbNormalArb( vec3 surf_pos, vec3 surf_norm, vec2 dHdxy, float faceDirection ) {
		vec3 vSigmaX = normalize( dFdx( surf_pos.xyz ) );
		vec3 vSigmaY = normalize( dFdy( surf_pos.xyz ) );
		vec3 vN = surf_norm;
		vec3 R1 = cross( vSigmaY, vN );
		vec3 R2 = cross( vN, vSigmaX );
		float fDet = dot( vSigmaX, R1 ) * faceDirection;
		vec3 vGrad = sign( fDet ) * ( dHdxy.x * R1 + dHdxy.y * R2 );
		return normalize( abs( fDet ) * surf_norm - vGrad );
	}
#endif
`;

/** Chain after any existing onBeforeCompile (e.g. fog-of-war injection). */
function applyTriplanar(mat: THREE.MeshStandardMaterial, scale: number): void {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    prev?.call(mat, shader, renderer);
    shader.uniforms.uArchScale = { value: scale };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERT_PARS}`)
      .replace('#include <begin_vertex>', VERT_BODY);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', FRAG_PARS)
      .replace('#include <map_fragment>', FRAG_MAP)
      .replace('#include <roughnessmap_fragment>', FRAG_ROUGHNESS)
      .replace('#include <bumpmap_pars_fragment>', FRAG_BUMP_PARS);
    // Fallback: if a previous hook already inlined the map chunk, retarget its
    // UV sampling to the triplanar projection as well.
    shader.fragmentShader = shader.fragmentShader
      .split('texture2D( map, vMapUv )')
      .join('texture2D( map, archTriUv( vArchPos, normalize( vArchNrm ) ) )');
  };
  mat.customProgramCacheKey = () => TRI_CACHE_KEY;
}

// ----------------------------------------------------------------------------
// Deterministic detail hash (no Math.random anywhere)
// ----------------------------------------------------------------------------

function hash01(n: number): number {
  let h = (n ^ 0x9e3779b9) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967296;
}

// ----------------------------------------------------------------------------
// Tile signature cache (cheap markTileDirty change detection)
// ----------------------------------------------------------------------------

const KIND_CODE: Record<TileKind, number> = {
  OPEN: 0,
  WALL: 1,
  LOW_COVER: 2,
  ROOF_FLOOR: 3,
  ROOF_PARAPET: 4,
  COURTYARD: 5,
  INTERIOR: 6,
};

const MAT_CODE: Record<TileMaterial, number> = {
  REINFORCED: 0,
  MUD_BRICK: 1,
  WOOD_SHEET: 2,
};

function tileSignature(map: MapState, tx: number, tz: number): number {
  const i = idx(tx, tz);
  const ground = KIND_CODE[map.ground[i] ?? 'OPEN'];
  const roof = KIND_CODE[map.roof[i] ?? 'OPEN'];
  const rubble = map.wallRubble[i] ? 1 : 0;
  const mat = MAT_CODE[map.wallMaterials[i] ?? 'REINFORCED'];
  return ground + roof * 8 + rubble * 64 + mat * 128;
}

// ----------------------------------------------------------------------------
// Geometry helpers
// ----------------------------------------------------------------------------

function translatedBox(
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number
): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  return g;
}

interface WallRun {
  tx: number;
  tz: number;
  len: number;
  axis: 'x' | 'z';
  material: TileMaterial;
}

/** Greedy merge: horizontal runs first, leftover singles merged vertically. */
function collectWallRuns(map: MapState): WallRun[] {
  const runs: WallRun[] = [];
  const assigned = new Uint8Array(MAP_SIZE * MAP_SIZE);

  // Pass 1 — contiguous same-material runs along rows (tz fixed).
  for (let tz = 0; tz < MAP_SIZE; tz++) {
    let tx = 0;
    while (tx < MAP_SIZE) {
      if (!isWallIntact(map, tx, tz)) {
        tx++;
        continue;
      }
      const material = getWallMaterial(map, tx, tz);
      let end = tx + 1;
      while (
        end < MAP_SIZE &&
        isWallIntact(map, end, tz) &&
        getWallMaterial(map, end, tz) === material
      ) {
        end++;
      }
      const len = end - tx;
      if (len >= 2) {
        runs.push({ tx, tz, len, axis: 'x', material });
        for (let x = tx; x < end; x++) assigned[idx(x, tz)] = 1;
      }
      tx = end;
    }
  }

  // Pass 2 — merge remaining singles along columns so N-S walls are seamless too.
  for (let tx = 0; tx < MAP_SIZE; tx++) {
    let tz = 0;
    while (tz < MAP_SIZE) {
      if (!isWallIntact(map, tx, tz) || assigned[idx(tx, tz)]) {
        tz++;
        continue;
      }
      const material = getWallMaterial(map, tx, tz);
      let end = tz + 1;
      while (
        end < MAP_SIZE &&
        isWallIntact(map, tx, end) &&
        !assigned[idx(tx, end)] &&
        getWallMaterial(map, tx, end) === material
      ) {
        end++;
      }
      runs.push({ tx, tz, len: end - tz, axis: 'z', material });
      for (let z = tz; z < end; z++) assigned[idx(tx, z)] = 1;
      tz = end;
    }
  }

  return runs;
}

// ----------------------------------------------------------------------------
// Architecture factory
// ----------------------------------------------------------------------------

export function createArchitecture(
  textures: ProceduralTextures,
  fog: FogOfWarAPI
): ArchitectureAPI {
  const group = new THREE.Group();
  group.name = 'architecture';

  // -- Materials (created once, reused across rebuilds) ----------------------

  const matReinforced = new THREE.MeshStandardMaterial({
    map: textures.stuccoWall.map,
    bumpMap: textures.stuccoWall.bumpMap,
    roughnessMap: textures.stuccoWall.roughnessMap,
    color: 0xd9d3c6,
    roughness: 1.0,
    metalness: 0.0,
    bumpScale: 0.35,
  });
  const matMudBrick = new THREE.MeshStandardMaterial({
    map: textures.stuccoWall.map,
    bumpMap: textures.stuccoWall.bumpMap,
    roughnessMap: textures.stuccoWall.roughnessMap,
    color: 0xeccfa2,
    roughness: 1.0,
    metalness: 0.0,
    bumpScale: 0.4,
  });
  const matWood = new THREE.MeshStandardMaterial({
    map: textures.woodCrate.map,
    bumpMap: textures.woodCrate.bumpMap,
    roughnessMap: textures.woodCrate.roughnessMap,
    color: 0xffffff,
    roughness: 1.0,
    metalness: 0.0,
    bumpScale: 0.3,
  });
  const matRoof = new THREE.MeshStandardMaterial({
    map: textures.corrugatedRoof.map,
    bumpMap: textures.corrugatedRoof.bumpMap,
    roughnessMap: textures.corrugatedRoof.roughnessMap,
    color: 0xffffff,
    roughness: 0.9,
    metalness: 0.35,
    bumpScale: 0.5,
  });
  const matParapet = new THREE.MeshStandardMaterial({
    map: textures.stuccoWall.map,
    bumpMap: textures.stuccoWall.bumpMap,
    roughnessMap: textures.stuccoWall.roughnessMap,
    color: 0xd9d3c6,
    roughness: 1.0,
    metalness: 0.0,
    bumpScale: 0.3,
  });
  const matRubble = new THREE.MeshStandardMaterial({
    map: textures.stuccoWall.map,
    bumpMap: textures.stuccoWall.bumpMap,
    roughnessMap: textures.stuccoWall.roughnessMap,
    color: 0x9a8a72,
    roughness: 1.0,
    metalness: 0.0,
    bumpScale: 0.45,
  });
  const matRebar = new THREE.MeshStandardMaterial({
    color: 0x4a4038,
    roughness: 0.55,
    metalness: 0.7,
  });

  const wallMaterialByTile: Record<TileMaterial, THREE.MeshStandardMaterial> = {
    REINFORCED: matReinforced,
    MUD_BRICK: matMudBrick,
    WOOD_SHEET: matWood,
  };

  const allMaterials: THREE.MeshStandardMaterial[] = [
    matReinforced,
    matMudBrick,
    matWood,
    matRoof,
    matParapet,
    matRubble,
    matRebar,
  ];

  // Fog first, then chain triplanar injection on top of it.
  for (const mat of allMaterials) fog.injectIntoMaterial(mat);
  applyTriplanar(matReinforced, 0.25);
  applyTriplanar(matMudBrick, 0.25);
  applyTriplanar(matWood, 0.5);
  applyTriplanar(matRoof, 0.3);
  applyTriplanar(matParapet, 0.25);
  applyTriplanar(matRubble, 0.4);

  // -- State ------------------------------------------------------------------

  let lastState: SimState | null = null;
  const signatures = new Uint16Array(MAP_SIZE * MAP_SIZE);
  const wallMeshes: THREE.Mesh[] = [];

  function clearGeometry(): void {
    for (const child of group.children) {
      if ((child as THREE.Mesh).isMesh) {
        (child as THREE.Mesh).geometry.dispose();
      }
    }
    group.clear();
    wallMeshes.length = 0;
  }

  function addMesh(
    geometry: THREE.BufferGeometry,
    material: THREE.MeshStandardMaterial,
    userData: Record<string, unknown>
  ): THREE.Mesh {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData = userData;
    group.add(mesh);
    return mesh;
  }

  // -- Walls ------------------------------------------------------------------

  function buildWalls(map: MapState): void {
    const runs = collectWallRuns(map);
    for (const run of runs) {
      const start = tileToWorld(run.tx, run.tz);
      const end = tileToWorld(run.tx + (run.axis === 'x' ? run.len - 1 : 0), run.tz + (run.axis === 'z' ? run.len - 1 : 0));
      const cx = (start.x + end.x) / 2;
      const cz = (start.z + end.z) / 2;
      const w = run.axis === 'x' ? run.len * TILE_SIZE : TILE_SIZE;
      const d = run.axis === 'z' ? run.len * TILE_SIZE : TILE_SIZE;
      const geometry = translatedBox(w, WALL_HEIGHT, d, cx, WALL_HEIGHT / 2, cz);
      const runKey = `W:${run.material}:${run.tx},${run.tz}:${run.axis}${run.len}`;
      const mesh = addMesh(geometry, wallMaterialByTile[run.material], {
        tx: run.tx,
        tz: run.tz,
        wall: true,
        material: run.material,
        runKey,
      });
      wallMeshes.push(mesh);
    }
  }

  // -- Doorway lintels & jambs --------------------------------------------------

  function buildDoorFrames(map: MapState): void {
    const parts: THREE.BufferGeometry[] = [];
    const lintelH = WALL_HEIGHT - DOOR_HEIGHT;
    for (const door of map.doors) {
      if (door.state === 'BLOWN_OFF') continue;
      const w = tileToWorld(door.tx, door.tz);
      // Wall axis from surviving neighbors; fall back to door orientation.
      const wallAlongZ =
        isWallIntact(map, door.tx, door.tz - 1) || isWallIntact(map, door.tx, door.tz + 1);
      const wallAlongX =
        !wallAlongZ &&
        (isWallIntact(map, door.tx - 1, door.tz) ||
          isWallIntact(map, door.tx + 1, door.tz) ||
          door.orientation === 'NS');
      const lintelY = DOOR_HEIGHT + lintelH / 2;
      if (wallAlongZ || !wallAlongX) {
        // Opening passes E-W; lintel spans the tile in Z, thin in X.
        parts.push(translatedBox(0.6, lintelH, TILE_SIZE, w.x, lintelY, w.z));
        parts.push(translatedBox(0.68, DOOR_HEIGHT, 0.26, w.x, DOOR_HEIGHT / 2, w.z - TILE_SIZE / 2 + 0.13));
        parts.push(translatedBox(0.68, DOOR_HEIGHT, 0.26, w.x, DOOR_HEIGHT / 2, w.z + TILE_SIZE / 2 - 0.13));
      } else {
        // Opening passes N-S; lintel spans the tile in X, thin in Z.
        parts.push(translatedBox(TILE_SIZE, lintelH, 0.6, w.x, lintelY, w.z));
        parts.push(translatedBox(0.26, DOOR_HEIGHT, 0.68, w.x - TILE_SIZE / 2 + 0.13, DOOR_HEIGHT / 2, w.z));
        parts.push(translatedBox(0.26, DOOR_HEIGHT, 0.68, w.x + TILE_SIZE / 2 - 0.13, DOOR_HEIGHT / 2, w.z));
      }
    }
    if (parts.length === 0) return;
    const merged = mergeGeometries(parts, false);
    for (const p of parts) p.dispose();
    if (!merged) return;
    addMesh(merged, matReinforced, { wall: false, doorFrame: true });
  }

  // -- Roof slabs & parapets ----------------------------------------------------

  function buildRoofs(map: MapState): void {
    // Contiguous roof slab runs per row (any non-OPEN roof tile gets a slab).
    for (let tz = 0; tz < MAP_SIZE; tz++) {
      let tx = 0;
      while (tx < MAP_SIZE) {
        if (getTile(map, tx, tz, 1) === 'OPEN') {
          tx++;
          continue;
        }
        let end = tx + 1;
        while (end < MAP_SIZE && getTile(map, end, tz, 1) !== 'OPEN') end++;
        const len = end - tx;
        const start = tileToWorld(tx, tz);
        const finish = tileToWorld(end - 1, tz);
        const cx = (start.x + finish.x) / 2;
        const geometry = translatedBox(
          len * TILE_SIZE,
          SLAB_THICKNESS,
          TILE_SIZE,
          cx,
          ROOF_HEIGHT - SLAB_THICKNESS / 2,
          start.z
        );
        addMesh(geometry, matRoof, {
          tx,
          tz,
          wall: false,
          roof: true,
          runKey: `R:${tx},${tz}:x${len}`,
        });
        tx = end;
      }
    }

    // Low beveled parapet trims on ROOF_PARAPET edges facing open air.
    const parts: THREE.BufferGeometry[] = [];
    const half = TILE_SIZE / 2;
    const bodyY = ROOF_HEIGHT + PARAPET_HEIGHT / 2;
    for (let tz = 0; tz < MAP_SIZE; tz++) {
      for (let tx = 0; tx < MAP_SIZE; tx++) {
        if (getTile(map, tx, tz, 1) !== 'ROOF_PARAPET') continue;
        const w = tileToWorld(tx, tz);
        const openN = tz === 0 || getTile(map, tx, tz - 1, 1) === 'OPEN';
        const openS = tz === MAP_SIZE - 1 || getTile(map, tx, tz + 1, 1) === 'OPEN';
        const openW = tx === 0 || getTile(map, tx - 1, tz, 1) === 'OPEN';
        const openE = tx === MAP_SIZE - 1 || getTile(map, tx + 1, tz, 1) === 'OPEN';
        // N/S bodies span the full tile; E/W bodies fit between them so merged
        // boxes never overlap at corners.
        if (openN) {
          parts.push(translatedBox(TILE_SIZE, PARAPET_HEIGHT, PARAPET_THICKNESS, w.x, bodyY, w.z - half + PARAPET_THICKNESS / 2));
          parts.push(translatedBox(TILE_SIZE + 0.08, PARAPET_CAP_HEIGHT, PARAPET_THICKNESS + 0.12, w.x, ROOF_HEIGHT + PARAPET_HEIGHT + PARAPET_CAP_HEIGHT / 2, w.z - half + PARAPET_THICKNESS / 2));
        }
        if (openS) {
          parts.push(translatedBox(TILE_SIZE, PARAPET_HEIGHT, PARAPET_THICKNESS, w.x, bodyY, w.z + half - PARAPET_THICKNESS / 2));
          parts.push(translatedBox(TILE_SIZE + 0.08, PARAPET_CAP_HEIGHT, PARAPET_THICKNESS + 0.12, w.x, ROOF_HEIGHT + PARAPET_HEIGHT + PARAPET_CAP_HEIGHT / 2, w.z + half - PARAPET_THICKNESS / 2));
        }
        const innerLen = TILE_SIZE - 2 * PARAPET_THICKNESS;
        // Caps on E/W sit 2mm higher than N/S caps: avoids coplanar z-fighting
        // where perpendicular cap overhangs meet at corners.
        const capYEW = ROOF_HEIGHT + PARAPET_HEIGHT + PARAPET_CAP_HEIGHT / 2 + 0.002;
        if (openW) {
          parts.push(translatedBox(PARAPET_THICKNESS, PARAPET_HEIGHT, innerLen, w.x - half + PARAPET_THICKNESS / 2, bodyY, w.z));
          parts.push(translatedBox(PARAPET_THICKNESS + 0.12, PARAPET_CAP_HEIGHT, innerLen + 0.08, w.x - half + PARAPET_THICKNESS / 2, capYEW, w.z));
        }
        if (openE) {
          parts.push(translatedBox(PARAPET_THICKNESS, PARAPET_HEIGHT, innerLen, w.x + half - PARAPET_THICKNESS / 2, bodyY, w.z));
          parts.push(translatedBox(PARAPET_THICKNESS + 0.12, PARAPET_CAP_HEIGHT, innerLen + 0.08, w.x + half - PARAPET_THICKNESS / 2, capYEW, w.z));
        }
      }
    }
    if (parts.length > 0) {
      const merged = mergeGeometries(parts, false);
      for (const p of parts) p.dispose();
      if (merged) addMesh(merged, matParapet, { wall: false, parapet: true });
    }
  }

  // -- Collapsed walls: rubble piles + bent rebar stubs --------------------------

  function buildRubble(map: MapState): void {
    const rubbleParts: THREE.BufferGeometry[] = [];
    const rebarParts: THREE.BufferGeometry[] = [];
    for (let tz = 0; tz < MAP_SIZE; tz++) {
      for (let tx = 0; tx < MAP_SIZE; tx++) {
        const i = idx(tx, tz);
        if (map.ground[i] !== 'WALL' || !map.wallRubble[i]) continue;
        const w = tileToWorld(tx, tz);
        // Deterministic low rubble chunks.
        for (let k = 0; k < 3; k++) {
          const seed = i * 7 + k * 131;
          const sx = 0.5 + hash01(seed + 1) * 0.8;
          const sy = 0.18 + hash01(seed + 2) * 0.4;
          const sz = 0.5 + hash01(seed + 3) * 0.8;
          const ox = (hash01(seed + 4) - 0.5) * 1.1;
          const oz = (hash01(seed + 5) - 0.5) * 1.1;
          const g = new THREE.BoxGeometry(sx, sy, sz);
          g.rotateY(hash01(seed + 6) * Math.PI);
          g.translate(w.x + ox, sy / 2, w.z + oz);
          rubbleParts.push(g);
        }
        // Bent rebar stubs poking out of the debris.
        for (let k = 0; k < 2; k++) {
          const seed = i * 13 + k * 271;
          const h = 0.5 + hash01(seed + 1) * 0.5;
          const g = new THREE.CylinderGeometry(0.02, 0.026, h, 5);
          g.rotateZ((hash01(seed + 2) - 0.5) * 0.9);
          g.rotateX((hash01(seed + 3) - 0.5) * 0.9);
          g.translate(
            w.x + (hash01(seed + 4) - 0.5) * 1.2,
            0.2 + h * 0.3,
            w.z + (hash01(seed + 5) - 0.5) * 1.2
          );
          rebarParts.push(g);
        }
      }
    }
    if (rubbleParts.length > 0) {
      const merged = mergeGeometries(rubbleParts, false);
      for (const p of rubbleParts) p.dispose();
      if (merged) addMesh(merged, matRubble, { wall: false, rubble: true });
    }
    if (rebarParts.length > 0) {
      const merged = mergeGeometries(rebarParts, false);
      for (const p of rebarParts) p.dispose();
      if (merged) addMesh(merged, matRebar, { wall: false, rebar: true });
    }
  }

  // -- Rebuild / dirty tracking ---------------------------------------------------

  function rebuildAll(state: SimState): void {
    lastState = state;
    const map = state.map;
    for (let tz = 0; tz < MAP_SIZE; tz++) {
      for (let tx = 0; tx < MAP_SIZE; tx++) {
        signatures[idx(tx, tz)] = tileSignature(map, tx, tz);
      }
    }
    clearGeometry();
    buildWalls(map);
    buildDoorFrames(map);
    buildRoofs(map);
    buildRubble(map);
  }

  return {
    group,

    rebuildMap(state: SimState): void {
      rebuildAll(state);
    },

    markTileDirty(tx: number, tz: number, state: SimState): void {
      if (tx < 0 || tz < 0 || tx >= MAP_SIZE || tz >= MAP_SIZE) return;
      if (!lastState) {
        rebuildAll(state);
        return;
      }
      const sig = tileSignature(state.map, tx, tz);
      if (signatures[idx(tx, tz)] === sig && lastState === state) return;
      // Tile changed (collapse, breach, rebuild): full reliable rebuild from
      // the freshest state; old geometry is disposed first.
      rebuildAll(state);
    },

    getWallMeshes(): THREE.Mesh[] {
      return wallMeshes;
    },

    dispose(): void {
      clearGeometry();
      for (const mat of allMaterials) mat.dispose();
      lastState = null;
    },
  };
}

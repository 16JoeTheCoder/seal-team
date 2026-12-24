import * as THREE from 'three';

export interface PbrTextureSet {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
}

export interface ProceduralTextures {
  stuccoWall: PbrTextureSet;
  asphalt: PbrTextureSet;
  courtyard: PbrTextureSet;
  interiorFloor: PbrTextureSet;
  corrugatedRoof: PbrTextureSet;
  sandbag: PbrTextureSet;
  concreteBarrier: PbrTextureSet;
  woodCrate: PbrTextureSet;
  steelDoor: PbrTextureSet;
  bloodPoolMap: THREE.CanvasTexture;
  bloodPoolRoughness: THREE.CanvasTexture;
  bloodSplatterMap: THREE.CanvasTexture;
  dragSmearMap: THREE.CanvasTexture;
  blastCharMap: THREE.CanvasTexture;
  smokePuffMap: THREE.CanvasTexture;
}

function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createCanvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  return [c, ctx];
}

function finalizeTex(
  canvas: HTMLCanvasElement,
  repeat = 1,
  isColor = true
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, repeat);
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function buildStuccoWall(): PbrTextureSet {
  const S = 256;
  const rng = makeRng(101);
  const [cCol, col] = createCanvas(S);
  const [cBmp, bmp] = createCanvas(S);
  const [cRgh, rgh] = createCanvas(S);

  // Sun-baked ochre stucco base
  col.fillStyle = '#c8aa7e';
  col.fillRect(0, 0, S, S);
  bmp.fillStyle = '#808080';
  bmp.fillRect(0, 0, S, S);
  rgh.fillStyle = '#e8e8e8'; // ~0.91 matte
  rgh.fillRect(0, 0, S, S);

  // Plaster patches and weathered sand grain
  for (let i = 0; i < 650; i++) {
    const x = rng() * S;
    const y = rng() * S;
    const r = 4 + rng() * 20;
    const shade = Math.floor(178 + (rng() - 0.5) * 34);
    col.fillStyle = `rgba(${shade + 22}, ${shade - 2}, ${shade - 40}, 0.14)`;
    col.beginPath();
    col.arc(x, y, r, 0, Math.PI * 2);
    col.fill();

    const b = Math.floor(110 + rng() * 40);
    bmp.fillStyle = `rgba(${b},${b},${b},0.22)`;
    bmp.beginPath();
    bmp.arc(x, y, r * 0.6, 0, Math.PI * 2);
    bmp.fill();
  }

  // Exposed plaster/mudbrick patches
  for (let i = 0; i < 6; i++) {
    const px = rng() * (S - 40);
    const py = rng() * (S - 40);
    col.fillStyle = 'rgba(138, 102, 68, 0.45)';
    col.fillRect(px, py, 26 + rng() * 28, 18 + rng() * 20);
    bmp.fillStyle = 'rgba(65, 65, 65, 0.55)';
    bmp.fillRect(px, py, 26, 18);
  }

  // Weathering cracks
  col.strokeStyle = 'rgba(72, 54, 38, 0.42)';
  bmp.strokeStyle = 'rgba(30, 30, 30, 0.7)';
  for (let i = 0; i < 14; i++) {
    let x = rng() * S;
    let y = rng() * S;
    col.lineWidth = 1 + rng() * 1.2;
    bmp.lineWidth = 1.5;
    col.beginPath();
    bmp.beginPath();
    col.moveTo(x, y);
    bmp.moveTo(x, y);
    for (let s = 0; s < 5; s++) {
      x += (rng() - 0.5) * 26;
      y += rng() * 24;
      col.lineTo(x, y);
      bmp.lineTo(x, y);
    }
    col.stroke();
    bmp.stroke();
  }

  // Grime gradient at wall base
  const grad = col.createLinearGradient(0, S * 0.68, 0, S);
  grad.addColorStop(0, 'rgba(65, 48, 32, 0)');
  grad.addColorStop(1, 'rgba(58, 42, 28, 0.52)');
  col.fillStyle = grad;
  col.fillRect(0, S * 0.68, S, S * 0.32);

  return {
    map: finalizeTex(cCol, 1, true),
    bumpMap: finalizeTex(cBmp, 1, false),
    roughnessMap: finalizeTex(cRgh, 1, false),
  };
}

function buildAsphalt(): PbrTextureSet {
  const S = 256;
  const rng = makeRng(202);
  const [cCol, col] = createCanvas(S);
  const [cBmp, bmp] = createCanvas(S);
  const [cRgh, rgh] = createCanvas(S);

  col.fillStyle = '#5c5347';
  col.fillRect(0, 0, S, S);
  bmp.fillStyle = '#7e7e7e';
  bmp.fillRect(0, 0, S, S);
  rgh.fillStyle = '#ebebeb'; // matte 0.92
  rgh.fillRect(0, 0, S, S);

  // Aggregate grit + desert sand drifts
  for (let i = 0; i < 1800; i++) {
    const x = rng() * S;
    const y = rng() * S;
    const sz = 1 + rng() * 3;
    const sand = rng() < 0.28;
    col.fillStyle = sand
      ? `rgba(186, 152, 108, ${0.15 + rng() * 0.25})`
      : `rgba(${70 + Math.floor(rng() * 35)}, ${64 + Math.floor(rng() * 30)}, ${56 + Math.floor(rng() * 25)}, 0.45)`;
    col.fillRect(x, y, sz, sz);

    const b = Math.floor(90 + rng() * 75);
    bmp.fillStyle = `rgb(${b},${b},${b})`;
    bmp.fillRect(x, y, sz, sz);
  }

  // Wind-blown sand streaks
  for (let i = 0; i < 18; i++) {
    const x = rng() * S;
    const y = rng() * S;
    const g = col.createRadialGradient(x, y, 2, x, y, 24 + rng() * 36);
    g.addColorStop(0, 'rgba(196, 162, 114, 0.34)');
    g.addColorStop(1, 'rgba(196, 162, 114, 0)');
    col.fillStyle = g;
    col.fillRect(x - 60, y - 60, 120, 120);
  }

  // Asphalt heat cracks
  col.strokeStyle = 'rgba(34, 29, 24, 0.55)';
  bmp.strokeStyle = 'rgba(20, 20, 20, 0.8)';
  for (let i = 0; i < 9; i++) {
    let x = rng() * S;
    let y = rng() * S;
    col.beginPath();
    bmp.beginPath();
    col.moveTo(x, y);
    bmp.moveTo(x, y);
    for (let k = 0; k < 6; k++) {
      x += (rng() - 0.5) * 38;
      y += (rng() - 0.5) * 38;
      col.lineTo(x, y);
      bmp.lineTo(x, y);
    }
    col.stroke();
    bmp.stroke();
  }

  return {
    map: finalizeTex(cCol, 12, true),
    bumpMap: finalizeTex(cBmp, 12, false),
    roughnessMap: finalizeTex(cRgh, 12, false),
  };
}

function buildCourtyard(): PbrTextureSet {
  const S = 256;
  const rng = makeRng(303);
  const [cCol, col] = createCanvas(S);
  const [cBmp, bmp] = createCanvas(S);
  const [cRgh, rgh] = createCanvas(S);

  col.fillStyle = '#baa078';
  col.fillRect(0, 0, S, S);
  bmp.fillStyle = '#8a8a8a';
  bmp.fillRect(0, 0, S, S);
  rgh.fillStyle = '#e6e6e6';
  rgh.fillRect(0, 0, S, S);

  // Flagstone paver grid
  const step = 32;
  for (let y = 0; y < S; y += step) {
    for (let x = 0; x < S; x += step) {
      const jitter = Math.floor((rng() - 0.5) * 20);
      col.fillStyle = `rgb(${182 + jitter}, ${156 + jitter}, ${116 + jitter})`;
      col.fillRect(x + 2, y + 2, step - 4, step - 4);
      col.strokeStyle = 'rgba(92, 74, 52, 0.55)';
      col.strokeRect(x + 1, y + 1, step - 2, step - 2);

      bmp.fillStyle = '#a0a0a0';
      bmp.fillRect(x + 2, y + 2, step - 4, step - 4);
      bmp.strokeStyle = '#383838';
      bmp.strokeRect(x + 1, y + 1, step - 2, step - 2);
    }
  }

  return {
    map: finalizeTex(cCol, 1, true),
    bumpMap: finalizeTex(cBmp, 1, false),
    roughnessMap: finalizeTex(cRgh, 1, false),
  };
}

function buildInteriorFloor(): PbrTextureSet {
  const S = 128;
  const rng = makeRng(404);
  const [cCol, col] = createCanvas(S);
  const [cBmp, bmp] = createCanvas(S);
  const [cRgh, rgh] = createCanvas(S);

  col.fillStyle = '#857766';
  col.fillRect(0, 0, S, S);
  bmp.fillStyle = '#808080';
  bmp.fillRect(0, 0, S, S);
  rgh.fillStyle = '#d4d4d4';
  rgh.fillRect(0, 0, S, S);

  for (let y = 0; y < S; y += 32) {
    for (let x = 0; x < S; x += 32) {
      const d = Math.floor((rng() - 0.5) * 16);
      col.fillStyle = `rgb(${128 + d}, ${115 + d}, ${98 + d})`;
      col.fillRect(x + 1, y + 1, 30, 30);
    }
  }

  return {
    map: finalizeTex(cCol, 1, true),
    bumpMap: finalizeTex(cBmp, 1, false),
    roughnessMap: finalizeTex(cRgh, 1, false),
  };
}

function buildCorrugatedRoof(): PbrTextureSet {
  const S = 256;
  const rng = makeRng(505);
  const [cCol, col] = createCanvas(S);
  const [cBmp, bmp] = createCanvas(S);
  const [cRgh, rgh] = createCanvas(S);

  col.fillStyle = '#7b746a';
  col.fillRect(0, 0, S, S);
  rgh.fillStyle = '#b8b8b8';
  rgh.fillRect(0, 0, S, S);

  // Corrugated metal ribs
  for (let x = 0; x < S; x += 8) {
    col.fillStyle = x % 16 === 0 ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.16)';
    col.fillRect(x, 0, 4, S);
    bmp.fillStyle = x % 16 === 0 ? '#c8c8c8' : '#404040';
    bmp.fillRect(x, 0, 4, S);
  }

  // Rust streaks and desert dust
  for (let i = 0; i < 45; i++) {
    const x = rng() * S;
    const y = rng() * S;
    const w = 8 + rng() * 30;
    const h = 14 + rng() * 60;
    col.fillStyle =
      rng() < 0.6 ? 'rgba(130, 62, 32, 0.34)' : 'rgba(176, 146, 104, 0.25)';
    col.fillRect(x, y, w, h);
  }

  return {
    map: finalizeTex(cCol, 1, true),
    bumpMap: finalizeTex(cBmp, 1, false),
    roughnessMap: finalizeTex(cRgh, 1, false),
  };
}

function buildSandbag(): PbrTextureSet {
  const S = 128;
  const rng = makeRng(606);
  const [cCol, col] = createCanvas(S);
  const [cBmp, bmp] = createCanvas(S);
  const [cRgh, rgh] = createCanvas(S);

  col.fillStyle = '#a89068';
  col.fillRect(0, 0, S, S);
  bmp.fillStyle = '#808080';
  bmp.fillRect(0, 0, S, S);
  rgh.fillStyle = '#f0f0f0';
  rgh.fillRect(0, 0, S, S);

  // Woven burlap grid + bag seams
  for (let y = 0; y < S; y += 4) {
    for (let x = 0; x < S; x += 4) {
      const v = Math.floor((rng() - 0.5) * 20);
      col.fillStyle = `rgb(${164 + v}, ${140 + v}, ${100 + v})`;
      col.fillRect(x, y, 3, 3);
      bmp.fillStyle = (x + y) % 8 === 0 ? '#a8a8a8' : '#666666';
      bmp.fillRect(x, y, 3, 3);
    }
  }
  col.strokeStyle = 'rgba(70, 56, 38, 0.65)';
  col.lineWidth = 3;
  for (let y = 32; y < S; y += 32) {
    col.beginPath();
    col.moveTo(0, y);
    col.lineTo(S, y);
    col.stroke();
  }

  return {
    map: finalizeTex(cCol, 1, true),
    bumpMap: finalizeTex(cBmp, 1, false),
    roughnessMap: finalizeTex(cRgh, 1, false),
  };
}

function buildConcreteBarrier(): PbrTextureSet {
  const S = 128;
  const rng = makeRng(707);
  const [cCol, col] = createCanvas(S);
  const [cBmp, bmp] = createCanvas(S);
  const [cRgh, rgh] = createCanvas(S);

  col.fillStyle = '#9b958b';
  col.fillRect(0, 0, S, S);
  bmp.fillStyle = '#828282';
  bmp.fillRect(0, 0, S, S);
  rgh.fillStyle = '#dedede';
  rgh.fillRect(0, 0, S, S);

  for (let i = 0; i < 400; i++) {
    const x = rng() * S;
    const y = rng() * S;
    const v = 135 + Math.floor(rng() * 35);
    col.fillStyle = `rgba(${v},${v - 3},${v - 8},0.35)`;
    col.fillRect(x, y, 3, 3);
  }
  // Faded yellow hazard band
  col.fillStyle = 'rgba(208, 162, 46, 0.55)';
  col.fillRect(0, 14, S, 16);
  col.fillStyle = 'rgba(32, 30, 28, 0.55)';
  for (let x = -16; x < S + 16; x += 24) {
    col.beginPath();
    col.moveTo(x, 14);
    col.lineTo(x + 12, 14);
    col.lineTo(x + 4, 30);
    col.lineTo(x - 8, 30);
    col.closePath();
    col.fill();
  }

  return {
    map: finalizeTex(cCol, 1, true),
    bumpMap: finalizeTex(cBmp, 1, false),
    roughnessMap: finalizeTex(cRgh, 1, false),
  };
}

function buildWoodCrate(): PbrTextureSet {
  const S = 128;
  const [cCol, col] = createCanvas(S);
  const [cBmp, bmp] = createCanvas(S);
  const [cRgh, rgh] = createCanvas(S);

  col.fillStyle = '#8b6239';
  col.fillRect(0, 0, S, S);
  bmp.fillStyle = '#808080';
  bmp.fillRect(0, 0, S, S);
  rgh.fillStyle = '#dcdcdc';
  rgh.fillRect(0, 0, S, S);

  // Horizontal planks & diagonal brace
  col.strokeStyle = '#4e331b';
  col.lineWidth = 4;
  bmp.strokeStyle = '#303030';
  bmp.lineWidth = 4;
  for (let y = 0; y <= S; y += 32) {
    col.beginPath();
    col.moveTo(0, y);
    col.lineTo(S, y);
    col.stroke();
    bmp.beginPath();
    bmp.moveTo(0, y);
    bmp.lineTo(S, y);
    bmp.stroke();
  }
  col.strokeRect(6, 6, S - 12, S - 12);
  col.beginPath();
  col.moveTo(8, 8);
  col.lineTo(S - 8, S - 8);
  col.stroke();

  return {
    map: finalizeTex(cCol, 1, true),
    bumpMap: finalizeTex(cBmp, 1, false),
    roughnessMap: finalizeTex(cRgh, 1, false),
  };
}

function buildSteelDoor(): PbrTextureSet {
  const S = 128;
  const [cCol, col] = createCanvas(S);
  const [cBmp, bmp] = createCanvas(S);
  const [cRgh, rgh] = createCanvas(S);

  col.fillStyle = '#48524e';
  col.fillRect(0, 0, S, S);
  bmp.fillStyle = '#808080';
  bmp.fillRect(0, 0, S, S);
  rgh.fillStyle = '#999999';
  rgh.fillRect(0, 0, S, S);

  col.strokeStyle = '#2b3230';
  col.lineWidth = 6;
  col.strokeRect(6, 6, S - 12, S - 12);
  // Rivets
  col.fillStyle = '#6f7c77';
  for (let x = 16; x < S; x += 24) {
    col.fillRect(x, 12, 4, 4);
    col.fillRect(x, S - 16, 4, 4);
  }
  // Caution stencil bar
  col.fillStyle = '#c88c28';
  col.fillRect(24, S * 0.45, S - 48, 10);

  return {
    map: finalizeTex(cCol, 1, true),
    bumpMap: finalizeTex(cBmp, 1, false),
    roughnessMap: finalizeTex(cRgh, 1, false),
  };
}

function buildBloodTextures(): {
  bloodPoolMap: THREE.CanvasTexture;
  bloodPoolRoughness: THREE.CanvasTexture;
  bloodSplatterMap: THREE.CanvasTexture;
  dragSmearMap: THREE.CanvasTexture;
  blastCharMap: THREE.CanvasTexture;
  smokePuffMap: THREE.CanvasTexture;
} {
  const rng = makeRng(909);

  // 1. Expanding glossy blood pool
  const [cPool, pool] = createCanvas(256);
  const [cPoolR, poolR] = createCanvas(256);
  pool.clearRect(0, 0, 256, 256);
  poolR.fillStyle = '#202020'; // ultra-glossy wet ~0.12 roughness!
  poolR.fillRect(0, 0, 256, 256);

  const g = pool.createRadialGradient(128, 128, 12, 128, 128, 112);
  g.addColorStop(0, 'rgba(64, 3, 7, 0.98)');
  g.addColorStop(0.55, 'rgba(105, 7, 12, 0.92)');
  g.addColorStop(0.82, 'rgba(128, 10, 14, 0.65)');
  g.addColorStop(1, 'rgba(85, 5, 8, 0)');
  pool.fillStyle = g;
  pool.beginPath();
  for (let i = 0; i <= 36; i++) {
    const a = (i / 36) * Math.PI * 2;
    const rad = 82 + Math.sin(a * 3) * 14 + Math.cos(a * 5) * 10 + (rng() - 0.5) * 10;
    const px = 128 + Math.cos(a) * rad;
    const py = 128 + Math.sin(a) * rad;
    if (i === 0) pool.moveTo(px, py);
    else pool.lineTo(px, py);
  }
  pool.closePath();
  pool.fill();

  // Satellite droplets around pool
  for (let i = 0; i < 32; i++) {
    const a = rng() * Math.PI * 2;
    const d = 75 + rng() * 44;
    const r = 2 + rng() * 7;
    pool.fillStyle = 'rgba(102, 7, 11, 0.85)';
    pool.beginPath();
    pool.arc(128 + Math.cos(a) * d, 128 + Math.sin(a) * d, r, 0, Math.PI * 2);
    pool.fill();
  }

  // 2. Wall blood splatter (with vertical drips!)
  const [cSpl, spl] = createCanvas(256);
  spl.clearRect(0, 0, 256, 256);
  for (let i = 0; i < 55; i++) {
    const a = rng() * Math.PI * 2;
    const d = Math.pow(rng(), 1.5) * 85;
    const cx = 128 + Math.cos(a) * d;
    const cy = 92 + Math.sin(a) * d * 0.7;
    const r = 4 + rng() * 14;
    spl.fillStyle = `rgba(${78 + Math.floor(rng() * 42)}, 5, 10, ${0.75 + rng() * 0.22})`;
    spl.beginPath();
    spl.arc(cx, cy, r, 0, Math.PI * 2);
    spl.fill();
    // Vertical gravity drip
    if (rng() < 0.35) {
      spl.fillRect(cx - r * 0.25, cy, r * 0.5, 25 + rng() * 90);
    }
  }

  // 3. Drag blood smear (streaked parallel lines)
  const [cDrag, drag] = createCanvas(256);
  drag.clearRect(0, 0, 256, 256);
  for (let s = 0; s < 14; s++) {
    const x = 68 + rng() * 120;
    const w = 6 + rng() * 16;
    const grad = drag.createLinearGradient(x, 12, x, 244);
    grad.addColorStop(0, 'rgba(95, 6, 10, 0)');
    grad.addColorStop(0.2, 'rgba(95, 6, 10, 0.86)');
    grad.addColorStop(0.8, 'rgba(72, 4, 8, 0.78)');
    grad.addColorStop(1, 'rgba(72, 4, 8, 0)');
    drag.fillStyle = grad;
    drag.fillRect(x - w / 2, 12, w, 232);
  }

  // 4. Blast char crater
  const [cChar, ch] = createCanvas(256);
  const cg = ch.createRadialGradient(128, 128, 10, 128, 128, 118);
  cg.addColorStop(0, 'rgba(12, 10, 9, 0.96)');
  cg.addColorStop(0.45, 'rgba(26, 22, 18, 0.85)');
  cg.addColorStop(0.75, 'rgba(48, 38, 28, 0.42)');
  cg.addColorStop(1, 'rgba(48, 38, 28, 0)');
  ch.fillStyle = cg;
  ch.fillRect(0, 0, 256, 256);
  // Radial soot streaks
  ch.strokeStyle = 'rgba(18, 15, 12, 0.55)';
  for (let i = 0; i < 28; i++) {
    const a = (i / 28) * Math.PI * 2 + rng() * 0.15;
    ch.lineWidth = 2 + rng() * 5;
    ch.beginPath();
    ch.moveTo(128 + Math.cos(a) * 24, 128 + Math.sin(a) * 24);
    ch.lineTo(128 + Math.cos(a) * (88 + rng() * 34), 128 + Math.sin(a) * (88 + rng() * 34));
    ch.stroke();
  }

  // 5. Soft smoke puff
  const [cSmk, smk] = createCanvas(128);
  const sg = smk.createRadialGradient(64, 64, 6, 64, 64, 60);
  sg.addColorStop(0, 'rgba(225, 218, 206, 0.9)');
  sg.addColorStop(0.5, 'rgba(188, 178, 165, 0.52)');
  sg.addColorStop(1, 'rgba(160, 150, 138, 0)');
  smk.fillStyle = sg;
  smk.fillRect(0, 0, 128, 128);

  const mkDecal = (c: HTMLCanvasElement, color = true) => {
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.needsUpdate = true;
    return t;
  };

  return {
    bloodPoolMap: mkDecal(cPool, true),
    bloodPoolRoughness: mkDecal(cPoolR, false),
    bloodSplatterMap: mkDecal(cSpl, true),
    dragSmearMap: mkDecal(cDrag, true),
    blastCharMap: mkDecal(cChar, true),
    smokePuffMap: mkDecal(cSmk, true),
  };
}

export function createProceduralTextures(): ProceduralTextures {
  return {
    stuccoWall: buildStuccoWall(),
    asphalt: buildAsphalt(),
    courtyard: buildCourtyard(),
    interiorFloor: buildInteriorFloor(),
    corrugatedRoof: buildCorrugatedRoof(),
    sandbag: buildSandbag(),
    concreteBarrier: buildConcreteBarrier(),
    woodCrate: buildWoodCrate(),
    steelDoor: buildSteelDoor(),
    ...buildBloodTextures(),
  };
}

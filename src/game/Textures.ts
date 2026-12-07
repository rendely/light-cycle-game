import * as THREE from 'three';

export interface ProceduralTextureSet {
  carbonNormalMap: THREE.DataTexture;
  carbonRoughnessMap: THREE.CanvasTexture;
  treadBumpMap: THREE.CanvasTexture;
  panelDetailMap: THREE.CanvasTexture;
  particleGlowMap: THREE.CanvasTexture;
  dispose: () => void;
}

let cachedSet: ProceduralTextureSet | null = null;

/**
 * Generates and caches procedural PBR normal, roughness, bump, and panel textures.
 */
export function getProceduralTextures(): ProceduralTextureSet {
  if (cachedSet) return cachedSet;

  const carbonNormalMap = createCarbonNormalMap(128, 12);
  const carbonRoughnessMap = createCarbonRoughnessMap(256);
  const treadBumpMap = createTreadBumpMap(256);
  const panelDetailMap = createPanelDetailMap(512);
  const particleGlowMap = createParticleGlowMap(64);

  cachedSet = {
    carbonNormalMap,
    carbonRoughnessMap,
    treadBumpMap,
    panelDetailMap,
    particleGlowMap,
    dispose: () => {
      carbonNormalMap.dispose();
      carbonRoughnessMap.dispose();
      treadBumpMap.dispose();
      panelDetailMap.dispose();
      particleGlowMap.dispose();
      cachedSet = null;
    },
  };
  return cachedSet;
}

function createCarbonNormalMap(size: number, repeat: number): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  const cell = 8;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const cx = Math.floor(x / cell);
      const cy = Math.floor(y / cell);
      const lx = (x % cell) / cell - 0.5;
      const ly = (y % cell) / cell - 0.5;

      // 2x2 twill weave orientation
      const isWarp = ((cx + cy) & 1) === 0;
      let nx = 0;
      let ny = 0;
      if (isWarp) {
        nx = -lx * 0.72;
        ny = -Math.sin(ly * Math.PI) * 0.18;
      } else {
        nx = -Math.sin(lx * Math.PI) * 0.18;
        ny = -ly * 0.72;
      }
      const nz = Math.sqrt(Math.max(0.05, 1 - nx * nx - ny * ny));

      data[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      data[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      data[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      data[idx + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, repeat);
  tex.needsUpdate = true;
  return tex;
}

function createCarbonRoughnessMap(size: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#383838';
  ctx.fillRect(0, 0, size, size);

  const cell = 16;
  for (let y = 0; y < size; y += cell) {
    for (let x = 0; x < size; x += cell) {
      const alt = ((x / cell + y / cell) & 1) === 0;
      ctx.fillStyle = alt ? '#2e2e2e' : '#525252';
      ctx.fillRect(x + 1, y + 1, cell - 2, cell - 2);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(6, 6);
  return tex;
}

function createTreadBumpMap(size: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#a8a8a8';
  ctx.fillRect(0, 0, size, size);

  // Futuristic chevron grooves around the tire circumference
  ctx.strokeStyle = '#181818';
  ctx.lineWidth = 10;
  ctx.lineCap = 'round';
  const rows = 8;
  const step = size / rows;

  for (let i = -1; i <= rows + 1; i++) {
    const y = i * step;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(size * 0.44, y + step * 0.55);
    ctx.moveTo(size, y);
    ctx.lineTo(size * 0.56, y + step * 0.55);
    ctx.stroke();
  }

  // Center sleek rib groove
  ctx.fillStyle = '#202020';
  ctx.fillRect(size * 0.48, 0, size * 0.04, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, 5);
  return tex;
}

function createPanelDetailMap(size: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#0c121e';
  ctx.fillRect(0, 0, size, size);

  // Subtle metallic panel seams & circuit lines
  ctx.strokeStyle = '#1a273d';
  ctx.lineWidth = 2;
  for (let i = 64; i < size; i += 64) {
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(size, i);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, size);
    ctx.stroke();
  }

  ctx.strokeStyle = '#243a59';
  ctx.lineWidth = 1.5;
  for (let y = 32; y < size; y += 128) {
    ctx.beginPath();
    ctx.moveTo(32, y);
    ctx.lineTo(148, y);
    ctx.lineTo(180, y + 32);
    ctx.lineTo(420, y + 32);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 2);
  return tex;
}

function createParticleGlowMap(size: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const half = size * 0.5;
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0, 'rgba(255, 255, 255, 1)');
  grad.addColorStop(0.35, 'rgba(255, 255, 255, 0.72)');
  grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  return new THREE.CanvasTexture(canvas);
}

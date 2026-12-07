import * as THREE from 'three';
import { anyOrthogonalUnit } from '../math.ts';
import {
  COMMON_VERTEX_SHADER,
  createArenaUniforms,
  createDustPoints,
  GLSL_COMMON_HELPERS,
  updateArenaUniforms,
} from './arenaShaders.ts';
import { clampCameraInsideSurface } from './surfaceMath.ts';
import { buildInteriorSurfaceNetsGeometry } from './surfaceNets.ts';
import {
  DEFAULT_ZONE_MODIFIER,
  type ArenaLevel,
  type LevelVisuals,
  type SpawnPoint,
} from './types.ts';

function smin(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

function roundedBoxAt(
  px: number,
  py: number,
  pz: number,
  cy: number,
  hx: number,
  hy: number,
  hz: number,
  r: number
): number {
  const qx = Math.abs(px) - hx;
  const qy = Math.abs(py - cy) - hy;
  const qz = Math.abs(pz) - hz;
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  const oz = Math.max(qz, 0);
  return Math.hypot(ox, oy, oz) + Math.min(Math.max(qx, qy, qz), 0) - r;
}

function segmentDist(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number
): number {
  const pax = px - ax;
  const pay = py - ay;
  const paz = pz - az;
  const bax = bx - ax;
  const bay = by - ay;
  const baz = bz - az;
  const denom = bax * bax + bay * bay + baz * baz;
  const h = denom > 1e-8 ? Math.max(0, Math.min(1, (pax * bax + pay * bay + paz * baz) / denom)) : 0;
  return Math.hypot(pax - bax * h, pay - bay * h, paz - baz * h);
}

export function nexusSdfCoords(x: number, y: number, z: number): number {
  const dLower = roundedBoxAt(x, y, z, -18, 28, 3.5, 28, 6.5);
  const dUpper = roundedBoxAt(x, y, z, 18, 22, 3.5, 22, 6.5);
  const dDecks = Math.min(dLower, dUpper);

  const dShaft = segmentDist(x, y, z, 0, -20, 0, 0, 20, 0) - 9.0;

  const u = Math.max(Math.abs(x), Math.abs(z));
  const v = Math.min(Math.abs(x), Math.abs(z));
  const s1 = segmentDist(v, y, u, 0, -19, 28, 0, -10, 38) - 7.5;
  const s2 = segmentDist(v, y, u, 0, -10, 38, 0, 8, 36) - 7.5;
  const s3 = segmentDist(v, y, u, 0, 8, 36, 0, 17, 24) - 7.5;
  const dTunnel = smin(smin(s1, s2, 2.5), s3, 2.5);

  const dMain = smin(dDecks, dShaft, 4.5);
  return smin(dMain, dTunnel, 4.2);
}

export function nexusSdf(p: THREE.Vector3): number {
  return nexusSdfCoords(p.x, p.y, p.z);
}

export function nexusInwardNormal(p: THREE.Vector3, out = new THREE.Vector3()): THREE.Vector3 {
  const eps = 0.02;
  const gx = nexusSdfCoords(p.x + eps, p.y, p.z) - nexusSdfCoords(p.x - eps, p.y, p.z);
  const gy = nexusSdfCoords(p.x, p.y + eps, p.z) - nexusSdfCoords(p.x, p.y - eps, p.z);
  const gz = nexusSdfCoords(p.x, p.y, p.z + eps) - nexusSdfCoords(p.x, p.y, p.z - eps);
  out.set(-gx, -gy, -gz);
  if (out.lengthSq() < 1e-12) {
    return out.set(0, 1, 0);
  }
  return out.normalize();
}

const NEXUS_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uBeatPulse;
  uniform vec3 uBikePos[4];
  uniform vec3 uBikeFwd[4];
  uniform vec3 uBikeColor[4];
  uniform float uBikeAlive[4];

  varying vec3 vWorldPos;
  varying vec3 vNormalWorld;

  ${GLSL_COMMON_HELPERS}

  void main() {
    vec3 inwardN = normalize(vNormalWorld);
    vec3 viewDir = normalize(cameraPosition - vWorldPos);

    vec3 absN = abs(inwardN);
    vec3 blend = pow(absN, vec3(6.0));
    blend /= max(blend.x + blend.y + blend.z, 0.0001);

    float freq = 0.16;
    float gx = max(gridLine(vWorldPos.y * freq, 1.15), gridLine(vWorldPos.z * freq, 1.15));
    float gy = max(gridLine(vWorldPos.x * freq, 1.15), gridLine(vWorldPos.z * freq, 1.15));
    float gz = max(gridLine(vWorldPos.x * freq, 1.15), gridLine(vWorldPos.y * freq, 1.15));
    float baseGrid = gx * blend.x + gy * blend.y + gz * blend.z;

    float sx = max(gridLine(vWorldPos.y * freq * 2.0, 0.8), gridLine(vWorldPos.z * freq * 2.0, 0.8));
    float sy = max(gridLine(vWorldPos.x * freq * 2.0, 0.8), gridLine(vWorldPos.z * freq * 2.0, 0.8));
    float sz = max(gridLine(vWorldPos.x * freq * 2.0, 0.8), gridLine(vWorldPos.y * freq * 2.0, 0.8));
    float subGrid = (sx * blend.x + sy * blend.y + sz * blend.z) * 0.16;

    float cellId = hash13(floor(vWorldPos * freq));

    // Restrained cool architectural palette (no blinking yellow floor bands)
    float upperMix = smoothstep(-4.0, 8.0, vWorldPos.y);
    float rho = length(vWorldPos.xz);
    float inShaft = (1.0 - smoothstep(8.5, 13.5, rho)) * (1.0 - smoothstep(10.0, 22.0, abs(vWorldPos.y)));
    float inTunnel = smoothstep(28.0, 33.5, max(abs(vWorldPos.x), abs(vWorldPos.z)))
      + (1.0 - smoothstep(5.0, 9.5, abs(vWorldPos.y))) * smoothstep(12.0, 18.0, rho);
    float zoneConnector = clamp(max(inShaft, inTunnel), 0.0, 1.0);

    vec3 lowerSteel = vec3(0.16, 0.50, 0.70);
    vec3 upperIndigo = vec3(0.32, 0.42, 0.76);
    vec3 connectorSlate = vec3(0.38, 0.54, 0.68);

    vec3 deckAccent = mix(lowerSteel, upperIndigo, upperMix);
    vec3 zoneAccent = mix(deckAccent, connectorSlate, zoneConnector);

    float camDist = length(cameraPosition - vWorldPos);
    float distFade = mix(1.0, 0.44, smoothstep(18.0, 110.0, camDist));

    vec3 baseDark = mix(vec3(0.004, 0.010, 0.022), vec3(0.012, 0.010, 0.026), upperMix);
    baseDark *= (0.85 + 0.3 * cellId);

    float fresnel = pow(1.0 - max(dot(viewDir, inwardN), 0.0), 3.2);
    baseDark += zoneAccent * 0.06 * fresnel;

    vec3 gridContrib = zoneAccent * clamp(baseGrid + subGrid, 0.0, 1.0) * (0.31 * distFade);
    gridContrib += connectorSlate * zoneConnector * 0.05;

    vec3 reflectionContrib = bikeReflections(vWorldPos, fresnel);
    vec3 color = baseDark + gridContrib + reflectionContrib;

    gl_FragColor = vec4(color, 1.0);
  }
`;

let cachedNexusGeometry: THREE.BufferGeometry | null = null;

export function getNexusSurfaceGeometry(): THREE.BufferGeometry {
  if (!cachedNexusGeometry) {
    cachedNexusGeometry = buildInteriorSurfaceNetsGeometry(
      nexusSdf,
      nexusInwardNormal,
      new THREE.Vector3(-50, -32, -50),
      new THREE.Vector3(50, 32, 50),
      68,
      46,
      68
    );
  }
  return cachedNexusGeometry;
}

export const NEXUS_LEVEL: ArenaLevel = {
  id: 'nexus',
  index: 5,
  name: 'NEXUS CITADEL',
  shortName: 'NEXUS',
  subtitle: 'Dual-deck fortress linked by 4 speed ramp-tunnels & a central vortex shaft',
  mechanicTag: 'MULTI-DECK RAMPS & SHAFT',
  accentHex: 0x60a5fa,
  accentCss: '#60a5fa',
  radarRadius: 52,
  broadphaseRadius: 68,

  signedDistance(p: THREE.Vector3): number {
    return nexusSdf(p);
  },

  inwardNormal(p: THREE.Vector3, out = new THREE.Vector3()): THREE.Vector3 {
    return nexusInwardNormal(p, out);
  },

  projectToSurface(p: THREE.Vector3, out = new THREE.Vector3()): THREE.Vector3 {
    out.copy(p);
    const inward = new THREE.Vector3();
    for (let i = 0; i < 5; i++) {
      const d = nexusSdf(out);
      if (Math.abs(d) < 1e-4) break;
      nexusInwardNormal(out, inward);
      const step = Math.max(-4, Math.min(4, d));
      out.addScaledVector(inward, step);
    }
    return out;
  },

  clampCameraPosition(camPos, focusPos, focusUp, margin = 1.25): THREE.Vector3 {
    return clampCameraInsideSurface(this, camPos, focusPos, focusUp, margin);
  },

  getAttractCamera(time: number) {
    const a = time * 0.24;
    const y = Math.sin(time * 0.35) * 18;
    const r = Math.abs(y) < 10 ? 5.5 : 16;
    const pos = new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r);
    if (nexusSdf(pos) > -2) {
      this.projectToSurface(pos, pos);
      pos.addScaledVector(this.inwardNormal(pos), 2.5);
    }
    const lookAt = new THREE.Vector3(Math.cos(a + 0.9) * 12, -y * 0.35, Math.sin(a + 0.9) * 12);
    return { pos, lookAt };
  },

  getSpawns(count = 4): SpawnPoint[] {
    const n = Math.max(1, Math.floor(count));
    if (n <= 4) {
      // Exact 4-fold rotational symmetry on Lower Deck: equidistant from shaft (25.45u) & ramps (18u)
      const raw: Array<{ pos: [number, number, number]; heading: [number, number, number] }> = [
        { pos: [18, -28, 18], heading: [-1, 0, 0] },
        { pos: [-18, -28, 18], heading: [0, 0, -1] },
        { pos: [-18, -28, -18], heading: [1, 0, 0] },
        { pos: [18, -28, -18], heading: [0, 0, 1] },
      ];
      return raw.slice(0, n).map((sp) => {
        const pos = this.projectToSurface(new THREE.Vector3(...sp.pos));
        const up = this.inwardNormal(pos);
        const fwd = new THREE.Vector3(...sp.heading);
        fwd.addScaledVector(up, -fwd.dot(up));
        if (fwd.lengthSq() < 1e-4) anyOrthogonalUnit(up, fwd);
        else fwd.normalize();
        return { pos, fwd };
      });
    }

    // Split across Lower Deck floor (y=-28) and Upper Deck floor (y=+10), launching tangentially around the shaft
    const lowerCount = Math.ceil(n / 2);
    const upperCount = n - lowerCount;
    const spawns: SpawnPoint[] = [];

    const addDeckRing = (ringCount: number, yHint: number, radius: number, dirSign: number, phaseOffset: number) => {
      for (let i = 0; i < ringCount; i++) {
        const phi = (i / ringCount) * Math.PI * 2 + phaseOffset;
        const pos = this.projectToSurface(
          new THREE.Vector3(Math.cos(phi) * radius, yHint, Math.sin(phi) * radius)
        );
        const up = this.inwardNormal(pos);
        const fwd = new THREE.Vector3(-Math.sin(phi) * dirSign, 0, Math.cos(phi) * dirSign);
        fwd.addScaledVector(up, -fwd.dot(up));
        if (fwd.lengthSq() < 1e-4) anyOrthogonalUnit(up, fwd);
        else fwd.normalize();
        spawns.push({ pos, fwd });
      }
    };

    addDeckRing(lowerCount, -28, 24, 1, 0.25);
    addDeckRing(upperCount, 8, 19, -1, 0.25 + Math.PI / Math.max(1, upperCount));
    return spawns;
  },

  getZoneModifier(pos: THREE.Vector3) {
    const rho = Math.hypot(pos.x, pos.z);
    if (rho < 10.5 && pos.y >= -26 && pos.y <= 22) {
      return {
        ...DEFAULT_ZONE_MODIFIER,
        speedMultiplier: 1.2,
        boostRechargeMultiplier: 2.0,
        surgeDuration: 0,
        zoneLabel: 'VORTEX CONDUIT',
      };
    }

    if (
      Math.max(Math.abs(pos.x), Math.abs(pos.z)) > 29.5 ||
      (Math.abs(pos.y) < 8.5 && rho > 13)
    ) {
      return {
        ...DEFAULT_ZONE_MODIFIER,
        speedMultiplier: 1.24,
        boostRechargeMultiplier: 2.0,
        surgeDuration: 0.5,
        zoneLabel: 'RAMP BOOST',
      };
    }

    return DEFAULT_ZONE_MODIFIER;
  },

  getRadarWireframes(): THREE.Vector3[][] {
    const lines: THREE.Vector3[][] = [];

    const l = 33;
    lines.push([
      new THREE.Vector3(-l, -18, -l),
      new THREE.Vector3(l, -18, -l),
      new THREE.Vector3(l, -18, l),
      new THREE.Vector3(-l, -18, l),
      new THREE.Vector3(-l, -18, -l),
    ]);

    const u = 27;
    lines.push([
      new THREE.Vector3(-u, 18, -u),
      new THREE.Vector3(u, 18, -u),
      new THREE.Vector3(u, 18, u),
      new THREE.Vector3(-u, 18, u),
      new THREE.Vector3(-u, 18, -u),
    ]);

    for (const sy of [-14, 0, 14]) {
      const ring: THREE.Vector3[] = [];
      for (let i = 0; i <= 20; i++) {
        const a = (i / 20) * Math.PI * 2;
        ring.push(new THREE.Vector3(Math.cos(a) * 9, sy, Math.sin(a) * 9));
      }
      lines.push(ring);
    }

    const dirs: Array<[number, number]> = [
      [0, 1],
      [0, -1],
      [1, 0],
      [-1, 0],
    ];
    for (const [dx, dz] of dirs) {
      lines.push([
        new THREE.Vector3(dx * 28, -19, dz * 28),
        new THREE.Vector3(dx * 38, -10, dz * 38),
        new THREE.Vector3(dx * 36, 8, dz * 36),
        new THREE.Vector3(dx * 24, 17, dz * 24),
      ]);
    }

    return lines;
  },

  buildVisuals(): LevelVisuals {
    const group = new THREE.Group();
    const geometry = getNexusSurfaceGeometry();
    const material = new THREE.ShaderMaterial({
      vertexShader: COMMON_VERTEX_SHADER,
      fragmentShader: NEXUS_FRAGMENT_SHADER,
      side: THREE.FrontSide,
      uniforms: createArenaUniforms(),
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    group.add(mesh);

    const disposables: Array<{ dispose: () => void }> = [material];

    // Dark metallic structural portal frames (no bright yellow/cyan/magenta floor hoops)
    const shaftRingGeo = new THREE.TorusGeometry(9.06, 0.12, 8, 48);
    shaftRingGeo.rotateX(Math.PI * 0.5);
    const frameMat = new THREE.MeshStandardMaterial({
      color: 0x121d2e,
      metalness: 0.88,
      roughness: 0.28,
    });
    const subtleRimMat = new THREE.MeshBasicMaterial({
      color: 0x385c7a,
      transparent: true,
      opacity: 0.18,
    });
    disposables.push(shaftRingGeo, frameMat, subtleRimMat);

    for (const sy of [-8.5, 8.5]) {
      const ring = new THREE.Mesh(shaftRingGeo, subtleRimMat);
      ring.position.y = sy;
      group.add(ring);
    }

    const archGeo = new THREE.TorusGeometry(7.35, 0.10, 8, 36);
    disposables.push(archGeo);

    const cardinalDirs: Array<[number, number, number]> = [
      [0, 0, 1],
      [0, 0, -1],
      [1, 0, 0],
      [-1, 0, 0],
    ];
    for (const [dx, , dz] of cardinalDirs) {
      const rotY = dx !== 0 ? Math.PI * 0.5 : 0;
      const lowerArch = new THREE.Mesh(archGeo, frameMat);
      lowerArch.position.set(dx * 33, -15, dz * 33);
      lowerArch.rotation.y = rotY;
      group.add(lowerArch);

      const upperArch = new THREE.Mesh(archGeo, frameMat);
      upperArch.position.set(dx * 29, 13, dz * 29);
      upperArch.rotation.y = rotY;
      group.add(upperArch);
    }

    const dustCount = 180;
    const dustPos = new Float32Array(dustCount * 3);
    for (let i = 0; i < dustCount; i++) {
      if (i < 60) {
        const a = Math.random() * Math.PI * 2;
        const r = Math.random() * 8.2;
        dustPos[i * 3] = Math.cos(a) * r;
        dustPos[i * 3 + 1] = -26 + Math.random() * 50;
        dustPos[i * 3 + 2] = Math.sin(a) * r;
      } else if (i < 120) {
        dustPos[i * 3] = (Math.random() * 2 - 1) * 30;
        dustPos[i * 3 + 1] = -26 + Math.random() * 14;
        dustPos[i * 3 + 2] = (Math.random() * 2 - 1) * 30;
      } else {
        dustPos[i * 3] = (Math.random() * 2 - 1) * 24;
        dustPos[i * 3 + 1] = 10 + Math.random() * 14;
        dustPos[i * 3 + 2] = (Math.random() * 2 - 1) * 24;
      }
    }
    const dust = createDustPoints(dustPos, 0x7dd3fc, 0.34, 0.30);
    group.add(dust.points);
    disposables.push(dust.points.geometry, dust.material);

    return {
      group,
      update(time, beatPulse, cycles) {
        updateArenaUniforms(material.uniforms, time, beatPulse, cycles);
        dust.points.rotation.y = time * 0.02;
      },
      dispose() {
        for (const d of disposables) d.dispose();
      },
    };
  },
};

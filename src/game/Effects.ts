import * as THREE from 'three';
import { getProceduralTextures } from './Textures.ts';

interface PulseRing {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  age: number;
  lifetime: number;
  maxScale: number;
}

interface Spark {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  color: THREE.Color;
  age: number;
  lifetime: number;
}

const MAX_SPARKS = 220;

export class EffectsManager {
  public readonly group = new THREE.Group();
  private readonly rings: PulseRing[] = [];
  private readonly sparks: Spark[] = [];

  private readonly sparkGeo: THREE.BufferGeometry;
  private readonly sparkMat: THREE.PointsMaterial;
  private readonly sparkPoints: THREE.Points;
  private readonly sparkPositions = new Float32Array(MAX_SPARKS * 3);
  private readonly sparkColors = new Float32Array(MAX_SPARKS * 3);

  private readonly ringGeo = new THREE.RingGeometry(0.65, 1.0, 32);
  private readonly _q = new THREE.Quaternion();
  private readonly _z = new THREE.Vector3(0, 0, 1);

  constructor() {
    this.sparkGeo = new THREE.BufferGeometry();
    this.sparkGeo.setAttribute('position', new THREE.BufferAttribute(this.sparkPositions, 3));
    this.sparkGeo.setAttribute('color', new THREE.BufferAttribute(this.sparkColors, 3));
    this.sparkGeo.setDrawRange(0, 0);

    this.sparkMat = new THREE.PointsMaterial({
      size: 0.72,
      map: getProceduralTextures().particleGlowMap,
      vertexColors: true,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    this.sparkPoints = new THREE.Points(this.sparkGeo, this.sparkMat);
    this.sparkPoints.frustumCulled = false;
    this.group.add(this.sparkPoints);
  }

  public spawnPulseRing(
    pos: THREE.Vector3,
    normal: THREE.Vector3,
    colorHex: number,
    maxScale = 5.5,
    lifetime = 0.45
  ): void {
    const material = new THREE.MeshBasicMaterial({
      color: colorHex,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.ringGeo, material);
    mesh.position.copy(pos).addScaledVector(normal, 0.12);
    this._q.setFromUnitVectors(this._z, normal.clone().normalize());
    mesh.quaternion.copy(this._q);
    mesh.scale.setScalar(0.5);
    this.group.add(mesh);

    this.rings.push({
      mesh,
      material,
      age: 0,
      lifetime,
      maxScale,
    });
  }

  public spawnSparks(
    pos: THREE.Vector3,
    dirHint: THREE.Vector3,
    colorHex: number,
    count: number,
    speed: number,
    lifetime = 0.55
  ): void {
    const baseColor = new THREE.Color(colorHex);
    for (let i = 0; i < count; i++) {
      if (this.sparks.length >= MAX_SPARKS) {
        this.sparks.shift();
      }
      const jitter = new THREE.Vector3(
        (Math.random() - 0.5) * 2,
        (Math.random() - 0.5) * 2,
        (Math.random() - 0.5) * 2
      )
        .normalize()
        .multiplyScalar(speed * (0.45 + Math.random() * 0.75));
      const vel = dirHint.clone().multiplyScalar(speed * 0.4).add(jitter);

      this.sparks.push({
        pos: pos.clone(),
        vel,
        color: baseColor.clone(),
        age: 0,
        lifetime: lifetime * (0.7 + Math.random() * 0.5),
      });
    }
  }

  public update(dt: number): void {
    // Update pulse rings
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      r.age += dt;
      const t = r.age / r.lifetime;
      if (t >= 1) {
        this.group.remove(r.mesh);
        r.material.dispose();
        this.rings.splice(i, 1);
        continue;
      }
      const scale = 0.5 + (r.maxScale - 0.5) * (1 - Math.pow(1 - t, 2.2));
      r.mesh.scale.setScalar(scale);
      r.material.opacity = (1 - t) * 0.85;
    }

    // Update sparks
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const s = this.sparks[i];
      s.age += dt;
      if (s.age >= s.lifetime) {
        this.sparks.splice(i, 1);
        continue;
      }
      s.vel.y -= 18 * dt;
      s.pos.addScaledVector(s.vel, dt);
    }

    const count = Math.min(this.sparks.length, MAX_SPARKS);
    for (let i = 0; i < count; i++) {
      const s = this.sparks[i];
      const fade = 1 - s.age / s.lifetime;
      this.sparkPositions[i * 3] = s.pos.x;
      this.sparkPositions[i * 3 + 1] = s.pos.y;
      this.sparkPositions[i * 3 + 2] = s.pos.z;
      this.sparkColors[i * 3] = s.color.r * fade;
      this.sparkColors[i * 3 + 1] = s.color.g * fade;
      this.sparkColors[i * 3 + 2] = s.color.b * fade;
    }

    const posAttr = this.sparkGeo.getAttribute('position') as THREE.BufferAttribute;
    const colAttr = this.sparkGeo.getAttribute('color') as THREE.BufferAttribute;
    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
    this.sparkGeo.setDrawRange(0, count);
  }

  public clear(): void {
    for (const r of this.rings) {
      this.group.remove(r.mesh);
      r.material.dispose();
    }
    this.rings.length = 0;
    this.sparks.length = 0;
    this.sparkGeo.setDrawRange(0, 0);
  }

  public dispose(): void {
    this.clear();
    this.ringGeo.dispose();
    this.sparkGeo.dispose();
    this.sparkMat.dispose();
  }
}

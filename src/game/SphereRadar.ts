import * as THREE from 'three';
import { SPHERE_LEVEL, type ArenaLevel } from './levels/index.ts';

export interface RadarCycle {
  pos: THREE.Vector3;
  cssColor: string;
  alive: boolean;
  isFocused: boolean;
  trailStrokes: readonly (readonly THREE.Vector3[])[];
}

export class SphereRadar {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly basisInv = new THREE.Matrix4();
  private readonly _right = new THREE.Vector3();
  private readonly _up = new THREE.Vector3();
  private readonly _fwd = new THREE.Vector3();
  private readonly _tmp = new THREE.Vector3();

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not initialize 2D context for radar');
    }
    this.ctx = ctx;
  }

  public render(
    cycles: readonly RadarCycle[],
    observerFwd: THREE.Vector3,
    observerUp: THREE.Vector3,
    level: ArenaLevel = SPHERE_LEVEL
  ): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssSize = this.canvas.clientWidth || 118;
    const targetPx = Math.round(cssSize * dpr);
    if (this.canvas.width !== targetPx || this.canvas.height !== targetPx) {
      this.canvas.width = targetPx;
      this.canvas.height = targetPx;
    }

    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const r = w * 0.42;
    const scaleRadius = level.radarRadius;

    ctx.clearRect(0, 0, w, h);

    // Orient radar around observer's heading yaw while keeping world Y recognizable
    this._up.set(0, 1, 0);
    const flatFwd = observerFwd.clone();
    flatFwd.y = 0;
    if (flatFwd.lengthSq() < 0.01) {
      flatFwd.copy(observerUp).negate();
      flatFwd.y = 0;
    }
    if (flatFwd.lengthSq() < 0.001) {
      flatFwd.set(0, 0, -1);
    } else {
      flatFwd.normalize();
    }
    this._fwd.copy(flatFwd);
    this._right.crossVectors(this._up, this._fwd).normalize();

    this.basisInv.makeBasis(this._right, this._up, this._fwd).transpose();

    // Outer radar reticle ring
    ctx.strokeStyle = level.accentCss;
    ctx.globalAlpha = 0.45;
    ctx.lineWidth = Math.max(1, dpr);
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();

    const tilt = 0.28;
    const cosT = Math.cos(tilt);
    const sinT = Math.sin(tilt);

    const project = (v: THREE.Vector3): { x: number; y: number; z: number } => {
      this._tmp.copy(v).applyMatrix4(this.basisInv);
      const x = this._tmp.x;
      const y = this._tmp.y * cosT - this._tmp.z * sinT;
      const z = this._tmp.y * sinT + this._tmp.z * cosT;
      return {
        x: cx + (x / scaleRadius) * r,
        y: cy - (y / scaleRadius) * r,
        z: z / scaleRadius,
      };
    };

    // Level-specific 3D wireframe landmarks
    ctx.strokeStyle = level.accentCss;
    ctx.globalAlpha = 0.24;
    ctx.lineWidth = Math.max(0.8, dpr * 0.75);
    const wireframes = level.getRadarWireframes();
    for (const poly of wireframes) {
      if (poly.length < 2) continue;
      ctx.beginPath();
      for (let i = 0; i < poly.length; i++) {
        const p = project(poly[i]);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // Draw miniature trails inside radar
    for (const c of cycles) {
      if (!c.alive) continue;
      ctx.strokeStyle = c.cssColor;
      ctx.globalAlpha = 0.56;
      ctx.lineWidth = Math.max(1, dpr * 1.1);
      for (const stroke of c.trailStrokes) {
        if (stroke.length < 2) continue;
        ctx.beginPath();
        const stride = Math.max(1, Math.floor(stroke.length / 42));
        let started = false;
        for (let i = 0; i < stroke.length; i += stride) {
          const p = project(stroke[i]);
          if (!started) {
            ctx.moveTo(p.x, p.y);
            started = true;
          } else {
            ctx.lineTo(p.x, p.y);
          }
        }
        const last = project(stroke[stroke.length - 1]);
        ctx.lineTo(last.x, last.y);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;

    // Draw cycle dots (sorted back-to-front by z)
    const dots = cycles
      .filter((c) => c.alive)
      .map((c) => ({ c, p: project(c.pos) }))
      .sort((a, b) => a.p.z - b.p.z);

    for (const { c, p } of dots) {
      const dotR = (c.isFocused ? 4.0 : 2.8) * dpr;
      ctx.fillStyle = c.cssColor;
      ctx.shadowColor = c.cssColor;
      ctx.shadowBlur = 8 * dpr;
      ctx.beginPath();
      ctx.arc(p.x, p.y, dotR, 0, Math.PI * 2);
      ctx.fill();

      if (c.isFocused) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.2 * dpr;
        ctx.stroke();
      }
    }
    ctx.shadowBlur = 0;
  }
}

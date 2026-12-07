import * as THREE from 'three';
import { BIKE_SPEED } from './constants.ts';
import { getProceduralTextures } from './Textures.ts';

/**
 * High-detail procedural Tron: Legacy light cycle with woven carbon-fiber PBR armor,
 * clearcoat canopy, sculpted TubeGeometry neon pipes, spinning hubless mega-wheels,
 * crouched rider, and back-mounted glowing Identity Disc.
 */
export class CycleMesh {
  public readonly root = new THREE.Group();
  public readonly bodyPivot = new THREE.Group();
  public readonly light: THREE.PointLight;
  public readonly reticle: THREE.Group;

  private readonly obsidianArmorMat: THREE.MeshPhysicalMaterial;
  private readonly darkGlassMat: THREE.MeshPhysicalMaterial;
  private readonly titaniumMat: THREE.MeshStandardMaterial;
  private readonly tireMat: THREE.MeshStandardMaterial;
  private readonly neonCoreMat: THREE.MeshBasicMaterial;
  private readonly neonEdgeMat: THREE.MeshStandardMaterial;

  private readonly reticleOuterMat: THREE.MeshBasicMaterial;
  private readonly reticleInnerMat: THREE.MeshBasicMaterial;
  private readonly reticleRingGroup = new THREE.Group();
  private emitterCore!: THREE.Mesh;

  private readonly wheelSpinners: THREE.Group[] = [];
  private readonly basisMatrix = new THREE.Matrix4();
  private readonly _right = new THREE.Vector3();
  private readonly _up = new THREE.Vector3();
  private readonly _fwd = new THREE.Vector3();
  private readonly _zAxis = new THREE.Vector3(0, 0, 1);
  private readonly _q = new THREE.Quaternion();

  private currentBank = 0;
  private currentPitch = 0;

  constructor(colorHex: number, isPlayer: boolean) {
    this.root.add(this.bodyPivot);

    const textures = getProceduralTextures();
    const brightCore = new THREE.Color(colorHex).lerp(new THREE.Color(0xffffff), 0.32);

    this.obsidianArmorMat = new THREE.MeshPhysicalMaterial({
      color: 0x0a101a,
      map: textures.panelDetailMap,
      normalMap: textures.carbonNormalMap,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughnessMap: textures.carbonRoughnessMap,
      metalness: 0.86,
      roughness: 0.26,
      clearcoat: 1.0,
      clearcoatRoughness: 0.08,
      envMapIntensity: 1.75,
    });

    this.darkGlassMat = new THREE.MeshPhysicalMaterial({
      color: 0x030710,
      metalness: 0.94,
      roughness: 0.06,
      clearcoat: 1.0,
      clearcoatRoughness: 0.04,
      envMapIntensity: 2.2,
    });

    this.titaniumMat = new THREE.MeshStandardMaterial({
      color: 0x1d2838,
      metalness: 0.92,
      roughness: 0.28,
      envMapIntensity: 1.5,
    });

    this.tireMat = new THREE.MeshStandardMaterial({
      color: 0x06090f,
      bumpMap: textures.treadBumpMap,
      bumpScale: 0.035,
      metalness: 0.32,
      roughness: 0.52,
      envMapIntensity: 0.9,
    });

    this.neonCoreMat = new THREE.MeshBasicMaterial({
      color: brightCore,
    });

    this.neonEdgeMat = new THREE.MeshStandardMaterial({
      color: colorHex,
      emissive: colorHex,
      emissiveIntensity: 2.6,
      roughness: 0.2,
      metalness: 0.2,
    });

    this.buildBodyCowling();
    this.buildNeonPipes();
    this.buildSideVentsAndTail();
    this.buildMegaWheel(1.22);
    this.buildMegaWheel(-1.18);
    this.buildCrouchedRider();

    // Subtle undercarriage neon glow bar
    const underGeo = new THREE.BoxGeometry(0.32, 0.04, 1.55);
    const under = new THREE.Mesh(underGeo, this.neonEdgeMat);
    under.position.set(0, 0.14, 0.02);
    this.bodyPivot.add(under);

    // Balanced local point light illuminates wheel treads & nearby grid without blowing out silhouette
    this.light = new THREE.PointLight(colorHex, isPlayer ? 7.5 : 3.8, isPlayer ? 16 : 12, 1.75);
    this.light.position.set(0, 1.35, 0.15);
    this.root.add(this.light);

    // Upgraded holographic airborne landing reticle
    this.reticle = new THREE.Group();
    this.reticle.visible = false;
    this.reticleOuterMat = new THREE.MeshBasicMaterial({
      color: colorHex,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.88,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.reticleInnerMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.78,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    const outerRing = new THREE.Mesh(new THREE.RingGeometry(1.75, 2.05, 40), this.reticleOuterMat);
    const midRing = new THREE.Mesh(
      new THREE.RingGeometry(1.15, 1.28, 32, 1, 0, Math.PI * 1.45),
      this.reticleOuterMat
    );
    const innerRing = new THREE.Mesh(new THREE.RingGeometry(0.42, 0.64, 28), this.reticleInnerMat);
    this.reticleRingGroup.add(outerRing, midRing);
    this.reticle.add(this.reticleRingGroup, innerRing);
  }

  private buildBodyCowling(): void {
    // Smooth aerodynamic side profile (shape X -> +Z forward, shape Y -> +Y up)
    const bodyShape = new THREE.Shape();
    bodyShape.moveTo(-1.32, 0.42);
    bodyShape.lineTo(-0.88, 0.24);
    bodyShape.lineTo(0.85, 0.24);
    bodyShape.quadraticCurveTo(1.52, 0.34, 1.62, 0.74);
    bodyShape.quadraticCurveTo(1.48, 1.12, 0.88, 1.06);
    bodyShape.quadraticCurveTo(0.28, 0.98, -0.05, 0.84);
    bodyShape.quadraticCurveTo(-0.42, 0.82, -0.82, 1.04);
    bodyShape.quadraticCurveTo(-1.26, 1.02, -1.44, 0.68);
    bodyShape.closePath();

    const bodyGeo = new THREE.ExtrudeGeometry(bodyShape, {
      depth: 0.38,
      bevelEnabled: true,
      bevelThickness: 0.14,
      bevelSize: 0.09,
      bevelSegments: 4,
      curveSegments: 16,
    });
    bodyGeo.rotateY(-Math.PI / 2);
    // Center symmetrically on X
    bodyGeo.computeBoundingBox();
    const bb = bodyGeo.boundingBox!;
    const cx = 0.5 * (bb.min.x + bb.max.x);
    bodyGeo.translate(-cx, 0, 0);

    const chassis = new THREE.Mesh(bodyGeo, this.obsidianArmorMat);
    this.bodyPivot.add(chassis);

    // Swept glossy dark-glass nose canopy fairing
    const canopyShape = new THREE.Shape();
    canopyShape.moveTo(0.12, 0.84);
    canopyShape.quadraticCurveTo(0.65, 1.18, 1.32, 0.96);
    canopyShape.quadraticCurveTo(1.05, 0.78, 0.24, 0.76);
    canopyShape.closePath();

    const canopyGeo = new THREE.ExtrudeGeometry(canopyShape, {
      depth: 0.34,
      bevelEnabled: true,
      bevelThickness: 0.08,
      bevelSize: 0.06,
      bevelSegments: 3,
      curveSegments: 12,
    });
    canopyGeo.rotateY(-Math.PI / 2);
    canopyGeo.computeBoundingBox();
    const cbb = canopyGeo.boundingBox!;
    canopyGeo.translate(-0.5 * (cbb.min.x + cbb.max.x), 0, 0);

    const canopy = new THREE.Mesh(canopyGeo, this.darkGlassMat);
    this.bodyPivot.add(canopy);

    // Sculpted side fender shrouds hugging front & rear wheels
    const fenderGeo = new THREE.CylinderGeometry(0.7, 0.7, 0.12, 24, 1, true, -0.85, 2.35);
    fenderGeo.rotateZ(Math.PI / 2);

    for (const zPos of [1.22, -1.18]) {
      for (const sign of [-1, 1]) {
        const fender = new THREE.Mesh(fenderGeo, this.obsidianArmorMat);
        fender.position.set(sign * 0.34, 0.6, zPos);
        this.bodyPivot.add(fender);
      }
    }

    // Titanium clip-on handlebars & front fork struts
    const barGeo = new THREE.CylinderGeometry(0.032, 0.032, 0.78, 10);
    barGeo.rotateZ(Math.PI / 2);
    const bars = new THREE.Mesh(barGeo, this.titaniumMat);
    bars.position.set(0, 1.0, 0.56);
    this.bodyPivot.add(bars);
  }

  private buildNeonPipes(): void {
    // Flowing lateral neon chassis light-pipes on left & right flanks
    for (const sign of [-1, 1]) {
      const flankCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(sign * 0.36, 0.34, -1.36),
        new THREE.Vector3(sign * 0.4, 0.52, -0.58),
        new THREE.Vector3(sign * 0.41, 0.54, 0.18),
        new THREE.Vector3(sign * 0.38, 0.78, 1.02),
        new THREE.Vector3(sign * 0.24, 0.68, 1.58),
      ]);
      const flankPipe = new THREE.Mesh(
        new THREE.TubeGeometry(flankCurve, 28, 0.032, 8, false),
        this.neonEdgeMat
      );
      this.bodyPivot.add(flankPipe);

      // Swept upper cowl neon contour strip
      const cowlCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(sign * 0.26, 0.92, 0.22),
        new THREE.Vector3(sign * 0.28, 1.08, 0.76),
        new THREE.Vector3(sign * 0.2, 0.96, 1.38),
      ]);
      const cowlPipe = new THREE.Mesh(
        new THREE.TubeGeometry(cowlCurve, 16, 0.025, 8, false),
        this.neonCoreMat
      );
      this.bodyPivot.add(cowlPipe);
    }

    // Center cowl spine laser blade
    const spineCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0.96, 0.14),
      new THREE.Vector3(0, 1.15, 0.74),
      new THREE.Vector3(0, 0.95, 1.48),
      new THREE.Vector3(0, 0.66, 1.66),
    ]);
    const spinePipe = new THREE.Mesh(
      new THREE.TubeGeometry(spineCurve, 20, 0.028, 8, false),
      this.neonCoreMat
    );
    this.bodyPivot.add(spinePipe);
  }

  private buildSideVentsAndTail(): void {
    // Concept 1 glowing 3-slat side intake louvers on both flanks
    const slatGeo = new THREE.BoxGeometry(0.05, 0.19, 0.045);
    for (const sign of [-1, 1]) {
      for (let i = 0; i < 3; i++) {
        const slat = new THREE.Mesh(slatGeo, this.neonCoreMat);
        slat.position.set(sign * 0.34, 0.66, -0.34 + i * 0.11);
        slat.rotation.x = 0.28;
        this.bodyPivot.add(slat);
      }
    }

    // Twin angled titanium tail fins + full-height rear plasma ribbon emitter at z = -1.58
    const finGeo = new THREE.BoxGeometry(0.055, 0.56, 0.58);
    for (const sign of [-1, 1]) {
      const fin = new THREE.Mesh(finGeo, this.titaniumMat);
      fin.position.set(sign * 0.24, 0.92, -1.34);
      fin.rotation.x = -0.18;
      fin.rotation.z = -sign * 0.16;
      this.bodyPivot.add(fin);
    }

    const emitterHousing = new THREE.Mesh(
      new THREE.BoxGeometry(0.24, 1.18, 0.22),
      this.titaniumMat
    );
    emitterHousing.position.set(0, 0.76, -1.48);
    this.bodyPivot.add(emitterHousing);

    // Tall glowing emitter core matching WALL_HEIGHT (1.48) so ribbon visibly pours out of the tail
    this.emitterCore = new THREE.Mesh(
      new THREE.BoxGeometry(0.11, 1.32, 0.12),
      this.neonCoreMat
    );
    this.emitterCore.position.set(0, 0.78, -1.58);
    this.emitterCore.visible = false;
    this.bodyPivot.add(this.emitterCore);
  }

  private buildMegaWheel(zPos: number): void {
    const wheelGroup = new THREE.Group();
    wheelGroup.position.set(0, 0.58, zPos);

    // Wide sculpted tire profile via LatheGeometry (revolved around Y, then rotated around Z to roll along Z)
    const pts: THREE.Vector2[] = [];
    const outerR = 0.6;
    const innerR = 0.41;
    const halfW = 0.24;
    pts.push(new THREE.Vector2(innerR, -halfW * 0.72));
    pts.push(new THREE.Vector2(outerR - 0.06, -halfW));
    pts.push(new THREE.Vector2(outerR, -halfW * 0.52));
    pts.push(new THREE.Vector2(outerR + 0.015, 0));
    pts.push(new THREE.Vector2(outerR, halfW * 0.52));
    pts.push(new THREE.Vector2(outerR - 0.06, halfW));
    pts.push(new THREE.Vector2(innerR, halfW * 0.72));
    pts.push(new THREE.Vector2(innerR, -halfW * 0.72));

    const tireGeo = new THREE.LatheGeometry(pts, 32);
    tireGeo.rotateZ(Math.PI / 2);
    const tire = new THREE.Mesh(tireGeo, this.tireMat);
    wheelGroup.add(tire);

    // Dark anodized inner stator ring inside hubless cavity
    const statorGeo = new THREE.CylinderGeometry(0.41, 0.41, 0.34, 28, 1, true);
    statorGeo.rotateZ(Math.PI / 2);
    const stator = new THREE.Mesh(statorGeo, this.titaniumMat);
    wheelGroup.add(stator);

    // Twin glowing inner neon core rims + outer neon accent rings on both faces
    const coreRimGeo = new THREE.TorusGeometry(0.42, 0.036, 10, 32);
    const outerHaloGeo = new THREE.TorusGeometry(0.49, 0.018, 8, 32);
    for (const sign of [-1, 1]) {
      const coreRim = new THREE.Mesh(coreRimGeo, this.neonCoreMat);
      coreRim.rotation.y = Math.PI / 2;
      coreRim.position.x = sign * 0.19;
      wheelGroup.add(coreRim);

      const haloRim = new THREE.Mesh(outerHaloGeo, this.neonEdgeMat);
      haloRim.rotation.y = Math.PI / 2;
      haloRim.position.x = sign * 0.22;
      wheelGroup.add(haloRim);
    }

    // Spinning inner hubless energy vanes (gives unmistakable motion blur / speed cue)
    const spinner = new THREE.Group();
    const vaneGeo = new THREE.BoxGeometry(0.28, 0.045, 0.12);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const vane = new THREE.Mesh(vaneGeo, this.neonEdgeMat);
      vane.position.set(0, Math.cos(a) * 0.36, Math.sin(a) * 0.36);
      vane.rotation.x = -a;
      spinner.add(vane);
    }
    wheelGroup.add(spinner);
    this.wheelSpinners.push(spinner);

    this.bodyPivot.add(wheelGroup);
  }

  private buildCrouchedRider(): void {
    const riderGroup = new THREE.Group();
    this.bodyPivot.add(riderGroup);

    // Contoured crouched torso armor
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.21, 0.48, 8, 14), this.obsidianArmorMat);
    torso.position.set(0, 1.15, -0.14);
    torso.rotation.x = 1.08;
    riderGroup.add(torso);

    // Sculpted shoulder pads with neon accent strips
    const shoulderGeo = new THREE.SphereGeometry(0.14, 12, 10);
    const shoulderStripGeo = new THREE.BoxGeometry(0.05, 0.04, 0.18);
    for (const sign of [-1, 1]) {
      const shoulder = new THREE.Mesh(shoulderGeo, this.obsidianArmorMat);
      shoulder.position.set(sign * 0.23, 1.21, 0.08);
      riderGroup.add(shoulder);

      const strip = new THREE.Mesh(shoulderStripGeo, this.neonEdgeMat);
      strip.position.set(sign * 0.28, 1.24, 0.08);
      riderGroup.add(strip);

      // Arms reaching forward to clip-on handlebars
      const arm = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.065, 0.42, 6, 10),
        this.obsidianArmorMat
      );
      arm.position.set(sign * 0.3, 1.11, 0.34);
      arm.rotation.x = 1.25;
      arm.rotation.z = sign * 0.22;
      riderGroup.add(arm);

      // Thighs gripping lower fairing
      const leg = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.095, 0.42, 6, 10),
        this.obsidianArmorMat
      );
      leg.position.set(sign * 0.25, 0.84, -0.24);
      leg.rotation.x = 0.82;
      riderGroup.add(leg);
    }

    // Sleek aerodynamic helmet + dark glass visor + neon brow arc
    const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.195, 18, 14), this.obsidianArmorMat);
    helmet.scale.set(0.92, 0.98, 1.18);
    helmet.position.set(0, 1.37, 0.25);
    riderGroup.add(helmet);

    const visor = new THREE.Mesh(
      new THREE.SphereGeometry(0.188, 16, 12, -Math.PI * 0.35, Math.PI * 0.7, 0.7, 0.9),
      this.darkGlassMat
    );
    visor.rotation.y = Math.PI / 2;
    visor.position.set(0, 1.37, 0.29);
    riderGroup.add(visor);

    const visorGlow = new THREE.Mesh(
      new THREE.TorusGeometry(0.165, 0.016, 8, 20, Math.PI * 0.75),
      this.neonCoreMat
    );
    visorGlow.rotation.x = Math.PI / 2 + 0.15;
    visorGlow.rotation.z = -Math.PI * 0.875;
    visorGlow.position.set(0, 1.39, 0.3);
    riderGroup.add(visorGlow);

    // Iconic Back-Mounted Glowing Identity Disc (focal silhouette detail from chase view)
    const discGroup = new THREE.Group();
    discGroup.position.set(0, 1.28, -0.14);
    discGroup.rotation.x = -0.52;

    const discPlate = new THREE.Mesh(
      new THREE.CylinderGeometry(0.24, 0.24, 0.045, 24),
      this.titaniumMat
    );
    discPlate.rotation.x = Math.PI / 2;
    discGroup.add(discPlate);

    const discOuterRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.24, 0.028, 10, 28),
      this.neonCoreMat
    );
    discGroup.add(discOuterRing);

    const discInnerRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.12, 0.016, 8, 24),
      this.neonEdgeMat
    );
    discInnerRing.position.z = -0.022;
    discGroup.add(discInnerRing);

    riderGroup.add(discGroup);
  }

  public syncTransform(
    pos: THREE.Vector3,
    fwd: THREE.Vector3,
    up: THREE.Vector3,
    steerInput: number,
    verticalVelRatio: number,
    dt: number,
    wheelSpeed = BIKE_SPEED
  ): void {
    this.root.position.copy(pos);

    this._fwd.copy(fwd).normalize();
    this._up.copy(up).normalize();
    this._right.crossVectors(this._up, this._fwd).normalize();
    this._fwd.crossVectors(this._right, this._up).normalize();

    this.basisMatrix.makeBasis(this._right, this._up, this._fwd);
    this.root.quaternion.setFromRotationMatrix(this.basisMatrix);

    // Smooth turn banking + pitch tilt
    const targetBank = -steerInput * 0.56;
    const targetPitch = Math.max(-0.48, Math.min(0.48, -verticalVelRatio * 0.44));
    const lerpAlpha = 1 - Math.exp(-18 * dt);
    this.currentBank += (targetBank - this.currentBank) * lerpAlpha;
    this.currentPitch += (targetPitch - this.currentPitch) * lerpAlpha;

    this.bodyPivot.rotation.z = this.currentBank;
    this.bodyPivot.rotation.x = this.currentPitch;

    // Spin hubless wheel energy vanes proportional to forward speed
    const spinDelta = (wheelSpeed * dt) / 0.6;
    for (const spinner of this.wheelSpinners) {
      spinner.rotation.x += spinDelta;
    }
  }

  public updateLandingReticle(
    visible: boolean,
    point?: THREE.Vector3,
    normal?: THREE.Vector3,
    time = 0
  ): void {
    this.reticle.visible = visible;
    if (!visible || !point || !normal) return;

    this.reticle.position.copy(point).addScaledVector(normal, 0.16);
    this._q.setFromUnitVectors(this._zAxis, normal);
    this.reticle.quaternion.copy(this._q);
    const pulse = 1 + 0.12 * Math.sin(time * 9);
    this.reticle.scale.setScalar(pulse);
    this.reticleRingGroup.rotation.z = time * 2.4;
  }

  public setWallActive(active: boolean): void {
    this.emitterCore.visible = active;
  }

  public setBoostActive(active: boolean): void {
    this.neonEdgeMat.emissiveIntensity = active ? 4.2 : 2.6;
    this.emitterCore.scale.setScalar(active ? 1.45 : 1.0);
  }

  public setVisible(visible: boolean): void {
    this.root.visible = visible;
    if (!visible) this.reticle.visible = false;
  }

  public dispose(): void {
    this.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
      }
    });
    this.reticle.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
      }
    });
    this.obsidianArmorMat.dispose();
    this.darkGlassMat.dispose();
    this.titaniumMat.dispose();
    this.tireMat.dispose();
    this.neonCoreMat.dispose();
    this.neonEdgeMat.dispose();
    this.reticleOuterMat.dispose();
    this.reticleInnerMat.dispose();
  }
}

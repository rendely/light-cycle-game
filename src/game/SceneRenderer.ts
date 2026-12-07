import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

export class SceneRenderer {
  public readonly renderer: THREE.WebGLRenderer;
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  private readonly composer: EffectComposer;
  private readonly bloomPass: UnrealBloomPass;
  private readonly envRT: THREE.WebGLRenderTarget;
  private readonly heroRimLight: THREE.DirectionalLight;
  private readonly heroTarget = new THREE.Object3D();

  constructor(canvas: HTMLCanvasElement) {
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x02050c);

    const width = canvas.clientWidth || window.innerWidth;
    const height = canvas.clientHeight || window.innerHeight;

    this.camera = new THREE.PerspectiveCamera(64, width / height, 0.25, 460);

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height, false);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;

    // Procedural Neon Studio Environment Map for rich glossy clearcoat & metal reflections
    this.envRT = this.buildNeonStudioEnv();
    this.scene.environment = this.envRT.texture;

    // Hemisphere + directional fill + dynamic hero rim light
    const hemi = new THREE.HemisphereLight(0x52d6ff, 0x0a1328, 1.35);
    const keyLight = new THREE.DirectionalLight(0xa8f2ff, 1.6);
    keyLight.position.set(22, 48, 18);

    this.heroRimLight = new THREE.DirectionalLight(0x88f4ff, 2.2);
    this.scene.add(hemi, keyLight, this.heroRimLight, this.heroTarget);
    this.heroRimLight.target = this.heroTarget;

    // Post-processing bloom tuned for crisp neon highlights against deep obsidian glass
    this.composer = new EffectComposer(this.renderer);
    const renderPass = new RenderPass(this.scene, this.camera);
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(width, height), 0.62, 0.38, 0.44);
    const outputPass = new OutputPass();

    this.composer.addPass(renderPass);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(outputPass);
  }

  /**
   * Keeps a grazing studio rim light aligned behind/above the player bike across all 360° orientations.
   */
  public updateHeroLight(pos: THREE.Vector3, fwd: THREE.Vector3, up: THREE.Vector3): void {
    this.heroRimLight.position
      .copy(pos)
      .addScaledVector(fwd, -12)
      .addScaledVector(up, 11);
    this.heroTarget.position.copy(pos).addScaledVector(fwd, 2);
    this.heroTarget.updateMatrixWorld();
  }

  public resize(width: number, height: number): void {
    if (width <= 0 || height <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(width, height, false);
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(width, height);
    this.bloomPass.resolution.set(width, height);
  }

  public render(): void {
    this.composer.render();
  }

  public dispose(): void {
    this.envRT.dispose();
    this.composer.dispose();
    this.renderer.dispose();
  }

  private buildNeonStudioEnv(): THREE.WebGLRenderTarget {
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    pmrem.compileEquirectangularShader();

    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color(0x020612);

    const disposables: Array<{ dispose: () => void }> = [];

    // Dark obsidian studio shell
    const domeGeo = new THREE.SphereGeometry(28, 32, 20);
    const domeMat = new THREE.MeshBasicMaterial({ color: 0x030916, side: THREE.BackSide });
    envScene.add(new THREE.Mesh(domeGeo, domeMat));
    disposables.push(domeGeo, domeMat);

    // Overhead bright cyan neon studio strip banks (reflect off clearcoat bike cowl)
    const stripGeo = new THREE.BoxGeometry(22, 0.5, 2.2);
    const cyanStripMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0x00f0ff).multiplyScalar(3.4),
    });
    const blueStripMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0x3a8dff).multiplyScalar(2.6),
    });
    disposables.push(stripGeo, cyanStripMat, blueStripMat);

    for (const z of [-9, 0, 9]) {
      const strip = new THREE.Mesh(stripGeo, z === 0 ? cyanStripMat : blueStripMat);
      strip.position.set(0, 18, z);
      envScene.add(strip);
    }

    // Horizon ring reflection bands
    const ringGeo = new THREE.TorusGeometry(22, 0.45, 8, 64);
    const ringMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0x00c8ff).multiplyScalar(2.2),
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = Math.PI / 2;
    envScene.add(ring);
    disposables.push(ringGeo, ringMat);

    // Soft cool side fill panels
    const sideGeo = new THREE.PlaneGeometry(24, 10);
    const sideMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0x163d78).multiplyScalar(1.6),
      side: THREE.DoubleSide,
    });
    for (const sign of [-1, 1]) {
      const panel = new THREE.Mesh(sideGeo, sideMat);
      panel.position.set(sign * 20, 4, 0);
      panel.rotation.y = (sign * Math.PI) / 2;
      envScene.add(panel);
    }
    disposables.push(sideGeo, sideMat);

    const rt = pmrem.fromScene(envScene, 0.035);
    for (const d of disposables) d.dispose();
    pmrem.dispose();
    return rt;
  }
}

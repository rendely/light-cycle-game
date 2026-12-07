import * as THREE from 'three';
import { ARENA_RADIUS } from './constants.ts';
import { SPHERE_LEVEL, type ArenaLevel } from './levels/index.ts';

export class CameraController {
  private readonly currentPos = new THREE.Vector3(0, -ARENA_RADIUS + 5, 14);
  private readonly currentLookAt = new THREE.Vector3(0, -ARENA_RADIUS + 2, -10);
  private readonly currentUp = new THREE.Vector3(0, 1, 0);

  private readonly _desiredPos = new THREE.Vector3();
  private readonly _desiredLook = new THREE.Vector3();
  private readonly _desiredUp = new THREE.Vector3();
  private readonly _shakeOffset = new THREE.Vector3();
  private readonly _defaultUp = new THREE.Vector3(0, 1, 0);

  private shakeTrauma = 0;
  private currentFov = 66;

  public snapToCycle(
    pos: THREE.Vector3,
    fwd: THREE.Vector3,
    up: THREE.Vector3,
    level: ArenaLevel = SPHERE_LEVEL
  ): void {
    this.computeTargets(pos, fwd, up, 0, level);
    this.currentPos.copy(this._desiredPos);
    this.currentLookAt.copy(this._desiredLook);
    this.currentUp.copy(this._desiredUp);
    this.currentFov = 66;
    this.shakeTrauma = 0;
  }

  public addShake(amount: number): void {
    this.shakeTrauma = Math.min(1.0, this.shakeTrauma + amount);
  }

  public updateChase(
    camera: THREE.PerspectiveCamera,
    pos: THREE.Vector3,
    fwd: THREE.Vector3,
    up: THREE.Vector3,
    dt: number,
    level: ArenaLevel = SPHERE_LEVEL,
    boostFactor = 0
  ): void {
    const clampedBoost = Math.max(0, Math.min(1, boostFactor));
    this.computeTargets(pos, fwd, up, clampedBoost, level);

    const posRate = 14.0;
    const upRate = 9.5;
    const lookRate = 17.0;

    this.currentPos.lerp(this._desiredPos, 1 - Math.exp(-posRate * dt));
    this.currentLookAt.lerp(this._desiredLook, 1 - Math.exp(-lookRate * dt));
    this.currentUp.lerp(this._desiredUp, 1 - Math.exp(-upRate * dt)).normalize();

    const clamped = level.clampCameraPosition(this.currentPos, pos, up, 1.3);
    this.currentPos.copy(clamped);

    const targetFov = 66 + clampedBoost * 9.5;
    this.currentFov += (targetFov - this.currentFov) * (1 - Math.exp(-6.5 * dt));
    if (Math.abs(camera.fov - this.currentFov) > 0.05) {
      camera.fov = this.currentFov;
      camera.updateProjectionMatrix();
    }

    this.shakeTrauma = Math.max(0, this.shakeTrauma - dt * 2.4);
    const shakeMag = this.shakeTrauma * this.shakeTrauma * 0.85;
    this._shakeOffset.set(
      (Math.random() - 0.5) * shakeMag,
      (Math.random() - 0.5) * shakeMag,
      (Math.random() - 0.5) * shakeMag
    );

    camera.position.copy(this.currentPos).add(this._shakeOffset);
    camera.up.copy(this.currentUp);
    camera.lookAt(this.currentLookAt);
  }

  public updateDerezHold(
    camera: THREE.PerspectiveCamera,
    dt: number,
    level: ArenaLevel = SPHERE_LEVEL
  ): void {
    const inward = level.inwardNormal(this.currentPos);
    if (level.signedDistance(this.currentPos) > -6.0) {
      this.currentPos.addScaledVector(inward, dt * 4.2);
    }
    const clamped = level.clampCameraPosition(
      this.currentPos,
      this.currentLookAt,
      this.currentUp,
      1.4
    );
    this.currentPos.copy(clamped);

    const targetFov = 68;
    this.currentFov += (targetFov - this.currentFov) * (1 - Math.exp(-6.5 * dt));
    if (Math.abs(camera.fov - this.currentFov) > 0.05) {
      camera.fov = this.currentFov;
      camera.updateProjectionMatrix();
    }

    this.shakeTrauma = Math.max(0, this.shakeTrauma - dt * 2.4);
    const shakeMag = this.shakeTrauma * this.shakeTrauma * 0.85;
    this._shakeOffset.set(
      (Math.random() - 0.5) * shakeMag,
      (Math.random() - 0.5) * shakeMag,
      (Math.random() - 0.5) * shakeMag
    );

    camera.position.copy(this.currentPos).add(this._shakeOffset);
    camera.up.copy(this.currentUp);
    camera.lookAt(this.currentLookAt);
  }

  public updateAttract(
    camera: THREE.PerspectiveCamera,
    time: number,
    dt: number,
    level: ArenaLevel = SPHERE_LEVEL
  ): void {
    const pose = level.getAttractCamera(time);
    this.currentPos.lerp(pose.pos, 1 - Math.exp(-3 * dt));
    this.currentLookAt.lerp(pose.lookAt, 1 - Math.exp(-3 * dt));
    this.currentUp.lerp(pose.up ?? this._defaultUp, 1 - Math.exp(-3 * dt)).normalize();

    camera.fov = 68;
    camera.updateProjectionMatrix();
    camera.position.copy(this.currentPos);
    camera.up.copy(this.currentUp);
    camera.lookAt(this.currentLookAt);
  }

  private computeTargets(
    pos: THREE.Vector3,
    fwd: THREE.Vector3,
    up: THREE.Vector3,
    boostFactor: number,
    level: ArenaLevel
  ): void {
    const backDist = 10.6 + boostFactor * 1.4;
    const heightOffset = 4.1 + boostFactor * 0.3;
    const lookAhead = 15.5 + boostFactor * 2.0;

    this._desiredPos
      .copy(pos)
      .addScaledVector(fwd, -backDist)
      .addScaledVector(up, heightOffset);

    const clamped = level.clampCameraPosition(this._desiredPos, pos, up, 1.3);
    this._desiredPos.copy(clamped);

    this._desiredLook
      .copy(pos)
      .addScaledVector(fwd, lookAhead)
      .addScaledVector(up, 1.5);

    this._desiredUp.copy(up).normalize();
  }
}

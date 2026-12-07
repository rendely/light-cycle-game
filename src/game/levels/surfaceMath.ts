import * as THREE from 'three';
import { anyOrthogonalUnit } from '../math.ts';
import type { ArenaLevel, GroundedStepResult } from './types.ts';

const _q = new THREE.Quaternion();
const _transportQ = new THREE.Quaternion();

/**
 * Clamps a camera position strictly inside the level's interior surface (sdf <= -margin)
 * by marching from a safe interior anchor near the focus cycle and resolving residual penetration.
 */
export function clampCameraInsideSurface(
  level: ArenaLevel,
  camPos: THREE.Vector3,
  focusPos: THREE.Vector3,
  focusUp: THREE.Vector3,
  margin = 1.25
): THREE.Vector3 {
  const out = camPos.clone();
  const anchor = focusPos.clone().addScaledVector(focusUp, 2.2);
  if (level.signedDistance(anchor) > -0.7) {
    level.projectToSurface(anchor, anchor);
    const n = level.inwardNormal(anchor);
    anchor.addScaledVector(n, 1.4);
  }

  const samples = 8;
  const probe = new THREE.Vector3();

  for (let i = 1; i <= samples; i++) {
    const t = i / samples;
    probe.lerpVectors(anchor, out, t);
    if (level.signedDistance(probe) > -margin) {
      let lo = (i - 1) / samples;
      let hi = t;
      for (let k = 0; k < 6; k++) {
        const mid = 0.5 * (lo + hi);
        probe.lerpVectors(anchor, out, mid);
        if (level.signedDistance(probe) > -margin) {
          hi = mid;
        } else {
          lo = mid;
        }
      }
      out.lerpVectors(anchor, out, lo);
      break;
    }
  }

  for (let iter = 0; iter < 3; iter++) {
    const d = level.signedDistance(out);
    if (d <= -margin) break;
    const inward = level.inwardNormal(out);
    out.addScaledVector(inward, d + margin + 0.08);
  }

  return out;
}

/**
 * Advances a grounded cycle along any smooth interior surface using RK2 midpoint integration,
 * quaternion parallel transport of the forward tangent, and exact surface projection.
 */
export function stepGroundedOnSurface(
  level: ArenaLevel,
  posIn: THREE.Vector3,
  fwdIn: THREE.Vector3,
  steerInput: number,
  speed: number,
  maxTurnRate: number,
  dt: number
): GroundedStepResult {
  if (level.stepGrounded) {
    return level.stepGrounded(posIn, fwdIn, steerInput, speed, maxTurnRate, dt);
  }

  const pos = posIn.clone();
  const up = level.inwardNormal(pos);

  const fwd = fwdIn.clone().addScaledVector(up, -fwdIn.dot(up));
  if (fwd.lengthSq() < 1e-8) {
    anyOrthogonalUnit(up, fwd);
  } else {
    fwd.normalize();
  }

  const clampedSteer = Math.max(-1, Math.min(1, steerInput));
  if (Math.abs(clampedSteer) > 1e-5) {
    _q.setFromAxisAngle(up, -clampedSteer * maxTurnRate * dt);
    fwd.applyQuaternion(_q).normalize();
  }

  // Stage 1: midpoint probe
  const halfStep = speed * dt * 0.5;
  const midPos = pos.clone().addScaledVector(fwd, halfStep);
  level.projectToSurface(midPos, midPos);
  const midUp = level.inwardNormal(midPos);

  _transportQ.setFromUnitVectors(up, midUp);
  const midFwd = fwd.clone().applyQuaternion(_transportQ);
  midFwd.addScaledVector(midUp, -midFwd.dot(midUp));
  if (midFwd.lengthSq() < 1e-8) {
    anyOrthogonalUnit(midUp, midFwd);
  } else {
    midFwd.normalize();
  }

  // Stage 2: full step from original position using midpoint tangent
  const newPos = pos.clone().addScaledVector(midFwd, speed * dt);
  level.projectToSurface(newPos, newPos);
  const newUp = level.inwardNormal(newPos);

  _transportQ.setFromUnitVectors(up, newUp);
  const newFwd = fwd.clone().applyQuaternion(_transportQ);
  newFwd.addScaledVector(newUp, -newFwd.dot(newUp));
  if (newFwd.lengthSq() < 1e-8) {
    anyOrthogonalUnit(newUp, newFwd);
  } else {
    newFwd.normalize();
  }

  const newRight = new THREE.Vector3().crossVectors(newFwd, newUp).normalize();
  newFwd.crossVectors(newUp, newRight).normalize();

  return { pos: newPos, fwd: newFwd, up: newUp, right: newRight };
}

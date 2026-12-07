import * as THREE from 'three';
import {
  BOOST_COOLDOWN_SEC,
  BOOST_DURATION_SEC,
  BOOST_START_LOCK_SEC,
} from './constants.ts';

export interface GroundedStepResult {
  pos: THREE.Vector3;
  fwd: THREE.Vector3;
  up: THREE.Vector3;
  right: THREE.Vector3;
}

export interface BoostState {
  active: boolean;
  remainingSec: number;
  charge: number; // 0..1 (1 = ready)
}

export function createInitialBoostState(): BoostState {
  return { active: false, remainingSec: 0, charge: 1 };
}

export function canActivateBoost(
  state: BoostState,
  roundElapsed: number,
  startLockSec = BOOST_START_LOCK_SEC
): boolean {
  return !state.active && state.charge >= 1 && roundElapsed >= startLockSec;
}

export function tryActivateBoost(
  state: BoostState,
  durationSec = BOOST_DURATION_SEC,
  roundElapsed = BOOST_START_LOCK_SEC,
  startLockSec = BOOST_START_LOCK_SEC
): boolean {
  if (!canActivateBoost(state, roundElapsed, startLockSec)) return false;
  state.active = true;
  state.remainingSec = durationSec;
  state.charge = 0;
  return true;
}

export function stepBoostState(
  state: BoostState,
  dt: number,
  cooldownSec = BOOST_COOLDOWN_SEC,
  rechargeRateMultiplier = 1
): void {
  if (state.active) {
    state.remainingSec = Math.max(0, state.remainingSec - dt);
    if (state.remainingSec <= 0) {
      state.active = false;
      state.remainingSec = 0;
    }
  } else if (state.charge < 1) {
    state.charge = Math.min(1, state.charge + (dt * rechargeRateMultiplier) / cooldownSec);
  }
}

const _q = new THREE.Quaternion();
const _fallbackX = new THREE.Vector3(1, 0, 0);
const _fallbackZ = new THREE.Vector3(0, 0, 1);

/**
 * Returns a deterministic unit vector orthogonal to `normal`.
 */
export function anyOrthogonalUnit(normal: THREE.Vector3, out = new THREE.Vector3()): THREE.Vector3 {
  const ref = Math.abs(normal.x) < 0.85 ? _fallbackX : _fallbackZ;
  return out.crossVectors(normal, ref).normalize();
}

/**
 * Advances a grounded cycle along great-circle arcs inside a sphere of `radius`.
 * `steerInput` in [-1, 1] where +1 turns RIGHT and -1 turns LEFT.
 */
export function stepGroundedOnSphere(
  posIn: THREE.Vector3,
  fwdIn: THREE.Vector3,
  steerInput: number,
  speed: number,
  maxTurnRate: number,
  radius: number,
  dt: number
): GroundedStepResult {
  const pos = posIn.clone();
  const up = pos.clone().normalize().negate();

  // Re-orthogonalize forward on the tangent plane
  const fwd = fwdIn.clone().addScaledVector(up, -fwdIn.dot(up));
  if (fwd.lengthSq() < 1e-8) {
    anyOrthogonalUnit(up, fwd);
  } else {
    fwd.normalize();
  }

  // Apply smooth analog steering around local surface normal (up).
  // Right-hand rule: negative angle around `up` turns toward `right = fwd x up`.
  const clampedSteer = Math.max(-1, Math.min(1, steerInput));
  if (Math.abs(clampedSteer) > 1e-5) {
    _q.setFromAxisAngle(up, -clampedSteer * maxTurnRate * dt);
    fwd.applyQuaternion(_q).normalize();
  }

  const right = new THREE.Vector3().crossVectors(fwd, up).normalize();
  fwd.crossVectors(up, right).normalize();

  // Advance along great circle by rotating both pos and fwd around `right`.
  const arcAngle = (speed * dt) / radius;
  _q.setFromAxisAngle(right, arcAngle);
  pos.applyQuaternion(_q).setLength(radius);
  fwd.applyQuaternion(_q);

  const newUp = pos.clone().normalize().negate();
  fwd.addScaledVector(newUp, -fwd.dot(newUp));
  if (fwd.lengthSq() < 1e-8) {
    anyOrthogonalUnit(newUp, fwd);
  } else {
    fwd.normalize();
  }
  const newRight = new THREE.Vector3().crossVectors(fwd, newUp).normalize();

  return { pos, fwd, up: newUp, right: newRight };
}

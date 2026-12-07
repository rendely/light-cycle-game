import * as THREE from 'three';
import {
  BIKE_BODY_FRONT_Z,
  BIKE_BODY_HALF_WIDTH,
  BIKE_BODY_MAX_Y,
  BIKE_BODY_MIN_Y,
  BIKE_BODY_REAR_Z,
  BIKE_HITBOX_FRONT_Z,
  BIKE_HITBOX_MAX_Y,
  BIKE_HITBOX_MIN_Y,
  BIKE_HITBOX_REAR_Z,
} from './constants.ts';
import { anyOrthogonalUnit } from './math.ts';

export interface TrailSegment {
  b0: THREE.Vector3;
  b1: THREE.Vector3;
  t0: THREE.Vector3;
  t1: THREE.Vector3;
  center: THREE.Vector3;
  radiusSq: number;
  createdAt: number;
}

const _ab = new THREE.Vector3();
const _ac = new THREE.Vector3();
const _ap = new THREE.Vector3();
const _bp = new THREE.Vector3();
const _cp = new THREE.Vector3();
const _sample = new THREE.Vector3();
const _closest = new THREE.Vector3();

// Scratch vectors for OBB trail & bike-to-bike collision (allocation-free)
const _up = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _boxCenter = new THREE.Vector3();
const _diff = new THREE.Vector3();
const _lb0 = new THREE.Vector3();
const _lb1 = new THREE.Vector3();
const _lt0 = new THREE.Vector3();
const _lt1 = new THREE.Vector3();
const _e0 = new THREE.Vector3();
const _e1 = new THREE.Vector3();
const _e2 = new THREE.Vector3();
const _triNormal = new THREE.Vector3();

const _aPosSample = new THREE.Vector3();
const _bPosSample = new THREE.Vector3();
const _aUp = new THREE.Vector3();
const _aFwd = new THREE.Vector3();
const _aRight = new THREE.Vector3();
const _bUp = new THREE.Vector3();
const _bFwd = new THREE.Vector3();
const _bRight = new THREE.Vector3();
const _aCenter = new THREE.Vector3();
const _bCenter = new THREE.Vector3();
const _tVec = new THREE.Vector3();
const _aAxes = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
const _bAxes = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
const _R: [number[], number[], number[]] = [
  [0, 0, 0],
  [0, 0, 0],
  [0, 0, 0],
];
const _absR: [number[], number[], number[]] = [
  [0, 0, 0],
  [0, 0, 0],
  [0, 0, 0],
];
const _tProj = [0, 0, 0];

/**
 * Builds a collision quad with precomputed bounding sphere for fast broadphase culling.
 */
export function buildTrailSegment(
  b0: THREE.Vector3,
  b1: THREE.Vector3,
  t0: THREE.Vector3,
  t1: THREE.Vector3,
  createdAt = 0
): TrailSegment {
  const center = new THREE.Vector3()
    .add(b0)
    .add(b1)
    .add(t0)
    .add(t1)
    .multiplyScalar(0.25);

  const radiusSq = Math.max(
    center.distanceToSquared(b0),
    center.distanceToSquared(b1),
    center.distanceToSquared(t0),
    center.distanceToSquared(t1)
  );

  return {
    b0: b0.clone(),
    b1: b1.clone(),
    t0: t0.clone(),
    t1: t1.clone(),
    center,
    radiusSq,
    createdAt,
  };
}

/**
 * Computes squared distance from point `p` to triangle `(a, b, c)`.
 */
export function pointToTriangleDistSq(
  p: THREE.Vector3,
  a: THREE.Vector3,
  b: THREE.Vector3,
  c: THREE.Vector3
): number {
  _ab.subVectors(b, a);
  _ac.subVectors(c, a);
  _ap.subVectors(p, a);

  const d1 = _ab.dot(_ap);
  const d2 = _ac.dot(_ap);
  if (d1 <= 0 && d2 <= 0) {
    return p.distanceToSquared(a);
  }

  _bp.subVectors(p, b);
  const d3 = _ab.dot(_bp);
  const d4 = _ac.dot(_bp);
  if (d3 >= 0 && d4 <= d3) {
    return p.distanceToSquared(b);
  }

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    _closest.copy(a).addScaledVector(_ab, v);
    return p.distanceToSquared(_closest);
  }

  _cp.subVectors(p, c);
  const d5 = _ab.dot(_cp);
  const d6 = _ac.dot(_cp);
  if (d6 >= 0 && d5 <= d6) {
    return p.distanceToSquared(c);
  }

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    _closest.copy(a).addScaledVector(_ac, w);
    return p.distanceToSquared(_closest);
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    _closest.copy(b).addScaledVector(_ac.subVectors(c, b), w);
    return p.distanceToSquared(_closest);
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  _closest.copy(a).addScaledVector(_ab, v).addScaledVector(_ac, w);
  return p.distanceToSquared(_closest);
}

/**
 * Builds an orthonormal `(right, up, fwd)` frame from `upIn` and `fwdIn`.
 */
function buildOrthonormalBasis(
  upIn: THREE.Vector3,
  fwdIn: THREE.Vector3,
  outRight: THREE.Vector3,
  outUp: THREE.Vector3,
  outFwd: THREE.Vector3
): void {
  outUp.copy(upIn);
  if (outUp.lengthSq() < 1e-10) {
    outUp.set(0, 1, 0);
  } else {
    outUp.normalize();
  }

  outFwd.copy(fwdIn).addScaledVector(outUp, -fwdIn.dot(outUp));
  if (outFwd.lengthSq() < 1e-10) {
    anyOrthogonalUnit(outUp, outFwd);
  } else {
    outFwd.normalize();
  }

  outRight.crossVectors(outUp, outFwd).normalize();
  outFwd.crossVectors(outRight, outUp).normalize();
}

/**
 * Transforms `worldPt` into local coordinates relative to `boxCenter` and basis `(right, up, fwd)`.
 */
function worldToBoxLocal(
  worldPt: THREE.Vector3,
  boxCenter: THREE.Vector3,
  right: THREE.Vector3,
  up: THREE.Vector3,
  fwd: THREE.Vector3,
  out: THREE.Vector3
): void {
  _diff.subVectors(worldPt, boxCenter);
  out.set(_diff.dot(right), _diff.dot(up), _diff.dot(fwd));
}

/**
 * Tests whether a triangle `(v0, v1, v2)` overlaps an origin-centered AABB with half-extents `(hx, hy, hz)`
 * using the 13-axis Akenine-Möller separating axis theorem.
 */
function triIntersectsAabb(
  v0: THREE.Vector3,
  v1: THREE.Vector3,
  v2: THREE.Vector3,
  hx: number,
  hy: number,
  hz: number
): boolean {
  // 1-3. AABB face normals (X, Y, Z)
  if (Math.min(v0.x, v1.x, v2.x) > hx || Math.max(v0.x, v1.x, v2.x) < -hx) return false;
  if (Math.min(v0.y, v1.y, v2.y) > hy || Math.max(v0.y, v1.y, v2.y) < -hy) return false;
  if (Math.min(v0.z, v1.z, v2.z) > hz || Math.max(v0.z, v1.z, v2.z) < -hz) return false;

  _e0.subVectors(v1, v0);
  _e1.subVectors(v2, v1);
  _e2.subVectors(v0, v2);

  // 4-12. 9 edge x cardinal-axis cross products
  const edges = [_e0, _e1, _e2];
  for (let i = 0; i < 3; i++) {
    const ex = edges[i].x;
    const ey = edges[i].y;
    const ez = edges[i].z;
    const fex = Math.abs(ex);
    const fey = Math.abs(ey);
    const fez = Math.abs(ez);

    // Axis (0, -ez, ey)
    let p0 = -ez * v0.y + ey * v0.z;
    let p1 = -ez * v1.y + ey * v1.z;
    let p2 = -ez * v2.y + ey * v2.z;
    let rad = hy * fez + hz * fey;
    if (Math.min(p0, p1, p2) > rad || Math.max(p0, p1, p2) < -rad) return false;

    // Axis (ez, 0, -ex)
    p0 = ez * v0.x - ex * v0.z;
    p1 = ez * v1.x - ex * v1.z;
    p2 = ez * v2.x - ex * v2.z;
    rad = hx * fez + hz * fex;
    if (Math.min(p0, p1, p2) > rad || Math.max(p0, p1, p2) < -rad) return false;

    // Axis (-ey, ex, 0)
    p0 = -ey * v0.x + ex * v0.y;
    p1 = -ey * v1.x + ex * v1.y;
    p2 = -ey * v2.x + ex * v2.y;
    rad = hx * fey + hy * fex;
    if (Math.min(p0, p1, p2) > rad || Math.max(p0, p1, p2) < -rad) return false;
  }

  // 13. Triangle plane normal
  _triNormal.crossVectors(_e0, _e1);
  if (_triNormal.lengthSq() > 1e-12) {
    const d = _triNormal.dot(v0);
    const r =
      hx * Math.abs(_triNormal.x) + hy * Math.abs(_triNormal.y) + hz * Math.abs(_triNormal.z);
    if (d > r || d < -r) return false;
  }

  return true;
}

/**
 * Checks whether a cycle moving from `prevPos` to `currPos` (with local `bikeUp` and optional `bikeFwd`)
 * intersects a trail ribbon quad `(b0, b1, t1, t0)` using an oriented bike hitbox of half-width `hitRadius`.
 */
export function segmentHitsTrailQuad(
  prevPos: THREE.Vector3,
  currPos: THREE.Vector3,
  bikeUp: THREE.Vector3,
  seg: TrailSegment,
  hitRadius: number,
  bikeFwd?: THREE.Vector3
): boolean {
  const hx = hitRadius;
  const hy = (BIKE_HITBOX_MAX_Y - BIKE_HITBOX_MIN_Y) * 0.5;
  const hz = (BIKE_HITBOX_FRONT_Z - BIKE_HITBOX_REAR_Z) * 0.5;
  const centerY = (BIKE_HITBOX_MAX_Y + BIKE_HITBOX_MIN_Y) * 0.5;
  const centerZ = (BIKE_HITBOX_FRONT_Z + BIKE_HITBOX_REAR_Z) * 0.5;

  const sweepDist = prevPos.distanceTo(currPos);
  const maxZ = Math.max(Math.abs(BIKE_HITBOX_REAR_Z), Math.abs(BIKE_HITBOX_FRONT_Z));
  const obbReach = Math.hypot(hx, BIKE_HITBOX_MAX_Y, maxZ);
  const maxReach = Math.sqrt(seg.radiusSq) + sweepDist * 0.5 + obbReach + 0.1;

  _sample.addVectors(prevPos, currPos).multiplyScalar(0.5);
  if (_sample.distanceToSquared(seg.center) > maxReach * maxReach) {
    return false;
  }

  if (bikeFwd) {
    buildOrthonormalBasis(bikeUp, bikeFwd, _right, _up, _fwd);
  } else {
    _diff.subVectors(currPos, prevPos);
    buildOrthonormalBasis(bikeUp, _diff, _right, _up, _fwd);
  }

  const stepSize = Math.max(0.2, Math.min(hx, 0.4));
  const steps = Math.max(1, Math.ceil(sweepDist / stepSize));

  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    _sample.lerpVectors(prevPos, currPos, t);
    _boxCenter.copy(_sample).addScaledVector(_up, centerY).addScaledVector(_fwd, centerZ);

    worldToBoxLocal(seg.b0, _boxCenter, _right, _up, _fwd, _lb0);
    worldToBoxLocal(seg.b1, _boxCenter, _right, _up, _fwd, _lb1);
    worldToBoxLocal(seg.t1, _boxCenter, _right, _up, _fwd, _lt1);
    worldToBoxLocal(seg.t0, _boxCenter, _right, _up, _fwd, _lt0);

    if (
      triIntersectsAabb(_lb0, _lb1, _lt1, hx, hy, hz) ||
      triIntersectsAabb(_lb0, _lt1, _lt0, hx, hy, hz)
    ) {
      return true;
    }
  }

  return false;
}

const BIKE_OBB_HX = BIKE_BODY_HALF_WIDTH;
const BIKE_OBB_HY = (BIKE_BODY_MAX_Y - BIKE_BODY_MIN_Y) * 0.5;
const BIKE_OBB_HZ = (BIKE_BODY_FRONT_Z - BIKE_BODY_REAR_Z) * 0.5;
const BIKE_OBB_CENTER_Y = (BIKE_BODY_MAX_Y + BIKE_BODY_MIN_Y) * 0.5;
const BIKE_OBB_CENTER_Z = (BIKE_BODY_FRONT_Z + BIKE_BODY_REAR_Z) * 0.5;
const BIKE_OBB_EXTENTS = [BIKE_OBB_HX, BIKE_OBB_HY, BIKE_OBB_HZ];
const BIKE_OBB_BOUNDING_RADIUS = Math.hypot(
  BIKE_OBB_HX,
  BIKE_BODY_MAX_Y,
  Math.max(Math.abs(BIKE_BODY_REAR_Z), Math.abs(BIKE_BODY_FRONT_Z))
);

/**
 * 3D OBB-vs-OBB separating axis test (Gottschalk / Ericson 15-axis test).
 * Both OBBs share `BIKE_OBB_EXTENTS`.
 */
function obbsOverlap(
  aCenter: THREE.Vector3,
  aRight: THREE.Vector3,
  aUp: THREE.Vector3,
  aFwd: THREE.Vector3,
  bCenter: THREE.Vector3,
  bRight: THREE.Vector3,
  bUp: THREE.Vector3,
  bFwd: THREE.Vector3
): boolean {
  _aAxes[0].copy(aRight);
  _aAxes[1].copy(aUp);
  _aAxes[2].copy(aFwd);
  _bAxes[0].copy(bRight);
  _bAxes[1].copy(bUp);
  _bAxes[2].copy(bFwd);

  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      const val = _aAxes[i].dot(_bAxes[j]);
      _R[i][j] = val;
      _absR[i][j] = Math.abs(val) + 1e-6;
    }
  }

  _tVec.subVectors(bCenter, aCenter);
  _tProj[0] = _tVec.dot(_aAxes[0]);
  _tProj[1] = _tVec.dot(_aAxes[1]);
  _tProj[2] = _tVec.dot(_aAxes[2]);

  const a = BIKE_OBB_EXTENTS;
  const b = BIKE_OBB_EXTENTS;

  // Test axes L = A0, A1, A2
  for (let i = 0; i < 3; i++) {
    const ra = a[i];
    const rb = b[0] * _absR[i][0] + b[1] * _absR[i][1] + b[2] * _absR[i][2];
    if (Math.abs(_tProj[i]) > ra + rb) return false;
  }

  // Test axes L = B0, B1, B2
  for (let i = 0; i < 3; i++) {
    const ra = a[0] * _absR[0][i] + a[1] * _absR[1][i] + a[2] * _absR[2][i];
    const rb = b[i];
    const proj = Math.abs(
      _tProj[0] * _R[0][i] + _tProj[1] * _R[1][i] + _tProj[2] * _R[2][i]
    );
    if (proj > ra + rb) return false;
  }

  // Test axis L = A0 x B0
  let ra = a[1] * _absR[2][0] + a[2] * _absR[1][0];
  let rb = b[1] * _absR[0][2] + b[2] * _absR[0][1];
  if (Math.abs(_tProj[2] * _R[1][0] - _tProj[1] * _R[2][0]) > ra + rb) return false;

  // Test axis L = A0 x B1
  ra = a[1] * _absR[2][1] + a[2] * _absR[1][1];
  rb = b[0] * _absR[0][2] + b[2] * _absR[0][0];
  if (Math.abs(_tProj[2] * _R[1][1] - _tProj[1] * _R[2][1]) > ra + rb) return false;

  // Test axis L = A0 x B2
  ra = a[1] * _absR[2][2] + a[2] * _absR[1][2];
  rb = b[0] * _absR[0][1] + b[1] * _absR[0][0];
  if (Math.abs(_tProj[2] * _R[1][2] - _tProj[1] * _R[2][2]) > ra + rb) return false;

  // Test axis L = A1 x B0
  ra = a[0] * _absR[2][0] + a[2] * _absR[0][0];
  rb = b[1] * _absR[1][2] + b[2] * _absR[1][1];
  if (Math.abs(_tProj[0] * _R[2][0] - _tProj[2] * _R[0][0]) > ra + rb) return false;

  // Test axis L = A1 x B1
  ra = a[0] * _absR[2][1] + a[2] * _absR[0][1];
  rb = b[0] * _absR[1][2] + b[2] * _absR[1][0];
  if (Math.abs(_tProj[0] * _R[2][1] - _tProj[2] * _R[0][1]) > ra + rb) return false;

  // Test axis L = A1 x B2
  ra = a[0] * _absR[2][2] + a[2] * _absR[0][2];
  rb = b[0] * _absR[1][1] + b[1] * _absR[1][0];
  if (Math.abs(_tProj[0] * _R[2][2] - _tProj[2] * _R[0][2]) > ra + rb) return false;

  // Test axis L = A2 x B0
  ra = a[0] * _absR[1][0] + a[1] * _absR[0][0];
  rb = b[1] * _absR[2][2] + b[2] * _absR[2][1];
  if (Math.abs(_tProj[1] * _R[0][0] - _tProj[0] * _R[1][0]) > ra + rb) return false;

  // Test axis L = A2 x B1
  ra = a[0] * _absR[1][1] + a[1] * _absR[0][1];
  rb = b[0] * _absR[2][2] + b[2] * _absR[2][0];
  if (Math.abs(_tProj[1] * _R[0][1] - _tProj[0] * _R[1][1]) > ra + rb) return false;

  // Test axis L = A2 x B2
  ra = a[0] * _absR[1][2] + a[1] * _absR[0][2];
  rb = b[0] * _absR[2][1] + b[1] * _absR[2][0];
  if (Math.abs(_tProj[1] * _R[0][2] - _tProj[0] * _R[1][2]) > ra + rb) return false;

  return true;
}

/**
 * Checks whether two cycles collide along their swept movement using tight 3D OBBs
 * matching their visual chassis dimensions.
 */
export function cyclesCollide(
  aPrevPos: THREE.Vector3,
  aPos: THREE.Vector3,
  aFwd: THREE.Vector3,
  aUp: THREE.Vector3,
  bPrevPos: THREE.Vector3,
  bPos: THREE.Vector3,
  bFwd: THREE.Vector3,
  bUp: THREE.Vector3
): boolean {
  const sweepA = aPrevPos.distanceTo(aPos);
  const sweepB = bPrevPos.distanceTo(bPos);
  const maxDist = BIKE_OBB_BOUNDING_RADIUS * 2 + sweepA + sweepB + 0.1;

  if (aPos.distanceToSquared(bPos) > maxDist * maxDist) {
    return false;
  }

  buildOrthonormalBasis(aUp, aFwd, _aRight, _aUp, _aFwd);
  buildOrthonormalBasis(bUp, bFwd, _bRight, _bUp, _bFwd);

  const relSweep = sweepA + sweepB;
  const steps = Math.max(1, Math.ceil(relSweep / 0.4));

  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    _aPosSample.lerpVectors(aPrevPos, aPos, t);
    _bPosSample.lerpVectors(bPrevPos, bPos, t);

    _aCenter
      .copy(_aPosSample)
      .addScaledVector(_aUp, BIKE_OBB_CENTER_Y)
      .addScaledVector(_aFwd, BIKE_OBB_CENTER_Z);
    _bCenter
      .copy(_bPosSample)
      .addScaledVector(_bUp, BIKE_OBB_CENTER_Y)
      .addScaledVector(_bFwd, BIKE_OBB_CENTER_Z);

    if (obbsOverlap(_aCenter, _aRight, _aUp, _aFwd, _bCenter, _bRight, _bUp, _bFwd)) {
      return true;
    }
  }

  return false;
}

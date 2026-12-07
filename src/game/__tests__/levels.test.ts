import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  BIKE_SPEED,
  BOOST_SPEED_MULTIPLIER,
  MAX_TURN_RATE,
} from '../constants.ts';
import { AiController, type AiCycleView } from '../AiController.ts';
import {
  CYLINDER_HALF_LEN,
  CYLINDER_RADIUS,
  LEVELS,
  NEXUS_LEVEL,
  TREFOIL_SCALE,
  TREFOIL_TUBE_R,
  getLevelById,
  getLevelForRound,
  nexusInwardNormal,
  nexusSdf,
  stepGroundedOnSurface,
} from '../levels/index.ts';
import { getNexusSurfaceGeometry } from '../levels/NexusLevel.ts';
import { evalTrefoilPoint } from '../levels/TrefoilLevel.ts';

describe('Multi-Level Cycling & Geometry Proportions', () => {
  it('cycles cleanly through all 6 levels across rounds and supports startOffset', () => {
    const expectedIds = ['sphere', 'cylinder', 'torus', 'cube', 'trefoil', 'nexus'];
    expect(LEVELS.map((l) => l.id)).toEqual(expectedIds);

    for (let r = 1; r <= 12; r++) {
      const lvl = getLevelForRound(r);
      expect(lvl.id).toBe(expectedIds[(r - 1) % 6]);
    }

    expect(getLevelForRound(1, 1).id).toBe('cylinder');
    expect(getLevelForRound(2, 1).id).toBe('torus');
    expect(getLevelForRound(6, 1).id).toBe('sphere');
    expect(getLevelById('nexus').name).toBe('NEXUS CITADEL');
  });

  it('sizes the Cylinder barrel to a narrow tube (~28 diameter) and much longer total length', () => {
    const cylDiameter = CYLINDER_RADIUS * 2;
    const totalLength = CYLINDER_HALF_LEN * 2 + cylDiameter;

    expect(cylDiameter).toBe(28);
    expect(totalLength).toBeGreaterThan(cylDiameter * 5);
  });

  it('keeps the compact Trefoil Coil tube completely non-self-intersecting', () => {
    expect(TREFOIL_SCALE).toBeLessThanOrEqual(16);
    expect(TREFOIL_TUBE_R).toBeLessThanOrEqual(11);

    const samples = 180;
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i < samples; i++) {
      pts.push(evalTrefoilPoint((i / samples) * Math.PI * 2));
    }

    let minCrossDist = Infinity;
    for (let i = 0; i < samples; i++) {
      for (let j = i + 1; j < samples; j++) {
        const dt = Math.min(j - i, samples - (j - i)) * ((Math.PI * 2) / samples);
        if (dt <= 0.7) continue;
        const d = pts[i].distanceTo(pts[j]);
        if (d < minCrossDist) minCrossDist = d;
      }
    }

    expect(minCrossDist).toBeGreaterThan(2.2 * TREFOIL_TUBE_R);
  });
});

describe('All 6 Arena Levels: Surface Physics (Base & Boosted), Camera, Mechanics & AI', () => {
  for (const level of LEVELS) {
    describe(`${level.name} (${level.id})`, () => {
      it('provides 4 fair, symmetrically spaced on-surface spawns with safe 1s launch corridors', () => {
        const spawns = level.getSpawns();
        expect(spawns.length).toBe(4);

        const firstZone = level.getZoneModifier(spawns[0].pos, spawns[0].fwd);

        for (let i = 0; i < spawns.length; i++) {
          const sp = spawns[i];
          expect(Math.abs(level.signedDistance(sp.pos))).toBeLessThan(0.05);
          const up = level.inwardNormal(sp.pos);
          expect(Math.abs(sp.fwd.dot(up))).toBeLessThan(1e-3);
          expect(sp.fwd.length()).toBeCloseTo(1, 4);

          // All 4 players start with identical zone conditions (no unfair head start)
          const z = level.getZoneModifier(sp.pos, sp.fwd);
          expect(z.speedMultiplier).toBe(firstZone.speedMultiplier);
          expect(z.zoneLabel).toBe(firstZone.zoneLabel);

          for (let j = i + 1; j < spawns.length; j++) {
            expect(sp.pos.distanceTo(spawns[j].pos)).toBeGreaterThanOrEqual(24);
          }
        }

        // Simulate 1.0s straight launch for all 4 bikes: ensure no immediate head-on convergence
        const bikes = spawns.map((sp) => ({ pos: sp.pos.clone(), fwd: sp.fwd.clone() }));
        const dt = 1 / 60;
        let minPairDist = Infinity;

        for (let step = 0; step < 60; step++) {
          for (const b of bikes) {
            const res = stepGroundedOnSurface(level, b.pos, b.fwd, 0, BIKE_SPEED, MAX_TURN_RATE, dt);
            b.pos = res.pos;
            b.fwd = res.fwd;
          }
          for (let i = 0; i < bikes.length; i++) {
            for (let j = i + 1; j < bikes.length; j++) {
              const d = bikes[i].pos.distanceTo(bikes[j].pos);
              if (d < minPairDist) minPairDist = d;
            }
          }
        }
        expect(minPairDist).toBeGreaterThan(6);
      });

      it('stays locked on the interior surface during 300 grounded steps at base and boosted speeds', () => {
        const spawn = level.getSpawns()[0];
        const dt = 1 / 60;

        for (const speed of [BIKE_SPEED, BIKE_SPEED * BOOST_SPEED_MULTIPLIER]) {
          for (const steer of [0, -0.8, 0.8]) {
            let pos = spawn.pos.clone();
            let fwd = spawn.fwd.clone();

            for (let step = 0; step < 300; step++) {
              const res = stepGroundedOnSurface(level, pos, fwd, steer, speed, MAX_TURN_RATE, dt);
              pos = res.pos;
              fwd = res.fwd;

              expect(Number.isFinite(pos.x)).toBe(true);
              expect(Number.isFinite(pos.y)).toBe(true);
              expect(Number.isFinite(pos.z)).toBe(true);
              expect(Math.abs(level.signedDistance(pos))).toBeLessThan(0.08);
              expect(fwd.length()).toBeCloseTo(1, 3);
              expect(Math.abs(fwd.dot(res.up))).toBeLessThan(1e-3);
            }
          }
        }
      });

      it('clamps out-of-bounds cameras strictly inside the arena shell', () => {
        const spawn = level.getSpawns()[0];
        const up = level.inwardNormal(spawn.pos);
        const outsideCam = spawn.pos.clone().addScaledVector(up, -15);
        const clamped = level.clampCameraPosition(outsideCam, spawn.pos, up, 1.25);

        expect(level.signedDistance(clamped)).toBeLessThanOrEqual(-0.5);
      });

      it('produces valid finite AI steering & boost decisions and radar wireframes', () => {
        const ai = new AiController();
        const spawns = level.getSpawns();
        const views: AiCycleView[] = spawns.map((sp, idx) => ({
          id: idx === 0 ? 'ai-orange' : `cycle-${idx}`,
          alive: true,
          boostActive: false,
          boostReady: true,
          boostRemaining: 0,
          speedMultiplier: 1,
          pos: sp.pos.clone(),
          fwd: sp.fwd.clone(),
          up: level.inwardNormal(sp.pos),
          segments: [],
        }));

        const decision = ai.decide(views[0], views, 1.0, 0.016, level);
        expect(Number.isFinite(decision.steer)).toBe(true);
        expect(Math.abs(decision.steer)).toBeLessThanOrEqual(1);
        expect(typeof decision.boost).toBe('boolean');
        expect(level.getRadarWireframes().length).toBeGreaterThan(0);
      });
    });
  }
});

describe('Signature Level Mechanics & Nexus Surface Nets Mesh', () => {
  it('activates grounded speed & boost-recharge zone modifiers across Cylinder, Torus, Hypercube, Trefoil, and Nexus', () => {
    const cylZone = getLevelById('cylinder').getZoneModifier(
      new THREE.Vector3(0, -CYLINDER_RADIUS, 0),
      new THREE.Vector3(0, 0, 1)
    );
    expect(cylZone.speedMultiplier).toBeGreaterThan(1.15);
    expect(cylZone.boostRechargeMultiplier).toBeGreaterThan(1);
    expect(cylZone.surgeDuration).toBeGreaterThan(0);
    expect(cylZone.zoneLabel).toBe('SLIPSTREAM');

    const torusZone = getLevelById('torus').getZoneModifier(
      new THREE.Vector3(28, 0, 0),
      new THREE.Vector3(0, 0, 1)
    );
    expect(torusZone.speedMultiplier).toBeGreaterThan(1.1);
    expect(torusZone.boostRechargeMultiplier).toBeGreaterThan(1);
    expect(torusZone.zoneLabel).toBe('APEX CONDUIT');

    const cubePad = getLevelById('cube').getZoneModifier(
      new THREE.Vector3(0, -33, 0),
      new THREE.Vector3(0, 0, -1)
    );
    expect(cubePad.speedMultiplier).toBeGreaterThan(1.15);
    expect(cubePad.boostRechargeMultiplier).toBeGreaterThan(2);
    expect(cubePad.zoneLabel).toBe('OVERDRIVE PAD');

    const trefoilLvl = getLevelById('trefoil');
    const trefoilSpawn = trefoilLvl.getSpawns()[0];
    const withFlux = trefoilLvl.getZoneModifier(trefoilSpawn.pos, trefoilSpawn.fwd);
    const againstFlux = trefoilLvl.getZoneModifier(
      trefoilSpawn.pos,
      trefoilSpawn.fwd.clone().negate()
    );
    expect(withFlux.speedMultiplier).toBeGreaterThan(1.15);
    expect(withFlux.boostRechargeMultiplier).toBeGreaterThan(1);
    expect(withFlux.zoneLabel).toBe('FLUX CURRENT');
    expect(againstFlux.speedMultiplier).toBe(1);

    const nexusVortex = NEXUS_LEVEL.getZoneModifier(
      new THREE.Vector3(0, -10, 0),
      new THREE.Vector3(0, 1, 0)
    );
    expect(nexusVortex.speedMultiplier).toBeGreaterThan(1.15);
    expect(nexusVortex.boostRechargeMultiplier).toBeGreaterThan(1);
    expect(nexusVortex.zoneLabel).toBe('VORTEX CONDUIT');

    const nexusRamp = NEXUS_LEVEL.getZoneModifier(
      new THREE.Vector3(0, 0, 36),
      new THREE.Vector3(0, 1, 0)
    );
    expect(nexusRamp.speedMultiplier).toBeGreaterThan(1.2);
    expect(nexusRamp.zoneLabel).toBe('RAMP BOOST');
  });

  it('builds a watertight, inward-wound Surface Nets mesh for Nexus Citadel', () => {
    const geo = getNexusSurfaceGeometry();
    const posAttr = geo.getAttribute('position') as THREE.BufferAttribute;
    const normAttr = geo.getAttribute('normal') as THREE.BufferAttribute;
    const indexAttr = geo.getIndex();

    expect(posAttr.count).toBeGreaterThan(1000);
    expect(indexAttr).not.toBeNull();
    expect(indexAttr!.count).toBeGreaterThan(3000);

    const p = new THREE.Vector3();
    for (let i = 0; i < posAttr.count; i++) {
      p.fromBufferAttribute(posAttr, i);
      expect(Number.isFinite(p.x)).toBe(true);
      expect(Number.isFinite(p.y)).toBe(true);
      expect(Number.isFinite(p.z)).toBe(true);
      expect(Math.abs(nexusSdf(p))).toBeLessThan(0.15);
    }

    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    const e1 = new THREE.Vector3();
    const e2 = new THREE.Vector3();
    const triN = new THREE.Vector3();
    const inward = new THREE.Vector3();
    let invertedCount = 0;

    for (let i = 0; i < indexAttr!.count; i += 3) {
      const ia = indexAttr!.getX(i);
      const ib = indexAttr!.getX(i + 1);
      const ic = indexAttr!.getX(i + 2);
      a.fromBufferAttribute(posAttr, ia);
      b.fromBufferAttribute(posAttr, ib);
      c.fromBufferAttribute(posAttr, ic);
      e1.subVectors(b, a);
      e2.subVectors(c, a);
      triN.crossVectors(e1, e2);

      inward.fromBufferAttribute(normAttr, ia);
      nexusInwardNormal(a, inward);
      if (triN.dot(inward) < 0) invertedCount++;
    }

    expect(invertedCount).toBe(0);
  });
});

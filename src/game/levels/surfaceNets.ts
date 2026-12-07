import * as THREE from 'three';

/**
 * Generates a smooth, watertight interior BufferGeometry for an arbitrary SDF (`sdf < 0` inside)
 * using 3D Surface Nets with Newton SDF snapping and verified inward-facing triangle winding
 * (suitable for `THREE.FrontSide`).
 */
export function buildInteriorSurfaceNetsGeometry(
  sdfFn: (p: THREE.Vector3) => number,
  inwardNormalFn: (p: THREE.Vector3, out?: THREE.Vector3) => THREE.Vector3,
  minBounds: THREE.Vector3,
  maxBounds: THREE.Vector3,
  nx: number,
  ny: number,
  nz: number
): THREE.BufferGeometry {
  const sx = nx + 1;
  const sy = ny + 1;
  const sz = nz + 1;
  const dx = (maxBounds.x - minBounds.x) / nx;
  const dy = (maxBounds.y - minBounds.y) / ny;
  const dz = (maxBounds.z - minBounds.z) / nz;

  const gridIdx = (ix: number, iy: number, iz: number) => (iz * sy + iy) * sx + ix;
  const cellIdx = (ix: number, iy: number, iz: number) => (iz * ny + iy) * nx + ix;

  const values = new Float32Array(sx * sy * sz);
  const probe = new THREE.Vector3();

  for (let iz = 0; iz < sz; iz++) {
    const z = minBounds.z + iz * dz;
    for (let iy = 0; iy < sy; iy++) {
      const y = minBounds.y + iy * dy;
      for (let ix = 0; ix < sx; ix++) {
        probe.set(minBounds.x + ix * dx, y, z);
        values[gridIdx(ix, iy, iz)] = sdfFn(probe);
      }
    }
  }

  const cellVertex = new Int32Array(nx * ny * nz);
  cellVertex.fill(-1);

  const positions: number[] = [];
  const normals: number[] = [];

  const cornerOffsets: ReadonlyArray<readonly [number, number, number]> = [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
    [1, 1, 0],
    [0, 0, 1],
    [1, 0, 1],
    [0, 1, 1],
    [1, 1, 1],
  ];

  const cubeEdges: ReadonlyArray<readonly [number, number]> = [
    [0, 1],
    [2, 3],
    [4, 5],
    [6, 7],
    [0, 2],
    [1, 3],
    [4, 6],
    [5, 7],
    [0, 4],
    [1, 5],
    [2, 6],
    [3, 7],
  ];

  const cornerVals = new Float32Array(8);
  const vertPos = new THREE.Vector3();
  const vertN = new THREE.Vector3();

  for (let iz = 0; iz < nz; iz++) {
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        let mask = 0;
        for (let c = 0; c < 8; c++) {
          const [ox, oy, oz] = cornerOffsets[c];
          const v = values[gridIdx(ix + ox, iy + oy, iz + oz)];
          cornerVals[c] = v;
          if (v < 0) mask |= 1 << c;
        }
        if (mask === 0 || mask === 255) continue;

        let sumX = 0;
        let sumY = 0;
        let sumZ = 0;
        let count = 0;

        for (let e = 0; e < 12; e++) {
          const [c0, c1] = cubeEdges[e];
          const v0 = cornerVals[c0];
          const v1 = cornerVals[c1];
          if ((v0 < 0) === (v1 < 0)) continue;

          const denom = v0 - v1;
          const t = Math.abs(denom) > 1e-8 ? v0 / denom : 0.5;
          const [ox0, oy0, oz0] = cornerOffsets[c0];
          const [ox1, oy1, oz1] = cornerOffsets[c1];
          sumX += ox0 + (ox1 - ox0) * t;
          sumY += oy0 + (oy1 - oy0) * t;
          sumZ += oz0 + (oz1 - oz0) * t;
          count++;
        }

        if (count === 0) continue;

        vertPos.set(
          minBounds.x + (ix + sumX / count) * dx,
          minBounds.y + (iy + sumY / count) * dy,
          minBounds.z + (iz + sumZ / count) * dz
        );

        // Snap vertex cleanly onto the exact SDF = 0 manifold
        for (let iter = 0; iter < 3; iter++) {
          const d = sdfFn(vertPos);
          if (Math.abs(d) < 1e-4) break;
          inwardNormalFn(vertPos, vertN);
          const step = Math.max(-1.2, Math.min(1.2, d));
          vertPos.addScaledVector(vertN, step);
        }

        inwardNormalFn(vertPos, vertN);
        const vIdx = positions.length / 3;
        positions.push(vertPos.x, vertPos.y, vertPos.z);
        normals.push(vertN.x, vertN.y, vertN.z);
        cellVertex[cellIdx(ix, iy, iz)] = vIdx;
      }
    }
  }

  const indices: number[] = [];
  const pA = new THREE.Vector3();
  const pB = new THREE.Vector3();
  const pC = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const triN = new THREE.Vector3();
  const avgInward = new THREE.Vector3();

  const emitOrientedTri = (i0: number, i1: number, i2: number) => {
    pA.set(positions[i0 * 3], positions[i0 * 3 + 1], positions[i0 * 3 + 2]);
    pB.set(positions[i1 * 3], positions[i1 * 3 + 1], positions[i1 * 3 + 2]);
    pC.set(positions[i2 * 3], positions[i2 * 3 + 1], positions[i2 * 3 + 2]);

    e1.subVectors(pB, pA);
    e2.subVectors(pC, pA);
    triN.crossVectors(e1, e2);

    avgInward
      .set(
        normals[i0 * 3] + normals[i1 * 3] + normals[i2 * 3],
        normals[i0 * 3 + 1] + normals[i1 * 3 + 1] + normals[i2 * 3 + 1],
        normals[i0 * 3 + 2] + normals[i1 * 3 + 2] + normals[i2 * 3 + 2]
      );

    if (triN.dot(avgInward) >= 0) {
      indices.push(i0, i1, i2);
    } else {
      indices.push(i0, i2, i1);
    }
  };

  const emitQuad = (a: number, b: number, c: number, d: number) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    emitOrientedTri(a, b, c);
    emitOrientedTri(a, c, d);
  };

  // X-aligned interior edges: shared by 4 cells in (y, z)
  for (let iz = 1; iz < nz; iz++) {
    for (let iy = 1; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        const s0 = values[gridIdx(ix, iy, iz)] < 0;
        const s1 = values[gridIdx(ix + 1, iy, iz)] < 0;
        if (s0 === s1) continue;
        emitQuad(
          cellVertex[cellIdx(ix, iy - 1, iz - 1)],
          cellVertex[cellIdx(ix, iy, iz - 1)],
          cellVertex[cellIdx(ix, iy, iz)],
          cellVertex[cellIdx(ix, iy - 1, iz)]
        );
      }
    }
  }

  // Y-aligned interior edges: shared by 4 cells in (x, z)
  for (let iz = 1; iz < nz; iz++) {
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 1; ix < nx; ix++) {
        const s0 = values[gridIdx(ix, iy, iz)] < 0;
        const s1 = values[gridIdx(ix, iy + 1, iz)] < 0;
        if (s0 === s1) continue;
        emitQuad(
          cellVertex[cellIdx(ix - 1, iy, iz - 1)],
          cellVertex[cellIdx(ix - 1, iy, iz)],
          cellVertex[cellIdx(ix, iy, iz)],
          cellVertex[cellIdx(ix, iy, iz - 1)]
        );
      }
    }
  }

  // Z-aligned interior edges: shared by 4 cells in (x, y)
  for (let iz = 0; iz < nz; iz++) {
    for (let iy = 1; iy < ny; iy++) {
      for (let ix = 1; ix < nx; ix++) {
        const s0 = values[gridIdx(ix, iy, iz)] < 0;
        const s1 = values[gridIdx(ix, iy, iz + 1)] < 0;
        if (s0 === s1) continue;
        emitQuad(
          cellVertex[cellIdx(ix - 1, iy - 1, iz)],
          cellVertex[cellIdx(ix, iy - 1, iz)],
          cellVertex[cellIdx(ix, iy, iz)],
          cellVertex[cellIdx(ix - 1, iy, iz)]
        );
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setIndex(indices);
  geometry.computeBoundingSphere();
  return geometry;
}

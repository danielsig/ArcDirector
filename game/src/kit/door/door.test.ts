import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { range } from 'arc-director/utils';
import { door } from './door';

/** Every vertex of `mesh`, where it stands in its door's mesh. */
function points(mesh:THREE.Object3D):THREE.Vector3[] {
	const geo = (mesh as THREE.Mesh).geometry;
	const pos = geo.getAttribute('position');
	return range(pos.count).map((i) => new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld));
}

describe('arched door', () => {
	for (const flipped of [false, true]) {
		it(`shuts its leaf snug in its arched opening, a few millimeters in from the ring at either jamb and all round the arch, and opens it within its doorway${flipped ? ', hung from the other side' : ''}`, () => {
			const mesh = door.meshes![flipped ? 'door_flipped_arch' : 'door_arch']!()!;
			const hinge = mesh.getObjectByName('hinge')!;
			hinge.rotation.y = flipped ? Math.PI : 0;
			mesh.updateMatrixWorld(true);
			const leaf = points(hinge.children[0]!);
			const ring = points(mesh.getObjectByName('archRing')!);
			// The jambs: the ring's inner faces below the arch.
			const jamb = Math.min(...ring.filter((p) => p.y < 1).map((p) => Math.abs(p.z)));
			for (const side of [-1, 1]) {
				const edge = Math.max(...leaf.map((p) => p.z * side));
				assert.ok(edge < jamb && jamb - edge < 0.006, `the leaf's edge at ${edge.toFixed(3)} against its jamb at ${jamb.toFixed(3)}`);
			}
			// The arch: each point of the leaf's top lies just under one of the ring's.
			for (const p of leaf.filter((q) => q.y > 1)) {
				const near = Math.min(...ring.map((q) => Math.hypot(q.y - p.y, q.z - p.z)));
				assert.ok(near < 0.006, `the leaf's top at ${p.z.toFixed(2)}, ${p.y.toFixed(2)} stands ${near.toFixed(3)} from the arch`);
			}
			const crown = Math.min(...ring.filter((p) => Math.abs(p.z) < 0.01 && p.y > 1).map((p) => p.y));
			const top = Math.max(...leaf.map((p) => p.y));
			assert.ok(top < crown && crown - top < 0.006, `the leaf's top at ${top.toFixed(3)} under the crown at ${crown.toFixed(3)}`);
			// Open, it stands in its doorway, clear of the jamb's stones.
			hinge.rotation.y = -Math.PI / 2;
			mesh.updateMatrixWorld(true);
			const open = Math.max(...points(hinge.children[0]!).map((p) => Math.abs(p.z)));
			assert.ok(open < jamb, `the open leaf reaches ${open.toFixed(3)}, into the jamb at ${jamb.toFixed(3)}`);
		});
	}
});

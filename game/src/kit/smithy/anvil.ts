import * as THREE from 'three';
import { bevelBox, lathe, mergeParts, solidMesh, tube } from '@arc-director/kindling';
import { PALETTE, toon } from '../../render/toon';
import { Prop } from '../furniture/furniture';
import { sharedMesh, spawnProp, type Thing } from '../thing';

/** Meters across an anvil's block. */
export const ANVIL_ACROSS = 0.6;

/** How high an anvil's face stands (m). */
const FACE = 0.68;

/** A smith's anvil, its horn to +X, on a block of oak, a hammer laid on its face. */
function createAnvilMesh():THREE.Group {
	const iron = toon(PALETTE.iron, { rim: 0.4 });
	const g = new THREE.Group();
	g.add(solidMesh(lathe([{ r: 0.27, y: 0 }, { r: 0.23, y: 0.06 }, { r: 0.22, y: 0.42 }, { r: 0, y: 0.42 }], 10), toon(PALETTE.woodDark)));
	g.add(solidMesh(mergeParts([
		{ geo: bevelBox(0.38, 0.06, 0.24, 0.02), y: 0.42 },
		{ geo: new THREE.BoxGeometry(0.16, 0.12, 0.12), y: 0.54 },
		{ geo: bevelBox(0.5, 0.09, 0.17, 0.02), x: -0.03, y: FACE - 0.09 },
		// The horn, tapering to its point.
		{ geo: new THREE.CylinderGeometry(0, 0.075, 0.26, 8), x: 0.35, y: FACE - 0.05, rz: -Math.PI / 2 },
	]), iron));
	g.add(solidMesh(tube([{ x: -0.2, y: FACE + 0.015, z: 0.05 }, { x: 0.08, y: FACE + 0.015, z: -0.02 }], 0.014, 5), toon(PALETTE.wood)));
	g.add(solidMesh(new THREE.BoxGeometry(0.05, 0.05, 0.1).translate(-0.21, FACE + 0.025, 0.05), iron));
	return g;
}

/** An anvil, named by the map, for whatever is made at one. */
export const anvil:Thing = {
	defs: ['anvil'],
	spawn: (world, chunk, ents) => ents.forEach((ent) => {
		const go = spawnProp(chunk, ent, 'anvil', ANVIL_ACROSS, ent.yaw, FACE);
		go.addComponent(Prop, { word: 'Anvil', isInteractable: true });
		world.add(go);
	}),
	meshes: { anvil: sharedMesh(createAnvilMesh) },
};

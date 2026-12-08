import * as THREE from 'three';
import { blob, lathe, mergeParts, solidMesh } from '@arc-director/kindling';
import { BoxCollider } from '../../engine/components';
import { toon } from '../../render/toon';
import { sharedMesh, spawnProp, type Thing } from '../thing';
import { Deposit, DEPOSITS } from './deposits';

/** Meters across a clay bank. */
export const CLAY_BANK_ACROSS = 1.6;
const R = CLAY_BANK_ACROSS / 2;

/** How high its earth lies over the ground (m): flat, just clear of it. */
const LIES = 0.03;

/**
 * A flat patch of dark earth, dried into flakes, a few curling up from it; dug out, a round pit in it, ringed by the
 * earth thrown out of it.
 */
function createClayBankMesh(hasClay:boolean):THREE.Group {
	const g = new THREE.Group();
	const earth = toon(0x4a2e1e, { pattern: 'stone', patternScale: 0.09, patternInk: 0.6 });
	g.add(solidMesh(lathe([{ r: R, y: 0 }, { r: R * 0.96, y: LIES }, { r: 0, y: LIES }], 18), earth));
	if (hasClay) {
		const flakes = [0.4, 1.5, 2.6, 3.4, 4.5, 5.6].map((a, i) => ({ geo: blob(0.07 + (i % 3) * 0.02, 0.012, 0.05, 6, 3), x: Math.cos(a) * R * (0.3 + (i % 3) * 0.2), y: LIES + 0.012, z: Math.sin(a) * R * (0.3 + (i % 3) * 0.2), ry: a, rx: 0.25, rz: (i % 2 ? 1 : -1) * 0.2 }));
		g.add(solidMesh(mergeParts(flakes), toon(0x6a4430)));
		return g;
	}
	g.add(solidMesh(lathe([{ r: R * 0.8, y: LIES }, { r: R * 0.68, y: 0.11 }, { r: R * 0.58, y: 0.09 }], 16), toon(0x5a3a26)));
	g.add(solidMesh(lathe([{ r: R * 0.58, y: 0.09 }, { r: R * 0.4, y: 0.03 }, { r: R * 0.2, y: 0.008 }, { r: 0, y: 0.006 }], 16), toon(0x22150e, { outline: false })));
	return g;
}

/**
 * A bed of clay, named by the map, that a Shovel digs out ({@link DEPOSITS}); clay a river gives comes from one put on
 * its bank. It lies flat, so anyone walks over it.
 */
export const clayBank:Thing = {
	defs: ['clay_bank'],
	spawn: (world, chunk, ents) => ents.forEach((ent) => {
		const go = spawnProp(chunk, ent, 'clay_bank', CLAY_BANK_ACROSS * 0.8, ent.yaw, LIES);
		go.getComponent(BoxCollider)!.solid = false;
		go.addComponent(Deposit, { kind: 'ClayBank', count: DEPOSITS.ClayBank.count, spentMesh: 'clay_bank_spent' });
		world.add(go);
	}),
	meshes: { clay_bank: sharedMesh(() => createClayBankMesh(true)), clay_bank_spent: sharedMesh(() => createClayBankMesh(false)) },
};

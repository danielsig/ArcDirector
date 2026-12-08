import * as THREE from 'three';
import { mergeParts, solidMesh, tube } from '@arc-director/kindling';
import { clamp, range } from 'arc-director/utils';
import { toon } from '../../render/toon';
import { sharedMesh, spawnProp, type Thing } from '../thing';
import { Deposit, DEPOSITS } from './deposits';

/** Meters across an iron rock, and from its foot to its top. */
export const IRON_ROCK_ACROSS = 1.2;
const TALL = 0.75;

/** How far the rock's widest part is sunk into the ground (m): it narrows from there up, and overhangs nowhere. */
const SUNK = 0.2;

/** The rock's half-sizes (m): across X, up Y, across Z. */
const HALF = new THREE.Vector3(IRON_ROCK_ACROSS / 2, TALL + SUNK, IRON_ROCK_ACROSS * 0.43);

/** How far the rock's face stands out toward a direction, as a share of its half-size: the same for the same direction, so no seam opens. */
function bulge(d:THREE.Vector3):number {
	return 1 + 0.18 * Math.sin(d.x * 5.3 + d.z * 2.9) * Math.cos(d.y * 4.7 - d.x * 1.9) + 0.08 * Math.sin(d.z * 9.1 - d.y * 3.7);
}

/** The point of the rock's face toward unit direction `d`, `inset` of the way in: narrower the higher it is. */
function onFace(d:THREE.Vector3, inset = 0):THREE.Vector3 {
	const narrow = 1 - 0.35 * Math.max(0, d.y);
	const p = d.clone().multiplyScalar(bulge(d) * (1 - inset)).multiply(HALF);
	p.x *= narrow;
	p.z *= narrow;
	p.y -= SUNK;
	return p;
}

/** The veins of ore: each a crooked line over the rock's face, from its foot up and across, as directions from its middle. */
const VEINS = [0.3, 2.2, 4.3].map((a, v) => range(7).map((i) => {
	const up = 0.05 + i * 0.12;
	const round = a + i * (v % 2 ? 0.16 : -0.2) + 0.09 * Math.sin(i * 2.3 + v);
	const r = Math.sqrt(1 - up * up);
	return new THREE.Vector3(Math.cos(round) * r, up, Math.sin(round) * r);
}));

/** A vein's groove: how wide (as a chord between directions) and how deep (a share of the way in) it is cut. */
const GROOVE_WIDE = 0.09;
const GROOVE_DEEP = 0.06;

/** How far direction `d` lies from the nearest vein, as a chord between directions. */
function fromVeins(d:THREE.Vector3):number {
	const on = new THREE.Vector3();
	return Math.min(...VEINS.flatMap((vein) => vein.slice(1).map((b, i) => {
		const a = vein[i]!;
		const ab = b.clone().sub(a);
		const t = clamp(d.clone().sub(a).dot(ab) / ab.lengthSq(), 0, 1);
		return d.distanceTo(on.copy(a).addScaledVector(ab, t));
	})));
}

/**
 * A gray boulder, narrowing up from where it is sunk in the ground, its veins of rust-red ore cut into its face as
 * grooves with the ore lying in them; mined out, pale broken stone lies in the grooves.
 */
function createIronRockMesh(hasOre:boolean):THREE.Group {
	const rock = new THREE.IcosahedronGeometry(1, 16);
	const pos = rock.getAttribute('position');
	const d = new THREE.Vector3();
	for (let i = 0; i < pos.count; i++) {
		d.fromBufferAttribute(pos, i).normalize();
		const near = 1 - fromVeins(d) / GROOVE_WIDE;
		const p = onFace(d, near > 0 ? GROOVE_DEEP * Math.sqrt(near) : 0);
		pos.setXYZ(i, p.x, p.y, p.z);
	}
	rock.computeVertexNormals();
	// The ore along each groove's floor, its top a little under the face round it.
	const veins = mergeParts(VEINS.map((vein) => ({ geo: tube(vein.map((dir) => onFace(dir, GROOVE_DEEP)), 0.022, 5) })));
	const g = new THREE.Group();
	g.add(solidMesh(rock, toon(0x7d766e)));
	g.add(solidMesh(veins, hasOre ? toon(0x9c4a26, { rim: 0.4 }) : toon(0xb8b0a2)));
	return g;
}

/** A rock veined with iron ore, named by the map, that a Pickaxe mines ({@link DEPOSITS}). */
export const ironRock:Thing = {
	defs: ['iron_rock'],
	spawn: (world, chunk, ents) => ents.forEach((ent) => {
		const go = spawnProp(chunk, ent, 'iron_rock', IRON_ROCK_ACROSS * 0.8, ent.yaw, TALL);
		go.addComponent(Deposit, { kind: 'IronRock', count: DEPOSITS.IronRock.count, spentMesh: 'iron_rock_spent' });
		world.add(go);
	}),
	meshes: { iron_rock: sharedMesh(() => createIronRockMesh(true)), iron_rock_spent: sharedMesh(() => createIronRockMesh(false)) },
};

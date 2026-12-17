import * as THREE from 'three';
import { blob, Component, lathe, mergeParts, solidMesh, tube, type PosedPart } from '@arc-director/kindling';
import { BoxCollider } from '../../engine/components';
import { DemoMeshRenderer } from '../../engine/demo-mesh-renderer';
import { PALETTE, toon } from '../../render/toon';
import { HOUSE_WALL_HEIGHT } from '../../world/constants';
import { addFireLight, Fire } from '../torches/fire';
import { sharedMesh, thingAt, type Sense, type Thing } from '../thing';
import { wallOffset } from '../walls/thin-wall';

/**
 * Its sizes, in meters, from where it stands (a hand off the wall's face, as what hangs on a wall does): how wide and
 * deep it is, how high its mantel, the ceiling its chimney breast meets and the rod its banners hang from, and how far
 * the wall's face is behind it.
 */
const HEARTH = { width: 1.9, depth: 0.75, mantel: 1.1, ceiling: HOUSE_WALL_HEIGHT, hung: 2.25, back: 0.12 } as const;
/** Its fire: how wide the flames, how high their middle, how bright and how far its light reaches. */
const FLAMES = { size: 1.2, height: 0.5, glow: 32, range: 9 } as const;

/** A fireplace, seen as a hearth with a fire burning in it. */
export class Hearth extends Component {
	public sense():Sense {
		return {
			kind: 'Hearth',
			tags: ['hearth', 'fire'],
			movable: false,
			note: 'a fire burning',
			examine: (name) => `${name} is a stone fireplace with a fire burning in it and a cauldron hung over the flames.`,
		};
	}
}

const box = (w:number, h:number, d:number):THREE.BufferGeometry => new THREE.BoxGeometry(w, h, d);

/**
 * Its materials, shared by every hearth: rough dark stone with deep mortar lines, which the fire before it lights warm
 * without washing out; soot; glowing embers and candle flames; charred and dark timber; black iron; the banners' green
 * and the gold of the shield and the stag.
 */
const STONE = toon(0x5a554e, { pattern: 'stone', patternScale: 0.22, patternInk: 0.75 });
const SOOT = toon(0x141210, { outline: false });
const EMBERS = toon(0xff7a2a, { emissive: 0xff5a1a, emissiveIntensity: 1.4, outline: false });
const FLAME = toon(0xffd27a, { emissive: 0xffa53a, emissiveIntensity: 1.2, outline: false });
const CHARRED = toon(0x2a1c14);
const TIMBER = toon(0x3a2614, { pattern: 'plank', patternScale: 0.1, patternInk: 0.4 });
const IRON = toon(0x1c1c20, { rim: 0.3 });
const WAX = toon(PALETTE.linen);
const CLAY = toon(0xb8643c);
const BANNER_GREEN = toon(0x2f5a34);
const GOLD = toon(0xd8a83a, { rim: 0.4 });
[STONE, SOOT, EMBERS, FLAME, CHARRED, TIMBER, IRON, WAX, CLAY, BANNER_GREEN, GOLD].forEach((mat) => {
	mat.userData.shared = true;
});

/** A swallow-tailed banner `w` wide and `h` long, hanging down from its top edge, as a thin solid. */
function tailedBanner(w:number, h:number):THREE.BufferGeometry {
	const shape = new THREE.Shape();
	shape.moveTo(-w / 2, 0);
	shape.lineTo(w / 2, 0);
	shape.lineTo(w / 2, -h);
	shape.lineTo(0, -h + w * 0.55);
	shape.lineTo(-w / 2, -h);
	return new THREE.ExtrudeGeometry(shape, { depth: 0.015, bevelEnabled: false });
}

/** A heater shield's outline, `w` wide, its top edge at 0, as a thin solid `depth` deep. */
function heaterShape(w:number, depth:number):THREE.BufferGeometry {
	const shape = new THREE.Shape();
	shape.moveTo(-w / 2, 0);
	shape.lineTo(w / 2, 0);
	shape.quadraticCurveTo(w * 0.54, -w * 0.62, 0, -w * 1.1);
	shape.quadraticCurveTo(-w * 0.54, -w * 0.62, -w / 2, 0);
	return new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: 6 });
}

/** A stag's head facing out, its antlers spread: the tavern's sign, `s` m across, in pieces about its middle. */
function stagHead(s:number):PosedPart[] {
	const antler = (side:number):PosedPart[] => [
		{ geo: tube([{ x: side * 0.08 * s, y: 0.1 * s, z: 0 }, { x: side * 0.25 * s, y: 0.3 * s, z: 0 }, { x: side * 0.3 * s, y: 0.55 * s, z: 0 }], 0.025 * s, 4) },
		{ geo: tube([{ x: side * 0.25 * s, y: 0.3 * s, z: 0 }, { x: side * 0.42 * s, y: 0.38 * s, z: 0 }], 0.02 * s, 4) },
		{ geo: tube([{ x: side * 0.28 * s, y: 0.45 * s, z: 0 }, { x: side * 0.16 * s, y: 0.58 * s, z: 0 }], 0.02 * s, 4) },
	];
	return [
		{ geo: blob(0.12 * s, 0.17 * s, 0.03 * s), y: -0.05 * s },
		{ geo: blob(0.07 * s, 0.1 * s, 0.03 * s), y: -0.25 * s },
		...[-1, 1].map((side) => ({ geo: blob(0.07 * s, 0.035 * s, 0.02 * s), x: side * 0.16 * s, y: 0.06 * s, rz: side * 0.5 })),
		...antler(-1),
		...antler(1),
	];
}

/**
 * A stone fireplace against the wall behind it (−Z), facing +Z: a hearth stone, two jambs of rough dark stone under a
 * thick timber mantel, a deep firebox blackened with soot, charred logs on an iron firedog over glowing embers, a
 * black cauldron on a chain from a pot crane, fire irons leaning by it, and a chimney breast up to the ceiling with a
 * shield bearing the stag between two long green banners; candles, tankards and a jug on the mantel.
 */
function createHearthMesh():THREE.Group {
	const g = new THREE.Group();
	const { width, depth, mantel, ceiling, hung, back } = HEARTH;
	const front = -back + depth;
	const add = (parts:PosedPart[], mat:THREE.Material, cast = true):void => {
		g.add(solidMesh(mergeParts(parts), mat, cast));
	};
	const jamb = 0.38;
	const opening = width - jamb * 2;
	add([
		{ geo: box(width + 0.3, 0.12, depth + 0.35), y: 0.06, z: -back + (depth + 0.35) / 2 },
		...[-1, 1].map((side) => ({ geo: box(jamb, mantel, depth), x: side * (width - jamb) / 2, y: mantel / 2, z: -back + depth / 2 })),
		{ geo: box(width - 0.2, ceiling - mantel - 0.18, depth - 0.15), y: (ceiling + mantel + 0.18) / 2, z: -back + (depth - 0.15) / 2 },
	], STONE);
	// The firebox: its back and sides black with soot, and the embers glowing on its floor.
	add([
		{ geo: box(opening, mantel - 0.12, 0.06), y: mantel / 2 + 0.06, z: -back + 0.03 },
		...[-1, 1].map((side) => ({ geo: box(0.02, mantel - 0.12, depth - 0.1), x: side * (opening / 2 - 0.01), y: mantel / 2 + 0.06, z: -back + depth / 2 })),
		{ geo: box(opening, 0.02, depth - 0.1), y: 0.13, z: -back + depth / 2 },
	], SOOT);
	add([0.25, -0.2, 0, -0.32, 0.36, 0.1].map((x, i) => ({ geo: blob(0.07, 0.035, 0.06), x, y: 0.15, z: 0.02 + (i % 3) * 0.1 })), EMBERS, false);
	add([
		{ geo: box(width + 0.16, 0.2, depth + 0.12), y: mantel + 0.1, z: -back + (depth + 0.12) / 2 },
		{ geo: box(0.1, 0.18, 0.1), x: -(width / 2 - 0.08), y: mantel - 0.09, z: front },
		{ geo: box(0.1, 0.18, 0.1), x: width / 2 - 0.08, y: mantel - 0.09, z: front },
	], TIMBER);
	add([-0.18, 0.18].map((x, i) => ({ geo: new THREE.CylinderGeometry(0.075, 0.085, 0.62, 7), x, y: 0.27, z: 0.14 + i * 0.05, rz: Math.PI / 2, ry: 0.5 - i * 1.0 })), CHARRED);
	add([
		// The firedog under the logs.
		...[-0.3, 0.3].map((x) => ({ geo: box(0.04, 0.16, 0.36), x, y: 0.2, z: 0.12 })),
		{ geo: box(0.7, 0.03, 0.03), y: 0.2, z: 0.26 },
		// The crane, its arm out over the fire, the chain down to the cauldron, and the cauldron itself.
		{ geo: tube([{ x: -0.62, y: 0.14, z: 0 }, { x: -0.62, y: 0.98, z: 0 }, { x: -0.05, y: 0.98, z: 0.14 }], 0.02, 5) },
		{ geo: tube([{ x: -0.62, y: 0.6, z: 0 }, { x: -0.3, y: 0.98, z: 0.08 }], 0.014, 4) },
		...[0, 1, 2, 3, 4].map((i) => ({ geo: new THREE.TorusGeometry(0.022, 0.006, 4, 8), x: -0.1, y: 0.94 - i * 0.04, z: 0.14, ry: (i % 2) * Math.PI / 2 })),
		{ geo: lathe([{ r: 0.01, y: 0 }, { r: 0.13, y: 0.02 }, { r: 0.21, y: 0.12 }, { r: 0.22, y: 0.22 }, { r: 0.18, y: 0.3 }, { r: 0.19, y: 0.33 }, { r: 0.01, y: 0.33 }], 12), x: -0.1, y: 0.42, z: 0.14 },
		{ geo: new THREE.TorusGeometry(0.19, 0.008, 4, 12, Math.PI), x: -0.1, y: 0.75, z: 0.14 },
		// The fire irons, leaning on the right jamb: a poker, a shovel and their stand.
		{ geo: box(0.14, 0.03, 0.14), x: width / 2 + 0.12, y: 0.12, z: front - 0.05 },
		...[-0.03, 0.03].map((dx, i) => ({ geo: tube([{ x: width / 2 + 0.12 + dx, y: 0.14, z: front - 0.05 }, { x: width / 2 + 0.05 + dx, y: 0.85, z: front - 0.1 }], 0.012, 4), rz: i * 0.02 })),
		{ geo: box(0.1, 0.13, 0.015), x: width / 2 + 0.12, y: 0.15, z: front - 0.02 },
	], IRON);
	// On the mantel: candles, a jug and two tankards.
	const shelf = mantel + 0.2;
	add([-0.7, -0.6, 0.7].map((x, i) => ({ geo: new THREE.CylinderGeometry(0.022, 0.024, 0.14 + i * 0.04, 8).translate(0, (0.14 + i * 0.04) / 2, 0), x, y: shelf, z: 0.2 })), WAX);
	add([-0.7, -0.6, 0.7].map((x, i) => ({ geo: blob(0.016, 0.03, 0.016), x, y: shelf + 0.17 + i * 0.04, z: 0.2 })), FLAME, false);
	add([{ geo: lathe([{ r: 0.01, y: 0 }, { r: 0.08, y: 0.06 }, { r: 0.07, y: 0.18 }, { r: 0.04, y: 0.26 }, { r: 0.05, y: 0.3 }], 10), x: 0.45, y: shelf, z: 0.18 }], CLAY);
	add([0.15, -0.3].map((x) => ({ geo: lathe([{ r: 0.01, y: 0 }, { r: 0.045, y: 0 }, { r: 0.048, y: 0.13 }, { r: 0.01, y: 0.13 }], 10), x, y: shelf, z: 0.2 })), TIMBER);
	// The chimney breast: two long banners with tails, and the stag on a shield between them.
	const breast = front - 0.15 + 0.005;
	add([-1, 1].map((side) => ({ geo: tailedBanner(0.3, 1.0), x: side * 0.55, y: hung, z: breast })), BANNER_GREEN, false);
	add([
		...[-1, 1].flatMap((side) => [
			{ geo: box(0.3, 0.05, 0.02), x: side * 0.55, y: hung - 0.14, z: breast + 0.01 },
			{ geo: box(0.36, 0.03, 0.03), x: side * 0.55, y: hung, z: breast + 0.02 },
		]),
		{ geo: heaterShape(0.52, 0.03), y: hung - 0.25, z: breast + 0.005 },
	], GOLD, false);
	add([{ geo: heaterShape(0.44, 0.03), y: hung - 0.29, z: breast + 0.015 }], BANNER_GREEN, false);
	add(stagHead(0.42).map((part) => ({ ...part, y: (part.y ?? 0) + hung - 0.53, z: breast + 0.05 })), GOLD, false);
	return g;
}

/** A fireplace set against the wall beside its cell, its fire burning and lighting the room. */
export const hearth:Thing = {
	defs: ['hearth'],
	spawn: (world, chunk, ents) => ents.forEach((ent) => {
		const off = wallOffset(world.terrain, chunk.tileCoord(ent.localX, ent.localZ));
		const go = thingAt(chunk, ent, `hearth_${chunk.id}_${ent.localX}_${ent.localZ}`, 'Hearth');
		go.transform.position.x += off.x;
		go.transform.position.z += off.z;
		// Its front out from the wall: `wallOffset` faces what hangs there the other way.
		go.transform.yaw = off.yaw + Math.PI;
		go.addComponent(DemoMeshRenderer, { meshID: 'hearth' });
		// Square to the world: across the wall it stands against, as deep as it stands out.
		const isAlongX = Math.abs(Math.sin(off.yaw)) < 0.5;
		const [across, out] = [HEARTH.width + 0.3, HEARTH.depth];
		go.addComponent(BoxCollider, { size: isAlongX ? { x: across, y: HEARTH.mantel, z: out } : { x: out, y: HEARTH.mantel, z: across } });
		go.addComponent(Hearth);
		// Its light burns in the mouth of the firebox, so the fire lights the room and the dark stone round it only glows.
		addFireLight(go, FLAMES.height, { intensity: FLAMES.glow, range: FLAMES.range, offsetZ: -0.55 });
		go.addComponent(Fire, { size: FLAMES.size, height: FLAMES.height, glow: FLAMES.glow });
		world.add(go);
	}),
	meshes: { hearth: sharedMesh(createHearthMesh) },
};

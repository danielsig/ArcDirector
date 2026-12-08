import * as THREE from 'three';
import { bevelBox, blob, GameObject, lathe, mergeParts, solidMesh, tube } from '@arc-director/kindling';
import { BoxCollider, Light } from '../../engine/components';
import { DemoMeshRenderer } from '../../engine/demo-mesh-renderer';
import { PALETTE, toon } from '../../render/toon';
import { Prop } from '../furniture/furniture';
import { sharedMesh, thingAt, type Thing } from '../thing';
import { Smoke } from './Smoke';

/** Meters across a smelter, its bellows aside. */
export const SMELTER_ACROSS = 1.3;

/** How high its stack's rim stands (m). */
const RIM = 1.72;

/** How far out the mouth's arch stands from the stack's middle (m): just out of its face. */
const MOUTH_OUT = 0.61;

/** How high the mouth's middle stands (m), where its fire shines out from the stack's middle. */
const MOUTH_Y = 0.45;

/**
 * An old iron smelter: a squat stack of clay and stone on a stone plinth, bound with iron bands, a glowing arched mouth
 * at its front (+Z), a hearth glowing in its rim, a pair of bellows at its side (+X) blowing into it, and slag heaped
 * at the other.
 */
function createSmelterMesh():THREE.Group {
	const stone = toon(PALETTE.wall, { pattern: 'stone', patternScale: 0.16, patternInk: 0.5 });
	const clay = toon(0x9a6a4a, { pattern: 'stone', patternScale: 0.24, patternInk: 0.35 });
	const iron = toon(PALETTE.iron, { rim: 0.35 });
	const glow = toon(0xffd27a, { emissive: 0xffa53a, emissiveIntensity: 1.2, outline: false });
	const wood = toon(PALETTE.wood);
	const g = new THREE.Group();
	g.add(solidMesh(bevelBox(SMELTER_ACROSS, 0.24, SMELTER_ACROSS, 0.05), stone));
	// Closed at its foot and at its hearth's floor, so it stands solid and shades as a whole.
	g.add(solidMesh(lathe([
		{ r: 0, y: 0.24 },
		{ r: 0.62, y: 0.24 },
		{ r: 0.58, y: 0.6 },
		{ r: 0.46, y: 1.3 },
		{ r: 0.37, y: 1.6 },
		{ r: 0.43, y: 1.63 },
		{ r: 0.43, y: RIM },
		{ r: 0.31, y: RIM },
		{ r: 0.31, y: 1.5 },
		{ r: 0, y: 1.5 },
	], 12), clay));
	const bands = [[0.56, 0.72], [0.45, 1.32]].map(([r, y]) => ({ geo: new THREE.TorusGeometry(r!, 0.035, 5, 16), y, rx: Math.PI / 2 }));
	// The mouth: a stone arch over a glowing hole at the stack's foot.
	const arch = [
		{ geo: new THREE.TorusGeometry(0.2, 0.055, 5, 10, Math.PI), y: 0.56, z: MOUTH_OUT },
		...[-1, 1].map((side) => ({ geo: new THREE.BoxGeometry(0.11, 0.32, 0.12), x: side * 0.2, y: 0.4, z: MOUTH_OUT })),
	];
	g.add(solidMesh(mergeParts(bands), iron));
	g.add(solidMesh(mergeParts(arch), stone));
	const hole = mergeParts([
		{ geo: new THREE.PlaneGeometry(0.3, 0.32), y: 0.4, z: MOUTH_OUT + 0.01 },
		{ geo: new THREE.CircleGeometry(0.15, 10, 0, Math.PI), y: 0.56, z: MOUTH_OUT + 0.01 },
		{ geo: new THREE.CircleGeometry(0.31, 12), y: 1.56, rx: -Math.PI / 2 },
	]);
	g.add(new THREE.Mesh(hole, glow));
	// Bellows on a block, their nozzle into the stack.
	const boards = [
		{ geo: bevelBox(0.5, 0.03, 0.32, 0.04), x: 0.98, y: 0.3 },
		{ geo: bevelBox(0.5, 0.03, 0.32, 0.04), x: 0.98, y: 0.36, rz: 0.22 },
		{ geo: new THREE.BoxGeometry(0.3, 0.3, 0.26), x: 1.0, y: 0.15 },
	];
	g.add(solidMesh(mergeParts(boards), wood));
	g.add(solidMesh(blob(0.22, 0.07, 0.15, 8, 5).translate(0.98, 0.38, 0), toon(0x5a3a26)));
	g.add(solidMesh(tube([{ x: 0.74, y: 0.36, z: 0 }, { x: 0.52, y: 0.42, z: 0 }], 0.03, 6), iron));
	const slag = [0, 1, 2].map((i) => ({ geo: blob(0.14 - i * 0.03, 0.08, 0.12, 6, 4), x: -0.8 - i * 0.08, y: 0.03, z: 0.25 - i * 0.22, ry: i }));
	g.add(solidMesh(mergeParts(slag), toon(0x2e2a2c, { rim: 0.3 })));
	return g;
}

/** A smelter, named by the map, burning: its fire shines out of its mouth as a spot light, down onto the ground before it, and smoke rises from its stack. */
export const smelter:Thing = {
	defs: ['smelter'],
	spawn: (world, chunk, ents) => ents.forEach((ent) => {
		const go = thingAt(chunk, ent, `smelter_${chunk.id}_${ent.localX}_${ent.localZ}`, 'Smelter');
		go.transform.yaw = ent.yaw ?? 0;
		go.addComponent(DemoMeshRenderer, { meshID: 'smelter' });
		go.addComponent(BoxCollider, { size: { x: SMELTER_ACROSS, y: RIM, z: SMELTER_ACROSS } });
		const fire = new GameObject(`${go.id} fire`, 'SmelterFire');
		fire.parent = go;
		fire.transform.localPosition = { x: 0, y: MOUTH_Y, z: 0 };
		// Kindling's forward is -Z, the mouth +Z: turned round, and tipped down to the ground.
		fire.transform.localYaw = Math.PI;
		fire.transform.pitch = -0.3;
		// Its shadow starts past the stack's own wall, which would shade all of it.
		fire.addComponent(Light, { kind: 'spot', color: 0xff8a3a, intensity: 20, range: 5, angle: 0.55, penumbra: 0.7, castShadow: true, shadowNear: MOUTH_OUT + 0.1 });
		go.addComponent(Smoke, { height: RIM, across: 0.5 });
		go.addComponent(Prop, { word: 'Smelter', isInteractable: true });
		world.add(go);
	}),
	meshes: { smelter: sharedMesh(createSmelterMesh) },
};

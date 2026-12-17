import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BoxCollider } from '../core/BoxCollider.js';
import { GameObject } from '../core/GameObject.js';
import { World } from '../core/World.js';
import { ShoulderCamera } from './ShoulderCamera.js';

/** A world with `ids` standing at the given XZ, and a shoulder camera following the first, looking north. */
function stage(at:{ [id:string]:{ x:number; z:number } }):{ world:World; rig:ShoulderCamera } {
	const world = new World();
	for (const [id, { x, z }] of Object.entries(at)) {
		const body = new GameObject(id);
		body.transform.position.x = x;
		body.transform.position.z = z;
		world.add(body);
	}
	const camera = new GameObject('Camera');
	const rig = camera.addComponent(ShoulderCamera, { targetID: Object.keys(at)[0] });
	world.add(camera);
	rig.snap();
	return { world, rig };
}

const near = (a:number, b:number):boolean => Math.abs(a - b) < 1e-6;

describe('ShoulderCamera', () => {
	it('stands behind its target and to its right, looking the way it faces', () => {
		const { world, rig } = stage({ Hero: { x: 0, z: 0 } });
		const at = world.findByID('Camera')!.transform.position;
		assert.ok(near(at.x, rig.shoulder), 'to the east of a target looking north');
		assert.ok(near(at.z, Math.cos(rig.pitch) * rig.distance), 'south of it');
		assert.ok(near(at.y, rig.pivotHeight + Math.sin(rig.pitch) * rig.distance));
	});

	it('tilts with the pointer and stops at both ends', () => {
		const { world, rig } = stage({ Hero: { x: 0, z: 0 } });
		world.input.lookDeltaY = 10_000;
		world.step(0.02);
		assert.equal(rig.pitch, rig.maxPitch);
		world.input.lookDeltaY = -10_000;
		world.step(0.02);
		assert.equal(rig.pitch, rig.minPitch);
	});

	it('comes in short of a wall behind its target', () => {
		const { world, rig } = stage({ Hero: { x: 0, z: 0 } });
		const wall = new GameObject('Wall');
		wall.transform.position.z = 2;
		wall.addComponent(BoxCollider, { size: { x: 8, y: 4, z: 0.2 } });
		world.add(wall);
		world.reindex();
		rig.snap();
		const at = world.findByID('Camera')!.transform.position;
		assert.ok(at.z < 1.9 && at.z > 1.5, `stops before the wall's face at 1.9, not at ${at.z}`);
	});

	it('glides to a new target and is behind it once the glide is over', () => {
		const { world, rig } = stage({ Hero: { x: 0, z: 0 }, Other: { x: 10, z: 0 } });
		rig.follow('Other', 0);
		world.step(rig.glide / 2);
		const halfway = world.findByID('Camera')!.transform.position.x;
		assert.ok(halfway > 1 && halfway < 9, `on the way at ${halfway}`);
		world.step(rig.glide / 2);
		const { x, z } = world.findByID('Camera')!.transform.position;
		rig.snap();
		const behind = world.findByID('Camera')!.transform.position;
		assert.ok(near(x, behind.x) && near(z, behind.z), 'where a snap to the new target puts it');
	});
});

import { GameObject } from '@arc-director/kindling';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Interior } from '../kit/houses/interior';
import { DemoShoulderCamera } from './DemoShoulderCamera';
import { DemoWorld } from './demo-world';

/** Where a camera pulled all the way back, tilted `pitch` down, stands behind a body facing north at `x`, `z`, by an 8 × 6 m house with a 3 m ceiling. */
function cameraBehind(x:number, z:number, pitch:number):{ x:number; y:number; z:number } {
	const world = new DemoWorld();
	const house = new GameObject('Tavern', 'Building');
	house.addComponent(Interior, { bounds: { minX: 0, maxX: 8, minZ: 0, maxZ: 6 }, ceiling: 3 });
	const body = new GameObject('Player', 'Player');
	body.transform.localPosition = { x, y: 0, z };
	const camera = new GameObject('MainCamera', 'Camera');
	const rig = camera.addComponent(DemoShoulderCamera, { targetID: 'Player' });
	world.add(house);
	world.add(body);
	world.add(camera);
	rig.distance = rig.maxDistance;
	rig.pitch = pitch;
	rig.snap();
	const { x: cx, y, z: cz } = camera.transform.position;
	return { x: cx, y, z: cz };
}

describe('DemoShoulderCamera', () => {
	it('stays under a house\'s ceiling beams, however far back it is pulled', () => {
		assert.ok(cameraBehind(4, 3, 1).y < 3 - 0.4);
	});

	it('stays inside a house\'s walls', () => {
		assert.ok(cameraBehind(4, 5, 0).z <= 6);
	});

	it('goes as high and far as it likes outdoors', () => {
		assert.ok(cameraBehind(20, 20, 1).y > 6);
	});
});

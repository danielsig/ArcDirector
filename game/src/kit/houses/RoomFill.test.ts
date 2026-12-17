import { GameObject } from '@arc-director/kindling';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Light } from '../../engine/components';
import { DemoWorld } from '../../engine/demo-world';
import { Torch } from '../torches/torch';
import { Interior } from './interior';
import { RoomFill } from './RoomFill';

/** A world with an 8 × 6 m roofed room and a torch at each of `torches` in it, stepped once. */
function roomWith(torches:{ x:number; z:number }[]):{ world:DemoWorld; fill:Light; torches:Torch[] } {
	const world = new DemoWorld();
	const house = new GameObject('Tavern', 'Building');
	house.addComponent(Interior, { bounds: { minX: 0, maxX: 8, minZ: 0, maxZ: 6 }, ceiling: 2.5 });
	RoomFill.addTo(house);
	world.add(house);
	const lit = torches.map(({ x, z }, i) => {
		const go = new GameObject(`Torch${i}`, 'Torch');
		go.transform.localPosition = { x, y: 1.5, z };
		const torch = go.addComponent(Torch);
		world.add(go);
		return torch;
	});
	world.step(0.02);
	return { world, fill: house.children[0]!.getComponent(Light)!, torches: lit };
}

describe('RoomFill', () => {
	it('gives a room one light alone lights a dim fill that casts no shadow, across the room from it', () => {
		const { fill } = roomWith([{ x: 1, z: 3 }]);
		assert.equal(fill.enabled, true);
		assert.equal(fill.castShadow, false);
		assert.ok(fill.intensity < 48 / 4, 'much dimmer than the torch');
		assert.ok(fill.gameObject.transform.position.x > 4, 'on the far side of the middle');
	});

	it('gives a room two lights light no fill', () => {
		const { fill } = roomWith([{ x: 1, z: 3 }, { x: 7, z: 3 }]);
		assert.equal(fill.enabled, false);
	});

	it('goes dark with the light it fills for', () => {
		const { world, fill, torches } = roomWith([{ x: 1, z: 3 }]);
		torches[0]!.lit = false;
		world.step(0.02);
		assert.equal(fill.enabled, false);
	});
});

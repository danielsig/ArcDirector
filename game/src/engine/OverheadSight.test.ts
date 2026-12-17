import { GameObject, type Vec3 } from '@arc-director/kindling';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { range } from 'arc-director/utils';
import { BoxCollider } from './components';
import { DemoWorld } from './demo-world';
import { OverheadSight } from './OverheadSight';

const FRAME = 1 / 60;
const EYE:Vec3 = { x: 5, y: 3, z: 10 };

/** A world with a wall across x 4 to 6, 3 m tall, between the camera at {@link EYE} and x 5, z 0. */
function walledWorld():DemoWorld {
	const world = new DemoWorld();
	const wall = new GameObject('Wall', 'Wall');
	wall.transform.position.x = 5;
	wall.transform.position.z = 5;
	wall.addComponent(BoxCollider, { size: { x: 2, y: 3, z: 0.3 } });
	world.add(wall);
	return world;
}

function person(world:DemoWorld, x:number):GameObject {
	const go = new GameObject(`Person${x}`, 'Person');
	go.transform.position.x = x;
	world.add(go);
	return go;
}

const overHead = (go:GameObject):Vec3 => ({ x: go.transform.position.x, y: 2, z: go.transform.position.z });

describe('OverheadSight', () => {
	it('hides what is over a head behind a wall and shows it in the open', () => {
		const world = walledWorld();
		const hidden = person(world, 5);
		const open = person(world, -5);
		world.reindex();
		const sight = new OverheadSight();
		assert.equal(sight.shownOf(hidden, overHead(hidden), EYE), 0);
		assert.equal(sight.shownOf(open, overHead(open), EYE), 1);
	});

	it('fades in over a fifth of a second once the wall is gone, at its next look', () => {
		const world = walledWorld();
		const go = person(world, 5);
		world.reindex();
		const sight = new OverheadSight();
		assert.equal(sight.shownOf(go, overHead(go), EYE), 0);
		world.objects.find((o) => o.name === 'Wall')!.getComponent(BoxCollider)!.enabled = false;
		world.reindex();
		const shown:number[] = [];
		for (let i = 0; i < 90; i++) {
			world.step(FRAME);
			shown.push(sight.shownOf(go, overHead(go), EYE));
		}
		const first = shown.findIndex((s) => s > 0);
		assert.ok(first >= 0, 'never looked again');
		assert.ok(shown[first] < 1, 'popped in');
		assert.equal(shown[first + 13], 1);
	});

	it('looks for each of ten characters once a second, each on a frame of its own', () => {
		const world = new DemoWorld();
		const people = range(10).map((i) => person(world, i));
		world.reindex();
		const sight = new OverheadSight();
		const frames:number[] = [];
		let frame = 0;
		const linecast = world.linecast.bind(world);
		world.linecast = (from, to, opts) => {
			frames.push(frame);
			return linecast(from, to, opts);
		};
		for (const go of people) {
			sight.shownOf(go, overHead(go), EYE);
		}
		frames.length = 0;
		for (frame = 1; frame <= 60; frame++) {
			world.step(FRAME);
			for (const go of people) {
				sight.shownOf(go, overHead(go), EYE);
			}
		}
		assert.equal(frames.length, 10);
		assert.equal(new Set(frames).size, 10);
	});
});

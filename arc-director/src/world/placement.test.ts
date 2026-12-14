import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Axes } from './axes.js';
import { baseSpot, defaultShapes, groundAt, reachAlong, scatterOffsets, type BaseSpot, type ShapeSource } from './placement.js';
import { Medium, type HostWorld, type Pose, type Shape } from './world-types.js';

/** A Three.js world (−Z north, +Y up) with a Table two wide and one deep, facing east, and the ground raised to 2 east of x = 5. */
function room() {
	const poses:{ [name:string]:Pose } = { Table: { point: [0, 0, 0], facing: [1, 0, 0] }, Post: { point: [10, 2, 0] } };
	const shapes:{ [name:string]:Shape[] } = { Table: [{ type: 'box', extent: [2, 1, 1], center: [0, 0.5, 0] }] };
	const world = {
		find: (id:string) => (poses[id] ? id : undefined),
		geometry: {
			axes: Axes.ThreeJS,
			getPose: (id:string) => poses[id],
			getShapes: (id:string) => shapes[id],
			// Solid ground: y = 2 east of x = 5, else y = 0.
			castRay: (what:string, a:number[], b:number[]) => (what === Medium.Solid ? { distance: a[1] - (a[0] > 5 ? 2 : 0) } : undefined),
		},
	} as unknown as HostWorld<unknown>;
	const source:ShapeSource = { spacing: 1, shapesOf: (id) => shapes[id] ?? defaultShapes(Axes.ThreeJS, 1, 'thing') };
	return { world, source };
}

const cup = defaultShapes(Axes.ThreeJS, 1, 'item');
const crate = defaultShapes(Axes.ThreeJS, 1, 'thing');
const round = (v:number[]) => v.map((x) => Math.round(x * 100) / 100 + 0);
const spotOf = (spot:BaseSpot | unknown) => {
	assert.equal(typeof spot, 'object', String(spot));
	return spot as BaseSpot;
};

describe('placement', () => {
	it('reaches as far as a box turned with its thing, and as a sphere', () => {
		const table = [{ type: 'box', extent: [2, 1, 1], center: [0, 0.5, 0] }] as Shape[];
		// Facing east, its depth runs east and west and its width north and south.
		assert.equal(reachAlong(table, { facing: [1, 0, 0] }, [1, 0, 0], Axes.ThreeJS), 0.5);
		assert.equal(reachAlong(table, { facing: [1, 0, 0] }, [0, 0, -1], Axes.ThreeJS), 1);
		assert.equal(reachAlong(table, {}, [0, 1, 0], Axes.ThreeJS), 1);
		assert.equal(reachAlong([{ type: 'sphere', radius: 2, center: [1, 0, 0] }], {}, [1, 0, 0], Axes.ThreeJS), 3);
	});

	it('puts a thing on top of another, at its foot under it, and against its front or its left', () => {
		const { world, source } = room();
		assert.deepEqual(round(spotOf(baseSpot(world, { on: 'Table' }, cup, {}, source)).point), [0, 1, 0]);
		assert.deepEqual(round(spotOf(baseSpot(world, { under: 'Table' }, cup, {}, source)).point), [0, 0, 0]);
		const front = spotOf(baseSpot(world, { against: { thing: 'Table', side: 'front' } }, crate, {}, source));
		assert.deepEqual([round(front.point), round(front.slide!)], [[1, 0, 0], [-1, 0, 0]]);
		// Facing east, its left is north.
		assert.deepEqual(round(spotOf(baseSpot(world, { against: { thing: 'Table', side: 'left' } }, crate, {}, source)).point), [0, 0, -1.5]);
		assert.deepEqual(round(spotOf(baseSpot(world, { by: { thing: 'Table' }, toward: ['back'] }, crate, {}, source)).point), [-2, 0, 0]);
		assert.equal(typeof baseSpot(world, { by: { thing: 'Table' }, toward: ['sideways'] }, crate, {}, source), 'string');
	});

	it('puts a thing by a bent line inside its bend, or on the side that a side or toward says', () => {
		const { world, source } = room();
		// The Table as a wall: east along the north, then south down the east. Its bend holds the south-west.
		const wall:ShapeSource = { ...source, pathOf: (id) => (id === 'Table' ? [[-5, 0, -5], [5, 0, -5], [5, 0, 5]] : undefined) };
		const [x, , z] = round(spotOf(baseSpot(world, { by: { thing: 'Table' } }, crate, {}, wall)).point);
		assert.ok(x < 5 && z > -5, `${x}, ${z} is not inside the bend`);
		// North of the stretch that runs east and west: half the wall, a pace, and half the crate off its line.
		assert.deepEqual(round(spotOf(baseSpot(world, { by: { thing: 'Table', side: 'north' } }, crate, {}, wall)).point), [0, 0, -7]);
		assert.deepEqual(round(spotOf(baseSpot(world, { by: { thing: 'Table' }, toward: ['north'] }, crate, {}, wall)).point), [0, 0, -7]);
	});

	it('stands a spot on the ground found below it, and leaves it where nothing is cast', () => {
		const { world } = room();
		assert.deepEqual(round(groundAt(world, [8, 0, 0], crate, {})), [8, 2, 0]);
		assert.deepEqual(round(groundAt(world, [1, 5, 0], crate, {})), [1, 0, 0]);
	});

	it('scatters over the top of what they are on, apart, the same for the same seed', () => {
		const { world, source } = room();
		const spot = spotOf(baseSpot(world, { on: 'Table' }, cup, {}, source));
		const offsets = scatterOffsets(world, spot, 3, 0.4, 7);
		assert.ok(offsets.length >= 3);
		for (const [x, , z] of offsets.slice(0, 3)) {
			// The table runs a pace each way north and south and half a pace east and west, less the cup's half.
			assert.ok(Math.abs(x) <= 0.375 + 1e-9 && Math.abs(z) <= 0.875 + 1e-9, `${x}, ${z} is off the table`);
		}
		assert.deepEqual(scatterOffsets(world, spot, 3, 0.4, 7), offsets);
	});
});

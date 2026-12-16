import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Axes, checkAxes } from './axes.js';
import { baseSpot, brokenBy, defaultShapes, groundAt, heightsOf, isInside, liesWithin, ontoFitting, reachAlong, rectsOf, shapeSourceOf, type BaseSpot, type Footing, type ShapeSource } from './placement.js';
import { Medium, type HostWorld, type Pose, type Shape } from './world-types.js';

/** A Three.js world (−Z north, +Y up) with a Table two wide and one deep, facing east, and the ground raised to 2 east of x = 5. */
function room() {
	const poses:{ [name:string]:Pose } = { Table: { point: [0, 0, 0], facing: [1, 0, 0] }, Post: { point: [10, 2, 0] }, Deck: { point: [0, 4.5, 0] }, Cup: { point: [0, 1, 0] }, Kite: { point: [0, 4, 0] } };
	// The Deck is a floor 3 paces up, its pivot halfway to its ceiling.
	const shapes:{ [name:string]:Shape[] } = { Table: [{ type: 'box', extent: [2, 1, 1], center: [0, 0.5, 0] }], Deck: [{ type: 'box', extent: [10, 3, 10] }] };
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

describe('ontoFitting', () => {
	it('moves a point off the ground it fits onto the nearest that fits, a pace further in, and leaves one with none near', () => {
		// Water north of 0 (y above 0 in a plane's lattice is north), land south of it.
		const isLand = ([, y]:number[]):boolean => y! < 0;
		const moved = ontoFitting([[0, -2], [5, 1.5], [9, 20]], isLand, Axes.Plane);
		assert.deepEqual(moved.map((point) => point.map((v) => Math.round(v * 100) / 100 + 0)), [[0, -2], [5, -1.5], [9, 20]]);
	});
});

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

	it('gives the line beside a line, all along the side that faces the way asked, and along one stretch of a ring', () => {
		const { world, source } = room();
		const bent:ShapeSource = { ...source, pathOf: (id) => (id === 'Table' ? [[-5, 0, -5], [5, 0, -5], [5, 0, 5]] : undefined) };
		// Out round the bend from the north: north of its east-west stretch, east of its north-south one.
		assert.deepEqual(spotOf(baseSpot(world, { by: { thing: 'Table', side: 'north' } }, crate, {}, bent)).lines?.map((line) => line.map(round)), [[[-5, 0, -7], [7, 0, -7], [7, 0, 5]]]);
		const ring:ShapeSource = { ...source, pathOf: (id) => (id === 'Table' ? [[-5, 0, -5], [5, 0, -5], [5, 0, 5], [-5, 0, 5], [-5, 0, -5]] : undefined) };
		assert.deepEqual(spotOf(baseSpot(world, { by: { thing: 'Table', side: 'south' } }, crate, {}, ring)).lines?.map((line) => line.map(round)), [[[5, 0, 7], [-5, 0, 7]]]);
	});

	it('gives a line along each side of a line with no side said, and refuses along a thing with no line', () => {
		const { world, source } = room();
		const road:ShapeSource = { ...source, pathOf: (id) => (id === 'Table' ? [[-5, 0, 0], [5, 0, 0]] : undefined) };
		assert.deepEqual(spotOf(baseSpot(world, { by: { thing: 'Table' }, isAlong: true }, crate, {}, road)).lines?.map((line) => line.map(round)), [[[-5, 0, -2], [5, 0, -2]], [[-5, 0, 2], [5, 0, 2]]]);
		assert.deepEqual(spotOf(baseSpot(world, { by: { thing: 'Table', side: 'south' }, isAlong: true }, crate, {}, road)).lines?.map((line) => line.map(round)), [[[-5, 0, 2], [5, 0, 2]]]);
		assert.equal(typeof baseSpot(world, { by: { thing: 'Table' }, isAlong: true }, crate, {}, source), 'function');
	});

	it('stands a spot on the ground found below it, and leaves it where nothing is cast', () => {
		const { world } = room();
		assert.deepEqual(round(groundAt(world, [8, 0, 0], crate, {})), [8, 2, 0]);
		assert.deepEqual(round(groundAt(world, [1, 5, 0], crate, {})), [1, 0, 0]);
	});

	it('puts a thing in a place on its floor, at that floor\'s height', () => {
		const { world, source } = room();
		assert.deepEqual(round(spotOf(baseSpot(world, { in: 'Deck' }, crate, {}, source)).point), [0, 3, 0]);
	});

	it('keeps a thing put above or below another at that height, and stands one put beside it on the ground', () => {
		const { world, source } = room();
		const above = spotOf(baseSpot(world, { by: { thing: 'Table', side: 'above' } }, cup, {}, source));
		assert.deepEqual([round(above.point), above.isGrounded], [[0, 2, 0], false]);
		const below = spotOf(baseSpot(world, { against: { thing: 'Deck', side: 'below' } }, cup, {}, source));
		assert.deepEqual([round(below.point), below.isGrounded], [[0, 2.75, 0], false]);
		assert.equal(spotOf(baseSpot(world, { from: 'Table', toward: ['above'], distance: 3 }, cup, {}, source)).isGrounded, false);
		assert.equal(spotOf(baseSpot(world, { by: { thing: 'Table', side: 'east' } }, cup, {}, source)).isGrounded, true);
	});

	it('keeps spacing between things one above the other only as far as the height between them', () => {
		const { world } = room();
		const axes = checkAxes(Axes.ThreeJS);
		const footing = (id:string, y:number, repels?:Footing['repels']):Footing => {
			const pose = { point: [0, y, 0] };
			return { id, pose, rects: rectsOf(axes, pose, crate), heights: heightsOf(axes, pose, crate), tags: ['crate'], repels };
		};
		// Crates a pace high: one on the floor 3 paces up is 2 paces above the other.
		assert.equal(brokenBy(world, footing('A', 0, { crate: 1 }), [footing('B', 3)]), undefined);
		assert.equal(brokenBy(world, footing('A', 0, { crate: 3 }), [footing('B', 3)])?.other.id, 'B');
		assert.equal(brokenBy(world, footing('A', 0, { crate: 0 }), [footing('B', 0.5)])?.other.id, 'B');
	});

	it('tells a thing on another from one over it a floor up', () => {
		const { world, source } = room();
		assert.equal(liesWithin(world, 'Cup', 'Table', source), true);
		assert.equal(liesWithin(world, 'Kite', 'Table', source), false);
	});

	it('is in a thing as if standing where asked, and never in one the world gives no shape', () => {
		const { world } = room();
		assert.deepEqual([isInside(world, 'Cup', 'Table'), isInside(world, 'Cup', 'Table', { point: [0, 4, 0] }), isInside(world, 'Cup', 'Post'), isInside(world, 'Cup', 'Nowhere')], [true, false, false, false]);
		assert.deepEqual([shapeSourceOf(world).shapesOf('Post'), shapeSourceOf(world, 1, () => 'thing').shapesOf('Post')], [[], crate]);
	});
});

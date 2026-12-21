import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Axes } from './axes.js';
import { faceAt, FORMATIONS, readFacing, type FaceSpec } from './formation.js';
import { dot } from './vec.js';
import type { HostWorld, Pose, Vec } from './world-types.js';
import type { AskedPlace, CountFormation, FormationAsk, SpotArea, WayFormation } from './worldbuilding-types.js';

/** A Y-up world with the Well at the origin and a Tower to its east. */
function yard(axes:Axes = Axes.Unity):HostWorld<string> {
	const poses:{ [name:string]:Vec } = { Well: [0, 0, 0], Tower: [10, 0, 0] };
	return { find: (id) => (id in poses ? id : undefined), geometry: { axes, getPose: (id) => ({ point: poses[id] }) } };
}

const round = (way:Vec | undefined):number[] | undefined => way?.map((v) => Math.round(v * 100) / 100 + 0);

/** Which way `words` face at `point` (placed `from`), as `forward` and `up`, rounded. */
function faced(words:string[], point:Vec, from?:Vec, offset?:Vec):{ forward?:number[]; up?:number[] } {
	const world = yard();
	const face = readFacing(world, words, undefined, offset !== undefined) as FaceSpec;
	const way = faceAt(world, face, point, from, offset);
	return { forward: round(way?.forward), up: round(way?.up) };
}

describe('facing', () => {
	it('faces a side, a thing from where it stands, their average, and a turn from there, left by the world\'s own hand', () => {
		assert.deepEqual(faced(['north'], [0, 0, 5]).forward, [0, 0, 1]);
		assert.deepEqual(faced(['Tower'], [4, 0, 0]).forward, [1, 0, 0]);
		assert.deepEqual(faced(['north', 'east'], [0, 0, 5]).forward, [0.71, 0, 0.71]);
		// Unity is left-handed and faces +Z at rest: its left is west.
		assert.deepEqual(faced(['north', 'left'], [0, 0, 5]).forward, [-1, 0, 0]);
		assert.deepEqual(faced(['north', 'right'], [0, 0, 5]).forward, [1, 0, 0]);
		assert.deepEqual(faced(['north', 'bit_left'], [0, 0, 5]).forward, [-0.71, 0, 0.71]);
		assert.deepEqual(faced(['Tower', 'away'], [4, 0, 0]).forward, [-1, 0, 0]);
		assert.deepEqual(faced(['Tower'], [4, 0, 0]).up, [0, 1, 0]);
		// A right-handed world turns left to the same compass way.
		const world = yard(Axes.ThreeJS);
		assert.deepEqual(round(faceAt(world, readFacing(world, ['north', 'left'], undefined, false) as FaceSpec, [0, 0, 5], undefined)?.forward), [-1, 0, 0]);
	});

	it('picks an up at right angles for one facing straight down or up, from the way it was placed, never none', () => {
		const down = faced(['below'], [0, 0, 5], [0, 0, 0]);
		assert.deepEqual(down.forward, [0, -1, 0]);
		assert.deepEqual(down.up, [0, 0, 1]);
		assert.deepEqual(faced(['above'], [3, 0, 0], [0, 0, 0]).up, [1, 0, 0]);
		// Placed from where it stands, or from nowhere, any up at right angles will do.
		for (const from of [[0, 0, 5], undefined]) {
			const up = faced(['below'], [0, 0, 5], from).up!;
			assert.ok(Math.abs(Math.hypot(...up) - 1) < 1e-6 && Math.abs(dot(up, [0, -1, 0])) < 1e-6, `up ${up}`);
		}
		// A turn from straight down turns about that up.
		assert.deepEqual(faced(['below', 'left'], [0, 0, 5], [0, 0, 0]).forward, [-1, 0, 0]);
	});

	it('faces a formation\'s middle or away from it by where each stands, and none at the middle itself', () => {
		assert.deepEqual(faced(['inward'], [2, 0, 5], undefined, [2, 0, 0]).forward, [-1, 0, 0]);
		assert.deepEqual(faced(['outward'], [2, 0, 5], undefined, [2, 0, 0]).forward, [1, 0, 0]);
		assert.equal(faced(['inward'], [0, 0, 5], undefined, [0, 0, 0]).forward, undefined);
	});

	it('faces none where the thing it faces is, or the ways cancel', () => {
		assert.equal(faced(['Well'], [0, 0, 0]).forward, undefined);
		assert.equal(faced(['north', 'south'], [0, 0, 5]).forward, undefined);
	});
});

/** What a formation is asked on a Y-up ground with north at −Z, at the middle, with `part` over it. */
function asked(part:Partial<FormationAsk>):FormationAsk {
	return { at: [0, 0, 0], count: 3, apart: 0, size: 0.5, plane: [[1, 0, 0], [0, 0, -1]], args: {}, fits: () => true, isClear: () => true, seed: 7, ...part };
}

/** Where the stock formation `name` stands what `part` asks for, rounded. */
function placed(name:string, part:Partial<FormationAsk>):number[][] {
	return ((FORMATIONS[name] as CountFormation).place(asked(part), (id) => id) as Pose[]).map((pose) => round(pose.point)!);
}

const lineOf = (...points:Vec[]):AskedPlace[] => points.map((point) => ({ point }));

describe('FORMATIONS', () => {
	it('stands a line evenly from end to end of the line asked, round a closed one no end twice, and one alone at its middle', () => {
		assert.deepEqual(placed('line', { line: lineOf([0, 0, 0], [10, 0, 0]) }), [[0, 0, 0], [5, 0, 0], [10, 0, 0]]);
		assert.deepEqual(placed('line', { count: 4, line: lineOf([0, 0, 0], [10, 0, 0], [10, 0, 10], [0, 0, 10], [0, 0, 0]) }), [[0, 0, 0], [10, 0, 0], [10, 0, 10], [0, 0, 10]]);
		assert.deepEqual(placed('line', { count: 1, line: lineOf([0, 0, 0], [10, 0, 0]) }), [[5, 0, 0]]);
	});

	it('stands a line paces apart along the line asked, as many as it holds, never closer than apart', () => {
		assert.deepEqual(placed('line', { count: 5, paces: 4, line: lineOf([0, 0, 0], [10, 0, 0]) }), [[0, 0, 0], [4, 0, 0], [8, 0, 0]]);
		assert.deepEqual(placed('line', { count: 5, apart: 5, line: lineOf([0, 0, 0], [10, 0, 0]) }), [[0, 0, 0], [5, 0, 0], [10, 0, 0]]);
	});

	it('stands a row across the way faced with no line asked, and ranks with the first ahead', () => {
		assert.deepEqual(placed('line', { ahead: [1, 0, 0] }), [[0, 0, 2], [0, 0, 0], [0, 0, -2]]);
		assert.deepEqual(placed('block', { count: 4, args: { ranks: 2 } }), [[-1, 0, -1], [1, 0, -1], [-1, 0, 1], [1, 0, 1]]);
	});

	it('scatters over the area asked, apart, the same for the same seed', () => {
		const area:SpotArea = { ways: [[1, 0, 0], [0, 0, 1]], from: [-0.375, -0.875], to: [0.375, 0.875] };
		const points = placed('scatter', { area, paces: 0.4 });
		assert.ok(points.length >= 3);
		for (const [x, , z] of points.slice(0, 3)) {
			assert.ok(Math.abs(x!) <= 0.375 + 1e-9 && Math.abs(z!) <= 0.875 + 1e-9, `${x}, ${z} is off the area`);
		}
		assert.deepEqual(placed('scatter', { area, paces: 0.4 }), points);
	});

	it('scatters within spread paces either side of the line asked', () => {
		for (const [x, , z] of placed('scatter', { count: 6, line: lineOf([0, 0, 0], [20, 0, 0]), args: { spread: 1 } })) {
			assert.ok(x! >= 0 && x! <= 20 && Math.abs(z!) <= 1, `${x}, ${z} is off the band`);
		}
	});

	it('refuses spread with no line to scatter along, saying how to name one', () => {
		assert.match(String((FORMATIONS.scatter as CountFormation).place(asked({ count: 6, args: { spread: 2 } }), (id) => id)), /^spread= is how far either side of a line they fall: name the line with along=/);
	});

	it('runs a path straight through the line asked', () => {
		assert.deepEqual((FORMATIONS.straight as WayFormation).run(asked({ line: lineOf([0, 0, 0], [4, 0, 0]) }), (id) => id), [[0, 0, 0], [4, 0, 0]]);
	});
});

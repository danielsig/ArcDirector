import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { furnish, MODES, type Furnishing, type PiecePlacement, type Space } from './furnish.js';
import type { Cell } from './grid.js';
import { range, uniq } from '../utils/collections.js';

const SIZES:{ [size:string]:readonly [number, number] } = { bed: [0.8, 1.4], table: [0.92, 0.62], chair: [0.4, 0.38], shelf: [0.74, 0.2], crate: [0.42, 0.42], barrel: [0.44, 0.44], bench: [1.1, 0.36] };
const sizeOf = (kind:string):readonly [number, number] => SIZES[kind]!;
const FURNISHED:Furnishing = [{ pieces: [
	{ kind: 'bed', at: 'wall', access: 'side' },
	{ kind: 'table', at: 'open', with: [{ kind: 'chair', forward: 0.63, isTurned: true, access: 'side' }, { kind: 'chair', forward: -0.63, access: 'side' }] },
	{ kind: 'shelf', at: 'wall', access: 'front', window: 'avoid' },
	{ kind: 'barrel', at: 'corner' },
] }];

/** A room `width` by `depth` cells from `[0, 0]`, a door in its south wall and one in its east. */
function room(width:number, depth:number, more:Partial<Space> = {}):Space {
	const cells = range(width * depth).map((i):Cell => [i % width, Math.floor(i / width)]);
	return { cells, openings: [[1, depth], [width, 1]], windows: [[3, -1]], ...more };
}

/** A long room entered through the middle of its south wall. */
const LONG = room(9, 8, { openings: [[4, 8]] });

/** The ground each placement takes, as `[minX, minY, maxX, maxY]`; what stands on another takes none. */
function boxes(placed:readonly PiecePlacement[]):number[][] {
	return placed.filter((p) => !p.on).map(({ kind, at, facing }) => {
		const [w, d] = sizeOf(kind);
		const [hx, hy] = facing[0] === 0 ? [w / 2, d / 2] : [d / 2, w / 2];
		return [at[0] - hx, at[1] - hy, at[0] + hx, at[1] + hy];
	});
}

/** How many pairs of `placed` stand in each other. */
function overlaps(placed:readonly PiecePlacement[]):number {
	const taken = boxes(placed);
	return taken.flatMap((a, i) => taken.slice(i + 1).filter((b) => a[0]! < b[2]! && b[0]! < a[2]! && a[1]! < b[3]! && b[1]! < a[3]!)).length;
}

/** The cells of `space` walked to from `from`, round whatever stands within a body's half width of a cell's middle. */
function walked(space:Space, placed:readonly PiecePlacement[], from:Cell):Set<string> {
	const solid = boxes(placed);
	const isOpen = ([x, y]:Cell):boolean => space.cells.some((c) => c[0] === x && c[1] === y) && !solid.some((b) => b[0]! < x + 0.72 && b[2]! > x + 0.28 && b[1]! < y + 0.72 && b[3]! > y + 0.28);
	const seen = new Set([from.join()]);
	const todo = [from];
	for (const [x, y] of todo) {
		for (const next of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]] as Cell[]) {
			if (isOpen(next) && !seen.has(next.join())) {
				seen.add(next.join());
				todo.push(next);
			}
		}
	}
	return seen;
}

describe('furnish', () => {
	it('a furnished room has nothing overlapping or in a wall, its doors joined by a free way, and each chair at its table', () => {
		for (let seed = 1; seed <= 40; seed++) {
			const space = room(6, 5);
			const placed = furnish(space, FURNISHED, seed, sizeOf);
			assert.deepEqual(furnish(space, FURNISHED, seed, sizeOf), placed, 'the same for the same seed');
			assert.deepEqual(['bed', 'table', 'shelf', 'barrel'].filter((kind) => !placed.some((p) => p.kind === kind)), [], `seed ${seed} leaves some out`);
			const taken = boxes(placed);
			assert.equal(overlaps(placed), 0, `seed ${seed}: two things overlap`);
			taken.forEach((b) => assert.ok(Math.min(b[0]!, b[1]!, 6 - b[2]!, 5 - b[3]!) > -1e-9, `seed ${seed}: something is in a wall`));
			assert.ok(walked(space, placed, [1, 4]).has('5,1'), `seed ${seed}: no way from door to door`);
			const table = placed.find((p) => p.kind === 'table')!;
			for (const chair of placed.filter((p) => p.kind === 'chair')) {
				const off = [table.at[0] - chair.at[0], table.at[1] - chair.at[1]];
				assert.ok(Math.abs(Math.hypot(off[0]!, off[1]!) - 0.63) < 1e-9, `seed ${seed}: a chair away from its table`);
				assert.ok(off[0]! * chair.facing[0] + off[1]! * chair.facing[1] > 0, `seed ${seed}: a chair with its back to its table`);
			}
			const shelf = placed.find((p) => p.kind === 'shelf')!;
			assert.ok(!(Math.floor(shelf.at[0]) === 3 && shelf.at[1] < 1 && shelf.facing[1] === 1), `seed ${seed}: the shelf hides the window`);
		}
	});

	it('leaves the two steps in from a door clear, so nothing stands across the way in', () => {
		const space = room(2, 3, { openings: [[1, 3]], windows: [] });
		for (let seed = 1; seed <= 40; seed++) {
			const placed = furnish(space, FURNISHED, seed, sizeOf);
			assert.ok(placed.length > 0, `seed ${seed} puts nothing`);
			assert.ok(walked(space, placed, [1, 2]).has('1,1'), `seed ${seed}: something across the way in`);
		}
	});

	it('a run of shelves set against a wall stays wholly on it, short of the wall round the corner, its walls\' faces a third of a cell in', () => {
		const run:Furnishing = [{ pieces: [{ kind: 'shelf', at: 'wall', with: [{ kind: 'shelf', right: 0.8 }, { kind: 'shelf', right: -0.8 }] }] }];
		for (let seed = 1; seed <= 40; seed++) {
			const placed = furnish(room(4, 3, { wallGap: 0.35 }), run, seed, sizeOf);
			assert.equal(placed.length, 3, `seed ${seed} leaves the run out`);
			boxes(placed).forEach((b) => assert.ok(Math.min(b[0]!, b[1]!, 4 - b[2]!, 3 - b[3]!) > -0.35 - 1e-9, `seed ${seed}: a shelf runs into the wall round a corner`));
		}
	});

	it('the same room laid out by another seed stands otherwise', () => {
		const layouts = new Set([1, 2, 3, 4, 5, 6].map((seed) => JSON.stringify(furnish(room(6, 5), FURNISHED, seed, sizeOf))));
		assert.ok(layouts.size > 3);
	});

	it('a packed store is filled but for a way to its far end, and a thinner one holds less', () => {
		const space = room(5, 6, { openings: [[1, 6]] });
		const packed = furnish(space, [{ density: 1, order: 0.3, pieces: [{ kind: 'crate' }, { kind: 'barrel' }] }], 7, sizeOf);
		const sparse = furnish(space, [{ density: 0.3, pieces: [{ kind: 'crate' }, { kind: 'barrel' }] }], 7, sizeOf);
		assert.ok(packed.length >= 40 && sparse.length < packed.length / 2, `${packed.length} packed, ${sparse.length} sparse`);
		assert.equal(overlaps(packed), 0);
		const reached = walked(space, packed, [1, 5]);
		assert.ok([...reached].some((cell) => Number(cell.split(',')[1]) === 0), 'no way to the far end');
		assert.ok(packed.some((p) => p.turn), 'nothing stands askew');
	});

	it('rows face what stands at the far end, straight before it and turned in past its ends, an aisle clear up to it; or stand all round it', () => {
		const [head, ...seats] = furnish(LONG, [{ mode: MODES.rows, focus: { kind: 'bench', at: 'wall' }, pieces: [{ kind: 'chair' }] }], 1, sizeOf);
		assert.deepEqual([head!.kind, Math.floor(head!.at[0]), Math.floor(head!.at[1]), head!.facing], ['bench', 4, 0, [0, 1]]);
		assert.ok(seats.length > 50 && seats.every((p) => Math.floor(p.at[0]) !== 4 && (4.5 - p.at[0]) * p.facing[0] + (0.5 - p.at[1]) * p.facing[1] > 0), 'a seat in the aisle, or facing away');
		assert.deepEqual(seats.find((p) => Math.floor(p.at[0]) === 0 && Math.floor(p.at[1]) === 1)!.facing, [1, 0]);
		assert.ok(furnish(LONG, [{ mode: MODES.rows, pieces: [{ kind: 'chair' }] }], 1, sizeOf).every((p) => p.facing[1] === -1));
		const round = furnish({ ...LONG, focus: [4, 4] }, [{ mode: MODES.rows, focus: { kind: 'barrel' }, pieces: [{ kind: 'chair' }] }], 1, sizeOf);
		assert.ok(new Set(round.slice(1).map((p) => String(p.facing))).size === 4 && walked(LONG, round, [4, 7]).has('4,0'), 'not all round it, or no way round to the far end of the aisle');
	});

	it('a grid stands its pieces in even lines, all facing one way, each at the height of its cell, fewer with more room between', () => {
		const raised:Space = { ...LONG, cells: LONG.cells.map(([x, y]) => [x, y, 2]) };
		const placed = furnish(raised, [{ mode: MODES.grid, clearance: 0.6, pieces: [{ kind: 'table' }] }], 1, sizeOf);
		assert.deepEqual(uniq(placed.map((p) => p.at[1])).sort(), [1.5, 3.5, 5.5, 7.5]);
		assert.ok(placed.every((p) => p.facing[1] === -1 && p.at[2] === 2) && overlaps(placed) === 0);
		assert.ok(placed.length >= 18 && furnish(LONG, [{ mode: MODES.grid, pieces: [{ kind: 'table' }] }], 1, sizeOf).length > placed.length * 2);
	});

	it('aisles stand shelves back to back in lines, the walkway before each walked to from the door', () => {
		const placed = furnish(LONG, [{ mode: MODES.aisles, pieces: [{ kind: 'shelf' }] }], 1, sizeOf);
		const reached = walked(LONG, placed, [4, 7]);
		assert.ok(placed.length > 40 && overlaps(placed) === 0);
		assert.ok(placed.every((p) => reached.has(`${Math.floor(p.at[0]) + p.facing[0]},${Math.floor(p.at[1])}`)), 'a shelf faces no walkway');
		const backs = placed.filter((p) => placed.some((q) => q.at[1] === p.at[1] && Math.abs((p.at[0] - q.at[0]) * p.facing[0] - 0.3) < 1e-9));
		assert.ok(backs.length > placed.length * 0.7, `${backs.length} of ${placed.length} back to back`);
	});
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Vec } from './world-types.js';
import { walkwayBetween, type WalkwayGround } from './walkway.js';

/** Flat dry ground with `built` on it. */
const meadow = (built:WalkwayGround['built'] = [], isWater:(point:Vec)=>boolean = () => false):WalkwayGround => ({ built, getGround: (point) => ({ height: 0, isWater: isWater(point) }) });
const at = (x:number, y:number):{ point:Vec } => ({ point: [x, y] });

describe('walkwayBetween', () => {
	it('runs straight where nothing is in the way, near or far', () => {
		assert.deepEqual(walkwayBetween(at(0.5, 0.5), at(4.5, 2.5), meadow(), 3), [[0.5, 0.5], [4.5, 2.5]]);
		assert.deepEqual(walkwayBetween(at(0.5, 0.5), at(300.5, 90.5), meadow(), 3), [[0.5, 0.5], [300.5, 90.5]]);
	});

	it('goes round what is built, its whole width clear, and squeezes through a gap where there is no other way', () => {
		const round = walkwayBetween(at(0.5, 0.5), at(20.5, 0.5), meadow([[8, -6, 10, 6]]), 3)!;
		assert.ok(round.length > 2 && Math.max(...round.map(([, y]) => Math.abs(y!))) >= 7.5, JSON.stringify(round));
		const walls:WalkwayGround['built'] = [[8, -60, 10, 0], [8, 2, 10, 60]];
		assert.ok(walkwayBetween(at(0.5, 0.5), at(20.5, 0.5), meadow(walls), 3)!.every(([, y]) => Math.abs(y! - 1) < 2), 'through the gap, 2 paces wide');
	});

	it('is none into a ring of wall, nor from a spot to itself', () => {
		const ring:WalkwayGround['built'] = [[10, -10, 30, -9], [10, 9, 30, 10], [10, -10, 11, 10], [29, -10, 30, 10]];
		assert.equal(walkwayBetween(at(0.5, 0.5), at(20.5, 0.5), meadow(ring), 3), undefined);
		assert.deepEqual(walkwayBetween(at(0.5, 0.5), at(0.5, 0.5), meadow(), 3), []);
	});

	it('leaves by the front of what is built and ends at it, and beside what has none', () => {
		const house = { point: [20, 10], front: { edge: [20, 12.5], out: [0, 1] } };
		const way = walkwayBetween(at(20.5, 0.5), house, meadow([[17, 7.5, 23, 12.5]]), 3)!;
		assert.deepEqual(way.slice(-2), [[20, 15], [20, 12.5]]);
		const wall:WalkwayGround['built'][number] = [10, 14.5, 30, 15.5];
		assert.deepEqual(walkwayBetween(at(20.5, 0.5), house, meadow([[17, 7.5, 23, 12.5], wall]), 3)!.slice(-2), [[20, 13.5], [20, 12.5]], 'at its front, though a wall leaves little room there');
		const toWell = walkwayBetween(at(0.5, 0.5), at(20.5, 0.5), meadow([[20, 0, 21, 1]]), 3)!;
		assert.ok(Math.abs(Math.hypot(toWell.at(-1)![0]! - 20.5, toWell.at(-1)![1]! - 0.5) - 2.5) < 1.01);
	});

	it('takes the step from a front to what stands right outside it', () => {
		const house = { point: [20, 10], front: { edge: [20, 12.5], out: [0, 1] } };
		for (const y of [14, 14.5, 15, 17]) {
			assert.deepEqual(walkwayBetween(house, at(20, y), meadow([[17, 7.5, 23, 12.5]]), 3)![0], [20, 12.5], `${y - 12.5} paces out`);
		}
	});

	it('goes round a pond, and over water too wide to go round', () => {
		const isOver = (way:Vec[], isWater:(point:Vec)=>boolean):boolean => way.slice(1).some((b, k) => [0, 0.25, 0.5, 0.75, 1].some((t) => isWater(way[k]!.map((v, i) => v + (b[i]! - v) * t))));
		const pond = ([x, y]:Vec):boolean => Math.hypot(x! - 10, y!) < 4;
		assert.ok(!isOver(walkwayBetween(at(0.5, 0.5), at(20.5, 0.5), meadow([], pond), 3)!, pond));
		const river = ([x]:Vec):boolean => x! > 8 && x! < 12;
		assert.deepEqual(walkwayBetween(at(0.5, 0.5), at(20.5, 0.5), meadow([], river), 3), [[0.5, 0.5], [20.5, 0.5]]);
	});
});

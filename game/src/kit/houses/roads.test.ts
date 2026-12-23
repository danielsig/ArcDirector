import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { distanceXZ, type XZ } from '@arc-director/kindling';
import { minBy, range } from 'arc-director/utils';
import { DemoWorld } from '../../engine/demo-world';
import { TOWN_CHUNKS } from '../../scenes/town/town-map';
import { CELL_SIZE } from '../../world/constants';
import { decodeGlyphChunk } from '../../world/decode-glyph-chunk';

function town():DemoWorld {
	const world = new DemoWorld();
	TOWN_CHUNKS.forEach((file) => world.terrain.register(decodeGlyphChunk(file).chunk));
	return world;
}

describe('planRoads', () => {
	it('joins every road end in the town to the road or square near it, with no grass between', () => {
		const { terrain } = town();
		const { roads, road } = terrain.plan;
		const key = (p:XZ):string => `${p.x},${p.z}`;
		const uses = new Map<string, number>();
		for (const { a, b } of roads.filter((l) => key(l.a) !== key(l.b))) {
			[a, b].forEach((p) => uses.set(key(p), (uses.get(key(p)) ?? 0) + 1));
		}
		// Ends in a cell's middle; an end on a cell's edge is at a door, gate or span.
		const ends = roads.flatMap((l) => [{ p: l.a, chain: l.chain }, { p: l.b, chain: l.chain }])
			.filter(({ p }) => uses.get(key(p)) === 1 && [p.x, p.z].every((v) => Math.abs(v % CELL_SIZE) === CELL_SIZE / 2));
		const square = terrain.chunks.flatMap((chunk) => chunk.cellsWhere((tile) => tile.def === 'cobble').map((c) => chunk.worldCellCenter(c.localX, c.localZ)));
		const isWalk = (x:number, z:number):boolean => road!.sample(x, z) !== undefined || terrain.tileAtWorld(x, z)?.def === 'cobble';
		const gaps = ends.flatMap(({ p, chain }) => {
			const others = [
				...roads.filter((l) => l.chain !== chain).flatMap((l) => range(5).map((i) => ({ x: l.a.x + (l.b.x - l.a.x) * i / 4, z: l.a.z + (l.b.z - l.a.z) * i / 4 }))),
				...square,
			].filter((o) => distanceXZ(o, p) < 1.5 * CELL_SIZE);
			const near = minBy(others, (o) => distanceXZ(o, p));
			const isJoined = !near || range(11).every((i) => isWalk(p.x + (near.x - p.x) * i / 10, p.z + (near.z - p.z) * i / 10));
			return isJoined ? [] : [`${p.x},${p.z}`];
		});
		assert.deepEqual(gaps, []);
	});
});

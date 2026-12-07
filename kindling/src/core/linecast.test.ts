import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BoxCollider } from './BoxCollider.js';
import { Chunk } from './Chunk.js';
import { GameObject } from './GameObject.js';
import type { LineHit } from './linecast.js';
import type { TileSpec } from './Terrain.js';
import { World } from './World.js';

const floor:TileSpec<string> = { surface: 'floor', height: 0, deck: 0, blocked: false };
const river:TileSpec<string> = { surface: 'water', height: 0, deck: -0.1, blocked: true, wade: true };
const wall:TileSpec<string> = { surface: 'rock', height: 0, blocked: true };

/** One row of 1 m tiles along +X, from x = 0, in a chunk 8 tiles a side (the rest floor). */
function row(tiles:TileSpec<string>[]):World {
	const world = new World();
	world.terrain.tileSize = 1;
	world.terrain.chunkSize = 8;
	world.terrain.register(new Chunk('a', { cx: 0, cz: 0 }, 8, 1, Array.from({ length: 64 }, (element, i) => (i < 8 ? tiles[i] ?? floor : floor))));
	return world;
}

function post(world:World, x:number, size:{ x:number; y:number; z:number }, shape?:'cylinder'):GameObject {
	const go = new GameObject(`post${x}`);
	go.transform.position.x = x;
	go.transform.position.z = 0.5;
	go.addComponent(BoxCollider, { size, shape });
	world.add(go);
	world.reindex();
	return go;
}

const eye = (x:number, y = 1.5) => ({ x, y, z: 0.5 });

describe('linecast', () => {
	it('passes over a river at eye height, and stops at the face of a block it does not see over', () => {
		const world = row([floor, river, floor, wall, floor]);
		assert.equal(world.linecast(eye(0.5), eye(2.5)), undefined);
		const hit = world.linecast(eye(0.5), eye(4.5))!;
		assert.equal(hit.hit, 'terrain');
		assert.equal(hit.t, 0.625, 'at x = 3');
		assert.equal(world.linecast(eye(0.5, 2.5), eye(4.5, 2.5)), undefined, 'over its top, 2 m by default');
		world.terrain.blockHeight = 3;
		assert.ok(world.linecast(eye(0.5, 2.5), eye(4.5, 2.5)));
		assert.equal(world.linecast(eye(3.5), eye(5.5)), undefined, 'not from inside it');
	});

	it('hits a box from its foot up to its top, and an upright cylinder', () => {
		const world = row([]);
		const box = post(world, 2.5, { x: 0.4, y: 2, z: 0.4 });
		assert.equal(world.linecast(eye(0.5), eye(4.5))?.hit, box);
		assert.equal(world.linecast(eye(0.5, 2.1), eye(4.5, 2.1)), undefined, 'above it');
		const log = post(world, 1.5, { x: 0.4, y: 1, z: 0.4 }, 'cylinder');
		assert.equal(world.linecast(eye(0.5, 0.5), eye(4.5, 0.5))?.hit, log);
		assert.ok(Math.abs(world.linecast(eye(0.5, 0.5), eye(4.5, 0.5))!.point.x - 1.3) < 1e-9, 'at its round side');
		assert.equal(world.linecast(eye(0.5, 0.5), eye(4.5, 0.5), { filter: (go) => go !== log })?.hit, box);
		assert.equal(world.linecast(eye(2.5), eye(6.5)), undefined, 'a line from inside a body passes out of it');
		assert.equal(world.linecast(eye(6.5), eye(2.5)), undefined, 'and into one whose inside it ends in');
	});

	it('hits the ground where the line dips under a raised floor', () => {
		const world = row([floor, floor, { ...floor, height: 1 }, floor]);
		world.terrain.tileHeight = 0.7;
		const hit = world.linecast(eye(0.5, 0.5), eye(3.5, 0.5))!;
		assert.deepEqual([hit.hit, hit.point.x], ['terrain', 2]);
		assert.equal(world.linecast(eye(0.5), eye(3.5)), undefined);
	});

	it('meets what testing every collider meets, on random lines through a scene of boxes and cylinders', () => {
		const random = seeded(7);
		const world = new World();
		world.terrain.tileSize = 1;
		world.terrain.chunkSize = 16;
		world.terrain.register(new Chunk('a', { cx: 0, cz: 0 }, 16, 1, Array.from({ length: 256 }, () => (random() < 0.08 ? wall : floor))));
		for (let i = 0; i < 80; i++) {
			const go = new GameObject(`thing${i}`);
			// Half stand on the grid, so their sides lie on tile edges; one is a wide yard.
			const [x, z] = random() < 0.5 ? [Math.floor(random() * 16) + 0.5, Math.floor(random() * 16) + 0.5] : [random() * 16, random() * 16];
			Object.assign(go.transform.position, { x, y: random() < 0.8 ? 0 : 1, z });
			const across = i === 0 ? 12 : random() < 0.5 ? 1 : 0.2 + random() * 4;
			go.addComponent(BoxCollider, { size: { x: across, y: 0.5 + random() * 2, z: random() < 0.5 ? across : 0.2 + random() * 4 }, shape: random() < 0.3 ? 'cylinder' : 'box', pad: random() < 0.2 ? 0.36 : 0 });
			world.add(go);
		}
		world.reindex();
		const all = world.objects.map((go) => go.getComponent(BoxCollider)!);
		const grid = world.colliderGrid;
		const inCells = grid.forEachNew.bind(grid);
		const lines:[number, number, number, number][] = Array.from({ length: 3000 }, () => [random() * 18 - 1, random() * 18 - 1, random() * 18 - 1, random() * 18 - 1]);
		// Along tile edges, and through tile corners.
		for (let k = 0; k <= 16; k++) {
			lines.push([k, -1, k, 17], [-1, k, 17, k], [0, k, 16 - k, 16], [k, 0, 16, 16 - k], [16 - k, 0, 0, 16 - k]);
		}
		let hits = 0;
		for (const [ax, az, bx, bz] of lines) {
			const [from, to] = [{ x: ax, y: 0.2 + random() * 2.5, z: az }, { x: bx, y: 0.2 + random() * 2.5, z: bz }];
			const found = world.linecast(from, to);
			// Every collider in the first tile the line walks, as if each stood in every tile.
			const met = new Set<BoxCollider>();
			grid.forEachNew = (tx, tz, walk, fn) => {
				for (const col of all) {
					if (!met.has(col)) {
						met.add(col);
						fn(col);
					}
				}
			};
			const expected = world.linecast(from, to);
			grid.forEachNew = inCells;
			assert.deepEqual(shown(found), shown(expected), `from ${JSON.stringify(from)} to ${JSON.stringify(to)}`);
			hits += found && found.hit !== 'terrain' ? 1 : 0;
		}
		assert.ok(hits > 500, `${hits} lines ran into a collider`);
	});
});

/** A hit with its object by name. */
function shown(hit:LineHit | undefined):unknown {
	return hit && { ...hit, hit: hit.hit === 'terrain' ? hit.hit : hit.hit.name };
}

/** Numbers in [0, 1) from `seed`, the same each run. */
function seeded(seed:number):()=>number {
	return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
}

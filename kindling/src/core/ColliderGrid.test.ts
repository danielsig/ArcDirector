import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BoxCollider } from './BoxCollider.js';
import { GameObject } from './GameObject.js';
import { World } from './World.js';

function box(world:World, x:number, z:number, size:{ x:number; y:number; z:number }):BoxCollider {
	const go = new GameObject();
	Object.assign(go.transform.position, { x, z });
	const col = go.addComponent(BoxCollider, { size });
	world.add(go);
	return col;
}

/** The colliders in tile `tx`, `tz`. */
function inTile(world:World, tx:number, tz:number):BoxCollider[] {
	const found:BoxCollider[] = [];
	world.colliderGrid.forEachIn(tx, tz, tx, tz, (col) => found.push(col));
	return found;
}

describe('ColliderGrid', () => {
	it('holds a collider in every tile its footprint touches, from the moment it is enabled', () => {
		const world = new World();
		box(world, 2, 0.5, { x: 3, y: 1, z: 0.5 });
		assert.deepEqual([0, 1, 2, 3, 4].map((tx) => inTile(world, tx, 0).length), [1, 1, 1, 1, 0], 'x from 0.5 to 3.5');
		assert.equal(inTile(world, 1, 1).length, 0);
	});

	it('moves a collider at reindex once it crosses into other tiles, and drops it when disabled or removed', () => {
		const world = new World();
		const col = box(world, 0.5, 0.5, { x: 0.4, y: 1, z: 0.4 });
		col.gameObject.transform.position.x = 5.5;
		assert.equal(inTile(world, 0, 0).length, 1, 'where it was until reindex');
		world.reindex();
		assert.deepEqual([inTile(world, 0, 0).length, inTile(world, 5, 0).length], [0, 1]);
		col.enabled = false;
		assert.equal(inTile(world, 5, 0).length, 0);
		col.enabled = true;
		assert.equal(inTile(world, 5, 0).length, 1);
		world.remove(col.gameObject);
		assert.equal(inTile(world, 5, 0).length, 0);
		world.add(col.gameObject);
		world.reindex();
		assert.equal(inTile(world, 5, 0).length, 1, 'back with its object');
		world.destroy(col.gameObject);
		world.flushDestroy();
		assert.equal(inTile(world, 5, 0).length, 0);
	});

	it('gives each collider once over a range of tiles, and finds all of many', () => {
		const world = new World();
		const cols = Array.from({ length: 3000 }, (element, i) => box(world, (i % 60) * 2, Math.floor(i / 60) * 2, { x: 1.5, y: 1, z: 1.5 }));
		const found:BoxCollider[] = [];
		world.colliderGrid.forEachIn(-1, -1, 200, 200, (col) => found.push(col));
		assert.equal(found.length, cols.length);
		assert.equal(new Set(found).size, cols.length);
	});

	it('walks tiles meeting each collider once', () => {
		const world = new World();
		const wide = box(world, 2, 0.5, { x: 3, y: 1, z: 0.5 });
		const grid = world.colliderGrid;
		const walk = grid.newWalk();
		const met:BoxCollider[] = [];
		[0, 1, 2, 3].forEach((tx) => grid.forEachNew(tx, 0, walk, (col) => met.push(col)));
		assert.deepEqual(met, [wide]);
	});

	it('places every collider again when the tiles change size', () => {
		const world = new World();
		box(world, 3, 3, { x: 0.4, y: 1, z: 0.4 });
		world.terrain.tileSize = 2;
		assert.deepEqual([inTile(world, 3, 3).length, inTile(world, 1, 1).length], [0, 1]);
	});
});

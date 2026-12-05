import { GameObject } from '@arc-director/kindling';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ArcDirector, LandPlan, parseArcText, showNamingText, type ArcResult, type StepArg } from 'arc-director';
import { Named } from '../engine/components';
import { Container } from '../items/item-components';
import { DemoWorld } from '../engine/demo-world';
import { decodeGlyphChunk } from '../world/decode-glyph-chunk';
import type { GameHost } from './adapter';
import { syncFurniture } from '../kit/furniture/furniture';
import { DemoWorldbuilding } from './DemoWorldbuilding';
import type { CharacterCtx } from './game-types';
import { gameWorld } from './game-world';
import { findObject } from './names';

/** A meadow chunk: a wall along its north edge, a river across row 8. */
function meadow():{ world:DemoWorld; host:GameHost; craft:DemoWorldbuilding } {
	const world = new DemoWorld();
	const rows = Array.from({ length: 16 }, (row, z) => (z === 0 ? '#' : z === 8 ? '~' : '.').repeat(16));
	const legend = { '#': { def: 'wall' as const, height: 1 }, '.': { def: 'grass' as const, height: 0 }, '~': { def: 'water' as const, height: 0 } };
	world.terrain.register(decodeGlyphChunk({ id: 'meadow', origin: { cx: 0, cz: 0 }, legend, tiles: rows }).chunk);
	const host = { world, hooks: {} } as unknown as GameHost;
	return { world, host, craft: new DemoWorldbuilding(host, ['apple']) };
}

const EAST = [1, 0];

describe('DemoWorldbuilding', () => {
	it('says what the ground is to the land plan: flat, its ground, and a coast by the water', () => {
		const { craft } = meadow();
		assert.deepEqual(craft.getGroundFacts([5.5, 30.5]).facts, ['flat', 'meadow'], 'past the map, as its edge goes on');
		assert.deepEqual(craft.getGroundFacts([5.5, 14.5]).facts, ['flat', 'meadow', 'coast']);
		assert.deepEqual(craft.getGroundFacts([5.5, 8.5]).facts, ['water']);
		assert.deepEqual(craft.getGroundFacts([5.5, 3.5]).facts, ['flat', 'meadow', 'coast'], 'a wall built there is no hill');
	});

	it('draws the land plan where it says, growing the map, and gives the ground back where it no longer says anything', () => {
		const { world, craft } = meadow();
		const plan = new LandPlan({ kinds: { forest: {} } });
		const [site] = plan.nearestSites([40, 40], 1);
		const area = plan.areaOf(plan.zone({ name: 'Greenwood', kind: 'forest', size: 'small', at: site!.id }));
		const before = world.terrain.tileAt({ tx: 5, tz: 5 });
		assert.equal(craft.land(area, plan).ok, true);
		assert.notEqual(world.terrain.tileAtWorld(site!.point[0]!, site!.point[1]!), undefined, 'the map grew to hold it');
		const zoned = world.terrain.tileAtWorld(site!.point[0]!, site!.point[1]!);
		assert.equal(craft.land(area, new LandPlan({ kinds: { forest: {} } })).ok, true);
		assert.notEqual(world.terrain.tileAtWorld(site!.point[0]!, site!.point[1]!), zoned);
		assert.equal(world.terrain.tileAt({ tx: 5, tz: 5 }), before);
	});

	it('spawns a kit thing by name where it is put, turned as asked, and moves it back on undo', () => {
		const { world, craft } = meadow();
		assert.equal(craft.spawn('Chest', 'Chest1', { point: [3.2, 4.5], facing: EAST, asked: {} }).ok, true);
		const chest = findObject(world, 'Chest1')!;
		assert.deepEqual([chest.transform.position.x, chest.transform.position.z], [3.2, 4.5]);
		assert.ok(Math.abs(chest.transform.yaw + Math.PI / 2) < 1e-9, 'faces east');
		const moved = craft.move('Chest1', { point: [6.5, 4.5] });
		assert.equal(chest.transform.position.x, 6.5);
		moved.undo!();
		assert.equal(chest.transform.position.x, 3.2);
	});

	it('puts a well in the map\'s plan, named so it is seen, and takes it out of the plan again', () => {
		const { world, craft } = meadow();
		const made = craft.spawn('Well', 'Well1', { point: [5.5, 5.5], asked: {} });
		syncFurniture(world);
		assert.ok(world.terrain.plan.props.some((spot) => spot.prop === 'well' && spot.name === 'Well1'));
		assert.ok(findObject(world, 'Well1'), 'named as asked');
		// Moved, it moves in the plan, the map drawing it there, by the same name.
		const moved = craft.move('Well1', { point: [8.5, 5.5] });
		syncFurniture(world);
		assert.deepEqual(world.terrain.plan.props.filter((spot) => spot.prop === 'well').map((spot) => [spot.x, spot.z]), [[8.5, 5.5]]);
		assert.equal(findObject(world, 'Well1')?.transform.position.x, 8.5);
		moved.undo!();
		syncFurniture(world);
		assert.equal(findObject(world, 'Well1')?.transform.position.x, 5.5);
		const gone = craft.remove('Well1');
		syncFurniture(world);
		assert.deepEqual([world.terrain.plan.props.some((spot) => spot.prop === 'well'), findObject(world, 'Well1')], [false, undefined]);
		gone.undo!();
		made.undo!();
		syncFurniture(world);
		assert.equal(world.terrain.plan.props.some((spot) => spot.prop === 'well'), false);
	});

	it('digs open ground where it asks, past the map\'s edge too, as a place by its name', () => {
		const { world, craft } = meadow();
		// The meadow is one chunk, 16 by 16: a wall along its north edge. This clears the wall and runs 4 cells past the west edge.
		const made = craft.dig({ id: 'Yard', width: 8, depth: 4, at: { point: [0, 1], asked: {} }, asked: {} });
		assert.equal(made.ok, true);
		assert.equal(world.terrain.tileAtWorld(-3.5, 0.5)?.def, 'grass', 'new ground past the edge');
		assert.equal(world.terrain.tileAtWorld(1.5, 0.5)?.def, 'grass', 'the wall cleared');
		assert.ok(findObject(world, 'Yard'), 'a place by its name');
		made.undo!();
		assert.equal(world.terrain.tileAtWorld(1.5, 0.5)?.def, 'wall');
		// Dug apart from the map, the wall between is opened as wide as it, and only there.
		const apart = craft.dig({ id: 'Field', width: 4, depth: 4, at: { point: [6, -6], asked: {} }, asked: {} });
		assert.deepEqual([3.5, 4.5, 7.5, 8.5].map((x) => world.terrain.tileAtWorld(x, 0.5)?.def), ['wall', 'grass', 'grass', 'wall']);
		assert.equal(world.terrain.tileAtWorld(5.5, 1.5)?.def, 'grass');
		assert.equal(world.terrain.tileAtWorld(12.5, -6)?.def, 'wall', 'past the edge, the land goes on as the edge was');
		apart.undo!();
		assert.equal(world.terrain.tileAtWorld(5.5, 0.5)?.def, 'wall');
		// Off the map's corner, the map grows to a rectangle again: no square left without ground.
		craft.dig({ id: 'Corner', width: 2, depth: 2, at: { point: [-8, -8], asked: {} }, asked: {} });
		assert.deepEqual(world.terrain.chunks.map((c) => `${c.origin.cx},${c.origin.cz}`).sort(), ['-1,-1', '-1,0', '0,-1', '0,0']);
	});

	it('turns the land past an edge, ground dug out there with it, and takes a dug place back to the land, its chunks with it', () => {
		const { world, craft } = meadow();
		const north = craft.getDials().beyond_north!;
		assert.equal(north.get(), 'meadow', 'the edge row is a wall: none of the lands, so a meadow');
		const field = craft.dig({ id: 'Field', width: 4, depth: 4, at: { point: [6, -6], asked: {} }, asked: {} });
		assert.equal(world.terrain.tileAtWorld(12.5, -6)?.def, 'wall', 'as the edge goes on');
		const sea = north.set('water');
		assert.deepEqual([world.terrain.tileAtWorld(12.5, -6)?.def, world.terrain.tileAtWorld(5.5, -6)?.def], ['water', 'grass'], 'the dug ground stays');
		const gone = craft.remove('Field');
		assert.deepEqual([gone.ok, world.terrain.chunks.length, findObject(world, 'Field')], [true, 1, undefined], 'back to the one chunk');
		gone.undo!();
		assert.equal(world.terrain.tileAtWorld(12.5, -6)?.def, 'water', 'dug again, past the edge as it is set now');
		sea.undo!();
		assert.equal(world.terrain.tileAtWorld(12.5, -6)?.def, 'wall');
		field.undo!();
	});

	it('spawns any of the kit: a tree drawn with its chunk, a lit brazier, every prop by name', () => {
		const { world, craft } = meadow();
		const chunk = world.terrain.chunks[0]!;
		const tree = craft.spawn('Tree', 'Oak1', { point: [4.3, 4.6], asked: {} });
		assert.ok(chunk.entities.some((ent) => ent.def === 'tree' && ent.name === 'Oak1') && findObject(world, 'Oak1'));
		assert.equal(world.terrain.sample(4.5, 4.5)?.blocked, true, 'its cell is blocked');
		tree.undo!();
		assert.equal(chunk.entities.some((ent) => ent.def === 'tree'), false);
		const fires = world.objects.length;
		craft.spawn('Brazier', 'Brazier1', { point: [6.5, 4.5], asked: {} });
		craft.spawn('FallenColumn', 'Column1', { point: [8.5, 4.5], asked: {} });
		syncFurniture(world);
		assert.ok(findObject(world, 'Brazier1') && findObject(world, 'Column1'), 'named as asked');
		assert.ok(world.objects.length >= fires + 3, 'the brazier lit');
	});

	it('lays ground in a shape: round and oval are the ellipse of their size, a ring its rim', () => {
		const { world, craft } = meadow();
		/** The rows of the sand `params` lay, taken up again. */
		const drawn = (params:Record<string, StepArg>, asked = {}):string[] => {
			const made = craft.spawn('Sand', 'Sand1', { point: [7.5, 4.5], asked }, 0, params);
			const rows = Array.from({ length: 16 }, (row, z) => Array.from({ length: 16 }, (cell, x) => (world.terrain.tileAtWorld(x + 0.5, z + 0.5)?.def === 'sand' ? 'o' : ' ')).join('').trim());
			made.undo!();
			assert.equal(world.terrain.chunks.flatMap((c) => c.tiles).some((tile) => tile.def === 'sand'), false, 'taken up whole');
			return rows.filter(Boolean);
		};
		const disc = ['ooo', 'ooooo', 'ooooo', 'ooooo', 'ooo'];
		assert.deepEqual(drawn({ shape: 'round', width: 5, depth: 5 }), disc);
		assert.deepEqual([drawn({ shape: 'round', radius: 2 }), drawn({ shape: 'round', radius: 2.5 }), drawn({ radius: 2 }), drawn({ shape: 'round', width: 5 }), drawn({ shape: 'round' }, { paces: 2 })], [disc, disc, disc, disc, disc]);
		assert.deepEqual([4, 4.5, 3.5].map((radius) => drawn({ shape: 'round', radius }).length), [9, 9, 7], 'half a pace ends within the last cell');
		assert.deepEqual(drawn({ shape: 'round', width: 5, depth: 5, radius: 4 }), disc, 'width and depth come first');
		const oval = drawn({ shape: 'oval', width: 9, depth: 5 });
		assert.deepEqual([oval, oval.length, oval[2]], [drawn({ shape: 'round', width: 9, depth: 5 }), 5, 'ooooooooo']);
		assert.deepEqual(drawn({ shape: 'ring', radius: 2 }), ['ooo', 'o   o', 'o   o', 'o   o', 'ooo']);
		assert.match(drawn({ shape: 'ring', radius: 4 })[4]!, /^oo {5}oo$/, 'a rim of two cells');
		assert.deepEqual([drawn({ width: 3, depth: 2 }), drawn({ width: 3, depth: 2 }, { paces: 4 })], [['ooo', 'ooo'], ['ooo', 'ooo']], 'else a rectangle');
	});

	it('builds of tiles: a pond, a wall with a gate in it, and a roofed house with its door where it faces', () => {
		const { world, craft } = meadow();
		const pond = craft.spawn('Pond', 'Pond1', { point: [4, 4], asked: {} }, 0, { width: 2, depth: 2 });
		assert.deepEqual([3.5, 4.5].map((x) => world.terrain.tileAtWorld(x, 3.5)?.def), ['water', 'water']);
		pond.undo!();
		assert.equal(world.terrain.tileAtWorld(3.5, 3.5)?.def, 'grass');
		craft.spawn('Wall', 'Wall1', { point: [4.5, 11.5], asked: { path: [[2.5, 11.5], [6.5, 11.5]] } });
		assert.deepEqual([2.5, 6.5, 7.5].map((x) => world.terrain.tileAtWorld(x, 11.5)?.def), ['wall', 'wall', 'grass']);
		craft.spawn('Gate', 'Gate1', { point: [4.5, 11.5], asked: {} });
		assert.ok(findObject(world, 'Gate1') && world.terrain.tileAtWorld(4.5, 11.5)?.def === 'floor', 'a way through the wall');
		const house = craft.spawn('House', 'Bakery', { point: [8, 4], facing: [0, 1], asked: {} }, 0, { width: 5, depth: 4 });
		assert.ok(findObject(world, 'BakeryDoor') && findObject(world, 'Bakery'), 'its door, and the house named after it');
		house.undo!();
		assert.equal(findObject(world, 'Bakery'), undefined);
	});

	it('takes back an item it put in a chest, and leaves the others when that one was taken out', () => {
		const { world, craft } = meadow();
		craft.spawn('Chest', 'Chest1', { point: [3.5, 4.5], asked: {} });
		const bag = findObject(world, 'Chest1')!.getComponent(Container)!;
		const [taken, kept] = ['Apple1', 'Apple2'].map((id) => craft.spawn('Apple', id, { point: [3.5, 4.5], asked: { in: 'Chest1' } }));
		bag.contents.shift();
		taken.undo!();
		assert.deepEqual(bag.contents.map((item) => item.id), ['Apple2']);
		kept.undo!();
		assert.deepEqual(bag.contents, []);
	});

	it('takes a thing away and puts it back whole on undo', () => {
		const { world, craft } = meadow();
		craft.spawn('Torch', 'Torch1', { point: [5.5, 5.5], asked: {} });
		const torch = findObject(world, 'Torch1')!;
		const gone = craft.remove('Torch1');
		assert.equal(findObject(world, 'Torch1'), undefined);
		gone.undo!();
		assert.equal(findObject(world, 'Torch1'), torch);
	});

	it('turns down a spot in the water, in a wall or off the map, and takes open ground', () => {
		const { craft } = meadow();
		const said = (point:number[]):string | undefined => {
			const refused = craft.settle({ point, asked: {} }, { verb: 'spawn', args: {}, seed: 0 });
			return refused === undefined ? undefined : showNamingText(refused);
		};
		assert.equal(said([4.5, 8.5]), 'that spot is in the water');
		assert.match(said([4.5, 0.5]) ?? '', /^that spot is in a wall or the woods: dig open ground there first, as dig\(Clearing/);
		assert.match(said([40, 40]) ?? '', /^that spot is off the map: dig open ground there first/);
		assert.equal(said([4.5, 4.5]), undefined);
	});

	it('gives the library a thing\'s collider as its shape, turned back from its yaw', () => {
		const { host, craft } = meadow();
		craft.spawn('Chest', 'Chest1', { point: [3.5, 4.5], facing: EAST, asked: {} });
		craft.spawn('Torch', 'Torch1', { point: [5.5, 5.5], asked: {} });
		const shapesOf = (id:string) => gameWorld(host).geometry!.getShapes!(findObject(host.world, id)!);
		const [box] = shapesOf('Chest1')!;
		assert.equal(box.type, 'box');
		assert.deepEqual(box.type === 'box' && box.extent.map((v) => Math.round(v * 100) / 100), [0.7, 0.48]);
		// Facing east, the world's north is on its left.
		assert.deepEqual(box.facing?.map((v) => Math.round(v) + 0), [-1, 0]);
		assert.deepEqual(shapesOf('Torch1'), [{ type: 'sphere', radius: 0.2 }]);
	});

	it('puts what lands on a thing on top of it, moving with it', () => {
		const { world, craft } = meadow();
		craft.spawn('Chest', 'Chest1', { point: [3.5, 4.5], asked: {} });
		craft.spawn('Apple', 'Apple1', { point: [3.5, 4.5], asked: {} });
		const [chest, apple] = [findObject(world, 'Chest1')!, findObject(world, 'Apple1')!];
		assert.equal(apple.parent, chest);
		assert.equal(apple.transform.position.y, chest.transform.position.y + 0.5);
		craft.move('Chest1', { point: [6.5, 4.5] });
		assert.equal(apple.transform.position.x, 6.5, 'the apple goes with the chest');
	});

	it('lets a gamemaster spawn a chest and an apple on it through the director', async () => {
		const { host, world, craft } = meadow();
		const director = new ArcDirector<CharacterCtx, GameObject>()
			.withVerbs((v) => v.addStock().addStockGamemaster())
			.withWorld(gameWorld(host))
			.withWorldbuilding(craft)
			.addGamemaster('Gamemaster', { vantage: 'Tower' });
		const run = (text:string):Promise<ArcResult> => director.gamemaster('Gamemaster')!.enact(parseArcText(text, director.verbs));
		const made = await run('spawn(Chest, from=Tower, as=Box)');
		assert.equal(made.status, 'failed', 'no Tower to put it by');
		const tower = new GameObject('Tower', 'Tower');
		tower.addComponent(Named, { id: 'Tower' });
		tower.transform.localPosition = { x: 4.5, y: 0, z: 4.5 };
		world.add(tower);
		// Numbered after its kind, though every kit chest is called Chest: a free number is never taken for one of them.
		assert.equal((await run('spawn(Chest, from=Tower)\nspawn(Chest, from=Tower, toward=east, distance=3)')).status, 'ok');
		assert.ok(findObject(world, 'Chest1') && findObject(world, 'Chest2') && findObject(world, 'Chest1') !== findObject(world, 'Chest2'));
		assert.equal((await run('spawn(Apple, on=Chest1)')).status, 'ok');
		assert.equal(findObject(world, 'Apple1')?.parent, findObject(world, 'Chest1'));
		const seen = director.getWorldbuilding()!.seen({} as CharacterCtx, 'Player', [{ id: 'Apple1', point: [0, 0], tags: [] }, { id: 'Chest1', point: [0, 0], tags: [] }]);
		assert.deepEqual([seen[0].attachedTo, seen[0].attachMode], ['Chest1', 'on'], 'sight sees it on the chest');
		// An item put in a chest goes into its pack.
		assert.equal((await run('spawn(Apple, in=Chest2)')).status, 'ok');
		assert.deepEqual(findObject(world, 'Chest2')?.getComponent(Container)?.contents.map((item) => item.name), ['Chest2Apple1']);
		const river = await run('spawn(Chest, from=Tower, toward=south, distance=4, as=Crate)');
		assert.deepEqual([river.status, showNamingText(river.reason ?? '')], ['failed', 'Chest: that spot is in the water']);
		// A place it digs is there to build in at once, in the same chain, past the map's edge too.
		for (const dig of ['dig(Yard, width=4, depth=4, from=Tower, toward=east, distance=3)', 'dig(FarYard, width=15, depth=10, from=Tower, toward=southeast, distance=20)']) {
			const made = await run(`${dig} && spawn(Torch, in=${/dig\((\w+)/.exec(dig)![1]})`);
			assert.equal(made.status, 'ok', `${dig}: ${showNamingText(made.reason ?? '')}`);
		}
		// A dig turned down stops what && ties to it, and says why.
		const refused = await run('dig(OffYard, width=20, depth=10, from=Tower, toward=southeast, toward_amount=1) && spawn(Torch, in=OffYard)');
		assert.deepEqual([refused.verb, showNamingText(refused.reason ?? '')], ['dig', 'toward_amount is a share of the way to a thing: it needs from= and a thing in toward=']);
		// Moved or copied off the map, it is told to dig there first, as a spawn is.
		for (const text of ['move(Chest1, from=Tower, toward=west, distance=30)', 'copy(Chest1, as=Twin, from=Tower, toward=west, distance=30)']) {
			assert.match(showNamingText((await run(text)).reason ?? ''), /^that spot is off the map: dig open ground there first/, text);
		}
	});
});

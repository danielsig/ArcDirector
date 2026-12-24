import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DemoWorld } from '../../engine/demo-world';
import { PlacePart } from 'arc-director';
import { minBy, range, uniq } from 'arc-director/utils';
import { GLEN_CHUNKS } from '../../scenes/glen/glen-map';
import { TOWN_CHUNKS } from '../../scenes/town/town-map';
import { decodeGlyphChunk } from '../../world/decode-glyph-chunk';
import { DRAPES, FLAME_CLEARANCE, OPEN_FLAMES, propKey } from '../props/dressing-plan';
import { findBuildings } from './buildings';
import { clearFurniture, FURNISHINGS, houseSpaces, isYard, refurnish, roomProps, type RoomSpace } from './furnishings';
import { allRoadCells } from './roads';

function glen():DemoWorld {
	const world = new DemoWorld();
	GLEN_CHUNKS.forEach((file) => world.terrain.register(decodeGlyphChunk(file).chunk));
	return world;
}

test('in the glen the bare Cottage is furnished inside and out, the hand-set Hut is left alone, and no bed stands outdoors or anything on a road', () => {
	const { terrain } = glen();
	assert.deepEqual(houseSpaces(terrain).map(({ name, role }) => `${name}:${role}`), ['Cottage:study', 'CottageYard:studyYard']);
	const props = roomProps(terrain);
	const cottage = findBuildings(terrain.chunks).find((b) => b.name === 'Cottage')!.inside;
	const isIndoors = (p:{ x:number; z:number }):boolean => p.x > cottage.minX && p.x < cottage.maxX && p.z > cottage.minZ && p.z < cottage.maxZ;
	for (const [kind, count] of [['bed', 1], ['table', 1], ['chair', 1], ['bookshelf', 3]] as const) {
		assert.equal(props.filter((p) => p.prop === kind).every(isIndoors) && props.filter((p) => p.prop === kind).length, count, kind);
	}
	const yard = props.filter((p) => !isIndoors(p));
	assert.ok(yard.some((p) => p.prop === 'bench') && yard.some((p) => p.prop === 'flowerbed'));
	assert.equal(yard.some((p) => p.prop === 'woodpile'), false, 'a second woodpile beside the map\'s own');
	const roads = allRoadCells(terrain);
	yard.forEach((p) => assert.ok(!roads.some((c) => Math.abs(c.x - p.x) < 0.5 && Math.abs(c.z - p.z) < 0.5), `${p.prop} on the road`));
});

test('a house is furnished anew as a whole, inside or outside, or cleared but for the kinds named, and put back', () => {
	const { terrain } = glen();
	const keys = ():string[] => roomProps(terrain).map(propKey).sort();
	const before = keys();
	const beds = before.filter((key) => key.startsWith('bed_'));
	const undoYard = refurnish(terrain, 'Cottage', 99, PlacePart.Outside)!;
	assert.notDeepEqual(keys(), before);
	assert.deepEqual(keys().filter((key) => key.startsWith('bed_')), beds, 'the room stands as it did');
	undoYard();
	assert.deepEqual(keys(), before);
	refurnish(terrain, 'Cottage', 5);
	assert.notDeepEqual(keys().filter((key) => key.startsWith('bed_')), beds, 'the room is laid out anew');
	const undoOnly = clearFurniture(terrain, 'Cottage', ['Bed'])!;
	const left = terrain.plan.props.filter((p) => p.prop !== 'curtains' && p.z < 8 && p.x > 22 && p.x < 28 && p.z > 3).map((p) => p.prop);
	assert.deepEqual(left.filter((prop) => ['bed', 'table', 'chair', 'trunk', 'bookshelf', 'lantern'].includes(prop)), ['bed']);
	undoOnly();
	assert.ok(roomProps(terrain).some((p) => p.prop === 'table'));
	assert.equal(clearFurniture(terrain, 'CottageYard') !== undefined && roomProps(terrain).every((p) => p.z < 7.6 && p.z > 3.4 && p.x > 22.4 && p.x < 27.6), true, 'the yard is not empty');
	assert.equal(refurnish(terrain, 'Mill', 1), undefined);
	assert.ok(FURNISHINGS.yard.every((group) => group.pieces.every((piece) => piece.kind !== 'bed')));
});

test('a house\'s yard is furnished for what its door says the house is for: weapon racks by the smithy, wheelbarrows by workshops and farms', () => {
	const { terrain } = new DemoWorld();
	TOWN_CHUNKS.forEach((file) => terrain.register(decodeGlyphChunk(file).chunk));
	const yards = houseSpaces(terrain).filter(({ role }) => isYard(role));
	assert.deepEqual(yards.filter(({ house }) => ['Smithy', 'StagTavern', 'RiverHouse', 'Farmstead'].includes(house)).map(({ house, role }) => `${house}:${role}`).sort(), [
		'Farmstead:farmYard', 'RiverHouse:shopYard', 'Smithy:smithyYard', 'StagTavern:tavernYard',
	]);
	const props = roomProps(terrain);
	// What stands against a wall stands at its yard cell's edge.
	const yardOf = (p:{ x:number; z:number }):RoomSpace | undefined => minBy(yards, ({ space }) => Math.min(...space.cells.map(([x, z]) => Math.hypot(x + 0.5 - p.x, z + 0.5 - p.z))));
	const rolesWith = (prop:string):string[] => uniq(props.filter((p) => p.prop === prop).map((p) => yardOf(p)?.role).filter((role) => role !== undefined)).sort();
	assert.deepEqual(rolesWith('weaponRack'), ['smithyYard']);
	assert.ok(rolesWith('wheelbarrow').every((role) => role === 'workshopYard' || role === 'farmYard'), rolesWith('wheelbarrow').join());
});

test('a house of one room is furnished for what it is for, else with stairs up when it has floors over it, and a cottage as a home', () => {
	const { terrain } = new DemoWorld();
	TOWN_CHUNKS.forEach((file) => terrain.register(decodeGlyphChunk(file).chunk));
	const rooms = houseSpaces(terrain).filter(({ role }) => !isYard(role));
	const roleOf = (house:string):string | undefined => rooms.find((room) => room.house === house)?.role;
	assert.deepEqual(['StagTavern', 'GuildHouse', 'HerbCottage'].map(roleOf), ['tavern', 'townhouse', 'home']);
	const props = roomProps(terrain);
	const inRoom = (house:string, prop:string):number => {
		const inside = findBuildings(terrain.chunks).find((b) => b.name === house)!.inside;
		return props.filter((p) => p.prop === prop && p.x > inside.minX && p.x < inside.maxX && p.z > inside.minZ && p.z < inside.maxZ).length;
	};
	for (const prop of ['stairs', 'stool', 'bench', 'hangingLantern', 'tankards']) {
		assert.ok(inRoom('StagTavern', prop) > 0, `the tavern has no ${prop}`);
	}
	assert.equal(inRoom('StagTavern', 'bed'), 0, 'the tavern sleeps no one on its ground floor');
	assert.equal(inRoom('GuildHouse', 'stairs'), 1);
	assert.equal(inRoom('HerbCottage', 'stairs'), 0);
});

test('however its rooms are furnished, no open flame stands or hangs under a drape or near one', () => {
	const { terrain } = new DemoWorld();
	TOWN_CHUNKS.forEach((file) => terrain.register(decodeGlyphChunk(file).chunk));
	const houses = uniq(houseSpaces(terrain).map(({ house }) => house));
	// As the map has them, then laid out anew by other seeds.
	for (const seed of [0, 1, 2, 3, 4, 5, 6]) {
		if (seed > 0) {
			terrain.batch(() => houses.forEach((house, i) => refurnish(terrain, house, seed * 100 + i, PlacePart.Inside)));
		}
		const { props } = terrain.plan;
		const drapes = props.filter((p) => DRAPES[p.prop] !== undefined);
		const flames = props.filter((p) => OPEN_FLAMES.has(p.prop));
		assert.ok(drapes.length > 0 && flames.length > 0, `seed ${seed}: no drapes or no flames`);
		// The cloth's width as points along its rod, each the clearance round.
		const cloth = drapes.flatMap((p) => range(11).map((k) => {
			const along = (k / 10 - 0.5) * DRAPES[p.prop]!;
			return { x: p.x + along * Math.cos(p.yaw), z: p.z - along * Math.sin(p.yaw) };
		}));
		for (const flame of flames) {
			assert.ok(cloth.every((c) => Math.hypot(c.x - flame.x, c.z - flame.z) >= FLAME_CLEARANCE), `seed ${seed}: ${flame.prop} at ${flame.x.toFixed(2)}, ${flame.z.toFixed(2)} by a drape`);
		}
	}
});

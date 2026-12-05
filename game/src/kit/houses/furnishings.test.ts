import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DemoWorld } from '../../engine/demo-world';
import { GLEN_CHUNKS } from '../../scenes/glen/glen-map';
import { decodeGlyphChunk } from '../../world/decode-glyph-chunk';
import { propKey } from '../props/dressing-plan';
import { findBuildings } from './buildings';
import { clearFurniture, FURNISHINGS, houseSpaces, refurnish, roomProps } from './furnishings';
import { allRoadCells } from './roads';

function glen():DemoWorld {
	const world = new DemoWorld();
	GLEN_CHUNKS.forEach((file) => world.terrain.register(decodeGlyphChunk(file).chunk));
	return world;
}

test('in the glen the bare Cottage is furnished inside and out, the hand-set Hut is left alone, and no bed stands outdoors or anything on a road', () => {
	const { terrain } = glen();
	assert.deepEqual(houseSpaces(terrain).map(({ name, role }) => `${name}:${role}`), ['Cottage:home', 'CottageYard:yard']);
	const props = roomProps(terrain);
	const cottage = findBuildings(terrain.chunks).find((b) => b.name === 'Cottage')!.inside;
	const isIndoors = (p:{ x:number; z:number }):boolean => p.x > cottage.minX && p.x < cottage.maxX && p.z > cottage.minZ && p.z < cottage.maxZ;
	for (const kind of ['bed', 'table', 'chair', 'bookshelf', 'trunk'] as const) {
		assert.equal(props.filter((p) => p.prop === kind).every(isIndoors) && props.filter((p) => p.prop === kind).length, 1, kind);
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
	const undoYard = refurnish(terrain, 'Cottage', 99, 'outside')!;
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

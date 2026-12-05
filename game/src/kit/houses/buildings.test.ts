import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GLEN_CHUNKS } from '../../scenes/glen/glen-map';
import { GLEN_LEGEND } from '../../scenes/glen/glen-legend';
import { decodeGlyphChunk, splitGlyphMap } from '../../world/decode-glyph-chunk';
import { findBuildings, splitRects } from './buildings';

/** An L of two wings that open into each other, its door in the inner corner's east wall. */
const L_HOUSE = [
	'................',
	'................',
	'..%%%%%%%%%%....',
	'..%,,,,,,,,%....',
	'..%,,,,,,,,%....',
	'..%,,,,,,,,%....',
	'..%,,,,%%%%%....',
	'..%,,,%.........',
	'..%,,,%.........',
	'..%,,,d.........',
	'..%,,,%.........',
	'..%%%%%.........',
	'................',
	'................',
	'................',
	'................',
];

test('rectangles cover a shape once each, the largest first', () => {
	const rows = ['##..', '####', '##..'];
	const rects = splitRects((x, z) => rows[z]?.[x] === '#', [0, 0, 3, 2]);
	assert.deepEqual(rects, [[0, 0, 1, 2], [2, 1, 3, 1]]);
});

test('an L-shaped house has a wing over each arm, up to the wall lines, and its door faces out of its own wall', () => {
	const [house] = findBuildings(splitGlyphMap('l', GLEN_LEGEND, L_HOUSE).map((file) => decodeGlyphChunk(file).chunk));
	assert.deepEqual(house!.wings, [{ minX: 2.5, maxX: 11.5, minZ: 2.5, maxZ: 6.5 }, { minX: 2.5, maxX: 6.5, minZ: 6.5, maxZ: 11.5 }]);
	assert.deepEqual([house!.out.dx, house!.out.dz], [1, 0]);
});

test('the glen\'s houses are a wing each, the whole of their walls, the Cottage facing south and the Hut north', () => {
	const houses = findBuildings(GLEN_CHUNKS.map((file) => decodeGlyphChunk(file).chunk));
	assert.deepEqual(houses.map((b) => [b.name, b.wings, b.out.dz]), [['Cottage', [houses[0]!.walls], 1], ['Hut', [houses[1]!.walls], -1]]);
});

test('a house its own walls close is found to its wall line beside stone, and one open to the stone reaches it', () => {
	const map = (top:string):string[] => ['################', top, '..%,,,,,,%......', '..%,,,,,,%......', '..%%%%d%%%......', ...Array<string>(11).fill('................')];
	const wallsOf = (top:string) => findBuildings(splitGlyphMap('s', GLEN_LEGEND, map(top)).map((file) => decodeGlyphChunk(file).chunk))[0]?.walls;
	assert.deepEqual(wallsOf('..%%%%%%%%......'), { minX: 2.5, maxX: 9.5, minZ: 1.5, maxZ: 4.5 });
	assert.deepEqual(wallsOf('..%,,,,,,%......'), { minX: 2.5, maxX: 9.5, minZ: 1, maxZ: 4.5 });
});

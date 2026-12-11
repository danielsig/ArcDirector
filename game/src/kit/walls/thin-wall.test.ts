import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DemoWorld } from '../../engine/demo-world';
import { decodeGlyphChunk } from '../../world/decode-glyph-chunk';
import { wallFloors } from './thin-wall';

/** A stone wall run with a tower's stair beside it, climbing along the wall to the tower's top. */
const STAIR_BY_WALL = [
	'................',
	'......TTT.......',
	'......TTT.......',
	'.....#TTT.......',
	'.....#4.........',
	'.....#3.........',
	'.....#2.........',
	'.....#1.........',
	'.....#..........',
	'................',
	'................',
	'................',
	'................',
	'................',
	'................',
	'................',
];

/** `rows` turned a quarter clockwise. */
const turn = (rows:string[]):string[] => rows.map((row, z) => [...row].map((none, x) => rows[rows.length - 1 - x]![z]).join(''));

describe('wallFloors', () => {
	it('lays the ground a stair rises from beside a thin wall, the stair turned every way', () => {
		let rows = STAIR_BY_WALL;
		for (let k = 0; k < 4; k++, rows = turn(rows)) {
			const { terrain } = new DemoWorld();
			terrain.register(decodeGlyphChunk({
				id: `turned${k}`,
				origin: { cx: 0, cz: 0 },
				legend: {
					'.': { def: 'grass', height: 0 },
					'#': { def: 'wood_wall', height: 0, wall: { look: 'stone' } },
					'T': { def: 'floor', height: 4 },
					'1': { def: 'stairs', height: 1 },
					'2': { def: 'stairs', height: 2 },
					'3': { def: 'stairs', height: 3 },
					'4': { def: 'stairs', height: 4 },
				},
				tiles: rows,
			}).chunk);
			rows.forEach((row, tz) => [...row].forEach((glyph, tx) => {
				if (glyph !== '#') {
					return;
				}
				const quarters = wallFloors(terrain, { tx, tz });
				assert.equal(quarters.length, 4, `turn ${k}: every quarter of the wall at ${tx}, ${tz} has floor`);
				assert.ok(quarters.every((q) => !q.tile.climb), `turn ${k}: no quarter of the wall at ${tx}, ${tz} is a stair`);
			}));
		}
	});
});

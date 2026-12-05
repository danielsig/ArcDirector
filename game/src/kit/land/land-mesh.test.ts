import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CLIFFTOP } from '../../director/land-kinds';
import { TILE_HEIGHT } from '../../world/constants';
import { tileOf } from '../../world/decode-glyph-chunk';
import type { Tile } from '../../world/demo-chunk';
import { GRASS_Y } from '../../world/terrain-kinds';
import { landFace } from './land-mesh';

const land = (height:number):Tile => ({ ...CLIFFTOP, height });
const grass = tileOf({ def: 'grass', height: 0 });

describe('landFace', () => {
	it('faces land down to a lower neighbor, and to a stair beside it down to its lowest step', () => {
		assert.deepEqual(landFace(land(1), grass), { y: GRASS_Y });
		const stair:Tile = { ...tileOf({ def: 'stairs', height: 2 }), climb: { rise: TILE_HEIGHT } };
		assert.deepEqual(landFace(land(2), stair), { y: TILE_HEIGHT, isBehindStair: true }, 'a stair as high as the land beside it');
		assert.equal(landFace(land(1), stair), undefined, 'the stair is solid from the ground line');
	});

	it('faces land sunk below a neighbor up to it, and none between land of one height', () => {
		assert.deepEqual(landFace(land(-1), grass), { y: GRASS_Y });
		assert.equal(landFace(land(1), land(1)), undefined);
		assert.equal(landFace(land(1), land(2)), undefined, 'the higher land faces itself');
	});
});

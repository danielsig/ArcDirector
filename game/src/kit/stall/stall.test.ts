import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SCENES } from '../../scenes/scene-registry';
import type { Scene } from '../../scenes/scene';
import type { EntityLegend } from '../../world/decode-glyph-chunk';
import { isStallDef, stallAwning } from './stall';
import { awningScheme, buntingScheme } from './stall-cloth';

/** Every stall a scene's maps draw, by its glyph: its legend. */
function sceneStalls(scene:Scene):Map<string, EntityLegend> {
	const stalls = new Map<string, EntityLegend>();
	for (const chunk of scene.chunks) {
		for (const [glyph, spec] of Object.entries(chunk.legend)) {
			if ('kind' in spec && isStallDef(spec.def) && chunk.tiles.some((row) => row.includes(glyph))) {
				stalls.set(glyph, spec);
			}
		}
	}
	return stalls;
}

describe('stall', () => {
	for (const scene of Object.values(SCENES)) {
		it(`gives no two stalls of the ${scene.id} scene awnings of the same colors`, () => {
			const schemes = [...sceneStalls(scene).values()].map((legend) => awningScheme(stallAwning(legend)));
			assert.deepEqual(schemes, [...new Set(schemes)]);
		});

		it(`gives no two stalls of the ${scene.id} scene bunting of the same colors`, () => {
			const schemes = [...sceneStalls(scene).values()].map((legend) => buntingScheme(stallAwning(legend)));
			assert.deepEqual(schemes, [...new Set(schemes)]);
		});
	}

	it('hangs a banner down the counter of at least two stalls in the town', () => {
		const stalls = [...sceneStalls(SCENES.town!).values()];
		assert.ok(stalls.filter((legend) => legend.banner).length >= 2);
	});
});

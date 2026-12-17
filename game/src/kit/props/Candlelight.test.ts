import { GameObject } from '@arc-director/kindling';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Light } from '../../engine/components';
import { DemoWorld } from '../../engine/demo-world';
import { TOWN_CHUNKS } from '../../scenes/town/town-map';
import { decodeGlyphChunk } from '../../world/decode-glyph-chunk';
import { isNearLight, isRoomLight } from '../torches/torch';
import { Candlelight } from './Candlelight';
import { syncCandlelight } from './dressing-colliders';
import { PROP_LIGHT } from './prop-meshes';

/** The town's map, its dressing planned and its candlelight placed. */
function town():DemoWorld {
	const world = new DemoWorld();
	TOWN_CHUNKS.forEach((file) => world.terrain.register(decodeGlyphChunk(file).chunk));
	syncCandlelight(world);
	return world;
}

describe('Candlelight', () => {
	it('gives each lit candle and lantern a light at its flame, as far as its row says and casting no shadow', () => {
		const world = town();
		const lit = world.terrain.plan.props.filter((spot) => PROP_LIGHT[spot.prop]);
		const lights = world.objects.filter((go) => go.getComponent(Candlelight));
		assert.ok(lit.some((spot) => spot.prop === 'candles'), 'the town has candles');
		assert.equal(lights.length, lit.length);
		const candles = lit.find((spot) => spot.prop === 'candles')!;
		const light = lights.find((go) => go.transform.position.x === candles.x && go.transform.position.z === candles.z)!.getComponent(Light)!;
		assert.deepEqual([light.range, light.castShadow, light.gameObject.transform.position.y], [PROP_LIGHT.candles!.range, false, candles.y + PROP_LIGHT.candles!.y]);
	});

	it('lights no room, nor keeps a torch beside it from lighting its own', () => {
		const world = town();
		const go = world.objects.find((o) => o.getComponent(Candlelight))!;
		assert.equal(isRoomLight(go, go.getComponent(Light)!), false);
		const torch = new GameObject('torch', 'Torch');
		Object.assign(torch.transform.position, go.transform.position);
		world.add(torch);
		assert.equal(isNearLight(torch, 11), false);
	});

	it('places each light once however often the dressing follows the plan', () => {
		const world = town();
		const count = world.objects.length;
		syncCandlelight(world);
		assert.equal(world.objects.length, count);
	});
});

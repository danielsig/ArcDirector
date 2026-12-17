import { BoxCollider } from '@arc-director/kindling';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { range } from 'arc-director/utils';
import { DemoWorld } from '../../engine/demo-world';
import { decodeGlyphChunk } from '../../world/decode-glyph-chunk';
import { archBridge } from './arch-bridge';

/** An arch bridge over a river, its cells running along X (`alongX`) or along Z, and its railings' colliders. */
function railings(alongX:boolean):BoxCollider[] {
	const world = new DemoWorld();
	const cell = (x:number, z:number):string => {
		const [across, along] = alongX ? [z, x] : [x, z];
		return across >= 7 && across <= 8 ? (along >= 4 && along <= 11 ? '=' : '~') : '.';
	};
	const rows = range(16).map((z) => range(16).map((x) => cell(x, z)).join(''));
	const legend = {
		'.': { def: 'grass' as const, height: 0 },
		'~': { def: 'water' as const, height: 0, blocked: true },
		'=': { kind: 'entity' as const, def: 'arch_bridge', over: '~' },
	};
	const { chunk } = decodeGlyphChunk({ id: 'river', origin: { cx: 0, cz: 0 }, legend, tiles: rows });
	world.terrain.register(chunk);
	archBridge.spawn(world, chunk, chunk.entities.filter((ent) => ent.def === 'arch_bridge'));
	return world.objects.filter((go) => go.name === 'Railing').map((go) => go.getComponent(BoxCollider)!);
}

describe('arch bridge', () => {
	for (const alongX of [true, false]) {
		it(`stands its railings along the bridge either side of the deck, which stays open, when it runs along ${alongX ? 'X' : 'Z'}`, () => {
			const rails = railings(alongX);
			assert.ok(rails.length > 0);
			for (const rail of rails) {
				const { x, z } = rail.gameObject.transform.position;
				const [lengthwise, across] = alongX ? [rail.size.x, rail.size.z] : [rail.size.z, rail.size.x];
				assert.ok(lengthwise > across, `a railing at ${x}, ${z} stands across the bridge`);
				// The deck's middle line, beside this railing.
				const [mx, mz] = alongX ? [x, 8] : [8, z];
				assert.equal(rail.contains(mx, mz), false, `a railing at ${x}, ${z} blocks the deck`);
			}
		});
	}
});

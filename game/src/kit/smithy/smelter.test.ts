import assert from 'node:assert/strict';
import { test } from 'node:test';
import { range } from 'arc-director/utils';
import { Light } from '../../engine/components';
import { DemoWorld } from '../../engine/demo-world';
import { decodeGlyphChunk } from '../../world/decode-glyph-chunk';

test('a smelter shines its fire out of its mouth and down, with no flames over it', () => {
	const world = new DemoWorld();
	const rows = range(16).map((z) => (z === 4 ? '....s...........' : '.'.repeat(16)));
	const legend = {
		'.': { def: 'grass' as const, height: 0 },
		's': { kind: 'entity' as const, def: 'smelter', over: '.', yaw: 0 },
	};
	const { chunk } = decodeGlyphChunk({ id: 'forge', origin: { cx: 0, cz: 0 }, legend, tiles: rows, names: { s: 'Smelter' } });
	world.terrain.register(chunk);
	world.terrain.load(chunk);
	const lights = world.objects.flatMap((go) => go.getComponent(Light) ?? []);
	assert.deepEqual(lights.map((light) => light.kind), ['spot']);
	// The mouth faces the smelter's +Z.
	const shines = lights[0]!.gameObject.transform.forward;
	assert.ok(shines.z > 0.8 && shines.y < 0, JSON.stringify(shines));
});

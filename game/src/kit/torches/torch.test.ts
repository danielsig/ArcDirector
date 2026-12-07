import { GameObject } from '@arc-director/kindling';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Light } from '../../engine/components';
import { DemoWorld } from '../../engine/demo-world';
import { Torch } from './torch';

test('two torches side by side make one light, and a torch farther off lights its own', () => {
	const world = new DemoWorld();
	const torches = [0, 1, 8].map((x, i) => {
		const go = new GameObject(`Torch${i}`, `Torch${i}`);
		go.transform.position.x = x;
		go.addComponent(Torch);
		world.add(go);
		return go;
	});
	assert.deepEqual(torches.map((go) => !!go.getComponent(Light)), [true, false, true]);
	assert.equal(torches[1]!.getComponent(Torch)!.lit, true, 'the second still burns, lit by the first');
});

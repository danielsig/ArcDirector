import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AudioSource, GameObject, type SfxPatch } from '@arc-director/kindling';
import { playFireSound } from './fire-sound';

/** A source looping the fire sound of flames `size` m across. */
function fireOf(size:number):AudioSource {
	const source = new GameObject('fire').addComponent(AudioSource);
	playFireSound(source, size);
	return source;
}

describe('playFireSound', () => {
	it('makes a hearth louder and heard farther than a torch', () => {
		const hearth = fireOf(1.2);
		const torch = fireOf(0.3);
		assert.ok(hearth.gain > torch.gain);
		assert.ok(hearth.hear > torch.hear);
	});

	it('pops and hisses a small fire less often than a big one, each now and then', () => {
		const everyOf = (size:number):number[] => ((fireOf(size).loop as SfxPatch).sporadic ?? []).map((one) => one.every);
		const big = everyOf(1.2);
		const small = everyOf(0.3);
		assert.equal(big.length, small.length);
		big.forEach((every, i) => assert.ok(small[i]! >= every, `one-shot ${i}: ${small[i]} s against ${every} s`));
		assert.ok(big.every((every) => every > 1), 'never one-shots by the second');
	});

	it('gives fires of one size one patch', () => {
		assert.equal(fireOf(1.1).loop, fireOf(1.1).loop);
	});
});

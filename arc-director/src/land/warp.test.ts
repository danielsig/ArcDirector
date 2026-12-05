import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { warpAt } from './warp.js';

describe('warpAt', () => {
	it('bends by whole paces, never more than the warp, and not at all at 0', () => {
		const bends = new Set<string>();
		for (let x = -40; x < 40; x += 3) {
			for (let y = -40; y < 40; y += 3) {
				const bend = warpAt(1, 16, 4, [x, y]);
				assert.ok(bend.every((v) => Number.isInteger(v) && Math.abs(v) <= 4), bend.join());
				bends.add(bend.join());
				assert.deepEqual(warpAt(1, 16, 0, [x, y]), [0, 0]);
			}
		}
		assert.ok(bends.size > 10);
	});
});

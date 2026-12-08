import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { clamp, round } from './numbers.js';

describe('numbers', () => {
	it('keeps a number within its bounds', () => {
		assert.equal(clamp(5, 0, 3), 3);
		assert.equal(clamp(-1, 0, 3), 0);
		assert.equal(clamp(2, 0, 3), 2);
	});

	it('rounds to places after the point, or to tens and up', () => {
		assert.equal(round(2.346, 2), 2.35);
		assert.equal(round(2.5), 3);
		assert.equal(round(1234, -2), 1200);
	});
});

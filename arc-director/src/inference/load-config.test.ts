import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { contextPerSlot, withoutUnsupported, type HttpLoadConfig } from './load-config.js';

describe('load-config', () => {
	it('keeps only what the model supports', () => {
		const load:HttpLoadConfig = { contextLength: 65536, parallel: 2, numExperts: 4, evalBatchSize: 256 };
		const row = { id: 'gemma', maxContextLength: 32768, format: 'gguf' };
		assert.deepEqual(withoutUnsupported(load, undefined), load, 'not known: all of it');
		assert.deepEqual(withoutUnsupported(load, { ...row, isMixtureOfExperts: true }), { ...load, contextLength: 32768 });
		assert.equal(withoutUnsupported(load, row).numExperts, undefined);
		assert.deepEqual(withoutUnsupported(load, { ...row, format: 'mlx', isMixtureOfExperts: true }), { contextLength: 32768, parallel: 2 });
	});

	it('gives each slot an even share of the context', () => {
		assert.equal(contextPerSlot(8192, 4), 2048);
		assert.equal(contextPerSlot(8192, undefined), 8192);
	});
});

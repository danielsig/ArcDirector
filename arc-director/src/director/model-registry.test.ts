import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { InferenceProvider } from '../inference/provider.js';
import { ModelProvider } from './ModelProvider.js';
import { ModelRegistry } from './model-registry.js';

describe('ModelRegistry', () => {
	it('decides with two roles on one model of one slot, the second answering on the slot the decision holds', async () => {
		let calls = 0;
		const transport = { chat: async () => {
			calls += 1;
			return { content: 'nowhere', promptTokens: 1 };
		} } as unknown as InferenceProvider;
		const one = { id: 'm', maxParallel: 1, batchWait: 0 };
		const registry = new ModelRegistry(() => undefined);
		registry.addProvider(new ModelProvider('fake', transport).configure({ models: { a: one, b: one } }));
		await registry.start();
		const hung = new Promise<'hung'>((resolve) => setTimeout(() => resolve('hung'), 2000).unref());
		const answer = await Promise.race([registry.decide('a', 't', 'b', (ask) => ask('state', 'goal', { x: 'go X', y: 'go Y' })), hung]);
		assert.notEqual(answer, 'hung');
		assert.ok(calls >= 2, 'the chat role was asked after the System One named no choice');
	});
});

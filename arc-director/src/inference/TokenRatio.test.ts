import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { IMAGE_TOKENS, TokenRatio } from './TokenRatio.js';

describe('TokenRatio', () => {
	it('holds four characters a token until a reply has counted a prompt', () => {
		const ratio = new TokenRatio();
		assert.equal(ratio.charsPerToken, 4);
		assert.equal(ratio.of('x'.repeat(398)), 100, 'a string of 400 characters of JSON text');
		ratio.learn('x', undefined);
		assert.equal(ratio.charsPerToken, 4, 'a reply without a count teaches nothing');
	});

	it('moves toward the characters a token really holds, and settles there', () => {
		const ratio = new TokenRatio();
		const prompt = 'x'.repeat(1998);
		ratio.learn(prompt, 1000);
		const first = ratio.charsPerToken;
		assert.ok(first < 4 && first > 2);
		for (let i = 0; i < 100; i++) {
			ratio.learn(prompt, 1000);
		}
		assert.ok(Math.abs(ratio.charsPerToken - 2) < 0.05);
		assert.equal(ratio.of(prompt), 1000);
	});

	it('makes the ratio of one counted prompt alone, without the start', () => {
		const prompt = 'x'.repeat(998);
		assert.equal(TokenRatio.counted(prompt, 250)!.charsPerToken, 4);
		assert.equal(TokenRatio.counted(prompt, 500)!.charsPerToken, 2);
		assert.equal(TokenRatio.counted(prompt, undefined), undefined);
	});

	it('leaves pictures out of the ratio and counts each as its own tokens', () => {
		const ratio = new TokenRatio();
		const picture = { type: 'image_url', image_url: { url: `data:image/png;base64,${'A'.repeat(100000)}` } };
		const prompt = [{ type: 'text', text: 'x'.repeat(400) }, picture];
		const text = ratio.of(prompt) - IMAGE_TOKENS;
		assert.ok(text > 100 && text < 120, 'the picture adds its own count, not its bytes');
		for (let i = 0; i < 100; i++) {
			ratio.learn(prompt, 4 * IMAGE_TOKENS);
		}
		assert.ok(Math.abs(ratio.of(prompt) - 4 * IMAGE_TOKENS) < 10, 'its tokens are taken off the count before the ratio');
		ratio.learn(picture, IMAGE_TOKENS - 1);
		assert.ok(ratio.charsPerToken > 0, 'a count that holds only pictures teaches nothing');
	});
});

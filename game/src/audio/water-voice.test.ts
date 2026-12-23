import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { waterVoice, type WaterVoice } from './water-voice';

/** All of `voice`, every voice together. */
function loudness(voice:WaterVoice):number {
	return voice.ripple + voice.rush + voice.waves;
}

/** `voice` to three places, as its doc comment's table gives it. */
function rounded(voice:WaterVoice):WaterVoice {
	const r = (n:number):number => Math.round(n * 1000) / 1000;
	return { ripple: r(voice.ripple), rush: r(voice.rush), waves: r(voice.waves) };
}

describe('waterVoice', () => {
	it('gives one still tile inside the map no sound at all', () => {
		assert.deepEqual(waterVoice(1, 0), { ripple: 0, rush: 0, waves: 0 });
	});

	it('sounds water as its table says', () => {
		assert.deepEqual(rounded(waterVoice(400, 0)), { ripple: 0.073, rush: 0, waves: 0 });
		assert.deepEqual(rounded(waterVoice(2500, 0)), { ripple: 0.296, rush: 0, waves: 0.037 });
		assert.deepEqual(rounded(waterVoice(30, 1)), { ripple: 0.223, rush: 0.396, waves: 0.05 });
		assert.deepEqual(rounded(waterVoice(Infinity, 1)), { ripple: 0, rush: 0.889, waves: 0.111 });
		assert.deepEqual(rounded(waterVoice(Infinity, 0)), { ripple: 0, rush: 0, waves: 1 });
	});

	it('ripples a 20 by 20 pond very quietly, with almost no noise', () => {
		const pond = waterVoice(400, 0);
		assert.ok(loudness(pond) < 0.1);
		assert.ok(pond.ripple > 0.99 * loudness(pond));
	});

	it('makes a river mostly rush and louder than a pond', () => {
		const river = waterVoice(Infinity, 1);
		assert.ok(river.rush > 0.8 * loudness(river));
		assert.ok(loudness(river) > 5 * loudness(waterVoice(400, 0)));
	});

	it('grows louder with size and with flow', () => {
		const sizes = [1, 2, 4, 10, 100, 400, 2500, 1e5, Infinity];
		const flows = [0, 0.1, 0.5, 1, 1.5, 4];
		for (const flow of flows) {
			sizes.slice(1).forEach((size, i) => assert.ok(loudness(waterVoice(size, flow)) >= loudness(waterVoice(sizes[i]!, flow)), `size ${size}, flow ${flow}`));
		}
		for (const size of sizes) {
			flows.slice(1).forEach((flow, i) => assert.ok(loudness(waterVoice(size, flow)) >= loudness(waterVoice(size, flows[i]!)), `size ${size}, flow ${flow}`));
		}
	});

	it('never jumps: a small step in size or flow is a small step in every voice', () => {
		const step = (a:WaterVoice, b:WaterVoice):number => Math.max(Math.abs(a.ripple - b.ripple), Math.abs(a.rush - b.rush), Math.abs(a.waves - b.waves));
		for (const flow of [0, 0.3, 1]) {
			for (let size = 1; size < 20000; size += 7) {
				assert.ok(step(waterVoice(size, flow), waterVoice(size + 7, flow)) < 0.002, `size ${size}, flow ${flow}`);
			}
		}
		for (const size of [1, 400, Infinity]) {
			for (let flow = 0; flow < 4; flow += 0.01) {
				assert.ok(step(waterVoice(size, flow), waterVoice(size, flow + 0.01)) < 0.05, `size ${size}, flow ${flow}`);
			}
		}
	});
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fromWav, secondsOf, toWav } from './speech-audio.js';
import { range } from '../utils/collections.js';

describe('speech audio', () => {
	it('reads back the samples it wrote as a WAV, to 16-bit precision', () => {
		const samples = Float32Array.from(range(1600), (i) => Math.sin(i / 10) * 0.8);
		const read = fromWav(toWav({ samples, sampleRate: 16000 }));
		assert.equal(read.sampleRate, 16000);
		assert.equal(read.samples.length, samples.length);
		assert.ok(read.samples.every((value, i) => Math.abs(value - samples[i]) < 1e-4));
	});

	it('resamples a clip to 16 kHz, keeping its length in seconds', () => {
		const clip = { samples: new Float32Array(24000), sampleRate: 24000 };
		const read = fromWav(toWav(clip));
		assert.equal(read.sampleRate, 16000);
		assert.equal(secondsOf(read), secondsOf(clip));
	});
});

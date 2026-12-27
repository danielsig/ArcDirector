import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fromWav, secondsOf, speechOf, toWav } from './speech-audio.js';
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

	it('filters out sound too high for 16 kHz as it lowers the rate, and keeps speech', () => {
		const loudness = (hz:number):number => {
			const samples = Float32Array.from(range(48000), (i) => Math.sin(2 * Math.PI * hz * i / 48000) * 0.5);
			const read = fromWav(toWav({ samples, sampleRate: 48000 })).samples.subarray(800, -800);
			return Math.sqrt(read.reduce((total, value) => total + value * value, 0) / read.length);
		};
		assert.ok(loudness(15000) < 0.01);
		assert.ok(Math.abs(loudness(1000) - 0.5 / Math.SQRT2) < 0.01);
	});

	it('keeps quiet speech after a key click far louder than the voice', () => {
		const rate = 16000;
		const voice = (i:number):number => (i >= 8000 && i < 24000 ? Math.sin(i / 7) * 0.05 : 0);
		const click = (i:number):number => (i >= 1600 && i < 1760 ? 0.9 : 0);
		const found = speechOf({ samples: Float32Array.from(range(32000), (i) => voice(i) + click(i)), sampleRate: rate }, 0.1, 0.0002);
		assert.ok(found.voiced >= 1);
		assert.ok(secondsOf(found.audio) >= 1.4);
	});

	it('keeps a short word in a long quiet hold, trimmed to its margin and raised without clipping', () => {
		const rate = 16000;
		const room = (i:number):number => Math.sin(i * 2.1) * 0.005;
		const word = (i:number):number => (i >= 24000 && i < 28800 ? Math.sin(i / 7) * 0.3 : 0);
		const found = speechOf({ samples: Float32Array.from(range(48000), (i) => room(i) + word(i)), sampleRate: rate }, 0.1, 0.0002);
		const peak = found.audio.samples.reduce((most, sample) => Math.max(most, Math.abs(sample)), 0);
		assert.ok(Math.abs(secondsOf(found.audio) - 0.6) < 0.05);
		assert.ok(peak > 0.85 && peak <= 0.9 + 1e-6);
		assert.ok(Math.abs(found.voiced - 0.3) < 0.05);
	});

	it('lowers 44.1 kHz to 16 kHz, keeping speech and filtering out a hiss', () => {
		const loudness = (hz:number):number => {
			const samples = Float32Array.from(range(44100), (i) => Math.sin(2 * Math.PI * hz * i / 44100) * 0.5);
			const read = fromWav(toWav({ samples, sampleRate: 44100 })).samples.subarray(800, -800);
			return Math.sqrt(read.reduce((total, value) => total + value * value, 0) / read.length);
		};
		assert.ok(loudness(15000) < 0.01);
		assert.ok(Math.abs(loudness(1000) - 0.5 / Math.SQRT2) < 0.01);
	});
});

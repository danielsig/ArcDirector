import { clamp } from '../utils/numbers.js';

/** A clip of mono sound, as a microphone records it or a speech model makes it: samples from -1 to 1, so many a second. */
export interface SpeechAudio {
	samples:Float32Array;
	sampleRate:number;
}

/** The rate every transcriber takes its WAV at. */
const WAV_RATE = 16000;

/** How long `audio` plays, in seconds. */
export function secondsOf(audio:SpeechAudio):number {
	return audio.sampleRate > 0 ? audio.samples.length / audio.sampleRate : 0;
}

/** The first `seconds` of `audio`, or all of it when it is shorter. */
export function cutAudio(audio:SpeechAudio, seconds:number):SpeechAudio {
	const end = Math.floor(seconds * audio.sampleRate);
	return end >= audio.samples.length ? audio : { samples: audio.samples.subarray(0, end), sampleRate: audio.sampleRate };
}

/** `audio` as a 16-bit mono WAV file at `rate` samples a second, resampled by linear steps between samples. */
export function toWav(audio:SpeechAudio, rate = WAV_RATE):ArrayBuffer {
	const length = Math.round(audio.samples.length * rate / audio.sampleRate);
	const bytes = new ArrayBuffer(44 + length * 2);
	const view = new DataView(bytes);
	const text = (at:number, word:string):void => [...word].forEach((char, i) => view.setUint8(at + i, char.charCodeAt(0)));
	text(0, 'RIFF');
	view.setUint32(4, 36 + length * 2, true);
	text(8, 'WAVE');
	text(12, 'fmt ');
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true);
	view.setUint16(22, 1, true);
	view.setUint32(24, rate, true);
	view.setUint32(28, rate * 2, true);
	view.setUint16(32, 2, true);
	view.setUint16(34, 16, true);
	text(36, 'data');
	view.setUint32(40, length * 2, true);
	const { samples } = audio;
	const step = audio.sampleRate / rate;
	for (let i = 0; i < length; i++) {
		const at = i * step;
		const low = Math.min(Math.floor(at), samples.length - 1);
		const high = Math.min(low + 1, samples.length - 1);
		const value = samples[low] + (samples[high] - samples[low]) * (at - low);
		view.setInt16(44 + i * 2, Math.round(clamp(value, -1, 1) * 0x7fff), true);
	}
	return bytes;
}

/** The sound of a WAV file: 16-bit or 32-bit float samples, every channel mixed into one. Throws for anything else. */
export function fromWav(bytes:ArrayBuffer):SpeechAudio {
	const view = new DataView(bytes);
	const word = (at:number):string => String.fromCharCode(...new Uint8Array(bytes, at, 4));
	if (bytes.byteLength < 12 || word(0) !== 'RIFF' || word(8) !== 'WAVE') {
		throw new Error('not a WAV file');
	}
	let format:{ code:number; channels:number; rate:number; bits:number } | undefined;
	for (let at = 12; at + 8 <= bytes.byteLength;) {
		const size = view.getUint32(at + 4, true);
		if (word(at) === 'fmt ') {
			format = { code: view.getUint16(at + 8, true), channels: view.getUint16(at + 10, true), rate: view.getUint32(at + 12, true), bits: view.getUint16(at + 22, true) };
		}
		else if (word(at) === 'data' && format) {
			return { samples: mixed(view, at + 8, Math.min(size, bytes.byteLength - at - 8), format), sampleRate: format.rate };
		}
		// Chunks are padded to an even size.
		at += 8 + size + (size % 2);
	}
	throw new Error('a WAV file with no sound in it');
}

/** The samples of a WAV file's data, each frame's channels averaged. */
function mixed(view:DataView, start:number, size:number, { code, channels, bits }:{ code:number; channels:number; bits:number }):Float32Array {
	// Format 1 is whole numbers, 3 is floats; 0xfffe (extensible) says which further on, and is read by its width.
	const isFloat = code === 3 || (code === 0xfffe && bits === 32);
	if (!(bits === 16 || (bits === 32 && isFloat)) || channels < 1) {
		throw new Error(`a WAV file of ${bits}-bit samples, which is not read`);
	}
	const width = bits / 8;
	const frames = Math.floor(size / (width * channels));
	const samples = new Float32Array(frames);
	for (let frame = 0; frame < frames; frame++) {
		let total = 0;
		for (let channel = 0; channel < channels; channel++) {
			const at = start + (frame * channels + channel) * width;
			total += isFloat ? view.getFloat32(at, true) : view.getInt16(at, true) / 0x8000;
		}
		samples[frame] = total / channels;
	}
	return samples;
}

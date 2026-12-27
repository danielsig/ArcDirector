import { range } from '../utils/collections.js';
import { clamp } from '../utils/numbers.js';

/** A clip of mono sound, as a microphone records it or a speech model makes it: samples from -1 to 1, so many a second. */
export interface SpeechAudio {
	samples:Float32Array;
	sampleRate:number;
	/** What else its engine answered beside the sound (word times, mouth shapes), as it answered it. */
	extra?:{ readonly [field:string]:unknown };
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

/** Seconds of sound whose loudness is measured as one. */
const FRAME_SECONDS = 0.02;
/** Seconds kept around the loud part of a clip, so a soft first or last sound is not cut. */
const SPEECH_MARGIN = 0.15;
/** The loudest sample a clip of speech is raised to, so a quiet microphone is heard as a loud one. */
const SPEECH_PEAK = 0.9;

/** What {@link speechOf} found in a clip. */
export interface SpeechFound {
	/** The clip from its first loud frame to its last, with a margin, raised so its loudest sample is at a set peak. */
	audio:SpeechAudio;
	/** Seconds of its frames that were loud. */
	voiced:number;
}

/** Of a clip's frames by loudness, the share under the one whose level is the room's own sound between words. */
const QUIET_RANK = 0.1;
/** How many times louder than the room a frame is, at least, to be weighed as speech. */
const OVER_ROOM = 3;
/** Of the frames weighed as speech, by loudness, the share under the one its silence is measured against, so a click or a bump is not. */
const SPEECH_RANK = 0.9;
/** How many times louder than that frame a frame is a click: the clip is raised as if it were not there, and it is clipped. */
const CLICK = 4;
/** The most a clip is raised, so a clip whose voice is barely there is not raised into a roar of hiss. */
const MAX_GAIN = 100;

/** The loudness of the frame louder than `rank` of `levels`. */
function levelAt(levels:readonly number[], rank:number):number {
	return [...levels].sort((a, b) => a - b)[Math.floor((levels.length - 1) * rank)];
}

/**
 * The speech in `audio`: a frame is loud when its loudness (root mean square) is at least `silence` times that of the
 * speech's own level, and at least `floor`, so a clip of hiss is not raised into speech. The speech's level is that of the
 * frame louder than {@link SPEECH_RANK} of those {@link OVER_ROOM} times louder than the room, so a short word in a long
 * quiet hold is measured by itself. A key pressed beside the microphone is louder than the voice, and is passed over in
 * both. The clip is raised so the loudest sample that is not a click is at {@link SPEECH_PEAK}, by at most
 * {@link MAX_GAIN}: speech is never clipped, and only a click is.
 */
export function speechOf(audio:SpeechAudio, silence:number, floor:number):SpeechFound {
	const size = Math.max(1, Math.round(FRAME_SECONDS * audio.sampleRate));
	const loudness = range(Math.ceil(audio.samples.length / size)).map((f) => {
		const part = audio.samples.subarray(f * size, (f + 1) * size);
		return Math.sqrt(part.reduce((total, sample) => total + sample * sample, 0) / part.length);
	});
	const nothing = { audio: { samples: new Float32Array(0), sampleRate: audio.sampleRate }, voiced: 0 };
	if (loudness.length === 0) {
		return nothing;
	}
	const room = levelAt(loudness, QUIET_RANK);
	const voices = loudness.filter((level) => level >= floor && level > OVER_ROOM * room);
	const level = levelAt(voices.length > 0 ? voices : loudness, SPEECH_RANK);
	const threshold = Math.max(floor, silence * level);
	const loud = [...loudness.keys()].filter((f) => loudness[f] > 0 && loudness[f] >= threshold);
	if (loud.length === 0) {
		return nothing;
	}
	const margin = Math.round(SPEECH_MARGIN * audio.sampleRate);
	const start = Math.max(0, loud[0] * size - margin);
	const samples = audio.samples.slice(start, (loud.at(-1)! + 1) * size + margin);
	const peak = samples.reduce((most, sample, i) => (loudness[Math.floor((start + i) / size)] > CLICK * level ? most : Math.max(most, Math.abs(sample))), 0);
	const gain = peak > 0 ? clamp(SPEECH_PEAK / peak, 1, MAX_GAIN) : 1;
	return { audio: { samples: samples.map((sample) => clamp(sample * gain, -1, 1)), sampleRate: audio.sampleRate }, voiced: loud.length * size / audio.sampleRate };
}

/** Cycles a second a lowered rate keeps, against half that rate: the rest is filtered out first, so it does not fold back as noise. */
const PASS_BAND = 0.9;
/** Zero crossings of the filter's kernel on each side of a sample. */
const FILTER_CROSSINGS = 8;
/** Steps between two input samples that a lowered sample's place is rounded to: a whole-number ratio lands on every sample exactly. */
const FILTER_PHASES = 512;

/**
 * `samples` at `to` samples a second from `from`: lowered through a windowed sinc filter, so sound too high for the new
 * rate (a hiss, an s) does not fold back into the speech; raised by linear steps between samples.
 */
function resampled(samples:Float32Array, from:number, to:number):Float32Array {
	const length = Math.round(samples.length * to / from);
	const step = from / to;
	const last = samples.length - 1;
	if (to >= from) {
		return Float32Array.from(range(length), (i) => {
			const at = i * step;
			const low = Math.min(Math.floor(at), last);
			const high = Math.min(low + 1, last);
			return samples[low] + (samples[high] - samples[low]) * (at - low);
		});
	}
	const cutoff = PASS_BAND * 0.5 / step;
	const reach = Math.ceil(FILTER_CROSSINGS / (2 * cutoff));
	// A sample's taps depend only on how far between two input samples it falls, so each such phase is worked out once.
	const kernels:(Float32Array | undefined)[] = [];
	const kernelAt = (phase:number):Float32Array => (kernels[phase] ??= Float32Array.from(range(2 * reach + 2), (j) => {
		const x = phase / FILTER_PHASES + reach - j;
		const sinc = x === 0 ? 1 : Math.sin(2 * Math.PI * cutoff * x) / (2 * Math.PI * cutoff * x);
		return Math.abs(x) > reach ? 0 : sinc * (0.42 + 0.5 * Math.cos(Math.PI * x / reach) + 0.08 * Math.cos(2 * Math.PI * x / reach));
	}));
	const out = new Float32Array(length);
	for (let i = 0; i < length; i++) {
		const at = i * step;
		let base = Math.floor(at);
		let phase = Math.round((at - base) * FILTER_PHASES);
		if (phase === FILTER_PHASES) {
			base++;
			phase = 0;
		}
		const kernel = kernelAt(phase);
		let sum = 0;
		let weight = 0;
		for (let j = Math.max(0, reach - base); j < kernel.length && base - reach + j <= last; j++) {
			sum += samples[base - reach + j] * kernel[j];
			weight += kernel[j];
		}
		out[i] = weight === 0 ? 0 : sum / weight;
	}
	return out;
}

/** `audio` as a 16-bit mono WAV file at `rate` samples a second ({@link resampled}). */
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
	const samples = resampled(audio.samples, audio.sampleRate, rate);
	samples.forEach((value, i) => view.setInt16(44 + i * 2, Math.round(clamp(value, -1, 1) * 0x7fff), true));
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

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ArcDirector } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import { RefusedRequestError, type TranscribeRequest, type Transcript } from '../inference/provider.js';
import type { SpeechAudio } from '../inference/speech-audio.js';
import type { SpeechUtterance } from '../mind/talk.js';
import type { STTOptions } from './STTFeature.js';

/** `voiced` seconds of a quiet hum between `quiet` seconds of silence either side, at 16 kHz. */
function hum(voiced:number, quiet = 0.5):SpeechAudio {
	const rate = 16000;
	const samples = new Float32Array(Math.round((voiced + 2 * quiet) * rate));
	for (let i = Math.round(quiet * rate); i < Math.round((quiet + voiced) * rate); i++) {
		samples[i] = 0.01 * Math.sin(i * 0.1);
	}
	return { samples, sampleRate: rate };
}

/** What the player says into the microphone: half a second of speech in a second and a half. */
const CLIP = hum(0.5);
/** What the engine answers for every clip: the words, and something of its own. */
const HEARD:Transcript = { text: 'Open the gate.', extra: { language: 'english' } };

/** The player and Keeper in earshot, every line said, and every request the engine was sent; it hears {@link HEARD} in any clip. */
async function talkers(options:STTOptions = {}, transcribe?:(req:TranscribeRequest)=>Promise<Transcript>):Promise<{ director:ArcDirector<{ id:string }>; lines:SpeechUtterance[]; asked:TranscribeRequest[] }> {
	const lines:SpeechUtterance[] = [];
	const asked:TranscribeRequest[] = [];
	const director = await new ArcDirector<{ id:string }>()
		.addSpeechEngine({ transcribe: transcribe ?? (async (req) => {
			asked.push(req);
			return HEARD;
		}) })
		.withVerbs((v) => v.addStock())
		.withDefaultKit({ verbs: ['say', 'wait'] })
		.withWorld({ find: (id) => ({ id }) })
		.withTalk({ inRange: () => true, others: (id) => ['Player', 'Keeper'].filter((o) => o !== id), onSpoke: (line) => lines.push(line) })
		.withSTT(options)
		.addCharacter('Player')
		.addCharacter('Keeper')
		.connect();
	return { director, lines, asked };
}

describe('STTFeature', () => {
	it('says a spoken line as its speaker\'s say, to whom the game names, taking no time', async () => {
		const { director, lines } = await talkers({ transcribed: (line) => ({ ...line, to: 'Keeper' }) });
		const said = await director.getTalk()!.spoke('Player', CLIP);
		assert.deepEqual([said.status, said.lasts], ['ok', 0]);
		assert.deepEqual(lines.map(({ speakerID, text, to, isSpoken }) => ({ speakerID, text, to, isSpoken })), [{ speakerID: 'Player', text: 'Open the gate.', to: 'Keeper', isSpoken: true }]);
		director.dispose();
	});

	it('hands the game the engine\'s own answer beside the line', async () => {
		const seen:Transcript[] = [];
		const { director } = await talkers({ transcribed: (line, transcript) => {
			seen.push(transcript);
			return line;
		} });
		await director.getTalk()!.spoke('Player', CLIP);
		assert.equal(seen[0], HEARD);
		director.dispose();
	});

	it('says words the game already has as a spoken line, without the engine', async () => {
		const { director, lines, asked } = await talkers();
		const said = await director.getTalk()!.spoke('Player', 'Good morning.', { to: 'Keeper' });
		assert.deepEqual([said.status, said.lasts, asked.length], ['ok', 0, 0]);
		assert.deepEqual(lines.map(({ text, isSpoken }) => ({ text, isSpoken })), [{ text: 'Good morning.', isSpoken: true }]);
		director.dispose();
	});

	it('sends a clip its own language, vocabulary and extra over the director\'s, the vocabulary cut from its end', async () => {
		const { director, asked } = await talkers({ language: 'en', vocabulary: ['Eldermoor'], maxVocabulary: 2, extra: { temperature: 0, beam: 5 } });
		await director.getTalk()!.spoke('Player', CLIP, { language: 'de', vocabulary: [(name) => name('Keeper'), 'Eldermoor', 'ironbark'], extra: { beam: 1 } });
		assert.deepEqual(asked.map(({ language, vocabulary, extra }) => ({ language, vocabulary, extra })), [{ language: 'de', vocabulary: ['Keeper', 'Eldermoor'], extra: { temperature: 0, beam: 1 } }]);
		director.dispose();
	});

	it('says nothing when the game takes the line', async () => {
		const { director, lines } = await talkers({ transcribed: () => undefined });
		const said = await director.getTalk()!.spoke('Player', CLIP);
		assert.equal(said.status, 'stopped');
		assert.equal(lines.length, 0);
		director.dispose();
	});

	it('fails a clip with too little speech, without asking the model', async () => {
		const { director, asked } = await talkers({ minSpeech: 0.3 });
		const said = await director.getTalk()!.spoke('Player', hum(0.2, 2));
		assert.deepEqual([said.status, said.reason, asked.length], ['failed', 'no words were heard', 0]);
		director.dispose();
	});

	it('sends only the speech of a clip, with a margin, raised to be heard', async () => {
		const { director, asked } = await talkers();
		await director.getTalk()!.spoke('Player', hum(0.5, 2));
		const { samples, sampleRate } = asked[0].audio;
		assert.ok(Math.abs(samples.length / sampleRate - 0.8) < 0.05, `${samples.length / sampleRate} s sent`);
		assert.ok(Math.max(...samples) > 0.8);
		director.dispose();
	});

	it('sends a clip in its speaker\'s language, by the language minds speak', async () => {
		const { director, asked } = await talkers();
		director.withMind({ language: 'Spanish' });
		await director.getTalk()!.spoke('Player', CLIP);
		director.withMind({ language: 'Multilingual' });
		await director.getTalk()!.spoke('Player', CLIP);
		assert.deepEqual(asked.map(({ language }) => language), ['es', undefined]);
		director.dispose();
	});

	it('keeps asking an engine that turned one clip down, and rests one that failed', async () => {
		let refuse = true;
		const { director } = await talkers({}, () => Promise.reject(refuse ? new RefusedRequestError('bad clip', 400) : new Error('down')));
		const stt = director.getSTT()!;
		assert.equal(await stt.transcribe(CLIP), undefined);
		assert.equal(stt.isAvailable, true);
		refuse = false;
		await stt.transcribe(CLIP);
		assert.equal(stt.isAvailable, false);
		director.dispose();
	});
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ArcDirector } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import { RefusedRequestError, type SpeakRequest } from '../inference/provider.js';
import type { SpeechAudio } from '../inference/speech-audio.js';
import { secondsToSay, type SpeechUtterance } from '../mind/talk.js';
import type { TTSOptions } from './TTSFeature.js';

/** Two seconds of silence at 24 kHz: what the fake speech model says every line as. */
const CLIP:SpeechAudio = { samples: new Float32Array(48000), sampleRate: 24000 };

/** Keeper, who has a voice, and Forager, who has none, in earshot of each other; each voiced line answers once `release` is called. */
async function talkers(options:TTSOptions = {}, speech = true):Promise<{ director:ArcDirector<{ id:string }>; lines:SpeechUtterance[]; asked:SpeakRequest[]; release:()=>void }> {
	const lines:SpeechUtterance[] = [];
	const asked:SpeakRequest[] = [];
	const waiting:(()=>void)[] = [];
	const director = await new ArcDirector<{ id:string }>()
		.addSpeechEngine({
			speak: async (req) => {
				asked.push(req);
				await new Promise<void>((resolve) => waiting.push(resolve));
				return CLIP;
			},
			models: speech ? { mouth: { id: 'voice', speech: true } } : {},
		})
		.withVerbs((v) => v.addStock())
		.withDefaultKit({ verbs: ['say', 'wait'] })
		.withWorld({ find: (id) => ({ id }) })
		.withTalk({ inRange: () => true, others: (id) => ['Keeper', 'Forager'].filter((o) => o !== id), onSpoke: (line) => lines.push(line) })
		.withTTS(options)
		.addCharacter('Keeper', { speechVoice: 'am_michael' })
		.addCharacter('Ysolde', { speechVoice: { voice: 'af_sky', speed: 0.85, instructions: 'soft, tired', extra: { seed: 2 } } })
		.addCharacter('Forager')
		.connect();
	return { director, lines, asked, release: () => waiting.splice(0).forEach((resolve) => resolve()) };
}

describe('TTSFeature', () => {
	it('voices a line in its speaker\'s voice, and the say lasts as long as the clip', async () => {
		const { director, lines, asked, release } = await talkers();
		const said = director.getTalk()!.say('Keeper', 'Pay the toll first.', 'Forager');
		assert.deepEqual(asked.map(({ text, voice }) => ({ text, voice })), [{ text: 'Pay the toll first.', voice: 'am_michael' }]);
		release();
		assert.equal(await lines[0].audio, CLIP);
		assert.equal(await said.lasts, 2);
		director.dispose();
	});

	it('sends the director\'s settings under the speaker\'s, under the line\'s manner', async () => {
		const { director, asked, release } = await talkers({ speed: 1.1, language: 'en', extra: { seed: 1, style: 'calm' } });
		director.getTalk()!.say('Ysolde', 'Rest here.', 'Keeper', 0, 'whisper');
		assert.deepEqual(asked.map(({ text, voice, speed, language, instructions, extra }) => ({ text, voice, speed, language, instructions, extra })), [
			{ text: 'Rest here.', voice: 'af_sky', speed: 0.85, language: 'en', instructions: 'soft, tired. whispers', extra: { seed: 2, style: 'calm' } },
		]);
		release();
		director.dispose();
	});

	it('says a line in the language its speaker\'s mind speaks, and English as the model says it', async () => {
		const { director, asked, release } = await talkers();
		director.getTalk()!.say('Keeper', 'Pay the toll first.', 'Forager');
		director.withMind({ language: 'French' });
		director.getTalk()!.say('Keeper', 'Payez d\'abord.', 'Forager');
		assert.deepEqual(asked.map(({ language }) => language), [undefined, 'fr']);
		release();
		director.dispose();
	});

	it('sends the line the game\'s callback returns, and leaves one with no voice as text', async () => {
		const { director, lines, asked, release } = await talkers({ voice: (line, voiced) => (line.speakerID === 'Keeper' ? { ...voiced, text: 'Pay the troll first.' } : { ...voiced, voice: undefined }) });
		const talk = director.getTalk()!;
		talk.say('Keeper', 'Pay the toll first.', 'Ysolde');
		talk.say('Ysolde', 'Rest here.', 'Keeper');
		assert.deepEqual(asked.map(({ text }) => text), ['Pay the troll first.']);
		assert.deepEqual([lines[0].text, lines[1].audio], ['Pay the toll first.', undefined]);
		release();
		director.dispose();
	});

	it('leaves a speaker with no voice as text, lasting as long as its line takes to say', async () => {
		const { director, lines, asked } = await talkers();
		const said = director.getTalk()!.say('Forager', 'Pay the toll first.', 'Keeper');
		assert.equal(lines[0].audio, undefined);
		assert.equal(asked.length, 0);
		assert.equal(said.lasts, secondsToSay('Pay the toll first.'));
		director.dispose();
	});

	it('leaves every line as text with no speech model', async () => {
		const { director, lines } = await talkers({}, false);
		director.getTalk()!.say('Keeper', 'Pay the toll first.', 'Forager');
		assert.equal(lines[0].audio, undefined);
		director.dispose();
	});

	it('leaves a line as text at once while maxPending lines wait for their voices', async () => {
		const { director, lines, release } = await talkers({ maxPending: 1 });
		const talk = director.getTalk()!;
		talk.say('Keeper', 'Pay the toll first.', 'Forager');
		talk.say('Keeper', 'The bridge is closed at night.', 'Forager');
		assert.notEqual(lines[0].audio, undefined);
		assert.equal(lines[1].audio, undefined);
		release();
		director.dispose();
	});
});

describe('TTSFeature rests', () => {
	it('not after a line the engine turned down, but after one that failed', async () => {
		let refuse = true;
		const director = await new ArcDirector<{ id:string }>()
			.addSpeechEngine({ speak: () => Promise.reject(refuse ? new RefusedRequestError('unknown voice', 400) : new Error('down')) })
			.withTTS()
			.connect();
		const tts = director.getTTS()!;
		assert.equal(await tts.speak('Hi.', 'nobody'), undefined);
		assert.equal(tts.isAvailable, true);
		refuse = false;
		await tts.speak('Hi.', 'bm_george');
		assert.equal(tts.isAvailable, false);
		director.dispose();
	});
});

describe('speech models', () => {
	it('leave the default chat model to a provider with no models of its own', async () => {
		const director = await new ArcDirector<{ id:string }>()
			.addSpeechEngine({ speak: async () => CLIP })
			.addFake({ name: 'chat' })
			.connect();
		assert.deepEqual([director.getModel()?.name, director.models.canSpeak()], ['chat', true]);
		director.dispose();
	});

	it('are never the default chat model', async () => {
		const director = await new ArcDirector<{ id:string }>()
			.addSpeechEngine({ speak: async () => CLIP })
			.connect();
		assert.equal(director.getModel(), undefined);
		director.dispose();
	});
});

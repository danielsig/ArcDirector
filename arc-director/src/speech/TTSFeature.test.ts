import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ArcDirector } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import type { SpeakRequest } from '../inference/provider.js';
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
		.addFake({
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

describe('speech models', () => {
	it('leave the default chat model to a provider with no models of its own', async () => {
		const director = await new ArcDirector<{ id:string }>()
			.addFake({ name: 'speech', speak: () => CLIP, models: { mouth: { id: 'voice', speech: true } } })
			.addFake({ name: 'chat' })
			.connect();
		assert.deepEqual([director.getModel()?.name, director.models.canSpeak()], ['chat', true]);
		director.dispose();
	});

	it('are never the default chat model', async () => {
		const director = await new ArcDirector<{ id:string }>()
			.addFake({ speak: () => CLIP, models: { mouth: { id: 'voice', speech: true } } })
			.connect();
		assert.equal(director.getModel(), undefined);
		director.dispose();
	});
});

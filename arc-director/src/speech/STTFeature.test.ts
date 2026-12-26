import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ArcDirector } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import type { SpeechAudio } from '../inference/speech-audio.js';
import type { SpeechUtterance } from '../mind/talk.js';
import type { STTOptions } from './STTFeature.js';

/** A second of silence at 16 kHz: what the player says into the microphone. */
const CLIP:SpeechAudio = { samples: new Float32Array(16000), sampleRate: 16000 };

/** The player and Keeper in earshot, and every line said; the fake transcriber hears `Open the gate.` in any clip. */
async function talkers(options:STTOptions = {}):Promise<{ director:ArcDirector<{ id:string }>; lines:SpeechUtterance[] }> {
	const lines:SpeechUtterance[] = [];
	const director = await new ArcDirector<{ id:string }>()
		.addFake({ transcribe: () => 'Open the gate.', models: { ears: { id: 'ears', transcription: true } } })
		.withVerbs((v) => v.addStock())
		.withDefaultKit({ verbs: ['say', 'wait'] })
		.withWorld({ find: (id) => ({ id }) })
		.withTalk({ inRange: () => true, others: (id) => ['Player', 'Keeper'].filter((o) => o !== id), onSpoke: (line) => lines.push(line) })
		.withSTT(options)
		.addCharacter('Player')
		.addCharacter('Keeper')
		.connect();
	return { director, lines };
}

describe('STTFeature', () => {
	it('says a spoken line as its speaker\'s say, to whom the game names, taking no time', async () => {
		const { director, lines } = await talkers({ transcribed: (line) => ({ ...line, to: 'Keeper' }) });
		const said = await director.getTalk()!.spoke('Player', CLIP);
		assert.deepEqual([said.status, said.lasts], ['ok', 0]);
		assert.deepEqual(lines.map(({ speakerID, text, to, isSpoken }) => ({ speakerID, text, to, isSpoken })), [{ speakerID: 'Player', text: 'Open the gate.', to: 'Keeper', isSpoken: true }]);
		director.dispose();
	});

	it('says nothing when the game takes the line', async () => {
		const { director, lines } = await talkers({ transcribed: () => undefined });
		const said = await director.getTalk()!.spoke('Player', CLIP);
		assert.equal(said.status, 'stopped');
		assert.equal(lines.length, 0);
		director.dispose();
	});

	it('fails a clip too short to hold words, without asking the model', async () => {
		const { director } = await talkers();
		const said = await director.getTalk()!.spoke('Player', { samples: new Float32Array(1600), sampleRate: 16000 });
		assert.deepEqual([said.status, said.reason], ['failed', 'nothing to say']);
		director.dispose();
	});
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { showNamingText } from '../character/text-with-ids.js';
import { CueKind, cutRecording, readRecording, searchRecording, transcriptOf, type Cue, type Recording } from './recordings.js';

const said = (start:number, who:string, words:string, to?:string):Cue => ({ kind: CueKind.Said, start, end: start, who, ...to ? { to: [to] } : {}, text: [words] });

/** The hall's minutes: Kell and Bram on the toll, a door, and Dawn in view. */
const MINUTES:Recording = {
	id: 'Scribe',
	startTimestamp: 100,
	cues: [
		said(5, 'Kell', 'The toll is doubled.', 'Bram'),
		{ kind: CueKind.Sound, start: 7, end: 9, text: ['a door slams'] },
		{ kind: CueKind.Seen, start: 8, end: 40, who: 'Dawn', text: ['', 'Dawn', ''] },
		said(12, 'Bram', 'Who said so?'),
		{ ...said(3725, 'Kell', 'I never spoke of the toll.'), isMuffled: true },
		{ kind: CueKind.Event, start: 3730, end: 3730, text: ['', 'Kell', ' took a loaf'] },
	],
};

describe('recordings', () => {
	it('writes a transcript one cue a line, with the time into it, each name in the reader\'s words', () => {
		assert.equal(showNamingText(transcriptOf(MINUTES), (id) => id.toUpperCase()), [
			'0:05 KELL, to BRAM: "The toll is doubled."',
			'0:07 (a door slams)',
			'0:08 DAWN in view until 0:40',
			'0:12 BRAM: "Who said so?"',
			'1:02:05 KELL: (too faint to make out)',
			'1:02:10 KELL took a loaf',
		].join('\n'));
	});

	it('keeps the newest cues of a transcript past its limit and says how many it left out', () => {
		assert.match(showNamingText(transcriptOf(MINUTES, 2)), /^\(4 earlier lines left out\)\n1:02:05 Kell: \(too faint to make out\)\n1:02:10 Kell took a loaf$/);
	});

	it('cuts a recording to a span, cues that run into it included', () => {
		assert.deepEqual(cutRecording(MINUTES, 10, 20).cues.map((cue) => cue.start), [8, 12]);
	});

	it('searches a recording by words and by who, the best first, kept in time order', () => {
		assert.deepEqual(searchRecording(MINUTES, 'toll Kell', 2).cues.map((cue) => cue.start), [5, 3725]);
		assert.deepEqual(searchRecording(MINUTES, 'wolves').cues, []);
	});

	it('reads a recording back from its JSON', () => {
		assert.deepEqual(readRecording(JSON.parse(JSON.stringify(MINUTES))), MINUTES);
		assert.equal(readRecording({ id: 'Scribe' }), undefined);
	});
});

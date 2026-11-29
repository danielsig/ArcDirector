import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseSlash, suggestSay, type SayCatalog } from './say-commands';

const CATALOG:SayCatalog = { peers: ['Mira', 'Bram'], items: [], gold: 0, offers: {} };
const arcOf = (line:string):string => {
	const parsed = parseSlash(line);
	return !parsed ? 'speech' : parsed.ok ? parsed.arc : parsed.reason;
};

test('/emote reads a gesture, whom it is for and how long, in either order, and ends one', () => {
	assert.equal(arcOf('/emote wave'), 'emote(wave)');
	assert.equal(arcOf('/emote bow to Mira'), 'emote(bow, Mira)');
	assert.equal(arcOf('/emote Dance long for Mira'), 'emote(dance, Mira, duration=long)');
	assert.equal(arcOf('/emote none'), 'emote(none)');
	assert.match(arcOf('/emote'), /which gesture/);
	assert.equal(arcOf('/emote yodel'), 'no gesture called yodel');
	assert.match(arcOf('/emote wave Mira Bram'), /cannot read/);
});

test('/emote is completed: the gesture, then people and how long', () => {
	const labels = (draft:string):string[] => suggestSay(draft, CATALOG).map((row) => row.label);
	assert.deepEqual(labels('/emo'), ['/emote']);
	assert.ok(labels('/emote ').includes('wave') && labels('/emote ').includes('none'), 'every gesture, past the usual few');
	assert.deepEqual(labels('/emote wave M'), ['Mira']);
	assert.ok(labels('/emote wave Mira ').includes('long') && !labels('/emote wave Mira ').includes('Bram'));
	assert.deepEqual(labels('/emote jump '), [], 'it takes no one');
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isChip, parseSlash, replaceWord, sayPieces, saySlots, slotOptions, steppedAmount, suggestSay, ungapped, type SayCatalog, type SaySlot } from './say-commands';

const CATALOG:SayCatalog = { peers: ['Mira', 'Bram'], items: [], gold: 0, offers: {}, notes: {} };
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

const HELD:SayCatalog = { peers: ['Mira', 'Bram'], items: ['Loaf', 'Egg'], gold: 9, offers: { mira: { give: { Egg: 2 }, get: { gold: 4 } } }, notes: {} };
const kinds = (draft:string):string[] => saySlots(draft, HELD).filter((slot) => slot.word).map(({ word, kind }) => `${word} ${kind}`);
const chipOf = (draft:string, word:string):SaySlot => saySlots(draft, HELD).find((slot) => slot.word === word && isChip(slot))!;
const optionsOf = (draft:string, word:string):string[] => slotOptions(chipOf(draft, word)).map(({ label }) => label);

test('speech has slots at its @Names only, leading or not', () => {
	assert.deepEqual(kinds('@Mira, ask @Bram for 5 gold at a@b'), ['@Mira person', '@Bram person']);
	assert.deepEqual(kinds('meet me @ noon'), ['@ word']);
	assert.deepEqual(suggestSay('tell @b', HELD).map((row) => row.insert), ['@Bram']);
	assert.deepEqual(suggestSay('tell Bram', HELD), []);
});

test('every word of a command that has choices is a slot of its kind', () => {
	assert.deepEqual(kinds('/give 6 gold to Mira'), ['/give verb', '6 amount', 'gold gold', 'to word', 'Mira person']);
	assert.deepEqual(kinds('/offer Mira Loaf and gold 3 for nothing'), ['/offer verb', 'Mira person', 'Loaf item', 'and word', 'gold gold', '3 amount', 'for word', 'nothing item']);
	assert.deepEqual(kinds('/emote wave for Mira long'), ['/emote verb', 'wave gesture', 'for word', 'Mira person', 'long duration']);
});

test('a word that is no choice keeps its slot, and stands first among what could take its place', () => {
	assert.equal(chipOf('/give Loaf Tove ', 'Tove').isEligible, false);
	assert.deepEqual(optionsOf('/give Loaf Tove ', 'Tove'), ['Tove', 'Mira', 'Bram']);
	assert.equal(chipOf('/give 6 Tove ', 'Tove').kind, 'person', 'six gold, to someone gone');
	assert.equal(saySlots('/give 6 gold Mira', { ...HELD, gold: 0 })[2].kind, 'gold');
	assert.deepEqual(optionsOf('/give 2 Egg Mira', 'Egg'), ['Loaf', 'Egg', 'gold'], 'goods for a good');
	assert.equal(chipOf('/offer Mira Loaf for 3 Fish', 'Fish'), undefined, 'anything may be wanted');
});

test('an amount of gold given is at most the purse', () => {
	const most = (draft:string, word:string):number | undefined => saySlots(draft, HELD).find((slot) => slot.word === word)!.max;
	assert.equal(most('/give 6 gold Mira', '6'), 9);
	assert.equal(most('/give 6 Loaf Mira', '6'), Infinity);
	assert.equal(most('/offer Mira Loaf for 6 gold', '6'), Infinity);
});

test('completing a good writes its amount', () => {
	const inserts = (draft:string):string[] => suggestSay(draft, HELD).map((row) => row.insert);
	assert.deepEqual(inserts('/give L'), ['1 Loaf']);
	assert.deepEqual(inserts('/offer Mira '), ['1 Loaf', '1 Egg', '4 gold', 'nothing']);
	assert.deepEqual(inserts('/offer Mira 4 gold for E'), ['2 Egg']);
});

test('amid the draft only a word that is no choice yet is completed', () => {
	assert.deepEqual(suggestSay('hey @Mi there', HELD, 7).map((row) => row.label), ['@Mira']);
	assert.deepEqual(suggestSay('hey @Mira there', HELD, 7), []);
});

test('the arrows step the amount at the caret, or the one of the good at it', () => {
	const slots = saySlots('/give 2 Egg Mira', HELD);
	assert.equal(steppedAmount(slots, 7)?.word, '2');
	assert.equal(steppedAmount(slots, 10)?.word, '2');
	assert.equal(steppedAmount(slots, 14), undefined);
});

test('the field widens the spaces beside chips, and reads back as the draft', () => {
	const draft = '/give 2 Egg Mira';
	const pieces = sayPieces(draft, saySlots(draft, HELD), 0);
	assert.deepEqual(pieces.map(({ slot }) => slot.word), ['/give', '2', 'Egg', 'Mira']);
	assert.equal(ungapped(pieces.at(-1)!.lead), ' ');
	assert.notEqual(pieces.at(-1)!.lead, ' ');
});

test('replacing a word leaves the rest as it is, and the caret where it was in the text', () => {
	const swap = (caret:number):{ draft:string; caret:number } => replaceWord('/give 6 gold Mira', { start: 8, end: 12 }, 'Egg', caret);
	assert.deepEqual(swap(17), { draft: '/give 6 Egg Mira', caret: 16 });
	assert.equal(swap(12).caret, 11);
	assert.equal(swap(10).caret, 10);
	assert.equal(swap(6).caret, 6);
});

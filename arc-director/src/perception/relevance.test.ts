import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseArcText } from '../arc/arc-parse.js';
import { ArcDirector } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import { isSameKind, kindOf, SIGHT_RELEVANCE, SightLedger, SightReason, wordsInArc } from './relevance.js';

const OAK = { id: 'Oak3', kind: 'Tree', tags: ['tree', 'timber'] };

describe('SightLedger', () => {
	it('names a thing by its id, its kind, its id without its number, or a tag, however cased or plural', () => {
		for (const word of ['Oak3', 'trees', 'Oaks', 'timber']) {
			const ledger = new SightLedger();
			ledger.note([word], SightReason.Mentioned);
			assert.equal(ledger.scoreOf(OAK, SIGHT_RELEVANCE, 0.8), 4, word);
		}
	});

	it('scores a thing by its heaviest reason, each faded by the rounds since it arose', () => {
		const ledger = new SightLedger();
		ledger.note(['Oak3'], SightReason.Asked);
		ledger.begin(undefined, new ArcDirector().verbs);
		ledger.note(['Tree'], SightReason.Seen);
		assert.equal(ledger.scoreOf(OAK, SIGHT_RELEVANCE, 0.5), 2.5);
		assert.equal(ledger.scoreOf(OAK, { ...SIGHT_RELEVANCE, asked: 0 }, 0.5), 1, 'a weight of 0 turns a reason off');
	});

	it('gives in_arc once to what a new Arc names, and keeps where a kind was asked near', () => {
		const verbs = new ArcDirector().withVerbs((v) => v.addStock()).verbs;
		const ledger = new SightLedger();
		const arc = parseArcText('go_to(Oak3)', verbs);
		ledger.begin(arc, verbs);
		ledger.begin(arc, verbs);
		assert.equal(ledger.scoreOf(OAK, SIGHT_RELEVANCE, 0.5), 1.5, 'one round after it was new');
		ledger.note(['Tree'], SightReason.Asked, [4, 2]);
		assert.deepEqual(ledger.nearOf(OAK), [4, 2]);
	});
});

describe('relevance words', () => {
	it('reads the names an Arc holds, in its expressions too, and never its prose', () => {
		const verbs = new ArcDirector().withVerbs((v) => v.addStock()).verbs;
		const words = wordsInArc(parseArcText('say("Fetch the Lantern", to=Bo) && wait(until=isNear(me, Well, 2))', verbs), verbs);
		assert.ok(words.includes('Bo') && words.includes('Well'), words.join(' '));
		assert.ok(!words.includes('Lantern'));
	});

	it('tells a kind by its own word, else by the id without its number, and one kind however written', () => {
		assert.equal(kindOf({ id: 'Oak3', kind: 'Tree' }), 'Tree');
		assert.equal(kindOf({ id: 'Barrel12' }), 'Barrel');
		assert.ok(isSameKind('Boxes', 'box') && isSameKind('Trees', 'tree') && !isSameKind('Glass', 'Gla'));
	});
});

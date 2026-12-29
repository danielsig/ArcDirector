import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ReplyReader } from './compile.js';
import { parseArcText } from './arc-parse.js';
import { ArcError } from './arc-types.js';
import { STOCK_VERB_DEFS, VerbRegistry } from './stock-verbs.js';
import { ArcFormat } from '../mind/mind-types.js';

describe('ReplyReader', () => {
	const verbs = new VerbRegistry().addAll(STOCK_VERB_DEFS);
	const reader = new ReplyReader({ verbs, ids: (word) => word, minChoices: 2, explicitThinkAllowedInside: [], repairs: true });

	it('streams the steps written so far up to one that never ends, which waits for the whole reply', () => {
		assert.deepEqual(reader.soFar('say("a") ; follow(Bo) ; ', ArcFormat.Unconstrained).map((step) => step.verb), ['say']);
		assert.deepEqual(reader.soFar('say("a") while follow(Bo) ; ', ArcFormat.Unconstrained), [], 'a while that never ends too');
		assert.deepEqual(reader.soFar('{"steps":[{"verb":"follow","target":"Bo"},', ArcFormat.ArcJSON), []);
		assert.deepEqual(reader.soFar('follow(Bo, until=isNear(me, Bo, 2)) ; ', ArcFormat.Unconstrained).map((step) => step.verb), ['follow'], 'one with an end starts at once');
	});

	it('turns down a later turn\'s steps after a kept one that never ends', () => {
		const { good, bad } = reader.judge('say("A")', parseArcText('follow(Bo)', verbs));
		assert.deepEqual(good, []);
		assert.match(bad[0]?.reason ?? '', /follow never ends, so say\(…\) after it never runs/);
	});

	it('judges bodiless steps joined by && or || as one unit, which a ; ends', () => {
		const picky = new ReplyReader({ verbs, ids: (word) => word, minChoices: 2, explicitThinkAllowedInside: [], repairs: true,
			problem: (arc) => (arc.some((step) => step.args.text === 'no') ? new ArcError('not that') : undefined) });
		const { good, bad } = picky.judge('remember("a") && say("no") || remember("b") ; remember("c")', []);
		assert.deepEqual(bad.map((part) => part.steps.map((step) => step.verb)), [['remember', 'say', 'remember']], 'the whole run falls with its bad step');
		assert.deepEqual(good.map((step) => step.args.content), ['c']);
	});
});

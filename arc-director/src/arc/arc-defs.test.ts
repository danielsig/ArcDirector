import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseArcText } from './arc-parse.js';
import { expandDef } from './arc-defs.js';
import { STOCK_VERB_DEFS, VerbRegistry } from './stock-verbs.js';

describe('expandDef', () => {
	it('fills a param where it is code: a whole arg, a word of an expression, a hole; never a field or the text\'s own words', () => {
		const verbs = new VerbRegistry().addAll(STOCK_VERB_DEFS);
		const arc = parseArcText('wait(until=me.hp > hp && isNear(me, item))\nsay("Bring the item, {item}!", to=item)', verbs);
		const filled = expandDef({ params: ['hp', 'item'], arc }, { hp: 5, item: 'Bread' }, verbs);
		assert.equal(filled[0].args.until, 'me.hp > 5 && isNear(me, Bread)');
		assert.equal(filled[1].args.text, 'Bring the item, {Bread}!');
		assert.equal(filled[1].args.to, 'Bread');
	});
});

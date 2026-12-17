import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { lowerFirst, pascalCase, sameWords, upperFirst, wordsOf } from './text.js';

describe('wordsOf', () => {
	it('reads a name or line as its words, however cased, joined, spaced or punctuated', () => {
		for (const text of ['NightGuild', 'night-guild', 'Night  Guild.', ' night_guild ']) {
			assert.equal(wordsOf(text), 'night guild', text);
		}
		assert.equal(wordsOf('Guard2'), 'guard 2');
		assert.equal(wordsOf('Hverfisgötu 12!'), 'hverfisgötu 12');
	});

	it('keeps numbers apart where they were written apart', () => {
		assert.equal(wordsOf('1,2,3'), '1 2 3');
		assert.equal(wordsOf('12/3'), '12 3');
		assert.equal(sameWords('1,2,3', '12/3'), false);
	});
});

describe('pascalCase', () => {
	it('joins a name\'s words into one of letters and digits', () => {
		for (const name of ['iron gate', 'iron_gate', 'iron-gate']) {
			assert.equal(pascalCase(name), 'IronGate', name);
		}
		assert.equal(pascalCase("Traveler's pack"), 'TravelersPack');
		assert.equal(pascalCase('St. Brigid\u2019s well 2'), 'StBrigidsWell2');
	});
});

describe('upperFirst and lowerFirst', () => {
	it('change only the first letter', () => {
		assert.equal(upperFirst('iron gate'), 'Iron gate');
		assert.equal(lowerFirst('IronGate'), 'ironGate');
		assert.equal(upperFirst(''), '');
	});
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MapHistory } from './MapHistory.js';

describe('MapHistory', () => {
	it('goes back to a commit by the keys that differ, a key unknown then as it was before its first change', () => {
		const history = new MapHistory(8);
		history.commit({ Wall1: { before: null, after: { at: 1 } } }, 1, ['made Wall1']);
		history.commit({ Wall2: { before: null, after: { at: 2 } }, Tree: { before: 'oak', after: null } }, 3, ['made Wall2', 'removed Tree']);
		history.commit({ Wall1: { before: { at: 1 }, after: { at: 5 } } }, 4, ['moved Wall1']);
		assert.deepEqual(history.valuesAt(1), { Wall1: { at: 1 }, Wall2: null, Tree: 'oak' });
		assert.deepEqual(history.valuesAt(3), {});
		assert.equal(history.journalAt(2), 3);
		assert.deepEqual(history.rows(), ['1: made Wall1', '2: made Wall2, removed Tree', '3: moved Wall1']);
	});

	it('keeps as many commits as it is told, drops those after a reset, and reads back from its save', () => {
		const history = new MapHistory(2);
		for (const n of [1, 2, 3]) {
			history.commit({ Well: { before: n - 1, after: n } }, n, [`moved Well ${n}`]);
		}
		assert.deepEqual(history.numbers, [2, 3]);
		assert.equal(history.valuesAt(1), undefined);
		history.dropAfter(2);
		const loaded = MapHistory.fromJSON(JSON.parse(JSON.stringify(history.toJSON())), 2);
		assert.deepEqual(loaded.numbers, [2]);
		assert.equal(loaded.commit({ Well: { before: 2, after: 9 } }, 4, []), 4, 'numbers go on from the save');
		assert.deepEqual(loaded.valuesAt(2), { Well: 2 });
	});
});

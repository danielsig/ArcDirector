import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { avg, compact, countBy, defined, getOrAdd, groupBy, isEqual, mapValues, maxBy, minBy, partition, pickBy, range, sortBy, sum, sumBy, toMap, uniq, uniqBy } from './collections.js';

describe('collections', () => {
	it('drops only missing values from a list, keeping zero, empty text and false', () => {
		assert.deepEqual(compact([0, undefined, '', null, false, 'a']), [0, '', false, 'a']);
	});

	it('sums and averages, with no mean for nothing', () => {
		assert.equal(sum([1, 2, 3]), 6);
		assert.equal(sumBy([{ n: 2 }, { n: 5 }], (x) => x.n), 7);
		assert.equal(avg([2, 4]), 3);
		assert.equal(avg([]), undefined);
	});

	it('finds the lowest and highest item, the first on a tie', () => {
		const list = [{ id: 'a', n: 2 }, { id: 'b', n: 1 }, { id: 'c', n: 1 }, { id: 'd', n: 3 }];
		assert.equal(minBy(list, (x) => x.n)?.id, 'b');
		assert.equal(maxBy(list, (x) => x.n)?.id, 'd');
		assert.equal(minBy([], () => 0), undefined);
	});

	it('sorts by a key either way, keeping the order of equal keys', () => {
		const list = [{ id: 'a', n: 2 }, { id: 'b', n: 1 }, { id: 'c', n: 2 }];
		assert.deepEqual(sortBy(list, (x) => x.n).map((x) => x.id), ['b', 'a', 'c']);
		assert.deepEqual(sortBy(list, (x) => x.n, 'desc').map((x) => x.id), ['a', 'c', 'b']);
		assert.deepEqual(sortBy(['pear', 'apple'], (x) => x), ['apple', 'pear']);
	});

	it('groups, counts and splits a list by what each item is', () => {
		const words = ['ash', 'oak', 'elm', 'alder'];
		assert.deepEqual([...groupBy(words, (w) => w[0])], [['a', ['ash', 'alder']], ['o', ['oak']], ['e', ['elm']]]);
		assert.deepEqual([...countBy(words, (w) => w.length)], [[3, 3], [5, 1]]);
		assert.deepEqual(partition([1, 2, 3, 4], (n) => n % 2 === 0), [[2, 4], [1, 3]]);
	});

	it('keeps each value or key once, the first seen', () => {
		assert.deepEqual(uniq([3, 1, 3, 2, 1]), [3, 1, 2]);
		assert.deepEqual(uniqBy([{ id: 'a', n: 1 }, { id: 'b', n: 1 }, { id: 'c', n: 2 }], (x) => x.n).map((x) => x.id), ['a', 'c']);
	});

	it('counts up to an end that it leaves out', () => {
		assert.deepEqual(range(3), [0, 1, 2]);
		assert.deepEqual(range(2, 5), [2, 3, 4]);
		assert.deepEqual(range(0), []);
	});

	it('maps a list by key, the last item winning a shared key', () => {
		const list = [{ id: 'a', n: 1 }, { id: 'a', n: 2 }];
		assert.equal(toMap(list, (x) => x.id).get('a')?.n, 2);
		assert.equal(toMap(list, (x) => x.id, (x) => x.n * 10).get('a'), 20);
	});

	it('adds a value to a map only when the key has none', () => {
		const map = new Map<string, number[]>();
		getOrAdd(map, 'a', () => []).push(1);
		getOrAdd(map, 'a', () => []).push(2);
		assert.deepEqual(map.get('a'), [1, 2]);
	});

	it('maps and filters the values of an object under the same keys', () => {
		assert.deepEqual(mapValues({ a: 1, b: 2 }, (n, key) => `${key}${n}`), { a: 'a1', b: 'b2' });
		assert.deepEqual(pickBy({ a: 1, b: 2 }, (n) => n > 1), { b: 2 });
		assert.deepEqual(defined({ a: 1, b: undefined, c: null }), { a: 1, c: null });
	});

	it('compares data deeply, in any key order, and other objects by identity', () => {
		assert.equal(isEqual({ a: [1, { b: 2 }], c: 'x' }, { c: 'x', a: [1, { b: 2 }] }), true);
		assert.equal(isEqual({ a: 1 }, { a: 1, b: undefined }), false);
		assert.equal(isEqual([1, 2], [2, 1]), false);
		assert.equal(isEqual(NaN, NaN), true);
		assert.equal(isEqual(new Map([['a', [1]]]), new Map([['a', [1]]])), true);
		assert.equal(isEqual(new Set([1, 2]), new Set([2, 1])), true);
		class Box {
			constructor(public readonly n:number) {}
		}
		assert.equal(isEqual(new Box(1), new Box(1)), false);
		assert.equal(isEqual([1], { 0: 1, length: 1 }), false);
	});
});

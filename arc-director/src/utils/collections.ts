/**
 * Small list, map and object helpers that name what a loop computes, so the reader sees the intent in a word. They are
 * plain functions over any iterable, never a chaining wrapper: arrays already chain.
 */

/** `list` without its `undefined` and `null` entries. Unlike a truthiness filter, it keeps `0`, `''` and `false`. */
export function compact<T>(list:Iterable<T | undefined | null>):T[] {
	const out:T[] = [];
	for (const item of list) {
		if (item !== undefined && item !== null) {
			out.push(item);
		}
	}
	return out;
}

/** The sum of `numbers`; `0` for none. */
export function sum(numbers:Iterable<number>):number {
	let total = 0;
	for (const n of numbers) {
		total += n;
	}
	return total;
}

/** The sum of `value` over `list`; `0` for an empty list. */
export function sumBy<T>(list:Iterable<T>, value:(item:T)=>number):number {
	let total = 0;
	for (const item of list) {
		total += value(item);
	}
	return total;
}

/** The mean of `numbers`, or `undefined` for none. */
export function avg(numbers:Iterable<number>):number | undefined {
	let total = 0;
	let count = 0;
	for (const n of numbers) {
		total += n;
		count++;
	}
	return count > 0 ? total / count : undefined;
}

/** The item of `list` with the lowest `value` (the first on a tie), or `undefined` when the list is empty. */
export function minBy<T>(list:Iterable<T>, value:(item:T)=>number):T | undefined {
	let best:T | undefined;
	let bestValue = Infinity;
	for (const item of list) {
		const v = value(item);
		if (best === undefined || v < bestValue) {
			best = item;
			bestValue = v;
		}
	}
	return best;
}

/** The item of `list` with the highest `value` (the first on a tie), or `undefined` when the list is empty. */
export function maxBy<T>(list:Iterable<T>, value:(item:T)=>number):T | undefined {
	return minBy(list, (item) => -value(item));
}

/** A new array of `list`, ordered by `key` (lowest first, or highest with `'desc'`); equal keys keep their order. */
export function sortBy<T>(list:Iterable<T>, key:(item:T)=>number | string, order:'asc' | 'desc' = 'asc'):T[] {
	const sign = order === 'asc' ? 1 : -1;
	return [...list]
		.map((item) => ({ item, key: key(item) }))
		.sort((a, b) => (a.key < b.key ? -sign : a.key > b.key ? sign : 0))
		.map(({ item }) => item);
}

/** The items of `list` under their `key`, each group in list order. */
export function groupBy<T, K>(list:Iterable<T>, key:(item:T)=>K):Map<K, T[]> {
	const groups = new Map<K, T[]>();
	for (const item of list) {
		getOrAdd(groups, key(item), () => []).push(item);
	}
	return groups;
}

/** How many items of `list` have each `key`. */
export function countBy<T, K>(list:Iterable<T>, key:(item:T)=>K):Map<K, number> {
	const counts = new Map<K, number>();
	for (const item of list) {
		const k = key(item);
		counts.set(k, (counts.get(k) ?? 0) + 1);
	}
	return counts;
}

/** The items of `list` that pass `test`, and those that do not, each in list order. */
export function partition<T, S extends T>(list:Iterable<T>, test:(item:T)=>item is S):[S[], Exclude<T, S>[]];
export function partition<T>(list:Iterable<T>, test:(item:T)=>boolean):[T[], T[]];
export function partition<T>(list:Iterable<T>, test:(item:T)=>boolean):[T[], T[]] {
	const pass:T[] = [];
	const fail:T[] = [];
	for (const item of list) {
		(test(item) ? pass : fail).push(item);
	}
	return [pass, fail];
}

/** `list` with each value once, in the order first seen. */
export function uniq<T>(list:Iterable<T>):T[] {
	return [...new Set(list)];
}

/** `list` with one item per `key`, the first of each, in list order. */
export function uniqBy<T, K>(list:Iterable<T>, key:(item:T)=>K):T[] {
	const seen = new Set<K>();
	const out:T[] = [];
	for (const item of list) {
		const k = key(item);
		if (!seen.has(k)) {
			seen.add(k);
			out.push(item);
		}
	}
	return out;
}

/** The whole numbers from `0` up to `end`, or from `start` up to `end`, `end` left out: `range(3)` is `[0, 1, 2]`. */
export function range(end:number):number[];
export function range(start:number, end:number):number[];
export function range(startOrEnd:number, end?:number):number[] {
	const start = end === undefined ? 0 : startOrEnd;
	const stop = end ?? startOrEnd;
	const out:number[] = [];
	for (let i = start; i < stop; i++) {
		out.push(i);
	}
	return out;
}

/** The items of `list` by their `key` (the last item wins a shared key), as themselves or as their `value`. */
export function toMap<T, K>(list:Iterable<T>, key:(item:T)=>K):Map<K, T>;
export function toMap<T, K, V>(list:Iterable<T>, key:(item:T)=>K, value:(item:T)=>V):Map<K, V>;
export function toMap<T, K, V>(list:Iterable<T>, key:(item:T)=>K, value?:(item:T)=>V):Map<K, T | V> {
	const map = new Map<K, T | V>();
	for (const item of list) {
		map.set(key(item), value ? value(item) : item);
	}
	return map;
}

/** The value `map` holds at `key`, first adding the one `create` makes when there is none. */
export function getOrAdd<K, V>(map:Map<K, V>, key:K, create:()=>V):V;
export function getOrAdd<K extends object, V>(map:WeakMap<K, V>, key:K, create:()=>V):V;
export function getOrAdd<K extends object, V>(map:Map<K, V> | WeakMap<K, V>, key:K, create:()=>V):V {
	if (map.has(key)) {
		return map.get(key) as V;
	}
	const value = create();
	map.set(key, value);
	return value;
}

/** `object` with each value replaced by what `value` makes of it, under the same keys. */
export function mapValues<K extends string, V, U>(object:{ readonly [k in K]:V }, value:(v:V, key:K)=>U):{ [k in K]:U } {
	const out = {} as { [k in K]:U };
	for (const key of Object.keys(object) as K[]) {
		out[key] = value(object[key], key);
	}
	return out;
}

/** `object` with only the entries that pass `test`. */
export function pickBy<T extends object>(object:T, test:(value:T[keyof T], key:keyof T & string)=>boolean):Partial<T> {
	const out:Partial<T> = {};
	for (const key of Object.keys(object) as (keyof T & string)[]) {
		if (test(object[key], key)) {
			out[key] = object[key];
		}
	}
	return out;
}

/** `object` without its `undefined` values, so spreading it over defaults keeps the defaults it leaves out. */
export function defined<T extends object>(object:T):Partial<T> {
	return pickBy(object, (value) => value !== undefined);
}

/**
 * Whether `a` and `b` hold the same data: equal primitives (`NaN` equals `NaN`), or arrays, plain objects, maps or sets
 * whose contents are equal in turn. Object keys may come in any order; a key holding `undefined` differs from no key.
 * Other objects are equal only to themselves.
 */
export function isEqual(a:unknown, b:unknown):boolean {
	if (Object.is(a, b) || a === b) {
		return true;
	}
	if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
		return false;
	}
	if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) {
		return false;
	}
	if (Array.isArray(a)) {
		const other = b as unknown[];
		return a.length === other.length && a.every((item, i) => isEqual(item, other[i]));
	}
	if (a instanceof Map) {
		const other = b as Map<unknown, unknown>;
		return a.size === other.size && [...a].every(([key, value]) => other.has(key) && isEqual(value, other.get(key)));
	}
	if (a instanceof Set) {
		const other = b as Set<unknown>;
		return a.size === other.size && [...a].every((item) => other.has(item));
	}
	if (Object.getPrototypeOf(a) !== Object.prototype && Object.getPrototypeOf(a) !== null) {
		return false;
	}
	const keys = Object.keys(a);
	const record = a as { readonly [key:string]:unknown };
	const otherRecord = b as { readonly [key:string]:unknown };
	return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && isEqual(record[key], otherRecord[key]));
}

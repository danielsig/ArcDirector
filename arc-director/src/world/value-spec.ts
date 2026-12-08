import type { Scalar } from '../json.js';

/**
 * What a value may be and how a model reads and writes it: a number in a range, one of its named options, `true` or
 * `false`, or a type of the game's own read with its `parse`. A dial (`withDials`) and an item's value
 * (`ItemBehavior.state`) are each one.
 */
export interface ValueSpec<T = Scalar> {
	min?:number;
	max?:number;
	/** What a number snaps to, from `min` (or 0): `1` for whole numbers. */
	step?:number;
	options?:readonly string[];
	/** A model's text as a value, or none to refuse it. Needed for a type of the game's own; else numbers, options and true or false are read. */
	parse?(text:string):T | undefined;
	/** The value in words, as a model reads it; none where there is nothing to say. */
	show?(value:T):string | undefined;
	/** What it may be, as a refusal says it (`a time like 18:30`). Default: the range, the options, or true or false. */
	takes?:string;
	help?:string;
}

/** The words that turn a switch on or off. */
const SWITCH = new Map([['true', true], ['on', true], ['yes', true], ['false', false], ['off', false], ['no', false]]);

/** `n` snapped to `spec`'s step, from `min` (or 0). */
function snap(spec:ValueSpec<unknown>, n:number):number {
	const base = spec.min ?? 0;
	// Rounded to 12 digits, so steps of 0.1 do not land on 0.30000000000000004.
	return spec.step ? Number((base + Math.round((n - base) / spec.step) * spec.step).toPrecision(12)) : n;
}

/** `n` snapped to `spec`'s step and kept within its range. */
export function snapValue(spec:ValueSpec<unknown>, n:number):number {
	return Math.min(spec.max ?? Infinity, Math.max(spec.min ?? -Infinity, snap(spec, n)));
}

/**
 * `text` as a value `spec` takes, read as a value like `now` is: `true` or `false` where `now` is a boolean, one of its
 * options, or a number in its range snapped to its step; none for anything else (an empty `text` too).
 */
export function parseValue(spec:ValueSpec<unknown>, text:string, now:unknown):Scalar | undefined {
	if (typeof now === 'boolean') {
		return SWITCH.get(text.toLowerCase());
	}
	if (spec.options) {
		return spec.options.includes(text) ? text : undefined;
	}
	const value = snap(spec, text.trim() === '' ? NaN : Number(text));
	return Number.isFinite(value) && value >= (spec.min ?? -Infinity) && value <= (spec.max ?? Infinity) ? value : undefined;
}

/** What `spec` takes, as a refusal says it, for a value like `now`. */
export function valueTakes(spec:ValueSpec<unknown>, now:unknown):string {
	const options = spec.options ?? [];
	return spec.takes ?? (typeof now === 'boolean' ? 'true or false'
		: options.length > 0 ? [options.slice(0, -1).join(', '), options.at(-1)].filter(Boolean).join(' or ')
			: `${spec.step === 1 ? 'whole ' : ''}${spec.min ?? '…'} to ${spec.max ?? '…'}`);
}

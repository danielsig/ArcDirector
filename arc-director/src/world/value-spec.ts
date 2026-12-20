import type { VerbArgMap } from '../arc/stock-verbs.js';
import type { JsonValue, Scalar } from '../json.js';

/**
 * What a value may be and how a model reads and writes it: a number in a range, one of its named options, `true` or
 * `false`, a line of text, or a type of the game's own ({@link ValueType}). A dial (`withDials`), an item's value
 * (`ItemBehavior.state`) and a value on a thing (`ThingValues`) are each one.
 */
export interface ValueSpec<T = JsonValue> {
	/** Its type, a row of the value types (`number`, `option`, `switch`, `text`, or the game's own). None: told by its options, else by what it holds now, else a number. */
	type?:string;
	min?:number;
	max?:number;
	/** What a number snaps to, from `min` (or 0): `1` for whole numbers. */
	step?:number;
	options?:readonly string[];
	/** What it holds where nothing set it. Default: its type's rest. */
	start?:T;
	/** A model's text as a value, or none to refuse it; it wins over its type's. */
	parse?(text:string):T | undefined;
	/** The value in words, as a model reads it; none where there is nothing to say. It wins over its type's. */
	show?(value:T):string | undefined;
	/** What it may be, as a refusal says it (`a time like 18:30`). It wins over its type's. */
	takes?:string;
	help?:string;
}

/** A kind of value: how what was written becomes one, how it reads, and what a refusal says it takes. */
export interface ValueType<T extends JsonValue = JsonValue> {
	/** What one is declared with where a model writes it: `slider(heat, min=0, max=10)`. */
	args?:VerbArgMap;
	/** What one is, as the help line of a row that holds one ends: `from min to max`. */
	help?:string;
	/** Whether its value is prose a mind writes, which may name anyone: kept in ids, and shown in each reader's names. */
	isProse?:boolean;
	/** `written` (what a model wrote, or a game's own value) as a value `spec` takes, or none to refuse it. */
	parse(written:JsonValue, spec:ValueSpec<T>):T | undefined;
	/** The value in words, as a mind and a player read it. Default: as it is. */
	show?(value:T, spec:ValueSpec<T>):string;
	/** What it may be, as a refusal says it: `0 to 10`, `a time like 18:30`. */
	takes(spec:ValueSpec<T>):string;
	/** What one is where nothing set it and its spec gives no `start`. */
	rest(spec:ValueSpec<T>):T;
	/** What is wrong with `spec` as declared (`needs min below max`), or none. */
	check?(spec:ValueSpec<T>):string | undefined;
}

/** The most characters a text value holds. */
const MOST_TEXT = 80;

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

/** `options` as a refusal lists them: `off, low or high`. */
function listOptions(options:readonly string[]):string {
	return [options.slice(0, -1).join(', '), options.at(-1)].filter(Boolean).join(' or ');
}

/** The types every director has: a number in a range, one of named options, on or off, and a line of text. */
export const STOCK_VALUE_TYPES = {
	number: {
		args: { min: 'number', max: 'number', step: 'number?', start: 'number?' },
		help: 'from min to max (step=1 for whole numbers)',
		parse: (written, spec) => {
			const n = typeof written === 'number' ? written : typeof written === 'string' && written.trim() !== '' ? Number(written) : NaN;
			const value = snap(spec, n);
			return Number.isFinite(value) && value >= (spec.min ?? -Infinity) && value <= (spec.max ?? Infinity) ? value : undefined;
		},
		takes: (spec) => `${spec.step === 1 ? 'whole ' : ''}${spec.min ?? '…'} to ${spec.max ?? '…'}`,
		rest: (spec) => spec.min ?? 0,
		check: (spec) => ((spec.min ?? -Infinity) < (spec.max ?? Infinity) ? undefined : 'needs min below max'),
	} satisfies ValueType<number>,
	option: {
		args: { options: 'string[]', start: 'string?' },
		help: 'one of its options',
		parse: (written, spec) => (spec.options?.includes(String(written)) ? String(written) : undefined),
		takes: (spec) => listOptions(spec.options ?? []),
		rest: (spec) => spec.options?.[0] ?? '',
		check: (spec) => ((spec.options?.length ?? 0) < 2 ? 'needs options=[a, b], two or more' : undefined),
	} satisfies ValueType<string>,
	switch: {
		args: { start: 'bool?' },
		help: 'on or off',
		parse: (written) => (typeof written === 'boolean' ? written : SWITCH.get(String(written).toLowerCase())),
		show: (on) => (on ? 'on' : 'off'),
		takes: () => 'on or off',
		rest: () => false,
	} satisfies ValueType<boolean>,
	text: {
		args: { start: 'text?' },
		help: 'a line of text',
		isProse: true,
		parse: (written) => (typeof written === 'object' ? undefined : String(written).slice(0, MOST_TEXT)),
		show: (text) => `"${text}"`,
		takes: () => 'a line of text',
		rest: () => '',
	} satisfies ValueType<string>,
} as const satisfies { [type:string]:ValueType };

/** The type of a value `spec` declares none of, by what it is: one of its options, a switch while it holds `true` or `false`, else a number. */
export function inferType(spec:ValueSpec<unknown>, now:unknown):string {
	return spec.type ?? (typeof now === 'boolean' ? 'switch' : spec.options ? 'option' : 'number');
}

/** The stock type `spec` is, holding a value like `now`. */
function stockType(spec:ValueSpec<unknown>, now:unknown):ValueType {
	return STOCK_VALUE_TYPES[inferType(spec, now) as keyof typeof STOCK_VALUE_TYPES] as ValueType;
}

/**
 * `text` as a value `spec` takes, read as a value like `now` is: `true` or `false` where `now` is a boolean, one of its
 * options, or a number in its range snapped to its step; none for anything else (an empty `text` too).
 */
export function parseValue(spec:ValueSpec<unknown>, text:string, now:unknown):Scalar | undefined {
	return stockType(spec, now).parse(text, spec as ValueSpec) as Scalar | undefined;
}

/**
 * What `spec` takes, as a refusal says it, for a value like `now`: `true or false` for one holding a boolean, as a value
 * shown as it is reads.
 */
export function valueTakes(spec:ValueSpec<unknown>, now:unknown):string {
	return spec.takes ?? (typeof now === 'boolean' ? 'true or false' : stockType(spec, now).takes(spec as ValueSpec));
}

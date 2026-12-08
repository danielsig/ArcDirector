import { EFFECT_ITEM } from '../arc/validate.js';
import { evaluate, scalarVal } from '../expr/eval.js';
import { isTruthy, SampleCache, type Catalog, type ExprVal } from '../expr/expr-types.js';
import { buildCatalog, dummyEntity } from '../expr/natives.js';
import type { Scalar } from '../json.js';
import { snapValue, type ValueSpec } from './value-spec.js';

/**
 * A copy's values that differ from its type's start values (`ItemBehavior.state`), and `at`, the game time they were
 * last worked out, where any of them changes over time. The game keeps it on its own item, through every move, split
 * and save; the library declares what it holds.
 */
export interface ItemState { readonly [name:string]:Scalar }

/** One value every copy of an item type keeps (`ItemBehavior.state`). */
export interface ItemValue<T extends Scalar = Scalar> extends ValueSpec<T> {
	/** What a new copy has. */
	start:T;
	/** What a number gains each game second, worked out when it is read: nothing ticks. Kept within `min` and `max`. */
	rate?:number;
	/** A watch over the copy's own values (`item.leaking`): `rate` applies only while it holds. */
	while?:string;
}

/** The name in an {@link ItemState} of the game time its values were last worked out. No value may take it. */
export const STATE_AT = 'at';

/** The value an effect's `consumes` takes from. */
export const REMAINING = 'remaining';

/** How much of a copy is left, as its holder reads it: the nearest of these. */
const LEFT_WORDS:readonly [number, string][] = [[0.1, 'a little left'], [0.25, 'a quarter left'], [1 / 3, 'a third left'], [0.5, 'half left'], [2 / 3, 'two thirds left'], [0.75, 'three quarters left'], [0.9, 'nearly all left']];

/** `remaining`, as a type whose effects consume has it unless it declares its own: `half left`, `used up`. */
export const REMAINING_VALUE:ItemValue = {
	start: 1,
	min: 0,
	show: (left) => (Number(left) >= 1 ? undefined : Number(left) <= 0 ? 'used up' : LEFT_WORDS.reduce((best, row) => (Math.abs(row[0] - Number(left)) < Math.abs(best[0] - Number(left)) ? row : best))[1]),
};

/** What a `while` is read against: no one, the copy's values bound as `item`. */
let bare:Catalog | undefined;

/** Whether two copies hold the same values, as stored: what may stack. No state is the same as an empty one. */
export function isSameState(a:ItemState | undefined, b:ItemState | undefined):boolean {
	const [x, y] = [a ?? {}, b ?? {}];
	const keys = Object.keys(x);
	return keys.length === Object.keys(y).length && keys.every((key) => Object.hasOwn(y, key) && x[key] === y[key]);
}

/**
 * Every value `values` declares of a copy that holds `state`, as it is at game time `now`: its start value where `state`
 * has none, and one with a `rate` worked out from the copy's stamp (`at`; none, since time 0) while its `while` holds,
 * within its range.
 */
export function stateNow(values:ReadonlyMap<string, ItemValue>, state:ItemState | undefined, now:number):ItemState {
	const kept:{ [name:string]:Scalar } = Object.fromEntries([...values].map(([name, value]) => [name, state?.[name] ?? value.start]));
	const since = now - Number(state?.[STATE_AT] ?? 0);
	bare ??= buildCatalog({ me: dummyEntity(EFFECT_ITEM), others: [], items: [], cache: new SampleCache() });
	const rated = [...values].filter(([name, value]) => value.rate && typeof kept[name] === 'number' && (!value.while || isTruthy(evaluate(value.while, bare!, new Map([[EFFECT_ITEM, entityOf(kept)]])).value)));
	for (const [name, value] of rated) {
		kept[name] = Math.min(value.max ?? Infinity, Math.max(value.min ?? -Infinity, Number(kept[name]) + value.rate! * since));
	}
	return kept;
}

/**
 * `next`, every value `values` declares of a copy, as the game stores it at game time `now`: each number snapped to its
 * step within its range, those equal to their start left out, and stamped `at` where any value changes over time.
 */
export function storedState(values:ReadonlyMap<string, ItemValue>, next:ItemState, now:number):ItemState {
	const stored = Object.fromEntries([...values].map(([name, value]):[string, Scalar] => [name, typeof next[name] === 'number' ? snapValue(value, Number(next[name])) : next[name]]).filter(([name, kept]) => kept !== values.get(name)!.start));
	return [...values.values()].some((value) => value.rate) ? { ...stored, [STATE_AT]: now } : stored;
}

/**
 * A copy whose values are `values`, as a watch reads it (`item.charges`, `Lantern.oil`): those are all its fields, and
 * reading one it lacks is a misuse that names them.
 */
export function entityOf(values:ItemState, id = EFFECT_ITEM):ExprVal {
	return { kind: 'entity', value: dummyEntity(id, { fields: Object.fromEntries(Object.entries(values).map(([name, value]) => [name, scalarVal(value)])), sealed: true }) };
}

import { firstStep, isArc, verbsInside, type Arc, type Step, type StepArg } from './arc-types.js';
import { argKind, type VerbRegistry, type VerbSpec } from './stock-verbs.js';
import { parse } from '../expr/expr-parse.js';
import { PICK_FUNCTION, type Ast } from '../expr/expr-types.js';
import { splitTop } from './tool-syntax.js';

/**
 * `choose(goal, name=arc, …)`: a System One model picks one arc by name. Every arg but `goal` is a choice;
 * a bare arc is named after its verb and first word arg (`follow(Raider)` is `follow_Raider`).
 */

/** Names no choice may take. `until` is reserved so a spec's `choose` and the verb read alike. */
export const CHOICE_RESERVED:readonly string[] = ['goal', 'until'];

/** The fewest choices a mind's `choose` may have, unless its `minChoices` says otherwise: models left alone write one or two. */
export const DEFAULT_MIN_CHOICES = 3;

/** The fewest choices a `choose` should have, and the most it may have where there is a limit. */
export interface ChoiceCount {
	min:number;
	max?:number;
}

/**
 * The fewest and most choices a `choose` of `count` holds, at least one, and the most winning over the fewest, as the
 * validator reads them. Throws for a most below one, which no `choose` can meet.
 */
export function choiceRange(count:ChoiceCount):ChoiceCount {
	if (count.max !== undefined && !(count.max >= 1)) {
		throw new Error(`a choose takes one choice or more, not at most ${count.max}`);
	}
	return { min: Math.max(1, Math.min(count.min, count.max ?? Infinity)), ...count.max === undefined ? {} : { max: count.max } };
}

/** Jev's cap on criteria in one question. */
export const MAX_CHOICES = 255;

const CHOICE_NAME = /^[A-Za-z_]\w*$/;

export function isChoiceName(name:string):boolean {
	return CHOICE_NAME.test(name) && !CHOICE_RESERVED.includes(name);
}

/** Its choices by name, in the order written. */
export function choicesOf(step:Step):{ [choice:string]:Arc } {
	const out:{ [choice:string]:Arc } = {};
	for (const [key, value] of Object.entries(step.args)) {
		if (!CHOICE_RESERVED.includes(key) && isArc(value)) {
			out[key] = value;
		}
	}
	return out;
}

/** `go_to(EastGate) && wait()` is `go_to_EastGate`; `wait()` is `wait`. */
export function deriveChoiceName(arc:Arc):string {
	const step = firstStep(arc);
	if (!step) {
		return 'choice';
	}
	const word = Object.values(step.args).find((v):v is string => typeof v === 'string');
	const tail = word?.replace(/\W+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24);
	return tail ? `${step.verb}_${tail}` : step.verb;
}

/** Seconds the extra choice waits when a `choose` was given only one. */
const LONE_WAIT_SECONDS = 0.5;

/**
 * A `choose` with one choice also offers a short wait, so it can stand instead of failing when that choice
 * cannot run. Two or more choices are left as written.
 */
export function withLoneWait(choices:{ [choice:string]:Arc }):{ [choice:string]:Arc } {
	if (Object.keys(choices).length !== 1) {
		return choices;
	}
	const name = freeChoiceName('wait', new Set(Object.keys(choices)));
	const wait:Step = { verb: 'wait', args: { seconds: LONE_WAIT_SECONDS }, granted: true };
	return { ...choices, [name]: [wait] };
}

/** `base`, or `base_2`, `base_3`, … when `taken` already holds it. */
export function freeChoiceName(base:string, taken:ReadonlySet<string>):string {
	let name = base;
	for (let n = 2; taken.has(name) || CHOICE_RESERVED.includes(name); n++) {
		name = `${base}_${n}`;
	}
	return name;
}

/** A list a step's arg is to be picked from: the list as written, and how many of it. */
export interface PickSlot {
	/** The list as written (`others.filter("enemy")`, `Customer`), without the {@link PICK_FUNCTION} around it. */
	list:string;
	count:number;
}

/**
 * The list `value` marks to pick from with {@link PICK_FUNCTION} (`pick(Customer)`, `pick(Guard, 2)`), in any arg;
 * else, in an arg that takes one thing (an `id` arg, not a verb's group arg), the value itself, one of it. Undefined
 * for any other arg, which takes several: a list there means all of it. Whether it holds several is for its view of
 * the world to say.
 */
export function pickSlot(spec:VerbSpec | undefined, key:string, value:StepArg):PickSlot | undefined {
	if (typeof value !== 'string' || !value.trim()) {
		return undefined;
	}
	const marked = markedList(value);
	if (marked) {
		return marked;
	}
	return argKind(spec, key) === 'id' && key !== spec?.groupArg ? { list: value.trim(), count: 1 } : undefined;
}

/** `pick(list)` or `pick(list, n)` as its list and count; undefined for anything else. */
function markedList(value:string):PickSlot | undefined {
	const text = value.trim();
	if (!text.startsWith(`${PICK_FUNCTION}(`) || !text.endsWith(')')) {
		return undefined;
	}
	let ast:Ast;
	try {
		ast = parse(text).ast;
	}
	catch {
		return undefined;
	}
	if (ast.type !== 'call' || ast.callee.type !== 'ident' || ast.callee.name !== PICK_FUNCTION || ast.args.length < 1 || ast.args.length > 2) {
		return undefined;
	}
	const count = ast.args[1];
	const n = count?.type === 'lit' && count.value.kind === 'number' ? Math.floor(count.value.value) : count ? 0 : 1;
	if (n < 1) {
		return undefined;
	}
	const inner = text.slice(PICK_FUNCTION.length + 1, -1);
	return { list: (count ? splitTop(inner).slice(0, -1).join(',') : inner).trim(), count: n };
}

/**
 * `arc` with every arg that picks from a list in `fills` (by {@link pickSlot}, the list as written) given what it came
 * to: an id or a name for one, a list of them for more. Nested arcs too; anything else as it was.
 */
export function aimArc(arc:Arc, verbs:VerbRegistry, fills:{ readonly [list:string]:string | string[] }):Arc {
	return arc.map((step) => {
		const spec = verbs.get(step.verb);
		const args = { ...step.args };
		for (const [key, value] of Object.entries(args)) {
			if (isArc(value)) {
				args[key] = aimArc(value, verbsInside(step, verbs, key), fills);
				continue;
			}
			const slot = pickSlot(spec, key, value);
			if (slot && Object.hasOwn(fills, slot.list)) {
				args[key] = fills[slot.list];
			}
		}
		return { ...step, args };
	});
}

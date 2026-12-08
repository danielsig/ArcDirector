import { firstStep, isArc, type Arc, type Step } from './arc-types.js';

/**
 * `choose(goal, name=arc, …)`: a System One model picks one arc by name. Every arg but `goal` is a choice;
 * a bare arc is named after its verb and first word arg (`follow(Raider)` is `follow_Raider`).
 */

/** Names no choice may take. `until` is reserved so a spec's `choose` and the verb read alike. */
export const CHOICE_RESERVED:readonly string[] = ['goal', 'until'];

/** The fewest choices a mind's `choose` may have, unless its `minChoices` says otherwise: models left alone write one or two. */
export const DEFAULT_MIN_CHOICES = 3;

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

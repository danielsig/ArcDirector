import { namedText, namingText, readTextWithIDs, type NamingText } from '../character/text-with-ids.js';
import type { JsonValue } from '../json.js';
import type { RestsOn } from '../memory/store.js';
import { constraintAt, type ArgPath } from './constraints.js';
import { isRecord } from '../json.js';
import { argKind, argOf, CHOOSE_VERB, GROUP_VERB, IF_VERB, INSTEAD_VERB, WHILE_ARG, type VerbRegistry } from './stock-verbs.js';
import { isEqual } from '../utils/collections.js';

/**
 * Whether the step after this one runs, judged by how this one went: `if_ok` (`&&`) only when it succeeded,
 * `always` (`;`) whatever happened, `if_failed` (`||`) only when it failed. Steps a join does not run are skipped as
 * JavaScript skips them: `&&` binds tighter than `||`, and `;` is lowest.
 */
export type Join = 'if_ok' | 'always' | 'if_failed';

/** How many of each item. The currency (`withMind({ currency })`) is an item like any other. */
export type CountMap = { [key:string]:number };

export function isCountMap(v:unknown):v is CountMap {
	return isRecord(v) && Object.values(v).every((n) => typeof n === 'number' && Number.isFinite(n));
}

export type StepArg = string | number | boolean | string[] | CountMap | Arc;

export interface Step {
	verb:string;
	args:{ [arg:string]:StepArg };
	/** How this step's result gates the next one. Missing: `if_ok`. Ignored on the last step. */
	then?:Join;
	/** Run this step even when the kit does not list its verb. */
	granted?:boolean;
	/**
	 * `let name = step`: the name later steps of its arc read its result by, as a watch would a binding: true or false,
	 * or a query's value. A name belongs to its program, as a JavaScript `var` does: a later `let` of it gives a new value, and it is visible after its block.
	 */
	let?:string;
}

/** Steps in order. A group is the step `{ verb: 'group', args: { arc } }`, written `( … )`. */
export type Arc = Step[];

/**
 * How a step or an arc went. `ok`: done. `failed`: it did not happen. `stopped`: its program was replaced, or the
 * reaction it ran in was stopped; it ends every chain it is in. A step a reaction cuts short has no result: it is
 * suspended, and goes on once the reaction is done.
 */
export type ArcStatus = 'ok' | 'failed' | 'stopped';

export interface ArcResult {
	status:ArcStatus;
	/** Why, naming characters and things by id ({@link NamingText}): each mind reads it in its own names. */
	reason?:NamingText;
	verb?:string;
	/**
	 * What the step made or found, by ID: one, or a list. A `let` on the step keeps it by its name from then on
	 * (`let guards = spawn(Guard, count=3)`, then `command(who=guards[1], …)` for the second). Most steps give none.
	 */
	value?:string | string[];
	/** The character, thing or place this step found no way to reach. */
	unreachable?:string;
	/** What stood in its way, by id, cheapest to get past first: the things a host named as blocking (`Passage.by`). */
	blockedBy?:string[];
	/** It failed for now, and going round again may go otherwise (the target moved): a `loop` does not stop at it. */
	retry?:boolean;
	/** The fact it is true only while it is so: its mind's memory of it goes once it is not (`MemoryRecord.restsOn`). */
	restsOn?:RestsOn;
	/** It failed, and what the steps joined to it with `&&` made was taken back with it: those steps stand no more. */
	isChainTakenBack?:boolean;
	/** The arc arg it ran directly in, where that is not its program's own root (`loop.arc`, `go_to.while`, `group.arc`). */
	inside?:ArgPath;
}

/** An {@link ArcResult} as a save keeps it. */
export interface ArcResultJSON extends Omit<ArcResult, 'reason'> { reason?:JsonValue }

/** `result` as a save keeps it: a reason that names anyone keeps them by id. */
export function resultToJSON(result:ArcResult):ArcResultJSON {
	return { ...result, reason: typeof result.reason === 'function' ? namedText(result.reason) : result.reason };
}

/** A saved result read back. */
export function resultFromJSON({ reason, ...result }:ArcResultJSON):ArcResult {
	const text = reason === undefined ? undefined : readTextWithIDs(reason);
	return { ...result, ...text ? { reason: text.length === 1 ? text[0] : namingText(text) } : {} };
}

/**
 * Why an arc is refused, the text of the reply it is about (`at`) when one piece of it is at fault, and the arg that
 * holds it (`wait.until`), where one does.
 */
export class ArcError extends Error {
	constructor(message:string, public readonly at?:string, public readonly arg?:ArgPath) {
		super(message);
		this.name = 'ArcError';
	}
}

/** A well-formed arc the world rules out: a step that already failed and still would, or a line to someone out of earshot with no way to them. */
export class BlockedArcError extends ArcError {
	constructor(message:string, at?:string, arg?:ArgPath) {
		super(message, at, arg);
		this.name = 'BlockedArcError';
	}
}

export const JOINS:readonly Join[] = ['if_ok', 'always', 'if_failed'];

export const JOIN_SYMBOL:Record<Join, string> = {
	'if_ok': '&&',
	always: ';',
	'if_failed': '||',
};

export const SYMBOL_JOIN:{ [key:string]:Join } = {
	'&&': 'if_ok',
	';': 'always',
	'||': 'if_failed',
};

/** A non-empty list of steps. `[]` and `string[]` are not arcs. */
export function isArc(v:unknown):v is Arc {
	return Array.isArray(v) && v.length > 0 && v.every((step) => isRecord(step) && typeof step.verb === 'string' && isRecord(step.args));
}

/** The arc a group step holds, or undefined for any other step. */
export function groupArc(step:Step):Arc | undefined {
	return step.verb === GROUP_VERB && isArc(step.args.arc) ? step.args.arc : undefined;
}

/**
 * Whether `step`'s arc arg `key` (any, without one) is part of the program it is in, as a group's, an `if`'s, an
 * `instead`'s and a `while`'s are, not handed on (a loop, a law, an order).
 */
export function opensArc(step:Step, key?:string):boolean {
	return step.verb === GROUP_VERB || step.verb === IF_VERB || step.verb === INSTEAD_VERB || key === WHILE_ARG;
}

/** Whether `step`'s arc arg `key` runs in the program its step is in, with its names: `opensArc`'s, and a `loop`'s, a `when`'s and a `choose`'s. */
export function runsInProgram(step:Step, key:string):boolean {
	return opensArc(step, key) || step.verb === 'loop' || step.verb === 'when' || step.verb === CHOOSE_VERB;
}

/** Whether `step` hands its arc on to others, who run it as their own: an order (`command`). */
export function isOrder(step:Step):boolean {
	return step.verb === 'command';
}

/** The first step to run, looking inside a leading group or `instead`. */
export function firstStep(arc:Arc):Step | undefined {
	const first = arc[0];
	const inner = first?.verb === GROUP_VERB || first?.verb === INSTEAD_VERB ? first.args.arc : undefined;
	return isArc(inner) ? firstStep(inner) : first;
}

/**
 * `arc` with each `instead { … }` at its root opened in place, its steps where it stood, the last joined to the next as
 * it was, or undefined when it has none: a reply that replaces its writer's own program under way.
 */
export function insteadOf(arc:Arc):Arc | undefined {
	if (!arc.some((step) => step.verb === INSTEAD_VERB)) {
		return undefined;
	}
	return arc.flatMap((step) => {
		if (step.verb !== INSTEAD_VERB || !isArc(step.args.arc)) {
			return [step];
		}
		const inner = step.args.arc;
		return step.then === undefined ? inner : [...inner.slice(0, -1), { ...inner.at(-1)!, then: step.then }];
	});
}

/** Every step in order, groups opened. Arcs held in args (`loop`, `when`, a choice) stay closed. */
export function arcSteps(arc:Arc):Step[] {
	return arc.flatMap((step) => {
		const inner = groupArc(step);
		return inner ? arcSteps(inner) : [step];
	});
}

/**
 * The verbs `step`'s arc arg `key` may name: a group's, an `if`'s and a `while`'s are this registry's; a block's with a
 * direct list or parts of its own, those it lists ({@link VerbRegistry.block}); any other arc arg's or choice's the full catalog's.
 */
export function verbsInside(step:Step, verbs:VerbRegistry, key:string):VerbRegistry {
	if (opensArc(step, key)) {
		return verbs;
	}
	const spec = verbs.find(step.verb);
	const parts = spec?.args[key]?.parts;
	const direct = constraintAt(spec, key, undefined, step.args).directSubverbs ?? (parts && Object.keys(parts));
	return direct ? verbs.block(direct, parts) : verbs.nested();
}

/**
 * What a step does, without what its `choose` only says: a goal reworded, or a choice renamed, is the same program, and
 * so are the same args in another order. The last step's `then` joins nothing, so it says nothing.
 */
function programKey(arc:Arc):unknown {
	return arc.map((step, i) => {
		const choose = step.verb === 'choose';
		const args = Object.entries(step.args)
			.filter(([key]) => !(choose && key === 'goal'))
			.map(([key, value]) => JSON.stringify([choose ? '' : key, isArc(value) ? programKey(value) : value]))
			.sort();
		return [step.verb, i < arc.length - 1 ? step.then : undefined, step.let, args];
	});
}

/** Whether two arcs are the same program, for all their wording. */
export function sameProgram(a:Arc, b:Arc):boolean {
	return isEqual(programKey(a), programKey(b));
}

/** The steps of `arc` past those `had` holds, each of which stands for one: written twice and held once, a step is left once. */
export function stepsBeyond(had:Arc, arc:Arc):Arc {
	const left = [...had];
	return arc.filter((step) => {
		const at = left.findIndex((one) => sameProgram([one], [step]));
		if (at >= 0) {
			left.splice(at, 1);
		}
		return at < 0;
	});
}

/** Whether `step` is one of `arc`'s, or of an arc inside one of them, at any depth. */
export function holdsStep(arc:Arc, step:Step):boolean {
	return arc.some((one) => one === step || Object.values(one.args).some((value) => isArc(value) && holdsStep(value, step)));
}

/** `visit` each step of `arc` and of every arc inside it, with the registry that step's verb is read from. A group is visited too. */
export function eachStep(arc:Arc, verbs:VerbRegistry, visit:(step:Step, verbs:VerbRegistry)=>void):void {
	for (const step of arc) {
		visit(step, verbs);
		for (const [key, value] of Object.entries(step.args)) {
			if (isArc(value)) {
				eachStep(value, verbsInside(step, verbs, key), visit);
			}
		}
	}
}

function mapCountMap(row:CountMap, map:(text:string, kind:string)=>string):CountMap {
	const out:CountMap = {};
	for (const [name, count] of Object.entries(row)) {
		const id = map(name, 'id');
		out[id] = (out[id] ?? 0) + count;
	}
	return out;
}

/** `arc` with each text arg rewritten by `map(text, kind)`, `kind` being the arg's kind without its `?`. Arcs inside are walked, never rewritten whole. Bundle keys are item ids. */
export function mapArgs(arc:Arc, verbs:VerbRegistry, map:(text:string, kind:string)=>string):Arc {
	return arc.map((step) => {
		const spec = verbs.get(step.verb);
		const args = { ...step.args };
		for (const [key, value] of Object.entries(args)) {
			if (isArc(value)) {
				args[key] = mapArgs(value, verbsInside(step, verbs, key), map);
			}
			else if (typeof value === 'string') {
				args[key] = map(value, argKind(spec, key));
			}
			else if (Array.isArray(value) && argOf(spec, key)?.holdsIDs) {
				args[key] = value.map((word) => (typeof word === 'string' ? map(word, 'id') : word)) as StepArg;
			}
			else if (isCountMap(value)) {
				args[key] = mapCountMap(value, map);
			}
		}
		return { ...step, args };
	});
}

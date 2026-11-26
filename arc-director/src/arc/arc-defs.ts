import { formatArc } from './arc-format.js';
import { ArcError, eachStep, isArc, type Arc, type Step, type StepArg } from './arc-types.js';
import { showIDList } from './id-list.js';
import { argKind, type VerbDef, type VerbRegistry } from './stock-verbs.js';
import { holeSpans } from '../expr/holes.js';
import { mapExpr } from '../mind/ids.js';

/**
 * A runner's own `def` (12 step 10, 14 section 2a): a macro of steps with params (`def fetch(item) { go_to(item) &&
 * pick_up(item) }`), or a named query (`def threats = others.filter(e => e.hostile)`). Non-recursive, so the language
 * stays one whose loop-free arcs halt; the same name replaces.
 */
export interface Def {
	params:readonly string[];
	/** A macro's steps, in ids, its params as written. */
	arc?:Arc;
	/** A named query's expression, read wherever its name is, as a watch's is. */
	query?:string;
}

/** The def a `def` step writes, or undefined when the step writes none. */
export function defOf(step:Step):Def | undefined {
	const params = Array.isArray(step.args.params) ? step.args.params.filter((p):p is string => typeof p === 'string') : [];
	if (isArc(step.args.arc)) {
		return { params, arc: step.args.arc };
	}
	return typeof step.args.query === 'string' && step.args.query.trim() ? { params, query: step.args.query.trim() } : undefined;
}

/** A macro as a verb of its runner's own: its params its args, by position, its steps in its help line. */
export function defVerb(def:Def, verbs:VerbRegistry):VerbDef {
	return {
		args: Object.fromEntries(def.params.map((param) => [param, 'id'])),
		help: `yours: ${formatArc(def.arc ?? [], verbs)}`,
	};
}

/** `verbs` with the macros among `defs` as verbs too, for an arc that calls them. */
export function withDefs(verbs:VerbRegistry, defs:Readonly<Record<string, Def>>):VerbRegistry {
	const macros = Object.entries(defs).filter(([name, def]) => def.arc && !verbs.get(name));
	return macros.length === 0 ? verbs : verbs.plus(Object.fromEntries(macros.map(([name, def]) => [name, defVerb(def, verbs)])));
}

/**
 * A macro's steps for a call: each of its params as the call gave it, wherever it is code: a whole arg, a word of an
 * expression (never a field after a `.`, never in a string literal), or a word in a hole of text. Text's own words
 * stay. Also an arc handed on, its params the names its giver gave it. `read` reads a string arg itself where it can
 * (what it gives is the arg, as it is), and may throw to refuse. A word of an expression that is one of `unset`, names
 * with no value yet, refuses it.
 */
export function expandDef(def:Def, args:Readonly<Record<string, StepArg>>, verbs:VerbRegistry | undefined, read?:(step:Step, key:string, value:string)=>StepArg | undefined, unset?:ReadonlySet<string>):Arc {
	const given = new Map(def.params.flatMap((param):[string, StepArg][] => (args[param] === undefined ? [] : [[param, args[param]]])));
	// The names of an expression, never a field after a `.` (`mapExpr`, as a mind's names are mapped).
	const words = (code:string):string => mapExpr(code, (word) => {
		if (unset?.has(word)) {
			throw new ArcError(`${word} has no value yet`);
		}
		const filled = given.get(word);
		return Array.isArray(filled) ? showIDList(filled as string[]) : typeof filled === 'string' || typeof filled === 'number' || typeof filled === 'boolean' ? String(filled) : word;
	}, false);
	const fill = (value:StepArg, kind:string, s:Step, key:string):StepArg => {
		if (isArc(value)) {
			return value.map(step);
		}
		if (typeof value !== 'string') {
			return value;
		}
		const taken = read?.(s, key, value);
		if (taken !== undefined) {
			return taken;
		}
		const whole = given.get(value);
		if (whole !== undefined) {
			return Array.isArray(whole) && kind !== 'string[]' ? showIDList(whole as string[]) : whole;
		}
		if (kind === 'text' || kind === 'string') {
			let out = '';
			let at = 0;
			for (const hole of holeSpans(value)) {
				out += `${value.slice(at, hole.from)}{${words(hole.code)}}`;
				at = hole.to;
			}
			return out + value.slice(at);
		}
		return words(value);
	};
	const step = (s:Step):Step => ({ ...s, args: Object.fromEntries(Object.entries(s.args).map(([key, value]) => [key, fill(value, argKind(verbs?.find(s.verb), key), s, key)])) });
	return (def.arc ?? []).map(step);
}

/** Whether `name`'s steps would call `name` again, through any of `defs`: a def may not. */
export function callsItself(name:string, arc:Arc, defs:Readonly<Record<string, Def>>, verbs:VerbRegistry):boolean {
	const seen = new Set<string>();
	const reaches = (steps:Arc):boolean => {
		let found = false;
		eachStep(steps, verbs, (s) => {
			if (s.verb === name) {
				found = true;
			}
			else if (defs[s.verb]?.arc && !seen.has(s.verb)) {
				seen.add(s.verb);
				found ||= reaches(defs[s.verb].arc!);
			}
		});
		return found;
	};
	return reaches(arc);
}

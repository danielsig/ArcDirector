import type { JsonSchema } from '../json.js';
import { parse } from '../expr/expr-parse.js';
import type { StepArg } from './arc-types.js';
import type { VerbSpec } from './stock-verbs.js';
import { uniq } from '../utils/collections.js';

/** A rule on one arg the fields of {@link ArgConstraint} cannot say. */
export interface ArgCheck {
	/** Why `value` breaks it, or `undefined` when it is met. */
	check:(value:StepArg)=>string | undefined;
	/** Its words in the verb's help line. */
	help?:string;
	/** Merged into the arg's reply schema, to enforce it there too; it must accept every value `check` does. */
	schema?:JsonSchema;
}

/** What one arg may hold beyond its kind. Declarations only narrow: where several apply, an arg holds what all of them allow. */
export interface ArgConstraint {
	/** `id`, `string`, `text`: the names it may be. */
	names?:readonly string[];
	/** `number` */
	min?:number;
	max?:number;
	integer?:boolean;
	/** `arc`: the only verbs its steps may be (`subverbs`), or every verb but `not`, in the arcs inside it too. */
	subverbs?:readonly string[];
	not?:readonly string[];
	/**
	 * `arc`: the only verbs that stand directly in it, by name: its own `parts`, those of the block it is in, or any verb.
	 * Its own steps are held to this list alone; `subverbs` and `not`, its own and those of the arcs around it, hold again
	 * in the arcs inside its steps.
	 */
	directSubverbs?:readonly string[];
	/** `arc`: the most steps it holds; a group counts as one, and holds as many. */
	maxSteps?:number;
	/** `arc`: how many arcs deep its steps may nest more; 0, none of them holds an arc. */
	depth?:number;
	/** `watch`, `expr`: it must parse as an expression. */
	syntax?:'expr';
	/** Rules of the host's own; every one runs. */
	custom?:readonly ArgCheck[];
}

/**
 * A verb's arg: the one at fault (`wait.until`), or where a step is, the nearest enclosing verb and its arc arg
 * (`law.arc`). As a `whenInside` key, `*.arc` is any verb's.
 */
export type ArgPath = `${string}.${string}`;

type Meet = { [K in keyof ArgConstraint]-?:(a:NonNullable<ArgConstraint[K]>, b:NonNullable<ArgConstraint[K]>)=>ArgConstraint[K] };

const MEET:Meet = {
	names: (a, b) => a.filter((name) => b.includes(name)),
	min: Math.max,
	max: Math.min,
	integer: (a, b) => a || b,
	subverbs: (a, b) => a.filter((verb) => b.includes(verb)),
	not: (a, b) => uniq([...a, ...b]),
	directSubverbs: (a, b) => a.filter((verb) => b.includes(verb)),
	maxSteps: Math.min,
	depth: Math.min,
	syntax: (a) => a,
	custom: (a, b) => [...a, ...b],
};

/** `a` narrowed by `b`, in any order: lists intersect, `not` and `custom` join, the tighter bound wins. */
export function meet<T extends ArgConstraint>(a:T, b:ArgConstraint | undefined):T {
	const met:{ [key:string]:unknown } = {};
	for (const [key, value] of Object.entries(b ?? {})) {
		const rule = MEET[key as keyof Meet] as ((x:unknown, y:unknown)=>unknown) | undefined;
		const was:unknown = a[key as keyof ArgConstraint];
		if (value !== undefined) {
			met[key] = was === undefined || !rule ? value : rule(was, value);
		}
	}
	return { ...a, ...met };
}

function matches(key:string, path:ArgPath):boolean {
	return key === path || key === `*${path.slice(path.indexOf('.'))}`;
}

/**
 * What `spec`'s arg `key` may hold at `path`, its step's other args being `args`: its own constraint, met with each
 * `whenInside` entry for there and each `whenArgIs` entry for what those args say.
 */
export function constraintAt(spec:VerbSpec | undefined, key:string, path?:ArgPath, args:{ readonly [arg:string]:StepArg } = {}):ArgConstraint {
	const inside = path ? Object.entries(spec?.whenInside ?? {}).filter(([at]) => matches(at, path)).map(([, by]) => by[key]) : [];
	const told = toldBy(spec, args).map(({ narrows }) => narrows[key]);
	return [...inside, ...told].reduce<ArgConstraint>((out, c) => meet(out, c), spec?.args[key] ?? {});
}

/** Each of `spec`'s deciding args ({@link VerbDef.whenArgIs}) whose value in `args` narrows others: `type=choices`, and what it narrows. */
function toldBy(spec:VerbSpec | undefined, args:{ readonly [arg:string]:StepArg }):{ said:string; narrows:{ readonly [key:string]:ArgConstraint } }[] {
	return Object.entries(spec?.whenArgIs ?? {}).flatMap(([arg, by]) => {
		const value = args[arg];
		return typeof value === 'string' && Object.hasOwn(by, value) ? [{ said: `${arg}=${value}`, narrows: by[value] }] : [];
	});
}

/** The `arg=value` of each of `spec`'s deciding args in `args` that narrows its arg `key`. */
export function decidersOf(spec:VerbSpec | undefined, key:string, args:{ readonly [arg:string]:StepArg }):string[] {
	return toldBy(spec, args).filter(({ narrows }) => narrows[key]).map(({ said }) => said);
}

/** Whether `path`, the arc a step is directly in, is one of `paths` (`*.arc`: any verb's). None, the root, never is. */
export function within(paths:readonly ArgPath[], path:ArgPath | undefined):boolean {
	return !!path && paths.some((at) => matches(at, path));
}

/** Whether any of `verbs` narrows an arg when written at `path`. */
export function narrowsAt(verbs:readonly VerbSpec[], path:ArgPath):boolean {
	return verbs.some((spec) => Object.keys(spec.whenInside ?? {}).some((at) => matches(at, path)));
}

/** `inside a law` for `law.arc`, `inside any arc` for `*.arc`. */
export function insideOf(path:string):string {
	const verb = path.slice(0, path.indexOf('.'));
	return verb === '*' ? 'inside any arc' : `inside ${/^[aeiou]/.test(verb) ? 'an' : 'a'} ${verb}`;
}

/** What a number may be under `c`: `a whole number`, `at least 1`, `at most 10`. */
function bounds(c:ArgConstraint):string[] {
	return [c.integer && 'a whole number', c.min !== undefined && `at least ${c.min}`, c.max !== undefined && `at most ${c.max}`].filter((part):part is string => !!part);
}

/** Why `value` of arg `key` breaks `c`, said of the arg (`seconds is at most 10`); none when it is met. */
export function argProblem(key:string, value:StepArg, c:ArgConstraint):string | undefined {
	if (typeof value === 'string' && c.names && !c.names.includes(value)) {
		return `${key} is one of ${c.names.join(', ')}; ${value} is not`;
	}
	if (typeof value === 'number' && ((c.integer && !Number.isInteger(value)) || value < (c.min ?? value) || value > (c.max ?? value))) {
		return `${key} is ${bounds(c).join(' and ')}`;
	}
	if (typeof value === 'string' && c.syntax === 'expr') {
		try {
			parse(value);
		}
		catch (err) {
			return `${key}: ${(err as Error).message}`;
		}
	}
	return c.custom?.map((rule) => rule.check(value)).find(Boolean);
}

/** `c` in a verb's help line, after its arg's name (`seconds at most 10`); `''` when it says nothing. Verbs show only as `shown` keeps them. */
export function constraintHelp(key:string, c:ArgConstraint, shown:(verbs:readonly string[])=>readonly string[]):string {
	const only = shown(c.subverbs ?? []).join('/');
	const without = shown(c.not ?? []).join('/');
	const parts = [
		c.names && `one of ${c.names.join('/')}`,
		...bounds(c),
		only && `only ${only}`,
		without && `without ${without}`,
		c.maxSteps !== undefined && `at most ${c.maxSteps} steps`,
		c.depth !== undefined && (c.depth === 0 ? 'with no arc inside' : `nesting at most ${c.depth} deep`),
		...(c.custom ?? []).map((rule) => rule.help),
	].filter(Boolean);
	return parts.length > 0 ? `${key} ${parts.join(' and ')}` : '';
}

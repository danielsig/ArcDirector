import type { Step, StepArg } from './arc-types.js';
import { STOCK_COLLECTIVE_VERB_DEFS, type StockCollectiveVerb } from '../collective/collective-verbs.js';
import { STOCK_GAMEMASTER_VERB_DEFS, type StockGamemasterVerb } from '../character/gamemaster-verbs.js';
import { meet, type ArgConstraint, type ArgPath } from './constraints.js';
import { SayTone } from '../mind/talk.js';
import { Channel, type ChannelTest, type FreeChannels } from './Channel.js';
import { getOrAdd, mapValues } from '../utils/collections.js';

/**
 * `id` is a character, thing or place; the host always receives a real id, even when the model wrote its own name for it
 * or an expression that picks one. `text` is prose: unquoted, it runs to the closing `)` or the next `, key=`.
 * `watch` is a watch-language expression; the host reads it through `RunnerCall.isMet` / `score`.
 * `expr` is any other expression (`units.filter("Archer")`), and `law` a law's name.
 * `bundle` is `{ [item: string]: number }` (how many of each thing). `bool` is `true` or `false`.
 * `scalar` is a number, `true` or `false`, or text as written: what a value is set to (`to=7`, `to=high`).
 * `duration` is how long a step goes on unbroken: `true` to its end, a whole number of rounds (not seconds, as a
 * number is elsewhere), or a time (`10s`).
 * A mind stores every `id`, `watch`, `expr`, `law` and `arc` arg in ids, and shows them to its model in its names. Bundle keys are item ids.
 */
export type VerbArgKind = 'id' | 'id?' | 'string' | 'string?' | 'text' | 'text?' | 'watch' | 'watch?' | 'expr' | 'expr?' | 'law' | 'law?' | 'number' | 'number?' | 'string[]' | 'string[]?' | 'bundle' | 'bundle?' | 'arc' | 'arc?' | 'duration' | 'duration?' | 'bool' | 'bool?' | 'scalar' | 'scalar?';

/**
 * One arg of a verb: its kind, and what it may hold beyond that. `ignoreUnknown`: an `id` that names nothing is no fault
 * of the reply; the verb does without it and says so (`pick_up`'s `from`). `holdsIDs`: a `string[]` whose words may be
 * names, read and shown as an `id`'s are.
 */
export interface ArgSpec extends ArgConstraint {
	kind:VerbArgKind;
	ignoreUnknown?:boolean;
	holdsIDs?:boolean;
	/** `arc`: verbs of its own, written only directly in it (a quest's `ending`, `add_control`'s rows). Without `directSubverbs`, they are all that stands there. */
	parts?:{ readonly [verb:string]:VerbDef };
	/** `arc`: a program another runner runs from its start (a button's block, run by its thing): what goes at the root of an Arc (`command`) stands directly in it. */
	isProgram?:boolean;
}

/** Each arg of a verb, narrowed where the verb is written inside another verb's arc: `{ 'law.arc': { seconds: { max: 10 } } }`. */
export type WhenInside = { readonly [a in ArgPath]:{ readonly [key:string]:ArgConstraint } };

/** Each arg of a verb, narrowed by what one of its args says: `{ type: { choices: { arc: { directSubverbs: ['option'] } } } }`. */
export type WhenArgIs = { readonly [arg:string]:{ readonly [value:string]:{ readonly [key:string]:ArgConstraint } } };

/** Each part's spec, by its def, so every block it stands in reads the one spec. */
const PART_SPECS = new WeakMap<VerbDef, VerbSpec>();

/** Part `name` of a block ({@link ArgSpec.parts}) as a registry holds it; throws where its def would not register. */
function partSpec(name:string, def:VerbDef):VerbSpec {
	return getOrAdd(PART_SPECS, def, () => new VerbRegistry().add(name, def).get(name)!);
}

/** Every part defined in the blocks of `specs`, however deep, each once. */
export function partsIn(specs:readonly VerbSpec[]):VerbSpec[] {
	const found = new Set<VerbSpec>();
	const visit = (spec:VerbSpec):void => {
		for (const arg of Object.values(spec.args)) {
			for (const [name, def] of Object.entries(arg.parts ?? {})) {
				const part = partSpec(name, def);
				if (!found.has(part)) {
					found.add(part);
					visit(part);
				}
			}
		}
	};
	specs.forEach(visit);
	return [...found];
}

/** A kind without its optional mark: `id?` is `id`. */
export function argBase(kind:string | undefined):string {
	return kind?.endsWith('?') ? kind.slice(0, -1) : kind ?? '';
}

/** Whether a step may leave `arg` out. */
export function isOptional(arg:ArgSpec):boolean {
	return arg.kind.endsWith('?');
}

/**
 * The arc arg every verb takes for what runs during it, `go_to(Well) while say("Follow me")`: its steps start with the
 * verb's, and the step ends once both have (`arc-machine.ts` `ParallelFrame`).
 */
export const WHILE_ARG = 'while';

/** `step` without its {@link WHILE_ARG} arc: the verb alone. */
export function stepWithoutWhile(step:Step):Step {
	return { ...step, args: Object.fromEntries(Object.entries(step.args).filter(([key]) => key !== WHILE_ARG)) };
}

/**
 * Args the runtime gives every verb, so no verb declares them unless it reads them itself (`wander` steers by its
 * `until`): `until` stops the step once its watch is met, `within` once that many game seconds have passed, and
 * {@link WHILE_ARG} runs during it.
 */
const RUNTIME_ARGS:{ readonly [arg:string]:ArgSpec } = { until: { kind: 'watch?' }, within: { kind: 'number?' }, [WHILE_ARG]: { kind: 'arc?' } };

/** And to an endless verb: `unbreakable=10s` keeps it going that long whatever its reaction's trigger does. */
const ENDLESS_ARGS:{ readonly [arg:string]:ArgSpec } = { ...RUNTIME_ARGS, unbreakable: { kind: 'duration?' } };

function runtimeArgs(spec:VerbSpec):{ readonly [arg:string]:ArgSpec } {
	return spec.endless ? ENDLESS_ARGS : RUNTIME_ARGS;
}

/** What `key` is to the verb `spec`: one of its own args, or one the runtime gives it. */
export function argOf(spec:VerbSpec | undefined, key:string):ArgSpec | undefined {
	return spec && (spec.args[key] ?? (Object.hasOwn(runtimeArgs(spec), key) ? runtimeArgs(spec)[key] : undefined));
}

/** Every arg `spec` takes by key, in order, as its kind: its own, then the runtime's. */
export function argKinds(spec:VerbSpec):{ [arg:string]:VerbArgKind } {
	return Object.fromEntries([...Object.entries(spec.args), ...Object.entries(runtimeArgs(spec)).filter(([key]) => !(key in spec.args))].map(([key, arg]) => [key, arg.kind]));
}

/** The kind base ({@link argBase}) of `key` on `spec`, `''` when it has no such arg. */
export function argKind(spec:VerbSpec | undefined, key:string):string {
	return argBase(argOf(spec, key)?.kind);
}

/**
 * What one seen doing `verb` is doing, by default: `fire` firing, `stab` stabbing, `go_to` going to. A verb whose own
 * words say more gives them (`VerbDef.seen`).
 */
export function doingOf(verb:string):string {
	const [head, ...rest] = verb.split('_');
	const ing = /ie$/.test(head) ? `${head.slice(0, -2)}ying`
		: /[^aeiouy]e$/.test(head) && head.length > 2 ? `${head.slice(0, -1)}ing`
			// One short syllable ending in a lone vowel and a consonant doubles it: stab, stabbing.
			: /^[^aeiou]*[aeiou][^aeiouwxy]$/.test(head) ? `${head}${head.at(-1)}ing`
				: `${head}ing`;
	return [ing, ...rest].join(' ');
}

/** `text` with its `{arg}` holes filled from `args`, each shown by `show`; a hole with no such arg stays. */
export function fillHoles(text:string, args:{ readonly [arg:string]:StepArg }, show:(value:string | number)=>string = String):string {
	return text.replace(/\{([A-Za-z_]\w*)\}/g, (hole, key:string) => {
		const value = args[key];
		return value === undefined ? hole : typeof value === 'string' || typeof value === 'number' ? show(value) : JSON.stringify(value);
	});
}

/** What one running `step` is doing, in its verb's own words from `verbs` (`going to ThingA`), names shown by `show`. */
export function stepDoing(step:Step, verbs:VerbRegistry, show:(id:string)=>string = String):string {
	const said = verbs.get(step.verb)?.seen;
	const seen = typeof said === 'function' ? said(step) : said;
	return seen ? fillHoles(seen, step.args, (value) => (typeof value === 'string' ? show(value) : String(value))) : doingOf(step.verb);
}

/** The ids `step` is aimed at when its group arg ({@link VerbDef.groupArg}) holds a list; none for a single name. */
export function groupTargets(step:Step, verbs:VerbRegistry):string[] | undefined {
	const key = verbs.get(step.verb)?.groupArg;
	const value = key ? step.args[key] : undefined;
	return Array.isArray(value) ? value as string[] : undefined;
}

/** Kinds whose value is text, as a base ({@link argBase}): what `code=417` stays when written for one. */
export const TEXT_ARG_KINDS:readonly string[] = ['id', 'string', 'text', 'watch', 'expr', 'law'];

/** A verb's args as declared: each a kind, or an {@link ArgSpec}. */
export type VerbArgMap = { [arg:string]:VerbArgKind | ArgSpec };

/** A group, `( … )`, is the step `{ verb: 'group', args: { arc } }`. It is not a registered verb. */
export const GROUP_VERB = 'group';

/**
 * A statement that asks instead of acting, `isHurt(Mira)` or a name a `let` gave, is the step
 * `{ verb: 'test', args: { watch } }`: it succeeds while its watch is true. Every registry reads it; none lists it.
 */
export const TEST_VERB = 'test';

/** The channel `spec` holds while it runs: `body` unless it says; for a test, the first it takes with every channel free. */
export function channelOf(spec:Pick<VerbDef, 'channels'> | undefined):Channel {
	const channels = spec?.channels ?? Channel.Body;
	return typeof channels !== 'function' ? channels : takenChannels(channels, () => true)?.[0] ?? Channel.None;
}

/**
 * The channels `channels` takes if its step starts now, `isFree` saying which are: its one channel, or for a test the
 * fewest that pass. Those it names are in the order it names them; turned off one by one from the last, each stays off
 * while the test still holds, so the first named is the one taken (`c.leftHand || c.rightHand` takes the left). None
 * while it must wait.
 */
export function takenChannels(channels:Channel | ChannelTest, isFree:(channel:Channel)=>boolean):Channel[] | undefined {
	if (typeof channels !== 'function') {
		return channels === Channel.None ? [] : isFree(channels) ? [channels] : undefined;
	}
	const named:Channel[] = [];
	const off = new Set<Channel>();
	const free = (channel:Channel):boolean => channel !== Channel.None && isFree(channel) && !off.has(channel);
	// The channels a test names are those it reads, so a test is all it takes to say them.
	const reader = new Proxy({}, { get: (target, channel) => {
		if (typeof channel !== 'string') {
			return undefined;
		}
		if (!named.includes(channel)) {
			named.push(channel);
		}
		return free(channel);
	} }) as FreeChannels;
	if (!channels(reader)) {
		return undefined;
	}
	// A test names more as others go off (`c.left || c.right` reads `right` only once `left` is off).
	for (let i = 0; i < named.length; i++) {
		off.add(named[i]!);
		channels(reader);
		off.clear();
	}
	for (const channel of [...named].reverse()) {
		if (free(channel)) {
			off.add(channel);
			if (!channels(reader)) {
				off.delete(channel);
			}
		}
	}
	return named.filter(free);
}

/** How much a step of `spec` changes the world ({@link VerbDef.impact}). A step no registry lists (a group) adds none. */
export function impactOf(spec:VerbSpec | undefined):number {
	return !spec ? 0 : spec.impact ?? (spec.endless ? 0.1 : spec.channels === Channel.None ? 0 : 0.5);
}

/** Whether `verb` runs without the body: free, beside a program under way. `when` only sets a reaction. */
export function isFree(verbs:VerbRegistry, verb:string):boolean {
	const spec = verbs.get(verb);
	return verb === 'when' || (!!spec && !(takenChannels(spec.channels ?? Channel.Body, () => true) ?? []).includes(Channel.Body));
}

const TEST_SPEC:VerbSpec = { name: TEST_VERB, args: { watch: { kind: 'watch' } }, channels: Channel.None };

/** `if (cond) { arc } else { else }`: its arcs are part of the program it is in, as a group's are. */
export const IF_VERB = 'if';

/** A step is `{ let, verb, …args, then }` and a requirement `{ verb, …args, condition, reason }`: no arg is any of these. */
const RESERVED_ARGS:readonly string[] = ['verb', 'then', 'let', 'condition', 'reason'];

/** A verb as a registry holds it ({@link VerbRegistry.add}): named, and each arg an {@link ArgSpec}. */
export interface VerbSpec extends Omit<VerbDef, 'args'> {
	name:string;
	args:{ [arg:string]:ArgSpec };
}

/** What `VerbRegistry.add` takes: args written short (`'id?'`) or in full. */
export interface VerbDef {
	args?:VerbArgMap;
	/** One line shown after the verb in the prompt's verb list. */
	help?:string;
	/**
	 * What each arg means, said `name=meaning` in the verb's prompt line in place of its signature `spawn(kind, as?, count?, …)`:
	 * for a verb with many optional args, which small models write right more often from what each one is for than from a list
	 * of names. The required args stay in the line, an arg left out is not described, and the order is the order shown. Its args' limits (`min`, `names`) are left out of the line: a meaning says them.
	 */
	meanings?:{ readonly [key:string]:string };
	/** Whole calls shown after its `meanings`, `e.g.` each; the ones a model copies most, so one for each way to use it. */
	examples?:readonly string[];
	/** This verb expects an answer from the character it names. After the arc, the actor waits for them if they are still nearby. Default: do not wait. */
	reply?:boolean;
	/**
	 * What one seen running it is doing, with `{arg}` holes: `going to {target}`; or that by the step, for a verb that is
	 * many things (`emote`). Default: the verb with `-ing` (`firing`).
	 */
	seen?:string | ((step:Step)=>string);
	/**
	 * The channel it holds while it runs: `body` (default: moving, fighting, using things), `voice` (`say`), one the game
	 * adds (`hands`, to drink while walking), or none (`Channel.None`: `remember`, `law`, `wait`); or a test of
	 * which it can run on (`(c) => c.body && (c.leftHand || c.rightHand)`, {@link ChannelTest}), never a list, which would
	 * not say whether it needs all or one. A verb that holds no body is free: an Arc of only such verbs runs beside the
	 * program under way, instead of replacing it. Steps that run at once (`A while B`) take turns on a channel: one waits
	 * while another holds it.
	 */
	channels?:Channel | ChannelTest;
	/**
	 * The `id` arg that may take several at once: a name as ever, or an expression that picks a list (`units`,
	 * `others.nearby()`). For a list, the character first walks near the group (`withWorldVerbs` `groupWalk`) and then acts once, and the
	 * handler receives the ids as `string[]`, without the character itself or anyone fallen.
	 */
	groupArg?:string;
	/**
	 * An arg that takes only certain `names`, each of which a model may write as a verb of its own: a shorthand for this
	 * verb with that arg set to it. Small models do this unasked: told to scream, they write `scream("Help!")` where they
	 * meant `say("Help!", as=scream)`. `say` declares `shorthandArg: 'as'`, so its every tone reads so; a game's
	 * `emote(action)` that declares `shorthandArg: 'action'` reads `wave()` as `emote(action=wave)`.
	 *
	 * It only forgives what a reply writes: models are never shown the shorthands, and the step is the real verb from the
	 * moment it is read, so every check and handler sees `say`, never `scream`. A verb alias (`addAlias`) is the opposite:
	 * a verb of its own that models see and that runs an arc when it starts. A name is a shorthand only written as a call
	 * (`scream(`); alone it stays a word (`say(to=Bram) shout if you need me`), and a name two verbs' shorthand args take
	 * is a shorthand for neither ({@link VerbRegistry.findShorthand}).
	 */
	shorthandArg?:string;
	/**
	 * It has no end of its own (`follow`, `hold`): it runs until stopped. In a `when` or a law it is a loop's equal, and
	 * stops once the trigger is no longer true.
	 */
	endless?:boolean;
	/** Only another gives it (`think_for_yourself`): it is never offered to a runner whose own mind writes its programs. */
	isOrderOnly?:boolean;
	/**
	 * How much a step of it changes the world, 0–1: how unsafe it is to replace that step mid-run. A rethink may wake a
	 * mind only while what remains of its program has little impact (`rethinkingThreshold`), and an Arc whose steps had
	 * much brings a thought at once (`retrospectThreshold`). Default ({@link impactOf}): 0.1 for an endless verb, 0 for one
	 * that ends at once (`channels: Channel.None`), else 0.5.
	 */
	impact?:number;
	/** It is written only at an Arc's own root, never inside another verb's arc. */
	isRootOnly?:boolean;
	/** Its args, narrowed further where it is written inside the arc arg a key names (the nearest enclosing one; `*.arc`, any). */
	whenInside?:WhenInside;
	/**
	 * Its args, narrowed further by what one of them says: `{ type: { choices: { arc: { directSubverbs: ['option'] } } } }`.
	 * The deciding arg takes `names`, and comes before every arg it narrows, so a reply has written its value first.
	 */
	whenArgIs?:WhenArgIs;
	/**
	 * Game seconds each character waits after it ran this verb before it may again; a kit's `cooldowns` wins. A step on
	 * it sooner fails, saying how long is left; `isReady(me, verb)` reads it, and `choose` leaves out a choice it begins.
	 */
	cooldown?:number;
	/**
	 * Game seconds a step of it takes once in reach, before its effect lands: picking a lock, drawing a sword from a stone.
	 * A kit's `durations` wins; `Verbs.withDuration` sets one worked out per step. Stopped meanwhile, nothing has happened.
	 */
	duration?:number;
}

/** The verbs arcs may name: each one's args, help, and how others see it run. A director's own adds what runs each one. */
export class VerbRegistry {
	private readonly _verbs = new Map<string, VerbSpec>();

	/** Catalog used to parse nested `arc=` args. Kit views point at the unfiltered registry. */
	private _nestedSource:VerbRegistry | undefined;

	/**
	 * Verb `name`, unless it is here already: then only its `seen` and `impact` change, so a stock verb may say how
	 * others see it and how much it changes the world. `help` is the one line shown after the verb in the prompt's verb list.
	 */
	public add(name:string, def:VerbDef = {}):this {
		if (!this._verbs.has(name)) {
			this.define(name, def);
		}
		else {
			const { seen, impact } = def;
			this._verbs.set(name, { ...this._verbs.get(name)!, ...(seen ? { seen } : {}), ...(impact !== undefined ? { impact } : {}) });
		}
		this.changed();
		return this;
	}

	/** Schema only: the stock verbs `verbs` names, or all of them. Already-registered names are skipped. */
	public addStock(...verbs:StockVerb[]):this {
		return this.addAll(STOCK_VERB_DEFS, ...verbs);
	}

	/** Schema only: collective verbs (`command`, `tag`, formations); a kit still has to grant them. `when` / `law` / `unlaw` are stock arc verbs. */
	public addStockCollective(...verbs:StockCollectiveVerb[]):this {
		return this.addAll(STOCK_COLLECTIVE_VERB_DEFS, ...verbs);
	}

	/** Schema only: a gamemaster's verbs (`tell`, `script`, `unscript`), and `command`, `tag` and `untag`, which it shares with a collective. */
	public addStockGamemaster(...verbs:StockGamemasterVerb[]):this {
		return this.addAll(STOCK_COLLECTIVE_VERB_DEFS, 'command', 'tag', 'untag').addAll(STOCK_GAMEMASTER_VERB_DEFS, ...verbs);
	}

	/** Told after each change but a {@link redefine}. */
	protected changed():void {}

	/**
	 * Narrows what `verb`'s `arg` may hold, everywhere, or with `path` only where the verb is written inside that arc:
	 * `constrain('wait', 'seconds', { max: 10 }, 'law.arc')`. Constraints only narrow, so no call loosens another.
	 */
	public constrain(verb:string, arg:string, constraint:ArgConstraint, path?:ArgPath):this {
		const spec = this._verbs.get(verb);
		const own = spec?.args[arg];
		if (!spec || !(own ?? (path && argOf(spec, arg)))) {
			throw new Error(`verb ${verb}: no arg '${arg}' to constrain`);
		}
		const inside = path && spec.whenInside?.[path];
		this._verbs.set(verb, path
			? { ...spec, whenInside: { ...spec.whenInside, [path]: { ...inside, [arg]: meet(inside?.[arg] ?? {}, constraint) } } }
			: { ...spec, args: { ...spec.args, [arg]: meet(own!, constraint) } });
		this.changed();
		return this;
	}

	private define(name:string, { args = {}, help, reply, seen, channels, groupArg, shorthandArg, endless, isOrderOnly, isRootOnly, impact, whenInside, whenArgIs, cooldown, duration, meanings, examples }:VerbDef):void {
		const specs = mapValues(args, (arg) => (typeof arg === 'string' ? { kind: arg } : arg));
		const order = Object.keys(specs);
		for (const [arg, by] of Object.entries(whenArgIs ?? {})) {
			if (!specs[arg]?.names) {
				throw new Error(`verb ${name}: deciding arg '${arg}' takes no names`);
			}
			const before = Object.values(by).flatMap((narrows) => Object.keys(narrows)).find((key) => order.includes(key) && order.indexOf(key) <= order.indexOf(arg));
			if (before !== undefined) {
				throw new Error(`verb ${name}: deciding arg '${arg}' comes after '${before}', which it narrows`);
			}
		}
		for (const arg of Object.values(specs)) {
			Object.entries(arg.parts ?? {}).forEach(([part, def]) => partSpec(part, def));
		}
		if (groupArg && argBase(specs[groupArg]?.kind) !== 'id') {
			throw new Error(`verb ${name}: group arg '${groupArg}' is not an id arg`);
		}
		if (shorthandArg && !specs[shorthandArg]?.names) {
			throw new Error(`verb ${name}: shorthand arg '${shorthandArg}' takes no names`);
		}
		const unknown = Object.keys(meanings ?? {}).find((key) => !specs[key]);
		if (unknown) {
			throw new Error(`verb ${name}: meaning given for '${unknown}', which is no arg of it`);
		}
		if (name === GROUP_VERB || name === TEST_VERB) {
			throw new Error(`verb ${name}: '${name}' is how an Arc writes ${name === GROUP_VERB ? '( … )' : 'a query as a step'}, not a verb`);
		}
		for (const key of Object.keys(args)) {
			if (key === 'x' || key === 'z' || key === 'y') {
				throw new Error(`verb ${name}: coordinate arg '${key}' is not allowed`);
			}
			if (RESERVED_ARGS.includes(key)) {
				throw new Error(`verb ${name}: arg '${key}' is reserved`);
			}
			const runtime = Object.hasOwn(RUNTIME_ARGS, key) ? RUNTIME_ARGS[key] : undefined;
			if (runtime && argBase(specs[key].kind) !== argBase(runtime.kind)) {
				throw new Error(`verb ${name}: arg '${key}' is the runtime's, a ${argBase(runtime.kind)}`);
			}
		}
		this._verbs.set(name, { name, args: specs, help, ...(reply ? { reply } : {}), ...(seen ? { seen } : {}), ...(channels !== undefined ? { channels } : {}), ...(groupArg ? { groupArg } : {}), ...(shorthandArg ? { shorthandArg } : {}), ...(endless ? { endless } : {}), ...(isOrderOnly ? { isOrderOnly } : {}), ...(isRootOnly ? { isRootOnly } : {}), ...(impact !== undefined ? { impact } : {}), ...(whenInside ? { whenInside } : {}), ...(whenArgIs ? { whenArgIs } : {}), ...(cooldown ? { cooldown } : {}), ...(duration ? { duration } : {}), ...(meanings ? { meanings } : {}), ...(examples ? { examples } : {}) });
	}

	/** Full catalog. Nested unit / loop / law arcs may name verbs this kit does not grant the thinker. */
	public nested():VerbRegistry {
		return this._nestedSource ?? this;
	}

	/**
	 * The verbs that stand directly in a block ({@link ArgConstraint.directSubverbs}, {@link ArgSpec.parts}): each of
	 * `names`, read first in the block's own `parts`, then in this registry (the parts of the block it is in), then in
	 * the full catalog; and its other parts, which read there to be refused by name. The arcs inside their steps read the
	 * full catalog.
	 */
	public block(names:readonly string[], parts:{ readonly [verb:string]:VerbDef } = {}):VerbRegistry {
		const next = new VerbRegistry();
		next._nestedSource = this.nested();
		for (const name of new Set([...names, ...Object.keys(parts)])) {
			const spec = Object.hasOwn(parts, name) ? partSpec(name, parts[name]) : this.find(name);
			if (spec) {
				next._verbs.set(name, spec);
			}
		}
		return next;
	}

	/**
	 * This view, its nested arcs limited to `allow`: what a collective's units can run, so its prompt lists those and
	 * its arcs name no verb none of them has.
	 */
	public nestedTo(allow:readonly string[]):VerbRegistry {
		const next = this.view(this.list().map((spec) => spec.name));
		next._nestedSource = this.nested().view(allow);
		return next;
	}

	/** Copy with `defs` as verbs of its own too, in place of any so named, nested arcs as well: a runner's own macros (`def`). */
	public plus(defs:{ readonly [verb:string]:VerbDef }):VerbRegistry {
		const next = this.view(this.list().map((spec) => spec.name));
		const nested = this.nested().view(this.nested().list().map((spec) => spec.name));
		for (const [name, def] of Object.entries(defs)) {
			next.define(name, def);
			nested.define(name, def);
		}
		// Its arcs nest on in itself, however deep.
		nested._nestedSource = undefined;
		next._nestedSource = nested;
		return next;
	}

	/** Copy with `key` dropped from `verb` (solo `law` has no `who`). */
	public withoutArg(verb:string, key:string):VerbRegistry {
		const next = new VerbRegistry();
		next._nestedSource = this._nestedSource ?? this;
		for (const spec of this.list()) {
			if (spec.name !== verb) {
				next._verbs.set(spec.name, spec);
				continue;
			}
			const args = { ...spec.args };
			delete args[key];
			next.define(spec.name, { ...spec, args });
		}
		return next;
	}

	/** Change `name`'s definition where it stands in the list, so the prompt's verb order stays. */
	public redefine(name:string, def:VerbDef):this {
		if (!this._verbs.has(name)) {
			throw new Error(`verb not registered: ${name}`);
		}
		// Checked as a new verb would be; a Map keeps a key it sets again where it was.
		this._verbs.set(name, new VerbRegistry().add(name, def).get(name)!);
		return this;
	}

	/** Each character waits `seconds` after it ran `name` before it may again ({@link VerbDef.cooldown}); 0 for no wait. */
	public cooldown(name:string, seconds:number):this {
		return this.redefine(name, { ...this.get(name), cooldown: seconds });
	}

	/** `name`'s `arg` takes only `names`, in its help and reply schema alike, where it has that arg. */
	public argNames(name:string, arg:string, names:readonly string[]):this {
		const def = this.get(name);
		return def?.args[arg] ? this.redefine(name, { ...def, args: { ...def.args, [arg]: { ...def.args[arg], names: [...names] } } }) : this;
	}

	/** Drop verbs. */
	public remove(...names:string[]):this {
		for (const name of names) {
			this._verbs.delete(name);
		}
		this.changed();
		return this;
	}

	/** Catalog names in `allow`, in catalog order. Omit = this registry. */
	public view(allow?:readonly string[]):VerbRegistry {
		if (allow === undefined) {
			return this;
		}
		const wanted = new Set(allow);
		const next = new VerbRegistry();
		next._nestedSource = this._nestedSource ?? this;
		for (const spec of this.list()) {
			if (wanted.has(spec.name)) {
				next._verbs.set(spec.name, spec);
			}
		}
		return next;
	}

	public get(name:string):VerbSpec | undefined {
		return this._verbs.get(name) ?? (name === TEST_VERB ? TEST_SPEC : undefined);
	}

	/** `name`'s spec in this view, else in its nested catalog ({@link nested}): any verb an arc it writes may name. */
	public find(name:string):VerbSpec | undefined {
		return this.get(name) ?? this.nested().get(name);
	}

	/**
	 * The verb a call to `name`, which is no verb, stands for: the one whose {@link VerbDef.shorthandArg} takes `name`
	 * among its `names`, looked up as {@link find} does (`sob("Why me!")` is `say("Why me!", as=sob)`). None when two
	 * verbs' take it.
	 */
	public findShorthand(name:string):VerbSpec | undefined {
		if (this.find(name)) {
			return undefined;
		}
		for (const source of new Set([this, this.nested()])) {
			const taking = source.list().filter((spec) => spec.shorthandArg && spec.args[spec.shorthandArg]?.names?.includes(name));
			if (taking.length > 0) {
				return taking.length === 1 ? taking[0] : undefined;
			}
		}
		return undefined;
	}

	public has(name:string):boolean {
		return this._verbs.has(name);
	}

	/**
	 * Schema only: adds each of `names` from a table of verbs (`STOCK_VERB_DEFS`, `STOCK_RTS_VERB_DEFS`, …), or the whole
	 * table when `names` is empty, in its order. Names already registered are skipped.
	 */
	public addAll<TDefs extends { readonly [verb:string]:VerbDef }>(defs:TDefs, ...names:(keyof TDefs & string)[]):this {
		for (const name of names.length > 0 ? names : Object.keys(defs)) {
			if (!Object.hasOwn(defs, name)) {
				throw new Error(`ArcDirector: '${name}' is not in that verb table`);
			}
			if (!this.has(name)) {
				this.define(name, defs[name]);
			}
		}
		this.changed();
		return this;
	}

	public list():VerbSpec[] {
		return [...this._verbs.values()];
	}
}

export const STOCK_MOVE_VERBS = ['go_to', 'follow', 'flee', 'wander'] as const;
export const STOCK_ITEM_VERBS = ['use', 'pick_up', 'drop', 'give', 'examine'] as const;
/** Registered with the rest; not in `STOCK_VERBS`, so a kit grants them only where there is trade. */
export const STOCK_TRADE_VERBS = ['offer'] as const;
/** Registered with the rest; not in `STOCK_VERBS`, so a kit grants them only where something holds characters (`WorldTransfers.getHolder`). */
export const STOCK_HOLDER_VERBS = ['enter', 'leave'] as const;
/** Does nothing, and needs no body: the reply that keeps the program under way as it is. */
export const PASS_VERB = 'pass';
/** `instead { … }` at a reply's root: its steps replace the writer's own program under way (`insteadOf`). */
export const INSTEAD_VERB = 'instead';
export const STOCK_MIND_VERBS = [
	'say', 'wait', PASS_VERB, INSTEAD_VERB, 'remember', 'think', 'set_goal', 'drop_goal', 'finish_goal', 'set_identity',
	'watch', 'unwatch', 'focus', 'unfocus',
] as const;
/** Withheld when the mind's persona has `watchesWritable` / `sightFocusWritable` off, whatever the kit says. */
export const WATCH_EDIT_VERBS:readonly string[] = ['watch', 'unwatch'];
export const FOCUS_EDIT_VERBS:readonly string[] = ['focus', 'unfocus'];
/** Verbs only a mind can run: they call the model or shape its later prompts. A character without a mind never has them. */
export const MIND_ONLY_VERBS:readonly string[] = [
	PASS_VERB, INSTEAD_VERB, 'think', 'remember', 'set_goal', 'drop_goal', 'finish_goal', 'set_identity', ...WATCH_EDIT_VERBS, ...FOCUS_EDIT_VERBS,
];
export const STOCK_ARC_VERBS = ['if', 'when', 'loop', 'law', 'unlaw'] as const;
/** A System One model picks one of its arcs. Withheld from any runner without a System One, whatever its kit says. */
export const CHOOSE_VERB = 'choose';
export const STOCK_VERBS = [...STOCK_MOVE_VERBS, ...STOCK_ITEM_VERBS, ...STOCK_MIND_VERBS, ...STOCK_ARC_VERBS, CHOOSE_VERB] as const;
export type StockVerb = (typeof STOCK_VERBS)[number] | (typeof STOCK_TRADE_VERBS)[number] | (typeof STOCK_HOLDER_VERBS)[number];

/** Every stock verb, in the order `VerbRegistry.addAll` registers them. */
export const STOCK_VERB_DEFS = {
	go_to: { args: { target: 'id' }, seen: 'going to {target}', impact: 0.3 },
	follow: { args: { target: 'id', distance: 'number?' }, help: 'stays within distance until your next arc', seen: 'following {target}', endless: true },
	flee: { args: { from: 'id', distance: 'number?' }, help: 'runs until clear of them for a few seconds; distance is how far counts as clear', seen: 'fleeing {from}', impact: 0.9 },
	wander: { args: { until: 'watch?', seconds: 'number?' }, impact: 0.1 },
	use: { args: { item: 'id', target: 'id?' }, help: 'goes to the target first', impact: 0.8 },
	pick_up: { args: { item: 'id', from: { kind: 'id?', ignoreUnknown: true } }, help: 'goes to it first; from: its container', seen: 'picking up {item}', impact: 0.8 },
	drop: { args: { item: 'id', to: 'id?', quantity: 'number?' }, impact: 0.8 },
	give: { args: { item: 'id', to: 'id', quantity: 'number?' }, help: 'goes to them first. to buy or sell, use `offer`', reply: true, seen: 'giving {item} to {to}', impact: 0.8 },
	examine: { args: { target: 'id' } },
	say: { args: { text: 'text', to: 'id?', as: { kind: 'string?', names: Object.values(SayTone) } }, help: 'one short sentence; braces in its text are read when it is said: say("I see {count(others.filter("enemy"))} of them")', reply: true, channels: Channel.Voice, groupArg: 'to', shorthandArg: 'as', impact: 0.3 },
	wait: { args: { seconds: { kind: 'number?', min: 0 }, until: 'watch?' }, help: 'until fails if not met within seconds (default 20)', channels: Channel.None, impact: 0.2 },
	pass: { args: {}, help: 'keeps your current program; reply pass() when nothing needs to change', channels: Channel.None },
	instead: { args: { arc: 'arc' }, help: 'drops your running program for these steps; at the root of a reply only' },
	remember: { args: { content: 'text', tags: 'string[]?' }, channels: Channel.None },
	think: { args: { about: 'text?' }, channels: Channel.None },
	set_goal: { args: { goal: 'text', priority: 'number?' }, seen: 'thinking', channels: Channel.None },
	drop_goal: { args: { goal: 'text?' }, seen: 'thinking', channels: Channel.None },
	finish_goal: { args: { goal: 'text?' }, help: 'it is done', seen: 'thinking', channels: Channel.None },
	set_identity: { args: { role: 'string?', traits: 'string[]?', who: 'id?' }, seen: 'thinking', channels: Channel.None },
	watch: { args: { name: 'string', expr: 'expr' }, channels: Channel.None },
	unwatch: { args: { name: 'string' }, channels: Channel.None },
	focus: { args: { expr: 'expr' }, channels: Channel.None },
	unfocus: { args: { expr: 'expr' }, channels: Channel.None },
	if: { args: { cond: 'arc', arc: 'arc', else: 'arc?' }, impact: 0 },
	when: { args: { watch: 'watch', arc: 'arc', times: 'number?', until: 'watch?', rearm: 'number?' }, help: `this job's interrupt from where it is written; runs without you`, impact: 0 },
	loop: { args: { arc: 'arc', through: 'watch?', until: 'watch?', times: 'number?', unbreakable: 'duration?' }, help: 'repeats until a round fails. In a when or law, it stops once the trigger is false; unbreakable=true goes on to its end, unbreakable=N for N rounds first, unbreakable=10s for 10s; `follow` takes it too', impact: 0.1 },
	law: { args: { who: 'expr?', watch: 'watch', arc: { kind: 'arc', not: ['law'] }, name: 'law?', times: 'number?', until: 'watch?', rearm: 'number?' }, help: 'standing reaction until unlaw(name); runs without you', channels: Channel.None },
	unlaw: { args: { name: 'law' }, help: 'drops that law', channels: Channel.None },
	// Its choices are named args of their own; `arc/choose.ts` reads them.
	choose: { args: { goal: 'text' }, help: 'a fast model picks one by name each run; `loop` it to keep picking', impact: 0 },
	offer: { args: { to: 'id?', give: 'bundle?', get: 'bundle?' }, help: 'give is what you hand over, get what you want back; each side as {"ItemA":12, "ItemB":3}, only items and what is paid with. goes to them first if out of earshot. if they offer that or better, both move at once; else it waits for their answer. no to: offered to anyone', reply: true, impact: 0.8 },
	enter: { args: { target: 'id' }, help: 'goes to it and gets in, until you leave or walk off', seen: 'getting into {target}', impact: 0.5 },
	leave: { args: {}, help: 'gets out of what you are in', seen: 'getting out', impact: 0.5 },
} as const satisfies Record<StockVerb, VerbDef>;

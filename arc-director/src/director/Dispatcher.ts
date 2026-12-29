import { isByCharacter, timed } from './calls.js';
import { formatArc } from '../arc/arc-format.js';
import { parseArcText } from '../arc/arc-parse.js';
import { ArcError, arcSteps, BlockedArcError, eachStep, firstStep, groupArc, isArc, isCountMap, isOrder, runsInProgram, sameProgram, type Arc, type ArcResult, type CountMap, type Step } from '../arc/arc-types.js';
import { readIDList } from '../arc/id-list.js';
import { BOUND_NAMES, isKeptName } from '../arc/validate.js';
import { lawGroup } from '../arc/laws.js';
import type { ArgPath } from '../arc/constraints.js';
import { createArcSession, type ArcSession } from '../arc/run.js';
import { runArc } from '../arc/arc-machine.js';
import { argKind, argOf, CHOOSE_VERB, IF_VERB, PASS_VERB, TEST_VERB, WHILE_ARG } from '../arc/stock-verbs.js';
import { arcArg } from '../arc/wire.js';
import { callsItself, defOf, expandDef } from '../arc/arc-defs.js';
import { bodiless, Meet, type ArcRunner } from '../character/arc-runner.js';
import { Character } from '../character/Character.js';
import { sameWords } from '../text.js';
import { Gamemaster } from '../character/Gamemaster.js';
import { Collective } from '../collective/Collective.js';
import { namingText, parseTextWithIDs, showNamingText, type NamingText } from '../character/text-with-ids.js';
import { evaluateWho, idsInVal, noUnitReason } from '../collective/who.js';
import { catalogEntities, evaluate, listingAll, nearestIn, sentenceWords } from '../expr/eval.js';
import { ABSENT, SampleCache, ScoldReason, type Catalog, type ExprEntity, type ExprVal } from '../expr/expr-types.js';
import { lambdaParams, lex } from '../expr/lex.js';
import { internalsOf } from '../internals.js';
import { mapExpr, namesOf } from '../mind/ids.js';
import { seenTag } from '../mind/MindMemory.js';
import { bareName } from '../perception/lod.js';
import { Mover, type Crowd, type MoveOpts, type Destination } from '../world/mover.js';
import { isPoint } from '../world/points.js';
import { reachTo } from '../world/lookup.js';
import { holderMove, pay, settleDeal } from '../world/deal.js';
import { isCurrency, WORLD_VERB_PART } from '../world/world-verbs.js';
import { distance } from '../world/vec.js';
import type { HostWorld, Vec } from '../world/world-types.js';
import type { ArcDirector } from './ArcDirector.js';
import { collectiveOf } from './Runners.js';
import type { CommandOrder, Order, RunnerCall, VerbHandler } from './director-types.js';
import { fit, watchProblem } from './Watches.js';
import { uniq } from '../utils/collections.js';

/** A wait under way. `unmet` is why it fails when its time runs out before `met`; without it, running out is how it ends. */
type Wait = { runnerID:string; verb:string; end:number; seconds:number; met?:()=>boolean; unmet?:string; done:(result:ArcResult)=>void };

/** Verbs the core runs as a runner's own laws: `script` is a law that loops for good. */
export const LAW_VERBS:ReadonlySet<string> = new Set(['law', 'unlaw', 'script', 'unscript']);

/** Verbs a program runs whatever its unit's kit: what steps them, and doing nothing. */
const STEPPED_VERBS:ReadonlySet<string> = new Set([IF_VERB, TEST_VERB, PASS_VERB, 'when', 'loop']);

/** The verbs `arc` has its unit do, in the arcs it runs itself too: never those of a choice, or of one handed on (a law's, a macro's). */
function orderedVerbs(arc:Arc):string[] {
	return arc.flatMap((step) => {
		const isStepped = groupArc(step) || STEPPED_VERBS.has(step.verb);
		const inner = Object.entries(step.args).flatMap(([key, value]) => (isArc(value) && (isStepped || key === WHILE_ARG) ? orderedVerbs(value) : []));
		return step.granted ? inner : [...isStepped || step.verb === CHOOSE_VERB ? [] : [step.verb], ...inner];
	});
}

/** Verbs the library handles itself, for any runner with a body or none: giving orders, its tags, and `def`. */
const OWN_VERBS:ReadonlySet<string> = new Set(['command', 'tell', 'tag', 'untag', 'def', 'transfer']);

/** What every entity can be asked, whatever fields it carries. */
const ALWAYS_FIELDS = new Set(['id', 'name', 'tags', 'hp', 'maxHP']);

/** What reads like a name in a watch and is not one. */
const WATCH_WORDS = new Set(['me', 'it']);

/** What compares two values in an expression: a function named beside one stands where a value goes. */
const COMPARISONS:ReadonlySet<string> = new Set(['eq', 'neq', 'is', 'lt', 'gt', 'le', 'ge']);

/** What a step no race stops is handed: it never aborts. */
const NEVER = new AbortController().signal;

/**
 * Who gives `call`'s order: its runner itself for a granted step (a staff's effect, a thing's block), else its runner's
 * collective where it is in one.
 */
function authorityOf<TEntity>(call:RunnerCall<TEntity>):ArcRunner<TEntity> {
	return call.isGranted ? call.runner : collectiveOf(call.runner) ?? call.runner;
}

/** Character ids a reply wait is watching. One id, or several. */
function replyTargets(raw:unknown):string[] {
	return (Array.isArray(raw) ? raw : [raw]).filter((id):id is string => typeof id === 'string' && id.trim() !== '');
}

/** What an `id` expression picked: an entity, or the nearest entity of a list, the one `choose` would have shown. */
function pickedEntity(value:ExprVal, catalog:Catalog):ExprEntity | undefined {
	if (value.kind === 'entity') {
		return value.value;
	}
	return value.kind === 'list' ? nearestIn(value.value.flatMap((v) => (v.kind === 'entity' ? [v.value] : [])), catalog) : undefined;
}

/**
 * How steps run: each one a runner acts, to the law handler, an alias's arc, a collective's own verbs, or the host's
 * handler through the gate, with the waits and moves it starts, and how a runner's work is stopped; and what is asked of
 * an Arc a mind wrote before it runs: whether it could ever work as written, and what unfinished work it would cut
 * short. A part of {@link ArcDirector}, which keeps the public calls.
 */
export class Dispatcher<TEntity> {
	/** What runs a verb no one else handles (`onVerb`). */
	public catchAll:VerbHandler<TEntity, Character<TEntity>> | undefined;
	/** How characters move through the world (`withWorld`). */
	public mover = new Mover(undefined, () => this._director.time);
	private readonly _waits = new Set<Wait>();
	/**
	 * How often each runner was stopped. A verb still running for it gives way at its next wait or walk, though the stop
	 * came between two of them, while none was there to cut short.
	 */
	private readonly _stops = new Map<string, number>();
	/** The set that marks each step run in place of another ({@link runInPlace}), by its signal: an alias or macro among them marks its own steps too. */
	private readonly _marks = new WeakMap<AbortSignal, WeakSet<AbortSignal>>();

	constructor(private readonly _director:ArcDirector<TEntity>) {}

	/** Moves through `world` from now on, those under way stopped. */
	public moveIn(world:HostWorld<unknown>):void {
		for (const { runner } of internalsOf(this._director).runners.rows.values()) {
			this.mover.stop(runner.id);
		}
		const { worldVerbs, runners } = internalsOf(this._director);
		this.mover = new Mover(world, () => this._director.time, (verb, target) => this.crowdOf(verb, target), () => worldVerbs.crowd?.spacing ?? 1, (target) => runners.specs.get(target)?.servingSpot, (id) => this.leave(id), (verb) => WORLD_VERB_PART[verb] === 'routes');
	}

	/** Character `id` out of what holds it, by `leave`, as a walk starts: why it stays in, if it does. */
	private leave(id:string):NamingText | undefined {
		const move = holderMove(this._director, id, undefined, 'leave');
		const done = move && settleDeal(this._director, [move]);
		return done && !done.ok ? done.reason ?? 'it cannot get out' : undefined;
	}

	/**
	 * One host step, acted by `runner` itself. When `signal` aborts (its `until` was met, its `within` ran out, a reaction
	 * took over, a new program came), what the host does for `runner` stops, as `abortArc` stops it.
	 */
	public async dispatch(runner:ArcRunner<TEntity>, step:Step, body:TEntity | undefined, signal:AbortSignal = NEVER):Promise<ArcResult> {
		// Stopped before the host began it.
		if (signal.aborted) {
			return { status: 'stopped', verb: step.verb };
		}
		const stop = ():void => this._director.abortArc(runner.id);
		signal.addEventListener('abort', stop, { once: true });
		try {
			return await this.dispatchStep(runner, step, body, signal);
		}
		catch (err) {
			// What broke is for whoever wrote the handler, not for a mind.
			this._director.log({ name: runner.id, message: `${step.verb} threw: ${err instanceof Error ? err.stack ?? err.message : String(err)}`, error: true });
			return { status: 'failed', verb: step.verb, reason: err instanceof ArcError ? err.message : 'it could not be done' };
		}
		finally {
			signal.removeEventListener('abort', stop);
		}
	}

	/** Stop whatever runner `id` is doing now: its waits and moves here, the rest through `onAbortArc`. */
	public stop(id:string):void {
		this._stops.set(id, (this._stops.get(id) ?? 0) + 1);
		for (const wait of this._waits) {
			if (wait.runnerID === id) {
				this._waits.delete(wait);
				wait.done({ status: 'stopped', verb: wait.verb });
			}
		}
		this.mover.stop(id);
		internalsOf(this._director).tell('onAbortArc', id);
	}

	/** End each wait that was met or ran out of time. */
	public tickWaits():void {
		for (const wait of this._waits) {
			const met = wait.met?.() ?? false;
			if (met || this._director.time >= wait.end) {
				this._waits.delete(wait);
				wait.done(!met && wait.unmet
					? { status: 'failed', verb: wait.verb, reason: wait.unmet }
					: { status: 'ok', verb: wait.verb, reason: met ? 'until' : `${wait.seconds}s` });
			}
		}
	}

	/**
	 * Move `characterID`, or, in a world where characters do not move, succeed only when already in reach. Already
	 * close enough by `opts.check`, it does not take a step.
	 */
	public move(characterID:string, verb:string, dest:Destination, moveOpts:MoveOpts = {}):Promise<ArcResult> {
		// It reaches for what the verb does, unless told what it uses.
		const opts = { using: verb, ...moveOpts };
		const met = opts.check?.();
		if (met !== undefined) {
			return Promise.resolve({ status: 'ok', verb, reason: met });
		}
		if (this.mover.canMove) {
			return this.mover.go(characterID, dest, verb, opts);
		}
		const { within } = opts;
		const world = this._director.world;
		const character = world?.find(characterID);
		const target = 'target' in dest ? world?.find(dest.target) : undefined;
		const point = 'target' in dest ? (target === undefined ? undefined : world?.geometry?.getPose(target)?.point) : dest.point;
		const me = character === undefined ? undefined : world?.geometry?.getPose(character)?.point;
		const near = within ?? (world && character !== undefined && target !== undefined ? reachTo(world, character, target, opts.using) : 1);
		const ok = !me || !point || distance(me, point) <= near;
		return Promise.resolve(ok ? { status: 'ok', verb } : { status: 'failed', verb, reason: 'out of reach' });
	}

	/**
	 * `step` with its group arg read as `runner` sees it (`VerbDef.groupArg`). A name stays, for what names do. An expression
	 * that picks a list becomes its ids, without `runner` or anyone fallen or gone; one that picks one becomes that id.
	 * The result is why it picks no one, when it does not.
	 */
	public aimGroup(runner:ArcRunner<TEntity>, step:Step):Step | ArcResult {
		const director = this._director;
		const key = director.verbs.get(step.verb)?.groupArg;
		const value = key ? step.args[key] : undefined;
		const word = typeof value === 'string' ? value.trim() : '';
		if (!key || (!word && !Array.isArray(value)) || director.character(word) || director.world?.find(word) !== undefined) {
			return step;
		}
		const names = runner.mind?.persona.names;
		const shown = names ? mapExpr(word, namesOf(names)) : word;
		const fail = (reason:string):ArcResult => ({ status: 'failed', verb: step.verb, reason });
		let picked = value as string[];
		const listed = readIDList(word);
		if (listed) {
			picked = listed;
		}
		else if (word) {
			const catalog = internalsOf(director).watches.catalog(runner);
			// A bare word the catalog does not bind is a name no one has, and fails as one.
			if (!/[(.]|=>/.test(word) && !catalog?.names.has(word)) {
				return step;
			}
			if (!catalog) {
				return fail(`${shown} picks no one: nothing to pick from`);
			}
			const r = evaluate(word, catalog);
			if (r.error) {
				return fail(`cannot read ${shown} as a group: ${r.error.message}`);
			}
			picked = idsInVal(r.value);
			if (r.value.kind !== 'list') {
				return picked[0] ? { ...step, args: { ...step.args, [key]: picked[0] } } : fail(`${shown} picks no one`);
			}
		}
		const ids = internalsOf(director).worldVerbs.standing(picked).filter((id) => id !== runner.id);
		return ids.length > 0 ? { ...step, args: { ...step.args, [key]: ids } } : fail(`no one left in ${shown || 'the group'}`);
	}

	/** The crowd a move by `verb` to `target` takes when it names none: none to a thing, else the target's, else the game's. */
	private crowdOf(verb:string, target:string):Crowd {
		if (!this._director.character(target)) {
			return 'none';
		}
		const { runners, worldVerbs } = internalsOf(this._director);
		return runners.specs.get(target)?.crowd ?? worldVerbs.crowd?.verbs?.[verb] ?? worldVerbs.crowd?.crowd ?? 'none';
	}

	private dispatchStep(runner:ArcRunner<TEntity>, step:Step, body:TEntity | undefined, signal:AbortSignal):Promise<ArcResult> | ArcResult {
		const director = this._director;
		const { features, worldVerbs, law } = internalsOf(director);
		const liveBody = director.bodyOf(runner.id) ?? body;
		if (LAW_VERBS.has(step.verb)) {
			return law(runner, step);
		}
		if (director.verbs.getAlias(step.verb)) {
			return this.runAlias(runner, step, signal);
		}
		// One of its own macros: its steps, as the kit grants them.
		const macro = runner.defs[step.verb]?.arc ? runner.defs[step.verb] : undefined;
		if (macro) {
			return this.runInPlace(runner, step.verb, expandDef(macro, step.args, director.verbs), false, { signals: this._marks.get(signal) });
		}
		const own = OWN_VERBS.has(step.verb) ? this.call(runner, step, liveBody, signal) : undefined;
		if (own) {
			return 'status' in own ? own : step.verb === 'command' ? this.issue(own) : step.verb === 'tell' ? this.tellTroops(own) : step.verb === 'def' ? this.define(own) : step.verb === 'transfer' ? this.transfer(own) : this.tag(own);
		}
		const isCharacter = runner instanceof Character;
		// The host's handler runs for the runners it was written for (`runner`); the stock ones, and the host's catch-all, for a body only.
		const wait = step.verb === 'wait' ? (call:RunnerCall<TEntity>) => this.stockWait(call.runner.id, call.args) : undefined;
		const given = director.verbs.getHandler(step.verb);
		if (given && !director.verbs.canBeRunBy(step.verb, runner)) {
			return isCharacter ? { status: 'failed', verb: step.verb, reason: `verb '${step.verb}' is not available` } : bodiless(step.verb);
		}
		// `canBeRunBy` let only runners of its class by, so a handler gets what it was typed with.
		const handler = (given ?? (isCharacter ? worldVerbs.getHandler(step.verb) ?? wait ?? this.catchAll : wait)) as VerbHandler<TEntity> | undefined;
		if (!handler) {
			return isCharacter ? { status: 'failed', verb: step.verb, reason: `unhandled ${step.verb}` } : bodiless(step.verb);
		}
		if (runner.embodied && liveBody === undefined) {
			return { status: 'failed', verb: step.verb, reason: 'not in this scene' };
		}
		const call = this.call(runner, step, liveBody, signal);
		if ('status' in call) {
			return call;
		}
		// The host's gate and its onStep hear only what a character's body does.
		const bodily = isByCharacter(call) ? call : undefined;
		const gated = this.unmet(call) ?? (bodily && director.verbs.gate?.(bodily));
		if (!gated) {
			features.forEach((feature) => feature.hostVerbStarted(call));
		}
		// A game's handler that takes time takes it first: its effect lands once that has passed, so a stop leaves none.
		const isTimed = !!given && (runner.currentKit.durations?.[step.verb] ?? director.verbs.getDuration(step.verb)) !== undefined;
		const out = gated ?? (isTimed ? timed(call, director.verbs).then((ended) => ended ?? handler(call)) : handler(call));
		if (!gated && features.length > 0) {
			const ended = (result:ArcResult):void => {
				features.forEach((feature) => feature.hostVerbEnded(call, result));
			};
			void Promise.resolve(out).then(ended, (err:unknown) => ended({ status: 'failed', verb: step.verb, reason: err instanceof Error ? err.message : String(err) }));
		}
		if (!bodily || internalsOf(director).listeners.onStep.length === 0) {
			return out;
		}
		return Promise.resolve(out).then((result) => {
			internalsOf(director).tell('onStep', bodily, result);
			return result;
		});
	}

	/** Why `call` may not run: the first feature's refusal (`Feature.refuses`), such as an unmet requirement. */
	public unmet(call:RunnerCall<TEntity>):ArcResult | undefined {
		return internalsOf(this._director).features.reduce<ArcResult | undefined>((refused, feature) => refused ?? feature.refuses(call), undefined);
	}

	/** Why `runner` may not do `step` now ({@link unmet}); none where it may, or where its args do not read. */
	public unmetStep(runner:ArcRunner<TEntity>, step:Step):ArcResult | undefined {
		const call = this.call(runner, step, this._director.bodyOf(runner.id), NEVER);
		return 'status' in call ? undefined : this.unmet(call);
	}

	/**
	 * `character` did `step` by the game's own hand, not by an Arc (a player's click): every feature hears it as a step of
	 * that verb that started and ended with `result`, as one run is heard. Nothing where its args do not read.
	 */
	public heardDone(character:Character<TEntity>, step:Step, result:ArcResult):void {
		const call = this.call(character, step, this._director.bodyOf(character.id), new AbortController().signal);
		if ('status' in call) {
			return;
		}
		const { features } = internalsOf(this._director);
		features.forEach((feature) => feature.hostVerbStarted(call));
		features.forEach((feature) => feature.hostVerbEnded(call, result));
	}

	/**
	 * The call a handler sees. `id` args are
	 * ids already; one written as an expression becomes the character it picks (`others.filter("enemy").minBy(u =>
	 * u.hp)`). `watch` args are checked before the host runs.
	 */
	public call(runner:ArcRunner<TEntity>, step:Step, body:TEntity | undefined, signal:AbortSignal):RunnerCall<TEntity> | ArcResult {
		const fail = (reason:string):ArcResult => ({ status: 'failed', verb: step.verb, reason });
		const { watches } = internalsOf(this._director);
		const catalogAt = (point?:Vec):Catalog | undefined => watches.catalog(runner, body, point && new SampleCache(), point);
		const spec = this._director.verbs.get(step.verb);
		const args:{ [arg:string]:unknown } = { ...step.args };
		for (const [key, value] of Object.entries(args)) {
			const kind = argKind(spec, key);
			if (typeof value !== 'string' || !value.trim()) {
				continue;
			}
			if (kind === 'id') {
				// The model may echo the name as sight wrote it: `go_to(what seems to be a Lantern)`.
				args[key] = bareName(value);
				const catalog = /[(.]|=>/.test(value) && !isPoint(value) ? catalogAt() : undefined;
				if (!catalog) {
					continue;
				}
				const r = evaluate(value, listingAll(catalog));
				const picked = r.error ? undefined : pickedEntity(r.value, catalog);
				if (!picked) {
					return fail(r.error ? `${key}: ${r.error.message}` : `${key} picks no one`);
				}
				args[key] = picked.id;
			}
			const broken = kind === 'watch' && !watches.gameWatches.has(value.trim()) ? watchProblem(value, catalogAt()) : undefined;
			if (broken) {
				return fail(`${key}: ${broken}`);
			}
		}
		// What watch arg `arg` comes to, here or as if at `point`: the game's answer where it names one of the game's watches,
		// wherever the runner stands. No catalog, or an expression that does not evaluate: absent.
		const valueOf = (arg:string, point?:Vec):ExprVal => {
			const expr = args[arg];
			const game = typeof expr === 'string' ? watches.getGameAnswer(runner, expr.trim(), body) : undefined;
			if (game !== undefined) {
				return { kind: 'bool', value: game };
			}
			const catalog = typeof expr === 'string' && expr.trim() ? catalogAt(point) : undefined;
			const r = catalog && evaluate(expr as string, catalog);
			return r && !r.error ? r.value : ABSENT;
		};
		const score = (arg:string, point?:Vec):number => fit(valueOf(arg, point));
		const stops = this._stops.get(runner.id) ?? 0;
		const stopped = ():ArcResult | undefined => ((this._stops.get(runner.id) ?? 0) === stops && !signal.aborted ? undefined : { status: 'stopped', verb: step.verb });
		return {
			verb: step.verb,
			args,
			runner,
			body,
			signal,
			isGranted: !!step.granted,
			stopped,
			score,
			isMet: (arg, point) => score(arg, point) > 0,
			grader: (arg) => (valueOf(arg).kind === 'number' ? (point) => score(arg, point) : undefined),
			wait: async (seconds, until) => stopped() ?? this.waitFor(runner.id, seconds, step.verb, until),
		};
	}

	private waitFor(runnerID:string, seconds:number, verb:string, met?:()=>boolean, unmet?:string):Promise<ArcResult> {
		return new Promise((done) => {
			this._waits.add({ runnerID, verb, end: this._director.time + seconds, seconds, met, unmet, done });
		});
	}

	/**
	 * Game time passes for runner `id` for `seconds`, or until someone named by `reply` finishes a non-movement verb.
	 * `reply` is how a mind waits out an answer; it is not a model arg. A wait for its `until` (which the runtime
	 * watches, and which ends it) that runs out of time first fails, so the steps after it never run as if it had come
	 * true. With a `within`, that is all the time it has. A host `wait` handler replaces it for a character.
	 */
	private stockWait(id:string, args:{ [arg:string]:unknown }):Promise<ArcResult> {
		const watching = typeof args.until === 'string' && args.until.trim() !== '';
		const replyTo = replyTargets(args.reply);
		const replies = (who:string):number => this._director.character(who)?.replies ?? 0;
		const seen = new Map(replyTo.map((who) => [who, replies(who)]));
		const seconds = typeof args.seconds === 'number' ? args.seconds
			: typeof args.within === 'number' ? Infinity
				: watching || replyTo.length > 0 ? 20 : 1;
		const met = ():boolean => replyTo.some((who) => replies(who) !== seen.get(who));
		const unmet = watching && replyTo.length === 0 ? `until not met after ${seconds}s` : undefined;
		return this.waitFor(id, seconds, 'wait', replyTo.length > 0 ? met : undefined, unmet);
	}

	/** An alias step: its arc, filled from its args, run in its place by the same runner; marked as the step was (`signal`). */
	private async runAlias(runner:ArcRunner<TEntity>, step:Step, signal:AbortSignal):Promise<ArcResult> {
		const director = this._director;
		const text = director.verbs.aliasPart(step, 'arc') ?? '';
		const hole = /\{([A-Za-z_]\w*)\}/.exec(text)?.[1];
		if (hole) {
			return { status: 'failed', verb: step.verb, reason: `${step.verb} needs ${hole}` };
		}
		let arc:Arc;
		try {
			arc = parseArcText(text, director.verbs);
		}
		catch (err) {
			return { status: 'failed', verb: step.verb, reason: err instanceof Error ? err.message : String(err) };
		}
		// Granting the alias grants what it runs: a game may offer `advance` and never `attack_move`.
		return this.runInPlace(runner, step.verb, arc, true, { signals: this._marks.get(signal) });
	}

	/**
	 * `arc` run by `runner` in place of a step of `verb`: an alias's, a macro's or an item effect's steps. Run inside a
	 * reaction, it follows that reaction's trigger as the reaction's own steps do. `granted`: its steps run though the kit
	 * lacks them. `own.signals` gets each step's signal, which its call carries (`RunnerCall.signal`), so a hook can tell
	 * them, and so do the steps of an alias or macro among them; `own.session` readies the session its steps run in (names
	 * they read, where a `let` on an ID keeps its value).
	 */
	public async runInPlace(runner:ArcRunner<TEntity>, verb:string, arc:Arc, granted:boolean, own:{ signals?:WeakSet<AbortSignal>; session?:(session:ArcSession)=>void } = {}):Promise<ArcResult> {
		const director = this._director;
		const session = createArcSession({ verbs: director.verbs, catalog: () => runner.catalog?.(), gameAnswer: (watch) => internalsOf(director).watches.getGameAnswer(runner, watch), now: () => director.time, watchedAt: internalsOf(runner).watchedAt, nextTime: () => runner.nextTime(), reaction: runner.arcSession?.running.at(-1) });
		own.session?.(session);
		const result = await runArc(arc, (inner, signal) => {
			if (signal && own.signals) {
				own.signals.add(signal);
				this._marks.set(signal, own.signals);
			}
			return runner.perform(inner, runner.body, granted, signal);
		}, { session });
		return { ...result, verb };
	}

	/** `def`: its runner's own macro or named query, by name, in place of one so named; never one that calls itself, nor a verb's name. */
	private define({ runner, verb, args }:RunnerCall<TEntity>):ArcResult {
		const step = { verb, args: args as Step['args'] };
		const def = defOf(step);
		const name = typeof args.name === 'string' ? args.name : '';
		const fail = (reason:string):ArcResult => ({ status: 'failed', verb, reason });
		if (!def || !/^[A-Za-z_]\w*$/.test(name)) {
			return fail('def needs a name, and its steps or a query: def fetch(item) { … }, def threats = …');
		}
		if (this._director.verbs.find(name)) {
			return fail(`${name} is a verb already: give yours another name`);
		}
		// Its params are its verb's args, held to what every verb's are: a word, and no coordinate.
		const bad = def.params.find((param) => !/^[a-z_]\w*$/.test(param) || ['x', 'y', 'z'].includes(param));
		if (bad !== undefined) {
			return fail(`def ${name}: '${bad}' is no name for a param: a lowercase word, not x, y or z`);
		}
		if (def.arc && callsItself(name, def.arc, runner.defs, this._director.verbs)) {
			return fail(`${name} may not call itself`);
		}
		runner.defs = { ...runner.defs, [name]: def };
		return { status: 'ok', verb };
	}

	/** `transfer`: an offer taken at once, from anyone to anyone, refused only by the game (`pay`), each thing by the row its runner is shown. */
	private transfer({ verb, args, runner }:RunnerCall<TEntity>):ArcResult {
		const out = pay(this._director, [args as { from:string; to:string; give:CountMap }], runner);
		return out.ok ? { status: 'ok', verb } : { status: 'failed', verb, reason: out.reason };
	}

	/**
	 * `tag` / `untag`: a collective's own tags on whom `who` picks of its characters; a gamemaster's labels on whomever it may
	 * tag; a character's on those by it, and only a tag it has itself, which whoever gave it that granted it (a clerk
	 * registering members).
	 */
	private tag({ runner, verb, args, body }:RunnerCall<TEntity>):ArcResult {
		const authority = collectiveOf(runner) ?? runner;
		const who = typeof args.who === 'string' ? args.who : '';
		const name = typeof args.name === 'string' ? args.name : '';
		const fail = (reason:NamingText):ArcResult => ({ status: 'failed', verb, reason });
		if (!who || !name) {
			return fail(`${verb} needs who and name`);
		}
		const cat = internalsOf(this._director).watches.catalog(runner, body);
		const characters = authority instanceof Collective ? (cat ? evaluateWho(who, cat, authority) : []) : this.charactersIn(who, cat);
		if (authority instanceof Collective) {
			if (verb === 'tag') {
				authority.tagCharacters(characters, name);
			}
			else {
				authority.untagCharacters(characters, name);
			}
			return { status: 'ok', verb };
		}
		if (characters.length === 0) {
			return fail(noUnitReason(who, cat));
		}
		// A character's own tags, but for the kind of character it is; however it spells one.
		const own = authority instanceof Character ? authority.tags.filter((had) => !this._director.getWorldbuilding()?.isKind(had)) : [];
		const tag = authority instanceof Character ? own.find((had) => sameWords(had, name)) : name;
		if (tag === undefined) {
			return fail(`you may give only a tag you have: ${own.join(', ') || 'you have none'}`);
		}
		// A group's name as a tag would label them and leave them out of it: only spawn's group= puts one in a group.
		const group = authority instanceof Gamemaster && verb === 'tag' ? this._director.collective(name) : undefined;
		const outside = group ? characters.filter((c) => c.collective !== group) : [];
		if (outside.length > 0) {
			return fail((show) => `${show(name)} is a group: a tag puts no one in it; only spawn(…, group=${show(name)}) does, so remove ${outside.map((c) => show(c.id)).join(', ')} and spawn again with it`);
		}
		const barred = characters.filter((c) => (authority instanceof Gamemaster ? !authority.canTag(c) : !internalsOf(this._director).watches.isBy(authority.id, c.id)));
		if (barred.length > 0) {
			return fail((show) => `${barred.map((c) => show(c.id)).join(', ')} ${authority instanceof Gamemaster ? 'takes no orders from you' : 'is not by you'}`);
		}
		for (const character of characters) {
			character.tags = [...character.tags.filter((had) => had !== tag), ...verb === 'tag' ? [tag] : []];
		}
		return { status: 'ok', verb };
	}

	/**
	 * Whom `who` picks of those `call`'s authority ({@link authorityOf}) may order (`ArcRunner.canCommand`): its
	 * collective's characters, a gamemaster's characters, whom a feature lets it; else why none. Only the voice of that
	 * authority gives orders.
	 */
	private troopsOf(call:RunnerCall<TEntity>):Character<TEntity>[] | ArcResult {
		const { runner, verb, args, body } = call;
		const fail = (reason:NamingText):ArcResult => ({ status: 'failed', verb, reason });
		const authority = authorityOf(call);
		// Validation keeps command at an Arc's root; an alias or a host's law can still bring one to a unit, which takes orders.
		if (runner !== authority.voice) {
			return fail('only your commander issues orders');
		}
		const who = typeof args.who === 'string' ? args.who.trim() : '';
		if (!who) {
			return fail(`${verb} needs who`);
		}
		const cat = internalsOf(this._director).watches.catalog(runner, body);
		const named = authority instanceof Collective ? (cat ? evaluateWho(who, cat, authority) : []) : this.charactersIn(who, cat);
		const troops = named.filter((c) => authority.canCommand(c));
		if (troops.length > 0) {
			return troops;
		}
		if (named.length === 0) {
			return fail(noUnitReason(who, cat));
		}
		// One with no mind (a thing at work) is not who reads why: it is named.
		return fail(authority instanceof Collective ? `${verb} never lands on the commander` : (name) => `${named.map((c) => name(c.id)).join(', ')} takes no orders from ${authority.mind ? 'you' : name(authority.id)}`);
	}

	/** The characters `who` picks: one by its id, or an expression read over `catalog`. */
	public charactersIn(who:string, catalog:Catalog | undefined):Character<TEntity>[] {
		const one = this._director.character(who);
		if (one) {
			return [one];
		}
		const listed = readIDList(who);
		if (listed) {
			return listed.flatMap((id) => this._director.character(id) ?? []);
		}
		const r = catalog && evaluate(who, catalog);
		return r && !r.error ? idsInVal(r.value).flatMap((id) => this._director.character(id) ?? []) : [];
	}

	/**
	 * `call`'s `command` as it would be given, not given yet ({@link issue} gives it): the order and whom it reaches; else
	 * why it may not be given: no arc, no one it may order, too many, or no kit there that has what it orders.
	 */
	public checkOrder(call:RunnerCall<TEntity>):{ order:CommandOrder; troops:Character<TEntity>[] } | ArcResult {
		const arc = arcArg(call.args.arc, this._director.verbs);
		if (!arc) {
			return { status: 'failed', verb: 'command', reason: 'command needs who and arc' };
		}
		const troops = this.troopsOf(call);
		if ('status' in troops) {
			return troops;
		}
		const authority = authorityOf(call);
		const maxUnits = authority instanceof Collective ? authority.maxUnitsPerCommand : undefined;
		if (maxUnits !== undefined && troops.length > maxUnits) {
			return { status: 'failed', verb: 'command', reason: `that is ${troops.length} units; a command names ${maxUnits === 1 ? 'one' : `at most ${maxUnits}`}` };
		}
		const { none } = this.lackedBy(troops, arc);
		const group = typeof call.args.group === 'string' && call.args.group.trim() ? call.args.group.trim() : undefined;
		return none ? { status: 'failed', verb: 'command', reason: none } : { order: { verb: 'command', arc, ...group ? { group } : {}, append: call.args.append === true }, troops };
	}

	/** `command`: whom `who` picks takes `arc` as its program, from a collective's voice, a gamemaster or a thing at work. */
	private issue(call:RunnerCall<TEntity>):ArcResult {
		const order = this.checkOrder(call);
		return 'status' in order ? order : this.give(call, order.order, order.troops);
	}

	/** `order` given by `call` to `troops`: when a feature carries it ({@link Feature.carriesOrder}), else landed on all now. */
	private give(call:RunnerCall<TEntity>, order:Order, troops:readonly Character<TEntity>[]):ArcResult {
		const authority = authorityOf(call);
		const carried = internalsOf(this._director).features.reduce<ArcResult | undefined>((out, feature) => out ?? feature.carriesOrder(call, authority, order, troops), undefined);
		return carried ?? this.land(authority, order, troops);
	}

	/**
	 * `order` from `authority` lands on `troops`: a command's arc becomes their program, a tell's text a major event
	 * their minds hear. How it went, as the order's result.
	 */
	public land(authority:ArcRunner<TEntity>, order:Order, troops:readonly Character<TEntity>[]):ArcResult {
		if (order.verb === 'tell') {
			this._director.pushEvent({ kind: 'Told', text: order.text, knownBy: troops.map((c) => c.id), major: true, remember: true });
			return { status: 'ok', verb: 'tell' };
		}
		const verbs = this._director.verbs;
		const { arc, group, append } = order;
		const { some } = this.lackedBy(troops, arc);
		const taking = troops.filter((c) => !c.runs(arc));
		const name = authority.command(troops, arc, group, append ? Meet.Append : Meet.Merge);
		if (taking.length > 0) {
			internalsOf(this._director).tell('onThought', { kind: 'command', who: authority.voice.id, to: taking.map((c) => c.id), arc, text: formatArc(arc, verbs) });
		}
		// A group ordered without its name gets one, and is told it.
		const called = name && !group ? `no group= given: called them ${name}` : undefined;
		return { status: 'ok', verb: 'command', reason: some ? (show) => [called, some(show)].filter(Boolean).join('; ') : called };
	}

	/**
	 * The verbs `arc` orders that the kits of `troops` lack: `none` of them has one, and what they can do, or only `some`
	 * have. A choice passes over what its unit cannot do, and a kit read from its unit's body may grant a verb later.
	 */
	private lackedBy(troops:readonly Character<TEntity>[], arc:Arc):{ none?:NamingText; some?:(show:(id:string)=>string)=>string } {
		const kits = new Map(troops.map((c) => [c, typeof c.kit === 'function' ? undefined : c.activeVerbs()]));
		const ordered = uniq(orderedVerbs(arc));
		const lacking = ordered.map((verb) => ({ verb, by: troops.filter((c) => kits.get(c)?.has(verb) === false) })).filter(({ by }) => by.length > 0);
		const missed = this.getVerbsBeyond(troops, arc).join(', ');
		if (missed) {
			const can = uniq(troops.flatMap((c) => kits.get(c)!.list().map((spec) => spec.name))).join(', ');
			return { none: (show) => `${troops.length === 1 ? `${show(troops[0].id)} cannot` : `none of the ${troops.length} can`} ${missed}, only ${can}` };
		}
		return lacking.length === 0 ? {} : { some: (show) => lacking.map(({ verb, by }) => `${by.length} of ${troops.length} cannot ${verb} (${by.map((c) => show(c.id)).join(', ')})`).join('; ') };
	}

	/** The verbs `arc` orders that none of `troops` has in its kit; a kit read from a unit's body may grant one later, so it has them all. */
	public getVerbsBeyond(troops:readonly Character<TEntity>[], arc:Arc):string[] {
		return uniq(orderedVerbs(arc)).filter((verb) => troops.every((c) => typeof c.kit !== 'function' && !c.activeVerbs().has(verb)));
	}

	/**
	 * `tell`: the minds of whom `who` picks learn `text`, a major event each decides on for itself, kept by id from the
	 * teller's words so each reads it in its own names.
	 */
	private tellTroops(call:RunnerCall<TEntity>):ArcResult {
		const text = typeof call.args.text === 'string' ? call.args.text.trim() : '';
		if (!text) {
			return { status: 'failed', verb: 'tell', reason: 'tell needs text' };
		}
		const troops = this.troopsOf(call);
		if ('status' in troops) {
			return troops;
		}
		const minded = troops.filter((c) => c.mind);
		if (minded.length === 0) {
			return { status: 'failed', verb: 'tell', reason: (name) => `${troops.map((c) => name(c.id)).join(', ')} has no mind to tell` };
		}
		const book = call.runner.mind?.persona.names;
		const line = book ? parseTextWithIDs(text, (word) => book.idOf(word)) : [text];
		return this.give(call, { verb: 'tell', text: namingText(line) }, minded);
	}

	/**
	 * Why the Arc `owner`'s mind just wrote could never work as written. Only what no change in the world would mend: what
	 * is merely not so right now (nobody near, too far, no gold yet) is for the verb to say as it runs. A
	 * {@link BlockedArcError} when the world changed under the reply instead (a thing it saw went while it thought): no
	 * repair turn mends that, since the prompt still shows the old world, so the mind thinks again from a fresh one. The
	 * steps of the reply that `stood` before `arc` (judged already, some maybe run) give it its names and what it makes,
	 * and are not judged again.
	 */
	public arcProblem(owner:ArcRunner<TEntity>, arc:Arc, stood:Arc = []):ArcError | undefined {
		const director = this._director;
		const world = director.world;
		const currency = director.mindDefaults.currency;
		const voice = owner.voice;
		const body = director.bodyOf(voice.id);
		// Its own cache: a look at a reply must not use up the change `hasRisen` is waiting to see.
		const catalog = internalsOf(director).watches.catalog(voice, body, new SampleCache());
		const bound = new Set(['fail']);
		const program = [...stood, ...arc];
		let gone:string | undefined;
		eachStep(program, director.verbs, (step) => {
			if (step.let && !isKeptName(step.let)) {
				bound.add(step.let);
			}
			const named = typeof step.args.through === 'string' ? /^\s*(\w+)\s+in\b/.exec(step.args.through)?.[1] : undefined;
			if (named) {
				bound.add(named);
			}
			// A def's params are names in its steps.
			if (step.verb === 'def' && Array.isArray(step.args.params)) {
				step.args.params.forEach((param) => typeof param === 'string' && bound.add(param));
			}
		});
		// A watch or named query the reply's own program sets is read by name anywhere in it, before it or in an order it
		// gives. One set inside an order is read inside that order only: the one who takes it watches with its own mind.
		const ownNames = (steps:Arc, names:Set<string>):Set<string> => {
			steps.forEach((step) => {
				if ((step.verb === 'watch' || step.verb === 'def') && typeof step.args.name === 'string') {
					names.add(step.args.name);
				}
				Object.entries(step.args).forEach(([key, value]) => isArc(value) && runsInProgram(step, key) && ownNames(value, names));
			});
			return names;
		};
		ownNames(program, bound);
		/**
		 * What each step inside a block that runs apart from the program (an order) reads by name, set in that block; in an
		 * order, what every one who takes it reads too (`landmarks`), though its writer has no body to see them with.
		 */
		const blockNames = new Map<Step, ReadonlySet<string>>();
		const inBlocks = (steps:Arc, names:ReadonlySet<string>):void => steps.forEach((step) => {
			blockNames.set(step, names);
			Object.entries(step.args).forEach(([key, value]) => isArc(value) && inBlocks(value, runsInProgram(step, key) ? names : ownNames(value, new Set([...names, ...isOrder(step) ? BOUND_NAMES : []]))));
		});
		inBlocks(program, new Set());
		// What the Arc itself makes is there by the time what aims at it runs, or that step says it is not.
		const steps:Step[] = [];
		eachStep(program, director.verbs, (step) => steps.push(step));
		// A name its mind could not tell (`$Bram`) is a name all the same: who it is, the step finds as it runs.
		const known = (name:string):boolean => (name.startsWith('$') ? known(name.slice(1)) : bound.has(name) || this.isMaking(steps, name)) || isCurrency(name, currency) || !!catalog?.names.has(name)
			|| !!director.character(name) || !!director.collective(name) || !world || internalsOf(director).features.some((feature) => feature.isKnown(name)) || world.find(name) !== undefined || !!world.isItem?.(name);
		let problem:string | undefined;
		/** The text of the reply the problem is about. */
		let at:string | undefined;
		/** The arg that holds it. */
		let arg:ArgPath | undefined;
		const fault = (why:string | undefined, where:string, path:ArgPath):void => {
			if (problem === undefined && why) {
				[problem, at, arg] = [why, where, path];
			}
		};
		eachStep(arc, director.verbs, (step, verbs) => {
			const spec = verbs.get(step.verb);
			const knownHere = (name:string):boolean => known(name) || !!blockNames.get(step)?.has(name);
			for (const [key, value] of Object.entries(step.args)) {
				const kind = argKind(spec, key);
				const path:ArgPath = `${step.verb}.${key}`;
				if (typeof value === 'string' && (kind === 'watch' || kind === 'expr' || (kind === 'id' && /[(.]|=>/.test(value)))) {
					const why = this.exprProblem(value, catalog, knownHere);
					// The step and arg, never the text at fault: a quoted mistake is copied.
					fault(why && `in ${step.verb}'s ${key}: ${why}`, value, path);
				}
				// Only the step that runs next, of a stock verb (`say`, or one the world runs): something can come to be by a later
				// one, and a host's own verb may aim at what only it knows.
				else if (kind === 'id' && typeof value === 'string' && step === firstStep(arc) && (step.verb === 'say' || !!internalsOf(director).worldVerbs.getHandler(step.verb)) && !argOf(spec, key)?.ignoreUnknown && !knownHere(bareName(value))) {
					gone ??= problem === undefined ? this.goneSince(voice, bareName(value)) : undefined;
					fault(gone ?? `there is no ${bareName(value)}`, bareName(value), path);
				}
				else if (kind === 'bundle' && isCountMap(value)) {
					const notItem = world?.isItem && Object.keys(value).find((name) => !isCurrency(name, currency) && !world.isItem!(name) && !this.isMaking(steps, name));
					fault(notItem ? `'${notItem}' is not an item: the terms of a trade are {"ItemName":count}` : undefined, notItem || '', path);
				}
			}
		});
		const reason = problem ?? this.lawProblem(owner, program) ?? this.commandProblem(owner, arc, stood) ?? this.featureProblem(owner, arc);
		return reason === undefined ? undefined : reason === gone ? new BlockedArcError(reason, at, arg) : reason === problem ? new ArcError(reason, at, arg) : new ArcError(reason);
	}

	/**
	 * Why an arc may not aim at `id`, which nothing in the world answers to, when the mind has seen it: it was there when it
	 * looked and went while it thought (burned, picked up). Undefined for a name it never saw.
	 */
	private goneSince(voice:ArcRunner<TEntity>, id:string):string | undefined {
		const name = voice.mind?.nameOf(id) ?? id;
		return internalsOf(voice.persona.memory).tagged(seenTag(id)).length > 0 ? `${name} is gone since you looked` : undefined;
	}

	/**
	 * Why `expr` can never work: it does not read, misuses the language, names a function bare where a value goes
	 * (`floor is no name: a thing's value reads as ThingA.floor`), or names what is not in this world.
	 */
	private exprProblem(expr:string, catalog:Catalog | undefined, known:(name:string)=>boolean):string | undefined {
		const broken = watchProblem(expr, catalog);
		if (broken || !catalog) {
			return broken;
		}
		const { error } = evaluate(expr, catalog);
		if (error?.reason === ScoldReason.FieldCall || error?.reason === ScoldReason.Misuse) {
			return error.message;
		}
		const toks = lex(expr);
		const params = lambdaParams(toks);
		if (this._director.mindDefaults.repairUnknownFields) {
			const plain = expr.replace(/"[^"]*"|'[^']*'/g, ' ');
			const entities = [catalog.me, ...catalogEntities(catalog)];
			const read = [...params].flatMap((param) => [...plain.matchAll(new RegExp(`\\b${param}\\.(\\w+)\\b(?!\\s*\\()`, 'g'))].map((m) => m[1]));
			const unread = read.find((field) => !ALWAYS_FIELDS.has(field) && !entities.some((entity) => entity.fields?.[field] !== undefined));
			if (unread) {
				return `no one has a field '${unread}'. What something is, its tag: u is "TagA"`;
			}
		}
		const named = sentenceWords(expr, catalog);
		const words = toks
			.filter((tok, n) => tok.kind === 'ident' && !named.has(tok.raw) && !['dot', 'qdot'].includes(toks[n - 1]?.kind) && toks[n + 1]?.kind !== 'lp' && !params.has(tok.raw) && !WATCH_WORDS.has(tok.raw))
			.map((tok) => tok.raw);
		// A function named bare is no value (`floor == "top"` for a thing's floor): said how a thing's value reads.
		const compared = (n:number):boolean => [toks[n - 1]?.kind, toks[n + 1]?.kind].some((kind) => kind !== undefined && COMPARISONS.has(kind));
		const uncalled = toks.find((tok, n) => words.includes(tok.raw) && tok.kind === 'ident' && compared(n) && evaluate(tok.raw, catalog).value.kind === 'fn')?.raw;
		if (uncalled !== undefined) {
			return `${uncalled} is no name: a thing's value reads as ThingA.${uncalled}`;
		}
		const unknown = words.find((word) => !known(word) && evaluate(word, catalog).value.kind === 'absent');
		return unknown ? `there is no ${unknown}` : undefined;
	}

	/** Whether one of `steps` makes what is called `name`, or tags with it. */
	private isMaking(steps:Arc, name:string):boolean {
		return steps.some((step) => (step.verb === 'tag' && step.args.name === name) || internalsOf(this._director).features.some((feature) => feature.isMaking(step, name)));
	}

	/** Why a step of `arc` could never work, as a feature finds it ({@link Feature.stepProblem}), in `owner`'s own names. */
	private featureProblem(owner:ArcRunner<TEntity>, arc:Arc):string | undefined {
		const { features } = internalsOf(this._director);
		let problem:NamingText | undefined;
		eachStep(arc, this._director.verbs, (step) => {
			for (const feature of features) {
				problem ??= feature.stepProblem(owner, step);
			}
		});
		return problem && showNamingText(problem, (id) => owner.mind?.nameOf(id) ?? id);
	}

	/** A law past the cap, or one it has already under another name. */
	private lawProblem(owner:ArcRunner<TEntity>, arc:Arc):string | undefined {
		const own = owner.laws.filter((law) => lawGroup(law.name) === '');
		let count = own.length;
		for (const step of arcSteps(arc)) {
			const name = typeof step.args.name === 'string' ? step.args.name : undefined;
			if (step.verb === 'unlaw') {
				count -= own.some((law) => law.name === name) ? 1 : 0;
			}
			if (step.verb !== 'law') {
				continue;
			}
			const body = arcArg(step.args.arc, this._director.verbs);
			const twin = owner.laws.find((law) => law.name !== name && law.watch === String(step.args.watch ?? '').trim()
				&& (step.args.who ?? law.who) === law.who && !!body && sameProgram(law.arc, body));
			if (twin) {
				return `that is your law ${twin.name} already`;
			}
			count += own.some((law) => law.name === name) ? 0 : 1;
			if (count > owner.maxLaws) {
				return `you have ${own.length} laws, the most you can (${own.map((law) => law.name).join(', ')}): unlaw one first`;
			}
		}
		return undefined;
	}

	/**
	 * An order that reaches no one right now, whom it asks for being a matter of who stands: a `command` or `tell` whose
	 * `who` picks none of those `owner` may order. Its own earlier groups count, and whom its earlier steps make or tag,
	 * those that `stood` before it too.
	 */
	private commandProblem(owner:ArcRunner<TEntity>, arc:Arc, stood:Arc):string | undefined {
		if (!arc.some((step) => step.verb === 'command' || step.verb === 'tell')) {
			return undefined;
		}
		const authority = collectiveOf(owner) ?? owner;
		const catalog = internalsOf(this._director).watches.catalog(owner.voice);
		// A collective reads `who` over its view; a gamemaster finds a character by its id without one.
		if (authority instanceof Collective && !catalog) {
			return undefined;
		}
		const program = [...stood, ...arc];
		const groups:string[] = [];
		for (const [i, step] of program.entries()) {
			if ((step.verb !== 'command' && step.verb !== 'tell') || typeof step.args.who !== 'string') {
				continue;
			}
			const who = step.args.who;
			const isJudged = i >= stood.length;
			const named = authority instanceof Collective ? evaluateWho(who, catalog!, authority) : this.charactersIn(who, catalog);
			// Whom an earlier step makes, tags or binds (`let raiders = spawn(…)`) is known only as the program runs.
			const before = program.slice(0, i);
			const isMade = (who.match(/\w+/g) ?? []).some((word) => this.isMaking(before, word) || before.some((earlier) => earlier.let === word));
			if (isJudged && named.length === 0 && !isMade && !groups.some((group) => who.includes(group))) {
				return showNamingText(noUnitReason(who, catalog), (id) => owner.mind?.nameOf(id) ?? id);
			}
			if (isJudged && named.length > 0 && !named.some((character) => authority.canCommand(character))) {
				return authority instanceof Collective ? `${step.verb} never lands on the commander` : `${named.map((c) => owner.mind?.nameOf(c.id) ?? c.id).join(', ')} takes no orders from you`;
			}
			if (typeof step.args.group === 'string') {
				groups.push(step.args.group);
			}
		}
		return undefined;
	}
}

import { parseArcText } from '../arc/arc-parse.js';
import { withLoneWait } from '../arc/choose.js';
import { arcArg } from '../arc/wire.js';
import { arcSteps, ArcError, BlockedArcError, type Arc, type ArcResult, type Step } from '../arc/arc-types.js';
import { choicePrompt, decide, decisionText, type Candidate, type ChoicePrompt, type PickPlace } from '../character/choice.js';
import { lawGroup } from '../arc/laws.js';
import type { ArcRunner, ArcRunnerJSON } from '../character/arc-runner.js';
import { Character, type CharacterJSON } from '../character/Character.js';
import type { KitSource } from '../character/character-types.js';
import type { NameTarget } from '../character/NameBook.js';
import { Collective, type CollectiveJSON } from '../collective/Collective.js';
import { Gamemaster, type GamemasterJSON } from '../character/Gamemaster.js';
import { idsIn, namedText } from '../character/text-with-ids.js';
import { hand, internalsOf } from '../internals.js';
import { Mind, mindTools, type MindJSON, type MindSettings } from '../mind/mind.js';
import type { FollowUpOptions, LookupRound, MindEvent, Sense, StepFailure, ThoughtEvent, ToolSpec } from '../mind/mind-types.js';
import { buildCatalog } from '../expr/natives.js';
import { evaluate, textOf, type EvalResult } from '../expr/eval.js';
import { fillTextHoles, needsFilling } from '../expr/holes.js';
import { sectionsOf, type PromptSections } from './prompt-sections.js';
import { ABSENT, ExprError, SampleCache, type Catalog, type ExprVal, type NativeFn } from '../expr/expr-types.js';
import type { Stringifiers } from '../perception/stringifiers.js';
import { evaluateWho, lawMatches } from '../collective/who.js';
import { BOUND_NAMES } from '../arc/validate.js';
import { createArcSession, DEFAULT_REARM, firstStartable, pollArcSession, reactionOf, watchIsTrue, type ArcHandler, type ArcSession, type LastChoice, type Picked, withBindings } from '../arc/run.js';
import { PriorityMindQueue, type MindQueue, ThoughtReason, type ThoughtRow } from '../think/queue.js';
import { callEach, type ArcRunnerSpec, type CharacterSpec, type CollectiveSpec, type Condition, type DirectorLog, type GameWatch, type GamemasterSpec, type SeenName, type RunnerCall, type VerbHandler } from './director-types.js';
import { ModelRegistry, type LiveModel } from './model-registry.js';
import { ModelRole } from './ModelRole.js';
import type { ModelProvider } from './ModelProvider.js';
import type { JsonValue } from '../json.js';
import type { MemoryJSON } from '../memory/store.js';
import { checkAxes } from '../world/axes.js';
import { OffersFeature } from '../world/OffersFeature.js';
import type { HostWorld } from '../world/world-types.js';
import { withGround } from '../world/points.js';
import type { Dial } from '../world/DialsFeature.js';
import { ThingValues, type ThingValuesJSON } from '../world/ThingValues.js';
import type { ValueType } from '../world/value-spec.js';
import { isFallen } from '../world/lookup.js';
import { InventoryFeature } from '../perception/carrying.js';
import type { Feature, FeatureTick } from './Feature.js';
import { GoalsFeature } from '../character/GoalsFeature.js';
import { SeemsFeature } from '../mind/SeemsFeature.js';
import { GUARD_OF_INVENTIONS, GuardFeature, INVENTION_GUARD, INVENTION_REASONING, INVENTION_RULE } from '../judge/GuardFeature.js';
import { INVENTED_VERBS } from '../judge/judge-verbs.js';
import { DiceFeature } from '../mind/DiceFeature.js';
import { Registry } from './Registry.js';
import { Verbs } from './Verbs.js';
import { WorldVerbsFeature } from '../world/WorldVerbsFeature.js';
import { Runners, collectiveOf, ownMindOf } from './Runners.js';
import { Dispatcher } from './Dispatcher.js';
import { Watches } from './Watches.js';
import { compact, defined, mapValues, sortBy, uniq } from '../utils/collections.js';

/** What `choose` is asking, and of whom: what `withChoose`'s sections read. */
export interface ChooseAsk<TEntity = unknown> {
	runner:ArcRunner<TEntity>;
	/** Its goal, its holes filled. */
	goal:string;
	/** Each choice as the System One reads it, by name. */
	criteria:{ readonly [criterion:string]:string };
}

/** One of those a list to pick from may come to: its id, the game's own body for it (none for what is carried), how far it is. */
export interface PickCandidate<TEntity = unknown> {
	id:string;
	body:TEntity | undefined;
	distance:number | undefined;
}

/** Whose pick it is and what for: the one choosing and its body, the verb and arg, the goal, and whom this list came to last time. */
export interface PickAsk<TEntity = unknown> {
	runner:ArcRunner<TEntity>;
	body:TEntity | undefined;
	verb:string;
	arg:string;
	/** Its goal, its holes filled. */
	goal:string;
	/** The id the same list came to at the runner's last pick, if it picked from it. */
	last:string | undefined;
}

/** Where `candidate` comes among the others of a list to pick from: the lowest first, as `sortBy`. */
export type PickSorter<TEntity = unknown> = (candidate:PickCandidate<TEntity>, ask:PickAsk<TEntity>)=>number;

/** What a System One reads before `choose` picks: each default a switch, `true` unless set `false`, then the game's own. */
export interface ChooseOptions<TEntity = unknown> extends PromptSections<ChooseAsk<TEntity>> {
	/** Who chooses, what it is doing, how its last pick went, the nearest other. */
	state?:boolean;
	/** Whom each choice is about now, with their health and distance, beside it. */
	targets?:boolean;
	/**
	 * The game's order of a list to pick from, by verb and arg (`{ heal: { target: (c) => c.body.hp / c.body.maxHP } }`):
	 * the lowest first, before the list is cut to the System One's `maxOptionsPerPick`. Equal numbers keep the library's
	 * order (`STANDOUTS`, then the nearest first), `NaN` goes last, and a sorter that throws is logged and leaves that
	 * list in the library's order. A verb's arg not listed keeps the library's order.
	 */
	sortBy?:{ readonly [verb:string]:{ readonly [arg:string]:PickSorter<TEntity> } };
}

/** Game seconds between the tries `tick` makes to connect while the servers do not answer. */
const RETRY_SECONDS = 3;

/** The library's senses that keep this order in a prompt, whenever each is added: what one carries, after what it sees, then its screens. */
const SENSE_ORDER = ['sight', 'carrying', 'screens'];

/** A save of the whole director: every runner, every memory, each feature's state and the clock (`ArcDirector.toJSON`). */
export interface DirectorJSON {
	characters:{ [id:string]:CharacterJSON };
	collectives:{ [id:string]:CollectiveJSON };
	gamemasters?:{ [id:string]:GamemasterJSON };
	/** The runners of a game's own class (`addArcRunner`): each one's own part, and its mind if it has one. */
	arcRunners?:{ [id:string]:ArcRunnerJSON & { mind?:MindJSON } };
	/** Every memory of the runners, once each, with who knows it. */
	memories:MemoryJSON[];
	/** Each feature's own state, by its `saveKey` (`Feature.toJSON`): the open offers, the feelings shown. */
	features?:{ [key:string]:JsonValue };
	/** The values set on things (`ThingValues`), by thing and name. */
	values?:ThingValuesJSON;
	/** The director's `time`, which every time in the save is on. */
	time?:number;
}

/** What the director hands its parts (`internalsOf`): its features, each other, and what of the core they call back. */
export interface DirectorFields<TEntity> {
	features:readonly Feature<TEntity>[];
	worldVerbs:WorldVerbsFeature<TEntity>;
	runners:Runners<TEntity>;
	watches:Watches<TEntity>;
	dispatcher:Dispatcher<TEntity>;
	/** Thoughts ready to start: a mind that leaves the runners leaves them. */
	readyThought:ThoughtRow[];
	/** Whether a thought of mind `mindID` that may start is due: queued, or ready and waiting for a slot of its model; with `except`, one for another reason. */
	thoughtDue:(mindID:string, except?:ThoughtReason)=>boolean;
	/** Asks a runner's System One which of `choices` serves `goal`, the one way it is asked (`RunnerDeps.systemOne`). */
	pick:(runner:ArcRunner<TEntity>, goal:string, choices:{ [choice:string]:Arc | string }, last?:LastChoice, names?:ReadonlyMap<string, ExprVal>)=>Promise<Picked>;
	/** The model role a runner's System One is, or undefined for none. */
	systemOneOf:(runner:ArcRunner<TEntity>)=>string | undefined;
	/** The game's rules as `mind` reads them (`withRules`). */
	rulesFor:(mind:Mind<TEntity>)=>string[];
	/** Whether `failure` goes back for repair (`withFailedStepRepair`). */
	isFailureRepaired:(failure:StepFailure<TEntity>)=>boolean;
	/** When a mind's next thought goes on with its last one's conversation (`withFollowUps`). */
	followUps:FollowUpOptions<TEntity>;
	/** Whether a thought's lookups are kept as a line of facts (`withLookupFacts`). */
	areLookupsKept:(round:LookupRound<TEntity>)=>boolean;
	/** What each `on*` added. */
	listeners:Listeners<TEntity>;
	/** Call every listener `on` added, each guarded ({@link callEach}). */
	tell<K extends keyof Listeners<TEntity>>(on:K, ...args:Parameters<Listeners<TEntity>[K][number]>):void;
	/** `law` and `unlaw`, which the core runs. */
	law:(runner:ArcRunner<TEntity>, step:Step)=>ArcResult;
	/** Whether the character `id` perceives `event`, as `pushEvent` tells it. */
	isPerceivedBy:(event:MindEvent, id:string)=>boolean;
	/** `world` with the places of the ground every feature names ({@link Feature.namedGround}) found in it as things are. */
	ground:(world:HostWorld<unknown>)=>HostWorld<unknown>;
}

/** What each `on*` added, by the method's name, in order: every one is called. */
type Listeners<TEntity> = {
	onLog:((entry:DirectorLog)=>void)[];
	onStep:((call:RunnerCall<TEntity, Character<TEntity>>, result:ArcResult)=>void)[];
	onThought:((event:ThoughtEvent)=>void)[];
	onAbortArc:((id:string)=>void)[];
	onCommanderVacant:((collective:Collective<TEntity>, character:Character<TEntity>)=>void)[];
};

/** Whether an interval of `every` seconds that last fired at `last` is due at `now` (game time adds up in floating point). */
function due(last:number | undefined, every:number, now:number):boolean {
	return last === undefined || now - last >= every - 1e-6;
}

/**
 * `TEntity`: the game's own type for things in its world (`withWorld`). A character's is its body, which the game is
 * handed back in every verb, sense and watch of that character.
 */
export class ArcDirector<TEntity = unknown> {
	// ---- Lifecycle ----

	/** The runners are built from the specs (`wire`). Every builder works before and after. */
	private _wired = false;
	private _connected = false;
	/** A `connect` under way: one at a time. */
	private _connecting:Promise<void> | undefined;
	/** The game time `tick` next tries to connect at, while not connected. */
	private _retryAt = 0;
	private _disposed = false;
	private _time = 0;
	private readonly _listeners:Listeners<TEntity> = { onLog: [], onStep: [], onThought: [], onAbortArc: [], onCommanderVacant: [] };

	/**
	 * Whether its minds think. False (a game's AI paused): `tick` still runs time, laws, programs, waits and moves, so a
	 * player's own steps go on, but it neither connects on its own nor starts a thought, and what would wake one is dropped.
	 */
	public isThinking = true;

	/** Its servers and models answered: thoughts run. Until then laws, programs and moves still run on every tick. */
	public get connected():boolean {
		return this._connected && !this._disposed;
	}

	/**
	 * Wires the runners if they are not yet, then connects every server and model, and resolves once they answer (loaded and
	 * warm). Rejects with the first assembly or connection error, which `onLog` hears too; called again, it tries again.
	 * Optional: `tick` does the same on its own, every 3 game seconds until they answer.
	 */
	public async connect():Promise<this> {
		if (this._disposed) {
			throw new Error('ArcDirector disposed');
		}
		try {
			this.wire();
			if (!this._connected) {
				this._connecting ??= this.connectInference().finally(() => {
					this._connecting = undefined;
				});
				await this._connecting;
			}
		}
		catch (err:unknown) {
			const text = err instanceof Error ? err.message : String(err);
			this.log({ name: 'ArcDirector', message: text });
			throw err instanceof Error ? err : new Error(text);
		}
		return this;
	}

	/**
	 * Build the runners from the specs, once: the first `tick`, and every accessor that hands out runners, call it.
	 * Throws, building nothing, when a kit names what nothing registers or a spec does not hold together.
	 */
	private wire():void {
		if (this._wired || this._disposed) {
			return;
		}
		// Set first: a host's world asked while wiring may ask for the runners again.
		this._wired = true;
		try {
			this.syncVerbSchemas();
			this._runners.reportMissingNames();
			this._runners.wireAll(this._runners.stored);
			this._runners.stored = undefined;
		}
		catch (err) {
			this._runners.clear();
			this._wired = false;
			throw err;
		}
	}

	/** {@link wire}, its failure logged as `connect` logs it: how a director that does not think wires on its own. */
	private wireOrLog():void {
		try {
			this.wire();
		}
		catch (err:unknown) {
			this.log({ name: 'ArcDirector', message: err instanceof Error ? err.message : String(err) });
		}
	}

	/** A setting the runners copied when they were wired changed (`Runners.rewire`). A running arc goes on; its next step sees the new kit. */
	private rewire():void {
		if (!this._wired) {
			return;
		}
		this.syncVerbSchemas();
		this._runners.rewire();
	}

	/** Write `entry` to the log `onLog` hears. */
	public log(entry:DirectorLog):void {
		// A listener that throws is not logged: that would only ask it again.
		callEach('onLog', this._listeners.onLog, [entry]);
	}

	/** Hear what the director logs: models, picks, failures. Each call adds a listener. */
	public onLog(fn:(entry:DirectorLog)=>void):this {
		this._listeners.onLog.push(fn);
		return this;
	}

	/** Call every listener `on` added, each guarded: one that throws is logged, and the rest still hear. */
	private tell<K extends keyof Listeners<TEntity>>(on:K, ...args:Parameters<Listeners<TEntity>[K][number]>):void {
		callEach(on, this._listeners[on] as ((...a:typeof args)=>void)[], args, (entry) => this.log(entry));
	}

	/** Game seconds its ticks have added up to: the clock its deadlines, rearms and memories go by. A save keeps it. */
	public get time():number {
		return this._time;
	}

	/**
	 * `dt` game seconds pass: laws, programs, moves, sounds and talk run, ready minds think once connected, and a thing at
	 * work that has gone idle gives up its runner. Until then it connects on its own (wiring the runners first) every 3
	 * game seconds, or only wires them while it is not {@link isThinking}; what goes wrong goes to `onLog`, and nothing
	 * runs while the runners cannot be wired. A `dt` of 0 or less (a paused game) does nothing.
	 */
	public tick(dt:number):void {
		if (this._disposed || !(dt > 0)) {
			return;
		}
		this._time += dt;
		const now = this._time;
		if (!this._connected && !this._connecting && now >= this._retryAt) {
			this._retryAt = now + RETRY_SECONDS;
			if (this.isThinking) {
				void this.connect().catch(() => undefined);
			}
			else {
				this.wireOrLog();
			}
		}
		if (!this._wired) {
			return;
		}
		const think = this.isThinking && due(this._thoughtAt ??= now, this._intervals.think, now);
		if (think) {
			this._thoughtAt = now;
		}
		const rows = this._runners.ordered();
		// Whose watches are asked this tick: each runner's every `watch` interval, at a turn of its own within it.
		const turn = new Set<ArcRunner<TEntity>>();
		rows.forEach((row, i) => {
			if (due(row.watchedAt, this._intervals.watch, now)) {
				// Its first ask counts as made a share of the interval ago, by its place among the runners: from then on they
				// take turns, and ticks shorter than the interval share the asking.
				row.watchedAt = row.watchedAt === undefined ? now - this._intervals.watch * i / rows.length : now;
				turn.add(row.runner);
			}
			internalsOf(row.runner).stamp(now, row.watchedAt);
			row.runner.refreshKit();
		});
		const watch = turn.size > 0;
		for (const mind of this.minds()) {
			internalsOf(mind).stamp(now);
		}
		const step:FeatureTick = { dt, now, watch, think };
		this._features.forEach((feature) => feature.beforeWatches(step));
		// Built only for the minds whose watches are asked this tick: a view per character is not cheap.
		const catalogs = {
			get: (id:string):Catalog | Catalog[] | undefined => {
				try {
					const mind = this.mindByID(id);
					return mind && this._watches.catalogsFor(mind);
				}
				catch {
					return undefined;
				}
			},
		};
		this._readyThought.push(...this._queue.tick(dt, think ? catalogs : undefined));
		this._dispatcher.tickWaits();
		this._features.forEach((feature) => feature.beforeMoves(step));
		this._dispatcher.mover.tick();
		this._features.forEach((feature) => feature.afterMoves(step));
		for (const row of rows) {
			row.cache.commit();
		}
		if (watch) {
			this.tickAllLaws(turn);
		}
		this._features.forEach((feature) => feature.beforeThoughts(step));
		this.drain(now);
		this._runners.dropIdleAutomata();
	}

	// ---- Features ----

	/** Every feature added, lowest `order` first, then in the order they were added. */
	private readonly _features:Feature<TEntity>[] = [];
	private readonly _runners = new Runners<TEntity>(this);
	private readonly _watches = new Watches<TEntity>(this);
	private readonly _dispatcher = new Dispatcher<TEntity>(this);

	/** Every director has every mind's own tools, goals reached, offers, the world verbs, `seems`, dice and a Guard. */
	constructor() {
		hand(this, {
			features: this._features,
			worldVerbs: this._worldVerbs,
			runners: this._runners,
			watches: this._watches,
			dispatcher: this._dispatcher,
			readyThought: this._readyThought,
			thoughtDue: (mindID, except) => this.thoughtDue(mindID, except),
			pick: (runner, goal, choices, last, names) => this.pick(runner, goal, choices, last, names),
			systemOneOf: (runner) => this.systemOneOf(runner),
			rulesFor: (mind) => sectionsOf({}, this._rules, mind),
			isFailureRepaired: (failure) => this._isFailureRepaired(failure),
			followUps: this._followUps,
			areLookupsKept: (round) => this._areLookupsKept(round),
			listeners: this._listeners,
			tell: (on, ...args) => this.tell(on, ...args),
			law: (runner, step) => this.handleLaw(runner, step),
			isPerceivedBy: (event, id) => this.perceiverOf(event)(id),
			ground: (world) => withGround(world, ...this._features.map((feature) => feature.namedGround())),
		} satisfies DirectorFields<TEntity>);
		Object.entries(mindTools<TEntity>()).forEach(([name, tool]) => this.tools.add(name, tool));
		this.addFeature(new GoalsFeature<TEntity>()).addFeature(this.offers).addFeature(this._worldVerbs).addFeature(new SeemsFeature<TEntity>()).addFeature(new DiceFeature<TEntity>())
			.addFeature(new GuardFeature<TEntity>().configure('Guard', {}).configure(INVENTION_GUARD, { for: (runner) => this.gamemaster(runner.id) !== runner, on: INVENTED_VERBS, how: GUARD_OF_INVENTIONS, constraints: [INVENTION_RULE], reasoningBudget: INVENTION_REASONING, reasoningWrapUpAt: INVENTION_REASONING - 200 }));
	}

	/**
	 * Add `feature`, any time: it installs at once (its verbs, tools and senses), and one added to runners already wired
	 * meets every character, collective and mind in it. Adding it again does nothing.
	 */
	public addFeature(feature:Feature<TEntity>):this {
		if (this._features.includes(feature)) {
			return this;
		}
		if (feature.saveKey !== undefined && this._features.some((other) => other.saveKey === feature.saveKey)) {
			throw new Error(`ArcDirector: two features save as '${feature.saveKey}'`);
		}
		internalsOf(feature).attach(this);
		const after = this._features.findIndex((other) => other.order > feature.order);
		this._features.splice(after < 0 ? this._features.length : after, 0, feature);
		feature.install();
		if (this._runners.isWired) {
			for (const { runner } of this._runners.rows.values()) {
				feature.runnerAdded(runner);
			}
		}
		return this;
	}

	/**
	 * The feature of `type` on this director, if any, as a component of it is found. For a game's own: a built-in
	 * has its `get*` shortcut (`getSight()`), typed with this director's `TEntity`.
	 */
	public getFeature<F>(type:abstract new (...args:never[])=>F):F | undefined {
		return this._features.find((feature) => feature instanceof type) as F | undefined;
	}

	/**
	 * The feature of `type` here, else `create()`; `configure` it, then add it if it is new, so it installs configured. What
	 * a built-in feature's `with*` shortcut does, so a second call configures the same feature again (`withMap`, `withTalk`, …).
	 */
	public configureFeature<F extends Feature<TEntity>>(type:abstract new (...args:never[])=>F, create:()=>F, configure?:(feature:F)=>void):this {
		const feature = this.getFeature(type) ?? create();
		configure?.(feature);
		return this.addFeature(feature);
	}

	/** The laws and routine of each runner whose `turn` it is, and each collective's laws on those of its characters. */
	private tickAllLaws(turn:ReadonlySet<ArcRunner<TEntity>>):void {
		for (const { runner } of this._runners.rows.values()) {
			if (!(runner instanceof Character) || !turn.has(runner)) {
				continue;
			}
			if (!runner.collective) {
				this.tickLaws(runner);
			}
			this.tickRoutine(runner);
		}
		for (const { runner } of this._runners.rows.values()) {
			if (!(runner instanceof Collective)) {
				continue;
			}
			// Whatever brought it down, a mind does not go on thinking through it.
			const commander = runner.commander;
			if (commander && turn.has(runner) && isFallen(this._world, commander.id)) {
				internalsOf(runner).vacate(commander);
			}
			this.tickCollectiveLaws(runner, turn);
		}
		for (const { runner } of this._runners.rows.values()) {
			if (!(runner instanceof Character) && !(runner instanceof Collective) && turn.has(runner)) {
				this.tickLaws(runner);
			}
		}
	}

	public dispose():void {
		this._disposed = true;
		this._runners.clear();
		this.models.dispose();
	}

	// ---- Inference ----

	/** The providers and the one index of model roles on them; every request timed (`infer`) and logged (`onLog`). */
	public readonly models = new ModelRegistry((entry) => this.log(entry), () => this._runners.pool.forgetMeaning());

	/** `provider` under its name, any time, in place of one named alike; each role it holds moves to it. */
	public addProvider(provider:ModelProvider):this {
		this.models.addProvider(provider);
		return this;
	}

	/** Provider `name`; each `get*` shortcut gives its own kind typed (`getLMStudio`). */
	public getProvider(name:string):ModelProvider | undefined {
		return this.models.getProvider(name);
	}

	/** Model `role`, or the default when it is omitted or gone, once its provider answered. */
	public getModel(role?:string):LiveModel | undefined {
		return this.models.live(role);
	}

	/** A chat model, unless no runner has a mind: characters the host drives, or that keep to their routines. */
	private needsChat():boolean {
		return this._runners.collectiveSpecs.size > 0
			|| this._runners.gamemasterSpecs.size > 0
			|| [...this._runners.arcRunnerSpecs.values()].some((spec) => spec.mind)
			|| [...this._runners.solo.values()].some((spec) => spec.mind)
			|| Object.values(this._runners.stored?.characters ?? {}).some((json) => json.mind);
	}

	private async connectInference():Promise<void> {
		await this.models.start();
		if (!this.models.live() && this.needsChat()) {
			throw new Error('ArcDirector: no inference (addLMStudio / addOllama / addLlamaCPP / addWllama / addFake / addProvider)');
		}
		this._connected = true;
	}

	// ---- Choice (System One picking) ----

	/**
	 * What `id`'s System One would be asked now to pick among `choices` (arcs, or arc text), as `choose` words it
	 * ({@link choicePrompt}); undefined when none can run. `doing` and `last` stand in for its verb and last choice.
	 */
	public choiceQuestion(id:string, choices:{ [choice:string]:Arc | string }, { doing, last }:{ doing?:string; last?:LastChoice } = {}):Pick<ChoicePrompt, 'state' | 'criteria'> | undefined {
		const runner = this.character(id) ?? this.collective(id);
		if (!runner) {
			throw new Error(`no character or collective ${id}`);
		}
		const arcs = mapValues(choices, (arc) => (typeof arc === 'string' ? parseArcText(arc, this.verbs) : arc));
		const prompt = this.choiceQuestionOf(runner, withLoneWait(arcs), doing ?? runner.verb, last);
		return prompt && { state: prompt.state, criteria: prompt.criteria };
	}

	/**
	 * The first question for `choices`, each its Arc or the line a game's own code goes by, with what `withChoose` adds,
	 * read in `catalog` (the runner's view by default).
	 */
	private choiceQuestionOf(runner:ArcRunner<TEntity>, choices:{ [choice:string]:Arc | string }, verb:string, last:LastChoice | undefined, goal = '', catalog = runner.catalog?.()):ChoicePrompt | undefined {
		const { state = true, targets = true, add, replace } = this._choose;
		const own = this.systemOneOf(runner);
		const prompt = choicePrompt({
			id: runner.id, verb, last, catalog, choices, verbs: this.verbs, targets, goal, details: this._watches.stringifiers.details,
			limit: own ? this.models.limitOf(own) : undefined,
			order: (place, candidates) => this.gameOrder(runner, goal, last, place, candidates),
		});
		return prompt && { ...prompt, state: sectionsOf({ state: state ? prompt.state : undefined }, { add, replace }, { runner, goal, criteria: prompt.criteria }).join('\n') };
	}

	/** `candidates` of a list to pick from in the game's order (`withChoose({ sortBy })`), from the library's; as they are where it gives none. */
	private gameOrder(runner:ArcRunner<TEntity>, goal:string, last:LastChoice | undefined, { verb, arg, list }:PickPlace, candidates:Candidate[]):Candidate[] {
		const sorter = this._choose.sortBy?.[verb]?.[arg];
		if (!sorter) {
			return candidates;
		}
		const lastPick = last?.picks?.[list];
		const ask:PickAsk<TEntity> = { runner, body: this.bodyOf(runner.id), verb, arg, goal, last: Array.isArray(lastPick) ? lastPick[0] : lastPick };
		try {
			return sortBy(candidates, (c) => {
				const n = sorter({ id: c.entity.id, body: this.bodyOf(c.entity.id), distance: c.distance }, ask);
				return Number.isNaN(n) ? Infinity : n;
			});
		}
		catch (err) {
			this.log({ name: runner.id, message: `withChoose sortBy ${verb}.${arg}: ${err instanceof Error ? err.message : String(err)}`, error: true });
			return candidates;
		}
	}

	/** What a System One reads before `choose` picks (`withChoose`). */
	private _choose:ChooseOptions<TEntity> = {};

	/**
	 * What a System One reads before `choose` picks, beside its goal and choices, and the game's order of a list it picks
	 * from: `withChoose({ targets: false, add: { bell: (ask) => (bell.ringing ? 'The alarm bell rings' : undefined) } })`.
	 * A second call replaces the options it gives.
	 */
	public withChoose(options:ChooseOptions<TEntity>):this {
		this._choose = { ...this._choose, ...options };
		return this;
	}

	/** Whether a failed step goes back for repair (`withFailedStepRepair`). */
	private _isFailureRepaired:(failure:StepFailure<TEntity>)=>boolean = () => true;

	/**
	 * Which steps of a reply go back for repair when they fail as they run, while its thought is still open: one that failed
	 * at once, or while the model still wrote the rest. What stands of the reply runs on, and the model replaces the rest,
	 * as it does a reply that does not read; the program's end on such a failure wakes no other thought. `decide` answers
	 * for each (its mind, the step, and how it went); every one goes back without it. Only while repairs are left
	 * (`withMind({ repairRetries })`); a step that fails later is the next thought's, as any arc's end is. To let walkers
	 * find out on the way that the way is blocked, and remember it: `withFailedStepRepair(({ step }) => step.verb !==
	 * 'go_to')`. A second call replaces the first.
	 */
	public withFailedStepRepair(decide:(failure:StepFailure<TEntity>)=>boolean):this {
		this._isFailureRepaired = decide;
		return this;
	}

	/** When a mind's next thought goes on with its last one's conversation (`withFollowUps`). */
	private readonly _followUps:FollowUpOptions<TEntity> = {};

	/**
	 * Which program ends a mind's next thought answers by going on with the conversation of the thought that wrote the
	 * program, rather than from a fresh prompt: its reply is followed by a turn saying how the program ended and every part
	 * of its prompt that changed since. `when` answers for each end (its mind and the program's result); without it, every
	 * program end is followed up, whatever its status. Only while its system prompt is unchanged and the conversation, the
	 * turn and the reply to come fit the model's context. A follow-up that would not fit starts its thought fresh, after the
	 * mind asks its model, on the old conversation as it stands, to keep it as one memory (Goal, Did, Learned, Next), which
	 * opens the new thought's prompt ("Before now, in your own words:"). `sumUp` answers before each such ask;
	 * without it, every one sums up, and an ask that fails (no reply, unreadable, empty) starts the thought fresh as it is.
	 * `withFollowUps({ when: () => false })` starts every thought fresh. A second call replaces the options it gives.
	 */
	public withFollowUps(options:FollowUpOptions<TEntity>):this {
		Object.assign(this._followUps, options);
		return this;
	}

	/** Whether a thought's lookups are kept as a line of facts (`withLookupFacts`). */
	private _areLookupsKept:(round:LookupRound<TEntity>)=>boolean = () => true;

	/**
	 * Which thoughts keep their lookups (the tool calls a mind makes before it replies) as a line of facts: before its next
	 * request, the thought asks its model, with the conversation as it stands, to sum up in a sentence or two what the
	 * lookups found that matters, and goes on from its prompt with `Your lookups this thought found: …` at the end instead of
	 * their turns. The conversation's start is unchanged, so the server's cache serves the ask. Lookups of a later round
	 * add their facts to the same line. An ask that fails (no reply, unreadable, empty) leaves the turns where they were.
	 * Lookup budgets and repeat refusals still count every lookup made. `decide` answers before each ask (its mind and
	 * how many lookups this thought has made); without it, every thought that looked something up keeps them.
	 * `withLookupFacts(() => false)` keeps every lookup turn, as a thought does once a tool whose answers are kept whole
	 * (`ToolSpec.isKeptWhole`) answered. A second call replaces the first.
	 */
	public withLookupFacts(decide:(round:LookupRound<TEntity>)=>boolean):this {
		this._areLookupsKept = decide;
		return this;
	}

	/** The game's own rules in every mind's Arc system prompt (`withRules`). */
	private _rules:Pick<PromptSections<Mind<TEntity>>, 'add'> = {};

	/**
	 * The game's own rules, after the library's standing ones in the Arc system prompt: `withRules({ add: { economy: (mind)
	 * => 'Bread never costs more than 6 gold' } })`, one line each, an entry that answers `undefined` left out. Each reads
	 * only the mind, never what changes in play, so the cached part of the prompt stays the same; it adds rules and cannot
	 * remove the library's, which are its contract with the trained models. A second call replaces the first.
	 */
	public withRules(rules:Pick<PromptSections<Mind<TEntity>>, 'add'>):this {
		this._rules = rules;
		return this;
	}

	/**
	 * Start a character's routine, or go on with it, while it is idle and rested: not while its `until` is met, which
	 * also has it start over, nor while a thought of its own mind is under way or due, whose Arc would only replace it.
	 */
	private tickRoutine(character:Character<TEntity>):void {
		const routine = this._runners.routines.get(character);
		if (!routine || character.arcSession || character.hasProgramAside || this._time < routine.restUntil) {
			return;
		}
		const game = routine.until ? this._watches.getGameAnswer(character, routine.until) : undefined;
		const catalog = routine.until && game === undefined ? character.catalog?.() : undefined;
		if (game || (routine.until && catalog && watchIsTrue(routine.until, catalog))) {
			internalsOf(character).forgetRoutinePlace();
			return;
		}
		const own = ownMindOf(character);
		if (own && this.thoughtWaiting(own.id)) {
			return;
		}
		void internalsOf(character).runRoutine(routine.arc).then((result) => {
			// A round that failed rests like a handler would, instead of going round again every tick.
			if (result.status === 'failed') {
				routine.restUntil = this._time + character.cooldown;
			}
		}, (err:unknown) => {
			routine.restUntil = this._time + character.cooldown;
			this.log({ name: character.id, message: `routine: ${err instanceof Error ? err.message : String(err)}`, error: true });
		});
	}

	/**
	 * The name of a runner's System One: the one its spec names, else its collective's, else the default; nothing for
	 * none. A spec's {@link ModelRole.None} means none there, whatever the default is.
	 */
	private systemOneOf(runner:ArcRunner<TEntity>):string | undefined {
		const specs = [
			this._runners.rows.get(runner.id)?.spec,
			runner instanceof Character && runner.collective ? this._runners.rows.get(runner.collective.id)?.spec : undefined,
		];
		const name = specs.find((spec) => spec?.systemOne !== undefined)?.systemOne ?? this.models.defaultSystemOne;
		return name !== ModelRole.None && this.models.has(name) ? name : undefined;
	}

	/**
	 * Ask `runner`'s System One which of `choices` serves `goal` now, worded by {@link choicePrompt}, then whom each list the
	 * picked one leaves open comes to ({@link decide}): the one way it is asked, whoever asks (the `choose` verb, a merge,
	 * `ArcRunner.choose`). `names`: what its program's `let`s hold, which a list may read. A lone choice left is taken
	 * unasked; with none left, or more written than its System One takes (`maxOptionsPerPick`), the pick fails unasked.
	 * The runner's own System One answers first, holding its model for the whole decision; when it fails or names no
	 * option, every other System One in turn, then the runner's chat model. One that failed rests a while. Each question is
	 * logged in full (`DirectorLog.isQuestion`), and the decision in one short line ({@link decisionText}).
	 */
	private async pick(runner:ArcRunner<TEntity>, written:string, choices:{ [choice:string]:Arc | string }, last?:LastChoice, names?:ReadonlyMap<string, ExprVal>):Promise<Picked> {
		const own = this.systemOneOf(runner);
		if (!own) {
			throw new Error('System One is off');
		}
		const limit = this.models.limitOf(own);
		const count = Object.keys(choices).length;
		if (count > limit) {
			throw new Error(`${count} choices, ${own} takes ${limit}`);
		}
		const catalog = withBindings(runner.catalog?.(), names);
		// Its goal's holes filled as it sees the world now: `choose("Is {Stranger} a threat?") { … }`.
		const goal = catalog && needsFilling(written) ? fillTextHoles(written, (code) => textOf(evaluate(code, catalog).value)) : written;
		const prompt = this.choiceQuestionOf(runner, choices, runner.verb, last, goal, catalog);
		if (!prompt) {
			throw new Error('no choice can run now');
		}
		const { state } = prompt;
		let asked = 0;
		const picked = await this.models.decide(own, `${runner.id} choose`, runner.mind?.setting('model'), (ask) => decide(prompt, this.verbs, catalog, this._watches.stringifiers.details, async (criteria) => {
			const started = performance.now();
			const { name, by, misses } = await ask(state, goal, criteria);
			const lines = Object.entries(criteria).map(([key, line]) => `  ${key}: ${line}`).join('\n');
			this.log({
				name: runner.id,
				message: `choose ${JSON.stringify(goal)}${asked > 0 ? ' (whom)' : ''} → ${name ? `${name} by ${by}` : 'nothing'} in ${Math.round(performance.now() - started)}ms`
					+ `${misses.length > 0 ? ` (${misses.join('; ')})` : ''}${asked === 0 ? `\n${state}` : ''}\n${lines}`,
				error: !name,
				isQuestion: true,
			});
			asked += 1;
			if (!name) {
				throw new Error(misses.join('; ') || 'no System One answered');
			}
			return name;
		}));
		if (!picked) {
			throw new Error('no System One answered');
		}
		this.log({ name: runner.id, message: `choose ${JSON.stringify(goal)}: ${decisionText(picked, prompt.shown[picked.name]!)}${asked === 0 ? ', the only one that can run' : ''}` });
		// An Arc picked is how its program goes, which its record keeps for a commander to read; a game's own code is no step of it.
		if (typeof choices[picked.name] !== 'string') {
			runner.record.picked(picked.name);
		}
		return picked;
	}

	// ---- Verbs and dispatch ----

	/**
	 * The verbs arcs may name, with the host's handlers, aliases and gate: `withVerbs((v) => v.addStock().add('ring', …))`.
	 * Every character and collective parses and runs with it, so a change reaches them at once.
	 */
	public readonly verbs:Verbs<TEntity> = new Verbs<TEntity>(() => this.syncVerbSchemas());
	private _world:HostWorld<TEntity> | undefined;

	/** The game's world (`withWorld`), if it gave one. */
	public get world():HostWorld<TEntity> | undefined {
		return this._world;
	}
	/** Every open offer (`OffersFeature`), saved with the director. */
	public readonly offers = new OffersFeature<TEntity>();
	/** The stock world verbs, crowds and group walks (`withWorld`, `withWorldVerbs`). */
	private readonly _worldVerbs = new WorldVerbsFeature<TEntity>();

	/**
	 * The game's world: where things are, how characters move, and how items, uses, looks, and trades work, with the
	 * stock world verbs (`go_to`, `pick_up`, `offer`, …) run on it, and the watch geometry. Its crowds and group walks:
	 * `withWorldVerbs`. Every part but `find` receives a `TEntity`.
	 */
	public withWorld(world:HostWorld<TEntity>):this {
		// Axes that say too little, or are skewed, fail here rather than at the first look.
		if (world.geometry) {
			checkAxes(world.geometry.axes);
		}
		this._world = world;
		this._dispatcher.moveIn(world);
		return world.getInventory ? this.configureFeature(InventoryFeature<TEntity>, () => new InventoryFeature<TEntity>()) : this;
	}

	/** Configure the verbs: `withVerbs((v) => v.addStock().add('ring', { args, help, handler }).withGate(…))`. */
	public withVerbs(configure:(verbs:Verbs<TEntity>)=>void):this {
		configure(this.verbs);
		return this;
	}

	/**
	 * What the registry says that other settings decide, kept in step with them; run again whenever one changes. A law
	 * whose whole arc is an alias with a watch may leave its own out; every feature says what it adds to help lines again.
	 */
	private syncVerbSchemas():void {
		const law = this.verbs.get('law');
		if (this.verbs.list().some((spec) => this.verbs.getAlias(spec.name)?.watch !== undefined) && law?.args.watch?.kind === 'watch') {
			this.verbs.redefine('law', { ...law, args: { ...law.args, watch: { ...law.args.watch, kind: 'watch?' } } });
		}
		this._features.forEach((feature) => feature.verbsChanged());
	}

	/** What runs a verb that nothing else handles, for a character: one handler, since it answers how the step went. */
	public onVerb(fn:VerbHandler<TEntity, Character<TEntity>>):this {
		this._dispatcher.catchAll = fn;
		return this;
	}

	/** Whenever a character is stopped: end what the host runs for it. Each call adds a listener. */
	public onAbortArc(fn:(id:string)=>void):this {
		this._listeners.onAbortArc.push(fn);
		return this;
	}

	/**
	 * Character `id` did `step` by the game's own hand, not by an Arc (a player swinging a sword with a click): every
	 * feature hears it as a step of that verb ending with `result`, so what fires on that verb fires (an item's effects).
	 */
	public reportStep(id:string, step:Step, result:ArcResult = { status: 'ok', verb: step.verb }):void {
		const character = this.character(id);
		if (character) {
			this._dispatcher.heardDone(character, step, result);
		}
	}

	/** After a host verb a character runs resolves. `say` does not come through here. Each call adds a listener. */
	public onStep(fn:(call:RunnerCall<TEntity, Character<TEntity>>, result:ArcResult)=>void):this {
		this._listeners.onStep.push(fn);
		return this;
	}

	/** Stop whatever character `id` is doing now: its waits and moves here, the rest through `onAbortArc`. */
	public abortArc(id:string):void {
		this._dispatcher.stop(id);
	}

	/**
	 * `law` / `unlaw` from `runner`. The voice of a collective writes the collective's own laws; anyone else
	 * writes its own, which a character in a collective keeps there (`Tom.flee`).
	 */
	private handleLaw(runner:ArcRunner<TEntity>, step:Step):ArcResult {
		const home = runner.isVoice ? collectiveOf(runner) ?? runner : runner;
		const name = typeof step.args.name === 'string' && step.args.name ? step.args.name : undefined;
		if (step.verb === 'script') {
			// A script is a law that is always true and loops: what runs beside all else until it is stopped.
			const arc = arcArg(step.args.arc, this.verbs);
			if (!name || !arc) {
				return { status: 'failed', verb: 'script', reason: 'script needs name and arc' };
			}
			const ran = this.handleLaw(runner, { verb: 'law', args: { name, watch: 'true', arc: [{ verb: 'loop', args: { arc } }] } });
			return { ...ran, verb: 'script' };
		}
		if (step.verb === 'unlaw' || step.verb === 'unscript') {
			if (!name) {
				return { status: 'failed', verb: step.verb, reason: `${step.verb} needs name` };
			}
			// One it has not may be a law another keeps for a feature (a thing's control): that feature says how it comes off.
			const refused = home.laws.some((law) => law.name === name) ? undefined : this._dispatcher.unmetStep(runner, step);
			if (refused) {
				return refused;
			}
			home.removeLaw(name);
			return { status: 'ok', verb: step.verb };
		}
		const who = typeof step.args.who === 'string' ? step.args.who : undefined;
		if (who && !home.canSetLawsForOthers()) {
			const reason = collectiveOf(runner) ? 'your own law reaches only you; it has no who' : 'solo law has no who';
			return { status: 'failed', verb: 'law', reason };
		}
		const arc = arcArg(step.args.arc, this.verbs);
		// A law whose whole arc is one alias takes the alias's watch, who, rearm and name when it gives none.
		const alias = arc?.length === 1 ? this.verbs.aliasPart(arc[0], 'watch') : undefined;
		const watch = typeof step.args.watch === 'string' && step.args.watch ? step.args.watch : alias ?? '';
		if (!watch || !arc) {
			return { status: 'failed', verb: 'law', reason: 'law needs watch and arc' };
		}
		const aliasWho = arc.length === 1 && home.canSetLawsForOthers() ? this.verbs.aliasPart(arc[0], 'who') : undefined;
		const aliasName = arc.length === 1 && this.verbs.getAlias(arc[0].verb) ? arc[0].verb : undefined;
		const aliasRearm = aliasName ? this.verbs.getAlias(aliasName)!.rearm : undefined;
		// All units shouting one line is never what is meant: it is the commander's own.
		const speaks = home.canSetLawsForOthers() && home.voice !== home && arcSteps(arc).every((part) => part.verb === 'say');
		if (!home.addLaw({ rearm: aliasRearm, ...reactionOf(step.args), name: name ?? aliasName, who: who ?? aliasWho ?? (speaks ? 'me' : undefined), watch, arc })) {
			return { status: 'failed', verb: 'law', reason: `no law${name ? ` ${name}` : ''}: too many laws, or a bad name; unlaw one first` };
		}
		return { status: 'ok', verb: 'law' };
	}

	/** `then(this)` when `condition` is true, else `otherwise(this)`, so a condition need not break the chain. */
	public if(condition:unknown, then:(director:this)=>void, otherwise?:(director:this)=>void):this {
		(condition ? then : otherwise)?.(this);
		return this;
	}

	// ---- Arc checks ----

	/**
	 * What each mind is doing as it thinks, down to its reply as it is written, and the orders it gives: for a host to
	 * show. Each call adds a listener.
	 */
	public onThought(fn:(event:ThoughtEvent)=>void):this {
		this._listeners.onThought.push(fn);
		return this;
	}

	// ---- Perception (sight, hearing, catalogs) ----

	/** What minds sense, by name, in prompt order: `withSenses((s) => s.add('weather', (body, mind) => …))`. */
	public readonly senses = new Registry<Sense<TEntity>>(() => this.rewire(), SENSE_ORDER);

	/** Configure the senses: `withSenses((s) => s.add('weather', (body, mind) => …).remove('carrying'))`. */
	public withSenses(configure:(senses:Registry<Sense<TEntity>>)=>void):this {
		configure(this.senses);
		return this;
	}

	/**
	 * How each mind names other characters: `seen` returns a base name from what the mind holds about the target, which
	 * its owner's book keeps stable and numbers (`EnemyWitch2`). Arcs, laws and watches stay in ids.
	 */
	public withNames(seen:SeenName<TEntity>):this {
		this._watches.names = seen;
		this.rewire();
		return this;
	}

	/** What the mind of character or collective `observerID` calls a character, for host-built text such as a sight `note`. */
	public seen(observerID:string, target:NameTarget):string {
		return (this.character(observerID) ?? this.collective(observerID))?.mind?.seen(target) ?? target.id;
	}

	/**
	 * `expr` (watch syntax) as runner `id` sees the world now, for host tools such as a camera that follows
	 * `others.filter(u => doing(u, "cleave"))`. Every character in `others` carries its `busy` and `verb`. A collective
	 * sees as its laws do: through its commander, else through all its characters; a gamemaster from nowhere.
	 */
	public evaluate(id:string, expr:string):EvalResult {
		const catalog = this.viewOf(id);
		return catalog ? evaluate(expr, catalog) : { value: ABSENT, error: new ExprError(`${id} has no view of the world`) };
	}

	/**
	 * Whether `condition` is met for character or collective `id` now: a watch as it sees the world, false where it does
	 * not evaluate; a test of its body, false without one.
	 */
	public isMet(id:string, condition:Condition<TEntity>):boolean {
		const runner = this.character(id) ?? this.collective(id)?.voice ?? this._runners.rows.get(id)?.runner;
		return this._watches.isMet(runner, condition, runner?.body, () => this.viewOf(id));
	}

	/** The watch-language view runner `id` has now, as {@link evaluate} reads it. */
	private viewOf(id:string):Catalog | undefined {
		const character = this.character(id);
		if (character) {
			const body = character.body;
			return body === undefined ? undefined : buildCatalog(this._watches.kernelsFor(character, body));
		}
		const runner = this.collective(id)?.voice ?? this._runners.rows.get(id)?.runner;
		return runner && this._watches.catalog(runner);
	}

	/**
	 * Adds the game's own functions in the watch language, by name (`isLit(Torch)`), over the built-in and features'
	 * ones. Each gets its args and the catalog it runs in: `me`, and `point(who)` to measure where someone is (as if
	 * `me` stood where a verb asks). A name given again replaces that function.
	 */
	public addFunctions(functions:{ [name:string]:NativeFn }):this {
		this._watches.functions = { ...this._watches.functions, ...functions };
		return this;
	}

	/** Drops the game's functions of these names (`addFunctions`). */
	public removeFunctions(...names:string[]):this {
		this._watches.functions = Object.fromEntries(Object.entries(this._watches.functions).filter(([name]) => !names.includes(name)));
		return this;
	}

	/**
	 * Adds the game's own watches, by name: `addWatches({ night: () => sky.isNight, onDuty: (body, runner) =>
	 * roster.isOnDuty(runner.id) })`. A watch that is exactly one's name (a law's `watch: 'night'`, `wait(until=night)`,
	 * a goal's `until`, a requirement's `condition`) is answered by calling it, handed the body and runner it is asked
	 * of, with nothing parsed and no view of the world built; inside an expression (`night && count(Wolf) > 2`) the name
	 * reads as its answer. Each is quick, has no side effects and may be asked several times a tick; one that throws is
	 * logged and false, and a character with no body is not asked. Minds are not told the names. A name given again
	 * replaces that watch. Throws for a name that is no word, or one every watch reads already (`me`, `events`).
	 */
	public addWatches(watches:{ readonly [name:string]:GameWatch<TEntity> }):this {
		const taken = Object.keys(watches).find((name) => !/^[A-Za-z_]\w*$/.test(name) || BOUND_NAMES.has(name) || name === 'hasHeard');
		if (taken !== undefined) {
			throw new Error(`ArcDirector: no watch of the game's may be called '${taken}': a watch's name is a new word`);
		}
		Object.entries(watches).forEach(([name, watch]) => this._watches.gameWatches.set(name, watch));
		return this;
	}

	/** Drops the game's watches of these names (`addWatches`): a watch that names one is false from then on. */
	public removeWatches(...names:string[]):this {
		names.forEach((name) => this._watches.gameWatches.delete(name));
		return this;
	}

	/** How the library words the game's things where a mind only reads them. A second call keeps what it leaves out. */
	public withStringifiers(stringifiers:Stringifiers):this {
		this._watches.stringifiers = { ...this._watches.stringifiers, ...defined(stringifiers) };
		return this;
	}

	/** The watch-language view `runner` has now, its collective's `units` too; none for a character with no body. */
	public catalogOf(runner:ArcRunner<TEntity>):Catalog | undefined {
		return this._watches.catalog(runner, runner.body, new SampleCache());
	}

	/** The body character or collective `id` acts through: what the world finds for it (`HostWorld.find`), unless it has fallen (`hasFallen`). None without a world, or where asking threw. */
	public bodyOf(id:string):TEntity | undefined {
		const world = this._world;
		try {
			return world === undefined || isFallen(world, id) ? undefined : world.find(id);
		}
		catch {
			return undefined;
		}
	}

	// ---- Mind configuration ----

	private readonly _mindDefaults:MindSettings = {};

	/** The director's layer of every mind's settings, as `withMind` set it: what features read the currency from. */
	public get mindDefaults():Readonly<MindSettings> {
		return this._mindDefaults;
	}
	/** What minds may look up as they think, by name: `withTools((t) => t.add('sniff', { description, parameters, handler }))`. */
	public readonly tools = new Registry<ToolSpec<TEntity>>();
	/** The dials minds tune, by name (`withDials`): what a kit's `dials` names. */
	public readonly dials = new Registry<Dial<unknown>>(() => this.rewire());
	/** The values on things (`Forge.heat`), those the library keeps and those the game owns, each read and set by its type. */
	public readonly values = new ThingValues<TEntity>(this);

	/**
	 * The game's own value types beside the stock ones (`number`, `option`, `switch`, `text`), a type of the same name
	 * replacing it: `withValueTypes({ time: { parse, show, takes, rest } })`, named by a value's `type` or a control kind's `holds`.
	 */
	public withValueTypes(types:{ readonly [type:string]:ValueType }):this {
		for (const [name, type] of Object.entries(types)) {
			this.values.addType(name, type);
		}
		return this;
	}

	/**
	 * The director's layer of every mind's settings, under each mind's own: `withMind({ currency: 'gold' })`, merged into
	 * what earlier calls set (`undefined` unsets one). A change reaches every mind on its next thought.
	 */
	public withMind(settings:MindSettings):this {
		Object.assign(this._mindDefaults, settings);
		// The queue keeps its own copy of what wakes a mind.
		for (const mind of this._runners.minds()) {
			this._runners.enqueue(mind);
		}
		return this;
	}

	/**
	 * The game's unit of time, for a game that counts in turns or rounds: `withClock({ unit: 'turn' })`, a `tick(1)` a turn.
	 * Every mind then reads how long things took and how long ago in it (`3 turns`, `3 turns ago`): the director's layer
	 * of their `timeUnit`.
	 */
	public withClock({ unit }:{ unit:string }):this {
		return this.withMind({ timeUnit: unit });
	}

	/** Configure the tools: `withTools((t) => t.add(name, spec))`; a look-ahead in a game is `t.add('chess_move', searchTool(spec))`. */
	public withTools(configure:(tools:Registry<ToolSpec<TEntity>>)=>void):this {
		configure(this.tools);
		return this;
	}

	// ---- Runners (specs, rows, wiring, membership, save) ----

	/** Game seconds a routine rests after a round that failed, for every runner without its own `cooldown`. Default 8. */
	public withCooldown(seconds:number):this {
		this._runners.cooldown = seconds;
		this.rewire();
		return this;
	}

	/** What a character or collective spec without a `kit` gets (`withDefaultKit`), if the host or a genre said. */
	public get defaultKit():KitSource<TEntity> | undefined {
		return this._runners.defaultKit;
	}

	/** Used when a character or collective spec omits `kit`, a collective's characters too. */
	public withDefaultKit(kit:KitSource<TEntity>):this {
		this._runners.defaultKit = kit;
		this.rewire();
		return this;
	}

	/** A collective's commander left or died. Name a new one with `collective.commander = …`. Each call adds a listener. */
	public onCommanderVacant(fn:(collective:Collective<TEntity>, character:Character<TEntity>)=>void):this {
		this._listeners.onCommanderVacant.push(fn);
		return this;
	}

	/**
	 * A character on its own: an NPC with `mind` settings, or one the host drives (the Player) without them.
	 * Its id must be new among characters and collectives.
	 */
	public addCharacter(id:string, spec:CharacterSpec<TEntity> = {}):this {
		const runners = this._runners;
		runners.addSolo(id, spec);
		// While they are being wired (a feature's `load`), the spec is wired with the rest.
		if (runners.isWired) {
			runners.reportMissingNames([[id, spec]]);
			runners.wireCharacter(id, spec);
		}
		return this;
	}

	/** Characters sharing one mind. Its id and its characters' ids must be new. */
	public addCollective(id:string, spec:CollectiveSpec<TEntity>):this {
		// Its own map: `removeCharacter` trims it, and the host's spec stays whole for the next director.
		const own = { ...spec, characters: { ...spec.characters } };
		const runners = this._runners;
		runners.claimID(id);
		for (const [characterID, character] of Object.entries(own.characters)) {
			runners.claimID(characterID);
			runners.specs.set(characterID, character);
		}
		runners.collectiveSpecs.set(id, own);
		if (runners.isWired) {
			runners.reportMissingNames([[id, own], ...Object.entries(own.characters).filter(([, c]) => c.kit)]);
			runners.wireCollective(id, own);
		}
		return this;
	}

	/** Remove a character for good, on its own or from its collective. A commander's leaving tells `onCommanderVacant`. */
	public removeCharacter(id:string):this {
		const runners = this._runners;
		runners.specs.delete(id);
		runners.solo.delete(id);
		for (const spec of runners.collectiveSpecs.values()) {
			delete spec.characters?.[id];
		}
		runners.dropCharacter(id);
		return this;
	}

	/** Remove a collective. Its characters stay, each on its own: with a fresh mind if their spec gave one settings. */
	public removeCollective(id:string):this {
		const runners = this._runners;
		const spec = runners.collectiveSpecs.get(id);
		runners.collectiveSpecs.delete(id);
		const runner = runners.rows.get(id)?.runner;
		const members = runner instanceof Collective ? runner.characters.map((c) => c.id) : Object.keys(spec?.characters ?? {});
		for (const member of members) {
			const memberSpec = runners.specs.get(member);
			if (memberSpec) {
				runners.solo.set(member, memberSpec);
			}
		}
		runners.dropCollective(id);
		return this;
	}

	/**
	 * A gamemaster: a bodiless runner with a mind of its own that runs the game, commands and tells the characters' minds
	 * (`commands` says whom), and keeps its dials in view (`withDials`). Its id must be new among the runners. A spec
	 * without a `kit` gets the gamemaster verbs this director registers (`addStockGamemaster`), and every dial.
	 */
	public addGamemaster(id:string, spec:GamemasterSpec<TEntity> = {}):this {
		const runners = this._runners;
		runners.claimID(id);
		runners.gamemasterSpecs.set(id, spec);
		if (runners.isWired) {
			runners.reportMissingNames(spec.kit ? [[id, spec]] : []);
			runners.wireGamemaster(id, spec);
		}
		return this;
	}

	/** Remove a gamemaster: its laws and scripts stop, and its mind thinks no more. */
	public removeGamemaster(id:string):this {
		this._runners.gamemasterSpecs.delete(id);
		this._runners.dropGamemaster(id);
		return this;
	}

	/**
	 * A runner of a game's own class, built on `ArcRunner` itself by `spec.create` (a vehicle, a turret): it runs the verbs
	 * written for its class (`runner: Vehicle`), and those for any runner. It thinks with a mind of its own where its spec has
	 * `mind` settings, else the host drives it. Its id must be new among the runners.
	 */
	public addArcRunner(id:string, spec:ArcRunnerSpec<TEntity>):this {
		const runners = this._runners;
		runners.claimID(id);
		runners.arcRunnerSpecs.set(id, spec);
		if (runners.isWired) {
			runners.reportMissingNames([[id, spec]]);
			runners.wireArcRunner(id, spec);
		}
		return this;
	}

	/** Remove a runner `addArcRunner` added: its arc and laws stop, and its mind thinks no more. */
	public removeArcRunner(id:string):this {
		this._runners.dropArcRunner(id);
		return this;
	}

	/** Runner `id`, of any class: a character, a collective, a gamemaster or a game's own. */
	public arcRunner(id:string):ArcRunner<TEntity> | undefined {
		this.wire();
		return this._runners.rows.get(id)?.runner;
	}

	public gamemaster(id:string):Gamemaster<TEntity> | undefined {
		this.wire();
		const runner = this._runners.rows.get(id)?.runner;
		return runner instanceof Gamemaster ? runner : undefined;
	}

	public gamemasters():Gamemaster<TEntity>[] {
		this.wire();
		return [...this._runners.rows.values()].flatMap(({ runner }) => (runner instanceof Gamemaster ? [runner] : []));
	}

	/** Character `id`, on its own or in a collective. Like every accessor of the runners, it wires them first. */
	public character(id:string):Character<TEntity> | undefined {
		this.wire();
		const runner = this._runners.rows.get(id)?.runner;
		return runner instanceof Character ? runner : undefined;
	}

	/** Every character: on its own or in a collective. */
	public characters():Character<TEntity>[] {
		this.wire();
		return [...this._runners.rows.values()].flatMap(({ runner }) => (runner instanceof Character ? [runner] : []));
	}

	public collective(id:string):Collective<TEntity> | undefined {
		this.wire();
		const runner = this._runners.rows.get(id)?.runner;
		return runner instanceof Collective ? runner : undefined;
	}

	public collectives():Collective<TEntity>[] {
		this.wire();
		return [...this._runners.rows.values()].flatMap(({ runner }) => (runner instanceof Collective ? [runner] : []));
	}

	/** Every mind that thinks: characters' own, then collectives', then gamemasters'. */
	public minds():Mind<TEntity>[] {
		this.wire();
		return this._runners.minds();
	}

	/**
	 * What sleep does, for every runner at once: every holder of every memory forgets what has faded for it (its mind's
	 * `forgetfulness`), memories told alike fold into one, and every mind's name book drops whom nothing names any more. A
	 * character far off that thinks no more forgets too. One mind alone: `mind.forgetFaded()`.
	 */
	public forgetFaded():void {
		this.wire();
		this._runners.pool.forgetFaded(this._time);
		for (const mind of this._runners.minds()) {
			mind.pruneNames();
		}
	}

	/**
	 * The whole director as a save: every runner, every memory, each feature's state and the clock, each name book pruned
	 * first. Restore it with `load`. As JSON holds it: ±Infinity as the largest number (a memory that never fades still
	 * never fades), and NaN left out (unset).
	 */
	public toJSON():DirectorJSON {
		for (const mind of this.minds()) {
			mind.pruneNames();
		}
		const characters:{ [id:string]:CharacterJSON } = {};
		for (const character of this.characters()) {
			characters[character.id] = character.toJSON();
		}
		const collectives:{ [id:string]:CollectiveJSON } = {};
		for (const collective of this.collectives()) {
			collectives[collective.id] = collective.toJSON();
		}
		const features:{ [key:string]:unknown } = {};
		for (const feature of this._features) {
			const json = feature.saveKey === undefined ? undefined : feature.toJSON();
			if (json !== undefined) {
				features[feature.saveKey!] = json;
			}
		}
		const gamemasters = Object.fromEntries(this.gamemasters().map((gamemaster) => [gamemaster.id, gamemaster.toJSON()]));
		const arcRunners = Object.fromEntries([...this._runners.arcRunnerSpecs.keys()].flatMap((id) => {
			const runner = this.arcRunner(id);
			return runner ? [[id, { ...runner.toJSON(), mind: runner.mind?.toJSON() }]] : [];
		}));
		const saved = { characters, collectives, gamemasters, arcRunners, memories: this._runners.pool.toJSON(), features, values: this.values.toJSON(), time: this._time };
		return JSON.parse(JSON.stringify(saved, (key, value:unknown) => (value === Infinity ? Number.MAX_VALUE : value === -Infinity ? -Number.MAX_VALUE : Number.isNaN(value) ? undefined : value))) as DirectorJSON;
	}

	/**
	 * Rebuild the runners from `toJSON`, under the specs added here: at once where they are wired, which throws, leaving
	 * none, as wiring does; else when they are. A collective's characters come from the save, so ones that joined or died
	 * stay that way.
	 */
	public load(saved:DirectorJSON):void {
		this._time = saved.time ?? this._time;
		this._runners.stored = saved;
		if (this._wired) {
			this._runners.clear();
			this._wired = false;
			this.wire();
		}
	}

	/**
	 * End the events that go on (`MindEvent.lasts`) that `isOver` picks, in every mind, each as it reads them: they
	 * leave watches' `events`. What minds remember of them stays.
	 */
	public endEvents(isOver:(event:MindEvent & { text:string })=>boolean):void {
		for (const mind of this.minds()) {
			mind.endEvents(isOver);
		}
	}

	/**
	 * Tell `event` to those who perceive it, each mind once, known by those of its characters who do: whom `knownBy`
	 * names; every character for `'everyone'` or an event about no one (`who: []`, or a text that names no one); else
	 * the ones it is about and those any feature says perceive one of them (`Feature.perceives`), everyone where no
	 * feature has a say. Stamped with the director's time once, so every mind keeps it as the same event. Then every
	 * feature hears it happened (`Feature.happened`).
	 */
	public pushEvent(event:MindEvent):void {
		const timestamp = event.timestamp ?? this._time;
		const perceives = this.perceiverOf(event);
		for (const mind of this.minds()) {
			const knownBy = mind.thinksFor().filter(perceives);
			if (knownBy.length > 0) {
				mind.pushEvent({ ...event, timestamp, knownBy });
			}
		}
		this._features.forEach((feature) => feature.happened(event));
	}

	/** Whether a character, by id, perceives `event`, as {@link pushEvent} tells it. */
	private perceiverOf(event:MindEvent):(id:string)=>boolean {
		const who = event.who ?? uniq(idsIn(namedText(event.text)));
		const all = event.knownBy === 'everyone' || (event.knownBy === undefined && who.length === 0);
		return (id) => {
			if (all || Array.isArray(event.knownBy)) {
				return all || event.knownBy!.includes(id);
			}
			const character = this.character(id);
			const says = character ? compact(this._features.map((feature) => feature.perceives(character, event, who))) : [false];
			return who.includes(id) || says.length === 0 || says.includes(true);
		};
	}

	// ---- Thinking (queue, drain, laws tick) ----

	private _queue:MindQueue = new PriorityMindQueue();
	private _rearm = DEFAULT_REARM;
	private _intervals = { watch: 0.05, think: 0.25 };
	/** Game time the `think` interval last fired at. */
	private _thoughtAt:number | undefined;
	/** Minds whose thought in flight came of a rethink alone: their laws need not wait for it. */
	private readonly _rethinks = new Set<string>();
	private readonly _readyThought:ThoughtRow[] = [];

	/** Your own queue minds wait in to think; `withPriorityMindQueue` (the default) and `withSimpleMindQueue` set the stock ones. */
	public withQueue(queue:MindQueue):this {
		this._queue = queue;
		for (const mind of this._runners.minds()) {
			this._runners.enqueue(mind);
		}
		this.rewire();
		return this;
	}

	/** Game seconds a `when`'s or a law's watch must have been false before it starts again, unless it sets its own `rearm`. Default 1. */
	public withRearm(seconds:number):this {
		this._rearm = Math.max(0, seconds);
		return this;
	}

	/**
	 * Game seconds between asks of the watches: every `watch` (default 0.05) each runner's laws, parked `when`s and steps'
	 * `until`s; every `think` (default 0.25) the minds' own watches and goals' `until`s. `watch` asks every runner on the
	 * first tick, and from then on the runners take turns within the interval, so ticks shorter than it share the asking;
	 * `think` fires an interval after the first tick.
	 */
	public withIntervals(intervals:{ watch?:number; think?:number }):this {
		this._intervals = { ...this._intervals, ...intervals };
		return this;
	}

	/** The queue minds wait in to think (`withQueue`). */
	public get queue():MindQueue {
		return this._queue;
	}

	/** Laws and the live arc session of a runner on its own: a character in no collective, a gamemaster, a game's own runner. */
	private tickLaws(character:ArcRunner<TEntity>):void {
		if (character.laws.length === 0 && !character.arcSession) {
			return;
		}
		const watches = this._watches;
		const catalog = character.arcSession?.catalog ?? (this._world ? () => watches.catalog(character) : undefined);
		this.pollRunner(character, () => internalsOf(character).lawHandlers(), catalog);
		internalsOf(character).dropFinishedLaws(() => [character.id]);
	}

	/**
	 * A collective's laws on each of its characters whose `turn` it is, and their sessions; on its own turn, its own
	 * session while it has no commander, and its finished laws dropped.
	 */
	private tickCollectiveLaws(collective:Collective<TEntity>, turn:ReadonlySet<ArcRunner<TEntity>>):void {
		const voice = collective.voice;
		const watches = this._watches;
		if (voice.body === undefined && !watches.present(collective)) {
			return;
		}
		// Its view is made only once a law's `who` or its own session reads it.
		let view:Catalog | undefined;
		const whoCat = ():Catalog => view ??= watches.catalog(voice)!;
		for (const character of collective.characters) {
			if (!turn.has(character)) {
				continue;
			}
			const body = this.bodyOf(character.id);
			if (body === undefined) {
				if (character !== collective.commander && character.busy) {
					character.replaceProgram();
				}
				continue;
			}
			const extras = ():ArcHandler[] => internalsOf(collective).lawHandlersFor(character, (law) => lawMatches(law, character, whoCat(), collective));
			const catalog = ():Catalog | undefined => this._watches.catalog(character, this.bodyOf(character.id) ?? body);
			this.pollRunner(character, extras, catalog);
		}
		if (!turn.has(collective)) {
			return;
		}
		if (voice === collective) {
			this.pollRunner(collective, () => [], whoCat);
		}
		internalsOf(collective).dropFinishedLaws((law) => (lawGroup(law.name) === '' ? evaluateWho(law.who, whoCat(), collective).map((c) => c.id) : [lawGroup(law.name)]));
	}

	/**
	 * A thought something called for is in flight, or queued and free to start (`mayThink`), so a law must not walk the
	 * character out from under it. Not a rethink's: a mind that rethinks on the timer always has one coming, and its laws
	 * would never act. Not before the mind's first thought ends either: laws act from the start, not after the opening thought.
	 */
	private thoughtWaiting(mindID:string):boolean {
		if (!this._queue.hasThoughtOnce(mindID)) {
			return false;
		}
		return (this._queue.isThinking(mindID) && !this._rethinks.has(mindID)) || this.thoughtDue(mindID, ThoughtReason.Rethink);
	}

	/**
	 * A thought of `mindID` that may start (`mayThink`), queued or ready and waiting for a slot of its model; with `except`,
	 * one for another reason. One the host holds back is not due: it may never start.
	 */
	private thoughtDue(mindID:string, except?:ThoughtReason):boolean {
		return this._queue.hasStartable(mindID, except) || this._readyThought.some((row) => row.mindID === mindID && row.reason !== except && this._queue.allowThink(row));
	}

	/**
	 * Poll `runner`'s live session, or start the first law whose watch is true. A voice waits for its mind's thought, except a
	 * party's commander: that think is mostly orders for others, and its own laws (heal, keep back) cannot wait.
	 */
	private pollRunner(runner:ArcRunner<TEntity>, lawHandlers:()=>ArcHandler[], catalog:ArcSession['catalog']):void {
		const session = runner.arcSession;
		const opts = { catalog: catalog ?? session?.catalog, gameAnswer: (watch:string) => this._watches.getGameAnswer(runner, watch), now: () => this._time, rearm: this._rearm, extraHandlers: lawHandlers, abortHost: () => this.abortArc(runner.id) };
		if (session) {
			pollArcSession(Object.assign(session, opts));
			return;
		}
		const first = firstStartable(createArcSession(opts));
		const commander = runner instanceof Character && !!runner.collective;
		const mind = runner.isVoice && !commander ? runner.mind : undefined;
		if (first && !(mind && this.thoughtWaiting(mind.id))) {
			internalsOf(runner).beginLaw(first, opts);
		}
	}

	/** The mind the queue knows as `id`: a character's own, or that of any other runner (a collective, a gamemaster, a game's own). */
	private mindByID(id:string):Mind<TEntity> | undefined {
		const runner = this._runners.rows.get(id)?.runner;
		return runner instanceof Character ? ownMindOf(runner) : runner?.mind;
	}

	/** Start every ready thought, best first: each waits for a slot of its model, ranked there by its score. */
	private drain(now:number):void {
		const queue = this._queue;
		if (!this.isThinking) {
			this._readyThought.length = 0;
		}
		if (!this._connected || !this.isThinking) {
			return;
		}
		// A rethink may wake a mind only while what remains of its program has an impact below its `rethinkingThreshold`, least impact first.
		const impact = new Map(this._readyThought.filter((row) => row.reason === ThoughtReason.Rethink).map((row) => [row, this.mindByID(row.mindID)?.voice.impact() ?? 0]));
		const score = (row:ThoughtRow):number => queue.rankScore(row.mindID, row.score * (1 - (impact.get(row) ?? 0)));
		this._readyThought.sort((a, b) => score(b) - score(a) || (this.mindByID(b.mindID)?.setting('rank') ?? 0) - (this.mindByID(a.mindID)?.setting('rank') ?? 0));
		const held:ThoughtRow[] = [];
		for (const row of this._readyThought) {
			const mind = this.mindByID(row.mindID);
			// A thought picked before its mind was switched off never starts.
			if (!mind || !queue.isAiOn(row.mindID) || (impact.has(row) && impact.get(row)! >= mind.setting('rethinkingThreshold'))) {
				continue;
			}
			if (queue.isThinking(row.mindID) || !queue.allowThink(row)) {
				held.push(row);
				continue;
			}
			queue.drop(row.mindID);
			this._rethinks[row.reason === ThoughtReason.Rethink ? 'add' : 'delete'](row.mindID);
			this.fireThought(mind, now, row, score(row));
		}
		this._readyThought.length = 0;
		this._readyThought.push(...held);
	}

	/** Starts `mind`'s thought for `row`, ranked `priority` for its model. Cut off for one of higher precedence, `row` waits again. */
	private fireThought(mind:Mind<TEntity>, now:number, row:ThoughtRow, priority:number):void {
		let isCutOff = false;
		void mind.tick(now, { priority, why: row.why, cutOff: () => {
			isCutOff = true;
		} })
			.then((arc) => {
				if (!mind.attached) {
					return;
				}
				if (isCutOff) {
					this._readyThought.push(row);
					return;
				}
				this._queue.setWatches(mind.id, mind.persona.watchList());
				if (!arc) {
					this._queue.noteResult(mind.id);
				}
			})
			.catch((err:unknown) => {
				if (!mind.attached) {
					return;
				}
				const text = err instanceof Error ? err.message : String(err);
				this.log({ name: mind.thinkThread(), message: `stalled: ${text}` });
				this._queue.noteResult(mind.id);
				// An invalid reply ends no arc, so nothing would wake this mind: what called for the thought calls for it once more,
				// told why, and a host's gate that let that call through lets it through again. Aborts and inference errors are not
				// the mind's doing.
				if (err instanceof ArcError) {
					const again = mind.lastResult?.verb !== 'think' || mind.lastResult.status === 'ok';
					const why = err instanceof BlockedArcError ? 'your plan cannot run' : 'your reply was not a valid Arc';
					mind.ingestResult({ status: 'failed', verb: 'think', reason: `${why}: ${text}` }, false);
					if (again && !this._readyThought.some((one) => one.mindID === mind.id)) {
						this._readyThought.push(row);
					}
				}
			});
	}
}

import { showNamingText, type NamingText } from './text-with-ids.js';
import { aimArc } from '../arc/choose.js';
import { seeded, seedOf } from '../random.js';
import { Channel } from '../arc/Channel.js';
import { withDefs, type Def } from '../arc/arc-defs.js';
import { parseArcText } from '../arc/arc-parse.js';
import { argKind, channelOf, CHOOSE_VERB, impactOf, FOCUS_EDIT_VERBS, groupTargets, INSTEAD_VERB, isFree, MIND_ONLY_VERBS, PASS_VERB, STOCK_MOVE_VERBS, stepWithoutWhile, WATCH_EDIT_VERBS, WHILE_ARG, type VerbRegistry } from '../arc/stock-verbs.js';
import { formatStep, HOLE_KINDS } from '../arc/arc-format.js';
import { EFFECT_ITEM } from '../arc/validate.js';
import { evaluate, textOf } from '../expr/eval.js';
import { ABSENT, type Catalog, type ExprEntity, type ExprVal } from '../expr/expr-types.js';
import { fillTextHoles, needsFilling } from '../expr/holes.js';
import { arcSteps, firstStep, holdsStep, insteadOf, isArc, resultFromJSON, resultToJSON, sameProgram, type Arc, type ArcResult, type ArcResultJSON, type Join, type Step } from '../arc/arc-types.js';
import { hand, internalsOf } from '../internals.js';
import { cloneEntity, prevMeFromJSON } from '../expr/prev.js';
import {
	DEFAULT_MAX_LAWS,
	dropLaw,
	lawFinished,
	lawFromSpec,
	lawGroup,
	lawHandler,
	upsertLaw,
	type Law,
	type LawSpec,
} from '../arc/laws.js';
import {
	interruptArc,
	createArcSession,
	handlerFinished,
	DEFAULT_COOLDOWN,
	type ArcHandler,
	type ArcPick,
	type ArcSession,
	type ArcSessionOpts,
} from '../arc/run.js';
import { drive, restoreArc, runArc, skipEnds, startArc, type ArcMachine, type ArcMachineJSON, type Program } from '../arc/arc-machine.js';
import type { Mind } from '../mind/mind.js';
import type { MindEvent } from '../mind/mind-types.js';
import type { WatchKernels } from '../director/Feature.js';
import type { Character } from './Character.js';
import { ArcRecord } from './ArcRecord.js';
import type { Choice } from './choice.js';
import { Persona, type PersonaJSON } from './Persona.js';
import { MemoryStore } from '../memory/store.js';
import type { SayResult, SayTo, SayTone } from '../mind/talk.js';
import type { TalkFeature } from '../mind/TalkFeature.js';
import { SPAWN_VERB, TUNE_VERB, type Kit, type KitSource } from './character-types.js';
import type { Scalar } from '../json.js';
import type { Destination, MoveOpts } from '../world/mover.js';
import { compact, toMap, uniq } from '../utils/collections.js';

/** The most ticks a thought waits on the steps its reply began, for what fails at once to have failed (`ArcRunner.stream`). */
const SETTLE_TICKS = 10;

/**
 * How a new program meets the one running (`ArcRunner.enact`): `merge`d where it aligns with it, else replacing it;
 * merged, else added after it (`append`), as a mind's reply is; or replacing it whatever it says.
 */
export enum Meet {
	Merge = 'merge',
	Append = 'append',
	Replace = 'replace',
}

/** A program's own steps as they run: what is added to it goes there. */
type Chain = NonNullable<ReturnType<ArcMachine['root']>>;

/** A kit of nothing: what a runner has while its kit cannot be read (a callback kit with no body), and the kit of one whose every step is granted. */
export const NO_KIT:Kit = Object.freeze({ verbs: [] });

/** `kit` as it grants: with `tune` where it lists a dial (`Kit.dials`). */
function granted(kit:Kit):Kit {
	return kit.dials?.length && !kit.verbs.includes(TUNE_VERB) ? { ...kit, verbs: [...kit.verbs, TUNE_VERB] } : kit;
}

/**
 * `kit` with what `grants` add: their verbs and dials, and the kinds of each part that may spawn, every kind where one
 * of them names none.
 */
function withGrants(kit:Kit, grants:readonly Partial<Kit>[]):Kit {
	if (grants.length === 0) {
		return kit;
	}
	const parts = [kit, ...grants];
	const spawners = parts.filter((part) => part.verbs?.includes(SPAWN_VERB));
	const merged:Kit = { ...kit, verbs: uniq(parts.flatMap((part) => part.verbs ?? [])), dials: uniq(parts.flatMap((part) => part.dials ?? [])) };
	if (spawners.some((part) => part.kinds === undefined)) {
		delete merged.kinds;
	}
	else {
		merged.kinds = uniq(spawners.flatMap((part) => part.kinds ?? []));
	}
	return merged;
}

/** What a runner needs from its host to run arcs. */
export interface RunnerDeps<TEntity = unknown> {
	verbs:VerbRegistry;
	/** The body it acts through now, or undefined when it has none. */
	body:()=>TEntity | undefined;
	/** One host step, acted by this runner itself; `signal` aborts when its `until` or `within` stops it. */
	execute?:(step:Step, body:TEntity | undefined, signal?:AbortSignal)=>Promise<ArcResult>;
	abortArc?:(id:string)=>void;
	/** Game seconds a routine whose round failed rests before it goes round again. Default 8. */
	cooldown?:number;
	/** Talk, while there is any: `say` goes through it. Asked each time, so talk added later is heard. */
	talk?:()=>TalkFeature<TEntity> | undefined;
	/** Move this runner's body to `to`, for `verb`. */
	move?:(to:Destination, verb:string, opts?:MoveOpts)=>Promise<ArcResult>;
	/** `step` with its group arg read (`VerbDef.groupArg`): the ids of a list, the id of one, as it was for a name, or why it picks no one. */
	aimGroup?:(step:Step)=>Step | ArcResult;
	/** The walk that takes this runner near the group `ids` for `verb`, or undefined when it is near already or the host says not to. */
	walkToGroup?:(verb:string, ids:readonly string[], opts?:MoveOpts)=>(()=>Promise<ArcResult>) | undefined;
	/** The channels `step` must have besides its verb's own, by what features say (`Feature.getRequiredChannels`). */
	getRequiredChannels?:(step:Step)=>readonly Channel[];
	/**
	 * The watch-language view of the world from this runner now, or undefined when it has none. `from`: as a program the
	 * runner of that id gave it reads it (`command`), with what that one keeps under what this one does.
	 */
	catalog?:(from?:string)=>Catalog | undefined;
	/** The game's answer where a watch is exactly the name of one of its watches (`addWatches`), asked of this runner; none for any other watch. */
	gameAnswer?:(watch:string)=>boolean | undefined;
	/** What it may use. Object or callback, fetched every tick, so the host can mutate it in place. */
	kit:KitSource<TEntity>;
	/** What it may use beyond its kit now, by what features grant it (`Feature.getGrantedKits`): asked as its kit is. */
	grantedKits?:()=>readonly Partial<Kit>[];
	/** Its System One now, or undefined while it has none: the one way it is asked, by the `choose` verb, a merge and {@link ArcRunner.choose}. Without one, the verb is withheld. */
	systemOne?:()=>ArcPick | undefined;
	/** Told each step it is about to run, any verb, its group aimed (`Feature.stepStarts`). */
	stepStarts?:(step:Step)=>void;
	/** Told how each step {@link stepStarts} told of ended (`Feature.stepEnded`): the step as its arc holds it. */
	stepEnded?:(step:Step, result:ArcResult)=>void;
	/** Whether thing `id`'s value `name` is one the world holds (`ThingValues`): a `let` sets it no other way than its own. */
	isThingValue?:(id:string, name:string)=>boolean;
	/** Whether a feature lets it order `character` (`Feature.canCommand`): a thing at work its user, a staff's hex its target where the game says. */
	featuresLetCommand?:(character:Character<TEntity>)=>boolean;
	/** Logs what broke in a step of its that nothing awaits (one run beside its program), for whoever wrote the code. */
	logError?:(message:string)=>void;
}

export interface RunnerOptions<TEntity = unknown> extends RunnerDeps<TEntity> {
	id:string;
	persona?:Persona;
	laws?:LawSpec[];
	maxLaws?:number;
	defaultLawWho?:string;
}

/** What a runner's constructor hands the director (`internalsOf`): what only its ticks call. */
export interface RunnerFields<TEntity> {
	/** Game time now, and when its watches were last asked: what its waits and laws go by. */
	stamp(now:number, watchedAt?:number):void;
	/** The game time its watches were last asked at. */
	watchedAt():number | undefined;
	/** A handler for each of its own laws, by rank. */
	lawHandlers():ArcHandler[];
	/** Start what `handler` holds, with no arc running: a running one's session lets its laws in itself. */
	beginLaw(handler:ArcHandler, sessionOpts?:ArcSessionOpts):void;
	/** Drop each law finished for all `reached` says it reaches now. Pinned ones too: it ended by its own terms. */
	dropFinishedLaws(reached:(law:Law)=>readonly string[]):void;
	/** A saved runner's own part, as its class reads it (`loadJSON`). Its persona and mind are rebuilt by the director. */
	load(json:ArcRunnerJSON):void;
	/** Run `arc` as its routine, idle as it is: from where something last cut it off, else from its start. */
	runRoutine(arc:Arc):Promise<ArcResult>;
	/** Its routine starts over next time, from its start. */
	forgetRoutinePlace():void;
}

/** A program as a runner holds it: its session, what runs it, its steps, the law it is, and when it began. */
interface HeldProgram {
	session:ArcSession | undefined;
	machine:ArcMachine | undefined;
	arc:Arc | undefined;
	law:string | undefined;
	program:{ arc:Arc; since:number } | undefined;
}

/** A runner's part of a save: its persona, its laws and how its last arc went. */
export interface ArcRunnerJSON {
	persona:PersonaJSON;
	lastResult?:ArcResultJSON;
	liveArc:boolean;
	laws?:Law[];
	maxLaws?:number;
	cooldown?:number;
	prevMe?:ExprEntity;
	/** What it keeps on IDs (`let PlaceA.count = 3`). */
	kept?:{ [key:string]:{ [key:string]:Scalar } };
	/** Its own macros and named queries (`def`). */
	defs?:{ [key:string]:Def };
	/** The program it ran when saved, and where in it: it goes on from there once loaded. */
	program?:SavedProgram;
	/** Where its routine was when saved or last cut off: it goes on from there once it is idle. */
	routinePlace?:ArcMachineJSON;
}


/** A program saved as it ran: its arc, and its machine's state. */
export interface SavedProgram extends Program { machine:ArcMachineJSON }

/** What holds a program's step while a reaction runs over it: a law by its name, or a `when` by its watch. */
export type Holder = { law:string } | { when:string };

/**
 * A step a runner is on now and for how many seconds: its program's, held while a reaction runs over it (`heldBy`),
 * or a `when`'s, inside that program. A list, so a runner doing several things at once can show each.
 */
export interface ProgramMark { step:Step; seconds:number; heldBy?:Holder; channel?:string }

/**
 * The program a runner runs now, or ran last: how long it has run, the steps it is on, a law running over it, or how
 * it ended. Prompts show it, so a mind can see a program still works and leave it be.
 */
export interface ProgramState {
	arc:Arc;
	running:boolean;
	seconds:number;
	marks:ProgramMark[];
	/** A law running now, over the program or with none, and the step it is on. */
	law?:{ name:string; step?:Step };
	result?:ArcResult;
}

/**
 * Anything that runs arcs: a {@link Character}, or a `Collective` with no commander. It holds the kit, the laws and
 * the arc running now. A runner never calls the model; the `mind` that thinks for it writes its arcs, and a
 * runner without one is driven by the host.
 */
export abstract class ArcRunner<TEntity = unknown> {
	public readonly id:string;
	/** Who it is: identity, goals, memory, watches. Its mind thinks as this persona. */
	public readonly persona:Persona;
	/** The verbs it parses and runs; its kit picks the ones it may use. The director swaps it on `withVerbs`. */
	public verbs:VerbRegistry;
	private readonly _body:()=>TEntity | undefined;
	public readonly execute?:(step:Step, body:TEntity | undefined, signal?:AbortSignal)=>Promise<ArcResult>;
	public readonly abortArc?:(id:string)=>void;
	private readonly _systemOne:RunnerDeps['systemOne'];
	public cooldown:number;
	public laws:Law[] = [];
	public maxLaws:number;
	protected defaultLawWho:string;
	public arcSession:ArcSession | undefined;
	private readonly _talk:RunnerDeps<TEntity>['talk'];
	private readonly _move:RunnerDeps['move'];
	private readonly _aimGroup:RunnerDeps['aimGroup'];
	private readonly _stepStarts:RunnerDeps['stepStarts'];
	private readonly _logError:RunnerDeps['logError'];
	private readonly _stepEnded:RunnerDeps['stepEnded'];
	private readonly _walkToGroup:RunnerDeps['walkToGroup'];
	private readonly _getRequiredChannels:RunnerDeps['getRequiredChannels'];
	private readonly _isThingValue:RunnerDeps['isThingValue'];
	private readonly _gameAnswer:RunnerDeps['gameAnswer'];
	private readonly _featuresLetCommand:RunnerDeps<TEntity>['featuresLetCommand'];
	private readonly _grantedKits:RunnerDeps['grantedKits'];
	public catalog?:(from?:string)=>Catalog | undefined;
	/** Object or callback. Assign a new one any time. Fetched every tick. */
	public kit:KitSource<TEntity>;
	/** The kit as of the last refresh. */
	public currentKit:Kit = NO_KIT;
	public lastResult:ArcResult | undefined;
	/** The law whose arc runs now, by name; none for an arc its mind or host gave it. */
	private _law:string | undefined;
	/** How the current program is going, step by step and pick by pick. A new program clears it. */
	public readonly record = new ArcRecord();
	/** The arc running now, or parked on its `when`s. */
	public arc:Arc | undefined;
	/** The verb of the step running now; `''` between steps. */
	public verb = '';
	/** What it is at, in a kit's words (`gathering Wood`, `holding Ford`): empty when no kit says. `doing(u, …)` reads it. */
	public work = '';
	/** The step `runStep` last ran. The mind reads it when the arc ends. */
	public lastStep:Step | undefined;
	/** Non-movement verbs this runner has finished. A reply wait ends when this changes. */
	public replies = 0;
	/** Index of the step currently running inside `enact` (0-based). */
	public verbIndex = 0;
	/** Self as `prev.me` sees it: at its mind's last thought, else as first sampled. */
	public prevMe:ExprEntity | undefined;
	public liveArc = false;
	/** The program its commander issued it, while that runs. */
	public orders:Promise<ArcResult> | undefined;
	/**
	 * Values it keeps on any ID, by id and then by name (`let PlaceA.count = 3`): its own, read by its own watches as
	 * `PlaceA.count`, and saved with it. A program it gives another (`command`) reads them too, and no other mind does.
	 * Nothing the game must act on: that is a dial.
	 */
	public kept:{ [key:string]:{ [key:string]:Scalar } } = {};
	/** Its own macros and named queries (`def`), by name: its macros are verbs of its own, and saved with it. */
	public defs:{ [key:string]:Def } = {};
	protected now = 0;
	/** Game time its director last asked its watches at: its programs' races and parked `when`s are asked then. */
	protected watchedAt:number | undefined;
	/** Who waits for game time to move on, woken by the next `stamp` that moves it. */
	private readonly _timeWaiters:(()=>void)[] = [];
	/** Programs waiting for a law to end, woken whenever a reaction stops. */
	private readonly _lawWaiters:(()=>void)[] = [];
	/** The program it last began, and the game second it began: kept once it ends, for {@link programState}. */
	private _program:{ arc:Arc; since:number } | undefined;
	/** The step of its program it was last on per channel, and since when: held there while a reaction runs. */
	private readonly _programSteps = new Map<string, { step:Step; since:number }>();
	/** The steps of its program that ran, each once: what {@link ranImpact} counts. */
	private readonly _ran = new Set<Step>();
	/** The step a reaction running over its program is on, and since when. */
	private _reactionStep:{ step:Step; since:number } | undefined;
	/** Set while a new program waits for the step running now to end: told how it went, or `undefined` if it did not end clean. */
	private _handoff:{ step:Step; done:(out:ArcResult | undefined)=>void } | undefined;
	/** Counts programs begun, so one that waited on a handoff, or an Arc picked meanwhile ({@link choose}), can tell a later one took over. */
	private _programs = 0;
	/** Counts the times it was stopped ({@link replaceProgram}): what it was asked to choose before one is void. */
	private _stops = 0;
	/** What runs its program now, or watches the `when`s it left parked. */
	private _machine:ArcMachine | undefined;
	/** The program it set aside ({@link setAside}), as it held it. */
	private _aside:HeldProgram | undefined;
	/** A program loaded with it, to go on with at its next tick. */
	private _resume:SavedProgram | undefined;
	/** The arc it runs as its routine, once it has run it: never its program. */
	private _routine:Arc | undefined;
	/** Where its routine was when something last cut it off: it goes on from there. */
	private _routinePlace:ArcMachineJSON | undefined;
	/** The game second it last ran each verb well: its cooldowns count from there. */
	private readonly _ranAt = new Map<string, number>();

	/** The mind that thinks for this runner, or undefined when the host drives it. */
	public abstract get mind():Mind<TEntity> | undefined;

	/** The runner that acts for this one: a character itself, or a collective's commander. */
	public abstract get voice():ArcRunner<TEntity>;

	/** The runner whose mind thinks for this one: a character's collective, else itself when it has a mind; none when the host drives it. */
	public abstract get owner():ArcRunner<TEntity> | undefined;

	/** The body it acts through now (`RunnerDeps.body`), or undefined when it has none. */
	public get body():TEntity | undefined {
		return this._body();
	}

	constructor(opts:RunnerOptions<TEntity>) {
		this.id = opts.id;
		this.persona = opts.persona ?? new Persona({}, new MemoryStore(opts.id));
		this.verbs = opts.verbs;
		this._body = opts.body;
		this.execute = opts.execute;
		this.abortArc = opts.abortArc;
		this._systemOne = opts.systemOne;
		this.cooldown = opts.cooldown ?? DEFAULT_COOLDOWN;
		this.maxLaws = opts.maxLaws ?? DEFAULT_MAX_LAWS;
		this.defaultLawWho = opts.defaultLawWho ?? 'me';
		this._talk = opts.talk;
		this._move = opts.move;
		this._aimGroup = opts.aimGroup;
		this._stepStarts = opts.stepStarts;
		this._logError = opts.logError;
		this._stepEnded = opts.stepEnded;
		this._walkToGroup = opts.walkToGroup;
		this._getRequiredChannels = opts.getRequiredChannels;
		this._isThingValue = opts.isThingValue;
		this._gameAnswer = opts.gameAnswer;
		this._featuresLetCommand = opts.featuresLetCommand;
		this._grantedKits = opts.grantedKits;
		this.catalog = opts.catalog;
		this.kit = opts.kit;
		hand(this, {
			stamp: (now, watchedAt) => this.stamp(now, watchedAt),
			watchedAt: () => this.watchedAt,
			lawHandlers: () => this.lawHandlers(),
			beginLaw: (handler, sessionOpts) => void this.enact(handler.arc, handler, sessionOpts),
			dropFinishedLaws: (reached) => {
				this.laws = this.laws.filter((law) => !lawFinished(law, () => reached(law)));
			},
			load: (json) => this.loadJSON(json),
			runRoutine: (arc) => this.runRoutine(arc),
			forgetRoutinePlace: () => {
				this._routinePlace = undefined;
			},
		} satisfies RunnerFields<TEntity>);
		for (const spec of opts.laws ?? []) {
			const group = lawGroup(spec.name ?? '');
			if (!this.addLaw(spec, spec.pinned) && this.laws.filter((law) => lawGroup(law.name) === group).length >= this.maxLaws) {
				throw new Error(`${this.id}: law ${spec.name ?? spec.watch} is past its ${this.maxLaws} laws (maxLaws)`);
			}
		}
	}

	private talk():TalkFeature<TEntity> | undefined {
		return this._talk?.();
	}

	/** Whether it stands in the world itself, so it can speak and walk: a character, not a collective. */
	public abstract get embodied():boolean;

	/** Tell the mind that thinks for this runner. A major event wakes it. */
	public tell(event:MindEvent):void {
		this.mind?.pushEvent(event);
	}

	/** Whether this runner speaks and acts for its mind: the arcs that mind writes run here. */
	public get isVoice():boolean {
		return this.mind?.voice === this;
	}

	/** Whether the arc it runs now is its routine (`CharacterSpec.routine`): no program of its own, which anything else replaces. */
	public get isOnRoutine():boolean {
		return !!this.arc && this.arc === this._routine;
	}

	/** Running an arc, or parked with a handler that may still fire. */
	public get busy():boolean {
		if (this.liveArc || this._aside) {
			return true;
		}
		const session = this.arcSession;
		return !!session?.parked && (session.running.length > 0 || session.frames.some((f) => f.handlers.some((h) => !handlerFinished(h))));
	}

	/**
	 * Resolve `kit` (object, getters, or callback) with what features grant it, as it grants (`tune` with its dials). Director calls this each tick. A
	 * callback without a body grants nothing.
	 */
	public refreshKit():Kit {
		const src = this.kit;
		if (typeof src !== 'function') {
			this.currentKit = granted(withGrants(src, this._grantedKits?.() ?? []));
			return this.currentKit;
		}
		try {
			const body = this.body;
			this.currentKit = body !== undefined ? granted(withGrants(src(body), this._grantedKits?.() ?? [])) : NO_KIT;
		}
		catch {
			this.currentKit = NO_KIT;
		}
		return this.currentKit;
	}

	/** Catalog filtered by the current kit, less `withheldVerbs`, `tune` last as in the kit. */
	public activeVerbs():VerbRegistry {
		const off = this.withheldVerbs();
		const names = this.refreshKit().verbs.filter((name) => !off.includes(name));
		const tune = names.includes(TUNE_VERB) ? this.verbs.get(TUNE_VERB) : undefined;
		const own = withDefs(this.verbs.view(names.filter((name) => name !== TUNE_VERB)), this.defs);
		const view = tune ? own.plus({ [TUNE_VERB]: tune }) : own;
		const laws = this.canSetLawsForOthers() || !view.has('law') ? view : view.withoutArg('law', 'who');
		const identities = this.canSetOthersIdentities() || !laws.has('set_identity') ? laws : laws.withoutArg('set_identity', 'who');
		return this.mind?.setting('offerAppendedCommands') || !identities.has('command') ? identities : identities.withoutArg('command', 'append');
	}

	/** Whether its `set_identity` takes a `who`, to change who another it commands is: only a gamemaster's does. */
	protected canSetOthersIdentities():boolean {
		return false;
	}

	/**
	 * Verbs this runner never gets, whatever its kit says: every mind verb without a mind, the edits its persona
	 * forbids, `choose` without a System One, and to a voice, whose own mind writes its programs, the verbs only
	 * another gives it (`VerbDef.isOrderOnly`).
	 */
	protected withheldVerbs():readonly string[] {
		const choose = this._systemOne?.() ? [] : [CHOOSE_VERB];
		const persona = this.mind?.persona;
		if (!persona) {
			return [...MIND_ONLY_VERBS, ...choose];
		}
		return [
			...(persona.watchesWritable ? [] : WATCH_EDIT_VERBS),
			...(persona.sightFocusWritable ? [] : FOCUS_EDIT_VERBS),
			...choose,
			...this.isVoice ? this.verbs.list().filter((spec) => spec.isOrderOnly).map((spec) => spec.name) : [],
		];
	}

	/** Whether `law` takes a `who`: only a collective's laws pick whom they reach. */
	public canSetLawsForOthers():boolean {
		return false;
	}

	/**
	 * Whether `character` takes its orders: `command`, `tell` and `set_identity(who=…)` reach it. A runner with authority
	 * over others says whom (a collective its characters, a gamemaster the characters it commands); any other orders itself
	 * (a block it does, `command(user)` in a screen button it pressed), and whom a feature lets it (`Feature.canCommand`):
	 * a thing at work who set it going, a character the one its staff's hex is aimed at, where the game says.
	 */
	public canCommand(character:Character<TEntity>):boolean {
		return (character as ArcRunner<TEntity>) === this || (this._featuresLetCommand?.(character) ?? false);
	}

	/** The character `id` names, if it takes this runner's orders ({@link canCommand}). */
	public getFollower(id:string):Character<TEntity> | undefined {
		return undefined;
	}

	/** The characters that take its orders ({@link canCommand}), in its own order. */
	public getFollowers():readonly Character<TEntity>[] {
		return [];
	}

	/**
	 * Give each of `characters` that takes its orders `arc` as its program, replacing what it ran, or, by `meet`,
	 * after it (`Character.obey`), reading what this runner keeps. A collective groups them under `group`; the group's
	 * name, if they are one.
	 */
	public command(characters:readonly Character<TEntity>[], arc:Arc, group?:string, meet:Meet = Meet.Merge):string | undefined {
		for (const character of characters.filter((c) => this.canCommand(c))) {
			character.obey(arc, meet, this);
		}
		return undefined;
	}

	/** What it adds to its own view in the watch language, beside the features' (a gamemaster's `units`). */
	public watchKernels():WatchKernels | undefined {
		return undefined;
	}

	public addLaw(spec:LawSpec, pinned = false):Law | undefined {
		const law = lawFromSpec(
			{ ...spec, pinned: pinned || spec.pinned },
			this.verbs,
			spec.name ?? `law_${this.laws.length + 1}`,
			this.defaultLawWho,
		);
		if (!law || !this.lawNameOK(law.name)) {
			return undefined;
		}
		this.laws = upsertLaw(this.laws, law, this.maxLaws);
		return this.laws.find((s) => s.name === law.name);
	}

	/**
	 * Keep `law` itself, not a copy, so an arc it started still counts as its own after a transfer.
	 * False when its name does not fit here or its group is full.
	 */
	protected keepLaw(law:Law):boolean {
		if (!this.lawNameOK(law.name)) {
			return false;
		}
		this.laws = upsertLaw(this.laws, law, this.maxLaws);
		return this.laws.includes(law);
	}

	/** Law names hold no `.`; a collective's member laws are the exception. */
	protected lawNameOK(name:string):boolean {
		return !name.includes('.');
	}

	public removeLaw(name:string):void {
		this.laws = dropLaw(this.laws, name);
	}

	/** A handler for each of its own laws, by rank. */
	private lawHandlers():ArcHandler[] {
		return this.laws.map((law, i) => lawHandler(law, i, this.id));
	}

	/** The laws that may run over its program, as handlers: its own, and a character's collective's. */
	protected lawsOverIt():ArcHandler[] {
		return this.lawHandlers();
	}

	/** The arcs of {@link lawsOverIt} by law name: what a saved program's steps are found in. */
	private lawArcs():{ readonly [law:string]:Arc } {
		return Object.fromEntries(this.lawsOverIt().flatMap((h) => ('verb' in h.source ? [] : [[h.source.name, h.arc]])));
	}

	/** Resolves once game time moves on: at the next `stamp` that moves it. */
	public nextTime():Promise<void> {
		return new Promise((resolve) => {
			this._timeWaiters.push(resolve);
		});
	}

	/** The ticks of the world clock it has seen: none without one, and its `nextTime` never comes. */
	private _ticks = 0;
	/** The tick its latest step began on. */
	private _stepTick = -1;

	private stamp(now:number, watchedAt?:number):void {
		this.watchedAt = watchedAt;
		const moved = now !== this.now;
		this.now = now;
		const resume = this._resume;
		this._resume = undefined;
		if (resume) {
			void this.enact(resume.work, undefined, undefined, Meet.Replace, resume).catch(() => {
				this.liveArc = false;
			});
		}
		if (moved) {
			this._ticks += 1;
			this._timeWaiters.splice(0).forEach((wake) => wake());
		}
	}

	/**
	 * Run an arc (world verbs via `execute`). A program (no `handler`) meets the one running as `meet` says: by default
	 * it is merged into it where it aligns with it (`merge`), else replaces it; it first waits for a law running now to
	 * end, since a law outranks any program. Unless it replaces it whatever it says, when the step running now is the
	 * arc's first step (same verb, same args), it is not restarted. It ends, and the arc goes on from its second step. A
	 * later program that takes over meanwhile wins.
	 * `resume`: a saved program, which goes on from where it was saved.
	 */
	public async enact(
		arc:Arc,
		handler?:ArcHandler,
		sessionOpts?:ArcSessionOpts,
		meet:Meet = Meet.Merge,
		resume?:SavedProgram,
		open = false,
	):Promise<ArcResult> {
		// Nothing runs to merge into: it starts at once, before this call returns.
		if (!handler && meet !== Meet.Replace && !resume && this.liveArc) {
			const merged = await this.merge(arc, meet === Meet.Append, sessionOpts?.from);
			if (!Array.isArray(merged)) {
				return merged;
			}
			arc = merged;
		}
		const program = ++this._programs;
		if (meet !== Meet.Replace) {
			const finishing = this.finishStepOf(arc);
			if (finishing) {
				const first = await finishing;
				if (program !== this._programs) {
					return { status: 'stopped', verb: arc[0]?.verb ?? '' };
				}
				if (first) {
					arc = arc.slice(1);
				}
			}
		}
		while (!handler && this.lawRunning()) {
			await new Promise<void>((resolve) => {
				this._lawWaiters.push(resolve);
			});
			if (program !== this._programs) {
				return { status: 'stopped', verb: arc[0]?.verb ?? '' };
			}
		}
		this.endProgram();
		this.record.clear();
		this.liveArc = true;
		this.arc = arc;
		// Its routine is no program of its own: the last one stays what its prompts and commander read.
		const isRoutine = this.isOnRoutine;
		if (!handler) {
			this._programSteps.clear();
		}
		if (!handler && !isRoutine) {
			this._program = { arc, since: this.now };
			this._ran.clear();
		}
		// Busy is at its first step from the start, before that step runs: `doing(me, …)` never reads busy at nothing.
		this.verb = arc[0]?.verb ?? '';
		// A law's handler has a law as its source; a hoisted `when`'s is its step.
		this._law = handler && !('verb' in handler.source) ? handler.source.name : undefined;
		this.verbIndex = 0;
		if (this.isVoice) {
			this.talk()?.forgetReplies(this);
			internalsOf(this.mind!).arcStarted(arc);
		}
		const session = this.session({
			abortHost: () => this.abortArc?.(this.id),
			onReactionEnd: () => {
				this._lawWaiters.splice(0).forEach((wake) => wake());
			},
			onStepRun: (step) => {
				this._stepTick = this._ticks;
				if (this.arcSession === session && !this._law && !isRoutine && !this.lawRunning()) {
					this._ran.add(step);
				}
			},
			// Its mind is told, though the steps after it go well.
			onStepFailed: (result, step) => {
				if (this.isVoice && !this._law && !isRoutine && this.arcSession === session) {
					internalsOf(this.mind!).stepFailed(result, step);
				}
			},
			pick: this._systemOne?.(),
			...sessionOpts,
		});
		this.arcSession = session;
		try {
			let i = 0;
			const run = async (step:Step, signal?:AbortSignal):Promise<ArcResult> => {
				this.verbIndex = i;
				this.verb = step.verb;
				i += 1;
				const out = await this.runStep(step, this.body, false, signal);
				if (!isRoutine) {
					this.lastResult = out;
				}
				// A step of a program already replaced is not the new program's.
				if (this.arcSession === session) {
					this.record.note(out);
				}
				// The step it waited on ended: of `A while B`, A's own.
				const handoff = this._handoff?.step === step ? this._handoff.done : undefined;
				this._handoff = handoff ? undefined : this._handoff;
				// The step ended clean: the waiting program takes over now, before this one's next step starts.
				const clean = !!handoff && this.arcSession === session && out.status === 'ok' && !session.pending;
				if (clean) {
					this.endProgram();
				}
				handoff?.(clean ? out : undefined);
				return out;
			};
			this._machine = resume
				? restoreArc(resume.machine, resume, run, session, this.lawArcs(), (name) => this.lawsOverIt().find((h) => !('verb' in h.source) && h.source.name === name))
				: startArc(arc, run, { session, asHandler: handler, open });
			const result = await drive(this._machine, (parked) => {
				this._machine = parked;
			});
			if (this.arcSession !== session) {
				return result;
			}
			this.verb = '';
			if (session.parked) {
				this.liveArc = false;
				this.onArcEnd();
				return result;
			}
			// While the arc is still live (a new thought can still abort it), a voice waits for the answers it asked for.
			if (this.isVoice) {
				await this.talk()?.awaitReplies(this, result);
			}
			if (this.arcSession !== session) {
				return result;
			}
			if (!isRoutine) {
				this.onArcResult(result);
			}
			return result;
		}
		finally {
			if (this.arcSession === session && !session.parked) {
				this.liveArc = false;
				this.arcSession = undefined;
				this.arc = undefined;
				this.verb = '';
				this.onArcEnd();
			}
		}
	}

	/** The steps of the reply being written to it, or last written, and whether it is whole: they run beside its program or as it. */
	private _reply:{ steps:Step[]; isWhole:boolean } | undefined;

	/** The reply `step` came in, as {@link stream} was handed it, and whether that is whole; none for a step no reply held. */
	public replyOf(step:Step):Readonly<{ steps:Arc; isWhole:boolean }> | undefined {
		return this._reply?.steps.includes(step) ? this._reply : undefined;
	}

	/**
	 * A reply's root steps, handed over as they are written: `update` with every finished step so far,
	 * `finish` with the whole reply. The first step that needs the body decides, as a merge does: one that restates the
	 * step running now or a later one, or the program's first, leaves the program be, and the reply's end merges it, as
	 * it does while a law holds the body; any other is added after the program under way (`append`), or begins a program
	 * at once that waits at its end for the rest, and the steps after it follow it there as they come. A free step before
	 * it runs beside at once. An `instead` replaces the program at once with the reply's steps from the first that needs
	 * the body, as written so far, `instead` opened (`insteadOf`); the steps after it follow them. `finish` gives back what the reply's end still has to enact, or, when the stream began
	 * the program, how that program ends: once that program has ended, the steps it did not run begin a new one. A second
	 * `finish` adds only what the first did not have.
	 * `settled` waits until what it began has ended, or its latest step has run through a whole tick of the world (at most
	 * {@link SETTLE_TICKS}), so what fails at once has failed; with no world clock, it waits for nothing.
	 */
	public stream():{ update(steps:Arc):void; finish(arc:Arc):Arc | Promise<ArcResult>; settled():Promise<void> } {
		let mode:'deciding' | 'atEnd' | 'adding' = 'deciding';
		let work:Arc | undefined;
		let added:Chain | undefined;
		let running:Promise<ArcResult> | undefined;
		const from = this._ticks;
		let ended = false;
		const end = ():void => {
			ended = true;
		};
		const sent:Step[] = [];
		const reply = { steps: sent, isWhole: false };
		this._reply = reply;
		/** How many of its first steps ran beside the program under way. */
		let beside = 0;
		/** Those steps' chain so far: the one still running, whether the last that ran went well, and the joins that end a skip under way. */
		let besideBusy:Promise<void> | undefined;
		let besideOk = true;
		let skip:Join[] | undefined;
		/** What it ran so far, in order: the free steps beside, then the steps it handed a program. */
		const ran:Step[] = [];
		/** The steps it adds to, while they still run: the program it began, or the one it added to. */
		const into = ():Chain | undefined => {
			const root = this._machine?.root();
			return root && (root === added || (work && this._machine!.program.work === work)) ? root : undefined;
		};
		return {
			update: (steps) => {
				steps.forEach((step, j) => {
					if (j < sent.length) {
						// What joins it to the next is written after it.
						sent[j].then = step.then;
						return;
					}
					sent.push(step);
					const live = this.liveArc && !this._law && !this.arcSession?.parked;
					const root = this.programRoot();
					if (step.verb === INSTEAD_VERB) {
						// Its own program is dropped, what was added to it too: the reply's steps from its first that needs the body run instead.
						mode = 'adding';
						added = undefined;
						ran.splice(0, ran.length, ...sent);
						work = insteadOf(sent.slice(beside));
						running = this.enact(work!, undefined, undefined, Meet.Replace, undefined, true);
						void running.then(end, end);
					}
					else if (mode === 'adding') {
						const chain = ran.at(-1) === sent[j - 1] ? into() : undefined;
						if (chain) {
							this.extend(chain, [step]);
							ran.push(step);
						}
					}
					else if (mode === 'deciding' && live && this.takesNoBody([step])) {
						beside += 1;
						ran.push(step);
						// One after another, joined as written: a step `&&` ties to one that failed is skipped, as in a program.
						const before = sent[j - 1];
						const go = ():Promise<void> | undefined => {
							this._stepTick = this._ticks;
							skip = !before ? undefined : skip ? (skip.includes(before.then ?? 'if_ok') ? undefined : skip) : skipEnds(before.then, besideOk);
							return skip ? undefined : this.runBeside([step]).then((result) => {
								besideOk = result.status === 'ok';
							});
						};
						// At once when none runs still, else once the last is done.
						const turn = besideBusy ? besideBusy.then(go) : go();
						const mine:Promise<void> | undefined = turn?.finally(() => {
							besideBusy = besideBusy === mine ? undefined : besideBusy;
						});
						besideBusy = mine ?? besideBusy;
					}
					else if (mode === 'deciding' && ((root && [root.at.arc.slice(0, 1), ...this.remains()].some((rest) => rest.some((had) => this.sameStep(step, had)))) || this.lawRunning())) {
						mode = 'atEnd';
					}
					else if (mode === 'deciding') {
						mode = 'adding';
						ran.push(step);
						if (this.append([step])) {
							added = root;
						}
						else {
							work = [step];
							running = this.enact(work, undefined, undefined, Meet.Replace, undefined, true);
							void running.then(end, end);
						}
					}
				});
			},
			finish: (arc) => {
				reply.isWhole = true;
				// What it ran, wherever the reply has it: a step that failed and went back is not in it.
				const unmatched = [...ran];
				const rest = arc.filter((step) => {
					const at = unmatched.findIndex((had) => this.sameStep(step, had));
					return at < 0 || unmatched.splice(at, 1).length === 0;
				});
				const chain = mode === 'adding' ? into() : undefined;
				if (chain) {
					this.extend(chain, rest);
					ran.push(...rest);
				}
				if (running && !(ended && rest.length > 0)) {
					chain?.close();
					return running;
				}
				return chain ? [] : rest;
			},
			settled: async () => {
				const busy = ():boolean => (!!running && !ended) || !!besideBusy;
				// Its own tick, then two whole ticks more: a verb that fails before it begins has answered by then.
				const through = ():boolean => this._stepTick >= from && this._ticks - this._stepTick > 2;
				for (let waited = 0; this._ticks > 0 && waited < SETTLE_TICKS && busy() && !through(); waited++) {
					await Promise.race([this.nextTime(), ...compact([running?.catch(() => undefined), besideBusy])]);
				}
			},
		};
	}

	/**
	 * `arc`, a reply, merged into the program under way. Free steps run beside it at once where
	 * they lead: the reply's first ones, and, when it restates the step it is on, that step's new `while` part that needs
	 * no body (if it says something new) and the ones right after it. The rest, aligned with the program (restating it
	 * from its first step through the one it is on, or starting at that step or a later one), changes only what comes
	 * after that step: the same rest changes nothing, a different one is asked of the System One where there is one
	 * (keep, new, both, new first). A rest not aligned is added after the program (`append`) when `appends`, else
	 * replaces it. How it went, or the arc that replaces it. `author`: who gave `arc` (`command`); what runs beside reads
	 * what it keeps.
	 */
	private async merge(arc:Arc, appends:boolean, author?:string):Promise<ArcResult | Arc> {
		const root = this.programRoot();
		const done:ArcResult = { status: 'ok', verb: arc[0]?.verb ?? '' };
		const lead = this.freeLead(arc);
		if (lead < arc.length && this.runs(arc.slice(lead))) {
			return lead > 0 ? this.runBeside(arc.slice(0, lead), author) : done;
		}
		const at = root && lead < arc.length ? this.meetAt(arc, lead, root.at) : undefined;
		if (!root || !at) {
			const beside = lead > 0 ? this.runBeside(arc.slice(0, lead), author) : undefined;
			const body = arc.slice(lead);
			return body.length === 0 ? beside ?? done : appends && this.append(body) ? done : body;
		}
		const { arc: program, i } = root.at;
		const { from, k, fresh } = at;
		const after = arc.slice(from + 1);
		const said = k === i ? this.chatter(arc[from]) : undefined;
		const was = this.chatter(program[i]);
		const free = k === i ? this.freeLead(after) : 0;
		const now = [...fresh, ...said && !(was && sameProgram(said, was)) ? said : [], ...after.slice(0, free)];
		if (now.length > 0) {
			void this.runBeside(now, author);
		}
		const rest = after.slice(free);
		const old = program.slice(k + 1);
		if (k > i || rest.length !== old.length || !rest.every((step, j) => this.sameStep(step, old[j]))) {
			const merged = await this.mergeRest(old, rest);
			// The steps before the later one it starts at still run; that one takes its wording.
			root.replaceRest([...program.slice(root.at.i + 1, k), ...k > i ? [arc[from]] : [], ...merged]);
			this.setArc([...program]);
		}
		return done;
	}

	/** How many of `arc`'s first steps need no body: those of a reply run beside the program under way at once. */
	private freeLead(arc:Arc):number {
		const n = arc.findIndex((step) => !this.takesNoBody([step]));
		return n < 0 ? arc.length : n;
	}

	/**
	 * Where reply `arc`, whose steps from `lead` need the body, meets the program under way, on its step `i`: its step
	 * `from` restates the program's `k`. It restates the program from its first step through the one it is on, or its
	 * first step that needs the body restates the one it is on or a later one, and its free steps before it (`fresh`)
	 * are new.
	 */
	private meetAt(arc:Arc, lead:number, { arc: program, i }:{ arc:Arc; i:number }):{ from:number; k:number; fresh:Arc } | undefined {
		if (arc.length > i && arc.slice(0, i + 1).every((step, j) => this.sameStep(step, program[j]))) {
			return { from: i, k: i, fresh: [] };
		}
		const k = program.findIndex((step, j) => j >= i && this.sameStep(arc[lead], step));
		return k < 0 ? undefined : { from: lead, k, fresh: arc.slice(0, lead) };
	}

	/**
	 * What follows the step it is on once `rest` meets `old`: past what they end alike in, one hunk, asked of the System
	 * One (`choose`'s) when there is one and both sides have steps; else the new steps.
	 */
	private async mergeRest(old:Arc, rest:Arc):Promise<Arc> {
		let tail = 0;
		while (tail < Math.min(old.length, rest.length) && this.sameStep(old[old.length - 1 - tail], rest[rest.length - 1 - tail])) {
			tail += 1;
		}
		const was = old.slice(0, old.length - tail);
		const now = rest.slice(0, rest.length - tail);
		const systemOne = this._systemOne?.();
		if (!systemOne || was.length === 0 || now.length === 0) {
			return rest;
		}
		const choices:{ [choice:string]:Arc } = { keep: was, new: now, both: [...was, ...now], new_first: [...now, ...was] };
		const { name } = await systemOne('Merge your new plan into the one you are running: keep the old steps, take the new, or both in either order', choices).catch(() => ({ name: 'new' }));
		return [...choices[name] ?? now, ...rest.slice(rest.length - tail)];
	}

	/**
	 * When the step running now is `arc`'s first: the result of that step once it ended and this program was stopped
	 * there (`undefined` if it did not end clean, so `arc` runs whole). `undefined` when there is nothing to wait for.
	 */
	private finishStepOf(arc:Arc):Promise<ArcResult | undefined> | undefined {
		const session = this.arcSession;
		const running = this.verb ? this.lastStep : undefined;
		// A step with no end of its own never hands over: the reply starts it again instead, so it does not hang.
		if (!session || !this.liveArc || session.parked || !running || !arc[0] || formatStep(running) !== formatStep(arc[0]) || this.verbs.get(running.verb)?.endless) {
			return undefined;
		}
		this._handoff?.done(undefined);
		return new Promise((resolve) => {
			this._handoff = { step: running, done: resolve };
		});
	}

	/** Whether one of its laws runs now, as its program or over it. */
	private lawRunning():boolean {
		return !!this.arcSession?.running.some((h) => !('verb' in h.source));
	}

	/**
	 * Whether `arc` is the program it runs already, or what remains of it ({@link remains}), for all its wording: a reply
	 * that changes nothing. A law's arc is not its program, nor is its routine.
	 */
	public runs(arc:Arc):boolean {
		return !!this.programRoot() && !!this.arc && [this.arc, ...this.remains()].some((rest) => sameProgram(rest, arc));
	}

	/** Its own program under way, to merge into or add to: none while a law has its body, it is parked or on its routine. */
	private programRoot():Chain | undefined {
		return this.liveArc && !this._law && !this.arcSession?.parked && !this.isOnRoutine ? this._machine?.root() : undefined;
	}

	/**
	 * What remains of its program under way from each step it is on, every channel's at any depth (`A while B`, a loop's
	 * round): that step and the rest of the steps it is among, then each step holding it and the rest of its own.
	 */
	private remains():Arc[] {
		const root = this._machine?.root();
		const program = this.arc;
		return root && program ? [root.at.arc.slice(root.at.i), ...[...this._programSteps.values()].flatMap(({ step }) => remainders(program, step))] : [];
	}

	/**
	 * How much what remains of its program under way changes the world, 0–1 ({@link impactOfSteps}): how unsafe it is to
	 * replace it now. Every step that remains of it ({@link remains}); 1 while a law runs, 0 with no program.
	 */
	public impact():number {
		return this.lawRunning() ? 1 : impactOfSteps(this.liveArc ? this.remains().flat() : [], this.verbs);
	}

	/**
	 * How much its program, the one under way or the last, has changed the world so far, 0–1 ({@link impactOfSteps}):
	 * every step of it that ran, a control step too, and only the branch taken. A law's steps and those run beside it do
	 * not count.
	 */
	public ranImpact():number {
		return impactOfSteps(this._ran, this.verbs);
	}

	/**
	 * Whether its program, the one under way or the last, has run a step past its first ({@link firstStep}): one that
	 * may have changed the world before a later step failed. The groups that open with its first step are its first.
	 */
	public hasRunPastFirstStep():boolean {
		const first = this._program && firstStep(this._program.arc);
		return [...this._ran].some((step) => firstStep([step]) !== first);
	}

	/**
	 * Whether every step of `arc` can run without the body the program under way is using. Its `when` and `wait` cases
	 * decide whether a reply replaces the program, not who waits for a channel (`extraChannels`).
	 */
	public takesNoBody(arc:Arc):boolean {
		return arcSteps(arc).every((step) => {
			if (step.verb === 'when' || !isFree(this.verbs, step.verb)) {
				return false;
			}
			// A bare wait says nothing needs to change; a wait for something stands still until then.
			return !(step.verb === 'wait' && Object.keys(step.args).length > 0) && !this.needsBody(step);
		});
	}

	/** Whether `step` walks before it acts: over to a group (`VerbDef.groupArg`), or to someone out of earshot of a line. */
	public walksFirst(step:Step):boolean {
		const aimed = this.aimGroup(step);
		// It picks no one: it fails where it stands.
		if ('status' in aimed) {
			return false;
		}
		const group = groupTargets(aimed, this.verbs);
		if (group) {
			return !!this.groupWalk(aimed, group);
		}
		return this.canWalk && aimed.verb === 'say' && ![sayToOf(aimed.args) ?? []].flat().every((id) => this.inEarshot(id, toneOf(aimed.args)));
	}

	/** The channels `step` must have besides its verb's own: the body where it walks first, and what features say. */
	private requiredChannels(step:Step):Channel[] {
		return uniq([...this.walksFirst(step) ? [Channel.Body] : [], ...this._getRequiredChannels?.(step) ?? []]);
	}

	/** Whether `step`, its verb free, needs the body all the same. */
	private needsBody(step:Step):boolean {
		return this.requiredChannels(step).includes(Channel.Body);
	}

	/** The channels `step` holds beside its verb's `channel` (`A while B`'s). */
	private extraChannels(step:Step, channel:string):string[] {
		return channel === Channel.Body ? [] : this.requiredChannels(step).filter((other) => other !== channel);
	}

	/** `step` with its group arg read (`VerbDef.groupArg`): ids for a list, or why it picks no one. Any other step comes back as it is. */
	public aimGroup(step:Step):Step | ArcResult {
		return this._aimGroup?.(step) ?? step;
	}

	/** Whether `id` makes out every word it says from here, or the relay it would say it into takes them in. */
	private inEarshot(id:string, as?:SayTone):boolean {
		const talk = this.talk();
		return !!talk?.canSay(this.id, id).ok && talk.clear(this.id, talk.whereToSay(this.id, id), as);
	}

	/** The walk it takes before `step` acts on the group `ids`, if any. A line everyone already makes out, in the tone it is said in, takes none. */
	private groupWalk(step:Step, ids:readonly string[]):(()=>Promise<ArcResult>) | undefined {
		const heard = step.verb === 'say' ? ():string | undefined => (ids.every((id) => this.inEarshot(id, toneOf(step.args))) ? 'in earshot' : undefined) : undefined;
		return heard?.() || !this.canWalk ? undefined : this._walkToGroup?.(step.verb, ids, heard && { check: heard });
	}

	/**
	 * `value` kept as `name`'s `field` (`let PlaceA.count = 3`), by the id its mind knows `name` as. Refused on `item`,
	 * which only an item's own effects set, and on a value the world holds on a thing, with the way to set it.
	 */
	private keep(name:string, field:string, value:Scalar):NamingText | undefined {
		if (name === EFFECT_ITEM) {
			return `let ${name}.${field}: only an item's own effects set its values`;
		}
		const id = this.mind?.persona.names.resolve(name) ?? name;
		if (this._isThingValue?.(id, field)) {
			const to = typeof value === 'string' && !/^\w+$/.test(value) ? JSON.stringify(value) : String(value);
			return (named) => `${field} is ${named(id)}'s own: ${TUNE_VERB}(${field}, on=${named(id)}, to=${to})`;
		}
		this.kept[id] = { ...this.kept[id], [field]: value };
		return undefined;
	}

	/** A session on its own world and clock, with `opts`: one another gave (`from`) reads what that one keeps, a loaded one too. */
	private session(opts:ArcSessionOpts = {}):ArcSession {
		const session:ArcSession = createArcSession({
			verbs: this.verbs,
			now: () => this.now,
			watchedAt: () => this.watchedAt,
			nextTime: () => this.nextTime(),
			catalog: () => this.catalog?.(session.from),
			gameAnswer: this._gameAnswer,
			extraChannels: (step, channel) => this.extraChannels(step, channel),
			nameOf: (id) => this.mind?.nameOf(id) ?? id,
			keep: (id, field, value) => this.keep(id, field, value),
			...opts,
		});
		return session;
	}

	/**
	 * `arc` beside the program under way, which it neither stops nor counts as its own. There is nothing to wait for: the
	 * program goes on. `from`: who gave it (`command`).
	 */
	private async runBeside(arc:Arc, from?:string):Promise<ArcResult> {
		const onStepFailed = (failed:ArcResult, step:Step):void => {
			if (this.isVoice && holdsStep(this._reply?.steps ?? [], step)) {
				internalsOf(this.mind!).stepFailed(failed, step);
			}
		};
		// Nothing awaits it to hear of a step that throws: that one fails, and what broke is logged for whoever wrote it.
		const run = (step:Step, signal?:AbortSignal):Promise<ArcResult> => this.doStep(step, this.body, !!step.granted, signal).catch((err:unknown) => {
			this._logError?.(`${step.verb} threw: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
			return { status: 'failed', verb: step.verb, reason: 'it could not be done' };
		});
		const result = await runArc(arc, (step, signal) => (step.verb === 'wait' ? Promise.resolve({ status: 'ok', verb: 'wait' }) : run(step, signal)), { session: this.session({ onStepFailed, from }) });
		if (this.isVoice) {
			this.talk()?.forgetReplies(this);
			this.mind!.ingestResult(result, result.status !== 'ok');
		}
		return result;
	}

	/**
	 * Adds `steps` to the program under way, to run after its end however that went. The step it is on, if it never
	 * ends of its own, ends first: an endless verb at once, a loop once its round is over (`ArcMachine.wrapUp`). False
	 * when it runs no program of its own to add to, as when one has just ended or a law has its body.
	 */
	public append(steps:Arc):boolean {
		const root = this.programRoot();
		if (!root) {
			return false;
		}
		const last = root.at.arc.at(-1);
		if (last) {
			last.then = 'always';
		}
		this._machine!.wrapUp();
		this.extend(root, steps);
		return true;
	}

	/** `steps` at the end of its program's own, `root`: they run there, and prompts show them. */
	private extend(root:Chain, steps:Arc):void {
		root.append(steps);
		this.setArc([...root.at.arc]);
	}

	/** Whether `a` and `b` are both there and the same step, for all their wording and their `while` parts that need no body: their work, not their chatter. */
	private sameStep(a:Step | undefined, b:Step | undefined):boolean {
		const work = (step:Step):Step => (this.chatter(step) ? stepWithoutWhile(step) : step);
		return !!a && !!b && sameProgram([work(a)], [work(b)]);
	}

	/** The `while` part of `step` that needs no body (a `say` during it), if it has one. */
	private chatter(step:Step):Arc | undefined {
		const during = step.args[WHILE_ARG];
		return isArc(during) && this.takesNoBody(during) ? during : undefined;
	}

	/** Its program under way, changed while it runs: what prompts show of it. */
	private setArc(arc:Arc):void {
		this.arc = arc;
		if (this._program) {
			this._program.arc = arc;
		}
	}

	/** Its program now, or the last one it began (its routine is none), and a law running now; undefined when it never had a program. */
	public programState():ProgramState | undefined {
		const program = this._program;
		if (!program) {
			return undefined;
		}
		const seconds = (since:number):number => Math.max(0, Math.round(this.now - since));
		const running = this.liveArc && !this._law && !!this.arc && !this.isOnRoutine;
		const reaction = this.arcSession?.running.at(-1);
		const heldBy:Holder | undefined = reaction && ('verb' in reaction.source ? { when: reaction.watch } : { law: reaction.source.name });
		const marks:ProgramMark[] = [];
		// Steps running at once (`A while B`) each show their channel.
		const steps = running ? [...this._programSteps] : [];
		for (const [channel, { step, since }] of steps) {
			marks.push({ step, seconds: seconds(since), heldBy, ...steps.length > 1 ? { channel } : {} });
		}
		// A `when`'s steps are the program's own, so they are marked in it; a law's are not.
		if (running && heldBy && 'when' in heldBy && this._reactionStep) {
			marks.push({ step: this._reactionStep.step, seconds: seconds(this._reactionStep.since) });
		}
		const law = this._law ?? (heldBy && 'law' in heldBy ? heldBy.law : undefined);
		return {
			arc: running ? this.arc! : program.arc,
			running,
			seconds: seconds(program.since),
			marks,
			...law ? { law: { name: law, step: this._law ? this.lastStep : this._reactionStep?.step } } : {},
			...running ? {} : { result: this.lastResult },
		};
	}

	/**
	 * What its program still owes, in words, if it is one a thought or a commander gave it that has not finished, nor gone
	 * once round its loops: where it is, and how many times round each loop.
	 */
	public unfinished():string | undefined {
		const session = this.arcSession;
		if (!this.liveArc || !session || !this.arc || this._law || this.isOnRoutine || !(this.orders || this.isVoice)) {
			return undefined;
		}
		const loops = arcSteps(this.arc).filter((step) => step.verb === 'loop').map((step) => session.passes.get(step) ?? 0);
		if (loops.length > 0 && loops.every((passes) => passes > 0)) {
			return undefined;
		}
		const at = this.lastStep ? formatStep(this.lastStep, this.verbs) : 'starting';
		return loops.length > 0
			? `at ${at}, its loop${endlessBody(this.arc) ? ', which has no exit,' : ''} round ${loops.join(' and ')} times`
			: `at ${at}, step ${Math.min(this.verbIndex + 1, this.arc.length)} of ${this.arc.length}`;
	}

	/** Stop the running arc, if any, and the host's part of it. What it was asked to choose meanwhile ({@link choose}) is void. */
	public replaceProgram():void {
		this._stops += 1;
		this.takeUp();
		this.endProgram();
	}

	/**
	 * Sets the program it runs aside, a law's or its routine as well, for a step of it whose handler waits: that step goes
	 * on, its `until` and `within` asked as ever, while what it is given meanwhile runs as its program, as if it were
	 * idle. {@link takeUp} makes it its program again; {@link replaceProgram} ends it.
	 */
	public setAside():void {
		if (!this.arcSession || this._aside) {
			return;
		}
		this._aside = this.held;
		this.arcSession = undefined;
		this.arc = undefined;
		this._law = undefined;
		this.liveArc = false;
	}

	/** The program it set aside is its program again, from where it was, in place of what it ran meanwhile. */
	public takeUp():void {
		const aside = this._aside;
		if (!aside) {
			return;
		}
		this._aside = undefined;
		this.endProgram();
		this._programSteps.clear();
		this.record.clear();
		({ session: this.arcSession, machine: this._machine, arc: this.arc, law: this._law, program: this._program } = aside);
		this.liveArc = true;
	}

	/** Whether it holds a program set aside ({@link setAside}). */
	public get hasProgramAside():boolean {
		return !!this._aside;
	}

	/** Its program as it holds it: the one set aside while there is one, else the one under way. */
	private get held():HeldProgram {
		return this._aside ?? { session: this.arcSession, machine: this._machine, arc: this.arc, law: this._law, program: this._program };
	}

	/** Its program ends here, the host's part of it too: stopped, or to make way for the next. Its routine keeps its place. */
	private endProgram():void {
		if (this.isOnRoutine) {
			this._routinePlace = this.runPlace();
		}
		const handoff = this._handoff;
		this._handoff = undefined;
		handoff?.done(undefined);
		if (this.arcSession?.parked) {
			this.orders = undefined;
		}
		if (this.arcSession) {
			this.arcSession.ended = true;
			interruptArc(this.arcSession, { kind: 'abort' });
		}
		this.abortArc?.(this.id);
		this.arcSession = undefined;
		this.arc = undefined;
		this.verb = '';
		this.liveArc = false;
		this.onArcEnd();
	}

	/**
	 * Has its System One pick one of `choices` for `goal` now, as `choose` in an Arc does, and answers its name. A picked
	 * Arc (steps, or text, parsed here) becomes its program as {@link enact} gives it one; a game's own code is called. The
	 * only choice there is is taken unasked; with no System One, or no answer from it, one at random. A pick gone stale
	 * runs nothing and answers `undefined`: it was stopped or left its director while it was asked, or an Arc was picked
	 * and it began another program meanwhile, which is newer.
	 */
	public async choose(goal:NamingText, choices:{ readonly [choice:string]:Choice }):Promise<string | undefined> {
		const names = Object.keys(choices);
		if (names.length === 0) {
			throw new Error(`${this.id}: choose with no choices`);
		}
		const name = (id:string):string => this.mind?.nameOf(id) ?? id;
		const all = names.map((key) => choices[key]!).map((choice) => (typeof choice === 'string' ? parseArcText(choice, this.verbs) : choice));
		const read = Object.fromEntries(all.map((choice, i) => [names[i]!, Array.isArray(choice) ? choice : showNamingText(choice.help, name)]));
		const stops = this._stops;
		const programs = this._programs;
		const answer = names.length > 1 ? await this._systemOne?.()?.(showNamingText(goal, name), read).catch(() => undefined) : { name: names[0]! };
		const named = answer === undefined ? -1 : names.indexOf(answer.name);
		const picked = named >= 0 ? named : Math.floor(seeded(seedOf(this.id, Math.floor(this.now * 1000)))() * names.length);
		const choice = all[picked]!;
		if (stops !== this._stops || (Array.isArray(choice) && programs !== this._programs)) {
			return undefined;
		}
		if (Array.isArray(choice)) {
			// Its own copy: what a program adds to its steps is not added to the game's.
			const picks = named >= 0 ? answer?.picks : undefined;
			void this.enact(structuredClone(picks ? aimArc(choice, this.verbs, picks) : choice));
		}
		else {
			choice.run?.();
		}
		return names[picked];
	}

	/**
	 * One step outside an arc, for hosts that run arcs themselves. `granted`: run it though the kit lacks it, as an
	 * alias's own step does (granting the alias grants what it runs).
	 */
	public async perform(step:Step, body:TEntity | undefined = this.body, granted = false, signal?:AbortSignal):Promise<ArcResult> {
		return this.runStep(step, body, granted, signal);
	}

	public toJSON():ArcRunnerJSON {
		const isOnRoutine = !!this.held.arc && this.held.arc === this._routine;
		const routinePlace = isOnRoutine ? this.runPlace() : this._routinePlace;
		return {
			persona: this.persona.toJSON(),
			lastResult: this.lastResult && resultToJSON(this.lastResult),
			liveArc: (this.liveArc || !!this._aside) && !isOnRoutine,
			program: isOnRoutine ? undefined : this.savedProgram(),
			...routinePlace ? { routinePlace } : {},
			laws: this.laws.map((law) => structuredClone(law)),
			maxLaws: this.maxLaws,
			cooldown: this.cooldown,
			prevMe: this.prevMe ? cloneEntity(this.prevMe) : undefined,
			...Object.keys(this.kept).length > 0 ? { kept: structuredClone(this.kept) } : {},
			...Object.keys(this.defs).length > 0 ? { defs: structuredClone(this.defs) } : {},
		};
	}

	/** The program it holds ({@link held}), its own (not a law's), saved as it stands; none between programs. */
	private savedProgram():SavedProgram | undefined {
		const machine = this.runPlace();
		return machine && { ...structuredClone(this.held.machine!.program), machine };
	}

	/** Where what it holds ({@link held}), its program or its routine (not a law's), stands: its machine's state; none between programs. */
	private runPlace():ArcMachineJSON | undefined {
		const { session, machine, law } = this.held;
		return session && machine?.session === session && !law ? machine.toJSON(this.lawArcs()) : undefined;
	}

	/** Run `arc` as its routine: from where something last cut it off, else from its start. */
	private runRoutine(arc:Arc):Promise<ArcResult> {
		this._routine = arc;
		const place = this._routinePlace;
		this._routinePlace = undefined;
		return this.enact(arc, undefined, undefined, Meet.Replace, place && { work: arc, machine: place });
	}

	protected loadJSON(json:ArcRunnerJSON):void {
		this.lastResult = json.lastResult && resultFromJSON(json.lastResult);
		this.liveArc = json.liveArc;
		this._resume = json.liveArc ? json.program : undefined;
		this._routinePlace = json.routinePlace;
		if (json.maxLaws !== undefined) {
			this.maxLaws = json.maxLaws;
		}
		if (json.cooldown !== undefined) {
			this.cooldown = json.cooldown;
		}
		this.prevMe = prevMeFromJSON(json.prevMe);
		this.kept = structuredClone(json.kept ?? {});
		this.defs = structuredClone(json.defs ?? {});
		if (json.laws) {
			this.laws = json.laws.filter((law) => isArc(law.arc)).map((law) => structuredClone(law));
		}
	}

	/** One step of a running arc: mind verbs through the mind, `say` through talk, the rest through the host. */
	protected async runStep(step:Step, body:TEntity | undefined, granted = false, signal?:AbortSignal):Promise<ArcResult> {
		this.lastStep = step;
		if (this.arcSession?.running.length) {
			this._reactionStep = { step, since: this.now };
		}
		else if (!this._law) {
			// The channel it took (`c.leftHand || c.rightHand` takes either), so two at once are each kept.
			const channel = [...(this.arcSession?.holders ?? [])].find(([, holder]) => holder === step)?.[0] ?? channelOf(this.verbs.get(step.verb));
			this._programSteps.set(channel, { step, since: this.now });
			this._reactionStep = undefined;
			const out = await this.doStep(step, body, granted, signal);
			// One a reaction cut short stays marked: it runs again once the reaction is over.
			if (out.status !== 'stopped' && this._programSteps.get(channel)?.step === step) {
				this._programSteps.delete(channel);
			}
			return out;
		}
		return this.doStep(step, body, granted, signal);
	}

	private async doStep(step:Step, body:TEntity | undefined, granted:boolean, signal?:AbortSignal):Promise<ArcResult> {
		// Nothing to do, wherever a model wrote it: a commander puts it in a unit's program too.
		if (step.verb === PASS_VERB) {
			return { status: 'ok', verb: PASS_VERB };
		}
		if (!granted && !step.granted && !this.activeVerbs().has(step.verb)) {
			// Another may run it in its place: a commander's unit.
			const handed = this.handOver(step, signal);
			if (handed) {
				return handed;
			}
			// Its kit grants it, but it has no body to run it with.
			return !this.embodied && this.currentKit.verbs.includes(step.verb)
				? bodiless(step.verb)
				: { status: 'failed', verb: step.verb, reason: `verb '${step.verb}' is not available` };
		}
		// Failed, not waited out: a program goes on to what it can do, as `choose` passes over it.
		const wait = this.readyIn(step.verb);
		if (wait > 0) {
			return { status: 'failed', verb: step.verb, reason: `ready again in ${this.mind?.span(Math.ceil(wait)) ?? `${Math.ceil(wait)}s`}` };
		}
		const unmarked = this.unmarked(step);
		const named = 'status' in unmarked ? unmarked : this.filled(unmarked);
		if ('status' in named) {
			return named;
		}
		const handed = this.handOver(named, signal);
		if (handed) {
			return handed;
		}
		const aimed = this.aimGroup(named);
		if ('status' in aimed) {
			return aimed;
		}
		this._stepStarts?.(aimed);
		const done = await this.mind?.perform(aimed, this);
		const talk = aimed.verb === 'say' ? this.talk() : undefined;
		const out = done ?? (talk ? await talk.speak(this, aimed) : await this.hostStep(granted ? { ...aimed, granted } : aimed, body, signal));
		if (!(STOCK_MOVE_VERBS as readonly string[]).includes(aimed.verb)) {
			this.replies += 1;
		}
		if (out.status === 'ok') {
			this._ranAt.set(aimed.verb, this.now);
		}
		if (out.status === 'ok' && this.isVoice) {
			this.talk()?.noteReply(this, aimed);
		}
		this._stepEnded?.(step, out);
		return out;
	}

	/**
	 * `step` with each name its mind wrote of one it could not tell (`$Bram`, `NameBook.unknownName`) as whom it names, now
	 * that it would know them; else why it cannot run: it does not know which one that is yet.
	 */
	private unmarked(step:Step):Step | ArcResult {
		const spec = this.verbs.find(step.verb);
		const marked = Object.entries(step.args).filter(([key, value]) => typeof value === 'string' && value.startsWith('$') && argKind(spec, key) === 'id');
		if (marked.length === 0) {
			return step;
		}
		const book = (this.owner ?? this).mind?.persona.names ?? this.persona.names;
		const args = { ...step.args };
		for (const [key, value] of marked) {
			const id = book.unmark(value as string);
			if (id === undefined) {
				// The name as it wrote it: who that is, it does not know, until it learns.
				const name = (value as string).slice(1);
				return { status: 'failed', verb: step.verb, reason: `you do not know which one is ${name} yet: ask who people are`, restsOn: { unknown: name } };
			}
			args[key] = id;
		}
		return { ...step, args };
	}

	/**
	 * `step` with the `{expr}` holes of its text filled as this runner sees the world now (`say("I see {count(wolves)}
	 * wolves")`), each thing in its mind's names; a hole may name one of the step's own args (`say("Hi {to}", to=Bram)`).
	 * Else why a hole does not read.
	 */
	private filled(step:Step):Step | ArcResult {
		const spec = this.verbs.find(step.verb);
		const holed = Object.entries(step.args).filter(([key, value]) => typeof value === 'string' && HOLE_KINDS.has(argKind(spec, key)) && needsFilling(value));
		if (holed.length === 0) {
			return step;
		}
		const catalog = this.catalog?.();
		const own = new Map(Object.entries(step.args).flatMap(([key, value]):[string, ExprVal][] => (typeof value === 'number' ? [[key, { kind: 'number', value }]]
			: typeof value === 'string' ? [[key, catalog?.names.get(value) ?? { kind: 'string', value }]] : [])));
		const args = { ...step.args };
		try {
			for (const [key, value] of holed) {
				args[key] = fillTextHoles(value as string, (code) => {
					const bound = own.get(code);
					const read = bound ? { value: bound } : catalog ? evaluate(code, catalog, own) : { value: ABSENT, error: new Error('nothing to read it in') };
					if (read.error) {
						throw new Error(`{${code}} does not read: ${read.error.message}`);
					}
					return textOf(read.value);
				});
			}
		}
		catch (err) {
			return { status: 'failed', verb: step.verb, reason: err instanceof Error ? err.message : String(err) };
		}
		return { ...step, args };
	}

	/** Game seconds before it may run `verb` again, from when it last did: its kit's cooldown for it, else the verb's (`VerbDef.cooldown`). */
	public readyIn(verb:string):number {
		const cooldown = this.currentKit.cooldowns?.[verb] ?? this.verbs.find(verb)?.cooldown ?? 0;
		return Math.max(0, (this._ranAt.get(verb) ?? -Infinity) + cooldown - this.now);
	}

	/** Whether a verb it ran is still cooling down ({@link readyIn}). */
	public isCoolingDown():boolean {
		return [...this._ranAt.keys()].some((verb) => this.readyIn(verb) > 0);
	}

	/** How `step` went for another that ran it in its place (a collective's unit); none when it runs it itself. */
	protected handOver(step:Step, signal?:AbortSignal):Promise<ArcResult> | undefined {
		return undefined;
	}

	/**
	 * Whether it walks over to whom it acts on before it acts: to one out of earshot of its line, to a group. One that
	 * cannot acts from where it stands, and fails at once where that is too far.
	 */
	protected get canWalk():boolean {
		return true;
	}

	/** Moves this runner's body to `to`, for `verb`. Undefined where it cannot walk, or its host moves no one. */
	protected walk(to:Destination, verb:string, opts?:MoveOpts):Promise<ArcResult> | undefined {
		return this.canWalk ? this._move?.(to, verb, opts) : undefined;
	}

	/** A step through the host, once it has walked near the group it is aimed at, if it is. */
	private async hostStep(step:Step, body:TEntity | undefined, signal?:AbortSignal):Promise<ArcResult> {
		if (!this.execute) {
			return { status: 'failed', verb: step.verb, reason: `host has no executor for ${step.verb}` };
		}
		const group = groupTargets(step, this.verbs);
		const near = group && await this.groupWalk(step, group)?.();
		return near && near.status !== 'ok' ? { ...near, verb: step.verb } : this.execute(step, body, signal);
	}

	/** `say` through talk, walking up to whoever it is said to first, or to the relay it says it into. Only call with talk attached. */
	public async speak(step:Step):Promise<SayResult> {
		const group = groupTargets(step, this.verbs);
		if (group) {
			return this.speakToGroup(step, group);
		}
		const to = sayToOf(step.args);
		// Close enough to talk is where they make out every word, wherever that is for the host.
		for (const id of [to ?? []].flat()) {
			const near = await this.walk({ target: this.talk()!.whereToSay(this.id, id) }, 'say', { using: 'go_to', check: () => (this.inEarshot(id, toneOf(step.args)) ? 'in earshot' : undefined) });
			if (near && near.status !== 'ok') {
				return { ...near, verb: 'say' };
			}
		}
		return this.talk()!.say(this.id, String(step.args.text ?? ''), to, this.now, toneOf(step.args));
	}

	/** One line to `ids`, from near them if it may walk. It reaches whoever of them is in earshot, and says who was not. */
	private async speakToGroup(step:Step, ids:readonly string[]):Promise<SayResult> {
		const talk = this.talk()!;
		const near = await this.groupWalk(step, ids)?.();
		if (near?.status === 'stopped') {
			return { ...near, verb: 'say' };
		}
		const reached = ids.filter((id) => talk.canSay(this.id, id).ok);
		if (reached.length === 0) {
			return near && near.status !== 'ok' ? { ...near, verb: 'say' } : { status: 'failed', verb: 'say', reason: 'none of them is in earshot' };
		}
		const said = talk.say(this.id, String(step.args.text ?? ''), reached, this.now, toneOf(step.args));
		const missed = ids.filter((id) => !reached.includes(id));
		return said.status === 'ok' && missed.length > 0 ? { ...said, reason: (name) => `${showNamingText(said.reason ?? '', name)}; out of earshot: ${missed.map(name).join(', ')}` } : said;
	}

	/** The running arc stopped or parked. A voice tells its mind. */
	protected onArcEnd():void {
		if (this.isVoice) {
			internalsOf(this.mind!).arcEnded();
		}
	}

	/**
	 * The arc finished. A voice's mind turns this into an event for its next thought; an arc one of its laws started
	 * goes to the mind as that law's result instead.
	 */
	protected onArcResult(result:ArcResult):void {
		this.lastResult = result;
		this.liveArc = false;
		if (!this.isVoice) {
			return;
		}
		if (this._law) {
			internalsOf(this.mind!).ingestLawResult(this._law, result);
		}
		else {
			this.mind!.ingestResult(result);
		}
	}
}

/**
 * How much `steps` change the world together, 0–1: 1 − ∏(1 − c) over each step once, by its verb's {@link impactOf}. A
 * loop's round comes again anyway, so each verb in its body counts once: a patrol of four stops has no more impact than
 * one of two.
 */
function impactOfSteps(steps:Iterable<Step>, verbs:VerbRegistry):number {
	const all = uniq(steps);
	const loopOf = new Map(all.filter((step) => step.verb === 'loop' && isArc(step.args.arc)).flatMap((loop) => (loop.args.arc as Arc).map((step) => [step, loop] as const)));
	const counted = toMap(all, (step) => (loopOf.has(step) ? `${all.indexOf(loopOf.get(step)!)} ${step.verb}` : step));
	return 1 - [...counted.values()].reduce((rest, step) => rest * (1 - impactOf(verbs.find(step.verb))), 1);
}

/** The steps of the loop `arc` would never leave, the innermost if one is the next: nothing after it ever runs. */
function endlessBody(arc:Arc):Arc | undefined {
	const loop = arcSteps(arc).find((step) => step.verb === 'loop' && isArc(step.args.arc) && !step.args.until && !step.args.through && step.args.times === undefined);
	return loop && (endlessBody(loop.args.arc as Arc) ?? loop.args.arc as Arc);
}

/**
 * What remains of `arc` from `step`, the very object at any depth: it and the rest of the steps it is among, then each
 * step holding it and the rest of its own, outermost last. None when `step` is not in it.
 */
function remainders(arc:Arc, step:Step):Arc[] {
	for (const [i, had] of arc.entries()) {
		const inner = had === step ? [] : Object.values(had.args).flatMap((value) => (isArc(value) ? remainders(value, step) : []));
		if (had === step || inner.length > 0) {
			return [...inner, arc.slice(i)];
		}
	}
	return [];
}

/** Why a runner with no body of its own (a collective with no commander) cannot run `verb` itself. */
export function bodiless(verb:string):ArcResult {
	return { status: 'failed', verb, reason: `you are not a character in this scene; command one of your characters to ${verb}` };
}

/** Addressee ids of a `say`. */
export function sayToOf(args:Step['args']):SayTo | undefined {
	const to = args.to;
	if (Array.isArray(to)) {
		const ids = to.filter((x):x is string => typeof x === 'string' && x.trim().length > 0);
		return ids.length > 0 ? ids : undefined;
	}
	return typeof to === 'string' && to.trim() ? to : undefined;
}

/** The tone a `say` is said in (`as`), or plainly. */
function toneOf(args:Step['args']):SayTone | undefined {
	return typeof args.as === 'string' ? args.as : undefined;
}

import type { ArcResult } from '../arc/arc-types.js';
import type { STOCK_VERB_DEFS, VerbArgMap } from '../arc/stock-verbs.js';
import type { Arc, Step, StepArg } from '../arc/arc-types.js';
import type { STOCK_COLLECTIVE_VERB_DEFS } from '../collective/collective-verbs.js';
import type { ArcRunner, RunnerOptions } from '../character/arc-runner.js';
import type { Character, CharacterOptions } from '../character/Character.js';
import type { Gamemaster, GamemasterOptions } from '../character/Gamemaster.js';
import type { Collective, CollectiveOptions } from '../collective/Collective.js';
import type { NamingText } from '../character/text-with-ids.js';
import type { NameTarget } from '../character/NameBook.js';
import type { SpeechVoice } from '../inference/provider.js';
import type { PersonaSpec } from '../character/Persona.js';
import type { FeelingLevels } from '../character/feeling.js';
import type { SightField } from '../perception/sight.js';
import type { Goal, KitSource } from '../character/character-types.js';
import type { LawSpec } from '../arc/laws.js';
import type { MemoryRecord, MemorySharing } from '../memory/store.js';
import type { Mind, MindSettings } from '../mind/mind.js';
import type { TalkStyle } from '../mind/talk.js';
import type { Crowd, MoveOpts, ServingSpot } from '../world/mover.js';
import type { Offer } from '../world/offers.js';
import type { Vec, Outcome } from '../world/world-types.js';
import type { ModelRole } from './ModelRole.js';

/** What every runner's spec holds, whatever it is: a kit, laws and a mind, and the persona fields. Its id is the key it is added under. */
export interface RunnerSpec<TEntity = unknown> extends PersonaSpec {
	goals?:Goal<TEntity>[];
	/**
	 * Fetched every tick, so the host can mutate it in place. Omit = director `withDefaultKit`; with neither,
	 * the runners cannot be wired. `senses` / `tools` omitted on the kit = all registered ones.
	 */
	kit?:KitSource<TEntity>;
	laws?:LawSpec[];
	maxLaws?:number;
	/**
	 * The System One it picks `choose` with, by its model role on the director (`addJev`, any role); `ModelRole.None` for none.
	 * Omit for the director's default. A collective's also picks for every character in it. Its kit must still
	 * grant `choose`.
	 */
	systemOne?:ModelRole;
	/**
	 * How its lines are said aloud (`withTTS`): one of the speech model's voices by name (`am_michael`), or that with how it
	 * speaks (`{ voice: 'af_sky', speed: 0.85, instructions: 'soft, tired' }`). None: its lines stay text.
	 */
	speechVoice?:string | SpeechVoice;
	/**
	 * Settings for its mind (`{}` for the defaults). A collective and a gamemaster always have one; omit it for a character
	 * the host drives. In a collective a character thinks with the collective's mind, and gets its own when it leaves.
	 */
	mind?:MindSettings;
}

/** Argument to `ArcDirector.addCharacter(id, spec)` and `Collective.addCharacter(id, spec)`. */
export interface CharacterSpec<TEntity = unknown> extends RunnerSpec<TEntity> {
	/** Builds it, a game's own subclass (`(opts) => new Robot(opts)`), from what the director hands it. Default: a `Character`. */
	create?(opts:CharacterOptions<TEntity>):Character<TEntity>;
	/** Plain tags. A collective's `tag` adds its own, prefixed, on top. */
	tags?:string[];
	/**
	 * What it feels whatever happens, 0 to 1 (`withFeelings`): its feelings never fade below these, which color what comes
	 * to mind without showing on its face. A paranoid one `{ afraid: 0.3, stressed: 0.3 }`.
	 */
	disposition?:FeelingLevels;
	/**
	 * How strongly it is stirred (`withFeelings`): what memories, sightings, verbs and `stir` do to it is multiplied by
	 * this, per feeling (`{ angry: 2, loving: 0.3 }`: quick to anger, cold) or all at once (`0.3` stoic, `2` emotional); 1
	 * by default. Not what it shows by `express`.
	 */
	temperament?:number | FeelingLevels;
	/** How wide its look is, over the director's (`withSight({ fieldOfView })`); never saved. */
	fieldOfView?:SightField;
	/** Game seconds its routine rests after a round that failed; overrides `withCooldown`. */
	cooldown?:number;
	/**
	 * How it talks unasked, shown with who is in earshot (`withTalk`): `{ instructions: TalkInstructions.Banter, avoid:
	 * ['the crown'] }`. Its instructions replace the director's (`withTalk({ instructions })`); `avoid` adds `Never
	 * mention the crown.` to whichever it talks by.
	 */
	talk?:TalkStyle;
	/**
	 * What it does with no thought, round and round, whenever nothing else gives it a program: in a collective, whenever
	 * its commander has issued it nothing. An order, its own mind's Arc or the host's replaces it at once, and it picks up
	 * where it left off once that is over; a law cuts in and it goes on after. A round that fails rests its `cooldown`.
	 */
	routine?:Routine;
	/** Standing offers it makes from the start, to anyone: `{ give: { Loaf: 1 }, get: { gold: 5 } }`. A save keeps its own. */
	offers?:Pick<Offer, 'give' | 'get'>[];
	/** How others coming to it share it, whatever the director's `withWorldVerbs` `crowd` says for their verb: `line` for a vendor. A move's own `crowd` still wins. */
	crowd?:Crowd;
	/** Where the one it serves stands while others line up to it (a `line`), in its own frame. Default just clear of its edge. */
	servingSpot?:ServingSpot;
}

/**
 * The game's own yes or no for a runner, in code: handed its body (none for a runner with none, a gamemaster) and the
 * runner. A watch of the game's by name (`addWatches({ night: () => sky.isNight })`), or a {@link Condition}'s test
 * (`who: (body) => idOf(body) === 'Bram'`).
 */
export type GameWatch<TEntity = unknown> = (body:TEntity | undefined, runner:ArcRunner<TEntity>)=>boolean;

/**
 * A test of a character or collective: a watch, as it sees the world (`'isCarrying(me, "Axe")'`) or by the name of one
 * of the game's (`'night'`), or the game's own test. `director.isMet(id, condition)` asks one.
 */
export type Condition<TEntity = unknown> = string | GameWatch<TEntity>;

/**
 * What doing `verb` needs of whoever does it: other fields are its args, matched by id or tag; `condition` a watch on
 * `me`, the doer; `reason` what it is told while that fails (else `needs <condition>`), ids in its own names.
 */
export interface VerbRequirement {
	verb:string;
	condition:string;
	reason?:NamingText;
	[arg:string]:NamingText | undefined;
}

/**
 * What coming to hold `item` (by its type or its id) needs of whoever would hold it, however it comes to them: picked up,
 * stolen, given, bought or taken out of a chest. `condition` a watch on `me`, the one it would pass to; `reason` as a
 * {@link VerbRequirement}'s.
 */
export interface ItemRequirement {
	item:string;
	condition:string;
	reason?:NamingText;
}

/** A rule `withRequirements` holds: on a verb, or on an item. */
export type Requirement = VerbRequirement | ItemRequirement;

/** A character spec's `routine`: `{ arc: 'go_to(Forge)\nwait(30)', until: 'isNear(me, Player, 2)' }`. */
export interface Routine {
	/** What it does, round and round, while nothing else gives it a program. */
	arc:Arc | string;
	/** A watch: while it is true the routine stops at once, and starts over once it is not. */
	until?:string;
}

/** Argument to `ArcDirector.addCollective(id, spec)`: characters sharing one mind. */
export interface CollectiveSpec<TEntity = unknown> extends RunnerSpec<TEntity> {
	/** Builds it, a game's own subclass, from what the director hands it. Default: a `Collective`. */
	create?(opts:CollectiveOptions<TEntity>):Collective<TEntity>;
	/** Its characters, by ID. Each runs steps with its own kit, or the director's default. */
	characters?:{ readonly [id:string]:CharacterSpec<TEntity> };
	/** The character the mind acts through. Omit for a collective without one, like a marketplace hive. */
	commander?:string;
	/** Most units one `command` may address at once. Unset to allow command to address all units. */
	maxUnitsPerCommand?:number;
	/**
	 * Which of `able`, its units that take its orders and can run `step`, runs a step it cannot run itself
	 * (`attack(Wolf)` in its own Arc), as `command(unit) { attack(Wolf) }`. None: the step fails. Default: one idle if any,
	 * then the nearest to the step's first `id` arg that stands anywhere, then the first on its roster.
	 */
	pickUnit?:(step:Step, able:readonly Character<TEntity>[])=>Character<TEntity> | undefined;
	/** What a character of it reads while it thinks for itself: what it witnessed (the default), or what any of them knows. */
	sharing?:MemorySharing;
	/**
	 * Of what a `Shared` collective knows that `character` did not witness, whether it keeps `record` when it leaves
	 * for good. Asked once a record. Default: it keeps only what it witnessed.
	 */
	leaverKeepsMemory?:(record:MemoryRecord, character:Character<TEntity>)=>boolean;
}

/** Argument to `ArcDirector.addGamemaster(id, spec)`: a bodiless runner that runs the game and instructs its minds. */
export interface GamemasterSpec<TEntity = unknown> extends RunnerSpec<TEntity> {
	/** Builds it, a game's own subclass, from what the director hands it. Default: a `Gamemaster`. */
	create?(opts:GamemasterOptions<TEntity>):Gamemaster<TEntity>;
	/**
	 * Whom of the characters it may `command`, `tell` and re-identify (`set_identity(who=…)`): the host's say. It never reaches a
	 * character without a mind (the Player) but one `spawn` made (an extra). Default: all of those.
	 */
	canCommand?:(character:Character<TEntity>)=>boolean;
	/**
	 * Whom or what it looks from, by name (`Player`): it sees what is around there, through every wall, with compass
	 * bearings, and names the rest only as farther places. The spot is told as where it looks from (`you` on its map, `me`
	 * in a placement), never as whom: what stands there shows only as the host's look shows it. Default: nowhere, so it
	 * sees nothing but what the host's look gives it.
	 */
	vantage?:string;
}

/** What the director hands a game's own runner class to build it (`ArcRunnerSpec.create`): its deps, and its mind. */
export interface ArcRunnerOptions<TEntity = unknown> extends RunnerOptions<TEntity> {
	/** The mind its spec's `mind` settings made, which its `mind` returns; none without them, for a runner the host drives. */
	mind?:Mind<TEntity>;
}

/**
 * Argument to `ArcDirector.addArcRunner(id, spec)`: a runner of a game's own class, built on `ArcRunner` itself (a
 * vehicle, a turret), which runs the verbs written for its class (`runner: Vehicle`).
 */
export interface ArcRunnerSpec<TEntity = unknown> extends RunnerSpec<TEntity> {
	/** Builds it from what the director hands it: `(opts) => new Vehicle(opts)`. */
	create(opts:ArcRunnerOptions<TEntity>):ArcRunner<TEntity>;
}

type ArgValue<TArg> =ArgKindValue<TArg extends { kind:infer TKind } ? TKind : TArg>;

type ArgKindValue<TKind> = TKind extends `number${'' | '?'}` ? number
	: TKind extends `bool${'' | '?'}` ? boolean
		: TKind extends `scalar${'' | '?'}` ? number | boolean | string
			: TKind extends `duration${'' | '?'}` ? true | number | string
				: TKind extends `bundle${'' | '?'}` ? { [key:string]:number }
					: TKind extends `string[]${'' | '?'}` ? string[]
						: TKind extends `arc${'' | '?'}` ? Arc
							: string;

/** Whether an arg as declared, a kind or an `ArgSpec`, may be left out. */
type Optional<TArg> = (TArg extends { kind:infer TKind } ? TKind : TArg) extends `${string}?` ? true : false;

/** The `args` a handler receives for an arg map: `{ item: 'id', offer: 'number?' }` is `{ item: string; offer?: number }`. */
export type VerbArgs<TArgMap> = {
	[K in keyof TArgMap as Optional<TArgMap[K]> extends true ? never : K]:ArgValue<TArgMap[K]>;
} & {
	[K in keyof TArgMap as Optional<TArgMap[K]> extends true ? K : never]?:ArgValue<TArgMap[K]>;
};

type StockDefs = typeof STOCK_VERB_DEFS & typeof STOCK_COLLECTIVE_VERB_DEFS;

/** Stock and stock collective verbs, whose args the library already declares. */
export type StockVerbName = keyof StockDefs;

/** Arg map of a stock verb. */
export type StockVerbArgs<TVerb extends StockVerbName> = StockDefs[TVerb] extends { args:infer TArgMap extends VerbArgMap } ? TArgMap : Record<never, never>;

/** A `command` as it lands: the arc its units take as their program, the group it names them, and whether it goes after what they do. */
export interface CommandOrder {
	verb:'command';
	arc:Arc;
	group?:string;
	append:boolean;
}

/** A `tell` as it lands: words its minds hear, each in its own names. */
export interface TellOrder {
	verb:'tell';
	text:NamingText;
}

/** An order as it lands on those it reaches (`Feature.carriesOrder`, `Feature.landOrder`). */
export type Order = CommandOrder | TellOrder;

/**
 * A step as a runner runs it, with a body or none (a gamemaster, a collective with no commander): what the handler of a
 * verb is given, `TRunner` the class it was added for (`runner`), and what requirements and features see of every step.
 * What a step does with its runner is a function over its call: {@link goTo} for a character, a game's own for its own.
 */
export interface RunnerCall<TEntity = unknown, TRunner extends ArcRunner<TEntity> = ArcRunner<TEntity>, TArgs = { [arg:string]:unknown }> {
	verb:string;
	/** Checked against the verb's arg map before the handler runs. */
	args:TArgs;
	/** Who runs the step: a character, a collective or a gamemaster, of the class the verb was added for. */
	runner:TRunner;
	/** The runner's body (`ArcDirector.bodyOf`): always there for one with a body, none for a bodiless runner the world finds nothing for. */
	body:TRunner['embodied'] extends true ? TEntity : TEntity | undefined;
	/**
	 * Aborts when the step's `until` is met (reason `'until'`) or its `within` runs out (`'within'`). Its moves and waits
	 * end then on their own; a verb that can still say how it went returns that (`wander`: what it saw).
	 */
	signal:AbortSignal;
	/**
	 * Set when the step runs though the runner's kit lacks its verb, because something grants it (an item's effect, an
	 * alias). A handler that checks who may run its verb lets a granted step through, as the kit does.
	 */
	isGranted?:boolean;
	/** The result to end with once the step is over for its runner: aborted, or stopped between two waits. None while it goes on. */
	stopped():ArcResult | undefined;
	/** How well a `watch` arg fits right now, 0–1, or as if the runner stood at `point`. Missing arg: 0. */
	score(arg:keyof TArgs & string, point?:Vec):number;
	/** Whether a `watch` arg is met now, or would be were the runner at `point`: `score(arg, point) > 0`. */
	isMet(arg:keyof TArgs & string, point?:Vec):boolean;
	/** `score(arg, point)` for a graded `watch` arg (a number here: a `count`, a `distance`); none for a yes/no one. */
	grader(arg:keyof TArgs & string):((point:Vec)=>number) | undefined;
	/** Let game time pass, or until `until` is true, asked each tick. Ends early, stopped, when the step is aborted. */
	wait(seconds:number, until?:()=>boolean):Promise<ArcResult>;
}

/**
 * How long a step takes once in reach, before its effect (`Verbs.withDuration`): game seconds, or worked out per step, a
 * number or a promise the game settles when it is done (an axe through a tree), which fails the step with a reason.
 */
export type Duration<TEntity = unknown> = number | ((call:RunnerCall<TEntity>)=>number | Promise<Outcome | void>);

/** An alias verb's arc, watch or who: a template with `{arg}` holes, or made from its args. */
export type AliasPart = string | ((args:{ readonly [arg:string]:StepArg })=>string);

/**
 * A verb that is a named arc (`keep_distance(keep=3)` runs `flee(…)`). As a law's whole arc it brings its own `watch`,
 * `who` and `rearm` when the law gives none.
 */
export interface VerbAlias { arc:AliasPart; watch?:AliasPart; who?:AliasPart; rearm?:number }

/** A class of runner, as a value (`Character`, a game's own `Robot`): whom a verb's handler is written for. */
export interface RunnerClass<TRunner> {
	prototype:TRunner;
}

/**
 * What runs a verb for the runners of `TRunner`: any runner, a gamemaster's incident or a faction's research, unless
 * the verb was added for characters (`runner: Character`), whose handler can move the body ({@link goTo}).
 */
export type VerbHandler<TEntity = unknown, TRunner extends ArcRunner<TEntity> = ArcRunner<TEntity>, TArgs = { [arg:string]:unknown }> = (
	call:RunnerCall<TEntity, TRunner, TArgs>,
)=>ArcResult | Promise<ArcResult>;

/** Runs before every host verb a character runs. A result refuses the step; `undefined` lets it run. */
export type VerbGate<TEntity = unknown> = (call:RunnerCall<TEntity, Character<TEntity>>)=>ArcResult | undefined;

export interface DirectorLog {
	name:string;
	message:string;
	image?:string;
	/** A failure the host should surface (inference threw, model failed to load). Not an abort. */
	error?:boolean;
	/**
	 * A System One's question and answer in full (`choose`): many a second in a fight, so a host may keep them out of a
	 * short log. The decision they came to is a short row of its own.
	 */
	isQuestion?:boolean;
	/** The response format a prompt asked for, whole (`message` names it only): what a stored log needs to replay the request. */
	schema?:{ [key:string]:unknown };
}

/**
 * Calls each of `listeners` (what an `on*` added) with `args`. One that throws goes to `log` as `name`'s, and the rest
 * are still called: a bug in how a host shows something must not end what told it.
 */
export function callEach<A extends unknown[]>(name:string, listeners:readonly ((...args:A)=>void)[], args:A, log?:(entry:DirectorLog)=>void):void {
	for (const listener of listeners) {
		try {
			listener(...args);
		}
		catch (err) {
			log?.({ name: 'ArcDirector', message: `${name}: ${err instanceof Error ? err.message : String(err)}`, error: true });
		}
	}
}

/** What a naming policy knows about the mind doing the naming: its owner's id, and its voice's body (none for a collective with no commander). */
export interface NameObserver<TEntity = unknown> { readonly id:string; readonly body:TEntity | undefined }

/** Base name `observer` gives `target`. Return `target.id` to name it as itself. */
export type SeenName<TEntity = unknown> = (observer:NameObserver<TEntity>, target:NameTarget)=>string;

export interface InferClock {
	calls:number;
	contextMs:number;
	generateMs:number;
	wallMs:number;
	contextKnown:number;
	lastContextMs?:number;
	lastGenerateMs?:number;
	lastWallMs?:number;
	/** Generate milliseconds keyed by mind id. */
	thoughtMs:{ [key:string]:number };
}

export function emptyInferClock():InferClock {
	return {
		calls: 0,
		contextMs: 0,
		generateMs: 0,
		wallMs: 0,
		contextKnown: 0,
		lastContextMs: undefined,
		lastGenerateMs: undefined,
		lastWallMs: undefined,
		thoughtMs: {},
	};
}


import { sameWords } from '../text.js';
import { parseArcText } from '../arc/arc-parse.js';
import { formatArc, formatArcBlocks } from '../arc/arc-format.js';
import { arcJSONBlocks, arcSoFar, finishedSteps, replyBreakdown } from '../arc/wire.js';
import { docsFor, nestedVerbHelp, replySchema } from '../arc/schema.js';
import { replyGrammar } from '../arc/reply-grammar.js';
import { FOCUS_EDIT_VERBS, INSTEAD_VERB, isFree, PASS_VERB, VerbRegistry, WATCH_EDIT_VERBS, STOCK_VERB_DEFS } from '../arc/stock-verbs.js';
import type { Arc, ArcResult, ArcResultJSON, Step } from '../arc/arc-types.js';
import { ArcError, BlockedArcError, resultFromJSON, resultToJSON } from '../arc/arc-types.js';
import { evaluate } from '../expr/eval.js';
import { observeExpr } from '../expr/stringify.js';
import { cloneEntity } from '../expr/prev.js';
import { DEFAULT_WRAP_UP_LINE, type ChatContentPart, type ChatDelta, type ChatMessage, type ChatRequest, type ChatResponse, type ToolDef } from '../inference/provider.js';
import { TokenRatio } from '../inference/TokenRatio.js';
import { extractJson, isRecord, type JsonSchema, type JsonValue, type Scalar } from '../json.js';
import { SenseReading } from './SenseReading.js';
import { mergeTags, restsOnFact, type RestsOn } from '../memory/store.js';
import { ARC_FORMATS, ArcFormat } from './mind-types.js';
import type { ConversationTurn, FollowUpOptions, HeldEvent, HeldEventJSON, LookupRound, MindEvent, Saved, Sense, StepFailure, ThoughtEvent, ToolSpec } from './mind-types.js';
import { ShownAnswer } from './ShownAnswer.js';
import { DEFAULT_YOU_SYMBOL } from './map.js';
import { mannerText, type Feature, type PromptPart } from '../director/Feature.js';
import { jsonToolCall, textToolCall, toolFirstArgs, writtenToolCalls } from './tool-text.js';
import { sensesBlocks, arcRepairHint, BESIDE_VERBS, LOOKUP_FACTS_ASK, NAMES_OVER_NUMBERS, LOOKUP_FACTS_FORMAT, lookupFactsLine, failedPart, failedStepHint, faultLine, followUpHead, followUpTurn, FOLLOW_UP_SUMMARY_ASK, beforeNowLine, LAST_RESULT_HEAD, heardMidThoughtHint, NO_LOOKUPS_LEFT, nothingFoundThen, partRepairHint, programFiles, refusedCall, RunState, spanText, thinkOnHint, reasoningCutHint, writtenToolsHint, toolAnswer, toolResultHint, listAnswer, repeatOutputHint, reviseGoalsAsk, stablePrefix, reasoningLine, volatileBlock, type PromptStyle, type ReasoningInstructions } from './prompt.js';
import type { SightClause } from '../perception/perception-types.js';
import { idsOf, mapArc, mapExpr, mapLawName, namesOf } from './ids.js';
import type { NameTarget } from '../character/NameBook.js';
import type { FeelingLevels, Mood } from '../character/feeling.js';
import { idsIn, joinTextWithIDs, namedText, namingText, personOf, readTextWithIDs, showNamingText, showTextWithIDs, type NamingText, type TextWithIDs } from '../character/text-with-ids.js';
import { RESERVED_TAGS } from '../world/world-types.js';
import type { Persona } from '../character/Persona.js';
import type { PersonaGoal, Watches } from '../character/character-types.js';
import { Meet, type ArcRunner, type Holder } from '../character/arc-runner.js';
import type { Character } from '../character/Character.js';
import { lawGroup, type Law } from '../arc/laws.js';
import { arcSteps, eachStep, holdsStep, insteadOf, isArc, stepsBeyond } from '../arc/arc-types.js';
import { DEFAULT_MIN_CHOICES } from '../arc/choose.js';
import { blockOf, DEFAULT_EXPLICIT_THINK_ALLOWED_INSIDE } from '../arc/validate.js';
import type { ArgPath } from '../arc/constraints.js';
import type { MindQueue } from '../think/queue.js';
import { FAILED_ARC_SCORE } from '../think/scheduler.js';
import { hasWatch, watchCount } from '../character/watch.js';
import { asFocusList } from '../character/focus.js';
import { hand, internalsOf } from '../internals.js';
import { partLabel, partsText, RejectedParts, replyUnits, ReplyReader, restOfReply, type Rejected } from '../arc/compile.js';
import { Language } from './language.js';
import { MindMemory, takeOut, type KeptLineJSON, type Sighted } from './MindMemory.js';
import { showInPerson } from '../character/person.js';
import { URGENT, type ModelChat, type ModelRun } from '../director/ModelSlots.js';
import { compact, mapValues, minBy, partition, uniq } from '../utils/collections.js';

/**
 * How a mind thinks, and what its prompt tells it. One layer of them: a mind reads each setting from its own (its
 * spec's `mind`, saved with it), else its director's (`withMind`), else the library's ({@link MIND_DEFAULTS}).
 */
export interface MindSettings {
	/**
	 * How readily it rethinks what it is doing, 0–1: higher, more often. The queue's rethink timer wakes it only while the
	 * impact of what remains of its voice's program (`ArcRunner.impact`) is below this, least impact first. Default 0.25:
	 * idle, following, wandering or waiting, not walking somewhere or using things. 0: never on the timer; only
	 * watches, events and Arc ends wake it.
	 */
	rethinkingThreshold?:number;
	/**
	 * Game seconds between the queue's rethink timer asking it, which `rethinkingThreshold` lets wake it or not; 0 never
	 * asks. For half of it after a thought, the queue ranks it lower. Default 3; a character a gamemaster spawns, 0.
	 * A gamemaster sets it with the `rethink` dial (`rethinkDial`).
	 */
	rethinkInterval?:number;
	/**
	 * How readily it looks back at once when its Arc ends well, 0–1: higher, more often. It thinks at once only when the
	 * impact of the steps that ran (`ArcRunner.ranImpact`) is above 1 − this; else it idles until its next rethink. Default
	 * 0.75: after a walk, a line or a trade, not after a wait. A failed Arc always brings a thought.
	 */
	retrospectThreshold?:number;
	/** Rethinks even on a prompt that has not changed since its last thought (elapsed times aside). Default: skipped. */
	thinkUnchanged?:boolean;
	/** Major events do not wake it. */
	skipMajor?:boolean;
	/** No think when it joins: it waits for something to happen. Default: it thinks once to start. */
	skipStart?:boolean;
	/** No goal or identity revision, on the timer or after a major event. */
	skipStrategic?:boolean;
	/** Tie-break after watch `rankScore`. Higher goes first. Default 0. */
	rank?:number;
	/**
	 * Which thoughts take their model's slots first: one of higher precedence starts before every one of lower that waits,
	 * and when every slot is busy it cuts off the running thought of lowest precedence below its own, which is queued again.
	 * Within one precedence, score and `rank` order them. Default 0; a gamemaster's {@link GAMEMASTER_PRECEDENCE} in
	 * `Gamemaster.ts`.
	 */
	precedence?:number;
	/** Fewest game seconds between tactical thoughts. Default 0 under a director, whose queue paces thoughts. */
	minThoughtInterval?:number;
	/** Game seconds between goal revisions; 0 never revises. Default 180. */
	strategicInterval?:number;
	/** The model it thinks with, by its role on the director (`addLMStudio({ models })`, …). Omit for the director's default. */
	model?:string;
	/**
	 * How much of Current Conversation to show, in letters, whole messages only, newest kept.
	 * Omit for one quarter of its slot's share of the model's context window ({@link conversationCapFor} in `MindMemory.ts`). 0 shows none.
	 */
	conversationCap?:number;
	/**
	 * How many of its own laws' results since its last thought its next prompt pins, newest kept. Every result is also
	 * kept in long-term memory, where `recall` finds it; the pins drop once a thought has read them. Default 5.
	 */
	lawResults?:number;
	/** How the model writes an Arc, and what holds its reply ({@link ArcFormat}). Default {@link ArcFormat.ArcText}. */
	arcFormat?:ArcFormat;
	/** The standing reasoning line per reasoning state. The prompt follows the model's reasoning switch. Defaults: `on` {@link DEFAULT_REASONING_INSTRUCTIONS}, `off` nothing. */
	reasoningInstructions?:ReasoningInstructions;
	/** The standing verb-chain line. Default {@link DEFAULT_VERB_INSTRUCTIONS}, plus looping programs for a collective; this replaces both. */
	verbInstructions?:string;
	/** The Arc that closes the prompt as its Example, in place of the stock one. Models copy it, so make it valid. */
	arcExample?:string;
	/** One sentence in the system prefix, after who it is. */
	systemNote?:string;
	/**
	 * The item id the world pays with (`gold`). The prompt tells how `give` and `offer` move it, the purse is counted in
	 * it, and handing it over is remembered as paying. Without one, nothing is said about money.
	 */
	currency?:string;
	/**
	 * The language its lines are said in, by its English name ({@link Language}): `English` (default), `Multilingual`
	 * (each answered in theirs), or any the game names (`Spanish`). Speech to text and text to speech follow it.
	 */
	language?:Language;
	/**
	 * The game's unit of time, as minds read how long things took and how long ago (`withClock`): `second` (default) reads
	 * `12s` and `20 minutes ago`, `turn` reads `3 turns` and `3 turns ago`. Game time counts in it.
	 */
	timeUnit?:string;
	/** Tool rounds a thought may spend before it must write the Arc. Default {@link DEFAULT_TOOL_ROUNDS}; 0 offers no tools. */
	toolRounds?:number;
	/**
	 * Heard lines (and offers) a thought takes in as it goes: a line that would wake the mind while it looks something up, or
	 * while its reply has not begun the Arc yet (the reply stops for it), joins its next turn, and the thought goes on. Past
	 * these, or once the reply under way has begun the Arc, a line waits for the next thought. Default 1; 0 takes none.
	 */
	maxInterruptionsPerThought?:number;
	/**
	 * Repair turns after a bad Arc. Default 0: a bad reply fails the thought. Each retry samples as the model does, so a
	 * model that wrote one bad reply does not write it again word for word.
	 */
	repairRetries?:number;
	/**
	 * Thoughts in a row whose reply a review turned down in part (`Feature.review`, `addGuard`) that still wake it to
	 * write those parts again. Past them it is only told what did not run. Default 2.
	 */
	reviewRounds?:number;
	/** The line it is told to wrap up its reasoning (`ModelSettings.reasoningWrapUpAt`). Default {@link DEFAULT_WRAP_UP_LINE}. */
	reasoningWrapUpLine?:string;
	/**
	 * Most tokens a repair turn may reason, and each turn after it in that thought. 0 (the default) or less turns its reasoning
	 * off: a repair keeps the whole conversation, so long reasoning on top of it runs out of tokens.
	 */
	repairReasoningBudget?:number;
	/**
	 * Most tokens the turn may reason that answers a step of its reply failing in the world as it ran (`withFailedStepRepair`):
	 * a fix that takes more reasoning than a syntax repair does. 0 or less turns its reasoning off. Default 512.
	 */
	failedStepReasoningBudget?:number;
	/**
	 * The fewest choices a `choose` in a reply may have; one with fewer goes back for repair, and the prompt asks for this
	 * many to two more. Default {@link DEFAULT_MIN_CHOICES}: models left alone write one or two. Needs repair turns.
	 */
	minChoices?:number;
	/**
	 * The arc args an explicit `think()` may be written directly in: a reply with one anywhere else is turned down, and the
	 * prompt and reply schema say so. Default {@link DEFAULT_EXPLICIT_THINK_ALLOWED_INSIDE}: `if.arc`, `if.else` and a
	 * `choose` choice (`choose.arc`), so a thought follows from how something went. Add a conditional verb of the game's own:
	 * `[...DEFAULT_EXPLICIT_THINK_ALLOWED_INSIDE, 'maybe.arc']`.
	 */
	explicitThinkAllowedInside?:readonly ArgPath[];
	/**
	 * The steps of a reply that need no body (`command`, `law`, `when`, `say`, ...) are judged each on its own: the good ones
	 * stand, the model's turn shows only those, and it is told in words what became of the rest, to replace just them. A
	 * reply that does not read at all still goes back whole.
	 */
	repairPerStep?:boolean;
	/**
	 * A watch that reads a field no one in sight has (`u.foo`) goes back for repair too: it would only ever be false. Leave
	 * it off if your entities gain fields later. Read from the director's layer.
	 */
	repairUnknownFields?:boolean;
	/** How close a memory must come to what is before it to come to mind unasked (0–1). Default 0.55. */
	intrusionThreshold?:number;
	/** Game seconds between two memories that come to mind unasked. Default 45. */
	intrusionCooldown?:number;
	/**
	 * With an embedding model, the most memories one thought embeds that have no meaning yet (`MemoryRecord.embedding`); the
	 * rest wait for the next. Higher catches up faster after a load or a burst of events, at a bigger request. Default 64.
	 */
	embedBatch?:number;
	/**
	 * The most plain episodic memories its owner keeps: past it the weakest go, the oldest of as weak first. A character of
	 * a collective with no mind of its own reads its spec's `mind`, then the director's. Unset by default: it keeps every one, and forgets only as the forgetting curve and `forgetFaded` say.
	 */
	maxEpisodic?:number;
	/**
	 * How fast its owner forgets: how many times as fast time passes for its memories as for `director.time`, so a day of
	 * memory is 24 hours of `director.time` over it. Default 60 (`FORGETFULNESS`): a day of memory per 24 minutes, as in
	 * games with days and nights; an episode never used again is still 90% likely after 24 minutes and forgotten after about
	 * a day of play. Set it to how many of the world's days pass per real day (72 for 20-minute days); twice it for an old
	 * man who forgets; 0 forgets nothing but what `maxEpisodic` pushes out.
	 */
	forgetfulness?:number;
	/** Thoughts between two {@link Mind.forgetFaded} of its own; 0 never (sleep or the host does it). Default 50. */
	forgetEvery?:number;
	/**
	 * Letters of memories brought into each prompt, and that `recall` returns: the best ones that fit, whole, in order of
	 * how well they match, and always the best one. Default 600, so short memories let more in.
	 */
	recallLetters?:number;
	/** No `observe` tool. */
	hideObserve?:boolean;
	/**
	 * Offer and teach `command(who, append=true)`, which queues orders after what units do now. Default off: a small
	 * model may put it on urgent orders, which then wait.
	 */
	offerAppendedCommands?:boolean;
}

/** What each sense shows, its reading's news aside. */
function shownSenses(sensed:{ readonly [name:string]:JsonValue | SenseReading }):{ [name:string]:JsonValue } {
	return mapValues(sensed, (value) => (value instanceof SenseReading ? value.shown : value));
}

/**
 * A result's reason named by its verb, and by the arc it ran in where that is not its program's root, so it reads on
 * its own as a memory: `wander: saw Lantern`, `pick_up in loop's block: the Rope is nailed down`. None without a reason.
 */
function resultLine(result:ArcResult):TextWithIDs | undefined {
	const where = result.inside ? ` in ${blockOf(result.inside)}` : '';
	return result.reason ? joinTextWithIDs(result.verb ? `${result.verb}${where}: ` : '', namedText(result.reason)) : undefined;
}

/** How an arc ended, as the thought it wakes says why (`arc failed at go_to: Door is locked`): its first line, in ids. */
function arcEndWhy(result:ArcResult, verb = result.verb):string {
	const reason = result.reason === undefined ? '' : showNamingText(result.reason).split('\n')[0].trim();
	return `arc ${result.status}${verb ? ` at ${verb}` : ''}${reason ? `: ${reason}` : ''}`;
}

/** The tag for the result of a walk, which gets no line of its own. */
function walkTags({ verb }:ArcResult):string[] {
	return verb === 'go_to' ? ['go_to'] : [];
}

/** One of its laws' results, and how many times in a row it came out so. */
type LawLine = { text:TextWithIDs; times:number };

/** `line` as its mind reads it: `Law guard failed: …`, `×3` after it when it came out so three times. */
function lawText({ text, times }:LawLine):TextWithIDs {
	return times > 1 ? joinTextWithIDs(text, ` ×${times}`) : text;
}

/** What calls a mind's thought ({@link Mind.tick}): the director's queue hands it each one. */
export interface ThoughtCall {
	/** Ranks it among the thoughts of its precedence waiting for its model, 0–1. Default 0. */
	priority?:number;
	/** What called for it, in a few words: its watcher gets it with the thought's start. */
	why?:string;
	/**
	 * Told when a thought of higher precedence takes its model's slot: this one then stops as an aborted one does, to be
	 * called for again. Without it, nothing cuts it off.
	 */
	cutOff?:()=>void;
}

/** Tool calls a thought may make before it must emit the Arc. Small models need several lookups in a row. */
export const DEFAULT_TOOL_ROUNDS = 6;

/** The library's layer of every mind's settings: each one neither the mind nor its director sets. */
export const MIND_DEFAULTS = {
	rethinkingThreshold: 0.25,
	rethinkInterval: 3,
	retrospectThreshold: 0.75,
	skipMajor: false,
	skipStart: false,
	skipStrategic: false,
	rank: 0,
	precedence: 0,
	minThoughtInterval: 0,
	strategicInterval: 180,
	lawResults: 5,
	arcFormat: ArcFormat.ArcText,
	toolRounds: DEFAULT_TOOL_ROUNDS,
	maxInterruptionsPerThought: 1,
	repairRetries: 0,
	reviewRounds: 2,
	reasoningWrapUpLine: DEFAULT_WRAP_UP_LINE,
	repairReasoningBudget: 0,
	failedStepReasoningBudget: 512,
	minChoices: DEFAULT_MIN_CHOICES,
	explicitThinkAllowedInside: DEFAULT_EXPLICIT_THINK_ALLOWED_INSIDE,
	repairPerStep: false,
	repairUnknownFields: false,
	intrusionThreshold: 0.55,
	intrusionCooldown: 45,
	embedBatch: 64,
	forgetEvery: 50,
	recallLetters: 600,
	hideObserve: false,
	offerAppendedCommands: false,
	language: Language.English,
} as const satisfies MindSettings;

/** Setting `K` as a mind reads it: never unset where the library has a default. */
export type Setting<K extends keyof MindSettings> = K extends keyof typeof MIND_DEFAULTS ? NonNullable<MindSettings[K]> : MindSettings[K];

/** The model a mind thinks with, as its director has it now. */
export interface MindModel {
	/** A lease on one of its slots for a whole thought: every request of it goes through the lease's chat. */
	run:ModelRun;
	/** What a thought awaits inside its lease that waits on the world, not the model: see `ModelLeases.idleWhile`. */
	idleWhile:<T>(work:Promise<T>)=>Promise<T>;
	/** Whether it takes image parts: `see_map` is offered only to a mind whose model does. */
	vision:boolean;
	/** Tokens one request may fill, when known: its slot's share of the model's context window. */
	contextTokens?:number;
	/** How many characters a token holds for it, learned from its replies: sizes what a request would take. */
	tokens:TokenRatio;
	/** Whether it reasons before it answers. Picks the reasoning line and asks the server for it. */
	reasoning:boolean;
	/** How much of the standing rules it is told: see {@link PromptStyle}. */
	promptStyle:PromptStyle;
	/** Whether it writes only JSON Arcs, as one trained on them does: Arc text is then asked as {@link ArcFormat.ArcJSON}. */
	jsonOnly:boolean;
	/** Whether its server holds its replies to a grammar as it reasons now ({@link InferenceProvider.takesGrammar}). */
	takesGrammar:boolean;
}

/**
 * The format a mind set to write `format` writes in on `model`: Arc text held to a grammar where its server takes one,
 * else Arc JSON held to the schema; and Arc JSON whatever is set for a model that writes only JSON.
 */
export function arcFormatOn(format:ArcFormat, model:Pick<MindModel, 'jsonOnly' | 'takesGrammar'>):ArcFormat {
	if (ARC_FORMATS[format].isText && model.jsonOnly) {
		return ArcFormat.ArcJSON;
	}
	return format === ArcFormat.ArcText && !model.takesGrammar ? ArcFormat.ArcJSON : format;
}

/**
 * A conversation a mind keeps for a follow-up, its reply last, and the prompt it began from. What a server counted of it
 * is not saved: `tokens` is its size after the last generation, `ratio` how its text counts in tokens, and `reach` the most
 * a thought of it has added to the prompt it began with (its replies, reasoning, tool rounds and repairs).
 */
interface Thread {
	messages:ChatMessage[];
	user:string;
	tokens?:number;
	ratio?:TokenRatio;
	reach?:number;
}

/** A mind's thinking state. Its owner's persona is saved with the owner. */
export interface MindJSON {
	settings:MindSettings;
	events?:HeldEventJSON[];
	/** The events it read that still go on (`MindEvent.lasts`). */
	ongoing?:HeldEventJSON[];
	lastArc?:Arc;
	lastResult?:ArcResultJSON;
	lastTacticalTimestamp?:number;
	lastStrategicTimestamp?:number;
	lastIntrusionTimestamp?:number;
	/** The news its senses gave at its last thought that ended well, by sense (`MindMemory.noteNew`): unset before its first. */
	sensed?:string[];
	recent?:KeptLineJSON[];
	recentSummary?:KeptLineJSON[];
	/** Last clear lines, oldest first. */
	conversation?:(Saved<ConversationTurn> & { at:number; knownBy:string[] })[];
	thinkAbout?:string;
	/** Its last thought's conversation, as sent and answered, and the prompt it began from. */
	thread?:{ messages:ChatMessage[]; user:string };
	/** Whether its next thought goes on with `thread`. */
	followUp?:boolean;
}

/** What a mind thinks for: a character, or a collective. Its `voice` enacts the arcs the mind writes. */
export interface MindOwner<TEntity = unknown> extends ArcRunner<TEntity> {
	/** The owner's own block of the prompt, in place of the laws. A collective lists its roster here. */
	promptSection?(mind:Mind<TEntity>):string;
	/** The verbs its prompt lists, when fewer than it may parse: a collective's nested ones its characters can run. */
	promptVerbs?():VerbRegistry;
	/** Whether others it leads are at work (a collective's units running programs), so a thought may only wait. */
	working?():boolean;
	/** Whether it may give the same reply as last time though it heard nothing new. For a builder, the same step can be right again. */
	readonly mayRepeat?:boolean;
	/** A collective's characters. */
	readonly characters?:readonly Character<TEntity>[];
}

/** A {@link ThoughtEvent} before it is told whose thought it is. */
type ThoughtEventFor = ThoughtEvent extends infer E ? E extends ThoughtEvent ? Omit<E, 'who'> : never : never;

/** What the director gives a mind when it is attached: services, read live. Its settings are a layer of their own. */
export interface MindDeps<TEntity = unknown> {
	/** The model it thinks with now: asked on every thought, so a model added, removed or reassigned is seen at once. */
	thinksWith:()=>MindModel;
	/** The director's layer of its settings (`withMind`), read live: a later change reaches it on its next thought. */
	defaults?:MindSettings;
	senses?:{ [name:string]:Sense<TEntity> };
	tools?:{ [tool:string]:ToolSpec<TEntity> };
	/**
	 * The most choices a `choose` it writes may have: what its runner's System One is shown at once
	 * (`ModelSpec.maxOptionsPerPick`). None: no limit.
	 */
	maxChoices?:()=>number | undefined;
	/** When the voice has an executor, `tick` runs the arc unless this is false. */
	autoEnact?:boolean;
	/** Each arc the moment a thought chooses it, before it runs. */
	onChoose?:(arc:Arc)=>void;
	/** Whoever watches this mind think, if anyone does by now. */
	thoughtWatch?:()=>((event:ThoughtEvent)=>void) | undefined;
	/**
	 * Why an Arc just read could never work as written after the steps of its reply that `stood`, for the model to write
	 * it again before it runs.
	 */
	arcProblem?:(arc:Arc, stood:Arc)=>ArcError | undefined;
	queue?:MindQueue;
	/** Vectors for memories and recall queries. Omit to recall by text alone. */
	embed?:(texts:string[])=>Promise<number[][]>;
	/** Where vectors of texts it asks by again and again are kept, by text ({@link ModelRegistry.vectors}). */
	vectors?:()=>Map<string, number[]>;
	/**
	 * Character `id`'s mood, as recall reads it (`FeelingFeature.moodOf`): its voice's, or one of its collective's
	 * characters'. Memories steeped in it come unbidden more readily.
	 */
	moodOf?:(id:string)=>Mood | undefined;
	/** Character `id` feels each of `levels` that much more (`FeelingFeature.stir`): what a memory that comes back stirs. */
	stir?:(id:string, levels:FeelingLevels)=>void;
	/** Host naming policy seen from this mind: the base name for a character. Omit to use ids. */
	seenAs?:(target:NameTarget)=>string;
	/** The body its tools and articles look from. Default: its voice's. */
	worldBody?:()=>TEntity | undefined;
	/** Whether the character `id` has fallen (`HostWorld.hasFallen`). Omit when none ever does. */
	hasFallen?:(id:string)=>boolean;
	/** Whether `id` is a character of its director or a thing of its world (`HostWorld.find`), seen or not. Omit when none is. */
	isInWorld?:(id:string)=>boolean;
	/** Whether its world says who owns what (`WorldTransfers.getOwner`), so its watches read `owner` and `owns`. Omit when it never does. */
	canReadOwners?:()=>boolean;
	/** Whether its director has talk, so its watches read `heard`. Omit when it never does. */
	canReadHeard?:()=>boolean;
	/** Whether a relay of its director's is a screen, so its watches read `shown`. Omit when none ever is. */
	canReadScreens?:()=>boolean;
	/** Its director's features, read live: what each puts in its prompt, and the tools each gives it. */
	features?:readonly Feature<TEntity>[];
	/** The game's own rules for it (`withRules`), read as it thinks. */
	rules?:(mind:Mind<TEntity>)=>string[];
	/** Whether a step of its reply that failed as it ran goes back for repair (`withFailedStepRepair`). Default: every one. */
	isFailureRepaired?:(failure:StepFailure<TEntity>)=>boolean;
	/** When its next thought goes on with its last one's conversation (`withFollowUps`). Default: after every program end, summed up when it would not fit. */
	followUps?:FollowUpOptions<TEntity>;
	/** Whether the lookups of a thought are kept as a line of the facts they found (`withLookupFacts`). Default: every thought that looked something up. */
	areLookupsKept?:(round:LookupRound<TEntity>)=>boolean;
}

function asStringArray(v:unknown):string[] {
	if (!Array.isArray(v)) {
		return [];
	}
	return v.filter((x):x is string => typeof x === 'string');
}

/**
 * The tools every mind has, unless its kit leaves them out or it cannot use one (`offered`): its memory (`recall`) and the
 * watch language (`observe`). A director registers them first in `director.tools`.
 */
export function mindTools<TEntity>():{ [tool:string]:ToolSpec<TEntity> } {
	return {
		recall: {
			// A feature that knows more than memory says so (`Feature.recallDescription`): the first that does.
			description: (mind) => internalsOf(mind).features().map((feature) => feature.recallDescription(mind)).find(Boolean)
				?? `Search your own memory: what you know, were told, saw, or did. Query the names or keywords your goal needs (ItemA, PlaceA). If it finds nothing, ${nothingFoundThen(mind.owner.activeVerbs())}.`,
			parameters: { type: 'object', additionalProperties: false, required: ['query'], properties: { query: { type: 'string' }, k: { type: 'number' } } },
			handler: async (body, args, mind) => {
				// The help of the verbs its characters run that it names, memory's rows, then what each feature finds
				// (`Feature.recalled`), its notes each a line of its own.
				const verbs = nestedVerbHelp(mind.owner.promptVerbs?.() ?? mind.owner.activeVerbs(), String((args as { query?:unknown }).query ?? ''), ['recall']);
				const found = await mind.memory.recall(args);
				const more = internalsOf(mind).features().flatMap((feature) => feature.recalled(mind, args, body) ?? []);
				const rows = [...verbs, ...found, ...more.flatMap((part) => part.rows)];
				const notes = more.flatMap((part) => (part.note ? [part.note] : []));
				return rows.length > 0 ? [listAnswer(rows), ...notes].join('\n') : notes.join('\n') || mind.memory.nothingMore(args);
			},
		},
		observe: {
			description: `Evaluate a watch expression against the current world. Standing conditions belong in watches; a one-off question about now uses observe. ${NAMES_OVER_NUMBERS}`,
			parameters: { type: 'object', additionalProperties: false, required: ['expr'], properties: { expr: { type: 'string' } } },
			offered: (mind) => !mind.setting('hideObserve'),
			handler: (body, args, mind) => mind.observe(args),
		},
	};
}

/** What a goal pass may write in `text`: only the verbs that edit goals and identity. */
const GOAL_VERBS = new VerbRegistry().addAll(STOCK_VERB_DEFS, 'set_goal', 'drop_goal', 'finish_goal', 'set_identity').withoutArg('set_identity', 'who');

/** What a goal pass replies under `schema`: the whole goal list (empty to keep it), and an identity patch if one is due. */
const GOALS_SCHEMA:JsonSchema = {
	type: 'object',
	additionalProperties: false,
	required: ['goals'],
	properties: {
		goals: {
			type: 'array',
			items: {
				type: 'object',
				additionalProperties: false,
				required: ['text'],
				properties: {
					text: { type: 'string' },
					priority: { type: 'number' },
				},
			},
		},
		identity: {
			type: 'object',
			additionalProperties: false,
			properties: {
				role: { type: 'string' },
				traits: { type: 'array', items: { type: 'string' } },
			},
		},
	},
};

/** Thoughts in a row that only talk or wait before the next one is told to stop talking and act. */
const TALK_STREAK = 3;
/** Verbs that change nothing in the world. An arc of only these is talk. */
const TALK_VERBS = new Set(['say', 'wait', 'think', 'examine', 'remember']);
/** What a mind hears said to it, which a thought under way may take in (`maxInterruptionsPerThought`): lines, and offers. */
const HEARD_KINDS = ['HeardSpeech', 'Offer'];
/** Thoughts before the same tool call may be made again. */
const LOOKUP_REPEAT = 5;
/** The most characters of a `think`'s `about` the next thought is told. */
const THINK_ABOUT_CAP = 200;
/** The most results a program's failures after its first keep waiting for the next thought, so they push out no other lines. */
const FAILURES_HELD = 3;
/**
 * How often a reply coming in is shown to a thought's watcher at the most (ms): each showing reads the whole reply so far,
 * which comes a token at a time. Its end is always shown.
 */
const REPLY_SHOWN_EVERY_MS = 100;
/** A prompt's hash with its elapsed times (`3s`, `running 12s`) left out: they tick on with nothing else changed. */
function promptHash(prompt:string):number {
	let hash = 0x811c9dc5;
	for (const char of prompt.replace(/\d+(\.\d+)?s\b/g, '#s')) {
		hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193);
	}
	return hash >>> 0;
}

/** `content` with `text` at its end. */
function withText(content:ChatMessage['content'], text:string):ChatMessage['content'] {
	return Array.isArray(content) ? [...content, { type: 'text', text }] : `${content ?? ''}${text}`;
}

/** What a mind's constructor hands the director that attaches it: the director's only way into its private fields. */
export interface MindFields<TEntity> {
	/** Wire it to the owner it thinks for. */
	attach(owner:MindOwner<TEntity>, deps:MindDeps<TEntity>):void;
	/** Let go of it: it thinks for no one, and may think for someone else later. */
	detach():void;
	/** Queue an event the library already keeps by id (a line talk delivers), as {@link Mind.pushEvent} queues a host's. */
	hold(event:HeldEvent):void;
	/** The body its tools and articles look from: `MindDeps.worldBody`, else its voice's. */
	worldBody():TEntity | undefined;
	/** Its director's features (`MindDeps.features`): what its own tools ask beside it. */
	features():readonly Feature<TEntity>[];
	/** Game time, for the events and memories it stamps. The director stamps every tick. */
	stamp(now:number):void;
	/** Its voice began an arc. */
	arcStarted(arc:Arc):void;
	/** Its voice's arc stopped or parked. */
	arcEnded():void;
	/**
	 * A step its last reply wrote failed, at the root or in an arc that went on past it: what it is told of that reply,
	 * unless the thought writing that reply takes it back to repair.
	 */
	stepFailed(result:ArcResult, step:Step):void;
	/** How one of its own laws went, for its next prompt to pin. */
	ingestLawResult(law:string, result:ArcResult):void;
	/**
	 * What its sight showed this thought, each clause with the names of what it saw: its sightings to remember; and by id,
	 * what else the look found (`seen`): what should bring memories to mind, each thing's state and point, what is gone.
	 */
	sighted(clauses:readonly SightClause[], seen?:Sighted):void;
	/**
	 * Takes from `from` what character `id` knows of what that mind holds for the moment: its waiting events, recent
	 * lines and conversation. `from` keeps what others of its still know.
	 */
	adopt(from:Mind<TEntity>, id:string):void;
}

/**
 * Writes arcs: it thinks with the model about its owner's persona and what the owner's voice senses, and hands
 * each arc to that voice, as whom it speaks: a collective's commander lends it who it is and its own pinned memories.
 * It holds no story of its own, only its settings and thinking state, so it can be swapped or dropped without losing
 * who its owner is. A character owns at most one mind; a collective always has one, shared by its characters.
 *
 * It thinks with one of its director's models (`getModel`), by the role in its settings' `model`, or
 * with the default model when it names none or that one is removed. It never changes a model's settings, and asks
 * its director on every thought for the model as it is then (`MindDeps.thinksWith`). Each model caps its own parallel
 * thoughts, and every memory is embedded with the director's one embedding model, so a Persona's memories stay comparable whatever
 * mind it moves to.
 */
export class Mind<TEntity = unknown> {
	/**
	 * Its own settings: its spec's `mind`, and whatever is set on it since; saved with it. What it leaves unset comes from
	 * its director's (`withMind`), else the library's. Read one with {@link setting}.
	 */
	public readonly settings:MindSettings;
	/** What its director gave it when it attached: its model, settings layer, senses, tools, queue and the rest. */
	private _deps:MindDeps<TEntity> = {
		thinksWith: () => {
			throw new Error('ArcDirector: this mind thinks for no one yet');
		},
	};
	private _owner:MindOwner<TEntity> | undefined;
	/** The owner's id, kept after a detach so a thought still finishing can clean up after itself. */
	private _id = '';
	/** Who the thought under way began for. */
	private _thinkingAs = '';
	/** The watch that woke the thought under way, by name: what just happened, so memories tagged with it come to mind. */
	private _wokenBy:string | undefined;
	/** Its laws' results since the last thought, oldest first. */
	private _lawResults:LawLine[] = [];
	/** The result of its last arc or failed thought, as the next prompt shows it. */
	public lastResult:ArcResult | undefined;
	public lastArc:Arc | undefined;
	public lastTacticalTimestamp = Number.NEGATIVE_INFINITY;
	public lastStrategicTimestamp = 0;
	private _now = 0;
	private readonly _pendingEvents:HeldEvent[] = [];
	/** Events it has read that go on (`MindEvent.lasts`): in `events` till they end. */
	private readonly _ongoing:HeldEvent[] = [];
	/** What it remembers and what was said: recent lines, the conversation, and its persona's long-term memory. */
	public readonly memory:MindMemory<TEntity>;
	private _pendingAbout:string | undefined;
	/** Last accepted model reply, trimmed. A repeat of this is warned, not enacted. */
	private _lastEmit = '';
	private _emitStreak = 0;
	/** Accepted arcs in a row that only talked or waited. */
	private _talkStreak = 0;
	private _thoughts = 0;
	/**
	 * Its program's failures (a step that failed, or a part of its reply that never ran), in order, until that program
	 * ends. The first is what it is told of the program, though the steps after it went well, so a refused spawn and then
	 * a line that went well read as the failure. Each after it is held as it happens.
	 */
	private _failed:ArcResult[] = [];
	/** Thoughts in a row whose reply a review turned down in part. */
	private _reviewStreak = 0;
	/** Whom it named since its last thought began, and in the thought before: what its last prompt showed. */
	private _named = new Set<string>();
	private _lastNamed = new Set<string>();
	/** Its last asked prompt's hash, elapsed times left out, and whether the thought under way was skipped for it. */
	private _lastPrompt:number | undefined;
	private _skipped = false;
	/** How many times the thought under way sent its reply back to be repaired. */
	private _repairs = 0;
	/** Where the thought under way hands its reply's steps as they are written, while its voice enacts what it writes. */
	private _stream:ReturnType<ArcRunner['stream']> | undefined;
	/** Set while the thought under way can send its reply back: takes a step of it that failed as it ran, to repair. */
	private _takeFailure:((failure:StepFailure<TEntity>)=>boolean) | undefined;
	/** The failures the thought under way took back: its program ending on one wakes no other thought. */
	private _takenBack:ArcResult[] = [];
	/** Its last thought's conversation, its reply last: what a follow-up goes on with. */
	private _thread:Thread | undefined;
	/** Whether its next thought goes on with its last one's conversation, as `withFollowUps` said when its program ended. */
	private _followUp = false;
	/** How a program ended while the thought under way still wrote its reply: news for the next thought. */
	private _endedMidThought:ArcResult | undefined;
	/** Tool call (name and args) → the thought it was last made on. */
	private readonly _calledOn = new Map<string, number>();
	/** Tools refused for a repeated call this thought: offered no more until the next. */
	private readonly _refused = new Set<string>();
	/** Tool calls run, not refused as repeats: whether a round of lookups learned anything new. */
	private _toolRuns = 0;
	/** Set while it writes an Arc: takes a heard line that wakes it into the thought under way, if it still may. */
	private _hearMidThought:((event:HeldEvent)=>boolean) | undefined;
	/** The lines the thought under way took in so: each joins its next turn, and one it did not read for good wakes the next thought. */
	private _heard:HeldEvent[] = [];

	constructor(settings:MindSettings = {}) {
		this.settings = { ...settings };
		this.memory = new MindMemory(this, { events: () => this._pendingEvents, isSelf: (id) => this.isSelf(id), ownKnowers: () => this.ownKnowers(), group: () => this.group(), controls: (id) => this.controls(id), embed: () => this._deps.embed, vectors: () => this._deps.vectors?.() ?? new Map(), moodOf: (id) => this._deps.moodOf?.(id), stir: (id, levels) => this._deps.stir?.(id, levels),
			hasFallen: (id) => this._deps.hasFallen?.(id) ?? false,
			keptInMind: () => {
				const tests = compact((this._deps.features ?? []).map((feature) => feature.keptInMind(this)));
				return tests.length === 0 ? undefined : (record) => tests.some((keeps) => keeps(record));
			},
			manner: (turn) => mannerText(this._deps.features ?? [], turn, (id) => this.nameOf(id)) });
		hand(this, {
			attach: (owner, deps) => {
				this._owner = owner;
				this._id = owner.id;
				this._deps = deps;
			},
			detach: () => {
				this._owner = undefined;
			},
			hold: (event) => this.hold(event),
			worldBody: () => this.worldBody(),
			features: () => this._deps.features ?? [],
			stamp: (now) => {
				this._now = now;
			},
			arcStarted: (arc) => this._deps.queue?.beginArc(this.id, arc),
			arcEnded: () => this._deps.queue?.endArc(this.id),
			stepFailed: (result, step) => {
				if (!this._takeFailure?.({ mind: this, step, result })) {
					this.noteFailure(result);
				}
			},
			ingestLawResult: (law, result) => this.ingestLawResult(law, result),
			sighted: (clauses, seen) => this.memory.sighted(clauses, seen),
			adopt: (from, id) => this.adopt(from, id),
		} satisfies MindFields<TEntity>);
	}

	private worldBody():TEntity | undefined {
		return this._deps.worldBody ? this._deps.worldBody() : this.voice.body;
	}

	/** The model it thinks with now, as its director has it: the one its `model` setting names, else the default. */
	public get thinksWith():MindModel {
		return this._deps.thinksWith();
	}

	/** Setting `key` as this mind thinks with it: its own, else its director's, else the library's. */
	public setting<K extends keyof MindSettings>(key:K):Setting<K> {
		return (this.settings[key] ?? this._deps.defaults?.[key] ?? (MIND_DEFAULTS as MindSettings)[key]) as Setting<K>;
	}

	/** How this mind writes an Arc now: its `arcFormat` as its model takes it ({@link arcFormatOn}). */
	public get arcFormat():ArcFormat {
		return arcFormatOn(this.setting('arcFormat'), this.thinksWith);
	}

	/** The character or collective this mind thinks for. */
	public get owner():MindOwner<TEntity> {
		if (!this._owner) {
			throw new Error('ArcDirector: this mind thinks for no one yet');
		}
		return this._owner;
	}

	/** Whether this mind is attached to an owner. */
	public get attached():boolean {
		return this._owner !== undefined;
	}

	/** The owner's id. The mind queue, chat thread and logs know a mind by it. */
	public get id():string {
		return this._id;
	}

	public get persona():Persona {
		return this.owner.persona;
	}

	/** The runner that enacts this mind's arcs: the character itself, or a collective's commander. */
	public get voice():ArcRunner<TEntity> {
		return this.owner.voice;
	}

	/** `n` of its game's time unit as it reads it (`timeUnit`): `12s`, `3 turns`. */
	public span(n:number):string {
		return spanText(n, this.setting('timeUnit'));
	}

	/** The game time it was last stamped with. */
	public get now():number {
		return this._now;
	}

	private senseAllowed(name:string):boolean {
		if (this.owner.kit === undefined) {
			return true;
		}
		const list = this.owner.currentKit.senses;
		if (list === undefined) {
			return true;
		}
		return list.includes(name);
	}

	private toolsAllowed():readonly string[] | undefined {
		if (this.owner.kit === undefined) {
			return undefined;
		}
		return this.owner.currentKit.tools;
	}

	private filterTools(tools:{ [tool:string]:ToolSpec<TEntity> }):{ [tool:string]:ToolSpec<TEntity> } {
		const list = this.toolsAllowed();
		if (list === undefined) {
			return Object.fromEntries(Object.entries(tools).filter(([, spec]) => !spec.isOptIn));
		}
		const next:{ [tool:string]:ToolSpec<TEntity> } = {};
		for (const name of list) {
			if (tools[name]) {
				next[name] = tools[name];
			}
		}
		return next;
	}

	/**
	 * This mind's name for a character it is sampling now. Assigns one on first sight, and keeps whom it has seen; seen
	 * `faced`, from in front, it learns their look ({@link NameBook.name}).
	 */
	public seen(target:NameTarget, faced = true):string {
		this._named.add(target.id);
		return this.persona.names.name(target.id, this._deps.seenAs?.(target) ?? target.id, { seen: target.sighting !== undefined, faced, character: target.tags?.includes(RESERVED_TAGS.character) });
	}

	/**
	 * This mind's name for `id`: its vague label while it has one (not with `vague` off, as for what it remembers), else
	 * the name it gave. A character it never sampled gets the policy's answer for a bare id, unrecorded. A voice it reads
	 * before it heard it (a line its collective kept) gets a label of its own, never its person's name.
	 */
	public nameOf(id:string, vague = true):string {
		this._named.add(id);
		const person = personOf(id);
		if (person !== id && this.persona.names.peek(id) === undefined) {
			this.persona.names.labelVoice(person);
		}
		const base = this._deps.seenAs?.({ id: person }) ?? person;
		// Who knows whom is the game's (`withAcquaintance`): one it cannot tell goes by a stranger's label, never their name.
		return this.persona.names.peek(id, vague) ?? (this.persona.names.knowsByRule ? this.persona.names.name(person, base) : base);
	}

	/**
	 * Queue an event for the next thought. It is kept in ids and read in this mind's names when that thought starts. A major
	 * one wakes this mind, while it thinks for someone.
	 */
	public pushEvent(event:MindEvent):void {
		const text = namedText(event.text);
		const turn = event.turn && { ...event.turn, text: namedText(event.turn.text) };
		this.hold({ ...event, text, turn, who: event.who ?? uniq(idsIn(text)), knownBy: Array.isArray(event.knownBy) ? event.knownBy : this.thinksFor() });
	}

	/** Queues `event`, held by id, as {@link pushEvent} does. */
	private hold(event:HeldEvent):void {
		const pending = this._pendingEvents;
		const same = event.key === undefined ? -1 : pending.findIndex((e) => e.key === event.key);
		if (same >= 0) {
			pending.splice(same, 1);
		}
		if (event.key !== undefined) {
			this._ongoing.splice(0, Infinity, ...this._ongoing.filter((e) => e.key !== event.key));
		}
		const held = { ...event, timestamp: event.timestamp ?? this._now };
		pending.push(held);
		const kin = event.cap === undefined ? [] : pending.filter((e) => e.kind === event.kind);
		if (kin.length > event.cap!) {
			const least = minBy(kin, (e) => e.weight ?? 0)!;
			pending.splice(pending.indexOf(least), 1);
		}
		if (event.major && this.attached && !(HEARD_KINDS.includes(event.kind) && this._hearMidThought?.(held))) {
			this._deps.queue?.enqueueMajor(this.id, false, event.kind);
		}
	}

	/** See {@link MindFields.adopt}. A waiting event it takes wakes it as it would have woken `from`. */
	private adopt(from:Mind<TEntity>, id:string):void {
		const { taken, left } = takeOut(from._pendingEvents, id);
		from._pendingEvents.splice(0, Infinity, ...left);
		taken.forEach((event) => this.hold(event));
		const going = takeOut(from._ongoing, id);
		from._ongoing.splice(0, Infinity, ...going.left);
		this._ongoing.push(...going.taken);
		internalsOf(this.memory).adopt(from.memory, id);
	}

	/** The events waiting for the next thought, and those it read that still go on, as this mind reads them now. */
	public events():(MindEvent & { text:string })[] {
		return [...this._pendingEvents, ...this._ongoing.filter((e) => this.goesOn(e))].map((e) => this.render(e));
	}

	/** Whether `event` goes on now (`MindEvent.lasts`). */
	private goesOn(event:HeldEvent):boolean {
		return event.lasts !== undefined && (event.timestamp ?? this._now) + event.lasts > this._now;
	}

	/** Ends the events it holds that `isOver` picks, as it reads them: one not read yet is read once, then goes. */
	public endEvents(isOver:(event:MindEvent & { text:string })=>boolean):void {
		for (const event of [...this._pendingEvents, ...this._ongoing]) {
			if (event.lasts !== undefined && isOver(this.render(event))) {
				event.lasts = Math.max(0, this._now - (event.timestamp ?? this._now));
			}
		}
		this._ongoing.splice(0, Infinity, ...this._ongoing.filter((e) => this.goesOn(e)));
	}

	/** `event` as this mind reads it now: its text and its `who` tags in its names. */
	private render(event:HeldEvent):MindEvent & { text:string } {
		const { who, turn, ...rest } = event;
		const text = showInPerson(event.text, (id) => this.isSelf(id), (id) => this.nameOf(id));
		// Where it is, by id or point: where its first `who` is, where it says nothing.
		const at = event.at ?? who[0];
		return { ...rest, ...turn ? { turn: { ...turn, text: namingText(turn.text) } } : {}, text, tags: who.length ? mergeTags(event.tags, who.map((id) => this.nameOf(id))) : event.tags, ...at === undefined ? {} : { at } };
	}

	/** Who knows what only this mind did or decided: its voice, which writes its notes, then its owner (one id for a character's own mind). */
	private ownKnowers():string[] {
		return uniq([this.thinkThread(), this.id]);
	}

	/** The collective it thinks for, whose words for itself (`we`, `our`) its notes keep as its id. */
	private group():string | undefined {
		return this._owner?.characters ? this.id : undefined;
	}

	/** Every character it thinks for now: a collective's characters but those thinking for themselves, else its owner. */
	public thinksFor():string[] {
		const ids = (this._owner?.characters ?? []).filter((c) => !c.thinksForItself).map((c) => c.id);
		return ids.length > 0 ? ids : [this.id];
	}

	/** Whether `id` is this mind's own: its owner, or the character that speaks for it. */
	private isSelf(id:string):boolean {
		const person = personOf(id);
		return person === this.id || person === this.thinkThread();
	}

	/** Whether this mind acts for `id`: itself, its voice, or one of a collective's characters. */
	private controls(id:string):boolean {
		if (this.isSelf(id)) {
			return true;
		}
		return this._owner?.characters?.some((c) => c.id === id) ?? false;
	}

	/** Unabsorbed speech meant for this mind: to it, naming it, or to everyone. Overheard talk does not count. */
	public hasHeard():boolean {
		return this._pendingEvents.some((e) => e.kind === 'HeardSpeech' && e.major);
	}

	private capturePrevMe():void {
		const me = this.voice.catalog?.()?.me;
		if (me) {
			this.voice.prevMe = cloneEntity(me);
		}
	}

	/** The result of the arc this mind gave its voice, or of a failed thought. The next prompt shows it. */
	public ingestResult(given:ArcResult, wake = true):void {
		// A failure the thought under way took back is answered there: its program ending on it wakes no other thought.
		const answered = this._takenBack.includes(given);
		if (given.status === 'failed' && !this._failed.includes(given) && (wake || this._failed.length === 0)) {
			this.noteFailure(given);
		}
		const first = given.status === 'stopped' || (!wake && given.status === 'failed') ? undefined : this._failed[0];
		const result = first ?? given;
		// A program's end reports its first failure once: the program after it starts clean.
		if (wake) {
			this._failed = [];
		}
		this.lastResult = result;
		if (result.status === 'stopped') {
			this.hold({
				kind: 'Stopped',
				text: resultLine(result) ?? ['stopped'],
				tags: ['stopped', ...walkTags(result)],
				who: [],
				knownBy: this.ownKnowers(),
			});
		}
		else {
			this.holdResult(result);
		}
		if (wake && !answered) {
			this._followUp = this._deps.followUps?.when?.({ mind: this, result }) ?? true;
		}
		// The end of what a thought still writes wakes the next once that think is over, with its reply.
		if (wake && !answered && this._takeFailure) {
			this._endedMidThought = result;
		}
		else if (wake && !answered) {
			this.syncQueue(result);
		}
	}

	/**
	 * Adds `failure` to its program's failures. The first is what went wrong, told as the program ends. One after it may
	 * only follow from it (a door for a house never built), so it is held as it happens, as its own line, up to
	 * {@link FAILURES_HELD} of them.
	 */
	private noteFailure(failure:ArcResult):void {
		this._failed.push(failure);
		if (this._failed.length > 1) {
			this.holdResult(failure, FAILURES_HELD);
		}
	}

	/** Keeps the `result` of a step that ended, for its next thought to read, with at most `cap` such results waiting. */
	private holdResult(result:ArcResult, cap?:number):void {
		// What happened in the world is remembered. How its own thought went (a bad reply) is not. Nor is a way found
		// blocked: that holds only until the way opens, and talk asks the live world for it. Nor is who heard a line:
		// the line is in the conversation already.
		// A walk or a line stays off the recent lines. The next prompt still shows this result once, as Last verb result.
		const said = result.verb === 'say' ? ['said'] : [];
		this.hold({
			kind: 'arc_result',
			text: resultLine(result) ?? [result.status === 'ok' ? 'ok' : 'failed'],
			tags: [result.status === 'ok' ? 'ok' : 'fail', ...walkTags(result), ...said],
			remember: result.verb !== 'think' && result.verb !== 'say' && !result.unreachable,
			who: [],
			knownBy: this.ownKnowers(),
			...result.restsOn ? { restsOn: result.restsOn } : {},
			...cap === undefined ? {} : { cap },
		});
	}

	/**
	 * How one of its own laws went: a line its next thought reads among its pinned memories, newest kept up to
	 * `lawResults`, the same line again counted (`×3`). A line goes to long-term memory, where `recall` finds it, once
	 * a thought has read it or a newer one pushed it out. Not its own arc's result: that line and short-term memory are
	 * for what it chose.
	 */
	private ingestLawResult(law:string, result:ArcResult):void {
		const outcome = result.status === 'ok' ? 'ran' : result.status;
		const text = joinTextWithIDs(`Law ${law} ${outcome}`, result.reason ? joinTextWithIDs(': ', resultLine(result)!) : '');
		const i = this._lawResults.findIndex((line) => showTextWithIDs(line.text) === showTextWithIDs(text));
		const lines = [...this._lawResults.filter((line, j) => j !== i), { text, times: i < 0 ? 1 : this._lawResults[i].times + 1 }];
		const keep = Math.max(0, this.setting('lawResults'));
		this.rememberLaws(lines.slice(0, Math.max(0, lines.length - keep)));
		this._lawResults = lines.slice(lines.length - keep);
	}

	/** Law results no prompt pins any more, as long-term memories. */
	private rememberLaws(lines:readonly LawLine[]):void {
		for (const line of lines) {
			internalsOf(this.persona.memory).add({ category: 'episodic', text: lawText(line), knownBy: this.ownKnowers(), tags: ['law'], timestamp: this._now }, this._now);
		}
	}

	/**
	 * Drops the names its book holds for anyone nothing it still uses names: its memories, conversation, what it heard,
	 * goals, watches, laws, sight focus, the program it runs, and its last prompt (sight, earshot, roster). Every
	 * `forgetEvery` thoughts ({@link forgetFaded}), and before its persona is saved. See {@link NameBook.prune} for what stays anyway.
	 */
	public pruneNames():void {
		const used = new Set([...this.memory.ids(), ...this._named, ...this._lastNamed]);
		const note = (word:string):string => {
			used.add(word);
			return word;
		};
		for (const event of this._pendingEvents) {
			idsIn(event.text).forEach(note);
		}
		const persona = this.persona;
		// Goals are in its words: whom they name by a name it gave.
		for (const goal of persona.goals) {
			goal.text.replace(/[A-Za-z_][A-Za-z0-9_]*/g, (word) => note(persona.names.idOf(word) ?? word));
		}
		for (const expr of [...Object.values(persona.watches), ...Object.values(persona.pinnedWatches), ...persona.sightFocus, ...persona.pinnedSightFocus]) {
			mapExpr(expr, note);
		}
		const verbs = this.voice.verbs;
		for (const law of this._owner?.laws ?? []) {
			[law.who, law.watch, law.until ?? ''].forEach((expr) => mapExpr(expr, note));
			mapArc(law.arc, verbs, note);
		}
		for (const arc of [this.voice.programState()?.arc, this.lastArc]) {
			if (arc) {
				mapArc(arc, verbs, note);
			}
		}
		// A voice it knows reads as its person: that name is in use too.
		[...used].forEach((id) => used.add(personOf(id)));
		persona.names.prune(used);
	}

	/**
	 * What sleep does: its persona forgets what has faded and folds memories told the same way into one
	 * (`MemoryStore.forgetFaded`), then its name book drops whom nothing names any more ({@link pruneNames}). Call it as its
	 * character falls asleep, or `director.forgetFaded()` for everyone; every mind does it every `forgetEvery` thoughts too.
	 */
	public forgetFaded():void {
		this.persona.memory.forgetFaded(this._now);
		this.pruneNames();
	}

	/**
	 * It forgets what rests on `fact` (`RestsOn`), now that it is so no more: the events it has yet to think over, its last
	 * result, its recent lines and its memories (`you do not know which one is Bram yet`, once it can tell Bram).
	 */
	public forgetRestingOn(fact:RestsOn):void {
		this._pendingEvents.splice(0, Infinity, ...this._pendingEvents.filter((event) => !restsOnFact(event, fact)));
		this._ongoing.splice(0, Infinity, ...this._ongoing.filter((event) => !restsOnFact(event, fact)));
		if (this.lastResult && restsOnFact(this.lastResult, fact)) {
			this.lastResult = undefined;
		}
		internalsOf(this.memory).forgetRestingOn(fact);
	}

	/** The voice's id: the character that acts and speaks for this mind, or the collective's own id while it has no commander. */
	public thinkThread():string {
		return this._owner?.voice.id ?? this._id;
	}

	/** Cancel this mind's in-flight thought. */
	public abortThought():void {
		this._deps.queue?.abortThought(this.id);
	}

	/**
	 * One tactical thought, ignoring `minThoughtInterval`, ahead of every thought waiting for its model. Occupies the thought slot so a
	 * queued tick cannot start another. `enact` defaults to `autoEnact`. `now` is game time.
	 */
	public async thinkNow(opts:{ now?:number; about?:string; enact?:boolean } = {}):Promise<Arc | undefined> {
		if (opts.now !== undefined) {
			this._now = opts.now;
		}
		this.catchUp();
		if (opts.about !== undefined) {
			const about = opts.about.replace(/\s+/g, ' ').trim();
			this._pendingAbout = about.length > 0 ? about : undefined;
		}
		this.abortThought();
		return this.withThoughtSlot(opts.enact ?? (this._deps.autoEnact ?? true), { priority: URGENT, why: 'forced' }, (chat) => this.tactical(chat));
	}

	/** Before a thought: its kit as it is now, what features tell it first (what it hears), and what it was told since. */
	private catchUp():void {
		this.owner.refreshKit();
		this._deps.features?.forEach((feature) => feature.thoughtStarts(this));
		internalsOf(this.memory).absorb();
	}

	/** A thought if one is due, once its model has a slot for it. */
	public async tick(gameTime:number, call:ThoughtCall = {}):Promise<Arc | undefined> {
		this._now = gameTime;
		this.catchUp();
		const strategic = this.strategicDue(gameTime);
		const tactical = this.tacticalDue(gameTime);
		if (!strategic && !tactical) {
			return undefined;
		}
		return this.withThoughtSlot((this._deps.autoEnact ?? true), call, async (chat, signal) => {
			if (strategic) {
				await this.reviseGoals(chat);
				this.lastStrategicTimestamp = gameTime;
			}
			if (!tactical || signal?.aborted) {
				return undefined;
			}
			return this.tactical(chat, true);
		});
	}

	private async withThoughtSlot(enact:boolean, { priority = 0, why, cutOff }:ThoughtCall, body:(chat:ModelChat, signal:AbortSignal | undefined)=>Promise<Arc | undefined>):Promise<Arc | undefined> {
		const signal = this._deps.queue?.beginThought(this.id);
		const before = { followUp: this._followUp, thread: this._thread, lastPrompt: this._lastPrompt };
		let arc:Arc | undefined;
		let error:string | undefined;
		let started = false;
		this._thinkingAs = this.thinkThread();
		this._wokenBy = why?.match(/^watch (.+)/)?.[1];
		this._stream = enact && this.voice.execute ? this.voice.stream() : undefined;
		const heard:HeldEvent[] = [];
		this._heard = heard;
		// What the stream has not run is enacted once the reply is whole; a thought that fails keeps what it began.
		const ended = (whole:Arc):Arc | Promise<ArcResult> => {
			const stream = this._stream;
			this._stream = undefined;
			return stream ? stream.finish(whole) : whole;
		};
		try {
			// One lease for the whole thought: its reply, tool rounds, repairs and checks.
			arc = await this.thinksWith.run(priority, (chat) => {
				started = true;
				this.showThought({ kind: 'start', ...why ? { why } : {} });
				return body(chat, signal);
			}, signal, { precedence: this.setting('precedence'), cancel: cutOff && (() => {
				cutOff();
				this.abortThought();
			}) });
			// Reviewed once the model is let go: a review may ask a model of its own, the one this thought held among them.
			arc = arc && !signal?.aborted ? await this.reviewed(arc, signal) : arc;
			if (signal?.aborted || !arc) {
				ended([]);
				return undefined;
			}
			this._pendingAbout = undefined;
			this.lastArc = arc;
			this._deps.onChoose?.(arc);
			this.lastTacticalTimestamp = this._now;
			this.capturePrevMe();
			// Only what this thought read. Events that came in while the model answered (a gift, a reply) wait for the next one.
			const [read, unread] = partition(this._pendingEvents, (event) => internalsOf(this.memory).absorbed(event));
			this._pendingEvents.splice(0, Infinity, ...unread);
			// What it read and goes on stays in its `events`; what has ended goes.
			this._ongoing.splice(0, Infinity, ...[...this._ongoing, ...read].filter((event) => this.goesOn(event)));
			internalsOf(this.memory).commitSeen();
		}
		catch (err) {
			ended([]);
			if (signal?.aborted) {
				return undefined;
			}
			this.lastTacticalTimestamp = this._now;
			this.capturePrevMe();
			error = err instanceof Error ? err.message : String(err);
			throw err;
		}
		finally {
			this._deps.queue?.endThought(this.id, signal);
			this._takeFailure = undefined;
			this._takenBack = [];
			// An aborted thought leaves for the next what it would have gone on from: its conversation, and its last prompt asked.
			if (signal?.aborted) {
				({ followUp: this._followUp, thread: this._thread, lastPrompt: this._lastPrompt } = before);
			}
			const ended = this._endedMidThought;
			this._endedMidThought = undefined;
			if (ended && !signal?.aborted) {
				this.syncQueue(ended);
			}
			if (this._heard === heard) {
				this._hearMidThought = undefined;
			}
			// A line it took in that it did not read for good (it failed, or ended before the line joined it) wakes the next thought.
			const unread = heard.find((event) => this._pendingEvents.includes(event));
			if (unread && !signal?.aborted) {
				this._deps.queue?.enqueueMajor(this.id, false, unread.kind);
			}
			if (started) {
				this.showThought({ kind: 'end', arc: signal?.aborted ? undefined : arc ?? undefined, error, ...this._skipped ? { skipped: true } : {}, ...this._repairs > 0 ? { repairs: this._repairs } : {} });
				this._skipped = false;
				this._repairs = 0;
				this.memory.thoughtEnded();
			}
		}
		if (signal?.aborted) {
			return undefined;
		}
		const rest = ended(arc);
		if (!Array.isArray(rest)) {
			await rest;
		}
		else if (rest.length > 0 && enact && this.voice.execute) {
			const instead = insteadOf(rest);
			await this.voice.enact(instead ?? rest, undefined, undefined, instead ? Meet.Replace : Meet.Append);
		}
		return arc;
	}

	/**
	 * Hands each finished root step of a reply to the thought's stream as it is written (short of one that never ends,
	 * `ReplyReader.soFar`), those its checks pass; one that
	 * fails is turned down where it stands (the slate's red shake), and the steps before it run on. Only the first turn
	 * that writes steps feeds it: a repair's reply is merged at the end, as any reply is. A reply a feature would send
	 * back (`replyCheck`: a way still blocked) stops feeding it, and its end decides, as without a stream. `fed` holds
	 * the steps handed over, as first handed: they run on whatever comes of the rest.
	 */
	private feeder(reader:ReplyReader, format:ArcFormat, fed:Arc, halted:()=>boolean):(turn:number, text:string)=>void {
		let owner:number | undefined;
		const verdicts:boolean[] = [];
		/** The finished steps last read: a piece that finishes none hands over nothing new. */
		let read:Arc | undefined;
		return (turn, text) => {
			const stream = this._stream;
			if (!stream || halted() || (owner !== undefined && owner !== turn)) {
				return;
			}
			const finished = reader.soFar(text, format);
			if (finished === read) {
				return;
			}
			read = finished;
			const sendsBack = (arc:Arc):boolean => (this._deps.features ?? []).some((feature) => feature.replyCheck(this, arc, format));
			const steps = this.unheld(finished);
			if (steps.length === 0) {
				return;
			}
			owner = turn;
			const good:Arc = [];
			steps.forEach((step, j) => {
				if (verdicts[j] === undefined) {
					const problem = reader.problem([step], good);
					verdicts[j] = !problem;
					if (problem) {
						this.showThought({ kind: 'retry', reason: problem.message });
					}
				}
				if (verdicts[j]) {
					good.push(step);
				}
			});
			if (sendsBack(good)) {
				owner = -1;
				return;
			}
			stream.update(good);
			// The objects first handed over are those that run: a step later read again only has its join updated.
			fed.push(...good.slice(fed.length));
		};
	}

	/** The steps of `arc` before the first that waits for a review ({@link Feature.isReviewed}), a verb in its blocks too. */
	private unheld(arc:Arc):Arc {
		const features = this._deps.features ?? [];
		const isHeld = (step:Step):boolean => {
			let held = false;
			eachStep([step], this.owner.voice.verbs, (inner) => {
				held ||= features.some((feature) => feature.isReviewed(this, inner));
			});
			return held;
		};
		const from = arc.findIndex(isHeld);
		return from < 0 ? arc : arc.slice(0, from);
	}

	/**
	 * `arc` as its review lets it run: from its first held step on ({@link unheld}), each feature in turn turns down parts
	 * of it ({@link Feature.review}), and what it turns down never starts; it is told why, and thinks again on the same
	 * thread while {@link MindSettings.reviewRounds} allows.
	 */
	private async reviewed(arc:Arc, signal:AbortSignal | undefined):Promise<Arc> {
		const from = this.unheld(arc).length;
		if (from === arc.length) {
			return arc;
		}
		const { units, chain } = replyUnits(arc.slice(from), this.owner.voice.verbs);
		let parts:readonly Arc[] = chain.length > 0 ? [...units, chain] : units;
		const notes:NamingText[] = [];
		const bad:Rejected[] = [];
		for (const feature of this._deps.features ?? []) {
			const turned = this.withWhatTheyMake(await feature.review({ mind: this, arc, parts, notes, signal }), parts);
			bad.push(...turned);
			parts = parts.filter((part) => !turned.some((r) => r.steps === part));
		}
		if (bad.length === 0) {
			this._reviewStreak = 0;
			// A reply passed, so what was turned down before is no longer its last reply.
			this.forgetRestingOn({ refused: this.id });
			return arc;
		}
		this._reviewStreak += 1;
		const kept = arc.filter((step) => !bad.some((part) => part.steps.includes(step)));
		// It reads what stood, never the parts turned down, or it writes them back word for word.
		const last = this._thread?.messages.at(-1);
		if (last?.role === 'assistant') {
			last.content = this.shownSteps(kept, this.owner.voice.verbs, this.arcFormat);
		}
		const why = partsText(bad);
		const failed:ArcResult = { status: 'failed', verb: bad[0].steps[0]?.verb ?? '', reason: why };
		// A judge's word wakes it as any major news does, for its rounds in a row: a host that lets only major news wake a mind lets this through too.
		const isWaking = this._reviewStreak <= this.setting('reviewRounds');
		// A why that ends in a part shown as written ends with it, never with a stop a model would copy into it.
		this.dropped({ text: `Part of your last reply was turned down: ${why}${why.endsWith('\n') ? '' : '.'}`, major: isWaking, restsOn: { refused: this.id } }, failed);
		// It answers on the conversation it had, which holds the reply turned down.
		this._followUp ||= isWaking;
		if (!isWaking) {
			this._reviewStreak = 0;
		}
		return kept;
	}

	/** The lines it heard that its thought under way read, each by its speaker: what its reply answers. */
	public getBrief():NamingText | undefined {
		const memory = internalsOf(this.memory);
		const lines = this._pendingEvents.filter((event) => event.turn && memory.absorbed(event)).map((event) => joinTextWithIDs(['', event.turn!.speakerID], ': "', event.turn!.text, '"'));
		return lines.length === 0 ? undefined : namingText(joinTextWithIDs(...lines.flatMap((line, i) => (i === 0 ? [line] : ['\n', line]))));
	}

	/** `turned`, and each other of `parts` that names what a part of `turned` would make, turned down with it. */
	private withWhatTheyMake(turned:readonly Rejected[], parts:readonly Arc[]):readonly Rejected[] {
		const features = this._deps.features ?? [];
		const isNamed = (step:Step, maker:Step):boolean => Object.values(step.args).some((value) => typeof value === 'string' && features.some((feature) => feature.isMaking(maker, value)));
		const [down, standing] = partition(parts, (part) => turned.some((r) => r.steps === part));
		const follow = standing.flatMap((part) => {
			const by = down.find((made) => part.some((step) => made.some((maker) => isNamed(step, maker))));
			return by ? [{ steps: part, reason: turned.find((r) => r.steps === by)!.reason }] : [];
		});
		return follow.length === 0 ? turned : [...turned, ...follow];
	}

	/** Part of its reply did not run: it is told `event`'s text (major, it wakes), and its program ends as `failed` however the rest goes. */
	private dropped(event:Pick<MindEvent, 'text' | 'major' | 'restsOn'>, failed:ArcResult):void {
		this.pushEvent({ kind: 'dropped', ...event, knownBy: this.ownKnowers(), tags: ['fail'] });
		if (this._failed.length === 0) {
			this._failed.push(failed);
		}
		this.lastResult = this._failed[0];
	}

	/** It thinks again after `failed`, as after any failure, though nothing of its reply runs to end. */
	private wakeAfter(failed:ArcResult):void {
		this._deps.queue?.enqueueArcEnd(this.id, arcEndWhy(failed, failed.verb || 'its reply'), FAILED_ARC_SCORE);
	}

	public toJSON():MindJSON {
		return {
			settings: { ...this.settings },
			events: this._pendingEvents.map(eventToJSON),
			ongoing: this._ongoing.filter((e) => this.goesOn(e)).map(eventToJSON),
			lastArc: this.lastArc,
			lastResult: this.lastResult && resultToJSON(this.lastResult),
			lastTacticalTimestamp: Number.isFinite(this.lastTacticalTimestamp) ? this.lastTacticalTimestamp : undefined,
			lastStrategicTimestamp: Number.isFinite(this.lastStrategicTimestamp) ? this.lastStrategicTimestamp : undefined,
			...this.memory.toJSON(),
			thinkAbout: this._pendingAbout,
			thread: this._thread && { messages: structuredClone(this._thread.messages), user: this._thread.user },
			followUp: this._followUp || undefined,
		};
	}

	/** A saved mind, not yet attached to anyone. */
	public static fromJSON<TEntity>(json:MindJSON):Mind<TEntity> {
		const mind = new Mind<TEntity>(json.settings);
		mind.lastArc = isArc(json.lastArc) ? json.lastArc : undefined;
		mind.lastResult = json.lastResult && resultFromJSON(json.lastResult);
		mind.lastTacticalTimestamp = json.lastTacticalTimestamp ?? Number.NEGATIVE_INFINITY;
		mind.lastStrategicTimestamp = json.lastStrategicTimestamp ?? 0;
		mind._pendingEvents.push(...(json.events ?? []).map(eventFromJSON));
		mind._ongoing.push(...(json.ongoing ?? []).map(eventFromJSON));
		mind.memory.load(json);
		mind._pendingAbout = json.thinkAbout;
		mind._thread = isThread(json.thread) ? json.thread : undefined;
		mind._followUp = !!mind._thread && json.followUp === true;
		return mind;
	}

	private tacticalDue(gameTime:number):boolean {
		if (!Number.isFinite(this.lastTacticalTimestamp)) {
			return true;
		}
		if (this.lastResult?.status === 'stopped') {
			return true;
		}
		if (this._pendingEvents.some((e) => e.major)) {
			return true;
		}
		if (this.setting('minThoughtInterval') <= 0) {
			return true;
		}
		return gameTime - this.lastTacticalTimestamp >= this.setting('minThoughtInterval');
	}

	private strategicDue(gameTime:number):boolean {
		if (this.setting('skipStrategic')) {
			return false;
		}
		if (this._pendingEvents.some((e) => e.major)) {
			return true;
		}
		if (this.setting('strategicInterval') <= 0) {
			return false;
		}
		if (!Number.isFinite(this.lastStrategicTimestamp)) {
			return false;
		}
		return gameTime - this.lastStrategicTimestamp >= this.setting('strategicInterval');
	}

	/** One strategic pass: the model revises goals and identity, in the form this mind writes (`arcFormat`). A reply that does not read changes nothing. */
	private async reviseGoals(chat:ModelChat):Promise<void> {
		const format = this.arcFormat;
		const system = stablePrefix(this.voice.id, this.voice.persona.identity, this.owner.activeVerbs(), {
			includeWatches: true,
			canReadOwners: this._deps.canReadOwners?.() ?? false,
			canReadHeard: this._deps.canReadHeard?.() ?? false,
			canReadScreens: this._deps.canReadScreens?.() ?? false,
			omitArc: true,
			systemNote: this.setting('systemNote'),
			style: this.thinksWith.promptStyle,
		});
		const user = `${volatileBlock({
			goals: this.persona.goals,
			pinned: this.memory.pinned(),
			...this.memory.lines('', this._pendingAbout),
			compact: this.compact,
		})}\n\n${reviseGoalsAsk(format, this.persona.maxGoals)}`;
		const ask = (messages:ChatMessage[], reasoning?:boolean):Promise<ChatResponse> => chat({
			thread: this.id,
			messages,
			// Goals in Arc text are free: the reply may be empty, which no reply grammar holds.
			responseFormat: format === ArcFormat.ArcJSON ? { name: 'goals', schema: GOALS_SCHEMA, strict: true } : undefined,
			enableReasoning: reasoning,
			reasoningWrapUpLine: this.setting('reasoningWrapUpLine'),
		});
		const asked:ChatMessage[] = [
			{ role: 'system', content: system },
			{ role: 'user', content: user },
		];
		let res = await ask(asked);
		// The reasoning budget cut its reasoning short: answer from it, without reasoning again.
		if (res.truncated && !res.content && res.reasoning) {
			res = await ask([...asked, { role: 'assistant', content: res.reasoning }, { role: 'user', content: reasoningCutHint(format, 'goals') }], false);
		}
		if (!res.content) {
			return;
		}
		try {
			if (ARC_FORMATS[format].isText) {
				for (const step of arcSteps(parseArcText(res.content, GOAL_VERBS))) {
					this.editPersona(step, this.voice);
				}
				return;
			}
			const raw = extractJson(res.content);
			if (!isRecord(raw) || (!Array.isArray(raw.goals) && raw.identity === undefined)) {
				return;
			}
			if (raw.identity !== undefined) {
				this.voice.persona.applyIdentityPatch(raw.identity, this._now);
			}
			if (Array.isArray(raw.goals)) {
				this.persona.applyGoalList(raw.goals);
			}
		}
		catch {
			return;
		}
	}

	/** The owner's own block, or the laws, and what features add after it. */
	private extraVolatile(parts:PromptPart):string {
		return [this.owner.promptSection?.(this) ?? this.lawsSection(), parts.section].filter(Boolean).join('\n\n');
	}

	/** What every feature puts in this thought's prompt, each part joined across them. */
	private promptParts():PromptPart {
		const parts:PromptPart = {};
		const join = (a:string | undefined, b:string | undefined, by:string):string | undefined => [a, b].filter(Boolean).join(by) || a || b;
		for (const part of (this._deps.features ?? []).map((feature) => feature.promptPart(this))) {
			parts.map = join(parts.map, part?.map, '\n\n');
			parts.feeling = join(parts.feeling, part?.feeling, '\n');
			parts.mentioned = join(parts.mentioned, part?.mentioned, '\n');
			parts.lastResultArticles = join(parts.lastResultArticles, part?.lastResultArticles, '\n');
			parts.offers = join(parts.offers, part?.offers, '\n');
			parts.quests = join(parts.quests, part?.quests, '\n');
			parts.section = join(parts.section, part?.section, '\n\n');
			parts.youSymbol = part?.youSymbol ?? parts.youSymbol;
		}
		return parts;
	}

	/**
	 * The program its own body runs now, for a mind that is no commander (a commander's roster shows its units'), and the
	 * reply that keeps it: `pass()` is free, so it runs beside the program instead of replacing it. So does a reply of only
	 * a line, shown as `say`: a mind that sees its program written out otherwise copies it back and never talks. `beside`:
	 * the other free verbs the block names, those of {@link BESIDE_VERBS} its kit has, so it names none the mind lacks.
	 */
	private ownProgram():{ steps:string; keep:string; say?:string; beside:readonly string[]; instead?:string } | undefined {
		const voice = this.voice;
		const state = voice.programState();
		if (this.owner.promptSection || !state?.running || !voice.activeVerbs().has(PASS_VERB)) {
			return undefined;
		}
		// A marker on each step it is on (each with its channel, of `A while B`), or a `when`'s over the program's it holds.
		const moving = state.marks.filter((mark) => !mark.heldBy);
		const marks = new Map<number, string>();
		for (const mark of moving.length > 0 ? moving : state.marks) {
			const { at } = this.programLines(state.arc, mark.step, voice.verbs);
			const note = mark.heldBy ? `⏸ while ${this.holderText(mark.heldBy)} runs` : `← now, ${this.span(mark.seconds)}${mark.channel ? `, ${mark.channel}` : ''}`;
			if (at >= 0) {
				marks.set(at, marks.has(at) ? `${marks.get(at)}; ${note}` : note);
			}
		}
		const { lines } = this.programLines(state.arc, undefined, voice.verbs);
		const file = { path: 'program.arc', who: '', lines, marks, state: RunState.Running, seconds: state.seconds, unit: this.setting('timeUnit'), endings: [] };
		const active = voice.activeVerbs();
		const instead = active.has(INSTEAD_VERB) && active.has('go_to') ? this.shownSteps([{ verb: INSTEAD_VERB, args: { arc: [{ verb: 'go_to', args: { target: 'PlaceA' } }] } }], voice.verbs, this.arcFormat) : undefined;
		const say = !isFree(active, 'say') ? undefined : this.shownSteps([{ verb: 'say', args: { text: '…' } }], voice.verbs, this.arcFormat);
		const beside = BESIDE_VERBS.filter((verb) => isFree(active, verb));
		return { steps: programFiles([file]), keep: this.shownSteps([{ verb: PASS_VERB, args: {} }], voice.verbs, this.arcFormat), ...say ? { say } : {}, beside, ...instead ? { instead } : {} };
	}

	/** What holds a program's step, in this mind's names: `law flee`, `when isHurt(me)`. */
	public holderText(holder:Holder):string {
		return 'law' in holder ? `law ${mapLawName(holder.law, namesOf(this.persona.names))}` : `when ${this.named(holder.when)}`;
	}

	/**
	 * `arc` as this mind writes it, a line a step, and the line `step` is on (-1: none). The step is found by where it
	 * sits in `arc`'s tree (the very object, at any depth: a loop's body, a branch, a choice), not by its text, so a
	 * step written twice marks the one running.
	 */
	public programLines(arc:Arc, step:Step | undefined, verbs:VerbRegistry):{ lines:string[]; at:number } {
		const format = this.arcFormat;
		const lines = this.shownSteps(arc, verbs, format).split('\n');
		const marked = step && markStep(arc, step);
		return { lines, at: marked ? this.shownSteps(marked, verbs, format).split('\n').findIndex((line) => line.includes(STEP_MARK)) : -1 };
	}

	/** A stored expression in this mind's names. */
	public named(expr:string):string {
		return mapExpr(expr, namesOf(this.persona.names));
	}

	/** A stored arc in this mind's names, as text. */
	public namedArc(arc:Arc):string {
		const verbs = this.owner.verbs.nested();
		return formatArc(mapArc(arc, verbs, namesOf(this.persona.names)), verbs);
	}

	/** Whether this mind's model is told only what its game makes its own: see {@link PromptStyle}. */
	public get compact():boolean {
		return this.thinksWith.promptStyle === 'compact';
	}

	/**
	 * The owner's laws in list order, as this mind's model reads them: sentences, not arcs, so a small model does
	 * not copy them back as its reply. `running`: by law name, who runs it now and at what step (`for Tom: flee(Wolf)`).
	 */
	public lawsSection(running:ReadonlyMap<string, string> = new Map()):string {
		const laws = this.owner.laws;
		if (laws.length === 0) {
			return '';
		}
		const line = (law:Law):string => {
			const who = this.owner.canSetLawsForOthers() && law.who !== 'me' ? ` (for ${this.named(law.who)})` : '';
			const times = law.times === undefined ? '' : `, times=${law.times}`;
			const until = law.until ? `, until ${this.named(law.until)}` : '';
			const name = mapLawName(law.name, namesOf(this.persona.names));
			const group = lawGroup(name);
			const label = group ? `${name.slice(group.length + 1)}, ${group}'s own` : name;
			const now = running.has(law.name) ? `; running ${running.get(law.name)}` : '';
			// A sentence, never `name: arc`: a model copies what reads as Arc text back into its reply, `Tom.` included.
			return `- ${label}${who}: when ${this.named(law.watch)}, it runs ${this.namedArc(law.arc)}${times}${until}${now}`;
		};
		// One of a character's own goes by its whole name: say so, with a real one, only where there is one.
		const owned = laws.map((law) => mapLawName(law.name, namesOf(this.persona.names))).find((name) => lawGroup(name));
		const unlaw = owned ? `unlaw(name) drops one, unlaw(${owned}) ${lawGroup(owned)}'s own` : 'unlaw(name) drops one';
		const intro = this.compact ? 'Laws:' : `Laws (emergencies that already run on their own, first listed first; do not repeat them in your reply; ${unlaw}):`;
		return `${intro}\n${laws.map(line).join('\n')}`;
	}

	/** What its senses show now, as its prompt shows them: a block a sense, under the sense's name. */
	public getSenses():string {
		return sensesBlocks(shownSenses(this.gatherSensed())).join('\n');
	}

	private gatherSensed():{ [key:string]:JsonValue | SenseReading } {
		const body = this.voice.body;
		const sensed:{ [key:string]:JsonValue | SenseReading } = {};
		for (const [name, sense] of Object.entries(this._deps.senses ?? {})) {
			if (!this.senseAllowed(name)) {
				continue;
			}
			try {
				const value = sense(body, this);
				if (value !== undefined) {
					sensed[name] = value;
				}
			}
			catch {
				continue;
			}
		}
		return sensed;
	}

	/** Its prompt's changing part, and what every feature puts in this thought's prompt, asked once what came back stirred it; `chat` is the model the thought holds. */
	private async volatileUser(sensed:{ readonly [key:string]:JsonValue | SenseReading }, chat:ModelChat, extra?:string):Promise<{ user:string; parts:PromptPart }> {
		const senses = shownSenses(sensed);
		const perceptionText = Object.values(senses)
			.map((v) => typeof v === 'string' ? v : JSON.stringify(v))
			.join('\n');
		const changes = this.memory.noteSeen();
		// What is news to its senses brings memories to mind, what it finds changed, and what it heard and what happened to it; its own arc's result does not.
		const happened = this._pendingEvents.filter((e) => e.kind !== 'arc_result').map((e) => this.render(e).text);
		const stimulus = [this.memory.noteNew(sensed), ...changes, ...happened].join('\n');
		const meaning = await this.memory.meanings(stimulus, this._pendingAbout);
		const intrusions = this.memory.intrude(stimulus, this._pendingEvents.flatMap((e) => mergeTags(e.tags, e.who)).concat(this._wokenBy ?? []), meaning.seen, meaning.lens);
		await Promise.all((this._deps.features ?? []).map((feature) => feature.prepare(this, (req) => chat({ thread: this.id, ...req }))));
		const parts = this.promptParts();
		const { recalled, ...lines } = this.memory.lines(perceptionText, this._pendingAbout, meaning.recalled, meaning.lens);
		// Its last result is said once, as Last verb result, not again among the recent lines.
		const last = this.lastResult && resultLine(this.lastResult);
		const lastLine = last && showTextWithIDs(last, (id) => this.nameOf(id)).trim();
		lines.recent = lines.recent.filter((line) => line.trim() !== lastLine);
		const user = [parts.map, extra, volatileBlock({
			feeling: parts.feeling,
			senses,
			intrusions,
			changes,
			lastResult: this.lastResult && { ...this.lastResult, reason: this.lastResult.reason && showNamingText(this.lastResult.reason, (id) => this.nameOf(id)) },
			lastResultArticles: parts.lastResultArticles,
			kept: this.keptLine(),
			goals: this.persona.goals,
			quests: parts.quests,
			pinned: [...this.memory.pinned(), ...this._lawResults.map((line) => ({ text: showTextWithIDs(lawText(line), (id) => this.nameOf(id)) }))],
			recalled,
			watches: this.namedWatches(this.persona.watches),
			pinnedWatches: this.namedWatches(this.persona.pinnedWatches),
			watchesWritable: this.owner.activeVerbs().has('watch'),
			pinnedSightFocus: this.persona.pinnedSightFocus.map((e) => this.named(e)),
			sightFocus: this.persona.sightFocus.map((e) => this.named(e)),
			sightFocusWritable: this.owner.activeVerbs().has('focus'),
			...lines,
			mentioned: parts.mentioned,
			offers: parts.offers,
			thinkAbout: this._pendingAbout,
			program: this.ownProgram(),
			compact: this.compact,
		}), this.extraVolatile(parts), reasoningLine(this.thinksWith.reasoning, this.setting('reasoningInstructions'), this.compact)].filter(Boolean).join('\n\n');
		return { user, parts };
	}

	/**
	 * What its owner keeps with `let`, in its names: `PlaceA.count = 4, PlaceA.owner = PersonA, Mira.mood = "sour"`. A text
	 * that is the id of one its name book names or of a character or thing of its world (a thing kept is kept by its id),
	 * seen now or not, is that one, by its name; any other is quoted.
	 */
	private keptLine():string {
		const kept = Object.entries(this.owner.kept).flatMap(([id, fields]) => Object.entries(fields).map(([field, value]) => [id, field, value] as const));
		const isThing = (text:string):boolean => this.persona.names.peek(text) !== undefined || !!this._deps.isInWorld?.(text);
		const shown = (value:Scalar):string => (typeof value !== 'string' ? String(value) : isThing(value) ? this.nameOf(value) : JSON.stringify(value));
		return kept.map(([id, field, value]) => `${this.nameOf(id)}.${field} = ${shown(value)}`).join(', ');
	}

	private namedWatches(watches:Watches):Watches {
		return mapValues(watches, (expr) => this.named(expr));
	}

	/** How its replies are read with `verbs`: against its voice's world, in its names, checked as its settings say. */
	private reader(verbs:VerbRegistry):ReplyReader {
		return new ReplyReader({
			verbs,
			catalog: () => this.voice.catalog?.(),
			ids: idsOf(this.persona.names),
			minChoices: this.setting('minChoices'),
			maxChoices: this._deps.maxChoices?.(),
			explicitThinkAllowedInside: this.setting('explicitThinkAllowedInside'),
			repairs: this.setting('repairRetries') > 0,
			problem: this._deps.arcProblem,
		});
	}

	/** Steps as the model writes them, in its names. */
	public shownSteps(arc:Arc, verbs:VerbRegistry, format:ArcFormat):string {
		const named = mapArc(arc, verbs, namesOf(this.persona.names));
		return ARC_FORMATS[format].isText ? formatArcBlocks(named, verbs) : arcJSONBlocks(named, verbs);
	}

	private async tactical(chat:ModelChat, rethink = false):Promise<Arc | undefined> {
		const kept:Arc = [];
		try {
			return await this.writeArc(kept, chat, rethink);
		}
		catch (err) {
			// Out of tries with some of it good: what is good runs, and the next thought is told what did not.
			if (kept.length === 0 || !(err instanceof ArcError)) {
				throw err;
			}
			// What did not run, never what was written there: any other refusal is the rest of the reply.
			const parts = err instanceof RejectedParts ? err : new RejectedParts([restOfReply(err)]);
			// What is left may be only its line "I have built a house", the spawn dropped: it thinks again all the same.
			const failed:ArcResult = { status: 'failed', verb: parts.parts.flatMap((part) => part.steps)[0]?.verb ?? '', reason: parts.note };
			this.dropped({ text: `Part of your last reply did not run: ${parts.note}.` }, failed);
			this.wakeAfter(failed);
			return kept;
		}
	}

	/** Asks the model until it has an Arc. `kept` collects the steps of a reply that stand while others go back. */
	private async writeArc(kept:Arc, chat:ModelChat, rethink = false):Promise<Arc | undefined> {
		this._thoughts += 1;
		this._failed = [];
		const every = this.setting('forgetEvery');
		if (every > 0 && this._thoughts % every === 0) {
			this.forgetFaded();
		}
		this._lastNamed = this._named;
		this._named = new Set();
		this._refused.clear();
		const body = this.worldBody();
		this.owner.refreshKit();
		// A repeat after new input (speech, an interruption, a nudge) can be right; without any, the model is stuck.
		const freshInput = this.hasFreshInput();
		const sensed = this.gatherSensed();
		// Talking in circles: characters who hear each other keep answering, so a streak of talk ends in a deed.
		const { user, parts } = await this.volatileUser(sensed, chat, this._talkStreak >= TALK_STREAK
			? `You have only talked or waited the last ${this._talkStreak} times you thought. Stop talking: take the next step toward your goal with a verb that does something. Look up what you lack with a tool instead of asking again.`
			: undefined);
		const verbs = this.owner.activeVerbs();
		const format = this.arcFormat;
		let reply = this.replyFormat(verbs, format);
		// What a thought may look up; under a grammar or a schema the model calls it in its reply, so none are sent as native tools.
		const offered = this.setting('toolRounds') > 0 ? this.toolDefs() : [];
		const tools = reply ? [] : offered;
		const toolNames = offered.map((t) => t.name);
		const reader = this.reader(verbs);
		// What the stream began runs on whatever comes of the rest: it stays in the Arc, and only the rest is judged and goes back.
		const fed:Arc = [];
		/** Steps it began that failed as they ran, while it could still send them back. */
		const failures:StepFailure<TEntity>[] = [];
		const feed = this.feeder(reader, format, fed, () => failures.length > 0);
		const system = stablePrefix(this.voice.id, this.voice.persona.identity, this.owner.promptVerbs?.() ?? verbs, {
			rules: this._deps.rules?.(this),
			includeWatches: this.persona.watchesWritable || watchCount(this.persona.watchList()) > 0,
			watchesWritable: verbs.has('watch'),
			canObserve: toolNames.includes('observe'),
			canReadOwners: this._deps.canReadOwners?.() ?? false,
			canReadHeard: this._deps.canReadHeard?.() ?? false,
			canReadScreens: this._deps.canReadScreens?.() ?? false,
			canSeeMap: toolNames.includes('see_map'),
			// A feature that has `recall` search more than memory says so (`Feature.recallDescription`).
			canRecallKnowledge: toolNames.includes('recall') && (this._deps.features ?? []).some((feature) => feature.recallDescription(this) !== undefined),
			youSymbol: parts.youSymbol ?? DEFAULT_YOU_SYMBOL,
			arcFormat: this.arcFormat,
			verbInstructions: this.setting('verbInstructions'),
			arcExample: this.setting('arcExample'),
			systemNote: this.setting('systemNote'),
			currency: this.setting('currency'),
			minChoices: this.setting('minChoices'),
			maxChoices: this._deps.maxChoices?.(),
			explicitThinkAllowedInside: this.setting('explicitThinkAllowedInside'),
			isCollective: !!this.owner.characters,
			hasUnits: verbs.has('command') && this.owner.getFollowers().length > 0,
			tools: offered,
			hasLookups: toolNames.some((name) => this.mergedTools()[name]?.isLookup !== false),
			style: this.thinksWith.promptStyle,
		});
		// This thought has read its laws' results: from now on they are only remembered.
		this.rememberLaws(this._lawResults);
		this._lawResults = [];
		this.persona.memory.agePins(this.ownKnowers());
		const thread = this._followUp ? this._thread : undefined;
		this._followUp = false;
		this._thread = undefined;
		const followed = thread && this.followUp(thread, system, user, format);
		const continued = Array.isArray(followed);
		const messages:ChatMessage[] = continued ? followed : [
			{ role: 'system', content: system },
			{ role: 'user', content: user },
		];
		// What the conversation shows of its own size, from its generations the server counted: how its text counts in
		// tokens, and the most a thought of it has added to the prompt it began with.
		let conversation = continued ? thread?.ratio : undefined;
		const reach = continued ? thread?.reach : undefined;
		let first:number | undefined;
		let peak = 0;
		// Nothing new since its last thought: on a rethink, the same prompt (elapsed times aside) is not asked again.
		const asked = promptHash(`${system}\n${user}`);
		if (rethink && asked === this._lastPrompt && !this.setting('thinkUnchanged')) {
			this._skipped = true;
			this.lastTacticalTimestamp = this._now;
			return undefined;
		}
		this._lastPrompt = asked;
		if (thread && typeof followed === 'string' && this._deps.followUps?.sumUp?.(this) !== false) {
			// The conversation that no longer fits, asked as it stands, keeps itself as one memory that opens the new prompt.
			// Without one, it starts anew. It opens the prompt rather than standing as an earlier answer, which the next
			// reply would copy in place of an Arc.
			const summary = await this.askText(chat, [...thread.messages, { role: 'user', content: `${followed}\n\n${FOLLOW_UP_SUMMARY_ASK}` }]);
			if (summary) {
				messages[1] = { role: 'user', content: beforeNowLine(summary) + user };
			}
		}
		let toolsLeft = offered.length > 0 ? this.setting('toolRounds') : 0;
		let repairsLeft = this.setting('repairRetries');
		this._takeFailure = (failure) => {
			const root = fed.find((step) => holdsStep([step], failure.step));
			if (!root || repairsLeft <= 0 || this._deps.isFailureRepaired?.(failure) === false) {
				return false;
			}
			failures.push({ ...failure, step: root });
			this._takenBack.push(failure.result);
			// The reply is stopped there: what it would write after a step that failed is written anew anyway.
			asking?.stop.abort(STEP_FAILED);
			return true;
		};
		/** Tool calls answered this thought. */
		let lookups = 0;
		/** Whether a round of lookups was answered since the conversation was last asked what they found. */
		let lookedUp = false;
		/** Where the turns of the lookups not yet kept as facts begin in `messages`. */
		let lookupFrom:number | undefined;
		/** Whether a tool whose answers stay word for word answered this thought (`ToolSpec.isKeptWhole`). */
		let isKeptWhole = false;
		/** The facts its lookups found so far, and the lines it heard as it looked. */
		const facts:string[] = [];
		/** What the tools answered beside their words (a map's picture), for the next turn to carry. */
		const shown:ChatContentPart[] = [];
		const heardWhileLooking:string[] = [];
		/** What the last turn told it of the lines it heard since the one before. */
		let heardNote:string[] = [];
		/** The message of `messages` that ends with the facts line, as it was before. */
		let carrier:{ at:number; plain:ChatMessage['content'] } | undefined;
		/**
		 * Asks the conversation as it stands what its lookups found, and goes on from its prompt with that line at its end
		 * instead of their turns. A failed ask leaves the conversation as it was.
		 */
		const keepLookups = async ():Promise<void> => {
			lookedUp = false;
			if (lookupFrom === undefined || isKeptWhole || this._deps.areLookupsKept?.({ mind: this, lookups }) === false) {
				return;
			}
			const last = messages[messages.length - 1];
			const asked:ChatMessage[] = last.role === 'user'
				? [...messages.slice(0, -1), { ...last, content: withText(last.content, LOOKUP_FACTS_ASK) }]
				: [...messages, { role: 'user', content: LOOKUP_FACTS_ASK.trim() }];
			const found = await this.askText(chat, asked);
			if (!found) {
				return;
			}
			facts.push(found);
			heardWhileLooking.push(...heardNote);
			if (carrier) {
				messages[carrier.at] = { ...messages[carrier.at], content: carrier.plain };
			}
			messages.length = lookupFrom;
			const at = lookupFrom - 1;
			carrier = { at, plain: messages[at].content };
			messages[at] = { ...messages[at], content: withText(carrier.plain, lookupFactsLine(facts) + heardWhileLooking.map((line) => `\n${line}`).join('')) };
			lookupFrom = undefined;
		};
		// What it was told stands needs no second go.
		const keep = (steps:Arc):void => {
			kept.push(...stepsBeyond(kept, steps));
		};
		/**
		 * Runs `calls` in turn and spends their round: a whole one, or half for one of only lookups this thought already made,
		 * told so, which a small model may make again and again. Their answers, and whether that round was the last.
		 */
		const lookUpAll = async (calls:readonly { name:string; args:string }[]):Promise<{ answers:string[]; last:boolean }> => {
			keep(fed);
			const ran = this._toolRuns;
			const answers:string[] = [];
			lookups += calls.length;
			lookedUp = true;
			lookupFrom ??= messages.length;
			isKeptWhole ||= calls.some((call) => this.mergedTools()[call.name]?.isKeptWhole);
			for (const call of calls) {
				answers.push(await this.lookUp(call.name, call.args, body, chat, shown));
			}
			toolsLeft -= this._toolRuns > ran ? 1 : 0.5;
			return { answers, last: toolsLeft <= 0 };
		};
		let sentBack = false;
		/** Shows the model only what stands, and says in words what became of the rest. Throws when it has no tries left. */
		const sendBack = (failed:Rejected[], reply:string):void => {
			if (repairsLeft <= 0) {
				throw new RejectedParts(failed);
			}
			repairsLeft -= 1;
			this._repairs += 1;
			sentBack = true;
			const lines = failed.map((part) => ({ label: partLabel(part), reason: part.reason, line: ARC_FORMATS[format].isText ? failedPart(reply, part.at) : '' }));
			retry(partsText(failed), this.shownSteps(kept, verbs, format), partRepairHint(lines, verbs, format, fed.length > 0));
		};
		let warnedRepeat = freshInput;
		let checksLeft = Math.max(1, this.setting('repairRetries'));
		let lastErr:Error | undefined;
		/** Sends `err` back to be written again; throws it when no repairs are left. */
		const repair = (err:Error, res:Pick<ChatResponse, 'content' | 'toolCalls'> = { toolCalls: [] }):void => {
			lastErr = err;
			if (repairsLeft <= 0) {
				throw err;
			}
			repairsLeft -= 1;
			this._repairs += 1;
			// The bad reply itself is left out: a small model shown its own broken reply writes it again, word for word.
			const called = res.toolCalls.map((call) => call.name);
			const line = ARC_FORMATS[format].isText ? faultLine(res.content, err instanceof ArcError ? err.at : undefined) : '';
			const hint = arcRepairHint(err.message, format, toolsLeft > 0 ? toolNames.filter((name) => !this._refused.has(name)) : [], this.owner.activeVerbs(), line, this.owner.voice.embodied);
			retry(err.message, called.length > 0 ? `(tool call: ${called.join(', ')})` : undefined, hint);
		};
		/** Whether the next turn answers a step that failed as it ran: it thinks as `failedStepReasoningBudget` says. */
		let answersFailure = false;
		/**
		 * Sends back the first of its reply's steps that failed as they ran: its turn shows the reply up to that step, the
		 * steps before it stand, and that step and all after it are gone from what the stream began, written anew, so
		 * nothing runs that its turn does not show.
		 */
		const sendFailuresBack = ():void => {
			const failed = failures.splice(0);
			const at = Math.min(...failed.map((failure) => fed.indexOf(failure.step)));
			const { step, result } = failed.find((failure) => fed.indexOf(failure.step) === at)!;
			// What its `&&` chain made, taken back with it, stands no more: those steps go too.
			let from = at;
			while (result.isChainTakenBack && from > 0 && (fed[from - 1]!.then ?? 'if_ok') === 'if_ok') {
				from -= 1;
			}
			const shown = this.shownSteps(fed.slice(0, at + 1), verbs, format);
			fed.splice(from);
			kept.splice(0, kept.length, ...fed);
			repairsLeft -= 1;
			this._repairs += 1;
			const reason = result.reason ? showNamingText(result.reason, (id) => this.nameOf(id)) : 'failed';
			answersFailure = true;
			retry(`${step.verb}: ${reason}`, shown, failedStepHint(step.verb, reason, from > 0, format, from < at));
		};
		const heard = this._heard;
		/**
		 * One more turn: its own turn so far (`said`, any tool answers after it), then one message with `hint`, the lines it
		 * heard since its last turn, `then`, and the maps its tools painted.
		 */
		const goOn = (said:ChatMessage[], hint:string, then = ''):void => {
			const memory = internalsOf(this.memory);
			const lines = heard.filter((event) => !memory.absorbed(event));
			memory.absorb(lines);
			// A repeat after what it heard can be right.
			warnedRepeat ||= lines.length > 0;
			const heardLine = lines.length > 0 ? heardMidThoughtHint(lines.map((event) => this.render(event).text)) : '';
			heardNote = heardLine ? [heardLine] : [];
			const text = [hint, heardLine, then].filter(Boolean).join('\n');
			const maps = shown.splice(0);
			const content = maps.length > 0 ? [...text ? [{ type: 'text' as const, text }] : [], ...maps] : text;
			messages.push(...said, ...content ? [{ role: 'user' as const, content }] : []);
		};
		/** One more turn on `content`, the reply as written: `hint` says what to do with it. */
		const retry = (reason:string | undefined, content:string | undefined, hint:string, then?:string):void => {
			if (reason) {
				this.showThought({ kind: 'retry', reason });
			}
			goOn([{ role: 'assistant', content }], hint, then);
		};
		// A thought that never got to its Arc is asked for it once, whatever repairs are left; one cut short, in the turn
		// right after it.
		let askedForArc = false;
		let cutShort = false;
		let heardLeft = this.setting('maxInterruptionsPerThought');
		/** The request under way: the reply it has written so far, and what stops it. */
		let asking:{ stop:AbortController; streamed:{ text:string; reasoning:string } } | undefined;
		// A line it hears while no reply has begun the Arc joins its next turn; a reply under way stops for it.
		this._hearMidThought = (event) => {
			if (heardLeft <= 0 || asking?.streamed.text.trim()) {
				return false;
			}
			heardLeft -= 1;
			heard.push(event);
			asking?.stop.abort();
			return true;
		};
		// Rounds of repeats cost half, so as many again; then the repeat warning, those asks, and the checks of what a reply
		// would do (`replyCheck`).
		const budget = 2 * toolsLeft + this.setting('repairRetries') + 1 + 3 + checksLeft + heardLeft;
		// How many tools were refused when the reply schema was last made.
		let refused = 0;
		// Tokens the conversation holds after the last reply, when the server counted them.
		let known:number | undefined;
		for (let turn = 0; turn < budget; turn++) {
			if (lookedUp) {
				await keepLookups();
			}
			// A tool refused for a repeat is offered no more this thought: neither sent nor in the reply schema.
			const live = tools.filter((tool) => !this._refused.has(tool.name));
			if (reply && this._refused.size > refused) {
				refused = this._refused.size;
				reply = this.replyFormat(verbs, format);
			}
			// Spent, they are not offered at all: a model offered tools it may not call writes its calls as text.
			const allowTools = toolsLeft > 0 && live.length > 0;
			const stop = new AbortController();
			const streamed = { text: '', reasoning: '' };
			asking = { stop, streamed };
			// This turn answers from reasoning cut short; a later one, after a tool's answer, thinks again.
			const answersCut = cutShort;
			cutShort = false;
			const repairing = repairsLeft < this.setting('repairRetries');
			const failedTurn = answersFailure;
			answersFailure = false;
			const repairBudget = this.setting(failedTurn ? 'failedStepReasoningBudget' : 'repairReasoningBudget');
			let res:ChatResponse;
			try {
				res = await chat({
					thread: this.id,
					messages,
					tools: allowTools ? live : undefined,
					toolChoice: allowTools ? 'auto' : undefined,
					...reply,
					enableReasoning: (repairing && repairBudget <= 0) || askedForArc || answersCut ? false : failedTurn || this.thinksWith.reasoning,
					reasoningBudget: repairing && repairBudget > 0 ? repairBudget : undefined,
					reasoningWrapUpLine: this.setting('reasoningWrapUpLine'),
					signal: stop.signal,
					onDelta: this.replyWatch(verbs, stop, streamed, (text) => feed(turn, text)),
				});
			}
			catch (err) {
				const reason:unknown = stop.signal.reason;
				if (reason === STEP_FAILED) {
					sendFailuresBack();
					continue;
				}
				if (!(reason instanceof ArcError)) {
					if (!stop.signal.aborted) {
						throw err;
					}
					// Stopped for a line it heard: what it reasoned so far is its turn, and it thinks on with the line.
					retry(undefined, streamed.reasoning || undefined, '', thinkOnHint(format));
					continue;
				}
				// Cut off for going wrong: it is told why, like any other bad reply.
				// The root steps it had finished before it broke down are as good as any others. A chain may have gone on into
				// what broke, so it is written again.
				const finished = this.setting('repairPerStep') ? finishedSteps(streamed.text) : undefined;
				keep(fed);
				const judged = finished ? reader.judge(finished, kept) : { good: [], bad: [] };
				const stands = judged.good.filter((step) => isFree(verbs, step.verb));
				if (stands.length + kept.length > 0) {
					lastErr = reason;
					kept.push(...stands);
					sendBack([...judged.bad, restOfReply(reason)], streamed.text);
				}
				else {
					repair(reason);
				}
				continue;
			}
			finally {
				asking = undefined;
			}
			known = res.promptTokens === undefined ? undefined : res.promptTokens + this.replyTokens(res);
			if (res.promptTokens !== undefined) {
				first ??= res.promptTokens;
				peak = Math.max(peak, res.promptTokens + (res.outputTokens ?? 0));
				conversation = TokenRatio.counted({ messages, tools: allowTools ? live : undefined }, res.promptTokens) ?? conversation;
			}
			// Whole, for a server that does not stream: one hand-off, then the end.
			if (res.content) {
				feed(turn, res.content);
			}
			if (this._deps.thoughtWatch?.()) {
				this.showThought({ kind: 'reply', reasoning: res.reasoning ?? '', arc: arcSoFar(res.content ?? '', verbs) ?? '' });
			}
			// The reasoning budget cut its reasoning short: answer from it, without reasoning again.
			// Free: the thought was not wrong, only long, so it costs no repair. An answer cut short itself is a repair.
			if (res.truncated && !res.content && res.reasoning && !answersCut) {
				retry(undefined, res.reasoning, reasoningCutHint(format));
				cutShort = true;
				continue;
			}
			if (res.truncated) {
				repair(new ArcError('reply was cut off at the token limit; answer shorter'));
				continue;
			}
			if (res.toolCalls.length > 0 && allowTools) {
				const { answers, last } = await lookUpAll(res.toolCalls.map((call) => ({ name: call.name, args: call.arguments })));
				const told = answers.map((content, i) => ({ role: 'tool' as const, content, toolCallID: res.toolCalls[i].id }));
				goOn([{ role: 'assistant', content: res.content, toolCalls: res.toolCalls }, ...told], last ? NO_LOOKUPS_LEFT : '');
				continue;
			}
			// A tool written where the Arc goes, or in a thought that never got to the Arc, is the call the model meant: run
			// it, or drop it from an Arc beside it.
			const fromReasoning = !res.content && res.reasoning ? writtenToolCalls(res.reasoning, toolFirstArgs(tools)) : undefined;
			const written = format === ArcFormat.Unconstrained && res.content ? writtenToolCalls(res.content, toolFirstArgs(tools)) : fromReasoning;
			if (written && written.calls.length > 0 && (!written.rest || fromReasoning)) {
				if (!allowTools) {
					repair(new ArcError(`no lookups left: write the Arc without ${uniq(written.calls.map((call) => call.name)).join(', ')}`), res);
					continue;
				}
				const { answers, last } = await lookUpAll(written.calls.map((call) => ({ name: call.name, args: JSON.stringify(call.args) })));
				retry(undefined, res.content, writtenToolsHint(answers.map((answer, i) => toolAnswer(written.calls[i].name, answer)), format, last));
				continue;
			}
			// A tool called by the reply itself: look it up and answer with what it says. A tool this mind lacks, or one past the cap, is a repair.
			const called = !res.content ? undefined : format === ArcFormat.ArcJSON ? jsonToolCall(res.content) : format === ArcFormat.ArcText ? textToolCall(res.content, toolFirstArgs(offered)) : undefined;
			if (called) {
				if (!toolNames.includes(called.name) || toolsLeft <= 0) {
					repair(new ArcError(toolNames.includes(called.name) ? `no lookups left: ${called.name} was your last` : `${called.name} is not a tool you have`), res);
					continue;
				}
				const { answers, last } = await lookUpAll([{ name: called.name, args: JSON.stringify(called.args) }]);
				retry(undefined, res.content, toolResultHint(called.name, answers[0], last, this.compact));
				continue;
			}
			const content = (res.content && written?.rest) || res.content;
			if (res.toolCalls.length > 0) {
				repair(new ArcError('model called a tool when it must emit an Arc'), res);
				continue;
			}
			if (content) {
				let arc:Arc;
				keep(fed);
				// What stood before this reply: a reply sent back whole (a repeat, a way blocked) is written again in full, so
				// none of its steps stand, or the next reply's would be joined after them (after a `follow` that never ends).
				const stood = kept.length;
				try {
					if (this.setting('repairPerStep') || kept.length > 0) {
						const { good, bad } = reader.judge(content, kept);
						if (bad.length > 0 && good.length + kept.length === 0) {
							throw new ArcError(bad[0].reason);
						}
						if (bad.length > 0) {
							kept.push(...good);
							sendBack(bad, content);
							continue;
						}
						// "Leave them out" adds nothing.
						kept.push(...good.filter((step) => !sentBack || step.verb !== 'wait' || Object.keys(step.args).length > 0));
						arc = [...kept];
					}
					else {
						arc = reader.read(content);
					}
				}
				catch (err) {
					// The world moved under the reply: a repair turn would show the model the old world again. Or out of repairs.
					if (err instanceof BlockedArcError || err instanceof RejectedParts) {
						throw err;
					}
					const why = err instanceof Error ? err : new ArcError(String(err));
					if (kept.length > 0) {
						lastErr = why;
						sendBack([restOfReply(why)], content);
					}
					else {
						repair(why, res);
					}
					continue;
				}
				// What remains of the program under way (a commander's: of its units'), restated, changes nothing, as its prompt promises: no repeat.
				if (!warnedRepeat && !this.owner.mayRepeat && this.isRepeat(content) && !this.supervising(arc) && !this.owner.runs(arc)) {
					warnedRepeat = true;
					this._emitStreak += 1;
					kept.splice(stood);
					retry('the same Arc as last time', content, repeatOutputHint(this._emitStreak, format));
					continue;
				}
				const check = (this._deps.features ?? []).map((feature) => feature.replyCheck(this, arc, format)).find(Boolean);
				if (check) {
					kept.splice(stood);
					lastErr = new BlockedArcError(check.reason);
					if (checksLeft <= 0) {
						throw lastErr;
					}
					checksLeft -= 1;
					retry(check.reason, content, check.hint);
					continue;
				}
				// A step it began that failed, at once or while it still wrote, goes back: what stands runs on, the rest is written anew.
				// Whole, its program knows what follows each step: whether an `||` takes over from one that failed.
				if (this._stream && repairsLeft > 0) {
					void this._stream.finish(this.unheld(arc));
					// The world must move on for that, a host that holds still while a model is asked too.
					await this.thinksWith.idleWhile(this._stream.settled());
				}
				if (failures.length > 0) {
					sendFailuresBack();
					continue;
				}
				this.acceptEmit(content);
				this._thread = { messages: [...messages, { role: 'assistant', content }], user, tokens: known, ratio: conversation, reach: first === undefined ? reach : Math.max(reach ?? 0, peak - first) };
				// A reply that stands ends the failed thought it answers, whenever its arc ends.
				if (this.lastResult?.verb === 'think') {
					this.lastResult = undefined;
				}
				this._talkStreak = !this.supervising(arc) && arcSteps(arc).every((step) => TALK_VERBS.has(step.verb)) ? this._talkStreak + 1 : 0;
				return arc;
			}
			const none = new ArcError('model returned no arc');
			if (askedForArc) {
				repair(none, res);
				continue;
			}
			askedForArc = true;
			lastErr = none;
			retry(none.message, undefined, 'Emit the Arc now.');
		}
		throw lastErr ?? new ArcError('failed to obtain Arc');
	}

	/**
	 * `thread` gone on with a turn saying how its program ended and every part of `user`, this thought's prompt, that
	 * differs from the one it began from or holds news that wakes it. None when its system prompt changed since, or when the conversation, the turn
	 * and the reply to come would not fit the model's context. The conversation's size is the server's count after its last
	 * generation when it gave one, else an estimate; the turn is counted by the conversation's own ratio of characters to
	 * tokens (the model's, before any generation was counted); and the reply to come is as much as a thought of it has
	 * added to its prompt so far, else room for a thought on a repair and an Arc. When only the size is against it, the
	 * first line of the turn instead (`followUpHead`), so the thought can sum the conversation up first (`withFollowUps`' `sumUp`).
	 */
	private followUp(thread:Thread, system:string, user:string, format:ArcFormat):ChatMessage[] | string | undefined {
		if (thread.messages[0]?.content !== system) {
			return undefined;
		}
		const before = new Set(thread.user.split(/\n\n+/));
		const blocks = user.split(/\n\n+/);
		const last = blocks.find((block) => block.startsWith(LAST_RESULT_HEAD));
		// News told again in the same words (a judge repeats a fix) leaves its part of the prompt as it was. It is still news.
		const news = this._pendingEvents.filter((event) => event.major).map((event) => this.render(event).text.trim()).filter(Boolean);
		const changed = blocks.filter((block) => block !== last && (!before.has(block) || news.some((text) => block.includes(text))));
		const turn:ChatMessage = { role: 'user', content: followUpTurn(last, this.lastResult?.status === 'ok', changed, format) };
		const messages:ChatMessage[] = [...thread.messages, turn];
		const { contextTokens, tokens } = this.thinksWith;
		const counts = thread.ratio ?? tokens;
		const reply = thread.reach ?? Math.max(this.setting('repairReasoningBudget'), this.setting('failedStepReasoningBudget')) + ARC_ROOM;
		const size = (thread.tokens ?? counts.of(thread.messages)) + counts.of([turn]) + reply;
		return contextTokens === undefined || size <= contextTokens ? messages : followUpHead(last, this.lastResult?.status === 'ok');
	}

	/** The `text` of the reply to `messages`, asked without thought in {@link LOOKUP_FACTS_FORMAT}; none when it fails or is empty. */
	private async askText(chat:ModelChat, messages:ChatMessage[]):Promise<string | undefined> {
		try {
			const res = await chat({ thread: this.id, messages, responseFormat: LOOKUP_FACTS_FORMAT, enableReasoning: false });
			const text = (JSON.parse(res.content ?? '') as { text?:unknown } | null)?.text;
			return typeof text === 'string' && text.trim() ? text.trim() : undefined;
		}
		catch {
			return undefined;
		}
	}

	/** Tokens `res`'s answer adds to the conversation: what the server counted, less a thought the conversation does not keep. */
	private replyTokens(res:ChatResponse):number {
		const { tokens } = this.thinksWith;
		return res.outputTokens !== undefined && !res.reasoning ? res.outputTokens : tokens.of(res.content ?? '');
	}

	/**
	 * Tells this mind's watcher, if any, how its thought goes, in the name of whoever it began for: a commander may die mid-
	 * thought, and every event of one thought must reach the one watching it, its end above all.
	 */
	private showThought(event:ThoughtEventFor):void {
		this._deps.thoughtWatch?.()?.({ ...event, who: this._thinkingAs } as ThoughtEvent);
	}

	/**
	 * Follows the reply to one request as its pieces come in: tells this mind's watcher, if any, how it is going, and
	 * ends the request through `stop` the moment the reply can no longer become an Arc. `written` gathers its reasoning and its text.
	 */
	private replyWatch(verbs:VerbRegistry, stop:AbortController, written:{ text:string; reasoning:string }, feed:(text:string)=>void):(delta:ChatDelta)=>void {
		const breakdown = replyBreakdown(verbs);
		let arc = '';
		/** When the watcher was last told, on the wall clock: the reply as it is written is read again for it at most so often. */
		let shownAt = -Infinity;
		return ({ content, reasoning }) => {
			written.text += content ?? '';
			written.reasoning += reasoning ?? '';
			const why = content ? breakdown(content) : undefined;
			if (why) {
				stop.abort(new ArcError(why));
				return;
			}
			if (content) {
				feed(written.text);
			}
			const now = performance.now();
			if (this._deps.thoughtWatch?.() && now - shownAt >= REPLY_SHOWN_EVERY_MS) {
				shownAt = now;
				arc = arcSoFar(written.text, verbs) ?? arc;
				this.showThought({ kind: 'reply', reasoning: written.reasoning, arc });
			}
		};
	}

	/** What holds a reply in `format`: the reply grammar, or the reply schema; none for {@link ArcFormat.Unconstrained}, and the reply is read as written. */
	private replyFormat(verbs:VerbRegistry, format:ArcFormat):Pick<ChatRequest, 'responseFormat' | 'grammar'> | undefined {
		const appends = this.setting('offerAppendedCommands') ? verbs.nested() : verbs.nested().withoutArg('command', 'append');
		// Only a runner that sets others' identities is offered set_identity(who): its own verbs say so.
		const catalog = verbs.get('set_identity')?.args.who ? appends : appends.withoutArg('set_identity', 'who');
		const choices = { min: this.setting('minChoices'), max: this._deps.maxChoices?.() };
		if (format === ArcFormat.ArcText) {
			return { grammar: replyGrammar(catalog, this.replyTools(), this.setting('explicitThinkAllowedInside'), choices) };
		}
		return format === ArcFormat.ArcJSON ? { responseFormat: { name: 'reply', schema: replySchema(catalog, this.replyTools(), this.setting('explicitThinkAllowedInside'), choices), strict: true } } : undefined;
	}

	/** Waiting while the units it leads work: supervising, neither talking in circles nor stuck. */
	private supervising(arc:Arc):boolean {
		return arcSteps(arc).every((step) => step.verb === 'wait') && (this.owner.working?.() ?? false);
	}

	private isRepeat(text:string):boolean {
		const t = text.trim();
		return t !== '' && t === this._lastEmit;
	}

	private acceptEmit(text:string):void {
		if (this.isRepeat(text)) {
			return;
		}
		this._lastEmit = text.trim();
		this._emitStreak = this._lastEmit ? 1 : 0;
	}

	/** Anything since the last accepted thought besides this mind's own arc result. */
	private hasFreshInput():boolean {
		return this._pendingAbout !== undefined || this._pendingEvents.some((e) => e.kind !== 'arc_result');
	}

	private toolDefs():ToolDef[] {
		const tools = this.mergedTools();
		const verbs = this.owner.activeVerbs();
		const catalog = [...verbs.nested().list().map((spec) => spec.name), ...Object.keys(tools)];
		const allowed = new Set([...verbs.list().map((spec) => spec.name), ...Object.keys(tools)]);
		const out:ToolDef[] = [];
		for (const [name, spec] of Object.entries(tools)) {
			out.push({
				name,
				description: docsFor(typeof spec.description === 'string' ? spec.description : spec.description(this), name, allowed, catalog),
				parameters: this.parametersOf(spec),
			});
		}
		return out;
	}

	/**
	 * The parameters of each tool this mind is offered now, none without tool rounds and none refused this thought: what
	 * `replySchema` lets a reply call.
	 */
	private replyTools():{ [name:string]:JsonSchema } {
		const tools = this.setting('toolRounds') > 0 ? this.mergedTools() : {};
		return Object.fromEntries(Object.entries(tools).filter(([name]) => !this._refused.has(name)).map(([name, spec]) => [name, this.parametersOf(spec)]));
	}

	private parametersOf({ parameters }:ToolSpec<TEntity>):JsonSchema {
		return typeof parameters === 'function' ? parameters(this) : parameters;
	}

	/** Whether this mind may call tool `name` now: it is offered, its kit has it, and it has tool rounds. */
	public canCallTool(name:string):boolean {
		return this.setting('toolRounds') > 0 && Object.hasOwn(this.mergedTools(), name);
	}

	/** Every tool this mind may call now: its director's (`withTools`) it can use (`offered`), less what its kit leaves out. */
	private mergedTools():{ [tool:string]:ToolSpec<TEntity> } {
		return this.filterTools(Object.fromEntries(Object.entries(this._deps.tools ?? {}).filter(([, spec]) => spec.offered?.(this) ?? true)));
	}

	/** What `observe` with `args` (`expr`) answers: the watch expression's value in `catalog`, by default the world as its voice sees it now. */
	public observe(args:unknown, catalog = this.voice.catalog?.()):string | { error:string } {
		const row = isRecord(args) ? args : {};
		const expr = typeof row.expr === 'string' ? row.expr : '';
		if (!expr) {
			return { error: 'observe needs expr' };
		}
		if (!catalog) {
			return { error: 'no catalog' };
		}
		return observeExpr(expr, catalog, evaluate);
	}

	/**
	 * A tool's answer as text. A repeat did not help, so it is refused: any call within this thought, which also disables
	 * its tool for the rest of the thought (`_refused`), and a lookup within the last few. Other tools (see_map, observe)
	 * may answer differently once the character has moved. What it shows beside its words ({@link ShownAnswer}) goes to `shown`.
	 */
	private async lookUp(name:string, rawArgs:string, body:TEntity | undefined, chat:ModelChat, shown:ChatContentPart[]):Promise<string> {
		const key = `${name} ${rawArgs.replace(/\s+/g, '')}`;
		const window = name === 'recall' ? LOOKUP_REPEAT : 0;
		const last = this._calledOn.get(key) ?? -Infinity;
		if (last === this._thoughts || this._refused.has(name)) {
			this._refused.add(name);
			return refusedCall(name, rawArgs, last === this._thoughts, this.owner.activeVerbs().has('say'));
		}
		this._calledOn.set(key, this._thoughts);
		if (this._thoughts - last <= window) {
			return JSON.stringify({ error: 'Duplicate call. You made it lately. Change the query, call another tool, or emit the arc.' });
		}
		this.showThought({ kind: 'tool', tool: name, args: rawArgs });
		this._toolRuns += 1;
		const result = await this.runTool(name, rawArgs, body, chat);
		const answer = result instanceof ShownAnswer ? result.answer : result;
		if (result instanceof ShownAnswer) {
			shown.push(...result.content);
		}
		return typeof answer === 'string' ? answer : JSON.stringify(answer);
	}

	private async runTool(name:string, rawArgs:string, body:TEntity | undefined, chat:ModelChat):Promise<unknown> {
		if (body === undefined) {
			return { error: 'nothing of yours is in this scene to look from' };
		}
		const spec = this.mergedTools()[name];
		if (!spec) {
			return { error: `unknown tool '${name}'` };
		}
		let args:unknown = {};
		if (rawArgs.trim()) {
			try {
				args = JSON.parse(rawArgs);
			}
			catch {
				return { error: `tool '${name}' arguments were not valid JSON` };
			}
		}
		try {
			return await spec.handler(body, args, this, chat);
		}
		catch (err) {
			return { error: err instanceof Error ? err.message : String(err) };
		}
	}

	/** What the next thought is about, its first {@link THINK_ABOUT_CAP} characters. */
	private runThink(step:Step):ArcResult {
		const about = String(step.args.about ?? '').replace(/\s+/g, ' ').trim().slice(0, THINK_ABOUT_CAP).trim();
		this._pendingAbout = about.length > 0 ? about : undefined;
		return { status: 'ok', verb: 'think' };
	}

	/**
	 * watch(name, expr) adds or replaces an extra watch, never under a name watches read already (a dial's); unwatch(name)
	 * drops one. Pins fail closed.
	 */
	private runWatch(step:Step):ArcResult {
		const name = String(step.args.name ?? '');
		if (hasWatch(this.persona.pinnedWatches, name)) {
			return { status: 'failed', verb: step.verb, reason: `${name} is a required watch` };
		}
		if (step.verb === 'watch' && this.voice.catalog?.()?.names.has(name)) {
			return { status: 'failed', verb: step.verb, reason: `${name} is a name watches read already: call it something else` };
		}
		const expr = String(step.args.expr ?? '');
		const ok = step.verb === 'unwatch'
			? this.persona.removeWatch(name)
			: this.persona.editWatch(name, expr) || this.persona.addWatch(name, expr);
		if (ok) {
			this._deps.queue?.setWatches(this.id, this.persona.watchList());
		}
		return { status: ok ? 'ok' : 'failed', verb: step.verb, reason: ok ? undefined : `no watch ${name}` };
	}

	/** focus(expr) puts an extra sightFocus first; unfocus(expr) drops one. Pins fail closed. */
	private runFocus(step:Step):ArcResult {
		const expr = String(step.args.expr ?? '').trim();
		if (this.persona.pinnedSightFocus.includes(expr)) {
			return { status: 'failed', verb: step.verb, reason: 'that sightFocus is required' };
		}
		const rest = this.persona.sightFocus.filter((e) => e !== expr);
		const ok = step.verb === 'focus' ? expr.length > 0 : rest.length < this.persona.sightFocus.length;
		this.persona.sightFocus = step.verb === 'focus' ? asFocusList([expr, ...rest], this.persona.maxSightFocus) : rest;
		return { status: ok ? 'ok' : 'failed', verb: step.verb, reason: ok ? undefined : 'no such sightFocus' };
	}

	private syncQueue(result:ArcResult):void {
		if (!this._deps.queue) {
			return;
		}
		this._deps.queue.noteResult(this.id);
		// Orders given are work under way: its watches say when that needs another thought.
		const ordered = result.status === 'ok' && this.lastArc && arcSteps(this.lastArc).some((step) => step.verb === 'command');
		if (result.status === 'stopped' || !this.lastArc || ordered) {
			return;
		}
		// What ran says how much there is to look back on: little, and it idles until its next rethink.
		const ran = this.voice.ranImpact();
		if (result.status === 'failed' || ran > 1 - this.setting('retrospectThreshold')) {
			this._deps.queue.enqueueArcEnd(this.id, arcEndWhy(result), result.status === 'failed' ? Math.max(FAILED_ARC_SCORE, ran) : ran);
		}
	}

	/** `goal` is reached: it stops being a goal, and whoever listens hears. */
	public finishGoal(goal:PersonaGoal):void {
		this.persona.finishGoal(goal, this._now, this.ownKnowers(), this.thinkThread());
		(this._deps.features ?? []).forEach((feature) => feature.goalReached(this, goal));
	}

	/**
	 * This mind's own word that a goal is done: `text`, or with none its first. One with an `until` ends by that alone, so
	 * a model cannot talk itself past what its game asks.
	 */
	private finishByWord(text:string | undefined, mark:string):ArcResult {
		const goal = this.goalsMarked(mark, text).find((g) => text || !g.until);
		if (!goal) {
			return { status: 'failed', verb: 'finish_goal', reason: text ? `no goal reads "${text}"` : 'no goal to finish' };
		}
		if (goal.until) {
			return { status: 'failed', verb: 'finish_goal', reason: 'not yet: that goal ends by itself once it is done' };
		}
		this.finishGoal(goal);
		return { status: 'ok', verb: 'finish_goal' };
	}

	/** The goals that carry `mark`, or only the one reading `text` when it is named. */
	private goalsMarked(mark:string, text:string | undefined):PersonaGoal[] {
		return this.persona.goals.filter((g) => (text ? sameWords(g.text, mark + text) : g.text.startsWith(mark)));
	}

	/** `set_goal`, `drop_goal`, `finish_goal` or `set_identity` (who `by` is) as `by` runs it, which is how the model edits who this mind is. Undefined for any other step. */
	private editPersona(step:Step, by:ArcRunner<TEntity>):ArcResult | undefined {
		// A goal another of its characters sets is marked as theirs, and only they finish or drop it by name.
		const mark = by === this.voice ? '' : `[${by.id}] `;
		if (step.verb === 'set_goal') {
			const goal = String(step.args.goal ?? '');
			const priority = typeof step.args.priority === 'number' ? step.args.priority : 0;
			const text = mark + goal;
			// The same goal again only changes its priority.
			const same = this.persona.goals.find((g) => sameWords(g.text, text));
			this.persona.goals = this.persona.goals.filter((g) => g !== same);
			this.persona.goals.push({ ...same, text, priority });
			this.persona.trimGoals();
			return { status: 'ok', verb: 'set_goal' };
		}
		if (step.verb === 'finish_goal') {
			return this.finishByWord(typeof step.args.goal === 'string' ? step.args.goal : undefined, mark);
		}
		if (step.verb === 'drop_goal') {
			const goal = typeof step.args.goal === 'string' ? step.args.goal : undefined;
			const dropped = this.goalsMarked(mark, goal).slice(goal ? 0 : -1);
			this.persona.goals = this.persona.goals.filter((g) => !dropped.includes(g));
			return { status: 'ok', verb: 'drop_goal' };
		}
		if (step.verb === 'set_identity') {
			// With a `who`, one it commands gets the new identity: a gamemaster's way.
			const who = typeof step.args.who === 'string' && step.args.who !== by.id ? step.args.who : undefined;
			const target = who === undefined ? by : by.getFollower(who);
			if (!target) {
				return { status: 'failed', verb: 'set_identity', reason: (name) => `${name(who!)} takes no orders from you` };
			}
			const changed = target.persona.applyIdentityPatch(step.args, this._now);
			return { status: changed ? 'ok' : 'failed', verb: 'set_identity', reason: changed ? undefined : 'nothing to change' };
		}
		return undefined;
	}

	/**
	 * A mind verb that `by` runs: its voice, or another of a collective's characters, whose memories and goals
	 * are marked as theirs. Undefined for a step the character runs itself.
	 */
	public async perform(step:Step, by:ArcRunner<TEntity>):Promise<ArcResult | undefined> {
		const voice = by === this.voice;
		if (step.verb === 'think') {
			return this.runThink(step);
		}
		if (WATCH_EDIT_VERBS.includes(step.verb)) {
			return this.runWatch(step);
		}
		if (FOCUS_EDIT_VERBS.includes(step.verb)) {
			return this.runFocus(step);
		}
		if (step.verb === 'remember') {
			const content = String(step.args.content ?? '');
			const tags = asStringArray(step.args.tags);
			await this.memory.remember(content, tags, this._now, voice ? undefined : by.id);
			return { status: 'ok', verb: 'remember' };
		}
		const edited = this.editPersona(step, by);
		if (edited) {
			return edited;
		}
		if (voice && step.verb === 'wait' && typeof step.args.until === 'string') {
			this._deps.queue?.armOnce(this.id, step.args.until);
		}
		return undefined;
	}

}

/** Tokens an Arc runs to, at most, in a reply: what a follow-up leaves for one when no thought of its conversation was counted. */
const ARC_ROOM = 512;

/** Why a reply under way was stopped: a step of it failed as it ran (`withFailedStepRepair`). */
const STEP_FAILED = Symbol('step failed');

/** Written into the one step {@link markStep} marks, so its line can be found once the arc is laid out. */
const STEP_MARK = '§step§';

/** Whether `value` is a saved conversation a follow-up can go on with: messages of text or pictures, and the prompt it began from. */
function isThread(value:unknown):value is { messages:ChatMessage[]; user:string } {
	const thread = value as { messages?:unknown; user?:unknown } | undefined;
	const isPart = (part:unknown):boolean => {
		const p = part as { type?:unknown; text?:unknown; image_url?:{ url?:unknown } } | null;
		return p?.type === 'text' ? typeof p.text === 'string' : p?.type === 'image_url' && typeof p.image_url?.url === 'string';
	};
	return typeof thread?.user === 'string'
		&& Array.isArray(thread.messages)
		&& thread.messages.length > 0
		&& thread.messages.every((m:{ role?:unknown; content?:unknown } | null) => typeof m?.role === 'string' && (m.content === undefined || typeof m.content === 'string' || (Array.isArray(m.content) && m.content.every(isPart))));
}

/** `arc` with `step`, the very object at any depth, carrying {@link STEP_MARK}; undefined when `step` is not in it. */
function markStep(arc:Arc, step:Step):Arc | undefined {
	let found = false;
	const walk = (steps:Arc):Arc => steps.map((s) => {
		if (s === step) {
			found = true;
			return { ...s, args: { ...s.args, [STEP_MARK]: STEP_MARK } };
		}
		return { ...s, args: mapValues(s.args, (value) => (isArc(value) ? walk(value) : value)) };
	});
	const marked = walk(arc);
	return found ? marked : undefined;
}

/** `event` as a save keeps it: an event that goes on till it is ended as `lasts: 'untilEnded'`, since JSON holds no `Infinity`. */
function eventToJSON(event:HeldEvent):HeldEventJSON {
	return { ...event, tags: event.tags ? [...event.tags] : undefined, lasts: event.lasts === Infinity ? 'untilEnded' : event.lasts } as HeldEventJSON;
}

/** A saved event, read back as {@link eventToJSON} kept it. */
function eventFromJSON({ text, turn, lasts, ...e }:HeldEventJSON):HeldEvent {
	return { ...e, text: readTextWithIDs(text), ...turn ? { turn: { ...turn, text: readTextWithIDs(turn.text) } } : {}, ...lasts === undefined ? {} : { lasts: lasts === 'untilEnded' ? Infinity : lasts } };
}

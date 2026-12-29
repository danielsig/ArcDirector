import type { Arc, ArcResult, Step } from '../arc/arc-types.js';
import type { Feeling } from '../character/feeling.js';
import type { Mind } from './mind.js';
import type { NamingText, TextSegment, TextWithIDs } from '../character/text-with-ids.js';
import type { SayTone } from './talk.js';
import type { ModelChat } from '../director/ModelSlots.js';
import type { JsonSchema, JsonValue } from '../json.js';
import type { SenseReading } from './SenseReading.js';
import type { RestsOn } from '../memory/store.js';
import type { Vec } from '../world/world-types.js';
import type { ShownAnswer } from './ShownAnswer.js';

/**
 * What a mind is doing as it thinks, for a host to show; none of it reaches a prompt. `who` is the character acting
 * for the mind, or a collective's own id while it has no commander.
 */
export type ThoughtEvent =
	/**
	 * A thought began, and `why`, in a few words for a log: what woke it from the queue (`rethink`, `heard speech`,
	 * `watch hurt`, `arc failed at go_to: Door is locked`), or `forced` for `thinkNow`. None when its host ticked it itself.
	 */
	| { kind:'start'; who:string; why?:string; judging?:Judging }
	/**
	 * The model's reply so far: its reasoning, and what it has written of an Arc as Arc text in block layout (`''` until
	 * something reads as one). Restarts each time a thought asks the model again, as after a tool.
	 */
	| { kind:'reply'; who:string; reasoning:string; arc:string }
	/** The thought looked something up. */
	| { kind:'tool'; who:string; tool:string; args:string }
	/** The model's reply would not do, and it is being asked again: why. */
	| { kind:'retry'; who:string; reason:string }
	/**
	 * The thought ended: with the Arc it chose, with the `error` that ended it, or with neither, cut short by a newer one.
	 * `repairs`: how many times its reply was sent back to be written again, when it was.
	 */
	| { kind:'end'; who:string; arc?:Arc; error?:string; skipped?:boolean; repairs?:number }
	/** `who` ordered the characters `to` to run `arc`; `text` is that arc as Arc text. */
	| { kind:'command'; who:string; to:string[]; arc:Arc; text:string };

/**
 * A judge's thought (`addGuard`, `addVerifier`, `addReviewer`), on its `start`: the judge's id, its kind, and the id of
 * the runner it judges. Its `who` names all three, as its requests are logged: `Guard (guard of Keeper)`. A judge has
 * no body.
 */
export interface Judging {
	judge:string;
	/** `guard`, `verifier`, `reviewer`, or a game's own kind. */
	kind:string;
	runner:string;
}

/** How a model writes the Arc it thinks up, and what holds its reply to that form. */
export enum ArcFormat {
	/**
	 * Arc text (`go_to(Well) && wait()`), held to the reply grammar (`replyGrammar`) where its server takes one
	 * ({@link MindModel.takesGrammar}); a tool is called by a reply that is the call alone (`recall(query="Salt")`).
	 * Where the server takes no grammar, the mind writes {@link ArcJSON}.
	 */
	ArcText = 'arcText',
	/** Arc JSON (`{"steps":[…]}`), held to the reply schema (`replySchema`); a tool is called by a reply that is the call (`{"tool":"recall","query":"Salt"}`). */
	ArcJSON = 'arcJSON',
	/** Arc text that nothing holds, read forgivingly; tools are the server's own calls. */
	Unconstrained = 'unconstrained',
}

/** What each {@link ArcFormat} is: whether its Arcs are Arc text, and whether its reply is held, so a tool is called by the reply itself. */
export const ARC_FORMATS:{ readonly [format in ArcFormat]:{ isText:boolean; isHeld:boolean } } = {
	[ArcFormat.ArcText]: { isText: true, isHeld: true },
	[ArcFormat.ArcJSON]: { isText: false, isHeld: true },
	[ArcFormat.Unconstrained]: { isText: true, isHeld: false },
};

/** A step of the reply `mind` is still thinking over that failed as it ran: `withFailedStepRepair` says whether it goes back. */
export interface StepFailure<TEntity = unknown> {
	mind:Mind<TEntity>;
	step:Step;
	result:ArcResult;
}

/** How the program `mind` wrote ended: `withFollowUps` says whether its next thought goes on with that thought's conversation. */
export interface ProgramEnd<TEntity = unknown> {
	mind:Mind<TEntity>;
	result:ArcResult;
}

/** When a mind's next thought goes on with the conversation of the thought whose program ended (`withFollowUps`). */
export interface FollowUpOptions<TEntity = unknown> {
	/** Whether this program's end is followed up; every end by default. */
	when?:(end:ProgramEnd<TEntity>)=>boolean;
	/**
	 * Whether a follow-up that would not fit the model's context is first summed up into one memory; otherwise its thought
	 * starts fresh. Every one by default.
	 */
	sumUp?:(mind:Mind<TEntity>)=>boolean;
}

/** The lookups `mind` has made so far in the thought under way: `withLookupFacts` says whether they are kept as a line of facts. */
export interface LookupRound<TEntity = unknown> {
	mind:Mind<TEntity>;
	/** Tool calls answered so far this thought. */
	lookups:number;
}

export interface MindEvent {
	/** The event's kind. */
	kind:string;
	/**
	 * The event's text. One that names others is a function handed `name`, which it calls for each id it names
	 * (``(name) => `${name(thief)} stole bread from ${name(baker)}` ``): each mind reads its own names for them, and its
	 * own as "you", unless the event is a {@link turn} of speech.
	 */
	text:NamingText;
	/** Tags of the event, for filtering and grouping. */
	tags?:string[];
	/** Whether the event is a major event which forces the mind to think. */
	major?:boolean;
	/** Game time in seconds when the event happened. Default: when the mind receives it. */
	timestamp?:number;
	/** Also keep it as an episodic memory, not only in short-term memory. */
	remember?:boolean;
	/** The ids it is about: each listener gets its names for them as tags. Default: the ids its text names. */
	who?:string[];
	/** The characters that perceived it, or `'everyone'`. Default: who perceives it (`ArcDirector.pushEvent`), or every character the mind told of it thinks for then. */
	knownBy?:string[] | 'everyone';
	/** Clear speech, for Current Conversation. Without it, the event is only in short-term memory. */
	turn?:TurnDraft;
	/** Replaces a waiting event with the same key: a sound heard again, louder. */
	key?:string;
	/** At most this many events of its {@link kind} wait for the next thought; past that, the one of least {@link weight} is dropped. */
	cap?:number;
	/** How much it matters next to others of its {@link kind}, e.g. a sound's loudness. Affects what is dropped when {@link cap} is reached. Default: 0. */
	weight?:number;
	/** The fact it is true only while it is so: once it is not, a mind forgets it, from short-term memory too (`MemoryRecord.restsOn`). */
	restsOn?:RestsOn;
	/**
	 * Game seconds it goes on for, from {@link timestamp}: while it does, it stays in watches' `events` past its mind's
	 * next thought, which reads it once. `Infinity`: until `ArcDirector.endEvents` ends it. Default: over once read.
	 */
	lasts?:number;
	/** Where it is: a point, or the id of what it happens at, wherever that is now. Default: where its first {@link who} is. */
	at?:Vec | string;
	/** How far round where it is it spreads (a fire, a brawl): watches measure to it from that edge. Default 0. */
	range?:number;
};

/** A {@link MindEvent} as a mind holds it: its text by id, whom it is about, and who perceived it. */
export interface HeldEvent extends Omit<MindEvent, 'text' | 'turn' | 'knownBy'> { text:TextWithIDs; who:string[]; knownBy:string[]; turn?:HeldTurn }

/** How a line was said, which each feature words its own way (`Feature.manner`): its tone, its speaker's feeling, the relay it came over. */
export type Manner = Pick<ConversationTurn, 'as' | 'feeling' | 'via'>;

/** A {@link ConversationTurn} as a host writes one: what was said may name others by id. */
export interface TurnDraft extends Omit<ConversationTurn, 'text' | 'segments'> { text:NamingText }

/** A {@link ConversationTurn} as a mind holds it: what was said, by id. */
export interface HeldTurn extends Omit<ConversationTurn, 'text' | 'segments'> { text:TextWithIDs }

/** Text by id as a save keeps it (`T`'s `text`), read back as it was. */
export type Saved<T extends { text:unknown }> = Omit<T, 'text' | 'segments'> & { text:JsonValue };

/** A held event as a save keeps it. */
export interface HeldEventJSON extends Omit<MindEvent, 'text' | 'turn' | 'knownBy' | 'lasts'> { text:JsonValue; who:string[]; knownBy:string[]; turn?:Saved<ConversationTurn>; lasts?:number | 'untilEnded' }

/** One clearly heard line. Ids are real; each mind names them its own way when it shows the line. */
export interface ConversationTurn {
	/** The id of the character who spoke. */
	speakerID:string;
	/** IDs of the characters who heard it. Empty or omitted: to everyone. */
	to?:string[];
	/** What was said, each one it names written as its id. */
	readonly text:string;
	/** What was said in pieces, each one it names a piece with its id, so a host can name it its own way. */
	segments():TextSegment[];
	/** The tone it was said in (`say(as)`); plainly without one. */
	as?:SayTone;
	/** The feeling its speaker showed as it was said (`withFeelings`). */
	feeling?:Feeling;
	/** The relay it came over to this listener, by id (`addRelays`); none where it was heard as it was said. */
	via?:string;
};

/**
 * Named English that is always in the user block this thought: what it senses now, from the voice's body, for `mind`;
 * `undefined` leaves it out of this thought. A {@link SenseReading} says which parts of it are news.
 */
export type Sense<TEntity = unknown> = (body:TEntity | undefined, mind:Mind<TEntity>)=>JsonValue | SenseReading | undefined;

export interface ToolSpec<TEntity = unknown> {

	/** The tool's description, or what it says to `mind` now (`recall` with world knowledge only where there is some). */
	description:string | ((mind:Mind<TEntity>)=>string);
	/** The tool's arguments' JSON schema, or what it takes of `mind` now. */
	parameters:JsonSchema | ((mind:Mind<TEntity>)=>JsonSchema);
	/** Whether it can work for `mind` now (`see_map` for a model that sees); omit for always. A kit's `tools` is the host's say. */
	offered?:(mind:Mind<TEntity>)=>boolean;
	/** Whether only a kit that names it in its `tools` has it (a judge names its own): one that names none has every other tool. */
	isOptIn?:boolean;
	/** Whether it looks something up (`recall`), the default; a dice roll does not. A mind offered no lookup is not told how to look things up. */
	isLookup?:boolean;
	/**
	 * Whether its answers stay in the thought word for word (`find`'s names to act on): once it has answered, the
	 * thought's lookups are never summed up into a line of facts (`withLookupFacts`), which would drop the names.
	 */
	isKeptWhole?:boolean;
	/**
	 * What the tool answers `mind`, which called it from `body`: a value, or a {@link ShownAnswer} to show a picture with it,
	 * or a promise of either. `chat` is its thought's own lease.
	 */
	handler:(body:TEntity, args:unknown, mind:Mind<TEntity>, chat:ModelChat)=>JsonValue | ShownAnswer | Promise<JsonValue | ShownAnswer>;
}

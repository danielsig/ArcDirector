import { goTo, isByCharacter } from '../director/calls.js';
import { Character } from './Character.js';
import { Channel } from '../arc/Channel.js';
import { hand, internalsOf } from '../internals.js';
import { watchIsTrue } from '../arc/run.js';
import { isArc, mapArgs, type Arc, type ArcResult, type CountMap, type Step } from '../arc/arc-types.js';
import type { VerbArgMap, VerbDef } from '../arc/stock-verbs.js';
import { callEach, type RunnerCall } from '../director/director-types.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import { Feature, type FeatureTick, type PromptPart, type WatchKernels } from '../director/Feature.js';
import { watchProblem } from '../director/Watches.js';
import { idsInVal } from '../collective/who.js';
import { evaluate, namesIn } from '../expr/eval.js';
import { parse } from '../expr/expr-parse.js';
import { Names, type Catalog, type ExprEntity, type ExprVal, type NativeFn } from '../expr/expr-types.js';
import { dummyEntity } from '../expr/natives.js';
import { isRecord, readList, type JsonValue } from '../json.js';
import { mapExpr, namesOf } from '../mind/ids.js';
import type { Mind } from '../mind/mind.js';
import type { MemoryRecord } from '../memory/store.js';
import { seenTag } from '../mind/MindMemory.js';
import { pay } from '../world/deal.js';
import { bundleText, type Offer } from '../world/offers.js';
import type { Outcome, Transfer } from '../world/world-types.js';
import type { ArcRunner } from './arc-runner.js';
import type { Kit } from './character-types.js';
import { Gamemaster } from './Gamemaster.js';
import { GIVEN_UP_ENDING, questsReadIn, wireOf } from './story.js';
import type { Story, StoryKit, StoryOptions, StoryStart, ThreadRules, ThreadStanding } from './story-types.js';
import { Stories } from './Stories.js';
import { showNamingText, writtenText, type NameOf, type NamingText } from './text-with-ids.js';
import { getOrAdd, groupBy, isEqual, range, sortBy, sum, uniq } from '../utils/collections.js';

/** What stands in a step's block, an `all`'s, an `any`'s or a `path`'s: steps, and more of those blocks. */
const STEP_PARTS = ['step', 'all', 'any', 'path'];

/** Rows a quests section shows unless `withQuests({ rows })` says: the rest are counted. */
const DEFAULT_ROWS = 8;
/** Takers a row of many copies names: the rest are counted. */
const MOST_TAKERS = 3;

/**
 * What a quest's block holds: its steps in order, alternatives, steps in any order, its endings and its startings,
 * whose own blocks hold any verb (`transfer`, `say`, `command`), run by its writer from their start.
 */
const QUEST_PARTS = {
	step: { args: { text: 'text', until: 'watch' }, help: 'done once its watch holds' },
	all: { args: { arc: { kind: 'arc', directSubverbs: STEP_PARTS } }, help: 'its steps in any order' },
	any: { args: { arc: { kind: 'arc', directSubverbs: STEP_PARTS } }, help: 'done when one of its steps or paths is' },
	path: { args: { text: 'text', arc: { kind: 'arc', directSubverbs: STEP_PARTS } }, help: 'in any: one way, its steps in order' },
	ending: { args: { name: 'string', when: 'watch', escrow: 'bool?', arc: { kind: 'arc?', isProgram: true } }, help: 'ends it once its watch holds and runs its block (transfer pays). quest.seconds: how long it is under way; quest.done, quest.failed: whether what its starting commanded is done, or failed' },
	starting: { args: { name: 'string', when: 'watch?', arc: { kind: 'arc?', isProgram: true } }, help: 'begins it for whom it is for once its watch holds, or at once, and runs its block, its transfer paid first; with no watch, a transfer from me is its price: it begins as it is bought. hasEnded(quest, "ending"): whether that quest ended so, to follow it' },
} as const satisfies { [verb:string]:VerbDef };

/** The quest verbs (`withQuests`): the block verb, whose block holds its parts, dropping one, and ending one by word. */
export const QUEST_VERB_DEFS = {
	quest: { args: { name: 'string', for: 'expr?', text: 'text', giver: 'id?', on: 'id?', each: 'bool?', repeats: 'bool?', arc: { kind: 'arc', parts: QUEST_PARTS } }, help: 'gives a quest: its steps, startings and endings in its block; the first ending whose watch holds ends it and runs its own block; me in those blocks is whom it is for; on=a board instead of for= puts it up there for whoever takes it (each=true: for everyone who does), and a quest bought with neither is up on whom its price goes to; repeats=true: it can begin again once it ends, as one that is bought does unless repeats=false; isOnQuest(who, quest): whether it is under way for them', channels: Channel.None, impact: 0.3 },
	drop_quest: { args: { name: 'string' }, help: 'takes back a quest you gave, puts one you took back on its board, or gives up one you were given', channels: Channel.None },
	end_quest: { args: { name: 'string', ending: 'string', for: 'id?' }, help: 'ends a quest you gave or wrote at that ending, as if its watch held: its block runs, and what follows it begins; one still waiting is passed over', channels: Channel.None, impact: 0.3 },
} as const satisfies { [verb:string]:VerbDef };

/** `take_quest`, for whoever has a body to go to the board. */
const TAKE_QUEST_DEF = { args: { name: 'string' }, help: 'goes to the board a quest is up on and takes it', seen: 'taking a quest' } as const satisfies VerbDef;

/** `start_story`, for a gamemaster whose kit the game gives it: a judge decides. */
const START_STORY_DEF = { args: { name: 'string', seed: 'number?' }, help: 'asks a judge to start that story now, its dice rolled from seed where given', channels: Channel.None } as const satisfies VerbDef;

/** A thread's dice and tries, kept on its record so a reload cannot roll again. */
export interface ThreadTries {
	/** The story's seed: with the thread, whose copy it is and {@link draws}, what each draw is. */
	seed:number;
	/** Draws made. */
	draws:number;
	/** Tries made: draws of its starts, passed or not, and times it began, since its tries last counted from none. */
	attempts:number;
	/** Times it began. */
	runs:number;
	/** Gates drawn and not passed, by name: asked again once their watch has stopped holding, or its starts once it has rested. */
	passedOver:string[];
	/** Its `resetWhen` held when last read: it resets as it comes to hold, once. */
	resetHolds?:boolean;
	/** Game time of its next try, while it rests. */
	due?:number;
	/** The gate, by name, whose dice passed and whose judge has not answered yet: a load asks the judge again, with no new roll. */
	judged?:string;
	/** Its tries are spent, or every start it has was passed over for good: it will not begin. */
	isClosed?:boolean;
}

/** One quest as the library keeps it: who gives it, whom it is under way for, its block, and how far it got. */
export interface QuestRecord {
	name:string;
	giver:string;
	/**
	 * Whom it is under way for, its takers: one, or several sharing it; no one while it is up on a board or waits on a
	 * starting. The first is `me` in its endings' blocks.
	 */
	holders:string[];
	/** Whom it is for, by id, who wait on a starting to begin it for them; then they hold it. */
	waiting?:string[];
	text:string;
	/** Who wrote it: a gamemaster pays from anyone, any other only from its giver. */
	writer:string;
	/** The thing it was put up on (a notice board, a job terminal, a worker), where it goes back when its taker drops it. */
	on?:string;
	/** Up on a board for everyone: each taker gets a copy of its own, whose reward is set aside as it is taken. */
	each?:boolean;
	/** Begins again after each ending: its holders wait on it once more, or it goes back up on its board. */
	repeats?:boolean;
	/** The starting its run began at, by name: what that starting commanded is `quest.done` once finished. */
	starting?:string;
	/** Game time its run began: `quest.seconds` counts from here. */
	since:number;
	/** Its block: steps, alternatives, startings and endings. */
	arc:Arc;
	/** The steps done, by where they stand in the block (`0`, `2.1.0`). */
	done:string[];
	/** How it ended, once it did; whether its payout was made, or why not. */
	ended?:{ ending:string; at:number; refused?:NamingText };
	/** How often one that repeats reached each ending, and when last. */
	reached?:{ [ending:string]:{ times:number; at:number } };
	/** The story it is a thread of (`addStory`), by name. */
	story?:string;
	/** What the player is shown of it: its thread's `narrative`. */
	narrative?:string;
	/** What its holders may use while it is under way, on top of their own kits. */
	kit?:StoryKit;
	/** A story thread's dice and tries. */
	tries?:ThreadTries;
	/** A story thread's rules, as it last took them from its file. */
	rules?:ThreadRules;
}

/** What a save keeps of quests: every record, and until when each story a judge said no to (`start_story`) waits, by name. */
export interface QuestsJSON {
	quests:QuestRecord[];
	waitsUntil:{ [story:string]:number };
}

/** One holder giving up a quest handed to them, as {@link QuestsOptions.refusesGivingUp} is asked of it. */
export interface QuestGivingUp {
	quest:QuestRecord;
	/** Who gives it up, by id. */
	by:string;
}

/** {@link QuestsFeature}'s settings. */
export interface QuestsOptions {
	/**
	 * Why a holder may not give up a quest handed to them (`drop_quest`), in the game's own words (`an oath binds you to
	 * it`); nothing, or any falsy answer, lets them. `name` is the reader's name for an id. Default: a character the game
	 * drives itself (no mind thinks for it: the player's) may give one up, and one a mind thinks for, its own or its
	 * collective's, may not (`you cannot give up Rescue: only Mira can take it back`).
	 */
	refusesGivingUp?:(givingUp:QuestGivingUp, name:NameOf)=>string | undefined;
	/** Most quests a mind's prompt shows a row each, under way first; the rest are counted. Default 8. */
	rows?:number;
}

/**
 * What `onQuest` hears: a quest handed out or put up, one begun for someone (taken off a board, bought, or its starting
 * holding), a step done, one ended (paid or not), one dropped, and a story's gate drawn and not passed.
 */
export interface QuestEvent {
	kind:'posted' | 'started' | 'step' | 'ended' | 'dropped' | 'passedOver';
	quest:QuestRecord;
	/** The step done (`step`), the starting that began it (`started`), the ending reached (`ended`), or the gate passed over. */
	part?:string;
}

/** A payment a starting's or an ending's block makes, by id; `me` already its taker. */
export interface Payment {
	from?:string;
	to?:string;
	give:CountMap;
}

/** What a quest is sold for: the starting bought, the one it pays, and what. */
interface Sale {
	starting:Step;
	seller:string;
	price:CountMap;
}

/** What a quest's watches read, for whom it is for: whether one holds, what number one gives, and why one does not read. */
export interface QuestReader {
	holds(watch:unknown):boolean;
	number(watch:number | string | undefined):number | undefined;
	problem(watch:string):string | undefined;
}

/** What a {@link QuestsFeature} hands its stories ({@link Stories}): its director, and its records and their moves. */
export interface QuestsFields<TEntity> {
	director():ArcDirector<TEntity>;
	/** The quests `runner` writes with `quest`'s args, made and kept, their watches read from `views`; or why not. */
	make(runner:ArcRunner<TEntity>, args:{ [arg:string]:unknown }, views?:QuestViews):{ quests:QuestRecord[] } | { refused:NamingText };
	/** `quest`, just made, as news to its giver and whom it is for. */
	announce(quest:QuestRecord):void;
	tell(event:QuestEvent):void;
	/** How often the records of `wire`'s quest (`Ride.carriage`: at that ending) reached it, asked as `asker` asks `hasEnded`. */
	timesEnded(wire:string, asker:string):number;
	/** Whether quest `name` is under way for each of `ids`. */
	isOnQuest(name:string, ids:readonly string[]):boolean;
	/** Begin `quest` for `who` at `starting`, `moves` paid first; why not, where the game refused the pay. */
	begin(quest:QuestRecord, who:string, starting:Step | undefined, moves:readonly Payment[]):NamingText | undefined;
	/** End `quest` at its ending `name` now, whatever its watch, for `who` where it still waits on them. */
	endAt(quest:QuestRecord, name:string, who?:string):void;
	open():QuestRecord[];
	reader(quest:QuestRecord, who?:string, views?:QuestViews):QuestReader | undefined;
	/** What `starting` of `quest` pays as it begins for `who`. */
	price(quest:QuestRecord, starting:Step, who:string):Payment[];
	/** Takes out each record `test` picks. */
	remove(test:(quest:QuestRecord)=>boolean):void;
	/** The records were changed in place. */
	changed():void;
}

/** The view a quest's watches are read from in one think tick, by seer and by whom it is for: built once each. */
export type QuestViews = Map<string, Catalog | undefined>;

/** What {@link QuestsFeature} works out of its records, built again only after they change. */
interface QuestIndex {
	/** The count of changes it was built at. */
	at:number;
	byName:Map<string, QuestRecord[]>;
	/** The kits granted, by holder. */
	kits:Map<string, Partial<Kit>[]>;
	/** Every quest's name, as watches read it. */
	bindings:{ [name:string]:ExprVal };
	underWay:QuestRecord[];
	/** The quests wired to each, either way ({@link QuestsFeature.getPrerequisites}), by name. */
	wired:Map<string, Set<string>>;
	/**
	 * The open quests a think tick reads: each under way, or waiting on someone it may begin for, with those, by record.
	 * A thread behind a wire or within a thread not under way is not one: an ending or a beginning changes the records,
	 * and so wakes it.
	 */
	live:Map<QuestRecord, readonly string[]>;
}

/**
 * Quests (`withQuests`): library records like goals, handed out with `quest` by a gamemaster or by any mind whose kit
 * grants it, never through the host's transfers, so sight never shows one and it cannot be dropped or stolen. A quest
 * is the record of its endings: the first whose watch holds ends it and runs its block, whose `transfer` steps pay at
 * once, refused only by the game, and whose other steps run only once paid. Its startings are the same at its other
 * end: the first whose watch holds for one it waits on begins it for them, its price paid first. A starting with no
 * watch that takes pay from `me` is sold: the quest is an offer of its seller's (`standingOffers`), and buying it with
 * `offer`, or taking it, begins it. Steps are its to-do list, shown as Next: in order, `all { … }` in any order,
 * `any { … }` and `path(text) { … }` for alternatives; they show progress, and only endings end it. Put up `on` a thing
 * (a notice board, a job terminal, a worker), it is no one's until a character takes it or buys it. `me` in its
 * startings' and endings' blocks is whom it is under way for, its taker. One that `repeats` begins again after each
 * ending; one that does not is done once by each. `quest.seconds` is how long it has been under way, and `quest.done`
 * whether what its starting commanded is done, so a time limit or a finished job is an ending. A gamemaster's quests
 * are read as it sees the world, `me` their taker; any other's as their taker sees it. Every mind of its giver and
 * holders sees it in its prompt.
 *
 * A story (`addStory`) is quests that follow quests: each of its threads is one, posted by its gamemaster, beginning
 * where the endings it waits on were reached (`hasEnded`), with the kit, memories, dice and judge its file gives it.
 */
export class QuestsFeature<TEntity = unknown> extends Feature<TEntity> {
	public override readonly order = 70;
	public override readonly saveKey = 'quests';
	private _quests:QuestRecord[] = [];
	private readonly _listeners:((event:QuestEvent)=>void)[] = [];
	/** Runs whose starting's commands are not all given yet. */
	private readonly _ordering = new Set<QuestRecord>();
	/** Runs a command of whose starting was refused. */
	private readonly _unordered = new Set<QuestRecord>();
	/** The moves of a quest bought in a deal not settled yet: its buyer marked, begun as the deal settles. */
	private readonly _bought = new Set<Transfer<TEntity>>();
	/** The stories added, and their threads' dice. */
	private readonly _stories:Stories<TEntity>;
	/** Counts the changes to the records: the index below is built again after one. */
	private _changes = 0;
	/** What the records give, as of {@link _changes}. */
	private _index:QuestIndex | undefined;
	/** Each quest block's prerequisites ({@link getPrerequisites}), read once. */
	private readonly _prerequisites = new WeakMap<Arc, readonly string[]>();
	private _rows = DEFAULT_ROWS;
	// A character a mind thinks for (an NPC) keeps what it was handed; one the game drives itself (the player's) may give it up.
	private _refusesGivingUp:(givingUp:QuestGivingUp, name:NameOf)=>string | undefined = ({ quest, by }, name) => (this.director.character(by)?.mind === undefined ? undefined : `you cannot give up ${quest.name}: only ${name(quest.giver)} can take it back`);

	constructor() {
		super();
		hand(this, {
			director: () => this.director,
			make: (runner, args, views) => this.make(runner, args, views),
			announce: (quest) => this.announce(quest),
			tell: (event) => this.tell(event),
			timesEnded: (wire, asker) => {
				const { thread, ending } = wireOf(wire);
				return this.endedOf(thread, ending, undefined, asker).times;
			},
			isOnQuest: (name, ids) => this.isOnQuest(name, ids),
			begin: (quest, who, starting, moves) => this.begin(quest, who, starting, moves),
			endAt: (quest, name, who) => this.endAt(quest, name, who),
			open: () => this.open(),
			reader: (quest, who, views) => this.reader(quest, who, views),
			price: (quest, starting, who) => this.price(quest, starting, who),
			remove: (test) => {
				this._quests = this._quests.filter((quest) => !test(quest));
				this._changes++;
			},
			changed: () => {
				this._changes++;
			},
		} satisfies QuestsFields<TEntity>);
		this._stories = new Stories(this);
	}

	/** Takes the game's settings, each one given replacing what it had. */
	public configure({ refusesGivingUp, rows }:QuestsOptions):this {
		this._refusesGivingUp = refusesGivingUp ?? this._refusesGivingUp;
		this._rows = rows ?? this._rows;
		return this;
	}

	/** Every quest, open and ended. */
	public get quests():readonly QuestRecord[] {
		return this._quests;
	}

	/** The quests up on `thing` for the taking, for a game's own board: the player takes one as its step `take_quest(name)`. */
	public postedOn(thing:string):readonly QuestRecord[] {
		return this.open().filter((quest) => quest.on === thing && this.isUp(quest));
	}

	/** The things of the world `quest`'s watches name, its steps' and its endings': where its holders must go. */
	public getTargets(quest:QuestRecord):string[] {
		const world = this.director.world;
		return uniq(this.watchesOf(quest.arc).flatMap(namesIn)).filter((id) => !quest.holders.includes(id) && world?.find(id) !== undefined);
	}

	/**
	 * The quests `quest`'s watches read, by name: those whose ending they wait on (`hasEnded`, `hasEndedInOrder`,
	 * `timesEnded`) and those they ask are under way (`isOnQuest`), as a story's `after`, `order` and `within` do. Read
	 * once per block.
	 */
	public getPrerequisites(quest:QuestRecord):readonly string[] {
		const isWho = (name:string):boolean => name === 'me' || this.director.arcRunner(name) !== undefined;
		return getOrAdd(this._prerequisites, quest.arc, () => uniq(this.watchesOf(quest.arc).flatMap((watch) => {
			try {
				const { ended, underWay } = questsReadIn(parse(watch).ast, isWho);
				return [...ended.map((wire) => wireOf(wire).thread), ...underWay];
			}
			catch {
				return [];
			}
		})).filter((name) => name !== quest.name));
	}

	/** Hear each quest handed out, begun, step done, ending reached and quest dropped: the HUD's hook. Each call adds a listener. */
	public onQuest(fn:(event:QuestEvent)=>void):this {
		this._listeners.push(fn);
		return this;
	}

	public override install():void {
		this.director.withVerbs((v) => {
			const defs:{ readonly [verb:string]:Omit<VerbDef, 'args'> & { args:VerbArgMap } } = QUEST_VERB_DEFS;
			for (const [name, def] of Object.entries(defs)) {
				v.add(name, { ...def, handler: (call:RunnerCall<TEntity>) => this.run(call) });
			}
			v.add('take_quest', { ...TAKE_QUEST_DEF, runner: Character, handler: (call) => this.take(call, call.args.name) });
			v.add('start_story', { ...START_STORY_DEF, handler: (call) => this._stories.startByJudge(call.runner, String(call.args.name ?? ''), typeof call.args.seed === 'number' ? call.args.seed : undefined) });
		});
	}

	/** One put up on a thing is put there by hand: whoever has a body goes to it. */
	public override getRequiredChannels(runner:ArcRunner<TEntity>, step:Step):readonly Channel[] {
		return step.verb === 'quest' && step.args.on && runner.embodied ? [Channel.Body] : [];
	}

	/**
	 * `quest` hands one out or puts it up, `drop_quest` takes one back, puts one back up, or gives one up where the game
	 * lets it, and `end_quest` rules on one. A story's threads are its file's: its gamemaster rules on them, and no more,
	 * and a holder gives one up as the game lets it.
	 */
	private async run(call:RunnerCall<TEntity>):Promise<ArcResult> {
		const { verb, args, runner } = call;
		const name = typeof args.name === 'string' ? args.name : '';
		const isStory = this._quests.some((q) => q.name === name && q.story !== undefined);
		const notYours = { status: 'failed', verb, reason: `${name} is the story's: rule on it with end_quest` } as const;
		if (isStory && verb === 'quest') {
			return notYours;
		}
		if (verb === 'quest') {
			const there = typeof args.on === 'string' && args.on && isByCharacter(call) ? await goTo(call, args.on) : undefined;
			return there && there.status !== 'ok' ? { ...there, verb } : this.post(runner, args);
		}
		if (verb === 'end_quest') {
			return this.endByWord(runner, name, String(args.ending ?? ''), typeof args.for === 'string' ? args.for : undefined);
		}
		const by = runner.voice.id;
		const isFor = (q:QuestRecord):boolean => q.holders.includes(by) || !!q.waiting?.includes(by);
		const open = this.open().filter((q) => q.name === name);
		const mine = open.filter((q) => q.writer === runner.id || q.giver === by);
		if (isStory && mine.length > 0) {
			return notYours;
		}
		const taken = mine.length > 0 ? [] : open.filter((q) => q.on !== undefined && isFor(q));
		const handed = mine.length + taken.length > 0 ? [] : open.filter((q) => q.on === undefined && isFor(q));
		const refused = writtenText((show) => handed.reduce<string | undefined>((no, quest) => no || this._refusesGivingUp({ quest, by }, show) || undefined, undefined));
		if (refused !== undefined) {
			return { status: 'failed', verb, reason: refused };
		}
		mine.forEach((q) => this.drop(q));
		taken.forEach((q) => this.putBack(q));
		handed.forEach((q) => this.giveUp(q, by));
		return mine.length + taken.length + handed.length > 0 ? { status: 'ok', verb } : { status: 'failed', verb, reason: `you gave or hold no quest called ${name}` };
	}

	/** `end_quest`: `runner` ends quest `name`, which it gave or wrote, at `ending`, for `who` where given, else every copy. */
	private endByWord(runner:ArcRunner<TEntity>, name:string, ending:string, who:string | undefined):ArcResult {
		const fail = (reason:string):ArcResult => ({ status: 'failed', verb: 'end_quest', reason });
		const quests = this.open().filter((q) => q.name === name && (q.writer === runner.id || q.giver === runner.voice.id) && (who === undefined || q.holders.includes(who) || !!q.waiting?.includes(who)));
		if (quests.length === 0) {
			return fail(`you gave or wrote no open quest called ${name}`);
		}
		const endings = quests[0].arc.filter((step) => step.verb === 'ending').map((step) => String(step.args.name));
		if (!endings.includes(ending)) {
			return fail(`${name} has no ending "${ending}": ${endings.join(', ')}`);
		}
		quests.forEach((quest) => this.endAt(quest, ending, who));
		return { status: 'ok', verb: 'end_quest' };
	}

	/** End `quest` at its ending `name` now, whatever its watch: one still waiting is passed over for `who`, or whom it waits on. */
	private endAt(quest:QuestRecord, name:string, who?:string):void {
		const ending = quest.arc.find((step) => step.verb === 'ending' && step.args.name === name);
		if (!ending) {
			throw new Error(`QuestsFeature: ${quest.name} has no ending ${name}`);
		}
		if (quest.holders.length === 0) {
			const whom = who === undefined ? quest.waiting ?? [] : [who];
			quest.waiting = quest.waiting?.filter((id) => !whom.includes(id));
			quest.holders = [...whom];
		}
		this.end(quest, ending);
	}

	/**
	 * `take_quest`: goes to the board quest `name` is up on and takes it, unless someone did by then. A starting that
	 * holds begins it, paid; one sold is bought, the same deal as an offer taken.
	 */
	private async take(call:RunnerCall<TEntity, Character<TEntity>>, name:string):Promise<ArcResult> {
		const { verb, runner: character } = call;
		const who = character.id;
		if (this.open().some((q) => q.name === name && (q.holders.includes(who) || q.waiting?.includes(who)))) {
			return { status: 'failed', verb, reason: `you have taken ${name} already` };
		}
		const first = this.claim(name, who);
		if ('refused' in first) {
			return { status: 'failed', verb, reason: first.refused };
		}
		const on = first.quest.on!;
		const there = await goTo(call, on);
		if (there.status !== 'ok') {
			return { ...there, verb };
		}
		const claimed = this.claim(name, who);
		if ('refused' in claimed) {
			return { status: 'failed', verb, reason: claimed.refused };
		}
		const found = this.startingFor(claimed.quest, who);
		const sale = this.saleOf(claimed.quest);
		const took:NamingText = (show) => `took ${name} from ${show(on)}: ${claimed.quest.text}${found ? '' : '; it begins once a starting of it holds'}`;
		if (sale && found?.starting === sale.starting) {
			const bought = pay(this.director, [{ from: who, to: sale.seller, give: sale.price }, { from: sale.seller, to: who, give: { [name]: 1 } }]);
			return bought.ok ? { status: 'ok', verb, reason: took } : { status: 'failed', verb, reason: bought.reason ?? 'refused' };
		}
		const taken = this.takeUp(claimed.quest, who);
		if ('refused' in taken) {
			return { status: 'failed', verb, reason: taken.refused };
		}
		const refused = found && this.begin(taken.quest, who, found.starting, found.starting ? this.price(taken.quest, found.starting, who) : []);
		if (refused) {
			this.untake(taken.quest);
			return { status: 'failed', verb, reason: refused };
		}
		return { status: 'ok', verb, reason: took };
	}

	/** What of quest `name` `who` could begin now: the one waiting on them, else one up for the taking; why not, if none. */
	private claim(name:string, who:string):{ quest:QuestRecord } | { refused:NamingText } {
		const open = this.open().filter((q) => q.name === name);
		if (open.some((q) => q.holders.includes(who))) {
			return { refused: `${name} is under way for you already` };
		}
		const waits = open.find((q) => q.waiting?.includes(who));
		if (waits) {
			return { quest: waits };
		}
		const up = open.find((q) => this.isUp(q));
		const busy = up ? undefined : open.find((q) => q.on !== undefined && !q.each);
		if (busy) {
			const whom = (show:NameOf):string => [...busy.holders, ...busy.waiting ?? []].map(show).join(' and ');
			return { refused: (show) => (this.director.character(busy.on!) ? `${show(busy.on!)} is busy with ${name} for ${whom(show)}` : `${name} was taken by ${whom(show)}`) };
		}
		if (!up) {
			return { refused: `no quest called ${name} is up for the taking` };
		}
		// Done once by each, unless it repeats.
		if (!up.repeats && this._quests.some((q) => q.name === name && q.ended && q.holders.includes(who))) {
			return { refused: `you have done ${name} already` };
		}
		return { quest: up };
	}

	/** `up`, taken off its board by `who`, who waits on it: a copy of their own of one up for everyone, its reward set aside. */
	private takeUp(up:QuestRecord, who:string):{ quest:QuestRecord } | { refused:NamingText } {
		if (!this.isUp(up)) {
			return { quest: up };
		}
		if (!up.each) {
			up.waiting = [who];
			return { quest: up };
		}
		const copy:QuestRecord = { ...up, holders: [], waiting: [who], since: this.director.time, arc: structuredClone(up.arc), done: [], ...up.tries ? { tries: structuredClone(up.tries) } : {} };
		const set = this.setAside(copy, 1);
		if (set) {
			return { refused: set };
		}
		this._quests.push(copy);
		this._changes++;
		return { quest: copy };
	}

	/** Whether `quest` is up on its board for the taking: no one holds it or waits on it. */
	private isUp(quest:QuestRecord):boolean {
		return quest.on !== undefined && quest.holders.length === 0 && !quest.waiting?.length;
	}

	/** `quest` back up on its board, as it was put up; a copy of one that is up still is gone, its reward given back. */
	private putBack(quest:QuestRecord):void {
		this.untake(quest);
		if (!quest.each) {
			this.tell({ kind: 'posted', quest });
		}
	}

	/** `quest` as it was before it was taken: a copy is gone, its reward given back, and one up alone is up again. */
	private untake(quest:QuestRecord):void {
		if (quest.each) {
			this.refund(quest, () => true);
			this._quests = this._quests.filter((q) => q !== quest);
		}
		else {
			Object.assign(quest, { holders: [], waiting: [], done: [] });
		}
		this._changes++;
	}

	/** Whoever holds a quest off a board and leaves the game leaves it there. */
	public override runnerRemoved(runner:ArcRunner<TEntity>):void {
		this.open().filter((q) => q.on !== undefined && (q.holders.includes(runner.id) || q.waiting?.includes(runner.id))).forEach((q) => this.putBack(q));
	}

	/** What `quest`'s escrowed endings pay leaves its payer, into nothing, for each of `copies`, what `first` moves before it; why not, if it cannot. */
	private setAside(quest:QuestRecord, copies:number, first:readonly Payment[] = []):NamingText | undefined {
		const set = this.escrowed(quest, () => true).map(({ from, give }) => ({ from, give }));
		const moves = [...first, ...range(copies).map(() => set).flat()];
		const taken = moves.length > 0 ? pay(this.director, moves) : { ok: true };
		return taken.ok ? undefined : (show) => `the reward cannot be set aside: ${showNamingText(taken.reason ?? 'refused', show)}`;
	}

	/** Hand out a quest `runner` wrote, or put it up, and tell whom it is for; or why not. */
	private post(runner:ArcRunner<TEntity>, args:{ [arg:string]:unknown }):ArcResult {
		const made = this.make(runner, args);
		if ('refused' in made) {
			return { status: 'failed', verb: 'quest', reason: made.refused };
		}
		made.quests.forEach((quest) => this.announce(quest));
		return { status: 'ok', verb: 'quest' };
	}

	/** `quest`, just made, as news to its giver and whom it is for. */
	private announce(quest:QuestRecord):void {
		const { name, giver, text, on } = quest;
		const whom = [...quest.holders, ...quest.waiting ?? []];
		this.director.pushEvent({ kind: 'Quest', text: (show) => (on === undefined ? `${show(giver)} gave ${whom.map(show).join(' and ')} the quest ${name}: ${text}` : `${show(giver)} put up the quest ${name} on ${show(on)}: ${text}`), knownBy: [giver, ...whom], major: !quest.repeats && !this.isQuiet(quest), remember: true });
		this.tell({ kind: 'posted', quest });
	}

	/**
	 * Make the quests `runner` wrote, or put one up, replacing the open one of the same name, their watches checked
	 * against `views`; or why not.
	 */
	private make(runner:ArcRunner<TEntity>, args:{ [arg:string]:unknown }, views:QuestViews = new Map()):{ quests:QuestRecord[] } | { refused:NamingText } {
		const fail = (refused:NamingText):{ refused:NamingText } => ({ refused });
		const name = typeof args.name === 'string' ? args.name.trim() : '';
		const text = typeof args.text === 'string' ? args.text.trim() : '';
		if (!name || !isArc(args.arc)) {
			return fail('quest needs a name and its block');
		}
		const giver = typeof args.giver === 'string' && args.giver ? args.giver : runner.voice.id;
		const startings = args.arc.filter((step) => step.verb === 'starting');
		// With nobody named for it, a quest that is bought is up on its seller: whom its starting's price goes to.
		const sold = args.for === undefined ? startings.find((starting) => this.isForSale(starting)) : undefined;
		const seller = sold && this.payments(this.blockOf(sold), giver).find((p) => p.from === 'me')?.to;
		const on = typeof args.on === 'string' && args.on ? args.on : seller;
		const named = on === undefined ? this.holdersOf(runner, args.for) : [];
		if (on === undefined && named.length === 0) {
			return fail('quest needs who it is for: for=Player, or for=[Player, PersonA]; or on=a board, for whoever takes it');
		}
		if (on !== undefined && this.director.world?.find(on) === undefined) {
			return fail((show) => `there is no ${show(on)}`);
		}
		const arc = args.arc;
		const endings = arc.filter((step) => step.verb === 'ending');
		if (endings.length === 0) {
			return fail('a quest ends only through its endings: give it at least one, ending(name, when=…)');
		}
		const byGamemaster = runner instanceof Gamemaster;
		// Only a gamemaster pays from anyone; any other quest pays from whoever writes it.
		const stranger = byGamemaster ? undefined : endings.flatMap((ending) => this.payments(this.blockOf(ending), giver)).find((p) => p.from !== runner.voice.id);
		if (stranger) {
			return fail((show) => `a quest you give pays only from you, not ${show(stranger.from!)}`);
		}
		// And takes only what whom it is for pays, to its giver or where it is up.
		const theft = byGamemaster ? undefined : startings.flatMap((starting) => this.payments(this.blockOf(starting), giver)).find((p) => p.from !== 'me' || p.to === undefined || ![giver, on].includes(p.to));
		if (theft) {
			return fail((show) => `a starting takes pay only from me, to ${show(giver)}${on === undefined ? '' : ` or ${show(on)}`}`);
		}
		// What is bought is sold again: a quest someone buys repeats unless told not to.
		const repeats = args.repeats === true || (args.repeats === undefined && startings.some((starting) => this.isForSale(starting)));
		if ((repeats || startings.some((starting) => this.isForSale(starting))) && endings.some((ending) => ending.args.escrow === true)) {
			return fail('a quest that repeats or is bought pays as each ending is reached: leave out escrow');
		}
		const draft:QuestRecord = { name, giver, holders: [], text, writer: runner.id, since: this.director.time, arc, done: [], ...on === undefined ? {} : { on, each: args.each === true }, ...repeats ? { repeats } : {} };
		const read = this.reader(draft, named[0], views);
		const broken = this.watchesOf(arc).map((watch) => (read ? read.problem(watch) : watchProblem(watch, undefined))).find(Boolean);
		if (broken) {
			return fail(broken);
		}
		const groups = on === undefined && args.each === true ? named.map((holder) => [holder]) : [named];
		// With a starting, whom it is for waits on it; without, it is theirs at once.
		const handed = groups.map((some):QuestRecord => ({ ...draft, ...startings.length > 0 && on === undefined ? { waiting: some } : { holders: some }, arc: structuredClone(arc), done: [] }));
		// What an escrowed ending pays leaves its payer now, into nothing, once per quest handed out; paid, it is made
		// again. An open quest of the same name is replaced: what it set aside comes back first, in the same deal.
		const replaced = this.open().filter((q) => q.name === name);
		const unset = this.setAside(handed[0], draft.each ? 0 : handed.length, replaced.flatMap((q) => this.returns(q, () => true)));
		if (unset) {
			return fail(unset);
		}
		this._quests = [...this._quests.filter((q) => !replaced.includes(q)), ...handed];
		this._changes++;
		return { quests: handed };
	}

	/** Who `who` names, as `runner` sees them: one id, or an expression that picks characters; `me`, a gamemaster itself. */
	private holdersOf(runner:ArcRunner<TEntity>, who:unknown):string[] {
		const word = typeof who === 'string' ? who.trim() : '';
		if (this.director.character(word)) {
			return [word];
		}
		if (runner instanceof Gamemaster && (word === 'me' || word === runner.id)) {
			return [runner.id];
		}
		const catalog = word ? runner.catalog?.() : undefined;
		const read = catalog ? evaluate(word, catalog) : undefined;
		return read && !read.error ? idsInVal(read.value).filter((id) => this.director.character(id)) : [];
	}

	/** Every watch in a quest's block: its steps', its startings' and its endings'. */
	private watchesOf(arc:Arc):string[] {
		return arc.flatMap((step) => [
			...['until', 'when'].flatMap((key) => (typeof step.args[key] === 'string' ? [step.args[key] as string] : [])),
			...step.verb === 'ending' || step.verb === 'starting' ? [] : this.watchesOf(this.blockOf(step)),
		]);
	}

	/** The block of `step`: what a starting or an ending runs, or the parts of a group. */
	private blockOf(step:Step):Arc {
		return isArc(step.args.arc) ? step.args.arc : [];
	}

	/** What a starting's or an ending's `block` pays: each `transfer`, and a `give` (as models write it) as its giver paying. */
	private payments(block:Arc, giver:string):Payment[] {
		return block.flatMap((step) => {
			const { item, quantity, from, to, give } = step.args as { item?:string; quantity?:number; from?:string; to?:string; give:CountMap };
			return step.verb === 'transfer' ? [{ from, to, give }] : step.verb === 'give' && item ? [{ from: giver, to, give: { [item]: quantity ?? 1 } }] : [];
		});
	}

	/** What the escrowed endings of `quest` that `which` picks pay, `me` its taker: set aside when it was handed out. */
	private escrowed(quest:QuestRecord, which:(ending:Step)=>boolean):Payment[] {
		// Up for everyone, nothing is set aside before someone takes it.
		const taker = quest.holders[0] ?? quest.waiting?.[0];
		return quest.each && this.isUp(quest) ? [] : quest.arc.filter((step) => step.verb === 'ending' && step.args.escrow === true && which(step)).flatMap((ending) => this.payments(this.forTaker(this.blockOf(ending), taker), quest.giver));
	}

	/** The moves that give back what the escrowed endings of `quest` that `which` picks set aside: made for whoever paid. */
	private returns(quest:QuestRecord, which:(ending:Step)=>boolean):Payment[] {
		return this.escrowed(quest, which).map(({ from, give }) => ({ to: from, give }));
	}

	/** Give back what the escrowed endings of `quest` that `which` picks set aside. */
	private refund(quest:QuestRecord, which:(ending:Step)=>boolean):void {
		const back = this.returns(quest, which);
		if (back.length > 0) {
			pay(this.director, back);
		}
	}

	/**
	 * Each live quest ({@link QuestIndex.live}) moves on as its watches read for whom it is for: begun for those it waits
	 * on whose starting passes (one sold waits to be bought), then steps done, and the first ending that passes. What a
	 * change wakes moves on in the same tick, each quest once. Each view is built once a tick.
	 */
	public override beforeThoughts({ think }:FeatureTick):void {
		if (!think) {
			return;
		}
		const views:QuestViews = new Map();
		const moved = new Set<QuestRecord>();
		for (let at = NaN; at !== this._changes;) {
			at = this._changes;
			for (const [quest, free] of this.index().live) {
				if (!moved.has(quest)) {
					moved.add(quest);
					this.moveOn(quest, free, views);
				}
			}
		}
	}

	/** `quest` moves on in a think tick: begun for each of `free` whose starting passes, then its steps and its endings. */
	private moveOn(quest:QuestRecord, free:readonly string[], views:QuestViews):void {
		for (const who of free.filter((one) => quest.waiting?.includes(one))) {
			const read = this.reader(quest, who, views);
			const found = read && this.startingNow(quest, read, who);
			if (found && !(found.step && this.isForSale(found.step))) {
				this.begin(quest, who, found.step, found.step ? this.price(quest, found.step, who) : []);
			}
		}
		const read = quest.holders.length > 0 ? this.reader(quest, quest.holders[0], views) : undefined;
		if (!read) {
			return;
		}
		this.advance(quest, quest.arc.filter((step) => step.verb !== 'ending' && step.verb !== 'starting'), '', (watch) => read.holds(watch));
		const endings = quest.arc.filter((step) => step.verb === 'ending');
		const ending = this._stories.threadOf(quest) ? this._stories.endingNow(quest, endings, read) : endings.find((gate) => gate.args.when === undefined || read.holds(gate.args.when));
		if (ending) {
			this.end(quest, ending);
		}
	}

	/** The quests still open. */
	private open():QuestRecord[] {
		return this._quests.filter((quest) => !quest.ended);
	}

	/**
	 * What `quest`'s watches read for `who` (its first holder, else the first it waits on): as the gamemaster that wrote
	 * it sees the world, `me` being `who`, the gamemaster named by its id, `others` all but `who`, and the game's own
	 * watches asked of `who` where they have a body; else as `who` sees it. `quest` is bound: its `seconds`, whether
	 * what its starting commanded is `done` or `failed`, and whether its steps are all done (`stepsDone`). `views` keeps
	 * what was built for each seer and taker, for the rest of a tick.
	 */
	private reader(quest:QuestRecord, who:string | undefined = quest.holders[0] ?? quest.waiting?.[0], views:QuestViews = new Map()):QuestReader | undefined {
		const director = this.director;
		const seer = director.gamemaster(quest.writer) ?? (who === undefined ? undefined : director.character(who));
		const viewed = seer && this.viewOf(seer, who !== undefined && who !== seer.id ? who : undefined, views);
		if (!viewed) {
			return undefined;
		}
		const names = new Names(viewed.names);
		names.bindLater('quest', () => {
			const { done, failed } = this.orderOf(quest);
			return { kind: 'entity', value: dummyEntity('quest', { fields: {
				seconds: { kind: 'number', value: Math.max(0, director.time - quest.since) },
				done: { kind: 'bool', value: done },
				failed: { kind: 'bool', value: failed },
				stepsDone: { kind: 'bool', value: this.advance(quest, quest.arc.filter((step) => step.verb !== 'ending' && step.verb !== 'starting'), '', () => false) },
			} }) };
		});
		const catalog:Catalog = { ...viewed, names };
		return {
			holds: (watch) => typeof watch === 'string' && watchIsTrue(watch, catalog),
			number: (watch) => {
				if (typeof watch !== 'string') {
					return watch;
				}
				const read = evaluate(watch, catalog);
				return !read.error && read.value.kind === 'number' ? read.value.value : undefined;
			},
			problem: (watch) => watchProblem(watch, catalog),
		};
	}

	/**
	 * The view of `seer` a quest for `taker` is read from, built once into `views`: `seer`'s own, and with a taker who
	 * is not `seer`, `me` that taker and the quest functions asked of them (`isOnQuest(quest)`, `hasEnded(quest)`).
	 */
	private viewOf(seer:ArcRunner<TEntity>, taker:string | undefined, views:QuestViews):Catalog | undefined {
		const director = this.director;
		const base = getOrAdd(views, seer.id, () => director.catalogOf(seer));
		if (!base || taker === undefined) {
			return base;
		}
		return getOrAdd(views, `${seer.id}\n${taker}`, () => {
			const listed = base.names.get('others');
			const others = listed?.kind === 'list' ? listed.value.flatMap((value) => (value.kind === 'entity' ? [value.value] : [])) : [];
			const me:ExprEntity = others.find((e) => e.id === taker) ?? dummyEntity(taker);
			const names = new Names(base.names);
			names.set('me', { kind: 'entity', value: me });
			names.set(seer.id, { kind: 'entity', value: base.me });
			names.bindLater('others', () => ({ kind: 'list', value: others.filter((e) => e.id !== taker).map((value):ExprVal => ({ kind: 'entity', value })) }));
			const runner = director.arcRunner(taker);
			const { watches } = internalsOf(director);
			// Asked of the taker where it sees the world; one with no body leaves them to the seer.
			if (runner?.body !== undefined) {
				for (const name of watches.gameWatches.keys()) {
					names.bindLater(name, () => ({ kind: 'bool', value: watches.getGameAnswer(runner, name) ?? false }));
				}
			}
			return { ...base, me, names, fns: new Map([...base.fns, ...Object.entries(this.questFunctions(taker))]) };
		});
	}

	/**
	 * Whether what the starting of `quest`'s run commanded is done (each order given, and each unit through with it, well)
	 * or failed (an order refused, or a unit through with it badly). Neither while it is under way, or commanded nothing.
	 */
	private orderOf(quest:QuestRecord):{ done:boolean; failed:boolean } {
		const starting = quest.arc.find((step) => step.verb === 'starting' && step.args.name === quest.starting);
		const writer = this.writerOf(quest);
		const orders = starting && writer && !this._ordering.has(quest) ? this.forTaker(this.blockOf(starting), quest.holders[0]).filter((step) => step.verb === 'command') : [];
		const units = orders.flatMap((order) => this.holdersOf(writer!, order.args.who).map((id) => ({ unit: this.director.character(id)!, arc: this.blockOf(order) })));
		const through = units.filter(({ unit, arc }) => !unit.runs(arc));
		const failed = this._unordered.has(quest) || through.some(({ unit }) => unit.lastResult?.status === 'failed');
		return { done: !failed && units.length > 0 && through.length === units.length, failed };
	}

	/** The starting that begins `quest` for `who` now: the first whose watch holds as it reads for them; `{}` where it has none, and begins at once. */
	private startingFor(quest:QuestRecord, who:string):{ starting?:Step } | undefined {
		const startings = quest.arc.filter((step) => step.verb === 'starting');
		if (startings.length === 0) {
			return {};
		}
		const read = this.reader(quest, who);
		const starting = startings.find((one) => one.args.when === undefined || !!read?.holds(one.args.when));
		return starting && { starting };
	}

	/**
	 * What begins `quest` for `who` in a think tick, read by `read`: its first starting that passes, a thread's drawn by
	 * its dice; `{}` where it has none (one that repeats, waiting again), and begins at once.
	 */
	private startingNow(quest:QuestRecord, read:QuestReader, who:string):{ step?:Step } | undefined {
		const startings = quest.arc.filter((step) => step.verb === 'starting');
		if (this._stories.threadOf(quest)) {
			return this._stories.startNow(quest, startings, read, who);
		}
		if (startings.length === 0) {
			return {};
		}
		const step = startings.find((gate) => gate.args.when === undefined || read.holds(gate.args.when));
		return step && { step };
	}

	/** Whether `starting` is bought, not met: it has no watch, and its block takes pay from `me`. */
	private isForSale(starting:Step):boolean {
		return starting.args.when === undefined && this.payments(this.blockOf(starting), '').some((p) => p.from === 'me');
	}

	/** What `quest` is sold for: its first starting for sale, which pays one, and how much. */
	private saleOf(quest:QuestRecord):Sale | undefined {
		const starting = quest.arc.find((step) => step.verb === 'starting' && this.isForSale(step));
		const paid = starting ? this.payments(this.blockOf(starting), quest.giver).filter((p) => p.from === 'me') : [];
		const seller = paid[0]?.to;
		if (!starting || seller === undefined || seller === 'me' || paid.some((p) => p.to !== seller)) {
			return undefined;
		}
		const price:CountMap = {};
		for (const { give } of paid) {
			for (const [thing, count] of Object.entries(give)) {
				price[thing] = (price[thing] ?? 0) + count;
			}
		}
		return { starting, seller, price };
	}

	/** What `starting` of `quest` pays as it begins for `who`. */
	private price(quest:QuestRecord, starting:Step, who:string):Payment[] {
		return this.payments(this.forTaker(this.blockOf(starting), who), quest.giver);
	}

	/**
	 * Begin `quest` for `who`, who waits on it, at `starting`: `moves` paid first, whole or not at all, then its block's
	 * other steps run; why not, where the game refused the pay. A thread's memories are pinned for its holders, and what
	 * its start gives them to remember is kept once its block ran.
	 */
	private begin(quest:QuestRecord, who:string, starting:Step | undefined, moves:readonly Payment[]):NamingText | undefined {
		const block = starting ? this.forTaker(this.blockOf(starting), who) : [];
		const settled = this.settle(quest, block, moves);
		if (!settled.ok) {
			return settled.reason ?? 'refused';
		}
		quest.waiting = (quest.waiting ?? []).filter((id) => id !== who);
		quest.holders = [...quest.holders, who];
		quest.since = this.director.time;
		const name = starting === undefined ? undefined : String(starting.args.name ?? '');
		if (name === undefined) {
			delete quest.starting;
		}
		else {
			quest.starting = name;
		}
		// Its commands given, what they ordered is `quest.done` once through.
		this._unordered.delete(quest);
		if (block.some((step) => step.verb === 'command')) {
			this._ordering.add(quest);
			void settled.ran.then((results) => {
				this._ordering.delete(quest);
				if (results.some((result, i) => result.status !== 'ok' && settled.steps[i].verb === 'command')) {
					this._unordered.add(quest);
				}
			});
		}
		if (this._stories.threadOf(quest)) {
			this._stories.begun(quest, who, name, settled.ran);
		}
		const on = quest.on;
		this.director.pushEvent({ kind: 'Quest', text: (show) => (on === undefined ? `${show(who)} began the quest ${quest.name}` : `${show(who)} took the quest ${quest.name} from ${show(on)}`), knownBy: uniq([quest.giver, who, ...on === undefined ? [] : [on]]), major: !quest.repeats && !this.isQuiet(quest), remember: true });
		this.tell({ kind: 'started', quest, ...name === undefined ? {} : { part: name } });
		return undefined;
	}

	/** `steps`, in order, each done once its watch holds while it is next; whether they are all done. */
	private advance(quest:QuestRecord, steps:Arc, prefix:string, holds:(watch:unknown)=>boolean):boolean {
		for (const [i, step] of steps.entries()) {
			if (!this.partDone(quest, step, `${prefix}${i}`, holds)) {
				return false;
			}
		}
		return true;
	}

	/** Whether `step` of `quest`, at `path`, is done now: a step by its watch, the others by their parts. */
	private partDone(quest:QuestRecord, step:Step, path:string, holds:(watch:unknown)=>boolean):boolean {
		const inner = this.blockOf(step);
		switch (step.verb) {
			case 'step':
				if (!quest.done.includes(path) && holds(step.args.until)) {
					quest.done.push(path);
					this.tell({ kind: 'step', quest, part: String(step.args.text ?? '') });
				}
				return quest.done.includes(path);
			case 'all':
				return inner.map((part, i) => this.partDone(quest, part, `${path}.${i}`, holds)).every(Boolean);
			case 'any':
				return inner.map((part, i) => this.partDone(quest, part, `${path}.${i}`, holds)).some(Boolean);
			case 'path':
				return this.advance(quest, inner, `${path}.`, holds);
			default:
				return true;
		}
	}

	/** Who runs `quest`'s blocks: its writer. */
	private writerOf(quest:QuestRecord):ArcRunner<TEntity> | undefined {
		return this.director.gamemaster(quest.writer) ?? this.director.character(quest.writer) ?? this.director.collective(quest.writer);
	}

	/**
	 * `block`, a starting's or an ending's, settled: `moves`, what it pays, whole or not at all, refused only by the
	 * game; then, paid, its other `steps` run as its writer's, `ran` once they all have.
	 */
	private settle(quest:QuestRecord, block:Arc, moves:readonly Payment[]):Outcome & { steps:Arc; ran:Promise<ArcResult[]> } {
		const paid = moves.length > 0 ? pay(this.director, moves) : { ok: true };
		const steps = paid.ok ? block.filter((s) => s.verb !== 'transfer' && s.verb !== 'give') : [];
		const writer = this.writerOf(quest);
		const ran = Promise.all(steps.map((step):Promise<ArcResult> => writer?.perform(step).catch(() => ({ status: 'failed', verb: step.verb })) ?? Promise.resolve({ status: 'failed', verb: step.verb })));
		return { ...paid, steps, ran };
	}

	/**
	 * End `quest` at `ending`, settled: what it pays, paid at once or refused by the game, and then its other steps. One
	 * that repeats counts the ending and begins again, up to its thread's `limit`; a copy taken off a board stays, ended,
	 * its endings counted into its taker's earlier one. How it ended is a fact its giver, writer and holders keep, tied to
	 * it ({@link keptInMind}), naming its taker where it has a copy per taker. A thread's memories go, and what its ending
	 * gives to remember is kept once its block ran.
	 */
	private end(quest:QuestRecord, ending:Step):void {
		const taker = quest.holders[0];
		const block = this.forTaker(this.blockOf(ending), taker);
		const payments = this.payments(block, quest.giver);
		// An escrowed reward left its payer when the quest was handed out: it is made for whom it pays.
		const paid = this.settle(quest, block, ending.args.escrow === true ? payments.map(({ to, give }) => ({ to, give })) : payments);
		// What the other escrowed endings set aside goes back, and this one's too when the game refused to pay it.
		this.refund(quest, (other) => other !== ending || !paid.ok);
		const name = String(ending.args.name ?? '');
		const said = (show:(id:string)=>string):string => (paid.ok
			? payments.map((p) => ` ${show(p.from!)} paid ${show(p.to!)} ${bundleText(p.give)}.`).join('')
			: ` ${show(quest.giver)} could not pay: ${showNamingText(paid.reason ?? 'refused', show)}.`);
		const isCopied = quest.each === true || (this.index().byName.get(quest.name)?.length ?? 0) > 1;
		const whose = (show:(id:string)=>string):string => (isCopied && taker !== undefined ? ` for ${show(taker)}` : '');
		const outcome:NamingText = (show) => `${quest.name} ended${whose(show)}: ${name}.${said(show)}`;
		const now = this.director.time;
		this.director.pushEvent({ kind: 'QuestEnded', text: outcome, knownBy: [quest.giver, ...quest.holders], major: !quest.repeats && !this.isQuiet(quest) });
		this.keepOutcome(quest, outcome, quest.holders);
		const limit = this._stories.limitOf(quest);
		const isCopy = quest.each === true && quest.on !== undefined;
		const isLast = !quest.repeats || isCopy || (limit !== undefined && (quest.tries?.runs ?? 0) >= limit);
		if (quest.repeats) {
			quest.reached = { ...quest.reached, [name]: { times: (quest.reached?.[name]?.times ?? 0) + 1, at: now } };
		}
		if (isLast) {
			quest.ended = { ending: name, at: now, ...paid.ok ? {} : { refused: paid.reason ?? 'refused' } };
		}
		if (this._stories.threadOf(quest)) {
			this._stories.ended(quest, name, taker, paid.ran);
		}
		this.tell({ kind: 'ended', quest, part: name });
		if (!isLast) {
			this.again(quest);
		}
		else if (isCopy && quest.repeats) {
			this.fold(quest);
		}
	}

	/**
	 * `outcome`, how `quest` ended, as one lasting fact its giver, writer and `holders` keep, tied to it: the event
	 * that tells it leaves none of its own, so it is kept once.
	 */
	private keepOutcome(quest:QuestRecord, outcome:NamingText, holders:readonly string[]):void {
		const now = this.director.time;
		this.writerOf(quest)?.persona.memory.add({ category: 'semantic', text: outcome, knownBy: uniq([quest.giver, quest.writer, ...holders]), quest: quest.name, timestamp: now }, now);
	}

	/** `copy`, a copy that repeats, just ended: its endings counted into its taker's copy that ended before, and it gone. */
	private fold(copy:QuestRecord):void {
		const earlier = this._quests.find((q) => q !== copy && q.name === copy.name && q.each && q.ended && isEqual(q.holders, copy.holders));
		if (!earlier) {
			return;
		}
		for (const [ending, { times, at }] of Object.entries(copy.reached ?? {})) {
			earlier.reached = { ...earlier.reached, [ending]: { times: (earlier.reached?.[ending]?.times ?? 0) + times, at } };
		}
		earlier.ended = copy.ended;
		this._quests = this._quests.filter((q) => q !== copy);
		this._changes++;
	}

	/** `quest`, which repeats, ready to begin again: one up on a board is up again, and its holders wait on it once more. */
	private again(quest:QuestRecord):void {
		Object.assign(quest, { waiting: quest.on === undefined ? [...quest.waiting ?? [], ...quest.holders] : [], holders: [], done: [] });
		delete quest.starting;
		if (this._stories.threadOf(quest)) {
			this._stories.restAgain(quest);
		}
		this._changes++;
	}

	/** `arc`, a starting's or an ending's block, with `me` as `taker`, whom it is under way for; as it is, with none. */
	private forTaker(arc:Arc, taker:string | undefined):Arc {
		const me = (word:string):string => (word === 'me' && taker !== undefined ? taker : word);
		return taker === undefined ? arc : mapArgs(arc, this.director.verbs, (text, kind) => (['id', 'expr', 'watch'].includes(kind) ? mapExpr(text, me) : text));
	}

	private drop(quest:QuestRecord):void {
		this.refund(quest, () => true);
		this._quests = this._quests.filter((q) => q !== quest);
		// The copies taken of it go on.
		this.director.pushEvent({ kind: 'QuestEnded', text: (show) => `${show(quest.giver)} took back the quest ${quest.name}.`, knownBy: [quest.giver, ...quest.holders, ...quest.waiting ?? []], major: true, remember: true });
		this.tell({ kind: 'dropped', quest });
	}

	/**
	 * `quest`, handed to `by`, given up by them: theirs no more, what its thread pinned for them forgotten, its giver
	 * told; with no one left it is for, its reward is given back and it is gone, or a story's thread ends at `givenUp`,
	 * which its giver, writer and `by` keep as its outcome.
	 */
	private giveUp(quest:QuestRecord, by:string):void {
		quest.holders = quest.holders.filter((id) => id !== by);
		quest.waiting = quest.waiting?.filter((id) => id !== by);
		if (this._stories.threadOf(quest)) {
			this._stories.forget(quest, by);
		}
		const isLast = quest.holders.length === 0 && !quest.waiting?.length;
		const isOutcome = isLast && quest.story !== undefined;
		if (isLast) {
			this.refund(quest, () => true);
		}
		if (isOutcome) {
			quest.ended = { ending: GIVEN_UP_ENDING, at: this.director.time };
		}
		else if (isLast) {
			this._quests = this._quests.filter((q) => q !== quest);
		}
		const text:NamingText = (show) => `${show(by)} gave up the quest ${quest.name}.`;
		this.director.pushEvent({ kind: 'QuestEnded', text, knownBy: [quest.giver, by], major: true, remember: !isOutcome });
		if (isOutcome) {
			this.keepOutcome(quest, text, [by]);
		}
		this.tell({ kind: 'dropped', quest });
	}

	private tell(event:QuestEvent):void {
		this._changes++;
		callEach('onQuest', this._listeners, [event], (entry) => this.director.log(entry));
	}

	/** Each open quest sold, as its seller's offer: to anyone while it is up on a board, else to each it waits on. */
	public override standingOffers():readonly Offer[] {
		return this.open().flatMap((quest) => {
			const sale = this.saleOf(quest);
			if (!sale) {
				return [];
			}
			const offer:Offer = { from: sale.seller, give: { [quest.name]: 1 }, get: sale.price };
			return this.isUp(quest) ? [offer] : (quest.waiting ?? []).map((to) => ({ ...offer, to }));
		});
	}

	/** A quest sold is this feature's to hand over, not the world's. */
	public override keepsThing(thing:string):boolean {
		return this.open().some((quest) => quest.name === thing && this.saleOf(quest) !== undefined);
	}

	/** A quest sold by one who does not sell it, other than one at a time, or to one it cannot begin for now. */
	public override refusesTransfer(move:Transfer<TEntity>, name:NameOf):string | undefined {
		const { thing, quantity = 1 } = move;
		const quest = this.keepsThing(thing) ? this.open().find((q) => q.name === thing && this.saleOf(q)) : undefined;
		if (!quest) {
			return undefined;
		}
		const sale = this.saleOf(quest)!;
		const [seller, buyer] = [this.characterAt(move.from)?.id, this.characterAt(move.to)?.id];
		if (seller !== sale.seller) {
			return `only ${name(sale.seller)} offers ${thing}`;
		}
		if (buyer === undefined || quantity !== 1) {
			return `${thing} is bought one at a time, by one`;
		}
		const claimed = this.claim(thing, buyer);
		if ('refused' in claimed) {
			return showNamingText(claimed.refused, name);
		}
		const found = this.startingFor(claimed.quest, buyer);
		return found?.starting === sale.starting ? undefined : `${thing} does not begin for ${name(buyer)} now`;
	}

	/** A quest bought only marks its buyer, so the deal's undo unmarks them: it begins as the whole deal settles. */
	public override makesTransfer(move:Transfer<TEntity>):(()=>void) | undefined {
		if (!this.keepsThing(move.thing)) {
			return undefined;
		}
		this._bought.add(move);
		return () => this._bought.delete(move);
	}

	/** Each quest bought begins for its buyer: its price was the deal, so its starting's block runs without paying again. */
	public override dealSettled(moves:readonly Transfer<TEntity>[]):void {
		for (const move of moves.filter((one) => this._bought.delete(one))) {
			const buyer = this.characterAt(move.to)!.id;
			const claimed = this.claim(move.thing, buyer);
			const taken = 'quest' in claimed ? this.takeUp(claimed.quest, buyer) : claimed;
			const sale = 'quest' in taken ? this.saleOf(taken.quest) : undefined;
			if ('quest' in taken && sale) {
				this.begin(taken.quest, buyer, sale.starting, []);
			}
		}
	}

	/** The character whose body `entity` is. */
	private characterAt(entity:TEntity | undefined):Character<TEntity> | undefined {
		const world = this.director.world;
		return entity === undefined ? undefined : this.director.characters().find((character) => world?.find(character.id) === entity);
	}

	/** What the records give ({@link QuestIndex}), built again after they changed. */
	private index():QuestIndex {
		if (this._index?.at === this._changes) {
			return this._index;
		}
		const byName = new Map<string, QuestRecord[]>();
		const kits = new Map<string, Partial<Kit>[]>();
		const wired = new Map<string, Set<string>>();
		for (const quest of this._quests) {
			getOrAdd(byName, quest.name, () => []).push(quest);
			if (quest.kit && !quest.ended) {
				quest.holders.forEach((holder) => getOrAdd(kits, holder, () => []).push(quest.kit!));
			}
			for (const name of this.getPrerequisites(quest)) {
				getOrAdd(wired, quest.name, () => new Set()).add(name);
				getOrAdd(wired, name, () => new Set()).add(quest.name);
			}
		}
		const bindings = Object.fromEntries([...byName.keys()].filter((name) => !this.director.character(name)).map((name):[string, ExprVal] => [name, { kind: 'string', value: name }]));
		const underWay = this._quests.filter((quest) => !quest.ended && quest.holders.length > 0);
		const live = new Map<QuestRecord, readonly string[]>();
		this._index = { at: this._changes, byName, kits, bindings, underWay, wired, live };
		// Read once the records by name are in place: the wires ask them.
		for (const quest of this._quests.filter((q) => !q.ended)) {
			const free = (quest.waiting ?? []).filter((who) => !this._stories.isBehindWires(quest, who));
			if (quest.holders.length > 0 || free.length > 0) {
				live.set(quest, free);
			}
		}
		return this._index;
	}

	/** The kits of the threads under way for `runner`. */
	public override getGrantedKits(runner:ArcRunner<TEntity>):readonly Partial<Kit>[] {
		return this.index().kits.get(runner.id) ?? [];
	}

	/**
	 * The records of quest `name` a wire asks of: those `who` hold or wait on, where given; else, where it has a copy
	 * per taker, those of `asker`, or every one where `asker` gave or wrote it; else every one, as a quest the whole
	 * world shares.
	 */
	private recordsFor(name:string, who:readonly string[] | undefined, asker:string):QuestRecord[] {
		const named = this.index().byName.get(name) ?? [];
		const isOf = (ids:readonly string[]) => (q:QuestRecord):boolean => ids.every((id) => q.holders.includes(id) || !!q.waiting?.includes(id));
		if (who !== undefined) {
			return named.filter(isOf(who));
		}
		const isCopied = named.length > 1 || named.some((q) => q.each);
		return !isCopied || named.some((q) => q.writer === asker || q.giver === asker) ? named : named.filter(isOf([asker]));
	}

	/**
	 * How often the records of `name` the wire asks of reached `ending`, and when last; where it names none, any ending
	 * but `givenUp`, which a quest's holder reaches by giving it up, not by doing it.
	 */
	private endedOf(name:string, ending:string | undefined, who:readonly string[] | undefined, asker:string):{ times:number; at?:number } {
		const isAsked = (one:string):boolean => (ending === undefined ? one !== GIVEN_UP_ENDING : one === ending);
		const reached = this.recordsFor(name, who, asker).flatMap((q) => (q.reached
			? Object.entries(q.reached).filter(([one]) => isAsked(one)).map(([, r]) => r)
			: q.ended && isAsked(q.ended.ending) ? [{ times: 1, at: q.ended.at }] : []));
		return { times: sum(reached.map((r) => r.times)), ...reached.length > 0 ? { at: Math.max(...reached.map((r) => r.at)) } : {} };
	}

	/**
	 * `hasEnded(who?, quest, ending?)`: whether quest `quest` ended (at `ending`), for `who` where given; a quest that
	 * repeats has once it ever reached it. `timesEnded("A.x", "B", …)`: how often, all told. `hasEndedInOrder("A.x",
	 * "B.y", …)`: whether each ended, no earlier than the one before. With no `who`, a quest with a copy per taker is
	 * asked of `asker`.
	 */
	private endedFunctions(asker:string):{ [name:string]:NativeFn } {
		const word = (value:ExprVal | undefined):string => (value?.kind === 'string' ? value.value : value?.kind === 'entity' ? value.value.id : '');
		const isWho = (value:ExprVal | undefined):boolean => value?.kind === 'entity' || value?.kind === 'list';
		const of = (value:ExprVal):{ times:number; at?:number } => {
			const { thread, ending } = wireOf(word(value));
			return this.endedOf(thread, ending, undefined, asker);
		};
		return {
			hasEnded: (args) => {
				const [who, quest, ending] = args.length >= 3 || isWho(args[0]) ? args : [undefined, ...args];
				const named = word(quest);
				const wire = ending === undefined ? wireOf(named) : { thread: named, ending: word(ending) };
				return { kind: 'bool', value: this.endedOf(wire.thread, wire.ending, who === undefined ? undefined : idsInVal(who), asker).times > 0 };
			},
			timesEnded: (args) => ({ kind: 'number', value: sum(args.map((arg) => of(arg).times)) }),
			hasEndedInOrder: (args) => {
				const ats = args.map((arg) => of(arg).at);
				return { kind: 'bool', value: ats.every((at, i) => at !== undefined && (i === 0 || at >= ats[i - 1]!)) };
			},
		};
	}

	/**
	 * `isOnQuest(who, quest)`: whether quest `quest` is under way for `who` (each of a list), read from its `holders`;
	 * `isOnQuest(quest)` asks it of `runner` itself. `hasEnded`, `timesEnded` and `hasEndedInOrder` read how quests
	 * ended. Every quest's name reads as itself.
	 */
	public override watchKernels(runner:ArcRunner<TEntity>):WatchKernels {
		return { bindings: this.index().bindings, functions: this.questFunctions(runner.id) };
	}

	/** The watch functions that read quests ({@link watchKernels}), `asker` asking: whom `isOnQuest(quest)` asks of. */
	private questFunctions(asker:string):{ [name:string]:NativeFn } {
		return {
			...this.endedFunctions(asker),
			isOnQuest: (args) => {
				const [who, quest] = args.length > 1 ? args : [undefined, args[0]];
				const name = quest?.kind === 'string' ? quest.value : quest?.kind === 'entity' ? quest.value.id : '';
				return { kind: 'bool', value: this.isOnQuest(name, who === undefined ? [asker] : idsInVal(who)) };
			},
		};
	}

	/** Whether quest `name` is under way for each of `ids`, read from its open records' `holders`. */
	private isOnQuest(name:string, ids:readonly string[]):boolean {
		const holders = (this.index().byName.get(name) ?? []).filter((q) => !q.ended).flatMap((q) => q.holders);
		return ids.length > 0 && ids.every((id) => holders.includes(id));
	}

	/**
	 * Whether `quest` is one `ids` have to do with: they give, hold or wait on it, it is up on one of them, they wrote it
	 * as it is up on a board or as a story's thread they follow, or it is up on a board `reads` says they read.
	 */
	private concerns(quest:QuestRecord, ids:readonly string[], reads:(id:string, board:string)=>boolean):boolean {
		const has = (list:readonly string[] | undefined):boolean => !!list?.some((id) => ids.includes(id));
		return ids.includes(quest.giver) || has(quest.holders) || has(quest.waiting) || (quest.on !== undefined && ids.includes(quest.on))
			|| (ids.includes(quest.writer) && (quest.story !== undefined || this.isUp(quest))) || (this.isUp(quest) && ids.some((id) => reads(id, quest.on!)));
	}

	/**
	 * The open quests `mind` gives, holds or waits on, and those up on a board it is by: a row each, those under way
	 * first, the latest begun first, then those that wait on no other quest, up to `rows`; the rest are counted. Copies of one taken by others than `mind` are one row. One sold that is under way
	 * for no one shows as its seller's offer instead, but to its giver. Then the stories it may ask a judge to start.
	 */
	public override promptPart(mind:Mind<TEntity>):PromptPart | undefined {
		const ids = mind.thinksFor();
		const { watches } = internalsOf(this.director);
		const isOffer = (q:QuestRecord):boolean => q.holders.length === 0 && this.saleOf(q) !== undefined && !ids.includes(q.giver) && !ids.includes(q.writer);
		const open = this._quests.filter((q) => !q.ended && !isOffer(q) && this.concerns(q, ids, (id, board) => watches.isBy(id, board)));
		const isOthers = (q:QuestRecord):boolean => !this.isUp(q) && ![...q.holders, ...q.waiting ?? []].some((id) => ids.includes(id));
		const rows = [...groupBy(open, (q) => (isOthers(q) ? q.name : q)).values()];
		const shown = [...sortBy(rows.filter(([q]) => q.holders.length > 0), ([q]) => q.since, 'desc'), ...rows.filter(([q]) => q.holders.length === 0 && !this._stories.waitsOnWires(q))].slice(0, this._rows);
		const startable = this._stories.getStartable(mind.owner);
		const lines = [
			...shown.map((copies) => this.line(copies, mind, ids)),
			...rows.length > shown.length ? [`(and ${rows.length - shown.length} more)`] : [],
			...startable.length > 0 ? [`Stories a judge may start (start_story): ${listed(startable, this._rows)}.`] : [],
		];
		return lines.length > 0 ? { quests: lines.join('\n') } : undefined;
	}

	/**
	 * Each memory tied to a quest that has ended (`MemoryRecord.quest`) while a quest wired to it, either way
	 * ({@link getPrerequisites}), is under way: what a story's threads wait on and what waits on them. A quest with a copy
	 * per taker counts through `mind`'s own copies, as `hasEnded` asks them.
	 */
	public override keptInMind(mind:Mind<TEntity>):((record:MemoryRecord)=>boolean) | undefined {
		const ids = mind.thinksFor();
		const { underWay, wired } = this.index();
		const own = (name:string):QuestRecord[] => uniq(ids.flatMap((id) => this.recordsFor(name, undefined, id)));
		const held = new Set<string>();
		for (const quest of underWay.filter((q) => wired.has(q.name) && own(q.name).includes(q))) {
			for (const name of wired.get(quest.name)!) {
				if (!held.has(name) && own(name).some((q) => q.ended || q.reached)) {
					held.add(name);
				}
			}
		}
		return held.size === 0 ? undefined : (record) => record.quest !== undefined && held.has(record.quest);
	}

	/**
	 * One quest as `mind` reads it, its `copies` taken by others one row: `- FetchFlour, from Mira: Bring two Flour.
	 * Next: Buy two Flour. Ends: done when me is near Mira → Mira pays you 5 gold; late when quest.seconds > 600.` Each
	 * starting and ending shows its watch, or how else it passes: by chance, if a judge allows, or by its writer's word;
	 * the startings show while it is under way for no one. A thread's holder reads what its kit grants.
	 */
	private line(copies:readonly QuestRecord[], mind:Mind<TEntity>, ids:readonly string[]):string {
		const [quest] = copies;
		const isUp = this.isUp(quest);
		const first = copies.length === 1 ? quest.holders[0] : undefined;
		const holds = quest.holders.some((id) => ids.includes(id));
		const waits = !!quest.waiting?.some((id) => ids.includes(id));
		// `me` is its one holder, the mind where it waits on it, or the one it waits on.
		const taker = first ?? (waits ? ids[0] : copies.length === 1 && quest.waiting?.length === 1 ? quest.waiting[0] : undefined);
		const show = (id:string):string => (id === 'me' ? (taker !== undefined ? show(taker) : isUp ? 'who takes it' : 'whom it is for') : ids.includes(id) ? 'you' : mind.nameOf(id));
		const isOwn = (holds || waits) && ids.includes(quest.giver);
		const whom = uniq(copies.flatMap((q) => [...q.holders, ...q.waiting ?? []]));
		const whose = isUp ? `up on ${show(quest.on!)} for the taking, from ${show(quest.giver)}` : isOwn ? 'yours' : holds || waits ? `from ${show(quest.giver)}` : `for ${whom.length > MOST_TAKERS ? listed(whom.map(show), MOST_TAKERS) : whom.map(show).join(' and ')}`;
		const limit = this._stories.limitOf(quest);
		const run = limit === undefined || !quest.tries || copies.length > 1 ? '' : ` (${Math.max(1, quest.tries.runs)} of ${limit})`;
		const count = copies.length > 1 ? ` (${copies.length} copies)` : '';
		const next = this.nextOf(quest, quest.arc.filter((step) => step.verb !== 'ending' && step.verb !== 'starting'), '');
		// A watch reads from its taker's view: its `me` is that taker, by name to anyone else.
		const names = namesOf(mind.persona.names);
		const watch = (when:unknown):string => mapExpr(String(when), (word) => (word === 'me' && taker !== undefined && !ids.includes(taker) ? mind.nameOf(taker) : names(word)));
		const isYours = (id:string | undefined):boolean => id !== undefined && (id === mind.id || ids.includes(id) || (id === 'me' && taker !== undefined && ids.includes(taker)));
		const word = isYours(quest.writer) ? 'your' : `${show(quest.writer)}'s`;
		const parts = (verb:string):string[] => quest.arc.filter((step) => step.verb === verb).map((part) => {
			const pays = this.payments(this.blockOf(part), quest.giver).map((p) => `${show(p.from ?? '')} ${isYours(p.from) ? 'pay' : 'pays'} ${show(p.to ?? '')} ${bundleText(p.give)}`);
			const name = String(part.args.name);
			const gate = this._stories.gateOf(quest, name);
			const how = part.args.when === 'false' ? [`by ${word} word`] : [];
			const drawn = gate?.chance !== undefined ? ['by chance'] : gate?.judge !== undefined ? ['if a judge allows'] : [];
			const when = part.args.when === undefined || part.args.when === 'true' || part.args.when === 'false' ? name : `${name} when ${watch(part.args.when)}`;
			const at = [when, ...how, ...drawn].join(', ');
			return pays.length > 0 ? `${at} → ${pays.join(', ')}` : at;
		});
		const starts = quest.holders.length === 0 ? parts('starting') : [];
		const kit = holds && quest.kit ? ` Kit: ${kitText(quest.kit)}.` : '';
		return `- ${quest.name}${count}, ${whose}${run}: ${quest.text}.${next ? ` Next: ${next}.` : ''}${starts.length > 0 ? ` Starts: ${starts.join('; ')}.` : ''}${kit} Ends: ${parts('ending').join('; ')}.`;
	}

	/** What is next of `steps`, which start at `prefix`: the first not done, in its own words. */
	private nextOf(quest:QuestRecord, steps:Arc, prefix:string):string | undefined {
		return steps.map((step, i) => this.nextAt(quest, step, `${prefix}${i}`)).find(Boolean);
	}

	/** What is next of `step` at `path`: a step not done, its words; of alternatives, each one's next, or-joined. */
	private nextAt(quest:QuestRecord, step:Step, path:string):string | undefined {
		const inner = this.blockOf(step);
		switch (step.verb) {
			case 'step':
				return quest.done.includes(path) ? undefined : String(step.args.text ?? '');
			case 'path':
				return this.nextOf(quest, inner, `${path}.`);
			case 'all':
			case 'any':
				return inner.map((part, i) => this.nextAt(quest, part, `${path}.${i}`)).filter(Boolean).join(step.verb === 'any' ? ', or ' : '; ') || undefined;
			default:
				return undefined;
		}
	}

	/**
	 * The quests `mind`'s characters give or hold whose name or text holds what `recall` asks: rows beside memory's, at
	 * most `rows` of them, and a count of the rest.
	 */
	public override recalled(mind:Mind<TEntity>, args:unknown):{ rows:readonly string[] } | undefined {
		const query = typeof(args as { query?:unknown })?.query === 'string' ? (args as { query:string }).query.toLowerCase().trim() : '';
		const ids = mind.thinksFor();
		// One it has seen the board of, it can call to mind.
		const known = (id:string, board:string):boolean => internalsOf(mind.persona.memory).tagged(seenTag(board)).length > 0 || internalsOf(this.director).watches.isBy(id, board);
		const found = this._quests.filter((q) => this.concerns(q, ids, known) && (!query || `${q.name} ${q.text}`.toLowerCase().includes(query)));
		const rows = found.slice(0, this._rows).map((q) => (q.ended ? `Quest ${q.name}: ${q.text}; it ended: ${q.ended.ending}` : this.line([q], mind, ids).slice(2)));
		const more = found.length > rows.length ? [`and ${found.length - rows.length} more quests: recall one by name`] : [];
		return rows.length > 0 ? { rows: [...rows, ...more] } : undefined;
	}

	/** `quest` makes the quest it names, which `drop_quest` after it may take back. */
	public override isMaking({ verb, args }:Step, name:string):boolean {
		return verb === 'quest' && args.name === name;
	}

	/** `quest`, as its watches read it (`quest.seconds`), every quest's name, and every thread's of a story added. */
	public override isKnown(name:string):boolean {
		return name === 'quest' || this._quests.some((q) => q.name === name) || this._stories.hasThread(name);
	}

	// ---- Stories ----

	/**
	 * Adds `story` under its name, at every boot, as verbs and watches are: its named conditions become the game's
	 * watches, asked as its gamemaster sees the world, and each of its characters the director does not have is added
	 * (with `options.addCharacter` where the game adds its own), the names in their texts read into ids. Throws with
	 * every problem {@link storyProblems} finds that is no advice. A name given again replaces that story; over a loaded
	 * game, the threads it has not begun follow the file.
	 */
	public addStory(story:Story, options:StoryOptions = {}):this {
		this._stories.add(story, options);
		return this;
	}

	/** The stories added, by name. */
	public get stories():ReadonlyMap<string, Story> {
		return this._stories.stories;
	}

	/**
	 * Starts story `name` through its gamemaster: its threads with no start begin, the rest wait, and none of those
	 * waiting is news to anyone. Once per new game: a loaded save holds its threads. Again, it starts over: its threads'
	 * records go first; what they gave stays. `ended` rules those threads at those endings at once, in wire order.
	 */
	public startStory(name:string, start:StoryStart = {}):this {
		this._stories.start(name, start);
		return this;
	}

	/** Story `name` taken out of play: its threads' records go, and so does the story. What they gave stays. */
	public removeStory(name:string):this {
		this._stories.remove(name);
		return this;
	}

	/**
	 * Where each thread of story `name` stands, by name: under way, ended (how, and how often each ending), waiting, or
	 * missed. `who` reads only their copies.
	 */
	public getStanding(name:string, who?:string):{ [thread:string]:ThreadStanding } {
		return this._stories.getStanding(name, who);
	}

	/**
	 * The game's own hand: passes the start or ending `gate` of open quest `thread` now, whatever its watch, dice or
	 * judge, for `who` where given. A start begins it, running its block; an ending ends it, a waiting one passed over.
	 */
	public rule(thread:string, gate:string, who?:string):this {
		this._stories.rule(thread, gate, who);
		return this;
	}

	/** Every story with records follows its file, once the runners are rebuilt from a save. */
	public override runnersWired():void {
		this._stories.followAll();
	}

	/** Whether `quest` begins and ends as no news that wakes anyone: a thread no player is shown that is not its gamemaster's own. */
	private isQuiet(quest:QuestRecord):boolean {
		return quest.story !== undefined && quest.narrative === undefined && !quest.holders.includes(quest.writer);
	}

	public override toJSON():QuestsJSON {
		const quests = this._quests.map((quest) => ({ ...quest, ended: quest.ended && { ...quest.ended, refused: quest.ended.refused === undefined ? undefined : showNamingText(quest.ended.refused) } }));
		return { quests, waitsUntil: this._stories.waitsUntil() };
	}

	public override load(json:JsonValue | undefined):void {
		const saved = isRecord(json) ? json : {};
		this._quests = structuredClone(readList(saved.quests, isQuestRecord));
		this._stories.loaded(isRecord(saved.waitsUntil) ? saved.waitsUntil : {});
		this._changes++;
	}
}

/** `words`, at most `most` of them and a count of the rest: `Ada, Bo, Cy and 34 more`. */
function listed(words:readonly string[], most:number):string {
	return words.length > most ? `${words.slice(0, most).join(', ')} and ${words.length - most} more` : words.join(', ');
}

/** A kit as a quest row says it: `spawn (Bandit, Rockslide), command, tune (river_level, wind)`. */
function kitText(kit:StoryKit):string {
	const verbs = uniq([...kit.verbs ?? [], ...kit.dials?.length ? ['tune'] : []]);
	return verbs.map((verb) => (verb === 'spawn' && kit.kinds?.length ? `spawn (${kit.kinds.join(', ')})` : verb === 'tune' && kit.dials?.length ? `tune (${kit.dials.join(', ')})` : verb)).join(', ');
}

/** Whether `v` reads as a saved {@link QuestRecord}: its fields, and an ending's, of the kinds they are. */
function isQuestRecord(v:unknown):v is QuestRecord {
	const words = (list:unknown):boolean => Array.isArray(list) && list.every((one) => typeof one === 'string');
	return isRecord(v) && [v.name, v.giver, v.text, v.writer].every((one) => typeof one === 'string') && words(v.holders) && words(v.done) && typeof v.since === 'number' && isArc(v.arc)
		&& (v.waiting === undefined || words(v.waiting)) && [v.on, v.starting, v.story, v.narrative].every((one) => one === undefined || typeof one === 'string') && [v.each, v.repeats].every((one) => one === undefined || typeof one === 'boolean')
		&& [v.kit, v.reached, v.rules].every((one) => one === undefined || isRecord(one)) && (v.tries === undefined || (isRecord(v.tries) && typeof v.tries.seed === 'number' && words(v.tries.passedOver)))
		&& (v.ended === undefined || (isRecord(v.ended) && typeof v.ended.ending === 'string' && typeof v.ended.at === 'number' && (v.ended.refused === undefined || typeof v.ended.refused === 'string')));
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/** {@link QuestsFeature}: `withQuests({ refusesGivingUp, rows })`, then `getQuests()!.onQuest((event) => …)` for the HUD. */
		withQuests(options?:QuestsOptions):this;
		getQuests():QuestsFeature<TEntity> | undefined;
	}
}
export function withQuests<TEntity>(this:ArcDirector<TEntity>, options:QuestsOptions = {}):ArcDirector<TEntity> {
	return this.configureFeature(QuestsFeature<TEntity>, () => new QuestsFeature<TEntity>(), (feature) => feature.configure(options));
}

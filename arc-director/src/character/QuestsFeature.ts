import { goTo, isByCharacter } from '../director/calls.js';
import { Character } from './Character.js';
import { Channel } from '../arc/Channel.js';
import { internalsOf } from '../internals.js';
import { watchIsTrue } from '../arc/run.js';
import { isArc, mapArgs, type Arc, type ArcResult, type CountMap, type Step } from '../arc/arc-types.js';
import type { VerbArgMap, VerbDef } from '../arc/stock-verbs.js';
import { callEach, type RunnerCall } from '../director/director-types.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import { Feature, type FeatureTick, type PromptPart, type WatchKernels } from '../director/Feature.js';
import { watchProblem } from '../director/Watches.js';
import { idsInVal } from '../collective/who.js';
import { evaluate, namesIn } from '../expr/eval.js';
import { Names, type Catalog, type ExprVal } from '../expr/expr-types.js';
import { dummyEntity } from '../expr/natives.js';
import { isRecord, readList, type JsonValue } from '../json.js';
import { mapExpr, namesOf } from '../mind/ids.js';
import type { Mind } from '../mind/mind.js';
import { seenTag } from '../mind/MindMemory.js';
import { pay } from '../world/deal.js';
import { bundleText, type Offer } from '../world/offers.js';
import type { Outcome, Transfer } from '../world/world-types.js';
import type { ArcRunner } from './arc-runner.js';
import { Gamemaster } from './Gamemaster.js';
import { showNamingText, writtenText, type NameOf, type NamingText } from './text-with-ids.js';
import { range, uniq } from '../utils/collections.js';

/** What stands in a step's block, an `all`'s, an `any`'s or a `path`'s: steps, and more of those blocks. */
const STEP_PARTS = ['step', 'all', 'any', 'path'];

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
	starting: { args: { name: 'string', when: 'watch?', arc: { kind: 'arc?', isProgram: true } }, help: 'begins it for whom it is for once its watch holds, or at once, and runs its block, its transfer paid first; with no watch, a transfer from me is its price: it begins as it is bought' },
} as const satisfies { [verb:string]:VerbDef };

/** The quest verbs (`withQuests`): the block verb, whose block holds its parts, and dropping one. */
export const QUEST_VERB_DEFS = {
	quest: { args: { name: 'string', for: 'expr?', text: 'text', giver: 'id?', on: 'id?', each: 'bool?', repeats: 'bool?', arc: { kind: 'arc', parts: QUEST_PARTS } }, help: 'gives a quest: its steps, startings and endings in its block; the first ending whose watch holds ends it and runs its own block; me in those blocks is whom it is for; on=a board instead of for= puts it up there for whoever takes it (each=true: for everyone who does), and a quest bought with neither is up on whom its price goes to; repeats=true: it can begin again once it ends, as one that is bought does unless repeats=false; isOnQuest(who, quest): whether it is under way for them', channels: Channel.None, impact: 0.3 },
	drop_quest: { args: { name: 'string' }, help: 'takes back a quest you gave, puts one you took back on its board, or gives up one you were given', channels: Channel.None },
} as const satisfies { [verb:string]:VerbDef };

/** `take_quest`, for whoever has a body to go to the board. */
const TAKE_QUEST_DEF = { args: { name: 'string' }, help: 'goes to the board a quest is up on and takes it', seen: 'taking a quest' } as const satisfies VerbDef;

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
}

/**
 * What `onQuest` hears: a quest handed out or put up, one begun for someone (taken off a board, bought, or its starting
 * holding), a step done, one ended (paid or not), one dropped.
 */
export interface QuestEvent {
	kind:'posted' | 'started' | 'step' | 'ended' | 'dropped';
	quest:QuestRecord;
	/** The step done (`step`), the starting that began it (`started`), or the ending reached (`ended`). */
	part?:string;
}

/** A payment a starting's or an ending's block makes, by id; `me` already its taker. */
interface Payment {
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
 * whether what its starting commanded is done, so a time limit or a finished job is an ending. Every mind of its giver
 * and holders sees it in its prompt.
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
	// A character a mind thinks for (an NPC) keeps what it was handed; one the game drives itself (the player's) may give it up.
	private _refusesGivingUp:(givingUp:QuestGivingUp, name:NameOf)=>string | undefined = ({ quest, by }, name) => (this.director.character(by)?.mind === undefined ? undefined : `you cannot give up ${quest.name}: only ${name(quest.giver)} can take it back`);

	/** Takes the game's settings, each one given replacing what it had. */
	public configure({ refusesGivingUp }:QuestsOptions):this {
		this._refusesGivingUp = refusesGivingUp ?? this._refusesGivingUp;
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
		});
	}

	/** One put up on a thing is put there by hand: whoever has a body goes to it. */
	public override getRequiredChannels(runner:ArcRunner<TEntity>, step:Step):readonly Channel[] {
		return step.verb === 'quest' && step.args.on && runner.embodied ? [Channel.Body] : [];
	}

	/** `quest` hands one out or puts it up, `drop_quest` takes one back, puts one back up, or gives one up where the game lets it. */
	private async run(call:RunnerCall<TEntity>):Promise<ArcResult> {
		const { verb, args, runner } = call;
		const name = typeof args.name === 'string' ? args.name : '';
		if (verb === 'quest') {
			const there = typeof args.on === 'string' && args.on && isByCharacter(call) ? await goTo(call, args.on) : undefined;
			return there && there.status !== 'ok' ? { ...there, verb } : this.post(runner, args);
		}
		const by = runner.voice.id;
		const isFor = (q:QuestRecord):boolean => q.holders.includes(by) || !!q.waiting?.includes(by);
		const open = this.open().filter((q) => q.name === name);
		const mine = open.filter((q) => q.writer === runner.id || q.giver === by);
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
		const copy:QuestRecord = { ...up, holders: [], waiting: [who], since: this.director.time, arc: structuredClone(up.arc), done: [] };
		const set = this.setAside(copy, 1);
		if (set) {
			return { refused: set };
		}
		this._quests.push(copy);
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

	/** Hand out a quest `runner` wrote, or put it up, or why not. */
	private post(runner:ArcRunner<TEntity>, args:{ [arg:string]:unknown }):ArcResult {
		const fail = (reason:NamingText):ArcResult => ({ status: 'failed', verb: 'quest', reason });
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
		const broken = this.watchesOf(arc).map((watch) => watchProblem(watch, this.view(draft, named[0]))).find(Boolean);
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
		for (const quest of handed) {
			const whom = [...quest.holders, ...quest.waiting ?? []];
			this.director.pushEvent({ kind: 'Quest', text: (show) => (on === undefined ? `${show(giver)} gave ${whom.map(show).join(' and ')} the quest ${name}: ${text}` : `${show(giver)} put up the quest ${name} on ${show(on)}: ${text}`), knownBy: [giver, ...whom], major: !repeats, remember: true });
			this.tell({ kind: 'posted', quest });
		}
		return { status: 'ok', verb: 'quest' };
	}

	/** Who `who` names, as `runner` sees them: one id, or an expression that picks characters. */
	private holdersOf(runner:ArcRunner<TEntity>, who:unknown):string[] {
		const word = typeof who === 'string' ? who.trim() : '';
		if (this.director.character(word)) {
			return [word];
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
	 * Each open quest moves on as its holders see the world: begun for those it waits on whose starting holds (one sold
	 * waits to be bought), then steps done, and the first ending whose watch holds.
	 */
	public override beforeThoughts({ think }:FeatureTick):void {
		if (!think) {
			return;
		}
		for (const quest of this.open()) {
			for (const who of [...quest.waiting ?? []]) {
				const found = this.startingFor(quest, who);
				if (found?.starting && !this.isForSale(found.starting)) {
					this.begin(quest, who, found.starting, this.price(quest, found.starting, who));
				}
			}
			const catalog = quest.holders.length > 0 ? this.view(quest) : undefined;
			if (!catalog) {
				continue;
			}
			const holds = (watch:unknown):boolean => typeof watch === 'string' && watchIsTrue(watch, catalog);
			this.advance(quest, quest.arc.filter((step) => step.verb !== 'ending' && step.verb !== 'starting'), '', holds);
			const ending = quest.arc.find((step) => step.verb === 'ending' && holds(step.args.when));
			if (ending) {
				this.end(quest, ending);
			}
		}
	}

	/** The quests still open. */
	private open():QuestRecord[] {
		return this._quests.filter((quest) => !quest.ended);
	}

	/**
	 * What a quest's watches read: `who`'s view (its first holder's, else the first it waits on), with `quest` bound: its
	 * `seconds`, and whether what its starting commanded is `done` or `failed`.
	 */
	private view(quest:QuestRecord, who:string | undefined = quest.holders[0] ?? quest.waiting?.[0]):Catalog | undefined {
		const holder = who === undefined ? undefined : this.director.character(who);
		const base = holder && this.director.catalogOf(holder);
		if (!base) {
			return undefined;
		}
		const names = new Names(base.names);
		const { done, failed } = this.orderOf(quest);
		names.set('quest', { kind: 'entity', value: dummyEntity('quest', { fields: {
			seconds: { kind: 'number', value: Math.max(0, this.director.time - quest.since) },
			done: { kind: 'bool', value: done },
			failed: { kind: 'bool', value: failed },
		} }) });
		return { ...base, names };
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

	/** The starting that begins `quest` for `who` now: the first whose watch holds from their view; `{}` where it has none, and begins at once. */
	private startingFor(quest:QuestRecord, who:string):{ starting?:Step } | undefined {
		const startings = quest.arc.filter((step) => step.verb === 'starting');
		if (startings.length === 0) {
			return {};
		}
		const catalog = this.view(quest, who);
		const starting = startings.find((one) => one.args.when === undefined || (catalog !== undefined && typeof one.args.when === 'string' && watchIsTrue(one.args.when, catalog)));
		return starting && { starting };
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
	 * other steps run; why not, where the game refused the pay.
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
		const on = quest.on;
		this.director.pushEvent({ kind: 'Quest', text: (show) => (on === undefined ? `${show(who)} began the quest ${quest.name}` : `${show(who)} took the quest ${quest.name} from ${show(on)}`), knownBy: uniq([quest.giver, who, ...on === undefined ? [] : [on]]), major: !quest.repeats, remember: true });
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

	/** End `quest` at `ending`, settled: what it pays, paid at once or refused by the game, and then its other steps. One that repeats begins again. */
	private end(quest:QuestRecord, ending:Step):void {
		const block = this.forTaker(this.blockOf(ending), quest.holders[0]);
		const payments = this.payments(block, quest.giver);
		// An escrowed reward left its payer when the quest was handed out: it is made for whom it pays.
		const paid = this.settle(quest, block, ending.args.escrow === true ? payments.map(({ to, give }) => ({ to, give })) : payments);
		// What the other escrowed endings set aside goes back, and this one's too when the game refused to pay it.
		this.refund(quest, (other) => other !== ending || !paid.ok);
		const name = String(ending.args.name ?? '');
		const said = (show:(id:string)=>string):string => (paid.ok
			? payments.map((p) => ` ${show(p.from!)} paid ${show(p.to!)} ${bundleText(p.give)}.`).join('')
			: ` ${show(quest.giver)} could not pay: ${showNamingText(paid.reason ?? 'refused', show)}.`);
		this.director.pushEvent({ kind: 'QuestEnded', text: (show) => `${quest.name} ended: ${name}.${said(show)}`, knownBy: [quest.giver, ...quest.holders], major: !quest.repeats, remember: true });
		if (!quest.repeats) {
			quest.ended = { ending: name, at: this.director.time, ...paid.ok ? {} : { refused: paid.reason ?? 'refused' } };
		}
		this.tell({ kind: 'ended', quest, part: name });
		if (quest.repeats) {
			this.again(quest);
		}
	}

	/** `quest`, which repeats, ready to begin again: a copy is gone, one up on a board is up again, and its holders wait on it once more. */
	private again(quest:QuestRecord):void {
		if (quest.each && quest.on !== undefined) {
			this._quests = this._quests.filter((q) => q !== quest);
			return;
		}
		Object.assign(quest, { waiting: quest.on === undefined ? [...quest.waiting ?? [], ...quest.holders] : [], holders: [], done: [] });
		delete quest.starting;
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

	/** `quest`, handed to `by`, given up by them: theirs no more, its giver told; with no one left it is for, it is gone, its reward given back. */
	private giveUp(quest:QuestRecord, by:string):void {
		quest.holders = quest.holders.filter((id) => id !== by);
		quest.waiting = quest.waiting?.filter((id) => id !== by);
		if (quest.holders.length === 0 && !quest.waiting?.length) {
			this.refund(quest, () => true);
			this._quests = this._quests.filter((q) => q !== quest);
		}
		this.director.pushEvent({ kind: 'QuestEnded', text: (show) => `${show(by)} gave up the quest ${quest.name}.`, knownBy: [quest.giver, by], major: true, remember: true });
		this.tell({ kind: 'dropped', quest });
	}

	private tell(event:QuestEvent):void {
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

	/**
	 * `isOnQuest(who, quest)`: whether quest `quest` is under way for `who` (each of a list), read from its `holders`;
	 * `isOnQuest(quest)` asks it of `runner` itself. Every quest's name reads as itself.
	 */
	public override watchKernels(runner:ArcRunner<TEntity>):WatchKernels {
		const named = uniq(this._quests.map((q) => q.name)).filter((name) => !this.director.character(name));
		return {
			bindings: Object.fromEntries(named.map((name):[string, ExprVal] => [name, { kind: 'string', value: name }])),
			functions: { isOnQuest: (args) => {
				const [who, quest] = args.length > 1 ? args : [undefined, args[0]];
				const name = quest?.kind === 'string' ? quest.value : quest?.kind === 'entity' ? quest.value.id : '';
				const holders = this.open().filter((q) => q.name === name).flatMap((q) => q.holders);
				const ids = who === undefined ? [runner.id] : idsInVal(who);
				return { kind: 'bool', value: ids.length > 0 && ids.every((id) => holders.includes(id)) };
			} },
		};
	}

	/**
	 * Whether `quest` is one `ids` have to do with: they give, hold, wait on or wrote it, it is up on one of them, or it
	 * is up on a board `reads` says they read.
	 */
	private concerns(quest:QuestRecord, ids:readonly string[], reads:(id:string, board:string)=>boolean):boolean {
		const has = (list:readonly string[] | undefined):boolean => !!list?.some((id) => ids.includes(id));
		return ids.includes(quest.giver) || has(quest.holders) || has(quest.waiting) || (quest.on !== undefined && ids.includes(quest.on))
			|| (this.isUp(quest) && (ids.includes(quest.writer) || ids.some((id) => reads(id, quest.on!))));
	}

	/**
	 * The open quests `mind` gives, holds or waits on, and those up on a board it is by, a line each: whose, what, what
	 * is next, and how each starting and ending pays. One sold that is under way for no one shows as its seller's offer
	 * instead, but to its giver.
	 */
	public override promptPart(mind:Mind<TEntity>):PromptPart | undefined {
		const ids = mind.thinksFor();
		const { watches } = internalsOf(this.director);
		const isOffer = (q:QuestRecord):boolean => q.holders.length === 0 && this.saleOf(q) !== undefined && !ids.includes(q.giver) && !ids.includes(q.writer);
		const lines = this.open().filter((q) => !isOffer(q) && this.concerns(q, ids, (id, board) => watches.isBy(id, board))).map((q) => this.line(q, mind, ids));
		return lines.length > 0 ? { quests: lines.join('\n') } : undefined;
	}

	/**
	 * One quest as `mind` reads it: `- FetchFlour, from Mira: Bring two Flour. Next: Buy two Flour. Ends: done when me is
	 * near Mira → Mira pays you 5 gold; late when quest.seconds > 600.` Each starting and ending shows its watch; the
	 * startings show while it is under way for no one.
	 */
	private line(quest:QuestRecord, mind:Mind<TEntity>, ids:readonly string[]):string {
		const isUp = this.isUp(quest);
		const first = quest.holders[0];
		const holds = quest.holders.some((id) => ids.includes(id));
		const waits = !!quest.waiting?.some((id) => ids.includes(id));
		const taker = first ?? (waits ? ids[0] : undefined);
		const show = (id:string):string => (id === 'me' ? (taker !== undefined ? show(taker) : isUp ? 'who takes it' : 'whom it is for') : ids.includes(id) ? 'you' : mind.nameOf(id));
		const whose = isUp ? `up on ${show(quest.on!)} for the taking, from ${show(quest.giver)}` : holds || waits ? `from ${show(quest.giver)}` : `for ${[...quest.holders, ...quest.waiting ?? []].map(show).join(' and ')}`;
		const next = this.nextOf(quest, quest.arc.filter((step) => step.verb !== 'ending' && step.verb !== 'starting'), '');
		// A watch reads from the first holder's view: its `me` is that holder, by name to anyone else.
		const names = namesOf(mind.persona.names);
		const watch = (when:unknown):string => mapExpr(String(when), (word) => (word === 'me' && !holds && first !== undefined ? mind.nameOf(first) : names(word)));
		const isYours = (id:string | undefined):boolean => id !== undefined && (id === mind.id || ids.includes(id) || (id === 'me' && taker !== undefined && ids.includes(taker)));
		const parts = (verb:string):string[] => quest.arc.filter((step) => step.verb === verb).map((part) => {
			const pays = this.payments(this.blockOf(part), quest.giver).map((p) => `${show(p.from ?? '')} ${isYours(p.from) ? 'pay' : 'pays'} ${show(p.to ?? '')} ${bundleText(p.give)}`);
			const at = part.args.when === undefined ? String(part.args.name) : `${String(part.args.name)} when ${watch(part.args.when)}`;
			return pays.length > 0 ? `${at} → ${pays.join(', ')}` : at;
		});
		const starts = quest.holders.length === 0 ? parts('starting') : [];
		return `- ${quest.name}, ${whose}: ${quest.text}.${next ? ` Next: ${next}.` : ''}${starts.length > 0 ? ` Starts: ${starts.join('; ')}.` : ''} Ends: ${parts('ending').join('; ')}.`;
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

	/** The quests `mind`'s characters give or hold whose name or text holds what `recall` asks: rows beside memory's. */
	public override recalled(mind:Mind<TEntity>, args:unknown):{ rows:readonly string[] } | undefined {
		const query = typeof(args as { query?:unknown })?.query === 'string' ? (args as { query:string }).query.toLowerCase().trim() : '';
		const ids = mind.thinksFor();
		// One it has seen the board of, it can call to mind.
		const known = (id:string, board:string):boolean => mind.persona.memory.all().some((row) => row.tags.includes(seenTag(board))) || internalsOf(this.director).watches.isBy(id, board);
		const rows = this._quests
			.filter((q) => this.concerns(q, ids, known) && (!query || `${q.name} ${q.text}`.toLowerCase().includes(query)))
			.map((q) => (q.ended ? `Quest ${q.name}: ${q.text}; it ended: ${q.ended.ending}` : this.line(q, mind, ids).slice(2)));
		return rows.length > 0 ? { rows } : undefined;
	}

	/** `quest` makes the quest it names, which `drop_quest` after it may take back. */
	public override isMaking({ verb, args }:Step, name:string):boolean {
		return verb === 'quest' && args.name === name;
	}

	/** `quest`, as its watches read it (`quest.seconds`), and every quest's name. */
	public override isKnown(name:string):boolean {
		return name === 'quest' || this._quests.some((q) => q.name === name);
	}

	public override toJSON():QuestRecord[] {
		return this._quests.map((quest) => ({ ...quest, ended: quest.ended && { ...quest.ended, refused: quest.ended.refused === undefined ? undefined : showNamingText(quest.ended.refused) } }));
	}

	public override load(json:JsonValue | undefined):void {
		this._quests = structuredClone(readList(json, isQuestRecord));
	}
}

/** Whether `v` reads as a saved {@link QuestRecord}: its fields, and an ending's, of the kinds they are. */
function isQuestRecord(v:unknown):v is QuestRecord {
	const words = (list:unknown):boolean => Array.isArray(list) && list.every((one) => typeof one === 'string');
	return isRecord(v) && [v.name, v.giver, v.text, v.writer].every((one) => typeof one === 'string') && words(v.holders) && words(v.done) && typeof v.since === 'number' && isArc(v.arc)
		&& (v.waiting === undefined || words(v.waiting)) && [v.on, v.starting].every((one) => one === undefined || typeof one === 'string') && [v.each, v.repeats].every((one) => one === undefined || typeof one === 'boolean')
		&& (v.ended === undefined || (isRecord(v.ended) && typeof v.ended.ending === 'string' && typeof v.ended.at === 'number' && (v.ended.refused === undefined || typeof v.ended.refused === 'string')));
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/** {@link QuestsFeature}: `withQuests({ refusesGivingUp })`, then `getQuests()!.onQuest((event) => …)` for the HUD. */
		withQuests(options?:QuestsOptions):this;
		getQuests():QuestsFeature<TEntity> | undefined;
	}
}
export function withQuests<TEntity>(this:ArcDirector<TEntity>, options:QuestsOptions = {}):ArcDirector<TEntity> {
	return this.configureFeature(QuestsFeature<TEntity>, () => new QuestsFeature<TEntity>(), (feature) => feature.configure(options));
}

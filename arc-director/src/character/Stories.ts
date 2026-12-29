import type { Arc, ArcResult, Step } from '../arc/arc-types.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import type { CharacterSpec } from '../director/director-types.js';
import { internalsOf } from '../internals.js';
import type { MemoryDraft } from '../memory/store.js';
import { SeemsFeature } from '../mind/SeemsFeature.js';
import { seeded, seedOf } from '../random.js';
import { defined, groupBy, uniq } from '../utils/collections.js';
import { clamp } from '../utils/numbers.js';
import type { ArcRunner } from './arc-runner.js';
import type { Gamemaster } from './Gamemaster.js';
import type { QuestReader, QuestRecord, QuestsFeature, QuestViews, ThreadTries } from './QuestsFeature.js';
import { inWireOrder, storyProblems, threadQuest, threadStates, wireOf, withinWho } from './story.js';
import type { Story, StoryCharacter, StoryGate, StoryOptions, StoryStart, StoryThread, ThreadRules, ThreadStanding } from './story-types.js';
import { namingText, parseTextWithIDs, showNamingText, type NamingText } from './text-with-ids.js';

/** Game seconds after a judge said no to `start_story` for a story before it is asked about that story again. */
const JUDGED_AGAIN = 300;
/**
 * Game seconds a thread rests after a try of a start with no watch did not pass, where its `repeats` has `attempts` and
 * no `interval`: such a start never comes to hold anew.
 */
const RETRY_REST = 60;

/** A thread's tries as it is posted: none made, its dice rolled from `seed`. */
function freshTries(seed:number):ThreadTries {
	return { seed, draws: 0, attempts: 0, runs: 0, passedOver: [] };
}

/** A judge asked whether a thread's gate passes: the gate, and its word once it gave it. */
interface Judging {
	gate:string;
	verdict?:boolean;
}

/** A memory a thread gives, as it is kept: the persona of its writer, and the draft with its knowers by id. */
interface Kept {
	persona:ArcRunner['persona'];
	memory:MemoryDraft & { knownBy:string[]; writer:string; timestamp:number };
}

/**
 * The stories of a {@link QuestsFeature} (`addStory`): each of a story's threads is a quest its gamemaster posts, which
 * begins where the endings it waits on were reached, with the kit, memories, dice and judge its file gives it. A part of
 * the feature, reached through what it hands over.
 */
export class Stories<TEntity> {
	/** The stories added, by name: read from the game at every boot, never saved. */
	private readonly _stories = new Map<string, Story>();
	/** Each story's threads, drafts too, by the story's name and then the thread's. */
	private readonly _threads = new Map<string, ReadonlyMap<string, StoryThread>>();
	/** Gates a judge is asked about, by the thread's record. */
	private readonly _judging = new Map<QuestRecord, Judging>();
	/** Stories a judge is asked about for `start_story` now, by name. */
	private readonly _asking = new Set<string>();
	/** Until when each story a judge said no to (`start_story`) is not asked about again, by name. */
	private readonly _waitsUntil = new Map<string, number>();
	/** The answers of each story's named conditions in the tick they were asked, by name. */
	private readonly _conditions = new Map<string, { at:number; value:boolean }>();

	constructor(private readonly _quests:QuestsFeature<TEntity>) {}

	private get director():ArcDirector<TEntity> {
		return internalsOf(this._quests).director();
	}

	/** The stories added, by name. */
	public get stories():ReadonlyMap<string, Story> {
		return this._stories;
	}

	/** {@link QuestsFeature.addStory}. */
	public add(story:Story, options:StoryOptions):void {
		const director = this.director;
		const problems = storyProblems(story, director).filter((problem) => !problem.isAdvice);
		if (problems.length > 0) {
			throw new Error(`addStory ${story.story}: ${problems.map((p) => `${[p.thread, p.part].filter(Boolean).join(' ')}: ${p.message}`).join('; ')}`);
		}
		const gamemaster = this.gamemasterOf(story)!;
		director.addWatches(Object.fromEntries(Object.entries(story.conditions ?? {}).map(([name, watch]) => [name, () => this.condition(gamemaster.id, name, watch)])));
		const ids = new Set([...Object.keys(story.characters ?? {}), ...director.characters().map((c) => c.id)]);
		for (const [id, { note, data, ...spec }] of Object.entries(story.characters ?? {})) {
			if (director.arcRunner(id)) {
				continue;
			}
			const memories = spec.memories?.map((memory) => ({ ...memory, text: typeof memory.text === 'string' ? namingText(parseTextWithIDs(memory.text, (word) => (ids.has(word) ? word : undefined))) : memory.text }));
			const own:StoryCharacter & CharacterSpec<TEntity> = { ...spec, ...memories ? { memories } : {} };
			if (options.addCharacter) {
				options.addCharacter(id, own);
			}
			else {
				director.addCharacter(id, own);
			}
		}
		this._stories.set(story.story, story);
		this._threads.set(story.story, new Map((story.threads ?? []).map((thread) => [thread.name, thread])));
		this.follow(story);
	}

	/** {@link QuestsFeature.startStory}. Every thread's watches are checked against one view, built once. */
	public start(name:string, { seed = seedOf(name), ended = {} }:StoryStart):void {
		const story = this._stories.get(name);
		if (!story) {
			throw new Error(`startStory: no story called ${name} was added (addStory)`);
		}
		this.drop(name);
		const views:QuestViews = new Map();
		for (const thread of inWireOrder(story)) {
			const refused = this.post(story, thread, freshTries(seed), views);
			if (refused !== undefined) {
				throw new Error(`startStory ${story.story}: ${thread.name}: ${showNamingText(refused)}`);
			}
			if (ended[thread.name] !== undefined) {
				this.rule(thread.name, ended[thread.name]);
			}
		}
	}

	/** {@link QuestsFeature.removeStory}. */
	public remove(name:string):void {
		this.drop(name);
		this.director.removeWatches(...Object.keys(this._stories.get(name)?.conditions ?? {}));
		this._stories.delete(name);
		this._threads.delete(name);
	}

	/** {@link QuestsFeature.getStanding}. */
	public getStanding(name:string, who?:string):{ [thread:string]:ThreadStanding } {
		const story = this._stories.get(name);
		const records = this._quests.quests.filter((q) => q.story === name && (who === undefined || q.holders.includes(who) || !!q.waiting?.includes(who)));
		return story ? threadStates(story, records) : {};
	}

	/** {@link QuestsFeature.rule}. */
	public rule(thread:string, gate:string, who?:string):void {
		const { open, endAt, begin, price } = internalsOf(this._quests);
		const quest = open().find((q) => q.name === thread && (who === undefined || q.holders.includes(who) || !!q.waiting?.includes(who)));
		const step = quest?.arc.find((one) => (one.verb === 'starting' || one.verb === 'ending') && one.args.name === gate);
		if (!quest || !step) {
			throw new Error(`rule: ${quest ? `${thread} has no start or ending ${gate}` : `no open quest ${thread}`}`);
		}
		const whom = who ?? quest.waiting?.[0];
		if (step.verb === 'ending') {
			endAt(quest, gate, who);
		}
		else if (whom !== undefined && quest.holders.length === 0) {
			begin(quest, whom, step, price(quest, step, whom));
		}
	}

	/**
	 * `start_story`: a judge, asked the story's own question as `runner` sees the world, decides whether its ask starts
	 * story `name`, with `seed` where given. A no keeps that story from being asked about for a while.
	 */
	public async startByJudge(runner:ArcRunner<TEntity>, name:string, seed:number | undefined):Promise<ArcResult> {
		const fail = (reason:string):ArcResult => ({ status: 'failed', verb: 'start_story', reason });
		const story = this._stories.get(name);
		if (!story) {
			return fail(`there is no story called ${name}`);
		}
		if (story.judge === undefined) {
			return fail(`${name} is not yours to start`);
		}
		if (this.hasBegun(name)) {
			return fail(`${name} has begun already`);
		}
		if (this._asking.has(name)) {
			return fail(`a judge is deciding on ${name} already`);
		}
		if (this.waitsOnJudge(name)) {
			return fail(`the judge held that ${name} does not start now: ask again later`);
		}
		this._asking.add(name);
		const yes = await this.ask(runner, story.judge).finally(() => this._asking.delete(name));
		// Started by the game's hand while the judge thought.
		if (this.hasBegun(name)) {
			return fail(`${name} has begun already`);
		}
		if (!yes) {
			this._waitsUntil.set(name, this.director.time + JUDGED_AGAIN);
			return fail(`the judge held that ${name} does not start now`);
		}
		this.start(name, seed === undefined ? {} : { seed });
		return { status: 'ok', verb: 'start_story' };
	}

	/**
	 * The stories `runner` may ask a judge to start: those with a judge's question, not begun and not waiting after a
	 * judge's no, while it has `start_story`.
	 */
	public getStartable(runner:ArcRunner<TEntity>):string[] {
		return runner.activeVerbs().has('start_story') ? [...this._stories.values()].filter((story) => story.judge !== undefined && !this.hasBegun(story.story) && !this.waitsOnJudge(story.story)).map((story) => story.story) : [];
	}

	/** Whether story `name` is not asked of a judge again yet, after its no. */
	private waitsOnJudge(name:string):boolean {
		return this.director.time < (this._waitsUntil.get(name) ?? -Infinity);
	}

	/** Whether story `name` has records: it was started. */
	private hasBegun(name:string):boolean {
		return this._quests.quests.some((q) => q.story === name);
	}

	/** Whether a thread of a story added is called `name`. */
	public hasThread(name:string):boolean {
		return [...this._stories.values()].some((story) => story.threads?.some((thread) => thread.name === name));
	}

	/** The gamemaster that follows `story`. */
	private gamemasterOf(story:Story):Gamemaster<TEntity> | undefined {
		return story.gamemaster === undefined ? this.director.gamemasters()[0] : this.director.gamemaster(story.gamemaster);
	}

	/** The thread of a story added that `quest` is, where it has its dice: a record of a story removed is a plain quest. */
	public threadOf(quest:QuestRecord):StoryThread | undefined {
		return quest.story === undefined || !quest.tries ? undefined : this._threads.get(quest.story)?.get(quest.name);
	}

	/** The dice, judge and memories of start or ending `name` of thread `quest`, as its record keeps them. */
	public gateOf(quest:QuestRecord, name:string):ThreadRules['gates'][string] | undefined {
		return quest.rules?.gates[name];
	}

	/** The most times thread `quest` happens (its `repeats.limit`), read now; none where it has no limit. */
	public limitOf(quest:QuestRecord):number | undefined {
		const limit = quest.rules?.repeats?.limit;
		return typeof limit === 'string' ? internalsOf(this._quests).reader(quest)?.number(limit) : limit;
	}

	/**
	 * Whether `quest` is a thread that waits on another thread: within one, or each start waiting on one's end. Never a
	 * row of its own while it waits.
	 */
	public waitsOnWires(quest:QuestRecord):boolean {
		const thread = this.threadOf(quest);
		const starts = thread?.starts ?? [];
		return thread?.within !== undefined || (starts.length > 0 && starts.every((gate) => !!gate.after?.length || !!gate.order?.length));
	}

	/**
	 * Whether thread `quest` cannot begin for `who` until another thread begins or ends: the thread it is within is not
	 * under way, or each of its starts waits on a thread its `after` names that has not ended so, or one its `order`
	 * names that has not ended, as `who` asks `hasEnded`. Read from the records, so nothing of it is saved, and no watch
	 * of such a thread is asked until then.
	 */
	public isBehindWires(quest:QuestRecord, who:string):boolean {
		const thread = this.threadOf(quest);
		const { timesEnded, isOnQuest } = internalsOf(this._quests);
		const parent = thread?.within === undefined ? undefined : this._threads.get(quest.story!)?.get(thread.within);
		if (thread && parent && !isOnQuest(parent.name, withinWho(thread, parent, this._stories.get(quest.story!)!) ?? [who])) {
			return true;
		}
		const starts = thread?.starts ?? [];
		const hasEnded = (wire:string):boolean => timesEnded(wire, who) > 0;
		const isMet = ({ after = [], order = [] }:StoryGate):boolean => order.every(hasEnded)
			&& [...groupBy(after, (wire) => wireOf(wire).thread).values()].every((wires) => wires.some(hasEnded));
		return starts.length > 0 && starts.every((gate) => (!!gate.after?.length || !!gate.order?.length) && !isMet(gate));
	}

	/** Named condition `name` of a story, `watch`, as gamemaster `id` sees the world: asked once a tick. */
	private condition(id:string, name:string, watch:string):boolean {
		const now = this.director.time;
		const had = this._conditions.get(name);
		if (had?.at === now) {
			return had.value;
		}
		// Asked while it is being asked (a condition that reads itself): no.
		this._conditions.set(name, { at: now, value: false });
		const value = this.director.isMet(id, watch);
		this._conditions.set(name, { at: now, value });
		return value;
	}

	/**
	 * Post `thread` of `story` through its gamemaster with `tries`: one that begins at once is news and its first run,
	 * one that waits is not, and rests before its first try. Its watches are read from `views`, kept for the next. Why
	 * not, where the gamemaster could not post it.
	 */
	private post(story:Story, thread:StoryThread, tries:ThreadTries, views:QuestViews = new Map()):NamingText | undefined {
		const { make, announce, tell, reader } = internalsOf(this._quests);
		const gamemaster = this.gamemasterOf(story)!;
		const made = make(gamemaster, { ...threadQuest(thread, story, gamemaster.id, this.director.verbs) }, views);
		if ('refused' in made) {
			return made.refused;
		}
		for (const quest of made.quests) {
			Object.assign(quest, { story: story.story, tries: structuredClone(tries) });
			this.takeFromFile(quest, thread);
			const read = thread.repeats?.interval === undefined ? undefined : reader(quest, undefined, views);
			if (read) {
				this.rest(quest, read);
			}
			if (quest.holders.length > 0) {
				announce(quest);
				this.begun(quest, quest.holders[0], undefined, Promise.resolve());
			}
			else {
				tell({ kind: 'posted', quest });
			}
		}
		return undefined;
	}

	/** `quest` takes what its file says of `thread` beyond its arc: what the player is shown, its kit, and its rules. */
	private takeFromFile(quest:QuestRecord, thread:StoryThread):void {
		const gates = [...thread.starts ?? [], ...thread.endings ?? []];
		const rules:ThreadRules = { ...defined({ repeats: thread.repeats }), gates: Object.fromEntries(gates.map((gate) => [gate.name, defined({ chance: gate.chance, judge: gate.judge, remember: gate.remember })])) };
		delete quest.narrative;
		delete quest.kit;
		Object.assign(quest, defined({ narrative: thread.narrative, kit: thread.kit }), { rules });
	}

	/** Story `name`'s records gone, with what their threads pinned. */
	private drop(name:string):void {
		const { remove } = internalsOf(this._quests);
		this._quests.quests.filter((q) => q.story === name).forEach((q) => [...q.holders, ...q.waiting ?? []].forEach((who) => this.forget(q, who)));
		remove((q) => q.story === name);
	}

	/**
	 * Over a loaded game, what has not begun of `story` follows its file and what has begun keeps what it began with: a
	 * thread with no record is posted, one waiting takes the file's text, gates and steps where it stands, and one the
	 * file no longer has goes. Nothing where the story has no records (not started).
	 */
	private follow(story:Story):void {
		const { remove, changed } = internalsOf(this._quests);
		const records = this._quests.quests.filter((q) => q.story === story.story);
		const gamemaster = this.gamemasterOf(story);
		if (records.length === 0 || !gamemaster) {
			return;
		}
		const threads = inWireOrder(story);
		const isWaiting = (q:QuestRecord):boolean => !q.ended && q.holders.length === 0;
		remove((q) => records.includes(q) && isWaiting(q) && !threads.some((thread) => thread.name === q.name));
		const had = groupBy(records, (q) => q.name);
		for (const thread of threads) {
			const own = had.get(thread.name);
			if (!own) {
				const refused = this.post(story, thread, freshTries(seedOf(story.story)));
				if (refused !== undefined) {
					this.director.log({ name: gamemaster.id, message: `story ${story.story}: ${thread.name}: ${showNamingText(refused)}`, error: true });
				}
				continue;
			}
			const { text, arc, repeats } = threadQuest(thread, story, gamemaster.id, this.director.verbs);
			for (const quest of own.filter(isWaiting)) {
				Object.assign(quest, { text, arc: structuredClone(arc) });
				if (repeats) {
					quest.repeats = true;
				}
				else {
					delete quest.repeats;
				}
				this.takeFromFile(quest, thread);
			}
		}
		changed();
	}

	/** Every story with records follows its file, once the runners are rebuilt from a save. */
	public followAll():void {
		this._stories.forEach((story) => this.follow(story));
	}

	/** Until when each story a judge said no to (`start_story`) is not asked about again, by name, for a save. */
	public waitsUntil():{ [story:string]:number } {
		return Object.fromEntries(this._waitsUntil);
	}

	/**
	 * A save is loaded: no judge's word is awaited any more (a gate that waited on one asks it again, its dice not rolled
	 * again: {@link ThreadTries.judged}), and each story in `waitsUntil` waits as long as it did.
	 */
	public loaded(waitsUntil:{ readonly [story:string]:unknown }):void {
		this._judging.clear();
		this._waitsUntil.clear();
		for (const [story, until] of Object.entries(waitsUntil)) {
			if (typeof until === 'number') {
				this._waitsUntil.set(story, until);
			}
		}
	}

	// ---- The dice ----

	/**
	 * The start of thread `quest` of `startings` that passes now for `who`, drawn by {@link drawn}, while it is rested
	 * and has tries left; `{}` where it has none, and begins at once. Its starts passed over come up again once its rest
	 * is over, and as its `resetWhen` comes to hold, its tries then counted from none.
	 */
	public startNow(quest:QuestRecord, startings:Arc, read:QuestReader, who:string):{ step?:Step } | undefined {
		const thread = this.threadOf(quest)!;
		this.renew(quest, thread, read);
		if (!this.canTry(quest, read)) {
			return undefined;
		}
		if (startings.length === 0) {
			return {};
		}
		const step = this.drawn(quest, startings, read, who, (names) => this.missStarts(quest, thread, names, read));
		return step && { step };
	}

	/** The ending of thread `quest` of `endings` that passes now, drawn by {@link drawn}. */
	public endingNow(quest:QuestRecord, endings:Arc, read:QuestReader):Step | undefined {
		return this.drawn(quest, endings, read, quest.holders[0], (names) => this.passOver(quest, names));
	}

	/**
	 * The gate of `gates` that passes now for `who`: the first whose watch holds. One with a chance or a judge comes up
	 * as its watch comes to hold and is drawn once: gates that come up together share one roll, in order, and those drawn
	 * and not passed are `missed`, passed over until their watch stops holding. A judge's word comes in a later tick.
	 */
	private drawn(quest:QuestRecord, gates:Arc, read:QuestReader, who:string, missed:(names:readonly string[])=>void):Step | undefined {
		const tries = quest.tries!;
		const judging = this._judging.get(quest);
		const judged = judging ? undefined : tries.judged;
		const rejudged = judged === undefined ? undefined : this.gateOf(quest, judged)?.judge;
		if (judged !== undefined && rejudged !== undefined && gates.some((gate) => gate.args.name === judged)) {
			this.judge(quest, judged, rejudged);
			return undefined;
		}
		if (judging && gates.some((gate) => gate.args.name === judging.gate)) {
			if (judging.verdict === undefined) {
				return undefined;
			}
			this._judging.delete(quest);
			delete tries.judged;
			if (judging.verdict) {
				return gates.find((gate) => gate.args.name === judging.gate);
			}
			missed([judging.gate]);
			return undefined;
		}
		const up = gates.filter((gate) => {
			const name = String(gate.args.name);
			const holds = gate.args.when === undefined || read.holds(gate.args.when);
			if (tries.passedOver.includes(name)) {
				// Passed over, it comes up again once its watch has stopped holding.
				tries.passedOver = holds ? tries.passedOver : tries.passedOver.filter((one) => one !== name);
				return false;
			}
			return holds;
		});
		if (up.length === 0) {
			return undefined;
		}
		const dice = seeded(seedOf(`${tries.seed}:${quest.name}:${who}`, tries.draws));
		let roll:number | undefined;
		let share = 0;
		const drawn:string[] = [];
		for (const gate of up) {
			const spec = this.gateOf(quest, String(gate.args.name));
			if (spec?.chance !== undefined) {
				roll ??= dice();
				drawn.push(String(gate.args.name));
				share += clamp(read.number(spec.chance) ?? 0, 0, 1);
				if (roll >= share) {
					continue;
				}
			}
			tries.draws += roll === undefined ? 0 : 1;
			if (spec?.judge !== undefined) {
				this.judge(quest, String(gate.args.name), spec.judge);
				return undefined;
			}
			return gate;
		}
		if (drawn.length > 0) {
			tries.draws++;
			missed(drawn);
		}
		return undefined;
	}

	/**
	 * Thread `quest`'s starts passed over come up again once its rest is over, or as its `resetWhen` comes to hold, which
	 * also counts its tries from none: once as it comes to hold, never again while it holds.
	 */
	private renew(quest:QuestRecord, thread:StoryThread, read:QuestReader):void {
		const tries = quest.tries!;
		const resetWhen = quest.rules?.repeats?.resetWhen;
		const holds = resetWhen !== undefined && read.holds(resetWhen);
		const isReset = holds && !tries.resetHolds;
		if (holds) {
			tries.resetHolds = true;
		}
		else {
			delete tries.resetHolds;
		}
		if (isReset) {
			tries.attempts = 0;
			delete tries.isClosed;
		}
		const isRested = tries.due !== undefined && this.director.time >= tries.due;
		if (isRested) {
			delete tries.due;
		}
		if (isReset || isRested) {
			const starts = (thread.starts ?? []).map((gate) => gate.name);
			tries.passedOver = tries.passedOver.filter((name) => !starts.includes(name));
		}
	}

	/** Whether thread `quest` may try its starts now: rested, and with tries left. */
	private canTry(quest:QuestRecord, read:QuestReader):boolean {
		const tries = quest.tries!;
		const most = read.number(quest.rules?.repeats?.attempts);
		return !tries.isClosed && (most === undefined || tries.attempts < most) && (tries.due === undefined || this.director.time >= tries.due);
	}

	/** Gates of `quest` drawn and not passed, `names`, passed over. */
	private passOver(quest:QuestRecord, names:readonly string[]):void {
		const tries = quest.tries!;
		tries.passedOver = uniq([...tries.passedOver, ...names]);
		names.forEach((part) => internalsOf(this._quests).tell({ kind: 'passedOver', quest, part }));
	}

	/**
	 * Starts of thread `quest` drawn and not passed, `names`, passed over: a try, after which it rests; where it has
	 * `attempts` left and no `interval`, starts with no watch, which never come to hold anew, rest {@link RETRY_REST}.
	 */
	private missStarts(quest:QuestRecord, thread:StoryThread, names:readonly string[], read:QuestReader):void {
		const tries = quest.tries!;
		const repeats = quest.rules?.repeats;
		const starters = thread.starts ?? [];
		const isWatchless = names.every((name) => starters.find((gate) => gate.name === name)?.when === undefined);
		const most = read.number(repeats?.attempts);
		tries.attempts++;
		const hasTriesLeft = most !== undefined && tries.attempts < most;
		this.rest(quest, read, isWatchless && hasTriesLeft ? RETRY_REST : undefined);
		this.passOver(quest, names);
		// Its tries spent with nothing to count them again, or starts that wait on wires alone and come up once, it will not begin.
		const isSpent = most !== undefined && tries.attempts >= most && repeats?.resetWhen === undefined;
		if (isSpent || (!repeats && starters.length > 0 && starters.every((gate) => gate.when === undefined && tries.passedOver.includes(gate.name)))) {
			tries.isClosed = true;
		}
	}

	/** Thread `quest` rests until its next try, as long as its `interval` (else `otherwise`) and `regularity` draw. */
	private rest(quest:QuestRecord, read:QuestReader, otherwise?:number):void {
		const tries = quest.tries!;
		const repeats = quest.rules?.repeats;
		const interval = read.number(repeats?.interval) ?? otherwise;
		if (interval === undefined) {
			delete tries.due;
			return;
		}
		const regularity = clamp(read.number(repeats?.regularity) ?? 1, 0, 1);
		const roll = seeded(seedOf(`${tries.seed}:${quest.name}:rest`, tries.draws++))();
		tries.due = this.director.time + interval * (regularity + roll * (2 - 2 * regularity));
	}

	/** Thread `quest`, which repeats, rests before it begins again. */
	public restAgain(quest:QuestRecord):void {
		const read = quest.rules?.repeats?.interval === undefined ? undefined : internalsOf(this._quests).reader(quest);
		if (read) {
			this.rest(quest, read);
		}
	}

	/** Ask a judge whether `gate` of `quest` passes, by `question`: its word is read in a later tick. */
	private judge(quest:QuestRecord, gate:string, question:string):void {
		const judging:Judging = { gate };
		this._judging.set(quest, judging);
		quest.tries!.judged = gate;
		const asker = this.director.arcRunner(quest.writer);
		void (asker ? this.ask(asker, question) : Promise.resolve(false)).then((yes) => {
			judging.verdict = yes;
		}, () => {
			judging.verdict = false;
		});
	}

	/** A judge's yes or no to `question`, the game's words, as `runner` sees the world: the library's `seems`, asked at once. */
	private ask(runner:ArcRunner<TEntity>, question:string):Promise<boolean> {
		return this.director.getFeature(SeemsFeature<TEntity>)!.ask(runner, question);
	}

	// ---- Memories ----

	/** Thread `quest` began for `who` at its start `name`, its block `ran`: a try made, its memories pinned, and what its start gives to remember kept. */
	public begun(quest:QuestRecord, who:string, name:string | undefined, ran:Promise<unknown>):void {
		const tries = quest.tries!;
		Object.assign(tries, { runs: tries.runs + 1, attempts: tries.attempts + 1, passedOver: [] });
		this.pin(quest, who);
		this.rememberAfter(quest, ran, name, who);
	}

	/** Thread `quest` ended for `taker` at `name`, its block `ran`: what it pinned for them forgotten, and what its ending gives to remember kept. */
	public ended(quest:QuestRecord, name:string, taker:string | undefined, ran:Promise<unknown>):void {
		this.forget(quest, taker);
		this.rememberAfter(quest, ran, name, taker);
	}

	/**
	 * `drafts`, a thread's memories, as each is kept for `taker`: for whom it is `knownBy` (ids, a collective's characters,
	 * whoever has a tag, `me` its `taker`; `me` where left out), written by `writer` or the first who knows it.
	 */
	private keptFor(drafts:readonly MemoryDraft[], taker:string | undefined):Kept[] {
		const director = this.director;
		return drafts.flatMap((draft) => {
			const knownBy = this.knowers(draft, taker);
			const writer = draft.writer === 'me' ? taker : draft.writer ?? knownBy[0];
			const persona = writer === undefined ? undefined : director.arcRunner(writer)?.persona;
			if (!persona || writer === undefined || knownBy.length === 0) {
				return [];
			}
			const text = typeof draft.text === 'string' ? namingText(parseTextWithIDs(draft.text, (word) => (director.arcRunner(word) ? word : undefined))) : draft.text;
			return [{ persona, memory: { ...draft, text, knownBy, writer, timestamp: draft.timestamp ?? director.time } }];
		});
	}

	/** Who knows `draft` kept for `taker`, by id ({@link keptFor}). */
	private knowers(draft:MemoryDraft, taker:string | undefined):string[] {
		const director = this.director;
		return uniq((draft.knownBy ?? ['me']).flatMap((word) => {
			if (word === 'me') {
				return taker === undefined ? [] : [taker];
			}
			const collective = director.collective(word);
			return director.arcRunner(word) && !collective ? [word] : collective ? collective.characters.map((c) => c.id) : director.characters().filter((c) => c.tags.includes(word)).map((c) => c.id);
		}));
	}

	/** Pin thread `quest`'s memories for `taker` while it is under way for them: each rests on it and goes as it ends. */
	private pin(quest:QuestRecord, taker:string):void {
		const now = this.director.time;
		for (const { persona, memory } of this.keptFor(this.threadOf(quest)?.memories ?? [], taker)) {
			persona.memory.add({ ...memory, pinned: true, restsOn: { quest: quest.name }, tags: uniq([quest.name, ...memory.tags ?? []]) }, now);
		}
	}

	/**
	 * Once `ran`, a gate's block, has run, keep what gate `name` of `quest`'s thread gives `taker` to remember, as a spec's
	 * memories are kept, tied to the thread (`MemoryRecord.quest`).
	 */
	private rememberAfter(quest:QuestRecord, ran:Promise<unknown>, name:string | undefined, taker:string | undefined):void {
		const remember = name === undefined ? undefined : this.gateOf(quest, name)?.remember;
		if (remember?.length) {
			void ran.then(() => this.keptFor(remember, taker).forEach(({ persona, memory }) => persona.addSpecMemories([{ ...memory, quest: quest.name }], true)));
		}
	}

	/** What thread `quest` pinned for `taker`, forgotten by those it was pinned for: the other takers of its copies keep theirs. */
	public forget(quest:QuestRecord, taker:string | undefined):void {
		const memories = this.threadOf(quest)?.memories ?? [];
		const knowers = uniq(memories.flatMap((draft) => this.knowers(draft, taker)));
		knowers.forEach((id) => this.director.arcRunner(id)?.persona.memory.forgetRestingOn({ quest: quest.name }));
	}
}

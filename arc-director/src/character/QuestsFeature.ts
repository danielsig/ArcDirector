import { goTo, isByCharacter } from '../director/calls.js';
import { Character } from './Character.js';
import { Channel } from '../arc/Channel.js';
import { internalsOf } from '../internals.js';
import { watchIsTrue } from '../arc/run.js';
import { isArc, mapArgs, type Arc, type ArcResult, type CountMap, type Step } from '../arc/arc-types.js';
import type { VerbArgMap, VerbDef } from '../arc/stock-verbs.js';
import { callEach, type RunnerCall } from '../director/director-types.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import { Feature, type FeatureTick, type PromptPart } from '../director/Feature.js';
import { watchProblem } from '../director/Watches.js';
import { idsInVal } from '../collective/who.js';
import { evaluate, namesIn } from '../expr/eval.js';
import { Names, type Catalog } from '../expr/expr-types.js';
import { dummyEntity } from '../expr/natives.js';
import { isRecord, readList, type JsonValue } from '../json.js';
import { mapExpr, namesOf } from '../mind/ids.js';
import type { Mind } from '../mind/mind.js';
import { seenTag } from '../mind/MindMemory.js';
import { pay } from '../world/deal.js';
import { bundleText } from '../world/offers.js';
import type { ArcRunner } from './arc-runner.js';
import { Gamemaster } from './Gamemaster.js';
import { showNamingText, writtenText, type NameOf, type NamingText } from './text-with-ids.js';
import { range, uniq } from '../utils/collections.js';

/** What stands in a step's block, an `all`'s, an `any`'s or a `path`'s: steps, and more of those blocks. */
const STEP_PARTS = ['step', 'all', 'any', 'path'];

/**
 * What a quest's block holds: its steps in order, alternatives, steps in any order, and its endings, whose own blocks
 * hold any verb (`transfer`, `say`).
 */
const QUEST_PARTS = {
	step: { args: { text: 'text', until: 'watch' }, help: 'done once its watch holds' },
	all: { args: { arc: { kind: 'arc', directSubverbs: STEP_PARTS } }, help: 'its steps in any order' },
	any: { args: { arc: { kind: 'arc', directSubverbs: STEP_PARTS } }, help: 'done when one of its steps or paths is' },
	path: { args: { text: 'text', arc: { kind: 'arc', directSubverbs: STEP_PARTS } }, help: 'in any: one way, its steps in order' },
	ending: { args: { name: 'string', when: 'watch', escrow: 'bool?', arc: 'arc?' }, help: 'ends it once its watch holds and runs its block (transfer pays); none is a failure. quest.seconds: how long it was held' },
} as const satisfies { [verb:string]:VerbDef };

/** The quest verbs (`withQuests`): the block verb, whose block holds its parts, and dropping one. */
export const QUEST_VERB_DEFS = {
	quest: { args: { name: 'string', for: 'expr?', text: 'text', giver: 'id?', on: 'id?', each: 'bool?', arc: { kind: 'arc', parts: QUEST_PARTS } }, help: 'gives a quest: its steps and endings in its block, the first ending whose watch holds ends it and runs its own block; on=a board instead of for= puts it up there for whoever takes it, me in its block (each=true: for everyone who does)', channels: Channel.None, impact: 0.3 },
	drop_quest: { args: { name: 'string' }, help: 'takes back a quest you gave, puts one you took back on its board, or gives up one you were given', channels: Channel.None },
} as const satisfies { [verb:string]:VerbDef };

/** `take_quest`, for whoever has a body to go to the board. */
const TAKE_QUEST_DEF = { args: { name: 'string' }, help: 'goes to the board a quest is up on and takes it', seen: 'taking a quest' } as const satisfies VerbDef;

/** One quest as the library keeps it: who gives it, who holds it, its block, and how far it got. */
export interface QuestRecord {
	name:string;
	giver:string;
	/** Who it is for: one, or several sharing it; no one while it is up on a board. */
	holders:string[];
	text:string;
	/** Who wrote it: a gamemaster pays from anyone, any other only from its giver. */
	writer:string;
	/** The thing it was put up on (a notice board, a job terminal), where it goes back when its taker drops it. */
	on?:string;
	/** Up on a board for everyone: each taker gets a copy of its own, whose reward is set aside as it is taken. */
	each?:boolean;
	/** Game time it was handed out or taken: `quest.seconds` counts from here. */
	since:number;
	/** Its block: steps, alternatives and endings. */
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

/** What `onQuest` hears: a quest handed out or put up, one taken off a board, a step done, one ended (paid or not), one dropped. */
export interface QuestEvent {
	kind:'posted' | 'taken' | 'step' | 'ended' | 'dropped';
	quest:QuestRecord;
	/** The step done (`step`), or the ending reached (`ended`). */
	part?:string;
}

/**
 * Quests (`withQuests`): library records like goals, handed out with `quest` by a gamemaster or by any mind whose kit
 * grants it, never through the host's transfers, so sight never shows one and it cannot be dropped or stolen. A quest
 * is the record of its endings: the first whose watch holds ends it and runs its block, whose `transfer` steps pay at
 * once, refused only by the game; an ending that pays nothing is a failure. Steps are its to-do list, shown as Next:
 * in order, `all { … }` in any order, `any { … }` and `path(text) { … }` for alternatives; they show progress, and
 * only endings end it. Put up `on` a thing (a notice board, a job terminal), it is no one's until a character goes there
 * and takes it: its block's `me` is the taker, and minds by the thing read it. `quest.seconds` is how long it has been
 * held, so a time limit is an ending. Every mind of its giver and holders sees it in its prompt.
 */
export class QuestsFeature<TEntity = unknown> extends Feature<TEntity> {
	public override readonly order = 70;
	public override readonly saveKey = 'quests';
	private _quests:QuestRecord[] = [];
	private readonly _listeners:((event:QuestEvent)=>void)[] = [];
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
		return this.open().filter((quest) => quest.on === thing && quest.holders.length === 0);
	}

	/** The things of the world `quest`'s watches name, its steps' and its endings': where its holders must go. */
	public getTargets(quest:QuestRecord):string[] {
		const world = this.director.world;
		return uniq(this.watchesOf(quest.arc).flatMap(namesIn)).filter((id) => !quest.holders.includes(id) && world?.find(id) !== undefined);
	}

	/** Hear each quest handed out, step done, ending reached and quest dropped: the HUD's hook. Each call adds a listener. */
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
		const open = this.open().filter((q) => q.name === name);
		const mine = open.filter((q) => q.writer === runner.id || q.giver === runner.voice.id);
		const taken = mine.length > 0 ? [] : open.filter((q) => q.on !== undefined && q.holders.includes(runner.voice.id));
		const by = runner.voice.id;
		const handed = mine.length + taken.length > 0 ? [] : open.filter((q) => q.on === undefined && q.holders.includes(by));
		const refused = writtenText((show) => handed.reduce<string | undefined>((no, quest) => no || this._refusesGivingUp({ quest, by }, show) || undefined, undefined));
		if (refused !== undefined) {
			return { status: 'failed', verb, reason: refused };
		}
		mine.forEach((q) => this.drop(q));
		taken.forEach((q) => this.putBack(q));
		handed.forEach((q) => this.giveUp(q, by));
		return mine.length + taken.length + handed.length > 0 ? { status: 'ok', verb } : { status: 'failed', verb, reason: `you gave or hold no quest called ${name}` };
	}

	/** `take_quest`: goes to the board quest `name` is up on and takes it, unless someone did by then. */
	private async take(call:RunnerCall<TEntity, Character<TEntity>>, name:string):Promise<ArcResult> {
		const { verb, runner: character } = call;
		const up = ():QuestRecord | undefined => this.open().find((q) => q.name === name && q.holders.length === 0);
		const on = up()?.on;
		if (on === undefined) {
			return { status: 'failed', verb, reason: `no quest called ${name} is up for the taking` };
		}
		if (this.open().some((q) => q.name === name && q.holders.includes(character.id))) {
			return { status: 'failed', verb, reason: `you have taken ${name} already` };
		}
		const there = await goTo(call, on);
		if (there.status !== 'ok') {
			return { ...there, verb };
		}
		const quest = up();
		if (!quest) {
			return { status: 'failed', verb, reason: `${name} was taken by someone else` };
		}
		const taken:QuestRecord = { ...quest, holders: [character.id], since: this.director.time, arc: structuredClone(quest.arc), done: [] };
		if (quest.each) {
			const set = this.setAside(taken, 1);
			if (set) {
				return { status: 'failed', verb, reason: set };
			}
		}
		this._quests = [...this._quests.filter((q) => q !== quest || q.each), taken];
		this.director.pushEvent({ kind: 'Quest', text: (show) => `${show(character.id)} took the quest ${name} from ${show(on)}`, knownBy: [quest.giver, character.id], major: true, remember: true });
		this.tell({ kind: 'taken', quest: taken });
		return { status: 'ok', verb, reason: (show) => `took ${name} from ${show(on)}: ${quest.text}` };
	}

	/** `quest` back up on its board, as it was put up; a copy of one that is up still is gone, its reward given back. */
	private putBack(quest:QuestRecord):void {
		if (quest.each) {
			this.refund(quest, () => true);
			this._quests = this._quests.filter((q) => q !== quest);
		}
		else {
			Object.assign(quest, { holders: [], done: [] });
			this.tell({ kind: 'posted', quest });
		}
	}

	/** Whoever holds a quest off a board and leaves the game leaves it there. */
	public override runnerRemoved(runner:ArcRunner<TEntity>):void {
		this.open().filter((q) => q.on !== undefined && q.holders.includes(runner.id)).forEach((q) => this.putBack(q));
	}

	/** What `quest`'s escrowed endings pay leaves its payer, into nothing, for each of `copies`, what `first` moves before it; why not, if it cannot. */
	private setAside(quest:QuestRecord, copies:number, first:readonly { from?:string; to?:string; give:CountMap }[] = []):NamingText | undefined {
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
		const on = typeof args.on === 'string' && args.on ? args.on : undefined;
		const holders = on === undefined ? this.holdersOf(runner, args.for) : [];
		if (on === undefined && holders.length === 0) {
			return fail('quest needs who it is for: for=Player, or for=[Player, PersonA]; or on=a board, for whoever takes it');
		}
		if (on !== undefined && this.director.world?.find(on) === undefined) {
			return fail((show) => `there is no ${show(on)}`);
		}
		const giver = typeof args.giver === 'string' && args.giver ? args.giver : runner.voice.id;
		const arc = args.arc;
		const endings = arc.filter((step) => step.verb === 'ending');
		if (endings.length === 0) {
			return fail('a quest ends only through its endings: give it at least one, ending(name, when=…)');
		}
		const byGamemaster = runner instanceof Gamemaster;
		// Only a gamemaster pays from anyone; any other quest pays from whoever writes it.
		const stranger = byGamemaster ? undefined : endings.flatMap((ending) => this.payments(ending, giver)).find((p) => p.from !== runner.voice.id);
		if (stranger) {
			return fail((show) => `a quest you give pays only from you, not ${show(stranger.from)}`);
		}
		const draft:QuestRecord = { name, giver, holders, text, writer: runner.id, since: this.director.time, arc, done: [], ...on === undefined ? {} : { on, each: args.each === true } };
		const broken = this.watchesOf(arc).map((watch) => watchProblem(watch, this.view(draft))).find(Boolean);
		if (broken) {
			return fail(broken);
		}
		const each = on === undefined && args.each === true ? holders.map((holder) => [holder]) : [holders];
		// What an escrowed ending pays leaves its payer now, into nothing, once per quest handed out; paid, it is made
		// again. An open quest of the same name is replaced: what it set aside comes back first, in the same deal.
		const replaced = this.open().filter((q) => q.name === name);
		const unset = this.setAside(draft, draft.each ? 0 : each.length, replaced.flatMap((q) => this.returns(q, () => true)));
		if (unset) {
			return fail(unset);
		}
		this._quests = [...this._quests.filter((q) => !replaced.includes(q)), ...each.map((some) => ({ ...draft, holders: some, arc: structuredClone(arc), done: [] }))];
		for (const quest of this._quests.slice(-each.length)) {
			this.director.pushEvent({ kind: 'Quest', text: (show) => (on === undefined ? `${show(giver)} gave ${quest.holders.map(show).join(' and ')} the quest ${name}: ${text}` : `${show(giver)} put up the quest ${name} on ${show(on)}: ${text}`), knownBy: [giver, ...quest.holders], major: true, remember: true });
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

	/** Every watch in a quest's block: its steps' and its endings'. */
	private watchesOf(arc:Arc):string[] {
		return arc.flatMap((step) => [
			...['until', 'when'].flatMap((key) => (typeof step.args[key] === 'string' ? [step.args[key] as string] : [])),
			...step.verb === 'ending' ? [] : this.watchesOf(isArc(step.args.arc) ? step.args.arc : []),
		]);
	}

	/** What an ending pays, from its block: each `transfer`, and a `give` (as models write it) as its giver paying. */
	private payments(ending:Step, giver:string):{ from:string; to:string; give:CountMap }[] {
		return (isArc(ending.args.arc) ? ending.args.arc : []).flatMap((step) => {
			const { item, quantity, from, to, give } = step.args as { item?:string; quantity?:number; from:string; to:string; give:CountMap };
			return step.verb === 'transfer' ? [{ from, to, give }] : step.verb === 'give' && item ? [{ from: giver, to, give: { [item]: quantity ?? 1 } }] : [];
		});
	}

	/** What the escrowed endings of `quest` that `which` picks pay: set aside when it was handed out. */
	private escrowed(quest:QuestRecord, which:(ending:Step)=>boolean) {
		// Up for everyone, nothing is set aside before someone takes it.
		return quest.each && quest.holders.length === 0 ? [] : quest.arc.filter((step) => step.verb === 'ending' && step.args.escrow === true && which(step)).flatMap((ending) => this.payments(ending, quest.giver));
	}

	/** The moves that give back what the escrowed endings of `quest` that `which` picks set aside: made for whoever paid. */
	private returns(quest:QuestRecord, which:(ending:Step)=>boolean) {
		return this.escrowed(quest, which).map(({ from, give }) => ({ to: from, give }));
	}

	/** Give back what the escrowed endings of `quest` that `which` picks set aside. */
	private refund(quest:QuestRecord, which:(ending:Step)=>boolean):void {
		const back = this.returns(quest, which);
		if (back.length > 0) {
			pay(this.director, back);
		}
	}

	/** Each open quest moves on as its holders see the world: steps done, and the first ending whose watch holds. */
	public override beforeThoughts({ think }:FeatureTick):void {
		if (!think) {
			return;
		}
		for (const quest of this.open()) {
			const catalog = this.view(quest);
			if (!catalog) {
				continue;
			}
			const holds = (watch:unknown):boolean => typeof watch === 'string' && watchIsTrue(watch, catalog);
			this.advance(quest, quest.arc.filter((step) => step.verb !== 'ending'), '', holds);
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

	/** What a quest's watches read: its first holder's view, with `quest` (its `seconds`) bound. */
	private view(quest:QuestRecord):Catalog | undefined {
		const holder = this.director.character(quest.holders[0]);
		const base = holder && this.director.catalogOf(holder);
		if (!base) {
			return undefined;
		}
		const names = new Names(base.names);
		names.set('quest', { kind: 'entity', value: dummyEntity('quest', { fields: { seconds: { kind: 'number', value: Math.max(0, this.director.time - quest.since) } } }) });
		return { ...base, names };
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
		const inner = isArc(step.args.arc) ? step.args.arc : [];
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

	/** End `quest` at `ending`: what it pays, paid at once or refused by the game; its block's other steps run as its writer's. */
	private end(quest:QuestRecord, ending:Step):void {
		const block = this.forTaker(quest, isArc(ending.args.arc) ? ending.args.arc : []);
		const payments = this.payments({ ...ending, args: { ...ending.args, arc: block } }, quest.giver);
		// An escrowed reward left its payer when the quest was handed out: it is made for whom it pays.
		const moves = ending.args.escrow === true ? payments.map(({ to, give }) => ({ to, give })) : payments;
		const paid = payments.length > 0 ? pay(this.director, moves) : { ok: true };
		// What the other escrowed endings set aside goes back, and this one's too when the game refused to pay it.
		this.refund(quest, (other) => other !== ending || !paid.ok);
		quest.ended = { ending: String(ending.args.name ?? ''), at: this.director.time, ...paid.ok ? {} : { refused: paid.reason ?? 'refused' } };
		const writer = this.director.gamemaster(quest.writer) ?? this.director.character(quest.writer) ?? this.director.collective(quest.writer);
		for (const step of block.filter((s) => s.verb !== 'transfer' && s.verb !== 'give')) {
			void writer?.perform(step).catch(() => undefined);
		}
		const said = (show:(id:string)=>string):string => (paid.ok
			? payments.map((p) => ` ${show(p.from)} paid ${show(p.to)} ${bundleText(p.give)}.`).join('')
			: ` ${show(quest.giver)} could not pay: ${showNamingText(paid.reason ?? 'refused', show)}.`);
		this.director.pushEvent({ kind: 'QuestEnded', text: (show) => `${quest.name} ended: ${quest.ended!.ending}.${said(show)}`, knownBy: [quest.giver, ...quest.holders], major: true, remember: true });
		this.tell({ kind: 'ended', quest, part: quest.ended.ending });
	}

	/** `arc`, an ending's block, with `me` as whoever took `quest` off a board. */
	private forTaker({ on, holders }:QuestRecord, arc:Arc):Arc {
		const me = (word:string):string => (word === 'me' ? holders[0] : word);
		return on === undefined ? arc : mapArgs(arc, this.director.verbs, (text, kind) => (['id', 'expr', 'watch'].includes(kind) ? mapExpr(text, me) : text));
	}

	private drop(quest:QuestRecord):void {
		this.refund(quest, () => true);
		this._quests = this._quests.filter((q) => q !== quest);
		// The copies taken of it go on.
		this.director.pushEvent({ kind: 'QuestEnded', text: (show) => `${show(quest.giver)} took back the quest ${quest.name}.`, knownBy: [quest.giver, ...quest.holders], major: true, remember: true });
		this.tell({ kind: 'dropped', quest });
	}

	/** `quest`, handed to `by`, given up by them: theirs no more, its giver told; with no holder left it is gone, its reward given back. */
	private giveUp(quest:QuestRecord, by:string):void {
		quest.holders = quest.holders.filter((id) => id !== by);
		if (quest.holders.length === 0) {
			this.refund(quest, () => true);
			this._quests = this._quests.filter((q) => q !== quest);
		}
		this.director.pushEvent({ kind: 'QuestEnded', text: (show) => `${show(by)} gave up the quest ${quest.name}.`, knownBy: [quest.giver, by], major: true, remember: true });
		this.tell({ kind: 'dropped', quest });
	}

	private tell(event:QuestEvent):void {
		callEach('onQuest', this._listeners, [event], (entry) => this.director.log(entry));
	}

	/** Whether `quest` is one `ids` have to do with: they give, hold or wrote it, or it is up on a board `reads` says they read. */
	private concerns(quest:QuestRecord, ids:readonly string[], reads:(id:string, board:string)=>boolean):boolean {
		return ids.includes(quest.giver) || quest.holders.some((id) => ids.includes(id)) || (quest.on !== undefined && quest.holders.length === 0 && (ids.includes(quest.writer) || ids.some((id) => reads(id, quest.on!))));
	}

	/** The open quests `mind` gives or holds, and those up on a board it is by, a line each: whose, what, what is next, and how each ending pays. */
	public override promptPart(mind:Mind<TEntity>):PromptPart | undefined {
		const ids = mind.thinksFor();
		const { watches } = internalsOf(this.director);
		const lines = this.open().filter((q) => this.concerns(q, ids, (id, board) => watches.isBy(id, board))).map((q) => this.line(q, mind, ids));
		return lines.length > 0 ? { quests: lines.join('\n') } : undefined;
	}

	/**
	 * One quest as `mind` reads it: `- FetchFlour, from Mira: Bring two Flour. Next: Buy two Flour. Ends: done when me is
	 * near Mira → Mira pays you 5 gold; late when quest.seconds > 600.` Each ending shows its
	 * watch.
	 */
	private line(quest:QuestRecord, mind:Mind<TEntity>, ids:readonly string[]):string {
		const isUp = quest.holders.length === 0;
		const show = (id:string):string => (id === 'me' ? (isUp ? 'who takes it' : show(quest.holders[0])) : ids.includes(id) ? 'you' : mind.nameOf(id));
		const holds = quest.holders.some((id) => ids.includes(id));
		const whose = isUp ? `up on ${show(quest.on!)} for the taking, from ${show(quest.giver)}` : holds ? `from ${show(quest.giver)}` : `for ${quest.holders.map(show).join(' and ')}`;
		const next = this.nextOf(quest, quest.arc.filter((step) => step.verb !== 'ending'), '');
		// A watch reads from the first holder's view: its `me` is that holder, by name to anyone else.
		const names = namesOf(mind.persona.names);
		const watch = (when:unknown):string => mapExpr(String(when), (word) => (word === 'me' && !holds && !isUp ? mind.nameOf(quest.holders[0]) : names(word)));
		const ends = quest.arc.filter((step) => step.verb === 'ending').map((ending) => {
			const pays = this.payments(ending, quest.giver).map((p) => `${show(p.from)} ${p.from === mind.id || ids.includes(p.from) ? 'pay' : 'pays'} ${show(p.to)} ${bundleText(p.give)}`);
			const end = `${String(ending.args.name)} when ${watch(ending.args.when)}`;
			return pays.length > 0 ? `${end} → ${pays.join(', ')}` : end;
		});
		return `- ${quest.name}, ${whose}: ${quest.text}.${next ? ` Next: ${next}.` : ''} Ends: ${ends.join('; ')}.`;
	}

	/** What is next of `steps`, which start at `prefix`: the first not done, in its own words. */
	private nextOf(quest:QuestRecord, steps:Arc, prefix:string):string | undefined {
		return steps.map((step, i) => this.nextAt(quest, step, `${prefix}${i}`)).find(Boolean);
	}

	/** What is next of `step` at `path`: a step not done, its words; of alternatives, each one's next, or-joined. */
	private nextAt(quest:QuestRecord, step:Step, path:string):string | undefined {
		const inner = isArc(step.args.arc) ? step.args.arc : [];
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
		&& (v.on === undefined || typeof v.on === 'string') && (v.each === undefined || typeof v.each === 'boolean')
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

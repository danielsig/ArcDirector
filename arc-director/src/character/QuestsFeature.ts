import { Channel } from '../arc/Channel.js';
import { watchIsTrue } from '../arc/run.js';
import { isArc, type Arc, type ArcResult, type CountMap, type Step } from '../arc/arc-types.js';
import type { VerbArgMap, VerbDef } from '../arc/stock-verbs.js';
import { callEach, type RunnerCall } from '../director/director-types.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import { Feature, type FeatureTick, type PromptPart } from '../director/Feature.js';
import { watchProblem } from '../director/Watches.js';
import { idsInVal } from '../collective/who.js';
import { evaluate } from '../expr/eval.js';
import { Names, type Catalog } from '../expr/expr-types.js';
import { dummyEntity } from '../expr/natives.js';
import type { JsonValue } from '../json.js';
import { mapExpr, namesOf } from '../mind/ids.js';
import type { Mind } from '../mind/mind.js';
import { pay } from '../world/deal.js';
import { bundleText } from '../world/offers.js';
import type { ArcRunner } from './arc-runner.js';
import { Gamemaster } from './Gamemaster.js';
import { showNamingText, type NamingText } from './text-with-ids.js';

/**
 * What a quest's block holds: its steps in order, alternatives, steps in any order, and its endings; checked as a quest
 * is handed out, not as a constraint on its arc, which would reach into an ending's own block (`transfer`, `say`).
 */
const QUEST_PARTS = ['step', 'all', 'any', 'path', 'ending'];
const STEP_PARTS = ['step', 'all', 'any', 'path'];

/** The quest verbs (`withQuests`): the block verb and what its block holds, and dropping one. */
export const QUEST_VERB_DEFS = {
	quest: { args: { name: 'string', for: 'expr', text: 'text', giver: 'id?', each: 'bool?', arc: 'arc' }, help: 'gives a quest: its steps and endings in its block, the first ending whose watch holds ends it and runs its own block', channel: Channel.None, impact: 0.3 },
	step: { args: { text: 'text', until: 'watch' }, help: 'in a quest: done once its watch holds', channel: Channel.None },
	all: { args: { arc: 'arc' }, help: 'in a quest: its steps in any order', channel: Channel.None },
	any: { args: { arc: 'arc' }, help: 'in a quest: done when one of its steps or paths is', channel: Channel.None },
	path: { args: { text: 'text', arc: 'arc' }, help: 'in any: one way, its steps in order', channel: Channel.None },
	ending: { args: { name: 'string', when: 'watch', escrow: 'bool?', arc: 'arc?' }, help: 'in a quest: ends it once its watch holds and runs its block (transfer pays); none is a failure. quest.seconds: how long it was held', channel: Channel.None },
	drop_quest: { args: { name: 'string' }, help: 'takes back a quest you gave', channel: Channel.None },
} as const satisfies Record<string, VerbDef>;

/** One quest as the library keeps it: who gives it, who holds it, its block, and how far it got. */
export interface QuestRecord {
	name:string;
	giver:string;
	/** Who it is for: one, or several sharing it. */
	holders:string[];
	text:string;
	/** Who wrote it: a gamemaster pays from anyone, any other only from its giver. */
	writer:string;
	/** Game time it was handed out: `quest.seconds` counts from here. */
	since:number;
	/** Its block: steps, alternatives and endings. */
	arc:Arc;
	/** The steps done, by where they stand in the block (`0`, `2.1.0`). */
	done:string[];
	/** How it ended, once it did; whether its payout was made, or why not. */
	ended?:{ ending:string; at:number; refused?:NamingText };
}

/** What `onQuest` hears: a quest handed out, a step done, one ended (paid or not), one dropped. */
export interface QuestEvent {
	kind:'posted' | 'step' | 'ended' | 'dropped';
	quest:QuestRecord;
	/** The step done (`step`), or the ending reached (`ended`). */
	part?:string;
}

/** Where a step stands in its quest's block. */
type At = { step:Step; path:string };

/**
 * Quests (`withQuests`): library records like goals, handed out with `quest` by a gamemaster or by any mind whose kit
 * grants it, never through the host's transfers, so sight never shows one and it cannot be dropped or stolen. A quest
 * is the record of its endings: the first whose watch holds ends it and runs its block, whose `transfer` steps pay at
 * once, refused only by the game; an ending that pays nothing is a failure. Steps are its to-do list, shown as Next:
 * in order, `all { … }` in any order, `any { … }` and `path(text) { … }` for alternatives; they show progress, and
 * only endings end it. `quest.seconds` is how long it has been held, so a time limit is an ending. Every mind of its
 * giver and holders sees it in its prompt.
 */
export class QuestsFeature<TCtx = unknown> extends Feature<TCtx> {
	public override readonly order = 70;
	public override readonly saveKey = 'quests';
	private _quests:QuestRecord[] = [];
	private readonly _listeners:((event:QuestEvent)=>void)[] = [];

	/** Every quest, open and ended. */
	public get quests():readonly QuestRecord[] {
		return this._quests;
	}

	/** Hear each quest handed out, step done, ending reached and quest dropped: the HUD's hook. Each call adds a listener. */
	public onQuest(fn:(event:QuestEvent)=>void):this {
		this._listeners.push(fn);
		return this;
	}

	public override install():void {
		this.director.withVerbs((v) => {
			const defs:Readonly<Record<string, Omit<VerbDef, 'args' | 'channel'> & { args:VerbArgMap; channel:typeof Channel.None }>> = QUEST_VERB_DEFS;
			for (const [name, def] of Object.entries(defs)) {
				v.add(name, { ...def, handler: (call:RunnerCall<TCtx>) => this.run(call) });
			}
		});
	}

	/** `quest` hands one out, `drop_quest` takes one back; a part of a quest's block stands only in that block. */
	private run(call:RunnerCall<TCtx>):ArcResult {
		const { verb, args, runner } = call;
		if (verb === 'quest') {
			return this.post(runner, args);
		}
		if (verb === 'drop_quest') {
			const name = typeof args.name === 'string' ? args.name : '';
			const mine = this.open().filter((q) => q.name === name && (q.writer === runner.id || q.giver === runner.voice.id));
			mine.forEach((q) => this.drop(q));
			return mine.length > 0 ? { status: 'ok', verb } : { status: 'failed', verb, reason: `you gave no quest called ${name}` };
		}
		return { status: 'failed', verb, reason: `${verb} stands only inside a quest's block` };
	}

	/** Hand out a quest `runner` wrote, or why not. */
	private post(runner:ArcRunner<TCtx>, args:Record<string, unknown>):ArcResult {
		const fail = (reason:NamingText):ArcResult => ({ status: 'failed', verb: 'quest', reason });
		const name = typeof args.name === 'string' ? args.name.trim() : '';
		const text = typeof args.text === 'string' ? args.text.trim() : '';
		if (!name || !isArc(args.arc)) {
			return fail('quest needs a name and its block');
		}
		const holders = this.holdersOf(runner, args.for);
		if (holders.length === 0) {
			return fail('quest needs who it is for: for=Player, or for=[Player, Bram]');
		}
		const giver = typeof args.giver === 'string' && args.giver ? args.giver : runner.voice.id;
		const arc = args.arc;
		const endings = arc.filter((step) => step.verb === 'ending');
		if (endings.length === 0) {
			return fail('a quest ends only through its endings: give it at least one, ending(name, when=…)');
		}
		const stray = misplaced(arc, QUEST_PARTS);
		if (stray) {
			return fail(`${stray} does not stand in a quest's block: its steps, all, any, path and its endings do; what an ending runs goes in that ending's own { }`);
		}
		const byGamemaster = runner instanceof Gamemaster;
		// Only a gamemaster pays from anyone; any other quest pays from its giver.
		const stranger = byGamemaster ? undefined : endings.flatMap((ending) => this.payments(ending, giver)).find((p) => p.from !== giver);
		if (stranger) {
			return fail((show) => `a quest pays only from its giver, ${show(giver)}, not ${show(stranger.from)}`);
		}
		const draft:QuestRecord = { name, giver, holders, text, writer: runner.id, since: this.director.time, arc, done: [] };
		const broken = this.watchesOf(arc).map((watch) => watchProblem(watch, this.view(draft))).find(Boolean);
		if (broken) {
			return fail(broken);
		}
		const each = args.each === true ? holders.map((holder) => [holder]) : [holders];
		// What an escrowed ending pays leaves its payer now, into nothing, once per quest handed out; paid, it is made
		// again. An open quest of the same name is replaced: what it set aside comes back first, in the same deal.
		const replaced = this.open().filter((q) => q.name === name);
		const set = this.escrowed(draft, () => true).map((p) => ({ ...p, to: null }));
		const moves = [...replaced.flatMap((q) => this.returns(q, () => true)), ...each.flatMap(() => set)];
		const taken = moves.length > 0 ? pay(this.director.world, moves) : { ok: true };
		if (!taken.ok) {
			return fail((show) => `the reward cannot be set aside: ${showNamingText(taken.reason ?? 'refused', show)}`);
		}
		this._quests = [...this._quests.filter((q) => !replaced.includes(q)), ...each.map((some) => ({ ...draft, holders: some, arc: structuredClone(arc), done: [] }))];
		for (const quest of this._quests.slice(-each.length)) {
			this.director.pushEvent({ kind: 'Quest', text: (show) => `${show(giver)} gave ${quest.holders.map(show).join(' and ')} the quest ${name}: ${text}`, knownBy: [giver, ...quest.holders], major: true, remember: true });
			this.tell({ kind: 'posted', quest });
		}
		return { status: 'ok', verb: 'quest' };
	}

	/** Who `who` names, as `runner` sees them: one id, or an expression that picks characters. */
	private holdersOf(runner:ArcRunner<TCtx>, who:unknown):string[] {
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
		return quest.arc.filter((step) => step.verb === 'ending' && step.args.escrow === true && which(step)).flatMap((ending) => this.payments(ending, quest.giver));
	}

	/** The moves that give back what the escrowed endings of `quest` that `which` picks set aside: made for whoever paid. */
	private returns(quest:QuestRecord, which:(ending:Step)=>boolean) {
		return this.escrowed(quest, which).map((p) => ({ ...p, from: null, to: p.from }));
	}

	/** Give back what the escrowed endings of `quest` that `which` picks set aside. */
	private refund(quest:QuestRecord, which:(ending:Step)=>boolean):void {
		const back = this.returns(quest, which);
		if (back.length > 0) {
			pay(this.director.world, back);
		}
	}

	/** Each open quest moves on as its holders see the world: steps done, and the first ending whose watch holds. */
	public override beforeThinks({ think }:FeatureTick):void {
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
		const ctx = holder ? this.director.contextOf(holder.id) : undefined;
		const base = holder && ctx !== undefined ? this.director.catalogOf(holder, ctx) : undefined;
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
		const payments = this.payments(ending, quest.giver);
		// An escrowed reward left its payer when the quest was handed out: it is made for whom it pays.
		const moves = ending.args.escrow === true ? payments.map((p) => ({ ...p, from: null })) : payments;
		const paid = payments.length > 0 ? pay(this.director.world, moves) : { ok: true };
		// What the other escrowed endings set aside goes back, and this one's too when the game refused to pay it.
		this.refund(quest, (other) => other !== ending || !paid.ok);
		quest.ended = { ending: String(ending.args.name ?? ''), at: this.director.time, ...paid.ok ? {} : { refused: paid.reason ?? 'refused' } };
		const writer = this.director.gamemaster(quest.writer) ?? this.director.character(quest.writer) ?? this.director.collective(quest.writer);
		for (const step of (isArc(ending.args.arc) ? ending.args.arc : []).filter((s) => s.verb !== 'transfer' && s.verb !== 'give')) {
			void writer?.perform(step).catch(() => undefined);
		}
		const said = (show:(id:string)=>string):string => (paid.ok
			? payments.map((p) => ` ${show(p.from)} paid ${show(p.to)} ${bundleText(p.give)}.`).join('')
			: ` ${show(quest.giver)} could not pay: ${showNamingText(paid.reason ?? 'refused', show)}.`);
		this.director.pushEvent({ kind: 'QuestEnded', text: (show) => `${quest.name} ended: ${quest.ended!.ending}.${said(show)}`, knownBy: [quest.giver, ...quest.holders], major: true, remember: true });
		this.tell({ kind: 'ended', quest, part: quest.ended.ending });
	}

	private drop(quest:QuestRecord):void {
		this.refund(quest, () => true);
		this._quests = this._quests.filter((q) => q !== quest);
		this.director.pushEvent({ kind: 'QuestEnded', text: (show) => `${show(quest.giver)} took back the quest ${quest.name}.`, knownBy: [quest.giver, ...quest.holders], major: true, remember: true });
		this.tell({ kind: 'dropped', quest });
	}

	private tell(event:QuestEvent):void {
		callEach('onQuest', this._listeners, [event], (entry) => this.director.log(entry));
	}

	/** The open quests `mind` gives or holds, a line each: whose, what, what is next, and how each ending pays. */
	public override promptPart(mind:Mind<TCtx>):PromptPart | undefined {
		const ids = mind.thinksFor();
		const lines = this.open().filter((q) => ids.includes(q.giver) || q.holders.some((id) => ids.includes(id))).map((q) => this.line(q, mind, ids));
		return lines.length > 0 ? { quests: lines.join('\n') } : undefined;
	}

	/**
	 * One quest as `mind` reads it: `- FetchFlour, from Mira: Bring two Flour. Next: Buy two Flour. Ends: done when me is
	 * near Mira → Mira pays you 5 gold; late when quest.seconds > 600.` Each ending shows its watch: a 12B model told
	 * only the endings' names went the quest's way 2 times in 10, told their watches 10 in 10.
	 */
	private line(quest:QuestRecord, mind:Mind<TCtx>, ids:readonly string[]):string {
		const show = (id:string):string => (ids.includes(id) ? 'you' : mind.nameOf(id));
		const holds = quest.holders.some((id) => ids.includes(id));
		const whose = holds ? `from ${show(quest.giver)}` : `for ${quest.holders.map(show).join(' and ')}`;
		const next = this.nextOf(quest, quest.arc.filter((step) => step.verb !== 'ending'), '');
		// A watch reads from the first holder's view: its `me` is that holder, by name to anyone else.
		const names = namesOf(mind.persona.names);
		const watch = (when:unknown):string => mapExpr(String(when), (word) => (word === 'me' && !holds ? mind.nameOf(quest.holders[0]) : names(word)));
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
	public override recalled(mind:Mind<TCtx>, args:unknown):{ rows:readonly string[] } | undefined {
		const query = typeof(args as { query?:unknown })?.query === 'string' ? (args as { query:string }).query.toLowerCase().trim() : '';
		const ids = mind.thinksFor();
		const rows = this._quests
			.filter((q) => (ids.includes(q.giver) || q.holders.some((id) => ids.includes(id))) && (!query || `${q.name} ${q.text}`.toLowerCase().includes(query)))
			.map((q) => (q.ended ? `Quest ${q.name}: ${q.text}; it ended: ${q.ended.ending}` : this.line(q, mind, ids).slice(2)));
		return rows.length > 0 ? { rows } : undefined;
	}

	/** `quest`, as its watches read it (`quest.seconds`), and every quest's name. */
	public override knows(name:string):boolean {
		return name === 'quest' || this._quests.some((q) => q.name === name);
	}

	public override toJSON():JsonValue {
		return this._quests.map((quest) => ({ ...quest, ended: quest.ended && { ...quest.ended, refused: quest.ended.refused === undefined ? undefined : showNamingText(quest.ended.refused) } })) as unknown as JsonValue;
	}

	public override load(json:JsonValue | undefined):void {
		this._quests = Array.isArray(json) ? structuredClone(json) as unknown as QuestRecord[] : [];
	}
}

/** The first verb of `arc` (a quest's block, when `allowed` is its parts) that does not stand there; an ending's own block holds any. */
function misplaced(arc:Arc, allowed:readonly string[]):string | undefined {
	for (const step of arc) {
		if (!allowed.includes(step.verb)) {
			return step.verb;
		}
		const inner = step.verb === 'ending' || !isArc(step.args.arc) ? undefined : misplaced(step.args.arc, STEP_PARTS);
		if (inner) {
			return inner;
		}
	}
	return undefined;
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TCtx, TEntity> {
		/** {@link QuestsFeature}: `withQuests()`, then `getQuests()!.onQuest((event) => …)` for the HUD. */
		withQuests():this;
		getQuests():QuestsFeature<TCtx> | undefined;
	}
}
export function withQuests<TCtx>(this:ArcDirector<TCtx>):ArcDirector<TCtx> {
	return this.configureFeature(QuestsFeature<TCtx>, () => new QuestsFeature<TCtx>());
}

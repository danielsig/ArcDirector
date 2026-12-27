import { formatArc } from '../arc/arc-format.js';
import type { ArcResult, Step } from '../arc/arc-types.js';
import type { Law } from '../arc/laws.js';
import { stepDoing } from '../arc/stock-verbs.js';
import type { ArcRunner } from '../character/arc-runner.js';
import { Character } from '../character/Character.js';
import { joinTextWithIDs, namedText, namingText, showNamingText, showTextWithIDs, type NamingText, type TextWithIDs } from '../character/text-with-ids.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import { goTo, isByCharacter } from '../director/calls.js';
import type { CommandOrder, Order, RunnerCall } from '../director/director-types.js';
import { LAW_VERBS } from '../director/Dispatcher.js';
import { Feature, type PromptPart } from '../director/Feature.js';
import { collectiveOf } from '../director/Runners.js';
import { internalsOf } from '../internals.js';
import { isRecord, type JsonValue } from '../json.js';
import type { Mind } from '../mind/mind.js';
import { makesOut } from '../perception/earshot.js';
import { compact, defined, minBy, partition, uniq } from '../utils/collections.js';
import { isFallen, poseOf } from '../world/lookup.js';
import { distance } from '../world/vec.js';
import { Collective } from './Collective.js';
import { evaluateWho } from './who.js';

/** The verb a messenger runs while it carries orders: granted it by the library, in no kit. */
const CARRY_VERB = 'carry_orders';

/** What `withMessengers`' `carrier` is asked of each one an order does not reach from its giver. */
export interface MessengerAsk {
	/** Who gave the order: the one who spoke it. */
	by:string;
	/** Whom it is for. */
	to:string;
	/** `command`, `tell`, or a law verb (`law`, `unlaw`) where laws travel by messenger. */
	verb:string;
}

/** An order on its way, as `onOrder` hears of it. */
export interface CarriedOrder {
	/** Who gave it: the one who spoke it. */
	by:string;
	/** Who carries it. */
	carrier:string;
	/** Whom it is still for. */
	to:readonly string[];
	verb:string;
	/** What it says: a command's arc as written, a tell's words, a law step. */
	text:string;
	/** The game time it was given: a unit keeps it only if it is no older than the last word it had from its giver. */
	given:number;
}

/** An order sent with a carrier, landed on some it was for, or lost with its carrier (fallen, taken, sent elsewhere, no way there). */
export interface MessengerEvent {
	kind:'sent' | 'landed' | 'lost';
	order:CarriedOrder;
	/** Whom it landed on, for `landed`. */
	to?:readonly string[];
}

export interface MessengersOptions<TEntity = unknown> {
	/**
	 * Who carries an order to one it does not reach from its giver: a tag or name of the giver's own units (the nearest of
	 * them in its reach that carries nothing), or a function that picks a character or a thing by id, asked once for each
	 * one the order does not reach. None: no one, and an order reaches only those its giver reaches.
	 */
	carrier?:string | ((ask:MessengerAsk)=>string | undefined);
	/**
	 * Whether an order reaches `to` from `from`, its giver or its carrier, as they stand now; never asked of one with no
	 * body (a gamemaster, a hive), which reaches all. Undefined, and by default: whether `to` makes out `from`'s words
	 * (`withTalk`, `withHearing`), else sees it.
	 */
	reaches?:(from:string, to:string)=>boolean | undefined;
	/** Each order sent with a carrier, each landing, and each one lost with its carrier: for a HUD, or a looter's find. */
	onOrder?:(event:MessengerEvent)=>void;
	/**
	 * Whether a change to a collective's laws (`law`, `unlaw`) travels as its orders do, each unit keeping the laws as it
	 * last heard of them until a messenger brings the change: for every collective, or as asked of each one. Default off:
	 * laws reach every unit at once.
	 */
	lawsTravelByMessenger?:boolean | ((collective:Collective<TEntity>)=>boolean);
}

/** A `tell` on its way: its words kept by id, so a save keeps them. */
interface KeptTell {
	verb:'tell';
	words:TextWithIDs;
}

/** Word of a change to a collective's laws: the step that made it. Those it reaches hear of the laws as they stood then. */
interface LawsWord {
	verb:'laws';
	step:Step;
}

/** An order on its way, as the feature keeps it: its giver's runner by id, and the order itself, as it lands. */
interface OrderOnItsWay {
	authority:string;
	by:string;
	carrier:string;
	left:string[];
	order:CommandOrder | KeptTell | LawsWord;
	given:number;
}

/**
 * A change to a collective's laws, at a game time: the law of that name as it stood before, none where it was new, and the
 * units that have not heard of it yet.
 */
interface LawChange {
	at:number;
	name:string;
	before?:Law;
	unheardBy:string[];
}

/** A messenger's part of a save. */
interface MessengersJSON {
	orders:OrderOnItsWay[];
	heard:{ [unit:string]:{ [giver:string]:number } };
	laws:{ [collective:string]:LawChange[] };
}

/**
 * Orders travel: a `command` or `tell` lands at once on those its giver reaches ({@link MessengersOptions.reaches}), and a
 * messenger carries it to the rest, who start on it when it gets to them, and never if it falls on the way. A character
 * walks there by the world's routes, following one that moves; any other thing (an `Automaton`) waits where the game
 * puts it, landing the order on whom it reaches from there. Every order carries the game time it was given, and a unit
 * keeps one only if it is no older than the last it had from that giver, so a messenger that arrives late never undoes a
 * newer order. With `lawsTravelByMessenger`, a change to a collective's laws travels so too. Install with
 * `withMessengers`.
 */
export class MessengersFeature<TEntity = unknown> extends Feature<TEntity> {
	private _options:MessengersOptions<TEntity> = {};
	private _orders:OrderOnItsWay[] = [];
	/** The game time of the last word each unit had from each giver, by unit id and then giver id. */
	private _heard:MessengersJSON['heard'] = {};
	/** Each collective's law changes some of its units have not heard of yet, oldest first, by the collective's id. */
	private _laws:MessengersJSON['laws'] = {};
	/** Carriers sent off whose errand has not started yet. */
	private readonly _starting = new Set<string>();
	/** Each voice's collective's laws as they stood when it began a law step, by the voice's id. */
	private readonly _lawsBefore = new Map<string, Law[]>();

	public override readonly saveKey = 'messengers';

	public configure(options:MessengersOptions<TEntity>):this {
		this._options = { ...this._options, ...defined(options) };
		return this;
	}

	public override install():void {
		this.director.withVerbs((v) => v.add(CARRY_VERB, { help: 'carry orders to whom they are for', seen: 'carrying orders', handler: (call) => this.carry(call) }));
	}

	public override carriesOrder(call:RunnerCall<TEntity>, authority:ArcRunner<TEntity>, order:Order, troops:readonly Character<TEntity>[]):ArcResult | undefined {
		const voice = call.runner;
		const free = troops.filter((c) => !this.isCarrying(c.id));
		if (free.length === 0) {
			return { status: 'failed', verb: order.verb, reason: (show) => `${troops.map((c) => show(c.id)).join(', ')} ${troops.length === 1 ? 'is' : 'are'} carrying orders` };
		}
		// Into a relay, an order goes to whoever its giver heard on it, and lands only where it truly carries.
		const relays = this.director.getRelays();
		const [inReach, far] = partition(free, (c) => this.reaches(voice, c.id) || (!!relays && internalsOf(relays).relayFor(voice.id, c.id) !== undefined));
		const sent = new Map<string, string[]>();
		const unreached:string[] = [];
		for (const to of far) {
			const carrier = this.pickCarrier(authority, voice, to.id, order.verb, [...sent.keys()]);
			if (carrier === undefined) {
				unreached.push(to.id);
				continue;
			}
			sent.set(carrier, [...sent.get(carrier) ?? [], to.id]);
		}
		// A messenger is sent, not ordered.
		const near = inReach.filter((c) => !sent.has(c.id));
		const landed = near.filter((c) => this.reaches(voice, c.id));
		const given = this.director.time;
		const notes:(NamingText | undefined)[] = [];
		if (landed.length > 0) {
			this.hear(landed.map((c) => c.id), authority.id, given);
			notes.push(this.landOrder(authority, order, landed).reason);
		}
		for (const [carrier, to] of sent) {
			this.send({ authority: authority.id, by: voice.id, carrier, left: to, order: order.verb === 'tell' ? { verb: 'tell', words: namedText(order.text) } : order, given });
			notes.push((show) => `${show(carrier)} carries it to ${to.map(show).join(', ')}`);
		}
		if (unreached.length > 0) {
			notes.push((show) => `your order does not reach ${unreached.map(show).join(', ')} from here${this._options.carrier === undefined ? '' : ', and no messenger is free'}`);
		}
		const reason = (show:(id:string)=>string):string => compact(notes.map((note) => note && showNamingText(note, show))).join('; ');
		return { status: near.length > 0 || sent.size > 0 ? 'ok' : 'failed', verb: order.verb, reason };
	}

	/** Each of `laws` as it stood before the first change to it that `member` has not heard of. */
	public override getLawsFor(collective:Collective<TEntity>, member:Character<TEntity>, laws:readonly Law[]):readonly Law[] {
		const unheard = (this._laws[collective.id] ?? []).filter((change) => change.unheardBy.includes(member.id));
		if (unheard.length === 0) {
			return laws;
		}
		const first = new Map<string, LawChange>();
		unheard.forEach((change) => first.has(change.name) || first.set(change.name, change));
		const kept = laws.flatMap((law) => (first.has(law.name) ? compact([first.get(law.name)!.before]) : [law]));
		const unlawed = compact([...first.values()].filter((change) => !laws.some((law) => law.name === change.name)).map((change) => change.before));
		return [...kept, ...unlawed];
	}

	public override stepStarts(runner:ArcRunner<TEntity>, step:Step):void {
		const collective = this.lawsTravelFrom(runner, step);
		if (collective) {
			this._lawsBefore.set(runner.id, structuredClone(collective.laws));
		}
	}

	public override stepEnded(runner:ArcRunner<TEntity>, step:Step, result:ArcResult):void {
		const before = this._lawsBefore.get(runner.id);
		this._lawsBefore.delete(runner.id);
		const collective = this.lawsTravelFrom(runner, step);
		if (!before || !collective || result.status !== 'ok') {
			return;
		}
		const shape = (law:Law | undefined):string => JSON.stringify(law && { ...law, progress: undefined });
		const names = uniq([...before, ...collective.laws].map((law) => law.name));
		const changed = names.filter((name) => shape(before.find((law) => law.name === name)) !== shape(collective.laws.find((law) => law.name === name)));
		if (changed.length === 0) {
			return;
		}
		// Those whom the laws changed reach, by their `who` as it was and as it is, but those out of the voice's reach have
		// not heard of them.
		const catalog = internalsOf(this.director).watches.catalog(collective.voice);
		const whos = changed.flatMap((name) => [before, collective.laws].flatMap((laws) => laws.filter((law) => law.name === name).map((law) => law.who)));
		const units = catalog ? uniq(whos.flatMap((who) => evaluateWho(who, catalog, collective))).filter((c) => collective.canCommand(c)) : [];
		const [near, far] = partition(units.map((c) => c.id), (id) => this.reaches(runner, id));
		const now = this.director.time;
		this.hear(near, collective.id, now);
		if (far.length === 0) {
			return;
		}
		const log = this._laws[collective.id] ??= [];
		changed.forEach((name) => log.push({ at: now, name, before: before.find((law) => law.name === name), unheardBy: [...far] }));
		const carrier = this.pickCarrier(collective, runner, far[0], step.verb, []);
		if (carrier !== undefined) {
			this.send({ authority: collective.id, by: runner.id, carrier, left: far.filter((id) => id !== carrier), order: { verb: 'laws', step }, given: now });
		}
	}

	/**
	 * The newest command on its way to `character` that it will keep, by whom and what it starts with, in that step's words:
	 * `Messenger1 brings an order (cleaving Raider1)`. Only the newest, however many messengers are on their way.
	 */
	public override rosterDoing(collective:Collective<TEntity>, character:Character<TEntity>, mind:Mind<TEntity>):string | undefined {
		const heard = this._heard[character.id]?.[collective.id] ?? -Infinity;
		const coming = this._orders.filter((record) => record.authority === collective.id && record.order.verb === 'command' && record.given >= heard && record.left.includes(character.id));
		const newest = coming.reduce<OrderOnItsWay | undefined>((best, record) => (best && best.given > record.given ? best : record), undefined);
		const first = newest?.order.verb === 'command' ? newest.order.arc[0] : undefined;
		const name = (id:string):string => mind.nameOf(id) || id;
		return newest && `${name(newest.carrier)} brings an order${first ? ` (${stepDoing(first, this.director.verbs, name)})` : ''}`;
	}

	/** The commander reads how far its orders reach, under its roster. */
	public override promptPart(mind:Mind<TEntity>):PromptPart | undefined {
		const owner = mind.owner;
		if (!(owner instanceof Collective) || !owner.commander) {
			return undefined;
		}
		const laws = this.isLawTraveling(owner) ? ' A change to your laws travels the same way.' : '';
		return { section: this._options.carrier === undefined
			? `An order reaches at once only those in earshot of you: go to the others to order them.${laws}`
			: `An order reaches at once only those in earshot of you. A messenger carries it to the rest: until it arrives they keep doing what they did.${laws}` };
	}

	/** Each order whose carrier is gone, fallen, taken or set to other work is lost; those it was for who are gone are left out. */
	public override afterMoves():void {
		const { world } = this.director;
		const { runners } = internalsOf(this.director);
		for (const record of [...this._orders]) {
			record.left = record.left.filter((id) => this.director.character(id) && !isFallen(world, id));
			const runner = runners.rows.get(record.carrier)?.runner;
			const state = runner?.programState();
			const isCarrying = !!runner && !isFallen(world, record.carrier) && (!world || world.find(record.carrier) !== undefined)
				&& (this._starting.has(record.carrier) || (!!state?.running && state.arc.some((step) => step.verb === CARRY_VERB)));
			if (!isCarrying) {
				this.lose(record);
			}
			else if (record.left.length === 0) {
				this._orders = this._orders.filter((one) => one !== record);
			}
		}
	}

	/** What is kept of a runner that left: the word it had and gave, and the law changes it had not heard of. */
	public override runnerRemoved(runner:ArcRunner<TEntity>):void {
		delete this._heard[runner.id];
		delete this._laws[runner.id];
		Object.values(this._heard).forEach((heard) => delete heard[runner.id]);
		this.strike(runner.id);
	}

	/** A carrier that leaves its giver's collective loses what it carried. */
	public override characterMoved(character:Character<TEntity>, from?:Collective<TEntity>):void {
		this._orders.filter((record) => record.carrier === character.id && record.authority === from?.id).forEach((record) => this.lose(record));
	}

	public override toJSON():unknown {
		return structuredClone({ orders: this._orders, heard: this._heard, laws: this._laws });
	}

	public override load(json:JsonValue | undefined):void {
		const saved = isRecord(json) ? json as unknown as Partial<MessengersJSON> : {};
		this._orders = Array.isArray(saved.orders) ? saved.orders.filter((record) => isRecord(record) && typeof record.carrier === 'string' && Array.isArray(record.left)) : [];
		this._heard = isRecord(saved.heard) ? saved.heard : {};
		this._laws = isRecord(saved.laws) ? saved.laws : {};
		this._starting.clear();
	}

	/**
	 * `carry_orders`: lands what it carries on each one it reaches, and walks to the nearest one left, again until
	 * no one is; one that cannot walk (a thing) waits for whom it carries to come within its reach.
	 */
	private async carry(call:RunnerCall<TEntity>):Promise<ArcResult> {
		const me = call.runner.id;
		this._starting.delete(me);
		for (;;) {
			this.landAround(call.runner);
			const left = this.carriedBy(me).flatMap((record) => record.left);
			if (left.length === 0) {
				return { status: 'ok', verb: CARRY_VERB };
			}
			if (!isByCharacter(call)) {
				// Until someone it carries for comes within its reach, or it carries nothing any more.
				const waited = await call.wait(Infinity, () => {
					const still = this.carriedBy(me).flatMap((record) => record.left);
					return still.length === 0 || still.some((id) => this.reaches(call.runner, id));
				});
				if (waited.status !== 'ok') {
					return waited;
				}
				continue;
			}
			const world = this.director.world;
			const at = world && poseOf(world, me)?.point;
			const next = minBy(left, (id) => {
				const point = world && poseOf(world, id)?.point;
				return at && point ? distance(at, point) : Infinity;
			})!;
			const isLeft = ():boolean => this.carriedBy(me).some((record) => record.left.includes(next));
			const went = await goTo(call, next, { check: () => (this.landAround(call.runner), isLeft() ? undefined : 'reached') });
			if (went.status === 'stopped') {
				return went;
			}
			if (went.status === 'failed') {
				this.carriedBy(me).forEach((record) => this.lose(record));
				return { status: 'failed', verb: CARRY_VERB, reason: (show) => `no way to ${show(next)}` };
			}
			this.landAround(call.runner);
			// Beside them, it hands the order over, whatever `reaches` says from afar.
			this.carriedBy(me).filter((record) => record.left.includes(next)).forEach((record) => this.landOn(record, [next]));
		}
	}

	/** The orders carrier `id` carries. */
	private carriedBy(id:string):OrderOnItsWay[] {
		return this._orders.filter((record) => record.carrier === id);
	}

	private isCarrying(id:string):boolean {
		return this._orders.some((record) => record.carrier === id);
	}

	/** Whether an order reaches `to` from `from` as they stand: from one with no body, always; else by `reaches`, else by earshot. */
	private reaches(from:ArcRunner<TEntity>, to:string):boolean {
		if (!from.embodied) {
			return true;
		}
		return this._options.reaches?.(from.id, to) ?? makesOut(this.director, from.id, to);
	}

	/**
	 * Who carries `voice`'s order to `to`: what `carrier` picks; for a tag or name, the one already `picked` for this
	 * order, else the nearest of `authority`'s own that `voice` reaches and that carries nothing.
	 */
	private pickCarrier(authority:ArcRunner<TEntity>, voice:ArcRunner<TEntity>, to:string, verb:string, picked:readonly string[]):string | undefined {
		const { carrier } = this._options;
		if (typeof carrier === 'function') {
			return carrier({ by: voice.id, to, verb });
		}
		if (carrier === undefined || picked.length > 0) {
			return picked[0];
		}
		const world = this.director.world;
		const at = world && poseOf(world, voice.id)?.point;
		const able = authority.getFollowers().filter((c) => (c.id === carrier || c.tags.includes(carrier)) && !this.isCarrying(c.id) && this.reaches(voice, c.id));
		return minBy(able, (c) => {
			const point = world && poseOf(world, c.id)?.point;
			return at && point ? distance(at, point) : Infinity;
		})?.id;
	}

	/** `record` is on its way: its carrier is set to it, unless at it already, and `onOrder` hears it sent. */
	private send(record:OrderOnItsWay):void {
		if (record.left.length === 0) {
			return;
		}
		const wasCarrying = this.isCarrying(record.carrier);
		this._orders.push(record);
		this._options.onOrder?.({ kind: 'sent', order: this.carried(record) });
		if (wasCarrying) {
			return;
		}
		const runner = internalsOf(this.director).runners.getOrAddRunner(record.carrier);
		const arc = [{ verb: CARRY_VERB, args: {}, granted: true }];
		this._starting.add(record.carrier);
		const errand = runner instanceof Character ? runner.obey(arc) : runner.enact(arc);
		void errand.finally(() => this._starting.delete(record.carrier));
	}

	/** What `carrier` carries lands on each one it reaches from where it stands. */
	private landAround(carrier:ArcRunner<TEntity>):void {
		for (const record of this.carriedBy(carrier.id)) {
			const reached = record.left.filter((id) => this.reaches(carrier, id));
			if (reached.length > 0) {
				this.landOn(record, reached);
			}
		}
	}

	/**
	 * `record` lands on `ids`: those reached together take a command as one group, and only those who had no newer word
	 * from its giver; a tell's minds hear it, by its carrier; a law's units hear of the laws as they stood when it was given.
	 */
	private landOn(record:OrderOnItsWay, ids:readonly string[]):void {
		record.left = record.left.filter((id) => !ids.includes(id));
		if (record.left.length === 0) {
			this._orders = this._orders.filter((one) => one !== record);
		}
		const authority = internalsOf(this.director).runners.rows.get(record.authority)?.runner;
		if (!authority) {
			return;
		}
		const troops = compact(ids.map((id) => this.director.character(id))).filter((c) => authority.canCommand(c));
		const { order } = record;
		const fresh = order.verb === 'tell' ? troops.filter((c) => c.mind) : troops.filter((c) => (this._heard[c.id]?.[record.authority] ?? -Infinity) <= record.given);
		if (order.verb !== 'tell') {
			this.hear(fresh.map((c) => c.id), record.authority, record.given);
		}
		if (fresh.length > 0 && order.verb !== 'laws') {
			this.landOrder(authority, order.verb === 'tell' ? { verb: 'tell', text: namingText(joinTextWithIDs('Word from ', ['', record.by, ''], ', by ', ['', record.carrier, ''], ': ', order.words)) } : order, fresh);
		}
		this._options.onOrder?.({ kind: 'landed', order: this.carried(record), to: fresh.map((c) => c.id) });
	}

	/** `record` is lost with its carrier. */
	private lose(record:OrderOnItsWay):void {
		this._orders = this._orders.filter((one) => one !== record);
		this._options.onOrder?.({ kind: 'lost', order: this.carried(record) });
	}

	/**
	 * Units `ids` had word from `giver` given at `at`, unless they had a newer one: with it, the laws as they stood then,
	 * so each change to them made by then is no longer unheard by them.
	 */
	private hear(ids:readonly string[], giver:string, at:number):void {
		for (const id of ids) {
			const heard = this._heard[id] ??= {};
			heard[giver] = Math.max(heard[giver] ?? -Infinity, at);
		}
		const log = this._laws[giver];
		if (log) {
			log.forEach((change) => {
				change.unheardBy = change.at <= at ? change.unheardBy.filter((id) => !ids.includes(id)) : change.unheardBy;
			});
			this.keepUnheard(giver);
		}
	}

	/** Unit `id` is no longer waiting to hear of any law change. */
	private strike(id:string):void {
		for (const giver of Object.keys(this._laws)) {
			this._laws[giver].forEach((change) => {
				change.unheardBy = change.unheardBy.filter((one) => one !== id);
			});
			this.keepUnheard(giver);
		}
	}

	/** `giver`'s law changes that some unit has not heard of yet; none, and it keeps none. */
	private keepUnheard(giver:string):void {
		const left = this._laws[giver].filter((change) => change.unheardBy.length > 0);
		if (left.length > 0) {
			this._laws[giver] = left;
		}
		else {
			delete this._laws[giver];
		}
	}

	/** The collective whose laws `step`, run by `runner`, changes, where they travel by messenger. */
	private lawsTravelFrom(runner:ArcRunner<TEntity>, step:Step):Collective<TEntity> | undefined {
		const collective = runner.isVoice ? collectiveOf(runner) : undefined;
		return collective && LAW_VERBS.has(step.verb) && this.isLawTraveling(collective) ? collective : undefined;
	}

	/** Whether a change to `collective`'s laws travels by messenger, as `lawsTravelByMessenger` says. */
	private isLawTraveling(collective:Collective<TEntity>):boolean {
		const travels = this._options.lawsTravelByMessenger;
		return typeof travels === 'function' ? travels(collective) : travels ?? false;
	}

	/** `record` as `onOrder` hears of it. */
	private carried(record:OrderOnItsWay):CarriedOrder {
		const { order } = record;
		const text = order.verb === 'tell' ? showTextWithIDs(order.words) : formatArc(order.verb === 'command' ? order.arc : [order.step], this.director.verbs);
		return { by: record.by, carrier: record.carrier, to: [...record.left], verb: order.verb === 'laws' ? order.step.verb : order.verb, text, given: record.given };
	}
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/**
		 * {@link MessengersFeature}: an order lands at once on those its giver reaches, and a messenger carries it to the
		 * rest: `withMessengers({ carrier: 'Messenger' })`.
		 */
		withMessengers(options:MessengersOptions<TEntity>):this;
		getMessengers():MessengersFeature<TEntity> | undefined;
	}
}
export function withMessengers<TEntity>(this:ArcDirector<TEntity>, options:MessengersOptions<TEntity>):ArcDirector<TEntity> {
	return this.configureFeature(MessengersFeature<TEntity>, () => new MessengersFeature<TEntity>(), (feature) => feature.configure(options));
}

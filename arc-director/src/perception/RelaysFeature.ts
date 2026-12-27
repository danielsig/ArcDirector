import type { ArcDirector } from '../director/ArcDirector.js';
import { Feature, type FeatureFields, type FeatureTick } from '../director/Feature.js';
import { hand, internalsOf } from '../internals.js';
import { isRecord, type JsonValue } from '../json.js';
import { namedText, readTextWithIDs, type NamingText } from '../character/text-with-ids.js';
import type { Manner } from '../mind/mind-types.js';
import type { RelayedLine, RelayHearer, SpeechUtterance } from '../mind/talk.js';
import { poseOf } from '../world/lookup.js';
import { loudnessFor, SPEAKING } from './hearing.js';
import { distance } from '../world/vec.js';
import { getOrAdd, groupBy, sortBy, uniq } from '../utils/collections.js';

/**
 * A thing or a character that takes in what is said where it stands and gives it out where the other relays on its feed
 * stand: a radio, an echo charm, a crier's horn, a party chat on each of its members.
 */
export interface RelaySpec {
	/** Whom or what it stands at, by id, read each time: a handset's holder. Default: the thing of its own name; none: nowhere. */
	on?:string | (()=>string | undefined);
	/** The feed it is on, read each time (a dial's value); none: off. Relays on one feed pass on what any of them takes in. */
	feed:string | (()=>string | undefined);
	/**
	 * It hears what is said within this many paces, as an ear would whose reach that is: words to about half, muffled past
	 * that (`withHearing`). 0: only what the one it is on says into it. None: it hears nothing.
	 */
	hears?:number;
	/** It plays what its feed carries as a voice heard this many paces off: words to about half. 0: only to the one it is on. None: it plays nothing. */
	plays?:number;
	/** It takes a line in only when it is said to the relay, or to someone its speaker heard over it; read each time. Default: an open mic. */
	isPushToTalk?:boolean | (()=>boolean);
	/** How clearly it gets what relay `from` took in, 0 to 1: under 1 muffled, 0 nothing (too far, jammed, cut). Default 1. */
	clarity?:(from:string)=>number;
	/** Game seconds from taken in at relay `from` to given out here. Default 0. */
	delay?:number | ((from:string)=>number);
	/** How what comes through it is told. Default `over <its name>`; a game's own: `in party chat`, `on the news`. */
	told?:NamingText;
}

/** What `withRelays` takes. */
export interface RelaysOptions {
	/** Most relayed lines meant for no one a mind listens through that it is told a thought, the newest kept. Default 5. */
	limit?:number;
}

/** What the relays hand talk besides a feature's own. */
export interface RelaysFields<TEntity> extends FeatureFields<TEntity> {
	/**
	 * `line`, said where its speaker stands, carried to whoever the relays that take it in reach: told now where it comes
	 * at once, and when its `delay` is up where it lags. Gives who made out its words now.
	 */
	carry(line:RelayedLine, utterance:SpeechUtterance, words?:number):string[];
	/** The relay `to` names for `speakerID`: `to` itself, else the one `speakerID` last heard `to` over; none for anyone else. */
	relayFor(speakerID:string, to:string):string | undefined;
	/** Whether relay `id` takes in `speakerID`'s words now, as it stands. */
	takesIn(speakerID:string, id:string):boolean;
	/** The relays that take in `speakerID`'s words now or that it heard anyone over: whom it heard on each, the newest last. */
	relaysOf(speakerID:string):{ via:string; ids:string[]; takesIn:boolean; isPushToTalk:boolean }[];
}

/** How a line from one speaker reaches one listener: over which relay, from which one that took it in, how clearly, how late. */
interface Route {
	via:string;
	from:string;
	clarity:number;
	delay:number;
}

/** Lines on their way to where they lag to: when they are given out, and to whom. */
interface Lagging {
	at:number;
	line:RelayedLine;
	hearers:RelayHearer[];
	/** The line as it was said, with its voice; a line from a save has none. */
	utterance?:SpeechUtterance;
}

/** A value of a spec's, as it stands now. */
function current<T>(value:T | (()=>T)):T {
	return typeof value === 'function' ? (value as ()=>T)() : value;
}

/**
 * Relays (`addRelays({ Charm1: { on: () => holderOf('Charm1'), feed: 'watch', hears: 0, plays: 0 } })`): a line said
 * within a relay's `hears` reaches whoever stands within `plays` of every other relay on its feed, after its `delay`, its
 * words made out only where the mic, the speaker and `clarity` all carry them. Each listener is told it once, by the
 * clearest way, `over` that relay; one who made out its words where it was said is not told again. It wakes a mind as a
 * line in the room does, and at most `limit` lines meant for no one it listens through wait for its next thought. Whom a
 * character speaks to over a relay is whom it heard over it, whoever holds the far end now. Needs `withTalk`. The rules:
 * the README's Relays.
 */
export class RelaysFeature<TEntity = unknown> extends Feature<TEntity> {
	private readonly _relays = new Map<string, RelaySpec>();
	private _options:Required<RelaysOptions> = { limit: 5 };
	/** Lines on their way, soonest first. */
	private _lagging:Lagging[] = [];
	/** Whom each character heard over a relay, by id: the relay each voice last came out of at its end, the newest last. */
	private readonly _heard = new Map<string, Map<string, string>>();

	public override readonly order = 41;
	public override readonly saveKey = 'relays';

	constructor() {
		super();
		hand(this, {
			carry: (line, utterance) => this.carry(line, utterance),
			relayFor: (speakerID, to) => (this._relays.has(to) ? to : this._heard.get(speakerID)?.get(to)),
			takesIn: (speakerID, id) => this.micClarity(speakerID, id) >= 1,
			relaysOf: (speakerID) => this.relaysOf(speakerID),
		} satisfies Omit<RelaysFields<TEntity>, keyof FeatureFields<TEntity>>);
	}

	/** Its settings; one handed over as `undefined` keeps what it was. */
	public configure({ limit }:RelaysOptions):this {
		this._options = { limit: limit ?? this._options.limit };
		return this;
	}

	/** Adds relay `id`, or replaces the one of that id. */
	public add(id:string, spec:RelaySpec):this {
		this._relays.set(id, spec);
		return this;
	}

	/** Removes relays by id; lines on their way over them still arrive. */
	public remove(...ids:string[]):this {
		ids.forEach((id) => this._relays.delete(id));
		return this;
	}

	/** Relay `id`'s spec, if there is one. */
	public getRelay(id:string):Readonly<RelaySpec> | undefined {
		return this._relays.get(id);
	}

	/** How character `toID` makes out what `fromID` says to it now over the relays, by the clearest way: its `words`, `muffled`, or not at all. */
	public carries(fromID:string, toID:string):'words' | 'muffled' | undefined {
		const route = this.routes(fromID, [toID]).get(toID);
		return route === undefined ? undefined : route.clarity >= 1 ? 'words' : 'muffled';
	}

	/** A line that came over a relay is said so: `over Charm1`, or as its `told` says. */
	public override manner({ via }:Manner):NamingText | undefined {
		return via === undefined ? undefined : this.told(via);
	}

	public override afterMoves({ now }:FeatureTick):void {
		while (this._lagging.length > 0 && this._lagging[0].at <= now) {
			const { line, hearers, utterance } = this._lagging.shift()!;
			this.tell(line, hearers, utterance);
		}
	}

	public override toJSON():unknown {
		return {
			lagging: this._lagging.map(({ at, line, hearers }) => ({ at, line, hearers })),
			heard: Object.fromEntries([...this._heard].map(([id, speakers]) => [id, Object.fromEntries(speakers)])),
		};
	}

	public override load(json:JsonValue | undefined):void {
		this._lagging = [];
		this._heard.clear();
		if (!isRecord(json)) {
			return;
		}
		for (const row of Array.isArray(json.lagging) ? json.lagging : []) {
			if (isRecord(row) && typeof row.at === 'number' && isRecord(row.line) && Array.isArray(row.hearers)) {
				const line = row.line as unknown as RelayedLine;
				const hearers = (row.hearers as unknown as RelayHearer[]).map((hearer) => ({ ...hearer, over: readTextWithIDs(hearer.over) }));
				this._lagging.push({ at: row.at, line: { ...line, said: readTextWithIDs(line.said) }, hearers });
			}
		}
		for (const [id, speakers] of Object.entries(isRecord(json.heard) ? json.heard : {})) {
			this._heard.set(id, new Map(Object.entries(isRecord(speakers) ? speakers : {}).map(([speaker, via]) => [speaker, String(via)])));
		}
	}

	/** See {@link RelaysFields.carry}. */
	private carry(line:RelayedLine, utterance:SpeechUtterance, words?:number):string[] {
		const hearers = [...this.routes(line.speakerID, line.targets, words)].filter(([id]) => id !== line.speakerID);
		const [due, later] = [hearers.filter(([, route]) => route.delay <= 0), hearers.filter(([, route]) => route.delay > 0)];
		for (const [delay, group] of groupBy(later, ([, route]) => route.delay)) {
			const at = line.timestamp + delay;
			this._lagging.push({ at, line, hearers: group.map(([id, route]) => this.hearer(id, route)), utterance });
		}
		this._lagging = sortBy(this._lagging, (lag) => lag.at);
		return this.tell(line, due.map(([id, route]) => this.hearer(id, route)), utterance);
	}

	/** Tells `hearers` `line` through talk, and keeps whom each of them heard over a relay; gives who made out its words. */
	private tell(line:RelayedLine, hearers:readonly RelayHearer[], utterance?:SpeechUtterance):string[] {
		const talk = this.director.getTalk();
		if (!talk || hearers.length === 0) {
			return [];
		}
		for (const { listenerID, via } of hearers) {
			const heard = getOrAdd(this._heard, listenerID, () => new Map<string, string>());
			heard.delete(line.speakerID);
			heard.set(line.speakerID, via);
		}
		return internalsOf(talk).tellOver(line, hearers, this._options.limit, utterance);
	}

	private hearer(listenerID:string, { via, clarity }:Route):RelayHearer {
		return { listenerID, via, over: namedText(this.told(via)), clear: clarity >= 1 };
	}

	/** How what comes over relay `id` is told. */
	private told(id:string):NamingText {
		return this._relays.get(id)?.told ?? ((name) => `over ${name(id)}`);
	}

	/** How clearly relay `id` takes in what `speakerID` says now, plainly or as loud as `words` ({@link leg}). */
	private micClarity(speakerID:string, id:string, words = SPEAKING):number {
		const spec = this._relays.get(id);
		const at = spec && this.placeOf(id, spec);
		return spec?.hears === undefined || at === undefined || current(spec.feed) === undefined ? 0 : this.leg(speakerID, at, spec.hears, words);
	}

	/** See {@link RelaysFields.relaysOf}. */
	private relaysOf(speakerID:string):{ via:string; ids:string[]; takesIn:boolean; isPushToTalk:boolean }[] {
		const heard = [...this._heard.get(speakerID) ?? []];
		return [...this._relays].flatMap(([via, spec]) => {
			const ids = heard.filter(([, relay]) => relay === via).map(([id]) => id);
			const takesIn = this.micClarity(speakerID, via) >= 1;
			return takesIn || ids.length > 0 ? [{ via, ids, takesIn, isPushToTalk: current(spec.isPushToTalk ?? false) }] : [];
		});
	}

	/**
	 * Whom what `speakerID` says to `targets` now reaches over the relays, each by its clearest way (then its soonest): every
	 * relay that takes it in passes it to the others on its feed that play, each to whoever stands within its `plays`. A
	 * push-to-talk relay takes in only a line to it, or to someone `speakerID` heard over it.
	 */
	private routes(speakerID:string, targets:readonly string[] = [], words = SPEAKING):Map<string, Route> {
		const best = new Map<string, Route>();
		for (const [from, taker] of this._relays) {
			const feed = current(taker.feed);
			const keyed = !current(taker.isPushToTalk ?? false) || targets.some((id) => id === from || this._heard.get(speakerID)?.get(id) === from);
			const heard = keyed ? this.micClarity(speakerID, from, words) : 0;
			for (const [via, relay] of heard > 0 ? this._relays : []) {
				const place = via === from || relay.plays === undefined || current(relay.feed) !== feed ? undefined : this.placeOf(via, relay);
				const clarity = place === undefined ? 0 : Math.min(heard, relay.clarity?.(from) ?? 1);
				const delay = typeof relay.delay === 'function' ? relay.delay(from) : relay.delay ?? 0;
				for (const id of place === undefined || clarity <= 0 ? [] : this.listenersAt(place, relay.plays!)) {
					const had = best.get(id);
					const clear = Math.min(clarity, this.leg(place!, id, relay.plays!));
					if (clear > 0 && (!had || clear > had.clarity || (clear === had.clarity && delay < had.delay))) {
						best.set(id, { via, from, clarity: clear, delay });
					}
				}
			}
		}
		return best;
	}

	/**
	 * How clearly what is said at `from` is made out at `to`, carried as by a voice heard `paces` off (0: only the one it
	 * is at) said as loud as `words`: 1 its words, 0.5 muffled, 0 not at all. By hearing's measure where the world places
	 * both, walls and noise as at any ear; else, within the paces, its words.
	 */
	private leg(from:string, to:string, paces:number, words = SPEAKING):number {
		if (from === to) {
			return 1;
		}
		if (!this.isWithin(from, to, paces)) {
			return 0;
		}
		const world = this.director.world;
		const hearing = world && poseOf(world, from) && poseOf(world, to) ? this.director.getHearing() : undefined;
		const heard = hearing ? hearing.speech(from, to, { words: (words * loudnessFor(paces)) / SPEAKING }) : 'words';
		return heard === 'words' ? 1 : heard === 'muffled' ? 0.5 : 0;
	}

	/** Where relay `id` stands now, by the id of what it is on; none while it is on no one. */
	private placeOf(id:string, spec:RelaySpec):string | undefined {
		return spec.on === undefined ? id : current(spec.on);
	}

	/** Who stands within `paces` of `place`: only `place` itself for 0. */
	private listenersAt(place:string, paces:number):string[] {
		if (paces <= 0) {
			return [place];
		}
		const others = this.director.getTalk()?.sense.others(place) ?? [];
		return uniq([place, ...others]).filter((id) => this.isWithin(place, id, paces));
	}

	/** Whether `id` stands within `paces` of `place` (0: is it): measured where the world places both, else talk's range. */
	private isWithin(place:string, id:string, paces:number):boolean {
		if (id === place) {
			return true;
		}
		if (paces <= 0) {
			return false;
		}
		const world = this.director.world;
		const [a, b] = world ? [poseOf(world, place), poseOf(world, id)] : [];
		return a && b ? distance(a.point, b.point) <= paces : this.director.getTalk()?.sense.inRange(place, id) ?? false;
	}
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/** {@link RelaysFeature}: `addRelays({ Charm1: { on: () => holderOf('Charm1'), feed: 'watch', hears: 0, plays: 0 } })`. An id added before is replaced. */
		addRelays(relays:{ readonly [id:string]:RelaySpec }):this;
		/** {@link RelaysFeature}'s settings: `withRelays({ limit: 3 })`. */
		withRelays(options:RelaysOptions):this;
		getRelays():RelaysFeature<TEntity> | undefined;
	}
}
export function addRelays<TEntity>(this:ArcDirector<TEntity>, relays:{ readonly [id:string]:RelaySpec }):ArcDirector<TEntity> {
	return this.configureFeature(RelaysFeature<TEntity>, () => new RelaysFeature<TEntity>(), (feature) => Object.entries(relays).forEach(([id, spec]) => feature.add(id, spec)));
}
export function withRelays<TEntity>(this:ArcDirector<TEntity>, options:RelaysOptions):ArcDirector<TEntity> {
	return this.configureFeature(RelaysFeature<TEntity>, () => new RelaysFeature<TEntity>(), (feature) => feature.configure(options));
}

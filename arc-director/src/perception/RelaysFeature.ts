import { Channel } from '../arc/Channel.js';
import type { ArcResult } from '../arc/arc-types.js';
import type { VerbDef } from '../arc/stock-verbs.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import type { RunnerCall } from '../director/director-types.js';
import type { ArcRunner } from '../character/arc-runner.js';
import type { Character } from '../character/Character.js';
import { Feature, type FeatureFields, type FeatureTick, type WatchKernels } from '../director/Feature.js';
import { hand, internalsOf } from '../internals.js';
import { isRecord, type JsonValue } from '../json.js';
import { idsIn, namedText, readTextWithIDs, showNamingText, type NamingText } from '../character/text-with-ids.js';
import type { Mind } from '../mind/mind.js';
import { ago } from '../mind/prompt.js';
import type { Manner, MindEvent } from '../mind/mind-types.js';
import type { RelayedLine, RelayHearer, SpeechUtterance } from '../mind/talk.js';
import { poseOf } from '../world/lookup.js';
import { loudnessFor, SPEAKING, WORDS, type Sound, type SoundListener } from './hearing.js';
import { CueKind, cueText, readRecording, type Cue, type Recording } from './recordings.js';
import { joinSightClauses, madeOut, sightTier } from './sight.js';
import type { Look } from './SightFeature.js';
import type { Vec } from '../world/world-types.js';
import type { Made } from '../world/worldbuilding-types.js';
import { distance } from '../world/vec.js';
import { defined, getOrAdd, groupBy, sortBy, uniq, uniqBy } from '../utils/collections.js';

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
	 * It hears what is said within this many paces, as an ear would whose reach that is: words to about half, fainter past
	 * that (`withHearing`), and the sounds that ear would hear. 0: only what the one it is on says into it. None: nothing.
	 */
	hears?:number;
	/**
	 * It plays what its feed carries as a voice heard this many paces off, words to about half, for what its mic made out;
	 * what it took in fainter it plays as faint. 0: only to the one it is on. None: it plays nothing.
	 */
	plays?:number;
	/** The gain it plays at: 2 plays a mumble its mic barely caught as clearly as a line said into it, 0.5 a clear line faint. Default 1. */
	amp?:number;
	/** It takes a line in only when it is said to the relay, or to someone its speaker heard over it; read each time. Default: an open mic. */
	isPushToTalk?:boolean | (()=>boolean);
	/** It is an eye: it sees what the game's `look` (`withSight`) shows from where it stands, out to this many paces. */
	sees?:number;
	/** It is a screen: it shows what the eyes on its feed see to whoever sees it within this many paces; 0: only to the one it is on. */
	shows?:number;
	/**
	 * Game seconds of what it takes in that it keeps (`recordingOf`): the lines and sounds it hears, and as an eye, who
	 * it sees, sampled every `every` seconds, and the events about them. `Infinity`: all of it, up to `cues`. Default: none.
	 */
	keeps?:number;
	/** How clearly it gets what relay `from` took in, 0 to 1: under 1 muffled or blurred, 0 nothing (too far, jammed, cut, static). Default 1. */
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
	/** Most relays a sound passes through, a relay's mic taking in what another feed's plays: 2, a radio heard by a recorder. Default 2. */
	hops?:number;
	/** Most things a mind is told its screens show, after its own sight. Default 6. */
	rows?:number;
	/** Game seconds between two looks of an eye that keeps what it sees. Default 2. */
	every?:number;
	/** Most cues a relay's recording keeps, the newest. Default 2000. */
	cues?:number;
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
	/** Hearing's listener: a sound heard near a relay's mic plays at every other relay on its feed. */
	onSound:SoundListener;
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

/** What a mind writes to make a thing a relay, and to stop. */
export const RELAY_VERB_DEFS = {
	relay: {
		args: { thing: 'id', feed: 'string', hears: 'number?', plays: 'number?', sees: 'number?', shows: 'number?', keeps: 'number?' },
		help: 'makes a thing a relay on a feed: what is said within hears= paces of it is heard within plays= paces of every other relay on that feed (0: only by whoever holds it); sees= paces makes it an eye, shows= paces a screen of the eyes on its feed, keeps= seconds of what it takes in it records; an intercom: relay(ThingA, hall, hears=3, plays=3) and relay(ThingB, hall, hears=3, plays=3); a control named on, at 0 or off, cuts it',
		channels: Channel.None,
		impact: 0,
	},
	unrelay: { args: { thing: 'id' }, help: 'a thing stops being a relay', channels: Channel.None, impact: 0 },
} as const satisfies { [verb:string]:VerbDef };

/** The kind of event a recording played is told as. */
const PLAYED = 'Recording';

/** A value of a spec's, as it stands now. */
function current<T>(value:T | (()=>T)):T {
	return typeof value === 'function' ? (value as ()=>T)() : value;
}

/**
 * Relays (`addRelays({ Charm1: { on: () => holderOf('Charm1'), feed: 'watch', hears: 0, plays: 0 } })`): a line said
 * within a relay's `hears` reaches whoever stands within `plays` of every other relay on its feed, after its `delay`, played
 * as loud as the mic took it in times `amp`; a sound heard near a mic is played there too, a sound at that relay. Each listener is told it once, by the
 * clearest way, `over` that relay; one who made out its words where it was said is not told again. It wakes a mind as a
 * line in the room does, and at most `limit` lines meant for no one it listens through wait for its next thought. Whom a
 * character speaks to over a relay is whom it heard over it, whoever holds the far end now. A screen shows whoever sees
 * it within its `shows` what the eyes on its feed see (`sees`), after their own sight; nothing on it is in their sight or
 * reach. A relay that `keeps` records what it takes in (`recordingOf`), and `play` gives a recording out on a feed, told
 * as past. Needs `withTalk`, and `withSight` for eyes. The rules: the README's Relays.
 */
export class RelaysFeature<TEntity = unknown> extends Feature<TEntity> {
	private readonly _relays = new Map<string, RelaySpec>();
	private _options:Required<RelaysOptions> = { limit: 5, hops: 2, rows: 6, every: 2, cues: 2000 };
	/** Lines on their way, soonest first. */
	private _lagging:Lagging[] = [];
	/** Whom each character heard over a relay, by id: the relay each voice last came out of at its end, the newest last. */
	private readonly _heard = new Map<string, Map<string, string>>();
	/** Each sound a relay plays: the feed it came over, and how many relays it passed through. */
	private readonly _played = new WeakMap<Sound, { feed:string; hops:number }>();
	/** What each relay that `keeps` took in, by its id. */
	private readonly _recordings = new Map<string, Recording>();
	/** The recordings relays play: from when, at what pace, and the next cue to give out. */
	private readonly _playing = new Map<string, { recording:Recording; at:number; pace:number; next:number }>();
	/** When each eye that keeps last looked, and the open cue of each one it saw then. */
	private readonly _footage = new Map<string, { at:number; inView:Map<string, Cue> }>();
	/** The relays minds made (`relay`), apart from the game's own, which a mind never replaces or ends. */
	private readonly _written = new Set<string>();

	public override readonly order = 41;
	public override readonly saveKey = 'relays';

	constructor() {
		super();
		hand(this, {
			carry: (line, utterance, words) => this.carry(line, utterance, words),
			relayFor: (speakerID, to) => (this._relays.has(to) ? to : this._heard.get(speakerID)?.get(to)),
			takesIn: (speakerID, id) => this.taken(speakerID, id) >= 1,
			relaysOf: (speakerID) => this.relaysOf(speakerID),
			onSound: (from, sound, heardBy) => this.onSound(from, sound, heardBy),
		} satisfies Omit<RelaysFields<TEntity>, keyof FeatureFields<TEntity>>);
	}

	/** Its settings; one handed over as `undefined` keeps what it was. */
	public configure(options:RelaysOptions):this {
		this._options = { ...this._options, ...defined(options) };
		return this;
	}

	/** The screens' sense, and `relay` and `unrelay` ({@link RELAY_VERB_DEFS}) for a mind whose kit has them: a gamemaster's. */
	public override install():void {
		this.director.withSenses((s) => s.add('screens', (body, mind) => this.screens(mind)));
		this.director.withVerbs((v) => v
			.add('relay', { ...RELAY_VERB_DEFS.relay, handler: (call) => this.relayBy(call) })
			.add('unrelay', { ...RELAY_VERB_DEFS.unrelay, handler: (call) => this.unrelayBy(call) }));
	}

	/** `call`'s relay on its thing, on while no control of the thing's named `on` reads 0 or off. Once made, every feature hears of it, with what takes it back. */
	private relayBy(call:RunnerCall<TEntity>):ArcResult {
		const { thing, feed, ...reach } = call.args as { thing:string; feed:string; hears?:number; plays?:number; sees?:number; shows?:number; keeps?:number };
		if (this._relays.has(thing) && !this._written.has(thing)) {
			return { status: 'failed', verb: call.verb, reason: (name) => `${name(thing)} is a relay the game keeps` };
		}
		const spec:RelaySpec = { ...reach, feed: () => ((this.director.values.get(thing, 'on') ?? true) ? String(feed) : undefined) };
		return this.reportChange(call, () => this.written(thing, spec), { act: `made ${thing} a relay on ${feed}`, sets: `relay ${thing}` });
	}

	/** `call`'s end of a relay a mind made. */
	private unrelayBy(call:RunnerCall<TEntity>):ArcResult {
		const thing = String(call.args.thing);
		if (!this._written.has(thing)) {
			return { status: 'failed', verb: call.verb, reason: (name) => (this._relays.has(thing) ? `${name(thing)} is a relay the game keeps` : `no relay ${name(thing)}`) };
		}
		return this.reportChange(call, () => this.written(thing, undefined), { act: `ended relay ${thing}`, sets: `relay ${thing}` });
	}

	/** Relay `id` made `spec` by a mind, or removed with none; its undo puts back what was there. */
	private written(id:string, spec:RelaySpec | undefined):Made {
		const before = this._relays.get(id);
		const put = (to:RelaySpec | undefined):void => {
			if (to) {
				this.add(id, to);
				this._written.add(id);
			}
			else {
				this.remove(id);
				this._written.delete(id);
			}
		};
		put(spec);
		return { ok: true, undo: () => put(before) };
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

	/** Whether a relay is a screen, so watches read `shown`. */
	public get hasScreens():boolean {
		return [...this._relays.values()].some((spec) => spec.shows !== undefined);
	}

	/** How character `toID` makes out what `fromID` says to it now over the relays, by the clearest way: its `words`, `muffled`, or not at all. */
	public carries(fromID:string, toID:string):'words' | 'muffled' | undefined {
		const route = this.routes(this.intake(fromID, [toID])).get(toID);
		return route === undefined ? undefined : route.clarity >= 1 ? 'words' : 'muffled';
	}

	/** What relay `id` kept of what it took in (`keeps`), as it stands; none before it took anything in. */
	public recordingOf(id:string):Readonly<Recording> | undefined {
		return this._recordings.get(id);
	}

	/**
	 * Plays `recording` through relay `id` from its first cue, at `pace` (2: twice as fast), in place of what it plays now:
	 * the relays on its feed give out each cue as it comes, a line or a sound to whoever hears them within their `plays`,
	 * whom it saw and what happened to whoever watches them within their `shows`, told as past, never as said to anyone now.
	 */
	public play(id:string, recording:Readonly<Recording>, pace = 1):this {
		this._playing.set(id, { recording: { ...recording, cues: [...recording.cues] }, at: this.director.time, pace, next: 0 });
		return this;
	}

	/** Stops what relay `id` plays. */
	public stop(id:string):this {
		this._playing.delete(id);
		return this;
	}

	/** A line that came over a relay is said so: `over Charm1`, or as its `told` says. */
	public override manner({ via }:Manner):NamingText | undefined {
		return via === undefined ? undefined : this.told(via);
	}

	/** One perceives an event about whom a screen it watches shows; no say otherwise. */
	public override perceives(character:Character<TEntity>, event:MindEvent, who:readonly string[]):boolean | undefined {
		return this.watched(character.id).some(({ look }) => look.objects.some((o) => who.includes(o.id) && madeOut(o))) || undefined;
	}

	/**
	 * `shown(list, screen?)` in the watch language, `Wolf.shown(Bowl)`: of `list`, those a screen shows `me` now (a
	 * collective: its characters), that screen's alone where one is named.
	 */
	public override watchKernels(runner:ArcRunner<TEntity>):WatchKernels {
		return { functions: { shown: ([list, screen]) => {
			const id = screen?.kind === 'entity' ? screen.value.id : screen?.kind === 'string' ? runner.mind?.persona.names.resolve(screen.value) ?? screen.value : undefined;
			const watched = (runner.mind?.thinksFor() ?? [runner.id]).flatMap((watcher) => this.watched(watcher)).filter((w) => id === undefined || w.screen === id);
			const ids = new Set(watched.flatMap(({ look }) => look.objects.filter(madeOut).map((o) => o.id)));
			const rows = list?.kind === 'list' ? list.value : list?.kind === 'entity' ? [list] : [];
			return { kind: 'list', value: rows.filter((row) => row.kind === 'entity' && ids.has(row.value.id)) };
		} } };
	}

	/**
	 * What `mind` is shown on the screens its characters watch, after its own sight, at most `rows` things, told from the
	 * eye: `On Bowl, from Raven: Kell 4 paces from Raven.`
	 */
	private screens(mind:Mind<TEntity>):string | undefined {
		const sight = this.director.getSight();
		const lines:string[] = [];
		let left = this._options.rows;
		for (const { screen, eye, look } of uniqBy(mind.thinksFor().flatMap((id) => this.watched(id)), (w) => `${w.screen} ${w.eye}`)) {
			const clauses = left > 0 && sight ? sight.toldFrom(mind, look, mind.nameOf(eye)).slice(0, left) : [];
			left -= clauses.length;
			if (clauses.length > 0) {
				lines.push(`On ${mind.nameOf(screen)}, from ${mind.nameOf(eye)}: ${joinSightClauses(clauses)}`);
			}
		}
		return lines.length > 0 ? lines.join('\n') : undefined;
	}

	/**
	 * The screens character `id` watches now, those it sees within their `shows` (0: the one it is on), each with every eye
	 * on its feed and that eye's look this tick (`SightFeature.lookNow`, one for all who ask): what it sees within its
	 * `sees`, but itself and `id`.
	 */
	private watched(id:string):{ screen:string; eye:string; look:Look }[] {
		const sight = this.director.getSight();
		return [...this._relays].flatMap(([screen, spec]) => {
			const place = this.placeOf(screen, spec);
			const feed = current(spec.feed);
			const watches = !!sight && spec.shows !== undefined && place !== undefined && feed !== undefined && this.isWithin(place, id, spec.shows) && (place === id || sight.sees(id, place) !== false);
			return [...watches ? this._relays : []].flatMap(([eye, relay]) => {
				// A blurred or low feed (`clarity` under 1) shows each thing as sight tells one barely made out; static (0), nothing.
				const clarity = spec.clarity?.(eye) ?? 1;
				const look = eye === screen || current(relay.feed) !== feed || clarity <= 0 ? undefined : this.seenBy(eye, relay);
				const objects = look?.objects
					.filter((o) => o.id !== id)
					.map((o) => (clarity < 1 ? { ...o, always: false, clarity: (o.clarity ?? 1) * clarity } : o))
					.filter((o) => o.always || sightTier(o.clarity) !== 'none');
				return look && objects ? [{ screen, eye, look: { ...look, objects } }] : [];
			});
		});
	}

	/** What eye `id` sees this tick (`SightFeature.lookNow`, one look for all who ask) within its `sees`, but itself. */
	private seenBy(id:string, relay:RelaySpec):Look | undefined {
		const at = relay.sees === undefined ? undefined : this.placeOf(id, relay);
		const look = at === undefined ? undefined : this.director.getSight()?.lookNow(at);
		return look && { ...look, objects: look.objects.filter((o) => o.id !== look.self.id && distance(o.point, look.self.point) <= relay.sees!) };
	}

	public override afterMoves({ now }:FeatureTick):void {
		while (this._lagging.length > 0 && this._lagging[0].at <= now) {
			const { line, hearers, utterance } = this._lagging.shift()!;
			this.tell(line, hearers, utterance);
		}
		for (const [id, playing] of this._playing) {
			const { recording, at, pace } = playing;
			const first = recording.cues[0]?.start ?? 0;
			while (playing.next < recording.cues.length && at + (recording.cues[playing.next].start - first) / pace <= now) {
				this.giveOut(id, recording, recording.cues[playing.next++]);
			}
			if (playing.next >= recording.cues.length) {
				this._playing.delete(id);
			}
		}
		for (const [eye, relay] of this._relays) {
			const footage = relay.keeps && relay.sees !== undefined ? getOrAdd(this._footage, eye, () => ({ at: -Infinity, inView: new Map<string, Cue>() })) : undefined;
			if (footage && now >= footage.at + this._options.every) {
				footage.at = now;
				this.film(eye, relay, footage.inView);
			}
		}
	}

	/** Eye `id` looks and keeps who is in view: a cue for each from when it came into view to when it was last seen. */
	private film(id:string, relay:RelaySpec, inView:Map<string, Cue>):void {
		const seen = new Set(this.seenBy(id, relay)?.objects.filter(madeOut).map((o) => o.id));
		for (const who of [...inView.keys()].filter((who) => !seen.has(who))) {
			inView.delete(who);
		}
		for (const who of seen) {
			const cue = inView.get(who);
			if (cue) {
				cue.end = this.director.time - this._recordings.get(id)!.startTimestamp;
			}
			else {
				inView.set(who, this.record(id, { kind: CueKind.Seen, who, text: ['', who, ''] }));
			}
		}
	}

	/** An eye that keeps keeps an event about whom it sees; a recording played is no new happening. */
	public override happened(event:MindEvent):void {
		const who = event.who ?? idsIn(namedText(event.text));
		for (const [eye, relay] of event.kind === PLAYED ? [] : this._relays) {
			if (relay.keeps && this.seenBy(eye, relay)?.objects.some((o) => who.includes(o.id) && madeOut(o))) {
				this.record(eye, { kind: CueKind.Event, text: namedText(event.text) });
			}
		}
	}

	/**
	 * Appends `cue` to relay `id`'s recording, now, where it `keeps`: the cues it keeps are those of its last `keeps`
	 * seconds, at most `cues`. A sound still going on stretches its last cue.
	 */
	private record(id:string, cue:Omit<Cue, 'start' | 'end'>):Cue {
		const keeps = this._relays.get(id)?.keeps ?? 0;
		const recording = getOrAdd(this._recordings, id, () => ({ id, startTimestamp: this.director.time, cues: [] }));
		const at = this.director.time - recording.startTimestamp;
		const last = recording.cues.at(-1);
		if (cue.kind === CueKind.Sound && last?.kind === CueKind.Sound && last.text[0] === cue.text[0] && at - last.end <= this._options.every) {
			last.end = at;
			return last;
		}
		const kept = { ...cue, start: at, end: at };
		recording.cues.push(kept);
		recording.cues.splice(0, Math.max(recording.cues.length - this._options.cues, recording.cues.findIndex((c) => c.end >= at - keeps)));
		return kept;
	}

	/**
	 * Gives out `cue` of `recording`, played through relay `id`: to each who hears a relay on its feed (a line, a sound)
	 * or watches one (whom it saw, an event), once, as an event told as past.
	 */
	private giveOut(id:string, recording:Recording, cue:Cue):void {
		const spec = this._relays.get(id);
		const feed = spec && current(spec.feed);
		const isSeen = cue.kind === CueKind.Seen || cue.kind === CueKind.Event;
		const reached = new Map<string, string>();
		for (const [via, relay] of feed === undefined ? [] : this._relays) {
			const place = current(relay.feed) === feed ? this.placeOf(via, relay) : undefined;
			for (const listener of place === undefined ? [] : this.audienceOf(place, relay, isSeen)) {
				if (!reached.has(listener)) {
					reached.set(listener, via);
				}
			}
		}
		const age = ago(this.director.time - recording.startTimestamp - cue.start);
		for (const [via, listeners] of groupBy(reached, ([, by]) => by)) {
			const text = (name:(id:string)=>string):string => `A recording from ${name(recording.id)} made ${age}, ${showNamingText(this.told(via), name)}: ${cueText(cue, name)}`;
			// About the recording alone, so memory keeps it as something heard of, never a turn of its conversation.
			this.director.pushEvent({ kind: PLAYED, text, who: [recording.id], knownBy: listeners.map(([listener]) => listener), remember: true });
		}
	}

	/** Who `relay`, at `place`, gives a cue out to: whoever watches it within its `shows`, for what it saw; else makes out its words within its `plays`. */
	private audienceOf(place:string, relay:RelaySpec, isSeen:boolean):string[] {
		const reach = isSeen ? relay.shows : relay.plays;
		const sight = this.director.getSight();
		return reach === undefined ? [] : this.listenersAt(place, reach).filter((id) => (isSeen ? id === place || sight?.sees(id, place) !== false : this.leg(place, id, reach, this.loudness(relay, 1)) >= 1));
	}

	public override toJSON():unknown {
		return {
			lagging: this._lagging.map(({ at, line, hearers }) => ({ at, line, hearers })),
			heard: Object.fromEntries([...this._heard].map(([id, speakers]) => [id, Object.fromEntries(speakers)])),
			recordings: [...this._recordings.values()],
			playing: [...this._playing].map(([id, playing]) => ({ id, ...playing })),
		};
	}

	public override load(json:JsonValue | undefined):void {
		this._lagging = [];
		this._heard.clear();
		this._recordings.clear();
		this._playing.clear();
		this._footage.clear();
		if (!isRecord(json)) {
			return;
		}
		for (const recording of (Array.isArray(json.recordings) ? json.recordings : []).map(readRecording)) {
			if (recording) {
				this._recordings.set(recording.id, recording);
			}
		}
		for (const row of Array.isArray(json.playing) ? json.playing : []) {
			const recording = isRecord(row) ? readRecording(row.recording) : undefined;
			if (recording && isRecord(row) && typeof row.id === 'string') {
				this._playing.set(row.id, { recording, at: Number(row.at), pace: Number(row.pace), next: Number(row.next) });
			}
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
		const intake = this.intake(line.speakerID, line.targets, words);
		const to = line.targets.filter((id) => !this._relays.has(id));
		for (const [id, , taken] of intake.filter(([, spec]) => spec.keeps)) {
			this.record(id, { kind: CueKind.Said, who: line.speakerID, ...to.length > 0 ? { to } : {}, text: line.said, ...taken < 1 ? { isMuffled: true } : {} });
		}
		const hearers = [...this.routes(intake)].filter(([id]) => id !== line.speakerID);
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

	/**
	 * How fully relay `id` takes in what `speakerID` says now, plainly or as loud as `words`, as an ear whose reach for a
	 * plain line is its `hears`: 1 where it makes out the words (and said into it), less past that, 0 out of its reach. By
	 * hearing's measure where the world places both, walls and noise as at any ear; else, within the paces, 1.
	 */
	private taken(speakerID:string, id:string, words = SPEAKING):number {
		const spec = this._relays.get(id);
		const at = spec && this.placeOf(id, spec);
		if (spec?.hears === undefined || at === undefined || current(spec.feed) === undefined || !this.isWithin(at, speakerID, spec.hears)) {
			return 0;
		}
		const hearing = at !== speakerID && this.hasPlaces(speakerID, at) ? this.director.getHearing() : undefined;
		return hearing ? Math.min(1, internalsOf(hearing).levelOf(speakerID, at, (words * loudnessFor(spec.hears)) / SPEAKING) / WORDS) : 1;
	}

	/** How loud `relay` plays what was taken in as fully as `taken`: a voice that carries its `plays`, by its `amp`. */
	private loudness(relay:RelaySpec, taken:number):number {
		return loudnessFor(relay.plays ?? 0) * taken * (relay.amp ?? 1);
	}

	/** See {@link RelaysFields.onSound}: a relay never takes in what one on its feed played, nor past `hops`. */
	private onSound(from:string | Vec, sound:Sound, heardBy:(id:string)=>number):void {
		const passed = this._played.get(sound);
		const hearing = this.director.getHearing();
		const world = this.director.world;
		if (!hearing || !world || (passed?.hops ?? 0) >= this._options.hops) {
			return;
		}
		for (const [id, taker] of this._relays) {
			const feed = current(taker.feed);
			const at = this.placeOf(id, taker);
			const keyed = !!taker.hears && at !== undefined && feed !== undefined && feed !== passed?.feed && !current(taker.isPushToTalk ?? false);
			const taken = keyed ? Math.min(1, (heardBy(at) * loudnessFor(taker.hears!)) / SPEAKING / WORDS) : 0;
			if (taken > 0 && taker.keeps) {
				this.record(id, { kind: CueKind.Sound, text: [sound.name] });
			}
			for (const [via, relay] of taken > 0 ? this._relays : []) {
				const place = via === id || relay.plays === undefined || current(relay.feed) !== feed ? undefined : this.placeOf(via, relay);
				const point = place === undefined ? undefined : poseOf(world, place)?.point;
				const loudness = this.loudness(relay, taken) * (relay.clarity?.(id) ?? 1);
				if (point && loudness > 0) {
					// At its place's point, not its id, so one who sees whoever holds it still hears it; one going on plays till hearing's next poll.
					const played:Sound = { name: sound.name, loudness, ...sound.seconds === undefined ? {} : { seconds: 2 } };
					this._played.set(played, { feed: feed!, hops: (passed?.hops ?? 0) + 1 });
					hearing.emit(point, played);
				}
			}
		}
	}

	/** See {@link RelaysFields.relaysOf}. */
	private relaysOf(speakerID:string):{ via:string; ids:string[]; takesIn:boolean; isPushToTalk:boolean }[] {
		const heard = [...this._heard.get(speakerID) ?? []];
		return [...this._relays].flatMap(([via, spec]) => {
			const ids = heard.filter(([, relay]) => relay === via).map(([id]) => id);
			const takesIn = this.taken(speakerID, via) >= 1;
			return takesIn || ids.length > 0 ? [{ via, ids, takesIn, isPushToTalk: current(spec.isPushToTalk ?? false) }] : [];
		});
	}

	/**
	 * The relays that take in what `speakerID` says to `targets` now, plainly or as loud as `words`, each with how fully
	 * (`taken`). A push-to-talk relay takes in only a line to it, or to someone `speakerID` heard over it.
	 */
	private intake(speakerID:string, targets:readonly string[], words = SPEAKING):[string, RelaySpec, number][] {
		return [...this._relays].flatMap(([id, spec]):[string, RelaySpec, number][] => {
			const keyed = !current(spec.isPushToTalk ?? false) || targets.some((to) => to === id || this._heard.get(speakerID)?.get(to) === id);
			const taken = keyed ? this.taken(speakerID, id, words) : 0;
			return taken > 0 ? [[id, spec, taken]] : [];
		});
	}

	/**
	 * Whom a line reaches over the relays that take it in (`intake`), each by its clearest way (then its
	 * soonest): each passes it to the others on its feed that play, each to whoever stands within its `plays`, as loud as
	 * it was taken in.
	 */
	private routes(intake:readonly [string, RelaySpec, number][]):Map<string, Route> {
		const best = new Map<string, Route>();
		for (const [from, taker, taken] of intake) {
			const feed = current(taker.feed);
			for (const [via, relay] of this._relays) {
				const place = via === from || relay.plays === undefined || current(relay.feed) !== feed ? undefined : this.placeOf(via, relay);
				const clarity = place === undefined ? 0 : relay.clarity?.(from) ?? 1;
				const delay = typeof relay.delay === 'function' ? relay.delay(from) : relay.delay ?? 0;
				for (const id of place === undefined || clarity <= 0 ? [] : this.listenersAt(place, relay.plays!)) {
					const had = best.get(id);
					const clear = Math.min(clarity, this.leg(place!, id, relay.plays!, this.loudness(relay, taken)));
					if (clear > 0 && (!had || clear > had.clarity || (clear === had.clarity && delay < had.delay))) {
						best.set(id, { via, from, clarity: clear, delay });
					}
				}
			}
		}
		return best;
	}

	/**
	 * How clearly a relay at `from` playing a line as loud as `words` is made out at `to`, within `paces` (0: only the
	 * one it is at): 1 its words, 0.5 muffled, 0 not at all. By hearing's measure where the world places both, walls and
	 * noise as at any ear; else, within the paces, its words.
	 */
	private leg(from:string, to:string, paces:number, words:number):number {
		if (from === to) {
			return 1;
		}
		if (!this.isWithin(from, to, paces)) {
			return 0;
		}
		const heard = this.hasPlaces(from, to) ? this.director.getHearing()?.speech(from, to, { words }) ?? 'words' : 'words';
		return heard === 'words' ? 1 : heard === 'muffled' ? 0.5 : 0;
	}

	/** Whether the world places both `a` and `b`. */
	private hasPlaces(a:string, b:string):boolean {
		const world = this.director.world;
		return !!world && !!poseOf(world, a) && !!poseOf(world, b);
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

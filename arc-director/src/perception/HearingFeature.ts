import type { SayToneDef } from '../mind/talk.js';
import type { ArcRunner } from '../character/arc-runner.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import { Feature, type FeatureFields, type FeatureTick } from '../director/Feature.js';
import type { Mind } from '../mind/mind.js';
import { callEach, type RunnerCall } from '../director/director-types.js';
import { axesOf, clarityOf, poseOf } from '../world/lookup.js';
import { add, distance, dot, sub } from '../world/vec.js';
import { Medium, type Vec } from '../world/world-types.js';
import { AUDIBLE, clarityAt, DEFAULT_HEARING, heardText, LOUD, loudnessAfter, loudnessStep, noiseHelp, SPEAKING, WORDS, type HearingRange, type Sound, type SoundListener, type SoundSource } from './hearing.js';
import { SightFeature } from './SightFeature.js';
import { hand, internalsOf } from '../internals.js';
import { DEFAULT_SOUND_WAYS, soundPath, type SoundWays } from './sound-path.js';
import { sum, uniq } from '../utils/collections.js';
import { clamp } from '../utils/numbers.js';

/**
 * A sound going on: where, when it was made, how loud each mind was last told it was, and where its maker and each
 * character stood at the last poll. A line being said only drowns others (`masks`): talk tells it.
 */
type Made<TEntity> = { from:string | Vec; sound:Sound; at:number; told:Map<ArcRunner<TEntity>, number>; polled?:Map<string, Vec>; masks?:true };

/** How it is heard at one listener, and the way it came. */
type Heard = { level:number; source:SoundSource; muffled:boolean; via?:Vec; length?:number };

/** The noise at a listener: each sound's share of it, by key, and their sum. */
type Noise = { total:number; levels:Map<string, number> };

/** Seconds between the checks of whether a sound going on now wakes someone it did not. */
const POLL_SECONDS = 1;
/** The source's own place in a sound's `polled`. */
const SOURCE = '';
/** Words a second a line is said at: how long it drowns others. */
const WORDS_PER_SECOND = 2.5;

/** What `withHearing` takes. */
export type HearingOptions<TEntity = unknown> = {
	/** The sound each verb makes while it runs (`go_to: { name: 'footsteps', loudness: 0.4 }`), or with `seconds`, for that long. */
	noise?:{ [name:string]:Sound };
	/** Most sounds a mind is told a thought, the loudest kept. Default 5. */
	limit?:number;
	/** How far sound carries: the default curve's numbers, or the game's own `(listenerID, source) => 0–1`. */
	range?:Partial<typeof DEFAULT_HEARING> | ((listenerID:string, source:SoundSource)=>number);
	/**
	 * Hears every sound too, as it is made and again each second while it goes on, for whatever has no mind: a game's
	 * simple bots turning toward a noise. Adds a listener.
	 */
	onSound?:SoundListener;
	/** What a character hears by, from its body: `sound` (default), or a medium the game added (a ghost that hears through walls). */
	medium?:(body:TEntity)=>Medium;
	/**
	 * Loud sounds drown quieter ones: a sound under `masking` times the noise at a listener (every other sound there,
	 * summed after walls) is not heard, and told once it is, if it still goes on. Default 0.25 (about 12 dB); 0 turns it off.
	 */
	masking?:number;
	/** Speech's words are made out from `intelligible` times the noise (and {@link WORDS} in silence); under it, muffled. Default 1. */
	intelligible?:number;
} & Partial<Omit<SoundWays, 'rays'>> & { rays?:Partial<SoundWays['rays']> };

/** What hearing's constructor hands the library besides a feature's own. */
export interface HearingFields<TEntity> extends FeatureFields<TEntity> {
	/** How loud a line `speakerID` says now as loud as `words` is at `listenerID`: 0 drowned or out of earshot. */
	levelOf(speakerID:string, listenerID:string, words:number):number;
}

/**
 * NPCs hear sounds as they hear speech (`withHearing({ noise: { go_to: { name: 'footsteps', loudness: 0.4 } } })`):
 * a verb's noise while it runs, its help saying how far it carries, and any sound the host makes with {@link emit}. How
 * loud each is heard, and how minds are told: the README's Talk and map. Needs `withWorld`.
 */
export class HearingFeature<TEntity = unknown> extends Feature<TEntity> {
	private readonly _noise = new Map<string, Sound>();
	private _limit = 5;
	private _range:HearingRange = DEFAULT_HEARING;
	private readonly _onSound:SoundListener[] = [];
	private _medium:((body:TEntity)=>Medium) | undefined;
	private _ways:SoundWays = DEFAULT_SOUND_WAYS;
	/** The sounds going on, by name and where. */
	private readonly _sounds = new Map<string, Made<TEntity>>();
	/** What ends each verb's own sound once the verb ends. */
	private readonly _hushes = new WeakMap<RunnerCall<TEntity>, ()=>void>();
	/** Each noisy verb's help as it was registered, before this added how far its sound carries. */
	private readonly _baseHelp = new Map<string, string | undefined>();
	private _polledAt = -Infinity;
	/**
	 * While a poll runs: the noise at each listener it asked, each sound's share by key and their sum, so one poll reads
	 * every sound at each listener once however many sounds it hears; none for a listener with no place.
	 */
	private _pollNoise:Map<string, Noise | undefined> | undefined;
	private _masking = 0.25;
	private _intelligible = 1;

	public override readonly order = 30;

	constructor() {
		super();
		hand(this, { levelOf: (speakerID, listenerID, words) => this.voiceAt(speakerID, listenerID, words)?.level ?? 0 } satisfies Omit<HearingFields<TEntity>, keyof FeatureFields<TEntity>>);
	}

	/** Each verb's `noise` joins those set before. */
	public configure({ noise, limit, range, onSound, medium, masking, intelligible, rays, ...ways }:HearingOptions<TEntity>):this {
		this._medium = medium ?? this._medium;
		this._masking = masking ?? this._masking;
		this._intelligible = intelligible ?? this._intelligible;
		this._ways = { ...this._ways, ...ways, rays: { ...this._ways.rays, ...rays } };
		Object.entries(noise ?? {}).forEach(([verb, sound]) => this._noise.set(verb, sound));
		this._limit = limit ?? this._limit;
		this._range = typeof range === 'function' ? range : range ? { ...DEFAULT_HEARING, ...range } : this._range;
		if (onSound) {
			this._onSound.push(onSound);
		}
		return this.changed();
	}

	/**
	 * `sound` made at `from`, a character or thing the world places or a point: every mind in earshot is told it, and one
	 * heard {@link LOUD} or louder thinks. The same sound again there replaces it. Returns what ends it early.
	 */
	public emit(from:string | Vec, sound:Sound):()=>void {
		return this.make(from, sound);
	}

	/**
	 * How character `listenerID` hears a line `speakerID` says now, in a `tone` or plainly: its `words`, `muffled`
	 * (too far, too quiet against the noise, or through something), or nothing when it is drowned or out of earshot.
	 */
	public speech(speakerID:string, listenerID:string, tone?:Pick<SayToneDef, 'words'>):'words' | 'muffled' | undefined {
		const heard = this.voiceAt(speakerID, listenerID, tone?.words ?? SPEAKING);
		return heard && (!heard.muffled && heard.level >= Math.max(WORDS, this._intelligible * heard.noise) ? 'words' : 'muffled');
	}

	/** How a line `speakerID` says now as loud as `words` is heard at `listenerID`, with the noise there; none drowned or out of earshot. */
	private voiceAt(speakerID:string, listenerID:string, words:number):(Heard & { noise:number }) | undefined {
		const heard = this.heardBy(listenerID, { from: speakerID, sound: { name: 'speech', loudness: words }, at: this.director.time, told: new Map() });
		const noise = heard && this.noiseAt(listenerID, `speech@${speakerID}`);
		return !heard || noise === undefined || heard.level < this._masking * noise ? undefined : { ...heard, noise };
	}

	/** `speakerID` says `text`, in a `tone` or plainly: it drowns quieter sounds while it is said, and the tone's own sound is heard. */
	public spoke(speakerID:string, text:string, tone?:SayToneDef):void {
		const seconds = Math.max(1, text.split(/\s+/).length / WORDS_PER_SECOND);
		this.make(speakerID, { name: 'speech', loudness: tone?.words ?? SPEAKING, seconds }, true);
		if (tone?.sound) {
			this.emit(speakerID, tone.sound);
		}
	}

	/** A sound made, heard by every mind in earshot unless it only `masks`; returns what ends it early. */
	private make(from:string | Vec, sound:Sound, masks?:true):()=>void {
		const key = `${sound.name}@${typeof from === 'string' ? from : from.map(Math.round).join(',')}`;
		const made:Made<TEntity> = { from, sound, at: this.director.time, told: this._sounds.get(key)?.told ?? new Map(), ...masks ? { masks } : {} };
		this._sounds.set(key, made);
		if (!masks) {
			this.hear(key, made);
		}
		const end = ():void => {
			if (this._sounds.get(key) === made) {
				this._sounds.delete(key);
			}
		};
		if (!((sound.seconds ?? 0) > 0)) {
			end();
		}
		return end;
	}

	/** Each noisy verb's help says what it is heard as, and how far it carries. */
	public override verbsChanged():void {
		const verbs = this.director.verbs;
		const unitName = internalsOf(this.director).watches.stringifiers.unit;
		for (const verb of uniq([...this._baseHelp.keys(), ...this._noise.keys()])) {
			const spec = verbs.get(verb);
			const sound = this._noise.get(verb);
			const base = this._baseHelp.has(verb) ? this._baseHelp.get(verb) : spec?.help;
			if (spec) {
				verbs.redefine(verb, { ...spec, help: sound ? [base, noiseHelp(sound, this._range, unitName)].filter(Boolean).join('; ') : base });
			}
			if (spec && sound) {
				this._baseHelp.set(verb, base);
			}
			else {
				this._baseHelp.delete(verb);
			}
		}
	}

	/** A verb's sound goes on while it runs, unless it says how long it lasts itself. */
	public override hostVerbStarted(call:RunnerCall<TEntity>):void {
		const noise = this._noise.get(call.verb);
		if (!noise) {
			return;
		}
		const hush = this.emit(call.runner.id, noise.seconds === undefined ? { ...noise, seconds: Infinity } : noise);
		if (noise.seconds === undefined) {
			this._hushes.set(call, hush);
		}
	}

	public override hostVerbEnded(call:RunnerCall<TEntity>):void {
		this._hushes.get(call)?.();
	}

	/**
	 * Each second, the sounds going on that ran their time end, and the rest wake whoever they are loud for now: a cart
	 * coming closer, a listener walking past a bell, a door opened on the music. Each pair is heard at its closest
	 * since the last poll, both moving straight, so a cart that passed in between still wakes. The rest of what a mind
	 * hears it is told as it starts thinking ({@link thoughtStarts}).
	 */
	public override afterMoves({ now }:FeatureTick):void {
		if (now - this._polledAt < POLL_SECONDS) {
			return;
		}
		this._polledAt = now;
		for (const [key, made] of this._sounds) {
			if (now - made.at >= (made.sound.seconds ?? 0)) {
				this._sounds.delete(key);
			}
		}
		this._pollNoise = new Map();
		try {
			this.pollSounds();
		}
		finally {
			this._pollNoise = undefined;
		}
	}

	/** Each sound going on wakes whoever it is loud for now, heard at its closest since the last poll ({@link afterMoves}). */
	private pollSounds():void {
		for (const [key, made] of this._sounds) {
			if (made.masks) {
				continue;
			}
			const was = made.polled ?? new Map<string, Vec>();
			const polled = new Map<string, Vec>();
			made.polled = polled;
			this.hear(key, made, { loud: true, at: (id) => {
				const source = this.pointOf(made.from);
				const here = this.pointOf(id);
				if (!source || !here) {
					return undefined;
				}
				polled.set(SOURCE, source).set(id, here);
				return closest(was.get(SOURCE) ?? source, source, was.get(id) ?? here, here);
			} });
		}
	}

	/** What `mind` hears now of every sound going on, told before its thought: what is new to it, or a step louder. */
	public override thoughtStarts(mind:Mind<TEntity>):void {
		for (const [key, made] of this._sounds) {
			if (!made.masks) {
				this.hear(key, made, { owner: mind.owner });
			}
		}
	}

	/**
	 * The noise at character `listenerID`: every sound going on but `except`, summed as heard straight there (walls
	 * dim it; no way round is searched, a party being mostly in the open). Undefined when it has no place.
	 */
	private noiseAt(listenerID:string, except:string):number | undefined {
		const polled = this._pollNoise;
		if (polled && !polled.has(listenerID)) {
			polled.set(listenerID, this.noiseOf(listenerID));
		}
		const noise = polled ? polled.get(listenerID) : this.noiseOf(listenerID);
		return noise && Math.max(0, noise.total - (noise.levels.get(except) ?? 0));
	}

	/** Every sound going on as heard straight at character `listenerID` ({@link noiseAt}). Undefined when it has no place. */
	private noiseOf(listenerID:string):Noise | undefined {
		const world = this.director.world;
		const here = this.pointOf(listenerID);
		if (!world || !here) {
			return undefined;
		}
		const levels = new Map<string, number>();
		for (const [key, { from, sound, at }] of this._sounds) {
			const point = this.pointOf(from);
			if (!point || from === listenerID || this._masking <= 0) {
				continue;
			}
			const loudness = loudnessAfter(sound, this.director.time - at);
			const level = typeof this._range === 'function'
				? loudness * this._range(listenerID, typeof from === 'string' ? { id: from, point } : { point })
				: loudness * clarityAt(distance(point, here), this._range) * clarityOf(world, Medium.Sound, point, here);
			levels.set(key, Math.min(1, level));
		}
		return { total: sum([...levels.values()]), levels };
	}

	/** Its help lines say it again, once it is added. */
	private changed():this {
		if (this.attached) {
			this.verbsChanged();
		}
		return this;
	}

	/** Where the character or thing `from` names is now, or the point it is. */
	private pointOf(from:string | Vec):Vec | undefined {
		const world = this.director.world;
		return typeof from === 'string' ? world && poseOf(world, from)?.point : from;
	}

	/**
	 * How loud a sound going on is at character `listenerID` (at `points`, its source's and listener's, else where they
	 * are now), from where, and the way it came; nothing under `floor`.
	 */
	private heardBy(listenerID:string, { from, sound, at }:Made<TEntity>, floor = AUDIBLE, points?:{ point:Vec; here:Vec }):Heard | undefined {
		const world = this.director.world;
		const range = this._range;
		const point = points?.point ?? this.pointOf(from);
		const here = points?.here ?? this.pointOf(listenerID);
		if (!world || !point || !here || from === listenerID) {
			return undefined;
		}
		const source:SoundSource = typeof from === 'string' ? { id: from, point } : { point };
		const loudness = loudnessAfter(sound, this.director.time - at);
		if (typeof range === 'function') {
			const level = Math.min(1, loudness * range(listenerID, source));
			return level >= floor ? { level, source, muffled: false } : undefined;
		}
		const body = this._medium && this.director.bodyOf(listenerID);
		const path = soundPath(world, body === undefined ? Medium.Sound : this._medium!(body), point, here, (length) => Math.min(1, loudness * clarityAt(length, range)), this._ways, floor);
		return path && { level: path.level, source, muffled: path.through < 1, ...path.from ? { via: path.from, length: path.length } : {} };
	}

	/**
	 * Tell the minds that hear the sound `key` of it, where it is new to them or a step louder than they were told: only
	 * `owner`'s, only where it is `loud`, each character heard `at` the points given. Bots hear it unless one mind asks.
	 */
	private hear(key:string, made:Made<TEntity>, only:{ owner?:ArcRunner<TEntity>; loud?:boolean; at?:(id:string)=>{ point:Vec; here:Vec } | undefined } = {}):void {
		const world = this.director.world;
		if (!world) {
			return;
		}
		if (!only.owner) {
			const relays = this.director.getRelays();
			callEach('onSound', relays ? [...this._onSound, internalsOf(relays).onSound] : this._onSound, [made.from, made.sound, (listenerID) => this.heardBy(listenerID, made)?.level ?? 0], (entry) => this.director.log(entry));
		}
		const maker = typeof made.from === 'string' ? this.director.character(made.from) : undefined;
		const sight = this.director.getFeature(SightFeature);
		const { unit, bearing } = internalsOf(this.director).watches.stringifiers;
		// Each mind hears it through whichever of its characters hears it loudest.
		const loudest = new Map<ArcRunner<TEntity>, Heard & { id:string }>();
		for (const character of this.director.characters()) {
			const owner = character.owner;
			const listens = owner && owner !== maker?.owner && (!only.owner || owner === only.owner);
			const heard = listens ? this.heardBy(character.id, made, only.loud ? LOUD : AUDIBLE, only.at?.(character.id)) : undefined;
			// Drowned by the rest: neither told nor marked told, so it is told once the noise drops, if it still goes on.
			const drowned = heard && heard.level < this._masking * (this.noiseAt(character.id, key) ?? 0);
			if (owner && heard && !drowned && heard.level > (loudest.get(owner)?.level ?? 0)) {
				loudest.set(owner, { id: character.id, ...heard });
			}
		}
		for (const [owner, { id, level, source, muffled, via, length }] of loudest) {
			const step = loudnessStep(level);
			// Told already, and no louder; or there in plain sight, which says it already.
			if (step <= (made.told.get(owner) ?? -1) || (source.id !== undefined && sight?.sees(id, source.id))) {
				continue;
			}
			made.told.set(owner, step);
			const pose = poseOf(world, id)!;
			const text = heardText(made.sound, level, pose.point, source.point, { facing: pose.facing, axes: axesOf(world), up: pose.up, bearing, muffled, unitName: unit, via, length });
			owner.tell({ kind: 'sound', text, knownBy: [id], tags: ['sound'], timestamp: this.director.time, key, cap: this._limit, weight: level, ...level >= LOUD ? { major: true } : {} });
		}
	}
}

/** Where a source moving straight from `s0` to `s1` and a listener from `l0` to `l1`, over the same time, come closest. */
function closest(s0:Vec, s1:Vec, l0:Vec, l1:Vec):{ point:Vec; here:Vec } {
	const gap = sub(s0, l0);
	const drift = sub(sub(s1, s0), sub(l1, l0));
	const speed = dot(drift, drift);
	const t = speed > 1e-12 ? clamp(-dot(gap, drift) / speed, 0, 1) : 1;
	return { point: add(s0, sub(s1, s0), t), here: add(l0, sub(l1, l0), t) };
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/** {@link HearingFeature}: `withHearing({ noise: { go_to: { name: 'footsteps', loudness: 0.4 } } })`. */
		withHearing(options:HearingOptions<TEntity>):this;
		getHearing():HearingFeature<TEntity> | undefined;
	}
}
export function withHearing<TEntity>(this:ArcDirector<TEntity>, options:HearingOptions<TEntity>):ArcDirector<TEntity> {
	return this.configureFeature(HearingFeature<TEntity>, () => new HearingFeature<TEntity>(), (hearing) => hearing.configure(options));
}

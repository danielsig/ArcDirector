import { formatArc } from '../arc/arc-format.js';
import { parseArcText } from '../arc/arc-parse.js';
import type { Arc } from '../arc/arc-types.js';
import { lawGroup, type Law, type LawSpec } from '../arc/laws.js';
import { DEFAULT_COOLDOWN, type ArcPick } from '../arc/run.js';
import { validateArc } from '../arc/validate.js';
import { NO_KIT, type ArcRunner, type ArcRunnerJSON, type RunnerOptions } from '../character/arc-runner.js';
import { Character, type CharacterJSON } from '../character/Character.js';
import type { Goal, Kit, KitSource } from '../character/character-types.js';
import { KNOWS_ALL, type Knows } from '../character/NameBook.js';
import { Persona, type PersonaSpec } from '../character/Persona.js';
import { FORGETFULNESS, MemoryPool, MemorySharing, type MemoryHolding } from '../memory/store.js';
import { Collective, type CollectiveFields } from '../collective/Collective.js';
import { Gamemaster, type GamemasterOptions } from '../character/Gamemaster.js';
import { GAMEMASTER_TOOLS, GAMEMASTER_VERBS } from '../character/gamemaster-verbs.js';
import { usesCollective } from '../collective/who.js';
import { parse } from '../expr/expr-parse.js';
import { SampleCache } from '../expr/expr-types.js';
import { trainedOnArcDirector } from '../inference/models.js';
import { TokenRatio } from '../inference/TokenRatio.js';
import { internalsOf } from '../internals.js';
import { Mind, type MindDeps, type MindJSON, type MindSettings } from '../mind/mind.js';
import type { MindEvent } from '../mind/mind-types.js';
import { TalkFeature } from '../mind/TalkFeature.js';
import { missingPart } from '../world/world-verbs.js';
import { isFallen } from '../world/lookup.js';
import type { ArcDirector, DirectorJSON } from './ArcDirector.js';
import type { Feature } from './Feature.js';
import { Automaton } from '../world/Automaton.js';
import type { ArcRunnerOptions, ArcRunnerSpec, CharacterSpec, CollectiveSpec, GamemasterSpec, RunnerSpec } from './director-types.js';
import type { ModelRun } from './ModelSlots.js';

/**
 * Verbs a collective takes only from a kit of its own, never from a shared one: `think` is a single character's habit,
 * and who a collective is belongs to the game's design.
 */
const OWN_KIT_ONLY = new Set(['think', 'set_identity']);

/** A character's routine as it runs: its loop, its `until`, and the game time a failed round rests until. */
interface RoutineRun {
	arc:Arc;
	until?:string;
	restUntil:number;
}

/**
 * What `Runners` keeps per runner: the spec it was built from, its per-tick sample cache, and the game time its
 * watches were last asked at.
 */
export type Row<TEntity> = { cache:SampleCache; watchedAt?:number } & (
	| { spec:CharacterSpec<TEntity>; runner:Character<TEntity> }
	| { spec:CollectiveSpec<TEntity>; runner:Collective<TEntity> }
	| { spec:ArcRunnerSpec<TEntity>; runner:ArcRunner<TEntity> }
);

/** One entry of a persona's `knows`: whom it names, and what of them. */
type KnowsEntry = readonly [entry:string, ways:readonly Knows[]];

/** A mind's model while it has not resolved: every lease says so. */
const NO_MODEL:ModelRun = () => Promise.reject(new Error('ArcDirector: no chat model'));
const NO_TOKENS = new TokenRatio();

/** The collective `runner` acts in: itself, or the one its character belongs to. */
export function collectiveOf<TEntity>(runner:ArcRunner<TEntity>):Collective<TEntity> | undefined {
	return runner instanceof Collective ? runner : runner instanceof Character ? runner.collective : undefined;
}

/** The mind a character thinks for itself with (in a collective too); undefined while its collective's thinks for it. */
export function ownMindOf<TEntity>(character:Character<TEntity> | undefined):Mind<TEntity> | undefined {
	return character?.thinksForItself ? character.mind : undefined;
}

/**
 * A character's laws, moved onto `collective` as its own: `flee` becomes `Tom.flee`, reaching only Tom. Each law
 * object moves itself, so an arc it started still counts as its own.
 */
function moveLawsInto<TEntity>(character:Character<TEntity>, collective:CollectiveFields<TEntity>):void {
	for (const law of character.laws) {
		law.name = `${character.id}.${law.name}`;
		law.who = 'me';
		collective.keepLaw(law);
	}
	character.laws = [];
}

/**
 * The runners: the specs added, the character or collective each is wired into, and who belongs where. It checks specs and
 * kits, wires runners and minds into the director's parts, moves characters between collectives and minds, and builds
 * the runners from a save. A part of {@link ArcDirector}, which keeps the public calls.
 */
export class Runners<TEntity> {
	/** `ArcDirector.load` before the runners are wired: they are built from it then. */
	public stored:DirectorJSON | undefined;
	public defaultKit:KitSource<TEntity> | undefined;
	public cooldown = DEFAULT_COOLDOWN;
	/** Specs from `addCharacter`, in order: the characters on their own when the runners are built or restored. */
	public readonly solo = new Map<string, CharacterSpec<TEntity>>();
	public readonly collectiveSpecs = new Map<string, CollectiveSpec<TEntity> & { characters:{ [id:string]:CharacterSpec<TEntity> } }>();
	public readonly gamemasterSpecs = new Map<string, GamemasterSpec<TEntity>>();
	/** Specs from `addArcRunner`: runners of a game's own class. */
	public readonly arcRunnerSpecs = new Map<string, ArcRunnerSpec<TEntity>>();
	/** The things at work: each with an {@link Automaton} of its own, among {@link arcRunnerSpecs}, until it is idle. */
	private readonly _automata = new Set<string>();
	/** Every character spec by id, on its own or in a collective. One id namespace covers every runner. */
	public readonly specs = new Map<string, CharacterSpec<TEntity>>();
	/** Every character and collective by id, in the order they were wired. */
	public readonly rows = new Map<string, Row<TEntity>>();
	/** Each character's routine. */
	public readonly routines = new WeakMap<Character<TEntity>, RoutineRun>();
	/**
	 * How each holder of the runners' memories keeps them: its cap and forgetfulness are its mind's settings (its own mind's,
	 * else its spec's `mind`, else the director's, else the library's), and it keeps with each what it is stirred to.
	 */
	private readonly _holding:MemoryHolding = {
		maxEpisodic: (holder) => this.settingOf(holder, 'maxEpisodic'),
		forgetfulness: (holder) => this.settingOf(holder, 'forgetfulness') ?? FORGETFULNESS,
		feelings: (holder) => this._director.getFeelings()?.stirredOf(holder),
	};
	/** Every memory of the runners, once each: each persona's memory is a view of it. */
	public pool = new MemoryPool(this._holding);
	private _isWired = false;
	/** Each runner's {@link knowsOf}, with the `knows` it was built from. */
	private readonly _knows = new WeakMap<ArcRunner<TEntity>, { from:readonly PersonaSpec['knows'][]; entries:readonly KnowsEntry[] }>();

	/** Whether every runner is built ({@link wireAll}), and not cleared since. */
	public get isWired():boolean {
		return this._isWired;
	}

	constructor(private readonly _director:ArcDirector<TEntity>) {}

	/**
	 * Whose memories `id`'s persona reads, asked when it is read: a collective's, what it and its characters know; a
	 * character of a `Shared` collective's, the same; any other character's, its own.
	 */
	private holdersOf(id:string):readonly string[] {
		const runner = this.rows.get(id)?.runner;
		const home = runner ? collectiveOf(runner) : undefined;
		return home && (runner === home || home.sharing === MemorySharing.Shared) ? [home.id, ...home.characters.map((c) => c.id)] : [id];
	}

	/**
	 * Setting `key` of character or collective `id`, which may have no mind of its own: its own mind's, else its spec's
	 * `mind`, else the director's; unset in all, none.
	 */
	public settingOf<K extends keyof MindSettings>(id:string, key:K):MindSettings[K] {
		const runner = this.rows.get(id)?.runner;
		return runner?.mind?.settings[key] ?? (runner instanceof Character ? runner.mindSettings?.[key] : undefined) ?? this._director.mindDefaults[key];
	}

	/** The minds of the runners wired so far: characters' own, then collectives', then every other runner's. */
	public minds():Mind<TEntity>[] {
		return this.ordered().flatMap(({ runner }) => (runner instanceof Character ? ownMindOf(runner) : runner.mind) ?? []);
	}

	/** Every row, characters, then collectives, then every other runner: steps waiting for the clock wake in that order. */
	public ordered():Row<TEntity>[] {
		const rank = ({ runner }:Row<TEntity>):number => (runner instanceof Character ? 0 : runner instanceof Collective ? 1 : 2);
		return [...this.rows.values()].sort((a, b) => rank(a) - rank(b));
	}

	/** A runner's per-tick sample cache. */
	public cacheOf(runner:ArcRunner<TEntity>):SampleCache {
		return this.rows.get(runner.id)?.cache ?? new SampleCache();
	}

	/**
	 * The body `owner`'s eyes are in: its voice's; a collective's with none, its first character's in the scene; a
	 * gamemaster's, its vantage's. What its sight looks from and its tools and articles ask from.
	 */
	public eyesOf(owner:ArcRunner<TEntity>):TEntity | undefined {
		const director = this._director;
		const body = director.bodyOf(owner.voice.id);
		if (body !== undefined) {
			return body;
		}
		if (owner instanceof Collective) {
			return internalsOf(director).watches.present(owner)?.body;
		}
		const vantage = this.vantageOf(owner);
		return vantage === undefined ? undefined : director.world?.find(vantage);
	}

	/** Whom or what `owner` looks from where it is a gamemaster (`GamemasterSpec.vantage`), by id. */
	public vantageOf(owner:ArcRunner<TEntity>):string | undefined {
		return owner instanceof Gamemaster ? owner.vantage : undefined;
	}

	/** `spec` as a character on its own, not wired yet: the runners wire it with the rest, or its adder does now. */
	public addSolo(id:string, spec:CharacterSpec<TEntity>):void {
		this.claimID(id);
		this.solo.set(id, spec);
		this.specs.set(id, spec);
	}

	/**
	 * The runner thing `id` runs arcs on: its own where it is a runner (a character, a game's own), else an
	 * {@link Automaton} made for it now, saved as any runner is and dropped once idle ({@link dropIdleAutomata}).
	 */
	public getOrAddRunner(id:string):ArcRunner<TEntity> {
		const own = this.rows.get(id)?.runner;
		if (own) {
			return own;
		}
		this.addAutomaton(id);
		return this.rows.get(id)!.runner;
	}

	/** An {@link Automaton} for thing `id`, wired at once where the runners are, else with them. */
	private addAutomaton(id:string):void {
		this.claimID(id);
		// What gave it its arc grants each step.
		const spec:ArcRunnerSpec<TEntity> = { create: (opts) => new Automaton<TEntity>(opts), kit: NO_KIT };
		this._automata.add(id);
		this.arcRunnerSpecs.set(id, spec);
		if (this._isWired) {
			this.wireArcRunner(id, spec);
		}
	}

	/** Whether a runner's spec has `id`. */
	private isTaken(id:string):boolean {
		return this.specs.has(id) || this.collectiveSpecs.has(id) || this.gamemasterSpecs.has(id) || this.arcRunnerSpecs.has(id);
	}

	/**
	 * Drops the runner of each thing at work that keeps no law and has gone idle, its verbs cooled down, or that the world
	 * no longer finds. One that keeps a law stays while it does, its thing found or not (parked far off).
	 */
	public dropIdleAutomata():void {
		for (const id of this._automata) {
			const runner = this.rows.get(id)?.runner;
			const isAtWork = !!runner && (runner.busy || runner.isCoolingDown()) && this._director.world?.find(id) !== undefined;
			if (!runner || (runner.laws.length === 0 && !isAtWork)) {
				this._automata.delete(id);
				this.dropArcRunner(id);
			}
		}
	}

	/** Throw when a runner already has `id`: they share one namespace. */
	public claimID(id:string):void {
		if (this.isTaken(id)) {
			throw new Error(`ArcDirector: '${id}' is already a runner`);
		}
	}

	/** Every runner takes its verbs, cooldown, kit and catalog again, and every mind its deps. */
	public rewire():void {
		for (const { spec, runner } of this.rows.values()) {
			const deps = this.runnerDeps(runner.id, spec, this.kitOf(runner.id, spec, runner), () => runner);
			runner.verbs = deps.verbs;
			runner.cooldown = deps.cooldown ?? DEFAULT_COOLDOWN;
			runner.kit = deps.kit;
			runner.catalog = deps.catalog;
			const mind = runner instanceof Character ? ownMindOf(runner) : runner.mind;
			if (mind) {
				internalsOf(mind).attach(runner, this.mindDeps(mind, runner));
			}
		}
	}

	/** Give `mind` its place in the mind queue, with its watches. */
	public enqueue(mind:Mind<TEntity>):void {
		const queue = this._director.queue;
		queue.ensure(mind.id, { rethinks: mind.setting('rethinkingThreshold') > 0, rethinkInterval: mind.setting('rethinkInterval'), skipMajor: mind.setting('skipMajor'), skipStart: mind.setting('skipStart') });
		queue.setWatches(mind.id, mind.persona.watchList());
	}

	/** Wire a character: alone, or `into` a collective. `json` restores a save. */
	public wireCharacter(id:string, given:CharacterSpec<TEntity>, json?:CharacterJSON, into?:Collective<TEntity>):Character<TEntity> {
		const director = this._director;
		// A unit tagged with its kind gets that kind's tags too (`Worker`, `Fighter`).
		const kind = this.kindOf(given.tags);
		const spec = kind ? { ...given, tags: kind.tags } : given;
		this.checkNames(id, spec);
		const routine = this.routineOf(id, spec);
		const memory = this.pool.view(id, () => this.holdersOf(id));
		const persona = json ? Persona.fromJSON(json.persona, spec, memory) : new Persona(spec, memory);
		persona.disposition = spec.disposition;
		persona.temperament = spec.temperament;
		persona.fieldOfView = spec.fieldOfView;
		const kit = this.kitFor(id, spec);
		const character:Character<TEntity> = (spec.create ?? ((opts) => new Character<TEntity>(opts)))({
			...this.runnerDeps(id, spec, kit, () => character),
			persona,
			tags: spec.tags,
			mindSettings: spec.mind,
			wiring: { setMind: (target, mind) => this.setMind(target, mind), setCollective: (target, collective) => this.moveCharacter(target, collective) },
		});
		const fields = internalsOf(character);
		if (routine) {
			this.routines.set(character, routine);
		}
		this.rows.set(id, { spec, runner: character, cache: new SampleCache() });
		if (!json) {
			for (const offer of spec.offers ?? []) {
				director.offers.post({ ...offer, from: id });
			}
		}
		if (json) {
			fields.load(json);
			for (const law of spec.laws ?? []) {
				character.addLaw(law, law.pinned);
			}
		}
		if (into) {
			internalsOf(into).setCharacters([...into.characters, character]);
			fields.setCollective(into);
			moveLawsInto(character, internalsOf(into));
			// Saved while it thought for itself in its collective.
			if (json?.mind) {
				this.attachMind(character, Mind.fromJSON(json.mind));
			}
		}
		else if (json?.mind || spec.mind) {
			this.attachMind(character, json?.mind ? Mind.fromJSON(json.mind) : new Mind(spec.mind));
		}
		this.added(character);
		return character;
	}

	/** A new character `spec` in collective `into` (`collective.addCharacter`). */
	public addTo(id:string, spec:CharacterSpec<TEntity>, into:Collective<TEntity>):Character<TEntity> {
		this.claimID(id);
		this.specs.set(id, spec);
		this.reportMissingNames(spec.kit ? [[id, spec]] : []);
		return this.wireCharacter(id, spec, undefined, into);
	}

	/** Wire a collective, its characters, and its mind. `saved` restores from a save. */
	public wireCollective(id:string, spec:CollectiveSpec<TEntity>, saved?:DirectorJSON):Collective<TEntity> {
		const director = this._director;
		this.checkNames(id, spec);
		const json = saved?.collectives[id];
		// What it and its characters know between them, its characters as they are when it is read.
		const memory = this.pool.view(id, () => this.holdersOf(id));
		const persona = json ? Persona.fromJSON(json.persona, spec, memory) : new Persona(spec, memory);
		const mind = json ? Mind.fromJSON<TEntity>(json.mind) : new Mind<TEntity>(spec.mind);
		const collective:Collective<TEntity> = (spec.create ?? ((opts) => new Collective<TEntity>(opts)))({
			...this.runnerDeps(id, spec, this.kitFor(id, spec, true), () => collective),
			defaultLawWho: 'units',
			persona,
			mind,
			director,
		});
		collective.maxUnitsPerCommand = spec.maxUnitsPerCommand;
		collective.pickUnit = spec.pickUnit;
		collective.sharing = spec.sharing ?? MemorySharing.PerCharacter;
		collective.leaverKeepsMemory = spec.leaverKeepsMemory;
		this.rows.set(id, { spec, runner: collective, cache: new SampleCache() });
		const memberIDs = json ? json.characters : Object.keys(spec.characters ?? {});
		const chiefID = json ? json.commander : spec.commander;
		for (const memberID of memberIDs) {
			const own = this.specs.get(memberID) ?? {};
			// The commander runs its mind's orders, so without a kit of its own it has its collective's.
			this.wireCharacter(memberID, memberID === chiefID && !own.kit && spec.kit ? { ...own, kit: spec.kit } : own, saved?.characters[memberID], collective);
		}
		if (json) {
			internalsOf(collective).load(json);
			for (const law of spec.laws ?? []) {
				collective.addLaw(law, law.pinned);
			}
		}
		if (chiefID) {
			const chief = collective.character(chiefID);
			if (!chief) {
				throw new Error(`ArcDirector: no '${chiefID}' in '${id}' to command it`);
			}
			collective.commander = chief;
		}
		this.attachMind(collective, mind);
		this.added(collective);
		return collective;
	}

	/** Wire a gamemaster and its mind. `saved` restores from a save. */
	public wireGamemaster(id:string, spec:GamemasterSpec<TEntity>, saved?:DirectorJSON):Gamemaster<TEntity> {
		const director = this._director;
		const create = spec.create ?? ((opts:GamemasterOptions<TEntity>) => new Gamemaster<TEntity>(opts));
		const own = { ...spec, mind: spec.mind ?? {}, create: (opts:ArcRunnerOptions<TEntity>) => create({ ...opts, director, canCommand: spec.canCommand, vantage: spec.vantage }) };
		return this.wireArcRunner(id, own, saved?.gamemasters?.[id], this.gamemasterKit(spec));
	}

	/**
	 * Wire a runner of the class `spec.create` builds, with `kit`, and its mind where its spec has `mind` settings. `json`
	 * restores it from a save.
	 */
	public wireArcRunner<TRunner extends ArcRunner<TEntity>>(id:string, spec:RunnerSpec<TEntity> & { create(opts:ArcRunnerOptions<TEntity>):TRunner }, json?:ArcRunnerJSON & { mind?:MindJSON }, kit = this.kitFor(id, spec)):TRunner {
		this.checkNames(id, spec);
		const memory = this.pool.view(id, () => [id]);
		const persona = json ? Persona.fromJSON(json.persona, spec, memory) : new Persona(spec, memory);
		const mind = json?.mind ? Mind.fromJSON<TEntity>(json.mind) : spec.mind ? new Mind<TEntity>(spec.mind) : undefined;
		const runner:TRunner = spec.create({ ...this.runnerDeps(id, spec, kit, () => runner), persona, mind });
		this.rows.set(id, { spec, runner, cache: new SampleCache() });
		if (json) {
			internalsOf(runner).load(json);
			for (const law of spec.laws ?? []) {
				runner.addLaw(law, law.pinned);
			}
		}
		if (runner.mind) {
			this.attachMind(runner, runner.mind);
		}
		this.added(runner);
		return runner;
	}

	/**
	 * A gamemaster spec's kit, else the stock gamemaster verbs and tools this director registers ({@link GAMEMASTER_VERBS},
	 * {@link GAMEMASTER_TOOLS}), and every dial, which brings `tune`: no lookup but `find`, as its prompt lists what stands
	 * (but what its sight hides, which `find` names) and a lookup is not worth the requests it costs a small model.
	 */
	private gamemasterKit(spec:Pick<GamemasterSpec<TEntity>, 'kit'>):KitSource<TEntity> {
		const director = this._director;
		return spec.kit ?? { verbs: GAMEMASTER_VERBS.filter((verb) => director.verbs.has(verb)), tools: GAMEMASTER_TOOLS.filter((tool) => director.tools.has(tool)), dials: Object.keys(director.dials.all) };
	}

	/** The kit `runner`, built from `spec`, runs with: {@link kitFor} its kind's, a gamemaster's own default. */
	private kitOf(id:string, spec:Row<TEntity>['spec'], runner:ArcRunner<TEntity>):KitSource<TEntity> {
		return runner instanceof Gamemaster ? this.gamemasterKit(spec) : this.kitFor(id, spec, runner instanceof Collective);
	}

	/**
	 * Build every character and collective from the specs added here, or from `saved` under them: then the save
	 * says who belongs to which collective, and who is on their own, and each feature with a `saveKey` loads its part first,
	 * as do the values set on things, and a saved runner no spec names, a thing's at work, gets its {@link Automaton} back.
	 * Throws for a name two things bind in a runner's watches (`Watches.checkBindings`).
	 */
	public wireAll(saved?:DirectorJSON):void {
		if (saved) {
			this.loadFeatures(saved.features);
			this._director.values.load(saved.values);
			this.pool = MemoryPool.fromJSON(saved.memories, this._holding);
		}
		const members = new Set(Object.values(saved?.collectives ?? {}).flatMap((c) => c.characters));
		const solo = new Set(this.solo.keys());
		for (const id of Object.keys(saved?.characters ?? {})) {
			if (!members.has(id) && !solo.has(id) && this.specs.has(id)) {
				solo.add(id);
			}
		}
		for (const id of solo) {
			if (!members.has(id)) {
				this.wireCharacter(id, this.specs.get(id)!, saved?.characters[id]);
			}
		}
		for (const [id, spec] of this.collectiveSpecs) {
			this.wireCollective(id, spec, saved);
		}
		for (const [id, spec] of this.gamemasterSpecs) {
			this.wireGamemaster(id, spec, saved);
		}
		// A saved runner no spec names is a thing's that was at work: it goes on.
		Object.keys(saved?.arcRunners ?? {}).filter((id) => !this.isTaken(id)).forEach((id) => this.addAutomaton(id));
		for (const [id, spec] of this.arcRunnerSpecs) {
			this.wireArcRunner(id, spec, saved?.arcRunners?.[id]);
		}
		const { features, watches } = internalsOf(this._director);
		const built = this.ordered();
		this._isWired = true;
		// What runs as them comes first (a journal's replay, with the bodies of whom it spawned), so every feature meets each as it stands.
		features.forEach((feature) => feature.runnersWired());
		built.filter(({ runner }) => this.rows.get(runner.id)?.runner === runner).forEach(({ runner }) => this.added(runner));
		// A name two things bind in a runner's watches is the game's mistake: said now, not at the first watch read.
		this.rows.forEach(({ runner }) => watches.checkBindings(runner));
	}

	/** Drop every character and collective quietly: no events, no new commanders, no fresh minds. */
	public clear():void {
		this._isWired = false;
		for (const { runner } of this.ordered()) {
			this.unwire(runner);
			if (runner instanceof Character) {
				internalsOf(runner).setCollective(undefined);
			}
			else if (runner instanceof Collective) {
				internalsOf(runner).setCharacters([]);
			}
		}
		this.rows.clear();
		// A save puts back the things at work in it, from its runners.
		this._automata.forEach((id) => this.arcRunnerSpecs.delete(id));
		this._automata.clear();
		this.pool = new MemoryPool(this._holding);
		this.loadFeatures(undefined);
		this._director.values.load(undefined);
	}

	/** Every feature loads its part of `saved`, by its `saveKey`: one with none, or none saved, its fresh state. */
	private loadFeatures(saved:DirectorJSON['features']):void {
		for (const feature of internalsOf(this._director).features) {
			feature.load(feature.saveKey === undefined ? undefined : saved?.[feature.saveKey]);
		}
	}

	/** Take a character off the director: its arc, moves, its own mind, and its place in a collective. */
	public dropCharacter(id:string):void {
		const character = this.rows.get(id)?.runner;
		if (!(character instanceof Character)) {
			return;
		}
		this.rows.delete(id);
		this.unwire(character);
		if (character.collective) {
			this.leave(character, character.collective);
		}
	}

	/** Take a gamemaster off the director: its arc, its laws and its mind. */
	public dropGamemaster(id:string):void {
		const gamemaster = this.rows.get(id)?.runner;
		if (gamemaster instanceof Gamemaster) {
			this.rows.delete(id);
			this.unwire(gamemaster);
		}
	}

	/** Take a runner of a game's own class (`addArcRunner`) off the director: its arc, its laws and its mind. */
	public dropArcRunner(id:string):void {
		const runner = this.rows.get(id)?.runner;
		if (this.arcRunnerSpecs.delete(id) && runner) {
			this.rows.delete(id);
			this.unwire(runner);
		}
	}

	/** Take a collective off the director. Its characters stay, each on its own: a fresh mind if it had settings for one. */
	public dropCollective(id:string):void {
		const collective = this.rows.get(id)?.runner;
		if (!(collective instanceof Collective)) {
			return;
		}
		for (const character of [...collective.characters]) {
			this.moveCharacter(character, undefined);
		}
		this.rows.delete(id);
		this.unwire(collective);
	}

	/**
	 * A runner joined: its names know whom its spec says ({@link knownBySpec}), and every feature meets it. Those
	 * {@link wireAll} builds are met together once all are built and `runnersWired` has run.
	 */
	private added(runner:ArcRunner<TEntity>):void {
		if (!this._isWired) {
			return;
		}
		runner.persona.names.knowsBySpec = (id) => this.knownBySpec(runner, id);
		internalsOf(this._director).watches.stampPrev(runner);
		internalsOf(this._director).features.forEach((feature) => feature.runnerAdded(runner));
	}

	/** What `runner` knows of `id` by its spec's `knows` (`PersonaSpec.knows`), a collective by its characters' too. */
	private knownBySpec(runner:ArcRunner<TEntity>, id:string):Knows[] {
		const target = this.rows.get(id)?.runner;
		if (!(target instanceof Character)) {
			return [];
		}
		return this.knowsOf(runner).filter(([entry]) => target.is(entry)).flatMap(([, knows]) => knows);
	}

	/**
	 * Every `knows` entry of `runner`'s persona, and a collective's characters' too, as one list: kept, as a collective's
	 * name lookups ask it for every name, and built again once a member or a persona's `knows` is another.
	 */
	private knowsOf(runner:ArcRunner<TEntity>):readonly KnowsEntry[] {
		const from = [runner, ...runner instanceof Collective ? runner.characters : []].map(({ persona }) => persona.knows);
		const kept = this._knows.get(runner);
		if (kept && kept.from.length === from.length && kept.from.every((knows, i) => knows === from[i])) {
			return kept.entries;
		}
		const entries = from.flatMap((knows) => Object.entries(knows ?? {}).map(([entry, ways]):KnowsEntry => [entry, ways === true ? KNOWS_ALL : ways]));
		this._knows.set(runner, { from, entries });
		return entries;
	}

	/** A spec naming a System One or a chat model this director lacks is a typo; caught when it is wired. */
	private checkNames(id:string, spec:{ systemOne?:string; mind?:MindSettings; goals?:Goal<TEntity>[] }):void {
		const models = this._director.models;
		if (spec.systemOne && !models.has(spec.systemOne)) {
			throw new Error(`ArcDirector: '${id}' names System One '${spec.systemOne}', which was never added`);
		}
		if (spec.mind?.model !== undefined && !models.has(spec.mind.model)) {
			throw new Error(`ArcDirector: '${id}' names model '${spec.mind.model}', which was never added`);
		}
		// A typo in a goal's watch would leave it open for good: it throws now, as a law's does, not silently in play.
		for (const { until } of spec.goals ?? []) {
			if (typeof until === 'string') {
				parse(until);
			}
		}
	}

	/**
	 * `spec.routine` as `loop(until) { arc }`, checked as the runners are wired so a typo throws then, not mid-game. It
	 * may use any registered verb.
	 */
	private routineOf(id:string, spec:CharacterSpec<TEntity>):RoutineRun | undefined {
		if (!spec.routine) {
			return undefined;
		}
		const verbs = this._director.verbs;
		const { arc, until } = spec.routine;
		try {
			const body = typeof arc === 'string' ? parseArcText(arc, verbs) : structuredClone(arc);
			const loop:Arc = [{ verb: 'loop', args: { arc: body, ...until ? { until } : {} } }];
			validateArc(loop, verbs);
			if (until) {
				parse(until);
			}
			return { arc: loop, until, restUntil: 0 };
		}
		catch (err) {
			throw new Error(`ArcDirector: '${id}' routine: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	/**
	 * A spec's kit, else the default one. Something that can run no verb is a mistake, so it throws, but for {@link NO_KIT}. A collective
	 * gets `OWN_KIT_ONLY` only from a kit of its own.
	 */
	private kitFor(id:string, spec:{ kit?:KitSource<TEntity>; tags?:readonly string[] }, collective = false):KitSource<TEntity> {
		const kit = spec.kit ?? this.kindOf(spec.tags)?.kit ?? this.defaultKit;
		if (!kit) {
			throw new Error(`ArcDirector: '${id}' has no kit; give it one, or call withDefaultKit`);
		}
		if (typeof kit !== 'function' && kit !== NO_KIT && kit.verbs.length === 0 && !kit.dials?.length) {
			throw new Error(`ArcDirector: '${id}' has a kit with no verbs`);
		}
		if (!collective || spec.kit) {
			return kit;
		}
		const shared = (k:Kit):Kit => ({ ...k, verbs: k.verbs.filter((verb) => !OWN_KIT_ONLY.has(verb)) });
		return typeof kit === 'function' ? (body) => shared(kit(body)) : shared(kit);
	}

	/** The kind `tags` name, by the first feature that knows one (`Feature.kindOf`). */
	private kindOf(tags:readonly string[] | undefined):ReturnType<Feature<TEntity>['kindOf']> {
		return internalsOf(this._director).features.map((feature) => feature.kindOf(tags)).find(Boolean);
	}

	/** What a kit names, read for spec `id`: a function kit from that character's body, as the world finds it. */
	private readKit(src:KitSource<TEntity>, id:string):{ kit?:Kit; error?:string } {
		if (typeof src !== 'function') {
			return { kit: src };
		}
		const world = this._director.world;
		if (!world) {
			return { error: `withWorld required to resolve kit (${id})` };
		}
		try {
			const body = world.find(id);
			if (body === undefined) {
				return { error: `the world finds no ${id} to read its kit from` };
			}
			return { kit: src(body) ?? {} };
		}
		catch (err:unknown) {
			const text = err instanceof Error ? err.message : String(err);
			return { error: `could not resolve kit (${id}): ${text}` };
		}
	}

	private scanKit(kit:Kit, where:string, out:string[]):void {
		const director = this._director;
		for (const name of kit.verbs) {
			if (name && !director.verbs.has(name)) {
				out.push(`verb '${name}' is not registered (${where})`);
				continue;
			}
			const missing = director.verbs.getHandler(name) || internalsOf(director).dispatcher.catchAll ? undefined : missingPart(name, director.world);
			if (missing) {
				out.push(`verb '${name}' needs withWorld ${missing} (${where})`);
			}
		}
		for (const name of kit.senses ?? []) {
			if (name && !director.senses.has(name)) {
				out.push(`sense '${name}' is not registered (${where})`);
			}
		}
		for (const name of kit.tools ?? []) {
			if (name && !director.tools.has(name)) {
				out.push(`tool '${name}' is not registered (${where})`);
			}
		}
		for (const name of kit.dials ?? []) {
			if (name && !director.dials.has(name)) {
				out.push(`dial '${name}' is not registered (${where})`);
			}
		}
	}

	/** Throw for kit names nothing registers: in `specs`, or in the default kit and every spec waiting to be wired. */
	public reportMissingNames(specs?:[string, { kit?:KitSource<TEntity> }][]):void {
		const out:string[] = [];
		if (!specs && this.defaultKit && typeof this.defaultKit !== 'function') {
			this.scanKit(this.defaultKit, 'default kit', out);
		}
		const list = specs ?? [
			...this.solo,
			...[...this.collectiveSpecs].flatMap(([id, spec]) => [[id, spec] as const, ...Object.entries(spec.characters ?? {}).filter(([, c]) => c.kit)]),
			...[...this.gamemasterSpecs, ...this.arcRunnerSpecs].filter(([, spec]) => spec.kit),
		];
		for (const [id, spec] of list) {
			const src = spec.kit ?? (typeof this.defaultKit === 'function' || specs ? this.defaultKit : undefined);
			if (!src) {
				continue;
			}
			const read = this.readKit(src, id);
			if (read.error) {
				out.push(read.error);
			}
			else if (read.kit) {
				this.scanKit(read.kit, id, out);
			}
		}
		if (out.length > 0) {
			throw new Error(`ArcDirector: ${out.join('; ')}`);
		}
	}

	/** The deps every runner gets: dispatch through the director, its catalog, its kit. `runner` is the one built from them. */
	private runnerDeps(id:string, spec:{ laws?:LawSpec[]; maxLaws?:number; cooldown?:number }, kit:KitSource<TEntity>, runner:()=>ArcRunner<TEntity>):RunnerOptions<TEntity> {
		const director = this._director;
		const { dispatcher, watches, worldVerbs, pick, systemOneOf } = internalsOf(director);
		const systemOne:ArcPick = (goal, choices, last, names) => pick(runner(), goal, choices, last, names);
		return {
			id,
			verbs: director.verbs,
			body: () => director.bodyOf(runner().voice.id),
			execute: async (step, body, signal) => dispatcher.dispatch(runner(), step, body, signal),
			abortArc: (id) => director.abortArc(id),
			cooldown: spec.cooldown ?? this.cooldown,
			move: (to, verb, opts) => dispatcher.move(runner().id, verb, to, opts),
			aimGroup: (step) => dispatcher.aimGroup(runner(), step),
			walkToGroup: (verb, ids, opts) => worldVerbs.walkToGroup(runner(), verb, ids, opts),
			getRequiredChannels: (step) => internalsOf(director).features.flatMap((feature) => feature.getRequiredChannels(runner(), step)),
			talk: () => director.getFeature(TalkFeature<TEntity>),
			catalog: (from) => watches.catalogFrom(runner(), from),
			gameAnswer: (watch) => watches.getGameAnswer(runner(), watch),
			systemOne: () => (systemOneOf(runner()) ? systemOne : undefined),
			stepStarts: (step) => internalsOf(director).features.forEach((feature) => feature.stepStarts(runner(), step)),
			stepEnded: (step, result) => internalsOf(director).features.forEach((feature) => feature.stepEnded(runner(), step, result)),
			isThingValue: (thing, name) => director.values.getSpec(thing, name) !== undefined,
			featuresLetCommand: (character) => internalsOf(director).features.some((feature) => feature.canCommand(runner(), character)),
			// Asked every tick for every runner: a list is made only where a feature grants something.
			grantedKits: () => {
				let kits:Partial<Kit>[] | undefined;
				for (const feature of internalsOf(director).features) {
					const granted = feature.getGrantedKits(runner());
					if (granted.length > 0) {
						(kits ??= []).push(...granted);
					}
				}
				return kits ?? [];
			},
			logError: (message) => director.log({ name: runner().id, message, error: true }),
			kit,
			laws: spec.laws,
			maxLaws: spec.maxLaws,
		};
	}

	/** What `mind` needs from the director to think for `owner`, wired when it attaches. */
	private mindDeps(mind:Mind<TEntity>, owner:ArcRunner<TEntity>):MindDeps<TEntity> {
		const director = this._director;
		const { dispatcher, features, watches, listeners, tell } = internalsOf(director);
		return {
			thinksWith: () => {
				// The one its settings name, else the default; none until its server answered.
				const live = director.getModel(mind.setting('model'));
				return {
					run: live?.run ?? NO_MODEL,
					idleWhile: live?.idleWhile ?? ((work) => work),
					vision: live?.vision ?? false,
					contextTokens: live?.slotContext(),
					tokens: live?.slots.tokens ?? NO_TOKENS,
					reasoning: live?.reasoning ?? false,
					promptStyle: live?.prompt ?? 'full',
					jsonOnly: trainedOnArcDirector(live?.id ?? ''),
					takesGrammar: live?.takesGrammar() ?? false,
				};
			},
			defaults: director.mindDefaults,
			maxChoices: () => {
				const own = internalsOf(director).systemOneOf(owner);
				return own === undefined ? undefined : director.models.limitOf(own);
			},
			senses: director.senses.all,
			tools: director.tools.all,
			autoEnact: true,
			onChoose: (arc) => director.log({ name: mind.thinkThread(), message: formatArc(arc, director.verbs) }),
			thoughtWatch: () => (listeners.onThought.length > 0 ? (event) => tell('onThought', event) : undefined),
			arcProblem: (arc, stood) => dispatcher.arcProblem(owner, arc, stood),
			queue: director.queue,
			embed: (texts) => director.models.embed(texts),
			vectors: () => director.models.vectors,
			moodOf: (id) => director.getFeelings()?.moodOf(id),
			stir: (id, levels) => director.getFeelings()?.stir(id, levels),
			features,
			seenAs: watches.seenAs(mind),
			worldBody: () => this.eyesOf(owner),
			hasFallen: (id) => isFallen(director.world, id),
			isInWorld: (id) => director.character(id) !== undefined || director.world?.find(id) !== undefined,
			canReadOwners: () => !!director.world?.transfers?.getOwner,
			canReadHeard: () => !!director.getTalk(),
			canReadScreens: () => !!director.getRelays()?.hasScreens,
			rules: (thinking) => internalsOf(director).rulesFor(thinking),
			isFailureRepaired: (failure) => internalsOf(director).isFailureRepaired(failure),
			followUps: internalsOf(director).followUps,
			areLookupsKept: (round) => internalsOf(director).areLookupsKept(round),
		};
	}

	/** `character.mind = mind`: its own mind from now on, out of any collective, or the host's hands for `undefined`. */
	private setMind(character:Character<TEntity>, mind:Mind<TEntity> | undefined):void {
		if (mind === character.mind) {
			return;
		}
		const shared = mind && this._director.collectives().find((c) => c.mind === mind);
		if (shared) {
			this.moveCharacter(character, shared);
			return;
		}
		if (mind?.attached && mind.owner !== character) {
			throw new Error(`ArcDirector: that mind thinks for '${mind.id}', not '${character.id}'`);
		}
		const from = character.collective;
		const had = character.mind;
		const { dropped } = from ? this.leave(character, from) : { dropped: [] };
		this.dropOwnMind(character);
		character.mindSettings = mind ? { ...mind.settings } : undefined;
		if (mind) {
			this.attachMind(character, mind);
		}
		this.handOver(character, had);
		if (from) {
			this.moved(character, from, undefined, dropped);
		}
	}

	/** `character.collective = to`: straight from any collective to `to`, or out to its own mind (or the host's hands). */
	private moveCharacter(character:Character<TEntity>, to:Collective<TEntity> | undefined):void {
		const from = character.collective;
		if (from === to) {
			return;
		}
		if (to && this.rows.get(to.id)?.runner !== to) {
			throw new Error(`ArcDirector: '${to.id}' is not a collective here`);
		}
		const had = character.mind;
		const { kept, dropped } = from ? this.leave(character, from, to) : { kept: [], dropped: [] };
		if (to) {
			this.join(character, to, kept);
		}
		else if (!character.thinksForItself && character.mindSettings) {
			// On its own now: a fresh mind. One that thought for itself in `from` goes on with that mind.
			this.attachMind(character, new Mind<TEntity>(character.mindSettings));
		}
		this.handOver(character, had);
		this.moved(character, from, to, dropped);
	}

	/** The mind that thinks for `character` now takes what `had`, the one that did, held for it for the moment (`MindFields.adopt`). */
	private handOver(character:Character<TEntity>, had:Mind<TEntity> | undefined):void {
		const has = character.mind;
		if (had && has && has !== had) {
			internalsOf(has).adopt(had, character.id);
		}
	}

	/**
	 * `character` thinks with a mind of its own for now (`settings`, else its own), still one of its collective's
	 * characters: what its collective's mind held for it moves to that mind. Returns that mind, or the one it has already.
	 */
	public giveOwnMind(character:Character<TEntity>, settings = character.mindSettings):Mind<TEntity> | undefined {
		const home = character.collective;
		if (!home || character.thinksForItself) {
			return ownMindOf(character);
		}
		const mind = new Mind<TEntity>(settings);
		if (home.sharing === MemorySharing.Shared) {
			character.persona.names.takeNames(home.persona.names);
		}
		this.attachMind(character, mind);
		this.handOver(character, home.mind);
		return mind;
	}

	/** `character` gives up the mind it thought with on its own in its collective, whose mind takes what that one held for it. */
	public takeOwnMind(character:Character<TEntity>):void {
		const own = ownMindOf(character);
		const home = character.collective;
		if (own && home) {
			this.dropOwnMind(character);
			this.handOver(character, own);
		}
	}

	/**
	 * Take `character` out of `from`: the commander post if it held it, `from`'s own tags on it, and its own laws
	 * there. Moving on to `to`, those laws are `kept` as they are. Leaving for good, they lose their `Tom.`
	 * prefix and come home, but laws that only work in a collective (`units`, `allUnits`) are `dropped`.
	 */
	private leave(character:Character<TEntity>, from:Collective<TEntity>, to?:Collective<TEntity>):{ kept:Law[]; dropped:Law[] } {
		this.takeAlong(character, from);
		internalsOf(from).setCharacters(from.characters.filter((c) => c !== character));
		internalsOf(character).setCollective(undefined);
		character.tags = character.tags.filter((t) => !from.ownsTag(t));
		const own = from.laws.filter((law) => lawGroup(law.name) === character.id);
		from.laws = from.laws.filter((law) => !own.includes(law));
		internalsOf(from).vacate(character);
		if (to) {
			return { kept: own, dropped: [] };
		}
		const dropped = own.filter((law) => usesCollective(law, this._director.verbs));
		for (const law of own.filter((l) => !dropped.includes(l))) {
			law.name = law.name.slice(character.id.length + 1);
			internalsOf(character).keepLaw(law);
		}
		return { kept: [], dropped };
	}

	/**
	 * What `character` takes from a `Shared` collective it leaves, beside what it witnessed, which is its own anyway:
	 * the collective's names, and what `leaverKeepsMemory` picks of the rest.
	 */
	private takeAlong(character:Character<TEntity>, from:Collective<TEntity>):void {
		// A street never asks: there a character only ever has what it witnessed.
		const keeps = from.sharing === MemorySharing.Shared ? from.leaverKeepsMemory : undefined;
		if (from.sharing === MemorySharing.Shared) {
			character.persona.names.takeNames(from.persona.names);
		}
		for (const record of keeps ? from.persona.memory.all() : []) {
			if (!record.knownBy.includes(character.id) && keeps!(record, character)) {
				internalsOf(this.pool).know(record, [character.id]);
			}
		}
	}

	/**
	 * Put `character` in `to`: its own mind goes (its settings are kept), and its laws move in as its own there.
	 */
	private join(character:Character<TEntity>, to:Collective<TEntity>, carried:Law[]):void {
		const own = ownMindOf(character);
		if (own) {
			character.mindSettings = { ...own.settings };
		}
		this.dropOwnMind(character);
		internalsOf(to).setCharacters([...to.characters, character]);
		internalsOf(character).setCollective(to);
		moveLawsInto(character, internalsOf(to));
		for (const law of carried) {
			internalsOf(to).keepLaw(law);
		}
	}

	/** Tell each mind involved what changed (a collective who left or joined it, a character what it left), and every feature. */
	private moved(character:Character<TEntity>, from:Collective<TEntity> | undefined, to:Collective<TEntity> | undefined, dropped:Law[]):void {
		const tell = (mind:Mind<TEntity>, event:MindEvent):void => {
			mind.pushEvent(event);
			// A major event wakes a mind; this one wakes even a mind that skips them.
			this._director.queue.enqueueMajor(mind.id, true, event.kind);
		};
		if (from) {
			// The name it went by there: once gone, the policy may call it something else (an enemy, say).
			const name = from.mind.nameOf(character.id);
			tell(from.mind, { kind: 'Left', text: `${name} left`, tags: [name], major: true, remember: true });
		}
		if (to) {
			tell(to.mind, { kind: 'Joined', text: (who) => `${who(character.id)} joined`, major: true, remember: true });
		}
		const own = ownMindOf(character);
		if (from && own) {
			// Kept by id, as it is remembered: its own mind reads "You left …".
			const me = (who:(id:string)=>string):string => who(character.id);
			const doing = (who:(id:string)=>string):string => (character.arc ? ` ${me(who)} is still doing what ${who(from.id)} gave ${me(who)}: ${own.namedArc(character.arc)}.` : '');
			const gone = (who:(id:string)=>string):string => (dropped.length === 0 ? ''
				: ` ${me(who)}'s laws that only work in a group are gone: ${dropped.map((law) => law.name.slice(character.id.length + 1)).join(', ')}.`);
			tell(own, { kind: 'Left', text: (who) => `${me(who)} left ${who(from.id)}.${doing(who)}${gone(who)}`, major: true, remember: true });
		}
		internalsOf(this._director).features.forEach((feature) => feature.characterMoved(character, from, to));
	}

	/** Drop a character's own mind, if it has one: its thought stops, and it leaves the queue. */
	private dropOwnMind(character:Character<TEntity>):void {
		const own = ownMindOf(character);
		if (own) {
			this.detachMind(own);
			internalsOf(character).setMind(undefined);
		}
	}

	/** Let `mind` think for `owner`: wire it, and give it a place in the mind queue. */
	private attachMind(owner:ArcRunner<TEntity>, mind:Mind<TEntity>):void {
		if (owner instanceof Character) {
			internalsOf(owner).setMind(mind);
		}
		internalsOf(mind).attach(owner, this.mindDeps(mind, owner));
		internalsOf(mind).stamp(this._director.time);
		this.enqueue(mind);
		this._director.queue.setAiOn(mind.id, true);
	}

	/** Stop `mind`'s think in flight, and drop those waiting in the queue or for its model: it thinks when next called for. */
	public stopThinking(mind:Mind<TEntity>):void {
		mind.abortThought();
		this._director.queue.drop(mind.id);
		const ready = internalsOf(this._director).readyThought;
		ready.splice(0, ready.length, ...ready.filter((row) => row.mindID !== mind.id));
	}

	/** Stop `mind` thinking, and take it out of the queue. It thinks for no one after. */
	private detachMind(mind:Mind<TEntity>):void {
		this.stopThinking(mind);
		this._director.queue.forget(mind.id);
		internalsOf(mind).detach();
	}

	/** Take `runner` off the director: its arc, its moves, what it hears, its own mind. Membership is the caller's. */
	private unwire(runner:ArcRunner<TEntity>):void {
		// One whose mind is not attached yet (wiring failed partway) has run no program, and its end would ask that mind for its voice.
		if (runner.mind?.attached !== false) {
			runner.replaceProgram();
		}
		internalsOf(this._director).dispatcher.mover.stop(runner.id);
		if (runner instanceof Character) {
			this.dropOwnMind(runner);
		}
		else if (runner.mind) {
			this.detachMind(runner.mind);
		}
		internalsOf(this._director).features.forEach((feature) => feature.runnerRemoved(runner));
	}
}

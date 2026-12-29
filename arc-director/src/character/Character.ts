import type { Collective } from '../collective/Collective.js';
import type { Mind, MindJSON, MindSettings } from '../mind/mind.js';
import type { MindEvent } from '../mind/mind-types.js';
import type { Arc, ArcResult, Step } from '../arc/arc-types.js';
import type { ArcHandler } from '../arc/run.js';
import { lawGroup, type Law, type LawSpec } from '../arc/laws.js';
import { hand, internalsOf } from '../internals.js';
import type { Destination, MoveOpts } from '../world/mover.js';
import { ArcRunner, Meet, type ArcRunnerJSON, type RunnerFields, type RunnerOptions } from './arc-runner.js';

/**
 * How a character and its director reach each other, one for each character. The director gives `setMind` and
 * `setCollective`, which carry out `character.mind = …` and `character.collective = …`. The other way, the
 * character's constructor hands its director {@link CharacterFields} (`internalsOf(character)`).
 */
export interface Wiring<TEntity = unknown> {
	setMind(character:Character<TEntity>, mind:Mind<TEntity> | undefined):void;
	setCollective(character:Character<TEntity>, collective:Collective<TEntity> | undefined):void;
}

/** What a character's constructor hands its director: the director's only way into its private fields. */
export interface CharacterFields<TEntity = unknown> extends RunnerFields<TEntity> {
	/** Its own mind; undefined in a collective or when the host drives it. */
	setMind(mind:Mind<TEntity> | undefined):void;
	setCollective(collective:Collective<TEntity> | undefined):void;
	/** Keep `law` itself, not a copy, so an arc it started still counts as its own after a transfer. */
	keepLaw(law:Law):boolean;
}

export interface CharacterOptions<TEntity = unknown> extends RunnerOptions<TEntity> {
	tags?:string[];
	/** Settings for its own mind, kept while it belongs to a collective. */
	mindSettings?:MindSettings;
	/** Its own, from its director. Without one, setting `mind` or `collective` throws. */
	wiring?:Wiring<TEntity>;
}

function unwired<TEntity>():Wiring<TEntity> {
	const fail = (character:Character<TEntity>):never => {
		throw new Error(`ArcDirector: '${character.id}' was not added to a director`);
	};
	return { setMind: fail, setCollective: fail };
}

/** A character's part of a save. Membership is saved on its collective. */
export interface CharacterJSON extends ArcRunnerJSON {
	tags:string[];
	/** Its own mind's thinking state. Absent in a collective, or when the host drives it. */
	mind?:MindJSON;
	mindSettings?:MindSettings;
}

/**
 * Runs arcs in the world: an NPC or a Player. It holds its persona and its tags. Its `mind` writes its
 * arcs: its own mind, its collective's shared one, or none when the host drives it.
 */
export class Character<TEntity = unknown> extends ArcRunner<TEntity> {
	public tags:string[];
	/** Settings for its own mind. Kept while it belongs to a collective, so leaving can give it a fresh mind. */
	public mindSettings:MindSettings | undefined;
	/** Its own mind; undefined in a collective or when the host drives it. */
	private _mind:Mind<TEntity> | undefined;
	private _collective:Collective<TEntity> | undefined;
	private readonly _wiring:Wiring<TEntity>;

	constructor(opts:CharacterOptions<TEntity>) {
		super(opts);
		this.tags = [...(opts.tags ?? [])];
		this.mindSettings = opts.mindSettings;
		this._wiring = opts.wiring ?? unwired();
		hand(this, {
			setMind: (mind) => {
				this._mind = mind;
			},
			setCollective: (collective) => {
				this._collective = collective;
			},
			keepLaw: (law) => this.keepLaw(law),
		} satisfies Omit<CharacterFields<TEntity>, keyof RunnerFields<TEntity>>);
	}

	/** The mind that thinks for it: its own while it has one, in a collective too, else its collective's. Undefined when the host drives it. */
	public get mind():Mind<TEntity> | undefined {
		return this._mind ?? this._collective?.mind;
	}

	/**
	 * Whether it thinks with a mind of its own. In a collective that is for now: it stays one of its characters, but
	 * the collective's mind does not order it, pool its sight or hear through it until it gives its mind up.
	 */
	public get thinksForItself():boolean {
		return this._mind !== undefined;
	}

	/**
	 * Think with `mind` from now on, out of any collective. A collective's mind joins that collective instead.
	 * `undefined` hands the character to the host and forgets its mind's settings. Another character's mind throws.
	 * The arc it is running keeps running.
	 */
	public set mind(mind:Mind<TEntity> | undefined) {
		this._wiring.setMind(this, mind);
	}

	public get collective():Collective<TEntity> | undefined {
		return this._collective;
	}

	/** Who a formation it runs lines up: the characters it was last issued a program with, or itself alone. */
	public get squad():string[] {
		return this._collective?.squadOf(this) ?? [this.id];
	}

	/** Whether it is what `entry` names, as a circle or a spec's `knows` does: its id, its collective's, or a tag it has. */
	public is(entry:string):boolean {
		return entry === this.id || entry === this._collective?.id || this.tags.includes(entry);
	}

	/**
	 * Move into `collective`, straight from any other, or leave with `undefined`: then it thinks with a fresh mind of
	 * its own when it had settings for one, else the host drives it. Its laws, tags and running arc come along.
	 */
	public set collective(collective:Collective<TEntity> | undefined) {
		this._wiring.setCollective(this, collective);
	}

	/** A character acts for itself. */
	public get voice():ArcRunner<TEntity> {
		return this;
	}

	public get owner():ArcRunner<TEntity> | undefined {
		return this._mind ? this : this._collective;
	}

	public get embodied():true {
		return true;
	}

	/**
	 * Moves its body to `to`, for `verb` (how those bound for the same target share it goes by the verb): until in reach
	 * of a target, followed as it moves, or at a point. A new move replaces the one under way. A verb's handler moves the
	 * one running it with {@link goTo}, which ends with its step.
	 */
	public move(to:Destination, verb = 'go_to', opts?:MoveOpts):Promise<ArcResult> {
		return this.walk(to, verb, opts) ?? Promise.resolve({ status: 'failed', verb, reason: 'cannot move' });
	}

	/** In a collective, its laws live there as its own: `flee` is kept as `Tom.flee` and reaches only it. */
	public override addLaw(spec:LawSpec, pinned = false):Law | undefined {
		const home = this._collective;
		if (!home) {
			return super.addLaw(spec, pinned);
		}
		const own = home.laws.filter((law) => lawGroup(law.name) === this.id).length;
		return home.addLaw({ ...spec, who: 'me', name: `${this.id}.${spec.name ?? `law_${own + 1}`}` }, pinned);
	}

	/**
	 * Take `arc` as orders from whoever commands it (its collective's mind, a gamemaster): its program, replacing what
	 * it ran (`meet`: `Meet.Merge`, the default), or after it (`Meet.Append`, as `ArcRunner.append`). The program it runs already goes on as it is, however it
	 * was worded this time; orders that run beside what it does, or after it, leave the orders it is under standing.
	 * `from`: the runner that gives them, when it is not its collective: they read what that one keeps (`let`), its own
	 * values winning a field both have, and nothing else it runs does. Its routine is no program to add to: orders replace
	 * it, but for what runs beside it. How they end: what `arc` came to as it ran.
	 */
	public obey(arc:Arc, meet:Meet = Meet.Merge, from?:ArcRunner<TEntity>):Promise<ArcResult> {
		if (this.runs(arc)) {
			return this.orders ?? Promise.resolve({ status: 'ok', verb: arc[0]?.verb ?? '' });
		}
		const joins = this.liveArc && ((meet === Meet.Append && !this.isOnRoutine) || this.takesNoBody(arc));
		// Its own copy: what is appended to it later is not appended to another's.
		const orders = this.enact(structuredClone(arc), undefined, from && { from: from.id }, meet);
		if (joins) {
			return orders;
		}
		this.orders = orders;
		void orders.finally(() => {
			// Parked on its `when`s, it is still under these orders.
			if (this.orders === orders && !this.arcSession?.parked) {
				this.orders = undefined;
			}
		});
		return orders;
	}

	/** Its mind is told `event`, known by this character unless the event says who perceived it. */
	public override tell(event:MindEvent):void {
		super.tell({ ...event, knownBy: event.knownBy === undefined ? [this.id] : event.knownBy });
	}

	public override removeLaw(name:string):void {
		if (this._collective) {
			this._collective.removeLaw(`${this.id}.${name}`);
			return;
		}
		super.removeLaw(name);
	}

	public override toJSON():CharacterJSON {
		return {
			...super.toJSON(),
			tags: [...this.tags],
			// A mind given for a step its program set aside is given again as that step runs again.
			mind: this.hasProgramAside ? undefined : this._mind?.toJSON(),
			mindSettings: this.mindSettings && { ...this.mindSettings },
		};
	}

	/** A step of its collective's mind it cannot run as its commander, run by one of the units: how it went for that unit. */
	protected override handOver(step:Step, signal?:AbortSignal):Promise<ArcResult> | undefined {
		const collective = this._collective;
		return collective?.commander === this && !this.activeVerbs().has(step.verb) ? internalsOf(collective).handToUnit(step, signal) : undefined;
	}

	/** Its own laws, and its collective's over it. */
	protected override lawsOverIt():ArcHandler[] {
		const collective = this._collective;
		return [...super.lawsOverIt(), ...collective ? internalsOf(collective).lawHandlersFor(this, () => true) : []];
	}

	/** Its runner part, tags and mind settings. */
	protected override loadJSON(json:CharacterJSON):void {
		super.loadJSON(json);
		this.tags = [...json.tags];
		this.mindSettings = json.mindSettings;
	}
}

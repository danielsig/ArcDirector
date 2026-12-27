import type { ArcResult, Step } from '../arc/arc-types.js';
import type { ArcRunner } from '../character/arc-runner.js';
import { Character } from '../character/Character.js';
import type { PersonaGoal } from '../character/character-types.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import type { RunnerCall } from '../director/director-types.js';
import { Feature, type FeatureTick } from '../director/Feature.js';
import { internalsOf } from '../internals.js';
import type { Mind, MindSettings } from '../mind/mind.js';
import { defined } from '../utils/collections.js';
import { ThoughtReason } from '../think/scheduler.js';

/** What `withOwnMind`'s `when` is asked, as `by` starts `verb` on `character`, one of a collective's characters. */
export interface OwnMindCase<TEntity = unknown> {
	by:ArcRunner<TEntity>;
	character:Character<TEntity>;
	verb:string;
	step:Step;
}

export interface OwnMindOptions<TEntity = unknown> {
	/** Which arg of which verb names the character: `{ say: 'to', offer: 'to', give: 'to', kidnap: 'victim' }`. */
	on?:{ readonly [verb:string]:string };
	/** Whether it gets a mind of its own, as `by` starts `verb` on it. With no `when`, never. */
	when?:(named:OwnMindCase<TEntity>)=>boolean;
	/** The mind it thinks with on its own, where its spec gives none (a crowd extra's gives none). */
	mind?:MindSettings;
	/** Seconds no such verb named it before its own mind goes, once no thought of it is under way or due. Default 30. */
	quiet?:number;
	/** The most characters of collectives that think for themselves at once, by either way in; past it, the first to ask has it. None: no limit. */
	most?:number;
}

/**
 * A character of a collective thinks with a mind of its own, still one of its collective's characters
 * (`Runners.giveOwnMind`): while verbs the game picked name it (`say`'s `to`) and the game agrees (`when`), as the player
 * talks to one of a street of a hundred; or for the length of its step `think_for_yourself(about?)`, which its
 * commander, a law or a routine gives it: the program that step is in is set aside meanwhile, and goes on after it.
 * Its mind goes once no such verb named it for `quiet` seconds and no thought of it is under way or due (a rethink
 * aside), or as that step ends, and what it held moves back (`Runners.takeOwnMind`). At most `most` think for
 * themselves at once. Install with `withOwnMind`.
 */
export class OwnMindFeature<TEntity = unknown> extends Feature<TEntity> {
	private _options:OwnMindOptions<TEntity> & { on:{ readonly [verb:string]:string }; quiet:number } = { on: {}, quiet: 30 };
	/** When a verb last named each character that thinks for itself in its collective; one it has no time for (a loaded save's), when it first saw it. */
	private readonly _named = new Map<string, number>();
	/** Each `think_for_yourself` under way, by its character's id: its goal, and how it ends. */
	private readonly _steps = new Map<string, { goal:PersonaGoal | undefined; end:(result:ArcResult)=>void }>();

	public override readonly order = 50;

	public configure(options:OwnMindOptions<TEntity>):this {
		this._options = { ...this._options, ...defined(options) };
		return this;
	}

	public override install():void {
		this.director.withVerbs((v) => v.add('think_for_yourself', {
			args: { about: 'text?' },
			help: 'the unit thinks and acts on its own, for what needs judgment on the spot; about is its goal; ends with within= or until=',
			seen: 'thinking for itself',
			isOrderOnly: true,
			runner: Character,
			handler: (call) => this.think(call),
		}));
	}

	public override stepStarts(by:ArcRunner<TEntity>, step:Step):void {
		const key = this._options.on[step.verb];
		const value = key === undefined ? undefined : step.args[key];
		for (const id of typeof value === 'string' ? [value] : Array.isArray(value) ? value.filter((v) => typeof v === 'string') : []) {
			const character = this.director.character(id);
			if (!character?.collective || id === by.id) {
				continue;
			}
			if (!character.thinksForItself && this._options.when?.({ by, character, verb: step.verb, step }) && this.hasRoom()) {
				this.giveMind(character);
			}
			if (character.thinksForItself) {
				this._named.set(id, this.director.time);
			}
		}
	}

	public override goalReached(mind:Mind<TEntity>, goal:PersonaGoal):void {
		const step = this._steps.get(mind.voice.id);
		if (step?.goal === goal) {
			step.end({ status: 'ok', verb: 'think_for_yourself' });
		}
	}

	public override afterMoves({ now }:FeatureTick):void {
		const own = this.director.characters().filter((character) => character.collective && character.thinksForItself);
		// Its reply to whoever named it may wait for a model slot: it stays for that.
		const thinking = (id:string):boolean => this.director.queue.isThinking(id) || internalsOf(this.director).thoughtDue(id, ThoughtReason.Rethink);
		const named = new Map(own.map((character) => [character.id, this._steps.has(character.id) ? now : this._named.get(character.id) ?? now]));
		this._named.clear();
		for (const character of own) {
			if (now - named.get(character.id)! >= this._options.quiet && !thinking(character.id)) {
				internalsOf(this.director).runners.takeOwnMind(character);
			}
			else {
				this._named.set(character.id, named.get(character.id)!);
			}
		}
	}

	/**
	 * `think_for_yourself`: its character thinks for itself, `about` its goal, its program set aside, until the step ends:
	 * its goal reached, or the step stopped (its `within`, its `until`, its program replaced). Then its mind goes, and
	 * its program goes on. Turned down for a commander, for one of no collective or in such a step already, and past `most`.
	 */
	private async think({ verb, runner: character, args, signal }:RunnerCall<TEntity, Character<TEntity>, { about?:string }>):Promise<ArcResult> {
		const refuse = (reason:string):ArcResult => ({ status: 'failed', verb, reason });
		if (!character.collective || character.collective.commander === character || this._steps.has(character.id)) {
			return refuse('only a unit not in think_for_yourself already');
		}
		if (!character.thinksForItself) {
			if (!this.hasRoom()) {
				return refuse('too many think for themselves now');
			}
			this.giveMind(character);
		}
		character.setAside();
		const persona = character.mind!.persona;
		const about = args.about?.trim();
		const goal = about ? persona.goals.find((g) => g.text === about) ?? { text: about, priority: GOAL_PRIORITY } : undefined;
		if (goal && !persona.goals.includes(goal)) {
			persona.goals.unshift(goal);
			persona.trimGoals();
		}
		const result = await new Promise<ArcResult>((end) => {
			this._steps.set(character.id, { goal, end });
			const stopped = ():void => end(goal ? refuse('its goal not reached') : { status: 'ok', verb });
			if (signal.aborted) {
				stopped();
			}
			signal.addEventListener('abort', stopped, { once: true });
		});
		this._steps.delete(character.id);
		persona.goals = persona.goals.filter((g) => g !== goal);
		this._named.delete(character.id);
		internalsOf(this.director).runners.takeOwnMind(character);
		character.takeUp();
		return result;
	}

	/** Whether one more may think for itself: under `most`. */
	private hasRoom():boolean {
		return this._options.most === undefined || this._named.size < this._options.most;
	}

	private giveMind(character:Character<TEntity>):void {
		internalsOf(this.director).runners.giveOwnMind(character, character.mindSettings ?? this._options.mind);
		this._named.set(character.id, this.director.time);
	}
}

/** The priority of the goal `think_for_yourself` gives: above any the game gives. */
const GOAL_PRIORITY = 100;

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/**
		 * {@link OwnMindFeature}: a character of a collective thinks for itself while a verb names it, as `when` says, or for
		 * its step `think_for_yourself`: `withOwnMind({ on: { say: 'to' }, when: ({ by }) => by.id === 'Player', quiet: 30, most: 6 })`.
		 */
		withOwnMind(options:OwnMindOptions<TEntity>):this;
		getOwnMind():OwnMindFeature<TEntity> | undefined;
	}
}
export function withOwnMind<TEntity>(this:ArcDirector<TEntity>, options:OwnMindOptions<TEntity>):ArcDirector<TEntity> {
	return this.configureFeature(OwnMindFeature<TEntity>, () => new OwnMindFeature<TEntity>(), (feature) => feature.configure(options));
}

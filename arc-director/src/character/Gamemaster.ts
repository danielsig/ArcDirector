import { showNamingText } from './text-with-ids.js';
import { stepDoing } from '../arc/stock-verbs.js';
import { idsInVal, unitsKernels } from '../collective/who.js';
import type { VerbRegistry } from '../arc/stock-verbs.js';
import { Mind, type MindJSON } from '../mind/mind.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import type { WatchKernels } from '../director/Feature.js';
import { AS_GAMEMASTER } from './gamemaster-verbs.js';
import { ArcRunner, type ArcRunnerJSON, type RunnerOptions } from './arc-runner.js';
import type { Character } from './Character.js';
import { textOf } from '../expr/eval.js';
import { FORGOTTEN } from '../memory/store.js';
import { getOrAdd } from '../utils/collections.js';

/** Most rows its table of commanded characters shows: more are reached through `recall` and `observe`. */
const COMMANDED_ROWS = 30;

/** What its prompt tells it of itself: without it, a small model has the gamemaster walk to a place and carry a thing. */
const BODILESS = 'You have no body: you cannot walk, carry or use things yourself; you build and direct the world.';

/**
 * A gamemaster mind's `precedence` unless its settings give one: above every other mind's default, so the characters it
 * brings into play never keep it from the model.
 */
export const GAMEMASTER_PRECEDENCE = 1;

/** A gamemaster's part of a save: its runner part and its mind. */
export interface GamemasterJSON extends ArcRunnerJSON {
	mind:MindJSON;
}

export interface GamemasterOptions<TEntity = unknown> extends RunnerOptions<TEntity> {
	/** The director it is in: its characters, which it commands. */
	director:ArcDirector<TEntity>;
	mind?:Mind<TEntity>;
	/** Whom of the characters it commands, beyond having a mind (`GamemasterSpec.canCommand`). */
	canCommand?:(character:Character<TEntity>)=>boolean;
	vantage?:string;
}

/**
 * Runs the game: writes its rules, instructs its minds and, with the host's parts, builds its world. It has no body: it
 * is seen by no one and walks nowhere, and what it says reaches whom it names. Its persona is the design bible, its
 * mind writes arcs as every mind does, and its laws are the game's own logic.
 */
export class Gamemaster<TEntity = unknown> extends ArcRunner<TEntity> {
	public readonly mind:Mind<TEntity>;
	/** Whom or what it looks from, by name (`GamemasterSpec.vantage`). */
	public vantage:string | undefined;
	private readonly _canCommand:(character:Character<TEntity>)=>boolean;
	private readonly _director:ArcDirector<TEntity>;
	/** What `remembers` found in the tick at `at`, by who and tags: each holder's memory is read once a tick, however many watches ask. */
	private _remembered = { at: NaN, answers: new Map<string, boolean>() };

	constructor(opts:GamemasterOptions<TEntity>) {
		super(opts);
		this.mind = opts.mind ?? new Mind<TEntity>();
		this.mind.settings.precedence ??= GAMEMASTER_PRECEDENCE;
		this.vantage = opts.vantage;
		this._canCommand = opts.canCommand ?? (() => true);
		this._director = opts.director;
	}

	/** It speaks for itself. */
	public get voice():ArcRunner<TEntity> {
		return this;
	}

	/** Its mind thinks for itself, and it answers to no one. */
	public get owner():ArcRunner<TEntity> {
		return this;
	}

	/** A gamemaster may give the same reply as last time: what was refused before can work once the world has changed. */
	public get mayRepeat():boolean {
		return true;
	}

	public get embodied():false {
		return false;
	}

	/** Any character its host lets it command that has a mind, or none but a feature says is its own (an extra it spawned): never the Player. */
	public override canCommand(character:Character<TEntity>):boolean {
		return (character.mind !== undefined || super.canCommand(character)) && this._canCommand(character);
	}

	public override getFollower(id:string):Character<TEntity> | undefined {
		const character = this._director.character(id);
		return character && this.canCommand(character) ? character : undefined;
	}

	/** Those it shares with a collective, as a gamemaster's ({@link AS_GAMEMASTER}). */
	public override activeVerbs():VerbRegistry {
		const verbs = super.activeVerbs();
		const shared = Object.entries(AS_GAMEMASTER).flatMap(([name, as]) => (verbs.has(name) ? [[name, as(verbs.get(name)!)]] : []));
		return shared.length > 0 ? verbs.plus(Object.fromEntries(shared)) : verbs;
	}

	/** Whom it may tag: those it commands, and those the host drives (the Player). A label gives no orders. */
	public canTag(character:Character<TEntity>):boolean {
		return this.canCommand(character) || !character.owner;
	}

	protected override canSetOthersIdentities():boolean {
		return true;
	}

	/**
	 * The characters it commands, as `units`; and what only it may read of anyone: `hasTrait(who, trait)`, one of their
	 * identity's traits, and `remembers(who, ...tags)`, a memory of theirs with all those tags that has not faded.
	 */
	public override watchKernels():WatchKernels | undefined {
		const characters = (who:Parameters<typeof idsInVal>[0]):Character<TEntity>[] => idsInVal(who).flatMap((id) => this._director.character(id) ?? []);
		const every = (who:Parameters<typeof idsInVal>[0] | undefined, holds:(character:Character<TEntity>)=>boolean):boolean => {
			const found = who === undefined ? [] : characters(who);
			return found.length > 0 && found.every(holds);
		};
		return {
			...unitsKernels(this.id, this.getFollowers()),
			functions: {
				hasTrait: ([who, trait]) => ({ kind: 'bool', value: every(who, (character) => !!trait && !!character.persona.identity.traits?.includes(textOf(trait))) }),
				remembers: ([who, ...tags]) => ({ kind: 'bool', value: every(who, (character) => this.remembers(character, tags.map(textOf))) }),
			},
		};
	}

	/** Whether `character` has a memory with all of `tags` that has not faded, asked once a tick. */
	private remembers(character:Character<TEntity>, tags:readonly string[]):boolean {
		const now = this._director.time;
		if (this._remembered.at !== now) {
			this._remembered = { at: now, answers: new Map() };
		}
		const { memory } = character.persona;
		return getOrAdd(this._remembered.answers, [character.id, ...tags].join('\n'), () => memory.all().some((row) => tags.every((tag) => row.tags.includes(tag)) && memory.recallChanceOf(row, now) >= FORGOTTEN));
	}

	/** The characters it commands, as its director lists them. */
	public override getFollowers():Character<TEntity>[] {
		return this._director.characters().filter((character) => this.canCommand(character));
	}

	/** Its block of the prompt, in place of a character's laws: the characters it commands (their kind and group), and its laws. */
	public promptSection(mind:Mind<TEntity>):string {
		const commanded = this.getFollowers();
		const rows = commanded.slice(0, COMMANDED_ROWS).map((character) => [
			mind.nameOf(character.id),
			[...character.tags, ...character.collective ? [`in ${mind.nameOf(character.collective.id) || character.collective.id}`] : []].join(', '),
			this.doing(character, mind),
			character.persona.goals[0]?.text ?? '',
			this.lastOf(character, mind),
		]);
		const table = rows.length === 0 ? '' : [
			mind.compact ? 'Characters under your command:' : 'Characters under your command (the Player is not one of them):',
			'| Who | Kind | Doing | Goal | Last result |',
			'|---|---|---|---|---|',
			...rows.map((cells) => `| ${cells.map((cell) => cell.replace(/\|/g, '/') || '—').join(' | ')} |`),
			...commanded.length > COMMANDED_ROWS ? [`(${commanded.length - COMMANDED_ROWS} more: recall or observe them)`] : [],
		].join('\n');
		return [BODILESS, table, mind.lawsSection()].filter(Boolean).join('\n');
	}

	/** What `character` is at, in its step's own words, else waiting or idle. */
	private doing(character:Character<TEntity>, mind:Mind<TEntity>):string {
		if (character.verb && character.lastStep) {
			return character.verb === 'wait' ? 'waiting' : stepDoing(character.lastStep, this.verbs, (id) => mind.nameOf(id) || id);
		}
		return character.busy ? 'waiting' : 'idle';
	}

	/** How its last step went: `sit ok`, `go_to failed: no path`. */
	private lastOf(character:Character<TEntity>, mind:Mind<TEntity>):string {
		const last = character.lastResult;
		if (!last?.verb || last.status === 'stopped') {
			return '';
		}
		return last.status === 'ok' ? `${last.verb} ok` : `${last.verb} failed${last.reason ? `: ${showNamingText(last.reason, (id) => mind.nameOf(id))}` : ''}`;
	}

	public override toJSON():GamemasterJSON {
		return { ...super.toJSON(), mind: this.mind.toJSON() };
	}
}

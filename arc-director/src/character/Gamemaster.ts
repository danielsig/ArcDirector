import { showNamingText } from './text-with-ids.js';
import { stepDoing } from '../arc/stock-verbs.js';
import { scalarVal } from '../expr/eval.js';
import { LIST_CAP, type ExprVal } from '../expr/expr-types.js';
import { asList, memberEntity } from '../collective/who.js';
import type { Scalar } from '../json.js';
import type { VerbRegistry } from '../arc/stock-verbs.js';
import { hand, internalsOf } from '../internals.js';
import { Mind, type MindJSON } from '../mind/mind.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import type { Gauge } from '../director/director-types.js';
import type { WatchKernels } from '../director/Feature.js';
import { AS_GAMEMASTER } from './gamemaster-verbs.js';
import { ArcRunner, type ArcRunnerJSON, type RunnerFields, type RunnerOptions } from './arc-runner.js';
import type { Character } from './Character.js';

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

/** What a gamemaster's constructor hands its director: the director's only way into its private fields. */
export interface GamemasterFields<TCtx> extends RunnerFields<TCtx> {
	/** A saved gamemaster's runner part. Its persona and mind are rebuilt by the director. */
	load(json:GamemasterJSON):void;
}

export interface GamemasterOptions<TCtx = unknown> extends RunnerOptions<TCtx> {
	/** The director it is in: its characters, which it commands. */
	director:ArcDirector<TCtx>;
	mind?:Mind<TCtx>;
	/** Whom of the characters it commands, beyond having a mind (`GamemasterSpec.canCommand`). */
	canCommand?:(character:Character<TCtx>)=>boolean;
	gauges?:Readonly<Record<string, Gauge>>;
	vantage?:string;
}

/**
 * Runs the game: writes its rules, instructs its minds and, with the host's parts, builds its world. It has no body: it
 * is seen by no one and walks nowhere, and what it says reaches whom it names. Its persona is the design bible, its
 * mind writes arcs as every mind does, and its laws are the game's own logic.
 */
export class Gamemaster<TCtx = unknown> extends ArcRunner<TCtx> {
	public readonly mind:Mind<TCtx>;
	/** What it keeps an eye on, by name: in its prompt, and readable in its watches. */
	public gauges:Readonly<Record<string, Gauge>>;
	/** Whom or what it looks from, by name (`GamemasterSpec.vantage`). */
	public vantage:string | undefined;
	private readonly _canCommand:(character:Character<TCtx>)=>boolean;
	private readonly _director:ArcDirector<TCtx>;

	constructor(opts:GamemasterOptions<TCtx>) {
		super(opts);
		this.mind = opts.mind ?? new Mind<TCtx>();
		this.mind.settings.precedence ??= GAMEMASTER_PRECEDENCE;
		this.gauges = opts.gauges ?? {};
		this.vantage = opts.vantage;
		this._canCommand = opts.canCommand ?? (() => true);
		this._director = opts.director;
		hand(this, { load: (json) => this.loadJSON(json) } satisfies Omit<GamemasterFields<TCtx>, keyof RunnerFields<TCtx>>);
	}

	/** It speaks for itself. */
	public get voice():ArcRunner<TCtx> {
		return this;
	}

	/** Its mind thinks for itself, and it answers to no one. */
	public get owner():ArcRunner<TCtx> {
		return this;
	}

	public get embodied():boolean {
		return false;
	}

	/** Any character its host lets it command that has a mind, or none but a feature says is its own (an extra it spawned): never the Player. */
	public override canCommand(character:Character<TCtx>):boolean {
		return (character.mind !== null || internalsOf(this._director).features.some((feature) => feature.canCommand(this, character))) && this._canCommand(character);
	}

	public override getFollower(id:string):Character<TCtx> | undefined {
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
	public canTag(character:Character<TCtx>):boolean {
		return this.canCommand(character) || !character.owner;
	}

	protected override canSetOthersIdentities():boolean {
		return true;
	}

	/** The characters it commands, as `units`, its gauges by name, each read as it is now, and what anyone carries. */
	public override watchKernels():WatchKernels | undefined {
		const read = Object.entries(this.gauges).flatMap(([name, gauge]):[string, ExprVal][] => {
			const value = readGauge(gauge);
			return value === undefined ? [] : [[name, scalarVal(value)]];
		});
		const commanded = this.commanded();
		return { canSeeCarried: true, bindings: { ...Object.fromEntries(read), units: asList(commanded.map((character) => memberEntity(character, this.id))) }, listCap: Math.max(LIST_CAP, commanded.length) };
	}

	private commanded():Character<TCtx>[] {
		return this._director.characters().filter((character) => this.canCommand(character));
	}

	/** Its block of the prompt, in place of a character's laws: the characters it commands, its gauges, and its laws. */
	public promptSection(mind:Mind<TCtx>):string {
		const commanded = this.commanded();
		const rows = commanded.slice(0, COMMANDED_ROWS).map((character) => [
			mind.nameOf(character.id),
			character.tags.join(', '),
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
		const gauges = Object.entries(this.gauges).flatMap(([name, gauge]) => {
			const value = readGauge(gauge);
			return value === undefined ? [] : [`${name} ${String(value)}`];
		});
		return [BODILESS, table, gauges.length > 0 ? `Gauges: ${gauges.join(', ')}.` : '', mind.lawsSection()].filter(Boolean).join('\n');
	}

	/** What `character` is at, in its step's own words, else waiting or idle. */
	private doing(character:Character<TCtx>, mind:Mind<TCtx>):string {
		if (character.verb && character.lastStep) {
			return character.verb === 'wait' ? 'waiting' : stepDoing(character.lastStep, this.verbs, (id) => mind.nameOf(id) || id);
		}
		return character.busy ? 'waiting' : 'idle';
	}

	/** How its last step went: `sit ok`, `go_to failed: no path`. */
	private lastOf(character:Character<TCtx>, mind:Mind<TCtx>):string {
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

/** What `gauge` reads now; none when it throws: a broken gauge leaves its line out, never the thought. */
function readGauge(gauge:Gauge):Scalar | undefined {
	try {
		return gauge();
	}
	catch {
		return undefined;
	}
}

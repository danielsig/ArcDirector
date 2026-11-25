import { showNamingText } from './text-with-ids.js';
import { stepDoing } from '../arc/stock-verbs.js';
import type { ExprVal } from '../expr/expr-types.js';
import { hand } from '../internals.js';
import { Mind, type MindJSON } from '../mind/mind.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import type { Gauge } from '../director/director-types.js';
import type { WatchKernels } from '../director/Feature.js';
import { ArcRunner, type ArcRunnerJSON, type RunnerFields, type RunnerOptions } from './arc-runner.js';
import type { Character } from './Character.js';

/** Most rows its cast table shows: a bigger cast is reached through `recall` and `observe`. */
const CAST_ROWS = 30;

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
	/** The director it is in: its cast, which it commands. */
	director:ArcDirector<TCtx>;
	mind?:Mind<TCtx>;
	/** Whom of the cast it commands, beyond having a mind (`GamemasterSpec.commands`). */
	commands?:(character:Character<TCtx>)=>boolean;
	gauges?:Readonly<Record<string, Gauge>>;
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
	private readonly _commands:(character:Character<TCtx>)=>boolean;
	private readonly _director:ArcDirector<TCtx>;

	constructor(opts:GamemasterOptions<TCtx>) {
		super(opts);
		this.mind = opts.mind ?? new Mind<TCtx>();
		this.gauges = opts.gauges ?? {};
		this._commands = opts.commands ?? (() => true);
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

	/** Any character of the cast with a mind its host lets it command: never the Player, nor one the host drives. */
	public override commands(character:Character<TCtx>):boolean {
		return character.mind !== null && this._commands(character);
	}

	public override follower(id:string):Character<TCtx> | undefined {
		const character = this._director.character(id);
		return character && this.commands(character) ? character : undefined;
	}

	protected override recastsOthers():boolean {
		return true;
	}

	/** Its gauges by name, each read as it is now. */
	public override watchKernels():WatchKernels | undefined {
		const read = Object.entries(this.gauges).flatMap(([name, gauge]):[string, ExprVal][] => {
			const value = readGauge(gauge);
			return value === undefined ? [] : [[name, typeof value === 'number' ? { kind: 'number', value } : typeof value === 'boolean' ? { kind: 'bool', value } : { kind: 'string', value }]];
		});
		return read.length > 0 ? { bindings: Object.fromEntries(read) } : undefined;
	}

	/** Its block of the prompt, in place of a character's laws: the cast it commands, its gauges, and its laws. */
	public promptSection(mind:Mind<TCtx>):string {
		const cast = this._director.characters().filter((character) => this.commands(character));
		const rows = cast.slice(0, CAST_ROWS).map((character) => [
			mind.nameOf(character.id),
			character.tags.join(', '),
			this.doing(character, mind),
			character.persona.goals[0]?.text ?? '',
			this.lastOf(character, mind),
		]);
		const table = rows.length === 0 ? '' : [
			mind.compact ? 'Cast:' : 'Cast (yours to command and tell; the Player is not):',
			'| Who | Kind | Doing | Goal | Last result |',
			'|---|---|---|---|---|',
			...rows.map((cells) => `| ${cells.map((cell) => cell.replace(/\|/g, '/') || '—').join(' | ')} |`),
			...cast.length > CAST_ROWS ? [`(${cast.length - CAST_ROWS} more: recall or observe them)`] : [],
		].join('\n');
		const gauges = Object.entries(this.gauges).flatMap(([name, gauge]) => {
			const value = readGauge(gauge);
			return value === undefined ? [] : [`${name} ${String(value)}`];
		});
		return [table, gauges.length > 0 ? `Gauges: ${gauges.join(', ')}.` : '', mind.lawsSection()].filter(Boolean).join('\n');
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

/** What `gauge` reads now; none when it throws: a broken gauge leaves its line out, never the think. */
function readGauge(gauge:Gauge):number | string | boolean | undefined {
	try {
		return gauge();
	}
	catch {
		return undefined;
	}
}

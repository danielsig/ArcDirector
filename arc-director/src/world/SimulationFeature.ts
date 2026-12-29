import { arcSteps, type Arc } from '../arc/arc-types.js';
import { partLabel, type Rejected } from '../arc/compile.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import type { RunnerCall } from '../director/director-types.js';
import { Feature, type HeldReply } from '../director/Feature.js';
import type { Step } from '../arc/arc-types.js';
import type { ExprVal } from '../expr/expr-types.js';
import { internalsOf } from '../internals.js';
import type { Mind } from '../mind/mind.js';
import { seedOf } from '../random.js';
import type { ArcRunner } from '../character/arc-runner.js';
import type { JudgeToolSpec } from '../judge/judge-types.js';
import { isRecord } from '../json.js';
import { defined, mapValues, range, sum } from '../utils/collections.js';

/** One kind of trial the game can stage: a neutral arena, a stall, never a copy of the live world. */
export interface SimTemplate {
	/** What it stages, as a report names it: `two knights fight on flat ground until one is down`. */
	help:string;
	/**
	 * What is read once a run ends, each a watch as the stage's runner `as` sees it (`{ as: 'Red', watch: 'me.hp > 0' }`):
	 * true counts 1, a number itself, anything else 0; summed over the runs. `runs` is taken: how many there were.
	 */
	measures:{ readonly [name:string]:{ as:string; watch:string } };
	/** Game seconds a run plays. */
	seconds:number;
}

/** A run on its stage: a director of its own, which the game set up as its own, on the same models. */
export interface SimStage<TEntity = unknown> {
	director:ArcDirector<TEntity>;
	/** Plays `seconds` of game time, its minds thinking as in play. */
	play(seconds:number):Promise<void>;
	/** What happened on it, in a line or two, once it has played: the log tells it beside the run's measures. */
	account?():string;
	/** Takes the stage down once its measures are read. */
	dispose?():void;
}

/** The game's part of a simulation: its templates, and a fresh stage for each run. */
export interface WorldSim<TEntity = unknown> {
	templates:{ readonly [template:string]:SimTemplate };
	/** A stage of `template` set up with `setup` (what the step's `on` gave), its chance drawn from `seed`. */
	stage(template:string, setup:unknown, seed:number):Promise<SimStage<TEntity>>;
}

/** The trial a step must pass before it runs. */
export interface SimCall {
	template:string;
	/** Runs to play, each on a fresh stage. Default 3. */
	runs?:number;
	/** What the stage is handed: who stands in it, carrying what the step would make. */
	setup?:unknown;
}

/** Measures summed over a trial's runs, by name, with how many runs there were. */
export interface SimMeasures {
	readonly runs:number;
	readonly [measure:string]:number;
}

export interface SimulationOptions<TEntity = unknown> {
	/** The game's stages. */
	world?:WorldSim<TEntity>;
	/**
	 * By verb: handed what a step would make (`Verbs.add`'s `makes`, else its args), the trial it must pass, or none. A step that would make nothing (refused) is not tried.
	 * `{ forge: (sword:Sword) => ({ template: 'arena', runs: 5, setup: { red: { carrying: sword } } }) }`.
	 */
	on?:{ readonly [verb:string]:(made:never, call:RunnerCall<TEntity>)=>SimCall | undefined };
	/** By template: whether its measures pass. `{ arena: ({ red_wins, runs }) => red_wins >= 2 && red_wins <= runs - 1 }`. */
	passes?:{ readonly [template:string]:(measures:SimMeasures)=>boolean };
}

/** Runs a trial plays unless its call says. */
const RUNS = 3;

/**
 * Simulation (`withSimulation`): a step of a verb in `on` is tried before it runs, in a template the game stages (a
 * neutral arena, never the live world), a few runs on fresh stages, each in a director of its own. Its measures are
 * summed over the runs and its template's `passes` decides: a part whose trial fails never starts, its report the
 * reason; one that passes leaves its report for the reviews after (a Guard reads it). Only the steps of replies are
 * tried, and a trial asked again as it was asked before (its template, runs and setup) is not played again: its measures
 * stand. A judge may play them itself, as a tool ({@link judgeTool}).
 */
export class SimulationFeature<TEntity = unknown> extends Feature<TEntity> {
	/** Before the judges, which read its reports. */
	public override readonly order = 90;
	private _options:SimulationOptions<TEntity> = {};
	/** The measures of each trial played, by what it was asked, since it was last configured or a save loaded. */
	private readonly _played = new Map<string, SimMeasures>();

	public configure(options:SimulationOptions<TEntity>):this {
		this._options = { ...this._options, ...defined(options) };
		this._played.clear();
		return this;
	}

	/** A save loads: the world its trials were asked from is another, so each is played anew. */
	public override load():void {
		this._played.clear();
	}

	public override isReviewed(mind:Mind<TEntity>, step:Step):boolean {
		return this._options.world !== undefined && this._options.on?.[step.verb] !== undefined;
	}

	public override async review(reply:HeldReply<TEntity>):Promise<readonly Rejected[]> {
		const rejected:Rejected[] = [];
		for (const part of reply.parts) {
			const failed = await this.trialOf(reply, part);
			if (failed) {
				rejected.push({ steps: part, reason: failed });
			}
		}
		return rejected;
	}

	/** Why `part` fails its trials, or nothing; a report of each it passes goes to `reply`'s notes. */
	private async trialOf(reply:HeldReply<TEntity>, part:Arc):Promise<string | undefined> {
		for (const step of arcSteps(part)) {
			const trial = await this.trial(reply.mind.voice, step, reply.signal);
			if (trial && !trial.passed) {
				return `it failed its trial: ${trial.report}`;
			}
			if (trial) {
				reply.notes.push(trial.report);
			}
		}
		return undefined;
	}

	/** `step`'s trial as `runner` would run it, played: its report, and whether it passed. None where `on` sets no trial. */
	private async trial(runner:ArcRunner<TEntity>, step:Step, signal = new AbortController().signal):Promise<{ report:string; passed:boolean } | undefined> {
		const on = this._options.on?.[step.verb];
		const call = on && this._options.world && internalsOf(this.director).dispatcher.call(runner, step, this.director.bodyOf(runner.id), signal);
		if (!call || 'status' in call) {
			return undefined;
		}
		// A step that would be refused makes nothing to try.
		const made = this.director.verbs.madeBy(call);
		const asked = made === undefined ? undefined : on(made as never, call);
		if (!asked || signal.aborted) {
			return undefined;
		}
		const measures = await this.play(asked, signal);
		if (!measures) {
			return undefined;
		}
		const report = `${partLabel({ steps: [step], reason: '' })} tried in ${asked.template} (${this.template(asked.template).help}), ${measures.runs} runs: ${Object.entries(measures).filter(([name]) => name !== 'runs').map(([name, n]) => `${name} ${n}`).join(', ')}`;
		return { report, passed: this._options.passes?.[asked.template]?.(measures) ?? true };
	}

	/**
	 * A tool for a judge (`addGuard({ id: 'Smith', ownTools: { simulate: director.getSimulation()!.judgeTool() } })`): plays the
	 * trials of a part of the case it judges, by number, as its runner would run it, and answers how each went.
	 */
	public judgeTool():JudgeToolSpec<TEntity> {
		return {
			description: 'Plays a part in the trial stages of the game and says how it went.',
			parameters: { type: 'object', additionalProperties: false, required: ['part'], properties: { part: { type: 'number' } } },
			handler: async (body, args, mind, chat, ask) => {
				const part = ask.parts?.[Number(isRecord(args) ? args.part : undefined) - 1];
				if (!part) {
					return { error: 'no such part' };
				}
				const reports:string[] = [];
				for (const step of arcSteps(part)) {
					const trial = await this.trial(ask.runner, step);
					if (trial) {
						reports.push(`${trial.passed ? 'passed' : 'failed'}: ${trial.report}`);
					}
				}
				return reports.length > 0 ? reports.join('\n') : 'nothing in it has a trial';
			},
		};
	}

	/**
	 * `asked`'s runs, one fresh stage each, and its measures summed over them. Each run is logged, its measures and what
	 * the stage tells of it ({@link SimStage.account}), and so is all its own director logs, under `Simulation`. None
	 * once `signal` aborts: no run starts after.
	 */
	private async play(asked:SimCall, signal:AbortSignal):Promise<SimMeasures | undefined> {
		const key = JSON.stringify([asked.template, asked.runs ?? RUNS, asked.setup]);
		const known = this._played.get(key);
		if (known) {
			return known;
		}
		const measures = await this.playAll(asked, signal);
		if (measures) {
			this._played.set(key, measures);
		}
		return measures;
	}

	/** `asked`'s runs played, as {@link play} tells. */
	private async playAll(asked:SimCall, signal:AbortSignal):Promise<SimMeasures | undefined> {
		const template = this.template(asked.template);
		const runs = asked.runs ?? RUNS;
		const read:{ [measure:string]:number }[] = [];
		for (const run of range(runs)) {
			if (signal.aborted) {
				return undefined;
			}
			const stage = await this._options.world!.stage(asked.template, asked.setup, seedOf(`${asked.template} ${run}`, Math.round(this.director.time * 1000)));
			const name = `Simulation ${asked.template} ${run + 1}/${runs}`;
			stage.director.onLog((entry) => this.director.log({ ...entry, name: `${name} · ${entry.name}` }));
			try {
				await stage.play(template.seconds);
				const measures = mapValues(template.measures, ({ as, watch }) => counted(stage.director.evaluate(as, watch).value));
				read.push(measures);
				const account = stage.account?.();
				this.director.log({ name, message: `${Object.entries(measures).map(([measure, n]) => `${measure} ${n}`).join(', ')}${account ? `: ${account}` : ''}` });
			}
			finally {
				stage.dispose?.();
			}
		}
		return { runs, ...mapValues(template.measures, (measure, name) => sum(read.map((measures) => measures[name]))) };
	}

	private template(name:string):SimTemplate {
		const template = this._options.world?.templates[name];
		if (!template) {
			throw new Error(`a trial in ${name}: no such template`);
		}
		return template;
	}
}

/** A measure's value as a count: true 1, a number itself, anything else 0. */
function counted(value:ExprVal):number {
	return value.kind === 'number' ? value.value : value.kind === 'bool' && value.value ? 1 : 0;
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/**
		 * {@link SimulationFeature}: each step of a verb in `on` is tried in the game's stages before it runs, and runs only
		 * if its template `passes`. A second call reconfigures it.
		 */
		withSimulation(options:SimulationOptions<TEntity>):this;
		getSimulation():SimulationFeature<TEntity> | undefined;
	}
}
export function withSimulation<TEntity>(this:ArcDirector<TEntity>, options:SimulationOptions<TEntity>):ArcDirector<TEntity> {
	return this.configureFeature(SimulationFeature<TEntity>, () => new SimulationFeature<TEntity>(), (simulation) => simulation.configure(options));
}

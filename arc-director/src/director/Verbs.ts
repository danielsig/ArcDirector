import { goTo } from './calls.js';
import type { Step } from '../arc/arc-types.js';
import { fillHoles, STOCK_VERB_DEFS, VerbRegistry, type VerbArgMap, type VerbDef } from '../arc/stock-verbs.js';
import type { ArcRunner } from '../character/arc-runner.js';
import { Character } from '../character/Character.js';
import { STOCK_COLLECTIVE_VERB_DEFS } from '../collective/collective-verbs.js';
import type { Duration, RunnerCall, RunnerClass, StockVerbArgs, StockVerbName, VerbAlias, VerbArgs, VerbGate, VerbHandler } from './director-types.js';
import type { Outcome } from '../world/world-types.js';

/**
 * A director's verbs: the registry every character and collective parses and runs with, and what runs each verb, the
 * host's handler or an alias's arc, with the gate every host verb passes. `withVerbs((v) => v.addStock().add(…))`.
 */
export class Verbs<TEntity = unknown> extends VerbRegistry {
	private readonly _handlers = new Map<string, VerbHandler<TEntity>>();
	private readonly _aliases = new Map<string, VerbAlias>();
	/** What a step of each verb that makes something would make, by its call (`makes`). */
	private readonly _makes = new Map<string, (call:RunnerCall<TEntity>)=>unknown>();
	/** The class each handler was written for, where it is not any runner (`runner`). */
	private readonly _runners = new Map<string, RunnerClass<ArcRunner<TEntity>>>();
	private _gate:VerbGate<TEntity> | undefined;
	/** How long each verb's steps take where the game works it out per step ({@link duration}). */
	private readonly _durations = new Map<string, (call:RunnerCall<TEntity>)=>number | Promise<Outcome | void>>();

	/** `changed` hears every change but a `redefine`: its director keeps what other settings say about verbs in step. */
	constructor(private readonly _changed:()=>void) {
		super();
	}

	/**
	 * Verb `name` with its schema and, optionally, the host's handler, its `args` typed from `args`. A verb here already
	 * keeps its schema (a stock verb takes only a handler, typed from its stock args, and written for characters); its
	 * handler is bound or replaced, and its `seen` and `impact` change when given. `runner`: the class its handler is
	 * written for, which only runners of runs it: `Character` for one that moves the body (`goTo(call, …)`), a game's own
	 * `Robot`; omitted, any runner, a gamemaster or a collective with no commander too (an incident, a faction's
	 * `research`). Which runners have it at all is their kits'. `makes`: what a step of it would make, from its call, for its
	 * constraint to rule on before it starts (`withVerbConstraints`); a handler given without it leaves its constraint the args.
	 */
	public override add<TVerb extends StockVerbName>(name:TVerb, verb:{ help?:string; reply?:boolean; seen?:string; impact?:number; handler:VerbHandler<TEntity, Character<TEntity>, VerbArgs<StockVerbArgs<TVerb>>>; makes?:(call:RunnerCall<TEntity, Character<TEntity>, VerbArgs<StockVerbArgs<TVerb>>>)=>unknown }):this;
	public override add<const TArgMap extends VerbArgMap = Record<never, never>, TRunner extends ArcRunner<TEntity> = ArcRunner<TEntity>>(name:string, verb?:Omit<VerbDef, 'args'> & { runner?:RunnerClass<TRunner>; args?:TArgMap; handler?:VerbHandler<TEntity, NoInfer<TRunner>, VerbArgs<TArgMap>>; makes?:(call:RunnerCall<TEntity, NoInfer<TRunner>, VerbArgs<TArgMap>>)=>unknown }):this;
	public override add(name:string, { runner, handler, makes, ...def }:VerbDef & { runner?:RunnerClass<ArcRunner<TEntity>>; handler?:VerbHandler<TEntity, never, never>; makes?:(call:never)=>unknown } = {}):this {
		if (handler) {
			// The schema is checked before dispatch, so the args match what this handler was typed with.
			this._handlers.set(name, handler as VerbHandler<TEntity>);
			const by = runner ?? (Object.hasOwn(STOCK_VERB_DEFS, name) || Object.hasOwn(STOCK_COLLECTIVE_VERB_DEFS, name) ? Character : undefined);
			if (by) {
				this._runners.set(name, by);
			}
			else {
				this._runners.delete(name);
			}
		}
		if (makes) {
			this._makes.set(name, makes as (call:RunnerCall<TEntity>)=>unknown);
		}
		else if (handler) {
			this._makes.delete(name);
		}
		return super.add(name, def);
	}

	/**
	 * An alias: a verb that runs `arc`, its `{arg}` holes filled from its args (or `arc` made from them). Usable wherever
	 * a verb is. As a law's whole arc it brings `watch`, `who` and `rearm` when the law gives none:
	 * `law(name=archers, arc=keep_distance(keep=4), who=units.filter("Archer"))`.
	 */
	public addAlias(name:string, { arc, watch, who, rearm, ...def }:Pick<VerbDef, 'args' | 'help' | 'seen'> & VerbAlias):this {
		this._aliases.set(name, { arc, watch, who, rearm });
		return super.add(name, def);
	}

	/** Drop verbs, with their handlers and aliases. */
	public override remove(...names:string[]):this {
		for (const name of names) {
			this._handlers.delete(name);
			this._aliases.delete(name);
			this._runners.delete(name);
			this._makes.delete(name);
			this._durations.delete(name);
		}
		return super.remove(...names);
	}

	/** Runs before every host verb. Return a result to refuse the step (a fallen character, a cutscene); `undefined` lets it run. */
	public withGate(gate:VerbGate<TEntity>):this {
		this._gate = gate;
		return this;
	}

	/**
	 * How long a step of `name` takes once in reach, before its effect: game seconds, as its def's `duration`, or worked
	 * out per step (`(call) => call.args.item === 'Axe' ? chop(call.signal) : 1`), a promise ending when the game is done.
	 */
	public duration(name:string, duration:Duration<TEntity>):this {
		if (typeof duration !== 'number') {
			this._durations.set(name, duration);
			return this;
		}
		this._durations.delete(name);
		return this.redefine(name, { ...this.get(name), duration });
	}

	/** How long a step of `name` takes once in reach ({@link duration}); none for a verb that takes no time of its own. */
	public getDuration(name:string):Duration<TEntity> | undefined {
		return this._durations.get(name) ?? this.get(name)?.duration;
	}

	/** What every host verb passes first, if anything. */
	public get gate():VerbGate<TEntity> | undefined {
		return this._gate;
	}

	/** The host's handler for `name`, if it gave one. */
	public getHandler(name:string):VerbHandler<TEntity> | undefined {
		return this._handlers.get(name);
	}

	/** Whether `runner` is of the class `name`'s handler is written for (`runner`): any runner, where none was given. */
	public canBeRunBy(name:string, runner:ArcRunner<TEntity>):boolean {
		const by = this._runners.get(name);
		return !by || Object.prototype.isPrototypeOf.call(by.prototype, runner);
	}

	/** Whether `name`'s handler is written for runners of class `runner`: for any runner, for `runner`, or for a class it extends. */
	public isFor(name:string, runner:RunnerClass<ArcRunner<TEntity>>):boolean {
		const by = this._runners.get(name);
		return !by || by === runner || Object.prototype.isPrototypeOf.call(by.prototype, runner.prototype);
	}

	/** What `call` would make, as its verb's `makes` says; its args where the verb gave none. */
	public madeBy(call:RunnerCall<TEntity>):unknown {
		const makes = this._makes.get(call.verb);
		return makes ? makes(call) : call.args;
	}

	/** `name`'s alias, if it is one. */
	public getAlias(name:string):VerbAlias | undefined {
		return this._aliases.get(name);
	}

	/** `step`'s alias `part` with its `{arg}` holes filled; none when `step` is no alias or its alias has none. */
	public aliasPart(step:Step, part:'arc' | 'watch' | 'who'):string | undefined {
		const src = this._aliases.get(step.verb)?.[part];
		return typeof src === 'function' ? src(step.args) : src === undefined ? undefined : fillHoles(src, step.args);
	}

	protected override changed():void {
		this._changed();
	}
}

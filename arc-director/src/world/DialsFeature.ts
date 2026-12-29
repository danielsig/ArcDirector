import { Channel } from '../arc/Channel.js';
import type { ArcResult } from '../arc/arc-types.js';
import { BOUND_NAMES } from '../arc/validate.js';
import type { ArcRunner } from '../character/arc-runner.js';
import { TUNE_VERB, type Kit } from '../character/character-types.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import { worksByHand } from '../director/calls.js';
import type { RunnerCall } from '../director/director-types.js';
import { Feature, type PromptPart, type WatchKernels } from '../director/Feature.js';
import type { Registry } from '../director/Registry.js';
import { scalarVal } from '../expr/eval.js';
import type { ExprVal } from '../expr/expr-types.js';
import { isRecord, type JsonValue, type Scalar } from '../json.js';
import type { Mind } from '../mind/mind.js';
import { rethinkDial, type RethinkDial, type RethinkPace } from './rethink-dial.js';
import { parseValue, valueTakes, type ValueSpec } from './value-spec.js';
import { screenOnly } from './ThingValues.js';
import type { Made } from './worldbuilding-types.js';

/**
 * A value the game is balanced by, as it is now: a number in a range, one of its named options (`weather`: `clear`,
 * `storm`), `true` or `false` (a dial whose value is a boolean), or a type of the game's own, read with its `parse`.
 * `by` is the id of the runner whose mind thinks for the one that reads or tunes it: a collective's for its commander and
 * units, so a collective's dial has one value, its own. A dial of the whole game (`wolf_hp`) ignores it, and a mind's own
 * (`stance`) keeps one value per `by`. One with no `set` is a gauge: read, never tuned (`tension`). Its row shows its
 * value as `show` words it, else as it is.
 */
export interface Dial<T = Scalar> extends ValueSpec<T> {
	get(by:string):T;
	/** Set for all, each one's own value ({@link setFor}) going; a mind's own dial, for `by`. None: read only. */
	set?(value:T, by:string):Made;
	/**
	 * Set for the one `target` names alone (`tune(…, for=Bram)`), an id: a commander's unit, a gamemaster's target.
	 * Without it, the dial is one for all and `for` is refused.
	 */
	setFor?(target:string, value:T, by:string):Made;
	/** The values of their own that {@link setFor} gave, by id: the dial's row lists them when they are few. */
	getEach?():{ readonly [target:string]:T };
	/** A line the dials' section ends with while a mind's kit lists the dial: what a model is to keep in mind beyond its row. */
	hint?:string;
}

/** `DialsFeature`'s part of a save: the `rethink` pace set for all. */
export interface DialsJSON {
	rethink:RethinkPace;
}

/** Most values of their own a dial's row lists by name; past it, it counts them. */
const FEW_OWN = 5;

/**
 * The dials (`withDials`): values the game is balanced by, each a mind sets with `tune(dial, to, for?)` where its kit
 * lists that dial (`Kit.dials`), and reads in a section of rows of their own, each with its value now, and by name in
 * its watches (`if (wolf_hp > 50)`), where no other feature's binding nor watch may share its name. On a director with
 * it, the library's `rethink` ({@link rethinkDial}) is one of them unless the game gives one of that name. Every feature
 * hears each setting and how to take it back ({@link Feature.changeMade}): world-building journals a builder's. A save
 * keeps the `rethink` it gives as set for all.
 */
export class DialsFeature<TEntity = unknown> extends Feature<TEntity> {
	public override readonly saveKey = 'dials';
	/** The library's `rethink`, while no dial of the game's has its name. */
	private _rethink:RethinkDial | undefined;

	public override install():void {
		const dials = this.director.dials;
		if (!dials.has('rethink')) {
			this._rethink = rethinkDial(this.director);
			dials.add('rethink', this._rethink);
		}
		this.director.withVerbs((v) => v.add(TUNE_VERB, {
			args: { dial: 'string', to: 'scalar', for: 'id?', on: 'id?' },
			help: 'sets a dial within its range, to one of its options, or true or false: tune(dial_a, to=true); for= sets it for one alone, where its row says so: tune(rethink, to=30s, for=PersonA); on= sets a thing\'s slider: tune(heat, on=ThingA, to=7)',
			channels: Channel.None,
			handler: (call) => this.run(call),
		}));
	}

	/** The `rethink` pace set for all, when one was. */
	public override toJSON():DialsJSON | undefined {
		const rethink = this._rethink?.toJSON();
		return rethink === undefined ? undefined : { rethink };
	}

	/** The `rethink` pace for all a save held, or the game's own back. */
	public override load(json:JsonValue | undefined):void {
		const rethink = isRecord(json) ? json.rethink : undefined;
		this._rethink?.load(typeof rethink === 'number' || rethink === 'default' ? rethink : undefined);
	}

	/**
	 * Dial `name` set to `to` as it reads it (its own `parse`, or {@link parseValue}), for all or for `target` alone, by
	 * the runner `by`; else refused with what it takes.
	 */
	private tune(name:string, to:string, by:string, target?:string):Made {
		const dial = this.director.dials.get(name) as Dial | undefined;
		if (!dial) {
			return { ok: false, reason: `no dial ${name}` };
		}
		if (!dial.set) {
			return { ok: false, reason: `${name} is read only` };
		}
		if (target !== undefined && !dial.setFor) {
			return { ok: false, reason: `${name} is one for all: leave for= out` };
		}
		const value = dial.parse ? dial.parse(to) : parseValue(dial, to, dial.get(by));
		if (value === undefined) {
			return { ok: false, reason: `${name} takes ${valueTakes(dial, dial.get(by))}` };
		}
		return target === undefined ? dial.set(value, by) : dial.setFor!(target, value, by);
	}

	/**
	 * The rows of the dials `mind`'s kit lists, under their header, each as its owner reads it now: a row each, as
	 * `spawn`'s kinds, else a model learns a dial's name only from a refusal; then each listed dial's `hint`.
	 */
	public override promptPart(mind:Mind<TEntity>):PromptPart | undefined {
		const dials = this.dialsOf(mind.owner.refreshKit()).map((name) => [name, this.director.dials.get(name) as Dial] as const);
		const rows = dials.flatMap(([name, dial]) => dialRow(name, dial, mind.owner.id, (id) => mind.nameOf(id) || id) ?? []);
		const hints = dials.flatMap(([, dial]) => dial.hint ?? []);
		return rows.length > 0 ? { section: ['Dials you can tune (now, and what each takes; watches read them by name):', ...rows, ...hints].join('\n') } : undefined;
	}

	/** Each dial its owner's kit lists, as that owner reads it now, by its name: a collective's units read the collective's. */
	public override watchKernels(runner:ArcRunner<TEntity>):WatchKernels | undefined {
		const owner = ownerOf(runner);
		const read = this.dialsOf(owner.refreshKit()).flatMap((name):[string, ExprVal][] => {
			const dial = this.director.dials.get(name) as Dial;
			const value = readDial(dial, owner.id);
			return value === undefined ? [] : [[name, scalarVal(isScalar(value) ? value : showDial(dial, value))]];
		});
		return read.length > 0 ? { bindings: Object.fromEntries(read) } : undefined;
	}

	/** A dial's name, so a reply that reads one is not turned down for naming something unknown. */
	public override isKnown(name:string):boolean {
		return this.director.dials.has(name);
	}

	/** The registered dials `kit` lists, in its order. */
	private dialsOf(kit:Kit):string[] {
		return (kit.dials ?? []).filter((name) => this.director.dials.has(name));
	}

	/**
	 * `call`'s `tune`, of a dial its owner's kit lists, or for a granted step any dial: once set, every feature hears of it,
	 * with what takes it back. With `on`, a value of that thing's instead ({@link tuneOn}).
	 */
	private run(call:RunnerCall<TEntity, ArcRunner<TEntity>, { dial:string; to:number | boolean | string; for?:string; on?:string }>):ArcResult {
		const { dial, for: target, on } = call.args;
		const to = String(call.args.to);
		if (on) {
			return this.tuneOn(call, on);
		}
		const owner = ownerOf(call.runner);
		// A granted step (a thing's block) was held to its writer as that was written: any dial there is.
		const listed = call.isGranted ? Object.keys(this.director.dials.all) : this.dialsOf(owner.refreshKit());
		const valueOn = listed.includes(dial) ? [] : this.director.values.getThingsWith(dial);
		if (valueOn.length > 0) {
			return { status: 'failed', verb: call.verb, reason: ownRefusal(call, valueOn[0]!, dial, call.args.to) };
		}
		if (!listed.includes(dial)) {
			return { status: 'failed', verb: call.verb, reason: `no dial ${dial}${listed.length > 0 ? `: ${listed.join(', ')}` : ''}` };
		}
		return this.reportChange(call, () => this.tune(dial, to, owner.id, target || undefined), { act: `set ${dial} to ${to}${target ? ` for ${target}` : ''}`, sets: [dial, owner.id, target].filter(Boolean).join(' ') });
	}

	/**
	 * `call`'s `tune(dial, on=Thing, to)`: the value of that name on that thing set from anywhere (`ThingValues`), by a
	 * runner with no body or a granted step; a character's own step is told to work the thing, and one naming a dial
	 * (`rethink`) to leave `on` out. Once set, every feature hears
	 * of it, with what takes it back: world-building journals a builder's.
	 */
	private tuneOn(call:RunnerCall<TEntity, ArcRunner<TEntity>, { dial:string; to:number | boolean | string; on?:string }>, on:string):ArcResult {
		const { verb, runner, args: { dial, to } } = call;
		const values = this.director.values;
		const fail = (reason:ArcResult['reason']):ArcResult => ({ status: 'failed', verb, reason });
		if (values.getSpec(on, dial) === undefined) {
			if (this.director.dials.has(dial)) {
				return fail(`${dial} is a dial of the world, no thing's: leave on= out`);
			}
			const names = values.getSettableNames(on);
			return fail(values.get(on, dial) !== undefined ? `${dial} is read only` : (name) => `${name(on)} has no ${dial}${names.length > 0 ? `: ${names.join(', ')}` : ''}`);
		}
		if (worksByHand(call)) {
			// Values no thing in the world holds are a screen panel's: no one walks over to work them.
			return fail(this.director.world && this.director.world.find(on) === undefined ? screenOnly(on) : ownRefusal(call, on, dial, to));
		}
		const value = values.read(on, dial, to, runner.id);
		if (value === undefined) {
			return fail(`${dial} takes ${values.getTakes(on, dial)}`);
		}
		return this.reportChange(call, () => values.set(on, dial, value, runner.id), { act: `set ${on}'s ${dial} to ${String(to)}`, sets: `${on} ${dial}` });
	}
}

/**
 * Why `call` may not set `thing`'s value `name` so, with the way it may: a character's own step works the thing, any
 * other runner tunes it on the thing (`heat is Forge's own: operate(Forge, heat, to=7)`).
 */
function ownRefusal<TEntity>(call:RunnerCall<TEntity>, thing:string, name:string, to:number | boolean | string):ArcResult['reason'] {
	const shown = typeof to === 'string' && !/^\w+$/.test(to) ? JSON.stringify(to) : String(to);
	return (named) => `${name} is ${named(thing)}'s own: ${worksByHand(call) ? `operate(${named(thing)}, ${name}, to=${shown})` : `${TUNE_VERB}(${name}, on=${named(thing)}, to=${shown})`}`;
}


/**
 * What a dial's row says as `by` reads it, each one's own value too while they are few, by `nameOf`:
 * `- wolf_hp: 40, takes 10 to 80; how hard wolves are to kill`, `…; for= one alone (Bram never)`, `- tension: 3, read
 * only`. None when it cannot be read now: a broken dial leaves its row out, never the thought.
 */
function dialRow(name:string, dial:Dial, by:string, nameOf:(id:string)=>string):string | undefined {
	const now = readDial(dial, by);
	if (now === undefined) {
		return undefined;
	}
	const each = Object.entries(dial.getEach?.() ?? {});
	const own = each.length === 0 ? '' : each.length > FEW_OWN ? ` (${each.length} have their own)` : ` (${each.map(([id, value]) => `${nameOf(id)} ${showDial(dial, value)}`).join(', ')})`;
	const takes = dial.set ? `takes ${valueTakes(dial, now)}` : 'read only';
	return `- ${name}: ${showDial(dial, now)}, ${takes}${dial.help ? `; ${dial.help}` : ''}${dial.setFor ? `; for= one alone${own}` : ''}`;
}

/** `value` as a model reads it in `dial`'s row. */
function showDial(dial:Dial, value:Scalar):string {
	return dial.show?.(value) ?? String(value);
}

/** What `dial` reads for `by` now; none when it throws. */
function readDial(dial:Dial, by:string):Scalar | undefined {
	try {
		return dial.get(by);
	}
	catch {
		return undefined;
	}
}

function isScalar(value:unknown):value is Scalar {
	return typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean';
}

/** The runner whose mind thinks for `runner`, whose kit lists the dials it tunes and reads, and whose id is their `by`. */
function ownerOf<TEntity>(runner:ArcRunner<TEntity>):ArcRunner<TEntity> {
	return runner.owner ?? runner;
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/**
		 * {@link DialsFeature}: the game's dials by name, in `dials`, beside the library's `rethink`, which one of that
		 * name replaces: `withDials((d) => d.add('wolf_hp', { min: 10, max: 80, get, set }))`, a gauge with no `set`.
		 * `withDials()` gives the library's alone. Throws for a name every watch reads already (`me`, `units`, `events`).
		 */
		withDials(configure?:(dials:Registry<Dial<unknown>>)=>void):this;
		getDials():DialsFeature<TEntity> | undefined;
	}
}
export function withDials<TEntity>(this:ArcDirector<TEntity>, configure?:(dials:Registry<Dial<unknown>>)=>void):ArcDirector<TEntity> {
	const { dials } = this.configureFeature(DialsFeature<TEntity>, () => new DialsFeature<TEntity>());
	configure?.(dials);
	const taken = Object.keys(dials.all).find((name) => BOUND_NAMES.has(name));
	if (taken) {
		throw new Error(`ArcDirector: no dial may be called '${taken}', a name every watch reads`);
	}
	return this;
}

import { Channel } from '../arc/Channel.js';
import { isArc, type Arc, type ArcResult } from '../arc/arc-types.js';
import type { VerbDef } from '../arc/stock-verbs.js';
import { Gamemaster } from '../character/Gamemaster.js';
import type { ArcRunner } from '../character/arc-runner.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import { goTo, isByCharacter } from '../director/calls.js';
import type { RunnerCall } from '../director/director-types.js';
import { Feature, type PromptPart } from '../director/Feature.js';
import { TUNE_VERB } from '../character/character-types.js';
import type { Mind } from '../mind/mind.js';
import { showArc } from '../mind/prompt.js';
import { internalsOf } from '../internals.js';
import { isRecord, type JsonValue } from '../json.js';
import type { SeenObject } from '../perception/perception-types.js';
import { clamp, round } from '../utils/numbers.js';
import type { Made } from './worldbuilding-types.js';

/** One row of a thing's controls: a slider over a range, a button that runs its block as the presser's step, or a line of text. */
export type ControlRow =
	| { kind:'slider'; name:string; min:number; max:number; start?:number }
	| { kind:'button'; name:string; arc:Arc }
	| { kind:'label'; text:string };

/** What `onOperated` hears: `who` set a slider of `thing` to `value`, or pressed one of its buttons. */
export interface Operated {
	who:string;
	thing:string;
	control:string;
	value?:number;
}

/** The control verbs (`withControls`): putting controls on a thing and taking them off, the rows of its block, and using them. */
export const CONTROL_VERB_DEFS = {
	add_control: {
		args: { thing: 'id', arc: 'arc' },
		help: 'puts controls on a thing, used by whoever is in it or beside it, its rows in its block: add_control(ThingA) { slider(heat, min=0, max=10) ; button(Stoke) { say("The fire roars.") } }; again on the same thing replaces them',
		channels: Channel.None,
		impact: 0,
	},
	remove_control: { args: { thing: 'id' }, help: 'takes a thing\'s controls off', channels: Channel.None, impact: 0 },
	slider: { args: { name: 'string', min: 'number', max: 'number', start: 'number?' }, help: 'in add_control: a value from min to max, read as ThingA.name', channels: Channel.None },
	button: { args: { name: 'string', arc: 'arc' }, help: 'in add_control: runs its block as the step of whoever presses it', channels: Channel.None },
	label: { args: { text: 'text' }, help: 'in add_control: a line of text on it', channels: Channel.None },
	operate: {
		args: { thing: 'id', control: 'string', to: 'number?' },
		help: 'uses a thing\'s controls, from in it or beside it: operate(ThingA, heat, to=7) sets a slider, operate(ThingA, Stoke) presses a button',
		impact: 0.2,
		seen: 'working {thing}',
	},
} as const satisfies { [verb:string]:VerbDef };

/** The rows `add_control`'s block holds. */
const ROW_VERBS:readonly string[] = ['slider', 'button', 'label'];

/** A slider's values are kept to this many decimals. */
const DECIMALS = 3;

/** What a save keeps: each thing's slider values, by thing and slider. */
interface ControlsJSON {
	values:{ [thing:string]:{ [slider:string]:number } };
}

/**
 * Controls on things (`withControls`): a slider, button or label row a game puts on a thing (`addControls`), or a
 * gamemaster with `add_control`, journaled through world-building as its other changes are. Whoever is in the thing
 * (held by it) or beside it uses them with `operate`, a gamemaster from anywhere: a slider's value is the library's,
 * one per thing, which watches read on it (`Forge.heat`) and a save keeps; a button runs its block as the presser's
 * own step, granted as an item's effect is, so requirements apply but not its kit. Sight tells of a thing's controls with what each slider reads now, and
 * `onOperated` hears every use: the game's hook to make the forge glow.
 */
export class ControlsFeature<TEntity = unknown> extends Feature<TEntity> {
	public override readonly saveKey = 'controls';
	private readonly _panels = new Map<string, readonly ControlRow[]>();
	private readonly _values = new Map<string, Map<string, number>>();
	private readonly _listeners:((used:Operated)=>void)[] = [];

	/** The rows on `thing`, none where it has no controls. */
	public getPanel(thing:string):readonly ControlRow[] {
		return this._panels.get(thing) ?? [];
	}

	/** Slider `name` of `thing` now: its value, else where it starts; none where it has no such slider. */
	public getValue(thing:string, name:string):number | undefined {
		const row = this.sliderOf(thing, name);
		return row && (this._values.get(thing)?.get(name) ?? row.start ?? row.min);
	}

	/** Puts `rows` on `thing` in place of any it had: the game's own controls. */
	public addControls(thing:string, rows:readonly ControlRow[]):this {
		this._panels.set(thing, rows);
		return this;
	}

	/** The things with a slider called `name`. */
	public getThingsWithSlider(name:string):string[] {
		return [...this._panels.keys()].filter((thing) => this.sliderOf(thing, name));
	}

	/** Hear each slider set and button pressed: the game's hook. Each call adds a listener. */
	public onOperated(fn:(used:Operated)=>void):this {
		this._listeners.push(fn);
		return this;
	}

	public override install():void {
		this.director.withVerbs((v) => {
			v.add('add_control', { ...CONTROL_VERB_DEFS.add_control, handler: (call) => this.addBy(call) });
			v.add('remove_control', { ...CONTROL_VERB_DEFS.remove_control, handler: (call) => this.removeBy(call) });
			for (const row of ROW_VERBS) {
				v.add(row, { ...CONTROL_VERB_DEFS[row as 'slider'], handler: (call) => ({ status: 'failed', verb: call.verb, reason: `${call.verb} stands only inside add_control's block` }) });
			}
			v.add('operate', { ...CONTROL_VERB_DEFS.operate, handler: (call) => this.operate(call) });
		});
	}

	/** How to put controls on a thing and use them, with an example, to a mind whose kit has `add_control`: a verb only in the schema goes unseen. */
	public override promptPart(mind:Mind<TEntity>):PromptPart | undefined {
		const verbs = mind.owner.activeVerbs();
		if (!verbs.has('add_control')) {
			return undefined;
		}
		const set = verbs.has(TUNE_VERB) ? 'tune(heat, on=ThingA, to=7)' : 'operate(ThingA, heat, to=7)';
		const example = `add_control(ThingA) {\n\tslider(heat, min=0, max=10)\n\tbutton(Stoke) {\n\t\t${set.replace('7', '10')}\n\t\tsay("The fire roars.")\n\t}\n}`;
		return { section: `Controls: add_control puts sliders and buttons on a thing for whoever is in it or beside it; a button's block runs as the step of whoever presses it. Set a slider from anywhere with ${set}, press a button with operate(ThingA, Stoke); watches read a slider as ThingA.heat.\n${showArc(example, this.director.verbs, mind.arcFormat)}` };
	}

	/** Each slider of thing `id` as it reads now, by name, for its watches (`Forge.heat`). */
	public override getValues(id:string):{ readonly [name:string]:number } | undefined {
		const sliders = this.getPanel(id).filter((row) => row.kind === 'slider');
		return sliders.length === 0 ? undefined : Object.fromEntries(sliders.map((row) => [row.name, this.getValue(id, row.name)!]));
	}

	/** Each thing with controls, with them in its note: `controls: heat 3 (0 to 10), Stoke`. */
	public override seen(body:TEntity, selfID:string, objects:SeenObject[]):SeenObject[] {
		if (this._panels.size === 0) {
			return objects;
		}
		return objects.map((o) => {
			const words = this.getPanel(o.id).flatMap((row) => (row.kind === 'slider' ? [`${row.name} ${this.getValue(o.id, row.name)} (${row.min} to ${row.max})`] : row.kind === 'button' ? [row.name] : []));
			return words.length === 0 ? o : { ...o, note: [o.note, `controls: ${words.join(', ')}`].filter(Boolean).join('; ') };
		});
	}

	public override toJSON():JsonValue {
		const values:ControlsJSON['values'] = {};
		this._values.forEach((sliders, thing) => {
			values[thing] = Object.fromEntries(sliders);
		});
		return { values } satisfies ControlsJSON;
	}

	public override load(json:JsonValue | undefined):void {
		this._values.clear();
		const values = isRecord(json) && isRecord(json.values) ? json.values : {};
		for (const [thing, sliders] of Object.entries(values)) {
			if (isRecord(sliders)) {
				this._values.set(thing, new Map(Object.entries(sliders).filter((entry):entry is [string, number] => typeof entry[1] === 'number')));
			}
		}
	}

	private sliderOf(thing:string, name:string):Extract<ControlRow, { kind:'slider' }> | undefined {
		return this.getPanel(thing).find((row):row is Extract<ControlRow, { kind:'slider' }> => row.kind === 'slider' && row.name === name);
	}

	/** `call`'s controls on its thing, read from its block: once put, every feature hears of it, with what takes it back. */
	private addBy(call:RunnerCall<TEntity>):ArcResult {
		const { verb } = call;
		const thing = String(call.args.thing);
		const rows = isArc(call.args.arc) ? rowsOf(call.args.arc) : 'add_control needs its rows in its block';
		if (typeof rows === 'string') {
			return { status: 'failed', verb, reason: rows };
		}
		if (this.director.world?.find(thing) === undefined) {
			return { status: 'failed', verb, reason: (name) => `there is no ${name(thing)}` };
		}
		return this.reportChange(call, () => this.put(thing, rows), { act: `put controls on ${thing}`, sets: `controls ${thing}` });
	}

	/** `call`'s taking off of its thing's controls. */
	private removeBy(call:RunnerCall<TEntity>):ArcResult {
		const thing = String(call.args.thing);
		if (!this._panels.has(thing)) {
			return { status: 'failed', verb: call.verb, reason: (name) => `${name(thing)} has no controls` };
		}
		return this.reportChange(call, () => this.put(thing, undefined), { act: `took the controls off ${thing}`, sets: `controls ${thing}` });
	}

	/** `rows` on `thing`, or none; its undo puts back what was there. */
	private put(thing:string, rows:readonly ControlRow[] | undefined):Made {
		const before = this._panels.get(thing);
		const set = (to:readonly ControlRow[] | undefined):void => {
			if (to) {
				this._panels.set(thing, to);
			}
			else {
				this._panels.delete(thing);
			}
		};
		set(rows);
		return { ok: true, undo: () => set(before) };
	}

	/** `operate`: from in the thing or beside it (a gamemaster from anywhere), a slider set or a button pressed. */
	private async operate(call:RunnerCall<TEntity>):Promise<ArcResult> {
		const { verb, runner } = call;
		const fail = (reason:ArcResult['reason']):ArcResult => ({ status: 'failed', verb, reason });
		const thing = String(call.args.thing);
		const control = String(call.args.control);
		const rows = this.getPanel(thing);
		const row = rows.find((one) => one.kind !== 'label' && one.name === control);
		if (!row || row.kind === 'label') {
			const names = rows.flatMap((one) => (one.kind === 'label' ? [] : [one.name]));
			return fail((name) => (names.length === 0 ? `${name(thing)} has no controls` : `${name(thing)} has no ${control}: ${names.join(', ')}`));
		}
		const to = typeof call.args.to === 'number' ? call.args.to : undefined;
		if (row.kind === 'slider' && to === undefined) {
			return fail(`${control} is a slider: give to= a value from ${row.min} to ${row.max}`);
		}
		if (row.kind === 'slider' && (to! < row.min || to! > row.max)) {
			return fail(`${control} goes from ${row.min} to ${row.max}`);
		}
		const there = runner instanceof Gamemaster || !isByCharacter(call) || this.director.world?.transfers?.getHolder?.(runner.id) === thing ? undefined : await goTo(call, thing);
		if (there && there.status !== 'ok') {
			return { ...there, verb };
		}
		if (row.kind === 'slider') {
			return this.setSlider(call, thing, control, to!);
		}
		this.tell({ who: runner.id, thing, control });
		// Granted, as an item's effect is: what the button does is its maker's to say, whoever presses it.
		const pressed = await internalsOf(this.director).dispatcher.runInPlace(runner as ArcRunner<TEntity>, verb, row.arc, true);
		return pressed.status === 'ok' ? { status: 'ok', verb, reason: (name) => `pressed ${control} on ${name(thing)}` } : pressed;
	}

	/** Slider `name` of `thing` set to `to` for `call`, wherever its runner is; else why not. */
	public setSlider(call:RunnerCall<TEntity>, thing:string, name:string, to:number):ArcResult {
		const { verb, runner } = call;
		const row = this.sliderOf(thing, name);
		if (!row) {
			const names = this.getPanel(thing).flatMap((one) => (one.kind === 'slider' ? [one.name] : []));
			return { status: 'failed', verb, reason: (named) => (names.length === 0 ? `${named(thing)} has no slider` : `${named(thing)} has no slider ${name}: ${names.join(', ')}`) };
		}
		if (!Number.isFinite(to) || to < row.min || to > row.max) {
			return { status: 'failed', verb, reason: `${name} goes from ${row.min} to ${row.max}` };
		}
		const value = round(to, DECIMALS);
		const sliders = this._values.get(thing) ?? new Map<string, number>();
		sliders.set(name, value);
		this._values.set(thing, sliders);
		this.tell({ who: runner.id, thing, control: name, value });
		return { status: 'ok', verb, reason: (named) => `${named(thing)}'s ${name} is ${value}` };
	}

	private tell(used:Operated):void {
		this._listeners.forEach((fn) => fn(used));
	}
}

/** The rows `arc` holds, each a row verb; else why one does not stand there. */
function rowsOf(arc:Arc):ControlRow[] | string {
	const rows:ControlRow[] = [];
	for (const { verb, args } of arc) {
		const name = typeof args.name === 'string' ? args.name : '';
		if (verb === 'label') {
			rows.push({ kind: 'label', text: String(args.text ?? '') });
		}
		else if (verb === 'slider') {
			const [min, max, start] = [args.min, args.max, args.start];
			if (typeof min !== 'number' || typeof max !== 'number' || min >= max) {
				return `slider ${name} needs min below max`;
			}
			rows.push({ kind: 'slider', name, min, max, ...typeof start === 'number' ? { start: clamp(start, min, max) } : {} });
		}
		else if (verb === 'button') {
			rows.push({ kind: 'button', name, arc: isArc(args.arc) ? args.arc : [] });
		}
		else {
			return `${verb} does not stand in add_control's block: slider, button and label do; what a button runs goes in its own { }`;
		}
	}
	const names = rows.flatMap((row) => (row.kind === 'label' ? [] : [row.name]));
	const twice = names.find((name, i) => names.indexOf(name) !== i);
	return twice === undefined ? rows : `two controls called ${twice}: give each its own name`;
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/** {@link ControlsFeature}: `withControls()`, then `getControls()!.addControls(thing, rows)` for the game's own. */
		withControls():this;
		getControls():ControlsFeature<TEntity> | undefined;
	}
}
export function withControls<TEntity>(this:ArcDirector<TEntity>):ArcDirector<TEntity> {
	return this.configureFeature(ControlsFeature<TEntity>, () => new ControlsFeature<TEntity>(), (feature) => feature);
}


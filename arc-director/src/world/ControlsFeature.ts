import { Channel } from '../arc/Channel.js';
import { isArc, type Arc, type ArcResult } from '../arc/arc-types.js';
import type { VerbArgMap, VerbDef } from '../arc/stock-verbs.js';
import { Gamemaster } from '../character/Gamemaster.js';
import type { ArcRunner } from '../character/arc-runner.js';
import { TUNE_VERB } from '../character/character-types.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import { goTo, isByCharacter } from '../director/calls.js';
import type { RunnerCall } from '../director/director-types.js';
import { Feature, type PromptPart } from '../director/Feature.js';
import { internalsOf } from '../internals.js';
import { isRecord, type JsonValue, type Scalar } from '../json.js';
import type { Mind } from '../mind/mind.js';
import { showArc } from '../mind/prompt.js';
import type { SeenObject } from '../perception/perception-types.js';
import { parseValue, snapValue, valueTakes, type ValueSpec } from './value-spec.js';
import type { Made } from './worldbuilding-types.js';

/** What a kind of control holds: a number in a range (or several, a stick's), one of its named options, on or off, or a line of text. */
export enum ControlValue {
	Number = 'number',
	Options = 'options',
	Switch = 'switch',
	Text = 'text',
}

/**
 * A kind of row on a thing's controls, as a game declares it (`withControls({ kinds })`): what it holds, or a block it
 * runs when used, or a line of text. How it looks is the game's alone: a slider, a round dial, a toggle, a stick.
 */
export interface ControlKind {
	/** What it holds. None: it runs its block when used, as a button does. */
	holds?:ControlValue;
	/**
	 * The numbers a `Number` kind holds, by name: one by default, read on its thing by the row's name (`Forge.heat`); more,
	 * each by the row's name and its own (`Turret.aim_x`), and those only the game sets.
	 */
	values?:readonly string[];
	/** Whether it goes back to where it starts once let go (a stick): the game lets it go ({@link ControlsFeature.release}). */
	returns?:boolean;
	/** Whether it is a line of text on the thing, not a control: its row takes `text` alone. */
	isText?:boolean;
	/** What it is, in a few words for a mind's help line: `a round dial`. */
	help:string;
}

/** The kinds every director has: a slider, a button and a line of text. */
export const STOCK_CONTROL_KINDS = {
	slider: { holds: ControlValue.Number, help: 'a value from min to max' },
	button: { help: 'runs its block as the step of whoever presses it' },
	label: { isText: true, help: 'a line of text on it' },
} as const satisfies { [kind:string]:ControlKind };

/** A row that holds a value: its range and step for a number, its options for a choice, and where it starts. */
export interface ValueRow {
	kind:string;
	name:string;
	min?:number;
	max?:number;
	step?:number;
	options?:readonly string[];
	start?:Scalar;
}

/** A row that runs its block when used. */
export interface BlockRow {
	kind:string;
	name:string;
	arc:Arc;
}

/** A line of text. */
export interface TextRow {
	kind:string;
	text:string;
}

/** One row of a thing's controls, of a kind the director knows ({@link ControlKind}). */
export type ControlRow = ValueRow | BlockRow | TextRow;

/** {@link ControlsFeature}'s settings: the game's own kinds, beside the stock ones. */
export interface ControlsOptions {
	kinds?:{ readonly [kind:string]:ControlKind };
}

/** What `onOperated` hears: `who` set a value of `thing` (by its key) to `value`, or ran one of its blocks. */
export interface Operated {
	who:string;
	thing:string;
	control:string;
	value?:Scalar;
}

/** Whether `row` holds a value. */
function isValueRow(row:ControlRow):row is ValueRow {
	return 'name' in row && !('arc' in row);
}

/** The name `row` is used by; none for a line of text. */
function nameOf(row:ControlRow):string | undefined {
	return 'name' in row ? row.name : undefined;
}

/** The control verbs (`withControls`): putting controls on a thing and taking them off, and using them. */
export const CONTROL_VERB_DEFS = {
	add_control: {
		args: { thing: 'id', arc: 'arc' },
		help: 'puts controls on a thing, used by whoever is in it or beside it; only its rows go in its block, any other step after it: add_control(ThingA) { slider(heat, min=0, max=10) ; button(Stoke) { say("The fire roars.") } }; again on the same thing replaces them',
		channels: Channel.None,
		impact: 0,
	},
	remove_control: { args: { thing: 'id' }, help: 'takes a thing\'s controls off', channels: Channel.None, impact: 0 },
	operate: {
		args: { thing: 'id', control: 'string', to: 'string?' },
		help: 'uses a thing\'s controls, from in it or beside it: operate(ThingA, heat, to=7) sets a slider, operate(ThingA, Stoke) presses a button',
		impact: 0.2,
		seen: 'working {thing}',
	},
} as const satisfies { [verb:string]:VerbDef };

/** What each kind of value's row takes in `add_control`'s block, beside its name, and how its help line ends. */
const HOLDS:{ readonly [holds in ControlValue]:{ args:VerbArgMap; help:string } } = {
	[ControlValue.Number]: { args: { min: 'number', max: 'number', step: 'number?', start: 'number?' }, help: 'from min to max (step=1 for whole numbers)' },
	[ControlValue.Options]: { args: { options: 'string[]', start: 'string?' }, help: 'one of its options' },
	[ControlValue.Switch]: { args: { start: 'bool?' }, help: 'on or off' },
	[ControlValue.Text]: { args: { start: 'text?' }, help: 'a line of text' },
};

/** The most characters a text control holds. */
const MOST_TEXT = 80;

/** The verb a row of `kind` is written with in `add_control`'s block. */
function rowVerbOf(kind:ControlKind):VerbDef {
	const help = `in add_control: ${kind.help}`;
	if (kind.isText) {
		return { args: { text: 'text' }, help, channels: Channel.None };
	}
	if (!kind.holds) {
		return { args: { name: 'string', arc: 'arc' }, help, channels: Channel.None };
	}
	const many = kind.holds === ControlValue.Number && (kind.values?.length ?? 1) > 1;
	const read = many ? kind.values!.map((value) => `ThingA.name_${value}`).join(' and ') : 'ThingA.name';
	return { args: { name: 'string', ...HOLDS[kind.holds].args }, help: `${help}, ${HOLDS[kind.holds].help}, read as ${read}`, channels: Channel.None };
}

/** A value's numbers are kept to this many decimals. */
const DECIMALS = 3;

/** What a save keeps: each thing's values, by thing and key. */
interface ControlsJSON {
	values:{ [thing:string]:{ [key:string]:Scalar } };
}

/**
 * Controls on things (`withControls`): rows of the kinds it knows (`slider`, `button`, `label`, and the game's own,
 * {@link ControlKind}) that a game puts on a thing (`addControls`), or a gamemaster with `add_control`, journaled
 * through world-building as its other changes are. Whoever is in the thing (held by it) or beside it uses them with
 * `operate`, a gamemaster from anywhere: a row's value is the library's, one per thing, read and refused as a dial's is
 * ({@link ValueSpec}), which watches read on it (`Forge.heat`, `Lamp.lit`) and a save keeps; a row with a block runs it
 * as the user's own step, granted as an item's effect is, so requirements apply but not its kit. Sight tells of a
 * thing's controls with what each reads now, and `onOperated` hears every use: the game's hook to make the forge glow.
 */
export class ControlsFeature<TEntity = unknown> extends Feature<TEntity> {
	public override readonly saveKey = 'controls';
	private readonly _kinds = new Map<string, ControlKind>(Object.entries(STOCK_CONTROL_KINDS));
	private readonly _panels = new Map<string, readonly ControlRow[]>();
	private readonly _values = new Map<string, Map<string, Scalar>>();
	private readonly _listeners:((used:Operated)=>void)[] = [];

	/** Adds the game's own `kinds` beside those it has, a kind of the same name replacing it; each is a row verb of `add_control`'s block. */
	public configure({ kinds = {} }:ControlsOptions):this {
		for (const [name, kind] of Object.entries(kinds)) {
			this._kinds.set(name, kind);
		}
		this.addRowVerbs(Object.keys(kinds));
		return this;
	}

	/** The rows on `thing`, none where it has no controls. */
	public getPanel(thing:string):readonly ControlRow[] {
		return this._panels.get(thing) ?? [];
	}

	/** The kind called `name`, none where the director has none. */
	public getKind(name:string):ControlKind | undefined {
		return this._kinds.get(name);
	}

	/**
	 * The value `key` of `thing` holds now: a row's own name where it holds one, `name_x` for each of a stick's numbers;
	 * else where it starts. None where it has no such value.
	 */
	public getValue(thing:string, key:string):Scalar | undefined {
		const row = this.valueRowOf(thing, key);
		return row && (this._values.get(thing)?.get(key) ?? this.startOf(row));
	}

	/** Puts `rows` on `thing` in place of any it had: the game's own controls. */
	public addControls(thing:string, rows:readonly ControlRow[]):this {
		this._panels.set(thing, rows);
		return this;
	}

	/** The things with a row of one value called `name`. */
	public getThingsWithValue(name:string):string[] {
		return [...this._panels.keys()].filter((thing) => this.valueRowOf(thing, name));
	}

	/** Hear each value set and block run: the game's hook. Each call adds a listener. */
	public onOperated(fn:(used:Operated)=>void):this {
		this._listeners.push(fn);
		return this;
	}

	/** Row `name` of `thing` let go by `who`: a kind that returns goes back to where it starts. */
	public release(thing:string, name:string, who:string):void {
		const row = this.getPanel(thing).find((one):one is ValueRow => isValueRow(one) && one.name === name);
		if (!row || !this._kinds.get(row.kind)?.returns) {
			return;
		}
		for (const key of this.keysOf(row)) {
			this._values.get(thing)?.delete(key);
			this.tell({ who, thing, control: key, value: this.getValue(thing, key) });
		}
	}

	public override install():void {
		this.director.withVerbs((v) => {
			v.add('add_control', { ...CONTROL_VERB_DEFS.add_control, handler: (call) => this.addBy(call) });
			v.add('remove_control', { ...CONTROL_VERB_DEFS.remove_control, handler: (call) => this.removeBy(call) });
			v.add('operate', { ...CONTROL_VERB_DEFS.operate, handler: (call) => this.operate(call) });
		});
		this.addRowVerbs([...this._kinds.keys()]);
	}

	/** The row verbs of `kinds`, which stand only inside `add_control`'s block. */
	private addRowVerbs(kinds:readonly string[]):void {
		if (!this.attached) {
			return;
		}
		this.director.withVerbs((v) => {
			for (const name of kinds) {
				v.add(name, { ...rowVerbOf(this._kinds.get(name)!), handler: (call) => ({ status: 'failed', verb: call.verb, reason: `${call.verb} stands only inside add_control's block` }) });
			}
		});
	}

	/**
	 * How to put controls on a thing and use them, with an example, to a mind whose kit has `add_control`: a verb only in
	 * the schema goes unseen. The game's own kinds are named after it.
	 */
	public override promptPart(mind:Mind<TEntity>):PromptPart | undefined {
		const verbs = mind.owner.activeVerbs();
		if (!verbs.has('add_control')) {
			return undefined;
		}
		const set = verbs.has(TUNE_VERB) ? 'tune(heat, on=ThingA, to=7)' : 'operate(ThingA, heat, to=7)';
		const example = `add_control(ThingA) {\n\tslider(heat, min=0, max=10)\n\tbutton(Stoke) {\n\t\t${set.replace('7', '10')}\n\t\tsay("The fire roars.")\n\t}\n}`;
		const own = [...this._kinds].filter(([name]) => !Object.hasOwn(STOCK_CONTROL_KINDS, name)).map(([name, kind]) => `${name} (${kind.help})`);
		const others = own.length === 0 ? '' : ` Other rows: ${own.join(', ')}.`;
		return { section: `Controls: add_control puts sliders and buttons on a thing for whoever is in it or beside it; a button's block runs as the step of whoever presses it. Only rows go in add_control's block; say or do anything else after it. Set a slider from anywhere with ${set}, press a button with operate(ThingA, Stoke); watches read a slider as ThingA.heat.${others}\n${showArc(example, this.director.verbs, mind.arcFormat)}` };
	}

	/** Each value of thing `id` as it reads now, by its key, for its watches (`Forge.heat`, `Turret.aim_x`). */
	public override getValues(id:string):{ readonly [name:string]:Scalar } | undefined {
		const keys = this.getPanel(id).filter(isValueRow).flatMap((row) => this.keysOf(row));
		return keys.length === 0 ? undefined : Object.fromEntries(keys.map((key) => [key, this.getValue(id, key)!]));
	}

	/** Each thing with controls, with them in its note: `controls: heat 3 (0 to 10), lamp on (on or off), Stoke`. */
	public override seen(body:TEntity, selfID:string, objects:SeenObject[]):SeenObject[] {
		if (this._panels.size === 0) {
			return objects;
		}
		return objects.map((o) => {
			const words = this.getPanel(o.id).flatMap((row) => (isValueRow(row) ? [this.rowText(o.id, row)] : 'arc' in row ? [row.name] : []));
			return words.length === 0 ? o : { ...o, note: [o.note, `controls: ${words.join(', ')}`].filter(Boolean).join('; ') };
		});
	}

	public override toJSON():JsonValue {
		const values:ControlsJSON['values'] = {};
		this._values.forEach((held, thing) => {
			values[thing] = Object.fromEntries(held);
		});
		return { values } satisfies ControlsJSON;
	}

	public override load(json:JsonValue | undefined):void {
		this._values.clear();
		const values = isRecord(json) && isRecord(json.values) ? json.values : {};
		for (const [thing, held] of Object.entries(values)) {
			if (isRecord(held)) {
				this._values.set(thing, new Map(Object.entries(held).filter((entry):entry is [string, Scalar] => ['number', 'string', 'boolean'].includes(typeof entry[1]))));
			}
		}
	}

	/** What `row`'s kind holds. */
	private holdsOf(row:ValueRow):ControlValue {
		return this._kinds.get(row.kind)?.holds ?? ControlValue.Number;
	}

	/** The keys `row`'s value reads by: its name, or `name_x` for each of a stick's numbers. */
	private keysOf(row:ValueRow):string[] {
		const values = this.holdsOf(row) === ControlValue.Number ? this._kinds.get(row.kind)?.values ?? [] : [];
		return values.length <= 1 ? [row.name] : values.map((value) => `${row.name}_${value}`);
	}

	/** The row of `thing` that holds the value `key`. */
	private valueRowOf(thing:string, key:string):ValueRow | undefined {
		return this.getPanel(thing).find((row):row is ValueRow => isValueRow(row) && this.keysOf(row).includes(key));
	}

	/** Where `row` starts: its `start`, else its least, its first option, off, or no text. */
	private startOf(row:ValueRow):Scalar {
		const holds = this.holdsOf(row);
		return row.start ?? (holds === ControlValue.Switch ? false : holds === ControlValue.Text ? '' : holds === ControlValue.Options ? row.options?.[0] ?? '' : row.min ?? 0);
	}

	/** `row` of `thing` as sight words it: `heat 3 (0 to 10)`, `draft low (off, low or high)`, `sign "Closed"`. */
	private rowText(thing:string, row:ValueRow):string {
		const now = this.keysOf(row).map((key) => this.getValue(thing, key));
		if (this.holdsOf(row) === ControlValue.Text) {
			return `${row.name} "${now[0]}"`;
		}
		const shown = now.map((value) => (typeof value === 'boolean' ? (value ? 'on' : 'off') : value)).join(', ');
		return `${row.name} ${shown} (${this.takesOf(row)})`;
	}

	/** What `row` takes, as a refusal says it. */
	private takesOf(row:ValueRow):string {
		const holds = this.holdsOf(row);
		return holds === ControlValue.Switch ? 'on or off' : holds === ControlValue.Text ? 'a line of text' : valueTakes(row, undefined);
	}

	/** `text` as a value `row` takes, or none. */
	private parse(row:ValueRow, text:string):Scalar | undefined {
		const holds = this.holdsOf(row);
		if (holds === ControlValue.Text) {
			return text.slice(0, MOST_TEXT);
		}
		return parseValue(row, text, holds === ControlValue.Switch ? false : undefined);
	}

	/** `call`'s controls on its thing, read from its block: once put, every feature hears of it, with what takes it back. */
	private addBy(call:RunnerCall<TEntity>):ArcResult {
		const { verb } = call;
		const thing = String(call.args.thing);
		const rows = isArc(call.args.arc) ? this.rowsOf(call.args.arc) : 'add_control needs its rows in its block';
		if (typeof rows === 'string') {
			return { status: 'failed', verb, reason: rows };
		}
		if (this.director.world?.find(thing) === undefined) {
			return { status: 'failed', verb, reason: (name) => `there is no ${name(thing)}` };
		}
		return this.reportChange(call, () => this.put(thing, rows), { act: `put controls on ${thing}`, sets: `controls ${thing}` });
	}

	/** The rows `arc` holds, each of a kind it knows; else why one does not stand there. */
	private rowsOf(arc:Arc):ControlRow[] | string {
		const rows:ControlRow[] = [];
		for (const { verb, args } of arc) {
			const kind = this._kinds.get(verb);
			const name = typeof args.name === 'string' ? args.name : '';
			if (!kind) {
				const kinds = [...this._kinds.keys()];
				return `${verb} does not stand in add_control's block: ${kinds.slice(0, -1).join(', ')} and ${kinds.at(-1)} do; what a button runs goes in its own { }`;
			}
			if (kind.isText) {
				rows.push({ kind: verb, text: String(args.text ?? '') });
				continue;
			}
			if (!kind.holds) {
				rows.push({ kind: verb, name, arc: isArc(args.arc) ? args.arc : [] });
				continue;
			}
			const row = rowOf(verb, name, kind.holds, args);
			if (typeof row === 'string') {
				return row;
			}
			rows.push(row);
		}
		const names = rows.flatMap((row) => nameOf(row) ?? []);
		const twice = names.find((name, i) => names.indexOf(name) !== i);
		return twice === undefined ? rows : `two controls called ${twice}: give each its own name`;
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

	/** `operate`: from in the thing or beside it (a gamemaster from anywhere), a value set or a block run. */
	private async operate(call:RunnerCall<TEntity>):Promise<ArcResult> {
		const { verb, runner } = call;
		const fail = (reason:ArcResult['reason']):ArcResult => ({ status: 'failed', verb, reason });
		const thing = String(call.args.thing);
		const control = String(call.args.control);
		const rows = this.getPanel(thing);
		const row = rows.find((one) => nameOf(one) === control);
		if (!row || !('name' in row)) {
			const names = rows.flatMap((one) => nameOf(one) ?? []);
			return fail((name) => (names.length === 0 ? `${name(thing)} has no controls` : `${name(thing)} has no ${control}: ${names.join(', ')}`));
		}
		const to = call.args.to === undefined || call.args.to === '' ? undefined : String(call.args.to);
		if (isValueRow(row)) {
			const keys = this.keysOf(row).length;
			const refused = keys > 1 ? `${control} holds ${keys} numbers: it is worked by hand`
				: to === undefined ? `${control} is a ${row.kind}: give to= ${this.takesOf(row)}`
					: this.parse(row, to) === undefined ? `${control} takes ${this.takesOf(row)}` : undefined;
			if (refused) {
				return fail(refused);
			}
		}
		const there = runner instanceof Gamemaster || !isByCharacter(call) || this.director.world?.transfers?.getHolder?.(runner.id) === thing ? undefined : await goTo(call, thing);
		if (there && there.status !== 'ok') {
			return { ...there, verb };
		}
		if (isValueRow(row)) {
			return this.setValue(call, thing, control, to!);
		}
		this.tell({ who: runner.id, thing, control });
		// Granted, as an item's effect is: what the button does is its maker's to say, whoever presses it.
		const pressed = await internalsOf(this.director).dispatcher.runInPlace(runner as ArcRunner<TEntity>, verb, row.arc, true);
		return pressed.status === 'ok' ? { status: 'ok', verb, reason: (name) => `pressed ${control} on ${name(thing)}` } : pressed;
	}

	/** The value `name` of `thing` (a row of one) set to `to` as it reads it, for `call`, wherever its runner is; else why not. */
	public setValue(call:RunnerCall<TEntity>, thing:string, name:string, to:string):ArcResult {
		const { verb, runner } = call;
		const row = this.valueRowOf(thing, name);
		if (!row || this.keysOf(row).length > 1) {
			const names = this.getPanel(thing).filter(isValueRow).flatMap((one) => (this.keysOf(one).length === 1 ? [one.name] : []));
			return { status: 'failed', verb, reason: (named) => (names.length === 0 ? `${named(thing)} has no slider` : `${named(thing)} has no slider ${name}: ${names.join(', ')}`) };
		}
		const read = this.parse(row, to);
		if (read === undefined) {
			return { status: 'failed', verb, reason: `${name} takes ${this.takesOf(row)}` };
		}
		const value = typeof read === 'number' ? Number(snapValue(row, read).toFixed(DECIMALS)) : read;
		const held = this._values.get(thing) ?? new Map<string, Scalar>();
		held.set(name, value);
		this._values.set(thing, held);
		this.tell({ who: runner.id, thing, control: name, value });
		const shown = typeof value === 'boolean' ? (value ? 'on' : 'off') : value;
		return { status: 'ok', verb, reason: (named) => `${named(thing)}'s ${name} is ${shown}` };
	}

	private tell(used:Operated):void {
		this._listeners.forEach((fn) => fn(used));
	}
}

/** A row of a kind that `holds` a value, named `name`, as `args` write it; else what is wrong with it. */
function rowOf(kind:string, name:string, holds:ControlValue, args:Arc[number]['args']):ValueRow | string {
	if (holds === ControlValue.Options) {
		const options = Array.isArray(args.options) ? args.options.map(String) : [];
		if (options.length < 2) {
			return `${kind} ${name} needs options=[a, b], two or more`;
		}
		return { kind, name, options, ...typeof args.start === 'string' && options.includes(args.start) ? { start: args.start } : {} };
	}
	if (holds === ControlValue.Switch) {
		return { kind, name, ...typeof args.start === 'boolean' ? { start: args.start } : {} };
	}
	if (holds === ControlValue.Text) {
		return { kind, name, ...typeof args.start === 'string' ? { start: args.start.slice(0, MOST_TEXT) } : {} };
	}
	const [min, max, step, start] = [args.min, args.max, args.step, args.start];
	if (typeof min !== 'number' || typeof max !== 'number' || min >= max) {
		return `${kind} ${name} needs min below max`;
	}
	const spec:ValueSpec<number> = { min, max, ...typeof step === 'number' && step > 0 ? { step } : {} };
	return { kind, name, ...spec, ...typeof start === 'number' ? { start: snapValue(spec, start) } : {} };
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/** {@link ControlsFeature}: `withControls({ kinds })`, then `getControls()!.addControls(thing, rows)` for the game's own. */
		withControls(options?:ControlsOptions):this;
		getControls():ControlsFeature<TEntity> | undefined;
	}
}
export function withControls<TEntity>(this:ArcDirector<TEntity>, options:ControlsOptions = {}):ArcDirector<TEntity> {
	return this.configureFeature(ControlsFeature<TEntity>, () => new ControlsFeature<TEntity>(), (feature) => feature.configure(options));
}

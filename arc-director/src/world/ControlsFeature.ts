import { Channel } from '../arc/Channel.js';
import { eachStep, isArc, isOrder, type Arc, type ArcResult, type Step } from '../arc/arc-types.js';
import { meet } from '../arc/constraints.js';
import { argBase, argKind, type ArgSpec, type VerbArgKind, type VerbArgMap, type VerbDef, type VerbRegistry } from '../arc/stock-verbs.js';
import type { Character } from '../character/Character.js';
import { Gamemaster } from '../character/Gamemaster.js';
import type { ArcRunner } from '../character/arc-runner.js';
import { TUNE_VERB } from '../character/character-types.js';
import { showNamingText, type NamingText } from '../character/text-with-ids.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import { goTo, isByCharacter } from '../director/calls.js';
import type { RunnerCall } from '../director/director-types.js';
import { Feature, type PromptPart, type WatchKernels } from '../director/Feature.js';
import { unitsKernels } from '../collective/who.js';
import { internalsOf } from '../internals.js';
import type { JsonValue } from '../json.js';
import { bindWords, NAMING_KINDS } from '../mind/ids.js';
import type { Mind } from '../mind/mind.js';
import { showArc } from '../mind/prompt.js';
import type { SeenControl, SeenObject } from '../perception/perception-types.js';
import { writtenInIDs, writtenInNames } from './ThingValues.js';
import { STOCK_VALUE_TYPES, type ValueSpec, type ValueType } from './value-spec.js';
import { Automaton, granted } from './Automaton.js';
import { unfitStep } from './writer-bound.js';
import type { Made } from './worldbuilding-types.js';
import { getOrAdd, isEqual, mapValues } from '../utils/collections.js';
import { upperFirst } from '../text.js';

/**
 * A kind of row on a panel, as a game declares it (`withControls({ kinds })`): the type of value it sets, or what it
 * takes of its own (a button's block, a label's text). How it looks is the game's alone: a slider, a round dial, a toggle.
 */
export interface ControlKind<TEntity = unknown> {
	/** The type of value it sets, a row of the value types (`number`, `option`, `switch`, `text`, the game's own). None: it is pressed, stands, or is only shown. */
	holds?:string;
	/** What its row takes of its own, handed to the game as written: a label's `{ text: 'text' }`. */
	args?:VerbArgMap;
	/** Whether it goes back to rest once let go (a stick): the game lets it go ({@link ControlsFeature.release}). */
	returns?:boolean;
	/** What it is, in a few words for a mind's help line: `a round dial`. */
	help:string;
	/** Done as a row of it is put up, or refused with why, nothing put; its `undo` is done as the row comes off (a law row's law stands until then). */
	put?(row:ControlRow<TEntity>):Made;
	/** What a press of a row of it does, its result the press's (a button has its thing run its block). None: it is never pressed. */
	press?(press:ControlPress<TEntity>):Promise<ArcResult>;
}

/** One row of a panel, as its kind's {@link ControlKind.put} is handed it. */
export interface ControlRow<TEntity = unknown> {
	control:Control;
	/** The thing it is on, and its entity where the world finds one. */
	thing:string;
	body:TEntity | undefined;
	/** The runner its thing runs arcs on: its own where it is one, else an `Automaton` made for it now. */
	getRunner():ArcRunner<TEntity>;
}

/** One press of a row, as its kind's {@link ControlKind.press} is handed it. */
export interface ControlPress<TEntity = unknown> extends ControlRow<TEntity> {
	/** Who pressed it, by id. */
	by:string;
	/** What it was aimed at, by id, where its user aimed it. */
	target?:string;
	/** Does what the row does, as a button does: the game's action it `does`, else has its thing run its block, `user` who pressed it; the result of the press. Refused where the row no longer stands. */
	run():Promise<ArcResult>;
}

/** Who used a control, as its block names them. */
const USER = 'user';
/** What a control was aimed at, as its block names it. */
const TARGET = 'target';

/** Whether `arc` names `word` anywhere it names someone. */
function namesWord(arc:Arc, verbs:VerbRegistry, word:string):boolean {
	const named = new RegExp(`\\b${word}\\b`);
	let names = false;
	eachStep(arc, verbs, (step, inner) => {
		names ||= Object.entries(step.args).some(([key, value]) => typeof value === 'string' && NAMING_KINDS.includes(argKind(inner.get(step.verb), key)) && named.test(value));
	});
	return names;
}

/**
 * A law row put up: its block a law of its thing's while it stands, run whenever its watch comes true, `me` the thing.
 * Refused on a thing that is a runner of its own (a character), and for one that names a user or a target, which a law
 * has not.
 */
function standLaw<TEntity>({ control, thing, getRunner }:ControlRow<TEntity>):Made {
	const runner = getRunner();
	if (!(runner instanceof Automaton)) {
		return { ok: false, reason: (name) => `law stands only on a thing, not on ${name(thing)}: watch ${name(thing)} with a law of your own` };
	}
	const watch = String(control.args?.watch ?? '');
	const arc = control.arc ?? [];
	const named = [USER, TARGET].find((word) => new RegExp(`\\b${word}\\b`).test(watch) || namesWord(arc, runner.verbs, word));
	if (named !== undefined) {
		return { ok: false, reason: `law ${control.name} names ${named}: a law has no ${named}, only me, the thing` };
	}
	const law = runner.addLaw({ name: control.name, watch, arc: bindWords(arc, runner.verbs, new Map(), new Map([['me', thing]])) });
	return law ? { ok: true, undo: () => runner.removeLaw(law.name) } : { ok: false, reason: `law ${control.name} needs a watch and a block` };
}

/** The kinds every director has: a slider, a button, a line of text, and a law the thing keeps while it stands. */
export const STOCK_CONTROL_KINDS = {
	slider: { holds: 'number', help: 'a value from min to max' },
	button: { args: { name: 'string', arc: { kind: 'arc', isProgram: true } }, press: (press:ControlPress) => press.run(), help: 'the thing runs its block; user is who pressed it' },
	label: { args: { text: 'text' }, help: 'a line of text on it' },
	law: { args: { watch: 'watch', name: 'string', arc: { kind: 'arc', not: ['law'], isProgram: true } }, put: standLaw, help: 'while it stands, the thing runs its block whenever the watch comes true' },
} as const satisfies { [kind:string]:ControlKind };

/** One row of a panel: a control that sets a value (of its spec, on its panel's thing), runs a block or the game's own action, or is only shown. */
export interface Control extends ValueSpec<JsonValue> {
	/** Its kind, a row of the kinds the director knows ({@link ControlKind}). */
	kind:string;
	/** What it is used by, and the name of the value it sets; none: it is only shown. */
	name?:string;
	/** The steps its thing runs when it is used: `me` is the thing, `user` who used it, `target` what it was aimed at. */
	arc?:Arc;
	/** The game's own action it does when used, by name ({@link ControlsOptions.actions}), in place of a block. */
	does?:string;
	/** What its kind takes of its own, as written: a label's `{ text: 'Open' }`. */
	args?:{ readonly [arg:string]:JsonValue };
}

/** Rows shown together on a thing: its controls. */
export interface Panel {
	/** What it goes by; a thing's own goes by the thing's id. */
	name?:string;
	/** The thing it is on: whose values its rows set, and from where they are used. */
	on:string;
	rows:readonly Control[];
	/** Who built it, by id: a builder's `add_control` records its writer, a game may give one. A guard's case tells it. */
	writer?:string;
}

/** From where a thing's controls are used ({@link ControlsOptions.reach}). */
export enum ControlReach {
	/** By one inside it (held by it): a seat's. */
	Inside = 'inside',
	/** By one in it or beside it, who walks there first. */
	Beside = 'beside',
	/** From anywhere. */
	Anywhere = 'anywhere',
	/** By the thing itself alone: a character's own. */
	Self = 'self',
}

/** One use of a control, as the game's own action for it is told. */
export interface ControlUse<TEntity = unknown> {
	/** The thing the control is on, and its entity where the world finds one. */
	thing:string;
	body:TEntity | undefined;
	control:string;
	/** Who used it, by id. */
	by:string;
	/** What it was set to, where the control holds a value. */
	value?:JsonValue;
	/** What it was aimed at, by id, where its user aimed it (`operate(me, Heal, target=Bram)`). */
	target?:string;
}

/** Something a control does by the game's own hand, with no steps run: a row of {@link ControlsOptions.actions}. */
export interface ControlAction<TEntity = unknown> {
	/** What it does, in a few words: `makes a Gear`. */
	help:string;
	/** Does it, or refuses with a reason (`out of iron`); its `undo` takes it back where it can be. */
	run(use:ControlUse<TEntity>):Made;
}

/** {@link ControlsFeature}'s settings: the game's own kinds beside the stock ones, its actions, and from where things' controls are used. */
export interface ControlsOptions<TEntity = unknown> {
	kinds?:{ readonly [kind:string]:ControlKind<TEntity> };
	actions?:{ readonly [action:string]:ControlAction<TEntity> };
	/**
	 * From where `user` uses `thing`'s controls: one who works things from afar from anywhere, anyone else from beside it. Default: a
	 * character's by itself alone, anything else's from beside it.
	 */
	reach?:(thing:string, user:string)=>ControlReach;
	/**
	 * Why `use` may not be made, in the game's own words (`the vault opens only at night`); nothing, or any falsy answer,
	 * lets it be. Asked before every setting and press of a control, whoever makes it: a mind's `operate` before it walks
	 * there, the game's `use` and `press`. Never asked as a control is let go, a law row fires or a value is tuned.
	 */
	refusesUse?:(use:ControlUse<TEntity>)=>NamingText | undefined;
}

/** One row of a panel as it stands now, for the game to draw: its value, in words, what it may be, and whether it can be set. */
export interface ControlView {
	control:Control;
	/** The value it sets, as it is now. */
	value?:JsonValue;
	/** Its value in words, or a label's text, as the viewer names whom it names. */
	shown?:string;
	/** What its value may be: none for a value only read. */
	spec?:ValueSpec;
	/** Whether its value is shown and never set: a gauge. */
	isReadOnly?:boolean;
}

/** A panel as it stands now ({@link ControlsFeature.getView}). */
export interface PanelView {
	panel:Panel;
	rows:readonly ControlView[];
}

/** What `onOperated` hears: `who` set a value of `thing` to `value`, or pressed one of its controls. */
export interface Operated {
	who:string;
	thing:string;
	control:string;
	value?:JsonValue;
}

/**
 * The verb a row of `kind` is written with in `add_control`'s block: its name and its value's args (its type by `typeOf`),
 * then its own; a pressed kind's block made optional where there are `actions`, with `does=` one of them in its place.
 */
function rowVerbOf<TEntity>(kind:ControlKind<TEntity>, typeOf:(type:string)=>ValueType | undefined, actions:readonly string[]):VerbDef {
	const type = kind.holds === undefined ? undefined : typeOf(kind.holds);
	const own = actions.length === 0 || !kind.press ? { ...kind.args } : withDoes(kind.args ?? {}, actions);
	if (!type) {
		return { args: own, help: kind.help };
	}
	return { args: { name: 'string', ...type.args, ...own }, help: [kind.help, type.help, 'read as ThingA.name'].filter(Boolean).join(', ') };
}

/** `args` with their block, where they have one, made optional, and `does=` one of `actions` before it, done in its place. */
function withDoes(args:VerbArgMap, actions:readonly string[]):VerbArgMap {
	const block = Object.keys(args).find((key) => argBase(kindOf(args[key]!)) === 'arc');
	if (block === undefined) {
		return args;
	}
	const { [block]: arc, ...rest } = args;
	return { ...rest, does: { kind: 'string?', names: actions }, [block]: typeof arc === 'string' ? 'arc?' : { ...arc!, kind: 'arc?' } };
}

/** `add_control`'s block as `kinds` make it: a row of each, its parts. */
function controlBlock<TEntity>(kinds:{ readonly [kind:string]:ControlKind<TEntity> }, typeOf:(type:string)=>ValueType | undefined, actions:readonly string[] = []):ArgSpec {
	return { kind: 'arc', parts: mapValues(kinds, (kind) => rowVerbOf(kind, typeOf, actions)) };
}

/** How a law row is written, as the Controls section shows it. */
const LAW_EXAMPLE = 'add_control(ThingA) {\n\tlaw(isNear(me, PersonA), name=Alarm) {\n\t\tsay("Who goes there?")\n\t}\n}';

/** A signal that never aborts: a check of an order, which nothing stops. */
const NEVER = new AbortController().signal;

/** The control verbs (`withControls`): putting controls on a thing and taking them off, and using them. */
export const CONTROL_VERB_DEFS = {
	add_control: {
		args: { thing: 'id', arc: controlBlock(STOCK_CONTROL_KINDS, (type) => STOCK_VALUE_TYPES[type as keyof typeof STOCK_VALUE_TYPES] as ValueType | undefined) },
		help: 'puts controls on a thing, used by whoever is in it or beside it; only its rows go in its block, any other step after it: add_control(ThingA) { slider(heat, min=0, max=10) ; button(Stoke) { say("The fire roars.") } }; again on the same thing replaces them',
		channels: Channel.None,
		impact: 0,
	},
	remove_control: { args: { thing: 'id' }, help: 'takes a thing\'s controls off', channels: Channel.None, impact: 0 },
	operate: {
		args: { thing: 'id', control: 'string', to: 'scalar?', target: 'id?' },
		help: 'uses a thing\'s controls, from in it or beside it: operate(ThingA, heat, to=7) sets a slider, operate(ThingA, Stoke) presses a button',
		impact: 0.2,
		seen: 'working {thing}',
	},
} as const satisfies { [verb:string]:VerbDef };

/** The kind `spec` declares an arg as. */
function kindOf(spec:VerbArgKind | ArgSpec):VerbArgKind {
	return typeof spec === 'string' ? spec : spec.kind;
}

/**
 * Controls on things (`withControls`): panels of rows of the kinds it knows (`slider`, `button`, `label`, and the game's
 * own, {@link ControlKind}) that a game puts on a thing (`addPanel`), or a gamemaster with `add_control`, journaled through
 * world-building as its other changes are. A row that sets a value sets one of its thing's (`ThingValues`): one the library
 * keeps, declared by the row and gone with it, or the game's own of the row's name. Minds use them with `operate`, from
 * where the thing's reach says ({@link ControlReach}), a gamemaster from anywhere; the game with `use`, `press` and
 * `release`, a character's use by its hand held to the requirements its `operate` would meet. The game may refuse any
 * setting or press first ({@link ControlsOptions.refusesUse}). A row is used where its kind sets a value or is pressed ({@link ControlKind.press}). A button has its thing
 * run its block, granted as an item's effect is, so requirements apply but no kit: the thing's own runner where it is
 * one, else one made for it while it is at work (`Automaton`), the press done at once; a character's own controls run
 * it in place, as its own step. Steps in an order there (`command(user) { … }`, `command(units) { … }`) are its
 * performers' own, under their kits, checked as the press is made. One that `does` the game's own action calls it,
 * with no step run. A law row keeps its block as its thing's law while it stands. Who writes a block is held to what
 * could be done there: a gamemaster to nothing, anyone else to what some character could do itself, or on a character
 * to what it can. Sight tells of a thing's controls with what each reads now, and `onOperated` hears every use.
 */
export class ControlsFeature<TEntity = unknown> extends Feature<TEntity> {
	private readonly _kinds = new Map<string, ControlKind<TEntity>>(Object.entries(STOCK_CONTROL_KINDS) as [string, ControlKind<TEntity>][]);
	private readonly _actions = new Map<string, ControlAction<TEntity>>();
	private readonly _panels = new Map<string, Panel>();
	/** The names of the panels on each thing, by its id. */
	private readonly _onThing = new Map<string, Set<string>>();
	/** What takes each panel's rows off as they come off ({@link ControlKind.put}), by the panel's name. */
	private readonly _standing = new Map<string, (()=>void)[]>();
	/** The panels a builder put up, by name: those a save's journal puts up again. */
	private readonly _built = new Set<string>();
	private readonly _listeners:((used:Operated)=>void)[] = [];
	private _reach:(thing:string, user:string)=>ControlReach = (thing) => (this.director.character(thing) ? ControlReach.Self : ControlReach.Beside);
	private _refusesUse:(use:ControlUse<TEntity>)=>NamingText | undefined = () => undefined;

	/** Adds the game's own `kinds` and `actions` beside those it has, one of the same name replacing it; each kind is a row of `add_control`'s block. */
	public configure({ kinds = {}, actions = {}, reach, refusesUse }:ControlsOptions<TEntity>):this {
		for (const [name, kind] of Object.entries(kinds)) {
			this._kinds.set(name, kind);
		}
		for (const [name, action] of Object.entries(actions)) {
			this._actions.set(name, action);
		}
		this._reach = reach ?? this._reach;
		this._refusesUse = refusesUse ?? this._refusesUse;
		if (this.attached) {
			// What the game narrowed add_control to (`constrain`) holds for its new block too.
			const { args: { arc: { kind, parts, ...narrowed } }, whenInside } = this.director.verbs.get('add_control')!;
			const def = this.addControlDef();
			this.director.withVerbs((v) => v.redefine('add_control', { ...def, whenInside, args: { ...def.args, arc: meet(def.args!.arc as ArgSpec, narrowed) } }));
		}
		return this;
	}

	/** The panel called `name` (a thing's own by the thing's id); none where there is none. */
	public getPanel(name:string):Panel | undefined {
		return this._panels.get(name);
	}

	/**
	 * Puts `panel` up in place of one of its name: the game's own controls. Throws for a kind or an action the director has
	 * not, and for a value its thing has already.
	 */
	public addPanel(panel:Panel):this {
		for (const row of panel.rows) {
			if (!this._kinds.has(row.kind)) {
				throw new Error(`ArcDirector: no control kind '${row.kind}' (withControls)`);
			}
			if (row.does !== undefined && !this._actions.has(row.does)) {
				throw new Error(`ArcDirector: no control action '${row.does}' (withControls)`);
			}
		}
		const made = this.put(panel.name ?? panel.on, panel);
		if (!made.ok) {
			throw new Error(`ArcDirector: ${showNamingText(made.reason ?? 'refused')}`);
		}
		return this;
	}

	/** Takes the panel called `name` down, and the values its rows kept. */
	public removePanel(name:string):this {
		this.put(name, undefined);
		return this;
	}

	/** The panel called `name` as it stands now, each row with its value worded as `viewer`'s mind names whom it names; none where there is none. */
	public getView(name:string, viewer?:string):PanelView | undefined {
		const panel = this._panels.get(name);
		return panel && { panel, rows: panel.rows.map((row) => this.viewOf(panel, row, viewer)) };
	}

	/**
	 * Control `control` of panel `panel` set to `value` by the game's own hand, as `by` did: read as its value takes it, the
	 * game's action for it done first where it has one, else refused with why ({@link handRefusal}). A value it holds
	 * already changes nothing, so a device's state can be handed over every frame. Throws for a panel or a control that
	 * sets no value.
	 */
	public use(panel:string, control:string, value:JsonValue, by:string):Made {
		const [on, row] = this.rowOf(panel, control);
		if (!this.holdsOf(row)) {
			throw new Error(`ArcDirector: control '${control}' of '${panel}' sets no value`);
		}
		const read = this.director.values.read(on.on, control, value);
		if (read === undefined) {
			return { ok: false, reason: `${control} takes ${this.director.values.getTakes(on.on, control)}` };
		}
		const refused = this.handRefusal(this.useOf(on, control, by, read));
		return refused ? { ok: false, reason: refused } : this.apply(on, row, read, by);
	}

	/**
	 * Control `control` of panel `panel` pressed by the game's own hand, as `by` did, aimed at `target`: the game's action
	 * for it done, or what its kind does on a press (a button's block run as a mind's press runs it), else refused with
	 * why ({@link handRefusal}). Throws for a panel or a control there is none of, and for one that is never pressed.
	 */
	public press(panel:string, control:string, by:string, target?:string):Promise<ArcResult> {
		const [on, row] = this.rowOf(panel, control);
		if (!this._kinds.get(row.kind)?.press) {
			throw new Error(`ArcDirector: control '${control}' of '${panel}' is never pressed`);
		}
		const refused = this.handRefusal(this.useOf(on, control, by, undefined, target));
		return refused ? Promise.resolve({ status: 'failed', verb: 'operate', reason: refused }) : this.pressRow(on, row, by, 'operate', target);
	}

	/** Control `control` of panel `panel` let go by `by`: a kind that returns goes back to rest. */
	public release(panel:string, control:string, by:string):void {
		const [on, row] = this.rowOf(panel, control);
		if (!this._kinds.get(row.kind)?.returns) {
			return;
		}
		const values = this.director.values;
		const spec = values.getSpec(on.on, control);
		const type = spec?.type === undefined ? undefined : values.getType(spec.type);
		if (spec && type) {
			this.apply(on, row, spec.start ?? type.rest(spec), by);
		}
	}

	/** Hear each value set and control pressed: the game's hook. Each call adds a listener. */
	public onOperated(fn:(used:Operated)=>void):this {
		this._listeners.push(fn);
		return this;
	}

	/** `user` and `target`, as a control's block reads who used it and what it was aimed at. */
	public override isKnown(name:string):boolean {
		return name === USER || name === TARGET;
	}

	/** A thing at work orders who set it going (`Automaton.user`) and those it holds (a carriage, the horses in its harness). */
	public override canCommand(runner:ArcRunner<TEntity>, character:Character<TEntity>):boolean {
		return runner instanceof Automaton && (character.id === runner.user || this.director.world?.transfers?.getHolder?.(character.id) === runner.id);
	}

	/** The things `maker` put controls on. */
	public override getMadeBy(maker:string):readonly string[] {
		return [...this._panels.values()].filter((panel) => panel.writer === maker).map((panel) => panel.on);
	}

	/** Who built `id`'s controls, where a builder or the game says. */
	public override getMaker(id:string):{ maker:string; said:NamingText } | undefined {
		const writer = this._panels.get(id)?.writer;
		return writer === undefined ? undefined : { maker: writer, said: (show) => `${show(id)}'s controls were built by ${show(writer)}` };
	}

	/** An `unlaw` of a law a thing keeps for a row of its controls, which comes off with the row alone. */
	public override refuses(call:RunnerCall<TEntity>):ArcResult | undefined {
		const name = call.verb === 'unlaw' ? String(call.args.name ?? '') : undefined;
		const { runners } = internalsOf(this.director);
		const panel = name === undefined ? undefined : [...this._panels.values()].find((one) => runners.rows.get(one.on)?.runner.laws.some((law) => law.name === name));
		return panel && { status: 'failed', verb: call.verb, reason: (show) => `${name} is ${show(panel.on)}'s own law: remove_control(${show(panel.on)}), or add_control(${show(panel.on)}) again without it` };
	}

	/** A thing at work reads those it holds as `units`: whom `command(units) { … }` orders. */
	public override watchKernels(runner:ArcRunner<TEntity>):WatchKernels | undefined {
		const transfers = this.director.world?.transfers;
		return runner instanceof Automaton && transfers?.getHolder ? unitsKernels(runner.id, this.director.characters().filter((c) => transfers.getHolder!(c.id) === runner.id)) : undefined;
	}

	public override install():void {
		this.director.withVerbs((v) => {
			v.add('add_control', { ...this.addControlDef(), handler: (call) => this.addBy(call) });
			v.add('remove_control', { ...CONTROL_VERB_DEFS.remove_control, handler: (call) => this.removeBy(call) });
			v.add('operate', { ...CONTROL_VERB_DEFS.operate, handler: (call) => this.operate(call) });
		});
	}

	/** `add_control`, its block holding a row of each kind this has. */
	private addControlDef():VerbDef {
		return { ...CONTROL_VERB_DEFS.add_control, args: { ...CONTROL_VERB_DEFS.add_control.args, arc: controlBlock(Object.fromEntries(this._kinds), (type) => this.director.values.getType(type), [...this._actions.keys()]) } };
	}

	/**
	 * How to put controls on a thing and use them, with an example, to a mind whose kit has `add_control`: a verb only in
	 * the schema goes unseen. The game's own kinds are named after it, then the game's actions a button may do, with a
	 * button doing the first; then a law row, with an example of its own.
	 */
	public override promptPart(mind:Mind<TEntity>):PromptPart | undefined {
		const verbs = mind.owner.activeVerbs();
		if (!verbs.has('add_control')) {
			return undefined;
		}
		const set = verbs.has(TUNE_VERB) ? 'tune(heat, on=ThingA, to=7)' : 'operate(ThingA, heat, to=7)';
		const first = [...this._actions.keys()][0];
		const doer = first === undefined ? undefined : upperFirst(first.split('_')[0]);
		const example = `add_control(ThingA) {\n\tslider(heat, min=0, max=10)\n\tbutton(Stoke) {\n\t\t${set.replace('7', '10')}\n\t\tsay("The fire roars.")\n\t}${doer === undefined ? '' : `\n\tbutton(${doer}, does=${first})`}\n}`;
		const own = [...this._kinds].filter(([name]) => !Object.hasOwn(STOCK_CONTROL_KINDS, name)).map(([name, kind]) => `${name} (${kind.help})`);
		const others = own.length === 0 ? '' : ` Other rows: ${own.join(', ')}.`;
		const actions = [...this._actions].map(([name, action]) => `${name} (${action.help})`);
		const does = doer === undefined ? '' : ` A button can do one of these in place of a block, with does=: ${actions.join(', ')}. A button that does one has no block, as ${doer} below.`;
		return { section: `Controls: add_control puts sliders and buttons on a thing for whoever is in it or beside it; the thing runs a button's block; user is who pressed it. Only rows go in add_control's block; say or do anything else after it. Set a slider from anywhere with ${set}, press a button with operate(ThingA, Stoke); watches read a slider as ThingA.heat.${others} On a character, controls are its own abilities: only it uses them, with operate(me, Heal); target in its block is whom it is aimed at.${does}\n${showArc(example, this.director.verbs, mind.arcFormat)}\nA law row is the thing's own law while it stands: when its watch comes true, the thing runs its block.\n${showArc(LAW_EXAMPLE, this.director.verbs, mind.arcFormat)}` };
	}

	/**
	 * Each thing with controls, with them, each with its value now and what it takes (`heat` at `3`, `0 to 10`; `Stoke`;
	 * `law Alarm`): sight says how much of them it tells. Controls worked by their own thing alone (a character's) are told
	 * to a gamemaster only.
	 */
	public override seen(body:TEntity, selfID:string, objects:SeenObject[]):SeenObject[] {
		if (this._panels.size === 0) {
			return objects;
		}
		const isGamemaster = this.director.gamemaster(selfID) !== undefined;
		return objects.map((o) => {
			// A character's own controls are its abilities: none but a gamemaster is told of them.
			if (!isGamemaster && this._reach(o.id, selfID) === ControlReach.Self) {
				return o;
			}
			const controls = [...this._onThing.get(o.id) ?? []].flatMap((name) => {
				const panel = this._panels.get(name)!;
				return panel.rows.flatMap((row) => this.seenControl(panel, row, selfID) ?? []);
			});
			return controls.length === 0 ? o : { ...o, controls };
		});
	}

	/** `row` of `panel` as sight tells it to `viewer`: `heat` at `3`, taking `0 to 10`; `floor` at `2`, `read only`; `Stoke`; `law Alarm`; none for a row only shown. */
	private seenControl(panel:Panel, row:Control, viewer:string):SeenControl | undefined {
		if (row.name === undefined) {
			return undefined;
		}
		// One that stands, and is never used (a law), goes by its kind.
		if (!this.isUsed(row)) {
			return this._kinds.get(row.kind)?.put ? { name: `${row.kind} ${row.name}` } : undefined;
		}
		if (!this.holdsOf(row)) {
			return { name: row.name };
		}
		const values = this.director.values;
		const takes = values.isSettable(panel.on, row.name) ? values.getTakes(panel.on, row.name) : 'read only';
		return { name: row.name, value: values.show(panel.on, row.name, viewer), takes };
	}

	/** `row` of `panel` as it stands now, worded for `viewer`. */
	private viewOf(panel:Panel, row:Control, viewer:string | undefined):ControlView {
		const values = this.director.values;
		if (row.name !== undefined && this.holdsOf(row)) {
			const spec = values.getSpec(panel.on, row.name);
			return { control: row, value: values.get(panel.on, row.name), shown: values.show(panel.on, row.name, viewer), ...spec ? { spec } : {}, isReadOnly: !values.isSettable(panel.on, row.name) };
		}
		const text = Object.entries(this._kinds.get(row.kind)?.args ?? {}).find(([key, arg]) => argBase(kindOf(arg)) === 'text' && typeof row.args?.[key] === 'string');
		const shown = text && String(row.args![text[0]]);
		return { control: row, ...shown === undefined ? {} : { shown: viewer === undefined ? shown : writtenInNames(this.director, shown, viewer) } };
	}

	/** The type of value `row` sets: its own, else its kind's; none for a row that sets none. */
	private holdsOf(row:Control):string | undefined {
		return row.type ?? this._kinds.get(row.kind)?.holds;
	}

	/** Whether `row` is used: named, and of a kind that sets a value or is pressed. */
	private isUsed(row:Control):boolean {
		return row.name !== undefined && (this.holdsOf(row) !== undefined || !!this._kinds.get(row.kind)?.press);
	}

	/** Panel `panel` and its row `control`; throws where there is none. */
	private rowOf(panel:string, control:string):[Panel, Control] {
		const on = this._panels.get(panel);
		const row = on?.rows.find((one) => one.name === control);
		if (!on || !row) {
			throw new Error(`ArcDirector: no control '${control}' on panel '${panel}'`);
		}
		return [on, row];
	}

	/** `call`'s controls on its thing, read from its block: once put, every feature hears of it, with what takes it back. */
	private addBy(call:RunnerCall<TEntity>):ArcResult {
		const { verb } = call;
		const thing = String(call.args.thing);
		const rows = isArc(call.args.arc) ? this.rowsOf(call.args.arc, call.runner.id) : 'add_control needs its rows in its block';
		if (typeof rows === 'string') {
			return { status: 'failed', verb, reason: rows };
		}
		if (this.director.world?.find(thing) === undefined) {
			return { status: 'failed', verb, reason: (name) => `there is no ${name(thing)}` };
		}
		// A granted add_control (an item's effect, a thing's block) was held to its writer as that was written: its runner is no writer.
		const unfit = call.isGranted ? undefined : unfitStep(this.director, rows.flatMap((row) => (row.arc ? [row.arc] : [])), internalsOf(this.director).runners.rows.get(thing)?.runner ?? Automaton, call.runner, thing);
		if (unfit) {
			return { status: 'failed', verb, reason: unfit };
		}
		return this.reportChange(call, () => this.build(thing, { on: thing, rows, writer: call.runner.id }), { act: `put controls on ${thing}`, sets: `controls ${thing}` });
	}

	/**
	 * The rows `arc` holds, each of one of its kinds as its block reads it, what `writer` wrote in prose kept in ids; else
	 * what is wrong with one.
	 */
	private rowsOf(arc:Arc, writer:string):Control[] | string {
		const rows:Control[] = [];
		for (const { verb, args } of arc) {
			const kind = this._kinds.get(verb)!;
			const type = kind.holds === undefined ? undefined : this.director.values.getType(kind.holds);
			const prose = (key:string, value:unknown):unknown => (typeof value === 'string' && (argBase(kindOf(kind.args?.[key] ?? 'string')) === 'text' || (key === 'start' && type?.isProse)) ? writtenInIDs(this.director, value, writer) : value);
			const own = Object.entries(args).filter(([key]) => Object.hasOwn(kind.args ?? {}, key) && key !== 'name' && key !== 'arc');
			const spec = Object.fromEntries(Object.entries(args).filter(([key]) => Object.hasOwn(type?.args ?? {}, key)).map(([key, value]) => [key, prose(key, value)]));
			const row = {
				kind: verb,
				...typeof args.name === 'string' ? { name: args.name } : {},
				...isArc(args.arc) && args.arc.length > 0 ? { arc: args.arc } : {},
				...typeof args.does === 'string' && args.does ? { does: args.does } : {},
				...spec,
				...own.length > 0 ? { args: Object.fromEntries(own.map(([key, value]) => [key, prose(key, value)])) } : {},
			} as Control;
			const problem = row.does !== undefined && row.arc ? `does ${row.does} or runs a block, not both` : type?.check?.(row);
			if (problem) {
				return `${verb} ${row.name} ${problem}`;
			}
			rows.push(row);
		}
		const names = rows.flatMap((row) => row.name ?? []);
		const twice = names.find((name, i) => names.indexOf(name) !== i);
		return twice === undefined ? rows : `two controls called ${twice}: give each its own name`;
	}

	/** `call`'s taking off of its thing's controls. */
	private removeBy(call:RunnerCall<TEntity>):ArcResult {
		const thing = String(call.args.thing);
		if (!this._panels.has(thing)) {
			return { status: 'failed', verb: call.verb, reason: (name) => `${name(thing)} has no controls` };
		}
		return this.reportChange(call, () => this.build(thing, undefined), { act: `took the controls off ${thing}`, sets: `controls ${thing}` });
	}

	/** {@link put} by a builder: a panel a save's journal puts up again, so a save that loads takes it down first ({@link load}). */
	private build(name:string, panel:Panel | undefined):Made {
		const was = this._built.has(name);
		const made = this.put(name, panel);
		if (!made.ok) {
			return made;
		}
		this._built.add(name);
		return { ok: true, undo: () => {
			made.undo?.();
			if (!was) {
				this._built.delete(name);
			}
		} };
	}

	/**
	 * A save loads, or the runners are cleared: the panels builders put up come off, rows and all, as the save's journal
	 * puts its own up again; the game's own are put again once the runners are ({@link runnersWired}).
	 */
	public override load():void {
		for (const name of this._built) {
			this.takeDown(name);
			this.place(name, undefined);
		}
		this._built.clear();
		this._standing.clear();
	}

	/** The rows of each panel put up before there were runners to put them on (`ControlKind.put`) are put now; throws for one refused. */
	public override runnersWired():void {
		for (const [name, panel] of this._panels) {
			const made = this._standing.has(name) ? { ok: true } : this.standUp(name, panel);
			if (!made.ok) {
				throw new Error(`ArcDirector: ${showNamingText(made.reason ?? 'refused')}`);
			}
		}
	}

	/**
	 * `panel` up as `name`, or none: the values the rows there kept and this one's rows lack go with them, and this one's
	 * rows declare theirs, the game's own of a row's name worked as it is; the rows there come off and this one's are put
	 * ({@link ControlKind.put}); else refused, nothing changed. Its undo puts back what was there, with what its values held.
	 */
	private put(name:string, panel:Panel | undefined):Made {
		const values = this.director.values;
		const before = this._panels.get(name);
		const kept = this.keptBy(panel);
		const takeBacks:(()=>void)[] = [];
		const undo = ():void => takeBacks.reverse().forEach((fn) => fn());
		for (const row of this.keptBy(before).filter((one) => !kept.some((other) => other.name === one.name))) {
			takeBacks.push(values.remove(before!.on, row.name!).undo!);
		}
		for (const row of kept) {
			const made = values.declare(panel!.on, row.name!, { ...row, type: this.holdsOf(row) });
			if (!made.ok) {
				undo();
				return { ok: false, reason: (named) => `${showNamingText(made.reason ?? 'refused', named)}: give the control another name` };
			}
			takeBacks.push(made.undo!);
		}
		this.takeDown(name);
		const stood = this.standUp(name, panel);
		if (!stood.ok) {
			this.standUp(name, before);
			undo();
			return stood;
		}
		takeBacks.push(() => {
			this.takeDown(name);
			this.standUp(name, before);
		});
		this.place(name, panel);
		takeBacks.push(() => this.place(name, before));
		return { ok: true, undo };
	}

	/**
	 * Each row of `panel` its kind puts ({@link ControlKind.put}), up as `name`, what takes them off kept; else why one was
	 * refused, none put. Before there are runners, none yet ({@link runnersWired}).
	 */
	private standUp(name:string, panel:Panel | undefined):Made {
		if (!internalsOf(this.director).runners.isWired) {
			return { ok: true };
		}
		const offs:(()=>void)[] = [];
		for (const control of panel?.rows ?? []) {
			const made = this._kinds.get(control.kind)?.put?.(this.rowOn(panel!, control)) ?? { ok: true };
			if (!made.ok) {
				offs.reverse().forEach((off) => off());
				return made;
			}
			offs.push(...made.undo ? [made.undo] : []);
		}
		this._standing.set(name, offs);
		return { ok: true };
	}

	/** `control` of `panel` as its kind's behaviors are handed it. */
	private rowOn(panel:Panel, control:Control):ControlRow<TEntity> {
		return { control, thing: panel.on, body: this.director.world?.find(panel.on), getRunner: () => internalsOf(this.director).runners.getOrAddRunner(panel.on) };
	}

	/** The rows of panel `name` its kinds put, taken off. */
	private takeDown(name:string):void {
		this._standing.get(name)?.reverse().forEach((off) => off());
		this._standing.delete(name);
	}

	/** The rows of `panel` that set a value the library keeps: not the game's own. */
	private keptBy(panel:Panel | undefined):Control[] {
		return (panel?.rows ?? []).filter((row) => row.name !== undefined && this.holdsOf(row) && !this.director.values.isGameValue(panel!.on, row.name));
	}

	/** `panel` up as `name`, or none, indexed by the thing it is on. */
	private place(name:string, panel:Panel | undefined):void {
		const before = this._panels.get(name);
		if (before) {
			this._onThing.get(before.on)?.delete(name);
		}
		if (panel) {
			this._panels.set(name, panel);
			getOrAdd(this._onThing, panel.on, () => new Set<string>()).add(name);
		}
		else {
			this._panels.delete(name);
		}
	}

	/**
	 * `operate`: from where its thing's reach says (a gamemaster from anywhere), a value set or a control pressed, aimed at
	 * its `target`; `me` names its runner, in either.
	 */
	private async operate(call:RunnerCall<TEntity, ArcRunner<TEntity>, { thing:string; control:string; to?:number | boolean | string; target?:string }>):Promise<ArcResult> {
		const { verb, runner, args: { control } } = call;
		const me = (word:string):string => (word === 'me' ? runner.id : word);
		const thing = me(call.args.thing);
		const target = call.args.target ? me(call.args.target) : undefined;
		const fail = (reason:ArcResult['reason']):ArcResult => ({ status: 'failed', verb, reason });
		const panel = this._panels.get(thing);
		const row = panel?.rows.find((one) => one.name === control && this.isUsed(one));
		if (!panel || !row) {
			const names = panel?.rows.flatMap((one) => (this.isUsed(one) ? one.name! : [])) ?? [];
			return fail((name) => (names.length === 0 ? `${name(thing)} has no controls` : `${name(thing)} has no ${control}: ${names.join(', ')}`));
		}
		const to = call.args.to === '' ? undefined : call.args.to;
		const values = this.director.values;
		const value = this.holdsOf(row) && to !== undefined ? values.read(thing, control, to, runner.id) : undefined;
		// The game refuses before anyone walks there.
		const refused = (this.holdsOf(row) ? this.valueRefusal(thing, row, to, value) : undefined) ?? this.refusalOf(this.useOf(panel, control, runner.id, value, target));
		if (refused) {
			return fail(refused);
		}
		const there = await this.reach(call as RunnerCall<TEntity>, thing, control);
		if (there) {
			return there;
		}
		if (value === undefined) {
			return this.pressRow(panel, row, runner.id, verb, target);
		}
		const made = this.apply(panel, row, value, runner.id);
		return made.ok ? { status: 'ok', verb, reason: (named) => `${named(thing)}'s ${control} is ${values.show(thing, control, runner.id)}` } : fail(made.reason ?? 'refused');
	}

	/** Why `row` of `thing` may not be set to `to`, read as `value`: one worked by hand, read only, given nothing, or given what it does not take. */
	private valueRefusal(thing:string, row:Control, to:number | boolean | string | undefined, value:JsonValue | undefined):string | undefined {
		const values = this.director.values;
		const name = row.name!;
		const now = values.get(thing, name);
		if (now !== null && typeof now === 'object') {
			const count = Object.keys(now).length;
			return `${name} holds ${count} ${Object.values(now).every((part) => typeof part === 'number') ? 'numbers' : 'values'}: it is worked by hand`;
		}
		if (!values.isSettable(thing, name)) {
			return `${name} is read only`;
		}
		const takes = values.getTakes(thing, name);
		return to === undefined ? `${name} is a ${row.kind}: give to= ${takes}` : value === undefined ? `${name} takes ${takes}` : undefined;
	}

	/** Where `call`'s runner must be to use `thing`'s controls, as its reach says, walking there where it may; none once it is there. */
	private async reach(call:RunnerCall<TEntity>, thing:string, control:string):Promise<ArcResult | undefined> {
		const { runner, verb } = call;
		if (runner instanceof Gamemaster || !isByCharacter(call)) {
			return undefined;
		}
		const isInside = this.director.world?.transfers?.getHolder?.(runner.id) === thing;
		switch (this._reach(thing, runner.id)) {
			case ControlReach.Anywhere:
				return undefined;
			case ControlReach.Self:
				return runner.id === thing ? undefined : { status: 'failed', verb, reason: (name) => `${control} is ${name(thing)}'s own` };
			case ControlReach.Inside:
				return isInside ? undefined : { status: 'failed', verb, reason: (name) => `${name(thing)}'s controls are worked from inside it` };
			case ControlReach.Beside: {
				const there = isInside ? undefined : await goTo(call, thing);
				return there && there.status !== 'ok' ? { ...there, verb } : undefined;
			}
		}
	}

	/** `row` of `panel` set to `value`, read already, by `by`: the game's action for it first, where it has one. A value it holds already changes nothing. */
	private apply(panel:Panel, row:Control, value:JsonValue, by:string):Made {
		const values = this.director.values;
		const name = row.name!;
		if (isEqual(value, values.get(panel.on, name))) {
			return { ok: true };
		}
		const done = row.does === undefined ? undefined : this._actions.get(row.does)!.run(this.useOf(panel, name, by, value));
		if (done && !done.ok) {
			return done;
		}
		const made = values.set(panel.on, name, value, by);
		if (!made.ok) {
			done?.undo?.();
			return made;
		}
		this.tell({ who: by, thing: panel.on, control: name, value: values.get(panel.on, name) });
		return { ok: true, undo: () => {
			made.undo?.();
			done?.undo?.();
		} };
	}

	/**
	 * `row` of `panel` pressed by `by`, aimed at `target`: what its kind does on a press ({@link ControlKind.press}),
	 * heard by `onOperated` where it went through.
	 */
	private async pressRow(panel:Panel, row:Control, by:string, verb:string, target?:string):Promise<ArcResult> {
		const result = await this._kinds.get(row.kind)!.press!({ ...this.rowOn(panel, row), by, ...target === undefined ? {} : { target }, run: () => this.run(panel, row, by, verb, target) });
		if (result.status === 'ok') {
			this.tell({ who: by, thing: panel.on, control: row.name! });
		}
		return result;
	}

	/**
	 * What `row` does for a press by `by` aimed at `target`: the game's action it `does`; else its block, granted as an
	 * item's effect is, its `user` `by` and its `target` `target`, in place as `by`'s own step where `by` is its thing (a
	 * character's own controls), else set going on its thing's runner, the press done at once. Refused where the row no
	 * longer stands (replaced while its kind's press waited), while the thing is still at a block, for a block that names a
	 * target pressed with none, and for one whose orders could not be given now ({@link ordersRefusal}).
	 */
	private async run(panel:Panel, row:Control, by:string, verb:string, target:string | undefined):Promise<ArcResult> {
		const name = row.name!;
		const fail = (reason:ArcResult['reason']):ArcResult => ({ status: 'failed', verb, reason });
		const pressed = (named:(id:string)=>string):string => `pressed ${name} on ${named(panel.on)}`;
		if (!this._panels.get(panel.name ?? panel.on)?.rows.includes(row)) {
			return fail((named) => `${named(panel.on)} has no ${name}`);
		}
		if (row.does !== undefined) {
			const done = this._actions.get(row.does)!.run(this.useOf(panel, name, by, undefined, target));
			return done.ok ? { status: 'ok', verb, reason: pressed } : fail(done.reason ?? 'refused');
		}
		const { runners, dispatcher } = internalsOf(this.director);
		const self = by === panel.on ? runners.rows.get(by)?.runner : undefined;
		if (row.arc && target === undefined && namesWord(row.arc, this.director.verbs, TARGET)) {
			return fail((named) => `${name} needs a target: operate(${self ? 'me' : named(panel.on)}, ${name}, target=PersonA)`);
		}
		if (row.arc && !self && this.director.world?.find(panel.on) === undefined) {
			return fail((named) => `there is no ${named(panel.on)}`);
		}
		const runner = row.arc && (self ?? runners.getOrAddRunner(panel.on));
		if (runner && runner !== self && runner.liveArc) {
			return fail((named) => `${named(panel.on)} is still at it`);
		}
		if (!row.arc || !runner) {
			return { status: 'ok', verb, reason: pressed };
		}
		const steps = this.boundIn(row.arc, panel.on, by, target);
		if (runner === self) {
			const result = await dispatcher.runInPlace(runner, verb, steps, true);
			return result.status === 'ok' ? { status: 'ok', verb, reason: pressed } : result;
		}
		// Who set it going is one its orders reach (`canCommand`), so its orders are checked as from it.
		const automaton = runner instanceof Automaton ? runner : undefined;
		if (automaton) {
			automaton.user = by;
		}
		const refused = this.ordersRefusal(runner, steps, panel.on, name);
		if (refused !== undefined) {
			if (automaton) {
				automaton.user = undefined;
			}
			return fail(refused);
		}
		void runner.enact(granted(steps));
		return { status: 'ok', verb, reason: pressed };
	}

	/**
	 * Why an order at the root of `arc`, which `runner` is about to run for its thing `thing`, could not be given now: it
	 * finds no one (`no one is in Carriage to take Go's order`), one who takes no orders from the thing, or what none of them can do
	 * (`Dispatcher.checkOrder`); none where each could.
	 */
	private ordersRefusal(runner:ArcRunner<TEntity>, arc:Arc, thing:string, button:string):ArcResult['reason'] {
		const { dispatcher, watches } = internalsOf(this.director);
		const catalog = watches.catalog(runner);
		for (const step of arc.filter(isOrder)) {
			const named = dispatcher.charactersIn(String(step.args.who ?? ''), catalog);
			const barred = named.filter((one) => !runner.canCommand(one));
			if (named.length === 0 || barred.length > 0) {
				const isHeld = step.args.who === 'units';
				return (show) => (barred.length > 0 ? `${barred.map((one) => show(one.id)).join(', ')} takes no orders from ${show(thing)}` : isHeld ? `no one is in ${show(thing)} to take ${button}'s order` : `no one takes ${button}'s order on ${show(thing)}`);
			}
			const call = dispatcher.call(runner, step, runner.body, NEVER);
			const order = 'status' in call ? call : dispatcher.checkOrder(call);
			if ('status' in order) {
				return order.reason ?? 'refused';
			}
		}
		return undefined;
	}

	/** `arc` as its thing `thing` runs it: `me` its thing, `user` `user` and `target` `target`, wherever they name someone. */
	private boundIn(arc:Arc, thing:string, user:string, target:string | undefined):Arc {
		return bindWords(arc, this.director.verbs, new Map([[USER, user], ...target === undefined ? [] : [[TARGET, target] as const]]), new Map([['me', thing]]));
	}

	/** Why `use` may not be made: the game's refusal ({@link ControlsOptions.refusesUse}), none for any falsy answer. */
	private refusalOf(use:ControlUse<TEntity>):NamingText | undefined {
		return this._refusesUse(use) || undefined;
	}

	/**
	 * Why `use`, made by the game's own hand, may not be: where its user is a character (the player), the requirements
	 * its `operate` of it would meet; then the game's refusal. A user that is none (a trap, a blow) is held to the game's alone.
	 */
	private handRefusal(use:ControlUse<TEntity>):NamingText | undefined {
		const { thing, control, by, value, target } = use;
		const character = this.director.character(by);
		const to:Step['args'] = value === undefined || typeof value === 'object' ? {} : { to: value };
		const unmet = character && internalsOf(this.director).dispatcher.unmetStep(character, { verb: 'operate', args: { thing, control, ...to, ...target === undefined ? {} : { target } } });
		return unmet ? unmet.reason ?? 'refused' : this.refusalOf(use);
	}

	/** One use of control `control` of `panel` by `by`, as the game's action for it is told. */
	private useOf(panel:Panel, control:string, by:string, value?:JsonValue, target?:string):ControlUse<TEntity> {
		return { thing: panel.on, body: this.director.world?.find(panel.on), control, by, ...value === undefined ? {} : { value }, ...target === undefined ? {} : { target } };
	}

	private tell(used:Operated):void {
		this._listeners.forEach((fn) => fn(used));
	}
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/** {@link ControlsFeature}: `withControls({ kinds, actions, reach, refusesUse })`, then `getControls()!.addPanel({ on, rows })` for the game's own. */
		withControls(options?:ControlsOptions<TEntity>):this;
		getControls():ControlsFeature<TEntity> | undefined;
	}
}
export function withControls<TEntity>(this:ArcDirector<TEntity>, options:ControlsOptions<TEntity> = {}):ArcDirector<TEntity> {
	return this.configureFeature(ControlsFeature<TEntity>, () => new ControlsFeature<TEntity>(), (feature) => feature.configure(options));
}

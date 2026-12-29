import { Channel } from '../arc/Channel.js';
import { eachStep, isArc, isCountMap, isOrder, type Arc, type ArcResult, type CountMap, type Step } from '../arc/arc-types.js';
import { meet } from '../arc/constraints.js';
import { joinAnd } from '../arc/validate.js';
import { argBase, argKind, type ArgSpec, type VerbArgKind, type VerbArgMap, type VerbDef, type VerbRegistry } from '../arc/stock-verbs.js';
import { Character } from '../character/Character.js';
import { Gamemaster, GAMEMASTER_PRECEDENCE } from '../character/Gamemaster.js';
import type { ArcRunner } from '../character/arc-runner.js';
import { TUNE_VERB } from '../character/character-types.js';
import { showNamingText, writtenText, type NameOf, type NamingText } from '../character/text-with-ids.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import { goTo, worksByHand } from '../director/calls.js';
import { callEach, type RunnerCall } from '../director/director-types.js';
import { Feature, type FeatureTick, type PromptPart, type WatchKernels } from '../director/Feature.js';
import { unitsKernels } from '../collective/who.js';
import { internalsOf } from '../internals.js';
import type { JsonValue } from '../json.js';
import { bindWords, NAMING_KINDS } from '../mind/ids.js';
import type { Mind } from '../mind/mind.js';
import type { MindEvent } from '../mind/mind-types.js';
import { showArc } from '../mind/prompt.js';
import type { SeenControl, SeenObject } from '../perception/perception-types.js';
import type { Transfer } from './world-types.js';
import { screenOnly, writtenInIDs, writtenInNames } from './ThingValues.js';
import { STOCK_VALUE_TYPES, type ValueSpec, type ValueType } from './value-spec.js';
import { Automaton, granted } from './Automaton.js';
import { settleDeal, usedUp } from './deal.js';
import { bundleText } from './offers.js';
import { unfitStep } from './writer-bound.js';
import type { Made } from './worldbuilding-types.js';
import { getOrAdd, isEqual, mapValues, sortBy, uniq } from '../utils/collections.js';
import { faultText, placeWords, readLayout, SCREEN, slotLines, spotSlot, STOCK_SPOTS, type Layout, type Slot } from './control-layout.js';
import { SvgWriter } from './SvgWriter.js';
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
	/**
	 * Whether it goes back to rest once let go (a stick, a trigger): worked by the game's hand alone, held by whoever set
	 * it off rest until they let it go ({@link ControlsFeature.release}), set it back to rest, or get out of its thing.
	 */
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
	/** The name of the panel it is on. */
	panel:string;
	/** The thing it is on, and its entity where the world finds one; none on a screen panel. */
	thing?:string;
	body:TEntity | undefined;
	/** The runner its thing runs arcs on: its own where it is one, else an `Automaton` made for it now; none on a screen panel. */
	getRunner():ArcRunner<TEntity> | undefined;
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

/** What sight and a refused `operate` say of a control that returns ({@link ControlKind.returns}): only the game's hand works it. */
const WORKED_BY_HAND = 'worked by hand';

/** Who used a control, as its block names them. */
const USER = 'user';
/** What a control was aimed at, as its block names it. */
const TARGET = 'target';
/** Those a thing holds, as its block's orders name them (`command(units) { … }`). */
const UNITS = 'units';

/** Whether `text`, an expression, names `word`: `first(units)` names `units`. */
function mentions(text:string, word:string):boolean {
	return new RegExp(`\\b${word}\\b`).test(text);
}

/** Whether `arc` names `word` anywhere it names someone. */
function namesWord(arc:Arc, verbs:VerbRegistry, word:string):boolean {
	let names = false;
	eachStep(arc, verbs, (step, inner) => {
		names ||= Object.entries(step.args).some(([key, value]) => typeof value === 'string' && NAMING_KINDS.includes(argKind(inner.get(step.verb), key)) && mentions(value, word));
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
	if (!(runner instanceof Automaton) || thing === undefined) {
		return { ok: false, reason: (name) => (thing === undefined ? 'law stands only on a thing' : `law stands only on a thing, not on ${name(thing)}: watch ${name(thing)} with a law of your own`) };
	}
	const watch = String(control.args?.watch ?? '');
	const arc = control.arc ?? [];
	const named = [USER, TARGET].find((word) => mentions(watch, word) || namesWord(arc, runner.verbs, word));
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
	/** The steps its thing runs when it is used: `me` is the thing, `user` who used it, `target` what it was aimed at. On a screen panel, whoever presses it does them, `me` and `user` alike. Like every granted step, a block's `operate` works a thing from where its runner is. */
	arc?:Arc;
	/** The game's own action it does when used, by name ({@link ControlsOptions.actions}), in place of a block. */
	does?:string;
	/** What each press of it uses up, by item: what its thing holds first, then what whoever pressed it carries. */
	uses?:CountMap;
	/** What its kind takes of its own, as written: a label's `{ text: 'Open' }`. */
	args?:{ readonly [arg:string]:JsonValue };
	/** A section's own rows, shown under its title, its `name` ({@link SECTION}). */
	rows?:readonly Control[];
}

/** The row that holds rows, under its title: `section(Sound) { slider(music) }`, in either block. */
export const SECTION = 'section';

/**
 * Rows shown together: on a thing (its controls), at a spot of the screen, or both: a thing's panel put up under a name
 * of its own and shown on the screen too. A screen panel on no thing keeps its rows' values under its name, and its
 * blocks run as its presser's own steps.
 */
export interface Panel {
	/** What it goes by; a thing's own goes by the thing's id. A screen panel's is required. */
	name?:string;
	/** The thing it is on: whose values its rows set, and from where they are used. None: a screen panel. */
	on?:string;
	/** The spot of the screen it stands at ({@link STOCK_SPOTS}), where it is on the screen ({@link ControlsFeature.getScreen}). */
	at?:string;
	/** The one whose screen shows it, by id; none: everyone's. */
	for?:string;
	/** A watch, as its writer sees the world: once it holds, the panel comes off. */
	staysUntil?:string;
	rows:readonly Control[];
	/** Who added it, by id: a mind's `add_control` or `add_ui` records its writer, a game may give one. A guard's case tells it. */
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
	/** The name of the panel the control is on. */
	panel:string;
	/** The thing the control is on, and its entity where the world finds one; none on a screen panel. */
	thing?:string;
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
	 * there, the game's `use` and `press`, on a thing's panel or the screen's. Never asked as a control is let go, a law
	 * row fires or a value is tuned. `name` is the reader's name for an id: call it for each character or thing the words
	 * name, so each mind reads its own name for it (`(use, name) => \`${name(use.by)} is too weak\``).
	 */
	refusesUse?:(use:ControlUse<TEntity>, name:NameOf)=>string | undefined;
	/** Spots of the game's own a screen panel may stand at, after the stock ones ({@link STOCK_SPOTS}): `sidebar`. */
	spots?:readonly string[];
	/** A model that writes a layout's SVG from a mind's words (`arrange(screen, how="…")`); none: minds write the SVG themselves. */
	layoutWriter?:LayoutWriterOptions;
}

/** A model asked for a layout's SVG from words, with nothing else in its context. */
export interface LayoutWriterOptions {
	/** The model role it asks. Default: the asking runner's. */
	model?:string;
	/** Lines more, after its conventions. */
	instructions?:readonly string[];
	/** Times it is asked again with what was wrong. Default 2. */
	rounds?:number;
	/** Most tokens it reasons before it writes. Default 128; 0 for none. */
	reasoningBudget?:number;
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
	/** Who holds it off rest, by id, where its kind returns ({@link ControlKind.returns}). */
	heldBy?:string;
	/** A section's rows, as they stand now. */
	rows?:readonly ControlView[];
	/** Where it sits on its panel, a section's row too, where the panel's layout places it ({@link ControlsFeature.arrange}); none: after the rows above it. */
	slot?:Slot;
}

/** A panel as it stands now ({@link ControlsFeature.getView}, {@link ControlsFeature.getScreen}). */
export interface PanelView {
	panel:Panel;
	rows:readonly ControlView[];
	/** Where it sits on the screen, where the screen's layout places it ({@link ControlsFeature.arrange}); none: at its spot. */
	slot?:Slot;
}

/** What `onOperated` hears: `who` set a value of `panel` (on `thing`, none on the screen) to `value`, or pressed one of its controls. */
export interface Operated {
	who:string;
	panel:string;
	thing?:string;
	control:string;
	value?:JsonValue;
}

/** What `onBlockFailed` hears: the block of `control` on `panel` (on `thing`, none on the screen), set going by `who`'s press, failed after the press. */
export interface BlockFailed {
	who:string;
	panel:string;
	thing?:string;
	control:string;
	/** How it failed: the step's verb, and why. */
	result:ArcResult;
}

/**
 * The verb a row of `kind` is written with in `add_control`'s block: its name and its value's args (its type by `typeOf`),
 * then its own; a pressed kind's block made optional where there are `actions`, with `does=` one of them in its place.
 */
function rowVerbOf<TEntity>(kind:ControlKind<TEntity>, typeOf:(type:string)=>ValueType | undefined, actions:readonly string[]):VerbDef {
	const type = kind.holds === undefined ? undefined : typeOf(kind.holds);
	const { name, ...rest } = kind.args ?? {};
	// A pressed kind's row may name what each press uses up, after its name.
	const priced = kind.press ? { ...name === undefined ? {} : { name }, uses: 'bundle?' as const, ...rest } : kind.args ?? {};
	const own = kind.press ? withDoes(priced, actions) : { ...priced };
	if (!type) {
		return { args: own, help: kind.help };
	}
	return { args: { name: 'string', ...type.args, ...own }, help: [kind.help, type.help, 'read as ThingA.name'].filter(Boolean).join(', ') };
}

/** `args` with their block, where they have one, made optional, and `does=` one of `actions`, where there are any, before it, done in its place. */
function withDoes(args:VerbArgMap, actions:readonly string[]):VerbArgMap {
	const block = Object.keys(args).find((key) => argBase(kindOf(args[key]!)) === 'arc');
	if (block === undefined) {
		return args;
	}
	const { [block]: arc, ...rest } = args;
	return { ...rest, ...actions.length > 0 ? { does: { kind: 'string?', names: actions } } : {}, [block]: typeof arc === 'string' ? 'arc?' : { ...arc!, kind: 'arc?' } };
}

/** A panel's block as `kinds` make it: a row of each, and a section holding them, its parts. */
function controlBlock<TEntity>(kinds:{ readonly [kind:string]:ControlKind<TEntity> }, typeOf:(type:string)=>ValueType | undefined, actions:readonly string[] = []):ArgSpec {
	const rows = mapValues(kinds, (kind) => rowVerbOf(kind, typeOf, actions));
	return { kind: 'arc', parts: { ...rows, [SECTION]: { args: { name: 'string', arc: { kind: 'arc', directSubverbs: Object.keys(rows) } }, help: 'a titled section of rows' } } };
}

/** The kinds of `kinds` a screen panel may hold: those that stand on no thing (not a law). */
function screenKinds<TEntity>(kinds:{ readonly [kind:string]:ControlKind<TEntity> }):{ [kind:string]:ControlKind<TEntity> } {
	const onScreen = (kind:ControlKind<TEntity>):ControlKind<TEntity> => (kind === STOCK_CONTROL_KINDS.button ? { ...kind, help: SCREEN_BUTTON } : kind);
	return Object.fromEntries(Object.entries(kinds).filter(([, kind]) => !kind.put).map(([name, kind]) => [name, onScreen(kind)]));
}

/** `add_ui`, at one of `spots`, its block's rows of `kinds`; with no block it moves the panel of its name. */
function addUIDef<TEntity>(kinds:{ readonly [kind:string]:ControlKind<TEntity> }, typeOf:(type:string)=>ValueType | undefined, actions:readonly string[], spots:readonly string[]):VerbDef {
	return {
		args: { name: 'string', at: { kind: 'string', names: spots }, for: 'id?', stays_until: 'watch?', arc: { ...controlBlock(screenKinds(kinds), typeOf, actions), kind: 'arc?' } },
		help: 'puts a panel of rows on someone\'s screen; again with its name replaces it',
		channels: Channel.None,
		impact: 0,
	};
}

/** `rows`, each section's own in its place. */
function flatRows(rows:readonly Control[]):Control[] {
	return rows.flatMap((row) => (row.kind === SECTION ? flatRows(row.rows ?? []) : [row]));
}

/** The blocks of `rows`, each section's too. */
function blocksIn(rows:readonly Control[]):Arc[] {
	return flatRows(rows).flatMap((row) => (row.arc ? [row.arc] : []));
}

/** Whom `panel`'s rows' values are kept on: its thing, or a screen panel's own name. */
function holderOf(panel:Panel):string {
	return panel.on ?? panel.name!;
}

/** Where `ControlsFeature` keeps who holds control `control` of `panel`: by the panel's name and its own. */
function heldKey(panel:Panel, control:string):string {
	return `${panel.name}\n${control}`;
}

/** `panel`'s thing, as a use or a row names it: none on a screen panel. */
function thingOf(panel:Panel):{ thing?:string } {
	return panel.on === undefined ? {} : { thing: panel.on };
}

/** How a screen panel is written, as the Screen paragraph shows it. */
const SCREEN_EXAMPLE = 'add_ui(Timer, at=top_center, for=Player) {\n\tlabel("The gate shuts at dusk.")\n\tbutton(Hurry) {\n\t\tsay("Run for the gate!")\n\t}\n}';

/** Who does a screen button's block, as its help and the Screen paragraph say it. */
const SCREEN_BUTTON = 'whoever presses a screen button does its block themselves';

/** How a law row is written, as the Controls section shows it. */
const LAW_EXAMPLE = 'add_control(ThingA) {\n\tlaw(isNear(me, PersonA), name=Alarm) {\n\t\tsay("Who goes there?")\n\t}\n}';

/**
 * How a block has the thing act on whoever pressed it, and hands only what the presser must do itself to them, as the
 * Controls section shows it, `step` the thing's own (`heal(user)`).
 */
function orderExample(step:string):string {
	return `add_control(ThingA) {\n\tbutton(Oath) {\n\t\tcommand(user) {\n\t\t\tsay("I swear it.")\n\t\t}\n\t\t${step}\n\t}\n}`;
}

/** How a block orders those in its thing, as the Controls section shows it, `step` theirs (`gallop()`); the thing's last word keeps it from ending in a run of braces. */
function unitsExample(step:string):string {
	return `add_control(ThingA) {\n\tbutton(Gallop) {\n\t\tcommand(units) {\n\t\t\t${step}\n\t\t}\n\t\tsay("Off we go.")\n\t}\n}`;
}

/** How a button that uses up items is written, as the Controls section shows it. */
const USES_EXAMPLE = 'add_control(ThingA) {\n\tbutton(Send, uses={"ItemA":1}) {\n\t\tsay("It is sent.")\n\t}\n}';

/** How `arrange` lays out the screen or a panel where minds write the SVG themselves. */
const ARRANGE_HELP = 'lays out the screen or a panel: svg= draws one <rect id=… /> for each panel or row on a 100 by 100 canvas';

/** How `arrange` lays out the screen or a panel where a model writes the SVG ({@link ControlsOptions.layoutWriter}). */
const ARRANGE_HOW_HELP = 'lays out the screen or a panel: how= says where each panel or row goes, by name';

/** How `arrange` is written where minds write the SVG themselves, told to one that wrote `how=`. */
const ARRANGE_SVG_WAY = 'arrange takes svg= here: one <rect id="NAME" x=… y=… width=… height=…/> for each panel, on a 100 by 100 canvas';

/** How the screen is laid out where minds write the SVG themselves, as the Screen paragraph says it. */
const LAYOUT_SVG = 'arrange(screen, svg=…) lays out the panels on the screen: an SVG on a 100 by 100 canvas, 0,0 its top left corner, x to the right and y down, with one <rect> for each panel, its id the panel\'s name. arrange(PanelA, svg=…) lays out that panel\'s rows the same way, each id a row\'s name. Only names already up; no two rects overlap, and each lies inside the canvas. A panel or row with no rect keeps its place.';

/** How a layout's SVG is written, as the Screen paragraph shows it. */
const LAYOUT_SVG_EXAMPLE = 'arrange(screen, svg="<rect id=\'PanelA\' x=\'60\' y=\'80\' width=\'38\' height=\'18\'/><rect id=\'PanelB\' x=\'2\' y=\'40\' width=\'20\' height=\'20\'/>")';

/** How the screen is laid out where a model writes the SVG, as the Screen paragraph says it. */
const LAYOUT_HOW = 'arrange(screen, how="…") lays out the panels on the screen as you say where each goes, by name; arrange(PanelA, how="…") lays out that panel\'s rows. A panel or row you do not name keeps its place.';

/** How a layout is asked for in words, as the Screen paragraph shows it. */
const LAYOUT_HOW_EXAMPLE = 'arrange(screen, how="PanelA at the top left, PanelB along the bottom")';

/** The layout writer's conventions, before a game's own lines: `what` is laid out, in words. */
function writerConventions(what:string):string {
	return `You lay out ${what} as SVG. The canvas is 100 by 100: x runs from 0 at the left to 100 at the right, y from 0 at the top to 100 at the bottom. Draw one <rect id="NAME" x="…" y="…" width="…" height="…"/> for each name you are given, its id exactly that name, and no other ids. No two rects overlap, and every rect lies inside the canvas.`;
}

/** The priority a layout writer's lease asks at, among the leases of its precedence. */
const WRITER_PRIORITY = 1;

/** `arg` where it is text with more than blanks in it. */
function written(arg:unknown):string | undefined {
	return typeof arg === 'string' && arg.trim() ? arg : undefined;
}

/** A signal that never aborts: a check of an order, which nothing stops. */
const NEVER = new AbortController().signal;

/** The stock value types, by name. */
const stockType = (type:string):ValueType | undefined => STOCK_VALUE_TYPES[type as keyof typeof STOCK_VALUE_TYPES] as ValueType | undefined;

/** The control verbs (`withControls`): putting controls on a thing and panels on the screen, taking them off, and using them. */
export const CONTROL_VERB_DEFS = {
	add_control: {
		args: { thing: 'id', arc: controlBlock(STOCK_CONTROL_KINDS, stockType) },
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
	add_ui: addUIDef(STOCK_CONTROL_KINDS, stockType, [], STOCK_SPOTS),
	remove_ui: { args: { name: 'string' }, help: 'takes a panel off the screen', channels: Channel.None, impact: 0 },
	arrange: { args: { what: 'string', how: 'text?', svg: 'string?' }, help: ARRANGE_HELP, channels: Channel.None, impact: 0 },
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
 * to what it can. A step granted its runner (a block's, an item's effect) works a thing's controls from where it is, as a
 * `tune(…, on=)` sets its values; a mind's own `operate` goes there first. A press uses up what its row `uses`, from what
 * the thing holds first, then from its presser. Sight tells of a thing's controls with what each reads now, and
 * `onOperated` hears every use.
 * Panels stand on the screen too, at a spot (`add_ui`, or `addPanel` with `at`), for one viewer or everyone, until a
 * watch holds: the game draws them from {@link getScreen}, and a mind with `add_ui` reads which are up.
 * A layout places the screen's panels, or a panel's rows, at the slots an SVG draws ({@link arrange}): the game's, or a
 * mind's `arrange`, its SVG written by the mind or, from its words, by a layout writer ({@link ControlsOptions.layoutWriter}).
 */
export class ControlsFeature<TEntity = unknown> extends Feature<TEntity> {
	/** Its tick hook, which takes screen panels down, runs after the library's others. */
	public override readonly order = 99;
	private readonly _kinds = new Map<string, ControlKind<TEntity>>(Object.entries(STOCK_CONTROL_KINDS) as [string, ControlKind<TEntity>][]);
	private readonly _spots = new Set<string>(STOCK_SPOTS);
	/** The blocks being done in place now (a screen button's, a character's own), each by panel, control and who does it. */
	private readonly _doing = new Set<string>();
	private readonly _actions = new Map<string, ControlAction<TEntity>>();
	private readonly _panels = new Map<string, Panel>();
	/** The panels the game's own hand put, by name, which a save that loads puts back ({@link load}). */
	private readonly _gamePanels = new Map<string, Panel>();
	/** The names of the panels on each thing, by its id. */
	private readonly _onThing = new Map<string, Set<string>>();
	/** What takes each panel's rows off as they come off ({@link ControlKind.put}), by the panel's name. */
	private readonly _standing = new Map<string, (()=>void)[]>();
	/** The panels a mind's `add_control` put up, by name: those a save's journal puts up again. */
	private readonly _added = new Set<string>();
	/** Who holds each control that returns off rest, by its panel's name and its own ({@link heldKey}). Never saved: a load puts them at rest. */
	private readonly _held = new Map<string, string>();
	private readonly _listeners:((used:Operated)=>void)[] = [];
	private readonly _failedListeners:((failed:BlockFailed)=>void)[] = [];
	private _reach:(thing:string, user:string)=>ControlReach = (thing) => (this.director.character(thing) ? ControlReach.Self : ControlReach.Beside);
	private _refusesUse:(use:ControlUse<TEntity>, name:NameOf)=>string | undefined = () => undefined;
	/** The layout of the screen ({@link SCREEN}) and of each panel laid out, by its name. */
	private readonly _layouts = new Map<string, Layout>();
	/** The layouts the game's own hand put, which a save that loads keeps ({@link load}). */
	private readonly _gameLayouts = new Map<string, Layout>();
	private _layoutWriter:LayoutWriterOptions | undefined;

	/**
	 * Adds the game's own `kinds`, `actions` and `spots` beside those it has, one of the same name replacing it; each kind
	 * is a row of `add_control`'s block, and of `add_ui`'s where it stands on no thing.
	 */
	public configure({ kinds = {}, actions = {}, reach, refusesUse, spots = [], layoutWriter }:ControlsOptions<TEntity>):this {
		this._layoutWriter = layoutWriter ?? this._layoutWriter;
		for (const [name, kind] of Object.entries(kinds)) {
			this._kinds.set(name, kind);
		}
		for (const [name, action] of Object.entries(actions)) {
			this._actions.set(name, action);
		}
		spots.forEach((spot) => this._spots.add(spot));
		this._reach = reach ?? this._reach;
		this._refusesUse = refusesUse ?? this._refusesUse;
		if (this.attached) {
			// What the game narrowed a verb to (`constrain`) holds for its new block too.
			const redefine = (verb:string, def:VerbDef):void => {
				const { args: { arc: { kind, parts, ...narrowed } }, whenInside } = this.director.verbs.get(verb)!;
				this.director.withVerbs((v) => v.redefine(verb, { ...def, whenInside, args: { ...def.args, arc: meet(def.args!.arc as ArgSpec, narrowed) } }));
			};
			redefine('add_control', this.addControlDef());
			redefine('add_ui', this.addUIDef());
			this.director.withVerbs((v) => v.redefine('arrange', { ...v.get('arrange')!, help: this.arrangeHelp() }));
		}
		return this;
	}

	/**
	 * The items a press of `body`'s controls uses up (`Control.uses`), by kind, whatever name its panels were put up
	 * under: what the game may let it be stocked with.
	 */
	public getUsedItems(body:TEntity):readonly string[] {
		const world = this.director.world;
		return uniq([...this._panels.values()].filter((panel) => panel.on !== undefined && world?.find(panel.on) === body).flatMap((panel) => flatRows(panel.rows).flatMap((row) => Object.keys(row.uses ?? {}))));
	}

	/** The panel called `name` (a thing's own by the thing's id); none where there is none. */
	public getPanel(name:string):Panel | undefined {
		return this._panels.get(name);
	}

	/**
	 * Puts `panel` up in place of one of its name: the game's own controls on a thing, or its own panel on the screen.
	 * Throws for a panel on neither, a `staysUntil` no one reads (no `writer`, no `for`), a kind or an action the director
	 * has not, a kind that stands on a thing on the screen, and a value its thing has already.
	 */
	public addPanel(panel:Panel):this {
		const name = panel.name ?? panel.on;
		if (name === undefined || (panel.on === undefined && panel.at === undefined)) {
			throw new Error('ArcDirector: a panel goes on a thing (on) or at a spot of the screen (name and at)');
		}
		if (panel.staysUntil !== undefined && panel.writer === undefined && panel.for === undefined) {
			throw new Error(`ArcDirector: panel '${name}': staysUntil needs a writer or a for, as whom it is read`);
		}
		for (const row of flatRows(panel.rows)) {
			if (!this._kinds.has(row.kind)) {
				throw new Error(`ArcDirector: no control kind '${row.kind}' (withControls)`);
			}
			if (row.does !== undefined && !this._actions.has(row.does)) {
				throw new Error(`ArcDirector: no control action '${row.does}' (withControls)`);
			}
			if (panel.on === undefined && this._kinds.get(row.kind)!.put) {
				throw new Error(`ArcDirector: a ${row.kind} row stands only on a thing, not on the screen`);
			}
		}
		const made = this.put(name, panel);
		if (!made.ok) {
			throw new Error(`ArcDirector: ${showNamingText(made.reason ?? 'refused')}`);
		}
		this._gamePanels.set(name, this._panels.get(name)!);
		return this;
	}

	/** Takes the panel called `name` down, and the values its rows kept. */
	public removePanel(name:string):this {
		this.put(name, undefined);
		this._gamePanels.delete(name);
		return this;
	}

	/** The panel called `name` as it stands now, each row with its value worded as `viewer`'s mind names whom it names; none where there is none. */
	public getView(name:string, viewer?:string):PanelView | undefined {
		const panel = this._panels.get(name);
		if (!panel) {
			return undefined;
		}
		const rowSlots = this._layouts.get(name)?.slots ?? {};
		// A section's rows are laid out on the panel as its own are.
		const placed = (view:ControlView):ControlView => {
			const slot = view.control.kind === SECTION || view.control.name === undefined ? undefined : rowSlots[view.control.name];
			return { ...view, ...slot ? { slot } : {}, ...view.rows ? { rows: view.rows.map(placed) } : {} };
		};
		const rows = panel.rows.map((row) => placed(this.viewOf(panel, row, viewer)));
		const slot = this._layouts.get(SCREEN)?.slots[name];
		return { panel, rows, ...slot ? { slot } : {} };
	}

	/** The layout of `what`, the screen ({@link SCREEN}) or a panel by name, as it stands: its slots, and its SVG for the drawing in it; none where it has none. */
	public getLayout(what:string):Layout | undefined {
		return this._layouts.get(what);
	}

	/**
	 * Lays out `what`, the screen ({@link SCREEN}) or a panel by name, as `svg` draws it: each element with an `id` the
	 * slot of the panel up (or the row of the panel) of that name on a 100 by 100 canvas, another `viewBox` scaled to it;
	 * a name it does not draw keeps its slot. Refused, nothing changed, for a panel there is none of and an SVG that does
	 * not read, names what is not there, draws a name twice, runs past an edge or draws two boxes over each other. Its
	 * undo puts back the layout before; a save that loads keeps it.
	 */
	public arrange(what:string, svg:string):Made {
		const made = this.layOut(what, svg);
		if (!made.ok) {
			return made;
		}
		const before = this._gameLayouts.get(what);
		this._gameLayouts.set(what, this._layouts.get(what)!);
		return { ...made, undo: () => {
			made.undo?.();
			this.setLayout(this._gameLayouts, what, before);
		} };
	}

	/** The panels on `viewer`'s screen as they stand now, in the order they were first put up, worded as its mind names whom they name: for the game to draw at their slots where the screen is laid out, else at their spots. */
	public getScreen(viewer:string):PanelView[] {
		return [...this._panels.values()].filter((panel) => panel.at !== undefined && (panel.for === undefined || panel.for === viewer)).map((panel) => this.getView(panel.name!, viewer)!);
	}

	/**
	 * Control `control` of panel `panel` set to `value` by the game's own hand, as `by` did: read as its value takes it, the
	 * game's action for it done first where it has one, else refused with why ({@link handRefusal}). A value it holds
	 * already changes nothing and asks nothing, so a device's state can be handed over every frame. One that returns
	 * ({@link ControlKind.returns}) is held by whoever sets it off rest, and refused to anyone else (`Bram has the wheel`)
	 * until set back to rest or let go. Throws for a panel or a control that sets no value.
	 */
	public use(panel:string, control:string, value:JsonValue, by:string):Made {
		const [on, row] = this.rowOf(panel, control);
		if (!this.holdsOf(row)) {
			throw new Error(`ArcDirector: control '${control}' of '${panel}' sets no value`);
		}
		const values = this.director.values;
		const read = values.read(holderOf(on), control, value);
		if (read === undefined) {
			return { ok: false, reason: `${control} takes ${values.getTakes(holderOf(on), control)}` };
		}
		const holder = this._held.get(heldKey(on, control));
		// Another's hand at rest on it asks for nothing.
		if (holder !== undefined && holder !== by) {
			return isEqual(read, values.getRest(holderOf(on), control)) ? { ok: true } : { ok: false, reason: (name) => `${name(holder)} has the ${control}` };
		}
		if (isEqual(read, values.get(holderOf(on), control))) {
			return { ok: true };
		}
		const refused = this.handRefusal(this.useOf(on, control, by, read));
		const made:Made = refused ? { ok: false, reason: refused } : this.apply(on, row, read, by);
		if (made.ok && this._kinds.get(row.kind)?.returns) {
			this.hold(on, control, isEqual(read, values.getRest(holderOf(on), control)) ? undefined : by);
		}
		return made;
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

	/** Control `control` of panel `panel` let go by `by`: one that returns, held by `by`, goes back to rest; anyone else's letting go changes nothing. */
	public release(panel:string, control:string, by:string):void {
		const [on, row] = this.rowOf(panel, control);
		if (this._held.get(heldKey(on, control)) !== by) {
			return;
		}
		this.hold(on, control, undefined);
		const rest = this.director.values.getRest(holderOf(on), control);
		if (rest !== undefined) {
			this.apply(on, row, rest, by);
		}
	}

	/** Control `control` of `panel` held by `by`, or by no one. */
	private hold(panel:Panel, control:string, by:string | undefined):void {
		if (by === undefined) {
			this._held.delete(heldKey(panel, control));
		}
		else {
			this._held.set(heldKey(panel, control), by);
		}
	}

	/** Whoever gets out of a thing lets go of those of its controls they held. */
	public override dealSettled(moves:readonly Transfer<TEntity>[]):void {
		if (this._held.size === 0) {
			return;
		}
		const world = this.director.world;
		for (const { thing: who, from } of moves) {
			for (const [key, holder] of [...this._held]) {
				const [name, control] = key.split('\n') as [string, string];
				const on = this._panels.get(name)?.on;
				if (holder === who && from !== undefined && on !== undefined && world?.find(on) === from) {
					this.release(name, control, who);
				}
			}
		}
	}

	/** Hear each value set and control pressed: the game's hook. Each call adds a listener. */
	public onOperated(fn:(used:Operated)=>void):this {
		this._listeners.push(fn);
		return this;
	}

	/** Hear each block a press set going on a thing that failed after the press: the game's hook. Each call adds a listener. */
	public onBlockFailed(fn:(failed:BlockFailed)=>void):this {
		this._failedListeners.push(fn);
		return this;
	}

	/** `user`, `target` and `units`, as a control's block reads who used it, what it was aimed at and those its thing holds. */
	public override isKnown(name:string):boolean {
		return name === USER || name === TARGET || name === UNITS || this._panels.get(name)?.at !== undefined;
	}

	/** A thing at work orders who set it going (`Automaton.user`) and those it holds (a carriage, the horses in its harness). */
	public override canCommand(runner:ArcRunner<TEntity>, character:Character<TEntity>):boolean {
		return runner instanceof Automaton && (character.id === runner.user || this.director.world?.transfers?.getHolder?.(character.id) === runner.id);
	}

	/** The things `maker` put controls on. */
	public override getMadeBy(maker:string):readonly string[] {
		return [...this._panels.values()].flatMap((panel) => (panel.writer === maker && panel.on !== undefined ? [panel.on] : []));
	}

	/** Who added `id`'s controls, where a mind's `add_control` or the game says. */
	public override getMaker(id:string):{ maker:string; said:NamingText } | undefined {
		const writer = this._panels.get(id)?.writer;
		return writer === undefined ? undefined : { maker: writer, said: (show) => `${show(id)}'s controls were added by ${show(writer)}` };
	}

	/** An `unlaw` of a law a thing keeps for a row of its controls, which comes off with the row alone. */
	public override refuses(call:RunnerCall<TEntity>):ArcResult | undefined {
		const name = call.verb === 'unlaw' ? String(call.args.name ?? '') : undefined;
		const { runners } = internalsOf(this.director);
		const panel = name === undefined ? undefined : [...this._panels.values()].find((one) => one.on !== undefined && runners.rows.get(one.on)?.runner.laws.some((law) => law.name === name));
		return panel && { status: 'failed', verb: call.verb, reason: (show) => `${name} is ${show(panel.on!)}'s own law: remove_control(${show(panel.on!)}), or add_control(${show(panel.on!)}) again without it` };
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
			v.add('add_ui', { ...this.addUIDef(), handler: (call) => this.addUIBy(call) });
			v.add('remove_ui', { ...CONTROL_VERB_DEFS.remove_ui, handler: (call) => this.removeUIBy(call) });
			v.add('arrange', { ...CONTROL_VERB_DEFS.arrange, help: this.arrangeHelp(), handler: (call) => this.arrangeBy(call) });
		});
	}

	/** `add_control`, its block holding a row of each kind this has. */
	private addControlDef():VerbDef {
		return { ...CONTROL_VERB_DEFS.add_control, args: { ...CONTROL_VERB_DEFS.add_control.args, arc: controlBlock(Object.fromEntries(this._kinds), (type) => this.director.values.getType(type), [...this._actions.keys()]) } };
	}

	/** `add_ui`, at a spot this has, its block holding a row of each kind this has that stands on no thing. */
	private addUIDef():VerbDef {
		return addUIDef(Object.fromEntries(this._kinds), (type) => this.director.values.getType(type), [...this._actions.keys()], [...this._spots]);
	}

	/**
	 * How to put controls on a thing and panels on the screen, to a mind whose kit has `add_control` or `add_ui`: a verb
	 * only in the schema goes unseen. Each in a paragraph of its own ({@link controlsPart}, {@link screenPart}).
	 */
	public override promptPart(mind:Mind<TEntity>):PromptPart | undefined {
		const verbs = mind.owner.activeVerbs();
		const shown = (text:string):string => showArc(text, this.director.verbs, mind.arcFormat);
		const parts = [verbs.has('add_control') ? this.controlsPart(verbs, shown) : '', verbs.has('add_ui') ? this.screenPart(verbs, shown) : ''].filter(Boolean);
		return parts.length === 0 ? undefined : { section: parts.join('\n') };
	}

	/**
	 * Which spots panels stand at, how a panel is put up, replaced, taken off and moved, with an example; how to lay them
	 * out, where its kit has `arrange`, with one; then which are up, each at its spot or where its slot is, with its rows by
	 * name (never as Arc, which a mind would copy back); and where minds write the SVG themselves, each layout's.
	 */
	private screenPart(verbs:VerbRegistry, shown:(text:string)=>string):string {
		const screen = this._layouts.get(SCREEN)?.slots ?? {};
		const onScreen = [...this._panels.values()].filter((panel) => panel.at !== undefined);
		const up = onScreen.map((panel) => {
			// A row goes by its name alone: a kind shown as a name would be written back as one.
			const rows = flatRows(panel.rows).flatMap((row) => row.name ?? []);
			const slot = screen[panel.name!];
			return `${panel.name} ${slot ? `${placeWords(slot)}, ${Math.round(slot.width)} by ${Math.round(slot.height)}` : `at ${panel.at}`}${rows.length === 0 ? '' : ` (${rows.join(', ')})`}`;
		});
		const arranges = verbs.has('arrange');
		const layouts = this._layoutWriter || !arranges ? '' : this.layoutLines([SCREEN, ...onScreen.map((panel) => panel.name!)]);
		const layout = !arranges ? '' : this._layoutWriter ? `\n${LAYOUT_HOW}\n${shown(LAYOUT_HOW_EXAMPLE)}` : `\n${LAYOUT_SVG}\n${shown(LAYOUT_SVG_EXAMPLE)}`;
		return `Screen: add_ui(name, at=spot, for=who) puts a panel of rows on someone's screen; its block holds rows as add_control's does; ${SCREEN_BUTTON}; operate(ThingA, Stoke) in its block works ThingA from afar. Spots: ${[...this._spots].join(', ')}; panels at one spot stack in the order added. add_ui again with a panel's name replaces it; remove_ui(name) takes it off. A section(name) { rows } in a panel's block groups rows under its title. add_ui with a panel's name and no block moves it, its rows kept.\n${shown(SCREEN_EXAMPLE)}${layout}${up.length === 0 ? '' : `\nPanels up: ${up.join('; ')}`}${layouts}`;
	}

	/** The layout of each of `whats` laid out, one element a line under its head (`Layout of the screen:`). */
	private layoutLines(whats:readonly string[]):string {
		return whats.flatMap((what) => {
			const slots = this._layouts.get(what)?.slots ?? {};
			return Object.keys(slots).length === 0 ? [] : [`\nLayout of ${what === SCREEN ? 'the screen' : what}:\n${slotLines(slots).join('\n')}`];
		}).join('');
	}

	/**
	 * How to put controls on a thing and use them, with an example. The game's own kinds are named after it, then the
	 * game's actions a button may do, with a button doing the first; then a row of the game's own with a block, how a block
	 * orders who pressed it, and a law row, each with an example of its own; and a button's `uses=`, with one too.
	 */
	private controlsPart(verbs:VerbRegistry, shown:(text:string)=>string):string {
		const set = verbs.has(TUNE_VERB) ? 'tune(heat, on=ThingA, to=7)' : 'operate(ThingA, heat, to=7)';
		const first = [...this._actions.keys()][0];
		const doer = first === undefined ? undefined : upperFirst(first.split('_')[0]);
		const example = `add_control(ThingA) {\n\tslider(heat, min=0, max=10)\n\tbutton(Stoke) {\n\t\t${set.replace('7', '10')}\n\t\tsay("The fire roars.")\n\t}${doer === undefined ? '' : `\n\tbutton(${doer}, does=${first})`}\n}`;
		const own = [...this._kinds].filter(([name]) => !Object.hasOwn(STOCK_CONTROL_KINDS, name)).map(([name, kind]) => `${name} (${kind.help})`);
		const others = own.length === 0 ? '' : ` Other rows: ${own.join(', ')}.`;
		const actions = [...this._actions].map(([name, action]) => `${name} (${action.help})`);
		const does = doer === undefined ? '' : ` A button can do one of these in place of a block, with does=: ${actions.join(', ')}. A button that does one has no block, as ${doer} below.`;
		const uses = this.director.world?.transfers ? `\nA button may use items up: uses={"ItemA":1} is what each press uses up, out of what the thing holds, else out of what its presser carries.\n${shown(USES_EXAMPLE)}` : '';
		const blocked = [...this._kinds].find(([name, kind]) => !Object.hasOwn(STOCK_CONTROL_KINDS, name) && Object.values(kind.args ?? {}).some((arg) => argBase(kindOf(arg)) === 'arc'))?.[0];
		const ownBlock = blocked === undefined ? '' : `\nA row of the game's own with a block runs it when used:\n${shown(`add_control(ThingA) {\n\t${blocked}(Open) {\n\t\tsay("It opens.")\n\t}\n}`)}`;
		const orders = this.director.verbs.has('command') ? this.ordersPart(shown) : '';
		return `Controls: add_control puts sliders and buttons on a thing for whoever is in it or beside it; the thing runs a button's block; user is who pressed it. Only rows go in add_control's block; say or do anything else after it. Set a slider from anywhere with ${set}, press a button with operate(ThingA, Stoke); watches read a slider as ThingA.heat.${others} On a character, controls are its own abilities: only it uses them, with operate(me, Heal); target in its block is whom it is aimed at.${does}\n${shown(example)}${uses}${ownBlock}${orders}\nA law row is the thing's own law while it stands: when its watch comes true, the thing runs its block.\n${shown(LAW_EXAMPLE)}`;
	}

	/**
	 * How a block runs on whoever pressed it and orders only what they must do themselves, with an example each, `shown`
	 * as the reader reads one: `heal` and `gallop` where the game has them, else a word and a walk.
	 */
	private ordersPart(shown:(text:string)=>string):string {
		const verbs = this.director.verbs;
		const isHealed = verbs.has('heal');
		const named = isHealed ? ': heal(user) is the thing healing the presser' : '';
		const ridden = verbs.has('gallop') ? 'gallop()' : 'go_to(PlaceA)';
		return `\nThe thing runs its block itself, on whoever a step names${named}. Wrap in command(user) { … } only the steps the presser must do with their own body or voice (swear, sheathe, kneel), and in command(units) { … } those the ones in the thing must do.\n${shown(orderExample(isHealed ? 'heal(user)' : 'say("So be it.")'))}\nUnits are those in the thing:\n${shown(unitsExample(ridden))}`;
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
			const panels = [...this._onThing.get(o.id) ?? []].map((name) => this._panels.get(name)!);
			const controls = panels.flatMap((panel) => flatRows(panel.rows).flatMap((row) => this.seenControl(panel, row, selfID) ?? []));
			// What its presses use up comes first out of what it holds, so that is told too.
			const used = uniq(panels.flatMap((panel) => flatRows(panel.rows).flatMap((row) => Object.keys(row.uses ?? {}))));
			const inventory = this.director.getInventory();
			const holds = used.length === 0 ? undefined : bundleText(Object.fromEntries(used.map((item) => [item, inventory?.countOf(o.id, item) ?? 0])));
			return controls.length === 0 ? o : { ...o, controls, ...holds === undefined ? {} : { holds } };
		});
	}

	/** `row` of `panel` as sight tells it to `viewer`: `heat` at `3`, taking `0 to 10`; `floor` at `2`, `read only`; `lever` at `0`, `worked by hand`; `Stoke`; `law Alarm`; none for a row only shown. */
	private seenControl(panel:Panel, row:Control, viewer:string):SeenControl | undefined {
		if (row.name === undefined) {
			return undefined;
		}
		// One that stands, and is never used (a law), goes by its kind.
		if (!this.isUsed(row)) {
			return this._kinds.get(row.kind)?.put ? { name: `${row.kind} ${row.name}` } : undefined;
		}
		if (!this.holdsOf(row)) {
			return { name: row.name, ...row.uses ? { takes: `uses ${bundleText(row.uses)}` } : {} };
		}
		const values = this.director.values;
		// One that returns is the game's hand's: said so, as its operate is refused.
		const takes = this._kinds.get(row.kind)?.returns ? WORKED_BY_HAND : values.isSettable(holderOf(panel), row.name) ? values.getTakes(holderOf(panel), row.name) : 'read only';
		return { name: row.name, value: values.show(holderOf(panel), row.name, viewer), takes };
	}

	/** `row` of `panel` as it stands now, worded for `viewer`. */
	private viewOf(panel:Panel, row:Control, viewer:string | undefined):ControlView {
		const values = this.director.values;
		if (row.kind === SECTION) {
			return { control: row, rows: (row.rows ?? []).map((one) => this.viewOf(panel, one, viewer)) };
		}
		if (row.name !== undefined && this.holdsOf(row)) {
			const spec = values.getSpec(holderOf(panel), row.name);
			const heldBy = this._held.get(heldKey(panel, row.name));
			return { control: row, value: values.get(holderOf(panel), row.name), shown: values.show(holderOf(panel), row.name, viewer), ...spec ? { spec } : {}, isReadOnly: !values.isSettable(holderOf(panel), row.name), ...heldBy === undefined ? {} : { heldBy } };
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
		const row = on && flatRows(on.rows).find((one) => one.name === control);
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
		const unfit = call.isGranted ? undefined : this.controlsProblem(rows, thing, call.runner);
		if (unfit) {
			return { status: 'failed', verb, reason: unfit };
		}
		return this.reportChange(call, () => this.putAdded(thing, { on: thing, rows, writer: call.runner.id }), { act: `put controls on ${thing}`, sets: `controls ${thing}` });
	}

	/** `call`'s panel on the screen, read from its block; with none, the panel of its name moved to its spot, rows kept. */
	private addUIBy(call:RunnerCall<TEntity>):ArcResult {
		const { verb, runner } = call;
		const name = String(call.args.name);
		const at = String(call.args.at);
		const was = this._panels.get(name);
		const forWho = call.args.for === 'me' ? runner.id : call.args.for ? String(call.args.for) : undefined;
		if (forWho !== undefined && this.director.world && this.director.world.find(forWho) === undefined) {
			return { status: 'failed', verb, reason: (show) => `there is no ${show(forWho)}` };
		}
		const lasts = {
			...forWho === undefined ? {} : { for: forWho },
			...call.args.stays_until ? { staysUntil: String(call.args.stays_until) } : {},
		};
		if (!isArc(call.args.arc)) {
			return was?.at === undefined
				? { status: 'failed', verb, reason: `there is no panel ${name}: give its rows in a block` }
				: this.reportChange(call, () => this.putAdded(name, { ...was, at, ...lasts }), { act: `moved panel ${name} to ${at}`, sets: `ui ${name} at` });
		}
		if (name === SCREEN || (was && was.at === undefined) || this.director.world?.find(name) !== undefined) {
			return { status: 'failed', verb, reason: (show) => `${show(name)} is taken: give the panel a name of its own` };
		}
		const rows = this.rowsOf(call.args.arc, runner.id);
		if (typeof rows === 'string') {
			return { status: 'failed', verb, reason: rows };
		}
		const unfit = call.isGranted ? undefined : this.screenProblem(rows, name, runner);
		return unfit
			? { status: 'failed', verb, reason: unfit }
			: this.reportChange(call, () => this.putAdded(name, { name, at, ...lasts, rows, writer: runner.id }), { act: `put panel ${name} on the screen`, sets: `ui ${name}` });
	}

	/**
	 * Why an `add_control` or `add_ui` step of a reply `owner` wrote could never work: a block it may not put there
	 * ({@link controlsProblem}, {@link screenProblem}); or an `arrange` step's layout ({@link arrangeProblem}). What else is wrong with it, or a thing not there yet (one the
	 * reply makes first), its handler finds as it runs.
	 */
	public override stepProblem(owner:ArcRunner<TEntity>, { verb, args }:Step):NamingText | undefined {
		if (verb === 'arrange') {
			return this.arrangeProblem(args);
		}
		const rows = (verb === 'add_control' || verb === 'add_ui') && isArc(args.arc) ? this.rowsOf(args.arc, owner.id) : undefined;
		if (rows === undefined || typeof rows === 'string') {
			return undefined;
		}
		if (verb === 'add_ui') {
			return this.screenProblem(rows, String(args.name), owner);
		}
		const thing = String(args.thing);
		return this.director.world?.find(thing) === undefined ? undefined : this.controlsProblem(rows, thing, owner);
	}

	/**
	 * Why `writer` may not put `rows` on `thing`: a step of their blocks the thing's runner could not run, or one
	 * `writer` could not give ({@link unfitStep}), or an order to one named outright the thing cannot order ({@link namedRefusal}).
	 */
	private controlsProblem(rows:Control[], thing:string, writer:ArcRunner<TEntity>):NamingText | undefined {
		return unfitStep(this.director, blocksIn(rows), internalsOf(this.director).runners.rows.get(thing)?.runner ?? Automaton, writer, thing) ?? this.namedRefusal(rows, thing);
	}

	/** Why `writer` may not put `rows` on the screen as panel `name`: a step of their blocks no presser could run, or `writer` could not give ({@link unfitStep}). */
	private screenProblem(rows:Control[], name:string, writer:ArcRunner<TEntity>):NamingText | undefined {
		// Its blocks are done by whoever presses them, as an item's effects by its holder.
		return unfitStep(this.director, blocksIn(rows), Character, writer, name);
	}

	/** `call`'s taking of a panel off the screen. */
	private removeUIBy(call:RunnerCall<TEntity>):ArcResult {
		const name = String(call.args.name);
		if (this._panels.get(name)?.at === undefined) {
			return { status: 'failed', verb: call.verb, reason: `there is no panel ${name}` };
		}
		return this.reportChange(call, () => this.putAdded(name, undefined), { act: `took panel ${name} off the screen`, sets: `ui ${name}` });
	}

	/** What `arrange` says it does: lays out by `svg=`, or by `how=` where a model writes the SVG. */
	private arrangeHelp():string {
		return this._layoutWriter ? ARRANGE_HOW_HELP : ARRANGE_HELP;
	}

	/**
	 * `call`'s layout of the screen or a panel: its `svg`, else the SVG the layout writer wrote from its `how`
	 * ({@link writeLayout}), journaled as that SVG so a replay asks no model.
	 */
	private async arrangeBy(call:RunnerCall<TEntity>):Promise<ArcResult> {
		const { verb } = call;
		const what = String(call.args.what);
		const fail = (reason:NamingText):ArcResult => ({ status: 'failed', verb, reason });
		const how = written(call.args.how);
		const names = this.namesIn(what);
		if (!names) {
			return fail(`there is no panel ${what}`);
		}
		let svg = written(call.args.svg);
		if (svg === undefined && (how === undefined || !this._layoutWriter)) {
			return fail(this._layoutWriter ? 'arrange needs how="…": where each panel or row goes, by name' : ARRANGE_SVG_WAY);
		}
		if (svg === undefined) {
			const drawn = await this.writeLayout(call, what, names, how!);
			if ('fault' in drawn) {
				return fail(`the layout came back wrong (${drawn.fault}): say where each goes`);
			}
			svg = drawn.svg;
		}
		return this.reportChange({ ...call, args: { what, svg } }, () => this.layOut(what, svg), { act: `arranged ${what}`, sets: `layout ${what}` });
	}

	/**
	 * Why an `arrange` step with `args` could never work: a `how=` with no layout writer, or an SVG that does not read,
	 * draws a name twice, runs past an edge or draws two boxes over each other. Whether its names are up is found as it
	 * runs, since the reply may put them up first.
	 */
	private arrangeProblem(args:Step['args']):NamingText | undefined {
		const svg = written(args.svg);
		if (svg === undefined) {
			return written(args.how) !== undefined && !this._layoutWriter ? ARRANGE_SVG_WAY : undefined;
		}
		const what = String(args.what);
		return faultText(readLayout(svg, undefined, this._layouts.get(what)?.slots).faults, what, this.namesIn(what) ?? []);
	}

	/** The names a layout of `what` places: the panels on the screen, or a panel's rows, a section's in its place; none for a panel there is none of. */
	private namesIn(what:string):string[] | undefined {
		if (what === SCREEN) {
			return [...this._panels.values()].flatMap((panel) => (panel.at === undefined ? [] : [panel.name!]));
		}
		const panel = this._panels.get(what);
		return panel && flatRows(panel.rows).flatMap((row) => row.name ?? []);
	}

	/**
	 * `what` laid out as `svg` draws it, over the slots it had ({@link readLayout}), told in words (`arranged the screen:
	 * Health top left, Chat bottom left`); else what is wrong with it, nothing changed. Its undo puts back the layout before.
	 */
	private layOut(what:string, svg:string):Made {
		const names = this.namesIn(what);
		if (!names) {
			return { ok: false, reason: `there is no panel ${what}` };
		}
		const before = this._layouts.get(what);
		const { layout, faults } = readLayout(svg, names, before?.slots);
		const fault = faultText(faults, what, names);
		if (fault !== undefined) {
			return { ok: false, reason: fault };
		}
		this._layouts.set(what, layout);
		const placed = Object.entries(layout.slots).map(([name, slot]) => `${name} ${placeWords(slot)}`);
		return { ok: true, note: `arranged ${what === SCREEN ? 'the screen' : what}: ${placed.join(', ')}`, undo: () => this.setLayout(this._layouts, what, before) };
	}

	/** `layouts` with `what` laid out as `layout`, or not at all. */
	private setLayout(layouts:Map<string, Layout>, what:string, layout:Layout | undefined):void {
		if (layout) {
			layouts.set(what, layout);
		}
		else {
			layouts.delete(what);
		}
	}

	/** Panel `name`'s slot on the screen and its own layout dropped, as it comes off; what puts them back. */
	private dropLayouts(name:string):()=>void {
		const [screen, own] = [this._layouts.get(SCREEN), this._layouts.get(name)];
		if (screen && Object.hasOwn(screen.slots, name)) {
			this._layouts.set(SCREEN, { ...screen, slots: Object.fromEntries(Object.entries(screen.slots).filter(([one]) => one !== name)) });
		}
		this._layouts.delete(name);
		return () => {
			this.setLayout(this._layouts, SCREEN, screen);
			this.setLayout(this._layouts, name, own);
		};
	}

	/**
	 * The SVG of `what`'s layout, written by the layout writer ({@link ControlsOptions.layoutWriter}) from `how`, the
	 * asker's words, on the model its options name, else the asker's; else what was wrong with it. It is told the
	 * conventions, the names to place, the layout as it stands one element a line (a panel not laid out at its spot's
	 * box, a row under the rows above it), and what was asked.
	 */
	private async writeLayout(call:RunnerCall<TEntity>, what:string, names:readonly string[], how:string):Promise<{ svg:string } | { fault:string }> {
		const { runner, signal } = call;
		const options = this._layoutWriter!;
		const run = options.model === undefined ? runner.mind?.thinksWith.run : this.director.getModel(options.model)?.run;
		if (!run) {
			return { fault: 'no model writes layouts here' };
		}
		const slots = this._layouts.get(what)?.slots ?? {};
		const standing = Object.fromEntries(names.flatMap((name, i):[string, Slot][] => {
			const slot = slots[name] ?? (what === SCREEN ? spotSlot(this._panels.get(name)!.at!) : { x: 0, y: i * 100 / names.length, width: 100, height: 100 / names.length });
			return slot ? [[name, slot]] : [];
		}));
		const writer = new SvgWriter({
			run,
			priority: WRITER_PRIORITY,
			precedence: Math.max(GAMEMASTER_PRECEDENCE, runner.mind?.setting('precedence') ?? 0) + 1,
			reasoningBudget: options.reasoningBudget ?? 128,
			rounds: options.rounds ?? 2,
			who: `Layout writer (of ${runner.id})`,
			...signal ? { signal } : {},
			watch: (event) => internalsOf(this.director).tell('onThought', event),
		});
		return writer.write({
			system: [writerConventions(what === SCREEN ? 'a game\'s screen' : `the ${what} panel on a game's screen`), ...options.instructions ?? []].join('\n'),
			user: [`Names to place: ${names.join(', ')}`, 'The layout as it stands:', ...slotLines(standing), `Asked: ${how}`].join('\n'),
			check: (svg) => faultText(readLayout(svg, names, slots).faults, what, names),
		});
	}

	/**
	 * The rows `arc` holds, each of one of its kinds as its block reads it, a section with its own, what `writer` wrote in
	 * prose kept in ids; else what is wrong with one.
	 */
	private rowsOf(arc:Arc, writer:string):Control[] | string {
		const rows = this.readRows(arc, writer);
		const names = typeof rows === 'string' ? [] : flatRows(rows).flatMap((row) => row.name ?? []);
		const twice = names.find((name, i) => names.indexOf(name) !== i);
		return twice === undefined ? rows : `two controls called ${twice}: give each its own name`;
	}

	/** The rows `arc` holds, as {@link rowsOf} reads them, names not yet compared. */
	private readRows(arc:Arc, writer:string):Control[] | string {
		const rows:Control[] = [];
		for (const { verb, args } of arc) {
			if (verb === SECTION) {
				const inner = this.readRows(isArc(args.arc) ? args.arc : [], writer);
				if (typeof inner === 'string') {
					return inner;
				}
				rows.push({ kind: SECTION, name: String(args.name), rows: inner });
				continue;
			}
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
				...isCountMap(args.uses) && Object.keys(args.uses).length > 0 ? { uses: this.itemsOf(args.uses, writer) } : {},
				...spec,
				...own.length > 0 ? { args: Object.fromEntries(own.map(([key, value]) => [key, prose(key, value)])) } : {},
			} as Control;
			const unknown = Object.keys(row.uses ?? {}).find((item) => this.director.world?.isItem?.(item) === false);
			const problem = row.does !== undefined && row.arc ? `does ${row.does} or runs a block, not both`
				: kind.press && row.does === undefined && !row.arc ? `needs a block${this._actions.size > 0 ? ' or does=' : ''}`
					: unknown !== undefined ? `uses ${unknown}, and there is no item ${unknown}` : type?.check?.(row);
			if (problem) {
				return `${verb} ${row.name} ${problem}`;
			}
			rows.push(row);
		}
		return rows;
	}

	/** `uses` with each item `writer` names by a row its mind calls so (`TomasPigeon1`) named by its kind. */
	private itemsOf(uses:CountMap, writer:string):CountMap {
		const runner = internalsOf(this.director).runners.rows.get(writer)?.runner;
		const kindOf = (item:string):string => (runner && internalsOf(this.director).worldVerbs.rowOf(runner, item, writer)?.type) ?? item;
		const items:CountMap = {};
		Object.entries(uses).forEach(([item, count]) => items[kindOf(item)] = (items[kindOf(item)] ?? 0) + count);
		return items;
	}

	/** `call`'s taking off of its thing's controls. */
	private removeBy(call:RunnerCall<TEntity>):ArcResult {
		const thing = String(call.args.thing);
		if (this._panels.get(thing)?.on === undefined) {
			return { status: 'failed', verb: call.verb, reason: (name) => `${name(thing)} has no controls` };
		}
		return this.reportChange(call, () => this.putAdded(thing, undefined), { act: `took the controls off ${thing}`, sets: `controls ${thing}` });
	}

	/** {@link put} by a mind's `add_control` or `remove_control`: a panel a save's journal puts up again, so a save that loads takes it down first ({@link load}). */
	private putAdded(name:string, panel:Panel | undefined):Made {
		const was = this._added.has(name);
		const made = this.put(name, panel);
		if (!made.ok) {
			return made;
		}
		this._added.add(name);
		return { ok: true, undo: () => {
			made.undo?.();
			if (!was) {
				this._added.delete(name);
			}
		} };
	}

	/**
	 * A save loads, or the runners are cleared: the panels minds put up come off, rows and all, and the panels and layouts
	 * are the game's own again, as the save's journal puts minds' up again; the rows of the game's own are put again once the runners are ({@link runnersWired}).
	 */
	public override load():void {
		for (const name of this._added) {
			this.takeDown(name);
			this.place(name, undefined);
		}
		this._added.clear();
		this._standing.clear();
		this._held.clear();
		for (const [name, panel] of this._gamePanels) {
			if (this._panels.get(name) !== panel) {
				this.put(name, panel);
			}
		}
		this._layouts.clear();
		this._gameLayouts.forEach((layout, what) => this._layouts.set(what, layout));
	}

	/**
	 * The rows of each panel put up before there were runners to put them on (`ControlKind.put`) are put now; throws for
	 * one refused. Each control that returns and whose value the library keeps is at rest, as no one holds it.
	 */
	public override runnersWired():void {
		const values = this.director.values;
		for (const [name, panel] of this._panels) {
			const made = this._standing.has(name) ? { ok: true } : this.standUp(name, panel);
			if (!made.ok) {
				throw new Error(`ArcDirector: ${showNamingText(made.reason ?? 'refused')}`);
			}
			for (const row of this.keptBy(panel).filter((one) => this._kinds.get(one.kind)?.returns)) {
				values.set(holderOf(panel), row.name!, values.getRest(holderOf(panel), row.name!)!, holderOf(panel));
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
			takeBacks.push(values.remove(holderOf(before!), row.name!).undo!);
		}
		for (const row of kept) {
			const made = values.declare(holderOf(panel!), row.name!, { ...row, type: this.holdsOf(row) });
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
		if (!panel) {
			takeBacks.push(this.dropLayouts(name));
		}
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
		for (const control of flatRows(panel?.rows ?? [])) {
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
		return { control, panel: panel.name!, ...thingOf(panel), body: panel.on === undefined ? undefined : this.director.world?.find(panel.on), getRunner: () => (panel.on === undefined ? undefined : internalsOf(this.director).runners.getOrAddRunner(panel.on)) };
	}

	/** The rows of panel `name` its kinds put, taken off. */
	private takeDown(name:string):void {
		this._standing.get(name)?.reverse().forEach((off) => off());
		this._standing.delete(name);
	}

	/** The rows of `panel` that set a value the library keeps: not the game's own. */
	private keptBy(panel:Panel | undefined):Control[] {
		return flatRows(panel?.rows ?? []).filter((row) => row.name !== undefined && this.holdsOf(row) && !this.director.values.isGameValue(holderOf(panel!), row.name));
	}

	/** `panel` up as `name`, by that name, or none, indexed by the thing it is on. */
	private place(name:string, panel:Panel | undefined):void {
		const before = this._panels.get(name);
		if (before?.on !== undefined) {
			this._onThing.get(before.on)?.delete(name);
		}
		if (!panel) {
			this._panels.delete(name);
			[...this._held.keys()].filter((key) => key.startsWith(`${name}\n`)).forEach((key) => this._held.delete(key));
			return;
		}
		this._panels.set(name, { ...panel, name });
		if (panel.on !== undefined) {
			getOrAdd(this._onThing, panel.on, () => new Set<string>()).add(name);
		}
	}

	/** On a watch tick, each screen panel whose `staysUntil` holds as its writer sees the world (else its viewer) comes off. */
	public override beforeWatches({ watch }:FeatureTick):void {
		if (!watch) {
			return;
		}
		for (const [name, panel] of [...this._panels]) {
			const who = panel.writer ?? panel.for;
			if (panel.staysUntil !== undefined && who !== undefined && this.director.isMet(who, panel.staysUntil)) {
				this.put(name, undefined);
				this.reportChangeEnded(`ui ${name}`);
			}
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
		// A screen panel is worked by the hand of whoever sees it.
		const named = this._panels.get(thing);
		if (named && named.on === undefined) {
			return fail(screenOnly(thing));
		}
		// Every panel on the thing, whatever name it went up under, its own first: a row named on two goes by the first.
		const used = sortBy([...this._onThing.get(thing) ?? []], (name) => (name === thing ? 0 : 1)).flatMap((name) => flatRows(this._panels.get(name)!.rows).filter((one) => this.isUsed(one)).map((row) => ({ panel: this._panels.get(name)!, row })));
		const found = used.find((one) => one.row.name === control);
		if (!found) {
			const names = uniq(used.map((one) => one.row.name!));
			return fail((name) => (names.length === 0 ? `${name(thing)} has no controls` : `${name(thing)} has no ${control}: ${names.join(', ')}`));
		}
		const { panel, row } = found;
		const to = call.args.to === '' ? undefined : call.args.to;
		const values = this.director.values;
		const value = this.holdsOf(row) && to !== undefined ? values.read(thing, control, to, runner.id) : undefined;
		// The game refuses before anyone walks there.
		const refused = (this.holdsOf(row) ? this.valueRefusal(thing, row, to, value) : this.usesOf(panel, row, runner.id, verb).short) ?? this.refusalOf(this.useOf(panel, control, runner.id, value, target));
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

	/** Why `row` of `thing` may not be set to `to`, read as `value`: one worked by hand (it returns, or holds parts), read only, given nothing, or given what it does not take. */
	private valueRefusal(thing:string, row:Control, to:number | boolean | string | undefined, value:JsonValue | undefined):string | undefined {
		const values = this.director.values;
		const name = row.name!;
		if (this._kinds.get(row.kind)?.returns) {
			return `${name} is ${WORKED_BY_HAND}`;
		}
		const now = values.get(thing, name);
		if (now !== null && typeof now === 'object') {
			const count = Object.keys(now).length;
			return `${name} holds ${count} ${Object.values(now).every((part) => typeof part === 'number') ? 'numbers' : 'values'}: it is ${WORKED_BY_HAND}`;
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
		// A step granted it (a block's, an item's effect) works the thing from where it is, as a tune of it does.
		if (runner instanceof Gamemaster || !worksByHand(call)) {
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
		if (isEqual(value, values.get(holderOf(panel), name))) {
			return { ok: true };
		}
		const done = row.does === undefined ? undefined : this._actions.get(row.does)!.run(this.useOf(panel, name, by, value));
		if (done && !done.ok) {
			return done;
		}
		const made = values.set(holderOf(panel), name, value, by);
		if (!made.ok) {
			done?.undo?.();
			return made;
		}
		this.tell({ who: by, panel: panel.name!, ...thingOf(panel), control: name, value: values.get(holderOf(panel), name) });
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
			this.tell({ who: by, panel: panel.name!, ...thingOf(panel), control: row.name! });
		}
		return result;
	}

	/**
	 * What `row` does for a press by `by` aimed at `target`: the game's action it `does`; else its block, granted as an
	 * item's effect is, its `user` `by` and its `target` `target`, in place as `by`'s own step where `by` is its thing (a
	 * character's own controls), else set going on its thing's runner, the press done at once. Refused where the row no
	 * longer stands (replaced while its kind's press waited), while the thing is still at a block, for a block that names a
	 * target pressed with none, for one whose orders could not be given now ({@link ordersRefusal}), and for one whose
	 * `uses` neither the thing nor its presser can cover ({@link usedBy}). What it used up is given back where what it does
	 * is refused, or its block fails at its first step; once a step past that ran, it stays used up. A block that fails
	 * after the press is told ({@link toldStopped}).
	 */
	private async run(panel:Panel, row:Control, by:string, verb:string, target:string | undefined):Promise<ArcResult> {
		const name = row.name!;
		const fail = (reason:ArcResult['reason']):ArcResult => ({ status: 'failed', verb, reason });
		const where = (named:(id:string)=>string):string => (panel.on === undefined ? panel.name! : named(panel.on));
		const pressed = (named:(id:string)=>string):string => `pressed ${name} on ${where(named)}`;
		if (!flatRows(this._panels.get(panel.name!)?.rows ?? []).includes(row)) {
			return fail((named) => `${where(named)} has no ${name}`);
		}
		if (row.does !== undefined) {
			const paid = this.usedBy(panel, row, by, verb);
			const done = paid.ok ? this._actions.get(row.does)!.run(this.useOf(panel, name, by, undefined, target)) : paid;
			if (!done.ok) {
				paid.undo?.();
			}
			return done.ok ? { status: 'ok', verb, reason: pressed } : fail(done.reason ?? 'refused');
		}
		const { runners, dispatcher } = internalsOf(this.director);
		// A screen panel's block is its presser's own step, as a character's own controls' are.
		const self = panel.on === undefined || by === panel.on ? runners.rows.get(by)?.runner : undefined;
		if (row.arc && target === undefined && namesWord(row.arc, this.director.verbs, TARGET)) {
			return fail((named) => `${name} needs a target: operate(${self ? 'me' : where(named)}, ${name}, target=PersonA)`);
		}
		const thing = panel.on ?? by;
		if (row.arc && !self && panel.on === undefined) {
			return fail((named) => `${named(by)} cannot do ${name}'s block: ${SCREEN_BUTTON}`);
		}
		if (row.arc && !self && this.director.world?.find(thing) === undefined) {
			return fail((named) => `there is no ${named(thing)}`);
		}
		const runner = row.arc && (self ?? runners.getOrAddRunner(thing));
		if (runner && runner !== self && runner.liveArc) {
			return fail((named) => `${named(thing)} is still at it`);
		}
		// One doing a block in place does it once at a time.
		const doing = `${panel.name}\n${name}\n${by}`;
		if (runner === self && this._doing.has(doing)) {
			return fail(`${name} is still at it`);
		}
		const steps = row.arc && this.boundIn(row.arc, thing, by, target);
		// Who set it going is one its orders reach (`canCommand`), so its orders are checked as from it.
		const automaton = runner instanceof Automaton && runner !== self ? runner : undefined;
		if (automaton) {
			automaton.user = by;
		}
		const refused = steps && runner && runner !== self ? this.ordersRefusal(runner, steps, thing, name) : undefined;
		const paid:Made = refused === undefined ? this.usedBy(panel, row, by, verb) : { ok: false, reason: refused };
		if (!paid.ok) {
			if (automaton) {
				automaton.user = undefined;
			}
			return fail(paid.reason ?? 'refused');
		}
		if (!steps || !runner) {
			return { status: 'ok', verb, reason: pressed };
		}
		if (runner === self) {
			this._doing.add(doing);
			const result = await dispatcher.runInPlace(runner, verb, steps, true).finally(() => this._doing.delete(doing));
			if (result.status !== 'ok') {
				paid.undo?.();
			}
			// Its presser hears how it went; who put the panel up is told as a thing's controls' maker is.
			if (result.status === 'failed' && panel.on === undefined) {
				this.toldStopped(panel.name!, panel, row, by, result);
			}
			return result.status === 'ok' ? { status: 'ok', verb, reason: pressed } : result;
		}
		void runner.enact(granted(steps)).then((result) => {
			if (result.status !== 'failed') {
				return;
			}
			// What ran before a later step failed stands, so what paid for it does too.
			if (!runner.hasRunPastFirstStep()) {
				paid.undo?.();
			}
			this.toldStopped(thing, panel, row, by, result);
		});
		return { status: 'ok', verb, reason: pressed };
	}

	/**
	 * `row` of `panel`'s block, set going by `by`'s press on `where` (its thing, or a screen panel's name), failed as
	 * `result`, told by its step and why (`Cage's Send failed at its tell: Bram takes no orders from Cage`): logged, to
	 * whoever perceives the thing, to who added the controls where they do not (on the screen, to them alone), and to
	 * `onBlockFailed`.
	 */
	private toldStopped(where:string, panel:Panel, row:Control, by:string, result:ArcResult):void {
		const { on: thing, writer } = panel;
		const control = row.name!;
		const text:NamingText = (show) => `${thing === undefined ? where : show(where)}'s ${control} failed at its ${result.verb ?? 'step'}: ${showNamingText(result.reason ?? 'failed', show)}`;
		this.director.log({ name: where, message: showNamingText(text) });
		const event:MindEvent = { kind: 'Stopped', text, ...thing === undefined ? {} : { who: [thing] } };
		if (thing !== undefined) {
			this.director.pushEvent(event);
		}
		if (writer !== undefined && (thing === undefined || !internalsOf(this.director).isPerceivedBy(event, writer))) {
			this.director.pushEvent({ ...event, knownBy: [writer] });
		}
		callEach('onBlockFailed', this._failedListeners, [{ who: by, panel: panel.name!, ...thingOf(panel), control, result }], (entry) => this.director.log(entry));
	}

	/**
	 * What a press of `row` of `panel` by `by` uses up (`Control.uses`), out of what the thing holds, else out of what
	 * `by` carries, as `verb`'s transfers; and why not, where they are short between them (`Cage's Send is short of 1
	 * Paper: put it in Cage or carry it`).
	 */
	private usesOf(panel:Panel, row:Control, by:string, verb:string):{ moves:Transfer<TEntity>[]; short?:NamingText } {
		const { moves, short } = usedUp(this.director, panel.on === undefined ? [by] : [panel.on, by], row.uses ?? {}, verb);
		const missing = bundleText(Object.fromEntries(short.map(({ item, count, has }) => [item, count - has])));
		const them = short.length === 1 && short[0]!.count - short[0]!.has === 1 ? 'it' : 'them';
		const on = panel.on;
		return short.length === 0 ? { moves } : { moves, short: (show) => (on === undefined ? `${row.name} is short of ${missing}: carry ${them}` : `${show(on)}'s ${row.name} is short of ${missing}: put ${them} in ${show(on)} or carry ${them}`) };
	}

	/** What a press of `row` of `panel` by `by` uses up ({@link usesOf}), taken now, all or nothing; its undo gives each back to where it came from. */
	private usedBy(panel:Panel, row:Control, by:string, verb:string):Made {
		if (!row.uses) {
			return { ok: true };
		}
		if (!this.director.world?.transfers) {
			return { ok: false, reason: 'this world moves nothing (no withWorld transfers)' };
		}
		const { moves, short } = this.usesOf(panel, row, by, verb);
		return short ? { ok: false, reason: short } : settleDeal(this.director, moves);
	}

	/**
	 * Why an order or a `tell` at the root of `arc`, which `runner` is about to run for its thing `thing`, could not be
	 * given now: it finds no one (`no one is in Carriage to take Go's order`), one who takes no orders from the thing (whom
	 * `tell` reaches as `command` does), what none of them can do (`Forge's Oath asks Mira to sheath, which Mira cannot
	 * do`), or what else `Dispatcher.checkOrder` refuses; none where each could.
	 */
	private ordersRefusal(runner:ArcRunner<TEntity>, arc:Arc, thing:string, button:string):ArcResult['reason'] {
		const { dispatcher, watches } = internalsOf(this.director);
		const catalog = watches.catalog(runner);
		for (const step of arc.filter((one) => isOrder(one) || one.verb === 'tell')) {
			const named = dispatcher.charactersIn(String(step.args.who ?? ''), catalog);
			const barred = this.barredFrom(runner, named);
			if (barred.length > 0) {
				return (show) => `${barred.map((one) => show(one.id)).join(', ')} takes no orders from ${show(thing)}`;
			}
			if (named.length === 0) {
				const isHeld = mentions(String(step.args.who ?? ''), UNITS);
				return (show) => (isHeld ? `no one is in ${show(thing)} to take ${button}'s order` : `no one takes ${button}'s order on ${show(thing)}`);
			}
			if (!isOrder(step)) {
				continue;
			}
			const beyond = dispatcher.getVerbsBeyond(named, isArc(step.args.arc) ? step.args.arc : []);
			if (beyond.length > 0) {
				return (show) => `${show(thing)}'s ${button} asks ${joinAnd(named.map((one) => show(one.id)))} to ${joinAnd(beyond)}, which ${named.length === 1 ? `${show(named[0]!.id)} cannot` : 'none of them can'} do`;
			}
			const call = dispatcher.call(runner, step, runner.body, NEVER);
			const order = 'status' in call ? call : dispatcher.checkOrder(call);
			if ('status' in order) {
				return order.reason ?? 'refused';
			}
		}
		return undefined;
	}

	/**
	 * Why a root order or `tell` of a block of `rows`, put on `thing`, could not be given by anyone's press: one it names
	 * outright takes no orders from the thing as it stands, set going by no one ({@link barredFrom}), said with whom it
	 * orders and how that is written ({@link orderedText}). Whom `user`, `target` and `units` name is known at a press
	 * ({@link ordersRefusal}).
	 */
	private namedRefusal(rows:Control[], thing:string):NamingText | undefined {
		for (const row of flatRows(rows)) {
			for (const step of (row.arc ?? []).filter((one) => isOrder(one) || one.verb === 'tell')) {
				const character = this.director.character(String(step.args.who ?? ''));
				// Its thing gets a runner only where a block names someone outright, as it would at a press.
				const runner = character && internalsOf(this.director).runners.getOrAddRunner(thing);
				if (runner && this.barredFrom(runner, [character]).length > 0) {
					return this.orderedText(runner, row, step.verb, thing, character.id);
				}
			}
		}
		return undefined;
	}

	/**
	 * Whom `runner`, at work for `thing`, orders by `verb` in `row`'s block, in place of `named`: who used it, where the row
	 * is used (a law has no user), and whom it holds, where the world holds anyone in anything (`Cage orders only whoever
	 * uses it, not Bram`). Where it may hold someone, an order is told how it is written for them (`: command(user) or
	 * command(units)`); a `tell` is not, as its words are meant for `named`.
	 */
	private orderedText(runner:ArcRunner<TEntity>, row:Control, verb:string, thing:string, named:string):NamingText {
		const isThing = runner instanceof Automaton;
		const holds = isThing && !!this.director.world?.transfers?.getHolder;
		const words = [isThing && this.isUsed(row) ? USER : '', holds ? UNITS : ''].filter(Boolean);
		if (words.length === 0) {
			return (show) => `${show(named)} takes no orders from ${show(thing)}`;
		}
		const whom = joinAnd(words.map((word) => (word === USER ? 'whoever uses it' : 'whom it holds')));
		const ways = holds && verb !== 'tell' ? `: ${words.map((word) => `${verb}(${word})`).join(' or ')}` : '';
		return (show) => `${show(thing)} orders only ${whom}, not ${show(named)}${ways}`;
	}

	/** Those of `named` who take no orders from `runner`: whom it may order is `ArcRunner.canCommand`'s to say. */
	private barredFrom(runner:ArcRunner<TEntity>, named:readonly Character<TEntity>[]):Character<TEntity>[] {
		return named.filter((one) => !runner.canCommand(one));
	}

	/** `arc` as its thing `thing` runs it: `me` its thing, `user` `user` and `target` `target`, wherever they name someone. */
	private boundIn(arc:Arc, thing:string, user:string, target:string | undefined):Arc {
		return bindWords(arc, this.director.verbs, new Map([[USER, user], ...target === undefined ? [] : [[TARGET, target] as const]]), new Map([['me', thing]]));
	}

	/** Why `use` may not be made: the game's refusal ({@link ControlsOptions.refusesUse}), none for any falsy answer. */
	private refusalOf(use:ControlUse<TEntity>):NamingText | undefined {
		return writtenText((name) => this._refusesUse(use, name) || undefined);
	}

	/**
	 * Why `use`, made by the game's own hand, may not be: where its user is a character (the player) and it is on a
	 * thing, the requirements its `operate` of it would meet; then the game's refusal. A user that is none (a trap, a blow) is held to the game's alone.
	 */
	private handRefusal(use:ControlUse<TEntity>):NamingText | undefined {
		const { thing, control, by, value, target } = use;
		const character = this.director.character(by);
		const to:Step['args'] = value === undefined || typeof value === 'object' ? {} : { to: value };
		const unmet = character && thing !== undefined && internalsOf(this.director).dispatcher.unmetStep(character, { verb: 'operate', args: { thing, control, ...to, ...target === undefined ? {} : { target } } });
		return unmet ? unmet.reason ?? 'refused' : this.refusalOf(use);
	}

	/** One use of control `control` of `panel` by `by`, as the game's action for it is told. */
	private useOf(panel:Panel, control:string, by:string, value?:JsonValue, target?:string):ControlUse<TEntity> {
		return { panel: panel.name!, ...thingOf(panel), body: panel.on === undefined ? undefined : this.director.world?.find(panel.on), control, by, ...value === undefined ? {} : { value }, ...target === undefined ? {} : { target } };
	}

	private tell(used:Operated):void {
		this._listeners.forEach((fn) => fn(used));
	}
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/** {@link ControlsFeature}: `withControls({ kinds, actions, reach, refusesUse, spots, layoutWriter })`, then `getControls()!.addPanel({ on, rows })` for the game's own. */
		withControls(options?:ControlsOptions<TEntity>):this;
		getControls():ControlsFeature<TEntity> | undefined;
	}
}
export function withControls<TEntity>(this:ArcDirector<TEntity>, options:ControlsOptions<TEntity> = {}):ArcDirector<TEntity> {
	return this.configureFeature(ControlsFeature<TEntity>, () => new ControlsFeature<TEntity>(), (feature) => feature.configure(options));
}

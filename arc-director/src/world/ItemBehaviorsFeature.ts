import { Channel } from '../arc/Channel.js';
import { formatArc } from '../arc/arc-format.js';
import { parseArcText } from '../arc/arc-parse.js';
import { eachStep, isArc, type Arc, type ArcResult, type Step } from '../arc/arc-types.js';
import { argOf, type VerbDef, type VerbRegistry } from '../arc/stock-verbs.js';
import { EFFECT_ITEM } from '../arc/validate.js';
import type { ArcRunner } from '../character/arc-runner.js';
import { Character } from '../character/Character.js';
import type { NameOf, NamingText } from '../character/text-with-ids.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import { isByCharacter } from '../director/calls.js';
import type { RunnerCall } from '../director/director-types.js';
import { Feature, type PromptPart, type WatchKernels } from '../director/Feature.js';
import { parse } from '../expr/expr-parse.js';
import type { ExprVal } from '../expr/expr-types.js';
import { internalsOf } from '../internals.js';
import type { JsonValue, Scalar } from '../json.js';
import { bindWords } from '../mind/ids.js';
import type { Mind } from '../mind/mind.js';
import { showArc } from '../mind/prompt.js';
import { rowsOf, type ItemRow, type ItemWords } from '../perception/carrying.js';
import { SightFeature } from '../perception/SightFeature.js';
import { settleDeal } from './deal.js';
import { entityOf, REMAINING, REMAINING_VALUE, STATE_AT, stateNow, storedState, type ItemState, type ItemValue } from './item-state.js';
import { TransferKind, type ItemOutcome, type Transfer } from './world-types.js';
import { groupBy } from '../utils/collections.js';
import type { Made } from './worldbuilding-types.js';
import { unfitStep } from './writer-bound.js';

/** What runs when one of an item behavior's triggers fires. */
export interface ItemEffect {
	/**
	 * Arc text, run as the holder's own steps whatever its kit: `me` is the holder, and so is `user`, `target` the `target` arg of the step
	 * that fired it, or what the step found (`ArcResult.value`: whom a bare `attack()` went for), `item` the copy it runs for (`use(item)`: the game's use of it), `item.<name>` a value of that
	 * copy (its `state`), which `let item.<name> = …` sets. Naming the copy `item`, not its type, keeps an effect right on
	 * a type made like it (`item(X, like=…)`). Where
	 * `target` names an item its holder carries, `target.<name>` reads and sets that copy's values the same way.
	 */
	arc:string;
	/** It runs this many times in all, then never again. Omitted: every time. */
	times?:number;
	/**
	 * Taken from the copy's `remaining` (1 to start) once its Arc ends `ok`: `0.5` gives two sips. At 0 the copy is gone,
	 * deleted by a `consume` transfer ({@link TransferKind.Destroy}). Omitted: none. Where the game keeps no item state (`setItemState`),
	 * any amount uses the copy up at once.
	 */
	consumes?:number;
}

/** What an item type does (`withItemBehaviors`): its effects, the values each copy keeps, and the line its holder reads on how to use it. */
export interface ItemBehavior {
	/**
	 * Each effect by the trigger that fires it. `verb.arg`: a step of that verb naming the item in that arg; `use.item`
	 * runs in place of the host's `useItem`. A bare verb (`hex`): a step of it done with the item in hand
	 * (`Inventory.held`), naming it in none of its args. `receive`: the item reaches a new holder, by any verb.
	 */
	effects:{ readonly [trigger:string]:ItemEffect };
	/**
	 * Each value a copy keeps, by name: charges, rust, oil. A bare scalar is one minds never read; an {@link ItemValue} is
	 * shown where its `show` gives words (`Lantern (oil 0.4)`), and watches read it (`Lantern.oil < 0.2`). Its effects
	 * set them with `let item.<name> = …`, which no other Arc may do. `remaining` (`{ start: 1, min: 0 }`, shown as
	 * `half left`) is there for any type with an effect that `consumes`. `at` is no value's name.
	 */
	state?:{ readonly [name:string]:Scalar | ItemValue };
	/** The name minds call a copy in this state (`HalfHealthPotion`), which its holder's book numbers on a clash. Default: the type. */
	name?(state:ItemState):string;
	/**
	 * A watch, read as the holder (`me`): until it holds, the item does not leave its holder, by drop, give, steal or any
	 * other move but its own `consumes`. `false`: never. Omitted: it moves freely. Once it holds, it moves as any item does.
	 */
	staysWithHolderUntil?:string | false;
	/**
	 * One short line on how to use it, shown after it in its holder's carrying list: `FireballScroll (use on a target:
	 * casts Fireball)`. It reaches the holder's prompt, the model's context, on every thought for as long as the character
	 * has the item, so keep it short. It is not what the item is: that is its description (`getDescription`, read on
	 * `examine`). Omitted: made from `effects`, how to use it first (`use.item` before the other triggers), with those used
	 * up left out. Given with no effects, it teaches what the game does with the item itself (`use on a Tree: fells it`).
	 */
	help?:string;
}

/** What an `item` step makes (its `makes`): the item type it names, the type it is made like, and what it does. */
export interface MadeItem {
	name:string;
	/** The type it is made as, where it is a new one; none where it gives effects to a type there is. */
	like?:string;
	/** Its behavior: `like`'s, with the step's own over it. */
	behavior:ItemBehavior;
}

/** What makes the item kinds `item` names (`withItemBehaviors`): a game's world-building host, as a rule. */
export interface ItemKinds {
	/**
	 * A new kind of item called `name`, made as the item `like` is: how it looks and is held, and what the game does with
	 * it. `spawn` and the transfers then know it by that name. Its undo takes it away.
	 */
	makeItemKind(name:string, like:string):Made;
}

/** What an item's block holds: its effects. */
const ITEM_PARTS = {
	effect: {
		args: { on: 'string', times: 'number?', consumes: 'number?', arc: 'arc' },
		help: 'its steps, run as whoever holds it, me (also user), each time they do the verb on names with it in hand, aimed at target; on=use.item when they use it, on=receive when they get it; times= in all, then never again; consumes=0.5 uses up half of it',
	},
} as const satisfies { readonly [verb:string]:VerbDef };

/** `item`, its block holding effects: there where the game makes item kinds ({@link ItemKinds}). */
const ITEM_VERB_DEFS = {
	item: {
		args: { name: 'string', like: 'string?', help: 'string?', stays_until: 'expr?', arc: { kind: 'arc?', parts: ITEM_PARTS } },
		help: 'a new kind of item, made as the like item is and doing what it does, but for the effects in its block, each run as its holder does its on= verb with it in hand: on=use.item as they use it, on=receive as they get it; without like, gives effects to an item there is; help= the line its holder reads beside it; stays_until= a watch on its holder, me: until it holds, the item stays with them',
		channels: Channel.None,
	},
} as const satisfies { readonly [verb:string]:VerbDef };

/** How `item` is written, shown where a kit has it. */
const ITEM_EXAMPLE = 'item(CursedStaff, like=ShamanStaff, help="hexes, at a price") { effect(hex) { hurt(me, 3) } }';

/** An item type's behavior as checked: each effect's Arc read once, by its trigger, and each value it keeps. */
interface Checked {
	behavior:ItemBehavior;
	arcs:ReadonlyMap<string, Arc>;
	values:ReadonlyMap<string, ItemValue>;
}

/** How many times each effect ran, by item type and trigger. */
type Runs = { [type:string]:{ [trigger:string]:number } };

/** Who used an item, as its effect names them: its holder, as a control's block names who used it. */
const USER = 'user';

/** The words an effect's help line says of a first arg. */
const SAID = new Map([['me', 'you'], ['target', 'the target']]);

/**
 * What item types do (`withItemBehaviors`): effects that make an item's holder do something, keyed by trigger, and the
 * values each copy keeps. The game owns the item (its mesh, description, inventory) and its state: the values a copy
 * keeps travel on the game's own item, hand, pack, chest, ground and save alike (`HostWorld.setItemState`); this
 * feature declares them, works out what changes over time when read, and words them for minds. An effect that only
 * changes game state (a potion's hit points) stays the game's `useItem`. Effects are trusted by construction: checked
 * once against every registered verb, they run as written whoever holds the item, a farmer's scroll casting though no
 * farmer can. Where the game makes item kinds ({@link ItemKinds}), a mind whose kit has `item` (a gamemaster's) gives
 * them in play ({@link make}), which every feature hears of ({@link Feature.changeMade}): world-building journals a builder's.
 *
 * A trigger fires once a host verb's step ends `ok`. A bare verb fires for each item type `Inventory.held` lists, in
 * that order, main hand first; what is in a pack never does, nor an item the step names in an arg (its `verb.arg` covers
 * it). Two types both fire; two of one type fire once. The steps of an effect fire no triggers. `use.item` runs in
 * place of its step; an item used with none does what the game does with it, then fires its bare `use` (an apple
 * eaten). The rest run after their steps, beside whatever the holder does next. How often each effect ran is saved.
 *
 * An effect runs on the copy its step named, or the first of its type in hand, then carried: a change splits that copy
 * off its stack under a new id (`setItemState`), and the effect's later steps, its `consumes` and the consume at 0 stay
 * on it. A value that changes over time (`rate`) is worked out from the copy's stamp (`at`) whenever it is read.
 */
export class ItemBehaviorsFeature<TEntity = unknown> extends Feature<TEntity> {
	public override readonly saveKey = 'itemBehaviors';
	private readonly _behaviors = new Map<string, Checked>();
	/** How many times each effect ran, by item type and trigger: what `times` counts. */
	private _runs:Runs = {};
	/** The signals of the steps effects run, whose calls fire no triggers. */
	private readonly _effectSteps = new WeakSet<AbortSignal>();
	/** The item each `use` step uses, by its signal, where the game does what it does with it: its bare `use` fires once it is done. */
	private readonly _used = new WeakMap<AbortSignal, ItemRow>();
	/** What makes the item kinds `item` names, where the game gives it. */
	private _kinds:ItemKinds | undefined;

	/**
	 * `behaviors` by item type, each checked against `verbs`; a type given again is replaced. With `kinds`, `item` is
	 * there, its block holding effects. Throws on a trigger or an effect step that names a verb or arg `verbs` lacks, a `let
	 * item.<name>` of a value its `state` lacks, a value named `at`, a `staysWithHolderUntil` or `while` that does not read
	 * as a watch, and while a verb is named `receive`.
	 */
	public configure(behaviors:{ readonly [type:string]:ItemBehavior }, verbs:VerbRegistry, kinds?:ItemKinds):this {
		try {
			if (verbs.find('receive')) {
				throw new Error('no verb may be called \'receive\', an item behavior\'s trigger');
			}
			for (const [type, behavior] of Object.entries(behaviors)) {
				this._behaviors.set(type, check(type, behavior, verbs));
			}
		}
		catch (err) {
			throw new Error(`ArcDirector: ${messageOf(err)}`);
		}
		this._kinds = kinds ?? this._kinds;
		if (this.attached) {
			this.install();
		}
		return this;
	}

	public override install():void {
		if (this._kinds && !this.director.verbs.has('item')) {
			this.director.withVerbs((v) => v.add('item', { ...ITEM_VERB_DEFS.item, handler: (call) => this.makeBy(call), makes: (call) => this.itemOf(call) }));
		}
	}

	/** How `item` is written, where `mind`'s kit has it and the example's verb: a staff that hurts whoever hexes with it. */
	public override promptPart(mind:Mind<TEntity>):PromptPart | undefined {
		const verbs = mind.owner.activeVerbs();
		return verbs.has('item') && verbs.find('hurt') ? { section: `item makes a kind of item that does something, as a staff that hurts whoever hexes with it:\n${showArc(ITEM_EXAMPLE, verbs, mind.arcFormat)}` } : undefined;
	}

	/** An `item` step makes the item type it names, which the rest of its Arc may then aim at. */
	public override isMaking({ verb, args }:Step, name:string):boolean {
		return verb === 'item' && args.name === name;
	}

	/** An `item` step of a reply whose effects hold what `owner` could not give ({@link unfitOf}), found as the reply is read. */
	public override stepProblem(owner:ArcRunner<TEntity>, step:Step):NamingText | undefined {
		return step.verb === 'item' ? this.unfitOf(step.args, owner) : undefined;
	}

	/**
	 * `call`'s `item`: once made, every feature hears of it, with what takes it back. Its effects are held to what their
	 * writer could give ({@link unfitOf}), as their holder runs them; a granted one was held so as it was written.
	 */
	private makeBy(call:RunnerCall<TEntity>):ArcResult {
		const { name, like } = call.args;
		const unfit = call.isGranted ? undefined : this.unfitOf(call.args, call.runner);
		if (unfit) {
			return { status: 'failed', verb: call.verb, reason: unfit };
		}
		const act = typeof like === 'string' && like && like !== name ? `made ${String(name)}, like ${like}` : `gave ${String(name)} effects`;
		return this.reportChange(call, () => this.make(call.args as { [arg:string]:JsonValue }), { act });
	}

	/** Why the effects an `item` step's `args` give could not run as their holder's steps, written by `writer` ({@link unfitStep}). */
	private unfitOf({ name, arc }:{ readonly [arg:string]:unknown }, writer:ArcRunner<TEntity>):NamingText | undefined {
		const effects = isArc(arc) ? arc.flatMap((step) => (isArc(step.args.arc) ? [step.args.arc] : [])) : [];
		return unfitStep(this.director, effects, Character, writer, String(name));
	}

	/**
	 * What an `item` step makes: item type `name`, made by the game's {@link ItemKinds} as the type `like` is where that
	 * names another one, else one there is already. It does what `like` does (its effects, values and
	 * `staysWithHolderUntil`, its `help` where the block adds no effect, not its `name`), and the effects of its block as
	 * {@link configure} gives them, each `effect(on, times?, consumes?) { … }`, one replacing `like`'s on the same trigger;
	 * with `help` and `stays_until` (its `staysWithHolderUntil`) over those. A value its effects
	 * keep with `let item.<name> = …` starts at 0 on each new copy, and is never shown, but for one the type (or `like`) declares, which stays as declared. A type given again is replaced.
	 * Refused where an effect does not check, or the type is no item and is made
	 * like none. Its note says the triggers it has effects on now, and those whose effect it replaced or dropped. Its undo
 * takes the type away and gives back the behavior it had; values already on copies stay the game's.
	 */
	private make(args:{ readonly [arg:string]:JsonValue }):Made {
		const read = this.read(args);
		if (!('checked' in read)) {
			return { ok: false, reason: read.reason };
		}
		const { name, like, checked } = read;
		const before = this._behaviors.get(name);
		this._behaviors.set(name, checked);
		// What it does now, and what of what it did is gone, so a step that drops an effect never does so unseen.
		const [had, has] = [before?.behavior.effects ?? {}, checked.behavior.effects];
		const replaced = Object.keys(has).filter((on) => had[on] && had[on]!.arc !== has[on]!.arc);
		const dropped = Object.keys(had).filter((on) => !has[on]);
		const changes = [...replaced.length > 0 ? [`${replaced.join(', ')} replaced`] : [], ...dropped.length > 0 ? [`${dropped.join(', ')} dropped`] : []];
		const note = `${Object.keys(has).length > 0 ? `effects now on ${Object.keys(has).join(', ')}` : 'no effects now'}${changes.length > 0 ? ` (${changes.join('; ')})` : ''}`;
		const putBack = ():unknown => (before ? this._behaviors.set(name, before) : this._behaviors.delete(name));
		const made = like === undefined ? { ok: true } : this._kinds!.makeItemKind(name, like);
		if (!made.ok) {
			putBack();
			return made;
		}
		return { ...made, note, undo: () => {
			putBack();
			made.undo?.();
		} };
	}

	/** What `call`'s `item` makes, as {@link make} would make it; none where it would be refused. */
	private itemOf(call:RunnerCall<TEntity>):MadeItem | undefined {
		const read = this.read(call.args as { [arg:string]:JsonValue });
		return 'checked' in read ? { name: read.name, ...read.like === undefined ? {} : { like: read.like }, behavior: read.checked.behavior } : undefined;
	}

	/** `args` of an `item` step read: the type it names, the one it is made like, and its behavior checked; or why it is refused. */
	private read(args:{ readonly [arg:string]:JsonValue }):{ name:string; like:string | undefined; checked:Checked } | { reason:string } {
		const name = String(args.name ?? '');
		const like = typeof args.like === 'string' && args.like && args.like !== name ? args.like : undefined;
		const block = isArc(args.arc) ? args.arc : [];
		const currency = this.director.mindDefaults.currency;
		if (currency !== undefined && name.toLowerCase() === currency.toLowerCase()) {
			return { reason: `${currency} is the money everyone already has: transfer it, never make an item of it` };
		}
		if (like === undefined && this.director.world?.isItem?.(name) === false) {
			return { reason: `there is no item ${name}: like= names the one it is made as` };
		}
		const verbs = this.director.verbs;
		// Said without the trigger written, so a small model does not copy it back.
		if (block.some(({ args }) => !isTrigger(String(args.on), verbs))) {
			return { reason: `${name}'s effect: on= is use.item as its holder uses it, receive as they get it, or a verb they do with it in hand` };
		}
		const state:{ [name:string]:Scalar } = {};
		// Two effects on one trigger run as one, the steps of each in turn, where they agree on how often and how much.
		const byTrigger = groupBy(block, ({ args }) => String(args.on));
		const clash = [...byTrigger].find(([, same]) => same.some(({ args }) => args.times !== same[0]!.args.times || args.consumes !== same[0]!.args.consumes));
		if (clash) {
			return { reason: `two effects on ${clash[0]} say times= or consumes= apart: put all their steps in one effect(${clash[0]}) { … }` };
		}
		const effects = Object.fromEntries([...byTrigger].map(([on, same]):[string, ItemEffect] => {
			const arc = same.flatMap(({ args }) => (isArc(args.arc) ? args.arc : []));
			const { times, consumes } = same[0]!.args;
			eachStep(arc, verbs, (step) => {
				const [id, field] = step.let?.split('.') ?? [];
				if (id === EFFECT_ITEM && field !== REMAINING) {
					state[field] = 0;
				}
			});
			return [on, { arc: formatArc(arc, verbs), ...typeof times === 'number' ? { times } : {}, ...typeof consumes === 'number' ? { consumes } : {} }];
		}));
		const base = like === undefined ? undefined : this._behaviors.get(like)?.behavior;
		// The values its copies keep stay as declared: a value its effects set starts at 0 only where none is.
		const declared = (like === undefined ? this._behaviors.get(name)?.behavior : base)?.state;
		const behavior:ItemBehavior = {
			effects: { ...base?.effects, ...effects },
			state: { ...state, ...declared },
			...base?.help !== undefined && block.length === 0 ? { help: base.help } : {},
			...base?.staysWithHolderUntil !== undefined ? { staysWithHolderUntil: base.staysWithHolderUntil } : {},
			...typeof args.help === 'string' && args.help ? { help: args.help } : {},
			...typeof args.stays_until === 'string' && args.stays_until ? { staysWithHolderUntil: args.stays_until } : {},
		};
		try {
			return { name, like, checked: check(name, behavior, verbs) };
		}
		catch (err) {
			return { reason: messageOf(err) };
		}
	}

	/** The line on how to use item `type`, its `help` or made from its effects; none for a type with no behavior. */
	public helpOf(type:string):string | undefined {
		const checked = this._behaviors.get(type);
		if (!checked || checked.behavior.help !== undefined) {
			return checked?.behavior.help;
		}
		const verbs = this.director.verbs;
		const live = [...checked.arcs].filter(([trigger]) => this.effectOf(type, trigger)).sort(([a], [b]) => Number(b === 'use.item') - Number(a === 'use.item'));
		return live.map(([trigger, arc]) => `${triggerWords(trigger, arc, verbs)}: ${effectWords(arc, verbs)}`).join('; ') || undefined;
	}

	/**
	 * Every value of a copy of `type` that holds `state`, as it is now ({@link stateNow}): what the game reads for its own
	 * use (a half bottle's mesh, a rusty sword's damage).
	 */
	public stateNow(type:string, state?:ItemState):ItemState {
		return stateNow(this._behaviors.get(type)?.values ?? new Map(), state, this.director.time);
	}

	/**
	 * Gives the copy `item` in `holder` (a character, a chest, the item itself where it lies) `values`, the rest worked
	 * out to now and all stored as {@link storedState} says. The game's `setItemState` splits it off its stack where it is
	 * stacked; a copy whose `remaining` reaches 0 is consumed. Refused where the game keeps no item state.
	 * @returns The id of the changed copy.
	 */
	public set(holder:TEntity, item:ItemRow, values:ItemState):ItemOutcome {
		const world = this.director.world;
		const declared = this._behaviors.get(item.type)?.values;
		if (!world?.setItemState || !declared) {
			return { ok: false, reason: !declared ? `${item.type} keeps no values` : 'this world keeps no item state (no setItemState)' };
		}
		const stored = storedState(declared, { ...this.stateNow(item.type, item.state), ...values }, this.director.time);
		const done = world.setItemState(holder, item.id, stored);
		const itemID = done.itemID ?? item.id;
		if (done.ok && this.isUsedUp(item.type, stored)) {
			this.useUp(holder, item.type, itemID);
		}
		return { ...done, itemID };
	}

	/**
	 * `use`'s `use.item` effect for `item`, run in place of the host's `useItem`, on `target`: none where it has none left
	 * to run, or the step is an effect's own. So an effect that uses its own item (`use(HealingDraught)`, `consumes: 0.5`)
	 * has the game do what it does with it, and then takes its share.
	 */
	public override usesItem(call:RunnerCall<TEntity, Character<TEntity>>, item:ItemRow, target:string | undefined):Promise<ArcResult> | undefined {
		if (this._effectSteps.has(call.signal)) {
			return undefined;
		}
		const arc = this.fire(item.type, 'use.item');
		if (!arc) {
			this._used.set(call.signal, item);
			return undefined;
		}
		return this.run(call.runner, item, 'use.item', arc, target, String(call.args.item));
	}

	/**
	 * `row`'s name in its state, the words its values' `show` gives, and its help line. A copy that ran out unseen (a
	 * `rate`) is consumed as it is read ({@link hasRunOut}), and reads `used up` that once.
	 */
	public override itemWords(row:ItemRow):ItemWords | undefined {
		const checked = this._behaviors.get(row.type);
		if (!checked) {
			return undefined;
		}
		this.hasRunOut(row);
		const now = this.stateNow(row.type, row.state);
		const words = [...checked.values].flatMap(([name, value]) => value.show?.(now[name]) ?? []);
		return { name: checked.behavior.name?.(now), words, help: this.helpOf(row.type) };
	}

	/** Each `verb.arg` effect of an item the step names, the bare `use` of an item it used, then each bare-verb effect of an item in hand it does not name. */
	public override hostVerbEnded(call:RunnerCall<TEntity>, result:ArcResult):void {
		if (result.status !== 'ok' || !isByCharacter(call) || this._effectSteps.has(call.signal)) {
			return;
		}
		const { runner: character, body, verb, args } = call;
		const inventory = this.director.getInventory();
		const bag = inventory?.inventoryOf(body);
		const rows = bag ? rowsOf(bag) : [];
		const target = typeof args.target === 'string' && args.target ? args.target : typeof result.value === 'string' ? result.value : undefined;
		const named = Object.entries(args).filter((entry):entry is [string, string] => typeof entry[1] === 'string');
		for (const [arg, word] of named) {
			if (`${verb}.${arg}` !== 'use.item') {
				const row = inventory?.itemIn(character, word, rows);
				this.start(character, row ?? { id: word, type: word }, `${verb}.${arg}`, target, word);
			}
		}
		const used = this._used.get(call.signal);
		if (used) {
			this.start(character, used, verb, target, String(args.item));
		}
		const held = rows.filter((row) => bag?.held?.includes(row.id) && !named.some(([, word]) => word === row.id || word === row.type));
		for (const row of held.filter((one, i) => held.findIndex((other) => other.type === one.type) === i)) {
			this.start(character, row, verb, target);
		}
	}

	/** An item whose `staysWithHolderUntil` does not hold yet stays with the character holding it: every move but `consume` is refused. */
	public override refusesTransfer({ verb, thing, from }:Transfer<TEntity>, name:NameOf):string | undefined {
		const until = this._behaviors.get(thing)?.behavior.staysWithHolderUntil;
		if (until === undefined || verb === 'consume') {
			return undefined;
		}
		const holder = this.characterAt(from);
		return holder && (until === false || !this.director.isMet(holder.id, until)) ? `${name(thing)} will not leave ${name(holder.id)}` : undefined;
	}

	/**
	 * A copy made (a recipe's, a payout, what a spawn carries) of a type with a value that changes over time, made by the
	 * game stamped with the time it is made, so its values change from then on.
	 */
	public override makesTransfer(move:Transfer<TEntity>):(()=>void) | undefined {
		const values = this._behaviors.get(move.thing)?.values;
		if (move.kind !== TransferKind.Make || move.state?.[STATE_AT] !== undefined || ![...values?.values() ?? []].some((value) => value.rate)) {
			return undefined;
		}
		return this.director.world!.transfers!.transfer({ ...move, state: { ...move.state, [STATE_AT]: this.director.time } });
	}

	/** Each character a move hands an item with a `receive` effect, once a type. */
	public override dealSettled(moves:readonly Transfer<TEntity>[]):void {
		const reached = new Set<string>();
		for (const { thing, itemID, to } of moves) {
			const taker = this.characterAt(to);
			if (taker && this._behaviors.get(thing)?.arcs.has('receive') && !reached.has(`${taker.id} ${thing}`)) {
				reached.add(`${taker.id} ${thing}`);
				this.start(taker, { id: itemID ?? thing, type: thing }, 'receive');
			}
		}
	}

	/**
	 * Each item whose type keeps values a mind reads, that `runner` carries or sees (on the ground, in an open chest), by
	 * its type (the first: in hand, then carried, then in sight) and by its book's name for it: its values now and its
	 * `count`, so a watch reads `Lantern.oil < 0.2`. A field its type does not keep is a misuse that names those it does.
	 * One that ran out unseen is consumed, and is not there. Only a watch that reads such a name has it go through what it
	 * carries, and look around where it carries none.
	 */
	public override watchKernels(runner:ArcRunner<TEntity>):WatchKernels | undefined {
		if (![...this._behaviors.values()].some((checked) => checked.values.size)) {
			return undefined;
		}
		const book = runner.mind?.persona.names;
		const bound = (rows:readonly ItemRow[]):{ [name:string]:ExprVal } => Object.fromEntries(rows.filter((row) => this._behaviors.get(row.type)?.values.size && !this.hasRunOut(row)).reverse().flatMap((row):[string, ExprVal][] => {
			const entity = entityOf({ ...this.stateNow(row.type, row.state), count: row.count ?? 1 }, row.id);
			const named = book?.peek(row.id);
			return [[row.type, entity], ...named ? [[named, entity] as [string, ExprVal]] : []];
		}));
		// A type that keeps values, or its book's name for a thing that is no character.
		const mayName = (name:string):boolean => {
			const id = book?.resolve(name);
			return !!this._behaviors.get(name)?.values.size || (id !== undefined && !this.director.character(id) && book!.peek(id) === name);
		};
		let carried:{ [name:string]:ExprVal } | undefined;
		let seen:{ [name:string]:ExprVal } | undefined;
		const carry = ():{ [name:string]:ExprVal } => bound(this.director.getInventory()?.rowsOf(runner.id) ?? []);
		const look = ():{ [name:string]:ExprVal } => bound(this.director.getFeature(SightFeature)?.lookNow(runner.id)?.objects.flatMap((o):ItemRow[] => (o.item ? [{ id: o.id, ...o.item }] : [])) ?? []);
		return { lookup: (name) => (mayName(name) ? (carried ??= carry())[name] ?? (seen ??= look())[name] : undefined) };
	}

	/**
	 * `item`, as an effect's Arc reads its copy (`item.charges`), `user`, its holder, and each item type that keeps values a watch reads
	 * (`Lantern.oil`), so a reply that writes one is not turned down for naming something unknown.
	 */
	public override isKnown(name:string):boolean {
		return name === EFFECT_ITEM || name === USER || !!this._behaviors.get(name)?.values.size;
	}

	public override toJSON():JsonValue {
		return structuredClone({ runs: this._runs });
	}

	public override load(json:JsonValue | undefined):void {
		const saved = json && typeof json === 'object' && !Array.isArray(json) ? structuredClone(json) as { runs?:Runs } : {};
		this._runs = saved.runs ?? {};
	}

	/** Whether a copy of `type` that holds `state` has none left: its `remaining` at 0 now. */
	private isUsedUp(type:string, state?:ItemState):boolean {
		return Number(this.stateNow(type, state)[REMAINING] ?? 1) <= 0;
	}

	/** Whether `row` ran out unseen (a `rate`); consumed now from whoever holds it (`find` of its id) where so. */
	private hasRunOut(row:ItemRow):boolean {
		if (!this.isUsedUp(row.type, row.state)) {
			return false;
		}
		const holder = this.director.world?.find(row.id);
		if (holder !== undefined) {
			this.useUp(holder, row.type, row.id);
		}
		return true;
	}

	/** Deletes from `holder` the copy `itemID` of `type`, used up: any one of its type where no id is given. */
	private useUp(holder:TEntity, type:string, itemID?:string):void {
		settleDeal(this.director, [{ verb: 'consume', kind: TransferKind.Destroy, thing: type, ...itemID ? { itemID } : {}, from: holder }]);
	}

	/** The character `entity` is, if it is one. */
	private characterAt(entity:unknown):Character<TEntity> | undefined {
		const world = this.director.world;
		return entity === undefined ? undefined : this.director.characters().find((character) => world?.find(character.id) === entity);
	}

	/** `item`'s effect on `trigger`, run beside what `holder` does, if it has one left. */
	private start(holder:Character<TEntity>, item:ItemRow, trigger:string, target?:string, word?:string):void {
		const arc = this.fire(item.type, trigger);
		if (arc) {
			void this.run(holder, item, trigger, arc, target, word);
		}
	}

	/** The Arc of `type`'s effect on `trigger`, counted as run; none where it has none, or it ran its `times`. */
	private fire(type:string, trigger:string):Arc | undefined {
		const arc = this.effectOf(type, trigger);
		if (arc) {
			const runs = this._runs[type] ??= {};
			runs[trigger] = (runs[trigger] ?? 0) + 1;
		}
		return arc;
	}

	/** The Arc of `type`'s effect on `trigger`, while it has runs left. */
	private effectOf(type:string, trigger:string):Arc | undefined {
		const checked = this._behaviors.get(type);
		const times = checked?.behavior.effects[trigger]?.times;
		return times !== undefined && (this._runs[type]?.[trigger] ?? 0) >= times ? undefined : checked?.arcs.get(trigger);
	}

	/**
	 * `arc`, the effect of `item`'s type on `trigger`, run as `holder`'s steps, granted, in place of the step that fired it:
	 * `me` in an id arg is the holder, `user` the holder wherever it names someone (as a control's block reads who used it), `target` is `target`, `item` the copy, in an id arg too (`use(item)`), and so is
	 * `target` where it names a copy its holder carries; whose values its `let`s set ({@link set}), following the copy a change splits off its stack: `reachedBy`,
	 * the name the step reached it by, then means that copy for the rest of the holder's Arc
	 * ({@link InventoryFeature.splitOff}). Once it ends `ok`, its `consumes` is taken from the copy's `remaining`.
	 */
	private async run(holder:Character<TEntity>, item:ItemRow, trigger:string, arc:Arc, target?:string, reachedBy?:string):Promise<ArcResult> {
		const aimed = target === 'me' ? holder.id : target;
		const inventory = this.director.getInventory();
		const rows = inventory?.rowsOf(holder.id) ?? [];
		const copies = new Map<string, ItemRow>([[EFFECT_ITEM, rows.find((row) => row.id === item.id) ?? rows.find((row) => row.type === item.type) ?? item]]);
		const aimedRow = aimed === undefined ? undefined : inventory?.itemIn(holder, aimed, rows);
		if (aimedRow && this._behaviors.get(aimedRow.type)?.values.size) {
			copies.set('target', aimedRow);
		}
		const everywhere = new Map([[USER, holder.id], ...aimed && !copies.has('target') ? [['target', aimed] as const] : []]);
		const steps = bindWords(arc, this.director.verbs, everywhere, new Map([['me', holder.id], ...[...copies].map(([name, row]):[string, string] => [name, row.id])]));
		const bind = (bindings:Map<string, ExprVal>):void => copies.forEach((row, name) => bindings.set(name, entityOf(this.stateNow(row.type, row.state))));
		const entity = this.director.world?.find(holder.id);
		const write = (name:string, values:ItemState):string | undefined => {
			if (entity === undefined) {
				return 'not in this scene';
			}
			const row = copies.get(name)!;
			const done = this.set(entity, row, values);
			if (!done.ok) {
				return typeof done.reason === 'string' ? done.reason : 'refused';
			}
			copies.set(name, inventory?.rowsOf(holder.id)?.find((one) => one.id === done.itemID) ?? { ...row, id: done.itemID! });
			if (name === EFFECT_ITEM && reachedBy && done.itemID !== row.id) {
				inventory?.splitOff(holder, reachedBy, done.itemID!);
			}
			return undefined;
		};
		const result = await internalsOf(this.director).dispatcher.runInPlace(holder, trigger.split('.')[0], steps, true, {
			signals: this._effectSteps,
			session: (session) => {
				bind(session.bindings);
				// Kept on its copy, and on no other ID.
				session.keep = (id, field, value) => {
					const kept = copies.has(id) ? value : undefined;
					const refused = kept === undefined ? undefined : this._behaviors.get(copies.get(id)!.type)?.values.has(field) ? write(id, { [field]: kept }) : `${copies.get(id)!.type} keeps no ${field}`;
					bind(session.bindings);
					return refused;
				};
			},
		});
		const consumes = this._behaviors.get(item.type)?.behavior.effects[trigger]?.consumes;
		if (result.status === 'ok' && consumes) {
			const copy = copies.get(EFFECT_ITEM)!;
			const left = Number(this.stateNow(copy.type, copy.state)[REMAINING]);
			if (this.director.world?.setItemState) {
				write(EFFECT_ITEM, { [REMAINING]: Math.round((left - consumes) * 1e6) / 1e6 });
			}
			else if (entity !== undefined) {
				this.useUp(entity, copy.type, rows.some((row) => row.id === copy.id) ? copy.id : undefined);
			}
		}
		return result;
	}
}

/**
 * `behavior` of item `type`, read with `verbs`; throws where its `staysWithHolderUntil` or a value's `while` does not
 * read as a watch, a value is named `at`, or an effect does not check.
 */
function check(type:string, behavior:ItemBehavior, verbs:VerbRegistry):Checked {
	const readAs = (what:string, watch:string):void => {
		try {
			parse(watch);
		}
		catch (err) {
			throw new Error(`${type}'s ${what}: ${messageOf(err)}`);
		}
	};
	readAs('staysWithHolderUntil', behavior.staysWithHolderUntil || 'false');
	const consumes = Object.values(behavior.effects).some((effect) => effect.consumes);
	const values = new Map<string, ItemValue>([...consumes ? [[REMAINING, REMAINING_VALUE] as const] : [], ...Object.entries(behavior.state ?? {}).map(([name, value]):[string, ItemValue] => [name, typeof value === 'object' ? value : { start: value }])]);
	if (values.has(STATE_AT)) {
		throw new Error(`${type}'s state: '${STATE_AT}' is the copy's stamp, no value's name`);
	}
	values.forEach((value, name) => value.while && readAs(`${name}.while`, value.while));
	return { behavior, values, arcs: new Map(Object.entries(behavior.effects).map(([trigger, effect]) => [trigger, checkEffect(type, trigger, effect, values, verbs)])) };
}

/** What `err` says. */
function messageOf(err:unknown):string {
	return err instanceof Error ? err.message : String(err);
}

/** `effect` of item `type`, read with `verbs`; throws where `trigger` or a step names a verb or arg they lack, or a `let` a value of `item` that `values` lacks. */
function checkEffect(type:string, trigger:string, effect:ItemEffect, values:ReadonlyMap<string, ItemValue>, verbs:VerbRegistry):Arc {
	const fail = (why:string):never => {
		throw new Error(`${type}'s ${trigger} effect: ${why}`);
	};
	if (!isTrigger(trigger, verbs)) {
		const [verb, arg, more] = trigger.split('.');
		fail(more !== undefined ? 'a trigger is verb.arg, a verb or receive' : !verbs.find(verb) ? `no verb '${verb}'` : `${verb} has no arg '${arg}'`);
	}
	if (effect.times !== undefined && !(Number.isInteger(effect.times) && effect.times > 0)) {
		fail('times is a whole number above 0');
	}
	if (effect.consumes !== undefined && !(effect.consumes > 0)) {
		fail('consumes is a number above 0');
	}
	let arc:Arc = [];
	try {
		arc = parseArcText(effect.arc, verbs);
	}
	catch (err) {
		fail(messageOf(err));
	}
	eachStep(arc, verbs, (step) => {
		const [id, field] = step.let?.split('.') ?? [];
		if (id === EFFECT_ITEM && !values.has(field)) {
			fail(`let ${step.let}: ${type} has no state.${field}`);
		}
	});
	return arc;
}

/** Whether `trigger` says when an effect runs: `receive`, a verb of `verbs`, or `verb.arg` of one of its args. */
function isTrigger(trigger:string, verbs:VerbRegistry):boolean {
	const [verb, arg, more] = trigger.split('.');
	const spec = verbs.find(verb);
	return trigger === 'receive' || (!!spec && more === undefined && (arg === undefined || !!argOf(spec, arg)));
}

/** How `trigger` is done, as a help line says it: `use on a target` where its Arc aims at the target, `hex with it`, `when received`. */
function triggerWords(trigger:string, arc:Arc, verbs:VerbRegistry):string {
	if (trigger === 'receive') {
		return 'when received';
	}
	const [verb, arg] = trigger.split('.');
	const words = verb.replaceAll('_', ' ');
	let aims = false;
	eachStep(arc, verbs, (step) => {
		aims ||= Object.values(step.args).some((value) => typeof value === 'string' && /\btarget\b/.test(value));
	});
	return arg === undefined ? `${words} with it` : aims ? `${words} on a target` : words;
}

/** What `arc` does, as a help line says it: each root step's verb, said of its doer, with its first arg where that is a word (`casts Fireball, then hurts you`). */
function effectWords(arc:Arc, verbs:VerbRegistry):string {
	return arc.map((step) => {
		const first = Object.keys(verbs.find(step.verb)?.args ?? {})[0];
		const value = first === undefined ? undefined : step.args[first];
		const word = typeof value === 'number' ? String(value) : typeof value === 'string' && /^\w+$/.test(value) ? SAID.get(value) ?? value : undefined;
		return [doesVerb(step.verb), word].filter(Boolean).join(' ');
	}).join(', then ');
}

/** `verb` said of whoever does it: `casts`, `goes to`, `hurries`. */
function doesVerb(verb:string):string {
	const [first, ...rest] = verb.split('_');
	const does = /(s|sh|ch|x|z|o)$/.test(first) ? `${first}es` : /[^aeiou]y$/.test(first) ? `${first.slice(0, -1)}ies` : `${first}s`;
	return [does, ...rest].join(' ');
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/**
		 * {@link ItemBehaviorsFeature}: what item types do, by type, `withItemBehaviors({ FireballScroll: { effects: {
		 * 'use.item': { arc: 'cast(Fireball, at=target)' } } } })`. Each call adds its types, replacing one given again. Call
		 * it once the verbs its effects name are registered: it throws on a verb or arg there is none of, and while a verb is
		 * named `receive`. With `kinds`, the game's maker of item kinds (its world-building host), `item` makes new ones in
		 * play: `withItemBehaviors({}, craft)`.
		 */
		withItemBehaviors(behaviors:{ readonly [type:string]:ItemBehavior }, kinds?:ItemKinds):this;
		getItemBehaviors():ItemBehaviorsFeature<TEntity> | undefined;
	}
}
export function withItemBehaviors<TEntity>(this:ArcDirector<TEntity>, behaviors:{ readonly [type:string]:ItemBehavior }, kinds?:ItemKinds):ArcDirector<TEntity> {
	return this.configureFeature(ItemBehaviorsFeature<TEntity>, () => new ItemBehaviorsFeature<TEntity>(), (feature) => feature.configure(behaviors, this.verbs, kinds));
}

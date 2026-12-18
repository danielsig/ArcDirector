import { goTo } from '../director/calls.js';
import { Character } from '../character/Character.js';
import { Collective } from '../collective/Collective.js';
import { Channel } from '../arc/Channel.js';
import { isCountMap, type ArcResult, type CountMap } from '../arc/arc-types.js';
import type { VerbDef } from '../arc/stock-verbs.js';
import type { NamingText } from '../character/text-with-ids.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import type { RunnerCall, VerbArgs } from '../director/director-types.js';
import { Feature, type PromptPart } from '../director/Feature.js';
import { catalogEntities } from '../expr/eval.js';
import { internalsOf } from '../internals.js';
import type { JsonValue } from '../json.js';
import type { Mind } from '../mind/mind.js';
import type { ItemRow } from '../perception/carrying.js';
import { SightFeature } from '../perception/SightFeature.js';
import { mapValues, minBy } from '../utils/collections.js';
import { checkDeal, settleDeal } from './deal.js';
import { poseOf } from './lookup.js';
import { bundleText } from './offers.js';
import { distance } from './vec.js';
import { TransferKind, type Outcome, type Transfer } from './world-types.js';
import type { Made } from './worldbuilding-types.js';

/** How an item is made (`withRecipes`): what it spends, where, how many it gives and how long it takes. Tools and skills are requirements (`withRequirements` on `make`). */
export interface Recipe {
	/** The items it spends, by name and count, each carried by its maker (its purse aside). None: it spends nothing. */
	from?:{ readonly [item:string]:number };
	/** The id or tag of the thing it is made at (`Anvil`): its maker walks to the nearest one first. None: anywhere. */
	at?:string;
	/** How many one making gives. Default 1. */
	makes?:number;
	/** Game seconds one making takes, at `at`, before anything changes hands. Default 0. */
	seconds?:number;
	/**
	 * The game's own making, once its maker is at `at` and its `seconds` passed (a bar dropping out of a smelter's
	 * mouth): `making.settle()` does what one with none does. Code's alone: a recipe a `recipe` step sets has none.
	 */
	make?(making:Making):Outcome | Promise<Outcome>;
}

/** A making under way, as {@link Recipe.make} is given it. */
export interface Making {
	/** Who makes it, by id. */
	maker:string;
	/** What it is made at, by id; none for a recipe made anywhere. */
	at?:string;
	/** The item made. */
	item:string;
	/** How many of `item` it makes in all. */
	count:number;
	/** What it spends in all, by item. */
	spent:CountMap;
	/** The making as a recipe with no `make` does it: one deal with nothing, what it spends going and what it makes coming. */
	settle():Outcome;
}

/** `make(item, quantity?)`: its args and help. */
const MAKE_VERB_DEF = {
	args: { item: 'string', quantity: 'number?' },
	help: 'goes where it is made first; quantity= how many in all',
	seen: 'making {item}',
} as const satisfies VerbDef;

/** `recipe(item, from?, at?, makes?, seconds?)`: a builder's, its args and help. */
const RECIPE_VERB_DEF = {
	args: { item: 'string', from: 'bundle?', at: 'string?', makes: 'number?', seconds: 'number?' },
	// Worded without `make`, a verb a builder's kit lacks, whose clause its verb list would leave out.
	help: 'how an item is crafted: from= what it uses up, at= the kind of thing it is crafted at, makes= how many one crafting gives (default 1): recipe(ItemA, from={"ItemB":2}, at=KindA)',
	channels: Channel.None,
} as const satisfies VerbDef;

/** A thing a maker knows of, by its id and tags: what its `at` names. */
interface Known {
	readonly id:string;
	readonly tags:readonly string[];
}

/** Most recipes a mind is shown. */
const SHOWN = 12;

/**
 * Recipes (`withRecipes`): what each item is made from and at, made by `make(item, quantity?)` where a kit lists it.
 * A making is a deal with nothing, one `settleDeal`: what it spends is a {@link TransferKind.Destroy} and what it makes a
 * {@link TransferKind.Make}, each a `make` transfer the game's `validateTransfer` and `transfer` rule on and make, as they do for any other. Its
 * maker walks to the nearest thing its `at` names (by id or tag, as its watches know them or it sees them), waits its
 * `seconds` there, and only then does anything change hands, so a making stopped on the way leaves nothing to undo. Refused before it
 * sets off when an input is short (`needs 2 Iron, has 1`, where `getInventory` counts) or the game refuses the deal,
 * and when nothing its `at` names is known (`no Anvil near`). `use(item, target=…)` of an input on what a recipe is
 * made at makes it there, once; where two recipes fit, it is refused, naming them. A recipe's own `make` does the
 * making in place of the deal ({@link Recipe.make}). A mind whose kit has `make` reads the recipes it
 * carries an input of, or that need none, {@link SHOWN} at most. A mind whose kit has `recipe` (a gamemaster's) sets one in play,
 * which every feature hears of ({@link Feature.changeMade}): world-building journals a builder's, makes it again on load
 * and takes it back with a failed chain.
 */
export class RecipesFeature<TEntity = unknown> extends Feature<TEntity> {
	private readonly _recipes = new Map<string, Recipe>();

	/** The recipe that makes `item`, if any. */
	public getRecipe(item:string):Recipe | undefined {
		return this._recipes.get(item);
	}

	/** `recipes` by the item each makes; one given again is replaced. Throws on a count, `makes` or `seconds` that is no whole number above 0 (`seconds` any number from 0). */
	public configure(recipes:{ readonly [item:string]:Recipe }):this {
		for (const [item, recipe] of Object.entries(recipes)) {
			const problem = problemOf(recipe);
			if (problem) {
				throw new Error(`ArcDirector: ${item}'s recipe: ${problem}`);
			}
			this._recipes.set(item, recipe);
		}
		return this;
	}

	public override install():void {
		this.director.withVerbs((v) => v
			.add('make', { ...MAKE_VERB_DEF, runner: Character, handler: (call) => this.make(call) })
			.add('recipe', { ...RECIPE_VERB_DEF, handler: (call) => this.setBy(call) }));
	}

	/**
	 * What a `recipe` step sets: the recipe of `item`, replacing one it had, which its undo gives back. Refused where the
	 * world says the item, or an input, is no item (`isItem`). A 0 or an empty value is left out, as a reply held to a
	 * schema fills in what was not asked for.
	 */
	private set(args:{ readonly [arg:string]:JsonValue }):Made {
		const item = typeof args.item === 'string' ? args.item : '';
		const from = isCountMap(args.from) && Object.keys(args.from).length > 0 ? args.from : undefined;
		const recipe:Recipe = { ...from ? { from } : {}, ...typeof args.at === 'string' && args.at ? { at: args.at } : {}, ...typeof args.makes === 'number' && args.makes !== 0 ? { makes: args.makes } : {}, ...typeof args.seconds === 'number' && args.seconds > 0 ? { seconds: args.seconds } : {} };
		const unknown = [item, ...Object.keys(from ?? {})].find((name) => !name || this.director.world?.isItem?.(name) === false);
		const problem = unknown === undefined ? problemOf(recipe) : `there is no item ${unknown}`;
		if (problem) {
			return { ok: false, reason: problem };
		}
		const before = this._recipes.get(item);
		this._recipes.set(item, recipe);
		return { ok: true, undo: () => (before ? this._recipes.set(item, before) : this._recipes.delete(item)) };
	}

	/**
	 * The recipes `mind` can make where its kit has `make`: those that need nothing, and those it or a character it thinks
	 * for carries an input of, {@link SHOWN} at most. None where it carries no input of any.
	 */
	public override promptPart(mind:Mind<TEntity>):PromptPart | undefined {
		if (this._recipes.size === 0 || !mind.owner.activeVerbs().has('make')) {
			return undefined;
		}
		const inventory = this.director.getInventory();
		const owner = mind.owner;
		const carriers = [mind.voice.id, ...owner instanceof Collective ? owner.characters.map((c) => c.id) : []];
		const canStart = ([, recipe]:[string, Recipe]):boolean => {
			const inputs = Object.keys(recipe.from ?? {});
			return inputs.length === 0 || inputs.some((input) => carriers.some((id) => inventory?.carries(id, input)));
		};
		const shown = [...this._recipes].filter(canStart).slice(0, SHOWN);
		if (shown.length === 0) {
			return undefined;
		}
		return { section: `You can make: ${shown.map(([item, recipe]) => this.recipeText(item, recipe, mind)).join('; ')}.` };
	}

	/** `IronSword (2 Iron, 1 Wood, at an Anvil)`, `Arrow (1 Wood, makes 5)`: at a thing by its name in `mind`'s words, at a tag with its article. */
	private recipeText(item:string, { from = {}, at, makes = 1 }:Recipe, mind:Mind<TEntity>):string {
		const where = at === undefined ? undefined : this.director.world?.find(at) !== undefined ? `at ${mind.nameOf(at) || at}` : `at ${/^[aeiou]/i.test(at) ? 'an' : 'a'} ${at}`;
		const parts = [...Object.entries(from).map(([input, count]) => `${count} ${input}`), ...where ? [where] : [], ...makes > 1 ? [`makes ${makes}`] : []];
		return parts.length > 0 ? `${item} (${parts.join(', ')})` : item;
	}

	/** `make(item, quantity?)`: enough makings for `quantity` (default one), at the nearest thing its `at` names, after its `seconds`. */
	private make(call:RunnerCall<TEntity, Character<TEntity>, VerbArgs<typeof MAKE_VERB_DEF.args>>):Promise<ArcResult> | ArcResult {
		const { item, quantity } = call.args;
		const recipe = this._recipes.get(item);
		return recipe ? this.makeBy(call, item, recipe, quantity) : { status: 'failed', verb: call.verb, reason: `no recipe makes ${item}` };
	}

	/**
	 * `use(item, target)` of an input of a recipe on what it is made at (`use(IronOre, target=Smelter)`): one making, there.
	 * None where no recipe fits, so the game uses it as it would.
	 */
	public override usesItem(call:RunnerCall<TEntity, Character<TEntity>>, item:ItemRow, target:string | undefined):Promise<ArcResult> | undefined {
		const fits = [...this._recipes].filter(([, recipe]) => recipe.from?.[item.type] && recipe.at !== undefined && target !== undefined && this.isAt(call, target, recipe.at));
		if (fits.length > 1) {
			return Promise.resolve({ status: 'failed', verb: call.verb, reason: (name) => `${item.type} makes ${fits.map(([made]) => made).join(' or ')} at ${name(target!)}: make the one you want` });
		}
		return fits.length === 1 ? Promise.resolve(this.makeBy(call, fits[0][0], fits[0][1], undefined, target)) : undefined;
	}

	/** `item` made by `recipe` as `make` does: `quantity` of it, at `target` (else the nearest thing its `at` names). */
	private async makeBy(call:RunnerCall<TEntity, Character<TEntity>>, item:string, recipe:Recipe, quantity:number | undefined, target?:string):Promise<ArcResult> {
		const fail = (reason:NamingText):ArcResult => ({ status: 'failed', verb: call.verb, reason });
		const world = this.director.world;
		const me = world?.find(call.runner.id);
		if (!world?.transfers || me === undefined) {
			return fail(world?.transfers ? 'not in this scene' : 'this world moves nothing (no withWorld transfers)');
		}
		const makes = recipe.makes ?? 1;
		const times = Math.max(1, Math.ceil((quantity ?? makes) / makes));
		const spent:CountMap = mapValues(recipe.from ?? {}, (count) => count * times);
		const deal:Transfer<TEntity>[] = [
			...Object.entries(spent).map(([thing, count]) => ({ verb: 'make', kind: TransferKind.Destroy, thing, quantity: count, from: me })),
			{ verb: 'make', kind: TransferKind.Make, thing: item, quantity: makes * times, to: me },
		];
		const short = this.shortOf(call.runner.id, spent);
		const refused = short ?? checkDeal(this.director, deal);
		if (refused) {
			return fail(refused);
		}
		const at = recipe.at === undefined ? undefined : target ?? this.nearest(call, recipe.at);
		if (recipe.at !== undefined) {
			if (at === undefined) {
				return fail(`no ${recipe.at} near`);
			}
			const near = await goTo(call, at);
			if (near.status !== 'ok') {
				return near;
			}
		}
		if (recipe.seconds) {
			const waited = await call.wait(recipe.seconds * times);
			if (waited.status !== 'ok') {
				return { ...waited, verb: call.verb };
			}
		}
		const settle = ():Outcome => settleDeal(this.director, deal);
		const done = recipe.make ? await recipe.make({ maker: call.runner.id, ...at === undefined ? {} : { at }, item, count: makes * times, spent, settle }) : settle();
		return done.ok ? { status: 'ok', verb: call.verb, reason: `made ${bundleText({ [item]: makes * times })}` } : fail(done.reason ?? 'refused');
	}

	/** What `id` is short of to spend `spent`, as `getInventory` counts it: `needs 2 Iron, has 1`. None without one. */
	private shortOf(id:string, spent:CountMap):string | undefined {
		const inventory = this.director.getInventory();
		const short = Object.entries(spent).flatMap(([input, count]) => {
			const has = inventory?.countOf(id, input) ?? count;
			return has < count ? [`needs ${count} ${input}, has ${has}`] : [];
		});
		return short.length > 0 ? short.join('; ') : undefined;
	}

	/** What `call`'s maker knows of, by id and tags: what its watches list, and what it sees (a game's stations, as a rule). */
	private known(call:RunnerCall<TEntity, Character<TEntity>>):Known[] {
		const catalog = internalsOf(this.director).watches.catalog(call.runner, call.body);
		const seen = this.director.getFeature(SightFeature)?.lookNow(call.runner.id)?.objects ?? [];
		return [...catalog ? catalogEntities(catalog) : [], ...seen];
	}

	/** Whether `call`'s maker knows `id` as a thing `at` names: that id, or one with that tag. */
	private isAt(call:RunnerCall<TEntity, Character<TEntity>>, id:string, at:string):boolean {
		return id === at || this.known(call).some((thing) => thing.id === id && thing.tags.includes(at));
	}

	/** The nearest thing `at` names to `call`'s maker: the thing of that id, and those it knows with that id or tag. */
	private nearest(call:RunnerCall<TEntity, Character<TEntity>>, at:string):string | undefined {
		const world = this.director.world!;
		const known = this.known(call).filter((thing) => thing.id === at || thing.tags.includes(at)).map((thing) => thing.id);
		const here = poseOf(world, call.runner.id)?.point;
		const away = (id:string):number => {
			const there = poseOf(world, id)?.point;
			return here && there ? distance(here, there) : Infinity;
		};
		return minBy([...world.find(at) === undefined ? [] : [at], ...known].filter((id) => id !== call.runner.id), away);
	}

	/** `call`'s `recipe`: once set, every feature hears of it, with what takes it back. */
	private setBy(call:RunnerCall<TEntity>):ArcResult {
		return this.reportChange(call, () => this.set(call.args as { [arg:string]:JsonValue }), { act: `set how ${String(call.args.item)} is made`, sets: String(call.args.item) });
	}
}

/** Why `recipe` cannot stand: a count, `makes` or `seconds` out of range. */
function problemOf({ from = {}, makes = 1, seconds = 0 }:Recipe):string | undefined {
	const bad = Object.entries(from).find(([, count]) => !Number.isInteger(count) || count <= 0);
	return bad ? `${bad[1]} of ${bad[0]}: each count is a whole number above 0`
		: !Number.isInteger(makes) || makes <= 0 ? 'makes is a whole number above 0'
			: !(seconds >= 0) ? 'seconds is a number from 0' : undefined;
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/**
		 * {@link RecipesFeature}: how items are made, by the item each makes, `withRecipes({ IronSword: { from: { Iron: 2,
		 * Wood: 1 }, at: 'Anvil' } })`; registers `make(item, quantity?)` and `recipe`, which a kit grants (a gamemaster's, `recipe`). Each
		 * call adds its recipes, replacing one given again.
		 */
		withRecipes(recipes:{ readonly [item:string]:Recipe }):this;
		getRecipes():RecipesFeature<TEntity> | undefined;
	}
}
export function withRecipes<TEntity>(this:ArcDirector<TEntity>, recipes:{ readonly [item:string]:Recipe }):ArcDirector<TEntity> {
	return this.configureFeature(RecipesFeature<TEntity>, () => new RecipesFeature<TEntity>(), (feature) => feature.configure(recipes));
}

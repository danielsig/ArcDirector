import type { ArcRunner } from '../character/arc-runner.js';
import type { ArcDirector } from '../director/ArcDirector.js';
import { Feature } from '../director/Feature.js';
import { internalsOf } from '../internals.js';
import type { Mind } from '../mind/mind.js';
import type { ItemState } from '../world/item-state.js';
import type { HostWorld, Transfer } from '../world/world-types.js';
import { compact, uniq, sumBy } from '../utils/collections.js';
import { SenseReading } from '../mind/SenseReading.js';

/** One row of what someone or something holds: a stack of one item type, or one copy. */
export interface ItemRow {
	/**
	 * The game's id for this row, kept from the ground into a pack and through a save where it can (else the row is named
	 * afresh). Rows that differ in state never share one. Minds never read it: they read its name.
	 */
	id:string;
	/** The item type, by the name minds use (`HealingDraught`): what its behaviors and values go by. */
	type:string;
	/** What minds call this copy where it is not its type (`CryptKey`, an `IronKey`), unless a feature names it. */
	name?:string;
	/** How many it stacks. Default 1. */
	count?:number;
	/** Its values that differ from its type's start values (`ItemBehavior.state`). */
	state?:ItemState;
	/** The game's own words on it, after the library's: `worth 2 gold each, food`. */
	note?:string;
	/** What it is besides an item, for watches (`isCarrying(me, "key")`). */
	tags?:readonly string[];
}

/** What a feature says of an item row to a mind ({@link Feature.itemWords}): its name, words after it, and how to use it. */
export interface ItemWords {
	/** The name minds call it, in place of its type (`HalfHealthPotion`). */
	name?:string;
	/** Words on its state (`half left`, `rusty`). */
	words?:readonly string[];
	/** One short line on how to use it, shown in its holder's own list only. */
	help?:string;
}

/** What a character wears and carries. */
export interface Inventory {
	/** Each body slot's row, or words for a slot that holds no item (`occupied by Sword`). */
	worn?:{ readonly [slot:string]:ItemRow | string };
	purse?:number;
	pockets?:ItemRow[];
	pack?:{ name:string; items:ItemRow[] };
	/**
	 * The ids of the rows in its hands, main hand first: what a step done with an item in hand is done with
	 * (`withItemBehaviors`). Not listed by itself: the rows that hold them are the game's (a hand in `worn`).
	 */
	held?:readonly string[];
}

const ALL = 'Nothing else: what is not listed, you do not have.';

/** `row` as it reads with no feature's words: `Bread x2 (worth 2 gold each)`. */
export function itemText(row:ItemRow):string {
	return `${row.name ?? row.type}${(row.count ?? 1) > 1 ? ` x${row.count}` : ''}${row.note ? ` (${row.note})` : ''}`;
}

/**
 * Ends by saying the list is all there is, so a mind does not carry what its role says it often has. `currency` (the
 * `currency` setting, `withMind`) counts the purse. `show` words each list of rows (each worn slot's, the pockets', the
 * pack's) as the mind reads it ({@link InventoryFeature.shown}); default {@link itemText}.
 */
export function formatInventory(bag:Inventory = {}, currency?:string, show:(lists:readonly (readonly ItemRow[])[])=>string[][] = (lists) => lists.map((list) => list.map(itemText))):string {
	const worn = Object.entries(bag.worn ?? {}).filter(([, fill]) => fill);
	const shown = show([...worn.map(([, fill]) => (typeof fill === 'string' ? [] : [fill])), bag.pockets ?? [], bag.pack?.items ?? []]);
	const [pockets, pack] = shown.slice(worn.length);
	const lines = worn.map(([slot, fill], i) => `${slot}: ${typeof fill === 'string' ? fill : shown[i][0]}`);
	if (bag.purse !== undefined) {
		lines.push(currency ? `Purse: ${bag.purse} ${currency}` : `Purse: ${bag.purse}`);
	}
	if (pockets.length > 0) {
		lines.push(`Pockets: ${pockets.join(', ')}`);
	}
	if (bag.pack) {
		lines.push(`Backpack ${bag.pack.name}: ${pack.join(', ')}`);
	}
	return lines.length === 0 ? 'You carry nothing.' : [...lines, ALL].join('\n');
}

/**
 * `move` of `row`, the item `word` named: by its type, and by its id where it holds the move's quantity (past it, the
 * rest of its group is the game's to find); by `word` where no row is it.
 */
export function moveOfRow<T>(row:ItemRow | undefined, word:string, move:Omit<Transfer<T>, 'thing'>):Transfer<T> {
	return row ? { ...move, thing: row.type, ...(row.count ?? 1) >= (move.quantity ?? 1) ? { itemID: row.id } : {} } : { ...move, thing: word };
}

/** Every item row the character or container `id` holds, its hands' first, by the world's `getInventory`; undefined where it holds nothing. */
export function heldRows(world:HostWorld<unknown> | undefined, id:string):ItemRow[] | undefined {
	const holder = world?.getInventory && world.find(id);
	const bag = holder === undefined ? undefined : world!.getInventory!(holder);
	return bag && rowsOf(bag);
}

/** Every item row of `bag`, its hands' first as `held` lists them, then the rest as listed. */
export function rowsOf(bag:Inventory):ItemRow[] {
	const rows = [...Object.values(bag.worn ?? {}).filter((fill) => typeof fill === 'object'), ...bag.pockets ?? [], ...bag.pack?.items ?? []];
	return uniq([...(bag.held ?? []).flatMap((id) => rows.find((row) => row.id === id) ?? []), ...rows]);
}

/**
 * What characters wear and carry, and containers hold: the world's `getInventory`, shown to a mind as the `carrying`
 * sense, after `sight`; a gamemaster, carrying nothing, reads its vantage's purse there. `withWorld` adds it to a director whose world has the query. A row reads `<name>[ x<count>][ (<state words>; <note>; <help>)]`, each feature adding its words
 * ({@link Feature.itemWords}). Rows of one list a mind cannot tell apart (the same name and words) read as one, and
 * answer to the first one's id. A group is named in its mind's book (`Sword2`), numbered as characters are, only where
 * it needs a name of its own: the game or a feature named it apart from its type, or its holder has another group of that name.
 * Every other item reads as its type, and no book grows with every loaf seen.
 */
export class InventoryFeature<TEntity = unknown> extends Feature<TEntity> {
	/** Each running Arc's words for the copies a change split off a stack in it, by its session ({@link splitOff}). */
	private readonly _splits = new WeakMap<object, ReadonlyMap<string, string>>();

	public override install():void {
		// A collective with no commander carries nothing of its own: its units do.
		this.director.withSenses((s) => s.add('carrying', (body, mind) => {
			const bag = body === undefined ? undefined : this.inventoryOf(body);
			if (!bag) {
				return body === undefined ? this.vantagePurse(mind) : undefined;
			}
			const rows:{ row:ItemRow; text:string }[] = [];
			const text = formatInventory(bag, this.director.mindDefaults.currency, (lists) => {
				const grouped = this.grouped(lists, mind, true);
				rows.push(...grouped.flat());
				return grouped.map((list) => list.map((group) => group.text));
			});
			// News is each row as its holder reads it, its count too, and its purse: what it gains or spends.
			const world = this.director.world;
			const news = compact(rows.map(({ row, text: shown }) => (world?.getItemNews ? world.getItemNews(row, shown) : shown)));
			return new SenseReading(text, bag.purse === undefined ? news : [...news, `Purse: ${bag.purse}`]);
		}));
	}

	/**
	 * What a gamemaster's vantage holds in its purse (`Player has 50 gold`), so what it makes for a price is one the one it
	 * looks from can pay; none for any other mind, or a vantage with no purse.
	 */
	private vantagePurse(mind:Mind<TEntity>):SenseReading | undefined {
		const vantage = internalsOf(this.director).runners.vantageOf(mind.owner);
		const entity = vantage === undefined ? undefined : this.director.world?.find(vantage);
		const purse = entity === undefined ? undefined : this.inventoryOf(entity)?.purse;
		if (purse === undefined) {
			return undefined;
		}
		const text = `${mind.nameOf(vantage!)} has ${purse}${this.director.mindDefaults.currency ? ` ${this.director.mindDefaults.currency}` : ''}`;
		return new SenseReading(text, [text]);
	}

	/** Whether the character `id` carries any of item type `type`, its purse aside; undefined where it has no body. */
	public carries(id:string, type:string):boolean | undefined {
		const count = this.countOf(id, type);
		return count === undefined ? undefined : count > 0;
	}

	/** How many of item type `type` the character `id` carries, each row by its count, its purse aside; undefined where it has no body. */
	public countOf(id:string, type:string):number | undefined {
		const rows = this.rowsOf(id);
		return rows && sumBy(rows.filter((row) => row.type === type), (row) => row.count ?? 1);
	}

	/** What `holder` wears and carries, or holds: the world's `getInventory`; undefined where it holds nothing. */
	public inventoryOf(holder:TEntity):Inventory | undefined {
		return this.director.world?.getInventory?.(holder);
	}

	/** Every item row the character or container `id` holds, its hands' first ({@link heldRows}). */
	public rowsOf(id:string):ItemRow[] | undefined {
		return heldRows(this.director.world, id);
	}

	/** What every feature says of `row` to `mind`: the first name given, every feature's words in order, the first help. */
	public wordsOf(row:ItemRow, mind:Mind<TEntity>):ItemWords {
		const said = internalsOf(this.director).features.flatMap((feature) => feature.itemWords(row, mind) ?? []);
		return { name: said.find((s) => s.name)?.name, words: said.flatMap((s) => s.words ?? []), help: said.find((s) => s.help)?.help };
	}

	/**
	 * `lists`, one holder's rows list by list, as `mind` reads them ({@link InventoryFeature}): each list's rows grouped by
	 * name and words, each group named, `help` adding each one's line on how to use it.
	 */
	public shown(lists:readonly (readonly ItemRow[])[], mind:Mind<TEntity>, help:boolean):string[][] {
		return this.grouped(lists, mind, help).map((list) => list.map((group) => group.text));
	}

	/** {@link shown}, each group's text with the first row it stands for. */
	private grouped(lists:readonly (readonly ItemRow[])[], mind:Mind<TEntity>, help:boolean):{ row:ItemRow; text:string }[][] {
		const groups = lists.map((list) => {
			const out:{ first:ItemRow; name:string; words:string; help?:string; count:number }[] = [];
			for (const row of list) {
				const said = this.wordsOf(row, mind);
				const [name, words] = [said.name ?? row.name ?? row.type, said.words?.join(', ') ?? ''];
				const same = out.find((group) => group.name === name && group.words === words);
				if (same) {
					same.count += row.count ?? 1;
				}
				else {
					out.push({ first: row, name, words, help: said.help, count: row.count ?? 1 });
				}
			}
			return out;
		});
		const all = groups.flat();
		return groups.map((list) => list.map(({ first, name, words, help: line, count }) => {
			const apart = name !== first.type || all.filter((group) => group.name === name).length > 1;
			const called = apart && first.id !== name ? mind.persona.names.name(first.id, name) : name;
			const parts = [words, first.note, help ? line : undefined].filter(Boolean);
			return { row: first, text: `${called}${count > 1 ? ` x${count}` : ''}${parts.length > 0 ? ` (${parts.join('; ')})` : ''}` };
		}));
	}

	/** `word`, by which a step of `runner`'s running Arc reached a copy that a change split off its stack as `id`, means that copy for the rest of that Arc. */
	public splitOff(runner:ArcRunner<TEntity>, word:string, id:string):void {
		if (runner.arcSession) {
			this._splits.set(runner.arcSession, new Map([...this._splits.get(runner.arcSession) ?? [], [word, id]]));
		}
	}

	/**
	 * The row of `rows` (one holder's, hands first) that `word` means, an item a step of `runner`'s names: the copy a
	 * change split off under that word earlier in its running Arc ({@link splitOff}); the row whose id it is, or the id its
	 * mind's book has for it, old names too; else the first whose type, or name as that mind reads it, it is (the book's
	 * name for another holder's copy is read as that name). None where no row is it.
	 */
	public itemIn(runner:ArcRunner<TEntity>, word:string, rows:readonly ItemRow[]):ItemRow | undefined {
		const mind = runner.mind;
		const id = (runner.arcSession && this._splits.get(runner.arcSession)?.get(word)) ?? mind?.persona.names.resolve(word) ?? word;
		const base = mind?.persona.names.baseOf(id) ?? word;
		return rows.find((row) => row.id === id) ?? rows.find((row) => row.type === base || row.name === base || (mind && this.wordsOf(row, mind).name === base));
	}
}

declare module '../director/ArcDirector.js' {
	interface ArcDirector<TEntity> {
		/** {@link InventoryFeature}, there once the world has `getInventory`. */
		getInventory():InventoryFeature<TEntity> | undefined;
	}
}

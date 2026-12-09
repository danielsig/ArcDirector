import { Component, type ComponentState, type GameObject } from '@arc-director/kindling';
import type { ItemBehavior } from 'arc-director';
import { cueAt } from '../../audio/cue';
import type { SfxName } from '../../audio/sfx';
import { idOf } from '../../engine/components';
import { DemoMeshRenderer } from '../../engine/demo-mesh-renderer';
import { getDef } from '../../items/defs';
import { instantiateDef, itemID, type ItemInstance } from '../../items/instance';
import { dropItem } from '../../items/pickup';
import { fail, ok, type UseResult } from '../../items/use';
import type { Sense } from '../thing';

/** A kind of thing a tool gathers from: what it gives, to what tool, and how that reads. */
export interface DepositKind {
	/** The item def that gathers from it: the only one its kind takes. */
	tool:string;
	/** The item def it gives. */
	yields:string;
	/** How many it gives: the whole stack drops at once. */
	count:number;
	/** What gathering does to it, as its tool's help line says it: `fells it`. */
	does:string;
	/** What it is once gathered, as minds see it beside it: `felled`. */
	spent:string;
	/** What it is, as `examine` says it: `a tree`. */
	what:string;
	/** What gathering from it sounds like. */
	sound:SfxName;
	/** What sight tags it as, besides what its mesh tags it as (a tree's `tree`). */
	tags:readonly string[];
}

/**
 * The kinds of thing a tool gathers from, by the name the gamemaster spawns them by. Clay comes from a `ClayBank` alone,
 * a riverbed's too: a gamemaster puts one on the bank where a river should give clay. Each tool gathers from one kind.
 */
export const DEPOSITS = {
	Tree: { tool: 'axe', yields: 'wood', count: 20, does: 'fells it', spent: 'felled', what: 'a tree', sound: 'knock', tags: [] },
	IronRock: { tool: 'pickaxe', yields: 'iron_ore', count: 6, does: 'mines it', spent: 'mined out', what: 'a rock veined with iron ore', sound: 'clash', tags: ['rock', 'ore'] },
	ClayBank: { tool: 'shovel', yields: 'clay', count: 10, does: 'digs it out', spent: 'dug out', what: 'a bank of clay', sound: 'groundCrack', tags: ['clay'] },
} as const satisfies { readonly [kind:string]:DepositKind };

export type DepositName = keyof typeof DEPOSITS;

/** `word` after `a`, or `an` before a vowel. */
const withArticle = (word:string):string => `${/^[aeiou]/i.test(word) ? 'an' : 'a'} ${word}`;

/** What a mind calls item def `defID`: `IronOre`. */
const named = (defID:string):string => itemID(getDef(defID));

/**
 * What a tool gathers from (a tree, a rock veined with ore, a bank of clay), its kind one of {@link DEPOSITS}: `use` its
 * tool on it and the whole stack it gives drops at the user's feet, and it is spent for good. Any other item used on it
 * is refused, naming the tool; a spent one says it is. What is left is saved. Spent, it shows `spentMesh`, where set.
 */
export class Deposit extends Component {
	public static override saved = ['count'];
	public kind:DepositName = 'Tree';
	/** How many it still gives: its kind's `count`, 0 once gathered. */
	public count = 0;
	/** The mesh it shows once gathered; unset, it looks the same. */
	public spentMesh:string | undefined;
	/** The mesh it shows before. */
	private _fullMesh:string | undefined;

	public get isSpent():boolean {
		return this.count <= 0;
	}

	public override onEnable():void {
		this.show();
	}

	public override loadState(state:ComponentState):void {
		super.loadState(state);
		this.show();
	}

	/** Its tool gathers the whole stack, onto the ground; anything else is refused. */
	public useOn(character:GameObject, item:ItemInstance):UseResult {
		const { tool, yields, spent, sound } = DEPOSITS[this.kind];
		const here = idOf(this.gameObject);
		if (this.isSpent) {
			return fail((name) => `${name(here)} is ${spent}`);
		}
		if (item.defID !== tool) {
			return fail((name) => `${name(here)} needs ${withArticle(name(named(tool)))}`);
		}
		const gave = this.count;
		dropItem(character, instantiateDef(getDef(yields), gave));
		this.count = 0;
		cueAt(character.world, sound, this.gameObject);
		this.show();
		return ok((name) => `${spent}, leaving ${gave} ${name(named(yields))} on the ground`);
	}

	public sense():Sense {
		const { yields, tool, spent, what, tags } = DEPOSITS[this.kind];
		return {
			kind: this.kind,
			tags: [...tags],
			movable: false,
			...this.isSpent ? { note: spent } : { interactable: true },
			examine: (name, nameOf) => (this.isSpent ? `${name} is ${what}, ${spent}.` : `${name} is ${what}: ${this.count} ${nameOf(named(yields))} for whoever works it with ${withArticle(nameOf(named(tool)))}.`),
		};
	}

	/** It as it now is, gathered or not. */
	protected show():void {
		const renderer = this.gameObject.getComponent(DemoMeshRenderer);
		if (renderer && this.spentMesh) {
			this._fullMesh ??= renderer.meshID;
			renderer.meshID = this.isSpent ? this.spentMesh : this._fullMesh;
		}
	}
}

/**
 * The line each tool's holder reads on what it gathers from (`withItemBehaviors`), by the name minds call the tool:
 * `Axe (use on a Tree: fells it, leaving 20 Wood)`.
 */
export function toolHelp():{ readonly [type:string]:ItemBehavior } {
	return Object.fromEntries(Object.entries(DEPOSITS).map(([kind, { tool, yields, count, does }]) => [named(tool), { effects: {}, help: `use on ${withArticle(kind)}: ${does}, leaving ${count} ${named(yields)}` }]));
}

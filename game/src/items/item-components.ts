import { Component, restorable } from '@arc-director/kindling';
import { wordsOf, type ItemState } from 'arc-director';
import type { Sense } from '../kit/thing';
import type { ItemInstance } from './instance';

export class Item extends Component {
	public static override saved = ['count', 'state'];
	public defID = '';
	public count = 1;
	/** Its values that differ from its type's start values, kept as it lies, as in a pack (`ItemInstance.state`). */
	public state:ItemState | undefined = undefined;
	public stackable = false;
	public maxStack = 1;
}

export class Pickupable extends Component {
	/** Growing where the map put it (a mushroom), so tagged `wild` for the scene's rules until someone picks it. */
	public wild = false;

	/** Wild, its kind and `wild`: its kind first, so a few far off are told as what they are (`3 fire mushrooms`). */
	public sense():Sense {
		const defID = this.gameObject.getComponent(Item)?.defID;
		return { tags: this.wild ? [...defID ? [wordsOf(defID)] : [], 'wild'] : [] };
	}
}

export class Equipable extends Component {
	public slots:string[] = [];
	public hands:0 | 1 | 2 = 0;
}

export class Container extends Component {
	public static override saved = ['size', 'contents'];
	public size = 2;
	public contents:ItemInstance[] = [];
}

// A thing stocked for its controls comes to hold one as play goes on: a save gives it back.
restorable(Container);

export class Weapon extends Component {
	public damage = 1;
	public range = 1.6;
}

export class Blade extends Component {}

export class Bow extends Component {}

export class Armor extends Component {
	public defense = 0;
	public covers:string[] = [];
}

export class Consumable extends Component {
	public effect = 'heal';
	public amount = 1;
	public consumeOnUse = true;
}

export class Key extends Component {
	public keyID = '';
}

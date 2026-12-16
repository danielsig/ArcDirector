import { Component, GameObject, yawToForward, type XZ } from '@arc-director/kindling';
import { wordsOf } from 'arc-director';
import { upperFirst } from 'arc-director/utils';
import { nameList } from '../../director/names';
import { Named, idOf } from '../../engine/components';
import type { DemoWorld } from '../../engine/demo-world';
import { Container } from '../../items/item-components';
import { BOOKS, getDef } from '../../items/defs';
import { instantiateDef } from '../../items/instance';
import { freeWorldID } from '../../items/pickup';
import { enclosureAt } from '../houses/interior';
import { Chest } from '../chests/chest';
import { QuestBoard } from './QuestBoard';
import { CART_FLOOR, propKey } from '../props/dressing-plan';
import type { Sense } from '../thing';

/** A chest with no lid: what it holds stands in plain sight, for anyone to take down. */
export class Bookshelf extends Chest {
	public override open = true;

	public override sense():Sense {
		return { ...super.sense(), kind: 'Bookshelf', examine: (name, nameOf, viewer) => `${name} is a bookshelf.${this.inside(viewer)}` };
	}
}

/** How high a bed's mattress is (m), unless it says otherwise (`Furniture.top`). */
export const MATTRESS = 0.39;

/**
 * Something to rest on: a `chair` to sit on or a `bed` to sleep in, one body at a time; a bench, a chair with
 * `places` side by side across its `width` (meters); or a `cart` to ride in, sat in as on a bench.
 */
export class Furniture extends Component {
	public kind:'chair' | 'bed' | 'cart' = 'chair';
	/** How high a bed's mattress is (m): a bedroll on the ground is low enough to sit on with the legs out straight. */
	public top = MATTRESS;
	/** How high the floor its sitters' feet rest on is (m): a cart's bed. Its seat stands a chair's height over it. */
	public floor = 0;
	public places = 1;
	public width = 0;
	/** Who rests on each of its places; a free one is null. */
	public occupants:(GameObject | null)[] = [];

	/** The place `body` rests on, else the first free one; -1 when none is left for it. */
	public placeFor(body:GameObject):number {
		const own = this.occupants.indexOf(body);
		if (own >= 0) {
			return own;
		}
		for (let i = 0; i < this.places; i++) {
			if (!this.occupants[i]) {
				return i;
			}
		}
		return -1;
	}

	/** Where place `i` is, world XZ: the places side by side across its width, left to right as one sits. */
	public placeAt(i:number):XZ {
		const p = this.gameObject.transform.position;
		const right = yawToForward(this.gameObject.transform.yaw + Math.PI / 2);
		const along = (i - (this.places - 1) / 2) * this.width / this.places;
		return { x: p.x + right.x * along, z: p.z + right.z * along };
	}

	/** Furniture of its kind, and who rests on it. */
	public sense():Sense {
		const on = occupantNames(this.gameObject);
		const are = on.length > 1 ? 'are' : 'is';
		const where = this.kind === 'cart' ? 'in' : 'on';
		return {
			kind: upperFirst(this.kind),
			tags: ['furniture', this.kind],
			interactable: true,
			movable: false,
			note: on.length > 0 ? `${nameList(on)} ${are} ${where} it` : undefined,
			examine: (name, nameOf) => `${name} is a ${this.places > 1 && this.kind === 'chair' ? 'bench' : this.kind}${on.length > 0 ? `, and ${nameList(on.map(nameOf))} ${are} ${where} it` : ''}.`,
		};
	}
}

/** A dressing prop characters see and the gamemaster edits, though no one uses it: a well, a table, a barrel. */
export class Prop extends Component {
	public word = '';
	/** Whether it is worked at (a smelter, an anvil): aimed at, and shown to minds as something to act on. */
	public isInteractable = false;

	public sense():Sense {
		const kind = wordsOf(this.word);
		return { kind: this.word, tags: [kind], movable: false, ...this.isInteractable ? { interactable: true } : {}, examine: (name) => `${name} is ${/^[aeiou]/.test(kind) ? 'an' : 'a'} ${kind}.` };
	}
}

/** The dressing props worth a name, that people meet by and talk of: a word each, as sight says it. */
export const SEEN_PROPS:{ [name:string]:string | undefined } = {
	well: 'Well',
	bench: 'Bench',
	table: 'Table',
	barrel: 'Barrel',
	woodpile: 'Woodpile',
	wheelbarrow: 'Wheelbarrow',
	weaponRack: 'WeaponRack',
	fishRack: 'FishRack',
};

/** What a dressing prop is called as a thing: its word in sight, else its own (`fallenColumn` is `FallenColumn`). */
export function propWord(prop:string):string {
	return SEEN_PROPS[prop] ?? upperFirst(prop);
}

/** Who rests on `seat`, for the words about it. */
export function occupantNames(seat:GameObject):string[] {
	return (seat.getComponent(Furniture)?.occupants ?? []).filter((go) => !!go).map(idOf);
}

/** The dressing props characters can use: what each is called, and what makes it so. */
const USABLE:{ [name:string]:{ word:string; fit:(go:GameObject)=>void } | undefined } = {
	chair: { word: 'Chair', fit: (go) => go.addComponent(Furniture, { kind: 'chair' }) },
	bed: { word: 'Bed', fit: (go) => go.addComponent(Furniture, { kind: 'bed' }) },
	bedroll: { word: 'Bedroll', fit: (go) => go.addComponent(Furniture, { kind: 'bed', top: 0.05 }) },
	cart: { word: 'Cart', fit: (go) => go.addComponent(Furniture, { kind: 'cart', places: 2, width: 0.9, floor: CART_FLOOR }) },
	questBoard: { word: 'QuestBoard', fit: (go) => go.addComponent(QuestBoard) },
	bookshelf: {
		word: 'Bookshelf',
		fit: (go) => {
			go.addComponent(Bookshelf);
			go.addComponent(Container, { size: BOOKS.length }).contents.push(...BOOKS.map((id) => instantiateDef(getDef(id))));
		},
	},
};

/**
 * Each chair, bed and bookshelf in the plan as something characters can name and use, once each: the mesh and the collider stay
 * dressing. Called what the map calls it, else after the house it stands in: `HutChair`. Call it with
 * `syncDressingColliders`, after the chunk's buildings are in.
 */
export function syncFurniture(world:DemoWorld):void {
	const props = world.terrain.plan.props;
	// What the plan no longer has (a gamemaster took it away) goes with it.
	const keys = new Set(props.map((spot) => FURNITURE + propKey(spot)));
	for (const go of world.objects.filter((o) => o.name.startsWith(FURNITURE) && !keys.has(o.name))) {
		world.remove(go);
	}
	for (const spot of props) {
		const usable = USABLE[spot.prop];
		const seen = SEEN_PROPS[spot.prop];
		const key = FURNITURE + propKey(spot);
		// A prop a gamemaster put down has a name, so it is a thing too.
		if ((!usable && !seen && !spot.name) || spot.topped || world.objects.some((o) => o.name === key)) {
			continue;
		}
		const house = enclosureAt(world, spot.x, spot.z);
		const id = freeWorldID(world, spot.name ?? `${house?.getComponent(Named)?.id ?? ''}${usable?.word ?? seen ?? propWord(spot.prop)}`);
		const go = new GameObject(id, key);
		go.transform.localPosition = spot;
		go.transform.yaw = spot.yaw;
		go.addComponent(Named, { id });
		if (usable) {
			usable.fit(go);
		}
		else {
			go.addComponent(Prop, { word: seen ?? propWord(spot.prop) });
		}
		world.add(go);
	}
}

/** What a named dressing prop's object is called before its key: `furniture_well_12.50_3.50`. */
export const FURNITURE = 'furniture_';

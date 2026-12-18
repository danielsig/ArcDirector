import { Component, GameObject, inBounds, yawToForward, type XZ } from '@arc-director/kindling';
import { wordsOf } from 'arc-director';
import { upperFirst } from 'arc-director/utils';
import { nameList } from '../../director/names';
import { Named, idOf } from '../../engine/components';
import type { DemoWorld } from '../../engine/demo-world';
import { Container } from '../../items/item-components';
import { BOOKS, getDef } from '../../items/defs';
import { instantiateDef } from '../../items/instance';
import { freeWorldID } from '../../items/pickup';
import { sceneBuildings } from '../houses/buildings';
import { enclosureAt } from '../houses/interior';
import { Chest } from '../chests/chest';
import { QuestBoard } from './QuestBoard';
import { BAR_STOOL_FOOTREST, CART_FLOOR, HAND_CART_FLOOR, propKey, type PropID } from '../props/dressing-plan';
import type { Sense } from '../thing';

/** A chest with no lid: what it holds stands in plain sight, for anyone to take down. */
export class Bookshelf extends Chest {
	public override open = true;

	public override sense():Sense {
		return { ...super.sense(), kind: 'Bookshelf', tags: ['bookshelf'], examine: (name, nameOf, viewer) => `${name} is a bookshelf.${this.inside(viewer)}` };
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
	/** How high the floor its sitters' feet rest on is (m): a cart's bed, a bar stool's footrest. Its seat stands a chair's height over it. */
	public floor = 0;
	/** How far ahead of its place its sitters' feet rest (m): out under the knees on a floor, tucked in on a footrest. */
	public feetAhead = 0.5;
	public places = 1;
	public width = 0;
	/** Whether it has a front a sitter faces out of; one without (a stool) is sat on facing a table beside it, if any. */
	public hasFront = true;
	/** Who rests on each of its places; a free one is null. */
	public occupants:(GameObject | null)[] = [];

	/** How who rests on it stands to it, as sight words it: in a cart, on the rest. */
	public getRelation():'in' | 'on' {
		return this.kind === 'cart' ? 'in' : 'on';
	}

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

	/** Furniture of its kind, and who rests on it: sight tells it of them (`Mabel on Chair3`), examining it too. */
	public sense():Sense {
		const on = occupantNames(this.gameObject);
		const are = on.length > 1 ? 'are' : 'is';
		const where = this.getRelation();
		const noun = this.places > 1 && this.kind === 'chair' ? 'bench' : this.kind;
		return {
			kind: upperFirst(noun),
			tags: [noun],
			interactable: true,
			movable: false,
			examine: (name, nameOf) => `${name} is a ${noun}${on.length > 0 ? `, and ${nameList(on.map(nameOf))} ${are} ${where} it` : ''}.`,
		};
	}
}

/**
 * A flat top things stand on (a table, a bar, a barrel): `top` m up (world), `w` across and `d` deep about its object
 * and turned with it, or a disc `w` across when `isRound`. Someone sat before one at the height for it leans on it.
 */
export class Tabletop extends Component {
	public top = 0;
	public w = 0;
	public d = 0;
	public isRound = false;

	/** Whether world point `x`, `z` is on it. */
	public covers(x:number, z:number):boolean {
		const p = this.gameObject.transform.position;
		const dx = x - p.x;
		const dz = z - p.z;
		if (this.isRound) {
			return Math.hypot(dx, dz) <= this.w / 2;
		}
		const right = yawToForward(this.gameObject.transform.yaw + Math.PI / 2);
		const across = dx * right.x + dz * right.z;
		const along = dx * right.z - dz * right.x;
		return Math.abs(across) <= this.w / 2 && Math.abs(along) <= this.d / 2;
	}
}

/** A table before a seat's place: its top (world height), how far ahead of the place its near edge is (m), and the way a sitter faces it. */
export interface TableBefore {
	top:number;
	edge:number;
	yaw:number;
}

/** How high over a sitter's floor a top is leant on (m): a barrel's at the lowest, a bar's at the highest. */
const LEANT_ON = { low: 0.55, high: 1.1 };
/** How far ahead of a seat's place a table's edge may be to sit at it (m), and how finely that is looked along. */
const TABLE_REACH = 0.6;
const REACH_STEP = 0.05;
/** The ways a seat with no front looks for a table: eight round it. */
const ALL_ROUND = 8;

/**
 * The table place `place` of `seat` is at: the nearest top of the height to lean on straight ahead of it, or, for a seat
 * with no front, in whichever way one is nearest. Looked for once, as someone sits down.
 */
export function tableBefore(seat:GameObject, place:number):TableBefore | undefined {
	const world = seat.world;
	const furniture = seat.getComponent(Furniture);
	if (!world || !furniture) {
		return undefined;
	}
	const at = furniture.placeAt(place);
	const floor = seat.transform.position.y + furniture.floor;
	const tops:Tabletop[] = [];
	world.forEachComponent(Tabletop, (top, go) => {
		const lean = top.top - floor;
		if (lean >= LEANT_ON.low && lean <= LEANT_ON.high && Math.hypot(go.transform.position.x - at.x, go.transform.position.z - at.z) < TABLE_REACH + Math.max(top.w, top.d)) {
			tops.push(top);
		}
	});
	const ahead = seat.transform.yaw + Math.PI;
	const yaws = furniture.hasFront ? [ahead] : Array.from({ length: ALL_ROUND }, (element, i) => ahead + (i * 2 * Math.PI) / ALL_ROUND);
	for (let edge = REACH_STEP; edge <= TABLE_REACH && tops.length > 0; edge += REACH_STEP) {
		for (const yaw of yaws) {
			const f = yawToForward(yaw);
			const top = tops.find((one) => one.covers(at.x + f.x * edge, at.z + f.z * edge));
			if (top) {
				return { top: top.top, edge, yaw };
			}
		}
	}
	return undefined;
}

/** A dressing prop characters see and the gamemaster edits, though no one uses it: a well, a table, a barrel. */
export class Prop extends Component {
	public word = '';
	/** What it is, with its article, as sight says it (`a potter's wheel`); left empty, its word says it (`an anvil`). */
	public noun = '';
	/** Whether it is worked at (a smelter, an anvil): aimed at, and shown to minds as something to act on. */
	public isInteractable = false;

	public sense():Sense {
		const kind = wordsOf(this.word);
		return { kind: this.word, tags: [kind], movable: false, ...this.isInteractable ? { interactable: true } : {}, examine: (name) => `${name} is ${this.noun || withArticle(kind)}.` };
	}
}

/**
 * How sight speaks of a dressing prop: `isNamed` when it is worth a name of its own, one people meet by and talk of;
 * `noun`, what it is with its article, where its key's words would say it wrong.
 */
interface PropWords {
	isNamed?:boolean;
	noun?:string;
}

/** Each dressing prop's words in sight. A prop with no row is named only by a map or a gamemaster, and is what its key says. */
export const PROP_WORDS:{ [propID in PropID]?:PropWords } = {
	well: { isNamed: true },
	table: { isNamed: true },
	barrel: { isNamed: true },
	woodpile: { isNamed: true },
	wheelbarrow: { isNamed: true },
	weaponRack: { isNamed: true },
	fishRack: { isNamed: true },
	sawhorse: { isNamed: true },
	sacks: { noun: 'a pile of sacks' },
	jars: { noun: 'a cluster of jars' },
	pots: { noun: 'a stack of pots' },
	drums: { noun: 'a few fallen column drums' },
	rubble: { noun: 'a heap of rubble' },
	bones: { noun: 'a scatter of bones' },
	curtains: { noun: 'a pair of curtains' },
	oars: { noun: 'a pair of oars' },
	leanTo: { noun: 'a lean-to' },
	bottles: { noun: 'a huddle of bottles' },
	kegs: { noun: 'a rack of kegs' },
	tankards: { noun: 'a few tankards' },
	candles: { noun: 'a few candles' },
	wallBanner: { noun: 'a banner' },
	trash: { noun: 'a heap of trash' },
	trinkets: { noun: 'a stand of trinkets' },
	herbs: { noun: 'a rail of drying herbs' },
	lavender: { noun: 'a bunch of lavender' },
	stairs: { noun: 'a flight of stairs' },
	potterWheel: { noun: 'a potter\'s wheel' },
	washTub: { noun: 'a washtub' },
};

/** What a dressing prop is called as a thing: `fallenColumn` is `FallenColumn`. */
export function propWord(prop:PropID):string {
	return upperFirst(prop);
}

/** What a dressing prop is, as sight says it: its row's noun, else its key's words (`fallenColumn` is a fallen column). */
export function propNoun(prop:PropID):string {
	return PROP_WORDS[prop]?.noun ?? withArticle(wordsOf(prop));
}

/** `words` after `a` or `an`. */
function withArticle(words:string):string {
	return `${/^[aeiou]/.test(words) ? 'an' : 'a'} ${words}`;
}

/** Who rests on `seat`, for the words about it. */
export function occupantNames(seat:GameObject):string[] {
	return (seat.getComponent(Furniture)?.occupants ?? []).filter((go) => !!go).map(idOf);
}

/** A stool tall enough to sit at a bar: its seat a stool's height over its footrest, the feet tucked in on that. */
export const BAR_STOOL = { kind: 'chair', hasFront: false, floor: BAR_STOOL_FOOTREST, feetAhead: 0.2 } satisfies Partial<Furniture>;

/** The dressing props characters can use: what each is called, and what makes it so. */
const USABLE:{ [name:string]:{ word:string; fit:(go:GameObject)=>void } | undefined } = {
	chair: { word: 'Chair', fit: (go) => go.addComponent(Furniture, { kind: 'chair' }) },
	bed: { word: 'Bed', fit: (go) => go.addComponent(Furniture, { kind: 'bed' }) },
	bigBed: { word: 'Bed', fit: (go) => go.addComponent(Furniture, { kind: 'bed' }) },
	stool: { word: 'Stool', fit: (go) => go.addComponent(Furniture, { kind: 'chair', hasFront: false }) },
	barStool: { word: 'BarStool', fit: (go) => go.addComponent(Furniture, BAR_STOOL) },
	bench: { word: 'Bench', fit: (go) => go.addComponent(Furniture, { kind: 'chair', places: 2, width: 1.1 }) },
	armchair: { word: 'Armchair', fit: (go) => go.addComponent(Furniture, { kind: 'chair' }) },
	bedroll: { word: 'Bedroll', fit: (go) => go.addComponent(Furniture, { kind: 'bed', top: 0.05 }) },
	cart: { word: 'Cart', fit: (go) => go.addComponent(Furniture, { kind: 'cart', places: 2, width: 0.9, floor: CART_FLOOR }) },
	handCart: { word: 'HandCart', fit: (go) => go.addComponent(Furniture, { kind: 'cart', places: 2, width: 0.9, floor: HAND_CART_FLOOR }) },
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
		const isNamed = !!PROP_WORDS[spot.prop]?.isNamed;
		const key = FURNITURE + propKey(spot);
		// A prop a gamemaster put down has a name, so it is a thing too.
		if ((!usable && !isNamed && !spot.name) || spot.topped || world.objects.some((o) => o.name === key)) {
			continue;
		}
		// The house it stands in, read from the map, so it is named the same whichever chunk loads first; else the room.
		const house = sceneBuildings(world.terrain).find((b) => inBounds(b.inside, spot.x, spot.z))?.name ?? enclosureAt(world, spot.x, spot.z)?.getComponent(Named)?.id;
		const id = freeWorldID(world, spot.name ?? `${house ?? ''}${usable?.word ?? propWord(spot.prop)}`);
		const go = new GameObject(id, key);
		go.transform.localPosition = spot;
		go.transform.yaw = spot.yaw;
		go.addComponent(Named, { id });
		if (usable) {
			usable.fit(go);
		}
		else {
			go.addComponent(Prop, { word: propWord(spot.prop), noun: propNoun(spot.prop) });
		}
		world.add(go);
	}
}

/** What a named dressing prop's object is called before its key: `furniture_well_12.50_3.50`. */
export const FURNITURE = 'furniture_';

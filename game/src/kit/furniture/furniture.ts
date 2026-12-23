import { Component, GameObject, inBounds, yawToForward, type XZ } from '@arc-director/kindling';
import { wordsOf } from 'arc-director';
import { compact, range, upperFirst } from 'arc-director/utils';
import { nameList } from '../../director/names';
import { Named, idOf } from '../../engine/components';
import type { DemoWorld } from '../../engine/demo-world';
import { Container } from '../../items/item-components';
import { BOOKS, getDef } from '../../items/defs';
import { instantiateDef } from '../../items/instance';
import { freeWorldID } from '../../items/pickup';
import { sceneBuildings, type Building } from '../houses/buildings';
import { enclosureAt } from '../houses/interior';
import { Chest } from '../chests/chest';
import { QuestBoard } from './QuestBoard';
import { BAR_STOOL_FOOTREST, CART_FLOOR, HAND_CART_FLOOR, HANGS_OVER, OPEN_FLAMES, PROP_FOOTPRINT, PROP_TOP, propKey, SET_ON_TOP, SET_ON_TOP_UNLISTED, type DressingProp, type PropID } from '../props/dressing-plan';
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
		return placeAlong(this.gameObject.transform.position, this.gameObject.transform.yaw, this.places, this.width, i);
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

/** Where place `i` of `places` side by side across `width` is, world XZ, on a seat at `p` turned `yaw`: left to right as one sits. */
function placeAlong(p:XZ, yaw:number, places:number, width:number, i:number):XZ {
	const right = yawToForward(yaw + Math.PI / 2);
	const along = (i - (places - 1) / 2) * width / places;
	return { x: p.x + right.x * along, z: p.z + right.z * along };
}

/** A flat top, standing or planned: its middle and yaw (world), its height `top`, `w` across and `d` deep, or a disc `w` across when `isRound`. */
export interface TopShape {
	x:number;
	z:number;
	yaw:number;
	top:number;
	w:number;
	d:number;
	isRound:boolean;
}

/** Whether world point `x`, `z` is on `shape`, at least `inset` m in from its rim. */
function isOnTop(shape:TopShape, x:number, z:number, inset = 0):boolean {
	const dx = x - shape.x;
	const dz = z - shape.z;
	if (shape.isRound) {
		return Math.hypot(dx, dz) <= shape.w / 2 - inset;
	}
	const right = yawToForward(shape.yaw + Math.PI / 2);
	const across = dx * right.x + dz * right.z;
	const along = dx * right.z - dz * right.x;
	return Math.abs(across) <= shape.w / 2 - inset && Math.abs(along) <= shape.d / 2 - inset;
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

	/** Its shape where it stands now. */
	public getShape():TopShape {
		const p = this.gameObject.transform.position;
		return { x: p.x, z: p.z, yaw: this.gameObject.transform.yaw, top: this.top, w: this.w, d: this.d, isRound: this.isRound };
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
	const tops:TopShape[] = [];
	world.forEachComponent(Tabletop, (top) => {
		tops.push(top.getShape());
	});
	return tableAt(furniture.placeAt(place), seat.transform.position.y + furniture.floor, seat.transform.yaw, furniture.hasFront, tops);
}

/**
 * The table a place at `at` sits at, its sitter's feet on `floor`, of a seat turned `yaw`: the nearest of `tops` of
 * the height to lean on straight ahead of it, or, with no front, in whichever way one is nearest.
 */
function tableAt(at:XZ, floor:number, yaw:number, hasFront:boolean, tops:readonly TopShape[]):TableBefore | undefined {
	const near = tops.filter((top) => {
		const lean = top.top - floor;
		return lean >= LEANT_ON.low && lean <= LEANT_ON.high && Math.hypot(top.x - at.x, top.z - at.z) < TABLE_REACH + Math.max(top.w, top.d);
	});
	const ahead = yaw + Math.PI;
	const yaws = hasFront ? [ahead] : Array.from({ length: ALL_ROUND }, (element, i) => ahead + (i * 2 * Math.PI) / ALL_ROUND);
	for (let edge = REACH_STEP; edge <= TABLE_REACH && near.length > 0; edge += REACH_STEP) {
		for (const way of yaws) {
			const f = yawToForward(way);
			const shape = near.find((one) => isOnTop(one, at.x + f.x * edge, at.z + f.z * edge));
			if (shape) {
				return { top: shape.top, edge, yaw: way };
			}
		}
	}
	return undefined;
}

/**
 * Where a sitter's forearms lie on the top before it (m): from its elbows at the top's edge, `elbows` out to either side
 * of its place, in to its fingertips `reach` on, `hands` out.
 */
const FOREARMS = { elbows: 0.24, hands: 0.1, reach: 0.45 };
/** How near a top's height a thing stands to be set on it (m). */
const ON_TOP_SLACK = 0.02;
/** How far round where it was set a thing in the way looks for room (m), how finely, and in how many ways. */
const ROOM_SEARCH = { out: 0.8, step: 0.02, ways: 16 };

/**
 * A seat as planned, before it stands: its middle (world), the floor its sitters' feet rest on, its yaw (its sitters
 * face out of its front, the other way), `places` side by side across `width`, and `hasFront` as {@link Furniture}'s.
 */
export interface SeatPlan {
	at:XZ;
	floor:number;
	yaw:number;
	places:number;
	width:number;
	hasFront:boolean;
}

/** Tops and seats as planned that are no props: a counter and the bench before it. */
export interface Seating {
	tops:readonly TopShape[];
	seats:readonly SeatPlan[];
}

/** Where one sitter's forearms rest on its table: its place, the way it faces, and how far ahead the top's edge is. */
interface ForearmRest {
	at:XZ;
	ahead:XZ;
	edge:number;
}

/** Whether a thing `r` m round at `x`, `z` lies under `rest`'s forearms. */
function isUnderForearms(rest:ForearmRest, x:number, z:number, r:number):boolean {
	const dx = x - rest.at.x;
	const dz = z - rest.at.z;
	const along = dx * rest.ahead.x + dz * rest.ahead.z;
	const across = dx * rest.ahead.z - dz * rest.ahead.x;
	const out = FOREARMS.elbows + (FOREARMS.hands - FOREARMS.elbows) * Math.min(1, Math.max(0, (along - rest.edge) / FOREARMS.reach));
	return Math.abs(across) < out + r && along > rest.edge - r && along < rest.edge + FOREARMS.reach + r;
}

/** The top a planned prop is, if it has one others are set on. */
function plannedTop(spot:DressingProp):TopShape[] {
	const foot = PROP_FOOTPRINT[spot.prop];
	const top = PROP_TOP[spot.prop];
	return foot && top !== undefined ? [{ x: spot.x, z: spot.z, yaw: spot.yaw, top: spot.y + top, w: foot.w, d: foot.d, isRound: !!foot.round }] : [];
}

/** The seat a planned prop is, if it is sat on. */
function plannedSeat(spot:DressingProp):SeatPlan[] {
	const rest = USABLE[spot.prop]?.rest;
	return rest?.kind === 'chair'
		? [{ at: spot, floor: spot.y + (rest.floor ?? 0), yaw: spot.yaw, places: rest.places ?? 1, width: rest.width ?? 0, hasFront: rest.hasFront ?? true }]
		: [];
}

/** Where the sitters on `seat` rest their forearms, at whichever of `tops` each of its places sits at. */
function forearmRests(seat:SeatPlan, tops:readonly TopShape[]):ForearmRest[] {
	return range(seat.places).map((i) => placeAlong(seat.at, seat.yaw, seat.places, seat.width, i)).flatMap((at) => {
		const table = tableAt(at, seat.floor, seat.yaw, seat.hasFront, tops);
		return table ? [{ at, ahead: yawToForward(table.yaw), edge: table.edge }] : [];
	});
}

/** How far out from its middle `prop` takes room on a top. */
function thingRadius(prop:PropID):number {
	const foot = PROP_FOOTPRINT[prop];
	return SET_ON_TOP[prop] ?? (foot ? Math.max(foot.w, foot.d) / 2 : SET_ON_TOP_UNLISTED);
}

/**
 * `props` with every thing set on a table that lies where a sitter at it rests its forearms moved to the nearest spot
 * on the same top clear of every sitter's forearms and of the other things there, or left off when there is none. What
 * hangs high over its top stays. Tables and seats are the props', and `more`'s.
 */
export function clearOfForearms(props:readonly DressingProp[], more:Seating = { tops: [], seats: [] }):DressingProp[] {
	const tops = [...props.flatMap(plannedTop), ...more.tops];
	const rests = [...props.flatMap(plannedSeat), ...more.seats].flatMap((seat) => forearmRests(seat, tops));
	const topUnder = (spot:DressingProp):TopShape | undefined => (HANGS_OVER[spot.prop] === undefined
		? tops.find((top) => Math.abs(top.top - spot.y) < ON_TOP_SLACK && isOnTop(top, spot.x, spot.z))
		: undefined);
	const isInWay = (spot:DressingProp):boolean => rests.some((rest) => isUnderForearms(rest, spot.x, spot.z, thingRadius(spot.prop)));
	const out:(DressingProp | undefined)[] = [...props];
	out.forEach((spot, i) => {
		const top = spot && topUnder(spot);
		if (!spot || !top || !isInWay(spot)) {
			return;
		}
		const r = thingRadius(spot.prop);
		const others = compact(out).filter((other) => other !== spot && topUnder(other) === top);
		const isClear = (x:number, z:number):boolean => isOnTop(top, x, z, r)
			&& !rests.some((rest) => isUnderForearms(rest, x, z, r))
			&& !others.some((other) => Math.hypot(other.x - x, other.z - z) < r + thingRadius(other.prop));
		for (let d = ROOM_SEARCH.step; d <= ROOM_SEARCH.out; d += ROOM_SEARCH.step) {
			const way = range(ROOM_SEARCH.ways).find((k) => isClear(spot.x + d * Math.cos(k * 2 * Math.PI / ROOM_SEARCH.ways), spot.z + d * Math.sin(k * 2 * Math.PI / ROOM_SEARCH.ways)));
			if (way !== undefined) {
				const angle = way * 2 * Math.PI / ROOM_SEARCH.ways;
				out[i] = { ...spot, x: spot.x + d * Math.cos(angle), z: spot.z + d * Math.sin(angle) };
				return;
			}
		}
		out[i] = undefined;
	});
	return compact(out);
}

/** How far round a flame on a table the walls are looked for (m), in how many ways, by what steps. */
const WALL_SEARCH = { out: 1.5, step: 0.05, ways: 8 };

/**
 * `props` with every open flame set on a table ({@link OPEN_FLAMES}: a lantern, candles) moved to the corner of its top
 * farthest from the walls that lies clear of every sitter's forearms and of the other things there, of those as far the
 * one nearest a sitter: a light to read by, out in the room, off the arms. One with no such corner stays. `isSolid`
 * says where a wall stands; tables and seats are the props', and `more`'s.
 */
export function flamesAtOpenCorner(props:readonly DressingProp[], isSolid:(x:number, z:number)=>boolean, more:Seating = { tops: [], seats: [] }):DressingProp[] {
	const tops = [...props.flatMap(plannedTop), ...more.tops];
	const seats = [...props.flatMap(plannedSeat), ...more.seats];
	const rests = seats.flatMap((seat) => forearmRests(seat, tops));
	const wallDistance = (x:number, z:number):number => Math.min(...range(WALL_SEARCH.ways).map((k) => {
		const [dx, dz] = [Math.cos(k * 2 * Math.PI / WALL_SEARCH.ways), Math.sin(k * 2 * Math.PI / WALL_SEARCH.ways)];
		let d = 0;
		while (d < WALL_SEARCH.out && !isSolid(x + dx * d, z + dz * d)) {
			d += WALL_SEARCH.step;
		}
		return d;
	}));
	const out = [...props];
	out.forEach((spot, i) => {
		const top = OPEN_FLAMES.has(spot.prop) && HANGS_OVER[spot.prop] === undefined
			? tops.find((one) => !one.isRound && Math.abs(one.top - spot.y) < ON_TOP_SLACK && isOnTop(one, spot.x, spot.z))
			: undefined;
		if (!top) {
			return;
		}
		const r = thingRadius(spot.prop);
		const others = out.filter((other) => other !== spot && Math.abs(top.top - other.y) < ON_TOP_SLACK && isOnTop(top, other.x, other.z));
		const [right, ahead] = [yawToForward(top.yaw + Math.PI / 2), yawToForward(top.yaw)];
		const corners = [[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([a, b]) => ({
			x: top.x + right.x * a! * (top.w / 2 - r) + ahead.x * b! * (top.d / 2 - r),
			z: top.z + right.z * a! * (top.w / 2 - r) + ahead.z * b! * (top.d / 2 - r),
		})).filter(({ x, z }) => !rests.some((rest) => isUnderForearms(rest, x, z, r)) && !others.some((other) => Math.hypot(other.x - x, other.z - z) < r + thingRadius(other.prop)));
		const nearestSeat = ({ x, z }:XZ):number => Math.min(Infinity, ...seats.map((seat) => Math.hypot(seat.at.x - x, seat.at.z - z)));
		const best = corners.map((c) => ({ ...c, open: Math.round(wallDistance(c.x, c.z) / WALL_SEARCH.step) })).sort((a, b) => b.open - a.open || nearestSeat(a) - nearestSeat(b))[0];
		if (best) {
			out[i] = { ...spot, x: best.x, z: best.z };
		}
	});
	return out;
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

/** Where a usable prop stands: its spot, the house it stands in, if any, and every prop of the plan. */
interface Standing {
	spot:DressingProp;
	house:Building | undefined;
	props:readonly DressingProp[];
}

/** How many books a bookshelf has room for, at the least. */
const SHELF_ROOM = BOOKS.length;

/** The books on the bookshelf at `spot`: its house's (`EntityLegend.books`, else `BOOKS`), split in order among the house's shelves; all of them on one in no house. */
function shelfBooks({ spot, house, props }:Standing):readonly string[] {
	const books = house?.door.books ?? BOOKS;
	const shelves = house ? props.filter((p) => p.prop === 'bookshelf' && inBounds(house.inside, p.x, p.z)) : [spot];
	const each = Math.ceil(books.length / shelves.length);
	const nth = Math.max(0, shelves.indexOf(spot));
	return books.slice(nth * each, (nth + 1) * each);
}

/** The dressing props characters can use: what each is called, the `Furniture` it is if it is rested on, and what else makes it so. */
const USABLE:{ [name:string]:{ word:string; rest?:Partial<Furniture>; fit?:(go:GameObject, at:Standing)=>void } | undefined } = {
	chair: { word: 'Chair', rest: { kind: 'chair' } },
	bed: { word: 'Bed', rest: { kind: 'bed' } },
	bigBed: { word: 'Bed', rest: { kind: 'bed' } },
	stool: { word: 'Stool', rest: { kind: 'chair', hasFront: false } },
	barStool: { word: 'BarStool', rest: BAR_STOOL },
	bench: { word: 'Bench', rest: { kind: 'chair', places: 2, width: 1.1 } },
	armchair: { word: 'Armchair', rest: { kind: 'chair' } },
	bedroll: { word: 'Bedroll', rest: { kind: 'bed', top: 0.05 } },
	cart: { word: 'Cart', rest: { kind: 'cart', places: 2, width: 0.9, floor: CART_FLOOR } },
	handCart: { word: 'HandCart', rest: { kind: 'cart', places: 2, width: 0.9, floor: HAND_CART_FLOOR } },
	questBoard: { word: 'QuestBoard', fit: (go) => go.addComponent(QuestBoard) },
	bookshelf: {
		word: 'Bookshelf',
		fit: (go, at) => {
			const books = shelfBooks(at);
			go.addComponent(Bookshelf);
			go.addComponent(Container, { size: Math.max(SHELF_ROOM, books.length) }).contents.push(...books.map((id) => instantiateDef(getDef(id))));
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
		const building = sceneBuildings(world.terrain).find((b) => inBounds(b.inside, spot.x, spot.z));
		const house = building?.name ?? enclosureAt(world, spot.x, spot.z)?.getComponent(Named)?.id;
		const id = freeWorldID(world, spot.name ?? `${house ?? ''}${usable?.word ?? propWord(spot.prop)}`);
		const go = new GameObject(id, key);
		go.transform.localPosition = spot;
		go.transform.yaw = spot.yaw;
		go.addComponent(Named, { id });
		if (usable) {
			if (usable.rest) {
				go.addComponent(Furniture, usable.rest);
			}
			usable.fit?.(go, { spot, house: building, props });
		}
		else {
			go.addComponent(Prop, { word: propWord(spot.prop), noun: propNoun(spot.prop) });
		}
		world.add(go);
	}
}

/** What a named dressing prop's object is called before its key: `furniture_well_12.50_3.50`. */
export const FURNITURE = 'furniture_';

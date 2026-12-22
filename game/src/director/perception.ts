import { lookYaw } from '../characters/look-yaw';
import { BoxCollider, yawToForward, distanceXZ, type GameObject } from '@arc-director/kindling';
import { Gamemaster, itemText, RESERVED_TAGS, type ArcRunner, type Inventory, type ItemRow, type NameOf, type SeenObject, type Sight, wordKey } from 'arc-director';
import { getOrAdd } from 'arc-director/utils';
import { BODY_SLOTS, HumanBody, Lock, Named, Vitals, Wallet, Merchant, MarketplaceNPC, Companion, Wanted, alarmActive, idOf } from '../engine/components';
import { houseWallAt, Interior, whereabouts } from '../kit/houses/interior';
import type { DemoWorld } from '../engine/demo-world';
import { DemoMeshRenderer } from '../engine/demo-mesh-renderer';
import { Container, Item, Pickupable } from '../items/item-components';
import {
	findCarried,
	isOccupied,
	itemMatchesName,
	listCarried,
	slotItem,
} from '../items/inventory';
import { itemID, itemType, type ItemInstance } from '../items/instance';
import { coinsOf } from '../items/wallet';
import { getDef, worthOf } from '../items/defs';
import { passageDoors } from '../world/passages';
import { captureItem } from '../world/spawn-item';
import { inLineOfSight } from '../world/path';
import { CELL_SIZE } from '../world/constants';
import { talkNotices } from './talk-attend';
import { isLiving, nameList } from './names';
import type { GameHost } from './adapter';
import { fightExprTags, fightProximityNote, fightRole } from './fight';
import { isFood, isRaw } from '../items/use';
import { Bridge } from '../kit/bridge/bridge';
import { Furniture } from '../kit/furniture/furniture';
import { Seated } from '../characters/Seated';
import { chestHolding } from '../kit/chests/chest';
import { sensesOf } from '../kit/thing';

/** How far a character sees, in meters, where nothing stands in the way. */
export const SIGHT = 24;

export function carriedLabels(character:GameObject):string[] {
	const seen = new Set<string>();
	const out:string[] = [];
	for (const it of listCarried(character)) {
		const label = itemID(it);
		const key = wordKey(label);
		if (!key || seen.has(key)) {
			continue;
		}
		seen.add(key);
		out.push(label);
	}
	return out;
}

/** Each object's tags for the frame they were worked out in: the director asks for every object, for every character, every frame. */
const frameTags = new WeakMap<GameObject, { time:number | undefined; tags:string[] }>();

/** What kind of thing `go` is, as tags (`person`, `item`, `door`, `tree`, …). A fresh array the caller may change. */
export function tagsOf(go:GameObject):string[] {
	const time = go.world?.time;
	let known = frameTags.get(go);
	// Out of any world, nothing marks a frame: worked out each time.
	if (!known || time === undefined || known.time !== time) {
		known = { time, tags: tagsNow(go) };
		frameTags.set(go, known);
	}
	return [...known.tags];
}

/** Whether `go` is an item, lying where it is or to be picked up. */
export function isTaggedItem(go:GameObject):boolean {
	return !!(go.getComponent(Pickupable) || go.getComponent(Item));
}

/** Whether `go` is a character: a body that has fallen is none any more, but a thing, nothing to pick up or deal with. */
export function isTaggedCharacter(go:GameObject):boolean {
	return !!go.getComponent(HumanBody) && isLiving(go);
}

function tagsNow(go:GameObject):string[] {
	const interior = go.getComponent(Interior);
	const tags = interior ? [...(interior.room ? ['room'] : ['building', 'house']), 'landmark'] : [];
	tags.push(...sensesOf(go).flatMap((s) => s.tags ?? []));
	if (isTaggedItem(go)) {
		tags.push('item');
	}
	if (isTaggedCharacter(go)) {
		tags.push(RESERVED_TAGS.character);
	}
	if (go.getComponent(Wanted)?.enabled) {
		tags.push('thief');
	}
	if (alarmActive(go)) {
		tags.push('alarm');
	}
	const mesh = go.getComponent(DemoMeshRenderer)?.meshID ?? '';
	if (mesh === 'tree_oak' || mesh === 'tree_pine' || mesh === 'tree_palm') {
		tags.push('tree');
	}
	if (mesh.startsWith('pillar')) {
		tags.push('pillar');
	}
	if (mesh === 'boulder' || mesh.startsWith('river_boulder')) {
		tags.push('boulder', 'rock');
	}
	if (mesh === 'waterfall') {
		tags.push('waterfall', 'river', 'water');
	}
	return tags;
}

function poseXZ(go:GameObject):{ point:number[]; facing:number[] } {
	const p = go.transform.position;
	const f = yawToForward(lookYaw(go));
	return { point: [p.x, p.z], facing: [f.x, f.z] };
}

/** Between the notes of two things one is doing at once (`sitting while reading`). */
const NOTE_JOIN = ' while ';

/** Meters in from a wide thing's ends, and out from its face, where it is seen from. */
const SEEN_INSET = 0.25;
const SEEN_OUTSET = 0.05;

/**
 * Where `observer` sees `go`: its middle, or for something wider than a cell (a web across a passage) its face toward
 * the observer, a little in from its ends and just in front of it. A line to its middle would cross the rest of it and
 * hide it from everywhere; one to an end would graze the walls it spans between.
 */
function seenPoint(go:GameObject, observer?:GameObject):number[] {
	const nearest = observer && sensesOf(go).find((sense) => sense.nearestTo)?.nearestTo;
	if (nearest) {
		return nearest([observer.transform.position.x, observer.transform.position.z]);
	}
	const p = go.transform.position;
	const size = go.getComponent(BoxCollider)?.size;
	if (!observer || !size || Math.max(size.x, size.z) <= CELL_SIZE) {
		return [p.x, p.z];
	}
	// Turned a quarter, its width lies along Z.
	const across = Math.abs(Math.sin(go.transform.yaw)) > 0.7;
	const sizeX = across ? size.z : size.x;
	const sizeZ = across ? size.x : size.z;
	const o = observer.transform.position;
	const along = (center:number, half:number, at:number):number => Math.min(center + half - SEEN_INSET, Math.max(center - half + SEEN_INSET, at));
	const face = (center:number, half:number, at:number):number => center + Math.sign(at - center) * (half + SEEN_OUTSET);
	return sizeX >= sizeZ
		? [along(p.x, sizeX / 2, o.x), face(p.z, sizeZ / 2, o.z)]
		: [face(p.x, sizeX / 2, o.x), along(p.z, sizeZ / 2, o.z)];
}

/** `go` as `observer` sees it; `viewer`, a gamemaster looking from `observer`'s place, takes no side in a fight and sees which wall a door is in. */
function seenOf(go:GameObject, observer?:GameObject, host?:GameHost, viewer?:ArcRunner<GameObject>):SeenObject {
	const isGamemaster = viewer instanceof Gamemaster;
	const sides = host && observer && !isGamemaster ? fightExprTags(host, observer, go) : [];
	const tags = sides.length > 0 ? [...tagsOf(go), ...sides] : tagsOf(go);
	const isCharacter = tags.includes(RESERVED_TAGS.character);
	const sensed = sensesOf(go);
	const interactable = isCharacter
		|| sensed.some((s) => s.interactable)
		|| !!go.getComponent(Pickupable)
		|| !!go.getComponent(MarketplaceNPC)
		|| !!go.getComponent(Merchant)
		|| !!go.getComponent(Interior);
	const pose = poseXZ(go);
	const row:SeenObject = {
		id: idOf(go),
		point: seenPoint(go, observer),
		facing: pose.facing,
		tags,
	};
	if (interactable) {
		row.interactable = true;
		row.interesting = 1;
	}
	// An item lying where it is seen: its values read in its row and in watches (`Lantern.oil`).
	const lying = go.getComponent(Item);
	if (lying && go.getComponent(Pickupable)) {
		row.item = { type: itemType(captureItem(go)), ...lying.state ? { state: lying.state } : {} };
	}
	if (host && observer && isCharacter) {
		const vitals = go.getComponent(Vitals);
		if (vitals && fightRole(host, go)) {
			row.hp = vitals.hp;
			row.maxHP = vitals.maxHP;
		}
		const note = isGamemaster ? undefined : fightProximityNote(host, observer, go);
		if (note) {
			row.note = note;
		}
	}
	// A fight comes first; then everything its components tell.
	const said = row.note || sensed.flatMap((s) => (s.note ? [s.note] : [])).join(NOTE_JOIN);
	// A gamemaster builds by the sides: it sees which wall a door or a window is in. Its building's own, said so, or a
	// bare "north wall" reads as a wall standing round the building.
	const wall = isGamemaster && go.world ? houseWallAt(go.world, go.transform.position.x, go.transform.position.z) : undefined;
	const note = [wall ? `in its building's ${wall} wall` : '', said].filter(Boolean).join(', ');
	if (note) {
		row.note = note;
	}
	const kind = sensed.find((s) => s.kind)?.kind;
	if (kind) {
		row.kind = kind;
	}
	const state = Object.assign({}, ...sensed.map((s) => s.state ?? {})) as { [name:string]:string };
	if (Object.keys(state).length > 0) {
		row.state = state;
	}
	if (sensed.some((s) => s.always)) {
		row.always = true;
	}
	if (sensed.some((s) => s.movable === false) || go.getComponent(Interior)) {
		row.movable = false;
	}
	else if (go.getComponent(Pickupable)) {
		row.movable = true;
	}
	return row;
}

/** Whether `body` carries an item of def `defID`, held, worn or packed. */
const carrying = (defID:string) => (body:GameObject):boolean => !!findCarried(body, (it) => it.defID === defID);

/**
 * What catches whose eye (`withSight({ notice })`): trees whoever carries an axe, rocks (ore in them or none) whoever
 * carries a pickaxe, pillars no one but one with controls on it (`hasControls`).
 */
export function noticeOf(hasControls:(id:string)=>boolean):{ readonly [tag:string]:(body:GameObject, thing:SeenObject)=>boolean } {
	return { tree: carrying('axe'), rock: carrying('pickaxe'), pillar: (body, thing) => hasControls(thing.id) };
}

/** What each world's looks asked after one id look at, for the frame it was asked in: an event asks it of every character. */
const frameAsked = new WeakMap<DemoWorld, { time:number; byID:Map<string, GameObject[]> }>();

/**
 * The objects a look asked after `only` looks at: the one of that id, else every chest that holds something so named,
 * whose open lid shows it. What someone carries is in no one's sight.
 */
function askedAfter(world:DemoWorld, only:string):GameObject[] {
	let known = frameAsked.get(world);
	if (known?.time !== world.time) {
		known = { time: world.time, byID: new Map() };
		frameAsked.set(world, known);
	}
	return getOrAdd(known.byID, only, () => {
		const one = world.findNamed(only);
		return one && idOf(one) === only ? [one] : world.objects.filter((go) => chestHolding(go, only));
	});
}

/**
 * What `character` could see around it, each thing as a row; asked after one thing (`only`, its id), of {@link askedAfter}
 * alone. `viewer`: who looks, where it is not `character` itself: a gamemaster looking from its vantage notices
 * everyone with a body, and what is there for builders.
 */
export function lookWorld(character:GameObject, ambient:string, host?:GameHost, only?:string, viewer?:ArcRunner<GameObject>):Sight {
	const isGamemaster = viewer instanceof Gamemaster;
	const pose = poseXZ(character);
	const self = { id: idOf(character), point: pose.point, facing: pose.facing };
	// Where it stands is its vantage's, not a gamemaster's.
	const place = [...isGamemaster ? [] : [restingWords(character), whereabouts(character)], ambient].filter(Boolean).join(' ');
	const world = character.world;
	const objects:SeenObject[] = [];
	if (!world) {
		return { self, ambient: place || undefined, objects };
	}
	const ax = character.transform.position.x;
	const az = character.transform.position.z;
	// The doors of the passage it stands in, seen however the passage turns or whoever stands in the way.
	const passageDoorSet = new Set(passageDoors(world, ax, az));
	// Whoever stands on a span reads as on it: `Forager and Angler on Bridge, it is lowered`.
	const onSpan = new Map<GameObject, string>();
	world.forEachComponent(Bridge, (span, go) => {
		for (const occupant of span.occupants()) {
			onSpan.set(occupant, idOf(go));
		}
	});
	for (const go of only === undefined ? world.objects : askedAfter(world, only)) {
		if ((go === character && !isGamemaster) || go.id === 'MainCamera' || world.isBodiless(go) || (!isGamemaster && !talkNotices(character, go))) {
			continue;
		}
		// Only what has a name and is there: unnamed dressing (a wall torch) would show by its internal id, and a model goes to it.
		if (!go.getComponent(Named) || sensesOf(go).some((s) => s.isGone)) {
			continue;
		}
		if (!isGamemaster && sensesOf(go).some((s) => s.isForBuilders)) {
			continue;
		}
		// A place it stands in is where it is (its whereabouts say so), not somewhere to go to.
		if (!isGamemaster && go.getComponent(Interior)?.isInside(ax, az)) {
			continue;
		}
		const gp = go.transform.position;
		const ours = passageDoorSet.has(go);
		if (!ours && Math.hypot(gp.x - ax, gp.z - az) > SIGHT && !sensesOf(go).some((s) => s.always)) {
			continue;
		}
		const row = seenOf(go, character, host, viewer);
		if (ours) {
			row.always = true;
		}
		// A body is seen where it fell.
		if (go.getComponent(HumanBody) && !isLiving(go)) {
			row.note = 'dead';
		}
		const span = onSpan.get(go);
		// Who rests on a seat reads as on it (`Mabel on Chair3`), in a cart as in it.
		const seat = go.getComponent(Seated)?.seatID;
		const furniture = seat ? world.findByID(seat)?.getComponent(Furniture) : undefined;
		if (span) {
			row.attachedTo = span;
			row.attachMode = 'on';
		}
		else if (seat && furniture) {
			row.attachedTo = seat;
			row.attachMode = furniture.getRelation();
		}
		objects.push(row);
	}
	return { self, ambient: place || undefined, objects };
}

/** Where `character` rests, as sight says it of anyone else (`Mabel in Cart`, `Mabel on Chair3`): `You are in Lift.`; nothing on its feet. */
function restingWords(character:GameObject):string {
	const seated = character.getComponent(Seated);
	const seat = seated?.resting ? character.world?.findByID(seated.seatID) : undefined;
	const furniture = seat?.getComponent(Furniture);
	return seat && furniture ? `You are ${furniture.getRelation()} ${idOf(seat)}.` : '';
}

/** `item` as its row, with what its owner knows of it where `isNoted`: `MoonMushroom`, `worth 1 gold, food`. */
function itemRow(item:ItemInstance, isNoted = true):ItemRow {
	const worth = worthOf(item.defID);
	const note = isNoted ? [worth !== undefined && `worth ${worth} gold${item.count > 1 ? ' each' : ''}`, isFood(item) && (isRaw(item) ? 'raw food' : 'food')].filter(Boolean).join(', ') : '';
	const [type, name] = [itemType(item), itemID(item)];
	const tags = [...item.Key ? ['key'] : [], .../mushroom/i.test(item.name) ? ['mushroom'] : []];
	return { id: item.id, type, ...name !== type ? { name } : {}, count: item.count, ...item.state ? { state: item.state } : {}, ...note ? { note } : {}, ...tags.length > 0 ? { tags } : {} };
}

/** What `character` wears and carries; what anything else holds (a chest), as its pockets. */
export function inventoryOf(character:GameObject):Inventory {
	const worn:{ [slot:string]:ItemRow | string } = {};
	const human = character.getComponent(HumanBody);
	if (!human) {
		const held = listCarried(character);
		return held.length > 0 ? { pockets: held.map((item) => itemRow(item, false)) } : {};
	}
	if (human) {
		for (const slot of BODY_SLOTS) {
			const fill = human.slots[slot];
			if (!fill) {
				continue;
			}
			worn[slot] = isOccupied(fill) ? `occupied by ${fill.occupiedBy}` : itemRow(fill, false);
		}
	}
	const purse = character.getComponent(Wallet);
	// What it carries loose, where its body keeps no pockets of its own: what is put in it lands there (`carryBags`).
	const pocketItems = (human.pockets ?? character.getComponent(Container))?.contents.map((item) => itemRow(item)) ?? [];
	const packItem = human ? slotItem(human, 'back') : null;
	const packItems = packItem?.Container?.contents.map((item) => itemRow(item)) ?? [];
	return {
		worn: Object.keys(worn).length > 0 ? worn : undefined,
		purse: purse ? purse.coins : undefined,
		pockets: pocketItems.length > 0 ? pocketItems : undefined,
		pack: packItem && packItems.length > 0
			? { name: itemID(packItem), items: packItems }
			: undefined,
		// The right hand is the main hand.
		held: human && (['right', 'left'] as const).flatMap((hand) => slotItem(human, `hands.${hand}.held`)?.id ?? []),
	};
}

export function followedCarry(body:GameObject | undefined):string {
	const bond = body?.getComponent(Companion);
	if (!body || !bond) {
		return '';
	}
	const followed = body.world?.findByID(bond.targetID);
	if (!followed) {
		return '';
	}
	const items = carriedLabels(followed);
	return `${bond.targetID} is carrying: ${items.length > 0 ? items.join(', ') : 'nothing you can see'}.`;
}

/** What `character` learns examining `target`, each id named as `name` names it: an item it carries, or a thing in sight; nothing for anything else. */
export function doExamine(world:DemoWorld, character:GameObject, name:NameOf, target:string):string | undefined {
	const held = findCarried(character, (it) => itemMatchesName(it, target));
	if (held) {
		return examineItem(world, held, name);
	}
	const go = world.findNamed(target);
	if (!go) {
		return undefined;
	}
	// Everyone sees what is seen from afar (the bridge); anything else is seen where light reaches it from near enough.
	const seen = sensesOf(go).some((s) => s.always)
		|| (talkNotices(character, go) && distanceXZ(character, go) <= SIGHT && inLineOfSight(world, 'light', character.transform.position, go.transform.position));
	return seen ? examineWorld(go, character, name) : undefined;
}

/** The named doors and chests `key` opens. */
function locksFor(world:DemoWorld, key:ItemInstance):string[] {
	return world.objects
		.filter((go) => go.getComponent(Lock)?.fits(key) && go.getComponent(Named))
		.map((go) => idOf(go));
}

/** What `examine` tells about an item you carry, in sentences, naming as `nameOf` does. */
function examineItem(world:DemoWorld, item:ItemInstance, nameOf:(id:string)=>string):string {
	const id = itemID(item);
	return [
		item.count > 1 ? `You carry ${item.count} ${nameOf(id)}.` : `You carry ${nameOf(id)}.`,
		item.Key && `It opens ${nameList(locksFor(world, item).map(nameOf), 'nothing')}.`,
		item.Equipable && (item.Equipable.hands === 2 ? 'You can equip it, with both hands.' : 'You can equip it.'),
		item.Container && `It contains ${item.Container.size}: ${nameList(item.Container.contents.map((it) => itemText(itemRow(it, false))), 'nothing')}.`,
		getDef(item.defID).about,
	].filter(Boolean).join(' ');
}

function saleLine(name:string, shop:Merchant):string | false {
	return shop.goods.length > 0 ? `${name} trades in ${nameList(shop.goods)}.` : false;
}

/**
 * What `examine` tells about something in sight, in sentences. The player's E reads the same, with what everyone
 * carries and every open chest holds; a `viewer`'s examine is told that as far as it knows (ArcDirector's
 * `canSeeInventoryOf`). Whoever it names is named as `nameOf` does: a mind's own names.
 */
export function examineWorld(go:GameObject, viewer?:GameObject, nameOf:(id:string)=>string = (id) => id):string {
	const name = nameOf(idOf(go));
	const item = go.getComponent(Item);
	const lines:(string | false | undefined)[] = sensesOf(go).map((s) => s.examine?.(name, nameOf, viewer));
	if (item) {
		lines.push(item.count > 1 ? `${item.count} ${name} lie here.` : `${name} lies here.`, getDef(item.defID).about);
	}
	if (go.getComponent(MarketplaceNPC) || go.getComponent(HumanBody)) {
		const npc = go.getComponent(MarketplaceNPC);
		const shop = go.getComponent(Merchant);
		const mark = go.getComponent(Wanted);
		lines.push(
			npc && `${name} is a ${npc.kind}${npc.wants.length > 0 ? ` who wants ${nameList(npc.wants)}` : ''}.`,
			shop && saleLine(name, shop),
			viewer ? `${name} has ${coinsOf(go)} gold.` : `${name} carries ${nameList(carriedLabels(go), 'nothing')} and ${coinsOf(go)} gold.`,
			mark?.enabled && `${name} is wanted for ${mark.reason || 'theft'}${mark.items.length > 0 ? `: ${nameList(mark.items)}` : ''}.`,
		);
	}
	const text = lines.filter(Boolean).join(' ');
	return text || `${name} is nothing out of the ordinary.`;
}

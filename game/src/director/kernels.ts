import { type GameObject, type XZ } from '@arc-director/kindling';
import {
	dummyEntity,
	RESERVED_TAGS,
	type ExprEntity,
	type ExprVal,
	type MindEvent,
	type Stringifiers,
} from 'arc-director';
import { getOrAdd, sortBy } from 'arc-director/utils';
import { Celebrating, HumanBody, Named, SpeechBubble, Vitals, Wanted, alarmActive, idOf } from '../engine/components';
import type { DemoWorld } from '../engine/demo-world';
import { NPCInput } from '../characters/NPCInput';
import { Pickupable } from '../items/item-components';
import { listCarried } from '../items/inventory';
import { itemID, type ItemInstance } from '../items/instance';
import { coinsOf } from '../items/wallet';
import { CLEAR_RANGE } from './talk-attend';
import { isLiving } from './names';
import { isTaggedCharacter, isTaggedItem, tagsOf } from './perception';
import type { GameHost } from './adapter';
import { Bridge } from '../kit/bridge/bridge';
import { Chest } from '../kit/chests/chest';
import { Door } from '../kit/door/door';

/** Id of the open theft `thief` is wanted for, as watches see it in `events`. */
export function theftID(thief:GameObject):string {
	return `Theft:${idOf(thief)}`;
}

/** The wanted thief a theft id names: the event is wherever the thief is, for as long as the mark is on. */
export function thiefOf(world:DemoWorld, id:string):GameObject | undefined {
	let thief:GameObject | undefined;
	world.forEachComponent(Wanted, (mark, go) => {
		if (mark.enabled && theftID(go) === id) {
			thief = go;
		}
	});
	return thief;
}

const NEAR_RADIUS = CLEAR_RANGE;

/** Numbers to a tenth, so a watch's answer reads `3.2`, not `3.2000000000000006`. */
export const EXPR_STRINGIFIERS:Stringifiers = {
	number: (v) => {
		if (v.kind !== 'number') {
			return '';
		}
		return Number.isInteger(v.value) ? String(v.value) : v.value.toFixed(1);
	},
	bool: (v) => (v.kind === 'bool' ? (v.value ? 'true' : 'false') : ''),
};

export function entityOf(go:GameObject, extraTags?:string[]):ExprEntity {
	const tags = tagsOf(go);
	if (extraTags) {
		for (const tag of extraTags) {
			if (tag && !tags.includes(tag)) {
				tags.push(tag);
			}
		}
	}
	return dummyEntity(idOf(go), { tags });
}

function itemEntity(item:ItemInstance):ExprEntity {
	const id = itemID(item);
	const tags = ['item'];
	if (item.Key) {
		tags.push('key');
	}
	if (/mushroom/i.test(item.name)) {
		tags.push('mushroom');
	}
	return dummyEntity(id, { tags });
}

const LANDMARK_KINDS = ['Tree', 'Waterfall', 'Boulder', 'Pillar'];

/** A landmark also carries its kind as a name-cased tag, so `landmarks.filter("Tree")` matches. */
function landmarkEntity(go:GameObject):ExprEntity {
	const e = entityOf(go);
	e.tags.push(...LANDMARK_KINDS.filter((kind) => e.tags.includes(kind.toLowerCase())));
	return e;
}

/** A landmark: where it stands, and the entity watches are handed for it. */
type Landmark = { go:GameObject; at:XZ; entity:ExprEntity };

/** Game seconds a world's landmarks are kept for while nothing joins or leaves it: scenery changes slowly, and every character's kernels ask. */
const LANDMARK_SECONDS = 0.5;

/** Each world's landmarks, and where they stand, as of the time and the `structure` they were found at. */
const foundLandmarks = new WeakMap<DemoWorld, { time:number; structure:number; landmarks:Landmark[] }>();

/** What counts as a landmark in `world`, and where it stands: no character, nothing to pick up. Found again once an object or a component has come or gone, and every {@link LANDMARK_SECONDS}. */
function landmarksOf(world:DemoWorld):Landmark[] {
	const known = foundLandmarks.get(world);
	if (known && known.structure === world.structure && world.time >= known.time && world.time - known.time < LANDMARK_SECONDS) {
		return known.landmarks;
	}
	const landmarks = world.objects
		.filter((go) => {
			const tags = tagsOf(go);
			return !tags.includes(RESERVED_TAGS.character) && !(tags.includes('item') && go.getComponent(Pickupable))
				&& ['tree', 'waterfall', 'boulder', 'pillar', 'building', 'room', 'bridge'].some((t) => tags.includes(t));
		})
		.map((go) => ({ go, at: { x: go.transform.position.x, z: go.transform.position.z }, entity: landmarkEntity(go) }));
	foundLandmarks.set(world, { time: world.time, structure: world.structure, landmarks });
	return landmarks;
}

/** The landmarks last found near each character, with where it stood and the landmarks there were to choose from: one standing still asks again and again. */
const nearLandmarks = new WeakMap<GameObject, { from:Landmark[]; x:number; z:number; found:Landmark[] }>();

function nearbyLandmarks(world:DemoWorld, character:GameObject, here?:XZ):Landmark[] {
	// Read once: a transform works its world position out on every read.
	const at = character.transform.position;
	const p = here ?? { x: at.x, z: at.z };
	const from = landmarksOf(world);
	const known = nearLandmarks.get(character);
	if (known?.from === from && known.x === p.x && known.z === p.z) {
		return known.found;
	}
	const ranked:{ landmark:Landmark; dist:number }[] = [];
	for (const landmark of from) {
		if (landmark.go === character) {
			continue;
		}
		const dist = Math.hypot(landmark.at.x - p.x, landmark.at.z - p.z);
		if (dist > 28) {
			continue;
		}
		ranked.push({ landmark, dist });
	}
	const found = sortBy(ranked, (r) => r.dist).slice(0, 16).map((r) => r.landmark);
	nearLandmarks.set(character, { from, x: p.x, z: p.z, found });
	return found;
}

/**
 * A world's living characters and its items, in world order, each as the one entity every watcher is handed, and the
 * places watches have asked after by name ({@link placeNamed}).
 */
interface Census {
	characters:{ go:GameObject; entity:ExprEntity }[];
	items:ExprEntity[];
	places:Map<string, GameObject | undefined>;
}

/** Each world's objects that are a body or an item, in world order, as of the `structure` they were picked at: the census is of them alone. */
const pickedOut = new WeakMap<DemoWorld, { structure:number; objects:GameObject[] }>();

function bodiesAndItems(world:DemoWorld):GameObject[] {
	let known = pickedOut.get(world);
	if (known?.structure !== world.structure) {
		known = { structure: world.structure, objects: world.objects.filter((go) => go.getComponent(HumanBody) || isTaggedItem(go)) };
		pickedOut.set(world, known);
	}
	return known.objects;
}

/** Each world's census for the frame it was taken in: every character's kernels ask, every frame. */
const frameCensus = new WeakMap<DemoWorld, { time:number; census:Census }>();

function censusOf(world:DemoWorld):Census {
	const known = frameCensus.get(world);
	if (known?.time === world.time) {
		return known.census;
	}
	const census:Census = { characters: [], items: [], places: new Map() };
	for (const go of bodiesAndItems(world)) {
		if (isTaggedCharacter(go)) {
			census.characters.push({ go, entity: entityOf(go) });
		}
		else if (isTaggedItem(go)) {
			census.items.push(entityOf(go));
		}
	}
	frameCensus.set(world, { time: world.time, census });
	return census;
}

/** The tags of a thing a watch may name though it has no name of its own: what opens, and houses. */
const PLACE_TAGS = ['door', 'bridge', 'chest', 'building'];

/** Whether a watch may name `go` as a place: a named thing that is neither a living character nor an item, or one that opens or is a house. */
function isPlace(go:GameObject):boolean {
	if (go.getComponent(Named) && !isTaggedCharacter(go) && !isTaggedItem(go)) {
		return true;
	}
	const tags = tagsOf(go);
	return PLACE_TAGS.some((tag) => tags.includes(tag));
}

/** The place a watch names `name`: the last object so called that {@link isPlace}. Looked for once a frame for each name asked. */
function placeNamed(world:DemoWorld, census:Census, name:string):GameObject | undefined {
	return getOrAdd(census.places, name, () => world.knownAs(name).filter(isPlace).at(-1));
}

function lookupGo(world:DemoWorld, id:string):GameObject | undefined {
	return world.findNamed(id) ?? world.findByID(id);
}

/** World census for watches. ArcDirector adds geometry from `withWorld` and its own cache / hasHeard / prev. `here` poses `me` without moving the character. */
export function kernelsOf(
	world:DemoWorld,
	character:GameObject,
	here?:XZ,
	extraTags?:(go:GameObject)=>string[],
) {
	// Not from the player's own watches, nor a gamemaster's (its stand-in is in no world): it builds for the player.
	const player = world.player;
	const hidePlayer = !!character.world && !!player && player !== character && !world.npcCanSee(player);
	const me = entityOf(character);
	me.fields = { gold: { kind: 'number', value: coinsOf(character) } };
	const census = censusOf(world);
	const others:ExprEntity[] = [];
	for (const { go, entity } of census.characters) {
		if (go !== character && !world.isBodiless(go) && !(hidePlayer && go === player && !alarmActive(go)) && isLiving(go)) {
			// Its own entity only where this watcher tags it its own way: the rest are handed the census's.
			const extra = extraTags?.(go).filter((tag) => tag && !entity.tags.includes(tag)) ?? [];
			others.push(extra.length > 0 ? { ...entity, tags: [...entity.tags, ...extra] } : entity);
		}
	}
	const items = census.items;
	const bindings:{ [name:string]:ExprVal } = {};
	// Places and landmarks only when a watch reads them: most never do, and a big world has hundreds.
	const lookup = (name:string):ExprVal | undefined => {
		if (name === 'landmarks') {
			return { kind: 'list', value: nearbyLandmarks(world, character, here).map(({ entity }) => ({ kind: 'entity' as const, value: entity })) };
		}
		const place = placeNamed(world, census, name);
		return place && { kind: 'entity', value: entityOf(place) };
	};
	if (player && !hidePlayer) {
		bindings.Player = { kind: 'entity', value: entityOf(player) };
	}
	const events:ExprVal[] = [];
	world.forEachComponent(Wanted, (mark, go) => {
		if (mark.enabled) {
			events.push({ kind: 'entity', value: dummyEntity(theftID(go), { tags: ['theft', 'event'] }) });
		}
	});
	bindings.events = { kind: 'list', value: events };
	return {
		me,
		others,
		items,
		bindings,
		lookup,
		nearRadius: NEAR_RADIUS,
		inventory: (who:ExprEntity) => {
			const go = lookupGo(world, who.id);
			if (!go) {
				return [];
			}
			return listCarried(go).map(itemEntity);
		},
		hp: (who:ExprEntity) => {
			const go = lookupGo(world, who.id);
			const vitals = go?.getComponent(Vitals);
			if (!vitals) {
				return undefined;
			}
			return { hp: vitals.hp, maxHP: vitals.maxHP };
		},
		isOpen: (who:ExprEntity) => {
			const go = lookupGo(world, who.id);
			return (go?.getComponent(Door) ?? go?.getComponent(Bridge) ?? go?.getComponent(Chest))?.open;
		},
		isReady: (who:ExprEntity, verb:string) => lookupGo(world, who.id)?.getComponent(NPCInput)?.isReady(verb),
	};
}

/** `thing` opened: told to whoever makes it out by sight. */
function tellOpened(host:GameHost, thing:string, event:Pick<MindEvent, 'kind' | 'tags' | 'remember'>):void {
	host.arc?.pushEvent({ ...event, text: (name) => `${name(thing)} opened`, who: [thing], major: false });
}

export function scanWorld(host:GameHost):void {
	host.world.forEachComponent(Door, (door, go) => {
		const name = idOf(go);
		const was = host.doorOpen.get(name);
		if (was === undefined) {
			host.doorOpen.set(name, door.open);
			return;
		}
		if (door.open && !was) {
			tellOpened(host, name, { kind: 'DoorOpened', tags: ['door'] });
		}
		host.doorOpen.set(name, door.open);
	});
	host.world.forEachComponent(Chest, (chest, go) => {
		const name = idOf(go);
		const was = host.chestOpen.get(name);
		if (was === undefined) {
			host.chestOpen.set(name, chest.open);
			return;
		}
		if (chest.open && !was) {
			tellOpened(host, name, { kind: 'ChestOpened', tags: ['chest'], remember: true });
		}
		host.chestOpen.set(name, chest.open);
	});
	host.world.forEachComponent(SpeechBubble, (bubble, go) => {
		if (go.getComponent(Celebrating)) {
			return;
		}
		if (bubble.text && host.world.time >= bubble.until) {
			bubble.text = '';
		}
	});
}

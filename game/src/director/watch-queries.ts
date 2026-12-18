import { type GameObject } from '@arc-director/kindling';
import {
	dummyEntity,
	RESERVED_TAGS,
	type ExprEntity,
	type ExprVal,
	type MindEvent,
} from 'arc-director';
import { sortBy } from 'arc-director/utils';
import { Celebrating, HumanBody, SpeechBubble, alarmActive, idOf } from '../engine/components';
import type { DemoWorld } from '../engine/demo-world';
import { Pickupable } from '../items/item-components';
import { CLEAR_RANGE } from './talk-attend';
import { isLiving } from './names';
import { isTaggedCharacter, isTaggedItem, tagsOf } from './perception';
import type { GameHost } from './adapter';
import { Chest } from '../kit/chests/chest';
import { Door } from '../kit/door/door';

/** How near counts as near in watches (`nearby(me)`): as far as a word is heard clearly. */
export const NEAR_RADIUS = CLEAR_RANGE;

const LANDMARK_KINDS = ['Tree', 'Waterfall', 'Boulder', 'Pillar'];

/** A landmark also carries its kind as a name-cased tag, so `landmarks.filter("Tree")` matches. */
function landmarkEntity(go:GameObject):ExprEntity {
	const tags = tagsOf(go);
	return dummyEntity(idOf(go), { tags: [...tags, ...LANDMARK_KINDS.filter((kind) => tags.includes(kind.toLowerCase()))] });
}

/** A landmark: where it stands, and the entity watches are handed for it. */
interface Landmark {
	go:GameObject;
	x:number;
	z:number;
	entity:ExprEntity;
}

/** Game seconds a world's landmarks are kept for while nothing joins or leaves it: scenery changes slowly, and every character's watches ask. */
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
		.map((go) => ({ go, x: go.transform.position.x, z: go.transform.position.z, entity: landmarkEntity(go) }));
	foundLandmarks.set(world, { time: world.time, structure: world.structure, landmarks });
	return landmarks;
}

/** The landmarks last found near each character, with where it stood and the landmarks there were to choose from: one standing still asks again and again. */
const nearLandmarks = new WeakMap<GameObject, { from:Landmark[]; x:number; z:number; found:Landmark[] }>();

/** The landmarks within 28 m of `character`, nearest first, at most 16. */
function nearbyLandmarks(world:DemoWorld, character:GameObject):Landmark[] {
	// Read once: a transform works its world position out on every read.
	const { x, z } = character.transform.position;
	const from = landmarksOf(world);
	const known = nearLandmarks.get(character);
	if (known?.from === from && known.x === x && known.z === z) {
		return known.found;
	}
	const ranked:{ landmark:Landmark; dist:number }[] = [];
	for (const landmark of from) {
		const dist = Math.hypot(landmark.x - x, landmark.z - z);
		if (landmark.go !== character && dist <= 28) {
			ranked.push({ landmark, dist });
		}
	}
	const found = sortBy(ranked, (r) => r.dist).slice(0, 16).map((r) => r.landmark);
	nearLandmarks.set(character, { from, x, z, found });
	return found;
}

/** Each world's objects that are a body or an item, in world order, as of the `structure` they were picked at. */
const pickedOut = new WeakMap<DemoWorld, { structure:number; objects:GameObject[] }>();

function bodiesAndItems(world:DemoWorld):GameObject[] {
	let known = pickedOut.get(world);
	if (known?.structure !== world.structure) {
		known = { structure: world.structure, objects: world.objects.filter((go) => go.getComponent(HumanBody) || isTaggedItem(go)) };
		pickedOut.set(world, known);
	}
	return known.objects;
}

/**
 * What watches list (`HostWorld.getThings`): the living characters, in world order, then the items. A body that is no
 * one's (a camera's) is left out, and so is a player no character may notice, until an alarm is raised.
 */
export function watchedThings(world:DemoWorld):string[] {
	const player = world.player;
	const hidden = player && !world.npcCanSee(player) && !alarmActive(player) ? player : undefined;
	const objects = bodiesAndItems(world);
	const characters = objects.filter((go) => isTaggedCharacter(go) && go !== hidden && !world.isBodiless(go) && isLiving(go));
	const items = objects.filter((go) => !isTaggedCharacter(go) && isTaggedItem(go));
	return [...characters, ...items].map(idOf);
}

/** The game's own word in watches (`HostWorld.getNamed`): `landmarks`, those near `viewer`. None for any other word. */
export function watchWord(world:DemoWorld, name:string, viewer?:GameObject):ExprVal | undefined {
	return name === 'landmarks' && viewer ? { kind: 'list', value: nearbyLandmarks(world, viewer).map(({ entity }) => ({ kind: 'entity', value: entity })) } : undefined;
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

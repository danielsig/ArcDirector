import { type GameObject } from '@arc-director/kindling';
import {
	BODY_SLOTS,
	HumanBody,
	type BodySlot,
} from '../engine/components';
import type { DemoWorld } from '../engine/demo-world';
import { spawnWorldItem } from '../world/spawn-item';
import { isItemFill, isOccupied, removeFromBags, slotItem, tryInsert } from './inventory';
import { isBackpack, type ItemInstance } from './instance';

const HELD_SLOTS:BodySlot[] = ['hands.left.held', 'hands.right.held'];

function displace(character:GameObject, item:ItemInstance, world:DemoWorld):void {
	if (tryInsert(character, item)) {
		return;
	}
	const p = character.transform.position;
	spawnWorldItem(world, item, p.x, p.y, p.z);
}

function clearSlot(human:HumanBody, slot:BodySlot):ItemInstance | null {
	const fill = human.slots[slot];
	if (isOccupied(fill)) {
		human.slots[slot] = null;
		return null;
	}
	if (isItemFill(fill)) {
		human.slots[slot] = null;
		for (const s of BODY_SLOTS) {
			const other = human.slots[s];
			if (isOccupied(other) && other.occupiedBy === slot) {
				human.slots[s] = null;
			}
		}
		return fill;
	}
	return null;
}

function legalSlots(item:ItemInstance):BodySlot[] {
	const names = item.Equipable?.slots ?? [];
	return names.filter((s):s is BodySlot => (BODY_SLOTS as readonly string[]).includes(s));
}

export function unequipSlot(character:GameObject, slot:BodySlot, world:DemoWorld):void {
	const human = character.getComponent(HumanBody);
	if (!human) {
		return;
	}
	const item = clearSlot(human, slot);
	if (item) {
		displace(character, item, world);
	}
}

export function equipItem(
	character:GameObject,
	item:ItemInstance,
	world:DemoWorld,
	named?:BodySlot,
):string | null {
	const human = character.getComponent(HumanBody);
	if (!human || !item.Equipable) {
		return 'cannot equip that';
	}
	if (isBackpack(item) && named && named !== 'back') {
		return 'backpacks go on your back';
	}
	const slots = named ? [named] : legalSlots(item);
	const hands = item.Equipable.hands;
	let dest:BodySlot | undefined;
	if (!named && item.Weapon && slots.includes('hands.right.held')) {
		dest = 'hands.right.held';
	}
	else {
		for (const slot of slots) {
			if (!human.slots[slot]) {
				dest = slot;
				break;
			}
		}
	}
	if (!dest) {
		dest = slots[0];
	}
	if (!dest || !(BODY_SLOTS as readonly string[]).includes(dest)) {
		return 'no slot for that';
	}
	const prev = clearSlot(human, dest);
	if (prev) {
		displace(character, prev, world);
	}
	human.slots[dest] = item;
	if (hands === 2) {
		const other = dest === 'hands.left.held' ? 'hands.right.held' : 'hands.left.held';
		const extra = clearSlot(human, other);
		if (extra) {
			displace(character, extra, world);
		}
		human.slots[other] = { occupiedBy: dest };
	}
	return null;
}

/**
 * The slot `item` goes to on `character` with nothing taken off to make room, as {@link equipItem} would choose it: a
 * weapon's right hand first. None where it is no equipment, or each slot it could take is full (a free hand each, for
 * one held in both).
 */
export function freeSlotFor(character:GameObject, item:ItemInstance):BodySlot | undefined {
	const human = character.getComponent(HumanBody);
	if (!human || !item.Equipable) {
		return undefined;
	}
	const isFree = (slot:BodySlot):boolean => !human.slots[slot];
	const slots = legalSlots(item);
	if (item.Equipable.hands === 2) {
		return HELD_SLOTS.every(isFree) ? slots.find((slot) => HELD_SLOTS.includes(slot)) : undefined;
	}
	return item.Weapon && slots.includes('hands.right.held') && isFree('hands.right.held') ? 'hands.right.held' : slots.find(isFree);
}

/** Takes `item` off whatever of `character`'s body holds it, into nothing: what a made thing taken back leaves. */
export function takeOff(character:GameObject, item:ItemInstance):void {
	const human = character.getComponent(HumanBody);
	for (const slot of human ? BODY_SLOTS : []) {
		if (slotItem(human!, slot) === item) {
			clearSlot(human!, slot);
		}
	}
}

export function itemInHeldSlot(character:GameObject, item:ItemInstance):boolean {
	const human = character.getComponent(HumanBody);
	if (!human) {
		return false;
	}
	return slotItem(human, 'hands.left.held') === item
		|| slotItem(human, 'hands.right.held') === item;
}

/** The hand `item` belongs in: a weapon's right where it may go there, else the first hand its slots list (a torch's or shield's left). */
function naturalHand(item:ItemInstance):BodySlot | undefined {
	const slots = legalSlots(item);
	return item.Weapon && slots.includes('hands.right.held') ? 'hands.right.held' : slots.find((slot) => HELD_SLOTS.includes(slot));
}

/**
 * Puts `item` back from hand, or takes it from the bags into the hand it belongs in, putting away what that hand held.
 * So toggling an item twice always leaves that hand empty. Says what happened.
 */
export function toggleHeld(character:GameObject, item:ItemInstance, world:DemoWorld):string {
	const human = character.getComponent(HumanBody);
	const held = HELD_SLOTS.find((slot) => human && slotItem(human, slot) === item);
	if (held) {
		unequipSlot(character, held, world);
		return `put away ${item.name}`;
	}
	// Out of the bags first: what it replaces may need the room.
	removeFromBags(character, item);
	const err = equipItem(character, item, world, naturalHand(item));
	if (err) {
		displace(character, item, world);
	}
	return err ?? `equipped ${item.name}`;
}

/** Puts away whatever `character` holds, in either hand. Says what happened. */
export function putAwayHeld(character:GameObject, world:DemoWorld):string {
	const human = character.getComponent(HumanBody);
	const held = HELD_SLOTS.filter((slot) => human && slotItem(human, slot));
	if (held.length === 0) {
		return 'empty hands';
	}
	for (const slot of held) {
		unequipSlot(character, slot, world);
	}
	return 'put everything away';
}

export function swapHeldHands(character:GameObject):string {
	const human = character.getComponent(HumanBody);
	if (!human) {
		return 'no hands';
	}
	const left = human.slots['hands.left.held'];
	const right = human.slots['hands.right.held'];
	if (isOccupied(left) || isOccupied(right)) {
		return 'both hands are busy';
	}
	if (!left && !right) {
		return 'empty hands';
	}
	human.slots['hands.left.held'] = right;
	human.slots['hands.right.held'] = left;
	return 'swapped hands';
}

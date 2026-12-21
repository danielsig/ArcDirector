import { type GameObject } from '@arc-director/kindling';
import { sumBy } from 'arc-director/utils';
import { showNamingText, TransferKind, type Deal, type ItemOutcome, type ItemState, type NamingText, type Outcome, type Transfer, wordKey } from 'arc-director';
import { Companion, HumanBody, Appearance, Lock, MarketplaceNPC, Named, Wallet, idOf } from '../engine/components';
import { Container, Item, Pickupable } from '../items/item-components';
import {
	carryBags,
	findCarried,
	hasRoom,
	itemMatchesName,
	listCarried,
	takeSome,
	tryInsert,
} from '../items/inventory';
import { ITEM_DEFS, type ItemDef } from '../items/defs';
import { cloneItem, instantiateDef, isBackpack, itemID, type ItemInstance } from '../items/instance';
import { coinsOf, noteWant, transferCoins } from '../items/wallet';
import { dropItem, pickup } from '../items/pickup';
import { showPotion } from '../items/potion';
import { cueAt } from '../audio/cue';
import { isFood, useItem } from '../items/use';
import { captureItem } from '../world/spawn-item';
import type { GameHost } from './adapter';
import { findObject } from './names';
import { Bridge, BridgeLever } from '../kit/bridge/bridge';
import { Chest, chestHolding, takeFromChest } from '../kit/chests/chest';
import { Door } from '../kit/door/door';
import { Interior } from '../kit/houses/interior';
import type { DemoWorld } from '../engine/demo-world';

/** The want is met, and the tag that would send them back for the same good comes off. */
function dropBoughtTag(host:GameHost, buyer:GameObject, label:string):void {
	noteWant(buyer, label);
	const mind = host.arc?.character(idOf(buyer));
	if (!mind) {
		return;
	}
	const key = wordKey(label);
	const stillLooking = (buyer.getComponent(MarketplaceNPC)?.wants.length ?? 0) > 0;
	mind.tags = mind.tags.filter((tag) => wordKey(tag) !== key && (stillLooking || tag !== 'wanting'));
}

/** The game's item rules: what may change hands, how, and what everyone hears about it. NPCs reach them through `withWorld`, the player through slash commands. */

export function findItem(character:GameObject, name:string):ItemInstance | null {
	return findCarried(character, (it) => itemMatchesName(it, name));
}

/**
 * The item `move` moves out of `from`: the one its `itemID` names, else any of its `thing`; `from` itself where it
 * lies about and is that item (a copy used up where it lies).
 */
function stockOf(from:GameObject, move:Transfer<GameObject>):ItemInstance | null {
	if (lyingItem(from)) {
		const lying = captureItem(from);
		return (move.itemID ? move.itemID === from.id || move.itemID === idOf(from) : itemMatchesName(lying, move.thing)) ? lying : null;
	}
	return move.itemID ? findCarried(from, (it) => it.id === move.itemID) : findItem(from, move.thing);
}

/**
 * The stacks `move` moves out of `from`: the one its `itemID` names, or `from` itself where it lies about, else
 * every stack of its `thing` that `from` carries or holds, taken in their order.
 */
function stocksOf(from:GameObject, move:Transfer<GameObject>):ItemInstance[] {
	if (move.itemID || lyingItem(from)) {
		const stock = stockOf(from, move);
		return stock ? [stock] : [];
	}
	return carriedOf(from, move.thing);
}

/** Every stack of `name` that `holder` carries or holds. */
function carriedOf(holder:GameObject, name:string):ItemInstance[] {
	return listCarried(holder).filter((it) => itemMatchesName(it, name));
}

/** Takes `count` off `stacks`, which `holder` carries, in their order, as far as they go: what was taken, a stack each. */
function takeOff(holder:GameObject, stacks:readonly ItemInstance[], count:number):ItemInstance[] {
	const taken:ItemInstance[] = [];
	for (let i = 0, left = count; i < stacks.length && left > 0; i++) {
		const some = takeSome(holder, stacks[i], Math.min(left, stacks[i].count));
		left -= some.count;
		taken.push(some);
	}
	return taken;
}

/** Puts each of `items` in `holder`'s bags, or at its feet where they have no room. */
function putIn(holder:GameObject, items:readonly ItemInstance[]):void {
	for (const item of items) {
		if (!tryInsert(holder, item)) {
			dropItem(holder, item);
		}
	}
}

/** The item `go` is, lying about where anyone may pick it up; none once it is taken. */
function lyingItem(go:GameObject):Item | undefined {
	return go.getComponent(Pickupable) ? go.getComponent(Item) : undefined;
}

/**
 * Gives the item `itemID` that `holder` carries, holds (a chest) or is (where it lies) the values `to`: one taken off
 * its stack first, as a copy of its own beside it (`setItemState`). One lying about shows it (`showPotion`).
 */
export function setItemState(holder:GameObject, itemID:string, to:ItemState):ItemOutcome {
	const state = Object.keys(to).length > 0 ? to : undefined;
	const lying = holder.getComponent(Item);
	// Sight names a lying item by its `Named` id, which is not its object's.
	if (lying && (holder.id === itemID || idOf(holder) === itemID)) {
		if (lying.count > 1) {
			return { ok: false, reason: (name) => `pick up ${name(idOf(holder))} first` };
		}
		lying.state = state;
		showPotion(holder);
		return { ok: true, itemID };
	}
	const bag = [...carryBags(holder), ...holder.getComponent(Chest) ? [holder.getComponent(Container)!] : []].find((one) => one.contents.some((it) => it.id === itemID));
	const item = bag?.contents.find((it) => it.id === itemID) ?? findCarried(holder, (it) => it.id === itemID);
	if (!item) {
		return { ok: false, reason: (name) => `${name(idOf(holder))} has no such item` };
	}
	if (item.count <= 1) {
		item.state = state;
		return { ok: true, itemID };
	}
	const one = { ...cloneItem(item, 1), state };
	item.count -= 1;
	if (bag && bag.contents.length < bag.size) {
		bag.contents.splice(bag.contents.indexOf(item) + 1, 0, one);
	}
	else if (!tryInsert(holder, one)) {
		dropItem(holder, one);
	}
	return { ok: true, itemID: one.id };
}

/** `character` uses a carried item, on `target` if given. ArcDirector already brought it in reach. */
export function useOn(host:GameHost, character:GameObject, itemName:string, targetID?:string):Outcome {
	const item = findItem(character, itemName);
	if (!item) {
		return { ok: false, reason: `not carrying ${itemName}` };
	}
	const named = targetID ? findObject(host.world, targetID) : undefined;
	// Carried things are not in the world; no item here works on another.
	if (targetID && !named) {
		return { ok: false, reason: 'nothing happens' };
	}
	// Used on oneself is simply used.
	const target = named === character ? undefined : named;
	const result = useItem(character, item, target ?? null);
	const targetName = target ? idOf(target) : undefined;
	if (result.ok && (result.reason === 'unlocked' || result.reason === 'opened') && target?.getComponent(Door) && targetName) {
		host.doorOpen.set(targetName, true);
	}
	if (result.ok && isFood(item) && !target) {
		dropBoughtTag(host, character, itemID(item));
	}
	if (result.ok) {
		// Everyone learns what changed, as with a give or a pick-up: "BridgeKeeper used BridgeCrank on BridgeLever: raised Bridge".
		const label = itemID(item);
		host.arc?.pushEvent({
			kind: 'Used',
			text: (name) => `${name(idOf(character))} used ${name(label)}${targetName ? ` on ${name(targetName)}` : ''}: ${showNamingText(result.reason, name)}`,
			tags: ['use', label, ...(targetName ? [targetName] : [])],
			major: false,
		});
	}
	return { ok: result.ok, reason: result.reason };
}

function playHandoff(from:GameObject, to:GameObject):void {
	const t = from.world!.time;
	from.getComponent(Appearance)?.playClip('give', t, to);
	to.getComponent(Appearance)?.playClip('take', t, from);
	cueAt(from.world, 'give', from);
}

/** A thief just takes it; anything else is handed over. */
function handOver(verb:string, from:GameObject, to:GameObject):void {
	if (verb === 'steal') {
		to.getComponent(Appearance)?.playClip('take', to.world!.time);
	}
	else {
		playHandoff(from, to);
	}
}

const isGold = (name:string):boolean => wordKey(name) === 'gold';

/** The kind of item `thing` names (`BrassKey`, `Brass key`, `brass_key`), or none. */
function defNamed(thing:string):ItemDef | undefined {
	const want = wordKey(thing);
	return Object.values(ITEM_DEFS).find((def) => wordKey(def.id) === want || wordKey(def.name) === want);
}

/** The house or room `thing` names that someone owns: it changes hands by its owner changing (`getOwner`), not by hand. */
export function ownedPlace(world:DemoWorld, thing:string):Interior | undefined {
	const place = findObject(world, thing)?.getComponent(Interior);
	return place?.owner ? place : undefined;
}

/** Whether `to` keeps what it has no room for at its feet: the player, and whoever a companion follows, never refuse a gift. */
function keepsAtFeet(from:GameObject, to:GameObject):boolean {
	return to === to.world?.player || idOf(to) === from.getComponent(Companion)?.targetID;
}

/** How many stacks a thing holds once it is stocked with what its controls use up. */
const STOCK_SIZE = 8;

/** Whether `thing`'s controls use up `item` (a cage its pigeons), so it takes the item in and holds it as a chest does. */
export function isStockFor(host:GameHost, thing:GameObject, item:ItemInstance):boolean {
	return (host.arc?.getControls()?.getUsedItems(thing) ?? []).some((used) => itemMatchesName(item, used));
}

/** What `thing` holds its stock in: a bag made for it where it has none yet. */
export function stockBag(thing:GameObject):Container {
	return thing.getComponent(Container) ?? thing.addComponent(Container, { size: STOCK_SIZE });
}

/**
 * Why `move` cannot happen, or nothing: the game's item rules, for ArcDirector's verbs (`validateTransfer`). `deal` is
 * what else changes hands with it: an item leaving `to` in the same trade frees a slot. `stocks` says whether a thing
 * takes an item in for its controls to use up (a cage its pigeons): put in, it holds them as a chest does.
 */
export function transferRefusal(move:Transfer<GameObject>, deal?:Deal<GameObject>, stocks:(thing:GameObject, item:ItemInstance)=>boolean = () => false):NamingText | undefined {
	const { verb, thing, kind, to } = move;
	// From nothing it is made (a quest's escrowed reward paid out): gold, or any item the game knows.
	if (kind === TransferKind.Make) {
		return isGold(thing) || defNamed(thing) ? undefined : (name) => `there is no such thing as ${name(thing)}`;
	}
	const from = move.from!;
	if (verb === 'pick_up') {
		return takeRefusal(to!, move.itemID ?? thing, from);
	}
	if (verb === 'steal' && to?.getComponent(MarketplaceNPC)?.kind === 'guard') {
		return 'the watch does not steal';
	}
	// An owned place changes hands only as its owner gives or trades it, to someone.
	const place = from.world && ownedPlace(from.world, thing);
	if (place) {
		return place.owner !== idOf(from) ? (name) => `${name(thing)} is not ${name(idOf(from))}'s`
			: (verb === 'give' || verb === 'trade') && to?.getComponent(HumanBody) ? undefined : (name) => `${name(thing)} can only be given or traded to someone`;
	}
	if (verb === 'drop') {
		// Coins have no body to put down or put away; only a hand takes them.
		if (isGold(thing) && !findItem(from, thing)) {
			return 'gold stays in your purse; give or offer it';
		}
		const item = to && !to.getComponent(Chest) ? stockOf(from, move) : undefined;
		const shut = to && (to.getComponent(Chest) ? chestRefusal(to) : item && stocks(to, item) ? undefined : (name:(id:string)=>string) => `${name(idOf(to))} cannot hold things`);
		if (shut) {
			return shut;
		}
	}
	const count = countOf(move);
	if (isGold(thing) && !findItem(from, thing)) {
		const have = coinsOf(from);
		return have < count ? (name) => `${name(idOf(from))} has only ${have} gold` : undefined;
	}
	const held = stocksOf(from, move);
	const [stock, has] = [held[0], sumBy(held, (it) => it.count)];
	if (!stock || has < count) {
		return stock ? (name) => `${name(idOf(from))} has only ${has} ${name(thing)}` : (name) => `${name(idOf(from))} has no ${name(thing)}`;
	}
	const unwanted = verb === 'drop' ? to?.getComponent(Chest)?.refuses(stock) : undefined;
	if (unwanted) {
		return unwanted;
	}
	// Into nothing it is deleted, and made again from its kind: what a container holds would be lost with it.
	if (kind === TransferKind.Destroy && stock.Container?.contents.length) {
		return (name) => `${name(thing)} holds things: empty it first`;
	}
	// A whole stack leaving `to` in the same trade frees its slot first; a thing stocked for the first time has all its room.
	const room = !to || hasRoom(to, stock, count) || (verb === 'drop' && carryBags(to).length === 0) || keepsAtFeet(from, to) || !!deal?.leaving(to).some((m) => !isGold(m.thing));
	return room ? undefined : (name) => `${name(idOf(to))} has no room`;
}

/** Why nothing goes into or out of `chest` now, or nothing. */
function chestRefusal(chest:GameObject):NamingText | undefined {
	if (chest.getComponent(Lock)?.locked) {
		return (name) => `${name(idOf(chest))} is locked — unlock it first`;
	}
	return chest.getComponent(Chest)?.open === false ? (name) => `${name(idOf(chest))} is closed` : undefined;
}

/** Why `character` cannot take `thing` from `from` (the loot itself on the ground, or the chest it is in), or nothing. */
function takeRefusal(character:GameObject, thing:string, from:GameObject):NamingText | undefined {
	const fromID = idOf(from);
	if (from.getComponent(Chest)) {
		const held = chestHolding(from, thing);
		if (!held) {
			return (name) => `${name(fromID)} has no ${name(thing)}`;
		}
		// Shut is no bar: the lid is lifted to take it. Locked is.
		if (from.getComponent(Lock)?.locked) {
			return chestRefusal(from);
		}
		return hasRoom(character, held.item, held.item.count) ? undefined : 'no room';
	}
	if (isStocked(from)) {
		const item = findCarried(from, (it) => itemMatchesName(it, thing));
		return !item ? (name) => `${name(fromID)} has no ${name(thing)}` : hasRoom(character, item, 1) ? undefined : 'no room';
	}
	if (from.getComponent(Pickupable)) {
		const inst = captureItem(from);
		if (fromID !== thing && !itemMatchesName(inst, thing)) {
			return (name) => `${name(fromID)} is not ${name(thing)}`;
		}
		if (isBackpack(inst)) {
			return character.getComponent(HumanBody) ? undefined : 'cannot equip that';
		}
		return hasRoom(character, inst, inst.count) ? undefined : 'no room';
	}
	if (from.getComponent(BridgeLever)) {
		return (name) => `${name(thing)} is a sluice, not loot. Use ${name('BridgeCrank')} on ${name(idOf(from))}`;
	}
	if (from.getComponent(HumanBody)) {
		// A fallen body (the library refuses the living ones): what it carries stays its own, and saying so beats "no such item".
		return findCarried(from, (it) => itemMatchesName(it, thing))
			? (name) => `${name(fromID)} carries ${name(thing)}. You cannot take it; ${name(fromID)} must give it to you`
			: (name) => `cannot pick up ${name(fromID)}`;
	}
	return (name) => `${name(fromID)} is ${from.getComponent(Door) ? 'a door' : from.getComponent(Bridge) ? 'a bridge' : 'not loot'}`;
}

/** Whether `go` is a thing stocked for its controls (a cage's pigeons): not a chest, a body or an item lying about, holding items anyone takes out. */
function isStocked(go:GameObject):boolean {
	return !go.getComponent(Chest) && !go.getComponent(HumanBody) && !lyingItem(go) && carryBags(go).length > 0;
}

/** `count` of `thing` made for `to`, from its kind (a quest's escrowed reward paid out); how to take it back. */
function make(to:GameObject, thing:string, count:number, state?:ItemState):()=>void {
	if (isGold(thing)) {
		const wallet = to.getOrAddComponent(Wallet);
		wallet.coins += count;
		return () => void (wallet.coins -= count);
	}
	const def = defNamed(thing)!;
	for (let i = 0; i < count; i++) {
		const item = { ...instantiateDef(def), ...state ? { state } : {} };
		if (!tryInsert(to, item)) {
			dropItem(to, item);
		}
	}
	return () => void takeOff(to, carriedOf(to, thing), count);
}

/** What `move` takes from `from`, deleted (a quest's escrowed reward set aside, a copy used up); how to give it back. */
function unmake(from:GameObject, move:Transfer<GameObject>):()=>void {
	const [thing, count, stocks] = [move.thing, countOf(move), stocksOf(from, move)];
	if (isGold(thing) && stocks.length === 0) {
		const wallet = from.getOrAddComponent(Wallet);
		wallet.coins -= count;
		return () => void (wallet.coins += count);
	}
	const lying = lyingItem(from);
	if (lying && count < lying.count) {
		lying.count -= count;
		return () => void (lying.count += count);
	}
	if (lying) {
		const world = from.world!;
		world.remove(from);
		return () => world.add(from);
	}
	const gone = takeOff(from, stocks, count);
	return () => putIn(from, gone);
}

/**
 * Makes `move`, which `transferRefusal` allowed: with its animation and what everyone hears of it. Returns how to
 * take it back. A pick-up or a drop is alone in its deal, so nothing after it can fail and its undo never runs.
 */
export function doTransfer(host:GameHost, move:Transfer<GameObject>):()=>void {
	const { verb, thing, kind, to } = move;
	if (kind === TransferKind.Make) {
		return make(to!, thing, countOf(move), move.state);
	}
	const from = move.from!;
	if (kind === TransferKind.Destroy) {
		return unmake(from, move);
	}
	// Out of a stocked thing it is taken as any hand-over is, so many at a time.
	if (verb === 'pick_up' && !isStocked(from)) {
		takeLoot(host, to!, thing, from, move.itemID);
		return () => undefined;
	}
	const place = ownedPlace(host.world, thing);
	if (place) {
		const was = place.owner;
		place.owner = idOf(to!);
		return () => void (place.owner = was);
	}
	if (!to) {
		// Without a quantity, the whole stack it names.
		const stocks = stocksOf(from, move);
		takeOff(from, stocks, move.quantity === undefined ? stocks[0].count : countOf(move)).forEach((item) => dropItem(from, item));
		return () => undefined;
	}
	const count = countOf(move);
	if (isGold(thing) && !findItem(from, thing)) {
		transferCoins(from, to, count);
		handOver(verb, from, to);
		return () => void transferCoins(to, from, count);
	}
	const gifts = takeOff(from, stocksOf(from, move), count);
	// A thing stocked for its controls (`transferRefusal`'s `stocks`) holds what is put in it from then on.
	if (verb === 'drop' && carryBags(to).length === 0) {
		stockBag(to);
	}
	putIn(to, gifts);
	handOver(verb, from, to);
	// Put in a chest, it is stored, not bought.
	// Food is wanted until it is eaten (`useOn`).
	if (verb !== 'drop' && verb !== 'pick_up' && !isFood(gifts[0])) {
		dropBoughtTag(host, to, thing);
	}
	return () => putIn(from, takeOff(to, carriedOf(to, thing), count));
}

/**
 * `character` takes `name` (the one `itemID` names, where given) from `from` (the loot itself on the ground, or the chest
 * it is in), and everyone hears of it. ArcDirector already brought it in reach.
 */
function takeLoot(host:GameHost, character:GameObject, name:string, from:GameObject, itemID?:string):void {
	const held = chestHolding(from, itemID ?? name);
	const reason = held ? showNamingText(takeFromChest(character, held)) : pickup(character, from);
	if (!/^(picked up|equipped|took) /.test(reason)) {
		throw new Error(`taking ${name} failed after its rules allowed it: ${reason}`);
	}
	character.getComponent(Appearance)?.playClip('take', host.world.time, from);
	host.arc?.pushEvent({ kind: 'PickedUp', text: (who) => `${who(idOf(character))} picked up ${name}`, tags: ['item', name], major: false });
	host.hooks.afterPickUp?.(host, character, name);
}

function countOf(move:Transfer<GameObject>):number {
	return Math.max(1, Math.floor(move.quantity ?? 1) || 1);
}

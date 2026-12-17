import { distanceXZ, type GameObject } from '@arc-director/kindling';
import { goTo, goToPoint, isByCharacter, Character, DEFAULT_VERB_INSTRUCTIONS, STOCK_HOLDER_VERBS, STOCK_VERBS, type ArcDirector, type ArcResult, type Kit, type RPGHost, type RunnerCall, type VerbGate, type Verbs, wordKey } from 'arc-director';
import { uniq } from 'arc-director/utils';
import { BODY_SLOTS, Appearance, MarketplaceGate, MarketplaceNPC, Wanted, Celebrating, type BodySlot, idOf } from '../engine/components';
import { removeFromBags } from '../items/inventory';
import { equipItem, unequipSlot } from '../items/equip';
import { USE_RANGE } from '../items/pickup';
import { approachSpot, overWater, Seated } from '../characters/Seated';
import type { GameHost } from './adapter';
import { readPage, useItem } from '../items/use';
import { findItem } from './items';
import { findObject } from './names';
import { ATTACKS, fightRole, isRival } from './fight';
import { emoteRefusal } from './emote-host';
import { STALL_LEASH } from '../world/constants';
import type { CharacterCtx } from './game-types';
import { Door, interactDoor } from '../kit/door/door';
import { Furniture } from '../kit/furniture/furniture';
import { hold } from '../kit/furniture/holders';
import { findChestHolding, takeFromChest } from '../kit/chests/chest';

type Call = RunnerCall<CharacterCtx, Character<CharacterCtx>>;

/** Every verb this game's NPCs may use, before a scene adds its own. */
export const GAME_VERBS = [...STOCK_VERBS, 'equip', 'unequip', 'emote'];

/** What the player may do in every scene where it is registered. */
const PLAYER_VERBS = [...GAME_VERBS, ...STOCK_HOLDER_VERBS, 'offer', 'sit', 'sleep', 'close', 'read', 'fish', 'take_quest', 'make'];

/** The player's verbs: `PLAYER_VERBS`, and whatever its scene gives the rest. */
export function playerKit(director:ArcDirector<CharacterCtx, GameObject>):Kit {
	const kit = director.defaultKit;
	const own = typeof kit === 'object' ? kit.verbs : [];
	return { verbs: uniq([...own, ...PLAYER_VERBS.filter((verb) => director.verbs.has(verb))]) };
}

/** Verb doctrine for scenes with buildings: going to a door stops outside it. */
export const BUILDING_VERB_INSTRUCTIONS = `${DEFAULT_VERB_INSTRUCTIONS} go_to a doorway is still outside; inside is the building.`;

function asSlot(raw:string):BodySlot | undefined {
	return (BODY_SLOTS as readonly string[]).includes(raw) ? raw as BodySlot : undefined;
}

/** What a fighter does to fight: once the scene is won, none of it. Walking and talking go on. */
const FIGHTING = new Set(['attack', 'block', 'protect', ...Object.keys(ATTACKS)]);

/** Steps this character may not take right now: a fight after its party won, any while it celebrates, or walking into a foe. */
export function verbGate(host:GameHost):VerbGate<CharacterCtx> {
	return ({ verb, ctx, args }) => {
		if (host.sceneState().bargainDone && FIGHTING.has(verb) && fightRole(host, ctx.character)) {
			return { status: 'stopped', verb, reason: 'won' };
		}
		const hop = ctx.character.getComponent(Celebrating);
		if (hop?.enabled && ctx.world.time < hop.until) {
			return { status: 'stopped', verb, reason: 'celebrating' };
		}
		const cannot = verb === 'emote' ? emoteRefusal(host, ctx.character, args) : undefined;
		if (cannot !== undefined) {
			return { status: 'failed', verb, reason: cannot };
		}
		const foe = verb === 'go_to' && typeof args.target === 'string' ? findObject(ctx.world, args.target) : undefined;
		if (foe && isRival(host, ctx.character, foe)) {
			return { status: 'failed', verb, reason: (name) => `${name(idOf(foe))} is an enemy; go_to does not attack` };
		}
		const stall = stallBound(ctx, verb, args);
		if (stall) {
			return stall;
		}
		if (verb === 'go_to' && ctx.character.getComponent(MarketplaceNPC)?.kind === 'guard') {
			const raw = args.target;
			const dest = typeof raw === 'string' && raw ? findObject(ctx.world, raw) : undefined;
			if (dest?.getComponent(MarketplaceGate)) {
				return { status: 'failed', verb, reason: (name) => `stand beside ${name(idOf(dest))}` };
			}
		}
		return undefined;
	};
}

/** A vendor stays at the stall they spawned on. */
function stallBound(ctx:CharacterCtx, verb:string, args:{ [key:string]:unknown }):ArcResult | undefined {
	const npc = ctx.character.getComponent(MarketplaceNPC);
	if (npc?.kind !== 'vendor' || !npc.post) {
		return undefined;
	}
	const roaming = verb === 'follow' || verb === 'wander' || verb === 'flee';
	const stepping = verb === 'go_to' || verb === 'offer';
	if (!roaming && !stepping) {
		return undefined;
	}
	const post = npc.post;
	const kept:ArcResult = { status: 'failed', verb, reason: (name) => `you keep ${name(post)} and never leave it: call whoever you want over to you` };
	if (roaming) {
		return kept;
	}
	const raw = verb === 'offer' ? args.to : args.target;
	const dest = typeof raw === 'string' && raw ? findObject(ctx.world, raw) : undefined;
	if (!dest) {
		return undefined;
	}
	const place = dest.transform.position;
	return Math.hypot(place.x - npc.postX, place.z - npc.postZ) > STALL_LEASH ? kept : undefined;
}

/** What this game's characters wear and hold, for `withRPG`. ArcDirector runs the stock world verbs through `withWorld`. */
export const BODY_VERBS:RPGHost<CharacterCtx> = {
	equip: ({ ctx, args }) => doEquip(ctx, args.item, args.slot),
	unequip: ({ ctx, args }) => doUnequip(ctx, args.slot),
};

/** The `Furniture` of `kind` that fits, free or already its own, nearest `character`. */
export function nearestFree(character:GameObject, kind:Furniture['kind'], fits:(seat:GameObject)=>boolean = () => true):GameObject | undefined {
	let best:GameObject | undefined;
	character.world?.forEachComponent(Furniture, (furniture, go) => {
		if (furniture.kind === kind && furniture.placeFor(character) >= 0 && fits(go) && (!best || distanceXZ(character, go) < distanceXZ(character, best))) {
			best = go;
		}
	});
	return best;
}

/**
 * Walks to beside `seat`, on whichever side is nearer, and gets on it from there as the stock `enter` does, by
 * `call`'s verb, which picks the posture (`hold`); unless someone is on it by then. Already on it, only the posture
 * changes. The arc ends here: the body stays, and the mind may rest until something comes up.
 */
export async function restOn(host:GameHost, call:Call, seat:GameObject):Promise<ArcResult> {
	const name = idOf(seat);
	const body = call.ctx.character;
	const done:ArcResult = { status: 'ok', verb: call.verb, reason: `on ${name}` };
	if (body.getComponent(Seated)?.seatID === seat.id) {
		hold(body, { verb: call.verb, thing: idOf(body), from: seat, to: seat });
		return done;
	}
	const spot = approachSpot(seat, body);
	const walk = await (spot ? goToPoint(call, [spot.x, spot.z]) : goTo(call, name));
	// In a tight room there may be no route to step along. Within arm's reach, it needs none.
	if (walk.status !== 'ok' && (walk.status === 'stopped' || distanceXZ(body, seat) > USE_RANGE)) {
		return { ...walk, verb: call.verb };
	}
	const entered = await host.arc!.getWorldVerbs()!.getHandler('enter')!({ ...call, args: { target: name } });
	return entered.status === 'ok' ? done : entered;
}

/** The `Furniture` of `kind` that `name` calls for, or the nearest free one; or why there is none. */
function pickSeat(call:Call, kind:Furniture['kind'], name:string | undefined):GameObject | ArcResult {
	const seat = name ? findObject(call.ctx.world, name) : nearestFree(call.ctx.character, kind);
	if (seat?.getComponent(Furniture)?.kind === kind) {
		return seat;
	}
	return { status: 'failed', verb: call.verb, reason: name ? `${name} is not a ${kind}` : `no free ${kind}` };
}

/** The emote a body shows sitting with no chair to sit on. */
const GROUND_SIT = 'sit_down';

/** Sitting and sleeping, for `withRPG` in a scene with chairs and beds: with no chair free, `sit` sits on the ground. */
export function restVerbs(host:GameHost):Pick<RPGHost<CharacterCtx>, 'sit' | 'sleep'> {
	return {
		sit: {
			help: 'goes to that chair, or the nearest free one, and stays sat until you walk off; with none free, sits on the ground',
			handler: (call) => {
				const seat = pickSeat(call, 'chair', call.args.target);
				const emotes = host.arc?.getEmotes();
				if ('status' in seat && call.args.target === undefined && emotes?.canPlay(call.runner.id, GROUND_SIT)) {
					emotes.play(call.runner.id, GROUND_SIT);
					return { status: 'ok', verb: call.verb, reason: 'on the ground' };
				}
				return 'status' in seat ? seat : restOn(host, call, seat);
			},
		},
		sleep: async (call) => {
			const bed = pickSeat(call, 'bed', call.args.target);
			const slept = 'status' in bed ? bed : await restOn(host, call, bed);
			const seated = call.ctx.character.getComponent(Seated);
			if (slept.status === 'ok' && seated && call.args.seconds !== undefined) {
				seated.wakeAt = call.ctx.world.time + call.args.seconds;
			}
			return slept;
		},
	};
}

/** Fishing, for a scene with a chair looking out over water: rod out from the nearest free one until the body walks off. */
export function fishVerb(host:GameHost):{ help:string; seen:string; runner:typeof Character; handler:(call:Call)=>ArcResult | Promise<ArcResult> } {
	return {
		help: 'goes to the chair by the river and fishes until you walk off; a catch goes in your pack',
		seen: 'fishing',
		runner: Character,
		handler: (call:Call):ArcResult | Promise<ArcResult> => {
			const seat = nearestFree(call.ctx.character, 'chair', overWater);
			return seat ? restOn(host, call, seat) : { status: 'failed', verb: 'fish', reason: 'no free chair by the water' };
		},
	};
}

/** Fetches the book `name` from the shelf that holds it and comes back to the seat it got up from, if any. Says why not, if it cannot. */
async function fetchBook(host:GameHost, call:Call, name:string):Promise<ArcResult | undefined> {
	const { character, world } = call.ctx;
	const held = findChestHolding(world, name);
	if (!held) {
		return { status: 'failed', verb: 'read', reason: `no book called ${name} here` };
	}
	const seatID = character.getComponent(Seated)?.seatID;
	const walk = await goTo(call, idOf(held.chest));
	if (walk.status !== 'ok') {
		return { ...walk, verb: 'read' };
	}
	const taken = takeFromChest(character, held);
	if (!findItem(character, name)) {
		return { status: 'failed', verb: 'read', reason: taken };
	}
	character.getComponent(Appearance)?.playClip('take', world.time, held.chest);
	const seat = seatID ? world.findByID(seatID) : undefined;
	return seat ? restOn(host, call, seat).then((back) => (back.status === 'ok' ? undefined : back)) : undefined;
}

/**
 * Settles down with the book `name`, fetching it first if it is not carried, and says what the page said. It reads on
 * until it walks off or the sitting is over, and owes no next thought: the mind stays with the book until a watch wakes it.
 */
export async function doRead(host:GameHost, call:Call, name:string):Promise<ArcResult> {
	const fetching = findItem(call.ctx.character, name) ? undefined : await fetchBook(host, call, name);
	if (fetching) {
		return fetching;
	}
	const book = findItem(call.ctx.character, name);
	if (!book || !readPage(book)) {
		return { status: 'failed', verb: 'read', reason: `${name} is not a book` };
	}
	const read = useItem(call.ctx.character, book, null);
	return { status: read.ok ? 'ok' : 'failed', verb: 'read', reason: read.reason };
}

/**
 * Opens (`isOpen`) or shuts the door or gate `name`. A character walks to it and works it by hand: anyone can shut it,
 * but a lock may refuse to open. A runner with no body (a gamemaster) works it from afar, as if it held every key.
 */
export async function doDoor(host:GameHost, call:RunnerCall<CharacterCtx>, name:string, isOpen:boolean):Promise<ArcResult> {
	const verb = isOpen ? 'open' : 'close';
	const go = findObject(host.world, name);
	const door = go?.getComponent(Door);
	if (!go || !door) {
		return { status: 'failed', verb, reason: (named) => `${named(name)} is not a door` };
	}
	if (door.open === isOpen) {
		return { status: 'ok', verb, reason: (named) => `${named(name)} is already ${isOpen ? 'open' : 'shut'}` };
	}
	if (!isByCharacter(call)) {
		door.setOpen(isOpen);
		return { status: 'ok', verb };
	}
	const walk = await goTo(call, name);
	if (walk.status !== 'ok') {
		return { ...walk, verb };
	}
	const said = interactDoor(call.ctx.character, go);
	return door.open === isOpen ? { status: 'ok', verb } : { status: 'failed', verb, reason: said };
}

async function doEquip(ctx:CharacterCtx, itemName:string, slotName?:string):Promise<ArcResult> {
	const item = findItem(ctx.character, itemName);
	if (!item) {
		return { status: 'failed', verb: 'equip', reason: `not carrying ${itemName}` };
	}
	const slot = slotName ? asSlot(slotName) : undefined;
	if (slotName && !slot) {
		return { status: 'failed', verb: 'equip', reason: `no slot ${slotName}` };
	}
	const err = equipItem(ctx.character, item, ctx.world, slot);
	if (err) {
		return { status: 'failed', verb: 'equip', reason: err };
	}
	removeFromBags(ctx.character, item);
	return { status: 'ok', verb: 'equip' };
}

async function doUnequip(ctx:CharacterCtx, slotName:string):Promise<ArcResult> {
	const slot = asSlot(slotName);
	if (!slot) {
		return { status: 'failed', verb: 'unequip', reason: `no slot ${slotName}` };
	}
	unequipSlot(ctx.character, slot, ctx.world);
	return { status: 'ok', verb: 'unequip' };
}

/** Marks `thief` wanted for taking `item` from `fromID`, where the scene allows theft and it is no guard; whether it did. */
export function markThief(host:GameHost, thief:GameObject, item:string, fromID:string, reason:string):boolean {
	if (!host.hooks.allowTheft || thief.getComponent(MarketplaceNPC)?.kind === 'guard') {
		return false;
	}
	const mark = thief.getOrAddComponent(Wanted);
	mark.enabled = true;
	mark.reason = reason;
	if (fromID) {
		mark.fromID = fromID;
	}
	if (!mark.items.some((it) => wordKey(it) === wordKey(item))) {
		mark.items.push(item);
	}
	host.world.setMessage(`Theft — ${idOf(thief)} took ${item}`);
	return true;
}

/** Life at home, for a scene with doors, books and chairs by the water. A gamemaster may use `open` and `close` too. */
export function addHomeVerbs(verbs:Verbs<CharacterCtx>, host:GameHost):Verbs<CharacterCtx> {
	return verbs
		.add('fish', fishVerb(host))
		.add('read', {
			args: { item: 'id' },
			help: 'reads a while from a book you carry',
			seen: 'reading',
			runner: Character,
			handler: (call) => doRead(host, call, call.args.item),
		})
		.add('open', {
			args: { target: 'id' },
			help: 'opens a door or gate, walking to it if you have a body',
			seen: 'opening {target}',
			handler: (call) => doDoor(host, call, call.args.target, true),
		})
		.add('close', {
			args: { target: 'id' },
			help: 'shuts a door or gate, walking to it if you have a body',
			seen: 'closing {target}',
			handler: (call) => doDoor(host, call, call.args.target, false),
		});
}

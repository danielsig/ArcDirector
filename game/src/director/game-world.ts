import { lookYaw } from '../characters/look-yaw';
import { GameObject, inBounds, yawToForward, yawToward, type Bounds, type XZ } from '@arc-director/kindling';
import { Axes, Tiling, type HostWorld, type Pose, type Shape } from 'arc-director';
import { clamp, minBy, range, uniq } from 'arc-director/utils';
import type { DemoWorld } from '../engine/demo-world';
import { CharacterMotor } from '../characters/CharacterMotor';
import { Reading } from '../characters/Reading';
import { NPCInput } from '../characters/NPCInput';
import { PlayerPilot } from '../characters/PlayerPilot';
import { BoxCollider, HumanBody, Lock, MarketplaceNPC, Vitals, idOf } from '../engine/components';
import { FURNITURE } from '../kit/furniture/furniture';
import { doorFront, Interior } from '../kit/houses/interior';
import { ITEM_DEFS } from '../items/defs';
import { listCarried, itemMatchesName } from '../items/inventory';
import type { ItemInstance } from '../items/instance';
import { USE_RANGE } from '../items/pickup';
import { cellWays, type Cell } from '../world/path';
import { AT_POST } from '../world/constants';
import type { GameHost } from './adapter';
import { NEAR_RADIUS, watchedThings, watchWord } from './watch-queries';
import { findObject, isLiving } from './names';
import { markThief } from './game-verbs';
import { doExamine, inventoryOf, tagsOf } from './perception';
import { doTransfer, isStockFor, ownedPlace, setItemState, transferRefusal, useOn } from './items';
import { attackFor, attackVerbFor, fightExprTags, fightRole } from './fight';
import { Chest, chestHolding, findChestHolding } from '../kit/chests/chest';
import { Door, openDoorAhead } from '../kit/door/door';
import { Bridge } from '../kit/bridge/bridge';
import { Fountain } from '../kit/fountain/fountain';
import { Lift } from '../kit/lift/lift';
import { coinsOf } from '../items/wallet';
import { bodyHolder, bodyOf, hold, holdRefusal } from '../kit/furniture/holders';

/** How close a character comes to act on something, and to count as there. */
const REACH = USE_RANGE * 0.55;

/** The way `go` faces: a house out of its door; a door or a gate out through itself; dressing with its back where its yaw looks; else as it looks. */
function yawOf(go:GameObject):number {
	const facing = go.getComponent(Interior)?.facing ?? doorFront(go);
	return facing ? yawToward(facing.x, facing.z) : lookYaw(go) + (go.name.startsWith(FURNITURE) ? Math.PI : 0);
}

/**
 * Ground position and facing of `go`, on the XZ plane, and how far its edge is from there ({@link sizeOf}). A vendor
 * faces out across their counter, to its customer side, wherever they turn to talk: where their buyers line up. A
 * room, to `from` going there, is its open cell nearest them ({@link roomEntry}): a wood is gone into at its edge, never
 * at a tree in its middle.
 */
function poseOf(host:GameHost, go:GameObject, from?:GameObject):Pose {
	const p = go.transform.position;
	const stall = stallOf(host, go);
	const f = yawToForward(stall ? stall.transform.yaw + Math.PI : yawOf(go));
	const room = go.getComponent(Interior);
	const entry = from && room?.room ? roomEntry(host.world, room.bounds, from.transform.position) : undefined;
	if (entry) {
		return { point: [entry.x, entry.z], facing: [f.x, f.z] };
	}
	const size = sizeOf(go, stall);
	return { point: [p.x, p.z], facing: [f.x, f.z], ...size ? { size } : {} };
}

/**
 * The middle of the open cell of `bounds` nearest `to`, if it has one: the cells around the one `to` is nearest, ring
 * by ring out, the nearest open one of the first ring that has any.
 */
function roomEntry(world:DemoWorld, bounds:Bounds, to:XZ):XZ | undefined {
	const [minX, maxX, minZ, maxZ] = [Math.floor(bounds.minX), Math.ceil(bounds.maxX) - 1, Math.floor(bounds.minZ), Math.ceil(bounds.maxZ) - 1];
	const [x, z] = [clamp(Math.floor(to.x), minX, maxX), clamp(Math.floor(to.z), minZ, maxZ)];
	for (let ring = 0; ring <= Math.max(maxX - minX, maxZ - minZ); ring++) {
		const cells = range(x - ring, x + ring + 1).flatMap((cx) => range(z - ring, z + ring + 1).map((cz) => ({ x: cx + 0.5, z: cz + 0.5 })))
			.filter((cell) => Math.max(Math.abs(cell.x - 0.5 - x), Math.abs(cell.z - 0.5 - z)) === ring && inBounds(bounds, cell.x, cell.z))
			.filter((cell) => world.terrain.sample(cell.x, cell.z)?.blocked === false);
		const nearest = minBy(cells, (cell) => Math.hypot(cell.x - to.x, cell.z - to.z));
		if (nearest) {
			return nearest;
		}
	}
	return undefined;
}

/**
 * The stall or counter a vendor serves from, while it stands at its post. Away from it, it is served where it stands,
 * like anyone: its reach does not stretch back to the counter.
 */
function stallOf(host:GameHost, go:GameObject):GameObject | undefined {
	const npc = go.getComponent(MarketplaceNPC);
	const p = go.transform.position;
	const atPost = npc?.kind === 'vendor' && !!npc.post && Math.hypot(p.x - npc.postX, p.z - npc.postZ) <= AT_POST;
	return atPost ? findObject(host.world, npc.post) : undefined;
}

/**
 * How far `go`'s edge is from its middle, where it is big: a house, at its nearest wall (so its middle is in reach of
 * anyone indoors); a round obstacle (a fountain), at its rim; a vendor at their `stall`, out to its counter's front
 * along the way they face across it (served across it), wherever along a long counter they stand.
 */
function sizeOf(go:GameObject, stall:GameObject | undefined):number | undefined {
	const room = go.getComponent(Interior);
	if (room) {
		return Math.min(room.bounds.maxX - room.bounds.minX, room.bounds.maxZ - room.bounds.minZ) / 2;
	}
	const col = go.getComponent(BoxCollider);
	if (col?.shape === 'cylinder') {
		return col.size.x / 2;
	}
	const counter = stall?.children.find((child) => child.getComponent(BoxCollider));
	if (!stall || !counter) {
		return undefined;
	}
	const out = yawToForward(stall.transform.yaw + Math.PI);
	// Kindling's boxes lie along the world's axes, so the counter's depth out to its front is its extent along `out`.
	const { size } = counter.getComponent(BoxCollider)!;
	const half = (Math.abs(out.x) * size.x + Math.abs(out.z) * size.z) / 2;
	const [c, p] = [counter.transform.position, go.transform.position];
	return (c.x - p.x) * out.x + (c.z - p.z) * out.z + half;
}

/**
 * What `go` is made of around its pivot, in its own axes: a house or room as its floor, a round obstacle as a circle,
 * else its collider. Kindling's boxes lie along the world's axes however the thing is turned, so each is turned back
 * from its yaw.
 */
function shapesOf(go:GameObject):Shape[] | undefined {
	const col = go.getComponent(BoxCollider);
	if (col?.shape === 'cylinder') {
		return [{ type: 'sphere', radius: col.size.x / 2 }];
	}
	const p = go.transform.position;
	const box = go.getComponent(Interior)?.bounds ?? (col && { minX: p.x - col.size.x / 2, maxX: p.x + col.size.x / 2, minZ: p.z - col.size.z / 2, maxZ: p.z + col.size.z / 2 });
	if (!box) {
		return undefined;
	}
	// A world [x, z] as the thing sees it, facing north at rest.
	const [c, s] = [Math.cos(yawOf(go)), Math.sin(yawOf(go))];
	const local = (x:number, z:number):number[] => [x * c - z * s, x * s + z * c];
	const center = local((box.minX + box.maxX) / 2 - p.x, (box.minZ + box.maxZ) / 2 - p.z);
	return [{ type: 'box', extent: [box.maxX - box.minX, box.maxZ - box.minZ], center, facing: local(0, -1) }];
}

/** What keeps `go`'s values of its own (`Fountain.running`, `Lift.call`), if anything does. */
function valuedOf(go:GameObject):Fountain | Lift | undefined {
	return go.getComponent(Fountain) ?? go.getComponent(Lift);
}

/** Whoever carries an item named `name`. */
function holderOf(host:GameHost, name:string):GameObject | undefined {
	return host.world.objects.find((go) => !!go.getComponent(HumanBody) && listCarried(go).some((it) => itemMatchesName(it, name)));
}

/** What `id` names in the world. A character of the director is found by its own id first, as another may answer to that id by an alias. */
function objectOf(host:GameHost, id:string):GameObject | undefined {
	return (host.arc?.character(id) ? host.world.findByID(id) : undefined) ?? findObject(host.world, id);
}

/** The game world as ArcDirector's stock verbs and watch geometry see it. */
export function gameWorld(host:GameHost):HostWorld<GameObject, Cell> {
	const { getClarity, ...ways } = cellWays(host.world);
	return {
		find: (id) => objectOf(host, id)
			?? findChestHolding(host.world, id)?.chest
			?? holderOf(host, id),
		getDescription: (character, name, target) => doExamine(host.world, character, name, target),
		hasFallen: (id) => {
			const go = objectOf(host, id);
			return !!go && !isLiving(go);
		},
		getThings: () => watchedThings(host.world),
		// What a fighter is to another (`enemy`, `ally`) besides what it is to all.
		getTags: (go, viewer) => (viewer ? uniq([...tagsOf(go), ...fightExprTags(host, viewer, go)]) : tagsOf(go)),
		// Its own purse only; a fountain's water and a lift's floors, to all.
		getFields: (go, viewer) => (go === viewer ? { gold: coinsOf(go) } : valuedOf(go)?.getFields()),
		getFieldSpecs: (go) => valuedOf(go)?.getFieldSpecs(),
		setField: (go, name, value) => valuedOf(go)?.setField(name, value) ?? { ok: false, reason: `there is no ${name} to set` },
		getHealth: (go) => {
			const vitals = go.getComponent(Vitals);
			return vitals && { hp: vitals.hp, maxHP: vitals.maxHP };
		},
		isOpen: (go) => (go.getComponent(Door) ?? go.getComponent(Bridge) ?? go.getComponent(Chest))?.open,
		isReady: (go, verb) => go.getComponent(NPCInput)?.isReady(verb),
		getInventory: inventoryOf,
		getNamed: (name, viewer) => watchWord(host.world, name, viewer),
		isItem: (name) => Object.values(ITEM_DEFS).some((def) => itemMatchesName({ id: def.id, name: def.name, defID: def.id } as ItemInstance, name)) || !!holderOf(host, name),
		useItem: (character, item, target) => useOn(host, character, item, target),
		setItemState,
		geometry: {
			// Kindling's ground, as [x, z]: north −Z, east +X.
			axes: Axes.Plane,
			tiling: Tiling.Structures,
			getPose: (go, from) => poseOf(host, go, from),
			nearRadius: NEAR_RADIUS,
			getShapes: shapesOf,
			getClarity,
			getReach: (character, using) => {
				// A camera has no hand to come near with: it hands over and trades with anyone, as it works a thing's controls from afar.
				if (host.world.isBodiless(character)) {
					return Infinity;
				}
				// A fighter, empty-handed, reaches as far as its role's attack: who its roster marks in reach.
				const role = using === undefined ? fightRole(host, character) : undefined;
				if (role) {
					return attackFor(attackVerbFor(role), role).range;
				}
				return REACH;
			},
		},
		routes: {
			...ways,
			steerToward: (character, point) => {
				const npc = character.getComponent(NPCInput);
				if (npc) {
					npc.destinationPoint = { x: point[0], z: point[1] };
				}
				// The player's body walks where an arc sends it, whatever runs that arc, until its keys take it back.
				character.getComponent(PlayerPilot)?.steer(() => host.characterOf(idOf(character))?.replaceProgram());
				// Whoever sets off puts its book away, and opens what it walks up to.
				character.getComponent(Reading)?.stop();
				openDoorAhead(character, { x: point[0], z: point[1] });
				const p = character.transform.position;
				const motor = character.getComponent(CharacterMotor);
				return !!motor && Math.hypot(point[0] - p.x, point[1] - p.z) <= motor.arriveEpsilon;
			},
			stop: (character) => {
				const npc = character.getComponent(NPCInput);
				if (npc) {
					npc.destinationPoint = null;
				}
				character.getComponent(PlayerPilot)?.arrive();
			},
		},
		transfers: {
			// What is in a shut chest is out of sight, but whoever comes to an unlocked one lifts the lid and takes it.
			canPickUp: (character, item, from) => (from.getComponent(Chest) ? !!chestHolding(from, item) && !from.getComponent(Lock)?.locked : undefined),
			canSeeInventoryOf: (viewer, holder) => host.hooks.canSeeInventoryOf?.(host, viewer, holder),
			// A camera has no voice to come near with: it trades with anyone, as it hands over to anyone.
			canOffer: (character) => (host.world.isBodiless(character) ? true : undefined),
			validateTransfer: (move, name, deal) => {
				const body = bodyOf(host.world, move);
				return body ? holdRefusal(body, move, name) : transferRefusal(move, name, deal, (thing, item) => isStockFor(host, thing, item));
			},
			getOwner: (thing) => ownedPlace(host.world, thing)?.owner,
			getHolder: (id) => bodyHolder(host.world, id),
			transfer: (move) => {
				const body = bodyOf(host.world, move);
				if (body) {
					return hold(body, move);
				}
				const undo = doTransfer(host, move);
				if (move.verb === 'steal') {
					// A thief is wanted from then on; ArcDirector tells every mind of the theft.
					markThief(host, move.to!, move.thing, idOf(move.from!), 'stole without paying');
				}
				return undo;
			},
		},
	};
}

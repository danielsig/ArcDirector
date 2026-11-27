import { yawToward, type GameObject } from '@arc-director/kindling';
import { pascalCase, type Made, type NamingText, type PlaceRow, type Pose, type Settled, type Spot, type ThingKind, type Worldbuilding } from 'arc-director';
import { BoxCollider, HumanBody, idOf, Named } from '../engine/components';
import { CAMPFIRE_ACROSS } from '../kit/campfire/campfire';
import { CHEST_SIZE } from '../kit/chests/chest';
import { Interior } from '../kit/houses/interior';
import { PILLAR_ACROSS } from '../kit/pillars/pillar';
import { canStandOn, sensesOf } from '../kit/thing';
import { THINGS } from '../kit/thing-registry';
import { STANDING_TORCH_ACROSS } from '../kit/torches/torch';
import { getDef } from '../items/defs';
import { instantiateDef } from '../items/instance';
import { Container, Item } from '../items/item-components';
import { ITEM_SIZE } from '../world/spawn-item';
import { TILE_HEIGHT } from '../world/constants';
import type { GameHost } from './adapter';
import type { CharacterCtx } from './game-types';
import { findObject } from './names';

/** A kind `spawn` puts down, and the legend `def` the kit spawns it from. */
interface DemoKind extends ThingKind {
	def:string;
	/** An item: put `in` a thing that holds things, it goes into its pack. */
	isItem?:boolean;
}

/** The kit's things that stand alone, spawned as a map's glyph would. */
const THING_KINDS:Readonly<Record<string, DemoKind>> = {
	Chest: { type: 'thing', def: 'chest', help: 'holds things', shapes: [{ type: 'box', extent: [CHEST_SIZE.x, CHEST_SIZE.z] }] },
	Torch: { type: 'thing', def: 'standing_torch', shapes: [{ type: 'sphere', radius: STANDING_TORCH_ACROSS / 2 }] },
	Campfire: { type: 'thing', def: 'campfire', help: 'cooks food', shapes: [{ type: 'sphere', radius: CAMPFIRE_ACROSS / 2 }] },
	Pillar: { type: 'thing', def: 'pillar', shapes: [{ type: 'box', extent: [PILLAR_ACROSS, PILLAR_ACROSS] }] },
	Boulder: { type: 'thing', def: 'boulder' },
};

/**
 * What a gamemaster builds in the game's world (`withWorldbuilding`): the kit's things, and the `items` a scene offers by
 * def, put down as a map's glyphs are. What lands within a thing's footprint stands on it, and moves with it.
 */
export class DemoWorldbuilding implements Worldbuilding<GameObject, CharacterCtx> {
	private readonly _host:GameHost;
	private readonly _kinds:Readonly<Record<string, DemoKind>>;

	constructor(host:GameHost, items:readonly string[] = []) {
		this._host = host;
		const itemKinds = items.map((def):[string, DemoKind] => [pascalCase(getDef(def).name), { type: 'thing', def, isItem: true, shapes: [{ type: 'box', extent: [ITEM_SIZE, ITEM_SIZE] }] }]);
		this._kinds = { ...THING_KINDS, ...Object.fromEntries(itemKinds) };
	}

	public getKinds():Readonly<Record<string, DemoKind>> {
		return this._kinds;
	}

	/** Every house and room, which are built in, and every other named thing but the characters, to put things by. */
	public getPlaces():readonly PlaceRow[] {
		const places:PlaceRow[] = [];
		this._host.world.forEachComponent(Interior, ({ bounds, room }, go) => {
			places.push({ id: idOf(go), kind: room ? 'room' : 'house', width: bounds.maxX - bounds.minX, depth: bounds.maxZ - bounds.minZ, isBuildable: true });
		});
		this._host.world.forEachComponent(Named, (named, go) => {
			if (!go.getComponent(HumanBody) && !go.getComponent(Interior)) {
				// What sight calls it (`chair`, `apple`): an object's own name may be an internal one.
				places.push({ id: idOf(go), kind: sensesOf(go).flatMap((sense) => sense.tags ?? [])[0] ?? go.name.toLowerCase() });
			}
		});
		return places;
	}

	/** Turns down a spot off the map, in the water, or in a wall or the woods. */
	public settle({ point: [x, z] }:Spot<GameObject>):NamingText | undefined {
		const tile = this._host.world.terrain.tileAtWorld(x, z);
		if (!tile) {
			return 'that spot is off the map';
		}
		return tile.surface === 'water' ? 'that spot is in the water' : tile.blocked ? 'that spot is in a wall or the woods' : undefined;
	}

	public spawn(kind:string, id:string, at:Settled<GameObject>):Made {
		const world = this._host.world;
		const { def, isItem } = this._kinds[kind]!;
		const bag = isItem ? at.asked.in && findObject(world, at.asked.in)?.getComponent(Container) : undefined;
		if (bag) {
			const item = instantiateDef(getDef(def), 1);
			item.name = id;
			item.id = id;
			bag.contents.push(item);
			return { ok: true, undo: () => bag.contents.splice(bag.contents.indexOf(item), 1) };
		}
		const [x, z] = at.point;
		const chunk = world.terrain.chunkAtWorld(x, z);
		if (!chunk) {
			return { ok: false, reason: 'that spot is off the map' };
		}
		const { localX, localZ } = chunk.worldToLocal(x, z);
		THINGS.find((thing) => thing.defs.includes(def))!.spawn(world, chunk, [{ def, glyph: '', localX, localZ, name: id, locked: false }]);
		const go = world.findByID(id)!;
		// The journal makes it again on a load, not the world's save.
		go.recipe = undefined;
		this.put(go, at);
		return { ok: true, undo: () => world.destroy(go) };
	}

	public move(thing:string, at:Pose):Made {
		const go = findObject(this._host.world, thing);
		if (!go) {
			return { ok: false, reason: (name) => `${name(thing)} is not lying about` };
		}
		const { parent, transform: { position: { x, y, z }, yaw } } = go;
		this.put(go, at);
		return { ok: true, undo: () => {
			go.parent = parent;
			Object.assign(go.transform.position, { x, y, z });
			go.transform.yaw = yaw;
		} };
	}

	/** A thing of the same kind, holding what it holds. */
	public copy(thing:string, as:string, at:Settled<GameObject>):Made {
		const go = findObject(this._host.world, thing);
		const defID = go?.getComponent(Item)?.defID;
		const kind = defID ? pascalCase(getDef(defID).name) : go?.name;
		if (!go || !kind || !this._kinds[kind]) {
			return { ok: false, reason: (name) => `${name(thing)} cannot be copied` };
		}
		const made = this.spawn(kind, as, at);
		const contents = go.getComponent(Container)?.contents ?? [];
		this._host.world.findByID(as)?.getComponent(Container)?.contents.push(...structuredClone(contents));
		return made;
	}

	/** Takes it out of the world as a chunk parks it, so it can be put back whole. */
	public remove(thing:string):Made {
		const world = this._host.world;
		const go = findObject(world, thing);
		if (!go) {
			return { ok: false, reason: (name) => `${name(thing)} is not lying about` };
		}
		const parent = go.parent;
		world.remove(go);
		return { ok: true, undo: () => {
			world.add(go);
			go.parent = parent;
		} };
	}

	/** What was added or moved blocks routes, sight and bodies this frame, not from the next physics step. */
	public commit():void {
		this._host.world.reindex();
	}

	/** `go` at `at`: on top of what it lands within (and moving with it), else on the ground; turned as `at` faces. */
	private put(go:GameObject, at:Pose):void {
		const [x, z] = at.point;
		const world = this._host.world;
		// Never on itself, or on what stands on it.
		const isOnIt = (other:GameObject):boolean => other === go || (!!other.parent && isOnIt(other.parent));
		const under = world.objects.find((other) => !isOnIt(other) && canStandOn(other) && other.getComponent(BoxCollider)!.contains(x, z));
		go.parent = under ?? null;
		const ground = (world.terrain.tileAtWorld(x, z)?.height ?? 0) * TILE_HEIGHT;
		const y = under ? under.transform.position.y + under.getComponent(BoxCollider)!.size.y : ground;
		Object.assign(go.transform.position, { x, y, z });
		if (at.facing) {
			go.transform.yaw = yawToward(at.facing[0], at.facing[1]);
		}
	}
}

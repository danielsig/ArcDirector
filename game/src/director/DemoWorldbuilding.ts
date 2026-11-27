import { GameObject, yawToward, type TileCoord } from '@arc-director/kindling';
import { pascalCase, type BuildStep, type Made, type NamingText, type PlaceRow, type Pose, type RoomSpec, type Settled, type Spot, type ThingKind, type Worldbuilding } from 'arc-director';
import { BoxCollider, HumanBody, idOf, Named } from '../engine/components';
import { CAMPFIRE_ACROSS } from '../kit/campfire/campfire';
import { FURNITURE, Prop, SEEN_PROPS } from '../kit/furniture/furniture';
import { PROP_FOOTPRINT, propKey, type PropID } from '../kit/props/dressing-plan';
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
import { CELL_SIZE, CHUNK_SIZE, TILE_HEIGHT } from '../world/constants';
import { decodeGlyphChunk } from '../world/decode-glyph-chunk';
import type { DemoChunk, Tile } from '../world/demo-chunk';
import type { GlyphTerrain } from '../world/GlyphTerrain';
import type { GameHost } from './adapter';
import type { CharacterCtx } from './game-types';
import { findObject } from './names';

/** A kind `spawn` puts down, and the legend `def` the kit spawns it from. */
interface DemoKind extends ThingKind {
	def:string;
	/** A dressing prop (`well`): put in the plan and drawn with the map, not spawned as a thing of the kit. */
	prop?:string;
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

/** What a chunk of dug ground is called before its coordinates. */
const DUG = 'dug_';

/** A chunk of open grass at chunk coordinate `cx`, `cz`. */
function grassChunk(cx:number, cz:number):DemoChunk {
	return decodeGlyphChunk({ id: `${DUG}${cx}_${cz}`, origin: { cx, cz }, legend: { '.': { def: 'grass', height: 0 } }, tiles: Array<string>(CHUNK_SIZE).fill('.'.repeat(CHUNK_SIZE)) }).chunk;
}

/** What a refusal of a spot with no open ground says to do, with a whole call. */
const DIG_HINT = 'dig open ground there first, as dig(Clearing, width=8, depth=8, from=Well, toward=west, distance=10), then put it in=Clearing';

/**
 * A chunk past the scene's own `map` at chunk coordinate `cx`, `cz`: the land drawn past its edge made real, each tile as the
 * map's nearest edge tile (more woods past woods), for a dig to clear its ground in.
 */
function outskirtChunk(terrain:GlyphTerrain, map:TileRect, cx:number, cz:number):DemoChunk {
	const chunk = grassChunk(cx, cz);
	const clamp = (v:number, min:number, max:number):number => Math.min(max, Math.max(min, v));
	chunk.tiles.forEach((tile, i) => {
		const at = { tx: clamp(cx * CHUNK_SIZE + (i % CHUNK_SIZE), map.minTX, map.maxTX), tz: clamp(cz * CHUNK_SIZE + Math.floor(i / CHUNK_SIZE), map.minTZ, map.maxTZ) };
		chunk.tiles[i] = terrain.tileAt(at) ?? tile;
	});
	return chunk;
}

/** Every square of the map's rectangle a chunk (`outskirtChunk` where there was none): the game draws nothing in a hole. */
function fillHoles(terrain:GlyphTerrain, map:TileRect):void {
	const [xs, zs] = [terrain.chunks.map((c) => c.origin.cx), terrain.chunks.map((c) => c.origin.cz)];
	for (let cx = Math.min(...xs); cx <= Math.max(...xs); cx++) {
		for (let cz = Math.min(...zs); cz <= Math.max(...zs); cz++) {
			if (!terrain.chunks.some((c) => c.origin.cx === cx && c.origin.cz === cz)) {
				terrain.register(outskirtChunk(terrain, map, cx, cz));
			}
		}
	}
}

/** A rectangle of tiles, its ends in it. */
interface TileRect {
	minTX:number;
	maxTX:number;
	minTZ:number;
	maxTZ:number;
}

/** The tiles the scene's own map covers, without what was dug past it. */
function tileBounds(terrain:GlyphTerrain):TileRect {
	const own = terrain.chunks.filter((c) => !c.id.startsWith(DUG));
	const [xs, zs] = [own.map((c) => c.origin.cx), own.map((c) => c.origin.cz)];
	const [minTX, minTZ] = [Math.min(...xs) * CHUNK_SIZE, Math.min(...zs) * CHUNK_SIZE];
	return { minTX, minTZ, maxTX: (Math.max(...xs) + 1) * CHUNK_SIZE - 1, maxTZ: (Math.max(...zs) + 1) * CHUNK_SIZE - 1 };
}

/**
 * A way from `area`, dug past the `map`'s edge, back into it, as wide as the area: from its side facing the map, every
 * blocked tile (the woods or wall the map ends in) is cleared up to the map's first open ground. Where the area reaches
 * into the map it has cleared its own way.
 */
function openBorder(terrain:GlyphTerrain, map:TileRect, area:TileRect, clear:(at:TileCoord)=>void):void {
	// The edge it lies farthest past, and the step back toward the map.
	const past = [map.minTZ - area.minTZ, area.maxTZ - map.maxTZ, map.minTX - area.minTX, area.maxTX - map.maxTX];
	const [dx, dz] = [[0, 1], [0, -1], [1, 0], [-1, 0]][past.indexOf(Math.max(...past))];
	const starts = dz === 0
		? Array.from({ length: area.maxTZ - area.minTZ + 1 }, (unused, i) => ({ tx: dx > 0 ? area.maxTX : area.minTX, tz: area.minTZ + i }))
		: Array.from({ length: area.maxTX - area.minTX + 1 }, (unused, i) => ({ tx: area.minTX + i, tz: dz > 0 ? area.maxTZ : area.minTZ }));
	const isInMap = ({ tx, tz }:TileCoord):boolean => tx >= map.minTX && tx <= map.maxTX && tz >= map.minTZ && tz <= map.maxTZ;
	for (let at of starts.filter((start) => !isInMap(start))) {
		at ={ tx: at.tx + dx, tz: at.tz + dz };
		// A river is left as it is.
		for (let tile = terrain.tileAt(at); tile && tile.surface !== 'water' && (tile.blocked || !isInMap(at)); tile = terrain.tileAt(at)) {
			if (tile.blocked) {
				clear(at);
			}
			at = { tx: at.tx + dx, tz: at.tz + dz };
		}
	}
}

/** What a dug tile becomes. */
const GRASS:Tile = grassChunk(0, 0).tiles[0]!;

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
		const propKinds = Object.entries(SEEN_PROPS).map(([prop, word]):[string, DemoKind] => {
			const foot = PROP_FOOTPRINT[prop as PropID];
			return [word!, { type: 'thing', def: prop, prop, ...foot ? { shapes: [foot.round ? { type: 'sphere', radius: foot.w / 2 } : { type: 'box', extent: [foot.w, foot.d] }] } : {} }];
		});
		this._kinds = { ...THING_KINDS, ...Object.fromEntries(propKinds), ...Object.fromEntries(itemKinds) };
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
	public settle({ point: [x, z] }:Spot<GameObject>, step:BuildStep):NamingText | undefined {
		// Digging clears what is there, and past the map's edge makes new ground.
		if (step.verb === 'dig') {
			return undefined;
		}
		const tile = this._host.world.terrain.tileAtWorld(x, z);
		if (!tile) {
			return `that spot is off the map: ${DIG_HINT}`;
		}
		return tile.surface === 'water' ? 'that spot is in the water' : tile.blocked ? `that spot is in a wall or the woods: ${DIG_HINT}` : undefined;
	}

	public spawn(kind:string, id:string, at:Settled<GameObject>):Made {
		const world = this._host.world;
		const { def, isItem, prop } = this._kinds[kind]!;
		if (prop) {
			return this.putProp(prop as PropID, id, at);
		}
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
			return { ok: false, reason: `that spot is off the map: ${DIG_HINT}` };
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
		const world = this._host.world;
		const go = findObject(world, thing);
		if (!go) {
			return { ok: false, reason: (name) => `${name(thing)} is not lying about` };
		}
		// A dressing prop moves in the plan, the map drawing it there, by the same name.
		const key = go.name.startsWith(FURNITURE) ? go.name.slice(FURNITURE.length) : undefined;
		const spot = key === undefined ? undefined : world.terrain.plan.props.find((p) => propKey(p) === key);
		const putBack = spot && world.terrain.removeProp(key!);
		if (spot && putBack) {
			const made = this.putProp(spot.prop, idOf(go), at);
			return { ok: true, undo: () => {
				made.undo?.();
				putBack();
			} };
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
		const kind = defID ? pascalCase(getDef(defID).name) : go?.getComponent(Prop)?.word ?? go?.name;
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
		// A dressing prop goes from the plan, and the map draws without it.
		const putBack = go.name.startsWith(FURNITURE) ? world.terrain.removeProp(go.name.slice(FURNITURE.length)) : undefined;
		if (putBack) {
			return { ok: true, undo: putBack };
		}
		const parent = go.parent;
		world.remove(go);
		return { ok: true, undo: () => {
			world.add(go);
			go.parent = parent;
		} };
	}

	/**
	 * Open ground `room.width` by `room.depth` cells around its middle: every tile there grass, the land past the map's
	 * edge made real wherever it runs out there (`outskirtChunk`), the woods or wall between it and the map cleared, and
	 * a place by its name at the middle. Undo puts the tiles back; a chunk made stays.
	 */
	public dig(room:RoomSpec<GameObject>):Made {
		const world = this._host.world;
		const terrain = world.terrain;
		const [x, z] = room.at.point;
		const [w, d] = [Math.max(1, Math.round(room.width)), Math.max(1, Math.round(room.depth))];
		const from = terrain.tileCoordAt(x - (w * CELL_SIZE) / 2 + CELL_SIZE / 2, z - (d * CELL_SIZE) / 2 + CELL_SIZE / 2);
		const was:[TileCoord, Tile][] = [];
		const clear = (at:TileCoord):void => {
			was.push([at, terrain.tileAt(at)!]);
			terrain.setTile(at, GRASS);
		};
		const map = tileBounds(terrain);
		let isGrown = false;
		for (let tx = from.tx; tx < from.tx + w; tx++) {
			for (let tz = from.tz; tz < from.tz + d; tz++) {
				const center = terrain.tileCenter({ tx, tz });
				if (!terrain.chunkAtWorld(center.x, center.z)) {
					terrain.register(outskirtChunk(terrain, map, Math.floor(tx / CHUNK_SIZE), Math.floor(tz / CHUNK_SIZE)));
					isGrown = true;
				}
				clear({ tx, tz });
			}
		}
		if (isGrown) {
			fillHoles(terrain, map);
		}
		openBorder(terrain, map, { minTX: from.tx, maxTX: from.tx + w - 1, minTZ: from.tz, maxTZ: from.tz + d - 1 }, clear);
		const place = new GameObject(room.id, 'clearing');
		place.addComponent(Named, { id: room.id });
		Object.assign(place.transform.position, { x, y: 0, z });
		world.add(place);
		return { ok: true, undo: () => {
			world.destroy(place);
			was.forEach(([at, tile]) => terrain.setTile(at, tile));
		} };
	}

	/** A dressing prop called `id` put down in the plan at `at`, on the ground there. */
	private putProp(prop:PropID, id:string, at:Pose):Made {
		const terrain = this._host.world.terrain;
		const [x, z] = at.point;
		const spot = { prop, x, y: terrain.sample(x, z)?.worldY ?? 0, z, yaw: at.facing ? yawToward(at.facing[0], at.facing[1]) : 0, name: id };
		terrain.addProp(spot);
		return { ok: true, undo: () => terrain.removeProp(propKey(spot)) };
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

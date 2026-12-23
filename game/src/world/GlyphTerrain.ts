import { gridKey, inBounds, Terrain, type Bounds, type Cover, type Side, type TerrainSample, type TileCoord } from '@arc-director/kindling';
import type { Surface } from '../kit/land/land';
import { clearOfForearms, flamesAtOpenCorner, syncFurniture } from '../kit/furniture/furniture';
import { planCurrents, type Currents } from '../kit/land/currents';
import { roomProps, type Refurnishing } from '../kit/houses/furnishings';
import { stallSeating } from '../kit/stall/stall';
import { planRoads, roadCover, roadField, type RoadField, type RoadLine } from '../kit/houses/roads';
import { syncCandlelight, syncDressingColliders, syncDressingFlies } from '../kit/props/dressing-colliders';
import { clearOfDrapes, planProps, propKey, type DressingProp } from '../kit/props/dressing-plan';
import { solidAt, thinWallBoxes } from '../kit/walls/thin-wall';
import { CELL_SIZE, CHUNK_SIZE, TILE_HEIGHT, WALL_HEIGHT } from './constants';
import { tileOf } from './decode-glyph-chunk';
import { SOLID_PROPS, type ChunkEntity, type DemoChunk, type Tile } from './demo-chunk';
import { spawnChunkEntities } from './spawn';
import { TERRAIN } from './terrain-kinds';

/**
 * The scene's roads (center lines, the field the mesh is clipped by, the wall floor they run flush to, and the cover feet
 * rest on) and dressing props, as of terrain revision `revision`.
 */
export type ScenePlan = { revision:number; roads:RoadLine[]; roadAt:RoadField; walls:Bounds[]; road:Cover | undefined; props:DressingProp[] };

/** What the land past a side of the map may be set to, as tiles. */
export const BEYOND = {
	forest: tileOf({ def: 'forest', height: 0, blocked: true }),
	meadow: tileOf({ def: 'grass', height: 0 }),
	sand: tileOf({ def: 'sand', height: 0 }),
	water: tileOf({ def: 'water', height: 0, blocked: true }),
} as const satisfies { [surface in Surface]?:Tile };

export type BeyondLand = keyof typeof BEYOND;

/** A room as a planned house names it (`HutBedroom`), and what it is for (`bedroom`). */
export interface NamedRoom {
	name:string;
	role:string;
}

/** How near the ground a thing's foot is to stand on it: a floor sheet's deck and a pillar's foot are both within it. */
const ON_GROUND = 0.05;

/** The game's ground: glyph maps decoded to `Tile`s, thin walls, the scene's plan (its road a cover), and the cells props stand on. */
export class GlyphTerrain extends Terrain<Surface> {
	public override tileSize = CELL_SIZE;
	public override chunkSize = CHUNK_SIZE;
	public override tileHeight = TILE_HEIGHT;
	public override blockHeight = WALL_HEIGHT;
	/** Cells a tree, boulder or pillar stands on: blocked to bodies and routes. */
	private readonly _props = new Set<number>();
	private _plan:ScenePlan | undefined;
	private _currents:Currents | undefined;
	/** What a gamemaster changed of the plan: props taken away (`propKey`), and props put down. */
	private readonly _removedProps = new Set<string>();
	private readonly _addedProps:DressingProp[] = [];
	/** How a gamemaster had a room or a yard furnished, by its name (`RoomSpace.name`). */
	private readonly _furnishing = new Map<string, Refurnishing>();
	/** The rooms a planned house names, by each of their cells (`gridKey`). */
	private readonly _rooms = new Map<number, NamedRoom>();
	private readonly _beyond:{ [side in Side]?:BeyondLand } = {};
	/** How many of {@link batch} are running, and whether a change in them left the dressing to follow. */
	private _batches = 0;
	private _isDressingStale = false;

	/** The land past each side of the map a gamemaster set; a side unset goes on as its edge tiles do. */
	public get beyond():{ readonly [side in Side]?:BeyondLand } {
		return this._beyond;
	}

	/** The land past `side` from here on; none, as its edge tiles go on. */
	public setBeyond(side:Side, land:BeyondLand | undefined):void {
		this._beyond[side] = land;
		const map = this.bounds();
		if (map) {
			this.invalidate(map);
		}
	}

	/** Past an edge whose land is set, that land: the shore of the map slopes into it. */
	public override tileNear(x:number, z:number):Tile | undefined {
		const tile = super.tileNear(x, z);
		const { north, south, east, west } = this.beyond;
		const map = north ?? south ?? east ?? west ? this.bounds() : undefined;
		const land = map && ((z < map.minZ ? north : z >= map.maxZ ? south : undefined) ?? (x < map.minX ? west : x >= map.maxX ? east : undefined));
		return land ? BEYOND[land] : tile;
	}

	/** Also notes the chunk's prop cells. */
	public override register(chunk:DemoChunk):void {
		super.register(chunk);
		for (const ent of chunk.entities.filter((e) => SOLID_PROPS.has(e.def))) {
			const { tx, tz } = chunk.tileCoord(ent.localX, ent.localZ);
			this._props.add(gridKey(tx, tz));
		}
	}

	/** A prop's cell is blocked. */
	public override sample(x:number, z:number):TerrainSample<Surface> | undefined {
		const s = super.sample(x, z);
		if (s) {
			const { tx, tz } = this.tileCoordAt(x, z);
			s.blocked ||= this._props.has(gridKey(tx, tz));
		}
		return s;
	}

	/** Roads and props over the whole scene, planned again after a tile changes. */
	public get plan():ScenePlan {
		const revision = this.revision();
		if (this._plan?.revision !== revision) {
			const roads = planRoads(this);
			const seating = stallSeating(this);
			const props = clearOfDrapes(clearOfForearms(flamesAtOpenCorner([...roomProps(this), ...planProps(this)], (x, z) => solidAt(this, x, z), seating), seating)).filter((spot) => !this._removedProps.has(propKey(spot))).concat(this._addedProps);
			const roadAt = roadField(roads);
			this._plan = { revision, roads: roads.lines, roadAt, walls: roads.walls, road: roadCover(this, roads, roadAt), props };
		}
		return this._plan;
	}

	/** The currents of the scene's water, worked out again after its water changes: the same object while it has not. */
	public get currents():Currents {
		if (this._currents?.revision !== this.revision()) {
			this._currents = planCurrents(this, this._currents);
		}
		return this._currents;
	}

	/**
	 * `ent` added to `chunk` as a map's glyph would be (a tree drawn with it, its cell blocked if solid), for the caller to
	 * spawn. Gives what takes it out again. The chunk loads first: one that loaded later would spawn it a second time.
	 */
	public addEntity(chunk:DemoChunk, ent:ChunkEntity):()=>void {
		this.load(chunk);
		chunk.entities.push(ent);
		this.entityChanged(chunk, ent, true);
		return () => this.removeEntity(chunk, ent);
	}

	/** `ent` taken out of `chunk`, drawn and walked without it. Gives what puts it back. */
	public removeEntity(chunk:DemoChunk, ent:ChunkEntity):()=>void {
		chunk.entities.splice(chunk.entities.indexOf(ent), 1);
		this.entityChanged(chunk, ent, false);
		return () => {
			chunk.entities.push(ent);
			this.entityChanged(chunk, ent, true);
		};
	}

	/** `ent` of `chunk` drawn again as it now is: a tree felled to its stump. */
	public redrawEntity(chunk:DemoChunk, ent:ChunkEntity):void {
		this.entityChanged(chunk, ent, true);
	}

	private entityChanged(chunk:DemoChunk, ent:ChunkEntity, isThere:boolean):void {
		const { tx, tz } = chunk.tileCoord(ent.localX, ent.localZ);
		const key = gridKey(tx, tz);
		if (!isThere) {
			this._props.delete(key);
		}
		else if (SOLID_PROPS.has(ent.def)) {
			this._props.add(key);
		}
		const { x, z } = chunk.worldCellCenter(ent.localX, ent.localZ);
		this.invalidate({ minX: x - 1, maxX: x + 1, minZ: z - 1, maxZ: z + 1 });
	}

	/** How a gamemaster had the room or yard called `place` furnished; none, as the kit furnishes it. */
	public getFurnishing(place:string):Refurnishing | undefined {
		return this._furnishing.get(place);
	}

	/** The room or yard called `place` furnished as `how` says from here on; none, as the kit furnishes it. Gives what puts it back. */
	public setFurnishing(place:string, how:Refurnishing | undefined):()=>void {
		const was = this._furnishing.get(place);
		if (how) {
			this._furnishing.set(place, how);
		}
		else {
			this._furnishing.delete(place);
		}
		this.refurnishAll();
		return () => this.setFurnishing(place, was);
	}

	/** The room of a planned house that `at` is the floor of, as its plan names it. */
	public roomAt({ tx, tz }:TileCoord):NamedRoom | undefined {
		return this._rooms.get(gridKey(tx, tz));
	}

	/** Each of `rooms` called and furnished as its plan has it, on its `cells`. Gives what forgets them again. */
	public nameRooms(rooms:readonly (NamedRoom & { cells:readonly TileCoord[] })[]):()=>void {
		const keys = rooms.flatMap(({ name, role, cells }) => cells.map(({ tx, tz }) => {
			this._rooms.set(gridKey(tx, tz), { name, role });
			return gridKey(tx, tz);
		}));
		this.refurnishAll();
		return () => {
			keys.forEach((key) => this._rooms.delete(key));
			this.refurnishAll();
		};
	}

	/** The scene planned again, so every room is furnished as it now is. */
	private refurnishAll():void {
		const map = this.bounds();
		if (map) {
			this.invalidate(map);
		}
	}

	/** `spot` put down as dressing, drawn and named as the map's own are. */
	public addProp(spot:DressingProp):void {
		this._addedProps.push(spot);
		this.propChanged(spot);
	}

	/** The prop `key` names (`propKey`) taken away: one put down is gone, one of the map's is left out of the plan. Gives what puts it back. */
	public removeProp(key:string):(()=>void) | undefined {
		const added = this._addedProps.findIndex((spot) => propKey(spot) === key);
		const spot = added >= 0 ? this._addedProps.splice(added, 1)[0] : this._plan?.props.find((p) => propKey(p) === key);
		if (!spot) {
			return undefined;
		}
		if (added < 0) {
			this._removedProps.add(key);
		}
		this.propChanged(spot);
		return () => {
			if (added >= 0) {
				this._addedProps.push(spot);
			}
			this._removedProps.delete(key);
			this.propChanged(spot);
		};
	}

	/** The chunks around `spot` draw again, and the dressing follows the plan. */
	private propChanged(spot:DressingProp):void {
		this.invalidate({ minX: spot.x - 1, maxX: spot.x + 1, minZ: spot.z - 1, maxZ: spot.z + 1 });
	}

	/** One tile set as {@link setTiles} sets them. */
	public override setTile(at:TileCoord, tile:Tile):void {
		this.setTiles([[at, tile]]);
	}

	/**
	 * Sets each tile, keeping what stood on their ground standing on it: a thing (not one standing on another, which
	 * moves with that) or a prop put down there rises or sinks with the ground. What stands above the ground stays.
	 */
	public setTiles(tiles:readonly (readonly [TileCoord, Tile])[]):void {
		const keys = new Set(tiles.map(([at]) => gridKey(at.tx, at.tz)));
		const isOnChanged = ({ x, z }:{ x:number; z:number }):boolean => keys.has(gridKey(Math.floor(x / this.tileSize), Math.floor(z / this.tileSize)));
		const props = this._addedProps.filter(isOnChanged);
		const standing:{ x:number; y:number; z:number }[] = [...this.world.objects.filter((go) => !go.parent).map((go) => go.transform.position).filter(isOnChanged), ...props];
		const ground = ({ x, z }:{ x:number; z:number }):number => this.sample(x, z)?.worldY ?? 0;
		const was = standing.map(ground);
		this.batch(() => tiles.forEach(([at, tile]) => super.setTile(at, tile)));
		standing.forEach((spot, i) => {
			if (Math.abs(spot.y - was[i]!) < ON_GROUND) {
				spot.y += ground(spot) - was[i]!;
			}
		});
		// The dressing follows its props to their new height.
		props.forEach((spot) => this.propChanged(spot));
	}

	/** The cobbled road is a cover too, under any other that answers. */
	protected override coverAt(x:number, z:number):number | undefined {
		const road = this.plan.road;
		return super.coverAt(x, z) ?? (road && inBounds(road.bounds, x, z) ? road.sample(x, z) : undefined);
	}

	/** A change replans the scene, and the dressing's colliders, flies, candlelight and furniture follow the plan: at once, or after the {@link batch} it is made in. */
	public override invalidate(area:Bounds, reach?:number):void {
		super.invalidate(area, reach);
		if (this._batches > 0) {
			this._isDressingStale = true;
		}
		else if (this.loaded.size > 0) {
			this.syncDressing();
		}
	}

	/** Runs `change` with the dressing following the plan once, after it, however many tiles, entities and props it changes; gives what `change` gives. */
	public batch<T>(change:()=>T):T {
		this._batches++;
		try {
			return change();
		}
		finally {
			this._batches--;
			if (this._batches === 0 && this._isDressingStale) {
				this._isDressingStale = false;
				if (this.loaded.size > 0) {
					this.syncDressing();
				}
			}
		}
	}

	/** The map's entities on a tile (a door, a prop), across chunk borders. */
	public entitiesAt(at:TileCoord):ChunkEntity[] {
		const { x, z } = this.tileCenter(at);
		const chunk = this.chunkAtWorld(x, z);
		const local = chunk?.worldToLocal(x, z);
		return chunk?.entities.filter((e) => e.localX === local!.localX && e.localZ === local!.localZ) ?? [];
	}

	/** A thin wall is solid only along its boards; everything else as Kindling has it (a stair along its sides). */
	protected override solidsOf(tile:Tile, at:TileCoord):readonly Bounds[] | undefined {
		return TERRAIN[tile.def].thin ? thinWallBoxes(this, at) : super.solidsOf(tile, at);
	}

	/** The chunk's things, then the dressing's. */
	protected override spawn(chunk:DemoChunk):void {
		spawnChunkEntities(this.world, chunk);
		this.syncDressing();
	}

	private syncDressing():void {
		syncDressingColliders(this.world);
		syncDressingFlies(this.world);
		syncCandlelight(this.world);
		syncFurniture(this.world);
	}
}

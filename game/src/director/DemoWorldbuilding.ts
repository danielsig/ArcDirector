import { Component, GameObject, gridKey, inBounds, SIDE_OFFSETS, yawToward, type Bounds, type Side, type TileCoord } from '@arc-director/kindling';
import { pascalCase, PersonaPart, type BuildStep, type CharacterKind, type CharacterTemplate, type Dial, type Made, type NamingText, type PlaceRow, type Pose, type RoomSpec, type Settled, type Spot, type StepArg, type ThingKind, type Worldbuilding } from 'arc-director';
import { BoxCollider, HumanBody, idOf, Named } from '../engine/components';
import { CAMPFIRE_ACROSS } from '../kit/campfire/campfire';
import { FURNITURE, Prop, propWord, syncFurniture } from '../kit/furniture/furniture';
import { PROP_FOOTPRINT, PROP_IDS, propKey, type PropID } from '../kit/props/dressing-plan';
import { CHEST_SIZE } from '../kit/chests/chest';
import { Door } from '../kit/door/door';
import { findBuildings } from '../kit/houses/buildings';
import { spawnHouse } from '../kit/houses/house';
import { Interior } from '../kit/houses/interior';
import { PILLAR_ACROSS } from '../kit/pillars/pillar';
import { canStandOn, sensesOf, type Sense } from '../kit/thing';
import { THINGS } from '../kit/thing-registry';
import { STANDING_TORCH_ACROSS } from '../kit/torches/torch';
import { getDef } from '../items/defs';
import { instantiateDef } from '../items/instance';
import { Container, Item } from '../items/item-components';
import { ITEM_SIZE } from '../world/spawn-item';
import { spawnNPC } from '../world/spawn';
import { CELL_SIZE, CHUNK_SIZE, TILE_HEIGHT } from '../world/constants';
import { decodeGlyphChunk, type TerrainLegend } from '../world/decode-glyph-chunk';
import { TERRAIN } from '../world/terrain-kinds';
import { landOf, type Surface } from '../kit/land/land';
import type { DemoChunk, Tile } from '../world/demo-chunk';
import type { GlyphTerrain } from '../world/GlyphTerrain';
import type { GameHost } from './adapter';
import type { CharacterCtx } from './game-types';
import { freeSpot, type Footprint } from './free-spot';
import { findObject } from './names';

/** A kind `spawn` puts down, and the legend `def` the kit spawns it from. */
interface DemoKind extends ThingKind {
	def:string;
	/** A dressing prop (`well`): put in the plan and drawn with the map, not spawned as a thing of the kit. */
	prop?:string;
	/** An item: put `in` a thing that holds things, it goes into its pack. */
	isItem?:boolean;
	/** Drawn with its chunk, as a map's glyph is (a tree's crown): it joins the chunk's entities, and stands in a cell's middle. */
	isInChunk?:boolean;
	/** Laid, `width` by `depth` cells: every tile there becomes this. */
	land?:Tile;
	/** Built of tiles: a wall (of `land`) through points, a gate in a wall, or a house with its door on the side it faces. */
	build?:'wall' | 'gate' | 'house' | 'window' | 'door';
}


/** A kind of character: its body is one of `models` (a 3D character's mesh ID), carrying `equip`; the rest is the library's. */
interface PersonKind extends CharacterKind<CharacterCtx> {
	models:readonly string[];
	equip?:string[];
}

/** What a person's spawn may say of them. */
const PERSON_PARTS = [PersonaPart.Role, PersonaPart.Traits, PersonaPart.Backstory, PersonaPart.Carrying];

/** People a gamemaster can put in the world, each thinking for itself. */
const PERSON_KINDS:Readonly<Record<string, PersonKind>> = Object.fromEntries(([
	['Villager', 'a man or woman of the village', ['VillagerMale', 'VillagerFemale']],
	['Knight', 'a knight in armor, with a sword', ['KnightMale', 'KnightFemale'], ['iron_sword']],
	['Merchant', 'a trader', ['Merchant']],
	['Blacksmith', 'works iron at a forge', ['Blacksmith']],
	['Scout', 'quick and light, with a bow', ['Scout'], ['short_bow']],
	['Rogue', 'a thief or a spy', ['Rogue']],
	['Mage', 'a robed spellcaster with a staff', ['Robe', 'Sorceress'], ['shaman_staff']],
	['Witch', 'a witch of the woods', ['Witch']],
	['Shaman', 'a healer and seer', ['Shaman'], ['shaman_staff']],
	['Skeleton', 'a risen dead warrior', ['SkeletonWarrior', 'SkeletonArcher']],
	['Ghoul', 'a hungry dead thing', ['Ghoul']],
] as const).map(([name, help, models, equip]):[string, PersonKind] => [name, {
	type: 'character',
	mind: {},
	identity: { role: name.toLowerCase() },
	varies: PERSON_PARTS,
	help,
	models,
	...equip ? { equip: [...equip] } : {},
}]).concat([[
	// No mind: asked for "humans who cannot think", a 12B model made them Extras 9 of 12 times, and thinkers when told to
	// write thinks=false (it wrote "thinks=I am a silent sentry").
	'Extra',
	{ type: 'character', identity: { role: 'extra' }, varies: [PersonaPart.Role], help: 'a person with no mind of its own, who stands where it is put', models: ['VillagerMale', 'VillagerFemale'] },
]]));

/** Dressing props a gamemaster does not put down alone: they hang on a wall or lie on a table. */
const UNSPAWNED_PROPS = new Set<PropID>(['curtains', 'wallShelf', 'shelf', 'plate']);

/** A window or a door put in a house it built: what it is called, where from the house's middle, and what takes it out. */
interface Opening {
	kind:'window' | 'door';
	id:string;
	offset:readonly [number, number];
	takeOut:()=>void;
}

/** A house it built: where it stands and how big, what is put in its walls since, and what takes it down. */
interface House {
	at:Pose;
	width:number;
	depth:number;
	openings:Opening[];
	/** Its front door, when that is not the one the house makes in the middle of the side it faces. */
	door?:FrontDoor;
	undo:()=>void;
}

/** A front door by name, and where from the house's middle. */
interface FrontDoor {
	id:string;
	offset:readonly [number, number];
}

/** The name of a place it made, seen as `word`: a wall, a wood, a clearing. */
class Ground extends Component {
	public word = '';

	public sense():Sense {
		return { tags: [this.word], examine: (name) => `${name} is ${/^[aeiou]/.test(this.word) ? 'an' : 'a'} ${this.word}.` };
	}
}

/** Ground or a wall it laid, by its name: its cells, what they became, and what takes it back. */
interface Laid {
	cells:readonly TileCoord[];
	tile:Tile;
	/** What it is seen as: `wall`, `woods`. */
	word:string;
	isWall:boolean;
	undo:()=>void;
}

/** The ground a person stands on. */
const PERSON_FOOT:Footprint = { w: 0.5, d: 0.5, round: true };

/** The ground `go` takes: a dressing prop's footprint, a person's, or its collider's; none for what takes none. */
function footprintOfThing(go:GameObject):Footprint | undefined {
	if (go.name.startsWith(FURNITURE)) {
		return PROP_FOOTPRINT[go.name.slice(FURNITURE.length).split('_')[0] as PropID] ?? undefined;
	}
	const col = go.getComponent(BoxCollider);
	return go.getComponent(HumanBody) ? PERSON_FOOT : col && { w: col.size.x, d: col.size.z, round: col.shape === 'cylinder' };
}

/** What a thing put `in` `place` stays within: a house's inside, or a dug place's ground. */
function placeBounds(place:GameObject):Bounds | undefined {
	const inside = place.getComponent(Interior)?.bounds;
	const col = place.getComponent(BoxCollider);
	const { x, z } = place.transform.position;
	return inside ?? (col?.isTrigger ? { minX: x - col.size.x / 2, maxX: x + col.size.x / 2, minZ: z - col.size.z / 2, maxZ: z + col.size.z / 2 } : undefined);
}

/** The kit's things that stand alone, spawned as a map's glyph would. */
const THING_KINDS:Readonly<Record<string, DemoKind>> = {
	Chest: { type: 'thing', def: 'chest', help: 'holds things', shapes: [{ type: 'box', extent: [CHEST_SIZE.x, CHEST_SIZE.z] }] },
	Torch: { type: 'thing', def: 'standing_torch', shapes: [{ type: 'sphere', radius: STANDING_TORCH_ACROSS / 2 }] },
	Campfire: { type: 'thing', def: 'campfire', help: 'cooks food', shapes: [{ type: 'sphere', radius: CAMPFIRE_ACROSS / 2 }] },
	Pillar: { type: 'thing', def: 'pillar', shapes: [{ type: 'box', extent: [PILLAR_ACROSS, PILLAR_ACROSS] }] },
	BrokenPillar: { type: 'thing', def: 'pillar_broken', shapes: [{ type: 'box', extent: [PILLAR_ACROSS, PILLAR_ACROSS] }] },
	Boulder: { type: 'thing', def: 'boulder' },
	Tree: { type: 'thing', def: 'tree', help: 'an oak or a pine', isInChunk: true, shapes: [{ type: 'sphere', radius: CELL_SIZE / 2 }] },
	Cobweb: { type: 'thing', def: 'cobweb' },
};

/** What a chunk of dug ground is called before its coordinates. */
const DUG = 'dug_';

/** A chunk at chunk coordinate `cx`, `cz`, every tile `land` (open grass by default). */
function landChunk(cx:number, cz:number, land:TerrainLegend = { def: 'grass', height: 0 }):DemoChunk {
	return decodeGlyphChunk({ id: `${DUG}${cx}_${cz}`, origin: { cx, cz }, legend: { '.': land }, tiles: Array<string>(CHUNK_SIZE).fill('.'.repeat(CHUNK_SIZE)) }).chunk;
}

/** What a gamemaster may set the land past each side of the map to (`beyond_north`), and its tile. */
const BEYOND:Readonly<Record<string, Tile>> = {
	forest: landChunk(0, 0, { def: 'forest', height: 0, blocked: true }).tiles[0]!,
	meadow: landChunk(0, 0).tiles[0]!,
	water: landChunk(0, 0, { def: 'water', height: 0, blocked: true }).tiles[0]!,
};

const AREA = { width: 'number?', depth: 'number?' } as const;

/** Ground and buildings, made of the map's own tiles. */
const BUILT_KINDS:Readonly<Record<string, DemoKind>> = {
	Pond: { type: 'thing', runsThrough: true, def: 'water', land: BEYOND.water, params: AREA, help: 'water, width by depth cells' },
	Woods: { type: 'thing', runsThrough: true, def: 'forest', land: BEYOND.forest, params: AREA, help: 'woods too thick to walk into, width by depth cells' },
	Meadow: { type: 'thing', runsThrough: true, def: 'grass', land: BEYOND.meadow, params: AREA, help: 'open grass, width by depth cells' },
	Paving: { type: 'thing', runsThrough: true, def: 'floor', land: landChunk(0, 0, { def: 'floor', height: 0 }).tiles[0]!, params: AREA, help: 'a stone floor, width by depth cells' },
	Wall: { type: 'thing', runsThrough: true, def: 'wall', build: 'wall', land: landChunk(0, 0, { def: 'wall', height: 1 }).tiles[0]!, help: 'a stone wall, straight from each point to the next' },
	Fence: { type: 'thing', runsThrough: true, def: 'wood_wall', build: 'wall', land: landChunk(0, 0, { def: 'wood_wall', height: 0, blocked: true }).tiles[0]!, help: 'a thin wooden wall, as a house\'s, straight from each point to the next; closed in a rectangle, with a Door in it, it becomes a house with a roof' },
	Gate: { type: 'thing', def: 'gate', build: 'gate', help: 'a way through a wall, put against=[Wall, side]' },
	Window: { type: 'thing', def: 'window', build: 'window', help: 'a window in a house\'s wall, put against=[House, side]' },
	Door: { type: 'thing', def: 'door', build: 'door', help: 'a door in a wall of a House or a Fence, put against=[Fence, side]' },
	House: { type: 'thing', def: 'door', build: 'house', params: AREA, help: 'a wooden house with a roof, width by depth cells, its door on the side it faces' },
};

const SIDES:readonly Side[] = ['north', 'south', 'east', 'west'];

/** Which side of `map` tile `at` lies past; north or south first at a corner. None inside it. */
function sideOf(map:TileRect, { tx, tz }:TileCoord):Side | undefined {
	return tz < map.minTZ ? 'north' : tz > map.maxTZ ? 'south' : tx < map.minTX ? 'west' : tx > map.maxTX ? 'east' : undefined;
}

/** How many cells from where it is put a gate finds its wall. */
const GATE_REACH = 2;

/** How many cells across ground that runs through points is. */
const BAND = 3;

/** What a wall put nowhere in particular is told. */
const PATH_HINT = 'it runs from point to point, as through=[Player.north3_west3, Player.north3_east3], which is 3 paces north of the Player';

/** What a refusal of a spot with no open ground says to do, with a whole call. */
const DIG_HINT = 'dig open ground there first, as dig(Clearing, width=8, depth=8, from=Well, toward=west, distance=10), then put it in=Clearing';

/** Tile `i` of the chunk at `cx`, `cz`, as a tile coordinate. */
function tileOfChunk(cx:number, cz:number, i:number):TileCoord {
	return { tx: cx * CHUNK_SIZE + (i % CHUNK_SIZE), tz: cz * CHUNK_SIZE + Math.floor(i / CHUNK_SIZE) };
}

/**
 * The land past the scene's own `map` at `at` as it is drawn: the side's `beyond` where a gamemaster set it, else the
 * map's nearest edge tile (more woods past woods).
 */
function outskirtTile(terrain:GlyphTerrain, map:TileRect, at:TileCoord):Tile | undefined {
	const side = sideOf(map, at);
	const set = side && terrain.beyond[side];
	const clamp = (v:number, min:number, max:number):number => Math.min(max, Math.max(min, v));
	return set ? BEYOND[set] : terrain.tileAt({ tx: clamp(at.tx, map.minTX, map.maxTX), tz: clamp(at.tz, map.minTZ, map.maxTZ) });
}

/** A chunk past the scene's own `map` at chunk coordinate `cx`, `cz`: the land drawn past its edge made real, for a dig to clear its ground in. */
function outskirtChunk(terrain:GlyphTerrain, map:TileRect, cx:number, cz:number):DemoChunk {
	const chunk = landChunk(cx, cz);
	chunk.tiles.forEach((tile, i) => {
		chunk.tiles[i] = outskirtTile(terrain, map, tileOfChunk(cx, cz, i)) ?? tile;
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

/** The tiles of the whole chunks that hold `chunks` and `tiles`. */
function boundsOf(chunks:readonly DemoChunk[], tiles:readonly TileCoord[] = []):TileRect {
	const coords = [...chunks.map((c) => [c.origin.cx, c.origin.cz]), ...tiles.map(({ tx, tz }) => [Math.floor(tx / CHUNK_SIZE), Math.floor(tz / CHUNK_SIZE)])];
	const [xs, zs] = [coords.map(([cx]) => cx), coords.map(([, cz]) => cz)];
	const [minTX, minTZ] = [Math.min(...xs) * CHUNK_SIZE, Math.min(...zs) * CHUNK_SIZE];
	return { minTX, minTZ, maxTX: (Math.max(...xs) + 1) * CHUNK_SIZE - 1, maxTZ: (Math.max(...zs) + 1) * CHUNK_SIZE - 1 };
}

/** The rectangle that just holds `tiles`. */
function boundsOfTiles(tiles:readonly TileCoord[]):TileRect {
	const [xs, zs] = [tiles.map(({ tx }) => tx), tiles.map(({ tz }) => tz)];
	return { minTX: Math.min(...xs), maxTX: Math.max(...xs), minTZ: Math.min(...zs), maxTZ: Math.max(...zs) };
}

/** `width` by `depth` tiles around `point`. */
function areaAt(terrain:GlyphTerrain, [x, z]:readonly number[], width:number, depth:number):TileRect {
	const from = terrain.tileCoordAt(x - (width * CELL_SIZE) / 2 + CELL_SIZE / 2, z - (depth * CELL_SIZE) / 2 + CELL_SIZE / 2);
	return { minTX: from.tx, minTZ: from.tz, maxTX: from.tx + width - 1, maxTZ: from.tz + depth - 1 };
}

/** Each tile of `area`. */
function tilesOf(area:TileRect):TileCoord[] {
	const out:TileCoord[] = [];
	for (let tx = area.minTX; tx <= area.maxTX; tx++) {
		for (let tz = area.minTZ; tz <= area.maxTZ; tz++) {
			out.push({ tx, tz });
		}
	}
	return out;
}

/** The compass way `facing` points most, as a tile step; south when it faces none. */
function stepOf(facing:readonly number[] | undefined):TileCoord {
	const [fx, fz] = facing ?? [0, 1];
	return Math.abs(fx) > Math.abs(fz) ? { tx: Math.sign(fx), tz: 0 } : { tx: 0, tz: fz < 0 ? -1 : 1 };
}

/** The cells `path` runs through, `thick` across, no two meeting at a corner alone: a wall on a slant lets nothing through. */
function cellsAlong(terrain:GlyphTerrain, path:readonly (readonly number[])[], thick:number):TileCoord[] {
	const cells = new Map<number, TileCoord>();
	const reach = Math.floor((thick - 1) / 2);
	const put = (at:TileCoord):void => {
		for (const cell of tilesOf({ minTX: at.tx - reach, maxTX: at.tx + reach, minTZ: at.tz - reach, maxTZ: at.tz + reach })) {
			cells.set(gridKey(cell.tx, cell.tz), cell);
		}
	};
	let last = terrain.tileCoordAt(path[0]![0]!, path[0]![1]!);
	put(last);
	path.slice(1).forEach((end, i) => {
		const start = path[i]!;
		const steps = Math.max(1, Math.ceil((Math.hypot(end[0]! - start[0]!, end[1]! - start[1]!) / CELL_SIZE) * 4));
		for (let k = 1; k <= steps; k++) {
			const at = terrain.tileCoordAt(start[0]! + ((end[0]! - start[0]!) * k) / steps, start[1]! + ((end[1]! - start[1]!) * k) / steps);
			put({ tx: at.tx, tz: last.tz });
			put(at);
			last = at;
		}
	});
	return [...cells.values()];
}

/** The tiles the scene's own map covers, without what was dug past it. */
function tileBounds(terrain:GlyphTerrain):TileRect {
	return boundsOf(terrain.chunks.filter((c) => !c.id.startsWith(DUG)));
}

/**
 * A way from `area`, made past the `map`'s edge, back into it: from its side facing the map, every tile the map ends in
 * (woods, or a wall of the map's own) is cleared up to the map's first open ground, in `lanes` of its width (all of it by
 * default). It stops at anything built. Where the area reaches into the map it has cleared its own way.
 */
function openBorder(terrain:GlyphTerrain, map:TileRect, area:TileRect, clear:(at:TileCoord)=>void, isBuilt:(at:TileCoord)=>boolean, lanes = Infinity):void {
	// The edge it lies farthest past, and the step back toward the map.
	const past = [map.minTZ - area.minTZ, area.maxTZ - map.maxTZ, map.minTX - area.minTX, area.maxTX - map.maxTX];
	const [dx, dz] = [[0, 1], [0, -1], [1, 0], [-1, 0]][past.indexOf(Math.max(...past))];
	const starts = dz === 0
		? Array.from({ length: area.maxTZ - area.minTZ + 1 }, (unused, i) => ({ tx: dx > 0 ? area.maxTX : area.minTX, tz: area.minTZ + i }))
		: Array.from({ length: area.maxTX - area.minTX + 1 }, (unused, i) => ({ tx: area.minTX + i, tz: dz > 0 ? area.maxTZ : area.minTZ }));
	const isInMap = ({ tx, tz }:TileCoord):boolean => tx >= map.minTX && tx <= map.maxTX && tz >= map.minTZ && tz <= map.maxTZ;
	const spare = Math.max(0, starts.length - lanes);
	for (let at of starts.slice(Math.floor(spare / 2), starts.length - Math.ceil(spare / 2)).filter((start) => !isInMap(start))) {
		at = { tx: at.tx + dx, tz: at.tz + dz };
		// A river is left as it is.
		for (let tile = terrain.tileAt(at); tile && tile.surface !== 'water' && !isBuilt(at) && (tile.blocked || !isInMap(at)); tile = terrain.tileAt(at)) {
			if (tile.blocked) {
				clear(at);
			}
			at = { tx: at.tx + dx, tz: at.tz + dz };
		}
	}
}

/** What a dug tile becomes. */
const GRASS = BEYOND.meadow!;

/**
 * What a gamemaster builds in the game's world (`withWorldbuilding`): the kit's things, and the `items` a scene offers by
 * def, put down as a map's glyphs are. What lands within a thing's footprint stands on it, and moves with it.
 */
export class DemoWorldbuilding implements Worldbuilding<GameObject, CharacterCtx> {
	private readonly _host:GameHost;
	private readonly _kinds:Readonly<Record<string, DemoKind>>;
	/** Every tile a dig cleared (by `gridKey`): the rest of a chunk made past the edge is the land beyond it. */
	private readonly _cleared = new Map<number, TileCoord>();
	/** Each dug place by its name: what made it, and what takes it back. */
	private readonly _digs = new Map<string, { room:RoomSpec<GameObject>; undo:()=>void }>();
	/** Each house it built by its name: where and how big, what takes it down again (its tiles, door and roof), and what takes out the windows and doors put in it since. */
	private readonly _houses = new Map<string, House>();
	/** The ground and the walls it laid, by name. */
	private readonly _laid = new Map<string, Laid>();
	/** The land under each cell of what it laid (by `gridKey`). */
	private readonly _under = new Map<number, Tile>();

	private readonly _templates:Readonly<Record<string, CharacterTemplate<CharacterCtx>>>;

	constructor(host:GameHost, items:readonly string[] = [], templates:Readonly<Record<string, CharacterTemplate<CharacterCtx>>> = {}) {
		this._host = host;
		this._templates = templates;
		const itemKinds = items.map((def):[string, DemoKind] => [pascalCase(getDef(def).name), { type: 'thing', def, isItem: true, shapes: [{ type: 'box', extent: [ITEM_SIZE, ITEM_SIZE] }] }]);
		const propKinds = PROP_IDS.filter((prop) => !UNSPAWNED_PROPS.has(prop)).map((prop):[string, DemoKind] => {
			const foot = PROP_FOOTPRINT[prop];
			return [propWord(prop), { type: 'thing', def: prop, prop, ...foot ? { shapes: [foot.round ? { type: 'sphere', radius: foot.w / 2 } : { type: 'box', extent: [foot.w, foot.d] }] } : {} }];
		});
		this._kinds = { ...THING_KINDS, ...BUILT_KINDS, ...Object.fromEntries(propKinds), ...Object.fromEntries(itemKinds) };
	}

	public getKinds():Readonly<Record<string, DemoKind | PersonKind>> {
		return { ...this._kinds, ...PERSON_KINDS };
	}

	public getTemplates():Readonly<Record<string, CharacterTemplate<CharacterCtx>>> {
		return this._templates;
	}

	/** A character's body called `id` at `at`, one of `kind`'s models picked by `seed`; the library adds the character. */
	private spawnPerson(kind:PersonKind, id:string, at:Pose, seed:number):Made {
		const world = this._host.world;
		const go = spawnNPC(world, { id, meshID: kind.models[seed % kind.models.length]!, cell: [0, 0], equip: kind.equip });
		const [x, z] = at.point;
		Object.assign(go.transform.position, { x, y: (world.terrain.tileAtWorld(x, z)?.height ?? 0) * TILE_HEIGHT, z });
		if (at.facing) {
			go.transform.yaw = yawToward(at.facing[0], at.facing[1]);
		}
		return { ok: true, undo: () => world.remove(go) };
	}

	/** The land past each side of the map (`beyond_north`): drawn to the horizon, and what ground dug out there is cut from. */
	public getDials():Readonly<Record<string, Dial<string>>> {
		const terrain = this._host.world.terrain;
		return Object.fromEntries(SIDES.map((side):[string, Dial<string>] => [`beyond_${side}`, {
			options: Object.keys(BEYOND),
			help: `the land past the map's ${side} edge`,
			get: () => terrain.beyond[side] ?? this.edgeLand(side),
			set: (value) => {
				const before = terrain.beyond[side];
				terrain.beyond[side] = value as Surface;
				const putBack = this.repaint(side);
				return { ok: true, undo: () => {
					terrain.beyond[side] = before;
					putBack();
				} };
			},
		}]));
	}

	/** What the map's `side` edge goes on as: the land past its middle edge tile, one of `BEYOND`'s. */
	private edgeLand(side:Side):string {
		const terrain = this._host.world.terrain;
		const map = boundsOf(terrain.chunks);
		const [midX, midZ] = [Math.floor((map.minTX + map.maxTX) / 2), Math.floor((map.minTZ + map.maxTZ) / 2)];
		const at = { tx: side === 'west' ? map.minTX : side === 'east' ? map.maxTX : midX, tz: side === 'north' ? map.minTZ : side === 'south' ? map.maxTZ : midZ };
		const surface = landOf(terrain.tileAt(at), 'meadow').surface;
		return surface in BEYOND ? surface : 'meadow';
	}

	/** The land on `side` of the scene's own map in every chunk made past it, but what a dig cleared, as `beyond` now says. Gives what puts it back. */
	private repaint(side:Side):()=>void {
		const terrain = this._host.world.terrain;
		const map = tileBounds(terrain);
		const was:[TileCoord, Tile][] = [];
		for (const chunk of terrain.chunks.filter((c) => c.id.startsWith(DUG))) {
			chunk.tiles.forEach((tile, i) => {
				const at = tileOfChunk(chunk.origin.cx, chunk.origin.cz, i);
				const land = sideOf(map, at) === side && !this._cleared.has(gridKey(at.tx, at.tz)) ? outskirtTile(terrain, map, at) : undefined;
				if (land && land !== tile) {
					was.push([at, tile]);
					terrain.setTile(at, land);
				}
			});
		}
		return () => was.forEach(([at, tile]) => terrain.setTile(at, tile));
	}

	/**
	 * Chunks made past the scene's own map that nothing dug is left in, outside the rectangle of the map and what is
	 * still dug: the map shrinks back to that rectangle.
	 */
	private dropBare():void {
		const terrain = this._host.world.terrain;
		const keep = boundsOf(terrain.chunks.filter((c) => !c.id.startsWith(DUG)), [...this._cleared.values()]);
		for (const chunk of terrain.chunks.filter((c) => c.id.startsWith(DUG))) {
			const [tx, tz] = [chunk.origin.cx * CHUNK_SIZE, chunk.origin.cz * CHUNK_SIZE];
			if (tx < keep.minTX || tx > keep.maxTX || tz < keep.minTZ || tz > keep.maxTZ) {
				terrain.unregister(chunk);
			}
		}
	}

	/** The land at `point`, real or past the map's edge. */
	public getGround(point:readonly number[]):string {
		const terrain = this._host.world.terrain;
		const at = terrain.tileCoordAt(point[0]!, point[1]!);
		const tile = terrain.tileAt(at);
		const { surface } = landOf(tile ?? outskirtTile(terrain, tileBounds(terrain), at), 'meadow');
		return `${surface === 'forest' ? 'woods' : surface}${tile ? '' : ' past the map\'s edge'}`;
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

	/**
	 * Where a thing really goes: clear of everything already standing there (the library places it by what it is put by
	 * alone, so a table put in a house landed on its bed), slid to the nearest free spot within the place it is put `in`,
	 * or turned down with none near; turned down off the map, in the water, or in a wall or the woods.
	 */
	public settle({ point, facing, asked }:Spot<GameObject>, step:BuildStep):Pose | NamingText | undefined {
		// Digging, ground and buildings take whatever is there, and past the map's edge make the ground they need (a gate
		// goes into a wall).
		const kind = this._kinds[String(step.args.kind)];
		if (step.verb === 'dig' || kind?.land || kind?.build || (step.verb === 'move' && (this._houses.has(String(step.args.thing)) || this._laid.has(String(step.args.thing))))) {
			return undefined;
		}
		const world = this._host.world;
		const inWoods = kind?.def === 'tree' && world.terrain.tileAtWorld(point[0]!, point[1]!)?.def === 'forest';
		if (inWoods) {
			return undefined;
		}
		const refusal = this.refusal(point);
		const self = step.verb === 'move' ? findObject(world, String(step.args.thing)) : undefined;
		const foot = self ? footprintOfThing(self) : this.footprint(String(step.args.kind));
		const place = asked.in ? findObject(world, asked.in) : undefined;
		// On, under or into a thing, it is meant to share its ground; and a spot wrong for the ground itself is turned down,
		// never slid across a river.
		if (refusal || !foot || asked.on || asked.under || place?.getComponent(Container)) {
			return refusal;
		}
		const yaw = facing ? yawToward(facing.forward[0]!, facing.forward[1]!) : self?.transform.yaw ?? 0;
		const free = freeSpot(world, point, foot, yaw, (x, z) => !this.refusal([x, z]), place && placeBounds(place), self);
		if (!free) {
			const inside = asked.in;
			return inside ? (name) => `there is no room left in ${name(inside)}` : 'there is no room left there';
		}
		return { point: free, ...facing ? { facing: facing.forward } : {} };
	}

	/** Why nothing stands at `point`: off the map, in the water, or in a wall or the woods. */
	private refusal([x, z]:readonly number[]):NamingText | undefined {
		const terrain = this._host.world.terrain;
		const tile = terrain.tileAtWorld(x!, z!);
		if (!tile) {
			return `that spot is off the map: ${DIG_HINT}`;
		}
		// A thin wall's cell is blocked to routes, but things stand in it beside the boards: a bed against a house's wall.
		if (TERRAIN[tile.def].thin) {
			return terrain.sample(x!, z!)?.solids?.some((box) => inBounds(box, x!, z!)) ? 'that spot is in a wall' : undefined;
		}
		return tile.surface === 'water' ? 'that spot is in the water' : tile.blocked ? `that spot is in a wall or the woods: ${DIG_HINT}` : undefined;
	}

	/** The ground a thing of kind `name` takes: a prop's footprint, its kind's first shape, or a person's; none for what takes none. */
	private footprint(name:string):Footprint | undefined {
		if (PERSON_KINDS[name]) {
			return PERSON_FOOT;
		}
		const kind = this._kinds[name];
		if (kind?.prop) {
			return PROP_FOOTPRINT[kind.prop as PropID] ?? undefined;
		}
		const [shape] = kind?.shapes ?? [];
		return shape?.type === 'box' ? { w: shape.extent[0]!, d: shape.extent[1]! } : shape?.type === 'sphere' ? { w: shape.radius * 2, d: shape.radius * 2, round: true } : undefined;
	}

	public spawn(kind:string, id:string, at:Settled<GameObject>, seed = 0, params:Readonly<Record<string, StepArg>> = {}):Made {
		const world = this._host.world;
		const person = PERSON_KINDS[kind];
		if (person) {
			return this.spawnPerson(person, id, at, seed);
		}
		const { def, isItem, prop, isInChunk, land, build } = this._kinds[kind]!;
		const size = (key:string, or:number):number => Math.max(1, Math.round(Number(params[key] ?? or) || or));
		if (build) {
			return build === 'house' ? this.house(id, at, size('width', 6), size('depth', 5)) : build === 'gate' ? this.buildGate(id, at) : build === 'window' || build === 'door' ? this.buildOpening(build, id, at) : this.buildWall(id, at, land!, kind);
		}
		if (land) {
			return this.lay(id, { cells: at.asked.path ? cellsAlong(world.terrain, at.asked.path, BAND) : tilesOf(areaAt(world.terrain, at.point, size('width', 6), size('depth', 6))), tile: land, word: kind.toLowerCase(), isWall: false });
		}
		// A prop the kit also lights (a brazier's fire) gets that thing too, as a map's glyph does.
		const lit = prop && THINGS.find((thing) => thing.defs.includes(prop)) ? this.spawnThing(def, `${id}Fire`, at, false) : undefined;
		if (prop) {
			const made = this.putProp(prop as PropID, id, at);
			return lit ? { ok: true, undo: () => {
				made.undo?.();
				lit.undo?.();
			} } : made;
		}
		const bag = isItem ? at.asked.in && findObject(world, at.asked.in)?.getComponent(Container) : undefined;
		if (bag) {
			const item = instantiateDef(getDef(def), 1);
			item.name = id;
			item.id = id;
			bag.contents.push(item);
			return { ok: true, undo: () => bag.contents.splice(bag.contents.indexOf(item), 1) };
		}
		return this.spawnThing(def, id, at, !!isInChunk);
	}

	/** The kit's thing of legend `def` called `id` at `at`, spawned as a map's glyph would be; `isInChunk`: drawn with its chunk, in a cell's middle. */
	private spawnThing(def:string, id:string, at:Pose, isInChunk:boolean):Made {
		const world = this._host.world;
		const [x, z] = at.point;
		const chunk = world.terrain.chunkAtWorld(x, z);
		if (!chunk) {
			return { ok: false, reason: `that spot is off the map: ${DIG_HINT}` };
		}
		const local = chunk.worldToLocal(x, z);
		const [localX, localZ] = isInChunk ? [Math.floor(local.localX), Math.floor(local.localZ)] : [local.localX, local.localZ];
		const ent = { def, glyph: '', localX, localZ, name: id, locked: false };
		const takeOut = isInChunk ? world.terrain.addEntity(chunk, ent) : undefined;
		const before = new Set(world.objects);
		THINGS.find((thing) => thing.defs.includes(def))!.spawn(world, chunk, [ent]);
		const go = world.findByID(id) ?? world.objects.find((o) => !before.has(o))!;
		// The journal makes it again on a load, not the world's save; but an item is the save's, wherever it went (`isSavedByGame`).
		if (!go.getComponent(Item)) {
			go.recipe = undefined;
		}
		if (!isInChunk) {
			this.put(go, at);
		}
		return { ok: true, undo: () => {
			world.destroy(go);
			takeOut?.();
		} };
	}

	public move(thing:string, at:Pose):Made {
		const world = this._host.world;
		const built = this._houses.get(thing);
		// A house it built is built again where it goes, turned as asked; refused there, it stands where it stood.
		if (built) {
			built.undo();
			// Not turned, it faces as it did.
			const moved = this.rebuild(thing, built, { ...at, facing: at.facing ?? built.at.facing });
			if (!moved.ok) {
				this.rebuild(thing, built, built.at);
				return moved;
			}
			return { ok: true, undo: () => {
				moved.undo?.();
				this.rebuild(thing, built, built.at);
			} };
		}
		const ground = this._laid.get(thing);
		if (ground) {
			const cells = this.shifted(thing, ground, at);
			if (at.facing && cells.every((cell, k) => cell.tx === ground.cells[k]!.tx && cell.tz === ground.cells[k]!.tz)) {
				return { ok: false, reason: (name) => `${name(thing)} has no front to turn: take it away and draw it through other points` };
			}
			ground.undo();
			const moved = this.lay(thing, { ...ground, cells });
			if (!moved.ok) {
				this.lay(thing, ground);
				return moved;
			}
			return { ok: true, undo: () => {
				moved.undo?.();
				this.lay(thing, ground);
			} };
		}
		const go = findObject(world, thing);
		if (!go) {
			return { ok: false, reason: (name) => `${name(thing)} is not lying about` };
		}
		if (go.getComponent(Interior)) {
			return { ok: false, reason: (name) => `${name(thing)} is part of the map: it stays as it is` };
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

	/** Takes it out of the world as a chunk parks it, so it can be put back whole. A dug place goes back to the land it was. */
	public remove(thing:string):Made {
		const world = this._host.world;
		const dug = this._digs.get(thing);
		if (dug) {
			dug.undo();
			return { ok: true, undo: () => this.dig(dug.room) };
		}
		const ground = this._laid.get(thing);
		if (ground) {
			ground.undo();
			return { ok: true, undo: () => this.lay(thing, ground) };
		}
		// A house it built goes whole: its walls, floor, door and roof.
		const built = this._houses.get(thing);
		if (built) {
			built.undo();
			return { ok: true, undo: () => this.rebuild(thing, built, built.at) };
		}
		if (findObject(world, thing)?.getComponent(Interior)) {
			return { ok: false, reason: (name) => `${name(thing)} is part of the map: it stays as it is` };
		}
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
	 * a place by its name at the middle. Undo, or removing the place, puts the tiles back, and drops the chunks made past
	 * the edge that nothing dug is left in.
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
			this._cleared.set(gridKey(at.tx, at.tz), at);
		};
		const area = { minTX: from.tx, maxTX: from.tx + w - 1, minTZ: from.tz, maxTZ: from.tz + d - 1 };
		const taken = this.houseIn(area);
		if (taken) {
			return { ok: false, reason: taken };
		}
		this.grow(area);
		this.openWay(area, clear);
		tilesOf(area).forEach(clear);
		const takeAway = this.markPlace(room.id, 'clearing', x!, z!, area);
		const undo = ():void => {
			takeAway();
			was.reverse().forEach(([at, tile]) => {
				terrain.setTile(at, tile);
				this._cleared.delete(gridKey(at.tx, at.tz));
			});
			this._digs.delete(room.id);
			this.dropBare();
		};
		this._digs.set(room.id, { room, undo });
		return { ok: true, undo };
	}

	/**
	 * Why nothing may go over `area` (a wall may meet the walls it built: `meetsWalls`), when a fence or a house's walls or door stand in it: a house's walls would go and its
	 * roof and door stay. Read from the tiles, which are there with the house's chunk parked too.
	 */
	private houseIn(area:TileRect | readonly TileCoord[], meetsWalls = false):NamingText | undefined {
		const terrain = this._host.world.terrain;
		const isHouse = (at:TileCoord):boolean => {
			const tile = terrain.tileAt(at);
			const chunk = terrain.chunkAt(Math.floor(at.tx / CHUNK_SIZE), Math.floor(at.tz / CHUNK_SIZE));
			const isDoor = !!chunk?.entities.some((e) => e.def.startsWith('door') && chunk.origin.cx * CHUNK_SIZE + e.localX === at.tx && chunk.origin.cz * CHUNK_SIZE + e.localZ === at.tz);
			return !!tile && (!!TERRAIN[tile.def].thin || isDoor) && !(meetsWalls && this.wallAt(at) !== undefined);
		};
		const hit = (Array.isArray(area) ? area : tilesOf(area as TileRect)).find(isHouse);
		if (!hit) {
			return undefined;
		}
		const fence = this.wallAt(hit);
		if (fence !== undefined) {
			return (name) => `that spot is taken by ${name(fence)}`;
		}
		const { x, z } = terrain.tileCenter(hit);
		const house = findBuildings(terrain.chunks).find((b) => x >= b.walls.minX - CELL_SIZE && x <= b.walls.maxX + CELL_SIZE && z >= b.walls.minZ - CELL_SIZE && z <= b.walls.maxZ + CELL_SIZE);
		const named = house?.door.name && (this._host.world.findNamed(house.door.name)?.getComponent(Door)?.buildingID ?? house.door.name.replace(/Door$/, ''));
		return (name) => `that spot is taken by ${named ? name(named) : 'a house'}: build it farther from it`;
	}

	/** What it laid that covers `at`, newest first. */
	private laidAt(at:TileCoord):[string, Laid][] {
		return [...this._laid].reverse().filter(([, { cells }]) => cells.some(({ tx, tz }) => tx === at.tx && tz === at.tz));
	}

	/** The name of the wall it built that stands at `at`, the newest. */
	private wallAt(at:TileCoord):string | undefined {
		return this.laidAt(at).find(([, { isWall }]) => isWall)?.[0];
	}

	/** The map grown to hold `area`: a chunk of the land past its edge made wherever `area` runs out there, and in every hole that leaves in the map's rectangle. */
	private grow(area:TileRect):void {
		const terrain = this._host.world.terrain;
		const map = tileBounds(terrain);
		const missing = tilesOf(area).filter(({ tx, tz }) => !terrain.chunkAt(Math.floor(tx / CHUNK_SIZE), Math.floor(tz / CHUNK_SIZE)));
		for (const { tx, tz } of missing) {
			if (!terrain.chunkAt(Math.floor(tx / CHUNK_SIZE), Math.floor(tz / CHUNK_SIZE))) {
				terrain.register(outskirtChunk(terrain, map, Math.floor(tx / CHUNK_SIZE), Math.floor(tz / CHUNK_SIZE)));
			}
		}
		if (missing.length > 0) {
			fillHoles(terrain, map);
		}
	}

	/** A way from `area` back to the map through what it ends in, `lanes` wide, each tile with `clear`: never through what was built. */
	private openWay(area:TileRect, clear:(at:TileCoord)=>void, lanes?:number):void {
		const terrain = this._host.world.terrain;
		const isBuilt = (at:TileCoord):boolean => this.wallAt(at) !== undefined || !!TERRAIN[terrain.tileAt(at)!.def].thin;
		openBorder(terrain, tileBounds(terrain), area, clear, isBuilt, lanes);
	}

	/** Each tile of `tiles` on the map as `tileFor` says (none: left be). Undo puts them back. */
	private paint(area:TileRect | readonly TileCoord[], tileFor:(at:TileCoord)=>Tile | undefined):Made {
		const terrain = this._host.world.terrain;
		const was:[TileCoord, Tile][] = [];
		const taken = this.houseIn((Array.isArray(area) ? area : tilesOf(area as TileRect)).filter((at) => tileFor(at)));
		if (taken) {
			return { ok: false, reason: taken };
		}
		// Past the map's edge, the ground it stands on is made first.
		if (!Array.isArray(area)) {
			this.grow(area as TileRect);
		}
		for (const at of Array.isArray(area) ? area : tilesOf(area as TileRect)) {
			const [tile, now] = [tileFor(at), terrain.tileAt(at)];
			if (tile && now) {
				was.push([at, now]);
				terrain.setTile(at, tile);
			}
		}
		return was.length === 0
			? { ok: false, reason: `that spot is off the map: ${DIG_HINT}` }
			// What was built over it since stays.
			: { ok: true, undo: () => was.reverse().forEach(([at, tile]) => terrain.tileAt(at) === tileFor(at) && terrain.setTile(at, tile)) };
	}

	/** A wall called `id` of `tile` through the points `at` asks for. */
	private buildWall(id:string, at:Settled<GameObject>, tile:Tile, kind:string):Made {
		const { path } = at.asked;
		return path ? this.lay(id, { cells: cellsAlong(this._host.world.terrain, path, 1), tile, word: kind.toLowerCase(), isWall: true }) : { ok: false, reason: PATH_HINT };
	}

	/**
	 * Every cell of `cells` made `tile`, as a place called `id` of `word` (`wall`, `woods`), so it is seen, put by, moved and
	 * taken away whole; the map grown to hold them. `isWall`: no way is cleared through it.
	 */
	private lay(id:string, ground:Omit<Laid, 'undo'>):Made {
		const { cells, tile, word, isWall } = ground;
		const terrain = this._host.world.terrain;
		const area = boundsOfTiles(cells);
		const taken = this.houseIn(cells, isWall);
		if (taken) {
			return { ok: false, reason: taken };
		}
		this.grow(area);
		const takeUp = this.putTiles(cells, tile);
		const [first, last] = [terrain.tileCenter({ tx: area.minTX, tz: area.minTZ }), terrain.tileCenter({ tx: area.maxTX, tz: area.maxTZ })];
		const takeAway = this.markPlace(id, word, (first.x + last.x) / 2, (first.z + last.z) / 2, area);
		const undo = ():void => {
			takeAway();
			this._laid.delete(id);
			takeUp();
			this.dropBare();
		};
		this._laid.set(id, { ...ground, undo });
		return { ok: true, undo };
	}

	/** Every cell of `cells` made `tile`. Gives what takes it up: each cell is then what else it laid covers it, else the land under it all. */
	private putTiles(cells:readonly TileCoord[], tile:Tile):()=>void {
		const terrain = this._host.world.terrain;
		for (const cell of cells) {
			const key = gridKey(cell.tx, cell.tz);
			this._under.set(key, this._under.get(key) ?? terrain.tileAt(cell)!);
			terrain.setTile(cell, tile);
		}
		return () => cells.forEach((cell) => {
			const key = gridKey(cell.tx, cell.tz);
			const [other] = this.laidAt(cell);
			const under = other ? other[1].tile : this._under.get(key);
			if (!other) {
				this._under.delete(key);
			}
			// What was put in it since (a gate) stays.
			if (under && terrain.tileAt(cell) === tile) {
				terrain.setTile(cell, under);
			}
		});
	}

	/** A place called `id` at `x`, `z`, seen as `word`, its ground `area` as its shape, which nothing runs into: what is put against its north side stands at its north edge. Gives what takes it away. */
	private markPlace(id:string, word:string, x:number, z:number, area:TileRect):()=>void {
		const world = this._host.world;
		// Found by its own name alone: called by its word, the first of many would be found as it (`Fence`).
		const place = new GameObject(id, id);
		place.addComponent(Named, { id });
		place.addComponent(Ground, { word });
		place.addComponent(BoxCollider, { size: { x: (area.maxTX - area.minTX + 1) * CELL_SIZE, y: 0.1, z: (area.maxTZ - area.minTZ + 1) * CELL_SIZE }, solid: false, isTrigger: true });
		Object.assign(place.transform.position, { x, y: 0, z });
		world.add(place);
		return () => world.remove(place);
	}

	/** The cells of `ground`, called `id`, with its middle moved to `at`. */
	private shifted(id:string, ground:Laid, at:Pose):TileCoord[] {
		const terrain = this._host.world.terrain;
		const was = findObject(this._host.world, id)!.transform.position;
		const [from, to] = [terrain.tileCoordAt(was.x, was.z), terrain.tileCoordAt(at.point[0]!, at.point[1]!)];
		return ground.cells.map(({ tx, tz }) => ({ tx: tx + to.tx - from.tx, tz: tz + to.tz - from.tz }));
	}

	/**
	 * A window or a door called `id` in a house's wall, in the cell of it nearest `at` (put against=[House, side]): never
	 * a corner, where the wall turns. The one change to a house's walls anything may make.
	 */
	private buildOpening(kind:'window' | 'door', id:string, at:Settled<GameObject>):Made {
		const world = this._host.world;
		const terrain = world.terrain;
		const house = at.asked.against?.thing ?? (at.asked.in ? findObject(world, at.asked.in) : undefined);
		const inside = house?.getComponent(Interior)?.bounds;
		const fence = house && this._laid.get(idOf(house));
		if (fence?.isWall && kind === 'door') {
			return this.raise(id, idOf(house!), at);
		}
		if (!inside) {
			return { ok: false, reason: `put a ${kind} in a house's wall: against=[House, side]` };
		}
		const isWall = (tx:number, tz:number):boolean => terrain.tileAt({ tx, tz })?.def === 'wood_wall';
		const [lo, hi] = [terrain.tileCoordAt(inside.minX - CELL_SIZE, inside.minZ - CELL_SIZE), terrain.tileCoordAt(inside.maxX + CELL_SIZE / 2, inside.maxZ + CELL_SIZE / 2)];
		const [x, z] = at.point;
		const cell = tilesOf({ minTX: lo.tx, maxTX: hi.tx, minTZ: lo.tz, maxTZ: hi.tz })
			// A straight stretch of wall: walled on two opposite sides, not round a corner.
			.filter(({ tx, tz }) => isWall(tx, tz) && ((isWall(tx - 1, tz) && isWall(tx + 1, tz)) !== (isWall(tx, tz - 1) && isWall(tx, tz + 1))))
			.map((c) => ({ c, d: Math.hypot(terrain.tileCenter(c).x - x!, terrain.tileCenter(c).z - z!) }))
			.sort((a, b) => a.d - b.d)[0]?.c;
		if (!cell) {
			return { ok: false, reason: (name) => `${name(idOf(house!))} has no wall left there for a ${kind}` };
		}
		const was = terrain.tileAt(cell)!;
		// A wall running east and west takes its door turned on the other axis.
		const axis = isWall(cell.tx - 1, cell.tz) ? 'z' : 'x';
		const opening = kind === 'window' ? landChunk(0, 0, { def: 'window', height: 0, blocked: true }).tiles[0]! : landChunk(0, 0, { def: 'plank', height: 0 }).tiles[0]!;
		terrain.setTile(cell, opening);
		const door = kind === 'door' ? this.spawnDoor('door', id, cell, axis) : undefined;
		const takeOut = ():void => {
			door?.undo?.();
			terrain.setTile(cell, was);
		};
		// A house it built takes it out with itself as it goes, and has it again where it is built again.
		const built = this._houses.get(idOf(house!));
		const center = terrain.tileCenter(cell);
		const kept:Opening | undefined = built && { kind, id, offset: [center.x - built.at.point[0]!, center.z - built.at.point[1]!], takeOut };
		if (kept) {
			built!.openings.push(kept);
		}
		return { ok: true, undo: () => {
			if (kept) {
				built!.openings.splice(built!.openings.indexOf(kept), 1);
			}
			takeOut();
		} };
	}

	/** The fences joined to fence `name`, itself first: a side each, as a small model draws a pen. */
	private joinedTo(name:string):[string, Laid][] {
		const out:[string, Laid][] = [[name, this._laid.get(name)!]];
		const rest = [...this._laid].filter(([id, { isWall, tile }]) => id !== name && isWall && TERRAIN[tile.def].thin);
		for (const [, { cells }] of out) {
			for (const other of [...rest]) {
				if (other[1].cells.some((a) => cells.some((b) => Math.abs(a.tx - b.tx) + Math.abs(a.tz - b.tz) <= 1))) {
					out.push(other);
					rest.splice(rest.indexOf(other), 1);
				}
			}
		}
		return out;
	}

	/**
	 * A door called `id` in fence `name`, which closes a rectangle with those joined to it: they become a house by its name,
	 * floored and roofed, what stands in it left there, the door in the middle of the side asked for, else nearest `at`.
	 */
	private raise(id:string, name:string, at:Settled<GameObject>):Made {
		const terrain = this._host.world.terrain;
		const fences = this.joinedTo(name);
		const cells = new Map(fences.flatMap(([, fence]) => fence.cells).map((cell) => [gridKey(cell.tx, cell.tz), cell]));
		const box = boundsOfTiles([...cells.values()]);
		const isEdge = ({ tx, tz }:TileCoord):boolean => tx === box.minTX || tx === box.maxTX || tz === box.minTZ || tz === box.maxTZ;
		const isCorner = ({ tx, tz }:TileCoord):boolean => (tx === box.minTX || tx === box.maxTX) && (tz === box.minTZ || tz === box.maxTZ);
		const ring = tilesOf(box).filter(isEdge);
		const [w, d] = [box.maxTX - box.minTX + 1, box.maxTZ - box.minTZ + 1];
		if (Math.min(w, d) < 3 || ring.length !== cells.size || ![...cells.values()].every((cell) => isEdge(cell) && terrain.tileAt(cell)?.def === 'wood_wall')) {
			return { ok: false, reason: (called) => `${called(name)} is no house's walls: those are a Fence that closes a rectangle, with no gap or Gate` };
		}
		// The kit finds a house from its door within one chunk.
		const past = (min:number, max:number):number => Math.max(0, max - (Math.floor(min / CHUNK_SIZE) + 1) * CHUNK_SIZE + 1);
		const [west, north] = [past(box.minTX, box.maxTX), past(box.minTZ, box.maxTZ)];
		if (west > 0 || north > 0) {
			const ways = [west > 0 ? `${west} west` : '', north > 0 ? `${north} north` : ''].filter(Boolean).join(' and ');
			return { ok: false, reason: w > CHUNK_SIZE || d > CHUNK_SIZE ? `a house is at most ${CHUNK_SIZE} cells across` : (called) => `${called(name)} cannot be roofed where it is: build it ${ways}` };
		}
		const [first, last] = [terrain.tileCenter({ tx: box.minTX, tz: box.minTZ }), terrain.tileCenter({ tx: box.maxTX, tz: box.maxTZ })];
		const point = [(first.x + last.x) / 2, (first.z + last.z) / 2];
		const side = SIDES.find((word) => word === at.asked.against?.side);
		const { x, z } = side ? { x: point[0]! + SIDE_OFFSETS[side].tx * w, z: point[1]! + SIDE_OFFSETS[side].tz * d } : { x: at.point[0]!, z: at.point[1]! };
		const away = (cell:TileCoord):number => Math.hypot(terrain.tileCenter(cell).x - x, terrain.tileCenter(cell).z - z);
		const cell = ring.filter((c) => !isCorner(c)).sort((a, b) => away(a) - away(b))[0]!;
		const facing = cell.tz === box.maxTZ ? [0, 1] : cell.tz === box.minTZ ? [0, -1] : cell.tx === box.maxTX ? [1, 0] : [-1, 0];
		const center = terrain.tileCenter(cell);
		fences.forEach(([, fence]) => fence.undo());
		const layAgain = ():void => fences.forEach(([called, fence]) => this.lay(called, fence));
		const made = this.house(name, { point, facing }, w, d, { id, offset: [center.x - point[0]!, center.z - point[1]!] });
		if (!made.ok) {
			layAgain();
			return made;
		}
		return { ok: true, undo: () => {
			made.undo?.();
			layAgain();
		} };
	}

	/** A gate called `id` in the wall cell at `at`, or the one nearest it (put against a wall's side, it stands outside it): open ground under it, and a gate across the wall's line. */
	private buildGate(id:string, at:Settled<GameObject>):Made {
		const world = this._host.world;
		const asked = world.terrain.tileCoordAt(at.point[0]!, at.point[1]!);
		const away = ({ tx, tz }:TileCoord):number => Math.hypot(tx - asked.tx, tz - asked.tz);
		const wall = at.asked.against?.thing && this._laid.get(idOf(at.asked.against.thing));
		const near = wall?.isWall ? wall.cells : tilesOf({ minTX: asked.tx - GATE_REACH, maxTX: asked.tx + GATE_REACH, minTZ: asked.tz - GATE_REACH, maxTZ: asked.tz + GATE_REACH }).filter((c) => this.wallAt(c) !== undefined);
		const cell = [...near].sort((a, b) => away(a) - away(b))[0] ?? asked;
		const was = world.terrain.tileAt(cell);
		if (!was || (this.wallAt(cell) === undefined && was.def !== 'wall')) {
			return { ok: false, reason: 'a Gate goes in a wall: against=[Wall, side]' };
		}
		const blocked = (tx:number, tz:number):boolean => !!world.terrain.tileAt({ tx, tz })?.blocked;
		// Across a wall running east and west, the gate turns on the other axis.
		const axis = blocked(cell.tx - 1, cell.tz) || blocked(cell.tx + 1, cell.tz) ? 'z' : 'x';
		const paving = BUILT_KINDS.Paving!.land!;
		world.terrain.setTile(cell, paving);
		const gate = this.spawnDoor('gate', id, cell, axis);
		return { ...gate, undo: () => {
			gate.undo?.();
			if (world.terrain.tileAt(cell) === paving) {
				world.terrain.setTile(cell, was);
			}
		} };
	}

	/** House `id` built (`buildHouse`), and kept by its name, so it can be moved and taken away whole. */
	private house(id:string, at:Pose, width:number, depth:number, door?:FrontDoor):Made {
		const made = this.buildHouse(id, at, width, depth, door);
		if (!made.ok) {
			return made;
		}
		const openings:Opening[] = [];
		const undo = ():void => {
			openings.slice().reverse().forEach(({ takeOut }) => takeOut());
			made.undo?.();
			this._houses.delete(id);
		};
		// Where it really stands: its chunk may have slid it.
		this._houses.set(id, { at: { ...at, point: made.point }, width, depth, undo, openings, door });
		return { ok: true, undo };
	}

	/** House `was`, taken down, built again as `id` at `at`, with the windows and doors put in it since, turned with it. */
	private rebuild(id:string, was:House, at:Pose):Made {
		const turned = this.turned(was.at, at);
		const made = this.house(id, at, was.width, was.depth, was.door && { id: was.door.id, offset: turned(was.door.offset) });
		const go = findObject(this._host.world, id);
		if (made.ok && go) {
			const [mx, mz] = this._houses.get(id)!.at.point;
			was.openings.forEach(({ kind, id: opening, offset }) => {
				const [x, z] = turned(offset);
				this.buildOpening(kind, opening, { point: [mx! + x, mz! + z], asked: { against: { thing: go } } } as Settled<GameObject>);
			});
		}
		return made;
	}

	/** An offset as it lies once what faced as `from` does faces as `to` does. */
	private turned(from:Pose, to:Pose):(offset:readonly [number, number])=>[number, number] {
		const [a, b] = [stepOf(from.facing), stepOf(to.facing)];
		const [cos, sin] = [a.tx * b.tx + a.tz * b.tz, a.tx * b.tz - a.tz * b.tx];
		return ([x, z]) => [x * cos - z * sin, x * sin + z * cos];
	}

	/** The trees planted and, but with `keepsThings`, the things put down in `area`, gone to make room. Gives what puts them back. */
	private makeRoom(area:TileRect, keepsThings:boolean):()=>void {
		const world = this._host.world;
		const terrain = world.terrain;
		const isIn = (x:number, z:number):boolean => {
			const { tx, tz } = terrain.tileCoordAt(x, z);
			return tx >= area.minTX && tx <= area.maxTX && tz >= area.minTZ && tz <= area.maxTZ;
		};
		const putBack:(()=>void)[] = [];
		for (const chunk of terrain.chunks) {
			for (const ent of chunk.entities.filter((e) => e.def === 'tree')) {
				const { x, z } = chunk.worldCellCenter(ent.localX, ent.localZ);
				if (isIn(x, z)) {
					const go = world.objects.find((o) => (ent.name ? o.id === ent.name : o.name === 'tree') && Math.hypot(o.transform.position.x - x, o.transform.position.z - z) < CELL_SIZE / 2);
					const plant = terrain.removeEntity(chunk, ent);
					if (go) {
						world.remove(go);
					}
					putBack.push(() => {
						plant();
						if (go) {
							world.add(go);
						}
					});
				}
			}
		}
		for (const spot of keepsThings ? [] : terrain.plan.props.filter((p) => p.name !== undefined && isIn(p.x, p.z))) {
			const back = terrain.removeProp(propKey(spot));
			if (back) {
				putBack.push(back);
			}
		}
		return () => putBack.reverse().forEach((back) => back());
	}

	/**
	 * A wooden house called `id`, `width` by `depth` cells around `at` (inside one chunk, the walls' ring included): a plank
	 * floor, thin walls round it, and its door in the middle of the side it faces, or `front`, where what stands inside stays;
	 * the kit roofs it, as a map's.
	 */
	private buildHouse(id:string, at:Pose, width:number, depth:number, front?:FrontDoor):Made & { point:number[] } {
		const world = this._host.world;
		const terrain = world.terrain;
		const [w, d] = [Math.min(CHUNK_SIZE, Math.max(3, width)), Math.min(CHUNK_SIZE, Math.max(3, depth))];
		const area = areaAt(terrain, at.point, w, d);
		// Past the map's edge, its ground first.
		const ground = this.paint(area, () => undefined);
		const chunk = terrain.chunkAt(Math.floor((area.minTX + area.maxTX) / 2 / CHUNK_SIZE), Math.floor((area.minTZ + area.maxTZ) / 2 / CHUNK_SIZE));
		if (!chunk) {
			return { ok: false, reason: `that spot is off the map: ${DIG_HINT}`, point: at.point };
		}
		// Slid into its chunk whole: a house is found from its door within one chunk.
		const [lo, hi] = [{ tx: chunk.origin.cx * CHUNK_SIZE, tz: chunk.origin.cz * CHUNK_SIZE }, { tx: (chunk.origin.cx + 1) * CHUNK_SIZE - 1, tz: (chunk.origin.cz + 1) * CHUNK_SIZE - 1 }];
		const [sx, sz] = [Math.max(lo.tx - area.minTX, 0) - Math.max(area.maxTX - hi.tx, 0), Math.max(lo.tz - area.minTZ, 0) - Math.max(area.maxTZ - hi.tz, 0)];
		const box = { minTX: area.minTX + sx, maxTX: area.maxTX + sx, minTZ: area.minTZ + sz, maxTZ: area.maxTZ + sz };
		// Never over another house, nor wall to wall with one.
		const taken = this.houseIn({ minTX: box.minTX - 1, maxTX: box.maxTX + 1, minTZ: box.minTZ - 1, maxTZ: box.maxTZ + 1 });
		if (taken) {
			ground.undo?.();
			const fence = tilesOf({ minTX: box.minTX - 1, maxTX: box.maxTX + 1, minTZ: box.minTZ - 1, maxTZ: box.maxTZ + 1 }).map((cell) => this.wallAt(cell)).find((name) => name !== undefined);
			return { ok: false, reason: fence === undefined ? taken : (name) => `${name(fence)} stands there: a Door put against=[${name(fence)}, side] makes it a house`, point: at.point };
		}
		const step = stepOf(at.facing);
		const doorID = front?.id ?? `${id}Door`;
		const door = front ? terrain.tileCoordAt(at.point[0]! + front.offset[0], at.point[1]! + front.offset[1]) : {
			tx: step.tx === 0 ? Math.floor((box.minTX + box.maxTX) / 2) : step.tx > 0 ? box.maxTX : box.minTX,
			tz: step.tz === 0 ? Math.floor((box.minTZ + box.maxTZ) / 2) : step.tz > 0 ? box.maxTZ : box.minTZ,
		};
		const [plank, wall] = [landChunk(0, 0, { def: 'plank', height: 0 }).tiles[0]!, BUILT_KINDS.Fence!.land!];
		const isRing = ({ tx, tz }:TileCoord):boolean => tx === box.minTX || tx === box.maxTX || tz === box.minTZ || tz === box.maxTZ;
		// The woods a pace round it cleared, so it stands in a clearing one can walk round, not in the trees.
		const yard = this.paint({ minTX: box.minTX - 1, maxTX: box.maxTX + 1, minTZ: box.minTZ - 1, maxTZ: box.maxTZ + 1 }, (cell) => (terrain.tileAt(cell)?.def === 'forest' ? GRASS : undefined));
		const round = { minTX: box.minTX - 1, maxTX: box.maxTX + 1, minTZ: box.minTZ - 1, maxTZ: box.maxTZ + 1 };
		const putBack = this.makeRoom(round, !!front);
		// And a path from there to the map's own ground, one cell wide: the forest stays.
		const path:[TileCoord, Tile][] = [];
		this.openWay(round, (cell) => {
			path.push([cell, terrain.tileAt(cell)!]);
			terrain.setTile(cell, GRASS);
		}, 1);
		const floor = this.paint(box, (cell) => (isRing(cell) && !(cell.tx === door.tx && cell.tz === door.tz) ? wall : plank));
		// A door in a wall running east and west turns on the other axis.
		const made = this.spawnDoor('door', doorID, door, step.tz !== 0 ? 'z' : 'x');
		const building = findBuildings([chunk]).find((b) => b.door.name === doorID);
		const home = building && spawnHouse(world, chunk, { ...building, name: id });
		if (home) {
			// Its furniture came with its door, before there was a house to be called after.
			const { bounds } = home.getComponent(Interior)!;
			const named = new Set(terrain.plan.props.filter((spot) => spot.name !== undefined).map((spot) => FURNITURE + propKey(spot)));
			world.objects.filter((go) => go.name.startsWith(FURNITURE) && !named.has(go.name) && inBounds(bounds, go.transform.position.x, go.transform.position.z)).forEach((go) => world.remove(go));
			syncFurniture(world);
		}
		const [first, last] = [terrain.tileCenter({ tx: box.minTX, tz: box.minTZ }), terrain.tileCenter({ tx: box.maxTX, tz: box.maxTZ })];
		return { ok: true, point: [(first.x + last.x) / 2, (first.z + last.z) / 2], undo: () => {
			if (home) {
				world.remove(home);
			}
			made.undo?.();
			floor.undo?.();
			path.reverse().forEach(([cell, tile]) => terrain.setTile(cell, tile));
			putBack();
			yard.undo?.();
			ground.undo?.();
		} };
	}

	/** A door of legend `def` (`door`, `gate`) called `id` in `cell`, turning on `axis`, as a map's glyph is. */
	private spawnDoor(def:string, id:string, cell:TileCoord, axis:'x' | 'z'):Made {
		const world = this._host.world;
		const chunk = world.terrain.chunkAt(Math.floor(cell.tx / CHUNK_SIZE), Math.floor(cell.tz / CHUNK_SIZE));
		if (!chunk) {
			return { ok: false, reason: `that spot is off the map: ${DIG_HINT}` };
		}
		const ent = { def, glyph: '', localX: cell.tx - chunk.origin.cx * CHUNK_SIZE, localZ: cell.tz - chunk.origin.cz * CHUNK_SIZE, name: id, axis, locked: false };
		const takeOut = world.terrain.addEntity(chunk, ent);
		THINGS.find((thing) => thing.defs.includes(def))!.spawn(world, chunk, [ent]);
		const go = world.findNamed(id);
		if (go) {
			go.recipe = undefined;
		}
		return { ok: true, undo: () => {
			if (go) {
				world.remove(go);
			}
			takeOut();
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

	/** Items lying about are the world's to save: carried off, eaten or dropped since, the journal would make them again. */
	public isSavedByGame({ verb, args }:BuildStep):boolean {
		const isItem = (id:unknown):boolean => !!findObject(this._host.world, String(id))?.getComponent(Item);
		const isInside = typeof args.in === 'string' && !!findObject(this._host.world, args.in)?.getComponent(Container);
		return verb === 'spawn' ? !!this._kinds[String(args.kind)]?.isItem && !isInside : (verb === 'move' || verb === 'copy') && isItem(args.thing);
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

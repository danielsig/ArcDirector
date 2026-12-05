import { ChunkBound, Component, GameObject, gridKey, inBounds, SIDE_OFFSETS, yawToward, type Bounds, type Side, type TileCoord } from '@arc-director/kindling';
import { Border, On, pascalCase, PersonaPart, type BuildStep, type GroundFacts, type LandArea, type LandPlan, type LandSample, type Outcome, type CharacterKind, type CharacterTemplate, type Dial, type Made, type NamingText, type PlaceRow, type Pose, type RoomSpec, type Settled, type Spot, type StepArg, type ThingKind, type Worldbuilding } from 'arc-director';
import { heldMesh } from '../characters/HeldProps';
import { DemoMeshRenderer } from '../engine/demo-mesh-renderer';
import { BoxCollider, HumanBody, idOf, Named } from '../engine/components';
import { CAMPFIRE_ACROSS } from '../kit/campfire/campfire';
import { FURNITURE, Prop, propWord, syncFurniture } from '../kit/furniture/furniture';
import { onWall, PROP_FOOTPRINT, PROP_IDS, propKey, WALL_MOUNTED, type PropID } from '../kit/props/dressing-plan';
import { CHEST_SIZE } from '../kit/chests/chest';
import { Door } from '../kit/door/door';
import { findBuildings } from '../kit/houses/buildings';
import { spawnHouse } from '../kit/houses/house';
import { buildingOfDoor, Interior, sidePast } from '../kit/houses/interior';
import { PILLAR_ACROSS } from '../kit/pillars/pillar';
import { canStandOn, sensesOf, type Sense } from '../kit/thing';
import { straightRun } from '../kit/walls/thin-wall';
import { THINGS } from '../kit/thing-registry';
import { STANDING_TORCH_ACROSS } from '../kit/torches/torch';
import { getDef, worthOf } from '../items/defs';
import { instantiateDef, type ItemInstance } from '../items/instance';
import { Container, Item } from '../items/item-components';
import { ITEM_SIZE } from '../world/spawn-item';
import { spawnNPC } from '../world/spawn';
import { CELL_SIZE, CHUNK_SIZE, TILE_HEIGHT } from '../world/constants';
import { decodeGlyphChunk, tileOf, type TerrainLegend } from '../world/decode-glyph-chunk';
import { TERRAIN } from '../world/terrain-kinds';
import { landOf, type Surface } from '../kit/land/land';
import type { DemoChunk, Tile } from '../world/demo-chunk';
import { BEYOND, type BeyondLand, type GlyphTerrain } from '../world/GlyphTerrain';
import { BOW, SWORD } from '../scenes/scene';
import { GAME_VERBS } from './game-verbs';
import type { GameHost } from './adapter';
import type { FightRole } from './fight';
import type { CharacterCtx } from './game-types';
import { freeSpot, type Footprint } from './free-spot';
import { findObject } from './names';
import { CLIFFTOP, LAND_KINDS, PAVING } from './land-kinds';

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
	equip?:readonly string[];
	hp?:number;
	/** What it leaves where it falls, by item def. */
	drops?:readonly string[];
}

/** What monsters drop, by item def. */
const DROPS = ['bone_shard', 'ghoul_claw', 'grave_crown'];

/** A guild's receptionist: what she may do, and how she does it; her duties stay as they are, so she never revises her goals. */
const RECEPTIONIST:Partial<PersonKind> = {
	mind: { skipStrategic: true },
	kit: { verbs: [...GAME_VERBS, 'offer', 'sit', 'tag', 'quest', 'drop_quest'] },
	memories: [{ tags: ['backstory', 'duties'], pinned: true, text: [
		'I keep the guild counter, and go back to it after every errand.',
		'Someone who wants to join and says what they can do: I welcome them, and tag them with the name of the guild.',
		'Someone who wants a quest posted: I ask what is to be done and what it pays, and offer to take that and the fee of 5 gold. Once I have both, not before, I post the quest on the board, and its ending pays from me.',
		`What monsters drop I buy for what it is worth: ${DROPS.map((def) => `${getDef(def).name} ${worthOf(def)} gold`).join(', ')}.`,
	].join(' ') }],
};

/** The two bodies of a kind, in the order of its `models`. */
const GENDERS = ['male', 'female'];
const GENDER = { gender: { kind: 'string?', names: GENDERS } } as const;

/** What a person's spawn may say of them. */
const PERSON_PARTS = [PersonaPart.Role, PersonaPart.Traits, PersonaPart.Backstory, PersonaPart.Carrying];

/** What a monster does of itself: it goes for whoever is near that is no monster, until none is left there. */
const HUNT = { name: 'hunt', watch: 'some(others.filter(u => !(u is "Monster")).nearby(9))', arc: 'loop { attack() }', pinned: true } as const;

/** A person that fights as `role`; a `Monster` hunts. */
const fighter = (role:FightRole, hp:number, equip:readonly string[] = []):Partial<PersonKind> => ({ tags: [role], hp, equip });
const monster = (hp:number, drop:string, equip:readonly string[] = []):Partial<PersonKind> => ({ ...fighter('Blade', hp, equip), tags: ['Blade', 'Monster'], laws: [HUNT], drops: [drop] });

/** People a gamemaster can put in the world, each thinking for itself. */
const PERSON_KINDS:Readonly<Record<string, PersonKind>> = Object.fromEntries(([
	['Villager', 'a man or woman of the village', ['VillagerMale', 'VillagerFemale']],
	['Knight', 'a knight in armor, with a sword', ['KnightMale', 'KnightFemale'], fighter('Knight', 20, SWORD)],
	['Merchant', 'a trader', ['Merchant']],
	['Blacksmith', 'works iron at a forge', ['Blacksmith']],
	['Receptionist', 'a woman at a guild counter: registers members, posts quests on its board for a fee, buys what monsters drop', ['VillagerFemale'], RECEPTIONIST],
	['Scout', 'quick and light, with a bow', ['Scout'], fighter('Archer', 12, BOW)],
	['Rogue', 'a thief or a spy', ['Rogue'], fighter('Blade', 14)],
	['Mage', 'a robed spellcaster with a staff', ['Robe', 'Sorceress'], fighter('Healer', 12, ['shaman_staff'])],
	['Witch', 'a witch of the woods', ['Witch'], fighter('Witch', 12)],
	['Shaman', 'a healer and seer', ['Shaman'], fighter('Healer', 12, ['shaman_staff'])],
	['Skeleton', 'a monster: a risen dead warrior; it attacks whoever comes near', ['SkeletonWarrior'], monster(8, 'bone_shard', SWORD)],
	['Ghoul', 'a monster: a hungry dead thing; it attacks whoever comes near', ['Ghoul'], monster(14, 'ghoul_claw')],
	['SkeletonKing', 'a monster: the dead king, far stronger than the rest; it attacks whoever comes near', ['SkeletonKing'], monster(36, 'grave_crown', SWORD)],
] as [name:string, help:string, models:string[], fights?:Partial<PersonKind>][]).map(([name, help, models, fights]):[string, PersonKind] => [name, {
	type: 'character',
	mind: {},
	identity: { role: name.toLowerCase() },
	varies: PERSON_PARTS,
	help,
	models,
	hp: 8,
	// A man's body, then a woman's.
	...models.length === 2 ? { params: GENDER } : {},
	...fights,
}]).concat([[
	// No mind.
	'Extra',
	{ type: 'character', identity: { role: 'extra' }, varies: [PersonaPart.Role], help: 'a person with no mind of its own, who stands where it is put', models: ['VillagerMale', 'VillagerFemale'], params: GENDER },
]]));

/** How far round it a gate clears the woods (cells). */
const GATE_CLEAR = 4;

/** How deep a sword stuck in a stone stands in it (m). */
const STUCK_DEPTH = 0.15;

/** Draws item `go` as `meshID`, which a load makes it as too. */
function showItem(go:GameObject, meshID:string):void {
	go.getComponent(DemoMeshRenderer)!.meshID = meshID;
	Object.assign((go.recipe as { item:ItemInstance }).item, { meshID });
}

/** Dressing props a gamemaster does not put down alone: they hang on a wall or lie on a table. */
const UNSPAWNED_PROPS = new Set<PropID>(['curtains', 'wallShelf', 'shelf', 'plate']);

/** A window or a door put in a house's wall, or a gate in a wall: what it is called, what it is `within`, where from its middle, and what takes it out. */
interface Opening {
	kind:'window' | 'door' | 'gate';
	id:string;
	within?:string;
	offset:readonly [number, number];
	undo:()=>void;
}

/** A house it built: where it stands and how big, what was in its walls as it was taken down, and what takes it down. */
interface House {
	at:Pose;
	width:number;
	depth:number;
	openings?:readonly Opening[];
	/** Its front door, when that is not the one the house makes in the middle of the side it faces. */
	door?:FrontDoor;
	undo:()=>void;
}

/** A change made, and what takes it back. */
type Undoable = Made & Required<Pick<Made, 'undo'>>;

/** Where something goes, with what its step asked of the spot when a step placed it. */
interface Placed extends Pose {
	asked?:Settled<GameObject>['asked'];
}

/** Something it built: what takes it away, puts it where it was again, and puts it elsewhere. */
interface Built {
	undo:()=>void;
	again:()=>void;
	to?:(at:Placed)=>Made;
}

/** A front door by name, and where from the house's middle. */
interface FrontDoor {
	id:string;
	offset:readonly [number, number];
}

/** The name of a place it made, seen as `word`: a wall, a wood, a clearing. */
class Ground extends Component {
	public word = '';
	public note:string | undefined;
	public isForBuilders = false;

	public sense():Sense {
		return { tags: [this.word], ...this.note ? { note: this.note } : {}, ...this.isForBuilders ? { isForBuilders: true } : {}, examine: (name) => `${name} is ${/^[aeiou]/.test(this.word) ? 'an' : 'a'} ${this.word}.` };
	}
}

/** Ground or a wall it laid, by its name: its cells, what they became, the gates that were in it as it was taken up, and what takes it back. */
interface Laid {
	openings?:readonly Opening[];
	cells:readonly TileCoord[];
	tile:Tile;
	/** What it is seen as: `wall`, `woods`. */
	word:string;
	isWall:boolean;
	/** The map's own, not laid by anyone. */
	isMap?:boolean;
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

const AREA = { width: 'number?', depth: 'number?' } as const;

/** What every kind of ground is. */
const GROUND = {
	type: 'thing',
	runsThrough: true,
	params: { ...AREA, shape: { kind: 'string?', names: ['round', 'oval', 'ring'] }, radius: 'number?' },
	meanings: { shape: 'the outline of ground: round is a disc, ring only its rim, 2 cells thick, both with radius= (oval with width and depth; with no shape, a rectangle)', radius: 'how many paces a shape reaches from its middle' },
	examples: ['spawn(Woods, shape=round, from=Well, toward=east, distance=8, radius=3)'],
} as const;

/** Ground and buildings, made of the map's own tiles. */
const BUILT_KINDS:Readonly<Record<string, DemoKind>> = {
	Pond: { ...GROUND, def: 'water', land: BEYOND.water, help: 'water, width by depth cells, or shape=round, oval or ring with radius; clears woods' },
	Woods: { ...GROUND, def: 'forest', land: BEYOND.forest, help: 'woods too thick to walk into, width by depth cells, or shape=round, oval or ring with radius' },
	Meadow: { ...GROUND, def: 'grass', land: BEYOND.meadow, help: 'open grass, width by depth cells, or shape=round, oval or ring with radius; clears woods' },
	Sand: { ...GROUND, def: 'sand', land: tileOf({ def: 'sand', height: 0 }), help: 'a sandy beach, width by depth cells, or shape=round, oval or ring with radius; clears woods' },
	Paving: { ...GROUND, def: 'floor', land: tileOf({ def: 'floor', height: 0 }), help: 'a stone floor, width by depth cells, or shape=round, oval or ring with radius; clears woods' },
	Wall: { type: 'thing', runsThrough: true, def: 'wall', build: 'wall', land: tileOf({ def: 'wall', height: 1 }), help: 'a stone wall, straight from each point to the next' },
	Fence: { type: 'thing', runsThrough: true, def: 'wood_wall', build: 'wall', land: tileOf({ def: 'wood_wall', height: 0, blocked: true }), help: 'a thin wooden wall, as a house\'s, straight from each point to the next; closed in a rectangle, with a Door in it, it becomes a house with a roof' },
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

/** How many cells from where it is put a house finds a free spot. */
const HOUSE_REACH = 16;

/** How far inside a wall's line still counts as put against that wall. */
const SIDE_SLACK = 0.1;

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

/** What ground `tile` is, as the gamemaster reads it: `woods`, `meadow`, `water`. */
function groundWord(tile:Tile | undefined):string {
	const { surface } = landOf(tile, 'meadow');
	return surface === 'forest' ? 'woods' : surface;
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

/** `area` and a cell round it. */
function roundOf(area:TileRect):TileRect {
	return { minTX: area.minTX - 1, maxTX: area.maxTX + 1, minTZ: area.minTZ - 1, maxTZ: area.maxTZ + 1 };
}

/** A size in cells as it is given, `or` with none. */
function cellsOf(value:unknown, or:number):number {
	return Math.max(1, Math.round(Number(value ?? or) || or));
}

/**
 * The cells of {@link GROUND} around `point`: `width` by `depth`, else a shape of its `radius` (or `paces`), as many whole
 * paces each way from the cell in its middle: 9 across for 4, and for 4.5.
 */
function groundAt(terrain:GlyphTerrain, point:readonly number[], { width, depth, shape, radius }:Readonly<Record<string, unknown>>, paces = 0):TileCoord[] {
	const isRound = !!shape || Number(radius) > 0;
	const reach = isRound ? Number(radius) || paces : 0;
	const across = reach > 0 ? Math.floor(reach) * 2 + 1 : 6;
	const [w, d] = [cellsOf(width || (isRound && depth), across), cellsOf(depth || (isRound && width), across)];
	const area = areaAt(terrain, point, w, d);
	const rim = Math.min(w, d) > 5 ? 2 : 1;
	const isIn = ({ tx, tz }:TileCoord, less = 0):boolean => Math.min(w, d) > less * 2 && Math.hypot((tx + 0.5 - area.minTX - w / 2) / (w / 2 - less), (tz + 0.5 - area.minTZ - d / 2) / (d / 2 - less)) <= 1;
	return tilesOf(area).filter((at) => !isRound || (isIn(at) && !(shape === 'ring' && isIn(at, rim))));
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

/** `at`, facing as `was` does if it faces no way. */
function facingOr(at:Pose, was:Pose):Pose {
	return { ...at, facing: at.facing ?? was.facing };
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
const GRASS = BEYOND.meadow;

/** Tiles across a road between zones. */
const ROAD_WIDTH = 3;

/** Paces from a point the land is read out to, each pace of the eight compass ways, for its facts: one height there is `flat`, water there a `coast`. */
const FACT_REACH = 12;

const PLANK = tileOf({ def: 'plank', height: 0 });

const WINDOW_TILE = tileOf({ def: 'window', height: 0, blocked: true });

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
	/** Each house it built by its name: where and how big, and what takes it down again (its tiles, door and roof). */
	private readonly _houses = new Map<string, House>();
	/** The windows, doors and gates it put in walls, by name. */
	private readonly _openings = new Map<string, Opening>();
	/** The ground and the walls it laid, by name. */
	private readonly _laid = new Map<string, Laid>();
	/** The land under each cell of what it laid (by `gridKey`). */
	private readonly _under = new Map<number, Tile>();
	/** The ground under each cell the land plan drew (by `gridKey`). */
	private readonly _underLand = new Map<number, Tile>();

	private readonly _templates:Readonly<Record<string, CharacterTemplate<CharacterCtx>>>;

	constructor(host:GameHost, items:readonly string[] = [], templates:Readonly<Record<string, CharacterTemplate<CharacterCtx>>> = {}) {
		this._host = host;
		this._templates = templates;
		const itemKinds = items.map((def):[string, DemoKind] => [pascalCase(getDef(def).name), { type: 'thing', def, isItem: true, ...getDef(def).components.Blade ? { help: 'in= a Boulder stands it upright in the stone' } : {}, shapes: [{ type: 'box', extent: [ITEM_SIZE, ITEM_SIZE] }] }]);
		const propKinds = PROP_IDS.filter((prop) => !UNSPAWNED_PROPS.has(prop)).map((prop):[string, DemoKind] => {
			const foot = PROP_FOOTPRINT[prop];
			return [propWord(prop), { type: 'thing', def: prop, prop, ...foot ? { shapes: [foot.round ? { type: 'sphere', radius: foot.w / 2 } : { type: 'box', extent: [foot.w, foot.d] }] } : {} }];
		});
		this._kinds = { ...THING_KINDS, ...BUILT_KINDS, ...Object.fromEntries(propKinds), ...Object.fromEntries(itemKinds) };
		this.nameWoods();
	}

	/** The map's own woods, as ground it laid over grass is: by name, to be taken away. */
	private nameWoods():void {
		const terrain = this._host.world.terrain;
		const cells = terrain.chunks.flatMap((chunk) => chunk.tiles.flatMap((tile, i) => (tile.def === 'forest' && tile.height === 0 ? [tileOfChunk(chunk.origin.cx, chunk.origin.cz, i)] : [])));
		if (cells.length > 0) {
			cells.forEach(({ tx, tz }) => this._under.set(gridKey(tx, tz), GRASS));
			this.lay('Woods', { cells, tile: BEYOND.forest, word: 'woods', isWall: false, isMap: true });
		}
	}

	/** The sides of the map `cells` run along, as sight says them: `all round`, `north and east edge`. */
	private edgesOf(cells:readonly TileCoord[]):string | undefined {
		const map = tileBounds(this._host.world.terrain);
		const at:Readonly<Record<Side, (cell:TileCoord)=>boolean>> = { north: ({ tz }) => tz === map.minTZ, south: ({ tz }) => tz === map.maxTZ, east: ({ tx }) => tx === map.maxTX, west: ({ tx }) => tx === map.minTX };
		const sides = SIDES.filter((side) => cells.filter(at[side]).length > 2);
		return sides.length === SIDES.length ? 'all round' : sides.length > 0 ? `${sides.join(' and ')} edge` : undefined;
	}

	public getKinds():Readonly<Record<string, DemoKind | PersonKind>> {
		return { ...this._kinds, ...PERSON_KINDS };
	}

	public getTemplates():Readonly<Record<string, CharacterTemplate<CharacterCtx>>> {
		return this._templates;
	}

	/** A character's body called `id` at `at`, one of `kind`'s models picked by `seed`; the library adds the character. */
	private spawnPerson(kind:PersonKind, id:string, at:Pose, seed:number, gender?:StepArg):Made {
		const world = this._host.world;
		const go = spawnNPC(world, { id, meshID: kind.models[gender === undefined ? seed % kind.models.length : GENDERS.indexOf(String(gender))] ?? kind.models[0]!, cell: [0, 0], equip: kind.equip && [...kind.equip], hp: kind.hp, evasive: !kind.tags?.includes('Monster'), drops: kind.drops && [...kind.drops] });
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
				terrain.setBeyond(side, value as BeyondLand);
				const putBack = this.repaint(side);
				return { ok: true, undo: () => {
					terrain.setBeyond(side, before);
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
		const now:[TileCoord, Tile][] = [];
		for (const chunk of terrain.chunks.filter((c) => c.id.startsWith(DUG))) {
			chunk.tiles.forEach((tile, i) => {
				const at = tileOfChunk(chunk.origin.cx, chunk.origin.cz, i);
				const land = sideOf(map, at) === side && !this._cleared.has(gridKey(at.tx, at.tz)) ? outskirtTile(terrain, map, at) : undefined;
				if (land && land !== tile) {
					was.push([at, tile]);
					now.push([at, land]);
				}
			});
		}
		terrain.setTiles(now);
		return () => terrain.setTiles(was);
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
		return `${groundWord(this.landAt(point))}${terrain.tileAt(terrain.tileCoordAt(point[0]!, point[1]!)) ? '' : ' past the map\'s edge'}`;
	}

	/**
	 * What the land plan reads of the ground at `point`: its height; `flat` where all the land round it out to the
	 * {@link FACT_REACH} is one height and it is no water; its ground (`woods`, `meadow`, `water`); and
	 * `coast` where it is land with water that near.
	 */
	public getGroundFacts([x, z]:readonly number[]):GroundFacts {
		const here = this.landAt([x!, z!]);
		const round = Array.from({ length: FACT_REACH }, (none, i) => i + 1).flatMap((r) => [[r, 0], [-r, 0], [0, r], [0, -r], [r, r], [r, -r], [-r, r], [-r, -r]].map(([dx, dz]) => this.landAt([x! + dx!, z! + dz!])));
		const isWater = (tile:Tile | undefined):boolean => groundWord(tile) === 'water';
		// The land's own height: a wall built on it is no hill.
		const heightOf = (tile:Tile | undefined):number => landOf(tile, 'meadow').height;
		const isFlat = !isWater(here) && round.every((tile) => heightOf(tile) === heightOf(here));
		return { height: heightOf(here), facts: [...isFlat ? ['flat'] : [], groundWord(here), ...!isWater(here) && round.some(isWater) ? ['coast'] : []] };
	}

	/** The tile at `point`, or past the map's edge the land drawn there. */
	private landAt([x, z]:readonly number[]):Tile | undefined {
		const terrain = this._host.world.terrain;
		const at = terrain.tileCoordAt(x!, z!);
		return terrain.tileAt(at) ?? outskirtTile(terrain, tileBounds(terrain), at);
	}

	/**
	 * The land plan drawn again over `area`: each tile what the plan says (a zone's ground, a grid's street, a border's
	 * wall, a road between zones, which goes through a border as a gate), raised the plan's levels above the ground it
	 * was before the plan drew there, else that ground. A raised or sunken edge is a cliff where its border is `cliff`
	 * and a stair elsewhere, as is each step between a hill's rings, and a road takes a stair up every step it crosses. Houses and what was built stay; the map
	 * grows to hold what is drawn.
	 */
	public land(area:LandArea, plan:LandPlan):Outcome {
		const terrain = this._host.world.terrain;
		const [from, to] = [area.min, area.max].map(([x, z]) => terrain.tileCoordAt(x!, z!));
		const rect = { minTX: from!.tx, maxTX: to!.tx, minTZ: from!.tz, maxTZ: to!.tz };
		const roads = new Set(plan.roads.flatMap((road) => cellsAlong(terrain, road.points, ROAD_WIDTH)).map(({ tx, tz }) => gridKey(tx, tz)));
		const samples = new Map<number, LandSample>();
		const sampleAt = ({ tx, tz }:TileCoord):LandSample => {
			const key = gridKey(tx, tz);
			const { x, z } = terrain.tileCenter({ tx, tz });
			return samples.get(key) ?? samples.set(key, plan.at([x, z])).get(key)!;
		};
		/** The border of the innermost zone holding `at` that has one and whose edge `at` is on. */
		const borderAt = (at:TileCoord, zone:string | undefined):string | undefined => {
			const held = zone === undefined ? undefined : plan.getZone(zone);
			const isEdge = (name:string):boolean => Object.values(SIDE_OFFSETS).some(({ tx, tz }) => !plan.isInside(sampleAt({ tx: at.tx + tx, tz: at.tz + tz }).zone, name));
			return !held ? undefined : held.border && isEdge(held.name) ? held.border : borderAt(at, held.in);
		};
		const tileFor = (at:TileCoord):Tile | undefined => {
			const sample = sampleAt(at);
			if (roads.has(gridKey(at.tx, at.tz))) {
				return PAVING;
			}
			const border = borderAt(at, sample.zone);
			if (border && border !== Border.Cliff) {
				return (border === 'fence' ? BUILT_KINDS.Fence : BUILT_KINDS.Wall).land;
			}
			const kind = sample.zone === undefined ? undefined : LAND_KINDS[sample.kind];
			return !kind ? undefined : sample.on === On.Road ? kind.streetTile ?? PAVING : kind.ground;
		};
		/** `tile` at `at`, raised to the plan's levels above the ground under it: a lawn off the ground line a clifftop. */
		const raised = (at:TileCoord, tile:Tile | undefined):Tile | undefined => {
			const { x, z } = terrain.tileCenter(at);
			const levels = landOf(this._underLand.get(gridKey(at.tx, at.tz)) ?? this.landAt([x, z]), 'meadow').height + sampleAt(at).height;
			if (!tile || levels === 0) {
				return tile;
			}
			const height = tile.height + levels;
			return { ...height !== 0 && TERRAIN[tile.def].lawn ? CLIFFTOP : tile, height };
		};
		const drawn = new Map(tilesOf(rect).filter((at) => !this.isHouse(at) && !this.laidAt(at).some(([, laid]) => !laid.isMap)).map((at):[number, [TileCoord, Tile | undefined]] => [gridKey(at.tx, at.tz), [at, raised(at, tileFor(at))]]));
		/** The tile `at` once drawn: the plan's, the ground under one it no longer draws, else what is there. */
		const drawnAt = (at:TileCoord):Tile | undefined => {
			const key = gridKey(at.tx, at.tz);
			return (drawn.has(key) ? drawn.get(key)![1] ?? this._underLand.get(key) : undefined) ?? terrain.tileAt(at);
		};
		/** A stair from `foot` up to `head`. */
		const stair = (head:number, foot:number):Tile => ({ ...tileOf({ def: 'stairs', height: head }), climb: { rise: (head - foot) * TILE_HEIGHT } });
		/**
		 * A stair at `tile` over the step to an open side: a road's over any step down, else the plan's own step but at a
		 * cliff, down to lower land, or up to the wild where the plan sinks land below it (the wild draws no stair of its own).
		 */
		const stairFor = (at:TileCoord, tile:Tile):Tile => {
			const isRoad = roads.has(gridKey(at.tx, at.tz));
			if (tile.blocked || (!isRoad && borderAt(at, sampleAt(at).zone) === Border.Cliff)) {
				return tile;
			}
			const sides = Object.values(SIDE_OFFSETS).map(({ tx, tz }) => ({ tx: at.tx + tx, tz: at.tz + tz })).flatMap((side):[TileCoord, Tile][] => {
				const next = drawnAt(side);
				return next && !next.blocked ? [[side, next]] : [];
			});
			const below = sides.find(([side, next]) => next.height < tile.height && (isRoad || sampleAt(side).height < sampleAt(at).height))?.[1];
			if (below) {
				return stair(tile.height, below.height);
			}
			const above = sides.find(([side, next]) => next.height > tile.height && sampleAt(side).zone === undefined && !roads.has(gridKey(side.tx, side.tz)) && sampleAt(side).height > sampleAt(at).height)?.[1];
			return above ? stair(above.height, tile.height) : tile;
		};
		const stepped = [...drawn.values()].map(([at, tile]):[TileCoord, Tile | undefined] => [at, tile && stairFor(at, tile)]);
		const wanted = stepped.filter(([, tile]) => tile).map(([at]) => at);
		if (wanted.length > 0) {
			this.grow(boundsOfTiles(wanted));
		}
		const changed:[TileCoord, Tile][] = [];
		for (const [at, tile] of stepped) {
			const key = gridKey(at.tx, at.tz);
			const under = this._underLand.get(key);
			if (tile) {
				this._underLand.set(key, under ?? terrain.tileAt(at)!);
				this._cleared.set(key, at);
			}
			else {
				this._underLand.delete(key);
			}
			const now = tile ?? under;
			if (now && terrain.tileAt(at) !== now) {
				changed.push([at, now]);
			}
		}
		terrain.setTiles(changed);
		return { ok: true };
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
	 * alone: a table put in a house, on its bed), slid to the nearest free spot within the place it is put `in`,
	 * or turned down with none near; turned down off the map, in the water, or in a wall or the woods.
	 */
	public settle({ point, facing, asked }:Spot<GameObject>, step:BuildStep):Pose | NamingText | undefined {
		// Digging, ground and buildings take whatever is there, and past the map's edge make the ground they need (a gate
		// goes into a wall).
		const kind = this._kinds[String(step.args.kind)];
		const house = step.verb === 'spawn' ? undefined : this._houses.get(String(step.args.thing));
		if (house || kind?.build === 'house') {
			return this.houseSpot({ point, facing, asked }, house ? [house.width, house.depth] : this.houseSize(step.args), step.verb === 'move' ? house : undefined);
		}
		if (step.verb === 'dig' || kind?.land || kind?.build || (['move', 'copy'].includes(step.verb) && [this._laid, this._openings, this._digs].some((built) => built.has(String(step.args.thing))))) {
			return undefined;
		}
		const world = this._host.world;
		const inWoods = kind?.def === 'tree' && world.terrain.tileAtWorld(point[0]!, point[1]!)?.def === 'forest';
		if (inWoods) {
			return undefined;
		}
		if (PERSON_KINDS[String(step.args.kind)] && asked.on && this._laid.get(idOf(asked.on))?.isWall) {
			const wall = idOf(asked.on);
			return (name) => `no one stands on a wall: against=[${name(wall)}, side] puts them at its foot, and a Gate in it lets them stand against=[the gate, front]`;
		}
		const refusal = this.refusal(point);
		const self = step.verb === 'move' ? findObject(world, String(step.args.thing)) : undefined;
		const foot = self ? footprintOfThing(self) : this.footprint(String(step.args.kind));
		const place = asked.in ? findObject(world, asked.in) : undefined;
		// On, under or into a thing, it is meant to share its ground (an item in a stone stands in its middle); and a spot wrong for the ground itself is turned down,
		// never slid across a river.
		if (refusal || !foot || asked.on || asked.under || place?.getComponent(Container) || (kind?.isItem && place && canStandOn(place))) {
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

	/** A house's width and depth in cells, as they are given. */
	private houseSize({ width, depth }:Readonly<Record<string, unknown>>):[number, number] {
		return [cellsOf(width, 6), cellsOf(depth, 5)].map((size) => Math.min(CHUNK_SIZE, Math.max(3, size))) as [number, number];
	}

	/** The cells of a house `width` by `depth` around `point`, slid into one chunk: a house is found from its door within it. */
	private houseBox(point:readonly number[], [width, depth]:readonly [number, number]):TileRect {
		const { minTX, minTZ } = areaAt(this._host.world.terrain, point, width, depth);
		const slid = (min:number, size:number):number => {
			const chunk = Math.floor((min + (size - 1) / 2) / CHUNK_SIZE) * CHUNK_SIZE;
			return Math.min(chunk + CHUNK_SIZE - size, Math.max(chunk, min));
		};
		const [x, z] = [slid(minTX, width), slid(minTZ, depth)];
		return { minTX: x, maxTX: x + width - 1, minTZ: z, maxTZ: z + depth - 1 };
	}

	/**
	 * Where a house of `size` goes, `moving` being the one there: the nearest spot where it stands wall to wall with no
	 * other house and over no wall, the way it is asked `toward` first.
	 */
	private houseSpot({ point, facing, asked }:Spot<GameObject>, size:readonly [number, number], moving?:House):Pose | NamingText {
		const own = moving && this.houseBox(moving.at.point, size);
		const isOwn = ({ tx, tz }:TileCoord):boolean => !!own && tx >= own.minTX && tx <= own.maxTX && tz >= own.minTZ && tz <= own.maxTZ;
		const isTaken = (at:TileCoord):boolean => !isOwn(at) && (this.isHouse(at) || this.wallAt(at) !== undefined);
		const there = this.houseBox(point, size);
		const pen = tilesOf(roundOf(there)).map((at) => this.wallAt(at)).find((id) => id !== undefined && inBounds(placeBounds(findObject(this._host.world, id)!)!, point[0]!, point[1]!));
		if (pen !== undefined && TERRAIN[this._laid.get(pen)!.tile.def].thin) {
			return (name) => `${name(pen)} stands there: a Door put against=[${name(pen)}, side] makes it a house`;
		}
		const start = asked.toward?.length ? (asked.from ?? asked.by)?.transform.position : undefined;
		const [dx, dz] = start ? [point[0]! - start.x, point[1]! - start.z] : [0, 0];
		const far = Math.hypot(dx, dz);
		const along = Array.from({ length: far > 0 ? HOUSE_REACH : 1 }, (none, r) => this.houseBox([point[0]! + (dx / (far || 1)) * r * CELL_SIZE, point[1]! + (dz / (far || 1)) * r * CELL_SIZE], size));
		const away = (box:TileRect):number => {
			const [x, z] = this.middleOf(box);
			return Math.hypot(x! - point[0]!, z! - point[1]!);
		};
		const around = tilesOf({ minTX: -HOUSE_REACH, maxTX: HOUSE_REACH, minTZ: -HOUSE_REACH, maxTZ: HOUSE_REACH })
			.map(({ tx, tz }) => this.houseBox([point[0]! + tx * CELL_SIZE, point[1]! + tz * CELL_SIZE], size))
			.sort((a, b) => away(a) - away(b));
		const free = [...along, ...around].find((box) => !tilesOf(roundOf(box)).some(isTaken));
		return free ? { point: this.middleOf(free), ...facing ? { facing: facing.forward } : {} } : 'there is no room for a house near there: put it somewhere else, or remove what stands there';
	}

	/** Where the middle of `area` is. */
	private middleOf(area:TileRect):number[] {
		const terrain = this._host.world.terrain;
		const [first, last] = [terrain.tileCenter({ tx: area.minTX, tz: area.minTZ }), terrain.tileCenter({ tx: area.maxTX, tz: area.maxTZ })];
		return [(first.x + last.x) / 2, (first.z + last.z) / 2];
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
			return this.spawnPerson(person, id, at, seed, params.gender);
		}
		const { def, isItem, prop, isInChunk, land, build } = this._kinds[kind]!;
		if (build) {
			return build === 'house' ? this.house(id, at, ...this.houseSize(params)) : build === 'wall' ? this.buildWall(id, at, land!, kind) : this.buildOpening(build, id, at);
		}
		if (land) {
			return this.lay(id, { cells: at.asked.path ? this.bandAlong(at.asked.path) : groundAt(world.terrain, at.point, params, at.asked.paces), tile: land, word: kind.toLowerCase(), isWall: false });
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
			return { ok: true, undo: () => {
				bag.contents = bag.contents.filter((other) => other !== item);
			} };
		}
		return this.spawnThing(def, id, at, !!isInChunk);
	}

	/** The kit's thing of legend `def` called `id` at `at`, spawned as a map's glyph would be; `isInChunk`: drawn with its chunk, in a cell's middle. */
	private spawnThing(def:string, id:string, at:Placed, isInChunk:boolean):Made {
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

	/** What it built by name `thing`: ground dug or laid, a wall, a house, or a window, a door or a gate in one. */
	private built(thing:string):Built | undefined {
		const [dug, ground, house, opening] = [this._digs.get(thing), this._laid.get(thing), this._houses.get(thing), this._openings.get(thing)];
		return dug
			? { undo: dug.undo, again: () => this.dig(dug.room) }
			: house
				? { undo: house.undo, again: () => this.rebuild(thing, house, house.at), to: (at) => this.rebuild(thing, house, facingOr(at, house.at)) }
				: ground
					? { undo: ground.undo, again: () => this.lay(thing, ground), to: (at) => {
						if (ground.isMap) {
							return { ok: false, reason: (name) => `${name(thing)} is the map's own and does not move: remove it, or lay other ${BUILT_KINDS[thing] ? thing : 'ground'}` };
						}
						const cells = this.shifted(ground, at);
						return at.facing && cells.every((cell, k) => cell.tx === ground.cells[k]!.tx && cell.tz === ground.cells[k]!.tz)
							? { ok: false, reason: (name) => `${name(thing)} has no front to turn: take it away and draw it through other points` }
							: this.lay(thing, { ...ground, cells });
					} }
					: opening && { undo: opening.undo, again: () => this.putIn([opening]), to: (at) => {
						const within = opening.within === undefined ? undefined : findObject(this._host.world, opening.within);
						return this.buildOpening(opening.kind, thing, { ...at, asked: at.asked?.against || !within ? at.asked ?? {} : { against: { thing: within } } });
					} };
	}

	/** `thing` made: taken back as it then stands, moved or put in again since. */
	private undoable(thing:string):Undoable {
		return { ok: true, undo: () => this.built(thing)?.undo() };
	}

	public move(thing:string, at:Placed):Made {
		const world = this._host.world;
		const built = this.built(thing);
		if (built?.to) {
			built.undo();
			const moved = built.to(at);
			if (!moved.ok) {
				built.again();
				return moved;
			}
			return { ok: true, undo: () => {
				moved.undo?.();
				built.again();
			} };
		}
		const go = findObject(world, thing);
		const stays = this.whyFixed(thing, go);
		if (!go || stays) {
			return { ok: false, reason: stays };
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
		const shown = go.getComponent(Item) && go.getComponent(DemoMeshRenderer)?.meshID;
		this.put(go, at);
		return { ok: true, undo: () => {
			go.parent = parent;
			Object.assign(go.transform.position, { x, y, z });
			go.transform.yaw = yaw;
			if (shown) {
				showItem(go, shown);
			}
		} };
	}

	/** Why `thing` is neither moved nor taken away. */
	private whyFixed(thing:string, go:GameObject | undefined):NamingText | undefined {
		const house = go && buildingOfDoor(go);
		return !go
			? (name) => `${name(thing)} is not lying about`
			: this._digs.has(thing)
				? (name) => `${name(thing)} is dug ground, which does not move: remove it and dig another`
				: house
					? (name) => `${name(thing)} is the way into ${name(idOf(house))} and goes with it: turn it with move(${name(idOf(house))}, facing=side), or put another Door against=[${name(idOf(house))}, side]`
					: go.getComponent(Interior)
						? (name) => `${name(thing)} is part of the map: it stays as it is`
						: undefined;
	}

	/** A thing of the same kind, holding what it holds; a house with what is in its walls. */
	public copy(thing:string, as:string, at:Settled<GameObject>):Made {
		const built = this._houses.get(thing);
		if (built) {
			const named = <T extends { id:string }>(one:T):T => ({ ...one, id: as + (one.id.startsWith(thing) ? one.id.slice(thing.length) : one.id) });
			return this.rebuild(as, { ...built, door: built.door && named(built.door), openings: this.openingsOf(thing).map(named) }, facingOr(at, built.at));
		}
		const ground = this._laid.get(thing);
		if (ground && !ground.isMap) {
			return this.lay(as, { ...ground, cells: this.shifted(ground, at), openings: [] });
		}
		const go = findObject(this._host.world, thing);
		const defID = go?.getComponent(Item)?.defID;
		const kind = defID ? pascalCase(getDef(defID).name) : go?.getComponent(Prop)?.word ?? (this._openings.has(thing) ? pascalCase(this._openings.get(thing)!.kind) : go?.name);
		if (!go || !kind || !this._kinds[kind] || ground) {
			return { ok: false, reason: (name) => `${name(thing)} cannot be copied: make another` };
		}
		const made = this.spawn(kind, as, at);
		const contents = go.getComponent(Container)?.contents ?? [];
		this._host.world.findByID(as)?.getComponent(Container)?.contents.push(...structuredClone(contents));
		return made;
	}

	/** Takes it out of the world as a chunk parks it, so it can be put back whole. A dug place goes back to the land it was. */
	public remove(thing:string):Made {
		const world = this._host.world;
		const built = this.built(thing);
		if (built) {
			built.undo();
			return { ok: true, undo: built.again };
		}
		const go = findObject(world, thing);
		const stays = this.whyFixed(thing, go);
		if (!go || stays) {
			return { ok: false, reason: stays };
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
		return this.undoable(room.id);
	}

	/** Whether a fence or a house's wall or door stands at `at`. Read from the tiles, which are there with the house's chunk parked too. */
	private isHouse(at:TileCoord):boolean {
		const terrain = this._host.world.terrain;
		const tile = terrain.tileAt(at);
		return !!tile && (!!TERRAIN[tile.def].thin || terrain.entitiesAt(at).some((e) => e.def.startsWith('door')));
	}

	/** Why nothing may go over `area` (a wall may meet the walls it built: `meetsWalls`), when a fence or a house stands in it: a house's walls would go and its roof and door stay. */
	private houseIn(area:TileRect | readonly TileCoord[], meetsWalls = false):NamingText | undefined {
		const terrain = this._host.world.terrain;
		const hit = (Array.isArray(area) ? area : tilesOf(area as TileRect)).find((at) => this.isHouse(at) && !(meetsWalls && this.wallAt(at) !== undefined));
		if (!hit) {
			return undefined;
		}
		const { x, z } = terrain.tileCenter(hit);
		const house = findBuildings(terrain.chunks).find((b) => x >= b.walls.minX - CELL_SIZE && x <= b.walls.maxX + CELL_SIZE && z >= b.walls.minZ - CELL_SIZE && z <= b.walls.maxZ + CELL_SIZE);
		const named = this.wallAt(hit) ?? (house?.door.name && (this._host.world.findNamed(house.door.name)?.getComponent(Door)?.buildingID ?? house.door.name.replace(/Door$/, '')));
		const reach = house ? Math.ceil(Math.max(house.walls.maxX - house.walls.minX, house.walls.maxZ - house.walls.minZ) / 2 / CELL_SIZE) + 2 : 0;
		return (name) => `that spot is taken by ${named ? name(named) : 'a house'}${named && reach ? `: keep ${reach} paces and more from the middle of ${name(named)} on every side` : ''}`;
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

	/** The cells of ground through `path`: along the map's edge, those on the map. */
	private bandAlong(path:readonly (readonly number[])[]):TileCoord[] {
		const { terrain } = this._host.world;
		const isOnMap = (at:TileCoord):boolean => !!terrain.tileAt(at);
		const band = cellsAlong(terrain, path, BAND);
		return cellsAlong(terrain, path, 1).every(isOnMap) ? band.filter(isOnMap) : band;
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
		const [x, z] = this.middleOf(area);
		const takeAway = this.markPlace(id, word, x!, z!, area, ground.isMap ? { note: this.edgesOf(cells), isForBuilders: true } : undefined);
		const laid:Laid = { ...ground, undo: () => {
			laid.openings = this.takeOutOf(id);
			takeAway();
			this._laid.delete(id);
			takeUp();
			this.dropBare();
		} };
		this._laid.set(id, laid);
		this.putIn(ground.openings, id);
		return this.undoable(id);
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
	private markPlace(id:string, word:string, x:number, z:number, area:TileRect, seen:Partial<Pick<Ground, 'note' | 'isForBuilders'>> = {}):()=>void {
		const world = this._host.world;
		// Found by its own name alone: called by its word, the first of many would be found as it (`Fence`).
		const place = new GameObject(id, id);
		place.addComponent(Named, { id });
		place.addComponent(Ground, { word, ...seen });
		place.addComponent(BoxCollider, { size: { x: (area.maxTX - area.minTX + 1) * CELL_SIZE, y: 0.1, z: (area.maxTZ - area.minTZ + 1) * CELL_SIZE }, solid: false, isTrigger: true });
		Object.assign(place.transform.position, { x, y: 0, z });
		world.add(place);
		return () => world.remove(place);
	}

	/** The cells of `ground`, with its middle moved to `at`. */
	private shifted(ground:Laid, at:Pose):TileCoord[] {
		const [from, to] = [this.middleOf(boundsOfTiles(ground.cells)), at.point].map(([x, z]) => this._host.world.terrain.tileCoordAt(x!, z!));
		return ground.cells.map(({ tx, tz }) => ({ tx: tx + to.tx - from.tx, tz: tz + to.tz - from.tz }));
	}

	/**
	 * A gate called `id` in a wall; a window or a door in a house's: in the cell of it nearest `at`, of the wall on that side
	 * (put against=[House, side]), never a corner, where the wall turns. The one change to a house's walls anything may make.
	 */
	private buildOpening(kind:Opening['kind'], id:string, at:Settled<GameObject>):Made {
		if (kind === 'gate') {
			return this.buildGate(id, at);
		}
		const world = this._host.world;
		const terrain = world.terrain;
		const asked = at.asked.against?.thing ?? (at.asked.in ? findObject(world, at.asked.in) : undefined);
		// Put beside a door, it goes in the door's house.
		const house = asked && (buildingOfDoor(asked) ?? asked);
		const inside = house?.getComponent(Interior)?.bounds;
		const fence = house && this._laid.get(idOf(house));
		if (fence?.isWall && kind === 'door') {
			return this.raise(id, idOf(house!), at);
		}
		if (!house || !inside) {
			return { ok: false, reason: `put a ${kind} in a house's wall: against=[House, side]` };
		}
		const [lo, hi] = [terrain.tileCoordAt(inside.minX - CELL_SIZE, inside.minZ - CELL_SIZE), terrain.tileCoordAt(inside.maxX + CELL_SIZE / 2, inside.maxZ + CELL_SIZE / 2)];
		const [x, z] = at.point;
		const { side, by } = sidePast(inside, x!, z!);
		// Put in the house alone, it goes in any of its walls.
		const isOnSide = by > -SIDE_SLACK;
		const away = (c:TileCoord):number => Math.hypot(terrain.tileCenter(c).x - x!, terrain.tileCenter(c).z - z!);
		const [cell] = tilesOf({ minTX: lo.tx, maxTX: hi.tx, minTZ: lo.tz, maxTZ: hi.tz })
			.filter((c) => {
				const center = terrain.tileCenter(c);
				return terrain.tileAt(c)?.def === 'wood_wall' && straightRun(terrain, c) && (!isOnSide || sidePast(inside, center.x, center.z).side === side);
			})
			.sort((a, b) => away(a) - away(b));
		return cell
			? this.open(kind, id, cell, kind === 'window' ? WINDOW_TILE : PLANK, idOf(house))
			: { ok: false, reason: (name) => `${name(idOf(house))} has no room left for a ${kind} ${isOnSide ? `in its ${side} wall: take out what is in it, or put it in another` : 'in its walls: take out what is in them'}` };
	}

	/** Clears the woods round a gate in `cell`, so that it leads somewhere; gives back what takes it back. */
	private clearRound({ tx, tz }:TileCoord):()=>void {
		const area = { minTX: tx - GATE_CLEAR, maxTX: tx + GATE_CLEAR, minTZ: tz - GATE_CLEAR, maxTZ: tz + GATE_CLEAR };
		this.grow(area);
		return this.putTiles(tilesOf(area).filter((at) => this._host.world.terrain.tileAt(at)?.def === 'forest'), GRASS);
	}

	/** Wall cell `cell` made `tile`, with a window, a door or a gate called `id` in it, kept by its name with what it is `within`. */
	private open(kind:Opening['kind'], id:string, cell:TileCoord, tile:Tile, within:string | undefined):Made {
		const terrain = this._host.world.terrain;
		const isBlocked = (tx:number, tz:number):boolean => !!terrain.tileAt({ tx, tz })?.blocked;
		const was = terrain.tileAt(cell)!;
		terrain.setTile(cell, tile);
		const { x, z } = terrain.tileCenter(cell);
		const middle = within === undefined ? undefined : findObject(this._host.world, within)?.transform.position;
		const takeOut = kind === 'window'
			? this.markPlace(id, 'window', x, z, { minTX: cell.tx, maxTX: cell.tx, minTZ: cell.tz, maxTZ: cell.tz }, { isForBuilders: true })
			// In a wall running east and west, it turns on the other axis.
			: this.spawnDoor(kind, id, cell, isBlocked(cell.tx - 1, cell.tz) || isBlocked(cell.tx + 1, cell.tz) ? 'z' : 'x').undo!;
		const undo = ():void => {
			takeOut();
			unclear?.();
			this._openings.delete(id);
			if (terrain.tileAt(cell) === tile) {
				terrain.setTile(cell, was);
			}
		};
		const leaf = findObject(this._host.world, id)?.getComponent(Door);
		if (leaf) {
			const [dx, dz] = [x - (middle?.x ?? x), z - (middle?.z ?? z)];
			leaf.front = leaf.axis === 'x' ? { x: Math.sign(dx) || 1, z: 0 } : { x: 0, z: Math.sign(dz) || 1 };
		}
		const unclear = kind === 'gate' ? this.clearRound(cell) : undefined;
		this._openings.set(id, { kind, id, within, offset: [x - (middle?.x ?? 0), z - (middle?.z ?? 0)], undo });
		return this.undoable(id);
	}

	private openingsOf(within:string):Opening[] {
		return [...this._openings.values()].filter((opening) => opening.within === within);
	}

	/** What is in the walls of `within`, taken out: what `putIn` puts in again. */
	private takeOutOf(within:string):Opening[] {
		const openings = this.openingsOf(within);
		[...openings].reverse().forEach((opening) => opening.undo());
		return openings;
	}

	/** `openings` put in again, in the walls of `within` (each where it was, unless said), as far from its middle as they were, `turned` with it. */
	private putIn(openings:readonly Opening[] = [], within?:string, turned = (offset:readonly [number, number]):readonly [number, number] => offset):void {
		for (const opening of openings) {
			const name = within ?? opening.within;
			const thing = name === undefined ? undefined : findObject(this._host.world, name);
			const [x, z] = turned(opening.offset);
			this.buildOpening(opening.kind, opening.id, { point: [(thing?.transform.position.x ?? 0) + x, (thing?.transform.position.z ?? 0) + z], asked: thing ? { against: { thing } } : {} });
		}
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
		const point = this.middleOf(box);
		const side = SIDES.find((word) => word === at.asked.against?.side);
		const { x, z } = side ? { x: point[0]! + SIDE_OFFSETS[side].tx * w, z: point[1]! + SIDE_OFFSETS[side].tz * d } : { x: at.point[0]!, z: at.point[1]! };
		const away = (cell:TileCoord):number => Math.hypot(terrain.tileCenter(cell).x - x, terrain.tileCenter(cell).z - z);
		const cell = ring.filter((c) => !isCorner(c)).sort((a, b) => away(a) - away(b))[0]!;
		const facing = cell.tz === box.maxTZ ? [0, 1] : cell.tz === box.minTZ ? [0, -1] : cell.tx === box.maxTX ? [1, 0] : [-1, 0];
		const center = terrain.tileCenter(cell);
		fences.forEach(([, fence]) => fence.undo());
		const layAgain = ():void => fences.forEach(([called, fence]) => this.lay(called, fence));
		const made = this.house(name, { point, facing }, w, d, { id, offset: [center.x - point[0]!, center.z - point[1]!] });
		return { ok: true, undo: () => {
			made.undo();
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
		const within = this.wallAt(cell);
		if (within === undefined && world.terrain.tileAt(cell)?.def !== 'wall') {
			return { ok: false, reason: 'a Gate goes in a wall: against=[Wall, side]' };
		}
		return this.open('gate', id, cell, BUILT_KINDS.Paving!.land!, within);
	}

	/** House `id` built (`buildHouse`), and kept by its name, so it can be moved and taken away whole. */
	private house(id:string, at:Pose, width:number, depth:number, door?:FrontDoor):Undoable {
		const made = this.buildHouse(id, at, width, depth, door);
		const house:House = {
			// Where it really stands: its chunk may have slid it.
			at: { ...at, point: made.point }, width, depth, door, undo: () => {
				house.openings = this.takeOutOf(id);
				made.undo();
				this._houses.delete(id);
			},
		};
		this._houses.set(id, house);
		return this.undoable(id);
	}

	/** House `was`, taken down, built again as `id` at `at`, with the windows and doors put in it since, turned with it. */
	private rebuild(id:string, was:House, at:Pose):Undoable {
		const turned = this.turned(was.at, at);
		const made = this.house(id, at, was.width, was.depth, was.door && { id: was.door.id, offset: turned(was.door.offset) });
		this.putIn(was.openings, id, turned);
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
	private buildHouse(id:string, at:Pose, width:number, depth:number, front?:FrontDoor):{ point:number[]; undo:()=>void } {
		const world = this._host.world;
		const terrain = world.terrain;
		const box = this.houseBox(at.point, [width, depth]);
		const round = roundOf(box);
		// Past the map's edge, its ground first.
		this.grow(round);
		const chunk = terrain.chunkAt(Math.floor(box.minTX / CHUNK_SIZE), Math.floor(box.minTZ / CHUNK_SIZE))!;
		const step = stepOf(at.facing);
		const doorID = front?.id ?? `${id}Door`;
		const door = front ? terrain.tileCoordAt(at.point[0]! + front.offset[0], at.point[1]! + front.offset[1]) : {
			tx: step.tx === 0 ? Math.floor((box.minTX + box.maxTX) / 2) : step.tx > 0 ? box.maxTX : box.minTX,
			tz: step.tz === 0 ? Math.floor((box.minTZ + box.maxTZ) / 2) : step.tz > 0 ? box.maxTZ : box.minTZ,
		};
		const wall = BUILT_KINDS.Fence!.land!;
		const isRing = ({ tx, tz }:TileCoord):boolean => tx === box.minTX || tx === box.maxTX || tz === box.minTZ || tz === box.maxTZ;
		const was:[TileCoord, Tile, Tile][] = [];
		const put = (cell:TileCoord, tile:Tile):void => {
			was.push([cell, terrain.tileAt(cell)!, tile]);
			terrain.setTile(cell, tile);
		};
		// The woods a pace round it cleared, so it stands in a clearing one can walk round, not in the trees.
		tilesOf(round).filter((cell) => terrain.tileAt(cell)!.def === 'forest').forEach((cell) => put(cell, GRASS));
		const putBack = this.makeRoom(round, !!front);
		// And a path from there to the map's own ground, one cell wide: the forest stays.
		this.openWay(round, (cell) => put(cell, GRASS), 1);
		tilesOf(box).forEach((cell) => put(cell, isRing(cell) && !(cell.tx === door.tx && cell.tz === door.tz) ? wall : PLANK));
		// A door in a wall running east and west turns on the other axis.
		const leaf = this.spawnDoor('door', doorID, door, step.tz !== 0 ? 'z' : 'x');
		const building = findBuildings([chunk]).find((b) => b.door.name === doorID);
		const home = building && spawnHouse(world, chunk, { ...building, name: id });
		if (home) {
			// Its furniture came with its door, before there was a house to be called after.
			const { bounds } = home.getComponent(Interior)!;
			const named = new Set(terrain.plan.props.filter((spot) => spot.name !== undefined).map((spot) => FURNITURE + propKey(spot)));
			world.objects.filter((go) => go.name.startsWith(FURNITURE) && !named.has(go.name) && inBounds(bounds, go.transform.position.x, go.transform.position.z)).forEach((go) => world.remove(go));
			syncFurniture(world);
		}
		return { point: this.middleOf(box), undo: () => {
			if (home) {
				world.remove(home);
			}
			leaf.undo?.();
			// What was built over it since stays.
			was.reverse().forEach(([cell, tile, made]) => terrain.tileAt(cell) === made && terrain.setTile(cell, tile));
			putBack();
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
		const [x, z] = [at.point[0]!, at.point[1]!];
		const y = terrain.sample(x, z)?.worldY ?? 0;
		const depth = WALL_MOUNTED[prop];
		const hung = depth === undefined ? undefined : onWall(terrain, [prop], { x, z }, depth, [y])[0];
		const spot = { prop, x, y, z, yaw: at.facing ? yawToward(-at.facing[0]!, -at.facing[1]!) : 0, ...hung, name: id };
		terrain.addProp(spot);
		return { ok: true, undo: () => terrain.removeProp(propKey(spot)) };
	}

	/**
	 * People and items are the world's to save, an item lying about or in a chest: walked off, carried off or eaten since,
	 * the journal would make them again. But what it put in furniture (a bookshelf), whose state no save keeps, is the journal's.
	 */
	public isSavedByGame({ verb, args }:BuildStep):boolean {
		const bag = typeof args.in === 'string' ? findObject(this._host.world, args.in) : undefined;
		const isInFurniture = !!bag?.getComponent(Container) && !bag.getComponent(ChunkBound);
		const kind = String(args.kind);
		return verb === 'spawn' ? kind in PERSON_KINDS || (!!this._kinds[kind]?.isItem && !isInFurniture) : (verb === 'move' || verb === 'copy') && findObject(this._host.world, String(args.thing))?.recipe !== undefined;
	}

	/** What a load's replay made takes its saved state; what was added or moved blocks routes, sight and bodies this frame, not from the next physics step. */
	public commit():void {
		this._host.world.terrain.adopt();
		this._host.world.reindex();
	}

	/**
	 * `go` at `at`: on top of what it lands within (and moving with it), else on the ground; turned as `at` faces. What has
	 * a model for the hand (a sword) stands upright, stuck in a solid thing it is put in.
	 */
	private put(go:GameObject, at:Placed):void {
		const [x, z] = at.point;
		const world = this._host.world;
		// Never on itself, or on what stands on it.
		const isOnIt = (other:GameObject):boolean => other === go || (!!other.parent && isOnIt(other.parent));
		const under = world.objects.find((other) => !isOnIt(other) && canStandOn(other) && other.getComponent(BoxCollider)!.contains(x, z));
		go.parent = under ?? null;
		const ground = (world.terrain.tileAtWorld(x, z)?.height ?? 0) * TILE_HEIGHT;
		const y = under ? under.transform.position.y + under.getComponent(BoxCollider)!.size.y : ground;
		const item = go.getComponent(Item);
		const stuck = item && under && at.asked?.in && findObject(world, at.asked.in) === under ? heldMesh(item.defID) : undefined;
		if (item) {
			showItem(go, stuck ?? instantiateDef(getDef(item.defID)).meshID);
		}
		Object.assign(go.transform.position, { x, y: stuck ? y - STUCK_DEPTH : y, z });
		if (at.facing) {
			go.transform.yaw = yawToward(at.facing[0], at.facing[1]);
		}
	}
}

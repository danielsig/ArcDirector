import { ChunkBound, Component, GameObject, gridKey, inBounds, SIDE_OFFSETS, yawToward, type Bounds, type Side, type TileCoord, type XZ } from '@arc-director/kindling';
import { Border, Formation, PlacePart, pascalCase, PersonaPart, PLAN_GLYPHS, seedOf, showNamingText, ThingLayer, Travel, type BuildStep, type Changes, type MapValues, type Compass, type GroundFacts, type GroundPlace, type StandingGround, type IsClear, type ItemKinds, type LandArea, type LandLot, type LandPlan, type LandSample, type Outcome, type CharacterKind, type CharacterTemplate, type Cell, type Dial, type Made, type NameOf, type NamingText, type PlaceRow, type Pose, type Registry, type Repel, type RoomSpec, type Settled, type Shape, type Spot, type Standing, type StepArg, type ThingKind, type Worldbuilding } from 'arc-director';
import { clamp, isEqual, mapValues, minBy, range, toMap, uniqBy } from 'arc-director/utils';
import { characterModel } from '../render/character-models';
import { heldMesh } from '../characters/HeldProps';
import { DemoMeshRenderer } from '../engine/demo-mesh-renderer';
import { BODY_SLOTS, BoxCollider, HumanBody, idOf, Named } from '../engine/components';
import { CAMPFIRE_ACROSS } from '../kit/campfire/campfire';
import { FURNITURE, Prop, propWord } from '../kit/furniture/furniture';
import { onWall, PROP_FOOTPRINT, PROP_IDS, propKey, WALL_MOUNTED, type PropID } from '../kit/props/dressing-plan';
import { CHEST_SIZE } from '../kit/chests/chest';
import { Door } from '../kit/door/door';
import { boxShell, BUILDING_KINDS, HOUSE, planHouse, type BuildingLook, type HousePlan, type HouseSpec } from '../kit/houses/building-kinds';
import { sceneBuildings } from '../kit/houses/buildings';
import { clearFurniture, houseSpaces, isYard, refurnish } from '../kit/houses/furnishings';
import { segmentDistance } from '../kit/houses/roads';
import { rebuildHouses } from '../kit/houses/house';
import { buildingOfDoor, Interior, sidePast } from '../kit/houses/interior';
import { PILLAR_ACROSS } from '../kit/pillars/pillar';
import { CLAY_BANK_ACROSS } from '../kit/deposits/clay-bank';
import { IRON_ROCK_ACROSS } from '../kit/deposits/iron-rock';
import { ANVIL_ACROSS } from '../kit/smithy/anvil';
import { Lift } from '../kit/lift/lift';
import { SMELTER_ACROSS } from '../kit/smithy/smelter';
import { isTree, Tree } from '../kit/trees/trees';
import { canStandOn, sensesOf, type Sense } from '../kit/thing';
import { straightRun, type WallStyle } from '../kit/walls/thin-wall';
import { THINGS } from '../kit/thing-registry';
import { STANDING_TORCH_ACROSS } from '../kit/torches/torch';
import { getDef, makeDefLike, worthOf } from '../items/defs';
import { equipItem, freeSlotFor, takeOff } from '../items/equip';
import { carryBags, removeFromBags, slotItem } from '../items/inventory';
import { instantiateDef, type ItemInstance } from '../items/instance';
import { Container, Item } from '../items/item-components';
import { isStockFor, stockBag } from './items';
import { ITEM_SIZE, spawnWorldItem } from '../world/spawn-item';
import { spawnNPC } from '../world/spawn';
import { CELL_SIZE, CHUNK_SIZE, TILE_HEIGHT } from '../world/constants';
import { decodeGlyphChunk, tileOf, type RoofShape, type RoofStyle, type TerrainLegend } from '../world/decode-glyph-chunk';
import { TERRAIN } from '../world/terrain-kinds';
import { TileLayer, TileLayers, type LayerTile, type TileSheet } from '../world/TileLayers';
import { isDrowned, landOf, type Surface } from '../kit/land/land';
import type { DemoChunk, Tile } from '../world/demo-chunk';
import { BEYOND, type BeyondLand, type GlyphTerrain } from '../world/GlyphTerrain';
import { BOW, SWORD } from '../scenes/scene';
import { GAME_VERBS } from './game-verbs';
import type { GameHost } from './adapter';
import type { FightRole } from './fight';
import { findObject, nameList } from './names';
import { BOAT, CLIFFTOP, LAND_KINDS, LAND_LINES, PAVING } from './land-kinds';
import type { BuiltLand, LaidLand } from './map-view';
import { weatherDial } from './weather';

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
	/** Built of tiles: a wall (of `land`) through points, a gate in a wall, a house with its door on the side it faces, or a tower with its stair there. */
	build?:'wall' | 'gate' | 'house' | 'window' | 'door' | 'tower';
}


/** A kind of character: its body is one of `models` (a 3D character's mesh ID), carrying `equip`; the rest is the library's. */
interface PersonKind extends CharacterKind<GameObject> {
	/** Its body, by mesh ID. */
	model:string;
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

/** What a person's spawn may say of them. */
const PERSON_PARTS = [PersonaPart.Role, PersonaPart.Traits, PersonaPart.Backstory, PersonaPart.Carrying];

/** What a monster does of itself: it goes for whoever is near that is no monster, until none is left there. */
const HUNT = { name: 'hunt', watch: 'some(others.filter(u => !(u is "Monster")).nearby(9))', arc: 'loop { attack() }', pinned: true } as const;

/** A person that fights as `role`; a `Monster` hunts. */
const fighter = (role:FightRole, hp:number, equip:readonly string[] = []):Partial<PersonKind> => ({ tags: [role], hp, equip });
const monster = (hp:number, drop:string, equip:readonly string[] = []):Partial<PersonKind> => ({ ...fighter('Blade', hp, equip), tags: ['Blade', 'Monster'], laws: [HUNT], drops: [drop] });

/** A pace between people, so several put by one spot stand apart. */
const APART = { character: 1 };

/**
 * People a gamemaster can put in the world, each thinking for itself: by name, the role it is given, its body and what it
 * does. Its name says a man or a woman wherever its role does not, and its help starts with how its body looks
 * (`CharacterModelDef.look`), so what a gamemaster writes of it (a backstory, an age) fits what is seen.
 */
const PERSON_KINDS:{ readonly [kind:string]:PersonKind } = Object.fromEntries(([
	['VillagerMan', 'villager', 'VillagerMale', 'lives in the village'],
	['VillagerWoman', 'villager', 'VillagerFemale', 'lives in the village'],
	['KnightMan', 'knight', 'KnightMale', 'a knight with a sword', fighter('Knight', 20, SWORD)],
	['KnightWoman', 'knight', 'KnightFemale', 'a knight with a sword', fighter('Knight', 20, SWORD)],
	['MerchantMan', 'merchant', 'Merchant', 'a trader'],
	['BlacksmithMan', 'blacksmith', 'Blacksmith', 'works iron at a forge'],
	['ReceptionistWoman', 'receptionist', 'VillagerFemale', 'keeps a guild counter: registers members, posts quests on its board for a fee, buys what monsters drop', RECEPTIONIST],
	['ScoutWoman', 'scout', 'Scout', 'quick and light, with a bow', fighter('Archer', 12, BOW)],
	['RogueMan', 'rogue', 'Rogue', 'a thief or a spy', fighter('Blade', 14)],
	['MageMan', 'mage', 'Robe', 'a spellcaster with a staff', fighter('Healer', 12, ['shaman_staff'])],
	['MageWoman', 'mage', 'Sorceress', 'a spellcaster with a staff', fighter('Healer', 12, ['shaman_staff'])],
	['Witch', 'witch', 'Witch', 'a witch of the woods', fighter('Witch', 12)],
	['ShamanWoman', 'shaman', 'Shaman', 'a healer and seer', fighter('Healer', 12, ['shaman_staff'])],
	['Skeleton', 'skeleton', 'SkeletonWarrior', 'a monster: a risen dead warrior; it attacks whoever comes near', monster(8, 'bone_shard', SWORD)],
	['Ghoul', 'ghoul', 'Ghoul', 'a monster: a hungry dead thing; it attacks whoever comes near', monster(14, 'ghoul_claw')],
	['SkeletonKing', 'skeleton king', 'SkeletonKing', 'a monster: the dead king, far stronger than the rest; it attacks whoever comes near', monster(36, 'grave_crown', SWORD)],
] as [name:string, role:string, model:string, does:string, fights?:Partial<PersonKind>][]).map(([name, role, model, does, fights]):[string, PersonKind] => [name, {
	type: 'character',
	mind: {},
	identity: { role },
	varies: PERSON_PARTS,
	help: lookedAs(model, does),
	model,
	hp: 8,
	repels: APART,
	...fights,
}]).concat(([['ExtraMan', 'VillagerMale'], ['ExtraWoman', 'VillagerFemale']] as [name:string, model:string][]).map(([name, model]):[string, PersonKind] => [
	// No mind.
	name,
	{ type: 'character', identity: { role: 'extra' }, varies: [PersonaPart.Role], help: lookedAs(model, 'no mind of its own: stands where it is put'), model, repels: APART },
])));

/** A person kind's help: how its body looks, then what it does. */
function lookedAs(model:string, does:string):string {
	const look = characterModel(model)?.look;
	return look ? `${look}; ${does}` : does;
}

/** How far round it a gate clears the woods (cells). */
const GATE_CLEAR = 4;

/** How deep a sword stuck in a stone stands in it (m). */
const STUCK_DEPTH = 0.15;

/** Draws item `go` as `meshID`, which a load makes it as too. */
function showItem(go:GameObject, meshID:string):void {
	go.getComponent(DemoMeshRenderer)!.meshID = meshID;
	Object.assign((go.recipe as { item:ItemInstance }).item, { meshID });
}

/**
 * Dressing props a gamemaster does not put down alone: they hang on a wall or lie on a table, or they furnish a tavern,
 * dress a market stall or make a place of work, which their rooms, stalls and maps place, so the kinds a building mind
 * reads stay few.
 */
const UNSPAWNED_PROPS = new Set<PropID>([
	'curtains', 'wallShelf', 'shelf', 'plate',
	'bottles', 'bottleShelf', 'kegs', 'tankards', 'candles', 'hangingLantern', 'roundTable', 'longTable', 'stool', 'barStool', 'armchair', 'bigBed',
	'armorStand', 'shield', 'trophy', 'wallBanner', 'furRug', 'rug', 'trash', 'trinkets', 'herbs', 'lavender', 'breadBasket', 'mortar', 'chalkboard',
	'stairs', 'vegetableBed', 'herbBed', 'beehive', 'loom', 'potterWheel', 'washTub', 'choppingBlock', 'hideBeam',
]);

/** A window or a door put in a house's wall, or a gate in a wall: what it is called, what it is `within`, where from its middle, and what takes it out. */
interface Opening {
	kind:'window' | 'door' | 'gate';
	id:string;
	within?:string;
	offset:readonly [number, number];
	undo:()=>void;
}

/**
 * What a house is built from: a kind planned by its seed, named after the house and facing as it does (`planHouse`),
 * or a fence raised into a house: the ring of walls round `width` by `depth` cells.
 */
type HouseBuild = Omit<HouseSpec, 'name' | 'facing'> | { ring:readonly [number, number] };

/** A house it built: where it stands, what from and how big, what was in its walls as it was taken down, and what takes it down. */
interface House {
	at:Pose;
	build:HouseBuild;
	width:number;
	depth:number;
	openings?:readonly Opening[];
	/** Its front door, when that is not the entry its plan makes. */
	door?:FrontDoor;
	/** Where its sheets lie among the ground's: built again where it stood, it goes back under what was laid since. */
	orders:HouseOrders;
	undo:()=>void;
}

/** Where a house's sheets lie in their layers: the clearing round it, and its walls and floor. */
interface HouseOrders {
	clearing:number;
	walls:number;
}

/** A house drawn: where its middle stands, where its sheets lie, and what takes it down. */
interface DrawnHouse {
	point:number[];
	orders:HouseOrders;
	undo:()=>void;
}

/** A change made, and what takes it back. */
interface Undoable extends Made {
	undo:()=>void;
}

/** Where something goes, with what its step asked of the spot when a step placed it. */
interface Placed extends Pose {
	asked?:Settled<GameObject>['asked'];
}

/** Something it built: what takes it away, puts it where it was again, and puts it elsewhere, a house at a new `size`. */
interface Built {
	undo:()=>void;
	again:()=>void;
	to?:(at:Placed, size?:Size)=>Made;
}

/** How many cells a house is across and deep, as `move` resizes it. */
interface Size {
	width:number;
	depth:number;
}

/** A front door by name, and where from the house's middle. */
interface FrontDoor {
	id:string;
	offset:readonly [number, number];
}

/** The name of a place it made, seen as `word`: a wall, a wood, a clearing. */
class Ground extends Component {
	public word = '';
	public isForBuilders = false;
	/** The middle of each of its cells that shows, where it has a shape no box fits. */
	public spots:(()=>(readonly number[])[]) | undefined;

	public sense():Sense {
		return { tags: [this.word], ...this.spots ? { nearestTo: (point) => nearestOnCells(this.spots!(), point) ?? [this.gameObject.transform.position.x, this.gameObject.transform.position.z] } : {}, ...this.isForBuilders ? { isForBuilders: true } : {}, examine: (name) => `${name} is ${/^[aeiou]/.test(this.word) ? 'an' : 'a'} ${this.word}.` };
	}
}

/** The point of the cells round `spots` nearest `point`; undefined for none. */
function nearestOnCells(spots:readonly (readonly number[])[], point:readonly number[]):number[] | undefined {
	const half = CELL_SIZE / 2;
	const onCell = (spot:readonly number[]):number[] => spot.map((v, i) => clamp(point[i]!, v - half, v + half));
	return minBy(spots.map(onCell), (at) => Math.hypot(at[0]! - point[0]!, at[1]! - point[1]!));
}

/** Ground or a wall it laid, by its name: its cells, what they became, the gates that were in it as it was taken up, and what takes it back. */
interface Laid {
	openings?:readonly Opening[];
	cells:readonly TileCoord[];
	tile:Tile;
	/** Each cell's own tile, in the order of `cells`, where they are not all `tile`: a tower's top and its stair. */
	tiles?:readonly Tile[];
	/** The points `[x, z]` a wall was built through, as its map draws it. */
	line?:readonly (readonly number[])[];
	/** Its place among all that is laid and built. Laid again, it goes back there. */
	order:number;
	/** What it is seen as: `wall`, `woods`. */
	word:string;
	isWall:boolean;
	undo:()=>void;
}

/** What a thing that takes a box `w` × `d` of the ground, or a circle `w` across, is made of. */
function footShapes({ w, d, round }:{ w:number; d:number; round?:boolean }):Shape[] {
	return [round ? { type: 'sphere', radius: w / 2 } : { type: 'box', extent: [w, d] }];
}

/** What a thing put `in` `place` stays within: a house's inside, or a dug place's ground. */
function placeBounds(place:GameObject):Bounds | undefined {
	const inside = place.getComponent(Interior)?.bounds;
	const col = place.getComponent(BoxCollider);
	const { x, z } = place.transform.position;
	return inside ?? (col?.isTrigger ? { minX: x - col.size.x / 2, maxX: x + col.size.x / 2, minZ: z - col.size.z / 2, maxZ: z + col.size.z / 2 } : undefined);
}

/** Paces lights keep from each other, pivot to pivot. */
const LIGHT_PACES = 6;

/** A kind that stands on land: its maker is told where some of it is put on water. */
const ON_LAND:Pick<DemoKind, 'fitsOn'> = { fitsOn: (ground) => !ground.startsWith('water') };

/** A thing standing on the ground: nothing solid and no one is put over it, and it keeps off roads. */
const SOLID:Pick<DemoKind, 'tags' | 'repels' | 'fitsOn'> = { tags: ['solid'], repels: { solid: 0, character: 0, road: 0 }, ...ON_LAND };

/** What every kind that gives off light keeps to, as each light costs a draw of its own: a few a step, spread apart. */
const LIGHT:Pick<DemoKind, 'tags' | 'repels' | 'maxCount' | 'afterSpawn' | 'fitsOn'> = {
	...ON_LAND,
	tags: ['light', 'solid'],
	repels: { light: LIGHT_PACES, ...SOLID.repels },
	maxCount: 2,
	afterSpawn: 'Lights are costly to draw: place few, spread apart.',
};

/** The way through a door or a gate, kept clear of what is solid and of anyone put down in front of it and behind it. */
const WAY:Repel = { paces: 2, sides: ['front', 'back'] };

/** The kit's things that stand alone, spawned as a map's glyph would. */
const THING_KINDS:{ readonly [kind:string]:DemoKind } = {
	Chest: { type: 'thing', def: 'chest', ...SOLID, help: 'holds things', varies: [PersonaPart.Carrying], shapes: [{ type: 'box', extent: [CHEST_SIZE.x, CHEST_SIZE.z] }] },
	Torch: { type: 'thing', def: 'standing_torch', ...LIGHT, help: `a light: one by a door, a gate or a road; lights stand ${LIGHT_PACES} paces apart`, shapes: [{ type: 'sphere', radius: STANDING_TORCH_ACROSS / 2 }] },
	Campfire: { type: 'thing', def: 'campfire', ...LIGHT, help: 'cooks food', shapes: [{ type: 'sphere', radius: CAMPFIRE_ACROSS / 2 }] },
	Pillar: { type: 'thing', def: 'pillar', ...SOLID, shapes: [{ type: 'box', extent: [PILLAR_ACROSS, PILLAR_ACROSS] }] },
	BrokenPillar: { type: 'thing', def: 'pillar_broken', ...SOLID, shapes: [{ type: 'box', extent: [PILLAR_ACROSS, PILLAR_ACROSS] }] },
	Boulder: { type: 'thing', def: 'boulder', ...SOLID },
	Tree: { type: 'thing', def: 'tree', help: 'an oak or a pine', isInChunk: true, shapes: [{ type: 'sphere', radius: CELL_SIZE / 2 }] },
	Palm: { type: 'thing', def: 'palm', help: 'a palm tree: for sand, a beach or an oasis', isInChunk: true, shapes: [{ type: 'sphere', radius: CELL_SIZE / 2 }] },
	Cobweb: { type: 'thing', def: 'cobweb' },
	IronRock: { type: 'thing', def: 'iron_rock', ...SOLID, help: 'a rock veined with iron ore, mined with a Pickaxe', shapes: [{ type: 'sphere', radius: IRON_ROCK_ACROSS / 2 }] },
	ClayBank: { type: 'thing', def: 'clay_bank', ...SOLID, help: 'a bank of clay, dug with a Shovel: where a river or a pond gives clay, put one on its bank', shapes: [{ type: 'sphere', radius: CLAY_BANK_ACROSS / 2 }] },
	Smelter: { type: 'thing', def: 'smelter', ...LIGHT, help: 'a burning furnace that smelts iron ore', shapes: [{ type: 'box', extent: [SMELTER_ACROSS, SMELTER_ACROSS] }] },
	Anvil: { type: 'thing', def: 'anvil', ...SOLID, help: 'a smith\'s anvil', shapes: [{ type: 'box', extent: [ANVIL_ACROSS, ANVIL_ACROSS] }] },
	Lift: { type: 'thing', def: 'lift', ...SOLID, help: 'a lift: a cart\'s bed that rises to the floor it is called to (bottom, middle, top)', shapes: [{ type: 'box', extent: [1.2, 1.4] }] },
};

/** What a chunk of dug ground is called before its coordinates. */
const DUG = 'dug_';

/** A chunk at chunk coordinate `cx`, `cz`, every tile `land` (open grass by default). */
function landChunk(cx:number, cz:number, land:TerrainLegend = { def: 'grass', height: 0 }):DemoChunk {
	return decodeGlyphChunk({ id: `${DUG}${cx}_${cz}`, origin: { cx, cz }, legend: { '.': land }, tiles: Array<string>(CHUNK_SIZE).fill('.'.repeat(CHUNK_SIZE)) }).chunk;
}

const AREA = { width: 'number?', depth: 'number?' } as const;

/** How many cells across ground that runs through points is. */
const BAND = 3;

/** What every kind of ground is. */
const GROUND = {
	type: 'thing',
	line: { width: BAND },
	layer: ThingLayer.Ground,
	params: { ...AREA, shape: { kind: 'string?', names: ['round', 'oval', 'ring'] }, radius: 'number?' },
	meanings: { shape: 'the outline of ground: round is a disc, ring only its rim, 2 cells thick, both with radius= (oval with width and depth; with no shape, a rectangle)', radius: 'how many paces a shape reaches from its middle' },
	examples: ['spawn(Woods, shape=round, from=Well, toward=east, distance=8, radius=3)'],
} as const;

/** Which part of a house `spawn` builds, as its param. */
const PART = { kind: 'string?', names: Object.values(PlacePart) } as const;

/** A house's roof, as `spawn` may ask for it: its shape and what it is made of, else its kind's. */
const ROOF = { roof: { kind: 'string?', names: ['gable', 'hip', 'flat'] }, roofing: { kind: 'string?', names: ['thatch', 'slate'] } } as const;

/** What `part` and `rooms` mean to `spawn`. */
const PART_MEANINGS = { part: 'outside builds only the walls and roof; inside then adds the rooms, put in=that house', rooms: 'how many rooms' };

/** What a building keeps off: other buildings and walls, 5 paces, and roads. */
const BUILDING:Pick<DemoKind, 'tags' | 'repels' | 'fitsOn'> = { tags: ['building'], repels: { building: 5, wall: 5, road: 0 }, ...ON_LAND };

/** What a wall or a fence keeps off: buildings 5 paces, but not other walls, which it may meet. */
const WALL:Pick<DemoKind, 'tags' | 'repels' | 'fitsOn'> = { tags: ['wall'], repels: { building: 5 }, ...ON_LAND };

/** What a prop's kind says and keeps besides its footprint, where it says more. */
const PROP_KINDS:{ [propID in PropID]?:Partial<DemoKind> } = {
	brazier: { ...LIGHT, help: `a light: one by a shrine or a gate; lights stand ${LIGHT_PACES} paces apart` },
};

/** Ground and buildings, made of the map's own tiles. */
const BUILT_KINDS:{ readonly [kind:string]:DemoKind } = {
	Pond: { ...GROUND, line: { carries: [BOAT], stops: [Travel.Walk], width: BAND }, def: 'water', land: BEYOND.water, help: 'water, width by depth cells, or shape=round, oval or ring with radius; clears woods' },
	Woods: { ...GROUND, def: 'forest', land: BEYOND.forest, help: 'woods too thick to walk into, width by depth cells, or shape=round, oval or ring with radius' },
	Meadow: { ...GROUND, def: 'grass', land: BEYOND.meadow, help: 'open grass, width by depth cells, or shape=round, oval or ring with radius; clears woods' },
	Sand: { ...GROUND, def: 'sand', land: BEYOND.sand, help: 'a sandy beach, width by depth cells, or shape=round, oval or ring with radius; clears woods' },
	Paving: { ...GROUND, line: { carries: [Travel.Walk], width: BAND }, formation: Formation.Walkway, def: 'floor', land: tileOf({ def: 'floor', height: 0 }), help: 'a stone floor, width by depth cells, or shape=round, oval or ring with radius; as a path through=[Player, HutDoor], it finds its own way there round what is built; clears woods' },
	Wall: { type: 'thing', line: { stops: [Travel.All] }, def: 'wall', build: 'wall', ...WALL, land: tileOf({ def: 'wall', height: 1 }), help: 'a stone wall, straight from each point to the next' },
	Fence: { type: 'thing', line: { stops: [Travel.All] }, def: 'wood_wall', build: 'wall', ...WALL, land: tileOf({ def: 'wood_wall', height: 0, blocked: true }), help: 'a thin wooden wall, as a house\'s, straight from each point to the next; closed in a rectangle, with a Door in it, it becomes a house with a roof' },
	Tower: { type: 'thing', def: 'floor', build: 'tower', tags: ['tower'], repels: { building: 3, tower: 3 }, ...ON_LAND, help: 'a stone tower to stand on, its top 3 cells across, a stair up the side it faces: put archers on=it' },
	Gate: { type: 'thing', def: 'gate', build: 'gate', layer: ThingLayer.Wall, repels: { building: 4, Monster: 4, solid: WAY, character: WAY }, help: 'a way through a wall, put against=[Wall, side]' },
	Window: { type: 'thing', def: 'window', build: 'window', layer: ThingLayer.Wall, help: 'a window in a house\'s wall, put against=[House, side]' },
	Door: { type: 'thing', def: 'door', build: 'door', layer: ThingLayer.Wall, repels: { solid: WAY, character: WAY }, help: 'a door in a wall of a House or a Fence, put against=[Fence, side]' },
	[HOUSE]: { type: 'thing', def: 'door', build: 'house', ...BUILDING, params: { ...AREA, rooms: { kind: 'number?', min: 1, max: 5, integer: true }, part: PART, ...ROOF }, meanings: PART_MEANINGS, help: 'a wooden house with a roof, width by depth cells, one room unless rooms= says more, its door on the side it faces' },
	...mapValues(BUILDING_KINDS, (kind):DemoKind => ({
		type: 'thing', def: 'door', build: 'house', ...BUILDING, help: kind.help, meanings: PART_MEANINGS,
		params: { ...'rooms' in kind ? { rooms: { kind: 'number?', min: kind.rooms[0], max: kind.rooms[1], integer: true } } : {}, part: PART, ...ROOF },
	})),
};

/** The glyphs of a house's plan. */
const { wall: PLAN_WALL, window: PLAN_WINDOW, door: PLAN_DOOR, land: PLAN_LAND } = PLAN_GLYPHS;

/** The side a house faces by the tile step out of its front. */
function compassOf({ tx, tz }:TileCoord):Compass {
	return tz < 0 ? 'north' : tz > 0 || tx === 0 ? 'south' : tx > 0 ? 'east' : 'west';
}

/** What a street is made of, which a house faces. */
const STREETS = new Set(['floor', 'bridge']);

const SIDES:readonly Side[] = ['north', 'south', 'east', 'west'];

/** Which side of `map` tile `at` lies past; north or south first at a corner. None inside it. */
function sideOf(map:TileRect, { tx, tz }:TileCoord):Side | undefined {
	return tz < map.minTZ ? 'north' : tz > map.maxTZ ? 'south' : tx < map.minTX ? 'west' : tx > map.maxTX ? 'east' : undefined;
}

/** How many cells from where it is put a gate finds its wall. */
const GATE_REACH = 2;


/** How many cells from where it is put a house finds a free spot. */
const HOUSE_REACH = 16;

/** How far inside a wall's line still counts as put against that wall. */
const SIDE_SLACK = 0.1;

/** How far in from a place's edge its edge cells are read, so the cell past it is not. */
const EDGE = 1e-6;

/** What a wall put nowhere in particular is told. */
const PATH_HINT = 'it runs from point to point, as through=[Player.north3_west3, Player.north3_east3], which is 3 paces north of the Player';

/** What a house's insides built with no shell to build them in are told. */
const SHELL_HINT = 'part=inside builds the rooms of a house built with part=outside, put in=it: spawn(Cottage, in=Mill, part=inside)';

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

/** Whether tile `at` lies in `area`. */
function isInRect(area:TileRect, { tx, tz }:TileCoord):boolean {
	return tx >= area.minTX && tx <= area.maxTX && tz >= area.minTZ && tz <= area.maxTZ;
}

/** `area` and `cells` round it. */
function roundOf(area:TileRect, cells = 1):TileRect {
	return { minTX: area.minTX - cells, maxTX: area.maxTX + cells, minTZ: area.minTZ - cells, maxTZ: area.maxTZ + cells };
}

/** How far off a side a facing may turn and still face that side, as the sine of the angle. */
const SNAP_EPSILON = 1e-6;

/** A size in cells as it is given, `or` with none. */
function cellsOf(value:unknown, or:number):number {
	return Math.max(1, Math.round(Number(value ?? or) || or));
}

/**
 * The cells of {@link GROUND} around `point`: `width` by `depth`, else a shape of its `radius` (or `paces`), as many whole
 * paces each way from the cell in its middle: 9 across for 4, and for 4.5.
 */
function groundAt(terrain:GlyphTerrain, point:readonly number[], { width, depth, shape, radius }:{ readonly [key:string]:unknown }, paces = 0):TileCoord[] {
	const isRound = !!shape || Number(radius) > 0;
	const reach = isRound ? Number(radius) || paces : 0;
	const across = reach > 0 ? Math.floor(reach) * 2 + 1 : 6;
	const [w, d] = [cellsOf(width || (isRound && depth), across), cellsOf(depth || (isRound && width), across)];
	const area = areaAt(terrain, point, w, d);
	const rim = Math.min(w, d) > 5 ? 2 : 1;
	const isIn = ({ tx, tz }:TileCoord, less = 0):boolean => Math.min(w, d) > less * 2 && Math.hypot((tx + 0.5 - area.minTX - w / 2) / (w / 2 - less), (tz + 0.5 - area.minTZ - d / 2) / (d / 2 - less)) <= 1;
	return tilesOf(area).filter((at) => !isRound || (isIn(at) && !(shape === 'ring' && isIn(at, rim))));
}

/** The cells whose middles lie inside `outline`, a closed line on the ground: what an area drawn on the map covers. */
function cellsWithin(terrain:GlyphTerrain, outline:readonly (readonly number[])[]):TileCoord[] {
	const [xs, zs] = [outline.map(([x]) => x!), outline.map(([, z]) => z!)];
	const [from, to] = [terrain.tileCoordAt(Math.min(...xs), Math.min(...zs)), terrain.tileCoordAt(Math.max(...xs), Math.max(...zs))];
	return tilesOf({ minTX: from.tx, maxTX: to.tx, minTZ: from.tz, maxTZ: to.tz }).filter((cell) => {
		const { x, z } = terrain.tileCenter(cell);
		// Inside where a ray east from the middle crosses the outline an odd number of times.
		return outline.slice(1).filter((b, i) => {
			const a = outline[i]!;
			return (a[1]! > z) !== (b[1]! > z) && x < a[0]! + ((z - a[1]!) / (b[1]! - a[1]!)) * (b[0]! - a[0]!);
		}).length % 2 === 1;
	});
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

/** `tile` raised `levels` above its own height: a lawn off the ground line a clifftop. */
function raisedBy(tile:Tile, levels:number):Tile {
	const height = tile.height + levels;
	return levels === 0 ? tile : { ...height !== 0 && TERRAIN[tile.def].lawn ? CLIFFTOP : tile, height };
}

/** A stair from `foot` up to `head`, in levels. */
function stairTile(head:number, foot:number):Tile {
	return { ...tileOf({ def: 'stairs', height: head }), climb: { rise: (head - foot) * TILE_HEIGHT } };
}

/** How many levels a Tower's top stands above the ground, a stair cell up each, and how many cells it is across (odd, so its stair leaves its middle). */
const TOWER_LEVELS = 4;
const TOWER_ACROSS = 3;

/** A Tower's top round `point`, a stone floor {@link TOWER_LEVELS} up, and its stair from the middle of its side `ahead` down to the ground, a level a cell. */
function towerAt(terrain:GlyphTerrain, point:readonly number[], ahead:TileCoord):Pick<Laid, 'cells' | 'tile' | 'tiles'> {
	const top = tilesOf(areaAt(terrain, point, TOWER_ACROSS, TOWER_ACROSS));
	const { tx, tz } = top[Math.floor(top.length / 2)]!;
	const out = (TOWER_ACROSS + 1) / 2;
	const stair = range(TOWER_LEVELS).map((k) => ({ tx: tx + ahead.tx * (out + k), tz: tz + ahead.tz * (out + k) }));
	const tile = tileOf({ def: 'floor', height: TOWER_LEVELS });
	return { cells: [...top, ...stair], tile, tiles: [...top.map(() => tile), ...stair.map((none, k) => stairTile(TOWER_LEVELS - k, TOWER_LEVELS - k - 1))] };
}

/**
 * The cells water running down `path` covers, `thick` across, by key, each with its current: a tile's length down the
 * stretch of the path nearest it, as a map's river glyphs give it. A path of one point is still water.
 */
function currentsAlong(terrain:GlyphTerrain, path:readonly (readonly number[])[], thick:number):Map<number, XZ> {
	const stretches = path.slice(1).map((end, i) => {
		const [a, b] = [path[i]!, end].map(([x, z]) => ({ x: x!, z: z! }));
		const length = Math.hypot(b!.x - a!.x, b!.z - a!.z) || 1;
		return { a: a!, b: b!, flow: { x: (b!.x - a!.x) / length, z: (b!.z - a!.z) / length } };
	});
	return new Map(cellsAlong(terrain, path, thick).map((at):[number, XZ] => {
		const center = terrain.tileCenter(at);
		const nearest = minBy(stretches, ({ a, b }) => segmentDistance(center, a, b));
		return [gridKey(at.tx, at.tz), nearest?.flow ?? { x: 0, z: 0 }];
	}));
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
	if (area.minTX <= map.maxTX && area.maxTX >= map.minTX && area.minTZ <= map.maxTZ && area.maxTZ >= map.minTZ) {
		return;
	}
	// The edge it lies farthest past, and the step back toward the map.
	const past = [map.minTZ - area.minTZ, area.maxTZ - map.maxTZ, map.minTX - area.minTX, area.maxTX - map.maxTX];
	const [dx, dz] = [[0, 1], [0, -1], [1, 0], [-1, 0]][past.indexOf(Math.max(...past))];
	const starts = dz === 0
		? range(area.maxTZ - area.minTZ + 1).map((i) => ({ tx: dx > 0 ? area.maxTX : area.minTX, tz: area.minTZ + i }))
		: range(area.maxTX - area.minTX + 1).map((i) => ({ tx: area.minTX + i, tz: dz > 0 ? area.maxTZ : area.minTZ }));
	const isInMap = (at:TileCoord):boolean => isInRect(map, at);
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

/** Grass wherever `def` (the woods, a wall of the map's) lies beneath, and nothing over other ground. */
function clearingOf(def:Tile['def']):LayerTile {
	return (under) => (under.def === def ? raisedBy(GRASS, landOf(under, 'meadow').height) : under);
}

/** Land as it is where it is open (a beach stays sand), and grass at its height where it is not (woods, a wall). */
const OPENED:LayerTile = (under) => (under.blocked ? raisedBy(GRASS, landOf(under, 'meadow').height) : under);

/** A footbridge's deck, where a road of the land plan crosses its river. */
const BRIDGE = tileOf({ def: 'bridge', height: 0 });

/** Paces from a point the land is read out to, each pace of the eight compass ways, for its facts: one height there is `flat`, water there a `coast`. */
const FACT_REACH = 12;

const PLANK = tileOf({ def: 'plank', height: 0 });

const WINDOW_TILE = tileOf({ def: 'window', height: 0, blocked: true });

/**
 * What a gamemaster builds in the game's world (`withWorldbuilding`): the kit's things, and the `items` a scene offers by
 * def, put down as a map's glyphs are. What lands within a thing's footprint stands on it, and moves with it. It makes
 * the item kinds `item` names too (`withItemBehaviors`).
 */
export class DemoWorldbuilding implements Worldbuilding<GameObject>, ItemKinds {
	private readonly _host:GameHost;
	/** What it puts down by name: the kit's things, the scene's items, and the items it made (`makeItemKind`). */
	private readonly _kinds:{ [name:string]:DemoKind };
	/** The tiles of all that is drawn, laid and built, apart from the map's own ground under them. */
	private readonly _layers:TileLayers;
	/** What the land plan draws: its land, and its roads, and over each the stairs up every step it shows. */
	private readonly _land:TileSheet;
	private readonly _roads:TileSheet;
	private readonly _landStairs:TileSheet;
	private readonly _roadStairs:TileSheet;
	/** The land plan's stairs drawn again at each of some cells, as the ground there shows now. */
	private _stairsIn?:(cells:readonly TileCoord[])=>void;
	/** Each dug place by its name: what made it, its place among what is laid, and what takes it back. */
	private readonly _digs = new Map<string, { room:RoomSpec<GameObject>; order:number; undo:()=>void }>();
	/** Each house it built by its name: where and how big, and what takes it down again (its tiles, door and roof). */
	private readonly _houses = new Map<string, House>();
	/** The windows, doors and gates it put in walls, by name. */
	private readonly _openings = new Map<string, Opening>();
	/** The windows, doors and gates that went with the wall they were in. */
	private readonly _wentWithWall = new Set<string>();
	/** The ground and the walls it laid, by name. */
	private readonly _laid = new Map<string, Laid>();
	/** What the land plan's fill put on each lot, by the lot's name: the lot as it was, and what takes the thing away. */
	private readonly _fills = new Map<string, { lot:LandLot; undo?:()=>void }>();
	/** The land plan last drawn, whose lots a house built in one fits. */
	private _plan?:LandPlan;
	/** The undo of each change it made that stands, by its number, oldest first: what {@link apply} takes back. */
	private readonly _made = new Map<number, ()=>void>();
	/** The numbers of the changes standing at the last {@link commit}. */
	private _committed = new Set<number>();
	private _nextMade = 1;

	private readonly _templates:{ readonly [name:string]:CharacterTemplate<GameObject> };
	/** What the ids of the item defs it makes begin with. Every world shares the defs, so a trial's stage has a prefix of its own. */
	private readonly _defPrefix:string;

	constructor(host:GameHost, items:readonly string[] = [], templates:{ readonly [name:string]:CharacterTemplate<GameObject> } = {}, defPrefix = '') {
		this._host = host;
		host.builtLand = () => this.getBuiltLand();
		// A stair follows the ground round it: wherever that shows another tile, the stairs by it are worked out again.
		this._layers = new TileLayers(host.world.terrain, (cells) => this._stairsIn?.(uniqBy(cells.flatMap((at) => [at, ...Object.values(SIDE_OFFSETS).map(({ tx, tz }) => ({ tx: at.tx + tx, tz: at.tz + tz }))]), ({ tx, tz }) => gridKey(tx, tz))));
		this._land = this._layers.createSheet(TileLayer.Land);
		this._roads = this._layers.createSheet(TileLayer.Road);
		this._landStairs = this._layers.createSheet(TileLayer.Land);
		this._roadStairs = this._layers.createSheet(TileLayer.Road);
		this._templates = templates;
		this._defPrefix = defPrefix;
		const itemKinds = items.map((def):[string, DemoKind] => [pascalCase(getDef(def).name), { type: 'thing', def, isItem: true, ...getDef(def).components.Blade ? { help: 'in= a Boulder stands it upright in the stone' } : {}, shapes: [{ type: 'box', extent: [ITEM_SIZE, ITEM_SIZE] }] }]);
		const propKinds = PROP_IDS.filter((prop) => !UNSPAWNED_PROPS.has(prop)).map((prop):[string, DemoKind] => {
			const foot = PROP_FOOTPRINT[prop];
			return [propWord(prop), { type: 'thing', def: prop, prop, ...SOLID, ...PROP_KINDS[prop], ...foot ? { shapes: footShapes(foot) } : {} }];
		});
		// A house is as big as its plan, made from its name and the way it faces (north unless said): each of a count has its
		// own; a shell's inside adds none. The plan lies by the compass: facing east or west, its depth is its width across.
		const houses = Object.entries(BUILT_KINDS).filter(([, kind]) => kind.build === 'house').map(([name, kind]):[string, DemoKind] => [name, { ...kind, shapes: (id, params, within, facing = [0, -1]) => {
			const { width, depth } = this.planFor(id, this.buildOf(name, id, params, within), facing);
			const isSideways = stepOf(facing).tx !== 0;
			return params.part === PlacePart.Inside ? [] : [{ type: 'box', extent: isSideways ? [depth, width] : [width, depth] }];
		} }]);
		this._kinds = { ...THING_KINDS, ...BUILT_KINDS, ...Object.fromEntries(houses), ...Object.fromEntries(propKinds), ...Object.fromEntries(itemKinds) };
	}

	public getKinds():{ readonly [kind:string]:DemoKind | PersonKind } {
		return { ...this._kinds, ...PERSON_KINDS };
	}

	public getTemplates():{ readonly [name:string]:CharacterTemplate<GameObject> } {
		return this._templates;
	}

	/**
	 * A new item `name` made as the item `like` it puts down is: a def of its own with that def's look, hand and use
	 * (`makeDefLike`), put down as `like` is. One it made before under that name is replaced. Refused for a `like` it puts
	 * down no item of, and a `name` the game's own items have. `def` is the id of the def it made.
	 */
	public makeItemKind(name:string, like:string):Made & { def?:string } {
		const kind = this._kinds[like];
		const made = kind?.isItem ? makeDefLike(kind.def, name, this._defPrefix) : undefined;
		if (!made) {
			const items = Object.keys(this._kinds).filter((k) => this._kinds[k]!.isItem);
			return { ok: false, reason: kind?.isItem ? `there is a ${name} already: leave like= out to give it effects` : `${like} is no item: like= one of ${items.join(', ')}` };
		}
		const before = this._kinds[name];
		this._kinds[name] = { ...kind!, def: made.id };
		return { ok: true, def: made.id, undo: () => {
			if (before) {
				this._kinds[name] = before;
			}
			else {
				delete this._kinds[name];
			}
			made.undo();
		} };
	}

	/** A character's body of `kind` called `id` at `at`; the library adds the character. */
	private spawnPerson(kind:PersonKind, id:string, at:Pose):Made {
		const world = this._host.world;
		const go = spawnNPC(world, { id, meshID: kind.model, cell: [0, 0], equip: kind.equip && [...kind.equip], hp: kind.hp, evasive: !kind.tags?.includes('Monster'), drops: kind.drops && [...kind.drops] });
		const [x, z] = at.point;
		Object.assign(go.transform.position, { x, y: (world.terrain.tileAtWorld(x, z)?.height ?? 0) * TILE_HEIGHT, z });
		if (at.facing) {
			go.transform.yaw = yawToward(at.facing[0], at.facing[1]);
		}
		return { ok: true, undo: () => world.remove(go) };
	}

	/**
	 * The world's dials, added to `dials`: the land past each side of the map (`beyond_north`), drawn to the horizon and
	 * what ground dug out there is cut from, and the `weather`.
	 */
	public addDials(dials:Registry<Dial<unknown>>):void {
		const terrain = this._host.world.terrain;
		dials.add('weather', weatherDial(this._host.world));
		SIDES.forEach((side) => dials.add(`beyond_${side}`, {
			options: Object.keys(BEYOND),
			// Said so that a gamemaster knows what it lays on the edge runs on to the horizon.
			help: `the land past the map's ${side} edge; each tile on that edge goes on ${side} forever (a Pond on it: water to the horizon; Meadow: endless grass)`,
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
		}));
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

	/** The land on `side` of the scene's own map in every chunk made past it, under all that is drawn there, as `beyond` now says. Gives what puts it back. */
	private repaint(side:Side):()=>void {
		const terrain = this._host.world.terrain;
		const map = tileBounds(terrain);
		const was:[TileCoord, Tile][] = [];
		const now:[TileCoord, Tile][] = [];
		for (const chunk of terrain.chunks.filter((c) => c.id.startsWith(DUG))) {
			chunk.tiles.forEach((shown, i) => {
				const at = tileOfChunk(chunk.origin.cx, chunk.origin.cz, i);
				const tile = this._layers.groundAt(at)!;
				const land = sideOf(map, at) === side ? outskirtTile(terrain, map, at) : undefined;
				if (land && land !== tile) {
					was.push([at, tile]);
					now.push([at, land]);
				}
			});
		}
		this._layers.setGround(now);
		return () => this._layers.setGround(was);
	}

	/**
	 * Chunks made past the scene's own map that nothing is left in, outside the rectangle of the map and what is still
	 * drawn past it: the map shrinks back to that rectangle.
	 */
	private dropBare():void {
		const terrain = this._host.world.terrain;
		// With the tile past each one, as a dig grows the map.
		const near = this._layers.cells().flatMap(({ tx, tz }) => [{ tx: tx - 1, tz: tz - 1 }, { tx: tx + 1, tz: tz + 1 }]);
		const keep = boundsOf(terrain.chunks.filter((c) => !c.id.startsWith(DUG)), near);
		for (const chunk of terrain.chunks.filter((c) => c.id.startsWith(DUG))) {
			const [tx, tz] = [chunk.origin.cx * CHUNK_SIZE, chunk.origin.cz * CHUNK_SIZE];
			if (tx < keep.minTX || tx > keep.maxTX || tz < keep.minTZ || tz > keep.maxTZ) {
				terrain.unregister(chunk);
			}
		}
	}

	/** What its maps draw of what was laid and built: the land laid by name and each wall, and the land under every wall. */
	public getBuiltLand():BuiltLand {
		return { laid: this.getLaidLand(), underWall: (at) => (this.wallAt(at) === undefined ? undefined : this._layers.tileAt(at, TileLayer.Road)) };
	}

	/**
	 * Each piece of land laid by name (a beach, a pond, a road) and each wall built, with its tile and the cells it covers.
	 * A piece is left out when land laid later covers all of it, as a sea covers the woods.
	 */
	private getLaidLand():LaidLand[] {
		const terrain = this._host.world.terrain;
		return [...this._laid].sort(([, a], [, b]) => a.order - b.order).filter(([, { tile, cells }]) => cells.some((cell) => terrain.tileAt(cell)?.def === tile.def)).map(([id, { tile, cells, line }]) => ({ id, tile, cells, ...line && { line } }));
	}

	/** Whether a character can stand on `ground`: anywhere but in water. */
	public canStandOn(ground:string):boolean {
		return ON_LAND.fitsOn!(ground);
	}

	/**
	 * Whether the ground under `who` is reshaped from `before` to `after`: its height, or whether one can stand there. Never
	 * under the player as a camera, with no body to stand on it.
	 */
	public isReshaped(before:StandingGround, after:StandingGround, who:string):boolean {
		const character = findObject(this._host.world, who);
		if (character && this._host.world.isBodiless(character)) {
			return false;
		}
		return before.height !== after.height || before.canStand !== after.canStand;
	}

	/** The land at `point`, on the map or past its edge. Under what is built (a wall, a house, a tower), it is the land that stands on. */
	public getGround(point:readonly number[]):string {
		const terrain = this._host.world.terrain;
		return `${groundWord(this.landUnder(point))}${terrain.tileAt(terrain.tileCoordAt(point[0]!, point[1]!)) ? '' : ' past the map\'s edge'}`;
	}

	/**
	 * What the land plan reads of the ground at `point`: its height; `flat` where all the land round it out to the
	 * {@link FACT_REACH} is one height and it is no water; its ground (`woods`, `meadow`, `water`); and
	 * `coast` where it is land with water that near.
	 */
	public getGroundFacts([x, z]:readonly number[]):GroundFacts {
		// The map's edges are worked out once, for all the tiles looked at round the point.
		const bounds = tileBounds(this._host.world.terrain);
		const here = this.landAt([x!, z!], bounds);
		const round = range(FACT_REACH).map((i) => i + 1).flatMap((r) => [[r, 0], [-r, 0], [0, r], [0, -r], [r, r], [r, -r], [-r, r], [-r, -r]].map(([dx, dz]) => this.landAt([x! + dx!, z! + dz!], bounds)));
		const isWater = (tile:Tile | undefined):boolean => groundWord(tile) === 'water';
		// The land's own height: a wall built on it is no hill.
		const heightOf = (tile:Tile | undefined):number => landOf(tile, 'meadow').height;
		const isFlat = !isWater(here) && round.every((tile) => heightOf(tile) === heightOf(here));
		return { height: heightOf(here), facts: [...isFlat ? ['flat'] : [], groundWord(here), ...!isWater(here) && round.some(isWater) ? ['coast'] : []] };
	}

	/** Whether all the ground of place `id` (a room of the scene, a house, dug ground) is water: the sea drowned it. */
	public isDrowned(id:string):boolean {
		const place = findObject(this._host.world, id);
		const bounds = place && placeBounds(place);
		if (!bounds) {
			return false;
		}
		const terrain = this._host.world.terrain;
		return isDrowned(terrain, bounds, (cell) => {
			const { x, z } = terrain.tileCenter(cell);
			return this.landAt([x, z]);
		});
	}

	/** The land at `point`. Where a wall, a house or a tower is built, what lies under it. */
	private landUnder(point:readonly number[]):Tile | undefined {
		return this._layers.tileAt(this._host.world.terrain.tileCoordAt(point[0]!, point[1]!), TileLayer.Road) ?? this.landAt(point);
	}

	/** The tile at `point`, or past the map's edge the land drawn there. */
	private landAt([x, z]:readonly number[], bounds?:TileRect):Tile | undefined {
		const terrain = this._host.world.terrain;
		const at = terrain.tileCoordAt(x!, z!);
		return terrain.tileAt(at) ?? outskirtTile(terrain, bounds ?? tileBounds(terrain), at);
	}

	/**
	 * The land plan drawn again over `area`: each tile what the plan says (a zone's ground, a grid's street, a border's
	 * wall, a river's water, which goes through a border too, a road between zones, which goes through a border as a
	 * gate and across a river as a footbridge), raised the plan's levels above the ground it was before the plan drew
	 * there, else that ground. A raised or sunken edge is a cliff where its border is `cliff` and a stair elsewhere, as is
	 * each step between a hill's rings, and a road takes a stair up every step it crosses. Houses and what was built stay;
	 * the map grows to hold what is drawn but a river, which ends at its edge. Each lot's fill is spawned on it as a gamemaster's kind is, facing its street
	 * (a house a pace in from its edge), and taken away again where the lot or its fill changed, unless a gamemaster
	 * moved or removed it since.
	 */
	public land(area:LandArea, plan:LandPlan, isClear:IsClear = () => true):Outcome {
		return this._host.world.terrain.batch(() => this.drawLand(area, plan, isClear));
	}

	/** The land plan drawn as {@link land} draws it, the dressing left to follow. */
	private drawLand(area:LandArea, plan:LandPlan, isClear:IsClear):Outcome {
		const terrain = this._host.world.terrain;
		const rectOf = ({ min, max }:LandArea):TileRect => {
			const [from, to] = [min, max].map(([x, z]) => terrain.tileCoordAt(x!, z!));
			return { minTX: from!.tx, maxTX: to!.tx, minTZ: from!.tz, maxTZ: to!.tz };
		};
		const rect = rectOf(area);
		this._plan = plan;
		/** The tiles the plan's lines of `kind` run over, as wide as the kind says. */
		const tilesAlong = (kind:keyof typeof LAND_LINES):Set<number> => new Set(plan.lines().filter((line) => line.kind === kind).flatMap((line) => cellsAlong(terrain, line.points, LAND_LINES[kind].width)).map(({ tx, tz }) => gridKey(tx, tz)));
		const roads = tilesAlong('road');
		/** The tiles the plan's rivers run over, with their currents; where two cross, the later one's. */
		const rivers = new Map(plan.lines().filter((line) => line.kind === 'river').flatMap((line) => [...currentsAlong(terrain, line.points, LAND_LINES.river.width)]));
		const lots = toMap(plan.lots(area).filter((lot) => lot.fill !== undefined && this._kinds[lot.fill]), (lot) => lot.name);
		const isIn = (lot:LandLot):boolean => [0, 1].every((k) => lot.min[k]! <= area.max[k]! && lot.max[k]! >= area.min[k]!);
		for (const [name, had] of this._fills) {
			if (isIn(had.lot) && !isEqual(lots.get(name), had.lot)) {
				had.undo?.();
				this._fills.delete(name);
			}
		}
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
		const keeps = new Set(plan.lots().filter((lot) => lot.fill !== undefined && this._kinds[lot.fill]).map((lot) => lot.name));
		/** Whether a road runs over `at`. One along a street is as wide as the street: it paves no lot that keeps its fill. */
		const isRoad = (at:TileCoord):boolean => {
			const { lot } = sampleAt(at);
			return roads.has(gridKey(at.tx, at.tz)) && (lot === undefined || !keeps.has(lot));
		};
		/** What the plan draws at `at`, whatever road runs over it. */
		const tileFor = (at:TileCoord):Tile | undefined => {
			const sample = sampleAt(at);
			const current = rivers.get(gridKey(at.tx, at.tz));
			if (current) {
				return { ...BEYOND.water, flow: current };
			}
			const border = borderAt(at, sample.zone);
			if (border && border !== Border.Cliff) {
				return (border === 'fence' ? BUILT_KINDS.Fence : BUILT_KINDS.Wall).land;
			}
			const kind = sample.zone === undefined ? undefined : LAND_KINDS[sample.kind];
			return !kind ? undefined : sample.isStreet ? kind.streetTile ?? PAVING : kind.ground;
		};
		const layers = this._layers;
		/** Whether `at` is a house's of the map's own, which is not the plan's to draw over. */
		const stays = (at:TileCoord):boolean => {
			const ground = layers.groundAt(at);
			return !!ground && layers.tileOn(TileLayer.Built, at) === undefined && (!!TERRAIN[ground.def].thin || terrain.entitiesAt(at).some((e) => e.def.startsWith('door')));
		};
		const wanted = tilesOf(rect).filter((at) => !stays(at)).map((at) => ({ at, land: tileFor(at), hasRoad: isRoad(at) }));
		// A river ends at the map's edge, past which its water goes on to the horizon: it grows no map.
		const grown = wanted.filter(({ at, land, hasRoad }) => hasRoad || (land && !rivers.has(gridKey(at.tx, at.tz))));
		if (grown.length > 0) {
			this.grow(boundsOfTiles(grown.map(({ at }) => at)));
		}
		/** `at`'s height once the plan raises or sinks `under`. */
		const levelsAt = (at:TileCoord, under:Tile | undefined):number => landOf(under, 'meadow').height + sampleAt(at).height;
		const stairSheets = new Set([this._landStairs, this._roadStairs]);
		/** A road `levels` up: a footbridge where what it crosses is water. */
		const roadAt = (levels:number):LayerTile => (under) => raisedBy(groundWord(under) === 'water' ? BRIDGE : PAVING, levels);
		/**
		 * The stair at `at`, if any, over the step to an open side: a road's over any step down, else the plan's own step but
		 * at a cliff, down to lower land, or up to the wild where the plan sinks land below it (the wild draws no stair of its own).
		 */
		const stairFor = (at:TileCoord, tile:Tile):Tile | undefined => {
			const hasRoad = roads.has(gridKey(at.tx, at.tz));
			if (tile.blocked || (!hasRoad && borderAt(at, sampleAt(at).zone) === Border.Cliff)) {
				return undefined;
			}
			const sides = Object.values(SIDE_OFFSETS).map(({ tx, tz }) => ({ tx: at.tx + tx, tz: at.tz + tz })).flatMap((side):[TileCoord, Tile][] => {
				const next = layers.tileAt(side, TileLayer.Built, stairSheets);
				return next && !next.blocked ? [[side, next]] : [];
			});
			const below = sides.find(([side, next]) => next.height < tile.height && (hasRoad || sampleAt(side).height < sampleAt(at).height))?.[1];
			if (below) {
				return stairTile(tile.height, below.height);
			}
			const above = sides.find(([side, next]) => next.height > tile.height && sampleAt(side).zone === undefined && !roads.has(gridKey(side.tx, side.tz)) && sampleAt(side).height > sampleAt(at).height)?.[1];
			return above && stairTile(above.height, tile.height);
		};
		// Its stairs are drawn as the land shows, by this plan: here now, and wherever the ground changes later.
		this._stairsIn = (cells) => {
			// Every step is read as the land is without its stairs, so no stair stands on another.
			const stairs = cells.filter((at) => !stays(at)).map((at) => {
				const hasRoad = isRoad(at);
				const tile = hasRoad || tileFor(at) ? layers.tileAt(at, hasRoad ? TileLayer.Road : TileLayer.Land, stairSheets) : undefined;
				return { at, hasRoad, stair: tile && stairFor(at, tile) };
			});
			layers.batch(() => {
				layers.draw(this._roadStairs, stairs.map(({ at, hasRoad, stair }) => [at, hasRoad ? stair : undefined]));
				layers.draw(this._landStairs, stairs.map(({ at, hasRoad, stair }) => [at, hasRoad ? undefined : stair]));
			});
		};
		layers.batch(() => {
			layers.draw(this._land, wanted.map(({ at, land }) => [at, land && raisedBy(land, levelsAt(at, layers.groundAt(at)))]));
			layers.draw(this._roads, wanted.map(({ at, hasRoad }) => [at, hasRoad ? roadAt(levelsAt(at, layers.tileOn(TileLayer.Laid, at) ?? layers.groundAt(at))) : undefined]));
		});
		// And over all of it, for a plan that changed only where its stairs go (a border made a cliff).
		this._stairsIn(tilesOf(roundOf(rect)));
		[...lots.values()].filter((lot) => !this._fills.has(lot.name)).forEach((lot) => {
			const made = this.fillLot(lot, isClear);
			if (made) {
				this._fills.set(lot.name, { lot, undo: made.undo });
			}
		});
		return { ok: true };
	}

	/**
	 * `lot`'s fill spawned in its middle, facing its street: a house a pace in from the lot's edge all round, and where a
	 * chunk's border cuts that, on the side of the border with more room, since a house stands within one chunk. None, and
	 * the lot left empty, where it would not keep what repels (`isClear`), or a house would stand under 3 cells across.
	 */
	private fillLot(lot:LandLot, isClear:IsClear):Made | undefined {
		const fill = lot.fill!;
		const isHouse = this._kinds[fill]!.build === 'house';
		const inset = isHouse ? 1 : 0;
		const spans = [0, 1].map((k):[number, number] => {
			const [from, to] = [lot.min[k]! + inset, lot.max[k]! - inset];
			const cut = Math.floor(to / CHUNK_SIZE) * CHUNK_SIZE;
			return !isHouse || cut <= from ? [from, to] : cut - from > to - cut ? [from, cut - 1] : [cut, to];
		});
		const [width, depth] = spans.map(([from, to]) => to - from + 1);
		const step = lot.front && SIDE_OFFSETS[lot.front];
		const pose = { point: spans.map(([from, to]) => (from + to + 1) / 2), ...step && { facing: [step.tx, step.tz] } };
		const params:{ readonly [arg:string]:StepArg } = isHouse ? { width: width!, depth: depth! } : {};
		return (isHouse && Math.min(width!, depth!) < 3) || !isClear(fill, `${lot.name}${fill}`, pose, params) ? undefined : this.spawn(fill, `${lot.name}${fill}`, { ...pose, asked: {} }, 0, params);
	}

	/** Every house and room, which are built in, and every other named thing but the characters, to put things by. */
	public getPlaces():readonly PlaceRow[] {
		const places:PlaceRow[] = [];
		this._host.world.forEachComponent(Interior, ({ bounds, room }, go) => {
			places.push({ id: idOf(go), kind: room ? 'room' : 'house', width: (bounds.maxX - bounds.minX) / CELL_SIZE, depth: (bounds.maxZ - bounds.minZ) / CELL_SIZE, isBuildable: true });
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
	 * Where a thing really goes at the spot the library tries (it slides a thing itself, to keep what repels it): a house
	 * planned by its own name and slid into one chunk (turned down inside a fence, which a Door makes a house), a thing put
	 * on a thing up on its top, a spot wrong for the ground turned down: in the water, or in a wall or the woods.
	 */
	public settle({ id, point, facing, asked }:Spot<GameObject>, name:NameOf, step:BuildStep):Pose | string | undefined {
		// Digging, ground and buildings take whatever is there, and past the map's edge make the ground they need (a gate
		// goes into a wall).
		const kind = this._kinds[String(step.args.kind)];
		const house = step.verb === 'spawn' ? undefined : this._houses.get(String(step.args.thing));
		if (kind?.build === 'house' && step.args.part === PlacePart.Inside) {
			const shell = this._houses.get(asked.in ?? '');
			return shell ? shell.at : SHELL_HINT;
		}
		if (house || kind?.build === 'house') {
			// It faces as asked, else a house moved as it did, a new one in a lot its lot's street as its fill would, and any
			// other toward the nearest street; it is planned so to know its size.
			const front = this._plan?.getLot(asked.in ?? '')?.front;
			const street = front && SIDE_OFFSETS[front];
			const forward = facing?.forward ?? (house ? house.at.facing : street ? [street.tx, street.tz] : this.roadward(point)) ?? [0, 1];
			const build = house && (step.args.width === undefined ? house : this.resized(id!, house, { width: Number(step.args.width), depth: Number(step.args.depth) })).build;
			const plan = this.planFor(id!, build ?? this.buildOf(String(step.args.kind), id!, step.args, asked.in), forward);
			const there = this.houseBox(point, [plan.width, plan.depth]);
			const pen = tilesOf(roundOf(there)).map((at) => this.wallAt(at)).find((one) => one !== undefined && inBounds(placeBounds(findObject(this._host.world, one)!)!, point[0]!, point[1]!));
			if (pen !== undefined && TERRAIN[this._laid.get(pen)!.tile.def].thin) {
				return `${name(pen)} stands there: a Door put against=[${name(pen)}, side] makes it a house`;
			}
			// A house stands on land: not where water lies under any part of it, on the map or past its edge.
			const isWet = (cell:TileCoord):boolean => {
				const { x, z } = this._host.world.terrain.tileCenter(cell);
				return groundWord(this.landAt([x, z])) === 'water';
			};
			if (tilesOf(there).some(isWet)) {
				return 'that spot is in the water: a house stands on land';
			}
			return { point: this.middleOf(there), facing: [...forward] };
		}
		if (step.verb === 'dig' || kind?.land || kind?.build || (['move', 'copy'].includes(step.verb) && [this._laid, this._openings, this._digs].some((built) => built.has(String(step.args.thing))))) {
			return undefined;
		}
		if (kind && isTree(kind.def) && this._host.world.terrain.tileAtWorld(point[0]!, point[1]!)?.def === 'forest') {
			return undefined;
		}
		if (PERSON_KINDS[String(step.args.kind)] && asked.on && this._laid.get(idOf(asked.on))?.isWall) {
			const wall = idOf(asked.on);
			return `no one stands on a wall: against=[${name(wall)}, side] puts them at its foot, and a Gate in it lets them stand against=[the gate, front]`;
		}
		// On a thing, it shares its ground, up on its highest floor (a tower's top).
		const top = asked.on ? this.topOf(asked.on, point) : point;
		return this.refusal(top) ?? (asked.on ? { point: top, ...facing ? { facing: facing.forward } : {} } : undefined);
	}

	/**
	 * What the map and the land plan drew round `point`, within `reach`, as repelling goes ({@link Repel}): each cell of a
	 * stone wall or a fence (by the name of the wall laid, where one was), of a house's walls (by the house's name), each
	 * door and gate, and every solid thing and prop, which nothing is put over.
	 */
	public getStanding(point:readonly number[], reach:number):Standing[] {
		const world = this._host.world;
		const terrain = world.terrain;
		const cell:Shape[] = [{ type: 'box', extent: [CELL_SIZE, CELL_SIZE] }];
		const houses = [...this._houses].map(([name, house]):[string, TileRect] => [name, this.houseBox(house.at.point, [house.width, house.depth])]);
		const walls = new Map([...this._laid].filter(([, laid]) => laid.isWall).flatMap(([name, { cells }]) => cells.map(({ tx, tz }):[number, string] => [gridKey(tx, tz), name])));
		const cells = tilesOf(areaAt(terrain, point, 2 * Math.ceil(reach), 2 * Math.ceil(reach))).flatMap((at):Standing[] => {
			const def = terrain.tileAt(at)?.def;
			const laid = walls.get(gridKey(at.tx, at.tz));
			const kind = def === 'wall' || laid ? WALL : def && TERRAIN[def].thin ? BUILDING : undefined;
			const { x, z } = terrain.tileCenter(at);
			const id = laid ?? houses.find(([, box]) => isInRect(box, at))?.[0];
			return kind ? [{ point: [x, z], shapes: cell, tags: kind.tags!, repels: kind.repels, id }] : [];
		});
		const near = (x:number, z:number):boolean => Math.hypot(x - point[0]!, z - point[1]!) <= reach;
		const furniture = toMap(world.objects, (go) => go.name, (go) => idOf(go));
		const props = terrain.plan.props.filter((spot) => near(spot.x, spot.z) && PROP_FOOTPRINT[spot.prop]).map(({ x, z, yaw, prop, name }, i, all):Standing => ({
			point: [x, z], facing: [-Math.sin(yaw), -Math.cos(yaw)], shapes: footShapes(PROP_FOOTPRINT[prop]!), tags: SOLID.tags!, repels: SOLID.repels, id: furniture.get(FURNITURE + propKey(all[i]!)) ?? name,
		}));
		const things = world.objects.filter((go) => !go.parent && near(go.transform.position.x, go.transform.position.z)).flatMap((go):Standing[] => {
			const col = go.getComponent(BoxCollider);
			const door = go.getComponent(Door);
			const { x, z } = go.transform.position;
			const repels = door ? this._kinds[go.getComponent(DemoMeshRenderer)?.meshID === 'gate' ? 'Gate' : 'Door']!.repels : SOLID.repels;
			return door || (col?.solid && !col.isTrigger) ? [{ point: [x, z], facing: door?.axis === 'x' ? [1, 0] : [0, 1], shapes: door ? cell : footShapes({ w: col!.size.x, d: col!.size.z, round: col!.shape === 'cylinder' }), tags: SOLID.tags!, repels, id: idOf(go) }] : [];
		});
		return [...cells, ...props, ...things];
	}

	/**
	 * What a house of `kind` called `id` is built from, by its params: its rooms, its part, its roof, and its size, a House's
	 * own and another kind's most, or `within` a lot as its fill would stand, in cells; a house stands within one chunk.
	 */
	private buildOf(kind:string, id:string, { rooms, part, width, depth, roof, roofing }:{ readonly [arg:string]:unknown }, within?:string):HouseBuild {
		const lot = within === undefined ? undefined : this._plan?.getLot(within);
		const [most, mostDeep] = lot ? [0, 1].map((k) => lot.max[k]! - lot.min[k]! - 1) : [CHUNK_SIZE, CHUNK_SIZE];
		const [w, d] = kind === HOUSE ? [cellsOf(width, 6), cellsOf(depth, 5)] : [cellsOf(width, most!), cellsOf(depth, mostDeep!)];
		return { kind, seed: seedOf(id), rooms: typeof rooms === 'number' ? rooms : undefined, part: part === PlacePart.Outside ? part : undefined, width: clamp(w, 3, CHUNK_SIZE), depth: clamp(d, 3, CHUNK_SIZE), look: {
			...roof === undefined ? {} : { roofShape: roof as RoofShape },
			...roofing === undefined ? {} : { roof: roofing as RoofStyle },
		} };
	}

	/** The plan of house `id` built from `build`, facing `forward`. */
	private planFor(id:string, build:HouseBuild, forward:readonly number[] | undefined):HousePlan {
		if ('ring' in build) {
			// Its door is the one put in the fence.
			const box = boxShell(...build.ring, 'south');
			return { ...box, rows: box.rows.map((row) => row.replace(PLAN_DOOR, PLAN_WALL)), rooms: [] };
		}
		return planHouse({ ...build, name: id, facing: compassOf(stepOf(forward)) });
	}

	/** The way from `point` to the nearest street within {@link HOUSE_REACH} cells, as a tile step; none with none near. */
	private roadward(point:readonly number[]):number[] | undefined {
		const terrain = this._host.world.terrain;
		const { tx, tz } = terrain.tileCoordAt(point[0]!, point[1]!);
		const away = (c:TileCoord):number => Math.hypot(c.tx - tx, c.tz - tz);
		const near = minBy(tilesOf({ minTX: tx - HOUSE_REACH, maxTX: tx + HOUSE_REACH, minTZ: tz - HOUSE_REACH, maxTZ: tz + HOUSE_REACH })
			.filter((c) => STREETS.has(terrain.tileAt(c)?.def ?? '')), away);
		const [dx, dz] = near ? [near.tx - tx, near.tz - tz] : [0, 0];
		return !near ? undefined : Math.abs(dx) > Math.abs(dz) ? [Math.sign(dx), 0] : [0, Math.sign(dz) || 1];
	}

	/** The room of a house called `name` (its yard is none), as its cells' tiles. */
	private roomTiles(name:string):TileCoord[] | undefined {
		const room = houseSpaces(this._host.world.terrain).find((space) => space.name === name && !isYard(space.role));
		return room?.space.cells.map(([tx, tz]) => ({ tx, tz }));
	}

	/** The floor of the room called `name`, out to its walls' faces. */
	private roomBounds(name:string):Bounds | undefined {
		const tiles = this.roomTiles(name);
		const area = tiles && boundsOfTiles(tiles);
		const [lo, hi] = area ? [this._host.world.terrain.tileCenter({ tx: area.minTX, tz: area.minTZ }), this._host.world.terrain.tileCenter({ tx: area.maxTX, tz: area.maxTZ })] : [];
		return lo && hi && { minX: lo.x - CELL_SIZE / 2, maxX: hi.x + CELL_SIZE / 2, minZ: lo.z - CELL_SIZE / 2, maxZ: hi.z + CELL_SIZE / 2 };
	}

	/** Every room of every house, by name: its yard is none. */
	public getGroundPlaces():readonly string[] {
		return houseSpaces(this._host.world.terrain).filter((space) => !isYard(space.role)).map((space) => space.name);
	}

	/** A room of a house by its name (`HutBedroom`), as a place: its middle, and its cells across and down. */
	public getGroundPlace(name:string):GroundPlace | undefined {
		const tiles = this.roomTiles(name);
		const area = tiles && boundsOfTiles(tiles);
		return area && { point: this.middleOf(area), width: area.maxTX - area.minTX + 1, depth: area.maxTZ - area.minTZ + 1 };
	}

	/** Each of `places`, a house or a room of one, furnished anew (`refurnish`); refused, with nothing changed, when one is neither. */
	public furnish(places:readonly string[], seed:number, part?:PlacePart):Made {
		return this.kept(this.eachRoom('furnish', places, (place, i) => refurnish(this._host.world.terrain, place, seed + i, part)));
	}

	/** Each of `places`, a house or a room of one, emptied but for the kinds in `except` (`clearFurniture`); refused, with nothing changed, when one is neither. */
	public clear(places:readonly string[], except:readonly string[]):Made {
		return this.kept(this.eachRoom('clear', places, (place) => clearFurniture(this._host.world.terrain, place, except)));
	}

	/** `change` made to each of `places` for `verb`, all taken back when one is no house or room. */
	private eachRoom(verb:string, places:readonly string[], change:(place:string, i:number)=>(()=>void) | undefined):Made {
		const undos = places.map(change);
		const lost = places.find((place, i) => !undos[i]);
		const undo = ():void => undos.reverse().forEach((one) => one?.());
		if (lost !== undefined) {
			undo();
			return { ok: false, reason: (name) => `${name(lost)} is no house or room: ${verb} takes a house, or a room of one by its name (HutBedroom)` };
		}
		return { ok: true, undo };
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

	/** Where the middle of `area` is. */
	private middleOf(area:TileRect):number[] {
		const terrain = this._host.world.terrain;
		const [first, last] = [terrain.tileCenter({ tx: area.minTX, tz: area.minTZ }), terrain.tileCenter({ tx: area.maxTX, tz: area.maxTZ })];
		return [(first.x + last.x) / 2, (first.z + last.z) / 2];
	}

	/**
	 * Why nothing stands at `point`: in the water, or in a wall or the woods. Past the map's edge only water, as the land
	 * is drawn there: what is put on land there grows the map ({@link grounded}).
	 */
	private refusal([x, z]:readonly number[]):string | undefined {
		const terrain = this._host.world.terrain;
		const tile = terrain.tileAtWorld(x!, z!);
		if (!tile) {
			return groundWord(this.landAt([x!, z!])) === 'water' ? 'that spot is in the water' : undefined;
		}
		// A thin wall's cell is blocked to routes, but things stand in it beside the boards: a bed against a house's wall.
		if (TERRAIN[tile.def].thin) {
			return terrain.sample(x!, z!)?.solids?.some((box) => inBounds(box, x!, z!)) ? 'that spot is in a wall' : undefined;
		}
		return tile.surface === 'water' ? 'that spot is in the water' : tile.blocked ? 'that spot is in a wall or the woods: dig a clearing there first, and put it in=that clearing' : undefined;
	}

	/**
	 * Where on `thing` what is put on it stands: `point` on its highest open floor, else that floor's cell nearest it (a
	 * tower's top, never its stair); `point` on a thing that holds no ground.
	 */
	private topOf(thing:GameObject, point:readonly number[]):number[] {
		const terrain = this._host.world.terrain;
		const bounds = placeBounds(thing);
		if (!bounds) {
			return [...point];
		}
		const [from, to] = [terrain.tileCoordAt(bounds.minX + EDGE, bounds.minZ + EDGE), terrain.tileCoordAt(bounds.maxX - EDGE, bounds.maxZ - EDGE)];
		const heightAt = (at:TileCoord):number => {
			const tile = terrain.tileAt(at);
			return !tile || tile.blocked || tile.climb ? -Infinity : tile.height;
		};
		const floors = tilesOf({ minTX: from.tx, maxTX: to.tx, minTZ: from.tz, maxTZ: to.tz });
		const top = Math.max(...floors.map(heightAt));
		const here = terrain.tileCoordAt(point[0]!, point[1]!);
		if (top === -Infinity || heightAt(here) === top) {
			return [...point];
		}
		const away = (at:TileCoord):number => Math.hypot(at.tx - here.tx, at.tz - here.tz);
		const { x, z } = terrain.tileCenter(minBy(floors.filter((at) => heightAt(at) === top), away)!);
		return [x, z];
	}

	/** A thing of `kind` called `id` at `at`; past the map's edge on ground made there ({@link grounded}), but ground and buildings, which make their own. */
	public spawn(kind:string, id:string, at:Settled<GameObject>, seed = 0, params:{ readonly [arg:string]:StepArg } = {}):Made {
		const spawned = ():Made => this.spawnKind(kind, id, at, seed, params);
		return this.kept(this._kinds[kind]?.land || this._kinds[kind]?.build ? spawned() : this.grounded(at.point, spawned));
	}

	/**
	 * `place` done at `point`, which past the map's edge first grows the map to stand on: the land drawn there a pace
	 * round its cell, opened as {@link dig} opens ground (woods cleared, a beach left sand), taken back with it, and a
	 * note of how far past which edge it stands, so a spot that missed is seen (`it stands 2 paces past the map's west
	 * edge: the map grew to hold it`).
	 */
	private grounded(point:readonly number[], place:()=>Made):Made {
		const terrain = this._host.world.terrain;
		const [x, z] = point;
		if (terrain.tileAtWorld(x!, z!)) {
			return place();
		}
		const { tx, tz } = terrain.tileCoordAt(x!, z!);
		const map = tileBounds(terrain);
		const past:{ readonly [side in Side]:number } = { north: map.minTZ - tz, south: tz - map.maxTZ, east: tx - map.maxTX, west: map.minTX - tx };
		const where = SIDES.filter((side) => past[side] > 0).map((side, i) => (i === 0 ? `${past[side]} ${past[side] === 1 ? 'pace' : 'paces'} past the map's ${side} edge` : ` and ${past[side]} past its ${side} edge`)).join('');
		const ground = this.openGround(roundOf({ minTX: tx, maxTX: tx, minTZ: tz, maxTZ: tz }), OPENED);
		const made = place();
		if (!made.ok) {
			ground.undo();
			return made;
		}
		const grew = `it stands ${where}: the map grew to hold it`;
		return { ...made, note: made.note === undefined ? grew : (name) => `${grew}; ${showNamingText(made.note!, name)}`, undo: () => {
			made.undo?.();
			ground.undo();
		} };
	}

	private spawnKind(kind:string, id:string, at:Settled<GameObject>, seed:number, params:{ readonly [arg:string]:StepArg }):Made {
		const world = this._host.world;
		const person = PERSON_KINDS[kind];
		if (person) {
			return this.spawnPerson(person, id, at);
		}
		const { def, isItem, prop, isInChunk, land, build, line } = this._kinds[kind]!;
		if (build) {
			return build === 'house'
				? params.part === PlacePart.Inside ? this.fillShell(at.asked.in ?? '', params.rooms) : this.house(id, at, this.buildOf(kind, id, params, at.asked.in))
				: build === 'wall' ? this.buildWall(id, at, land!, kind)
					: build === 'tower' ? this.lay(id, { ...towerAt(world.terrain, at.point, stepOf(at.facing)), word: 'tower', isWall: false }) : this.buildOpening(build, id, at);
		}
		if (land) {
			return this.lay(id, { cells: at.asked.area ? cellsWithin(world.terrain, at.asked.area) : at.asked.path ? this.bandAlong(at.asked.path, line?.width ?? BAND) : groundAt(world.terrain, at.point, params, at.asked.paces), tile: land, word: kind.toLowerCase(), isWall: false });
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
		// An item put on someone is held or worn by them; with no free hand or place for it, it goes in what they carry,
		// else at their feet. Nothing they hold is moved to make room, so taking it back leaves them as they were.
		const wearer = isItem && at.asked.on?.getComponent(HumanBody) ? at.asked.on : undefined;
		if (wearer) {
			const item = instantiateDef(getDef(def), 1);
			item.name = id;
			item.id = id;
			const slot = freeSlotFor(wearer, item);
			if (slot && !equipItem(wearer, item, world, slot)) {
				return { ok: true, undo: () => takeOff(wearer, item) };
			}
			const why = item.Equipable ? 'no free hand or place for it' : 'not something to hold or wear';
			// An empty place in a bag: merged into a stack, it would lose its name.
			const pack = carryBags(wearer).find((bag) => bag.contents.length < bag.size);
			if (pack) {
				pack.contents.push(item);
				return { ok: true, note: (name) => `in what ${name(idOf(wearer))} carries: ${why}`, undo: () => removeFromBags(wearer, item) };
			}
			const dropped = this.spawnThing(def, id, at, !!isInChunk);
			return dropped.ok ? { ...dropped, note: (name) => `at ${name(idOf(wearer))}'s feet: ${why}, and no room in what they carry` } : dropped;
		}
		const holder = isItem && at.asked.in ? findObject(world, at.asked.in) : undefined;
		if (holder) {
			const item = instantiateDef(getDef(def), 1);
			item.name = id;
			item.id = id;
			// A thing whose controls use the item up (a cage its pigeons) holds it, as when it is dropped in.
			const bag = holder.getComponent(Container) ?? (isStockFor(this._host, holder, item) ? stockBag(holder) : undefined);
			if (bag) {
				bag.contents.push(item);
				return { ok: true, undo: () => {
					bag.contents = bag.contents.filter((other) => other !== item);
				} };
			}
		}
		return this.spawnThing(def, id, at, !!isInChunk);
	}

	/** The kit's thing of legend `def` called `id` at `at`, spawned as a map's glyph would be; `isInChunk`: drawn with its chunk, in a cell's middle. */
	private spawnThing(def:string, id:string, at:Placed, isInChunk:boolean):Made {
		const world = this._host.world;
		const [x, z] = at.point;
		const chunk = world.terrain.chunkAtWorld(x, z);
		// What it spawns past the map's edge has grown the map first (`grounded`).
		if (!chunk) {
			throw new Error(`${id} would stand off the map`);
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
		// What is worked by a panel of its own (a lift) has it put up with it.
		const rows = go.getComponent(Lift)?.rows;
		const controls = rows && this._host.arc?.getControls()?.addPanel({ on: id, rows });
		return { ok: true, undo: () => {
			controls?.removePanel(id);
			world.destroy(go);
			takeOut?.();
		} };
	}

	/** What it built by name `thing`: ground dug or laid, a wall, a house, or a window, a door or a gate in one. */
	private built(thing:string):Built | undefined {
		const [dug, ground, house, opening] = [this._digs.get(thing), this._laid.get(thing), this._houses.get(thing), this._openings.get(thing)];
		return dug
			? { undo: dug.undo, again: () => this.digRoom(dug.room, dug.order) }
			: house
				? { undo: house.undo, again: () => this.rebuild(thing, house, house.at, house.orders), to: (at, size) => (size && 'ring' in house.build
					? { ok: false, reason: (name) => `${name(thing)} is walled by its fences: lay them again at the size it should be` }
					: this.rebuild(thing, size ? this.resized(thing, house, size) : house, facingOr(at, house.at))) }
				: ground
					? { undo: ground.undo, again: () => this.lay(thing, ground, ground.order), to: (at) => {
						const moved = this.shifted(ground, at);
						return at.facing && moved.cells.every((cell, k) => cell.tx === ground.cells[k]!.tx && cell.tz === ground.cells[k]!.tz)
							? { ok: false, reason: (name) => `${name(thing)} has no front to turn: take it away and draw it through other points` }
							: this.lay(thing, { ...ground, ...moved });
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

	/** `thing` put at `at`, past the map's edge on ground made there ({@link grounded}); a house built again there, at a new `size` when given, furnished anew. */
	public move(thing:string, at:Placed, size?:Size):Made {
		const moved = ():Made => this.moveThing(thing, at, size);
		return this.kept(this.released(thing, this.built(thing) ? moved() : this.grounded(at.point, moved)));
	}

	private moveThing(thing:string, at:Placed, size?:Size):Made {
		const world = this._host.world;
		const held = findObject(world, thing) ? undefined : this.heldItem(thing);
		if (held) {
			// Out of the hands, the pack or the chest that holds it, it lies where they are, and moves as anything lying about.
			const putBack = held.takeOut();
			const { x, y, z } = held.holder.transform.position;
			const loose = spawnWorldItem(world, held.item, x, y, z);
			const moved = this.moveThing(thing, at, size);
			const undo = ():void => {
				world.remove(loose);
				putBack();
			};
			if (!moved.ok) {
				undo();
				return moved;
			}
			return { ...moved, undo: () => {
				moved.undo?.();
				undo();
			} };
		}
		const built = this.built(thing);
		if (built?.to) {
			built.undo();
			const moved = built.to(at, size);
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

	/**
	 * The item called `thing` that someone holds, wears or carries, or a chest or the like holds: who or what has it, and
	 * how to take it out of there, which gives back how to put it where it was.
	 */
	private heldItem(thing:string):{ item:ItemInstance; holder:GameObject; takeOut:()=>()=>void } | undefined {
		const world = this._host.world;
		const isIt = (item:ItemInstance | null | undefined):item is ItemInstance => !!item && (item.name === thing || item.id === thing);
		for (const holder of world.objects) {
			const human = holder.getComponent(HumanBody);
			const slot = human && BODY_SLOTS.find((one) => isIt(slotItem(human, one)));
			if (slot) {
				const item = slotItem(human!, slot)!;
				return { item, holder, takeOut: () => {
					takeOff(holder, item);
					return () => void equipItem(holder, item, world, slot);
				} };
			}
			const bag = carryBags(holder).find((one) => one.contents.some(isIt));
			const bagged = bag?.contents.find(isIt);
			if (bag && bagged) {
				return { item: bagged, holder, takeOut: () => {
					removeFromBags(holder, bagged);
					return () => void bag.contents.push(bagged);
				} };
			}
		}
		return undefined;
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
		return this.kept(this.copyThing(thing, as, at));
	}

	private copyThing(thing:string, as:string, at:Settled<GameObject>):Made {
		const built = this._houses.get(thing);
		if (built) {
			const named = <T extends { id:string }>(one:T):T => ({ ...one, id: as + (one.id.startsWith(thing) ? one.id.slice(thing.length) : one.id) });
			return this.rebuild(as, { ...built, door: built.door && named(built.door), openings: this.openingsOf(thing).map(named) }, facingOr(at, built.at));
		}
		const ground = this._laid.get(thing);
		if (ground) {
			return this.lay(as, { ...ground, ...this.shifted(ground, at), openings: [] });
		}
		const go = findObject(this._host.world, thing);
		const defID = go?.getComponent(Item)?.defID;
		const kind = defID ? pascalCase(getDef(defID).name) : go?.getComponent(Prop)?.word ?? (this._openings.has(thing) ? pascalCase(this._openings.get(thing)!.kind) : go?.name);
		if (!go || !kind || !this._kinds[kind]) {
			return { ok: false, reason: (name) => `${name(thing)} cannot be copied: make another` };
		}
		const made = this.spawn(kind, as, at);
		const contents = go.getComponent(Container)?.contents ?? [];
		this._host.world.findByID(as)?.getComponent(Container)?.contents.push(...structuredClone(contents));
		return made;
	}

	/** Takes it out of the world as a chunk parks it, so it can be put back whole. A dug place goes back to the land it was. */
	public remove(thing:string):Made {
		return this.kept(this.released(thing, this.removeThing(thing)));
	}

	/**
	 * `made`, what hung on a wall it moved or took away taken down with it, and when it moved or took away a lot's fill,
	 * that thing the hand's from here on: no drawing of the land takes it away or puts it back, but its undo.
	 */
	private released(thing:string, made:Made):Made {
		if (!made.ok) {
			return made;
		}
		const putUp = this.dropUnhung();
		const fill = [...this._fills].find(([, { lot }]) => `${lot.name}${lot.fill}` === thing);
		if (fill) {
			this._fills.delete(fill[0]);
		}
		return { ...made, undo: () => {
			made.undo?.();
			putUp();
			if (fill) {
				this._fills.set(...fill);
			}
		} };
	}

	private removeThing(thing:string):Made {
		const world = this._host.world;
		const built = this.built(thing);
		if (built) {
			built.undo();
			return { ok: true, undo: built.again };
		}
		const go = findObject(world, thing);
		// A gate asked away after its wall: gone already.
		if (!go && this._wentWithWall.has(thing)) {
			return { ok: true };
		}
		const held = go ? undefined : this.heldItem(thing);
		if (held) {
			return { ok: true, undo: held.takeOut() };
		}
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
		return this.kept(this.digRoom(room));
	}

	/** Dug as {@link dig} digs it; with the `order` it had, back in its old place, under whatever was laid or built over it since. */
	private digRoom(room:RoomSpec<GameObject>, order?:number):Made {
		const world = this._host.world;
		const terrain = world.terrain;
		const [x, z] = room.at.point;
		const [w, d] = [Math.max(1, Math.round(room.width)), Math.max(1, Math.round(room.depth))];
		const from = terrain.tileCoordAt(x - (w * CELL_SIZE) / 2 + CELL_SIZE / 2, z - (d * CELL_SIZE) / 2 + CELL_SIZE / 2);
		const area = { minTX: from.tx, maxTX: from.tx + w - 1, minTZ: from.tz, maxTZ: from.tz + d - 1 };
		const taken = order === undefined ? this.houseIn(area) : undefined;
		if (taken) {
			return { ok: false, reason: taken };
		}
		const ground = this.openGround(area, GRASS, order);
		const takeAway = this.markPlace(room.id, 'clearing', x!, z!, area);
		const undo = ():void => {
			takeAway();
			this._digs.delete(room.id);
			ground.undo();
		};
		this._digs.set(room.id, { room, order: ground.order, undo });
		return this.undoable(room.id);
	}

	/**
	 * `ground` over `area` (grass, or {@link OPENED}), the map grown to hold it, and a way from it to the map cleared; its
	 * sheet at `order`, else over all. Gives its sheet's order and what takes it up, dropping the chunks made past the
	 * edge that nothing is left in.
	 */
	private openGround(area:TileRect, ground:LayerTile, order?:number):{ order:number; undo:()=>void } {
		// A tile past it too, so the map's edge, which the outskirts carry on to the horizon, is never ground it dug.
		this.grow(roundOf(area));
		const sheet = this._layers.createSheet(TileLayer.Laid, undefined, order);
		this._layers.draw(sheet, [...this.wayFrom(area), ...tilesOf(area).map((at):[TileCoord, LayerTile] => [at, ground])]);
		return { order: sheet.order, undo: () => {
			this._layers.erase(sheet);
			this.dropBare();
		} };
	}

	/** Whether a fence or a house's wall or door stands at `at`. Read from the tiles, which are there with the house's chunk parked too. */
	private isHouse(at:TileCoord):boolean {
		const terrain = this._host.world.terrain;
		const tile = terrain.tileAt(at);
		return !!tile && (!!TERRAIN[tile.def].thin || terrain.entitiesAt(at).some((e) => e.def.startsWith('door')));
	}

	/** Why nothing may go over `area` (a wall may meet the walls it built: `meetsWalls`), when a wall, a fence or a house stands in it: a house's walls would go and its roof and door stay. */
	private houseIn(area:TileRect | readonly TileCoord[], meetsWalls = false):NamingText | undefined {
		const terrain = this._host.world.terrain;
		const hit = (Array.isArray(area) ? area : tilesOf(area as TileRect)).find((at) => meetsWalls ? this.isHouse(at) && this.wallAt(at) === undefined : this.isHouse(at) || this.wallAt(at) !== undefined);
		if (!hit) {
			return undefined;
		}
		const wall = this.wallAt(hit);
		if (wall !== undefined) {
			// A wall is a line, so its middle says little: what would cross it goes beside it or round its end.
			return (name) => `that spot is taken by ${name(wall)}: build beside it or round its end, never across it`;
		}
		const { x, z } = terrain.tileCenter(hit);
		const house = sceneBuildings(terrain).find((b) => x >= b.walls.minX - CELL_SIZE && x <= b.walls.maxX + CELL_SIZE && z >= b.walls.minZ - CELL_SIZE && z <= b.walls.maxZ + CELL_SIZE);
		const named = house?.door.name && (this._host.world.findNamed(house.door.name)?.getComponent(Door)?.buildingID ?? house.door.name.replace(/Door$/, ''));
		const reach = house ? Math.ceil(Math.max(house.walls.maxX - house.walls.minX, house.walls.maxZ - house.walls.minZ) / 2 / CELL_SIZE) + 2 : 0;
		return (name) => `that spot is taken by ${named ? name(named) : 'a house'}${named && reach ? `: keep ${reach} paces and more from the middle of ${name(named)} on every side` : ''}`;
	}

	/** The name of the wall it built that stands at `at`, the newest. */
	private wallAt(at:TileCoord):string | undefined {
		return this._layers.namesAt(at).find((name) => this._laid.get(name)?.isWall);
	}

	/** The map grown to hold `area`: a chunk of the land past its edge made wherever `area` runs out there, and in every hole that leaves in the map's rectangle. */
	private grow(area:TileRect):void {
		const terrain = this._host.world.terrain;
		const map = tileBounds(terrain);
		const missing = tilesOf(area).filter(({ tx, tz }) => !terrain.chunkAt(Math.floor(tx / CHUNK_SIZE), Math.floor(tz / CHUNK_SIZE)));
		terrain.batch(() => {
			for (const { tx, tz } of missing) {
				if (!terrain.chunkAt(Math.floor(tx / CHUNK_SIZE), Math.floor(tz / CHUNK_SIZE))) {
					terrain.register(outskirtChunk(terrain, map, Math.floor(tx / CHUNK_SIZE), Math.floor(tz / CHUNK_SIZE)));
				}
			}
			if (missing.length > 0) {
				fillHoles(terrain, map);
			}
		});
	}

	/** A way from `area` back to the map through what it ends in, `lanes` wide, cleared: never through what was built, a wall of the land plan's included. */
	private wayFrom(area:TileRect, lanes?:number):[TileCoord, LayerTile][] {
		const terrain = this._host.world.terrain;
		const isBuilt = (at:TileCoord):boolean => this.wallAt(at) !== undefined || !!TERRAIN[terrain.tileAt(at)!.def].thin || this._layers.tileOn(TileLayer.Land, at)?.def === 'wall';
		const cleared:[TileCoord, LayerTile][] = [];
		openBorder(terrain, tileBounds(terrain), area, (at) => cleared.push([at, clearingOf(terrain.tileAt(at)!.def)]), isBuilt, lanes);
		return cleared;
	}

	/** The cells of ground through `path`, `thick` cells across: along the map's edge, those on the map. */
	private bandAlong(path:readonly (readonly number[])[], thick:number):TileCoord[] {
		const { terrain } = this._host.world;
		const isOnMap = (at:TileCoord):boolean => !!terrain.tileAt(at);
		const middle = cellsAlong(terrain, path, 1);
		const isMiddle = new Set(middle.map(({ tx, tz }) => gridKey(tx, tz)));
		// Next to a wall the band narrows: its side cells skip the wall, and only its middle can run into one.
		const band = cellsAlong(terrain, path, thick).filter((at) => isMiddle.has(gridKey(at.tx, at.tz)) || this.wallAt(at) === undefined);
		return middle.every(isOnMap) ? band.filter(isOnMap) : band;
	}

	/** A wall called `id` of `tile` through the middles of the cells the points `at` asks for lie in. */
	private buildWall(id:string, at:Settled<GameObject>, tile:Tile, kind:string):Made {
		const { terrain } = this._host.world;
		const line = at.asked.path?.map(([x, z]) => terrain.tileCenter(terrain.tileCoordAt(x!, z!))).map(({ x, z }) => [x, z]);
		if (!line) {
			return { ok: false, reason: PATH_HINT };
		}
		const made = this.lay(id, { cells: cellsAlong(terrain, line, 1), line, tile, word: kind.toLowerCase(), isWall: true });
		return made.ok ? { ...made, path: line } : made;
	}

	/**
	 * Every cell of `cells` made `tile`, as a place called `id` of `word` (`wall`, `woods`), so it is seen, put by, moved and
	 * taken away whole; the map grown to hold them. `isWall`: no way is cleared through it. With the `order` it had, it goes
	 * back to its old place, under whatever was laid or built over it since.
	 */
	private lay(id:string, asked:Omit<Laid, 'undo' | 'order'>, order?:number):Made {
		const terrain = this._host.world.terrain;
		// Flat ground (a path, a yard, a pond) stops at a house and goes round it, door included: the house stays as it stands.
		const houses = order !== undefined || asked.isWall || asked.tiles ? [] : sceneBuildings(terrain).map((b) => b.walls);
		const isInHouse = (cell:TileCoord):boolean => {
			const { x, z } = terrain.tileCenter(cell);
			return houses.some((walls) => x > walls.minX - CELL_SIZE / 2 && x < walls.maxX + CELL_SIZE / 2 && z > walls.minZ - CELL_SIZE / 2 && z < walls.maxZ + CELL_SIZE / 2);
		};
		const kept = houses.length > 0 ? asked.cells.filter((cell) => !isInHouse(cell)) : asked.cells;
		const ground = kept.length < asked.cells.length ? { ...asked, cells: kept } : asked;
		const { cells, tile, word, isWall } = ground;
		if (cells.length === 0) {
			return { ok: false, reason: 'that spot is all house: lay it beside the house' };
		}
		const area = boundsOfTiles(cells);
		const taken = order === undefined ? this.houseIn(cells, isWall) : undefined;
		if (taken) {
			return { ok: false, reason: taken };
		}
		this.grow(area);
		const sheet = this._layers.createSheet(isWall || ground.tiles ? TileLayer.Built : TileLayer.Laid, id, order);
		const takeUp = this.drawn(sheet, cells.map((cell, k) => [cell, ground.tiles?.[k] ?? tile]));
		const [x, z] = this.middleOf(area);
		// Seen where it still shows: ground laid over it later hides it there.
		const spots = ():number[][] => cells.filter((cell) => terrain.tileAt(cell)?.def === tile.def).map((cell) => terrain.tileCenter(cell)).map((center) => [center.x, center.z]);
		const takeAway = this.markPlace(id, word, x!, z!, area, { spots });
		const laid:Laid = { ...ground, order: sheet.order, undo: () => {
			laid.openings = this.takeOutOf(id);
			laid.openings.forEach((opening) => this._wentWithWall.add(opening.id));
			takeAway();
			this._laid.delete(id);
			takeUp();
			this.dropBare();
		} };
		this._laid.set(id, laid);
		this.putIn(ground.openings, id);
		return this.undoable(id);
	}

	/** `tiles` drawn on `sheet`. Gives what takes them up. */
	private drawn(sheet:TileSheet, tiles:readonly (readonly [TileCoord, LayerTile])[]):()=>void {
		this._layers.draw(sheet, tiles);
		return () => this._layers.erase(sheet);
	}

	/** A place called `id` at `x`, `z`, seen as `word` (where it comes nearest, on the cells round `spots` when given), its ground `area` as its shape, which nothing runs into: what is put against its north side stands at its north edge. Gives what takes it away. */
	private markPlace(id:string, word:string, x:number, z:number, area:TileRect, seen:{ isForBuilders?:boolean; spots?:()=>(readonly number[])[] } = {}):()=>void {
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

	/** The cells of `ground` and the line it was built through, with its middle moved to `at`. */
	private shifted(ground:Laid, at:Pose):Pick<Laid, 'cells' | 'line'> {
		const [from, to] = [this.middleOf(boundsOfTiles(ground.cells)), at.point].map(([x, z]) => this._host.world.terrain.tileCoordAt(x!, z!));
		const [dx, dz] = [to.tx - from.tx, to.tz - from.tz];
		return {
			cells: ground.cells.map(({ tx, tz }) => ({ tx: tx + dx, tz: tz + dz })),
			...ground.line && { line: ground.line.map(([x, z]) => [x! + dx * CELL_SIZE, z! + dz * CELL_SIZE]) },
		};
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
		const cell = minBy(tilesOf({ minTX: lo.tx, maxTX: hi.tx, minTZ: lo.tz, maxTZ: hi.tz })
			.filter((c) => {
				const center = terrain.tileCenter(c);
				return terrain.tileAt(c)?.def === 'wood_wall' && straightRun(terrain, c) && (!isOnSide || sidePast(inside, center.x, center.z).side === side);
			}), away);
		return cell
			? this.open(kind, id, cell, kind === 'window' ? WINDOW_TILE : PLANK, idOf(house))
			: { ok: false, reason: (name) => `${name(idOf(house))} has no room left for a ${kind} ${isOnSide ? `in its ${side} wall: take out what is in it, or put it in another` : 'in its walls: take out what is in them'}` };
	}

	/** Clears the woods round a gate in `cell`, so that it leads somewhere; gives back what takes it back. */
	private clearRound({ tx, tz }:TileCoord):()=>void {
		const area = { minTX: tx - GATE_CLEAR, maxTX: tx + GATE_CLEAR, minTZ: tz - GATE_CLEAR, maxTZ: tz + GATE_CLEAR };
		// A tile past it too: the map's edge, which the outskirts carry on to the horizon, is never woods it cleared.
		this.grow(roundOf(area));
		return this.drawn(this._layers.createSheet(TileLayer.Laid), tilesOf(area).map((at) => [at, clearingOf('forest')]));
	}

	/** Wall cell `cell` made `tile`, with a window, a door or a gate called `id` in it, kept by its name with what it is `within`. */
	private open(kind:Opening['kind'], id:string, cell:TileCoord, tile:Tile, within:string | undefined):Made {
		const terrain = this._host.world.terrain;
		const isBlocked = (tx:number, tz:number):boolean => !!terrain.tileAt({ tx, tz })?.blocked;
		const takeUp = this.drawn(this._layers.createSheet(TileLayer.Built), [[cell, tile]]);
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
			takeUp();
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
		const cells = toMap(fences.flatMap(([, fence]) => fence.cells), (cell) => gridKey(cell.tx, cell.tz));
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
		const cell = minBy(ring.filter((c) => !isCorner(c)), away)!;
		const facing = cell.tz === box.maxTZ ? [0, 1] : cell.tz === box.minTZ ? [0, -1] : cell.tx === box.maxTX ? [1, 0] : [-1, 0];
		const center = terrain.tileCenter(cell);
		fences.forEach(([, fence]) => fence.undo());
		const layAgain = ():void => fences.forEach(([called, fence]) => this.lay(called, fence, fence.order));
		const made = this.house(name, { point, facing }, { ring: [w, d] }, { id, offset: [center.x - point[0]!, center.z - point[1]!] });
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
		const isWall = ({ tx, tz }:TileCoord):boolean => this.wallAt({ tx, tz }) !== undefined || world.terrain.tileAt({ tx, tz })?.def === 'wall';
		// Where the wall runs straight through, so the way through the gate is open on both sides; where it turns, wall stands behind it.
		const isStraight = ({ tx, tz }:TileCoord):boolean => {
			const [north, south, east, west] = [{ tx, tz: tz - 1 }, { tx, tz: tz + 1 }, { tx: tx + 1, tz }, { tx: tx - 1, tz }].map(isWall);
			return north === south && east === west && north !== east;
		};
		const straight = near.filter(isStraight);
		if (near.length > 0 && straight.length === 0) {
			return { ok: false, reason: 'a Gate goes where a wall runs straight, and this one turns at every cell: build a straight stretch where the gate goes' };
		}
		const cell = minBy(straight, away) ?? asked;
		const within = this.wallAt(cell);
		if (within === undefined && world.terrain.tileAt(cell)?.def !== 'wall') {
			return { ok: false, reason: 'a Gate goes in a wall: against=[Wall, side]' };
		}
		return this.open('gate', id, cell, BUILT_KINDS.Paving!.land!, within);
	}

	/**
	 * House `id` built from `build`, planned to face as `at` does (`buildHouse`), and kept by its name, so it can be moved
	 * and taken away whole. Its maker is told its rooms, when it has more than one.
	 */
	private house(id:string, asked:Pose, build:HouseBuild, door?:FrontDoor, orders?:HouseOrders):Made {
		// A house faces a side: asked to face between two (drawn turned on the map), it faces the nearer, and its maker is told.
		const [fx, fz] = asked.facing ?? [0, 0];
		const isSnapped = Math.min(Math.abs(fx!), Math.abs(fz!)) > SNAP_EPSILON;
		const side = stepOf(asked.facing);
		const at = isSnapped ? { ...asked, facing: [side.tx, side.tz] } : asked;
		const plan = this.planFor(id, build, at.facing);
		// A house over a built wall would cut that wall in pieces. Not a ring of fences: those walls are the house's own.
		const wall = 'ring' in build ? undefined : tilesOf(this.houseBox(at.point, [plan.width, plan.depth])).map((cell) => this.wallAt(cell)).find((one) => one !== undefined);
		if (wall !== undefined) {
			return { ok: false, reason: (name) => `that spot is taken by ${name(wall)}: a house goes beside a wall, never over it` };
		}
		const made = this.buildHouse(id, at, plan, door, orders);
		if (!this.hasOpenDoor(id, door)) {
			made.undo();
			// The ways it could face instead, its door on open ground, tried as it would be built.
			const ways = SIDES.filter((side) => {
				const facing = [SIDE_OFFSETS[side].tx, SIDE_OFFSETS[side].tz];
				if (isEqual(stepOf(facing), stepOf(at.facing)) || door) {
					return false;
				}
				const turned = this.planFor(id, build, facing);
				if (tilesOf(this.houseBox(at.point, [turned.width, turned.depth])).some((cell) => this.wallAt(cell) !== undefined)) {
					return false;
				}
				const tried = this.buildHouse(id, { ...at, facing }, turned);
				const isOpen = this.hasOpenDoor(id);
				tried.undo();
				return isOpen;
			});
			return { ok: false, reason: `its door would open onto a wall: ${ways.length > 0 ? `turn it with facing=${ways[0]}${ways.length > 1 ? ` (or ${ways.slice(1).join(' or ')})` : ''}` : 'turn it another way with facing='}` };
		}
		const house:House = {
			// Where it really stands: its chunk may have slid it.
			at: { ...at, point: made.point }, build, width: plan.width, depth: plan.depth, door, orders: made.orders, undo: () => {
				house.openings = this.takeOutOf(id);
				made.undo();
				this._houses.delete(id);
			},
		};
		this._houses.set(id, house);
		const rooms = plan.rooms.map(({ name }) => name);
		const note = [isSnapped && `turned to face ${compassOf(side)}: a house faces north, south, east or west`, rooms.length > 1 && `rooms ${nameList(rooms)}`].filter(Boolean).join('; ');
		return { ...this.undoable(id), ...note ? { note } : {} };
	}

	/** Whether house `id`'s door opens onto open ground: else its walls do not count as a house (a wall stands right outside it). */
	private hasOpenDoor(id:string, door?:FrontDoor):boolean {
		const doorID = door?.id ?? `${id}Door`;
		return sceneBuildings(this._host.world.terrain).some((b) => b.door.name === doorID);
	}

	/**
	 * House `was`, taken down, built again as `id` at `at`, with the windows and doors put in it since, turned with it;
	 * with `orders`, where its sheets lay.
	 */
	private rebuild(id:string, was:House, at:Pose, orders?:HouseOrders):Made {
		const turned = this.turned(was.at, at);
		const made = this.house(id, at, was.build, was.door && { id: was.door.id, offset: turned(was.door.offset) }, orders);
		if (made.ok) {
			this.putIn(was.openings, id, turned);
		}
		return made;
	}

	/** House `id` as `house` stands, planned anew at `size` with as many rooms, its entry where the plan puts it; a ring of fences as it is. */
	private resized(id:string, house:House, size:Size):House {
		if ('ring' in house.build) {
			return house;
		}
		const rooms = house.build.rooms ?? (this.planFor(id, house.build, house.at.facing).rooms.length || undefined);
		return { ...house, build: this.buildOf(house.build.kind, id, { ...house.build, ...size, rooms }), door: undefined };
	}

	/** The rooms of house `name`, built with only its outside, cut into it: `rooms` of them, or as its plan has them. */
	private fillShell(name:string, rooms:StepArg | undefined):Made {
		const shell = this._houses.get(name);
		if (!shell || 'ring' in shell.build || shell.build.part !== PlacePart.Outside) {
			return { ok: false, reason: SHELL_HINT };
		}
		shell.undo();
		const made = this.rebuild(name, { ...shell, build: { ...shell.build, part: PlacePart.Inside, ...typeof rooms === 'number' ? { rooms } : {} } }, shell.at);
		return { ...made, id: name, undo: () => {
			const full = this._houses.get(name);
			full?.undo();
			this.rebuild(name, { ...shell, openings: full?.openings }, shell.at);
		} };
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
		const isIn = (x:number, z:number):boolean => isInRect(area, terrain.tileCoordAt(x, z));
		const putBack:(()=>void)[] = [];
		for (const chunk of terrain.chunks) {
			for (const ent of chunk.entities.filter((e) => isTree(e.def))) {
				const { x, z } = chunk.worldCellCenter(ent.localX, ent.localZ);
				if (isIn(x, z)) {
					const go = world.objects.find((o) => o.getComponent(Tree)?.ent === ent);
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
	 * House `id` as `plan` draws it, around `at` (inside one chunk): its walls thin, of its look, with windows, a plank floor,
	 * and a door in each doorway, its entry first, or at `front`, where what stands inside stays; its rooms named as the
	 * plan names them, and a shell left bare. The kit roofs it, as a map's. The dressing follows once, built or taken down.
	 */
	private buildHouse(id:string, at:Pose, plan:HousePlan, front?:FrontDoor, orders?:HouseOrders):DrawnHouse {
		const terrain = this._host.world.terrain;
		const made = terrain.batch(() => this.drawHouse(id, at, plan, front, orders));
		return { ...made, undo: () => terrain.batch(made.undo) };
	}

	/** House `id` as {@link buildHouse} builds it, the dressing left to follow; its sheets at `orders`, else over all. */
	private drawHouse(id:string, at:Pose, plan:HousePlan, front?:FrontDoor, orders?:HouseOrders):DrawnHouse {
		const world = this._host.world;
		const terrain = world.terrain;
		const box = this.houseBox(at.point, [plan.width, plan.depth]);
		const round = roundOf(box);
		// Past the map's edge, its ground first, and a tile past its clearing: the map's edge, which the outskirts carry on to
		// the horizon, is never woods it cleared.
		this.grow(roundOf(round));
		const chunk = terrain.chunkAt(Math.floor(box.minTX / CHUNK_SIZE), Math.floor(box.minTZ / CHUNK_SIZE))!;
		const tileAt = ([x, y]:Cell):TileCoord => ({ tx: box.minTX + x, tz: box.minTZ + y });
		const isSame = (a:TileCoord, b:TileCoord):boolean => a.tx === b.tx && a.tz === b.tz;
		const cells = plan.rows.flatMap((row, y) => [...row].map((glyph, x) => ({ glyph, cell: tileAt([x, y]) }))).filter(({ glyph }) => glyph !== PLAN_LAND);
		const entry = front ? terrain.tileCoordAt(at.point[0]! + front.offset[0], at.point[1]! + front.offset[1]) : tileAt(plan.door);
		// The entry first: the kit finds the house from the first door in its walls.
		const doors = [entry, ...cells.filter(({ glyph, cell }) => glyph === PLAN_DOOR && !isSame(cell, entry)).map(({ cell }) => cell)];
		const { wall: look, ...roof } = plan.look ?? {};
		const wall:Tile = look ? { ...BUILT_KINDS.Fence!.land!, wall: { look } satisfies WallStyle } : BUILT_KINDS.Fence!.land!;
		// On the land under its middle, raised land included.
		const levels = landOf(this.landAt(this.middleOf(box)), 'meadow').height;
		// The woods a pace round it cleared, so it stands in a clearing one can walk round, not in the trees.
		const putBack = this.makeRoom(round, !!front);
		// And a path from there to the map's own ground, one cell wide: the forest stays.
		const [clearing, walls] = [this._layers.createSheet(TileLayer.Laid, undefined, orders?.clearing), this._layers.createSheet(TileLayer.Built, undefined, orders?.walls)];
		const closeUp = this.drawn(clearing, [...tilesOf(round).map((cell):[TileCoord, LayerTile] => [cell, clearingOf('forest')]), ...this.wayFrom(round, 1)]);
		const takeDown = this.drawn(walls, cells.map(({ glyph, cell }) => [cell, raisedBy(doors.some((door) => isSame(door, cell)) ? PLANK : glyph === PLAN_WALL ? wall : glyph === PLAN_WINDOW ? WINDOW_TILE : PLANK, levels)]));
		// Named before its doors come, which furnish it.
		const unname = terrain.nameRooms(plan.rooms.map(({ name, role, cells: floor }) => ({ name, role, cells: floor.map(tileAt) })));
		const unfurnish = plan.isShell ? terrain.setFurnishing(id, { only: [] }) : undefined;
		// A door in a wall running east and west turns on the other axis.
		const isBlocked = (tx:number, tz:number):boolean => !!terrain.tileAt({ tx, tz })?.blocked;
		const leaves = doors.map((cell, i) => this.spawnDoor('door', i === 0 ? front?.id ?? `${id}Door` : `${id}Door${i + 1}`, cell, isBlocked(cell.tx - 1, cell.tz) || isBlocked(cell.tx + 1, cell.tz) ? 'z' : 'x', i === 0 ? roof : {}));
		// Its furniture comes with the dressing, after the batch: called after the house by then. A house its walls join is
		// built again with it, its roof over both.
		rebuildHouses(world, chunk, { [front?.id ?? `${id}Door`]: id });
		return { point: this.middleOf(box), orders: { clearing: clearing.order, walls: walls.order }, undo: () => {
			[...leaves].reverse().forEach((leaf) => leaf.undo?.());
			unfurnish?.();
			unname();
			takeDown();
			closeUp();
			putBack();
			rebuildHouses(world, chunk);
			this.dropBare();
		} };
	}

	/** A door of legend `def` (`door`, `gate`) called `id` in `cell`, turning on `axis`, as a map's glyph is; a house's entry with its `roof`. */
	private spawnDoor(def:string, id:string, cell:TileCoord, axis:'x' | 'z', roof:Omit<BuildingLook, 'wall'> = {}):Made {
		const world = this._host.world;
		const chunk = world.terrain.chunkAt(Math.floor(cell.tx / CHUNK_SIZE), Math.floor(cell.tz / CHUNK_SIZE));
		// A door goes in a wall, which stands on the map.
		if (!chunk) {
			throw new Error(`${id} would stand off the map`);
		}
		const ent = { def, glyph: '', localX: cell.tx - chunk.origin.cx * CHUNK_SIZE, localZ: cell.tz - chunk.origin.cz * CHUNK_SIZE, name: id, axis, locked: false, ...roof };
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
		if (depth !== undefined && !hung) {
			return { ok: false, reason: 'it hangs on a wall: put it against one' };
		}
		const spot = { prop, x, y, z, yaw: at.facing ? yawToward(-at.facing[0]!, -at.facing[1]!) : 0, ...hung, name: id };
		terrain.addProp(spot);
		return { ok: true, undo: () => terrain.removeProp(propKey(spot)) };
	}

	/** Every prop that hangs on a wall with no wall left behind it taken down. Gives what puts them back. */
	private dropUnhung():()=>void {
		const terrain = this._host.world.terrain;
		const fallen = terrain.plan.props.filter((spot) => WALL_MOUNTED[spot.prop] !== undefined && onWall(terrain, [spot.prop], spot, WALL_MOUNTED[spot.prop]!).length === 0);
		const back = fallen.map((spot) => terrain.removeProp(propKey(spot)));
		return () => back.reverse().forEach((put) => put?.());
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

	/**
	 * What a load's replay made takes its saved state; what was added or moved blocks routes, sight and bodies this frame,
	 * not from the next physics step. What changed is which of its changes stand: `made 12` is there (`true`) or not.
	 */
	public commit():Changes {
		this._host.world.terrain.adopt();
		this._host.world.reindex();
		const changes:{ [key:string]:Changes[string] } = {};
		for (const n of this._made.keys()) {
			if (!this._committed.has(n)) {
				changes[madeKey(n)] = { before: null, after: true };
			}
		}
		for (const n of this._committed) {
			if (!this._made.has(n)) {
				changes[madeKey(n)] = { before: true, after: null };
			}
		}
		this._committed = new Set(this._made.keys());
		return changes;
	}

	/**
	 * The map as it stood at a commit: each change made since taken back by its own undo, the newest first. One taken back
	 * since that commit stays taken back (its builder took it back), and so does what the game itself saves (a person, an
	 * item lying about), which is not the map's.
	 */
	public apply(values:MapValues):Outcome {
		const gone = Object.keys(values).filter((key) => values[key] === null).map(madeNumber).filter((n) => this._made.has(n));
		for (const n of gone.sort((a, b) => b - a)) {
			// An undo can take others back with it (a wall its gate): those are gone already.
			this._made.get(n)?.();
		}
		return { ok: true };
	}

	/** `made`, its undo kept by its number until it is taken back. */
	private kept(made:Made):Made {
		const undo = made.undo;
		if (!made.ok || !undo) {
			return made;
		}
		const n = this._nextMade++;
		const takeBack = ():void => {
			this._made.delete(n);
			undo();
		};
		this._made.set(n, takeBack);
		return { ...made, undo: takeBack };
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
		go.parent = under;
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

/** The key a change numbered `n` stands under in the map's history. */
function madeKey(n:number):string {
	return `made ${n}`;
}

function madeNumber(key:string):number {
	return Number(key.slice('made '.length));
}

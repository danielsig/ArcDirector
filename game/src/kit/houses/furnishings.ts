import { gridKey, hash, NEIGHBORS4, type TileCoord } from '@arc-director/kindling';
import { furnish, type Cell, type Companion, type Furnishing, type PlacePart, type Piece, type Space } from 'arc-director';
import { getOrAdd, toMap, uniq, upperFirst } from 'arc-director/utils';
import { CELL_SIZE, TILE_HEIGHT } from '../../world/constants';
import type { GlyphTerrain } from '../../world/GlyphTerrain';
import { BROOM_REACH, isPropID, PROP_FOOTPRINT, PROP_TOP, type DressingProp, type PropID } from '../props/dressing-plan';
import { wallFaceInset } from '../walls/thin-wall';
import { sceneBuildings } from './buildings';
import { allRoadCells } from './roads';

/** What a room of a house is for: a house of one room is a `home`, the main room of several its `hall`, and `yard` the ground round the house. */
export type RoomRole = 'home' | 'hall' | 'kitchen' | 'bedroom' | 'storeroom' | 'yard';

/** Drawn up to the long side of a table, near enough to eat at it. */
const CHAIR:Companion = { kind: 'chair', forward: 0.63, isTurned: true, access: 'side' };
const LANTERN:Companion = { kind: 'lantern', right: -0.2, isOn: true, chance: 0.7 };
const BED:Piece = { kind: 'bed', at: 'wall', access: 'side' };
const BOOKSHELF:Piece = { kind: 'bookshelf', at: 'wall', access: 'front', window: 'avoid' };
const TRUNK:Piece = { kind: 'trunk', at: 'wall', access: 'front' };
const SHELF:Piece = { kind: 'shelf', at: 'wall', window: 'avoid', with: [{ kind: 'jars', isOn: true }] };
const BARREL:Piece = { kind: 'barrel', at: 'corner' };
const BROOM:Piece = { kind: 'broom', at: 'wall', chance: 0.7 };

/** What each kind of room is furnished with. */
export const FURNISHINGS:{ readonly [roomRole in RoomRole]:Furnishing } = {
	home: [{ pieces: [BED, { kind: 'table', at: 'open', with: [CHAIR, LANTERN] }, BOOKSHELF, TRUNK, { ...BARREL, chance: 0.5 }, BROOM] }],
	hall: [{ pieces: [{ kind: 'table', at: 'open', with: [CHAIR, { ...CHAIR, forward: -0.63, isTurned: false }, LANTERN] }, BOOKSHELF, { kind: 'bench', at: 'wall', access: 'front' }, { ...BARREL, chance: 0.5 }, BROOM] }],
	bedroom: [{ pieces: [BED, TRUNK, { ...BOOKSHELF, chance: 0.5 }, { kind: 'basket', at: 'corner', chance: 0.5 }] }],
	kitchen: [{ pieces: [{ kind: 'table', at: 'open', with: [CHAIR, LANTERN] }, SHELF, { kind: 'pots', at: 'wall' }, BARREL, { kind: 'sacks', at: 'corner', chance: 0.6 }, BROOM] }],
	storeroom: [{ density: 1, order: 0.4, pieces: [{ kind: 'barrel' }, { kind: 'crate', with: [{ kind: 'bucket', isOn: true, chance: 0.3 }] }, { kind: 'sacks' }, { kind: 'pots' }, { kind: 'basket' }] }],
	yard: [
		{ clearance: 0.4, pieces: [
			{ kind: 'bench', at: 'wall', access: 'front' },
			{ kind: 'flowerbed', at: 'wall', window: 'seek' },
			{ kind: 'woodpile', at: 'wall', chance: 0.7 },
			{ kind: 'barrel', at: 'wall', chance: 0.8, with: [{ kind: 'bucket', right: 0.5, forward: 0.1 }] },
			{ kind: 'broom', at: 'wall', chance: 0.6 },
			{ kind: 'weaponRack', at: 'wall', chance: 0.4 },
		] },
		{ clearance: 0.8, order: 0.5, pieces: [
			{ kind: 'wheelbarrow', at: 'open', chance: 0.3, with: [{ kind: 'crate', right: 0.9, forward: 0.5 }, { kind: 'sacks', right: -0.9, forward: -0.4, chance: 0.6 }] },
		] },
	],
};

/** The ground a prop takes, in cells, across and front to back: its footprint, or for what bodies walk through, what it hangs or leans over. */
function sizeOf(kind:string):readonly [number, number] {
	const foot = isPropID(kind) ? PROP_FOOTPRINT[kind] : null;
	return foot ? [foot.w / CELL_SIZE, (foot.round ? foot.w : foot.d) / CELL_SIZE] : kind === 'broom' ? [0.3, BROOM_REACH * 2] : [0.74, 0.2];
}

/** A room of a house, or its yard, as `furnish` takes it: its own seed, its floor's height, and the props the map put there itself. */
export interface RoomSpace {
	/** A house's one room goes by the house's name, one of several by house and role (`LodgeBedroom`, `LodgeBedroom2`), its yard as `LodgeYard`. */
	name:string;
	house:string;
	role:RoomRole;
	space:Space;
	seed:number;
	y:number;
	has:PropID[];
}

/** How many cells out from its walls a house's yard reaches. */
const YARD = 3;

/** How a gamemaster had a room or a yard furnished: laid out by `seed` in place of its own, and of that only the kinds in `only`. */
export interface Refurnishing {
	seed?:number;
	only?:readonly string[];
}

/** The rooms and yards each terrain had at a revision, so naming a room does not look through every house. */
const spacesOf = new WeakMap<GlyphTerrain, { revision:number; spaces:readonly RoomSpace[] }>();

/**
 * Every room and yard of the houses the map leaves bare (no prop glyph on their floor): a room is the floor that thin
 * walls and doors close in, and the yard the open ground at the floor's height within a few cells of the walls and no
 * nearer another house's, with
 * the roads and whatever stands there blocked. Found again only once the terrain has changed (`revision`).
 */
export function houseSpaces(terrain:GlyphTerrain):readonly RoomSpace[] {
	const known = spacesOf.get(terrain);
	if (known?.revision !== terrain.revision()) {
		spacesOf.set(terrain, { revision: terrain.revision(), spaces: findSpaces(terrain) });
	}
	return spacesOf.get(terrain)!.spaces;
}

/** Every room and yard as {@link houseSpaces} gives them, found anew. */
function findSpaces(terrain:GlyphTerrain):RoomSpace[] {
	const keyOf = ({ tx, tz }:TileCoord):number => gridKey(tx, tz);
	const cellOf = ({ tx, tz }:TileCoord):Cell => [tx, tz];
	const things = new Map<number, string[]>();
	for (const chunk of terrain.chunks) {
		for (const ent of chunk.entities) {
			getOrAdd(things, keyOf(chunk.tileCoord(ent.localX, ent.localZ)), () => []).push(ent.def);
		}
	}
	const isDoor = (c:TileCoord):boolean => !!things.get(keyOf(c))?.some((def) => def === 'door' || def === 'door_flipped');
	const roads = new Set(allRoadCells(terrain).map((c) => keyOf(terrain.tileCoordAt(c.x, c.z))));
	const houses = sceneBuildings(terrain);
	// Each house's wall line, in tiles: a wall that stands on the edge of its cells takes the cells inside it.
	const boxes = houses.map(({ walls }) => ({ lo: terrain.tileCoordAt(walls.minX + 1e-3, walls.minZ + 1e-3), hi: terrain.tileCoordAt(walls.maxX - 1e-3, walls.maxZ - 1e-3) }));
	const tilesIn = (n:number, pad = 0):TileCoord[] => {
		const { lo, hi } = boxes[n]!;
		const out:TileCoord[] = [];
		for (let tz = lo.tz - pad; tz <= hi.tz + pad; tz++) {
			for (let tx = lo.tx - pad; tx <= hi.tx + pad; tx++) {
				out.push({ tx, tz });
			}
		}
		return out;
	};
	// Each cell within a yard of a house, by the number of the nearest house (the first of a tie) and how far out: 0 within its walls.
	const nearest = new Map<number, { n:number; away:number }>();
	boxes.forEach(({ lo, hi }, n) => tilesIn(n, YARD).forEach((c) => {
		const away = Math.max(lo.tx - c.tx, c.tx - hi.tx, lo.tz - c.tz, c.tz - hi.tz, 0);
		if (away < (nearest.get(keyOf(c))?.away ?? Infinity)) {
			nearest.set(keyOf(c), { n, away });
		}
	}));
	return houses.flatMap((house, n) => {
		const inside = tilesIn(n);
		const floor = inside.filter((c) => terrain.tileAt(c)?.blocked === false && !isDoor(c));
		const propsOn = (cells:TileCoord[]):PropID[] => cells.flatMap((c) => things.get(keyOf(c)) ?? []).filter(isPropID);
		if (propsOn(floor).length > 0) {
			return [];
		}
		const front = house.chunk.tileCoord(house.door.localX, house.door.localZ);
		const level = terrain.tileAt(front)?.height ?? 0;
		const walls = inside.filter((c) => terrain.tileAt(c)?.blocked && !isDoor(c));
		const wallGap = wallFaceInset(walls[0] && terrain.tileAt(walls[0])) / CELL_SIZE;
		const seedOf = (i:number):number => Math.floor(hash(front.tx, front.tz, i) * 0x100000000);
		const blocked = (cells:TileCoord[]):Cell[] => cells.filter((c) => things.has(keyOf(c)) || roads.has(keyOf(c))).map(cellOf);
		const beside = (cells:TileCoord[], is:(c:TileCoord)=>boolean):Cell[] => {
			const found = new Map<number, Cell>();
			cells.flatMap((c) => NEIGHBORS4.map(([dx, dz]) => ({ tx: c.tx + dx, tz: c.tz + dz }))).filter(is).forEach((c) => found.set(keyOf(c), cellOf(c)));
			return [...found.values()];
		};
		const isWindow = (c:TileCoord):boolean => terrain.tileAt(c)?.def === 'window';
		// The rooms: the floor cells that join, but for ground the walls leave out of a box that is not square (on its edge, where only walls stand).
		const { lo, hi } = boxes[n]!;
		const isOnEdge = ({ tx, tz }:TileCoord):boolean => tx === lo.tx || tx === hi.tx || tz === lo.tz || tz === hi.tz;
		const left = toMap(floor, keyOf);
		const rooms:TileCoord[][] = [];
		for (const start of floor) {
			if (!left.delete(keyOf(start))) {
				continue;
			}
			const room = [start];
			for (const c of room) {
				for (const [dx, dz] of NEIGHBORS4) {
					const next = left.get(gridKey(c.tx + dx, c.tz + dz));
					if (next && left.delete(keyOf(next))) {
						room.push(next);
					}
				}
			}
			if (!room.some(isOnEdge)) {
				rooms.push(room);
			}
		}
		const named = new Map<string, number>();
		const out = rooms.map((room, i):RoomSpace => {
			const openings = beside(room, isDoor);
			const planned = room.map((c) => terrain.roomAt(c)).find((one) => one !== undefined);
			// As its plan names it, furnished by its role as far as there are furnishings for it; else the room the front door
			// opens into is the hall, and of the rest a closet is a storeroom.
			const role:RoomRole = rooms.length === 1 ? 'home' : planned ? (planned.role in FURNISHINGS ? planned.role as RoomRole : 'hall') : openings.some(([tx, tz]) => tx === front.tx && tz === front.tz) ? 'hall' : room.length <= 4 ? 'storeroom' : 'bedroom';
			const title = rooms.length === 1 ? house.name : `${house.name}${upperFirst(role)}`;
			const nth = (named.get(title) ?? 0) + 1;
			named.set(title, nth);
			return { name: planned?.name ?? (nth > 1 ? `${title}${nth}` : title), house: house.name, role, seed: seedOf(i), y: level * TILE_HEIGHT, has: [], space: { cells: room.map(cellOf), blocked: blocked(room), openings, windows: beside(room, isWindow), wallGap } };
		});
		const yard = tilesIn(n, YARD).filter((c) => nearest.get(keyOf(c))!.n === n && nearest.get(keyOf(c))!.away > 0 && terrain.tileAt(c)?.blocked === false && terrain.tileAt(c)!.height === level);
		out.push({ name: `${house.name}Yard`, house: house.name, role: 'yard', seed: seedOf(rooms.length), y: level * TILE_HEIGHT, has: propsOn(yard), space: { cells: yard.map(cellOf), blocked: blocked(yard), openings: inside.filter(isDoor).map(cellOf), walls: walls.map(cellOf), windows: walls.filter(isWindow).map(cellOf), wallGap } });
		return out;
	});
}

/** The props each room was last furnished with, by all it was furnished from. */
const furnished = new WeakMap<GlyphTerrain, Map<string, DressingProp[]>>();

/** The props of every bare house's rooms and yard (`houseSpaces`), each furnished by its role (`FURNISHINGS`) but for what the map put there, as a gamemaster had it (`GlyphTerrain.setFurnishing`). */
export function roomProps(terrain:GlyphTerrain):DressingProp[] {
	// A room furnished as before is not furnished again, so a house built does not furnish every other.
	const was = furnished.get(terrain);
	const now = new Map<string, DressingProp[]>();
	furnished.set(terrain, now);
	return houseSpaces(terrain).flatMap(({ name, role, space, seed, y, has }) => {
		const how = terrain.getFurnishing(name);
		const key = JSON.stringify([role, space, how, seed, y, has]);
		const props = now.get(key) ?? was?.get(key) ?? furnishRoom(role, space, how?.seed ?? seed, y, has, how?.only);
		now.set(key, props);
		return props;
	});
}

/** The props of a room of `role`, furnished by `seed` but for what the map put there (`has`), of the kinds in `only` if given. */
function furnishRoom(role:RoomRole, space:Space, seed:number, y:number, has:readonly PropID[], only:readonly string[] | undefined):DressingProp[] {
	const stays = (kind:string):boolean => !only || only.some((word) => word.toLowerCase() === kind.toLowerCase());
	const groups = FURNISHINGS[role].map((group) => ({ ...group, pieces: group.pieces.filter((piece) => !has.some((prop) => prop === piece.kind)) }));
	return furnish(space, groups, seed, sizeOf)
		.filter(({ kind, on }) => stays(kind) && (!on || stays(on)))
		.flatMap(({ kind, at, facing, turn, on }) => (isPropID(kind) ? [{ prop: kind, x: at[0] * CELL_SIZE, y: y + (on && isPropID(on) ? PROP_TOP[on] ?? 0 : 0), z: at[1] * CELL_SIZE, yaw: Math.atan2(facing[0], facing[1]) + (turn ?? 0) }] : []));
}

/**
 * `place` furnished anew by `seed`, every kind of its furniture back: a room or a yard by name (whatever `part` says),
 * or a house, all of it, its rooms (`inside`) or its yard (`outside`). Gives what puts it back; none when
 * nothing furnished goes by that name.
 */
export function refurnish(terrain:GlyphTerrain, place:string, seed:number, part?:PlacePart):(()=>void) | undefined {
	return setEach(terrain, place, part, (name, i) => ({ seed: seed + i }));
}

/** `place` (as {@link refurnish} takes it, all of a house) left as it stands but for the kinds not in `except`: all of it taken out when none are. */
export function clearFurniture(terrain:GlyphTerrain, place:string, except:readonly string[] = []):(()=>void) | undefined {
	return setEach(terrain, place, undefined, (name) => ({ ...terrain.getFurnishing(name), only: except }));
}

/** Each room and yard `place` names furnished as `how` says; what puts them back, or none when it names none. */
function setEach(terrain:GlyphTerrain, place:string, part:PlacePart | undefined, how:(name:string, i:number)=>Refurnishing):(()=>void) | undefined {
	const names = houseSpaces(terrain)
		.filter(({ name, house, role }) => (name === place && name !== house) || (house === place && (!part || (part === 'outside') === (role === 'yard'))))
		.map(({ name }) => name);
	const undos = terrain.batch(() => uniq(names).map((name, i) => terrain.setFurnishing(name, how(name, i))));
	return undos.length > 0 ? () => terrain.batch(() => undos.forEach((undo) => undo())) : undefined;
}

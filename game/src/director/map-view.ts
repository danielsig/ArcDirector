import type { Component, GameObject, TileCoord } from '@arc-director/kindling';
import type { Landmark, MapDrawing, MapView } from 'arc-director';
import { HumanBody, idOf } from '../engine/components';
import type { DemoWorld } from '../engine/demo-world';
import { CELL_SIZE } from '../world/constants';
import { TERRAIN } from '../world/terrain-kinds';
import { HOUSE_WALL_COLOR, TILE_KINDS, tileFill, tileKind } from '../world/tile-fill';
import type { Tile } from '../world/demo-chunk';
import { markSymbol } from './map-marks';
import { Bridge, BridgeLever } from '../kit/bridge/bridge';
import { Chest } from '../kit/chests/chest';
import { Door } from '../kit/door/door';
import { Interior } from '../kit/houses/interior';

/** A piece of land laid by name, or a built wall: its tile, the cells it covers, and the points `[x, z]` a wall built through them runs along. */
export interface LaidLand {
	id:string;
	tile:Tile;
	cells:readonly TileCoord[];
	line?:readonly (readonly number[])[];
}

/** What a scene that builds adds to its maps: the land laid by name, and the land under each wall. */
export interface BuiltLand {
	laid:readonly LaidLand[];
	/** The tile under the wall at `at`, where a wall stands: the wall is drawn as its line, over the land it stands in. */
	underWall(at:TileCoord):Tile | undefined;
}

/** The class an SVG map gives a room of the scene. It says the room is a place, not a thing that could be in the way. */
const PLACE_KIND = 'place-name-nothing-built';
/** The class an SVG map gives a house. */
const HOUSE_KIND = 'house';
/** The class an SVG map gives a house's door. The house is drawn with its walls, so the door lies inside its rectangle. */
const HOUSE_DOOR_KIND = 'door-in-its-house-wall';

/** The least zoom that shows doors, chests and the like. */
const DETAIL_ZOOM = 0.45;

const LANDMARKS:{ [symbol:string]:string } = {
	'🏠': 'Cottage',
	'🚪': 'CottageDoor',
	'🔥': 'CottageHearth',
	'🎚️': 'BridgeLever',
	'🌉': 'Bridge',
	'⚙️': 'BridgeCrank',
	'🍄': 'FireMushroom',
	'🌙': 'MoonMushroom',
	'⛩️': 'EastGate',
	'🏯': 'WestGate',
	'🕸️': 'Cobweb',
	'🗿': 'RiddleStone',
	'🔒': 'SealedDoor',
	'⚱️': 'OssuaryChest',
	'🔐': 'CryptGate',
	'🏛️': 'HoardGate',
	'💰': 'HoardChest',
	'🧍': 'Player',
};

/** How long the land's longest side is: how far a map must show from one edge for the whole of it. */
export function landSize(world:DemoWorld):number {
	const land = world.terrain.bounds();
	return land ? Math.max(land.maxX - land.minX, land.maxZ - land.minZ) : CELL_SIZE;
}

/**
 * What the tiles in `view` look like, and what stands there that `who` may see. It tells nothing of a player `who` may
 * not see. Each piece of `land` laid by name, and each wall, is a landmark with its land's kind and its cells, so an
 * SVG map draws that land under its name; a wall built through points is the line through them, a tile wide.
 */
export function drawMap(world:DemoWorld, who:string, { from, to, zoom, at }:MapView, { laid, underWall }:BuiltLand = { laid: [], underWall: () => undefined }):MapDrawing | undefined {
	const target = at === undefined ? undefined : world.findNamed(at);
	if (target?.getComponent(HumanBody) && !world.npcCanSee(target)) {
		return undefined;
	}
	// Draw the whole tiles the view lies on, so the land is drawn where it really is.
	const [first, last] = [from.map((v) => Math.floor(v / CELL_SIZE) * CELL_SIZE), to.map((v) => Math.ceil(v / CELL_SIZE) * CELL_SIZE)];
	const [columns, rows] = [0, 1].map((i) => Math.max(1, Math.round((last[i] - first[i]) / CELL_SIZE)));
	const houses:{ from:number[]; to:number[] }[] = [];
	world.forEachComponent(Interior, (inside) => {
		if (!inside.room) {
			houses.push(tilesRound(inside));
		}
	});
	const colors = Array.from(Array(rows).keys(), (row) => Array.from(Array(columns).keys(), (column) => {
		const [x, z] = [first[0] + (column + 0.5) * CELL_SIZE, first[1] + (row + 0.5) * CELL_SIZE];
		const tile = world.terrain.tileAtWorld(x, z);
		if (tile && TERRAIN[tile.def].thin && houses.some((house) => x > house.from[0] && x < house.to[0] && z > house.from[1] && z < house.to[1])) {
			return HOUSE_WALL_COLOR;
		}
		const land = tile && (underWall(world.terrain.tileCoordAt(x, z)) ?? tile);
		return land ? tileFill(land.def, land.blocked, land.height) : undefined;
	}));
	const marks = laid.map(({ id, tile, cells, line }):Landmark => ({
		id,
		symbol: symbolFor(id),
		kind: tileKind(tile.def, tile.blocked, tile.height),
		spots: cells.map((cell) => world.terrain.tileCenter(cell)).map(({ x, z }) => [x, z]),
		...line && { line: line.map(([x, z]) => [x!, z!]), width: CELL_SIZE },
	}));
	return { colors, from: first, to: last, landmarks: [...marks, ...landmarksFor(world, who, zoom >= DETAIL_ZOOM)], kinds: TILE_KINDS };
}

/** Two corners of the tiles a house stands on, its walls' tiles included. */
function tilesRound({ bounds: { minX, maxX, minZ, maxZ } }:Interior):{ from:number[]; to:number[] } {
	return { from: [minX, minZ].map((v) => Math.floor(v / CELL_SIZE) * CELL_SIZE), to: [maxX, maxZ].map((v) => Math.ceil(v / CELL_SIZE) * CELL_SIZE) };
}

function landmarksFor(world:DemoWorld, who:string, detail:boolean):Landmark[] {
	const out = new Map<string, Landmark>();
	const add = (go:GameObject, id:string, symbol = symbolFor(id)):void => {
		if (id && !out.has(id)) {
			out.set(id, { id, symbol });
		}
	};
	world.forEachComponent(HumanBody, (body, go) => {
		if (go.id !== who && world.npcCanSee(go)) {
			add(go, markName(go));
		}
	});
	// A room of the scene (a meadow, a crypt hall) is a named place on the ground, nothing built. A house takes up every tile its walls stand on.
	world.forEachComponent(Interior, (inside, go) => {
		const id = markName(go);
		if (id && !out.has(id) && !inside.sense().isGone) {
			out.set(id, { id, symbol: symbolFor(id), ...inside.room ? { kind: PLACE_KIND } : { kind: HOUSE_KIND, ...tilesRound(inside) } });
		}
	});
	world.forEachComponent(Door, ({ buildingID }, go) => {
		const id = markName(go);
		if (buildingID && id && !out.has(id)) {
			out.set(id, { id, symbol: symbolFor(id), kind: HOUSE_DOOR_KIND });
		}
	});
	for (const [symbol, name] of Object.entries(LANDMARKS)) {
		const go = world.findNamed(name);
		if (go && (!go.getComponent(HumanBody) || world.npcCanSee(go))) {
			add(go, name, symbol);
		}
	}
	if (detail) {
		for (const kind of [Door, Chest, Bridge, BridgeLever]) {
			world.forEachComponent<Component>(kind, (c, go) => add(go, markName(go)));
		}
	}
	return [...out.values()];
}

function symbolFor(label:string):string {
	for (const [symbol, name] of Object.entries(LANDMARKS)) {
		if (name === label) {
			return symbol;
		}
	}
	return markSymbol(label);
}

function markName(go:GameObject):string {
	return idOf(go) || go.name;
}

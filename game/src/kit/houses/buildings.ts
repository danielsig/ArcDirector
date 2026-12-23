import { boundsOf, inBounds, SIDE_OFFSETS, type Bounds } from '@arc-director/kindling';
import { range } from 'arc-director/utils';
import type { DemoChunk, ChunkEntity, Tile } from '../../world/demo-chunk';
import type { GlyphTerrain } from '../../world/GlyphTerrain';
import { CELL_SIZE } from '../../world/constants';
import type { RoofShape, RoofStyle } from '../../world/decode-glyph-chunk';
import type { HouseRole } from './furnishings';
import { isFence, wallStyle } from '../walls/thin-wall';
import { TERRAIN } from '../../world/terrain-kinds';
import { hearth } from '../hearth/hearth';
import type { Thing } from '../thing';

/** Where a door is (its cell's world center) and which way is out (`dx`, `dz`, one of them ±1). */
export type DoorAnchor = { x:number; z:number; dx:number; dz:number };

/**
 * A house: a ring of thin walls with a door in it, named after its door (`HutDoor` makes `Hut`). A side may be a
 * stone wall it stands against instead: its thin walls then run up to the stone, and the house reaches it.
 */
export interface Building {
	name:string;
	chunk:DemoChunk;
	door:ChunkEntity;
	roof:RoofStyle;
	roofShape:RoofShape;
	/** Where its first fireplace stands, the middle of its cell, if it has one inside. */
	fireplace?:{ x:number; z:number };
	/** How many chimneys rise from its roof: none without a fireplace, else as many as its door's legend says, one when unset. */
	chimneys:number;
	/** How many floors it shows: the ground floor, walked in, and a facade of the rest above its walls. */
	floors:number;
	dormers:number;
	/** How steep its roof is, in degrees. */
	pitch:number;
	role?:HouseRole;
	/** Who owns it, by id, as its door's legend says. */
	owner?:string;
	/** How tall its thin walls stand, in meters: the roof's eaves. */
	wallHeight:number;
	/** Out of the door: from the floor inside it to the ground outside it. */
	out:DoorAnchor;
	/** Where the walls stand: down the middle of the thin walls, and on the face of any stone wall. */
	walls:Bounds;
	/** Inside the walls, up to their faces. */
	inside:Bounds;
	/** The rectangles its floor plan splits into, largest first, each out to the walls' line and under a roof of its own. */
	wings:Bounds[];
}

/** A rectangle of cells, `[minX, minZ, maxX, maxZ]`, its ends included. */
export type CellRect = [number, number, number, number];

/** Rectangles that cover the cells of `box` that `isIn` takes, each once: each the largest left, so the largest first. */
export function splitRects(isIn:(x:number, z:number)=>boolean, [x0, z0, x1, z1]:CellRect):CellRect[] {
	const taken = new Set<string>();
	const areaOf = (rect:CellRect | undefined):number => (rect ? (rect[2] - rect[0] + 1) * (rect[3] - rect[1] + 1) : 0);
	const rects:CellRect[] = [];
	for (;;) {
		let best:CellRect | undefined;
		for (let z = z0; z <= z1; z++) {
			for (let x = x0; x <= x1; x++) {
				// Row by row down from here, as wide as every row so far is free.
				for (let w = x1 - x + 1, d = 0; w > 0 && z + d <= z1; d++) {
					let run = 0;
					while (run < w && isIn(x + run, z + d) && !taken.has(`${x + run},${z + d}`)) {
						run++;
					}
					w = run;
					best = w > 0 && areaOf([x, z, x + w - 1, z + d]) > areaOf(best) ? [x, z, x + w - 1, z + d] : best;
				}
			}
		}
		if (!best) {
			return rects;
		}
		rects.push(best);
		for (let z = best[1]; z <= best[3]; z++) {
			for (let x = best[0]; x <= best[2]; x++) {
				taken.add(`${x},${z}`);
			}
		}
	}
}

/** The cells joined to `from` through cells `can` takes, as `x,z` keys, `from` included. */
function flood(from:readonly [number, number][], can:(lx:number, lz:number)=>boolean):Set<string> {
	const seen = new Set(from.map(([lx, lz]) => `${lx},${lz}`));
	const todo = [...from];
	while (todo.length > 0) {
		const [lx, lz] = todo.pop()!;
		for (const { tx: dx, tz: dz } of Object.values(SIDE_OFFSETS)) {
			const key = `${lx + dx},${lz + dz}`;
			if (!seen.has(key) && can(lx + dx, lz + dz)) {
				seen.add(key);
				todo.push([lx + dx, lz + dz]);
			}
		}
	}
	return seen;
}

/** What {@link findBuildings} found on each chunk, at the chunk's terrain revision then. */
const builtOn = new WeakMap<DemoChunk, { revision:number; buildings:Building[] }>();

/** Every house of the scene, as {@link findBuildings} finds them: a chunk is looked over again only once it has changed (`Terrain.revision`). */
export function sceneBuildings(terrain:GlyphTerrain):Building[] {
	return terrain.chunks.flatMap((chunk) => {
		const revision = terrain.revision(chunk);
		let known = builtOn.get(chunk);
		if (known?.revision !== revision) {
			known = { revision, buildings: findBuildings([chunk], terrain.chunks) };
			builtOn.set(chunk, known);
		}
		return known.buildings;
	});
}

const isDoor = (e:ChunkEntity):boolean => e.def === 'door' || e.def === 'door_flipped';

/** What burns indoors under a chimney: a house with none of them inside has no chimney. */
const FIREPLACES:readonly Thing[] = [hearth];

/** The middle of the cell of each fireplace on `chunks`. */
function fireplacesOn(chunks:readonly DemoChunk[]):{ x:number; z:number }[] {
	return chunks.flatMap((chunk) => chunk.entities.filter((e) => FIREPLACES.some((thing) => thing.defs.includes(e.def))).map((e) => chunk.worldCellCenter(e.localX, e.localZ)));
}

/** Cell `lx`, `lz` counted from `chunk`'s corner, as the one of `among` that holds it counts it. */
function cellOn(chunk:DemoChunk, among:readonly DemoChunk[], lx:number, lz:number):{ chunk:DemoChunk; lx:number; lz:number } | undefined {
	if (chunk.tile(lx, lz)) {
		return { chunk, lx, lz };
	}
	const { x, z } = chunk.worldCellCenter(lx, lz);
	const holder = among.find((other) => other.tileAtWorld(x, z));
	const local = holder?.worldToLocal(x, z);
	return holder && local && { chunk: holder, lx: local.localX, lz: local.localZ };
}

/**
 * Every house whose door is on `chunks`: each door set in thin walls between a floor they close in and the outdoors,
 * with the walls joined to it. Its walls may run on past its door's chunk, onto any of `among`.
 */
export function findBuildings(chunks:Iterable<DemoChunk>, among:Iterable<DemoChunk> = chunks):Building[] {
	const out:Building[] = [];
	const all = [...among];
	const fireplaces = fireplacesOn(all);
	for (const chunk of chunks) {
		const doors = chunk.entities.filter(isDoor);
		const tileAt = (lx:number, lz:number):Tile | undefined => {
			const cell = cellOn(chunk, all, lx, lz);
			return cell?.chunk.tile(cell.lx, cell.lz);
		};
		const doorAt = (lx:number, lz:number):boolean => {
			const cell = cellOn(chunk, all, lx, lz);
			return !!cell?.chunk.entities.some((e) => isDoor(e) && e.localX === cell.lx && e.localZ === cell.lz);
		};
		const thinAt = (lx:number, lz:number):boolean => {
			const tile = tileAt(lx, lz);
			return !!(tile && TERRAIN[tile.def].thin && !isFence(wallStyle(tile)));
		};
		const wallAt = (lx:number, lz:number):boolean => thinAt(lx, lz) || doorAt(lx, lz);
		const stoneAt = (lx:number, lz:number):boolean => {
			const tile = tileAt(lx, lz);
			return !!tile?.blocked && tile.def !== 'water' && !TERRAIN[tile.def].thin;
		};
		const isOpen = (lx:number, lz:number):boolean => !wallAt(lx, lz) && !stoneAt(lx, lz);
		for (const door of doors) {
			const beside = Object.values(SIDE_OFFSETS).find(({ tx: dx, tz: dz }) => thinAt(door.localX + dx, door.localZ + dz));
			if (!beside) {
				continue;
			}
			// The house's walls are built as the wall beside its door is.
			const style = wallStyle(tileAt(door.localX + beside.tx, door.localZ + beside.tz));
			// The walls joined to the door, and the outdoors: what the open ground a cell round them reaches.
			const cells = [...flood([[door.localX, door.localZ]], wallAt)].map((key) => key.split(',').map(Number) as [number, number]);
			const [minLX, maxLX, minLZ, maxLZ] = [Math.min(...cells.map(([lx]) => lx)), Math.max(...cells.map(([lx]) => lx)), Math.min(...cells.map(([, lz]) => lz)), Math.max(...cells.map(([, lz]) => lz))];
			const isNear = (lx:number, lz:number):boolean => lx >= minLX - 1 && lx <= maxLX + 1 && lz >= minLZ - 1 && lz <= maxLZ + 1;
			const isRing = (lx:number, lz:number):boolean => lx === minLX - 1 || lx === maxLX + 1 || lz === minLZ - 1 || lz === maxLZ + 1;
			const ring:[number, number][] = [];
			for (let lz = minLZ - 1; lz <= maxLZ + 1; lz++) {
				for (let lx = minLX - 1; lx <= maxLX + 1; lx++) {
					if (isRing(lx, lz) && isOpen(lx, lz)) {
						ring.push([lx, lz]);
					}
				}
			}
			const outdoors = flood(ring, (lx, lz) => isNear(lx, lz) && isOpen(lx, lz));
			// The house: its walls and the floor they close in, and the stone it stands against: on a side where its floor
			// runs up to stone, not one its own walls close.
			const isFloor = (lx:number, lz:number):boolean => isNear(lx, lz) && !isRing(lx, lz) && !outdoors.has(`${lx},${lz}`) && !wallAt(lx, lz);
			const sides = [[minLX - 1, 1, 0], [maxLX + 1, -1, 0], [minLZ - 1, 0, 1], [maxLZ + 1, 0, -1]].map(([at, dx, dz]) => {
				const isOn = (lx:number, lz:number):boolean => (dx ? lx : lz) === at;
				const cells = dx ? range(maxLZ - minLZ + 1).map((k):[number, number] => [at!, minLZ + k]) : range(maxLX - minLX + 1).map((k):[number, number] => [minLX + k, at!]);
				return { isOn, isAgainst: cells.some(([lx, lz]) => stoneAt(lx, lz) && isFloor(lx + dx!, lz + dz!)) };
			});
			const isHouse = (lx:number, lz:number):boolean => isNear(lx, lz) && !outdoors.has(`${lx},${lz}`) && (!isRing(lx, lz) || (stoneAt(lx, lz) && sides.some((side) => side.isAgainst && side.isOn(lx, lz))));
			const way = Object.values(SIDE_OFFSETS).find(({ tx, tz }) => outdoors.has(`${door.localX + tx},${door.localZ + tz}`) && isHouse(door.localX - tx, door.localZ - tz));
			if (!way) {
				continue;
			}
			// Each wing over a rectangle of the squares between cell middles whose four corners are all the house's, out past its
			// last cells' middle only to a stone wall's face.
			const nw = chunk.worldCellCenter(minLX, minLZ);
			const se = chunk.worldCellCenter(maxLX, maxLZ);
			const half = CELL_SIZE / 2;
			const isSquare = (lx:number, lz:number):boolean => isHouse(lx, lz) && isHouse(lx + 1, lz) && isHouse(lx, lz + 1) && isHouse(lx + 1, lz + 1);
			const wings = splitRects(isSquare, [minLX - 1, minLZ - 1, maxLX, maxLZ]).map(([ax, az, bx, bz]) => {
				const [a, b] = [chunk.worldCellCenter(ax, az), chunk.worldCellCenter(bx + 1, bz + 1)];
				return { minX: Math.max(a.x, nw.x - half), maxX: Math.min(b.x, se.x + half), minZ: Math.max(a.z, nw.z - half), maxZ: Math.min(b.z, se.z + half) };
			});
			const walls = boundsOf(wings.flatMap((w) => [{ x: w.minX, z: w.minZ }, { x: w.maxX, z: w.maxZ }]));
			// A second door in the same walls is a back door of the house the first found, not a house of its own.
			if (wings.length === 0 || out.some((b) => b.chunk === chunk && b.walls.minX === walls.minX && b.walls.maxX === walls.maxX && b.walls.minZ === walls.minZ && b.walls.maxZ === walls.maxZ)) {
				continue;
			}
			// A thin wall's inner face is half its thickness in from its middle; a stone wall's is where the walls stand.
			const inset = (isStone:boolean):number => (isStone ? 0 : style.thickness / 2);
			const c = chunk.worldCellCenter(door.localX, door.localZ);
			const fireplace = fireplaces.find((at) => wings.some((w) => inBounds(w, at.x, at.z)));
			out.push({
				name: (door.name ?? '').replace(/Door$/, ''),
				chunk,
				door,
				roof: door.roof ?? 'thatch',
				roofShape: door.roofShape ?? 'gable',
				fireplace,
				chimneys: fireplace ? door.chimneys ?? 1 : 0,
				floors: door.floors ?? 1,
				dormers: door.dormers ?? 0,
				pitch: door.pitch ?? 27,
				role: door.role,
				owner: door.owner,
				wallHeight: style.height,
				out: { x: c.x, z: c.z, dx: way.tx, dz: way.tz },
				walls,
				inside: { minX: walls.minX + inset(walls.minX < nw.x), maxX: walls.maxX - inset(walls.maxX > se.x), minZ: walls.minZ + inset(walls.minZ < nw.z), maxZ: walls.maxZ - inset(walls.maxZ > se.z) },
				wings,
			});
		}
	}
	return out;
}

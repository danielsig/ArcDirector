import { boundsOf, distanceXZ, inBounds, NEIGHBORS4, type Bounds, type Cover, type XZ } from '@arc-director/kindling';
import { clamp, compact, getOrAdd, maxBy, minBy, range, sortBy, toMap } from 'arc-director/utils';
import { CELL_SIZE } from '../../world/constants';
import { SOLID_PROPS } from '../../world/demo-chunk';
import type { GlyphTerrain } from '../../world/GlyphTerrain';
import type { Tile } from '../../world/demo-chunk';
import { TERRAIN, type TerrainDef } from '../../world/terrain-kinds';
import { sceneBuildings, type DoorAnchor } from './buildings';

/**
 * The cobbled roads: from each house's door, and each trail's head, to the nearest bridge, else to the nearest gate;
 * and along every path the map draws.
 */

/** Ground the road is drawn on: grass, and the paths it is traced along. */
export function isRoadGround(def:TerrainDef):boolean {
	return def === 'grass' || !!TERRAIN[def].road;
}

/** Whether a road may run over `x`, `z`: open lawn or a path, with no tree or boulder on it. */
export function lawnAt(terrain:GlyphTerrain, x:number, z:number):boolean {
	const tile = terrain.tileAtWorld(x, z);
	return !!tile && !tile.blocked && isRoadGround(tile.def) && !terrain.entitiesAt(terrain.tileCoordAt(x, z)).some((e) => SOLID_PROPS.has(e.def));
}

/** The lawn tile beside the `def` entity (a bridge span, a gate) nearest `from`. */
function approach(terrain:GlyphTerrain, from:XZ, def:string):XZ | undefined {
	let best:XZ | undefined;
	let bestD = Infinity;
	for (const chunk of terrain.chunks) {
		for (const ent of chunk.entities) {
			if (ent.def !== def) {
				continue;
			}
			const span = chunk.worldCellCenter(ent.localX, ent.localZ);
			for (const [dx, dz] of NEIGHBORS4) {
				const c = { x: span.x + dx * CELL_SIZE, z: span.z + dz * CELL_SIZE };
				const d = distanceXZ(c, from);
				if (d < bestD && lawnAt(terrain, c.x, c.z)) {
					best = c;
					bestD = d;
				}
			}
		}
	}
	return best;
}

/** Straight run of cells from `a` to `b` along one axis, both ends included; empty if any is not lawn. */
function run(terrain:GlyphTerrain, a:XZ, b:XZ):XZ[] {
	const steps = Math.round((Math.abs(b.x - a.x) + Math.abs(b.z - a.z)) / CELL_SIZE);
	const sx = Math.sign(b.x - a.x) * CELL_SIZE;
	const sz = Math.sign(b.z - a.z) * CELL_SIZE;
	const cells:XZ[] = [];
	for (let i = 0; i <= steps; i++) {
		const c = { x: a.x + sx * i, z: a.z + sz * i };
		if (!lawnAt(terrain, c.x, c.z)) {
			return [];
		}
		cells.push(c);
	}
	return cells;
}

/** How many of the path cells nearest a door are tried as where its road leads. */
const PATH_TRIES = 12;

/**
 * Path from the door: out from the house, turn halfway, then on to the nearest of the map's `paths`, else the nearest
 * bridge, else the nearest gate, which lies ahead of the door (an L, never a staircase), all of it over the lawn: a gate
 * in a wall round the house is reached on its inner side. With none it runs straight out until the lawn ends.
 */
function roadCells(terrain:GlyphTerrain, door:DoorAnchor, paths:XZ[]):XZ[] {
	const start = { x: door.x + door.dx * CELL_SIZE, z: door.z + door.dz * CELL_SIZE };
	const targets = [
		...sortBy(paths, (p) => distanceXZ(p, start)).slice(0, PATH_TRIES),
		approach(terrain, start, 'bridge_span'),
		approach(terrain, start, 'gate'),
	];
	for (const target of compact(targets)) {
		const cells = distanceXZ(target, start) < CELL_SIZE / 2 ? [start] : elbowRoad(terrain, start, door, target);
		if (cells.length > 0) {
			return cells;
		}
	}
	const cells:XZ[] = [];
	for (let c = start; cells.length < 24 && lawnAt(terrain, c.x, c.z); c = { x: c.x + door.dx * CELL_SIZE, z: c.z + door.dz * CELL_SIZE }) {
		cells.push(c);
	}
	return cells;
}

/** The L from `start` out along `door`'s way to halfway, across, and on to `target` ahead of it; empty if none runs over the lawn. */
function elbowRoad(terrain:GlyphTerrain, start:XZ, door:DoorAnchor, target:XZ):XZ[] {
	// Along the door's own axis: `out` is how far ahead, `at` turns a distance out and a point across into a cell.
	const isZ = door.dx === 0;
	const out = isZ ? target.z - start.z : target.x - start.x;
	if (Math.sign(out) !== (isZ ? door.dz : door.dx)) {
		return [];
	}
	const at = (ahead:number, across:number):XZ => (isZ ? { x: across, z: start.z + ahead } : { x: start.x + ahead, z: across });
	const [from, to] = isZ ? [start.x, target.x] : [start.z, target.z];
	const half = Math.round(out / 2 / CELL_SIZE) * CELL_SIZE;
	for (const shift of [0, CELL_SIZE, -CELL_SIZE, 2 * CELL_SIZE, -2 * CELL_SIZE]) {
		const [elbow, turn] = [at(half + shift, from), at(half + shift, to)];
		const legs = [run(terrain, start, elbow), run(terrain, elbow, turn), run(terrain, turn, target)];
		if (legs.every((leg) => leg.length > 0)) {
			return [...legs[0]!, ...legs[1]!.slice(1), ...legs[2]!.slice(1)];
		}
	}
	return [];
}

/** A straight stretch of road center line, from `a` to `b` (the same point for a lone cell), of the `chain`th run between junctions and ends. */
export interface RoadLine { a:XZ; b:XZ; chain:number }

/**
 * Each house's door and its road (`roadCells`) to the nearest path where the map draws paths, the map's path cells, then each trailhead (a `trail` tile, `out`
 * toward the open lawn) and its road: straight out across the lawn up to the first cell of another road.
 */
function roadsOf(terrain:GlyphTerrain):{ door?:DoorAnchor; cells:XZ[] }[] {
	const paths = pathCells(terrain);
	const roads:{ door?:DoorAnchor; cells:XZ[] }[] = sceneBuildings(terrain).map(({ out }) => ({ door: out, cells: roadCells(terrain, out, paths) }));
	roads.push({ cells: paths });
	const key = (c:XZ):string => `${Math.round(c.x)},${Math.round(c.z)}`;
	for (const head of trailheads(terrain)) {
		const taken = new Set(roads.flatMap((r) => r.cells).map(key));
		const cells:XZ[] = [];
		for (let c = { x: head.x + head.dx * CELL_SIZE, z: head.z + head.dz * CELL_SIZE }; lawnAt(terrain, c.x, c.z); c = { x: c.x + head.dx * CELL_SIZE, z: c.z + head.dz * CELL_SIZE }) {
			cells.push(c);
			if (taken.has(key(c))) {
				break;
			}
		}
		roads.push({ door: head, cells });
	}
	return roads;
}

/** The center of every open cell whose terrain the road is traced along (`TerrainKind.road`). */
function pathCells(terrain:GlyphTerrain):XZ[] {
	const out:XZ[] = [];
	for (const chunk of terrain.chunks) {
		chunk.forEachTile((tile, lx, lz) => {
			if (TERRAIN[tile.def].road && !tile.blocked) {
				out.push(chunk.worldCellCenter(lx, lz));
			}
		});
	}
	return out;
}

/** Where each `trail` tile leads in: its cell, and the way to the open ground beside it. */
function trailheads(terrain:GlyphTerrain):DoorAnchor[] {
	const out:DoorAnchor[] = [];
	for (const chunk of terrain.chunks) {
		chunk.forEachTile((tile, lx, lz) => {
			if (tile.def !== 'trail') {
				return;
			}
			const c = chunk.worldCellCenter(lx, lz);
			const open = NEIGHBORS4.find(([dx, dz]) => lawnAt(terrain, c.x + dx * CELL_SIZE, c.z + dz * CELL_SIZE));
			if (open) {
				out.push({ x: c.x, z: c.z, dx: open[0], dz: open[1] });
			}
		});
	}
	return out;
}

/** Every road cell: of each house's road, each trail's, and the paths that lead somewhere (`roadNetwork`). */
export function allRoadCells(terrain:GlyphTerrain):XZ[] {
	const { links, yards } = roadNetwork(terrain);
	return [...[...links.values()].filter((p) => p.isCell).map((p) => p.at), ...yards];
}

/**
 * A scene's roads: their center lines (`lines`), the halves of road cells (`fills`) and of thin-wall cells (`walls`)
 * where a road runs flush up to a wall, and the places it leads into (`places`: a square's cells, a trail's, a yard's)
 * near it.
 */
export interface RoadPlan { lines:RoadLine[]; fills:Bounds[]; walls:Bounds[]; places:Bounds[] }

/**
 * The roads as center lines: the network (`roadNetwork`) cut into chains, each from a junction or an end to the next,
 * each chain straightened (`straighten`), so a staircase of cells one step at a time becomes one slanting line, and
 * its turns rounded (`roundTurns`). Each chain meets a door, gate, span, place or junction head-on. A lone cell is a
 * line of no length. Beside a wall the road runs flush up to it (`flushOf`).
 */
export function planRoads(terrain:GlyphTerrain):RoadPlan {
	const { links: network, yards } = roadNetwork(terrain);
	const lines = chainsOf(network, roadKey).flatMap((cells, chain) => {
		const line = roundTurns(straighten(cells));
		return line.length === 1 ? [{ a: line[0]!, b: line[0]!, chain }] : range(line.length - 1).map((i) => ({ a: line[i]!, b: line[i + 1]!, chain }));
	});
	const cells = [...network.values()].filter((p) => p.isCell).map((p) => p.at);
	return { lines, ...flushOf(terrain, [...cells, ...yards]), places: [...placesNear(terrain, cells), ...yards.map(cellBox)] };
}

/** The half of the cell at `c` toward `dx`, `dz`. */
function halfCell(c:XZ, dx:number, dz:number):Bounds {
	const r = CELL_SIZE / 2;
	return { minX: dx > 0 ? c.x : c.x - r, maxX: dx < 0 ? c.x : c.x + r, minZ: dz > 0 ? c.z : c.z - r, maxZ: dz < 0 ? c.z : c.z + r };
}

/** The cell at `c` as a box. */
function cellBox(c:XZ):Bounds {
	const r = CELL_SIZE / 2;
	return { minX: c.x - r, maxX: c.x + r, minZ: c.z - r, maxZ: c.z + r };
}

/**
 * Where the road at `cells` runs flush up to a thin wall beside it, so an alley is paved wall to wall: the half of
 * the road's cell toward the wall, and the wall's own floor on that side, up to its boards.
 */
function flushOf(terrain:GlyphTerrain, cells:XZ[]):{ fills:Bounds[]; walls:Bounds[] } {
	const fills:Bounds[] = [];
	const walls:Bounds[] = [];
	for (const c of cells) {
		for (const [dx, dz] of NEIGHBORS4) {
			const beside = { x: c.x + dx * CELL_SIZE, z: c.z + dz * CELL_SIZE };
			const tile = terrain.tileAtWorld(beside.x, beside.z);
			if (tile && TERRAIN[tile.def].thin) {
				fills.push(halfCell(c, dx, dz));
				walls.push(halfCell(beside, -dx, -dz));
			}
		}
	}
	return { fills, walls };
}

/** The cells of every place (`isPlace`) within two cells of a road cell. */
function placesNear(terrain:GlyphTerrain, cells:XZ[]):Bounds[] {
	const out = new Map<string, Bounds>();
	for (const c of cells) {
		for (const dx of range(-2, 3)) {
			for (const dz of range(-2, 3)) {
				const p = { x: c.x + dx * CELL_SIZE, z: c.z + dz * CELL_SIZE };
				const tile = terrain.tileAtWorld(p.x, p.z);
				if (tile && isPlace(tile)) {
					out.set(roadKey(p), cellBox(p));
				}
			}
		}
	}
	return [...out.values()];
}

/** What gives every item whose box, `reach` wider, comes near a point's cell, from a grid of the cells each comes near. */
function gridOf<T>(items:T[], box:(item:T)=>Bounds, reach:number):(x:number, z:number)=>T[] {
	const cell = (v:number):number => Math.floor(v / CELL_SIZE);
	const grid = new Map<string, T[]>();
	for (const item of items) {
		const { minX, maxX, minZ, maxZ } = box(item);
		for (let gx = cell(minX - reach); gx <= cell(maxX + reach); gx++) {
			for (let gz = cell(minZ - reach); gz <= cell(maxZ + reach); gz++) {
				getOrAdd(grid, `${gx},${gz}`, () => []).push(item);
			}
		}
	}
	return (x, z) => grid.get(`${cell(x)},${cell(z)}`) ?? [];
}

/** Times each turn of a road is cut (Chaikin): each cut takes a quarter of both legs, so a turn rounds as wide as its legs give it room. */
const TURN_CUTS = 3;

/** `line` with each turn cut round, its ends and the way it leaves them kept. */
function roundTurns(line:XZ[]):XZ[] {
	let pts = line;
	for (let n = 0; n < TURN_CUTS && pts.length > 2; n++) {
		const next = [pts[0]!];
		for (let i = 0; i < pts.length - 1; i++) {
			const [a, b] = [pts[i]!, pts[i + 1]!];
			const at = (t:number):XZ => ({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
			if (i > 0) {
				next.push(at(0.25));
			}
			if (i < pts.length - 2) {
				next.push(at(0.75));
			}
		}
		next.push(pts.at(-1)!);
		pts = next;
	}
	return pts;
}

/** A point of the road network: a cell's center, or the edge of a cell where the road meets a door, span or gate. */
interface RoadPoint { at:XZ; to:XZ[]; isCell:boolean }

/** A road point's key: cell centers and cell edges alike. */
const roadKey = (p:XZ):string => `${Math.round(p.x * 2)},${Math.round(p.z * 2)}`;

/**
 * The road network. A yard (`yardsOf`) is a place of its own, paved whole. The other road cells are thinned to one
 * line of cells however wide the map draws a path (`thin`),
 * keeping every cell of a house's or trail's road and by a gate or span. Each cell joins its neighbors, and corner to
 * corner where no cell beside both is road; a road's first cell joins its door, and any cell a bridge span or gate
 * beside it, at that cell's edge. An end of path by a place (`isPlace`), or a cell from one, runs on to the place's
 * edge. Path that ends leading nowhere is left out, back to where it meets other road (`prunePaths`).
 */
function roadNetwork(terrain:GlyphTerrain):{ links:Map<string, RoadPoint>; yards:XZ[] } {
	const roads = roadsOf(terrain);
	const key = roadKey;
	const yards = yardsOf(terrain);
	const yardKeys = new Set(yards.map(key));
	const all = toMap(roads.flatMap((r) => r.cells).filter((c) => !yardKeys.has(key(c))), key);
	const laid = new Set(roads.filter((r) => r.door).flatMap((r) => r.cells).map(key));
	const spans = new Set(terrain.chunks.flatMap((chunk) => chunk.entities
		.filter((e) => e.def === 'bridge_span' || e.def === 'gate')
		.map((e) => key(chunk.worldCellCenter(e.localX, e.localZ)))));
	const at = (c:XZ, dx:number, dz:number):XZ => ({ x: c.x + dx * CELL_SIZE, z: c.z + dz * CELL_SIZE });
	const isKept = (c:XZ):boolean => laid.has(key(c)) || [[0, 0], ...NEIGHBORS4].some(([dx, dz]) => spans.has(key(at(c, dx!, dz!))));
	const kept = thin([...all.values()], isKept);
	const byKey = toMap(kept, key);
	const firsts = new Map(roads.flatMap(({ door, cells }) => (door && cells[0] ? [[key(cells[0]), door] as const] : [])));
	const links = new Map<string, RoadPoint>();
	const join = (a:XZ, b:XZ, isCell:boolean):void => {
		getOrAdd(links, key(a), () => ({ at: a, to: [], isCell })).to.push(b);
	};
	const edgeTo = (c:XZ, edge:XZ):void => {
		join(c, edge, true);
		join(edge, c, false);
	};
	for (const c of kept) {
		getOrAdd(links, key(c), () => ({ at: c, to: [], isCell: true }));
		const door = firsts.get(key(c));
		for (const [dx, dz] of NEIGHBORS4) {
			const beside = key(at(c, dx, dz));
			const next = byKey.get(beside);
			if (next) {
				join(c, next, true);
			}
			else if ((door && dx === -door.dx && dz === -door.dz) || spans.has(beside)) {
				edgeTo(c, at(c, dx / 2, dz / 2));
			}
		}
		for (const [dx, dz] of DIAGONALS) {
			const next = byKey.get(key(at(c, dx, dz)));
			if (next && !byKey.has(key(at(c, dx, 0))) && !byKey.has(key(at(c, 0, dz)))) {
				join(c, next, true);
			}
		}
	}
	// An end of path by a place, or a cell thinned away from one, runs on to the nearest edge of the place.
	for (const c of kept) {
		if (laid.has(key(c)) || links.get(key(c))!.to.length > 1) {
			continue;
		}
		const edges = [[0, 0], ...NEIGHBORS4, ...DIAGONALS]
			.map(([dx, dz]) => at(c, dx!, dz!))
			.filter((q) => all.has(key(q)))
			.flatMap((q) => NEIGHBORS4.filter(([dx, dz]) => {
				const tile = terrain.tileAtWorld(q.x + dx * CELL_SIZE, q.z + dz * CELL_SIZE);
				return yardKeys.has(key(at(q, dx, dz))) || (!!tile && isPlace(tile));
			}).map(([dx, dz]) => at(q, dx / 2, dz / 2)));
		const edge = minBy(edges, (e) => distanceXZ(e, c));
		if (edge) {
			edgeTo(c, edge);
		}
	}
	prunePaths(links, (p) => !laid.has(key(p.at)) && p.to.every((t) => links.get(key(t))?.isCell !== false));
	return { links, yards };
}

/** The path cells of every yard: ground a map draws in path three cells wide or more each way, paved whole rather than traced. */
function yardsOf(terrain:GlyphTerrain):XZ[] {
	const paths = pathCells(terrain);
	const isPath = new Set(paths.map(roadKey));
	const has = (c:XZ, dx:number, dz:number):boolean => isPath.has(roadKey({ x: c.x + dx * CELL_SIZE, z: c.z + dz * CELL_SIZE }));
	// A cell is of a yard when some three-by-three block of path holds it.
	const blocks = range(-1, 2);
	return paths.filter((c) => blocks.some((bx) => blocks.some((bz) => blocks.every((dx) => blocks.every((dz) => has(c, bx + dx, bz + dz))))));
}

/**
 * `cells` thinned to lines one cell wide, each line where the middle of its run was (Zhang–Suen), keeping every cell
 * `isKept` takes and the way between any two.
 */
function thin(cells:XZ[], isKept:(c:XZ)=>boolean):XZ[] {
	const left = toMap(cells, roadKey);
	// The eight cells round a cell, clockwise from north.
	const ROUND = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]] as const;
	const has = (c:XZ, [dx, dz]:readonly [number, number]):boolean => left.has(roadKey({ x: c.x + dx * CELL_SIZE, z: c.z + dz * CELL_SIZE }));
	for (let changed = true; changed;) {
		changed = false;
		for (const pass of [0, 1]) {
			const off = [...left.values()].filter((c) => {
				if (isKept(c)) {
					return false;
				}
				const [n, ne, e, se, so, sw, w, nw] = ROUND.map((d) => has(c, d));
				const ring = [n, ne, e, se, so, sw, w, nw];
				const count = ring.filter(Boolean).length;
				const turns = ring.filter((v, i) => !v && ring[(i + 1) % 8]).length;
				const edge = pass === 0 ? !(n && e && so) && !(e && so && w) : !(n && e && w) && !(n && so && w);
				// Three neighbors at least, so a line one cell wide keeps its ends and the corners of its steps.
				return count >= 3 && count <= 6 && turns === 1 && edge;
			});
			off.forEach((c) => left.delete(roadKey(c)));
			changed ||= off.length > 0;
		}
	}
	return [...left.values()];
}

const DIAGONALS = [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const;

/** Whether a road may lead to `tile`: ground walked on that no road is drawn on (a square, a floor), or a trail into the woods. */
function isPlace(tile:Tile):boolean {
	const kind = TERRAIN[tile.def];
	return tile.def === 'trail' || (!tile.blocked && !isRoadGround(tile.def) && !kind.lawn && !kind.water && !kind.thin);
}

/** Takes off `links`, one end at a time, each cell `isLoose` that ends a road or stands alone, so no path ends in the grass. */
function prunePaths(links:Map<string, RoadPoint>, isLoose:(p:RoadPoint)=>boolean):void {
	const isEnd = (p:RoadPoint):boolean => p.isCell && p.to.length <= 1 && isLoose(p);
	let ends = [...links.values()].filter(isEnd);
	while (ends.length > 0) {
		const next:RoadPoint[] = [];
		for (const end of ends) {
			links.delete(roadKey(end.at));
			for (const to of end.to) {
				const other = links.get(roadKey(to));
				if (other) {
					other.to = other.to.filter((p) => roadKey(p) !== roadKey(end.at));
					next.push(other);
				}
			}
		}
		ends = next.filter((p) => links.has(roadKey(p.at)) && isEnd(p));
	}
}

/**
 * The network cut into chains of points: each runs from a point with other than two links to the next such point,
 * through points with two; a loop with no such point is one chain, back to where it began. A point with no link is a
 * chain of its own.
 */
function chainsOf(links:Map<string, { at:XZ; to:XZ[] }>, key:(p:XZ)=>string):XZ[][] {
	const walked = new Set<string>();
	const step = (a:XZ, b:XZ):string => [key(a), key(b)].sort().join('|');
	const isNode = (p:XZ):boolean => links.get(key(p))!.to.length !== 2;
	const walk = (from:XZ, next:XZ):XZ[] => {
		const chain = [from];
		let [prev, at]:[XZ, XZ | undefined] = [from, next];
		while (at) {
			walked.add(step(prev, at));
			chain.push(at);
			if (isNode(at)) {
				break;
			}
			const here:XZ = at;
			[prev, at] = [here, links.get(key(here))!.to.find((p) => !walked.has(step(here, p)))];
		}
		return chain;
	};
	const points = [...links.values()];
	const chains = points.filter(({ to }) => to.length === 0).map(({ at }) => [at]);
	// From the ends and junctions first, so only loops are left to start anywhere.
	for (const { at, to } of [...points.filter(({ at }) => isNode(at)), ...points]) {
		for (const next of to) {
			if (!walked.has(step(at, next))) {
				chains.push(walk(at, next));
			}
		}
	}
	return chains;
}

/** How far a cell center may lie from its chain's straightened line: past the corner of a staircase of single steps, short of a turn with longer legs. */
const STAIR = 0.8 * CELL_SIZE;

/** `chain` with each point dropped that lies within {@link STAIR} of the line past it (Douglas–Peucker). */
function straighten(chain:XZ[]):XZ[] {
	if (chain.length <= 2) {
		return chain;
	}
	const [a, b] = [chain[0]!, chain.at(-1)!];
	const far = maxBy(range(1, chain.length - 1), (i) => segmentDistance(chain[i]!, a, b))!;
	if (segmentDistance(chain[far]!, a, b) <= STAIR) {
		return [a, b];
	}
	return [...straighten(chain.slice(0, far + 1)), ...straighten(chain.slice(far)).slice(1)];
}

/** Road height: a clear step above the lawn. The mesh and the feet use this. */
export const ROAD_Y = 0.04;
/** Half the road's width, in meters. */
export const ROAD_HALF_WIDTH = 0.46;
/** How round the road's inside corners are where runs of it meet. */
const ROAD_FILLET = 0.35;
/** How wide the road flares where it runs into a place (a square, a trail). */
const ROAD_FLARE = 0.7;

function smoothMin(a:number, b:number, k:number):number {
	const h = Math.max(k - Math.abs(a - b), 0) / k;
	return Math.min(a, b) - (h * h * k) / 4;
}

export function segmentDistance(p:XZ, a:XZ, b:XZ):number {
	const dx = b.x - a.x;
	const dz = b.z - a.z;
	const len2 = dx * dx + dz * dz;
	const t = len2 > 0 ? clamp(((p.x - a.x) * dx + (p.z - a.z) * dz) / len2, 0, 1) : 0;
	return Math.hypot(p.x - a.x - dx * t, p.z - a.z - dz * t);
}

/** Signed meters inside the cobbled road at a point: positive on the stones, the same test the mesh is clipped with. */
export type RoadField = (x:number, z:number)=>number;

/**
 * The road of `plan` as one field: each chain within {@link ROAD_HALF_WIDTH} of its line, so its rounded turns keep
 * their width; chains blending where they meet, so junctions curve; flaring into the places it leads to, so it joins a
 * square with no seam; and flush to the walls beside it.
 */
export function roadField({ lines, fills, places }:RoadPlan):RoadField {
	const reach = ROAD_HALF_WIDTH + ROAD_FLARE + ROAD_FILLET;
	const linesAt = gridOf(lines, (l) => boundsOf([l.a, l.b]), reach);
	const placesAt = gridOf(places, (b) => b, reach);
	const fillsAt = gridOf(fills, (b) => b, 0);
	return (x, z) => {
		const p = { x, z };
		// A chain's lines lie together, as `planRoads` and `gridOf` give them.
		let d = Infinity;
		let chain = -1;
		let run = Infinity;
		for (const l of linesAt(x, z)) {
			if (l.chain !== chain) {
				d = run < Infinity ? smoothMin(d, run, ROAD_FILLET) : d;
				[chain, run] = [l.chain, Infinity];
			}
			run = Math.min(run, segmentDistance(p, l.a, l.b));
		}
		d = run < Infinity ? smoothMin(d, run, ROAD_FILLET) : d;
		let outside = d - ROAD_HALF_WIDTH;
		const place = Math.min(...placesAt(x, z).map((b) => boxDistance(p, b)));
		if (place < Infinity && outside < Infinity) {
			outside = smoothMin(outside, place, ROAD_FLARE);
		}
		for (const b of fillsAt(x, z)) {
			outside = Math.min(outside, boxDistance(p, b));
		}
		return -outside;
	};
}

/** Signed meters from `p` to box `b`: below zero inside it. */
function boxDistance(p:XZ, b:Bounds):number {
	const dx = Math.max(b.minX - p.x, p.x - b.maxX);
	const dz = Math.max(b.minZ - p.z, p.z - b.maxZ);
	return dx > 0 || dz > 0 ? Math.hypot(Math.max(dx, 0), Math.max(dz, 0)) : Math.max(dx, dz);
}

/** The cobbled roads as one surface feet rest on, a clear step above the lawn: over grass and paths, and the floor by a wall they run flush to; none on a map with no road. */
export function roadCover(terrain:GlyphTerrain, plan:RoadPlan, field:RoadField):Cover | undefined {
	if (plan.lines.length === 0) {
		return undefined;
	}
	const wallsAt = gridOf(plan.walls, (b) => b, 0);
	return {
		bounds: boundsOf(plan.lines.flatMap((l) => [l.a, l.b]), ROAD_HALF_WIDTH + ROAD_FLARE + CELL_SIZE),
		sample: (x, z) => {
			if (wallsAt(x, z).some((b) => inBounds(b, x, z))) {
				return ROAD_Y;
			}
			const tile = terrain.tileAtWorld(x, z);
			return tile && isRoadGround(tile.def) && field(x, z) >= 0 ? ROAD_Y : undefined;
		},
	};
}

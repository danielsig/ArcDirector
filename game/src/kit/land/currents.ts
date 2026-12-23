import { gridKey, type Bounds, type XZ } from '@arc-director/kindling';
import { clamp, compact, sumBy } from 'arc-director/utils';
import { CELL_SIZE } from '../../world/constants';
import type * as THREE from 'three';
import type { YBuf } from '../../render/ground-mesh';
import type { Tile } from '../../world/demo-chunk';
import type { GlyphTerrain } from '../../world/GlyphTerrain';
import { TERRAIN } from '../../world/terrain-kinds';

/**
 * The water's current at a point: the way it runs (a unit vector, or still), and where the point lies in the stream's
 * own frame, in meters: `along` grows downstream and `across` to the current's right, both bending as the stream bends,
 * so what is drawn along them follows its course. Still water's frame is the world's (`along` east, `across` south).
 */
export interface Current {
	way:XZ;
	along:number;
	across:number;
}

/** The currents of a scene's water, as of terrain revision `revision`. */
export interface Currents {
	revision:number;
	/** The water they were worked out from: each cell's level and glyph current, so they are kept while it stays so. */
	water:string;
	/** The current at world `x`, `z`, past the map's edge too; still away from water. */
	at:(x:number, z:number)=>Current;
}

const STILL:XZ = { x: 0, z: 0 };
/** The frame still water is drawn in. */
const STILL_FRAME:XZ = { x: 1, z: 0 };
/** How far round a water cell, in cells, the course of its channel is read. */
const COURSE_REACH = 7;
/** Cells past the map's edge whose currents are worked out, so a river turns to run straight on before the land past the edge carries it on unchanged. */
const APRON = COURSE_REACH + 2;
/** Passes that even out the stream's frame between neighboring cells after it is first laid. */
const SMOOTHING = 60;
/** Passes that even out the water's fall between neighboring cells, so it runs along a bank and fans out across a pool. */
const SETTLING = 100;
/** How far round a cell, in cells, the way its water falls is evened out: over the steps of a bank drawn in cells. */
const RUN_REACH = 2;
/** How far round a cell, in cells, the land is read for the way its bank lies. */
const BANK_REACH = 2;
/** How far from a cell, in cells, the banks it runs between are looked for. */
const SHORE_REACH = 8;

/** Water the outskirts carry on as a river: open water, a footbridge's, and a river up on a cliff. */
function isWater(tile:Tile | undefined):tile is Tile {
	return !!tile && (!!TERRAIN[tile.def].water || tile.def === 'cliff_water');
}

/** A tile's own current as a unit vector, or undefined where it is not flowing water. */
function glyphCurrent(tile:Tile | undefined):XZ | undefined {
	const f = isWater(tile) ? tile.flow : undefined;
	const m = f ? Math.hypot(f.x, f.z) : 0;
	return f && m >= 1e-5 ? { x: f.x / m, z: f.z / m } : undefined;
}

/** 0 at `lo` and below, 1 at `hi` and above. */
function ramp(v:number, lo:number, hi:number):number {
	return clamp((v - lo) / (hi - lo), 0, 1);
}

/** `x`, `z` as a unit vector, or undefined where it has no way. */
function unit(x:number, z:number):XZ | undefined {
	const m = Math.hypot(x, z);
	return m >= 1e-5 ? { x: x / m, z: z / m } : undefined;
}

/** The key of the cell holding world `x`, `z`. */
function keyAt(x:number, z:number):number {
	return gridKey(Math.floor(x / CELL_SIZE), Math.floor(z / CELL_SIZE));
}

/**
 * The way water that runs out somewhere runs at cell `cell` (a unit vector, or still): down its `fall`, evened out over
 * the cells of its level within `RUN_REACH`. It runs along every bank, round a bend, and out across a pool from where it
 * falls in.
 */
function runAt(cells:Map<number, Cell>, cell:Cell):XZ {
	let rx = 0, rz = 0;
	const r2 = RUN_REACH * RUN_REACH;
	for (let dz = -RUN_REACH; dz <= RUN_REACH; dz++) {
		for (let dx = -RUN_REACH; dx <= RUN_REACH; dx++) {
			const d2 = dx * dx + dz * dz;
			const c = d2 < r2 ? cells.get(keyAt(cell.x + dx * CELL_SIZE, cell.z + dz * CELL_SIZE)) : undefined;
			if (c?.downhill && c.height === cell.height) {
				// Falls smoothly to nothing at the reach, so the way turns smoothly from cell to cell.
				const k = (1 - d2 / r2) ** 2;
				rx += k * c.downhill.x;
				rz += k * c.downhill.z;
			}
		}
	}
	return unit(rx, rz) ?? cell.downhill ?? STILL;
}

/**
 * The way water that runs out nowhere runs at the cell at world `x`, `z` (a unit vector, or still): along the course
 * its channel takes there, downstream as its glyphs run. The channel is the water of the cell's own level within
 * `COURSE_REACH`, nearer cells weighing more, and its course the way it lies longest (the main axis of its cells'
 * spread), so a staircase of glyphs each running straight down a diagonal channel runs diagonally. Water that spreads as
 * far one way as another runs as its glyphs do. Still water stays still.
 */
function courseAt(terrain:GlyphTerrain, x:number, z:number):XZ {
	const own = terrain.tileNear(x, z);
	const ownWay = glyphCurrent(own);
	if (!own || !ownWay) {
		return STILL;
	}
	let w = 0, mx = 0, mz = 0, xx = 0, zz = 0, xz = 0, gx = 0, gz = 0;
	const r2 = COURSE_REACH * COURSE_REACH;
	for (let dz = -COURSE_REACH; dz <= COURSE_REACH; dz++) {
		for (let dx = -COURSE_REACH; dx <= COURSE_REACH; dx++) {
			const d2 = dx * dx + dz * dz;
			const tile = d2 < r2 ? terrain.tileNear(x + dx * CELL_SIZE, z + dz * CELL_SIZE) : undefined;
			if (!isWater(tile) || tile.height !== own.height) {
				continue;
			}
			// Falls smoothly to nothing at the reach, so the course turns smoothly from cell to cell.
			const k = (1 - d2 / r2) ** 2;
			w += k;
			mx += k * dx;
			mz += k * dz;
			xx += k * dx * dx;
			zz += k * dz * dz;
			xz += k * dx * dz;
			const g = glyphCurrent(tile);
			gx += g ? k * g.x : 0;
			gz += g ? k * g.z : 0;
		}
	}
	mx /= w;
	mz /= w;
	const cxx = xx / w - mx * mx;
	const czz = zz / w - mz * mz;
	const cxz = xz / w - mx * mz;
	const glyphs = unit(gx, gz) ?? ownWay;
	const angle = Math.atan2(2 * cxz, cxx - czz) / 2;
	const along = Math.cos(angle) * glyphs.x + Math.sin(angle) * glyphs.z;
	const sense = along < 0 ? -1 : 1;
	// How much longer than wide the channel lies (0 round, 1 a line), and how plainly the glyphs run one way along it.
	const elongation = Math.hypot(cxx - czz, 2 * cxz) / Math.max(cxx + czz, 1e-5);
	const k = ramp(elongation, 0.1, 0.3) * ramp(Math.abs(along), 0.2, 0.5);
	return unit(glyphs.x + (sense * Math.cos(angle) - glyphs.x) * k, glyphs.z + (sense * Math.sin(angle) - glyphs.z) * k) ?? glyphs;
}

/** A water cell as the currents are worked out: its center, level, fall, way, and frame. */
interface Cell {
	x:number;
	z:number;
	height:number;
	/**
	 * How far the water has still to run, in cells: the way to the nearest outlet less the way from the nearest inlet
	 * (where water runs in), so it falls from where water runs in to where it runs out. Infinite where it runs out nowhere.
	 */
	fall:number;
	/** The way `fall` falls most steeply here; undefined where it runs out nowhere or lies level. */
	downhill:XZ | undefined;
	way:XZ;
	along:number;
	across:number;
	/** The neighbors of its level across a side. */
	next:Cell[];
	/** Those across a side or a corner (both sides beside it water too), each with its distance in cells. */
	around:[Cell, number][];
	/** Where it lies on a bank, the way to the land beside it (a unit vector, the bank's lie evened out over `BANK_REACH`). */
	shore:XZ | undefined;
}

/** The way from the water cell at world `x`, `z` to the land within `BANK_REACH` (a unit vector, nearer land weighing more); undefined where it lies off any bank. */
function shoreAt(terrain:GlyphTerrain, x:number, z:number):XZ | undefined {
	let sx = 0, sz = 0, isOnBank = false;
	for (let dz = -BANK_REACH; dz <= BANK_REACH; dz++) {
		for (let dx = -BANK_REACH; dx <= BANK_REACH; dx++) {
			const d2 = dx * dx + dz * dz;
			if (d2 > 0 && !isWater(terrain.tileNear(x + dx * CELL_SIZE, z + dz * CELL_SIZE))) {
				sx += dx / d2;
				sz += dz / d2;
				isOnBank ||= d2 <= 2;
			}
		}
	}
	return isOnBank ? unit(sx, sz) : undefined;
}

/**
 * The way water that runs out somewhere runs at `cell`, its own run already laid: along the nearest bank on either
 * side of it, downstream, each weighing as it is near (and its own run as a bank at `SHORE_REACH` would). So across
 * the water it turns from one bank's lie to the other's, and where the banks part (a bay, a pool) it sweeps round with
 * each of them.
 */
function alongBanks(cells:Map<number, Cell>, cell:Cell):XZ {
	const run = cell.way;
	const nearest = [{ d: Infinity, way: STILL }, { d: Infinity, way: STILL }];
	for (let dz = -SHORE_REACH; dz <= SHORE_REACH; dz++) {
		for (let dx = -SHORE_REACH; dx <= SHORE_REACH; dx++) {
			const b = cells.get(keyAt(cell.x + dx * CELL_SIZE, cell.z + dz * CELL_SIZE));
			if (!b?.shore || b.height !== cell.height) {
				continue;
			}
			// The bank's edge, half a cell past the water cell on it.
			const vx = dx * CELL_SIZE + b.shore.x * CELL_SIZE / 2;
			const vz = dz * CELL_SIZE + b.shore.z * CELL_SIZE / 2;
			const d = Math.hypot(vx, vz);
			const side = nearest[run.x * vz - run.z * vx < 0 ? 0 : 1];
			if (d < side.d && d <= SHORE_REACH) {
				// The bank's lie, downstream as the water beside it runs.
				const sense = b.way.x * -b.shore.z + b.way.z * b.shore.x < 0 ? -1 : 1;
				side.d = d;
				side.way = { x: -b.shore.z * sense, z: b.shore.x * sense };
			}
		}
	}
	const wx = run.x / SHORE_REACH + nearest[0].way.x / nearest[0].d + nearest[1].way.x / nearest[1].d;
	const wz = run.z / SHORE_REACH + nearest[0].way.z / nearest[0].d + nearest[1].way.z / nearest[1].d;
	return unit(wx, wz) ?? run;
}

/** The cell a glyph's current runs on to from `c`, rounded to the grid (a diagonal to the corner cell). */
function stepOf(c:Cell, way:XZ):XZ {
	return { x: c.x + Math.round(way.x) * CELL_SIZE, z: c.z + Math.round(way.z) * CELL_SIZE };
}

/** The cells where water runs out (on past `reach` or down to water below) and where it runs in, by their glyphs' currents. */
function endsOf(terrain:GlyphTerrain, cells:Map<number, Cell>, reach:Bounds):{ outlets:Cell[]; inlets:Cell[] } {
	const outlets:Cell[] = [];
	const inlets = new Set<Cell>();
	const isPast = (p:XZ):boolean => p.x < reach.minX || p.x >= reach.maxX || p.z < reach.minZ || p.z >= reach.maxZ;
	for (const c of cells.values()) {
		const way = glyphCurrent(terrain.tileNear(c.x, c.z));
		if (!way) {
			continue;
		}
		const on = stepOf(c, way);
		const below = cells.get(keyAt(on.x, on.z));
		if (isPast(on) || (below && below.height < c.height)) {
			outlets.push(c);
		}
		if (below && below.height < c.height) {
			inlets.add(below);
		}
		if (isPast(stepOf(c, { x: -way.x, z: -way.z }))) {
			inlets.add(c);
		}
	}
	return { outlets, inlets: [...inlets] };
}

/** Each cell's distance in cells from the nearest of `from`, over water of one level; cells none of them reach are left out. */
function distancesFrom(from:readonly Cell[]):Map<Cell, number> {
	const steps = new Map<Cell, number>(from.map((c) => [c, 0]));
	const queue = [...from];
	for (let i = 0; i < queue.length; i++) {
		const a = queue[i];
		const d = steps.get(a)!;
		for (const [b, w] of a.around) {
			if (d + w < (steps.get(b) ?? Infinity)) {
				steps.set(b, d + w);
				queue.push(b);
			}
		}
	}
	return steps;
}

/**
 * Every cell's `fall`, and the way it falls most steeply (`downhill`), from the outlets and inlets of its water: first
 * by the ways to them, then settled (each cell the mean of its neighbors, the ends held), so it falls as water flows,
 * along every bank and spreading out from where it runs in.
 */
function layFall(terrain:GlyphTerrain, cells:Map<number, Cell>, reach:Bounds):void {
	const { outlets, inlets } = endsOf(terrain, cells, reach);
	const toOutlet = distancesFrom(outlets);
	const fromInlet = distancesFrom(inlets);
	const free:Cell[] = [];
	for (const c of cells.values()) {
		c.fall = (toOutlet.get(c) ?? Infinity) - (fromInlet.get(c) ?? 0);
		if (Number.isFinite(c.fall) && toOutlet.get(c) !== 0 && fromInlet.get(c) !== 0 && c.next.length > 0) {
			free.push(c);
		}
	}
	for (let pass = 0; pass < SETTLING; pass++) {
		for (const c of free) {
			c.fall = sumBy(c.next, (b) => b.fall) / c.next.length;
		}
	}
	for (const a of cells.values()) {
		if (Number.isFinite(a.fall)) {
			// A missing side is a bank the water runs along: it falls level into it.
			a.downhill = unit(-sumBy(a.next, (b) => (b.fall - a.fall) * Math.sign(b.x - a.x)), -sumBy(a.next, (b) => (b.fall - a.fall) * Math.sign(b.z - a.z)));
		}
	}
}

/** The frame a way is drawn in: still water's is the world's. */
function frameOf(way:XZ):XZ {
	return way.x === 0 && way.z === 0 ? STILL_FRAME : way;
}

/** How far `along` and `across` change from cell `a` to its neighbor `b`: by the frame between them. */
function step(a:Cell, b:Cell):{ along:number; across:number } {
	const fa = frameOf(a.way);
	const fb = frameOf(b.way);
	const m = Math.hypot(fa.x + fb.x, fa.z + fb.z);
	const f = m >= 1e-5 ? { x: (fa.x + fb.x) / m, z: (fa.z + fb.z) / m } : fa;
	const dx = b.x - a.x;
	const dz = b.z - a.z;
	return { along: dx * f.x + dz * f.z, across: -dx * f.z + dz * f.x };
}

/**
 * The stream's frame over every cell, laid cell by cell out from one of each body of water and then evened out, so
 * `along` and `across` each change from a cell to the next as nearly as can be by the way the water runs between them.
 */
function layFrames(cells:Cell[]):void {
	const laid = new Set<Cell>();
	for (const first of cells) {
		if (laid.has(first)) {
			continue;
		}
		const f = frameOf(first.way);
		first.along = first.x * f.x + first.z * f.z;
		first.across = -first.x * f.z + first.z * f.x;
		laid.add(first);
		const queue = [first];
		for (let i = 0; i < queue.length; i++) {
			const a = queue[i];
			for (const b of a.next) {
				if (!laid.has(b)) {
					const s = step(a, b);
					b.along = a.along + s.along;
					b.across = a.across + s.across;
					laid.add(b);
					queue.push(b);
				}
			}
		}
	}
	for (let pass = 0; pass < SMOOTHING; pass++) {
		for (const b of cells) {
			if (b.next.length === 0) {
				continue;
			}
			let along = 0;
			let across = 0;
			for (const a of b.next) {
				const s = step(a, b);
				along += a.along + s.along;
				across += a.across + s.across;
			}
			b.along = along / b.next.length;
			b.across = across / b.next.length;
		}
	}
}

/** The water within `reach`: every cell's level and glyph current, land as nothing. */
function waterOf(terrain:GlyphTerrain, reach:Bounds):string {
	const cells:string[] = [`${reach.minX},${reach.minZ},${reach.maxX},${reach.maxZ}`];
	for (let z = reach.minZ + CELL_SIZE / 2; z < reach.maxZ; z += CELL_SIZE) {
		for (let x = reach.minX + CELL_SIZE / 2; x < reach.maxX; x += CELL_SIZE) {
			const tile = terrain.tileNear(x, z);
			cells.push(isWater(tile) ? `${tile.height},${tile.flow?.x ?? 0},${tile.flow?.z ?? 0}` : '');
		}
	}
	return cells.join('|');
}

/**
 * The currents of `terrain`'s water, the map's and `APRON` cells past its edge, as of its revision now: `was` itself, its
 * revision moved on, where the water is as it was then.
 */
export function planCurrents(terrain:GlyphTerrain, was?:Currents):Currents {
	const revision = terrain.revision();
	const map = terrain.bounds();
	if (!map) {
		return { revision, water: '', at: (x, z) => ({ way: STILL, along: x, across: z }) };
	}
	const reach:Bounds = { minX: map.minX - APRON * CELL_SIZE, maxX: map.maxX + APRON * CELL_SIZE, minZ: map.minZ - APRON * CELL_SIZE, maxZ: map.maxZ + APRON * CELL_SIZE };
	const water = waterOf(terrain, reach);
	if (was?.water === water) {
		was.revision = revision;
		return was;
	}
	const cells = new Map<number, Cell>();
	for (let z = reach.minZ + CELL_SIZE / 2; z < reach.maxZ; z += CELL_SIZE) {
		for (let x = reach.minX + CELL_SIZE / 2; x < reach.maxX; x += CELL_SIZE) {
			const tile = terrain.tileNear(x, z);
			if (isWater(tile)) {
				cells.set(keyAt(x, z), { x, z, height: tile.height, fall: Infinity, downhill: undefined, way: STILL, along: 0, across: 0, next: [], around: [], shore: shoreAt(terrain, x, z) });
			}
		}
	}
	const neighbor = (a:Cell, dx:number, dz:number):Cell | undefined => {
		const b = cells.get(keyAt(a.x + dx * CELL_SIZE, a.z + dz * CELL_SIZE));
		return b?.height === a.height ? b : undefined;
	};
	for (const a of cells.values()) {
		a.next = compact([neighbor(a, 1, 0), neighbor(a, -1, 0), neighbor(a, 0, 1), neighbor(a, 0, -1)]);
		const corners = [[1, 1], [1, -1], [-1, 1], [-1, -1]].filter(([dx, dz]) => neighbor(a, dx, 0) && neighbor(a, 0, dz)).map(([dx, dz]) => neighbor(a, dx, dz));
		a.around = [...a.next.map((b):[Cell, number] => [b, 1]), ...compact(corners).map((b):[Cell, number] => [b, Math.SQRT2])];
	}
	layFall(terrain, cells, reach);
	const list = [...cells.values()];
	for (const c of list) {
		c.way = Number.isFinite(c.fall) ? runAt(cells, c) : courseAt(terrain, c.x, c.z);
	}
	const ways = list.map((c) => (Number.isFinite(c.fall) ? alongBanks(cells, c) : c.way));
	list.forEach((c, i) => {
		c.way = ways[i];
	});
	layFrames(list);
	/** Blended between the centers of the water cells round a point within reach. */
	const within = (x:number, z:number):Current | undefined => {
		const fx = x / CELL_SIZE - 0.5;
		const fz = z / CELL_SIZE - 0.5;
		const ix = Math.floor(fx);
		const iz = Math.floor(fz);
		const tx = fx - ix;
		const tz = fz - iz;
		let w = 0, wx = 0, wz = 0, along = 0, across = 0;
		for (const [cx, cz] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
			const c = cells.get(gridKey(ix + cx, iz + cz));
			if (!c) {
				continue;
			}
			const k = (cx ? tx : 1 - tx) * (cz ? tz : 1 - tz);
			w += k;
			wx += k * c.way.x;
			wz += k * c.way.z;
			// Each cell's frame carried to the point, so a point between cells is where each of them puts it.
			const f = frameOf(c.way);
			along += k * (c.along + (x - c.x) * f.x + (z - c.z) * f.z);
			across += k * (c.across - (x - c.x) * f.z + (z - c.z) * f.x);
		}
		return w > 1e-6 ? { way: { x: wx / w, z: wz / w }, along: along / w, across: across / w } : undefined;
	};
	return {
		revision,
		water,
		at: (x, z) => {
			// Past the apron the land goes on as it is, so the current there runs straight on from the apron's edge.
			const px = clamp(x, reach.minX + CELL_SIZE / 2, reach.maxX - CELL_SIZE / 2);
			const pz = clamp(z, reach.minZ + CELL_SIZE / 2, reach.maxZ - CELL_SIZE / 2);
			const c = within(px, pz);
			if (!c) {
				return { way: STILL, along: x, across: z };
			}
			const f = frameOf(c.way);
			return { way: c.way, along: c.along + (x - px) * f.x + (z - pz) * f.z, across: c.across - (x - px) * f.z + (z - pz) * f.x };
		},
	};
}

/** Paints `currents` again onto every water sheet in `object` (each mesh with a `stream`), as {@link paintCurrents} first did. */
export function repaintCurrents(object:THREE.Object3D, currents:Currents):void {
	object.traverse((o) => {
		const geo = (o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
		const flow = geo?.getAttribute('flow');
		const stream = geo?.getAttribute('stream');
		const pos = geo?.getAttribute('position');
		if (!flow || !stream || !pos) {
			return;
		}
		for (let v = 0; v < pos.count; v++) {
			const c = currents.at(pos.getX(v), pos.getZ(v));
			flow.setXY(v, c.way.x, c.way.z);
			stream.setXY(v, c.along, c.across);
		}
		flow.needsUpdate = true;
		stream.needsUpdate = true;
	});
}

/** Paints the current onto every vertex of a water sheet `buf`: the way it runs (`flow`) and the stream's frame (`stream`). */
export function paintCurrents(buf:YBuf, currents:Currents):void {
	buf.flow.length = 0;
	buf.stream.length = 0;
	for (let v = 0; v < buf.v; v++) {
		const c = currents.at(buf.pos[v * 3], buf.pos[v * 3 + 2]);
		buf.flow.push(c.way.x, c.way.z);
		buf.stream.push(c.along, c.across);
	}
}

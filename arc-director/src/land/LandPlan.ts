import { seeded, seedAt, seedOf } from '../random.js';
import { Heap } from '../world/Heap.js';
import { unpair } from '../world/pairing.js';
import type { Vec } from '../world/world-types.js';
import { On, type GridKind, type LandArea, type LandKind, type LandOptions, type LandRoad, type LandSample, type LandSite, type LandZone, type RoadSpec, type ZoneSpec } from './land-types.js';
import { SiteLattice } from './SiteLattice.js';
import { warpAt } from './warp.js';

/** The default sizes past `tiny`, which is one cell. */
const SIZES:Readonly<Record<string, number>> = { small: 2048, medium: 6144, large: 16384 };
/** Steps of a cell's growth cost a zone's roughness scales: each cell's own draw, `0` to `ROUGH - 1`, over `ROUGH`. */
const ROUGH = 16;
/** Orders a heap of `[cost, id]` cheapest first, the lower ID on a tie. */
const byCost = (a:[number, number], b:[number, number]):boolean => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);

/** A grid zone's lots, by column and row of its grid, and the point its grid is anchored at. */
interface GridLots {
	anchor:Vec;
	lots:Map<string, string>;
}

/** The lots a point touches along one axis of a grid: the one it lies in, or on a street, the two either side. */
interface LotSpan {
	first:number;
	last:number;
}

/**
 * Land laid out as zones on sites, which the host samples point by point ({@link at}) for its tiles, voxels or
 * heightmap. Sites are those of a coarse lattice; a zone is the cells of a fine one grown to its size from the cells
 * holding its sites or points, over cells no other zone holds, and read through a warp, so borders bend. A grid kind
 * fills its zone with streets and lots by whole-number division, kept nowhere. Roads are lines from site to site, drawn
 * by the host.
 */
export class LandPlan {
	private readonly _cells:SiteLattice;
	private readonly _sites:SiteLattice;
	private readonly _seed:number;
	/** Draws each cell's roughness. */
	private readonly _roughSeed:number;
	private readonly _warp:number;
	private readonly _kinds:Readonly<Record<string, LandKind>>;
	private readonly _sizes:Readonly<Record<string, number>>;
	private readonly _ground:string;
	private readonly _zones = new Map<string, LandZone>();
	/** Each held cell's innermost zone. */
	private readonly _claims = new Map<number, string>();
	/** Each zone of a `peak` kind's cells by their ring in from its edge, the outer ring 0. */
	private readonly _rings = new Map<string, Map<number, number>>();
	/** Each grid zone's lots, worked out when first read and dropped when any zone changes. */
	private readonly _grids = new Map<string, GridLots>();
	private readonly _roads:LandRoad[] = [];

	constructor({ seed = 0, pitch = 16, warp = pitch >> 2, spacing = 64, kinds = {}, sizes = { tiny: pitch ** 2, ...SIZES }, ground = 'wild' }:LandOptions = {}) {
		if (warp < 0 || warp * 4 > pitch || !Number.isInteger(warp)) {
			throw new Error(`LandPlan: warp must be a whole number of paces from 0 to a quarter of the pitch, not ${warp}`);
		}
		this._cells = new SiteLattice(pitch, seed);
		this._sites = new SiteLattice(spacing, seedOf('sites', seed));
		this._seed = seed;
		this._roughSeed = seedOf('rough', seed);
		this._warp = warp;
		this._kinds = kinds;
		this._sizes = sizes;
		this._ground = ground;
	}

	public get zones():readonly LandZone[] {
		return [...this._zones.values()];
	}

	/** The size words a zone may take, smallest first. */
	public get sizes():string[] {
		return Object.keys(this._sizes).sort((a, b) => this._sizes[a] - this._sizes[b]);
	}

	/** Square paces of size word `size`, none for a word it does not take. */
	public getSize(size:string):number | undefined {
		return this._sizes[size];
	}

	public getZone(name:string):LandZone | undefined {
		return this._zones.get(name);
	}

	/** The roads laid, oldest first. */
	public get roads():readonly LandRoad[] {
		return this._roads;
	}

	/** A road laid through its sites. */
	public road(spec:RoadSpec):LandRoad {
		const road:LandRoad = { ...spec, points: spec.sites.map((id) => this.pointOf(id)) };
		this._roads.push(road);
		return road;
	}

	/**
	 * The cheapest way over the sites from any of `from` to any of `to`, each step to a site beside the last, as site IDs:
	 * a step costs its length, and a site's spacing for each height step squared, so a road goes round a hill rather than
	 * over it (`height` asked once a site). It keeps within two sites of the box its ends make.
	 */
	public route(from:readonly number[], to:readonly number[], height:(point:Vec)=>number):number[] {
		const ends = [...from, ...to].map((id) => unpair(id));
		const [lo, hi] = [Math.min, Math.max].map((pick, k) => [0, 1].map((axis) => pick(...ends.map((end) => end[axis])) + (k === 0 ? -2 : 2)));
		const heights = new Map<number, number>();
		const heightOf = (id:number):number => heights.get(id) ?? heights.set(id, height(this.pointOf(id))).get(id)!;
		const costs = new Map(from.map((id) => [id, 0]));
		const back = new Map<number, number>();
		const open = new Heap<[number, number]>(byCost);
		from.forEach((id) => open.push([0, id]));
		const goals = new Set(to);
		while (open.size > 0) {
			const [cost, id] = open.pop();
			if (goals.has(id)) {
				const way = [id];
				for (let at = back.get(id); at !== undefined; at = back.get(at)) {
					way.unshift(at);
				}
				return way;
			}
			if (cost > costs.get(id)!) {
				continue;
			}
			for (const next of Object.values(this._sites.sidesOf(id))) {
				const [i, j] = unpair(next);
				if (i < lo[0] || i > hi[0] || j < lo[1] || j > hi[1]) {
					continue;
				}
				const [a, b] = [this.pointOf(id), this.pointOf(next)];
				const step = Math.hypot(b[0] - a[0], b[1] - a[1]) + this._sites.pitch * (heightOf(next) - heightOf(id)) ** 2;
				if (cost + step < (costs.get(next) ?? Infinity)) {
					costs.set(next, cost + step);
					back.set(next, id);
					open.push([cost + step, next]);
				}
			}
		}
		return [];
	}

	/** The sites a road to `zone` runs from: the site nearest each point it grows from ({@link ZoneSpec}), each once. */
	public sitesOf(zone:ZoneSpec):number[] {
		return [...new Set(this.originsOf(zone).map((point) => this._sites.nearest(point, 1)[0]))];
	}

	/** The ground `zone` may hold, its warp included: two pitches round its cells' sites, or its own sites with none. */
	public areaOf(zone:LandZone):LandArea {
		const points = zone.cells.length > 0 ? zone.cells.map((cell) => this._cells.siteOf(cell)) : this.originsOf(zone);
		const reach = 2 * this._cells.pitch;
		return {
			min: [0, 1].map((k) => Math.min(...points.map((point) => point[k])) - reach),
			max: [0, 1].map((k) => Math.max(...points.map((point) => point[k])) + reach),
		};
	}

	/**
	 * The middle of `zone` and how far round it its ground reaches each way, as a round zone of its area would hold a
	 * square: the site of its cells nearest their middle that it (or a district of it) holds, and half that square's side.
	 * None for a zone of no cells.
	 */
	public coreOf(zone:LandZone):{ point:Vec; reach:number } | undefined {
		const points = zone.cells.map((cell) => this._cells.siteOf(cell));
		const middle = [0, 1].map((k) => points.reduce((sum, point) => sum + point[k], 0) / points.length);
		const away = (point:Vec):number => (point[0] - middle[0]) ** 2 + (point[1] - middle[1]) ** 2;
		const held = points.filter((point) => this.isInside(this.at(point).zone, zone.name));
		const [point] = (held.length > 0 ? held : points).sort((a, b) => away(a) - away(b));
		return point && { point, reach: this._cells.pitch * Math.sqrt(points.length / (2 * Math.PI)) };
	}

	/** The site `id`, with its neighbors north, east, south and west. */
	public getSite(id:number):LandSite {
		return { id, point: this.pointOf(id), neighbors: this._sites.sidesOf(id) };
	}

	/** The `count` sites nearest `point`, nearest first, the lower ID on a tie. */
	public nearestSites(point:Vec, count:number):LandSite[] {
		return this._sites.nearest(point, count).map((id) => this.getSite(id));
	}

	/**
	 * Grows a zone, replacing one of the same name. It takes only cells no other zone holds (a district: only its
	 * parent's), so it ends smaller than its size when hemmed in, and empty when the cells it grows from are taken.
	 */
	public zone(spec:ZoneSpec):LandZone {
		const parent = spec.in === undefined ? undefined : this._zones.get(spec.in);
		if (spec.in !== undefined && !parent) {
			throw new Error(`LandPlan: no zone ${spec.in} for ${spec.name} to be a district of`);
		}
		if (this.isInside(spec.in, spec.name)) {
			throw new Error(`LandPlan: ${spec.name} cannot be a district of itself or of its own district ${spec.in}`);
		}
		const area = typeof spec.size === 'number' ? spec.size : this._sizes[spec.size];
		if (area === undefined) {
			throw new Error(`LandPlan: no size ${spec.size}; sizes are ${Object.keys(this._sizes).join(', ')}`);
		}
		const origins = this.originsOf(spec);
		if (origins.length === 0) {
			throw new Error(`LandPlan: zone ${spec.name} needs a site or a point to grow from`);
		}
		this.remove(spec.name);
		const isFree = (cell:number):boolean => this._claims.get(cell) === spec.in;
		const roughness = this.kindOf(spec.kind).roughness ?? 1;
		const costs = new Map<number, number>();
		const cost = (cell:number):number => {
			let known = costs.get(cell);
			if (known === undefined) {
				const [sx, sy] = this._cells.siteOf(cell);
				const near = origins.reduce((best, [x, y]) => Math.min(best, (sx - x) ** 2 + (sy - y) ** 2), Infinity);
				known = near * (ROUGH + Math.floor(roughness * this.roughOf(cell)));
				costs.set(cell, known);
			}
			return known;
		};
		const starts = hasOrigins(spec)
			? [...new Set(origins.map((point) => this.cellUnder(point)))].filter(isFree)
			: parent!.cells.filter(isFree).map((cell) => [cost(cell), cell]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).slice(0, 1).map(([, cell]) => cell);
		const open = new Heap<[number, number]>(byCost);
		const seen = new Set(starts);
		starts.forEach((cell) => open.push([cost(cell), cell]));
		const cells:number[] = [];
		const target = Math.max(1, Math.round(area / this._cells.pitch ** 2));
		while (open.size > 0 && cells.length < target) {
			const [, cell] = open.pop();
			cells.push(cell);
			for (const side of Object.values(this._cells.sidesOf(cell))) {
				if (!seen.has(side) && isFree(side)) {
					seen.add(side);
					open.push([cost(side), side]);
				}
			}
		}
		cells.forEach((cell) => this._claims.set(cell, spec.name));
		const zone:LandZone = { ...spec, cells };
		this._zones.set(spec.name, zone);
		if (this.kindOf(spec.kind).rise === 'peak') {
			this._rings.set(spec.name, this.ringsOf(cells));
		}
		this._grids.clear();
		return zone;
	}

	/** What the land is at `point`, read to the whole pace. */
	public at(point:Vec):LandSample {
		const p = point.slice(0, 2).map(Math.floor);
		const cell = this.cellUnder(p);
		const name = this._claims.get(cell);
		const zone = name === undefined ? undefined : this._zones.get(name);
		const sample:LandSample = { kind: zone?.kind ?? this._ground, cell, height: 0, ...zone && { zone: zone.name } };
		let grid:Pick<LandSample, 'lot' | 'on'> | undefined;
		for (let held = zone; held; held = held.in === undefined ? undefined : this._zones.get(held.in)) {
			const kind = this.kindOf(held.kind);
			const elevation = kind.elevation ?? 0;
			const ring = this._rings.get(held.name)?.get(cell);
			sample.height += ring === undefined ? elevation : Math.sign(elevation) * Math.min(Math.abs(elevation), ring + 1);
			if (!grid && kind.layout === 'grid') {
				grid = this.onGrid(held, kind, p);
			}
		}
		return { ...sample, ...grid };
	}

	private kindOf(kind:string):LandKind {
		return this._kinds[kind] ?? {};
	}

	/** The point of site `id`, which must be a whole number of 0 or more. */
	private pointOf(id:number):Vec {
		if (!Number.isSafeInteger(id) || id < 0) {
			throw new Error(`LandPlan: no site ${id}; a site ID is a whole number of 0 or more`);
		}
		return this._sites.siteOf(id);
	}

	/** The draw that makes `cell` rough, from 0 to `ROUGH - 1`. */
	private roughOf(cell:number):number {
		return Math.floor(seeded(seedAt(this._roughSeed, ...unpair(cell)))() * ROUGH);
	}

	/** The cell the plan holds at `point` (whole paces): the one under it after the warp. */
	private cellUnder(point:Vec):number {
		const bend = warpAt(this._seed, this._cells.pitch, this._warp, point);
		return this._cells.cellAt([point[0] + bend[0], point[1] + bend[1]]);
	}

	/** Takes zone `name` away with its districts, giving its cells back to its parent or the wild. */
	private remove(name:string):void {
		const zone = this._zones.get(name);
		if (!zone) {
			return;
		}
		[...this._zones.values()].filter((other) => other.in === name).forEach((district) => this.remove(district.name));
		for (const cell of zone.cells) {
			if (zone.in === undefined) {
				this._claims.delete(cell);
			}
			else {
				this._claims.set(cell, zone.in);
			}
		}
		this._zones.delete(name);
		this._rings.delete(name);
		this._grids.clear();
	}

	/** `cells` by their ring in from the edge: 0 beside a cell not among them, each ring more one step further in. */
	private ringsOf(cells:readonly number[]):Map<number, number> {
		const held = new Set(cells);
		const sides = (cell:number):number[] => Object.values(this._cells.sidesOf(cell));
		const rings = new Map(cells.filter((cell) => sides(cell).some((side) => !held.has(side))).map((cell) => [cell, 0]));
		const open = [...rings.keys()];
		for (let k = 0; k < open.length; k++) {
			const ring = rings.get(open[k])! + 1;
			for (const side of sides(open[k])) {
				if (held.has(side) && !rings.has(side)) {
					rings.set(side, ring);
					open.push(side);
				}
			}
		}
		return rings;
	}

	/** Whether `zone` is `name` or one of its districts, however deep. */
	public isInside(zone:string | undefined, name:string):boolean {
		for (; zone !== undefined; zone = this._zones.get(zone)?.in) {
			if (zone === name) {
				return true;
			}
		}
		return false;
	}

	/** Where `spec` grows from: its sites' points and its own points to the whole pace, or for a district without either, its parent's. */
	private originsOf(spec:ZoneSpec):Vec[] {
		const parent = spec.in === undefined ? undefined : this._zones.get(spec.in);
		return hasOrigins(spec)
			? [...[spec.at ?? []].flat().map((id) => this.pointOf(id)), ...(spec.points ?? []).map((point) => point.slice(0, 2).map(Math.floor))]
			: parent ? this.originsOf(parent) : [];
	}

	/** The lot or street of `grid` at `point`: a street only beside a lot. */
	private onGrid(grid:LandZone, kind:GridKind, point:Vec):Pick<LandSample, 'lot' | 'on'> {
		const { anchor, lots } = this.gridOf(grid, kind);
		const [cols, rows] = [0, 1].map((k) => across(point[k] - anchor[k], kind.street, kind.block[k], kind.lot[k]));
		if (cols.first === cols.last && rows.first === rows.last) {
			const lot = lots.get(`${cols.first},${rows.first}`);
			return lot === undefined ? {} : { lot };
		}
		for (let row = rows.first; row <= rows.last; row++) {
			for (let col = cols.first; col <= cols.last; col++) {
				if (lots.has(`${col},${row}`)) {
					return { on: On.Road };
				}
			}
		}
		return {};
	}

	/**
	 * Every lot of `grid` whose edge paces are all inside it, numbered west to east, then north to south. Its cells are
	 * convex and warped less than a quarter pitch, so a lot whose edge is inside has every pace within inside too.
	 */
	private gridOf(grid:LandZone, kind:GridKind):GridLots {
		const known = this._grids.get(grid.name);
		if (known) {
			return known;
		}
		const [anchor] = this.originsOf(grid);
		const lots = new Map<string, string>();
		this._grids.set(grid.name, { anchor, lots });
		if (grid.cells.length === 0) {
			return { anchor, lots };
		}
		const { min, max } = this.areaOf(grid);
		const [first, last] = [min, max].map((corner) => [0, 1].map((k) => across(corner[k] - anchor[k], kind.street, kind.block[k], kind.lot[k]).first));
		for (let row = first[1]; row <= last[1]; row++) {
			for (let col = first[0]; col <= last[0]; col++) {
				const [x, y] = [0, 1].map((k) => anchor[k] + startOf(k === 0 ? col : row, kind.street, kind.block[k], kind.lot[k]));
				if (edgeOf(x, y, kind.lot[0], kind.lot[1]).every((pace) => this.isInside(this._claims.get(this.cellUnder(pace)), grid.name))) {
					lots.set(`${col},${row}`, `${grid.name}Lot${lots.size + 1}`);
				}
			}
		}
		return { anchor, lots };
	}

}

/** Whether `spec` names sites or points of its own to grow from. */
function hasOrigins(spec:ZoneSpec):boolean {
	return spec.at !== undefined || spec.points !== undefined;
}

/**
 * The lots touched `offset` paces from the anchor along one axis of a grid whose blocks are `lots` lots of `lot` paces
 * after a `street`: the one it lies in, or on a street, the two it runs between.
 */
function across(offset:number, street:number, lots:number, lot:number):LotSpan {
	const period = lots * lot + street;
	const block = Math.floor(offset / period);
	const rest = offset - block * period;
	if (rest < street) {
		return { first: block * lots - 1, last: block * lots };
	}
	const index = block * lots + Math.floor((rest - street) / lot);
	return { first: index, last: index };
}

/** The paces round the edge of a `width` by `height` rectangle whose north-west pace is `[x, y]`. */
function edgeOf(x:number, y:number, width:number, height:number):Vec[] {
	const paces:Vec[] = [];
	for (let i = 0; i < width; i++) {
		paces.push([x + i, y], [x + i, y + height - 1]);
	}
	for (let j = 1; j < height - 1; j++) {
		paces.push([x, y + j], [x + width - 1, y + j]);
	}
	return paces;
}

/** Where lot `index` starts along one axis, in paces from the anchor; the inverse of {@link across}. */
function startOf(index:number, street:number, lots:number, lot:number):number {
	const block = Math.floor(index / lots);
	return block * (lots * lot + street) + street + (index - block * lots) * lot;
}

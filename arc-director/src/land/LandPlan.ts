import { seeded, seedAt, seedOf } from '../random.js';
import { Heap } from '../world/Heap.js';
import { unpair } from '../world/pairing.js';
import type { Vec } from '../world/world-types.js';
import { On, type GridKind, type LandKind, type LandOptions, type LandSample, type LandSite, type LandZone, type ZoneSpec } from './land-types.js';
import { SiteLattice } from './SiteLattice.js';
import { warpAt } from './warp.js';

const SIZES:Readonly<Record<string, number>> = { small: 2048, medium: 6144, large: 16384 };
/** Steps of a cell's growth cost a zone's roughness scales: each cell's own draw, `0` to `ROUGH - 1`, over `ROUGH`. */
const ROUGH = 16;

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
 * heightmap. Sites are those of a coarse lattice; a zone is the cells of a fine one grown from its sites' cells to its
 * size, over cells no other zone holds, and read through a warp, so borders bend. A grid kind fills its zone with
 * streets and lots by whole-number division, kept nowhere.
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
	/** Each grid zone's lots, worked out when first read and dropped when any zone changes. */
	private readonly _grids = new Map<string, GridLots>();

	constructor({ seed = 0, pitch = 16, warp = pitch >> 2, sites: { spacing = 64 } = {}, kinds = {}, sizes = SIZES, ground = 'wild' }:LandOptions = {}) {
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

	public getZone(name:string):LandZone | undefined {
		return this._zones.get(name);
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
	 * parent's), so it ends smaller than its size when hemmed in, and empty when its sites' cells are taken.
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
			throw new Error(`LandPlan: zone ${spec.name} needs a site to grow from`);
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
		const starts = spec.at !== undefined
			? [...new Set(origins.map((point) => this.cellUnder(point)))].filter(isFree)
			: parent!.cells.filter(isFree).map((cell) => [cost(cell), cell]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).slice(0, 1).map(([, cell]) => cell);
		const open = new Heap<[number, number]>((a, b) => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]));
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
		for (let grid = zone; grid; grid = grid.in === undefined ? undefined : this._zones.get(grid.in)) {
			const kind = this.kindOf(grid.kind);
			if (kind.layout === 'grid') {
				return { ...sample, ...this.onGrid(grid, kind, p) };
			}
		}
		return sample;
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
		this._grids.clear();
	}

	/** Whether `zone` is `name` or one of its districts, however deep. */
	private isInside(zone:string | undefined, name:string):boolean {
		for (; zone !== undefined; zone = this._zones.get(zone)?.in) {
			if (zone === name) {
				return true;
			}
		}
		return false;
	}

	/** Where `spec` grows from: its sites, or its parent's. */
	private originsOf(spec:ZoneSpec):Vec[] {
		const parent = spec.in === undefined ? undefined : this._zones.get(spec.in);
		return spec.at !== undefined ? [spec.at].flat().map((id) => this.pointOf(id)) : parent ? this.originsOf(parent) : [];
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
		const sites = grid.cells.map((cell) => this._cells.siteOf(cell));
		// A cell reaches less than two pitches from its site, the warp included.
		const reach = 2 * this._cells.pitch;
		const [first, last] = [-reach, reach].map((pad) => [0, 1].map((k) => {
			const edge = (pad < 0 ? Math.min : Math.max)(...sites.map((site) => site[k])) + pad - anchor[k];
			return across(edge, kind.street, kind.block[k], kind.lot[k]).first;
		}));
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

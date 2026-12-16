import { seeded, seedAt, seedOf } from '../random.js';
import { Heap } from '../world/Heap.js';
import { hasTravel, Side, Travel } from '../world/worldbuilding-types.js';
import { pairOf, unpair } from '../world/pairing.js';
import type { RouteWorld } from '../world/route.js';
import { distance } from '../world/vec.js';
import type { Vec } from '../world/world-types.js';
import { type BorderLine, type GridKind, type LaidLine, type LandArea, type LandKind, type LandLot, type LandOptions, type LandSample, type LandSite, type LandZone, type LineKind, type ZoneSpec } from './land-types.js';
import { SiteLattice } from './SiteLattice.js';
import { warpAt } from './warp.js';
import { range, sumBy, uniq } from '../utils/collections.js';

/** The default sizes past `tiny`, which is one cell. */
const SIZES:{ readonly [size:string]:number } = { small: 2048, medium: 6144, large: 16384 };
/** Steps of a cell's growth cost a zone's roughness scales: each cell's own draw, `0` to `ROUGH - 1`, over `ROUGH`. */
const ROUGH = 16;
/** Orders a heap of `[cost, id]` cheapest first, the lower ID on a tie. */
const byCost = (a:[number, number], b:[number, number]):boolean => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);

/** A grid zone's lots, by column and row of its grid, and the point its grid is anchored at. */
interface GridLots {
	anchor:Vec;
	lots:Map<string, LandLot>;
}

/** A zone of a grid kind, with its kind. */
interface Grid {
	zone:LandZone;
	kind:GridKind;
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
 * fills its zone with streets and lots by whole-number division, kept nowhere. Lines are laid between places
 * ({@link lines}), one that carries walkers along the streets of each grid zone it runs into, and borders run round
 * zones ({@link borders}), all drawn by the host; {@link routes} is a coarse way over it all. A grid kind's `fill` puts
 * a thing of its own on each lot, picked by the seed, and its `square` one on the lot by its site, but on the lots
 * built on by hand ({@link setHandBuilt}) and those a line runs over: what stands there is generated from the plan,
 * never laid out step by step.
 */
export class LandPlan {
	private readonly _cells:SiteLattice;
	private readonly _sites:SiteLattice;
	private readonly _seed:number;
	/** Draws each cell's roughness. */
	private readonly _roughSeed:number;
	private readonly _warp:number;
	private readonly _kinds:{ readonly [kind:string]:LandKind };
	private readonly _sizes:{ readonly [size:string]:number };
	private readonly _ground:string;
	private readonly _lineKinds:{ readonly [kind:string]:LineKind };
	private readonly _zones = new Map<string, LandZone>();
	/** Each held cell's innermost zone. */
	private readonly _claims = new Map<number, string>();
	/** Each zone of a `peak` kind's cells by their ring in from its edge, the outer ring 0. */
	private readonly _rings = new Map<string, Map<number, number>>();
	/** Each grid zone's lots, worked out when first read and dropped when any zone changes. */
	private readonly _grids = new Map<string, GridLots>();
	/** Each grid zone's lot numbers by column and row of its grid, kept when it is laid again. */
	private readonly _lotNumbers = new Map<string, Map<string, number>>();
	/** The lots built on by hand, which no fill takes. */
	private _handBuilt = new Set<string>();
	private readonly _lines:LaidLine[] = [];
	/** The lines as they lie over the zones as they stand, worked out when first read and dropped when any zone changes. */
	private _laid?:LaidLine[];

	constructor({ seed = 0, pitch = 16, warp = pitch >> 2, spacing = 64, kinds = {}, sizes = { tiny: pitch ** 2, ...SIZES }, ground = 'wild', lines = {} }:LandOptions = {}) {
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
		this._lineKinds = lines;
	}

	public get zones():readonly LandZone[] {
		return [...this._zones.values()];
	}

	/** Paces between the sites, a landmark each. */
	public get spacing():number {
		return this._sites.pitch;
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

	/** The lines laid, as they lie ({@link LaidLine}), oldest first; with `area`, only those reaching into it. */
	public lines(area?:LandArea):LaidLine[] {
		return this.laid().filter((line) => !area || overlaps(boundsOf(line.points), area));
	}

	/** The zones' borders, zone by zone; with `area`, only those reaching into it. */
	public borders(area?:LandArea):BorderLine[] {
		const walked = this.walkedSteps();
		const drawn = new Set<string>();
		const borders = [...this._zones.values()].filter((zone) => zone.border !== undefined).flatMap((zone) => {
			// Each edge once, for the oldest zone it borders, and none a line that carries walkers crosses.
			const edges = zone.cells.flatMap((cell) => this._cells.cornersOf(cell).flatMap(({ point, across }, k, corners):Vec[][] => {
				const edge = `${Math.min(cell, across)},${Math.max(cell, across)}`;
				if (this.isInside(this._claims.get(across), zone.name) || walked.get(cell)?.has(across) || drawn.has(edge)) {
					return [];
				}
				drawn.add(edge);
				return [[point, corners[(k + 1) % corners.length].point]];
			}));
			return chainsOf(edges).map((chain):BorderLine => ({ border: zone.border!, zone: zone.name, points: this.bent(chain) }));
		});
		return borders.filter((line) => !area || overlaps(boundsOf(line.points), area));
	}

	/** Lays `line` along its points, and gives it as it lies ({@link LaidLine}). */
	public line(line:LaidLine):LaidLine {
		this._lines.push(line);
		this._laid = undefined;
		return this.laid().at(-1)!;
	}

	/** The points of a line over `sites`, in order, bent by the warp as borders are. */
	public pointsThrough(sites:readonly number[]):Vec[] {
		return this.bent(sites.map((id) => this.pointOf(id)));
	}

	/**
	 * The plan as a coarse route graph, as it stands now: a point at each cell, its neighbors the cells whose sites the
	 * line between crosses no third cell (so a step never cuts a corner of a zone it does not border) and those a line
	 * that carries walkers steps to, over `[x, y]` paces. Cells, not paces, so a search's 4,096 points reach across a
	 * city. A step across a zone's border or a line that stops walkers is shut but along a line that carries them; a step
	 * up or down costs a pitch for each level squared. Any point is a start: it steps to its own cell and those beside.
	 * Beside a host's own routes, never in place of them.
	 */
	public routes():RouteWorld<unknown> {
		const walked = this.walkedSteps();
		const shut = this.laid().filter((line) => hasTravel(this._lineKinds[line.kind]?.stops, Travel.Walk)).flatMap((line) => line.points.slice(1).map((point, k) => [line.points[k], point]));
		const cells = new Map<string, number>();
		const pointOf = (cell:number):Vec => {
			const point = this.bent([this._cells.siteOf(cell)])[0];
			cells.set(String(point), cell);
			return point;
		};
		const cellOf = (point:Vec):number => cells.get(String(point)) ?? this.cellUnder(point.slice(0, 2).map(Math.floor));
		const beside = (cell:number):number[] => {
			const [i, j] = unpair(cell);
			const site = this._cells.siteOf(cell);
			const clear = [-1, 0, 1].flatMap((dj) => [-1, 0, 1].map((di) => pairOf(i + di, j + dj))).filter((other) => {
				const mid = this._cells.siteOf(other).map((v, k) => (v + site[k]) / 2);
				return other !== cell && [cell, other].includes(this._cells.cellAt(mid));
			});
			return uniq([...clear, ...walked.get(cell) ?? []]);
		};
		return {
			getNeighbors: (point) => {
				const cell = cells.get(String(point));
				return (cell === undefined ? [cellOf(point), ...beside(cellOf(point))] : beside(cell)).map(pointOf);
			},
			getPassage: (who, from, to) => {
				const [a, b] = [cellOf(from), cellOf(to)];
				const isWalked = a === b || !!walked.get(a)?.has(b);
				if (!isWalked && (this.isBorderBetween(a, b) || shut.some(([c, d]) => crosses(from, to, c, d)))) {
					return undefined;
				}
				return { weight: 1 + (this._cells.pitch * (this.heightOf(b) - this.heightOf(a)) ** 2) / Math.max(1, distance(from, to)) };
			},
		};
	}

	/**
	 * The cheapest way over the sites from any of `from` to any of `to`, each step to a site beside the last, as site IDs:
	 * a step costs its length, plus a site's spacing for each height step squared, so it goes round a hill rather than
	 * over it (`height` asked once a site), and `toll` paces more onto a step from one site to the next where it gives them
	 * (`Infinity` shuts it). No step climbs more than `rise` levels: at 0, it only runs level or down. It keeps
	 * within two sites of the box its ends make.
	 */
	public route(from:readonly number[], to:readonly number[], height:(point:Vec)=>number, rise = Infinity, toll:(from:number, to:number)=>number = () => 0):number[] {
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
				if (i < lo[0] || i > hi[0] || j < lo[1] || j > hi[1] || heightOf(next) - heightOf(id) > rise) {
					continue;
				}
				const [a, b] = [this.pointOf(id), this.pointOf(next)];
				const step = Math.hypot(b[0] - a[0], b[1] - a[1]) + this._sites.pitch * (heightOf(next) - heightOf(id)) ** 2 + toll(id, next);
				if (cost + step < (costs.get(next) ?? Infinity)) {
					costs.set(next, cost + step);
					back.set(next, id);
					open.push([cost + step, next]);
				}
			}
		}
		return [];
	}

	/** The sites a line over the sites may start or end at for `zone`: the one nearest each point the zone grows from ({@link ZoneSpec}), each once. */
	public sitesOf(zone:ZoneSpec):number[] {
		return uniq(this.originsOf(zone).map((point) => this._sites.nearest(point, 1)[0]));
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
		const middle = [0, 1].map((k) => sumBy(points, (point) => point[k]) / points.length);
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
			? uniq(origins.map((point) => this.cellUnder(point))).filter(isFree)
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
		this._laid = undefined;
		const kind = this.kindOf(spec.kind);
		if (kind.layout === 'grid') {
			// Numbered as laid, so a plan laid again from the same steps names its lots the same.
			this.gridOf(zone, kind);
		}
		return zone;
	}

	/**
	 * Every lot of the grid zones, zone by zone and each by its number, with what fills it; with `area`, only those
	 * reaching into it.
	 */
	public lots(area?:LandArea):LandLot[] {
		const isIn = (lot:LandLot):boolean => !area || overlaps(lot, area);
		return [...this._zones.values()].flatMap((zone) => {
			const kind = this.kindOf(zone.kind);
			return kind.layout === 'grid' ? [...this.gridOf(zone, kind).lots.values()].filter(isIn).map((lot) => this.filled(lot)) : [];
		});
	}

	/** Lot `name` (`OakhamLot12`), with what fills it. */
	public getLot(name:string):LandLot | undefined {
		const lot = this.lotNamed(name);
		return lot && this.filled(lot);
	}

	/** The lots built on by hand, which no fill takes: they stay as the hand left them. */
	public setHandBuilt(lots:Iterable<string>):void {
		this._handBuilt = new Set(lots);
	}

	/** What the land is at `point`, read to the whole pace. */
	public at(point:Vec):LandSample {
		const p = point.slice(0, 2).map(Math.floor);
		const cell = this.cellUnder(p);
		const name = this._claims.get(cell);
		const zone = name === undefined ? undefined : this._zones.get(name);
		const sample:LandSample = { kind: zone?.kind ?? this._ground, cell, height: this.heightOf(cell), ...zone && { zone: zone.name } };
		const grid = this.gridAt(cell);
		return grid ? { ...sample, ...this.onGrid(grid.zone, grid.kind, p) } : sample;
	}

	/** The grid zone `cell` lies in: its innermost zone or the nearest zone that one is a district of, of a grid kind. */
	private gridAt(cell:number):Grid | undefined {
		const name = this._claims.get(cell);
		for (let held = name === undefined ? undefined : this._zones.get(name); held; held = held.in === undefined ? undefined : this._zones.get(held.in)) {
			const grid = this.gridNamed(held.name);
			if (grid) {
				return grid;
			}
		}
		return undefined;
	}

	/** Zone `name`, if it is of a grid kind. */
	private gridNamed(name:string):Grid | undefined {
		const zone = this._zones.get(name);
		const kind = zone && this.kindOf(zone.kind);
		return zone && kind?.layout === 'grid' ? { zone, kind } : undefined;
	}

	/** Lot `name`, without what fills it. */
	private lotNamed(name:string):LandLot | undefined {
		for (const zone of this._zones.values()) {
			const kind = this.kindOf(zone.kind);
			// A name may start as two zones' lots do (`OakLot` beside `Oak`), so each such grid is read.
			const lot = kind.layout === 'grid' && name.startsWith(`${zone.name}Lot`) ? [...this.gridOf(zone, kind).lots.values()].find((one) => one.name === name) : undefined;
			if (lot) {
				return lot;
			}
		}
		return undefined;
	}

	/** The levels `cell` stands above the host's ground: {@link LandSample.height}. */
	private heightOf(cell:number):number {
		const name = this._claims.get(cell);
		let height = 0;
		for (let held = name === undefined ? undefined : this._zones.get(name); held; held = held.in === undefined ? undefined : this._zones.get(held.in)) {
			const elevation = this.kindOf(held.kind).elevation ?? 0;
			const ring = this._rings.get(held.name)?.get(cell);
			height += ring === undefined ? elevation : Math.sign(elevation) * Math.min(Math.abs(elevation), ring + 1);
		}
		return height;
	}

	/** Whether a step from cell `a` to cell `b` crosses a zone's border: one holds one of them and not the other. */
	private isBorderBetween(a:number, b:number):boolean {
		const [inA, inB] = [a, b].map((cell) => this._claims.get(cell));
		return [...this._zones.values()].some((zone) => zone.border !== undefined && this.isInside(inA, zone.name) !== this.isInside(inB, zone.name));
	}

	/** The cells each line that carries walkers steps between, each way: the way through a border it crosses, and over a line that stops them. */
	private walkedSteps():Map<number, Set<number>> {
		const steps = new Map<number, Set<number>>();
		const link = (a:number, b:number):unknown => (steps.get(a) ?? steps.set(a, new Set()).get(a)!).add(b);
		for (const { points } of this.laid().filter((line) => this.isWalked(line))) {
			let last:number | undefined;
			points.slice(1).forEach((to, k) => {
				const from = points[k];
				const paces = Math.ceil(distance(from, to));
				for (let t = 0; t <= paces; t++) {
					const cell = this.cellUnder(from.map((v, axis) => Math.floor(v + ((to[axis] - v) * t) / Math.max(1, paces))));
					if (last !== undefined && last !== cell) {
						link(last, cell);
						link(cell, last);
					}
					last = cell;
				}
			});
		}
		return steps;
	}

	/**
	 * `chain`, points of the lattice the cells are drawn on, as points of the land: a point every quarter pitch along
	 * it, each moved back by the warp the plan is read through ({@link cellUnder}), found by stepping a few times.
	 */
	private bent(chain:readonly Vec[]):Vec[] {
		const quarter = this._cells.pitch / 4;
		const along = chain.flatMap((point, k):Vec[] => {
			const next = chain[k + 1];
			const parts = next ? Math.ceil(distance(point, next) / quarter) : 1;
			return range(parts).map((t) => (next ? point.map((v, axis) => v + ((next[axis] - v) * t) / parts) : point));
		});
		return along.map((point) => {
			let land = point;
			for (let step = 0; step < 3; step++) {
				const bend = warpAt(this._seed, this._cells.pitch, this._warp, land.map(Math.floor));
				land = point.map((v, axis) => v - bend[axis]);
			}
			return land;
		});
	}

	/** The lines as they lie, one that carries walkers along the streets of each grid zone it runs into ({@link LaidLine}). */
	private laid():LaidLine[] {
		return this._laid ??= this._lines.map((line) => (this.isWalked(line) ? { ...line, points: this.streeted(line) } : line));
	}

	/** Whether walkers move along `line`: it keeps to streets, and is the way through a border and over a line that stops them. */
	private isWalked(line:LaidLine):boolean {
		return hasTravel(this._lineKinds[line.kind]?.carries, Travel.Walk);
	}

	/**
	 * The points of `line`, with an end in a grid zone moved onto its nearest street (an end that names a lot, onto
	 * the street nearest the lot's middle), and each stretch over a grid zone, from where it enters or starts to where it
	 * leaves or ends, along that zone's streets.
	 */
	private streeted({ from, to, points: found }:LaidLine):Vec[] {
		const points = [...found];
		[from, to].forEach((name, end) => {
			const k = end === 0 ? 0 : points.length - 1;
			const lot = this.lotNamed(name);
			const point = lot ? lot.min.map((v, axis) => (v + lot.max[axis] + 1) / 2) : points[k];
			const grid = this.gridAt(this.cellUnder(point.map(Math.floor)));
			if (grid) {
				points[k] = this.ontoStreet(grid, point)[0];
			}
		});
		const way:Vec[] = [];
		let run:{ grid:Grid; from:Vec; last:Vec } | undefined;
		points.forEach((point, k) => {
			const next = points[k + 1];
			const paces = next ? Math.ceil(distance(point, next)) : 1;
			for (let t = 0; t < paces; t++) {
				const at = next ? point.map((v, axis) => v + ((next[axis] - v) * t) / paces) : point;
				const grid = this.gridAt(this.cellUnder(at.map(Math.floor)));
				if (run && grid?.zone !== run.grid.zone) {
					way.push(...this.alongStreets(run.grid, run.from, run.last));
					run = undefined;
				}
				if (grid) {
					run ??= { grid, from: at, last: at };
					run.last = at;
				}
				else if (t === 0) {
					way.push(point);
				}
			}
		});
		if (run) {
			way.push(...this.alongStreets(run.grid, run.from, run.last));
		}
		return way.filter((point, k) => k === 0 || point.some((v, axis) => v !== way[k - 1][axis]));
	}

	/**
	 * The way from `a` to `b` along the streets of `grid`: onto the street nearest each, and between them along one
	 * street, round one corner, or across the street halfway between two that run side by side.
	 */
	private alongStreets(grid:Grid, a:Vec, b:Vec):Vec[] {
		const [[from, k], [to, l]] = [this.ontoStreet(grid, a), this.ontoStreet(grid, b)];
		const across = 1 - k;
		const middle = this.streetLine(grid, across, (from[across] + to[across]) / 2);
		const turns = k !== l ? [from.map((v, axis) => (axis === l ? to[axis] : v))]
			: from[k] === to[k] ? []
			: [from, to].map((point) => point.map((v, axis) => (axis === across ? middle : v)));
		return [a, from, ...turns, to, b];
	}

	/** `point` moved straight onto the middle of the nearest street of `grid`, and the axis it moved along. */
	private ontoStreet(grid:Grid, point:Vec):[Vec, number] {
		const off = [0, 1].map((axis) => Math.abs(this.streetLine(grid, axis, point[axis]) - point[axis]));
		const k = off[1] < off[0] ? 1 : 0;
		return [point.map((v, axis) => (axis === k ? this.streetLine(grid, k, v) : v)), k];
	}

	/** Where along axis `k` the middle of the street of `grid` nearest `v` runs, across that axis. */
	private streetLine({ zone, kind }:Grid, k:number, v:number):number {
		const middle = this.gridOf(zone, kind).anchor[k] + kind.street / 2;
		const period = kind.block[k] * kind.lot[k] + kind.street;
		return middle + Math.round((v - middle) / period) * period;
	}

	/** `lot` as it is read: with no fill where a hand built on it or a line runs over it. */
	private filled(lot:LandLot):LandLot {
		const grid = this.gridNamed(lot.zone)!;
		// A line that keeps to streets, along the street beside it, is the street: it runs over no lot.
		const isStreet = (a:Vec, b:Vec):boolean => [0, 1].some((k) => a[k] === b[k] && this.streetLine(grid, k, a[k]) === a[k]);
		const isCrossed = this.laid().some((line) => {
			// Paces either side of its middle that the line covers.
			const reach = ((this._lineKinds[line.kind]?.width ?? 1) - 1) / 2;
			const [min, max] = [lot.min.map((v) => v - reach), lot.max.map((v) => v + 1 + reach)];
			return line.points.slice(1).some((to, k) => meets(line.points[k], to, min, max) && !(this.isWalked(line) && isStreet(line.points[k], to)));
		});
		if (!this._handBuilt.has(lot.name) && !isCrossed) {
			return lot;
		}
		const { fill, ...bare } = lot;
		return bare;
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
		this._laid = undefined;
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
	private onGrid(grid:LandZone, kind:GridKind, point:Vec):Pick<LandSample, 'lot' | 'isStreet'> {
		const { anchor, lots } = this.gridOf(grid, kind);
		const [cols, rows] = [0, 1].map((k) => across(point[k] - anchor[k], kind.street, kind.block[k], kind.lot[k]));
		if (cols.first === cols.last && rows.first === rows.last) {
			const lot = lots.get(`${cols.first},${rows.first}`)?.name;
			return lot === undefined ? {} : { lot };
		}
		for (let row = rows.first; row <= rows.last; row++) {
			for (let col = cols.first; col <= cols.last; col++) {
				if (lots.has(`${col},${row}`)) {
					return { isStreet: true };
				}
			}
		}
		return {};
	}

	/**
	 * Every lot of `grid` whose edge paces are all inside it, by number ({@link LandSample.lot}), each with its front and
	 * its fill. Its cells are convex and warped less than a quarter pitch, so a lot whose edge is inside has
	 * every pace within inside too.
	 */
	private gridOf(grid:LandZone, kind:GridKind):GridLots {
		const known = this._grids.get(grid.name);
		if (known) {
			return known;
		}
		const [anchor] = this.originsOf(grid);
		const lots = new Map<string, LandLot>();
		const numbers = this._lotNumbers.get(grid.name) ?? this._lotNumbers.set(grid.name, new Map()).get(grid.name)!;
		const fillSeed = seedOf(grid.name, this._seed);
		this._grids.set(grid.name, { anchor, lots });
		if (grid.cells.length === 0) {
			return { anchor, lots };
		}
		const { min, max } = this.areaOf(grid);
		const found:[number, string, LandLot][] = [];
		const [first, last] = [min, max].map((corner) => [0, 1].map((k) => across(corner[k] - anchor[k], kind.street, kind.block[k], kind.lot[k]).first));
		for (let row = first[1]; row <= last[1]; row++) {
			for (let col = first[0]; col <= last[0]; col++) {
				const [x, y] = [0, 1].map((k) => anchor[k] + startOf(k === 0 ? col : row, kind.street, kind.block[k], kind.lot[k]));
				if (edgeOf(x, y, kind.lot[0], kind.lot[1]).every((pace) => this.isInside(this._claims.get(this.cellUnder(pace)), grid.name))) {
					const [i, j] = [col, row].map((index, k) => index - Math.floor(index / kind.block[k]) * kind.block[k]);
					const front = j === 0 ? Side.North : j === kind.block[1] - 1 ? Side.South : i === 0 ? Side.West : i === kind.block[0] - 1 ? Side.East : undefined;
					const isSquare = col === 0 && row === 0 && kind.square !== undefined;
					const fill = isSquare ? kind.square : kind.fill?.length ? kind.fill[Math.floor(seeded(seedAt(fillSeed, col, row))() * kind.fill.length)] : undefined;
					const key = `${col},${row}`;
					const number = numbers.get(key) ?? numbers.set(key, numbers.size + 1).get(key)!;
					found.push([number, key, {
						name: `${grid.name}Lot${number}`, zone: grid.name, min: [x, y], max: [x + kind.lot[0] - 1, y + kind.lot[1] - 1], ...front && { front }, ...fill !== undefined && { fill }, ...isSquare && { isSquare },
					}]);
				}
			}
		}
		found.sort((a, b) => a[0] - b[0]).forEach(([, key, lot]) => lots.set(key, lot));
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

/** Whether the line from `a` to `b` passes through the box from `min` to `max`. */
function meets(a:Vec, b:Vec, min:Vec, max:Vec):boolean {
	let [from, to] = [0, 1];
	for (const k of [0, 1]) {
		const run = b[k] - a[k];
		const [enter, leave] = run === 0 ? (a[k] >= min[k] && a[k] <= max[k] ? [0, 1] : [1, 0]) : [(min[k] - a[k]) / run, (max[k] - a[k]) / run].sort((x, y) => x - y);
		[from, to] = [Math.max(from, enter), Math.min(to, leave)];
	}
	return from <= to;
}

/** Whether two areas share a pace. */
function overlaps(a:LandArea, b:LandArea):boolean {
	return [0, 1].every((k) => a.min[k] <= b.max[k] && a.max[k] >= b.min[k]);
}

/** The smallest area holding `points`. */
function boundsOf(points:readonly Vec[]):LandArea {
	return { min: [0, 1].map((k) => Math.min(...points.map((point) => point[k]))), max: [0, 1].map((k) => Math.max(...points.map((point) => point[k]))) };
}

/** Whether the line from `a` to `b` crosses the one from `c` to `d`. */
function crosses(a:Vec, b:Vec, c:Vec, d:Vec):boolean {
	const turn = (p:Vec, q:Vec, r:Vec):number => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
	return turn(a, b, c) !== turn(a, b, d) && turn(c, d, a) !== turn(c, d, b);
}

/**
 * `edges`, each from one point to the next, joined end to start into chains: one from each edge nothing ends at, then
 * round each loop left, back to its start. The edges of cells meet at corners worked out apart, so a corner is matched
 * to a thousandth of a pace.
 */
function chainsOf(edges:readonly Vec[][]):Vec[][] {
	const key = (point:Vec):string => point.map((v) => Math.round(v * 1000)).join(',');
	const from = new Map(edges.map((edge) => [key(edge[0]), edge]));
	const ends = new Set(edges.map((edge) => key(edge[1])));
	const used = new Set<Vec[]>();
	const chains:Vec[][] = [];
	for (const first of [...edges.filter((edge) => !ends.has(key(edge[0]))), ...edges]) {
		if (used.has(first)) {
			continue;
		}
		const chain = [first[0]];
		for (let edge = first as Vec[] | undefined; edge && !used.has(edge); edge = from.get(key(edge[1]))) {
			used.add(edge);
			chain.push(edge[1]);
		}
		chains.push(chain);
	}
	return chains;
}

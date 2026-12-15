import { getOrAdd, range } from '../utils/collections.js';
import type { Rect } from './placement.js';
import { findRoute, pointGoal, type RouteWorld } from './route.js';
import { distance } from './vec.js';
import type { Vec } from './world-types.js';

/** The ground a walkway is laid over. Points are the land plan's: `[x, y]` in paces, with `-y` north. */
export interface WalkwayGround {
	/** The ground rectangle of each built thing there, in the plan's axes. The walkway goes round them. */
	built:readonly Rect[];
	/** The ground's height at `point`, in levels, and whether it is water. A walkway avoids steps and water if it can. */
	getGround:(point:Vec)=>{ height:number; isWater:boolean };
}

/** One end of a walkway: the place it runs up to. */
export interface WalkwayEnd {
	point:Vec;
	/** For a built place with a front (a door): `edge`, the middle of its front, where the way ends, and `out`, one pace out from there. */
	front?:{ edge:Vec; out:Vec };
}

/** A search splits the straight way between its ends into this many steps, each a pace or longer. */
const STEPS = 48;
/** The most points a search may settle: enough for all the land it looks over. */
const SEARCH_CAP = 16384;
/** A walkway may stray at least this many paces past its ends, in any direction, to get round things. */
const LEAST_MARGIN = 32;
/** When an end is built over, a walkway looks this far from it, in paces, for an open spot to start at. */
const END_REACH = 16;
/** The cost of one pace over water, in paces. A bridge is costly, so a short way round the water wins. */
const WATER_TOLL = 8;
/** The cost of a step up or down, in paces, times its number of levels squared. */
const CLIMB_TOLL = 64;
/** When a walkway cannot keep its whole width clear, its middle still keeps this many paces from what is built. */
const SQUEEZED = 0.5;

/** How many paces past its ends a walkway between places `length` paces apart may stray. What is built that far out must be known. */
export function walkwayMargin(length:number):number {
	return Math.max(LEAST_MARGIN, length / 2);
}

const cellOf = (point:Vec):string => point.map(Math.floor).join(',');

/**
 * The points of a way to walk from `from` to `to`, `width` paces wide, found by the same pathfinding that walks
 * characters. It goes round what is built, and round water and steps in height when that is not much longer, and runs
 * straight wherever nothing is in the way. It reaches an end that has a front at that front if any way leads there,
 * else beside it. It keeps its whole width clear of what is built where it can, else only its middle. Undefined when
 * no way goes round, and no points when the ends are side by side, with nothing to walk between them.
 */
export function walkwayBetween(from:WalkwayEnd, to:WalkwayEnd, ground:WalkwayGround, width:number):Vec[] | undefined {
	const step = Math.max(1, Math.ceil(distance(from.point, to.point) / STEPS));
	// The ground of each cell is asked once, and shared by every search.
	const grounds = new Map<string, ReturnType<WalkwayGround['getGround']>>();
	const known = { ...ground, getGround: (point:Vec):ReturnType<WalkwayGround['getGround']> => getOrAdd(grounds, cellOf(point), () => ground.getGround(point)) };
	const sides = ({ point }:WalkwayEnd):WalkwayEnd => ({ point });
	let isBeside = false;
	for (const [a, b] of from.front || to.front ? [[from, to], [sides(from), sides(to)]] : [[from, to]]) {
		for (const [clear, stride] of [[width / 2 + SQUEEZED, step], [SQUEEZED, step], ...step > 1 ? [[SQUEEZED, 1]] : []]) {
			const way = wayWith(a!, b!, known, clear!, stride!);
			if (way && way.length > 0) {
				return way;
			}
			isBeside ||= way !== undefined;
		}
	}
	return isBeside ? [] : undefined;
}

/** One search for {@link walkwayBetween}: its middle `clear` paces off what is built, on points `stride` paces apart. */
function wayWith(from:WalkwayEnd, to:WalkwayEnd, { built, getGround: groundAt }:WalkwayGround, clear:number, stride:number):Vec[] | undefined {
	// The cells its middle may not pass through, worked out once for the whole search.
	const shut = new Set(built.flatMap(([a, b, c, d]) => range(Math.ceil(d + clear) - Math.floor(b - clear)).flatMap((j) => range(Math.ceil(c + clear) - Math.floor(a - clear)).flatMap((i) => {
		const cell = [Math.floor(a - clear) + i, Math.floor(b - clear) + j];
		const [x, y] = [cell[0]! + 0.5, cell[1]! + 0.5];
		return Math.hypot(Math.max(a - x, x - c, 0), Math.max(b - y, y - d, 0)) < clear ? [cellOf(cell)] : [];
	}))));
	const isShut = (point:Vec):boolean => shut.has(cellOf(point));
	/** The cost of the straight way from `a` to `b`, checked at each pace along it: at least its length, and `Infinity` if it is shut. */
	const costOf = (a:Vec, b:Vec):number => {
		const length = distance(a, b);
		const paces = Math.max(1, Math.ceil(length));
		let cost = 0;
		let height = groundAt(a).height;
		for (let k = 1; k <= paces; k++) {
			const point = a.map((v, axis) => v + ((b[axis]! - v) * k) / paces);
			if (isShut(point)) {
				return Infinity;
			}
			const here = groundAt(point);
			cost += (length / paces) * (here.isWater ? WATER_TOLL : 1) + CLIMB_TOLL * (here.height - height) ** 2;
			height = here.height;
		}
		return cost;
	};
	const [start, end] = [from, to].map((one) => standAt(one, clear, isShut));
	if (!start || !end) {
		return undefined;
	}
	if (distance(start, end) < 1) {
		// Right outside a front, the way is the step from there to it.
		return from.front || to.front ? [from.front?.edge ?? start, to.front?.edge ?? end] : [];
	}
	const margin = walkwayMargin(distance(from.point, to.point));
	const [least, most] = [start.map((v, axis) => Math.min(v, end[axis]!) - margin), start.map((v, axis) => Math.max(v, end[axis]!) + margin)];
	const world:RouteWorld<undefined> = {
		getNeighbors: (point) => {
			const [i, j] = point.map((v, axis) => (v - start[axis]!) / stride);
			return range(5).flatMap((dj) => range(5).map((di) => [Math.round(i!) + di - 2, Math.round(j!) + dj - 2]))
				.filter(([x, y]) => Math.max(Math.abs(x! - i!), Math.abs(y! - j!)) < 1.01 && Math.hypot(x! - i!, y! - j!) > 1e-6)
				.map((at) => at.map((v, axis) => start[axis]! + v * stride))
				.filter((at) => at.every((v, axis) => v >= least[axis]! && v <= most[axis]!));
		},
		getPassage: (who, a, b) => {
			const cost = costOf(a, b);
			return cost === Infinity ? undefined : { weight: cost / distance(a, b) };
		},
	};
	const route = findRoute(world, undefined, start, pointGoal(end), SEARCH_CAP);
	if ('blockers' in route) {
		return undefined;
	}
	const way = straightened([start, ...route.points], costOf);
	return [...from.front ? [from.front.edge] : [], ...way, ...to.front ? [to.front.edge] : []];
}

/** Where a walkway that keeps `clear` of what is built meets an end: before its front; with no front, the end itself or the nearest open spot. */
function standAt({ point, front }:WalkwayEnd, clear:number, isShut:(point:Vec)=>boolean):Vec | undefined {
	if (front) {
		const stand = front.edge.map((v, axis) => v + front.out[axis]! * (clear + 0.5));
		return isShut(stand) ? undefined : stand;
	}
	for (let r = 0; r <= END_REACH; r++) {
		const spokes = r === 0 ? 1 : 8 * r;
		const open = range(spokes).map((k) => [point[0]! + r * Math.cos((2 * Math.PI * k) / spokes), point[1]! + r * Math.sin((2 * Math.PI * k) / spokes)]).find((at) => !isShut(at));
		if (open) {
			return open;
		}
	}
	return undefined;
}

/** `way` without the points it does not need: a point is dropped when going straight past it costs no more. */
function straightened(way:readonly Vec[], costOf:(a:Vec, b:Vec)=>number):Vec[] {
	const legs = way.slice(1).map((point, k) => costOf(way[k]!, point));
	const kept = [way[0]!];
	for (let i = 0; i < way.length - 1;) {
		let next = i + 1;
		for (let j = i + 2, along = legs[i]!; j < way.length; j++) {
			along += legs[j - 1]!;
			if (costOf(way[i]!, way[j]!) <= along + 1e-6) {
				next = j;
			}
		}
		kept.push(way[next]!);
		i = next;
	}
	return kept;
}

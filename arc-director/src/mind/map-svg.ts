/**
 * Maps as SVG text, for any model to read: the land's colors traced into areas, and the landmarks as circles, in paces
 * on the ground, `x` east and `y` south.
 */

import { getOrAdd, maxBy, range, sum, sumBy } from '../utils/collections.js';
import { clamp, round } from '../utils/numbers.js';
import type { Vec } from '../world/world-types.js';

/** How far, in cells, a traced border may stray from the circle it is drawn as an arc of. */
const ARC_TOLERANCE = 0.3;
/** How far, in cells, a traced border may stray from a straight side it is drawn as. */
const LINE_TOLERANCE = 0.3;
/** How far, in cells, a long straight side may stray, kept small so a gentle curve is not taken for one. */
const STRAIGHT_TOLERANCE = 0.08;
/** The least length, in cells, of a straight side found before any arc, so an arc does not swallow it. */
const LONG_SIDE = 3;
/** The fewest points of a border an arc is fitted to. */
const LEAST_ARC_POINTS = 4;
/** The least turn, in radians, a stretch of border makes to be drawn as an arc. */
const LEAST_TURN = Math.PI / 6;
/** The smallest circle, in cells, a border is drawn as an arc of: a tighter bend is a corner. */
const LEAST_RADIUS = 1;
/** How far, in cells, a joint between an arc and its neighbor may move to lie on the arc's circle. */
const JOINT_SHIFT = 1;
/** How far round, in radians, an outline goes on one circle to be drawn as that whole circle. */
const WHOLE_TURN = 1.9 * Math.PI;
/** The most a tile's smoothness can be, in the top byte of its color. */
export const MOST_SMOOTH = 0x7f;
/** The radius, in cells, a corner of the most smooth tiles is rounded by. */
const LARGEST_ROUNDING = 4;
/** An area of at most this many cells keeps its steps: smoothed, a small one would lose its shape. */
const SMALL_AREA = 4;
/** A cell and its eight neighbors, as row and column offsets and how much each counts in a blur: the cell most, corners least. */
const NEAR:readonly { at:Vec; weight:number }[] = [-1, 0, 1].flatMap((row) => [-1, 0, 1].map((column) => ({ at: [row, column], weight: (2 - Math.abs(row)) * (2 - Math.abs(column)) })));

/** Where a map lies, in paces: `x`, `y` its top-left corner. */
export interface MapBox {
	x:number;
	y:number;
	width:number;
	height:number;
}

/** How a traced side bends: an arc of an ellipse with these radii (a circle's where cells are square), as SVG's `A` draws it. */
export interface TracedArc {
	radii:Vec;
	/** Whether it goes more than half way round. */
	isLarge:boolean;
	/** Whether it turns clockwise as drawn, `y` down. */
	isClockwise:boolean;
}

/** A side of a traced outline, from where the last one ends to `to`: straight, or an `arc`. */
export interface TracedSide {
	to:Vec;
	arc?:TracedArc;
}

/** An outline from `from` along its sides; closed when the last ends where it began. */
export interface TracedLine {
	from:Vec;
	sides:TracedSide[];
}

/** One color's land, traced: its outlines, each closed. */
export interface TracedArea {
	color:number;
	loops:TracedLine[];
}

/** What an SVG map draws an area as: its outlines in paces, and what it is. */
export interface SVGArea {
	/** The class it is drawn with: what the land is (`water`), or its color where nothing says. */
	kind:string;
	loops:readonly TracedLine[];
	/** The name of the thing this land is (`River`), as the path's id. */
	name?:string;
}

/** A landmark that may be land on the map: its name, its kind, and the points it lies at. */
export interface LandName {
	name:string;
	kind:string;
	spots:readonly Vec[];
}

/**
 * A landmark as an SVG map draws it: a path with no fill when it is a line (the rectangle it covers, when it is straight
 * along an axis and has a width), a rectangle when it is one box, else a circle, named by its id.
 */
export interface SVGThing {
	name:string;
	kind?:string;
	point:Vec;
	radius:number;
	box?:MapBox;
	/** The points it runs through, in paces; closed where the last is the first. */
	line?:readonly Vec[];
	/** How wide its `line` is across, in paces. */
	width?:number;
}

/** A side of a cell on its color's border: where it ends, the color across it (none off the map), and where the border crosses it. */
interface BorderEdge {
	to:Vec;
	across:number | undefined;
	crossing:Vec;
}

/** What fitting a map's borders shares: each border fitted so far by its key, the map's size, and how far a corner is rounded. */
interface BorderFit {
	borders:Map<string, TracedLine>;
	size:number;
	/** The radius, in cells, a kept corner at this point is rounded by. */
	roundingAt:(corner:Vec)=>number;
}

interface Circle {
	center:Vec;
	radius:number;
}

/** A stretch of traced border as it is fitted: the points it covers, and the circle it is an arc of, if it is one. */
interface Piece {
	from:Vec;
	to:Vec;
	points:Vec[];
	circle?:Circle;
	/** How far round its circle it goes, in radians, clockwise as drawn. */
	turn:number;
	/** Whether it is a long straight side, found before any arc, which no arc may take in. */
	isLong?:boolean;
}

/**
 * Each color of `colors` traced into the outlines of its land, placed in `box` (one cell to a unit where none is
 * given). Every border between cells of other colors (or none) is followed round through where it crosses each cell
 * side once the colors are blurred, then drawn as long straight sides, arcs of circles where it lies on one, and
 * shorter straight sides between; an outline on one circle all round is that circle. A right angle with long straight
 * sides, and a strip one cell wide, keep the shape their cells draw; a right angle is rounded as
 * smooth as the smoothest tile at it (a tile's smoothness is the top byte of its color, see {@link smoothnessOf}). A border two colors share is
 * fitted once, so both areas have the same edge there. Holes are outlines of their own, so the areas fill by the
 * even-odd rule.
 */
export function traceColors(tiles:readonly (readonly (number | undefined)[])[], box?:MapBox):TracedArea[] {
	const colors = tiles.map((line) => line.map((tile) => (tile === undefined ? undefined : colorOf(tile))));
	const rows = colors.length;
	const columns = Math.max(0, ...colors.map((line) => line.length));
	const at = (row:number, column:number):number | undefined => colors[row]?.[column];
	const isOnMap = (row:number, column:number):boolean => row >= 0 && column >= 0 && row < rows && column < columns;
	const areas = new Map<number, Map<string, BorderEdge[]>>();
	for (let row = 0; row < rows; row++) {
		for (let column = 0; column < columns; column++) {
			const color = at(row, column);
			if (color === undefined) {
				continue;
			}
			const edges = getOrAdd(areas, color, () => new Map<string, BorderEdge[]>());
			// Each side that borders another color, clockwise round the cell (`y` down), so the land is on its right.
			const sides:readonly [number, number, Vec, Vec][] = [
				[row - 1, column, [column, row], [column + 1, row]],
				[row, column + 1, [column + 1, row], [column + 1, row + 1]],
				[row + 1, column, [column + 1, row + 1], [column, row + 1]],
				[row, column - 1, [column, row + 1], [column, row]],
			];
			for (const [r, c, from, to] of sides) {
				const across = at(r, c);
				if (across === color) {
					continue;
				}
				// Where the blurred land falls to half, between this cell's middle and the next one's.
				const [inside, beyond] = isOnMap(r, c) ? [shareOf(colors, color, across, row, column), shareOf(colors, color, across, r, c)] : [1, 0];
				// A strip one cell wide on either side keeps its border on the cell side, so the blur does not thin it away.
				const isThin = isOnMap(r, c) && ((isOnMap(2 * row - r, 2 * column - c) && at(2 * row - r, 2 * column - c) !== color) || (isOnMap(2 * r - row, 2 * c - column) && at(2 * r - row, 2 * c - column) !== across));
				const t = inside === beyond || isThin ? 0.5 : clamp((inside - 0.5) / (inside - beyond), 0, 1);
				const crossing:Vec = [column + 0.5 + (c - column) * t, row + 0.5 + (r - row) * t];
				getOrAdd(edges, from.join(','), () => []).push({ to, across, crossing });
			}
		}
	}
	const borders = new Map<string, TracedLine>();
	const size = Math.max(rows, columns);
	const fit:BorderFit = {
		borders,
		size,
		roundingAt: ([column, row]) => {
			const near = [[row - 1, column - 1], [row - 1, column], [row, column - 1], [row, column]].filter(([r, c]) => isOnMap(r, c));
			return LARGEST_ROUNDING * Math.max(0, ...near.map(([r, c]) => smoothnessOf(tiles[r]?.[c] ?? 0))) / MOST_SMOOTH;
		},
	};
	const [scaleX, scaleY] = box ? [box.width / Math.max(1, columns), box.height / Math.max(1, rows)] : [1, 1];
	const place = ([column, row]:Vec):Vec => [(box?.x ?? 0) + column * scaleX, (box?.y ?? 0) + row * scaleY];
	return [...areas].map(([color, edges]) => ({
		color,
		loops: loopsOf(color, edges, fit).map((loop) => ({
			from: place(loop.from),
			sides: loop.sides.map(({ to, arc }) => ({ to: place(to), ...arc && { arc: { ...arc, radii: [arc.radii[0] * scaleX, arc.radii[1] * scaleY] } } })),
		})),
	}));
}

/**
 * How much of a cell's neighborhood (blurred as {@link NEAR} weighs it) is `color` rather than `across`, from 0 to 1:
 * other colors count for neither, so a third one near does not move the border between these two. The map's edge goes
 * on as its last cells.
 */
function shareOf(colors:readonly (readonly (number | undefined)[])[], color:number, across:number | undefined, row:number, column:number):number {
	const [rows, columns] = [colors.length, Math.max(...colors.map((line) => line.length))];
	let [own, both] = [0, 0];
	for (const { at: [r, c], weight } of NEAR) {
		const here = colors[clamp(row + r, 0, rows - 1)]?.[clamp(column + c, 0, columns - 1)];
		own += here === color ? weight : 0;
		both += here === color || here === across ? weight : 0;
	}
	return both === 0 ? 0.5 : own / both;
}

/**
 * The closed outlines `edges` chain into, each broken where the color across it changes and each stretch fitted as
 * {@link sharedBorder} fits it; an outline with one color across all round is fitted whole.
 */
function loopsOf(color:number, edges:Map<string, BorderEdge[]>, fit:BorderFit):TracedLine[] {
	const loops:TracedLine[] = [];
	for (const [key, ends] of edges) {
		while (ends.length > 0) {
			const corners:Vec[] = [key.split(',').map(Number)];
			const steps:BorderEdge[] = [];
			let next = ends.pop()!;
			steps.push(next);
			while (next.to.join(',') !== key) {
				corners.push(next.to);
				next = edges.get(next.to.join(','))!.pop()!;
				steps.push(next);
			}
			const breaks = steps.flatMap((step, k) => (step.across !== steps.at(k - 1)!.across ? [k] : []));
			if (breaks.length === 0) {
				loops.push(wholeBorder(corners, steps, color, fit));
				continue;
			}
			const lines = breaks.map((start, k) => {
				const end = breaks[(k + 1) % breaks.length];
				const span = range(start, end > start ? end : end + corners.length);
				const stretch = [...span, span.at(-1)! + 1].map((i) => corners[i % corners.length]);
				return sharedBorder(stretch, span.map((i) => steps[i % steps.length]), color, fit);
			});
			loops.push({ from: lines[0].from, sides: lines.flatMap((line) => line.sides) });
		}
	}
	return loops;
}

/** The key two areas' shared border is kept by: their colors, and its corners read the way that sorts first. */
function borderKey(corners:readonly Vec[], color:number, across:number | undefined):{ key:string; isForward:boolean } {
	const [forward, backward] = [corners, [...corners].reverse()].map((line) => line.map((point) => point.join(',')).join(' '));
	const colors = [String(color), String(across ?? 'none')].sort().join('|');
	return { key: `${colors} ${forward <= backward ? forward : backward}`, isForward: forward <= backward };
}

/**
 * A stretch of border between two colors, fitted with its end corners fixed, the same from either side: through where
 * it crosses each cell side, or along its corners where nothing is across.
 */
function sharedBorder(corners:readonly Vec[], steps:readonly BorderEdge[], color:number, fit:BorderFit):TracedLine {
	const across = steps[0].across;
	const { key, isForward } = borderKey(corners, color, across);
	const line = getOrAdd(fit.borders, key, () => {
		const [ends, crossings] = isForward ? [corners, steps.map((step) => step.crossing)] : [[...corners].reverse(), steps.map((step) => step.crossing).reverse()];
		if (across === undefined || crossings.length < 2) {
			return lineOf(cornerPieces(ends));
		}
		return lineOf(borderPieces(ends, crossings, fit, false));
	});
	return isForward ? line : reversed(line);
}

/**
 * A whole outline with one color across all round, fitted from the same start the other side reads it from (its least
 * corner, the way that sorts first), and left with its steps where it is small or nothing is across.
 */
function wholeBorder(corners:readonly Vec[], steps:readonly BorderEdge[], color:number, fit:BorderFit):TracedLine {
	const least = corners.reduce((best, point, k) => (point[0] < corners[best][0] || (point[0] === corners[best][0] && point[1] < corners[best][1]) ? k : best), 0);
	const order = [...range(least, corners.length), ...range(least)];
	const back = [order[0], ...order.slice(1).reverse()];
	const [aheadText, backText] = [order, back].map((line) => line.map((k) => corners[k].join(',')).join(' '));
	const isAhead = aheadText <= backText;
	const across = steps[0].across;
	const key = `${[String(color), String(across ?? 'none')].sort().join('|')} ${isAhead ? aheadText : backText}`;
	const line = getOrAdd(fit.borders, key, () => {
		const canonical = (isAhead ? order : back).map((k) => corners[k]);
		if (across === undefined || Math.abs(areaOf(canonical)) <= SMALL_AREA) {
			return lineOf(cornerPieces([...canonical, canonical[0]]));
		}
		// Each side's crossing in the same order: ahead, side k runs from corner k; back, from the corner after it.
		const crossings = isAhead ? order.map((k) => steps[k].crossing) : back.map((k) => steps[(k + corners.length - 1) % corners.length].crossing);
		return lineOf(borderPieces(canonical, crossings, fit, true));
	});
	return isAhead ? line : reversed(line);
}

/**
 * A border as pieces, from its corners and where it crosses each side between them (side k from corner k; closed when
 * `isClosed`, the last side back to the first corner). A right angle the cells draw with {@link LONG_SIDE} cells or
 * more straight on both sides is kept exact, its two straight runs on the cell sides, and what lies between such
 * corners is fitted on its own; an open border keeps its two end corners. A kept corner is rounded as smooth as the
 * cells about it are.
 */
function borderPieces(corners:readonly Vec[], crossings:readonly Vec[], fit:BorderFit, isClosed:boolean):Piece[] {
	const count = crossings.length;
	const cornerAt = (k:number):Vec => corners[k % corners.length];
	const { pins, kept } = rightAngles(corners, count, isClosed);
	const points = crossings.map((crossing, k) => (kept.has(k) ? midpointOf(cornerAt(k), cornerAt(k + 1)) : crossing));
	if (isClosed && pins.length === 0) {
		return loopPieces(points, fit.size);
	}
	const stops = isClosed ? [...pins, pins[0] + count] : [0, ...pins, count];
	const stretches = range(1, stops.length).map((k) => {
		const [start, end] = [stops[k - 1], stops[k]];
		const between = range(start, end).map((side) => points[side % count]);
		const run = [...isClosed || k > 1 ? [cornerAt(start)] : [], ...between, ...isClosed || k < stops.length - 1 ? [cornerAt(end)] : []];
		if (run.length < 2) {
			return cornerPieces(range(start, end + 1).map(cornerAt));
		}
		const pieces = piecesAlong(run, fit.size, false);
		pieces[0].from = cornerAt(start);
		pieces.at(-1)!.to = cornerAt(end);
		return pieces;
	});
	// Each kept corner between two stretches, rounded where its cells are smooth.
	const joints = range(isClosed ? stretches.length : stretches.length - 1).map((k) => {
		const [before, after] = [stretches[k], stretches[(k + 1) % stretches.length]];
		return { before, after, rounding: roundingOf(before.at(-1)!, after[0], fit.roundingAt(after[0].from)) };
	});
	for (const { before, after, rounding } of joints) {
		if (rounding) {
			before.at(-1)!.to = rounding.from;
			after[0].from = rounding.to;
			after.unshift(rounding);
		}
	}
	return stretches.flat();
}

/**
 * The arc a corner between two straight pieces is rounded by, `radius` at most and at most half of either piece, its
 * ends where it touches them; none where they are not straight or the corner is not rounded.
 */
function roundingOf(before:Piece, after:Piece, radius:number):Piece | undefined {
	const corner = after.from;
	const [inLength, outLength] = [distanceOf(before.from, corner), distanceOf(corner, after.to)];
	const r = Math.min(radius, inLength / 2, outLength / 2);
	if (before.circle || after.circle || r < 0.05) {
		return undefined;
	}
	const [inWay, outWay]:Vec[] = [[(corner[0] - before.from[0]) / inLength, (corner[1] - before.from[1]) / inLength], [(after.to[0] - corner[0]) / outLength, (after.to[1] - corner[1]) / outLength]];
	const cross = inWay[0] * outWay[1] - inWay[1] * outWay[0];
	if (Math.abs(cross) < 0.5) {
		return undefined;
	}
	const [from, to]:Vec[] = [[corner[0] - inWay[0] * r, corner[1] - inWay[1] * r], [corner[0] + outWay[0] * r, corner[1] + outWay[1] * r]];
	return { from, to, points: [from, to], circle: { center: [from[0] + outWay[0] * r, from[1] + outWay[1] * r], radius: r }, turn: Math.sign(cross) * Math.PI / 2 };
}

/**
 * The corners (by index) a border keeps as the cells draw them, and the sides (by index) of the straight runs that
 * meet there. A corner is kept where {@link LONG_SIDE} cells or more run straight on both sides; at both ends of a run
 * of at most two cells the border turns the same way round at (the end of a strip, or a notch), with a long run beside
 * it on each side or one short step away; and where a long run
 * meets a short one whose other end is kept, or is an end of the border. Stairs, which turn one way then the other,
 * are left to be fitted as slopes and curves.
 */
function rightAngles(corners:readonly Vec[], count:number, isClosed:boolean):{ pins:number[]; kept:Set<number> } {
	const wayOf = (k:number):Vec => {
		const [a, b] = [corners[k % corners.length], corners[(k + 1) % corners.length]];
		return [Math.sign(b[0] - a[0]), Math.sign(b[1] - a[1])];
	};
	const isSameWay = (k:number, j:number):boolean => wayOf(k)[0] === wayOf(j)[0] && wayOf(k)[1] === wayOf(j)[1];
	// Each run of sides that go the same way, as its first side and how many; a closed border's from where one begins.
	const first = isClosed ? Math.max(0, range(count).findIndex((k) => !isSameWay(k, k + count - 1))) : 0;
	const runs:{ start:number; length:number }[] = [];
	for (let k = first; k < first + count; k++) {
		if (runs.length > 0 && isSameWay(k, k - 1)) {
			runs.at(-1)!.length++;
		}
		else {
			runs.push({ start: k, length: 1 });
		}
	}
	// Turn k is where run k meets the next; an open border's ends are no turns, and count as kept.
	const turns = isClosed && runs.length > 1 ? runs.length : runs.length - 1;
	const next = (k:number):{ start:number; length:number } => runs[(k + 1) % runs.length];
	const isLong = (run:{ length:number }):boolean => run.length >= LONG_SIDE;
	const wayRound = (k:number):number => {
		const [a, b] = [wayOf(runs[k].start), wayOf(next(k).start)];
		return Math.sign(a[0] * b[1] - a[1] * b[0]);
	};
	const turnAt = (k:number):number | undefined => (isClosed ? (k + turns) % turns : k >= 0 && k < turns ? k : undefined);
	const isKept = range(turns).map((k) => isLong(runs[k]) && isLong(next(k)));
	// A run beside a cap leads to a long one: it is long, or a short step to one.
	const leadsLong = (k:number, step:number):boolean => {
		const [beside, beyond] = [runs.at((k + step) % runs.length)!, runs.at((k + 2 * step) % runs.length)!];
		return isLong(beside) || (beside.length <= 2 && isLong(beyond));
	};
	for (const [k, run] of runs.entries()) {
		const [before, after] = [turnAt(k - 1), turnAt(k)];
		if (run.length <= 2 && before !== undefined && after !== undefined && before !== after && wayRound(before) === wayRound(after) && leadsLong(k, -1) && leadsLong(k, 1)) {
			isKept[before] = isKept[after] = true;
		}
	}
	const isEndKept = (k:number | undefined):boolean => (k === undefined ? true : isKept[k]);
	for (let isChanged = true; isChanged;) {
		isChanged = false;
		for (const k of range(turns)) {
			if (!isKept[k] && ((isLong(runs[k]) && isEndKept(turnAt(k + 1))) || (isLong(next(k)) && isEndKept(turnAt(k - 1))))) {
				isKept[k] = isChanged = true;
			}
		}
	}
	const kept = new Set(range(turns).filter((k) => isKept[k]).flatMap((k) => [runs[k], next(k)]).flatMap((run) => range(run.start, run.start + run.length).map((side) => side % count)));
	const pins = range(turns).filter((k) => isKept[k]).map((k) => next(k).start % count);
	return { pins: isClosed ? pins.sort((a, b) => a - b) : pins, kept };
}

function midpointOf(a:Vec, b:Vec):Vec {
	return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

/** Corners as straight sides, each corner kept where the border turns. */
function cornerPieces(corners:readonly Vec[]):Piece[] {
	const turns = corners.filter((corner, k) => k === 0 || k === corners.length - 1 || offLine(corner, corners[k - 1], corners[k + 1]) > 0);
	return range(1, turns.length).map((k) => ({ from: turns[k - 1], to: turns[k], points: [turns[k - 1], turns[k]], turn: 0 }));
}

/** A closed run of points as pieces: one whole circle where it lies on one, else fitted from where its longest straight side begins. */
function loopPieces(points:readonly Vec[], size:number):Piece[] {
	const closed = [...points, points[0]];
	const circle = circleOf(points, size);
	const whole = circle && turnOf(closed, circle.center);
	if (circle && whole !== undefined && Math.abs(whole) >= WHOLE_TURN) {
		const [x, y] = circle.center;
		const [left, right]:Vec[] = [[x - circle.radius, y], [x + circle.radius, y]];
		const half = Math.sign(whole) * Math.PI;
		return [
			{ from: left, to: right, points: [...points], circle, turn: half },
			{ from: right, to: left, points: [...points], circle, turn: half },
		];
	}
	const longest = maxBy(straightRuns(closed), ([start, end]) => end - start);
	const start = longest ? longest[0] % points.length : 0;
	const turned = [...points.slice(start), ...points.slice(0, start)];
	return piecesAlong([...turned, turned[0]], size, true);
}

/** An open run of points (closed when `isClosed`: its last point its first) as pieces: long straight sides first, the rest fitted between. */
function piecesAlong(points:readonly Vec[], size:number, isClosed:boolean):Piece[] {
	const pieces:Piece[] = [];
	let from = 0;
	for (const [start, end] of [...straightRuns(points), [points.length - 1, points.length - 1]]) {
		if (start > from) {
			pieces.push(...fitted(points.slice(from, start + 1), size));
		}
		if (end > start) {
			pieces.push({ from: points[start], to: points[end], points: points.slice(start, end + 1), turn: 0, isLong: true });
		}
		from = end;
	}
	return joined(merged(pieces, size), isClosed);
}

/** Where `points` run straight for {@link LONG_SIDE} cells or more, as index pairs, in order. */
function straightRuns(points:readonly Vec[]):[number, number][] {
	const runs:[number, number][] = [];
	for (let start = 0; start < points.length - 1;) {
		let end = start + 1;
		while (end + 1 < points.length && offChord(points.slice(start, end + 2)) <= STRAIGHT_TOLERANCE) {
			end++;
		}
		if (distanceOf(points[start], points[end]) >= LONG_SIDE) {
			runs.push([start, end]);
			start = end;
		}
		else {
			start++;
		}
	}
	return runs;
}

/** A run of points as one straight side or one arc where it fits, else split where it strays furthest from straight. */
function fitted(points:readonly Vec[], size:number):Piece[] {
	const [first, last] = [points[0], points.at(-1)!];
	if (points.length < 3 || offChord(points) <= LINE_TOLERANCE) {
		return [{ from: first, to: last, points: [...points], turn: 0 }];
	}
	const arc = arcOf(points, size);
	if (arc) {
		return [arc];
	}
	const far = range(1, points.length - 1).reduce((best, k) => (offLine(points[k], first, last) > offLine(points[best], first, last) ? k : best), 1);
	return [...fitted(points.slice(0, far + 1), size), ...fitted(points.slice(far), size)];
}

/** `points` as an arc of the circle they lie on, if they lie on one and turn far enough round it. */
function arcOf(points:readonly Vec[], size:number):Piece | undefined {
	const circle = points.length >= LEAST_ARC_POINTS ? circleOf(points, size) : undefined;
	const turn = circle && turnOf(points, circle.center);
	if (!circle || turn === undefined || Math.abs(turn) < LEAST_TURN) {
		return undefined;
	}
	return { from: points[0], to: points.at(-1)!, points: [...points], circle, turn };
}

/**
 * The pieces with each two neighbors that lie on one line or one circle together made one side or one arc; a long
 * straight side is never taken into an arc.
 */
function merged(pieces:Piece[], size:number):Piece[] {
	for (let k = 0; k + 1 < pieces.length;) {
		const [a, b] = [pieces[k], pieces[k + 1]];
		const points = [...a.points, ...b.points.slice(1)];
		const isStraight = !a.circle && !b.circle && offChord(points) <= LINE_TOLERANCE;
		const one = isStraight ? straightOf(a, b, points) : a.isLong || b.isLong ? undefined : arcOf(points, size);
		if (one) {
			pieces.splice(k, 2, one);
			// A long side kept its line, so its far end moved: the neighbors there start or end where it does now.
			if (pieces[k + 1]) {
				pieces[k + 1].from = one.to;
			}
			if (pieces[k - 1]) {
				pieces[k - 1].to = one.from;
			}
			k = Math.max(0, k - 1);
		}
		else {
			k++;
		}
	}
	return pieces;
}

/**
 * Two straight neighbors as one side: along the line of the long one where one is long, so the short one does not tilt
 * it (its far end moved onto that line, unless that is further than {@link JOINT_SHIFT}), else from end to end.
 */
function straightOf(a:Piece, b:Piece, points:Vec[]):Piece {
	const [from, to] = a.isLong === b.isLong ? [a.from, b.to]
		: a.isLong ? [a.from, jointOf(b.to, footOf(b.to, a.from, a.to))]
		: [jointOf(a.from, footOf(a.from, b.from, b.to)), b.to];
	return { from, to, points, turn: 0, isLong: a.isLong || b.isLong };
}

/**
 * The pieces with each arc's ends moved onto its circle, its neighbors' with them: where a straight side meets it, to
 * where that side touches the circle, so no arc swells to reach its ends; a joint that would move further than
 * {@link JOINT_SHIFT} stays, since there the arc does not touch the side. An open run keeps its own two ends.
 */
function joined(pieces:Piece[], isClosed:boolean):Piece[] {
	pieces.forEach((piece, k) => {
		const circle = piece.circle;
		if (!circle) {
			return;
		}
		const [before, after] = [isClosed ? pieces.at(k - 1) : pieces[k - 1], isClosed ? pieces[(k + 1) % pieces.length] : pieces[k + 1]];
		if (before) {
			before.to = piece.from = jointOf(piece.from, before.circle ? ontoCircle(piece.from, circle) : footOf(circle.center, before.from, before.to));
		}
		if (after) {
			after.from = piece.to = jointOf(piece.to, after.circle ? ontoCircle(piece.to, circle) : footOf(circle.center, after.from, after.to));
		}
	});
	return pieces;
}

/** Where a joint moves: to `there`, unless that is further than {@link JOINT_SHIFT} from where it is. */
function jointOf(here:Vec, there:Vec):Vec {
	return distanceOf(here, there) <= JOINT_SHIFT ? there : here;
}

/** The pieces as a traced line, each arc on its circle, and none whose joints left it no length. */
function lineOf(pieces:readonly Piece[]):TracedLine {
	const kept = pieces.filter((piece) => pieces.length === 1 || distanceOf(piece.from, piece.to) > 0.05);
	return {
		from: kept[0].from,
		sides: kept.map(({ to, circle, turn }) => ({
			to,
			...circle && { arc: { radii: [circle.radius, circle.radius], isLarge: Math.abs(turn) > Math.PI, isClockwise: turn > 0 } },
		})),
	};
}

/** The same line read from its other end. */
function reversed(line:TracedLine):TracedLine {
	const points = [line.from, ...line.sides.map((side) => side.to)];
	return {
		from: points.at(-1)!,
		sides: line.sides.map((side, k) => ({ to: points[k], ...side.arc && { arc: { ...side.arc, isClockwise: !side.arc.isClockwise } } })).reverse(),
	};
}

/** The circle nearest `points` (least squares), if it is smaller than the map and they all lie within {@link ARC_TOLERANCE} of it. */
function circleOf(points:readonly Vec[], size:number):Circle | undefined {
	// Solve for D, E, F in x² + y² + Dx + Ey + F = 0.
	const rows = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
	for (const [x, y] of points) {
		const terms = [x, y, 1];
		const z = -(x * x + y * y);
		for (let i = 0; i < 3; i++) {
			for (let j = 0; j < 3; j++) {
				rows[i][j] += terms[i] * terms[j];
			}
			rows[i][3] += terms[i] * z;
		}
	}
	const solution = solved(rows);
	if (!solution) {
		return undefined;
	}
	const [d, e, f] = solution;
	const center:Vec = [-d / 2, -e / 2];
	const radius = Math.sqrt(center[0] ** 2 + center[1] ** 2 - f);
	if (!(radius < size) || radius < LEAST_RADIUS || points.some((point) => Math.abs(distanceOf(point, center) - radius) > ARC_TOLERANCE)) {
		return undefined;
	}
	return { center, radius };
}

/** The solution of three linear equations, each row its three factors and its sum; undefined where there is none. */
function solved(rows:number[][]):number[] | undefined {
	for (let i = 0; i < 3; i++) {
		const pivot = range(i, 3).reduce((best, k) => (Math.abs(rows[k][i]) > Math.abs(rows[best][i]) ? k : best), i);
		[rows[i], rows[pivot]] = [rows[pivot], rows[i]];
		if (Math.abs(rows[i][i]) < 1e-9) {
			return undefined;
		}
		for (let k = 0; k < 3; k++) {
			const factor = rows[k][i] / rows[i][i];
			for (let j = i; j < 4 && k !== i; j++) {
				rows[k][j] -= factor * rows[i][j];
			}
		}
	}
	return rows.map((row, i) => row[3] / row[i]);
}

/** How far round `center` the points go, in radians, clockwise as drawn (`y` down). */
function turnOf(points:readonly Vec[], center:Vec):number {
	const angles = points.map(([x, y]) => Math.atan2(y - center[1], x - center[0]));
	return sum(range(1, angles.length).map((k) => {
		const step = angles[k] - angles[k - 1];
		return step - 2 * Math.PI * Math.round(step / (2 * Math.PI));
	}));
}

/** The signed area a closed loop of corners holds (shoelace). */
function areaOf(loop:readonly Vec[]):number {
	return sum(loop.map((point, k) => {
		const next = loop[(k + 1) % loop.length];
		return point[0] * next[1] - next[0] * point[1];
	})) / 2;
}

/** The area a traced loop holds, its arcs' bulges counted. */
function lineArea(line:TracedLine):number {
	const points = [line.from, ...line.sides.map((side) => side.to)];
	const bulges = sum(line.sides.map(({ to, arc }, k) => {
		if (!arc) {
			return 0;
		}
		const radius = Math.sqrt(arc.radii[0] * arc.radii[1]);
		const angle = 2 * Math.asin(Math.min(1, distanceOf(points[k], to) / (2 * radius)));
		const turn = arc.isLarge ? 2 * Math.PI - angle : angle;
		return (arc.isClockwise ? 1 : -1) * radius * radius * (turn - Math.sin(turn)) / 2;
	}));
	return Math.abs(areaOf(points) + bulges);
}

function distanceOf(a:Vec, b:Vec):number {
	return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

/** How far `point` lies from the line through `a` and `b`. */
function offLine(point:Vec, a:Vec, b:Vec):number {
	const length = distanceOf(a, b);
	if (length === 0) {
		return distanceOf(point, a);
	}
	return Math.abs((b[0] - a[0]) * (a[1] - point[1]) - (a[0] - point[0]) * (b[1] - a[1])) / length;
}

/** How far the points stray at most from the line between the first and the last. */
function offChord(points:readonly Vec[]):number {
	return Math.max(...points.map((point) => offLine(point, points[0], points.at(-1)!)));
}

/** The point of the line through `a` and `b` nearest `point`. */
function footOf(point:Vec, a:Vec, b:Vec):Vec {
	const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
	const t = ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / (dx * dx + dy * dy || 1);
	return [a[0] + dx * t, a[1] + dy * t];
}

/** The point of `circle` nearest `point`. */
function ontoCircle(point:Vec, circle:Circle):Vec {
	const away = distanceOf(point, circle.center) || 1;
	return [circle.center[0] + (point[0] - circle.center[0]) * circle.radius / away, circle.center[1] + (point[1] - circle.center[1]) * circle.radius / away];
}

/**
 * `areas` with the land each of `names` is split off as its own area by its name: every outline of its kind that holds
 * one of its spots (and the holes in it), so a road a bridge cuts in two is named on both banks where it lies on both.
 * Each outline is named once, by the first that holds it.
 */
export function namedAreas(areas:readonly SVGArea[], names:readonly LandName[]):SVGArea[] {
	return areas.flatMap((area) => {
		const outer = area.loops.filter((loop) => !isHole(loop, area.loops));
		let rest = area.loops;
		const named = names.filter(({ kind }) => kind === area.kind).flatMap(({ name, spots }) => {
			const own = outer.filter((loop) => rest.includes(loop) && spots.some((spot) => isInside(spot, loop)));
			const loops = rest.filter((loop) => own.includes(loop) || own.some((one) => isHoleOf(loop, one)));
			rest = rest.filter((loop) => !loops.includes(loop));
			return loops.length > 0 ? [{ kind: area.kind, loops, name }] : [];
		});
		return [...rest.length > 0 ? [{ ...area, loops: rest }] : [], ...named];
	});
}

/** Whether `loop` lies inside another of `loops`. */
function isHole(loop:TracedLine, loops:readonly TracedLine[]):boolean {
	return loops.some((other) => other !== loop && isHoleOf(loop, other));
}

function isHoleOf(loop:TracedLine, outer:TracedLine):boolean {
	return loop !== outer && isInside(loop.from, outer) && lineArea(loop) < lineArea(outer);
}

/** How many points an arc is read as. Read as chords, a circle drawn as two arcs would have no inside. */
const ARC_STEPS = 8;

/** {@link ARC_STEPS} points along `arc` from `from` to `to`, the last one `to` itself. */
function alongArc(from:Vec, to:Vec, arc:TracedArc):Vec[] {
	const chord = distanceOf(from, to);
	if (chord === 0) {
		return [to];
	}
	const radius = Math.max(Math.sqrt(arc.radii[0] * arc.radii[1]), chord / 2);
	const rise = Math.sqrt(radius * radius - (chord / 2) ** 2);
	const middle:Vec = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
	const across:Vec = [-(to[1] - from[1]) / chord, (to[0] - from[0]) / chord];
	// Two circles pass through both ends: pick the one where the arc turns the right way and is large or small as flagged.
	const ways = [1, -1].map((side) => {
		const center:Vec = [middle[0] + across[0] * rise * side, middle[1] + across[1] * rise * side];
		const [start, end] = [from, to].map(([x, y]) => Math.atan2(y - center[1], x - center[0]));
		const round = ((end! - start!) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
		const turn = arc.isClockwise ? round : round - 2 * Math.PI;
		return { center, start: start!, turn };
	});
	const { center, start, turn } = ways.find((way) => Math.abs(way.turn) > Math.PI === arc.isLarge) ?? ways[0]!;
	return range(ARC_STEPS).map((k):Vec => (k === ARC_STEPS - 1 ? to : [center[0] + radius * Math.cos(start + turn * (k + 1) / ARC_STEPS), center[1] + radius * Math.sin(start + turn * (k + 1) / ARC_STEPS)]));
}

/** Whether `point` lies inside `loop`. Its arcs are followed along their curves, not cut straight. */
function isInside([x, y]:Vec, loop:TracedLine):boolean {
	let at = loop.from;
	const corners = [loop.from, ...loop.sides.flatMap((side) => {
		const from = at;
		at = side.to;
		return side.arc ? alongArc(from, side.to, side.arc) : [side.to];
	})];
	let inside = false;
	for (let i = 0, j = corners.length - 1; i < corners.length; j = i++) {
		const [[xi, yi], [xj, yj]] = [corners[i], corners[j]];
		if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
			inside = !inside;
		}
	}
	return inside;
}

/** A tile's color, without its smoothness. */
export function colorOf(tile:number):number {
	return tile & 0xffffff;
}

/** A tile's smoothness, from 0 (as its cells draw it) to {@link MOST_SMOOTH}. */
export function smoothnessOf(tile:number):number {
	return (tile >>> 24) & MOST_SMOOTH;
}

/** A color as a class: `c3a6a8a`. */
export function colorClass(color:number):string {
	return `c${color.toString(16).padStart(6, '0')}`;
}

/**
 * The SVG of a map: `box` its view in paces, each area a path filled by the even-odd rule, largest first, then each
 * thing a path with no fill through its points (when it is a line), a rectangle (when it is one box) or a circle, named
 * by its id; one element to a line, indented under the root.
 */
export function mapSVG(box:MapBox, areas:readonly SVGArea[], things:readonly SVGThing[]):string {
	const n = (value:number):string => String(round(value, 1));
	const at = ([x, y]:Vec):string => `${n(x)} ${n(y)}`;
	const pathOf = (line:TracedLine):string => {
		// A last straight side back to the start is the `Z`.
		const sides = line.sides.at(-1)?.arc || line.sides.length === 0 ? line.sides : line.sides.slice(0, -1);
		const steps = sides.map(({ to, arc }) => (arc ? `A ${n(arc.radii[0])} ${n(arc.radii[1])} 0 ${arc.isLarge ? 1 : 0} ${arc.isClockwise ? 1 : 0} ${at(to)}` : `L ${at(to)}`));
		return `M ${[at(line.from), ...steps].join(' ')} Z`;
	};
	const paths = [...areas].sort((a, b) => sumBy(b.loops, lineArea) - sumBy(a.loops, lineArea))
		.map(({ kind, loops, name }) => `\t<path${name ? ` id="${attribute(name)}"` : ''} class="${attribute(kind)}" fill-rule="evenodd" d="${loops.map(pathOf).join(' ')}"/>`);
	const lineOf = (line:readonly Vec[]):string => {
		const points = line.map(at).filter((point, k, all) => k === 0 || point !== all[k - 1]);
		// A line back to where it began is the `Z`.
		const isClosed = points.length > 2 && points[0] === points.at(-1);
		return `M ${(isClosed ? points.slice(0, -1) : points).join(' L ')}${isClosed ? ' Z' : ''}`;
	};
	const shapes = things.map(({ name, kind, point, radius, box, line, width }) => {
		const named = `id="${attribute(name)}"${kind ? ` class="${attribute(kind)}"` : ''}`;
		const band = line && width ? bandOf(line, width) : undefined;
		if (line && line.length > 1 && !band) {
			return `\t<path ${named} d="${lineOf(line)}"/>`;
		}
		const rect = band ?? box;
		return rect ? `\t<rect ${named} x="${n(rect.x)}" y="${n(rect.y)}" width="${n(rect.width)}" height="${n(rect.height)}"/>` : `\t<circle ${named} cx="${n(point[0])}" cy="${n(point[1])}" r="${n(radius)}"/>`;
	});
	return [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${[box.x, box.y, box.width, box.height].map(n).join(' ')}">`, ...paths, ...shapes, '</svg>'].join('\n');
}

/** The rectangle a line `width` across covers, where it runs straight north to south or east to west; else none. */
function bandOf(line:readonly Vec[], width:number):MapBox | undefined {
	// To the tenth of a pace the map is written in.
	const points = line.map((point) => point.map((v) => round(v, 1)));
	const isAlong = (axis:number):boolean => points.every((point) => point[axis] === points[0]![axis]);
	if (points.length < 2 || (!isAlong(0) && !isAlong(1))) {
		return undefined;
	}
	const [xs, ys] = [points.map(([x]) => x!), points.map(([, y]) => y!)];
	const [x, y] = [Math.min(...xs) - width / 2, Math.min(...ys) - width / 2];
	return { x, y, width: Math.max(...xs) - Math.min(...xs) + width, height: Math.max(...ys) - Math.min(...ys) + width };
}

/** `text` as an attribute's value holds it. */
function attribute(text:string):string {
	return text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

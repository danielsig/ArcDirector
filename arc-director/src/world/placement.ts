import type { NamingText } from '../character/text-with-ids.js';
import { seeded } from '../random.js';
import { checkAxes, fromLattice, groundAxes, rightOf, toLocal, type Axes } from './axes.js';
import { stepToward, wayToward } from './formation.js';
import { svgPathLines } from './svg-path.js';
import { axesOf, poseOf } from './lookup.js';
import { add, distance, dot, sub, unit } from './vec.js';
import { Medium, type HostWorld, type Pose, type Shape, type Vec } from './world-types.js';
import { Side, type Repel } from './worldbuilding-types.js';
import { maxBy, range, sumBy } from '../utils/collections.js';

/**
 * What a step asks of where one thing goes, by IDs and words as written ({@link Placement} holds the same as entities):
 * `against` names a thing, a side, or both; `by` names a thing, with or without a side of it.
 */
export interface SpotAsk {
	from?:string;
	toward?:readonly string[];
	distance?:number;
	in?:string;
	by?:{ thing:string; side?:string };
	under?:string;
	on?:string;
	against?:{ thing?:string; side?:string };
	/** Placed `from` a thing by its near edge, not its middle: `distance` runs to where it begins (an area dug out). */
	isByEdge?:boolean;
	/** The thing being moved, when this asks where it goes: from= itself is where it stands, not its line. */
	moving?:string;
	/** What it runs through, worked out already ({@link pathOf}): it stands at the middle of it all. */
	path?:readonly Vec[];
	/** The exact point it stands at (the middle of a box drawn on the map). Nothing else in the ask moves it. */
	at?:Vec;
}

/** Where the library puts what a step asks for, before its formation: the point, the way it slides to touch, and where a scatter may fall. */
export interface BaseSpot {
	point:Vec;
	slide?:Vec;
	/** Two ways along the ground and how far each reaches either side of `point`: the top of what it is on, the inside of what it is in. */
	area?:{ ways:[Vec, Vec]; from:[number, number]; to:[number, number] };
	/** Whether it stands on the ground under `point`, found by a cast down ({@link groundAt}); not what is on or in a thing, nor what is put above or below one. */
	isGrounded:boolean;
}

/** What is asked of the world besides poses: each thing's shapes, and the crowd's spacing. */
export interface ShapeSource {
	shapesOf(id:string):readonly Shape[];
	/** The points a wall or other line was made through, in order; undefined for anything else. Its sides are its line's, not the box's round it. */
	pathOf?(id:string):readonly Vec[] | undefined;
	spacing:number;
}

/** Half the width of a thing that runs through points: how far it reaches each side of its line, in paces. */
export const RUN_HALF_WIDTH = 0.5;

/** A stretch of a line faces a way when it runs nearly square to it: the cosine between the two must be under this. */
const ACROSS = 0.5;

/**
 * The point where line `path` faces `way`: the middle of its stretch that runs across `way`, the one farthest that way
 * (looking west, the arm of a wall that runs north to south). If no stretch runs across it, the line's end that way.
 */
function faceOf(path:readonly Vec[], way:Vec):Vec {
	const across = path.slice(1).map((to, i) => [path[i]!, to] as const).filter(([from, to]) => {
		const along = unit(sub(to, from));
		return along !== undefined && Math.abs(dot(along, way)) < ACROSS;
	});
	const middles = across.map(([from, to]) => from.map((v, i) => (v + to[i]!) / 2));
	return maxBy(middles.length > 0 ? middles : [...path], (point) => dot(point, way))!;
}

/** A line counts as straight while its middle lies at most this far, in paces, off the straight way between its ends. */
const STRAIGHT = 0.25;

/**
 * The direction into the bend of line `path`, on the ground: from the middle of its length toward the middle of the
 * straight way between its ends. For an L, that points into the corner it closes round. Undefined for a straight line,
 * and for one that closes on itself (a ring: its inside is the space in it).
 */
function bendOf(path:readonly Vec[]):Vec | undefined {
	const [first, last] = [path[0]!, path.at(-1)!];
	const stretches = path.slice(1).map((to, i) => ({ middle: path[i]!.map((v, k) => (v + to[k]!) / 2), length: distance(path[i]!, to) }));
	const length = sumBy(stretches, (stretch) => stretch.length);
	if (length === 0 || distance(first, last) < 1) {
		return undefined;
	}
	const middle = first.map((v, k) => sumBy(stretches, (stretch) => stretch.middle[k]! * stretch.length) / length);
	const into = sub(first.map((v, k) => (v + last[k]!) / 2), middle);
	return Math.hypot(...into) < STRAIGHT ? undefined : unit(into);
}

/** The point where line `path` turns most sharply: the corner of an L. Its inside and outside are measured from there. */
function cornerOf(path:readonly Vec[]):Vec {
	const turns = path.slice(1, -1).map((point, i) => {
		const [into, out] = [unit(sub(point, path[i]!)), unit(sub(path[i + 2]!, point))];
		return { point, turn: into && out ? 1 - dot(into, out) : 0 };
	});
	return maxBy(turns, (one) => one.turn)?.point ?? path[0]!;
}

/** How far a thing reaches beside what it is put by, in paces, when nothing says. */
const BY_GAP = 1;
/** How far a cast for the ground starts above a spot, and how deep below it it looks, in paces. */
const GROUND_ABOVE = 1;
const GROUND_BELOW = 100;

/**
 * How far `shapes` reach from `pose`'s pivot along the unit `way`, in world axes: the farthest any part comes, turned as
 * the thing faces and each part within it. 0 for none.
 */
export function reachAlong(shapes:readonly Shape[], pose:Pick<Pose, 'facing' | 'up'>, way:Vec, axes:Axes):number {
	const local = toLocal(way, pose.facing ?? axes.forward, axes, pose.up);
	return shapes.reduce((most, part) => {
		const own = part.facing ? toLocal(local, part.facing, axes, part.up) : local;
		const reach = part.type === 'sphere' ? part.radius : own.reduce((sum, v, i) => sum + Math.abs(v) * (part.extent[i] ?? 0) / 2, 0);
		return Math.max(most, dot(part.center ?? local.map(() => 0), local) + reach);
	}, shapes.length > 0 ? -Infinity : 0);
}

/** An area `width` by `depth` paces on the ground, east-west by north-south: what a dug room or field is made of. */
export function areaShape(given:Axes, width:number, depth:number):Shape[] {
	const axes = checkAxes(given);
	const [east, north] = groundAxes(axes);
	return [{ type: 'box', extent: add(east.map((v) => Math.abs(v) * width), north.map((v) => Math.abs(v) * depth)) }];
}

/** What a thing is made of when nothing says: a box by what it is, scaled by the crowd's `spacing`, its pivot at its foot. */
export function defaultShapes(given:Axes, spacing:number, what:'character' | 'item' | 'thing'):Shape[] {
	const axes = checkAxes(given);
	const [wide, high] = { character: [0.5, 1.8], item: [0.25, 0.25], thing: [1, 1] }[what].map((v) => v * spacing);
	const abs = (way:Vec | undefined, size:number):Vec => (way ?? axes.forward.map(() => 0)).map((v) => Math.abs(v) * size);
	const extent = add(add(abs(axes.right, wide), abs(axes.forward, wide)), abs(axes.up, high));
	return [{ type: 'box', extent, ...axes.up ? { center: axes.up.map((v) => v * high / 2) } : {} }];
}

/**
 * Where `ask` puts one thing made of `own` (facing `ownFacing`), or why it cannot be told: `on` a thing (on its top), `under`
 * one (at its foot), `against` a thing or a side of it (touching it), `against` a side of what it is `in` (touching it
 * from inside, with the place named or not) or `from` (from outside), `by` a thing or a side of it (a pace off, or
 * `distance`), `from` a thing `toward` sides and things for `distance` paces, or `in` a place or thing (at its middle, on
 * its bottom: a floor of a building is a place). A side is a compass side, `above` or `below` (where the world has up),
 * one of the game's own, the thing's front, back, left or right, or `inside` or `outside` its bend (inside a thing with no
 * bend means in it). With no side said, it goes inside the bend of a bent line, else east. Beside or from a thing, it
 * stands on the ground there, unless `above` or `below` is said: then it stays at that height.
 */
export function baseSpot(world:HostWorld<unknown>, ask:SpotAsk, own:readonly Shape[], ownFacing:Pick<Pose, 'facing' | 'up'>, source:ShapeSource):BaseSpot | NamingText {
	const axes = axesOf(world);
	const { path } = ask;
	if (ask.at) {
		return { point: [...ask.at], isGrounded: true };
	}
	if (path) {
		return { point: path[0].map((v, i) => (Math.min(...path.map((p) => p[i])) + Math.max(...path.map((p) => p[i]))) / 2), isGrounded: true };
	}
	const anchor = ask.on ?? ask.under ?? ask.against?.thing ?? ask.by?.thing ?? ask.from ?? ask.in;
	if (!axes || anchor === undefined) {
		return axes ? 'say where: from=, in=, on= or by=' : 'this world has no places to put things (no withWorld geometry)';
	}
	const of = (id:string):Pose | NamingText => poseOf(world, id) ?? ((name) => `there is no ${name(id)}`);
	const base = of(anchor);
	if (typeof base !== 'object') {
		return base;
	}
	const reach = (id:string, pose:Pose, way:Vec):number => reachAlong(source.shapesOf(id), pose, way, axes);
	const mine = (way:Vec):number => reachAlong(own, ownFacing, way, axes);
	const back = (way:Vec):Vec => way.map((v) => -v);
	const { up } = axes;
	// Its own foot at the anchor's.
	const foot = ():Vec => (up ? add(base.point, up, mine(back(up)) - reach(anchor, base, back(up))) : base.point);
	if (ask.on !== undefined || ask.under !== undefined) {
		const isOn = ask.on !== undefined;
		const point = !up ? base.point : isOn ? add(base.point, up, reach(anchor, base, up) + mine(back(up))) : foot();
		return { point, slide: up && (isOn ? back(up) : up), isGrounded: false, ...isOn ? { area: areaOf(axes, base, (way) => reach(anchor, base, way) - mine(way)) } : {} };
	}
	// A thing that runs through points (a wall) is touched along its line. With no side said, that is inside its bend.
	const isBeside = ask.against !== undefined || ask.by !== undefined;
	const line = isBeside ? source.pathOf?.(anchor) : undefined;
	const bend = line && line.length > 1 ? bendOf(line) : undefined;
	const side = ask.against?.side ?? ask.by?.side;
	if (side === Side.Inside && !bend) {
		// Inside a thing with no bend (a house, a ring) means in it.
		return line && line.length > 1 && distance(line[0]!, line.at(-1)!) >= 1 ? (name) => `${name(anchor)} runs straight, with no inside: say a side, north, south, east or west` : baseSpot(world, { in: anchor }, own, ownFacing, source);
	}
	if (side === Side.Outside && line && line.length > 1 && !bend) {
		return (name) => `${name(anchor)} runs straight, with no outside: say a side, north, south, east or west`;
	}
	const isSideSaid = side !== undefined || (ask.toward?.length ?? 0) > 0;
	const inward = side === Side.Inside || (!isSideSaid && isBeside) ? bend : side === Side.Outside ? bend && bend.map((v) => -v) : undefined;
	// The way out from the thing it is by or against, or from: a side of it, or `toward` sides and things from it.
	const words = inward || side === Side.Outside ? [] : side !== undefined ? [side] : ask.toward ?? [];
	const way = inward ?? (words.length > 0 ? wayToward(world, words, base.point, base) : undefined);
	const lost = words.length > 0 && !way ? words.join(', ') : undefined;
	// Said with `above` or `below`, it stays at the height asked (a lamp under a ceiling), not cast down to the ground.
	const isGrounded = !up || !words.some((word) => Math.abs(dot(stepToward(world, word) ?? up.map(() => 0), up)) > TOUCH);
	// A turn of `facing`, often written as a way.
	const turn = words.find((word) => word.startsWith('bit_'));
	if (lost !== undefined && turn !== undefined) {
		return `${turn} turns a facing, not a way: name the side alone, toward=${words.find((word) => word !== turn) ?? 'north'}`;
	}
	if (lost !== undefined && words.includes(anchor)) {
		// The thing a way is measured from lies no way from itself.
		const side = words.find((word) => word !== anchor) ?? 'north';
		return (name) => `toward names ${name(anchor)}, where it is measured from: name the side alone, toward=${side}`;
	}
	if (lost !== undefined) {
		// Each is one, but they cancel: all four sides at once, written for a ring.
		return words.every((word) => wayToward(world, [word], base.point, base)) ? `${lost} cancel out: say one side` : `no side or place ${lost}`;
	}
	const [east] = groundAxes(axes);
	if (ask.against !== undefined && (ask.against.thing ?? ask.in) === ask.in && anchor === ask.in) {
		// A side of the place it is in, with the place named or not: it goes against that side from inside.
		return { point: add(base.point, way!, reach(anchor, base, way!) - mine(way!)), slide: way, isGrounded };
	}
	if (ask.against !== undefined || ask.by !== undefined) {
		const out = way ?? east;
		const gap = ask.against !== undefined ? 0 : ask.distance ?? BY_GAP;
		// A thing that runs through points is touched where its line faces that way, not at the box round it.
		if (line && line.length > 1) {
			// Into a bend or round its back: from the line's corner, and past the corner the wall's own width makes.
			const from = inward ? cornerOf(line) : faceOf(line, out);
			const half = inward ? RUN_HALF_WIDTH * sumBy(groundAxes(axes), (axis) => Math.abs(dot(out, axis))) : RUN_HALF_WIDTH;
			return { point: add(from, out, half + gap + mine(back(out))), slide: back(out), isGrounded };
		}
		return { point: add(base.point, out, reach(anchor, base, out) + gap + mine(back(out))), slide: back(out), isGrounded };
	}
	if (anchor === ask.from) {
		// From a thing that runs through points (a wall), a way is measured from its line on that side, as by= is.
		const path = way && anchor !== ask.moving ? source.pathOf?.(anchor) : undefined;
		const start = path && path.length > 1 ? faceOf(path, way!) : base.point;
		return { point: way ? add(start, way, (ask.distance ?? 1) + (ask.isByEdge ? mine(back(way)) : 0)) : base.point, isGrounded };
	}
	// In a place or a thing, it stands on the bottom of it: the floor of a room, or of a ship's deck.
	return { point: foot(), area: areaOf(axes, base, (w) => reach(anchor, base, w) - mine(w)), isGrounded: false };
}

/** The points `through` names, in order, or why they cannot be told. */
export function pathOf(world:HostWorld<unknown>, through:readonly string[]):Vec[] | NamingText {
	const poses = through.map((id) => poseOf(world, id));
	const lost = through.find((id, i) => !poses[i]);
	return lost !== undefined ? (name) => `there is no ${name(lost)}` : poses.length < 2 ? 'through takes two points or more' : poses.map((pose) => pose!.point);
}

/** A box drawn on the map: its middle on the ground, its `width` from west to east and its `depth` from north to south, in paces. */
export interface DrawnBox {
	point:Vec;
	width:number;
	depth:number;
}

/**
 * The box that an SVG `<rect>` draws, or the box round what a path draws, on the ground in paces (`x` east, `y` south,
 * as an SVG map shows the land). Gives why when `svg` draws no box.
 */
export function svgBoxOf(world:HostWorld<unknown>, svg:string):DrawnBox | NamingText {
	const axes = axesOf(world);
	if (!axes) {
		return 'this world has no ground to draw svg on';
	}
	const corners = svgShapeLines(svg, true)?.flat();
	if (!corners?.length) {
		return 'svg draws no box: give a <rect x="" y="" width="" height=""/> or a path round where it goes';
	}
	const [xs, ys] = [corners.map(([x]) => x!), corners.map(([, y]) => y!)];
	const [west, east, north, south] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
	if (west === east || north === south) {
		return `the box svg draws has no ${west === east ? 'width' : 'height'}: give a <rect x="" y="" width="" height=""/>`;
	}
	return { point: fromLattice([(west + east) / 2, (north + south) / 2], axes), width: east - west, depth: south - north };
}

/** A drawn `<rect>` this wide or narrower, in paces, stands for the line down its middle (a wall drawn as a strip). */
const THIN_RECT = 2;

/** The element `svg` draws its shape with, in lowercase. Undefined for a `<path>`, bare path data or anything else. */
function svgTagOf(svg:string):string | undefined {
	return /<\s*(rect|line|polyline|polygon)\b/i.exec(svg)?.[1]?.toLowerCase();
}

/** The number `svg` writes for its attribute `name`, if it does. */
function svgNumberOf(svg:string, name:string):number | undefined {
	const written = new RegExp(`\\s${name}\\s*=\\s*["']\\s*([-+.\\d]+)`).exec(svg)?.[1];
	return written === undefined ? undefined : Number(written);
}

/** How wide and how high a `<rect>` is. A model may write its height as `depth`, the word a spawn uses for a thing's size. */
function svgRectSize(svg:string):[number, number] {
	return [svgNumberOf(svg, 'width') ?? 0, svgNumberOf(svg, 'height') ?? svgNumberOf(svg, 'depth') ?? 0];
}

/** Whether `svg` draws an area, not a line: a `<rect>` that is not thin. */
export function drawsArea(svg:string):boolean {
	return svgTagOf(svg) === 'rect' && Math.min(...svgRectSize(svg)) > THIN_RECT;
}

/**
 * The lines an SVG shape draws, in its own units. It reads a `<path>`'s `d` (or bare path data), a `<line>`, a
 * `<polyline>`, a `<polygon>` (closed) and a `<rect>`. A thin `<rect>` is the line down its middle, any other its edge
 * all round. With `isBox`, a `<rect>` is just its two corners. Undefined when it draws nothing.
 */
function svgShapeLines(svg:string, isBox = false):Vec[][] | undefined {
	const number = (name:string):number => svgNumberOf(svg, name) ?? 0;
	const tag = svgTagOf(svg);
	const read = ():Vec[][] | undefined => {
		if (tag === 'rect') {
			const [x, y, [w, h]] = [number('x'), number('y'), svgRectSize(svg)];
			if (isBox) {
				return [[[x, y], [x + w, y + h]]];
			}
			return drawsArea(svg)
				? [[[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]]
				: [w >= h ? [[x, y + h / 2], [x + w, y + h / 2]] : [[x + w / 2, y], [x + w / 2, y + h]]];
		}
		if (tag === 'line') {
			return [[[number('x1'), number('y1')], [number('x2'), number('y2')]]];
		}
		if (tag === 'polyline' || tag === 'polygon') {
			const values = (/\spoints\s*=\s*["']([^"']*)/.exec(svg)?.[1] ?? '').match(/[-+]?(?:\d+\.?\d*|\.\d+)/g)?.map(Number) ?? [];
			const points = range(Math.floor(values.length / 2)).map((k) => [values[2 * k]!, values[2 * k + 1]!]);
			return points.length < 2 ? undefined : [tag === 'polygon' ? [...points, points[0]!] : points];
		}
		return svgPathLines(/\sd\s*=\s*(["'])([\s\S]*?)\1/.exec(svg)?.[2] ?? svg);
	};
	const lines = read();
	return lines?.some((line) => line.some((point) => point.some((v) => !Number.isFinite(v)))) ? undefined : lines;
}

/**
 * The line an SVG shape draws, on the ground in paces (`x` east, `y` south, as an SVG map shows the land). It takes path
 * data, or a `<path>`, `<line>`, `<polyline>`, `<polygon>` or `<rect>` ({@link svgShapeLines}). Gives why when it fails.
 */
export function svgPathOf(world:HostWorld<unknown>, svg:string):Vec[] | NamingText {
	const axes = axesOf(world);
	const lines = svgShapeLines(svg);
	if (!axes) {
		return 'this world has no ground to draw svg on';
	}
	if (!lines) {
		return 'svg draws no line: give path data ("M 4 13 L 10 13"), or a <path>, <line>, <polyline> or <rect>';
	}
	return lines.length > 1 ? 'svg draws one line, one M; spawn again for another' : lines[0].map((point) => fromLattice(point, axes));
}

/** The ground footprint of what is at `pose`, as far as `room` says it reaches each way (less what is put there). */
function areaOf(axes:Axes, pose:Pose, room:(way:Vec)=>number):BaseSpot['area'] {
	const ahead = unit(pose.facing ?? axes.forward) ?? axes.forward;
	const right = rightOf(ahead, axes, pose.up) ?? groundAxes(axes)[0];
	const span = (way:Vec):[number, number] => [-Math.max(0, room(way.map((v) => -v))), Math.max(0, room(way))];
	const [r, f] = [span(right), span(ahead)];
	return { ways: [right, ahead], from: [r[0], f[0]], to: [r[1], f[1]] };
}

/**
 * Where on the ground below `point` something made of `own` stands: a cast down through solid things
 * (`castRay(Medium.Solid)`), from a pace above its top. `point` as it is where the world has no up or no `castRay`, or the
 * cast meets nothing.
 */
export function groundAt(world:HostWorld<unknown>, point:Vec, own:readonly Shape[], ownFacing:Pick<Pose, 'facing' | 'up'>):Vec {
	const axes = axesOf(world);
	const up = axes?.up;
	if (!up || !world.geometry?.castRay) {
		return point;
	}
	const down = up.map((v) => -v);
	const start = add(point, up, reachAlong(own, ownFacing, up, axes) + GROUND_ABOVE);
	const hit = world.geometry.castRay(Medium.Solid, start, add(point, down, GROUND_BELOW));
	return hit ? add(add(start, down, hit.distance), up, reachAlong(own, ownFacing, down, axes)) : point;
}

/**
 * Whether where `id` stands lies within what `ground` is made of, along the ground each way, and meets it in height:
 * still on, in or under it, as far as its footprint tells (a flat world has nothing more to tell them apart by).
 */
export function liesWithin(world:HostWorld<unknown>, id:string, ground:string, source:ShapeSource):boolean {
	const axes = axesOf(world);
	const [here, base] = [poseOf(world, id), poseOf(world, ground)];
	if (!axes || !here || !base) {
		return false;
	}
	const off = here.point.map((v, i) => v - base.point[i]);
	const shapes = source.shapesOf(ground);
	const isOver = groundAxes(axes).flatMap((way) => [way, way.map((v) => -v)]).every((way) => dot(off, way) <= reachAlong(shapes, base, way, axes) + TOUCH);
	return isOver && liftOf({ heights: heightsOf(axes, here, source.shapesOf(id)) }, { heights: heightsOf(axes, base, shapes) }) <= TOUCH;
}

/** How far apart a scatter of things made of `own` falls when nothing says: three times as far as one reaches across the ground, a pace at least. */
export function scatterGap(axes:Axes, own:readonly Shape[]):number {
	return Math.max(1, 3 * Math.max(...groundAxes(axes).map((way) => reachAlong(own, {}, way, axes))));
}

/**
 * Offsets from `spot` for a scatter of `count`, `spacing` apart where there is room: over its area (the top of what it is
 * on, the inside of what it is in), else round it, wide enough for them all. Seeded, so a step lands them the same again;
 * past `count`, spares to draw from when the game turns one down.
 */
export function scatterOffsets(world:HostWorld<unknown>, spot:BaseSpot, count:number, spacing:number, seed:number):Vec[] {
	const axes = axesOf(world)!;
	const rand = seeded(seed);
	const [east, north] = groundAxes(axes);
	const radius = spacing * Math.max(1, Math.sqrt(count));
	const area = spot.area;
	const sample = ():Vec => {
		if (area) {
			const along = (i:number):number => area.from[i] + rand() * (area.to[i] - area.from[i]);
			return add(area.ways[0].map((v) => v * along(0)), area.ways[1], along(1));
		}
		const [angle, r] = [rand() * Math.PI * 2, radius * Math.sqrt(rand())];
		return add(east.map((v) => v * Math.cos(angle) * r), north, Math.sin(angle) * r);
	};
	const out:Vec[] = [];
	let gap = spacing;
	for (let tries = 1; out.length < count * 3 && tries <= count * 90; tries++) {
		const next = sample();
		if (out.every((other) => distance(other, next) >= gap)) {
			out.push(next);
		}
		// Too crowded to keep them all apart: closer, a little at a time.
		if (tries % (count * 30) === 0) {
			gap *= 0.7;
		}
	}
	while (out.length < count) {
		out.push(sample());
	}
	return out;
}

/** A ground rectangle along the world's east and north: its least east, least north, most east and most north. */
export type Rect = readonly [number, number, number, number];

/** A thing as repelling measures it ({@link Repel}): its ground rectangles and heights, what it is, what it keeps off, and its pose for its sides. */
export interface Footing {
	id?:string;
	pose:Pose;
	rects:readonly Rect[];
	/** How low and how high it reaches along the world's up ({@link heightsOf}); none where it reaches every height (the land's roads and rivers). */
	heights?:Heights;
	tags:readonly string[];
	repels?:{ readonly [tag:string]:Repel };
}

/** The ground rectangle of each part of `shapes` at `pose`, or of a one-pace piece of them at each pace along `path`. */
export function rectsOf(axes:Axes, pose:Pose, shapes:readonly Shape[], path?:readonly Vec[]):Rect[] {
	if (path) {
		return path.slice(1).flatMap((to, i) => {
			const steps = Math.max(1, Math.ceil(distance(path[i], to)));
			return range(steps + 1).map((k) => rectsOf(axes, { point: path[i].map((v, j) => v + ((to[j] - v) * k) / steps) }, shapes)).flat();
		});
	}
	const ways = groundAxes(axes).flatMap((way) => [way, way.map((v) => -v)]);
	return shapes.map((part) => {
		const [east, west, north, south] = ways.map((way) => dot(pose.point, way) + reachAlong([part], pose, way, axes));
		return [-west, -south, east, north];
	});
}

/** Whether any of `rects` comes within `reach` paces of the straight way from `from` to `to`, looked at each pace along it. */
export function isNearWay(axes:Axes, rects:readonly Rect[], from:Vec, to:Vec, reach:number):boolean {
	const [east, north] = groundAxes(axes);
	const steps = Math.max(1, Math.ceil(distance(from, to)));
	return range(steps + 1).some((k) => {
		const point = from.map((v, j) => v + ((to[j] - v) * k) / steps);
		const [x, y] = [dot(point, east), dot(point, north)];
		return rects.some(([a, b, c, d]) => Math.hypot(Math.max(a - x, x - c, 0), Math.max(b - y, y - d, 0)) <= reach);
	});
}

/** How low and how high a thing reaches along the world's up. */
export type Heights = readonly [low:number, high:number];

/** How low and how high `shapes` at `pose` reach along the world's up, or along `path`; none where the world has no up. */
export function heightsOf(axes:Axes, pose:Pose, shapes:readonly Shape[], path?:readonly Vec[]):Heights | undefined {
	const { up } = axes;
	if (!up) {
		return undefined;
	}
	const levels = (path ?? [pose.point]).map((point) => dot(point, up));
	return [Math.min(...levels) - reachAlong(shapes, pose, up.map((v) => -v), axes), Math.max(...levels) + reachAlong(shapes, pose, up, axes)];
}

/** How far one of two things lies above the other: 0 where their heights meet, or either has none ({@link heightsOf}). */
export function liftOf(a:{ heights?:Heights }, b:{ heights?:Heights }):number {
	return a.heights && b.heights ? Math.max(0, a.heights[0] - b.heights[1], b.heights[0] - a.heights[1]) : 0;
}

/**
 * How far apart two rectangles are, edge to edge; below 0 by as much as they overlap. With `lift` ({@link liftOf}),
 * one lies that far above the other, and they are as far apart as that and their gap on the ground make together.
 */
export function gapOf(a:Rect, b:Rect, lift = 0):number {
	const [x, y] = [Math.max(a[0] - b[2], b[0] - a[2]), Math.max(a[1] - b[3], b[1] - a[3])];
	return x < 0 && y < 0 && lift <= 0 ? Math.max(x, y) : Math.hypot(Math.max(x, 0), Math.max(y, 0), lift);
}

/** Room for rounding: things touching at exactly their paces keep them. */
export const TOUCH = 1e-6;

/**
 * Which repels hold between a thing being placed and another: `None`, all of them; `On` (it is on or under the other),
 * only repels by sides; `Beside` (it is against or by the other), repels by sides, and the two may touch but not
 * overlap; `Forced`, only that the two do not overlap.
 */
enum Anchoring { None, On, Beside, Forced }

/** The first tag of `to` that `from` repels and their rectangles break ({@link Repel}), with that repel, under `anchoring`. Undefined if all are kept. */
function brokenRepel(world:HostWorld<unknown>, from:Footing, to:Footing, anchoring:Anchoring):[tag:string, repel:Repel] | undefined {
	const [east, north] = groundAxes(axesOf(world)!);
	for (const tag of to.tags) {
		const repel = from.repels?.[tag];
		if (repel === undefined || (anchoring === Anchoring.On && typeof repel === 'number')) {
			continue;
		}
		// A sided repel is its rectangles grown out from those sides, which nothing may overlap.
		const grow = typeof repel === 'number' || anchoring === Anchoring.Forced ? [] : repel.sides.map((side) => (stepToward(world, side, undefined, from.pose) ?? []).map((v) => v * repel.paces));
		const [ge, gn] = [east, north].map((axis) => grow.map((way) => dot(way, axis)));
		const rects = from.rects.map(([a, b, c, d]):Rect => [a + Math.min(0, ...ge), b + Math.min(0, ...gn), c + Math.max(0, ...ge), d + Math.max(0, ...gn)]);
		const paces = typeof repel === 'number' && anchoring === Anchoring.None ? repel : 0;
		const lift = liftOf(from, to);
		if (rects.some((a) => to.rects.some((b) => gapOf(a, b, lift) < paces - TOUCH))) {
			return [tag, repel];
		}
	}
	return undefined;
}

/**
 * The first of `others` that `placing` breaks a repel with ({@link Repel}), its own repels checked first: whose repel,
 * the tag and the repel. What it is put on or under (`on`) is held to repels by sides only. What it is put against or
 * by (`beside`) it may touch but not overlap. With `isForced` only overlap counts, and not with what it is on or under.
 */
export function brokenBy(world:HostWorld<unknown>, placing:Footing, others:readonly Footing[], { on = new Set(), beside = new Set(), isForced = false }:{ on?:ReadonlySet<string | undefined>; beside?:ReadonlySet<string | undefined>; isForced?:boolean } = {}):{ other:Footing; from:Footing; tag:string; repel:Repel } | undefined {
	for (const other of others) {
		const isOn = on.has(other.id);
		if (isForced && isOn) {
			continue;
		}
		const anchoring = isForced ? Anchoring.Forced : isOn ? Anchoring.On : beside.has(other.id) ? Anchoring.Beside : Anchoring.None;
		for (const [from, to] of [[placing, other], [other, placing]] as const) {
			const [tag, repel] = brokenRepel(world, from, to, anchoring) ?? [];
			if (repel !== undefined) {
				return { other, from, tag: tag!, repel };
			}
		}
	}
	return undefined;
}

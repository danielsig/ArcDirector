import type { NamingText } from '../character/text-with-ids.js';
import { checkAxes, fromLattice, groundAxes, rightOf, toLocal, type Axes } from './axes.js';
import { acrossOf, stepToward, wayToward } from './formation.js';
import { isTurned, readSvgShape, type SvgShape } from './svg-shape.js';
import { axesOf, poseOf } from './lookup.js';
import { add, distance, dot, sub, unit } from './vec.js';
import { Medium, type HostWorld, type Pose, type Shape, type Vec } from './world-types.js';
import { Side, type AskedPlace, type Repel, type SpotArea } from './worldbuilding-types.js';
import { maxBy, range, sum, sumBy } from '../utils/collections.js';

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
	/** Put `by` a thing that runs through points along its line (`along=`): a count stands along the side said, else along both. */
	isAlong?:boolean;
	/** The thing being moved, when this asks where it goes: from= itself is where it stands, not its line. */
	moving?:string;
	/** What it runs through, worked out already ({@link pathOf}): it stands at the middle of it all. */
	path?:readonly Vec[];
	/** The line `through` names or `svg` draws for a count to stand along: the group lands at the middle of it all. */
	line?:readonly AskedPlace[];
	/** The exact point it stands at (the middle of a box drawn on the map). Nothing else in the ask moves it. */
	at?:Vec;
	/** Which way it faces where nothing else says: a box drawn on the map turned ({@link DrawnBox.facing}). */
	facing?:Vec;
	/** The outline of an area drawn on the map for it, closed, on the ground: what a kind of ground is laid over. */
	area?:readonly Vec[];
}

/** Where the library puts what a step asks for, before its formation: the point, the way it slides to touch, and where a scatter may fall. */
export interface BaseSpot {
	point:Vec;
	slide?:Vec;
	/** The top of what it is on, the inside of what it is in. */
	area?:SpotArea;
	/** The line of the thing it is put by or against, moved out to that side, or to each side: what a count stands along, split between them. */
	lines?:Vec[][];
	/** Whether it stands on the ground under `point`, found by a cast down ({@link groundAt}); not what is on or in a thing, nor what is put above or below one. */
	isGrounded:boolean;
}

/** What is asked of the world besides poses: each thing's shapes, and the crowd's spacing. */
export interface ShapeSource {
	shapesOf(id:string):readonly Shape[];
	/** The points a wall or other line was made through, in order; undefined for anything else. Its sides are its line's, not the box's round it. */
	pathOf?(id:string):readonly Vec[] | undefined;
	/** How far a wall or other line reaches each side of its line, in paces; undefined: {@link RUN_HALF_WIDTH}. */
	halfWidthOf?(id:string):number | undefined;
	spacing:number;
}

/** Half the width of a thing that runs through points whose width is not said: how far it reaches each side of its line, in paces. */
export const RUN_HALF_WIDTH = 0.5;

/** A stretch of a line faces a way when it runs nearly square to it: the cosine between the two must be under this. */
const ACROSS = 0.5;

/**
 * The stretch of line `path` that runs across `way`, the one farthest that way (looking west, the arm of a wall that
 * runs north to south); none where no stretch runs across it.
 */
function stretchFacing(path:readonly Vec[], way:Vec):readonly [Vec, Vec] | undefined {
	const across = path.slice(1).map((to, i) => [path[i]!, to] as const).filter(([from, to]) => {
		const along = unit(sub(to, from));
		return along !== undefined && Math.abs(dot(along, way)) < ACROSS;
	});
	return maxBy(across, ([from, to]) => dot(from, way) + dot(to, way));
}

/** The point where line `path` faces `way`: the middle of its stretch that faces it ({@link stretchFacing}), else the line's end that way. */
function faceOf(path:readonly Vec[], way:Vec):Vec {
	const stretch = stretchFacing(path, way);
	return stretch ? stretch[0].map((v, i) => (v + stretch[1][i]!) / 2) : maxBy([...path], (point) => dot(point, way))!;
}

/**
 * The line `paces` out from line `path` to the side `out` faces: an open line all along, on the side of it that faces
 * `out` the most; a closed one (a ring of wall) only along its stretch that faces `out`, where one does.
 */
function lineBeside(path:readonly Vec[], out:Vec, paces:number, axes:Axes):Vec[] {
	const stretch = distance(path[0]!, path.at(-1)!) < 1 ? stretchFacing(path, out) : undefined;
	const line = stretch ?? path;
	const lefts = leftsOf(line, out, axes);
	return shifted(line, lefts, sum(lefts.map((left, i) => dot(left, out) * distance(line[i]!, line[i + 1]!))) < 0 ? -paces : paces);
}

/** The lines `paces` out from line `path` on both its sides, all along it: its left first. */
function linesBothSides(path:readonly Vec[], paces:number, axes:Axes):Vec[][] {
	const lefts = leftsOf(path, groundAxes(axes)[0], axes);
	return [shifted(path, lefts, paces), shifted(path, lefts, -paces)];
}

/** The way to the left of each stretch of line `path`, on the ground (`stuck` where a stretch has no length). */
function leftsOf(path:readonly Vec[], stuck:Vec, axes:Axes):Vec[] {
	return path.slice(1).map((to, i) => acrossOf(sub(to, path[i]!), groundAxes(axes)) ?? stuck);
}

/** Line `path` moved `paces` to the left of each stretch (`lefts`), to the right where less than 0. */
function shifted(path:readonly Vec[], lefts:readonly Vec[], paces:number):Vec[] {
	return path.map((point, k) => {
		const near = [lefts[k - 1], lefts[k]].filter((left) => left !== undefined);
		// Where two stretches meet, out along the way between them, far enough to be `paces` from each.
		const way = unit(add(near[0]!, near.at(-1)!)) ?? near[0]!;
		return add(point, way, paces / Math.max(dot(way, near[0]!), 0.5));
	});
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
	const path = ask.path ?? ask.line?.map((place) => place.point);
	if (ask.at) {
		return { point: [...ask.at], isGrounded: true };
	}
	if (path) {
		return { point: middleOf(path), isGrounded: true };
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
			const reaches = source.halfWidthOf?.(anchor) ?? RUN_HALF_WIDTH;
			const half = inward ? reaches * sumBy(groundAxes(axes), (axis) => Math.abs(dot(out, axis))) : reaches;
			const paces = reaches + gap + mine(back(out));
			return { point: add(from, out, half + gap + mine(back(out))), slide: back(out), isGrounded, lines: ask.isAlong && !side ? linesBothSides(line, paces, axes) : [lineBeside(line, out, paces, axes)] };
		}
		if (ask.isAlong) {
			return (name) => `${name(anchor)} runs along no line: along= is for a road, a wall or another line; by=${name(anchor)} puts them beside it`;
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

/** The middle of the box round `points`. */
export function middleOf(points:readonly Vec[]):Vec {
	return points[0]!.map((v, i) => (Math.min(...points.map((p) => p[i]!)) + Math.max(...points.map((p) => p[i]!))) / 2);
}

/** The points `through` names, in order, or why they cannot be told. */
export function pathOf(world:HostWorld<unknown>, through:readonly string[]):Vec[] | NamingText {
	const poses = through.map((id) => poseOf(world, id));
	const lost = through.find((id, i) => !poses[i]);
	return lost !== undefined ? (name) => `there is no ${name(lost)}` : poses.length < 2 ? 'through takes two points or more' : poses.map((pose) => pose!.point);
}

/**
 * A box drawn on the map: its middle on the ground, its `width` from west to east and its `depth` from north to south, in
 * paces. Drawn turned, its own sides are measured, each by the way it runs nearer.
 */
export interface DrawnBox {
	point:Vec;
	width:number;
	depth:number;
	/** Which way what stands in it faces, where it is drawn turned: the way its height runs, out of what was its south side. */
	facing?:Vec;
}

/**
 * The box that an SVG `<rect>` draws, turned as it is drawn, or the box round what any other shape draws, on the ground
 * in paces (`x` east, `y` south, as an SVG map shows the land). Gives why when `svg` draws no box.
 */
export function svgBoxOf(world:HostWorld<unknown>, svg:string):DrawnBox | NamingText {
	const axes = axesOf(world);
	if (!axes) {
		return 'this world has no ground to draw svg on';
	}
	const shape = readSvgShape(svg);
	if (typeof shape === 'string') {
		return shape;
	}
	const corners = shape.lines.flat();
	const [xs, ys] = [corners.map(([x]) => x!), corners.map(([, y]) => y!)];
	const [west, east, north, south] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
	const [wide, high] = shape.box?.size ?? [east - west, south - north];
	if (wide === 0 || high === 0) {
		return `the box svg draws has no ${wide === 0 ? 'width' : 'height'}: give a <rect x="" y="" width="" height=""/>`;
	}
	if (shape.box) {
		const { middle, size, ways } = shape.box;
		const [width, depth] = Math.abs(ways[0][0]!) >= Math.abs(ways[1][0]!) ? size : [size[1], size[0]];
		return { point: fromLattice(middle, axes), width, depth, ...isTurned(ways[0]) ? { facing: fromLattice(ways[1], axes) } : {} };
	}
	return { point: fromLattice([(west + east) / 2, (north + south) / 2], axes), width: east - west, depth: south - north };
}

/** Whether `svg` draws a `<rect>`: a box, however thin ({@link SvgShape.box}). */
export function drawsBox(svg:string):boolean {
	const shape = readSvgShape(svg);
	return typeof shape !== 'string' && shape.box !== undefined;
}

/** Whether `svg` draws an area, not a line ({@link SvgShape.isArea}). */
export function drawsArea(svg:string):boolean {
	const shape = readSvgShape(svg);
	return typeof shape !== 'string' && shape.isArea;
}

/**
 * The line an SVG shape draws, on the ground in paces (`x` east, `y` south, as an SVG map shows the land), turned, moved
 * and scaled as its transforms say ({@link readSvgShape}); round the edge, for an area. Gives why when it fails.
 */
export function svgPathOf(world:HostWorld<unknown>, svg:string):Vec[] | NamingText {
	const axes = axesOf(world);
	if (!axes) {
		return 'this world has no ground to draw svg on';
	}
	const shape = readSvgShape(svg);
	if (typeof shape === 'string') {
		return shape;
	}
	return shape.lines.length > 1 ? 'svg draws one line, one M; spawn again for another' : shape.lines[0]!.map((point) => fromLattice(point, axes));
}

/** How far round a point drawn on ground its kind does not fit on the nearest that it does is looked for, in paces. */
const NUDGE_REACH = 4;

/** How many ways round a point that ground is looked for, at each distance. */
const NUDGE_WAYS = 16;

/**
 * `path` with each point where `fits` is false moved onto the nearest ground where it is true, within {@link NUDGE_REACH}
 * paces, straight in, and a pace further in where that fits too: a wall drawn a little out in a lake runs along its shore. A point
 * with no such ground near stays.
 */
export function ontoFitting(path:readonly Vec[], fits:(point:Vec)=>boolean, axes:Axes):Vec[] {
	const [east, north] = groundAxes(checkAxes(axes));
	const toward = (point:Vec, angle:number, paces:number):Vec => add(add(point, east, paces * Math.cos(angle)), north, paces * Math.sin(angle));
	return path.map((point) => {
		if (fits(point)) {
			return point;
		}
		for (let r = 0.5; r <= NUDGE_REACH; r += 0.5) {
			const ways = range(NUDGE_WAYS).map((k) => (2 * Math.PI * k) / NUDGE_WAYS).filter((angle) => fits(toward(point, angle, r)));
			if (ways.length === 0) {
				continue;
			}
			// Straight in: the middle of every way that fits, else the first.
			const middle = Math.atan2(sumBy(ways, Math.sin), sumBy(ways, Math.cos));
			const angle = fits(toward(point, middle, r)) ? middle : ways[0]!;
			const further = toward(point, angle, r + 1);
			return fits(further) ? further : toward(point, angle, r);
		}
		return point;
	});
}

/** The ground footprint of what is at `pose`, as far as `room` says it reaches each way (less what is put there). */
function areaOf(axes:Axes, pose:Pose, room:(way:Vec)=>number):SpotArea {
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
 * still on, in or under it, as far as its footprint tells (a flat world has nothing more to tell them apart by). `here`:
 * as if `id` stood there.
 */
export function liesWithin(world:HostWorld<unknown>, id:string, ground:string, source:ShapeSource, here = poseOf(world, id)):boolean {
	const axes = axesOf(world);
	const base = poseOf(world, ground);
	if (!axes || !here || !base) {
		return false;
	}
	const off = here.point.map((v, i) => v - base.point[i]);
	const shapes = source.shapesOf(ground);
	const isOver = groundAxes(axes).flatMap((way) => [way, way.map((v) => -v)]).every((way) => dot(off, way) <= reachAlong(shapes, base, way, axes) + TOUCH);
	return isOver && liftOf({ heights: heightsOf(axes, here, source.shapesOf(id)) }, { heights: heightsOf(axes, base, shapes) }) <= TOUCH;
}

/**
 * What each thing of `world` is made of: what the world says (`WorldGeometry.getShapes`), else, where `kindOf` tells what
 * it is, a box by that at the crowd's `spacing` ({@link defaultShapes}); else nothing.
 */
export function shapeSourceOf(world:HostWorld<unknown>, spacing = 1, kindOf?:(id:string)=>'character' | 'item' | 'thing'):ShapeSource {
	return { spacing, shapesOf: (id) => {
		const entity = world.find(id);
		const own = entity === undefined ? undefined : world.geometry?.getShapes?.(entity);
		const axes = axesOf(world);
		return own?.length || !kindOf || !axes ? own ?? [] : defaultShapes(axes, spacing, kindOf(id));
	} };
}

/**
 * Whether `id` is in `place`: held by it (`WorldTransfers.getHolder`), else standing within what it is made of
 * ({@link liesWithin}), `here` if said. Nothing is within a place the world gives no shape.
 */
export function isInside(world:HostWorld<unknown>, id:string, place:string, here = poseOf(world, id)):boolean {
	const source = shapeSourceOf(world);
	return world.transfers?.getHolder?.(id) === place || (source.shapesOf(place).length > 0 && liesWithin(world, id, place, source, here));
}

/** A ground rectangle along the world's east and north: its least east, least north, most east and most north. */
export type Rect = readonly [number, number, number, number];

/** A thing as repelling measures it ({@link Repel}): its ground rectangles and heights, what it is, what it keeps off, and its pose for its sides. */
export interface Footing {
	id?:string;
	pose:Pose;
	rects:readonly Rect[];
	/** How low and how high it reaches along the world's up ({@link heightsOf}); none where it reaches every height (the land's lines). */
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

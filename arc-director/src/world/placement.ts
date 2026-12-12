import type { NamingText } from '../character/text-with-ids.js';
import { seeded } from '../random.js';
import { checkAxes, fromLattice, groundAxes, rightOf, toLocal, type Axes } from './axes.js';
import { stepToward, wayToward } from './formation.js';
import { svgPathLines } from './svg-path.js';
import { axesOf, poseOf } from './lookup.js';
import { add, distance, dot, unit } from './vec.js';
import { Medium, type HostWorld, type Pose, type Shape, type Vec } from './world-types.js';
import type { Repel } from './worldbuilding-types.js';
import { range } from '../utils/collections.js';

/**
 * What a step asks of where one thing goes, by IDs and words as written ({@link Placement} holds the same as entities):
 * `against` a thing, a side, or both.
 */
export interface SpotAsk {
	from?:string;
	toward?:readonly string[];
	distance?:number;
	in?:string;
	by?:string;
	under?:string;
	on?:string;
	against?:{ thing?:string; side?:string };
	/** Placed `from` a thing by its near edge, not its middle: `distance` runs to where it begins (an area dug out). */
	isByEdge?:boolean;
	/** What it runs through, worked out already ({@link pathOf}): it stands at the middle of it all. */
	path?:readonly Vec[];
}

/** Where the library puts what a step asks for, before its formation: the point, the way it slides to touch, and where a scatter may fall. */
export interface BaseSpot {
	point:Vec;
	slide?:Vec;
	/** Two ways along the ground and how far each reaches either side of `point`: the top of what it is on, the inside of what it is in. */
	area?:{ ways:[Vec, Vec]; from:[number, number]; to:[number, number] };
	/** Whether it stands on the ground under `point`, found by a cast down ({@link groundAt}); not what is on or in a thing. */
	isGrounded:boolean;
}

/** What is asked of the world besides poses: each thing's shapes, and the crowd's spacing. */
export interface ShapeSource {
	shapesOf(id:string):readonly Shape[];
	spacing:number;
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
 * one (at its foot), `against` a thing or a side of it (touching it), or a side alone of what it is `in` (touching it from
 * inside) or `from` (from outside), `by` a thing (a pace off it, or `distance`), `from` a thing `toward` sides and things
 * `distance` paces, or `in` a place or thing (at its middle). A side is the compass, the game's own, or the thing's own
 * front, back, left and right; beside or against a thing with no side said, on its east.
 */
export function baseSpot(world:HostWorld<unknown>, ask:SpotAsk, own:readonly Shape[], ownFacing:Pick<Pose, 'facing' | 'up'>, source:ShapeSource):BaseSpot | NamingText {
	const axes = axesOf(world);
	const { path } = ask;
	if (path) {
		return { point: path[0].map((v, i) => (Math.min(...path.map((p) => p[i])) + Math.max(...path.map((p) => p[i]))) / 2), isGrounded: true };
	}
	const anchor = ask.on ?? ask.under ?? ask.against?.thing ?? ask.by ?? ask.from ?? ask.in;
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
	if (ask.on !== undefined || ask.under !== undefined) {
		const isOn = ask.on !== undefined;
		const point = !up ? base.point : isOn ? add(base.point, up, reach(anchor, base, up) + mine(back(up))) : add(base.point, up, mine(back(up)) - reach(anchor, base, back(up)));
		return { point, slide: up && (isOn ? back(up) : up), isGrounded: false, ...isOn ? { area: areaOf(axes, base, (way) => reach(anchor, base, way) - mine(way)) } : {} };
	}
	// The way out from the thing it is by or against, or from: a side of it, or `toward` sides and things from it.
	const words = ask.against?.side !== undefined ? [ask.against.side] : ask.toward ?? [];
	const way = words.length > 0 ? wayToward(world, words, base.point, base) : undefined;
	const lost = words.length > 0 && !way ? words.join(', ') : undefined;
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
	if (ask.against !== undefined && ask.against.thing === undefined && anchor === ask.in) {
		// A side of the place it is in: against it from inside.
		return { point: add(base.point, way!, reach(anchor, base, way!) - mine(way!)), slide: way, isGrounded: true };
	}
	if (ask.against !== undefined || ask.by !== undefined) {
		const out = way ?? east;
		const gap = ask.against !== undefined ? 0 : ask.distance ?? BY_GAP;
		return { point: add(base.point, out, reach(anchor, base, out) + gap + mine(back(out))), slide: back(out), isGrounded: true };
	}
	if (anchor === ask.from) {
		return { point: way ? add(base.point, way, (ask.distance ?? 1) + (ask.isByEdge ? mine(back(way)) : 0)) : base.point, isGrounded: true };
	}
	return { point: base.point, area: areaOf(axes, base, (w) => reach(anchor, base, w) - mine(w)), isGrounded: false };
}

/** The points `through` names, in order, or why they cannot be told. */
export function pathOf(world:HostWorld<unknown>, through:readonly string[]):Vec[] | NamingText {
	const poses = through.map((id) => poseOf(world, id));
	const lost = through.find((id, i) => !poses[i]);
	return lost !== undefined ? (name) => `there is no ${name(lost)}` : poses.length < 2 ? 'through takes two points or more' : poses.map((pose) => pose!.point);
}

/**
 * The line an SVG path draws, on the ground in paces (`x` east, `y` south, as an SVG map shows the land), or why it
 * cannot be told. `svg` is path data, or an element that holds it in its `d`.
 */
export function svgPathOf(world:HostWorld<unknown>, svg:string):Vec[] | NamingText {
	const axes = axesOf(world);
	const lines = svgPathLines(/\sd\s*=\s*(["'])([\s\S]*?)\1/.exec(svg)?.[2] ?? svg);
	if (!axes) {
		return 'this world has no ground to draw svg on';
	}
	if (!lines) {
		return 'svg is not SVG path data';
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
 * Whether where `id` stands lies within what `ground` is made of, along the ground each way: still on, in or under it,
 * as far as its footprint tells (a flat world has nothing more to tell them apart by).
 */
export function liesWithin(world:HostWorld<unknown>, id:string, ground:string, source:ShapeSource):boolean {
	const axes = axesOf(world);
	const [here, base] = [poseOf(world, id), poseOf(world, ground)];
	if (!axes || !here || !base) {
		return false;
	}
	const off = here.point.map((v, i) => v - base.point[i]);
	const shapes = source.shapesOf(ground);
	return groundAxes(axes).flatMap((way) => [way, way.map((v) => -v)]).every((way) => dot(off, way) <= reachAlong(shapes, base, way, axes) + 1e-6);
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
type Rect = readonly [number, number, number, number];

/** A thing as repelling measures it ({@link Repel}): its ground rectangles, what it is, what it keeps off, and its pose for its sides. */
export interface Footing {
	id?:string;
	pose:Pose;
	rects:readonly Rect[];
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

/** How far apart two rectangles are, edge to edge; below 0 by as much as they overlap. */
function gapOf(a:Rect, b:Rect):number {
	const [x, y] = [Math.max(a[0] - b[2], b[0] - a[2]), Math.max(a[1] - b[3], b[1] - a[3])];
	return x < 0 && y < 0 ? Math.max(x, y) : Math.hypot(Math.max(x, 0), Math.max(y, 0));
}

/** Room for rounding: things touching at exactly their paces keep them. */
const TOUCH = 1e-6;

/** The tag of `to` that `from` repels and their rectangles break ({@link Repel}), with that repel; none where all are kept. `isSided`: only a repel by sides counts. */
function brokenRepel(world:HostWorld<unknown>, from:Footing, to:Footing, isSided:boolean):[tag:string, repel:Repel] | undefined {
	const [east, north] = groundAxes(axesOf(world)!);
	for (const tag of to.tags) {
		const repel = from.repels?.[tag];
		if (repel === undefined || (isSided && typeof repel === 'number')) {
			continue;
		}
		// A sided repel is its rectangles grown out from those sides, which nothing may overlap.
		const grow = typeof repel === 'number' ? [] : repel.sides.map((side) => (stepToward(world, side, undefined, from.pose) ?? []).map((v) => v * repel.paces));
		const [ge, gn] = [east, north].map((axis) => grow.map((way) => dot(way, axis)));
		const rects = from.rects.map(([a, b, c, d]):Rect => [a + Math.min(0, ...ge), b + Math.min(0, ...gn), c + Math.max(0, ...ge), d + Math.max(0, ...gn)]);
		const paces = typeof repel === 'number' ? repel : 0;
		if (rects.some((a) => to.rects.some((b) => gapOf(a, b) < paces - TOUCH))) {
			return [tag, repel];
		}
	}
	return undefined;
}

/** The first of `others` `placing` breaks a repel with ({@link Repel}), its own first: whose, the tag and the repel; with `anchors` (what it is put against, on or under), by sides alone. */
export function brokenBy(world:HostWorld<unknown>, placing:Footing, others:readonly Footing[], anchors:ReadonlySet<string | undefined> = new Set()):{ other:Footing; from:Footing; tag:string; repel:Repel } | undefined {
	for (const other of others) {
		for (const [from, to] of [[placing, other], [other, placing]] as const) {
			const [tag, repel] = brokenRepel(world, from, to, anchors.has(other.id)) ?? [];
			if (repel !== undefined) {
				return { other, from, tag: tag!, repel };
			}
		}
	}
	return undefined;
}

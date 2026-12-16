import type { NamingText } from '../character/text-with-ids.js';
import { groundAxes, rightOf, type Axes } from './axes.js';
import { axesOf, poseOf } from './lookup.js';
import { add, distance, dot, perpendiculars, sub, unit } from './vec.js';
import { type HostWorld, type Pose, type Vec } from './world-types.js';
import { Formation, Side, Turn, type AskedPlace, type CountFormation, type Facing, type FormationAsk, type WayFormation } from './worldbuilding-types.js';
import { seeded } from '../random.js';
import { range, sum } from '../utils/collections.js';

/** How far apart a formation stands, in paces, when nothing says. */
export const FORMATION_PACES = 2;

/** The two axes of the ground, east then north. */
export type Plane = [Vec, Vec];

/** `a` east and `b` north of a point, as a way in the world's axes. */
function ground([east, north]:Plane, a:number, b:number):Vec {
	return add(east.map((v) => v * a), north, b);
}

/** The line across `way`, at right angles to it on the ground; none when `way` has no length. */
export function acrossOf(way:Vec, plane:Plane):Vec | undefined {
	return unit(ground(plane, -dot(way, plane[1]), dot(way, plane[0])));
}

/** Where each of `count` stands from the middle of a row along `across`, `paces` apart. */
export function lineSlots(count:number, paces:number, across:Vec):Vec[] {
	const mid = (count - 1) / 2;
	return [...Array(count).keys()].map((i) => across.map((v) => v * (i - mid) * paces));
}

/** The radius at which `count` round a ring stand `paces` apart, at least `paces` from the middle. */
export function spreadRadius(count:number, paces:number):number {
	return Math.max(paces, (paces * count) / (2 * Math.PI));
}

/** Where each of `count` stands round a ring of `radius`, the first east of the middle. */
export function ringSlots(count:number, radius:number, plane:Plane):Vec[] {
	return [...Array(count).keys()].map((i) => ground(plane, Math.cos((i / count) * Math.PI * 2) * radius, Math.sin((i / count) * Math.PI * 2) * radius));
}

/** Where each of `count` stands from the middle of `ranks` rows, `paces` apart, the first rank ahead in the way `ahead` faces. */
export function blockSlots(count:number, paces:number, ranks:number, ahead:Vec, across:Vec):Vec[] {
	const columns = Math.ceil(count / ranks);
	const deep = Math.ceil(count / columns);
	return [...Array(count).keys()].map((i) => add(across.map((v) => v * ((i % columns) - (columns - 1) / 2) * paces), ahead, ((deep - 1) / 2 - Math.floor(i / columns)) * paces));
}

/**
 * The unit way from `from` to `word`: a thing, by where the world has it (only given `from`: without it, `word` is read as
 * a side alone), or a side of the world's axes, compound words too (`southwest`, `northnorthwest`), `above` and `below`
 * where the axes have up, and the game's own ({@link Axes.sides}). `of`: the thing whose own `front`, `back`, `left` and
 * `right` these are, by how it faces (north at rest). None for a word that is neither, or a compound that cancels itself.
 */
export function stepToward(world:HostWorld<unknown>, word:string, from?:Vec, of?:Pose):Vec | undefined {
	const axes = axesOf(world);
	const point = from && poseOf(world, word)?.point;
	if (point || !axes) {
		return point && from && unit(sub(point, from));
	}
	const back = (way:Vec):Vec => way.map((v) => -v);
	if (of && ([Side.Front, Side.Back, Side.Left, Side.Right] as string[]).includes(word)) {
		const ahead = unit(of.facing ?? axes.forward) ?? axes.forward;
		const right = rightOf(ahead, axes, of.up);
		const way = { [Side.Front]: ahead, [Side.Back]: back(ahead), [Side.Right]: right, [Side.Left]: right && back(right) }[word];
		return way && unit(way);
	}
	const [east, north] = groundAxes(axes);
	const ways:{ [name:string]:Vec } = { [Side.North]: north, [Side.South]: back(north), [Side.East]: east, [Side.West]: back(east), ...axes.up ? { [Side.Above]: axes.up, [Side.Below]: back(axes.up) } : {}, ...axes.sides };
	if (axes.sides?.[word]) {
		return unit(axes.sides[word]);
	}
	const parts = word.match(new RegExp(Object.keys(ways).join('|'), 'g'));
	return parts?.join('') === word ? unit(parts.reduce((sum, part) => add(sum, ways[part]), ways[parts[0]].map(() => 0))) : undefined;
}

/**
 * The unit way from `from` toward every side and thing in `toward` ({@link stepToward}), their ways averaged. None when a
 * word is neither, or they cancel. `of`: the thing whose own front, back, left and right are meant.
 */
export function wayToward(world:HostWorld<unknown>, toward:readonly string[], from?:Vec, of?:Pose):Vec | undefined {
	let sum:Vec | undefined;
	for (const word of toward) {
		const step = stepToward(world, word, from, of);
		if (!step) {
			return undefined;
		}
		sum = sum ? add(sum, step) : step;
	}
	return sum && unit(sum);
}

/** What a `facing` list says, read ({@link readFacing}): the sides and things to face (`inward` and `outward` too), and the turn from there. */
export interface FaceSpec {
	words:readonly string[];
	turn?:Turn;
}

/** How far each turn word turns toward the left, in radians; the right ones turn the other way. */
const TURNED:{ [turn in Turn]?:number } = { [Turn.Left]: Math.PI / 2, [Turn.Right]: -Math.PI / 2, [Turn.BitLeft]: Math.PI / 4, [Turn.BitRight]: -Math.PI / 4 };

/**
 * `facing` (sides and things, then at most one turn word) or `backTo` (a thing, its back to it: it says the more, so it
 * stands where both are given) as a {@link FaceSpec}; none when neither is given. Else why it cannot be read: a name that
 * is no side or thing, two turn words or one not last, a turn with nothing to turn from (a lone `away`), `inward` or
 * `outward` outside a formation (`isFormation`).
 */
export function readFacing(world:HostWorld<unknown>, facing:readonly string[] | undefined, backTo:string | undefined, isFormation:boolean):FaceSpec | NamingText | undefined {
	const words = backTo === undefined ? facing : [backTo, Turn.Away];
	const turns = words?.filter((word) => (Object.values(Turn) as string[]).includes(word)) ?? [];
	if (!words?.length) {
		return undefined;
	}
	if (turns.length > 1) {
		return `facing takes one turn word at most, not ${turns.join(' and ')}`;
	}
	const turn = turns[0] as Turn | undefined;
	if (turn && words.at(-1) !== turn) {
		return `the turn word ${turn} goes last in facing`;
	}
	const around = turn === Turn.Inward || turn === Turn.Outward;
	if (around && !isFormation) {
		return `${turn} needs a formation: count of 2 or more`;
	}
	const ways = words.filter((word) => word !== turn);
	const lost = ways.find((word) => !poseOf(world, word) && !stepToward(world, word));
	if (lost !== undefined) {
		return (name) => `no side or thing ${name(lost)} to face`;
	}
	if (turn && !around && ways.length === 0) {
		return turn === Turn.Away ? 'away from what? use back_to=thing, or name it first: facing=[thing, away]' : `${turn} from what? name a side or thing first: facing=[north, ${turn}]`;
	}
	return around ? { words } : { words: ways, turn };
}

/**
 * Which way one stands at `point` ({@link Facing}) for `face`: the sides and things, their ways from `point` averaged, then
 * turned. `offset`: where it stands from the middle of its formation, for `inward` and `outward`. `from`: where it was
 * placed from, to tell the up of one facing straight up or down. None when no way can be told: the thing it faces is where
 * it stands, the ways cancel, or its world has no ground or sides to turn by.
 */
export function faceAt(world:HostWorld<unknown>, face:FaceSpec, point:Vec | undefined, from:Vec | undefined, offset?:Vec):Facing | undefined {
	const axes = axesOf(world);
	const ways = face.words.map((word) => (word === Turn.Inward || word === Turn.Outward ? unit(offset ?? [])?.map((v) => (word === Turn.Inward ? -v : v)) : stepToward(world, word, point))).filter((way) => !!way);
	const base = ways.length > 0 && axes ? unit(ways.reduce((sum, way) => add(sum, way))) : undefined;
	const forward = base && turned(base, face.turn, axes!, upFor(base, axes!, point, from));
	return forward && { forward, up: upFor(forward, axes!, point, from) };
}

/** `way` turned by `turn`, about `up`; none where its right hand cannot be told (1D). */
function turned(way:Vec, turn:Turn | undefined, axes:Axes, up:Vec | undefined):Vec | undefined {
	const angle = turn && TURNED[turn];
	if (turn === Turn.Away) {
		return way.map((v) => -v);
	}
	const left = angle === undefined ? undefined : rightOf(way, axes, up)?.map((v) => -v);
	return angle === undefined ? way : left && unit(add(way.map((v) => v * Math.cos(angle)), left, Math.sin(angle)));
}

/**
 * The up of one facing `forward`: the world's, or for one facing straight up or down, the way it was placed from (taken
 * at right angles to `forward`), else any one at right angles. None in a world with no up.
 */
function upFor(forward:Vec, axes:Axes, point:Vec | undefined, from:Vec | undefined):Vec | undefined {
	const { up } = axes;
	if (!up || Math.abs(dot(forward, up)) < 1 - 1e-6) {
		return up;
	}
	const away = point && from && unit(sub(point, from));
	return (away && unit(sub(away, forward.map((v) => v * dot(away, forward))))) ?? perpendiculars(forward)[0];
}

/** Where `paces` along the line through `points` lies, and the way its stretch there runs; past its end, at its end. */
function pointAlong(points:readonly Vec[], paces:number):{ point:Vec; way:Vec } {
	let left = paces;
	for (const [i, to] of points.slice(1).entries()) {
		const leg = distance(points[i]!, to);
		if (left <= leg || i === points.length - 2) {
			return { point: add(points[i]!, sub(to, points[i]!), leg > 0 ? Math.min(left, leg) / leg : 0), way: sub(to, points[i]!) };
		}
		left -= leg;
	}
	return { point: points[0]!, way: points[0]!.map(() => 0) };
}

/** How long the line through `points` is, in paces. */
function lengthOf(points:readonly Vec[]):number {
	return sum(points.slice(1).map((to, i) => distance(points[i]!, to)));
}

/**
 * Where each of `count` stands along the line through `points`: with `paces`, that far apart from its start, as many
 * as it holds; else evenly from end to end (round a closed line, no end twice), one alone at its middle. Never closer
 * than `least`.
 */
export function alongPath(points:readonly Vec[], count:number, paces:number | undefined, least:number):Vec[] {
	const length = lengthOf(points);
	const isClosed = points.length > 2 && distance(points[0]!, points.at(-1)!) < 1e-6;
	const even = count < 2 ? 0 : length / (isClosed ? count : count - 1);
	const gap = Math.max(paces ?? even, least);
	const first = count < 2 && paces === undefined ? length / 2 : 0;
	return range(count).map((i) => first + i * gap).filter((far) => far <= length + 1e-6).map((far) => pointAlong(points, far).point);
}

/** Of a line asked for, its points. */
const pointsOf = (line:readonly AskedPlace[]):Vec[] => line.map((place) => place.point);

/** How far apart a row, a ring or ranks stand: `paces`, else {@link FORMATION_PACES}, never closer than `apart`. */
const gapOf = ({ paces, apart }:FormationAsk):number => Math.max(paces ?? FORMATION_PACES, apart);

/** The way across the one the group faces, on the ground: east where it faces none. */
const acrossAhead = ({ ahead, plane }:FormationAsk):Vec => (ahead && acrossOf(ahead, plane)) ?? plane[0];

/**
 * Scattered at random, `paces` apart where there is room (three times as far as one reaches across, a pace at least,
 * when unsaid): within `spread` paces either side of the line asked for, else over the area (the top of what they are
 * on, the inside of what they are in), else round the spot, wide enough for them all. Past `count`, spares to draw from
 * when the game turns one down.
 */
const scatter:CountFormation = {
	type: 'count',
	help: 'spread out at random over the in/on/from thing',
	args: { spread: { kind: 'number?', min: 0 } },
	meanings: { spread: 'paces either side of the line a scatter along one falls within' },
	place: ({ at, line, area, count, paces, apart, size, plane, args, seed }) => {
		// Said with no line, spread would be left unread.
		if (args.spread !== undefined && !line) {
			return 'spread= is how far either side of a line they fall: name the line with along=, through= or svg=';
		}
		const rand = seeded(seed);
		const [east, north] = plane;
		const spacing = Math.max(paces ?? Math.max(1, 3 * size), apart);
		const points = line && pointsOf(line);
		const spread = typeof args.spread === 'number' && args.spread > 0 ? args.spread : spacing;
		const radius = spacing * Math.max(1, Math.sqrt(count));
		const sample = ():Vec => {
			if (points) {
				const { point, way } = pointAlong(points, rand() * lengthOf(points));
				return add(point, acrossOf(way, plane) ?? east, (2 * rand() - 1) * spread);
			}
			if (area) {
				const along = (i:number):number => area.from[i] + rand() * (area.to[i] - area.from[i]);
				return add(add(at, area.ways[0], along(0)), area.ways[1], along(1));
			}
			const [angle, r] = [rand() * Math.PI * 2, radius * Math.sqrt(rand())];
			return add(add(at, east, Math.cos(angle) * r), north, Math.sin(angle) * r);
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
		return out.map((point) => ({ point }));
	},
};

/** Straight through the points of the line asked for. */
export const STRAIGHT:WayFormation = { type: 'way', run: ({ line }) => (line && line.length > 1 ? pointsOf(line) : 'through takes two points or more') };

/**
 * The library's formations ({@link Worldbuilding.getFormations}): `line` (along the line asked for, else a row across
 * the way faced), `circle`, `block` (in `ranks`), `scatter`, and `straight`, through the line's points. `walkway`
 * is the world-building feature's and `downhill` its land plan's, which hold what they need.
 */
export const FORMATIONS:{ readonly [name:string]:CountFormation | WayFormation } = {
	[Formation.Line]: {
		type: 'count',
		place: (ask) => (ask.line
			? alongPath(pointsOf(ask.line), ask.count, ask.paces, ask.apart)
			: lineSlots(ask.count, gapOf(ask), acrossAhead(ask)).map((offset) => add(ask.at, offset))).map((point) => ({ point })),
	},
	[Formation.Circle]: {
		type: 'count',
		place: (ask) => ringSlots(ask.count, spreadRadius(ask.count, gapOf(ask)), ask.plane).map((offset) => ({ point: add(ask.at, offset) })),
	},
	[Formation.Block]: {
		type: 'count',
		args: { ranks: { kind: 'number?', min: 1, integer: true } },
		meanings: { ranks: 'rows of a block' },
		place: (ask) => {
			const ranks = typeof ask.args.ranks === 'number' ? Math.floor(ask.args.ranks) : Math.ceil(Math.sqrt(ask.count));
			return blockSlots(ask.count, gapOf(ask), ranks, ask.ahead ?? ask.plane[1], acrossAhead(ask)).map((offset) => ({ point: add(ask.at, offset) }));
		},
	},
	[Formation.Scatter]: scatter,
	[Formation.Straight]: STRAIGHT,
};

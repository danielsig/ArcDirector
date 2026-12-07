import type { NamingText } from '../character/text-with-ids.js';
import { groundAxes, rightOf, type Axes } from './axes.js';
import { axesOf, poseOf } from './lookup.js';
import { add, dot, perpendiculars, sub, unit } from './vec.js';
import { type HostWorld, type Pose, type Vec } from './world-types.js';
import { Formation, Side, Turn, type Facing } from './worldbuilding-types.js';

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
	const ways:Record<string, Vec> = { [Side.North]: north, [Side.South]: back(north), [Side.East]: east, [Side.West]: back(east), ...axes.up ? { [Side.Above]: axes.up, [Side.Below]: back(axes.up) } : {}, ...axes.sides };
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
const TURNED:Partial<Record<Turn, number>> = { [Turn.Left]: Math.PI / 2, [Turn.Right]: -Math.PI / 2, [Turn.BitLeft]: Math.PI / 4, [Turn.BitRight]: -Math.PI / 4 };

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

/** What {@link formationOffsets} is told of where the group lands: placed `from` a thing, `distance` paces `toward` sides and things. */
export interface Landing {
	from?:string;
	toward?:readonly string[];
	distance?:number;
}

/**
 * Where each of `count` stands, as paces from where the rest land: a `shape` of them, a ring wide enough to keep them
 * `paces` apart. `facing` is what a row stands across and a block's first rank faces ({@link readFacing}), a thing faced from
 * where the group lands (`landing`: its `from`, then `toward` for `distance`, 1 pace without one); with none, or none that
 * can be told, a row runs east and west. Else why it cannot be: a world with no ground.
 */
export function formationOffsets(world:HostWorld<unknown>, shape:Formation, count:number, paces:number, ranks:number, facing:FaceSpec | undefined, landing:Landing):Vec[] | NamingText {
	const axes = axesOf(world);
	if (!axes) {
		return 'this world has no ground to line them up on (no withWorld geometry)';
	}
	const plane = groundAxes(axes);
	const { from, toward = [], distance = 1 } = landing;
	const here = from === undefined ? undefined : poseOf(world, from)?.point;
	const lands = here && add(here, wayToward(world, toward, here) ?? here.map(() => 0), distance);
	const way = facing && faceAt(world, facing, lands, here)?.forward;
	const across = (way && acrossOf(way, plane)) ?? plane[0];
	return shape === Formation.Line ? lineSlots(count, paces, across)
		: shape === Formation.Block ? blockSlots(count, paces, ranks, way ?? plane[1], across)
			: ringSlots(count, spreadRadius(count, paces), plane);
}

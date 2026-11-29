import { seeded, seedOf } from '../random.js';
import { groundAxes, type Axes } from './axes.js';
import { Ground } from './points.js';
import { add, distance, dot } from './vec.js';
import type { Vec } from './world-types.js';
import { Side } from './worldbuilding-types.js';

/** How far a spot lies off its square of the net, of the paces across one: near enough that each keeps its neighbors by side. */
const JITTER = 0.2;
/** The four ways to a neighbor: a step east, and one north. */
const NEXT:readonly (readonly [Side, number, number])[] = [[Side.North, 0, 1], [Side.East, 1, 0], [Side.South, 0, -1], [Side.West, -1, 0]];

/**
 * A net of named spots over the ground (`Spot12`), landmarks where nothing stands, which never move: one every `pitch` paces,
 * each a little off its square, the ground nearest it its own. All worked out from the names, so none is kept or saved.
 */
export class SpotNet {
	private readonly _pitch:number;
	private readonly _plane:readonly [Vec, Vec];

	constructor(axes:Axes, pitch:number) {
		this._pitch = pitch;
		this._plane = groundAxes(axes);
	}

	/** The spot `point` lies in. */
	public nameAt(point:Vec):string {
		const [i, j] = this._plane.map((way) => Math.round(dot(point, way) / this._pitch));
		const near = [-1, 0, 1].flatMap((di) => [-1, 0, 1].map((dj):[number, number] => [i + di, j + dj]));
		const [east, north] = this._plane;
		const on = add(east.map((v) => v * dot(point, east)), north, dot(point, north));
		const away = (at:readonly [number, number]):number => distance(this.middleOf(at), on);
		return nameOf(near.reduce((best, at) => (away(at) < away(best) ? at : best)));
	}

	/** The spots next to `spot`, each by the side it lies on. */
	public neighborsOf(spot:string):[Side, string][] {
		const [i, j] = coordsOf(spot)!;
		return NEXT.map(([side, di, dj]) => [side, nameOf([i + di, j + dj])]);
	}

	/** Where the spot called `name` lies and the ground it takes; none for any other word. */
	public find(name:string):Ground | undefined {
		const at = coordsOf(name);
		const [east, north] = this._plane;
		return at && new Ground({ point: this.middleOf(at) }, [{ type: 'box', extent: east.map((v, k) => (Math.abs(v) + Math.abs(north[k])) * this._pitch) }]);
	}

	/** Where the spot at `i` east and `j` north of the first lies. */
	private middleOf([i, j]:readonly [number, number]):Vec {
		const rand = seeded(seedOf(nameOf([i, j])));
		const at = (n:number):number => (n + (rand() * 2 - 1) * JITTER) * this._pitch;
		const [east, north] = this._plane;
		return add(east.map((v) => v * at(i)), north, at(j));
	}
}

/** The spot at `i` east and `j` north of the first: each side's whole numbers folded onto the counting ones and the two paired (Szudzik), so near ones have low numbers. */
function nameOf(at:readonly [number, number]):string {
	const [a, b] = at.map((n) => (n >= 0 ? 2 * n : -2 * n - 1));
	return `Spot${(a >= b ? a * a + a + b : b * b + a) + 1}`;
}

/** {@link nameOf} undone; none for a word that is no spot's name. */
function coordsOf(name:string):[number, number] | undefined {
	const n = Number(name.match(/^Spot([1-9]\d*)$/)?.[1] ?? 0) - 1;
	if (n < 0) {
		return undefined;
	}
	const s = Math.floor(Math.sqrt(n));
	const rest = n - s * s;
	const unfold = (v:number):number => (v % 2 ? -(v + 1) / 2 : v / 2);
	return rest < s ? [unfold(rest), unfold(s)] : [unfold(s), unfold(rest - s)];
}

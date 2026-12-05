import { seeded, seedAt } from '../random.js';
import { pairOf, unpair } from '../world/pairing.js';
import { Side } from '../world/worldbuilding-types.js';
import type { Vec } from '../world/world-types.js';
import type { Neighbors } from './land-types.js';

/**
 * A square lattice with one site in each square, at whole paces, drawn from the seed and never moved. A cell is the
 * ground nearer its site than any other (a true Voronoi cell), numbered by {@link pairOf} of its square. Everything is
 * worked out from the seed, so nothing is kept.
 */
export class SiteLattice {
	/** Paces across a square. */
	public readonly pitch:number;
	private readonly _seed:number;
	/** How far a site keeps from its square's sides: a quarter of the pitch, so the site nearest any point is in one of the 3 by 3 squares around it. */
	private readonly _margin:number;

	constructor(pitch:number, seed:number) {
		if (!Number.isInteger(pitch) || pitch < 4) {
			throw new Error(`SiteLattice: pitch must be a whole number of 4 or more, not ${pitch}`);
		}
		this.pitch = pitch;
		this._seed = seed;
		this._margin = Math.ceil(pitch / 4);
	}

	/** The cell `point` lies in, `[x, y]` in whole paces: its nearest site by squared distance, the lower cell on a tie. */
	public cellAt([x, y]:Vec):number {
		const [i, j] = [Math.floor(x / this.pitch), Math.floor(y / this.pitch)];
		let best = -1;
		let bestDistance = Infinity;
		for (let dj = -1; dj <= 1; dj++) {
			for (let di = -1; di <= 1; di++) {
				const [sx, sy] = this.siteIn(i + di, j + dj);
				const away = (sx - x) * (sx - x) + (sy - y) * (sy - y);
				const cell = pairOf(i + di, j + dj);
				if (away < bestDistance || (away === bestDistance && cell < best)) {
					[best, bestDistance] = [cell, away];
				}
			}
		}
		return best;
	}

	/** The `count` cells whose sites are nearest `point` (read to the whole pace), nearest first, the lower cell on a tie. */
	public nearest(point:Vec, count:number):number[] {
		if (count < 1) {
			return [];
		}
		const [x, y] = point.map(Math.floor);
		const [i, j] = [Math.floor(x / this.pitch), Math.floor(y / this.pitch)];
		const found:[number, number][] = [];
		for (let ring = 0; ; ring++) {
			for (let dj = -ring; dj <= ring; dj++) {
				for (let di = -ring; di <= ring; di += Math.abs(dj) === ring ? 1 : 2 * ring) {
					const [sx, sy] = this.siteIn(i + di, j + dj);
					found.push([(sx - x) ** 2 + (sy - y) ** 2, pairOf(i + di, j + dj)]);
				}
			}
			found.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
			// No site of the next ring is nearer than this.
			const reach = ring * this.pitch + this._margin;
			if (found.length >= count && found[count - 1][0] < reach * reach) {
				return found.slice(0, count).map(([, cell]) => cell);
			}
		}
	}

	/** The site of `cell`. */
	public siteOf(cell:number):Vec {
		return this.siteIn(...unpair(cell));
	}

	/** The cells beside `cell`: the squares north, east, south and west of its own. */
	public sidesOf(cell:number):Neighbors {
		const [i, j] = unpair(cell);
		return { [Side.North]: pairOf(i, j - 1), [Side.East]: pairOf(i + 1, j), [Side.South]: pairOf(i, j + 1), [Side.West]: pairOf(i - 1, j) };
	}

	/** The site in square `i`, `j`. */
	private siteIn(i:number, j:number):Vec {
		const rand = seeded(seedAt(this._seed, i, j));
		const span = this.pitch - 2 * this._margin + 1;
		return [i * this.pitch + this._margin + Math.floor(rand() * span), j * this.pitch + this._margin + Math.floor(rand() * span)];
	}
}

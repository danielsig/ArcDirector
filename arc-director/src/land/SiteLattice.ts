import { seeded, seedAt } from '../random.js';
import { pairOf, unpair } from '../world/pairing.js';
import { Side } from '../world/worldbuilding-types.js';
import type { Vec } from '../world/world-types.js';
import type { Neighbors } from './land-types.js';

/** A corner of a cell, and the cell across its side from it to the next corner. */
export interface Corner {
	point:Vec;
	across:number;
}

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

	/**
	 * The corners of `cell` in turn, each with the cell across its side from that corner to the next. A cell's
	 * neighbors are within two squares of its own, since every point's nearest site is within one square of the point's.
	 */
	public cornersOf(cell:number):Corner[] {
		const [i, j] = unpair(cell);
		const [sx, sy] = this.siteIn(i, j);
		const box = 2 * this.pitch;
		let corners:Corner[] = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => ({ point: [sx + x * box, sy + y * box], across: -1 }));
		for (let dj = -2; dj <= 2; dj++) {
			for (let di = -2; di <= 2; di++) {
				if (di === 0 && dj === 0) {
					continue;
				}
				const [ox, oy] = this.siteIn(i + di, j + dj);
				// Above 0 on the far side of the line halfway to the other site.
				const side = ([x, y]:Vec):number => (x - (sx + ox) / 2) * (ox - sx) + (y - (sy + oy) / 2) * (oy - sy);
				const clipped:Corner[] = [];
				corners.forEach((corner, k) => {
					const next = corners[(k + 1) % corners.length];
					const [a, b] = [side(corner.point), side(next.point)];
					const cut = ():Vec => corner.point.map((v, axis) => v + ((next.point[axis] - v) * a) / (a - b));
					if (a <= 0) {
						clipped.push(corner);
					}
					if (a <= 0 && b > 0) {
						clipped.push({ point: cut(), across: pairOf(i + di, j + dj) });
					}
					else if (a > 0 && b <= 0) {
						clipped.push({ point: cut(), across: corner.across });
					}
				});
				corners = clipped;
			}
		}
		return corners;
	}

	/** The site in square `i`, `j`. */
	private siteIn(i:number, j:number):Vec {
		const rand = seeded(seedAt(this._seed, i, j));
		const span = this.pitch - 2 * this._margin + 1;
		return [i * this.pitch + this._margin + Math.floor(rand() * span), j * this.pitch + this._margin + Math.floor(rand() * span)];
	}
}

import { seeded, seedAt } from '../random.js';
import type { Vec } from '../world/world-types.js';

/**
 * How far the land at `[x, y]` (whole paces) is read from: two octaves of value noise in whole paces, one every `pitch`
 * paces and one every half, together at most `warp` paces each way. Reading the plan at `point + warp` bends the
 * straight sides of its cells into natural borders without moving a site.
 */
export function warpAt(seed:number, pitch:number, warp:number, [x, y]:Vec):Vec {
	if (warp === 0) {
		return [0, 0];
	}
	const fine = Math.floor(warp / 3);
	const half = Math.max(1, pitch >> 1);
	return [1, 2].map((axis) => valueNoise(seed + axis, pitch, warp - fine, x, y) + valueNoise(seed + axis + 2, half, fine, x, y));
}

/** Whole numbers from `-amplitude` to `amplitude`, one at each corner of a lattice `spacing` paces across, blended in between and rounded. */
function valueNoise(seed:number, spacing:number, amplitude:number, x:number, y:number):number {
	if (amplitude === 0) {
		return 0;
	}
	const [i, j] = [Math.floor(x / spacing), Math.floor(y / spacing)];
	const [fx, fy] = [x - i * spacing, y - j * spacing];
	const at = (di:number, dj:number):number => Math.floor(seeded(seedAt(seed, i + di, j + dj))() * (2 * amplitude + 1)) - amplitude;
	const sum = at(0, 0) * (spacing - fx) * (spacing - fy) + at(1, 0) * fx * (spacing - fy) + at(0, 1) * (spacing - fx) * fy + at(1, 1) * fx * fy;
	const area = spacing * spacing;
	return Math.floor((2 * sum + area) / (2 * area));
}

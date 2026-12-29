/** SVG path data (`d`) read into lines: what a mind draws a wall, fence or road along, on a map shown as SVG. */

import type { Vec } from './world-types.js';

/** About how far apart the points a curve is read into lie, in the path's units. */
export const CURVE_STEP = 0.5;
/** The most points one curve or arc is read into, so a huge one stays a line of bounded length. */
const MAX_CURVE_STEPS = 10_000;

const COMMAND = /[MmLlHhVvCcSsQqTtAaZz]/;
const TOKENS = /[MmLlHhVvCcSsQqTtAaZz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;
/** How many numbers each command takes, per repeat. */
const ARITY:{ readonly [command:string]:number } = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

/** The previous curve's last control point, for `S` and `T`, which mirror it. */
interface Control {
	point:Vec;
	isCubic:boolean;
}

/**
 * The lines `d` draws, each subpath (each `M`) one line of `[x, y]` points in its own units, straight between them:
 * every command of SVG path data, absolute and relative, its curves and arcs read into points about
 * `CURVE_STEP` apart. Undefined where `d` does not read as path data, or draws no line.
 */
export function svgPathLines(d:string):Vec[][] | undefined {
	const tokens = d.match(TOKENS) ?? [];
	const lines:Vec[][] = [];
	let at:Vec = [0, 0];
	let start:Vec = [0, 0];
	let control:Control | undefined;
	let command:string | undefined;
	let i = 0;
	while (i < tokens.length) {
		if (COMMAND.test(tokens[i])) {
			command = tokens[i++];
		}
		const upper = command?.toUpperCase();
		const arity = upper === undefined ? undefined : ARITY[upper];
		// A close takes no numbers, so one after it does not read.
		if (arity === undefined || (arity > 0 && !hasNumbers(tokens, i, arity)) || (arity === 0 && i < tokens.length && !COMMAND.test(tokens[i]))) {
			return undefined;
		}
		const isRelative = command !== upper;
		const numbers = tokens.slice(i, i + arity).map(Number);
		i += arity;
		const point = (k:number):Vec => (isRelative ? [at[0] + numbers[k], at[1] + numbers[k + 1]] : [numbers[k], numbers[k + 1]]);
		if (upper === 'M') {
			at = point(0);
			start = at;
			lines.push([at]);
			control = undefined;
			// Pairs after a move's first are lines.
			command = isRelative ? 'l' : 'L';
			continue;
		}
		if (lines.length === 0) {
			lines.push([at]);
		}
		const line = lines.at(-1)!;
		let next:Vec;
		let drawn:Vec[];
		let nextControl:Control | undefined;
		switch (upper) {
			case 'Z':
				next = start;
				drawn = [start];
				// A move after a close starts a new line; a line after it goes on from the start.
				lines.push([start]);
				break;
			case 'L':
				next = point(0);
				drawn = [next];
				break;
			case 'H':
				next = [isRelative ? at[0] + numbers[0] : numbers[0], at[1]];
				drawn = [next];
				break;
			case 'V':
				next = [at[0], isRelative ? at[1] + numbers[0] : numbers[0]];
				drawn = [next];
				break;
			case 'C':
			case 'S': {
				const first = upper === 'C' ? point(0) : mirrored(control, at, true);
				const second = point(upper === 'C' ? 2 : 0);
				next = point(upper === 'C' ? 4 : 2);
				drawn = bezier([at, first, second, next]);
				nextControl = { point: second, isCubic: true };
				break;
			}
			case 'Q':
			case 'T': {
				const handle = upper === 'Q' ? point(0) : mirrored(control, at, false);
				next = point(upper === 'Q' ? 2 : 0);
				drawn = bezier([at, handle, next]);
				nextControl = { point: handle, isCubic: false };
				break;
			}
			default: {
				next = point(5);
				drawn = arc(at, numbers[0], numbers[1], numbers[2], numbers[3] !== 0, numbers[4] !== 0, next);
			}
		}
		line.push(...drawn);
		at = next;
		control = nextControl;
	}
	const drawnLines = lines.filter((line) => line.length > 1);
	return drawnLines.length > 0 ? drawnLines : undefined;
}

/** Whether `count` numbers follow at `i`. */
function hasNumbers(tokens:readonly string[], i:number, count:number):boolean {
	return tokens.length >= i + count && tokens.slice(i, i + count).every((token) => !COMMAND.test(token));
}

/** The control point an `S` or `T` mirrors from the curve before it, of its own kind; `at` where there is none. */
function mirrored(control:Control | undefined, at:Vec, isCubic:boolean):Vec {
	return control && control.isCubic === isCubic ? [2 * at[0] - control.point[0], 2 * at[1] - control.point[1]] : at;
}

/** A Bézier curve through its control points, read into points past the first. */
function bezier(points:readonly Vec[]):Vec[] {
	const reach = points.slice(1).reduce((sum, p, k) => sum + Math.hypot(p[0] - points[k][0], p[1] - points[k][1]), 0);
	const steps = Math.min(MAX_CURVE_STEPS, Math.max(1, Math.ceil(reach / CURVE_STEP)));
	return Array.from({ length: steps }, (unused, k) => casteljau(points, (k + 1) / steps));
}

/** The point at `t` along a Bézier curve. */
function casteljau(points:readonly Vec[], t:number):Vec {
	let row = points;
	while (row.length > 1) {
		row = row.slice(1).map((p, k):Vec => [row[k][0] + (p[0] - row[k][0]) * t, row[k][1] + (p[1] - row[k][1]) * t]);
	}
	return row[0];
}

/**
 * An elliptical arc from `from` to `to` (SVG's `A`), read into points past the first: radii grown where they are too
 * small to reach, as SVG grows them, and a straight line where a radius is 0.
 */
function arc(from:Vec, rx:number, ry:number, degrees:number, isLarge:boolean, isClockwise:boolean, to:Vec):Vec[] {
	if (rx === 0 || ry === 0 || (from[0] === to[0] && from[1] === to[1])) {
		return [to];
	}
	const phi = degrees * Math.PI / 180;
	const [cos, sin] = [Math.cos(phi), Math.sin(phi)];
	const [dx, dy] = [(from[0] - to[0]) / 2, (from[1] - to[1]) / 2];
	const [x1, y1] = [cos * dx + sin * dy, -sin * dx + cos * dy];
	let [a, b] = [Math.abs(rx), Math.abs(ry)];
	const grow = x1 * x1 / (a * a) + y1 * y1 / (b * b);
	if (grow > 1) {
		[a, b] = [a * Math.sqrt(grow), b * Math.sqrt(grow)];
	}
	const share = Math.sqrt(Math.max(0, (a * a * b * b - a * a * y1 * y1 - b * b * x1 * x1) / (a * a * y1 * y1 + b * b * x1 * x1)));
	const sign = isLarge === isClockwise ? -1 : 1;
	const [cx1, cy1] = [sign * share * a * y1 / b, -sign * share * b * x1 / a];
	const [cx, cy] = [cos * cx1 - sin * cy1 + (from[0] + to[0]) / 2, sin * cx1 + cos * cy1 + (from[1] + to[1]) / 2];
	const angle = (ux:number, uy:number):number => Math.atan2(uy, ux);
	const begin = angle((x1 - cx1) / a, (y1 - cy1) / b);
	let sweep = angle((-x1 - cx1) / a, (-y1 - cy1) / b) - begin;
	if (isClockwise && sweep < 0) {
		sweep += 2 * Math.PI;
	}
	if (!isClockwise && sweep > 0) {
		sweep -= 2 * Math.PI;
	}
	const steps = Math.min(MAX_CURVE_STEPS, Math.max(1, Math.ceil(Math.abs(sweep) * Math.max(a, b) / CURVE_STEP)));
	return Array.from({ length: steps }, (unused, k):Vec => {
		if (k === steps - 1) {
			return to;
		}
		const t = begin + sweep * (k + 1) / steps;
		const [ex, ey] = [a * Math.cos(t), b * Math.sin(t)];
		return [cos * ex - sin * ey + cx, sin * ex + cos * ey + cy];
	});
}

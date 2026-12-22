/**
 * One SVG shape a mind draws (`<rect>`, `<path>`, …, or bare path data) read into lines, with every `transform` on it and
 * on the `<g>` round it applied: what a gamemaster puts a thing in, along or over, on a map shown as SVG.
 */

import { range } from '../utils/collections.js';
import { CURVE_STEP, svgPathLines } from './svg-path.js';
import type { Vec } from './world-types.js';

/** A drawn `<rect>` this wide or narrower stands for the line down its middle (a wall drawn as a strip). */
const THIN_RECT = 2;

/** The element a shape is drawn with, and its attributes. */
const SHAPE_TAG = /<\s*(rect|line|polyline|polygon|circle|ellipse|path)\b[^>]*>/i;

/** How far from 0 a number may be and still be read as 0: a way that turns no more than this is not turned. */
const EPSILON = 1e-6;

/** An affine transform as SVG's `matrix(a b c d e f)`: `x` becomes `a x + c y + e`, `y` becomes `b x + d y + f`. */
type Affine = readonly [number, number, number, number, number, number];

const IDENTITY:Affine = [1, 0, 0, 1, 0, 0];

/** What a shape draws, in the units of the drawing, every transform applied. */
export interface SvgShape {
	/** Each of its lines, as `[x, y]` points. */
	lines:Vec[][];
	/** Whether it covers an area rather than running along a line: a `<rect>` drawn wider than a strip both ways, a `<polygon>`, a closed path, a `<circle>` or an `<ellipse>`. */
	isArea:boolean;
	/** The box a `<rect>` is: its middle, its own width and height, and the ways those two run (each one pace long). */
	box?:{ middle:Vec; size:[number, number]; ways:[Vec, Vec] };
}

/** What `svg` draws, or why it draws nothing that can be read. */
export function readSvgShape(svg:string):SvgShape | string {
	return shapeOf(svg, SHAPE_TAG.exec(svg));
}

/** Every shape element `svg` draws, in order, each with its `id` where it has one and what it draws, or why it draws nothing that can be read. */
export function readSvgShapes(svg:string):{ id?:string; shape:SvgShape | string }[] {
	return [...svg.matchAll(new RegExp(SHAPE_TAG, 'gi'))].map((element) => {
		const id = attribute(element[0], 'id');
		return { ...id === undefined ? {} : { id }, shape: shapeOf(svg, element) };
	});
}

/** What `element` of `svg` draws, with the transforms of the groups round it; with none, `svg` read as bare path data. */
function shapeOf(svg:string, element:RegExpExecArray | RegExpMatchArray | null):SvgShape | string {
	const tag = element?.[1]?.toLowerCase();
	const own = element?.[0] ?? '';
	const transforms = [...groupsRound(svg, element?.index ?? 0), attribute(own, 'transform') ?? ''].map(readTransform);
	const unread = transforms.find((t) => typeof t === 'string');
	if (unread !== undefined) {
		return unread;
	}
	const affine = (transforms as Affine[]).reduce(compose, IDENTITY);
	const number = (name:string):number => Number(attribute(own, name) ?? 0);
	const drawn = linesOf(tag, own, svg, number);
	const lines = drawn && tag !== 'rect' ? drawn.map(middleOfStrip) : drawn;
	if (!lines || lines.some((line) => line.some((point) => point.some((v) => !Number.isFinite(v))))) {
		return 'svg draws no line: give path data ("M 4 13 L 10 13"), or a <path>, <line>, <polyline>, <polygon>, <rect>, <circle> or <ellipse>';
	}
	const moved = lines.map((line) => line.map((point) => apply(affine, point)));
	if (tag !== 'rect') {
		const isClosed = moved.some((line) => line.length > 3 && isSame(line[0]!, line.at(-1)!));
		return { lines: moved, isArea: tag === 'polygon' || tag === 'circle' || tag === 'ellipse' || (tag !== 'polyline' && tag !== 'line' && isClosed) };
	}
	const [x, y, w, h] = [number('x'), number('y'), number('width'), rectHeight(own)];
	const ways = [linear(affine, [1, 0]), linear(affine, [0, 1])];
	const size:[number, number] = [w * length(ways[0]!), h * length(ways[1]!)];
	return {
		lines: moved,
		isArea: Math.min(w, h) > THIN_RECT,
		box: { middle: apply(affine, [x + w / 2, y + h / 2]), size, ways: ways.map((way) => way.map((v) => v / (length(way) || 1))) as [Vec, Vec] },
	};
}

/** Whether a box whose width runs `way` is drawn turned: its width no longer runs along the drawing's `x`. */
export function isTurned([x, y]:Vec):boolean {
	return Math.abs(x! - 1) > EPSILON || Math.abs(y!) > EPSILON;
}

/** The lines a shape draws in its own units, before any transform. */
function linesOf(tag:string | undefined, own:string, svg:string, number:(name:string)=>number):Vec[][] | undefined {
	switch (tag) {
		case 'rect': {
			const [x, y, w, h] = [number('x'), number('y'), number('width'), rectHeight(own)];
			// A strip is the line down its middle; anything wider, its edge all round. Thin is judged as drawn, before a scale.
			return Math.min(w, h) > THIN_RECT
				? [[[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]]
				: [w >= h ? [[x, y + h / 2], [x + w, y + h / 2]] : [[x + w / 2, y], [x + w / 2, y + h]]];
		}
		case 'line':
			return [[[number('x1'), number('y1')], [number('x2'), number('y2')]]];
		case 'polyline':
		case 'polygon': {
			const values = numbersIn(attribute(own, 'points') ?? '');
			const points = range(Math.floor(values.length / 2)).map((k):Vec => [values[2 * k]!, values[2 * k + 1]!]);
			return points.length < 2 ? undefined : [tag === 'polygon' ? [...points, points[0]!] : points];
		}
		case 'circle':
		case 'ellipse': {
			const [rx, ry] = tag === 'circle' ? [number('r'), number('r')] : [number('rx'), number('ry')];
			const steps = Math.max(12, Math.ceil(2 * Math.PI * Math.max(rx, ry) / CURVE_STEP));
			const round = range(steps).map((k):Vec => [number('cx') + rx * Math.cos(2 * Math.PI * k / steps), number('cy') + ry * Math.sin(2 * Math.PI * k / steps)]);
			return rx > 0 && ry > 0 ? [[...round, round[0]!]] : undefined;
		}
		case 'path':
			return svgPathLines(attribute(own, 'd') ?? '');
		default:
			return svgPathLines(svg);
	}
}

/**
 * `line`, or where it goes round a strip, a box no wider than a strip ({@link THIN_RECT}) one way, the line down its
 * middle, as a thin `<rect>` is read: a wall drawn as a closed path round it.
 */
function middleOfStrip(line:Vec[]):Vec[] {
	const [xs, ys] = [line.map(([x]) => x!), line.map(([, y]) => y!)];
	const [west, east, north, south] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
	const isClosed = line.length >= 4 && isSame(line[0]!, line.at(-1)!);
	const isBox = line.every(([x, y]) => (x === west || x === east) && (y === north || y === south));
	if (!isClosed || !isBox || Math.min(east - west, south - north) > THIN_RECT) {
		return line;
	}
	return east - west >= south - north ? [[west, (north + south) / 2], [east, (north + south) / 2]] : [[(west + east) / 2, north], [(west + east) / 2, south]];
}

/** The value `element` writes for its attribute `name`, if it does. */
export function attribute(element:string, name:string):string | undefined {
	return new RegExp(`\\s${name}\\s*=\\s*(["'])([\\s\\S]*?)\\1`).exec(element)?.[2];
}

/** How high a `<rect>` is. A model may write its height as `depth`, the word a spawn uses for a thing's size. */
function rectHeight(element:string):number {
	return Number(attribute(element, 'height') ?? attribute(element, 'depth') ?? 0);
}

/** The `transform` of each `<g>` still open at `at` in `svg`, the outermost first. */
function groupsRound(svg:string, at:number):string[] {
	const open:string[] = [];
	for (const [tag] of svg.slice(0, at).matchAll(/<\s*\/?\s*g\b[^>]*>/gi)) {
		if (/^<\s*\//.test(tag)) {
			open.pop();
		}
		else if (!/\/\s*>$/.test(tag)) {
			open.push(attribute(tag, 'transform') ?? '');
		}
	}
	return open;
}

/** The numbers written in `text`. */
function numbersIn(text:string):number[] {
	return text.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g)?.map(Number) ?? [];
}

/** SVG's `transform` list read into one transform, the first written applied last; why, when a part of it does not read. */
function readTransform(text:string):Affine | string {
	let affine = IDENTITY;
	for (const [, name, args] of text.matchAll(/([A-Za-z]+)\s*\(([^)]*)\)/g)) {
		const part = transformOf(name!, numbersIn(args!));
		if (!part) {
			return `svg transform ${name}(${args}) does not read: use translate, rotate, scale, skewX, skewY or matrix, each with its numbers`;
		}
		affine = compose(affine, part);
	}
	return affine;
}

/** One function of a `transform` list, by its name and numbers; none when they do not fit. */
function transformOf(name:string, [a, b, c, d, e, f]:readonly (number | undefined)[]):Affine | undefined {
	const radians = (a ?? 0) * Math.PI / 180;
	switch (a === undefined ? '' : name) {
		case 'matrix':
			return f === undefined ? undefined : [a!, b!, c!, d!, e!, f];
		case 'translate':
			return [1, 0, 0, 1, a!, b ?? 0];
		case 'scale':
			return [a!, 0, 0, b ?? a!, 0, 0];
		case 'rotate': {
			const [cos, sin] = [Math.cos(radians), Math.sin(radians)];
			const [cx, cy] = [b ?? 0, c ?? 0];
			return [cos, sin, -sin, cos, cx - cos * cx + sin * cy, cy - sin * cx - cos * cy];
		}
		case 'skewX':
			return [1, 0, Math.tan(radians), 1, 0, 0];
		case 'skewY':
			return [1, Math.tan(radians), 0, 1, 0, 0];
		default:
			return undefined;
	}
}

/** `outer` after `inner`: what a point goes through under `inner` first, then `outer`. */
function compose(outer:Affine, inner:Affine):Affine {
	const [a, b, c, d, e, f] = outer;
	const [a2, b2, c2, d2, e2, f2] = inner;
	return [a * a2 + c * b2, b * a2 + d * b2, a * c2 + c * d2, b * c2 + d * d2, a * e2 + c * f2 + e, b * e2 + d * f2 + f];
}

function apply([a, b, c, d, e, f]:Affine, [x, y]:Vec):Vec {
	return [a * x! + c * y! + e, b * x! + d * y! + f];
}

/** Where `affine` takes a way, which no translate moves. */
function linear([a, b, c, d]:Affine, [x, y]:Vec):Vec {
	return [a * x! + c * y!, b * x! + d * y!];
}

function length([x, y]:Vec):number {
	return Math.hypot(x!, y!);
}

function isSame(a:Vec, b:Vec):boolean {
	return Math.abs(a[0]! - b[0]!) < EPSILON && Math.abs(a[1]! - b[1]!) < EPSILON;
}

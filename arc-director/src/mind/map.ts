/** Top-down maps for the `see_map` tool: what the host's land and landmarks are, drawn with a legend beside them, or as SVG. */

import { isRecord } from '../json.js';
import { sum } from '../utils/collections.js';
import { clamp } from '../utils/numbers.js';
import type { NamingText } from '../character/text-with-ids.js';
import { groundAxes, type Axes } from '../world/axes.js';
import { add, centroid, distance, dot, sub } from '../world/vec.js';
import { colorOf } from './map-svg.js';
import type { Vec } from '../world/world-types.js';

/** What a map shows: the land from one corner to the other, at the zoom the mind asked for, 1 (close) to 0 (far). */
export interface MapView {
	/** The corner ahead and to the left by the world's axes: the picture's top left. */
	from:Vec;
	/** The corner behind and to the right: its bottom right. */
	to:Vec;
	zoom:number;
	/** The id the mind looks at instead of around itself, at the middle. */
	at?:string;
	/** The floor it shows, in a world of several ({@link MapOptions.floorOf}): the game draws that floor alone. */
	floor?:number;
}

/** What a landmark is called on a map. The mind may act on any of them. */
export enum MapLabel {
	/** Its id, whatever the mind calls it. */
	ID = 'id',
	/** Its kind and a letter (`GuardA`), whoever the mind knows it is, until the mind next makes it out. */
	Kind = 'kind',
	/** The mind's own name, else what it would call it seen for the first time. */
	Name = 'name',
}

/** Something marked on a map where the world says it is (`getPose`; nowhere, it is not marked). A symbol another has is swapped for one of its own. */
export interface Landmark {
	id:string;
	/** Default {@link MapLabel.Name}. */
	label?:MapLabel;
	/** What sort of thing it is, in one word, for {@link MapLabel.Kind}. Default `Figure` for a character, else `Something`. */
	kind?:string;
	/** An emoji or a single letter. */
	symbol:string;
	/** What the mind is told of it beside the map, each one it names by id ({@link NamingText}). */
	text?:NamingText;
	/**
	 * Points in the world that lie on it, for a thing whose middle may lie off it (a wall bent round a corner). An SVG map
	 * draws the land of its `kind` at those points as a path with its name.
	 */
	spots?:readonly Vec[];
	/**
	 * The points in the world a thing runs through, in order, for a thing that is a line (a wall, a pipe, a rail). An SVG
	 * map draws it as a path through them with no fill, in place of its land; closed where the last point is the first.
	 */
	line?:readonly Vec[];
	/**
	 * How wide its `line` is, in world units, for a line that takes up ground across it (a wall a tile thick). An SVG map
	 * draws a straight one that runs north to south or east to west as the rectangle it covers, so what stands beside it
	 * is seen to touch it.
	 */
	width?:number;
	/** Two corners of the ground it takes up, when that is more than the world's shapes say (a house with its walls). An SVG map draws it as that rectangle. */
	from?:Vec;
	to?:Vec;
}

/** The host's answer to a {@link MapView}. */
export interface MapDrawing {
	/**
	 * The land's colors (`0x3d6e34`), row by row from the `from` corner, spread evenly from it to `to` however many there
	 * are. Nothing is off the map. A color's top byte is how smooth that tile is, from 0 (an SVG map keeps the corners its
	 * tiles draw) to 127 (a corner rounded 4 tiles wide), each of its four corners as smooth as the smoothest tile there: `0x7f3a6a8a` is water at its smoothest.
	 */
	colors:readonly (readonly (number | undefined)[])[];
	/**
	 * The corners the colors cover, when they are not the view's own. A host whose tiles do not line up with the view
	 * draws the whole tiles round it, and says here where they lie, so the map's land and landmarks line up.
	 */
	from?:Vec;
	to?:Vec;
	landmarks:readonly Landmark[];
	/** What the land of each color is, in a word (`water`), as an SVG map names its areas; a color with none is named by its hex (`c3a6a8a`). */
	kinds?:{ readonly [color:number]:string };
}

/** How a mind is shown the map. */
export enum MapForm {
	/** A picture with its legend beside it, for a model that sees. */
	Picture = 'picture',
	/** SVG text, for any model: the land's areas and every landmark, in paces. */
	SVG = 'svg',
}

/**
 * Draws what `who` would see of `view`; nothing when it has no map of there. Called on every look, so it reads what the
 * host already holds.
 */
export type DrawMap = (who:string, view:MapView)=>MapDrawing | undefined | Promise<MapDrawing | undefined>;

/** What a server's canvas package makes. */
export interface ServerCanvas {
	getContext:(kind:'2d')=>unknown;
	toDataURL:(type:'image/png')=>string | Promise<string>;
}

export interface MapOptions {
	/**
	 * The land and its landmarks. Without it a picture shows nothing, and an SVG map shows each thing the mind knows by
	 * name where the world says it is (`find`, `getPose`).
	 */
	draw?:DrawMap;
	/** How `who` is shown the map. Default {@link MapForm.SVG}. */
	form?:MapForm | ((who:string)=>MapForm);
	/** Whether `who`, shown the map as SVG, has the whole of it in its prompt at every thought besides. Default: a gamemaster. */
	isInPrompt?:(who:string)=>boolean;
	/** How far the closest map (zoom 1) shows each way, in the world's units. Default 12. */
	near?:number;
	/** How far the farthest map (zoom 0) shows each way, or that by who looks, for a land that grows. Default 48. */
	far?:number | ((who:string)=>number);
	/** The land's side in pixels; the legend is beside it. Default {@link DEFAULT_MAP_RESOLUTION}. */
	resolution?:number;
	/** Marks closer than this many mark widths, as drawn, become one lowercase letter, which the names say what is at. Default 1: those that overlap. */
	cluster?:number;
	/**
	 * Which floor `point` is on, in a world of several (a building's stories, a ship's decks, a voxel world's levels), in
	 * the game's own numbers. With it, a map shows one floor at a time: where the mind looks from or at, or the floor
	 * `see_map` asks for. Without it, everything is on one floor.
	 */
	floorOf?:(point:Vec)=>number;
	/** How far from itself `who` may center the map on a name, in the world's units; 0 for not at all. Default `far`. */
	reach?:(who:string)=>number;
	/** What marks the mind itself. Default {@link DEFAULT_YOU_SYMBOL}. */
	you?:string;
	/** For ArcDirector on a server, which has no canvas of its own: a canvas package's (`createCanvas` of `@napi-rs/canvas`). Without it a look there is the names alone. */
	serverCanvas?:(width:number, height:number)=>ServerCanvas;
}

/** Default pictogram for the mind's own location on `see_map`. */
export const DEFAULT_YOU_SYMBOL = '❌';
export const DEFAULT_MAP_RESOLUTION = 512;
const DEFAULT_NEAR = 12;
export const DEFAULT_FAR = 48;

/** 1 = close around you, 0 = far. */
function clampMapZoom(zoom:number):number {
	if (!Number.isFinite(zoom)) {
		return 1;
	}
	return clamp(zoom, 0, 1);
}

/** The `zoom` of `see_map` args, 0 to 1. Default 1. */
export function parseMapZoom(args:unknown):number {
	if (!isRecord(args)) {
		return 1;
	}
	return typeof args.zoom === 'number' || typeof args.zoom === 'string' ? clampMapZoom(Number(args.zoom)) : 1;
}

/** The `floor` of `see_map` args: a whole number, or none. */
export function parseMapFloor(args:unknown):number | undefined {
	const written = isRecord(args) ? args.floor : undefined;
	const floor = typeof written === 'number' || (typeof written === 'string' && written.trim() !== '') ? Number(written) : NaN;
	return Number.isInteger(floor) ? floor : undefined;
}

/** The view about `center` at `zoom`. */
export function mapView(center:Vec, axes:Axes, zoom:number, { near = DEFAULT_NEAR, far = DEFAULT_FAR }:{ near?:number; far?:number } = {}):MapView {
	const half = far + (near - far) * zoom;
	const [right, forward] = groundAxes(axes);
	const corner = (side:number):Vec => add(add(center, right, side * half), forward, -side * half);
	return { from: corner(-1), to: corner(1), zoom };
}

/** Where `point` lies in `view`, 0 to 1 across and down. */
export function shareOf(view:MapView, point:Vec, axes:Axes):{ x:number; y:number } {
	const [at, across] = [sub(point, view.from), sub(view.to, view.from)];
	const [x, y] = groundAxes(axes).map((way) => dot(at, way) / dot(across, way));
	return { x, y };
}

/** Whether a share of a view lies in it. */
export function isInView({ x, y }:{ x:number; y:number }):boolean {
	return !(x < 0 || x > 1 || y < 0 || y > 1);
}

/** The square part of a view that a picture shows, in shares of it. */
export interface MapFrame {
	x:number;
	y:number;
	size:number;
}

/** The smallest square about all of `colors` that is land, and every one of `spots`. */
export function frameOf(colors:MapDrawing['colors'], spots:readonly { x:number; y:number }[]):MapFrame {
	const min = { x: Infinity, y: Infinity };
	const max = { x: -Infinity, y: -Infinity };
	const take = (x:number, y:number):void => {
		[min.x, min.y, max.x, max.y] = [Math.min(min.x, x), Math.min(min.y, y), Math.max(max.x, x), Math.max(max.y, y)];
	};
	colors.forEach((line, r) => line.forEach((color, c) => {
		if (color !== undefined) {
			take(c / line.length, r / colors.length);
			take((c + 1) / line.length, (r + 1) / colors.length);
		}
	}));
	spots.forEach(({ x, y }) => take(x, y));
	const size = Math.max(max.x - min.x, max.y - min.y);
	return size > 0 ? { x: (min.x + max.x - size) / 2, y: (min.y + max.y - size) / 2, size } : { x: 0, y: 0, size: 1 };
}

/** `marks` in groups: the two whose middles are closest join, over and over, while they are closer than `cluster` mark widths. */
export function clusterMarks(marks:readonly Mark[], cluster = 1):Mark[][] {
	const groups = marks.map((mark) => [mark]);
	for (;;) {
		let closest:{ away:number; i:number; j:number } | undefined;
		const middles = groups.map((group) => centroid(group.map(({ x, y }) => [x, y]))!);
		middles.forEach((a, i) => middles.slice(i + 1).forEach((b, k) => {
			const away = distance(a, b);
			if (away < Math.min(cluster * 2 * DISC, closest?.away ?? Infinity)) {
				closest = { away, i, j: i + 1 + k };
			}
		}));
		if (!closest) {
			return groups;
		}
		groups[closest.i].push(...groups.splice(closest.j, 1)[0]);
	}
}

/** The letter of the `i`th cluster: a to z, then a1 to z1, and so on. */
export function clusterLetter(i:number):string {
	return String.fromCharCode(97 + i % 26) + (Math.floor(i / 26) || '');
}

/** Symbols for landmarks whose own another has. */
const SPARE_SYMBOLS:readonly string[] = ['🟥', '🟦', '🟨', '🟪', '🟧', '🟫', '⬜', '🔶', '🔷', '🔺', '⭐', '🔔', '🎈', '🎲', '🎯', '🧩'];

/** `marks`, no two with one symbol: the first keeps it, and each later one takes a spare. */
export function distinctMarks<T extends { symbol:string }>(marks:readonly T[]):T[] {
	const taken = new Set(marks.map((mark) => mark.symbol));
	const seen = new Set<string>();
	return marks.map((mark) => {
		const spare = seen.has(mark.symbol) ? SPARE_SYMBOLS.find((symbol) => !taken.has(symbol)) : undefined;
		const symbol = spare ?? mark.symbol;
		taken.add(symbol);
		seen.add(symbol);
		return { ...mark, symbol };
	});
}

/** Letters a name may run to in the picture's legend, and each of the two words a longer one is cut to. */
const NAME_LIMIT = 40;
const WORD_LIMIT = 16;

/** `name` as the picture's legend has it: a long one by its first and last words. */
export function shortName(name:string):string {
	if (name.length <= NAME_LIMIT) {
		return name;
	}
	const words = name.match(/[A-Z]?[^A-Z\s_-]+|[A-Z]+/g) ?? [name];
	return `${words[0].slice(0, WORD_LIMIT)}…${words.at(-1)!.slice(-WORD_LIMIT)}`;
}

/** The names on a map, comma-separated, each shortened one with what it stands for, and each cluster's letter with the names at it. */
export function formatLegend(names:readonly string[], clusters:readonly (readonly string[])[] = []):string {
	return [
		...names.map((name) => (shortName(name) === name ? name : `${shortName(name)} = ${name}`)),
		...clusters.map((group, i) => `${clusterLetter(i)} = ${group.join(' and ')}`),
	].join(', ');
}

/** Sizes in the picture, of its `resolution`: a mark's disc, its symbol, and a legend row and its name. */
const DISC = 0.044;
const SYMBOL = 0.064;
const ROW = 0.078;
const NAME = 0.038;
/** Off the map, and behind the legend. */
const VOID = '#141018';

/** A landmark as it is drawn: what the legend calls it, and where in the picture, 0 to 1 across and down. */
export interface Mark extends Pick<Landmark, 'symbol'> {
	name:string;
	x:number;
	y:number;
}

/**
 * The `frame` of `colors` drawn `resolution` pixels on its side: `marks` on them, and their legend beside them, each symbol
 * drawn by the same font on both, so a model need not know the font to match them, and the letter of each of `clusters`.
 * A data URL; none without a canvas.
 */
export async function drawMapPicture(frame:MapFrame, colors:MapDrawing['colors'], marks:readonly Mark[], clusters:readonly (readonly Mark[])[], { resolution = DEFAULT_MAP_RESOLUTION, serverCanvas }:Pick<MapOptions, 'resolution' | 'serverCanvas'> = {}):Promise<string | undefined> {
	const createCanvas = serverCanvas ?? browserCanvas;
	const row = ROW * resolution;
	const font = `bold ${NAME * resolution}px Arial, sans-serif`;
	const rows = Math.floor(resolution / row);
	const columns = Array.from(Array(Math.ceil(marks.length / rows)).keys(), (i) => marks.slice(i * rows, (i + 1) * rows));
	const measure = createCanvas(1, 1)?.getContext('2d') as CanvasContext | undefined;
	if (!measure) {
		return undefined;
	}
	measure.font = font;
	const widths = columns.map((column) => Math.ceil(row * 1.8 + Math.max(...column.map((mark) => measure.measureText(shortName(mark.name)).width))));
	const canvas = createCanvas(resolution + sum(widths), resolution);
	if (!canvas) {
		return undefined;
	}
	const ctx = canvas.getContext('2d') as CanvasContext;
	ctx.fillStyle = VOID;
	ctx.fillRect(0, 0, resolution, resolution);
	const edge = (i:number, count:number, start:number):number => Math.round((i / count - start) / frame.size * resolution);
	colors.forEach((line, r) => line.forEach((color, c) => {
		if (color !== undefined) {
			ctx.fillStyle = `#${colorOf(color).toString(16).padStart(6, '0')}`;
			const [x, y] = [edge(c, line.length, frame.x), edge(r, colors.length, frame.y)];
			ctx.fillRect(x, y, edge(c + 1, line.length, frame.x) - x, edge(r + 1, colors.length, frame.y) - y);
		}
	}));
	ctx.textBaseline = 'middle';
	marks.forEach(({ x, y, symbol }) => drawMark(ctx, x * resolution, y * resolution, symbol, resolution));
	clusters.forEach((group, i) => {
		const [x, y] = centroid(group.map((mark) => [mark.x, mark.y]))!;
		drawMark(ctx, x * resolution, y * resolution, clusterLetter(i), resolution);
	});
	let left = resolution;
	columns.forEach((column, i) => {
		ctx.fillStyle = VOID;
		ctx.fillRect(left, 0, widths[i], resolution);
		column.forEach((mark, n) => {
			const y = row * (n + 0.5);
			drawMark(ctx, left + row * 0.7, y, mark.symbol, resolution * 0.8);
			ctx.fillStyle = '#ffffff';
			ctx.textAlign = 'left';
			ctx.font = font;
			ctx.fillText(shortName(mark.name), left + row * 1.4, y);
		});
		left += widths[i];
	});
	return canvas.toDataURL('image/png');
}

/** `symbol` on a dark disc about a point of a picture `resolution` pixels on its side. */
function drawMark(ctx:CanvasContext, x:number, y:number, symbol:string, resolution:number):void {
	ctx.fillStyle = '#1a1208';
	ctx.beginPath();
	ctx.arc(x, y, DISC * resolution, 0, Math.PI * 2);
	ctx.fill();
	ctx.fillStyle = '#ffffff';
	ctx.font = `${SYMBOL * resolution}px "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif`;
	ctx.textAlign = 'center';
	ctx.fillText(symbol, x, y + 0.004 * resolution);
}

/** The part of a canvas's 2D context a map is drawn with. */
interface CanvasContext {
	fillStyle:string;
	font:string;
	textAlign:string;
	textBaseline:string;
	beginPath:()=>void;
	arc:(x:number, y:number, r:number, a0:number, a1:number)=>void;
	fill:()=>void;
	fillRect:(x:number, y:number, w:number, h:number)=>void;
	fillText:(text:string, x:number, y:number)=>void;
	measureText:(text:string)=>{ width:number };
}

/** The browser's own canvas; none on a server. */
function browserCanvas(width:number, height:number):ServerCanvas | undefined {
	const { OffscreenCanvas: Canvas } = globalThis as { OffscreenCanvas?:new (w:number, h:number)=>{ getContext:(kind:'2d')=>unknown; convertToBlob:(options:{ type:string })=>Promise<Blob> } };
	const canvas = Canvas && new Canvas(width, height);
	return canvas && { getContext: (kind) => canvas.getContext(kind), toDataURL: async (type) => blobToDataURL(await canvas.convertToBlob({ type })) };
}

async function blobToDataURL(blob:Blob):Promise<string> {
	const bytes = new Uint8Array(await blob.arrayBuffer());
	let bin = '';
	for (const b of bytes) {
		bin += String.fromCharCode(b);
	}
	return `data:${blob.type || 'image/png'};base64,${btoa(bin)}`;
}

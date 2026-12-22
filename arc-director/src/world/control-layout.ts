/**
 * Layouts of the screen's panels and of a panel's rows, read from an SVG: each element with an `id` is the slot of the
 * panel or row of that name, the rest drawing. Read on a canvas 100 by 100 (hundredths of the screen's or the panel's
 * width and height); another `viewBox` is scaled to it.
 */

import { round } from '../utils/numbers.js';
import { attribute, readSvgShapes, type SvgShape } from './svg-shape.js';

/** A box in hundredths of what it lies in. */
export interface Slot {
	x:number;
	y:number;
	width:number;
	height:number;
}

/** Where each named panel of the screen, or row of a panel, sits. */
export interface Layout {
	/** The SVG as last written: each element with an `id` is a slot, the rest drawing. */
	svg:string;
	/** Each slot's box, by its name: those the last SVG drew, and those it left in place. */
	slots:{ readonly [name:string]:Slot };
}

/** What can be wrong with a layout as written. */
export enum LayoutFaultKind {
	/** It draws no box with an id, or an id on an element that is no box. */
	Unread = 'unread',
	/** An id names nothing there. */
	Unknown = 'unknown',
	/** An id is drawn twice. */
	Twice = 'twice',
	/** A box runs past an edge of the canvas. */
	Outside = 'outside',
	/** Two boxes overlap. */
	Overlap = 'overlap',
}

/** What is wrong with a layout as written: the kind, and the names at fault. */
export interface LayoutFault {
	kind:LayoutFaultKind;
	names:readonly string[];
	/** The edge a box runs past ({@link LayoutFaultKind.Outside}). */
	edge?:'left' | 'right' | 'top' | 'bottom';
}

/** The word for the screen itself, which a layout of the panels on it is of, and no panel takes as its name. */
export const SCREEN = 'screen';

/** The canvas a layout is read on, each way. */
const CANVAS = 100;

/**
 * The spots of every screen, where a screen panel stands (`Panel.at`), row by row: the nine thirds of the canvas. A
 * game adds its own (`ControlsOptions.spots`).
 */
export const STOCK_SPOTS:readonly string[] = ['top_left', 'top_center', 'top_right', 'middle_left', 'center', 'middle_right', 'bottom_left', 'bottom_center', 'bottom_right'];

/** Where each third of the canvas begins, each way, and where the last ends. */
const THIRDS = [0, 33, 67, CANVAS];

/** How far past an edge a box may run and still be read, drawn back inside. */
const OUTSIDE_TOLERANCE = 2;

/** The share of the smaller box two boxes may overlap by. */
const OVERLAP_SHARE = 1 / 20;

/**
 * `svg` read as a layout of `names` (none: any name) over the slots `around` it leaves in place, and what is wrong with
 * it. A box past an edge by no more than {@link OUTSIDE_TOLERANCE} is drawn back inside; a name with no box keeps its
 * slot `around`, or has none, and is no fault. Its slots are its own and those it keeps.
 */
export function readLayout(svg:string, names?:readonly string[], around:{ readonly [name:string]:Slot } = {}):{ layout:Layout; faults:LayoutFault[] } {
	const scale = canvasOf(svg);
	const shapes = readSvgShapes(svg).filter((one) => one.id !== undefined);
	const faults:LayoutFault[] = [];
	const slots:{ [name:string]:Slot } = {};
	const unread = shapes.filter((one) => typeof one.shape === 'string').map((one) => one.id!);
	if (shapes.length === 0 || unread.length > 0) {
		faults.push({ kind: LayoutFaultKind.Unread, names: unread });
	}
	for (const { id, shape } of shapes) {
		if (typeof shape === 'string') {
			continue;
		}
		if (Object.hasOwn(slots, id!)) {
			faults.push({ kind: LayoutFaultKind.Twice, names: [id!] });
		}
		const box = scale(boxOf(shape));
		const edge = edgePast(box);
		if (edge !== undefined) {
			faults.push({ kind: LayoutFaultKind.Outside, names: [id!], edge });
		}
		slots[id!] = clamped(box);
	}
	const unknown = names === undefined ? [] : Object.keys(slots).filter((id) => !names.includes(id));
	faults.push(...unknown.map((id) => ({ kind: LayoutFaultKind.Unknown, names: [id] })));
	const kept = Object.entries(around).filter(([name]) => !Object.hasOwn(slots, name) && (names === undefined || names.includes(name)));
	const placed = [...Object.entries(slots), ...kept];
	const own = Object.keys(slots).length;
	placed.slice(0, own).forEach(([a, one], i) => placed.slice(i + 1).forEach(([b, other]) => {
		if (isOverlapping(one, other)) {
			faults.push({ kind: LayoutFaultKind.Overlap, names: [a, b] });
		}
	}));
	return { layout: { svg, slots: Object.fromEntries(placed) }, faults };
}

/**
 * `faults` in words, each with what to do about it, joined (`Chat and Hotbar overlap: move one`); none where there are
 * none. `what` is laid out, the screen ({@link SCREEN}) or a panel by name, and `names` what may be placed on it.
 */
export function faultText(faults:readonly LayoutFault[], what:string, names:readonly string[]):string | undefined {
	const words = ({ kind, names: [first, second], edge }:LayoutFault):string => ({
		[LayoutFaultKind.Unread]: `${first === undefined ? 'the svg draws no box with an id' : `${first} draws no box`}: give one <rect id="NAME" x="…" y="…" width="…" height="…"/> for each`,
		[LayoutFaultKind.Unknown]: what === SCREEN ? `there is no panel ${first} up: ${names.join(', ')}` : `${what} has no row ${first}: ${names.join(', ')}`,
		[LayoutFaultKind.Twice]: `${first} is drawn twice: draw it once`,
		[LayoutFaultKind.Outside]: `${first} runs past the ${edge} edge: keep it within 0 to 100`,
		[LayoutFaultKind.Overlap]: `${first} and ${second} overlap: move one`,
	})[kind];
	return faults.length === 0 ? undefined : faults.map(words).join('; ');
}

/** Where `slot` is, in words: the nearest of the nine points to its middle (`top left`, `center`). */
export function placeWords({ x, y, width, height }:Slot):string {
	const third = (v:number):number => Math.min(2, Math.max(0, Math.floor(v / (CANVAS / 3))));
	return STOCK_SPOTS[3 * third(y + height / 2) + third(x + width / 2)]!.replace('_', ' ');
}

/** `slots` as SVG, one `<rect>` a line, on the 100 by 100 canvas. */
export function slotLines(slots:{ readonly [name:string]:Slot }):string[] {
	return Object.entries(slots).map(([id, { x, y, width, height }]) => `<rect id="${id}" x="${round(x, 1)}" y="${round(y, 1)}" width="${round(width, 1)}" height="${round(height, 1)}"/>`);
}

/** The third of the canvas each way a stock spot (`top_left`, `center`) names; none for another. */
export function spotSlot(spot:string):Slot | undefined {
	const i = STOCK_SPOTS.indexOf(spot);
	const [row, column] = [Math.floor(i / 3), i % 3];
	return i < 0 ? undefined : { x: THIRDS[column]!, y: THIRDS[row]!, width: THIRDS[column + 1]! - THIRDS[column]!, height: THIRDS[row + 1]! - THIRDS[row]! };
}

/** The box `shape` covers: a `<rect>`'s corners as every transform puts them, else the points of its lines. */
function boxOf(shape:SvgShape):Slot {
	const box = shape.box;
	const points = box
		? [-1, 1].flatMap((i) => [-1, 1].map((j) => [0, 1].map((k) => box.middle[k]! + (i * box.ways[0][k]! * box.size[0] + j * box.ways[1][k]! * box.size[1]) / 2)))
		: shape.lines.flat();
	const xs = points.map(([x]) => x!);
	const ys = points.map(([, y]) => y!);
	return { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
}

/** What takes a box drawn on `svg`'s own canvas (its root `viewBox`, else its `width` and `height`) to the 100 by 100 one. */
function canvasOf(svg:string):(box:Slot)=>Slot {
	const root = /<\s*svg\b[^>]*>/i.exec(svg)?.[0] ?? '';
	const view = (attribute(root, 'viewBox') ?? '').split(/[\s,]+/).filter(Boolean).map(Number);
	const size = [Number.parseFloat(attribute(root, 'width') ?? ''), Number.parseFloat(attribute(root, 'height') ?? '')];
	const [left, top, width, height] = view.length === 4 && view[2]! > 0 && view[3]! > 0 ? view : size.every((v) => v > 0) ? [0, 0, ...size] : [0, 0, CANVAS, CANVAS];
	const [sx, sy] = [CANVAS / width!, CANVAS / height!];
	return ({ x, y, width: w, height: h }) => ({ x: (x - left!) * sx, y: (y - top!) * sy, width: w * sx, height: h * sy });
}

/** The edge `box` runs past by more than {@link OUTSIDE_TOLERANCE}, if one. */
function edgePast({ x, y, width, height }:Slot):LayoutFault['edge'] {
	return x < -OUTSIDE_TOLERANCE ? 'left' : x + width > CANVAS + OUTSIDE_TOLERANCE ? 'right' : y < -OUTSIDE_TOLERANCE ? 'top' : y + height > CANVAS + OUTSIDE_TOLERANCE ? 'bottom' : undefined;
}

/** `box` drawn back inside the canvas. */
function clamped({ x, y, width, height }:Slot):Slot {
	const [left, top] = [Math.max(0, x), Math.max(0, y)];
	return { x: left, y: top, width: Math.max(0, Math.min(CANVAS, x + width) - left), height: Math.max(0, Math.min(CANVAS, y + height) - top) };
}

/** Whether `a` and `b` overlap by more than {@link OVERLAP_SHARE} of the smaller. */
function isOverlapping(a:Slot, b:Slot):boolean {
	const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
	const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
	return width > 0 && height > 0 && width * height > Math.min(a.width * a.height, b.width * b.height) * OVERLAP_SHARE;
}

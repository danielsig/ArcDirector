import { seeded } from '../random.js';
import { cellAt, step, STEPS, type Cell } from './grid.js';

/**
 * Furnishing by rules: a `Space` of plain grid cells (a room, a cave, a deck, a yard) and a `Furnishing` (groups of
 * the pieces that belong there, each arranged by its own `Mode`) give `PiecePlacement`s, the same for the same seed. Pieces
 * never overlap, keep apart, leave the ground before each way in and the step on from it clear with a way between them, and keep the ground a
 * body uses them from (`access`) reachable. Lengths are in cells; the game turns cells and facings into its own space.
 */

/** Any space to furnish, however it was made. */
export interface Space {
	/** Its ground. */
	cells:readonly Cell[];
	/** The cells of its ground where something stands already, or a path runs: nothing is put there. */
	blocked?:readonly Cell[];
	/** The ways in, each a cell beside its ground (a door). */
	openings:readonly Cell[];
	/** Its wall cells. Left out, every cell beside its ground that is no opening (a room); ground walled on some sides only (a yard) names them. */
	walls?:readonly Cell[];
	/** The wall cells with a window in them. */
	windows?:readonly Cell[];
	/** How far past the edge of its ground a wall's face stands: a thin wall stands in the middle of its own cell. */
	wallGap?:number;
	/** The cell its rows face (`MODES.rows`). Left out, the middle of its far end, straight on from its first way in. */
	focus?:Cell;
}

/** One thing of a piece: its kind, the ground a body uses it from, and how likely it is there. */
export interface Part {
	kind:string;
	/** Free ground kept by it: before it (a shelf), or on one side of it (a bed, a chair). */
	access?:'front' | 'side';
	/** The chance it is there at all; left out, always. */
	chance?:number;
}

/** What stands with a piece, in the piece's own frame: chairs drawn up to a table, a lantern on it. */
export interface Companion extends Part {
	/** Its middle from the piece's, to the piece's right and to its front. */
	right?:number;
	forward?:number;
	/** It faces the piece's back, as a chair before a table faces the table. */
	isTurned?:boolean;
	/** It stands on top of the piece, taking no ground. */
	isOn?:boolean;
}

/** A thing a space is furnished with, and where it belongs. */
export interface Piece extends Part {
	/** Its back flat on a wall, in a corner on two, or out on the floor away from the walls when it can be; left out, anywhere. */
	at?:'wall' | 'corner' | 'open';
	/** How near anything but its own companions may stand. */
	apart?:number;
	/** Before a window when one is free (`seek`), or never before one (`avoid`: what would hide it). */
	window?:'seek' | 'avoid';
	with?:readonly Companion[];
}

/** Where one thing goes: its middle in cells (cell `[2, 3]` spans 2 to 3 and 3 to 4) at its cell's height, the way its front faces, how far it is turned off that (radians), and the kind it stands on. */
export interface PiecePlacement {
	kind:string;
	at:Cell;
	facing:Cell;
	turn?:number;
	on?:string;
}

/** Pieces arranged one way. A space mixes groups: furniture along the walls, a well out in the open, a packed store. */
export interface Group {
	/** How its pieces are arranged: one of `MODES` (`anchored` when left out), or a mode of the game's own. */
	mode?:Mode;
	pieces:readonly Piece[];
	/** What `MODES.rows` puts at the space's `focus`, for its rows to face. */
	focus?:Piece;
	/** How full, 0 to 1: its pieces are put in turn until they stand on this share of the free ground or none fits, one way kept clear to the far end (a packed store is 1). Left out, each piece once. */
	density?:number;
	/** How tidy, 1 to 0: at 1 everything stands square in its cell; lower, what stands free of the walls is askew and off its cell's middle. Default 1. */
	order?:number;
	/** How much walking room, 0 to 1: the cells left between its things. Default: what each piece's `apart` says. */
	clearance?:number;
}

/** What a kind of space is furnished with: its groups, put in order. */
export type Furnishing = readonly Group[];

/** A cell to try a piece in, the way its front would face, for a corner the way to the wall beside it, and how far off the cell's middle it stands. */
export interface PieceSpot {
	cell:Cell;
	facing:Cell;
	side?:Cell;
	nudge?:Cell;
}

/** More cells than a space is long: what keys its cells and ranks its lines one after another. */
const SPAN = 0x4000000;
const keyOf = ([i, j]:Cell):number => i * SPAN + j;
const dot = (a:Cell, b:Cell):number => a[0] * b[0] + a[1] * b[1];
/** A thing that comes this near a cell's middle stands in the cell: no body fits there with it. */
const STANDING = 0.3;
/** How near two things may stand when nothing says (`Piece.apart`, `Group.clearance`). */
const APART = 0.05;
/** How far from a thing's edge a body stands to use it. */
const REACH = 0.55;
/** How far off its cell's middle (cells) and off its facing (radians) a thing stands at `order` 0. */
const ASKEW = [0.15, 0.6];
/** Where in a cell small things stand packed: the middle of each quarter. */
const QUARTERS:Cell[] = [[-0.25, -0.25], [0.25, -0.25], [-0.25, 0.25], [0.25, 0.25]];

/** A space as it fills: what a `Mode` puts pieces on. */
export class Floor {
	public readonly placements:PiecePlacement[] = [];
	/** The group being put. */
	public group:Group = { pieces: [] };
	/** The mode's own draws, 0 up to 1. */
	public readonly random:()=>number;
	private readonly _ground = new Map<number, Cell>();
	private readonly _walls:ReadonlySet<number> | undefined;
	private readonly _openings:ReadonlySet<number>;
	private readonly _windows:ReadonlySet<number>;
	/** Cells the space gave as blocked, cells something stands in (those too), and cells kept clear: the two steps in from each way in, on a way a mode keeps, and where a body uses a thing from. */
	private readonly _blocked:ReadonlySet<number>;
	private readonly _taken:Set<number>;
	private readonly _kept = new Set<number>();
	private readonly _boxes:{ box:readonly number[]; apart:number }[] = [];

	constructor(public readonly space:Space, seed:number, public readonly sizeOf:(kind:string)=>readonly [number, number]) {
		this.random = seeded(seed);
		space.cells.forEach((cell) => this._ground.set(keyOf(cell), cell));
		[this._openings, this._windows, this._blocked] = [space.openings, space.windows ?? [], space.blocked ?? []].map((cells) => new Set(cells.map(keyOf)));
		this._taken = new Set(this._blocked);
		this._walls = space.walls && new Set(space.walls.map(keyOf));
		// Two steps straight in from each way in, so nothing stands across the way a body comes in by.
		this.keep(space.openings.flatMap((door) => STEPS.filter((d) => this._ground.has(keyOf(step(door, d)))).flatMap((d) => [step(door, d), step(door, d, 2)])));
	}

	/** `cells` of the ground are kept clear. One cut off from the first kept (a way in behind a counter across the room) is left out, so the rest can still be furnished. */
	public keep(cells:readonly Cell[]):void {
		const keys = cells.map(keyOf).filter((k) => this._ground.has(k));
		const [first = keys[0]] = this._kept;
		const joined = first === undefined ? undefined : this.reach(first);
		keys.filter((k) => joined!.has(k)).forEach((k) => this._kept.add(k));
	}

	/** The ground nothing stands in. */
	public get free():Cell[] {
		return [...this._ground.values()].filter((cell) => !this._taken.has(keyOf(cell)));
	}

	public isWall(cell:Cell):boolean {
		const k = keyOf(cell);
		return this._walls ? this._walls.has(k) : !this._ground.has(k) && !this._openings.has(k);
	}

	/** The way from the first way in to the far end of the space, the last free cell it reaches, is kept clear. */
	public keepWay():void {
		const [start] = this._kept;
		const came = start === undefined ? new Map<number, number>() : this.reach(start);
		for (let at = [...came.keys()].at(-1); at !== undefined && !this._kept.has(at); at = came.get(at)) {
			this._kept.add(at);
		}
	}

	/** Every free cell and facing `piece` may stand in by its `at` and `window`, shuffled, the ones it likes best first. A small piece that `isPacked` gets each quarter of every cell, taken or not. */
	public spots({ kind, at, window }:Piece, isPacked = false):PieceSpot[] {
		const out:{ spot:PieceSpot; rank:number }[] = [];
		const nudges:(Cell | undefined)[] = isPacked && Math.max(...this.sizeOf(kind)) <= 0.5 ? QUARTERS : [undefined];
		for (const cell of isPacked ? [...this._ground.values()] : this.free) {
			const isByWall = STEPS.some((d) => this.isWall(step(cell, d)));
			for (const facing of STEPS) {
				const behind = step(cell, facing, -1);
				const side = at === 'corner' ? ([[facing[1], -facing[0]], [-facing[1], facing[0]]] as Cell[]).find((s) => this.isWall(step(cell, s))) : undefined;
				const isWindow = this._windows.has(keyOf(behind));
				if (((at === 'wall' || at === 'corner') && !this.isWall(behind)) || (at === 'corner' && !side) || (window === 'avoid' && isWindow)) {
					continue;
				}
				const isLiked = window === 'seek' ? isWindow : at !== 'open' || !isByWall;
				nudges.forEach((nudge) => out.push({ spot: { cell, facing, side, nudge }, rank: this.random() + (isLiked ? 0 : 1) }));
			}
		}
		return out.sort((a, b) => a.rank - b.rank).map(({ spot }) => spot);
	}

	/** `piece` and its companions put on the first of `spots` they fit; false when they fit none. */
	public put(piece:Piece, spots:readonly PieceSpot[] = this.spots(piece)):boolean {
		const parts = (piece.with ?? []).filter((part) => part.chance === undefined || this.random() < part.chance);
		// What stands free of the walls is askew by what the group lacks in order.
		const mess = piece.at === 'wall' || piece.at === 'corner' ? 0 : 1 - (this.group.order ?? 1);
		const askew = [ASKEW[0]!, ASKEW[0]!, ASKEW[1]!].map((most) => (this.random() * 2 - 1) * most * mess);
		const apart = Math.max(piece.apart ?? APART, this.group.clearance ?? 0);
		for (const spot of spots) {
			const fit = this.fit(piece, parts, spot, askew, apart);
			if (fit) {
				this.placements.push(...fit.placed);
				fit.taken.forEach((k) => this._taken.add(k));
				fit.kept.forEach((k) => this._kept.add(k));
				this._boxes.push(...fit.boxes.map((box) => ({ box, apart })));
				return true;
			}
		}
		return false;
	}

	/** Every cell reached from `from` over free ground, `taken` aside, each with the cell it was reached from. */
	private reach(from:number, taken:ReadonlySet<number> = new Set()):Map<number, number | undefined> {
		const came = new Map<number, number | undefined>([[from, undefined]]);
		for (const k of came.keys()) {
			for (const d of STEPS) {
				const next = keyOf(step(this._ground.get(k)!, d));
				if (this._ground.has(next) && !came.has(next) && !this._taken.has(next) && !taken.has(next)) {
					came.set(next, k);
				}
			}
		}
		return came;
	}

	/**
	 * Whether what `box` takes of the cell `[i, j]` off the ground lies within `gap` of one ground cell beside it, straight
	 * or across a corner: short of the face of the wall it stands against, never along that wall into the one round a corner.
	 */
	private isByGround([i, j]:Cell, box:readonly number[], gap:number):boolean {
		const [x0, z0, x1, z1] = [Math.max(box[0]!, i), Math.max(box[1]!, j), Math.min(box[2]!, i + 1), Math.min(box[3]!, j + 1)];
		const reach = gap + 1e-6;
		return [-1, 0, 1].some((di) => [-1, 0, 1].some((dj) => {
			const [gi, gj] = [i + di, j + dj];
			return this._ground.has(keyOf([gi, gj])) && x0 >= gi - reach && x1 <= gi + 1 + reach && z0 >= gj - reach && z1 <= gj + 1 + reach;
		}));
	}

	/** What putting `piece` with `parts` on `spot` places, takes and keeps clear, `askew` (cells east and south, radians round) and `apart` from the rest; none when it does not fit there. */
	private fit(piece:Piece, parts:readonly Companion[], { cell, facing, side, nudge }:PieceSpot, askew:readonly number[], apart:number):{ placed:PiecePlacement[]; boxes:number[][]; taken:Set<number>; kept:number[] } | undefined {
		const gap = this.space.wallGap ?? 0;
		const [w, d] = this.sizeOf(piece.kind);
		const right:Cell = [facing[1], -facing[0]];
		// Its middle is the cell's, moved back flat onto the wall behind, and sideways up to the wall beside.
		const back = piece.at === 'wall' || piece.at === 'corner' ? 0.5 + gap - d / 2 : 0;
		const aside = side ? 0.5 + gap - w / 2 - APART : 0;
		const middle = [0, 1].map((n) => cell[n]! + 0.5 - facing[n]! * back + (side?.[n] ?? 0) * aside + (nudge?.[n] ?? 0) + askew[n]!);
		const [placed, boxes, taken, kept]:[PiecePlacement[], number[][], Set<number>, number[]] = [[], [], new Set(), []];
		const standing:{ part:Companion; at:number[]; front:Cell }[] = [];
		for (const part of [piece as Companion, ...parts]) {
			const at = [0, 1].map((n) => middle[n]! + right[n]! * (part.right ?? 0) + facing[n]! * (part.forward ?? 0));
			const front = part.isTurned ? step([0, 0], facing, -1) : facing;
			placed.push({ kind: part.kind, at: cellAt(at[0]!, at[1]!, cell[2]), facing: front, ...askew[2] ? { turn: askew[2] } : {}, ...part.isOn ? { on: piece.kind } : {} });
			if (part.isOn) {
				continue;
			}
			const [pw, pd] = this.sizeOf(part.kind);
			const half = [0, 1].map((n) => (Math.abs(right[n]!) * pw + Math.abs(facing[n]!) * pd) / 2);
			const box = [at[0]! - half[0]!, at[1]! - half[1]!, at[0]! + half[0]!, at[1]! + half[1]!];
			const apartFrom = (other:readonly number[]):number => Math.max(box[0]! - other[2]!, other[0]! - box[2]!, box[1]! - other[3]!, other[1]! - box[3]!);
			if (this._boxes.some((other) => apartFrom(other.box) < Math.max(apart, other.apart))) {
				return undefined;
			}
			for (let i = Math.floor(box[0]!); i < box[2]!; i++) {
				for (let j = Math.floor(box[1]!); j < box[3]!; j++) {
					const k = keyOf([i, j]);
					const stands = Math.max(box[0]! - i, i + 1 - box[2]!, box[1]! - j, j + 1 - box[3]!) < 0.5 + STANDING;
					// Off its ground it may reach no farther than the wall's face; on it, it stands in no cell blocked or kept clear.
					if (this._ground.has(k) ? stands && (this._blocked.has(k) || this._kept.has(k)) : !this.isByGround([i, j], box, gap)) {
						return undefined;
					}
					if (stands && this._ground.has(k)) {
						taken.add(k);
					}
				}
			}
			boxes.push(box);
			standing.push({ part, at, front });
		}
		for (const { part, at, front } of standing.filter((one) => one.part.access)) {
			const [pw, pd] = this.sizeOf(part.kind);
			const ways:Cell[] = part.access === 'front' ? [front] : [right, step([0, 0], right, -1)];
			const free = ways.map((way) => {
				const out = (part.access === 'front' ? pd : pw) / 2 + REACH;
				let by:Cell = [Math.floor(at[0]! + way[0] * out), Math.floor(at[1]! + way[1] * out)];
				while (taken.has(keyOf(by))) {
					by = step(by, way);
				}
				return keyOf(by);
			}).find((k) => this._ground.has(k) && !this._taken.has(k));
			if (free === undefined) {
				return undefined;
			}
			kept.push(free);
		}
		// Every cell kept clear is still walked to from the first.
		const clear = [...this._kept, ...kept];
		const reached = clear.length > 0 ? this.reach(clear[0]!, taken) : undefined;
		return clear.every((k) => reached!.has(k)) ? { placed, boxes, taken, kept } : undefined;
	}
}

/** How a group's pieces are arranged: it puts them on the floor (`Floor.put`), keeping what ways it wants clear first. */
export type Mode = (floor:Floor, group:Group)=>void;

/**
 * Each piece where its `at` says: a room's things along its walls, a hall's edges, a garden scattered (`at` left out).
 * With a `density`, a store: the pieces in turn until it is that full.
 */
const anchored:Mode = (floor, { pieces, density }) => {
	if (density === undefined) {
		pieces.filter((one) => one.chance === undefined || floor.random() < one.chance).forEach((piece) => floor.put(piece));
		return;
	}
	floor.keepWay();
	const open = floor.free.length;
	for (let i = 0, missed = 0; missed < pieces.length && open - floor.free.length < open * density; i++) {
		const piece = pieces[i % pieces.length]!;
		missed = floor.put(piece, floor.spots(piece, true)) ? 0 : missed + 1;
	}
};

/** The step from a space's first way in onto its ground, the step to the right of that, and the cell its rows face. */
function headOf({ cells, openings, focus }:Space):{ into:Cell; right:Cell; focus:Cell } {
	const into = STEPS.find((d) => openings[0] && cells.some((cell) => keyOf(cell) === keyOf(step(openings[0]!, d)))) ?? STEPS[2]!;
	const far = Math.max(...cells.map((cell) => dot(cell, into)));
	const end = cells.filter((cell) => dot(cell, into) === far).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
	return { into, right: [into[1], 0 - into[0]], focus: focus ?? end[end.length >> 1]! };
}

/** `group`'s pieces in turn, one tried in each free cell, the lowest `rank` first, facing each way `waysAt` gives, until the ground is as full as its `density`; `isPaired`, each keeps its front free, back to back with another about the middle of their cell. */
function line(floor:Floor, { pieces, density = 1 }:Group, rank:(cell:Cell)=>number, waysAt:(cell:Cell)=>readonly Cell[], isPaired = false):void {
	const open = floor.free.length;
	let turn = 0;
	for (const cell of pieces.length > 0 ? floor.free.sort((a, b) => rank(a) - rank(b)) : []) {
		for (const facing of waysAt(cell)) {
			const piece:Piece = { ...isPaired ? { access: 'front' } : {}, ...pieces[turn % pieces.length]! };
			const out = isPaired ? floor.sizeOf(piece.kind)[1] / 2 + APART : 0;
			turn += Number(open - floor.free.length < open * density && floor.put(piece, [{ cell, facing, nudge: [facing[0] * out, facing[1] * out] }]));
		}
	}
}

/** The modes a group's pieces are arranged by. */
export const MODES = {
	anchored,
	/** Even lines over all the free ground, everything facing on from the way in, its `clearance` apart: desks, tables with their chairs, bays. */
	grid: (floor, group, { into, right } = headOf(floor.space)) => line(floor, group, (cell) => dot(cell, into) * SPAN + dot(cell, right), () => [into]),
	/** Rows facing the space's `focus`, an aisle kept clear straight up to it: all straight, or with the group's `focus` piece put there, straight before it and turned in to it past its ends (all round a small one out on the floor). */
	rows: (floor, group, { into, right, focus } = headOf(floor.space)) => {
		if (group.focus) {
			floor.put(group.focus, floor.spots(group.focus).filter(({ cell }) => keyOf(cell) === keyOf(focus)));
		}
		const reach = group.focus ? floor.sizeOf(group.focus.kind)[0] / 2 : Infinity;
		const toward = ([x, y]:Cell):[number, number] => [focus[0] - x, focus[1] - y];
		floor.keep(floor.free.filter((cell) => dot(toward(cell), right) === 0));
		line(floor, group, (cell) => Math.hypot(...toward(cell)), (cell) => {
			const [on, off] = [dot(toward(cell), into), dot(toward(cell), right)];
			return [Math.abs(on) >= Math.abs(off) - reach ? step([0, 0], into, Math.sign(on) || 1) : step([0, 0], right, Math.sign(off))];
		});
	},
	/** Lines running on from the way in, two back to back, a walkway before each. */
	aisles: (floor, group, { into, right } = headOf(floor.space)) => line(floor, group, (cell) => dot(cell, right) * SPAN + dot(cell, into), () => [right, step([0, 0], right, -1)], true),
} satisfies { [name:string]:Mode };

/** `space` furnished with `furnishing`'s groups in order, the same for the same `seed`. `sizeOf`: the ground a kind takes, across and front to back. */
export function furnish(space:Space, furnishing:Furnishing, seed:number, sizeOf:(kind:string)=>readonly [number, number]):PiecePlacement[] {
	const floor = new Floor(space, seed, sizeOf);
	for (const group of furnishing) {
		floor.group = group;
		(group.mode ?? anchored)(floor, group);
	}
	return floor.placements;
}

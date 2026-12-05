import { seeded } from '../random.js';
import { cellAt, step, type Cell } from './grid.js';
import { planRooms, roomsPlan, type InnerDoor, type RoomPlan, type RoomsSpec } from './room-plan.js';

/**
 * Building plans: a building as glyph tiles and rooms, the same for the same seed.
 *
 * A building (`planBuilding`) is built wing by wing from a recipe, so its rooms give it its shape. The first wing
 * stands on the street; each further one is a room, or a row of them, against a wall of a wing before it, sharing that
 * wall, or over a wing. A wing is a box of floor or any shape cut from one, under a roof or the sky, one room or
 * several. Height is each cell's own (`Cell`): wings whose heights meet nowhere pass over each other, a wing that
 * climbs joins what stands at its foot to what stands at its head, and a door is cut where the floor either side of a
 * wall is level. A game names its kinds of building (`BuildingKind`) and plans one with `planKind`.
 *
 * A shell alone (`planShell`) is a rectangle with up to two corners bitten off, each bite a porch under the roof;
 * rooms are cut into the floor of any shell with `planShellRooms`.
 *
 * Either way the outer cells are walls, with windows evenly along every side.
 */

/** A side of a building as it stands: `north` is -y. */
export type Compass = 'north' | 'east' | 'south' | 'west';

/** A side of a building as it faces: its `front` is the street's, its `left` as seen from there. */
export type WingSide = 'front' | 'right' | 'back' | 'left';

/** The glyphs of a plan's `rows`. `land` is not the building's: what lies there stays. */
export const PLAN_GLYPHS = { wall: '%', window: '+', floor: ',', door: 'D', land: ' ' } as const;

/** What a cell of a wing is, by its place: `x` cells from the wing's left and `y` from its front, of `w` across and `h` back. */
export type WingCells<T> = (x:number, y:number, w:number, h:number)=>T;

/** How far a cell is from the middle of its wing: 0 there, 1 on the round that fills the wing's box. */
export const fromMiddle:WingCells<number> = (x, y, w, h) => Math.hypot(((x + 0.5) / w) * 2 - 1, ((y + 0.5) / h) * 2 - 1);

/** The shape of a round wing: the round that fills its box, solid in the middle out to `core` of the way (0 to 1). */
export const roundWing = (core = 0):WingCells<boolean> => (...at) => fromMiddle(...at) <= 1 && fromMiddle(...at) >= core;

/** A door of a wing: the kind the game makes of it (its plain door when left out), and how many cells wide where its wall is that long (1 when left out). */
export interface WingDoor {
	kind?:string;
	width?:number;
}

/** One wing of a recipe: a room, or a row of them, and how it joins the building so far. */
export interface Wing {
	role:string;
	/** Its box in cells: the least and the most across the front, then the least and the most from front to back. */
	size:readonly [number, number, number, number];
	/** The cells of its box that are its floor, in one piece (`roundWing()`); all of them when left out. */
	shape?:WingCells<boolean>;
	/** How many steps up its floor is: all of it (a room over another), or cell by cell (seats in tiers, a stair and its landings). On the ground when left out. */
	rise?:number | WingCells<number>;
	/** It has no roof: ground within walls, under the sky. */
	isOpen?:boolean;
	/** The rooms it is divided into, a role each from its first door in (`planRooms`), in place of its own. */
	rooms?:readonly string[];
	/** The role of the wing it stands against, the last made of it. Left out, any made so far that has no way in of its own, or the first. */
	attach?:string;
	/** The role of a wing it stands over, within that one's box by its `align`; it still has its door into the wing of `attach`, which reaches its height. */
	over?:string;
	/** The role of a wing it shares a wall with besides: it stands anywhere along a side that puts it there. */
	beside?:string;
	/** The side of that wing it stands on; left out, left, right or back. Only a wing put on a `front` stands out past the first wing's front. */
	side?:WingSide;
	/** Where along that side: flush with its `start` (the left end, or the front end of a left or right side), its `end`, or in the `center`. Any when unset. */
	align?:'start' | 'center' | 'end';
	/** How many of it, all of one size, in a row. Default 1. */
	repeat?:number;
	/** Where a row goes: `out` from the wing it stands against, each on the one before (the default), or `along` that wing's side from its `align`, each against it (rooms off a hall). */
	row?:'out' | 'along';
	/** Its doors by where they lead: `inside`, into the wing it stands against (the one door when left out); `outside`, through its front or else the first outer side round from there; or out through a side. The first wing's lead outside: the entry. */
	doors?:Partial<Record<'inside' | 'outside' | WingSide, WingDoor>>;
}

/** A kind of building a game names (`KindA`): its wings, for the number of rooms asked for when it has `rooms`. */
export interface BuildingKind {
	recipe:readonly Wing[] | ((rooms:number)=>readonly Wing[]);
	/** How many rooms one may be asked to have, the least and the most. */
	rooms?:readonly [number, number];
}

/** What building to plan. */
export interface BuildingSpec {
	seed:number;
	/** The building's name, which its rooms' names start with: `Block` names `BlockBack`. */
	name?:string;
	/** The side its front is on: the street's. Any when unset. */
	facing?:Compass;
	/** The most cells it takes across and down as it stands, walls included. Any number when unset. */
	width?:number;
	depth?:number;
}

/** A building from outside. Every cell is `[x, y]` from its north-west corner: `x` east, `y` south. */
export interface BuildingShell {
	width:number;
	depth:number;
	facing:Compass;
	/** The picture, a string per row from the north, in `PLAN_GLYPHS`: the wings that reach the lowest height any stands at. */
	rows:string[];
	/** The entry. */
	door:Cell;
	windows:Cell[];
	/** The floor within its outer walls. */
	floor:Cell[];
	/** The decks under the roof where a corner is bitten off, each with a post at its outer corner. */
	porch:Cell[];
}

/** A building with its rooms: `rows` has their walls and doors too, and `walls` every wall that stands higher than `rows` shows. */
export interface BuildingPlan extends BuildingShell, RoomPlan {}

/** What shell to plan: `width` by `depth` cells with its walls, 4 or more each way. */
export interface ShellSpec {
	width:number;
	depth:number;
	seed:number;
	facing?:Compass;
	/** How many corners to bite off, 0 to 2, when they fit. By its seed when unset. */
	bites?:number;
}

const { wall: WALL, window: WINDOW, floor: FLOOR, door: DOOR, land: LAND } = PLAN_GLYPHS;

/** The narrowest floor a shell leaves between its walls, in cells. */
const ROOM_MIN = 2;
/** Wall cells to a window, at most. */
const WINDOW_EVERY = 4;
/** The side a building faces by the quarter turns from facing south. */
const TURNS:readonly Compass[] = ['south', 'west', 'north', 'east'];
/** A wing's sides, its front first. */
const WING_SIDES:readonly WingSide[] = ['front', 'right', 'back', 'left'];
/** A step toward each side as a building stands, and as one facing south faces. */
const STEPS:Record<Compass | WingSide, Cell> = { north: [0, -1], east: [1, 0], south: [0, 1], west: [-1, 0], front: [0, 1], right: [1, 0], back: [0, -1], left: [-1, 0] };
/** How far along a side each `align` is. */
const SLIDES = { start: 0, center: 0.5, end: 1 };

/** A wing's box: its north-west cell, and its cells across and down. */
interface Rect {
	x:number;
	y:number;
	w:number;
	h:number;
}

/** A room made of a wing: its box, its floor, the lowest and the highest of it, the side of the wing before it that it stands on, and the place of the wing its door leads into. */
interface Unit {
	wing:Wing;
	rect:Rect;
	cells:Cell[];
	low:number;
	high:number;
	side:WingSide;
	to:number;
}

/** Whole numbers from `min` to `max`, and picks from a list, drawn from `seed`. */
function dice(seed:number):{ int:(min:number, max:number)=>number; pick:<T>(list:readonly T[])=>T } {
	const random = seeded(seed);
	const int = (min:number, max:number):number => min + Math.floor(random() * (max - min + 1));
	return { int, pick: (list) => list[int(0, list.length - 1)]! };
}

/** `cell` a quarter turn on, `turns` times: what faces south then faces west. */
const turned = ([x, y, h]:Cell, turns:number):Cell => (turns === 0 ? cellAt(x, y, h) : turned(cellAt(0 - y, x, h), turns - 1));

/** Cells between two boxes, across and down: none or fewer where one is beside the other. */
const gaps = (a:Rect, b:Rect):[number, number] => [Math.max(a.x - b.x - b.w, b.x - a.x - a.w), Math.max(a.y - b.y - b.h, b.y - a.y - a.h)];

/**
 * Whether two wings stand well by each other: apart, with ground to walk between their walls; sharing a wall (one
 * cell between their boxes); or corner-wise, their walls in one line. Never two walls side by side, nor a gap a
 * cell wide between them.
 */
function isClear(a:Rect, b:Rect):boolean {
	const [lo, hi] = gaps(a, b).sort((one, other) => one - other);
	return hi! > 3 || (lo! > 0 ? lo === 1 : hi === 1);
}

/** A wing in its box, standing on `side` of the wing at `to`: its floor is the cells of its `shape`, each as high as its `rise`. */
function unitOf(wing:Wing, rect:Rect, side:WingSide, to:number):Unit {
	const { x, y, w, h } = rect;
	const local = Array.from({ length: w * h }, (none, i) => [i % w, h - 1 - Math.floor(i / w)] as const).filter(([i, j]) => wing.shape?.(i, j, w, h) ?? true);
	const cells = local.map(([i, j]) => cellAt(x + i, y + h - 1 - j, typeof wing.rise === 'function' ? wing.rise(i, j, w, h) : wing.rise));
	const tall = cells.map((cell) => cell[2] ?? 0);
	return { wing, rect, side, to, cells, low: Math.min(...tall), high: Math.max(...tall) };
}

/** Whether two floors share a wall: a cell of one lies straight across a wall's cell from a cell of the other, level with it. */
function sharesWall(a:readonly Cell[], b:readonly Cell[]):boolean {
	const has = new Set(b.map(String));
	return a.some((cell) => WING_SIDES.some((side) => has.has(String(step(cell, STEPS[side], 2)))));
}

/** A wing's doors as its recipe asks, each by where it leads: the first wing's, and those of one that asks for none, lead outside. */
function doorsOf(wing:Wing, isFirst = false):[keyof NonNullable<Wing['doors']>, WingDoor][] {
	const doors = Object.entries(wing.doors ?? { inside: {} }).filter(([lead]) => !isFirst || lead !== 'inside') as ReturnType<typeof doorsOf>;
	return doors.length > 0 ? doors : [['outside', {}]];
}

/**
 * A picture as it is made, its cells by index, a row of `w` after a row: whether a cell touches a glyph (corner-wise
 * too), the cells of a straight wall with floor a step back from them and `past` a step on (`doorways`), and windows
 * put evenly along each side of the outer wall where `isLit` (`glaze`).
 */
function gridOf(grid:string[], w:number) {
	const all = grid.map((none, i) => i);
	const glyph = (i:number, dx:number, dy:number):string => {
		const [x, y] = [(i % w) + dx, Math.floor(i / w) + dy];
		return x >= 0 && y >= 0 && x < w && y < grid.length / w ? grid[y * w + x]! : LAND;
	};
	const isBoard = (i:number, dx:number, dy:number):boolean => glyph(i, dx, dy) !== FLOOR && glyph(i, dx, dy) !== LAND;
	const doorways = ([dx, dy]:Cell, past:string = LAND):number[] => all.filter((i) => grid[i] === WALL && glyph(i, -dx, -dy) === FLOOR && glyph(i, dx, dy) === past && isBoard(i, dy, dx) && isBoard(i, -dy, -dx));
	const put = (cells:readonly number[], to:string):void => cells.forEach((i) => {
		grid[i] = to;
	});
	return {
		all,
		cell: (i:number):Cell => [i % w, Math.floor(i / w)],
		index: ([x, y]:Cell):number => y * w + x,
		touches: (i:number, what:string):boolean => [-1, 0, 1].some((dy) => [-1, 0, 1].some((dx) => glyph(i, dx, dy) === what)),
		doorways,
		put,
		glaze: (isLit:(wall:number)=>boolean = () => true) => {
			const windows = TURNS.flatMap((side) => {
				const spots = doorways(STEPS[side]).filter(isLit);
				const count = Math.ceil(spots.length / WINDOW_EVERY);
				return Array.from({ length: count }, (none, k) => spots[Math.floor(((k + 0.5) * spots.length) / count)]!);
			});
			put(windows, WINDOW);
			return windows;
		},
		rows: () => Array.from({ length: grid.length / w }, (none, y) => grid.slice(y * w, (y + 1) * w).join('')),
	};
}

/** The shell `spec` asks for: its front door in the outermost wall of the side it faces. */
export function planShell(spec:ShellSpec):BuildingShell {
	const [w, d] = [Math.max(ROOM_MIN + 2, Math.round(spec.width)), Math.max(ROOM_MIN + 2, Math.round(spec.depth))];
	const { int, pick } = dice(spec.seed);
	const facing = spec.facing ?? pick(TURNS);
	const grid = Array<string>(w * d).fill(FLOOR);
	const { all, cell, touches, doorways, put, glaze, rows } = gridOf(grid, w);

	// Corners bitten off, each leaving walls a room fits between.
	const bites = Math.min(spec.bites ?? pick([0, 0, 1, 1, 2]), 2, Math.floor((Math.min(w, d) - ROOM_MIN - 2) / 2));
	const bite = (size:number):number => int(2, Math.max(2, Math.floor((size - ROOM_MIN - 2) / 2)));
	const first = int(0, 3);
	const porch:number[] = [];
	const posts:number[] = [];
	for (const corner of [first, (first + int(1, 3)) % 4].slice(0, bites)) {
		const [bw, bd] = [bite(w), bite(d)];
		const [isEast, isSouth] = [corner % 2 === 1, corner > 1];
		porch.push(...all.filter((i) => (isEast ? i % w >= w - bw : i % w < bw) && (isSouth ? i >= (d - bd) * w : i < bd * w)));
		posts.push((isSouth ? d - 1 : 0) * w + (isEast ? w - 1 : 0));
	}
	put(porch, LAND);
	// Walls: every cell of the footprint that touches what is not.
	put(all.filter((i) => grid[i] !== LAND && touches(i, LAND)), WALL);
	const floor = all.filter((i) => grid[i] === FLOOR);
	const front = pick(doorways(STEPS[facing]).filter((i) => (STEPS[facing][0] === 0 ? [0, d - 1].includes(Math.floor(i / w)) : [0, w - 1].includes(i % w))));
	put([front], DOOR);
	const windows = glaze();
	// A porch is a deck, the roof's corner on a post.
	put(porch, FLOOR);
	put(posts, WALL);
	return { width: w, depth: d, facing, rows: rows(), door: cell(front), windows: windows.map(cell), floor: floor.map(cell), porch: porch.filter((i) => !posts.includes(i)).map(cell) };
}

/** `shell` with rooms cut into its floor (`planRooms`), from its door. */
export function planShellRooms(shell:BuildingShell, spec:Pick<RoomsSpec, 'roles' | 'seed' | 'name'>):BuildingPlan {
	const plan = planRooms({ ...spec, floor: shell.floor, entry: shell.door, windows: shell.windows });
	const rows = shell.rows.map((row) => [...row]);
	plan.walls.forEach(([x, y]) => {
		rows[y]![x] = WALL;
	});
	plan.doors.forEach(({ at: [x, y] }) => {
		rows[y]![x] = DOOR;
	});
	return { ...shell, ...plan, rows: rows.map((row) => row.join('')) };
}

/** The building `recipe` makes: every wing that fits, in its order. */
export function planBuilding(recipe:readonly Wing[], spec:BuildingSpec):BuildingPlan {
	const { int, pick } = dice(spec.seed);
	const facing = spec.facing ?? pick(TURNS);
	const turns = TURNS.indexOf(facing);
	// Wings are put as for a building facing south, then turned to face as this one does.
	const most = [(spec.width ?? Infinity) - 2, (spec.depth ?? Infinity) - 2];
	const [mostW, mostD] = turns % 2 === 1 ? [most[1]!, most[0]!] : [most[0]!, most[1]!];
	const span = (rects:Rect[], from:(rect:Rect)=>number, size:(rect:Rect)=>number):number => Math.max(...rects.map((rect) => from(rect) + size(rect))) - Math.min(...rects.map(from));
	const units:Unit[] = [];
	for (const wing of recipe) {
		const [w, h] = [Math.min(mostW, int(wing.size[0], wing.size[1])), Math.min(mostD, int(wing.size[2], wing.size[3]))];
		for (let k = 0; k < (wing.repeat ?? 1); k++) {
			const last = units.at(-1);
			if (!last) {
				units.push(unitOf(wing, { x: 0, y: 0, w, h }, wing.side ?? 'right', -1));
				continue;
			}
			const roles = units.map((unit) => unit.wing.role);
			const upon = wing.over === undefined ? undefined : units[roles.lastIndexOf(wing.over)];
			const against = wing.attach ? [roles.lastIndexOf(wing.attach)] : units.flatMap((unit, i) => (i === 0 || doorsOf(unit.wing).every(([lead]) => lead === 'inside') ? [i] : []));
			const sides:readonly WingSide[] = upon || wing.side ? [wing.side ?? 'right'] : ['left', 'right', 'back'];
			// A row goes on from its last: out from it, or along the side it stands on, from that side's start or from its end.
			const [bx, by] = STEPS[wing.row !== 'along' ? last.side : (STEPS[last.side][0] ? ['back', 'front'] as const : ['right', 'left'] as const)[wing.align === 'end' ? 1 : 0]];
			// Else a wing stands in the box of the one it is over, or against the one asked for: at the ends and the middle of a side, or anywhere along it to be beside another.
			const spots = (k > 0
				? [unitOf(wing, { ...last.rect, x: last.rect.x + bx * (w + 1), y: last.rect.y + by * (h + 1) }, last.side, wing.row === 'along' ? last.to : units.length - 1)]
				: against.filter((to) => to >= 0 && (upon || wing.over === undefined)).flatMap((to) => sides.flatMap((side) => {
					const [on, [sx, sy]] = upon ? [upon.rect, [0, 0] as Cell] : [units[to]!.rect, STEPS[side]];
					const offsets = wing.beside && !upon
						? Array.from({ length: (sx ? on.h + h : on.w + w) - 1 }, (none, n) => [n + 1 - w, n + 1 - h])
						: (wing.align ? [SLIDES[wing.align]] : Object.values(SLIDES)).map((slide) => [Math.round((on.w - w) * slide), Math.round((on.h - h) * (1 - slide))]);
					return offsets.map(([ox, oy]) => unitOf(wing, { x: sx > 0 ? on.x + on.w + 1 : sx < 0 ? on.x - w - 1 : on.x + ox!, y: sy > 0 ? on.y + on.h + 1 : sy < 0 ? on.y - h - 1 : on.y + oy!, w, h }, side, to));
				}))
			).filter(({ rect, cells, low, high, side, to }) => {
				const rects = [...units.map((unit) => unit.rect), rect];
				const isBehind = side === 'front' || rect.y + rect.h <= units[0]!.rect.y + units[0]!.rect.h;
				const isFree = units.every((unit) => unit.low > high || low > unit.high || isClear(rect, unit.rect));
				const isBeside = !wing.beside || units.some((unit) => unit.wing.role === wing.beside && sharesWall(cells, unit.cells));
				return isBehind && isFree && isBeside && sharesWall(cells, units[to]!.cells) && span(rects, (one) => one.x, (one) => one.w) <= mostW && span(rects, (one) => one.y, (one) => one.h) <= mostD;
			});
			if (spots.length === 0) {
				break;
			}
			units.push(pick(spots));
		}
	}

	// Every floor turned, and counted from the north-west corner of them all, a wall's cell out.
	const turnedTo = units.map(({ cells }) => cells.map((one) => turned(one, turns)));
	const [xs, ys] = [turnedTo.flat().map(([x]) => x), turnedTo.flat().map(([, y]) => y)];
	const [x0, y0] = [Math.min(...xs) - 1, Math.min(...ys) - 1];
	const [width, depth] = [Math.max(...xs) - x0 + 2, Math.max(...ys) - y0 + 2];
	const floors = turnedTo.map((cells) => cells.map(([x, y, h]) => cellAt(x - x0, y - y0, h)).sort((a, b) => a[1] - b[1] || a[0] - b[0]));
	const cellOf = (i:number, h:number):Cell => cellAt(i % width, Math.floor(i / width), h);
	const doors:InnerDoor[][] = units.map(() => []);
	const [windows, walls]:Cell[][] = [[], []];
	const heights = [...new Set(units.map(({ low }) => low))].sort((a, b) => a - b);
	// A picture at each height a wing stands at, of the wings that reach it: there they meet in walls and doors. The lowest is the plan's.
	const ground = heights.map((height, nth) => {
		const grid = Array<string>(width * depth).fill(LAND);
		const picture = gridOf(grid, width);
		const { all, index, touches, doorways, put, glaze } = picture;
		const here = new Map(units.flatMap(({ low, high }, i) => (low <= height && height <= high ? floors[i]! : []).map((one):[number, number[]] => [index(one), [i, one[2] ?? 0]])));
		const owner = (i:number):number | undefined => here.get(i)?.[0];
		const tall = (i:number):number | undefined => here.get(i)?.[1];
		put([...here.keys()], FLOOR);
		put(all.filter((i) => grid[i] === LAND && touches(i, FLOOR)), WALL);
		// Land the walls close in is solid: no way out leads there.
		const out = all.filter((i) => grid[i] === LAND && (i < width || i >= grid.length - width || i % width === 0 || (i + 1) % width === 0));
		for (const i of out) {
			out.push(...[i - 1, i + 1, i - width, i + width].filter((to) => grid[to] === LAND && !out.includes(to)));
		}
		put(all.filter((i) => grid[i] === LAND && !out.includes(i)), WALL);
		// A door of wing `i`: cells in a row in the first straight wall, of `sides`, between its floor and the floor of `past` level with it, or the land by the lowest of its own (`past` -1).
		const cut = (i:number, past:number, sides:readonly WingSide[], { kind, width: wide = 1 }:WingDoor):InnerDoor[] => {
			for (const side of sides) {
				const way = turned(STEPS[side], turns);
				const [on, along] = [way[0] + way[1] * width, Math.abs(way[1] + way[0] * width)];
				const reach = doorways(way, past < 0 ? LAND : FLOOR).filter((wall) => owner(wall - on) === i && (owner(wall + on) ?? -1) === past);
				const fit = reach.filter((wall) => tall(wall - on) === (past < 0 ? Math.min(...reach.map((one) => tall(one - on)!)) : tall(wall + on)));
				const run = (from:number, n:number):number[] => Array.from({ length: n }, (none, k) => from + k * along);
				for (let n = wide; n > 0; n--) {
					const starts = fit.filter((from) => run(from, n).every((wall) => fit.includes(wall)));
					if (starts.length > 0) {
						const cells = run(pick(starts), n);
						put(cells, DOOR);
						return cells.map((wall):InnerDoor => ({ at: cellOf(wall, tall(wall - on)!), step: step([0, 0], way, -1), ...kind ? { kind } : {} }));
					}
				}
			}
			return [];
		};
		// Each door is cut at the lowest height both its wings reach.
		units.forEach(({ wing, to, low }, i) => doorsOf(wing, i === 0).forEach(([lead, door]) => {
			const past = lead === 'inside' ? to : -1;
			doors[i]!.push(...(Math.max(low, units[past]?.low ?? low) === height ? cut(i, past, lead === 'inside' || lead === 'outside' ? WING_SIDES : [lead], door) : []));
		}));
		const inside = (wall:number):number => [1, -1, width, -width].map((to) => wall + to).find((to) => here.has(to))!;
		windows.push(...glaze((wall) => !units[owner(inside(wall))!]!.wing.isOpen).map((wall) => cellOf(wall, Math.max(height, tall(inside(wall))!))));
		walls.push(...all.filter((i) => grid[i] === WALL && (nth > 0 || !touches(i, LAND))).map((i) => cellOf(i, height)));
		return picture;
	})[0]!;

	// Rooms: a wing of rooms is divided from its first door, with no wall ending at a door or a window.
	const parts = units.map(({ wing, low }, i) => {
		const entry = doors[i]![0];
		const cut = wing.rooms && entry ? planRooms({ floor: floors[i]!, entry: entry.at, roles: wing.rooms, seed: spec.seed + i, windows: [...windows, ...doors.flat().map(({ at }) => at)] }) : undefined;
		if (cut && low === heights[0]) {
			ground.put(cut.walls.map(ground.index), WALL);
			ground.put(cut.doors.slice(1).map(({ at }) => ground.index(at)), DOOR);
		}
		const rooms = (cut?.rooms ?? [{ role: wing.role, cells: floors[i]! }]).map(({ role, cells }) => ({ role, cells, ...wing.isOpen ? { isOpen: true } : {} }));
		return { rooms, walls: cut?.walls ?? [], doors: cut?.doors.slice(1) ?? [] };
	});
	const plan = roomsPlan(parts.flatMap((part) => part.rooms), [...doors.flat(), ...parts.flatMap((part) => part.doors)], [...walls, ...parts.flatMap((part) => part.walls)], { name: spec.name, windows });
	return { width, depth, facing, rows: ground.rows(), door: plan.doors[0]!.at, windows, floor: floors.flat(), porch: [], ...plan };
}

/** A building of `kind`: with `rooms` rooms, within what its kind allows, or as many of them as fit. */
export function planKind(kind:BuildingKind, spec:BuildingSpec & { rooms?:number }):BuildingPlan {
	const [least, most] = kind.rooms ?? [1, 1];
	const rooms = Math.max(least, Math.min(most, spec.rooms ?? dice(spec.seed).int(least, most)));
	const plan = planBuilding(typeof kind.recipe === 'function' ? kind.recipe(rooms) : kind.recipe, spec);
	// With fewer rooms than asked for, it is planned as one of that many: a kind's rooms may differ by their number.
	return kind.rooms && plan.rooms.length < rooms && plan.rooms.length >= least ? planKind(kind, { ...spec, rooms: plan.rooms.length }) : plan;
}

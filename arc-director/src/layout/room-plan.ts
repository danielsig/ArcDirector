import { seeded } from '../random.js';
import { step, STEPS, type Cell } from './grid.js';
import { range } from '../utils/collections.js';
import { upperFirst } from '../text.js';

/**
 * Room plans: any walkable ground (a building's inside, a cave, a ship's deck) divided into rooms, the same for the
 * same seed.
 *
 * A wall takes a cell. The biggest room that can be is cut by a straight wall from one side of it to the other, along
 * the line that leaves the two squarest parts and ends at no window or door, and a door is set in each new wall. Every
 * cut makes one room and one door more, so every room is reached from the way in. A room asked to be `beside`
 * another shares a wall with it: the cuts are drawn again, each time more by chance (which room, which wall), until it
 * does or a few have failed.
 */

/** What to divide into rooms. */
export interface RoomsSpec {
	/** The ground, in one piece: every cell to stand on, without the walls round it. */
	floor:readonly Cell[];
	/** The way in: the cell beside the floor it is entered from (a front door, a cave's mouth). */
	entry:Cell;
	/**
	 * A role for each room wanted, from the way in: the first is the room the entry opens into, the last the deepest and
	 * smallest (`['front', 'middle', 'back']`). When fewer rooms fit, the last are left out.
	 */
	roles:readonly string[];
	seed:number;
	/** What each room's name starts with: `Block` names `BlockBack`. */
	name?:string;
	/** Each role by the role its rooms share a wall with, where rooms of both fit (`{ back: 'middle' }`). */
	beside?:{ readonly [name:string]:string };
	/** Cells beside the floor to see out through, or come in through besides the entry: no wall ends at one. */
	windows?:readonly Cell[];
}

/** A door: its cell, at the height of the floor either side, the step through it from the first of its rooms to the second, those rooms (indexes into `rooms`; `-1` is outside), and its kind when it is not the game's plain door. */
export interface RoomDoor {
	at:Cell;
	step:Cell;
	rooms:[number, number];
	kind?:string;
}

/** A door before its rooms are known. */
export type InnerDoor = Omit<RoomDoor, 'rooms'>;

/** A room: its floor, the doors in its walls (shared with the room past each) and the windows beside it. */
export interface Room {
	/** The plan's name and the room's role, numbered from the second of a role: `BlockBack`, `BlockBack2`. */
	name:string;
	role:string;
	cells:Cell[];
	doors:RoomDoor[];
	windows:Cell[];
	/** It has no roof: ground within walls, under the sky. */
	isOpen?:boolean;
}

/** Ground divided into rooms. */
export interface RoomPlan {
	/** The room the entry opens into first, then the others from the way in, the bigger first. */
	rooms:Room[];
	/** The walls built between rooms, a cell each, without their doors. */
	walls:Cell[];
	/** Every door, the entry first. */
	doors:RoomDoor[];
}

/** How wide a room is at the least, both ways, where a wall is built along it. */
const MIN_WIDTH = 2;
/** How many times the cuts are drawn for rooms `beside` others, at the most. */
const TRIES = 20;

/** A wall to build through a room: its cells, the step across it, where its door may be, the rooms either side, and how good it is (lower is better). */
interface Cut {
	room:number[];
	line:number[];
	step:number;
	doorways:number[];
	parts:number[][];
	score:number;
}

/** The rooms `spec` asks for. */
export function planRooms(spec:RoomsSpec):RoomPlan {
	const random = seeded(spec.seed);
	// Cells by index, a row after a row, with a cell to spare round the floor: a cell's neighbors are at `ways`.
	const [x0, y0] = [Math.min(...spec.floor.map(([x]) => x)) - 1, Math.min(...spec.floor.map(([, y]) => y)) - 1];
	const w = Math.max(...spec.floor.map(([x]) => x)) - x0 + 2;
	const index = ([x, y]:Cell):number => (y - y0) * w + x - x0;
	const cells = new Map(spec.floor.map((one) => [index(one), one]));
	const cell = (i:number):Cell => cells.get(i)!;
	const ways = [1, -1, w, -w];
	const floor = [...cells.keys()].sort((a, b) => a - b);
	const entry = index(spec.entry);
	// Where no wall may end: the way in, the windows, and each door as it is cut.
	const ends = [entry, ...(spec.windows ?? []).filter(([x]) => x >= x0 && x < x0 + w).map(index)];
	let open = new Set(ends);

	// The cells of `within` in one piece with `from`.
	const reach = (from:number, within:ReadonlySet<number>):number[] => {
		const found = [from];
		for (const i of found) {
			found.push(...ways.map((to) => i + to).filter((near) => within.has(near) && !found.includes(near)));
		}
		return found;
	};
	// Whether `cells` (of `part`) each lie in a square of `MIN_WIDTH` within it: wide enough to be a room there.
	const square = range(MIN_WIDTH ** 2).map((i) => (i % MIN_WIDTH) + Math.floor(i / MIN_WIDTH) * w);
	const isRoomy = (cells:number[], part:ReadonlySet<number>):boolean => cells.every((i) => square.some((back) => square.every((on) => part.has(i - back + on))));
	// How long a room is to how wide, by the box around it.
	const stretch = (cells:number[]):number => {
		const [xs, ys] = [cells.map((i) => i % w), cells.map((i) => Math.floor(i / w))];
		const [across, down] = [Math.max(...xs) - Math.min(...xs) + 1, Math.max(...ys) - Math.min(...ys) + 1];
		return Math.max(across, down) / Math.min(across, down);
	};
	// The best wall through `room`: straight from side to side, at no window or door, parting it in two that stay roomy along it; the squarer the parts, and the less of it runs along another wall, the better, by chance as far as `luck` goes.
	const cutOf = (room:number[], luck:number):Cut | undefined => {
		const has = new Set(room);
		let best:Cut | undefined;
		for (const step of [1, w]) {
			const on = w + 1 - step;
			for (const start of room.filter((i) => !has.has(i - on))) {
				const line = [start];
				while (has.has(line.at(-1)! + on)) {
					line.push(line.at(-1)! + on);
				}
				const rest = new Set(room.filter((i) => !line.includes(i)));
				const first = new Set(reach([...rest][0] ?? -1, rest));
				const parts = [first, new Set([...rest].filter((i) => !first.has(i)))];
				const [a, b] = [parts[0]!, parts[1]!];
				const isParted = b.size > 0 && reach([...b][0]!, b).length === b.size;
				const isFree = line.every((i) => ways.every((to) => !open.has(i + to)));
				const isWide = parts.every((part) => isRoomy(line.flatMap((i) => [i - step, i + step]).filter((i) => part.has(i)), part));
				const doorways = line.filter((i) => (a.has(i - step) && b.has(i + step)) || (b.has(i - step) && a.has(i + step)));
				const score = Math.max(...parts.map((part) => stretch([...part]))) + random() * luck + 2 * (1 - doorways.length / line.length);
				if (isParted && isFree && isWide && doorways.length > 0 && (!best || score < best.score)) {
					best = { room, line, step, doorways, parts: parts.map((part) => [...part]), score };
				}
			}
		}
		return best;
	};

	// Rooms: the biggest that can be cut is, until there is one for each role; the room the entry opens into first, then
	// the others by how many doors in they are, the bigger first.
	const divide = (luck:number) => {
		open = new Set(ends);
		let rooms = [floor];
		const walls:number[] = [];
		const doors:{ at:number; step:number }[] = [];
		// The biggest first, or by chance as far as `luck` goes.
		const nextCut = ():Cut | undefined => {
			const size = new Map(rooms.map((room) => [room, room.length * (luck > 1 ? 1 + random() * luck : 1)]));
			return rooms.sort((a, b) => size.get(b)! - size.get(a)!).reduce<Cut | undefined>((cut, room) => cut ?? cutOf(room, luck), undefined);
		};
		for (let cut = nextCut(); cut && rooms.length < spec.roles.length; cut = nextCut()) {
			const { room, line, step, doorways, parts } = cut;
			const at = doorways[Math.floor(random() * doorways.length)]!;
			doors.push({ at, step });
			open.add(at);
			walls.push(...line.filter((i) => i !== at));
			rooms = [...rooms.filter((cells) => cells !== room), ...parts];
		}
		const roomAt = (i:number):number => rooms.findIndex((cells) => cells.includes(i));
		const way = ways.findIndex((to) => roomAt(entry + to) >= 0);
		const depth = new Map([[rooms[roomAt(entry + ways[way]!)]!, 0]]);
		for (const [room, deep] of depth) {
			for (const { at, step } of doors) {
				const pair = [rooms[roomAt(at - step)]!, rooms[roomAt(at + step)]!];
				pair.filter((other) => pair.includes(room) && !depth.has(other)).forEach((other) => depth.set(other, deep + 1));
			}
		}
		rooms.sort((a, b) => depth.get(a)! - depth.get(b)! || b.length - a.length);
		// Whether room `a` has a cell straight across a wall from a cell of `b`.
		const isBeside = (a:number[], b:number[]):boolean => a.some((i) => ways.some((to) => b.includes(i + 2 * to) && roomAt(i + to) < 0));
		const ofRole = (role:string):number[][] => rooms.filter((none, k) => spec.roles[k] === role);
		const isKept = Object.entries(spec.beside ?? {}).every(([role, other]) => ofRole(other).length === 0 || ofRole(role).every((room) => ofRole(other).some((by) => isBeside(room, by))));
		return { rooms, walls, doors, way, isKept };
	};
	// Each time drawn more by chance.
	let cut = divide(1);
	for (let tries = 1; !cut.isKept && tries < TRIES; tries++) {
		cut = divide(1 + tries);
	}
	const { rooms, walls, doors, way } = cut;
	const floors = rooms.map((cells) => [...cells].sort((a, b) => a - b).map(cell));
	return roomsPlan(floors.map((one, i) => ({ role: spec.roles[i]!, cells: one })), [{ at: spec.entry, step: STEPS[way]! }, ...doors.map(({ at, step: on }):InnerDoor => ({ at: cell(at), step: on === 1 ? [1, 0] : [0, 1] }))], walls.map(cell), spec);
}

/**
 * Rooms parted already, as a plan: `rooms` are theirs, the entry's first; `doors` are all there are, between them or
 * to the outside, the entry first, and `walls` the walls between them.
 */
export function roomsPlan(rooms:readonly Pick<Room, 'role' | 'cells' | 'isOpen'>[], every:readonly InnerDoor[], walls:readonly Cell[], spec:Pick<RoomsSpec, 'name' | 'windows'>):RoomPlan {
	const roomOf = new Map(rooms.flatMap(({ cells }, i) => cells.map((cell):[string, number] => [String(cell), i])));
	const roomAt = (at:Cell, by:Cell, n = 1):number => roomOf.get(String(step(at, by, n))) ?? -1;
	const doors = every.map((door):RoomDoor => ({ ...door, rooms: [roomAt(door.at, door.step, -1), roomAt(door.at, door.step)] }));
	return {
		walls: [...walls],
		doors,
		rooms: rooms.map((room, i) => {
			const nth = rooms.slice(0, i + 1).filter(({ role }) => role === room.role).length;
			return {
				...room,
				name: `${spec.name ?? ''}${upperFirst(room.role)}${nth > 1 ? nth : ''}`,
				cells: [...room.cells],
				doors: doors.filter((door) => door.rooms.includes(i)),
				windows: (spec.windows ?? []).filter((at) => STEPS.some((by) => roomAt(at, by) === i)),
			};
		}),
	};
}

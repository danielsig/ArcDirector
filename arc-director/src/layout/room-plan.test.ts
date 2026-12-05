import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { seeded } from '../random.js';
import { step, STEPS, type Cell } from './grid.js';
import { planRooms, type RoomPlan, type RoomsSpec } from './room-plan.js';

/** A cave: the cells within three overlapping rounds, entered from the west end of its middle row. */
function cave(seed:number):RoomsSpec {
	const random = seeded(seed);
	const rounds = [0, 1, 2].map((k) => ({ x: 6 + k * 5 + random() * 2, y: 8 + random() * 4, r: 4 + random() * 2 }));
	const floor:Cell[] = [];
	for (let y = 0; y < 24; y++) {
		for (let x = 0; x < 28; x++) {
			if (rounds.some((round) => Math.hypot(x - round.x, y - round.y) <= round.r)) {
				floor.push([x, y]);
			}
		}
	}
	const row = floor.filter(([, y]) => y === Math.round(rounds[0]!.y));
	return { floor, entry: [Math.min(...row.map(([x]) => x)) - 1, row[0]![1]], roles: ['cavern', 'den', 'den', 'larder'], seed, name: 'Cave' };
}

const CAVES = Array.from({ length: 40 }, (none, seed) => cave(seed));
const key = (at:Cell):string => String(at);

/** How many rooms of `plan` are reached from its entry, through doors. */
function reached({ doors }:RoomPlan):number {
	const found = new Set([0]);
	for (let grown = 0; grown < found.size;) {
		grown = found.size;
		doors.filter((door) => door.rooms.some((room) => found.has(room))).forEach((door) => door.rooms.filter((room) => room >= 0).forEach((room) => found.add(room)));
	}
	return found.size;
}

describe('planRooms', () => {
	it('a cave is divided into rooms, each reached from its mouth, the same for the same seed', () => {
		const counts = new Set<number>();
		for (const spec of CAVES) {
			const plan = planRooms(spec);
			assert.deepEqual(planRooms(spec), plan);
			assert.equal(reached(plan), plan.rooms.length);
			assert.equal(plan.doors.length, plan.rooms.length);
			assert.deepEqual(plan.doors[0], { at: spec.entry, step: [1, 0], rooms: [-1, 0] });
			counts.add(plan.rooms.length);
		}
		assert.ok(counts.has(4), `${[...counts]}`);
	});

	it('every cell of a divided floor is in one room, a wall or a door', () => {
		for (const spec of CAVES) {
			const { rooms, walls, doors } = planRooms(spec);
			const taken = [...rooms.flatMap(({ cells }) => cells), ...walls, ...doors.slice(1).map(({ at }) => at)].map(key);
			assert.deepEqual([...taken].sort(), spec.floor.map(key).sort());
		}
	});

	it('each door lists the rooms whose floor lies either side of it, and each room its doors', () => {
		for (const spec of CAVES) {
			const { rooms, doors } = planRooms(spec);
			const roomAt = (at:Cell):number => rooms.findIndex(({ cells }) => cells.some((cell) => key(cell) === key(at)));
			for (const { at, step, rooms: pair } of doors) {
				assert.deepEqual(pair, [roomAt([at[0] - step[0], at[1] - step[1]]), roomAt([at[0] + step[0], at[1] + step[1]])]);
			}
			assert.ok(rooms.every((room, i) => room.doors.length > 0 && room.doors.every((door) => door.rooms.includes(i))));
		}
	});

	it('rooms take their roles from the way in, and are named after them', () => {
		const plan = planRooms({ ...cave(3), roles: ['cavern', 'den', 'den', 'den'] });
		assert.deepEqual(plan.rooms.map(({ name }) => name), ['CaveCavern', 'CaveDen', 'CaveDen2', 'CaveDen3'].slice(0, plan.rooms.length));
		assert.deepEqual(planRooms({ ...cave(3), roles: ['cavern'] }).rooms.map(({ role, cells }) => [role, cells.length]), [['cavern', cave(3).floor.length]]);
	});

	it('no wall ends at a window, and a room lists the windows beside it', () => {
		const floor:Cell[] = Array.from({ length: 63 }, (none, i) => [1 + (i % 9), 1 + Math.floor(i / 9)]);
		const windows:Cell[] = [[2, 0], [4, 0], [6, 0], [8, 0], [2, 8], [4, 8], [6, 8], [8, 8]];
		for (let seed = 0; seed < 30; seed++) {
			const { rooms, walls } = planRooms({ floor, entry: [0, 4], roles: ['a', 'b', 'c', 'd', 'e'], seed, windows });
			assert.ok(rooms.length > 2);
			assert.ok(walls.every(([x, y]) => !windows.some(([wx, wy]) => wx === x && Math.abs(wy - y) === 1)));
			assert.deepEqual(rooms.flatMap((room) => room.windows.map(key)).sort(), windows.map(key).sort());
		}
	});

	it('a room asked to be beside another shares a wall with it', () => {
		// Long and entered in the middle of a long side: left alone, the two rooms past the first mostly stand either side of it.
		const floor:Cell[] = Array.from({ length: 60 }, (none, i) => [1 + (i % 12), 1 + Math.floor(i / 12)]);
		for (let seed = 0; seed < 30; seed++) {
			const { rooms } = planRooms({ floor, entry: [6, 6], roles: ['entry', 'a', 'b'], beside: { b: 'a' }, seed });
			const roomAt = (at:Cell):number => rooms.findIndex(({ cells }) => cells.some((cell) => key(cell) === key(at)));
			assert.equal(rooms.length, 3);
			assert.ok(rooms[2]!.cells.some((at) => STEPS.some((by) => roomAt(step(at, by)) < 0 && roomAt(step(at, by, 2)) === 1)), `seed ${seed}`);
		}
	});
});

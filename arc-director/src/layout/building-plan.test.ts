import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fromMiddle, PLAN_GLYPHS, planBuilding, planKind, planShell, planShellRooms, roundWing, type BuildingKind, type BuildingPlan, type Compass, type Wing } from './building-plan.js';
import type { Cell } from './grid.js';

const SIDES:readonly Compass[] = ['north', 'east', 'south', 'west'];
const STEP:Record<Compass, Cell> = { north: [0, -1], east: [1, 0], south: [0, 1], west: [-1, 0] };

/** A core with rooms against any wall. */
const LOOSE:Wing[] = [{ role: 'core', size: [3, 5, 3, 5] }, { role: 'side', size: [2, 4, 2, 4] }, { role: 'side', size: [2, 3, 2, 3] }, { role: 'nook', size: [2, 2, 2, 2] }];
/** A core, and a long row of units beside it, flush with its front, each with a way in of its own and no other door. */
const ROW:Wing[] = [{ role: 'core', size: [3, 4, 3, 4] }, { role: 'unit', size: [3, 3, 3, 4], attach: 'core', side: 'right', align: 'start', repeat: 8, doors: { outside: {} } }];
/** A hall with a wide way in, units along both its sides behind doors of their own kind, and a wing of rooms at its back. */
const UNITS:Wing = { role: 'unit', size: [3, 3, 3, 3], attach: 'hall', align: 'start', repeat: 4, row: 'along', doors: { inside: { kind: 'bars' } } };
const HALL:Wing[] = [{ role: 'hall', size: [2, 2, 11, 11], doors: { front: { kind: 'wide', width: 2 } } }, { ...UNITS, side: 'left' }, { ...UNITS, side: 'right' }, { role: 'block', size: [7, 7, 6, 6], attach: 'hall', side: 'back', rooms: ['a', 'b', 'c'] }];
/** A round yard under the sky, stepping up from its middle but level on the way in; behind it a round wing with a solid middle, and behind that a wing of two arms. */
const ROUND:Wing[] = [
	{ role: 'yard', size: [9, 9, 9, 9], shape: roundWing(), isOpen: true, rise: (x, y, w, h) => (x === 4 ? 0 : Math.floor(fromMiddle(x, y, w, h) * 3)) },
	{ role: 'ring', size: [7, 7, 7, 7], shape: roundWing(0.4), attach: 'yard', side: 'back' },
	{ role: 'arms', size: [5, 5, 5, 5], shape: (x, y) => x < 2 || y < 2, attach: 'ring', side: 'back' },
];
/** Rooms over rooms: the steps beside the first climb to a landing and on, to the height of the rooms above. */
const CLIMB = [[1, 0], [2, 0], [2, 4], [3, 4]];
const STACK:Wing[] = [
	{ role: 'core', size: [5, 5, 4, 4] },
	{ role: 'side', size: [3, 3, 4, 4], attach: 'core', side: 'right', align: 'start' },
	{ role: 'steps', size: [2, 2, 4, 4], attach: 'core', side: 'left', align: 'start', rise: (x, y) => CLIMB[y]![x]! },
	{ role: 'upper', size: [5, 5, 4, 4], over: 'core', rise: 4, attach: 'steps' },
	{ role: 'upper', size: [3, 3, 4, 4], over: 'side', rise: 4, attach: 'upper' },
];
const RECIPES = [LOOSE, ROW, HALL];
const PLANS:BuildingPlan[] = Array.from({ length: 240 }, (none, seed) => planBuilding(RECIPES[seed % 3]!, { seed, name: 'X' }));
const SHELLS:BuildingPlan[] = Array.from({ length: 240 }, (none, seed) => planShellRooms(planShell({ width: 4 + (seed % 9), depth: 4 + (Math.floor(seed / 9) % 8), seed }), { seed, roles: ['a', 'b', 'c', 'd', 'e'] }));
const ALL = [...PLANS, ...SHELLS];

const key = (at:Cell):string => String(at);
const glyphAt = ({ rows }:BuildingPlan, x:number, y:number):string => rows[y]?.[x] ?? PLAN_GLYPHS.land;
const heightOf = (at:Cell):number => at[2] ?? 0;

describe('planBuilding', () => {
	it('a building plan is the same for the same seed, and another for another', () => {
		assert.deepEqual(planBuilding(LOOSE, { seed: 7 }), planBuilding(LOOSE, { seed: 7 }));
		assert.ok(new Set(Array.from({ length: 20 }, (none, seed) => planBuilding(LOOSE, { seed }).rows.join('\n'))).size > 15);
		assert.ok(new Set(Array.from({ length: 20 }, (none, seed) => SHELLS[seed * 10 + 9]!.rows.join('\n'))).size > 10);
	});

	it('every room is reached from outside, through doors, and each door lists the rooms either side of it', () => {
		for (const plan of ALL) {
			const { rooms, doors, door } = plan;
			assert.deepEqual(doors[0]!.at, door);
			assert.deepEqual(doors[0]!.rooms, [-1, 0]);
			const roomAt = (at:Cell):number => rooms.findIndex(({ cells }) => cells.some((cell) => key(cell) === key(at)));
			for (const { at, step, rooms: pair } of doors) {
				assert.equal(glyphAt(plan, at[0], at[1]), PLAN_GLYPHS.door);
				assert.deepEqual(pair, [roomAt([at[0] - step[0], at[1] - step[1]]), roomAt([at[0] + step[0], at[1] + step[1]])]);
			}
			const reached = new Set([-1]);
			for (let grown = 0; grown < reached.size;) {
				grown = reached.size;
				doors.filter(({ rooms: pair }) => pair.some((room) => reached.has(room))).forEach(({ rooms: pair }) => pair.forEach((room) => reached.add(room)));
			}
			assert.equal(reached.size, rooms.length + 1, plan.rows.join('\n'));
			assert.ok(rooms.every((room, i) => room.doors.length > 0 && room.doors.every((one) => one.rooms.includes(i))));
		}
	});

	it('no room is narrower than two cells anywhere, and every floor cell within the walls is in one room', () => {
		for (const { rows, rooms, porch, floor, walls, doors } of ALL) {
			const all = rooms.flatMap(({ cells }) => cells.map(key));
			assert.equal(new Set(all).size, all.length);
			assert.equal(all.length + porch.length, rows.join('').split(PLAN_GLYPHS.floor).length - 1);
			const cut = [...walls, ...doors.map(({ at }) => at)].map(key).filter((at) => floor.some((cell) => key(cell) === at));
			assert.deepEqual([...all, ...cut].sort(), floor.map(key).sort());
			for (const { cells } of rooms) {
				const has = new Set(cells.map(key));
				const isSquare = (x:number, y:number):boolean => [[0, 0], [1, 0], [0, 1], [1, 1]].every(([dx, dy]) => has.has(key([x + dx!, y + dy!])));
				assert.ok(cells.every(([x, y]) => [[0, 0], [1, 0], [0, 1], [1, 1]].some(([dx, dy]) => isSquare(x - dx!, y - dy!))), rows.join('\n'));
			}
		}
	});

	it('every door and window is in a straight wall, with floor or land on both sides', () => {
		for (const plan of ALL) {
			const isWall = (x:number, y:number):boolean => glyphAt(plan, x, y) !== PLAN_GLYPHS.floor && glyphAt(plan, x, y) !== PLAN_GLYPHS.land;
			assert.ok(plan.walls.every(([x, y]) => glyphAt(plan, x, y) === PLAN_GLYPHS.wall));
			for (const [x, y] of [...plan.doors.map((door) => door.at), ...plan.windows]) {
				const [alongX, alongY] = [isWall(x - 1, y) && isWall(x + 1, y), isWall(x, y - 1) && isWall(x, y + 1)];
				const [clearX, clearY] = [!isWall(x - 1, y) && !isWall(x + 1, y), !isWall(x, y - 1) && !isWall(x, y + 1)];
				assert.ok((alongX && clearY) || (alongY && clearX), `${x},${y}\n${plan.rows.join('\n')}`);
			}
		}
	});

	it('a building faces the side asked for: its entry opens that way, in the outermost wall unless a wing is put on a front', () => {
		for (const facing of SIDES) {
			for (let seed = 0; seed < 30; seed++) {
				const [dx, dy] = STEP[facing];
				for (const plan of [planBuilding(LOOSE, { seed, facing }), planBuilding(ROW, { seed, facing }), { ...planShell({ width: 10, depth: 8, seed, facing }), doors: [] }]) {
					const [x, y] = plan.door;
					assert.ok(x + dx < 0 || x + dx >= plan.width || y + dy < 0 || y + dy >= plan.depth, plan.rows.join('\n'));
				}
			}
		}
	});

	it('a row is as many units as asked for, in a line, each with a way in of its own on the front', () => {
		for (let seed = 0; seed < 30; seed++) {
			const { rooms, doors, width, depth } = planBuilding(ROW, { seed, facing: 'south' });
			assert.deepEqual(rooms.map(({ name }) => name), ['Core', 'Unit', ...[2, 3, 4, 5, 6, 7, 8].map((n) => `Unit${n}`)]);
			assert.ok(width > 30 && depth <= 6);
			assert.ok(doors.every(({ at, rooms: pair }) => pair.includes(-1) && at[1] === depth - 1));
		}
		assert.equal(planBuilding(ROW, { seed: 1, width: 20 }).rooms.length < 9, true);
	});

	it('units stand along both sides of a hall, as many as fit, each with a door of its kind into it, behind a wide way in; a wing is divided into rooms', () => {
		for (let seed = 0; seed < 30; seed++) {
			const { rooms, doors, depth } = planBuilding(HALL, { seed, facing: 'south' });
			assert.deepEqual(rooms.map(({ role }) => role), ['hall', ...Array<string>(6).fill('unit'), 'a', 'b', 'c']);
			assert.deepEqual(doors.filter(({ kind }) => kind === 'bars').map((door) => door.rooms), [1, 2, 3, 4, 5, 6].map((unit) => [0, unit]));
			assert.deepEqual(doors.filter(({ kind }) => kind === 'wide').map(({ at, rooms: pair }) => [at[1], ...pair]), [[depth - 1, -1, 0], [depth - 1, -1, 0]]);
		}
	});

	it('a wing takes any shape, stands under the sky, and steps up cell by cell; land its walls close in is solid', () => {
		for (let seed = 0; seed < 30; seed++) {
			const plan = planBuilding(ROUND, { seed, facing: 'south' });
			const [yard, ring, arms] = plan.rooms;
			assert.ok(yard!.isOpen && yard!.windows.length === 0 && !ring!.isOpen && ring!.windows.length > 0);
			assert.deepEqual([yard!.cells.length, arms!.cells.length, ...new Set(yard!.cells.map(heightOf))].sort(), [0, 1, 16, 2, 69]);
			assert.deepEqual(plan.doors.map(({ at, rooms }) => [heightOf(at), ...rooms]), [[0, -1, 0], [0, 0, 1], [0, 1, 2]]);
			const middle = [0, 1].map((n) => ring!.cells.reduce((sum, cell) => sum + cell[n]!, 0) / ring!.cells.length);
			assert.ok(glyphAt(plan, middle[0]!, middle[1]!) === PLAN_GLYPHS.wall && plan.rows.at(-1)!.startsWith(PLAN_GLYPHS.land));
		}
	});

	it('a wing stands beside the wing asked for, sharing a wall with it', () => {
		const recipe:Wing[] = [{ role: 'core', size: [5, 5, 4, 4] }, { role: 'a', size: [3, 3, 3, 3], attach: 'core', side: 'right', align: 'end' }, { role: 'b', size: [4, 4, 3, 3], attach: 'core', beside: 'a' }];
		for (let seed = 0; seed < 30; seed++) {
			const { rooms: [, a, b], doors } = planBuilding(recipe, { seed });
			assert.ok(b!.cells.some(([x, y]) => a!.cells.some((cell) => Math.abs(cell[0] - x) + Math.abs(cell[1] - y) === 2 && (cell[0] === x || cell[1] === y))));
			assert.deepEqual(doors.map((door) => door.rooms), [[-1, 0], [0, 1], [0, 2]]);
		}
	});

	it('rooms stand over rooms, reached by steps with a landing: a cell has its height, and a door joins floor of its own', () => {
		for (const facing of SIDES) {
			const plan = planBuilding(STACK, { seed: 3, facing });
			const [core, side, steps, upper, last] = plan.rooms;
			assert.deepEqual([upper!.cells, last!.cells], [core!.cells, side!.cells].map((cells) => cells.map(([x, y]) => [x, y, 4])));
			assert.deepEqual(steps!.cells.map(heightOf).sort(), [0, 0, 1, 2, 2, 3, 4, 4]);
			assert.deepEqual(plan.doors.map(({ at, rooms }) => [heightOf(at), ...rooms]), [[0, -1, 0], [0, 0, 1], [0, 0, 2], [4, 2, 3], [4, 3, 4]]);
			assert.equal(plan.rows.join('').split(PLAN_GLYPHS.floor).length - 1, core!.cells.length + side!.cells.length + steps!.cells.length);
			assert.ok(plan.walls.some((at) => heightOf(at) === 4) && upper!.windows.length > 0 && upper!.windows.every((at) => heightOf(at) === 4));
		}
	});

	it('a building stays within the cells it is given, and a kind has as many rooms as asked for, within its own', () => {
		const kind:BuildingKind = { rooms: [2, 4], recipe: (rooms) => LOOSE.slice(0, rooms) };
		for (let seed = 0; seed < 40; seed++) {
			const { width, depth } = planBuilding(LOOSE, { seed, width: 9, depth: 8 });
			assert.ok(width <= 9 && depth <= 8);
			assert.deepEqual([1, 3, 9].map((rooms) => planKind(kind, { seed, rooms }).rooms.length), [2, 3, 4]);
			assert.ok([2, 3, 4].includes(planKind(kind, { seed }).rooms.length));
		}
	});

	it('more wings make a bigger building of another shape', () => {
		const built = [1, 2, 3, 4].map((rooms) => Array.from({ length: 60 }, (none, seed) => planBuilding(LOOSE.slice(0, rooms), { seed })));
		const mean = built.map((plans) => plans.reduce((sum, { floor }) => sum + floor.length, 0) / plans.length);
		assert.deepEqual([...mean].sort((a, b) => a - b), mean);
		// One room is a box; with three, most are not.
		const isBox = ({ rows }:BuildingPlan):boolean => !rows.join('').includes(PLAN_GLYPHS.land);
		assert.ok(built[0]!.every(isBox));
		assert.ok(built[2]!.filter(isBox).length < 20);
	});

	it('rooms are cut into a shell without changing it, and corners bitten off a shell big enough leave a porch', () => {
		const shell = planShell({ width: 12, depth: 10, seed: 5, bites: 0 });
		const plan = planShellRooms(shell, { seed: 9, name: 'X', roles: ['a', 'b', 'c', 'c', 'd'] });
		const { wall, door, floor } = PLAN_GLYPHS;
		plan.rows.forEach((row, y) => [...row].forEach((glyph, x) => assert.ok(glyph === shell.rows[y]![x] || (shell.rows[y]![x] === floor && (glyph === wall || glyph === door)))));
		assert.deepEqual(plan.rooms.map(({ name }) => name), ['XA', 'XB', 'XC', 'XC2', 'XD']);
		assert.deepEqual(plan.rooms.flatMap(({ windows }) => windows.map(key)).sort(), shell.windows.map(key).sort());
		assert.ok(SHELLS.some(({ porch }) => porch.length > 0) && SHELLS.some(({ porch }) => porch.length === 0));
		assert.equal(planShell({ width: 5, depth: 9, seed: 1, bites: 2 }).porch.length, 0);
	});
});

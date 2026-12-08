import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planKind, planShell } from 'arc-director';
import { range } from 'arc-director/utils';
import { BUILDING_KINDS, homeRoles, planHomeRooms } from './building-kinds';

test('a cottage has the rooms asked for, the roles of that many, named after it', () => {
	for (let seed = 0; seed < 60; seed++) {
		for (const rooms of [1, 2, 3, 4, 5]) {
			const plan = planKind(BUILDING_KINDS.Cottage, { seed, rooms, name: 'Hut' });
			assert.deepEqual(plan.rooms.map(({ role }) => role), homeRoles(rooms));
		}
		// Short of cells, it has fewer rooms, and their roles.
		const small = planKind(BUILDING_KINDS.Cottage, { seed, rooms: 5, width: 9, depth: 8 });
		assert.ok(small.width <= 9 && small.depth <= 8);
		assert.deepEqual(small.rooms.map(({ role }) => role), homeRoles(small.rooms.length));
	}
	assert.deepEqual(planKind(BUILDING_KINDS.Cottage, { seed: 2, rooms: 5, name: 'Hut' }).rooms.map(({ name }) => name), ['HutHall', 'HutKitchen', 'HutBedroom', 'HutBedroom2', 'HutStoreroom']);
	assert.ok(new Set(range(60).map((seed) => planKind(BUILDING_KINDS.Cottage, { seed }).rooms.length)).size === 5);
});

test('a keep has its hall, a tower either side at the back, and its chapel behind', () => {
	for (let seed = 0; seed < 40; seed++) {
		const { rooms, doors } = planKind(BUILDING_KINDS.Keep, { seed, name: 'Keep', facing: 'south' });
		assert.deepEqual(rooms.map(({ name }) => name), ['KeepHall', 'KeepTower', 'KeepTower2', 'KeepChapel']);
		const [hall, west, east, chapel] = rooms.map(({ cells }) => cells[0]!);
		assert.ok(west![0] < hall![0] && east![0] > hall![0] && west![1] === hall![1] && east![1] === hall![1] && chapel![1] < hall![1]);
		assert.ok(doors.slice(1).every((door) => door.rooms.includes(0)));
	}
});

test('a home\'s rooms are cut into a shell, as many as fit, with the roles of that many', () => {
	const counts = new Set<number>();
	for (let seed = 0; seed < 120; seed++) {
		const { rooms } = planHomeRooms(planShell({ width: 5 + (seed % 8), depth: 5 + (seed % 5), seed }), { seed, name: 'Hut' });
		assert.deepEqual(rooms.map(({ role }) => role), homeRoles(rooms.length));
		counts.add(rooms.length);
	}
	assert.deepEqual([...counts].sort(), [1, 2, 3, 4, 5]);
	assert.deepEqual(planHomeRooms(planShell({ width: 7, depth: 6, seed: 0 }), { seed: 0, rooms: 5 }).rooms.map(({ role }) => role).slice(1), ['bedroom']);
});

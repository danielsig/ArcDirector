import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { showNamingText } from '../character/text-with-ids.js';
import { ArcDirector } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import { Axes } from './axes.js';
import type { HostWorld, Vec } from './world-types.js';
import type { Worldbuilding } from './worldbuilding-types.js';

/** Open ground with a Hut whose walls ring [10, 0, 0], two paces out, a Chest inside, and a door on its west side while `door.open`. */
function hutWorld(door:{ open:boolean }):HostWorld<string> {
	const isWall = ([x, , z]:Vec):boolean => Math.max(Math.abs(x - 10), Math.abs(z)) === 2 && !(door.open && x === 8 && z === 0);
	const at:{ [id:string]:Vec } = { Player: [0, 0, 0], Hut: [10, 0, 0], Chest: [10, 0, 1] };
	return {
		find: (id) => (at[id] || id === 'Gamemaster' ? id : undefined),
		geometry: { axes: Axes.ThreeJS, getPose: (id) => (at[id] ? { point: at[id] } : undefined) },
		routes: {
			getNeighbors: ([x, y, z]) => [[x + 1, y, z], [x - 1, y, z], [x, y, z + 1], [x, y, z - 1]].filter(([nx, , nz]) => Math.abs(nx) <= 20 && Math.abs(nz) <= 20),
			getPassage: (who, from, to) => (isWall(to) ? undefined : {}),
			steerToward: () => true,
			stop: () => {},
		},
	};
}

/** A gamemaster looking from the Player over the Hut, a house of 3 by 3 cells, and its `rooms` (HutHall). */
function builder(door:{ open:boolean }, rooms:readonly string[] = ['HutHall']):{ director:ArcDirector<string>; told:string[] } {
	const host:Worldbuilding<string> = {
		getPlaces: () => [{ id: 'Hut', kind: 'house', width: 3, depth: 3 }],
		getGroundPlace: (name) => (rooms.includes(name) ? { point: [10, 0, 0], width: 3, depth: 3 } : undefined),
		getGroundPlaces: () => [...rooms],
	};
	const director = new ArcDirector<string>()
		.withWorld(hutWorld(door))
		.withWorldbuilding(host)
		.withReachability()
		.withVerbs((v) => v.addStock())
		.addCharacter('Player', { kit: { verbs: ['wait'] } })
		.addGamemaster('Gamemaster', { vantage: 'Player' });
	const told:string[] = [];
	director.gamemaster('Gamemaster')!.tell = (event) => {
		told.push(showNamingText(event.text, (id) => id));
	};
	return { director, told };
}

describe('ReachabilityFeature', () => {
	it('tells a builder whom it looks from has no way into a place it walled in, once while it stays so', () => {
		const door = { open: false };
		const { director, told } = builder(door);
		const reach = director.getReachability()!;
		const gamemaster = director.gamemaster('Gamemaster')!;
		reach.buildEnded(gamemaster);
		reach.buildEnded(gamemaster);
		assert.deepEqual(told, ['Player has no way to Hut, HutHall'], 'its places with a size and its rooms; said once');
		door.open = true;
		reach.buildEnded(gamemaster);
		door.open = false;
		reach.buildEnded(gamemaster);
		assert.equal(told.length, 2, 'said again once a door had mended it and it was walled in anew');
	});

	it('tells the places past the most one note names in the next, and each builder apart', () => {
		const { director, told } = builder({ open: false }, ['HutHall', 'HutLoft', 'HutCellar']);
		const reach = director.getReachability()!;
		reach.buildEnded(director.gamemaster('Gamemaster')!);
		reach.buildEnded(director.gamemaster('Gamemaster')!);
		assert.deepEqual(told, ['Player has no way to Hut, HutHall, HutLoft', 'Player has no way to HutCellar']);
		director.addGamemaster('Overseer', { vantage: 'Player' });
		const overseen:string[] = [];
		director.gamemaster('Overseer')!.tell = (event) => {
			overseen.push(showNamingText(event.text, (id) => id));
		};
		reach.buildEnded(director.gamemaster('Overseer')!);
		assert.deepEqual(overseen, ['Player has no way to Hut, HutHall, HutLoft']);
	});

	it('finds no fault where a door leads in', () => {
		const { director, told } = builder({ open: true });
		director.getReachability()!.buildEnded(director.gamemaster('Gamemaster')!);
		assert.deepEqual(told, []);
	});

	it('asks no way into a place mustReach rejects', () => {
		const { director, told } = builder({ open: false });
		director.withReachability({ mustReach: (place) => place !== 'HutHall' }).getReachability()!.buildEnded(director.gamemaster('Gamemaster')!);
		assert.deepEqual(told, ['Player has no way to Hut']);
	});

	it('tells a builder when the holder of an open quest has no way to what its watches name', () => {
		const { director, told } = builder({ open: true });
		director.withQuests().getQuests()!.load({ quests: [{ name: 'Loot', giver: 'Gamemaster', writer: 'Gamemaster', holders: ['Player'], text: 'open the chest', since: 0, done: [],
			arc: [{ verb: 'step', args: { text: 'open the chest', until: 'isNear(me, Chest, 1)' } }] }] });
		director.getReachability()!.buildEnded(director.gamemaster('Gamemaster')!);
		assert.deepEqual(told, []);
		const walled = builder({ open: false });
		walled.director.withQuests().getQuests()!.load({ quests: [{ name: 'Loot', giver: 'Gamemaster', writer: 'Gamemaster', holders: ['Player'], text: 'open the chest', since: 0, done: [],
			arc: [{ verb: 'step', args: { text: 'open the chest', until: 'isNear(me, Chest, 1)' } }] }] });
		walled.director.getReachability()!.buildEnded(walled.director.gamemaster('Gamemaster')!);
		assert.deepEqual(walled.told, ['Player has no way to Hut, HutHall, Chest']);
	});
});

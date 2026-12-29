import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TokenRoom } from './TokenRoom.js';
import { nextTurn } from '../turn.js';

describe('TokenRoom', () => {
	it('holds a request until it fits beside those under way, and lets a smaller one pass', async () => {
		const room = new TokenRoom();
		const began:string[] = [];
		const ends:{ [name:string]:()=>void } = {};
		const ask = (name:string, tokens:number):Promise<void> => room.run(100, tokens, () => new Promise((resolve) => {
			began.push(name);
			ends[name] = resolve;
		}));
		const all = [ask('a', 70), ask('b', 60), ask('c', 20)];
		await nextTurn();
		assert.deepEqual(began, ['a', 'c']);
		ends.a!();
		await nextTurn();
		assert.deepEqual(began, ['a', 'c', 'b']);
		ends.b!();
		ends.c!();
		await Promise.all(all);
	});

	it('lets one that is larger than the context go alone', async () => {
		assert.equal(await new TokenRoom().run(100, 500, async () => 'ran'), 'ran');
	});

	it('drops one aborted while it waits, and frees the room of one that failed', async () => {
		const room = new TokenRoom();
		let fail = ():void => {};
		const first = room.run(100, 90, () => new Promise<void>((resolve, reject) => {
			fail = () => reject(new Error('lost'));
		}));
		const abort = new AbortController();
		const dropped = room.run(100, 90, async () => 'ran', abort.signal);
		const last = room.run(100, 90, async () => 'ran');
		abort.abort(new Error('dropped'));
		await assert.rejects(dropped, /dropped/);
		fail();
		await assert.rejects(first, /lost/);
		assert.equal(await last, 'ran');
	});

	it('drops at once one whose signal was aborted before it had to wait', async () => {
		const room = new TokenRoom();
		let end = ():void => {};
		const first = room.run(100, 90, () => new Promise<void>((resolve) => {
			end = resolve;
		}));
		const abort = new AbortController();
		abort.abort(new Error('dropped'));
		let isDropped = false;
		const dropped = room.run(100, 90, async () => 'ran', abort.signal).catch(() => {
			isDropped = true;
		});
		await nextTurn();
		assert.equal(isDropped, true);
		end();
		await Promise.all([first, dropped]);
	});
});

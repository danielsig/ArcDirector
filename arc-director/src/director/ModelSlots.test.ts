import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ChatRequest, ChatResponse } from '../inference/provider.js';
import { ModelSlots, URGENT } from './ModelSlots.js';

/** Work that runs until its gate opens, noting when it started. */
function gated(started:string[], name:string):{ work:()=>Promise<string>; open:()=>void } {
	let open = ():void => undefined;
	const gate = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { work: async () => {
		started.push(name);
		await gate;
		return name;
	}, open: () => open() };
}

describe('ModelSlots', () => {
	it('runs the highest priority first, first come first within one, as slots free', async () => {
		const slots = new ModelSlots(1, 0);
		const started:string[] = [];
		const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((name) => gated(started, name));
		const done = [slots.run(0.2, a.work), slots.run(0.2, b.work), slots.run(0.9, c.work), slots.run(0.9, d.work)];
		await sleep(1);
		assert.deepEqual(started, ['c']);
		for (const gate of [c, d, a, b]) {
			gate.open();
			await sleep(1);
		}
		assert.deepEqual(started, ['c', 'd', 'a', 'b']);
		assert.deepEqual(await Promise.all(done), ['a', 'b', 'c', 'd']);
	});

	it('starts more as its size grows, a function asked each time', async () => {
		let size = 1;
		const slots = new ModelSlots(() => size);
		const started:string[] = [];
		const [a, b, c] = ['a', 'b', 'c'].map((name) => gated(started, name));
		const done = [a, b, c].map(({ work }) => slots.run(0.5, work));
		await sleep(1);
		assert.deepEqual(started, ['a']);
		size = 2;
		a.open();
		await sleep(1);
		assert.deepEqual(started, ['a', 'b', 'c']);
		[b, c].forEach((gate) => gate.open());
		await Promise.all(done);
	});

	it('drops a lease whose signal aborts while it waits', async () => {
		const slots = new ModelSlots(1, 0);
		const started:string[] = [];
		const a = gated(started, 'a');
		const stop = new AbortController();
		const running = slots.run(0.5, a.work);
		const waiting = slots.run(0.5, gated(started, 'b').work, stop.signal);
		stop.abort(new Error('stopped'));
		await assert.rejects(waiting, /stopped/);
		a.open();
		await running;
		assert.deepEqual(started, ['a']);
	});

	it('holds new leases for a wave while one still runs, but never an urgent one', async () => {
		const slots = new ModelSlots(3, 0.05);
		const started:string[] = [];
		const [a, b, c, u] = ['a', 'b', 'c', 'u'].map((name) => gated(started, name));
		void slots.run(0.5, a.work);
		void slots.run(0.5, b.work);
		await sleep(1);
		b.open();
		await sleep(1);
		void slots.run(0.5, c.work);
		void slots.run(URGENT, u.work);
		await sleep(10);
		assert.deepEqual(started, ['a', 'b', 'u'], 'c waits while a still generates');
		await sleep(60);
		assert.deepEqual(started, ['a', 'b', 'u', 'c'], 'past batchWait it starts anyway');
		for (const gate of [a, c, u]) {
			gate.open();
		}
	});

	it('starts the highest precedence first, whatever the priority, an urgent one included', async () => {
		const slots = new ModelSlots(1, 0);
		const started:string[] = [];
		const [a, low, urgent, high] = ['a', 'low', 'urgent', 'high'].map((name) => gated(started, name));
		void slots.run(0.5, a.work);
		await sleep(1);
		void slots.run(0.9, low.work);
		void slots.run(URGENT, urgent.work);
		void slots.run(0.1, high.work, undefined, { precedence: 1 });
		await sleep(1);
		for (const gate of [a, high, urgent, low]) {
			gate.open();
			await sleep(1);
		}
		assert.deepEqual(started, ['a', 'high', 'urgent', 'low']);
	});

	it('cuts off the running lease of lowest precedence, then priority, for a higher one when every slot is busy', async () => {
		const slots = new ModelSlots(3, 0);
		const started:string[] = [];
		const cut:string[] = [];
		const leases = ['kept', 'low', 'mid', 'high'].map((name) => {
			const gate = gated(started, name);
			return { name, gate, claim: { cancel: () => {
				cut.push(name);
				gate.open();
			} } };
		});
		const [kept, low, mid, high] = leases;
		void slots.run(0.1, kept.gate.work);
		void slots.run(0.2, low.gate.work, undefined, low.claim);
		void slots.run(0.9, mid.gate.work, undefined, mid.claim);
		await sleep(1);
		void slots.run(0.9, gated(started, 'same').work, undefined, { precedence: 0, cancel: () => cut.push('same') });
		await sleep(1);
		assert.deepEqual(cut, [], 'one of the same precedence waits');
		void slots.run(0.5, high.gate.work, undefined, { precedence: 1, ...high.claim });
		await sleep(1);
		assert.deepEqual(cut, ['low'], 'one lease cut, the lowest that can be: never one without a cancel');
		assert.deepEqual(started, ['mid', 'low', 'kept', 'high'], 'it takes the slot freed, ahead of the one that waited');
		for (const { gate } of leases) {
			gate.open();
		}
	});

	it('never holds a lease for a wave while it outranks one running', async () => {
		const slots = new ModelSlots(2, 10);
		const started:string[] = [];
		const [a, b, high] = ['a', 'b', 'high'].map((name) => gated(started, name));
		void slots.run(0.5, a.work);
		void slots.run(0.5, b.work);
		await sleep(1);
		b.open();
		await sleep(1);
		void slots.run(0.5, high.work, undefined, { precedence: 1 });
		await sleep(1);
		assert.deepEqual(started, ['a', 'b', 'high']);
		a.open();
		high.open();
	});
});

describe('ModelSlots lease', () => {
	it("tells each request of a thought how much the earlier ones thought, at 1.3 tokens a word", async () => {
		const spent:(number | undefined)[] = [];
		const { run } = new ModelSlots(1, 0).on({
			chat: async (req) => {
				spent.push(req.reasoningSpent);
				return { content: undefined, toolCalls: [], reasoning: 'I should go to the Keep now.' };
			},
		}, 'thinker');
		await run(0.5, async (chat) => {
			for (let i = 0; i < 3; i++) {
				await chat({ messages: [] });
			}
		});
		await run(0.5, (chat) => chat({ messages: [] }));
		assert.deepEqual(spent, [undefined, 10, 20, undefined], 'seven words each, and a new thought starts afresh');
	});

	it('counts reasoning the budget cut short as all it was allowed, and tells each request what the last that reasoned was allowed', async () => {
		const asked:Pick<ChatRequest, 'reasoningSpent' | 'lastReasoningAllowance' | 'enableReasoning'>[] = [];
		const replies:ChatResponse[] = [
			{ content: undefined, toolCalls: [], reasoning: 'Short thought.', truncated: true, reasoningAllowance: 256 },
			{ content: 'see_map()', toolCalls: [] },
			{ content: 'wait()', toolCalls: [], reasoning: 'Wait.', reasoningAllowance: 128 },
		];
		const { run } = new ModelSlots(1, 0).on({
			chat: async ({ reasoningSpent, lastReasoningAllowance, enableReasoning }) => {
				asked.push({ reasoningSpent, lastReasoningAllowance, enableReasoning });
				return replies[asked.length - 1]!;
			},
		}, 'thinker');
		await run(0.5, async (chat) => {
			for (let i = 0; i < 3; i++) {
				await chat({ messages: [] });
			}
		});
		assert.deepEqual(asked, [
			{ reasoningSpent: undefined, lastReasoningAllowance: undefined, enableReasoning: undefined },
			{ reasoningSpent: 256, lastReasoningAllowance: 256, enableReasoning: undefined },
			{ reasoningSpent: 256, lastReasoningAllowance: 256, enableReasoning: undefined },
		], 'two words cut short count as the 256 allowed; a turn that did not think leaves the last allowance; none is kept from thinking');
	});

	it('learns the characters a token holds after every reply that counts its prompt, and hands the ratio to each request', async () => {
		const slots = new ModelSlots(1, 0);
		const seen:(number | undefined)[] = [];
		const { run } = slots.on({
			chat: async ({ tokens }) => {
				seen.push(tokens?.charsPerToken);
				return { content: 'ok', toolCalls: [], promptTokens: 1000 };
			},
		}, 'counter');
		await run(0.5, async (chat) => {
			const during:number[] = [];
			for (let i = 0; i < 3; i++) {
				await chat({ messages: [{ role: 'user', content: 'x'.repeat(2000) }] });
				during.push(slots.tokens.charsPerToken);
			}
			assert.ok(during[0]! < 4 && during[1]! < during[0]! && during[2]! < during[1]!, 'each reply moves it, within the lease');
		});
		assert.equal(seen[0], 4);
		assert.ok(seen[2]! < seen[1]! && seen[1]! < 4);
	});

	it('is not busy while its work waits on the world, and busy again after', async () => {
		const { run, isBusy, idleWhile } = new ModelSlots(1, 0).on({ chat: async () => ({ content: 'ok', toolCalls: [] }) }, 'thinker');
		let tick = ():void => undefined;
		const world = new Promise<void>((resolve) => {
			tick = resolve;
		});
		const seen:boolean[] = [];
		const lease = run(0.5, async () => {
			seen.push(isBusy());
			await idleWhile(world);
			seen.push(isBusy());
		});
		await sleep(1);
		seen.push(isBusy());
		tick();
		await lease;
		assert.deepEqual(seen, [true, false, true]);
		assert.equal(isBusy(), false);
	});

	it('frees the slot of work that throws before it returns', async () => {
		const slots = new ModelSlots(1, 0);
		const { run, isBusy } = slots.on({ chat: async () => ({ content: 'ok', toolCalls: [] }) }, 'thinker');
		await assert.rejects(run(0.5, () => {
			throw new Error('broken');
		}), /broken/);
		assert.equal(isBusy(), false);
		assert.equal(await slots.run(0.5, async () => 'next'), 'next');
	});
});

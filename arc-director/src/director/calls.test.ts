import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseArcText } from '../arc/arc-parse.js';
import type { ArcResult } from '../arc/arc-types.js';
import { showNamingText } from '../character/text-with-ids.js';
import { dummyEntity } from '../expr/natives.js';
import { OPEN_WORLD } from '../testing/open-world.js';
import type { HostWorld } from '../world/world-types.js';
import { ArcDirector } from './ArcDirector.js';
import type { Duration } from './director-types.js';
import './shortcuts.js';

type Ctx = { id:string };

function flush():Promise<void> {
	return new Promise((resolve) => {
		setImmediate(resolve);
	});
}

/** Mira by a Stone holding Excalibur, picking up and giving taking `durations`, Bram's kit taking `kitDurations` over them. */
async function stone(durations:{ readonly [verb:string]:Duration<Ctx> }, kitDurations?:{ readonly [verb:string]:number }) {
	const bags:{ [holder:string]:{ [item:string]:number } } = { Stone: { Excalibur: 1 } };
	const world:HostWorld<string> = {
		...OPEN_WORLD,
		find: (id) => (['Mira', 'Bram', 'Stone', 'Excalibur'].includes(id) ? id : undefined),
		isItem: (name) => name === 'Excalibur',
		transfers: {
			validateTransfer: ({ thing, from }) => (from === undefined || bags[from]?.[thing] ? undefined : `${from} has no ${thing}`),
			transfer: ({ thing, from, to }) => {
				if (from !== undefined) {
					delete bags[from]![thing];
				}
				if (to !== undefined) {
					(bags[to] ??= {})[thing] = 1;
				}
				return () => undefined;
			},
		},
	};
	const director = await new ArcDirector<Ctx, string>()
		.withMind({ arcFormat: 'text' })
		.withPriorityMindQueue({ mayThink: () => false })
		.addFake({ chat: async () => ({ content: 'wait()', toolCalls: [] }) })
		.withVerbs((v) => Object.entries(durations).reduce((verbs, [verb, duration]) => verbs.duration(verb, duration), v.addStock()))
		.withDefaultKit({ verbs: ['pick_up', 'give', 'wait'] })
		.withWorld(world)
		.withContext((id) => ({ id }))
		.withKernels((ctx) => ({ me: dummyEntity(ctx.id, { tags: ['character'] }), others: [], items: [] }))
		.addCharacter('Mira', { mind: {} })
		.addCharacter('Bram', { mind: {}, kit: { verbs: ['pick_up', 'give', 'wait'], ...kitDurations ? { durations: kitDurations } : {} } })
		.connect();
	/** `text` started as `who`'s steps; `play` ticks the game a second at a time for `seconds`, and gives how it ended, if it has. */
	const start = (who:string, text:string) => {
		const runner = director.character(who)!;
		let result:ArcResult | undefined;
		void runner.enact(parseArcText(text, runner.activeVerbs())).then((done) => (result = done));
		return async (seconds:number):Promise<ArcResult | undefined> => {
			for (let t = 0; t < seconds; t++) {
				await flush();
				director.tick(1);
			}
			await flush();
			return result;
		};
	};
	return { director, bags, start };
}

describe('timed', () => {
	it('lands a step\'s effect once its verb\'s time has passed, and a kit\'s time over it', async () => {
		const { bags, start, director } = await stone({ pick_up: 4 }, { pick_up: 1 });
		const play = start('Mira', 'pick_up(Excalibur, from=Stone)');
		assert.equal(await play(2), undefined);
		assert.deepEqual(bags.Stone, { Excalibur: 1 }, 'still in the stone');
		assert.equal((await play(3))?.status, 'ok');
		assert.deepEqual(bags.Mira, { Excalibur: 1 });
		assert.equal((await start('Bram', 'give(Excalibur, to=Mira)')(1))?.status, 'failed', 'Bram has no sword to give');
		bags.Stone = { Excalibur: 1 };
		delete bags.Mira;
		assert.equal((await start('Bram', 'pick_up(Excalibur, from=Stone)')(2))?.status, 'ok', 'a second, as his kit says');
		director.dispose();
	});

	it('leaves nothing done when the step is stopped meanwhile', async () => {
		const { bags, start, director } = await stone({ pick_up: 4 });
		const play = start('Mira', 'pick_up(Excalibur, from=Stone)');
		await play(2);
		director.character('Mira')!.replaceProgram();
		await play(4);
		assert.deepEqual(bags, { Stone: { Excalibur: 1 } });
		director.dispose();
	});

	it('takes a time worked out per step: a number, or a promise the game settles, failing the step with its reason', async () => {
		let settle:(outcome:{ ok:boolean; reason?:string })=>void = () => undefined;
		const { bags, start, director } = await stone({ pick_up: (call) => (call.runner.id === 'Mira' ? new Promise((done) => (settle = done)) : 1) });
		const play = start('Mira', 'pick_up(Excalibur, from=Stone)');
		assert.equal(await play(10), undefined, 'until the game says');
		settle({ ok: false, reason: 'the stone holds it fast' });
		assert.equal(showNamingText((await play(1))?.reason ?? ''), 'the stone holds it fast');
		assert.deepEqual(bags, { Stone: { Excalibur: 1 } });
		assert.equal((await start('Bram', 'pick_up(Excalibur, from=Stone)')(2))?.status, 'ok');
		director.dispose();
	});

	it('takes a game handler\'s time before the handler runs', async () => {
		const rung:number[] = [];
		const director = await new ArcDirector<Ctx, string>()
			.withMind({ arcFormat: 'text' })
			.withPriorityMindQueue({ mayThink: () => false })
			.addFake({ chat: async () => ({ content: 'wait()', toolCalls: [] }) })
			.withVerbs((v) => v.addStock().add('ring', { help: 'rings the bell', handler: () => (rung.push(director.time), { status: 'ok', verb: 'ring' }) }).duration('ring', 3))
			.withDefaultKit({ verbs: ['ring', 'wait'] })
			.withWorld(OPEN_WORLD)
			.withContext((id) => ({ id }))
			.withKernels((ctx) => ({ me: dummyEntity(ctx.id, { tags: ['character'] }), others: [], items: [] }))
			.addCharacter('Mira', { mind: {} })
			.connect();
		void director.character('Mira')!.enact(parseArcText('ring()', director.verbs));
		for (let t = 0; t < 5; t++) {
			await flush();
			director.tick(1);
		}
		assert.deepEqual(rung, [3]);
		director.dispose();
	});
});

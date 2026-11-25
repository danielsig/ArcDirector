import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseArcText } from '../arc/arc-parse.js';
import type { ArcResult } from '../arc/arc-types.js';
import { ArcDirector } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import { dummyEntity } from '../expr/natives.js';
import { OPEN_WORLD } from '../testing/open-world.js';
import type { Transfer } from '../world/world-types.js';
import type { QuestEvent } from './QuestsFeature.js';
import { showNamingText } from './text-with-ids.js';

type Ctx = { id:string };

const CAST = ['Mira', 'Bram', 'Player'];

/** Mira and Bram, who think, the Player, a gamemaster, quests, and a world whose purses `gold` holds. */
async function glen(flags = new Set<string>(), gold:Record<string, number> = { Mira: 20, Sheriff: 200 }) {
	const moves:Transfer<string>[] = [];
	const events:QuestEvent[] = [];
	const director = await new ArcDirector<Ctx, string>()
		.withMind({ arcFormat: 'text', rethinkingThreshold: 0 })
		.withIntervals({ watch: 0, think: 0 })
		.addFake({ chat: async () => ({ content: 'wait()', toolCalls: [] }) })
		.withVerbs((v) => v.addStock().addStockGamemaster())
		.withQuests()
		.withDefaultKit({ verbs: ['say', 'wait'] })
		.withWorld({
			...OPEN_WORLD,
			transfers: {
				// A null end is nothing: gold made, or deleted.
				validateTransfer: ({ from, quantity = 1 }) => {
					const have = from === null ? Infinity : gold[from] ?? 0;
					return have < quantity ? (name) => `${name(from!)} has only ${have} gold` : undefined;
				},
				transfer: (move) => {
					const { from, to, quantity = 1 } = move;
					const shift = (n:number):void => {
						if (from !== null) {
							gold[from] = (gold[from] ?? 0) - n;
						}
						if (to) {
							gold[to] = (gold[to] ?? 0) + n;
						}
					};
					moves.push(move);
					shift(quantity);
					return () => shift(-quantity);
				},
			},
		})
		.withContext((id) => ({ id }))
		.withKernels((ctx) => ({ me: dummyEntity(ctx.id, { tags: ['character'] }), others: CAST.filter((id) => id !== ctx.id).map((id) => dummyEntity(id, { tags: ['character'] })), items: [] }))
		.withFunctions({ flag: (args) => ({ kind: 'bool', value: args[0]?.kind === 'string' && flags.has(args[0].value) }) })
		.addCharacter({ id: 'Mira', mind: {} })
		.addCharacter({ id: 'Bram', mind: {} })
		.addCharacter({ id: 'Player' })
		.addCharacter({ id: 'Sheriff', mind: {} })
		.addGamemaster({ id: 'Gamemaster' })
		.connect();
	director.getQuests()!.onQuest((event) => events.push(event));
	/** `text` run as the gamemaster's own steps. */
	const run = (text:string):Promise<ArcResult> => {
		const gamemaster = director.gamemaster('Gamemaster')!;
		return gamemaster.enact(parseArcText(text, gamemaster.activeVerbs()));
	};
	return { director, moves, events, run, gold };
}

const FLOUR = `quest(FetchFlour, giver=Mira, for=Player, text="Bring Mira two Flour") {
	step("Go to the Mill", until=flag("mill"))
	any {
		path("Buy it") {
			step("Buy two Flour", until=flag("bought"))
		}
		path("Take it from the cart") {
			step("Find the cart", until=flag("cart"))
		}
	}
	ending(done, when=flag("delivered")) {
		transfer(from=Mira, to=Player, give={"gold":5})
		say("Thank you, traveler!")
	}
	ending(late, when=quest.seconds > 100)
}`;

describe('QuestsFeature', () => {
	it('hands out a quest whose ending holds a transfer and a say, and shows it to giver and holder', async () => {
		const { director, run, events } = await glen();
		assert.equal((await run(FLOUR)).status, 'ok');
		assert.deepEqual(events.map((e) => e.kind), ['posted']);
		const mira = director.character('Mira')!.mind!;
		const line = director.getQuests()!.promptPart(mira)!.quests!;
		assert.match(line, /^- FetchFlour, for Player: Bring Mira two Flour\. Next: Go to the Mill\. Ends: done when flag\("delivered"\) → you pay Player 5 gold; late when quest\.seconds > 100\.$/);
	});

	it('moves its steps on as the holder sees the world, alternatives or-joined, and pays at once when an ending holds', async () => {
		const flags = new Set<string>();
		const { director, run, events, moves, gold } = await glen(flags);
		await run(FLOUR);
		const quests = director.getQuests()!;
		flags.add('mill');
		director.tick(0.1);
		assert.match(quests.promptPart(director.character('Sheriff')!.mind!)?.quests ?? '', /^$/, 'not the Sheriff\'s');
		assert.match(quests.promptPart(director.character('Mira')!.mind!)!.quests!, /Next: Buy two Flour, or Find the cart\./);
		flags.add('cart');
		flags.add('delivered');
		director.tick(0.1);
		assert.deepEqual(events.map((e) => e.kind), ['posted', 'step', 'step', 'ended']);
		assert.deepEqual(moves.map((m) => [m.verb, m.thing, m.from, m.to, m.quantity]), [['transfer', 'gold', 'Mira', 'Player', 5]]);
		assert.equal(gold.Mira, 15);
		const told = director.character('Mira')!.mind!.events().find((e) => e.kind === 'QuestEnded');
		assert.match(showNamingText(told!.text), /FetchFlour ended: done\. You paid Player 5 gold\./);
		assert.equal(quests.promptPart(director.character('Mira')!.mind!), undefined, 'an ended quest leaves the prompt');
	});

	it('ends on a failure that pays nothing, and says why a payout the game refuses was not made', async () => {
		const flags = new Set<string>();
		const { director, run, moves } = await glen(flags, { Mira: 2 });
		await run(FLOUR);
		flags.add('delivered');
		director.tick(0.1);
		assert.equal(moves.length, 0);
		const told = director.character('Mira')!.mind!.events().find((e) => e.kind === 'QuestEnded');
		assert.match(showNamingText(told!.text), /You could not pay: you have only 2 gold/);
		const late = await glen();
		await late.run(FLOUR);
		late.director.tick(150);
		assert.equal(late.director.getQuests()!.quests[0].ended?.ending, 'late');
		assert.equal(late.moves.length, 0);
	});

	it('deletes an escrowed reward from its payer when handed out, makes it for the winner, and gives the rest back', async () => {
		const flags = new Set<string>();
		const ESCROW = `quest(FetchFlour, giver=Mira, for=Player, text="Bring Mira two Flour") {
	ending(done, when=flag("delivered"), escrow=true) {
		transfer(from=Mira, to=Player, give={"gold":2, "Bread":3})
	}
	ending(late, when=flag("late"), escrow=true) {
		transfer(from=Mira, to=Bram, give={"gold":3})
	}
}`;
		const { director, run, moves, gold } = await glen(flags);
		assert.equal((await run(ESCROW)).status, 'ok');
		// This purse counts gold and Bread alike.
		assert.deepEqual(moves.map((m) => [m.thing, m.from, m.to, m.quantity]), [['gold', 'Mira', null, 2], ['Bread', 'Mira', null, 3], ['gold', 'Mira', null, 3]]);
		assert.equal(gold.Mira, 12);
		flags.add('delivered');
		director.tick(0.1);
		assert.deepEqual(moves.slice(3).map((m) => [m.thing, m.from, m.to, m.quantity]), [['gold', null, 'Player', 2], ['Bread', null, 'Player', 3], ['gold', null, 'Mira', 3]]);
		assert.deepEqual([gold.Mira, gold.Player, gold.Bram], [15, 5, undefined]);

		const poor = await glen(new Set(), { Mira: 6 });
		assert.match(showNamingText((await poor.run(ESCROW)).reason ?? ''), /the reward cannot be set aside: Mira has only 1 gold/);
		assert.deepEqual([poor.gold.Mira, poor.director.getQuests()!.quests.length], [6, 0], 'a refused escrow moves nothing');

		const dropped = await glen();
		await dropped.run(ESCROW);
		await dropped.run(ESCROW);
		assert.equal(dropped.gold.Mira, 12, 'a quest handed out again gives back what the one it replaces set aside');
		await dropped.run('drop_quest(FetchFlour)');
		assert.equal(dropped.gold.Mira, 20);

		const tight = await glen(new Set(), { Mira: 10 });
		await tight.run(ESCROW);
		assert.equal((await tight.run(ESCROW)).status, 'ok', 'what the replaced quest set aside pays for the new one');
		assert.equal(tight.gold.Mira, 2);
	});

	it('gives each holder of an each=true quest a copy of its own, its steps its own', async () => {
		const flags = new Set<string>();
		const { director, run } = await glen(flags);
		await run('quest(Scout, giver=Mira, for=[Player, Bram], each=true, text="Scout the ridge") {\n\tstep("Climb", until=flag("climbed"))\n\tending(done, when=false)\n}');
		const [a, b] = director.getQuests()!.quests;
		assert.deepEqual([a.holders, b.holders], [['Player'], ['Bram']]);
		a.done.push('0');
		assert.deepEqual(b.done, []);
	});

	it('refuses a quest with a stray verb in its block, one that ends nowhere, or a transfer of 0', async () => {
		const { run } = await glen();
		assert.match(showNamingText((await run('quest(Q, for=Player, text="x") {\n\tsay("hi")\n\tending(done, when=false)\n}')).reason ?? ''), /say does not stand in a quest's block/);
		assert.match(showNamingText((await run('quest(Q, for=Player, text="x") {\n\tstep("a", until=false)\n}')).reason ?? ''), /at least one/);
		assert.throws(() => run('quest(Q, giver=Mira, for=Player, text="x") {\n\tending(done, when=false) {\n\t\ttransfer(from=Mira, to=Player, give={"gold":0})\n\t}\n}'), /whole number above 0/);
	});

	it('keeps its quests in a save, finds them with recall, and lets its giver drop one', async () => {
		const { director, run } = await glen();
		await run(FLOUR);
		const again = await glen();
		again.director.restoreCast(director.exportCast());
		assert.deepEqual(again.director.getQuests()!.quests.map((q) => q.name), ['FetchFlour']);
		const found = again.director.getQuests()!.recalled(again.director.character('Player')!.mind ?? again.director.character('Mira')!.mind!, { query: 'flour' });
		assert.match(found!.rows[0], /FetchFlour/);
		assert.equal((await again.run('drop_quest(FetchFlour)')).status, 'ok');
		assert.deepEqual(again.director.getQuests()!.quests, []);
	});
});

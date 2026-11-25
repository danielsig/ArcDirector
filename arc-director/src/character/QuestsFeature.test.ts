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
				validateTransfer: (move) => ((gold[move.from] ?? 0) < (move.quantity ?? 1) ? (name) => `${name(move.from)} has only ${gold[move.from] ?? 0} gold` : undefined),
				transfer: (move) => {
					moves.push(move);
					gold[move.from] = (gold[move.from] ?? 0) - (move.quantity ?? 1);
					return () => undefined;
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
		transfer(gold, 5, from=Mira, to=Player)
		say("Thank you, traveller!")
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
		assert.match(line, /^- FetchFlour, for Player: Bring Mira two Flour\. Next: Go to the Mill\. Ends: done → you pay Player 5 gold; late\.$/);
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

	it('gives each holder of an each=true quest a copy of its own, its steps its own', async () => {
		const flags = new Set<string>();
		const { director, run } = await glen(flags);
		await run('quest(Scout, giver=Mira, for=[Player, Bram], each=true, text="Scout the ridge") {\n\tstep("Climb", until=flag("climbed"))\n\tending(done, when=false)\n}');
		const [a, b] = director.getQuests()!.quests;
		assert.deepEqual([a.holders, b.holders], [['Player'], ['Bram']]);
		a.done.push('0');
		assert.deepEqual(b.done, []);
	});

	it('refuses a quest with a stray verb in its block, one that pays nothing, or one whose ending pays 0', async () => {
		const { run } = await glen();
		assert.match(showNamingText((await run('quest(Q, for=Player, text="x") {\n\tsay("hi")\n\tending(done, when=false)\n}')).reason ?? ''), /say does not stand in a quest's block/);
		assert.match(showNamingText((await run('quest(Q, for=Player, text="x") {\n\tstep("a", until=false)\n}')).reason ?? ''), /at least one/);
		assert.match(showNamingText((await run('quest(Q, giver=Mira, for=Player, text="x") {\n\tending(done, when=false) {\n\t\ttransfer(gold, 0, from=Mira, to=Player)\n\t}\n}')).reason ?? ''), /pay more than 0/);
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

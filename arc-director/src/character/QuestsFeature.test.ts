import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseArcText } from '../arc/arc-parse.js';
import type { ArcResult } from '../arc/arc-types.js';
import type { ArcRunner } from './arc-runner.js';
import { ArcDirector } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import { dummyEntity } from '../expr/natives.js';
import { OPEN_WORLD } from '../testing/open-world.js';
import { sleep } from '../turn.js';
import type { Transfer } from '../world/world-types.js';
import type { QuestEvent } from './QuestsFeature.js';
import { showNamingText } from './text-with-ids.js';
import { ArcFormat } from '../mind/mind-types.js';

const CHARACTERS = ['Mira', 'Bram', 'Player'];

/** Mira and Bram, who think, the Player, a gamemaster, quests, and a world whose purses `gold` holds. */
async function glen(flags = new Set<string>(), gold:{ [id:string]:number } = { Mira: 20, Sheriff: 200 }) {
	const moves:Transfer<string>[] = [];
	const events:QuestEvent[] = [];
	const director = await new ArcDirector<string>()
		.withMind({ arcFormat: ArcFormat.Unconstrained, rethinkingThreshold: 0 })
		.withIntervals({ watch: 0, think: 0 })
		.addFake({ chat: async () => ({ content: 'wait()', toolCalls: [] }) })
		.withVerbs((v) => v.addStock().addStockGamemaster())
		.withQuests()
		.withDefaultKit({ verbs: ['say', 'wait'] })
		.withWorld({
			...OPEN_WORLD,
			transfers: {
				// A left-out end is nothing: gold made, or deleted.
				validateTransfer: ({ from, quantity = 1 }, name) => {
					const have = from === undefined ? Infinity : gold[from] ?? 0;
					return have < quantity ? `${name(from!)} has only ${have} gold` : undefined;
				},
				transfer: (move) => {
					const { from, to, quantity = 1 } = move;
					const shift = (n:number):void => {
						if (from !== undefined) {
							gold[from] = (gold[from] ?? 0) - n;
						}
						if (to !== undefined) {
							gold[to] = (gold[to] ?? 0) + n;
						}
					};
					moves.push(move);
					shift(quantity);
					return () => shift(-quantity);
				},
			},
		})
		.addFunctions({ flag: (args) => ({ kind: 'bool', value: args[0]?.kind === 'string' && flags.has(args[0].value) }) })
		.addCharacter('Mira', { mind: {} })
		.addCharacter('Bram', { mind: {} })
		.addCharacter('Player')
		.addCharacter('Sheriff', { mind: {} })
		.addGamemaster('Gamemaster')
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

	it('moves its steps on as its watches hold, alternatives or-joined, and pays at once when an ending holds', async () => {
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
		assert.equal(quests.promptPart(director.character('Mira')!.mind!), undefined, 'an ended quest leaves its row');
		assert.equal(told!.remember, undefined, 'the event is no memory of its own');
		const outcome = director.character('Mira')!.persona.memory.all().filter((r) => r.quest === 'FetchFlour');
		assert.equal(outcome.length, 1, 'one memory of how it ended, tied to it');
		assert.equal(outcome[0].category, 'semantic');
		assert.deepEqual([...outcome[0].knownBy].sort(), ['Gamemaster', 'Mira', 'Player']);
		assert.equal(outcome[0].text, 'FetchFlour ended: done. Mira paid Player 5 gold.');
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
		assert.deepEqual(moves.map((m) => [m.kind, m.thing, m.from, m.to, m.quantity]), [['destroy', 'gold', 'Mira', undefined, 2], ['destroy', 'Bread', 'Mira', undefined, 3], ['destroy', 'gold', 'Mira', undefined, 3]]);
		assert.equal(gold.Mira, 12);
		flags.add('delivered');
		director.tick(0.1);
		assert.deepEqual(moves.slice(3).map((m) => [m.kind, m.thing, m.from, m.to, m.quantity]), [['make', 'gold', undefined, 'Player', 2], ['make', 'Bread', undefined, 'Player', 3], ['make', 'gold', undefined, 'Mira', 3]]);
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
		assert.throws(() => run('quest(Q, for=Player, text="x") {\n\tsay("hi")\n\tending(done, when=false)\n}'), { message: 'say does not stand in quest\'s block: step, all, any, path, ending and starting do; what an ending runs goes in its own { }' });
		assert.match(showNamingText((await run('quest(Q, for=Player, text="x") {\n\tstep("a", until=false)\n}')).reason ?? ''), /at least one/);
		assert.throws(() => run('quest(Q, giver=Mira, for=Player, text="x") {\n\tending(done, when=false) {\n\t\ttransfer(from=Mira, to=Player, give={"gold":0})\n\t}\n}'), /whole number above 0/);
	});

	it('keeps its quests in a save, finds them with recall, and lets its giver drop one', async () => {
		const { director, run } = await glen();
		await run(FLOUR);
		const again = await glen();
		again.director.load(director.toJSON());
		assert.deepEqual(again.director.getQuests()!.quests.map((q) => q.name), ['FetchFlour']);
		const found = again.director.getQuests()!.recalled(again.director.character('Player')!.mind ?? again.director.character('Mira')!.mind!, { query: 'flour' });
		assert.match(found!.rows[0], /FetchFlour/);
		assert.equal((await again.run('drop_quest(FetchFlour)')).status, 'ok');
		assert.deepEqual(again.director.getQuests()!.quests, []);
	});

	it('lets the game\'s own character give up a quest handed to it, its giver told, and refuses a mind\'s, unless the game says otherwise', async () => {
		const { director, run, events } = await glen();
		await run(FLOUR);
		await run(FLOUR.replace('FetchFlour', 'FetchSalt').replace('for=Player', 'for=Bram'));
		const giveUp = (who:string, quest:string):Promise<ArcResult> => {
			const character = director.character(who)!;
			character.kit = { verbs: ['drop_quest'] };
			return character.enact(parseArcText(`drop_quest(${quest})`, character.activeVerbs()));
		};
		assert.equal(showNamingText((await giveUp('Bram', 'FetchSalt')).reason ?? ''), 'you cannot give up FetchSalt: only Mira can take it back');
		assert.equal((await giveUp('Player', 'FetchFlour')).status, 'ok');
		assert.deepEqual(director.getQuests()!.quests.map((q) => q.name), ['FetchSalt']);
		assert.equal(events.at(-1)?.kind, 'dropped');
		assert.ok(director.character('Mira')!.mind!.events().some((e) => e.kind === 'QuestEnded' && /Player gave up the quest FetchFlour/.test(showNamingText(e.text))), 'its giver learns of it');
		await run(FLOUR);
		director.withQuests({ refusesGivingUp: ({ quest, by }, name) => (by === 'Player' ? `${name(by)} swore to ${name(quest.giver)} to do it` : undefined) });
		assert.equal(showNamingText((await giveUp('Player', 'FetchFlour')).reason ?? ''), 'Player swore to Mira to do it');
		assert.equal((await giveUp('Bram', 'FetchSalt')).status, 'ok');
		assert.deepEqual(director.getQuests()!.quests.map((q) => [q.name, q.holders]), [['FetchFlour', ['Player']]]);
	});

	it('begins a quest for whom it is for only once a starting holds, its block run with me as them, its price paid first', async () => {
		const flags = new Set<string>();
		const { director, run, events, gold } = await glen(flags, { Mira: 20, Player: 3 });
		const STARTED = `quest(Watch, giver=Mira, for=Player, text="Keep watch") {
	starting(sworn, when=flag("sworn")) {
		transfer(from=me, to=Mira, give={"gold":5})
		tag(me, Sworn)
	}
	ending(done, when=flag("dawn"))
}`;
		assert.equal((await run(STARTED)).status, 'ok');
		const quests = director.getQuests()!;
		assert.deepEqual([quests.quests[0].holders, quests.quests[0].waiting], [[], ['Player']]);
		director.tick(0.1);
		assert.deepEqual(events.map((e) => e.kind), ['posted'], 'not before its watch holds');
		flags.add('sworn');
		director.tick(0.1);
		assert.deepEqual([quests.quests[0].holders, director.character('Player')!.tags, gold.Mira], [[], [], 20], 'a fee refused does not begin it');
		gold.Player = 10;
		director.tick(0.1);
		await sleep(5);
		assert.deepEqual([quests.quests[0].holders, quests.quests[0].waiting, gold.Player, gold.Mira], [['Player'], [], 5, 25]);
		assert.deepEqual(director.character('Player')!.tags, ['Sworn'], 'me in a starting is whom it began for');
		assert.deepEqual(events.slice(1).map((e) => [e.kind, e.part]), [['started', 'sworn']]);
		assert.deepEqual(director.evaluate('Mira', 'isOnQuest(Player, Watch)').value, { kind: 'bool', value: true });
		assert.deepEqual(director.evaluate('Mira', 'isOnQuest(Bram, Watch)').value, { kind: 'bool', value: false });
		assert.deepEqual(director.evaluate('Player', 'isOnQuest(Watch)').value, { kind: 'bool', value: true }, 'one arg asks it of me');
	});

	it('runs an ending\'s other steps only once its payout is made', async () => {
		const flags = new Set<string>(['delivered']);
		const { director, run } = await glen(flags, { Mira: 2 });
		await run('quest(Q, giver=Mira, for=Player, text="x") {\n\tending(done, when=flag("delivered")) {\n\t\ttransfer(from=Mira, to=Player, give={"gold":5})\n\t\ttag(me, Paid)\n\t}\n}');
		director.tick(0.1);
		await sleep(5);
		assert.equal(director.getQuests()!.quests[0].ended?.ending, 'done');
		assert.deepEqual(director.character('Player')!.tags, []);
	});

	it('has one handed out with repeats wait on its holder again at each ending, its events quiet', async () => {
		const flags = new Set<string>();
		const { director, run, events } = await glen(flags);
		await run('quest(Rounds, giver=Mira, for=Player, repeats=true, text="Walk the rounds") {\n\tstarting(go, when=flag("go"))\n\tending(done, when=flag("walked"))\n}');
		flags.add('go');
		director.tick(0.1);
		flags.delete('go');
		flags.add('walked');
		director.tick(0.1);
		const [quest] = director.getQuests()!.quests;
		assert.deepEqual([quest.ended, quest.holders, quest.waiting], [undefined, [], ['Player']]);
		assert.deepEqual(events.map((e) => e.kind), ['posted', 'started', 'ended']);
		assert.ok(!director.character('Mira')!.mind!.events().some((e) => e.kind === 'QuestEnded' && e.major), 'no thought for each round');
	});
});

const CAVE = `quest(ClearCave, on=Board, text="Bring Sheriff a claw") {
	ending(done, when=flag("claw") && isNear(me, Sheriff, 5), escrow=true) {
		transfer(from=Sheriff, to=me, give={"gold":30})
		tag(me, Hero)
	}
}`;

describe('a quest on a board', () => {
	/** {@link glen} with a kit that takes and posts quests, and whoever stands apart `at` so far east: the Board at 0. */
	async function board(flags = new Set<string>(), at:{ [id:string]:number } = {}) {
		const out = await glen(flags, { Mira: 20, Sheriff: 50 });
		const { director } = out;
		director.withWorld({
			...director.world!,
			geometry: { ...OPEN_WORLD.geometry!, getPose: (id) => ({ point: [at[id] ?? 0, 0], facing: [0, 1] }), nearRadius: 8 },
			routes: {
				...OPEN_WORLD.routes!,
				steerToward: (id, point) => {
					at[id] = point[0];
					return true;
				},
			},
		});
		for (const id of ['Mira', 'Bram', 'Player', 'Sheriff']) {
			director.character(id)!.kit = { verbs: ['say', 'wait', 'quest', 'take_quest', 'drop_quest', 'tag', 'untag'] };
		}
		/** `text` as `id`'s own step, its walk ticked to the end. */
		const as = async (id:string, text:string):Promise<ArcResult> => {
			const runner = director.character(id)!;
			let result:ArcResult | undefined;
			void runner.enact(parseArcText(text, runner.activeVerbs())).then((r) => {
				result = r;
			});
			for (let i = 0; i < 100 && !result; i++) {
				director.tick(0.2);
				await sleep(1);
			}
			return result!;
		};
		const reason = (r:ArcResult):string => showNamingText(r.reason ?? '');
		return { ...out, as, at, reason, quests: director.getQuests()! };
	}

	it('is put up by a gamemaster from anywhere, read by minds at the board alone, and taken once, by whoever comes first', async () => {
		const flags = new Set<string>();
		const { director, run, as, at, events, gold, quests, reason } = await board(flags, { Mira: 40, Bram: 2, Player: 3, Sheriff: 100 });
		assert.equal((await run(CAVE)).status, 'ok');
		assert.equal(gold.Sheriff, 20, 'the reward is set aside as it is put up');
		assert.deepEqual(quests.postedOn('Board').map((q) => q.name), ['ClearCave']);
		const line = (id:string):string | undefined => quests.promptPart(director.character(id)!.mind!)?.quests;
		assert.match(line('Bram')!, /^- ClearCave, up on Board for the taking, from Gamemaster: Bring Sheriff a claw\. Ends: done when flag\("claw"\) && isNear\(me, Sheriff, 5\) → Sheriff pays who takes it 30 gold\.$/);
		assert.equal(line('Mira'), undefined, 'too far to read it');
		const took = await as('Mira', 'take_quest(ClearCave)');
		assert.equal(took.status, 'ok');
		assert.match(reason(took), /took ClearCave from Board: Bring Sheriff a claw/);
		assert.ok(Math.abs(at.Mira) < 8, 'she went there');
		assert.match(line('Mira')!, /^- ClearCave, from Gamemaster: .*Sheriff pays you 30 gold/);
		assert.match(reason(await as('Bram', 'take_quest(ClearCave)')), /ClearCave was taken by Mira/);
		flags.add('claw');
		at.Mira = 98;
		director.tick(0.1);
		await sleep(5);
		assert.deepEqual(events.map((e) => e.kind), ['posted', 'started', 'ended']);
		assert.equal(gold.Mira, 50);
		assert.deepEqual(director.character('Mira')!.tags, ['Hero'], 'me in its block is who took it');
	});

	it('goes back up when its taker drops it or leaves, and comes down for its poster, the reward back', async () => {
		const { director, run, as, gold, quests } = await board();
		await run(CAVE);
		await as('Mira', 'take_quest(ClearCave)');
		const saved = director.toJSON();
		assert.equal((await as('Mira', 'drop_quest(ClearCave)')).status, 'ok');
		assert.equal(quests.postedOn('Board').length, 1);
		await as('Bram', 'take_quest(ClearCave)');
		director.removeCharacter('Bram');
		assert.equal(quests.postedOn('Board').length, 1);
		assert.equal(gold.Sheriff, 20, 'set aside still');
		assert.equal((await run('drop_quest(ClearCave)')).status, 'ok');
		assert.equal(gold.Sheriff, 50);
		const again = await board();
		again.director.load(saved);
		assert.deepEqual(again.quests.quests.map((q) => [q.on, q.holders]), [['Board', ['Mira']]]);
	});

	it('up for everyone gives each taker a copy of its own, its reward set aside as it is taken', async () => {
		const { run, as, gold, quests, reason } = await board();
		await run(CAVE.replace('on=Board', 'on=Board, each=true'));
		assert.equal(gold.Sheriff, 50);
		assert.equal((await as('Mira', 'take_quest(ClearCave)')).status, 'ok');
		assert.equal(gold.Sheriff, 20);
		assert.match(reason(await as('Mira', 'take_quest(ClearCave)')), /taken ClearCave already/);
		assert.match(reason(await as('Bram', 'take_quest(ClearCave)')), /cannot be set aside: Sheriff has only 20 gold/);
		assert.equal(quests.postedOn('Board').length, 1);
	});

	it('is put up by a character who goes there, and pays only from who writes it', async () => {
		const { as, at, gold, quests, reason } = await board(new Set(), { Mira: 30, Sheriff: 60 });
		assert.match(reason(await as('Mira', CAVE)), /pays only from you, not Sheriff/);
		assert.match(reason(await as('Mira', CAVE.replace('on=Board', 'giver=Sheriff, on=Board'))), /pays only from you/);
		at.Mira = 30;
		assert.equal((await as('Mira', CAVE.replace('from=Sheriff', 'from=Mira').replace('"gold":30', '"gold":10'))).status, 'ok');
		assert.ok(Math.abs(at.Mira) < 8, 'she went to the Board');
		assert.equal(gold.Mira, 10);
		assert.equal(quests.postedOn('Board')[0].giver, 'Mira');
	});

	it('has a clerk: she registers those by her with a tag of her own, and no other', async () => {
		const { director, as, at, run, reason } = await board(new Set(), { Player: 3, Bram: 50 });
		await run('tag(Mira, GuildMember)');
		assert.match(reason(await as('Mira', 'tag(Player, King)')), /only a tag you have: GuildMember/);
		assert.match(reason(await as('Mira', 'tag(Bram, GuildMember)')), /Bram is not by you/);
		at.Player = 2;
		assert.equal((await as('Mira', 'tag(Player, "Guild member")')).status, 'ok');
		assert.deepEqual(director.character('Player')!.tags, ['GuildMember']);
	});

	it('takes once per taker, unless it repeats: a repeating copy ends, is taken again, and its taker\'s endings are counted on one record', async () => {
		const flags = new Set<string>();
		const { director, run, as, quests, reason } = await board(flags);
		await run('quest(Patrol, on=Board, each=true, text="Patrol") {\n\tending(done, when=flag("done"))\n}');
		assert.equal((await as('Mira', 'take_quest(Patrol)')).status, 'ok');
		flags.add('done');
		director.tick(0.1);
		flags.delete('done');
		assert.match(reason(await as('Mira', 'take_quest(Patrol)')), /you have done Patrol already/);
		await run('quest(Watch, on=Board, each=true, repeats=true, text="Watch") {\n\tending(done, when=flag("done"))\n}');
		assert.equal((await as('Mira', 'take_quest(Watch)')).status, 'ok');
		flags.add('done');
		director.tick(0.1);
		flags.delete('done');
		assert.equal((await as('Mira', 'take_quest(Watch)')).status, 'ok');
		flags.add('done');
		director.tick(0.1);
		flags.delete('done');
		const ended = quests.quests.filter((q) => q.name === 'Watch' && q.ended);
		assert.deepEqual(ended.map((q) => [q.holders, q.reached?.done?.times]), [[['Mira'], 2]], 'one record of Mira\'s, both runs counted');
		assert.deepEqual(director.evaluate('Mira', 'timesEnded("Watch")').value, { kind: 'number', value: 2 });
	});

	const FELLING = `quest(Felling, on=Bram, repeats=true, text="Bram fells a tree for 5 gold") {
	starting(paid) {
		transfer(from=me, to=Bram, give={"gold":5})
		tag(me, Served)
	}
	ending(done, when=flag("felled"))
}`;

	it('sells one whose starting takes pay as an offer of who is paid: bought, it begins for the buyer, and repeats', async () => {
		const flags = new Set<string>();
		const { director, run, as, gold, quests, reason, events } = await board(flags);
		gold.Player = 20;
		for (const id of ['Player', 'Mira']) {
			director.character(id)!.kit = { verbs: ['offer', 'take_quest'] };
		}
		assert.equal((await run(FELLING)).status, 'ok');
		assert.deepEqual(director.offers.all.map((o) => [o.from, o.to, o.give, o.get]), [['Bram', undefined, { Felling: 1 }, { gold: 5 }]]);
		const buy = 'offer(to=Bram, give={"gold":5}, get={"Felling":1})';
		assert.equal((await as('Player', buy)).status, 'ok');
		await sleep(5);
		assert.deepEqual([gold.Player, gold.Bram, quests.quests[0].holders, quests.quests[0].starting], [15, 5, ['Player'], 'paid']);
		assert.deepEqual(director.character('Player')!.tags, ['Served']);
		assert.deepEqual(director.offers.all, [], 'not for sale while under way');
		assert.match(reason(await as('Player', buy)), /Felling is under way for you already/);
		assert.match(reason(await as('Mira', buy)), /Bram is busy with Felling for Player/);
		assert.equal(gold.Player, 15);
		flags.add('felled');
		director.tick(0.1);
		flags.delete('felled');
		assert.deepEqual(events.map((e) => e.kind), ['posted', 'started', 'ended']);
		assert.match(reason(await as('Player', 'offer(to=Bram, give={"gold":15}, get={"Felling":3})')), /Felling is bought one at a time/);
		assert.equal((await as('Player', 'take_quest(Felling)')).status, 'ok', 'taking it is buying it');
		assert.deepEqual([gold.Player, gold.Bram, quests.quests[0].holders], [10, 10, ['Player']]);
	});

	it('puts a bought quest written with neither for= nor on= up on whom its price goes to, and has it repeat unless told not to', async () => {
		const { director, run, quests } = await board(new Set());
		assert.equal((await run(FELLING.replace('on=Bram, repeats=true, ', ''))).status, 'ok');
		assert.deepEqual([quests.quests[0].on, quests.quests[0].repeats], ['Bram', true]);
		assert.equal((await run(FELLING.replace('repeats=true', 'repeats=false'))).status, 'ok');
		assert.equal(quests.quests[0].repeats, undefined, 'sold once');
		assert.equal((await run(FELLING)).status, 'ok');
		assert.deepEqual(director.offers.all.map((o) => [o.from, o.give, o.get]), [['Bram', { Felling: 1 }, { gold: 5 }]]);
	});

	it('keeps whom a bought quest is under way for in a save, and does not begin it again', async () => {
		const { director, run, as, gold } = await board();
		gold.Player = 20;
		director.character('Player')!.kit = { verbs: ['offer'] };
		await run(FELLING);
		await as('Player', 'offer(to=Bram, give={"gold":5}, get={"Felling":1})');
		const again = await board();
		again.director.load(director.toJSON());
		again.gold.Player = 15;
		again.director.tick(0.1);
		assert.deepEqual([again.quests.quests[0].holders, again.quests.quests[0].starting, again.gold.Player], [['Player'], 'paid', 15]);
	});

	it('has a starting written by any but a gamemaster take pay only from me, to its giver or where it is up', async () => {
		const { as, reason } = await board(new Set(), { Mira: 2 });
		assert.match(reason(await as('Mira', FELLING.replace('on=Bram', 'on=Board, giver=Mira'))), /a starting takes pay only from me, to Mira or Board/);
		assert.match(reason(await as('Mira', FELLING.replace('on=Bram', 'on=Board, giver=Mira').replace('from=me, to=Bram', 'from=Sheriff, to=Mira'))), /takes pay only from me/);
		assert.equal((await as('Mira', FELLING.replace('on=Bram', 'on=Board, giver=Mira').replace('to=Bram', 'to=Mira'))).status, 'ok');
	});

	it('reads quest.done once what its starting commanded is through', async () => {
		const { director, run, as, gold, quests } = await board();
		gold.Player = 20;
		director.character('Player')!.kit = { verbs: ['offer'] };
		await run(FELLING.replace('tag(me, Served)', 'command(Bram) {\n\t\t\twait(seconds=1)\n\t\t}').replace('flag("felled")', 'quest.done'));
		await as('Player', 'offer(to=Bram, give={"gold":5}, get={"Felling":1})');
		director.tick(0.2);
		await sleep(5);
		assert.deepEqual(quests.quests[0].holders, ['Player'], 'under way while Bram works');
		for (let i = 0; i < 20; i++) {
			director.tick(0.2);
			await sleep(1);
		}
		assert.deepEqual(quests.quests[0].holders, [], 'done, and up again');
	});
	it('begins a quest where another ended, as hasEnded reads it, and lets its gamemaster rule on one by word', async () => {
		const flags = new Set<string>();
		const { director, run, events } = await glen(flags);
		assert.equal((await run(`quest(Rescue, for=Player, text="Free Mira") {
	ending(saved, when=flag("saved"))
	ending(lost, when=flag("lost"))
}
quest(Wedding, for=Player, text="Bring Mira a ring") {
	starting(invited, when=hasEnded(Rescue, "saved"))
	ending(wed, when=flag("ring"))
}
quest(Revenge, for=Player, text="Hunt the chief") {
	starting(sworn, when=hasEnded(Rescue, "lost"))
	ending(avenged, when=flag("chief"))
}`)).status, 'ok');
		flags.add('saved');
		director.tick(0.1);
		const quests = director.getQuests()!;
		const of = (name:string) => quests.quests.find((q) => q.name === name)!;
		assert.deepEqual([of('Wedding').holders, of('Revenge').holders], [['Player'], []]);
		assert.match((await run('end_quest(Wedding, wedd)')).reason as string, /Wedding has no ending "wedd": wed/);
		assert.equal((await run('end_quest(Revenge, avenged)')).status, 'ok', 'one still waiting is passed over');
		assert.equal(of('Revenge').ended?.ending, 'avenged');
		assert.ok(events.some((e) => e.kind === 'ended' && e.quest.name === 'Revenge'));
		assert.equal(director.isMet('Gamemaster', 'hasEnded(Player, Rescue, "saved") && timesEnded("Rescue", "Revenge.avenged") == 2'), true);
	});

	it('gives a gamemaster a quest of its own with for=me, and reads a gamemaster\'s quests as it sees the world, the game\'s watches asked of the taker', async () => {
		const { director, run } = await glen();
		const askedOf:string[] = [];
		director.addWatches({ hasRing: (body, runner) => {
			askedOf.push(runner.id);
			return false;
		} });
		assert.equal((await run('quest(Storm, for=me, text="The city must last five days") {\n\tending(survived, when=quest.seconds > 600)\n}')).status, 'ok');
		assert.equal((await run('quest(Wedding, for=Player, text="Bring Mira a ring") {\n\tending(wed, when=hasRing)\n}')).status, 'ok');
		director.tick(0.1);
		assert.ok(askedOf.includes('Player'));
		const gamemaster = director.gamemaster('Gamemaster')!;
		assert.match(director.getQuests()!.promptPart(gamemaster.mind)!.quests!, /^- Storm, yours: The city must last five days\. Ends: survived when quest\.seconds > 600\.$/m);
	});

	it('shows at most rows quests, those under way first, and counts the rest', async () => {
		const { director, run } = await glen();
		director.getQuests()!.configure({ rows: 2 });
		for (const name of ['A', 'B', 'C']) {
			await run(`quest(${name}, for=Player, giver=Mira, text="Do ${name}") {\n\tending(done, when=flag("${name}"))\n}`);
			director.tick(1);
		}
		const lines = director.getQuests()!.promptPart(director.character('Mira')!.mind!)!.quests!.split('\n');
		assert.deepEqual(lines.map((line) => line.slice(0, 4)), ['- C,', '- B,', '(and']);
	});

	it('reads me in a gamemaster\'s quest as whom it is for, written or not: others are all but them', async () => {
		const at:{ [id:string]:number[] } = { Player: [0, 0], Wolf: [3, 0], Mira: [500, 0] };
		const director = await new ArcDirector<string>()
			.withMind({ arcFormat: ArcFormat.Unconstrained, rethinkingThreshold: 0 })
			.withIntervals({ watch: 0, think: 0 })
			.addFake({ chat: async () => ({ content: 'wait()', toolCalls: [] }) })
			.withVerbs((v) => v.addStock().addStockGamemaster())
			.withQuests()
			.withDefaultKit({ verbs: ['say', 'wait', 'quest'] })
			.withWorld({ ...OPEN_WORLD, find: (id) => (id === 'Gamemaster' ? undefined : id), getInventory: () => undefined, geometry: { ...OPEN_WORLD.geometry!, nearRadius: 10, getPose: (id) => ({ point: at[id] ?? [900, 900], facing: [0, 1] }) } })
			.addCharacter('Player')
			.addCharacter('Wolf')
			.addCharacter('Mira', { mind: {} })
			.addGamemaster('Gamemaster')
			.connect();
		const post = (runner:ArcRunner<string>, name:string, when:string) => runner.enact(parseArcText(`quest(${name}, for=Player, text="Find the wolf") {\n\tending(found, when=${when})\n}`, runner.activeVerbs()));
		const gamemaster = director.gamemaster('Gamemaster')!;
		await post(gamemaster, 'Written', 'isNear(me, Wolf, 10)');
		await post(gamemaster, 'Unwritten', 'count(others.nearby(10)) > 0');
		await post(director.character('Mira')!, 'ByMira', 'count(others.nearby(10)) > 0');
		director.tick(1);
		await sleep(5);
		assert.deepEqual(director.getQuests()!.quests.map((q) => [q.name, q.ended?.ending]), [['Written', 'found'], ['Unwritten', 'found'], ['ByMira', 'found']]);
	});
});

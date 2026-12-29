import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ArcDirector } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import { dummyEntity } from '../expr/natives.js';
import type { ChatRequest } from '../inference/provider.js';
import { seeded } from '../random.js';
import { MAX_DICE, MAX_SIDES, parseDice, rollDice } from './DiceFeature.js';
import { ArcFormat } from './mind-types.js';

type Body = { id:string };

/** Mira, who thinks, and a gamemaster whose first thought rolls `dice`; every request is kept in `asked`. */
async function table(asked:ChatRequest[], dice = '2d6+1'):Promise<ArcDirector<Body>> {
	return new ArcDirector<Body>()
		.withMind({ arcFormat: ArcFormat.Unconstrained, rethinkingThreshold: 0 })
		.withIntervals({ watch: 0, think: 0 })
		.addFake({ chat: (req) => {
			asked.push(req);
			const isRolling = req.thread === 'Gamemaster' && !!req.tools?.some((tool) => tool.name === 'roll') && !req.messages.some((m) => m.role === 'tool');
			return isRolling ? { content: undefined, toolCalls: [{ id: 'r1', name: 'roll', arguments: JSON.stringify({ dice }) }] } : { content: 'pass()', toolCalls: [] };
		} })
		.withVerbs((v) => v.addStock().addStockGamemaster())
		.withDefaultKit({ verbs: ['say', 'wait'] })
		.withWorld({ find: (id) => ({ id }) })
		.onVerb((call) => ({ status: 'ok', verb: call.verb }))
		.addCharacter('Mira', { mind: {} })
		.addGamemaster('Gamemaster')
		.connect();
}

/** What the roll answered in `asked`. */
function rolled(asked:readonly ChatRequest[]):string | undefined {
	return asked.flatMap((req) => req.messages).find((m) => m.role === 'tool')?.content as string | undefined;
}

describe('DiceFeature', () => {
	it('reads dice notation: dice and numbers joined by + or -, spaces and case aside', () => {
		assert.deepEqual(parseDice('2d6+1d4-2'), [{ sign: 1, count: 2, sides: 6 }, { sign: 1, count: 1, sides: 4 }, { sign: -1, count: 2 }]);
		assert.deepEqual(parseDice(' D20 + 5 '), [{ sign: 1, count: 1, sides: 20 }, { sign: 1, count: 5 }]);
	});

	it('shows each die and the total, a line each roll', () => {
		const lines = rollDice('2d6+1d4-2', seeded(7), 2).split('\n');
		assert.equal(lines.length, 2);
		for (const line of lines) {
			const m = /^2d6\+1d4-2: (\d), (\d) \+ (\d) - 2 = (-?\d+)$/.exec(line);
			assert.ok(m, line);
			assert.equal(Number(m[4]), Number(m[1]) + Number(m[2]) + Number(m[3]) - 2);
		}
		assert.match(rollDice('1d20', seeded(7)), /^1d20: \d+$/, 'one die needs no total');
	});

	it('draws the same for the same seed', () => {
		assert.equal(rollDice('10d20', seeded(42), 3), rollDice('10d20', seeded(42), 3));
		assert.notEqual(rollDice('10d20', seeded(42)), rollDice('10d20', seeded(43)));
	});

	it('refuses bad notation and anything past the caps, in plain words', () => {
		for (const bad of ['', '2x6', '2d', 'd', '0d6', '2d6++1', '2d6+', 'roll 2d6']) {
			assert.throws(() => parseDice(bad), /^Error: dice is NdM dice and numbers joined by \+ or -, as in 2d6\+1\.$/, bad);
		}
		assert.throws(() => parseDice(`1d${MAX_SIDES + 1}`), /A die has 2 to 1000 sides/);
		assert.throws(() => parseDice('1d1'), /A die has 2 to 1000 sides/);
		assert.doesNotThrow(() => rollDice(`${MAX_DICE}d6`, seeded(1)));
		assert.throws(() => rollDice(`${MAX_DICE}d6+1d4`, seeded(1)), /At most 100 dice, and 100 rolls, in one call/);
		assert.throws(() => rollDice('20d6', seeded(1), 6), /At most 100 dice/, 'every roll counts');
		assert.doesNotThrow(() => rollDice('7', seeded(1), MAX_DICE));
		assert.throws(() => rollDice('7', seeded(1), MAX_DICE + 1), /100 rolls/, 'a roll of a plain number counts as one die');
	});

	it('is offered to a gamemaster by default and to no other mind, and withDice says whose instead', async () => {
		const director = await table([]);
		const gamemaster = director.gamemaster('Gamemaster')!;
		const mira = director.character('Mira')!;
		const roll = director.tools.get('roll')!;
		assert.ok(gamemaster.refreshKit().tools?.includes('roll'));
		assert.equal(roll.offered!(gamemaster.mind), true);
		assert.equal(roll.offered!(mira.mind!), false);
		director.withDice({ canRoll: (mind) => mind === mira.mind });
		assert.equal(roll.offered!(gamemaster.mind), false);
		assert.equal(roll.offered!(mira.mind!), true);
		director.dispose();
	});

	it('answers a gamemaster mid-thought, the same roll again at the same moment', async () => {
		const play = async (dice?:string):Promise<string | undefined> => {
			const asked:ChatRequest[] = [];
			const director = await table(asked, dice);
			await director.gamemaster('Gamemaster')!.mind.tick(1);
			director.dispose();
			return rolled(asked);
		};
		const first = await play();
		assert.match(first ?? '', /^2d6\+1: \d, \d \+ 1 = \d+$/);
		assert.equal(await play(), first);
		assert.equal(await play('2d6+'), '{"error":"dice is NdM dice and numbers joined by + or -, as in 2d6+1."}');
	});
});

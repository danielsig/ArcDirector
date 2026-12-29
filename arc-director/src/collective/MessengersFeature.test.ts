import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseArcText } from '../arc/arc-parse.js';
import type { ArcResult } from '../arc/arc-types.js';
import type { ArcRunner } from '../character/arc-runner.js';
import type { Character } from '../character/Character.js';
import { showNamingText } from '../character/text-with-ids.js';
import { ArcDirector } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import { Feature } from '../director/Feature.js';
import { internalsOf } from '../internals.js';
import { OPEN_WORLD } from '../testing/open-world.js';
import type { Vec } from '../world/world-types.js';
import type { MessengerEvent, MessengersOptions } from './MessengersFeature.js';
import { ArcFormat } from '../mind/mind-types.js';

/** Aldric may order Bram, of no collective of his. */
class Fealty extends Feature<string> {
	public override canCommand(runner:ArcRunner<string>, character:Character<string>):boolean {
		return runner.id === 'Aldric' && character.id === 'Bram';
	}
}

/**
 * Dawn's army on a line: Dawn at 0, Messenger1 beside her, Knight1 near, Knight2 and Knight3 far off at 40; an order reaches
 * five paces unless `options` say otherwise, and anyone steered somewhere walks a pace a step. Aldric, Bram and a Raven stand
 * apart, at 100 and 150.
 */
async function army(options:MessengersOptions<string> = {}) {
	const points = new Map<string, Vec>([['Dawn', [0, 0]], ['Messenger1', [1, 0]], ['Knight1', [3, 0]], ['Knight2', [40, 0]], ['Knight3', [40, 0]], ['Aldric', [100, 0]], ['Raven', [101, 0]], ['Bram', [150, 0]], ['Mast', [20, 0]]]);
	const fallen = new Set<string>();
	const events:MessengerEvent[] = [];
	const near = (a:string, b:string):boolean => Math.abs(points.get(a)![0] - points.get(b)![0]) <= 5;
	const director = await new ArcDirector<string>()
		.withMind({ arcFormat: ArcFormat.Unconstrained })
		.withPriorityMindQueue({ mayThink: () => false })
		.addFake({ chat: async () => ({ content: 'wait()', toolCalls: [] }) })
		.withVerbs((v) => v.addStock().addStockCollective().addStockGamemaster())
		.withDefaultKit({ verbs: ['command', 'tell', 'law', 'unlaw', 'wait', 'follow'] })
		.withWorld({
			...OPEN_WORLD,
			find: (id) => (points.has(id) ? id : undefined),
			hasFallen: (id) => fallen.has(id),
			geometry: { axes: OPEN_WORLD.geometry!.axes, getPose: (id) => (points.has(id) ? { point: points.get(id)! } : undefined) },
			routes: { ...OPEN_WORLD.routes!, steerToward: (id, to) => {
				const at = points.get(id)!;
				const step = Math.max(-1, Math.min(1, to[0] - at[0]));
				points.set(id, [at[0] + step, to[1]]);
				return at[0] + step === to[0];
			} },
		})
		.withMessengers({ carrier: 'Messenger', reaches: near, onOrder: (event) => events.push(event), ...options })
		.addFeature(new Fealty())
		.addCollective('North', {
			commander: 'Dawn',
			characters: { Dawn: {}, Messenger1: { tags: ['Messenger'] }, Knight1: { tags: ['Knight'] }, Knight2: { tags: ['Knight'] }, Knight3: { tags: ['Knight'] } },
		})
		.addCharacter('Aldric', { mind: {} })
		.addCharacter('Bram', { mind: {} })
		.addCharacter('Raven')
		.connect();
	/** `text` run as `who`'s own steps. */
	const run = (who:string, text:string):Promise<ArcResult> => director.arcRunner(who)!.enact(parseArcText(text, director.verbs));
	/** `seconds` of game time, half a second a tick, each tick's steps let run. */
	const pass = async (seconds:number):Promise<void> => {
		for (let s = 0; s < seconds; s += 0.5) {
			director.tick(0.5);
			await new Promise((resolve) => setImmediate(resolve));
		}
	};
	/** What `id` is ordered to wait for now, by its program's first step. */
	const waits = (id:string):unknown => director.character(id)!.programState()?.arc[0]?.args.seconds;
	return { director, points, fallen, events, run, pass, waits };
}

const reason = (result:ArcResult):string => showNamingText(result.reason ?? '');

describe('MessengersFeature', () => {
	it('lands an order at once on those in earshot, and on the rest when the nearest free messenger gets there, as one group', async () => {
		const { director, run, pass, waits, events } = await army();
		const given = await run('Dawn', 'command(units.filter("Knight")) { wait(seconds=99) }');
		assert.equal(given.status, 'ok');
		assert.match(reason(given), /Messenger1 carries it to Knight2, Knight3/);
		assert.deepEqual([waits('Knight1'), waits('Knight2')], [99, undefined], 'the far ones keep what they did');
		await pass(30);
		assert.deepEqual([waits('Knight2'), waits('Knight3')], [99, 99]);
		const tags = director.character('Knight2')!.tags;
		assert.ok(tags.some((tag) => director.character('Knight3')!.tags.includes(tag) && tag.startsWith('North')), 'reached together, one group');
		assert.deepEqual(events.map((event) => event.kind), ['sent', 'landed']);
		assert.deepEqual(events[1].to, ['Knight2', 'Knight3']);
		director.dispose();
	});

	it('lands at once on everyone from a giver with no body', async () => {
		const { director, run, waits } = await army();
		director.collective('North')!.commander = undefined;
		const given = await run('North', 'command(units.filter("Knight")) { wait(seconds=7) }');
		assert.equal(given.status, 'ok', reason(given));
		assert.deepEqual(['Knight1', 'Knight2', 'Knight3'].map(waits), [7, 7, 7]);
		director.dispose();
	});

	it('gives no order where no messenger is free, and names whom it does not reach', async () => {
		const { director, run, waits } = await army({ carrier: 'Scout' });
		const far = await run('Dawn', 'command(units.filter("Knight").filter(u => u.id != "Knight1")) { wait(seconds=5) }');
		assert.equal(far.status, 'failed');
		assert.equal(reason(far), 'your order does not reach Knight2, Knight3 from here, and no messenger is free');
		const some = await run('Dawn', 'command(units.filter("Knight")) { wait(seconds=5) }');
		assert.equal(some.status, 'ok');
		assert.match(reason(some), /does not reach Knight2, Knight3/);
		assert.equal(waits('Knight1'), 5);
		director.dispose();
	});

	it('loses what a messenger carried when it falls, and onOrder hears it lost', async () => {
		const { director, run, pass, waits, fallen, events } = await army();
		await run('Dawn', 'command(units.filter("Knight")) { wait(seconds=9) }');
		fallen.add('Messenger1');
		await pass(30);
		assert.equal(waits('Knight2'), undefined);
		assert.deepEqual(events.map((event) => event.kind), ['sent', 'lost']);
		director.dispose();
	});

	it('follows a receiver that moves', async () => {
		const { director, points, run, pass, waits } = await army();
		await run('Dawn', 'command(Knight2) { wait(seconds=3) }');
		points.set('Knight2', [-30, 0]);
		await pass(30);
		assert.equal(waits('Knight2'), 3);
		assert.ok(points.get('Messenger1')![0] < 0, 'it went after Knight2');
		director.dispose();
	});

	it('carries by a thing as the game moves it, landing on whom it reaches; reaches decides', async () => {
		const { director, points, run, pass, waits } = await army({ carrier: () => 'Mast', reaches: (a, b) => (a === 'Mast' ? points.get(b)![0] >= 40 : Math.abs(points.get(a)![0] - points.get(b)![0]) <= 5) });
		points.set('Knight3', [10, 0]);
		await run('Dawn', 'command(units.filter("Knight")) { wait(seconds=4) }');
		await pass(1);
		assert.deepEqual([waits('Knight2'), waits('Knight3')], [4, undefined], 'Knight2 sees the mast; Knight3 not yet');
		points.set('Knight3', [45, 0]);
		await pass(1);
		assert.equal(waits('Knight3'), 4);
		director.dispose();
	});

	it('keeps a later order over an earlier one that arrives after it', async () => {
		const { director, points, run, pass, waits } = await army({ carrier: () => 'Raven' });
		await run('Dawn', 'command(Knight2) { wait(seconds=1) }');
		await pass(1);
		points.set('Knight2', [2, 0]);
		await run('Dawn', 'command(Knight2) { wait(seconds=2) }');
		assert.equal(waits('Knight2'), 2, 'the newer order landed at once');
		await pass(120);
		assert.ok(Math.abs(points.get('Raven')![0] - 2) <= 5, 'the raven got there');
		assert.equal(waits('Knight2'), 2, 'the older one it brought is not kept');
		director.dispose();
	});

	it('says a carried tell came by its carrier', async () => {
		const { director, run, pass } = await army({ carrier: () => 'Raven' });
		const told = await run('Aldric', 'tell(who=Bram, text="March on the Keep")');
		assert.match(reason(told), /Raven carries it to Bram/);
		await pass(60);
		const word = director.character('Bram')!.mind!.events().find((event) => event.kind === 'Told');
		assert.ok(word);
		assert.equal(word.text, 'Word from Aldric, by Raven: March on the Keep');
		director.dispose();
	});

	it('goes on carrying after a load', async () => {
		const { director, run } = await army();
		await run('Dawn', 'command(Knight2) { wait(seconds=6) }');
		const saved = director.toJSON();
		const again = await army();
		again.director.load(saved);
		await again.pass(30);
		assert.equal(again.waits('Knight2'), 6);
		director.dispose();
		again.director.dispose();
	});

	it('tells the commander how far an order reaches, shows its messenger carrying orders and no program of it', async () => {
		const { director, run } = await army();
		await run('Dawn', 'command(Knight2) { wait(seconds=6) }');
		const north = director.collective('North')!;
		const prompt = north.promptSection(north.mind);
		assert.match(prompt, /\| Messenger1 \| Messenger \| — \| carrying orders \|/);
		assert.doesNotMatch(prompt, /carry_orders/);
		const part = director.getMessengers()!.promptPart(north.mind);
		assert.equal(part?.section, 'An order reaches at once only those in earshot of you. A messenger carries it to the rest: until it arrives they keep doing what they did.');
		director.dispose();
	});

	it('shows in a unit\'s roster row the newest order on its way to it, beside what it does now', async () => {
		const carriers = ['Raven', 'Messenger1'];
		const { director, run, pass } = await army({ carrier: () => carriers.shift() });
		await run('Dawn', 'command(Knight2) { follow(Knight1) }');
		await pass(1);
		await run('Dawn', 'command(Knight2) { follow(Dawn) }');
		const north = director.collective('North')!;
		const row = north.promptSection(north.mind).split('\n').find((line) => line.startsWith('| Knight2 |'));
		assert.match(row ?? '', /\| idle; Messenger1 brings an order \(following Dawn\) \|/);
		director.dispose();
	});

	it('carries a new law to far units where laws travel, who keep the old one until it comes', async () => {
		const { director, points, run, pass } = await army({ lawsTravelByMessenger: true });
		const north = director.collective('North')!;
		const lawOf = (id:string):string | undefined => (internalsOf(north).lawHandlersFor(director.character(id)!, () => true)[0]?.source as { watch?:string } | undefined)?.watch;
		await run('Dawn', 'law(watch=false, name=Hold) { wait(seconds=1) }');
		await pass(30);
		assert.equal(lawOf('Knight2'), 'false');
		points.set('Messenger1', [1, 0]);
		await run('Dawn', 'law(watch=true, name=Hold) { wait(seconds=1) }');
		assert.deepEqual([lawOf('Knight1'), lawOf('Knight2')], ['true', 'false']);
		await pass(30);
		assert.equal(lawOf('Knight2'), 'true');
		director.dispose();
	});

	it('lets laws travel for one collective and reach another\'s units at once, as lawsTravelByMessenger says of each', async () => {
		const { director, points, run } = await army({ lawsTravelByMessenger: (collective) => collective.id === 'North' });
		points.set('Dusk', [0, 0]);
		points.set('Scout', [40, 0]);
		director.addCollective('South', { commander: 'Dusk', characters: { Dusk: {}, Scout: {} } });
		const lawOf = (collective:string, id:string):string | undefined => (internalsOf(director.collective(collective)!).lawHandlersFor(director.character(id)!, () => true)[0]?.source as { watch?:string } | undefined)?.watch;
		await run('Dawn', 'law(watch=false, name=Hold) { wait(seconds=1) }');
		await run('Dusk', 'law(watch=false, name=Hold) { wait(seconds=1) }');
		assert.deepEqual([lawOf('North', 'Knight1'), lawOf('North', 'Knight2'), lawOf('South', 'Scout')], ['false', undefined, 'false']);
		director.dispose();
	});

	it('gives a law for allUnits to the commander and those in earshot at once, and keeps only whom it did not reach waiting', async () => {
		const { director, run } = await army({ carrier: undefined, lawsTravelByMessenger: true });
		const north = director.collective('North')!;
		const lawsOf = (id:string):string[] => internalsOf(north).lawHandlersFor(director.character(id)!, () => true).map((handler) => (handler.source as { name:string }).name);
		await run('Dawn', 'law(watch=true, name=Hold, who=allUnits) { wait(seconds=1) }');
		assert.deepEqual(['Dawn', 'Knight1', 'Knight2'].map(lawsOf), [['Hold'], ['Hold'], []]);
		const saved = director.getMessengers()!.toJSON() as { laws:{ [id:string]:{ unheardBy:string[] }[] } };
		assert.deepEqual(saved.laws.North.map((change) => change.unheardBy), [['Knight2', 'Knight3']]);
		director.removeCharacter('Knight2');
		director.removeCharacter('Knight3');
		assert.deepEqual(director.getMessengers()!.toJSON(), { orders: [], heard: { Messenger1: { North: 0 }, Knight1: { North: 0 } }, laws: {} }, 'nothing kept of those who left');
		director.dispose();
	});
});

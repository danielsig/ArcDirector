import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { STOCK_VERBS } from '../arc/stock-verbs.js';
import type { ArcRunner } from '../character/arc-runner.js';
import type { Character } from '../character/Character.js';
import type { Collective } from '../collective/Collective.js';
import { isRecord, type JsonValue } from '../json.js';
import { PriorityMindQueue } from '../think/queue.js';
import { ArcDirector } from './ArcDirector.js';
import './shortcuts.js';
import { Feature, type HeldReply } from './Feature.js';
import { Channel } from '../arc/Channel.js';
import type { Step } from '../arc/arc-types.js';
import type { Rejected } from '../arc/compile.js';
import type { Mind } from '../mind/mind.js';
import { ArcFormat } from '../mind/mind-types.js';

type Body = { id:string };

/** Writes down each hook it hears, under its name. */
class Recorder extends Feature<Body> {
	constructor(public readonly name:string, public readonly heard:string[], public override readonly order = 100) {
		super();
	}

	public override install():void {
		this.heard.push(`${this.name} install`);
	}
	public override beforeWatches():void {
		this.heard.push(`${this.name} beforeWatches`);
	}
	public override beforeMoves():void {
		this.heard.push(`${this.name} beforeMoves`);
	}
	public override afterMoves():void {
		this.heard.push(`${this.name} afterMoves`);
	}
	public override beforeThoughts():void {
		this.heard.push(`${this.name} beforeThoughts`);
	}
	public override runnerAdded(runner:ArcRunner<Body>):void {
		this.heard.push(`${this.name} added ${runner.id}`);
	}
	public override runnerRemoved(runner:ArcRunner<Body>):void {
		this.heard.push(`${this.name} removed ${runner.id}`);
	}
	public override characterMoved(character:Character<Body>, from?:Collective<Body>, to?:Collective<Body>):void {
		this.heard.push(`${this.name} moved ${character.id} ${from?.id ?? '-'} ${to?.id ?? '-'}`);
	}
}

/** Counts, and keeps its count over a save. */
class Tally extends Feature<Body> {
	public count = 0;
	public readonly loaded:(JsonValue | undefined)[] = [];
	public override readonly saveKey = 'tally';

	public override toJSON():JsonValue {
		return { count: this.count };
	}
	public override load(json:JsonValue | undefined):void {
		this.loaded.push(json);
		this.count = isRecord(json) && typeof json.count === 'number' ? json.count : 0;
	}
}

function director():ArcDirector<Body> {
	return new ArcDirector<Body>()
		.addFake()
		.withVerbs((v) => v.addStock())
		.withDefaultKit({ verbs: [...STOCK_VERBS] })
		.onVerb((call) => ({ status: 'ok', verb: call.verb }))
		.withWorld({ find: (id) => ({ id }) });
}

describe('Feature', () => {
	it('runs each tick hook in its gap, lowest order first, then in the order added', () => {
		const heard:string[] = [];
		const queue = new PriorityMindQueue();
		const sample = queue.tick.bind(queue);
		queue.tick = (dt, catalogs) => {
			heard.push('watches sampled');
			return sample(dt, catalogs);
		};
		const late = new Recorder('late', heard, 200);
		const first = new Recorder('first', heard);
		const second = new Recorder('second', heard);
		const built = director().withQueue(queue).addFeature(late).addFeature(first).addFeature(second);
		assert.equal(built.getFeature(Recorder), first);
		heard.length = 0;
		built.tick(0.1);
		const gaps = ['beforeWatches', 'beforeMoves', 'afterMoves', 'beforeThoughts'];
		assert.deepEqual(heard, gaps.flatMap((gap) => [
			...['first', 'second', 'late'].map((name) => `${name} ${gap}`),
			...gap === 'beforeWatches' ? ['watches sampled'] : [],
		]));
	});

	it('meets the runners: joining, moving, leaving', async () => {
		const heard:string[] = [];
		const built = director()
			.addCharacter('Ada', { mind: {} })
			.addCollective('Watch', { characters: { Bo: {} } });
		built.tick(0.1);
		// Added once the runners are wired, it meets everyone in it.
		built.addFeature(new Recorder('f', heard));
		assert.deepEqual(heard, ['f install', 'f added Ada', 'f added Watch', 'f added Bo']);
		heard.length = 0;
		built.character('Ada')!.collective = built.collective('Watch')!;
		assert.deepEqual(heard, ['f moved Ada - Watch']);
		heard.length = 0;
		built.removeCollective('Watch');
		assert.deepEqual(heard, ['f moved Bo Watch -', 'f moved Ada Watch -', 'f removed Watch']);
		heard.length = 0;
		built.removeCharacter('Ada');
		assert.deepEqual(heard, ['f removed Ada']);
	});

	it('belongs to one director', () => {
		const feature = new Recorder('f', []);
		director().addFeature(feature);
		assert.throws(() => director().addFeature(feature), /one director/);
	});

	it('keeps its state over a save, under its saveKey, whether restored before or after the runners are wired', () => {
		const first = director().addCharacter('Ada').addFeature(new Tally());
		first.getFeature(Tally)!.count = 7;
		const saved = JSON.parse(JSON.stringify(first.toJSON()));
		assert.deepEqual(saved.features.tally, { count: 7 });

		const early = director().addCharacter('Ada').addFeature(new Tally());
		early.load(saved);
		assert.deepEqual(early.getFeature(Tally)!.loaded, [], 'loads as the runners are wired');
		early.tick(0.1);
		assert.equal(early.getFeature(Tally)!.count, 7);

		const late = director().addCharacter('Ada').addFeature(new Tally());
		late.tick(0.1);
		late.getFeature(Tally)!.count = 2;
		late.load(saved);
		assert.equal(late.getFeature(Tally)!.count, 7);
	});

	it('ignores state no feature here saves as, and loads nothing for one the save lacks', () => {
		const saved = JSON.parse(JSON.stringify(director().addCharacter('Ada').toJSON()));
		saved.features.ghost = { haunts: 'Ada' };
		const next = director().addCharacter('Ada').addFeature(new Tally());
		next.getFeature(Tally)!.count = 3;
		next.load(saved);
		next.tick(0.1);
		assert.deepEqual(next.getFeature(Tally)!.loaded, [undefined]);
		assert.equal(next.getFeature(Tally)!.count, 0);
		assert.ok(next.character('Ada'));
	});

	it('refuses a second feature that saves under the same key', () => {
		assert.throws(() => director().addFeature(new Tally()).addFeature(new Tally()), /two features save as 'tally'/);
	});

	it('holds a reviewed step and what follows it until its review, runs what passes, and tells the writer why the rest did not', async () => {
		const marked:string[] = [];
		/** Turns down every part that asks for a bad quest. */
		class Judge extends Feature<Body> {
			public reviewed:string[][] = [];
			public override isReviewed(mind:Mind<Body>, step:Step):boolean {
				return step.verb === 'quest';
			}
			public override async review({ parts }:HeldReply<Body>):Promise<readonly Rejected[]> {
				this.reviewed = parts.map((part) => part.map((step) => String(step.args.text)));
				return parts.filter((part) => part.some((step) => step.args.text === 'bad')).map((steps) => ({ steps, reason: 'pays no gold' }));
			}
		}
		const judge = new Judge();
		const director = await new ArcDirector<Body>()
			.withMind({ arcFormat: ArcFormat.Unconstrained })
			.addFake({ chat: () => ({ content: 'mark("a") ; quest("bad") && mark("b") ; quest("good")', toolCalls: [] }) })
			.withVerbs((v) => v.addStock()
				.add('mark', { channels: Channel.None, args: { text: 'string' }, handler: (call) => {
					marked.push(String(call.args.text));
					return { status: 'ok', verb: 'mark' };
				} })
				.add('quest', { channels: Channel.None, args: { text: 'string' }, handler: (call) => {
					marked.push(`quest ${String(call.args.text)}`);
					return { status: 'ok', verb: 'quest' };
				} }))
			.withWorld({ find: (id) => ({ id }) })
			.addGamemaster('Keeper', { kit: { verbs: ['mark', 'quest'] } })
			.addGuard({ id: 'Guard', on: [] })
			.addFeature(judge)
			.connect();
		const keeper = director.gamemaster('Keeper')!;
		await keeper.mind.thinkNow();
		assert.deepEqual(judge.reviewed, [['bad', 'b'], ['good']], 'each unit from the first held step on, once');
		assert.deepEqual(marked, ['a', 'quest good']);
		assert.match(String(keeper.mind.lastResult?.reason), /quest then mark: pays no gold/);
	});

	it('turns down with a part the parts that name what it would have made', async () => {
		const marked:string[] = [];
		/** Turns down the quest, which makes what its text names. */
		class Judge extends Feature<Body> {
			public override isReviewed(mind:Mind<Body>, step:Step):boolean {
				return step.verb === 'quest';
			}
			public override isMaking(step:Step, name:string):boolean {
				return step.verb === 'quest' && step.args.text === name;
			}
			public override async review({ parts }:HeldReply<Body>):Promise<readonly Rejected[]> {
				return parts.filter((part) => part[0].verb === 'quest').map((steps) => ({ steps, reason: 'pays no gold' }));
			}
		}
		const director = await new ArcDirector<Body>()
			.withMind({ arcFormat: ArcFormat.Unconstrained })
			.addFake({ chat: () => ({ content: 'quest("Hunt") ; mark("Hunt") ; mark("else")', toolCalls: [] }) })
			.withVerbs((v) => v.addStock()
				.add('mark', { channels: Channel.None, args: { text: 'string' }, handler: (call) => {
					marked.push(String(call.args.text));
					return { status: 'ok', verb: 'mark' };
				} })
				.add('quest', { channels: Channel.None, args: { text: 'string' }, handler: () => ({ status: 'ok', verb: 'quest' }) }))
			.withWorld({ find: (id) => ({ id }) })
			.addGamemaster('Keeper', { kit: { verbs: ['mark', 'quest'] } })
			.addFeature(new Judge())
			.connect();
		await director.gamemaster('Keeper')!.mind.thinkNow();
		assert.deepEqual(marked, ['else']);
	});
});

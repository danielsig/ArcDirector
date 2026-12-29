import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Channel } from '../arc/Channel.js';
import { ArcDirector } from '../director/ArcDirector.js';
import { dummyEntity } from '../expr/natives.js';
import { chatContentText } from '../inference/provider.js';
import '../director/shortcuts.js';
import type { SimStage, WorldSim } from './SimulationFeature.js';
import { ArcFormat } from '../mind/mind-types.js';
import { internalsOf } from '../internals.js';

interface Body {
	id:string;
}

/** A sword as `forge` would make it. */
interface Sword {
	power:number;
}

/** An arena whose `Red` wins when its sword is above 50, at every seed; `staged` counts its stages, and `played` hears each play. */
function arena(staged:{ count:number }, played = ():void => {}):WorldSim<Body> {
	return {
		templates: { arena: { help: 'two fighters until one is down', seconds: 30, measures: { red_wins: { as: 'Red', watch: 'me is "winner"' } } } },
		stage: async (template, setup):Promise<SimStage<Body>> => {
			staged.count += 1;
			let won = false;
			const director = await new ArcDirector<Body>()
				.addFake()
				.withWorld({ find: (id) => ({ id }), getTags: () => (won ? ['winner'] : []) })
				.withVerbs((v) => v.addStock())
				.addCharacter('Red', { kit: { verbs: ['wait'] } })
				.connect();
			return {
				director,
				play: async () => {
					won = (setup as Sword).power > 50;
					played();
				},
			};
		},
	};
}

describe('SimulationFeature', () => {
	it('tries a step in the game\'s stage before it runs, and turns it down when its measures do not pass', async () => {
		const forged:number[] = [];
		const staged = { count: 0 };
		const director = await new ArcDirector<Body>()
			.withMind({ arcFormat: ArcFormat.Unconstrained })
			.addFake({ chat: () => ({ content: 'forge(power=99) ; forge(power=10)', toolCalls: [] }) })
			.withVerbs((v) => v.addStock()
				.add('forge', { channels: Channel.None, args: { power: 'number' }, makes: (call):Sword => ({ power: Number(call.args.power) }), handler: (call) => {
					forged.push(Number(call.args.power));
					return { status: 'ok', verb: 'forge' };
				} }))
			.withWorld({ find: (id) => ({ id }) })
			.addGamemaster('Smith', { kit: { verbs: ['forge'] } })
			.withSimulation({
				world: arena(staged),
				on: { forge: (sword:Sword) => ({ template: 'arena', runs: 4, setup: sword }) },
				passes: { arena: ({ red_wins, runs }) => red_wins < runs },
			})
			.connect();
		const smith = director.gamemaster('Smith')!;
		await smith.mind.thinkNow();
		assert.deepEqual(forged, [10]);
		assert.equal(staged.count, 8, 'four runs of each');
		assert.match(String(smith.mind.lastResult?.reason), /forge: it failed its trial: forge tried in arena \(two fighters until one is down\), 4 runs: red_wins 4/);
	});

	it('plays a trial asked again as before only once, its measures standing', async () => {
		const staged = { count: 0 };
		const director = await new ArcDirector<Body>()
			.withMind({ arcFormat: ArcFormat.Unconstrained })
			.addFake({ chat: () => ({ content: 'forge(power=10) ; forge(power=10) ; forge(power=20)', toolCalls: [] }) })
			.withVerbs((v) => v.addStock()
				.add('forge', { channels: Channel.None, args: { power: 'number' }, makes: (call):Sword => ({ power: Number(call.args.power) }), handler: () => ({ status: 'ok', verb: 'forge' }) }))
			.withWorld({ find: (id) => ({ id }) })
			.addGamemaster('Smith', { kit: { verbs: ['forge'] } })
			.withSimulation({ world: arena(staged), on: { forge: (sword:Sword) => ({ template: 'arena', runs: 2, setup: sword }) } })
			.connect();
		await director.gamemaster('Smith')!.mind.thinkNow();
		assert.equal(staged.count, 4, 'two runs of each sword, once');
		director.withSimulation({});
		await director.gamemaster('Smith')!.mind.thinkNow();
		assert.equal(staged.count, 8, 'played anew once configured again');
	});

	it('starts no run of a trial once its thought is stopped', async () => {
		const staged = { count: 0 };
		let stop = ():void => {};
		const director = await new ArcDirector<Body>()
			.withMind({ arcFormat: ArcFormat.Unconstrained })
			.addFake({ chat: () => ({ content: 'forge(power=10)', toolCalls: [] }) })
			.withVerbs((v) => v.addStock()
				.add('forge', { channels: Channel.None, args: { power: 'number' }, makes: (call):Sword => ({ power: Number(call.args.power) }), handler: () => ({ status: 'ok', verb: 'forge' }) }))
			.withWorld({ find: (id) => ({ id }) })
			.addGamemaster('Smith', { kit: { verbs: ['forge'] } })
			.withSimulation({ world: arena(staged, () => stop()), on: { forge: (sword:Sword) => ({ template: 'arena', runs: 4, setup: sword }) } })
			.connect();
		const { mind } = director.gamemaster('Smith')!;
		stop = () => internalsOf(director).runners.stopThinking(mind);
		await mind.thinkNow();
		assert.equal(staged.count, 1);
	});

	it('plays a part of a judge\'s case as its tool, and answers how its trials went', async () => {
		const judged:string[] = [];
		const director = await new ArcDirector<Body>()
			.withMind({ arcFormat: ArcFormat.Unconstrained })
			.addFake({ chat: (req) => {
				const prompt = req.messages.map((m) => chatContentText(m.content)).join('\n');
				if (prompt.startsWith('You check a plan')) {
					judged.push(prompt);
					return { content: '{"steps":[{"verb":"approve_plan"}]}', toolCalls: [] };
				}
				return { content: 'forge(power=99)', toolCalls: [] };
			} })
			.withVerbs((v) => v.addStock()
				.add('forge', { channels: Channel.None, args: { power: 'number' }, makes: (call):Sword => ({ power: Number(call.args.power) }), handler: () => ({ status: 'ok', verb: 'forge' }) }))
			.withWorld({ find: (id) => ({ id }) })
			.addGamemaster('Smith', { kit: { verbs: ['forge'] } })
			.withSimulation({ world: arena({ count: 0 }), on: { forge: (sword:Sword) => ({ template: 'arena', runs: 2, setup: sword }) } })
			.connect();
		director.addGuard({ id: 'Guard', on: ['forge'], ownTools: { simulate: director.getSimulation()!.judgeTool() }, always: ({ tools }) => tools.simulate({ part: 1 }) });
		await director.gamemaster('Smith')!.mind.thinkNow();
		assert.match(judged[0], /Looked up for you:\n\tsimulate: passed: forge tried in arena \(two fighters until one is down\), 2 runs: red_wins 2/);
	});
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { GAMEMASTER_PRECEDENCE } from '../character/Gamemaster.js';
import { ArcDirector } from '../director/ArcDirector.js';
import type { LeaseClaim, ModelRun } from '../director/ModelSlots.js';
import type { ChatRequest } from '../inference/provider.js';
import type { ThoughtEvent } from '../mind/mind-types.js';
import '../director/shortcuts.js';
import { JudgeCase } from './JudgeCase.js';
import { judgeVerbs } from './judge-verbs.js';
import { ArcFormat } from '../mind/mind-types.js';

describe('JudgeCase', () => {
	it('takes its model before every thought of the gamemaster it judges, and of any gamemaster', async () => {
		const director = await new ArcDirector<{ id:string }>()
			.addFake({ chat: () => ({ content: 'wait()', toolCalls: [] }) })
			.withVerbs((v) => v.addStock())
			.withWorld({ find: (id) => ({ id }) })
			.addGamemaster('Keeper', { mind: { precedence: 3 } })
			.addGamemaster('Warden', {})
			.connect();
		const claims:(LeaseClaim | undefined)[] = [];
		const run:ModelRun = (priority, work, signal, claim) => {
			claims.push(claim);
			return work(() => Promise.resolve({ content: '{"steps":[{"verb":"approve_plan"}]}', toolCalls: [] }));
		};
		const verbs = judgeVerbs(['approve_plan']);
		for (const id of ['Keeper', 'Warden']) {
			const lens = director.gamemaster(id)!.mind;
			await new JudgeCase({ lens, ask: { runner: director.gamemaster(id)! }, system: 'You judge.', body: [], question: 'Well?', verbs, tools: {}, toolRounds: 0, reasoningBudget: 0, format: ArcFormat.ArcJSON, run, priority: 0, judging: { judge: 'Guard', kind: 'guard', runner: id } }).decide();
		}
		assert.deepEqual(claims.map((claim) => claim?.precedence), [4, GAMEMASTER_PRECEDENCE + 1]);
	});

	it('asks and thinks as the judge, its kind and the runner it judges, with no body', async () => {
		const director = await new ArcDirector<{ id:string }>()
			.addFake({ chat: () => ({ content: 'wait()', toolCalls: [] }) })
			.withVerbs((v) => v.addStock())
			.withWorld({ find: (id) => ({ id }) })
			.addGamemaster('Keeper', {})
			.connect();
		const requests:ChatRequest[] = [];
		const run:ModelRun = (priority, work) => work((req) => {
			requests.push(req as ChatRequest);
			return Promise.resolve({ content: '{"steps":[{"verb":"approve_plan"}]}', toolCalls: [], reasoning: 'Fine.' });
		});
		const events:ThoughtEvent[] = [];
		const keeper = director.gamemaster('Keeper')!;
		await new JudgeCase({ lens: keeper.mind, ask: { runner: keeper }, system: 'You judge.', body: [], question: 'Well?', verbs: judgeVerbs(['approve_plan']), tools: {}, toolRounds: 0, reasoningBudget: 0, format: ArcFormat.ArcJSON, run, priority: 0, judging: { judge: 'Guard', kind: 'guard', runner: 'Keeper' }, watch: (event) => events.push(event) }).decide();
		assert.equal(requests[0].thread, 'Guard (guard of Keeper)');
		assert.deepEqual(events.map((event) => event.kind), ['start', 'reply', 'end']);
		assert.deepEqual(events[0], { kind: 'start', who: 'Guard (guard of Keeper)', why: 'Well?', judging: { judge: 'Guard', kind: 'guard', runner: 'Keeper' } });
		assert.deepEqual(events[1], { kind: 'reply', who: 'Guard (guard of Keeper)', reasoning: 'Fine.', arc: 'approve_plan()' });
	});

	it('offers and calls only the tools the mind it judges through is offered', async () => {
		const director = await new ArcDirector<{ id:string }>()
			.addFake({ chat: () => ({ content: 'wait()', toolCalls: [] }) })
			.withVerbs((v) => v.addStock())
			.withWorld({ find: (id) => ({ id }) })
			.addGamemaster('Keeper', {})
			.connect();
		const requests:ChatRequest[] = [];
		const run:ModelRun = (priority, work) => work((req) => {
			requests.push(req as ChatRequest);
			return Promise.resolve({ content: '{"steps":[{"verb":"approve_plan"}]}', toolCalls: [] });
		});
		const called:string[] = [];
		const tool = (name:string, offered:boolean) => ({ description: name, parameters: { type: 'object' }, offered: () => offered, handler: () => {
			called.push(name);
			return 'seen';
		} });
		const keeper = director.gamemaster('Keeper')!;
		const tools = { look: tool('look', true), picture: tool('picture', false) };
		await new JudgeCase({ lens: keeper.mind, ask: { runner: keeper }, system: 'You judge.', body: [], question: 'Well?', verbs: judgeVerbs(['approve_plan']), tools, always: (calls) => calls.picture().look(), toolRounds: 1, reasoningBudget: 0, format: ArcFormat.ArcJSON, run, priority: 0, judging: { judge: 'Guard', kind: 'guard', runner: 'Keeper' } }).decide();
		assert.deepEqual(called, ['look']);
		assert.match(JSON.stringify(requests[0].responseFormat), /"look"/);
		assert.doesNotMatch(JSON.stringify(requests[0].responseFormat), /"picture"/);
	});

	it('takes a tool as a step of its reply, and a verdict written beside one as the verdict', async () => {
		const director = await new ArcDirector<{ id:string }>()
			.addFake({ chat: () => ({ content: 'wait()', toolCalls: [] }) })
			.withVerbs((v) => v.addStock())
			.withWorld({ find: (id) => ({ id }) })
			.addGamemaster('Keeper', {})
			.connect();
		const replies = ['{"steps":[{"verb":"look","from":"west"}]}', '{"steps":[{"verb":"look"},{"verb":"approve_plan"}]}'];
		const run:ModelRun = (priority, work) => work(() => Promise.resolve({ content: replies.shift()!, toolCalls: [] }));
		const called:unknown[] = [];
		const look = { description: 'A look.', parameters: { type: 'object', properties: { from: { type: 'string' } } }, handler: (body:unknown, args:unknown) => {
			called.push(args);
			return 'seen';
		} };
		const keeper = director.gamemaster('Keeper')!;
		const verdict = await new JudgeCase({ lens: keeper.mind, ask: { runner: keeper }, system: 'You judge.', body: [], question: 'Well?', verbs: judgeVerbs(['approve_plan']), tools: { look }, toolRounds: 3, reasoningBudget: 0, format: ArcFormat.ArcJSON, run, priority: 0, judging: { judge: 'Guard', kind: 'guard', runner: 'Keeper' } }).decide();
		assert.deepEqual(called, [{ from: 'west' }]);
		assert.deepEqual(verdict?.map((step) => step.verb), ['approve_plan']);
	});
});

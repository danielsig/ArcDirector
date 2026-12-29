import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ArcDirector } from './ArcDirector.js';
import './shortcuts.js';
import { dummyEntity } from '../expr/natives.js';
import { showNamingText } from '../character/text-with-ids.js';
import { sleep } from '../turn.js';
import { internalsOf } from '../internals.js';
import { parseArcText } from '../arc/arc-parse.js';
import { ArcFormat } from '../mind/mind-types.js';

describe('Dispatcher', () => {
	it('refuses a step until what its requirements need of the doer holds, telling it in its own names', async () => {
		const tags:string[] = [];
		const rung:string[] = [];
		const director = new ArcDirector<string>()
			.withVerbs((v) => v.addStock().add('ring', { args: { target: 'id' }, handler: (call) => {
				rung.push(call.args.target as string);
				return { status: 'ok', verb: 'ring' };
			} }))
			.withWorld({
				find: (id) => (['Ann', 'Bell', 'Cook'].includes(id) ? id : undefined),
				getThings: () => ['Bell', 'Cook'],
				getTags: (id) => (id === 'Ann' ? tags : id === 'Cook' ? ['kitchen', 'character'] : ['character']),
			})
			.addCharacter('Ann', { kit: { verbs: ['ring'] } })
			.withRequirements([
				{ verb: 'ring', target: 'Bell', condition: 'me is "sitting"', reason: 'sit down to ring Bell' },
				{ verb: 'ring', target: 'kitchen', condition: 'me is "Cook"' },
			]);
		const ann = director.character('Ann')!;
		const told = (reason:unknown):string => showNamingText(reason as string, (id) => ({ Bell: 'the brass bell', Cook: 'Old Tom' })[id] ?? id);
		assert.equal(told((await ann.perform({ verb: 'ring', args: { target: 'Bell' } })).reason), 'sit down to ring the brass bell', 'each id in the reason in the mind\'s own names');
		tags.push('sitting');
		assert.equal((await ann.perform({ verb: 'ring', args: { target: 'Bell' } })).status, 'ok');
		assert.equal(told((await ann.perform({ verb: 'ring', args: { target: 'Cook' } })).reason), 'needs me is "Old Tom"', 'matched by a tag; with no reason, the condition, named as well');
		assert.deepEqual(rung, ['Bell'], 'a refused step never reaches its handler');
		assert.throws(() => director.withRequirements([{ verb: 'ring', to: 'Bell', condition: 'true' }]), /no arg to/);
		assert.throws(() => director.withRequirements([{ verb: 'chime', target: 'Bell', condition: 'true' }]), /no such verb/);
	});

	it('judges the steps a reply writes after one that has run, not that step again in the world it left', async () => {
		const asked:string[] = [];
		const said:string[] = [];
		let isBoHere = true;
		const pieces = ['say(text=Bye, to=Bo) ; ', 'say(text=Gone) ; ', 'say(text=Done)'];
		const director = new ArcDirector<string>()
			.withPriorityMindQueue({ processInterval: 0 })
			.withIntervals({ think: Infinity })
			.addFake({ chat: async (req) => {
				asked.push(String(req.messages.at(-1)?.content));
				// Only its first thought speaks to Bo, who is gone by the next.
				if (asked.length > 1) {
					return { content: 'say(text=Again)', toolCalls: [] };
				}
				for (const piece of pieces) {
					req.onDelta?.({ content: piece });
					await sleep(40);
				}
				return { content: pieces.join(''), toolCalls: [] };
			}, models: { fake: { maxParallel: 1 } } })
			.withMind({ arcFormat: ArcFormat.Unconstrained, repairRetries: 1 })
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: ['say'] })
			.onVerb((call) => {
				said.push(String(call.args.text));
				// Bo walks off once spoken to: the step that named him has run.
				isBoHere &&= call.args.to !== 'Bo';
				return { status: 'ok', verb: call.verb };
			})
			.withWorld({ find: (id) => (id === 'Ann' || (id === 'Bo' && isBoHere) ? id : undefined) })
			.addCharacter('Ann', { mind: { rethinkingThreshold: 0 }, identity: { role: 'Talks.' } });
		await director.connect();
		director.queue!.enqueueMajor('Ann');
		for (let t = 1; t <= 20; t++) {
			director.tick(1);
			await sleep(20);
		}
		director.dispose();
		assert.deepEqual(said.slice(0, 3), ['Bye', 'Gone', 'Done']);
		assert.ok(!asked.some((text) => /there is no Bo|did not run/.test(text)), 'nothing of the reply is sent back');
	});

	it('sends back a part of a reply whose first step aims at what is not there, whatever stood before it', () => {
		const director = new ArcDirector<string>()
			.withVerbs((v) => v.addStock())
			.withWorld({ find: (id) => (id === 'Ann' ? id : undefined) })
			.addCharacter('Ann', { kit: { verbs: ['say'] } });
		const problem = (arc:string, stood:string):string | undefined => internalsOf(director).dispatcher.arcProblem(director.character('Ann')!, parseArcText(arc, director.verbs), parseArcText(stood, director.verbs))?.message;
		assert.equal(problem('say(text=Hi, to=Bo)', 'say(text=Bye)'), 'there is no Bo');
		assert.equal(problem('say(text=Hi)', 'say(text=Bye, to=Bo)'), undefined, 'a step that stood is not judged again');
		director.dispose();
	});
});

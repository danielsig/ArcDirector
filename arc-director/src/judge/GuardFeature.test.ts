import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Channel } from '../arc/Channel.js';
import { ArcDirector } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import { chatContentText, type ChatRequest } from '../inference/provider.js';
import { ShownAnswer } from '../mind/ShownAnswer.js';
import { sleep } from '../turn.js';

interface Body {
	id:string;
}

/** A request's messages as the model reads them, one after another. */
function textOf(req:ChatRequest):string {
	return req.messages.map((m) => chatContentText(m.content)).join('\n');
}

/**
 * A director whose `Keeper` writes `replies` in turn (then `wait()`), and whose guard answers `verdict` (schema JSON).
 * A list of verdicts is answered in turn, and its last one from then on;
 * `asked` gets each guard request, `thoughts` each of the Keeper's.
 */
async function guarded(replies:string[], verdict:string | string[]) {
	const verdicts = [verdict].flat();
	const made:string[] = [];
	const asked:ChatRequest[] = [];
	const thoughts:ChatRequest[] = [];
	const director = await new ArcDirector<Body>()
		.withMind({ arcFormat: 'text' })
		.addFake({ chat: (req) => {
			if (chatContentText(req.messages[0]?.content).startsWith('You check a plan')) {
				asked.push(req);
				return { content: verdicts.length > 1 ? verdicts.shift()! : verdicts[0]!, toolCalls: [] };
			}
			thoughts.push(req);
			return { content: replies.shift() ?? 'wait()', toolCalls: [] };
		} })
		.withVerbs((v) => v.addStock()
			.add('mark', { channels: Channel.None, args: { text: 'string' }, handler: (call) => {
				made.push(String(call.args.text));
				return { status: 'ok', verb: 'mark' };
			} })
			.add('quest', { channels: Channel.None, args: { text: 'string' }, handler: (call) => {
				made.push(`quest ${String(call.args.text)}`);
				return { status: 'ok', verb: 'quest' };
			} }))
		.withWorld({ find: (id) => ({ id }) })
		.addGamemaster('Keeper', { kit: { verbs: ['mark', 'quest', 'wait'] }, mind: { skipStrategic: true } })
		.addGuard({ id: 'Guard', constraints: ['every quest pays its taker a reward'], tools: ['observe'], always: ({ tools }) => tools.observe({ expr: 'count(others)' }) })
		.connect();
	return { director, made, asked, thoughts };
}

describe('GuardFeature', () => {
	it('turns down the part it rejects, by number, and the writer is told why on the conversation it had', async () => {
		const { director, made, asked, thoughts } = await guarded(['mark("a") ; quest("bad") ; quest("good")'], '{"steps":[{"verb":"reject","part":1,"why":"it pays nothing"}]}');
		const keeper = director.gamemaster('Keeper')!;
		await keeper.mind.thinkNow();
		assert.deepEqual(made, ['a', 'quest good']);
		assert.match(String(keeper.mind.lastResult?.reason), /quest: it pays nothing/);
		const isTold = (req:ChatRequest):boolean => chatContentText(req.messages.at(-1)!.content).includes('it pays nothing');
		for (let i = 0; i < 10 && !thoughts.some(isTold); i++) {
			director.tick(0.5);
			await sleep(5);
		}
		const next = thoughts.find(isTold);
		assert.ok(next, 'the rejection wakes it');
		assert.deepEqual(next.messages.slice(0, 3).map((m) => m.role), ['system', 'user', 'assistant'], 'its last conversation goes on');
		assert.match(chatContentText(next.messages.at(-1)!.content), /it pays nothing/);
		assert.equal(asked.length, 1);
	});

	it('keeps a part turned down in mind only until a later reply passes', async () => {
		const reject = '{"steps":[{"verb":"reject","part":1,"why":"it pays nothing"}]}';
		const { director, thoughts } = await guarded(['quest("bad")', 'quest("good")', 'wait()'], [reject, '{"steps":[{"verb":"approve"}]}']);
		const keeper = director.gamemaster('Keeper')!;
		await keeper.mind.thinkNow();
		for (let i = 0; i < 10 && thoughts.length < 2; i++) {
			director.tick(0.5);
			await sleep(5);
		}
		keeper.mind.pushEvent({ kind: 'news', text: 'A crow lands.', major: true });
		for (let i = 0; i < 20 && thoughts.length < 3; i++) {
			director.tick(0.5);
			await sleep(5);
		}
		assert.ok(thoughts.length >= 3);
		assert.match(textOf(thoughts[1]!), /it pays nothing/, 'told once');
		assert.doesNotMatch(chatContentText(thoughts.at(-1)!.messages.at(-1)!.content), /it pays nothing/, 'gone from what it is told once a reply passed');
	});

	it('reads the parts as files not started, in Arc text, with its rules and what it looked up, and none of the writer\'s prompt', async () => {
		const { director, asked } = await guarded(['quest("one") ; quest("two")'], '{"steps":[{"verb":"approve"}]}');
		await director.gamemaster('Keeper')!.mind.thinkNow();
		const prompt = textOf(asked[0]);
		assert.match(prompt, /^You check a plan before it runs\. You only judge\.\nRules:\n- every quest pays its taker a reward\nreject\(part, why\)/);
		assert.ok(prompt.includes('part1.arc (not started)\n\tquest(one)\n\npart2.arc (not started)\n\tquest(two)'), prompt);
		assert.match(prompt, /Looked up for you:\n\tobserve: /);
		assert.doesNotMatch(prompt, /Watches are Arc expressions|backstory|Keeper\b(?! was asked)/);
		const schema = JSON.stringify(asked[0].responseFormat?.schema);
		assert.match(schema, /"reject"/);
		assert.match(schema, /"observe"/);
		assert.doesNotMatch(schema, /"quest"|"mark"|"fix"|"criteria"/);
	});

	it('lets every part run on approve', async () => {
		const { director, made } = await guarded(['quest("one") ; quest("two")'], '{"steps":[{"verb":"approve"}]}');
		const keeper = director.gamemaster('Keeper')!;
		await keeper.mind.thinkNow();
		assert.deepEqual(made, ['quest one', 'quest two']);
		assert.equal(keeper.mind.lastResult?.status, 'ok');
	});

	it('carries the picture a tool shows in the turn that holds its answer', async () => {
		const { director, asked } = await guarded(['quest("one")'], '{"steps":[{"verb":"approve"}]}');
		director.addGuard({
			id: 'Guard',
			ownTools: { look: { description: 'a picture', parameters: { type: 'object' }, handler: () => new ShownAnswer('drawn', [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }]) } },
			always: ({ tools }) => tools.look(),
		});
		await director.gamemaster('Keeper')!.mind.thinkNow();
		const content = asked[0].messages[1].content;
		assert.ok(Array.isArray(content));
		assert.match(chatContentText(content), /Looked up for you:\n\tlook: drawn/);
		assert.equal(content.filter((part) => part.type === 'image_url').length, 1);
	});

	it('gives no runner a verdict verb, and refuses a director verb named as one', async () => {
		const { director } = await guarded([], '{}');
		assert.ok(['approve', 'reject', 'fix', 'revert', 'criteria'].every((verb) => !director.verbs.has(verb)));
		assert.throws(() => new ArcDirector<Body>().withVerbs((v) => v.add('reject', { channels: Channel.None })), /'reject' is a judge's verdict/);
	});

	it('names a guard added with no id after its kind, numbered from the second on, and reconfigures the one an id names', () => {
		const director = new ArcDirector<Body>().addGuard().addGuard().addGuard({ id: 'Guard', on: [] });
		const guards = director.getGuards()!;
		assert.deepEqual(['Guard', 'Guard2', 'Guard3'].map((id) => guards.getJudge(id) !== undefined), [true, true, true]);
		assert.equal(guards.getJudge('Guard4'), undefined);
		assert.deepEqual(guards.getJudge('Guard')?.on, []);
	});
});

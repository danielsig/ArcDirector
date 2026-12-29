import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Channel } from '../arc/Channel.js';
import { ArcDirector } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import { chatContentText, type ChatRequest } from '../inference/provider.js';
import { ShownAnswer } from '../mind/ShownAnswer.js';
import type { SimStage, SimulationOptions, WorldSim } from '../world/SimulationFeature.js';
import { GUARD_OF_INVENTIONS, INVENTION_GUARD, INVENTION_RULE } from './GuardFeature.js';
import { sleep } from '../turn.js';
import { ArcFormat } from '../mind/mind-types.js';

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
		.withMind({ arcFormat: ArcFormat.Unconstrained })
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
			} })
			.add('box', { channels: Channel.None, args: { arc: 'arc' }, handler: () => {
				made.push('box');
				return { status: 'ok', verb: 'box' };
			} }))
		.withWorld({ find: (id) => ({ id }) })
		.addGamemaster('Keeper', { kit: { verbs: ['mark', 'quest', 'box', 'wait'] }, mind: { skipStrategic: true } })
		.addGuard({ id: 'Guard', constraints: ['every quest pays its taker a reward'], tools: ['observe'], always: ({ tools }) => tools.observe({ expr: 'count(others)' }) })
		.connect();
	return { director, made, asked, thoughts };
}

describe('GuardFeature', () => {
	it('turns down the part it rejects, by number, and the writer is told why on the conversation it had', async () => {
		const { director, made, asked, thoughts } = await guarded(['mark("a") ; quest("bad") ; quest("good")'], '{"steps":[{"verb":"reject_plan","part":1,"why":"it pays nothing"}]}');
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
		const reject = '{"steps":[{"verb":"reject_plan","part":1,"why":"it pays nothing"}]}';
		const { director, thoughts } = await guarded(['quest("bad")', 'quest("good")', 'wait()'], [reject, '{"steps":[{"verb":"approve_plan"}]}']);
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
		const { director, asked } = await guarded(['quest("one") ; quest("two")'], '{"steps":[{"verb":"approve_plan"}]}');
		await director.gamemaster('Keeper')!.mind.thinkNow();
		const prompt = textOf(asked[0]);
		assert.match(prompt, /^You check a plan before it runs\. You only judge\.\nRules:\n- every quest pays its taker a reward\nreject_plan\(part, why\)/);
		assert.ok(prompt.includes('part1.arc (not started)\n\tquest(one)\n\npart2.arc (not started)\n\tquest(two)'), prompt);
		assert.match(prompt, /Looked up for you:\n\tobserve: /);
		assert.doesNotMatch(prompt, /Watches are Arc expressions|backstory|Keeper\b(?! was asked)/);
		const schema = JSON.stringify(asked[0].responseFormat?.schema);
		assert.match(schema, /"reject_plan"/);
		assert.match(schema, /"observe"/);
		assert.doesNotMatch(schema, /"quest"|"mark"|"fix_build"|"set_criteria"/);
	});

	it('lets every part run on approve', async () => {
		const { director, made } = await guarded(['quest("one") ; quest("two")'], '{"steps":[{"verb":"approve_plan"}]}');
		const keeper = director.gamemaster('Keeper')!;
		await keeper.mind.thinkNow();
		assert.deepEqual(made, ['quest one', 'quest two']);
		assert.equal(keeper.mind.lastResult?.status, 'ok');
	});

	it('carries the picture a tool shows, with its caption, in the turn that holds its answer, each text its own paragraph', async () => {
		const { director, asked } = await guarded(['quest("one")'], '{"steps":[{"verb":"approve_plan"}]}');
		director.addGuard({
			id: 'Guard',
			ownTools: { look: { description: 'a picture', parameters: { type: 'object' }, handler: () => new ShownAnswer('drawn', [{ type: 'text', text: 'Your view.' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }]) } },
			always: ({ tools }) => tools.look(),
		});
		await director.gamemaster('Keeper')!.mind.thinkNow();
		const content = asked[0].messages[1].content;
		assert.ok(Array.isArray(content));
		assert.match(chatContentText(content), /Looked up for you:\n\tlook: drawn/);
		assert.equal(content.filter((part) => part.type === 'image_url').length, 1);
		assert.match(chatContentText(content), /\?\n\nYour view\./, 'the caption does not run on from the question');
	});

	it('gives no runner a verdict verb, and refuses a director verb named as one', async () => {
		const { director } = await guarded([], '{}');
		assert.ok(['approve_plan', 'reject_plan', 'approve_build', 'fix_build', 'revert_build', 'set_criteria'].every((verb) => !director.verbs.has(verb)));
		assert.throws(() => new ArcDirector<Body>().withVerbs((v) => v.add('reject_plan', { channels: Channel.None })), /'reject_plan' is a judge's verdict/);
	});

	it('names a guard added with no id after its kind, numbered from the second on, and reconfigures the one an id names', () => {
		const director = new ArcDirector<Body>().addGuard().addGuard().addGuard({ id: 'Guard', on: [] });
		const guards = director.getGuards()!;
		assert.deepEqual(['Guard', 'Guard2', 'Guard3'].map((id) => guards.getJudge(id) !== undefined), [true, true, true]);
		assert.equal(guards.getJudge('Guard4'), undefined);
		assert.deepEqual(guards.getJudge('Guard')?.on, []);
	});
	it('reads a guarded verb inside a block, and turns down the part that holds it', async () => {
		const { director, made, asked } = await guarded(['box() {\n\tquest("bad")\n}\nmark("a")'], '{"steps":[{"verb":"reject_plan","part":1,"why":"it pays nothing"}]}');
		await director.gamemaster('Keeper')!.mind.thinkNow();
		assert.equal(asked.length, 1);
		assert.ok(textOf(asked[0]!).includes('part1.arc (not started)\n\tbox {\n\t\tquest(bad)\n\t}'), textOf(asked[0]!));
		assert.ok(!made.includes('box'));
	});

	it('asks again once where no verdict comes, and with none still turns down every part it was asked, the writer told it was not at fault and shown it to send again', async () => {
		const { director, made, asked, thoughts } = await guarded(['quest("one") ; quest("two")'], 'wait()');
		const keeper = director.gamemaster('Keeper')!;
		await keeper.mind.thinkNow();
		assert.equal(asked.length, 4, 'each case has its one repair turn');
		assert.deepEqual(made, []);
		assert.equal(String(keeper.mind.lastResult?.reason), 'quest: could not be checked, so it did not run; it was not at fault: send it again as it was:\n\tquest(one)\n; quest: could not be checked, so it did not run; it was not at fault: send it again as it was:\n\tquest(two)\n');
		for (let i = 0; i < 10 && thoughts.length < 2; i++) {
			director.tick(0.5);
			await sleep(5);
		}
		assert.match(chatContentText(thoughts[1]!.messages.at(-1)!.content), /send it again as it was:\n\tquest\(two\)\n/);
	});

	it('counts an approval beside a rejection of no part as no verdict', async () => {
		const { director, made, asked } = await guarded(['quest("one")'], '{"steps":[{"verb":"approve_plan"},{"verb":"reject_plan","part":0,"why":""}]}');
		const keeper = director.gamemaster('Keeper')!;
		await keeper.mind.thinkNow();
		assert.deepEqual([asked.length, made], [2, []], 'asked again fresh');
		assert.match(String(keeper.mind.lastResult?.reason), /could not be checked/);
	});

	it('lets every part run where the case asked again approves', async () => {
		const { director, made, asked } = await guarded(['quest("one")'], ['wait()', 'wait()', '{"steps":[{"verb":"approve_plan"}]}']);
		await director.gamemaster('Keeper')!.mind.thinkNow();
		assert.deepEqual([asked.length, made], [3, ['quest one']]);
	});

	it('turns down every part it was asked, with its why, where it rejects a part there is none of', async () => {
		const { director, made } = await guarded(['quest("one") ; quest("two")'], '{"steps":[{"verb":"reject_plan","part":7,"why":"it pays too much"}]}');
		const keeper = director.gamemaster('Keeper')!;
		await keeper.mind.thinkNow();
		assert.deepEqual(made, []);
		assert.match(String(keeper.mind.lastResult?.reason), /it pays too much/);
	});
});

/** A stage where a bell is tried: every run rings true. */
const BELFRY:WorldSim<Body> = {
	templates: { belfry: { help: 'a bell rung in an empty tower', seconds: 1, measures: { rang: { as: 'Ringer', watch: 'true' } } } },
	stage: async ():Promise<SimStage<Body>> => {
		const director = await new ArcDirector<Body>().addFake().withVerbs((v) => v.addStock()).withWorld({ find: (id) => ({ id }) }).addCharacter('Ringer', { kit: { verbs: ['wait'] } }).connect();
		return { director, play: async () => undefined };
	},
};

/** A forge Edison, who has no gamemaster's say, may put controls on, beside a gamemaster that may too; the guard answers `verdict`. */
async function inventors(reply:string, verdict:string | string[], simulation?:SimulationOptions<Body>) {
	const verdicts = [verdict].flat();
	const asked:ChatRequest[] = [];
	const director = await new ArcDirector<Body>()
		.withMind({ arcFormat: ArcFormat.Unconstrained })
		.addFake({ chat: (req) => {
			if (chatContentText(req.messages[0]?.content).startsWith('You check a plan')) {
				asked.push(req);
				return { content: verdicts.length > 1 ? verdicts.shift()! : verdicts[0]!, toolCalls: [] };
			}
			return { content: reply, toolCalls: [] };
		} })
		.if(simulation !== undefined,
			(d) => d.withSimulation(simulation!),
		)
		.withVerbs((v) => v.addStock())
		.withTalk({ inRange: () => true, others: () => [], lasts: () => 0 })
		.withWorldbuilding({})
		.withControls()
		.withDials()
		.withWorld({ find: (id) => ({ id }) })
		.addCharacter('Edison', { mind: { skipStrategic: true }, kit: { verbs: ['add_control', 'say', 'operate'] } })
		.addGamemaster('Keeper', { kit: { verbs: ['add_control', 'wait'] }, mind: { skipStrategic: true } })
		.connect();
	return { director, asked };
}

const BELL = 'add_control(Bell) {\n\tbutton(Ring) {\n\t\tsay("Dong")\n\t}\n}';

describe('GuardFeature inventions', () => {
	it('judges what a writer that is no gamemaster adds by the game\'s rules alone, its stock rule until the game gives its own, and adds none it rejects', async () => {
		const { director, asked } = await inventors(BELL, '{"steps":[{"verb":"reject_plan","part":1,"why":"Edison cannot ring"}]}');
		const edison = director.character('Edison')!;
		await edison.mind!.thinkNow();
		const prompt = textOf(asked[0]!);
		assert.ok(prompt.includes(`Rules:\n- ${INVENTION_RULE}\n${GUARD_OF_INVENTIONS}`), prompt);
		assert.match(prompt, /The game says:\n\tMaker: Edison\. Its own powers: say, operate\.\n/);
		assert.equal(director.getControls()!.getPanel('Bell'), undefined);
		assert.match(String(edison.mind!.lastResult?.reason), /Edison cannot ring/);
		assert.equal(director.getGuards()!.getJudge(INVENTION_GUARD)?.reasoningBudget, 2048);
	});

	it('asks no guard of what a gamemaster adds beyond its own Guard, and none of another writer once the game turns its guard off', async () => {
		const { director, asked } = await inventors(BELL, '{"steps":[{"verb":"reject_plan","part":1,"why":"no"}]}');
		await director.gamemaster('Keeper')!.mind.thinkNow();
		assert.deepEqual([asked.length, director.getControls()!.getPanel('Bell')?.rows.length], [0, 1]);
		director.addGuard({ id: INVENTION_GUARD, on: [] });
		await director.character('Edison')!.mind!.thinkNow();
		assert.equal(asked.length, 0);
	});

	it('has the game\'s own allows turn down what it will before the guard reads the rest', async () => {
		const { director, asked } = await inventors(BELL, '{"steps":[{"verb":"approve_plan"}]}');
		const allowed:string[] = [];
		director.withInventions({ allows: async ({ writer, part }) => {
			allowed.push(`${writer.id} ${part[0]!.verb}`);
			return allowed.length > 1;
		} });
		const edison = director.character('Edison')!;
		await edison.mind!.thinkNow();
		assert.deepEqual([director.getControls()!.getPanel('Bell'), asked.length], [undefined, 0]);
		assert.match(String(edison.mind!.lastResult?.reason), /the game does not allow it/);
		await edison.mind!.thinkNow();
		assert.deepEqual([allowed, asked.length, director.getControls()!.getPanel('Bell')?.rows.length], [['Edison add_control', 'Edison add_control'], 1, 1]);
	});

	it('reads the game\'s rules in place of its stock one, and what the game says of the case: who added what it names, and its lore', async () => {
		const { director, asked } = await inventors('remove_control(Forge)', '{"steps":[{"verb":"approve_plan"}]}');
		director.getControls()!.addPanel({ on: 'Forge', writer: 'Keeper', rows: [{ kind: 'button', name: 'Curse', arc: [] }] });
		director.character('Edison')!.kit = { verbs: ['remove_control', 'say'] };
		const cases:string[] = [];
		director.addGuard({ id: INVENTION_GUARD, constraints: ['Only the one who made a curse may lift it'], lore: ({ named, verbs }, name) => {
			cases.push(`${named.join(' ')}; ${verbs.join(' ')}`);
			return [`${name('Keeper')} is a wizard of level 34`];
		} });
		await director.character('Edison')!.mind!.thinkNow();
		const prompt = textOf(asked[0]!);
		assert.match(prompt, /Rules:\n- Only the one who made a curse may lift it\nreject/);
		assert.doesNotMatch(prompt, new RegExp(INVENTION_RULE.replace('.', '\\.')));
		assert.match(prompt, /The game says:\n\tForge's controls were added by Keeper\n\tKeeper is a wizard of level 34\n/);
		assert.doesNotMatch(prompt, /Maker:/, 'the game\'s lore in place of the maker\'s powers');
		assert.deepEqual(cases, ['Forge Keeper; remove_control']);
	});

	it('tries an invention in the game\'s trial stages before its guard reads it, and lets the guard play it again with the tool', async () => {
		const simulation:SimulationOptions<Body> = { world: BELFRY, on: { add_control: () => ({ template: 'belfry', runs: 1 }) } };
		const { director, asked } = await inventors(BELL, ['{"steps":[{"verb":"simulate","part":1}]}', '{"steps":[{"verb":"approve_plan"}]}'], simulation);
		director.addGuard({ id: INVENTION_GUARD, ownTools: { simulate: director.getSimulation()!.judgeTool() } });
		await director.character('Edison')!.mind!.thinkNow();
		assert.match(textOf(asked[0]!), /Tried first:\n\tadd_control tried in belfry \(a bell rung in an empty tower\), 1 runs: rang 1/);
		assert.match(textOf(asked.at(-1)!), /passed: add_control tried in belfry/);
		assert.equal(director.getControls()!.getPanel('Bell')?.rows.length, 1);
	});
});

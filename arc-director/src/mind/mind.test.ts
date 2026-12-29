import { showNamingText } from '../character/text-with-ids.js';
import type { Arc, ArcResult } from '../arc/arc-types.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sleep } from '../turn.js';
import { STOCK_VERBS, VerbRegistry, STOCK_VERB_DEFS } from '../arc/stock-verbs.js';
import { FakeProvider, goToNamedInteractable, hashEmbed } from '../inference/fake.js';
import { DEFAULT_EXPLICIT_THINK_ALLOWED_INSIDE } from '../arc/validate.js';
import { chatContentText, type ChatRequest, type ChatResponse } from '../inference/provider.js';
import { formatSight, formatSightClauses } from '../perception/sight.js';
import type { SeenObject } from '../perception/perception-types.js';
import { soloCharacter, type SoloOptions } from '../testing/solo.js';
import { internalsOf } from '../internals.js';
import { MemoryPool } from '../memory/store.js';
import { refusedCall } from './prompt.js';
import type { Character, CharacterJSON } from '../character/Character.js';

/** A saved character, restored on its own. */
function restore<TEntity>(of:Character<TEntity>, json:CharacterJSON, deps:Omit<SoloOptions<TEntity>, 'id'>) {
	return soloCharacter<TEntity>({ ...deps, id: of.id }, json);
}
import { Axes } from '../world/axes.js';
import type { Vec } from '../world/world-types.js';
import { DEFAULT_YOU_SYMBOL, MapForm, MapLabel, type Landmark, type MapDrawing, type MapOptions, type MapView } from './map.js';
import { KNOWS_ALL } from '../character/NameBook.js';
import { TalkFeature } from './TalkFeature.js';
import { EchoHandling, type TalkSense } from './talk.js';
import { MapFeature } from './MapFeature.js';
import type { ShownAnswer } from './ShownAnswer.js';
import { KnowledgeFeature } from './KnowledgeFeature.js';
import { mindTools } from './mind.js';
import { ARC_FORMATS, ArcFormat, type MindEvent, type Sense, type ThoughtEvent, type ToolSpec } from './mind-types.js';
import { PriorityMindQueue } from '../think/queue.js';
import { buildCatalog, dummyEntity, SampleCache } from '../expr/index.js';

/** Every stock verb: registered, and in the kit. */
function stockVerbs():{ verbs:VerbRegistry; kit:{ verbs:readonly string[] } } {
	return { verbs: new VerbRegistry().addAll(STOCK_VERB_DEFS), kit: { verbs: STOCK_VERBS } };
}

type Body = { paragraph:string };

/** A feature as a solo mind has it: what it puts in the prompt, and its tool. */
function featured(feature:MapFeature<Body> | KnowledgeFeature<Body>):Pick<SoloOptions<Body>, 'features' | 'tools'> {
	return { features: [feature], tools: feature instanceof MapFeature ? { see_map: feature.tool } : { recall: mindTools<Body>().recall } };
}

/** A canvas that draws nothing, as no platform test has one. */
(globalThis as { OffscreenCanvas?:unknown }).OffscreenCanvas = class {
	public async convertToBlob():Promise<Blob> {
		return new Blob(['map'], { type: 'image/png' });
	}

	public getContext():unknown {
		const nothing = ():void => undefined;
		return { beginPath: nothing, arc: nothing, fill: nothing, fillRect: nothing, fillText: nothing, measureText: () => ({ width: 0 }) };
	}
};

/** A map about the origin, as a director's world would have it: `points` of things in the world, each a landmark; a picture unless `options` say. */
class TestMap extends MapFeature<Body> {
	public draws = 0;

	constructor(private readonly _points:{ readonly [name:string]:Vec } = {}, options:Partial<MapOptions> = {}, marks:Partial<Landmark> = {}) {
		super({
			draw: () => {
				this.draws += 1;
				return { colors: [[0x3d6e34]], landmarks: [...Object.keys(_points), 'Nowhere'].map((id) => ({ id, symbol: '🏠', ...marks })) };
			},
			form: MapForm.Picture,
			...options,
		});
	}

	protected override viewpoint():{ id:string; point:Vec; axes:Axes } {
		return { id: 'Guard', point: [0, 0], axes: Axes.Plane };
	}

	protected override pointOf(id:string):Vec | undefined {
		return this._points[id];
	}
}

/** Talk whose world says why there is no way to each id, as a director's world does. */
class WaysTalk extends TalkFeature<Body> {
	constructor(sense:TalkSense, private readonly _ways:(ids:readonly string[])=>(string | undefined)[]) {
		super(sense);
	}

	protected override ways(from:string, ids:readonly string[]):(string | undefined)[] {
		return this._ways(ids);
	}
}

/** A line `speakerID` said clearly, as TalkFeature delivers it. */
function heard(speakerID:string, text:string, to:string[] = []):MindEvent {
	return {
		kind: 'HeardSpeech',
		remember: true,
		text: `${speakerID} says${to.length > 0 ? ` to ${to.join(', ')}` : ''}: "${text}"`,
		tags: ['speech'],
		turn: { speakerID, to, text },
	};
}

/** The Current Conversation lines in a prompt. */
function conversationOf(prompt:string | undefined):string[] {
	const block = (prompt ?? '').split(/^Current Conversation \(.*\):\n/m)[1];
	return block ? block.split('\n\n')[0].split('\n') : [];
}

function named(id:string, extra:Partial<SeenObject> & { x?:number; z?:number } = {}):SeenObject {
	const { x, z, ...rest } = extra;
	return {
		id,
		point: [x ?? 0, z ?? 0],
		tags: extra.tags ?? [],
		...rest,
	};
}

function paragraph():string {
	return formatSight({
		self: { id: 'Guard', point: [0, 0] },
		ambient: 'damp stone hall',
		objects: [
			named('EastGate', {
				tags: ['door', 'landmark'],
				movable: false,
				interactable: true,
				x: 8,
				z: 0,
			}),
			named('OakA', { tags: ['tree'], x: -1, z: -10 }),
			named('OakB', { tags: ['tree'], x: 0, z: -10 }),
			named('OakC', { tags: ['tree'], x: 1, z: -10 }),
			named('OakD', { tags: ['tree'], x: 0.3, z: -9.4 }),
		],
	});
}

function perception():{ senses:{ [name:string]:Sense<Body> }; tools:{ [tool:string]:ToolSpec<Body> } } {
	return {
		senses: {
			environment: (body) => body?.paragraph,
		},
		tools: {},
	};
}

async function waitUntil(fn:()=>boolean, ms = 400):Promise<void> {
	const t0 = Date.now();
	while (!fn()) {
		if (Date.now() - t0 > ms) {
			throw new Error('timeout');
		}
		await new Promise((r) => setTimeout(r, 5));
	}
}

describe('Agent', () => {
	it('emits a go_to arc from a described scene', async () => {
		const scene = paragraph();
		assert.equal(scene.includes('EastGate'), true);
		assert.equal(scene.includes('trees'), true);
		assert.equal(scene.includes('cluster of'), false);

		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: {
				role: 'Walk to named interactables. Never emit coordinates.',
			},
			goals: [{ text: 'Go to EastGate', priority: 1 }],
			provider: new FakeProvider(goToNamedInteractable()),
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: scene }),
			model: 'fake',
		});
		const arc = await agent.mind!.tick(1);
		assert.ok(arc);
		assert.equal(arc[0].verb, 'go_to');
		assert.equal(arc[0].args.target, 'EastGate');

		const json = agent.toJSON();
		const restored = restore(agent, json, {
			provider: new FakeProvider(goToNamedInteractable()),
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: scene }),
			model: 'fake',
		});
		assert.equal(restored.id, 'Guard');
		assert.equal(restored.persona.goals[0].text, 'Go to EastGate');
	});

	it('can tool-call recall before the arc', async () => {
		let sawRecall = false;
		const scene = paragraph();
		const provider = new FakeProvider((req) => {
			const hasToolResult = req.messages.some((m) => m.role === 'tool');
			if (!hasToolResult && req.tools?.some((t) => t.name === 'recall')) {
				sawRecall = true;
				return {
					content: undefined,
					toolCalls: [{
						id: 'call_recall',
						name: 'recall',
						arguments: JSON.stringify({ query: 'gate' }),
					}],
				};
			}
			return goToNamedInteractable()(req);
		}, (texts) => texts.map((t) => hashEmbed(t)));

		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			goals: [{ text: 'Go to EastGate' }],
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: scene }),
			// Native tool calls, as a model whose Arc text nothing holds makes them.
			arcFormat: ArcFormat.Unconstrained,
			model: 'fake',
		});
		await agent.mind!.memory.remember('EastGate is the door in the east wall', ['gate', 'EastGate'], 0);
		const arc = await agent.mind!.tick(1);
		assert.equal(sawRecall, true);
		assert.equal(arc?.[0].verb, 'go_to');
		assert.equal(arc?.[0].args.target, 'EastGate');
	});

	it('holds Arc text to the reply grammar where its server takes one, and reads a reply that is one tool call alone as that call', async () => {
		const seen:ChatRequest[] = [];
		const provider = new FakeProvider((req) => {
			seen.push(req);
			if (req.responseFormat?.name === 'lookup_facts') {
				return { content: '{"text":"EastGate is the door in the east wall."}', toolCalls: [] };
			}
			return { content: seen.filter((one) => one.grammar).length > 1 ? 'go_to(EastGate)' : 'recall(query="gate")', toolCalls: [] };
		}, (texts) => texts.map((t) => hashEmbed(t)));
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			goals: [{ text: 'Go to EastGate' }],
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			arcFormat: ArcFormat.ArcText,
			takesGrammar: true,
			model: 'fake',
		});
		await agent.mind!.memory.remember('EastGate is the door in the east wall', ['gate', 'EastGate'], 0);
		const arc = await agent.mind!.tick(1);
		assert.equal(agent.mind!.arcFormat, ArcFormat.ArcText);
		assert.match(seen[0].grammar ?? '', /^reply ::= ws \(tool \| program\) ws\n/);
		assert.match(seen[0].grammar ?? '', /\nt-recall ::= "recall\(" /);
		assert.deepEqual([seen[0].responseFormat, seen[0].tools], [undefined, undefined], 'no schema, and no native tools beside a grammar');
		assert.match(chatContentText(seen[0].messages[0].content), /Call one by replying recall\(query="…"\)\./);
		const facts = seen.find((req) => req.responseFormat?.name === 'lookup_facts');
		assert.match(chatContentText(facts?.messages.at(-1)?.content), /^recall: [^]*\nLook up something else, or reply with the steps\./, 'answered as a call, not as a tool written where the Arc goes');
		assert.deepEqual([arc?.[0].verb, arc?.[0].args.target], ['go_to', 'EastGate']);
	});

	describe('holds every turn of a thought in Arc text to the reply grammar', () => {
		/** The Arc requests of a thought whose replies are `replies` in turn; a lookup's facts are asked apart, with their schema. */
		const arcRequests = async (replies:Omit<ChatResponse, 'toolCalls'>[]):Promise<ChatRequest[]> => {
			const seen:ChatRequest[] = [];
			const provider = new FakeProvider((req) => {
				if (req.responseFormat) {
					return { content: '{"text":"EastGate is the door in the east wall."}', toolCalls: [] };
				}
				seen.push(req);
				return { ...replies[Math.min(seen.length, replies.length) - 1], toolCalls: [] };
			}, (texts) => texts.map((t) => hashEmbed(t)));
			const agent = soloCharacter<Body>({
				id: 'Guard',
				identity: { role: 'guard' },
				goals: [{ text: 'Go to EastGate' }],
				provider,
				...stockVerbs(),
				...perception(),
				body: () => ({ paragraph: paragraph() }),
				arcFormat: ArcFormat.ArcText,
				takesGrammar: true,
				repairRetries: 1,
				model: 'fake',
			});
			const arc = await agent.mind!.tick(1);
			assert.deepEqual([arc?.[0].verb, arc?.[0].args.target], ['go_to', 'EastGate']);
			return seen;
		};
		const isHeld = (req:ChatRequest):boolean => /^reply ::= /.test(req.grammar ?? '');

		it('after a tool called by the reply', async () => {
			const seen = await arcRequests([{ content: 'recall(query="gate")' }, { content: 'go_to(EastGate)' }]);
			assert.deepEqual(seen.map(isHeld), [true, true]);
		});

		it('on a repair', async () => {
			const seen = await arcRequests([{ content: 'jump(EastGate)' }, { content: 'go_to(EastGate)' }]);
			assert.deepEqual(seen.map(isHeld), [true, true]);
		});

		it('answering from reasoning cut short', async () => {
			const seen = await arcRequests([{ content: '', reasoning: 'I should walk to the gate.', truncated: true }, { content: 'go_to(EastGate)' }]);
			assert.deepEqual(seen.map(isHeld), [true, true]);
			assert.equal(seen[1].enableReasoning, false);
		});

		it('asked for the Arc after a reply with none', async () => {
			const seen = await arcRequests([{ content: '' }, { content: 'go_to(EastGate)' }]);
			assert.deepEqual(seen.map(isHeld), [true, true]);
		});
	});

	it('recalls a speech line only after it leaves the conversation', async () => {
		const users:string[] = [];
		const provider = new FakeProvider((req) => {
			users.push(String(req.messages[req.messages.length - 1]?.content ?? ''));
			return {
				content: JSON.stringify({ steps: [{ verb: 'wait', seconds: 1 }] }),
				toolCalls: [],
			};
		});
		const agent = soloCharacter<Body>({
			id: 'Forager',
			identity: { role: 'forager' },
			goals: [{ text: 'Trade FireMushroom for SilverTrout.' }],
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			minThoughtInterval: 0,
			toolRounds: 0,
			repairRetries: 0,
			strategicInterval: 0,
			conversationCap: 160,
		});
		agent.mind!.pushEvent(heard('BridgeKeeper', 'The bridge fee is FireMushroom.', ['Forager']));
		await agent.mind!.tick(1);
		assert.deepEqual(conversationOf(users[0]), ['BridgeKeeper (to you): The bridge fee is FireMushroom.']);
		assert.doesNotMatch(users[0] ?? '', /You remember:[^]*bridge fee/);
		assert.ok(agent.persona.memory.all().some((row) => row.text.includes('bridge fee')));
		for (let i = 0; i < 10; i++) {
			agent.mind!.pushEvent(heard('Player', `Noise ${i}.`));
		}
		users.length = 0;
		await agent.mind!.tick(2);
		assert.equal(conversationOf(users[0]).some((line) => line.startsWith('BridgeKeeper')), false);
		assert.match(users[0] ?? '', /You remember:[^]*bridge fee is FireMushroom/);
	});

	it('keeps last-seen of a name after it leaves sight, and nothing for names it only heard of', async () => {
		const sight = {
			self: { id: 'Angler', point: [0, 0] },
			objects: [named('Forager', { tags: ['character'], x: 3, z: 0 })],
		};
		let scene = `${formatSight(sight)} Carrying: Purse, Knife.`;
		const users:string[] = [];
		const provider = new FakeProvider((req) => {
			users.push(String(req.messages[req.messages.length - 1]?.content ?? ''));
			return {
				content: JSON.stringify({ steps: [{ verb: 'wait', seconds: 1 }] }),
				toolCalls: [],
			};
		});
		const agent = soloCharacter<Body>({
			id: 'Angler',
			identity: { role: 'angler' },
			goals: [{ text: 'Pay Forager with SilverTrout.' }],
			provider,
			...stockVerbs(),
			senses: {
				environment: (body) => body?.paragraph,
			},
			tools: {},
			body: () => ({ paragraph: scene }),
			model: 'fake',
			minThoughtInterval: 0,
			toolRounds: 0,
			repairRetries: 0,
			strategicInterval: 0,
		});
		internalsOf(agent.mind!).sighted(formatSightClauses(sight));
		await agent.mind!.tick(1);
		assert.equal((users[0] ?? '').includes('You last saw Forager'), false);
		scene = 'empty grass.';
		users.length = 0;
		await agent.mind!.tick(2);
		assert.match(users[0] ?? '', /You last saw Forager/);
		const seen = agent.persona.memory.all().filter((r) => r.tags.includes('seen')).map((r) => r.text);
		assert.deepEqual(seen.map((text) => text.split(':')[0]), [`${agent.id} last saw Forager`]);
	});

	it('remembers no sighting of what it could not make out, and forgets where it last saw one who has fallen', async () => {
		let fallen = false;
		const agent = soloCharacter<Body>({
			id: 'Angler',
			identity: { role: 'angler' },
			goals: [{ text: 'Fish.' }],
			provider: new FakeProvider(() => ({ content: JSON.stringify({ steps: [{ verb: 'wait', seconds: 1 }] }), toolCalls: [] })),
			...stockVerbs(),
			senses: { environment: (body) => body?.paragraph },
			tools: {},
			body: () => ({ paragraph: 'empty grass.' }),
			model: 'fake',
			minThoughtInterval: 0,
			toolRounds: 0,
			repairRetries: 0,
			strategicInterval: 0,
			hasFallen: (id) => fallen && id === 'Reaver',
		});
		const seen = ():string[] => agent.persona.memory.all().filter((r) => r.tags.includes('seen')).map((r) => r.text);
		internalsOf(agent.mind!).sighted([
			{ text: 'Reaver (1/14 hp, foe Knight) 2 paces in front of you', claimedIDs: ['Reaver'] },
			{ text: 'FigureA 9 paces to your left', claimedIDs: [] },
		]);
		await agent.mind!.tick(1);
		assert.deepEqual(seen(), [`${agent.id} last saw Reaver: Reaver (1/14 hp, foe Knight) 2 paces in front of you`], 'nothing of what it could not make out');
		fallen = true;
		await agent.mind!.tick(2);
		assert.deepEqual(seen(), [], 'its stale health is gone with it');
	});

	it('recalls only what its prompt does not show, and says so when that is nothing', async () => {
		const agent = soloCharacter<Body>({
			id: 'Brannoc',
			identity: { role: 'knight' },
			goals: [{ text: 'Win.' }],
			provider: new FakeProvider(() => ({ content: JSON.stringify({ steps: [{ verb: 'wait', seconds: 1 }] }), toolCalls: [] })),
			...stockVerbs(),
			senses: { environment: (body) => body?.paragraph },
			tools: {},
			body: () => ({ paragraph: 'empty grass.' }),
			model: 'fake',
			minThoughtInterval: 0,
			toolRounds: 0,
			repairRetries: 0,
			strategicInterval: 0,
		});
		agent.mind!.ingestResult({ status: 'failed', verb: 'cleave', reason: 'Reaver1 has already fallen' });
		await agent.mind!.tick(1);
		assert.deepEqual(await agent.mind!.memory.recall({ query: 'Reaver1' }), [], 'its last result is on screen, as a fact kept too');
		assert.equal(agent.mind!.memory.nothingMore({ query: 'Reaver1' }), 'Nothing more on "Reaver1" than what you see and hear above. Do not recall it again: ask someone who might know, or wander(until).');
		await agent.mind!.memory.remember('Reaver1 hid a key under the well');
		assert.deepEqual(await agent.mind!.memory.recall({ query: 'Reaver1' }), ['moments ago: Reaver1 hid a key under the well'], 'how long ago, then what');
	});

	it('recalls whole memories by how well they match until the next does not fit, and always the best one', async () => {
		const agent = soloCharacter<Body>({
			id: 'Brannoc',
			identity: { role: 'knight' },
			goals: [{ text: 'Win.' }],
			provider: new FakeProvider(() => ({ content: 'wait(1)', toolCalls: [] })),
			...stockVerbs(),
			tools: {},
			body: () => ({ paragraph: '' }),
			model: 'fake',
		});
		const memory = agent.mind!.memory;
		for (const note of ['Reaver1 hid the key under the well.', 'Reaver1 sold a key to a tinker from the far northern hills, who left at dawn on the old road.', 'Reaver1 sleeps.']) {
			await memory.remember(note);
		}
		const best = 'moments ago: Reaver1 hid the key under the well.';
		const long = 'moments ago: Reaver1 sold a key to a tinker from the far northern hills, who left at dawn on the old road.';
		const short = 'moments ago: Reaver1 sleeps.';
		const recalled = async (letters:number):Promise<string[]> => {
			agent.mind!.settings.recallLetters = letters;
			return memory.recall({ query: 'Reaver1 key well' });
		};
		assert.deepEqual(await recalled(1000), [best, long, short]);
		assert.deepEqual(await recalled(best.length + short.length), [best], 'the long one ends it: no shorter one behind it is taken in its place');
		assert.deepEqual(await recalled(1), [best], 'the best one, though it is longer than the room');
		agent.mind!.settings.recallLetters = 1000;
		assert.deepEqual(await memory.recall({ query: 'Reaver1 key well', k: 2 }), [best, long], 'a k it is called with caps the rows');
	});

	it('fits recall by letters best first, then shows what fit newest first, so an older best one always shows', async () => {
		const agent = soloCharacter<Body>({
			id: 'Brannoc',
			identity: { role: 'knight' },
			goals: [{ text: 'Win.' }],
			provider: new FakeProvider(() => ({ content: 'wait(1)', toolCalls: [] })),
			...stockVerbs(),
			tools: {},
			body: () => ({ paragraph: '' }),
			model: 'fake',
		});
		const memory = agent.mind!.memory;
		await memory.remember('Reaver1 hid the key under the well.', [], 0);
		await memory.remember('Reaver1 sleeps by the key.', [], 10);
		await memory.remember('Reaver1 walked by.', [], 20);
		const recalled = async (letters:number):Promise<string[]> => {
			agent.mind!.settings.recallLetters = letters;
			return (await memory.recall({ query: 'Reaver1 key well' })).map((line) => line.replace(/^.*?: /, ''));
		};
		assert.deepEqual(await recalled(1), ['Reaver1 hid the key under the well.'], 'the best, though older');
		assert.deepEqual(await recalled(1000), ['Reaver1 walked by.', 'Reaver1 sleeps by the key.', 'Reaver1 hid the key under the well.'], 'newest first');
	});

	it('says its last result once, as Last verb result, not again among the recent lines', async () => {
		const users:string[] = [];
		const agent = soloCharacter<Body>({
			id: 'Brannoc',
			identity: { role: 'knight' },
			goals: [{ text: 'Win.' }],
			provider: new FakeProvider((req) => {
				users.push(chatContentText(req.messages[req.messages.length - 1].content));
				return { content: JSON.stringify({ steps: [{ verb: 'wait', seconds: 1 }] }), toolCalls: [] };
			}),
			...stockVerbs(),
			senses: { environment: (body) => body?.paragraph },
			tools: {},
			body: () => ({ paragraph: 'empty grass.' }),
			model: 'fake',
			minThoughtInterval: 0,
			toolRounds: 0,
			repairRetries: 0,
			strategicInterval: 0,
		});
		agent.mind!.ingestResult({ status: 'failed', verb: 'cleave', reason: 'Reaver1 has already fallen' });
		await agent.mind!.tick(1);
		assert.match(users[0], /Last verb result: cleave failed — Reaver1 has already fallen/);
		assert.equal(users[0].match(/has already fallen/g)?.length, 1);
		agent.mind!.ingestResult({ status: 'failed', verb: 'think', reason: 'your reply was not a valid Arc' }, false);
		await agent.mind!.tick(2);
		assert.match(users[1], /Last verb result: think failed/);
		await agent.mind!.tick(3);
		assert.doesNotMatch(users[2], /think failed/, 'a reply that stands ends it');
	});

	it('retries a bad arc on the same thread, without the bad reply, when the host sets arcRetryCap', async () => {
		let calls = 0;
		const scene = paragraph();
		const provider = new FakeProvider((req) => {
			calls += 1;
			if (calls === 1) {
				return { content: '{"nope":true}', toolCalls: [] };
			}
			const last = req.messages[req.messages.length - 1];
			assert.equal(last?.role, 'user');
			assert.match(String(last?.content), /not a valid Arc/);
			assert.equal(req.messages.some((m) => m.role === 'system'), true);
			assert.equal(req.messages.some((m) => String(m.content).includes('"nope"')), false, 'a model shown its bad reply copies it');
			assert.equal(req.messages.some((m) => m.role === 'user' && String(m.content).includes('EastGate')), true);
			return {
				content: JSON.stringify({ steps: [{ verb: 'go_to', target: 'EastGate' }] }),
				toolCalls: [],
			};
		});
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			goals: [{ text: 'Go to EastGate' }],
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: scene }),
			model: 'fake',
			toolRounds: 0,
			repairRetries: 2,
		});
		const arc = await agent.mind!.tick(1);
		assert.equal(calls, 2);
		assert.equal(arc?.[0].verb, 'go_to');
		assert.equal(arc?.[0].args.target, 'EastGate');
	});

	it('sends a choose with fewer choices than minChoices back for repair, and asks for that many in the prompt', async () => {
		const replies = [
			'loop {\n\tchoose("hold") {\n\t\twait: wait(1)\n\t\twander: wander()\n\t}\n}',
			'loop {\n\tchoose("hold") {\n\t\twait: wait(1)\n\t\twander: wander()\n\t\tgo: go_to(EastGate)\n\t}\n}',
		];
		const asked:string[] = [];
		const provider = new FakeProvider((req) => {
			asked.push(String(req.messages.at(-1)?.content));
			if (asked.length === 1) {
				assert.match(chatContentText(req.messages[0]!.content), /Give it 3 to 5 choices/);
			}
			return { content: replies[asked.length - 1]!, toolCalls: [] };
		});
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			provider,
			...stockVerbs(),
			...perception(),
			systemOne: () => async () => ({ name: 'wait' }),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			toolRounds: 0,
			arcFormat: ArcFormat.Unconstrained,
			repairRetries: 1,
		});
		const arc = await agent.mind!.tick(1);
		assert.match(asked[1] ?? '', /choose needs at least 3 choices, one for each way things may go: this one has 2/);
		assert.equal(Object.keys((arc?.[0]?.args.arc as Arc)[0]!.args).filter((key) => key !== 'goal').length, 3);
	});

	it('sends a choose with more choices than its System One is shown at once back for repair, and asks for no more in the prompt', async () => {
		const replies = [
			'choose("hold") {\n\ta: wait(1)\n\tb: wait(2)\n\tc: wait(3)\n}',
			'choose("hold") {\n\ta: wait(1)\n\tb: wait(2)\n}',
		];
		const asked:string[] = [];
		const provider = new FakeProvider((req) => {
			asked.push(String(req.messages.at(-1)?.content));
			if (asked.length === 1) {
				assert.match(chatContentText(req.messages[0]!.content), /Give it 2 choices/);
				assert.match(chatContentText(req.messages[0]!.content), /a list where the verb takes one is picked from for you/);
			}
			return { content: replies[asked.length - 1]!, toolCalls: [] };
		});
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			provider,
			...stockVerbs(),
			...perception(),
			systemOne: () => async () => ({ name: 'a' }),
			maxChoices: () => 2,
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			toolRounds: 0,
			arcFormat: ArcFormat.Unconstrained,
			repairRetries: 1,
		});
		await agent.mind!.tick(1);
		assert.match(asked[1] ?? '', /choose takes at most 2 choices: this one has 3/);
	});

	it('does not keep verb-less prose on the repair thread', async () => {
		let calls = 0;
		const scene = paragraph();
		const provider = new FakeProvider((req) => {
			calls += 1;
			if (calls === 1) {
				return { content: 'I will follow the Player now.', toolCalls: [] };
			}
			assert.equal(req.messages.some((m) => String(m.content).includes('I will follow')), false);
			assert.match(String(req.messages[req.messages.length - 1]?.content), /not a valid Arc/);
			return { content: 'go_to(EastGate)', toolCalls: [] };
		});
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			goals: [{ text: 'Go to EastGate' }],
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: scene }),
			model: 'fake',
			toolRounds: 0,
			repairRetries: 2,
			arcFormat: ArcFormat.Unconstrained,
		});
		const arc = await agent.mind!.tick(1);
		assert.equal(calls, 2);
		assert.equal(arc?.[0].verb, 'go_to');
		assert.equal(arc?.[0].args.target, 'EastGate');
	});

	it('runs a tool written as text where the Arc goes, and keeps an Arc written beside one', async () => {
		const lasts:string[] = [];
		const provider = new FakeProvider((req) => {
			lasts.push(String(req.messages.at(-1)?.content ?? ''));
			const content = lasts.length === 1 ? 'call:recall{query:<|"|>EastGate<|"|>}' : 'observe(hasSightline) && go_to(EastGate)';
			return { content, toolCalls: [] };
		});
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			goals: [{ text: 'Go to EastGate' }],
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			toolRounds: 2,
			areLookupsKept: () => false,
			repairRetries: 0,
			arcFormat: ArcFormat.Unconstrained,
		});
		const arc = await agent.mind!.tick(1);
		assert.match(lasts[1] ?? '', /Those were tools written as text; they ran anyway:\nrecall: /);
		assert.equal(lasts.length, 2, 'the Arc beside a written tool is taken without another turn');
		assert.deepEqual(arc?.[0], { verb: 'go_to', args: { target: 'EastGate' } });
	});

	it('says no lookups are left to a tool written as text past them, and that observe is no watch function', async () => {
		const seen:{ last:string; tools?:unknown }[] = [];
		const replies = ['call:recall{query:<|"|>EastGate<|"|>}', 'call recall(query="Gate")', 'wait(until=observe(isNear(me, EastGate, 3)))', 'go_to(EastGate)'];
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			goals: [{ text: 'Go to EastGate' }],
			provider: new FakeProvider((req) => ({ content: replies[seen.push({ last: chatContentText(req.messages.at(-1)?.content), tools: req.tools }) - 1], toolCalls: [] })),
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			catalog: () => buildCatalog({ me: dummyEntity('me'), others: [], items: [], cache: new SampleCache() }),
			model: 'fake',
			toolRounds: 1,
			areLookupsKept: () => false,
			repairRetries: 2,
			strategicInterval: 0,
			arcFormat: ArcFormat.Unconstrained,
		});
		assert.equal((await agent.mind!.tick(1))?.[0].verb, 'go_to');
		const last = seen.map((req) => req.last);
		assert.match(last[1], /\nrecall: .*\nNo lookups left: answer with the Arc now\.$/s);
		assert.equal(seen[1].tools, undefined);
		assert.match(last[2], /^That was not a valid Arc \(no lookups left: write the Arc without recall/);
		assert.equal(last[2].includes('call them'), false, 'no tool is offered to call');
		assert.match(last[3], /\(observe is a tool, not a function: write the expression itself, e\.g\. until=isNear\(me, PlaceA, 3\)/);
	});

	it('runs a tool its reasoning wrote and never got to call, else asks once for the Arc, before it gives up', async () => {
		const run = async (replies:{ content:string; reasoning?:string }[]):Promise<{ lasts:string[]; arc:Arc | undefined; err?:string }> => {
			const lasts:string[] = [];
			const provider = new FakeProvider((req) => {
				lasts.push(String(req.messages.at(-1)?.content ?? ''));
				return { ...replies[lasts.length - 1] ?? { content: '' }, toolCalls: [] };
			});
			const agent = soloCharacter<Body>({
				id: 'Guard',
				identity: { role: 'guard' },
				goals: [{ text: 'Go to EastGate' }],
				provider,
				...stockVerbs(),
				...perception(),
				body: () => ({ paragraph: paragraph() }),
				model: 'fake',
				toolRounds: 2,
				areLookupsKept: () => false,
				repairRetries: 0,
				arcFormat: ArcFormat.Unconstrained,
			});
			try {
				return { lasts, arc: await agent.mind!.tick(1) };
			}
			catch (err) {
				return { lasts, arc: undefined, err: String(err) };
			}
		};
		const thought = await run([
			{ content: '', reasoning: 'Where is it?\n<tool_call>\n<function=recall>\n<parameter=query>\nEastGate\n</parameter>\n</function>\n</tool_call>' },
			{ content: 'go_to(EastGate)' },
		]);
		assert.match(thought.lasts[1], /they ran anyway:\nrecall: /);
		assert.equal(thought.arc?.[0].verb, 'go_to');
		const asked = await run([{ content: '', reasoning: 'Hmm.' }, { content: 'go_to(EastGate)' }]);
		assert.deepEqual([asked.lasts[1], asked.arc?.[0].verb], ['Emit the Arc now.', 'go_to']);
		const silent = await run([{ content: '' }, { content: '' }]);
		assert.deepEqual([silent.lasts.length, silent.err], [2, 'ArcError: model returned no arc'], 'asked once only');
	});

	it('warns when the same output comes back twice in a row, and again after that', async () => {
		const same = 'go_to(EastGate)';
		const warnings:string[] = [];
		const provider = new FakeProvider((req) => {
			const last = String(req.messages[req.messages.length - 1]?.content ?? '');
			if (last.includes('Same output again')) {
				warnings.push(last);
			}
			if (last.includes('3 times in a row')) {
				return { content: 'go_to(Well)', toolCalls: [] };
			}
			return { content: same, toolCalls: [] };
		});
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			goals: [{ text: 'Go to EastGate' }],
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			minThoughtInterval: 0,
			toolRounds: 0,
			repairRetries: 0,
			arcFormat: ArcFormat.Unconstrained,
		});
		agent.mind!.settings.thinkUnchanged = true;
		const first = await agent.mind!.tick(1);
		assert.equal(first?.[0].args.target, 'EastGate');
		const insisted = await agent.mind!.tick(2);
		assert.equal(insisted?.[0].args.target, 'EastGate');
		const third = await agent.mind!.tick(3);
		assert.equal(third?.[0].args.target, 'Well');
		assert.match(warnings[0] ?? '', /twice in a row/);
		assert.match(warnings[1] ?? '', /3 times in a row/);
	});

	it('skips a rethink that would see nothing new, elapsed times aside, and counts it as done', async () => {
		let asked = 0;
		const ends:ThoughtEvent[] = [];
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			goals: [{ text: 'Go to EastGate' }],
			provider: new FakeProvider(() => {
				asked += 1;
				return { content: 'wait(seconds=1)', toolCalls: [] };
			}),
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			minThoughtInterval: 0,
			skipStrategic: true,
			toolRounds: 0,
			arcFormat: ArcFormat.Unconstrained,
			thoughtWatch: () => (event) => {
				if (event.kind === 'end') {
					ends.push(event);
				}
			},
		});
		assert.ok(await agent.mind!.tick(1));
		assert.equal(await agent.mind!.tick(2), undefined);
		assert.equal(asked, 1, 'no second request');
		assert.equal(agent.mind!.lastTacticalTimestamp, 2, 'it counts as a thought');
		const last = ends.at(-1);
		assert.equal(last?.kind === 'end' && last.skipped, true);
		agent.mind!.pushEvent({ kind: 'HeardSpeech', text: 'Bram: hello', major: true });
		assert.ok(await agent.mind!.tick(3), 'something new: it asks');
		assert.equal(asked, 2);
	});

	it('starts a reply\'s first step as soon as its text closes, and the rest as it follows', async () => {
		const ran:string[] = [];
		let finish = ():void => undefined;
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			provider: new FakeProvider(async (req) => {
				req.onDelta?.({ content: 'go_to(EastGate) && ' });
				await new Promise<void>((resolve) => {
					finish = resolve;
				});
				req.onDelta?.({ content: 'say(text="here")' });
				return { content: 'go_to(EastGate) && say(text="here")', toolCalls: [] };
			}),
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			execute: async (step) => {
				ran.push(step.verb);
				return { status: 'ok', verb: step.verb };
			},
			model: 'fake',
			minThoughtInterval: 0,
			toolRounds: 0,
			arcFormat: ArcFormat.Unconstrained,
		});
		const think = agent.mind!.tick(1);
		while (ran.length === 0) {
			await new Promise((resolve) => setTimeout(resolve, 1));
		}
		assert.deepEqual(ran, ['go_to'], 'under way while the reply is still being written');
		finish();
		await think;
		assert.deepEqual(ran, ['go_to', 'say'], 'the rest, once written, and nothing twice');
	});

	it('takes a line it hears before its reply begins the Arc into the thought, up to its limit, and never once the Arc has begun', async () => {
		const asked:ChatRequest['messages'][] = [];
		const line = (n:number):string => `Bram says to you: "Line ${n}"`;
		const agent:Character<Body> = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			provider: new FakeProvider((req) => {
				asked.push([...req.messages]);
				const hear = ():void => agent.mind!.pushEvent({ kind: 'HeardSpeech', text: line(asked.length), major: true });
				if (asked.length < 3) {
					req.onDelta?.({ reasoning: 'Where to go?' });
					hear();
				}
				req.onDelta?.({ content: 'wait(seconds=1)' });
				if (asked.length === 3) {
					hear();
				}
				return { content: 'wait(seconds=1)', toolCalls: [] };
			}),
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			minThoughtInterval: 0,
			skipStrategic: true,
			toolRounds: 0,
			arcFormat: ArcFormat.Unconstrained,
		});
		await agent.mind!.tick(1);
		assert.equal(asked.length, 2, 'the first reply stopped for line 1; line 2 came past the limit');
		assert.equal(asked[1].at(-2)?.content, 'Where to go?');
		assert.match(String(asked[1].at(-1)?.content), /^While you thought, you heard:\nBram says to you: "Line 1"\nThink on with that in mind\. Then emit/);
		await agent.mind!.tick(2);
		assert.match(String(asked[2][1].content), /Line 2/, 'line 2 waited for the next thought');
		assert.equal(asked.length, 3);
		assert.deepEqual(agent.mind!.events().map((e) => e.text), [line(3)], 'line 3 came once the Arc had begun');
	});

	it('takes an offer made to it into the thought as it takes a line', async () => {
		const asked:ChatRequest['messages'][] = [];
		const agent:Character<Body> = soloCharacter<Body>({
			id: 'Guard',
			provider: new FakeProvider((req) => {
				asked.push([...req.messages]);
				if (asked.length === 1) {
					agent.mind!.pushEvent({ kind: 'Offer', text: 'Bram offers you 1 Bread for 2 gold', tags: ['offer'], major: true });
				}
				return { content: 'wait(seconds=1)', toolCalls: [] };
			}),
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			minThoughtInterval: 0,
			skipStrategic: true,
			toolRounds: 0,
			arcFormat: ArcFormat.Unconstrained,
		});
		await agent.mind!.tick(1);
		assert.equal(asked.length, 2);
		assert.match(String(asked[1].at(-1)?.content), /^While you thought, you heard:\nBram offers you 1 Bread for 2 gold\nThink on/);
	});

	it('takes a line it hears while it looks something up into its next turn, and marks only that line read', async () => {
		const asked:ChatRequest['messages'][] = [];
		const agent:Character<Body> = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			provider: new FakeProvider((req) => {
				asked.push([...req.messages]);
				return asked.length === 1 ? { content: undefined, toolCalls: [{ id: 'c1', name: 'count', arguments: '{}' }] } : { content: 'wait(seconds=1)', toolCalls: [] };
			}),
			...stockVerbs(),
			...perception(),
			tools: {
				count: { description: 'Counts.', parameters: { type: 'object', properties: {} }, handler: async () => {
					agent.mind!.pushEvent({ kind: 'Seen', text: 'A crow lands.' });
					agent.mind!.pushEvent({ kind: 'HeardSpeech', text: 'Bram says to you: "Hurry"', major: true });
					return 1;
				} },
			},
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			minThoughtInterval: 0,
			skipStrategic: true,
			toolRounds: 2,
			areLookupsKept: () => false,
			arcFormat: ArcFormat.Unconstrained,
		});
		await agent.mind!.tick(1);
		assert.equal(asked.length, 2, 'the line stopped nothing: it joined the answer');
		assert.deepEqual(asked[1].slice(-2).map((m) => m.role), ['tool', 'user']);
		assert.equal(asked[1].at(-1)?.content, 'While you thought, you heard:\nBram says to you: "Hurry"');
		assert.deepEqual(agent.mind!.events().map((e) => e.text), ['A crow lands.'], 'what it did not take in waits for the next thought');
	});

	it('wakes again for a line it took in when the thought then fails', async () => {
		const queue = new PriorityMindQueue({ processInterval: 0 });
		const woke:string[] = [];
		const enqueue = queue.enqueueMajor.bind(queue);
		queue.enqueueMajor = (id, force, kind) => {
			woke.push(kind ?? '');
			enqueue(id, force, kind);
		};
		let asked = 0;
		const agent:Character<Body> = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			provider: new FakeProvider(() => {
				asked += 1;
				if (asked === 1) {
					agent.mind!.pushEvent({ kind: 'HeardSpeech', text: 'Bram says to you: "Hi"', major: true });
				}
				return { content: '{"nope":true}', toolCalls: [] };
			}),
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			queue,
			model: 'fake',
			minThoughtInterval: 0,
			skipStrategic: true,
			toolRounds: 0,
			repairRetries: 0,
			arcFormat: ArcFormat.Unconstrained,
		});
		await assert.rejects(agent.mind!.tick(1));
		assert.equal(asked, 2, 'the line was taken in');
		assert.deepEqual(woke, ['HeardSpeech'], 'woken once, as the thought ended');
		assert.deepEqual(agent.mind!.events().map((e) => e.text), ['Bram says to you: "Hi"']);
	});

	it('keeps the steps a reply streamed before it called a tool, with no repairs to spare', async () => {
		const ran:string[] = [];
		let asked = 0;
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			provider: new FakeProvider((req) => {
				asked += 1;
				if (asked > 1) {
					return { content: 'say(text="here")', toolCalls: [] };
				}
				req.onDelta?.({ content: 'go_to(EastGate) && ' });
				return { content: 'go_to(EastGate) && ', toolCalls: [{ id: 'c1', name: 'count', arguments: '{}' }] };
			}),
			...stockVerbs(),
			...perception(),
			tools: { count: { description: 'Counts.', parameters: { type: 'object', properties: {} }, handler: () => 1 } },
			body: () => ({ paragraph: paragraph() }),
			execute: async (step) => {
				ran.push(step.verb);
				return { status: 'ok', verb: step.verb };
			},
			model: 'fake',
			minThoughtInterval: 0,
			toolRounds: 1,
			repairRetries: 0,
			arcFormat: ArcFormat.Unconstrained,
		});
		const arc = await agent.mind!.tick(1);
		assert.deepEqual(arc?.map((step) => step.verb), ['go_to', 'say'], 'the Arc it reports is what ran');
		assert.deepEqual(ran, ['go_to', 'say']);
	});

	it('answers every call of a round before it shows their maps, in order, in one message', async () => {
		const asked:ChatRequest['messages'][] = [];
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			provider: new FakeProvider((req) => {
				asked.push([...req.messages]);
				return asked.length > 1 ? { content: 'wait(seconds=1)', toolCalls: [] } : {
					content: undefined,
					toolCalls: [{ id: 'a', name: 'see_map', arguments: '{"zoom":1}' }, { id: 'b', name: 'see_map', arguments: '{"zoom":0}' }],
				};
			}),
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			minThoughtInterval: 0,
			toolRounds: 1,
			arcFormat: ArcFormat.Unconstrained,
			vision: true,
			...featured(new TestMap()),
		});
		await agent.mind!.tick(1);
		const round = asked[1].slice(asked[1].findIndex((m) => m.toolCalls));
		assert.deepEqual(round.map((m) => m.role), ['assistant', 'tool', 'tool', 'user']);
		const shown = round[3].content;
		assert.ok(Array.isArray(shown));
		assert.equal(shown.filter((part) => part.type === 'image_url').length, 2);
	});

	it('keeps a streamed step running when the rest of its reply does not read, and asks for only the rest', async () => {
		const ran:string[] = [];
		const asked:{ last:string; before:string }[] = [];
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			provider: new FakeProvider((req) => {
				asked.push({ last: String(req.messages.at(-1)?.content), before: String(req.messages.at(-2)?.content) });
				const content = asked.length === 1 ? 'go_to(EastGate) && pick_up()' : 'say(text="here")';
				content.split(/(?<=&& )/).forEach((piece) => req.onDelta?.({ content: piece }));
				return { content, toolCalls: [] };
			}),
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			execute: async (step) => {
				ran.push(step.verb);
				return { status: 'ok', verb: step.verb };
			},
			model: 'fake',
			minThoughtInterval: 0,
			toolRounds: 0,
			repairRetries: 1,
			arcFormat: ArcFormat.Unconstrained,
		});
		await agent.mind!.tick(1);
		assert.match(asked[1].last, /Those steps already run\. .*the rest of your reply/s);
		assert.match(asked[1].before, /go_to\(EastGate\)/);
		assert.doesNotMatch(asked[1].before, /pick_up/, 'the broken rest is not there to copy');
		assert.deepEqual(ran, ['go_to', 'say'], 'the first step ran once, then only the rest');
	});

	it('does not warn about a repeat when something new came in since the last thought', async () => {
		let warned = false;
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			goals: [{ text: 'Go to EastGate' }],
			provider: new FakeProvider((req) => {
				const last = String(req.messages[req.messages.length - 1]?.content ?? '');
				warned ||= last.includes('Same output again');
				return { content: 'go_to(EastGate)', toolCalls: [] };
			}),
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			minThoughtInterval: 0,
			toolRounds: 0,
			repairRetries: 0,
			arcFormat: ArcFormat.Unconstrained,
		});
		await agent.mind!.tick(1);
		agent.mind!.pushEvent({ kind: 'HeardSpeech', text: 'Mira: the gate is open' });
		const again = await agent.mind!.tick(2);
		assert.equal(again?.[0].args.target, 'EastGate');
		assert.equal(warned, false);
	});

	it('does not retry a bad arc when arcRetryCap is 0', async () => {
		let calls = 0;
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			goals: [{ text: 'Go to EastGate' }],
			provider: new FakeProvider(() => {
				calls += 1;
				return { content: '{"nope":true}', toolCalls: [] };
			}),
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			toolRounds: 0,
			repairRetries: 0,
		});
		await assert.rejects(() => agent.mind!.tick(1), /arc is not \{"steps"/);
		assert.equal(calls, 1);
	});

	it('feeds unknown tool errors back and still arcs', async () => {
		let calls = 0;
		let sawToolError = false;
		const provider = new FakeProvider((req) => {
			calls += 1;
			if (calls === 1) {
				return {
					content: undefined,
					toolCalls: [{ id: 'call_nope', name: 'nope', arguments: '{}' }],
				};
			}
			const tool = req.messages.find((m) => m.role === 'tool');
			assert.ok(tool);
			assert.match(String(tool?.content), /unknown tool/);
			sawToolError = true;
			return goToNamedInteractable()(req);
		});
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			goals: [{ text: 'Go to EastGate' }],
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			// Native tool calls, as a model whose Arc text nothing holds makes them.
			arcFormat: ArcFormat.Unconstrained,
			model: 'fake',
			toolRounds: 1,
			repairRetries: 0,
		});
		const arc = await agent.mind!.tick(1);
		assert.equal(sawToolError, true);
		assert.equal(arc?.[0].verb, 'go_to');
	});

	it('refuses the same lookup again in a later thought', async () => {
		const results:string[] = [];
		const provider = new FakeProvider((req) => {
			const tool = req.messages.find((m) => m.role === 'tool');
			if (!tool) {
				return { content: undefined, toolCalls: [{ id: `c${results.length}`, name: 'recall', arguments: '{"query":"SilverTrout"}' }] };
			}
			results.push(String(tool.content));
			return { content: `remember(content=Note ${results.length})`, toolCalls: [] };
		});
		const agent = soloCharacter<Body>({
			id: 'Forager',
			identity: { role: 'forager' },
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			minThoughtInterval: 0,
			arcFormat: ArcFormat.Unconstrained,
			toolRounds: 2,
			areLookupsKept: () => false,
			repairRetries: 0,
			strategicInterval: 0,
		});
		agent.mind!.settings.thinkUnchanged = true;
		await agent.mind!.tick(10);
		await agent.mind!.tick(20);
		assert.equal(results[0].includes('Duplicate call'), false);
		assert.match(results[1] ?? '', /Duplicate call/);
	});

	it('keeps an event that arrives while the model answers for the next thought', async () => {
		const users:string[] = [];
		const provider = new FakeProvider((req) => {
			users.push(String(req.messages[1]?.content));
			if (users.length === 1) {
				agent.mind!.pushEvent({ kind: 'Given', text: (name:(id:string)=>string) => `${name('Forager')} gave FireMushroom to ${name('BridgeKeeper')}`, tags: ['give'] });
			}
			return { content: `remember(content=Note ${users.length})`, toolCalls: [] };
		});
		const agent = soloCharacter<Body>({
			id: 'BridgeKeeper',
			identity: { role: 'keeper' },
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			minThoughtInterval: 0,
			arcFormat: ArcFormat.Unconstrained,
			toolRounds: 0,
			repairRetries: 0,
			strategicInterval: 0,
		});
		await agent.mind!.tick(10);
		await agent.mind!.tick(20);
		assert.equal(users[0].includes('gave FireMushroom'), false);
		assert.match(users[1] ?? '', /Forager gave FireMushroom to you/);
	});

	it('shows the article for what was heard, once, under short-term memory', async () => {
		const users:string[] = [];
		const provider = new FakeProvider((req) => {
			users.push(String(req.messages[1]?.content));
			return { content: `remember(content=Note ${users.length})`, toolCalls: [] };
		});
		const agent = soloCharacter<Body>({
			id: 'Forager',
			identity: { role: 'forager' },
			goals: [{ text: 'Buy SilverTrout.' }],
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			minThoughtInterval: 0,
			arcFormat: ArcFormat.Unconstrained,
			toolRounds: 0,
			repairRetries: 0,
			strategicInterval: 0,
			...featured(new KnowledgeFeature<Body>({ pages: [{ name: 'FireMushroom', aliases: ['10 gold'], text: 'Worth 10 gold.' }] })),
		});
		agent.mind!.pushEvent({ kind: 'HeardSpeech', remember: true, text: 'BridgeKeeper says: "10 gold or items of equal value."', tags: ['speech'] });
		await agent.mind!.tick(10);
		await agent.mind!.tick(20);
		assert.match(users[0] ?? '', /What you know about what was said:\n- FireMushroom: Worth 10 gold\./);
		assert.equal((users[1] ?? '').includes('What you know about what was said'), false);
	});

	it('promises world knowledge only where the world has articles, and says plainly when recall finds nothing', async () => {
		const think = async (pages:{ name:string; text:string }[], kit:readonly string[] = STOCK_VERBS):Promise<ChatRequest[]> => {
			const seen:ChatRequest[] = [];
			const agent = soloCharacter<Body>({
				id: 'Forager',
				identity: { role: 'forager' },
				goals: [{ text: 'Buy SilverTrout.' }],
				provider: new FakeProvider((req) => {
					seen.push(req);
					return seen.length === 1 ? { content: undefined, toolCalls: [{ id: 'call_1', name: 'recall', arguments: '{"query":"salt"}' }] } : goToNamedInteractable()(req);
				}),
				...stockVerbs(),
				kit: { verbs: kit },
				...perception(),
				body: () => ({ paragraph: paragraph() }),
				model: 'fake',
				minThoughtInterval: 0,
				arcFormat: ArcFormat.Unconstrained,
				toolRounds: 2,
				repairRetries: 0,
				strategicInterval: 0,
				...featured(new KnowledgeFeature<Body>({ pages })),
			});
			await agent.mind!.tick(1);
			return seen;
		};
		const description = (req:ChatRequest):string => req.tools?.find((tool) => tool.name === 'recall')?.description ?? '';
		const none = await think([]);
		const system = chatContentText(none[0].messages[0].content);
		assert.equal(system.includes('recall also searches what you know of the world'), false);
		assert.equal(system.includes('Bread'), false);
		assert.match(description(none[0]), /^Search your own memory/);
		assert.equal(chatContentText(none[1].messages.find((m) => m.role === 'tool')?.content), 'Nothing more on "salt" than what you see and hear above. Do not recall it again: ask someone who might know, or wander(until).');
		const some = await think([{ name: 'Bread', text: 'Baked by Baker.' }]);
		assert.match(chatContentText(some[0].messages[0].content), /recall also searches what you know of the world/);
		assert.match(description(some[0]), /what you know of the world/);
		const mute = await think([{ name: 'Bread', text: 'Baked by Baker.' }], STOCK_VERBS.filter((verb) => verb !== 'say' && verb !== 'wander'));
		const told = [chatContentText(mute[0].messages[0].content), description(mute[0]), chatContentText(mute[1].messages.find((m) => m.role === 'tool')?.content)].join('\n');
		assert.doesNotMatch(told, /ask someone|wander\(until\)/, 'no hint names a verb it lacks');
		assert.match(description(mute[0]), /If it finds nothing, act on what you have\./);
	});

	it('tells the thought after three talk-only arcs to stop talking and act, with every tool still offered', async () => {
		const firstTurns:{ choice?:string; user:string; tools:string[] }[] = [];
		let n = 0;
		const provider = new FakeProvider((req) => {
			if (req.messages.length === 2) {
				firstTurns.push({ choice: req.toolChoice, user: String(req.messages[1]?.content), tools: (req.tools ?? []).map((t) => t.name) });
			}
			n += 1;
			return { content: `remember(content=Note ${n})`, toolCalls: [] };
		});
		const agent = soloCharacter<Body>({
			id: 'Forager',
			identity: { role: 'forager' },
			goals: [{ text: 'Buy SilverTrout.' }],
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			minThoughtInterval: 0,
			arcFormat: ArcFormat.Unconstrained,
			toolRounds: 2,
			repairRetries: 0,
			strategicInterval: 0,
		});
		for (let t = 1; t <= 4; t++) {
			agent.mind!.settings.thinkUnchanged = true;
			await agent.mind!.tick(t * 10);
		}
		assert.deepEqual(firstTurns.map((turn) => turn.choice), ['auto', 'auto', 'auto', 'auto']);
		assert.match(firstTurns[3].user, /only talked or waited the last 3 times you thought\. Stop talking: take the next step toward your goal/);
		assert.equal(firstTurns[2].user.includes('Stop talking'), false);
		assert.deepEqual(firstTurns[3].tools, firstTurns[2].tools, 'no lookup is forced: it may act at once');
	});

	it('refuses a repeated tool call in one thought and offers that tool no more', async () => {
		const seen:ChatRequest[] = [];
		let runs = 0;
		const provider = new FakeProvider((req) => {
			seen.push(req);
			if (seen.length <= 2) {
				return {
					content: undefined,
					toolCalls: [{ id: `call_${seen.length}`, name: 'count', arguments: seen.length === 1 ? '{"q":"x"}' : '{ "q": "x" }' }],
				};
			}
			return goToNamedInteractable()(req);
		});
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			goals: [{ text: 'Go to EastGate' }],
			provider,
			...stockVerbs(),
			...perception(),
			tools: {
				count: {
					description: 'Counts.',
					parameters: { type: 'object', additionalProperties: false, properties: { q: { type: 'string' } } },
					handler: () => {
						runs += 1;
						return runs;
					},
				},
			},
			body: () => ({ paragraph: paragraph() }),
			// Native tool calls, as a model whose Arc text nothing holds makes them.
			arcFormat: ArcFormat.Unconstrained,
			model: 'fake',
			toolRounds: 2,
			areLookupsKept: () => false,
			repairRetries: 0,
		});
		const arc = await agent.mind!.tick(1);
		assert.equal(runs, 1);
		assert.equal(arc?.[0].verb, 'go_to');
		const results = seen[2].messages.filter((m) => m.role === 'tool').map((m) => String(m.content));
		assert.equal(results[1], 'REFUSED: you already called count("x") and got its answer above. Repeating a call is a mistake. count is disabled for now: use what you have, ask someone, or act.');
		assert.deepEqual(seen.map((req) => req.tools?.some((tool) => tool.name === 'count')), [true, true, false], 'the refused tool is not offered again');
	});

	it('refuses any call of a tool refused this thought, and drops it from the reply schema', async () => {
		assert.equal(refusedCall('recall', '{"query":"bread"}', false), 'REFUSED: recall is disabled for now: use what you have, ask someone, or act.');
		const seen:ChatRequest[] = [];
		const provider = new FakeProvider((req) => {
			seen.push(req);
			return seen.length <= 2 ? { content: '{"tool":"count","q":"x"}', toolCalls: [] } : goToNamedInteractable()(req);
		});
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			goals: [{ text: 'Go to EastGate' }],
			provider,
			...stockVerbs(),
			...perception(),
			tools: {
				count: { description: 'Counts.', parameters: { type: 'object', additionalProperties: false, properties: { q: { type: 'string' } } }, handler: () => 1 },
			},
			body: () => ({ paragraph: paragraph() }),
			arcFormat: ArcFormat.ArcJSON,
			model: 'fake',
			toolRounds: 3,
			areLookupsKept: () => false,
			repairRetries: 0,
		});
		await agent.mind!.tick(1);
		const offersCount = (req:ChatRequest):boolean => JSON.stringify(req.responseFormat).includes('"count"');
		assert.deepEqual(seen.map(offersCount), [true, true, false]);
		assert.match(chatContentText(seen[2].messages.at(-1)?.content), /^count: REFUSED: you already called count\("x"\)/);
	});

	it('turns a thrown tool handler into an error result on the thread', async () => {
		let calls = 0;
		const perceptionWithBoom = {
			...perception(),
			tools: {
				boom: {
					description: 'Always throws.',
					parameters: { type: 'object', additionalProperties: false, properties: {} },
					handler: () => {
						throw new Error('boom failed');
					},
				},
			},
		};
		const provider = new FakeProvider((req) => {
			calls += 1;
			if (calls === 1) {
				return {
					content: undefined,
					toolCalls: [{ id: 'call_boom', name: 'boom', arguments: '{}' }],
				};
			}
			const tool = req.messages.find((m) => m.role === 'tool');
			assert.match(String(tool?.content), /boom failed/);
			return goToNamedInteractable()(req);
		});
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			goals: [{ text: 'Go to EastGate' }],
			provider,
			...stockVerbs(),
			...perceptionWithBoom,
			body: () => ({ paragraph: paragraph() }),
			// Native tool calls, as a model whose Arc text nothing holds makes them.
			arcFormat: ArcFormat.Unconstrained,
			model: 'fake',
			toolRounds: 1,
			areLookupsKept: () => false,
			repairRetries: 0,
		});
		const arc = await agent.mind!.tick(1);
		assert.equal(arc?.[0].verb, 'go_to');
		assert.equal(calls, 2);
	});

	it('rejects an out-of-range say arc without speaking and keeps thinking', async () => {
		const spoke:string[] = [];
		const talk = new TalkFeature<Body>({
			inRange: () => false,
			others: () => ['Guard'],
			onSpoke: (u) => {
				spoke.push(u.text);
			},
		});
		let calls = 0;
		const provider = new FakeProvider((req) => {
			calls += 1;
			if (calls === 1) {
				return {
					content: JSON.stringify({ steps: [{ verb: 'say', text: 'Open the gate.', to: 'Guard' }] }),
					toolCalls: [],
				};
			}
			const last = req.messages[req.messages.length - 1];
			assert.equal(last?.role, 'user');
			assert.match(String(last?.content), /not in earshot/);
			assert.match(String(last?.content), /did not happen/);
			assert.match(String(last?.content), /Get closer to them first/);
			return {
				content: JSON.stringify({ steps: [{ verb: 'go_to', target: 'Guard' }] }),
				toolCalls: [],
			};
		});
		const agent = soloCharacter<Body>({
			id: 'Acolyte',
			identity: { role: 'Ask the guard.' },
			goals: [{ text: 'Talk to Guard' }],
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			talk,
			toolRounds: 0,
			repairRetries: 0,
		});
		const arc = await agent.mind!.tick(1);
		assert.equal(calls, 2);
		assert.equal(arc?.[0].verb, 'go_to');
		assert.equal(arc?.[0].args.target, 'Guard');
		assert.equal(spoke.length, 0);
	});

	it('tells events from its own point of view', () => {
		const agentOf = (id:string) => soloCharacter<Body>({
			id,
			identity: { role: id },
			provider: new FakeProvider(() => ({ content: 'wait(seconds=1)', toolCalls: [] })),
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
		});
		const given = { kind: 'Given', text: (name:(id:string)=>string) => `${name('Forager')} gave FireMushroom to ${name('BridgeKeeper')}`, tags: ['give'] };
		const views = ['Forager', 'BridgeKeeper', 'Angler'].map((id) => {
			const agent = agentOf(id);
			agent.mind!.pushEvent(given);
			return agent.mind!.events().map((e) => e.text);
		});
		assert.deepEqual(views, [
			['You gave FireMushroom to BridgeKeeper'],
			['Forager gave FireMushroom to you'],
			['Forager gave FireMushroom to BridgeKeeper'],
		]);
	});

	it('keeps a two-character event in the conversation of a mind that controls one of them, then in memory', async () => {
		const users:string[] = [];
		const provider = new FakeProvider((req) => {
			users.push(String(req.messages[req.messages.length - 1]?.content ?? ''));
			return { content: JSON.stringify({ steps: [{ verb: 'wait', seconds: 1 }] }), toolCalls: [] };
		});
		const agentOf = (id:string) => soloCharacter<Body>({
			id,
			identity: { role: id },
			goals: [{ text: 'FireMushroom changes hands', priority: 1 }],
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			minThoughtInterval: 0,
			toolRounds: 0,
			repairRetries: 0,
			strategicInterval: 0,
		});
		const given = { kind: 'Given', text: (name:(id:string)=>string) => `${name('Forager')} gave FireMushroom to ${name('BridgeKeeper')}`, tags: ['give'], remember: true };
		const forager = agentOf('Forager');
		const angler = agentOf('Angler');
		forager.mind!.pushEvent(given);
		angler.mind!.pushEvent(given);
		await forager.mind!.thinkNow({ enact: false });
		await angler.mind!.thinkNow({ enact: false });
		const foragerPrompt = users[0] ?? '';
		const anglerPrompt = users[1] ?? '';
		assert.match(foragerPrompt, /Current Conversation[\s\S]*You gave FireMushroom to BridgeKeeper/);
		assert.equal(foragerPrompt.includes('- You gave FireMushroom'), false);
		assert.match(anglerPrompt, /- Forager gave FireMushroom to BridgeKeeper/);
		assert.equal(anglerPrompt.includes('Current Conversation'), false);
		assert.equal(forager.persona.memory.all().some((row) => row.text === 'Forager gave FireMushroom to BridgeKeeper'), true);
		assert.doesNotMatch(foragerPrompt, /You remember:[\s\S]*gave FireMushroom/);
		// A passing deed, a blow in a fight, is short-term memory, not conversation.
		const cade = agentOf('Cade');
		cade.mind!.pushEvent({ kind: 'Hurt', text: (name) => `${name('Cade')} cleaved ${name('BridgeKeeper')}` });
		users.length = 0;
		await cade.mind!.thinkNow({ enact: false });
		assert.match(users[0] ?? '', /- You cleaved BridgeKeeper/);
		assert.equal((users[0] ?? '').includes('Current Conversation'), false);
		forager.mind!.settings.conversationCap = 20;
		forager.mind!.pushEvent({ kind: 'Note', text: 'z'.repeat(30), turn: { speakerID: 'Baker', text: 'z'.repeat(30) } });
		users.length = 0;
		await forager.mind!.thinkNow({ enact: false });
		const later = users[0] ?? '';
		assert.equal(later.split('You remember:')[0]?.includes('You gave FireMushroom'), false);
		assert.match(later, /You remember:[\s\S]*You gave FireMushroom to BridgeKeeper/);
	});

	it('puts what it carries next to an item that was talked about', async () => {
		const users:string[] = [];
		let carried:ReturnType<typeof dummyEntity>[] = [];
		const agent = soloCharacter<Body>({
			id: 'BridgeKeeper',
			identity: { role: 'keeper' },
			provider: new FakeProvider((req) => {
				users.push(String(req.messages[1]?.content));
				return { content: `remember(content=Note ${users.length})`, toolCalls: [] };
			}),
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			catalog: () => buildCatalog({ me: dummyEntity('me'), others: [], items: [], cache: new SampleCache(), inventory: (who) => (who.id === 'me' ? carried : []) }),
			model: 'fake',
			minThoughtInterval: 0,
			arcFormat: ArcFormat.Unconstrained,
			toolRounds: 0,
			repairRetries: 0,
			strategicInterval: 0,
			...featured(new KnowledgeFeature<Body>({ pages: [{ name: 'FireMushroom', text: 'Worth 10 gold.', item: true }, { name: 'Bridge', text: 'Raised unless lowered.' }] })),
		});
		agent.mind!.pushEvent({ kind: 'HeardSpeech', remember: true, text: 'Forager says to you: "Here, take this FireMushroom for the Bridge."', tags: ['speech'] });
		await agent.mind!.tick(10);
		carried = [dummyEntity('FireMushroom', { tags: ['item'] })];
		await agent.mind!.tick(20);
		assert.match(users[0] ?? '', /- FireMushroom \(you carry none\): Worth 10 gold\./);
		assert.match(users[0] ?? '', /- Bridge: Raised unless lowered\./);
		assert.match(users[1] ?? '', /- FireMushroom \(you carry one\)\./);
		assert.equal((users[1] ?? '').includes('- Bridge'), false);
	});

	it('waits at the end of an arc when a reply verb\'s target is still nearby', async () => {
		let close = true;
		const talk = new TalkFeature<Body>({ inRange: () => close, others: () => ['Forager'] });
		const verbs = new VerbRegistry().addAll(STOCK_VERB_DEFS);
		verbs.add('heal', { args: { target: 'id' } });
		verbs.add('attack', { args: { target: 'id' } });
		const arcs = [
			'say(text=Very well, the mushroom covers the fee.) && remember(content=Paid)',
			'say(text=The bridge is down now.)',
			'say(text=You may cross now., to=Forager)',
			'give(item=FireMushroom, to=Forager)',
			'give(item=FireMushroom, to=Forager) && say(text=Here sir, take it as payment.)',
			'heal(target=Forager)',
			'attack(target=Forager)',
			'give(item=FireMushroom, to=Forager)',
		];
		const waits:string[] = [];
		let n = 0;
		const agent = soloCharacter<Body>({
			id: 'BridgeKeeper',
			identity: { role: 'keeper' },
			provider: new FakeProvider(() => ({ content: arcs[n++], toolCalls: [] })),
			execute: async (step) => {
				if (step.verb === 'wait' && step.args.reply !== undefined) {
					waits.push(arcs[n - 1] ?? '');
				}
				return { status: 'ok', verb: step.verb };
			},
			verbs,
			kit: { verbs: [...STOCK_VERBS, 'heal', 'attack'] },
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			minThoughtInterval: 0,
			arcFormat: ArcFormat.Unconstrained,
			talk,
			toolRounds: 0,
			repairRetries: 0,
			strategicInterval: 0,
		});
		for (let t = 1; t <= arcs.length; t++) {
			if (t === arcs.length) {
				close = false;
			}
			await agent.mind!.tick(t * 10);
		}
		assert.deepEqual(waits, [arcs[2], arcs[3], arcs[4]]);
	});

	it('with EchoHandling.Skip, does not say again what everyone it is for already heard, leaving its chain standing, and lets it reach someone new', async () => {
		const listeners = ['Forager'];
		const talk = new TalkFeature<Body>({ inRange: () => true, others: () => listeners, echoes: EchoHandling.Skip });
		const lines = [
			'Excuse me? Could you repeat what you said about the bridge?',
			'Excuse me, sir? I can lower the bridge for you, but I require ten gold or items of equal value.',
			'As I have stated, lowering the bridge requires ten gold or items of equal value.',
			'As I have stated, lowering the bridge requires ten gold or items of equal value.',
		];
		let n = 0;
		const agent = soloCharacter<Body>({
			id: 'BridgeKeeper',
			identity: { role: 'keeper' },
			provider: new FakeProvider(() => ({ content: `say(text=${lines[n++]})`, toolCalls: [] })),
			execute: async (step) => ({ status: 'ok', verb: step.verb }),
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			minThoughtInterval: 0,
			arcFormat: ArcFormat.Unconstrained,
			talk,
			toolRounds: 0,
			repairRetries: 0,
			strategicInterval: 0,
		});
		const reasons:string[] = [];
		for (let t = 1; t <= 3; t++) {
			await agent.mind!.tick(t * 10);
			assert.equal(agent.lastResult?.status, 'ok');
			reasons.push(showNamingText(agent.lastResult?.reason ?? ''));
		}
		assert.doesNotMatch(reasons[1]!, /not said again/);
		assert.match(reasons[2]!, /not said again: they already heard you say that/);
		listeners.push('Angler');
		await agent.mind!.tick(40);
		assert.equal(agent.lastResult?.status === 'ok', true);
	});

	it('checks a say for repeats only once it has two words of five letters, and does not say one 80% said before', async () => {
		const talk = new TalkFeature<Body>({ inRange: () => true, others: () => ['Forager'], echoes: EchoHandling.Skip });
		const lines = ['Run north!', 'Run north, now!', 'The bridge is raised, friend.', 'Friend, the raised bridge stays.', 'Friend, the bridge is raised!', 'Bridge raised.'];
		let n = 0;
		const agent = soloCharacter<Body>({
			id: 'BridgeKeeper',
			identity: { role: 'keeper' },
			provider: new FakeProvider(() => ({ content: `say(text=${lines[n++]})`, toolCalls: [] })),
			execute: async (step) => ({ status: 'ok', verb: step.verb }),
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			minThoughtInterval: 0,
			arcFormat: ArcFormat.Unconstrained,
			talk,
			toolRounds: 0,
			repairRetries: 0,
			strategicInterval: 0,
		});
		const results:boolean[] = [];
		for (let t = 1; t <= lines.length; t++) {
			await agent.mind!.tick(t * 10);
			results.push(!/not said again/.test(showNamingText(agent.lastResult?.reason ?? '')));
		}
		assert.deepEqual(results, [true, true, true, true, false, false], 'one content word is never checked; three of four said before is new enough');
	});

	it('refuses a move that already found no way until the way opens', async () => {
		let blocked:string | undefined = 'Bridge is raised';
		const replies = ['go_to(Angler)', 'instead { go_to(target=Angler) }', 'wait(1)', 'go_to(Angler)'];
		const hints:string[] = [];
		const ran:string[] = [];
		const agent = soloCharacter<Body>({
			id: 'Forager',
			identity: { role: 'forager' },
			provider: new FakeProvider((req) => {
				const last = req.messages[req.messages.length - 1];
				if (req.messages.length > 2) {
					hints.push(String(last.content));
				}
				return { content: replies.shift()!, toolCalls: [] };
			}),
			execute: async (step) => {
				ran.push(step.verb);
				return step.verb === 'go_to' && blocked
					? { status: 'failed', verb: 'go_to', reason: `no way to Angler, blocked on the way: ${blocked}`, unreachable: 'Angler' }
					: { status: 'ok', verb: step.verb };
			},
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			minThoughtInterval: 0,
			arcFormat: ArcFormat.Unconstrained,
			talk: new WaysTalk({ inRange: () => false, others: () => [] }, (ids) => ids.map(() => blocked)),
			toolRounds: 0,
			repairRetries: 0,
			strategicInterval: 0,
		});
		await agent.mind!.tick(10);
		await agent.mind!.tick(20);
		assert.deepEqual(ran, ['go_to', 'wait']);
		assert.match(hints.at(-1) ?? '', /^no way to Angler, blocked on the way: Bridge is raised\. That already failed and still would/);
		blocked = undefined;
		await agent.mind!.tick(30);
		assert.deepEqual(ran, ['go_to', 'wait', 'go_to']);
	});

	it('accepts say when the audience is already in range', async () => {
		const talk = new TalkFeature<Body>({
			inRange: () => true,
			others: () => ['Guard'],
		});
		let calls = 0;
		const provider = new FakeProvider(() => {
			calls += 1;
			return {
				content: JSON.stringify({ steps: [{ verb: 'say', text: 'Hello.', to: 'Guard' }] }),
				toolCalls: [],
			};
		});
		const agent = soloCharacter<Body>({
			id: 'Acolyte',
			identity: { role: 'Ask the guard.' },
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			talk,
			toolRounds: 0,
			repairRetries: 0,
		});
		const arc = await agent.mind!.tick(1);
		assert.equal(calls, 1);
		assert.equal(arc?.[0].verb, 'say');
		assert.equal(arc?.[0].args.to, 'Guard');
	});

	it('keeps who heard a line out of memory: the line is in the conversation', async () => {
		const agent = soloCharacter<Body>({
			id: 'Acolyte',
			identity: { role: 'acolyte' },
			provider: new FakeProvider(() => ({ content: 'wait(1)', toolCalls: [] })),
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			arcFormat: ArcFormat.Unconstrained,
			minThoughtInterval: 0,
			toolRounds: 0,
			repairRetries: 0,
			strategicInterval: 0,
		});
		agent.mind!.ingestResult({ status: 'ok', verb: 'say', reason: 'heard by Guard; too far for Baker to make out the words: get closer' });
		agent.mind!.ingestResult({ status: 'ok', verb: 'examine', reason: 'Gate is shut' });
		await agent.mind!.tick(10);
		const kept = agent.persona.memory.all().map((r) => r.text);
		assert.ok(!kept.some((text) => text.startsWith('say: heard by Guard')), 'a say result was kept as a memory');
		assert.ok(kept.includes('examine: Gate is shut'), 'an examine result was not kept');
	});

	it('marks who is in earshot but out of reach, and why', async () => {
		const talk = new WaysTalk({
			inRange: () => true,
			others: () => ['Guard', 'Angler'],
		}, (ids) => ids.map((id) => (id === 'Angler' ? 'Bridge is raised' : undefined)));
		let user = '';
		const provider = new FakeProvider((req) => {
			user = String(req.messages.find((m) => m.role === 'user')?.content);
			return { content: JSON.stringify({ steps: [{ verb: 'wait' }] }), toolCalls: [] };
		});
		await soloCharacter<Body>({
			id: 'Forager',
			identity: { role: 'forager' },
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			talk,
			toolRounds: 0,
			repairRetries: 0,
		}).mind!.tick(1);
		assert.match(user, /In talking range: Guard, Angler \(unreachable, blocked on the way: Bridge is raised\)\./);
	});

	it('lets earshot({to}) fail closed so the model can go_to instead', async () => {
		const talk = new TalkFeature<Body>({
			inRange: () => false,
			others: () => ['Guard'],
		});
		let calls = 0;
		let sawError = false;
		const provider = new FakeProvider((req) => {
			calls += 1;
			if (calls === 1) {
				return {
					content: undefined,
					toolCalls: [{
						id: 'call_ear',
						name: 'earshot',
						arguments: JSON.stringify({ to: 'Guard' }),
					}],
				};
			}
			const tool = req.messages.find((m) => m.role === 'tool');
			assert.ok(tool);
			assert.match(String(tool?.content), /not in earshot/);
			sawError = true;
			return {
				content: JSON.stringify({ steps: [{ verb: 'go_to', target: 'Guard' }] }),
				toolCalls: [],
			};
		});
		const agent = soloCharacter<Body>({
			id: 'Acolyte',
			identity: { role: 'Ask the guard.' },
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			// Native tool calls, as a model whose Arc text nothing holds makes them.
			arcFormat: ArcFormat.Unconstrained,
			model: 'fake',
			talk,
			toolRounds: 1,
			areLookupsKept: () => false,
			repairRetries: 0,
		});
		const arc = await agent.mind!.tick(1);
		assert.equal(sawError, true);
		assert.equal(arc?.[0].verb, 'go_to');
		assert.equal(calls, 2);
	});

	it('keeps heard speech in the conversation on later thoughts', async () => {
		const users:string[] = [];
		const provider = new FakeProvider((req) => {
			const last = req.messages[req.messages.length - 1];
			users.push(String(last?.content ?? ''));
			return {
				content: JSON.stringify({ steps: [{ verb: 'wait', seconds: 1 }] }),
				toolCalls: [],
			};
		});
		const deps = {
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			minThoughtInterval: 0,
			toolRounds: 0,
			repairRetries: 0,
			strategicInterval: 0,
		};
		const agent = soloCharacter<Body>({ id: 'Assistant', identity: { role: 'You assist Player.' }, ...deps });
		agent.mind!.pushEvent({ ...heard('Player', 'Stay inside the cottage.', ['Assistant']), major: true });
		await agent.mind!.tick(1);
		assert.deepEqual(conversationOf(users[0]), ['Player (to you): Stay inside the cottage.']);
		await agent.mind!.tick(2);
		assert.deepEqual(conversationOf(users[1]), ['Player (to you): Stay inside the cottage.']);
		const restored = restore(agent, agent.toJSON(), deps);
		users.length = 0;
		await restored.mind!.tick(3);
		assert.deepEqual(conversationOf(users[0]), ['Player (to you): Stay inside the cottage.']);
	});

	it('shows whole messages that fit the letter cap, oldest first', async () => {
		const users:string[] = [];
		const provider = new FakeProvider((req) => {
			users.push(String(req.messages[req.messages.length - 1]?.content ?? ''));
			return {
				content: JSON.stringify({ steps: [{ verb: 'wait', seconds: 1 }] }),
				toolCalls: [],
			};
		});
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'Watch.' },
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			minThoughtInterval: 0,
			toolRounds: 0,
			repairRetries: 0,
			strategicInterval: 0,
			conversationCap: 900,
			contextTokens: 1024,
		});
		for (let i = 0; i < 4; i++) {
			agent.mind!.pushEvent(heard('Player', `${i}${'x'.repeat(291)}`));
		}
		await agent.mind!.tick(1);
		const shown = conversationOf(users[0]);
		assert.equal(shown.length, 3);
		assert.equal(shown.reduce((n, line) => n + line.length, 0), 900);
		assert.equal(agent.mind!.setting('conversationCap'), 900);
		assert.equal(agent.persona.memory.all().filter((row) => row.text.includes('xxx')).length, 4);
	});

	it('names its own lines Me, the listener you, and others as it knows them', async () => {
		const talk = new TalkFeature<Body>({
			inRange: () => true,
			others: (id) => id === 'BridgeKeeper' ? ['Forager'] : ['BridgeKeeper'],
		});
		const prompts:string[] = [];
		const said:string[] = [];
		let keeperCalls = 0;
		const keeper = soloCharacter<Body>({
			id: 'BridgeKeeper',
			identity: { role: 'Keeper.' },
			provider: new FakeProvider((req) => {
				keeperCalls += 1;
				said.push(String(req.messages[req.messages.length - 1]?.content ?? ''));
				if (keeperCalls === 1) {
					return {
						content: JSON.stringify({ steps: [{ verb: 'say', text: 'That costs 10 gold.', to: 'Forager' }] }),
						toolCalls: [],
					};
				}
				return {
					content: JSON.stringify({ steps: [{ verb: 'wait', seconds: 1 }] }),
					toolCalls: [],
				};
			}),
			execute: async (step) => ({ status: 'ok', verb: step.verb }),
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			talk,
			minThoughtInterval: 0,
			toolRounds: 0,
			repairRetries: 0,
			strategicInterval: 0,
		});
		const forager = soloCharacter<Body>({
			id: 'Forager',
			identity: { role: 'Forager.' },
			provider: new FakeProvider((req) => {
				prompts.push(String(req.messages[req.messages.length - 1]?.content ?? ''));
				return {
					content: JSON.stringify({ steps: [{ verb: 'wait', seconds: 1 }] }),
					toolCalls: [],
				};
			}),
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			talk,
			minThoughtInterval: 0,
			toolRounds: 0,
			repairRetries: 0,
			strategicInterval: 0,
		});
		await keeper.mind!.tick(1);
		await forager.mind!.tick(1);
		await keeper.mind!.tick(2);
		assert.deepEqual(conversationOf(prompts[0]), ['BridgeKeeper (to you): That costs 10 gold.']);
		assert.deepEqual(conversationOf(said.at(-1)), ['Me (to Forager): That costs 10 gold.']);
	});

	it('takes no identity or goals from the arc reply: set_identity and set_goal are verbs', async () => {
		const provider = new FakeProvider(() => ({
			content: JSON.stringify({
				steps: [{ verb: 'wait', seconds: 8 }],
				identity: { role: 'Night watch of EastGate.' },
				goals: [{ text: 'Hold EastGate.', priority: 3 }],
			}),
			toolCalls: [],
		}));
		const agent = soloCharacter<Body>({
			id: 'Assistant',
			identity: { role: 'You assist Player.', traits: ['obedient'] },
			goals: [{ text: 'Follow Player', priority: 2 }],
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			minThoughtInterval: 0,
			toolRounds: 0,
			repairRetries: 0,
			strategicInterval: 0,
		});
		const arc = await agent.mind!.tick(1);
		assert.equal(arc?.[0].verb, 'wait');
		assert.equal(agent.persona.identity.role, 'You assist Player.');
		assert.equal(agent.persona.goals[0]?.text, 'Follow Player');
	});

	it('runs set_identity as a verb', async () => {
		const provider = new FakeProvider(() => ({
			content: JSON.stringify({ steps: [{ verb: 'set_identity', role: 'Night watch of EastGate.', traits: ['stern'] }] }),
			toolCalls: [],
		}));
		const agent = soloCharacter<Body>({
			id: 'Assistant',
			identity: { role: 'You assist Player.', traits: ['obedient'] },
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			execute: async () => ({ status: 'ok' }),
			model: 'fake',
			minThoughtInterval: 0,
			toolRounds: 0,
			repairRetries: 0,
			strategicInterval: 0,
		});
		const arc = await agent.mind!.tick(1);
		assert.equal(arc?.[0].verb, 'set_identity');
		assert.equal(agent.persona.identity.role, 'Night watch of EastGate.');
		assert.deepEqual(agent.persona.identity.traits, ['stern']);
	});

	it('perform applies set_identity when the host runs the arc', async () => {
		const provider = new FakeProvider(() => ({
			content: JSON.stringify({ steps: [{ verb: 'set_identity', role: 'Watch', traits: ['stern', 'watchful'] }] }),
			toolCalls: [],
		}));
		const agent = soloCharacter<Body>({
			id: 'Assistant',
			identity: { role: 'You assist Player.', traits: ['obedient'] },
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			minThoughtInterval: 0,
			toolRounds: 0,
			repairRetries: 0,
			strategicInterval: 0,
		});
		const arc = await agent.mind!.tick(1);
		assert.equal(arc?.[0].verb, 'set_identity');
		assert.equal(agent.persona.identity.role, 'You assist Player.');
		const result = await agent.perform(arc![0]);
		assert.equal(result.status === 'ok', true);
		assert.equal(result.verb, 'set_identity');
		assert.equal(agent.persona.identity.role, 'Watch');
		assert.deepEqual(agent.persona.identity.traits, ['stern', 'watchful']);
	});

	it('set_identity changes the role, never the id', async () => {
		const agent = soloCharacter<Body>({
			id: 'Fern',
			identity: { role: 'Herbalist' },
			provider: new FakeProvider(() => ({
				content: JSON.stringify({ steps: [{ verb: 'wait', seconds: 1 }] }),
				toolCalls: [],
			})),
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			minThoughtInterval: 0,
			toolRounds: 0,
			repairRetries: 0,
			strategicInterval: 0,
		});
		const same = await agent.perform({ verb: 'set_identity', args: { role: 'Herbalist' } });
		assert.equal(same.status === 'ok', false);
		assert.equal(same.reason, 'nothing to change');
		const ok = await agent.perform({ verb: 'set_identity', args: { role: 'Watchman' } });
		assert.equal(ok.status === 'ok', true);
		assert.equal(agent.id, 'Fern');
		assert.equal(agent.persona.identity.role, 'Watchman');
		assert.ok(agent.mind!.memory.pinned().some((m) => m.text === 'You are Fern. Role: Watchman.'));
	});

	it('revises identity on a major event even when strategicInterval is 0', async () => {
		let calls = 0;
		const provider = new FakeProvider(() => {
			calls += 1;
			if (calls === 1) {
				return {
					content: JSON.stringify({
						identity: { role: 'I hold EastGate now.' },
						goals: [{ text: 'Hold EastGate.', priority: 3 }],
					}),
					toolCalls: [],
				};
			}
			return {
				content: JSON.stringify({ steps: [{ verb: 'wait', seconds: 1 }] }),
				toolCalls: [],
			};
		});
		const agent = soloCharacter<Body>({
			id: 'Assistant',
			identity: { role: 'You assist Player.' },
			goals: [{ text: 'Follow Player', priority: 2 }],
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			minThoughtInterval: 0,
			toolRounds: 0,
			repairRetries: 0,
			strategicInterval: 0,
		});
		agent.mind!.pushEvent({
			kind: 'HeardSpeech',
			text: 'Player says to you: "Guard EastGate."',
			tags: ['speech', 'Player'],
			major: true,
		});
		await agent.mind!.tick(1);
		assert.equal(calls, 2);
		assert.equal(agent.persona.identity.role, 'I hold EastGate now.');
		assert.equal(agent.persona.goals[0]?.text, 'Hold EastGate.');
	});

	it('does not revise goals when skipStrategic is set, even after a major event', async () => {
		let calls = 0;
		const agent = soloCharacter<Body>({
			id: 'Angler',
			identity: { role: 'angler' },
			goals: [{ text: 'Buy FireMushroom, unless you already have one.', priority: 2 }],
			provider: new FakeProvider(() => {
				calls += 1;
				return { content: JSON.stringify({ steps: [{ verb: 'wait', seconds: 1 }] }), toolCalls: [] };
			}),
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			minThoughtInterval: 0,
			toolRounds: 0,
			repairRetries: 0,
			skipStrategic: true,
			autoEnact: false,
		});
		agent.mind!.pushEvent({ kind: 'HeardSpeech', text: 'Forager says to you: "Do you sell SilverTrout?"', major: true });
		await agent.mind!.tick(200);
		assert.equal(calls, 1);
		assert.equal(agent.persona.goals[0]?.text, 'Buy FireMushroom, unless you already have one.');
	});

	/** An assistant whose first reply (the goal pass) is `goalReply` and whose next is a wait arc, in `arcFormat`; `seen` takes every request. */
	function goalPass(arcFormat:ArcFormat, goalReply:string, seen:ChatRequest[]):Character<Body> {
		return soloCharacter<Body>({
			id: 'Assistant',
			identity: { role: 'You assist Player.' },
			goals: [{ text: 'Follow Player', priority: 2 }],
			provider: new FakeProvider((req) => {
				seen.push(req);
				return { content: seen.length === 1 ? goalReply : ARC_FORMATS[arcFormat].isText ? 'wait(seconds=1)' : JSON.stringify({ steps: [{ verb: 'wait', seconds: 1 }] }), toolCalls: [] };
			}),
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			minThoughtInterval: 0,
			toolRounds: 0,
			repairRetries: 0,
			strategicInterval: 0,
			autoEnact: false,
			arcFormat,
			takesGrammar: true,
		});
	}

	const speech:MindEvent = {
		kind: 'HeardSpeech',
		text: 'Player says to you: "Go to the waterfall."',
		tags: ['speech', 'Player'],
		major: true,
	};

	for (const format of [ArcFormat.Unconstrained, ArcFormat.ArcText]) {
		it(`revises goals in free Arc text when arcFormat is ${format}: set_goal, drop_goal and set_identity`, async () => {
			const seen:ChatRequest[] = [];
			const agent = goalPass(format, 'set_goal(goal=Go to the waterfall, priority=3)\ndrop_goal(goal=Follow Player)\nset_identity(role=Waterfall scout)', seen);
			agent.mind!.pushEvent(speech);
			await agent.mind!.tick(1);
			assert.equal(seen.length, 2, 'the goal pass, then the arc');
			assert.equal(seen[0].responseFormat, undefined);
			assert.equal(seen[0].grammar, undefined, 'a goal pass may be empty, which no reply grammar holds');
			assert.match(chatContentText(seen[0].messages[1].content), /Reply with only Arc text, one verb per line: set_goal\(goal, priority\?\) adds a goal/);
			assert.match(chatContentText(seen[0].messages[1].content), /Name every argument, as in set_goal\(goal="what you want", priority=2\)/);
			assert.equal(chatContentText(seen[0].messages[1].content).includes('Emit JSON'), false);
			assert.deepEqual(agent.persona.goals.map((goal) => goal.text), ['Go to the waterfall']);
			assert.equal(agent.persona.goals[0].priority, 3);
			assert.equal(agent.persona.identity.role, 'Waterfall scout');
		});
	}

	it('changes nothing for a goal pass that is empty, not Arc text, or holds any other verb', async () => {
		for (const reply of ['', 'I keep following the Player.', 'go_to(Waterfall)', 'set_goal(goal=Swim) ; go_to(Waterfall)', 'set_goal(']) {
			const seen:ChatRequest[] = [];
			const agent = goalPass(ArcFormat.Unconstrained, reply, seen);
			agent.mind!.pushEvent(speech);
			await agent.mind!.tick(1);
			assert.deepEqual(agent.persona.goals.map((goal) => goal.text), ['Follow Player'], JSON.stringify(reply));
			assert.equal(agent.persona.identity.role, 'You assist Player.');
		}
	});

	it('revises goals under the fixed goals schema in Arc JSON', async () => {
		const seen:ChatRequest[] = [];
		const agent = goalPass(ArcFormat.ArcJSON, JSON.stringify({ goals: [{ text: 'Go to the waterfall' }] }), seen);
		agent.mind!.pushEvent(speech);
		await agent.mind!.tick(1);
		assert.equal(seen[0].responseFormat?.name, 'goals');
		assert.equal(seen[0].responseFormat?.strict, true);
		assert.deepEqual((seen[0].responseFormat?.schema as { required:string[] }).required, ['goals']);
		assert.match(chatContentText(seen[0].messages[1].content), /Reply with the whole goals list, or "goals":\[\] to keep yours, and "identity" only if needed:\n\{\n\t"goals":\[\n\t\t\{"text":"...","priority":0\}\n\t\],/);
		assert.equal(seen[1].responseFormat?.name, 'reply');
		assert.deepEqual(agent.persona.goals.map((goal) => goal.text), ['Go to the waterfall']);
		const kept:ChatRequest[] = [];
		const same = goalPass(ArcFormat.ArcJSON, '{"goals":[]}', kept);
		same.mind!.pushEvent(speech);
		await same.mind!.tick(1);
		assert.deepEqual(same.persona.goals.map((goal) => goal.text), ['Follow Player']);
	});

	it('recalls world knowledge beside memory for leftover English, with no lookup tool of its own', async () => {
		let grepped = '';
		const provider = new FakeProvider((req) => {
			const hasTool = req.messages.some((m) => m.role === 'tool');
			if (!hasTool && req.tools?.some((t) => t.name === 'recall')) {
				const system = String(req.messages.find((m) => m.role === 'system')?.content);
				assert.match(system, /recall also searches what you know of the world/);
				assert.deepEqual(req.tools?.map((t) => t.name).filter((name) => name !== 'recall' && name !== 'earshot'), []);
				return {
					content: undefined,
					toolCalls: [{
						id: 'g1',
						name: 'recall',
						arguments: JSON.stringify({ query: 'trees' }),
					}],
				};
			}
			const tool = req.messages.find((m) => m.role === 'tool');
			grepped = String(tool?.content ?? '');
			return goToNamedInteractable()(req);
		});
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			goals: [{ text: 'Find the forest' }],
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			// Native tool calls, as a model whose Arc text nothing holds makes them.
			arcFormat: ArcFormat.Unconstrained,
			model: 'fake',
			hideObserve: true,
			toolRounds: 1,
			repairRetries: 0,
			strategicInterval: 0,
			...featured(new KnowledgeFeature<Body>({ pages: [{
				name: 'Tree',
				aliases: ['trees'],
				text: 'Landmark type. Many; not reachable with go_to.',
			}] })),
		});
		await agent.mind!.tick(1);
		// One row per article, as memories are shown.
		assert.match(grepped, /^- Tree \(trees\): /);
		assert.match(grepped, /not reachable with go_to/);
	});

	it('omits see_map when the host has no map or the model cannot see', async () => {
		const names:string[][] = [];
		const capture = new FakeProvider((req) => {
			names.push((req.tools ?? []).map((t) => t.name));
			return goToNamedInteractable()(req);
		});
		const base = {
			id: 'Guard',
			identity: { role: 'guard' },
			goals: [{ text: 'Go to EastGate' }],
			provider: capture,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			toolRounds: 0,
			repairRetries: 0,
		};
		await soloCharacter<Body>({ ...base, vision: true }).mind!.tick(1);
		await soloCharacter<Body>({
			...base,
			...featured(new TestMap()),
			vision: false,
		}).mind!.tick(1);
		assert.equal(names[0]?.includes('see_map'), false);
		assert.equal(names[1]?.includes('see_map'), false);
		assert.equal(names[0]?.length ?? 0, 0);
		assert.equal(names[1]?.length ?? 0, 0);
	});

	it('omits other verbs from a tool description when the kit does not grant them', async () => {
		let description = '';
		const provider = new FakeProvider((req) => {
			description = req.tools?.find((tool) => tool.name === 'see_map')?.description ?? '';
			return { content: '{"steps":[{"verb":"wait"}]}', toolCalls: [] };
		});
		const verbs = new VerbRegistry().addAll(STOCK_VERB_DEFS);
		await soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			goals: [{ text: 'Look around' }],
			provider,
			verbs,
			kit: { verbs: ['wait'] },
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			// Native tool calls, as a model whose Arc text nothing holds makes them.
			arcFormat: ArcFormat.Unconstrained,
			model: 'fake',
			toolRounds: 1,
			repairRetries: 0,
			vision: true,
			...featured(new TestMap()),
		}).mind!.tick(1);
		assert.match(description, /Look here before you ask where something is/);
		assert.equal(description.includes('wander'), false);
		const withWander = new FakeProvider((req) => {
			description = req.tools?.find((tool) => tool.name === 'see_map')?.description ?? '';
			return { content: '{"steps":[{"verb":"wait"}]}', toolCalls: [] };
		});
		await soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			goals: [{ text: 'Look around' }],
			provider: withWander,
			verbs,
			kit: { verbs: ['wait', 'wander'] },
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			arcFormat: ArcFormat.Unconstrained,
			model: 'fake',
			toolRounds: 1,
			repairRetries: 0,
			vision: true,
			...featured(new TestMap()),
		}).mind!.tick(1);
		assert.match(description, /Look here before you `wander`/);
	});

	it('runs see_map and injects the image on the next user turn', async () => {
		let calls = 0;
		const provider = new FakeProvider((req) => {
			calls += 1;
			if (calls === 1) {
				assert.ok((req.tools ?? []).some((t) => t.name === 'see_map'));
				assert.equal(req.toolChoice, 'auto');
				const system = req.messages.find((m) => m.role === 'system');
				assert.match(String(system?.content), new RegExp(`${DEFAULT_YOU_SYMBOL} = you`));
				return {
					content: undefined,
					toolCalls: [{ id: 'call_map', name: 'see_map', arguments: '{"zoom":1}' }],
				};
			}
			assert.equal(req.tools, undefined, 'spent, tools are not sent at all');
			assert.equal(req.toolChoice, undefined);
			const tool = req.messages.find((m) => m.role === 'tool');
			const body = JSON.parse(String(tool?.content));
			assert.equal(body.ok, true);
			assert.equal(body.zoom, 1);
			assert.equal(body.legend, 'you, EastGate', 'itself once, and nothing off the map, or nowhere');
			assert.equal(/\d/.test(String(body.legend)), false);
			const pictured = req.messages.find((m) => m.role === 'user' && Array.isArray(m.content));
			assert.ok(pictured && Array.isArray(pictured.content));
			const image = pictured.content.find((p) => p.type === 'image_url');
			assert.equal(image?.type, 'image_url');
			if (image?.type === 'image_url') {
				assert.match(image.image_url.url, /^data:image\/png/);
			}
			return goToNamedInteractable()(req);
		});
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			goals: [{ text: 'Go to EastGate' }],
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			// Native tool calls, as a model whose Arc text nothing holds makes them.
			arcFormat: ArcFormat.Unconstrained,
			model: 'fake',
			toolRounds: 1,
			areLookupsKept: () => false,
			repairRetries: 0,
			vision: true,
			...featured(new TestMap({ EastGate: [3, 0], FarTower: [90, 0], Guard: [0, 0] })),
		});
		const arc = await agent.mind!.tick(1);
		assert.equal(calls, 2);
		assert.equal(arc?.[0].verb, 'go_to');
	});

	it('runs see_map as SVG text for a model that does not see', async () => {
		let calls = 0;
		let shown = '';
		const provider = new FakeProvider((req) => {
			calls += 1;
			if (calls === 1) {
				assert.ok((req.tools ?? []).some((t) => t.name === 'see_map'));
				return { content: undefined, toolCalls: [{ id: 'call_map', name: 'see_map', arguments: '{"zoom":1}' }] };
			}
			shown = req.messages.map((m) => chatContentText(m.content)).join('\n');
			return goToNamedInteractable()(req);
		});
		await soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			goals: [{ text: 'Go to EastGate' }],
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			arcFormat: ArcFormat.Unconstrained,
			model: 'fake',
			toolRounds: 1,
			areLookupsKept: () => false,
			repairRetries: 0,
			vision: false,
			...featured(new TestMap({ EastGate: [3, 0], FarTower: [90, 0], Guard: [0, 0] }, { form: MapForm.SVG })),
		}).mind!.tick(1);
		assert.equal(calls, 2);
		assert.match(shown, /Your own map, drawn for you alone: nobody sent it and nobody else sees it \(SVG, exact/);
		assert.match(shown, /<path class="c3d6e34" fill-rule="evenodd" d="M /, 'the land traced, named by its color');
		assert.match(shown, /<circle id="EastGate" cx="3" cy="0" r="0.5"\/>/, 'east is x');
		assert.match(shown, /<circle id="you" /);
		assert.doesNotMatch(shown, /FarTower|Nowhere/, 'nothing off the map, or nowhere');
	});

	it('draws the land of an SVG map in the corners the host drew it in', async () => {
		let calls = 0;
		let shown = '';
		const provider = new FakeProvider((req) => {
			calls += 1;
			if (calls === 1) {
				return { content: undefined, toolCalls: [{ id: 'call_map', name: 'see_map', arguments: '{"zoom":1}' }] };
			}
			shown = req.messages.map((m) => chatContentText(m.content)).join('\n');
			return goToNamedInteractable()(req);
		});
		const draw = ():MapDrawing => ({ colors: [[0x3d6e34, 0x3a6a8a]], from: [1, 1], to: [3, 2], landmarks: [], kinds: { [0x3d6e34]: 'grass', [0x3a6a8a]: 'water' } });
		await soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			goals: [{ text: 'Go to EastGate' }],
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			arcFormat: ArcFormat.Unconstrained,
			model: 'fake',
			toolRounds: 1,
			areLookupsKept: () => false,
			repairRetries: 0,
			vision: false,
			...featured(new TestMap({ Guard: [0, 0] }, { form: MapForm.SVG, draw })),
		}).mind!.tick(1);
		assert.match(shown, /<path class="grass" fill-rule="evenodd" d="M 2 1 L 2 2 L 1 2 L 1 1 Z"\/>/);
		assert.match(shown, /<path class="water" fill-rule="evenodd" d="M 2 1 L 3 1 L 3 2 L 2 2 Z"\/>/);
	});

	it('draws a thing that is one box as its rectangle, and a character as a circle', async () => {
		let calls = 0;
		let shown = '';
		const provider = new FakeProvider((req) => {
			calls += 1;
			if (calls === 1) {
				return { content: undefined, toolCalls: [{ id: 'call_map', name: 'see_map', arguments: '{"zoom":1}' }] };
			}
			shown = req.messages.map((m) => chatContentText(m.content)).join('\n');
			return goToNamedInteractable()(req);
		});
		/** A map whose world gives Meadow one box, 14 paces square. */
		class BoxMap extends TestMap {
			protected override partsOf(id:string):{ box:{ x:number; y:number; width:number; height:number }; isBox:boolean }[] {
				return id === 'Meadow' ? [{ box: { x: 1, y: 1, width: 14, height: 14 }, isBox: true }] : [];
			}
		}
		await soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			goals: [{ text: 'Go to EastGate' }],
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			arcFormat: ArcFormat.Unconstrained,
			model: 'fake',
			toolRounds: 1,
			areLookupsKept: () => false,
			repairRetries: 0,
			vision: false,
			...featured(new BoxMap({ Guard: [0, 0], Meadow: [8, -8] }, { form: MapForm.SVG })),
		}).mind!.tick(1);
		assert.match(shown, /<rect id="Meadow" x="1" y="1" width="14" height="14"\/>/);
		assert.doesNotMatch(shown, /<circle id="Meadow"/);
	});

	it('draws a landmark whose middle is off its land as a path of its name, found by its spots', async () => {
		let calls = 0;
		let shown = '';
		const provider = new FakeProvider((req) => {
			calls += 1;
			if (calls === 1) {
				return { content: undefined, toolCalls: [{ id: 'call_map', name: 'see_map', arguments: '{"zoom":1}' }] };
			}
			shown = req.messages.map((m) => chatContentText(m.content)).join('\n');
			return goToNamedInteractable()(req);
		});
		// A wall bent round a corner: its middle lies on the grass inside the bend.
		const [W, G] = [0x7a7a7a, 0x3d6e34];
		const draw = ():MapDrawing => ({ colors: [[W, W, W], [G, G, W], [G, G, W]], from: [0, 0], to: [3, 3], landmarks: [{ id: 'BentWall', symbol: 'W', kind: 'wall', spots: [[0.5, 0.5], [2.5, 2.5]] }], kinds: { [W]: 'wall', [G]: 'grass' } });
		await soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			goals: [{ text: 'Go to EastGate' }],
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			arcFormat: ArcFormat.Unconstrained,
			model: 'fake',
			toolRounds: 1,
			areLookupsKept: () => false,
			repairRetries: 0,
			vision: false,
			...featured(new TestMap({ Guard: [0, 0], BentWall: [1.5, 1.5] }, { form: MapForm.SVG, draw })),
		}).mind!.tick(1);
		assert.match(shown, /<path id="BentWall" class="wall" /);
		assert.doesNotMatch(shown, /<circle id="BentWall"/, 'the wall is its path, not a dot at its middle');
	});

	it('draws a landmark with a line as the line it runs along on an SVG map, in place of its land', async () => {
		const [W, G] = [0x7a7a7a, 0x3d6e34];
		const draw = ():MapDrawing => ({ colors: [[W, W, W], [G, G, W], [G, G, W]], from: [0, 0], to: [3, 3], landmarks: [{ id: 'BentWall', symbol: 'W', kind: 'wall', spots: [[0.5, 0.5], [2.5, 2.5]], line: [[0.5, 0.5], [2.5, 0.5], [2.5, 2.5]] }], kinds: { [W]: 'wall', [G]: 'grass' } });
		const map = new TestMap({ Guard: [0, 0], BentWall: [1.5, 1.5] }, { form: MapForm.SVG, draw });
		const mind = soloCharacter<Body>({ id: 'Guard', identity: { role: 'guard' }, provider: new FakeProvider(goToNamedInteractable()), ...stockVerbs(), body: () => ({ paragraph: paragraph() }), model: 'fake', ...featured(map) }).mind!;
		const { svg } = (await map.svgLook(mind, 1))!;
		assert.match(svg, /<path id="BentWall" class="wall" d="M 0.5 0.5 L 2.5 0.5 L 2.5 2.5"\/>/);
		assert.doesNotMatch(svg, /id="BentWall"[^>]*fill-rule/, 'not the outline of its land');
	});

	it('shows one floor at a time on an SVG map: the looker\'s own, or the floor see_map asks for', async () => {
		/** A Three.js world of floors 3 paces high: a Stool on the Guard's floor, a Lamp on the one above. */
		class FloorMap extends TestMap {
			protected override viewpoint():{ id:string; point:Vec; axes:Axes } {
				return { id: 'Guard', point: [0, 0, 0], axes: Axes.ThreeJS };
			}
		}
		const floors:(number | undefined)[] = [];
		const draw = (who:string, view:MapView):MapDrawing => {
			floors.push(view.floor);
			return { colors: [[0x3d6e34]], landmarks: ['Stool', 'Lamp'].map((id) => ({ id, symbol: '🏠' })) };
		};
		const map = new FloorMap({ Guard: [0, 0, 0], Stool: [2, 0, 0], Lamp: [2, 3.5, 0] }, { form: MapForm.SVG, draw, floorOf: ([, y]) => Math.floor(y! / 3) });
		const mind = soloCharacter<Body>({ id: 'Guard', identity: { role: 'guard' }, provider: new FakeProvider(goToNamedInteractable()), ...stockVerbs(), body: () => ({ paragraph: paragraph() }), model: 'fake', ...featured(map) }).mind!;
		const own = (await map.svgLook(mind, 1))!;
		assert.equal(own.floor, 0);
		assert.match(own.svg, /id="Stool"/);
		assert.match(own.svg, /id="you"/);
		assert.doesNotMatch(own.svg, /id="Lamp"/, 'the Lamp is a floor up');
		const tool = map.tool;
		assert.match(typeof tool.description === 'function' ? tool.description(mind) : tool.description, /floor: the number of a floor to look at instead of yours \(0\)\./);
		const answer = await tool.handler({ paragraph: paragraph() }, { zoom: 1, floor: 1 }, mind, undefined as never) as ShownAnswer;
		assert.equal((answer.answer as { floor:number }).floor, 1);
		const above = answer.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
		assert.match(above, /id="Lamp"/);
		assert.doesNotMatch(above, /id="Stool"|id="you"/, 'the Stool and the Guard are a floor down');
		assert.deepEqual(floors, [0, 1], 'the game is told the floor it draws');
	});

	it('shows everything on one map, with no floor to ask for, where the world has one floor', async () => {
		const map = new TestMap({ Guard: [0, 0], Stool: [2, 0] }, { form: MapForm.SVG });
		const mind = soloCharacter<Body>({ id: 'Guard', identity: { role: 'guard' }, provider: new FakeProvider(goToNamedInteractable()), ...stockVerbs(), body: () => ({ paragraph: paragraph() }), model: 'fake', ...featured(map) }).mind!;
		const look = (await map.svgLook(mind, 1, { floor: 3 }))!;
		assert.equal(look.floor, undefined);
		assert.match(look.svg, /id="Stool"/);
		const tool = map.tool;
		const parameters = typeof tool.parameters === 'function' ? tool.parameters(mind) : tool.parameters;
		assert.equal('floor' in (parameters.properties ?? {}), false);
		assert.doesNotMatch(typeof tool.description === 'function' ? tool.description(mind) : tool.description, /floor/);
	});

	it('runs see_map written as arc text as the tool call it meant, picture and all', async () => {
		let calls = 0;
		const map = new TestMap();
		const provider = new FakeProvider((req) => {
			calls += 1;
			if (calls === 1) {
				return { content: 'see_map({zoom:1})', toolCalls: [] };
			}
			const last = req.messages[req.messages.length - 1];
			assert.equal(last?.role, 'user');
			assert.match(chatContentText(last?.content), /Those were tools written as text; they ran anyway:\nsee_map: /);
			assert.ok(Array.isArray(last?.content) && last.content.some((part) => part.type === 'image_url'), 'the map picture came along, in the same message');
			return { content: 'wait(seconds=1)', toolCalls: [] };
		});
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			goals: [{ text: 'Go to EastGate' }],
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			toolRounds: 1,
			areLookupsKept: () => false,
			repairRetries: 1,
			arcFormat: ArcFormat.Unconstrained,
			vision: true,
			...featured(map),
		});
		const arc = await agent.mind!.tick(1);
		assert.equal(calls, 2);
		assert.equal(map.draws, 1);
		assert.equal(arc?.[0].verb, 'wait');
	});

	it('centers the map on what it calls a name, only as far as it reaches, asking the host once', async () => {
		const points = { RockCity: [30, 0], Barn: [36, 6], FarTown: [45, 0] };
		const answers = async (calls:{ [name:string]:unknown }[], options:Partial<MapOptions> = {}, names:{ [name:string]:string } = {}):Promise<{ [name:string]:unknown }[]> => {
			const answered:{ [key:string]:unknown }[] = [];
			for (const args of calls) {
				let offered:unknown;
				const map = new TestMap(points, options);
				const agent = soloCharacter<Body>({
					id: 'Guard',
					identity: { role: 'guard' },
					goals: [{ text: 'Look around' }],
					provider: new FakeProvider((req) => {
						const tool = req.messages.find((m) => m.role === 'tool');
						offered ??= req.tools?.find(({ name }) => name === 'see_map')?.parameters;
						if (!tool) {
							return { content: undefined, toolCalls: [{ id: 'call_map', name: 'see_map', arguments: JSON.stringify(args) }] };
						}
						answered.push({ ...JSON.parse(String(tool.content)), offered });
						return { content: '{"steps":[{"verb":"wait"}]}', toolCalls: [] };
					}),
					...stockVerbs(),
					...perception(),
					body: () => ({ paragraph: paragraph() }),
					arcFormat: ArcFormat.Unconstrained,
					model: 'fake',
					toolRounds: 1,
					areLookupsKept: () => false,
					vision: true,
					...featured(map),
				});
				Object.entries(names).forEach(([id, name]) => agent.persona.names.name(id, name));
				await agent.mind!.tick(1);
				answered.at(-1)!.draws = map.draws;
			}
			return answered;
		};
		const [city, missing, known] = await answers([{ at: 'RockCity', zoom: 1 }, { at: 'Atlantis', zoom: 1 }, { at: 'Nowhere', zoom: 1 }]);
		assert.deepEqual([city.ok, city.legend, city.draws], [true, 'RockCity, Barn', 1], 'about the city: itself is off it');
		assert.deepEqual([missing.ok, missing.reason, missing.draws], [false, 'Your map shows no Atlantis.', 0]);
		assert.equal(known.reason, 'Your map shows no Nowhere.', 'nothing the world knows the place of');
		const [byName, byID, lost] = await answers([{ at: 'Home', zoom: 1 }, { at: 'RockCity', zoom: 1 }, { at: 'Faraway', zoom: 1 }], { reach: () => 40 }, { RockCity: 'Home', FarTown: 'Faraway' });
		assert.equal(byName.legend, 'Home, Barn');
		assert.equal(byID.legend, 'Home, Barn', 'shown by its own name whichever way it asks');
		assert.equal(lost.reason, 'Your map shows no Faraway.', 'past its reach, by its own name');
		const [self] = await answers([{ at: 'you', zoom: 1 }]);
		assert.deepEqual([self.ok, self.legend], [true, 'you'], 'about itself, by its own name on the map');
		const [unoffered] = await answers([{ at: 'RockCity' }], { reach: () => 0 });
		assert.equal(unoffered.legend, 'you', 'about itself');
		const propertiesOf = ({ offered }:{ [key:string]:unknown }):string[] => Object.keys((offered as { properties:object }).properties);
		assert.deepEqual([propertiesOf(city), propertiesOf(unoffered)], [['zoom', 'at'], ['zoom']]);
	});

	it('calls a landmark by the name the mind has for it or would give it, or by its kind or id', async () => {
		const { mind, persona } = soloCharacter<Body>({ id: 'Guard', identity: { role: 'guard' }, provider: new FakeProvider(() => ({ content: '', toolCalls: [] })), ...stockVerbs(), ...perception(), body: () => ({ paragraph: paragraph() }) });
		persona.names.name('RockCity', 'Home');
		persona.names.knowsByRule = (id) => (id === 'Bram' ? [] : KNOWS_ALL);
		const points = { RockCity: [3, 0], Barn: [-9, 0], Bram: [0, 9] };
		const legend = async (marks:Partial<Landmark>):Promise<string | undefined> => (await new TestMap(points, { cluster: 0 }, marks).look(mind!, 1))?.legend;
		assert.equal(await legend({}), 'you, Home, Barn, StrangerA', 'Bram is one whose name it does not know');
		assert.equal(await legend({ label: MapLabel.ID }), 'you, RockCity, Barn, Bram');
		assert.equal(await legend({ label: MapLabel.Kind, kind: 'Place' }), 'you, PlaceA, PlaceB, PlaceC');
		assert.equal(persona.names.resolve('PlaceB'), 'Barn', 'it can act on it');
	});

	it('puts map.you in the standing see_map hint', async () => {
		const provider = new FakeProvider((req) => {
			const system = req.messages.find((m) => m.role === 'system');
			assert.match(String(system?.content), /🎯 = you/);
			assert.equal(String(system?.content).includes(`${DEFAULT_YOU_SYMBOL} = you`), false);
			return goToNamedInteractable()(req);
		});
		await soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			goals: [{ text: 'Go to EastGate' }],
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			toolRounds: 1,
			repairRetries: 0,
			vision: true,
			...featured(new TestMap({}, { you: '🎯' })),
		}).mind!.tick(1);
	});

	it('think(about) is a one-shot note', async () => {
		const seen:string[] = [];
		const provider = new FakeProvider((req) => {
			const user = req.messages.find((m) => m.role === 'user');
			if (typeof user?.content === 'string') {
				seen.push(user.content);
			}
			return {
				content: JSON.stringify({ steps: [{ verb: 'wait', seconds: 1 }] }),
				toolCalls: [],
			};
		});
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			minThoughtInterval: 0,
			toolRounds: 0,
			repairRetries: 0,
		});
		const ok = await agent.perform({ verb: 'think', args: { about: 'how to open EastGate' } });
		assert.equal(ok.status === 'ok', true);
		const blank = await agent.perform({ verb: 'think', args: { about: '   ' } });
		assert.equal(blank.status === 'ok', true);
		assert.equal(agent.toJSON().mind!.thinkAbout, undefined);
		const again = await agent.perform({ verb: 'think', args: { about: 'which key' } });
		assert.equal(again.status === 'ok', true);
		await agent.mind!.tick(1);
		assert.ok(seen.some((s) => s.includes('You asked to think about: which key')));
		await agent.mind!.tick(2);
		assert.equal(seen.filter((s) => s.includes('which key')).length, 1);
		const long = 'x'.repeat(300);
		const capped = await agent.perform({ verb: 'think', args: { about: long } });
		assert.equal(capped.status === 'ok', true);
		const json = agent.toJSON();
		assert.equal(json.mind!.thinkAbout?.length, 200);
	});

	it('runs a think() in an else block once the step it tests has failed', async () => {
		const provider = new FakeProvider(() => ({
			content: JSON.stringify({ steps: [{ verb: 'if', cond: [{ verb: 'go_to', target: 'EastGate' }], arc: [{ verb: 'wait' }], else: [{ verb: 'think', about: 'how to open it' }] }] }),
			toolCalls: [],
		}));
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			execute: async (step) => ({ status: step.verb === 'go_to' ? 'failed' : 'ok', verb: step.verb }),
			model: 'fake',
			minThoughtInterval: 0,
			toolRounds: 0,
			repairRetries: 0,
		});
		const arc = await agent.mind!.tick(1);
		assert.equal(arc?.[0].verb, 'if');
		await waitUntil(() => agent.toJSON().mind!.thinkAbout === 'how to open it');
	});

	it('turns down a think() at the root of a reply, and keeps the step it began', async () => {
		const provider = new FakeProvider(() => ({
			content: JSON.stringify({ steps: [{ verb: 'go_to', target: 'EastGate' }, { verb: 'think', about: 'which key' }] }),
			toolCalls: [],
		}));
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			execute: async (step) => ({ status: 'ok', verb: step.verb }),
			model: 'fake',
			minThoughtInterval: 0,
			toolRounds: 0,
			repairRetries: 0,
		});
		const arc = await agent.mind!.tick(1);
		assert.deepEqual(arc?.map((step) => step.verb), ['go_to'], 'the step it began stands');
		assert.match(agent.mind!.events().find((e) => e.kind === 'dropped')?.text ?? '', /did not run: its think could not be read\.$/);
		assert.equal(agent.toJSON().mind!.thinkAbout, undefined);
		// The reply failed where it was dropped, though what stood went well: the step it began does not hide that.
		assert.deepEqual([agent.mind!.lastResult?.status, agent.mind!.lastResult?.verb], ['failed', 'think']);
	});

	it('is told its reply\'s first failure, though the steps after it went well', async () => {
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			provider: new FakeProvider(() => ({ content: JSON.stringify({ steps: [{ verb: 'go_to', target: 'EastGate', then: 'always' }, { verb: 'say', text: 'Done.' }] }), toolCalls: [] })),
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			execute: async (step) => (step.verb === 'go_to' ? { status: 'failed', verb: 'go_to', reason: 'the gate is shut' } : { status: 'ok', verb: step.verb }),
			model: 'fake',
			minThoughtInterval: 0,
			toolRounds: 0,
		});
		await agent.mind!.tick(1);
		await sleep(20);
		assert.deepEqual([agent.mind!.lastResult?.status, agent.mind!.lastResult?.verb], ['failed', 'go_to']);
	});

	it('is told its reply\'s first failure, and the one it ended on', async () => {
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			provider: new FakeProvider(() => ({ content: JSON.stringify({ steps: [{ verb: 'pick_up', item: 'Lamp', then: 'always' }, { verb: 'give', item: 'Lamp', to: 'Player' }, { verb: 'say', text: 'Done.' }] }), toolCalls: [] })),
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			execute: async (step) => ({ status: 'failed', verb: step.verb, reason: step.verb === 'give' ? 'you have no Lamp' : 'the Lamp is nailed down' }),
			model: 'fake',
			minThoughtInterval: 0,
			toolRounds: 0,
		});
		await agent.mind!.tick(1);
		await sleep(20);
		assert.equal(agent.mind!.lastResult?.reason, 'the Lamp is nailed down');
		assert.deepEqual(agent.mind!.events().filter((event) => event.kind === 'arc_result').map((event) => event.text), ['give: you have no Lamp', 'pick_up: the Lamp is nailed down']);
	});

	/** A guard whose every pick_up fails, its reply `steps` (each of `items` picked up in turn, joined by `;`), after its one thought: `items[0]` is what it is told of the reply. */
	async function failingPickUps(items:readonly string[], steps:object[] = items.map((item) => ({ verb: 'pick_up', item, then: 'always' }))):Promise<string[]> {
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			provider: new FakeProvider(() => ({ content: JSON.stringify({ steps }), toolCalls: [] })),
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			execute: async (step) => ({ status: 'failed', verb: step.verb, reason: `the ${String(step.args.item)} is nailed down` }),
			model: 'fake',
			minThoughtInterval: 0,
			toolRounds: 0,
		});
		await agent.mind!.tick(1);
		await sleep(20);
		assert.equal(agent.mind!.lastResult?.reason, `the ${items[0]} is nailed down`);
		return agent.mind!.events().filter((event) => event.kind === 'arc_result').map((event) => event.text);
	}

	it('is told every failure of its reply once, those after the first as they happened', async () => {
		assert.deepEqual(await failingPickUps(['Lamp', 'Rope', 'Key']), [
			'pick_up: the Rope is nailed down',
			'pick_up: the Key is nailed down',
			'pick_up: the Lamp is nailed down',
		]);
	});

	it('is told a failure in a group that goes on past it, with where it was', async () => {
		const pickUp = (item:string, then?:string):object => ({ verb: 'pick_up', item, ...then ? { then } : {} });
		assert.deepEqual(await failingPickUps(['Lamp'], [{ verb: 'group', arc: [pickUp('Lamp', 'always'), pickUp('Rope')], then: 'always' }, pickUp('Key')]), [
			'pick_up: the Rope is nailed down',
			'pick_up: the Key is nailed down',
			'pick_up in a group: the Lamp is nailed down',
		]);
	});

	it('keeps at most three of the failures after its reply\'s first, the newest', async () => {
		assert.deepEqual(await failingPickUps(['Lamp', 'Rope', 'Key', 'Bell', 'Coin']), [
			'pick_up: the Key is nailed down',
			'pick_up: the Bell is nailed down',
			'pick_up: the Coin is nailed down',
			'pick_up: the Lamp is nailed down',
		]);
	});

	it('lets a think() stand in a host verb of its own once explicitThinkAllowedInside lists it', async () => {
		const prompts:string[] = [];
		const provider = new FakeProvider((req) => {
			prompts.push(chatContentText(req.messages[0].content));
			return { content: 'maybe(chance=0.5) { think("which key") }', toolCalls: [] };
		});
		const { verbs, kit } = stockVerbs();
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			provider,
			verbs: verbs.add('maybe', { args: { chance: 'number', arc: 'arc' } }),
			kit: { verbs: [...kit.verbs, 'maybe'] },
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			execute: async (step) => ({ status: 'ok', verb: step.verb }),
			model: 'fake',
			minThoughtInterval: 0,
			toolRounds: 0,
			repairRetries: 0,
			arcFormat: ArcFormat.Unconstrained,
			explicitThinkAllowedInside: [...DEFAULT_EXPLICIT_THINK_ALLOWED_INSIDE, 'maybe.arc'],
		});
		assert.equal((await agent.mind!.tick(1))?.[0].verb, 'maybe');
		assert.match(prompts[0], /NEVER write `think` in the steps; only inside if\/else or maybe\./,'choose is withheld without a System One');
	});

	it('tick occupies a thought slot; enact arms wait(until) and notes the queue', async () => {
		const think = { queue: new PriorityMindQueue({ processInterval: 0 }), minThoughtInterval: 0 };
		const q = think.queue;
		const provider = new FakeProvider(() => ({
			content: JSON.stringify({ steps: [{ verb: 'go_to', target: 'EastGate', then: 'always' }, { verb: 'wait', until: 'hasHeard' }] }),
			toolCalls: [],
		}));
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			execute: async (step) => ({ status: 'ok', verb: step.verb }),
			...think,
			autoEnact: false,
			model: 'fake',
			toolRounds: 0,
			repairRetries: 0,
		});
		q.ensure('Guard', { rethinks: false });
		const arc = await agent.mind!.tick(1);
		assert.equal(q.inFlight, 0);
		assert.equal(arc?.[0].verb, 'go_to');
		await agent.enact(arc!);
		assert.equal(q.arcOf('Guard'), undefined);
		const me = dummyEntity('me');
		const cat = buildCatalog({
			me,
			others: [],
			items: [],
			cache: new SampleCache(),
			distance: () => 1,
			nearRadius: 8,
			hasHeard: true,
		});
		assert.ok(q.scoreWatches('Guard', cat) > 0.05);
		q.beginThought('Guard');
		assert.equal(q.scoreWatches('Guard', cat), 0);
	});

	it('thinkNow skips minThoughtInterval and occupies the thought slot', async () => {
		const think = { queue: new PriorityMindQueue({ processInterval: 0 }), minThoughtInterval: 0 };
		const q = think.queue;
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			provider: new FakeProvider(() => ({
				content: JSON.stringify({ steps: [{ verb: 'wait' }] }),
				toolCalls: [],
			})),
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			execute: async (step) => ({ status: 'ok', verb: step.verb }),
			...think,
			autoEnact: false,
			minThoughtInterval: 30,
			model: 'fake',
			toolRounds: 0,
			repairRetries: 0,
		});
		q.ensure('Guard', { rethinks: false });
		internalsOf(agent).stamp(1);
		const first = await agent.mind!.tick(1);
		assert.equal(first?.[0].verb, 'wait');
		const skipped = await agent.mind!.tick(2);
		assert.equal(skipped, undefined);
		const forced = await agent.mind!.thinkNow({ about: 'the gate', enact: false });
		assert.equal(forced?.[0].verb, 'wait');
		assert.equal(q.inFlight, 0);
		assert.equal(q.isThinking('Guard'), false);
	});

	it('replaces a live arc when the current verb did not change during a thought', async () => {
		const think = { queue: new PriorityMindQueue({ processInterval: 0 }), minThoughtInterval: 0 };
		let releaseGoTo:(()=>void) | undefined;
		const chats:Array<{ enableReasoning?:boolean; user:string }> = [];
		const replies = [
			JSON.stringify({ steps: [{ verb: 'go_to', target: 'EastGate' }] }),
			JSON.stringify({ steps: [{ verb: 'wait' }] }),
		];
		const provider = new FakeProvider((req) => {
			const lastUser = [...req.messages].reverse().find((m) => m.role === 'user');
			chats.push({
				enableReasoning: req.enableReasoning,
				user: chatContentText(lastUser?.content),
			});
			return { content: replies.shift() ?? '', toolCalls: [] };
		});
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			execute: async (step) => {
				if (step.verb === 'go_to') {
					await new Promise<void>((r) => {
						releaseGoTo = r;
					});
					return { status: 'ok', verb: 'go_to' };
				}
				return { status: 'ok', verb: step.verb };
			},
			abortArc: () => {
				releaseGoTo?.();
			},
			...think,
			minThoughtInterval: 0,
			model: 'fake',
			toolRounds: 0,
			repairRetries: 0,
		});
		void agent.mind!.tick(1);
		await waitUntil(() => releaseGoTo !== undefined);
		const next = await agent.mind!.tick(2);
		assert.equal(next?.[0].verb, 'wait');
		assert.equal(agent.mind!.lastArc?.[0].verb, 'wait');
		assert.equal(chats.length, 2);
		assert.equal(chats[1]?.enableReasoning, true, 'a fresh thought asks for the mind\'s own thinking');
		assert.equal(chats[1]?.user.includes('live verb changed'), false);
	});

	it('shows a lone mind the program it runs, and pass keeps that program going', async () => {
		const think = { queue: new PriorityMindQueue({ processInterval: 0 }), minThoughtInterval: 0 };
		const users:string[] = [];
		const walks:unknown[] = [];
		let aborted = 0;
		let stop = ():void => {};
		let arrive = ():void => {};
		const replies = [
			JSON.stringify({ steps: [{ verb: 'go_to', target: 'EastGate' }] }),
			JSON.stringify({ steps: [{ verb: 'pass' }] }),
			JSON.stringify({ steps: [{ verb: 'pass' }, { verb: 'go_to', target: 'Well' }] }),
			JSON.stringify({ steps: [{ verb: 'say', text: 'Almost there' }] }),
		];
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			provider: new FakeProvider((req) => {
				users.push(chatContentText([...req.messages].reverse().find((m) => m.role === 'user')?.content));
				return { content: replies.shift() ?? '', toolCalls: [] };
			}),
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			execute: (step) => {
				if (step.verb !== 'go_to') {
					return Promise.resolve({ status: 'ok', verb: step.verb });
				}
				walks.push(step.args.target);
				return new Promise<ArcResult>((done) => {
					stop = () => done({ status: 'stopped', verb: 'go_to' });
					arrive = () => done({ status: 'ok', verb: 'go_to' });
				});
			},
			abortArc: () => {
				aborted += 1;
				stop();
			},
			...think,
			minThoughtInterval: 0,
			model: 'fake',
			toolRounds: 0,
			repairRetries: 0,
		});
		void agent.mind!.tick(1);
		await waitUntil(() => agent.verb === 'go_to');
		assert.equal(users[0].includes('Your program'), false, 'nothing runs yet');
		const before = aborted;
		await agent.mind!.tick(2);
		assert.match(users[1], /Your program, still running\. A reply that starts at the step marked ← now continues from there; nothing above it runs again\. A reply identical to what remains changes nothing \(or \{"steps":\[\{"verb":"pass"\}\]\}\)\. Other steps run after the program; a step marked ← now that never ends stops for them\.\nprogram\.arc \(running \d+s\)\n\{"steps":\[\{"verb":"go_to","target":"EastGate"\}\]\} \/\/ ← now, \d+s\nTo speak and keep it running, reply with only the say: \{"steps":\[\{"verb":"say","text":"…"\}\]\}\. A law, watch or remember runs beside it too\.\nTo drop it and do something else now, put the new steps in an instead step:\n\{"steps":\[\n\t\{"verb":"instead",\n\t\t"arc":\[\{"verb":"go_to","target":"PlaceA"\}\]\n\t\}\n\]\}\n\nThink in 5 sentences: what you want, what you know, and what is still missing\.$/, 'the think line comes last, just before the answer');
		assert.deepEqual([agent.verb, walks, aborted], ['go_to', ['EastGate'], before], 'pass needs no body: the walk goes on, never stopped');
		await agent.mind!.tick(3);
		assert.deepEqual([walks, aborted], [['EastGate'], before], 'a step that needs the body waits for the walk under way');
		await agent.mind!.tick(4);
		assert.deepEqual([agent.verb, walks, aborted, agent.arc?.map((step) => step.args.target)], ['go_to', ['EastGate'], before, ['EastGate', 'Well']], 'a reply of only a say runs beside it too, as the prompt says');
		arrive();
		await waitUntil(() => walks.length === 2);
		assert.deepEqual(walks, ['EastGate', 'Well'], 'and runs after it');
	});

	for (const format of [ArcFormat.ArcJSON, ArcFormat.Unconstrained]) {
		it(`drops a lone mind's program at once for a reply's instead, as ${format}; a reply without one waits its turn`, async () => {
			const walks:unknown[] = [];
			let aborted = 0;
			let stop = ():void => {};
			const step = (target:string):string => (format === ArcFormat.ArcJSON ? JSON.stringify({ steps: [{ verb: 'go_to', target }] }) : `go_to(${target})`);
			const instead = format === ArcFormat.ArcJSON ? JSON.stringify({ steps: [{ verb: 'instead', arc: [{ verb: 'go_to', target: 'Well' }] }] }) : 'instead {\n\tgo_to(Well)\n}';
			const replies = [step('EastGate'), step('Gate'), instead];
			const users:string[] = [];
			const agent = soloCharacter<Body>({
				id: 'Guard',
				identity: { role: 'guard' },
				provider: new FakeProvider((req) => {
					users.push(chatContentText(req.messages.at(-1)?.content));
					return { content: replies.shift() ?? '', toolCalls: [] };
				}),
				...stockVerbs(),
				...perception(),
				body: () => ({ paragraph: paragraph() }),
				execute: (run) => {
					if (run.verb !== 'go_to') {
						return Promise.resolve({ status: 'ok', verb: run.verb });
					}
					walks.push(run.args.target);
					return new Promise<ArcResult>((done) => {
						stop = () => done({ status: 'stopped', verb: 'go_to' });
					});
				},
				abortArc: () => {
					aborted += 1;
					stop();
				},
				queue: new PriorityMindQueue({ processInterval: 0 }),
				minThoughtInterval: 0,
				model: 'fake',
				toolRounds: 0,
				repairRetries: 0,
				arcFormat: format,
			});
			void agent.mind!.tick(1);
			await waitUntil(() => agent.verb === 'go_to');
			const before = aborted;
			await agent.mind!.tick(2);
			assert.ok(users[1].includes(`To speak and keep it running, reply with only the say: ${format === ArcFormat.ArcJSON ? '{"steps":[{"verb":"say","text":"…"}]}' : 'say("…")'}. A law, watch or remember runs beside it too.\n`), users[1]);
			assert.deepEqual([walks, aborted], [['EastGate'], before], 'a reply without instead waits for the walk under way');
			// A thought that begins a program runs on with it.
			void agent.mind!.tick(3);
			await waitUntil(() => walks.length === 2);
			assert.deepEqual(walks, ['EastGate', 'Well'], 'instead stops the walk at once');
			assert.ok(aborted > before);
			assert.deepEqual(agent.arc?.map((run) => run.args.target), ['Well'], 'and the step added after it');
		});
	}

	it('names only the verbs its kit has as running beside its program', async () => {
		const users:string[] = [];
		const replies = [JSON.stringify({ steps: [{ verb: 'go_to', target: 'EastGate' }] }), JSON.stringify({ steps: [{ verb: 'pass' }] })];
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			provider: new FakeProvider((req) => {
				users.push(chatContentText([...req.messages].reverse().find((m) => m.role === 'user')?.content));
				return { content: replies.shift() ?? '', toolCalls: [] };
			}),
			verbs: new VerbRegistry().addAll(STOCK_VERB_DEFS),
			kit: { verbs: ['go_to', 'pass', 'watch'] },
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			execute: (step) => (step.verb === 'go_to' ? new Promise<ArcResult>(() => undefined) : Promise.resolve({ status: 'ok', verb: step.verb })),
			queue: new PriorityMindQueue({ processInterval: 0 }),
			minThoughtInterval: 0,
			model: 'fake',
			toolRounds: 0,
			repairRetries: 0,
		});
		void agent.mind!.tick(1);
		await waitUntil(() => agent.verb === 'go_to');
		await agent.mind!.tick(2);
		const block = users[1].slice(users[1].indexOf('Your program'));
		assert.match(block, /\nA watch runs beside it, and it keeps running\.\n/);
		assert.equal(/\b(say|law|remember)\b/.test(block), false, block);
	});

	it('marks every running part of A while B, each with its channel', async () => {
		const users:string[] = [];
		const replies = [
			JSON.stringify({ steps: [{ verb: 'go_to', target: 'EastGate', while: [{ verb: 'wait', seconds: 100 }] }] }),
			JSON.stringify({ steps: [{ verb: 'pass' }] }),
		];
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			provider: new FakeProvider((req) => {
				users.push(chatContentText([...req.messages].reverse().find((m) => m.role === 'user')?.content));
				return { content: replies.shift() ?? '', toolCalls: [] };
			}),
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			execute: (step) => (step.verb === 'go_to' || step.verb === 'wait' ? new Promise<ArcResult>(() => undefined) : Promise.resolve({ status: 'ok', verb: step.verb })),
			queue: new PriorityMindQueue({ processInterval: 0 }),
			minThoughtInterval: 0,
			model: 'fake',
			toolRounds: 0,
			repairRetries: 0,
		});
		void agent.mind!.tick(1);
		await waitUntil(() => agent.verb === 'wait');
		await agent.mind!.tick(2);
		const marks = users[1].match(/← now, \d+s(, \w+)?/g) ?? [];
		assert.deepEqual(marks.map((mark) => mark.replace(/\d+s/, 'Ns')).sort(), ['← now, Ns', '← now, Ns, body'], users[1]);
	});

});

describe('repairs, mind verbs, and names', () => {
	function agentOf(provider:FakeProvider, extra:Partial<SoloOptions<Body>> = {}):Character<Body> {
		return soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			provider,
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			toolRounds: 0,
			repairRetries: 3,
			arcFormat: ArcFormat.Unconstrained,
			areLookupsKept: () => false,
			...extra,
		});
	}

	it('repairs a truncated reply without parsing it or reasoning', async () => {
		const reasoning:Array<boolean | undefined> = [];
		const provider = new FakeProvider((req) => {
			reasoning.push(req.enableReasoning);
			if (reasoning.length === 1) {
				return { content: 'go_to(Kee', toolCalls: [], truncated: true };
			}
			if (reasoning.length === 2) {
				assert.match(String(req.messages.at(-1)?.content), /cut off at the token limit/);
				assert.equal(req.messages.some((m) => String(m.content).includes('go_to(Kee')), false);
				return { content: 'nonsense(', toolCalls: [] };
			}
			return { content: 'go_to(EastGate)', toolCalls: [] };
		});
		const arc = await agentOf(provider).mind!.tick(1);
		assert.equal(arc?.[0].args.target, 'EastGate');
		assert.deepEqual(reasoning, [true, false, false]);
	});

	it('answers from reasoning the reasoning budget cut short, without reasoning again', async () => {
		const reasoning:(boolean | undefined)[] = [];
		const provider = new FakeProvider((req) => {
			reasoning.push(req.enableReasoning);
			if (reasoning.length === 1) {
				return { content: undefined, reasoning: 'The bridge is closed, so the EastGate is the way out', toolCalls: [], truncated: true };
			}
			assert.equal(req.messages.at(-2)?.role, 'assistant');
			assert.equal(req.messages.at(-2)?.content, 'The bridge is closed, so the EastGate is the way out');
			assert.match(String(req.messages.at(-1)?.content), /time to think is up/);
			return { content: 'go_to(EastGate)', toolCalls: [] };
		});
		const arc = await agentOf(provider).mind!.tick(1);
		assert.equal(arc?.[0].args.target, 'EastGate');
		assert.deepEqual(reasoning, [true, false]);
	});

	it('thinks again after a tool answers the turn that answered reasoning cut short', async () => {
		const replies:ChatResponse[] = [
			{ content: undefined, reasoning: 'Where is the EastGate?', toolCalls: [], truncated: true },
			{ content: undefined, toolCalls: [{ id: 'c1', name: 'count', arguments: '{}' }] },
			{ content: 'go_to(EastGate)', toolCalls: [] },
		];
		const reasoning:(boolean | undefined)[] = [];
		const provider = new FakeProvider((req) => {
			reasoning.push(req.enableReasoning);
			return replies.shift()!;
		});
		const tools = { count: { description: 'Counts.', parameters: { type: 'object', properties: {} }, handler: async () => 1 } };
		await agentOf(provider, { tools, toolRounds: 2 }).mind!.tick(1);
		assert.deepEqual(reasoning, [true, false, true]);
	});

	it('spends no repair on reasoning cut short', async () => {
		const replies:ChatResponse[] = [
			{ content: undefined, reasoning: 'The bridge is closed', toolCalls: [], truncated: true },
			{ content: 'go_to(', toolCalls: [] },
			{ content: 'go_to(EastGate)', toolCalls: [] },
		];
		const arc = await agentOf(new FakeProvider(() => replies.shift()!), { repairRetries: 1 }).mind!.tick(1);
		assert.equal(arc?.[0].args.target, 'EastGate', 'its one repair is still there for the bad reply');
	});

	it('watch, unwatch, focus, and unfocus edit the extras and leave pins alone', async () => {
		const agent = agentOf(new FakeProvider(() => ({ content: 'wait()', toolCalls: [] })), {
			pinnedWatches: { hurt: 'isHurt(me)' },
			pinnedSightFocus: ['isHurt(it)'],
		});
		const run = (verb:string, args:{ [key:string]:string }) => agent.perform({ verb, args });
		assert.equal((await run('watch', { name: 'near', expr: 'isNear(me, Player)' })).status === 'ok', true);
		assert.equal((await run('watch', { name: 'near', expr: 'isNear(me, Player, 4)' })).status === 'ok', true);
		assert.deepEqual(agent.persona.watches, { near: 'isNear(me, Player, 4)' });
		assert.match(showNamingText((await run('watch', { name: 'hurt', expr: 'false' })).reason ?? ''), /required watch/);
		assert.equal((await run('unwatch', { name: 'near' })).status === 'ok', true);
		assert.equal((await run('unwatch', { name: 'near' })).status === 'ok', false);
		assert.equal((await run('focus', { expr: 'isNear(it, Player)' })).status === 'ok', true);
		assert.deepEqual(agent.persona.effectiveSightFocus(), ['isHurt(it)', 'isNear(it, Player)']);
		assert.equal((await run('unfocus', { expr: 'isHurt(it)' })).status === 'ok', false);
		assert.equal((await run('unfocus', { expr: 'isNear(it, Player)' })).status === 'ok', true);
		agent.persona.watchesWritable = false;
		assert.match(showNamingText((await run('watch', { name: 'x', expr: 'true' })).reason ?? ''), /not available/);
	});

	it('names characters by the host policy, numbers duplicates, and reads events through those names', () => {
		const provider = new FakeProvider(() => ({ content: 'wait()', toolCalls: [] }));
		const agent = agentOf(provider, {
			seenAs: (target) => target.tags?.includes('enemy') ? 'EnemyKnight' : target.id,
		});
		assert.equal(agent.mind!.seen({ id: 'Helms', tags: ['enemy'] }), 'EnemyKnight');
		assert.equal(agent.mind!.seen({ id: 'Stone', tags: ['enemy'] }), 'EnemyKnight2');
		assert.equal(agent.mind!.seen({ id: 'Helms', tags: ['enemy'] }), 'EnemyKnight');
		assert.equal(agent.mind!.seen({ id: 'Brune', tags: [] }), 'Brune');
		assert.equal(agent.persona.names.resolve('EnemyKnight2'), 'Stone');
		assert.equal(agent.persona.names.resolve('Tree'), 'Tree');
		agent.mind!.pushEvent({ kind: 'hit', text: (name) => `${name('Brune')} cleaved ${name('Helms')}`, tags: ['hit'] });
		assert.equal(agent.mind!.events()[0]?.text, 'Brune cleaved EnemyKnight');
		assert.deepEqual(agent.mind!.events()[0]?.tags, ['hit', 'Brune', 'EnemyKnight']);
		const json = agent.toJSON();
		assert.deepEqual(json.mind!.events?.[0]?.who, ['Brune', 'Helms']);
		const restored = restore(agent, json, {
			provider,
			...stockVerbs(),
			body: () => ({ paragraph: paragraph() }),
		});
		assert.equal(restored.persona.names.resolve('EnemyKnight2'), 'Stone');
		assert.equal(restored.mind!.nameOf('Helms'), 'EnemyKnight');
		assert.equal(restored.mind!.events()[0]?.text, 'Brune cleaved EnemyKnight');
	});

	it('remembers its own words by id once, keeps a word that is only an id a word, and a save keeps both', async () => {
		const provider = new FakeProvider(() => ({ content: 'wait()', toolCalls: [] }));
		const pool = new MemoryPool();
		const agent = agentOf(provider, { seenAs: (target) => (target.id === 'Helms' ? 'OldKnight' : target.id), pool });
		agent.mind!.seen({ id: 'Helms', tags: ['character'] });
		agent.mind!.seen({ id: 'Rook', tags: ['character'] });
		const kept = await agent.mind!.memory.remember('OldKnight guards the Helms gate');
		assert.deepEqual(kept.segments(), [{ text: 'Helms', id: 'Helms' }, { text: ' guards the Helms gate' }]);
		const shown = async (memory:{ recall(args:unknown):Promise<string[]> }):Promise<string[]> => memory.recall({ query: 'gate' });
		assert.deepEqual(await shown(agent.mind!.memory), ['moments ago: OldKnight guards the Helms gate']);
		// recall asks no model: no chat for it.
		const answer = await mindTools<Body>().recall.handler({ paragraph: '' }, { query: 'gate' }, agent.mind!, undefined as never);
		assert.equal(answer, '- moments ago: OldKnight guards the Helms gate', 'the tool answers in rows: no id, tag or category');
		agent.mind!.pruneNames();
		assert.equal(agent.persona.names.peek('Helms'), 'OldKnight', 'a memory names it');
		const restored = restore(agent, agent.toJSON(), { provider, ...stockVerbs(), body: () => ({ paragraph: paragraph() }), pool: MemoryPool.fromJSON(pool.toJSON()) });
		assert.deepEqual(restored.persona.memory.all().find((r) => r.id === kept.id)?.text, kept.text);
		assert.deepEqual(await shown(restored.mind!.memory), ['moments ago: OldKnight guards the Helms gate']);
	});
});

describe('arcFormat schema', () => {
	const steps = JSON.stringify({ steps: [{ verb: 'go_to', target: 'EastGate' }] });
	const recall = (query:string):string => JSON.stringify({ tool: 'recall', query });

	/** A guard whose model says `replies` in turn (the last one again after that); `seen` takes every request. */
	function schemaGuard(replies:string[], seen:ChatRequest[], extra:Partial<SoloOptions<Body>> = {}):Character<Body> {
		let n = 0;
		return soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			goals: [{ text: 'Go to EastGate' }],
			provider: new FakeProvider((req) => {
				seen.push(req);
				return { content: replies[Math.min(n++, replies.length - 1)], toolCalls: [] };
			}),
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			minThoughtInterval: 0,
			strategicInterval: 0,
			repairRetries: 0,
			arcFormat: ArcFormat.ArcJSON,
			areLookupsKept: () => false,
			...extra,
		});
	}

	it('asks for the reply schema, and offers tools as replies, never as native tools', async () => {
		const seen:ChatRequest[] = [];
		const arc = await schemaGuard([steps], seen).mind!.tick(1);
		assert.equal(arc?.[0].args.target, 'EastGate');
		assert.equal(seen[0].responseFormat?.name, 'reply');
		assert.equal(seen[0].tools, undefined);
		assert.equal(seen[0].toolChoice, undefined);
		const system = chatContentText(seen[0].messages[0].content);
		assert.match(system, /Tools you can call now:\n- \{"tool":"recall","query":"…"\} — [^\n]+\n- \{"tool":"observe","expr":"…"\} — [^\n]+\nCall one by replying \{"tool":"recall","query":"…"\}\./, 'each as the reply that calls it, with what it is for');
		assert.doesNotMatch(system, /Example: your goal is to get Bread/, 'no worked lookup of world knowledge where the world has none');
		const schema = seen[0].responseFormat!.schema as { anyOf:{ properties:{ tool?:{ const:string } } }[] };
		assert.deepEqual(schema.anyOf.slice(0, -1).map((branch) => branch.properties.tool?.const), ['recall', 'observe']);
	});

	it('looks a tool up from its reply, then answers with the steps', async () => {
		const seen:ChatRequest[] = [];
		const guard = schemaGuard([recall('gate'), steps], seen);
		await guard.mind!.memory.remember('EastGate is the door in the east wall', ['gate', 'EastGate'], 0);
		const arc = await guard.mind!.tick(1);
		assert.equal(arc?.[0].verb, 'go_to');
		assert.equal(seen.length, 2);
		assert.equal(seen.every((req) => req.responseFormat?.name === 'reply' && req.tools === undefined), true, 'every request carries the schema, or it would go to the responses API without one');
		const [call, answer] = seen[1].messages.slice(-2);
		assert.equal(call.role, 'assistant');
		assert.equal(chatContentText(call.content), recall('gate'));
		assert.equal(answer.role, 'user');
		assert.match(chatContentText(answer.content), /^recall: Nothing more on "gate" than what you see and hear above\..*\nLook up something else, or reply with the steps\. Name things and places/s, 'the fact it remembers is on screen already');
	});

	it('tells the model when a lookup was its last', async () => {
		const seen:ChatRequest[] = [];
		await schemaGuard([recall('gate'), steps], seen, { toolRounds: 1 }).mind!.tick(1);
		assert.match(chatContentText(seen[1].messages.at(-1)?.content), /That was your last lookup; reply with the steps now\./);
	});

	it('repairs a tool this mind lacks, and one called past the cap', async () => {
		const lacking = schemaGuard([JSON.stringify({ tool: 'observe', expr: 'isNear(me, EastGate)' }), steps], [], { hideObserve: true });
		await assert.rejects(lacking.mind!.tick(1), /observe is not a tool you have/);
		const over = schemaGuard([recall('gate'), recall('door'), steps], [], { toolRounds: 1 });
		await assert.rejects(over.mind!.tick(1), /no lookups left/);
		const seen:ChatRequest[] = [];
		const repaired = schemaGuard([JSON.stringify({ tool: 'observe', expr: 'x' }), steps], seen, { hideObserve: true, repairRetries: 1 });
		assert.equal((await repaired.mind!.tick(1))?.[0].verb, 'go_to');
		assert.match(chatContentText(seen[1].messages.at(-1)?.content), /observe is not a tool you have/);
		assert.equal(seen[1].enableReasoning, false, 'a repair does not reason again');
	});

	it('lets a repair reason as many tokens as `repairReasoningBudget`, and not at all at 0 or less', async () => {
		const repairOf = async (repairReasoningBudget:number):Promise<ChatRequest[]> => {
			const seen:ChatRequest[] = [];
			await schemaGuard([JSON.stringify({ tool: 'observe', expr: 'x' }), steps], seen, { hideObserve: true, repairRetries: 1, repairReasoningBudget }).mind!.tick(1);
			return seen;
		};
		const [first, repair] = await repairOf(100);
		assert.equal(first.reasoningBudget, undefined, 'only a repair');
		assert.deepEqual([repair.reasoningBudget, repair.enableReasoning], [100, first.enableReasoning]);
		const [, off] = await repairOf(-1);
		assert.deepEqual([off.reasoningBudget, off.enableReasoning], [undefined, false]);
	});

	it('reads a verb the schema allows but this kit does not as a repair', async () => {
		const seen:ChatRequest[] = [];
		const guard = schemaGuard([JSON.stringify({ steps: [{ verb: 'use', item: 'Lever' }] })], seen, { kit: { verbs: ['go_to', 'wait'] } });
		await assert.rejects(guard.mind!.tick(1), /unknown verb 'use'/);
		assert.match(JSON.stringify(seen[0].responseFormat?.schema), /"const":"use"/, 'the schema holds the whole catalog, not the kit');
	});

	it('lets a reply call only the tools its mind is offered', async () => {
		const seen:ChatRequest[] = [];
		await schemaGuard([steps], seen, { kit: { verbs: ['go_to', 'wait'] } }).mind!.tick(1);
		await schemaGuard([steps], seen, { toolRounds: 0 }).mind!.tick(1);
		await schemaGuard([steps], seen, { hideObserve: true }).mind!.tick(1);
		const tools = seen.map((req) => [...JSON.stringify(req.responseFormat).matchAll(/"tool":\{"const":"(\w+)"/g)].map((hit) => hit[1]));
		assert.deepEqual(tools, [['recall', 'observe'], [], ['recall']]);
	});
});

describe('a verb that never ends', () => {
	const replies = {
		text: 'follow(EastGate) ; say("A") ; say("B")',
		json: '{"steps":[{"verb":"follow","target":"EastGate","then":"always"},{"verb":"say","text":"A","then":"always"},{"verb":"say","text":"B"}]}',
	};
	for (const format of [ArcFormat.Unconstrained, ArcFormat.ArcText, ArcFormat.ArcJSON]) {
		it(`sends back steps after it in ${format}, as every format is checked alike`, async () => {
			const seen:ChatRequest[] = [];
			const provider = new FakeProvider((req) => {
				seen.push(req);
				return seen.length === 1 ? { content: ARC_FORMATS[format].isText ? replies.text : replies.json, toolCalls: [] } : goToNamedInteractable()(req);
			});
			const agent = soloCharacter<Body>({
				id: 'Guard',
				identity: { role: 'guard' },
				goals: [{ text: 'Go to EastGate' }],
				provider,
				...stockVerbs(),
				...perception(),
				body: () => ({ paragraph: paragraph() }),
				arcFormat: format,
				takesGrammar: true,
				model: 'fake',
				repairRetries: 1,
				repairPerStep: true,
			});
			await agent.mind!.tick(1);
			assert.equal(seen.length, 2, 'the first reply goes back');
			assert.match(chatContentText(seen[1].messages.at(-1)?.content), /follow never ends/);
		});
	}

	for (const [format, written] of [[ArcFormat.Unconstrained, 'text'], [ArcFormat.ArcJSON, 'json']] as const) {
		it(`is not started while its reply streams in ${format}, so a rest after it is written again whole, not left behind it`, async () => {
			const ran:string[] = [];
			const seen:ChatRequest[] = [];
			const pieces = {
				text: ['follow(EastGate) ; ', 'say("A")'],
				json: ['{"steps":[{"verb":"follow","target":"EastGate","then":"always"},', '{"verb":"say","text":"A"}]}'],
			}[written];
			const fixed = { text: 'say("A") ; follow(EastGate)', json: '{"steps":[{"verb":"say","text":"A","then":"always"},{"verb":"follow","target":"EastGate"}]}' }[written];
			const agent = soloCharacter<Body>({
				id: 'Guard',
				identity: { role: 'guard' },
				provider: new FakeProvider((req) => {
					seen.push(req);
					const content = seen.length === 1 ? pieces.join('') : fixed;
					(seen.length === 1 ? pieces : [fixed]).forEach((piece) => req.onDelta?.({ content: piece }));
					return { content, toolCalls: [] };
				}),
				...stockVerbs(),
				...perception(),
				body: () => ({ paragraph: paragraph() }),
				execute: async (step) => {
					ran.push(step.verb);
					return { status: 'ok', verb: step.verb };
				},
				model: 'fake',
				minThoughtInterval: 0,
				toolRounds: 0,
				repairRetries: 1,
				repairPerStep: true,
				arcFormat: format,
			});
			const arc = await agent.mind!.tick(1);
			const repair = chatContentText(seen[1].messages.at(-1)?.content);
			assert.match(repair, /follow never ends/);
			assert.doesNotMatch(repair, /already run/, 'nothing ran, so the whole reply is written again');
			assert.deepEqual(arc?.map((step) => step.verb), ['say', 'follow'], 'the repair is the program, not a tail after follow');
			assert.deepEqual(ran, ['say', 'follow']);
		});
	}

	it('keeps none of a reply sent back as a repeat, so the one written instead is not joined after its follow', async () => {
		const seen:string[] = [];
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			provider: new FakeProvider((req) => {
				seen.push(chatContentText(req.messages.at(-1)?.content));
				return { content: seen.at(-1)?.includes('Same output again') ? 'say("A") ; follow(EastGate)' : 'follow(EastGate)', toolCalls: [] };
			}),
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			model: 'fake',
			minThoughtInterval: 0,
			toolRounds: 0,
			repairRetries: 1,
			repairPerStep: true,
			arcFormat: ArcFormat.Unconstrained,
		});
		agent.mind!.settings.thinkUnchanged = true;
		await agent.mind!.tick(1);
		const arc = await agent.mind!.tick(2);
		assert.ok(seen.some((text) => text.includes('Same output again')));
		assert.deepEqual(arc?.map((step) => step.verb), ['say', 'follow']);
	});

	it('takes the same reply as last time that is what remains of the program under way as changing nothing, never as a repeat', async () => {
		const seen:string[] = [];
		const follows:unknown[] = [];
		const agent = soloCharacter<Body>({
			id: 'Guard',
			identity: { role: 'guard' },
			provider: new FakeProvider((req) => {
				seen.push(chatContentText(req.messages.at(-1)?.content));
				return { content: 'follow(EastGate)', toolCalls: [] };
			}),
			...stockVerbs(),
			...perception(),
			body: () => ({ paragraph: paragraph() }),
			execute: (step) => {
				if (step.verb !== 'follow') {
					return Promise.resolve({ status: 'ok', verb: step.verb });
				}
				follows.push(step.args.target);
				return new Promise<ArcResult>(() => {});
			},
			model: 'fake',
			minThoughtInterval: 0,
			toolRounds: 0,
			repairRetries: 1,
			arcFormat: ArcFormat.Unconstrained,
		});
		agent.mind!.settings.thinkUnchanged = true;
		void agent.mind!.tick(1);
		await waitUntil(() => agent.verb === 'follow');
		await agent.mind!.tick(2);
		assert.equal(seen.some((text) => text.includes('Same output again')), false);
		assert.deepEqual([follows, agent.verb], [['EastGate'], 'follow'], 'the follow under way goes on, never begun again');
	});
});

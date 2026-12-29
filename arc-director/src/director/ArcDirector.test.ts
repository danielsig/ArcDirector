import { showNamingText } from '../character/text-with-ids.js';
import { PriorityMindQueue } from '../think/queue.js';
import { FAILED_ARC_SCORE, ThoughtReason } from '../think/scheduler.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { STOCK_MOVE_VERBS, STOCK_VERBS } from '../arc/stock-verbs.js';
import { goToNamedInteractable } from '../inference/fake.js';
import { buildCatalog, dummyEntity } from '../expr/natives.js';
import { evaluate } from '../expr/eval.js';
import { choicePrompt, choiceState, namesIn, targetNotes, withTargets } from '../character/choice.js';
import { parseArcText } from '../arc/arc-parse.js';
import { VerbRegistry, STOCK_VERB_DEFS } from '../arc/stock-verbs.js';
import { SampleCache, type NativeFn } from '../expr/expr-types.js';
import { stringifyVal } from '../expr/stringify.js';
import * as lib from '../index.js';
import { FOLLOW_UP_SUMMARY_ASK, beforeNowLine } from '../mind/prompt.js';
// @ts-expect-error The catalog's inputs are internal: a host gives withWorld, addFunctions and withStringifiers.
import type { CatalogInputs as Internal } from '../index.js';
import type { ChatRequest, ChatResponse } from '../inference/provider.js';
import { Bearing } from '../perception/perception-types.js';
import { formatSight } from '../perception/sight.js';
import { formatInventory } from '../perception/carrying.js';
import { parseArc } from '../arc/wire.js';
import { ArcDirector, type DirectorJSON } from './ArcDirector.js';
import { Meet } from '../character/arc-runner.js';
import { ModelRole } from './ModelRole.js';
import './shortcuts.js';
import { TalkFeature } from '../mind/TalkFeature.js';
import { SenseReading } from '../mind/SenseReading.js';
import { KnowledgeFeature } from '../mind/KnowledgeFeature.js';
import { Ticker } from './Ticker.js';
import { BrowserProvider, Skaldic, SKALDIC_BROWSER_MODELS } from '../inference/browser.js';
import { ModelDownload } from '../inference/download.js';
import type { CharacterSpec, Routine, RunnerCall } from './director-types.js';
import type { NameTarget } from '../character/NameBook.js';
import type { SystemOne } from '../inference/system-one.js';
import { ModelProvider, type ModelSpec } from './ModelProvider.js';
import type { RegionSpec } from './RegionsFeature.js';
import { OPEN_WORLD } from '../testing/open-world.js';
import { Axes } from '../world/axes.js';
import { ArcFormat, type ThoughtEvent } from '../mind/mind-types.js';
import type { Arc, ArcResult } from '../arc/arc-types.js';
import { formatStep } from '../arc/arc-format.js';
import { Character } from '../character/Character.js';
import { nextTurn, sleep } from '../turn.js';
import { internalsOf } from '../internals.js';
import { Feeling, FEELINGS } from '../character/feeling.js';
import { range } from '../utils/collections.js';

type Body = { paragraph:string; id:string };

async function waitFor(fn:()=>boolean, ms = 400):Promise<void> {
	const t0 = Date.now();
	while (!fn()) {
		if (Date.now() - t0 > ms) {
			throw new Error('timeout');
		}
		await sleep(10);
	}
}

/**
 * A director with `intervals`, Player (no law) and Guard (a law that goes to Tom once Tom is `near`), recording the game
 * time of each tick the laws' watches (`watch`) and the minds' watches (`think`) were asked at, each `dt` the thought
 * queue counted, and Guard's verbs.
 */
async function timedDirector(intervals:{ watch?:number; think?:number }):Promise<{
	director:ArcDirector<Body>;
	tick:(now:number)=>void;
	at:{ watch:string[]; think:string[] };
	dts:number[];
	calls:string[];
	player:ReturnType<ArcDirector<Body>['character']> & object;
	near:(on:boolean)=>void;
}> {
	let clock = 0;
	let near = false;
	const at = { watch: [] as string[], think: [] as string[] };
	const dts:number[] = [];
	const calls:string[] = [];
	const note = (list:string[]):void => {
		if (list.at(-1) !== clock.toFixed(2)) {
			list.push(clock.toFixed(2));
		}
	};
	const queue = new PriorityMindQueue({ processInterval: 0 });
	const queueTick = queue.tick.bind(queue);
	queue.tick = (dt, catalogs) => {
		dts.push(dt);
		if (catalogs) {
			note(at.think);
		}
		return queueTick(dt, catalogs);
	};
	const director = await new ArcDirector<Body>()
		.addFake()
		.withVerbs((v) => v.addStock())
		.withDefaultKit({ verbs: [...STOCK_VERBS] })
		.onVerb((call) => {
			calls.push(`${call.verb} ${String(call.args.target ?? '')}`);
			return { status: 'ok', verb: call.verb };
		})
		.withWorld({
			find: (id) => ({ paragraph: scene(), id }),
			getThings: () => (near ? ['Tom'] : []),
			getTags: () => ['character'],
			// The Guard's values are asked each time its watches look: not connect's own look before the first tick.
			getFields: (body, viewer) => {
				if (body === viewer && body.id === 'Guard' && clock > 0) {
					note(at.watch);
				}
				return undefined;
			},
		})
		.withQueue(queue)
		.withMind({ rethinkInterval: 100 })
		.withIntervals(intervals)
		.addCharacter('Player')
		.addCharacter('Guard', { laws: [{ name: 'greet', watch: 'some(others)', arc: 'go_to(Tom)' }] })
		.connect();
	// Ticked by game time, as a host with a clock of its own ticks it.
	const tick = (now:number):void => {
		clock = now;
		director.tick(now - director.time);
	};
	return { director, tick, at, dts, calls, player: director.character('Player')!, near: (on) => { near = on; } };
}

function scene():string {
	return 'A damp stone hall. EastGate stands in the east wall.';
}

const KIT = { verbs: STOCK_VERBS };


const WAIT_REPLY = {
	content: JSON.stringify({ steps: [{ verb: 'wait' }] }),
	toolCalls: [] as [],
};

/** Three minds on one model of two slots, holding new thoughts `batchWait` wall-clock seconds; each reply waits for its gate. */
async function gatedTrio(batchWait:number):Promise<{
	director:ArcDirector<Body>;
	chats:string[];
	gates:Array<()=>void>;
}> {
	const gates:Array<()=>void> = [];
	const chats:string[] = [];
	const director = await new ArcDirector<Body>()
		.withPriorityMindQueue({ processInterval: 0 })
		.withMind({ rethinkInterval: 100 })
		.withIntervals({ watch: 0, think: 0 })
		.addFake({ chat: (req) => new Promise((resolve) => {
			chats.push(req.thread ?? '?');
			gates.push(() => resolve(WAIT_REPLY));
		}), models: { fake: { maxParallel: 2, batchWait } } })
		.withVerbs((v) => v.addStock())
		.withDefaultKit(KIT)
		.onVerb(() => ({ status: 'ok', verb: 'wait' }))
		.withSenses((s) => s.add('scene', (body) => body?.paragraph))
		.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
		.addCharacter('Able', {
			mind: { rethinkingThreshold: 0 },
			kit: KIT,
			identity: { role: 'Goes.' },
			goals: [{ text: 'Wait', priority: 1 }],
		})
		.addCharacter('Baker', {
			mind: { rethinkingThreshold: 0 },
			kit: KIT,
			identity: { role: 'Goes.' },
			goals: [{ text: 'Wait', priority: 1 }],
		})
		.addCharacter('Charlie', {
			mind: { rethinkingThreshold: 0 },
			kit: KIT,
			identity: { role: 'Goes.' },
			goals: [{ text: 'Wait', priority: 1 }],
		})
		.connect();
	const queue = director.queue!;
	queue.enqueueMajor('Able');
	queue.enqueueMajor('Baker');
	queue.enqueueMajor('Charlie');
	return { director, chats, gates };
}

function directorOf(calls?:RunnerCall<Body, Character<Body>>[]):ArcDirector<Body> {
	return new ArcDirector<Body>()
		.withPriorityMindQueue({ processInterval: 0 })
		.withMind({ rethinkInterval: 0.01 })
		.withIntervals({ watch: 0, think: 0 })
		.addFake({ chat: goToNamedInteractable() })
		.withVerbs((v) => v.addStock())
		.withDefaultKit(KIT)
		.onVerb((call) => {
			calls?.push(call);
			return { status: 'ok', verb: call.verb, reason: String(call.args.target ?? '') };
		})
		.withSenses((s) => s.add('scene', (body) => body?.paragraph))
		.withWorld({ find: (id) => ({ paragraph: scene(), id }) });
}

describe('ArcDirector', () => {
	it('ends a reply wait when the other character runs a non-movement verb', async () => {
		const director = await directorOf()
			.addFeature(new TalkFeature<Body>({ inRange: () => true, others: () => ['Forager', 'BridgeKeeper'] }))
			.addCharacter('Forager', { mind: { rethinkingThreshold: 0 }, identity: { role: 'forager' } })
			.addCharacter('BridgeKeeper', { mind: { rethinkingThreshold: 0 }, identity: { role: 'keeper' } })
			.connect();
		const keeper = director.character('BridgeKeeper')!;
		const forager = director.character('Forager')!;
		let released = false;
		const running = keeper.enact(parseArcText('give(item=FireMushroom, to=Forager)', new VerbRegistry().addAll(STOCK_VERB_DEFS))).then(() => {
			released = true;
		});
		await Promise.resolve();
		assert.equal(released, false);
		await forager.perform({ verb: 'go_to', args: { target: 'BridgeKeeper' } });
		director.tick(1);
		assert.equal(released, false);
		await forager.perform({ verb: 'examine', args: { target: 'BridgeKeeper' } });
		director.tick(0.2);
		await running;
		assert.equal(released, true);
		director.dispose();
	});

	it('keeps one Arc format, defaulting to Arc text held to a grammar, Arc JSON where the server takes none, and moves live minds when it changes', async () => {
		const build = (format?:ArcFormat, takesGrammar = false):Promise<ArcDirector<Body>> => directorOf()
			.addFake({ chat: goToNamedInteractable(), takesGrammar })
			.addCharacter('Guard', { mind: {}, identity: { role: 'guard' } })
			.if(format, (d) => d.withMind({ arcFormat: format }))
			.connect();
		const plain = await build();
		assert.deepEqual(plain.minds().map((mind) => mind.arcFormat), [ArcFormat.ArcJSON]);
		plain.dispose();
		const held = await build(undefined, true);
		assert.deepEqual(held.minds().map((mind) => mind.arcFormat), [ArcFormat.ArcText]);
		held.dispose();
		const director = await build(ArcFormat.ArcJSON, true);
		assert.deepEqual(director.minds().map((mind) => mind.arcFormat), [ArcFormat.ArcJSON]);
		director.withMind({ arcFormat: ArcFormat.Unconstrained });
		assert.deepEqual(director.minds().map((mind) => mind.arcFormat), [ArcFormat.Unconstrained]);
		director.dispose();
	});

	it('runs Skaldic Laya as a System One on its own engine, beside the chat model', async () => {
		BrowserProvider.shared = new BrowserProvider({ wasm: 'wllama.wasm' });
		const downloads:string[] = [];
		// Nothing is fetched: each engine only says what it was asked to load.
		for (const [engine, name] of [[BrowserProvider.shared, 'chat'], [BrowserProvider.decisions, 'decisions']] as const) {
			engine.download = (model = '') => {
				downloads.push(`${name} ${model}`);
				return new ModelDownload(async () => undefined);
			};
		}
		const director = new ArcDirector<Body>().addWllama({ models: { main: Skaldic.Gemma4E4B, local: Skaldic.Laya } });
		// Each downloads once it is set up as it will run.
		const local = await director.getWllama()!.resolve('local');
		assert.notEqual(BrowserProvider.decisions, BrowserProvider.shared);
		assert.deepEqual(downloads, [`chat ${SKALDIC_BROWSER_MODELS[Skaldic.Gemma4E4B]}`, `decisions ${SKALDIC_BROWSER_MODELS[Skaldic.Laya]}`]);
		assert.equal(local.decision, true, 'a decision model, without being told');
		director.dispose();
	});

	it('gives a model trained on its prompts (Skaldic) the compact prompt and JSON Arcs, whatever the host asks', async () => {
		const director = await directorOf()
			.addFake({ takesGrammar: true, models: { main: { id: 'skaldic-gemma-4-e4b-v9', prompt: 'full' } } })
			.withMind({ arcFormat: ArcFormat.Unconstrained })
			.addCharacter('Guard', { mind: {}, identity: { role: 'guard' } })
			.connect();
		const [mind] = director.minds();
		assert.equal(mind.thinksWith.promptStyle, 'compact');
		assert.equal(mind.arcFormat, ArcFormat.ArcJSON);
		director.withMind({ arcFormat: ArcFormat.ArcText });
		assert.equal(mind.arcFormat, ArcFormat.ArcJSON, 'Arc text, on a server that takes a grammar too');
		director.dispose();
	});

	it('sends each mind a reply schema of only the tools it is offered, the host tools among them', async () => {
		const sent:{ who:string; format:string }[] = [];
		const director = await new ArcDirector<Body>()
			.withPriorityMindQueue({ processInterval: 0 })
			.withIntervals({ think: Infinity })
			.addFake({ chat: (req) => {
				sent.push({ who: req.thread ?? '', format: JSON.stringify(req.responseFormat) });
				return { content: JSON.stringify({ steps: [{ verb: 'wait' }] }), toolCalls: [] };
			}, models: { fake: { maxParallel: 2 } } })
			.withMind({ rethinkInterval: 100, arcFormat: ArcFormat.ArcJSON })
			.withVerbs((v) => v.addStock())
			.withTools((t) => t.add('sniff', { description: 'Smell the air.', parameters: { type: 'object', properties: { what: { type: 'string' } } }, handler: () => 'smoke' }))
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.withSenses((s) => s.add('scene', (body) => body?.paragraph))
			.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
			.addCharacter('Able', { mind: { rethinkingThreshold: 0 }, kit: { verbs: ['wait', 'go_to'] }, identity: { role: 'Waits.' } })
			.addCharacter('Baker', { mind: { rethinkingThreshold: 0 }, kit: { verbs: [...STOCK_VERBS], tools: ['recall'] }, identity: { role: 'Bakes.' } })
			.connect();
		director.queue!.enqueueMajor('Able');
		director.queue!.enqueueMajor('Baker');
		director.tick(1);
		await waitFor(() => sent.length >= 2);
		const tools = (who:string):(string | undefined)[] => {
			const format = JSON.parse(sent.find((one) => one.who === who)!.format) as { name:string; schema:{ anyOf:{ properties:{ tool?:{ const:string } } }[] } };
			assert.equal(format.name, 'reply');
			return format.schema.anyOf.slice(0, -1).map((branch) => branch.properties.tool?.const);
		};
		assert.deepEqual(tools('Able'), ['recall', 'observe', 'sniff']);
		assert.deepEqual(tools('Baker'), ['recall']);
		assert.ok(sent[0].format.length < 22_000);
		director.dispose();
	});

	it('tells onThought how a thought goes: its start, its tool, its replies, and the arc it ends on', async () => {
		const events:ThoughtEvent[] = [];
		let asked = 0;
		const director = await new ArcDirector<Body>()
			.withPriorityMindQueue({ processInterval: 0 })
			.withIntervals({ think: Infinity })
			.addFake({ chat: () => ({ content: asked++ === 0 ? JSON.stringify({ tool: 'sniff', what: 'air' }) : JSON.stringify({ steps: [{ verb: 'wait' }] }), toolCalls: [] }), models: { fake: { maxParallel: 2 } } })
			.withMind({ rethinkInterval: 100, arcFormat: ArcFormat.ArcJSON })
			.withVerbs((v) => v.addStock())
			.withTools((t) => t.add('sniff', { description: 'Smell the air.', parameters: { type: 'object', properties: { what: { type: 'string' } } }, handler: () => 'smoke' }))
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.onThought((event) => events.push(event))
			.withSenses((s) => s.add('scene', (body) => body?.paragraph))
			.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
			.addCharacter('Able', { mind: { rethinkingThreshold: 0 }, kit: { verbs: ['wait'], tools: ['sniff'] }, identity: { role: 'Waits.' } })
			.connect();
		director.queue!.enqueueMajor('Able');
		director.tick(1);
		await waitFor(() => events.some((event) => event.kind === 'end'));
		assert.deepEqual(events.map((event) => event.kind), ['start', 'reply', 'tool', 'reply', 'end']);
		assert.deepEqual(events[1], { kind: 'reply', who: 'Able', reasoning: '', arc: '' });
		assert.deepEqual(events[2], { kind: 'tool', who: 'Able', tool: 'sniff', args: '{"what":"air"}' });
		assert.deepEqual(events[3], { kind: 'reply', who: 'Able', reasoning: '', arc: 'wait()' });
		assert.equal((events[4] as { arc?:Arc }).arc?.[0]?.verb, 'wait');
		director.dispose();
	});

	it('keeps a thought\'s lookups as a line of facts, as withLookupFacts decides, and every turn once a tool whose answers are kept whole answered', async () => {
		const play = async (opts:{ rounds?:number; summary?:(n:number)=>string; decide?:(round:lib.LookupRound<Body>)=>boolean; isKeptWhole?:boolean } = {}):Promise<ChatRequest[]> => {
			const asked:ChatRequest[] = [];
			let summed = 0;
			let looked = 0;
			let ended = false;
			const director = new ArcDirector<Body>()
				.withPriorityMindQueue({ processInterval: 0 })
				.withIntervals({ think: Infinity })
				.onThought((event) => {
					ended ||= event.kind === 'end';
				})
				.addFake({ chat: (req) => {
					asked.push(req);
					if (req.responseFormat?.name === 'lookup_facts') {
						summed += 1;
						return { content: opts.summary ? opts.summary(summed) : JSON.stringify({ text: `Fact ${summed}.` }), toolCalls: [] };
					}
					if (req.tools && looked < 3) {
						looked += 1;
						return { content: undefined, toolCalls: [{ id: `c${looked}`, name: 'sniff', arguments: JSON.stringify({ what: `air ${looked}` }) }] };
					}
					return { content: 'wait(5)', toolCalls: [] };
				}, models: { fake: { maxParallel: 1 } } })
				.withMind({ rethinkInterval: 100, arcFormat: ArcFormat.Unconstrained, toolRounds: opts.rounds ?? 1 })
				.withVerbs((v) => v.addStock())
				.withTools((t) => t.add('sniff', { description: 'Smell the air.', parameters: { type: 'object', properties: { what: { type: 'string' } } }, isKeptWhole: opts.isKeptWhole, handler: () => 'smoke' }))
				.onVerb((call) => ({ status: 'ok', verb: call.verb }))
				.withSenses((s) => s.add('scene', (body) => body?.paragraph))
				.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
				.addCharacter('Able', { mind: { rethinkingThreshold: 0 }, kit: { verbs: ['wait'], tools: ['sniff'] }, identity: { role: 'Waits.' } });
			if (opts.decide) {
				director.withLookupFacts(opts.decide);
			}
			await director.connect();
			director.queue!.enqueueMajor('Able');
			director.tick(1);
			await waitFor(() => ended);
			director.dispose();
			return asked;
		};
		const roles = (req:ChatRequest):string[] => req.messages.map((message) => message.role);
		const kept = await play();
		assert.equal(kept.length, 3, 'the thought, the ask, and the thought going on');
		assert.deepEqual(roles(kept[1]), ['system', 'user', 'assistant', 'tool', 'user'], 'the ask holds the conversation as it stands');
		assert.ok(String(kept[1].messages.at(-1)?.content).endsWith('\n\nBefore you act, one thing only: Sum up in one or two short sentences what your lookups found that matters for what you do now. Reply with only that, as {"text": "…"}.'), 'the ask ends the last message');
		assert.deepEqual(kept[1].responseFormat?.schema, { type: 'object', additionalProperties: false, required: ['text'], properties: { text: { type: 'string' } } });
		assert.equal(kept[1].tools, undefined);
		assert.equal(kept[1].enableReasoning, false);
		assert.deepEqual(roles(kept[2]), ['system', 'user'], 'the lookup turns are gone');
		assert.ok(String(kept[2].messages[1].content).endsWith('\n\nYour lookups found: Fact 1.'));
		assert.equal(kept[2].tools, undefined, 'the lookups it made still count: none are left');
		const joined = await play({ rounds: 2 });
		assert.equal(joined.length, 5, 'two rounds, an ask after each');
		assert.deepEqual(roles(joined[3]), ['system', 'user', 'assistant', 'tool', 'user'], 'the second round is asked over the facts of the first');
		assert.ok(String(joined[3].messages[1].content).includes('Your lookups found: Fact 1.'));
		assert.deepEqual(roles(joined[4]), ['system', 'user']);
		assert.ok(String(joined[4].messages[1].content).endsWith('\n\nYour lookups found: Fact 1. Fact 2.'), 'the facts are joined');
		assert.equal(joined[4].tools, undefined, 'the budget counted both rounds');
		for (const summary of [() => 'not json', () => JSON.stringify({ text: '  ' }), () => JSON.stringify({})]) {
			const failed = await play({ summary });
			assert.equal(failed.length, 3);
			assert.deepEqual(roles(failed[2]), ['system', 'user', 'assistant', 'tool', 'user'], 'an ask that fails leaves the turns');
		}
		const off = await play({ decide: () => false });
		assert.equal(off.length, 2, 'no ask');
		assert.deepEqual(roles(off[1]), ['system', 'user', 'assistant', 'tool', 'user']);
		const seen:number[] = [];
		await play({ decide: ({ lookups }) => (seen.push(lookups), true) });
		assert.deepEqual(seen, [1], 'it is told how many lookups were made');
		const whole = await play({ isKeptWhole: true });
		assert.equal(whole.length, 2, 'no ask');
		assert.deepEqual(roles(whole[1]), ['system', 'user', 'assistant', 'tool', 'user'], 'the answer stays word for word');
	});

	it('tells onThought why each thought started: what woke it from the queue, or forced', async () => {
		const events:ThoughtEvent[] = [];
		const director = await new ArcDirector<Body>()
			.withPriorityMindQueue({ processInterval: 0 })
			.withIntervals({ think: Infinity })
			.addFake({ chat: () => ({ content: 'wait()', toolCalls: [] }), models: { fake: { maxParallel: 2 } } })
			.withMind({ rethinkInterval: 100, arcFormat: ArcFormat.Unconstrained })
			.withVerbs((v) => v.addStock())
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.onThought((event) => events.push(event))
			.withSenses((s) => s.add('scene', (body) => body?.paragraph))
			.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
			.addCharacter('Able', { mind: { rethinkingThreshold: 0, skipStart: true }, kit: { verbs: ['wait'] }, identity: { role: 'Waits.' } })
			.connect();
		const whys = ():(string | undefined)[] => events.flatMap((event) => (event.kind === 'start' ? [event.why] : []));
		director.character('Able')!.tell({ kind: 'HeardSpeech', text: 'Baker said "hello"', major: true });
		director.tick(1);
		await waitFor(() => events.some((event) => event.kind === 'end'));
		await director.character('Able')!.mind!.thinkNow({ enact: false });
		assert.deepEqual(whys(), ['heard speech', 'forced']);
		director.dispose();
	});

	it('logs a bug in an onThought listener, and the thought goes on', async () => {
		const logs:string[] = [];
		const director = await new ArcDirector<Body>()
			.withPriorityMindQueue({ processInterval: 0 })
			.withIntervals({ think: Infinity })
			.addFake({ chat: () => ({ content: 'wait()', toolCalls: [] }), models: { fake: { maxParallel: 2 } } })
			.withMind({ rethinkInterval: 100, arcFormat: ArcFormat.Unconstrained })
			.withVerbs((v) => v.addStock())
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.onLog((entry) => logs.push(entry.message))
			.onThought(() => {
				throw new Error('listener broke');
			})
			.withSenses((s) => s.add('scene', (body) => body?.paragraph))
			.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
			.addCharacter('Able', { mind: { rethinkingThreshold: 0 }, kit: { verbs: ['wait'] }, identity: { role: 'Waits.' } })
			.connect();
		director.queue!.enqueueMajor('Able');
		director.tick(1);
		// The arc it chose, logged after the listener has thrown on every event before it.
		await waitFor(() => logs.includes('wait()'));
		assert.ok(logs.some((message) => message.includes('listener broke')));
		director.dispose();
	});

	it('fails the step of a handler that throws, or whose promise does, logs why, and runs on', async () => {
		const logs:string[] = [];
		const director = await new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock().add('trip', { handler: () => {
				throw new Error('a stone');
			} }).add('fall', { handler: () => Promise.reject(new Error('a hole')) }))
			.withDefaultKit({ verbs: ['trip', 'fall', 'say'] })
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.onLog((entry) => logs.push(entry.message))
			.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
			.addCharacter('Able')
			.connect();
		for (const verb of ['trip', 'fall']) {
			const result = await director.character('Able')!.enact(parseArc(verb + '() || say("Ow")', director.verbs));
			assert.deepEqual([result.status, result.verb], ['ok', 'say']);
			assert.deepEqual((await director.character('Able')!.enact(parseArc(verb + '()', director.verbs))).status, 'failed');
		}
		assert.ok(logs.some((message) => message.includes('a stone')) && logs.some((message) => message.includes('a hole')));
		director.dispose();
	});

	it('tells onThought why a reply would not do, and what ended a thought that never got an Arc', async () => {
		const events:ThoughtEvent[] = [];
		const run = async (retries:number, replies:string[]):Promise<ThoughtEvent[]> => {
			events.length = 0;
			const director = await new ArcDirector<Body>()
				.withPriorityMindQueue({ processInterval: 0 })
				.withIntervals({ think: Infinity })
				.addFake({ chat: () => ({ content: replies.shift() ?? 'nope()', toolCalls: [] }), models: { fake: { maxParallel: 2 } } })
				.withMind({ rethinkInterval: 100, arcFormat: ArcFormat.Unconstrained, repairRetries: retries })
				.withVerbs((v) => v.addStock())
				.onVerb((call) => ({ status: 'ok', verb: call.verb }))
				.onThought((event) => events.push(event))
				.withSenses((s) => s.add('scene', (body) => body?.paragraph))
				.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
				.addCharacter('Able', { mind: { rethinkingThreshold: 0 }, kit: { verbs: ['wait'] }, identity: { role: 'Waits.' } })
				.connect();
			director.queue!.enqueueMajor('Able');
			director.tick(1);
			await waitFor(() => events.some((event) => event.kind === 'end'));
			director.dispose();
			return [...events];
		};
		const fixed = await run(1, ['nope()', 'wait()']);
		const retry = fixed.find((event) => event.kind === 'retry') as { reason:string } | undefined;
		assert.match(showNamingText(retry?.reason ?? ''), /nope/);
		assert.equal((fixed.at(-1) as { arc?:Arc }).arc?.[0]?.verb, 'wait');
		const failed = (await run(0, [])).at(-1) as { kind:string; arc?:Arc; error?:string };
		assert.equal(failed.kind, 'end');
		assert.equal(failed.arc, undefined);
		assert.match(failed.error ?? '', /nope/);
	});

	it('fails a wait whose until never came true, so the steps after it do not run', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const director = await new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: [...STOCK_VERBS] })
			.onVerb((call) => {
				calls.push(call);
				return { status: 'ok', verb: call.verb };
			})
			.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
			.addCharacter('Player')
			.connect();
		const player = director.character('Player')!;
		const running = player.enact(parseArc('wait(seconds=2, until=1 > 2) && go_to(EastGate)', player.activeVerbs()));
		for (let t = 1; t <= 4; t++) {
			director.tick(1);
			await sleep(5);
		}
		const result = await running;
		assert.equal(result.status === 'ok', false);
		assert.match(showNamingText(result.reason ?? ''), /until not met after 2s/);
		assert.equal(calls.some((c) => c.verb === 'go_to'), false);
		director.dispose();
	});

	it('runs a parked when once its watch comes true, and a law to its end once its watch goes', async () => {
		let near = false;
		const calls:string[] = [];
		const director = await new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: [...STOCK_VERBS] })
			.onVerb((call) => {
				calls.push(`${call.verb} ${String(call.args.target ?? call.args.text ?? '')}`);
				return { status: 'ok', verb: call.verb };
			})
			.withWorld({ find: (id) => ({ paragraph: scene(), id }), getThings: () => (near ? ['Tom'] : []), getTags: () => ['character'] })
			.withRearm(0)
			.addCharacter('Player', { laws: [{ name: 'greet', watch: 'some(others)', arc: 'go_to(Tom) ; wait(seconds=3) ; go_to(Keep)' }] })
			.connect();
		const player = director.character('Player')!;
		void player.enact(parseArc('go_to(Gate) ; when(some(others)) { say("Hi") }', player.activeVerbs()), undefined, undefined, Meet.Replace);
		const tick = async (n:number):Promise<void> => {
			for (let i = 0; i < n; i++) {
				director.tick(1);
				await sleep(5);
			}
		};
		await tick(2);
		assert.deepEqual(calls, ['go_to Gate'], 'parked on its when');
		near = true;
		await tick(1);
		near = false;
		await tick(6);
		assert.deepEqual(calls.slice(1), ['go_to Tom', 'go_to Keep'], 'the law outranks the when, and runs to its end though its watch went false');
		player.removeLaw('greet');
		near = true;
		await tick(2);
		assert.deepEqual(calls.slice(3), ['say Hi'], 'the parked when, once its watch comes true again');
		director.dispose();
	});

	it('runs a never-ending verb in a law while its trigger holds, then the program that waited for it', async () => {
		let near = true;
		const calls:string[] = [];
		const director = await new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: [...STOCK_VERBS] })
			// The host's follow goes on until something stops it.
			.onVerb((call) => {
				calls.push(`${call.verb} ${String(call.args.target ?? '')}`);
				return call.verb === 'follow' ? call.wait(1000) : { status: 'ok', verb: call.verb };
			})
			.withWorld({ find: (id) => ({ paragraph: scene(), id }), getThings: () => (near ? ['Tom'] : []), getTags: () => ['character'] })
			.addCharacter('Player', { laws: [{ name: 'shadow', watch: 'some(others)', arc: 'follow(Tom)' }] })
			.connect();
		const player = director.character('Player')!;
		const tick = async (n:number):Promise<void> => {
			for (let i = 0; i < n; i++) {
				director.tick(1);
				await sleep(5);
			}
		};
		await tick(2);
		const program = player.enact(parseArc('go_to(Gate)', player.activeVerbs()));
		await tick(10);
		assert.deepEqual(calls, ['follow Tom'], 'its trigger holds: it follows on, and the program waits');
		assert.equal(player.verb, 'follow');
		near = false;
		await tick(2);
		assert.equal((await program).status, 'ok');
		assert.deepEqual(calls, ['follow Tom', 'go_to Gate'], 'its trigger gone, the follow ends, and the program runs');
		director.dispose();
	});

	it('gives a law whose whole arc is an alias the rearm of the alias, unless the law sets its own', async () => {
		const director = await new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock()
				.addAlias('dodge', { arc: 'wait()', watch: 'some(others)', rearm: 0 }))
			.withDefaultKit({ verbs: [...STOCK_VERBS, 'dodge'] })
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
			.addCharacter('Player')
			.connect();
		const player = director.character('Player')!;
		await player.enact(parseArc('law(arc=dodge()) ; law(name=slow, arc=dodge(), rearm=2)', player.activeVerbs()));
		assert.deepEqual(player.laws.map((law) => [law.name, law.watch, law.rearm]), [['dodge', 'some(others)', 0], ['slow', 'some(others)', 2]]);
		director.dispose();
	});

	it('asks the laws once a watch interval, so a law starts within one interval of its watch, not on that frame', async () => {
		let near = false;
		const calls:string[] = [];
		const director = await new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: [...STOCK_VERBS] })
			.onVerb((call) => {
				calls.push(`${call.verb} ${String(call.args.target ?? '')}`);
				return { status: 'ok', verb: call.verb };
			})
			.withWorld({ find: (id) => ({ paragraph: scene(), id }), getThings: () => (near ? ['Tom'] : []), getTags: () => ['character'] })
			.addCharacter('Player', { laws: [{ name: 'greet', watch: 'some(others)', arc: 'go_to(Tom)' }] })
			.connect();
		// Frames 10 ms apart; the default watch interval is 0.05 s, so the laws are asked at 0.01, 0.06, 0.11, …
		const at:{ [id:string]:string[] } = {};
		for (let t = 1; t <= 10; t++) {
			near = t >= 3;
			director.tick(0.01);
			await sleep(5);
			at[(t / 100).toFixed(2)] = [...calls];
		}
		assert.deepEqual(at['0.03'], [], 'not on the frame its watch turned true');
		assert.deepEqual(at['0.05'], [], 'nor before the next poll');
		assert.deepEqual(at['0.06'], ['go_to Tom'], 'at the next poll, one step after the last');
		director.dispose();
	});

	it('names a thing the world finds by a bare name as the mind names it, and finds it by that name', async () => {
		const director = await new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: [...STOCK_VERBS] })
			.withWorld({ find: (id) => (['Player', 'Well'].includes(id) ? { paragraph: scene(), id } : undefined), getTags: (body) => (body.id === 'Well' ? ['place'] : []) })
			.withNames((observer, target) => (target.id === 'Well' ? 'OldWell' : target.id))
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.addCharacter('Player', { mind: {} })
			.connect();
		assert.deepEqual(director.evaluate('Player', 'Well').value, { kind: 'entity', value: { ...dummyEntity('Well', { tags: ['place'] }), name: 'OldWell' } });
		assert.deepEqual(director.evaluate('Player', 'OldWell is "place"').value, { kind: 'bool', value: true });
		director.dispose();
	});

	it('fires the watch and think intervals on the game time since each last fired, once, never catching up', async () => {
		const { director, tick, at } = await timedDirector({ watch: 0.2, think: 0.3 });
		for (const now of [0.1, 0.2, 0.35, 0.4, 1, 1.1, 1.3]) {
			tick(now);
		}
		assert.deepEqual(at.watch, ['0.10', '0.20', '0.40', '1.00', '1.30'], 'the first tick, the second runner\'s turn half an interval on, then 0.2 s on from the last');
		assert.deepEqual(at.think, ['0.40', '1.00', '1.30'], '0.3 s on, counted from the first tick');
		director.dispose();
	});

	it('asks every runner\'s watches on the first tick, then each at a turn of its own within the watch interval', async () => {
		let clock = 0;
		const asked:{ [time:string]:string } = {};
		const director = new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: [...STOCK_VERBS] })
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.withWorld({
				find: (id) => ({ paragraph: scene(), id }),
				getThings: () => [],
				// Each runner's values are asked each time its watches look: not connect's own look before the first tick.
				getFields: (body, viewer) => {
					if (body === viewer && clock > 0) {
						asked[clock.toFixed(2)] = (asked[clock.toFixed(2)] ?? '') + body.id;
					}
					return undefined;
				},
			})
			.withIntervals({ watch: 0.2 });
		for (const id of ['A', 'B', 'C', 'D']) {
			director.addCharacter(id, { laws: [{ name: 'greet', watch: 'some(others)', arc: 'wait()' }] });
		}
		await director.connect();
		for (clock = 0.05; clock < 0.52; clock += 0.05) {
			director.tick(clock - director.time);
		}
		assert.deepEqual(asked, { '0.05': 'ABCD', '0.10': 'D', '0.15': 'C', '0.20': 'B', '0.25': 'A', '0.30': 'D', '0.35': 'C', '0.40': 'B', '0.45': 'A', '0.50': 'D' });
		director.dispose();
	});

	it('does nothing on a tick at the same or an earlier game time: no watch, think or law, and no wait goes on', async () => {
		const { director, tick, at, calls, player, near } = await timedDirector({ watch: 0, think: 0 });
		tick(1);
		let waited:ArcResult | undefined;
		void player.enact(parseArc('wait(seconds=1)', player.activeVerbs()), undefined, undefined, Meet.Replace).then((result) => {
			waited = result;
		});
		near(true);
		for (let i = 0; i < 50; i++) {
			tick(i % 2 === 0 ? 1 : 0.5);
			await nextTurn();
		}
		assert.deepEqual([at.watch, at.think, calls, waited], [['1.00'], ['1.00'], [], undefined], 'only the first tick did anything');
		tick(2.1);
		await sleep(5);
		assert.deepEqual([at.watch, at.think, calls, waited?.status], [['1.00', '2.10'], ['1.00', '2.10'], ['go_to Tom'], 'ok']);
		director.dispose();
	});

	it('ends a step on its until at the next watch, not on the tick it came true', async () => {
		const { director, tick, player, near } = await timedDirector({ watch: 0.2 });
		let done = false;
		void player.enact(parseArc('wait(until=some(others))', player.activeVerbs()), undefined, undefined, Meet.Replace).then(() => {
			done = true;
		});
		const at:{ [id:string]:boolean } = {};
		for (const now of [0.05, 0.1, 0.15, 0.2, 0.25]) {
			near(now >= 0.1);
			tick(now);
			await sleep(5);
			at[now.toFixed(2)] = done;
		}
		assert.deepEqual(at, { '0.05': false, '0.10': false, '0.15': false, '0.20': false, '0.25': true });
		director.dispose();
	});

	it('ends a wait when its until comes true, and gives up after its within', async () => {
		let open = false;
		const director = await new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: [...STOCK_VERBS] })
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.withWorld({ find: (id) => ({ paragraph: scene(), id }), getThings: () => (open ? ['Tom'] : []), getTags: () => ['character'] })
			.addCharacter('Player')
			.connect();
		const player = director.character('Player')!;
		const run = async (arc:string, openAt:number):Promise<ArcResult> => {
			open = false;
			const running = player.enact(parseArc(arc, player.activeVerbs()), undefined, undefined, Meet.Replace);
			for (let t = 1; t <= 6; t++) {
				open = t >= openAt;
				director.tick(1);
				await sleep(5);
			}
			return running;
		};
		const met = await run('wait(until=some(others))', 2);
		assert.deepEqual([met.status === 'ok', met.reason], [true, 'until']);
		const late = await run('wait(until=some(others), within=3s)', 99);
		assert.deepEqual([late.status === 'ok', late.reason], [false, 'until not met after 3s']);
		director.dispose();
	});

	it('the arc of a thought starting with the verb running now lets it end and goes on from its second step', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const director = await new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: [...STOCK_VERBS] })
			.onVerb((call) => {
				calls.push(call);
				return { status: 'ok', verb: call.verb };
			})
			.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
			.addCharacter('Player')
			.connect();
		const player = director.character('Player')!;
		const first = player.enact(parseArc('wait(seconds=2) && go_to(Keep)', player.activeVerbs()));
		director.tick(1);
		await sleep(5);
		const thought = player.enact(parseArc('wait(seconds=2) && go_to(EastGate)', player.activeVerbs()));
		for (let t = 2; t <= 5; t++) {
			director.tick(1);
			await sleep(5);
		}
		await Promise.all([first, thought]);
		// The running wait was not restarted and the old arc's go_to(Keep) never ran.
		assert.deepEqual(calls.map((c) => [c.verb, String(c.args.target)]), [['go_to', 'EastGate']]);
		director.dispose();
	});

	it('the arc of a thought whose first step differs in args replaces the running step at once', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const director = await new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: [...STOCK_VERBS] })
			.onVerb((call) => {
				calls.push(call);
				return { status: 'ok', verb: call.verb };
			})
			.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
			.addCharacter('Player')
			.connect();
		const player = director.character('Player')!;
		void player.enact(parseArc('wait(seconds=30) && go_to(Keep)', player.activeVerbs()));
		director.tick(1);
		await sleep(5);
		const thought = player.enact(parseArc('wait(seconds=2) && go_to(EastGate)', player.activeVerbs()));
		for (let t = 2; t <= 5; t++) {
			director.tick(1);
			await sleep(5);
		}
		await thought;
		assert.deepEqual(calls.map((c) => [c.verb, String(c.args.target)]), [['go_to', 'EastGate']]);
		director.dispose();
	});

	it('a host-driven character runs given arcs but never calls the model', async () => {
		let chats = 0;
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const director = await new ArcDirector<Body>()
			.withPriorityMindQueue({ processInterval: 0 })
			.withIntervals({ think: Infinity })
			.addFake({ chat: () => {
				chats += 1;
				return { content: 'wait()', toolCalls: [] };
			}, models: { fake: { maxParallel: 1 } } })
			.withMind({ rethinkInterval: 0.1, arcFormat: ArcFormat.Unconstrained })
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: [...STOCK_VERBS] })
			.onVerb((call) => {
				calls.push(call);
				return { status: 'ok', verb: call.verb };
			})
			.withSenses((s) => s.add('scene', (body) => body?.paragraph))
			.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
			.addCharacter('Player')
			.connect();
		const player = director.character('Player');
		assert.ok(player);
		assert.equal(player.mind, undefined);
		assert.deepEqual(director.characters().map((a) => a.id), ['Player']);
		assert.deepEqual(director.minds(), []);
		for (let t = 1; t <= 4; t++) {
			director.tick(1);
		}
		await sleep(30);
		for (const verb of ['think(about=x)', 'remember(content=x)', 'set_goal(goal=x)']) {
			assert.throws(() => parseArc(verb, player.activeVerbs()));
		}
		const result = await player.enact(parseArc('go_to(EastGate)', player.activeVerbs()));
		assert.equal(result.status === 'ok', true);
		assert.equal(calls.some((c) => c.verb === 'go_to' && c.runner === player), true);
		assert.equal(chats, 0);
		director.dispose();
	});

	it('hands verbs a name without the words sight wrapped it in', async () => {
		const targets:unknown[] = [];
		const director = await new ArcDirector<Body>()
			.addFake({ chat: () => ({ content: 'wait()', toolCalls: [] }), models: { fake: { maxParallel: 1 } } })
			.withMind({ arcFormat: ArcFormat.Unconstrained })
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: [...STOCK_VERBS] })
			.onVerb((call) => {
				targets.push(call.args.target);
				return { status: 'ok', verb: call.verb };
			})
			.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
			.addCharacter('Player')
			.connect();
		const player = director.character('Player')!;
		for (const said of ['what seems to be a Lantern', 'the Lantern', 'an Lantern', 'Lantern']) {
			await player.enact(parseArc(`go_to(target="${said}")`, player.activeVerbs()));
		}
		assert.deepEqual(targets, ['Lantern', 'Lantern', 'Lantern', 'Lantern']);
		director.dispose();
	});

	it('thinks again on the next tick after go_to or offer', async () => {
		const lines = ['go_to(EastGate)', 'offer(to=Baker, give={"Loaf":1}, get={"gold":5})'];
		for (const line of lines) {
			let chats = 0;
			const director = await new ArcDirector<Body>()
				.withPriorityMindQueue({ processInterval: 0 })
				.withIntervals({ think: Infinity })
				.addFake({ chat: () => {
					chats += 1;
					return { content: line, toolCalls: [] };
				}, models: { fake: { maxParallel: 1 } } })
				.withMind({ rethinkInterval: 100, arcFormat: ArcFormat.Unconstrained })
				.withVerbs((v) => v.addStock())
				.withDefaultKit({ verbs: [...STOCK_VERBS, 'offer'] })
				.onVerb((call) => ({ status: 'ok', verb: call.verb }))
				.withSenses((s) => s.add('scene', (body) => body?.paragraph))
				.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
				.addCharacter('Npc', {
					mind: { rethinkingThreshold: 0 },
					kit: { verbs: [...STOCK_VERBS, 'offer'] },
					identity: { role: 'Moves.' },
				})
				.connect();
			director.queue!.enqueueMajor('Npc');
			director.tick(1);
			await waitFor(() => chats === 1 && director.character('Npc')?.lastResult?.status === 'ok' === true);
			director.tick(1);
			await waitFor(() => chats >= 2);
			director.dispose();
		}
	});

	it('thinks again, told why, after a reply whose rest never became an arc', async () => {
		const users:string[] = [];
		const director = await new ArcDirector<Body>()
			.withPriorityMindQueue({ processInterval: 0 })
			.withIntervals({ think: Infinity })
			.addFake({ chat: (req) => {
				const user = String(req.messages[1]?.content);
				users.push(user);
				return { content: user.includes('did not run: ') ? 'wait()' : 'say(text=Hi)\nwait(5m)', toolCalls: [] };
			}, models: { fake: { maxParallel: 1 } } })
			.withMind({ rethinkInterval: 100, arcFormat: ArcFormat.Unconstrained })
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: [...STOCK_VERBS] })
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.withSenses((s) => s.add('scene', (body) => body?.paragraph))
			.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
			.addCharacter('Npc', { mind: { rethinkingThreshold: 0 }, identity: { role: 'Talks.' } })
			.connect();
		director.queue!.enqueueMajor('Npc');
		// Its finished first step (say(text=Hi)) has run, streamed; the step on the next line is what failed (meters, no duration).
		await waitFor(() => {
			director.tick(1);
			return users.some((user) => user.includes('Part of your last reply did not run: the rest of your reply could not be read.'));
		});
		director.dispose();
	});

	it('stops a reply under way at a step of it that fails as it runs, and sends it back cut there', async () => {
		const asked:string[] = [];
		const shown:string[] = [];
		const ran:string[] = [];
		const wrote:number[] = [];
		const pieces = ['go_to(EastGate)\n', 'say(text=There)\n', 'say(text=Again)\n', 'say(text=More)\n', 'say(text=Done)\n'];
		const director = new ArcDirector<Body>()
			.withPriorityMindQueue({ processInterval: 0 })
			.withIntervals({ think: Infinity })
			.addFake({ chat: async (req) => {
				asked.push(String(req.messages.at(-1)?.content));
				shown.push(String(req.messages.at(-2)?.content));
				if (req.messages.length > 2) {
					return { content: 'say(text=Back)', toolCalls: [] };
				}
				wrote.push(0);
				for (const piece of pieces) {
					wrote[wrote.length - 1] += 1;
					req.onDelta?.({ content: piece });
					await sleep(40);
					if (req.signal?.aborted) {
						throw new Error('aborted');
					}
				}
				return { content: pieces.join(''), toolCalls: [] };
			}, models: { fake: { maxParallel: 1 } } })
			.withMind({ rethinkInterval: 100, arcFormat: ArcFormat.Unconstrained, repairRetries: 1 })
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: [...STOCK_VERBS] })
			.onVerb((call) => {
				ran.push(call.verb);
				return call.verb === 'go_to' ? { status: 'failed', verb: 'go_to', reason: 'no way to EastGate' } : { status: 'ok', verb: call.verb };
			})
			.withSenses((s) => s.add('scene', (body) => body?.paragraph))
			.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
			.addCharacter('Npc', { mind: { rethinkingThreshold: 0 }, identity: { role: 'Walks.' } });
		await director.connect();
		director.queue!.enqueueMajor('Npc');
		for (let t = 1; t <= 20; t++) {
			director.tick(1);
			await sleep(20);
		}
		director.dispose();
		assert.ok(wrote[0] < pieces.length, `it stops writing once the step fails (wrote ${wrote[0]})`);
		assert.match(asked[1], /^This step failed as soon as it ran, so your reply was stopped there:\n- go_to: no way to EastGate\nReply with/);
		assert.doesNotMatch(shown[1], /say/, 'its reply is shown up to the step that failed');
		assert.equal(ran[0], 'go_to');
		assert.ok(ran.includes('say') && !asked.some((text) => /There|Again/.test(text)));
	});

	it('writes the Arc anew from a step that failed as it ran: neither that step nor a step after it the cut reply does not show stays in it', async () => {
		const ran:string[] = [];
		const arcs:Arc[] = [];
		const director:ArcDirector<Body> = new ArcDirector<Body>()
			.withPriorityMindQueue({ processInterval: 0 })
			.withIntervals({ think: Infinity })
			.addFake({ chat: async (req) => {
				const arc = director.character('Npc')?.mind?.lastArc;
				if (arc && !arcs.includes(arc)) {
					arcs.push(arc);
				}
				if (req.messages.length > 2) {
					return { content: 'say(text=Back)', toolCalls: [] };
				}
				// The step after the one that fails comes in the same piece, joined by `;`, so it is begun before the failure.
				for (const piece of ['go_to(EastGate) ; say(text=Unseen)\n', 'say(text=More)\n', 'say(text=Done)\n']) {
					req.onDelta?.({ content: piece });
					await sleep(40);
					if (req.signal?.aborted) {
						throw new Error('aborted');
					}
				}
				return { content: 'go_to(EastGate) ; say(text=Unseen)\nsay(text=More)\nsay(text=Done)', toolCalls: [] };
			}, models: { fake: { maxParallel: 1 } } })
			.withMind({ rethinkInterval: 100, arcFormat: ArcFormat.Unconstrained, repairRetries: 1 })
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: [...STOCK_VERBS] })
			.onVerb((call) => {
				ran.push(call.verb === 'say' ? `say ${String(call.args.text)}` : call.verb);
				return call.verb === 'go_to' ? { status: 'failed', verb: 'go_to', reason: 'no way to EastGate' } : { status: 'ok', verb: call.verb };
			})
			.withSenses((s) => s.add('scene', (body) => body?.paragraph))
			.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
			.addCharacter('Npc', { mind: { rethinkingThreshold: 0 }, identity: { role: 'Walks.' } });
		await director.connect();
		director.queue!.enqueueMajor('Npc');
		for (let t = 1; t <= 20; t++) {
			director.tick(1);
			await sleep(20);
		}
		const arc = director.character('Npc')!.mind!.lastArc;
		director.dispose();
		const steps = [...arcs, ...arc ? [arc] : []].flat().map((step) => (step.verb === 'say' ? `say ${String(step.args.text)}` : step.verb));
		assert.ok(steps.includes('say Back'), 'the reply written anew runs');
		assert.deepEqual(steps.filter((step) => step !== 'say Back'), [], 'nothing of the cut reply stays in its Arc');
		assert.equal(ran.filter((verb) => verb === 'go_to').length, 1, 'the failed step runs once');
	});

	it('wakes the next thought for a failure of the repair, though worded like the failure it replaced', async () => {
		const asked:string[] = [];
		const pieces = ['go_to(EastGate)\n', 'say(text=Hm)\n', 'say(text=Again)\n', 'say(text=Done)\n'];
		const director = new ArcDirector<Body>()
			.withPriorityMindQueue({ processInterval: 0 })
			.withIntervals({ think: Infinity })
			.addFake({ chat: async (req) => {
				asked.push(String(req.messages.at(-1)?.content));
				if (req.messages.length > 2) {
					return { content: 'go_to(WestGate)', toolCalls: [] };
				}
				for (const piece of pieces) {
					req.onDelta?.({ content: piece });
					await sleep(40);
					if (req.signal?.aborted) {
						throw new Error('aborted');
					}
				}
				return { content: pieces.join(''), toolCalls: [] };
			}, models: { fake: { maxParallel: 1 } } })
			.withMind({ rethinkInterval: 100, arcFormat: ArcFormat.Unconstrained, repairRetries: 2 })
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: [...STOCK_VERBS] })
			.onVerb((call) => (call.verb === 'go_to' ? { status: 'failed', verb: 'go_to', reason: 'no way there' } : { status: 'ok', verb: call.verb }))
			.withSenses((s) => s.add('scene', (body) => body?.paragraph))
			.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
			.addCharacter('Npc', { mind: { rethinkingThreshold: 0 }, identity: { role: 'Walks.' } });
		await director.connect();
		director.queue!.enqueueMajor('Npc');
		for (let t = 1; t <= 40; t++) {
			director.tick(1);
			await sleep(20);
		}
		director.dispose();
		assert.match(asked[2] ?? '', /^In your Arc, go_to failed — no way there/);
	});

	it('sends a step that fails at once back for repair, as withFailedStepRepair decides, and runs what replaces it', async () => {
		const play = async (decide?:(failure:lib.StepFailure<Body>)=>boolean, isChainTakenBack?:boolean):Promise<{ asked:string[]; shown:string[]; reasoning:string[]; ran:string[]; thoughts:number }> => {
			const asked:string[] = [];
			const shown:string[] = [];
			const reasoning:string[] = [];
			const ran:string[] = [];
			let thoughts = 0;
			const director = new ArcDirector<Body>()
				.withPriorityMindQueue({ processInterval: 0 })
				.withIntervals({ think: Infinity })
				.addFake({ chat: (req) => {
					thoughts += req.messages.length === 2 ? 1 : 0;
					asked.push(String(req.messages.at(-1)?.content));
					shown.push(String(req.messages.at(-2)?.content));
					reasoning.push(`${req.enableReasoning} ${req.reasoningBudget}`);
					return { content: req.messages.length === 2 ? `say(text=Onward) ${isChainTakenBack ? '&&' : ';'} go_to(EastGate) && say(text=Here)` : 'say(text=Back)', toolCalls: [] };
				}, models: { fake: { maxParallel: 1 } } })
				.withMind({ rethinkInterval: 100, arcFormat: ArcFormat.Unconstrained, repairRetries: 1 })
				.withVerbs((v) => v.addStock())
				.withDefaultKit({ verbs: [...STOCK_VERBS] })
				.onVerb((call) => {
					ran.push(`${call.verb} ${JSON.stringify(call.args)}`);
					return call.verb === 'go_to' ? { status: 'failed', verb: 'go_to', reason: 'no way to EastGate', isChainTakenBack } : { status: 'ok', verb: call.verb };
				})
				.withSenses((s) => s.add('scene', (body) => body?.paragraph))
				.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
				.addCharacter('Npc', { mind: { rethinkingThreshold: 0 }, identity: { role: 'Walks.' } });
			if (decide) {
				director.withFailedStepRepair(decide);
			}
			await director.connect();
			director.queue!.enqueueMajor('Npc');
			for (let t = 1; t <= 10; t++) {
				director.tick(1);
				await sleep(20);
			}
			director.dispose();
			return { asked, shown, reasoning, ran, thoughts };
		};
		const sent = await play();
		assert.match(sent.asked[1], /^This step failed as soon as it ran, so your reply was stopped there:\n- go_to: no way to EastGate\nThe steps before it ran\. /);
		assert.match(sent.shown[1], /go_to\(EastGate\)/);
		assert.doesNotMatch(sent.shown[1], /Here/, 'its reply is shown up to the step that failed');
		assert.equal(sent.reasoning[1], 'true 512', 'it thinks it over, as failedStepReasoningBudget says');
		assert.deepEqual(sent.ran.slice(0, 3), ['say {"text":"Onward"}', 'go_to {"target":"EastGate"}', 'say {"text":"Back"}'], 'what stood ran once, then what replaced the failure; what `&&` tied to it never ran');
		assert.match(sent.asked[2], /^Your Arc ended: say ok/, 'its program ending on the failure is no news to the next thought');
		const undone = await play(undefined, true);
		assert.match(undone.asked[1], /\nThe steps joined to it with && stand no more: write again those you still want\. /, 'what its chain made was taken back, so it no longer stands');
		const walking = await play(({ step }) => step.verb !== 'go_to');
		assert.match(walking.asked[1], /^In your Arc, go_to failed — no way to EastGate/, 'not sent back: its end wakes the next thought, which goes on with its conversation');
	});

	it('goes on with the conversation of the thought whose program ended, told what changed, as withFollowUps decides', async () => {
		const play = async (opts:{ fails?:boolean; decide?:(end:lib.ProgramEnd<Body>)=>boolean; contextLength?:number; promptTokens?:number; outputTokens?:number; summary?:string | false; sumsUp?:boolean; requests?:number; reidentify?:boolean } = {}):Promise<ChatRequest[]> => {
			const asked:ChatRequest[] = [];
			let place = 'A damp stone hall. EastGate stands in the east wall.';
			const director = new ArcDirector<Body>()
				.withPriorityMindQueue({ processInterval: 0 })
				.withIntervals({ think: Infinity })
				.withFollowUps({ sumUp: () => opts.sumsUp ?? false })
				.addFake({ chat: (req) => {
					asked.push(req);
					if (String(req.messages.at(-1)?.content).endsWith(FOLLOW_UP_SUMMARY_ASK)) {
						return { content: opts.summary === false ? 'not json' : JSON.stringify({ text: opts.summary ?? 'I walked.' }), toolCalls: [] };
					}
					return { content: asked.length === 1 ? 'go_to(EastGate)' : 'wait(5)', toolCalls: [], promptTokens: opts.promptTokens, outputTokens: opts.promptTokens && (opts.outputTokens ?? 2) };
				}, models: { fake: { maxParallel: 1, contextLength: opts.contextLength ?? 32768 } } })
				.withMind({ rethinkInterval: 100, arcFormat: ArcFormat.Unconstrained })
				.withVerbs((v) => v.addStock())
				.withDefaultKit({ verbs: [...STOCK_VERBS] })
				.onVerb((call) => {
					place = 'A dry stone hall. EastGate is shut.';
					if (opts.reidentify) {
						director.character('Npc')!.mind!.persona.setIdentity({ role: 'Rests.' }, 1);
					}
					return call.verb === 'go_to' && (opts.fails ?? true) ? { status: 'failed', verb: 'go_to', reason: 'no way to EastGate' } : { status: 'ok', verb: call.verb };
				})
				.withSenses((s) => s.add('scene', () => place))
				.withWorld({ find: (id) => ({ paragraph: place, id }) })
				.addCharacter('Npc', { mind: { rethinkingThreshold: 0 }, identity: { role: 'Walks.' } });
			if (opts.decide) {
				director.withFollowUps({ when: opts.decide });
			}
			await director.connect();
			director.queue!.enqueueMajor('Npc');
			for (let t = 1; t <= 8 && asked.length < (opts.requests ?? 2); t++) {
				director.tick(1);
				await sleep(20);
			}
			director.dispose();
			return asked;
		};
		const [first, next] = await play();
		assert.equal(next.messages.length, 4, 'its first thought, its reply, and one turn more');
		assert.equal(next.messages[2].content, 'go_to(EastGate)');
		const turn = String(next.messages[3].content);
		assert.match(turn, /^In your Arc, go_to failed — no way to EastGate\n\nWhat changed since your reply:\n\n/);
		assert.match(turn, /A dry stone hall\. EastGate is shut\./, 'a part of its prompt that changed is shown whole');
		const unchanged = String(first.messages[1].content).split('\n\n').find((block) => block.startsWith('watch(name'));
		assert.ok(unchanged && !turn.includes(unchanged), 'a part that did not change is not');
		assert.doesNotMatch(turn, /Last verb result/);
		const [, well] = await play({ fails: false });
		assert.equal(well.messages.length, 4, 'a program that went well is followed up too');
		assert.match(String(well.messages[3].content), /^Your Arc (ended|ran to its end)/);
		assert.equal((await play({ decide: () => false }))[1].messages.length, 2, 'none followed up: a fresh thought');
		assert.equal((await play({ decide: ({ result }) => result.status === 'ok', fails: false }))[1].messages.length, 4, 'whichever ends it decides on');
		assert.equal((await play({ decide: ({ result }) => result.status === 'ok' }))[1].messages.length, 2, 'a failed end the decision refuses: a fresh thought');
		assert.equal((await play({ contextLength: 1500 }))[1].messages.length, 2, 'a conversation, turn and reply that cannot fit its context: a fresh thought');
		assert.equal((await play({ promptTokens: 40000 }))[1].messages.length, 2, 'a conversation the server counted past its context is a fresh thought, whatever its text suggests');
		assert.equal((await play({ contextLength: 1500, promptTokens: 20 }))[1].messages.length, 4, 'one the server counted within its context goes on, though its text alone would not');
		assert.equal((await play({ promptTokens: 20000, outputTokens: 10000 }))[1].messages.length, 2, 'a reply the last thought grew by 10000 tokens would not fit beside it');
		assert.equal((await play({ promptTokens: 20000, outputTokens: 500 }))[1].messages.length, 4, 'one it grew by 500 would');

		const [old, ask, fresh] = await play({ contextLength: 1500, sumsUp: true, requests: 3 });
		assert.deepEqual(ask.messages.slice(0, 3), [...old.messages, { role: 'assistant', content: 'go_to(EastGate)' }], 'a follow-up that does not fit asks the old conversation as it stands');
		assert.equal(ask.messages.length, 4);
		assert.equal(ask.messages[3].content, `In your Arc, go_to failed — no way to EastGate\n\n${FOLLOW_UP_SUMMARY_ASK}`);
		assert.deepEqual(fresh.messages.map((m) => m.role), ['system', 'user']);
		assert.ok(String(fresh.messages[1].content).startsWith(beforeNowLine('I walked.')), 'its summary opens the prompt');
		assert.match(String(fresh.messages[1].content), /A dry stone hall/);
		const bad = await play({ contextLength: 1500, sumsUp: true, summary: false, requests: 3 });
		assert.doesNotMatch(String(bad[2].messages[1].content), /^Before now/, 'a summary that cannot be read: a fresh thought');
		assert.equal((await play({ contextLength: 1500, requests: 3 })).length, 2, 'withFollowUps({ sumUp: () => false }): no ask');
		assert.equal((await play({ sumsUp: true, reidentify: true, requests: 3 })).length, 2, 'a changed system prompt starts fresh with no ask');
	});

	it('goes on with its conversation after a save and load, and starts fresh when the saved one is malformed', async () => {
		const build = (asked:ChatRequest[], mayThink:()=>boolean) => new ArcDirector<Body>()
			.withPriorityMindQueue({ processInterval: 0, mayThink })
			.withIntervals({ think: Infinity })
			.addFake({ chat: (req) => {
				asked.push(req);
				return { content: asked.length === 1 ? 'go_to(EastGate)' : 'wait(5)', toolCalls: [] };
			}, models: { fake: { maxParallel: 1 } } })
			.withMind({ rethinkInterval: 100, arcFormat: ArcFormat.Unconstrained })
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: [...STOCK_VERBS] })
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.withWorld({ find: (id) => ({ paragraph: 'A damp stone hall. EastGate stands in the east wall.', id }) })
			.addCharacter('Walker', { mind: { rethinkingThreshold: 0 }, identity: { role: 'Walks.' } });
		const askedFirst:ChatRequest[] = [];
		let reasoning = true;
		const first = await build(askedFirst, () => reasoning).connect();
		first.queue!.enqueueMajor('Walker');
		for (let t = 1; t <= 8 && !first.character('Walker')!.mind!.toJSON().followUp; t++) {
			first.tick(1);
			await sleep(20);
		}
		reasoning = false;
		const saved = JSON.parse(JSON.stringify(first.toJSON()));
		first.dispose();
		assert.equal(askedFirst.length, 1);

		const resume = async (json:unknown):Promise<ChatRequest> => {
			const asked:ChatRequest[] = [];
			const next = build(asked, () => true);
			next.load(json as typeof saved);
			await next.connect();
			next.queue!.enqueueMajor('Walker');
			for (let t = 1; t <= 8 && asked.length < 1; t++) {
				next.tick(1);
				await sleep(20);
			}
			next.dispose();
			return asked[0];
		};
		const followed = await resume(saved);
		assert.deepEqual(followed.messages.slice(0, 3), [...askedFirst[0].messages, { role: 'assistant', content: 'go_to(EastGate)' }], 'the saved conversation, its reply last');
		assert.equal(followed.messages.length, 4, 'and one turn more');
		const broken = structuredClone(saved);
		broken.characters.Walker.mind.thread = { messages: [{ role: 'user', content: 7 }], user: 'x' };
		assert.equal((await resume(broken)).messages.length, 2, 'a malformed one: a fresh thought');
	});

	it('retries a stalled thought once, not forever', async () => {
		let thoughts = 0;
		const director = await new ArcDirector<Body>()
			.withPriorityMindQueue({ processInterval: 0 })
			.withIntervals({ think: Infinity })
			.addFake({ chat: (req) => {
				thoughts += String(req.messages.at(-1)?.content).startsWith('Same output again') ? 0 : 1;
				return { content: 'say(text=Hi) to Guard', toolCalls: [] };
			}, models: { fake: { maxParallel: 1 } } })
			.withMind({ rethinkInterval: 100, arcFormat: ArcFormat.Unconstrained })
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: [...STOCK_VERBS] })
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.withSenses((s) => s.add('scene', (body) => body?.paragraph))
			.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
			.addCharacter('Npc', { mind: { rethinkingThreshold: 0 }, identity: { role: 'Talks.' } })
			.connect();
		director.queue!.enqueueMajor('Npc');
		for (let t = 1; t <= 10; t++) {
			director.tick(1);
			await sleep(20);
		}
		assert.equal(thoughts, 2);
		director.dispose();
	});

	it('thinks once more for what called it when its reply never read, though its host lets only that reason through', async () => {
		const prompts:string[] = [];
		const director = await new ArcDirector<Body>()
			.withPriorityMindQueue({ processInterval: 0, mayThink: ({ reason }) => reason === ThoughtReason.Major })
			.withIntervals({ think: Infinity })
			.addFake({ chat: (req) => {
				prompts.push(String(req.messages.at(-1)?.content));
				return { content: 'nope(Guard)', toolCalls: [] };
			}, models: { fake: { maxParallel: 1 } } })
			.withMind({ rethinkInterval: 100, arcFormat: ArcFormat.Unconstrained })
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: [...STOCK_VERBS] })
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.withSenses((s) => s.add('scene', (body) => body?.paragraph))
			.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
			.addCharacter('Npc', { mind: { rethinkingThreshold: 0 }, identity: { role: 'Talks.' } })
			.connect();
		director.queue!.enqueueMajor('Npc');
		for (let t = 1; t <= 10; t++) {
			director.tick(1);
			await sleep(20);
		}
		assert.equal(prompts.length, 2, 'once more, not forever');
		assert.match(prompts[1], /think failed — your reply was not a valid Arc: unknown verb 'nope'/);
		director.dispose();
	});

	it('starts no thought it had already picked once its mind is switched off, nor once it is switched back on', async () => {
		let thoughts = 0;
		const director = await new ArcDirector<Body>()
			.withPriorityMindQueue({ processInterval: 0 })
			.withIntervals({ think: Infinity })
			.addFake({ chat: () => {
				thoughts++;
				return { content: 'nope(Guard)', toolCalls: [] };
			}, models: { fake: { maxParallel: 1 } } })
			.withMind({ rethinkInterval: 100, arcFormat: ArcFormat.Unconstrained })
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: [...STOCK_VERBS] })
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.withSenses((s) => s.add('scene', (body) => body?.paragraph))
			.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
			.addCharacter('Npc', { mind: { rethinkingThreshold: 0 }, identity: { role: 'Talks.' } })
			.connect();
		director.queue!.enqueueMajor('Npc');
		director.tick(1);
		// Its reply did not read, so the thought that called for it is picked to run once more.
		await waitFor(() => thoughts === 1);
		await sleep(20);
		director.queue!.setAiOn('Npc', false);
		for (let t = 1; t <= 3; t++) {
			director.tick(1);
			await sleep(20);
		}
		director.queue!.setAiOn('Npc', true);
		for (let t = 1; t <= 3; t++) {
			director.tick(1);
			await sleep(20);
		}
		assert.equal(thoughts, 1);
		director.dispose();
	});

	it('runs time and a waiting step while not thinking, and neither connects nor starts a thought', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const director = directorOf(calls)
			.addCharacter('Watcher', { mind: {}, kit: KIT, goals: [{ text: 'Go to EastGate', priority: 1 }] })
			.addCharacter('Player', { kit: { verbs: ['wait'] } });
		director.isThinking = false;
		let done:ArcResult | undefined;
		void director.character('Player')!.enact(parseArcText('wait(2)', director.verbs)).then((result) => (done = result));
		for (let t = 0; t < 4 && !done; t += 0.5) {
			director.tick(0.5);
			await new Promise((resolve) => setImmediate(resolve));
		}
		assert.deepEqual([done?.status, director.connected, director.character('Watcher')!.mind!.lastArc, calls.length], ['ok', false, undefined, 0]);
		director.dispose();
	});

	it('chains any order, connect, tick with FakeProvider', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const director = await directorOf(calls)
			.addCharacter('Watcher', {
				mind: {},
				kit: KIT,
				identity: { role: 'Pays attention.', traits: ['alert'] },
				goals: [{ text: 'Go to EastGate', priority: 1 }],
			})
			.connect();
		director.tick(1);
		await waitFor(() => !!director.character('Watcher')?.mind!.lastArc);
		const arc = director.character('Watcher')!.mind!.lastArc!;
		assert.equal(arc[0].verb, 'go_to');
		assert.equal(arc[0].args.target, 'EastGate');
		await waitFor(() => calls.length > 0);
		assert.equal(calls[0].verb, 'go_to');
		assert.equal(calls[0].runner.id, 'Watcher');
		assert.equal(calls[0].body.id, 'Watcher');
		director.dispose();
	});

	it('logs reasoning alongside the arc', async () => {
		const logs:string[] = [];
		const arc = JSON.stringify({ steps: [{ verb: 'wait' }] });
		const director = await new ArcDirector<Body>()
			.withPriorityMindQueue({ processInterval: 0 })
			.withMind({ rethinkInterval: 0.01 })
			.withIntervals({ watch: 0, think: 0 })
			.addFake({ chat: () => ({
				content: arc,
				reasoning: 'Blade is close; loop slash, do not go_to.',
				toolCalls: [],
			}) })
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.onVerb(() => ({ status: 'ok', verb: 'wait' }))
			.onLog((entry) => logs.push(entry.message))
			.withSenses((s) => s.add('scene', (body) => body?.paragraph))
			.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
			.addCharacter('Dawn', {
				mind: {},
				kit: KIT,
				identity: { role: 'Fights.' },
				goals: [{ text: 'Win.', priority: 1 }],
			})
			.connect();
		director.tick(1);
		await waitFor(() => logs.some((m) => m.includes('(reasoning)')));
		const prompt = logs.find((m) => m.startsWith('prompt\n')) ?? '';
		assert.match(prompt, /"role":"system"/);
		assert.match(prompt, /You are Dawn/);
		assert.ok(
			logs.findIndex((m) => m.startsWith('prompt\n'))
			< logs.findIndex((m) => m.includes('(reasoning)')),
		);
		const hit = logs.find((m) => m.includes('(reasoning)')) ?? '';
		assert.match(hit, /Blade is close; loop slash, do not go_to\./);
		assert.match(hit, /"verb":"wait"/);
		director.dispose();
	});

	/** `directorOf` with a model that waits and writes down each prompt, and one mind that thinks once to start. */
	async function promptedWatcher(build:(director:ArcDirector<Body>)=>ArcDirector<Body> = (d) => d):Promise<{ director:ArcDirector<Body>; prompts:string[] }> {
		const prompts:string[] = [];
		const director = await build(directorOf())
			.addFake({ chat: (req) => {
				prompts.push(JSON.stringify(req.messages));
				return WAIT_REPLY;
			} })
			.addCharacter('Watcher', { mind: { rethinkingThreshold: 0 }, kit: KIT, identity: { role: 'Pays attention.' } })
			.connect();
		return { director, prompts };
	}

	it('reaches every runner and mind with a with* after the runners are wired', async () => {
		const { director, prompts } = await promptedWatcher();
		director.withMind({ systemNote: 'The bell tolls at dusk.' }).withCooldown(7);
		assert.equal(director.character('Watcher')!.cooldown, 7);
		director.tick(1);
		await waitFor(() => prompts.length > 0);
		assert.match(prompts[0], /The bell tolls at dusk\./);
		director.dispose();
	});

	it('reaches a mind that sees with a sense added after the runners are wired', async () => {
		const { director, prompts } = await promptedWatcher((d) => d.withSight({ look: (body) => ({ self: { id: body.id, point: [0, 0] }, objects: [] }) }));
		director.withSenses((s) => s.add('weather', () => 'Rain on the roof.'));
		director.tick(1);
		await waitFor(() => prompts.length > 0);
		assert.match(prompts[0], /Rain on the roof\./);
		director.dispose();
	});

	it('connect without inference rejects once a runner has a mind', async () => {
		await assert.rejects(
			() => new ArcDirector().withVerbs((v) => v.addStock()).withDefaultKit({ verbs: ['wait'] }).addCharacter('Ann', { mind: {} }).connect(),
			/no inference/,
		);
	});

	it('connect twice is a no-op', async () => {
		const director = await directorOf().addCharacter('Watcher', {
			mind: {},
			kit: KIT,
			identity: { role: 'Pays attention.' },
		}).connect();
		const again = await director.connect();
		assert.equal(again, director);
		director.dispose();
	});

	it('addAgent after connect wires a live mind', async () => {
		const director = await directorOf().connect();
		director.addCharacter('Guard', {
			mind: {},
			kit: KIT,
			identity: { role: 'Walks to EastGate.' },
			goals: [{ text: 'Go to EastGate', priority: 1 }],
		});
		assert.ok(director.character('Guard'));
		director.tick(1);
		await waitFor(() => !!director.character('Guard')?.mind!.lastArc);
		assert.equal(director.character('Guard')!.mind!.lastArc![0].verb, 'go_to');
		director.removeCharacter('Guard');
		assert.equal(director.character('Guard'), undefined);
		director.dispose();
	});

	it('verbs.add binds a named handler; onVerb is catch-all', async () => {
		const gave:string[] = [];
		const other:string[] = [];
		const director = await new ArcDirector<Body>()
			.addFake({ chat: (req) => {
				const text = JSON.stringify(req.messages);
				const give = /give/.test(text) === false;
				return {
					content: JSON.stringify({
						steps: [give
							? { verb: 'give', item: 'Key', to: 'Player' }
							: { verb: 'go_to', target: 'EastGate' }],
					}),
					toolCalls: [],
				};
			}, models: { fake: { maxParallel: 1 } } })
			.withPriorityMindQueue({ processInterval: 0 })
			.withMind({ rethinkInterval: 0.01 })
			.withVerbs((v) => v.addStock()
				.add('give', {
					args: { item: 'id', to: 'id', quantity: 'number?' },
					runner: Character,
					handler: ({ args }) => {
						gave.push(String(args.item));
						return { status: 'ok', verb: 'give' };
					},
				}))
			.onVerb(({ verb }) => {
				other.push(verb);
				return { status: 'ok', verb };
			})
			.withSenses((s) => s.add('scene', (body) => body?.paragraph))
			.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
			.addCharacter('Giver', {
				mind: {},
				kit: { verbs: [...STOCK_VERBS, 'give'] },
				identity: { role: 'Gives the key.' },
				goals: [{ text: 'give the key', priority: 1 }],
			})
			.connect();
		director.tick(1);
		await waitFor(() => gave.length + other.length > 0);
		assert.ok(gave.length > 0 || other.includes('go_to'));
		director.dispose();
	});

	it('builds a game\'s own character class from its spec, and runs a verb written for that class only on its kind', async () => {
		class Robot extends Character<Body> {
			public battery = 40;
		}
		const charged:number[] = [];
		const director = await new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock()
				.add('recharge', { help: 'fills its battery', runner: Robot, handler: (call) => {
					charged.push(call.runner.battery);
					return { status: 'ok', verb: call.verb };
				} }))
			.withDefaultKit({ verbs: ['recharge'] })
			.withWorld({ find: (id) => ({ paragraph: '', id }) })
			.addCharacter('Robo', { create: (opts) => new Robot(opts) })
			.addCharacter('Mira')
			.connect();
		const robo = director.character('Robo')!;
		assert.ok(robo instanceof Robot);
		assert.equal((await robo.enact(parseArc('recharge()', robo.verbs))).status, 'ok');
		const mira = director.character('Mira')!;
		assert.equal((await mira.enact(parseArc('recharge()', mira.verbs))).status, 'failed');
		assert.deepEqual(charged, [40]);
		director.dispose();
	});

	it('adds a runner of a game\'s own class built on ArcRunner, which runs the verbs written for its class', async () => {
		class Vehicle extends lib.ArcRunner<Body> {
			public readonly mind:lib.Mind<Body> | undefined;
			public fuel = 12;

			constructor(opts:lib.ArcRunnerOptions<Body>) {
				super(opts);
				this.mind = opts.mind;
			}

			public get voice():lib.ArcRunner<Body> {
				return this;
			}

			public get owner():lib.ArcRunner<Body> | undefined {
				return this.mind && this;
			}

			public get embodied():boolean {
				return false;
			}
		}
		const fuelled:number[] = [];
		const director = await new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock()
				.add('drive', { help: 'drives on', runner: Vehicle, handler: (call) => {
					fuelled.push(call.runner.fuel);
					return { status: 'ok', verb: call.verb };
				} }))
			.withDefaultKit({ verbs: ['drive'] })
			.withWorld({ find: (id) => ({ paragraph: '', id }) })
			.addArcRunner('Cart', { create: (opts) => new Vehicle(opts) })
			.addCharacter('Mira')
			.connect();
		const cart = director.arcRunner('Cart')!;
		assert.ok(cart instanceof Vehicle);
		assert.equal((await cart.enact(parseArc('drive()', cart.verbs))).status, 'ok');
		const mira = director.character('Mira')!;
		assert.equal((await mira.enact(parseArc('drive()', mira.verbs))).status, 'failed');
		assert.deepEqual(fuelled, [12]);
		director.load(director.toJSON());
		assert.ok(director.arcRunner('Cart') instanceof Vehicle);
		director.removeArcRunner('Cart');
		assert.equal(director.arcRunner('Cart'), undefined);
		director.dispose();
	});

	it('rank tie-breaks after score', async () => {
		const order:string[] = [];
		const director = await directorOf()
			.onVerb(({ runner: character, verb }) => {
				order.push(character.id);
				return { status: 'ok', verb };
			})
			.addCharacter('Low', {
				mind: { rank: 0 },
				kit: KIT,
				identity: { role: 'Waits.' },
				goals: [{ text: 'Go to EastGate', priority: 1 }],
			})
			.addCharacter('High', {
				mind: { rank: 1 },
				kit: KIT,
				identity: { role: 'Goes first.' },
				goals: [{ text: 'Go to EastGate', priority: 1 }],
			})
			.addFake({ models: { fake: { maxParallel: 1 } } })
			.connect();
		director.tick(1);
		await waitFor(() => order.length > 0);
		assert.equal(order[0], 'High');
		director.dispose();
	});

	it('cuts off a thought of lower precedence for a higher one when every slot is busy, and thinks it again after', async () => {
		const chats:string[] = [];
		const gates:Array<()=>void> = [];
		const director = await new ArcDirector<Body>()
			.withPriorityMindQueue({ processInterval: 0 })
			.withMind({ rethinkInterval: 100 })
			.withIntervals({ watch: 0, think: 0 })
			.addFake({ chat: (req) => new Promise((resolve) => {
				chats.push(req.thread ?? '?');
				gates.push(() => resolve(WAIT_REPLY));
			}), models: { fake: { maxParallel: 1, batchWait: 0 } } })
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.onVerb(() => ({ status: 'ok', verb: 'wait' }))
			.withSenses((s) => s.add('scene', (body) => body?.paragraph))
			.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
			.addCharacter('Low', { mind: { rethinkingThreshold: 0 }, identity: { role: 'Waits.' } })
			.addCharacter('High', { mind: { rethinkingThreshold: 0, skipStart: true, precedence: 1 }, identity: { role: 'Builds.' } })
			.connect();
		director.tick(1);
		await waitFor(() => chats.length === 1);
		director.queue!.enqueueMajor('High');
		director.tick(1);
		await waitFor(() => chats.length === 2);
		assert.ok(chats[0].includes('Low') && chats[1].includes('High'), 'High takes the one slot from Low');
		gates[1]();
		for (let t = 0; t < 20 && chats.length < 3; t++) {
			director.tick(1);
			await sleep(10);
		}
		assert.ok(chats[2]?.includes('Low'), 'Low thinks again once High is done');
		gates[2]();
		director.dispose();
	});

	it('thinks by the wall clock with a Ticker, with no loop of its own', async () => {
		const director = await directorOf().addCharacter('Watcher', {
			mind: {},
			kit: KIT,
			identity: { role: 'Pays attention.' },
			goals: [{ text: 'Go to EastGate', priority: 1 }],
		}).connect();
		{
			using ticker = new Ticker(director, { interval: 0.02 });
			await waitFor(() => !!director.character('Watcher')?.mind!.lastArc, 800);
		}
		director.dispose();
	});

	it('sets verbIndex while enacting', async () => {
		const seen:number[] = [];
		const director = await new ArcDirector<Body>()
			.addFake({ chat: () => ({
				content: JSON.stringify({ steps: [{ verb: 'go_to', target: 'EastGate', then: 'always' }, { verb: 'examine', target: 'EastGate' }] }),
				toolCalls: [],
			}), models: { fake: { maxParallel: 1 } } })
			.withPriorityMindQueue({ processInterval: 0 })
			.withMind({ rethinkInterval: 0.01 })
			.withVerbs((v) => v.addStock())
			.onVerb((call) => {
				seen.push(call.runner.verbIndex);
				return { status: 'ok', verb: call.verb };
			})
			.withSenses((s) => s.add('scene', (body) => body?.paragraph))
			.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
			.addCharacter('Walker', {
				mind: {},
				kit: KIT,
				identity: { role: 'Walks then waits.' },
				goals: [{ text: 'act', priority: 1 }],
			})
			.connect();
		director.tick(1);
		await waitFor(() => seen.length >= 2);
		assert.deepEqual(seen.slice(0, 2), [0, 1]);
		director.dispose();
	});

	it('verbs.addStock can register a stock subset', async () => {
		const director = await new ArcDirector<string>()
			.withWorld(OPEN_WORLD)
			.addFake({ chat: goToNamedInteractable() })
			.withVerbs((v) => v.addStock(...STOCK_MOVE_VERBS)
				.addStock('go_to', 'wait'))
			.addCharacter('Guard', {
				mind: {},
				kit: { verbs: [...STOCK_MOVE_VERBS, 'wait'] },
				identity: { role: 'Walks.' },
			})
			.connect();
		const verbs = director.character('Guard')!.verbs;
		assert.ok(verbs.has('go_to'));
		assert.ok(verbs.has('follow'));
		assert.ok(verbs.has('wander'));
		assert.ok(verbs.has('wait'));
		assert.equal(verbs.has('pick_up'), false);
		assert.equal(verbs.has('think'), false);
		director.dispose();
	});

	it('removeVerbs drops catalog names', async () => {
		const director = await directorOf()
			.withVerbs((v) => v.remove('wander', 'follow'))
			.withDefaultKit({ verbs: ['go_to'] })
			.addCharacter('Guard', {
				mind: {},
				kit: { verbs: ['go_to'] },
				identity: { role: 'Walks.' },
			})
			.connect();
		const verbs = director.character('Guard')!.verbs;
		assert.ok(verbs.has('go_to'));
		assert.equal(verbs.has('wander'), false);
		assert.equal(verbs.has('follow'), false);
		director.withVerbs((v) => v.remove());
		assert.ok(verbs.has('go_to'));
		director.dispose();
	});

	it('refuses a character with no kit, or with a kit of no verbs', async () => {
		const build = (kit?:{ verbs:string[] }) => new ArcDirector<Body>()
			.addFake({ chat: goToNamedInteractable() })
			.withVerbs((v) => v.addStock())
			.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
			.addCharacter('Guard', { kit })
			.connect();
		await assert.rejects(build(), /'Guard' has no kit/);
		await assert.rejects(build({ verbs: [] }), /'Guard' has a kit with no verbs/);
	});

	it('withDefaultKit applies when a spec omits its kit', async () => {
		const director = await new ArcDirector<string>()
			.withWorld(OPEN_WORLD)
			.addFake({ chat: goToNamedInteractable() })
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: ['go_to'] })
			.addCharacter('Guard', {
				mind: {},
				identity: { role: 'Walks.' },
			})
			.connect();
		assert.deepEqual(
			director.character('Guard')!.activeVerbs().list().map((v) => v.name),
			['go_to'],
		);
		director.dispose();
	});

	it('kit object and callback are fetched every tick', async () => {
		const kit = { verbs: ['go_to', 'wait'] };
		const director = await directorOf()
			.addCharacter('Guard', {
				mind: {},
				identity: { role: 'Walks.' },
				kit,
			})
			.connect();
		const agent = director.character('Guard')!;
		director.tick(1);
		assert.deepEqual(agent.activeVerbs().list().map((v) => v.name), ['go_to', 'wait']);
		kit.verbs = ['wait'];
		director.tick(1);
		assert.deepEqual(agent.activeVerbs().list().map((v) => v.name), ['wait']);
		const denied = await agent.perform({ verb: 'go_to', args: { target: 'EastGate' } });
		assert.equal(denied.status === 'ok', false);
		assert.match(showNamingText(denied.reason ?? ''), /not available/);
		agent.kit = () => ({ verbs: ['go_to'] });
		const ok = await agent.perform({ verb: 'go_to', args: { target: 'EastGate' } });
		assert.equal(ok.status === 'ok', true);
		director.dispose();
	});

	it('a sense added after connect reaches every mind', async () => {
		const director = await directorOf()
			.addCharacter('Guard', {
				mind: {},
				kit: KIT,
				identity: { role: 'Walks.' },
			})
			.connect();
		const agent = director.character('Guard')!;
		assert.ok(director.senses.all.scene);
		director.withSenses((s) => s.remove('scene'));
		assert.equal(director.senses.all.scene, undefined);
		director.withSenses((s) => s.add('hall', () => 'a hall'));
		assert.ok(director.senses.all.hall);
		director.dispose();
	});

	it('verbs.addStock throws on a name that is not stock', () => {
		assert.throws(
			() => new ArcDirector().withVerbs((v) => v.addStock('fly' as 'go_to')),
			/'fly' is not in that verb table/,
		);
	});

	it('connect throws when a kit names an unregistered verb', async () => {
		const director = directorOf().withDefaultKit({ verbs: ['fly'] });
		await assert.rejects(() => director.connect(), /verb 'fly' is not registered/);
		director.dispose();
	});

	it('connect throws when a kit names an unregistered tool', async () => {
		const director = directorOf()
			.withDefaultKit({ verbs: ['go_to'], tools: ['examine'] });
		await assert.rejects(() => director.connect(), /tool 'examine' is not registered/);
		director.dispose();
	});

	it('connect throws when a kit names an unregistered sense', async () => {
		const director = directorOf()
			.withDefaultKit({ verbs: ['go_to'], senses: ['bogus'] });
		await assert.rejects(() => director.connect(), /sense 'bogus' is not registered/);
		director.dispose();
	});

	it('connect throws when a kit names see_map without a map', async () => {
		const director = directorOf()
			.withDefaultKit({ verbs: ['go_to'], tools: ['see_map'] });
		await assert.rejects(() => director.connect(), /tool 'see_map' is not registered/);
		director.dispose();
	});

	it('connects on its first tick, and tries again every 3 game seconds while the runners cannot be wired, never throwing', async () => {
		const logs:string[] = [];
		const director = directorOf()
			.onLog((entry) => logs.push(entry.message))
			.withDefaultKit({ verbs: ['fly'] })
			.addCharacter('Guard', { mind: {}, identity: { role: 'Walks.' } });
		director.tick(1);
		assert.match(logs.join('\n'), /verb 'fly' is not registered/);
		director.tick(2.5);
		assert.equal(logs.length, 1);
		director.withVerbs((v) => v.add('fly'));
		director.tick(0.5);
		await waitFor(() => director.connected);
		assert.ok(director.character('Guard'));
		director.dispose();
	});

	it('addAgent after connect throws on an unknown kit verb', async () => {
		const director = await directorOf().connect();
		assert.throws(
			() => director.addCharacter('Late', {
				mind: {},
				identity: { role: 'Walks.' },
				kit: { verbs: ['nope'] },
			}),
			/verb 'nope' is not registered \(Late\)/,
		);
		director.dispose();
	});

	it('connect accepts built-in recall and observe tools', async () => {
		const director = await directorOf()
			.withDefaultKit({ verbs: ['go_to'], tools: ['recall', 'observe'] })
			.addCharacter('Guard', {
				mind: {},
				identity: { role: 'Walks.' },
			})
			.connect();
		assert.ok(director.connected);
		director.dispose();
	});

	it('connect accepts knowledge with recall as the only lookup tool', async () => {
		const director = await directorOf()
			.addFeature(new KnowledgeFeature({ pages: [{ name: 'Tree', aliases: ['trees'], text: 'Landmark type.' }] }))
			.withDefaultKit({ verbs: ['go_to'], tools: ['recall'] })
			.addCharacter('Guard', {
				mind: {},
				identity: { role: 'Walks.' },
			})
			.connect();
		assert.ok(director.connected);
		director.dispose();
	});

	it('sight gathers what formatSight writes', async () => {
		const sight = {
			self: { id: 'Captain', point: [11.5, 10.5], facing: [0, -1] as number[] },
			ambient: 'A damp stone hall of the dungeon.',
			objects: [
				{ id: 'Alchemist', point: [11.5, 7.5], tags: ['character'], interactable: true, interesting: 1 },
				{ id: 'Bitterroot', point: [11.5, -5], tags: ['item'], interactable: true, interesting: 1 },
				{ id: 'HiddenLoot', point: [12, 10], tags: ['item'] },
			],
		};
		const director = await new ArcDirector<string>()
			.withWorld(OPEN_WORLD)
			.withPriorityMindQueue({ processInterval: 0 })
			.withMind({ rethinkInterval: 0.01 })
			.withIntervals({ watch: 0, think: 0 })
			.addFake({ chat: goToNamedInteractable() })
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.withSight({ look: () => sight })
			.addCharacter('Captain', {
				mind: {},
				kit: { verbs: ['go_to'], senses: ['sight'] },
				identity: { role: 'Pays attention.' },
			})
			.connect();
		const agent = director.character('Captain')!;
		assert.equal(String(director.senses.all.sight('Captain', agent.mind!)), formatSight(sight, { axes: Axes.Plane }));
		director.dispose();
	});

	it('sight passes its unitName to formatSight', async () => {
		const sight = {
			self: { id: 'Captain', point: [0, 0], facing: [0, -1] as number[] },
			objects: [
				{ id: 'Alchemist', point: [-4, 0], tags: ['character'], interactable: true },
			],
		};
		const director = await new ArcDirector<string>()
			.withWorld(OPEN_WORLD)
			.withPriorityMindQueue({ processInterval: 0 })
			.withMind({ rethinkInterval: 0.01 })
			.withIntervals({ watch: 0, think: 0 })
			.addFake({ chat: goToNamedInteractable() })
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.withSight({ look: () => sight }).withStringifiers({ unit: 'm' })
			.addCharacter('Captain', {
				mind: {},
				kit: { verbs: ['go_to'], senses: ['sight'] },
				identity: { role: 'Pays attention.' },
			})
			.connect();
		const agent = director.character('Captain')!;
		assert.equal(
			String(director.senses.all.sight('Captain', agent.mind!)),
			formatSight(sight, { unitName: 'm', axes: Axes.Plane }),
		);
		director.dispose();
	});

	it('getClarity drops from sight what light does not reach, but what everyone sees', async () => {
		const sight = {
			self: { id: 'Captain', point: [0, 0] },
			ambient: 'A damp stone hall of the dungeon.',
			objects: [
				{ id: 'Alchemist', point: [0, 3], tags: ['character'], interactable: true },
				{ id: 'HiddenLoot', point: [1, 0], tags: ['item'] },
				{ id: 'Bridge', point: [1, 0], tags: ['bridge'], always: true },
			],
		};
		const director = await new ArcDirector<string>()
			.withWorld({ ...OPEN_WORLD, geometry: { ...OPEN_WORLD.geometry!, getClarity: (what, from, to) => (what === 'light' && to[0] === 1 ? 0 : 1) } })
			.withPriorityMindQueue({ processInterval: 0 })
			.withMind({ rethinkInterval: 0.01 })
			.withIntervals({ watch: 0, think: 0 })
			.addFake({ chat: goToNamedInteractable() })
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.withSight({ look: () => sight })
			.addCharacter('Captain', {
				mind: {},
				kit: { verbs: ['go_to'], senses: ['sight'] },
				identity: { role: 'Pays attention.' },
			})
			.connect();
		const text = String(director.senses.all.sight('Captain', director.character('Captain')!.mind!));
		assert.equal(text.includes('Alchemist'), true);
		assert.equal(text.includes('HiddenLoot'), false);
		assert.equal(text.includes('Bridge'), true);
		director.dispose();
	});

	it('sees by its own medium, casting once and asking getClarity only on a hit, and names what it sees knowing where it is', async () => {
		const sight = {
			self: { id: 'Captain', point: [0, 0], facing: [1, 0] },
			objects: [
				{ id: 'Alchemist', point: [0, 3], facing: [0, 1], tags: ['character'], clarity: 0.5 },
				{ id: 'Loot', point: [1, 0], tags: ['item'] },
				{ id: 'Crate', point: [2, 0], tags: ['item'] },
			],
		};
		const asked:string[] = [];
		const named = new Map<string, NameTarget>();
		const director = await new ArcDirector<string>()
			.withWorld({
				...OPEN_WORLD,
				geometry: {
					...OPEN_WORLD.geometry!,
					castRay: (what, a, b) => (b[0] > 0 ? { distance: 0.5, what } : undefined),
					getClarity: (what, a, b, hit) => {
						asked.push(`${what} ${b.join(',')} ${hit?.distance}`);
						return what === 'xray' || b[0] === 1 ? 1 : 0;
					},
				},
			})
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.addFake({ chat: goToNamedInteractable() })
			.withSight({ look: () => sight, medium: (id) => (id === 'Seer' ? 'xray' : 'light') })
			.withNames((observer, target) => {
				named.set(target.id, target);
				return target.id;
			})
			.addCharacter('Captain', { mind: {}, kit: { verbs: ['go_to'], senses: ['sight'] } })
			.addCharacter('Seer', { mind: {}, kit: { verbs: ['go_to'], senses: ['sight'] } })
			.connect();
		const see = (id:string):string => String(director.senses.all.sight(id, director.character(id)!.mind!));
		const captain = see('Captain');
		assert.deepEqual([captain.includes('Alchemist'), captain.includes('Loot'), captain.includes('Crate')], [true, true, false]);
		assert.deepEqual(asked, ['light 1,0 0.5', 'light 2,0 0.5']);
		assert.equal(see('Seer').includes('Crate'), true);
		// Facing east, it sees the Alchemist face south: to its right, which at rest (facing -Z) is +X.
		assert.deepEqual(named.get('Alchemist')?.sighting, { distance: 3, clarity: 0.5, facing: [1, 0], bearing: Bearing.Right });
		director.dispose();
	});

	it('inventory gathers what formatInventory writes', async () => {
		const bag = {
			worn: {
				head: { id: 'Helmet', type: 'Helmet' },
				torso: { id: 'Tunic', type: 'Tunic' },
				feet: { id: 'Boots', type: 'Boots' },
				back: { id: 'Pack', type: 'TravelersPack' },
				'hands.left.held': { id: 'Torch', type: 'Torch' },
			},
			purse: 22,
			pockets: [{ id: 'CottageKey', type: 'CottageKey' }],
			pack: { name: 'TravelersPack', items: [{ id: 'GoldCoin', type: 'GoldCoin' }, { id: 'ChestKey', type: 'ChestKey' }] },
		};
		const director = await new ArcDirector<string>()
			.withWorld({ ...OPEN_WORLD, getInventory: () => bag })
			.withPriorityMindQueue({ processInterval: 0 })
			.withMind({ rethinkInterval: 0.01 })
			.withIntervals({ watch: 0, think: 0 })
			.addFake({ chat: goToNamedInteractable() })
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.addCharacter('Captain', {
				mind: {},
				kit: { verbs: ['go_to'], senses: ['carrying'] },
				identity: { role: 'Pays attention.' },
			})
			.connect();
		assert.equal(
			String(director.senses.all.carrying('Captain', director.character('Captain')!.mind!)),
			formatInventory(bag),
		);
		director.dispose();
	});

	it('a world event does not wake a mind that skips major events', async () => {
		const chats:string[] = [];
		const director = await new ArcDirector<string>()
			.withWorld(OPEN_WORLD)
			.withPriorityMindQueue({ processInterval: 0 })
			.withMind({ rethinkInterval: 0.01 })
			.withIntervals({ watch: 0, think: 0 })
			.addFake({ chat: (req) => {
				chats.push(req.thread ?? '?');
				return Promise.resolve(WAIT_REPLY);
			} })
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.addCharacter('Guard', {
				mind: { rethinkingThreshold: 0, skipMajor: true, skipStart: true },
				kit: KIT,
				identity: { role: 'Waits.' },
			})
			.connect();
		director.pushEvent({ kind: 'Opened', text: 'A door opens', tags: ['door'], major: true, timestamp: 1 });
		director.tick(1);
		await sleep(20);
		assert.deepEqual(chats, []);
		director.dispose();
	});

	it('injects hasHeard from pending HeardSpeech, not from the world', async () => {
		const director = await new ArcDirector<string>()
			.withWorld(OPEN_WORLD)
			.withPriorityMindQueue({ processInterval: 0 })
			.withMind({ rethinkInterval: 0.01 })
			.withIntervals({ watch: 0, think: 0 })
			.addFake({ chat: goToNamedInteractable() })
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.addCharacter('Guard', {
				mind: { rethinkingThreshold: 0 },
				kit: KIT,
				identity: { role: 'Listens.' },
				goals: [{ text: 'Go to EastGate', priority: 1 }],
				watches: { heard: 'hasHeard' },
			})
			.connect();
		director.tick(1);
		assert.equal(director.character('Guard')?.mind!.lastArc, undefined);
		director.character('Guard')!.mind!.pushEvent({
			kind: 'HeardSpeech',
			text: 'hey',
			tags: ['speech'],
			major: true,
			timestamp: 1,
		});
		director.tick(1);
		await waitFor(() => !!director.character('Guard')?.mind!.lastArc);
		director.dispose();
	});

	it('holds a new thought while another generation is still in flight, until the model is idle', async () => {
		const { director, chats, gates } = await gatedTrio(20);
		const queue = director.queue!;
		director.tick(1);
		await waitFor(() => chats.length === 2);
		assert.equal(queue.inFlight, 3, 'the third waits for a slot');
		gates.shift()!();
		await waitFor(() => queue.inFlight === 2);
		await sleep(20);
		assert.equal(chats.includes('Charlie'), false, 'held while the other still generates');
		gates.shift()!();
		await waitFor(() => chats.includes('Charlie'));
		gates.shift()!();
		await waitFor(() => queue.inFlight === 0);
		director.dispose();
	});

	it('fills a free slot at once when batchWait is 0', async () => {
		const { director, chats, gates } = await gatedTrio(0);
		const queue = director.queue!;
		director.tick(1);
		await waitFor(() => chats.length === 2);
		assert.equal(chats.includes('Charlie'), false);
		gates.shift()!();
		await waitFor(() => chats.includes('Charlie'));
		assert.equal(chats.length, 3);
		for (const release of [...gates]) {
			release();
		}
		await waitFor(() => queue.inFlight === 0);
		director.dispose();
	});

	it('starts a waiting thought after batchWait even if someone is still generating', async () => {
		const { director, chats, gates } = await gatedTrio(0.05);
		const queue = director.queue!;
		director.tick(1);
		await waitFor(() => chats.length === 2);
		gates.shift()!();
		await sleep(10);
		assert.equal(chats.includes('Charlie'), false);
		await waitFor(() => chats.includes('Charlie'));
		assert.equal(queue.inFlight, 2);
		for (const release of [...gates]) {
			release();
		}
		await waitFor(() => queue.inFlight === 0);
		director.dispose();
	});

	it('solo pinned law runs with no live arc', async () => {
		const seen:string[] = [];
		const director = await new ArcDirector<Body>()
			.addFake({ chat: () => ({
				content: JSON.stringify({ steps: [{ verb: 'wait' }] }),
				toolCalls: [],
			}), models: { fake: { maxParallel: 1 } } })
			.withPriorityMindQueue({ processInterval: 0 })
			.withMind({ rethinkInterval: 100 })
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.onVerb((call) => {
				seen.push(call.verb);
				return { status: 'ok', verb: call.verb };
			})
			.withSenses((s) => s.add('scene', (body) => body?.paragraph))
			.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
			.addCharacter('BridgeKeeper', {
				mind: { rethinkingThreshold: 0 },
				kit: KIT,
				identity: { role: 'Works the sluice.' },
				laws: [{
					name: 'sluice',
					watch: '1 > 0',
					arc: 'go_to(EastGate)',
					pinned: true,
				}],
			})
			.connect();
		director.tick(1);
		await waitFor(() => seen.includes('go_to'));
		director.dispose();
	});

	it('runs laws while its model is still loading, and tries the server again when connected again', async () => {
		const seen:string[] = [];
		let asked = 0;
		let open!:()=>void;
		let gate = new Promise<void>((resolve) => {
			open = resolve;
		});
		const director = new ArcDirector<Body>()
			.addLMStudio({
				baseURL: 'http://127.0.0.1:9/v1',
				fetch: async () => {
					asked += 1;
					await gate;
					return new Response('down', { status: 500 });
				},
			})
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.onVerb((call) => {
				seen.push(call.verb);
				return { status: 'ok', verb: call.verb };
			})
			.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
			.addCharacter('BridgeKeeper', {
				mind: { rethinkingThreshold: 0 },
				kit: KIT,
				identity: { role: 'Works the sluice.' },
				laws: [{ name: 'sluice', watch: '1 > 0', arc: 'go_to(EastGate)' }],
			});
		const starting = director.connect();
		await waitFor(() => asked > 0);
		assert.equal(director.connected, false, 'not connected before the server answers');
		director.tick(1);
		await waitFor(() => seen.includes('go_to'));
		open();
		await assert.rejects(starting);
		const before = asked;
		gate = Promise.resolve();
		await assert.rejects(director.connect());
		assert.ok(asked > before, 'connected again, it asks the server again');
		director.dispose();
	});
});

describe('load', () => {
	const keeper = ():CharacterSpec<string> => ({
		mind: { rethinkingThreshold: 0 },
		kit: KIT,
		identity: { traits: ['stubborn'] },
		goals: [{ text: 'Lower BridgeLever when paid.', priority: 2 }],
		laws: [{ name: 'sluice', watch: '1 > 2', arc: 'go_to(EastGate)', pinned: true }],
	});
	// No think of its own runs: an Arc's end would queue one, whose wait() would follow the program restored.
	const director = () => new ArcDirector<string>()
		.withWorld(OPEN_WORLD)
		.addFake({ chat: () => WAIT_REPLY })
		.withPriorityMindQueue({ mayThink: () => false })
		.withVerbs((v) => v.addStock())
		.addCharacter('BridgeKeeper', keeper());

	it('keeps agents restored before wiring, and a solo agent with laws stays solo', async () => {
		const first = await director().connect();
		const was = first.character('BridgeKeeper')!;
		was.persona.goals = [{ text: 'Rest. The bridge is down.', priority: 1 }];
		await was.mind!.memory.remember('Forager paid the bridge fee.', ['Forager'], 1);
		const saved = JSON.parse(JSON.stringify(first.toJSON()));
		first.dispose();

		const next = director();
		next.load(saved);
		await next.connect();
		const agent = next.character('BridgeKeeper')!;
		assert.equal(agent.collective, undefined);
		assert.deepEqual(agent.persona.goals, [{ text: 'Rest. The bridge is down.', priority: 1 }]);
		assert.ok(agent.persona.memory.all().some((m) => m.text === 'Forager paid the bridge fee.'));
		assert.deepEqual(agent.laws.map((l) => l.name), ['sluice']);
		next.dispose();
	});

	it('keeps the time, so every time in the save means the same moment after a load', async () => {
		const first = await director().connect();
		first.tick(100);
		await first.character('BridgeKeeper')!.mind!.thinkNow({ enact: false });
		first.tick(10);
		const saved = JSON.parse(JSON.stringify(first.toJSON()));
		first.dispose();

		const next = director();
		next.load(saved);
		assert.equal(next.time, 110);
		next.tick(5);
		assert.deepEqual(next.evaluate('BridgeKeeper', 'prev.secondsAgo').value, { kind: 'number', value: 15 }, 'thought at 100, now 115');
		next.dispose();
	});

	it('goes on with a program saved as it ran: what was left of its wait, then the rest', async () => {
		const first = await director().connect();
		const keeper = first.character('BridgeKeeper')!;
		void keeper.enact(parseArcText('wait(seconds=30) ; go_to(EastGate)', first.verbs));
		for (let t = 0; t < 10; t++) {
			first.tick(1);
			await sleep(0);
		}
		const saved = JSON.parse(JSON.stringify(first.toJSON()));
		first.dispose();

		const next = director();
		next.load(saved);
		await next.connect();
		const agent = next.character('BridgeKeeper')!;
		const verbAt = async (seconds:number):Promise<string> => {
			for (let t = 0; t < seconds; t++) {
				next.tick(1);
				await sleep(0);
			}
			return agent.lastStep?.verb ?? '';
		};
		assert.equal(await verbAt(15), 'wait', 'still waiting, 25 s in');
		assert.equal(await verbAt(10), 'go_to', 'done waiting at 30 s, not 40');
		next.dispose();
	});
});

describe('a reply merged into the program under way', () => {
	const setup = async ():Promise<{ director:ArcDirector<string>; keeper:Character<string>; at:(seconds:number)=>Promise<string> }> => {
		// Only the programs enacted here run: an Arc's end would queue a thought, whose wait() would follow them.
		const director = await new ArcDirector<string>()
			.withWorld(OPEN_WORLD)
			.addFake({ chat: () => WAIT_REPLY })
			.withPriorityMindQueue({ mayThink: () => false })
			.withVerbs((v) => v.addStock())
			.addCharacter('Keeper', { mind: { rethinkingThreshold: 0 }, kit: KIT })
			.connect();
		const keeper = director.character('Keeper')!;
		const at = async (seconds:number):Promise<string> => {
			while (director.time < seconds) {
				director.tick(1);
				await sleep(0);
			}
			return keeper.lastStep ? formatStep(keeper.lastStep) : '';
		};
		return { director, keeper, at };
	};
	const arc = (text:string, director:ArcDirector<string>):Arc => parseArcText(text, director.verbs);

	it('keeps the step running when the reply starts there, and takes its new rest', async () => {
		const { director, keeper, at } = await setup();
		void keeper.enact(arc('wait(seconds=30) ; examine(Well)', director));
		await at(10);
		void keeper.enact(arc('wait(seconds=30) ; examine(Gate)', director));
		assert.equal(await at(32), 'examine(target=Gate)', 'the wait was not begun again at 10 s');
		director.dispose();
	});

	it('runs a free step beside it, and changes nothing when the rest is the program restated', async () => {
		const { director, keeper, at } = await setup();
		void keeper.enact(arc('wait(seconds=30) ; examine(Well)', director));
		await at(10);
		void keeper.enact(arc('remember("the Well is old") ; wait(seconds=30) ; examine(Well)', director));
		await at(12);
		assert.ok(keeper.persona.memory.all().some((m) => m.text === 'the Well is old'));
		assert.equal(await at(32), 'examine(target=Well)');
		director.dispose();
	});

	it('logs a free step beside it that throws, and fails only that step', async () => {
		const { director, keeper, at } = await setup();
		class Jam extends lib.Feature<string> {
			public override stepStarts(by:unknown, step:{ verb:string }):void {
				if (step.verb === 'remember') {
					throw new Error('jammed');
				}
			}
		}
		const logged:string[] = [];
		director.addFeature(new Jam()).onLog((entry) => (entry.error ? logged.push(entry.message) : undefined));
		void keeper.enact(arc('wait(seconds=30) ; examine(Well)', director));
		await at(10);
		void keeper.enact(arc('remember("the Well is old") ; wait(seconds=30) ; examine(Well)', director));
		await at(12);
		assert.ok(logged.some((message) => message.startsWith('remember threw: Error: jammed')), logged.join('\n'));
		assert.equal(await at(32), 'examine(target=Well)');
		director.dispose();
	});

	it('replaces it with a reply that starts elsewhere', async () => {
		const { director, keeper, at } = await setup();
		void keeper.enact(arc('wait(seconds=30) ; examine(Well)', director));
		await at(10);
		void keeper.enact(arc('examine(Gate)', director));
		assert.equal(await at(12), 'examine(target=Gate)');
		director.dispose();
	});

	/** A player whose host follows until stopped, and the steps it was asked for, with their target or text. */
	const hosted = async ():Promise<{ director:ArcDirector<Body>; player:Character<Body>; calls:string[]; tick:(n:number)=>Promise<void>; reply:(text:string)=>Promise<ArcResult> }> => {
		const calls:string[] = [];
		const director = await new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: [...STOCK_VERBS] })
			.onVerb((call) => {
				calls.push(`${call.verb} ${String(call.args.target ?? call.args.text ?? '')}`);
				return call.verb === 'follow' || call.verb === 'wander' ? call.wait(1000) : { status: call.args.text === 'Fail' ? 'failed' : 'ok', verb: call.verb };
			})
			.withWorld({ find: (id) => ({ paragraph: scene(), id }), getThings: () => ['Tom'], getTags: () => ['character'] })
			.addCharacter('Player')
			.connect();
		const player = director.character('Player')!;
		const tick = async (n:number):Promise<void> => {
			for (let i = 0; i < n; i++) {
				director.tick(1);
				await sleep(5);
			}
		};
		const reply = (text:string):Promise<ArcResult> => player.enact(parseArc(text, player.activeVerbs()), undefined, undefined, Meet.Append);
		return { director, player, calls, tick, reply };
	};

	it('adds a reply that starts elsewhere after the program: a follow under way stops for it at once', async () => {
		const { director, player, calls, tick, reply } = await hosted();
		void player.enact(parseArc('follow(Tom)', player.activeVerbs()));
		await tick(2);
		assert.equal((await reply('go_to(Gate)')).status, 'ok', 'it goes in at once');
		await tick(2);
		assert.deepEqual(calls, ['follow Tom', 'go_to Gate']);
		assert.equal(player.liveArc, false, 'the follow ended done, and the program with the steps added');
		director.dispose();
	});

	it('adds a reply after a loop that never ends: it ends its round, then the reply runs', async () => {
		const { director, calls, tick, reply, player } = await hosted();
		void player.enact(parseArc('loop {\n\tgo_to(Well)\n\twait(seconds=3)\n\tgo_to(Gate)\n}', player.activeVerbs()));
		await tick(2);
		await reply('examine(Tom)');
		await tick(6);
		assert.deepEqual(calls, ['go_to Well', 'go_to Gate', 'examine Tom'], 'no second round');
		director.dispose();
	});

	it('aligns on a step\'s work, not its chatter: a new while part that needs no body runs beside the follow', async () => {
		const { director, calls, tick, reply, player } = await hosted();
		void player.enact(parseArc('follow(Tom) while say("A")', player.activeVerbs()));
		await tick(2);
		await reply('follow(Tom) while say("B")');
		await tick(2);
		assert.deepEqual([...calls].sort(), ['follow Tom', 'say A', 'say B'], 'the follow was never begun again');
		assert.equal(player.liveArc, true, 'and it goes on');
		director.dispose();
	});

	const verbsOf = (player:Character<Body>):string[] => (player.arc ?? []).map((step) => step.verb);

	it('plays a line right after the step under way it restates at once: the follow goes on', async () => {
		const { director, calls, tick, reply, player } = await hosted();
		void player.enact(parseArc('follow(Tom, within=100)', player.activeVerbs()));
		await tick(2);
		await reply('follow(Tom, within=100) && say("Torches")');
		await tick(1);
		assert.deepEqual(calls, ['follow Tom', 'say Torches']);
		assert.deepEqual(verbsOf(player), ['follow']);
		director.dispose();
	});

	it('merges a reply restating the step under way with a line on it: one step, the line now, then the rest', async () => {
		const { director, calls, tick, reply, player } = await hosted();
		void player.enact(parseArc('wander(seconds=100)', player.activeVerbs()));
		await tick(2);
		await reply('wander(seconds=100) while say("Cold") && wait(seconds=1)');
		await tick(1);
		assert.deepEqual(calls, ['wander ', 'say Cold']);
		assert.deepEqual(verbsOf(player), ['wander', 'wait']);
		director.dispose();
	});

	it('merges a reply starting at a later step of the program: the step under way and its line wait their turn', async () => {
		const { director, calls, tick, reply, player } = await hosted();
		void player.enact(parseArc('wander(seconds=100) && go_to(Well)', player.activeVerbs()));
		await tick(2);
		await reply('go_to(Well) while say("Cold") && wait(seconds=1)');
		await tick(1);
		assert.deepEqual(calls, ['wander ']);
		assert.deepEqual(player.arc?.map((step) => formatStep(step)), ['wander(seconds=100)', 'go_to(target=Well) while say(text=Cold)', 'wait(seconds=1)']);
		director.dispose();
	});

	it('changes nothing for a reply that is what remains from the step it is on inside a loop: the loop goes round again', async () => {
		const { director, calls, tick, reply, player } = await hosted();
		void player.enact(parseArc('loop {\n\tgo_to(Well)\n\twait(seconds=3)\n\tgo_to(Gate)\n}', player.activeVerbs()));
		await tick(2);
		await reply('wait(seconds=3) ; go_to(Gate)');
		await tick(6);
		assert.deepEqual(calls.slice(0, 3), ['go_to Well', 'go_to Gate', 'go_to Well'], 'a second round');
		assert.deepEqual(verbsOf(player), ['loop'], 'nothing added after it');
		director.dispose();
	});

	it('adds a reply whose first step needs the body in full: its line comes after that step', async () => {
		const { director, calls, tick, reply, player } = await hosted();
		void player.enact(parseArc('follow(Tom)', player.activeVerbs()));
		await tick(2);
		await reply('go_to(Gate) && say("Here")');
		await tick(2);
		assert.deepEqual(calls, ['follow Tom', 'go_to Gate', 'say Here']);
		director.dispose();
	});

	it('meets a streamed reply the same way', async () => {
		const { director, calls, tick, player } = await hosted();
		const streamed = async (text:string):Promise<void> => {
			const steps = parseArc(text, player.activeVerbs());
			const stream = player.stream();
			for (let j = 1; j <= steps.length; j++) {
				stream.update(steps.slice(0, j));
			}
			const rest = stream.finish(steps);
			await (Array.isArray(rest) ? player.enact(rest, undefined, undefined, Meet.Append) : rest);
		};
		void player.enact(parseArc('follow(Tom, within=100)', player.activeVerbs()));
		await tick(2);
		await streamed('follow(Tom, within=100) && say("Torches")');
		await tick(1);
		assert.deepEqual(calls, ['follow Tom', 'say Torches'], 'the line at once, the follow never begun again');
		void player.enact(parseArc('wander(seconds=100) && go_to(Well)', player.activeVerbs()), undefined, undefined, Meet.Replace);
		await tick(2);
		await streamed('go_to(Well) while say("Cold") && wait(seconds=1)');
		assert.deepEqual(verbsOf(player), ['wander', 'go_to', 'wait'], 'one go_to');
		director.dispose();
	});

	it('runs a streamed reply\'s free steps one after another, joined as written: what && ties to a failed step is skipped', async () => {
		const { director, calls, tick, player } = await hosted();
		void player.enact(parseArc('follow(Tom, within=100)', player.activeVerbs()));
		await tick(2);
		const steps = parseArc('say("Fail") && say("Skipped") && say("Skipped too") ; say("After") || say("Not needed")', player.activeVerbs());
		const stream = player.stream();
		for (let j = 1; j <= steps.length; j++) {
			stream.update(steps.slice(0, j));
		}
		stream.finish(steps);
		await tick(3);
		assert.deepEqual(calls, ['follow Tom', 'say Fail', 'say After']);
		director.dispose();
	});

	it('joins the steps of a streamed reply as written however late each comes, in a program of its own, as the whole reply is', async () => {
		const replies:[string, string[]][] = [
			['say("Fail") && say("B") && say("C") && say("D")', ['say Fail']],
			['say("Fail") && say("B") && say("C") ; say("D") && say("E")', ['say Fail', 'say D', 'say E']],
			['say("Fail") && say("B") || say("C") && say("D")', ['say Fail', 'say C', 'say D']],
			['say("A") || say("B") || say("C") ; say("D")', ['say A', 'say D']],
			['say("Fail") ; say("B") ; say("C")', ['say Fail', 'say B', 'say C']],
		];
		for (const [text, said] of replies) {
			for (const way of ['whole', 'streamed', 'cut short'] as const) {
				const { director, calls, tick, player } = await hosted();
				const steps = parseArc(text, player.activeVerbs());
				let ended = false;
				const stream = player.stream();
				for (let j = 1; way !== 'whole' && j <= steps.length; j++) {
					// The last step's join is not written yet.
					stream.update(steps.slice(0, j).map((step, i) => (i === j - 1 ? { ...step, then: undefined } : step)));
					await tick(1);
				}
				const rest = stream.finish(way === 'cut short' ? [] : steps);
				void (Array.isArray(rest) ? player.enact(rest) : rest).then(() => {
					ended = true;
				});
				await tick(6);
				assert.deepEqual([calls, ended, player.busy], [said, true, false], `${way}: ${text}`);
				director.dispose();
			}
		}
	});

	it('drops the program at once for a streamed instead, a free step before it said beside, the steps after it following', async () => {
		const { director, calls, tick, player } = await hosted();
		void player.enact(parseArc('follow(Tom, within=100) && go_to(Well)', player.activeVerbs()));
		await tick(2);
		const steps = parseArc('say("Change of plan") ; instead {\n\tgo_to(Gate)\n}\nwait(seconds=1)', player.verbs);
		const stream = player.stream();
		stream.update(steps.slice(0, 2));
		await tick(1);
		assert.deepEqual(calls, ['follow Tom', 'say Change of plan', 'go_to Gate'], 'the follow stopped as instead was written');
		assert.deepEqual(verbsOf(player), ['go_to']);
		stream.update(steps);
		const ran = stream.finish(steps);
		assert.ok(!Array.isArray(ran), 'nothing left for the reply\'s end');
		assert.deepEqual(verbsOf(player), ['go_to', 'wait']);
		await tick(3);
		assert.equal((await ran).status, 'ok');
		assert.equal(calls.includes('go_to Well'), false, 'the program it ran is gone');
		director.dispose();
	});
});

describe('regions', () => {
	const at:{ [id:string]:number[] } = {};
	const director = () => new ArcDirector<string>()
		.withWorld({ ...OPEN_WORLD, geometry: { axes: Axes.Plane, getPose: (id) => ({ point: at[id] }) } })
		.addFake({ chat: () => WAIT_REPLY })
		.withVerbs((v) => v.addStock())
		.addCharacter('Keeper', { mind: { rethinkingThreshold: 0 }, kit: KIT })
		.addCollective('Hive', { mind: { rethinkingThreshold: 0 }, kit: KIT, characters: { Tom: { kit: KIT } } });
	// What its mind reads, as a prompt pins it.
	const pinned = (d:ArcDirector<string>, id:string) => (d.character(id) ?? d.collective(id))!.mind!.memory.pinned()
		.filter((m) => m.tags.includes('region')).map((m) => m.text);

	it('pins its memory while a character is inside, and runs enter, stay and exit', async () => {
		at.Keeper = [0, 0];
		at.Tom = [9, 9];
		const calls:string[] = [];
		const d = await director().addRegions({ Crypt: {
			from: [-1, -1],
			to: [1, 1],
			memory: 'This room smells putrid.',
			onEnter: (id) => calls.push(`enter ${id}`),
			onStay: (id, stayed, dt) => calls.push(`stay ${id} ${stayed} ${dt}`),
			onExit: (id, stayed) => calls.push(`exit ${id} after ${stayed}`),
		} }).connect();
		d.tick(1);
		d.tick(1);
		assert.deepEqual(pinned(d, 'Keeper'), ['This room smells putrid.']);
		at.Keeper = [5, 0];
		at.Tom = [0.5, 0];
		d.tick(1);
		assert.deepEqual(pinned(d, 'Keeper'), []);
		assert.deepEqual(pinned(d, 'Hive'), ['Tom: This room smells putrid.']);
		assert.deepEqual(calls, ['enter Keeper', 'stay Keeper 1 1', 'exit Keeper after 2', 'enter Tom']);
		d.getRegions()!.remove('Crypt');
		assert.deepEqual(pinned(d, 'Hive'), []);
		assert.deepEqual(calls.at(-1), 'exit Tom after 0');
		d.dispose();
	});

	it('a ball holds what is within its radius', async () => {
		at.Keeper = [3, 4];
		at.Tom = [3, 4.1];
		const d = await director().addRegions({ Pool: { center: [0, 0], radius: 5, memory: 'Cold water laps at your boots.' } }).connect();
		d.tick(1);
		assert.deepEqual(pinned(d, 'Keeper'), ['Cold water laps at your boots.']);
		assert.deepEqual(pinned(d, 'Hive'), []);
		d.dispose();
	});

	it('on a thing holds whoever is in it, held by it or within its shape, and with a radius is a ball that goes where it goes', async () => {
		Object.assign(at, { Keeper: [0, 0], Tom: [9, 9], Hut: [10, 10], Cart: [20, 0], Lantern: [0, 0] });
		const held:{ [id:string]:string } = {};
		const d = await director()
			.withWorld({ ...OPEN_WORLD, geometry: { axes: Axes.Plane, getPose: (id) => (at[id] ? { point: at[id] } : undefined), getShapes: (id) => (id === 'Hut' ? [{ type: 'box', extent: [4, 4] }] : undefined) }, transfers: { ...OPEN_WORLD.transfers!, getHolder: (id) => held[id] } })
			.addRegions({ Hut: { on: 'Hut', memory: 'Snug.' }, Cart: { on: 'Cart', memory: 'Bumpy.' }, Glow: { on: 'Lantern', radius: 2, memory: 'Lit.' } })
			.connect();
		d.tick(1);
		assert.deepEqual([pinned(d, 'Keeper'), pinned(d, 'Hive')], [['Lit.'], ['Tom: Snug.']]);
		held.Keeper = 'Cart';
		at.Lantern = [9, 9];
		d.tick(1);
		assert.deepEqual([pinned(d, 'Keeper'), pinned(d, 'Hive').sort()], [['Bumpy.'], ['Tom: Lit.', 'Tom: Snug.']]);
		d.dispose();
	});

	it('who keeps everyone else out, and one it stops holding for leaves', async () => {
		at.Keeper = [0, 0];
		at.Tom = [0, 0];
		const calls:string[] = [];
		let cursed = new Set(['Keeper']);
		const d = await director().addRegions({ Crypt: {
			from: [-1, -1],
			to: [1, 1],
			memory: 'This is our lair.',
			who: (id) => id !== undefined && cursed.has(id),
			onEnter: (id) => calls.push(`enter ${id}`),
			onExit: (id) => calls.push(`exit ${id}`),
		} }).connect();
		d.tick(1);
		assert.deepEqual(pinned(d, 'Keeper'), ['This is our lair.']);
		assert.deepEqual(pinned(d, 'Hive'), []);
		cursed = new Set(['Tom']);
		d.tick(1);
		assert.deepEqual(pinned(d, 'Keeper'), []);
		assert.deepEqual(pinned(d, 'Hive'), ['Tom: This is our lair.']);
		assert.deepEqual(calls, ['enter Keeper', 'exit Keeper', 'enter Tom']);
		d.dispose();
	});

	it('a memory getter is read once per tick, and its line follows it while they stay', async () => {
		at.Keeper = [0, 0];
		at.Tom = [9, 9];
		let reads = 0;
		let torches = 'The torches burn bright.';
		const d = await director().addRegions({ Hall: {
			from: [-1, -1],
			to: [1, 1],
			get memory() {
				reads++;
				return torches;
			},
		} }).connect();
		d.tick(1);
		assert.equal(reads, 1);
		assert.deepEqual(pinned(d, 'Keeper'), ['The torches burn bright.']);
		torches = 'The torches are burning low.';
		d.tick(1);
		assert.equal(reads, 2);
		assert.deepEqual(pinned(d, 'Keeper'), ['The torches are burning low.']);
		torches = '';
		d.tick(1);
		assert.deepEqual(pinned(d, 'Keeper'), []);
		torches = 'Dark.';
		d.tick(1);
		assert.deepEqual(pinned(d, 'Keeper'), ['Dark.']);
		d.dispose();
	});

	it('a memory function is called with the character id', async () => {
		at.Keeper = [0, 0];
		at.Tom = [0, 0];
		const d = await director().addRegions({ Hall: { from: [-1, -1], to: [1, 1], memory: (id) => (id === 'Tom' ? 'My old cell.' : undefined) } }).connect();
		d.tick(1);
		assert.deepEqual(pinned(d, 'Keeper'), []);
		assert.deepEqual(pinned(d, 'Hive'), ['Tom\'s old cell.'], 'a note in "my" is its character\'s');
		d.dispose();
	});

	it('until removes the region once it holds, and everyone in it leaves', async () => {
		at.Keeper = [0, 0];
		at.Tom = [9, 9];
		const calls:string[] = [];
		let kingDead = false;
		const d = await director().addRegions({ Throne: {
			from: [-1, -1],
			to: [1, 1],
			memory: 'The king watches from his throne.',
			until: () => kingDead,
			onExit: (id) => calls.push(`exit ${id}`),
		} }).connect();
		d.tick(1);
		assert.deepEqual(pinned(d, 'Keeper'), ['The king watches from his throne.']);
		kingDead = true;
		d.tick(1);
		assert.deepEqual(pinned(d, 'Keeper'), []);
		assert.deepEqual(calls, ['exit Keeper']);
		kingDead = false;
		d.tick(1);
		assert.deepEqual(pinned(d, 'Keeper'), [], 'gone for good');
		d.dispose();
	});

	it('who as a watch holds as each character sees the world', async () => {
		at.Keeper = [0, 0];
		at.Tom = [0, 0];
		const d = await director()
			.withWorld({ ...OPEN_WORLD, geometry: { axes: Axes.Plane, getPose: (id) => ({ point: at[id] }) }, getTags: (id) => (id === 'Tom' ? ['Undead'] : []) })
			.addRegions({ Crypt: { from: [-1, -1], to: [1, 1], memory: 'This is our lair.', who: 'me is "Undead"' } })
			.connect();
		d.tick(1);
		assert.deepEqual(pinned(d, 'Keeper'), []);
		assert.deepEqual(pinned(d, 'Hive'), ['Tom: This is our lair.']);
		d.dispose();
	});

	it('many regions sweep for who to test, and still see who enters and leaves', async () => {
		at.Keeper = [12, 2];
		at.Tom = [100, 0];
		const calls:string[] = [];
		// Enough regions × characters that the check sweeps.
		const rooms = range(1000).map((i):[string, RegionSpec<string>] => [`Room${i}`, {
			from: [i * 10, 0],
			to: [i * 10 + 5, 5],
			memory: `In Room${i}.`,
			onEnter: (id) => calls.push(`enter ${id} Room${i}`),
			onExit: (id) => calls.push(`exit ${id} Room${i}`),
		}]);
		const d = await director()
			.addRegions({ ...Object.fromEntries(rooms), Pool: { center: [52, 9], radius: 1, memory: 'In the Pool.' } })
			.connect();
		d.tick(1);
		assert.deepEqual(pinned(d, 'Keeper'), ['In Room1.']);
		assert.deepEqual(pinned(d, 'Hive'), ['Tom: In Room10.']);
		at.Keeper = [52, 9];
		at.Tom = [2, 2];
		d.tick(1);
		assert.deepEqual(pinned(d, 'Keeper'), ['In the Pool.']);
		assert.deepEqual(pinned(d, 'Hive'), ['Tom: In Room0.']);
		assert.deepEqual(calls, ['enter Keeper Room1', 'enter Tom Room10', 'enter Tom Room0', 'exit Keeper Room1', 'exit Tom Room10']);
		d.dispose();
	});

	it('a save neither doubles a region memory nor keeps one for a character now outside', async () => {
		at.Keeper = [0, 0];
		at.Tom = [0, 0];
		const region = { from: [-1, -1], to: [1, 1], memory: 'This room smells putrid.' };
		const first = await director().connect();
		first.addRegions({ Crypt: region });
		first.tick(1);
		const saved = JSON.parse(JSON.stringify(first.toJSON()));
		first.dispose();

		at.Tom = [5, 5];
		const next = director().addRegions({ Crypt: region });
		next.load(saved);
		await next.connect();
		assert.deepEqual(pinned(next, 'Hive'), ['Tom: This room smells putrid.']);
		next.tick(2);
		assert.deepEqual(pinned(next, 'Keeper'), ['This room smells putrid.']);
		assert.deepEqual(pinned(next, 'Hive'), []);
		next.dispose();
	});

	it('a gamemaster tells whoever is round a thing what it is like there, by region, only those its who picks, until unregion; journaled and told again on load', async () => {
		Object.assign(at, { Keeper: [0, 0], Tom: [9, 9], Altar: [1, 0] });
		const told = async () => {
			const d = await new ArcDirector<string>()
				.withWorld({ ...OPEN_WORLD, geometry: { axes: Axes.Plane, getPose: (id) => (at[id] ? { point: at[id] } : undefined) } })
				.addFake({ chat: () => WAIT_REPLY })
				.withVerbs((v) => v.addStock().addStockGamemaster())
				.withWorldbuilding({})
				.addRegions({})
				.addCharacter('Keeper', { mind: { rethinkingThreshold: 0 }, kit: KIT })
				.addCollective('Hive', { mind: { rethinkingThreshold: 0 }, kit: KIT, characters: { Tom: { kit: KIT } } })
				.addGamemaster('Gamemaster')
				.connect();
			const run = (text:string):Promise<ArcResult> => d.gamemaster('Gamemaster')!.enact(parseArcText(text, d.gamemaster('Gamemaster')!.activeVerbs()));
			return { d, run };
		};
		const { d, run } = await told();
		assert.equal((await run('region(Altar, "Tom left candles burning here.", radius=2)')).status, 'ok');
		d.tick(1);
		assert.deepEqual([pinned(d, 'Keeper'), pinned(d, 'Hive')], [['Tom left candles burning here.'], []]);
		assert.equal((await run('region(Altar, "The candles flicker.", radius=20, who=[Tom], name=Call)')).status, 'ok');
		d.tick(1);
		assert.deepEqual([pinned(d, 'Keeper'), pinned(d, 'Hive')], [['Tom left candles burning here.'], ['Tom: The candles flicker.']]);
		const saved = JSON.parse(JSON.stringify(d.toJSON()));
		assert.equal((await run('unregion(Altar)')).status, 'ok');
		d.tick(1);
		assert.deepEqual(pinned(d, 'Keeper'), []);
		assert.equal((await run('unregion(Altar)')).status, 'ok', 'the other on it, by its place');
		assert.equal(showNamingText((await run('unregion(Altar)')).reason ?? ''), 'no region Altar');
		d.dispose();
		const again = await told();
		again.d.load(saved);
		again.d.tick(1);
		assert.deepEqual(pinned(again.d, 'Keeper'), ['Tom left candles burning here.']);
		again.d.dispose();
	});

	it('a gamemaster\'s region that ended by its until stays ended after a load, though its watch holds no more', async () => {
		Object.assign(at, { Keeper: [0, 0], Tom: [9, 9], Altar: [1, 0] });
		const told = async () => {
			const d = await new ArcDirector<string>()
				.withWorld({ ...OPEN_WORLD, geometry: { axes: Axes.Plane, getPose: (id) => (at[id] ? { point: at[id] } : undefined) } })
				.addFake({ chat: () => WAIT_REPLY })
				.withVerbs((v) => v.addStock().addStockGamemaster())
				.withWorldbuilding({})
				.addRegions({})
				.addCharacter('Keeper', { mind: { rethinkingThreshold: 0 }, kit: KIT })
				.addCharacter('Tom', { kit: KIT })
				.addGamemaster('Gamemaster')
				.connect();
			const run = (text:string):Promise<ArcResult> => d.gamemaster('Gamemaster')!.enact(parseArcText(text, d.gamemaster('Gamemaster')!.activeVerbs()));
			return { d, run };
		};
		const { d, run } = await told();
		assert.equal((await run('region(Altar, "The candles burn.", radius=2, until="Tom is \\"Lit\\"")')).status, 'ok');
		d.tick(1);
		assert.deepEqual(pinned(d, 'Keeper'), ['The candles burn.']);
		await run('tag(Tom, Lit)');
		d.tick(1);
		assert.deepEqual(pinned(d, 'Keeper'), []);
		await run('untag(Tom, Lit)');
		const saved = JSON.parse(JSON.stringify(d.toJSON()));
		d.dispose();
		const again = await told();
		again.d.load(saved);
		again.d.tick(1);
		again.d.tick(1);
		assert.deepEqual(pinned(again.d, 'Keeper'), []);
		again.d.dispose();
	});
});

describe('withNames', () => {
	it('renames sight per agent and hands the host real ids', async () => {
		const calls:RunnerCall<Body, Character<Body>>[] = [];
		const sight = {
			self: { id: 'Captain', point: [0, 0] },
			objects: [
				{ id: 'Nyx', point: [0, 3], tags: ['character', 'enemy'], interactable: true },
				{ id: 'Ash', point: [0, 5], tags: ['character', 'enemy'], interactable: true },
				{ id: 'Brune', point: [2, 0], tags: ['character'], interactable: true },
			],
		};
		const director = await new ArcDirector<Body>()
			.withPriorityMindQueue({ processInterval: 0 })
			.withIntervals({ watch: 0, think: 0 })
			.addFake({ chat: () => ({ content: 'go_to(Stranger2)', toolCalls: [] }) })
			.withMind({ rethinkInterval: 0.01, arcFormat: ArcFormat.Unconstrained })
			.withVerbs((v) => v.addStock())
			.onVerb((call) => {
				calls.push(call);
				return { status: 'ok', verb: call.verb };
			})
			.withSight({ look: () => sight })
			.withNames((observer, target) => (
				observer.body?.id === 'Captain' && target.tags?.includes('enemy') ? 'Stranger' : target.id
			))
			.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
			.addCharacter('Captain', {
				mind: {},
				kit: { verbs: ['go_to'], senses: ['sight'] },
				identity: { role: 'Pays attention.' },
			})
			.connect();
		const text = String(director.senses.all.sight({ paragraph: scene(), id: 'Captain' }, director.character('Captain')!.mind!));
		assert.match(text, /Stranger /);
		assert.match(text, /Stranger2 /);
		assert.match(text, /Brune /);
		assert.equal(text.includes('Nyx') || text.includes('Ash'), false);
		assert.equal(director.seen('Captain', { id: 'Ash', tags: ['enemy'] }), 'Stranger2');
		director.queue!.enqueueMajor('Captain');
		director.tick(1);
		await waitFor(() => calls.length > 0);
		assert.equal(calls[0]?.args.target, 'Ash');
		director.dispose();
	});

	it('stores a law in ids, runs it on the character, and shows it in the mind\'s names', async () => {
		const examined:unknown[] = [];
		const prompts:string[] = [];
		const law = 'law(watch=some(EnemyWitch2) && some(others.filter("EnemyWitch2")), arc=examine(EnemyWitch2), name=flee)';
		const director = await new ArcDirector<Body>()
			.withPriorityMindQueue({ processInterval: 0 })
			.withIntervals({ watch: 0, think: 0 })
			.addFake({ chat: (req) => {
				prompts.push(String(req.messages.at(-1)?.content ?? ''));
				return { content: prompts.length === 1 ? law : 'wait(seconds=5)', toolCalls: [] };
			}, models: { fake: { maxParallel: 1 } } })
			.withMind({ rethinkInterval: 100, arcFormat: ArcFormat.Unconstrained })
			.withVerbs((v) => v.addStock())
			.withNames((observer, target) => (target.tags?.includes('enemy') ? 'EnemyWitch' : target.id))
			.onVerb((call) => {
				if (call.verb === 'examine') {
					examined.push(call.args.target);
				}
				return { status: 'ok', verb: call.verb };
			})
			.withWorld({ find: (id) => ({ paragraph: scene(), id }), getThings: () => ['Ash', 'Nyx'], getTags: (body) => (body.id === 'Captain' ? [] : ['enemy', 'character']) })
			.addCharacter('Captain', { mind: {}, kit: { verbs: ['law', 'examine', 'wait'] }, identity: { role: 'Watches.' } })
			.connect();
		const captain = director.character('Captain')!;
		director.queue!.enqueueMajor('Captain');
		for (let t = 1; t < 20 && examined.length === 0; t++) {
			director.tick(1);
			await sleep(10);
		}
		assert.equal(captain.laws[0]?.watch, 'some(Nyx) && some(others.filter("Nyx"))');
		assert.equal(examined[0], 'Nyx');
		director.queue!.enqueueMajor('Captain');
		for (let t = 20; t < 40 && prompts.length < 2; t++) {
			director.tick(1);
			await sleep(10);
		}
		assert.match(prompts[1] ?? '', /- flee: when some\(EnemyWitch2\) && some\(others\.filter\("EnemyWitch2"\)\), it runs examine\(.*EnemyWitch2\)/);
		director.dispose();
	});

	it('refuses a law whose watch calls a function there is none of, and reads not() as !', async () => {
		const examined:unknown[] = [];
		const prompts:string[] = [];
		const director = await new ArcDirector<Body>()
			.withPriorityMindQueue({ processInterval: 0 })
			.withIntervals({ watch: 0, think: 0 })
			.addFake({ chat: (req) => {
				const user = String(req.messages.at(-1)?.content ?? '');
				prompts.push(user);
				const content = prompts.length === 1
				? 'law(watch=nope(me), arc=examine(Ash), name=never)'
				: user.includes('nope() is not a watch function') ? 'law(watch=not(1 > 2), arc=examine(Ash), name=always)' : 'wait(seconds=5)';
				return { content, toolCalls: [] };
			}, models: { fake: { maxParallel: 1 } } })
			.withMind({ rethinkInterval: 100, arcFormat: ArcFormat.Unconstrained })
			.withVerbs((v) => v.addStock())
			.onVerb((call) => {
				if (call.verb === 'examine') {
					examined.push(call.args.target);
				}
				return { status: 'ok', verb: call.verb };
			})
			.withWorld({ find: (id) => ({ paragraph: scene(), id }), getThings: () => ['Ash'], getTags: () => ['character'] })
			.addCharacter('Captain', { mind: {}, kit: { verbs: ['law', 'examine', 'wait'] }, identity: { role: 'Watches.' } })
			.connect();
		const captain = director.character('Captain')!;
		director.queue!.enqueueMajor('Captain');
		for (let t = 1; t < 40 && examined.length === 0; t++) {
			director.tick(1);
			await sleep(10);
		}
		assert.deepEqual(captain.laws.map((law) => law.name), ['always'], 'the law calling nope() was never stored');
		assert.equal(examined[0], 'Ash', 'not(1 > 2) holds');
		director.dispose();
	});
});

describe('evaluate', () => {
	it('evaluates an expression as a character sees the world, with what every other character is doing', async () => {
		const director = await new ArcDirector<Body>()
			.addFake()
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: ['wait'] })
			.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
			.addCharacter('Ash')
			.addCharacter('Nyx')
			.addCharacter('Bo')
			.connect();
		const ash = director.character('Ash')!;
		void ash.enact(parseArc('wait(seconds=30)', ash.activeVerbs()));
		await sleep(10);
		const r = director.evaluate('Bo', 'others.filter(u => doing(u, "wait"))');
		assert.equal(r.error, undefined);
		assert.deepEqual(r.value.kind === 'list' ? r.value.value.map((v) => v.kind === 'entity' && v.value.id) : r.value, ['Ash']);
		assert.match(director.evaluate('Nobody', 'others').error?.message ?? '', /Nobody/);
		director.abortArc('Ash');
		director.dispose();
	});
});

describe('host verbs', () => {
	it('hands handlers real ids from expressions, gates steps, and runs wait itself', async () => {
		const went:unknown[] = [];
		const director = await new ArcDirector<Body>()
			.withPriorityMindQueue({ processInterval: 0 })
			.withIntervals({ watch: 0, think: 0 })
			.addFake({ chat: () => ({
				content: 'go_to(others.filter("enemy")) ; wait(seconds=2) ; examine(Brune)',
				toolCalls: [],
			}), models: { fake: { maxParallel: 1 } } })
			.withMind({ rethinkInterval: 100, arcFormat: ArcFormat.Unconstrained })
			.withVerbs((v) => v.addStock())
			.withVerbs((v) => v.add('go_to', {
				handler: ({ args }) => {
					went.push(args.target);
					return { status: 'ok', verb: 'go_to' };
				},
			}))
			.onVerb(({ verb }) => ({ status: 'ok', verb }))
			.withVerbs((v) => v.withGate(({ verb }) => (verb === 'examine' ? { status: 'failed', verb, reason: 'gated' } : undefined)))
			.withWorld({ find: (id) => ({ paragraph: scene(), id }), getThings: () => ['Nyx', 'Brune'], getTags: (body) => (body.id === 'Nyx' ? ['enemy', 'character'] : ['character']) })
			.addCharacter('Guard', { mind: {}, kit: KIT, identity: { role: 'Guards.' } })
			.connect();
		director.queue!.enqueueMajor('Guard');
		const guard = director.character('Guard')!;
		for (let t = 1; t < 12 && guard.lastResult?.verb !== 'examine'; t++) {
			director.tick(1);
			await sleep(20);
		}
		assert.deepEqual(went, ['Nyx']);
		assert.equal(guard.lastResult?.reason, 'gated');
		director.dispose();
	});

	it('scores a watch arg here and as if elsewhere', async () => {
		let scored:number[] = [];
		const director = await new ArcDirector<string>()
			.withWorld({ ...OPEN_WORLD, geometry: { axes: Axes.Plane, getPose: (id) => ({ point: id === 'Shroom' ? [5, 0] : [0, 0] }), nearRadius: 4 } })
			.withPriorityMindQueue({ processInterval: 0 })
			.withIntervals({ watch: 0, think: 0 })
			.addFake({ chat: () => ({ content: 'wander(until=isNear(me, Shroom, 1))', toolCalls: [] }), models: { fake: { maxParallel: 1 } } })
			.withMind({ rethinkInterval: 100, arcFormat: ArcFormat.Unconstrained })
			.withVerbs((v) => v.addStock())
			.withVerbs((v) => v.add('wander', {
				handler: (call) => {
					scored = [call.score('until'), call.score('until', [5, 0])];
					return { status: 'ok', verb: 'wander' };
				},
			}))
			.addCharacter('Forager', { mind: {}, kit: KIT, identity: { role: 'Forages.' } })
			.connect();
		director.queue!.enqueueMajor('Forager');
		director.tick(1);
		await waitFor(() => scored.length > 0);
		assert.equal(scored[0], 0);
		assert.ok(scored[1] > 0);
		director.dispose();
	});
});

describe('choose', () => {
	type Picker = (state:string, goal:string, criteria:{ [criterion:string]:string })=>Promise<string>;

	function fakeSystemOne(pick:Picker):SystemOne {
		return { pick };
	}

	/** A director of one guard whose routine is a `choose`, with no chat inference; `done` is its until watch. */
	async function guard(pick:Picker, routine?:Partial<Routine>, opts:{ chat?:string } = {}):Promise<{
		director:ArcDirector<Body>;
		ran:string[];
		flags:{ done:boolean };
	}> {
		const ran:string[] = [];
		const flags = { done: false };
		const director = new ArcDirector<Body>()
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.onVerb((call) => {
				ran.push(`${call.verb}(${String(call.args.target ?? '')})`);
				return { status: 'ok', verb: call.verb };
			})
			.withWorld({ find: (id) => ({ paragraph: scene(), id }), getNamed: (name) => (name === 'done' ? { kind: 'bool', value: flags.done } : undefined) })
			.addCharacter('Guard', {
				cooldown: 3,
				routine: { arc: 'choose("hold the gate") {\n\thold: go_to(EastGate)\n\tflee: go_to(Keep)\n}', until: 'done', ...routine },
			})
			.if(opts.chat !== undefined, (d) => d.addFake({ chat: () => ({ content: opts.chat ?? '', toolCalls: [] }) }))
			.addFake({ name: 'picker', pick });
		director.models.withDefaultSystemOne('picker');
		await director.connect();
		return { director, ran, flags };
	}

	async function ticks(director:ArcDirector<Body>, from:number, to:number):Promise<void> {
		for (let t = from; t <= to; t++) {
			director.tick(1);
			await sleep(15);
		}
	}

	it('fills its goal\'s holes from what the program\'s lets hold', async () => {
		const goals:string[] = [];
		const { director } = await guard(async (state, goal) => {
			goals.push(goal);
			return 'hold';
		}, { arc: 'let n = 7\nchoose("hold the gate {n}") {\n\thold: go_to(EastGate)\n\tflee: go_to(Keep)\n}' });
		await ticks(director, 1, 2);
		assert.equal(goals[0], 'hold the gate 7');
		director.dispose();
	});

	it('keeps picking by name in a routine, with System One alone', async () => {
		const asked:{ goal:string; names:string[]; state:string }[] = [];
		const { director, ran } = await guard(async (state, goal, criteria) => {
			asked.push({ goal, names: Object.keys(criteria), state });
			return 'hold';
		});
		await ticks(director, 1, 4);
		assert.ok(asked.length >= 2, `asked ${asked.length}`);
		assert.deepEqual(asked[0].names, ['hold', 'flee']);
		assert.equal(asked[0].goal, 'hold the gate');
		assert.match(asked[0].state, /You are Guard\./);
		assert.match(asked[1].state, /Last choice: hold, ok\./);
		assert.ok(ran.every((step) => step === 'go_to(EastGate)'));
		director.dispose();
	});

	it('rests a routine for its cooldown after a failed pick', async () => {
		let picks = 0;
		const { director } = await guard(async () => {
			picks += 1;
			throw new Error('down');
		});
		await ticks(director, 1, 3);
		assert.equal(picks, 1);
		await ticks(director, 4, 5);
		assert.equal(picks, 2);
		director.dispose();
	});

	it('withholds choose while System One is off, and a routine\'s choose then fails its round unasked', async () => {
		let picks = 0;
		const { director, ran } = await guard(async () => {
			picks += 1;
			return 'hold';
		});
		const character = director.character('Guard')!;
		assert.equal(character.activeVerbs().has('choose'), true);
		director.models.withDefaultSystemOne(ModelRole.None);
		character.replaceProgram();
		internalsOf(character).forgetRoutinePlace();
		const before = { picks, ran: ran.length };
		await ticks(director, 1, 3);
		assert.deepEqual({ picks, ran: ran.length }, before);
		assert.equal(character.activeVerbs().has('choose'), false);
		director.dispose();
	});

	it('refuses a model added under a reserved role', async () => {
		const { director } = await guard(async () => 'hold');
		assert.throws(() => director.models.providers[0]!.addModel(ModelRole.None, 'fake'), /reserved model role/);
		director.dispose();
	});

	it('says what a runner\'s System One would be asked, as choose asks it', async () => {
		const { director } = await guard(async () => 'hold');
		const asked = director.choiceQuestion('Guard', { hold: 'go_to(EastGate)', flee: 'go_to(Keep)' }, {
			doing: 'wait',
			last: { name: 'hold', result: { status: 'failed', verb: 'go_to', reason: 'no way there' } },
		});
		assert.deepEqual(Object.keys(asked!.criteria), ['hold', 'flee']);
		assert.match(asked!.criteria.hold, /^go_to\(EastGate\)/);
		assert.match(asked!.state, /You are Guard\.\nDoing: wait\.\nLast choice: hold, failed \(no way there\)\./);
		assert.throws(() => director.choiceQuestion('Nobody', { hold: 'wait()' }), /no character or collective Nobody/);
		director.dispose();
	});

	it('adds a game\'s own rules to every mind\'s system prompt, after the library\'s', async () => {
		const systems:string[] = [];
		const director = await new ArcDirector<{ id:string }>()
			.withMind({ arcFormat: ArcFormat.Unconstrained })
			.addFake({ chat: async (req) => {
				systems.push(String(req.messages[0]?.content ?? ''));
				return { content: 'wait()', toolCalls: [] };
			} })
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: ['wait'] })
			.withWorld({ find: (id) => ({ id }) })
			.withRules({ add: { economy: () => 'Bread never costs more than 6 gold', none: () => undefined } })
			.addCharacter('Mira', { mind: {} })
			.connect();
		void director.character('Mira')!.mind!.tick(1);
		await sleep(20);
		assert.match(systems[0], /Rules of this game:\n- economy: Bread never costs more than 6 gold\n/);
		assert.doesNotMatch(systems[0], /none:/);
		director.dispose();
	});

	it('lets a game switch off what choose reads, and add its own after it', async () => {
		const { director } = await guard(async () => 'hold');
		director.withChoose({ state: false, add: { bell: () => 'The alarm bell rings', quiet: () => undefined } });
		const asked = director.choiceQuestion('Guard', { hold: 'go_to(EastGate)', flee: 'go_to(Keep)' });
		assert.equal(asked!.state, 'bell: The alarm bell rings');
		director.withChoose({ state: true, add: undefined, replace: (ask, defaults) => [`Picking among ${Object.keys(ask.criteria).join(', ')}`, defaults.state] });
		assert.match(director.choiceQuestion('Guard', { hold: 'go_to(EastGate)', flee: 'go_to(Keep)' })!.state, /^Picking among hold, flee\nYou are Guard\./);
		director.dispose();
	});

	it('falls back to the chat model when the System One names no choice', async () => {
		const { director, ran } = await guard(async () => 'charge', {}, { chat: 'B' });
		await ticks(director, 1, 2);
		assert.equal(ran[0], 'go_to(Keep)');
		director.dispose();
	});

	it('tells System One where each choice\'s ids are, and the nearest other body', () => {
		const raider = dummyEntity('Raider', { tags: ['Raider'] });
		const wim = dummyEntity('Wim');
		const catalog = buildCatalog({
			me: dummyEntity('Guard'),
			others: [raider, wim],
			items: [],
			cache: new SampleCache(),
			distance: (a, b) => (b.id === 'Raider' ? 3.2 : b.id === 'Wim' ? 1 : undefined),
		});
		const verbs = new VerbRegistry().addAll(STOCK_VERB_DEFS);
		const choices = [parseArcText('go_to(Raider) && say("Halt, Raider!")', verbs), parseArcText('go_to(Keep)', verbs)];
		const names = namesIn(choices, verbs);
		assert.deepEqual(names, ['Raider', 'Keep']);
		assert.deepEqual(targetNotes(choices, verbs, catalog), ['Raider 3 away, ahead', 'Keep not in sight']);
		const hp = (n:number) => ({ hp: { kind: 'number', value: n }, maxHP: { kind: 'number', value: 10 } } as const);
		raider.fields = hp(8);
		wim.fields = hp(2);
		const both = [parseArcText('go_to(Raider)', verbs), parseArcText('go_to(Wim)', verbs)];
		assert.deepEqual(
			targetNotes(both, verbs, catalog),
			['Raider 8/10 hp, 3 away, ahead', 'Wim 2/10 hp (badly hurt, lowest), 1 away (nearest), ahead'],
			'the lowest hp and the nearest are marked, so a small model need not compare numbers',
		);
		raider.fields = undefined;
		wim.fields = undefined;
		assert.match(choiceState({ id: 'Guard', verb: '', catalog, names }), /Nearest: Wim, 1 away, ahead\./);
		assert.doesNotMatch(choiceState({ id: 'Guard', verb: '', catalog, names: ['Wim'] }), /Nearest/, 'a choice already names it');
		const aimed = withTargets(parseArcText('go_to(others.minBy(u => distance(me, u)))', verbs), verbs, catalog);
		assert.equal(aimed?.[0].args.target, 'Wim');
		assert.equal(withTargets(parseArcText('go_to(others.filter("dragon").minBy(u => u.hp))', verbs), verbs, catalog), undefined, 'picks no one: cannot run now');
	});

	it('leaves out a choice whose first verb is cooling down, and reads isReady in expressions', () => {
		const catalog = buildCatalog({
			me: dummyEntity('Guard'),
			others: [],
			items: [],
			cache: new SampleCache(),
			isReady: (who, verb) => (verb === 'wait' ? false : undefined),
		});
		const verbs = new VerbRegistry().addAll(STOCK_VERB_DEFS);
		const choices = { rest: parseArcText('wait()', verbs), walk: parseArcText('go_to(Keep)', verbs) };
		assert.deepEqual(Object.keys(choicePrompt({ id: 'Guard', verb: '', catalog, choices, verbs })!.criteria), ['walk']);
		assert.equal(choicePrompt({ id: 'Guard', verb: '', catalog, choices: { rest: choices.rest }, verbs }), undefined, 'none ready: none can run');
		assert.deepEqual(evaluate('[isReady(me, "wait"), isReady("go_to")]', catalog).value, {
			kind: 'list',
			value: [{ kind: 'bool', value: false }, { kind: 'bool', value: true }],
		});
	});

	it('fails a verb run again within its cooldown, saying how long is left: the director\'s, a kit\'s over it, each character its own', async () => {
		const director = await directorOf()
			.withVerbs((v) => v.cooldown('examine', 10))
			.addCharacter('Ann')
			.addCharacter('Bram')
			.addCharacter('Cy', { kit: { verbs: STOCK_VERBS, cooldowns: { examine: 3 } } })
			.connect();
		const examine = async (id:string, at:number):Promise<string> => {
			const runner = director.character(id)!;
			internalsOf(runner).stamp(at);
			const result = await runner.perform({ verb: 'examine', args: { target: 'EastGate' } });
			return result.status === 'ok' ? 'ok' : showNamingText(result.reason ?? '');
		};
		assert.equal(await examine('Ann', 0), 'ok');
		assert.equal(await examine('Ann', 4), 'ready again in 6s');
		assert.deepEqual(evaluate('isReady("examine")', director.character('Ann')!.catalog!()!).value, { kind: 'bool', value: false }, 'isReady reads it, so choose passes it over');
		assert.equal(await examine('Bram', 4), 'ok', 'each character counts its own');
		assert.equal(await examine('Ann', 10), 'ok');
		assert.equal(await examine('Cy', 0), 'ok');
		assert.equal(await examine('Cy', 2), 'ready again in 1s');
		assert.equal(await examine('Cy', 3), 'ok', 'its kit\'s cooldown wins');
		director.dispose();
	});

	it('gives each party its own System One, for its kit and its characters', async () => {
		const asked:string[] = [];
		const party = (id:string):SystemOne => fakeSystemOne(async () => {
			asked.push(id);
			return 'a';
		});
		const ran:string[] = [];
		const director = await new ArcDirector<Body>()
			.withVerbs((v) => v.addStock()
				.addStockCollective())
			.addFake()
			.onVerb((call) => {
				ran.push(`${call.runner.id}:${call.verb}`);
				return { status: 'ok', verb: call.verb };
			})
			.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
			.addFake({ name: 'dawn', pick: party('Dawn').pick })
			.addFake({ name: 'dusk', pick: party('Dusk').pick })
			.addCollective('Dawn', { kit: { verbs: ['command', 'choose'] }, systemOne: 'dawn', characters: { Knight: { kit: KIT } } })
			.addCollective('Dusk', { kit: { verbs: ['command', 'choose'] }, systemOne: 'dusk', characters: { Witch: { kit: KIT } } })
			.addCollective('Hive', { kit: { verbs: ['command', 'choose'] }, characters: { Mira: { kit: KIT } } })
			.connect();
		assert.equal(director.collective('Dawn')!.activeVerbs().has('choose'), true);
		assert.equal(director.collective('Hive')!.activeVerbs().has('choose'), false);
		await director.character('Knight')!.enact(parseArc('choose("hold", a=go_to(Keep), b=go_to(EastGate))', director.character('Knight')!.verbs));
		await director.character('Witch')!.enact(parseArc('choose("hold", a=go_to(Keep), b=go_to(EastGate))', director.character('Witch')!.verbs));
		assert.deepEqual(asked, ['Dawn', 'Dusk']);
		assert.deepEqual(ran, ['Knight:go_to', 'Witch:go_to']);
		director.dispose();
	});

	it('throws at connect on a routine that does not read, a bad until, or a System One never added', async () => {
		const build = (id:string, spec:CharacterSpec<Body>):Promise<unknown> => new ArcDirector<Body>()
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.onVerb(() => ({ status: 'ok' }))
			.addCharacter(id, spec)
			.addFake()
			.addJev()
			.connect();
		await assert.rejects(build('A', { routine: { arc: 'go_to(' } }), /'A' routine/);
		await assert.rejects(build('B', { routine: { arc: 'go_to(Keep)', until: 'isNear(' } }), /'B' routine/);
		await assert.rejects(build('D', { systemOne: 'laya', routine: { arc: 'go_to(Keep)' } }), /'D' names System One 'laya', which was never added/);
	});

	type Asked = { state:string; goal:string; criteria:{ [criterion:string]:string } };

	/** A promise and what settles it, for a pick or a verb that is to wait. */
	function gate<T = void>():{ wait:Promise<T>; open:(value:T)=>void } {
		let open!:(value:T)=>void;
		return { wait: new Promise<T>((resolve) => { open = resolve; }), open };
	}

	/** Ann, whom the game drives, with `pick` for a System One (none without it): `ran` lists her verbs, each waiting for the next of `holds`. */
	async function driven(pick?:Picker, holds:Promise<void>[] = []):Promise<{ director:ArcDirector<Body>; ann:Character<Body>; ran:string[]; asked:Asked[] }> {
		const ran:string[] = [];
		const asked:Asked[] = [];
		const director = new ArcDirector<Body>()
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.onVerb(async (call) => {
				ran.push(`${call.verb}(${String(call.args.target ?? '')})`);
				await holds.shift();
				return { status: 'ok', verb: call.verb };
			})
			.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
			.addCharacter('Ann')
			.addFake();
		if (pick) {
			director.addFake({ name: 'picker', pick: (state, goal, criteria) => {
				asked.push({ state, goal, criteria });
				return pick(state, goal, criteria);
			} }).models.withDefaultSystemOne('picker');
		}
		await director.connect();
		return { director, ann: director.character('Ann')!, ran, asked };
	}

	it('has a runner choose in code among an Arc, Arc text and the game\'s own code: it runs the Arc picked, and calls the code', async () => {
		const answers = ['greet', 'leave', 'gate'];
		const { director, ann, ran, asked } = await driven(async () => answers.shift()!);
		const called:string[] = [];
		const choices = {
			greet: { help: (name:(id:string)=>string) => `you greet ${name('Bram')}`, run: () => called.push('greet') },
			leave: 'go_to(Keep)',
			gate: parseArc('go_to(EastGate)', ann.verbs),
		};
		assert.equal(await ann.choose((name) => `${name('Bram')} waves`, choices), 'greet');
		assert.deepEqual([called, ran, ann.record.empty], [['greet'], [], true], 'code is called at once, and is no step of a program');
		assert.equal(await ann.choose('Bram waves', choices), 'leave');
		await waitFor(() => !ann.busy);
		assert.equal(await ann.choose('Bram waves', choices), 'gate');
		await waitFor(() => !ann.busy);
		assert.deepEqual([called, ran], [['greet'], ['go_to(Keep)', 'go_to(EastGate)']]);
		const { state, goal, criteria } = asked[0]!;
		assert.deepEqual({ goal, criteria }, { goal: 'Bram waves', criteria: { greet: 'you greet Bram', leave: 'go_to(Keep) — Keep not in sight', gate: 'go_to(EastGate) — EastGate not in sight' } }, 'one question reads all three, each target where the world places it: nowhere');
		assert.match(state, /^You are Ann\./);
		director.dispose();
	});

	it('words the goal and the game\'s own lines in the names of the mind of the one choosing, and answers a pick with nothing to call', async () => {
		const asked:Asked[] = [];
		const director = await new ArcDirector<Body>()
			.addFake()
			.addFake({ name: 'picker', pick: async (state, goal, criteria) => {
				asked.push({ state, goal, criteria });
				return 'nod';
			} })
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
			.withNames((observer, target) => (target.id === 'Bram' ? 'Stranger' : target.id))
			.addCharacter('Ann', { mind: {}, systemOne: 'picker' })
			.connect();
		assert.equal(await director.character('Ann')!.choose((name) => `${name('Bram')} waves`, { nod: { help: (name) => `you nod at ${name('Bram')}` }, turn: { help: 'you turn away' } }), 'nod');
		assert.deepEqual([asked[0]!.goal, asked[0]!.criteria], ['Stranger waves', { nod: 'you nod at Stranger', turn: 'you turn away' }]);
		director.dispose();
	});

	it('takes a lone choice unasked, and one at random with no System One or no answer from it', async () => {
		const sure = await driven(async () => 'never');
		assert.equal(await sure.ann.choose('g', { only: 'go_to(Keep)' }), 'only');
		await waitFor(() => !sure.ann.busy);
		assert.deepEqual([sure.ran, sure.asked.length], [['go_to(Keep)'], 0]);
		const called:string[] = [];
		const either = { nod: { help: 'you nod', run: () => called.push('nod') }, bow: { help: 'you bow', run: () => called.push('bow') } };
		assert.ok(['nod', 'bow'].includes((await sure.ann.choose('g', either))!), 'it named no choice, nor did the chat model');
		sure.director.dispose();

		const none = await driven();
		assert.equal(none.ann.activeVerbs().has('choose'), false);
		const picked = await none.ann.choose('g', either);
		assert.ok(['nod', 'bow'].includes(picked!));
		assert.deepEqual(called.slice(1), [picked]);
		await assert.rejects(none.ann.choose('g', {}), /Ann: choose with no choices/);
		none.director.dispose();
	});

	it('refuses Arc text that does not parse, before anything is asked', async () => {
		const { director, ann, asked } = await driven(async () => 'a');
		await assert.rejects(ann.choose('g', { a: 'go_to(', b: 'go_to(Keep)' }));
		assert.equal(asked.length, 0);
		director.dispose();
	});

	it('runs nothing of a pick gone stale: stopped, off its director or loaded over while asked, or an Arc picked once another program began', async () => {
		const called:string[] = [];
		const choices = { smile: { help: 'you like it', run: () => called.push('smile') }, leave: 'go_to(Keep)' };
		for (const stale of ['stop', 'remove', 'load'] as const) {
			const pick = gate<string>();
			const { director, ann, ran } = await driven(() => pick.wait);
			const choosing = ann.choose('Bram pats your head', choices);
			if (stale === 'stop') {
				ann.replaceProgram();
			}
			else if (stale === 'remove') {
				director.removeCharacter('Ann');
			}
			else {
				director.load(JSON.parse(JSON.stringify(director.toJSON())));
			}
			pick.open('smile');
			assert.equal(await choosing, undefined, stale);
			assert.deepEqual([called, ran], [[], []], stale);
			director.dispose();
		}
		const picks = [gate<string>(), gate<string>()];
		const { director, ann, ran } = await driven(() => picks.shift()!.wait);
		const [first, second] = [...picks];
		const arc = ann.choose('Bram pats your head', choices);
		await ann.enact(parseArc('go_to(EastGate)', ann.verbs));
		first!.open('leave');
		assert.equal(await arc, undefined, 'the program begun meanwhile is newer than the Arc picked');
		const code = ann.choose('Bram pats your head', choices);
		await ann.enact(parseArc('go_to(EastGate)', ann.verbs));
		second!.open('smile');
		assert.equal(await code, 'smile', 'the game\'s own code is no program: it is called still');
		assert.deepEqual([called, ran], [['smile'], ['go_to(EastGate)', 'go_to(EastGate)']]);
		director.dispose();
	});

	/** Ash among foes at `at` (each tagged `enemy`), choosing with a System One that answers by `answer`; `ran` lists her steps. */
	async function amongFoes(at:{ [id:string]:number[] }, answer:(keys:string[], n:number)=>string, spec:Partial<ModelSpec> = {}, opts:{ hold?:Promise<void>; saved?:DirectorJSON; chat?:(req:ChatRequest)=>ChatResponse; chatLimit?:number } = {}):Promise<{ director:ArcDirector<string>; ash:Character<string>; ran:string[]; asked:{ [key:string]:string }[]; logs:string[] }> {
		const ran:string[] = [];
		const asked:{ [key:string]:string }[] = [];
		const logs:string[] = [];
		const director = new ArcDirector<string>()
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.onVerb(async (call) => {
				ran.push(`${call.verb}(${String(call.args.target ?? '')})`);
				if (call.verb === 'go_to') {
					await opts.hold;
				}
				return { status: 'ok', verb: call.verb };
			})
			.onLog((entry) => logs.push(entry.message))
			.withWorld({ find: (id) => id, geometry: { axes: Axes.Plane, getPose: (id) => (at[id] ? { point: at[id] } : undefined) }, getTags: (id) => (id === 'Ash' ? [] : ['enemy']) })
			.addCharacter('Ash')
			.addFake({ chat: opts.chat, models: { fake: { maxOptionsPerPick: opts.chatLimit } } })
			.addFake({ name: 'picker', models: { picker: { maxOptionsPerPick: spec.maxOptionsPerPick } }, pick: async (state, goal, criteria) => {
				asked.push(criteria);
				return answer(Object.keys(criteria), asked.length - 1);
			} });
		Object.keys(at).filter((id) => id !== 'Ash').forEach((id) => director.addCharacter(id));
		director.models.withDefaultSystemOne('picker');
		if (opts.saved) {
			director.load(opts.saved);
		}
		await director.connect();
		return { director, ash: director.character('Ash')!, ran, asked, logs };
	}

	const FOES = { Ash: [0, 0], Orc: [2, 0], Goblin: [8, 0], Troll: [3, 0], Imp: [5, 0] };

	it('asks the choice, then whom its list comes to, and runs it on the one picked, not the nearest', async () => {
		const { director, ash, ran, asked } = await amongFoes(FOES, (keys, n) => (n === 0 ? 'attack' : 'Goblin'));
		assert.equal(await ash.choose('Fight', { attack: 'follow(others.filter("enemy"))', rest: 'wait()' }), 'attack');
		await waitFor(() => ran.length > 0);
		assert.deepEqual([asked.length, Object.keys(asked[1]!)], [2, ['Orc', 'Troll', 'Imp', 'Goblin']], 'nearest first');
		assert.deepEqual(ran, ['follow(Goblin)']);
		director.dispose();
	});

	it('logs each decision in one line: the choice, and whom its list came to among how many', async () => {
		const { director, ash, logs } = await amongFoes(FOES, (keys, n) => (n === 0 ? 'attack' : 'Goblin'));
		await ash.choose('Fight', { attack: 'follow(others.filter("enemy"))', rest: 'wait()' });
		assert.deepEqual(logs.filter((line) => line.startsWith('choose') && !line.includes('\n')), ['choose "Fight": attack → Goblin (of 4)']);
		director.dispose();
	});

	it('orders a list by the game\'s sorter, the lowest first, ties as the library has them and NaN last; one that throws is logged and passed over', async () => {
		const threat:{ [id:string]:number } = { Orc: 1, Goblin: 1, Troll: NaN, Imp: 0 };
		const { director, ash, asked, logs } = await amongFoes(FOES, (keys, n) => (n % 2 === 0 ? 'attack' : keys[0]!));
		director.withChoose({ sortBy: { follow: { target: (c, ask) => (ask.verb === 'follow' && ask.arg === 'target' ? threat[c.id]! : 0) } } });
		await ash.choose('Fight', { attack: 'follow(others.filter("enemy"))', rest: 'wait()' });
		assert.deepEqual(Object.keys(asked[1]!), ['Imp', 'Orc', 'Goblin', 'Troll']);
		director.withChoose({ sortBy: { follow: { target: () => {
			throw new Error('no threat table');
		} } } });
		await ash.choose('Fight', { attack: 'follow(others.filter("enemy"))', rest: 'wait()' });
		assert.deepEqual(Object.keys(asked[3]!), ['Orc', 'Troll', 'Imp', 'Goblin']);
		assert.ok(logs.some((line) => /sortBy follow\.target: no threat table/.test(line)));
		director.dispose();
	});

	it('shows no more of a list than its System One takes, and fails a game\'s choose of more choices than that, unasked', async () => {
		const { director, ash, asked } = await amongFoes(FOES, (keys, n) => (n === 0 ? 'attack' : keys[0]!), { maxOptionsPerPick: 2 });
		await ash.choose('Fight', { attack: 'follow(others.filter("enemy"))', rest: 'wait()' });
		assert.deepEqual(Object.keys(asked[1]!), ['Orc', 'Troll']);
		const before = asked.length;
		const result = await ash.enact(parseArc('choose("Fight", a=wait(), b=wait(2), c=wait(3))', ash.verbs));
		assert.deepEqual([result.status, showNamingText(result.reason ?? ''), asked.length], ['failed', 'System One: 3 choices, picker takes 2', before]);
		director.dispose();
	});

	it('hands a model that takes over mid-decision the questions answered so far, and passes over one shown more options than it takes', async () => {
		const chats:ChatRequest[] = [];
		const chat = (req:ChatRequest):ChatResponse => {
			chats.push(req);
			return { content: 'B', toolCalls: [] };
		};
		const failing = (keys:string[], n:number):string => {
			if (n > 0) {
				throw new Error('down');
			}
			return 'attack';
		};
		const taken = await amongFoes(FOES, failing, {}, { chat });
		await taken.ash.choose('Fight', { attack: 'follow(others.filter("enemy"))', rest: 'wait()' });
		await waitFor(() => taken.ran.length > 0);
		assert.deepEqual(taken.ran, ['follow(Troll)']);
		assert.deepEqual(chats[0]!.messages.slice(1).map((m) => m.role), ['user', 'assistant', 'user'], 'the choice already picked, then whom');
		taken.director.dispose();
		const narrow = await amongFoes(FOES, failing, {}, { chat, chatLimit: 3 });
		await narrow.ash.choose('Fight', { attack: 'follow(others.filter("enemy"))', rest: 'wait()' });
		assert.equal(chats.length, 1, 'four to pick from, and the chat model takes three');
		assert.ok(narrow.logs.some((line) => line.includes('fake takes 3 options, not 4')));
		narrow.director.dispose();
	});

	it('keeps whom a list came to in a save, and goes on with it once loaded, unasked', async () => {
		const hold = gate();
		const first = await amongFoes(FOES, (keys, n) => (n === 0 ? 'attack' : 'Imp'), {}, { hold: hold.wait });
		void first.ash.enact(parseArc('choose("Fight", attack=go_to(others.filter("enemy")) && follow(others.filter("enemy")), rest=wait())', first.ash.verbs));
		await waitFor(() => first.ran.length > 0);
		assert.deepEqual([first.ran, first.asked.length], [['go_to(Imp)'], 2], 'one list written twice is one pick');
		const saved = JSON.parse(JSON.stringify(first.director.toJSON())) as DirectorJSON;
		first.director.dispose();
		const next = await amongFoes(FOES, () => 'rest', {}, { saved });
		await waitFor(() => {
			next.director.tick(0.1);
			return next.ran.includes('follow(Imp)');
		});
		assert.deepEqual([next.ran, next.asked.length], [['go_to(Imp)', 'follow(Imp)'], 0]);
		next.director.dispose();
		hold.open();
	});

	it('asks its System One how a new plan meets the one running, the same way', async () => {
		const hold = gate();
		const { director, ann, ran, asked } = await driven(async () => 'both', [hold.wait]);
		const program = ann.enact(parseArc('go_to(Keep) ; go_to(EastGate)', ann.verbs));
		await waitFor(() => ran.length === 1);
		await ann.enact(parseArc('go_to(Keep) ; go_to(Well)', ann.verbs));
		assert.match(asked[0]!.goal, /^Merge your new plan into the one you are running/);
		assert.deepEqual(asked[0]!.criteria, { keep: 'go_to(EastGate) — EastGate not in sight', new: 'go_to(Well) — Well not in sight', both: 'go_to(EastGate) && go_to(Well) — EastGate not in sight; Well not in sight', new_first: 'go_to(Well) && go_to(EastGate) — Well not in sight; EastGate not in sight' });
		hold.open();
		await program;
		assert.deepEqual(ran, ['go_to(Keep)', 'go_to(EastGate)', 'go_to(Well)']);
		director.dispose();
	});
});

describe('routine', () => {
	/** Hilda's day: to the Oven, five seconds there, then she calls out. */
	const DAY = 'go_to(Oven)\nwait(seconds=5)\nsay("Fresh bread!")';

	/**
	 * Hilda, keeping to a routine of `arc` that stops while the binding `heeded` holds, with no model added unless `spec`
	 * gives her a mind and `chat` answers it. Her host runs every verb at once, failing those `fail` names by target:
	 * `ran` lists each with its target or text. `alarm` is a binding her laws may watch.
	 */
	async function hilda(arc = DAY, spec:CharacterSpec<Body> = {}, chat?:()=>Promise<ChatResponse>):Promise<{
		director:ArcDirector<Body>;
		hilda:Character<Body>;
		ran:string[];
		flags:{ heeded:boolean; alarm:boolean; fail:Set<string> };
		tick:(n:number)=>Promise<void>;
	}> {
		const ran:string[] = [];
		const flags = { heeded: false, alarm: false, fail: new Set<string>() };
		const bool = (value:boolean) => ({ kind: 'bool', value } as const);
		const director = await new ArcDirector<Body>()
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.if(chat !== undefined, (d) => d.addFake({ chat: chat! }))
			.onVerb((call) => {
				const target = String(call.args.target ?? call.args.text ?? '');
				ran.push(`${call.verb} ${target}`);
				return { status: flags.fail.has(target) ? 'failed' : 'ok', verb: call.verb, reason: 'blocked' };
			})
			.withWorld({ find: (id) => ({ paragraph: scene(), id }), getNamed: (name) => (name === 'heeded' ? bool(flags.heeded) : name === 'alarm' ? bool(flags.alarm) : undefined) })
			.addCharacter('Hilda', { cooldown: 3, routine: { arc, until: 'heeded' }, ...spec })
			.connect();
		const tick = async (n:number):Promise<void> => {
			for (let i = 0; i < n; i++) {
				director.tick(1);
				await sleep(5);
			}
		};
		return { director, hilda: director.character('Hilda')!, ran, flags, tick };
	}

	it('goes round and round with no model added, and is no program of its own', async () => {
		const { director, hilda: baker, ran, tick } = await hilda();
		await tick(14);
		assert.deepEqual(ran.slice(0, 4), ['go_to Oven', 'say Fresh bread!', 'go_to Oven', 'say Fresh bread!']);
		assert.equal(baker.isOnRoutine, true);
		assert.equal(baker.programState(), undefined, 'it never had a program');
		director.dispose();
	});

	it('stops at once while its until holds, and starts over once it does not', async () => {
		const { director, hilda: baker, ran, flags, tick } = await hilda();
		await tick(2);
		flags.heeded = true;
		await tick(1);
		assert.equal(baker.busy, false, 'stopped in its wait');
		await tick(8);
		assert.deepEqual(ran, ['go_to Oven']);
		flags.heeded = false;
		await tick(2);
		assert.deepEqual(ran, ['go_to Oven', 'go_to Oven'], 'from its start');
		director.dispose();
	});

	it('gives way to an order at once, appended or not, and goes on from where it left off once the order is done', async () => {
		const { director, hilda: baker, ran, tick } = await hilda();
		await tick(2);
		void baker.obey(parseArc('go_to(Well)', baker.verbs), Meet.Append);
		await sleep(5);
		assert.deepEqual([baker.isOnRoutine, ran], [false, ['go_to Oven', 'go_to Well']], 'the appended order did not wait for the round to end');
		await tick(5);
		assert.deepEqual(ran.slice(2), ['say Fresh bread!', 'go_to Oven'], 'it took up its wait where it was');
		await tick(2);
		void baker.obey(parseArc('go_to(Gate)', baker.verbs));
		await tick(5);
		assert.deepEqual(ran.slice(4, 6), ['go_to Gate', 'say Fresh bread!']);
		const last = baker.programState();
		assert.deepEqual([formatStep(last!.arc[0]!), last!.running], ['go_to(target=Gate)', false], 'its last order is what it reads of its program');
		director.dispose();
	});

	it('runs an order\'s line of speech beside it', async () => {
		const { director, hilda: baker, ran, tick } = await hilda();
		await tick(2);
		await baker.obey(parseArc('say("Coming!")', baker.verbs));
		assert.deepEqual([baker.isOnRoutine, ran], [true, ['go_to Oven', 'say Coming!']]);
		await tick(5);
		assert.deepEqual(ran.slice(2, 3), ['say Fresh bread!']);
		director.dispose();
	});

	it('fills the holes of its lines of speech as they run', async () => {
		const { director, ran, tick } = await hilda('say("{1 + 1} loaves")');
		await tick(2);
		assert.deepEqual(ran.slice(0, 1), ['say 2 loaves']);
		director.dispose();
	});

	it('lets a law cut in, and goes on after it', async () => {
		const { director, hilda: baker, ran, flags, tick } = await hilda(DAY, { laws: [{ name: 'fire', watch: 'alarm', arc: 'go_to(Well)' }] });
		await tick(2);
		flags.alarm = true;
		await tick(1);
		flags.alarm = false;
		assert.deepEqual(ran, ['go_to Oven', 'go_to Well']);
		await tick(5);
		assert.equal(baker.isOnRoutine, true);
		assert.deepEqual(ran.slice(2, 3), ['say Fresh bread!']);
		director.dispose();
	});

	it('rests its cooldown after a round that failed, then starts from the top', async () => {
		const { director, ran, flags, tick } = await hilda('go_to(Oven)\ngo_to(Well)');
		flags.fail.add('Well');
		await tick(3);
		assert.deepEqual(ran, ['go_to Oven', 'go_to Well']);
		flags.fail.clear();
		await tick(3);
		assert.deepEqual(ran.slice(2, 3), ['go_to Oven']);
		director.dispose();
	});

	it('keeps beside a mind of its own: its Arc replaces it, it goes on after, and never starts while a thought of it is under way', async () => {
		const replies = ['{"steps":[{"verb":"go_to","target":"Gate"}]}', '{"steps":[{"verb":"pass"}]}'];
		const { director, hilda: baker, ran, tick } = await hilda(DAY, { mind: {} }, () => (replies.length > 0
			? Promise.resolve({ content: replies.shift()!, toolCalls: [] })
			: new Promise<never>(() => undefined)));
		director.queue.enqueueMajor('Hilda');
		for (let i = 0; i < 20 && !(replies.length === 0 && baker.isOnRoutine); i++) {
			await tick(1);
		}
		assert.deepEqual([ran.includes('go_to Gate'), baker.isOnRoutine], [true, true], 'back at its routine once its mind passed');
		director.queue.enqueueMajor('Hilda');
		await tick(1);
		assert.equal(director.queue.isThinking('Hilda'), true);
		baker.replaceProgram();
		const before = ran.length;
		await tick(3);
		assert.deepEqual([baker.busy, ran.length], [false, before], 'it waits for the thought');
		director.dispose();
	});

	it('keeps a place in a save: loaded, it goes on from there', async () => {
		const first = await hilda();
		await first.tick(2);
		const saved = first.director.toJSON();
		first.director.dispose();
		assert.deepEqual([saved.characters.Hilda!.liveArc, saved.characters.Hilda!.program], [false, undefined]);
		const second = await hilda();
		second.director.load(saved);
		await second.tick(5);
		assert.deepEqual(second.ran.slice(0, 1), ['say Fresh bread!']);
		second.director.dispose();
	});

	it('shows a commander only what a unit on its routine is doing: no program file, no record', async () => {
		const prompts:string[] = [];
		const director = await new ArcDirector<Body>()
			.withVerbs((v) => v.addStock().addStockCollective())
			.addFake({ chat: async (req) => {
				prompts.push(req.messages.map((m) => String(m.content)).join('\n'));
				return { content: '{"steps":[{"verb":"pass"}]}', toolCalls: [] };
			} })
			.onVerb((call) => (call.verb === 'go_to' ? call.wait(1000) : { status: 'ok', verb: call.verb }))
			.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
			.addCollective('Smithy', { kit: { verbs: ['command', 'pass'] }, characters: { Ingram: { kit: KIT, routine: { arc: 'go_to(Forge)' } } } })
			.connect();
		director.tick(1);
		await waitFor(() => director.character('Ingram')!.isOnRoutine);
		prompts.length = 0;
		director.queue.enqueueMajor('Smithy');
		director.tick(1);
		await waitFor(() => prompts.length > 0);
		assert.match(prompts[0]!, /Ingram/);
		assert.doesNotMatch(prompts[0]!, /programs\/Ingram|How each program is going/);
		director.dispose();
	});
});

describe('models', () => {
	function directorWith(chat:(req:ChatRequest)=>Promise<ChatResponse> | ChatResponse, models?:{ [name:string]:ModelSpec }):ArcDirector<Body> {
		return new ArcDirector<Body>()
			.withPriorityMindQueue({ processInterval: 0 })
			.withMind({ rethinkInterval: 100 })
			.withIntervals({ watch: 0, think: 0 })
			.addFake({ chat, models })
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.withWorld({ find: (id) => ({ paragraph: scene(), id }) });
	}

	it('thinks each mind with its assigned model, the rest with the default', async () => {
		const seen:{ [key:string]:string } = {};
		const director = await directorWith((req) => {
			seen[req.thread ?? '?'] = req.model;
			return WAIT_REPLY;
		}, { small: { id: 'small-1b' }, big: { id: 'big-27b' } })
			.addCharacter('Able', { mind: { model: 'big' } })
			.addCharacter('Baker', { mind: {} })
			.connect();
		await director.character('Able')!.mind!.thinkNow({ enact: false });
		await director.character('Baker')!.mind!.thinkNow({ enact: false });
		assert.deepEqual(seen, { Able: 'big-27b', Baker: 'small-1b' });
		assert.equal(director.getModel()?.id, 'small-1b');
		assert.equal(director.getModel('big')?.id, 'big-27b');
		director.models.withDefault('big');
		director.getFake()!.removeModel('big');
		director.tick(1);
		await director.character('Able')!.mind!.thinkNow({ enact: false });
		assert.equal(seen.Able, 'small-1b');
		director.dispose();
	});

	it('caps thoughts per model, not across them', async () => {
		const gates:Array<()=>void> = [];
		const started:string[] = [];
		const director = await directorWith((req) => new Promise((resolve) => {
			started.push(req.thread ?? '?');
			gates.push(() => resolve(WAIT_REPLY));
		}), { a: { id: 'a', maxParallel: 1 }, b: { id: 'b', maxParallel: 1 } })
			.addCharacter('Able', { mind: { model: 'a' } })
			.addCharacter('Baker', { mind: { model: 'a' } })
			.addCharacter('Cutler', { mind: { model: 'b' } })
			.connect();
		for (const id of ['Able', 'Baker', 'Cutler']) {
			director.queue!.enqueueMajor(id);
		}
		director.tick(1);
		await waitFor(() => started.length >= 2);
		await sleep(30);
		assert.equal(started.length, 2);
		assert.ok(started.includes('Cutler'));
		gates[started.findIndex((id) => id !== 'Cutler')]();
		await sleep(10);
		director.tick(1);
		await waitFor(() => started.length === 3);
		for (const open of gates) {
			open();
		}
		director.dispose();
	});

	it('embeds memories with the director\'s one embedding model', async () => {
		const asked:(string | undefined)[] = [];
		const director = await new ArcDirector<Body>()
			.addFake({
				chat: () => WAIT_REPLY,
				embed: (texts, model) => {
					asked.push(model);
					return texts.map(() => [1, 0]);
				},
				models: { main: 'fake', embed: { id: 'nomic-embed', embedding: true } },
			})
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.addCharacter('Able', { mind: {} })
			.connect();
		const record = await director.character('Able')!.mind!.memory.remember('EastGate is locked');
		assert.deepEqual(record.embedding, [1, 0]);
		assert.deepEqual(asked, ['nomic-embed']);
		director.dispose();
	});

	it('forgets every vector once another model embeds, and those under way when it changed', async () => {
		const asked:[string | undefined, string[]][] = [];
		let reply:(()=>void) | undefined;
		const director = await new ArcDirector<Body>()
			.addFake({
				chat: () => WAIT_REPLY,
				embed: async (texts, model) => {
					asked.push([model, texts]);
					if (model === 'slow') {
						await new Promise<void>((resolve) => {
							reply = resolve;
						});
					}
					return texts.map(() => (model === 'small' ? [1, 0] : [0, 1, 0]));
				},
				models: { main: 'fake', embed: { id: 'small', embedding: true } },
			})
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.addCharacter('Able', { mind: {} })
			.connect();
		const { memory } = director.character('Able')!.mind!;
		const embedder = async (id:string):Promise<void> => {
			director.models.getProvider('fake')!.addModel('embed', { id, embedding: true });
			await director.models.getProvider('fake')!.resolve('embed');
		};
		const record = await memory.remember('EastGate is locked');
		await memory.recall({ query: 'gate' });
		assert.deepEqual(record.embedding, [1, 0]);
		asked.length = 0;
		await embedder('small');
		await memory.recall({ query: 'gate' });
		assert.deepEqual(asked.map(([, texts]) => texts.length), [1], 'the same model: the query alone');
		asked.length = 0;
		await embedder('big');
		await memory.recall({ query: 'gate' });
		assert.deepEqual([record.embedding, asked[0]![1].length > 2], [[0, 1, 0], true], 'the memory and the plain ones again');
		await embedder('slow');
		const late = memory.remember('WestGate is locked');
		await waitFor(() => asked.at(-1)![0] === 'slow');
		await embedder('big');
		reply!();
		assert.equal((await late).embedding, undefined);
		director.dispose();
	});

	it('brings memories of its mood to mind more readily: sad, the grave over the fair', async () => {
		// Each feeling's memories one way, plain memories another; the grave leans sad, the fair happy.
		const meaning = (text:string):number[] => (FEELINGS.sad.memories!.includes(text) ? [0, 1, 0, 0]
			: FEELINGS.happy.memories!.includes(text) ? [0, 0, 1, 0]
				: Object.values(FEELINGS).some((def) => def.memories?.includes(text)) ? [0, 0.5, 0.5, 0]
					: /^I (remember|once|met|used|sold|talked)/.test(text) ? [0, 0, 0, 1]
						: /grave/.test(text) ? [1, 0.5, 0, 0] : /fair/.test(text) ? [1, 0, 0.5, 0] : [1, 0.2, 0.3, 0]);
		const unbidden = async (sad:boolean):Promise<string> => {
			const prompts:string[] = [];
			let view = '';
			const director = await new ArcDirector<Body>()
				.addFake({ chat: (req) => {
					prompts.push(String(req.messages.at(-1)?.content));
					return WAIT_REPLY;
				}, embed: (texts) => texts.map(meaning), models: { main: 'fake', embed: { id: 'embed', embedding: true } } })
				.withVerbs((v) => v.addStock())
				.withDefaultKit(KIT)
				.withFeelings()
				.withSenses((s) => s.add('sight', () => view))
				.onVerb((call) => ({ status: 'ok', verb: call.verb }))
				.addCharacter('Able', { mind: {}, memories: [{ text: 'I wept at my mother\'s grave.' }, { text: 'I won a ribbon at the fair.' }] })
				.connect();
			if (sad) {
				director.getFeelings()!.express('Able', Feeling.Sad);
			}
			// It comes upon the churchyard: what its first thought sees is no news.
			await director.character('Able')!.mind!.thinkNow({ enact: false });
			view = 'A churchyard beside the fairground.';
			prompts.length = 0;
			await director.character('Able')!.mind!.thinkNow({ enact: false });
			director.dispose();
			return /\[unbidden: ([^\]]*)\]/.exec(prompts[0])?.[1] ?? '';
		};
		assert.match(await unbidden(false), /fair/, 'the fair is nearer what it sees');
		assert.match(await unbidden(true), /grave/, 'sad, the grave comes instead');
	});

	it('brings back the feeling a memory was kept with as it comes to mind: eggs dropped in tears', async () => {
		const prompts:string[] = [];
		let view = '';
		const director = await new ArcDirector<Body>()
			.addFake({ chat: (req) => {
				prompts.push(JSON.stringify(req.messages));
				return WAIT_REPLY;
			} })
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.withFeelings()
			.withSenses((s) => s.add('sight', () => view))
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.addCharacter('Able', { mind: {} })
			.connect();
		const feelings = director.getFeelings()!;
		const memory = director.character('Able')!.persona.memory;
		feelings.express('Able', Feeling.Sad);
		const eggs = memory.add({ text: 'I dropped a whole basket of Eggs.', tags: ['Eggs'] });
		assert.deepEqual(eggs.felt, { Able: { sad: 1 } }, 'kept with what it felt then');
		director.tick(200);
		assert.equal(feelings.of('Able'), undefined, 'the tears dried');
		await director.character('Able')!.mind!.thinkNow({ enact: false });
		view = 'Eggs 2 paces in front of you.';
		await director.character('Able')!.mind!.thinkNow({ enact: false });
		assert.equal(feelings.of('Able'), 'sad', 'the eggs bring them back');
		assert.equal(feelings.levelOf('Able', 'sad'), 0.5);
		assert.match(prompts.at(-1)!, /You feel sad/, 'in the very think they came back in');
		director.dispose();
	});

	it('brings back in a mild anger a memory of anger before one felt with many strong feelings at once', async () => {
		const prompts:string[] = [];
		let view = '';
		const director = await new ArcDirector<Body>()
			.addFake({ chat: (req) => {
				prompts.push(JSON.stringify(req.messages));
				return WAIT_REPLY;
			} })
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.withFeelings()
			.withSenses((s) => s.add('sight', () => view))
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.addCharacter('Able', { mind: { intrusionThreshold: 0.1 }, memories: [
				{ text: 'Brigands fled from my blade.', tags: ['Ironbridge'], feelings: { angry: 0.9 } },
				{ text: 'Dave beat me bloody.', tags: ['Ironbridge'], feelings: { afraid: 1, angry: 0.95, disgusted: 0.85, stressed: 0.95, sad: 0.55 } },
			] })
			.connect();
		await director.character('Able')!.mind!.thinkNow({ enact: false });
		view = 'Ironbridge 3 paces in front of you.';
		director.getFeelings()!.stir('Able', { angry: 0.4, stressed: 0.25 });
		await director.character('Able')!.mind!.thinkNow({ enact: false });
		assert.match(prompts.at(-1)!, /\[unbidden: Brigands fled/);
		director.dispose();
	});

	it('feels toward whom it sees what it felt in its memories of them, as near as they stand, one way only', async () => {
		const points:{ [id:string]:[number, number] } = { Ann: [0, 0], Bram: [0, -3] };
		const director = await new ArcDirector<Body>()
			.addFake({ chat: () => WAIT_REPLY })
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.withFeelings()
			.withWorld({ find: (id) => ({ id, paragraph: '' }) })
			.withSight({ look: ({ id }) => ({ self: { id, point: points[id], facing: [0, id === 'Ann' ? -1 : 1] }, objects: Object.keys(points).filter((o) => o !== id).map((o) => ({ id: o, point: points[o], tags: ['character'] })) }) })
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			// No memory comes unbidden: only seeing him stirs it.
			.addCharacter('Ann', { mind: { intrusionThreshold: 99 }, memories: [{ text: (name) => `${name('Bram')} carried me home through the snow.`, feelings: { loving: 0.9 } }] })
			.addCharacter('Bram', { mind: {} })
			.connect();
		const feelings = director.getFeelings()!;
		assert.deepEqual(director.character('Ann')!.persona.memory.feelingsToward(director.time).get('Bram'), { loving: 0.9 });
		await director.character('Ann')!.mind!.thinkNow({ enact: false });
		assert.equal(feelings.of('Ann'), 'loving');
		assert.ok(Math.abs(feelings.levelOf('Ann', 'loving') - 0.6) < 1e-9, `loving 0.9, 3 paces ahead: two thirds as salient, not ${feelings.levelOf('Ann', 'loving')}`);
		await director.character('Bram')!.mind!.thinkNow({ enact: false });
		assert.equal(feelings.of('Bram'), undefined, 'he feels nothing for her');
		const toward = ():number => director.character('Ann')!.persona.memory.feelingsToward(director.time).get('Bram')!.loving!;
		assert.ok(toward() > 0.89, 'where she saw him is kept with no feeling of the moment');
		director.tick(100);
		await director.character('Ann')!.mind!.thinkNow({ enact: false });
		assert.equal(feelings.of('Ann'), undefined, 'at her side all along, he is no news: it fades');
		// How much of what she feels for him, two thirds as salient, seeing him stirs.
		const awayFor = async (seconds:number):Promise<number> => {
			points.Bram = [0, -300];
			await director.character('Ann')!.mind!.thinkNow({ enact: false });
			director.tick(seconds);
			points.Bram = [0, -3];
			await director.character('Ann')!.mind!.thinkNow({ enact: false });
			return feelings.levelOf('Ann', 'loving') / (toward() * 2 / 3);
		};
		assert.ok(Math.abs(await awayFor(60) - 0.25) < 1e-9, 'back after a minute, a quarter as much');
		assert.ok(Math.abs(await awayFor(200) - 1) < 1e-9, 'back after a while, all of it');
		director.dispose();
	});

	it('stirs each character of a collective by what it feels toward whom it sees, not the collective\'s mind', async () => {
		const points:{ [id:string]:[number, number] } = { Ann: [0, 0], Cy: [2, 0], Bram: [0, -3] };
		const director = await new ArcDirector<Body>()
			.addFake({ chat: () => WAIT_REPLY })
			.withVerbs((v) => v.addStock().addStockCollective())
			.withDefaultKit(KIT)
			.withFeelings()
			.withWorld({ find: (id) => (points[id] ? { id, paragraph: '' } : undefined) })
			.withSight({ look: ({ id }) => ({ self: { id, point: points[id], facing: [0, -1] }, objects: Object.keys(points).filter((o) => o !== id).map((o) => ({ id: o, point: points[o], tags: ['character'] })) }) })
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.addCharacter('Bram')
			.addCollective('Hive', { mind: { intrusionThreshold: 99 }, characters: {
				Ann: { memories: [{ text: (name) => `${name('Bram')} carried me home through the snow.`, feelings: { loving: 0.9 } }] },
				Cy: { memories: [{ text: (name) => `${name('Bram')} burned my barn.`, feelings: { angry: 0.8 } }] },
			} })
			.connect();
		const feelings = director.getFeelings()!;
		await director.collective('Hive')!.mind!.thinkNow({ enact: false });
		assert.equal(feelings.of('Ann'), 'loving');
		assert.equal(feelings.of('Cy'), 'angry');
		assert.equal(feelings.levelOf('Ann', 'angry'), 0, 'each its own');
		director.dispose();
	});

	it('brings a collective with no commander a memory of each of three of its characters, the one feeling most first', async () => {
		const prompts:string[] = [];
		let view = '';
		const director = await new ArcDirector<Body>()
			.addFake({ chat: (req) => {
				prompts.push(String(req.messages.at(-1)?.content));
				return WAIT_REPLY;
			} })
			.withVerbs((v) => v.addStock().addStockCollective())
			.withDefaultKit(KIT)
			.withFeelings()
			.withSenses((s) => s.add('sight', () => view))
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.addCollective('Hive', { mind: {}, characters: {
				Bo: { memories: [{ text: 'I fetched water from the Well.', tags: ['Well'] }] },
				Cy: { memories: [{ text: 'I lost my ring down the Well.', tags: ['Well'] }] },
				Ann: { memories: [{ text: 'I nearly drowned in the Well.', tags: ['Well'] }] },
			} })
			.connect();
		director.getFeelings()!.stir('Ann', { afraid: 0.9 });
		director.getFeelings()!.stir('Bo', { happy: 0.3 });
		await director.collective('Hive')!.mind!.thinkNow({ enact: false });
		view = 'Well 3 paces in front of you.';
		prompts.length = 0;
		await director.collective('Hive')!.mind!.thinkNow({ enact: false });
		const unbidden = [...prompts[0].matchAll(/\[unbidden: ([^\]]*)\]/g)].map((m) => m[1]);
		assert.deepEqual(unbidden, ['Ann nearly drowned in the Well.', 'Bo fetched water from the Well.', 'Cy lost Cy\'s ring down the Well.'], prompts[0]);
		director.dispose();
	});

	it('brings to mind most readily a memory felt as the mood blends: a surprise gift in a happy surprise', async () => {
		const unbidden = async (levels:{ [id:string]:number }):Promise<string> => {
			const prompts:string[] = [];
			let view = '';
			const director = await new ArcDirector<Body>()
				.addFake({ chat: (req) => {
					prompts.push(String(req.messages.at(-1)?.content));
					return WAIT_REPLY;
				} })
				.withVerbs((v) => v.addStock())
				.withDefaultKit(KIT)
				.withFeelings()
				.withSenses((s) => s.add('sight', () => view))
				.onVerb((call) => ({ status: 'ok', verb: call.verb }))
				.addCharacter('Able', { mind: {}, memories: [
					{ text: 'I played the Fiddle at the fair.', tags: ['Fiddle'], feelings: { happy: 0.9 } },
					{ text: 'I got the Fiddle as a gift out of the blue.', tags: ['Fiddle'], feelings: { happy: 0.9, surprised: 0.6 } },
				] })
				.connect();
			director.getFeelings()!.stir('Able', levels);
			await director.character('Able')!.mind!.thinkNow({ enact: false });
			view = 'Fiddle 2 paces in front of you.';
			prompts.length = 0;
			await director.character('Able')!.mind!.thinkNow({ enact: false });
			director.dispose();
			return /\[unbidden: ([^\]]*)\]/.exec(prompts[0])?.[1] ?? '';
		};
		assert.match(await unbidden({ happy: 1 }), /at the fair/, 'happy alone: as alike, the first');
		assert.match(await unbidden({ happy: 1, surprised: 1 }), /gift/);
	});

	it('brings to mind more readily a memory of what it cares about', async () => {
		// Fishing one way, a plain memory another, the trout toward fishing and the swim away, both as near what it sees.
		const meaning = (text:string):number[] => (text === 'I love fishing.' ? [1, 0, 0] : /^I (remember|once|met|used|sold|talked)/.test(text) ? [0, 1, 0]
			: /trout/.test(text) ? [1, 0, 1] : /swam/.test(text) ? [-1, 0, 1] : [0, 0, 1]);
		const unbidden = async (interests:string[], inHive = false):Promise<string> => {
			const prompts:string[] = [];
			let view = '';
			const able = { interests, memories: [{ text: 'I swam in the Pond.', tags: ['Pond'] }, { text: 'I caught a trout in the Pond.', tags: ['Pond'] }] };
			const director = new ArcDirector<Body>()
				.addFake({ chat: (req) => {
					prompts.push(String(req.messages.at(-1)?.content));
					return WAIT_REPLY;
				}, embed: (texts) => texts.map(meaning), models: { main: 'fake', embed: { id: 'embed', embedding: true } } })
				.withVerbs((v) => v.addStock().addStockCollective())
				.withDefaultKit(KIT)
				.withSenses((s) => s.add('sight', () => view))
				.onVerb((call) => ({ status: 'ok', verb: call.verb }));
			await (inHive ? director.addCollective('Hive', { mind: {}, characters: { Able: able } }) : director.addCharacter('Able', { ...able, mind: {} })).connect();
			const mind = (inHive ? director.collective('Hive') : director.character('Able'))!.mind!;
			await mind.thinkNow({ enact: false });
			view = 'Pond 5 paces in front of you.';
			prompts.length = 0;
			await mind.thinkNow({ enact: false });
			director.dispose();
			return /\[unbidden: ([^\]]*)\]/.exec(prompts[0])?.[1] ?? '';
		};
		assert.match(await unbidden([]), /swam/, 'as alike, the first');
		assert.match(await unbidden(['I love fishing.']), /trout/);
		assert.match(await unbidden(['I love fishing.'], true), /trout/, 'a collective\'s character, by its own interests');
	});

	it('shows what was always so with no age, and brings nothing to mind unbidden that is still in its conversation', async () => {
		const prompts:string[] = [];
		const director = await new ArcDirector<Body>()
			.addFake({ chat: (req) => {
				prompts.push(String(req.messages.at(-1)?.content));
				return WAIT_REPLY;
			} })
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.withSenses((s) => s.add('sight', () => 'Well 3 paces in front of you.'))
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.addCharacter('Able', { mind: { intrusionThreshold: 0.1 }, memories: [{ text: 'My father dug this Well.', timestamp: -Infinity }] })
			.connect();
		const mind = director.character('Able')!.mind!;
		assert.deepEqual(await mind.memory.recall({ query: 'Well' }), ['Your father dug this Well.']);
		mind.pushEvent({ kind: 'HeardSpeech', text: (name) => `${name('Bo')} says: "The Well is dry."`, who: ['Bo'], tags: ['speech', 'Well'], remember: true, turn: { speakerID: 'Bo', text: 'The Well is dry.' } });
		await mind.thinkNow({ enact: false });
		director.tick(50);
		await mind.thinkNow({ enact: false });
		assert.doesNotMatch(prompts.join('\n'), /\[unbidden: [^\]]*dry/, 'said a moment ago, it is before it already');
		director.dispose();
	});

	it('brings to mind unbidden what it hears, by the name a stranger gives as well as by who the stranger is', async () => {
		const prompts:string[] = [];
		const director = await new ArcDirector<Body>()
			.addFake({ chat: (req) => {
				prompts.push(String(req.messages.at(-1)?.content));
				return WAIT_REPLY;
			} })
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.addCharacter('Able', { mind: { intrusionThreshold: 0.1 }, memories: [{ text: 'A man named Dave beat me bloody.', timestamp: -Infinity }] })
			.connect();
		const mind = director.character('Able')!.mind!;
		mind.persona.names.name('Traveler', 'Dave', { character: true });
		mind.pushEvent({ kind: 'HeardSpeech', text: (name) => `${name('Traveler')} says: "My name is Dave."`, who: ['Traveler'], tags: ['speech'], turn: { speakerID: 'Traveler', text: 'My name is Dave.' } });
		await mind.thinkNow({ enact: false });
		assert.match(prompts.join('\n'), /\[unbidden: [^\]]*beat you bloody/);
		assert.doesNotMatch(prompts.join('\n'), /- A man named Dave beat you bloody/, 'come to mind unbidden, it is not recalled again');
		director.dispose();
	});

	it('brings nothing to mind unbidden from what its senses showed from the first, nor again, until it changes', async () => {
		let prompt = '';
		let pack = 'carrying: BridgePass.';
		const director = await new ArcDirector<Body>()
			.addFake({ chat: (req) => {
				prompt += req.messages.map((m) => String(m.content)).join('\n');
				return WAIT_REPLY;
			} })
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.withSenses((s) => s.add('pack', () => pack))
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.addCharacter('Able', { mind: { intrusionThreshold: 0.1 }, memories: [{ text: 'Dave beat me bloody.', tags: ['BridgePass'], timestamp: -Infinity }] })
			.connect();
		const mind = director.character('Able')!.mind!;
		const unbidden = async ():Promise<boolean> => {
			director.tick(400);
			prompt = '';
			await mind.thinkNow({ enact: false });
			return /\[unbidden: [^\]]*beat you bloody/.test(prompt);
		};
		assert.ok(!(await unbidden()), 'carried from the first');
		assert.ok(!(await unbidden()), 'carried all along');
		pack = 'carrying: BridgePass, Lantern.';
		assert.ok(await unbidden(), 'its pack changed');
		director.dispose();
	});

	it('finds nothing new before a thought of its ends well, then what that thought did not sense, and the same after a load', async () => {
		const director = await new ArcDirector<Body>()
			.addFake({ chat: () => WAIT_REPLY })
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.withSenses((s) => s.add('sight', () => 'Gate 1 pace ahead.').add('ammo', () => new SenseReading('Arrows: 2. Wind: 4 knots.', ['Arrows: 2'])))
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.addCharacter('Able', { mind: {} })
			.addCharacter('Bo', { mind: {} })
			.connect();
		const memory = (id:string) => director.character(id)!.mind!.memory;
		assert.equal(memory('Able').noteNew({ sight: 'Gate 1 pace ahead. Wolf 9 paces behind you.' }), '', 'its first thought');
		await director.character('Able')!.mind!.thinkNow({ enact: false });
		const later = { sight: 'Gate 2 paces ahead. Wolf behind you.', ammo: new SenseReading('Arrows: 3. Wind: 5 knots.', ['Arrows: 3']) };
		assert.equal(memory('Able').noteNew(later), 'Wolf behind you.\nArrows: 3', 'numbers aside in plain text, as written in a reading');
		assert.equal(memory('Able').noteNew(later), 'Wolf behind you.\nArrows: 3', 'no thought has ended since');
		director.load(JSON.parse(JSON.stringify(director.toJSON())));
		assert.equal(memory('Able').noteNew({ sight: 'Gate 3 paces ahead.', ammo: new SenseReading('', ['Arrows: 2']) }), '', 'as before the save');
		assert.equal(memory('Bo').noteNew({ sight: 'Wolf behind you.' }), '', 'it never thought before the save');
		director.dispose();
	});

	it('recalls by the name a stranger gave of what was said to it, beside who the stranger is', async () => {
		const prompts:string[] = [];
		const director = await new ArcDirector<Body>()
			.addFake({ chat: (req) => {
				prompts.push(String(req.messages.at(-1)?.content));
				return WAIT_REPLY;
			} })
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.addCharacter('Able', { mind: { intrusionThreshold: 99 }, memories: [{ text: 'A man named Dave beat me bloody.', timestamp: -Infinity }] })
			.connect();
		const mind = director.character('Able')!.mind!;
		mind.persona.names.name('Traveler', 'Dave', { character: true });
		mind.pushEvent({ kind: 'HeardSpeech', text: (name) => `${name('Traveler')} says: "I am Dave."`, who: ['Traveler'], tags: ['speech'], turn: { speakerID: 'Traveler', text: (name) => `I am ${name('Traveler')}.` } });
		await mind.thinkNow({ enact: false });
		assert.match(prompts.join('\n'), /- A man named Dave beat you bloody/);
		director.dispose();
	});

	it('counts each prompt a pinned memory is in as a use, so once its pin runs out it fades from then', async () => {
		const director = await new ArcDirector<Body>()
			.addFake({ chat: () => WAIT_REPLY })
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.addCharacter('Able', { mind: {} })
			.connect();
		const goal = director.character('Able')!.persona.memory.add({ text: 'Goal reached: bought Bread.', pinned: true, pinnedForThoughts: 2, timestamp: 0 });
		director.tick(300);
		await director.character('Able')!.mind!.thinkNow({ enact: false });
		assert.equal(goal.usedAt, director.time);
		director.dispose();
	});

	it('saves a memory that never fades as one that never fades, and a broken number as unset', async () => {
		const director = await new ArcDirector<Body>()
			.addFake({ chat: () => WAIT_REPLY })
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.addCharacter('Ann', { memories: [{ text: 'I married Bram.', stability: Infinity }, { text: 'A cart passed.', weight: NaN }] })
			.connect();
		director.load(JSON.parse(JSON.stringify(director.toJSON())));
		const [vow, cart] = director.character('Ann')!.persona.memory.all();
		assert.ok(director.character('Ann')!.persona.memory.recallChanceOf(vow, 100 * 365 * 86_400) > 0.99, 'a century on');
		assert.equal(cart.weight, undefined, 'unset: as heavy as any');
		director.dispose();
	});

	it('forgets what faded for every runner at once, a character with no mind too, as fast as the director says', async () => {
		const director = await new ArcDirector<Body>()
			.addFake({ chat: () => WAIT_REPLY })
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			// A day of memory a second, and room for two plain memories.
			.withMind({ forgetfulness: 86_400, maxEpisodic: 2 })
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.addCharacter('Able', { mind: { forgetfulness: 0 } })
			.addCharacter('Bo')
			.connect();
		const [able, bo] = ['Able', 'Bo'].map((id) => director.character(id)!.persona.memory);
		for (const text of ['A cart passed.', 'A dog barked.', 'It rained.']) {
			able.add({ text });
			bo.add({ text });
		}
		assert.equal(bo.all().length, 2, 'the director\'s cap');
		// About two months on: an episode never used again is forgotten.
		director.tick(70);
		director.forgetFaded();
		assert.deepEqual(bo.all(), [], 'faded, with no mind to sleep');
		assert.equal(able.all().length, 2, 'its own mind forgets nothing');
		director.dispose();
	});

	it('brings a heavy memory to mind unbidden by meaning alone, above what a plain memory comes to', async () => {
		const prompts:string[] = [];
		// Fire is one meaning, a plain memory another, the rest a third.
		const meaning = (text:string):number[] => (/fire|flame/i.test(text) ? [1, 0, 0] : /^I (remember|once|met|used|sold|talked)/.test(text) ? [0, 1, 0] : [0, 0, 1]);
		let view = '';
		const director = await new ArcDirector<Body>()
			.addFake({ chat: (req) => {
				prompts.push(String(req.messages.at(-1)?.content));
				return WAIT_REPLY;
			}, embed: (texts) => texts.map(meaning), models: { main: 'fake', embed: { id: 'embed', embedding: true } } })
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.withSenses((s) => s.add('sight', () => view))
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.addCharacter('Able', { mind: {}, memories: [{ text: 'The fire took my brother.', weight: 3 }, { text: 'My cousin stole the fire iron.' }] })
			.connect();
		await director.character('Able')!.mind!.thinkNow({ enact: false });
		view = 'Barn 20 paces to your left: flames pour from its roof.';
		prompts.length = 0;
		await director.character('Able')!.mind!.thinkNow({ enact: false });
		assert.match(prompts[0], /\[unbidden: .*The fire took your brother\./);
		director.dispose();
	});

	it('throws at connect on a model name never added', async () => {
		await assert.rejects(
			new ArcDirector<Body>().addFake().withVerbs((v) => v.addStock()).withDefaultKit(KIT).onVerb(() => ({ status: 'ok' }))
				.addCharacter('Able', { mind: { model: 'huge' } }).connect(),
			/'Able' names model 'huge', which was never added/,
		);
	});
});

describe('System One fallback', () => {
	it('asks the next System One when the runner\'s own fails, and rests the failed one', async () => {
		const asked:string[] = [];
		const ran:string[] = [];
		const director = await new ArcDirector<Body>()
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.onVerb((call) => {
				ran.push(String(call.args.target));
				return { status: 'ok', verb: call.verb };
			})
			.addFake({ name: 'cloud', pick: async () => {
				asked.push('cloud');
				throw new Error('503');
			} })
			.addFake({ name: 'local', pick: async () => {
				asked.push('local');
				return 'flee';
			} })
			.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
			.addCharacter('Scout', { systemOne: 'cloud' })
			.connect();
		const scout = director.character('Scout')!;
		await scout.enact(parseArc('choose("hold", hold=go_to(EastGate), flee=go_to(Keep))', scout.verbs));
		assert.deepEqual(asked, ['cloud', 'local']);
		assert.equal(ran.at(-1), 'Keep');
		await scout.enact(parseArc('choose("hold", hold=go_to(EastGate), flee=go_to(Keep))', scout.verbs));
		assert.deepEqual(asked, ['cloud', 'local', 'cloud', 'local'], 'its own is always asked first, even resting');
		director.dispose();
	});
});

describe('decision models', () => {
	it('tells a decision model by the catalog: it picks at its server\'s System One endpoint, and is never the default', async () => {
		const catalog = { models: [
			{ key: 'skaldic-laya', type: 'decision', size_bytes: 4.5e8, loaded_instances: [], capabilities: { vision: false, trained_for_tool_use: false } },
			{ key: 'google/gemma-4-e2b', type: 'llm', size_bytes: 4.4e9, loaded_instances: [{ id: 'google/gemma-4-e2b' }], capabilities: { vision: true, trained_for_tool_use: true, reasoning: { allowed_options: ['off', 'on'] } } },
		] };
		const director = await new ArcDirector<Body>()
			.addLMStudio({
				fetch: async (input) => new Response(String(input).endsWith('/api/v1/models') ? JSON.stringify(catalog) : '{}', { status: String(input).endsWith('/api/v1/models') ? 200 : 404 }),
				models: { local: 'skaldic-laya', main: {} },
			})
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.onVerb(() => ({ status: 'ok' }))
			.addCharacter('Able', { mind: {} })
			.connect();
		assert.equal(director.getModel('local')?.systemOneURL, 'http://127.0.0.1:1234/v1/systemone');
		assert.equal(director.getModel()?.id, 'google/gemma-4-e2b', 'the server\'s chat pick, loaded already');
		director.dispose();
	});
});

describe('shared inference', () => {
	it('thinks on another director\'s provider without looking its models up again', async () => {
		const catalog = { models: [{ key: 'google/gemma-4-e2b', type: 'llm', size_bytes: 4.4e9, loaded_instances: [{ id: 'google/gemma-4-e2b' }], capabilities: {} }] };
		let asked = 0;
		const fetch = async (input:string | URL | Request) => {
			asked += 1;
			return new Response(String(input).endsWith('/api/v1/models') ? JSON.stringify(catalog) : '{}', { status: String(input).endsWith('/api/v1/models') ? 200 : 404 });
		};
		const source = await new ArcDirector<Body>().addLMStudio({ fetch, models: { main: { maxParallel: 3 } } }).connect();
		const before = asked;
		const director = await new ArcDirector<Body>()
			.addLMStudio({ fetch, models: { main: {} } })
			.addProvider(source.getLMStudio()!)
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.onVerb(() => ({ status: 'ok' }))
			.addCharacter('Able', { mind: {} })
			.connect();
		assert.equal(asked, before, 'no second lookup');
		assert.equal(director.getModel()?.id, 'google/gemma-4-e2b');
		assert.equal(director.getModel()?.slots.maxParallel, 3, 'the source\'s spec, not its own');
		director.dispose();
		source.dispose();
	});

	it('runs a model whose spec names no context or slots as the server has it loaded', async () => {
		const server:{ loaded?:{ slots:number; slotContext:number } } = {};
		const director = await new ArcDirector<Body>()
			.addProvider(new ModelProvider('mine', { chat: async () => ({ content: 'wait()', toolCalls: [] }), loadedAs: () => server.loaded }).configure({ models: { main: {} } }))
			.connect();
		const model = director.getModel()!;
		assert.deepEqual([model.slots.maxParallel, model.slotContext()], [4, undefined], 'not known yet');
		server.loaded = { slots: 2, slotContext: 4096 };
		assert.deepEqual([model.slots.maxParallel, model.slotContext()], [2, 4096]);
		director.dispose();
	});

	it('sizes each thought to its slot\'s share of the context', async () => {
		const director = await new ArcDirector<Body>()
			.addFake({ models: { fake: { contextLength: 32768, maxParallel: 4 } } })
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.onVerb(() => ({ status: 'ok' }))
			.addCharacter('Able', { mind: {} })
			.connect();
		assert.equal(director.getModel()?.slotContext(), 8192);
		assert.equal(director.character('Able')!.mind!.thinksWith.contextTokens, 8192, 'a quarter of the context, as LM Studio gives each of 4 slots');
		director.dispose();
	});
});

describe('reaching goals', () => {
	type GoalBody = { id:string; done:boolean };

	/** A director whose one character is told, by `state`, whether it has a `Loaf`, and thinks once with `reply`. */
	function goalDirector(goals:CharacterSpec<GoalBody>['goals'], state:{ done:boolean }, replies:string[] = []):ArcDirector<GoalBody> {
		let turn = 0;
		return new ArcDirector<GoalBody>()
			.withPriorityMindQueue({ processInterval: 0 })
			.withMind({ rethinkInterval: 100 })
			.withIntervals({ watch: 0, think: 0 })
			.addFake({ chat: () => ({ content: replies[turn++] ?? JSON.stringify({ steps: [{ verb: 'wait' }] }), toolCalls: [] }) })
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.onVerb((call) => ({ status: 'ok', verb: call.verb }))
			.withWorld({ find: (id) => ({ id, done: state.done }), getNamed: (name) => (name === 'hasLoaf' ? { kind: 'bool', value: state.done } : undefined) })
			.addCharacter('Baker', { mind: { rethinkingThreshold: 0, skipStart: true }, kit: KIT, goals });
	}

	const goalsOf = (d:ArcDirector<GoalBody>):string[] => d.character('Baker')!.persona.goals.map((g) => g.text);
	const pinnedOf = (d:ArcDirector<GoalBody>):string[] => d.character('Baker')!.persona.memory.pinned().map((m) => m.text);

	for (const [how, until] of [['a watch', 'hasLoaf'], ['a predicate', (body:GoalBody | undefined) => !!body?.done]] as const) {
		it(`ends a goal when ${how} holds, pins it for a few thoughts, and tells whoever listens`, async () => {
			const state = { done: false };
			const heard:string[] = [];
			const d = await goalDirector([{ text: 'Buy a Loaf', until }, { text: 'Stay open' }], state)
				.withGoals({ onReached: (id, goal) => heard.push(`${id}: ${goal.text}`) })
				.connect();
			d.tick(1);
			assert.deepEqual(goalsOf(d), ['Buy a Loaf', 'Stay open'], 'not yet');
			state.done = true;
			d.tick(1);
			assert.deepEqual(goalsOf(d), ['Stay open']);
			assert.deepEqual(pinnedOf(d), ['Goal reached: Buy a Loaf']);
			assert.deepEqual(heard, ['Baker: Buy a Loaf']);
			d.dispose();
		});
	}

	it('asks only as often as its interval to think says', async () => {
		let asked = 0;
		const d = await goalDirector([{ text: 'Buy a Loaf', until: () => {
			asked += 1;
			return false;
		} }], { done: false }).withIntervals({ think: 0.25 }).connect();
		for (let i = 0; i <= 10; i++) {
			d.tick(0.05);
		}
		assert.equal(asked, 2, 'at 0.3 s and 0.55 s, its interval to think, from the first tick');
		d.dispose();
	});

	it('leaves a goal with no until to the mind, whose finish_goal ends it; one with an until is not its to end', async () => {
		const step = (goal:string):string => JSON.stringify({ steps: [{ verb: 'finish_goal', goal }] });
		const d = await goalDirector([{ text: 'Feel at home' }, { text: 'Buy a Loaf', until: 'hasLoaf' }], { done: false }, [step('Buy a Loaf'), step('Feel at home')]).connect();
		const baker = d.character('Baker')!;
		await baker.mind!.thinkNow();
		assert.deepEqual(goalsOf(d), ['Feel at home', 'Buy a Loaf'], 'the world says when that one ends');
		assert.match(showNamingText(baker.mind!.lastResult?.reason ?? ''), /ends by itself/);
		await baker.mind!.thinkNow();
		assert.deepEqual(goalsOf(d), ['Buy a Loaf']);
		assert.deepEqual(pinnedOf(d), ['Goal reached: Feel at home']);
		d.dispose();
	});

	it('finish_goal and set_goal read a goal written in another case or without its closing stop as that goal', async () => {
		const d = await goalDirector([{ text: 'Feel at home.' }, { text: 'Sleep well' }], { done: false }).connect();
		const mind = d.character('Baker')!.mind!;
		const perform = (verb:string, goal:string):ReturnType<typeof mind.perform> => mind.perform({ verb, args: { goal } }, d.character('Baker') as never);
		await perform('set_goal', 'sleep well.');
		assert.deepEqual(goalsOf(d), ['Feel at home.', 'sleep well.'], 'the same goal, not a second');
		assert.equal((await perform('finish_goal', 'feel at home'))?.status, 'ok');
		assert.deepEqual(goalsOf(d), ['sleep well.']);
		d.dispose();
	});

	it('finish_goal by a character of a collective reads that character\'s own goals', async () => {
		const d = await goalDirector([{ text: 'Feel at home' }], { done: false }).connect();
		const baker = d.character('Baker')!;
		const mind = baker.mind!;
		const perform = (goal?:string):ReturnType<typeof mind.perform> => mind.perform({ verb: 'finish_goal', args: goal ? { goal } : {} }, { id: 'Ash' } as never);
		baker.persona.goals.push({ text: '[Ash] Hold the gate' });
		assert.equal((await perform('Feel at home'))?.status === 'ok', false, 'not its goal to finish');
		assert.equal((await perform())?.status === 'ok', true, 'with no name, its own');
		assert.deepEqual(goalsOf(d), ['Feel at home']);
		d.dispose();
	});

	it('drop_goal by a character of a collective reads that character\'s own goals', async () => {
		const d = await goalDirector([{ text: 'Feel at home' }], { done: false }).connect();
		const baker = d.character('Baker')!;
		const mind = baker.mind!;
		const perform = (goal?:string):ReturnType<typeof mind.perform> => mind.perform({ verb: 'drop_goal', args: goal ? { goal } : {} }, { id: 'Ash' } as never);
		baker.persona.goals.push({ text: '[Ash] Hold the gate' }, { text: '[Ash] Watch the road' }, { text: 'Sleep well' });
		await perform();
		assert.deepEqual(goalsOf(d), ['Feel at home', '[Ash] Hold the gate', 'Sleep well'], 'with no name, its own last');
		await perform('Hold the gate');
		assert.deepEqual(goalsOf(d), ['Feel at home', 'Sleep well'], 'by name, as it set it');
		await perform('Sleep well');
		assert.deepEqual(goalsOf(d), ['Feel at home', 'Sleep well'], 'not its goal to drop');
		d.dispose();
	});

	it('pins a reached goal for five thoughts, then only recall finds it', async () => {
		const d = await goalDirector([{ text: 'Buy a Loaf', until: 'hasLoaf' }], { done: true }).connect();
		d.tick(1);
		const mind = d.character('Baker')!.mind!;
		for (let i = 0; i < 4; i++) {
			await mind.thinkNow({ enact: false });
		}
		assert.deepEqual(pinnedOf(d), ['Goal reached: Buy a Loaf']);
		await mind.thinkNow({ enact: false });
		assert.deepEqual(pinnedOf(d), []);
		assert.deepEqual(d.character('Baker')!.persona.memory.recall({ query: 'Loaf', k: 1 }).map((m) => m.text), ['Goal reached: Buy a Loaf']);
		d.dispose();
	});

	it('takes a saved goal\'s test from the spec again; a reached one stays reached', async () => {
		const state = { done: false };
		const goals:CharacterSpec<GoalBody>['goals'] = [{ text: 'Buy a Loaf', until: (body) => !!body?.done }, { text: 'Sell a Pie', until: 'hasLoaf' }];
		const first = await goalDirector(goals, state).connect();
		const saved = JSON.parse(JSON.stringify(first.toJSON()));
		first.dispose();
		const next = await goalDirector(goals, state).connect();
		next.load(saved);
		state.done = true;
		next.tick(1);
		assert.deepEqual(goalsOf(next), []);
		const reached = JSON.parse(JSON.stringify(next.toJSON()));
		next.load(reached);
		assert.deepEqual(goalsOf(next), []);
		next.dispose();
	});

	it('throws at connect on a goal watch that does not read', async () => {
		await assert.rejects(goalDirector([{ text: 'Buy a Loaf', until: 'hasLoaf &&' }], { done: false }).connect());
	});
});

describe('the game\'s own watches', () => {
	/**
	 * Guard, with `spec`, in a world where `night` is a watch of the game's, which notes each runner it is asked of
	 * (`asked`), and `views` counts each view of the world built for Guard (its own values, read once a view).
	 * Every verb runs at once and is noted in `ran`; the world finds a body for a capitalized name, but none for `Ghost` or a gamemaster.
	 */
	async function watchman(spec:CharacterSpec<Body> = {}, more:(d:ArcDirector<Body>)=>ArcDirector<Body> = (d) => d) {
		const flags = { night: false, views: 0 };
		const asked:string[] = [];
		const ran:string[] = [];
		const director = await more(new ArcDirector<Body>()
			.withVerbs((v) => v.addStock())
			.withDefaultKit(KIT)
			.onVerb((call) => {
				ran.push(`${call.verb} ${String(call.args.target ?? '')}`);
				return { status: 'ok', verb: call.verb };
			})
			.withWorld({
				find: (id) => (/^[A-Z]/.test(id) && id !== 'Ghost' && id !== 'Narrator' ? { paragraph: scene(), id } : undefined),
				getFields: (body, viewer) => {
					if (body === viewer && body.id === 'Guard') {
						flags.views += 1;
					}
					return undefined;
				},
			})
			.addWatches({ night: (body, runner) => {
				asked.push(runner.id);
				return flags.night;
			} })
			.addCharacter('Guard', spec)
			.addCharacter('Ghost'))
			.connect();
		flags.views = 0;
		const tick = async (n:number):Promise<void> => {
			for (let i = 0; i < n; i++) {
				director.tick(1);
				await sleep(5);
			}
		};
		return { director, flags, asked, ran, tick };
	}

	it('starts a law on its watch\'s name and builds no view of the world to ask it, until another law asks an expression', async () => {
		const { director, flags, ran, tick } = await watchman({ laws: [{ name: 'bed', watch: 'night', arc: 'go_to(Bed)' }] });
		await tick(3);
		assert.deepEqual([ran, flags.views], [[], 0], 'asked every tick, and no view built for it');
		flags.night = true;
		await tick(2);
		assert.deepEqual(ran, ['go_to Bed']);
		director.dispose();
		const mixed = await watchman({ laws: [{ name: 'bed', watch: 'night', arc: 'go_to(Bed)' }, { name: 'hurt', watch: 'isHurt(me)', arc: 'go_to(Well)' }] });
		await mixed.tick(2);
		assert.ok(mixed.flags.views > 0, 'an expression builds the view');
		mixed.director.dispose();
	});

	it('ends a wait and a routine on its name', async () => {
		const { director, flags, ran, tick } = await watchman({ routine: { arc: 'wait(seconds=600, until=night)\ngo_to(Tavern)' } });
		await tick(3);
		assert.deepEqual(ran, []);
		flags.night = true;
		await tick(2);
		assert.equal(ran[0], 'go_to Tavern', 'the wait ends');
		assert.equal(flags.views, 0);
		director.dispose();
		const day = await watchman({ routine: { arc: 'go_to(Square)\nwait(seconds=1)', until: 'night' } });
		await day.tick(3);
		assert.ok(day.ran.includes('go_to Square'));
		day.flags.night = true;
		await day.tick(1);
		day.ran.length = 0;
		await day.tick(3);
		assert.deepEqual(day.ran, [], 'the routine stops while its until holds');
		day.director.dispose();
	});

	it('reads as its answer by name, in an expression too, and asks no character with no body', async () => {
		const { director, flags, asked } = await watchman({}, (d) => d.addFake().addGamemaster('Narrator'));
		assert.deepEqual(['night', '!night', 'night && true'].map((watch) => director.isMet('Guard', watch)), [false, true, false]);
		flags.night = true;
		assert.deepEqual(['night', '!night', 'night && true'].map((watch) => director.isMet('Guard', watch)), [true, false, true]);
		asked.length = 0;
		assert.equal(director.isMet('Ghost', 'night'), false);
		assert.deepEqual(asked, [], 'a character with no body is not asked');
		assert.equal(director.isMet('Narrator', 'night'), true);
		assert.equal(director.isMet('Guard', (body, runner) => body?.id === 'Guard' && runner.id === 'Guard'), true, 'a condition is handed the body and the runner');
		assert.equal(director.isMet('Narrator', (body, runner) => body === undefined && runner.id === 'Narrator'), true, 'a runner with no body is handed none');
		director.dispose();
	});

	it('refuses a step whose requirement names it while it is false', async () => {
		const { director, flags } = await watchman({}, (d) => d.withRequirements([{ verb: 'go_to', condition: 'night', reason: 'only by night' }]));
		const guard = director.character('Guard')!;
		const refused = await guard.enact(parseArcText('go_to(Bed)', guard.activeVerbs()));
		assert.deepEqual([refused.status, showNamingText(refused.reason ?? '', (id) => id)], ['failed', 'only by night']);
		flags.night = true;
		assert.equal((await guard.enact(parseArcText('go_to(Bed)', guard.activeVerbs()))).status, 'ok');
		director.dispose();
	});

	it('adds call by call, drops by name, and is false where it throws, which is logged', async () => {
		const logged:string[] = [];
		let days = 0;
		const { director } = await watchman({}, (d) => d.addWatches({ day: () => ++days > 0, broken: () => {
			throw new Error('no sky');
		} }).onLog((entry) => logged.push(entry.message)));
		assert.deepEqual(['night', 'day', 'broken'].map((watch) => director.isMet('Guard', watch)), [false, true, false], 'a second call keeps the first');
		assert.deepEqual(logged, ['watch broken: no sky']);
		director.removeWatches('day').isMet('Guard', 'day');
		assert.equal(days, 1, 'one dropped is not asked');
		assert.throws(() => director.addWatches({ me: () => true }), /'me'/);
		assert.throws(() => director.addWatches({ 'night falls': () => true }), /'night falls'/);
		director.dispose();
	});

	it('hands each unit a collective\'s law reaches', async () => {
		const { director, asked, tick } = await watchman({}, (d) => d.addFake().addCollective('Patrol', { kit: KIT, characters: { Ash: { kit: KIT }, Nyx: { kit: KIT } }, laws: [{ name: 'bed', watch: 'night', arc: 'go_to(Bed)' }] }));
		await tick(2);
		assert.deepEqual(['Ash', 'Nyx'].map((id) => asked.includes(id)), [true, true]);
		director.dispose();
	});

	it('goes by a saved law on its name, and never starts one whose name the game no longer has', async () => {
		const law = { laws: [{ name: 'bed', watch: 'night', arc: 'go_to(Bed)' }] };
		const before = await watchman(law);
		const saved = before.director.toJSON();
		before.director.dispose();
		const after = await watchman();
		after.director.load(saved);
		after.flags.night = true;
		await after.tick(2);
		assert.deepEqual(after.ran, ['go_to Bed']);
		after.director.dispose();
		const gone = await watchman();
		gone.director.removeWatches('night').load(saved);
		await gone.tick(2);
		assert.deepEqual(gone.ran, []);
		gone.director.dispose();
	});

	it('throws at wiring for a name a dial also has', async () => {
		await assert.rejects(watchman({ kit: { ...KIT, dials: ['night'] } }, (d) => d.withDials((dials) => dials.add('night', { get: () => 1 }))), /two things called 'night', the game's watch and DialsFeature's/);
	});
});

describe('the host\'s own watch functions and stringifiers', () => {
	it('adds functions call by call and drops them by name, over the built-in ones, numbers to the decimals it sets, and keeps what it builds catalogs from to itself', () => {
		const times = (k:number):NativeFn => ([n]) => ({ kind: 'number', value: (n?.kind === 'number' ? n.value : 0) * k });
		const director = new ArcDirector<{ id:string }>()
			.withVerbs((v) => v.addStock())
			.withWorld({ find: (id) => ({ id }) })
			.addFunctions({ double: times(2) })
			.addFunctions({ triple: times(3), count: times(10) })
			.withStringifiers({ decimals: 2 })
			.withDefaultKit({ verbs: ['wait'] })
			.addCharacter('Ann');
		const tripled = director.evaluate('Ann', 'triple(2)');
		assert.deepEqual(tripled.value, { kind: 'number', value: 6 });
		assert.deepEqual(director.evaluate('Ann', 'double(2)').value, { kind: 'number', value: 4 }, 'a second call keeps the first');
		assert.deepEqual(director.evaluate('Ann', 'count(4)').value, { kind: 'number', value: 40 }, 'over a built-in of the same name');
		const ann = director.character('Ann')!;
		assert.equal(stringifyVal(tripled.value, director.catalogOf(ann)), '6', 'a whole number bare');
		assert.equal(stringifyVal(director.evaluate('Ann', 'triple(0.25)').value, director.catalogOf(ann)), '0.75');
		assert.ok(director.removeFunctions('double').evaluate('Ann', 'double(2)').error, 'one removed is gone');
		assert.ok(!('buildCatalog' in lib), 'the catalog and what it is built from are internal');
		director.dispose();
	});
});

/** A director on a fake model answering `chat`, its host verbs run by `onVerb`, and a mind for each of `ids` that does not think to start. */
async function impactDirector(chat:(req:ChatRequest)=>ChatResponse, onVerb:Parameters<ArcDirector<Body>['onVerb']>[0], ids:string[], rethinkingThreshold?:number):Promise<ArcDirector<Body>> {
	const director = new ArcDirector<Body>()
		.addFake({ chat })
		.withPriorityMindQueue({ processInterval: 0 })
		.withMind({ rethinkInterval: 1 })
		.withVerbs((v) => v.addStock())
		.withDefaultKit(KIT)
		.onVerb(onVerb)
		.withWorld({ find: (id) => ({ paragraph: scene(), id }) })
		;
	ids.forEach((id) => director.addCharacter(id, { mind: { skipStart: rethinkingThreshold === undefined, rethinkingThreshold } }));
	return director.connect();
}

/** `n` one-second ticks, each given time to run what it starts. */
async function tickFor(director:ArcDirector<Body>, n:number):Promise<void> {
	for (let i = 0; i < n; i++) {
		director.tick(1);
		await sleep(5);
	}
}

const near = (actual:number, expected:number):void => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);

describe('impact', () => {
	/** Keeper and Drifter, whose every host verb runs until stopped, and the minds that thought (only rethinks call for it). */
	const setup = async ():Promise<{ director:ArcDirector<Body>; keeper:Character<Body>; drifter:Character<Body>; thoughts:Set<string> }> => {
		const thoughts = new Set<string>();
		const director = await impactDirector((req) => {
			thoughts.add(req.thread ?? '');
			return WAIT_REPLY;
		}, (call) => call.wait(1000), ['Keeper', 'Drifter']);
		return { director, keeper: director.character('Keeper')!, drifter: director.character('Drifter')!, thoughts };
	};

	it('is 0 with no program, its verb\'s while one step remains, and combines every step that remains', async () => {
		const { director, keeper, drifter } = await setup();
		assert.equal(keeper.impact(), 0);
		void drifter.enact(parseArc('follow(Tom)', drifter.activeVerbs()));
		void keeper.enact(parseArc('go_to(Well) && use(Bucket)', keeper.activeVerbs()));
		await tickFor(director, 1);
		near(drifter.impact(), 0.1);
		near(keeper.impact(), 1 - 0.7 * 0.2);
		director.dispose();
	});

	it('counts each verb once in a loop\'s body, so a loop scores below the same steps in a line', async () => {
		const { director, keeper, drifter } = await setup();
		void keeper.enact(parseArc('go_to(Well) && go_to(Gate)', keeper.activeVerbs()));
		void drifter.enact(parseArc('loop { go_to(Well) && go_to(Gate) && go_to(Mill) }', drifter.activeVerbs()));
		await tickFor(director, 1);
		near(keeper.impact(), 1 - 0.7 * 0.7);
		near(drifter.impact(), 1 - 0.7 * 0.9);
		director.dispose();
	});

	it('is 1 while a law runs', async () => {
		const { director, keeper } = await setup();
		keeper.addLaw({ name: 'guard', watch: '1 > 0', arc: 'go_to(Gate)' });
		await tickFor(director, 1);
		assert.equal(keeper.impact(), 1);
		director.dispose();
	});

	it('lets a rethink wake a mind only while what remains of its program has an impact below its rethinkingThreshold', async () => {
		const { director, keeper, drifter, thoughts } = await setup();
		void drifter.enact(parseArc('follow(Tom)', drifter.activeVerbs()));
		void keeper.enact(parseArc('go_to(Well)', keeper.activeVerbs()));
		await tickFor(director, 4);
		assert.deepEqual([...thoughts], ['Drifter'], 'following is 0.1, below 0.25; walking somewhere is 0.3');
		assert.equal(keeper.liveArc && drifter.liveArc, true, 'neither program was stopped');
		director.dispose();
	});

	it('lets a rethink wake an idle mind, unless its rethinkingThreshold is 0', async () => {
		const { director, drifter, thoughts } = await setup();
		drifter.mind!.settings.rethinkingThreshold = 0;
		director.withMind({});
		await tickFor(director, 4);
		assert.deepEqual([...thoughts], ['Keeper'], 'idle is 0, below 0.25; a threshold of 0 never rethinks');
		assert.equal(director.queue.rethinkSeconds('Drifter'), undefined, 'nor shows rethink seconds');
		director.dispose();
	});

	it('takes a host\'s own impact for a stock verb', async () => {
		const { director, drifter } = await setup();
		director.withVerbs((v) => v.add('follow', { impact: 0.6 }));
		void drifter.enact(parseArc('follow(Tom)', drifter.activeVerbs()));
		await tickFor(director, 1);
		near(drifter.impact(), 0.6);
		director.dispose();
	});
});

describe('retrospect', () => {
	/** Minds that each thought once into their own Arc (`steps` by id), whose every host verb works: the score each one's first Arc end queues a thought at, if any. */
	const arcEnds = async (steps:{ [key:string]:object[] }):Promise<Map<string, number>> => {
		const ended = new Map<string, number>();
		const director = await impactDirector((req) => ({ content: JSON.stringify({ steps: steps[req.thread ?? ''] }), toolCalls: [] }), (call) => ({ status: 'ok', verb: call.verb }), Object.keys(steps), 0);
		const enqueue = director.queue.enqueueArcEnd.bind(director.queue);
		director.queue.enqueueArcEnd = (id, why, score) => {
			ended.set(id, ended.get(id) ?? score);
			enqueue(id, why, score);
		};
		await tickFor(director, 6);
		director.dispose();
		return ended;
	};

	it('looks back at once only after an Arc that changed enough, scored by what ran, even one that ends in wait(until)', async () => {
		const ended = await arcEnds({
			Waiter: [{ verb: 'wait', seconds: 1 }],
			Walker: [{ verb: 'go_to', target: 'Well' }],
			Leader: [{ verb: 'go_to', target: 'Well' }, { verb: 'wait', until: '1 > 0' }],
			Giver: [{ verb: 'give', item: 'Bread', to: 'Tom' }],
			Talker: [{ verb: 'say', text: 'Fine day.' }],
		});
		assert.equal(ended.has('Waiter'), false, 'a wait is 0.2, not above 1 - 0.75');
		near(ended.get('Walker')!, 0.3);
		assert.ok(ended.has('Leader'), 'a reply ending in wait(until) still looks back once its Arc ends');
		assert.ok(ended.get('Giver')! > ended.get('Talker')!, 'a finished trade outranks a finished line');
	});

	it('always looks back after a failed Arc, at least at FAILED_ARC_SCORE', async () => {
		const ended = await arcEnds({ Waiter: [{ verb: 'wait', seconds: 1, until: '1 > 2' }] });
		assert.equal(ended.get('Waiter'), FAILED_ARC_SCORE);
	});

	it('counts the branch an if took, and nothing of the one it did not', async () => {
		const give = { verb: 'give', item: 'Bread', to: 'Tom' };
		const ended = await arcEnds({
			Taken: [{ verb: 'if', cond: [{ verb: 'pass' }], arc: [give] }],
			Untaken: [{ verb: 'if', cond: [{ verb: 'pass' }], arc: [{ verb: 'wait', seconds: 0 }], else: [give] }],
		});
		near(ended.get('Taken')!, 0.8);
		assert.equal(ended.has('Untaken'), false, 'only the wait ran: 0.2');
	});
});

describe('events that go on', () => {
	it('keeps one that lasts in events past the thought that read it, where it is, till it is ended, through a save too', async () => {
		const at:{ [id:string]:number[] } = { Ann: [0, 0], Tom: [3, 0] };
		const director = ():ArcDirector<string> => new ArcDirector<string>()
			.withWorld({ ...OPEN_WORLD, geometry: { axes: Axes.Plane, getPose: (id) => ({ point: at[id] ?? [0, 0] }), nearRadius: 5 } })
			.addFake({ chat: () => ({ content: 'wait()', toolCalls: [] }) })
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: ['wait'] })
			.addCharacter('Ann', { mind: { rethinkingThreshold: 0 } })
			.addCharacter('Tom');
		const first = await director().connect();
		first.pushEvent({ kind: 'Bell', text: 'The alarm bell rings', tags: ['alarm'], knownBy: 'everyone', at: 'Tom', lasts: Infinity });
		first.pushEvent({ kind: 'Shout', text: 'Someone shouts', tags: ['shout'], knownBy: 'everyone' });
		const count = (d:ArcDirector<string>, expr:string):unknown => d.evaluate('Ann', `count(${expr})`).value;
		await first.character('Ann')!.mind!.thinkNow({ enact: false });
		assert.deepEqual([count(first, 'events.filter("alarm")'), count(first, 'events.filter("shout")')], [{ kind: 'number', value: 1 }, { kind: 'number', value: 0 }], 'read, the bell goes on and the shout is over');
		assert.deepEqual(count(first, 'events.filter("alarm").nearby()'), { kind: 'number', value: 1 }, 'where Tom is');
		at.Tom = [20, 0];
		assert.deepEqual(count(first, 'events.filter("alarm").nearby()'), { kind: 'number', value: 0 }, 'and where Tom goes');
		const saved = JSON.parse(JSON.stringify(first.toJSON()));
		first.dispose();
		const next = director();
		next.load(saved);
		await next.connect();
		assert.deepEqual(count(next, 'events.filter("alarm")'), { kind: 'number', value: 1 }, 'kept by a save');
		next.endEvents((event) => event.kind === 'Bell');
		assert.deepEqual(count(next, 'events.filter("alarm")'), { kind: 'number', value: 0 }, 'gone once ended');
		next.dispose();
	});
});

describe('runners', () => {
	it('lets a runner of a game\'s own class with a mind think', async () => {
		class Cart extends lib.ArcRunner<Body> {
			public readonly mind:lib.Mind<Body> | undefined;

			constructor(opts:lib.ArcRunnerOptions<Body>) {
				super(opts);
				this.mind = opts.mind;
			}

			public get voice():this {
				return this;
			}

			public get owner():this | undefined {
				return this.mind && this;
			}

			public get embodied():boolean {
				return false;
			}
		}
		const director = await directorOf()
			.addArcRunner('Cart', { create: (opts) => new Cart(opts), mind: {}, identity: { role: 'A cart.' }, goals: [{ text: 'Roll', priority: 1 }] })
			.connect();
		for (let i = 0; i < 20 && !director.queue.hasThoughtOnce('Cart'); i++) {
			director.tick(0.1);
			await sleep(10);
		}
		assert.equal(director.queue.hasThoughtOnce('Cart'), true);
		director.dispose();
	});

	it('says what keeps its runners from being wired, not what that left half built', async () => {
		const director = new ArcDirector<Body>().addFake().withVerbs((v) => v.addStock().addStockCollective())
			.withWorld({ find: (id) => ({ paragraph: '', id }) })
			.addCollective('Host', { mind: {}, kit: { verbs: ['wait', 'command'] }, characters: { A: {} } });
		await assert.rejects(director.connect(), /'A' has no kit/);
		director.dispose();
	});

	it('wires once a collective a feature adds as it loads', async () => {
		let built = 0;
		class Groups extends lib.Feature<Body> {
			public override readonly saveKey = 'groups';

			public override toJSON():string[] {
				return ['Raiders'];
			}

			public override load(saved:unknown):void {
				for (const id of (saved as string[] | undefined) ?? []) {
					this.director.addCollective(id, { mind: {}, characters: {}, create: (opts) => {
						built += 1;
						return new lib.Collective(opts);
					} });
				}
			}
		}
		const make = ():ArcDirector<Body> => directorOf().addCharacter('Mira').addFeature(new Groups());
		const first = await make().connect();
		const saved = first.toJSON();
		first.dispose();
		const next = make();
		next.load(saved);
		await next.connect();
		assert.equal(built, 1);
		next.dispose();
	});

	it('gives a character removed and added again its opening thought, as a new one', async () => {
		const director = await directorOf().addCharacter('Bram', { mind: {} }).connect();
		director.queue.noteResult('Bram');
		director.removeCharacter('Bram');
		director.addCharacter('Bram', { mind: {} });
		assert.equal(director.queue.hasThoughtOnce('Bram'), false);
		assert.equal(director.queue.hasPending('Bram'), true);
		director.dispose();
	});

	it('knows as a collective what its characters\' specs say, while they are in it', async () => {
		const director = await directorOf()
			.addCharacter('Ada')
			.addCollective('Pair', { mind: {}, characters: { Cy: { knows: { Ada: [lib.Knows.Voice] } }, Dot: {} } })
			.connect();
		const names = director.collective('Pair')!.persona.names;
		assert.equal(names.knows('Ada').has(lib.Knows.Voice), true);
		director.character('Cy')!.collective = undefined;
		assert.equal(names.knows('Ada').has(lib.Knows.Voice), false);
		director.dispose();
	});
});

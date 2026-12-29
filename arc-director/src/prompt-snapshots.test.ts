import { Character } from './character/Character.js';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseArcText } from './arc/arc-parse.js';
import { Channel } from './arc/Channel.js';
import { STOCK_VERB_DEFS, STOCK_VERBS, VerbRegistry } from './arc/stock-verbs.js';
import { arcJSONText } from './arc/wire.js';
import { STOCK_COLLECTIVE_VERB_DEFS } from './collective/collective-verbs.js';
import { ArcDirector } from './director/ArcDirector.js';
import { Axes } from './world/axes.js';
import './director/shortcuts.js';
import { FakeProvider } from './inference/fake.js';
import type { ChatContent, ChatRequest, ChatResponse } from './inference/provider.js';
import { ARC_FORMATS, ArcFormat } from './mind/mind-types.js';
import type { PromptStyle } from './mind/prompt.js';
import { TalkInstructions } from './mind/talk.js';
import { playScenario, type Scenario } from './scenario/play.js';
import { SceneWorld, US } from './scenario/scene-world.js';
import { SceneWorldbuilding } from './scenario/scene-worldbuilding.js';
import { Formation, PersonaPart, Travel } from './world/worldbuilding-types.js';
import { sleep } from './turn.js';

/**
 * Every prompt the library sends, byte for byte, for fixed scripted scenes: a refactor must leave what a model reads
 * as it was. A change on purpose rewrites the files with `UPDATE_SNAPSHOTS=1` (in a commit of its own, after a look
 * at the AI log). The files sit beside this file's source, not its build.
 */
const SNAPSHOTS = fileURLToPath(new URL('../src/prompt-snapshots/', import.meta.url));

function matchesSnapshot(name:string, text:string):void {
	const file = `${SNAPSHOTS}${name}.txt`;
	if (process.env.UPDATE_SNAPSHOTS === '1') {
		writeFileSync(file, text);
		return;
	}
	assert.ok(existsSync(file), `no snapshot ${name}: run with UPDATE_SNAPSHOTS=1`);
	assert.equal(text, readFileSync(file, 'utf8'), `prompt ${name} changed`);
}

/** Each format's word in a snapshot's name. */
const FORMAT_WORDS:{ readonly [format in ArcFormat]:string } = { [ArcFormat.ArcText]: 'arc-text', [ArcFormat.ArcJSON]: 'arc-json', [ArcFormat.Unconstrained]: 'unconstrained' };

/** A message's content as the model reads it; an image by its hash. */
function contentText(content:ChatContent | undefined):string {
	if (!Array.isArray(content)) {
		return content ?? '(none)';
	}
	return content.map((part) => (part.type === 'text' ? part.text : `[image ${createHash('sha256').update(part.image_url.url).digest('hex').slice(0, 16)}]`)).join('\n');
}

/** The requests of one scene, each written down as it reaches the server: a thought keeps adding to its messages after. */
class Sent {
	private readonly _texts:string[] = [];
	/** The request each long field or message was first written in, by what it says. */
	private readonly _written = new Map<string, number>();

	public get count():number {
		return this._texts.length;
	}

	public add(req:ChatRequest):void {
		const n = this._texts.length + 1;
		const lines = Object.entries(req)
			// What reaches the model; an abort signal, a stream listener, a log of the body sent and the token ratio do not.
			.filter(([key, value]) => value !== undefined && !['messages', 'signal', 'onDelta', 'onRequest', 'tokens'].includes(key))
			.map(([key, value]) => `${key}: ${this.once(`${key}: `, JSON.stringify(value, null, '\t'), n)}`);
		this._texts.push([
			`# request ${n}\n${lines.join('\n')}`,
			...req.messages.map((m) => {
				const calls = m.toolCalls ? ` calls ${JSON.stringify(m.toolCalls)}` : '';
				const answers = m.toolCallID ? ` answers ${m.toolCallID}` : '';
				const head = `## ${m.role}${calls}${answers}\n`;
				return `${head}${this.once(head, contentText(m.content), n)}`;
			}),
		].join('\n\n'));
	}

	/** `text`, or where it was written already when it is long: a thought's later requests repeat its first one's messages. */
	private once(under:string, text:string, n:number):string {
		const key = `${under}${text}`;
		const first = this._written.get(key);
		if (first !== undefined) {
			return `(as in request ${first})`;
		}
		if (text.length > 200) {
			this._written.set(key, n);
		}
		return text;
	}

	public toString():string {
		return `${this._texts.join('\n\n')}\n`;
	}
}

/** What the fake model writes for one thought request: Arc text, or tool calls. */
type Reply = string | { tools:{ [key:string]:{ [key:string]:unknown } } } | ChatResponse;

/** Stock verbs, to write an Arc as JSON for a model writing Arc JSON. */
const VERBS = new VerbRegistry().addAll(STOCK_VERB_DEFS).addAll(STOCK_COLLECTIVE_VERB_DEFS);

/**
 * A fake model on its own server that sees (so `see_map` is offered) and takes a grammar, writing `replies` in turn for a mind's requests
 * (its thoughts, the landmarks' names), the last again after; a System One pick gets `A`, anything else `{}`. Each
 * request is written down as it comes.
 */
function scriptedModel<TEntity>(format:ArcFormat, style:PromptStyle, replies:Reply[], sent:Sent):(director:ArcDirector<TEntity>)=>void {
	let n = 0;
	let calls = 0;
	const answer = (reply:Reply):ChatResponse => {
		if (typeof reply !== 'string') {
			return 'tools' in reply
				? { content: undefined, toolCalls: Object.entries(reply.tools).map(([name, args]) => ({ id: `call${++calls}`, name, arguments: JSON.stringify(args) })) }
				: reply;
		}
		if (ARC_FORMATS[format].isText) {
			return { content: reply, toolCalls: [] };
		}
		// A tool written in the reply's own JSON, or an Arc.
		return { content: reply.startsWith('{') ? reply : arcJSONText(parseArcText(reply, VERBS), VERBS), toolCalls: [] };
	};
	const chat = (req:ChatRequest):ChatResponse => {
		sent.add(req);
		if (req.topLogprobs !== undefined) {
			return { content: 'A', toolCalls: [] };
		}
		return req.thread ? answer(replies[Math.min(n++, replies.length - 1)]) : { content: '{}', toolCalls: [] };
	};
	return (director) => director
		.withMind({ arcFormat: format })
		.addFake({ chat, vision: true, takesGrammar: true, models: { main: { id: 'fake', prompt: style } } });
}

/**
 * One character with everything on: sight, carrying, talk (in a style of its own), hearing (with a noisy verb), the map, knowledge mentions,
 * offers, currency, a pinned memory, a host verb and an alias with a watch (which makes `law`'s own watch optional).
 */
const MARKETPLACE:Scenario = {
	me: { id: 'Hilde', hp: [8, 12] },
	role: 'Herbalist',
	gold: 9,
	carrying: ['Basket'],
	memories: [{ text: 'Bram keeps his prices high until asked twice.', pinned: true }],
	know: [{ name: 'Gisele', aliases: ['salt', 'Saltworks'], text: 'Gisele sells Salt at the Saltworks, 2 gold a pouch.' }],
	others: {
		Bram: { away: 3, side: 'ahead', carrying: ['Candle', 'Candle'], offers: [{ give: { Candle: 1 }, get: { gold: 3 } }] },
		Odo: { away: 30, side: 'right' },
	},
	things: {
		Well: { away: 6, side: 'left', description: 'An old stone Well.' },
		Bell: { away: 20, side: 'behind' },
	},
	heard: [{ from: 'Bram', text: 'Ask Gisele about salt, she is cheaper.' }],
	goal: 'Buy a Candle and some salt',
	talk: { instructions: TalkInstructions.Banter, avoid: ['the salt tax'] },
	verbs: {
		ring: { args: { target: 'id' }, help: 'rings a bell', run: () => 'it rings' },
		hush: { arc: 'wait(seconds=1)', watch: 'me.hp < 4' },
	},
	noise: { go_to: { name: 'footsteps', loudness: 0.4 } },
	sees: (world, from, to) => to !== 'Bell',
	blocks: (world, point) => (Math.hypot(...point) > 20 ? 'the river' : undefined),
	act: (world, director) => {
		if (world.time >= 1 && !world.flags.has('rang')) {
			world.flags.add('rang');
			director.getHearing()!.emit('Bell', { name: 'bell', loudness: 1 });
		}
	},
	thoughts: 2,
	seconds: 12,
	done: () => false,
};

/**
 * The first thought looks everything up (as tool calls, written in the reply, or as the reply), then sets a law; the
 * second says a line no one can hear, then trades.
 */
function marketplaceReplies(format:ArcFormat):Reply[] {
	const lookUps:{ readonly [format in ArcFormat]:Reply[] } = {
		[ArcFormat.Unconstrained]: [{ tools: { recall: { query: 'salt' }, observe: { expr: 'others' }, earshot: {}, see_map: {} } }, 'recall(query=Candle)'],
		[ArcFormat.ArcText]: ['recall(query="salt")', 'observe(expr="others")'],
		[ArcFormat.ArcJSON]: ['{"tool":"recall","query":"salt"}', '{"tool":"observe","expr":"others"}'],
	};
	return [
		...lookUps[format],
		'law(name=flee, watch=me.hp < 3, arc=go_to(target=Well)) && examine(target=Well)',
		'say(to=Odo, text="Come here")',
		'offer(to=Bram, give={"gold":3}, get={"Candle":1})',
	];
}

/** A commander and two units: the collective's roster, its orders. */
const SQUAD:Scenario = {
	me: { id: 'Cap', as: 'Rifleman' },
	squad: { Kell: { away: 1, side: 'left', as: 'Rifleman' }, Mira: { away: 1, side: 'right', as: 'Rifleman', tags: ['Scout'] } },
	others: { Raider: { away: 9, side: 'ahead', hp: [20, 20] } },
	goal: 'Hold the line',
	thoughts: 1,
	seconds: 4,
	done: () => false,
};

/** A village in an RTS: its commander's stock, supply and grouped units. */
const VILLAGE:Scenario = {
	me: { id: 'Aldwyn' },
	rts: {
		kinds: {
			Hall: { provides: 5, tags: ['Building', 'DropOff:Wood'] },
			Worker: { cost: { Gold: 50 }, seconds: 4, supply: 1, madeAt: ['Hall'], tags: ['Worker'] },
			Grove: { tags: ['Node:Wood'] },
		},
		stock: { [US]: { Wood: 0, Gold: 60 } },
	},
	squad: {
		Hall: { away: 3, side: 'behind', kind: 'Hall' },
		Harrik: { away: 1, side: 'left', kind: 'Worker' },
		Bodil: { away: 1, side: 'right', kind: 'Worker' },
	},
	things: { Grove: { away: 10, side: 'ahead', kind: 'Grove', amount: 400 } },
	goal: 'Get 100 Wood into your stock',
	thoughts: 1,
	seconds: 2,
	done: () => false,
};

async function waitFor(fn:()=>boolean):Promise<void> {
	for (let tries = 0; !fn(); tries++) {
		if (tries > 200) {
			throw new Error('timeout');
		}
		await sleep(5);
	}
}

/** A plain director on the scripted model: stock verbs, a scene sense, every verb done at once. */
function director(format:ArcFormat, replies:Reply[], sent:Sent):ArcDirector<string> {
	const director = new ArcDirector<string>()
		.withPriorityMindQueue({ processInterval: 0 })
		.withMind({ rethinkInterval: 100 })
		.withIntervals({ watch: 0, think: 0 })
		.withVerbs((v) => v.addStock())
		.withDefaultKit({ verbs: STOCK_VERBS })
		.onVerb((call) => ({ status: 'ok', verb: call.verb }))
		.withSenses((s) => s.add('scene', () => 'A damp stone hall. EastGate stands in the east wall. A Well.'))
		.withWorld({ find: (id) => id });
	scriptedModel<string>(format, 'full', replies, sent)(director);
	return director;
}

/** A Player by a Well, in a world that finds the Guard and the Gamemaster too: they stand nowhere in it, and have a body all the same. */
function wellScene():SceneWorld {
	const world = new SceneWorld({ me: { id: 'Player' }, goal: 'none', things: { Well: { away: 0, side: 'ahead' } } });
	const find = world.find.bind(world);
	world.find = (id) => find(id) ?? (['Guard', 'Gamemaster'].includes(id) ? id : undefined);
	return world;
}

/**
 * What a gamemaster that puts controls on things is sent first, in `format`: the game's own toggle, its hack with a block,
 * its action `make_gear`, and a panel of its own on the screen, laid out; in text a layout writer writes layouts from
 * words, in a schema the mind writes the SVG.
 */
async function controlsGamemaster(format:ArcFormat):Promise<string> {
	const sent = new Sent();
	const world = wellScene();
	const built = await director(format, ['wait(seconds=1)'], sent)
		.withVerbs((v) => v.addStockGamemaster().add('heal', { args: { target: 'id' }, help: 'heals someone', runner: Character }).add('gallop', { help: 'gallops', runner: Character }))
		.withWorldbuilding(new SceneWorldbuilding(world, { kinds: { Bench: { type: 'thing' } } }))
		.withControls({ kinds: { toggle: { holds: 'switch', help: 'a toggle, on or off' }, hack: { args: { name: 'string', arc: 'arc' }, help: 'a lock to pick', press: (press) => press.run() } }, actions: { make_gear: { help: 'makes a Gear beside the thing', run: () => ({ ok: true }) } }, ...ARC_FORMATS[format].isText ? { layoutWriter: {} } : {} })
		.withWorld(world)
		.addGuard({ id: 'Guard', on: [] })
		.addGamemaster('Gamemaster', { mind: { rethinkingThreshold: 0, skipStrategic: true } })
		.connect();
	built.getControls()!.addPanel({ name: 'Quest', at: 'top_right', rows: [{ kind: 'label', args: { text: 'Find the miner.' } }, { kind: 'section', name: 'Help', rows: [{ kind: 'button', name: 'GiveUp', arc: [] }] }] });
	built.getControls()!.arrange('screen', '<rect id="Quest" x="70" y="2" width="28" height="12"/>');
	built.queue!.enqueueMajor('Gamemaster');
	built.tick(1);
	await waitFor(() => sent.count >= 1 && !built.queue!.isThinking('Gamemaster'));
	built.dispose();
	return String(sent);
}

/** What a smith sees of a Press at work: a slider, a value of the game's it only reads, and the button whose block it runs; and an Organ across the room, at a glance. */
async function controlsCharacter():Promise<string> {
	const sent = new Sent();
	const built = await director(ArcFormat.Unconstrained, ['wait(seconds=1)'], sent)
		.withVerbs((v) => v.add('grind', { help: 'grinds what is in it', seen: 'grinding', handler: (call) => call.wait(60) }))
		.withControls()
		.withWorld({ find: (id) => id, getFields: (id) => (id === 'Press' ? { floor: 2 } : undefined) })
		.withSight({ look: (id) => ({ self: { id, point: [0, 0] }, objects: id === 'Pell' ? [{ id: 'Press', point: [0, 2], tags: ['thing'] }, { id: 'Organ', point: [0, 14], tags: ['thing'] }] : [] }) })
		.addCharacter('Pell', { identity: { role: 'Smith' }, kit: { verbs: ['operate', 'say', 'wait', 'go_to'] }, mind: { rethinkingThreshold: 0, skipStrategic: true } })
		.connect();
	const controls = built.getControls()!;
	controls.addPanel({ on: 'Press', rows: [{ kind: 'slider', name: 'heat', min: 0, max: 10, start: 3 }, { kind: 'slider', name: 'floor' }, { kind: 'button', name: 'Grind', arc: parseArcText('grind()', built.verbs) }] });
	controls.addPanel({ on: 'Organ', rows: [{ kind: 'slider', name: 'volume', min: 0, max: 10 }, ...['Bellows', 'Stop1', 'Stop2', 'Stop3', 'Stop4'].map((name) => ({ kind: 'button', name, arc: [] }))] });
	await controls.press('Press', 'Grind', 'Pell');
	built.queue!.enqueueMajor('Pell');
	built.tick(1);
	await waitFor(() => sent.count >= 1 && !built.queue!.isThinking('Pell'));
	built.dispose();
	return String(sent);
}

/**
 * What a gamemaster laying out land over a scene is sent first, its landmarks named as `naming` says, answering
 * `replies`; with `isAfter`, its land as it reads it once they are done.
 */
async function landScene(naming:'model' | 'pins', replies:Reply[], isAfter = false):Promise<string> {
	const sent = new Sent();
	const world = wellScene();
	const craft = Object.assign(new SceneWorldbuilding(world, { kinds: { Bench: { type: 'thing' }, Hedge: { type: 'thing', line: { stops: [Travel.All] } } } }), {
		getGround: () => 'meadow',
		getGroundFacts: ([x, z]:number[]) => ({ height: 0, facts: z! < -40 ? ['flat', 'coast'] : x! < 0 ? ['steep', 'woods'] : ['flat', 'meadow'] }),
		// The plan's land lies past the scene's grid, where it puts things anyway.
		settle: () => undefined,
	});
	const built = await director(ArcFormat.Unconstrained, replies, sent)
		.withVerbs((v) => v.addStockGamemaster())
		.withWorldbuilding(craft, { land: { seed: 1, borders: { wall: { help: 'runs round its edge, with gates where roads cross' }, fence: { help: 'runs round its edge, with gates where roads cross' }, cliff: {} }, lines: {
			road: { carries: [Travel.Walk], formation: Formation.Walkway, help: 'a way to walk; through a border it makes a gate, across a river a bridge' },
			river: { carries: ['boat'], stops: [Travel.Walk], formation: Formation.Downhill, help: 'water from where it rises to where it ends; both ends run on to water or off the land' },
		}, kinds: {
			town: { layout: 'grid', street: 2, block: [3, 2], lot: [6, 8], help: 'streets, houses and shops in a grid', needs: ['flat'], fill: ['House', 'Shop'], square: 'Well' },
			farm: { help: 'fields in a grid', needs: ['flat'] },
			forest: { help: 'trees' },
			harbor: { help: 'docks and boats', needs: ['coast'] },
		}, factWords: { coast: 'the coast' }, shown: 12, naming } })
		.withDials()
		.addGuard({ id: 'Guard', on: [] })
		.withWorld(world)
		.addCharacter('Guard', { identity: { role: 'Gate guard' } })
		.addGamemaster('Gamemaster', { vantage: 'Player', mind: { rethinkingThreshold: 0, skipStrategic: true } })
		.connect();
	built.queue!.enqueueMajor('Gamemaster');
	built.tick(1);
	await waitFor(() => sent.count >= 1 && !built.queue!.isThinking('Gamemaster'));
	const land = built.getWorldbuilding()!.promptPart(built.gamemaster('Gamemaster')!.mind!)?.section ?? '';
	built.dispose();
	return isAfter ? land : String(sent);
}

/**
 * What judges ask about a gamemaster that builds a Bench when the Player asks, then waits: the first `count` requests
 * of theirs, each answered from `verdicts` in turn (then its judge's approval, `approve_plan()` or `approve_build()`); the gamemaster's own (its thread) are left out.
 */
async function judgedScene(dress:(scene:ArcDirector<string>)=>ArcDirector<string>, verdicts:string[], count:number):Promise<string> {
	const sent = new Sent();
	const world = wellScene();
	const craft = new SceneWorldbuilding(world, { places: [{ id: 'Field', kind: 'lot', width: 20, depth: 20, isBuildable: true, at: [0, 0] }], kinds: { Bench: { type: 'thing' } } });
	let isBuilt = false;
	const scene = await dress(new ArcDirector<string>()
		.withMind({ arcFormat: ArcFormat.Unconstrained, rethinkInterval: 0, rethinkingThreshold: 0 })
		.withIntervals({ watch: 0, think: 0 })
		.addFake({ chat: (req) => {
			if (req.thread === 'Gamemaster') {
				const reply = isBuilt ? 'wait()' : 'spawn(Bench, from=Well, distance=3)';
				isBuilt = true;
				return { content: reply, toolCalls: [] };
			}
			sent.add(req);
			const approval = req.messages.some((m) => m.role === 'system' && String(m.content).startsWith('You check a plan')) ? 'approve_plan' : 'approve_build';
			return { content: verdicts.shift() ?? `{"steps":[{"verb":"${approval}"}]}`, toolCalls: [] };
		} })
		.withVerbs((v) => v.addStock().addStockGamemaster())
		.withDefaultKit({ verbs: ['say', 'wait'] })
		.withWorldbuilding(craft)
		.withWorld(world)
		.addCharacter('Player')
		.addGamemaster('Gamemaster', { vantage: 'Player', mind: { skipStrategic: true } }))
		.connect();
	const gamemaster = scene.gamemaster('Gamemaster')!;
	gamemaster.mind.pushEvent({ kind: 'HeardSpeech', text: (name) => `${name('Player')} says: "Put a bench by the well."`, who: ['Player'], turn: { speakerID: 'Player', text: 'Put a bench by the well.' } });
	await gamemaster.mind.thinkNow();
	for (let tries = 0; tries < 40 && sent.count < count; tries++) {
		scene.tick(0.5);
		await sleep(2);
	}
	scene.dispose();
	return String(sent);
}

describe('prompt snapshots', () => {
	for (const [format, style] of [[ArcFormat.Unconstrained, 'full'], [ArcFormat.ArcText, 'full'], [ArcFormat.ArcJSON, 'full'], [ArcFormat.ArcJSON, 'compact']] as const) {
		it(`a character with everything on, ${format} ${style}`, async () => {
			const sent = new Sent();
			await playScenario(MARKETPLACE, scriptedModel(format, style, marketplaceReplies(format), sent));
			matchesSnapshot(`marketplace-${FORMAT_WORDS[format]}-${style}`, String(sent));
		});
	}

	for (const [format, style] of [[ArcFormat.Unconstrained, 'full'], [ArcFormat.ArcJSON, 'compact']] as const) {
		it(`a collective and its roster, ${format} ${style}`, async () => {
			const sent = new Sent();
			await playScenario(SQUAD, scriptedModel(format, style, ['command(who=units.filter("Scout"), arc=go_to(target=Raider))'], sent));
			matchesSnapshot(`squad-${FORMAT_WORDS[format]}-${style}`, String(sent));
		});
	}

	it('an RTS commander', async () => {
		const sent = new Sent();
		await playScenario(VILLAGE, scriptedModel(ArcFormat.Unconstrained, 'full', ['gather(from=Wood)'], sent));
		matchesSnapshot('village-unconstrained-full', String(sent));
	});

	for (const format of [ArcFormat.Unconstrained, ArcFormat.ArcJSON]) {
		it(`the strategic pass, ${format}`, async () => {
			const sent = new Sent();
			const goals = ARC_FORMATS[format].isText ? 'set_goal(text="Guard the Well", priority=2)' : { content: '{"goals":[{"text":"Guard the Well","priority":2}]}', toolCalls: [] };
			const built = await director(format, [goals, 'go_to(target=EastGate)'], sent)
				.addCharacter('Guard', { mind: { rethinkingThreshold: 0 }, identity: { role: 'Gate guard', traits: ['dutiful'] }, goals: [{ text: 'Keep the gate', priority: 1 }] })
				.connect();
			built.pushEvent({ kind: 'alarm', text: 'The bell rings.', major: true });
			built.tick(1);
			await waitFor(() => sent.count >= 2);
			await sleep(10);
			built.dispose();
			matchesSnapshot(`strategic-${FORMAT_WORDS[format]}`, String(sent));
		});
	}

	it('repairs: a bad reply, part of one, reasoning cut short, and the same Arc again', async () => {
		const sent = new Sent();
		const built = await director(ArcFormat.Unconstrained, [
			'jump(target=Well)',
			'say(text="Wait for me") ; law(name=hide, watch=me.hp < < 3, arc=wait(seconds=1))',
			{ content: undefined, reasoning: 'The Well is near. I should look at it', truncated: true, toolCalls: [] },
			'examine(target=Well)',
			'examine(target=Well)',
			'go_to(target=EastGate)',
		], sent)
			.withMind({ repairRetries: 4, repairPerStep: true })
			.addCharacter('Guard', { mind: { rethinkingThreshold: 0, skipStrategic: true }, identity: { role: 'Gate guard' }, goals: [{ text: 'Look around', priority: 1 }] })
			.connect();
		const queue = built.queue!;
		queue.enqueueMajor('Guard');
		built.tick(1);
		await waitFor(() => sent.count >= 4 && !queue.isThinking('Guard'));
		await sleep(10);
		queue.enqueueMajor('Guard');
		built.tick(1);
		await waitFor(() => sent.count >= 6 && !queue.isThinking('Guard'));
		built.dispose();
		matchesSnapshot('repairs-unconstrained', String(sent));
	});

	// Merged, a second thought's reply keeps the step the loop is on.
	it('a second thought while a loop runs', async () => {
		const sent = new Sent();
		const built = await director(ArcFormat.ArcJSON, ['loop(arc=go_to(target=EastGate) && go_to(target=Well))', 'examine(target=Well)'], sent)
			.onVerb((call) => (call.verb === 'go_to' ? new Promise(() => undefined) : { status: 'ok', verb: call.verb }))
			.addCharacter('Guard', { mind: { rethinkingThreshold: 0, skipStrategic: true }, identity: { role: 'Gate guard' } })
			.connect();
		const queue = built.queue!;
		queue.enqueueMajor('Guard');
		built.tick(1);
		await waitFor(() => sent.count >= 1 && !queue.isThinking('Guard'));
		await sleep(10);
		queue.enqueueMajor('Guard');
		built.tick(1);
		await waitFor(() => sent.count >= 2 && !queue.isThinking('Guard'));
		built.dispose();
		matchesSnapshot('replace-arc-json', String(sent));
	});

	it('a quest: its holder thinks with its line under the goals', async () => {
		const sent = new Sent();
		const built = await director(ArcFormat.Unconstrained, ['go_to(target=EastGate)'], sent)
			// Its quest's steps and endings ask who is near what and who has what: a world that measures and holds, though it places no one and no one holds anything.
			.withWorld({ find: (id) => id, geometry: { axes: Axes.Plane, getPose: () => undefined, nearRadius: 2 }, getInventory: () => undefined })
			.withVerbs((v) => v.addStockGamemaster())
			.withQuests()
			.addCharacter('Mira', { kit: { verbs: ['quest', 'transfer', 'say'] } })
			.addCharacter('Guard', { mind: { rethinkingThreshold: 0, skipStrategic: true }, identity: { role: 'Gate guard' } })
			.connect();
		const mira = built.character('Mira')!;
		await mira.enact(parseArcText(`quest(FetchFlour, for=Guard, text="Bring Mira two Flour") {
	step("Go to the Mill", until=me is near EastGate)
	any {
		path("Buy it") {
			step("Buy two Flour", until=isCarrying(me, "Flour"))
		}
		path("Take it from the cart") {
			step("Find the cart", until=me is near Well)
		}
	}
	ending(done, when=me is near Mira) {
		transfer(from=Mira, to=Guard, give={"gold":5})
	}
	ending(late, when=quest.seconds > 600)
}`, mira.activeVerbs()));
		built.queue!.enqueueMajor('Guard');
		built.tick(1);
		await waitFor(() => sent.count >= 1 && !built.queue!.isThinking('Guard'));
		built.dispose();
		matchesSnapshot('quest-unconstrained', String(sent));
	});

	it('a gamemaster that builds: its places, the kinds it spawns, its dials, and the items it makes', async () => {
		const sent = new Sent();
		const world = wellScene();
		const craft = new SceneWorldbuilding(world, {
			places: [{ id: 'Field', kind: 'lot', width: 20, depth: 20, isBuildable: true, at: [0, 0] }, { id: 'Gate', kind: 'landmark', at: [-10, 10] }],
			kinds: {
				Bench: { type: 'thing' },
				Tree: { type: 'thing', params: { age: { kind: 'number', min: 1, max: 300 } } },
				Villager: { type: 'character', mind: {}, identity: { role: 'Villager' }, varies: [PersonaPart.Role, PersonaPart.Traits], help: 'one of the village' },
			},
			dials: { wolf_hp: { min: 10, max: 80, value: 40, help: 'how hard wolves are to kill' }, weather: { options: ['clear', 'storm'], value: 'clear' }, night_wolves: { value: false } },
		});
		const built = await director(ArcFormat.Unconstrained, ['spawn(Bench, from=Well, toward=north, distance=3)'], sent)
			.withVerbs((v) => v.addStockGamemaster().add('hurt', { args: { target: 'id', amount: 'number' }, help: 'takes that many hit points from them', channels: Channel.None }))
			.withWorldbuilding(craft)
			.withItemBehaviors({}, { makeItemKind: () => ({ ok: true }) })
			.withDials((d) => craft.addDials(d))
			.withRecipes({})
			.withWorld(world)
			// What it is sent itself: no guard holds its reply.
			.addGuard({ id: 'Guard', on: [] })
			.addCharacter('Guard', { identity: { role: 'Gate guard' } })
			.addGamemaster('Gamemaster', { mind: { rethinkingThreshold: 0, skipStrategic: true } })
			.connect();
		built.queue!.enqueueMajor('Gamemaster');
		built.tick(1);
		await waitFor(() => sent.count >= 1 && !built.queue!.isThinking('Gamemaster'));
		built.dispose();
		matchesSnapshot('gamemaster-unconstrained', String(sent));
	});

	for (const format of [ArcFormat.Unconstrained, ArcFormat.ArcJSON]) {
		it(`a gamemaster that puts controls on things, with the game's own kinds and actions, ${format}`, async () => {
			matchesSnapshot(`controls-${FORMAT_WORDS[format]}`, [await controlsGamemaster(format), ...ARC_FORMATS[format].isText ? [await controlsCharacter()] : []].join('\n'));
		});
	}

	it('a gamemaster that lays out land: its landmarks and land kinds, in place of spots', async () => {
		matchesSnapshot('land-unconstrained', await landScene('pins', ['zone(Oakham, kind=town, at=Pin1, size=small)']));
	});

	it('a gamemaster that laid out a town: its lots, each with a stock thing', async () => {
		matchesSnapshot('land-lots', await landScene('pins', ['zone(Oakham, kind=town, at=Pin2, size=small) ; spawn(Bench, in=OakhamLot2)'], true));
	});

	it('a gamemaster shown new landmarks: the model names them first', async () => {
		const names = ['PineSlope', 'GreenMeadow', 'OakRidge', 'ClearField', 'DarkHollow', 'SandyCoast', 'FernGully', 'HighWoods', 'SunnyLea', 'GullPoint', 'WideGrass', 'StoneShore'];
		matchesSnapshot('land-names', await landScene('model', [JSON.stringify({ names }), 'zone(Oakham, kind=town, at=GreenMeadow, size=small)']));
	});

	it('System One: the choice question, and a chat model asked to pick', async () => {
		const sent = new Sent();
		const scene = director(ArcFormat.Unconstrained, ['wait(seconds=1)'], sent);
		scene.getFake()!.addModel('decider', 'fake');
		const built = await scene
			.addCharacter('Sentry', { systemOne: 'decider', routine: { arc: 'choose("Keep the gate") {\n\thold: wait(seconds=1)\n\tpatrol: go_to(target=EastGate)\n}' } })
			.connect();
		const question = built.choiceQuestion('Sentry', { look: 'examine(target=Well)', leave: 'go_to(target=EastGate)' }, { doing: 'wait' });
		built.tick(1);
		await waitFor(() => sent.count >= 1);
		built.dispose();
		matchesSnapshot('system-one', `# choiceQuestion ${JSON.stringify(question, null, 2)}\n\n${String(sent)}`);
	});

	it('a Guard\'s case: a gamemaster\'s reply held, in its names, its Arc as files not started', async () => {
		matchesSnapshot('guard-case', await judgedScene((scene) => scene
			.addGuard({ id: 'Guard', constraints: ['nothing is built on the Well'], tools: ['observe'], always: ({ tools }) => tools.observe({ expr: 'others' }) }), ['{"steps":[{"verb":"reject_plan","part":1,"why":"it stands on the Well"}]}'], 1));
	});

	it('a Verifier\'s cases: the criteria written, then checked with the builder at rest', async () => {
		matchesSnapshot('verifier-case', await judgedScene((scene) => scene
			.addGuard({ id: 'Guard', on: [] })
			.addVerifier({ tools: [] }), ['{"steps":[{"verb":"set_criteria","text":"a Bench stands by the Well"}]}'], 2));
	});
});

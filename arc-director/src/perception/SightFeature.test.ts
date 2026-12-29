import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ArcDirector } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import { dummyEntity } from '../expr/natives.js';
import type { FakeChatFn } from '../inference/fake.js';
import { OPEN_WORLD } from '../testing/open-world.js';
import { Axes } from '../world/axes.js';
import type { HostWorld, Vec } from '../world/world-types.js';
import { internalsOf } from '../internals.js';
import type { MemoryRecord } from '../memory/store.js';
import type { ItemRow } from './carrying.js';
import { Grouping, type Grouper, type SeenObject } from './perception-types.js';
import type { Stringifiers } from './stringifiers.js';
import type { SightOptions } from './SightFeature.js';
import type { SenseReading } from '../mind/SenseReading.js';
import { ArcFormat } from '../mind/mind-types.js';

/**
 * Ada at the origin facing north; at 1× sight Bo is clear, Cy dim, Ivo vague, Eda and Far unseen. `things`: what else
 * everyone sees; `chat`: what the model answers.
 */
function scene(points:{ [name:string]:Vec } = { Ada: [0, 0], Bo: [0, -3], Cy: [0, -30], Ivo: [0, -45], Eda: [0, -80], Far: [0, -120] }, things:SeenObject[] = [], chat?:FakeChatFn, more:Partial<HostWorld<string>> = {}) {
	const others = (id:string):string[] => Object.keys(points).filter((other) => other !== id);
	return new ArcDirector<string>()
		.addFake(chat ? { chat } : {})
		.withVerbs((v) => v.addStock().addStockCollective())
		.withDefaultKit({ verbs: ['wait', 'say'] })
		.withWorld({
			...OPEN_WORLD,
			find: (id) => (points[id] ? id : undefined),
			geometry: { axes: Axes.Plane, getPose: (id) => ({ point: points[id] ?? [0, 0], facing: [0, -1] }), nearRadius: 5 },
			getThings: () => Object.keys(points),
			getTags: () => ['character'],
			...more,
		})
		.withSight({ look: (id) => ({ self: { id, point: points[id], facing: [0, -1] }, objects: [...others(id).map((other) => ({ id: other, point: points[other], tags: ['character'] })), ...things] }) })
		.withTalk({ others, inRange: (a, b) => Math.abs(points[a][1] - points[b][1]) <= 50 });
}

describe('what sight makes out', () => {
	it('names and remembers by id only what it makes out; a vague figure goes by a label of its own and leaves no memory', async () => {
		const director = await scene().addCharacter('Ada', { mind: { rethinkingThreshold: 0 } }).connect();
		const mind = director.character('Ada')!.mind!;
		const sight = String(director.senses.all.sight('Ada', mind));
		assert.match(sight, /Bo .*Cy|Cy .*Bo/s);
		assert.match(sight, /FigureA 45 paces in front of you/);
		assert.doesNotMatch(sight, /Ivo|Eda|\?/);
		mind.memory.noteSeen();
		await mind.memory.remember('FigureA is watching me');
		const kept = director.character('Ada')!.persona.memory.all();
		assert.deepEqual(kept.flatMap((r) => r.tags.filter((t) => t.startsWith('seen:'))).sort(), ['seen:Bo', 'seen:Cy']);
		assert.ok(kept.some((r) => r.text === 'FigureA is watching Ada'), 'a label is kept as a word, never as who it is');
		assert.ok(kept.every((r) => !r.text.includes('Ivo')), kept.map((r) => r.text).join('\n'));
		director.dispose();
	});

	it('letters each vague thing by its kind, the same while it stays vague; made out, it is shown by name and the label names no one', async () => {
		const points:{ [name:string]:Vec } = { Ada: [0, 0], Ivo: [0, -45], Eda: [5, -45] };
		const tome = { id: 'RedTome', point: [0, -46], tags: [], kind: 'Book' };
		const crate = { id: 'Crate', point: [0, -47], tags: [] };
		const director = await scene(points, [tome, crate]).addCharacter('Ada', { mind: { rethinkingThreshold: 0 } }).connect();
		const mind = director.character('Ada')!.mind!;
		const look = ():string => String(director.senses.all.sight('Ada', mind));
		const first = look();
		assert.deepEqual(first.match(/\b(Book|Figure|Something)[A-Z]+\b/g)?.sort(), ['BookA', 'FigureA', 'FigureB', 'SomethingA'], first);
		assert.doesNotMatch(first, /Ivo|Eda|RedTome|Crate/);
		const ivo = mind.persona.names.peek('Ivo')!;
		assert.equal(look(), first, 'the same letters while it stays vague');
		assert.equal(mind.persona.names.read(ivo), 'Ivo', 'the mind acts on it by its label');
		assert.equal(mind.shownSteps([{ verb: 'go_to', args: { target: 'Ivo' } }], director.verbs, ArcFormat.Unconstrained), `go_to(${ivo})`, 'and its own code shows the label it wrote');
		points.Ivo = [0, -3];
		assert.match(look(), /Ivo 3 paces/);
		assert.equal(mind.persona.names.resolve(ivo), ivo, 'the label names no one any more');
		assert.equal(mind.shownSteps([{ verb: 'go_to', args: { target: 'Ivo' } }], director.verbs, ArcFormat.Unconstrained), 'go_to(Ivo)');
		director.dispose();
	});

	it('walks to a vague figure by its label', async () => {
		const prompts:string[] = [];
		const director = await scene(undefined, [], (req) => {
			prompts.push(String(req.messages.at(-1)?.content));
			return { content: 'go_to(FigureA)', toolCalls: [] };
		})
			.withPriorityMindQueue({ processInterval: 0 })
			.withIntervals({ think: Infinity })
			.withMind({ rethinkInterval: 100, arcFormat: ArcFormat.Unconstrained })
			.withDefaultKit({ verbs: ['wait', 'say', 'go_to'] })
			.addCharacter('Ada', { mind: { rethinkingThreshold: 0 } })
			.connect();
		const arcs:unknown[] = [];
		director.onThought((event) => event.kind === 'end' && arcs.push(event.arc));
		director.queue!.enqueueMajor('Ada');
		for (let n = 0; n < 40 && arcs.length === 0; n++) {
			director.tick(0.1);
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		assert.match(prompts[0], /FigureA 45 paces/);
		assert.doesNotMatch(prompts[0], /Ivo/);
		assert.deepEqual(arcs[0], [{ verb: 'go_to', args: { target: 'Ivo' } }]);
		director.dispose();
	});

	it('keeps memories by id and shows each mind its own names, across a move into a collective', async () => {
		const director = await scene()
			.withNames((observer, target) => (target.id !== 'Bo' ? target.id : observer.id === 'Ada' ? 'Hooded' : 'Smith'))
			.addCharacter('Ada', { mind: { rethinkingThreshold: 0 } })
			.addCollective('Watch', { mind: { rethinkingThreshold: 0 }, characters: { Cy: {} } })
			.connect();
		const ada = director.character('Ada')!;
		const own = ada.mind!;
		assert.match(String(director.senses.all.sight('Ada', own)), /Hooded/);
		own.memory.noteSeen();
		await own.memory.remember('Hooded owes me a loaf');
		const kept = ():string[] => ada.persona.memory.all().map((r) => r.text);
		assert.ok(kept().includes('Bo owes Ada a loaf'), kept().join('\n'));
		assert.ok(kept().some((text) => text.startsWith('Ada last saw Bo: Bo ')), kept().join('\n'));
		assert.deepEqual(await own.memory.recall({ query: 'loaf' }), ['moments ago: Hooded owes you a loaf']);
		ada.collective = director.collective('Watch')!;
		assert.ok(kept().includes('Bo owes Ada a loaf'), 'its own memory is untouched by the move');
		const watch = director.collective('Watch')!;
		watch.mind!.seen({ id: 'Bo' });
		watch.persona.memory.add({ category: 'semantic', text: (name) => `${name('Bo')} owes Ada a loaf`, tags: [], timestamp: 0 }, 0);
		assert.deepEqual(await watch.mind!.memory.recall({ query: 'loaf' }), ['moments ago: Smith owes Ada a loaf', 'moments ago: Smith owes Ada a loaf'], 'its own record, and Ada\'s note, which it reads since she joined');
		director.dispose();
	});

	it('teaches each character\'s own book what its collective\'s mind makes out through its eyes, as the rule names it for that character', async () => {
		const director = await scene()
			.withNames((observer, target) => (target.id !== 'Bo' ? target.id : observer.id === 'Cy' ? 'Smith' : 'Hooded'))
			.addCollective('Watch', { mind: { rethinkingThreshold: 0 }, characters: { Cy: {} } })
			.connect();
		const watch = director.collective('Watch')!;
		assert.match(String(director.senses.all.sight('Cy', watch.mind)), /Hooded/);
		assert.equal(watch.persona.names.peek('Bo'), 'Hooded');
		assert.equal(director.character('Cy')!.persona.names.peek('Bo'), 'Smith');
		director.dispose();
	});

	it('gives as news each thing it is shown, by name, never how far it stands', async () => {
		const director = await scene().addCharacter('Ada', { mind: {} }).connect();
		const reading = director.senses.all.sight('Ada', director.character('Ada')!.mind!) as SenseReading;
		assert.ok(reading.news.includes('Bo'), reading.news.join(', '));
		assert.ok(reading.news.every((part) => !/\d/.test(part)), reading.news.join(', '));
		director.dispose();
	});

	it('finds on its first look what changed since what the host says it last saw, and is reminded by it', async () => {
		const prompts:string[] = [];
		const bridge:SeenObject = { id: 'Bridge', point: [0, -5], tags: [], state: { position: 'lowered' } };
		const chat:FakeChatFn = (req) => {
			prompts.push(String(req.messages.at(-1)?.content));
			return { content: 'wait()', toolCalls: [] };
		};
		const director = await scene(undefined, [bridge], chat)
			.addCharacter('Ada', { mind: { intrusionThreshold: 0.1 }, lastSeen: { Bridge: { position: 'raised' } }, memories: [{ text: 'The Bridge crushed my cart.', tags: ['Bridge'] }] })
			.connect();
		await director.character('Ada')!.mind!.thinkNow({ enact: false });
		assert.match(prompts[0], /Bridge was raised when you last saw it\. Now it is lowered\./);
		assert.match(prompts[0], /\[unbidden: The Bridge crushed your cart\.\]/);
		director.dispose();
	});

	it('remembers the state it saw a thing in, says once what changed, and changed() holds until it has seen it', async () => {
		const bridge:SeenObject = { id: 'Bridge', point: [0, -5], tags: [], state: { position: 'raised' } };
		const director = await scene(undefined, [bridge]).addCharacter('Ada', { mind: { rethinkingThreshold: 0 } }).connect();
		const mind = director.character('Ada')!.mind!;
		const look = ():void => {
			director.senses.all.sight('Ada', mind);
		};
		const changed = ():boolean => {
			const { value } = director.evaluate('Ada', 'changed("Bridge")');
			return value.kind === 'bool' && value.value;
		};
		// A thought that ends well keeps what it saw.
		const thought = ():void => internalsOf(mind.memory).commitSeen();
		const sighting = ():MemoryRecord | undefined => mind.persona.memory.all().find((r) => r.tags.includes('seen:Bridge'));
		look();
		assert.deepEqual(mind.memory.noteSeen(), [], 'nothing seen before');
		thought();
		bridge.state = { position: 'lowered' };
		director.tick(0.1);
		assert.equal(changed(), true);
		look();
		assert.deepEqual(mind.memory.noteSeen(), ['Bridge was raised when you last saw it. Now it is lowered.']);
		internalsOf(mind).stamp(7);
		look();
		assert.deepEqual(mind.memory.noteSeen(), ['Bridge was raised when you last saw it. Now it is lowered.'], 'its thought failed: told again');
		assert.equal(sighting()?.timestamp, 7, 'last seen now');
		thought();
		look();
		assert.deepEqual(mind.memory.noteSeen(), [], 'said once');
		director.tick(0.1);
		assert.equal(changed(), false);
		director.dispose();
	});

	it('tells once that a thing is gone from where it last saw it, only where it makes that spot out clearly', async () => {
		const cart:SeenObject = { id: 'Cart', point: [0, -5], tags: [] };
		const barrel:SeenObject = { id: 'Barrel', point: [0, -30], tags: [] };
		const things = [cart, barrel];
		const director = await scene(undefined, things).addCharacter('Ada', { mind: { rethinkingThreshold: 0 } }).connect();
		const mind = director.character('Ada')!.mind!;
		const look = ():string[] => {
			director.senses.all.sight('Ada', mind);
			const told = mind.memory.noteSeen();
			internalsOf(mind.memory).commitSeen();
			return told;
		};
		const sighting = (id:string):MemoryRecord | undefined => mind.persona.memory.all().find((r) => r.tags.includes(`seen:${id}`));
		assert.deepEqual(look(), []);
		assert.deepEqual(sighting('Cart')?.at, [0, -5]);
		assert.equal(sighting('Bo')?.at, undefined, 'a character moves: none kept');
		things.length = 0;
		assert.deepEqual(look(), ['Cart is gone from where you last saw it.'], 'the barrel stood too far to tell');
		assert.match(sighting('Cart')!.text, /Later it was gone from there\.$/);
		assert.deepEqual(look(), [], 'said once');
		things.push(cart);
		look();
		assert.equal(sighting('Cart')?.tags.includes('gone'), false, 'seen again');
		director.dispose();
	});

	it('finds nothing gone that it carries off itself', async () => {
		const things:SeenObject[] = [{ id: 'Lute', point: [0, -2], tags: [] }];
		const pockets:ItemRow[] = [];
		const director = await scene(undefined, things, undefined, { getInventory: () => ({ pockets }) }).addCharacter('Ada', { mind: { rethinkingThreshold: 0 } }).connect();
		const mind = director.character('Ada')!.mind!;
		const look = ():string[] => {
			director.senses.all.sight('Ada', mind);
			return mind.memory.noteSeen();
		};
		look();
		things.length = 0;
		pockets.push({ id: 'Lute', type: 'Lute' });
		assert.deepEqual(look(), []);
		director.dispose();
	});

	describe('notice rules', () => {
		/**
		 * Ada by an Oak, a Boulder, a Column and what is `more`, with what is in her bag; Woody with an Axe, Rocky with a
		 * Pickaxe, and Gm, a gamemaster: trees by a watch (shorthand), rocks by callbacks with notes, pillars never.
		 */
		function woods(bag:string[], more:SeenObject[] = []) {
			const points:{ [name:string]:Vec } = { Ada: [0, 0], Woody: [0, 2], Rocky: [2, 2], Gm: [0, 0] };
			const bags:{ readonly [id:string]:readonly string[] } = { Ada: bag, Woody: ['Axe'], Rocky: ['Pickaxe'] };
			const things:SeenObject[] = [{ id: 'Oak', kind: 'Tree', point: [0, -4], tags: ['tree'] }, { id: 'Boulder', kind: 'Rock', point: [2, -4], tags: ['boulder', 'rock'], note: 'mossy' }, { id: 'Column', kind: 'Pillar', point: [-2, -4], tags: ['pillar'] }, ...more];
			const rock = [{ when: (id:string) => !!bags[id]?.includes('Pickaxe'), note: 'ore in it' }, { when: (id:string) => !!bags[id]?.includes('Axe'), note: 'a seat' }];
			return scene(points, things, undefined, {
				find: (id) => (points[id] || id === 'Oak' ? id : undefined),
				getThings: () => ['Oak'],
				getTags: (id) => (id === 'Oak' ? ['tree'] : []),
				getInventory: (id) => ({ pockets: (bags[id] ?? []).map((item) => ({ id: item, type: item })) }),
			})
				.withSight({ notice: { tree: 'isCarrying(me, "Axe")', rock, pillar: () => false } })
				.addCharacter('Ada', { mind: { rethinkingThreshold: 0 } })
				.addCharacter('Woody', { mind: { rethinkingThreshold: 0 } })
				.addCharacter('Rocky', { mind: { rethinkingThreshold: 0 } })
				.addGamemaster('Gm');
		}

		it('sees a noticed thing only while its rule holds for the one looking, a gamemaster too', async () => {
			const bag:string[] = [];
			const director = await woods(bag).connect();
			const sight = (id:string):string => String(director.senses.all.sight(id,(director.character(id) ?? director.gamemaster(id))!.mind!));
			assert.doesNotMatch(sight('Ada'), /Oak|Boulder|Column/);
			bag.push('Axe');
			assert.match(sight('Ada'), /Oak 4 paces/, 'a watch, with no note');
			assert.match(sight('Ada'), /Boulder \(mossy, a seat\)/, 'a later rule that holds, its note after the host\'s');
			bag.push('Pickaxe');
			assert.match(sight('Ada'), /Boulder \(mossy, ore in it\)/, 'the first rule that holds');
			assert.doesNotMatch(sight('Ada'), /Column/);
			assert.doesNotMatch(sight('Gm'), /Oak|Boulder|Column/, 'a gamemaster carries nothing');
			director.dispose();
		});

		it('tells a gamemaster how many of each kind it does not notice, and find names them from what it sees; an NPC is told nothing', async () => {
			const director = await woods([], [{ id: 'Elm', kind: 'Tree', point: [0, -8], tags: ['tree'] }, { id: 'Ash', kind: 'Tree', point: [0, -12], tags: ['tree'] }]).connect();
			const gm = director.gamemaster('Gm')!.mind!;
			const ada = director.character('Ada')!.mind!;
			assert.match(String(director.senses.all.sight('Gm', gm)), /\nHidden from you: 3 Tree, 1 Rock, 1 Pillar\. To work with any of them, first reply \{"tool":"find","kind":"Tree\|Rock\|Pillar"\}, before you write your steps: it names them\. Only then can you remove or use them\.$/, 'the call as a schema reply writes it');
			gm.settings.arcFormat = ArcFormat.Unconstrained;
			assert.match(String(director.senses.all.sight('Gm', gm)), /\nHidden from you: 3 Tree, 1 Rock, 1 Pillar\. To work with any of them, first call the tool find\(kind\), before you write your Arc: it names them\. Only then can you remove or use them\.$/);
			assert.doesNotMatch(String(director.senses.all.sight('Ada', ada)), /Hidden/);
			assert.equal(gm.canCallTool('find'), true);
			assert.equal(ada.canCallTool('find'), false, 'offered to gamemasters only');
			const sight = director.getSight()!;
			const find = (args:unknown):string => sight.find(gm, 'Gm', args);
			assert.equal(find({ kind: 'Trees' }), 'Now seen: Oak 4 paces north of Ada; Elm 10 paces north of Ada; Ash 10 paces north of Ada.', 'nearest first, each from the nearest thing it sees');
			assert.equal(gm.persona.names.resolve('Elm', false), 'Elm', 'it acts on them by name');
			assert.equal(find({ kind: 'Rock', near: 'Rocky' }), 'Now seen: Boulder 5 paces north of Rocky.');
			assert.equal(find({ kind: 'Rock', near: 'Bram' }), 'No Bram in your sight.');
			assert.equal(find({ kind: 'Cloud' }), 'Nothing of that kind is hidden from you.');
			sight.configure({ findLimit: 2 });
			assert.equal(find({ kind: 'Tree', near: 'Woody' }), 'Now seen: Oak 5 paces north of Woody; Elm 10 paces north of Woody. …and 1 more Tree: find(kind=Tree, near=…) names those nearest another thing.');
			director.dispose();
		});

		it('tells what stands nearest a thing from it, hidden things and where it looks from too', async () => {
			const director = await woods([]).connect();
			const gm = director.gamemaster('Gm')!.mind!;
			const sight = director.getSight()!;
			assert.equal(sight.around(gm, 'Gm', 'Oak', 3), 'Boulder 2 paces east, Column 2 paces west, Ada 4 paces south', 'nearest first, the hidden too');
			assert.equal(sight.around(gm, 'Gm', 'Woody', 3), 'Ada 2 paces north, Rocky 2 paces east, you 2 paces north', 'where it looks from too, itself as you');
			assert.equal(sight.around(gm, 'Gm', 'Nobody', 3), undefined);
			director.dispose();
		});

		it('says what a thing is in, by the shapes of what holds it, before what stands nearest it', async () => {
			const at:{ [id:string]:Vec } = { Gm: [0, 0], Field: [0, -4], Oak: [1, -4], Well: [0, -12] };
			const director = await scene({ Gm: [0, 0] }, [{ id: 'Field', point: at.Field, tags: ['field'] }, { id: 'Oak', point: at.Oak, tags: ['tree'] }, { id: 'Well', point: at.Well, tags: ['well'] }])
				.withSight({ notice: { tree: [{ when: 'true' }] } })
				.withWorld({ ...OPEN_WORLD, geometry: { axes: Axes.Plane, getPose: (id) => ({ point: at[id] ?? [0, 0], facing: [0, -1] }), getShapes: (id) => (id === 'Field' ? [{ type: 'box', extent: [6, 6] }] : undefined) } })
				.addGamemaster('Gm')
				.connect();
			assert.equal(director.getSight()!.around(director.gamemaster('Gm')!.mind!, 'Gm', 'Oak', 2), 'in Field, you 5 paces south, Well 10 paces north');
			director.dispose();
		});

		it('offers a gamemaster find only while its look hides something', async () => {
			const director = await scene({ Gm: [0, 0] }, [{ id: 'Elm', point: [0, -4], tags: ['tree'] }])
				.withSight({ notice: { tree: [{ when: 'true' }] } })
				.addGamemaster('Gm')
				.connect();
			const gm = director.gamemaster('Gm')!.mind;
			assert.equal(gm.canCallTool('find'), false);
			assert.doesNotMatch(String(director.senses.all.sight('Gm', gm)), /Hidden|find/);
			director.dispose();
		});

		it('asks a watch rule over what features see, an item\'s kept values among them, without looking again', async () => {
			const director = await woods(['Axe']).withItemBehaviors({ Lantern: { state: { oil: { start: 1, min: 0, max: 1, step: 1 } }, effects: {} } }).connect();
			assert.match(String(director.senses.all.sight('Ada', director.character('Ada')!.mind!)), /Oak 4 paces/);
			director.dispose();
		});

		it('finds nothing gone or lost from sight that it only stops noticing', async () => {
			const bag = ['Axe'];
			const director = await woods(bag).connect();
			const mind = director.character('Ada')!.mind!;
			const look = ():string[] => {
				director.senses.all.sight('Ada', mind);
				const told = mind.memory.noteSeen();
				internalsOf(mind.memory).commitSeen();
				return told;
			};
			assert.deepEqual(look(), []);
			assert.equal(director.isMet('Ada', 'hasLostSight(me, Oak)'), false);
			assert.ok(mind.persona.memory.all().some((r) => r.tags.includes('seen:Oak')));
			bag.length = 0;
			assert.deepEqual(look(), [], 'dropping the axe does not take the tree away');
			assert.equal(director.isMet('Ada', 'hasLostSight(me, Oak)'), false);
			assert.ok(mind.persona.memory.all().every((r) => !r.tags.includes('gone')));
			director.dispose();
		});
	});

	it('sees within a field of view where one is set, a character\'s own over the director\'s; all around without', async () => {
		// Facing north (-z): Bo ahead, Ivo to the side, Kim a little behind the side, Eda behind.
		const points:{ [name:string]:Vec } = { Ada: [0, 0], Owl: [0.5, 0], Cat: [0, 0.2], Bo: [0, -3], Ivo: [3, 0], Kim: [-3, 0.8], Eda: [0, 3] };
		const director = await scene(points)
			.withSight({ fieldOfView: { clear: 120, dim: 180, vague: 220 } })
			.addCharacter('Ada', { mind: { rethinkingThreshold: 0 } })
			.addCharacter('Owl', { mind: { rethinkingThreshold: 0 }, fieldOfView: 360 })
			.addCharacter('Cat', { mind: { rethinkingThreshold: 0 }, fieldOfView: 180 })
			.connect();
		const sight = (id:string):string => String(director.senses.all.sight(id,director.character(id)!.mind!));
		assert.match(sight('Ada'), /Bo 3 paces/);
		assert.doesNotMatch(sight('Ada'), /Eda/, 'nothing behind it');
		assert.match(sight('Ada'), /Ivo 3 paces to your right/, 'to its side: dim, by name');
		assert.match(sight('Ada'), /FigureA/, 'a little behind: vague');
		assert.doesNotMatch(sight('Ada'), /Kim/);
		assert.match(sight('Owl'), /Eda/, 'its own field, all around');
		assert.match(sight('Cat'), /Ivo 3 paces to your right/, 'a cone 180 across: its sides whole');
		assert.doesNotMatch(sight('Cat'), /Eda|Kim|FigureA/, 'nothing past them, not even vaguely');
		director.dispose();
	});

	it('sees one exactly beside it in a cone 180 across, whichever way it faces', async () => {
		let yaw = 0;
		const way = ():Vec => [Math.sin(yaw), -Math.cos(yaw)];
		const director = await new ArcDirector<string>()
			.addFake({})
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: ['wait'] })
			.withWorld({ find: (id) => id })
			.withSight({ fieldOfView: 180, look: (id) => ({ self: { id, point: [0, 0], facing: way() }, objects: [{ id: 'Bo', point: [-way()[1] * 3, way()[0] * 3], tags: [] }] }) })
			.addCharacter('Ada', { mind: { rethinkingThreshold: 0 } })
			.connect();
		const missed = [...Array(360).keys()].filter((deg) => {
			yaw = deg * Math.PI / 180;
			return !director.getSight()!.sees('Ada', 'Bo');
		});
		assert.deepEqual(missed, []);
		director.dispose();
	});

	it('says who perceives an event: whoever makes out one it is about, not one too far to', async () => {
		const director = await scene()
			.addCharacter('Ada', { mind: { rethinkingThreshold: 0 } })
			.addCharacter('Far', { mind: { rethinkingThreshold: 0 } })
			.connect();
		director.pushEvent({ kind: 'Theft', text: (who) => `${who('Bo')} stole a loaf` });
		assert.equal(director.character('Ada')!.mind!.events().length, 1, 'Bo is 3 paces from Ada');
		assert.equal(director.character('Far')!.mind!.events().length, 0, 'and 117 from Far');
		director.dispose();
	});

	it('pools every unit\'s vague sightings in a collective, even of the same one', async () => {
		const points:{ [name:string]:Vec } = { Mira: [0, 0], Tomas: [80, 0], Stranger: [40, -3] };
		const director = await scene(points).addCollective('Hive', { mind: { rethinkingThreshold: 0 }, characters: { Mira: {}, Tomas: {} } }).connect();
		const sight = String(director.senses.all.sight('Mira',director.collective('Hive')!.mind!));
		assert.equal(sight.match(/FigureA/g)?.length, 2, sight);
		assert.doesNotMatch(sight, /Stranger|\?/);
		director.dispose();
	});

	it('marks what the mind owns and names other owners in its own names, and shows nothing of what no one owns', async () => {
		const things:SeenObject[] = [{ id: 'Cottage', point: [10, -10], tags: [] }, { id: 'Cart', point: [-10, -10], tags: [] }, { id: 'Well', point: [0, 10], tags: [] }];
		const owners:{ readonly [thing:string]:string } = { Cottage: 'Ada', Cart: 'Bo' };
		const director = await scene({ Ada: [0, 0], Bo: [0, -3] }, things)
			.withNames((observer, target) => (target.id === 'Bo' ? 'Carter' : target.id))
			.addCharacter('Ada', { mind: { rethinkingThreshold: 0 } })
			.connect();
		director.world!.transfers = { transfer: () => () => undefined, getOwner: (thing) => owners[thing] };
		const sight = String(director.senses.all.sight('Ada', director.character('Ada')!.mind!));
		assert.match(sight, /Cottage \(yours\)/, sight);
		assert.match(sight, /Cart \(Carter's\)/, sight);
		assert.match(sight, /Well(?! \()/, sight);
		assert.doesNotMatch(sight, /\bBo\b/, sight);
		director.dispose();
	});
});

describe('earshot by what a mind can tell', () => {
	it('names whom it sees, and a voice it cannot place by a name of its own it can answer; seen speaking, the voice is theirs', async () => {
		const points:{ [name:string]:Vec } = { Ada: [0, 0], Bo: [0, -3], Cy: [0, -30], Ivo: [0, -45], Eda: [0, -80], Far: [0, -120] };
		const director = await scene(points).addCharacter('Ada', { mind: { rethinkingThreshold: 0 } }).connect();
		const mind = director.character('Ada')!.mind!;
		const talk = director.getTalk()!;
		const earshot = ():string => String(director.senses.all.earshot('Ada', mind));
		const heard = ():string[] => mind.events().map((e) => e.text);
		director.senses.all.sight('Ada', mind);
		assert.match(earshot(), /In talking range: Bo, Cy, someone you cannot make out\./, 'Ivo, vague and silent');
		assert.equal(talk.canSay('Ada', 'Ivo').ok, false);
		talk.say('Ivo', 'Who goes there?', 'Ada', 1);
		assert.deepEqual(heard(), ['VoiceA says to you: "Who goes there?"'], 'heard, not made out: a voice of its own');
		assert.match(earshot(), /In talking range: Bo, Cy, VoiceA\./);
		assert.equal(talk.canSay('Ada', mind.persona.names.resolve('VoiceA')).ok, true, 'a voice it heard, it can answer');
		points.Bo = [0, -45];
		talk.say('Bo', 'Over here.', 'Ada', 2);
		assert.equal(heard().at(-1), 'VoiceB says to you: "Over here."', 'one it saw, silent, heard out of sight: not by the face');
		points.Bo = [0, -3];
		// Everyone faces north: Ivo just north of Ada turns his back on her.
		points.Ivo = [0, -3];
		talk.say('Ivo', 'It is me.', 'Ada', 3);
		assert.equal(heard().at(-1), 'Ivo says to you: "It is me."', 'seen speaking with his back to her, one she knows on sight: the voice is his');
		points.Ivo = [0, -45];
		assert.deepEqual(heard().slice(0, 1), ['Ivo says to you: "Who goes there?"'], 'seen speaking: its voice is theirs, back to its first line');
		talk.say('Ivo', 'Still here.', 'Ada', 4);
		assert.equal(heard().at(-1), 'Ivo says to you: "Still here."', 'a voice it knows, out of sight');
		assert.match(earshot(), /In talking range: Bo, Cy, Ivo\./);
		director.dispose();
	});
});

describe('observe by sight\'s tiers', () => {
	it('makes out twice as far as sight; dim says to get closer, and vague or farther is no one by that name', async () => {
		const director = await scene().addCharacter('Ada', { mind: { rethinkingThreshold: 0 } }).connect();
		const mind = director.character('Ada')!.mind!;
		const observe = (expr:string) => director.tools.all.observe.handler('Ada', { expr }, mind, undefined as never);
		assert.equal(await observe('isNear(Cy, me, 40)'), 'true', 'dim at sight is clear at twice its range');
		assert.equal(await observe('isNear(Ivo, me, 50)'), 'true\nIvo: too far to make out clearly; get closer to see');
		assert.deepEqual(await observe('isNear(Eda, me, 100)'), { error: 'Eda: you make out no one by that name from here; get closer to see' });
		assert.deepEqual(await observe('isNear(Far, me, 200)'), { error: 'Far: you make out no one by that name from here; get closer to see' }, 'vague and farther alike: it never learns who a vague figure is');
		assert.equal(await observe('count(others.filter(u => u.name == "Ivo"))'), '1\nIvo: too far to make out clearly; get closer to see');
		assert.equal(await observe('count(others)'), '3', 'Bo, Cy and Ivo; Eda vague, Far unseen');
		const again = 'Asking again will not change that: move, look, or act.';
		assert.equal(await observe('others.filter(u => isNear(u, me, 1))'), `No one here matches others.filter(u => isNear(u, me, 1)). ${again}`);
		assert.equal(await observe('items'), `Nothing here matches items. ${again}`);
		director.senses.all.sight('Ada', mind);
		assert.deepEqual(await observe('isNear(FigureA, me, 50)'), { error: 'FigureA: too far to make out; get closer to see' }, 'its label says nothing of who it is, even where observe makes it out');
		director.dispose();
	});

	it('keeps to its own range factor', async () => {
		const director = await scene().withSight({ observeRangeFactor: 1 }).addCharacter('Ada', { mind: { rethinkingThreshold: 0 } }).connect();
		const observe = (expr:string) => director.tools.all.observe.handler('Ada', { expr }, director.character('Ada')!.mind!, undefined as never);
		assert.equal(await observe('isNear(Cy, me, 40)'), 'true\nCy: too far to make out clearly; get closer to see');
		assert.deepEqual(await observe('isNear(Ivo, me, 50)'), { error: 'Ivo: you make out no one by that name from here; get closer to see' });
		director.dispose();
	});
});

describe('asking whether one sees another', () => {
	it('tells the look whom it is asked after, and reads a look of that one alone as it reads a whole one', async () => {
		const points:{ [id:string]:Vec } = { Ada: [0, 0], Bo: [0, -3], Far: [0, -120] };
		const asked:(string | undefined)[] = [];
		const director = await scene(points)
			.withSight({ look: (id, only) => {
				asked.push(only);
				const seen = Object.keys(points).filter((other) => other !== id && (only === undefined || other === only));
				return { self: { id, point: points[id], facing: [0, -1] }, objects: seen.map((other) => ({ id: other, point: points[other], tags: ['character'] })) };
			} })
			.addCharacter('Ada', { mind: { rethinkingThreshold: 0 } })
			.connect();
		const sight = director.getSight()!;
		asked.length = 0;
		assert.deepEqual([sight.sees('Ada', 'Bo'), sight.sees('Ada', 'Far'), sight.sees('Ada', 'Nobody')], [true, false, false]);
		assert.deepEqual(asked, ['Bo', 'Far', 'Nobody']);
		assert.deepEqual(sight.seenBy('Ada')?.objects.map((o) => o.id), ['Bo'], 'a whole look is asked after no one');
		assert.equal(asked.at(-1), undefined);
		director.dispose();
	});
});

describe('a range of the game\'s own', () => {
	for (const [what, range] of [
		['a wider range', { clear: 60, dim: 90, vague: 100 }],
		['a range function', () => 1],
	] as const) {
		it(`sees as far as ${what} says, in the sight text, the roster and sees`, async () => {
			const director = await scene().withSight({ range }).addCollective('Team', { commander: 'Ada', characters: { Ada: { mind: { rethinkingThreshold: 0 } } } }).connect();
			const team = director.collective('Team')!;
			const sight = String(director.senses.all.sight('Ada', team.mind!));
			assert.match(sight, /Eda 80 paces/);
			const roster = director.getSight()!.othersSeenBy('Ada', team, team.mind!).map((o) => o.name);
			assert.ok(roster.includes('Eda'), roster.join(', '));
			assert.equal(director.getSight()!.sees('Ada', 'Eda'), true);
			assert.equal(director.getSight()!.sees('Ada', 'Far'), typeof range === 'function');
			director.dispose();
		});
	}
});

describe('the roster\'s reach', () => {
	it('tags each one in reach, in reach with no clear shot, or out of reach, and asks light only of those in reach', () => {
		const points:{ [name:string]:Vec } = { Ada: [0, 0], Bo: [0, -1.5], Cy: [1.5, 0], Dee: [0, -5] };
		const asked:Vec[] = [];
		const director = new ArcDirector<string>()
			.addFake({})
			.withVerbs((v) => v.addStock().addStockCollective())
			.withDefaultKit({ verbs: ['wait'] })
			.withWorld({ ...OPEN_WORLD, find: (id) => (points[id] ? id : undefined), geometry: {
				axes: Axes.Plane,
				getPose: (id) => ({ point: points[id] ?? [0, 0] }),
				getReach: () => 2,
				// A wall between Ada and Cy.
				getClarity: (what, a, b) => {
					asked.push(b);
					return b[0] > 1 ? 0 : 1;
				},
			} })
			// Seen whatever stands between, so sight asks no clarity of its own.
			.withSight({ look: (id) => ({ self: { id, point: points[id] }, objects: Object.keys(points).filter((o) => o !== id).map((o) => ({ id: o, point: points[o], tags: ['character'], always: true })) }) })
			.addCollective('Team', { commander: 'Ada', characters: { Ada: {} } });
		director.tick(0);
		const team = director.collective('Team')!;
		const roster = director.getSight()!.othersSeenBy('Ada', team, team.mind!).map((o) => o.text);
		assert.deepEqual(roster, ['Bo 2 paces (in reach)', 'Cy 2 paces (in reach, no clear shot)', 'Dee 5 paces (out of reach)']);
		assert.deepEqual(asked, [points.Bo, points.Cy], 'no light asked of Dee, out of reach');
		director.dispose();
	});
});

describe('stringifier settings', () => {
	it('keeps a setting a later call hands over as undefined', () => {
		const director = new ArcDirector().withSight({}).withStringifiers({ unit: 'pace' }).withStringifiers({ unit: undefined });
		assert.equal(director.getSight()?.unitName, 'pace');
	});
});

describe('sight by relevance', () => {
	/** Ada at the origin facing north, among `oaks` Oak trees one pace apart northward from 8 paces off, a Well to the east and Bo beside her. */
	function grove(oaks:number, options:SightOptions<string> = {}) {
		const trees = Array.from({ length: oaks }, (none, i):SeenObject => ({ id: `Oak${i + 1}`, kind: 'Tree', point: [0, -8 - 3 * i], tags: [] }));
		return scene({ Ada: [0, 0], Bo: [1, 0] }, [...trees, { id: 'Well', point: [12, 0], tags: [] }, { id: 'Lantern', point: [-12, -12], tags: [] }])
			.withSight({ limit: 4, ...options })
			.addCharacter('Ada', { mind: { rethinkingThreshold: 0 } })
			.connect();
	}
	const sightOf = (director:ArcDirector<string>):string => String(director.senses.all.sight('Ada', director.character('Ada')!.mind!));

	it('keeps no kind past its share of the limit, those of it nearest the one looking, and tells a character nothing of the rest', async () => {
		const director = await grove(6);
		const [shown, more] = sightOf(director).split('\n');
		assert.match(shown, /Bo .*Oak1 .*Oak2 .*Well/);
		assert.doesNotMatch(shown, /Oak3|Lantern/);
		assert.equal(more, undefined);
		director.dispose();
	});

	it('keeps a collective\'s own characters in view past the limit', async () => {
		const director = await scene({ Ada: [0, 0], Bo: [0, -10], Cy: [0, -3] }, [{ id: 'Barrel1', point: [1, 0], tags: [] }])
			.withSight({ limit: 1 })
			.addCollective('Team', { characters: { Ada: {}, Bo: {} } })
			.connect();
		const team = director.collective('Team')!;
		const sight = String(director.senses.all.sight('Ada', team.mind!));
		assert.match(sight, /Bo 10 paces/);
		assert.doesNotMatch(sight, /Barrel|Cy/);
		director.dispose();
	});

	it('tells a gamemaster by kind what it does not notice apart from what its limit left out, a character by its role', async () => {
		const director = await scene({ Gm: [0, 0], Bo: [1, 0], Cy: [2, 0] }, [{ id: 'Oak', kind: 'Tree', point: [0, -4], tags: ['tree'] }, { id: 'Barrel1', point: [3, 0], tags: [] }])
			.withSight({ limit: 1, notice: { tree: 'false' } })
			.addCharacter('Bo', { identity: { role: 'Smith' } })
			.addCharacter('Cy', { identity: { role: 'Smith' } })
			.addGamemaster('Gm')
			.connect();
		const sight = String(director.senses.all.sight('Gm', director.gamemaster('Gm')!.mind));
		assert.match(sight, /^Hidden from you: 1 Tree\. .*Only then can you remove or use them\.$/m);
		assert.match(sight, /^Left out of your sight to keep it short: 1 Smith, 1 Barrel\. A name you know works as well as one in sight; /m);
		director.dispose();
	});

	it('keeps in view what the last line heard or a goal names, by its kind or tag, over what is only near', async () => {
		const director = await grove(6, { kindShare: 1 });
		director.character('Ada')!.persona.goals.push({ text: 'Light the lanterns', priority: 1 });
		assert.match(sightOf(director), /Lantern/);
		director.dispose();
	});

	it('keeps in view what an Arc it wrote names, and nothing its prose says', async () => {
		const director = await grove(6, { relevance: { near: 0 } });
		const mind = director.character('Ada')!.mind!;
		mind.lastArc = [{ verb: 'say', args: { text: 'Bring me the Lantern', to: 'Bo' } }];
		assert.doesNotMatch(sightOf(director).split('\n')[0], /Lantern/, 'prose names nothing');
		mind.lastArc = [{ verb: 'wait', args: { until: 'isNear(me, Lantern, 2)' } }];
		assert.match(sightOf(director).split('\n')[0], /Lantern/);
		director.dispose();
	});

	it('shows a gamemaster what it does not notice once it has a reason to look at it, and find asks after a kind', async () => {
		const director = await scene({ Gm: [0, 0] }, [{ id: 'Oak', kind: 'Tree', point: [0, -4], tags: ['tree'] }, { id: 'Rock', point: [3, -4], tags: ['rock'] }])
			.withSight({ notice: { tree: 'false', rock: 'false' } })
			.addGamemaster('Gm')
			.connect();
		const sight = director.getSight()!;
		const gm = director.gamemaster('Gm')!.mind;
		const look = ():string => String(director.senses.all.sight('Gm', gm));
		assert.match(look(), /^Hidden from you: 1 Tree, 1 Rock\./m);
		gm.persona.goals.push({ text: 'Fell every tree', priority: 1 });
		assert.match(look(), /Oak 4 paces/);
		assert.match(sight.find(gm, 'Gm', { kind: 'Rock' }), /^Now seen: Rock/);
		assert.match(look(), /Rock 5 paces/, 'asked after, it is kept in view');
		director.dispose();
	});

	it('weighs a reason a game draws attention by, as its relevance says', async () => {
		const director = await grove(6, { relevance: { threat: 9 } });
		director.getSight()!.drawAttention(director.character('Ada')!.mind!, ['Oak6'], 'threat');
		assert.match(sightOf(director).split('\n')[0], /Oak6/);
		director.dispose();
	});

	it('cuts nothing and offers no find without a limit', async () => {
		const director = await grove(6, { limit: undefined });
		const mind = director.character('Ada')!.mind!;
		assert.match(sightOf(director), /Oak6.*Lantern|Lantern.*Oak6/s);
		assert.doesNotMatch(sightOf(director), /Hidden/);
		assert.equal(mind.canCallTool('find'), false);
		director.dispose();
	});
});

describe('a crowd by name', () => {
	it('gives a far crowd a throwaway name of its kind that steps resolve to its nearest member, never one the book already holds', async () => {
		const points:{ [name:string]:Vec } = { Ada: [0, 0], Oak1: [1, -21], Oak2: [2, -22], Oak3: [3, -20], TreesA: [5, 0] };
		const director = await new ArcDirector<string>()
			.addFake()
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: ['wait', 'go_to'] })
			.withWorld({ ...OPEN_WORLD, find: (id) => (points[id] ? id : undefined), geometry: { axes: Axes.Plane, getPose: (id) => ({ point: points[id] ?? [0, 0], facing: [0, -1] }) } })
			.withSight({ look: (id) => ({ self: { id, point: points[id], facing: [0, -1] }, objects: [...['Oak1', 'Oak2', 'Oak3'].map((oak) => ({ id: oak, point: points[oak], tags: ['tree'] })), { id: 'TreesA', point: points.TreesA, tags: [] }] }) })
			.addCharacter('Ada', { mind: {} })
			.connect();
		const mind = director.character('Ada')!.mind!;
		// A thing in sight already goes by TreesA in its book: the crowd takes the next letters.
		assert.match(String(director.senses.all.sight('Ada', mind)), /3 trees 20 paces in front of you, TreesB\./);
		assert.equal(mind.persona.names.resolve('TreesB'), 'Oak3', 'the nearest of them');
		director.dispose();
	});

	it('leads to the real thing where the mind knows it by another name', async () => {
		const points:{ [name:string]:Vec } = { Ada: [0, 0], Oak1: [1, -21], Oak2: [2, -22], Oak3: [3, -20] };
		const director = await new ArcDirector<string>()
			.addFake()
			.withVerbs((v) => v.addStock())
			.withDefaultKit({ verbs: ['wait', 'go_to'] })
			.withWorld({ ...OPEN_WORLD, find: (id) => (points[id] ? id : undefined), geometry: { axes: Axes.Plane, getPose: (id) => ({ point: points[id] ?? [0, 0], facing: [0, -1] }) } })
			.withNames((observer, target) => (target.id === 'Oak3' ? 'OldOak' : target.id))
			.withSight({ look: (id) => ({ self: { id, point: points[id], facing: [0, -1] }, objects: ['Oak1', 'Oak2', 'Oak3'].map((oak) => ({ id: oak, point: points[oak], tags: ['tree'] })) }) })
			.addCharacter('Ada', { mind: {} })
			.connect();
		const mind = director.character('Ada')!.mind!;
		assert.match(String(director.senses.all.sight('Ada', mind)), /3 trees 20 paces in front of you, TreesA\./);
		assert.equal(mind.persona.names.resolve('TreesA'), 'Oak3');
		director.dispose();
	});
});

describe('groupers', () => {
	it('folds what characters see with a game\'s own grouper, and only the groupers it lists', async () => {
		const points:{ [name:string]:Vec } = { Ada: [0, 0], Stone1: [-1, -20], Stone2: [0, -21], Stone3: [1, -20], Stone4: [0, -19] };
		const stones = ['Stone1', 'Stone2', 'Stone3', 'Stone4'];
		const rings:Grouper = {
			tier: 60,
			group: (things) => {
				const ring = things.filter((o) => o.tags.includes('stone'));
				return ring.length >= 4 ? { text: 'a ring of {count} stones {distance} {where}', things: ring, at: ring[0] } : undefined;
			},
		};
		const sightWith = async (stringifiers:Stringifiers):Promise<string> => {
			const director = await new ArcDirector<string>()
				.addFake()
				.withVerbs((v) => v.addStock())
				.withDefaultKit({ verbs: ['wait'] })
				.withWorld({ ...OPEN_WORLD, find: (id) => (points[id] ? id : undefined), geometry: { axes: Axes.Plane, getPose: (id) => ({ point: points[id] ?? [0, 0], facing: [0, -1] }) } })
				.withStringifiers(stringifiers)
				.withSight({ look: (id) => ({ self: { id, point: points[id], facing: [0, -1] }, objects: stones.map((stone) => ({ id: stone, point: points[stone], tags: ['stone'] })) }) })
				.addCharacter('Ada', { mind: {} })
				.connect();
			const text = String(director.senses.all.sight('Ada', director.character('Ada')!.mind!));
			director.dispose();
			return text;
		};
		assert.match(await sightWith({ groupers: { rings } }), /a ring of 4 stones 20 paces in front of you\./);
		assert.match(await sightWith({ groups: [Grouping.Attached] }), /Stone1.*Stone2/s, 'nothing folds them');
	});
});

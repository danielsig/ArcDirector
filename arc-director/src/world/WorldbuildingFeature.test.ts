import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseArcText } from '../arc/arc-parse.js';
import type { ArcResult } from '../arc/arc-types.js';
import { showNamingText } from '../character/text-with-ids.js';
import { ArcDirector } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import { dummyEntity } from '../expr/natives.js';
import { SceneWorldbuilding, type SceneWorldbuildingSpec } from '../scenario/scene-worldbuilding.js';
import { SceneWorld } from '../scenario/scene-world.js';
import type { DirectorJSON } from '../director/ArcDirector.js';
import { PersonaPart, type Dial } from './worldbuilding-types.js';
import type { WorldbuildingJSON } from './WorldbuildingFeature.js';

type Ctx = { id:string };

/** A meadow with a Well, a buildable lot around it and another far off, a Player, a gamemaster and a villager who thinks. */
async function meadow(save?:DirectorJSON, options:{ steps?:number; savedByGame?:boolean; vantage?:string } = {}) {
	const world = new SceneWorld({ me: { id: 'Player' }, goal: 'none', things: { Well: { away: 0, side: 'ahead' } } });
	const craft = new SceneWorldbuilding(world, {
		places: [{ id: 'Field', kind: 'lot', width: 20, depth: 20, isBuildable: true, at: [0, 0] }, { id: 'Keep', kind: 'lot', width: 4, depth: 4, at: [40, 0] }, { id: 'Gate', kind: 'landmark', at: [-10, 10] }, { id: 'Hall', kind: 'room', in: 'Keep', at: [40, -5] }],
		kinds: {
			Bench: { type: 'thing' },
			Door: { type: 'thing', params: { to: 'id?' } },
			Window: { type: 'thing' },
			Chest: { type: 'thing' },
			Villager: { type: 'character', mind: {}, identity: { role: 'Villager' }, varies: [PersonaPart.Role, PersonaPart.Traits, PersonaPart.Backstory, PersonaPart.Feeling, PersonaPart.Carrying], help: 'one of the village' },
			Tree: { type: 'thing', params: { age: { kind: 'number', min: 1, max: 300 }, size: { kind: 'string', names: ['small', 'large'] } } },
			Guard: { type: 'character', mind: {} },
		},
		dials: { wolf_hp: { min: 10, max: 80, value: 40 }, weather: { options: ['clear', 'storm'], value: 'clear' }, guards: { min: 0, max: 5, step: 1, value: 2 }, night_wolves: { value: false } },
	});
	const director = await new ArcDirector<Ctx, string>()
		.withMind({ arcFormat: 'text', rethinkingThreshold: 0 })
		.withIntervals({ watch: 0, think: 0 })
		.addFake({ chat: async () => ({ content: 'wait()', toolCalls: [] }) })
		.withVerbs((v) => v.addStock().addStockGamemaster())
		.withWorldbuilding(options.savedByGame ? Object.assign(craft, { isSavedByGame: () => true }) : craft, options)
		.withDefaultKit({ verbs: ['say', 'wait'] })
		.withWorld(world)
		.withContext((id) => ({ id }))
		.withKernels((ctx) => ({ me: dummyEntity(ctx.id, { tags: ['character'] }), others: [], items: [] }))
		.addCharacter('Player')
		.addCharacter('Mira', { mind: {}, kit: { verbs: ['say', 'wait', 'spawn'] } })
		.addGamemaster('Gamemaster', options.vantage ? { vantage: options.vantage } : {})
		.connect();
	if (save) {
		director.load(save);
	}
	/** `text` run as `who`'s own steps: the gamemaster's, unless said. */
	const run = (text:string, who = 'Gamemaster'):Promise<ArcResult> => {
		const runner = director.gamemaster(who) ?? director.character(who)!;
		return runner.enact(parseArcText(text, director.verbs));
	};
	const at = (id:string):number[] | undefined => world.getPose(id)?.point.map((v) => Math.round(v * 100) / 100 + 0);
	return { director, world, craft, run, at, journal: () => director.getWorldbuilding()!.journal };
}

const reason = (result:ArcResult):string => showNamingText(result.reason ?? '');
const dial = (craft:SceneWorldbuilding, name:string):unknown => craft.getDials()[name].get();

describe('WorldbuildingFeature', () => {
	it('numbers many from `as`, goes on from one already numbered, and never gives a number twice', async () => {
		const { run, journal } = await meadow();
		await run('spawn(Bench, as=Seat, count=2, from=Well)\nspawn(Chest, as=Chest4, count=2, from=Well)\nspawn(Chest, from=Well)\nspawn(Bench, as=Bench7, from=Well)\nspawn(Bench, from=Well)');
		assert.deepEqual(journal().map((s) => s.args.ids), [['Seat1', 'Seat2'], ['Chest4', 'Chest5'], ['Chest6'], ['Bench7'], ['Bench8']]);
	});

	it('names a thing put in a place after both, numbered per that name, and a character or one without a place after its kind', async () => {
		const { run, journal, craft } = await meadow();
		await run('dig(Bakery, width=5, depth=4, in=Field)');
		await run('spawn(Window, in=Bakery, against=north)\nspawn(Window, in=Bakery, against=south)\nspawn(Door, in=Bakery, against=east, to=Field)\nspawn(Window, in=Field, against=west)\nspawn(Window, from=Well)');
		await run('spawn(Window, in=Bakery, as=Pane, count=2, against=north)\nspawn(Window, in=Bakery, as=Pane5, against=north)\nspawn(Villager, in=Field)\nspawn(Window, in=Bakery, against=west)');
		assert.deepEqual(journal().slice(1).map((s) => s.args.ids), [['BakeryWindow1'], ['BakeryWindow2'], ['BakeryDoor1'], ['FieldWindow1'], ['Window1'], ['Pane1', 'Pane2'], ['Pane5'], ['Villager1'], ['BakeryWindow3']]);
		assert.deepEqual(craft.params.get('BakeryDoor1'), { to: 'Field' });
	});

	it('spawns a thing where the names say, named after its kind, and refuses what it cannot place', async () => {
		const { run, at, journal } = await meadow();
		assert.equal((await run('spawn(Bench, from=Well, toward=north, distance=3)')).status, 'ok');
		assert.deepEqual(at('Bench1'), [0, -3]);
		assert.equal((await run('spawn(Bench, as=Seat, from=Well, toward=[south, east], distance=2)')).status, 'ok');
		assert.deepEqual(at('Seat'), [1.41, 1.41]);
		assert.match(reason(await run('spawn(Unicorn, from=Well)')), /no kind Unicorn: Bench, Door, Window, Chest, Villager, Tree, Guard/);
		assert.match(reason(await run('spawn(Bench, from=Well, toward=east, distance=30)')), /outside every place you may build in/);
		assert.match(reason(await run('spawn(Bench, from=Nowhere)')), /there is no Nowhere/);
		assert.deepEqual(journal().map((s) => s.args.ids), [['Bench1'], ['Seat']]);
		assert.equal((await run('move(Seat, from=Well, toward=Bench1, distance=1)')).status, 'ok');
		assert.deepEqual(at('Seat'), [0, -1]);
		assert.match(reason(await run('move(Nowhere, from=Well)')), /there is no Nowhere/);
	});

	it('lets only a gamemaster change the world, so many changes a think', async () => {
		const { run } = await meadow(undefined, { steps: 2 });
		assert.match(reason(await run('spawn(Bench, from=Well)', 'Mira')), /only a gamemaster/);
		await run('spawn(Bench, from=Well)\nspawn(Bench, from=Well)');
		assert.match(reason(await run('spawn(Bench, from=Well)')), /no more changes this think \(2 made\)/);
	});

	it('refuses a gamemaster to place anything by itself, which it has no body for', async () => {
		const { run, journal } = await meadow();
		for (const text of ['spawn(Bench, from=me, toward=Well)', 'spawn(Bench, on=me)', 'spawn(Bench, in=me)', 'spawn(Bench, by=me)', 'spawn(Bench, under=me)', 'spawn(Bench, against=[me, north])', 'move(Bench1, from=me)']) {
			const refused = await run(text);
			assert.equal(refused.status, 'failed', text);
			assert.equal(reason(refused), 'you have no body to place it by: name a place or a thing', text);
		}
		assert.deepEqual(journal(), []);
	});

	it('places by its vantage what it is asked to put by "me", and on the ground where it stands anyway', async () => {
		const { run, at, journal } = await meadow(undefined, { vantage: 'Player' });
		assert.equal((await run('spawn(Bench, from=me, toward=north, distance=2)')).status, 'ok');
		assert.equal((await run('spawn(Chest, on=Ground, from=Well, toward=south, distance=3)')).status, 'ok');
		assert.deepEqual([at('Bench1'), at('Chest1')], [[0, -2], [0, 3]]);
		// The journal keeps the name, so a replay needs no vantage.
		assert.deepEqual([journal()[0].args.from, journal()[1].args.on], ['Player', undefined]);
	});

	it('tells a gamemaster with a vantage only the places its sight does not show, from there', async () => {
		const { director } = await meadow(undefined, { vantage: 'Player' });
		const section = director.getWorldbuilding()!.promptPart(director.gamemaster('Gamemaster')!.mind)?.section ?? '';
		assert.match(section, /^Farther: the Field \(here\); the Gate 14 paces southwest; the Keep 40 paces east; the Hall 40 paces east$/m);
	});

	it('takes back what a chain made when a later step of it fails, and keeps what a finished chain made', async () => {
		const { run, world, journal } = await meadow();
		await run('spawn(Bench, from=Well, toward=north) && spawn(Unicorn, from=Well)');
		assert.equal(world.find('Bench1'), undefined);
		assert.equal(journal().length, 0);
		await run('spawn(Chest, from=Well)\nspawn(Unicorn, from=Well)');
		assert.equal(world.find('Chest1'), 'Chest1');
		assert.equal(journal().length, 1);
	});

	it('spawns characters of a kind, with a block as their program, and takes them away again', async () => {
		const { director, run, world } = await meadow();
		assert.equal((await run('spawn(Villager, count=2, from=Well, toward=west, distance=2) {\n\twait(seconds=60)\n}')).status, 'ok');
		assert.deepEqual(['Villager1', 'Villager2'].map((id) => [!!director.character(id)?.mind, world.find(id)]), [[true, 'Villager1'], [true, 'Villager2']]);
		assert.equal(director.character('Villager1')!.programState()?.arc[0].verb, 'wait');
		assert.equal((await run('remove(Villager2)')).status, 'ok');
		assert.deepEqual([director.character('Villager2'), world.find('Villager2')], [undefined, undefined]);
		assert.match(reason(await run('remove(Player)')), /Player is not yours to take away/);
	});

	it('takes the params a kind declares, refuses the rest, and keeps them in the journal for a replay', async () => {
		const { run, craft, journal, director } = await meadow();
		assert.equal((await run('spawn(Tree, from=Well, toward=north, distance=3, age=120, size=large)')).status, 'ok');
		assert.deepEqual(craft.params.get('Tree1'), { age: 120, size: 'large' });
		assert.match(reason(await run('spawn(Tree, from=Well, age=500)')), /Tree: age is at least 1 and at most 300/);
		assert.match(reason(await run('spawn(Tree, from=Well, size=huge)')), /Tree: size is one of small, large; huge is not/);
		assert.match(reason(await run('spawn(Bench, from=Well, age=3)')), /Bench takes no age/);
		assert.deepEqual(craft.params.get('Bench1'), undefined);
		assert.deepEqual([journal()[0].args.age, journal()[0].args.size], [120, 'large']);
		const again = await meadow(director.toJSON());
		assert.deepEqual(again.craft.params.get('Tree1'), { age: 120, size: 'large' });
	});

	it('throws when a kind\'s param is named like one of spawn\'s own, or two kinds give it two kinds', async () => {
		const world = new SceneWorld({ me: { id: 'Player' }, goal: 'none', things: {} });
		const build = (kinds:SceneWorldbuildingSpec['kinds']) => new ArcDirector<Ctx, string>()
			.addFake()
			.withVerbs((v) => v.addStock().addStockGamemaster())
			.withWorldbuilding(new SceneWorldbuilding(world, { kinds }))
			.withWorld(world)
			.addGamemaster('Gamemaster')
			.connect();
		assert.throws(() => build({ Tree: { type: 'thing', params: { count: 'number' } } }), /Tree's param 'count' is an arg of spawn/);
		assert.throws(() => build({ Tree: { type: 'thing', params: { age: 'number' } }, Dog: { type: 'thing', params: { age: 'string' } } }), /Dog's param 'age' is a number in another kind/);
	});

	it('varies the parts of a new character its kind allows, and refuses the rest', async () => {
		const { director, run, world } = await meadow();
		const result = await run('spawn(Villager, from=Well, toward=west, distance=2, role=Baker, traits=["warm", "early"], backstory="Mira taught me to bake the morning bread.", carrying={"Bread":3})');
		assert.equal(result.status, 'ok');
		const villager = director.character('Villager1')!;
		assert.deepEqual([villager.persona.identity.role, villager.persona.identity.traits], ['Baker', ['warm', 'early']]);
		const backstory = villager.persona.memory.pinned().find((row) => row.tags[0] === 'backstory' && /morning bread/.test(row.text));
		// Mira is kept by ID, so a mind that knows her by another name reads that one.
		assert.ok(backstory?.segments().some((piece) => piece.id === 'Mira'), 'the backstory names Mira by her ID');
		assert.equal(world.holdings('Villager1').get('Bread'), 3);
		assert.match(reason(await run('spawn(Guard, from=Well, role=King)')), /Guard takes no role/);
		assert.match(reason(await run('spawn(Bench, from=Well, carrying={"Bread":1})')), /Bench takes no carrying/);
		assert.match(reason(await run('spawn(Villager, from=Well, feeling=happy)')), /this world has no feelings/);
		assert.equal(director.character('Guard1'), undefined);
	});

	it('keeps what a spawn made by a name: a list for many, counted from 0, and the one for a single', async () => {
		const { director, run } = await meadow();
		const given:string[] = [];
		director.onThink((event) => event.kind === 'command' && given.push(`${event.to.join('+')}: ${event.text}`));
		const made = await run('let guards = spawn(Guard, count=3, from=Well) ; command(who=guards, arc=say("All")) ; command(who=guards[1], arc=say("Second")) ; let bram = spawn(Guard, as=Bram, from=Well) ; command(who=bram, arc=say("Bram"))');
		assert.equal(made.status, 'ok', reason(made));
		assert.deepEqual(given, ['Guard1+Guard2+Guard3: say(All)', 'Guard2: say(Second)', 'Bram: say(Bram)']);
		assert.match(reason(await run('let guards = spawn(Guard, count=2, from=Well) ; command(who=guards[2], arc=say("No"))')), /there is no item 2: the list holds 2/);
		assert.match(reason(await run('let guards = spawn(Guard, count=2, from=Well) ; spawn(Bench, from=guards)')), /spawn takes one from, not a list/);
		// A step that gives nothing back holds only whether it worked.
		assert.match(reason(await run('let noted = remember(content="Bram") ; command(who=noted, arc=say("Up"))')), /true picks no unit/);
	});

	it('reads the names in the arc it hands on, and names a refused list as its reader knows it', async () => {
		const { director, run } = await meadow();
		const given:string[] = [];
		director.onThink((event) => event.kind === 'command' && given.push(`${event.to.join('+')}: ${event.text}`));
		const made = await run('let bram = spawn(Guard, as=Bram, from=Well) ; let guards = spawn(Guard, count=2, from=Well) ; command(who=guards[0], arc=say("Hi", to=bram) ; say("You", to=guards[1]))');
		assert.equal(made.status, 'ok', reason(made));
		assert.deepEqual(given, ['Guard1: say(text=Hi, to=Bram) ; say(text=You, to=Guard2)']);
		// A reader that knows the guards by other names is told those, never their IDs.
		const names = director.gamemaster('Gamemaster')!.mind!.persona.names;
		names.name('Guard3', 'Sergeant');
		names.name('Guard4', 'Corporal');
		const gone = await run('let guards = spawn(Guard, count=2, from=Well) ; remove(Guard3) ; remove(Guard4) ; command(who=guards, arc=say("Hi"))');
		assert.equal(gone.status, 'failed');
		assert.equal(showNamingText(gone.reason ?? ''), 'Guard3, Guard4 picks no unit');
		assert.equal(showNamingText(gone.reason ?? '', (id) => names.display(id)), 'sergeant, corporal picks no unit');
	});

	it('lines up a count in a row, a ring or ranks, paces apart and facing a side', async () => {
		const { run, at } = await meadow();
		await run('spawn(Bench, count=3, formation=line, paces=2, from=Well, toward=north, distance=5)');
		assert.deepEqual(['Bench1', 'Bench2', 'Bench3'].map(at), [[-2, -5], [0, -5], [2, -5]]);
		await run('spawn(Chest, count=4, formation=circle, paces=2, from=Well, toward=south, distance=5)');
		assert.deepEqual(['Chest1', 'Chest2', 'Chest3', 'Chest4'].map(at), [[2, 5], [0, 3], [-2, 5], [0, 7]]);
		await run('spawn(Tree, count=4, formation=block, ranks=2, paces=2, facing=north, from=Well, toward=south, distance=6)');
		assert.deepEqual(['Tree1', 'Tree2', 'Tree3', 'Tree4'].map(at), [[1, 5], [-1, 5], [1, 7], [-1, 7]]);
		await run('spawn(Villager, count=2, formation=line, paces=4, facing=Well, from=Well, toward=east, distance=8)');
		assert.deepEqual(['Villager1', 'Villager2'].map(at), [[8, -2], [8, 2]]);
		// A thing is faced from where the group lands, a list of sides lands it, and a compound side is faced as written.
		await run('spawn(Bench, count=2, formation=line, paces=2, facing=Well, from=Well, toward=[south, east], distance=4)');
		assert.deepEqual(['Bench4', 'Bench5'].map(at), [[3.54, 2.12], [2.12, 3.54]]);
		await run('spawn(Bench, count=2, formation=line, paces=2, facing=southwest, from=Well, toward=east, distance=6)');
		assert.deepEqual(['Bench6', 'Bench7'].map(at), [[5.29, -0.71], [6.71, 0.71]]);
		assert.match(reason(await run('spawn(Bench, count=2, formation=line, facing=Nowhere, from=Well)')), /there is no Nowhere|no side or thing Nowhere/);
	});

	it('puts a thing by one, under one, on one in a place, and a share of the way to one', async () => {
		const { run, at } = await meadow();
		await run('spawn(Bench, from=Well, toward=north, distance=4)');
		await run('spawn(Chest, by=Bench1)\nspawn(Chest, by=Bench1, toward=west)\nspawn(Chest, under=Bench1)\nspawn(Chest, in=Field, on=Bench1)');
		// Beside it a pace off both edges (each a box a pace wide), under and on it where it stands (a flat world has no up).
		assert.deepEqual(['Chest1', 'Chest2', 'Chest3', 'FieldChest1'].map(at), [[2, -4], [-2, -4], [0, -4], [0, -4]]);
		await run('spawn(Tree, from=Well, toward=Bench1, toward_amount=0.5)\nspawn(Tree, from=Well, toward=Bench1, toward_amount=1.5)\nspawn(Tree, from=Well, toward=[Bench1, east], toward_amount=0)');
		assert.deepEqual(['Tree1', 'Tree2', 'Tree3'].map(at), [[0, -2], [0, -6], [0, 0]]);
		assert.match(reason(await run('spawn(Tree, from=Well, toward=north, toward_amount=0.5)')), /toward_amount is a share of the way to a thing/);
		assert.match(reason(await run('spawn(Tree, toward=Bench1, toward_amount=0.5)')), /toward_amount is a share of the way to a thing/);
		assert.match(reason(await run('spawn(Tree, from=Well, toward=Bench1, toward_amount=0.5, distance=2)')), /toward_amount stands for distance/);
		assert.match(reason(await run('spawn(Tree, by=Nowhere)')), /there is no Nowhere/);
	});

	it('puts a thing against a thing, a side of where it is from or in, or a side of a thing', async () => {
		const { run, at } = await meadow();
		await run('spawn(Bench, from=Well, toward=north, distance=4)');
		await run('spawn(Chest, against=Bench1)\nspawn(Chest, from=Bench1, against=north)\nspawn(Chest, against=[Bench1, west])\nspawn(Chest, in=Field, against=south)');
		// Touching the Bench's edge, and the Field's south edge from inside (20 paces deep).
		assert.deepEqual(['Chest1', 'Chest2', 'Chest3', 'FieldChest1'].map(at), [[1, -4], [0, -5], [-1, -4], [0, 9.5]]);
		assert.match(reason(await run('spawn(Chest, against=north)')), /north is a side of what/);
		assert.match(reason(await run('spawn(Chest, against=[Bench1, Well])')), /against takes a thing, a side, or a thing and its side/);
		assert.match(reason(await run('spawn(Chest, against=[north, Bench1])')), /against takes a thing, a side, or a thing and its side/);
	});

	it('scatters a count apart over what it is in, a count with no formation too, and draws again where the game refuses', async () => {
		const { run, at, journal } = await meadow();
		await run('spawn(Chest, count=4, formation=scatter, in=Field)\nspawn(Bench, count=3, from=Well)');
		const points = [...journal()[0].args.ids as string[], ...journal()[1].args.ids as string[]].map((id) => at(id)!);
		assert.equal(new Set(points.map(String)).size, 7, 'no two stand on one spot');
		assert.ok(points.slice(0, 4).every(([x, z]) => Math.abs(x) <= 9.5 && Math.abs(z) <= 9.5), 'inside the Field');
		// Round a bench by the Field's north edge, about half of where they could fall is outside it: each lands inside.
		await run('spawn(Bench, as=Edge, from=Well, toward=north, distance=9)\nspawn(Chest, count=4, formation=scatter, paces=4, from=Edge)');
		assert.equal(journal().at(-1)!.poses!.length, 4);
		assert.ok(journal().at(-1)!.poses!.every(({ point: [, z] }) => z >= -10));
	});

	it('puts a thing where the game settles it, and a replay where it stood, though what it was put by is gone', async () => {
		const { director, run, at, craft } = await meadow();
		craft.settle = (spot) => (spot.asked.on !== undefined ? { point: [spot.point[0] + 0.25, spot.point[1]] } : undefined);
		await run('spawn(Bench, from=Well, toward=north, distance=4)\nspawn(Chest, on=Bench1)\nspawn(Chest, against=[Bench1, south])\nremove(Bench1)');
		assert.deepEqual([at('Chest1'), at('Chest2')], [[0.25, -4], [0, -3]]);
		const again = await meadow(director.toJSON());
		assert.deepEqual([again.at('Bench1'), again.at('Chest1'), again.at('Chest2')], [undefined, [0.25, -4], [0, -3]]);
	});

	it('tells sight what it put on, in or under a thing while it still lies within it, and not once moved off', async () => {
		const { director, run, world } = await meadow();
		await run('spawn(Chest, from=Well, toward=north, distance=4)\nspawn(Bench, on=Chest1)\nspawn(Tree, under=Chest1)\nspawn(Window, in=Field)');
		const feature = director.getWorldbuilding()!;
		const seen = () => feature.seen({ id: 'Player' }, 'Player', ['Chest1', 'Bench1', 'Tree1', 'FieldWindow1'].map((id) => ({ id, point: world.getPose(id)!.point, tags: [] })))
			.map((o) => [o.id, o.attachedTo, o.attachMode].filter(Boolean).join(' '));
		// In a place is no thing to be in.
		assert.deepEqual(seen(), ['Chest1', 'Bench1 Chest1 on', 'Tree1 Chest1 under', 'FieldWindow1']);
		await run('move(Bench1, from=Well, toward=east, distance=5)');
		assert.deepEqual(seen().slice(1, 2), ['Bench1']);
		await run('move(Bench1, in=Chest1)');
		assert.deepEqual(seen().slice(1, 2), ['Bench1 Chest1 in']);
	});

	it('turns what it puts down to face sides, things, a turn from them, or its back to a thing', async () => {
		const { run, craft } = await meadow();
		const way = (id:string) => craft.facings.get(id)?.map((v) => Math.round(v * 100) / 100 + 0);
		// Each spawns at [0, -4], north of the Well.
		const faced = async (facing:string):Promise<number[] | undefined> => {
			const result = await run(`spawn(Chest, from=Well, toward=north, distance=4, ${facing})`);
			assert.equal(result.status, 'ok', reason(result));
			return way(String(result.value));
		};
		assert.deepEqual(await faced('facing=Well'), [0, 1]);
		assert.deepEqual(await faced('facing=east'), [1, 0]);
		assert.deepEqual(await faced('facing=[north, east]'), [0.71, -0.71]);
		assert.deepEqual(await faced('facing=[north, bit_left]'), [-0.71, -0.71]);
		assert.deepEqual(await faced('facing=[north, bit_right]'), [0.71, -0.71]);
		assert.deepEqual(await faced('facing=[north, left]'), [-1, 0]);
		assert.deepEqual(await faced('facing=[north, right]'), [1, 0]);
		assert.deepEqual(await faced('facing=[Well, away]'), [0, -1]);
		assert.deepEqual(await faced('back_to=Well'), [0, -1]);
		assert.equal(await faced('as=Plain'), undefined);
		// A thing moved or copied is turned the same.
		await run('move(Chest1, from=Well, toward=north, distance=2, facing=west)\ncopy(Chest1, as=Twin, from=Well, toward=north, distance=2, back_to=Well)');
		assert.deepEqual([way('Chest1'), way('Twin')], [[-1, 0], [0, -1]]);
	});

	it('refuses a facing that names no side or thing, has two turn words or one not last, or turns from nothing', async () => {
		const { run } = await meadow();
		const said = async (facing:string):Promise<string> => reason(await run(`spawn(Chest, from=Well, ${facing})`));
		assert.match(await said('facing=sideways'), /no side or thing sideways to face/);
		assert.match(await said('facing=[north, left, right]'), /facing takes one turn word at most, not left and right/);
		assert.match(await said('facing=[left, north]'), /the turn word left goes last in facing/);
		assert.match(await said('facing=away'), /away from what\? use back_to=thing/);
		assert.match(await said('facing=left'), /left from what\? name a side or thing first/);
		assert.match(await said('facing=inward'), /inward needs a formation/);
		assert.match(await said('facing=[Well, outward]'), /outward needs a formation/);
		assert.match(await said('facing=north, back_to=Well'), /say facing or back_to, not both/);
		assert.match(await said('back_to=Nowhere'), /no side or thing Nowhere to face/);
	});

	it('turns a formation inward to its middle or outward from it, each from where it stands', async () => {
		const { run, craft, at } = await meadow();
		const way = (id:string) => craft.facings.get(id)?.map((v) => Math.round(v * 100) / 100 + 0);
		await run('spawn(Chest, count=4, formation=circle, paces=2, from=Well, toward=south, distance=5, facing=inward)\nspawn(Bench, count=4, formation=circle, paces=2, from=Well, toward=south, distance=5, facing=outward)');
		assert.deepEqual(['Chest1', 'Chest2', 'Chest3', 'Chest4'].map(at), [[2, 5], [0, 3], [-2, 5], [0, 7]]);
		assert.deepEqual(['Chest1', 'Chest2', 'Chest3', 'Chest4'].map(way), [[-1, 0], [0, 1], [1, 0], [0, -1]]);
		assert.deepEqual(['Bench1', 'Bench2', 'Bench3', 'Bench4'].map(way), [[1, 0], [0, -1], [-1, 0], [0, 1]]);
		// A row facing a quarter left of east (north) stands across it, east and west.
		await run('spawn(Tree, count=2, formation=line, paces=2, facing=[east, left], from=Well, toward=south, distance=5)');
		assert.deepEqual(['Tree1', 'Tree2'].map(at), [[1, 5], [-1, 5]]);
		assert.deepEqual(['Tree1', 'Tree2'].map(way), [[0, -1], [0, -1]]);
	});

	it('shows the gamemaster what each kind takes, and each dial now and what it takes', async () => {
		const { director } = await meadow();
		const section = director.getWorldbuilding()!.promptPart(director.gamemaster('Gamemaster')!.mind)?.section;
		assert.equal(section, [
			'Places and things: the Field (a lot); the Keep (a lot, 40 paces east of the Field); the Gate (a landmark, 14 paces southwest of the Field); the Hall (a room, 5 paces north of the Keep)',
			'spawn puts it exactly where its args say, at once: no one needs to carry or place it there.',
			'Kinds you can spawn (what each takes):',
			'- Bench',
			'- Door: to',
			'- Window',
			'- Chest',
			'- Villager (a character): one of the village; takes role, traits, backstory, feeling, carrying',
			'- Tree: age 1 to 300, size small|large',
			'- Guard (a character)',
			'Nothing else can be made: asked for something not listed, say so and what you can make instead.',
			'Dials you can tune (now, and what each takes):',
			'- wolf_hp: 40, takes 10 to 80',
			'- weather: clear, takes clear or storm',
			'- guards: 2, takes whole 0 to 5',
			'- night_wolves: false, takes true or false',
		].join('\n'));
		assert.equal(director.getWorldbuilding()!.promptPart(director.character('Mira')!.mind!), undefined);
	});

	it('tunes a dial within its range or to one of its options, and says what it takes', async () => {
		const { run, craft } = await meadow();
		assert.equal((await run('tune(wolf_hp, to=60)')).status, 'ok');
		assert.match(reason(await run('tune(wolf_hp, to=200)')), /wolf_hp takes 10 to 80/);
		assert.match(reason(await run('tune(weather, to=fog)')), /weather takes clear or storm/);
		await run('tune(weather, to=storm)');
		assert.deepEqual([dial(craft, 'wolf_hp'), dial(craft, 'weather')], [60, 'storm']);
	});

	it('snaps a stepped dial, refuses an empty value, and switches one on and off', async () => {
		const { run, craft } = await meadow();
		await run('tune(guards, to=2.6)');
		assert.equal(dial(craft, 'guards'), 3);
		assert.match(reason(await run('tune(guards, to="")')), /guards takes whole 0 to 5/);
		assert.equal(dial(craft, 'guards'), 3);
		await run('tune(night_wolves, to=true)');
		assert.equal(dial(craft, 'night_wolves'), true);
		await run('tune(night_wolves, to=off)');
		assert.equal(dial(craft, 'night_wolves'), false);
		assert.match(reason(await run('tune(night_wolves, to=maybe)')), /night_wolves takes true or false/);
	});

	it('reads a dial of the game\'s own type with its parse, and refuses what it cannot read with what it takes', async () => {
		const { run, craft } = await meadow();
		let minutes = 360;
		const clock:Dial<number> = {
			get: () => minutes,
			set: (to) => (minutes = to, { ok: true }),
			parse: (text) => (/^(\d\d?):(\d\d)$/.test(text) ? Number(text.split(':')[0]) * 60 + Number(text.split(':')[1]) : undefined),
			takes: 'a time like 18:30',
		};
		(craft.getDials() as Record<string, Dial<unknown>>).dusk = clock;
		assert.equal((await run('tune(dusk, to="18:30")')).status, 'ok');
		assert.equal(minutes, 1110);
		assert.match(reason(await run('tune(dusk, to=evening)')), /dusk takes a time like 18:30/);
	});

	it('hands the host a carried thing by its name, never its holder', async () => {
		const { craft, run, world } = await meadow();
		world.add('Player', 'Lamp', 1);
		assert.equal(world.find('Lamp'), 'Player');
		const removed:string[] = [];
		craft.remove = (thing) => (removed.push(thing), { ok: true });
		assert.equal((await run('remove(Lamp)')).status, 'ok');
		assert.deepEqual(removed, ['Lamp']);
	});

	it('digs an area by its near edge: the distance runs from what it is put from to where it begins', async () => {
		const { run, at } = await meadow();
		assert.equal((await run('dig(Yard, width=6, depth=4, from=Well, toward=north, distance=2)')).status, 'ok');
		// 2 paces north of the Well it begins, 4 deep: its middle 4 paces north.
		assert.deepEqual(at('Yard'), [0, -4]);
	});

	it('digs rooms and spawns doors in them, and the game rebuilds once after the changes', async () => {
		const { director, run, craft, world } = await meadow();
		await run('dig(Bakery, width=5, depth=4, in=Field)\nspawn(Door, in=Bakery, against=north)');
		assert.deepEqual([world.find('Bakery'), world.find('BakeryDoor1')], ['Bakery', 'BakeryDoor1']);
		assert.ok(craft.getPlaces().some((p) => p.id === 'Bakery' && p.width === 5));
		director.tick(0.1);
		director.tick(0.1);
		assert.equal(craft.commits, 1);
	});

	it('saves the journal folded and replays it into a fresh world, its characters with it', async () => {
		const { director, run } = await meadow();
		await run('spawn(Bench, from=Well, toward=north, distance=2)\nspawn(Chest, from=Well)\nremove(Chest1)\ntune(wolf_hp, to=20)\ntune(wolf_hp, to=30)\nspawn(Villager, from=Well)');
		const save = director.toJSON();
		assert.deepEqual((save.features!.worldbuilding as unknown as WorldbuildingJSON).steps.map((s) => s.verb), ['spawn', 'tune', 'spawn']);
		const again = await meadow(save);
		assert.deepEqual([again.at('Bench1'), again.world.find('Chest1'), dial(again.craft, 'wolf_hp')], [[0, -2], undefined, 30]);
		assert.ok(again.director.character('Villager1')?.mind, 'the spawned villager is back with its mind');
		assert.equal(again.world.find('Villager1'), 'Villager1');
		// Chest1 was taken away before the save: a new chest is Chest2, so no memory of the old one passes to it.
		await again.run('spawn(Chest, from=Well)');
		assert.equal(again.world.find('Chest2'), 'Chest2');
		assert.equal(again.world.find('Chest1'), undefined);
	});

	it('adds the character of a kind the game saves itself, leaving its body to the game', async () => {
		const { director, run } = await meadow();
		await run('spawn(Villager, from=Well)');
		const save = director.toJSON();
		const again = await meadow(save, { savedByGame: true });
		assert.ok(again.director.character('Villager1')?.mind, 'its character is back with its mind');
		assert.equal(again.world.find('Villager1'), undefined, 'its body is the game\'s to bring back');
	});

	it('gives a verb only for each callback the host has', async () => {
		const world = new SceneWorld({ me: { id: 'Player' }, goal: 'none', things: { Well: { away: 0, side: 'ahead' } } });
		const director = await new ArcDirector<Ctx, string>()
			.addFake()
			.withVerbs((v) => v.addStock().addStockGamemaster())
			.withWorldbuilding({ getDials: () => ({}), getKinds: () => ({}), spawn: () => ({ ok: true }) })
			.withWorld(world)
			.withContext((id) => ({ id }))
			.addGamemaster('Gamemaster')
			.connect();
		assert.deepEqual(['spawn', 'tune', 'move', 'dig'].map((verb) => director.verbs.has(verb)), [true, true, false, false]);
	});
});

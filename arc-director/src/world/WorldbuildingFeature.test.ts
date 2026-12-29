import { sleep } from '../turn.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Channel } from '../arc/Channel.js';
import { parseArcText } from '../arc/arc-parse.js';
import type { Arc, ArcResult, StepArg } from '../arc/arc-types.js';
import { showNamingText } from '../character/text-with-ids.js';
import { ArcDirector } from '../director/ArcDirector.js';
import { Feature } from '../director/Feature.js';
import '../director/shortcuts.js';
import { dummyEntity } from '../expr/natives.js';
import type { ChatRequest, ChatResponse } from '../inference/provider.js';
import { mapArc } from '../mind/ids.js';
import { SceneWorldbuilding, type SceneWorldbuildingSpec } from '../scenario/scene-worldbuilding.js';
import { SceneWorld } from '../scenario/scene-world.js';
import type { DirectorJSON } from '../director/ArcDirector.js';
import type { SeenObject } from '../perception/perception-types.js';
import { range } from '../utils/collections.js';
import { add, sub } from './vec.js';
import type { Vec } from './world-types.js';
import { PersonaPart, ThingLayer, Travel, type BuildStep, type CharacterKind, type CharacterTemplate, type CountFormation, type FormationAsk, type WayFormation, type Settled, type ThingKind } from './worldbuilding-types.js';
import type { ArcRunner } from '../character/arc-runner.js';
import type { Dial } from './DialsFeature.js';
import type { WorldbuildingJSON } from './WorldbuildingFeature.js';
import { round } from '../utils/numbers.js';
import { ArcFormat } from '../mind/mind-types.js';

/** `world`, finding each of `ids` too: one of the director's that stands nowhere in it has a body all the same. */
function alsoFinding(world:SceneWorld, ...ids:string[]):SceneWorld {
	const find = world.find.bind(world);
	world.find = (id) => find(id) ?? (ids.includes(id) ? id : undefined);
	return world;
}

/** A meadow with a Well, a buildable lot around it and another far off, a Player, a gamemaster and a villager who thinks; no walking where `blocks` says. */
async function meadow(save?:DirectorJSON, options:{ kinds?:{ [name:string]:ThingKind | CharacterKind }; steps?:number; savedByGame?:boolean; vantage?:string; ground?:boolean; templates?:{ [name:string]:CharacterTemplate<string> }; chat?:(req:ChatRequest)=>Promise<ChatResponse>; blocks?:(point:Vec)=>string | undefined; formations?:{ [name:string]:CountFormation | WayFormation } } = {}) {
	const world = alsoFinding(new SceneWorld({ me: { id: 'Player' }, goal: 'none', things: { Well: { away: 0, side: 'ahead' } } }, { blocks: options.blocks && ((scene, point) => options.blocks!(point)) }), 'Mira', 'Gamemaster');
	const craft = new SceneWorldbuilding(world, {
		places: [{ id: 'Field', kind: 'lot', width: 20, depth: 20, isBuildable: true, at: [0, 0] }, { id: 'Keep', kind: 'lot', width: 4, depth: 4, at: [40, 0] }, { id: 'Gate', kind: 'landmark', at: [-10, 10] }, { id: 'Hall', kind: 'room', in: 'Keep', at: [40, -5] }],
		kinds: {
			Bench: { type: 'thing' },
			Door: { type: 'thing', params: { to: 'id?' } },
			Window: { type: 'thing' },
			Hedge: { type: 'thing', line: { stops: [Travel.All] } },
			Chest: { type: 'thing' },
			Villager: { type: 'character', mind: {}, identity: { role: 'Villager' }, varies: [PersonaPart.Role, PersonaPart.Traits, PersonaPart.Backstory, PersonaPart.Feeling, PersonaPart.Carrying], help: 'one of the village' },
			Tree: { type: 'thing', params: { age: { kind: 'number', min: 1, max: 300 }, size: { kind: 'string', names: ['small', 'large'] } }, meanings: { size: 'how tall it grows' }, examples: ['spawn(Tree, from=Well, size=small)'] },
			Guard: { type: 'character', mind: {} },
			...options.kinds,
		},
		dials: { wolf_hp: { min: 10, max: 80, value: 40 }, weather: { options: ['clear', 'storm'], value: 'clear' }, guards: { min: 0, max: 5, step: 1, value: 2 }, night_wolves: { value: false } },
	});
	if (options.ground) {
		Object.assign(craft, { getGround: () => 'meadow' });
	}
	if (options.templates) {
		Object.assign(craft, { getTemplates: () => options.templates });
	}
	if (options.formations) {
		Object.assign(craft, { getFormations: () => options.formations });
	}
	const director = await new ArcDirector<string>()
		.withMind({ arcFormat: ArcFormat.Unconstrained, rethinkingThreshold: 0 })
		.withIntervals({ watch: 0, think: 0 })
		.addFake({ chat: options.chat ?? (async () => ({ content: 'wait()', toolCalls: [] })) })
		.withVerbs((v) => v.addStock().addStockGamemaster())
		.withWorldbuilding(options.savedByGame ? Object.assign(craft, { isSavedByGame: () => true }) : craft, options)
		.withDials((d) => craft.addDials(d))
		.withDefaultKit({ verbs: ['say', 'wait'] })
		.withWorld(world)
		// Its replies stream as they are written: no guard holds them.
		.addGuard({ id: 'Guard', on: [] })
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
	const at = (id:string):number[] | undefined => world.getPose(id)?.point.map((v) => round(v, 2) + 0);
	return { director, world, craft, run, at, journal: () => director.getWorldbuilding()!.journal };
}

const reason = (result:ArcResult):string => showNamingText(result.reason ?? '');
const dial = (director:ArcDirector<string>, name:string):unknown => director.dials.get(name)!.get('Gamemaster');

/** `text` streamed to `director`'s gamemaster as a reply is written, a step more each time from the `first`th, as `written` has it, then finished. */
async function streamTo(director:ArcDirector<string>, text:string, first = 1, written = (steps:Arc, n:number):Arc => steps.slice(0, n)):Promise<void> {
	const steps = parseArcText(text, director.verbs);
	const stream = director.gamemaster('Gamemaster')!.stream();
	for (let n = first; n <= steps.length; n++) {
		stream.update(written(steps, n));
		await new Promise((resolve) => setImmediate(resolve));
	}
	await stream.finish(steps);
	await new Promise((resolve) => setImmediate(resolve));
}

describe('WorldbuildingFeature', () => {
	it('tells the features what a builder built once its building is at rest, and the game rebuilt for it', async () => {
		const { director, run } = await meadow();
		const ended:string[][] = [];
		director.addFeature(new class extends Feature<string> {
			public override buildEnded(builder:ArcRunner<string>, steps:readonly BuildStep[]):void {
				ended.push([builder.id, ...steps.map((step) => step.verb)]);
			}
		}());
		await run('spawn(Bench, from=Well, toward=north, distance=3) && spawn(Chest, from=Well, toward=south, distance=3)');
		director.tick(0.1);
		director.tick(0.1);
		assert.deepEqual(ended, [['Gamemaster', 'spawn', 'spawn']], 'once, with its steps that stand');
	});

	it('keeps the map\'s history from what the game says changed, and resets it to a commit, journal and all', async () => {
		const { director, craft, run, journal } = await meadow();
		const changes = [{ Bench1: { before: null, after: 'by the Well' } }, { Chest1: { before: null, after: 'by the Well' } }];
		const applied:unknown[] = [];
		Object.assign(craft, { commit: () => changes.shift(), apply: (values:unknown) => {
			applied.push(values);
			return { ok: true };
		} });
		const building = director.getWorldbuilding()!;
		await run('spawn(Bench, from=Well, distance=3)');
		director.tick(0.1);
		await run('spawn(Chest, from=Well, distance=3)');
		director.tick(0.1);
		assert.deepEqual(building.getHistory(), ['1: made Bench1', '2: made Chest1']);
		assert.deepEqual(building.resetTo(1), { ok: true });
		assert.deepEqual(applied, [{ Chest1: null }]);
		assert.deepEqual(journal().map((step) => step.verb), ['spawn']);
		assert.deepEqual(building.getHistory(), ['1: made Bench1']);
	});

	it('resets a loaded map to a commit by the steps made by then, though the save folded the journal', async () => {
		const meadowDiffed = async (save?:DirectorJSON) => {
			const built = await meadow(save);
			const present = ():Set<string> => new Set(['Bench1', 'Tree1'].filter((id) => built.world.getPose(id)));
			let last = present();
			Object.assign(built.craft, {
				commit: () => {
					const now = present();
					const changed = [...new Set([...now, ...last])].filter((id) => now.has(id) !== last.has(id));
					const out = Object.fromEntries(changed.map((id) => [id, { before: last.has(id) ? 'here' : null, after: now.has(id) ? 'here' : null }]));
					last = now;
					return out;
				},
				apply: () => ({ ok: true }),
			});
			return built;
		};
		const first = await meadowDiffed();
		for (const text of ['spawn(Bench, from=Well, distance=3)', 'remove(Bench1)', 'spawn(Tree, from=Well, distance=4)']) {
			assert.equal((await first.run(text)).status, 'ok');
			first.director.tick(0.1);
		}
		const again = await meadowDiffed(JSON.parse(JSON.stringify(first.director.toJSON())) as DirectorJSON);
		again.director.tick(0.1);
		assert.deepEqual(again.director.getWorldbuilding()!.resetTo(1), { ok: true });
		assert.deepEqual(again.journal().map((step) => step.args.ids), []);
	});

	it('takes back nothing a reset cut, so an undo after it keeps what stands', async () => {
		const { director, craft, run, journal } = await meadow();
		const changes = [{ Bench1: { before: null, after: 'by the Well' } }, { Chest1: { before: null, after: 'by the Well' } }];
		Object.assign(craft, { commit: () => changes.shift(), apply: () => ({ ok: true }) });
		const building = director.getWorldbuilding()!;
		await run('spawn(Bench, from=Well, distance=3)');
		director.tick(0.1);
		building.markUndo();
		await run('spawn(Chest, from=Well, distance=3)');
		director.tick(0.1);
		assert.deepEqual(building.resetTo(1), { ok: true });
		assert.equal(building.canUndo, false);
		building.undo();
		assert.deepEqual(journal().map((step) => step.args.ids), [['Bench1']]);
	});

	it('keeps a loaded history when it is configured again', async () => {
		const first = await meadow();
		Object.assign(first.craft, { commit: () => ({ Bench1: { before: null, after: 'by the Well' } }), apply: () => ({ ok: true }) });
		await first.run('spawn(Bench, from=Well, distance=3)');
		first.director.tick(0.1);
		const again = await meadow(first.director.toJSON());
		Object.assign(again.craft, { apply: () => ({ ok: true }) });
		again.director.withWorldbuilding(again.craft, {});
		assert.deepEqual(again.director.getWorldbuilding()!.getHistory(), ['1: made Bench1']);
	});

	it('lets a reply aim at what its own steps make, and still refuses at once what nothing makes', async () => {
		const replies = [
			'spawn(Guard, as=Pell, by=Well) ; spawn(Guard, as=Scout, count=2, by=Well) ; spawn(Bench, in=Field) ; dig(Pit, width=2, depth=2, in=Field) ; tag(Pell, Guild) ; command(Pell) { wait(5s) } ; command(units.filter("Guild")) { wait(6s) } ; command(Scout2) { wait(5s) } ; law(watch=count([Pell, FieldBench1, Scout1, Pit]) > 9, name=x) { say("Hi") }',
			'spawn(Guard, as=Odo, by=Well) ; command(Nobody) { wait(5s) }',
		];
		const asked:string[] = [];
		const { director } = await meadow(undefined, { chat: async (req) => {
			asked.push(JSON.stringify(req.messages.at(-1)));
			return { content: replies.shift() ?? 'wait()', toolCalls: [] };
		} });
		const { mind } = director.gamemaster('Gamemaster')!;
		mind.settings.repairRetries = 1;
		mind.settings.repairPerStep = true;
		void mind.tick(1);
		await sleep(30);
		assert.equal(asked.length, 1, asked[1]);
		assert.deepEqual(['Pell', 'Scout2'].map((id) => director.character(id)!.busy), [true, true]);
		assert.deepEqual(director.gamemaster('Gamemaster')!.laws.map((law) => law.name), ['x']);
		void mind.tick(2);
		await sleep(30);
		assert.match(asked.at(-1)!, /Nobody/, 'sent back');
	});

	it('numbers many from `as`, goes on from one already numbered, and never gives a number twice', async () => {
		const { run, journal } = await meadow();
		await run('spawn(Bench, as=Seat, count=2, from=Well)\nspawn(Chest, as=Chest4, count=2, from=Well)\nspawn(Chest, from=Well)\nspawn(Bench, as=Bench7, from=Well)\nspawn(Bench, from=Well)');
		assert.deepEqual(journal().map((s) => s.args.ids), [['Seat1', 'Seat2'], ['Chest4', 'Chest5'], ['Chest6'], ['Bench7'], ['Bench8']]);
	});

	it('gives what is spawned, copied or dug by a name already taken the next number of it, and says so', async () => {
		const { director, run, world, journal } = await meadow();
		const said = async (text:string):Promise<string> => reason(await run(text));
		assert.equal(await said('spawn(Bench, as=Seat, from=Well)'), 'made Seat');
		assert.equal(await said('spawn(Bench, as=Seat, from=Well, toward=north)'), 'made Seat2');
		assert.equal(await said('spawn(Bench, as=Seat2, from=Well, toward=south)'), 'made Seat3');
		assert.equal(await said('spawn(Villager, as=Mira, from=Well)'), 'made Mira2', 'a character has it');
		assert.equal(await said('spawn(Bench, as=Gate, from=Well, toward=east)'), 'made Gate2', 'a place has it');
		await run('copy(Seat, as=Seat2, from=Well, toward=west)');
		await run('dig(Field, width=3, depth=3, from=Well, toward=north, distance=4)');
		assert.deepEqual(journal().slice(-2).map((step) => step.args.as ?? step.args.name), ['Seat4', 'Field2']);
		assert.ok(['Seat', 'Seat2', 'Seat3', 'Seat4', 'Field2'].every((id) => world.find(id) !== undefined));
		await run('remove(Seat)');
		assert.equal(await said('spawn(Bench, as=Seat, from=Well)'), 'made Seat', 'free again');
		const again = await meadow(JSON.parse(JSON.stringify(director.toJSON())) as DirectorJSON);
		assert.ok(['Seat', 'Seat2', 'Seat3', 'Seat4', 'Field2', 'Gate2', 'Mira2'].every((id) => again.world.find(id) !== undefined), 'a load keeps them');
		assert.equal(again.world.find('Seat5'), undefined);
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
		assert.match(reason(await run('spawn(Unicorn, from=Well)')), /no kind Unicorn: Bench, Door, Window, Hedge, Chest, Villager, Tree, Guard/);
		assert.match(reason(await run('spawn(Bench, from=Well, toward=east, distance=30)')), /outside every place you may build in/);
		assert.match(reason(await run('spawn(Bench, from=Nowhere)')), /there is no Nowhere/);
		assert.deepEqual(journal().map((s) => s.args.ids), [['Bench1'], ['Seat']]);
		assert.equal((await run('move(Seat, from=Well, toward=Bench1, distance=1)')).status, 'ok');
		assert.deepEqual(at('Seat'), [0, -1]);
		assert.match(reason(await run('move(Nowhere, from=Well)')), /there is no Nowhere/);
	});

	it('lets only a gamemaster change the world, or a step run by grant (an item\'s effect), so many changes a thought', async () => {
		const { director, run } = await meadow(undefined, { steps: 2 });
		assert.match(reason(await run('spawn(Bench, from=Well)', 'Mira')), /only a gamemaster/);
		const mira = director.character('Mira')!;
		assert.equal((await mira.perform(parseArcText('spawn(Chest, from=Well)', director.verbs)[0], mira.body, true)).status, 'ok');
		await run('spawn(Bench, from=Well)\nspawn(Bench, from=Well)');
		assert.match(reason(await run('spawn(Bench, from=Well)')), /no more changes for now \(2 made\)/);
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
		assert.equal((await run('spawn(Bench, by=you)')).status, 'ok', 'you, as its map names the spot');
		assert.deepEqual([at('Bench1'), at('Chest1')], [[0, -2], [0, 3]]);
		// The journal keeps the name, so a replay needs no vantage.
		assert.deepEqual([journal()[0].args.from, journal()[1].args.on, journal()[2].args.by], ['Player', undefined, ['Player']]);
	});

	it('reads "me" as its vantage in every placement word', async () => {
		const { run, journal } = await meadow(undefined, { vantage: 'Player' });
		for (const words of ['facing=[me]', 'facing=[me, left]', 'back_to=me', 'toward=[me]']) {
			const by = (who:string):string => `spawn(Bench, from=Gate, distance=4, ${words.replace('me', who)})`;
			const made = await run(by('me'));
			assert.equal(made.status, 'ok', `${words}: ${reason(made)}`);
			await run(by('Player'));
			assert.deepEqual(journal().at(-2)!.poses, journal().at(-1)!.poses, words);
		}
		const bare = await meadow();
		assert.match(reason(await bare.run('spawn(Bench, from=Gate, facing=[me])')), /no body to place it by/);
	});

	it('tells a gamemaster with a vantage only the places its sight does not show, from there', async () => {
		const { director } = await meadow(undefined, { vantage: 'Player' });
		const section = director.getWorldbuilding()!.promptPart(director.gamemaster('Gamemaster')!.mind)?.section ?? '';
		assert.match(section, /^Farther: Field \(here\); Gate 14 paces southwest; Keep 40 paces east; Hall 40 paces east$/m);
	});

	it('tells the nearest farther place of each name first, then the nearest others, by distance and in its names', async () => {
		const { director, craft } = await meadow(undefined, { vantage: 'Player' });
		const { mind } = director.gamemaster('Gamemaster')!;
		const farther = ():string => /^Farther: .*$/m.exec(director.getWorldbuilding()!.promptPart(mind)?.section ?? '')![0];
		mind.persona.names.name('Gate', 'OldGate');
		const trees = [1, 2, 3, 4].map((n) => `Tree${n}`);
		trees.forEach((id, i) => craft.dig({ id, width: 1, depth: 1, at: { point: [0, 26 - i], asked: {} } }));
		const told = farther();
		assert.equal(told, 'Farther: Field (here); OldGate 14 paces southwest; Tree4 23 paces south; Tree3 24 paces south; Tree2 25 paces south; Tree1 26 paces south; Keep 40 paces east; Hall 40 paces east');
		craft.dig({ id: 'Tree5', width: 1, depth: 1, at: { point: [0, 30], asked: {} } });
		assert.equal(farther(), told, 'a fifth tree takes no place of another name');
	});

	it('puts by what else is named what is also said to be on a place it lies in, and moves from where it stands what only goes toward', async () => {
		const { run, at } = await meadow(undefined, { vantage: 'Player' });
		await run('spawn(Bench, from=Well, toward=north, distance=3, on=Field)');
		assert.deepEqual(at('Bench1'), [0, -3]);
		await run('spawn(Chest, on=Bench1, from=Well, toward=south)');
		assert.deepEqual(at('Chest1'), [0, -3], 'on a thing it is on it');
		await run('move(Bench1, toward=south, distance=5)');
		assert.deepEqual(at('Bench1'), [0, 2]);
		assert.equal(reason(await run('move(Bench1, toward=Well, distance=1)')), 'Well is a thing: by=Well puts it beside it, and from=Bench1, toward=Well moves it that way');
		await run('move(Bench1, from=Bench1, toward=Well, toward_amount=0.5)');
		assert.deepEqual(at('Bench1'), [0, 1]);
		assert.match(reason(await run('move(Bench1, distance=0)')), /say where/);
		assert.equal((await run('move(Bench1, facing=north)')).status, 'ok', 'turned where it stands');
		assert.deepEqual(at('Bench1'), [0, 1]);
	});

	it('leaves out what a reply held to a schema fills in that says nothing: steps and a template of a thing, a facing beside back_to, a share of no way', async () => {
		const { run, director, at, craft, journal } = await meadow(undefined, { vantage: 'Player', templates: { Hero: { help: 'steps up' } } });
		const gamemaster = director.gamemaster('Gamemaster')!;
		const spawn = (args:{ [arg:string]:StepArg }):Promise<ArcResult> => gamemaster.enact([{ verb: 'spawn', args: { kind: 'Bench', ...args } }]);
		assert.equal(reason(await spawn({ as: 'Seat', from: 'Well', toward: ['north'], distance: 3, like: 'Hero', arc: [{ verb: 'say', args: { text: 'Done' } }] })), 'made Seat (Bench takes no like or arc: left out)');
		assert.equal(journal().at(-1)!.args.arc, undefined);
		for (const [i, facing] of [[], ['north', 'east', 'south', 'west'], ['outward'], ['Well', 'bit_right'], ['west', 'south']].entries()) {
			assert.equal((await spawn({ as: `Back${i}`, from: 'Well', toward: ['east'], distance: 2 + i, facing, back_to: 'Well' })).status, 'ok', facing.join());
			assert.deepEqual(craft.facings.get(`Back${i}`)?.map((v) => Math.round(v) + 0), [1, 0], 'its back to the Well');
		}
		assert.equal((await spawn({ as: 'Near', from: 'Well', toward_amount: 0.5 })).status, 'ok');
		assert.equal((await spawn({ as: 'South', from: 'Well', toward: ['south'], distance: 4, toward_amount: 1 })).status, 'ok');
		assert.deepEqual([at('Near'), at('South')], [[0, 0], [0, 4]]);
		assert.match(reason(await run('spawn(Bench, from=Well, toward=north, toward_amount=0.5)')), /share of the way to a thing/, 'how far north, it does not say');
	});

	it('takes each placement arg left empty, as a reply held to a schema may, as not given', async () => {
		const { director } = await meadow(undefined, { vantage: 'Player', steps: 99 });
		const gamemaster = director.gamemaster('Gamemaster')!;
		const box = await gamemaster.enact([{ verb: 'spawn', args: { kind: 'Chest', as: 'Box', from: 'Well', toward: ['north'], on: '' } }]);
		assert.equal(box.status, 'ok');
		for (const verb of ['spawn', 'move', 'copy']) {
			for (const key of ['from', 'on', 'by', 'under', 'in', 'back_to', 'as', 'toward', 'against', 'facing', 'through']) {
				for (const empty of ['toward', 'against', 'facing', 'through'].includes(key) ? [[], ['']] : ['']) {
					const args = { ...verb === 'spawn' ? { kind: 'Bench' } : { thing: 'Player' }, from: 'Well', toward: ['north'], [key]: empty };
					assert.doesNotMatch(reason(await gamemaster.enact([{ verb, args }])), /could not be done/, verb + ' ' + key);
				}
			}
		}
	});

	it('says a side written for a thing goes toward it, from what else is named, where it stands or the vantage', async () => {
		const { run } = await meadow(undefined, { vantage: 'Player' });
		const said = async (text:string):Promise<string> => reason(await run(text));
		assert.equal(await said('spawn(Bench, from=south)'), 'south is a side, not a thing: from=Player, toward=south');
		assert.equal(await said('spawn(Bench, by=southwest)'), 'southwest is a side, not a thing: from=Player, toward=southwest');
		assert.equal(await said('spawn(Bench, from=Well, on=left)'), 'left is a side, not a thing: from=Well, toward=left');
		await run('spawn(Chest, from=Well)');
		assert.equal(await said('move(Chest1, from=north)'), 'north is a side, not a thing: from=Chest1, toward=north');
		assert.equal((await run('move(Chest1, from=Chest1, toward=north)')).status, 'ok');
		assert.equal(await said('move(north, from=Well)'), 'there is no north');
		const bodiless = await meadow();
		assert.equal(reason(await bodiless.run('spawn(Bench, from=south)')), 'south is a side, not a thing: say from=thing with toward=south');
	});

	it('takes back what a chain made when a later step of it fails, and keeps what a finished chain made', async () => {
		const { run, world, journal } = await meadow();
		assert.match(reason(await run('spawn(Bench, from=Well, toward=north) && spawn(Unicorn, from=Well)')), /^no kind Unicorn.*; what the steps chained to it with && made was taken back$/);
		assert.equal(world.find('Bench1'), undefined);
		assert.equal(journal().length, 0);
		assert.doesNotMatch(reason(await run('spawn(Chest, from=Well)\nspawn(Unicorn, from=Well)')), /taken back/);
		assert.equal(world.find('Chest1'), 'Chest1');
		assert.equal(journal().length, 1);
	});

	it('takes back what a reply made as it was written, when a later step its chain joins fails', async () => {
		const { director, world, journal } = await meadow();
		await streamTo(director, 'spawn(Bench, from=Well, toward=north) && spawn(Chest, from=Well) && spawn(Unicorn, from=Well)');
		assert.deepEqual([world.find('Bench1'), world.find('Chest1'), journal().length], [undefined, undefined, 0]);
	});

	it('keeps what a reply made as it was written when a later step that no && joins to it fails', async () => {
		const { director, world, journal } = await meadow();
		// The last step's join is not written yet.
		await streamTo(director, 'spawn(Bench, from=Well, toward=north) ; spawn(Chest, by=Bench) ; spawn(Unicorn, from=Well) ; spawn(Door, by=Bench)', 1, (steps, n) => steps.slice(0, n).map((step, i) => (i === n - 1 ? { ...step, then: undefined } : step)));
		assert.ok(world.find('Bench1') && world.find('Chest1') && world.find('Door1'));
		assert.equal(journal().length, 3);
	});

	it('tells the mind of a gamemaster of a step that fails in a streamed reply, whichever it is, though the steps after it go well', async () => {
		for (const text of ['spawn(Unicorn, from=Well) ; spawn(Chest, from=Well)', 'spawn(Bench, from=Well) ; spawn(Unicorn, from=Well) ; spawn(Chest, from=Well)']) {
			const { director } = await meadow();
			const gamemaster = director.gamemaster('Gamemaster')!;
			await streamTo(director, text);
			assert.deepEqual([gamemaster.mind.lastResult?.status, /no kind Unicorn/.test(reason(gamemaster.mind.lastResult!))], ['failed', true], text);
			director.dispose();
		}
	});

	it('tells the mind nothing of a failed step its reply has an || for, streamed or whole, unless that fails too', async () => {
		for (const [text, failed] of [
			['spawn(Unicorn, from=Well) || spawn(Chest, from=Well)', undefined],
			['spawn(Unicorn, from=Well) && spawn(Bench, from=Well) || spawn(Chest, from=Well) ; spawn(Bench, from=Well)', undefined],
			['(spawn(Unicorn, from=Well) || spawn(Chest, from=Well)) && spawn(Bench, from=Well)', undefined],
			['if (spawn(Unicorn, from=Well)) { spawn(Bench, from=Well) } else { spawn(Chest, from=Well) }', undefined],
			['spawn(Unicorn, from=Well) || spawn(Dragon, from=Well) ; spawn(Chest, from=Well)', /no kind Dragon/],
			['spawn(Unicorn, from=Well) ; spawn(Chest, from=Well) || spawn(Bench, from=Well)', /no kind Unicorn/],
		] as const) {
			for (const isStreamed of [true, false]) {
				const { director } = await meadow();
				await streamTo(director, text, isStreamed ? 1 : parseArcText(text, director.verbs).length);
				const { status, reason: why } = director.gamemaster('Gamemaster')!.mind.lastResult!;
				assert.equal(status, failed ? 'failed' : 'ok', text);
				assert.match(showNamingText(why ?? ''), failed ?? /^/, text);
				director.dispose();
			}
		}
	});

	it('undoes all that was made since it was marked, over several thoughts, a failed chain among them, and only that', async () => {
		const { director, run, world, journal } = await meadow();
		const building = director.getWorldbuilding()!;
		await run('spawn(Bench, from=Well, toward=north)');
		assert.equal(building.canUndo, false, 'nothing is marked');
		building.markUndo();
		const { mind } = director.gamemaster('Gamemaster')!;
		await run('spawn(Chest, from=Well, toward=east) && move(Bench1, from=Well, toward=south, distance=4)');
		await mind.thinkNow({ enact: false });
		await run('spawn(Tree, from=Well) && spawn(Unicorn, from=Well)');
		await run('spawn(Villager, count=2, from=Well)\ntune(wolf_hp, to=20)\nremove(Chest1)');
		await mind.thinkNow({ enact: false });
		assert.equal(building.canUndo, true);
		building.undo();
		assert.equal(mind.lastResult, undefined, 'what its last step came to is gone');
		assert.deepEqual([world.getPose('Bench1')?.point, world.find('Chest1'), world.find('Villager1'), director.character('Villager2'), dial(director, 'wolf_hp')], [[0, -1], undefined, undefined, undefined, 40]);
		assert.deepEqual(journal().map((step) => step.args.ids), [['Bench1']]);
		assert.equal(building.canUndo, false);
		building.undo();
		assert.equal(world.find('Bench1'), 'Bench1', 'what was made before stands');
	});

	it('undoes only what was made since the newest mark, and nothing after a load', async () => {
		const { director, run, journal } = await meadow();
		const building = director.getWorldbuilding()!;
		building.markUndo();
		await run('spawn(Bench, from=Well, toward=north)');
		building.markUndo();
		assert.equal(building.canUndo, false);
		await run('spawn(Chest, from=Well)');
		building.undo();
		assert.deepEqual(journal().map((step) => step.args.ids), [['Bench1']]);
		await run('spawn(Chest, from=Well)');
		const again = await meadow(director.toJSON());
		again.director.getWorldbuilding()!.undo();
		assert.deepEqual([again.director.getWorldbuilding()!.canUndo, again.world.find('Chest2')], [false, 'Chest2']);
		// What is taken back is not in a save.
		assert.equal(again.world.find('Chest1'), undefined);
	});

	it('undoes the rest when some of it was carried off, taken away or cannot be taken back, which stands', async () => {
		const { director, run, world, journal } = await meadow();
		const building = director.getWorldbuilding()!;
		await run('spawn(Guard, from=Well)');
		building.markUndo();
		await run('spawn(Bench, count=3, formation=line, from=Well)\nspawn(Villager, from=Well)\nremove(Villager1)\nremove(Guard1)\nspawn(Chest, from=Well)\nmove(Chest1, from=Well, toward=north, distance=2)');
		// The player carries Bench2 and Chest1 off.
		for (const id of ['Bench2', 'Chest1']) {
			world.remove(id);
			world.add('Player', id, 1);
		}
		building.undo();
		assert.deepEqual(['Bench1', 'Bench2', 'Bench3', 'Chest1', 'Villager1', 'Guard1'].map((id) => world.find(id)), [undefined, 'Player', undefined, 'Player', undefined, undefined]);
		assert.deepEqual(journal().filter((step) => step.verb === 'spawn' && step.args.kind === 'Bench').map((step) => [step.args.ids, step.args.count, step.poses?.length]), [[['Bench2'], 1, 1]]);
		const { steps } = director.toJSON().features!.worldbuilding as unknown as WorldbuildingJSON;
		assert.deepEqual(steps.map((step) => step.args.ids ?? step.args.thing), [['Bench2'], ['Chest1'], 'Chest1']);
		const again = await meadow(director.toJSON());
		assert.deepEqual([again.world.find('Bench2'), again.world.find('Bench4')], ['Bench2', undefined]);
	});

	it('tells the mind of what is undone where its conversation said it was made, and forgets that it was', async () => {
		const { director, run } = await meadow();
		const building = director.getWorldbuilding()!;
		const { mind } = director.gamemaster('Gamemaster')!;
		await run('spawn(Guard, from=Well)');
		building.markUndo();
		await run('spawn(Bench, count=2, from=Well) && remove(Guard1) && spawn(Chest, from=Well)');
		assert.match(mind.memory.talkedOf().join('\n'), /\(made Bench1, Bench2; took away Guard1; made Chest1\)/);
		assert.match(reason(mind.lastResult!), /made Chest1/);
		building.undo();
		assert.match(mind.memory.talkedOf().join('\n'), /\(undone: made Bench1, Bench2; took away Guard1; undone: made Chest1\)/);
		assert.equal(mind.lastResult, undefined);
		await mind.thinkNow({ enact: false });
		assert.doesNotMatch(mind.memory.talkedOf().filter((line) => !line.includes('undone')).join('\n'), /Chest1/);
	});

	it('stops who is still at work before it undoes, its reply under way and what would wake it', async () => {
		let thoughts = 0;
		let write:((text:string)=>void) | undefined;
		// A reply that writes on when told to, stopped or not.
		const chat = (req:ChatRequest):Promise<ChatResponse> => {
			if (req.thread !== 'Gamemaster') {
				return Promise.resolve({ content: 'wait()', toolCalls: [] });
			}
			thoughts += 1;
			let text = '';
			return new Promise((done) => {
				write = (more) => {
					text += more;
					req.onDelta?.({ content: more });
				};
				req.signal?.addEventListener('abort', () => done({ content: text, toolCalls: [] }));
			});
		};
		const { director, journal } = await meadow(undefined, { chat });
		const building = director.getWorldbuilding()!;
		const gamemaster = director.gamemaster('Gamemaster')!;
		const settle = async ():Promise<void> => {
			for (let i = 0; i < 20; i++) {
				director.tick(0.5);
				await new Promise((resolve) => setImmediate(resolve));
			}
		};
		building.markUndo();
		void gamemaster.mind.thinkNow();
		await settle();
		write!('spawn(Bench, from=Well)\nspawn(Villager, from=Well)\nwait(seconds=60)\n');
		await settle();
		assert.deepEqual(journal().map((step) => step.args.ids), [['Bench1'], ['Villager1']]);
		const before = thoughts;
		director.queue.enqueueArcEnd(gamemaster.mind.id, 'arc failed', 1);
		building.undo();
		write!('spawn(Tree, from=Well)\nspawn(Door, from=Well)\n');
		await settle();
		assert.deepEqual([journal().length, director.queue.isThinking(gamemaster.mind.id), gamemaster.busy, thoughts - before], [0, false, false, 0]);
		director.dispose();
	});

	it('moves a thing back where it was before its last move, though a reply fills in more, and back again; never one that was not moved', async () => {
		const { run, world, journal, director } = await meadow();
		const at = ():readonly number[] => world.getPose('Bench1')!.point;
		await run('spawn(Bench, from=Well, toward=north, distance=3)');
		assert.match(reason(await run('move(Bench1, back=true)')), /Bench1 has not been moved/);
		const first = [...at()];
		await run('move(Bench1, from=Well, toward=east, distance=9)');
		const second = [...at()];
		assert.equal((await run('move(Bench1, back=true, toward=west, distance=4)')).status, 'ok');
		assert.deepEqual(at(), first);
		await run('move(Bench1, back=true)');
		assert.deepEqual(at(), second);
		assert.equal(journal().at(-1)!.args.toward, undefined);
		const again = await meadow(director.toJSON());
		assert.deepEqual(again.world.getPose('Bench1')!.point, second);
	});

	it('says in its conversation what it did, once that stands', async () => {
		const { run, director } = await meadow();
		const talk = ():string => JSON.stringify(director.toJSON().gamemasters!.Gamemaster!.mind.conversation);
		await run('spawn(Bench, from=Well, toward=north) && move(Bench1, facing=west)');
		assert.match(talk(), /\(made Bench1; turned Bench1\)/);
		await run('spawn(Chest, from=Well) && spawn(Unicorn, from=Well)');
		assert.doesNotMatch(talk(), /Chest1/);
	});

	it('runs a kind through points named by their paces from anything, spots too, where a load puts it again', async () => {
		const { run, journal, director, at } = await meadow(undefined, { vantage: 'Player', ground: true });
		const path = ():number[][] => journal().at(-1)!.path!.map((p) => p.map((v) => Math.round(v * 10) / 10 + 0));
		assert.equal((await run('spawn(Hedge, through=["Well.north3_west2", "Well.north3_east2", Gate])')).status, 'ok');
		assert.deepEqual(path(), [[-2, -3], [2, -3], [-10, 10]]);
		const here = at('Player')!;
		await run('spawn(Hedge, through=["me.east4", "Player.northeast5"])');
		assert.deepEqual(path()[0], [here[0] + 4, here[1]]);
		assert.deepEqual(journal().at(-1)!.args.through, ['Player.east4', 'Player.northeast5']);
		assert.match(reason(await run('spawn(Hedge, through=[Well])')), /two points/);
		assert.match(reason(await run('spawn(Hedge, through=[Well, "Nowhere.north3"])')), /there is no Nowhere.north3/);
		assert.match(reason(await run('spawn(Hedge, through=[Well, "Well.sideways3"])')), /there is no Well.sideways3/);
		// A point is a place for any kind, and none is named after it; one that does not run stands along `through`, alone at its middle.
		assert.equal(reason(await run('spawn(Bench, from="Well.south2_east1", through=[Well, Gate])')), 'made Bench1');
		assert.deepEqual([at('Bench1'), journal().at(-1)!.path], [[-5, 5], undefined]);
		// As the help shows it, unquoted.
		assert.equal(reason(await run('spawn(Hedge, through=[Well.north2_west2, Well.east3])')), 'made Hedge3');
		assert.deepEqual(path(), [[-2, -2], [3, 0]]);
		await run('spawn(Bench, in="Well.south4")');
		assert.deepEqual(journal().at(-1)!.args.ids, ['Bench2']);
		const section = ():string => director.getWorldbuilding()!.promptPart(director.gamemaster('Gamemaster')!.mind!)!.section!;
		assert.match(section(), /- Spot\d+ \(meadow\), you are here: Spot\d+ north, /);
		assert.match(section(), /me\.south3_east3\nThings in a circle round it need no points: count=8, formation=circle, from=me, paces=3\.\n/);
		assert.match(section(), /me\.north3 is 3 paces north of me/);
		assert.ok(section().includes('Points round you, north up, 3 paces apart (any number works: me.north5_east5;'));
		assert.ok(section().includes('me.north3_west3  me.north3  me.north3_east3\nme.west3  me  me.east3\n'));
		assert.doesNotMatch(section(), /Player/, 'never whom it looks from');
		const spot = section().match(/- (Spot\d+) /)![1];
		assert.equal((await run(`spawn(Hedge, through=[${spot}, "${spot}.north5"])`)).status, 'ok');
		assert.deepEqual((await meadow(director.toJSON())).journal().map((s) => s.path), journal().map((s) => s.path));
	});

	it('runs a kind along a line drawn in svg, in paces east and south, where a load puts it again', async () => {
		const { run, journal, director } = await meadow(undefined, { ground: true });
		const path = ():number[][] => journal().at(-1)!.path!.map((p) => p.map((v) => Math.round(v * 10) / 10 + 0));
		assert.equal(reason(await run('spawn(Hedge, svg="M -2 -3 L 2 -3 L 2 1")')), 'made Hedge1');
		assert.deepEqual(path(), [[-2, -3], [2, -3], [2, 1]]);
		assert.deepEqual(journal().at(-1)!.args.through, undefined, 'the line stands for its points');
		// An element holding the path, as a model may write it; a curve read into points along it.
		assert.equal((await run('spawn(Hedge, svg="<path d=\'M -4 0 A 4 4 0 0 1 4 0\'/>", through=[Well, Gate])')).status, 'ok');
		assert.ok(path().length > 8 && path().every(([x, y]) => Math.abs(Math.hypot(x, y) - 4) < 0.1 && y <= 0));
		assert.match(reason(await run('spawn(Hedge, svg="along the north")')), /svg draws no line/);
		// Other shapes a model may draw: a thin rect is the line down its middle, a line or a polyline is its points.
		assert.equal((await run('spawn(Hedge, svg="<rect x=\'-3\' y=\'2\' width=\'6\' height=\'1\'/>")')).status, 'ok');
		assert.deepEqual(path(), [[-3, 2.5], [3, 2.5]]);
		assert.match(reason(await run('spawn(Lamp, svg="<rect x=\'8\' y=\'8\' width=\'1\'/>")')), /the box svg draws has no height/);
		assert.equal((await run('spawn(Hedge, svg="<line x1=\'-3\' y1=\'5\' x2=\'3\' y2=\'5\'/>")')).status, 'ok');
		assert.deepEqual(path(), [[-3, 5], [3, 5]]);
		assert.equal((await run('spawn(Hedge, svg="<polyline points=\'-4,7 0,7 0,9\'/>")')).status, 'ok');
		assert.deepEqual(path(), [[-4, 7], [0, 7], [0, 9]]);
		assert.match(reason(await run('spawn(Hedge, svg="M 0 0 L 1 0 M 3 3 L 4 3")')), /one M/);
		assert.match(director.getWorldbuilding()!.promptPart(director.gamemaster('Gamemaster')!.mind!)!.section!, /- Hedge: through, svg; stops all\n/);
		assert.deepEqual((await meadow(director.toJSON())).journal().map((s) => s.path), journal().map((s) => s.path));
	});

	it('fills a rect drawn in svg, however thin, with a kind that has a width and depth, and runs it along any other line', async () => {
		const { run, journal, at } = await meadow(undefined, { ground: true, kinds: { Pool: { type: 'thing', line: {}, params: { width: 'number?', depth: 'number?' } } } });
		const wide = '<rect x=\'4\' y=\'6\' width=\'6\' height=\'5\'/>';
		const path = ():Vec[] | undefined => journal().at(-1)!.path;
		assert.equal((await run(`spawn(Pool, svg="${wide}")`)).status, 'ok');
		const { width, depth } = journal().at(-1)!.args;
		assert.deepEqual([at('Pool1'), width, depth, path()], [[7, 8.5], 6, 5, undefined]);
		assert.equal((await run('spawn(Pool, width=0, depth=0, svg="<rect x=\'-9\' y=\'6\' width=\'6\' height=\'5\'/>")')).status, 'ok');
		assert.deepEqual([journal().at(-1)!.args.width, journal().at(-1)!.args.depth], [6, 5], 'a size of 0 is none asked for');
		assert.equal((await run('spawn(Pool, svg="<rect x=\'-9\' y=\'2\' width=\'6\' height=\'1\'/>")')).status, 'ok');
		assert.deepEqual([at('Pool3'), journal().at(-1)!.args.width, journal().at(-1)!.args.depth, path()], [[-6, 2.5], 6, 1, undefined], 'a thin rect is its box, as drawn');
		assert.equal((await run('spawn(Pool, svg="M -9 -5 L -3 -5")')).status, 'ok');
		assert.deepEqual(path(), [[-9, -5], [-3, -5]]);
		assert.equal((await run(`spawn(Hedge, svg="${wide}")`)).status, 'ok');
		assert.deepEqual(path(), [[4, 6], [10, 6], [10, 11], [4, 11], [4, 6]], 'what is only a line runs round its edge');
	});

	it('reads a shape as its transforms turn, move and scale it: a box faces the way it turned and keeps its size, ground covers an area', async () => {
		const kinds:{ [name:string]:ThingKind } = { Shed: { type: 'thing', params: { width: 'number?', depth: 'number?' } }, Sand: { type: 'thing', line: {}, layer: ThingLayer.Ground, params: { width: 'number?', depth: 'number?' } } };
		const { run, journal, craft } = await meadow(undefined, { ground: true, kinds });
		const made:Settled<string>[] = [];
		const spawn = craft.spawn.bind(craft);
		craft.spawn = (kind, id, at, seed, params) => {
			made.push(at as Settled<string>);
			return spawn(kind, id, at, seed, params);
		};
		const near = (v:readonly number[] | undefined):number[] | undefined => v?.map((x) => round(x, 2) + 0);
		const size = ():unknown[] => [journal().at(-1)!.args.width, journal().at(-1)!.args.depth];
		// A quarter turn: its south side faces west, and it is 4 from west to east and 6 from north to south.
		assert.equal(reason(await run('spawn(Shed, svg="<rect x=\'2\' y=\'-8\' width=\'6\' height=\'4\' transform=\'rotate(90 5 -6)\'/>")')), 'made Shed1');
		assert.deepEqual([near(made.at(-1)!.point), near(made.at(-1)!.facing), ...size()], [[5, -6], [-1, 0], 4, 6]);
		// Told to face north as well, it does, and covers what was drawn.
		assert.equal(reason(await run('spawn(Shed, facing=north, svg="<rect x=\'-8\' y=\'2\' width=\'6\' height=\'4\' transform=\'rotate(90 -5 4)\'/>")')), 'made Shed2');
		assert.deepEqual([near(made.at(-1)!.facing), ...size()], [[0, -1], 4, 6]);
		// Unturned, it faces as nothing else says; the transforms of a group round it count too.
		assert.equal((await run('spawn(Shed, svg="<g transform=\'translate(4 4)\'><rect x=\'0\' y=\'0\' width=\'2\' height=\'2\' transform=\'scale(1.5)\'/></g>")')).status, 'ok');
		assert.deepEqual([near(made.at(-1)!.point), made.at(-1)!.facing, ...size()], [[5.5, 5.5], undefined, 3, 3]);
		// Ground drawn as an area is laid over its outline: a polygon, a circle, a turned rect.
		assert.equal((await run('spawn(Sand, svg="<polygon points=\'-9,-9 -6,-9 -9,-6\'/>")')).status, 'ok');
		assert.deepEqual(made.at(-1)!.asked.area?.map(near), [[-9, -9], [-6, -9], [-9, -6], [-9, -9]]);
		assert.equal((await run('spawn(Sand, svg="<circle cx=\'-5\' cy=\'-5\' r=\'1.5\'/>")')).status, 'ok');
		assert.ok(made.at(-1)!.asked.area!.every((p) => Math.abs(Math.hypot(p[0]! + 5, p[1]! + 5) - 1.5) < 1e-6));
		assert.equal((await run('spawn(Sand, svg="<rect x=\'-0.25\' y=\'6.25\' width=\'2.5\' height=\'2.5\' transform=\'rotate(45 1 7.5)\'/>")')).status, 'ok');
		assert.deepEqual(near(made.at(-1)!.asked.area![0]), [1, round(7.5 - 1.25 * Math.SQRT2, 2)]);
		// A line of ground still runs along it, and a transform that does not read says so.
		assert.equal((await run('spawn(Sand, svg="M -9 9 L -6 9")')).status, 'ok');
		assert.equal(made.at(-1)!.asked.area, undefined);
		assert.match(reason(await run('spawn(Shed, svg="<rect x=\'0\' y=\'0\' width=\'4\' height=\'4\' transform=\'wobble(3)\'/>")')), /svg transform wobble\(3\) does not read: use translate, rotate/);
	});

	it('numbers what is called as a spot is, makes one of what runs through points, and says when sides cancel', async () => {
		const { run, journal } = await meadow(undefined, { ground: true });
		assert.equal((await run('spawn(Bench, as=Spot, count=2, from=Well)')).status, 'ok');
		assert.deepEqual(journal().at(-1)!.args.ids, ['Spot1', 'Spot2']);
		assert.equal((await run('copy(Spot1, from=Well, toward=east)')).status, 'ok');
		await run('spawn(Hedge, count=3, through=[Well, "Well.north4"])');
		assert.deepEqual(journal().at(-1)!.args.ids, ['Hedge1']);
		assert.match(reason(await run('spawn(Bench, from=Well, toward=[north, east, south, west])')), /cancel out: say one side/);
		assert.match(reason(await run('spawn(Bench, from=Well, toward=[Well, south])')), /toward names Well, where it is measured from: name the side alone, toward=south/);
		assert.equal((await run('spawn(Bench, from=Well, toward=[south, 3])')).status, 'ok');
		assert.deepEqual([journal().at(-1)!.args.toward, journal().at(-1)!.args.distance], [['south'], 3], 'a number among the ways is how far');
		assert.equal((await run('spawn(Bench, from=Well, toward=[south, 3], distance=5)')).status, 'ok');
		assert.deepEqual([journal().at(-1)!.args.toward, journal().at(-1)!.args.distance], [['south'], 5], 'distance= says how far over it');
		assert.equal((await run('spawn(Bench, from=Well, toward=[south, "distance=4"])')).status, 'ok');
		assert.deepEqual([journal().at(-1)!.args.toward, journal().at(-1)!.args.distance], [['south'], 4], 'written with its name too');
		assert.match(reason(await run('spawn(Bench, from=Well, toward=sideways)')), /no side or place sideways/);
	});

	it('reads names in lists in its writer\'s names, a point\'s too', async () => {
		const { director } = await meadow();
		const word = (name:string):string => (name === 'Old Tom' || name === 'Tom' ? 'Player' : name);
		const [step] = mapArc(parseArcText('spawn(Hedge, through=["Tom.north3", Well], toward=[Tom, north])', director.verbs), director.verbs, word);
		assert.deepEqual([step.args.through, step.args.toward], [['Player.north3', 'Well'], ['Player', 'north']]);
	});

	it('takes a kind\'s own params before the places, as a reply\'s schema takes args in the order they stand', async () => {
		const { director } = await meadow();
		const args = Object.keys(director.verbs.get('spawn')!.args);
		assert.deepEqual(args.slice(0, 5), ['kind', 'as', 'count', 'along', 'through']);
		assert.ok(args.indexOf('age') < args.indexOf('from') && args.indexOf('to') < args.indexOf('in'));
		const { director: named } = await meadow(undefined, { templates: { Hero: { help: 'steps up' } } });
		assert.deepEqual(Object.keys(named.verbs.get('spawn')!.args).slice(-2), ['like', 'arc'], 'a program last, after who it is');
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
		// Another kind's param is left out: the Bench is made, given none.
		assert.equal((await run('spawn(Bench, from=Well, age=3)')).status, 'ok');
		assert.deepEqual(craft.params.get('Bench1'), {});
		assert.deepEqual([journal()[0].args.age, journal()[0].args.size], [120, 'large']);
		const again = await meadow(director.toJSON());
		assert.deepEqual(again.craft.params.get('Tree1'), { age: 120, size: 'large' });
	});

	it('says what a kind\'s params mean and shows its examples, leaves out a blank one, and hands on the paces asked for', async () => {
		const { director, run, craft } = await meadow();
		const { meanings, examples } = director.verbs.get('spawn')!;
		assert.equal(meanings?.size, 'how tall it grows');
		assert.deepEqual(examples?.filter((example) => example.includes('size=')), ['spawn(Tree, from=Well, size=small)']);
		let paces:number | undefined;
		const spawn = craft.spawn.bind(craft);
		craft.spawn = (kind, id, at, seed, params) => {
			({ paces } = (at as Settled<string>).asked);
			return spawn(kind, id, at, seed, params);
		};
		assert.equal((await run('spawn(Tree, as=Oak, from=Well, toward=north, distance=3, size="", paces=4)')).status, 'ok');
		assert.deepEqual([craft.params.get('Oak'), paces], [{}, 4]);
	});

	it('throws when a kind\'s param is named like one of spawn\'s own, or two kinds give it two kinds', async () => {
		const world = new SceneWorld({ me: { id: 'Player' }, goal: 'none', things: {} });
		const build = (kinds:SceneWorldbuildingSpec['kinds']) => new ArcDirector<string>()
			.addFake()
			.withVerbs((v) => v.addStock().addStockGamemaster())
			.withWorldbuilding(new SceneWorldbuilding(world, { kinds }))
			.withWorld(world)
			.addGamemaster('Gamemaster')
			.connect();
		assert.throws(() => build({ Tree: { type: 'thing', params: { count: 'number' } } }), /Tree's param 'count' is an arg of spawn/);
		assert.throws(() => build({ Tree: { type: 'thing', params: { age: 'number' } }, Dog: { type: 'thing', params: { age: 'string' } } }), /Dog's param 'age' is a number in another kind/);
	});

	it('throws when spots are not a whole number of 4 or more', () => {
		const world = new SceneWorld({ me: { id: 'Player' }, goal: 'none', things: {} });
		for (const spots of [3, 7.5]) {
			assert.throws(() => new ArcDirector<string>().withWorldbuilding(new SceneWorldbuilding(world, { kinds: {} }), { spots }), /spots must be a whole number of 4 or more/);
		}
	});

	it('varies the parts of a new character its kind allows, and leaves out the rest', async () => {
		const { director, run, world } = await meadow();
		const result = await run('spawn(Villager, from=Well, toward=west, distance=2, role=Baker, traits=["warm", "early"], backstory="Mira taught me to bake the morning bread.", carrying={"Bread":3})');
		assert.equal(result.status, 'ok');
		const villager = director.character('Villager1')!;
		assert.deepEqual([villager.persona.identity.role, villager.persona.identity.traits], ['Baker', ['warm', 'early']]);
		const backstory = villager.persona.memory.pinned().find((row) => row.tags[0] === 'backstory' && /morning bread/.test(row.text));
		// Mira is kept by ID, so a mind that knows her by another name reads that one.
		assert.ok(backstory?.segments().some((piece) => piece.id === 'Mira'), 'the backstory names Mira by her ID');
		assert.equal(world.holdings('Villager1').get('Bread'), 3);
		const guard = await run('spawn(Guard, from=Well, role=King, traits=["brave"], carrying={})');
		assert.equal(guard.status, 'ok', 'a part it does not take is left out, and said so');
		assert.match(reason(guard), /^made Guard\d+ \(Guard takes no role or traits: left out\)$/);
		assert.match(reason(await run('spawn(Bench, from=Well, carrying={"Bread":1})')), /Bench takes no carrying/);
		assert.match(reason(await run('spawn(Villager, from=Well, feeling=happy)')), /this world has no feelings/);
		assert.equal(director.character('Villager2') === undefined, true, 'refused, it is not made');
	});

	it('makes a character like a template, under what spawn writes, lists the templates, and refuses one it has not', async () => {
		const Gossip = { help: 'talks first, knows everyone\'s business', identity: { role: 'Gossip', traits: ['chatty', 'nosy'] }, memories: [{ text: 'I hear everything at the well.', tags: ['backstory'], pinned: true }] };
		const { director, run } = await meadow(undefined, { templates: { Gossip } });
		assert.equal((await run('spawn(Villager, from=Well, like=Gossip, role=Baker)')).status, 'ok');
		const villager = director.character('Villager1')!;
		assert.deepEqual([villager.persona.identity.role, villager.persona.identity.traits], ['Baker', ['chatty', 'nosy']]);
		assert.ok(villager.persona.memory.pinned().some((row) => /at the well/.test(row.text)));
		const section = director.getWorldbuilding()!.promptPart(director.gamemaster('Gamemaster')!.mind!)?.section ?? '';
		assert.match(section, /Who a character may be inside \(like=\):\n- Gossip: talks first, knows everyone's business/);
		assert.throws(() => parseArcText('spawn(Villager, from=Well, like=Hermit)', director.verbs), /like is one of Gossip; Hermit is not/);
		assert.match(reason(await run('spawn(Bench, from=Well, like=Gossip)')), /Bench takes no like/);
	});

	it('keeps what a spawn made by a name: a list for many, counted from 0, and the one for a single', async () => {
		const { director, run } = await meadow();
		const given:string[] = [];
		director.onThought((event) => event.kind === 'command' && given.push(`${event.to.join('+')}: ${event.text}`));
		const made = await run('let guards = spawn(Guard, count=3, from=Well) ; command(who=guards, arc=say("All")) ; command(who=guards[1], arc=say("Second")) ; let bram = spawn(Guard, as=Bram, from=Well) ; command(who=bram, arc=say("Bram"))');
		assert.equal(made.status, 'ok', reason(made));
		assert.deepEqual(given, ['Guard1+Guard2+Guard3: say("All")', 'Guard2: say("Second")', 'Bram: say("Bram")']);
		assert.match(reason(await run('let guards = spawn(Guard, count=2, from=Well) ; command(who=guards[2], arc=say("No"))')), /there is no item 2: the list holds 2/);
		assert.match(reason(await run('let guards = spawn(Guard, count=2, from=Well) ; spawn(Bench, from=guards)')), /spawn takes one from, not a list/);
		// A step that gives nothing back holds only whether it worked.
		assert.match(reason(await run('let noted = remember(content="Bram") ; command(who=noted, arc=say("Up"))')), /true picks no unit/);
	});

	it('reads the names in the arc it hands on, and names a refused list as its reader knows it', async () => {
		const { director, run } = await meadow();
		const given:string[] = [];
		director.onThought((event) => event.kind === 'command' && given.push(`${event.to.join('+')}: ${event.text}`));
		const made = await run('let bram = spawn(Guard, as=Bram, from=Well) ; let guards = spawn(Guard, count=2, from=Well) ; command(who=guards[0], arc=say("Hi", to=bram) ; say("You", to=guards[1]))');
		assert.equal(made.status, 'ok', reason(made));
		assert.deepEqual(given, ['Guard1: say(text="Hi", to=Bram) ; say(text="You", to=Guard2)']);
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

	it('stands a count of any kind along a line through points, drawn in svg, or beside a line it made', async () => {
		const { run, at } = await meadow();
		assert.equal(reason(await run('spawn(Bench, count=3, through=["Well.north5_west4", "Well.north5_east4"])')), 'made Bench1, Bench2, Bench3');
		assert.deepEqual(['Bench1', 'Bench2', 'Bench3'].map(at), [[-4, -5], [0, -5], [4, -5]]);
		await run('spawn(Chest, count=2, svg="M -4 8 L 4 8")');
		assert.deepEqual(['Chest1', 'Chest2'].map(at), [[-4, 8], [4, 8]]);
		// Beside a hedge it made, along all of it: half the hedge, a pace and half a tree off its line.
		await run('spawn(Hedge, through=["Well.west6", "Well.east6"])\nspawn(Tree, count=3, by=[Hedge1, south], formation=line)');
		assert.deepEqual(['Tree1', 'Tree2', 'Tree3'].map(at), [[-6, 2], [0, 2], [6, 2]]);
	});

	it('stands a count along both sides of a line, or along the side said, in a row or scattered, and never on the line', async () => {
		const { director, run, at } = await meadow();
		await run('spawn(Hedge, through=["Well.west6", "Well.east6"])\nspawn(Tree, count=4, along=Hedge1)');
		assert.deepEqual(['Tree1', 'Tree2', 'Tree3', 'Tree4'].map(at), [[-6, -2], [-6, 2], [6, -2], [6, 2]]);
		await run('spawn(Hedge, through=["Well.south6_west6", "Well.south6_east6"])\nspawn(Tree, count=3, along=[Hedge2, south])');
		assert.deepEqual(['Tree5', 'Tree6', 'Tree7'].map(at), [[-6, 8], [0, 8], [6, 8]]);
		await run('spawn(Hedge, through=["Well.north7_west8", "Well.north7_east8"])\nspawn(Tree, count=6, along=Hedge3, formation=scatter, spread=1)');
		const across = ['Tree8', 'Tree9', 'Tree10', 'Tree11', 'Tree12', 'Tree13'].map((id) => at(id)![1] + 7);
		assert.ok(across.every((dz) => Math.abs(dz) >= 1 && Math.abs(dz) <= 3), `${across.join(', ')} off the hedge's line`);
		assert.ok(across.some((dz) => dz < 0) && across.some((dz) => dz > 0), 'scattered on both sides');
		assert.match(reason(await run('spawn(Tree, count=2, along=Well)')), /Well runs along no line: along= is for/);
		const again = await meadow(director.toJSON());
		assert.deepEqual(range(13).map((i) => again.at(`Tree${i + 1}`)), range(13).map((i) => at(`Tree${i + 1}`)));
	});

	it('stands a count along a line clear of the width its kind lies at, scattered too, [line, both] on both sides', async () => {
		const { run, at } = await meadow(undefined, { kinds: { Road: { type: 'thing', line: { carries: [Travel.Walk], width: 3 } } } });
		// Half the road, a pace and half a tree off its line.
		await run('spawn(Road, through=["Well.west6", "Well.east6"])\nspawn(Tree, count=2, along=[Road1, both])');
		assert.deepEqual(['Tree1', 'Tree2'].map(at), [[0, -3], [0, 3]]);
		// Scattered past the side lines, though nothing repels, none stands on the road: half of it and half a tree off its line.
		await run('spawn(Tree, count=6, along=Road1, formation=scatter, spread=2)');
		const across = range(6).map((i) => Math.abs(at(`Tree${i + 3}`)![1]));
		assert.ok(across.every((dz) => dz >= 2 - 1e-6), `${across.join(', ')} over the road`);
	});

	it('stands a count by a game\'s own formation, offered by name with its help, args and meanings', async () => {
		const spiral:CountFormation = {
			type: 'count',
			help: 'winding out from the middle',
			args: { turns: { kind: 'number?', min: 1 } },
			meanings: { turns: 'times round' },
			place: ({ at, count, args }) => range(count).map((i) => ({ point: add(at, [Math.cos(i * Number(args.turns ?? 1)) * (i + 1) * 2, Math.sin(i * Number(args.turns ?? 1)) * (i + 1) * 2]) })),
		};
		// Along both sides of the line asked for, two paces out.
		const avenue:CountFormation = {
			type: 'count',
			place: ({ line, count, plane: [, north] }) => (line ? [1, -1].flatMap((side) => range(Math.ceil(count / 2)).map((i) => ({ point: add(add(line[0]!.point, sub(line.at(-1)!.point, line[0]!.point), i / Math.max(1, Math.ceil(count / 2) - 1)), north, 2 * side) }))) : 'an avenue needs a line: through or svg'),
		};
		const { run, at, director } = await meadow(undefined, { formations: { spiral, avenue } });
		const spawn = director.verbs.get('spawn')!;
		assert.deepEqual([spawn.args.formation, spawn.args.turns], [{ kind: 'string?', names: ['line', 'circle', 'block', 'scatter', 'spiral', 'avenue'] }, { kind: 'number?', min: 1 }]);
		assert.match(spawn.meanings!.formation!, /scatter \(spread out at random over the in\/on\/from thing\), spiral \(winding out from the middle\) or avenue$/);
		assert.equal(spawn.meanings!.turns, 'times round');
		assert.equal(reason(await run('spawn(Bench, count=2, formation=spiral, turns=2, from=Well, toward=north, distance=5)')), 'made Bench1, Bench2');
		assert.deepEqual(['Bench1', 'Bench2'].map(at), [[2, -5], [round(4 * Math.cos(2), 2), round(-5 + 4 * Math.sin(2), 2)]]);
		await run('spawn(Chest, count=4, formation=avenue, through=["Well.west4", "Well.east4"])');
		assert.deepEqual(['Chest1', 'Chest2', 'Chest3', 'Chest4'].map(at), [[-4, -2], [4, -2], [-4, 2], [4, 2]]);
		assert.match(reason(await run('spawn(Chest, count=2, formation=avenue, from=Well)')), /an avenue needs a line: through or svg$/);
	});

	it('runs a kind as its own formation finds its way, with that formation\'s args', async () => {
		const asked:FormationAsk[] = [];
		const rails:WayFormation = { type: 'way', args: { gauge: 'number?' }, run: (ask) => {
			asked.push(ask);
			return [ask.line![0]!.point, add(ask.line![0]!.point, [0, 1]), ask.line!.at(-1)!.point];
		} };
		const { run, journal } = await meadow(undefined, { formations: { rails }, kinds: { Track: { type: 'thing', line: { carries: ['train'], stops: [Travel.Walk] }, formation: 'rails' } } });
		await run('spawn(Track, gauge=2, through=["Well.west4", "Well.east4"])');
		assert.deepEqual([journal().at(-1)!.path, asked[0]!.args], [[[-4, 0], [-4, 1], [4, 0]], { gauge: 2 }]);
		// Drawn, it is laid as drawn.
		await run('spawn(Track, svg="M -4 6 L 4 6")');
		assert.deepEqual([journal().at(-1)!.path, asked.length], [[[-4, 6], [4, 6]], 1]);
	});

	it('says what a line kind is to travel in its row, and whom one it made stops in its maker\'s sight', async () => {
		const { run, director } = await meadow(undefined, { kinds: { Canal: { type: 'thing', line: { carries: ['boat'], stops: [Travel.Walk] } } } });
		const gamemaster = director.gamemaster('Gamemaster')!;
		assert.match(director.getWorldbuilding()!.promptPart(gamemaster.mind!)!.section!, /- Canal: through, svg; carries boat, stops walk\n/);
		await run('spawn(Hedge, as=Rampart, through=["Well.west3", "Well.east3"])');
		const seen = director.getWorldbuilding()!.seen('Gamemaster', 'Gamemaster', [{ id: 'Rampart', point: [0, 0] } as SeenObject]);
		assert.match(seen[0]!.note ?? '', /stops all$/);
	});

	it('keeps what repels, edge to edge: slides one to the nearest spot that keeps it, spreads a count, and keeps nothing off itself', async () => {
		const light = (paces:number):ThingKind => ({ type: 'thing', tags: ['light'], repels: { light: paces } });
		const { run, at, journal } = await meadow(undefined, { kinds: { Lamp: light(6), Brazier: light(4) } });
		assert.equal(reason(await run('spawn(Lamp, from=Well)')), 'made Lamp1');
		// A line spreads to its width and 6 paces.
		assert.equal(reason(await run('spawn(Lamp, count=2, formation=line, from=Well, toward=north, distance=9)')), 'made Lamp2, Lamp3');
		assert.deepEqual(['Lamp2', 'Lamp3'].map(at), [[-3.5, -9], [3.5, -9]]);
		// Both sides' repels count: a Brazier put 5 paces off a Lamp slides out to 6 paces edge to edge, and no farther than it must.
		assert.match(reason(await run('spawn(Brazier, from=Well, toward=south, distance=5)')), /^made Brazier1 \(it stands \d paces \w+ of where you asked, to keep clear of Lamp1: to put it exactly there, move it with force=true\)$/);
		const [x, z] = at('Brazier1')!;
		assert.ok(Math.hypot(Math.max(Math.abs(x!) - 1, 0), Math.max(Math.abs(z!) - 1, 0)) >= 6 - 1e-6 && Math.hypot(x!, z! - 5) <= 3.5, `${x}, ${z}`);
		assert.equal((await run('move(Lamp2, from=Lamp2)')).status, 'ok', 'it keeps nothing off itself');
		assert.equal((await run('move(Lamp3, from=Lamp1, toward=east, distance=2, force=true)')).status, 'ok');
		assert.deepEqual(at('Lamp3'), [2, 0], 'one forced goes exactly where asked');
		assert.equal(reason(await run('move(Lamp3, from=Lamp1, force=true)')), 'on Lamp1: a Lamp can\'t stand on Lamp1; against=[Lamp1, side] puts it touching that side (change from=)');
		assert.deepEqual(at('Lamp3'), [2, 0], 'but never over another');
		assert.equal(reason(await run('spawn(Lamp, count=2, from=Well, force=true)')), 'force places one thing: leave out count');
		// A scatter draws its spots again until they stand apart.
		const scattered = await run('spawn(Brazier, count=2, formation=scatter, in=Field)');
		const points = journal().at(-1)!.poses!.map((pose) => pose.point);
		assert.equal(scattered.status, 'ok');
		assert.ok(points.length < 2 || Math.hypot(points[0]![0]! - points[1]![0]!, points[0]![1]! - points[1]![1]!) >= 4);
	});

	it('says how spacing is overridden where it keeps a thing off, and not where the thing would stand over another', async () => {
		const { run, at } = await meadow(undefined, { kinds: { Lamp: { type: 'thing', tags: ['light'], repels: { light: 6 } } } });
		await run('spawn(Lamp, from=Well)');
		// A thing drawn as a box goes exactly there, or nowhere.
		const near = (force:string):string => `spawn(Lamp, svg="<rect x='2' y='0' width='1' height='1'/>"${force})`;
		assert.equal(reason(await run(near(''))), 'Lamp: too close to Lamp1, so it was not placed: against=[Lamp1, side] puts it touching that side, force=true puts it there anyway (change svg=)');
		assert.equal(reason(await run(near(', as=Near, force=true'))), 'made Near');
		assert.deepEqual(at('Near'), [2.5, 0.5]);
		assert.equal(reason(await run('spawn(Lamp, svg="<rect x=\'-0.5\' y=\'-0.5\' width=\'1\' height=\'1\'/>")')), 'Lamp: on Lamp1: a Lamp can\'t stand on Lamp1; against=[Lamp1, side] puts it touching that side (change svg=)');
	});

	it('stands nothing in what keeps it off, and resizes what has a size alone, width and depth together', async () => {
		const building = (across:number):ThingKind => ({ type: 'thing', tags: ['building'], repels: { building: 5 }, shapes: [{ type: 'box', extent: [across, across] }] });
		const { run } = await meadow(undefined, { kinds: { Hall: building(10), Shed: building(2) } });
		assert.equal(reason(await run('spawn(Hall, from=Well, toward=north, distance=3)')), 'made Hall1');
		assert.equal(reason(await run('spawn(Shed, in=Hall1)')), 'Shed: a Shed can\'t stand in Hall1 (change in=)');
		assert.equal((await run('spawn(Chest, in=Hall1)')).status, 'ok', 'what it does not keep off stands in it');
		assert.equal(reason(await run('move(Hall1, width=4, depth=4)')), 'Hall1 has no size to change');
		assert.equal(reason(await run('move(Field, width=4)')), 'width and depth go together, both in paces');
	});

	it('slides a thing that would cut the way across it, front to back, to where it leaves one', async () => {
		// A lane 9 paces wide, north to south, which a barrier 9 across closes.
		const { run, at } = await meadow(undefined, { kinds: { Barrier: { type: 'thing', shapes: [{ type: 'box', extent: [9, 2] }] } }, blocks: ([x]) => (Math.abs(x!) > 4 ? 'rock' : undefined) });
		assert.equal(reason(await run('spawn(Barrier, from=Well, toward=north, distance=10)')), 'made Barrier1');
		assert.notEqual(at('Barrier1')![0], 0, 'a way left past it');
	});

	it('cuts a count to its kind\'s most a step, and says so', async () => {
		const { run, journal } = await meadow(undefined, { kinds: { Stool: { type: 'thing', maxCount: 2 } } });
		assert.equal(reason(await run('spawn(Stool, count=5, formation=line, from=Well)')), 'made Stool1, Stool2 (2 of 5 placed, at most 2 a step)');
		assert.equal(journal().at(-1)!.args.count, 2);
		assert.equal(reason(await run('spawn(Stool, count=2, from=Well, toward=north, distance=4)')), 'made Stool3, Stool4');
	});

	it('tells the gamemaster a kind\'s afterSpawn once, in its next thought', async () => {
		const note = 'Lights are costly to draw: place few, spread apart.';
		const { director, run } = await meadow(undefined, { kinds: { Lamp: { type: 'thing', afterSpawn: note } } });
		const section = ():string => director.getWorldbuilding()!.promptPart(director.gamemaster('Gamemaster')!.mind)!.section!;
		assert.doesNotMatch(section(), /costly/);
		await run('spawn(Lamp, from=Well) ; spawn(Lamp, from=Well, toward=north, distance=4)');
		assert.equal(section().split(note).length - 1, 1, 'once, for two spawns of it');
		assert.doesNotMatch(section(), /costly/, 'not the thought after');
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
		// A side named along with the place it is in means that side from inside. A thing moved against a side of a place
		// it fits in goes inside too. To stand outside a place, it is put by= it.
		await run('spawn(Chest, as=Kept, in=Field, against=[Field, north])');
		assert.deepEqual(at('Kept'), [0, -9.5]);
		await run('dig(Bakery, width=6, depth=6, from=Well, toward=north, distance=2)\nspawn(Chest, as=Inner, from=Well)\nmove(Inner, against=[Bakery, south])\nspawn(Chest, as=Outer, by=Bakery, toward=south)');
		const south = at('Bakery')![1]! + 3;
		assert.ok(at('Inner')![1]! < south && at('Outer')![1]! > south, 'inside its south edge, and outside it');
		assert.match(reason(await run('spawn(Chest, against=north)')), /north is a side of what/);
		assert.match(reason(await run('spawn(Chest, against=[Bench1, Well])')), /against takes a thing, a side, or a thing and its side/);
		assert.match(reason(await run('spawn(Chest, against=[north, Bench1])')), /against takes a thing, a side, or a thing and its side/);
		assert.match(reason(await run('spawn(Chest, against=[Wall, front])')), /there is no Wall to be against/);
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

	it('tries the other sides of what a thing is against only where no side of it is said', async () => {
		const { run, craft } = await meadow();
		await run('spawn(Bench, from=Well, toward=north, distance=4)');
		const tried:string[] = [];
		craft.settle = ({ point }) => {
			tried.push(point.join());
			return 'taken';
		};
		await run('spawn(Chest, by=Bench1, against=[Well, south])');
		assert.equal(tried.length, 1);
		tried.length = 0;
		await run('spawn(Chest, by=[Well, south], against=Bench1)');
		assert.equal(new Set(tried).size, 4, 'each side of the Bench');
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
		const seen = () => feature.seen('Player', 'Player', ['Chest1', 'Bench1', 'Tree1', 'FieldWindow1'].map((id) => ({ id, point: world.getPose(id)!.point, tags: [] })))
			.map((o) => [o.id, o.attachedTo, o.attachMode].filter(Boolean).join(' '));
		// In a place is no thing to be in.
		assert.deepEqual(seen(), ['Chest1', 'Bench1 Chest1 on', 'Tree1 Chest1 under', 'FieldWindow1']);
		await run('move(Bench1, from=Well, toward=east, distance=5)');
		assert.deepEqual(seen().slice(1, 2), ['Bench1']);
		await run('move(Bench1, in=Chest1)');
		assert.deepEqual(seen().slice(1, 2), ['Bench1 Chest1 in']);
	});

	it('shows a builder what each thing it made cuts through, but not what is set on it or put beside it', async () => {
		const { director, run, world } = await meadow();
		await run('spawn(Bench, from=Well, toward=north, distance=4)\nspawn(Chest, as=Lid, on=Bench1)\nspawn(Chest, as=Jammed, from=Bench1, distance=0, force=true)\nspawn(Chest, as=Beside, by=Bench1)');
		const ids = ['Bench1', 'Lid', 'Jammed', 'Beside'];
		const notes = director.getWorldbuilding()!.seen('Gamemaster', 'Gamemaster', ids.map((id) => ({ id, point: world.getPose(id)!.point, tags: [] })))
			.map((o) => `${o.id}: ${o.note ?? ''}`);
		assert.deepEqual(notes, ['Bench1: cuts through Jammed', 'Lid: ', 'Jammed: cuts through Bench1', 'Beside: ']);
	});

	it('tells its maker how much of what it put down stands on ground its kind does not fit on, and where', async () => {
		const fitsOn = (ground:string):boolean => ground !== 'water';
		const { run, craft } = await meadow(undefined, { kinds: { ShoreWall: { type: 'thing', line: { stops: [Travel.All] }, fitsOn }, Hut: { type: 'thing', fitsOn } } });
		Object.assign(craft, { getGround: ([x]:Vec) => (x! > 2 ? 'water' : 'meadow') });
		assert.equal(reason(await run('spawn(ShoreWall, through=["Well.west4", "Well.east4"])')), 'made ShoreWall1 (2 of its 9 paces are on water, at its east end)');
		assert.equal(reason(await run('spawn(Hedge, through=["Well.west4", "Well.east4"])')), 'made Hedge1', 'a kind with no fitsOn stands anywhere');
		assert.equal(reason(await run('spawn(Hut, from=Well, toward=west, distance=5)')), 'made Hut1');
		assert.equal(reason(await run('move(Hut1, from=Well, toward=east, distance=8)')), '5 of its 5 parts are on water', 'told of a move too, and of all of it');
	});

	it('turns what it puts down to face sides, things, a turn from them, or its back to a thing', async () => {
		const { run, craft } = await meadow();
		const way = (id:string) => craft.facings.get(id)?.map((v) => round(v, 2) + 0);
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
		assert.match(await said('back_to=Nowhere'), /no side or thing Nowhere to face/);
	});

	it('turns a formation inward to its middle or outward from it, each from where it stands', async () => {
		const { run, craft, at } = await meadow();
		const way = (id:string) => craft.facings.get(id)?.map((v) => round(v, 2) + 0);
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
			'Places and things: Field (a lot); Keep (a lot, 40 paces east of Field); Gate (a landmark, 14 paces southwest of Field); Hall (a room, 5 paces north of Keep)',
			'Points (a point is a place on the ground, named by its paces from a thing or a spot): ThingA.north3 is 3 paces north of ThingA, ThingA.north3_east3 is 3 north and 3 east of it, ThingB.south2_west4 is 2 south and 4 west of ThingB. Any thing, any numbers.',
			'spawn puts it exactly where its args say, at once: no one needs to carry or place it there.',
			'Kinds you can spawn (what each takes):',
			'- Bench',
			'- Door: to',
			'- Window',
			'- Hedge: through, svg; stops all',
			'- Chest',
			'- Villager (a character): one of the village; takes role, traits, backstory, feeling, carrying',
			'- Tree: age 1 to 300, size small|large',
			'- Guard (a character)',
			'Nothing else can be made: asked for something not listed, build the listed kind that is the same thing by another name and say what you made; if none is, say so and build nothing.',
			'To put something exactly where it goes, first work it out as SVG from the map, as a coder would: a path d for what runs along a shape, a <rect> for anything else; then put it in spawn\'s svg arg.',
		].join('\n'));
		assert.equal(director.getDials()!.promptPart(director.gamemaster('Gamemaster')!.mind)?.section, [
			'Dials you can tune (now, and what each takes; watches read them by name):',
			'- rethink: every 3s, takes 3s to 3600s, never or default; how often minds rethink what they do with nothing to wake them; for= one alone',
			'- wolf_hp: 40, takes 10 to 80',
			'- weather: clear, takes clear or storm',
			'- guards: 2, takes whole 0 to 5',
			'- night_wolves: false, takes true or false',
		].join('\n'));
		assert.equal(director.getWorldbuilding()!.promptPart(director.character('Mira')!.mind!), undefined);
	});

	it('tunes a dial within its range or to one of its options, and says what it takes', async () => {
		const { run, director } = await meadow();
		assert.equal((await run('tune(wolf_hp, to=60)')).status, 'ok');
		assert.match(reason(await run('tune(wolf_hp, to=200)')), /wolf_hp takes 10 to 80/);
		assert.match(reason(await run('tune(weather, to=fog)')), /weather takes clear or storm/);
		await run('tune(weather, to=storm)');
		assert.deepEqual([dial(director, 'wolf_hp'), dial(director, 'weather')], [60, 'storm']);
	});

	it('snaps a stepped dial, refuses an empty value, and switches one on and off', async () => {
		const { run, director } = await meadow();
		await run('tune(guards, to=2.6)');
		assert.equal(dial(director, 'guards'), 3);
		assert.match(reason(await run('tune(guards, to="")')), /guards takes whole 0 to 5/);
		assert.equal(dial(director, 'guards'), 3);
		await run('tune(night_wolves, to=true)');
		assert.equal(dial(director, 'night_wolves'), true);
		await run('tune(night_wolves, to=off)');
		assert.equal(dial(director, 'night_wolves'), false);
		assert.match(reason(await run('tune(night_wolves, to=maybe)')), /night_wolves takes true or false/);
	});

	it('reads a dial of the game\'s own type with its parse, and refuses what it cannot read with what it takes', async () => {
		const { run, director } = await meadow();
		let minutes = 360;
		const clock:Dial<number> = {
			get: () => minutes,
			set: (to) => (minutes = to, { ok: true }),
			parse: (text) => (/^(\d\d?):(\d\d)$/.test(text) ? Number(text.split(':')[0]) * 60 + Number(text.split(':')[1]) : undefined),
			takes: 'a time like 18:30',
		};
		director.withDials((d) => d.add('dusk', clock));
		assert.equal((await run('tune(dusk, to="18:30")')).status, 'ok');
		assert.equal(minutes, 1110);
		assert.match(reason(await run('tune(dusk, to=evening)')), /dusk takes a time like 18:30/);
	});

	it('puts the characters it spawns into a group, made if there is none and ordered by name in the same reply, taken away with a chain that fails, and kept in a save', async () => {
		const { director, run } = await meadow();
		assert.equal((await run('spawn(Guard, count=2, from=Well, group=Watch)')).status, 'ok');
		assert.deepEqual(director.collective('Watch')?.characters.map((c) => c.id), ['Guard1', 'Guard2']);
		assert.equal((await run('spawn(Villager, from=Well, group=Watch)')).status, 'ok');
		assert.equal(director.character('Villager1')?.collective?.id, 'Watch');
		{ const patrol = await run('spawn(Guard, count=2, from=Well, group=Patrol) ; command(who=units.filter("Patrol"), arc=say("Up"))'); assert.equal(patrol.status, 'ok', reason(patrol)); }
		const gamemaster = director.gamemaster('Gamemaster')!;
		assert.match(gamemaster.promptSection(gamemaster.mind), /\| Villager1 \| [^|]*in Watch \|/, 'its table names each one\'s group');
		assert.match(reason(await run('spawn(Guard, from=Well, group=Mira)')), /Mira is no group: give a new group a name of its own/);
		assert.equal((await run('spawn(Guard, from=Well, group=Horde) && spawn(Unicorn, from=Well)')).status, 'failed');
		assert.equal(director.collective('Horde'), undefined);
		const again = await meadow(JSON.parse(JSON.stringify(director.toJSON())) as DirectorJSON);
		assert.deepEqual(again.director.collective('Watch')?.characters.map((c) => c.id), ['Guard1', 'Guard2', 'Villager1']);
	});

	it('tunes how often minds rethink: one mind alone, a collective by one of its characters, then all, and back to default', async () => {
		const { director, run } = await meadow();
		director.withMind({ rethinkingThreshold: 0.25 }).addCollective('Hive', { characters: { Tom: {}, Ann: {} } });
		const every = (id:string):number | undefined => director.queue.rethinkSeconds(id);
		assert.equal((await run('tune(rethink, to=30s, for=Mira)')).status, 'ok');
		assert.equal((await run('tune(rethink, to=never, for=Tom)')).status, 'ok');
		assert.deepEqual([every('Mira'), every('Hive'), every('Gamemaster')], [30, undefined, 3]);
		const row = ():string | undefined => director.getDials()!.promptPart(director.gamemaster('Gamemaster')!.mind)?.section?.split('\n').find((line) => line.startsWith('- rethink'));
		assert.match(row() ?? '', /^- rethink: every 3s, .*; for= one alone \(Mira every 30s, Hive never\)$/);
		assert.equal((await run('tune(rethink, to=2min)')).status, 'ok');
		assert.deepEqual([every('Mira'), every('Hive'), every('Gamemaster')], [120, 120, 120], 'for all, each one\'s own gone');
		assert.match(row() ?? '', /^- rethink: every 120s, .*; for= one alone$/);
		assert.equal((await run('tune(rethink, to=default)')).status, 'ok');
		assert.deepEqual([every('Mira'), every('Hive')], [3, 3]);
	});

	it('spawns characters that never rethink unless their kind says how often, and a tune for all overrides both', async () => {
		const { director, run } = await meadow(undefined, { kinds: { Sentry: { type: 'character', mind: { rethinkInterval: 10 } } } });
		director.withMind({ rethinkingThreshold: 0.25 });
		assert.equal((await run('spawn(Villager, as=Tam, in=Field) ; spawn(Sentry, as=Pell, in=Field)')).status, 'ok');
		const every = (id:string):number | undefined => director.queue.rethinkSeconds(id);
		assert.deepEqual([every('Tam'), every('Pell'), every('Mira')], [undefined, 10, 3]);
		assert.equal((await run('tune(rethink, to=30s)')).status, 'ok');
		assert.deepEqual([every('Tam'), every('Pell'), every('Mira')], [30, 30, 30]);
	});

	it('refuses a rethink pace out of bounds, for= on a dial for all, and for= on one with no mind', async () => {
		const { run } = await meadow();
		assert.match(reason(await run('tune(rethink, to=1s)')), /rethink takes 3s to 3600s, never or default/);
		assert.match(reason(await run('tune(rethink, to=2h)')), /rethink takes 3s to 3600s/);
		assert.match(reason(await run('tune(wolf_hp, to=20, for=Mira)')), /wolf_hp is one for all: leave for= out/);
		assert.match(reason(await run('tune(rethink, to=30, for=Player)')), /Player has no mind/);
	});

	it('keeps the rethink pace for all and each mind\'s own through a save', async () => {
		const { director, run } = await meadow();
		await run('tune(rethink, to=60, for=Mira)\ntune(rethink, to=10)\ntune(rethink, to=never, for=Mira)');
		const save = JSON.parse(JSON.stringify(director.toJSON())) as DirectorJSON;
		assert.deepEqual((save.features!.worldbuilding as unknown as WorldbuildingJSON).steps.map((s) => s.args.for ?? 'all'), ['all', 'Mira']);
		const again = await meadow(save);
		assert.deepEqual([again.director.mindDefaults.rethinkInterval, again.director.character('Mira')!.mind!.settings.rethinkInterval], [10, 0]);
	});

	it('puts the game\'s own rethink pace back on loading a save from before a tune for all', async () => {
		const { director, run } = await meadow();
		director.withMind({ rethinkInterval: 20 });
		const before = JSON.parse(JSON.stringify(director.toJSON())) as DirectorJSON;
		await run('tune(rethink, to=never)');
		assert.deepEqual(director.toJSON().features?.dials, { rethink: 0 });
		director.load(before);
		assert.equal(director.mindDefaults.rethinkInterval, 20);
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

	it('furnishes and clears places through the host, each one journaled step, replayed on load and taken back with its chain', async () => {
		const { director, run, craft } = await meadow();
		assert.equal((await run('clear(Hall)')).status, 'ok');
		assert.deepEqual(craft.furnished.get('Hall')?.only, []);
		assert.equal((await run('furnish([Keep, Hall], part=inside) && clear([Keep, Hall], except=[Bed])')).status, 'ok');
		assert.deepEqual([...craft.furnished].map(([place, { part, only }]) => [place, part, only]), [['Hall', 'inside', ['Bed']], ['Keep', 'inside', ['Bed']]]);
		assert.match(reason(await run('furnish(Mill)')), /no place Mill/);
		assert.match(reason(await run('clear(Mill)')), /no place Mill/);
		const again = await meadow(director.toJSON());
		assert.deepEqual(again.craft.furnished, craft.furnished);
		await run('furnish(Field) && remove(Nothing)');
		assert.equal(craft.furnished.has('Field'), false, 'its chain failed');
		director.getWorldbuilding()!.markUndo();
		await run('furnish(Hall)');
		assert.equal(craft.furnished.get('Hall')?.only, undefined, 'laid out anew, every kind back');
		director.getWorldbuilding()!.undo();
		assert.deepEqual(craft.furnished.get('Hall')?.only, ['Bed']);
	});

	it('saves the journal folded and replays it into a fresh world, its characters with it', async () => {
		const { director, run } = await meadow();
		await run('spawn(Bench, from=Well, toward=north, distance=2)\nspawn(Chest, from=Well)\nremove(Chest1)\ntune(wolf_hp, to=20)\ntune(wolf_hp, to=30)\nspawn(Villager, from=Well)');
		const save = director.toJSON();
		assert.deepEqual((save.features!.worldbuilding as unknown as WorldbuildingJSON).steps.map((s) => s.verb), ['spawn', 'tune', 'spawn']);
		const again = await meadow(save);
		assert.deepEqual([again.at('Bench1'), again.world.find('Chest1'), dial(again.director, 'wolf_hp')], [[0, -2], undefined, 30]);
		assert.ok(again.director.character('Villager1')?.mind, 'the spawned villager is back with its mind');
		assert.equal(again.world.find('Villager1'), 'Villager1');
		// Chest1 was taken away before the save: a new chest is Chest2, so no memory of the old one passes to it.
		await again.run('spawn(Chest, from=Well)');
		assert.equal(again.world.find('Chest2'), 'Chest2');
		assert.equal(again.world.find('Chest1'), undefined);
	});

	it('replays a build handed to a director already wired at once, but the steps of a maker it lacks', async () => {
		const { director, run } = await meadow();
		await run('spawn(Bench, from=Well)\ntune(wolf_hp, to=30)\ntune(guards, to=4)\nspawn(Villager, from=Well)');
		const build = director.getWorldbuilding()!.toJSON();
		build.steps.find((step) => step.args.dial === 'guards')!.by = 'Absent';
		const again = await meadow();
		again.director.characters();
		again.director.getWorldbuilding()!.replay(build);
		assert.deepEqual([again.world.find('Bench1'), dial(again.director, 'wolf_hp'), dial(again.director, 'guards'), again.world.find('Villager1')], ['Bench1', 30, 2, 'Villager1']);
		assert.ok(again.director.character('Villager1')?.mind, 'the spawned villager is wired with its mind');
		assert.equal(again.journal().length, 4, 'the absent maker\'s step stays');
	});

	it('logs a replayed step its verb turns down, and keeps it in the journal', async () => {
		const { director, run } = await meadow();
		await run('tune(wolf_hp, to=30)');
		const save = director.toJSON();
		const build = save.features!.worldbuilding as unknown as WorldbuildingJSON;
		build.steps[0]!.args.to = '999';
		const logged:string[] = [];
		const again = await meadow();
		again.director.onLog((entry) => logged.push(entry.message));
		again.director.load(save);
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(dial(again.director, 'wolf_hp'), 40);
		assert.ok(logged.some((line) => /replaying Gamemaster's set wolf_hp to 30 failed: wolf_hp takes/.test(line)), logged.join('\n'));
		assert.equal(again.journal().length, 1);
	});

	it('makes no change a feature refuses, and journals none', async () => {
		/** Refuses every change. */
		class Veto extends Feature<string> {
			public override refusesChange():string {
				return 'vetoed';
			}
		}
		const { director, run, journal } = await meadow();
		director.addFeature(new Veto());
		const result = await run('tune(wolf_hp, to=30)');
		assert.deepEqual([result.status, reason(result), dial(director, 'wolf_hp'), journal().length], ['failed', 'vetoed', 40, 0]);
	});

	it('journals once what another feature makes after a wait, replayed or live, though one is made while a replay waits', async () => {
		/** Raises a banner a beat after it is asked, as a maker that awaits its work. */
		class Banners extends Feature<string> {
			public readonly raised:string[] = [];
			public override install():void {
				this.director.withVerbs((v) => v.add('raise', { args: { banner: 'string' }, help: 'raise a banner', channels: Channel.None, handler: async (call) => {
					await new Promise((resolve) => setImmediate(resolve));
					const banner = String(call.args.banner);
					return this.reportChange(call, () => {
						this.raised.push(banner);
						return { ok: true, undo: () => this.raised.splice(this.raised.indexOf(banner), 1) };
					}, { act: `raised ${banner}` });
				} }));
			}
		}
		const build = async (save?:DirectorJSON) => {
			const banners = new Banners();
			const world = alsoFinding(new SceneWorld({ me: { id: 'Player' }, goal: 'none', things: {} }), 'Gamemaster');
			const director = await new ArcDirector<string>()
				.addFake()
				.withVerbs((v) => v.addStock().addStockGamemaster())
				.addFeature(banners)
				.withWorldbuilding(new SceneWorldbuilding(world, { places: [], kinds: {} }), {})
				.withWorld(world)
				.addGamemaster('Gamemaster', { kit: { verbs: ['raise'] } })
				.connect();
			const run = (text:string):Promise<ArcResult> => director.gamemaster('Gamemaster')!.enact(parseArcText(text, director.verbs));
			if (save) {
				director.load(save);
			}
			return { director, banners, run, verbs: () => director.getWorldbuilding()!.journal.map((step) => `${step.verb} ${String(step.args.banner)}`) };
		};
		const first = await build();
		assert.equal((await first.run('raise(banner=Red)')).status, 'ok');
		const again = await build(first.director.toJSON());
		const live = again.run('raise(banner=Blue)');
		await live;
		await new Promise((resolve) => setImmediate(resolve));
		assert.deepEqual([again.banners.raised, again.verbs()], [['Red', 'Blue'], ['raise Red', 'raise Blue']]);
	});

	for (const steps of ['spawn(Villager, from=Well)\nspawn(Guard, from=Well)', 'spawn(Villager, from=Well)\ntune(wolf_hp, to=30)\nspawn(Guard, from=Well)\ntune(rethink, to=never, for=Guard1)']) {
		it(`gives a save's spawned characters their bodies before any feature meets them, its steps in order (${steps.includes('tune') ? 'a gamemaster\'s among them' : 'all its own'})`, async () => {
			/** Notes each hook it is asked for a spawned character while it has no body, and each change made, in order. */
			class Witness extends Feature<string> {
				public readonly early:string[] = [];
				public readonly made:string[] = [];
				public find:(id:string)=>unknown = () => undefined;
				private note(hook:string, id:string):void {
					if (/^(Villager|Guard)\d/.test(id) && this.find(id) === undefined) {
						this.early.push(`${hook} ${id}`);
					}
				}
				public readonly met:string[] = [];
				public override runnerAdded(runner:{ id:string }):void {
					this.met.push(runner.id);
					this.note('added', runner.id);
				}
				public override watchKernels(runner:{ id:string }):undefined {
					this.note('kernels', runner.id);
					return undefined;
				}
				public override changeMade(call:unknown, change:{ act:string }):void {
					this.made.push(change.act);
				}
			}
			const first = await meadow();
			first.director.addCollective('Watch', { characters: {} });
			await first.run(steps);
			first.director.character('Guard1')!.collective = first.director.collective('Watch');
			const save = JSON.parse(JSON.stringify(first.director.toJSON())) as DirectorJSON;
			const again = await meadow();
			const witness = new Witness();
			witness.find = (id) => again.world.find(id);
			again.director.addFeature(witness).addCollective('Watch', { characters: {} });
			const spawn = again.craft.spawn.bind(again.craft);
			again.craft.spawn = (kind, id, ...rest) => {
				witness.made.push(`spawn ${id}`);
				return spawn(kind, id, ...rest);
			};
			again.director.load(save);
			assert.equal(again.director.character('Guard1')?.collective?.id, 'Watch');
			assert.deepEqual(witness.early, []);
			assert.deepEqual(witness.made, steps.includes('tune') ? ['spawn Villager1', 'set wolf_hp to 30', 'spawn Guard1', 'set rethink to never for Guard1'] : ['spawn Villager1', 'spawn Guard1']);
			assert.deepEqual([again.world.find('Villager1'), again.world.find('Guard1')], ['Villager1', 'Guard1']);
			assert.deepEqual(witness.met.slice(4), ['Player', 'Mira', 'Villager1', 'Guard1', 'Watch', 'Gamemaster']);
		});
	}

	it('never has a feature meet a character the journal of a save took away', async () => {
		class Witness extends Feature<string> {
			public readonly heard:string[] = [];
			public override runnerAdded(runner:{ id:string }):void {
				this.heard.push(`added ${runner.id}`);
			}
			public override runnerRemoved(runner:{ id:string }):void {
				this.heard.push(`removed ${runner.id}`);
			}
		}
		const first = await meadow();
		const done = await first.run('tune(wolf_hp, to=30)');
		assert.equal(done.status, 'ok', reason(done));
		const save = JSON.parse(JSON.stringify(first.director.toJSON())) as DirectorJSON;
		(save.features!.worldbuilding as unknown as WorldbuildingJSON).steps.push({ verb: 'remove', args: { thing: 'Player' }, seed: 0, serial: 99 });
		const again = await meadow();
		const witness = new Witness();
		again.director.addFeature(witness);
		witness.heard.length = 0;
		again.director.load(save);
		assert.equal(again.director.character('Player'), undefined);
		assert.deepEqual(witness.heard.filter((line) => line.startsWith('added')), ['added Mira', 'added Gamemaster']);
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
		const world = alsoFinding(new SceneWorld({ me: { id: 'Player' }, goal: 'none', things: { Well: { away: 0, side: 'ahead' } } }), 'Gamemaster');
		const director = await new ArcDirector<string>()
			.addFake()
			.withVerbs((v) => v.addStock().addStockGamemaster())
			.withWorldbuilding({ getKinds: () => ({}), spawn: () => ({ ok: true }) })
			.withWorld(world)
			.addGamemaster('Gamemaster')
			.connect();
		assert.deepEqual(['spawn', 'move', 'dig', 'tune', 'item'].map((verb) => director.verbs.has(verb)), [true, false, false, false, false]);
	});
});

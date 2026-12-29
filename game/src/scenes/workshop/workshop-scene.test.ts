import { Game, yawToForward, type GameObject } from '@arc-director/kindling';
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { Tiling, ArcDirector, ArcFormat, findRoute, parseArcText, pointGoal, showNamingText, type Gamemaster, type ModelProvider, type ThoughtEvent } from 'arc-director';
import { PlayerInput } from '../../characters/PlayerInput';
import { GameHost } from '../../director/adapter';
import { ArenaSim } from '../../director/ArenaSim';
import { findObject } from '../../director/names';
import { lookWorld } from '../../director/perception';
import { playerSay, playerSayCatalog, playerSlash } from '../../director/player-talk';
import { coinsOf } from '../../items/wallet';
import { parseSlash, suggestSay } from '../../ui/say-commands';
import { Seated } from '../../characters/Seated';
import { Bodiless, Companion, HumanBody, Lock, Vitals } from '../../engine/components';
import { DemoWorld } from '../../engine/demo-world';
import { spawnScene } from '../../engine/spawn-scene';
import { DemoMeshRenderer } from '../../engine/demo-mesh-renderer';
import { DirectorPulse } from '../../engine/systems';
import { Item } from '../../items/item-components';
import { captureItem } from '../../world/spawn-item';
import { listCarried } from '../../items/inventory';
import { QuestBoard } from '../../kit/furniture/QuestBoard';
import { Deposit } from '../../kit/deposits/deposits';
import { Door } from '../../kit/door/door';
import { Interior } from '../../kit/houses/interior';
import { range, uniq } from 'arc-director/utils';
import { WORKSHOP } from './workshop-scene';
import { WORKSHOP_SKILLS } from './workshop-skills';
import { questGoals } from './workshop-status';

/** The whole workshop, played with no page: its gamemaster's replies by `chat`, the player a camera or, `embodied`, in the world; `asked` holds the text of every request. */
async function workshop({ chat = () => 'pass()', embodied = false }:{ chat?:()=>string; embodied?:boolean } = {}) {
	Object.assign(globalThis, { window: { location: { search: '', pathname: '/' } } });
	// Headless: no document to draw in.
	const { document } = globalThis;
	Reflect.deleteProperty(globalThis, 'document');
	const game = new Game(new DemoWorld());
	Object.assign(globalThis, { document });
	const { world } = game;
	const scene = { ...WORKSHOP, hooks: { ...WORKSHOP.hooks, mayThink: (on:GameHost, id:string, reason:Parameters<NonNullable<NonNullable<typeof WORKSHOP.hooks>['mayThink']>>[2]) => id === 'Gamemaster' && WORKSHOP.hooks!.mayThink!(on, id, reason) } };
	const { systems } = spawnScene(world, scene);
	const host = new GameHost(world, [], [], scene);
	// A thought writes text; a request with a reply format (the landmarks' names) is no thought, and gets none, but a guard's, which lets all run.
	const asked:string[] = [];
	const director = new ArcDirector<GameObject>().addFake({ models: { main: { id: 'fake' }, local: { id: 'fake' } }, chat: async (req) => {
		asked.push(req.messages.map((message) => (typeof message.content === 'string' ? message.content : '')).join('\n'));
		const isGuard = typeof req.messages[0]?.content === 'string' && req.messages[0].content.startsWith('You check a plan');
		return { content: isGuard ? '{"steps":[{"verb":"approve_plan"}]}' : req.responseFormat ? '{}' : chat(), toolCalls: [] };
	} });
	// Its models are the fake's alone: no skills found by meaning.
	Object.assign(director, { addProvider: () => director, addLMStudio: () => director });
	host.bind(scene.direct(host, host.configure(director).withMind({ arcFormat: ArcFormat.Unconstrained })));
	systems.addComponent(DirectorPulse, { director: host });
	world.add(systems);
	if (!embodied) {
		world.playerImperceptible = true;
		world.findByID('Player')!.addComponent(Bodiless);
	}
	await director.connect();
	const gamemaster = director.gamemaster('Gamemaster') as Gamemaster<GameObject>;
	const play = async (seconds:number):Promise<void> => {
		for (let left = seconds; left > 0; left -= 0.05) {
			await new Promise((done) => setImmediate(done));
			game.tick(0.05);
		}
	};
	const run = async (text:string):Promise<string> => {
		const made = await gamemaster.enact(parseArcText(text, director.verbs));
		return made.status === 'ok' ? 'ok' : showNamingText(made.reason ?? '');
	};
	const at = (id:string):{ x:number; z:number } => findObject(world, id)!.transform.position;
	const hp = (id:string):number => findObject(world, id)!.getComponent(Vitals)!.hp;
	return { world, host, director, play, run, at, hp, asked };
}

const LAID_OUT = 'spawn(VillagerMan, as=Pell, from=Player, toward=east, distance=3)';

describe('the workshop', () => {
	after(() => Reflect.deleteProperty(globalThis, 'window'));

	it('lets its gamemaster think once each time it is spoken to, not again for a failure of its own', async () => {
		let thoughts = 0;
		const { host, play, director } = await workshop({ chat: () => `spawn(Bench, from=Nowhere${++thoughts})` });
		const ask = async (text:string):Promise<number> => {
			const before = thoughts;
			playerSay(host, text);
			await play(20);
			return thoughts - before;
		};
		assert.equal(await ask('Put a bench there.'), 1);
		assert.equal(await ask('And another one.'), 1);
		director.dispose();
	});

	it('has the gamemaster see the player in its laws, though the player is a camera no one else sees', async () => {
		const { host, run, play, director } = await workshop();
		assert.equal(await run(`${LAID_OUT} ; law(watch=isNear(Pell, Player, 9), name=met, times=1) { say("Met", to=Player) }`), 'ok');
		await play(2);
		assert.ok(host.chat.some((line) => line.text === 'Met'), host.chat.map((line) => line.text).join());
		director.dispose();
	});

	it('shows the player as a camera to no one, its gamemaster neither, though things are made from where it looks', async () => {
		const { host, run, director, world } = await workshop();
		assert.equal(await run(LAID_OUT), 'ok');
		// Pell follows the player, as a companion who sees them though no one else does.
		findObject(world, 'Pell')!.addComponent(Companion, { targetID: 'Player' });
		const player = world.findByID('Player')!;
		// Even once it has struck someone, as an unseen player who strikes is seen.
		world.playerHits.add('Pell');
		for (const id of ['Gamemaster', 'Pell']) {
			assert.ok(!director.getSight()!.lookNow(id)?.objects.some((row) => row.id === 'Player'), `${id} sees no player`);
			const others = director.evaluate(id, 'others').value;
			assert.ok(others.kind === 'list' && !others.value.some((one) => one.kind === 'entity' && one.value.id === 'Player'), `${id}'s watches find no player among the others`);
		}
		assert.equal(world.npcCanSee(player), false);
		director.dispose();
	});

	it('lets the player as a camera pay someone far off from its purse, where it stands, but make no gesture', async () => {
		const { host, run, director, world, play, at } = await workshop();
		assert.equal(await run('spawn(VillagerMan, as=Pell, from=Player, toward=east, distance=12)'), 'ok');
		const player = world.findByID('Player')!;
		const from = { x: at('Player').x, z: at('Player').z };
		playerSlash(host, parseSlash('/give 5 gold Pell')!);
		await play(5);
		assert.deepEqual([coinsOf(player), coinsOf(findObject(world, 'Pell')!)], [45, 5]);
		assert.deepEqual({ x: at('Player').x, z: at('Player').z }, { x: from.x, z: from.z }, 'it does not walk over');
		playerSlash(host, parseSlash('/emote wave')!);
		assert.match(world.hudMessage, /no body/);
		director.dispose();
	});

	it('has a hireling as its skill shows fell the nearest standing tree each time the player as a camera buys his service', async () => {
		const { host, run, director, world, play } = await workshop();
		assert.equal(await run(WORKSHOP_SKILLS.hireling.example!), 'ok');
		const felled = ():string[] => ['Oak1', 'Oak2', 'Oak3'].filter((id) => findObject(world, id)!.getComponent(Deposit)!.isSpent);
		await play(3);
		assert.deepEqual(felled(), [], 'no work unpaid');
		assert.ok(suggestSay('/offer Bram 5 gold for ', playerSayCatalog(host)).some(({ label, hint }) => label === 'Felling' && hint === 'Bram fells a tree for 5 gold'), 'his service is offered, by its text');
		playerSlash(host, parseSlash('/offer Bram 5 gold for Felling')!);
		await play(20);
		assert.deepEqual(felled(), ['Oak1']);
		playerSlash(host, parseSlash('/offer Bram 5 gold for Felling')!);
		await play(20);
		assert.deepEqual(felled(), ['Oak1', 'Oak2']);
		assert.equal(coinsOf(world.findByID('Player')!), 40, 'each job paid once');
		director.dispose();
	});

	it('has the gamemaster see trees once it asks after them, which no one else notices without the tool for one', async () => {
		const { run, play, director } = await workshop();
		assert.equal(await run(`${LAID_OUT} ; spawn(VillagerMan, as=Bram, from=Player, toward=west, distance=3, carrying={"axe":1}) ; spawn(Tree, as=Oak1, from=Player, toward=north, distance=3) ; spawn(Pillar, as=Column1, from=Player, toward=east, distance=3)`), 'ok');
		await play(0.2);
		const sight = (id:string):string => String(director.senses.all.sight(director.bodyOf(id), (director.character(id) ?? director.gamemaster(id))!.mind!));
		assert.match(sight('Gamemaster'), /^Hidden from you: .*Tree/m);
		assert.match(director.getSight()!.find(director.gamemaster('Gamemaster')!.mind, director.bodyOf('Player')!, { kind: 'Tree' }), /Oak1/);
		assert.match(sight('Gamemaster'), /Oak1/);
		assert.match(sight('Bram'), /Oak1/);
		assert.doesNotMatch(sight('Bram'), /Column1/);
		assert.doesNotMatch(sight('Pell'), /Oak1/);
		director.dispose();
	});

	it('shows the gamemaster a thing\'s controls as it shows a character, its law rows too', async () => {
		const { run, play, director } = await workshop();
		assert.equal(await run(`${LAID_OUT} ; spawn(Pillar, as=Gate, from=Player, toward=north, distance=5) ; add_control(Gate) {\n\tlaw(isNear(me, Pell, 2), name=Alarm) {\n\t\tsay("Intruder!")\n\t}\n\tbutton(Ring) {\n\t\tsay("Dong")\n\t}\n}`), 'ok');
		await play(0.2);
		const sight = (id:string):string => String(director.senses.all.sight(director.bodyOf(id), (director.character(id) ?? director.gamemaster(id))!.mind!));
		assert.match(sight('Gamemaster'), /Gate \([^)]*controls: law Alarm, Ring\)/, sight('Gamemaster'));
		assert.match(sight('Pell'), /Gate \([^)]*controls: law Alarm, Ring\)/, sight('Pell'));
		director.dispose();
	});

	it('keeps in its gamemaster\'s sight what it put controls on, however far off', async () => {
		const { run, play, director } = await workshop();
		assert.equal(await run('dig(EastField, width=8, depth=8, from=Player, toward=east, distance=24) ; spawn(Pillar, as=Gate, in=EastField) ; add_control(Gate) {\n\tlaw(isNear(me, Player, 2), name=Alarm) {\n\t\tsay("Intruder!")\n\t}\n}'), 'ok');
		await play(0.2);
		const gamemaster = director.gamemaster('Gamemaster')!;
		const sight = String(director.senses.all.sight(director.bodyOf('Player'), gamemaster.mind));
		assert.match(sight, /Gate \([^)]*controls: law Alarm\) \d+m east/, sight);
		director.dispose();
	});

	it('has monsters go for whoever comes near and is none, never the camera, and people leave each other be', async () => {
		const { run, play, hp, director } = await workshop();
		assert.equal(await run(`${LAID_OUT} ; spawn(Ghoul, from=Pell, toward=north, distance=4) ; spawn(KnightMan, as=Rolf, from=Player, toward=south, distance=3) ; spawn(RogueMan, as=Vex, by=Rolf)`), 'ok');
		const was = ['Pell', 'Player'].map(hp);
		await play(8);
		assert.ok(hp('Pell') < was[0]!, 'the ghoul hits Pell');
		assert.equal(hp('Player'), was[1]);
		assert.equal(await run('command(Rolf) { attack(Vex) }'), 'ok');
		await play(4);
		assert.equal(director.character('Rolf')!.lastResult?.status, 'failed', 'no foe of his');
		assert.equal(await run('command(Rolf) { loop { attack(Ghoul1) } }'), 'ok');
		await play(40);
		assert.ok(hp('Ghoul1') < 14, 'the knight fights it');
		director.dispose();
	});

	it('keeps a quest the player is given: its steps on the goal track, and its ending pays', async () => {
		const { host, run, play, director, world } = await workshop();
		assert.equal(await run(`spawn(MerchantMan, as=Pell, from=Player, toward=east, distance=2, carrying={"gold":50}) ; spawn(Well, as=Goal, from=Player, toward=east, distance=6) ; quest(Escort, for=Player, giver=Pell, text="Bring Pell to the Goal") {
	step("Set out with Pell", until=distance(Pell, Goal) < 4)
	ending(done, when=isNear(Pell, Goal, 2)) {
		transfer(from=Pell, to=Player, give={"gold":20})
	}
}`), 'ok');
		await play(1);
		assert.deepEqual(questGoals(host)?.left.goals.map(({ name, progress }) => [name, progress]), [['Set out with Pell', 0], ['Escort', 0]]);
		await run('command(Pell) { go_to(Goal) }');
		await play(8);
		const goals = questGoals(host)?.left.goals;
		assert.deepEqual(goals?.map(({ name, progress }) => [name, progress]), [['Set out with Pell', 1], ['Escort: done', 1]]);
		assert.equal(director.bodyOf('Player'), world.findByID('Player'));
		await play(10);
		assert.equal(questGoals(host), undefined);
		director.dispose();
	});

	it('has people of every trade: they trade, fight, take up and wield what lies there', async () => {
		const { run, play, director, world } = await workshop();
		assert.equal(await run(`${LAID_OUT} ; spawn(IronSword, as=Blade1, by=Pell) ; command(Pell) { pick_up(Blade1) && equip(Blade1) }`), 'ok');
		await play(8);
		assert.ok(listCarried(findObject(world, 'Pell')!).some((item) => item.id === 'Blade1'), 'takes it up');
		const verbs = director.character('Pell')!.activeVerbs();
		assert.deepEqual(['offer', 'attack', 'block', 'protect', 'sit', 'sleep', 'give', 'follow', 'equip'].filter((verb) => !verbs.has(verb)), []);
		director.dispose();
	});

	it('puts a guard outside a gate\'s front, no one on a wall, and a sword in the middle of a stone', async () => {
		const { run, at, director, world } = await workshop();
		assert.equal(await run('spawn(Wall, as=Ring, through=["Player.north4_west4", "Player.north4_east4", "Player.south4_east4", "Player.south4_west4", "Player.north4_west4"]) ; spawn(Gate, as=SouthGate, against=[Ring, south]) ; spawn(Gate, as=EastGate, against=[Ring, east])'), 'ok');
		assert.equal(await run('spawn(KnightMan, as=Sentry, against=[SouthGate, front]) ; spawn(KnightMan, as=Warden, against=[EastGate, front])'), 'ok');
		// Its way through is kept clear, so a guard put before it stands to one side of the opening.
		assert.ok(at('Sentry').z > at('SouthGate').z + 0.5 && Math.abs(at('Sentry').x - at('SouthGate').x) <= 1.5, 'south of the south gate, beside its way through');
		assert.ok(at('Warden').x > at('EastGate').x + 0.5, 'east of the east gate');
		const player = findObject(world, 'Player')!;
		const out = findRoute(director.world!.routes!, player, [player.transform.position.x, player.transform.position.z], pointGoal([at('SouthGate').x, at('SouthGate').z + 3], 0.5));
		assert.ok(!('blockers' in out), 'its way out runs through a gate no lock holds');
		// The gamemaster has no body, so it opens and shuts a gate from afar.
		const gate = findObject(world, 'SouthGate')!.getComponent(Door)!;
		assert.equal(await run('open(SouthGate)'), 'ok');
		assert.equal(gate.open, true);
		assert.equal(await run('close(SouthGate)'), 'ok');
		assert.equal(gate.open, false);
		assert.equal(await run('spawn(Wall, as=Edge, through=["Player.north9_west3", "Player.north9_east3"]) ; spawn(Gate, as=WoodGate, against=[Edge, front], facing=north) ; spawn(KnightMan, as=Ranger, from=WoodGate, toward=north, distance=2)'), 'ok');
		assert.match(await run('spawn(ScoutWoman, as=Archer, on=Ring)'), /no one stands on a wall: against=\[Ring, side\]/);
		// Against a side of a wall that turns, it touches the stretch facing that way (here the arm running south), not an end.
		const me = at('Player');
		assert.equal(await run('spawn(Wall, as=Bend, through=["Player.south7_east7", "Player.south7_east13", "Player.south14_east13"]) ; spawn(House, as=Lean, width=4, depth=3, against=[Bend, west])'), 'ok');
		const lean = findObject(world, 'Lean')!.getComponent(Interior)!.bounds;
		assert.ok(lean.maxX < me.x + 13 && lean.maxX > me.x + 11, 'west of the arm running south, touching it');
		assert.ok(lean.minZ > me.z + 7 && lean.maxZ < me.z + 14, 'along the arm, south of its corner');
		// A house goes beside a built wall, never over it, even when forced.
		assert.match(await run('spawn(House, as=Over, width=6, depth=5, from=Edge, distance=0, force=true)'), /a House can't stand on Edge/);
		assert.equal(await run('spawn(House, as=Beside, width=4, depth=3, from=Player, toward=east, distance=10) ; move(Beside, against=[Edge, south], force=true)'), 'ok');
		// Where a wall only steps, each cell turns, and wall would stand behind a gate.
		assert.match(await run('spawn(Wall, as=Slant, through=["Player.south6_west9", "Player.south10_west5"]) ; spawn(Gate, against=[Slant, south])'), /a Gate goes where a wall runs straight/);
		assert.equal(await run('spawn(Boulder, as=Stone, from=Player, toward=north, distance=2) ; spawn(IronSword, as=Excalibur, in=Stone)'), 'ok');
		assert.ok(Math.hypot(at('Excalibur').x - at('Stone').x, at('Excalibur').z - at('Stone').z) < 0.1, 'at its middle');
		const sword = findObject(world, 'Excalibur')!;
		assert.equal(sword.parent, findObject(world, 'Stone'));
		assert.equal(sword.getComponent(DemoMeshRenderer)!.meshID, 'Sword', 'stands in it as the model held in the hand');
		assert.equal(captureItem(sword).meshID, 'item_sword', 'taken out, the item it was');
		assert.equal(await run('move(Excalibur, from=Player, toward=south, distance=2)'), 'ok');
		assert.equal(sword.getComponent(DemoMeshRenderer)!.meshID, 'item_sword', 'lies on the ground');
		director.dispose();
	});

	it('draws the land its gamemaster laid on its map by name, as land of its kind, and tells it what a wall built over it stands in', async () => {
		const { run, director } = await workshop();
		assert.equal(await run('spawn(Pond, as=Sea, width=16, depth=16, from=Sands) ; spawn(Sand, as=Beach, shape=ring, radius=6, from=Sands) ; spawn(Meadow, as=Grass, shape=round, radius=4, from=Sands)'), 'ok');
		const look = await director.getMap()!.svgLook(director.gamemaster('Gamemaster')!.mind!, 1);
		assert.match(look!.svg, /<path id="Beach" class="sand"/);
		assert.match(look!.svg, /<path id="Grass" class="grass"/);
		assert.doesNotMatch(look!.svg, /<circle id="Beach"/);
		assert.match(look!.svg, /<rect id="Sands" class="place-name-nothing-built" x="0" y="0" width="16" height="16"\/>/, 'the scene\'s own ground, a place by its name');
		assert.equal(await run('spawn(Wall, as=SeaWall, through=["Player.north2_west7", "Player.north2"])'), 'ok');
		const seen = director.getSight()!.seenBy(director.bodyOf('Player')!, director.gamemaster('Gamemaster'))!.objects.find((o) => o.id === 'SeaWall');
		assert.equal(seen?.note, 'on water at its west end, sand at its west end, meadow at its east end, stops all', 'its gamemaster sees what the wall stands in, under it, and where, and whom it stops');
		assert.equal(await run('spawn(Wall, as=BentWall, svg="M 4 12 L 11 12 L 11 11")'), 'ok');
		const walled = (await director.getMap()!.svgLook(director.gamemaster('Gamemaster')!.mind!, 1))!.svg;
		assert.match(walled, /<path id="BentWall" class="wall" d="M 4.5 12.5 L 11.5 12.5 L 11.5 11.5"\/>/, 'a wall is drawn as the line through the middles of its cells');
		assert.doesNotMatch(walled, /<circle id="BentWall"/, 'never as a dot at its middle');
		assert.equal(await run('spawn(House, as=Home, svg=\'<rect x="4" y="7" width="6" depth="5"/>\', facing=[west], force=true)'), 'ok');
		const housed = (await director.getMap()!.svgLook(director.gamemaster('Gamemaster')!.mind!, 1))!.svg;
		assert.match(housed, /<rect id="Home" class="house" x="4" y="7" width="6" height="5"\/>/, 'a house with its walls, up to the wall it touches');
		assert.match(housed, /class="walls \(of the house\)"/);
		assert.doesNotMatch(housed, /class="fence"/, 'its walls are no fence');
		director.dispose();
	});

	it('draws a bent wall on its map through the middles of the cells it was built in, which drawn again lays the same cells, and moves the line with the wall', async () => {
		const { run, director, world } = await workshop();
		const line = async ():Promise<string | undefined> => /<path id="BentWall" class="wall" d="([^"]*)"\/>/.exec((await director.getMap()!.svgLook(director.gamemaster('Gamemaster')!.mind!, 1))!.svg)?.[1];
		const walls = ():string[] => range(16).flatMap((tz) => range(16).filter((tx) => world.terrain.tileAt({ tx, tz })?.def === 'wall').map((tx) => `${tx},${tz}`));
		assert.equal(await run('spawn(Wall, as=BentWall, svg="M 3 4 L 12 4 L 12 13")'), 'ok');
		const d = await line();
		assert.equal(d, 'M 3.5 4.5 L 12.5 4.5 L 12.5 13.5');
		const cells = walls();
		assert.equal(await run(`remove(BentWall) ; spawn(Wall, as=BentWall, svg="${d}")`), 'ok');
		assert.deepEqual(walls(), cells);
		assert.equal(await run('move(BentWall, from=BentWall, toward=south, distance=1)'), 'ok');
		assert.equal(await line(), 'M 3.5 5.5 L 12.5 5.5 L 12.5 14.5');
		director.dispose();
	});

	it('fills a drawn rect with ground, and nothing past it', async () => {
		const { run, director, world } = await workshop();
		const waters = ():string[] => range(16).flatMap((tz) => range(16).filter((tx) => world.terrain.tileAt({ tx, tz })?.def === 'water').map((tx) => `${tx},${tz}`));
		assert.equal(await run('spawn(Pond, as=Lake, svg=\'<rect x="4" y="6" width="6" height="5"/>\')'), 'ok');
		assert.deepEqual(waters(), range(6, 11).flatMap((tz) => range(4, 10).map((tx) => `${tx},${tz}`)));
		director.dispose();
	});

	it('tells its gamemaster that its land and walls are tiles', async () => {
		const { director } = await workshop();
		assert.ok(director.getWorldbuilding()!.promptPart(director.gamemaster('Gamemaster')!.mind!)!.section!.includes(Tiling.Structures));
		director.dispose();
	});

	it('puts a house by a bent wall inside its bend, outside it when asked, and never in the sea', async () => {
		const { run, director, world } = await workshop();
		assert.equal(await run(`${['north', 'south', 'east', 'west'].map((side) => `tune(beyond_${side}, to=water)`).join(' ; ')} ; spawn(Pond, as=Sea, width=16, depth=16, from=Sands) ; spawn(Sand, as=Beach, shape=round, radius=6, from=Sands)`), 'ok');
		assert.equal(await run('spawn(Wall, as=ShoreWall, svg="M 5 4 L 11 4 L 13 6 L 13 11")'), 'ok');
		assert.match(await run('spawn(House, as=Lost, width=5, depth=4, facing=[south], force=true)'), /no from=, on=, by=, under=, in= or against= says where it goes, and here it is too close to ShoreWall, so it was not placed: against=\[ShoreWall, side\] puts it touching that side$/);
		assert.equal(await run('spawn(House, as=Home, width=5, depth=4, by=ShoreWall, facing=[south])'), 'ok');
		const home = findObject(world, 'HomeDoor')!.transform.position;
		assert.ok(home.x < 13 && home.z > 4, `inside the bend, on the island: ${home.x}, ${home.z}`);
		assert.match(await run('spawn(House, as=Away, width=5, depth=4, by=[ShoreWall, outside], facing=[north])'), /in the water/);
		director.dispose();
	});

	it('puts a house against a wall touching it, though another wall joins that one', async () => {
		const { run, director, world } = await workshop();
		assert.equal(await run('spawn(Wall, as=NorthWall, svg="M 3 3 L 14 3") ; spawn(Wall, as=EastWall, svg="M 14 3 L 14 8")'), 'ok');
		assert.equal(await run('spawn(House, as=Home, width=6, depth=5, against=[NorthWall, south], facing=[south])'), 'ok');
		const home = world.objects.find((go) => go.getComponent(Interior) && !go.getComponent(Interior)!.room)!.getComponent(Interior)!.bounds;
		assert.ok(home.minZ < 5 && home.maxX <= 14 && home.minX >= 3, `under the north wall, by its side: ${JSON.stringify(home)}`);
		director.dispose();
	});

	it('leaves the sand at the map\'s edge, which goes on to the horizon, as it was by a house built against it, and the map its size once the house is gone', async () => {
		const { run, director, world } = await workshop();
		assert.equal(await run('spawn(House, as=Low, svg=\'<rect x="4" y="1" width="6" height="4"/>\', facing=[south])'), 'ok');
		const map = world.terrain.bounds()!;
		const edge = range(Math.round(map.maxX - map.minX)).map((i) => world.terrain.tileAtWorld(map.minX + i + 0.5, map.minZ + 0.5)?.def);
		assert.deepEqual(uniq(edge), ['sand'], edge.join());
		assert.equal(await run('remove(Low)'), 'ok');
		assert.equal(world.terrain.bounds()!.minZ, 0, 'the map its own size again');
		director.dispose();
	});

	it('builds a house in a box drawn on the map, as big as the box, and turns one down too near another where it was drawn', async () => {
		const { run, director, world } = await workshop();
		const bounds = (name:string):{ minX:number; maxX:number; minZ:number; maxZ:number } => world.objects.find((go) => go.getComponent(Interior) && !go.getComponent(Interior)!.room && findObject(world, `${name}Door`) && Math.hypot(go.transform.position.x - findObject(world, `${name}Door`)!.transform.position.x, go.transform.position.z - findObject(world, `${name}Door`)!.transform.position.z) < 5)!.getComponent(Interior)!.bounds;
		assert.equal(await run('spawn(House, as=Low, svg=\'<rect x="1" y="1" width="6" height="4"/>\', facing=[south])'), 'ok');
		assert.equal(await run('spawn(House, as=Side, svg=\'<rect x="9" y="10" width="6" height="5"/>\', facing=[east])'), 'ok');
		assert.match(await run('spawn(House, as=Near, svg=\'<rect x="1" y="7" width="5" height="4"/>\')'), /too close to Low/, 'too near another, turned down where it was drawn, not moved');
		// The cells it covers: its walls stand down the middle of the outer cells.
		const cells = ({ minX, maxX, minZ, maxZ }:{ minX:number; maxX:number; minZ:number; maxZ:number }):number[] => [Math.floor(minX), Math.ceil(maxX), Math.floor(minZ), Math.ceil(maxZ)];
		const [low, side] = [bounds('Low'), bounds('Side')];
		assert.deepEqual(cells(low), [1, 7, 1, 5], JSON.stringify(low));
		assert.deepEqual(cells(side), [9, 15, 10, 15], JSON.stringify(side));
		director.dispose();
	});

	it('puts a house against a curved wall where it touches it, never over it', async () => {
		const { run, director, world } = await workshop();
		assert.equal(await run('spawn(Wall, as=ShoreWall, svg=\'<path d="M 8.5 1.9 A 6.6 6.6 0 0 1 15.1 8.5"/>\')'), 'ok');
		assert.equal(await run('spawn(House, as=ShoreHouse, width=6, depth=5, against=[ShoreWall, west], facing=[east])'), 'ok');
		const door = findObject(world, 'ShoreHouseDoor')!.transform.position;
		assert.ok(Math.hypot(door.x - 8.5, door.z - 8.5) < 7, `inside the curve: ${door.x}, ${door.z}`);
		director.dispose();
	});

	it('puts a house inside the bend of a wall with a slanted corner, with no cell between them', async () => {
		const { run, director, world } = await workshop();
		assert.equal(await run('spawn(Wall, as=ShoreWall, svg="M 5 4 L 11 4 L 13 6 L 13 11")'), 'ok');
		assert.equal(await run('spawn(House, as=Home, width=6, depth=5, against=[ShoreWall, inside], facing=[west])'), 'ok');
		const home = world.objects.find((go) => go.getComponent(Interior) && !go.getComponent(Interior)!.room)!.getComponent(Interior)!.bounds;
		assert.equal(Math.floor(home.minZ), 5, `its north wall in the row next to the stone: ${JSON.stringify(home)}`);
		director.dispose();
	});

	it('turns down inside a straight wall: it has none', async () => {
		const { run, director } = await workshop();
		assert.equal(await run('spawn(Wall, as=Straight, svg="M 2 13 L 6 13")'), 'ok');
		assert.match(await run('spawn(Barrel, by=[Straight, inside])'), /runs straight, with no inside/);
		director.dispose();
	});

	it('turns down a house whose door would open onto a wall, and builds it turned another way', async () => {
		const { run, director } = await workshop();
		assert.equal(await run('spawn(Wall, as=ShoreWall, svg="M 5 4 L 11 4 L 13 6 L 13 11")'), 'ok');
		assert.match(await run('spawn(House, as=Home, width=6, depth=5, against=[ShoreWall, west], facing=[east])'), /its door would open onto a wall/);
		assert.equal(await run('spawn(House, as=Home, width=6, depth=5, against=[ShoreWall, west], facing=[south])'), 'ok');
		director.dispose();
	});

	it('hangs a quest board on a wall, facing the room, and says how many quests are up', async () => {
		const { run, at, director, world } = await workshop();
		assert.equal(await run('spawn(House, as=Hall, from=Player, toward=north, distance=8, width=9, depth=8, facing=south) ; spawn(QuestBoard, as=Board, in=Hall, against=north)'), 'ok');
		const board = findObject(world, 'Board')!;
		assert.ok(Math.abs(at('Board').z - findObject(world, 'Hall')!.getComponent(Interior)!.bounds.minZ) < 0.6, 'on the north wall');
		// Its back is the way its yaw looks.
		assert.ok(yawToForward(board.transform.yaw).z < -0.9, 'faces the room');
		// Moved to a wall of a house it fits in, it goes inside, against that wall.
		assert.equal(await run('spawn(Chest, as=Box, from=Player, toward=south, distance=3) ; move(Box, against=[Hall, east])'), 'ok');
		const hall = findObject(world, 'Hall')!.getComponent(Interior)!.bounds;
		assert.ok(at('Box').x < hall.maxX && at('Box').x > hall.maxX - 1.5 && at('Box').z > hall.minZ && at('Box').z < hall.maxZ, 'inside, by its east wall');
		assert.equal(await run('spawn(VillagerMan, as=Reader, against=[Board, front])'), 'ok');
		assert.ok(at('Reader').z > at('Board').z + 0.3, 'its front is in the room');
		assert.equal(await run('spawn(Chair, as=Seat, from=Player, toward=east, distance=2, facing=north)'), 'ok');
		assert.ok(yawToForward(findObject(world, 'Seat')!.transform.yaw).z > 0.9, 'its back is to the south');
		assert.equal(board.getComponent(QuestBoard)!.sense().note, 'no quests up');
		world.questsOn = () => [{ name: 'Rats', text: 'Clear the cellar' }];
		assert.equal(board.getComponent(QuestBoard)!.sense().note, '1 quest up');
		director.dispose();
	});

	it('gives each person the body its kind\'s name says, a man\'s or a woman\'s, and a receptionist what she is to do', async () => {
		const { run, director, world } = await workshop();
		assert.equal(await run('spawn(KnightWoman, as=Ada, from=Player, toward=east, distance=2) ; spawn(KnightMan, as=Bo, from=Player, toward=west, distance=2) ; spawn(ReceptionistWoman, as=Lena, from=Player, toward=south, distance=2)'), 'ok');
		assert.deepEqual(['Ada', 'Bo', 'Lena'].map((id) => findObject(world, id)!.getComponent(DemoMeshRenderer)?.meshID), ['KnightFemale', 'KnightMale', 'VillagerFemale']);
		const lena = director.character('Lena')!;
		assert.deepEqual(['say', 'offer', 'tag', 'quest', 'use', 'go_to'].filter((verb) => !lena.activeVerbs().has(verb)), []);
		assert.ok(lena.persona.memory.all().some((row) => row.pinned && row.tags.includes('duties')));
		assert.match(director.getSkills()!.recalled(lena.mind!, { query: 'a quest to post' })!.rows[0]!, /Skill, counter/);
		director.dispose();
	});

	it('has a monster leave what it drops where it falls', async () => {
		const { run, play, at, director, world } = await workshop();
		assert.equal(await run('spawn(Skeleton, as=Bones, from=Player, toward=east, distance=4) ; spawn(KnightMan, as=Rolf, from=Bones, toward=south, distance=3)'), 'ok');
		assert.equal(await run('command(Rolf) { loop { attack(Bones) } }'), 'ok');
		await play(40);
		const shard = world.objects.find((go) => go.getComponent(Item)?.defID === 'bone_shard');
		assert.ok(shard && Math.hypot(shard.transform.position.x - at('Bones').x, shard.transform.position.z - at('Bones').z) < 1.5);
		director.dispose();
	});

	it('builds the guild skill\'s guild whole: hall, counter, board with a quest up, and the woman at the counter', async () => {
		const { run, at, director, world } = await workshop();
		assert.equal(await run(WORKSHOP_SKILLS.guild!.example!), 'ok');
		const { minX, maxX, minZ, maxZ } = findObject(world, 'Guildhall')!.getComponent(Interior)!.bounds;
		for (const id of ['GuildBoard', 'Counter', 'Lena', 'Thief1', 'Thief2']) {
			const { x, z } = at(id);
			assert.ok(x > minX - 0.1 && x < maxX && z > minZ && z < maxZ, `${id} in the hall`);
		}
		assert.deepEqual(world.questsOn('GuildBoard').map(({ name }) => name), ['FreshApple']);
		assert.ok(director.character('Lena')!.tags.includes('NightGuild'));
		director.dispose();
	});
	it('tries a weapon the gamemaster makes in the arena before it is made, in Red\'s hand, its effects building as they would in the game', async (t) => {
		// The arena's knights think with fake models too: one blow at a time.
		const addProvider = ArcDirector.prototype.addProvider;
		t.mock.method(ArcDirector.prototype, 'addProvider', function(this:ArcDirector, provider:ModelProvider) {
			return provider.name === 'fake'
				? addProvider.call(this, provider)
				: this.addFake({ models: { main: { id: 'fake' }, local: { id: 'fake' } }, chat: () => ({ content: '{"steps":[{"verb":"attack"}]}', toolCalls: [] }) });
		});
		const stage = ArenaSim.prototype.stage;
		const staged:unknown[] = [];
		const lit:boolean[] = [];
		t.mock.method(ArenaSim.prototype, 'stage', async function(this:ArenaSim, template:string, setup:unknown, seed:number) {
			staged.push(setup);
			const staging = await stage.call(this, template, setup, seed);
			const { dispose } = staging;
			staging.dispose = () => {
				lit.push(staging.director.world?.find('Campfire1') !== undefined);
				dispose?.();
			};
			return staging;
		});
		let replies = 0;
		const { host, play, director } = await workshop({ chat: () => (++replies === 1 ? 'item(FlameSword, like=IronSword) {\n\teffect(attack) {\n\t\thurt(target, 2)\n\t\tspawn(Campfire, by=target)\n\t}\n}' : 'pass()') });
		const ended = new Promise<ThoughtEvent>((done) => director.onThought((event) => event.kind === 'end' && event.who === 'Gamemaster' && done(event)));
		playerSay(host, 'Make me a flaming sword.');
		await Promise.race([ended, play(600)]);
		assert.deepEqual(staged.map((setup) => (setup as { name:string; like?:string }).name + ' like ' + (setup as { like?:string }).like), ['FlameSword like IronSword', 'FlameSword like IronSword', 'FlameSword like IronSword']);
		assert.ok(lit.some(Boolean), 'a blow lights a campfire by its target');
		director.dispose();
	});
	it('runs an item\'s use effect once its eater has eaten it', async () => {
		const { run, director, play, world } = await workshop({ embodied: true });
		assert.equal(await run('item(SwordApple, like=Apple, help="eat it") { effect(use) { spawn(IronSword, as=Gift, from=me) } } ; spawn(SwordApple, as=Snack, from=Player, toward=north, distance=1)'), 'ok');
		const eaten = director.character('Player')!.obey(parseArcText('pick_up(Snack) ; use(item=Snack)', director.verbs));
		await Promise.race([eaten, play(12)]);
		await play(1);
		assert.deepEqual(listCarried(world.findByID('Player')!).map((item) => item.id), [], 'the apple is eaten');
		assert.ok(findObject(world, 'Gift'), 'and its effect made the sword');
		director.dispose();
	});
	it('tells its guard whose ground a reply would reshape, the ground as it was while it reads', async () => {
		let replies = 0;
		const { host, play, director, world, asked } = await workshop({ embodied: true, chat: () => (++replies === 1 ? 'spawn(Pond, as=Lake, width=6, depth=6, from=Player)' : 'pass()') });
		const under = ():string | undefined => world.terrain.tileAtWorld(world.findByID('Player')!.transform.position.x, world.findByID('Player')!.transform.position.z)?.def;
		const was = under();
		// Read as the guard starts: once it approves, the lake is made.
		const guarded = new Promise<string | undefined>((done) => director.onThought((event) => event.kind === 'start' && event.why === 'Which parts may not run?' && done(under())));
		playerSay(host, 'Make a lake here.');
		const read = await Promise.race([guarded, play(60).then(() => 'never guarded')]);
		await play(1);
		assert.ok(asked.some((text) => /part1\.arc reshapes the ground under Player, from \w+ to water/.test(text)), asked.filter((text) => text.includes('Tried first')).join('\n---\n') || 'no guard case');
		assert.equal(read, was, 'the ground the reply was tried on is as it was while the guard reads');
		director.dispose();
	});
	it('tells its guard nothing of ground that only comes to look different', async () => {
		let replies = 0;
		const { host, play, director, asked } = await workshop({ embodied: true, chat: () => (++replies === 1 ? 'spawn(Sand, as=Patch, width=4, depth=4, from=Player)' : 'pass()') });
		const guarded = new Promise<void>((done) => director.onThought((event) => event.kind === 'start' && event.why === 'Which parts may not run?' && done()));
		playerSay(host, 'Sand where I stand.');
		await Promise.race([guarded, play(60)]);
		await play(1);
		assert.ok(asked.some((text) => text.includes('Which parts may not run?')), 'the guard read the reply');
		assert.ok(!asked.some((text) => text.includes('reshapes the ground')), 'sand is no other shape than grass');
		director.dispose();
	});
	it('puts what is made in someone in what they carry, and on someone in a free hand, else in what they carry, else at their feet', async () => {
		const { run, director, world } = await workshop({ embodied: true });
		const player = world.findByID('Player')!;
		assert.equal(await run('spawn(IronSword, as=Spare, in=Player)'), 'ok');
		assert.deepEqual(listCarried(player).map((item) => item.id), ['Spare']);
		assert.equal(await run('spawn(IronSword, as=Blade, on=Player)'), 'ok');
		assert.equal(player.getComponent(HumanBody)!.slots['hands.right.held'] && (player.getComponent(HumanBody)!.slots['hands.right.held'] as { id?:string }).id, 'Blade');
		assert.equal(findObject(world, 'Blade'), undefined, 'not left on the ground');
		assert.equal(await run('spawn(IronSword, as=Other, on=Player)'), 'ok', 'into the free hand');
		assert.equal(await run('spawn(IronSword, as=Third, on=Player) ; spawn(Apple, as=Snack, on=Player)'), 'ok');
		assert.deepEqual(listCarried(player).map((item) => item.id), ['Other', 'Blade', 'Spare', 'Third'], 'with no hand free, in what they carry');
		assert.ok(findObject(world, 'Snack'), 'and with no room there either, at their feet');
		assert.equal((player.getComponent(HumanBody)!.slots['hands.right.held'] as { id?:string }).id, 'Blade', 'what they held stays in hand');
		assert.equal((player.getComponent(HumanBody)!.slots['hands.left.held'] as { id?:string }).id, 'Other');
		director.dispose();
	});
	it('takes away or moves an item from someone\'s hand or pack, and puts it back there when that is undone', async () => {
		const { run, director, world } = await workshop({ embodied: true });
		const player = world.findByID('Player')!;
		const held = ():string[] => listCarried(player).map((item) => item.id);
		assert.equal(await run('spawn(IronSword, as=Blade, on=Player) ; spawn(Apple, as=Snack, in=Player)'), 'ok');
		assert.deepEqual(held(), ['Blade', 'Snack']);
		assert.match(await run('remove(Blade) && remove(Nowhere)'), /there is no Nowhere.*taken back/);
		assert.equal((player.getComponent(HumanBody)!.slots['hands.right.held'] as { id?:string }).id, 'Blade', 'back in the hand it was in');
		assert.equal(await run('remove(Snack)'), 'ok');
		assert.deepEqual(held(), ['Blade']);
		assert.equal(await run('move(Blade, from=Player, toward=north, distance=3)'), 'ok');
		assert.deepEqual(held(), []);
		const blade = findObject(world, 'Blade')!;
		assert.ok(blade.transform.position.z < player.transform.position.z - 2, 'lying 3 paces north');
		director.dispose();
	});
	it('has a person get into a cart and out, sleep in a bed for as long as asked, and a gamemaster put someone in a locked cart and take them out', async () => {
		const { run, director, world, play } = await workshop();
		assert.equal(await run('spawn(Cart, as=Wagon, from=Player, toward=east, distance=4) ; spawn(Bed, as=Cot, from=Player, toward=south, distance=4) ; spawn(VillagerMan, as=Pell, from=Player, toward=west, distance=3)'), 'ok');
		await play(1);
		const pell = director.character('Pell')!;
		const holder = ():string | undefined => director.world!.transfers!.getHolder!('Pell');
		const perform = async (verb:string, args:{ [arg:string]:string | number } = {}):Promise<string> => {
			const done = pell.perform({ verb, args });
			await play(8);
			const result = await done;
			return `${result.status} ${showNamingText(result.reason ?? '')}`;
		};
		assert.equal(await perform('enter', { target: 'Wagon' }), 'ok in Wagon');
		assert.equal(holder(), 'Wagon');
		assert.equal(await perform('leave'), 'ok out of Wagon');
		assert.equal(holder(), undefined);
		assert.equal(await perform('sleep', { target: 'Cot', seconds: 60 }), 'ok on Cot');
		const seated = findObject(world, 'Pell')!.getComponent(Seated)!;
		assert.equal(holder(), 'Cot');
		assert.ok(seated.wakeAt - world.time > 45 && seated.wakeAt - world.time <= 60, 'it wakes a minute after it lay down');
		findObject(world, 'Wagon')!.addComponent(Lock);
		assert.equal(await perform('enter', { target: 'Wagon' }), 'failed Wagon is locked');
		assert.equal(await run('move(Pell, in=Wagon)'), 'ok');
		assert.equal(holder(), 'Wagon', 'past its lock, out of the bed');
		assert.equal(await perform('go_to', { target: 'Player' }), 'failed Wagon is locked');
		assert.equal(await run('move(Pell, from=Player, toward=north, distance=3)'), 'ok');
		assert.equal(holder(), undefined);
		director.dispose();
	});
	it('reads in a watch who is in a cart, held by it, and who is in a house, within its walls', async () => {
		const { run, director, play } = await workshop();
		assert.equal(await run('spawn(Cart, as=Wagon, from=Player, toward=east, distance=4) ; spawn(House, as=Cottage, from=Player, toward=north, distance=6, width=6, depth=5, facing=south) ; spawn(VillagerMan, as=Pell, from=Player, toward=west, distance=3)'), 'ok');
		await play(1);
		const asked = ():boolean[] => ['me is inside Wagon', 'isInside(me, Cottage)'].map((watch) => director.isMet('Pell', watch));
		assert.deepEqual(asked(), [false, false]);
		assert.equal(await run('move(Pell, in=Wagon)'), 'ok');
		assert.deepEqual(asked(), [true, false]);
		assert.equal(await run('move(Pell, in=Cottage)'), 'ok');
		assert.deepEqual(asked(), [false, true]);
		director.dispose();
	});
	it('fires the effect of what the player holds when they swing it, at someone or at nothing', async () => {
		const { run, director, world, play, hp } = await workshop({ embodied: true });
		assert.equal(await run('item(Backbite, like=IronSword) {\n\teffect(attack) {\n\t\thurt(me, 3)\n\t}\n}'), 'ok');
		assert.equal(await run('spawn(Backbite, as=Biter, on=Player)'), 'ok');
		const before = hp('Player');
		world.reportStep(world.findByID('Player')!, 'attack', {});
		await play(1);
		assert.equal(hp('Player'), before - 3);
		director.dispose();
	});
	it('tells its gamemaster, looking from the player, that the player is dead, and lets it revive them', async () => {
		const { director, world, play, run, hp } = await workshop({ embodied: true });
		world.findByID('Player')!.getComponent(Vitals)!.hp = 0;
		await play(0.2);
		assert.match(String(director.senses.all.sight(director.bodyOf('Gamemaster'), director.gamemaster('Gamemaster')!.mind!)), /^From where you look, .*\bPlayer \(dead\)/m);
		assert.equal(await run('revive(Player)'), 'ok');
		assert.equal(hp('Player'), world.findByID('Player')!.getComponent(Vitals)!.maxHP, 'whole again');
		assert.match(await run('revive(Player)'), /Player has not fallen/);
		director.dispose();
	});
});

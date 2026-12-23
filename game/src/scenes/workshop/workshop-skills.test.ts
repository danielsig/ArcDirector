import { type Bounds, captureWorld, GameObject, restoreWorld, saveWorld, SIDE_OFFSETS, type TileCoord } from '@arc-director/kindling';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ArcDirector, arcSteps, arcToJSON, type Arc, type ArcResult, type DirectorJSON, type LandSurveyOptions, parseArc, parseArcText, showNamingText } from 'arc-director';
import { range, sumBy } from 'arc-director/utils';
import { Named } from '../../engine/components';
import { DemoWorld } from '../../engine/demo-world';
import { respawn } from '../../engine/game-save';
import { Container } from '../../items/item-components';
import { Chest } from '../../kit/chests/chest';
import { TILE_HEIGHT } from '../../world/constants';
import { decodeGlyphChunk } from '../../world/decode-glyph-chunk';
import type { GameHost } from '../../director/adapter';
import { DemoWorldbuilding } from '../../director/DemoWorldbuilding';
import { PlayerInput } from '../../characters/PlayerInput';
import { emoteHost } from '../../director/emote-host';
import { fightVerbs } from '../../director/fight-verbs';
import { gameWorld } from '../../director/game-world';
import { findObject } from '../../director/names';
import { DEMO_LAND } from '../../director/land-kinds';
import { lookWorld } from '../../director/perception';
import { inTalkRange, onSpoke, playerSay, talkOthers } from '../../director/player-talk';
import { Furniture, syncFurniture } from '../../kit/furniture/furniture';
import { Interior } from '../../kit/houses/interior';
import { allRoadCells } from '../../kit/houses/roads';
import { PROP_FOOTPRINT } from '../../kit/props/dressing-plan';
import { spawnRoom } from '../../world/spawn';
import { MAP_EDGES } from './map-edges';
import { WORKSHOP_CHUNKS } from './workshop-map';
import { WORKSHOP } from './workshop-scene';
import { WORKSHOP_SKILLS } from './workshop-skills';
import { WORKSHOP_TEMPLATES } from './workshop-templates';
import { tellBuilds } from './workshop-status';

/**
 * The workshop's gamemaster on its bare sand, with its kinds, templates and skills, and its land plan with `land`; what it
 * enacts of Arc text, and what that tells: `ok`, or why not.
 */
async function workshop(vantage?:string, land?:LandSurveyOptions):Promise<{ director:ArcDirector<GameObject>; craft:DemoWorldbuilding; world:DemoWorld; host:GameHost; enact:(text:string)=>Promise<ArcResult>; told:(text:string)=>Promise<string> }> {
	const world = new DemoWorld();
	WORKSHOP_CHUNKS.map(decodeGlyphChunk).forEach(({ chunk }) => world.terrain.register(chunk));
	WORKSHOP.rooms?.forEach((room) => spawnRoom(world, room));
	const host = { world, scene: WORKSHOP, hooks: {}, chat: [], speech: { enqueue: () => {} }, enactPlayer: (arc:Arc) => director.character('Player')!.enact(arc) } as unknown as GameHost;
	const craft = new DemoWorldbuilding(host, ['apple', 'loaf', 'iron_sword'], WORKSHOP_TEMPLATES);
	const director = new ArcDirector<GameObject>()
		.withVerbs((v) => v.addStock().addStockGamemaster())
		.withRPG(fightVerbs(host))
		.withQuests()
		.withDefaultKit({ verbs: ['say', 'go_to', 'wait', 'emote'] })
		.withEmotes(emoteHost(host))
		.withWorld(gameWorld(host))
		.withWorldbuilding(craft, land && { land })
		.withDials((d) => craft.addDials(d))
		.withItemBehaviors({}, craft)
		.withSkills((s) => Object.entries(WORKSHOP_SKILLS).reduce((skills, [name, skill]) => skills.add(name, skill), s))
		.withTalk({ inRange: (a, b) => inTalkRange(world, a, b), others: (id) => talkOthers(world, id), onSpoke: (utterance) => onSpoke(host, utterance), lasts: () => 0 })
		.addCharacter('Player', {})
		.addGamemaster('Gamemaster', vantage ? { vantage } : {});
	Object.assign(host, { arc: director });
	const enact = (text:string):Promise<ArcResult> => director.gamemaster('Gamemaster')!.enact(parseArcText(text, director.verbs));
	const told = async (text:string):Promise<string> => {
		const made = await enact(text);
		return made.status === 'ok' ? 'ok' : showNamingText(made.reason ?? '');
	};
	return { director, craft, world, host, enact, told };
}

/** The player, standing on the map 8.5 paces east and `z` south. */
function addPlayer(world:DemoWorld, z = 8.5):GameObject {
	const me = new GameObject('Player', 'Player');
	me.addComponent(Named, { id: 'Player' });
	me.addComponent(PlayerInput);
	me.transform.localPosition = { x: 8.5, y: 0, z };
	world.add(me);
	return me;
}

describe('workshop skills', () => {
	it('names a man or a woman in each person kind whose role does not, and says first how its body looks', async () => {
		const { craft } = await workshop();
		const kinds = craft.getKinds();
		assert.ok(['VillagerMan', 'VillagerWoman', 'MerchantMan', 'ScoutWoman', 'MageMan'].every((name) => kinds[name]?.type === 'character'));
		assert.match(kinds.KnightWoman!.help!, /^a young woman with a blond ponytail, in white plate armor; a knight/);
	});

	it('show examples the gamemaster can run, its skills\' and the map edges\': every one reads, and spawns only kinds the game has or it makes', async () => {
		const { director, craft } = await workshop(undefined, DEMO_LAND);
		const kinds = craft.getKinds();
		const examples = [...Object.entries(WORKSHOP_SKILLS).map(([name, skill]):[string, string] => [name, skill.example ?? '']), ...Object.entries(MAP_EDGES.examples)];
		for (const [name, example] of examples) {
			const arc = parseArcText(example, director.verbs);
			assert.deepEqual(parseArc(JSON.stringify(arcToJSON(arc)), director.verbs), arc, `${name}: the same in Arc JSON`);
			const made = new Set(arcSteps(arc).filter((s) => s.verb === 'item').map((s) => String(s.args.name)));
			for (const step of arcSteps(arc).filter((s) => s.verb === 'spawn')) {
				assert.ok(kinds[String(step.args.kind)] || made.has(String(step.args.kind)), `${name}: no kind ${String(step.args.kind)}`);
			}
		}
	});

	it('build as their examples say: a town by a river with a bridge on its road and a cottage in a lot, and an archer on a tower\'s top', async () => {
		const { world, enact: run } = await workshop('Player', DEMO_LAND);
		addPlayer(world);
		const town = await run(WORKSHOP_SKILLS.riverTown.example!);
		assert.equal(town.status, 'ok', showNamingText(town.reason ?? ''));
		const defs = new Set(world.terrain.chunks.flatMap((chunk) => chunk.tiles.map((tile) => tile.def)));
		assert.ok(defs.has('water') && defs.has('bridge'), [...defs].join());
		assert.ok(findObject(world, 'MillDoor'), 'the cottage, by its door');
		const tower = await run(WORKSHOP_SKILLS.tower.example!);
		assert.equal(tower.status, 'ok', showNamingText(tower.reason ?? ''));
		const archer = findObject(world, 'Archer')!.transform.position;
		assert.equal(world.terrain.tileAtWorld(archer.x, archer.z)?.height, 4, 'up on the top');
	});

	it('build walls as their example says: a paddock with a gate, and a lodge in the corner of a bent wall', async () => {
		const { director, world } = await workshop('Player');
		addPlayer(world);
		const walls = await director.gamemaster('Gamemaster')!.enact(parseArcText(WORKSHOP_SKILLS.walls.example!, director.verbs));
		assert.equal(walls.status, 'ok', showNamingText(walls.reason ?? ''));
		const [player, lodge] = [findObject(world, 'Player')!, findObject(world, 'LodgeDoor')!].map((go) => go.transform.position);
		assert.ok(lodge.z < player!.z && lodge.x > player!.x - 1, `in the corner north and east of the Player: ${lodge.x}, ${lodge.z}`);
	});

	it('build a castle as its example says: a keep of several rooms and a tower in each corner, all inside the wall', async () => {
		const { director, world } = await workshop('Player');
		addPlayer(world);
		const castle = await director.gamemaster('Gamemaster')!.enact(parseArcText(WORKSHOP_SKILLS.castle.example!, director.verbs));
		assert.equal(castle.status, 'ok', showNamingText(castle.reason ?? ''));
		const tiles = world.terrain.chunks.flatMap((chunk) => chunk.tiles.map((tile, i) => ({ tile, at: chunk.tileCoord(i % chunk.size, Math.floor(i / chunk.size)) })));
		const rooms = new Set(tiles.flatMap(({ at }) => world.terrain.roomAt(at)?.name ?? []));
		assert.deepEqual([...rooms].sort(), ['HoldArmory', 'HoldBedroom', 'HoldHall', 'HoldThroneRoom', 'HoldTower', 'HoldTower2', 'HoldTower3', 'HoldTower4']);
		const walls = tiles.filter(({ tile }) => tile.def === 'wall').map(({ at }) => at);
		const [txs, tzs] = [walls.map(({ tx }) => tx), walls.map(({ tz }) => tz)];
		for (const id of ['Hold', 'NorthwestTower', 'NortheastTower', 'SouthwestTower', 'SoutheastTower']) {
			const { x, z } = findObject(world, id)!.transform.position;
			const { tx, tz } = world.terrain.tileCoordAt(x, z);
			assert.ok(tx > Math.min(...txs) && tx < Math.max(...txs) && tz > Math.min(...tzs) && tz < Math.max(...tzs), `${id} inside the wall`);
		}
		// The keep's road runs from its door to the gate, inside the wall.
		const gate = findObject(world, 'MainGate')!.transform.position;
		const road = allRoadCells(world.terrain);
		assert.ok(road.some((c) => Math.hypot(c.x - gate.x, c.z - gate.z) <= 1.01 && c.z < gate.z), 'a road cell inside the gate');
		assert.ok(road.every((c) => c.z < gate.z), 'none outside the wall');
	});

	it('lay a land road round a castle and up to its gate, outside its wall, and refuse one into a ring of wall', async () => {
		const { director, world } = await workshop('Player', DEMO_LAND);
		addPlayer(world);
		const run = (text:string):Promise<ArcResult> => director.gamemaster('Gamemaster')!.enact(parseArcText(text, director.verbs));
		assert.equal((await run(WORKSHOP_SKILLS.castle.example!)).status, 'ok');
		assert.equal((await run('lay(road, me.south150, MainGate)')).status, 'ok');
		assert.equal((await run('lay(road, me.south150, me.north150)')).status, 'ok');
		const walls = world.terrain.chunks.flatMap((chunk) => chunk.tiles.flatMap((tile, i) => (tile.def === 'wall' ? [chunk.tileCoord(i % chunk.size, Math.floor(i / chunk.size))] : [])));
		const [txs, tzs] = [walls.map(({ tx }) => tx), walls.map(({ tz }) => tz)];
		const gate = world.terrain.tileCoordAt(findObject(world, 'MainGate')!.transform.position.x, findObject(world, 'MainGate')!.transform.position.z);
		const inside = world.terrain.chunks.flatMap((chunk) => chunk.tiles.flatMap((tile, i) => {
			const { tx, tz } = chunk.tileCoord(i % chunk.size, Math.floor(i / chunk.size));
			// The land's road is a floor at the ground's height, as the gate's own cell is.
			return tile.def === 'floor' && tile.height === 0 && !(tx === gate.tx && tz === gate.tz) && tx >= Math.min(...txs) && tx <= Math.max(...txs) && tz >= Math.min(...tzs) && tz <= Math.max(...tzs) ? [{ tx, tz }] : [];
		}));
		assert.deepEqual(inside, [], 'no road inside the castle or on its wall');
		assert.equal((await run('spawn(Wall, as=Ring, through=["me.west150_north60", "me.west150_south60", "me.west260_south60", "me.west260_north60", "me.west150_north60"])')).status, 'ok');
		const walled = await run('lay(road, me.south150, me.west205)');
		assert.match(showNamingText(walled.reason ?? ''), /no way from Player.south150 to Player.west205 round what is built/);
	});

	it('lay a road and a path up to a house a few paces off, round its wall and over the land laid there', async () => {
		const { director, world } = await workshop('Player', DEMO_LAND);
		addPlayer(world);
		const run = async (text:string):Promise<string> => {
			const done = await director.gamemaster('Gamemaster')!.enact(parseArcText(text, director.verbs));
			return done.status === 'ok' ? 'ok' : showNamingText(done.reason ?? '');
		};
		assert.equal(await run('spawn(Pond, as=Sea, width=16, depth=16, from=Sands) ; spawn(Sand, as=Beach, shape=round, radius=7, from=Sands) ; spawn(Meadow, as=Grass, shape=round, radius=5, from=Sands)'), 'ok');
		assert.equal(await run('spawn(House, as=Hut, svg="<rect x=\'5\' y=\'4\' width=\'6\' height=\'5\'/>", facing=[south])'), 'ok');
		const cells = (def:string):string[] => world.terrain.chunks.flatMap((chunk) => chunk.tiles.flatMap((tile, i) => {
			const { tx, tz } = chunk.tileCoord(i % chunk.size, Math.floor(i / chunk.size));
			return tile.def === def ? [`${tx},${tz}`] : [];
		}));
		const planks = cells('plank');
		const { x, z } = findObject(world, 'HutDoor')!.transform.position;
		const step = `${Math.floor(x)},${Math.floor(z) + 1}`;
		director.getWorldbuilding()!.markUndo();
		assert.equal(await run('lay(road, HutDoor, Player.south5)'), 'ok');
		assert.ok(cells('floor').includes(step), `paved at the door ${step}: ${cells('floor').join(' ')}`);
		assert.deepEqual(cells('plank'), planks, 'the house stands as it did');
		director.getWorldbuilding()!.undo();
		assert.deepEqual(cells('floor'), [], 'the grass is back');
		assert.equal(await run('spawn(Paving, as=Path, through=[Player.south5, HutDoor])'), 'ok');
		assert.ok(cells('floor').includes(step), `a path at the door ${step}: ${cells('floor').join(' ')}`);
		assert.deepEqual(cells('plank'), planks);
		assert.equal(await run('remove(Path) ; spawn(Paving, as=Out, through=[HutDoor, Sands])'), 'ok');
		assert.ok(cells('floor').includes(step) && cells('floor').length > 8, `from the door out to the side of the sand the house stands in the middle of: ${cells('floor').join(' ')}`);
		director.dispose();
	});

	it('are picked by what a request is most about', async () => {
		const { director } = await workshop();
		const { mind } = director.gamemaster('Gamemaster')!;
		const picked = (query:string):string | undefined => director.getSkills()!.recalled(mind!, { query })?.rows[0]?.match(/^Skill, (\w+)/)?.[1];
		const asked:{ readonly [name:string]:string } = {
			'Build me a walled town.': 'town',
			'Build a fortress!': 'castle',
			'Make a quest about escorting a merchant through a forest of monsters that attack us.': 'quest',
			'Set up an ambush.': 'monsters',
			'Make three colorful characters.': 'person',
			'Put guards at the gate.': 'guards',
			'A village by the lake': 'village',
			'Remove the trees.': 'forest',
			'Build a watchtower.': 'tower',
		};
		assert.deepEqual(Object.fromEntries(Object.keys(asked).map((text) => [text, picked(text)])), asked);
		assert.equal(picked('Make a cursed magic staff.'), undefined, 'no haunted house');
	});

	it('builds the house skill\'s house past the map\'s edge, from the middle of the sand', async () => {
		const { director, world } = await workshop();
		addPlayer(world);
		const made = await director.gamemaster('Gamemaster')!.enact(parseArcText('spawn(House, as=Cottage, from=Player, toward=north, distance=10, width=6, depth=5)\nspawn(Bed, in=Cottage, against=north)', director.verbs));
		assert.equal(made.status, 'ok', showNamingText(made.reason ?? ''));
		assert.ok(findObject(world, 'Cottage') && findObject(world, 'CottageDoor'), 'the house, on ground made past the edge');
		// The chunk made past the edge loads when someone comes near: what was built there is not made a second time.
		world.terrain.chunks.forEach((chunk) => world.terrain.load(chunk));
		assert.equal(world.objects.filter((go) => go.id === 'CottageDoor' || go.name === 'CottageDoor').length, 1, 'one door');
		// Furnished at its middle, nothing in it stands on another thing, and all stay inside.
		const furnished = await director.gamemaster('Gamemaster')!.enact(parseArcText('spawn(Table, in=Cottage)\nspawn(Chest, in=Cottage)\nspawn(Chair, in=Cottage)', director.verbs));
		assert.equal(furnished.status, 'ok', showNamingText(furnished.reason ?? ''));
		syncFurniture(world);
		const inside = findObject(world, 'Cottage')!.getComponent(Interior)!.bounds;
		// The house comes furnished by the kit's dressing too: what was put in keeps clear of that as well.
		const isIn = (x:number, z:number):boolean => x > inside.minX && x < inside.maxX && z > inside.minZ && z < inside.maxZ;
		const spots = world.terrain.plan.props.filter((spot) => isIn(spot.x, spot.z) && PROP_FOOTPRINT[spot.prop]);
		const chest = findObject(world, 'CottageChest1')!.transform.position;
		const boxes = [...spots.map((spot) => ({ name: spot.name, x: spot.x, z: spot.z, ...PROP_FOOTPRINT[spot.prop]! })), { name: 'CottageChest1', x: chest.x, z: chest.z, w: 0.7, d: 0.48 }];
		const isApart = (a:typeof boxes[number], b:typeof boxes[number]):boolean => Math.abs(a.x - b.x) * 2 >= Math.min(a.w, a.d) + Math.min(b.w, b.d) - 0.01 || Math.abs(a.z - b.z) * 2 >= Math.min(a.w, a.d) + Math.min(b.w, b.d) - 0.01;
		const put = boxes.filter((box) => box.name?.startsWith('Cottage'));
		assert.equal(put.length, 4, 'the bed put in first, and these three');
		assert.ok(put.every((a) => boxes.every((b) => a === b || isApart(a, b))), 'none on another thing');
		// Ground painted over a house stops at it and goes round it, door included: the house stays as it stands.
		const walls = world.terrain.chunks.reduce((n, chunk) => n + chunk.tiles.filter((t) => t.def === 'wood_wall').length, 0);
		const paving = await director.gamemaster('Gamemaster')!.enact(parseArcText('spawn(Paving, in=Cottage, width=10, depth=10)', director.verbs));
		assert.match(showNamingText(paving.reason ?? ''), /^made/);
		assert.equal(world.terrain.chunks.reduce((n, chunk) => n + chunk.tiles.filter((t) => t.def === 'wood_wall').length, 0), walls, 'its walls stand');
		assert.ok(findObject(world, 'CottageDoor'), 'and its door');
	});

	it('puts a house whose spot another takes at the nearest free one, the way asked first, spawned, moved or copied, and neither house is ruined', async () => {
		const { world, told: run } = await workshop('Player');
		addPlayer(world);
		const count = (def:string):number => world.terrain.chunks.flatMap((c) => c.tiles).filter((tile) => tile.def === def).length;
		const box = (id:string):Bounds => findObject(world, id)!.getComponent(Interior)!.bounds;
		const isApart = (a:Bounds, b:Bounds):boolean => a.minX > b.maxX + 1 || b.minX > a.maxX + 1 || a.minZ > b.maxZ + 1 || b.minZ > a.maxZ + 1;
		assert.equal(await run('spawn(House, as=Cottage, from=Player, toward=north, distance=5, width=7, depth=6, facing=south)'), 'ok');
		const walls = count('wood_wall');
		assert.equal(await run('spawn(House, as=Barn, from=Cottage, toward=east, distance=3)'), 'ok');
		const both = count('wood_wall');
		assert.ok(both > walls && box('Barn').minX > box('Cottage').maxX, 'east of it');
		assert.equal(await run('spawn(House, as=Shed, from=Cottage, width=4, depth=4)'), 'ok');
		assert.equal(await run('move(Barn, from=Cottage, toward=south, distance=1)'), 'ok');
		assert.ok(box('Barn').minZ > box('Cottage').maxZ, 'south of it');
		assert.equal(await run('copy(Barn, as=Twin, from=Barn)'), 'ok');
		const houses = ['Cottage', 'Barn', 'Shed', 'Twin'].map(box);
		assert.ok(houses.every((a) => houses.every((b) => a === b || isApart(a, b))), 'all apart');
		assert.equal(await run('remove(Shed) && remove(Barn) && remove(Twin)'), 'ok');
		assert.equal(count('wood_wall'), walls, 'the first as it was built');
		assert.equal(await run('move(Cottage, facing=north) && move(Cottage, facing=south)'), 'ok', 'never in its own way');
		// A pace over, it still stands on its own ground.
		const was = box('Cottage').minX;
		assert.equal(await run('move(Cottage, toward=west, distance=1)'), 'ok');
		assert.equal(box('Cottage').minX, was - 1);
		assert.equal(await run('spawn(Wall, as=Rampart, through=["me.north16_west12", "me.north16_east12"])'), 'ok');
		const rampart = count('wall');
		assert.equal(await run('spawn(House, as=Keep, from=Rampart)'), 'ok');
		assert.equal(count('wall'), rampart, 'no wall ruined');
	});

	it('keeps buildings apart edge to edge and off walls, a wall laid past them refused, a gate\'s way clear, lights few, and a chest by a house', async () => {
		const setUp = async () => {
			const { world, enact } = await workshop('Player');
			addPlayer(world);
			const run = async (text:string):Promise<string> => showNamingText((await enact(text)).reason ?? '');
			return { world, run, box: (id:string):Bounds => findObject(world, id)!.getComponent(Interior)!.bounds };
		};
		const gap = (a:Bounds, b:Bounds):number => Math.hypot(Math.max(a.minX - b.maxX, b.minX - a.maxX, 0), Math.max(a.minZ - b.maxZ, b.minZ - a.maxZ, 0));
		const { world, run, box } = await setUp();
		assert.match(await run('spawn(Cottage, count=8, formation=scatter, paces=6, from=Player)'), /^made Cottage1/);
		const cottages = range(8).map((i) => `Cottage${i + 1}`).filter((id) => findObject(world, id)).map(box);
		assert.ok(cottages.length >= 6, `${cottages.length} cottages`);
		// Measured inside their walls: 5 paces less the walls' half cells.
		assert.ok(cottages.every((a) => cottages.every((b) => a === b || gap(a, b) >= 4)), 'no two near');
		const stone = world.terrain.chunks.flatMap((chunk) => chunk.tiles.flatMap((tile, i) => (tile.def === 'wall' ? [world.terrain.tileCenter(chunk.tileCoord(i % chunk.size, Math.floor(i / chunk.size)))] : [])));
		assert.ok(cottages.every((a) => stone.every(({ x, z }) => gap(a, { minX: x - 0.5, maxX: x + 0.5, minZ: z - 0.5, maxZ: z + 0.5 }) >= 4)), 'none by a wall');
		assert.match(await run('spawn(Wall, through=[Cottage1.west30, Cottage1.east30])'), /^Wall: on Cottage1: a Wall can't stand on Cottage1 \(change through=\)$/);
		const other = await setUp();
		assert.equal(await other.run('spawn(Wall, as=Rampart, through=[me.north6_west5, me.north6_east5]) && spawn(Gate, as=MainGate, against=[Rampart, south])'), 'made MainGate');
		const gate = findObject(other.world, 'MainGate')!.transform.position;
		await other.run('spawn(Chest, as=Box, from=MainGate, toward=south, distance=1)');
		const chest = findObject(other.world, 'Box')!.transform.position;
		assert.ok(Math.abs(chest.x - gate.x) >= 0.85 || Math.abs(chest.z - gate.z) >= 2.7, 'out of the way through');
		assert.match(await other.run('spawn(House, as=Hut, from=MainGate, toward=south, distance=2, width=4, depth=4)'), /^made Hut/);
		assert.ok(other.box('Hut').minZ - gate.z >= 4, 'off the gate and its wall');
		assert.match(await other.run('spawn(Chest, against=[Hut, east])'), /^made/);
		assert.ok(findObject(other.world, 'Chest1')!.transform.position.x - other.box('Hut').maxX < 1.5, 'a chest stands by a house');
		assert.match(await other.run('spawn(Torch, count=6, from=Player, toward=east, distance=6)'), /2 of 6 placed, at most 2 a step/);
	});

	it('makes a second house asked for by the name of the first its next number, and takes away the one it names', async () => {
		const { world, enact: run } = await workshop();
		await run('spawn(House, as=Cottage, in=Sands, width=5, depth=4)');
		assert.equal(showNamingText((await run('spawn(House, as=Cottage, from=Cottage, toward=east, distance=10, width=5, depth=4)')).reason ?? ''), 'made Cottage2');
		assert.match(showNamingText((await run('spawn(Door, as=CottageBackDoor, against=[Cottage, back])')).reason ?? ''), /^made CottageBackDoor\b/, 'a name that holds another is free');
		const [first, second] = ['Cottage', 'Cottage2'].map((id) => findObject(world, id));
		await run('remove(Cottage)');
		assert.deepEqual([first!.world === world, second!.world === world], [false, true]);
	});

	it('moves a house it built whole, turned round, and takes it away whole: its walls, door and roof', async () => {
		const { world, enact: run } = await workshop();
		addPlayer(world);
		const doors = ():string[] => world.terrain.chunks.flatMap((c) => c.entities.filter((e) => e.def === 'door').map((e) => e.name ?? ''));
		const houses = ():string[] => world.objects.filter((go) => go.getComponent(Interior) && !go.getComponent(Interior)!.room).map((go) => go.id);
		const walls = ():number => sumBy(world.terrain.chunks, (c) => c.tiles.filter((t) => t.def === 'wood_wall').length);
		assert.equal((await run('spawn(House, as=Lodge, from=Player, toward=south, distance=4, width=6, depth=5, facing=south)')).status, 'ok');
		const built = walls();
		assert.equal((await run('move(Lodge, from=Player, toward=south, distance=4, facing=north)')).status, 'ok');
		assert.deepEqual([doors(), houses(), walls()], [['LodgeDoor'], ['Lodge'], built], 'one house, turned round');
		assert.equal((await run('remove(Lodge)')).status, 'ok');
		assert.deepEqual([doors(), houses(), walls()], [[], [], 0], 'nothing of it left');
	});

	it('puts a window and a back door in a house it built, still one house, and takes them out with it', async () => {
		const { world, enact: run } = await workshop();
		addPlayer(world);
		const count = (def:string):number => sumBy(world.terrain.chunks, (c) => c.tiles.filter((t) => t.def === def).length);
		assert.equal((await run('spawn(House, as=Lodge, from=Player, toward=south, distance=4, width=6, depth=5, facing=south)')).status, 'ok');
		const made = await run('spawn(Window, against=[Lodge, east])\nspawn(Door, as=BackDoor, against=[Lodge, back])');
		assert.equal(made.status, 'ok', showNamingText(made.reason ?? ''));
		world.terrain.chunks.forEach((chunk) => world.terrain.load(chunk));
		const doors = world.terrain.chunks.flatMap((c) => c.entities.filter((e) => e.def === 'door').map((e) => e.name));
		assert.deepEqual([count('window'), doors.sort(), world.objects.filter((go) => go.getComponent(Interior) && !go.getComponent(Interior)!.room).length], [1, ['BackDoor', 'LodgeDoor'], 1], 'a window, two doors, one house');
		// It faces out of its front door, south: its back is its north wall.
		const zOf = (name:string):number => findObject(world, name)!.transform.position.z;
		assert.ok(zOf('BackDoor') < zOf('LodgeDoor') - 3, 'the back door in the north wall');
		assert.equal((await run('remove(Lodge)')).status, 'ok');
		assert.deepEqual([count('window'), count('wood_wall'), world.terrain.chunks.flatMap((c) => c.entities.filter((e) => e.def === 'door')).length], [0, 0, 0], 'none of it left');
	});

	it('makes a campfire on the sand and people round it facing it, the fire named by its kind as the model writes it', async () => {
		const { director, world } = await workshop();
		const made = await director.gamemaster('Gamemaster')!.enact(parseArcText('spawn(Campfire, in=Sands) && spawn(VillagerMan, count=4, formation=circle, from=Campfire, paces=2, facing=Campfire)', director.verbs));
		assert.equal(made.status, 'ok', showNamingText(made.reason ?? ''));
		const fire = findObject(world, 'SandsCampfire1')!.transform.position;
		const people = world.objects.filter((go) => /^VillagerMan\d$/.test(go.id));
		assert.equal(people.length, 4);
		assert.ok(people.every((go) => Math.hypot(go.transform.position.x - fire.x, go.transform.position.z - fire.z) < 3), 'round the fire');
	});

	it('tells in the chat what it really made and what was refused, each once', async () => {
		const { host, enact: run } = await workshop();
		tellBuilds(host);
		await run('spawn(Campfire, in=Sands)');
		await run('spawn(Campfire, in=Nowhere)');
		tellBuilds(host);
		tellBuilds(host);
		assert.deepEqual(host.chat.map((line) => line.text), ['made SandsCampfire1', 'could not spawn: Campfire: there is no Nowhere (change in=)']);
	});

	it('makes an Extra: a body with no mind of its own', async () => {
		const { director, world } = await workshop();
		const made = await director.gamemaster('Gamemaster')!.enact(parseArcText('spawn(ExtraMan, as=Statue, in=Sands)', director.verbs));
		assert.equal(made.status, 'ok', showNamingText(made.reason ?? ''));
		assert.ok(findObject(world, 'Statue'), 'a body');
		assert.ok(director.character('Statue') && !director.character('Statue')!.mind, 'a character with no mind');
	});

	it('builds a tower one stands on: an archer put on it stands on its top, a stair up to it a level a cell', async () => {
		const { world, enact: run } = await workshop();
		const made = await run('spawn(Tower, as=Watch, in=Sands, facing=east)\nspawn(ScoutWoman, as=Archer, on=Watch)');
		assert.equal(made.status, 'ok', showNamingText(made.reason ?? ''));
		const terrain = world.terrain;
		const archer = findObject(world, 'Archer')!.transform.position;
		const stood = terrain.tileAtWorld(archer.x, archer.z)!;
		assert.deepEqual([stood.def, stood.height, archer.y], ['floor', 4, 4 * TILE_HEIGHT], 'on the top, four levels up');
		// Down from the top: a stair cell a level lower each, each climbing toward the cell above it, to the ground.
		const sidesOf = (at:TileCoord):TileCoord[] => Object.values(SIDE_OFFSETS).map(({ tx, tz }) => ({ tx: at.tx + tx, tz: at.tz + tz }));
		const below = (at:TileCoord):TileCoord | undefined => sidesOf(at).find((side) => terrain.tileAt(side)?.climb && terrain.tileAt(side)!.height <= terrain.tileAt(at)!.height);
		const stairs:number[] = [];
		let at = terrain.tileCoordAt(archer.x, archer.z);
		for (let next = below(at); next; next = below(at)) {
			const up = SIDE_OFFSETS[terrain.climbAt(next)!];
			assert.deepEqual([next.tx + up.tx, next.tz + up.tz], [at.tx, at.tz], 'it climbs toward the cell above');
			stairs.push(terrain.tileAt(next)!.height);
			at = next;
		}
		assert.deepEqual(stairs, [4, 3, 2, 1]);
		assert.ok(sidesOf(at).some((side) => terrain.tileAt(side)?.height === 0 && !terrain.tileAt(side)!.blocked), 'its foot on the ground');
		assert.equal((await run('remove(Watch)')).status, 'ok');
		assert.equal(terrain.tileAtWorld(archer.x, archer.z)?.height, 0);
	});

	it('spawns people in a pose and has those there take one, an Extra too, which it can take away again; never the Player', async () => {
		const { director, world, enact: run } = await workshop();
		const shown = async (id:string):Promise<string[]> => {
			await new Promise((done) => setTimeout(done, 0));
			return [...director.getEmotes()!.getShown(id).values()].map((emote) => emote.action);
		};
		await run('spawn(ExtraMan, as=Dancer, in=Sands, arc={ emote(dance) })');
		assert.deepEqual(await shown('Dancer'), ['dance'], 'from the start');
		await run('spawn(ExtraMan, as=Statue, in=Sands) && spawn(VillagerMan, as=Hilde, in=Sands)');
		assert.equal((await run('command(Statue) { emote(cross_arms) }')).status, 'ok');
		assert.deepEqual(await shown('Statue'), ['cross_arms']);
		await run('command(Hilde) { emote(cross_arms) }');
		assert.deepEqual(await shown('Hilde'), ['cross_arms']);
		assert.match(showNamingText((await run('tell(Statue, "Hello")')).reason ?? ''), /no mind to tell/);
		assert.equal((await run('command(Player) { wait() }')).status, 'failed');
		assert.equal((await run('remove(Statue)')).status, 'ok');
		assert.ok(!findObject(world, 'Statue') && !director.character('Statue'));
	});

	it('builds past the edge and in the woods with the forest and every other house left standing', async () => {
		const { world, told: run } = await workshop();
		addPlayer(world);
		(['north', 'south', 'east', 'west'] as const).forEach((side) => world.terrain.setBeyond(side, 'forest'));
		const count = (def:string):number => {
			let n = 0;
			for (let x = -48; x < 64; x++) {
				for (let z = -48; z < 64; z++) {
					n += world.terrain.tileAtWorld(x + 0.5, z + 0.5)?.def === def ? 1 : 0;
				}
			}
			return n;
		};
		assert.equal(await run('spawn(House, as=Sorrow, from=Player, toward=south, distance=2, width=6, depth=6)'), 'ok');
		assert.equal(await run('spawn(House, as=Lament, from=Sorrow, toward=southeast, distance=15, width=6, depth=5)'), 'ok');
		// The house, a pace round it, and a path one cell wide: what is grass past the map's edge.
		let bare = 0;
		for (let x = 16; x < 48; x++) {
			for (let z = -16; z < 48; z++) {
				bare += world.terrain.tileAtWorld(x + 0.5, z + 0.5)?.def === 'grass' ? 1 : 0;
			}
		}
		assert.ok(bare > 0 && bare <= 8 * 7 + 16, `${bare} cells of the forest cleared`);
		const walls = count('wood_wall');
		assert.equal(await run('spawn(Woods, from=Player, toward=north, distance=15, width=20, depth=20)'), 'ok');
		assert.equal(count('wood_wall'), walls, 'no house lost a wall');
		// Trees may stand in woods.
		assert.equal(await run('spawn(Tree, count=4, formation=scatter, from=Player, toward=west, distance=14)'), 'ok');
		// A house goes where trees were planted, which come back with it gone.
		assert.equal(await run('spawn(Tree, as=Oak1, from=Player, toward=north, distance=9)'), 'ok');
		assert.ok(findObject(world, 'Oak1'));
		assert.equal(await run('spawn(House, as=Lodge, from=Player, toward=north, distance=9, width=5, depth=4)'), 'ok');
		assert.ok(!findObject(world, 'Oak1'), 'the oak is gone under the house');
		assert.equal(await run('remove(Lodge)'), 'ok');
		assert.ok(findObject(world, 'Oak1'), 'it grew back');
		// Deep in the woods past the edge.
		assert.equal(await run('spawn(House, as=Hermitage, from=Player, toward=west, distance=24, width=5, depth=5)'), 'ok');
		assert.equal(await run('move(Lament, from=Hermitage, toward=north, distance=12)'), 'ok');
		assert.equal(count('wood_wall') > walls, true);
	});

	it('moves a house with the window and the back door put in it, facing as it did, and puts it back with them when its chain fails', async () => {
		const { world, enact: run } = await workshop();
		addPlayer(world);
		const doorOf = (id:string):{ x:number; z:number } => findObject(world, id)!.transform.position;
		const windows = ():number => world.terrain.chunks.flatMap((c) => c.tiles).filter((tile) => tile.def === 'window').length;
		await run('spawn(House, as=Lodge, from=Player, toward=north, distance=4, width=7, depth=6, facing=south)');
		await run('spawn(Window, against=[Lodge, east])\nspawn(Door, as=BackDoor, against=[Lodge, north])');
		assert.equal((await run('remove(Lodge) && spawn(Bench, in=Nowhere)')).status, 'failed');
		assert.ok(findObject(world, 'Lodge') && findObject(world, 'BackDoor'), 'whole again');
		assert.equal(windows(), 1);
		assert.ok(doorOf('BackDoor').z < doorOf('LodgeDoor').z - 3);
		assert.equal((await run('move(Lodge, from=Lodge, toward=north, distance=14)')).status, 'ok');
		assert.equal(windows(), 1);
		assert.ok(doorOf('BackDoor').z < doorOf('LodgeDoor').z - 3, 'as it faced');
		const wallsAt = ():string => world.terrain.chunks.flatMap((c) => c.tiles.map((tile, i) => (['wood_wall', 'window', 'plank'].includes(tile.def) ? `${c.id}:${i}:${tile.def}` : ''))).filter(Boolean).sort().join();
		const stood = wallsAt();
		await run('move(Lodge, from=Lodge, toward=south, distance=9)');
		assert.notEqual(wallsAt(), stood);
		assert.equal((await run('move(Lodge, back=true, toward=east)')).status, 'ok');
		assert.equal(wallsAt(), stood, 'wall for wall where it was');
		assert.equal((await run('move(Lodge, facing=north)')).status, 'ok', 'turned where it stands');
		assert.ok(doorOf('BackDoor').z > doorOf('LodgeDoor').z + 3, 'turned with it');
		// What the kit furnishes it with is called after it, not after the Sands round it.
		assert.ok(await run('spawn(House, as=Cottage, in=Sands, width=6, depth=6)'));
		syncFurniture(world);
		assert.ok(findObject(world, 'CottageBed') ?? findObject(world, 'CottageTable') ?? findObject(world, 'CottageChair'), 'CottageBed');
	});

	it('has each window, door and gate it puts in a wall by name: seen by the gamemaster with its wall, moved, taken out and kept with its house', async () => {
		const { director, world, host, told: run } = await workshop('Player');
		const me = addPlayer(world, 12.5);
		const at = (id:string):[number, number] => [findObject(world, id)!.transform.position.x, findObject(world, id)!.transform.position.z];
		const tile = (id:string):string | undefined => world.terrain.tileAtWorld(...at(id))?.def;
		const windows = ():number => world.terrain.chunks.flatMap((c) => c.tiles).filter((t) => t.def === 'window').length;
		// The gamemaster looks from its vantage, the player; the player sees as a character.
		const gamemaster = director.gamemaster('Gamemaster')!;
		const seen = (id:string):string | undefined => lookWorld(me, '', host, undefined, gamemaster).objects.find((o) => o.id === id)?.note;
		await run('spawn(House, as=Lodge, from=Player, toward=north, distance=7, width=6, depth=5, facing=south)');
		assert.equal(await run('spawn(Window, against=[Lodge, south]) && spawn(Window, against=[Lodge, front])'), 'ok');
		const door = at('LodgeDoor');
		assert.deepEqual([at('Window1'), at('Window2')].map(([x, z]) => [x - door[0], z - door[1]]).sort((a, b) => a[0]! - b[0]!), [[-1, 0], [1, 0]], 'one on each side of the door, in its wall');
		assert.deepEqual([seen('Window1'), seen('LodgeDoor'), tile('Window1')], ['in its building\'s south wall', 'in its building\'s south wall, shut', 'window']);
		assert.ok(!lookWorld(me, '', host).objects.some((o) => o.id === 'Window1') && lookWorld(me, '', host).objects.find((o) => o.id === 'LodgeDoor')?.note === 'shut', 'a character sees neither');
		assert.equal(await run('spawn(Window, against=[Lodge, south])'), 'ok');
		assert.match(await run('spawn(Window, against=[Lodge, south])'), /Lodge has no room left for a window in its south wall: take out what is in it, or put it in another/);
		assert.equal(await run('remove(Window3) && spawn(Window, as=Pane, against=[LodgeDoor, east])'), 'ok');
		assert.equal(await run('remove(Pane)'), 'ok');
		assert.deepEqual([findObject(world, 'Window3'), findObject(world, 'Pane'), windows()], [undefined, undefined, 2]);
		const [x, z] = at('Window2');
		assert.equal(await run('move(Window2, against=[Lodge, east])'), 'ok');
		assert.deepEqual([seen('Window2'), windows(), world.terrain.tileAtWorld(x, z)?.def], ['in its building\'s east wall', 2, 'wood_wall']);
		assert.equal(await run('move(Window2, back=true)'), 'ok');
		assert.deepEqual(at('Window2'), [x, z]);
		assert.match(await run('remove(Window2) && spawn(Bench, in=Nowhere)'), /Nowhere/);
		assert.deepEqual([at('Window2'), windows()], [[x, z], 2], 'put back');
		assert.match(await run('remove(LodgeDoor)'), /LodgeDoor is the way into Lodge/);
		assert.match(await run('move(LodgeDoor, against=[Lodge, east])'), /turn it with move/);
		assert.equal(await run('move(Lodge, facing=west)'), 'ok');
		assert.deepEqual([seen('Window1'), seen('Window2'), seen('LodgeDoor'), windows()], ['in its building\'s west wall', 'in its building\'s west wall', 'in its building\'s west wall, shut', 2], 'turned with it');
		assert.equal(await run('copy(Window1, as=Pane, against=[Lodge, east])'), 'ok');
		assert.deepEqual([seen('Pane'), windows()], ['in its building\'s east wall', 3]);
		assert.equal(await run('remove(Pane)'), 'ok');
		assert.equal(await run('copy(Lodge, as=Hut, from=Lodge, toward=north, distance=20)'), 'ok');
		assert.deepEqual([windows(), tile('HutWindow1'), tile('HutWindow2')], [4, 'window', 'window']);
		assert.equal(await run('remove(Hut)'), 'ok');
		assert.deepEqual([windows(), findObject(world, 'HutWindow1')], [2, undefined]);
		assert.equal(await run('spawn(Door, as=BackDoor, against=[Lodge, back]) && remove(BackDoor)'), 'ok');
		assert.ok(!findObject(world, 'BackDoor'), 'its wall closed again');
		assert.equal(await run('remove(Lodge)'), 'ok');
		assert.deepEqual([windows(), findObject(world, 'Window1')], [0, undefined]);
		assert.equal(await run('spawn(Wall, as=Ring, through=["me.north3_west3", "me.north3_east3"]) && spawn(Gate, against=[Ring, north])'), 'ok');
		const gate = at('Gate1');
		assert.equal(await run('move(Ring, from=Ring, toward=north, distance=2)'), 'ok');
		assert.deepEqual(at('Gate1'), [gate[0], gate[1] - 2], 'with its wall');
		assert.equal(await run('remove(Gate1)'), 'ok');
		assert.equal(world.terrain.tileAtWorld(gate[0], gate[1] - 2)?.def, 'wall', 'closed again');
		assert.equal(await run('dig(NorthField, width=6, depth=6, from=Player, toward=north, distance=16)'), 'ok');
		assert.match(await run('move(NorthField, from=Player, toward=south, distance=3)'), /dug ground, which does not move/);
	});

	it('takes back all it built and then moved since it was marked: houses, walls, ground, and what is put in them', async () => {
		const tiles = (world:DemoWorld):string => world.terrain.chunks.map((c) => [c.id, c.tiles.map((tile) => tile.def).join()].join()).sort().join();
		for (const text of [
			'spawn(House, as=Hut, in=Sands, facing=south) && move(Hut, facing=west) && move(Hut, toward=south, distance=2)',
			'spawn(House, as=Hut, in=Sands, facing=south) && remove(Hut)',
			'spawn(House, as=Hut, in=Sands, facing=south) && spawn(Window, against=[Hut, south]) && move(Hut, facing=west) && move(Window1, against=[Hut, east])',
			'spawn(House, as=Hut, in=Sands, facing=south) && spawn(Door, as=Back, against=[Hut, back]) && move(Back, against=[Hut, east]) && move(Hut, toward=north, distance=2)',
			'spawn(Wall, as=Ring, through=["Sands.north3_west3", "Sands.north3_east3"]) && spawn(Gate, against=[Ring, north]) && move(Ring, toward=south, distance=2)',
			'spawn(Fence, as=Pen, through=["Sands.north3_west3", "Sands.north3_east3"]) && move(Pen, toward=south, distance=2) && move(Pen, back=true)',
			'spawn(Pond, as=Mere, in=Sands, width=3, depth=3) && move(Mere, toward=south, distance=2)',
			'spawn(Pond, as=Mere, in=Sands, shape=round, radius=3) && copy(Mere, as=Mere2, from=Sands, toward=north, distance=3) && move(Mere, toward=south, distance=2) && remove(Mere2)',
			'dig(Yard, width=5, depth=5, from=Sands, toward=north, distance=12) && spawn(House, as=Hut, in=Yard, width=4, depth=4) && move(Hut, toward=north, distance=1)',
		]) {
			const { director, world } = await workshop();
			const before = tiles(world);
			const building = director.getWorldbuilding()!;
			building.markUndo();
			const made = await director.gamemaster('Gamemaster')!.enact(parseArcText(text, director.verbs));
			assert.equal(made.status, 'ok', text + showNamingText(made.reason ?? ''));
			building.undo();
			assert.deepEqual([tiles(world) === before, world.objects.filter((go) => /^(Hut|Back|Window|Ring|Gate|Pen|Mere|Yard)/.test(go.id)).map((go) => go.id)], [true, []], text);
			assert.equal(world.terrain.chunks.flatMap((c) => c.entities.filter((e) => /door|gate/.test(e.def))).length, 0, text);
		}
	});

	it('makes a round island: sand one walks on round the grass, in the sea, replayed, and taken up whole', async () => {
		const { director, world } = await workshop();
		const run = (arc:string) => director.gamemaster('Gamemaster')!.enact(parseArcText(arc, director.verbs));
		const fresh = captureWorld(world);
		const lies = (of:DemoWorld):string => of.terrain.chunks.map((c) => c.tiles.map((tile) => tile.def).join()).join(' ');
		assert.equal((await run(WORKSHOP_SKILLS.island!.example!)).status, 'ok');
		const at = (x:number, z:number) => world.terrain.tileAtWorld(x, z);
		assert.deepEqual([at(0.5, 0.5)?.def, at(2.5, 8.5)?.def, at(8.5, 2.5)?.def, at(8.5, 8.5)?.def, at(15.5, 15.5)?.def, world.terrain.chunks.length], ['water', 'sand', 'sand', 'grass', 'water', 1]);
		assert.equal(at(2.5, 8.5)?.blocked ?? false, false);
		const stored = JSON.parse(JSON.stringify({ world: saveWorld(world, fresh), director: director.toJSON() }));
		const again = await workshop();
		restoreWorld(again.world, stored.world, (recipe) => respawn(again.world, recipe));
		assert.ok(again.director.gamemaster('Gamemaster'), 'wired, it loads at once');
		again.director.load(stored.director);
		assert.equal(lies(again.world), lies(world));
		assert.equal((await run('remove(Beach) && remove(Grass) && remove(Sea)')).status, 'ok');
		assert.equal(world.terrain.chunks.flatMap((c) => c.tiles).filter((tile) => tile.def !== 'sand').length, 0);
	});

	it('makes an oasis as its example says: a pond in grass in the middle of the map, sand between it and every edge, palms on the grass and rocks', async () => {
		const { world, enact: run } = await workshop('Player');
		addPlayer(world);
		const oasis = await run(WORKSHOP_SKILLS.oasis!.example!);
		assert.equal(oasis.status, 'ok', showNamingText(oasis.reason ?? ''));
		const at = (x:number, z:number):string | undefined => world.terrain.tileAtWorld(x, z)?.def;
		assert.deepEqual([at(8.5, 5.5), at(3.5, 8.5), at(12.5, 9.5), at(8.5, 12.5)], ['water', 'grass', 'grass', 'grass'], 'a pond with grass round it');
		const nearEdge = range(16).flatMap((a) => [0, 1, 14, 15].flatMap((b) => [[a, b], [b, a]])).filter(([x, z]) => at(x! + 0.5, z! + 0.5) !== 'sand');
		assert.deepEqual(nearEdge, [], 'two cells of sand along every edge, so nothing runs on past it');
		const palms = world.objects.filter((go) => /^Palm\d*$/.test(go.id));
		assert.equal(palms.length, 8);
		assert.ok(palms.every((palm) => at(palm.transform.position.x, palm.transform.position.z) === 'grass'), 'every palm on the grass');
		assert.equal(world.objects.filter((go) => /^OasisBoulder\d+$/.test(go.id)).length, 3, 'rocks in the oasis');
	});

	it('lays grass over the whole map as the map edges\' example says, and woods two deep along every edge', async () => {
		const { world, enact: run } = await workshop('Player');
		addPlayer(world);
		const laid = await run(MAP_EDGES.examples['A meadow ringed by woods']!);
		assert.equal(laid.status, 'ok', showNamingText(laid.reason ?? ''));
		const at = (x:number, z:number):string | undefined => world.terrain.tileAtWorld(x + 0.5, z + 0.5)?.def;
		const cells = range(16).flatMap((x) => range(16).map((z) => ({ x, z, isEdge: Math.min(x, z, 15 - x, 15 - z) < 2 })));
		assert.deepEqual(cells.filter((cell) => at(cell.x, cell.z) !== (cell.isEdge ? 'forest' : 'grass')), [], 'grass inside, woods on the edge band, no sand left');
	});

	it('picks the hireling skill for a lumberjack on grass everywhere', async () => {
		const { director } = await workshop();
		const { mind } = director.gamemaster('Gamemaster')!;
		const rows = director.getSkills()!.recalled(mind!, { query: 'Grass everywhere, woods around edges, a lumberjack at the center that chops wood for a fee I afford.' })?.rows ?? [];
		assert.equal(rows[0]?.match(/^Skill, (\w+)/)?.[1], 'hireling');
	});

	it('replays the windows put in a house, moved and taken out, into a fresh world', async () => {
		const first = await workshop();
		const run = (text:string) => first.director.gamemaster('Gamemaster')!.enact(parseArcText(text, first.director.verbs));
		await run('spawn(House, as=Lodge, in=Sands, width=6, depth=5, facing=south)');
		await run('spawn(Window, against=[Lodge, south]) && spawn(Window, against=[Lodge, east]) && spawn(Window, against=[Lodge, west])');
		await run('move(Lodge, facing=north) && move(Window2, against=[Lodge, south]) && remove(Window3)');
		const second = await workshop();
		assert.ok(second.director.gamemaster('Gamemaster'), 'wired, it loads at once');
		second.director.load(JSON.parse(JSON.stringify(first.director.toJSON())) as DirectorJSON);
		const where = ({ world }:typeof first):unknown[] => ['Window1', 'Window2', 'Window3', 'LodgeDoor'].map((id) => findObject(world, id)?.transform.position).map((p) => p && [p.x, p.z]);
		assert.deepEqual(where(second), where(first));
		assert.ok(where(first)[1] && !where(first)[2]);
	});

	it('walls the player in with a gate, runs a fence through spots, and takes away and moves what it laid whole', async () => {
		const { director, world, told: run } = await workshop('Player');
		addPlayer(world);
		const count = (def:string):number => world.terrain.chunks.flatMap((c) => c.tiles).filter((tile) => tile.def === def).length;
		const closed = ():boolean => {
			const seen = new Set<string>(['8,8']);
			const todo = [[8, 8]];
			while (todo.length) {
				const [tx, tz] = todo.pop()!;
				if (Math.hypot(tx! - 8, tz! - 8) > 6) {
					return false;
				}
				for (const [x, z] of [[tx! + 1, tz!], [tx! - 1, tz!], [tx!, tz! + 1], [tx!, tz! - 1]]) {
					if (!seen.has(`${x},${z}`) && !world.terrain.tileAt({ tx: x!, tz: z! })?.blocked) {
						seen.add(`${x},${z}`);
						todo.push([x!, z!]);
					}
				}
			}
			return true;
		};
		const before = count('wall');
		assert.match(await run('spawn(Wall, from=me, toward=north)'), /Wall: it runs from point to point/);
		assert.equal(await run('spawn(Wall, as=Ring, through=["me.north3_west3", "me.north3_east3", "me.south3_east3", "me.south3_west3", "me.north3_west3"])'), 'ok');
		assert.ok(closed(), 'all the way round');
		const ring = count('wall') - before;
		assert.equal(await run('spawn(Gate, against=[Wall, north])'), 'ok');
		assert.equal(count('wall') - before, ring - 1);
		const gate = findObject(world, 'Gate1')!.transform.position;
		assert.ok(Math.abs(gate.x - 8.5) < 1.1 && gate.z < 7, 'in the middle of the north side');
		assert.equal(await run('remove(Gate1) && remove(Ring)'), 'ok');
		assert.equal(count('wall'), before);
		assert.equal(await run('spawn(Fence, through=["Player.south3_west3", "Player.north3_west3", "Player.north3_east3", "Player.south3_east3"])'), 'ok');
		assert.ok(!closed(), 'open to the south');
		const fence = count('wood_wall');
		assert.equal(await run('move(Fence1, from=Fence1, toward=north, distance=3)'), 'ok');
		assert.equal(count('wood_wall'), fence);
		assert.equal(await run('move(Fence1, back=true)'), 'ok');
		assert.equal(await run('remove(Fence1)'), 'ok');
		assert.equal(count('wood_wall'), 0);
		const prompt = director.getWorldbuilding()!.promptPart(director.gamemaster('Gamemaster')!.mind!)!.section!;
		assert.match(prompt, /- Spot[0-9]+ \(sand\), you are here:/);
		assert.equal(await run('spawn(Fence, through=["Player.west4", "Player.north4"])'), 'ok');
		assert.ok(count('wood_wall') > 8, 'a slant, no gaps at its corners');
		assert.match(await run('spawn(Sand, as=Yard, through=["Player.west5", "Player.east5", "Player.north4"])'), /taken by Fence2: build beside it or round its end, never across it/);
		const slant = count('wood_wall');
		assert.equal(await run('spawn(Paving, as=Walk, through=["Player.west5", "Player.north5"]) && remove(Walk)'), 'ok', 'a path to walk goes round its end');
		assert.equal(count('wood_wall'), slant);
		assert.equal(await run('remove(Fence2)'), 'ok');
		assert.equal(await run('spawn(Paving, as=Yard, through=["Player.west5", "Player.east5"]) && spawn(Woods, through=["Player.north6_west4", "Player.north6_east4"])'), 'ok');
		assert.equal(await run('remove(Yard)'), 'ok');
	});

	it('makes a fence that closes a rectangle a house by its name, with a door in it, which moves and goes as one', async () => {
		const { director, world, told: run } = await workshop('Player');
		addPlayer(world);
		const count = (def:string):number => world.terrain.chunks.flatMap((c) => c.tiles).filter((tile) => tile.def === def).length;
		const houses = ():string[] => world.objects.filter((go) => go.getComponent(Interior) && !go.getComponent(Interior)!.room).map((go) => go.id);
		const ring = (n:number):string => `["me.north${n}_west${n}", "me.north${n}_east${n}", "me.south${n}_east${n}", "me.south${n}_west${n}", "me.north${n}_west${n}"]`;
		assert.equal(await run('spawn(Fence, as=Pen, through=["me.north3_west3", "me.north3_east3", "me.south3_east3"])'), 'ok');
		assert.match(await run('spawn(Door, against=[Pen, north])'), /Pen is no house's walls/);
		assert.match(await run('spawn(House, from=me, width=5, depth=5)'), /Pen stands there: a Door put against=.Pen, side. makes it a house/);
		assert.equal(await run('remove(Pen)'), 'ok');
		// A side each, meeting at the corners, as a small model draws it; taking one away leaves the corners of the rest.
		const sides = [['north3_west3', 'north3_east3'], ['north3_east3', 'south3_east3'], ['south3_east3', 'south3_west3'], ['south3_west3', 'north3_west3']];
		const drawn = sides.map(([a, b], i) => `spawn(Fence, as=Side${i}, through=["me.${a}", "me.${b}"])`);
		assert.equal(await run(drawn.join(' && ')), 'ok');
		const post = count('wood_wall');
		assert.equal(await run('remove(Side0)'), 'ok');
		assert.equal(count('wood_wall'), post - 5);
		assert.equal(await run(`${drawn[0]} && spawn(Door, against=[Fence, south])`), 'ok');
		assert.deepEqual(houses(), ['Side0'], 'one house of the four');
		assert.equal(await run('remove(Side0)'), 'ok');
		assert.deepEqual([houses(), count('wood_wall')], [[], 0]);
		assert.equal(await run(`spawn(Fence, as=Hut, through=${ring(3)})\nspawn(Bench, as=Seat, from=me, toward=north, distance=1)`), 'ok');
		const walls = count('wood_wall');
		assert.equal(await run('spawn(Door, as=HutDoor2, against=[Hut, south]) && spawn(Bench, in=Nowhere)'), 'Bench: there is no Nowhere (change in=); what the steps chained to it with && made was taken back');
		assert.deepEqual([houses(), count('wood_wall')], [[], walls], 'the fence again when its chain fails');
		assert.equal(await run('spawn(Door, against=[Hut, south])'), 'ok');
		const door = director.getWorldbuilding()!.journal.at(-1)!.args.ids as string[];
		assert.deepEqual([houses(), count('wood_wall'), !!findObject(world, door[0]!)], [['Hut'], walls - 1, true]);
		assert.ok(findObject(world, 'Seat'), 'what stood in it stays');
		assert.ok(findObject(world, door[0]!)!.transform.position.z > 11, 'in its south side');
		assert.equal(await run('spawn(Window, against=[Hut, east])'), 'ok');
		assert.equal(await run('move(Hut, facing=north)'), 'ok');
		assert.deepEqual([houses(), count('window')], [['Hut'], 1]);
		assert.ok(findObject(world, door[0]!)!.transform.position.z < 7, 'turned, its door with it');
		assert.equal(await run('remove(Hut)'), 'ok');
		assert.deepEqual([houses(), count('wood_wall'), findObject(world, door[0]!)], [[], 0, undefined]);
	});

	it('puts a gate in a fence, refuses to turn a wall, and leaves one wall over another standing', async () => {
		const { world, told: run } = await workshop('Player');
		addPlayer(world);
		const count = (def:string):number => world.terrain.chunks.flatMap((c) => c.tiles).filter((tile) => tile.def === def).length;
		// A gate in a fence takes the place of its board; with no wall there, it is turned down.
		assert.equal(await run('spawn(Fence, as=Pen, through=["me.north3_west3", "me.north3_east3"]) && spawn(Gate, as=PenGate, against=[Pen, north])'), 'ok');
		assert.equal(count('wood_wall'), 6);
		assert.equal(await run('remove(PenGate) && remove(Pen)'), 'ok');
		assert.equal(count('wood_wall'), 0);
		assert.match(await run('spawn(Gate, from=me, toward=north, distance=2)'), /a Gate goes in a wall/);
		// Laid ground has no front: turned, it is refused, never told it was.
		assert.equal(await run('spawn(Wall, as=Rampart, through=["me.north3_west3", "me.north3_east3"])'), 'ok');
		assert.match(await run('move(Rampart, facing=east)'), /Rampart has no front to turn/);
		// One over another: the first taken away, the second stands.
		const stone = count('wall');
		assert.equal(await run('spawn(Wall, as=Over, through=["me.north3_west3", "me.north3_east3"]) && remove(Rampart)'), 'ok');
		assert.equal(count('wall'), stone);
		assert.equal(await run('remove(Over)'), 'ok');
		assert.equal(count('wall'), stone - 7);
		// Across a chunk's edge, it is told where to.
		assert.equal(await run('spawn(Fence, as=Shed, through=["me.east5_north2", "me.east10_north2", "me.east10_south2", "me.east5_south2", "me.east5_north2"])'), 'ok');
		assert.match(await run('spawn(Door, against=[Shed, west])'), /Shed cannot be roofed where it is: build it \d+ west/);
	});

	it('calls the furniture of a house after it as the running game makes it, a chunk at a time, and leaves what stood there', async () => {
		const { director, world } = await workshop();
		world.terrain.loadAll();
		const run = async (text:string):Promise<void> => {
			const made = await director.gamemaster('Gamemaster')!.enact(parseArcText(text, director.verbs));
			assert.equal(made.status, 'ok', showNamingText(made.reason ?? ''));
		};
		await run('spawn(House, as=Cottage, in=Sands, width=7, depth=7)');
		await run('spawn(Bed, as=OwnBed, in=Cottage)');
		const beds = ():string[] => world.objects.filter((go) => go.getComponent(Furniture)).map((go) => go.id);
		assert.ok(beds().some((id) => /^Cottage/.test(id)) && beds().includes('OwnBed'), beds().join());
		assert.ok(!beds().some((id) => /^Sands(Bed|Chair)/.test(id)), beds().join());
	});

	it('leaves items to the world save: one carried off or eaten does not come back with the journal', async () => {
		const { director, world } = await workshop();
		assert.equal((await director.gamemaster('Gamemaster')!.enact(parseArcText('spawn(Apple, in=Sands) && spawn(Bench, as=Seat, in=Sands)', director.verbs))).status, 'ok');
		const [apple] = director.getWorldbuilding()!.journal[0]!.args.ids as string[];
		assert.ok(findObject(world, apple!)!.recipe, 'saved with the world');
		assert.equal(findObject(world, 'Seat')?.recipe, undefined);
		const again = await workshop();
		assert.ok(again.director.gamemaster('Gamemaster'), 'wired, it loads at once');
		again.director.load(director.toJSON());
		assert.equal(findObject(again.world, apple!), undefined);
		syncFurniture(again.world);
		assert.ok(findObject(again.world, 'Seat'));
	});

	it('loads a chest and a person it made as they were left: an item taken out of the chest stays out, one left in it stays in', async () => {
		const { director, world } = await workshop();
		const fresh = captureWorld(world);
		world.terrain.loadAll();
		const run = async (text:string):Promise<void> => assert.equal((await director.gamemaster('Gamemaster')!.enact(parseArcText(text, director.verbs))).status, 'ok', text);
		// One chest on the map, one on ground made past its edge, whose chunk has not loaded yet.
		await run('spawn(Chest, as=Box, in=Sands) && spawn(Apple, as=Eaten, in=Box) && spawn(Apple, as=Kept, in=Box)');
		await run('dig(Field, width=6, depth=6, from=Box, toward=north, distance=30) && spawn(Chest, as=FarBox, in=Field) && spawn(Apple, as=Far, in=FarBox)');
		await run('spawn(Loaf, as=Lying, in=Field)');
		await run('spawn(VillagerMan, as=Hilde, from=Box, toward=east, distance=2)');
		Object.assign(findObject(world, 'Hilde')!.transform.position, { x: 3, z: 4 });
		world.terrain.loadAll();
		const bagIn = (from:DemoWorld, id:string):Container => findObject(from, id)!.getComponent(Container)!;
		const held = (from:DemoWorld, id:string):string[] => bagIn(from, id).contents.map((item) => item.id);
		const box = bagIn(world, 'Box').contents;
		box.splice(box.findIndex((item) => item.id === 'Eaten'), 1);
		findObject(world, 'Box')!.getComponent(Chest)!.open = true;
		const stored = JSON.parse(JSON.stringify({ world: saveWorld(world, fresh), director: director.toJSON() }));

		const again = await workshop();
		restoreWorld(again.world, stored.world, (recipe) => respawn(again.world, recipe));
		again.world.terrain.loadAll();
		assert.ok(again.director.gamemaster('Gamemaster'), 'wired, it loads at once');
		again.director.load(stored.director);
		again.world.terrain.loadAll();
		assert.deepEqual([held(again.world, 'Box'), held(again.world, 'FarBox')], [['Kept'], ['Far']]);
		assert.equal(findObject(again.world, 'Box')!.getComponent(Chest)!.open, true);
		assert.ok(findObject(again.world, 'Lying'));
		const bodies = again.world.objects.filter((go) => go.id === 'Hilde');
		assert.deepEqual(bodies.map((go) => [go.transform.position.x, go.transform.position.z]), [[3, 4]], 'one body, where she walked');
		assert.ok(again.director.character('Hilde'));
	});

	it('makes a person like a template, with a mind and a body', async () => {
		const { director, world } = await workshop();
		const well = new GameObject('Well', 'Well');
		well.addComponent(Named, { id: 'Well' });
		well.transform.localPosition = { x: 6, y: 0, z: 6 };
		world.add(well);
		const made = await director.gamemaster('Gamemaster')!.enact(parseArcText('spawn(VillagerMan, as=Hilde, from=Well, toward=east, distance=2, like=Gossip, role=baker)', director.verbs));
		assert.equal(made.status, 'ok', String(made.reason));
		const hilde = director.character('Hilde')!;
		assert.deepEqual([hilde.persona.identity.role, hilde.persona.identity.traits], ['baker', ['chatty', 'nosy', 'warm']]);
		assert.equal(findObject(world, 'Hilde')?.transform.position.x, 8, 'her body stands where she was put');
	});

	it('takes a request said to no one past the mindless people in front, to the gamemaster, who answers in a whisper', async () => {
		const { director, world, host } = await workshop();
		addPlayer(world, 10);
		const gamemaster = director.gamemaster('Gamemaster')!;
		await gamemaster.enact(parseArcText('spawn(Campfire, in=Sands) && spawn(ExtraMan, count=6, formation=circle, from=SandsCampfire1, facing=SandsCampfire1)', director.verbs));
		const said = await gamemaster.enact(parseArcText('say("I have placed six people around the campfire.", as=whisper)', director.verbs));
		assert.equal(said.status, 'ok', showNamingText(said.reason ?? ''));
		playerSay(host, 'Make 6 chairs');
		await new Promise((done) => setTimeout(done, 0));
		assert.deepEqual(host.chat.map((line) => line.speaker), ['Gamemaster', 'Player'], 'the whisper in the chat');
		assert.equal(host.chat[1]?.to, 'Gamemaster');
		// Nor does someone who thinks, standing in front, take it; called by name they do.
		await gamemaster.enact(parseArcText('spawn(VillagerMan, as=Tom, from=Player, toward=north, distance=1)', director.verbs));
		playerSay(host, 'Make a house');
		playerSay(host, '@Tom hello there');
		await new Promise((done) => setTimeout(done, 0));
		assert.deepEqual(host.chat.filter((line) => line.speaker === 'Player').map((line) => line.to), ['Gamemaster', 'Gamemaster', 'Tom']);
	});
});

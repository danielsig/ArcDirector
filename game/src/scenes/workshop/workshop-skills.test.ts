import { GameObject } from '@arc-director/kindling';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ArcDirector, arcSteps, type Arc, parseArcText, showNamingText } from 'arc-director';
import { Named } from '../../engine/components';
import { DemoWorld } from '../../engine/demo-world';
import { decodeGlyphChunk } from '../../world/decode-glyph-chunk';
import type { GameHost } from '../../director/adapter';
import { DemoWorldbuilding } from '../../director/DemoWorldbuilding';
import { NPCInput } from '../../characters/NPCInput';
import { emoteHost } from '../../director/emote-host';
import type { CharacterCtx } from '../../director/game-types';
import { gameWorld } from '../../director/game-world';
import { findObject } from '../../director/names';
import { inTalkRange, onSpoke, playerSay, talkOthers } from '../../director/player-talk';
import { Furniture, syncFurniture } from '../../kit/furniture/furniture';
import { Interior } from '../../kit/houses/interior';
import { PROP_FOOTPRINT } from '../../kit/props/dressing-plan';
import { spawnRoom } from '../../world/spawn';
import { WORKSHOP_CHUNKS } from './workshop-map';
import { WORKSHOP } from './workshop-scene';
import { WORKSHOP_SKILLS } from './workshop-skills';
import { WORKSHOP_TEMPLATES } from './workshop-templates';
import { tellBuilds } from './workshop-status';

/** The workshop's gamemaster on a bare meadow, with its kinds, templates and skills. */
async function workshop(vantage?:string):Promise<{ director:ArcDirector<CharacterCtx, GameObject>; craft:DemoWorldbuilding; world:DemoWorld; host:GameHost }> {
	const world = new DemoWorld();
	// The workshop's own map: a meadow ringed by woods.
	WORKSHOP_CHUNKS.map(decodeGlyphChunk).forEach(({ chunk }) => world.terrain.register(chunk));
	WORKSHOP.rooms?.forEach((room) => spawnRoom(world, room));
	const host = { world, scene: WORKSHOP, hooks: {}, chat: [], speech: { enqueue: () => {} }, enactPlayer: (arc:Arc) => director.character('Player')!.enact(arc) } as unknown as GameHost;
	const craft = new DemoWorldbuilding(host, ['apple', 'loaf'], WORKSHOP_TEMPLATES);
	const director = new ArcDirector<CharacterCtx, GameObject>()
		.withVerbs((v) => v.addStock().addStockGamemaster())
		.withDefaultKit({ verbs: ['say', 'go_to', 'wait', 'emote'] })
		.withContext((id) => {
			const go = findObject(world, id);
			return go && { world, character: go, npc: go.getComponent(NPCInput)! };
		})
		.withEmotes(emoteHost(host))
		.withWorld(gameWorld(host))
		.withWorldbuilding(craft)
		.withSkills((s) => Object.entries(WORKSHOP_SKILLS).reduce((skills, [name, skill]) => skills.add(name, skill), s))
		.withTalk({ inRange: (a, b) => inTalkRange(world, a, b), others: (id) => talkOthers(world, id), onSpoke: (utterance) => onSpoke(host, utterance) })
		.addCharacter('Player', {})
		.addGamemaster('Gamemaster', vantage ? { vantage } : {});
	Object.assign(host, { arc: director });
	return { director, craft, world, host };
}

describe('workshop skills', () => {
	it('show examples the gamemaster can run: every one reads, and spawns only kinds the game has', async () => {
		const { director, craft } = await workshop();
		const kinds = craft.getKinds();
		for (const [name, skill] of Object.entries(WORKSHOP_SKILLS)) {
			const arc = parseArcText(skill.example ?? '', director.verbs);
			for (const step of arcSteps(arc).filter((s) => s.verb === 'spawn')) {
				assert.ok(kinds[String(step.args.kind)], `${name}: no kind ${String(step.args.kind)}`);
			}
		}
	});

	it('builds the house skill\'s house past the map\'s edge, as a 12B model wrote it from the middle of the meadow', async () => {
		const { director, world } = await workshop();
		const me = new GameObject('Player', 'Player');
		me.addComponent(Named, { id: 'Player' });
		me.transform.localPosition = { x: 8.5, y: 0, z: 8.5 };
		world.add(me);
		const made = await director.gamemaster('Gamemaster')!.enact(parseArcText('spawn(House, as=Cottage, from=Player, toward=north, distance=10, width=6, depth=5)\nspawn(Bed, in=Cottage, against=north)', director.verbs));
		assert.equal(made.status, 'ok', showNamingText(made.reason ?? ''));
		assert.ok(findObject(world, 'Cottage') && findObject(world, 'CottageDoor'), 'the house, on ground made past the edge');
		// The chunk made past the edge loads when someone comes near: what was built there is not made a second time.
		world.terrain.chunks.forEach((chunk) => world.terrain.load(chunk));
		assert.equal(world.objects.filter((go) => go.id === 'CottageDoor' || go.name === 'CottageDoor').length, 1, 'one door');
		// Furnished at its middle, nothing in it stands on another thing, and all stay inside.
		await director.gamemaster('Gamemaster')!.enact(parseArcText('spawn(Table, in=Cottage)\nspawn(Bed, in=Cottage)\nspawn(Chest, in=Cottage)\nspawn(Chair, in=Cottage)', director.verbs));
		syncFurniture(world);
		const inside = findObject(world, 'Cottage')!.getComponent(Interior)!.bounds;
		// The house comes furnished by the kit's dressing too: what was put in keeps clear of that as well.
		const isIn = (x:number, z:number):boolean => x > inside.minX && x < inside.maxX && z > inside.minZ && z < inside.maxZ;
		const spots = world.terrain.plan.props.filter((spot) => isIn(spot.x, spot.z) && PROP_FOOTPRINT[spot.prop]);
		const chest = findObject(world, 'CottageChest1')!.transform.position;
		const boxes = [...spots.map((spot) => ({ name: spot.name, x: spot.x, z: spot.z, ...PROP_FOOTPRINT[spot.prop]! })), { name: 'CottageChest1', x: chest.x, z: chest.z, w: 0.7, d: 0.48 }];
		const isApart = (a:typeof boxes[number], b:typeof boxes[number]):boolean => Math.abs(a.x - b.x) * 2 >= Math.min(a.w, a.d) + Math.min(b.w, b.d) - 0.01 || Math.abs(a.z - b.z) * 2 >= Math.min(a.w, a.d) + Math.min(b.w, b.d) - 0.01;
		const put = boxes.filter((box) => box.name?.startsWith('Cottage'));
		assert.equal(put.length, 5, 'the bed put in first, and these four');
		assert.ok(put.every((a) => boxes.every((b) => a === b || isApart(a, b))), 'none on another thing');
		// Nothing goes over its walls: ground painted there is turned down, by the house's name.
		const paving = await director.gamemaster('Gamemaster')!.enact(parseArcText('spawn(Paving, in=Cottage, width=10, depth=10)', director.verbs));
		assert.match(showNamingText(paving.reason ?? ''), /taken by Cottage/);
		const again = await director.gamemaster('Gamemaster')!.enact(parseArcText('spawn(House, as=Barn, from=Player, toward=north, distance=9)', director.verbs));
		assert.equal(showNamingText(again.reason ?? ''), 'House: that spot is taken by Cottage: build it farther from it');
	});

	it('moves a house it built whole, turned round, and takes it away whole: its walls, door and roof', async () => {
		const { director, world } = await workshop();
		const me = new GameObject('Player', 'Player');
		me.addComponent(Named, { id: 'Player' });
		me.transform.localPosition = { x: 8.5, y: 0, z: 8.5 };
		world.add(me);
		const run = (text:string) => director.gamemaster('Gamemaster')!.enact(parseArcText(text, director.verbs));
		const doors = ():string[] => world.terrain.chunks.flatMap((c) => c.entities.filter((e) => e.def === 'door').map((e) => e.name ?? ''));
		const houses = ():string[] => world.objects.filter((go) => go.getComponent(Interior) && !go.getComponent(Interior)!.room).map((go) => go.id);
		const walls = ():number => world.terrain.chunks.reduce((n, c) => n + c.tiles.filter((t) => t.def === 'wood_wall').length, 0);
		assert.equal((await run('spawn(House, as=Lodge, from=Player, toward=south, distance=4, width=6, depth=5, facing=south)')).status, 'ok');
		const built = walls();
		assert.equal((await run('move(Lodge, from=Player, toward=south, distance=4, facing=north)')).status, 'ok');
		assert.deepEqual([doors(), houses(), walls()], [['LodgeDoor'], ['Lodge'], built], 'one house, turned round');
		assert.equal((await run('remove(Lodge)')).status, 'ok');
		assert.deepEqual([doors(), houses(), walls()], [[], [], 0], 'nothing of it left');
	});

	it('puts a window and a back door in a house it built, still one house, and takes them out with it', async () => {
		const { director, world } = await workshop();
		const me = new GameObject('Player', 'Player');
		me.addComponent(Named, { id: 'Player' });
		me.transform.localPosition = { x: 8.5, y: 0, z: 8.5 };
		world.add(me);
		const run = (text:string) => director.gamemaster('Gamemaster')!.enact(parseArcText(text, director.verbs));
		const count = (def:string):number => world.terrain.chunks.reduce((n, c) => n + c.tiles.filter((t) => t.def === def).length, 0);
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

	it('makes a campfire in the meadow and people round it facing it, the fire named by its kind as the model writes it', async () => {
		const { director, world } = await workshop();
		const made = await director.gamemaster('Gamemaster')!.enact(parseArcText('spawn(Campfire, in=Meadow) && spawn(Villager, count=4, formation=circle, from=Campfire, paces=2, facing=Campfire)', director.verbs));
		assert.equal(made.status, 'ok', showNamingText(made.reason ?? ''));
		const fire = findObject(world, 'MeadowCampfire1')!.transform.position;
		const people = world.objects.filter((go) => /^Villager\d$/.test(go.id));
		assert.equal(people.length, 4);
		assert.ok(people.every((go) => Math.hypot(go.transform.position.x - fire.x, go.transform.position.z - fire.z) < 3), 'round the fire');
	});

	it('tells in the chat what it really made and what was refused, each once', async () => {
		const { director, host } = await workshop();
		const run = (text:string) => director.gamemaster('Gamemaster')!.enact(parseArcText(text, director.verbs));
		tellBuilds(host);
		await run('spawn(Campfire, in=Meadow)');
		await run('spawn(Campfire, in=Nowhere)');
		tellBuilds(host);
		tellBuilds(host);
		assert.deepEqual(host.chat.map((line) => line.text), ['made MeadowCampfire1', 'could not spawn: Campfire: there is no Nowhere']);
	});

	it('makes an Extra: a body with no mind of its own', async () => {
		const { director, world } = await workshop();
		const made = await director.gamemaster('Gamemaster')!.enact(parseArcText('spawn(Extra, as=Statue, in=Meadow)', director.verbs));
		assert.equal(made.status, 'ok', showNamingText(made.reason ?? ''));
		assert.ok(findObject(world, 'Statue'), 'a body');
		assert.ok(director.character('Statue') && !director.character('Statue')!.mind, 'a character with no mind');
	});

	it('spawns people in a pose and has those there take one, an Extra too, which it can take away again; never the Player', async () => {
		const { director, world } = await workshop();
		const run = (text:string) => director.gamemaster('Gamemaster')!.enact(parseArcText(text, director.verbs));
		const shown = async (id:string):Promise<string[]> => {
			await new Promise((done) => setTimeout(done, 0));
			return [...director.getEmotes()!.getShown(id).values()].map((emote) => emote.action);
		};
		await run('spawn(Extra, as=Dancer, in=Meadow, arc={ emote(dance) })');
		assert.deepEqual(await shown('Dancer'), ['dance'], 'from the start');
		await run('spawn(Extra, as=Statue, in=Meadow) && spawn(Villager, as=Hilde, in=Meadow)');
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
		const { director, world } = await workshop();
		const me = new GameObject('Player', 'Player');
		me.addComponent(Named, { id: 'Player' });
		me.transform.localPosition = { x: 8.5, y: 0, z: 8.5 };
		world.add(me);
		const run = async (text:string):Promise<string> => {
			const made = await director.gamemaster('Gamemaster')!.enact(parseArcText(text, director.verbs));
			return made.status === 'ok' ? 'ok' : showNamingText(made.reason ?? '');
		};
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
		assert.equal(await run('spawn(Tree, as=Oak1, from=Player, toward=north, distance=5)'), 'ok');
		assert.ok(findObject(world, 'Oak1'));
		assert.equal(await run('spawn(House, as=Lodge, from=Player, toward=north, distance=5, width=5, depth=4)'), 'ok');
		assert.equal(findObject(world, 'Oak1'), undefined);
		assert.equal(await run('remove(Lodge)'), 'ok');
		assert.ok(findObject(world, 'Oak1'), 'it grew back');
		// Deep in the woods past the edge.
		assert.equal(await run('spawn(House, as=Hermitage, from=Player, toward=west, distance=24, width=5, depth=5)'), 'ok');
		assert.equal(await run('move(Lament, from=Hermitage, toward=north, distance=12)'), 'ok');
		assert.equal(count('wood_wall') > walls, true);
	});

	it('moves a house with the window and the back door put in it, facing as it did, and puts it back with them when its chain fails', async () => {
		const { director, world } = await workshop();
		const me = new GameObject('Player', 'Player');
		me.addComponent(Named, { id: 'Player' });
		me.transform.localPosition = { x: 8.5, y: 0, z: 8.5 };
		world.add(me);
		const run = (text:string) => director.gamemaster('Gamemaster')!.enact(parseArcText(text, director.verbs));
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
		// What the kit furnishes it with is called after it, not after the meadow round it.
		assert.ok(await run('spawn(House, as=Cottage, in=Meadow, width=6, depth=6)'));
		syncFurniture(world);
		assert.ok(findObject(world, 'CottageBed') ?? findObject(world, 'CottageTable') ?? findObject(world, 'CottageChair'), 'CottageBed');
	});

	it('walls the player in with a gate, runs a fence through spots, and takes away and moves what it laid whole', async () => {
		const { director, world } = await workshop('Player');
		const me = new GameObject('Player', 'Player');
		me.addComponent(Named, { id: 'Player' });
		me.transform.localPosition = { x: 8.5, y: 0, z: 8.5 };
		world.add(me);
		const run = async (text:string):Promise<string> => {
			const made = await director.gamemaster('Gamemaster')!.enact(parseArcText(text, director.verbs));
			return made.status === 'ok' ? 'ok' : showNamingText(made.reason ?? '');
		};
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
		assert.match(prompt, /- Spot[0-9]+ \(meadow\), the Player is here:/);
		assert.equal(await run('spawn(Fence, through=["Player.west4", "Player.north4"])'), 'ok');
		assert.ok(count('wood_wall') > 8, 'a slant, no gaps at its corners');
		assert.match(await run('spawn(Paving, as=Yard, through=["Player.west5", "Player.east5", "Player.north4"])'), /taken by Fence2/);
		assert.equal(await run('remove(Fence2)'), 'ok');
		assert.equal(await run('spawn(Paving, as=Yard, through=["Player.west5", "Player.east5"]) && spawn(Woods, through=["Player.north6_west4", "Player.north6_east4"])'), 'ok');
		assert.equal(await run('remove(Yard)'), 'ok');
	});

	it('makes a fence that closes a rectangle a house by its name, with a door in it, which moves and goes as one', async () => {
		const { director, world } = await workshop('Player');
		const me = new GameObject('Player', 'Player');
		me.addComponent(Named, { id: 'Player' });
		me.transform.localPosition = { x: 8.5, y: 0, z: 8.5 };
		world.add(me);
		const run = async (text:string):Promise<string> => {
			const made = await director.gamemaster('Gamemaster')!.enact(parseArcText(text, director.verbs));
			return made.status === 'ok' ? 'ok' : showNamingText(made.reason ?? '');
		};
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
		assert.equal(await run('spawn(Door, as=HutDoor2, against=[Hut, south]) && spawn(Bench, in=Nowhere)'), 'Bench: there is no Nowhere');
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
		const { director, world } = await workshop('Player');
		const me = new GameObject('Player', 'Player');
		me.addComponent(Named, { id: 'Player' });
		me.transform.localPosition = { x: 8.5, y: 0, z: 8.5 };
		world.add(me);
		const run = async (text:string):Promise<string> => {
			const made = await director.gamemaster('Gamemaster')!.enact(parseArcText(text, director.verbs));
			return made.status === 'ok' ? 'ok' : showNamingText(made.reason ?? '');
		};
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
		await run('spawn(House, as=Cottage, in=Meadow, width=7, depth=7)');
		await run('spawn(Bed, as=OwnBed, in=Cottage)');
		const beds = ():string[] => world.objects.filter((go) => go.getComponent(Furniture)).map((go) => go.id);
		assert.ok(beds().some((id) => /^Cottage/.test(id)) && beds().includes('OwnBed'), beds().join());
		assert.ok(!beds().some((id) => /^Meadow(Bed|Chair)/.test(id)), beds().join());
	});

	it('leaves items to the world save: one carried off or eaten does not come back with the journal', async () => {
		const { director, world } = await workshop();
		assert.equal((await director.gamemaster('Gamemaster')!.enact(parseArcText('spawn(Apple, in=Meadow) && spawn(Bench, as=Seat, in=Meadow)', director.verbs))).status, 'ok');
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

	it('makes a person like a template, with a mind and a body', async () => {
		const { director, world } = await workshop();
		const well = new GameObject('Well', 'Well');
		well.addComponent(Named, { id: 'Well' });
		well.transform.localPosition = { x: 6, y: 0, z: 6 };
		world.add(well);
		const made = await director.gamemaster('Gamemaster')!.enact(parseArcText('spawn(Villager, as=Hilde, from=Well, toward=east, distance=2, like=Gossip, role=baker)', director.verbs));
		assert.equal(made.status, 'ok', String(made.reason));
		const hilde = director.character('Hilde')!;
		assert.deepEqual([hilde.persona.identity.role, hilde.persona.identity.traits], ['baker', ['chatty', 'nosy', 'warm']]);
		assert.equal(findObject(world, 'Hilde')?.transform.position.x, 8, 'her body stands where she was put');
	});

	it('takes a request said to no one past the mindless people in front, to the gamemaster, who answers in a whisper', async () => {
		const { director, world, host } = await workshop();
		const me = new GameObject('Player', 'Player');
		me.addComponent(Named, { id: 'Player' });
		me.transform.localPosition = { x: 8.5, y: 0, z: 10 };
		world.add(me);
		const gamemaster = director.gamemaster('Gamemaster')!;
		await gamemaster.enact(parseArcText('spawn(Campfire, in=Meadow) && spawn(Extra, count=6, formation=circle, from=MeadowCampfire1, facing=MeadowCampfire1)', director.verbs));
		const said = await gamemaster.enact(parseArcText('say("I have placed six people around the campfire.", as=whisper)', director.verbs));
		assert.equal(said.status, 'ok', showNamingText(said.reason ?? ''));
		playerSay(host, 'Make 6 chairs');
		await new Promise((done) => setTimeout(done, 0));
		assert.deepEqual(host.chat.map((line) => line.speaker), ['Gamemaster', 'Player'], 'the whisper in the chat');
		assert.equal(host.chat[1]?.to, 'Gamemaster');
		// Nor does someone who thinks, standing in front, take it; called by name they do.
		await gamemaster.enact(parseArcText('spawn(Villager, as=Tom, from=Player, toward=north, distance=1)', director.verbs));
		playerSay(host, 'Make a house');
		playerSay(host, '@Tom hello there');
		await new Promise((done) => setTimeout(done, 0));
		assert.deepEqual(host.chat.filter((line) => line.speaker === 'Player').map((line) => line.to), ['Gamemaster', 'Gamemaster', 'Tom']);
	});
});

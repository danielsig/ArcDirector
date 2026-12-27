import { BoxCollider, CameraRig, Game, distanceXZ, inBounds, type GameObject } from '@arc-director/kindling';
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { ArcDirector, parseArcText, showNamingText, type ArcResult } from 'arc-director';
import { range, sumBy } from 'arc-director/utils';
import { NPCInput } from '../../characters/NPCInput';
import { PlayerInput } from '../../characters/PlayerInput';
import { PlayerPilot } from '../../characters/PlayerPilot';
import { Seated, approachSpot, overWater } from '../../characters/Seated';
import { GameHost } from '../../director/adapter';
import { playAs, playSaved } from '../../director/play-as';
import { findObject, isLiving } from '../../director/names';
import { lookWorld } from '../../director/perception';
import { playerSay } from '../../director/player-talk';
import { Bodiless, Named, Vitals, idOf } from '../../engine/components';
import { DemoWorld } from '../../engine/demo-world';
import { gameWorld } from '../../director/game-world';
import { spawnScene } from '../../engine/spawn-scene';
import { Deposit } from '../../kit/deposits/deposits';
import { getDef } from '../../items/defs';
import { instantiateDef, itemID } from '../../items/instance';
import { findCarried, listCarried, removeFromBags, tryInsert } from '../../items/inventory';
import { Banner } from '../../kit/banner/banner';
import { ArchBridge } from '../../kit/bridge/arch-bridge';
import { Fountain } from '../../kit/fountain/fountain';
import { Furniture, occupantNames, Prop, syncFurniture } from '../../kit/furniture/furniture';
import { hold, holdRefusal } from '../../kit/furniture/holders';
import { DRESSING_NAME, syncDressingColliders } from '../../kit/props/dressing-colliders';
import { sceneBuildings } from '../../kit/houses/buildings';
import { Interior } from '../../kit/houses/interior';
import { propParts } from '../../kit/props/prop-meshes';
import type { PropID } from '../../kit/props/dressing-plan';
import { WINDOW } from '../../kit/walls/thin-wall';
import { HOUSE_WALL_HEIGHT, TILE_HEIGHT } from '../../world/constants';
import { DemoMeshRenderer } from '../../engine/demo-mesh-renderer';
import { walkClear } from '../../world/path';
import { roomBounds, spawnChunkEntities } from '../../world/spawn';
import { SCENES } from '../scene-registry';
import { TOWNSFOLK } from './town-hive';
import { TOWN } from './town-scene';
import { BRIDGE_CHARM, REEVE_CHARM } from './town-relays';
import { TOWN_DAY } from '../../render/look';

/** A model that never answers: every thought stays under way. */
const SILENT = ():Promise<never> => new Promise(() => undefined);

/**
 * The town, played with no page or model: every chunk's things built, its chairs and beds among them, and its minds
 * thinking on a fake that answers as `chat` does, by default never.
 */
async function town({ chat = SILENT }:{ chat?:()=>Promise<never> | { content:string; toolCalls:[] } } = {}) {
	Object.assign(globalThis, { window: { location: { search: '', pathname: '/' } } });
	// Headless: no document to draw in.
	const { document } = globalThis;
	Reflect.deleteProperty(globalThis, 'document');
	const game = new Game(new DemoWorld());
	Object.assign(globalThis, { document });
	const { world } = game;
	spawnScene(world, TOWN);
	world.terrain.chunks.forEach((chunk) => spawnChunkEntities(world, chunk));
	world.reindex();
	syncFurniture(world);
	const host = new GameHost(world, [], [], TOWN);
	const director = new ArcDirector<GameObject>().addFake({ models: { main: { id: 'fake' }, local: { id: 'fake' } }, chat });
	// Its models are the fake's alone.
	Object.assign(director, { addProvider: () => director, addLMStudio: () => director });
	host.bind(TOWN.direct(host, host.configure(director)));
	world.findByID('Player')!.addComponent(Bodiless);
	// As the game connects: each voice wired to its body.
	host.connect();
	await director.connect();
	return { world, host, director };
}

const [VALERIUS, MORRIGAN] = TOWN.heroes!;

/** The town's map, rooms and people with no minds and no chunk's things built yet. */
function bareTown():DemoWorld {
	Object.assign(globalThis, { window: { location: { search: '', pathname: '/' } } });
	const { document } = globalThis;
	Reflect.deleteProperty(globalThis, 'document');
	const { world } = new Game(new DemoWorld());
	Object.assign(globalThis, { document });
	spawnScene(world, TOWN);
	return world;
}

/** `n` frames of a twentieth of a second, the world and its minds both, what they start let run. */
async function ticks(world:DemoWorld, host:GameHost, n:number):Promise<void> {
	for (let i = 0; i < n; i++) {
		world.step(0.05);
		host.pulse(0.05);
		await new Promise((done) => setImmediate(done));
	}
}

/** `seconds` of game time in frames of a quarter second, the world, the scene's rules and its minds all. */
async function wait(world:DemoWorld, host:GameHost, seconds:number):Promise<void> {
	for (let t = 0; t < seconds; t += 0.25) {
		world.step(0.25);
		host.observe(0.25);
		host.pulse(0.25);
		await new Promise((done) => setImmediate(done));
	}
}

/** Stands `body` on map cell `x`, `z`, in the middle of it. */
function standAt(body:GameObject, x:number, z:number):void {
	Object.assign(body.transform.position, { x: x + 0.5, z: z + 0.5 });
}

/** Arc `text` as the player plays it, the world going on until it is done. */
async function played(world:DemoWorld, host:GameHost, text:string):Promise<ArcResult> {
	let result:ArcResult | undefined;
	void host.enactPlayer(text).then((done) => (result = done));
	for (let frame = 0; frame < 600 && !result; frame++) {
		await ticks(world, host, 1);
	}
	return result ?? { status: 'failed', verb: text, reason: 'never done' };
}

describe('the town', () => {
	after(() => Reflect.deleteProperty(globalThis, 'window'));

	it('hands the player and the camera from hero to hero and back, the mind of whoever is played off', async () => {
		const { world, host, director } = await town();
		const body = (id:string):GameObject => world.findByID(id)!;
		const rig = world.findByID('MainCamera')!.getComponent(CameraRig)!;
		const queue = director.queue;
		const played = ():string[] => world.objects.filter((go) => go.getComponent(PlayerInput)).map((go) => go.id);
		body(MORRIGAN).getComponent(NPCInput)!.destinationPoint = { x: 70, z: 30 };
		playAs(host, body(VALERIUS));
		assert.deepEqual([world.player?.id, played(), rig.targetID, queue.isAiOn(VALERIUS), queue.isAiOn(MORRIGAN)], [VALERIUS, [VALERIUS], VALERIUS, false, true]);
		assert.equal(queue.hasPending(VALERIUS), false, 'its opening thought is dropped');
		queue.enqueueMajor(VALERIUS);
		assert.equal(queue.hasPending(VALERIUS), false, 'a played hero starts no thought on a major event');
		playAs(host, body(MORRIGAN));
		assert.deepEqual([world.player?.id, played(), rig.targetID, queue.isAiOn(VALERIUS), queue.isAiOn(MORRIGAN)], [MORRIGAN, [MORRIGAN], MORRIGAN, true, false]);
		assert.equal(body(MORRIGAN).getComponent(NPCInput)!.destinationPoint, null, 'the hero taken stops where it was going');
		assert.ok(body(MORRIGAN).getComponent(PlayerPilot) && !body(VALERIUS).getComponent(PlayerPilot));
		assert.deepEqual([queue.hasPending(VALERIUS), queue.hasPending(MORRIGAN)], [false, false], 'the switch wakes neither hero');
		queue.enqueueMajor(VALERIUS);
		assert.equal(queue.hasPending(VALERIUS), true, 'the hero left thinks at its next event');
		playAs(host, body(VALERIUS));
		assert.deepEqual([world.player?.id, rig.targetID, queue.isAiOn(VALERIUS), queue.isAiOn(MORRIGAN)], [VALERIUS, VALERIUS, false, true]);
		playAs(host, body('Player'));
		assert.deepEqual([world.player?.id, world.isBodiless(body('Player')), queue.isAiOn(VALERIUS), queue.isAiOn(MORRIGAN)], ['Player', true, true, true], 'as a camera the player plays no hero, and both think');
		director.dispose();
	});

	it('carries a line said into the watchwoman\'s open charm to whoever holds its pair, wherever they stand, and shows it the hero played', async () => {
		const { world, host, director } = await town();
		const talk = director.getTalk()!;
		assert.ok(distanceXZ(world.findByID('Wynne')!.transform.position, world.findByID('Aldous')!.transform.position) > 10);
		assert.ok(talk.say('Wynne', 'Wolves at the ford.', BRIDGE_CHARM, world.time).heard?.includes('Aldous'));
		assert.ok(talk.say('Aldous', 'Hold the gate.', 'Wynne', world.time).heard?.includes('Wynne'), 'he heard her on it');
		assert.equal(talk.canSay('Wynne', 'Ingram').ok, false, 'one never heard on a charm far off is out of earshot');
		const charm = findCarried(world.findByID('Aldous')!, (item) => itemID(item) === REEVE_CHARM)!;
		removeFromBags(world.findByID('Aldous')!, charm);
		tryInsert(world.findByID(VALERIUS)!, charm);
		playAs(host, world.findByID(VALERIUS)!);
		// Out of Wynne's earshot, so only the charm carries her words.
		standAt(world.findByID(VALERIUS)!, ...TOWNSFOLK.find(({ id }) => id === 'Hob')!.cell);
		talk.say('Wynne', 'All quiet again.', 'Aldous', world.time);
		assert.match(world.hudMessage, /^Wynne says to Aldous over .*Charm: "All quiet again."$/);
		director.dispose();
	});

	it('has the hero not played catch up with the one played', async () => {
		const { world, host, director } = await town();
		const [valerius, morrigan] = [world.findByID(VALERIUS)!, world.findByID(MORRIGAN)!];
		playAs(host, valerius);
		const far = TOWNSFOLK.find(({ cell: [x, z] }) => distanceXZ({ x, z }, morrigan.transform.position) > 15)!;
		standAt(valerius, ...far.cell);
		await wait(world, host, 20);
		assert.ok(distanceXZ(valerius.transform.position, morrigan.transform.position) < 7);
		director.dispose();
	});

	it('names its rooms, houses, stalls, gates and smithy as the plan does', async () => {
		const { world, director } = await town();
		const named = new Set(world.objects.map((go) => go.getComponent(Named)?.id));
		const houses = world.objects.filter((go) => go.getComponent(Interior) && !go.getComponent(Interior)!.room).map((go) => go.getComponent(Named)!.id).sort();
		assert.deepEqual(houses, [
			'BeeCottage', 'CarpenterHouse', 'CarterHouse', 'CooperHouse', 'FarmCottage', 'Farmstead', 'FishHouse', 'FisherCottage', 'GrocerHouse', 'GuildHouse', 'HandCottage',
			'HerbCottage', 'PotterCottage', 'RiverHouse', 'SawyerHouse', 'ShepherdCottage', 'Smithy', 'StagTavern', 'Tannery', 'WashCottage', 'WeaverCottage', 'WoodcutterHouse',
		]);
		const missing = ['Town', 'Wilds', 'Quarry', 'EastWoods', 'ClayPit', 'SmithyYard', 'BakerStall', 'GreenStall', 'AleStall', 'CooperStall', 'FishStall', 'WestGate', 'BridgeGate', 'Forge', 'Anvil', VALERIUS, MORRIGAN]
			.filter((name) => !named.has(name));
		assert.deepEqual(missing, []);
		director.dispose();
	});

	it('raises its houses\' walls and ceilings 17 courses, and hangs banners and curtains at their own heights under them', async () => {
		const { world, director } = await town();
		const tavern = world.findNamed('StagTavern')!.getComponent(Interior)!;
		assert.equal(tavern.ceiling, HOUSE_WALL_HEIGHT);
		assert.ok(Math.abs(HOUSE_WALL_HEIGHT - (17 * TILE_HEIGHT) / 4) < 1e-9);
		const top = (prop:PropID):number => Math.max(...propParts(prop).map(({ y, geom }) => {
			geom.computeBoundingBox();
			return y + geom.boundingBox!.max.y;
		}));
		assert.ok(top('wallBanner') > 2.2 && top('wallBanner') < 2.3, 'a banner hangs from its rod at 2.25 m');
		assert.ok(top('curtains') > WINDOW.top && top('curtains') < WINDOW.top + 0.2, 'curtains hang just over their window');
		assert.ok(WINDOW.top < HOUSE_WALL_HEIGHT - 1, 'the wall over a window is taller than a meter');
		director.dispose();
	});

	it('lets a body walk the tavern floor before its bar, between the stools, and stops it at the bar, the stools and the hearth, which nothing else stands in', () => {
		const world = bareTown();
		world.terrain.chunks.forEach((chunk) => spawnChunkEntities(world, chunk));
		syncDressingColliders(world);
		world.reindex();
		const blocked = (x:number, z:number):boolean => world.blocker(undefined, x, z) !== undefined;
		// The bar runs down the west wall from z 16 to 21, its stools a little out from it.
		assert.deepEqual([16.5, 18.5, 20.5].map((z) => blocked(68.6, z)), [true, true, true], 'the bar');
		assert.deepEqual([17.95, 19.05].map((z) => blocked(69.5, z)), [true, true], 'the stools');
		assert.deepEqual([17.4, 18.5, 19.6].map((z) => blocked(69.6, z)), [false, false, false], 'between the stools');
		assert.deepEqual([70.2, 70.9].map((x) => blocked(x, 18.5)), [false, false], 'the floor before the bar');
		const hearth = world.findNamed('Hearth')!.getComponent(BoxCollider)!;
		const crowding = world.objects.filter((go) => go.name === DRESSING_NAME && hearth.contains(go.transform.position.x, go.transform.position.z));
		assert.deepEqual(crowding.map((go) => go.id), [], 'what stands in the hearth');
	});

	it('stops bodies at each gate\'s stone piers, beside the palisade\'s board, and lets them through between', () => {
		const world = bareTown();
		world.terrain.chunks.forEach((chunk) => spawnChunkEntities(world, chunk));
		world.reindex();
		for (const name of ['WestGate', 'BridgeGate']) {
			const { x, z } = world.objects.find((go) => go.getComponent(Named)?.id === name)!.transform.position;
			assert.equal(world.blocker(undefined, x, z), undefined, `${name}'s passage is blocked`);
			for (const [dx, dz] of [[0.4, 0.72], [-0.4, 0.72], [0.4, -0.72], [-0.4, -0.72]] as const) {
				assert.notEqual(world.blocker(undefined, x + dx, z + dz), undefined, `${name}'s pier lets a body in at ${dx}, ${dz}`);
			}
		}
	});

	it('keeps the ore in the quarry, the clay in the pit, the forge and anvil in the smithy\'s yard, and the heroes in town', async () => {
		const { world, director } = await town();
		const room = (name:string) => roomBounds(TOWN.rooms!.find((r) => r.name === name)!);
		const where = (go:GameObject):string[] => TOWN.rooms!.filter((r) => inBounds(roomBounds(r), go.transform.position.x, go.transform.position.z)).map((r) => r.name).sort();
		const deposits = world.objects.filter((go) => go.getComponent(Deposit)?.kind !== 'Tree' && go.getComponent(Deposit));
		assert.deepEqual(deposits.map((go) => [go.getComponent(Deposit)!.kind, where(go)]).sort(), [
			['ClayBank', ['ClayPit', 'Wilds']], ['ClayBank', ['ClayPit', 'Wilds']],
			['IronRock', ['Quarry', 'Wilds']], ['IronRock', ['Quarry', 'Wilds']], ['IronRock', ['Quarry', 'Wilds']],
		]);
		for (const id of ['Forge', 'Anvil']) {
			assert.deepEqual(where(world.findByID(id)!), ['SmithyYard', 'Town'], id);
		}
		for (const id of TOWN.heroes!) {
			assert.deepEqual(where(world.findByID(id)!), ['Town'], id);
		}
		assert.ok(inBounds(room('Town'), 59, 35), 'the square is in town');
		director.dispose();
	});

	it('lets feet and routes over its humped bridge from bank to bank, up and down a walkable slope, and off neither side', async () => {
		const { world, director } = await town();
		const along = range(28).map((i) => 36.25 + i * 0.5);
		const deck = along.map((x) => world.terrain.sample(x, 46.5)!);
		assert.ok(deck.every((s) => !s.blocked), 'the deck is open all along');
		const [ends, top] = [Math.max(deck[0]!.worldY, deck.at(-1)!.worldY), Math.max(...deck.map((s) => s.worldY))];
		assert.ok(ends < 0.2 && top > 1.3, `it rises from ${ends} to ${top}`);
		const steepest = Math.max(...deck.slice(1).map((s, i) => Math.abs(s.worldY - deck[i]!.worldY) / 0.5));
		assert.ok(steepest < Math.tan((25 * Math.PI) / 180), `its steepest is ${steepest}`);
		const knight = world.findByID(VALERIUS)!;
		assert.ok(walkClear(world, knight, { x: 34.5, z: 46.5 }, { x: 51.5, z: 46.5 }), 'a route crosses it');
		assert.deepEqual([44.5, 48.5].map((z) => walkClear(world, knight, { x: 43.5, z: 46.5 }, { x: 43.5, z })), [false, false], 'no step off either side into the river');
		assert.equal(world.findNamed('Bridge')?.getComponent(ArchBridge)?.length, 14);
		director.dispose();
	});

	it('lays no grass under a bridge\'s ramps or past their feet, across the bridge\'s whole width', async () => {
		const { world, director } = await town();
		const bridges = world.objects.flatMap((go) => go.getComponent(ArchBridge) ?? []);
		assert.ok(bridges.length > 0);
		for (const { bounds: b } of bridges) {
			const alongX = b.maxX - b.minX > b.maxZ - b.minZ;
			// The cell past each foot, and the two under each ramp.
			const ends = [-0.5, 0.5, 1.5].flatMap((d) => (alongX
				? range(b.maxZ - b.minZ).flatMap((i) => [{ x: b.minX + d, z: b.minZ + i + 0.5 }, { x: b.maxX - d, z: b.minZ + i + 0.5 }])
				: range(b.maxX - b.minX).flatMap((i) => [{ x: b.minX + i + 0.5, z: b.minZ + d }, { x: b.minX + i + 0.5, z: b.maxZ - d }])));
			for (const { x, z } of ends) {
				assert.notEqual(world.terrain.tileAtWorld(x, z)?.def, 'grass', `grass at ${x}, ${z}`);
			}
		}
		director.dispose();
	});

	it('spawns each of its new things from its legend, named as its map names them', async () => {
		const { world, director } = await town();
		syncFurniture(world);
		const found = (name:string):GameObject => world.findNamed(name)!;
		assert.ok(found('Fountain').getComponent(Fountain) && found('RiverBanner').getComponent(Banner) && found('StagBanner').getComponent(Banner));
		assert.equal(found('Sawhorse').getComponent(Prop)?.word, 'Sawhorse');
		const meshes = ['StagTavernDoor', 'CooperHouseDoor', 'SmithyDoor'].map((door) => found(door).getComponent(DemoMeshRenderer)?.meshID);
		assert.deepEqual(meshes, ['door_arch', 'door_arch', 'door'], 'the tavern and the cooper\'s are arched');
		const houses = sceneBuildings(world.terrain);
		const tops = ['CooperHouse', 'Smithy', 'HerbCottage'].map((name) => houses.find((b) => b.name === name)!).map(({ floors, dormers, chimneys, role }) => [floors, dormers, chimneys, role]);
		assert.deepEqual(tops, [[3, 2, 0, 'shop'], [2, 1, 0, 'smithy'], [1, 1, 0, 'home']], 'no hearth, no chimney');
		assert.deepEqual(houses.filter((b) => b.chimneys > 0).map(({ name, chimneys }) => [name, chimneys]), [['StagTavern', 2]], 'the tavern\'s hearth has its chimneys');
		director.dispose();
	});

	it('seats two in the hand cart and no third', async () => {
		const { world, director } = await town();
		syncFurniture(world);
		const cart = world.findNamed('HandCart')!;
		assert.deepEqual([cart.getComponent(Furniture)?.kind, cart.getComponent(Furniture)?.places], ['cart', 2]);
		for (const id of TOWN.heroes!) {
			hold(world.findByID(id)!, { verb: 'enter', thing: id, to: cart });
		}
		assert.deepEqual(occupantNames(cart).sort(), [MORRIGAN, VALERIUS]);
		const third = world.findByID('Player')!;
		assert.ok(holdRefusal(third, { verb: 'enter', thing: 'Player', to: cart }, (id) => id), 'a third finds it full');
		director.dispose();
	});

	it('stands each of its people on open ground, every keeper behind a counter, selling to a hero what the knowledge pages say', async () => {
		const { world, host, director } = await town();
		for (const { id, of, wares } of TOWNSFOLK) {
			const body = world.findByID(id)!;
			assert.equal(world.terrain.sample(body.transform.position.x, body.transform.position.z)?.blocked, false, id);
			assert.equal(director.character(id)?.collective?.id, of, id);
			assert.equal(director.offers.all.filter((offer) => offer.from === id).length, wares?.length ?? 0, id);
		}
		playAs(host, world.findByID(MORRIGAN)!);
		for (const [keeper, ware, gold] of [['Hilda', 'Loaf', 5], ['Wat', 'SilverTrout', 5], ['Garrick', 'Pie', 8]] as const) {
			const bought = await played(world, host, `offer(to=${keeper}, give={"gold":${gold}}, get={"${ware}":1})`);
			assert.equal(bought.status, 'ok', `${keeper}: ${showNamingText(bought.reason ?? '')}`);
		}
		const pages = new Map(TOWN.knowledge.map((page) => [page.name, page.text]));
		assert.equal(pages.get('Pickaxe'), 'Item. Ingram sells it at Anvil for 8 gold.');
		assert.match(pages.get('RiverHouse')!, /^Hilda \(baker\) and Osric \(baker's husband\) live here\./);
		director.dispose();
	});

	it('lets a hero set the Forge\'s heat and shut the Fountain\'s own water off by its toggle, walking to each', async () => {
		const { world, host, director } = await town();
		playAs(host, world.findByID(VALERIUS)!);
		assert.equal((await played(world, host, 'operate(Forge, heat, to=8)')).status, 'ok');
		assert.equal(director.values.get('Forge', 'heat'), 8);
		const fountain = findObject(world, 'Fountain')!.getComponent(Fountain)!;
		assert.equal((await played(world, host, 'operate(Fountain, running, to=off)')).status, 'ok');
		assert.equal(fountain.isRunning, false);
		director.dispose();
	});

	it('gathers in the wilds with the tools sold in town: a pick mines, a shovel digs, and an axe fells none of the town\'s own trees', async () => {
		const { world, host, director } = await town();
		const knight = world.findByID(VALERIUS)!;
		playAs(host, knight);
		['pickaxe', 'shovel', 'axe'].forEach((tool) => tryInsert(knight, instantiateDef(getDef(tool))));
		const useOn = async (tool:string, kind:string, isInTown:boolean):Promise<string> => {
			const target = world.objects.find((go) => go.getComponent(Deposit)?.kind === kind && inBounds(roomBounds(TOWN.rooms![0]!), go.transform.position.x, go.transform.position.z) === isInTown)!;
			Object.assign(knight.transform.position, { x: target.transform.position.x + 1, z: target.transform.position.z });
			const done = await played(world, host, `use(item=${tool}, target=${idOf(target)})`);
			return `${done.status}: ${showNamingText(done.reason ?? '')}`;
		};
		assert.match(await useOn('Pickaxe', 'IronRock', false), /^ok: mined out, leaving 6 IronOre/);
		assert.match(await useOn('Shovel', 'ClayBank', false), /^ok: dug out, leaving 10 Clay/);
		assert.equal(await useOn('Axe', 'Tree', true), 'failed: the trees of the town are not for felling');
		director.dispose();
	});

	it('smelts ore into iron at the Forge, and forges a pick from it at the Anvil', async () => {
		const { world, host, director } = await town();
		const knight = world.findByID(VALERIUS)!;
		playAs(host, knight);
		tryInsert(knight, instantiateDef(getDef('iron_ore'), 4));
		tryInsert(knight, instantiateDef(getDef('wood'), 1));
		const forge = world.findNamed('Forge')!.transform.position;
		Object.assign(knight.transform.position, { x: forge.x + 1.5, z: forge.z + 1 });
		assert.equal((await played(world, host, 'make(item=Iron, quantity=2)')).status, 'ok');
		assert.equal((await played(world, host, 'make(item=Pickaxe)')).status, 'ok');
		const carried = listCarried(knight).map((item) => item.defID);
		assert.ok(carried.includes('pickaxe') && !carried.includes('iron_ore') && !carried.includes('iron') && !carried.includes('wood'), carried.join());
		director.dispose();
	});

	it('lets a hero speak to its gamemaster only by name, from anywhere, and nobody near overhears it', async () => {
		const { world, host, director } = await town();
		playAs(host, world.findByID(VALERIUS)!);
		const heard = (id:string):string[] => (director.gamemaster(id) ?? director.character(id))!.mind!.events().filter((e) => e.kind === 'HeardSpeech').map((e) => e.text);
		for (const line of ['A fine evening.', '@Gamemaster make it rain', 'Gamemaster, let it snow']) {
			playerSay(host, line);
			await ticks(world, host, 4);
		}
		assert.equal(heard('Gamemaster').length, 2, heard('Gamemaster').join(' | '));
		assert.ok(!heard(MORRIGAN).some((text) => /rain|snow/.test(text)), heard(MORRIGAN).join(' | '));
		director.dispose();
	});

	it('plays the hero it played when saved again once loaded, its mind off and the other\'s on', async () => {
		const saved = await town();
		playAs(saved.host, saved.world.findByID(VALERIUS)!);
		playAs(saved.host, saved.world.findByID(MORRIGAN)!);
		const [state, minds] = [structuredClone(saved.host.sceneState()), saved.director.toJSON()];
		saved.director.dispose();
		const { world, host, director } = await town();
		playAs(host, world.findByID(VALERIUS)!);
		Object.assign(host.sceneState(), state);
		director.load(minds);
		playSaved(host);
		assert.deepEqual([world.player?.id, director.queue.isAiOn(MORRIGAN), director.queue.isAiOn(VALERIUS)], [MORRIGAN, false, true]);
		director.dispose();
	});

	describe('townsfolk', () => {
		/** How many of item def `defID` `id` carries. */
		const carried = (world:DemoWorld, id:string, defID:string):number => sumBy(listCarried(world.findByID(id)!).filter((item) => item.defID === defID), (item) => item.count);

		it('share three minds by what they have in common, and go about the day each was taught with no thought', async () => {
			const { world, host, director } = await town();
			assert.deepEqual(director.collectives().map(({ id }) => id).filter((id) => id !== 'Wolves').sort(), ['Crafters', 'Fieldfolk', 'Traders']);
			const before = { ore: carried(world, 'Ingram', 'iron_ore'), picks: carried(world, 'Ingram', 'pickaxe'), loaves: carried(world, 'Hilda', 'loaf') };
			// What each day has come to, once seen.
			const seen = {
				'Nan sits fishing by the river': false,
				'Ingram smelts ore at the Forge and forges a pick at the Anvil': false,
				'Huw brings him ore, and he spends it': false,
				'Dunstan brings wood to the Sawhorse, and Hob saws it into planks for Joan': false,
				'Osric brings Hilda bread for her stall': false,
			};
			for (let t = 0; t < 120 && !Object.values(seen).every(Boolean); t += 5) {
				await wait(world, host, 5);
				const seat = world.findByID(world.findByID('Nan')!.getComponent(Seated)?.seatID ?? '');
				const now = [
					!!seat && overWater(seat),
					carried(world, 'Ingram', 'pickaxe') > before.picks,
					carried(world, 'Ingram', 'iron_ore') !== before.ore,
					carried(world, 'Joan', 'plank') > 0,
					carried(world, 'Hilda', 'loaf') > before.loaves,
				];
				Object.keys(seen).forEach((key, i) => (seen[key as keyof typeof seen] ||= now[i]!));
			}
			assert.deepEqual(Object.keys(seen).filter((key) => !seen[key as keyof typeof seen]), []);
			director.dispose();
		});

		it('give whoever a hero talks to or strikes a mind of its own, which lapses after 30 s of neither, and back to work they go', async () => {
			const { world, host, director } = await town({ chat: () => ({ content: '{"steps":[{"verb":"wait","seconds":1}]}', toolCalls: [] }) });
			const knight = world.findByID(VALERIUS)!;
			playAs(host, knight);
			const ownMind = (id:string):boolean => director.character(id)!.thinksForItself;
			const ingram = world.findByID('Ingram')!.transform.position;
			standAt(knight, Math.floor(ingram.x) + 1, Math.floor(ingram.z));
			await played(world, host, 'say(text="Good evening, smith.", to=Ingram)');
			const tib = world.findByID('Tib')!.transform.position;
			standAt(knight, Math.floor(tib.x) + 1, Math.floor(tib.z));
			await played(world, host, 'attack(target=Tib)');
			assert.deepEqual([ownMind('Ingram'), ownMind('Tib'), ownMind('Hob')], [true, true, false]);
			standAt(knight, 52, 42);
			await wait(world, host, 40);
			assert.deepEqual([ownMind('Ingram'), ownMind('Tib')], [false, false], 'their own minds lapse');
			assert.ok(director.character('Ingram')!.busy, 'Ingram is back at his day');
			director.dispose();
		});

		/** Who sits in the tavern after `seconds` of a town whose clock starts at `start`. */
		async function tavernSitters(seconds:number, start = 0):Promise<string[]> {
			const { world, host, director } = await town();
			world.resetTime(start);
			await wait(world, host, seconds);
			const tavern = sceneBuildings(world.terrain).find(({ name }) => name === 'StagTavern')!;
			const sitters = world.objects.filter((go) => go.getComponent(Seated)?.resting && inBounds(tavern.inside, go.transform.position.x, go.transform.position.z)).map(idOf);
			director.dispose();
			return sitters.sort();
		}

		it('fill the tavern\'s seats of an evening, the evening regulars with the rest', async () => {
			const sitters = await tavernSitters(40);
			assert.ok(sitters.length >= 6, sitters.join());
			assert.ok(['Gerold', 'Fulk', 'Ivo', 'Mabel'].every((id) => sitters.includes(id)), sitters.join());
		});

		it('keep a few at the tavern\'s tables by day, while the evening regulars are at work', async () => {
			// The sky's clock at eleven in the morning.
			const sitters = await tavernSitters(40, (11 + 24 - TOWN_DAY.startHour) * TOWN_DAY.hourSeconds);
			assert.ok(sitters.length >= 4, sitters.join());
			assert.ok(!sitters.includes('Gerold') && !sitters.includes('Fulk'), sitters.join());
		});

		it('sit on a free seat close by while they wait and get up as they walk on, but a keeper waits standing', async () => {
			const { world, host, director } = await town();
			const bench = world.objects.find((go) => idOf(go).startsWith('TownBench') && go.getComponent(Furniture)!.occupants.every((on) => !on))!;
			/** Stands `id` by the bench and has them wait there. */
			const waitBy = async (id:string):Promise<GameObject> => {
				const body = world.findByID(id)!;
				Object.assign(body.transform.position, approachSpot(bench, body));
				void director.character(id)!.obey(parseArcText('wait(seconds=30)', director.verbs));
				await wait(world, host, 5);
				return body;
			};
			const colm = await waitBy('Colm');
			assert.equal(colm.getComponent(Seated)!.seatID, bench.id);
			void director.character('Colm')!.obey(parseArcText('go_to(Fountain)', director.verbs));
			await wait(world, host, 3);
			assert.equal(colm.getComponent(Seated)!.held, false);
			const wat = await waitBy('Wat');
			assert.equal(wat.getComponent(Seated)!.held, false);
			director.dispose();
		});
	});

	it('is a scene of the menu, and the camp is none', () => {
		assert.equal(SCENES.town, TOWN);
		assert.equal(SCENES.camp, undefined);
	});

	it('names a chair or a bed after the house it stands in, even before that house\'s own chunk is in', () => {
		const world = bareTown();
		syncFurniture(world);
		const houses = sceneBuildings(world.terrain);
		const misnamed = world.objects.filter((go) => go.getComponent(Furniture)).flatMap((go) => {
			const house = houses.find((b) => inBounds(b.inside, go.transform.position.x, go.transform.position.z));
			return house && !go.id.startsWith(house.name) ? [`${go.id} in ${house.name}`] : [];
		});
		assert.ok(world.objects.some((go) => go.getComponent(Furniture)?.kind === 'bed'), 'there are beds');
		assert.deepEqual(misnamed, []);
	});

	it('leads whoever goes to a room to its open cell nearest them, though the EastWoods\' middle is a tree', () => {
		const world = bareTown();
		const geometry = gameWorld(new GameHost(world, [], [], TOWN)).geometry!;
		const dunstan = world.findByID('Dunstan')!;
		const woods = world.findByID('EastWoods')!;
		const [x, z] = geometry.getPose(woods, dunstan)!.point;
		assert.deepEqual([world.terrain.sample(x, z)?.blocked, inBounds(woods.getComponent(Interior)!.bounds, x, z), x < 99], [false, true, true], `${x}, ${z}`);
		const middle = geometry.getPose(woods)!.point;
		assert.equal(world.terrain.sample(middle[0], middle[1])?.blocked, true, 'its middle, to no one going there');
	});

	it('tells someone in the town where they are, and never shows them the town as a place off somewhere', () => {
		const world = bareTown();
		const knight = world.findByID(VALERIUS)!;
		const seen = lookWorld(knight, '');
		assert.match(seen.ambient ?? '', /You are in Town\./);
		assert.deepEqual(seen.objects.filter((row) => row.id === 'Town'), []);
	});

	describe('wolves', () => {
		/** The wolves out now, by id. */
		const wolves = (director:ArcDirector<GameObject>):string[] => director.collective('Wolves')!.characters.map(({ id }) => id);

		it('come as one pack from a den out of sight once a hero is in the Wilds, keep east of the town\'s edge, and go home 20 s after the hero leaves', async () => {
			const { world, host, director } = await town();
			const knight = world.findByID(VALERIUS)!;
			playAs(host, knight);
			standAt(knight, 103, 25);
			await wait(world, host, 0.25);
			const pack = wolves(director);
			assert.equal(pack.length, 3);
			assert.ok(pack.every((id) => distanceXZ(world.findByID(id)!, knight) >= 11), 'each comes from afar');
			standAt(knight, 90, 25);
			// Their hunt ends with no one left in the Wilds.
			await wait(world, host, 1);
			// Sent into town along the timber road, they stop at its edge.
			pack.forEach((id, i) => {
				const wolf = world.findByID(id)!;
				standAt(wolf, 103 + i, 22);
				wolf.getComponent(NPCInput)!.destinationPoint = { x: 90.5, z: 22.5 };
			});
			let westmost = Infinity;
			// In frames as short as a game's, which an edge stops a step in.
			for (let frame = 0; frame < 100; frame++) {
				await ticks(world, host, 1);
				westmost = Math.min(westmost, ...pack.map((id) => world.findByID(id)!.transform.position.x));
			}
			await wait(world, host, 14);
			assert.ok(westmost >= 96 && westmost < 99, `the westmost wolf came to x ${westmost}, the edge at 96`);
			assert.deepEqual(wolves(director), pack, 'the pack waits 20 s');
			await wait(world, host, 2);
			assert.deepEqual(wolves(director), [], 'then its minds are gone');
			await wait(world, host, 21);
			assert.deepEqual(pack.filter((id) => world.findByID(id)), [], 'and its bodies once home');
			director.dispose();
		});

		it('run at a hero in the Wilds and bite, each move as the decision model picks it', async () => {
			const { world, host, director } = await town({ chat: () => ({ content: 'nearest', toolCalls: [] }) });
			const knight = world.findByID(VALERIUS)!;
			playAs(host, knight);
			standAt(knight, 103, 25);
			const full = knight.getComponent(Vitals)!.hp;
			await wait(world, host, 15);
			assert.ok(knight.getComponent(Vitals)!.hp < full, 'the knight was bitten');
			director.dispose();
		});

		it('are gone once all fell, and a hero who stays in the Wilds meets the next pack a minute after the first came', async () => {
			const { world, host, director } = await town();
			const knight = world.findByID(VALERIUS)!;
			playAs(host, knight);
			standAt(knight, 103, 25);
			await wait(world, host, 0.25);
			const first = wolves(director);
			first.forEach((id) => {
				world.findByID(id)!.getComponent(Vitals)!.hp = 0;
			});
			await wait(world, host, 21);
			assert.deepEqual([wolves(director), first.filter((id) => world.findByID(id))], [[], []], 'gone, body and mind');
			standAt(knight, 103, 25);
			await wait(world, host, 40);
			const next = wolves(director);
			assert.equal(next.length, 3);
			assert.ok(next.every((id) => !first.includes(id)), 'a new pack');
			director.dispose();
		});

		it('come as many as the gamemaster\'s wolf_pack dial says, and none at 0', async () => {
			const { world, host, director } = await town();
			const dial = director.dials.get('wolf_pack')!;
			dial.set!(0, 'Gamemaster');
			standAt(world.findByID(VALERIUS)!, 103, 25);
			await wait(world, host, 1);
			assert.deepEqual(wolves(director), []);
			dial.set!(5, 'Gamemaster');
			await wait(world, host, 1);
			assert.equal(wolves(director).length, 5);
			director.dispose();
		});

		it('meet a hero who fights back by its laws only while the player does not hold it, and fall to its blows', async () => {
			const { world, host, director } = await town();
			const knight = world.findByID(VALERIUS)!;
			playAs(host, knight);
			standAt(knight, 103, 25);
			await wait(world, host, 1);
			const pack = wolves(director).map((id) => world.findByID(id)!);
			pack.forEach((wolf, i) => standAt(wolf, 104 + i, 27));
			await wait(world, host, 4);
			assert.ok(pack.every((wolf) => wolf.getComponent(Vitals)!.hp === 12), 'a played hero strikes nothing of itself');
			playAs(host, world.findByID(MORRIGAN)!);
			for (let t = 0; t < 40 && pack.every(isLiving); t++) {
				await wait(world, host, 1);
			}
			assert.ok(pack.some((wolf) => !isLiving(wolf)), pack.map((wolf) => wolf.getComponent(Vitals)!.hp).join());
			director.dispose();
		});
	});
});

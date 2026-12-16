import { canOccupy, Game, type GameObject } from '@arc-director/kindling';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ArcDirector, parseArcText, showNamingText, type ArcResult } from 'arc-director';
import { range } from 'arc-director/utils';
import { aimTarget } from '../../characters/aim';
import { GameHost } from '../../director/adapter';
import type { CharacterCtx } from '../../director/game-types';
import { findObject } from '../../director/names';
import { idOf } from '../../engine/components';
import { DemoWorld } from '../../engine/demo-world';
import { getDef } from '../../items/defs';
import { instantiateDef } from '../../items/instance';
import { sceneBuildings } from '../../kit/houses/buildings';
import { listCarried, tryInsert } from '../../items/inventory';
import { spawnScene } from '../../engine/spawn-scene';
import { TILE_HEIGHT } from '../../world/constants';
import { CAMP_BUILD } from './camp-build';
import { SHELF } from './camp-map';
import { CAMP } from './camp-scene';

/** What a gamemaster writes for `CAMP_BRIEF`: the steps `CAMP_BUILD` keeps. */
const STAGE_ARC = [
	'zone(Camp, kind=town, at=Shelf, size=tiny)',
	'lay(road, Meadow, Camp)',
	'spawn(Cottage, as=Bunkhouse, in=CampLot1)',
	'spawn(Cottage, as=Cookhouse, in=CampLot2)',
	'spawn(Cottage, as=AssayOffice, in=Shelf, roof=hip, roofing=slate)',
].join('\n');

/** The camp as the game starts it, with no page and no model. */
function camp() {
	Object.assign(globalThis, { window: { location: { search: '', pathname: '/' } } });
	// Headless: no document to draw in.
	const { document } = globalThis;
	Reflect.deleteProperty(globalThis, 'document');
	const game = new Game(new DemoWorld());
	Object.assign(globalThis, { document });
	const { world } = game;
	const { systems } = spawnScene(world, CAMP);
	world.add(systems);
	const host = new GameHost(world, [], [], CAMP);
	const director = new ArcDirector<CharacterCtx, GameObject>().addFake({ models: { main: { id: 'fake' }, local: { id: 'fake' } }, chat: async () => ({ content: 'pass()', toolCalls: [] }) });
	Object.assign(director, { addProvider: () => director, addLMStudio: () => director });
	host.bind(CAMP.direct(host, host.configure(director)));
	return { game, world, host, director };
}

describe('camp', () => {
	it('keeps as its build what the stage\'s Arc makes', async () => {
		const { director } = camp();
		const made = await director.gamemaster('Gamemaster')!.enact(parseArcText(STAGE_ARC, director.verbs));
		assert.equal(made.status, 'ok', showNamingText(made.reason ?? ''));
		const build = JSON.parse(JSON.stringify(director.getWorldbuilding()!.toJSON()));
		assert.deepEqual(build, CAMP_BUILD, JSON.stringify(build));
	});

	it('boots its build: every step replays, the camp up on the shelf, the AssayOffice roofed as asked, and a stair up to it', () => {
		const { world, director } = camp();
		director.getWorldbuilding()!.load(CAMP.build);
		assert.equal(director.getWorldbuilding()!.journal.length, CAMP_BUILD.steps.length);
		for (const house of ['Bunkhouse', 'Cookhouse', 'AssayOffice']) {
			const [home, door] = [findObject(world, house), findObject(world, `${house}Door`)];
			assert.ok(home && door, house);
			const { x, z } = door.transform.position;
			assert.equal(world.terrain.tileAtWorld(x, z)?.height, SHELF, `${house} on the shelf`);
			assert.equal(home.transform.position.y, SHELF * TILE_HEIGHT, `${house}'s roof over its walls`);
		}
		const roofs = Object.fromEntries(sceneBuildings(world.terrain).map(({ name, roofShape, roof }) => [name, `${roofShape} ${roof}`]));
		assert.deepEqual([roofs.AssayOffice, roofs.Bunkhouse], ['hip slate', 'gable thatch'], 'its kind\'s roof unless one is asked for');
		const tiles = world.terrain.chunks.flatMap((chunk) => chunk.tiles);
		assert.ok(tiles.some((tile) => tile.def === 'stairs'), 'the road climbs the cliff');
		// Walked up from the meadow's paving and back down, two levels in one flight.
		const cells = range(48 * 32).map((i) => ({ x: (i % 32) + 0.5, z: Math.floor(i / 32) + 0.5 }));
		const stair = cells.find(({ x, z }) => world.terrain.sample(x, z)?.climbable && world.terrain.sample(x, z + 1)?.height === 0)!;
		const [flight, foot] = [world.terrain.sample(stair.x, stair.z), world.terrain.sample(stair.x, stair.z + 1)];
		assert.deepEqual([flight?.height, canOccupy(foot, flight), canOccupy(flight, foot)], [SHELF, true, true]);
	});

	it('smelts two IronOre into Iron when the player uses them on the Smelter, with AI paused too', async () => {
		const { game, world, host } = camp();
		world.arcDirectorOn = false;
		world.terrain.chunks.forEach((chunk) => world.terrain.load(chunk));
		const [player, smelter] = [world.findByID('Player')!, findObject(world, 'Smelter')!];
		const { x, y, z } = smelter.transform.position;
		player.transform.position = { x, y, z: z + 1.5 };
		assert.equal(tryInsert(player, instantiateDef(getDef('iron_ore'), 2)), true);
		let done:ArcResult | undefined;
		// As a click with the ore in hand sends it, at what the player's aim picks.
		const aimed = aimTarget(world, player);
		assert.equal(aimed, smelter);
		void host.enactPlayer(`use(item=IronOre, target=${idOf(aimed!)})`).then((result) => (done = result));
		for (let t = 0; t < 20 && !done; t += 0.1) {
			await new Promise((resolve) => setImmediate(resolve));
			game.tick(0.1);
			host.pulse(0.1, world.arcDirectorOn);
		}
		assert.equal(showNamingText(done?.reason ?? 'not done'), 'made 1 Iron');
		assert.deepEqual(listCarried(player).map((item) => [item.defID, item.count]), [['iron', 1]]);
	});
});

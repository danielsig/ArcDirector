import { Game, type GameObject } from '@arc-director/kindling';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ArcDirector, parseArcText, showNamingText } from 'arc-director';
import { GameHost } from '../../director/adapter';
import type { CharacterCtx } from '../../director/game-types';
import { findObject } from '../../director/names';
import { DemoWorld } from '../../engine/demo-world';
import { spawnScene } from '../../engine/demo-game';
import { TILE_HEIGHT } from '../../world/constants';
import { CAMP_BUILD } from './camp-build';
import { SHELF } from './camp-map';
import { CAMP } from './camp-scene';

/** What a gamemaster writes for `CAMP_BRIEF`: the steps `CAMP_BUILD` keeps. */
const STAGE_ARC = [
	'zone(Camp, kind=town, at=Shelf, size=tiny)',
	'road(Meadow, Camp)',
	'spawn(Cottage, as=Bunkhouse, in=CampLot1)',
	'spawn(Cottage, as=Cookhouse, in=CampLot2)',
	'spawn(Cottage, as=AssayOffice, in=Shelf)',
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
	return { world, director };
}

describe('camp', () => {
	it('keeps as its build what the stage\'s Arc makes', async () => {
		const { director } = camp();
		const made = await director.gamemaster('Gamemaster')!.enact(parseArcText(STAGE_ARC, director.verbs));
		assert.equal(made.status, 'ok', showNamingText(made.reason ?? ''));
		const build = JSON.parse(JSON.stringify(director.getWorldbuilding()!.toJSON()));
		assert.deepEqual(build, CAMP_BUILD, JSON.stringify(build));
	});

	it('boots its build: every step replays, the camp up on the shelf and a stair up to it', () => {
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
		const tiles = world.terrain.chunks.flatMap((chunk) => chunk.tiles);
		assert.ok(tiles.some((tile) => tile.def === 'stairs'), 'the road climbs the cliff');
	});
});

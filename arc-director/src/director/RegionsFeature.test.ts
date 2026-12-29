import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseArcText } from '../arc/arc-parse.js';
import { ArcFormat } from '../mind/mind-types.js';
import { OPEN_WORLD } from '../testing/open-world.js';
import { Axes } from '../world/axes.js';
import type { Vec } from '../world/world-types.js';
import { ArcDirector } from './ArcDirector.js';
import './shortcuts.js';

describe('RegionsFeature', () => {
	it('reads a region a gamemaster wrote in isInRegion by the name it gave, and by the place it is on', async () => {
		const at:{ [id:string]:Vec } = { Keeper: [0, 0], Tom: [9, 9], Altar: [1, 0] };
		const director = await new ArcDirector<string>()
			.withMind({ arcFormat: ArcFormat.Unconstrained })
			.withWorld({ ...OPEN_WORLD, find: (id) => (at[id] || id === 'Gamemaster' ? id : undefined), geometry: { axes: Axes.Plane, getPose: (id) => (at[id] ? { point: at[id] } : undefined) } })
			.addFake({ chat: async () => ({ content: 'wait()', toolCalls: [] }) })
			.withVerbs((v) => v.addStock().addStockGamemaster())
			.withWorldbuilding({})
			.addRegions({})
			.withDefaultKit({ verbs: ['wait'] })
			.addCharacter('Keeper', { mind: {} })
			.addCharacter('Tom', { mind: {} })
			.addGamemaster('Gamemaster')
			.connect();
		const gamemaster = director.gamemaster('Gamemaster')!;
		assert.equal((await gamemaster.enact(parseArcText('region(Altar, "The candles flicker.", radius=2, name=Shrine)', gamemaster.activeVerbs()))).status, 'ok');
		director.tick(1);
		assert.deepEqual(['isInRegion(Shrine)', 'isInRegion(Altar)'].map((expr) => director.evaluate('Keeper', expr).value), [{ kind: 'bool', value: true }, { kind: 'bool', value: true }]);
		assert.deepEqual(director.evaluate('Tom', 'isInRegion(Shrine)').value, { kind: 'bool', value: false });
		director.dispose();
	});
});

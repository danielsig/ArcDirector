import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseArcText } from '../arc/arc-parse.js';
import type { ArcResult } from '../arc/arc-types.js';
import { showNamingText } from '../character/text-with-ids.js';
import { ArcDirector, type DirectorJSON } from '../director/ArcDirector.js';
import '../director/shortcuts.js';
import { dummyEntity } from '../expr/natives.js';
import { SceneWorldbuilding } from '../scenario/scene-worldbuilding.js';
import { SceneWorld } from '../scenario/scene-world.js';
import type { Vec } from '../world/world-types.js';
import type { LandSurveyOptions } from './LandSurvey.js';

type Ctx = { id:string };

const LAND:LandSurveyOptions = {
	seed: 3,
	kinds: {
		town: { layout: 'grid', street: 2, block: [3, 2], lot: [6, 8], help: 'streets, houses and shops in a grid', needs: ['flat'] },
		farm: { help: 'fields', needs: ['flat'] },
		forest: { help: 'trees' },
		harbor: { help: 'docks and boats', needs: ['coast'] },
	},
	factWords: { coast: 'the coast' },
};

/** Ground flat east of the Player, steep west of it, and nowhere a coast. */
const ground = ([x]:Vec):{ height:number; facts:string[] } => (x >= 0 ? { height: 0, facts: ['flat', 'meadow'] } : { height: 2, facts: ['steep', 'woods'] });

/** A gamemaster looking from the Player over land it may lay out. */
async function land(save?:DirectorJSON) {
	const world = new SceneWorld({ me: { id: 'Player' }, goal: 'none', things: {} });
	// Anywhere will do: the plan's land lies past the scene's grid.
	const craft = Object.assign(new SceneWorldbuilding(world, { kinds: { Bench: { type: 'thing' }, Hedge: { type: 'thing', runsThrough: true } } }), { getGroundFacts: ground, getGround: () => 'meadow', settle: () => undefined });
	const director = await new ArcDirector<Ctx, string>()
		.withMind({ arcFormat: 'text', rethinkingThreshold: 0 })
		.withIntervals({ watch: 0, think: 0 })
		.addFake({ chat: async () => ({ content: 'wait()', toolCalls: [] }) })
		.withVerbs((v) => v.addStock().addStockGamemaster())
		.withWorldbuilding(craft, { land: LAND })
		.withDefaultKit({ verbs: ['say', 'wait'] })
		.withWorld(world)
		.withContext((id) => ({ id }))
		.withKernels((ctx) => ({ me: dummyEntity(ctx.id, { tags: ['character'] }), others: [], items: [] }))
		.addCharacter('Player')
		.addGamemaster('Gamemaster', { vantage: 'Player' })
		.connect();
	if (save) {
		director.load(save);
	}
	const building = director.getWorldbuilding()!;
	const gamemaster = director.gamemaster('Gamemaster')!;
	/** What the gamemaster reads of the world it builds. */
	const shown = ():string => building.promptPart(gamemaster.mind!)?.section ?? '';
	const run = (text:string):Promise<ArcResult> => gamemaster.enact(parseArcText(text, director.verbs));
	/** The landmarks shown, by name, with what their line says. */
	const landmarks = ():Map<string, string> => new Map(shown().split('\n').flatMap((line) => {
		const [, name, rest] = line.match(/^- (Pin\d+)(.*)$/) ?? [];
		return name ? [[name, rest]] : [];
	}));
	/** A shown landmark whose line has `fact`, none held. */
	const landmark = (fact:string):string => [...landmarks()].find(([, rest]) => rest.includes(`(${fact}`) && !rest.includes(' in '))![0];
	return { director, world, craft, building, run, shown, landmarks, landmark };
}

const reason = (result:ArcResult):string => showNamingText(result.reason ?? '');

describe('LandSurvey', () => {
	it('shows the nearest landmarks with their ground and neighbors, and the kinds with where each may go, in place of spots', async () => {
		const { shown, landmarks } = await land();
		const text = shown();
		assert.match(text, /^The land round the Player: lay out towns, farms, forests and the like with zone, and join them with road\. spawn is for single things and small ground\.$/m);
		assert.equal(landmarks().size, 24);
		assert.ok([...landmarks().keys()].every((name, i, all) => all.indexOf(name) === i));
		assert.match(text, /^- Pin\d+ \((flat, meadow|steep, woods)\): Pin\d+ (north|east|south|west)/m);
		assert.match(text, /^- town: streets, houses and shops in a grid, only on flat land$/m);
		assert.match(text, /^- harbor: docks and boats, only on the coast$/m);
		assert.match(text, /^- forest: trees$/m);
		assert.doesNotMatch(text, /Spots/);
		assert.match(text, /^Points \(a point is a place on the ground, named by its paces from a thing or a landmark\): /m);
	});

	it('puts things in a zone inside its land, by and against a landmark, and at points off either', async () => {
		const { run, landmark, building, world } = await land();
		const flat = landmark('flat');
		assert.equal((await run(`zone(Oakham, kind=town, at=${flat}, size=medium)`)).status, 'ok');
		const plan = building.land!;
		for (const step of ['spawn(Bench, as=Seat, in=Oakham)', 'spawn(Bench, as=Seats, count=3, in=Oakham, formation=scatter)', 'spawn(Bench, as=Corner, from=Oakham.north3_east3)']) {
			const done = await run(step);
			assert.equal(done.status, 'ok', `${step}: ${reason(done)}`);
		}
		for (const id of ['Seat', 'Seats1', 'Seats2', 'Seats3', 'Corner']) {
			assert.equal(plan.at(world.getPose(id)!.point).zone, 'Oakham', id);
		}
		const by = await run(`spawn(Bench, as=Post, by=${flat}, toward=east)`);
		assert.equal(by.status, 'ok', reason(by));
		const against = await run(`spawn(Bench, as=Stop, against=[${flat}, west])`);
		assert.equal(against.status, 'ok', reason(against));
		// The landmark Oakham grew from.
		const point = plan.getSite([plan.getZone('Oakham')!.at!].flat()[0]).point;
		const [post, stop] = ['Post', 'Stop'].map((id) => world.getPose(id)!.point);
		assert.ok(post[0] > point[0] + 1 && Math.abs(post[1] - point[1]) < 1e-6, String(post));
		assert.ok(stop[0] < point[0] && stop[0] > point[0] - 1 && Math.abs(stop[1] - point[1]) < 1e-6, String(stop));
		const through = await run(`spawn(Hedge, through=[${flat}, Oakham])`);
		assert.equal(through.status, 'ok', reason(through));
		assert.equal(reason(await run('spawn(Bench, in=Nowhere)')), 'Bench: there is no Nowhere');
	});

	it('lays out a zone on a landmark that fits its kind, and the host draws it', async () => {
		const { run, landmark, craft, building, landmarks } = await land();
		const flat = landmark('flat');
		const done = await run(`zone(Oakham, kind=town, at=${flat}, size=small)`);
		assert.equal(done.status, 'ok', reason(done));
		assert.deepEqual(craft.landed.at(-1)?.zones, ['Oakham']);
		assert.equal(building.land!.getZone('Oakham')!.kind, 'town');
		// Its landmark is held now, so the unheld ones round it come first.
		assert.ok(!landmarks().has(flat) || landmarks().get(flat)!.includes('in Oakham'));
	});

	it('refuses an unknown landmark, an unknown kind and ground a kind does not take, naming landmarks that would do', async () => {
		const { run, landmark, craft } = await land();
		const [flat, steep] = [landmark('flat'), landmark('steep')];
		assert.match(reason(await run('zone(Oakham, kind=town, at=Nowhere)')), /^there is no landmark Nowhere: Pin\d+(, Pin\d+)? or Pin\d+ would do$/);
		assert.equal(reason(await run(`zone(Oakham, kind=castle, at=${flat})`)), 'no land kind castle: town, farm, forest, harbor');
		const refused = reason(await run(`zone(Oakham, kind=town, at=${steep})`));
		assert.match(refused, new RegExp(`^town goes only on flat land, and ${steep} is not flat: (Pin\\d+(, | or )?)+ would do$`));
		const named = refused.match(/Pin\d+/g)!.slice(1);
		assert.ok(named.every((name) => name !== steep));
		assert.match(reason(await run(`zone(Port, kind=harbor, at=${flat})`)), /no landmark shown fits it$/);
		assert.equal(reason(await run(`zone(Oakham, kind=town, at=${flat}, size=huge)`)), 'no size huge: small, medium or large');
		assert.equal(craft.landed.length, 0);
	});

	it('refuses a landmark another zone holds, and grows a district inside its zone', async () => {
		const { run, landmark, building } = await land();
		const flat = landmark('flat');
		assert.equal((await run(`zone(Oakham, kind=town, at=${flat}, size=large)`)).status, 'ok');
		assert.match(reason(await run(`zone(Fields, kind=farm, at=${flat})`)), new RegExp(`^${flat} is Oakham's land: `));
		assert.equal((await run(`zone(Market, kind=town, at=${flat}, in=Oakham, size=small)`)).status, 'ok');
		assert.equal(building.land!.getZone('Market')!.in, 'Oakham');
		assert.equal(reason(await run('zone(Docks, kind=town, at=[], in=Nowhere)')), 'there is no zone Nowhere');
	});

	it('runs a road between zones and landmarks over the sites between, and refuses ends that are neither', async () => {
		const { run, landmark, building, landmarks } = await land();
		const flat = landmark('flat');
		assert.equal((await run(`zone(Oakham, kind=town, at=${flat}, size=small)`)).status, 'ok');
		const other = [...landmarks().keys()].find((name) => name !== flat)!;
		const done = await run(`road(Oakham, ${other})`);
		assert.equal(done.status, 'ok', reason(done));
		const [road] = building.land!.roads;
		assert.deepEqual([road.from, road.to], ['Oakham', other]);
		assert.ok(road.sites.length >= 2);
		assert.equal(reason(await run('road(Oakham, Nowhere)')), 'there is no zone or landmark Nowhere');
		assert.equal(reason(await run('road(Oakham, Oakham)')), 'a road joins two places: name another');
	});

	it('lays the plan out again from the journal on load, its landmarks named as they were', async () => {
		const first = await land();
		const flat = first.landmark('flat');
		await first.run(`zone(Oakham, kind=town, at=${flat}, size=small) ; road(Oakham, ${[...first.landmarks().keys()].find((name) => name !== flat)})`);
		const before = first.building.land!;
		const again = await land(JSON.parse(JSON.stringify(first.director.toJSON())) as DirectorJSON);
		const after = again.building.land!;
		assert.deepEqual(after.zones, before.zones);
		assert.deepEqual(after.roads, before.roads);
		assert.deepEqual(again.landmarks(), first.landmarks());
		assert.ok(again.craft.landed.length >= 2);
	});

	it('takes zones and roads back with undo, and with the chain a failure ends', async () => {
		const { run, landmark, building, craft } = await land();
		const flat = landmark('flat');
		building.markUndo();
		await run(`zone(Oakham, kind=town, at=${flat}, size=small) ; road(Oakham, ${flat})`);
		assert.equal(building.land!.roads.length, 1);
		building.undo();
		assert.deepEqual([building.land!.zones, building.land!.roads, building.journal], [[], [], []]);
		assert.deepEqual(craft.landed.at(-1)?.zones, []);
		const failed = await run(`zone(Oakham, kind=town, at=${flat}, size=small) && zone(Woods, kind=castle, at=${flat})`);
		assert.equal(failed.status, 'failed');
		assert.deepEqual([building.land!.zones, building.journal], [[], []]);
	});
});

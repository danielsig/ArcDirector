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
import type { ChatRequest, ChatResponse } from '../inference/provider.js';
import { toLattice } from '../world/axes.js';
import type { Vec } from '../world/world-types.js';
import { Formation, Travel } from '../world/worldbuilding-types.js';
import { Border, type GridKind } from './land-types.js';
import type { LandPlan } from './LandPlan.js';
import type { LandSurveyOptions } from './LandSurvey.js';
import { range, uniq } from '../utils/collections.js';
import { clamp } from '../utils/numbers.js';
import { ArcFormat } from '../mind/mind-types.js';

const LAND:LandSurveyOptions = {
	seed: 3,
	borders: { wall: { help: 'runs round its edge, with gates where roads cross' }, fence: { help: 'runs round its edge, with gates where roads cross' }, [Border.Cliff]: { help: 'is a sheer step, stairs where roads cross' } },
	lines: {
		road: { carries: [Travel.Walk], formation: Formation.Walkway, help: 'a way to walk; through a border it makes a gate, across a river a bridge' },
		river: { carries: ['boat'], stops: [Travel.Walk], formation: Formation.Downhill, help: 'water from where it rises to where it ends; both ends run on to water or off the land' },
	},
	kinds: {
		town: { layout: 'grid', street: 2, block: [3, 2], lot: [6, 8], help: 'streets, houses and shops in a grid', needs: ['flat'] },
		farm: { help: 'fields', needs: ['flat'] },
		forest: { help: 'trees' },
		harbor: { help: 'docks and boats', needs: ['coast'] },
	},
	factWords: { coast: 'the coast' },
};

/** Ground flat east of Player, steep west of it, and nowhere a coast. */
const ground = ([x]:Vec):{ height:number; facts:string[] } => (x >= 0 ? { height: 0, facts: ['flat', 'meadow'] } : { height: 2, facts: ['steep', 'woods'] });

/** A gamemaster looking from the Player over land it may lay out. */
async function land(save?:DirectorJSON, options = LAND) {
	const world = new SceneWorld({ me: { id: 'Player' }, goal: 'none', things: {} });
	// The gamemaster stands nowhere in the scene, and has a body all the same.
	const find = world.find.bind(world);
	world.find = (id) => find(id) ?? (id === 'Gamemaster' ? id : undefined);
	// Anywhere will do: the plan's land lies past the scene's grid.
	const craft = Object.assign(new SceneWorldbuilding(world, { kinds: { Bench: { type: 'thing' }, Hedge: { type: 'thing', line: { stops: [Travel.All] } } } }), { getGroundFacts: ground, getGround: () => 'meadow', settle: () => undefined });
	const director = await new ArcDirector<string>()
		.withMind({ arcFormat: ArcFormat.Unconstrained, rethinkingThreshold: 0 })
		.withIntervals({ watch: 0, think: 0 })
		.addFake({ chat: async () => ({ content: 'wait()', toolCalls: [] }) })
		.withVerbs((v) => v.addStock().addStockGamemaster())
		.withWorldbuilding(craft, { land: options })
		.withDefaultKit({ verbs: ['say', 'wait'] })
		.withWorld(world)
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
		const [, name, rest] = line.match(/^- ([A-Z]\w*)( \(.*)$/) ?? [];
		return name ? [[name, rest]] : [];
	}));
	/** A shown landmark whose line has `fact`, none held. */
	const landmark = (fact:string):string => [...landmarks()].find(([, rest]) => rest.includes(`(${fact}`) && !rest.includes(' in '))![0];
	return { director, world, craft, building, run, shown, landmarks, landmark };
}

const reason = (result:ArcResult):string => showNamingText(result.reason ?? '');

/** How far `point` lies from the way through `points`, signed by the side of it it is on. */
function offLine(point:Vec, points:readonly Vec[]):number {
	let [best, side] = [Infinity, 0];
	for (const [i, a] of points.slice(0, -1).entries()) {
		const b = points[i + 1]!;
		const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
		const t = clamp(((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / (dx * dx + dy * dy || 1), 0, 1);
		const off = Math.hypot(point[0] - a[0] - t * dx, point[1] - a[1] - t * dy);
		if (off < best) {
			[best, side] = [off, Math.sign(dx * (point[1] - a[1]) - dy * (point[0] - a[0]))];
		}
	}
	return best * side;
}

/** A model that answers every request with `content`, and the requests it was asked. */
function namer(content:string):{ asked:Omit<ChatRequest, 'model'>[]; chat:(req:Omit<ChatRequest, 'model'>)=>Promise<ChatResponse> } {
	const asked:Omit<ChatRequest, 'model'>[] = [];
	return { asked, chat: async (req) => (asked.push(req), { content, toolCalls: [] }) };
}

/** `count` two-word names: `NorthAa`, `NorthAb`, … */
const twoWords = (count:number):string[] => range(count).map((i) => `North${String.fromCharCode(65 + Math.floor(i / 26))}${String.fromCharCode(97 + (i % 26))}`);

describe('LandSurvey', () => {
	it('shows the nearest landmarks with their ground and neighbors, and the kinds with where each may go, in place of spots', async () => {
		const { run, shown, landmarks } = await land();
		const text = shown();
		assert.match(text, /^The land round you: lay out towns, farms, forests and the like with zone, and roads, rivers and the like between them with lay\. spawn is for single things and small ground\.$/m);
		assert.equal(landmarks().size, 24);
		assert.ok([...landmarks().keys()].every((name, i, all) => all.indexOf(name) === i));
		assert.match(text, /^- Pin\d+ \(flat, meadow\), \d+ paces \w+ of you: Pin\d+ (north|east|south|west)/m);
		assert.match(text, /^- Pin\d+ \(steep, woods, level 2\), \d+ paces \w+ of you: Pin\d+ (north|east|south|west)/m);
		assert.match(text, /^- town: streets, houses and shops in a grid, only on flat land$/m);
		assert.match(text, /^- harbor: docks and boats, only on the coast$/m);
		assert.match(text, /^- forest: trees$/m);
		assert.doesNotMatch(text, /Spots/);
		assert.match(text, /^Points \(a point is a place on the ground, named by its paces from a thing or a landmark\): /m);
		// Told from what was built last too.
		assert.equal((await run('spawn(Bench, as=Seat, from=Player, toward=east, distance=20)')).status, 'ok');
		assert.match(shown(), /^- Pin\d+ \([^)]*\), \d+ paces \w+ of you, \d+ paces \w+ of Seat: /m);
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
		assert.equal(reason(await run('spawn(Bench, in=Nowhere)')), 'Bench: there is no Nowhere (change in=)');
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
		assert.match(reason(await run('zone(Oakham, kind=town, at=Nowhere)')), /^there is no place Nowhere: Pin\d+(, Pin\d+)? or Pin\d+ would do$/);
		assert.equal(reason(await run(`zone(Oakham, kind=castle, at=${flat})`)), 'no land kind castle: town, farm, forest, harbor');
		const refused = reason(await run(`zone(Oakham, kind=town, at=${steep})`));
		// A point off it on the flat land east first, then the landmarks.
		assert.match(refused, new RegExp(`^town goes only on flat land, and ${steep} is not flat: ${steep}\\.(north\\d+_|south\\d+_)?east\\d+, (Pin\\d+(, | or )?)+ would do$`));
		const named = refused.match(/Pin\d+(?!\.)/g)!.slice(1);
		assert.ok(named.every((name) => name !== steep));
		assert.match(reason(await run(`zone(Port, kind=harbor, at=${flat})`)), /no landmark shown fits it$/);
		assert.equal(reason(await run(`zone(Oakham, kind=town, at=${flat}, size=huge)`)), 'no size huge: tiny, small, medium or large');
		assert.equal(craft.landed.length, 0);
	});

	it('grows a zone from the cell holding any place at= names that is no landmark: a thing, a character, a point, a dug room or a zone', async () => {
		const { run, building, world, shown } = await land();
		// The landmarks a refusal offers are those shown.
		shown();
		const plan = building.land!;
		const onPlan = (point:Vec):Vec => toLattice(point, world.axes).map((k) => Math.floor(k) + 0);
		const under = (point:Vec):number => plan.nearestSites(onPlan(point), 1)[0].id;
		world.putThing('Boulder', [300, 40]);
		world.putThing('Scree', [-300, 0]);
		/** The points zone `name` grows from once `step` lays it, each of them its land. */
		const grown = async (step:string, name:string):Promise<readonly Vec[]> => {
			const done = await run(step);
			assert.equal(done.status, 'ok', `${step}: ${reason(done)}`);
			const zone = plan.getZone(name)!;
			assert.equal(zone.at, undefined);
			assert.ok(zone.points!.every((point) => plan.isInside(plan.at(point).zone, name)), step);
			return zone.points!;
		};
		assert.deepEqual(await grown('zone(Oakham, kind=town, at=Boulder, size=small)', 'Oakham'), [onPlan([300, 40])]);
		assert.deepEqual(await grown('zone(Greenwood, kind=forest, at=Player, size=small)', 'Greenwood'), [onPlan([0, 0])]);
		assert.deepEqual(await grown('zone(Eastwood, kind=forest, at=Player.east600, size=small)', 'Eastwood'), [onPlan([600, 0])]);
		assert.equal((await run('dig(Yard, width=6, depth=6, from=Player, toward=east, distance=180)')).status, 'ok');
		assert.deepEqual(await grown('zone(Fields, kind=farm, at=[Yard, Player.east900], size=small)', 'Fields'), [onPlan(world.getPose('Yard')!.point), onPlan([900, 0])]);
		assert.deepEqual(await grown('zone(Market, kind=town, at=Oakham, in=Oakham, size=small)', 'Market'), [plan.coreOf(plan.getZone('Oakham')!)!.point]);
		assert.equal(reason(await run('zone(Docks, kind=town, at=Oakham)')), 'Oakham is a zone: in=Oakham lays this out inside it');
		assert.match(reason(await run('zone(Heights, kind=town, at=Scree)')), /^town goes only on flat land, and Scree is not flat: (Pin\d+(, | or )?)+ would do$/);
		const road = await run('lay(road, Greenwood, Scree)');
		assert.equal(road.status, 'ok', reason(road));
		assert.deepEqual(plan.lines()[0].points.at(-1), onPlan(world.getPose('Scree')!.point), 'to the place itself');
	});

	it('centers a tiny zone at= the Player on the Player, grows one across a landmark and a place, and lays both out again on load', async () => {
		const first = await land(undefined, { ...LAND, kinds: { ...LAND.kinds, hill: { elevation: 1, rise: 'peak' } } });
		const plan = first.building.land!;
		const player = toLattice(first.world.getPose('Player')!.point, first.world.axes);
		const tiny = await first.run('zone(LanternHill, kind=hill, at=Player, size=tiny)');
		assert.equal(tiny.status, 'ok', reason(tiny));
		assert.equal(plan.getZone('LanternHill')!.cells.length, 1);
		assert.deepEqual([plan.at(player).zone, plan.at(player).height], ['LanternHill', 1]);
		const flat = first.landmark('flat');
		const both = await first.run(`zone(Fields, kind=farm, at=[${flat}, Player.east200], size=small)`);
		assert.equal(both.status, 'ok', reason(both));
		const fields = plan.getZone('Fields')!;
		const [site] = [fields.at!].flat();
		assert.deepEqual([[fields.at].flat().length, fields.points], [1, [toLattice([200, 0], first.world.axes).map((k) => Math.floor(k) + 0)]]);
		assert.deepEqual([plan.at(plan.getSite(site).point).zone, plan.at(fields.points![0]).zone], ['Fields', 'Fields']);
		const again = await land(JSON.parse(JSON.stringify(first.director.toJSON())) as DirectorJSON, { ...LAND, kinds: { ...LAND.kinds, hill: { elevation: 1, rise: 'peak' } } });
		assert.deepEqual(again.building.land!.zones, plan.zones);
	});

	it('offers a cliff only where a kind stands above or below the land round it, and refuses it round any other', async () => {
		const flatOnly = await land();
		assert.equal(reason(await flatOnly.run(`zone(Oakham, kind=town, at=${flatOnly.landmark('flat')}, border=cliff)`)), 'no border cliff: wall or fence');
		const { run, craft, landmark } = await land(undefined, { ...LAND, kinds: { ...LAND.kinds, hill: { elevation: 1 }, mesa: { elevation: 2 } } });
		const ground = landmark('flat');
		assert.equal(reason(await run(`zone(Oakham, kind=town, at=${ground}, border=cliff)`)), 'border=cliff goes only round a kind that stands above or below the land round it: hill or mesa');
		const done = await run(`zone(Knoll, kind=hill, at=${ground}, border=cliff)`);
		assert.equal(done.status, 'ok', reason(done));
		assert.equal(craft.landed.length, 1);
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

	it('runs a road from a zone to a landmark, or between two places side by side, and refuses ends that are neither', async () => {
		const { run, landmark, building, landmarks } = await land();
		const flat = landmark('flat');
		assert.equal((await run(`zone(Oakham, kind=town, at=${flat}, size=small)`)).status, 'ok');
		const other = [...landmarks().keys()].find((name) => name !== flat)!;
		const done = await run(`lay(road, Oakham, ${other})`);
		assert.equal(done.status, 'ok', reason(done));
		const [road] = building.land!.lines();
		assert.deepEqual([road.from, road.to], ['Oakham', other]);
		assert.deepEqual(road.points.at(-1), building.land!.nearestSites(road.points.at(-1)!, 1)[0].point, 'up to the landmark');
		assert.equal((await run('spawn(Bench, as=Seat, from=Player, toward=north, distance=9)')).status, 'ok');
		assert.equal((await run('lay(road, Player, Player.east12)')).status, 'ok', 'as near as it is walked');
		assert.deepEqual(building.land!.lines()[1].points, [[0, 0], [12, 0]]);
		assert.equal(reason(await run('lay(road, Oakham, Nowhere)')), 'there is no Nowhere');
		assert.equal(reason(await run('lay(road, Oakham, Oakham)')), 'a road joins two places: name another');
	});

	it('reads a line kind written as a verb of its own as lay of that kind', async () => {
		const { run, landmark, building } = await land();
		const done = await run(`road(${landmark('flat')}, Player) ; river(${landmark('steep')}, ${landmark('flat')}, past=Player)`);
		assert.equal(done.status, 'ok', reason(done));
		assert.deepEqual(building.journal.map(({ verb, args }) => [verb, args.kind]), [['lay', 'road'], ['lay', 'river']]);
		assert.deepEqual(building.land!.lines().map((line) => line.kind), ['road', 'river']);
	});

	it('runs a river downhill past a place on its way, and refuses one that would climb', async () => {
		const { run, landmark, landmarks, building } = await land();
		const [steep, flat] = [landmark('steep'), landmark('flat')];
		const lower = [...landmarks()].find(([name, rest]) => name !== flat && rest.startsWith(' (flat'))![0];
		assert.equal((await run(`zone(Mill, kind=farm, at=${flat}, size=tiny)`)).status, 'ok');
		const done = await run(`lay(river, ${steep}, ${lower}, past=Mill)`);
		assert.equal(done.status, 'ok', reason(done));
		const [river] = building.land!.lines();
		assert.deepEqual([river.kind, river.from, river.to], ['river', steep, lower]);
		const sites = uniq(river.points.map((point) => building.land!.nearestSites(point, 1)[0].id));
		assert.ok(sites.includes([building.land!.getZone('Mill')!.at!].flat()[0]));
		// Both ends run on past the landmarks shown, and it bends between its sites.
		const near = new Set(building.land!.nearestSites([0, 0], 20).map((site) => site.id));
		assert.deepEqual([sites[0]!, sites.at(-1)!].map((id) => near.has(id)), [false, false]);
		assert.ok(river.points.length > sites.length);
		assert.equal(reason(await run(`lay(river, ${flat}, ${steep})`)), `no way downhill from ${flat} to ${steep}`);
		assert.equal(reason(await run(`lay(river, ${steep}, ${flat}, past=Nowhere)`)), 'there is no Nowhere');
	});

	it('names a line as as= says, else after its kind and a number, and stands a count along both its sides by that name, again on load', async () => {
		const first = await land();
		const { run, landmark, landmarks, building, world } = first;
		const [steep, flat] = [landmark('steep'), landmark('flat')];
		const lower = [...landmarks()].find(([name, rest]) => name !== flat && rest.startsWith(' (flat'))![0];
		const laid = await run(`lay(river, ${steep}, ${lower}, as=Silverrun)`);
		assert.equal(reason(laid), 'made Silverrun');
		const along = await run('spawn(Bench, as=Willow, count=4, along=Silverrun)');
		assert.equal(along.status, 'ok', reason(along));
		const willows = ['Willow1', 'Willow2', 'Willow3', 'Willow4'];
		const [river] = building.land!.lines();
		const offsets = willows.map((id) => offLine(toLattice(world.getPose(id)!.point, world.axes), river.points));
		assert.deepEqual([offsets.some((off) => off > 0), offsets.some((off) => off < 0)], [true, true], 'both sides');
		assert.ok(offsets.every((off) => Math.abs(off) > 0.5), 'off the water');
		assert.equal(reason(await run('spawn(Bench, count=2, along=Nowhere)')), 'there is no Nowhere (change along=)');
		assert.equal(reason(await run('lay(road, Player, Player.east12, as=Silverrun)')), 'Silverrun is the name of something else: give the road a name of its own');
		assert.equal(reason(await run('road(Player, Player.east12)')), 'made Road1');
		const again = await land(JSON.parse(JSON.stringify(first.director.toJSON())) as DirectorJSON);
		assert.deepEqual(again.building.land!.lines().map((line) => line.name), ['Silverrun', 'Road1']);
		assert.deepEqual(willows.map((id) => again.world.getPose(id)?.point), willows.map((id) => world.getPose(id)!.point));
		const more = await again.run('spawn(Bench, as=Reed, count=2, along=[Silverrun, north])');
		assert.equal(more.status, 'ok', reason(more));
	});

	it('lays the plan out again from the journal on load, its landmarks named as they were', async () => {
		const first = await land();
		const flat = first.landmark('flat');
		await first.run(`zone(Oakham, kind=town, at=${flat}, size=small) ; lay(road, Oakham, ${[...first.landmarks().keys()].find((name) => name !== flat)}) ; lay(river, ${first.landmark('steep')}, Oakham)`);
		const before = first.building.land!;
		const again = await land(JSON.parse(JSON.stringify(first.director.toJSON())) as DirectorJSON);
		const after = again.building.land!;
		assert.deepEqual(after.zones, before.zones);
		assert.deepEqual([before.lines().map((line) => line.kind), after.lines()], [['road', 'river'], before.lines()]);
		assert.deepEqual(again.landmarks(), first.landmarks());
		assert.ok(again.craft.landed.length >= 2);
	});

	it('takes zones, roads and rivers back with undo, and with the chain a failure ends', async () => {
		const { run, landmark, building, craft } = await land();
		const flat = landmark('flat');
		building.markUndo();
		await run(`zone(Oakham, kind=town, at=${flat}, size=small) ; lay(road, Oakham, ${landmark('steep')}) ; lay(river, ${landmark('steep')}, Oakham)`);
		assert.equal(building.land!.lines().length, 2);
		building.undo();
		assert.deepEqual([building.land!.zones, building.land!.lines(), building.journal], [[], [], []]);
		assert.deepEqual(craft.landed.at(-1)?.zones, []);
		const failed = await run(`zone(Oakham, kind=town, at=${flat}, size=small) && zone(Woods, kind=castle, at=${flat})`);
		assert.equal(failed.status, 'failed');
		assert.deepEqual([building.land!.zones, building.journal], [[], []]);
	});

	it('names the landmarks it first shows by the model, two words each, and the ones named badly Pin and a number', async () => {
		const { building, director, landmarks } = await land();
		const mind = director.gamemaster('Gamemaster')!.mind!;
		const names = twoWords(24);
		// One word, twice the same, a land kind's, a digit.
		names.splice(0, 5, 'Ford', 'RiverBank', 'RiverBank', 'Town', 'Stone2Ford');
		const { asked, chat } = namer(JSON.stringify({ names }));
		await building.prepare(mind, chat);
		assert.equal(asked.length, 1);
		const [ask] = asked;
		assert.equal(ask.responseFormat?.name, 'landmark_names');
		assert.equal(ask.enableReasoning, false);
		assert.match(String(ask.messages[0].content), /^#1 \((flat, meadow|steep, woods, level 2)\): #\d+ (north|east|south|west)/m);
		const shown = [...landmarks().keys()];
		assert.equal(shown.length, 24);
		assert.ok(shown.includes('RiverBank') && shown.includes('NorthAx'));
		assert.deepEqual(shown.filter((name) => name.startsWith('Pin')).sort(), ['Pin1', 'Pin2', 'Pin3', 'Pin4']);
		// Named once: the next thought asks nothing.
		await building.prepare(mind, chat);
		assert.equal(asked.length, 1);
		assert.deepEqual([...landmarks().keys()], shown);
		const again = await land(JSON.parse(JSON.stringify(director.toJSON())) as DirectorJSON);
		assert.deepEqual([...again.landmarks().keys()], shown);
	});

	it('keeps the names of the first answer to come back where two namings of the same landmarks overlap', async () => {
		const { building, director } = await land();
		const mind = director.gamemaster('Gamemaster')!.mind!;
		let answerSlow = ():void => {};
		const slow = ():Promise<ChatResponse> => new Promise((resolve) => {
			answerSlow = () => resolve({ content: JSON.stringify({ names: twoWords(24).map((name) => name.replace('North', 'South')) }), toolCalls: [] });
		});
		const naming = building.prepare(mind, slow);
		await building.prepare(mind, namer(JSON.stringify({ names: twoWords(24) })).chat);
		answerSlow();
		await naming;
		const named = Object.keys(building.toJSON().landmarks ?? {});
		assert.equal(named.length, 24);
		assert.ok(named.every((name) => name.startsWith('North')), named.join(', '));
	});

	it('names the landmarks Pin and a number from 1 when the model fails, or the options say pins', async () => {
		for (const options of [LAND, { ...LAND, naming: 'pins' as const }]) {
			const { building, director, landmarks } = await land(undefined, options);
			const { asked, chat } = namer('wait()');
			await building.prepare(director.gamemaster('Gamemaster')!.mind!, chat);
			assert.equal(asked.length, options.naming ? 0 : 1);
			assert.deepEqual([...landmarks().keys()].sort(), range(24).map((i) => `Pin${i + 1}`).sort());
		}
	});

	it('shows the lots of a grid zone as places, fills them, and leaves a lot built on to the hand, on load and undo too', async () => {
		const filled:LandSurveyOptions = { ...LAND, kinds: { ...LAND.kinds, town: { ...LAND.kinds!.town as GridKind, fill: ['House', 'Well'] } } };
		const first = await land(undefined, filled);
		const { run, landmark, building, world, craft, shown } = first;
		const made = await run(`zone(Oakham, kind=town, at=${landmark('flat')}, size=medium)`);
		assert.match(reason(made), /^made Oakham \(lots OakhamLot1 to OakhamLot\d+, each with a stock House or Well\)$/);
		assert.match(shown(), /\n- Oakham: OakhamLot1 to OakhamLot\d+, each with a stock House or Well\n/);
		const plan = building.land!;
		const was = plan.lots().map((lot) => lot.fill);
		assert.ok(plan.getLot('OakhamLot2')!.fill);
		building.markUndo();
		const put = await run('spawn(Bench, as=Seat, in=OakhamLot2)');
		assert.equal(put.status, 'ok', reason(put));
		assert.equal(plan.at(world.getPose('Seat')!.point).lot, 'OakhamLot2');
		assert.equal(plan.getLot('OakhamLot2')!.fill, undefined);
		assert.deepEqual(craft.landed.at(-1)!.fills, ['OakhamLot2:']);
		assert.match(shown(), /but those built on or crossed by roads or rivers \(OakhamLot2\)/);
		const again = await land(JSON.parse(JSON.stringify(first.director.toJSON())) as DirectorJSON, filled);
		assert.deepEqual(again.building.land!.lots().map((lot) => lot.fill), plan.lots().map((lot) => lot.fill));
		building.undo();
		assert.deepEqual(building.land!.lots().map((lot) => lot.fill), was);
		const refused = await run('spawn(Bench, in=OakhamLot2, on=Nowhere)');
		assert.equal(refused.status, 'failed');
		assert.ok(building.land!.getLot('OakhamLot2')!.fill);
	});

	it('moves a town zoned again by its name, with its lots and stock fills; what was built by hand stays', async () => {
		const filled:LandSurveyOptions = { ...LAND, kinds: { ...LAND.kinds, town: { ...LAND.kinds!.town as GridKind, fill: ['House', 'Well'] } } };
		const { run, landmark, building, world } = await land(undefined, filled);
		const town = ():Promise<ArcResult> => run(`zone(Oakham, kind=town, at=${landmark('flat')}, size=medium)`);
		assert.equal((await town()).status, 'ok');
		assert.equal((await run('spawn(Bench, as=Seat, in=OakhamLot2)')).status, 'ok');
		const plan = ():LandPlan => building.land!;
		const site = ():number => [plan().getZone('Oakham')!.at!].flat()[0] as number;
		const was = site();
		const moved = await town();
		assert.equal(moved.status, 'ok', reason(moved));
		assert.notEqual(site(), was);
		assert.equal(plan().at(plan().getSite(site()).point).zone, 'Oakham');
		assert.equal(plan().at(plan().getSite(was).point).zone, undefined, 'the old ground is free');
		const lots = plan().lots();
		assert.ok(lots.length > 0 && lots.every((lot) => plan().at(lot.min).zone === 'Oakham' && lot.fill !== undefined));
		assert.equal(plan().at(world.getPose('Seat')!.point).zone, undefined);
	});

	it('leaves the lot of a stock thing taken away to the hand, on load and undo too', async () => {
		const filled:LandSurveyOptions = { ...LAND, kinds: { ...LAND.kinds, town: { ...LAND.kinds!.town as GridKind, fill: ['House'] } } };
		const first = await land(undefined, filled);
		const { run, landmark, building, shown, world } = first;
		await run(`zone(Oakham, kind=town, at=${landmark('flat')}, size=medium)`);
		// The scene's host puts no fill down itself: a thing named as a host names it stands in for its House.
		world.putThing('OakhamLot3House', [0, 0]);
		building.markUndo();
		const removed = await run('remove(OakhamLot3House)');
		assert.equal(removed.status, 'ok', reason(removed));
		assert.equal(building.land!.getLot('OakhamLot3')!.fill, undefined);
		assert.match(shown(), /but those built on or crossed by roads or rivers \(OakhamLot3\)/);
		const again = await land(JSON.parse(JSON.stringify(first.director.toJSON())) as DirectorJSON, filled);
		assert.equal(again.building.land!.getLot('OakhamLot3')!.fill, undefined);
		building.undo();
		assert.equal(building.land!.getLot('OakhamLot3')!.fill, 'House');
	});
});
